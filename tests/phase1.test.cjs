const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const path = require('node:path');
const { after, before, test } = require('node:test');

const { chromium, devices } = require(process.env.PHASE1_PLAYWRIGHT || 'playwright');
const app = readFileSync(path.join(__dirname, '../index.html'));
const fixture = version => JSON.parse(readFileSync(path.join(__dirname, 'fixtures', version + '.json')));
let browser;
let server;
let url;

before(async () => {
  server = createServer((request, response) => {
    if (/^\/icon-(192|512)\.png$/.test(request.url)) {
      response.writeHead(200, { 'Content-Type': 'image/png' });
      return response.end(readFileSync(path.join(__dirname, '..', request.url.slice(1))));
    }
    if (request.url !== '/') return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(app);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ executablePath: process.env.PHASE1_CHROMIUM || undefined });
});

after(async () => {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
});

async function withApp(run, init, profile = {}) {
  // These regressions cover app code with service workers and external requests blocked.
  const context = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 390, height: 844 },
    ...profile
  });
  await context.route('**/*', route => {
    return new URL(route.request().url()).origin === url ? route.continue() : route.abort();
  });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const dialogs = [];
  const errors = [];
  let worldName = '';
  let acceptConfirmation = true;
  page.on('dialog', async dialog => {
    dialogs.push(dialog.message());
    if (dialog.type() === 'confirm' && !acceptConfirmation) await dialog.dismiss();
    else await dialog.accept(dialog.type() === 'prompt' ? worldName : undefined);
  });
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(url);
    await run({
      page, context, dialogs,
      setWorldName: value => { worldName = value; },
      setConfirmation: value => { acceptConfirmation = value; }
    });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const LEGACY_STATE_KEY = 'turtle-club:bedrock-test:state:v1';
const LEGACY_RECOVERY_KEY = 'turtle-club:bedrock-test:recovery:v1';
const STATE_KEY = 'turtle-club:bedrock-test:state:v2';
const RECOVERY_KEY = 'turtle-club:bedrock-test:recovery:v2';
const state = page => page.evaluate(() => Object.fromEntries(Object.entries(localStorage)));
const persisted = async page => JSON.parse((await state(page))[STATE_KEY]);
const backupContents = ({ multiWorldDB }) => ({ multiWorldDB });
const activeProgress = ({ multiWorldDB }) =>
  multiWorldDB.worlds.find(world => world.id === multiWorldDB.activeWorldId).progress;
const emptyProgress = { librarians: [], gearProgress: {} };
const openSettings = page => page.getByRole('button', { name: 'Settings', exact: true }).click();

async function importFile(page, value, raw = false) {
  if (!(await page.locator('#importFile').count())) await openSettings(page);
  const contents = raw ? value : JSON.stringify(value);
  await page.locator('#importFile').setInputFiles({
    name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.from(contents)
  });
}

async function expectRestored(page, dialogs, data) {
  const before = dialogs.length;
  await importFile(page, data, typeof data === 'string');
  await page.waitForFunction(() => !document.querySelector('#importFile'));
  assert.match(dialogs[before], /^Restore \d+ world/);
  assert.match(dialogs[before + 1], /^Backup restored/);
}

async function expectRejected(page, dialogs, value, message, raw = false) {
  await openSettings(page);
  const saved = await state(page);
  const before = dialogs.length;
  const alert = page.waitForEvent('dialog');
  await importFile(page, value, raw);
  const dialog = await alert;
  assert.equal(dialog.type(), 'alert');
  assert.match(dialog.message(), message);
  assert.equal(dialogs.length, before + 1);
  assert.deepEqual(await state(page), saved);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
}

function worldOf(backup) {
  return backup.multiWorldDB.worlds[0].data;
}

test('version 1 fixture imports through Settings and preserves seed and coordinates', async () => {
  await withApp(async ({ page, dialogs }) => {
    const legacy = fixture('v1.2.1');
    await expectRestored(page, dialogs, legacy);
    const saved = await persisted(page);
    const multi = saved.multiWorldDB;
    assert.equal(multi.worlds.length, 1);
    assert.equal(multi.activeWorldId, multi.worlds[0].id);
    assert.deepEqual(multi.worlds[0].data, legacy.worldDB);
    assert.deepEqual(activeProgress(saved).librarians, legacy.librarians);
    assert.deepEqual(activeProgress(saved).gearProgress, legacy.gearProgress);
  });
});

test('sanitized historical V1.2.1 export survives restore, version 4 round trip and reload', async () => {
  await withApp(async ({ page, dialogs }) => {
    const historical = readFileSync(path.join(__dirname, 'fixtures/v1.2.1-historical-sanitized.json'));
    const backup = JSON.parse(historical);
    await expectRestored(page, dialogs, historical.toString('utf8'));

    const imported = await persisted(page);
    const multi = imported.multiWorldDB;
    const world = multi.worlds[0].data;
    assert.equal(multi.worlds.length, 1);
    assert.equal(multi.activeWorldId, multi.worlds[0].id);
    assert.equal(world.profile.locations.length, 5);
    assert.equal(typeof world.profile.seed, 'string');
    assert.ok(world.profile.locations.every(location => typeof location.coords === 'string'));
    assert.deepEqual(world, backup.worldDB);

    const librarians = activeProgress(imported).librarians;
    const gearProgress = activeProgress(imported).gearProgress;
    assert.equal(librarians.length, 10);
    assert.deepEqual(librarians, backup.librarians);
    const flags = Object.values(gearProgress);
    assert.equal(flags.length, 8);
    assert.equal(flags.filter(flag => flag === true).length, 7);
    assert.equal(flags.filter(flag => flag === false).length, 1);
    assert.deepEqual(gearProgress, backup.gearProgress);

    await openSettings(page);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: /Export all-world backup/ }).click();
    const exportedText = readFileSync(await (await download).path(), 'utf8');
    const exported = JSON.parse(exportedText);
    assert.equal(exported.exportVersion, 4);
    assert.deepEqual(exported.multiWorldDB, multi);
    assert.equal(Object.hasOwn(exported, 'librarians'), false);
    assert.equal(Object.hasOwn(exported, 'gearProgress'), false);

    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expectRestored(page, dialogs, exportedText);
    assert.deepEqual(backupContents(await persisted(page)), backupContents(imported));
    const restored = await state(page);
    await page.reload();
    await page.getByRole('button', { name: /Library/ }).click();
    assert.equal(await page.locator('#count').textContent(), '10');
    assert.deepEqual(await state(page), restored);
  });
});

test('version 3 imports and exports a version 4 backup with progress only in the destination', async () => {
  await withApp(async ({ page, dialogs }) => {
    const backup = fixture('v1.3.0');
    await expectRestored(page, dialogs, backup);
    await openSettings(page);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: /Export all-world backup/ }).click();
    const exported = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
    assert.match(exported.exportedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.match(dialogs[0], /stored Library and God Gear progress globally.*Fixture Alpha/);
    assert.equal(exported.exportVersion, 4);
    assert.equal(exported.multiWorldDB.schemaVersion, 4);
    assert.equal(exported.multiWorldDB.activeWorldId, backup.multiWorldDB.activeWorldId);
    assert.deepEqual(exported.multiWorldDB.worlds.map(({ progress, ...world }) => world), backup.multiWorldDB.worlds);
    assert.deepEqual(activeProgress(exported), { librarians: backup.librarians, gearProgress: backup.gearProgress });
    assert.deepEqual(exported.multiWorldDB.worlds[1].progress, emptyProgress);
  });
});

