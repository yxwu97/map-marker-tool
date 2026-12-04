import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, app } from 'electron';

const root = process.cwd();
const fromRoot = path => import(pathToFileURL(join(root, path)).href);
const { registerAppScheme } = await fromRoot('src/main/app-protocol.js');
const { startDesktop } = await fromRoot('src/main/desktop.js');
const { createProjectService } = await fromRoot('src/worker/project/index.js');
const { openProjectDb, withTransaction } = await fromRoot('src/worker/db/index.js');
const { worldToGrid } = await fromRoot('src/shared/map/index.js');
const data = await mkdtemp(join(tmpdir(), '工具页 实验 '));
const mapPath = resolve(root, '../stmc-map/二楼20261112.stcmx');
const projectPath = join(data, '诸暨市图书馆 项目.mapproject');
app.setPath('userData', data);
app.on('window-all-closed', () => {});
registerAppScheme();

async function seed() {
  let complete;
  const detected = new Promise(resolve => { complete = resolve; });
  const service = createProjectService({ emit(event) { if (event.event === 'job.result') complete(event); } });
  const send = async (method, params) => {
    const result = await service.dispatch(method, params);
    assert.ok(result.ok, JSON.stringify(result));
    return result.value;
  };
  try {
    const { sessionId } = await send('project.create', { path: projectPath, name: '诸暨市图书馆' });
    await send('map.prepareImport', { sessionId, path: mapPath, name: '二楼' });
    const result = await detected;
    assert.ok(result.ok, JSON.stringify(result));
    const { mapId, version } = await send('map.commitImport', {
      sessionId, previewId: result.value.previewId, mutationId: randomUUID(),
    });
    const scope = { sessionId, mapId, versionId: version.versionId };
    const old = await send('map.getVersion', scope);
    const shelf = old.snapshot.shelves.find(item => item.displayCode === 'S006');
    const corners = shelf.cornersGrid.map(([x, y]) => [x + 1.2, y]);
    await send('draft.apply', {
      ...scope, kind: 'shelf.updateGeometry', shelfId: shelf.id, expectedRevision: 0,
      cornersGrid: corners, mutationId: randomUUID(),
    });
    await send('draft.apply', {
      ...scope, kind: 'shelf.review', shelfId: shelf.id, expectedRevision: 1, mutationId: randomUUID(),
    });
    const remaining = old.snapshot.shelves.filter(item => item.id !== shelf.id).slice(0, 10);
    for (const [index, item] of remaining.entries()) await send('draft.apply', {
      ...scope, kind: 'shelf.review', shelfId: item.id, expectedRevision: index + 2, mutationId: randomUUID(),
    });
    await send('project.close', { sessionId });
    const database = openProjectDb(projectPath);
    try {
      withTransaction(database, () => {
        database.prepare('UPDATE map_versions SET version_no = 3 WHERE id = ?').run(version.versionId);
        database.prepare('UPDATE maps SET next_version_no = 4 WHERE id = ?').run(mapId);
      });
    } finally {
      database.close();
    }
    return worldToGrid([4.525, 4.079], old.parse);
  } finally {
    await service.close();
  }
}

function visible(selector) {
  return Boolean(document.querySelector(selector)?.getClientRects().length);
}

