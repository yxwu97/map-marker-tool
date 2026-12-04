import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow } from 'electron';

const cwd = process.cwd();
const temp = process.env.MAP_MARKER_E2E_CAPTURE;
const local = file => pathToFileURL(join(cwd, file)).href;
const { registerAppScheme } = await import(local('src/main/app-protocol.js'));
const { startDesktop } = await import(local('src/main/desktop.js'));
const { fingerprintMap, parseMap } = await import(local('src/shared/map/index.js'));
const { legacyStorageKeys } = await import(local('src/legacy/legacyMigrator.js'));
const mapPath = resolve(cwd, '../stmc-map/二楼20261112.stcmx');
const backupPath = join(temp, '换机 副本.mapproject');
const projectPath = join(temp, '旧试标 迁移.mapproject');
const legacyPath = join(temp, '诸暨旧标注备份.json');
const evidence = join(temp, 'evidence');
app.setPath('userData', join(temp, 'profile'));
app.on('window-all-closed', () => {});
registerAppScheme();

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
  const errors = [];
  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
    contents.on('preload-error', (_event, path, error) => errors.push(path + ': ' + error.message));
  });
  const desktop = await startDesktop({ show: false, nativeDialog: {
    async showOpenDialog(_window, options) {
      if (options.title === '选择旧标注备份') return { canceled: false, filePaths: [legacyPath] };
      if (options.title === '选择地图底图') return { canceled: false, filePaths: [mapPath] };
      throw Error('unexpected open: ' + options.title);
    },
    async showSaveDialog(_window, options) {
      if (options.title === '新建地图标注项目') return { canceled: false, filePath: projectPath };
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
    await wait(page, exists, '#migrate-project');
    await call(page, () => document.getElementById('migrate-project').click());
    await wait(page, exists, '.legacy-migration-dialog', '核对旧标注备份');
    await call(page, () => {
      const input = document.querySelector('[aria-label="新建目标项目名称"]');
      input.value = '诸暨市图书馆';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    assert.ok(await byText(page, '新建目标项目…'));
    await wait(page, exists, '.legacy-migration-dialog', '目标项目　诸暨市图书馆');
    await call(page, () => {
      const button = [...document.querySelectorAll('.legacy-migration-dialog section')].find(node =>
        node.querySelector('strong')?.textContent === '旧标注备份').querySelector('button');
      button.click();
    });
    await wait(page, exists, '.legacy-migration-dialog', '诸暨旧标注备份.json');
    await call(page, () => {
      const button = [...document.querySelectorAll('.legacy-migration-dialog section')].find(node =>
        node.querySelector('strong')?.textContent === '对应原底图').querySelector('button');
      button.click();
    });
    await wait(page, exists, '.legacy-migration-dialog', '二楼20261112.stcmx');
    assert.ok(await byText(page, '核对并预览'));
    await wait(page, exists, '.legacy-migration-dialog', `导入前核对　区域 2　书架 ${expectedActive}　已删除 ${expectedDeleted}`);
    await capture(page, '07', '.legacy-migration-dialog');
    assert.ok(await byText(page, '打开叠图预览'));
    await wait(page, exists, 'canvas[aria-label="旧记录与迁移标注叠图"]');
    assert.equal(proofs['07'].hubVisible, true);
    assert.ok(await byText(page, '确认迁移'));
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
    assert.equal(copiedState.count, 66);
    assert.deepEqual(copiedState.offset, expectedOffset);
    assert.deepEqual(errors, []);
    await writeFile(join(evidence, 'capture.json'), JSON.stringify({ ...proofs,
      backupReopened: true, shelves: copiedState.count, offset: copiedState.offset, errors,
    }, null, 2) + '\n');
    console.log(JSON.stringify({ T13: 'PASS', evidence, boards: proofs, copiedState, errors }));
  } finally {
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