const rejectionCases = [
  ['unsupported export version', backup => { backup.exportVersion = 2; }, /Backup version/],
  ['unsupported database version', backup => { worldOf(backup).dataVersion = 999; }, /dataVersion/],
  ['duplicate worlds', backup => { backup.multiWorldDB.worlds.push(backup.multiWorldDB.worlds[0]); }, /already used/],
  ['duplicate projects', backup => { worldOf(backup).projects.push(worldOf(backup).projects[0]); }, /already used/],
  ['duplicate locations', backup => { worldOf(backup).profile.locations.push(worldOf(backup).profile.locations[0]); }, /already used/],
  ['duplicate phases', backup => { worldOf(backup).phases.push(worldOf(backup).phases[0]); }, /already used/],
  ['duplicate tasks', backup => { worldOf(backup).tasks.push(worldOf(backup).tasks[0]); }, /already used/],
  ['duplicate checklist IDs', backup => { const list = worldOf(backup).tasks[0].checklist; list.push(list[0]); }, /already used/],
  ['missing active world', backup => { backup.multiWorldDB.activeWorldId = 'missing'; }, /activeWorldId/],
  ['missing phase project', backup => { worldOf(backup).phases[0].projectId = 'missing'; }, /phases\[0\].projectId/],
  ['cross-world task project', backup => {
    backup.multiWorldDB.worlds[1].data.projects.push({ id: 'other-world', name: 'Other world' });
    worldOf(backup).tasks[0].projectId = 'other-world';
  }, /tasks\[0\].projectId/],
  ['phase belonging to another project', backup => {
    worldOf(backup).projects.push({ id: 'other', name: 'Other' });
    worldOf(backup).tasks[0].projectId = 'other';
  }, /belongs to a different project/],
  ['missing task dependency', backup => { worldOf(backup).tasks[0].dependencyIds = ['missing']; }, /dependencyIds\[0\]/],
  ['self dependency', backup => { worldOf(backup).tasks[0].dependencyIds = ['fixture-task']; }, /depend on itself/],
  ['duplicate dependency', backup => { worldOf(backup).tasks[0].dependencyIds.push('fixture-archived-task'); }, /duplicate task dependency/],
  ['nested location of incorrect type', backup => { worldOf(backup).profile.locations[0] = null; }, /locations\[0\].*object/],
  ['missing required task title', backup => { delete worldOf(backup).tasks[0].title; }, /title.*text/],
  ['numeric seed', backup => { worldOf(backup).profile.seed = 42; }, /seed.*text/],
  ['numeric coordinates', backup => { worldOf(backup).tasks[0].coords = 42; }, /coords.*text/],
  ['invalid checklist completion', backup => { worldOf(backup).tasks[0].checklist[0].done = 'true'; }, /done.*true or false/],
  ['invalid library trade', backup => { backup.librarians.push('Unknown'); }, /librarians\[1\]/],
  ['duplicate library trade', backup => { backup.librarians.push('Mending'); }, /duplicate librarian trade/],
  ['invalid gear value', backup => { backup.gearProgress['Helmet|Mending'] = 'false'; }, /gearProgress.*true or false/],
  ['invalid gear key', backup => { backup.gearProgress['Unknown|Mending'] = true; }, /unknown equipment/],
  ['invalid identifier', backup => { worldOf(backup).tasks[0].id = 'bad\u0000id'; }, /without control characters/]
];

for (const [label, mutate, message] of rejectionCases) {
  test('rejects ' + label + ' and preserves saved state', async () => {
    await withApp(async ({ page, dialogs }) => {
      await expectRestored(page, dialogs, fixture('v1.3.0'));
      const invalid = fixture('v1.3.0');
      mutate(invalid);
      await expectRejected(page, dialogs, invalid, message);
    });
  });
}

test('malformed JSON is rejected and saved state is preserved', async () => {
  await withApp(async ({ page, dialogs }) => {
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    await expectRejected(page, dialogs, '{"app":', /^Import failed:/, true);
  });
});

test('markup-like text and identifiers stay inert, including project, phase and task actions', async () => {
  await withApp(async ({ page, dialogs }) => {
    const backup = fixture('v1.3.0');
    const world = worldOf(backup);
    const markup = '<span data-import-marker>Literally this text</span>';
    const projectId = `project "' <&> data-import-marker="example`;
    const phaseId = `phase "' <&>`;
    const taskId = `task "' <&>`;
    world.profile.worldName = markup;
    world.projects[0].id = projectId;
    world.projects[0].name = markup;
    world.phases[0].id = phaseId;
    world.phases[0].projectId = projectId;
    world.phases[0].archived = false;
    world.tasks[0].id = taskId;
    world.tasks[0].projectId = projectId;
    world.tasks[0].phaseId = phaseId;
    world.tasks[0].title = markup;
    world.tasks[1].id = `dependency "' <&>`;
    world.tasks[1].archived = false;
    world.tasks[0].dependencyIds = [world.tasks[1].id];
    await expectRestored(page, dialogs, backup);
    await page.getByRole('button', { name: /My World/ }).click();
    assert.equal(await page.locator('#worldHome select option').first().textContent(), markup);
    assert.equal(await page.locator('.project b').textContent(), markup);
    assert.equal(await page.locator('[data-import-marker]').count(), 0);
    const open = page.getByRole('button', { name: 'Open', exact: true });
    assert.equal(await open.getAttribute('onclick'), null);
    assert.equal(await open.getAttribute('data-record-id'), projectId);
    await open.click();
    await page.locator('[data-record-action="editPhase"]').click();
    assert.equal(await page.locator('#phasef input[name="name"]').inputValue(), 'Fixture phase');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.locator('[data-record-action="openTask"]').first().click();
    assert.equal(await page.locator('#taskProject').inputValue(), projectId);
    assert.equal(await page.locator('#taskPhase').inputValue(), phaseId);
    assert.equal(await page.locator('input[name="deps"]').inputValue(), world.tasks[1].id);
    assert.equal(await page.locator('#tf input[name="title"]').inputValue(), markup);
    await page.getByRole('button', { name: 'Save Task' }).click();
    assert.equal(await page.locator('[data-import-marker]').count(), 0);
    await page.locator('#tf').waitFor({ state: 'detached' });
    const saved = (await persisted(page)).multiWorldDB;
    assert.deepEqual(saved.worlds[0].data.tasks[0].dependencyIds, [world.tasks[1].id]);
  });
});

