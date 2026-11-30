const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const path = require('node:path');
const { after, before, test } = require('node:test');

const { chromium } = require(process.env.PHASE1_PLAYWRIGHT || 'playwright');
const root = path.join(__dirname, '..');
const appPath = '/turtle-club-bedrock-test/';
const cachePrefix = 'tc:bedrock-test:shell:';
const stateKey = 'turtle-club:bedrock-test:state:v2';
const recoveryKey = 'turtle-club:bedrock-test:recovery:v2';
const legacyKeys = ['turtle-club:bedrock-test:state:v1', 'turtle-club:bedrock-test:recovery:v1'];
const release = '1.3.1-3';
const nextRelease = '1.3.1-4';
const deployedRelease = '1.3.1-1';
const deployedCommit = '44c8638bb56a9d52883ac5e53339900e03b4a6c2';
const currentHostedRelease = '1.3.1-2';
const currentHostedCommit = '4a63d3c8fcdea8f2d3a2e1380fcb0b51229395c5';
const baseline = 'dda035a35e5ffdf6461983351c141a1cc6d1a652';
const app = readFileSync(path.join(root, 'index.html'), 'utf8');
const worker = readFileSync(path.join(root, 'sw.js'), 'utf8');
const deployedApp = execFileSync('git', ['show', deployedCommit + ':index.html'], { cwd: root });
const deployedWorker = execFileSync('git', ['show', deployedCommit + ':sw.js'], { cwd: root });
const hostedApp = execFileSync('git', ['show', currentHostedCommit + ':index.html'], { cwd: root });
const hostedWorker = execFileSync('git', ['show', currentHostedCommit + ':sw.js'], { cwd: root });
const manifest = readFileSync(path.join(root, 'manifest.webmanifest'));
const assets = new Map([
  ['manifest.webmanifest', ['application/manifest+json', manifest]],
  ...[192, 512].map(size => {
    const name = 'icon-' + size + '.png';
    return [name, ['image/png', readFileSync(path.join(root, name))]];
  })
]);
let browser;
let server;
let externalServer;
let origin;
let externalOrigin;
let servedRelease;
let shellRelease;
let missing;

function serve(request, response) {
  const url = new URL(request.url, origin);
  if (url.pathname === appPath || url.pathname === appPath + 'index.html') {
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    return response.end(shellRelease === deployedRelease ? deployedApp :
      shellRelease === currentHostedRelease ? hostedApp : app.replace(release, shellRelease));
  }
  if (url.pathname === appPath + 'sw.js') {
    response.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
    return response.end(servedRelease === deployedRelease ? deployedWorker :
      servedRelease === currentHostedRelease ? hostedWorker : worker.replace(release, servedRelease));
  }
  const name = url.pathname.startsWith(appPath) && url.pathname.slice(appPath.length);
  if (assets.has(name) && name !== missing) {
    const [type, body] = assets.get(name);
    response.writeHead(200, { 'Content-Type': type });
    return response.end(body);
  }
  if (url.pathname === '/turtle-club-bedrock-companion/index.html') {
    response.writeHead(200, { 'Content-Type': 'text/plain' });
    return response.end('Synthetic sibling response');
  }
  response.writeHead(404, { 'Content-Type': 'text/plain' });
  response.end('Missing test resource');
}

async function bind(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
}

before(async () => {
  server = createServer(serve);
  origin = await bind(server);
  externalServer = createServer((request, response) => {
    response.writeHead(200, {
      'Content-Type': 'text/plain',
      'Access-Control-Allow-Origin': origin
    });
    response.end('Synthetic external response');
  });
  externalOrigin = await bind(externalServer);
  browser = await chromium.launch({ executablePath: process.env.PHASE1_CHROMIUM || undefined });
});

after(async () => {
  await browser?.close();
  await Promise.all([server, externalServer].map(instance => new Promise(resolve => instance.close(resolve))));
});

