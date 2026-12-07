import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow } from 'electron';
import { registerAppScheme } from '../../../src/main/app-protocol.js';
import { startDesktop } from '../../../src/main/desktop.js';
import { createProjectService } from '../../../src/worker/project/index.js';
import { createPublishMethods } from '../../../src/worker/project/publish-service.js';
import { createToolMethods } from '../../../src/worker/project/tools-service.js';
import { openProjectDb, readProject } from '../../../src/worker/db/index.js';

const folder = process.env.MAP_MARKER_E2E_CAPTURE;
assert.ok(folder, 'Electron 验收须使用隔离目录');
const projectPath = join(folder, '测量与辅助验收.mapproject');
const mapPath = join(folder, '合成底图.stcm');
const profile = join(folder, 'profile');
await mkdir(profile, { recursive: true });
app.setPath('userData', profile);
registerAppScheme();
app.on('window-all-closed', () => {});

const canvas = '#map-canvas';
const panel = '[data-analysis]';
const auxiliary = '[data-editor=auxiliary]';
const menuItem = id => `[data-command-item="${id}"]`;
const row = code => `[data-display-code="${code}"]`;
const mapRow = id => `[data-map-id="${id}"]`;
const rect = (x, y, w = 18, h = 5) => [[x, y + h], [x + w, y + h], [x + w, y], [x, y]];

function value(reply) {
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.value;
}

function syntheticMap() {
  const metadata = { dimension_width: 160, dimension_height: 120, origin_x: 4.5, origin_y: 3.2,
    resolution_x: 0.1, resolution_y: 0.1, floor: 2 };
  const fields = Object.entries(metadata).map(([key, number]) => {
    const name = Buffer.from(key);
    const contents = Buffer.from(String(number));
    const field = Buffer.alloc(4 + name.length + contents.length);
    field.writeUInt16LE(name.length, 0);
    name.copy(field, 2);
    field.writeUInt16LE(contents.length, 2 + name.length);
    contents.copy(field, 4 + name.length);
    return field;
  });
  return Buffer.concat([Buffer.from('STCM'), ...fields, Buffer.from('vnd.slamtec.map-layer/vnd.grid-map+binary\0explore'),
    Buffer.alloc(160 * 120)]);
}

async function seedDraft(send, scope) {
  let expectedRevision = 0;
  const apply = async (kind, fields) => {
    const command = { ...scope, kind, ...fields, expectedRevision };
    if (kind === 'shelf.merge') command.previewId = (await send('draft.preview', command)).previewId;
    const reply = await send('draft.apply', { ...command, mutationId: randomUUID() });
    expectedRevision = reply.revision;
    return reply.changed;
  };
  const corners = [rect(20, 20), rect(20.6, 40), rect(70, 20), rect(84, 76), rect(106, 76), rect(133, 76)];
  const shelves = [];
  for (const cornersGrid of corners) shelves.push((await apply('shelf.create', { cornersGrid })).shelves[0]);
  const [first, neighbor, child, main, merged, spare] = shelves;
  const face = { edge: 0, a: 3, b: 4 };
  const { regions: [source] } = await apply('region.create', { shelfIds: [first.id, neighbor.id], name: '文学区',
    prefix: '1区', rule: { startRack: 9, defaultFaceConfig: face } });
  const { regions: [continuation] } = await apply('region.create', { shelfIds: [child.id], name: '文学副区',
    prefix: '2区', rule: { defaultFaceConfig: face } });
  await apply('shelf.merge', { shelfIds: [main.id, merged.id], mainShelfId: main.id });
  await apply('shelf.delete', { shelfIds: [main.id, spare.id] });
  return { source, continuation, shelves };
}