test('dashboard navigation, world management, Library and God Gear work at phone width', async () => {
  await withApp(async ({ page, setWorldName }) => {
    assert.deepEqual(await page.locator('.homegrid button b').allTextContents(),
      ['My World', 'Library', 'God Gear', 'World Tools']);
    assert.equal(await page.locator('.hero img').evaluate(image => image.naturalWidth), 192);
    await openSettings(page);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: /My World/ }).click();
    await page.getByRole('button', { name: /World Profile/ }).click();
    await page.locator('input[name="worldName"]').fill('Synthetic first world');
    await page.getByRole('button', { name: 'Save Profile' }).click();
    await page.getByRole('button', { name: '＋ Project', exact: true }).click();
    await page.locator('#pf input[name="name"]').fill('Synthetic project');
    await page.getByRole('button', { name: 'Save Project' }).click();
    setWorldName('Synthetic second world');
    await page.getByRole('button', { name: /Add World/ }).click();
    await page.locator('#worldPicker option').nth(1).waitFor({ state: 'attached' });
    assert.equal(await page.locator('.project').count(), 0);
    await page.locator('#worldHome select').selectOption({ label: 'Synthetic first world' });
    assert.equal(await page.locator('.project b').textContent(), 'Synthetic project');
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /Library/ }).click();
    await page.locator('#t0').click();
    await page.locator('#t0:checked').waitFor();
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /God Gear/ }).click();
    await page.locator('#g0').click();
    await page.locator('#g0:checked').waitFor();
    assert.equal(await page.locator('#g0').isChecked(), true);
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /World Tools/ }).click();
    assert.equal(await page.getByRole('heading', { name: 'World Tools' }).isVisible(), true);
    assert.equal(await page.getByRole('link', { name: /Open .* Finder/ }).count(), 4);
    await page.reload();
    const saved = await persisted(page);
    assert.ok(activeProgress(saved).librarians.includes('Mending'));
    assert.equal(activeProgress(saved).gearProgress['Helmet|Protection IV'], true);
    assert.equal(saved.multiWorldDB.worlds.length, 2);
  });
});

async function draftProfile(page, name) {
  await page.getByRole('button', { name: /My World/ }).click();
  await page.getByRole('button', { name: /World Profile/ }).click();
  await page.locator('input[name="worldName"]').fill(name);
}

async function restorePreviousState(page, dialogs) {
  await openSettings(page);
  assert.match(await page.locator('#modalRoot').innerText(), /Snapshot saved/);
  const start = dialogs.length;
  await page.getByRole('button', { name: 'Restore previous state' }).click();
  await page.locator('#modalRoot .modal').waitFor({ state: 'detached' });
  assert.match(dialogs[start], /^Restore previous state\?/);
  assert.match(dialogs[start + 1], /^Previous state restored/);
}

test('fresh test startup ignores and preserves shared production-style keys', async () => {
  await withApp(async ({ page }) => {
    const original = await state(page);
    assert.equal(Object.hasOwn(original, STATE_KEY), false);
    await page.getByRole('button', { name: /Library/ }).click();
    assert.equal(await page.locator('#count').textContent(), '0');
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /God Gear/ }).click();
    assert.equal(await page.locator('#gearPct').textContent(), '0');
    await page.getByRole('button', { name: /Back/ }).click();
    await draftProfile(page, 'Synthetic test world');
    assert.equal(await page.locator('input[name="seed"]').inputValue(), '');
    assert.equal(await page.locator('#locs .card').count(), 0);
    await page.getByRole('button', { name: 'Save Profile' }).click();
    await page.locator('#profilef').waitFor({ state: 'detached' });
    const afterSave = await state(page);
    delete afterSave[STATE_KEY];
    assert.deepEqual(afterSave, original);
    assert.deepEqual(activeProgress(await persisted(page)).librarians, []);
    assert.deepEqual(activeProgress(await persisted(page)).gearProgress, {});
  }, () => {
    localStorage.setItem('tc-world-db-v12', '{"profile":{"worldName":"Synthetic production sentinel"}}');
    localStorage.setItem('tc-worlds-v13', '{"worlds":[{"id":"synthetic-production-sentinel"}]}');
    localStorage.setItem('tc-libs', '["Mending"]');
    localStorage.setItem('tc-gear-v11', '{"Helmet|Mending":true}');
    localStorage.setItem('tc-v13-pre-restore', 'synthetic recovery sentinel');
  });
});

test('quota failure retains profile form inputs and committed state; retry succeeds', async () => {
  await withApp(async ({ page, dialogs }) => {
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    const before = await state(page);
    await draftProfile(page, 'Synthetic unsaved draft');
    await page.evaluate(key => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key) throw new DOMException('Injected quota failure', 'QuotaExceededError');
        return original.call(this, name, value);
      };
      window.resumeWrites = () => { Storage.prototype.setItem = original; };
    }, STATE_KEY);
    const failure = page.waitForEvent('dialog');
    await page.getByRole('button', { name: 'Save Profile' }).click();
    assert.match((await failure).message(), /Browser storage is full/);
    assert.equal(await page.locator('input[name="worldName"]').inputValue(), 'Synthetic unsaved draft');
    assert.deepEqual(await state(page), before);
    await page.evaluate(() => window.resumeWrites());
    await page.getByRole('button', { name: 'Save Profile' }).click();
    await page.locator('#profilef').waitFor({ state: 'detached' });
    assert.equal((await persisted(page)).multiWorldDB.worlds[0].data.profile.worldName, 'Synthetic unsaved draft');
  });
});

test('storage read denial shows an unsaved recovery view', async () => {
  await withApp(async ({ page, dialogs }) => {
    assert.match(await page.locator('#storageStatus').innerText(), /could not be read.*empty view is unsaved/);
    await draftProfile(page, 'Synthetic unsaved edit');
    const failure = page.waitForEvent('dialog', { predicate: dialog => dialog.type() === 'alert' });
    await page.getByRole('button', { name: 'Save Profile' }).click();
    assert.match((await failure).message(), /Browser storage is unavailable/);
    assert.equal(await page.locator('input[name="worldName"]').inputValue(), 'Synthetic unsaved edit');
    assert.deepEqual(await state(page), {});
  }, () => {
    Storage.prototype.getItem = () => { throw new DOMException('Injected storage denial', 'SecurityError'); };
  });
});

test('malformed namespaced state remains intact until explicit backup restoration', async () => {
  await withApp(async ({ page, dialogs }) => {
    const corrupt = '{"storageVersion":1,"revision":"corrupted"}';
    await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [STATE_KEY, corrupt]);
    await page.reload();
    assert.match(await page.locator('#storageStatus').innerText(), /empty view is unsaved/);
    assert.equal((await state(page))[STATE_KEY], corrupt);
    await openSettings(page);
    assert.equal(await page.getByRole('button', { name: /Export all-world/ }).isDisabled(), true);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download unreadable saved data' }).click();
    assert.equal(readFileSync(await (await download).path(), 'utf8'), corrupt);
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    assert.equal(JSON.parse((await state(page))[RECOVERY_KEY]).unreadable, corrupt);
    assert.equal(await page.locator('#storageStatus').isVisible(), false);
  });
});

test('restore previous state survives reload and can itself be undone', async () => {
  await withApp(async ({ page, dialogs }) => {
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    const first = backupContents(await persisted(page));
    await expectRestored(page, dialogs, fixture('v1.2.1'));
    const second = backupContents(await persisted(page));
    await page.reload();
    await restorePreviousState(page, dialogs);
    assert.deepEqual(backupContents(await persisted(page)), first);
    await page.reload();
    await restorePreviousState(page, dialogs);
    assert.deepEqual(backupContents(await persisted(page)), second);
  });
});

async function failWrite(page, key, committedOnly = false) {
  await page.evaluate(([key, committedOnly]) => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key && (!committedOnly || JSON.parse(value).committed)) {
        throw new DOMException('Injected interrupted write', 'QuotaExceededError');
      }
      return original.call(this, name, value);
    };
  }, [key, committedOnly]);
}

test('failed recovery write aborts import without changing prior records', async () => {
  await withApp(async ({ page, dialogs }) => {
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    const before = await state(page);
    await failWrite(page, RECOVERY_KEY);
    const start = dialogs.length;
    await importFile(page, fixture('v1.2.1'));
    await page.waitForFunction(() => !document.querySelector('#importFile').value);
    assert.match(dialogs[start + 1], /Browser storage is full/);
    assert.deepEqual(await state(page), before);
  });
});

