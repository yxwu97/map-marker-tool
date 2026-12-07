import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BrowserWindow, app } from 'electron';
import { nanchangMap, r002Boundary } from '../../fixtures/nanchang-r002.mjs';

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
const nanchangProject = join(data, '南昌县图书馆 项目.mapproject');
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

async function seedRecognition() {
  let finish;
  const imported = new Promise(resolve => { finish = resolve; });
  const service = createProjectService({ emit(event) { if (event.event === 'job.result') finish(event); } });
  const send = async (method, params) => {
    const result = await service.dispatch(method, params);
    assert.ok(result.ok, JSON.stringify(result));
    return result.value;
  };
  try {
    const created = await send('project.create', { path: nanchangProject, name: '南昌县图书馆' });
    await send('map.prepareImport', { sessionId: created.sessionId, path: fileURLToPath(nanchangMap), name: '二楼' });
    const result = await imported;
    assert.ok(result.ok, JSON.stringify(result));
    const { mapId, version } = await send('map.commitImport', {
      sessionId: created.sessionId, previewId: result.value.previewId, mutationId: randomUUID(),
    });
    const { versionId } = version;
    const { snapshot } = await send('map.getVersion', { sessionId: created.sessionId, mapId, versionId });
    await send('project.close', { sessionId: created.sessionId });
    snapshot.regions = [];
    snapshot.numberingCounters.region = 0;
    for (const shelf of snapshot.shelves) shelf.regionId = null;
    const database = openProjectDb(nanchangProject);
    try {
      database.prepare('UPDATE map_versions SET snapshot_json = ? WHERE id = ?').run(JSON.stringify(snapshot), versionId);
    } finally {
      database.close();
    }
    const { sessionId } = await send('project.open', { path: nanchangProject });
    const addRegion = async (expectedRevision, name, boundaryGrid) => {
      const { changed } = await send('draft.apply', {
        sessionId, mapId, versionId, expectedRevision, kind: 'region.create',
        name, boundaryGrid, shelfIds: [], mutationId: randomUUID(),
      });
      return changed.regions.find(region => region.name === name);
    };
    const first = await addRegion(0, '空白参照区', [[10, 10], [10, 24], [24, 24], [24, 10]]);
    const second = await addRegion(1, '书架点列区', r002Boundary);
    assert.deepEqual([first.displayCode, second.displayCode], ['R001', 'R002']);
    const otherImport = new Promise(resolve => { finish = resolve; });
    await send('map.prepareImport', { sessionId, path: mapPath, name: '对照楼层' });
    const other = await otherImport;
    assert.ok(other.ok, JSON.stringify(other));
    await send('map.commitImport', { sessionId, previewId: other.value.previewId, mutationId: randomUUID() });
    return [first.id, second.id];
  } finally {
    await service.close();
  }
}

function visible(selector) {
  return Boolean(document.querySelector(selector)?.getClientRects().length);
}

const recognitionPanel = '[data-recognition]';
const recognitionResults = '[data-recognition-pane="results"]:not([hidden])';
const recognitionRow = '.tool-result-row[data-candidate-id]';
const selectAll = '[data-recognition-select-all]';
const candidateCheck = recognitionRow + ' input:not(:disabled)';
const recognitionTab = name => '[data-recognition-tab="' + name + '"]';
const panelClosed = () => !document.querySelector('[data-recognition]');

async function runRecognition({ clickText, wait }) {
  await clickText('运行识别与校验');
  await wait(visible, recognitionResults);
}

function observeRecognitionCanvas() {
  const canvas = document.querySelector('#map-canvas');
  const context = canvas.getContext('2d');
  if (window.recognitionFrame) return;
  const observed = window.recognitionFrame = { outlines: [], echoes: [], boxes: 0 };
  let sideCount = 0;
  let arc;
  for (const method of ['fillRect', 'beginPath', 'lineTo', 'stroke', 'arc', 'fill']) {
    const original = context[method].bind(context);
    context[method] = (...args) => {
      if (method === 'fillRect' && args[2] === canvas.width && args[3] === canvas.height) {
        observed.outlines = [];
        observed.echoes = [];
        observed.boxes = 0;
      }
      if (method === 'beginPath') { sideCount = 0; arc = undefined; }
      if (method === 'lineTo') sideCount += 1;
      if (method === 'stroke' && sideCount === 3) {
        const fill = context.fillStyle;
        const [red, green, blue, alpha] = fill.match(/[\d.]+/g)?.map(Number) ?? [];
        if (red === 117 && green === 228 && blue === 194) {
          if (Math.abs(alpha - 40 / 255) < 0.002) observed.boxes += 1;
          if (Math.abs(alpha - 37 / 255) < 0.002 || Math.abs(alpha - 68 / 255) < 0.002) {
            observed.outlines.push(context.getLineDash().length);
          }
        }
      }
      if (method === 'arc') arc = args.slice(0, 2);
      if (method === 'fill' && arc && ['#75e4c2', '#f4bf74'].includes(context.fillStyle)) observed.echoes.push(arc);
      return original(...args);
    };
  }
}