async function seedProject() {
  await writeFile(mapPath, syntheticMap());
  const jobs = new Map();
  const service = createProjectService({
    extensions: { ...createToolMethods(), ...createPublishMethods() },
    emit: event => { if (event.event === 'job.result') jobs.set(event.jobId, event); },
  });
  const send = (method, input) => service.dispatch(method, input).then(value);
  const job = async (method, input) => {
    const { jobId } = await send(method, input);
    for (let i = 0; i < 200 && !jobs.has(jobId); i++) await delay(20);
    return value(jobs.get(jobId) ?? { ok: false, message: `未收到 ${method} 作业结果` });
  };
  try {
    const { sessionId } = await send('project.create', { path: projectPath, name: '工具验收' });
    const importFloor = async name => {
      const { previewId } = await job('map.prepareImport', { sessionId, name, path: mapPath });
      const { mapId, version } = await send('map.commitImport', { sessionId, previewId, mutationId: randomUUID() });
      return { sessionId, mapId, versionId: version.versionId };
    };
    const draft = await importFloor('工作地图');
    const geometry = await seedDraft(send, draft);
    const published = await importFloor('发布地图');
    await send('tools.updateCalibration', { ...published, expectedRevision: 0, mutationId: randomUUID(),
      offsetM: { x: 1.25, y: 2.75 }, mode: 'manualOffset', controlPoints: [], confirmed: true });
    const prepared = await job('version.preparePublish', { ...published, expectedRevision: 1 });
    assert.ok(prepared.canPublish, JSON.stringify(prepared.issues));
    await send('version.publish', { ...published, expectedRevision: 1, previewId: prepared.previewId,
      mutationId: randomUUID(), warningsConfirmed: true, note: '只读测量验收' });
    return { draft, published, ...geometry };
  } finally { await service.close(); }
}

function addPendingMap() {
  const db = openProjectDb(projectPath);
  const id = randomUUID();
  try {
    db.prepare('INSERT INTO maps (id, project_id, name, created_at) VALUES (?, ?, ?, ?)')
      .run(id, readProject(db).id, '待导入地图', new Date().toISOString());
    return id;
  } finally { db.close(); }
}

function browser(window) {
  const appModule = 'mapmarker://app/renderer/workbench/core/app.js';
  const evaluate = (fn, ...args) => window.webContents.executeJavaScript(`(async () => {
    const { workbench } = await import(${JSON.stringify(appModule)});
    return (${fn.toString()})(workbench, ...${JSON.stringify(args)});
  })()`);
  const wait = async (label, fn, ...args) => {
    for (let i = 0; i < 200; i++) {
      const result = await evaluate(fn, ...args);
      if (result) return result;
      await delay(25);
    }
    throw new Error(`${label}\n` + (await evaluate(() => document.body.innerText)).slice(-3000));
  };
  const click = selector => evaluate((_, selector) => document.querySelector(selector).click(), selector);
  const clickText = (label, selector = 'button') => evaluate((_, label, selector) => {
    const button = [...document.querySelectorAll(selector)].find(item => item.getClientRects().length &&
      item.textContent.trim() === label);
    if (!button || button.disabled) throw new Error('按钮不可用：' + label);
    button.click();
  }, label, selector);
  const change = (selector, input) => evaluate((_, selector, input) => {
    const field = document.querySelector(selector);
    field.value = input;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }, selector, input);
  const key = (key, modifiers = {}) => evaluate((_, key, modifiers) => document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers })), key, modifiers);
  const contextMenu = (selector, [x, y] = [310, 250]) => evaluate((_, selector, x, y) =>
    document.querySelector(selector).dispatchEvent(new MouseEvent('contextmenu', {
      button: 2, clientX: x, clientY: y, bubbles: true, cancelable: true,
    })), selector, x, y);
  const screenPoint = grid => evaluate(async (workbench, grid) => {
    const { parse, view } = workbench.context();
    const { createViewTransform } = await import('/shared/map/index.js');
    const point = createViewTransform(parse, view).gridToScreen(grid);
    const { x, y } = document.querySelector('#map-canvas').getBoundingClientRect();
    return [Math.round(x + point[0]), Math.round(y + point[1])];
  }, grid);
  const pointer = async (type, grid, modifiers = []) => {
    const [x, y] = await screenPoint(grid);
    window.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, modifiers });
    await delay(45);
  };
  const tap = async grid => { await pointer('mouseDown', grid); await pointer('mouseUp', grid); };
  const drag = async (from, to, modifiers = []) => {
    await pointer('mouseDown', from, modifiers);
    await pointer('mouseMove', to, ['leftbuttondown', ...modifiers]);
    await pointer('mouseUp', to, modifiers);
  };
  return { evaluate, wait, click, clickText, change, key, contextMenu, screenPoint, pointer, tap, drag };
}