test('failed replacement leaves the prior undo available after reload', async () => {
  await withApp(async ({ page, dialogs }) => {
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    const first = backupContents(await persisted(page));
    await expectRestored(page, dialogs, fixture('v1.2.1'));
    const second = await persisted(page);
    await failWrite(page, STATE_KEY);
    const start = dialogs.length;
    await importFile(page, fixture('v1.3.0'));
    await page.waitForFunction(() => !document.querySelector('#importFile').value);
    assert.match(dialogs[start + 1], /Browser storage is full/);
    assert.deepEqual(await persisted(page), second);
    const journal = JSON.parse((await state(page))[RECOVERY_KEY]);
    assert.equal(journal.committed, false);
    assert.notEqual(journal.id, second.recoveryId);
    await page.reload();
    await restorePreviousState(page, dialogs);
    assert.deepEqual(backupContents(await persisted(page)), first);
  });
});

test('committed import remains recoverable when cleanup was interrupted', async () => {
  await withApp(async ({ page, dialogs }) => {
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    const first = backupContents(await persisted(page));
    await failWrite(page, RECOVERY_KEY, true);
    await expectRestored(page, dialogs, fixture('v1.2.1'));
    const journal = JSON.parse((await state(page))[RECOVERY_KEY]);
    assert.equal(journal.committed, false);
    assert.equal(journal.id, (await persisted(page)).recoveryId);
    await page.reload();
    await restorePreviousState(page, dialogs);
    assert.deepEqual(backupContents(await persisted(page)), first);
  });
});

test('concurrent tabs serialize writes, reject the stale draft and keep it in the editor', async () => {
  await withApp(async ({ page, context, dialogs }) => {
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    const second = await context.newPage();
    const secondDialogs = [];
    second.on('dialog', async dialog => {
      secondDialogs.push(dialog.message());
      await dialog.accept();
    });
    await second.goto(url);
    await draftProfile(page, 'Synthetic draft A');
    await draftProfile(second, 'Synthetic draft B');
    const conflict = Promise.race([page, second].map(tab => tab.waitForEvent('dialog', { timeout: 5000 })));
    await Promise.all([page, second].map(tab => tab.getByRole('button', { name: 'Save Profile' }).click()));
    assert.match((await conflict).message(), /Another tab changed saved data/);
    const winningState = await persisted(page);
    const winner = winningState.multiWorldDB.worlds[0].data.profile.worldName;
    assert.ok(['Synthetic draft A', 'Synthetic draft B'].includes(winner));
    const staleTab = winner.endsWith('A') ? second : page;
    const messages = staleTab === second ? secondDialogs : dialogs;
    assert.match(messages.at(-1), /Another tab changed saved data/);
    assert.equal(await staleTab.locator('input[name="worldName"]').inputValue(),
      winner.endsWith('A') ? 'Synthetic draft B' : 'Synthetic draft A');
    assert.deepEqual(await persisted(staleTab), winningState);
  });
});

test('explicit historical migration is repeatable and progress remains isolated across worlds', async () => {
  await withApp(async ({ page, dialogs }) => {
    const historical = fixture('v1.2.1-historical-sanitized');
    await expectRestored(page, dialogs, historical);
    await page.reload();
    await expectRestored(page, dialogs, historical);
    const restored = await persisted(page);
    assert.equal(restored.multiWorldDB.worlds.length, 1);
    assert.deepEqual(restored.multiWorldDB.worlds[0].data, historical.worldDB);
    await page.reload();
    assert.deepEqual(await persisted(page), restored);
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    await page.getByRole('button', { name: /My World/ }).click();
    await page.locator('#worldPicker').selectOption({ label: 'Fixture Beta' });
    await page.waitForFunction(() => document.querySelector('#worldPicker').value === 'fixture-world-beta');
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /Library/ }).click();
    await page.locator('#t1').click();
    await page.locator('#t1:checked').waitFor();
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /My World/ }).click();
    await page.locator('#worldPicker').selectOption({ label: 'Fixture Alpha' });
    await page.waitForFunction(() => document.querySelector('#worldPicker').value === 'fixture-world-alpha');
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /Library/ }).click();
    assert.equal(await page.locator('#t1').isChecked(), false);
    assert.deepEqual(activeProgress(await persisted(page)).gearProgress, fixture('v1.3.0').gearProgress);
  });
});

test('missing primary state with a retained snapshot opens recovery instead of saving defaults', async () => {
  await withApp(async ({ page, dialogs }) => {
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    const first = backupContents(await persisted(page));
    await expectRestored(page, dialogs, fixture('v1.2.1'));
    await page.evaluate(key => localStorage.removeItem(key), STATE_KEY);
    await page.reload();
    assert.match(await page.locator('#storageStatus').innerText(), /saved state is missing.*empty view is unsaved/);
    assert.equal(Object.hasOwn(await state(page), STATE_KEY), false);
    await restorePreviousState(page, dialogs);
    assert.deepEqual(backupContents(await persisted(page)), first);
  });
});

test('browsers without Web Locks can read but cannot make an uncoordinated save', async () => {
  await withApp(async ({ page, dialogs }) => {
    await draftProfile(page, 'Synthetic draft without locks');
    const failure = page.waitForEvent('dialog', { predicate: dialog => dialog.type() === 'alert' });
    await page.getByRole('button', { name: 'Save Profile' }).click();
    assert.match((await failure).message(), /Web Locks/);
    assert.equal(await page.locator('input[name="worldName"]').inputValue(), 'Synthetic draft without locks');
    assert.deepEqual(await state(page), {});
  }, () => {
    Object.defineProperty(navigator, 'locks', { value: undefined });
  });
});

test('4A relationship: notes-only edit retains archived project, phase and multiple dependencies', async () => {
  await withApp(async ({ page, dialogs }) => {
    const backup = fixture('v1.3.0');
    const world = worldOf(backup);
    world.projects[0].archived = true;
    world.tasks.push({ id: 'another-active-task', title: 'Another active task' });
    const edited = world.tasks[0];
    edited.dependencyIds.unshift('another-active-task');
    await expectRestored(page, dialogs, backup);

    const openTaskEditor = async () => {
      await page.getByRole('button', { name: /My World/ }).click();
      await page.getByRole('button', { name: 'All Tasks', exact: true }).click();
      await page.locator('.task').filter({ hasText: edited.title }).getByRole('button', { name: 'Edit' }).click();
    };
    const saveEditor = async () => {
      await page.getByRole('button', { name: 'Save Task' }).click();
      await page.locator('#tf').waitFor({ state: 'detached' });
    };
    const storedTask = async () => worldOf(await persisted(page)).tasks.find(task => task.id === edited.id);

    await openTaskEditor();
    assert.match(await page.locator('#taskProject option:checked').innerText(), /^\[Archived\]/);
    assert.match(await page.locator('#taskPhase option:checked').innerText(), /^\[Archived\]/);
    assert.ok(await page.getByRole('checkbox', { name: /^\[Archived\]/ }).isChecked());
    await page.locator('#tf [name="notes"]').fill('Synthetic notes-only change');
    await saveEditor();
    await page.reload();
    let saved = await storedTask();
    assert.equal(saved.projectId, edited.projectId);
    assert.equal(saved.phaseId, edited.phaseId);
    assert.deepEqual(saved.dependencyIds, edited.dependencyIds);
    assert.equal(saved.notes, 'Synthetic notes-only change');

    const roundTrip = async () => {
      await openSettings(page);
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: /Export all-world backup/ }).click();
      const exported = readFileSync(await (await download).path(), 'utf8');
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      await expectRestored(page, dialogs, exported);
      await page.reload();
      assert.deepEqual(await storedTask(), saved);
    };
    await roundTrip();

    await openTaskEditor();
    await page.locator('#taskProject').selectOption('');
    await page.locator('#taskPhase').selectOption('');
    await page.getByRole('checkbox', { name: /^\[Archived\]/ }).uncheck();
    await saveEditor();
    saved = await storedTask();
    assert.equal(saved.projectId, '');
    assert.equal(saved.phaseId, '');
    assert.deepEqual(saved.dependencyIds, ['another-active-task']);

    await roundTrip();
  });
});