async function checkRecognitionLayout({ js, wait, click, drag }) {
  await wait(visible, '#viewport .floating-panel.recognition-panel[data-recognition]');
  const layout = () => {
    const panel = document.querySelector('[data-recognition]');
    const panelBounds = panel.getBoundingClientRect();
    const viewport = document.querySelector('#viewport').getBoundingClientRect();
    const header = panel.querySelector('.floating-panel-header').getBoundingClientRect();
    const visible = ['#map-canvas', '#sidebar', '#inspector'].every(id => document.querySelector(id).getClientRects().length);
    return { visible, fullScreen: document.querySelector('#app').classList.contains('tool-open'),
      header: [header.x, header.y, header.width, header.height], box: [panelBounds.x, panelBounds.y],
      contained: panelBounds.left >= viewport.left && panelBounds.top >= viewport.top &&
        panelBounds.right <= viewport.right && panelBounds.bottom <= viewport.bottom,
      extra: Boolean(panel.querySelector('.tool-trail')) || panel.textContent.includes('定位新候选、匹配变更与冲突'),
      tab: panel.querySelector('[aria-selected="true"]').dataset.recognitionTab };
  };
  const before = await js(layout);
  assert.equal(before.visible, true);
  assert.equal(before.fullScreen, false);
  assert.equal(before.extra, false);
  assert.equal(before.tab, 'params');
  assert.ok(before.header[3] <= 36);
  const [x, y] = before.header.map(Math.round);
  await drag([x + 20, y + 12], [x + 120, y + 42]);
  const after = await js(layout);
  assert.ok(after.box[0] > before.box[0] && after.box[1] > before.box[1]);
  await drag([x + 120, y + 42], [1800, 1100]);
  assert.equal((await js(layout)).contained, true);
  await click(recognitionTab('results'));
  await wait(visible, recognitionResults);
  await click(recognitionTab('params'));
}

async function canvasDrag({ js, drag }, reverse = false) {
  const [x, y] = await js(() => {
    const map = document.querySelector('#map-canvas').getBoundingClientRect();
    return [Math.round(map.x + map.width / 2), Math.round(map.y + map.height / 2)];
  });
  const points = [[x - 37, y - 45], [x + 95, y + 45]];
  const [start, end] = reverse ? points.toReversed() : points;
  await drag(start, end);
}

async function dragRecognitionBox(actions, reverse = false) {
  const { js, wait } = actions;
  await canvasDrag(actions, reverse);
  await wait(visible, '[data-recognition-pane="params"]:not([hidden])');
  await wait(() => window.recognitionFrame?.boxes === 1);
  assert.deepEqual(await js(() => {
    const range = document.querySelector('[data-recognition] [aria-label="识别范围"]');
    const run = [...document.querySelectorAll('[data-recognition] button')].find(node => node.textContent === '运行识别与校验');
    return [range.value, run.disabled];
  }), ['box', false]);
}

