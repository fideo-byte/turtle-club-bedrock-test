const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const path = require('node:path');
const { after, before, test } = require('node:test');

const { chromium } = require(process.env.PHASE1_PLAYWRIGHT || 'playwright');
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

async function withApp(run, init) {
  // These regressions cover app code with service workers and external requests blocked.
  const context = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 390, height: 844 }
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
  page.on('dialog', async dialog => {
    dialogs.push(dialog.message());
    await dialog.accept(dialog.type() === 'prompt' ? worldName : undefined);
  });
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(url);
    await run({ page, context, dialogs, setWorldName: value => { worldName = value; } });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const STATE_KEY = 'turtle-club:bedrock-test:state:v1';
const RECOVERY_KEY = 'turtle-club:bedrock-test:recovery:v1';
const state = page => page.evaluate(() => Object.fromEntries(Object.entries(localStorage)));
const persisted = async page => JSON.parse((await state(page))[STATE_KEY]);
const backupContents = ({ multiWorldDB, librarians, gearProgress }) => ({ multiWorldDB, librarians, gearProgress });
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
    assert.deepEqual(saved.librarians, legacy.librarians);
    assert.deepEqual(saved.gearProgress, legacy.gearProgress);
  });
});

test('sanitized historical V1.2.1 export survives restore, version 3 round trip and reload', async () => {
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

    const librarians = imported.librarians;
    const gearProgress = imported.gearProgress;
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
    assert.equal(exported.exportVersion, 3);
    assert.deepEqual(exported.multiWorldDB, multi);
    assert.deepEqual(exported.librarians, librarians);
    assert.deepEqual(exported.gearProgress, gearProgress);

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

test('version 3 imports and exports an equivalent backup through Settings', async () => {
  await withApp(async ({ page, dialogs }) => {
    const backup = fixture('v1.3.0');
    await expectRestored(page, dialogs, backup);
    await openSettings(page);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: /Export all-world backup/ }).click();
    const exported = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
    assert.match(exported.exportedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual({ ...exported, exportedAt: backup.exportedAt }, backup);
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
    assert.ok(saved.librarians.includes('Mending'));
    assert.equal(saved.gearProgress['Helmet|Protection IV'], true);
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
    assert.deepEqual((await persisted(page)).librarians, []);
    assert.deepEqual((await persisted(page)).gearProgress, {});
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
    const failure = page.waitForEvent('dialog');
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

test('explicit historical migration is repeatable and progress stays global across worlds', async () => {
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
    assert.equal(await page.locator('#t1').isChecked(), true);
    assert.deepEqual((await persisted(page)).gearProgress, fixture('v1.3.0').gearProgress);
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
    const failure = page.waitForEvent('dialog');
    await page.getByRole('button', { name: 'Save Profile' }).click();
    assert.match((await failure).message(), /Web Locks/);
    assert.equal(await page.locator('input[name="worldName"]').inputValue(), 'Synthetic draft without locks');
    assert.deepEqual(await state(page), {});
  }, () => {
    Object.defineProperty(navigator, 'locks', { value: undefined });
  });
});