async function withPwa(run) {
  servedRelease = shellRelease = release;
  missing = null;
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', async dialog => {
    await dialog.accept(dialog.type() === 'prompt' ? 'Synthetic offline world' : undefined);
  });
  try {
    await run({ page, context });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function start(page) {
  await page.goto(origin + appPath);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
}

const cacheNames = page => page.evaluate(() => caches.keys());
const records = (page, keys) => page.evaluate(keys => keys.map(key => localStorage.getItem(key)), keys);
const savedRecords = page => records(page, [stateKey, recoveryKey]);
const legacyRecords = page => records(page, legacyKeys);
const shellVersion = page => page.locator('meta[name="turtle-club-release"]').getAttribute('content');
const settings = page => page.getByRole('button', { name: 'Settings', exact: true }).click();
const back = page => page.getByRole('button', { name: 'Back', exact: false }).click();

async function restoreFixture(page, version) {
  await settings(page);
  await page.locator('#importFile').setInputFiles(path.join(__dirname, 'fixtures', version + '.json'));
  await page.locator('#importFile').waitFor({ state: 'detached' });
}

async function offerUpdate(page) {
  servedRelease = shellRelease = nextRelease;
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
  await page.getByRole('button', { name: 'Update now' }).waitFor();
}

test('worker scope and cache cleanup only affect its own release caches', async () => {
  await withPwa(async ({ page, context }) => {
    const foreign = ['turtle-club-v1.3.0', 'turtle-club-production', 'another-app'];
    const oldOwned = cachePrefix + '1.3.0-1';
    await context.addInitScript(() => {
      if (!location.pathname.endsWith('/seed')) return;
      window.seeded = (async () => {
        for (const name of ['turtle-club-v1.3.0', 'turtle-club-production', 'another-app', 'tc:bedrock-test:shell:1.3.0-1']) {
          const cache = await caches.open(name);
          await cache.put('/sentinel', new Response('Synthetic ' + name));
        }
      })();
    });
    await page.goto(origin + '/seed');
    await page.evaluate(() => window.seeded);
    await start(page);
    const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    assert.equal(scope, origin + appPath);
    assert.deepEqual((await cacheNames(page)).sort(), [...foreign, cachePrefix + release].sort());
    assert.ok(!(await cacheNames(page)).includes(oldOwned));
    for (const name of foreign) {
      const body = await page.evaluate(async name => (await (await caches.open(name)).match('/sentinel')).text(), name);
      assert.equal(body, 'Synthetic ' + name);
    }
    const sibling = await context.newPage();
    const response = await sibling.goto(origin + '/turtle-club-bedrock-companion/index.html');
    assert.equal(response.fromServiceWorker(), false);
    assert.equal(await sibling.evaluate(() => navigator.serviceWorker.controller), null);
  });
});

test('offline startup, internal navigation, and per-world progress', async () => {
  await withPwa(async ({ page, context }) => {
    await start(page);
    await context.setOffline(true);
    await page.goto(origin + appPath + 'index.html?offline=1');
    assert.equal(await shellVersion(page), release);
    await page.getByRole('button', { name: /My World/ }).click();
    await page.getByRole('button', { name: /Add World/ }).click();
    await page.waitForFunction(() => document.querySelector('#worldPicker').selectedOptions[0].text === 'Synthetic offline world');
    await back(page);
    await page.getByRole('button', { name: /Library/ }).click();
    await page.locator('#t0').click();
    await page.locator('#t0:checked').waitFor();
    await back(page);
    await page.getByRole('button', { name: /God Gear/ }).click();
    await page.locator('#g0').click();
    await page.locator('#g0:checked').waitFor();
    await back(page);
    await page.getByRole('button', { name: /World Tools/ }).click();
    assert.match(await page.locator('#toolsRoot').innerText(), /External finders need an internet connection/);
    const offlineState = await savedRecords(page);
    const freshWindow = await context.newPage();
    await freshWindow.goto(origin + appPath);
    const saved = JSON.parse((await savedRecords(freshWindow))[0]);
    assert.deepEqual(await savedRecords(freshWindow), offlineState);
    assert.equal(saved.multiWorldDB.worlds.length, 2);
    const active = saved.multiWorldDB.worlds.find(world => world.id === saved.multiWorldDB.activeWorldId);
    assert.deepEqual(active.progress, { librarians: ['Mending'], gearProgress: { 'Helmet|Protection IV': true } });
    assert.deepEqual(saved.multiWorldDB.worlds[0].progress, { librarians: [], gearProgress: {} });
  });
});

test('missing assets, other paths, and external requests receive no shell fallback', async () => {
  await withPwa(async ({ page, context }) => {
    await start(page);
    const paths = ['missing.png', 'backup.json', 'missing.js', '/turtle-club-bedrock-companion/index.html', externalOrigin];
    for (const resource of paths) {
      const url = resource.startsWith('http') ? resource : new URL(resource, origin + appPath).href;
      const received = page.waitForResponse(response => response.url() === new URL(url).href);
      const result = await page.evaluate(async url => {
        const response = await fetch(url);
        return { status: response.status, body: await response.text() };
      }, url);
      assert.equal((await received).fromServiceWorker(), false);
      assert.match(result.body, /^(Missing test resource|Synthetic (sibling|external) response)$/);
      assert.equal(result.status, resource.startsWith('missing') || resource.endsWith('.json') ? 404 : 200);
    }
    const cached = await page.evaluate(async name => (await (await caches.open(name)).keys()).map(item => item.url),
      cachePrefix + release);
    assert.deepEqual(cached.sort(), ['index.html', ...assets.keys()].map(asset => origin + appPath + asset).sort());
    await context.setOffline(true);
    const failures = await page.evaluate(async external => {
      const resources = ['missing.png', 'backup.json', 'missing.js', '/turtle-club-bedrock-companion/index.html', external];
      return Promise.all(resources.map(url => fetch(url).then(() => false, () => true)));
    }, externalOrigin);
    assert.deepEqual(failures, [true, true, true, true, true]);
  });
});

test('update waits, Later survives reload, and explicit update preserves saved data and undo', async () => {
  await withPwa(async ({ page, context }) => {
    await start(page);
    await restoreFixture(page, 'v1.3.0');
    await restoreFixture(page, 'v1.2.1');
    const before = await savedRecords(page);
    assert.ok(before.every(Boolean));
    await offerUpdate(page);
    assert.equal(await shellVersion(page), release);
    await page.getByRole('button', { name: 'Later', exact: true }).click();
    await page.reload();
    await settings(page);
    await page.getByRole('button', { name: 'Show app update' }).waitFor();
    assert.equal(await page.locator('#pwaUpdate').isVisible(), false);
    assert.equal(await shellVersion(page), release);
    await page.getByRole('button', { name: 'Show app update' }).click();
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Update now' }).click()
    ]);
    assert.equal(await shellVersion(page), nextRelease);
    assert.deepEqual(await savedRecords(page), before);
    assert.ok((await cacheNames(page)).includes(cachePrefix + nextRelease));
    assert.ok(!(await cacheNames(page)).includes(cachePrefix + release));
    assert.equal(await page.locator('#pwaUpdate').isVisible(), false);
    await context.setOffline(true);
    await page.reload();
    assert.equal(await shellVersion(page), nextRelease);
    assert.deepEqual(await savedRecords(page), before);
  });
});