const state = ui => ui.evaluate(workbench => {
  const { revision, snapshot, mapId, versionId, status } = workbench.context();
  return { revision, snapshot, mapId, versionId, status };
});
const selectorShown = (ui, selector) => ui.wait('出现 ' + selector, (_, selector) =>
  Boolean(document.querySelector(selector)?.getClientRects().length), selector);
const revision = (ui, n) => ui.wait('修订 ' + n, (workbench, target) =>
  workbench.context().revision === target && !workbench.context().editor, n);
const command = (ui, id) => ui.click(`[data-command="${id}"]`);
const tool = async (ui, menu, id) => { await command(ui, menu + '.menu'); await ui.click(menuItem(id)); };

async function checkContinuation(ui, fixture) {
  const before = (await state(ui)).revision;
  await ui.click('[data-tab=regions]');
  const open = async () => {
    await ui.evaluate((_, name) => [...document.querySelectorAll('.region-card')]
      .find(node => node.textContent.includes(name)).click(), fixture.continuation.name);
    await command(ui, 'region.settings');
    await ui.change('[aria-label="起号方式"]', 'continue');
  };
  await open();
  await ui.clickText('预览编号并保存');
  await ui.wait('接续源必填', () => document.querySelector('[data-editor=regionSettings]')?.textContent.includes('请选择有效的接续源区域'));
  assert.equal((await state(ui)).revision, before);
  const sourceSelector = '[aria-label="接续源区域"]';
  await ui.change(sourceSelector, fixture.source.id);
  assert.deepEqual(await ui.evaluate(() => {
    const start = document.querySelector('[aria-label="起始架号"]');
    return [start.value, start.readOnly];
  }), ['11', true]);
  await ui.clickText('预览编号并保存');
  await selectorShown(ui, '#modal-layer .modal-panel');
  await ui.clickText('取消', '#modal-layer button');
  await ui.wait('回到区域设置', workbench => !document.querySelector('#modal-layer .modal-panel') &&
    workbench.context().saveState === 'saved');
  assert.equal((await state(ui)).revision, before);
  await ui.clickText('预览编号并保存');
  await selectorShown(ui, '#modal-layer .modal-panel');
  await ui.clickText('确认并保存');
  await revision(ui, before + 1);
  const inherited = await ui.evaluate((workbench, id) => workbench.context().shelfLabels.byShelf.get(id), fixture.shelves[2].id);
  assert.equal(inherited.rackCode, '1区11架');
  assert.ok(inherited.corners.every(point => point.displayName.startsWith('1区11架')));
  assert.match(await ui.evaluate(() => [...document.querySelectorAll('.region-card')].at(-1).textContent), /文学副区.*1区11架.*接续/);
  await command(ui, 'draft.undo');
  await revision(ui, before + 2);
  await command(ui, 'draft.redo');
  await revision(ui, before + 3);
  await ui.click('[data-tab=shelves]');
  return inherited.rackCode;
}

async function checkCanvasMenus(ui) {
  for (const grid of [[12, 65], [29, 32], [24, 22]]) {
    await ui.contextMenu(canvas, await ui.screenPoint(grid));
    assert.match(await ui.evaluate((_, selector) => document.querySelector(selector).textContent,
      menuItem('map.selectionTool')), /选择.*当前/);
    await ui.click(menuItem('map.panTool'));
    assert.equal(await ui.evaluate(() => document.querySelector('#viewport').dataset.mode), 'pan');
    await ui.contextMenu(canvas, await ui.screenPoint(grid));
    assert.match(await ui.evaluate((_, selector) => document.querySelector(selector).textContent,
      menuItem('map.panTool')), /平移.*当前/);
    await ui.click(menuItem('map.selectionTool'));
  }
}