async function main() {
  await app.whenReady();
  const [px, py] = await seed();
  const errors = [];
  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
    contents.on('preload-error', (_event, path, error) => { errors.push(path + ': ' + error.message); });
  });
  const desktop = await startDesktop({ show: false });
  try {
    await desktop.openLocalFile(projectPath);
    const window = BrowserWindow.getAllWindows()[0];
    window.webContents.setZoomFactor(1);
    const js = (fn, ...args) => window.webContents.executeJavaScript(
      '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', true,
    );
    const wait = async (fn, ...args) => {
      const until = Date.now() + 10_000;
      let value;
      while (Date.now() < until) {
        value = await js(fn, ...args);
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error('wait timed out: ' + fn.toString() + ' ' + JSON.stringify(args) + ' console ' + JSON.stringify(errors));
    };
    const click = selector => js(s => {
      const node = document.querySelector(s);
      if (!node || node.disabled) throw new Error('not clickable: ' + s);
      node.click();
    }, selector);
    const clickText = label => js(text => {
      const node = [...document.querySelectorAll('.tool-page button')].find(button => button.textContent.trim() === text);
      if (!node || node.disabled) throw new Error('not clickable: ' + text);
      node.click();
    }, label);
    const typeValue = (label, value, event = 'input') => js((label, value, event) => {
      const node = document.querySelector('.tool-page [aria-label="' + label + '"]');
      if (!node) throw new Error('missing: ' + label);
      node.value = value;
      node.dispatchEvent(new Event(event, { bubbles: true }));
    }, label, value, event);
    const getContext = () => js(async () => {
      const { workbench } = await import('/renderer/workbench/core/app.js');
      const c = workbench.context();
      const { view, selectedIds, revision } = c;
      const viewport = document.getElementById('viewport').getBoundingClientRect();
      const { createViewTransform } = await import('/shared/map/index.js');
      const center = createViewTransform(c.parse, view).screenToGrid([viewport.width / 2, viewport.height / 2]);
      const prefs = await workbench.request('preferences.get', workbench.scope());
      return { view, selectedIds, revision, center, prefs: prefs.value.view, parse: c.parse,
        review: c.version.calibration.review, firstShelf: c.snapshot.shelves.find(s => s.displayCode === 'S006') };
    });
    const command = (id, target) => js(async (id, target) => {
      const { workbench } = await import('/renderer/workbench/core/app.js');
      await workbench.run(id, target ?? {});
    }, id, target);
    const open = async id => {
      await command('tool.' + id);
      await wait(visible, '.tool-page[data-tool="' + id + '"]');
      const box = await js(() => {
        const b = document.getElementById('tool-workspace').getBoundingClientRect();
        return [b.x,b.y,b.width,b.height];
      });
      assert.deepEqual(box, [214, 102, 1226, 764]);
    };
    const equalCenter = (a, b) => a.forEach((value, i) => assert.ok(Math.abs(value - b[i]) < 1e-6));
    await wait(visible, '[data-display-code="S006"]');
    await click('[data-display-code="S006"]');
    const untouched = await getContext();
    if (process.env.MAP_MARKER_E2E_CAPTURE) {
      const output = process.env.MAP_MARKER_E2E_CAPTURE;
      await mkdir(output, { recursive: true });
      const observed = {};
      for (const [board, id] of [['20','display'],['21','raster'],['22','calibration'],['23','recognition']]) {
        await open(id);
        if (id === 'calibration') {
          await typeValue('控制点栅格 X', px);
          await typeValue('控制点栅格 Y', py);
        }
        await js(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const capture = await window.webContents.capturePage();
        assert.deepEqual(capture.getSize(), { width:1440, height:900 });
        await writeFile(join(output, board + '.png'), capture.toPNG());
        observed[board] = await js(() => {
          const box = document.getElementById('tool-workspace').getBoundingClientRect();
          return { box: [box.x, box.y, box.width, box.height], cssDpr: devicePixelRatio,
            title: document.querySelector('.tool-page h2').textContent };
        });
        await clickText('取消');
      }
      await writeFile(join(output, 'capture.json'), JSON.stringify({
        fixture: '诸暨市图书馆 / 二楼 / V003 草稿 / 修订 12 / S006',
        electron: process.versions.electron, platform: process.platform, arch: process.arch,
        zoomFactor: window.webContents.getZoomFactor(), observed,
      }, null, 2) + '\n');
    }

    await open('display');
    await click('.tool-page [aria-label="左右镜像"]');
    await clickText('右转 90°');
    await clickText('取消');
    assert.deepEqual(await getContext(), untouched, 'display cancel must preserve draft and preferences');
    await open('display');
    await click('.tool-page [aria-label="左右镜像"]');
    await clickText('右转 90°');
    await clickText('应用显示设置');
    await wait(() => !document.querySelector('.tool-page'));
    const changed = await getContext();
    assert.equal(changed.revision, untouched.revision);
    assert.deepEqual(changed.selectedIds, untouched.selectedIds);
    equalCenter(changed.center, untouched.center);
    assert.equal(changed.view.rotation, 90);
    assert.equal(changed.view.flipX, true);
    assert.equal(changed.prefs.rotation, 90);
    window.webContents.reload();
    await wait(visible, '[data-display-code="S006"]');
    assert.equal((await getContext()).view.rotation, 90);
    console.log('20 PASS: cancel, apply, viewport anchor, same revision, reopen preferences');

    await open('raster');
    assert.match(await js(() => document.querySelector('[data-value="effective-offset"]').value), /444 \+ 0 = 444 B/);
    await click('.tool-page [aria-label="偏移增量减 1"]');
    assert.match(await js(() => document.querySelector('[data-value="effective-offset"]').value), /443 B/);
    await click('.tool-page [aria-label="偏移增量加 1"]');
    await click('.tool-page [aria-label="偏移增量加 1"]');
    await clickText('刷新对齐预览');
    await wait(() => document.querySelector('.tool-feedback')?.textContent.includes('445 B'));
    await clickText('应用栅格偏移');
    await wait(() => !document.querySelector('.tool-page'));
    const shifted = await getContext();
    assert.equal(shifted.parse.effectiveOffsetBytes, 445);
    assert.equal(shifted.revision, changed.revision + 1);
    assert.equal(shifted.firstShelf.reviewState, 'pending');
    await command('draft.undo');
    assert.equal((await getContext()).parse.effectiveOffsetBytes, 444);
    assert.equal((await getContext()).firstShelf.reviewState, 'reviewed');
    console.log('21 PASS: 443/444/445 B previews, apply and undo restore byte offset and review state');

    await open('calibration');
    await typeValue('控制点栅格 X', px);
    await typeValue('控制点栅格 Y', py);
    assert.equal(await js(() => document.querySelector('[data-coordinate="原坐标"]').textContent), '(4.525, 4.079) m');
    assert.equal(await js(() => document.querySelector('[data-coordinate="导出坐标"]').textContent), '(2.525, 6.079) m');
    await click('.tool-page [aria-label="人工确认"]');
    await clickText('保存到草稿');
    await wait(() => !document.querySelector('.tool-page'));
    assert.equal((await getContext()).review.mode, 'manualOffset');
    assert.equal((await getContext()).review.result, 'pass');

    await open('calibration');
    await typeValue('核对方式', 'reference');
    await typeValue('实测 X（m）', 2.525);
    await typeValue('实测 Y（m）', 6.079);
    await typeValue('X 允差（m）', 0.005);
    await typeValue('Y 允差（m）', 0.005);
    assert.equal(await js(() => document.querySelector('[data-coordinate="逐轴残差"]').textContent), '(0.000, 0.000) m');
    await clickText('保存到草稿');
    await wait(() => !document.querySelector('.tool-page'));
    assert.equal((await getContext()).review.mode, 'reference');
    assert.equal((await getContext()).review.result, 'pass');
    console.log('22 PASS: original coordinates, offset preview, manual and reference review paths');

    const beforeRecognition = await getContext();
    await open('recognition');
    await clickText('运行识别与校验');
    await clickText('取消识别');
    assert.equal((await getContext()).revision, beforeRecognition.revision);
    await clickText('运行识别与校验');
    await wait(visible, '.tool-recognition-results');
    await typeValue('候选类别', 'match', 'change');
    await click('.tool-result-row [aria-label="选择 S006"]');
    await clickText('应用选中候选');
    await wait(() => !document.querySelector('.tool-page'));
    const afterRecognition = await getContext();
    assert.equal(afterRecognition.revision, beforeRecognition.revision + 1);
    assert.notDeepEqual(afterRecognition.firstShelf.cornersGrid, beforeRecognition.firstShelf.cornersGrid);
    await command('draft.undo');
    assert.deepEqual((await getContext()).firstShelf.cornersGrid, beforeRecognition.firstShelf.cornersGrid);
    await open('recognition');
    await typeValue('识别范围', 'region', 'change');
    await clickText('运行识别与校验');
    await wait(visible, '.tool-recognition-results');
    await typeValue('识别范围', 'box', 'change');
    const center = await js(() => {
      const b = document.querySelector('.tool-canvas canvas').getBoundingClientRect();
      return [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)];
    });
    const [cx, cy] = center;
    window.webContents.sendInputEvent({ type: 'mouseDown', x: cx - 65, y: cy - 45, button: 'left', clickCount: 1 });
    window.webContents.sendInputEvent({ type: 'mouseMove', x: cx + 65, y: cy + 45, button: 'left' });
    window.webContents.sendInputEvent({ type: 'mouseUp', x: cx + 65, y: cy + 45, button: 'left', clickCount: 1 });
    await wait(() => [...document.querySelectorAll('.tool-page button')]
      .some(button => button.textContent === '运行识别与校验' && !button.disabled));
    await clickText('运行识别与校验');
    await wait(visible, '.tool-recognition-results');
    await clickText('取消');
    assert.equal((await getContext()).revision, afterRecognition.revision + 1);
    console.log('23 PASS: all/region/box scopes, cancel without writing, rerun, apply selected match, undo');
    assert.deepEqual(errors, []);
  } finally {
    await desktop.dispose();
  }
}
void main().finally(() => rm(data, { recursive: true, force: true })).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
