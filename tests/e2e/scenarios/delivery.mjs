import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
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
    await send('tools.updateCalibration', {
      sessionId, mapId, versionId: version.versionId, expectedRevision: 0, mutationId: randomUUID(),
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
  const alternateMap = resolve('../stmc-map/data/20261119-5.stcm');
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
    const dismiss = title => js(title => [...document.querySelectorAll('[aria-label="'+title+'"] button')]
      .find(button => button.textContent.trim() === '关闭' || button.textContent.trim() === '取消')?.click(), title);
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

    async function publish(version, download, makeStale = false) {
      await click('#publish');
      await wait(exists, '.publish-dialog');
      await wait(() => Boolean(document.querySelector('.publish-dialog table th')));
      assert.equal(await js(() => document.querySelectorAll('.publish-dialog table th').length), 7);
      if (download) {
        await awaitText('导出日期 2026-12-03');
        await record('#modal-layer', 'overlay');
        await record('.publish-dialog', '04');
        await textButton('查看校准依据');
        await awaitText('无实测参考点，人工核对代表坐标');
        await textButton('返回发布预检');
        await textButton('下载草稿预览');
        await awaitFile(1);
      }
      if (makeStale) {
        const changed = await js(async () => {
          const { workbench } = await import('mapmarker://app/renderer/workbench/core/app.js');
          return workbench.request('draft.apply', {
            ...workbench.draftBase(), kind: 'shelf.updateBusiness', businessCode: 'T12-STALE',
            shelfId: workbench.context().snapshot.shelves[0].id, mutationId: crypto.randomUUID(),
          });
        });
        fromResult(changed);
        await click('.publish-dialog input[type=checkbox]');
        await textButton('确认发布 ' + version);
        await wait(() => [...document.querySelectorAll('.publish-dialog button')].some(button =>
          button.getClientRects().length && button.textContent.trim() === '重新预检'));
        await textButton('重新预检');
        await awaitText('已保存修订 1');
        await wait(exists, '.publish-dialog input[type=checkbox]');
      }
      await js(value => {
        document.querySelector('.publish-dialog textarea').value = '已复核 · ' + value;
        document.querySelector('.publish-dialog input[type="checkbox"]')?.click();
      }, version);
      await textButton('确认发布 ' + version);
      await wait(version => document.querySelector('#version').textContent.includes(version + ' 发布版'), version);
    }

    async function history(version) {
      await click('#version');
      await wait(exists, '.history-panel');
      await wait(exists, '[data-history-version="'+version+'"]');
      await click('[data-history-version="'+version+'"]');
    }

    await wait(() => document.querySelector('#version').textContent.includes('V001 草稿'));
    await publish('V001', true);
    await history('V001');
    await textButton('下载原版 CSV');
    const previewBytes = await awaitFile(1);
    assert.deepEqual(await awaitFile(2), previewBytes);
    const db = openProjectDb(projectPath, { readOnly: true });
    let frozen;
    try {
      const row = db.prepare(
        'SELECT published_at, publish_manifest_json FROM map_versions WHERE version_no = 1',
      ).get();
      const manifest = JSON.parse(row.publish_manifest_json);
      frozen = { publishedAt: row.published_at, exportDate: manifest.exportDate,
        timeZone: manifest.timeZone, sha256: manifest.sha256 };
      assert.deepEqual(frozen, { publishedAt: '2026-12-03T16:00:15.000Z', exportDate: '2026-12-03',
        timeZone: 'Asia/Shanghai', sha256: createHash('sha256').update(previewBytes).digest('hex') });
    } finally {
      db.close();
    }
    await textButton('从此版创建草稿');
    await wait(() => document.querySelector('#version').textContent.includes('V002 草稿'));
    await history('V001');
    await awaitText('已有 V002 草稿');
    assert.equal(await js(() => [...document.querySelectorAll('.history-panel button')]
      .find(button => button.textContent.trim() === '从此版创建草稿').disabled), true);
    await dismiss('查阅历史版本');
    await publish('V002', false);

    await history('V001');
    await textButton('从此版创建草稿');
    await wait(() => document.querySelector('#version').textContent.includes('V003 草稿'));
    await history('V001');
    await awaitText('已冻结 · 历史原文件');
    await awaitText('已有 V003 草稿');
    await record('.history-panel', '05');
    await dismiss('查阅历史版本');
    await js(async () => {
      const { workbench } = await import('mapmarker://app/renderer/workbench/core/app.js');
      const context = workbench.context();
      workbench.selectRegion(context.snapshot.regions[0].id, { show: true });
      workbench.updateView({ ...context.view, rotation: 90, flipX: true });
    });
    async function exportMenu(id, count) {
      await click('[data-command="export.menu"]');
      await wait(exists, '[data-command-item="'+id+'"]');
      await click('[data-command-item="'+id+'"]');
      return awaitFile(count);
    }
    const region = JSON.parse((await exportMenu('region.json', 3)).toString());
    const crop = await exportMenu('region.png', 4);
    assert.deepEqual([crop.readUInt32BE(16), crop.readUInt32BE(20)], [region.crop.width, region.crop.height]);
    assert.equal(defaultNames[2].replace(/\.json$/, ''), defaultNames[3].replace(/\.png$/, ''));
    const large = await exportMenu('export.mapPng', 5);
    assert.deepEqual([large.readUInt32BE(16), large.readUInt32BE(20)], [1909, 919]);
    assert.ok((await exportMenu('export.csv', 6)).toString().includes('pose.x,pose.y,pose.yaw'));
    const lineage = fromResult(await js(async () => {
      const { workbench } = await import('mapmarker://app/renderer/workbench/core/app.js');
      const { sessionId, mapId } = workbench.scope();
      return workbench.request('map.listVersions', { sessionId, mapId });
    }));
    const idFor = label => lineage.versions.find(item => item.versionLabel === label).versionId;
    assert.equal(lineage.currentPublishedId, idFor('V002'));
    assert.equal(lineage.versions.find(item => item.versionLabel === 'V003').parentVersionId, idFor('V001'));
    await publish('V003', false, true);
    await js(async () => {
      const { workbench } = await import('mapmarker://app/renderer/workbench/core/app.js');
      await workbench.run('map.replace');
    });
    await wait(exists, '.replace-basemap');
    await textButton('选择底图…');
    await awaitText('底图基准一致');
    await textButton('复制当前版标注');
    await wait(exists, '.replace-basemap input[type="checkbox"]');
    assert.equal(await js(() => [...document.querySelectorAll('.replace-basemap button')]
      .find(button => button.textContent.trim() === '导入并创建草稿').disabled), true);
    await record('.replace-basemap', '03');
    await click('.replace-basemap input[type=checkbox]');
    await textButton('导入并创建草稿');
    await wait(() => document.querySelector('#version').textContent.includes('V004 草稿'));
    await history('V004');
    await textButton('结束当前草稿…');
    await wait(exists, '[aria-label="确认结束草稿"]');
    await textButton('结束 V004 草稿');
    await awaitText('已结束 V004 草稿。');
    await wait(() => document.querySelector('#version').textContent.includes('V003 发布版'));
    await dismiss('查阅历史版本');
    await textButton('更换底图…');
    await wait(exists, '.replace-basemap');
    await textButton('选择底图…');
    await awaitText('底图基准有差异');
    assert.equal(await js(() => [...document.querySelectorAll('.replace-basemap button')]
      .find(button => button.textContent.trim() === '复制当前版标注').disabled), true);
    await textButton('导入并创建草稿');
    await wait(() => document.querySelector('#version').textContent.includes('V005 草稿'));
    assert.deepEqual(errors, []);
    assert.deepEqual(dimensions, { overlay: [0, 40, 1440, 860], '03': [390, 146, 660, 608],
      '04': [330, 105, 780, 690], '05': [340, 140, 760, 620] });
    const result = { dimensions, files: defaultNames, crop: region.crop, frozen, errors,
      checks: 'V001–V003 publish; history exact CSV across midnight; draft occupancy; four outputs; stale preview rebuilt; same-basis V004 copied then discarded; changed basis V005 recognized' };
    await writeFile(join(sandbox, 'capture.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify(result));
  } finally {
    await desktop.dispose();
  }
}

void app.whenReady().then(scenario).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