test('an update preserves draft input and waits for other test windows', async () => {
  await withPwa(async ({ page, context }) => {
    await start(page);
    const other = await context.newPage();
    await other.goto(origin + appPath);
    await offerUpdate(page);
    await page.getByRole('button', { name: /My World/ }).click();
    await page.getByRole('button', { name: /World Profile/ }).click();
    await page.locator('input[name="worldName"]').fill('Synthetic unsaved update draft');
    // The open editor overlays the update control. Exercise its guard directly.
    await page.locator('#pwaUpdateNow').evaluate(button => button.click());
    assert.match(await page.locator('#pwaUpdateMessage').innerText(), /Finish saving/);
    assert.equal(await page.locator('input[name="worldName"]').inputValue(), 'Synthetic unsaved update draft');
    assert.equal(await shellVersion(page), release);
    await page.getByRole('button', { name: 'Save Profile' }).click();
    await page.locator('#profilef').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Update now' }).click();
    await page.getByText(/Close other Turtle Club test windows/).waitFor();
    assert.equal(await shellVersion(other), release);
    await other.close();
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Update now' }).click()
    ]);
    assert.equal(await shellVersion(page), nextRelease);
    assert.equal(JSON.parse((await savedRecords(page))[0]).multiWorldDB.worlds[0].data.profile.worldName,
      'Synthetic unsaved update draft');
  });
});