async function checkDeletedShelves(ui, fixture) {
  const before = (await state(ui)).revision;
  const [, , , main, merged, spare] = fixture.shelves;
  await ui.change('[aria-label="按复核状态筛选"]', 'deleted');
  await ui.contextMenu(row(spare.displayCode));
  await ui.click(menuItem('shelf.restoreDeleted'));
  await ui.clickText('确认恢复');
  await selectorShown(ui, '#modal-layer .modal-panel');
  await ui.clickText('确认并保存');
  await revision(ui, before + 1);
  await command(ui, 'draft.undo');
  await revision(ui, before + 2);
  await ui.click(`${row(main.displayCode)} [data-deleted-row-menu]`);
  await ui.click(menuItem('shelf.purge'));
  await ui.clickText('彻底删除');
  await revision(ui, before + 3);
  assert.ok((await state(ui)).snapshot.shelves.every(shelf => ![main.id, merged.id].includes(shelf.id)));
  await command(ui, 'draft.undo');
  await revision(ui, before + 4);
  assert.equal((await state(ui)).snapshot.shelves.find(shelf => shelf.id === merged.id).mergedIntoId, main.id);
  await command(ui, 'draft.redo');
  await revision(ui, before + 5);
  await command(ui, 'shelf.clearDeleted');
  await ui.clickText('清空已删除', '#modal-layer button');
  await revision(ui, before + 6);
  assert.ok((await state(ui)).snapshot.shelves.every(shelf => shelf.lifecycle === 'active'));
  assert.ok(await ui.evaluate(() => document.querySelector('[data-command="shelf.clearDeleted"]').disabled));
  await ui.change('[aria-label="按复核状态筛选"]', 'all');
}

async function checkCornerSnaps(ui, fixture) {
  const before = (await state(ui)).revision;
  const [first, neighbor] = fixture.shelves;
  await ui.click(row(first.displayCode));
  await ui.key('F2');
  const editor = '[data-editor=corners]';
  await selectorShown(ui, editor);
  const corners = () => ui.evaluate(workbench => workbench.context().editor.overlays()[0].points);
  const start = first.cornersGrid[0];
  await ui.pointer('mouseDown', start);
  await ui.pointer('mouseMove', [20.25, 25.25], ['leftbuttondown']);
  assert.ok(await ui.evaluate(workbench => workbench.context().editor.overlays().some(item => item.rightAngles?.length)));
  await ui.pointer('mouseUp', [20.25, 25.25]);
  await ui.drag((await corners())[0], [20.8, 25.4], ['alt']);
  const free = (await corners())[0];
  assert.ok(Math.abs(free[0] - neighbor.cornersGrid[0][0]) > 1e-5, JSON.stringify(free));
  await ui.click('[aria-label="书架直角"]');
  await ui.pointer('mouseDown', free);
  await ui.pointer('mouseMove', [20.8, 25.4], ['leftbuttondown']);
  assert.ok(await ui.evaluate(workbench => workbench.context().editor.overlays().some(item => item.dash?.length)));
  await ui.pointer('mouseUp', [20.8, 25.4]);
  assert.equal((await corners())[0][0], neighbor.cornersGrid[0][0]);
  await ui.clickText('保存几何修改');
  await revision(ui, before + 1);
  const saved = (await state(ui)).snapshot.shelves.find(shelf => shelf.id === first.id).cornersGrid[0];
  assert.equal(saved[0], neighbor.cornersGrid[0][0]);
  await command(ui, 'draft.undo');
  await revision(ui, before + 2);
  await command(ui, 'map.fit');
  return { before: start, alt: free, saved };
}