test('4A relationship: changing to an incompatible project requires explicit phase removal', async () => {
  await withApp(async ({ page, dialogs, setConfirmation }) => {
    const backup = fixture('v1.3.0');
    worldOf(backup).projects.push({ id: 'unrelated-project', name: 'Unrelated project' });
    await expectRestored(page, dialogs, backup);
    await page.getByRole('button', { name: /My World/ }).click();
    await page.getByRole('button', { name: 'All Tasks', exact: true }).click();
    await page.locator('.task').first().getByRole('button', { name: 'Edit' }).click();
    setConfirmation(false);
    await page.locator('#taskProject').selectOption('unrelated-project');
    assert.match(dialogs.at(-1), /remove the phase link/);
    assert.equal(await page.locator('#taskProject').inputValue(), 'fixture-project');
    assert.equal(await page.locator('#taskPhase').inputValue(), 'fixture-phase');
    setConfirmation(true);
    await page.locator('#taskProject').selectOption('unrelated-project');
    assert.equal(await page.locator('#taskProject').inputValue(), 'unrelated-project');
    assert.equal(await page.locator('#taskPhase').inputValue(), '');
    await page.getByRole('button', { name: 'Save Task' }).click();
    await page.locator('#tf').waitFor({ state: 'detached' });
    const saved = worldOf(await persisted(page)).tasks[0];
    assert.equal(saved.projectId, 'unrelated-project');
    assert.equal(saved.phaseId, '');
    assert.deepEqual(saved.dependencyIds, ['fixture-archived-task']);
  });
});

test('4A search: typing, deleting, replacing, pasting and clearing preserve the focused input', async () => {
  await withApp(async ({ page, context, dialogs }) => {
    const backup = fixture('v1.3.0');
    worldOf(backup).tasks.push({ id: 'another-task', title: 'Another task', notes: 'Synthetic note' });
    await expectRestored(page, dialogs, backup);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: /My World/ }).click();
    await page.getByRole('button', { name: 'All Tasks', exact: true }).click();
    const search = page.getByRole('textbox', { name: 'Search' });
    await search.click();
    const original = await search.elementHandle();
    await page.keyboard.type('Fixre');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('tu');
    assert.equal(await search.inputValue(), 'Fixture');
    assert.equal(await search.evaluate(input => input.selectionStart), 5);
    assert.equal(await page.locator('.task').count(), 1);
    await page.keyboard.press('Backspace');
    assert.equal(await search.inputValue(), 'Fixtre');
    assert.equal(await page.locator('.task').count(), 0);
    await page.keyboard.press('Control+a');
    await page.keyboard.type('Another');
    assert.match(await page.locator('.task').innerText(), /Another task/);
    await page.evaluate(() => navigator.clipboard.writeText('Synthetic note'));
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+v');
    assert.equal(await search.inputValue(), 'Synthetic note');
    assert.match(await page.locator('.task').innerText(), /Another task/);
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    assert.equal(await search.inputValue(), '');
    assert.equal(await page.locator('.task').count(), 2);
    assert.equal(await original.evaluate(input => input.isConnected && input === document.activeElement), true);
  });
});

test('4A modal: named dialogs contain focus and cancellation keeps the draft', async () => {
  await withApp(async ({ page, dialogs, setConfirmation }) => {
    await page.getByRole('button', { name: /My World/ }).click();
    const trigger = page.getByRole('button', { name: /Quick Task/ });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'New Task' });
    assert.ok(await dialog.isVisible());
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'New Task');
    // Native modal inertness prevents mouse interaction with the underlying controls.
    const home = page.getByRole('button', { name: /Home/, exact: false }).first();
    await assert.rejects(home.click({ timeout: 300 }), /Timeout/);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Cancel');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.name), 'title');
    await page.keyboard.type('Synthetic preserved draft');
    setConfirmation(false);
    await page.keyboard.press('Escape');
    assert.match(dialogs.at(-1), /Discard unsaved changes/);
    assert.equal(await dialog.getByRole('textbox', { name: 'Title' }).inputValue(), 'Synthetic preserved draft');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await dialog.getByRole('textbox', { name: 'Title' }).inputValue(), 'Synthetic preserved draft');
    setConfirmation(true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await trigger.evaluate(button => button === document.activeElement), true);
    await openSettings(page);
    assert.ok(await page.getByRole('dialog', { name: /Settings/ }).isVisible());
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Settings');
  });
});

test('4A modal: profile, project and phase dialogs share the behavior and fallback focus', async () => {
  await withApp(async ({ page }) => {
    await page.getByRole('button', { name: /My World/ }).click();
    await page.getByRole('button', { name: /World Profile/ }).click();
    assert.ok(await page.getByRole('dialog', { name: 'Private World Profile' }).isVisible());
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '＋ Project', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'New Project' });
    await editor.getByRole('textbox', { name: 'Name' }).fill('Synthetic focus project');
    await editor.getByRole('button', { name: 'Save Project' }).click();
    await editor.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'worldPicker');
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByRole('button', { name: '＋ Phase', exact: true }).click();
    const phase = page.getByRole('dialog', { name: 'New Phase' });
    assert.ok(await phase.isVisible());
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'New Phase');
    await phase.getByRole('button', { name: 'Cancel' }).click();
    assert.ok(await page.getByRole('dialog', { name: 'Synthetic focus project' }).isVisible());
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Open');
  });
});

function deployedState() {
  const { multiWorldDB, librarians, gearProgress } = fixture('v1.3.0');
  return { storageVersion: 1, revision: 'synthetic-deployed-revision', recoveryId: null,
    multiWorldDB, librarians, gearProgress };
}

async function writeDeployedState(page) {
  const record = deployedState();
  await page.evaluate(([key, record]) => localStorage.setItem(key, JSON.stringify(record)), [LEGACY_STATE_KEY, record]);
  await page.reload();
  return record;
}

