import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, shell } from 'electron';

const cwd = process.cwd();
const temp = await realpath(process.env.MAP_MARKER_E2E_CAPTURE);
const local = file => pathToFileURL(join(cwd, file)).href;
const { registerAppScheme } = await import(local('src/main/app-protocol.js'));
const { startDesktop } = await import(local('src/main/desktop.js'));
const { createProjectService } = await import(local('src/worker/project/index.js'));
const { createLegacyMethods } = await import(local('src/worker/project/legacy-service.js'));
const { fingerprintMap, parseMap } = await import(local('src/shared/map/index.js'));
const { legacyStorageKeys } = await import(local('src/legacy/legacyMigrator.js'));
const mapPath = resolve(cwd, '../stmc-map/二楼20261112.stcmx');
const backupPath = join(temp, '换机 副本.mapproject');
const projectPath = join(temp, '旧试标 迁移.mapproject');
const legacyPath = join(temp, '诸暨旧标注备份.json');
const evidence = join(temp, 'evidence');
app.setPath('userData', join(temp, 'profile'));
app.setPath('documents', temp);
app.on('window-all-closed', () => {});
registerAppScheme();

async function seedLegacyProject() {
  let receive;
  const result = new Promise(resolve => { receive = resolve; });
  const service = createProjectService({
    extensions: createLegacyMethods(),
    emit: event => { if (event.event === 'job.result') receive(event); },
  });
  const value = reply => {
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply.value;
  };
  const send = (method, params) => service.dispatch(method, params).then(value);
  try {
    const { sessionId } = await send('project.create', { path: projectPath, name: '诸暨市图书馆' });
    await send('legacy.prepare', { sessionId, backupPath: legacyPath, mapPath });
    const prepared = value(await result);
    assert.ok(prepared.canCommit);
    const committed = await send('legacy.commit', {
      sessionId, previewId: prepared.previewId, confirmed: true, mutationId: randomUUID(),
    });
    return await send('map.getVersion', { sessionId, mapId: committed.mapId, versionId: committed.version.versionId });
  } finally { await service.close(); }
}