test('an incomplete or mismatched release keeps the active offline shell', async () => {
  await withPwa(async ({ page, context }) => {
    await start(page);
    servedRelease = nextRelease;
    async function attemptUpdate() {
      const result = await page.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        const installing = new Promise(resolve => registration.addEventListener('updatefound', () => {
          const worker = registration.installing;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'redundant' || worker.state === 'installed') resolve(worker.state);
          });
        }, { once: true }));
        await registration.update();
        return installing;
      });
      assert.equal(result, 'redundant');
      assert.ok(!(await cacheNames(page)).includes(cachePrefix + nextRelease));
    }
    await attemptUpdate();
    shellRelease = nextRelease;
    missing = 'icon-512.png';
    await attemptUpdate();
    await context.setOffline(true);
    await page.reload();
    assert.equal(await shellVersion(page), release);
  });
});

test('manifest preserves effective install identity, app scope, and original icons', async () => {
  await withPwa(async ({ page, context }) => {
    await start(page);
    const manifestUrl = origin + appPath + 'manifest.webmanifest';
    const current = JSON.parse(manifest);
    const previous = JSON.parse(execFileSync('git', ['show', baseline + ':manifest.webmanifest'], { cwd: root }));
    assert.equal(new URL(current.id, origin).href, origin + appPath);
    // Manifest IDs resolve from the start URL's origin, so assert the browser's effective ID below.
    assert.equal(new URL(current.start_url, manifestUrl).href, origin + appPath);
    assert.equal(new URL(current.scope, manifestUrl).href, origin + appPath);
    assert.equal(current.display, 'standalone');
    assert.deepEqual(current.icons, previous.icons);
    for (const { src } of current.icons) {
      assert.deepEqual(assets.get(src)[1], execFileSync('git', ['show', baseline + ':' + src], { cwd: root }));
    }
    const cdp = await context.newCDPSession(page);
    const effective = await cdp.send('Page.getAppId');
    assert.equal(effective.appId, new URL(previous.start_url, manifestUrl).href);
  });
});

test('dashboard matches the approved baseline at mobile and desktop widths', async () => {
  const original = execFileSync('git', ['show', '827bf77f52c172fdb81c198f448eddb6b78b4a63:index.html'], { cwd: root });
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const context = await browser.newContext({ viewport });
    try {
      const before = await context.newPage();
      await before.route(origin + appPath, route => route.fulfill({ contentType: 'text/html', body: original.toString().replace("Companion • v1.3.0", "Companion • v1.3.1").replace("navigator.serviceWorker.register('./sw.js')", 'void 0') }));
      await before.goto(origin + appPath);
      const approvedScreenshot = await before.screenshot();
      await before.close();
      const after = await context.newPage();
      await start(after);
      assert.deepEqual(await after.screenshot(), approvedScreenshot);
    } finally {
      await context.close();
    }
  }
});

test('online navigation repairs a missing shell for the active release', async () => {
  await withPwa(async ({ page, context }) => {
    await start(page);
    await page.evaluate(async name => (await caches.open(name)).delete('./index.html'), cachePrefix + release);
    const response = await page.reload();
    assert.equal(response.status(), 200);
    assert.equal(await shellVersion(page), release);
    await context.setOffline(true);
    await page.reload();
    assert.equal(await shellVersion(page), release);
  });
});