async function checkAuxiliaryCreation(ui) {
  let count = (await state(ui)).revision;
  const add = async (kind, draw) => {
    await tool(ui, 'auxiliary', `auxiliary.${kind}`);
    await selectorShown(ui, auxiliary);
    await draw();
    await ui.click(`${auxiliary} .editor-actions .primary`);
    await revision(ui, ++count);
  };
  await add('point', () => ui.tap([20.35, 25.15]));
  await add('line', async () => { await ui.tap([8, 57]); await ui.tap([34, 57]); });
  await add('rect', () => ui.drag([11, 73], [34, 92]));
  await add('circle', async () => { await ui.tap([53, 52]); await ui.change('[data-auxiliary-radius]', '0.5'); });
  const items = (await state(ui)).snapshot.auxiliaries;
  assert.deepEqual(items.map(item => [item.kind, item.displayCode]), [['point', 'A001'], ['line', 'A002'], ['rect', 'A003'], ['circle', 'A004']]);
  assert.deepEqual(items[0].pointGrid, [20, 25]);
  assert.equal(items[3].radiusM, 0.5);
  return items;
}

const recordText = ui => ui.evaluate(() => [...document.querySelectorAll('[data-measurement-record]')]
  .map(item => item.querySelector('div:first-child').textContent));
const closeAnalysis = ui => ui.click(`${panel} [aria-label=关闭]`);
const mode = (ui, kind) => ui.change('[data-analysis-mode]', kind);
const tab = (ui, kind) => ui.click(`[data-analysis-tab=${kind}]`);
const measurement = (ui, action) => ui.click(`[data-analysis-action=${action}]`);

async function checkDistances(ui) {
  await tool(ui, 'analysis', 'analysis.distance');
  await selectorShown(ui, panel);
  await ui.tap([20.35, 25.1]);
  await ui.tap([37.7, 25.1]);
  assert.match((await recordText(ui)).at(-1), /两点距离 1\.800 m/);
  await mode(ui, 'point-line');
  await ui.tap([25, 45]);
  await ui.pointer('mouseMove', [25, 25]);
  assert.match(await ui.evaluate(() => document.querySelector('.analysis-snap').textContent), /垂足/);
  await ui.tap([25, 25]);
  assert.match((await recordText(ui)).at(-1), /垂直距离 2\.000 m.*垂足在线段上/);
  await mode(ui, 'lines');
  await ui.tap([25, 25]);
  await ui.tap([25, 40]);
  assert.match((await recordText(ui)).at(-1), /最短距离 1\.500 m.*平行净距 1\.500 m/);
  await ui.tap([25, 25]);
  await ui.key('Escape');
  assert.equal((await recordText(ui)).length, 3);
  assert.equal(await ui.evaluate(() => document.querySelector('[data-analysis-readout]').textContent), '等待拾取');
}

async function checkAreasAndAngle(ui, fixture, items) {
  await tab(ui, 'area');
  for (const [key, text] of [
    [`region:${fixture.source.id}`, /面积.*m².*文学区/], [`shelf:${fixture.shelves[0].id}`, /面积 0\.900 m²/],
    [`auxiliary:${items[2].id}`, /面积.*m².*辅助矩形/], [`auxiliary:${items[3].id}`, /面积 0\.785 m².*辅助圆/],
  ]) {
    await ui.change('[data-analysis-object]', key);
    await measurement(ui, 'finish');
    assert.match((await recordText(ui)).at(-1), text);
  }
  await mode(ui, 'polygon');
  for (const point of [[48, 71], [67, 71], [58, 79], [67, 93], [48, 93]]) await ui.tap(point);
  await measurement(ui, 'finish');
  assert.equal((await recordText(ui)).length, 8);
  for (const point of [[48, 71], [67, 93], [48, 93], [67, 71]]) await ui.tap(point);
  await measurement(ui, 'finish');
  assert.match(await ui.evaluate(() => document.querySelector('[data-analysis] .form-error').textContent), /自交/);
  assert.equal((await recordText(ui)).length, 8);
  await mode(ui, 'rectangle');
  await ui.drag([48, 73], [67, 93]);
  assert.match((await recordText(ui)).at(-1), /面积.*m².*周长.*m/);
  await tab(ui, 'angle');
  await ui.tap([25, 25]);
  await ui.tap([20, 22.5]);
  assert.match((await recordText(ui)).at(-1), /夹角 90\.00°/);
  assert.ok(await ui.evaluate(workbench => workbench.context().analysis.overlays().some(item => item.arcs?.length)));
}