test('5A new worlds start empty and display independent Library and Gear progress immediately', async () => {
  await withApp(async ({ page, dialogs, setWorldName }) => {
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    await page.getByRole('button', { name: /My World/ }).click();
    setWorldName('Synthetic empty world');
    await page.getByRole('button', { name: /Add World/ }).click();
    await page.locator('#worldPicker option').nth(2).waitFor({ state: 'attached' });
    assert.deepEqual(activeProgress(await persisted(page)), emptyProgress);
    async function openProgress(name) {
      await page.getByRole('button', { name: /Back/ }).click();
      await page.getByRole('button', { name, exact: false }).click();
    }
    await openProgress(/Library/);
    assert.match(await page.locator('#libraryWorld').innerText(), /Synthetic empty world/);
    assert.equal(await page.locator('#count').innerText(), '0');
    await page.locator('#t1').click();
    await page.locator('#t1:checked').waitFor();
    await openProgress(/God Gear/);
    assert.match(await page.locator('#gearWorld').innerText(), /Synthetic empty world/);
    assert.equal(await page.locator('#gearPct').innerText(), '0');
    await page.locator('#g0').click();
    await page.locator('#g0:checked').waitFor();
    await openProgress(/My World/);
    await page.locator('#worldPicker').selectOption({ label: 'Fixture Alpha' });
    await page.waitForFunction(() => document.querySelector('#worldPicker').value === 'fixture-world-alpha');
    await openProgress(/Library/);
    assert.match(await page.locator('#libraryWorld').innerText(), /Fixture Alpha/);
    assert.equal(await page.locator('#t1').isChecked(), false);
    await openProgress(/God Gear/);
    assert.equal(await page.locator('#g0').isChecked(), false);
    await page.reload();
    const saved = await persisted(page);
    assert.deepEqual(saved.multiWorldDB.worlds[1].progress, emptyProgress);
    assert.deepEqual(saved.multiWorldDB.worlds[2].progress,
      { librarians: ['Unbreaking III'], gearProgress: { 'Helmet|Protection IV': true } });
  });
});

test('5A archived progress survives restore and confirmed deletion can be undone', async () => {
  await withApp(async ({ page, dialogs, setConfirmation }) => {
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    const original = activeProgress(await persisted(page));
    await page.getByRole('button', { name: /My World/ }).click();
    await page.getByRole('button', { name: 'Archive World' }).click();
    await page.locator('#worldPicker').selectOption({ label: '[Archived] Fixture Alpha' });
    await page.waitForFunction(() => document.querySelector('#worldPicker').value === 'fixture-world-alpha');
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /Library/ }).click();
    assert.equal(await page.locator('#t0').isChecked(), true);
    assert.equal(await page.locator('#t0').isDisabled(), true);
    assert.match(await page.locator('#libraryWorld').innerText(), /Restore this world/);
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /My World/ }).click();
    await page.getByRole('button', { name: 'Restore World' }).click();
    await page.getByRole('button', { name: 'Archive World' }).waitFor();
    setConfirmation(false);
    await page.getByRole('button', { name: 'Delete World' }).click();
    assert.equal((await persisted(page)).multiWorldDB.worlds.length, 2);
    setConfirmation(true);
    await page.getByRole('button', { name: 'Delete World' }).click();
    await page.waitForFunction(() => document.querySelector('#worldPicker').options.length === 1);
    assert.deepEqual(activeProgress(await persisted(page)), emptyProgress);
    await page.reload();
    await restorePreviousState(page, dialogs);
    assert.deepEqual(activeProgress(await persisted(page)), original);
    assert.equal((await persisted(page)).multiWorldDB.worlds.length, 2);
  });
});

test('5A invalid saved data disables both progress editors with recovery guidance', async () => {
  await withApp(async ({ page }) => {
    await page.evaluate(key => localStorage.setItem(key, '{"storageVersion":2}'), STATE_KEY);
    await page.reload();
    const before = await state(page);
    await page.getByRole('button', { name: /Library/ }).click();
    assert.equal(await page.locator('#t0').isDisabled(), true);
    assert.match(await page.locator('#libraryWorld').innerText(), /Select or create a world.*Settings/);
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /God Gear/ }).click();
    assert.equal(await page.locator('#g0').isDisabled(), true);
    assert.match(await page.locator('#gearWorld').innerText(), /Select or create a world.*Settings/);
    assert.deepEqual(await state(page), before);
  });
});

test('5A deployed saved-state migration is confirmed, cancelable and recoverable across schemas', async () => {
  await withApp(async ({ page, dialogs, setConfirmation }) => {
    const legacy = await writeDeployedState(page);
    const original = await state(page);
    assert.match(await page.locator('#storageStatus').innerText(), /globally.*Fixture Alpha/);
    await openSettings(page);
    setConfirmation(false);
    await page.getByRole('button', { name: 'Migrate saved progress' }).click();
    assert.match(dialogs.at(-1), /globally.*Fixture Alpha/);
    assert.deepEqual(await state(page), original);
    await importFile(page, fixture('v1.3.0'));
    await page.waitForFunction(() => !document.querySelector('#importFile').value);
    assert.match(dialogs.at(-1), /globally.*Fixture Alpha/);
    assert.deepEqual(await state(page), original);
    setConfirmation(true);
    await page.getByRole('button', { name: 'Migrate saved progress' }).click();
    await page.locator('#modalRoot .modal').waitFor({ state: 'detached' });
    const migrated = await persisted(page);
    assert.equal(migrated.storageVersion, 2);
    assert.equal((await state(page))[LEGACY_STATE_KEY], original[LEGACY_STATE_KEY]);
    assert.deepEqual(activeProgress(migrated), { librarians: legacy.librarians, gearProgress: legacy.gearProgress });
    assert.deepEqual(migrated.multiWorldDB.worlds[1].progress, emptyProgress);
    assert.deepEqual(JSON.parse((await state(page))[RECOVERY_KEY]).snapshot.state, legacy);
    await page.reload();
    assert.deepEqual(await persisted(page), migrated);
    await restorePreviousState(page, dialogs);
    assert.deepEqual(backupContents(await persisted(page)), backupContents(migrated));
    assert.equal(JSON.parse((await state(page))[RECOVERY_KEY]).snapshot.state.storageVersion, 2);
  });
});

test('5A failed migration state write keeps the old state and retries without duplicating progress', async () => {
  await withApp(async ({ page, dialogs }) => {
    const legacy = await writeDeployedState(page);
    const original = await state(page);
    await failWrite(page, STATE_KEY);
    await openSettings(page);
    const start = dialogs.length;
    const failed = page.waitForEvent('dialog', { predicate: dialog => dialog.type() === 'alert' });
    await page.getByRole('button', { name: 'Migrate saved progress' }).click();
    assert.match((await failed).message(), /storage is full/);
    assert.match(dialogs[start], /Fixture Alpha/);
    const interrupted = await state(page);
    assert.equal(Object.hasOwn(interrupted, STATE_KEY), false);
    assert.equal(interrupted[LEGACY_STATE_KEY], original[LEGACY_STATE_KEY]);
    assert.equal(JSON.parse(interrupted[RECOVERY_KEY]).committed, false);
    await page.reload();
    assert.deepEqual(JSON.parse((await state(page))[LEGACY_STATE_KEY]), legacy);
    await openSettings(page);
    await page.getByRole('button', { name: 'Migrate saved progress' }).click();
    await page.locator('#modalRoot .modal').waitFor({ state: 'detached' });
    assert.deepEqual((await persisted(page)).multiWorldDB.worlds[1].progress, emptyProgress);
  });
});