async function main() {
  await app.whenReady();
  await mkdir(evidence, { recursive: true });
  const mapBytes = await readFile(mapPath);
  const asset = await fingerprintMap(mapBytes);
  const keys = legacyStorageKeys(asset.contentId, 0);
  const browserBackup = process.env.MAP_MARKER_LEGACY_BACKUP;
  const raw = browserBackup ? await readFile(browserBackup, 'utf8') : JSON.stringify({
    format: 'legacy-backup', version: 1, toolVersion: '1.0.2', detectorVersion: '1.0.0',
    map: { ...asset, scannedOffset: 0, parse: parseMap(mapBytes), fileName: '二楼20261112.stcmx' },
    storage: { [keys.review]: null, [keys.annotation]: null, [keys.offset]: null, [keys.backup]: null },
  });
  const bundle = JSON.parse(raw);
  const expectedActive = bundle.snapshot?.shelves.filter(shelf => shelf.lifecycle === 'active').length ?? 66;
  const expectedDeleted = bundle.snapshot?.shelves.filter(shelf => shelf.lifecycle === 'deleted').length ?? 0;
  const expectedOffset = bundle.exportOffset ?? { x: -2, y: 2 };
  await writeFile(legacyPath, raw);
  const migrated = await seedLegacyProject();
  assert.equal(migrated.snapshot.shelves.filter(shelf => shelf.lifecycle === 'active').length, expectedActive);
  assert.equal(migrated.snapshot.shelves.filter(shelf => shelf.lifecycle === 'deleted').length, expectedDeleted);
  const location = join(temp, '默认项目');
  await mkdir(location);
  const createdPath = join(location, '最近项目验收.mapproject');
  const targets = [createdPath, projectPath];
  const revealed = [];
  const showItemInFolder = shell.showItemInFolder;
  shell.showItemInFolder = path => revealed.push(path);
  const errors = [];
  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
    contents.on('preload-error', (_event, path, error) => errors.push(path + ': ' + error.message));
  });
  const desktop = await startDesktop({ show: false, nativeDialog: {
    async showOpenDialog(_window, options) {
      if (options.properties?.includes('openDirectory')) return { canceled: false, filePaths: [location] };
      if (options.properties?.includes('openFile')) return { canceled: false, filePaths: [targets.shift()] };
      throw Error('unexpected open: ' + options.title);
    },
    async showSaveDialog(_window, options) {
      if (options.title === '备份地图标注项目') return { canceled: false, filePath: backupPath };
      throw Error('unexpected save: ' + options.title);
    },
  } });
  const call = (browser, fn, ...args) => browser.webContents.executeJavaScript(
    '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', true,
  );
  const wait = async (browser, fn, ...args) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const value = await call(browser, fn, ...args);
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw Error('Timeout for ' + fn.toString() + ' – ' + errors.join('; ') + '\n' +
      await call(browser, () => document.body.innerText.slice(0, 2400)));
  };
  const byText = (browser, text, selector = 'button') => call(browser, (text, selector) => {
    const target = [...document.querySelectorAll(selector)].find(node => node.textContent.trim() === text &&
      !node.disabled && node.getClientRects().length);
    if (!target) return false;
    target.click();
    return true;
  }, text, selector);
  const exists = (selector, text) => [...document.querySelectorAll(selector)].some(node =>
    node.getClientRects().length > 0 && (!text || node.textContent.includes(text)));
  const proofs = {};
  const capture = async (browser, id, selector) => {
    const state = await call(browser, selector => {
      const box = node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      };
      return { css: [innerWidth, innerHeight], dpr: devicePixelRatio,
        mask: box(document.getElementById('modal-layer')), panel: box(document.querySelector(selector)),
        hubVisible: document.getElementById('hub').getClientRects().length > 0 };
    }, selector);
    assert.deepEqual(state.css, [1440, 900]);
    assert.equal(state.mask.y, 40);
    await writeFile(join(evidence, id + '.png'), (await browser.capturePage()).toPNG());
    proofs[id] = state;
  };
  try {
    const page = await desktop.openHub();
    await wait(page, exists, '#hub-settings');
    assert.equal(await call(page, () => document.querySelectorAll('#migrate-project').length), 0);
    assert.ok(!await byText(page, '打开换机备份'));
    const hubLayout = await call(page, () => {
      const settings = document.querySelector('#hub-settings');
      const watermark = document.querySelector('.hub-map-watermark');
      return {
        illustration: Boolean(document.querySelector('.hub-illustration')),
        watermark: Boolean(watermark?.querySelector('svg')),
        watermarkPointerEvents: getComputedStyle(watermark).pointerEvents,
        controls: ['new-project', 'open-project'].map(id => document.getElementById(id).textContent.trim()),
        settingsWidth: settings.getBoundingClientRect().width,
        settingsIcon: Boolean(settings.querySelector('svg')),
        settingsName: settings.getAttribute('aria-label'),
        titleSize: parseFloat(getComputedStyle(document.querySelector('.hub-controls h1')).fontSize),
      };
    });
    assert.equal(hubLayout.illustration, false);
    assert.equal(hubLayout.watermark, true);
    assert.equal(hubLayout.watermarkPointerEvents, 'none');
    assert.deepEqual(hubLayout.controls, ['新建项目', '打开项目']);
    assert.ok(hubLayout.settingsWidth <= 40 && hubLayout.settingsIcon);
    assert.equal(hubLayout.settingsName, '默认位置设置');
    assert.ok(hubLayout.titleSize <= 24);
    await call(page, () => document.querySelector('#hub-settings').click());
    await wait(page, value => document.querySelector('#hub-default-project-dir')?.value === value, join(temp, '地图标注项目'));
    assert.ok(await byText(page, '选择位置…'));
    await wait(page, value => document.querySelector('#hub-default-project-dir')?.value === value, location);
    await capture(page, '07', '[aria-label="默认位置设置"]');
    assert.equal(proofs['07'].hubVisible, true);
    assert.ok(await byText(page, '完成'));

    const openNew = async () => {
      await call(page, () => document.querySelector('#new-project').click());
      await wait(page, value => document.querySelector('#new-project-directory')?.value === value, location);
      await call(page, () => {
        const field = document.querySelector('[aria-label="项目名称"]');
        field.value = '最近项目验收';
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      assert.ok(await byText(page, '创建项目'));
    };
    await openNew();
    await wait(page, exists, '#back-to-hub');
    await call(page, () => document.querySelector('#back-to-hub').click());
    await wait(page, exists, '.recent-actions');
    const firstBytes = await readFile(createdPath);
    assert.match(await call(page, () => document.querySelector('[data-recent-opened-at]').textContent),
      /\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/);
    const recent = await call(page, () => ({
      width: document.querySelector('.recent-projects').getBoundingClientRect().width,
      location: document.querySelector('[data-recent-location]').textContent.trim(),
      actions: [...document.querySelectorAll('.recent-actions button')].map(button => button.textContent.trim()),
    }));
    assert.ok(recent.width >= 960, JSON.stringify(recent));
    assert.equal(recent.location, location);
    assert.deepEqual(recent.actions, ['打开', '删除']);
    await call(page, () => document.querySelector('[data-recent-location]').click());
    for (let attempt = 0; attempt < 100 && !revealed.length; attempt++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(revealed, [createdPath]);
    await openNew();
    await wait(page, exists, '[aria-label="新建本地项目"] .form-error', '同名');
    assert.deepEqual(await readFile(createdPath), firstBytes);
    assert.ok(await byText(page, '取消'));
    assert.ok(await byText(page, '删除'));
    assert.ok(await byText(page, '仅从最近列表移除'));
    await wait(page, () => document.querySelectorAll('.recent-row').length === 0);
    assert.deepEqual(await readFile(createdPath), firstBytes);
    await call(page, () => document.querySelector('#open-project').click());
    await wait(page, exists, '#back-to-hub');
    await call(page, () => document.querySelector('#back-to-hub').click());
    await wait(page, exists, '.recent-actions');
    assert.ok(await byText(page, '删除'));
    await call(page, () => document.querySelector('[data-delete-project-file]').click());
    assert.ok(await byText(page, '删除记录及本地文件'));
    await wait(page, () => document.querySelectorAll('.recent-row').length === 0);
    await assert.rejects(readFile(createdPath), { code: 'ENOENT' });

    await call(page, () => document.querySelector('#open-project').click());
    await wait(page, exists, '[data-display-code="S006"]');
    await call(page, () => document.querySelector('[data-panel="tools"]').click());
    await wait(page, exists, '#side-content', '备份项目…');
    assert.ok(await byText(page, '备份项目…'));
    await wait(page, exists, '.project-backup-dialog', '备份已保存');
    await wait(page, exists, '.project-backup-dialog', '完整性校验　ok');
    await capture(page, '08', '.project-backup-dialog');
    assert.equal(proofs['08'].hubVisible, false);
    assert.ok(await byText(page, '完成'));
    await desktop.openLocalFile(backupPath);
    const copy = BrowserWindow.getAllWindows().find(window => window !== page);
    assert.ok(copy);
    await wait(copy, exists, '[data-display-code="S006"]');
    const copiedState = await call(copy, async () => {
      const project = (await window.mapMarker.project.current()).value;
      const map = project.maps[0];
      const version = (await window.mapMarker.map.getVersion({
        sessionId: project.sessionId, mapId: map.mapId, versionId: map.draftVersionId,
      })).value;
      return { sessionId: project.sessionId, count: version.snapshot.shelves.length, offset: version.calibration.offsetM };
    });
    const originalId = await call(page, async () => (await window.mapMarker.project.current()).value.sessionId);
    assert.notEqual(copiedState.sessionId, originalId);
    assert.equal(copiedState.count, migrated.snapshot.shelves.length);
    assert.deepEqual(copiedState.offset, expectedOffset);
    assert.deepEqual(errors, []);
    await writeFile(join(evidence, 'capture.json'), JSON.stringify({ ...proofs,
      hubLayout, recentWidth: recent.width, recentPathRevealed: revealed[0] === createdPath,
      backupReopened: true, shelves: copiedState.count, offset: copiedState.offset, errors,
    }, null, 2) + '\n');
    console.log(JSON.stringify({ T13: 'PASS', evidence, boards: proofs, copiedState, errors }));
  } finally {
    shell.showItemInFolder = showItemInFolder;
    await desktop.dispose();
  }
}
void main().then(async () => {
  for (const name of ['profile', '换机 副本.mapproject', '旧试标 迁移.mapproject', '诸暨旧标注备份.json']) {
    await rm(join(temp, name), { recursive: true, force: true });
  }
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