async function checkAnalysis(ui, fixture, items) {
  const before = await state(ui);
  await checkDistances(ui);
  await checkAreasAndAngle(ui, fixture, items);
  const records = await recordText(ui);
  assert.equal(records.length, 10);
  const copy = await ui.evaluate(workbench => {
    let copied;
    const previous = workbench.copyText;
    workbench.copyText = text => { copied = text; };
    try { document.querySelector('[data-measurement-action=copy]').click(); }
    finally { workbench.copyText = previous; }
    return copied;
  });
  assert.match(copy, /两点距离 1\.800 m/);
  await ui.click('[data-measurement-action=remove]');
  assert.equal((await recordText(ui)).length, 9);
  await measurement(ui, 'clear');
  assert.deepEqual(await recordText(ui), []);
  await closeAnalysis(ui);
  assert.deepEqual(await state(ui), before);
  return records;
}

async function checkAuxiliaryManagement(ui, items) {
  const before = (await state(ui)).revision;
  await tool(ui, 'auxiliary', 'auxiliary.point');
  const itemActions = `[data-auxiliary-id="${items[1].id}"]`;
  await ui.click(`${itemActions} [data-auxiliary-action=locate]`);
  await ui.click(`${itemActions} [data-auxiliary-action=delete]`);
  await ui.clickText('删除辅助图形', '#modal-layer button');
  await ui.wait('辅助线已删除', workbench => workbench.context().snapshot.auxiliaries.length === 3);
  await ui.click(`${auxiliary} [aria-label=关闭]`);
  await command(ui, 'draft.undo');
  await revision(ui, before + 2);
  await command(ui, 'draft.redo');
  await revision(ui, before + 3);
  await tool(ui, 'auxiliary', 'auxiliary.clear');
  await ui.clickText('清空全部辅助', '#modal-layer button');
  await revision(ui, before + 4);
  assert.deepEqual((await state(ui)).snapshot.auxiliaries, []);
  await command(ui, 'draft.undo');
  await revision(ui, before + 5);
  assert.deepEqual((await state(ui)).snapshot.auxiliaries, items.filter(item => item !== items[1]));
  await ui.click('[data-corner-toggle=showAuxiliaries]');
  await ui.wait('辅助图层显隐偏好已保存', async workbench => {
    const prefs = await workbench.request('preferences.get', workbench.scope());
    return prefs.value?.layout?.showAuxiliaries === false;
  });
}

async function switchMap(ui, id, status) {
  await ui.click(mapRow(id));
  await ui.wait('切换地图 ' + status, (workbench, id, status) => {
    const current = workbench.context();
    return current.mapId === id && (current.status ?? null) === status;
  }, id, status ?? null);
}

async function reopen(ui, readOnly) {
  if (await ui.evaluate(workbench => Boolean(workbench.scope().sessionId))) {
    await ui.click('#back-to-hub');
    await ui.wait('关闭项目', workbench => !workbench.scope().sessionId);
  }
  await ui.evaluate(async (workbench, readOnly) => {
    const picked = await workbench.request('files.pick', { purpose: 'project-open' });
    if (!picked.ok) throw new Error(picked.message);
    const opened = await workbench.request('project.open', { token: picked.value.token, readOnly });
    if (!opened.ok) throw new Error(opened.message);
    await workbench.useProject(opened.value);
  }, readOnly);
}

async function checkPublishedAnalysis(ui, fixture) {
  await switchMap(ui, fixture.published.mapId, 'published');
  const before = await state(ui);
  assert.ok(await ui.evaluate(() => document.querySelector('[data-command="auxiliary.menu"]').disabled));
  await tool(ui, 'analysis', 'analysis.distance');
  await ui.tap([20, 26]);
  await ui.tap([39, 36]);
  const result = await recordText(ui);
  assert.match(result[0], /两点距离 [\d.]+ m/);
  assert.deepEqual(await state(ui), before);
  await ui.contextMenu(mapRow(fixture.published.mapId));
  assert.equal(await ui.evaluate((_, selector) => document.querySelector(selector).getAttribute('aria-disabled'), menuItem('map.delete')), 'true');
  await ui.key('Escape');
  await closeAnalysis(ui);
  return result[0];
}