test('5A invalid version 4 progress is rejected before changing saved data', async () => {
  await withApp(async ({ page, dialogs }) => {
    await expectRestored(page, dialogs, fixture('v1.3.0'));
    const makeBackup = async () => ({
      app: 'Turtle Club Bedrock Companion', exportVersion: 4,
      multiWorldDB: (await persisted(page)).multiWorldDB
    });
    const invalid = await makeBackup();
    invalid.multiWorldDB.worlds[1].progress.gearProgress['Helmet|Mending'] = 'true';
    await expectRejected(page, dialogs, invalid, /worlds\[1\].progress.gearProgress.*true or false/);
    const missing = await makeBackup();
    delete missing.multiWorldDB.worlds[1].progress;
    await expectRejected(page, dialogs, missing, /worlds\[1\].progress.*object/);
    const mixed = await makeBackup();
    mixed.librarians = [];
    await expectRejected(page, dialogs, mixed, /version 4 stores progress inside each world/);
  });
});

test('5B corrupt revised record never falls back to a valid legacy primary', async () => {
  await withApp(async ({ page }) => {
    await writeDeployedState(page);
    await page.evaluate(key => localStorage.setItem(key, '{"storageVersion":2}'), STATE_KEY);
    await page.reload();
    const before = await state(page);
    assert.match(await page.locator('#storageStatus').innerText(), /Saved data could not be read/);
    await openSettings(page);
    assert.equal(await page.getByRole('button', { name: 'Migrate saved progress' }).count(), 0);
    assert.deepEqual(await state(page), before);
  });
});

test('5B concurrent migration and changed legacy source cannot replace newer data', async () => {
  await withApp(async ({ page, context }) => {
    const legacy = await writeDeployedState(page);
    const second = await context.newPage();
    second.on('dialog', dialog => dialog.accept());
    await second.goto(url);
    await openSettings(page);
    await openSettings(second);
    await page.getByRole('button', { name: 'Migrate saved progress' }).click();
    await page.locator('#modalRoot .modal').waitFor({ state: 'detached' });
    const before = await state(page);
    const error = second.waitForEvent('dialog', { predicate: dialog => dialog.type() === 'alert' });
    await second.getByRole('button', { name: 'Migrate saved progress' }).click();
    assert.match((await error).message(), /Another tab changed saved data/);
    assert.deepEqual(await state(second), before);
    assert.deepEqual(JSON.parse(before[LEGACY_STATE_KEY]), legacy);
    await second.close();
  });
  await withApp(async ({ page }) => {
    await writeDeployedState(page);
    await openSettings(page);
    await page.evaluate(key => {
      const state = JSON.parse(localStorage.getItem(key));
      state.revision = 'synthetic-other-tab-change';
      localStorage.setItem(key, JSON.stringify(state));
    }, LEGACY_STATE_KEY);
    const before = await state(page);
    const error = page.waitForEvent('dialog', { predicate: dialog => dialog.type() === 'alert' });
    await page.getByRole('button', { name: 'Migrate saved progress' }).click();
    assert.match((await error).message(), /changed the legacy saved data/);
    assert.deepEqual(await state(page), before);
  });
});

test('5B historical recovery remains independently available with explicit migration confirmation', async () => {
  await withApp(async ({ page, dialogs, setConfirmation }) => {
    const legacy = await writeDeployedState(page);
    const history = structuredClone(legacy);
    history.revision = 'synthetic-older-revision';
    history.librarians = ['Unbreaking III'];
    const record = { version: 1, id: 'synthetic-legacy-recovery', committed: true,
      snapshot: { savedAt: '2026-01-01T12:00:00.000Z', state: history } };
    await page.evaluate(([key, record]) => localStorage.setItem(key, JSON.stringify(record)), [LEGACY_RECOVERY_KEY, record]);
    const before = await state(page);
    await openSettings(page);
    await page.getByRole('button', { name: 'Migrate saved progress' }).click();
    await page.locator('#modalRoot .modal').waitFor({ state: 'detached' });
    const migrated = await persisted(page);
    assert.equal((await state(page))[LEGACY_RECOVERY_KEY], before[LEGACY_RECOVERY_KEY]);
    await openSettings(page);
    setConfirmation(false);
    await page.getByRole('button', { name: 'Restore legacy recovery snapshot' }).click();
    assert.match(dialogs.at(-1), /globally.*Fixture Alpha/);
    assert.deepEqual(await persisted(page), migrated);
    setConfirmation(true);
    await page.getByRole('button', { name: 'Restore legacy recovery snapshot' }).click();
    await page.locator('#modalRoot .modal').waitFor({ state: 'detached' });
    assert.deepEqual(activeProgress(await persisted(page)).librarians, ['Unbreaking III']);
    const afterRestore = await state(page);
    assert.equal(afterRestore[LEGACY_STATE_KEY], before[LEGACY_STATE_KEY]);
    assert.equal(afterRestore[LEGACY_RECOVERY_KEY], before[LEGACY_RECOVERY_KEY]);
    assert.deepEqual(JSON.parse(afterRestore[RECOVERY_KEY]).snapshot.state, migrated);
  });
});

for (const [device, profile] of [['desktop', {}], ['Android emulation', devices['Pixel 7']]]) {
  test('DEF-005 fresh ' + device + ' can browse both catalogs without creating progress records', async () => {
    await withApp(async ({ page }) => {
      assert.deepEqual(await state(page), {});
      const observations = [];
      for (const [panel, check, guidance] of [
        [/Library/, '#t0', '#libraryWorld'],
        [/God Gear/, '#g0', '#gearWorld']
      ]) {
        await page.getByRole('button', { name: panel }).click();
        const checkbox = page.locator(check);
        const disabled = await checkbox.isDisabled();
        observations.push({ disabled, guidance: await page.locator(guidance).innerText() });
        // Invoke the registered change handler even if the native input is disabled.
        await checkbox.evaluate(input => {
          input.checked = true;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await page.waitForFunction(() => !saving);
        await page.getByRole('button', { name: /Back/ }).click();
      }
      await page.getByRole('button', { name: /God Gear/ }).click();
      await page.locator('#items .item').nth(1).click();
      assert.equal(await page.locator('#detail h2').innerText(), 'Chestplate');
      assert.deepEqual(Object.keys(await state(page)), []);
      assert.deepEqual(observations.map(item => item.disabled), [true, true]);
      for (const { guidance } of observations) assert.match(guidance, /create a world|add a world/i);
      await page.reload();
      await page.getByRole('button', { name: /Library/ }).click();
      assert.equal(await page.locator('#t0').isChecked(), false);
      await page.getByRole('button', { name: /Back/ }).click();
      await page.getByRole('button', { name: /God Gear/ }).click();
      assert.equal(await page.locator('#g0').isChecked(), false);
      assert.deepEqual(await state(page), {});
    }, undefined, profile);
  });
}

test('DEF-005 pending world stays locked after other saved edits; confirmed unnamed profile enables progress', async () => {
  await withApp(async ({ page, dialogs, setConfirmation }) => {
    assert.equal(await page.evaluate(() => commitWorldProgress(() => { throw Error('mutation ran'); })), false);
    assert.match(dialogs.at(-1), /Create or select a usable world/);
    assert.deepEqual(await state(page), {});
    await page.getByRole('button', { name: /My World/ }).click();
    await page.getByRole('button', { name: /＋ Project/ }).click();
    await page.locator('#pf [name="name"]').fill('Synthetic pending project');
    await page.getByRole('button', { name: 'Save Project' }).click();
    await page.locator('#pf').waitFor({ state: 'detached' });
    const pending = await persisted(page);
    assert.equal(pending.multiWorldDB.worlds[0].setupPending, true);
    await page.reload();
    await page.getByRole('button', { name: /Library/ }).click();
    assert.equal(await page.locator('#t0').isDisabled(), true);
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /My World/ }).click();
    await page.getByRole('button', { name: 'Edit World' }).click();
    setConfirmation(false);
    await page.getByRole('button', { name: 'Save Profile' }).click();
    assert.equal(await page.locator('#profilef').isVisible(), true);
    assert.deepEqual(await persisted(page), pending);
    setConfirmation(true);
    await page.getByRole('button', { name: 'Save Profile' }).click();
    await page.locator('#profilef').waitFor({ state: 'detached' });
    const confirmed = (await persisted(page)).multiWorldDB.worlds[0];
    assert.equal(confirmed.id, pending.multiWorldDB.activeWorldId);
    assert.equal(confirmed.data.profile.worldName, '');
    assert.equal(Object.hasOwn(confirmed, 'setupPending'), false);
    assert.equal(confirmed.data.projects[0].name, 'Synthetic pending project');
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /Library/ }).click();
    await page.locator('#t0').click();
    await page.locator('#t0:checked').waitFor();
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /God Gear/ }).click();
    await page.locator('#g0').click();
    await page.locator('#g0:checked').waitFor();
    await page.reload();
    assert.deepEqual(activeProgress(await persisted(page)),
      { librarians: ['Mending'], gearProgress: { 'Helmet|Protection IV': true } });
    const before = await state(page);
    await page.getByRole('button', { name: /My World/ }).click();
    await page.getByRole('button', { name: 'Archive World' }).click();
    assert.match(dialogs.at(-1), /Create another active world/);
    await page.getByRole('button', { name: 'Delete World' }).click();
    assert.match(dialogs.at(-1), /Create another world/);
    assert.deepEqual(await state(page), before);
  });
});