async function openRegionFromMenus(actions, [first, second]) {
  const { js, wait, click, clickText } = actions;
  const firstCard = `.region-card[data-region-id="${first}"]`;
  const secondCard = `.region-card[data-region-id="${second}"]`;
  const item = '.context-menu [data-command-item="tool.recognition"]';
  const openFromCanvas = type => js(async kind => {
    const { workbench } = await import('/renderer/workbench/core/app.js');
    const { createViewTransform } = await import('/shared/map/index.js');
    const { parse, view, snapshot } = workbench.context();
    const points = kind === 'region' ? snapshot.regions.find(item => item.displayCode === 'R002').boundaryGrid
      : kind === 'shelf' ? snapshot.shelves[0].cornersGrid : [[0, 0]];
    const center = [0, 1].map(axis => points.reduce((sum, point) => sum + point[axis], 0) / points.length);
    const [x, y] = createViewTransform(parse, view).gridToScreen(center);
    const canvas = document.getElementById('map-canvas');
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new MouseEvent('contextmenu',
      { button: 2, bubbles: true, cancelable: true, clientX: rect.x + x, clientY: rect.y + y }));
  }, type);
  const closeMenu = () => js(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })));
  const checkScope = async () => assert.deepEqual(await js(() => ['识别范围', '识别区域', '识别方式'].map(label =>
    document.querySelector(`[aria-label="${label}"]`).value)), ['region', second, 'auto']);
  await openFromCanvas('shelf');
  await wait(visible, '.context-menu [data-command-item="shelf.editCorners"]');
  assert.equal(await js(visible, item), false);
  await closeMenu();
  await js(async () => {
    const { workbench } = await import('/renderer/workbench/core/app.js');
    await workbench.run('selection.clear');
  });
  await openFromCanvas('blank');
  await wait(visible, '.context-menu [data-command-item="shelf.fitAt"]');
  await click('.context-menu [data-command-item="shelf.fitAt"]');
  await wait(() => document.querySelector('button[data-mode="fit"]').getAttribute('aria-pressed') === 'true');
  await js(observeRecognitionCanvas);
  await dragRecognitionBox(actions);
  await clickText('取消');
  await openFromCanvas('region');
  await click(item);
  await checkScope();
  await clickText('取消');
  await click('#inspector-tabs [data-tab="regions"]');
  await wait(visible, secondCard);
  await click(firstCard);
  assert.match(await js(selector => document.querySelector(selector).textContent, secondCard), /0 架/);
  await js(selector => document.querySelector(selector).dispatchEvent(new MouseEvent('contextmenu',
    { button: 2, bubbles: true, cancelable: true, clientX: 1220, clientY: 190 })), secondCard);
  assert.equal(await js(() => document.querySelector('.context-menu header').textContent), 'R002 · 书架点列区');
  assert.equal(await js(visible, '.context-menu [data-command-item="map.selectionTool"]'), false);
  await closeMenu();
  assert.equal(await wait(selector => document.activeElement.matches(selector), secondCard), true);
  await js(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
    { bubbles: true, key: 'F10', shiftKey: true, cancelable: true })));
  await click(item);
  await checkScope();
}

async function checkMethodHelp({ js, wait, click, press, capture }, method, key) {
  const help = '.tool-method-help';
  const modal = '.modal-panel';
  if (key) {
    await js(selector => document.querySelector(selector).focus(), help);
    await press(key);
  } else await click(help);
  await wait(visible, modal);
  const { title, headings, content } = await js(selector => {
    const dialog = document.querySelector(selector);
    return { title: dialog.getAttribute('aria-label'), headings: [...dialog.querySelectorAll('dt')].map(node => node.textContent),
      content: dialog.querySelector('dl').textContent };
  }, modal);
  assert.equal(title, method.label + ' · 识别方式说明');
  assert.deepEqual(headings, ['适用场景', '识别特色', '建议范围', '局限']);
  for (const field of ['scenario', 'features', 'range', 'limitations']) assert.ok(content.includes(method[field]));
  if (key === 'Space') await capture('R002-点列说明');
  await press('Escape');
  await wait(() => !document.querySelector('.modal-panel'));
  assert.equal(await js(selector => document.activeElement.matches(selector), help), true);
}

