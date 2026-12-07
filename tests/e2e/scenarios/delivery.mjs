import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, utilityProcess } from 'electron';

const sandbox = process.env.MAP_MARKER_E2E_CAPTURE;
const src = path => pathToFileURL(resolve(path)).href;
const { registerAppScheme } = await import(src('src/main/app-protocol.js'));
const { startDesktop } = await import(src('src/main/desktop.js'));
const { createProjectService } = await import(src('src/worker/project/index.js'));
const { createToolMethods } = await import(src('src/worker/project/tools-service.js'));
const { openProjectDb } = await import(src('src/worker/db/index.js'));
const clockWorker = fileURLToPath(new URL('./delivery-clock.mjs', import.meta.url));
const mapPath = resolve('../stmc-map/二楼20261112.stcmx');
const projectPath = join(sandbox, '诸暨 二楼.mapproject');
const outputDir = join(sandbox, '四类 台账');
await mkdir(outputDir, { recursive: true });
await mkdir(join(sandbox, 'profile'), { recursive: true });
app.setPath('userData', join(sandbox, 'profile'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
registerAppScheme();
app.on('window-all-closed', () => {});

const fromResult = result => {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
};
async function seed() {
  let respond;
  const ready = new Promise(resolve => { respond = resolve; });
  const service = createProjectService({
    extensions: createToolMethods(),
    emit: event => { if (event.event === 'job.result') respond(event); },
  });
  const send = (method, input) => service.dispatch(method, input).then(fromResult);
  try {
    const { sessionId } = await send('project.create', { path: projectPath, name: '诸暨市图书馆' });
    await send('map.prepareImport', { sessionId, name: '二楼', path: mapPath });
    const { previewId } = fromResult(await ready);
    const { mapId, version } = await send('map.commitImport', { sessionId, previewId, mutationId: randomUUID() });
    const scope = { sessionId, mapId, versionId: version.versionId };
    const boundaries = [
      [[1, 1], [1, 11], [11, 11], [11, 1]],
      [[6, 6], [6, 16], [16, 16], [16, 6]],
    ];
    for (const [expectedRevision, boundaryGrid] of boundaries.entries()) {
      await send('draft.apply', { ...scope, expectedRevision, mutationId: randomUUID(),
        kind: 'region.create', boundaryGrid, shelfIds: [] });
    }
    await send('tools.updateCalibration', {
      ...scope, expectedRevision: boundaries.length, mutationId: randomUUID(),
      offsetM: { x: -2, y: 2 }, mode: 'manualOffset', controlPoints: [], confirmed: true,
    });
  } finally {
    await service.close();
  }
}

async function scenario() {
  await seed();
  const files = [];
  const defaultNames = [];
  let opens = 0;
  const alternateMap = resolve('../stmc-map/data/南昌县图书馆/南昌县图书馆二楼20261022.stcmx');
  const nativeDialog = {
    async showSaveDialog(_window, options) {
      const name = options.defaultPath;
      assert.ok(name, options.title);
      defaultNames.push(name);
      const path = join(outputDir, `${String(files.length + 1).padStart(2,'0')}-${name}`);
      files.push(path);
      return { canceled: false, filePath: path };
    },
    async showOpenDialog() {
      return { canceled: false, filePaths: [opens++ === 0 ? mapPath : alternateMap] };
    },
  };
  const errors = [];
  app.on('web-contents-created', (_event, contents) => contents.on('console-message', event => {
    if (event.level === 'error') errors.push(event.message);
  }));
  const desktop = await startDesktop({
    nativeDialog,
    show: false,
    forkWorker: () => utilityProcess.fork(clockWorker, [], { env: { ...process.env, TZ: 'Asia/Shanghai' } }),
  });
  try {
    await desktop.openLocalFile(projectPath);
    const window = BrowserWindow.getAllWindows()[0];
    const dimensions = {};
    const js = (fn, ...args) => window.webContents.executeJavaScript(
      '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', true,
    );
    const wait = async (fn, ...args) => {
      const end = Date.now() + 10_000;
      while (Date.now() < end) {
        const result = await js(fn, ...args);
        if (result) return result;
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      throw new Error('Timed out: ' + fn.toString() + '\n ' + JSON.stringify(errors) +
        '\n' + await js(() => document.body.innerText.slice(-1800)));
    };
    const exists = selector => Boolean(document.querySelector(selector));
    const click = selector => js(selector => document.querySelector(selector)?.click(), selector);
    const textButton = query => js(query => [...document.querySelectorAll('button')].find(button =>
      button.getClientRects().length && button.textContent.trim() === query)?.click(), query);
    const awaitText = query => wait(query => document.body.innerText.includes(query), query);
    const awaitFile = async count => {
      const stop = Date.now() + 8000;
      while (Date.now() < stop) {
        const found = await readdir(outputDir);
        if (found.length >= count && files[count - 1]) {
          try { return await readFile(files[count - 1]); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
        }
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      throw new Error('output not saved: ' + count + ' / ' + await js(() => document.body.innerText.slice(-1800)));
    };
    const record = async (selector, key) => {
      dimensions[key] = await js(selector => {
        const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
        return [x, y, width, height];
      }, selector);
      if (key !== 'overlay') {
        await js(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await writeFile(join(sandbox, key + '.png'), (await window.capturePage()).toPNG());
      }
    };

    const readMap = () => js(async () => {
      const { workbench } = await import('mapmarker://app/renderer/workbench/core/app.js');
      const { snapshot, version, calibration, parse, map } = workbench.context();
      return { snapshot, versionId: version.versionId, calibration, parse, file: version.sourceFilename,
        status: version.status, parent: version.parentVersionId, restore: version.canRestoreBeforeReplace,
        published: map.currentPublishedId };
    });
    async function changedFrom(versionId) {
      await wait(async id => {
        const { workbench } = await import('mapmarker://app/renderer/workbench/core/app.js');
        return workbench.context().versionId !== id && !document.querySelector('.replace-basemap, .replace-restore-dialog');
      }, versionId);
      return readMap();
    }
    async function exportMenu(id, count) {
      await click('[data-command="export.menu"]');
      await wait(exists, '[data-command-item="' + id + '"]');
      await click('[data-command-item="' + id + '"]');
      return awaitFile(count);
    }
    async function chooseReplacement() {
      await textButton('更换底图…');
      await wait(exists, '.replace-basemap');
      await textButton('选择底图…');
    }
    async function restore(before, after) {
      await textButton('恢复原数据');
      await wait(exists, '.replace-restore-dialog');
      await textButton('确认恢复');
      const restored = await changedFrom(after.versionId);
      for (const name of ['snapshot', 'calibration', 'parse', 'file']) {
        assert.deepEqual(restored[name], before[name], '恢复 ' + name);
      }
      return restored;
    }

    await awaitText('已保存');
    const original = await readMap();
    assert.equal(original.status, 'draft');
    assert.equal(original.published, null);
    assert.equal(await js(() => document.querySelectorAll('#version, #publish').length), 0);
    await js(async () => {
      const { workbench } = await import('mapmarker://app/renderer/workbench/core/app.js');
      const context = workbench.context();
      workbench.selectRegion(context.snapshot.regions.find(region => region.boundaryMode === 'manual').id, { show: true });
      workbench.updateView({ ...context.view, rotation: 90, flipX: true });
    });
    const region = JSON.parse((await exportMenu('region.json', 1)).toString());
    const crop = await exportMenu('region.png', 2);
    assert.deepEqual([crop.readUInt32BE(16), crop.readUInt32BE(20)], [region.crop.width, region.crop.height]);
    assert.equal(defaultNames[0].replace(/\.json$/, ''), defaultNames[1].replace(/\.png$/, ''));
    const large = await exportMenu('export.mapPng', 3);
    assert.deepEqual([large.readUInt32BE(16), large.readUInt32BE(20)], [1909, 919]);
    const originalCsv = await exportMenu('export.csv', 4);
    assert.ok(originalCsv.toString().includes('pose.x,pose.y,pose.yaw'));
    assert.ok(defaultNames.every(name => !/V\d+|草稿|发布版/.test(name)));

    await chooseReplacement();
    await awaitText('底图基准一致');
    await textButton('复制当前地图标注');
    await wait(exists, '.replace-basemap input[type=checkbox]');
    assert.ok(await js(() => document.querySelector('.replace-basemap .primary').disabled));
    await record('.replace-basemap', '03');
    await click('.replace-basemap input[type=checkbox]');
    await textButton('确认更换底图');
    const copy = await changedFrom(original.versionId);
    assert.equal(copy.parent, original.versionId);
    assert.deepEqual(copy.snapshot.shelves.map(shelf => shelf.cornersGrid),
      original.snapshot.shelves.map(shelf => shelf.cornersGrid));
    await wait(exists, '#map-notice button');
    await textButton('恢复原数据');
    await wait(exists, '.replace-restore-dialog');
    await record('.replace-restore-dialog', '04');
    await textButton('确认恢复');
    const normal = await changedFrom(copy.versionId);
    assert.deepEqual(normal.snapshot, original.snapshot);
    assert.deepEqual(normal.calibration, original.calibration);

    await chooseReplacement();
    await awaitText('底图基准有差异');
    assert.ok(await js(() => [...document.querySelectorAll('.replace-basemap button')].find(button =>
      button.textContent === '复制当前地图标注').disabled));
    await record('.replace-basemap', '05');
    await textButton('确认更换底图');
    const recognized = await changedFrom(normal.versionId);
    assert.notEqual(recognized.file, original.file);
    assert.equal(recognized.parent, normal.versionId);
    assert.notDeepEqual(recognized.snapshot, original.snapshot);
    assert.equal(recognized.restore, true);
    await wait(exists, '#map-notice button');
    const restored = await restore(normal, recognized);
    assert.deepEqual(await exportMenu('export.csv', 5), originalCsv);
    assert.deepEqual(errors, []);
    const db = openProjectDb(projectPath, { readOnly: true });
    try {
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(db.prepare("SELECT status FROM map_versions WHERE id = ?").get(normal.versionId).status, 'discarded');
    } finally { db.close(); }
    await writeFile(join(sandbox, 'capture.json'), JSON.stringify({
      dimensions, files: defaultNames, crop: region.crop, restored: restored.versionId, errors,
      checks: 'four outputs from the current map, same-basis copy, different-basis recognition, exact restoration',
    }, null, 2) + '\n');
    console.log('AT06 Electron PASS：当前地图四类导出，同基准继承、异基准重识别与换图恢复，恢复后节点 CSV 逐字节一致。');
  } finally {
    await desktop.dispose();
  }
}

void app.whenReady().then(scenario).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