test('DEF-005 existing unnamed world retains its identity, data and progress through export, import and undo', async () => {
  await withApp(async ({ page, dialogs }) => {
    const legacy = fixture('v1.3.0');
    const unnamed = legacy.multiWorldDB.worlds[0];
    unnamed.data.profile.worldName = '';
    const expected = { ...unnamed, progress: { librarians: legacy.librarians, gearProgress: legacy.gearProgress } };
    const backup = { app: legacy.app, exportVersion: 4, multiWorldDB: {
      ...legacy.multiWorldDB, schemaVersion: 4,
      worlds: [expected, { ...legacy.multiWorldDB.worlds[1], progress: emptyProgress }]
    } };
    await page.evaluate(([key, data]) => localStorage.setItem(key, JSON.stringify(data)), [STATE_KEY, {
      storageVersion: 2, revision: 'synthetic-existing-unnamed', recoveryId: null, multiWorldDB: backup.multiWorldDB
    }]);
    await page.reload();
    assert.deepEqual((await persisted(page)).multiWorldDB.worlds[0], expected);
    await page.getByRole('button', { name: /Library/ }).click();
    assert.equal(await page.locator('#t0').isEnabled(), true);
    assert.equal(await page.locator('#t0').isChecked(), true);
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /God Gear/ }).click();
    assert.equal(await page.locator('#g0').isEnabled(), true);
    await openSettings(page);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: /Export all-world backup/ }).click();
    const exported = readFileSync(await (await download).path(), 'utf8');
    assert.deepEqual(JSON.parse(exported).multiWorldDB.worlds[0], expected);
    await expectRestored(page, dialogs, fixture('v1.2.1'));
    await restorePreviousState(page, dialogs);
    assert.deepEqual((await persisted(page)).multiWorldDB.worlds[0], expected);
    await expectRestored(page, dialogs, exported);
    await page.reload();
    assert.deepEqual((await persisted(page)).multiWorldDB.worlds[0], expected);
  });
});

test('DEF-005 legacy migration rejects an unconfirmed destination and accepts a confirmed selection', async () => {
  await withApp(async ({ page, dialogs, setConfirmation }) => {
    const legacy = fixture('v1.3.0');
    legacy.multiWorldDB.worlds[0].setupPending = true;
    await expectRejected(page, dialogs, legacy, /choose a confirmed world/);
    const original = deployedState();
    original.multiWorldDB.worlds[0].setupPending = true;
    await page.evaluate(([key, data]) => localStorage.setItem(key, JSON.stringify(data)), [LEGACY_STATE_KEY, original]);
    await page.reload();
    assert.match(await page.locator('#storageStatus').innerText(), /Legacy saved data could not be read/);
    await openSettings(page);
    assert.equal(await page.getByRole('button', { name: 'Migrate saved progress' }).count(), 0);
    assert.equal(Object.hasOwn(await state(page), STATE_KEY), false);
    assert.equal(Object.hasOwn(await state(page), RECOVERY_KEY), false);
    assert.deepEqual(JSON.parse((await state(page))[LEGACY_STATE_KEY]), original);
    // Select a confirmed destination in the legacy model, then explicitly approve migration.
    original.multiWorldDB.activeWorldId = original.multiWorldDB.worlds[1].id;
    await page.evaluate(([key, data]) => localStorage.setItem(key, JSON.stringify(data)), [LEGACY_STATE_KEY, original]);
    await page.reload();
    await openSettings(page);
    setConfirmation(false);
    await page.getByRole('button', { name: 'Migrate saved progress' }).click();
    assert.match(dialogs.at(-1), /Assign it to Fixture Beta/);
    assert.equal(Object.hasOwn(await state(page), STATE_KEY), false);
    setConfirmation(true);
    await page.getByRole('button', { name: 'Migrate saved progress' }).click();
    await page.locator('#modalRoot .modal').waitFor({ state: 'detached' });
    const saved = await persisted(page);
    assert.deepEqual(activeProgress(saved), { librarians: original.librarians, gearProgress: original.gearProgress });
    assert.deepEqual(saved.multiWorldDB.worlds[0].progress, emptyProgress);
    assert.equal(saved.multiWorldDB.worlds[0].setupPending, true);
    assert.deepEqual(JSON.parse((await state(page))[LEGACY_STATE_KEY]), original);
  });
});

// Browser history traversal is a desktop Chromium proxy for Android system Back.
test('system Back returns from each dashboard card and stays synchronized with in-app Back', async () => {
  await withApp(async ({page}) => {
    for(const name of ['My World','Library','God Gear','World Tools']){
      await page.getByRole('button',{name:new RegExp(name)}).click();
      await page.goBack();
      await page.locator('#home.active').waitFor();
    }
    await page.getByRole('button',{name:/My World/}).click();
    await page.getByRole('button',{name:/Back/}).click();
    await page.locator('#home.active').waitFor();
    await page.getByRole('button',{name:/Library/}).click();
    await page.goBack();
    await page.locator('#home.active').waitFor();
  });
});
test('system Back from a card editor respects draft cancellation before leaving the card', async () => {
  await withApp(async ({page,setConfirmation}) => {
    await page.getByRole('button',{name:/My World/}).click();
    await page.getByRole('button',{name:/World Profile/}).click();
    await page.locator('input[name="worldName"]').fill('Unsaved draft');
    setConfirmation(false);
    await page.goBack();
    await page.locator('dialog[open]').waitFor();
    assert.equal(await page.locator('input[name="worldName"]').inputValue(),'Unsaved draft');
    setConfirmation(true);
    await page.goBack();
    await page.locator('dialog').waitFor({state:'detached'});
    await page.locator('#world.active').waitFor();
    await page.goBack();
    await page.locator('#home.active').waitFor();
  });
});