async function checkMapDeletion(ui, fixture) {
  const openDelete = async mapId => {
    await ui.contextMenu(mapRow(mapId));
    await ui.click(menuItem('map.delete'));
    await selectorShown(ui, '#modal-layer .modal-panel');
  };
  const deleteMap = async mapId => {
    await openDelete(mapId);
    await ui.clickText('删除地图', '#modal-layer button');
    await ui.wait('地图已删除', (workbench, id) => !workbench.context().maps.some(map => map.mapId === id), mapId);
  };
  await switchMap(ui, fixture.pendingId, null);
  assert.ok(await ui.evaluate(() => !document.querySelector('#empty-map').hidden));
  await openDelete(fixture.pendingId);
  await ui.clickText('取消', '#modal-layer button');
  await ui.wait('取消删图确认', () => !document.querySelector('#modal-layer .modal-panel'));
  assert.equal((await state(ui)).mapId, fixture.pendingId);
  await deleteMap(fixture.pendingId);
  await ui.wait('删除当前地图后切到工作图', (workbench, id) => workbench.context().mapId === id, fixture.draft.mapId);
  await deleteMap(fixture.published.mapId);
  assert.equal((await state(ui)).mapId, fixture.draft.mapId);
  await deleteMap(fixture.draft.mapId);
  assert.ok(await ui.evaluate(workbench => !workbench.context().mapId && !document.querySelector('#empty-map').hidden));
}

function checkSqlite() {
  const db = openProjectDb(projectPath, { readOnly: true });
  try {
    const tables = ['maps', 'map_versions', 'map_assets', 'draft_operations', 'legacy_imports'];
    for (const table of tables) assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0);
    const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
    const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
    assert.equal(integrity, 'ok');
    assert.deepEqual(foreignKeys, []);
    return { integrity, foreignKeys };
  } finally { db.close(); }
}

async function main() {
  const fixture = await seedProject();
  fixture.pendingId = addPendingMap();
  const desktop = await startDesktop({ show: false, nativeDialog: {
    showOpenDialog: async () => ({ canceled: false, filePaths: [projectPath] }),
  } });
  try {
    const window = await desktop.openHub();
    const ui = browser(window);
    await reopen(ui, true);
    const published = await checkPublishedAnalysis(ui, fixture);
    await reopen(ui, false);
    await switchMap(ui, fixture.published.mapId, 'draft');
    assert.notEqual((await state(ui)).versionId, fixture.published.versionId);
    await selectorShown(ui, mapRow(fixture.draft.mapId));
    await switchMap(ui, fixture.draft.mapId, 'draft');
    const continuation = await checkContinuation(ui, fixture);
    await checkCanvasMenus(ui);
    await checkDeletedShelves(ui, fixture);
    const cornerSnaps = await checkCornerSnaps(ui, fixture);
    const items = await checkAuxiliaryCreation(ui);
    const measurements = await checkAnalysis(ui, fixture, items);
    await checkAuxiliaryManagement(ui, items);
    await reopen(ui, true);
    const persisted = await state(ui);
    assert.equal(persisted.snapshot.shelves.length, 3);
    assert.equal(persisted.snapshot.auxiliaries.length, 3);
    assert.ok(await ui.evaluate(workbench => workbench.context().layout.showAuxiliaries === false));
    await reopen(ui, false);
    await checkMapDeletion(ui, fixture);
    const sqlite = checkSqlite();
    await writeFile(join(folder, 'capture.json'), JSON.stringify({ continuation, cornerSnaps, measurements,
      published, auxiliaryKinds: items.map(item => item.kind), sqlite }, null, 2) + '\n');
    console.log('AT01–AT08 Electron PASS：跨区接续、画布模式、三级地图删除、彻底删架、吸附、测量和辅助图形。');
  } finally { await desktop.dispose(); }
}

app.whenReady().then(main).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