test('an initial installation failure reports that offline setup is unavailable', async () => {
  await withPwa(async ({ page }) => {
    missing = 'icon-512.png';
    await page.goto(origin + appPath);
    await page.getByText(/Offline setup was unavailable/).waitFor();
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller), null);
    assert.deepEqual(await cacheNames(page), []);
  });
});

test('public shell assets do not contain the known fixture profiles or backup records', () => {
  const shell = [app, worker, manifest.toString()].join('\n');
  for (const name of ['v1.2.1', 'v1.2.1-historical-sanitized', 'v1.3.0']) {
    const fixture = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', name + '.json')));
    const worlds = fixture.worldDB ? [fixture.worldDB] : fixture.multiWorldDB.worlds.map(world => world.data);
    for (const { profile } of worlds) {
      assert.ok(!shell.includes(profile.worldName));
      if (profile.seed) assert.ok(!shell.includes(profile.seed));
    }
  }
  assert.doesNotMatch(shell, /tests\/fixtures\/|v1\.2\.1-historical-sanitized\.json/);
});

test('actual deployed 1.3.1-1 updates to 1.3.1-3 with data and recovery retained', async () => {
  await withPwa(async ({ page, context }) => {
    servedRelease = shellRelease = deployedRelease;
    await start(page);
    await restoreFixture(page, 'v1.2.1');
    await restoreFixture(page, 'v1.3.0');
    const before = await legacyRecords(page);
    assert.equal(JSON.parse(before[0]).storageVersion, 1);
    assert.ok(before[1]);
    servedRelease = shellRelease = release;
    await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
    await page.getByRole('button', { name: 'Update now' }).waitFor();
    assert.equal(await shellVersion(page), deployedRelease);
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Update now' }).click()]);
    assert.equal(await shellVersion(page), release);
    assert.match(await page.locator('header').innerText(), /v1\.3\.1/);
    assert.deepEqual(await legacyRecords(page), before);
    assert.deepEqual(await savedRecords(page), [null, null]);
    await context.setOffline(true);
    await settings(page);
    assert.match(await page.getByRole('dialog').innerText(), /Version 1\.3\.1/);
    assert.equal(await page.getByRole('button', { name: 'Restore legacy recovery snapshot' }).isEnabled(), true);
    await page.getByRole('button', { name: 'Migrate saved progress' }).click();
    await page.locator('#modalRoot .modal').waitFor({ state: 'detached' });
    const [raw, recovery] = await savedRecords(page);
    assert.equal(JSON.parse(raw).storageVersion, 2);
    assert.deepEqual(await legacyRecords(page), before);
    assert.deepEqual(JSON.parse(recovery).snapshot.state, JSON.parse(before[0]));
    await page.reload();
    assert.equal(await shellVersion(page), release);
    assert.deepEqual(await savedRecords(page), [raw, recovery]);
  });
});

