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

async function withApp(run) {
  // Phase 1 covers app code. Disable service workers and block external requests.
  const context = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 390, height: 844 }
  });
  await context.route('**/*', route => {
    return new URL(route.request().url()).origin === url ? route.continue() : route.abort();
  });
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
    await run({ page, dialogs, setWorldName: value => { worldName = value; } });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const state = page => page.evaluate(() => Object.fromEntries(Object.entries(localStorage)));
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
    const saved = await state(page);
    const multi = JSON.parse(saved['tc-worlds-v13']);
    assert.equal(multi.worlds.length, 1);
    assert.equal(multi.activeWorldId, multi.worlds[0].id);
    assert.deepEqual(multi.worlds[0].data, legacy.worldDB);
    assert.deepEqual(JSON.parse(saved['tc-libs']), legacy.librarians);
    assert.deepEqual(JSON.parse(saved['tc-gear-v11']), legacy.gearProgress);
  });
});

test('sanitized historical V1.2.1 export survives restore, version 3 round trip and reload', async () => {
  await withApp(async ({ page, dialogs }) => {
    const historical = readFileSync(path.join(__dirname, 'fixtures/v1.2.1-historical-sanitized.json'));
    const backup = JSON.parse(historical);
    await expectRestored(page, dialogs, historical.toString('utf8'));

    const imported = await state(page);
    const multi = JSON.parse(imported['tc-worlds-v13']);
    const world = multi.worlds[0].data;
    assert.equal(multi.worlds.length, 1);
    assert.equal(multi.activeWorldId, multi.worlds[0].id);
    assert.equal(world.profile.locations.length, 5);
    assert.equal(typeof world.profile.seed, 'string');
    assert.ok(world.profile.locations.every(location => typeof location.coords === 'string'));
    assert.deepEqual(world, backup.worldDB);

    const librarians = JSON.parse(imported['tc-libs']);
    const gearProgress = JSON.parse(imported['tc-gear-v11']);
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
    const restored = await state(page);
    for (const key of ['tc-worlds-v13', 'tc-libs', 'tc-gear-v11']) {
      assert.deepEqual(JSON.parse(restored[key]), JSON.parse(imported[key]));
    }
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
    const saved = JSON.parse((await state(page))['tc-worlds-v13']);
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
    assert.equal(await page.locator('.project').count(), 0);
    await page.locator('#worldHome select').selectOption({ label: 'Synthetic first world' });
    assert.equal(await page.locator('.project b').textContent(), 'Synthetic project');
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /Library/ }).click();
    await page.locator('#t0').check();
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /God Gear/ }).click();
    await page.locator('#g0').check();
    assert.equal(await page.locator('#g0').isChecked(), true);
    await page.getByRole('button', { name: /Back/ }).click();
    await page.getByRole('button', { name: /World Tools/ }).click();
    assert.equal(await page.getByRole('heading', { name: 'World Tools' }).isVisible(), true);
    assert.equal(await page.getByRole('link', { name: /Open .* Finder/ }).count(), 4);
    await page.reload();
    const saved = await state(page);
    assert.ok(JSON.parse(saved['tc-libs']).includes('Mending'));
    assert.equal(JSON.parse(saved['tc-gear-v11'])['Helmet|Protection IV'], true);
    assert.equal(JSON.parse(saved['tc-worlds-v13']).worlds.length, 2);
  });
});