async function checkSparsePreview(actions) {
  const { js, wait, click, clickText, typeValue, capture } = actions;
  const { recognitionMethods: methods } = await fromRoot('src/shared/annotations/recognition-methods.js');
  const methodValue = () => js(() => document.querySelector('#recognition-method').value);
  await checkMethodHelp(actions, methods.auto);
  await typeValue('识别范围', 'box', 'change');
  await actions.press('Escape');
  assert.equal(await methodValue(), 'contour');
  await checkMethodHelp(actions, methods.contour, 'Enter');
  await typeValue('识别方式', 'sparse-pairs', 'change');
  await typeValue('识别范围', 'region', 'change');
  assert.equal(await js(() => document.querySelector('button[data-mode="select"]').getAttribute('aria-pressed')), 'true');
  await canvasDrag(actions);
  assert.equal(await js(() => document.querySelector('[data-recognition] [aria-label="识别范围"]').value), 'region');
  assert.equal(await methodValue(), 'sparse-pairs');
  await typeValue('识别范围', 'box', 'change');
  assert.equal(await methodValue(), 'sparse-pairs');
  await actions.press('Escape');
  await typeValue('识别范围', 'region', 'change');
  await js(observeRecognitionCanvas);
  await runRecognition(actions);
  await wait(() => window.recognitionFrame.outlines.length === 12);
  assert.match(await js(() => document.querySelector('.tool-recognition-results > p').textContent),
    /全部 12.*新候选 10.*待核分段 2.*已选 0/);
  assert.deepEqual(await js(() => window.recognitionFrame.outlines.slice().sort()), [0, 0, 0, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
  assert.deepEqual(await js(() => window.recognitionFrame.echoes), []);
  await capture('R002-整组预览');
  await typeValue('候选类别', 'locate', 'change');
  const rows = '.tool-result-row[data-candidate-id]';
  assert.deepEqual(await js(selector => [...document.querySelectorAll(selector)].map(row =>
    [row.querySelector('input').disabled, row.querySelector('strong').textContent]), rows), [[false, '新候选'], [false, '新候选']]);
  assert.equal(await js(selector => document.querySelector(selector).disabled, selectAll), true);
  await click(rows + ' button');
  await wait(() => window.recognitionFrame.echoes.length > 0);
  const first = await js(() => window.recognitionFrame.echoes);
  await click(rows + ':last-child button');
  await wait(previous => {
    const { echoes } = window.recognitionFrame;
    return echoes.length > 0 && JSON.stringify(echoes) !== JSON.stringify(previous);
  }, first);
  const second = await js(() => window.recognitionFrame.echoes);
  const secondPoints = new Set(second.map(String));
  assert.ok(first.length > 0 && second.length > 0);
  assert.equal(secondPoints.size, second.length);
  assert.ok(first.every(point => !secondPoints.has(String(point))));
  await capture('R002-点列预览');
  await typeValue('候选类别', 'new', 'change');
  await click(rows + ' input');
  await click(recognitionTab('params'));
  await checkMethodHelp(actions, methods['sparse-pairs'], 'Space');
  await click(recognitionTab('results'));
  assert.equal(await methodValue(), 'sparse-pairs');
  assert.equal(await js(() => document.querySelectorAll('.tool-result-row input:checked').length), 1);
  assert.deepEqual(await js(() => window.recognitionFrame.echoes), second);
  await clickText('取消');
}

async function moveR002RowBehindPanel(js) {
  return js(async () => {
    const { workbench } = await import('/renderer/workbench/core/app.js');
    const { createViewTransform } = await import('/shared/map/index.js');
    const { parse, view } = workbench.context();
    const [rowStart, rowEnd] = [[676, 1017], [817, 965]];
    const canvas = document.querySelector('#map-canvas').getBoundingClientRect();
    const panel = document.querySelector('[data-recognition]').getBoundingClientRect();
    const start = [panel.x + 40, panel.y + 170];
    const [x, y] = createViewTransform(parse, view).gridToScreen(rowStart);
    const moved = { ...view, panX: view.panX + start[0] - canvas.x - x,
      panY: view.panY + start[1] - canvas.y - y };
    workbench.updateView(moved, { persist: false });
    const [endX, endY] = createViewTransform(parse, moved).gridToScreen(rowEnd);
    return [start, [endX + canvas.x, endY + canvas.y]];
  });
}

async function checkReboxOverPanel(actions) {
  const { js, click, clickText, command, drag, press, typeValue, wait } = actions;
  const rebox = '[data-recognition-rebox]';
  await command('tool.recognition', { boxCorners: [[682, 893], [815, 893], [815, 850], [682, 850]] });
  await typeValue('识别方式', 'sparse-pairs', 'change');
  await runRecognition(actions);
  assert.equal(await js(selector => document.querySelectorAll(selector).length, recognitionRow), 0);
  await click(recognitionTab('params'));
  const [start, end] = await moveR002RowBehindPanel(js);
  const hitsPanel = ([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest('[data-recognition]'));
  assert.equal(await js(hitsPanel, start), true);
  await click(rebox);
  await press('Escape');
  assert.equal(await js(hitsPanel, start), true);
  assert.equal(await js(() => [...document.querySelectorAll('[data-recognition] button')]
    .find(node => node.textContent === '运行识别与校验').disabled), true);
  await click(rebox);
  assert.equal(await js(([x, y]) => document.elementFromPoint(x, y)?.id, start), 'map-canvas');
  await drag(start, end);
  await wait(() => getComputedStyle(document.querySelector('[data-recognition]')).visibility === 'visible');
  assert.equal(await js(() => document.querySelector('#recognition-method').value), 'sparse-pairs');
  await runRecognition(actions);
  assert.equal(await js(selector => document.querySelectorAll(selector).length, recognitionRow), 1);
  await clickText('取消');
  await command('map.fit');
}

async function withRecognitionRows({ js }, check) {
  await js(async () => {
    const { workbench } = await import('/renderer/workbench/core/app.js');
    const original = workbench.waitJob;
    workbench.waitJob = async (method, ...args) => {
      if (method !== 'tools.prepareRecognition') return original(method, ...args);
      const rows = Array.from({ length: 42 }, (_, id) => ({
        id: String(id), status: id === 41 ? 'match' : 'new',
        corners: [[700, 400 + id], [700, 402 + id], [750, 402 + id], [750, 400 + id]],
        evidence: { kind: 'paired', summary: '两端双侧', stations: [] },
      }));
      return { ok: true, value: { rows, issues: [] } };
    };
    window.restoreRecognitionJob = () => { workbench.waitJob = original; };
    await workbench.run('tool.recognition');
  });
  try {
    await check();
  } finally {
    await js(() => window.restoreRecognitionJob());
  }
}

async function checkRecognitionSelection(actions) {
  const { js, click, clickText, wait, typeValue } = actions;
  await wait(visible, recognitionPanel);
  assert.deepEqual(await js(() => {
    const method = document.querySelector('#recognition-method');
    return [method.disabled, method.value, method.options.length];
  }), [true, 'auto', 1]);
  await js(observeRecognitionCanvas);
  await runRecognition(actions);
  const layout = await js(() => {
    const rows = document.querySelector('.tool-result-rows');
    const pageButtons = [...document.querySelectorAll('[data-recognition] button')]
      .filter(node => ['上一页', '下一页'].includes(node.textContent.trim())).length;
    return [rows.children.length, rows.scrollHeight > rows.clientHeight, pageButtons];
  });
  assert.deepEqual(layout, [42, true, 0]);
  const allState = () => js(selector => {
    const { checked, indeterminate, disabled } = document.querySelector(selector);
    return [checked, indeterminate, disabled];
  }, selectAll);
  await click(candidateCheck);
  assert.deepEqual(await allState(), [false, true, false]);
  await wait(() => window.recognitionFrame.outlines.length === 1);
  await click(recognitionTab('params'));
  await click(recognitionTab('results'));
  assert.deepEqual(await allState(), [false, true, false]);
  assert.equal(await js(() => window.recognitionFrame.outlines.length), 1);
  await click(selectAll);
  assert.deepEqual(await allState(), [true, false, false]);
  await wait(() => window.recognitionFrame.outlines.length === 42);
  assert.match(await js(() => document.querySelector('.tool-recognition-results > p').textContent), /已选 42/);
  for (const value of ['locate', 'conflict', 'same', 'issues']) {
    await typeValue('候选类别', value, 'change');
    assert.equal((await allState())[2], true);
  }
  await typeValue('候选类别', 'new', 'change');
  await click(selectAll);
  await wait(() => window.recognitionFrame.outlines.length === 1);
  await typeValue('候选类别', 'all', 'change');
  assert.deepEqual(await allState(), [false, true, false]);
  await typeValue('候选类别', 'match', 'change');
  await click(selectAll);
  await wait(() => window.recognitionFrame.outlines.length === 0);
  assert.deepEqual(await allState(), [false, false, false]);
  await typeValue('候选类别', 'all', 'change');
  await checkLocatedRecognition(actions);
  await clickText('取消');
}

async function checkLocatedRecognition({ js, click, command, resize, wait }) {
  resize(1280, 900);
  await wait(() => innerWidth === 1280);
  await command('map.fit');
  const location = () => js(async () => {
    const { workbench } = await import('/renderer/workbench/core/app.js');
    const { createViewTransform } = await import('/shared/map/index.js');
    const { parse, view, recognition } = workbench.context();
    const canvas = document.querySelector('#map-canvas').getBoundingClientRect();
    const points = recognition.overlays().find(item => item.stroke === '#F8FBFC')?.points;
    const grid = points && [0, 1].map(axis => points.reduce((sum, point) => sum + point[axis], 0) / points.length);
    const [x, y] = grid ? createViewTransform(parse, view).gridToScreen(grid) : [canvas.width / 2, canvas.height / 2];
    const target = document.elementFromPoint(canvas.left + x, canvas.top + y);
    return [view.scale, Boolean(target?.closest('[data-recognition]')), target?.id];
  });
  const before = await location();
  assert.ok(before[0] < 1);
  assert.equal(before[1], true);
  await click(recognitionRow + ' button');
  const after = await location();
  assert.ok(after[0] >= 1);
  assert.equal(after[2], 'map-canvas');
  resize(1440, 900);
  await wait(() => innerWidth === 1440);
}

async function useNanchang({ js }, regionId, readOnly) {
  await js(async (id, readOnly) => {
    const { workbench } = await import('/renderer/workbench/core/app.js');
    const recent = await workbench.request('project.recent');
    const entry = recent.value.find(item => item.name === '南昌县图书馆');
    await workbench.request('project.close', { sessionId: workbench.scope().sessionId });
    const opened = await workbench.request('project.openRecent', { recentId: entry.recentId, readOnly });
    if (!opened.ok) throw new Error(opened.message);
    await workbench.useProject(opened.value);
    await workbench.run('tool.recognition', { regionId: id });
  }, regionId, readOnly);
}

async function checkReadOnlyHelp(actions, regionId) {
  const { js, wait } = actions;
  await useNanchang(actions, regionId, true);
  await wait(visible, recognitionPanel);
  assert.deepEqual(await js(() => {
    const run = [...document.querySelectorAll('[data-recognition] button')].find(node => node.textContent === '运行识别与校验');
    return [run.disabled, document.querySelector('.tool-apply').disabled,
      document.querySelector('[data-recognition-apply="all"]').disabled,
      document.querySelector('[data-recognition-select-all]').disabled, document.querySelector('.tool-method-help').disabled];
  }), [true, true, true, true, false]);
  const { recognitionMethods } = await fromRoot('src/shared/annotations/recognition-methods.js');
  await checkMethodHelp(actions, recognitionMethods.auto);
}

async function checkBulkApply(actions, regionId) {
  const { js, wait, click, command, typeValue } = actions;
  const current = () => js(async () => {
    const { workbench } = await import('/renderer/workbench/core/app.js');
    const { revision, snapshot } = workbench.context();
    return { revision, shelves: snapshot.shelves };
  });
  const before = await current();
  await command('tool.recognition', { regionId });
  await typeValue('识别方式', 'sparse-pairs', 'change');
  await runRecognition(actions);
  assert.equal(await js(() => document.querySelectorAll('.tool-result-row input:checked').length), 0);
  await click(selectAll);
  assert.deepEqual(await js(() => [...document.querySelectorAll('.tool-result-row input:checked')]
    .map(input => input.closest('[data-candidate-id]').dataset.candidateId)), ['1', '2', '4', '5', '6', '7', '8', '9', '10', '12']);
  await click('[data-recognition-apply="selected"]');
  await wait(panelClosed);
  const applied = await current();
  assert.equal(applied.revision, before.revision + 1);
  assert.equal(applied.shelves.length, before.shelves.length + 10);
  await command('draft.undo');
  const restored = await current();
  assert.equal(restored.revision, applied.revision + 1);
  assert.deepEqual(restored.shelves, before.shelves);
  await command('tool.recognition', { regionId });
  await typeValue('识别方式', 'sparse-pairs', 'change');
  await runRecognition(actions);
  await click('[data-recognition-apply="all"]');
  await wait(panelClosed);
  assert.equal((await current()).shelves.length, before.shelves.length + 10);
  await command('draft.undo');
  assert.deepEqual((await current()).shelves, before.shelves);
  const db = openProjectDb(nanchangProject, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
}

async function checkResultHelp({ js, wait, press, click }) {
  const help = '[data-recognition-result-help]';
  const dialog = '[aria-modal=true][aria-label="识别结果类别说明"]';
  await js(selector => document.querySelector(selector).focus(), help);
  await press('Enter');
  await wait(visible, dialog);
  const text = await js(selector => document.querySelector(selector).textContent, dialog);
  for (const label of ['新候选', '匹配变更', '保持', '冲突', '待核分段', '校验问题', '双侧回波', '单侧回波', '缺测', '错位']) {
    assert.ok(text.includes(label), label);
  }
  await press('Escape');
  assert.equal(await js(selector => document.activeElement.matches(selector), help), true);
  await click(help);
  await wait(visible, dialog);
  await click(dialog + ' .dialog-actions button');
  assert.equal(await js(selector => document.activeElement.matches(selector), help), true);
}

async function candidateCorners({ js }) {
  return js(async () => {
    const { workbench } = await import('/renderer/workbench/core/app.js');
    return workbench.context().recognition.overlays().find(item => item.markers && item.points?.length === 4).points;
  });
}

async function dragCandidateNode(actions) {
  const initial = await candidateCorners(actions);
  const [start, end] = await actions.js(async points => {
    const { workbench } = await import('/renderer/workbench/core/app.js');
    const { createViewTransform } = await import('/shared/map/index.js');
    const { parse, view } = workbench.context();
    const transform = createViewTransform(parse, view);
    const bounds = document.querySelector('#map-canvas').getBoundingClientRect();
    return [points[0], [points[0][0] + 0.25, points[0][1] + 0.25]].map(point => {
      const [x, y] = transform.gridToScreen(point);
      return [x + bounds.left, y + bounds.top];
    });
  }, initial);
  await actions.drag(start, end, 1);
  const edited = await candidateCorners(actions);
  assert.notDeepEqual(edited[0], initial[0]);
  assert.deepEqual(edited.slice(1), initial.slice(1));
  return { initial, edited };
}

async function checkCandidateNodeEditing(actions, regionId) {
  const { js, click, command, typeValue, wait } = actions;
  const current = () => js(async () => {
    const { workbench } = await import('/renderer/workbench/core/app.js');
    const { revision, snapshot } = workbench.context();
    return { revision, shelves: snapshot.shelves };
  });
  const before = await current();
  const edit = id => click(`[data-candidate-id="${id}"] [data-recognition-edit-nodes]`);
  const badge = '[data-candidate-id="1"] [data-recognition-node-edited]:not([hidden])';
  await command('tool.recognition', { regionId });
  await typeValue('识别方式', 'sparse-pairs', 'change');
  await runRecognition(actions);
  await checkResultHelp(actions);
  await edit('1');
  await wait(visible, '[data-recognition-node-editor]');
  const { initial } = await dragCandidateNode(actions);
  await wait(visible, badge);
  await click(recognitionTab('params'));
  await runRecognition(actions);
  await edit('1');
  assert.deepEqual(await candidateCorners(actions), initial);
  assert.equal(await js(visible, badge), false);
  const { edited } = await dragCandidateNode(actions);
  await click('[data-recognition-finish-nodes]');
  for (const id of ['3', '11']) await click(`[data-candidate-id="${id}"] input`);
  await click('[data-recognition-apply="selected"]');
  await wait(panelClosed);
  const applied = await current();
  assert.equal(applied.revision, before.revision + 1);
  const created = applied.shelves.filter(shelf => !before.shelves.some(item => item.id === shelf.id));
  assert.equal(created.length, 3);
  assert.ok(created.some(shelf => JSON.stringify(shelf.cornersGrid) === JSON.stringify(edited)));
  await command('draft.undo');
  assert.deepEqual((await current()).shelves, before.shelves);
}

async function checkRecognitionGuard(actions, regionId) {
  const { js, wait, click, clickText, command, typeValue } = actions;
  const guard = '.modal-panel[aria-label="还有未确认编辑"]';
  const current = '.map-row[aria-current="page"]';
  await useNanchang(actions, regionId, false);
  await typeValue('识别方式', 'sparse-pairs', 'change');
  await runRecognition(actions);
  await click(candidateCheck);
  await click('[data-panel="operations"]');
  await click('[data-panel="maps"]');
  assert.equal(await js(visible, recognitionResults), true);
  await click('.map-row[data-map-id]:not([aria-current])');
  await wait(visible, guard);
  await clickText('继续编辑');
  await click('#back-to-hub');
  await wait(visible, guard);
  await clickText('继续编辑');
  const openOtherTool = command('tool.raster');
  await wait(visible, guard);
  await clickText('继续编辑');
  await openOtherTool;
  const mapId = await js(selector => document.querySelector(selector).dataset.mapId, current);
  const deleteCurrent = command('map.delete', { mapId });
  await wait(visible, '.modal-panel[aria-label="删除地图"]');
  await clickText('删除地图');
  await wait(visible, guard);
  await clickText('取消本次编辑');
  await deleteCurrent;
  await wait(() => document.querySelector('#map-name').textContent === '对照楼层');
  assert.equal(await js(panelClosed), true);
}

async function main() {
  await app.whenReady();
  const [px, py] = await seed();
  const recognitionRegions = await seedRecognition();
  const errors = [];
  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', event => { if (event.level === 'error') errors.push(event.message); });
    contents.on('preload-error', (_event, path, error) => { errors.push(path + ': ' + error.message); });
  });
  const desktop = await startDesktop({ show: false });
  try {
    await desktop.openLocalFile(projectPath);
    let window = BrowserWindow.getAllWindows()[0];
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
      const node = [...document.querySelectorAll('.tool-page button, [data-recognition] button, .modal-panel button')]
        .find(button => button.getClientRects().length && button.textContent.trim() === text);
      if (!node || node.disabled) throw new Error('not clickable: ' + text);
      node.click();
    }, label);
    const typeValue = (label, value, event = 'input') => js((label, value, event) => {
      const control = '[aria-label="' + label + '"]';
      const node = document.querySelector('.tool-page ' + control + ', [data-recognition] ' + control);
      if (!node) throw new Error('missing: ' + label);
      node.value = value;
      node.dispatchEvent(new Event(event, { bubbles: true }));
    }, label, value, event);
    const press = async code => {
      const keyboard = window.webContents.debugger;
      const [key, windowsVirtualKeyCode, text] = {
        Enter: ['Enter', 13, '\r'], Space: [' ', 32, ' '], Escape: ['Escape', 27, ''],
      }[code];
      const input = { key, code, windowsVirtualKeyCode };
      await keyboard.sendCommand('Input.dispatchKeyEvent', { ...input, type: text ? 'keyDown' : 'rawKeyDown', text });
      await keyboard.sendCommand('Input.dispatchKeyEvent', { ...input, type: 'keyUp' });
    };
    const drag = async ([x, y], [toX, toY], modifiers = 0) => {
      const keyboard = window.webContents.debugger;
      if (!keyboard.isAttached()) keyboard.attach();
      await keyboard.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, modifiers });
      await keyboard.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: toX, y: toY, button: 'left', buttons: 1, modifiers });
      await keyboard.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toX, y: toY, button: 'left', clickCount: 1, modifiers });
    };
    const capture = async name => {
      if (!process.env.MAP_MARKER_E2E_CAPTURE) return;
      await js(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const image = await window.webContents.capturePage();
      await writeFile(join(process.env.MAP_MARKER_E2E_CAPTURE, name + '.png'), image.toPNG());
    };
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
    const actions = { js, wait, click, clickText, typeValue, press, drag, capture, command,
      resize: (width, height) => window.setContentSize(width, height) };
    const open = async id => {
      await command('tool.' + id);
      await wait(visible, '.tool-page[data-tool="' + id + '"]');
      const box = await js(() => {
        const b = document.getElementById('tool-workspace').getBoundingClientRect();
        return [b.x,b.y,b.width,b.height];
      });
      assert.deepEqual(box, [214, 102, 1226, 764]);
    };
    const openRecognition = async target => {
      await command('tool.recognition', target);
      await wait(visible, recognitionPanel);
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
        if (id === 'recognition') await openRecognition();
        else await open(id);
        if (id === 'calibration') {
          await typeValue('控制点栅格 X', px);
          await typeValue('控制点栅格 Y', py);
        }
        await js(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const capture = await window.webContents.capturePage();
        assert.deepEqual(capture.getSize(), { width:1440, height:900 });
        await writeFile(join(output, board + '.png'), capture.toPNG());
        observed[board] = await js(id => {
          const container = document.querySelector(id === 'recognition' ? '[data-recognition]' : '#tool-workspace');
          const box = container.getBoundingClientRect();
          return { box: [box.x, box.y, box.width, box.height], cssDpr: devicePixelRatio,
            title: container.querySelector('h2').textContent };
        }, id);
        await clickText('取消');
      }
      await writeFile(join(output, 'capture.json'), JSON.stringify({
        fixture: '诸暨市图书馆 / 二楼 / 已保存 / 修订 12 / S006',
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
    await clickText('保存校准');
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
    await clickText('保存校准');
    await wait(() => !document.querySelector('.tool-page'));
    assert.equal((await getContext()).review.mode, 'reference');
    assert.equal((await getContext()).review.result, 'pass');
    console.log('22 PASS: original coordinates, offset preview, manual and reference review paths');

    const beforeRecognition = await getContext();
    await openRecognition();
    await checkRecognitionLayout(actions);
    await clickText('运行识别与校验');
    await clickText('取消识别');
    assert.equal((await getContext()).revision, beforeRecognition.revision);
    await runRecognition(actions);
    await typeValue('候选类别', 'match', 'change');
    await click('.tool-result-row [aria-label="选择 S006"]');
    await clickText('应用选中候选');
    await wait(panelClosed);
    const afterRecognition = await getContext();
    assert.equal(afterRecognition.revision, beforeRecognition.revision + 1);
    assert.notDeepEqual(afterRecognition.firstShelf.cornersGrid, beforeRecognition.firstShelf.cornersGrid);
    await command('draft.undo');
    assert.deepEqual((await getContext()).firstShelf.cornersGrid, beforeRecognition.firstShelf.cornersGrid);
    await openRecognition();
    await typeValue('识别范围', 'region', 'change');
    await runRecognition(actions);
    await clickText('取消');
    await js(observeRecognitionCanvas);
    await click('#canvas-tools [data-mode="fit"]');
    await dragRecognitionBox(actions);
    await click('[data-recognition-rebox]');
    await dragRecognitionBox(actions, true);
    await runRecognition(actions);
    await clickText('取消');
    assert.equal((await getContext()).revision, afterRecognition.revision + 1);
    console.log('23 PASS: all/region/box scopes, cancel without writing, rerun, apply selected match, undo');
    const opened = new Set(BrowserWindow.getAllWindows());
    await desktop.openLocalFile(nanchangProject);
    window = BrowserWindow.getAllWindows().find(candidate => !opened.has(candidate));
    window.webContents.setZoomFactor(1);
    await wait(() => document.getElementById('project-name').textContent === '南昌县图书馆' &&
      Boolean(document.querySelector('[data-display-code="S001"]')));
    await openRegionFromMenus(actions, recognitionRegions);
    if (!window.webContents.debugger.isAttached()) window.webContents.debugger.attach();
    await checkSparsePreview(actions);
    await checkReboxOverPanel(actions);
    await withRecognitionRows(actions, () => checkRecognitionSelection(actions));
    await checkBulkApply(actions, recognitionRegions[1]);
    await checkCandidateNodeEditing(actions, recognitionRegions[1]);
    await checkReadOnlyHelp(actions, recognitionRegions[1]);
    await checkRecognitionGuard(actions, recognitionRegions[1]);
    console.log('AT01–AT05 PASS: floating tabs, 42 scrollable rows and overlays, R002 focus and echoes, atomic bulk apply and undo, leave guards and read-only help');
    assert.deepEqual(errors, []);
  } finally {
    await desktop.dispose();
  }
}
void main().finally(() => rm(data, { recursive: true, force: true, maxRetries: 5 })).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