test('5B repeated actual rollback writes stay isolated and forward recovery keeps world progress', async () => {
  await withPwa(async ({ page }) => {
    async function activate(target) {
      servedRelease = shellRelease = target;
      await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
      const button = page.getByRole('button', { name: 'Update now' });
      await button.waitFor();
      await Promise.all([page.waitForEvent('load'), button.click()]);
      assert.equal(await shellVersion(page), target);
    }
    async function toggle(panel, selector) {
      await page.getByRole('button', { name: panel }).click();
      await page.locator(selector).click();
      await page.locator(selector + ':checked').waitFor();
      await back(page);
    }
    servedRelease = shellRelease = deployedRelease;
    await start(page);
    await restoreFixture(page, 'v1.2.1');
    await restoreFixture(page, 'v1.3.0');
    const originals = await legacyRecords(page);
    await activate(release);
    await settings(page);
    await page.getByRole('button', { name: 'Migrate saved progress' }).click();
    await page.locator('#modalRoot .modal').waitFor({ state: 'detached' });
    assert.deepEqual(await legacyRecords(page), originals);
    await toggle(/Library/, '#t1');
    await toggle(/God Gear/, '#g0');
    await page.getByRole('button', { name: /My World/ }).click();
    await page.locator('#worldPicker').selectOption({ label: 'Fixture Beta' });
    await page.waitForFunction(() => document.querySelector('#worldPicker').value === 'fixture-world-beta');
    await back(page);
    await toggle(/Library/, '#t2');
    await toggle(/God Gear/, '#g1');
    const revised = await savedRecords(page);
    const originalWorlds = JSON.parse(revised[0]).multiWorldDB.worlds;
    assert.notDeepEqual(originalWorlds[0].progress.librarians, originalWorlds[1].progress.librarians);
    assert.notDeepEqual(originalWorlds[0].progress.gearProgress, originalWorlds[1].progress.gearProgress);
    await settings(page);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: /Export all-world backup/ }).click();
    const backup = readFileSync(await (await download).path());
    assert.equal(JSON.parse(backup).exportVersion, 4);
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    await activate(deployedRelease);
    await settings(page);
    const rejected = page.waitForEvent('dialog', { predicate: dialog => dialog.type() === 'alert' });
    await page.locator('#importFile').setInputFiles({ name: 'synthetic-v4.json', mimeType: 'application/json', buffer: backup });
    assert.match((await rejected).message(), /Backup version.*unsupported value/);
    assert.deepEqual(await savedRecords(page), revised);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    for (const version of ['v1.2.1', 'v1.3.0', 'v1.2.1-historical-sanitized']) {
      await restoreFixture(page, version);
      assert.deepEqual(await savedRecords(page), revised);
    }
    await toggle(/Library/, '#t15');
    await settings(page);
    await page.getByRole('button', { name: 'Restore previous state' }).click();
    await page.locator('#modalRoot .modal').waitFor({ state: 'detached' });
    assert.deepEqual(await savedRecords(page), revised);
    assert.notDeepEqual(await legacyRecords(page), originals);

    await activate(release);
    assert.deepEqual(await savedRecords(page), revised);
    await activate(deployedRelease);
    await activate(release);
    assert.deepEqual(await savedRecords(page), revised);
    await settings(page);
    assert.equal(await page.getByRole('button', { name: 'Migrate saved progress' }).count(), 0);
    await page.locator('#importFile').setInputFiles({ name: 'synthetic-v4.json', mimeType: 'application/json', buffer: backup });
    await page.locator('#importFile').waitFor({ state: 'detached' });
    await page.reload();
    assert.deepEqual(JSON.parse((await savedRecords(page))[0]).multiWorldDB.worlds, originalWorlds);
  });
});

test('DEF-005 actual hosted update preserves existing unnamed progress offline', async () => {
  await withPwa(async ({ page, context }) => {
    servedRelease = shellRelease = currentHostedRelease;
    await start(page);
    await page.getByRole('button', { name: /Library/ }).click();
    await page.locator('#t0').click();
    await page.locator('#t0:checked').waitFor();
    await back(page);
    await page.getByRole('button', { name: /God Gear/ }).click();
    await page.locator('#g0').click();
    await page.locator('#g0:checked').waitFor();
    const initial = await savedRecords(page);
    const world = JSON.parse(initial[0]).multiWorldDB.worlds[0];
    assert.equal(world.data.profile.worldName, '');
    assert.deepEqual(world.progress, { librarians: ['Mending'], gearProgress: { 'Helmet|Protection IV': true } });
    servedRelease = shellRelease = release;
    await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
    await page.getByRole('button', { name: 'Update now' }).waitFor();
    await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Update now' }).click()]);
    assert.equal(await shellVersion(page), release);
    assert.deepEqual(await savedRecords(page), initial);
    await context.setOffline(true);
    await page.reload();
    await page.getByRole('button', { name: /Library/ }).click();
    assert.equal(await page.locator('#t0').isEnabled(), true);
    assert.equal(await page.locator('#t0').isChecked(), true);
    await back(page);
    await page.getByRole('button', { name: /God Gear/ }).click();
    assert.equal(await page.locator('#g0').isEnabled(), true);
    assert.equal(await page.locator('#g0').isChecked(), true);
    assert.deepEqual(await savedRecords(page), initial);
  });
});
