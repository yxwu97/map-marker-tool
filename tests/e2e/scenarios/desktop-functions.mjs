import assert from 'node:assert/strict';
import { mkdirSync, realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { app, BrowserWindow, clipboard, shell } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import { formatExportCoord } from '../../../src/shared/exports/index.js';
import { gridToWorld } from '../../../src/shared/map/index.js';
import { openProjectDb } from '../../../src/worker/db/index.js';
import { registerAppScheme } from '../../../src/main/app-protocol.js';

const modulePath = 'mapmarker://app/renderer/workbench/core/app.js';
const previewList = '#modal-layer [aria-label="区域变化"]';
const numbers = '#canvas-tools [data-corner-toggle="showCornerNumbers"]';
const coordinates = '#canvas-tools [data-corner-toggle="showCornerCoordinates"]';
const isDetailVisible = "Boolean(document.querySelector('[data-shelf-details]')?.getClientRects().length)";
const modalButton = label => `[...document.querySelectorAll('#modal-layer button')].find(
  button => button.textContent.trim() === ${JSON.stringify(label)} && !button.disabled && button.getClientRects().length
)`;

function browserActions({ js, click, clickText, wait }) {
  const evaluate = (fn, argument) => js(`(async () => {
    const { workbench } = await import(${JSON.stringify(modulePath)});
    return (${fn.toString()})(workbench, ${JSON.stringify(argument)});
  })()`);
  const ledger = () => evaluate(async app => {
    const reply = await app.request('map.getVersion', app.scope());
    if (!reply.ok) throw new Error(reply.message);
    const { revision, operationCursor, operationCount, snapshot } = reply.value;
    return { revision, operationCursor, operationCount, snapshot };
  });
  const revision = target => wait(`document.querySelector('#save-state').textContent.endsWith('修订 ${target}')
    && !document.querySelector('[data-editor]')`, '地图修订 ' + target);
  const preview = async () => {
    await wait(`Boolean(${modalButton('确认并保存')})`, '区域确认框');
    return js(`[...document.querySelectorAll(${JSON.stringify(previewList + ' li')})].map(item => item.textContent)`);
  };
  const cancel = async () => {
    await js(`${modalButton('取消')}.click()`);
    await wait("!document.querySelector('#modal-layer .modal-panel')", '关闭预览');
  };
  const confirm = async target => { await clickText('确认并保存'); await revision(target); };
  const undo = async target => { await click('[data-command="draft.undo"]'); await revision(target); };
  const reloadSelect = (label, value) => evaluate((_app, { label, value }) => {
    const field = document.querySelector(`select[aria-label="${label}"]`);
    field.value = value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }, { label, value });
  return { evaluate, ledger, revision, preview, cancel, confirm, undo, reloadSelect };
}

async function checkSelectionRegion(ui, actions) {
  await actions.reloadSelect('按复核状态筛选', 'all');
  const manual = await actions.ledger();
  assert.equal(manual.snapshot.regions.length, 1);
  assert.equal(manual.snapshot.regions[0].boundaryMode, 'manual');
  const open = async () => {
    await ui.click('[data-display-code=M001]');
    for (const shelf of ['M002', 'M003']) {
      await ui.js(`document.querySelector('[data-display-code=${shelf}]')
        .dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true }))`);
    }
    await ui.click('[data-display-code=M001] [data-row-menu]');
    await ui.click('[data-command-item="region.fromSelection"]');
  };
  await open();
  await ui.wait("document.querySelector('#map-notice').textContent.includes('同时完整包含')", '手绘边界仍包住转出的书架');
  assert.match(await ui.js("document.querySelector('#map-notice').textContent"), /M00[123].*R001.*R002/);
  assert.deepEqual(await actions.ledger(), manual);
  await actions.evaluate(async (app, { sourceId, shelfIds }) => {
    for (const command of [{ kind: 'region.remove', regionId: sourceId }, { kind: 'region.create', shelfIds }]) {
      const reply = await app.request('draft.apply', { ...app.draftBase(), ...command, mutationId: crypto.randomUUID() });
      if (!reply.ok) throw new Error(reply.message);
      await app.refreshVersion();
    }
  }, { sourceId: manual.snapshot.regions[0].id, shelfIds: manual.snapshot.shelves.map(shelf => shelf.id) });
  const initial = await actions.ledger();
  await open();
  const cancelled = await actions.preview();
  const source = initial.snapshot.regions[0];
  assert.ok(cancelled.some(line => line.startsWith('删除 · ' + source.displayCode) && /3 架.*0 架/.test(line)));
  assert.ok(cancelled.some(line => line.startsWith('新建 · ') && /0 架.*3 架/.test(line)));
  await actions.cancel();
  assert.deepEqual(await actions.ledger(), initial);
  await open();
  const savedPreview = await actions.preview();
  assert.deepEqual(savedPreview, cancelled);
  await actions.confirm(initial.revision + 1);
  const created = await actions.ledger();
  assert.equal(created.operationCount, initial.operationCursor + 1);
  assert.equal(created.snapshot.regions.length, 1);
  const target = created.snapshot.regions[0];
  assert.notEqual(target.id, source.id);
  assert.deepEqual(new Set(created.snapshot.shelves.map(shelf => shelf.regionId)), new Set([target.id]));
  await ui.click('[data-tab="regions"]');
  assert.match(await ui.js("document.querySelector('.region-card').textContent"), /3 架.*1区1架.*1区3架/);
  await ui.click('.region-members summary');
  const member = created.snapshot.shelves.find(shelf => shelf.displayCode === 'M001');
  await ui.click(`[data-region-member="${member.id}"]`);
  await ui.wait("document.querySelector('.shelf-row.selected')?.dataset.displayCode === 'M001'", '区域成员定位');
  const located = await verifyLocated(actions, member.id);
  assert.equal(located, true);
  await actions.undo(initial.revision + 2);
  const undone = await actions.ledger();
  assert.equal(undone.operationCursor, initial.operationCursor);
  assert.deepEqual(undone.snapshot, initial.snapshot);
  return { preview: cancelled, cancelledRevision: initial.revision, savedRevision: created.revision };
}

function verifyLocated(actions, shelfId) {
  return actions.evaluate(async (app, shelfId) => {
    const state = app.context();
    const { createViewTransform } = await import('mapmarker://app/shared/map/index.js');
    const points = state.snapshot.shelves.find(shelf => shelf.id === shelfId).cornersGrid;
    const center = [0, 1].map(axis => points.reduce((sum, point) => sum + point[axis] / 4, 0));
    const pixel = createViewTransform(state.parse, state.view).gridToScreen(center);
    const canvas = document.querySelector('#map-canvas');
    return Math.abs(pixel[0] - canvas.clientWidth / 2) < 1 && Math.abs(pixel[1] - canvas.clientHeight / 2) < 1;
  }, shelfId);
}

async function drawEmptyRectangle(ui, actions, from, to) {
  await ui.click('[data-command="region.new"]');
  await actions.reloadSelect('绘制方式', 'rectangle');
  await ui.mouse('mouseDown', from);
  await ui.mouse('mouseMove', to);
  await ui.mouse('mouseUp', to);
  await ui.clickText('保存区域');
  const preview = await actions.preview();
  assert.ok(preview.some(line => line.startsWith('新建 · ') && /0 架.*0 架/.test(line)));
  const before = await actions.ledger();
  await actions.confirm(before.revision + 1);
  const after = await actions.ledger();
  const region = after.snapshot.regions.find(item => !before.snapshot.regions.some(old => old.id === item.id));
  assert.equal(region.boundaryMode, 'manual');
  assert.equal(region.boundaryGrid.length, 4);
  for (const axis of [0, 1]) assert.equal(new Set(region.boundaryGrid.map(point => point[axis])).size, 2);
  return region.displayCode;
}

async function checkBoundaryMembership(ui, actions) {
  const initial = await actions.ledger();
  const region = initial.snapshot.regions[0];
  await ui.click('[data-tab="regions"]');
  await ui.click('.region-card');
  await ui.clickText('编辑区域边界');
  await actions.reloadSelect('绘制方式', 'rectangle');
  await ui.mouse('mouseDown', [4, 90]);
  await ui.mouse('mouseMove', [75, 42]);
  await ui.mouse('mouseUp', [75, 42]);
  await ui.clickText('保存区域');
  const preview = await actions.preview();
  assert.ok(preview.some(line => line.startsWith('沿用 · ' + region.displayCode) && /3 架.*2 架/.test(line)));
  await actions.cancel();
  assert.deepEqual(await actions.ledger(), initial);
  await ui.clickText('保存区域');
  assert.deepEqual(await actions.preview(), preview);
  await actions.confirm(initial.revision + 1);
  const updated = await actions.ledger();
  assert.equal(updated.snapshot.shelves.find(shelf => shelf.displayCode === 'M003').regionId, null);
  assert.equal(updated.snapshot.shelves.filter(shelf => shelf.regionId === region.id).length, 2);
  await actions.undo(initial.revision + 2);
  assert.deepEqual((await actions.ledger()).snapshot, initial.snapshot);
  return preview;
}

async function prepareRegroupFixture(actions) {
  const initial = await actions.ledger();
  assert.equal(initial.snapshot.shelves.length, 66);
  assert.equal(initial.snapshot.regions.length, 2);
  const shelf = initial.snapshot.shelves.find(item => item.displayCode === 'S005');
  const oldRegion = initial.snapshot.regions.find(region => region.id !== shelf.regionId);
  await actions.evaluate(async (app, id) => {
    const apply = async command => {
      const reply = await app.request('draft.apply', { ...app.draftBase(), ...command, mutationId: crypto.randomUUID() });
      if (!reply.ok) throw new Error(reply.message);
      await app.refreshVersion();
    };
    // Remove membership from a current natural region and add a distinct empty
    // rectangle. Regroup should retain the S005 region and report all other changes.
    await apply({ kind: 'region.update', regionId: id, shelfIds: [] });
    await apply({ kind: 'region.create', boundaryGrid: [[1, 1], [1, 11], [11, 11], [11, 1]], shelfIds: [] });
  }, oldRegion.id);
  const prepared = await actions.ledger();
  const empty = prepared.snapshot.regions.find(item => !initial.snapshot.regions.some(old => old.id === item.id));
  assert.ok(empty);
  return { prepared, empty, retainedId: shelf.regionId, oldRegion };
}

async function checkRegroup(ui, actions) {
  const { prepared, empty, retainedId, oldRegion } = await prepareRegroupFixture(actions);
  await ui.click('[data-tab="regions"]');
  await ui.clickText('整图重新划区');
  const preview = await actions.preview();
  for (const kind of ['沿用', '新建', '删除']) assert.ok(preview.some(line => line.startsWith(kind + ' · ')));
  for (const region of [empty, oldRegion]) {
    assert.ok(preview.some(line => line.startsWith('删除 · ' + region.displayCode) && /0 架.*0 架/.test(line)));
  }
  await ui.capture('桌面功能-重新划区预览');
  await actions.cancel();
  assert.deepEqual(await actions.ledger(), prepared);
  await ui.clickText('整图重新划区');
  await actions.preview();
  await actions.confirm(prepared.revision + 1);
  const regrouped = await actions.ledger();
  assert.equal(regrouped.operationCursor, prepared.operationCursor + 1);
  assert.ok(regrouped.snapshot.regions.some(item => item.id === retainedId));
  assert.ok(regrouped.snapshot.regions.every(item => item.id !== empty.id && item.id !== oldRegion.id));
  assert.equal(regrouped.snapshot.regions.length, 2);
  await actions.undo(prepared.revision + 2);
  assert.deepEqual((await actions.ledger()).snapshot, prepared.snapshot);
  await ui.click('[data-command="draft.redo"]');
  await actions.revision(prepared.revision + 3);
  assert.deepEqual((await actions.ledger()).snapshot, regrouped.snapshot);
  return { preview, cancelledRevision: prepared.revision, savedRevision: regrouped.revision };
}

async function readOutput(file) {
  for (let count = 0; count < 200; count++) {
    try { return await readFile(file, 'utf8'); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await delay(35);
    }
  }
  throw new Error('没有导出节点 CSV：' + file);
}

async function exportCsv(ui, file) {
  await ui.click('[data-command="export.menu"]');
  await ui.click('[data-command-item="export.csv"]');
  const output = await readOutput(file);
  const [header, ...rows] = output.trim().split(/\r?\n/);
  assert.equal(header, 'id,display_name,type,group,pose.x,pose.y,pose.yaw');
  assert.equal(rows.length, 264);
  return rows.map(line => line.split(','));
}

async function focusS005(ui, actions, viewPatch = {}) {
  await ui.click('[data-tab="shelves"]');
  await ui.click('[data-display-code=S005]');
  await actions.evaluate(async (app, patch) => {
    const { centerMapOn } = await import('mapmarker://app/renderer/canvas/index.js');
    const { parse, view, snapshot, viewport } = app.context();
    const corners = snapshot.shelves.find(shelf => shelf.displayCode === 'S005').cornersGrid;
    const center = [0, 1].map(axis => corners.reduce((sum, point) => sum + point[axis] / 4, 0));
    app.updateView(centerMapOn(parse, { ...view, ...patch, scale: 4 }, center, viewport), { persist: false });
  }, viewPatch);
}

async function checkDetailSelection(ui, actions) {
  await focusS005(ui, actions);
  const switches = await ui.js('[' + [numbers, coordinates].map(selector =>
    'document.querySelector(' + JSON.stringify(selector) + ').getAttribute("aria-pressed")').join(',') + ']');
  assert.deepEqual(switches, ['true', 'false']);
  assert.equal(await ui.js(isDetailVisible), false);
  await ui.click(coordinates);
  await ui.wait(isDetailVisible, '开启四角坐标');
  await ui.click('[data-display-code=S006]');
  assert.match(await ui.js("document.querySelector('[data-shelf-details]').textContent"), /S006/);
  await ui.js("document.querySelector('[data-display-code=S005]')" +
    ".dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true }))");
  assert.equal(await ui.js(isDetailVisible), false);
  await actions.evaluate(app => app.selectShelves([]));
  assert.equal(await ui.js(isDetailVisible), false);
  await focusS005(ui, actions);
  await ui.click('[data-map-id]:last-of-type');
  await ui.wait("document.querySelector('#map-name').textContent === '实验楼层'", '切到第二张地图');
  assert.equal(await ui.js(isDetailVisible), false);
  await ui.click('[data-map-id]:first-of-type');
  await ui.wait("document.querySelector('#map-name').textContent === '二楼'", '切回二楼');
  await focusS005(ui, actions);
  await ui.wait(isDetailVisible, '恢复当前单选书架');
}

async function setFaceColumns(ui, actions) {
  await focusS005(ui, actions);
  const before = await actions.ledger();
  const initial = await inspectS005(actions);
  const { aEdge, rackCode } = initial.label;
  assert.match(initial.detailText, /列数.*列（共 .* 节）/s);
  assert.equal(await ui.js("document.querySelector('[data-display-code=S005] > span').textContent"), rackCode);
  assert.equal(initial.details.length, 4);
  assert.ok(initial.details.every(detail => /[AB]面\d+列[SE]$/.test(detail.name)));
  await ui.click('[data-display-code=S005] [data-row-menu]');
  await ui.click('[data-command-item="shelf.editBusiness"]');
  await ui.click('[data-editor=business] [aria-label="启用 A/B 面点名"]');
  await actions.reloadSelect('A 面长边', String(aEdge));
  await ui.fill('[data-editor=business] [aria-label="A 面节数"]', '4');
  await ui.fill('[data-editor=business] [aria-label="B 面节数"]', '5');
  await ui.clickText('保存属性');
  await actions.revision(before.revision + 1);
}

async function reverseDirections(ui, actions) {
  const before = await actions.ledger();
  const shelf = before.snapshot.shelves.find(item => item.displayCode === 'S005');
  const rule = before.snapshot.regions.find(region => region.id === shelf.regionId).rule;
  await ui.click('[data-tab="regions"]');
  await actions.evaluate((app, id) => {
    app.selectRegion(id);
  }, shelf.regionId);
  assert.equal(await ui.js('Boolean(document.querySelector(\'select[aria-label="列顺序"]\'))'), false);
  await ui.click('[data-command="region.settings"]');
  await ui.capture('四角与区域交互-区域设置');
  await actions.reloadSelect('列顺序', rule.columnOrder === 'ltr' ? 'rtl' : 'ltr');
  await actions.reloadSelect('行顺序', rule.rowOrder === 'ttb' ? 'btt' : 'ttb');
  await ui.clickText('预览编号并保存');
  await actions.preview();
  const preview = await ui.js("document.querySelector('#modal-layer .modal-panel').textContent");
  assert.match(preview, /架[AB]面\d+列[SE]/);
  assert.match(preview, /架A面1列S.*架A面\d+列E.*架B面1列S.*架B面\d+列E/);
  await actions.confirm(before.revision + 1);
}

async function checkRegionOrderMenu(ui, actions) {
  const before = await actions.ledger();
  const [first, last] = before.snapshot.regions;
  assert.equal(before.snapshot.regions.length, 2);
  await ui.click('[data-tab="regions"]');
  for (const [region, disabled] of [[first, 'region.moveUp'], [last, 'region.moveDown']]) {
    await actions.evaluate((app, id) => app.selectRegion(id), region.id);
    await verifyRegionEntries(ui, false);
    await ui.click('[data-command="region.orderMenu"]');
    const entries = await ui.js("[...document.querySelectorAll('#menu-layer [aria-disabled=true]')].map(item => item.dataset.commandItem)");
    assert.deepEqual(entries, [disabled]);
    const enabled = disabled === 'region.moveUp' ? 'region.moveDown' : 'region.moveUp';
    await ui.click('[data-command-item="' + enabled + '"]');
    await actions.preview();
    await actions.cancel();
  }
  await ui.click('[data-command="region.layout"]');
  await ui.wait("Boolean(document.querySelector('[data-editor=layout]'))", '区域排布入口');
  await ui.click('[data-editor=layout] [aria-label=关闭]');
  await ui.click('[data-command="region.remove"]');
  await actions.preview();
  await actions.cancel();
  assert.deepEqual(await actions.ledger(), before);
}

async function verifyCornerEditorNames(ui, detail) {
  await ui.click('[data-display-code=S005] [data-row-menu]');
  await ui.click('[data-command-item="shelf.editCorners"]');
  const names = await ui.js("[...document.querySelectorAll('[data-editor=corners] input[data-corner]')].map(field => field.getAttribute('aria-label'))");
  assert.equal(names.length, 8);
  detail.details.forEach(({ name }, index) => {
    assert.ok(names[2 * index].includes(name));
    assert.ok(names[2 * index + 1].includes(name));
  });
  await ui.click('[data-editor=corners] [aria-label=关闭]');
  await ui.wait(isDetailVisible, '关闭正式点名编辑器');
}

async function inspectS005(actions) {
  return actions.evaluate(async app => {
    const { parse, view, version, snapshot, shelfLabels } = app.context();
    const shelf = snapshot.shelves.find(entry => entry.displayCode === 'S005');
    const label = shelfLabels.byShelf.get(shelf.id);
    const canvas = document.querySelector('#map-canvas');
    const context = canvas.getContext('2d');
    const original = context.fillText;
    const drawn = [];
    context.fillText = function record(text, x, y, ...rest) {
      drawn.push({ text, pixel: [x, y] });
      return original.call(this, text, x, y, ...rest);
    };
    try {
      app.repaint();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    } finally {
      delete context.fillText;
    }
    const { createViewTransform } = await import('mapmarker://app/shared/map/index.js');
    const transform = createViewTransform(parse, view);
    const detail = document.querySelector('[data-shelf-details]');
    const visible = Boolean(detail?.getClientRects().length);
    const details = Array.from(detail?.querySelectorAll('[data-corner-index]') ?? [], row => ({
      index: Number(row.dataset.cornerIndex), face: row.dataset.cornerFace,
      name: row.querySelector('[data-corner-name]').textContent,
      xy: ['x', 'y'].map(axis => row.querySelector('[data-corner-coordinate=' + axis + ']').textContent),
    }));
    return {
      drawn, label, details, visible, detailText: detail?.innerText ?? '', parse,
      screenCorners: shelf.cornersGrid.map(transform.gridToScreen), offset: version.calibration.offsetM,
    };
  });
}

function verifyCornerLayers({ drawn, label, details, visible, detailText, parse, screenCorners, offset }, rows) {
  assert.equal(visible, true);
  assert.match(detailText, /节点 CSV 坐标（m）/);
  assert.doesNotMatch(detailText, /栅格|原图世界|px/);
  for (const key of ['长度', '进深', '长轴角', 'A / B 面列数']) assert.ok(detailText.includes(key));
  assert.equal(details.length, 4);
  const corners = label.corners.map(({ cornerIndex, displayName, face, gridXY }) => {
    const rawWorld = gridToWorld(gridXY, parse);
    const detail = details[cornerIndex];
    assert.equal(detail.index, cornerIndex);
    const displayed = displayName;
    assert.equal(detail.name, displayed);
    assert.equal(detail.face, face);
    const position = screenCorners[cornerIndex];
    assert.ok(drawn.some(entry => entry.text === displayed &&
      Math.hypot(entry.pixel[0] - position[0], entry.pixel[1] - position[1]) < 36), displayName);
    const csvRows = rows.filter(row => row[1] === displayName);
    assert.equal(csvRows.length, 1, displayName);
    const csv = csvRows[0];
    assert.deepEqual(csv.slice(4, 6), rawWorld.map((value, axis) => formatExportCoord(value, [offset.x, offset.y][axis])));
    assert.deepEqual(detail.xy, csv.slice(4, 6));
    return { corner: 'P' + (cornerIndex + 1), face, displayName, gridXY, rawWorld, csvXY: csv.slice(4, 6).map(Number) };
  });
  assert.ok(drawn.some(entry => entry.text === label.rackCode));
  for (const [face, edge] of [['A', label.aEdge], ['B', (label.aEdge + 2) % 4]]) {
    const midpoint = screenCorners[edge].map((value, axis) => (value + screenCorners[(edge + 1) % 4][axis]) / 2);
    assert.ok(drawn.some(entry => entry.text === face &&
      Math.hypot(entry.pixel[0] - midpoint[0], entry.pixel[1] - midpoint[1]) < 1), face);
  }
  return { rackCode: label.rackCode, aEdge: label.aEdge, aColumns: label.aColumns, bColumns: label.bColumns, corners };
}

async function setCalibration(ui, actions, offset) {
  await ui.wait(isDetailVisible, '工具前显示四角详情');
  await ui.click('[data-panel="tools"]');
  await ui.clickText('导出坐标校准');
  await ui.wait("Boolean(document.querySelector('.tool-page [aria-label=\"人工确认\"]'))", '现行坐标校准');
  assert.equal(await ui.js(isDetailVisible), false);
  const origin = await actions.evaluate(app => app.context().parse.originM);
  await ui.fill('[aria-label="X 偏移（m）"]', String(offset.x));
  await ui.fill('[aria-label="Y 偏移（m）"]', String(offset.y));
  await ui.clickText('核对控制点');
  const observed = await ui.js(`['原坐标', '导出坐标'].map(label =>
    document.querySelector('[data-coordinate="' + label + '"]').textContent)`);
  assert.deepEqual(observed, [
    '(' + origin.map(value => formatExportCoord(value)).join(', ') + ') m',
    '(' + origin.map((value, axis) => formatExportCoord(value, [offset.x, offset.y][axis])).join(', ') + ') m',
  ]);
  if (!await ui.js('document.querySelector(\'.tool-page [aria-label="人工确认"]\').checked')) {
    await ui.click('.tool-page [aria-label="人工确认"]');
  }
  await ui.clickText('保存校准');
  await ui.wait("!document.querySelector('.tool-page')", '保存校准');
  const calibration = await actions.evaluate(app => app.context().version.calibration);
  assert.equal(calibration.review.result, 'pass');
  assert.deepEqual(calibration.offsetM, offset);
  await ui.wait(isDetailVisible, '关闭工具后恢复四角详情');
  return calibration;
}

async function verifyRegionEntries(ui, readOnly) {
  const entries = await ui.js("Object.fromEntries([...document.querySelectorAll('#inspector-content button[data-command]')]" +
    ".map(button => [button.dataset.command, button.disabled]))");
  for (const id of ['region.settings', 'region.boundary', 'region.layout', 'region.orderMenu', 'region.remove']) {
    assert.equal(entries[id], readOnly, id);
  }
  assert.equal(entries['region.json'], false);
  assert.equal(entries['region.png'], false);
}

async function validateCalibrationAndSave(ui, actions) {
  const initial = await actions.ledger();
  const before = await inspectS005(actions);
  const adjusted = { x: before.offset.x + .125, y: before.offset.y - .25 };
  await setCalibration(ui, actions, adjusted);
  const changed = await inspectS005(actions);
  assert.deepEqual(changed.offset, adjusted);
  for (const [index, point] of changed.label.corners.entries()) {
    const raw = gridToWorld(point.gridXY, changed.parse);
    assert.deepEqual(changed.details[index].xy, raw.map((value, axis) => formatExportCoord(value, [adjusted.x, adjusted.y][axis])));
    assert.notDeepEqual(changed.details[index].xy, before.details[index].xy);
  }
  await actions.undo(initial.revision + 2);
  const restored = await inspectS005(actions);
  assert.deepEqual(restored.details, before.details);
  const calibration = await actions.evaluate(app => app.context().version.calibration);
  assert.deepEqual(calibration.offsetM, before.offset);
  const regionId = await actions.evaluate(app => app.context().snapshot.shelves.find(shelf => shelf.displayCode === 'S005').regionId);
  await ui.click('[data-tab="regions"]');
  await actions.evaluate((app, id) => app.selectRegion(id), regionId);
  const version = () => actions.evaluate(app => {
    const { versionId, revision } = app.context();
    return { versionId, revision };
  });
  const draft = await version();
  await verifyRegionEntries(ui, false);
  assert.ok(await ui.js("!document.querySelector('#publish, #version')"));
  await ui.click('#save-draft');
  await ui.wait("document.querySelector('#save-state').textContent.includes('已保存')", '当前地图已保存');
  assert.deepEqual(await version(), draft);
  return calibration;
}

async function verifyProjectPreferences(ui, actions) {
  const switches = () => ui.js(`${JSON.stringify([numbers, coordinates])}
    .map(selector => document.querySelector(selector).getAttribute('aria-pressed'))`);
  assert.deepEqual(await switches(), ['true', 'false']);
  await ui.click(numbers);
  assert.deepEqual(await switches(), ['false', 'false']);
  assert.equal(await ui.js(isDetailVisible), false);
  await ui.click(coordinates);
  assert.deepEqual(await switches(), ['false', 'true']);
  assert.equal(await ui.js(isDetailVisible), true);
  const before = await actions.ledger();
  await ui.click('#back-to-hub');
  await ui.wait("document.querySelector('#app').classList.contains('is-hub')", '关闭验收项目');
  await ui.click('#open-project');
  await ui.wait("document.querySelector('#save-state').textContent.includes('已保存')", '重开已保存项目');
  assert.deepEqual(await switches(), ['false', 'true']);
  assert.deepEqual(await actions.ledger(), before);
  await focusS005(ui, actions);
  const observed = await inspectS005(actions);
  assert.equal(observed.details.length, 4);
  assert.equal(observed.visible, true);
  assert.ok(!observed.drawn.some(entry => observed.details.some(detail => detail.name === entry.text)));
  assert.ok(!observed.drawn.some(entry => /px$/.test(entry.text)));
  return { numbers: false, coordinates: true, revision: before.revision };
}

async function verifyReadOnlyProject(ui, actions) {
  await ui.click('#back-to-hub');
  await ui.wait("document.querySelector('#app').classList.contains('is-hub')", '关闭项目再只读打开');
  await actions.evaluate(async app => {
    const picked = await app.request('files.pick', { purpose: 'project-open' });
    if (!picked.ok || !picked.value) throw new Error('未选中验收项目');
    const opened = await app.request('project.open', { token: picked.value.token, readOnly: true });
    if (!opened.ok) throw new Error(opened.message);
    await app.useProject(opened.value);
  });
  assert.equal(await actions.evaluate(app => app.context().readOnly), true);
  const regionId = await actions.evaluate(app => app.context().snapshot.regions[0].id);
  await ui.click('[data-tab="regions"]');
  await actions.evaluate((app, id) => app.selectRegion(id), regionId);
  await verifyRegionEntries(ui, true);
}

function checkSqlite(projectPath) {
  const db = openProjectDb(projectPath, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check);
    const foreignKeys = db.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(integrity, ['ok']);
    assert.deepEqual(foreignKeys, []);
    return { integrity, foreignKeys };
  } finally { db.close(); }
}

async function openShelfMenu(ui, code, id) {
  await ui.click(`[data-display-code="${code}"] [data-row-menu]`);
  await ui.click(`[data-command-item="${id}"]`);
}

async function seedSectionShelf(actions) {
  return actions.evaluate(async app => {
    const apply = async command => {
      const reply = await app.request('draft.apply', { ...app.draftBase(), ...command, mutationId: crypto.randomUUID() });
      if (!reply.ok) throw new Error(reply.message);
      await app.refreshVersion();
      return reply.value.changed;
    };
    const cornersGrid = [[40, 34], [125, 34], [125, 26], [40, 26]];
    const { shelves: [shelf] } = await apply({ kind: 'shelf.create', cornersGrid });
    await apply({ kind: 'region.create', shelfIds: [shelf.id] });
    return shelf;
  });
}

async function checkSectionPanels(ui, actions, shelf) {
  const before = await actions.ledger();
  const code = shelf.displayCode;
  await ui.click('[data-tab="shelves"]');
  await ui.click(`[data-display-code="${code}"]`);
  await openShelfMenu(ui, code, 'shelf.removeSection');
  assert.equal(await ui.js("document.querySelector('[aria-label=是否保留节序号]').checked"), true);
  await ui.click('[data-section-column="2"]');
  assert.match(await ui.js("document.querySelector('[data-section-summary]').textContent"), /1列 与 3–5列/);
  await ui.clickText('移除选中节');
  await actions.revision(before.revision + 1);
  const divided = (await actions.ledger()).snapshot.shelves.filter(item => item.rackNumber === 1);
  assert.deepEqual(divided.map(item => [item.faceConfig.startColumn, item.faceConfig.a]), [[1, 1], [3, 3]]);
  await openShelfMenu(ui, code, 'shelf.padSection');
  assert.equal(await ui.js("document.querySelector('[aria-label=是否合并书架]').checked"), true);
  await ui.click('[data-section-side="after"]');
  assert.match(await ui.js("document.querySelector('[data-section-summary]').textContent"), /合并为一架.*1–5列/);
  await ui.clickText('补齐一节');
  await actions.revision(before.revision + 2);
  const merged = await actions.ledger();
  assert.equal(merged.snapshot.shelves.find(item => item.id === divided[1].id).lifecycle, 'merged');
  assert.equal(merged.snapshot.shelves.find(item => item.id === shelf.id).faceConfig.a, 5);
}

async function checkShelfTransforms(ui, actions, original) {
  const before = await actions.ledger();
  await openShelfMenu(ui, original.displayCode, 'shelf.translate');
  await actions.reloadSelect('平移单位', 'mm');
  const anchor = await ui.js("document.querySelector('[data-editor=translate] [aria-label=X]').valueAsNumber");
  await ui.fill('[data-editor=translate] [aria-label="ΔX"]', '50');
  assert.equal(await ui.js("document.querySelector('[data-editor=translate] [aria-label=X]').valueAsNumber"), anchor + 50);
  await ui.clickText('撤销移动');
  assert.equal(await ui.js("document.querySelector('[data-editor=translate] [aria-label=X]').valueAsNumber"), anchor);
  await ui.fill('[data-editor=translate] [aria-label="ΔX"]', '50');
  await ui.clickText('确认');
  await actions.revision(before.revision + 1);
  const translated = (await actions.ledger()).snapshot.shelves.find(shelf => shelf.id === original.id);
  assert.equal(translated.cornersGrid[0][0], original.cornersGrid[0][0] + 1);
  await openShelfMenu(ui, original.displayCode, 'shelf.rotate');
  assert.equal(await ui.js("document.querySelector('[aria-label=旋转中心]').options.length"), 4);
  await actions.reloadSelect('旋转中心', '3');
  await ui.fill('[aria-label="旋转角度（°）"]', '10');
  await ui.clickText('确认');
  await actions.revision(before.revision + 2);
  const rotated = (await actions.ledger()).snapshot.shelves.find(shelf => shelf.id === original.id);
  assert.deepEqual(rotated.cornersGrid[3], translated.cornersGrid[3]);
  const distance = ([x, y], [u, v]) => Math.hypot(x - u, y - v);
  for (const index of [0, 1]) {
    assert.ok(Math.abs(distance(rotated.cornersGrid[index], rotated.cornersGrid[index + 1]) -
      distance(translated.cornersGrid[index], translated.cornersGrid[index + 1])) < 1e-8);
  }
  await actions.undo(before.revision + 3);
  await actions.undo(before.revision + 4);
}

async function checkShelfNumbering(ui, actions, original) {
  const before = await actions.ledger();
  await openShelfMenu(ui, original.displayCode, 'shelf.duplicate');
  await actions.revision(before.revision + 1);
  const current = await actions.ledger();
  const copy = current.snapshot.shelves.find(shelf => !before.snapshot.shelves.some(item => item.id === shelf.id));
  assert.equal(copy.regionId, current.snapshot.shelves.find(shelf => shelf.id === original.id).regionId);
  await openShelfMenu(ui, copy.displayCode, 'shelf.editBusiness');
  const vertexList = '[data-vertex-preview]';
  assert.equal(await ui.js(`document.querySelectorAll('${vertexList} li').length`), 4);
  await ui.fill('[aria-label=架号]', '1');
  await ui.wait("!document.querySelector('[data-vertex-conflict]').hidden", '同架重复点名实时显示冲突');
  await ui.clickText('保存属性');
  assert.equal((await actions.ledger()).revision, current.revision);
  await ui.fill('[aria-label=起始列号]', '7');
  assert.match(await ui.js(`document.querySelector('${vertexList}').textContent`), /1架A面7列S/);
  assert.equal(await ui.js("document.querySelector('[data-vertex-conflict]').hidden"), true);
  await ui.clickText('保存属性');
  await actions.revision(current.revision + 1);
  await ui.click(`[data-display-code="${original.displayCode}"]`);
  await ui.js(`document.querySelector('[data-display-code="${copy.displayCode}"]')
    .dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true }))`);
  await openShelfMenu(ui, original.displayCode, 'shelf.batchColumns');
  await ui.fill('[data-editor=batch] [aria-label=列数]', '4');
  await ui.clickText('应用批量设置');
  await actions.preview();
  await actions.confirm(current.revision + 2);
  const renamed = (await actions.ledger()).snapshot.shelves.filter(shelf => [original.id, copy.id].includes(shelf.id));
  assert.deepEqual(renamed.map(shelf => [shelf.faceConfig.startColumn, shelf.faceConfig.a]), [[1, 4], [7, 4]]);
  await checkGroupTransformGestures(ui, actions, renamed);
}

async function checkGroupTransformGestures(ui, actions, shelves) {
  const before = await actions.ledger();
  const [first] = shelves;
  const x = (first.cornersGrid[0][0] + first.cornersGrid[2][0]) / 2;
  const y = (first.cornersGrid[0][1] + first.cornersGrid[2][1]) / 2;
  await openShelfMenu(ui, first.displayCode, 'shelf.translate');
  assert.match(await ui.js("document.querySelector('[data-editor=translate] h2').textContent"), /2 架/);
  await ui.mouse('mouseDown', [x, y]);
  await ui.mouse('mouseMove', [x + 7, y + 2]);
  await ui.mouse('mouseUp', [x + 7, y + 2]);
  const delta = () => ui.js("document.querySelector('[aria-label=ΔX]').valueAsNumber");
  assert.notEqual(await delta(), 0);
  await ui.clickText('撤销移动');
  assert.equal(await delta(), 0);
  await ui.click('[data-editor=translate] [aria-label=关闭]');
  await openShelfMenu(ui, first.displayCode, 'shelf.rotate');
  assert.equal(await ui.js("[...document.querySelector('[aria-label=旋转中心]').options].filter(option => option.text.includes('外包区域顶点')).length"), 4);
  await actions.reloadSelect('旋转中心', '3');
  await ui.mouse('mouseDown', [x, y - 15]);
  await ui.mouse('mouseMove', [x, y]);
  await ui.mouse('mouseUp', [x, y]);
  const angle = () => ui.js("document.querySelector('[aria-label=\"旋转角度（°）\"]').valueAsNumber");
  assert.ok(Math.abs(await angle()) > 5);
  await ui.clickText('撤销旋转');
  assert.equal(await angle(), 0);
  await ui.click('[data-editor=rotate] [aria-label=关闭]');
  assert.deepEqual(await actions.ledger(), before);
}

export async function checkDesktopFunctions(ui) {
  const actions = browserActions(ui);
  const selection = await checkSelectionRegion(ui, actions);
  await ui.click('#canvas-footer [data-command="map.fit"]');
  const rectangle = [
    await drawEmptyRectangle(ui, actions, [86, 70], [111, 49]),
    await drawEmptyRectangle(ui, actions, [96, 75], [121, 57]),
  ];
  const boundary = await checkBoundaryMembership(ui, actions);
  const sectionShelf = await seedSectionShelf(actions);
  await checkSectionPanels(ui, actions, sectionShelf);
  await checkShelfTransforms(ui, actions, sectionShelf);
  await checkShelfNumbering(ui, actions, sectionShelf);
  await ui.click('[data-map-id]:first-of-type');
  await ui.wait("document.querySelector('#map-name').textContent === '二楼'", '切回新导入的诸暨原图');
  const regroup = await checkRegroup(ui, actions);
  await checkRegionOrderMenu(ui, actions);
  await checkDetailSelection(ui, actions);
  await setFaceColumns(ui, actions);
  await setCalibration(ui, actions, { x: 1.134, y: -2.671 });
  const initialRows = await exportCsv(ui, ui.csvPaths[0]);
  const forward = verifyCornerLayers(await inspectS005(actions), initialRows);
  assert.deepEqual([forward.aColumns, forward.bColumns], [4, 5]);
  await reverseDirections(ui, actions);
  await focusS005(ui, actions);
  const reversedRows = await exportCsv(ui, ui.csvPaths[1]);
  const reverse = verifyCornerLayers(await inspectS005(actions), reversedRows);
  assert.equal(reverse.aEdge, (forward.aEdge + 2) % 4);
  assert.deepEqual([reverse.aColumns, reverse.bColumns], [5, 4]);
  for (const [index, corner] of reverse.corners.entries()) {
    assert.deepEqual(corner.gridXY, forward.corners[index].gridXY);
    assert.notEqual(corner.face, forward.corners[index].face);
  }
  const originalView = await actions.evaluate(app => {
    const { flipX, rotation } = app.context().view;
    return { flipX, rotation };
  });
  await focusS005(ui, actions, { flipX: !originalView.flipX, rotation: 90 });
  const transformed = await inspectS005(actions);
  assert.deepEqual(verifyCornerLayers(transformed, reversedRows), reverse);
  await verifyCornerEditorNames(ui, transformed);
  await focusS005(ui, actions, originalView);
  await ui.capture('桌面功能-反转后四角');
  const calibration = await validateCalibrationAndSave(ui, actions);
  await focusS005(ui, actions);
  const savedRows = await exportCsv(ui, ui.csvPaths[2]);
  const saved = verifyCornerLayers(await inspectS005(actions), savedRows);
  assert.deepEqual(saved, reverse);
  await ui.capture('桌面功能-保存后四角');
  await ui.click(coordinates);
  const preferences = await verifyProjectPreferences(ui, actions);
  await verifyReadOnlyProject(ui, actions);
  await ui.click('#back-to-hub');
  await ui.wait("document.querySelector('#app').classList.contains('is-hub')", '校验 SQLite 前关闭项目');
  const sqlite = checkSqlite(ui.projectPath);
  await writeFile(join(ui.folder, 'capture.json'), JSON.stringify({
    selection, rectangle, boundary, regroup, s005: { forward, reverse, saved }, calibration, preferences, sqlite,
  }, null, 2) + '\n');
  console.log('AT01–AT08 Electron PASS：四角与当前地图 CSV，手绘交叠，区域入口权限，保存、只读重开和 SQLite 校验。');
}

async function correctionFixture(folder) {
  const { createProjectService } = await import('../../../src/worker/project/index.js');
  const projectPath = join(folder, '坐标校准验收.mapproject');
  const mapPath = join(folder, '临时底图.stcm');
  const fields = { dimension_width: 300, dimension_height: 280, origin_x: 0, origin_y: 0,
    resolution_x: .05, resolution_y: .05 };
  const encoded = Object.entries(fields).map(([key, value]) => {
    const field = Buffer.alloc(4 + key.length + String(value).length);
    field.writeUInt16LE(key.length, 0);
    field.write(key, 2);
    field.writeUInt16LE(String(value).length, 2 + key.length);
    field.write(String(value), 4 + key.length);
    return field;
  });
  await writeFile(mapPath, Buffer.concat([Buffer.from('STCM'), ...encoded,
    Buffer.from('vnd.slamtec.map-layer/vnd.grid-map+binary\0explore'), Buffer.alloc(300 * 280)]));
  let receive;
  const ready = new Promise(resolve => { receive = resolve; });
  const service = createProjectService({ emit: event => { if (event.event === 'job.result') receive(event); } });
  const value = result => {
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.value;
  };
  const send = (method, params) => service.dispatch(method, params).then(value);
  try {
    const { sessionId } = await send('project.create', { path: projectPath, name: '坐标校准验收' });
    await send('map.prepareImport', { sessionId, path: mapPath, name: '二楼' });
    const { previewId } = value(await ready);
    const { mapId, version } = await send('map.commitImport', { sessionId, previewId, mutationId: randomUUID() });
    const scope = { sessionId, mapId, versionId: version.versionId };
    const ids = [];
    for (const [index, y] of [68, 101, 136, 169, 205].entries()) {
      const cornersGrid = [[95, y + 12], [155, y + (index === 0 ? 15 : 12)], [155, y], [95, y]];
      const reply = await send('draft.apply', { ...scope, mutationId: randomUUID(), expectedRevision: index,
        kind: 'shelf.create', cornersGrid });
      ids.push(reply.changed.shelves[0].id);
    }
    await send('draft.apply', { ...scope, mutationId: randomUUID(), expectedRevision: 5,
      kind: 'region.create', shelfIds: ids, prefix: '校准' });
    for (const [index, shelfIds] of [ids.slice(0, 2), ids.slice(2)].entries()) {
      await send('draft.apply', { ...scope, mutationId: randomUUID(), expectedRevision: 6 + index,
        kind: 'shelf.batchSet', shelfIds, columns: 5 + index });
    }
    return { projectPath, ids };
  } finally { await service.close(); }
}

function correctionDriver(window) {
  const js = (fn, ...args) => window.webContents.executeJavaScript(
    '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
  const withApp = (fn, ...args) => window.webContents.executeJavaScript(
    "(async () => (" + fn.toString() + ")((await import('" + modulePath + "')).workbench,..."
    + JSON.stringify(args) + "))()");
  const wait = async (description, fn, ...args) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const result = await js(fn, ...args);
      if (result) return result;
      await delay(35);
    }
    throw Error(description + '\n' + await js(() => document.body.innerText.slice(-1300)));
  };
  const click = selector => js(selector => document.querySelector(selector).click(), selector);
  const clickText = label => js(label => {
    const button = [...document.querySelectorAll('button')].find(button =>
      button.textContent === label && !button.disabled && button.getClientRects().length);
    assertPresent(button, label);
    button.click();
    function assertPresent(value, message) { if (!value) throw Error(message); }
  }, label);
  const mouse = (type, x, y, extra = {}) => window.webContents.sendInputEvent({ type, x, y, ...extra });
  const center = selector => js(selector => {
    const bounds = document.querySelector(selector).getBoundingClientRect();
    return [Math.round(bounds.left + bounds.width / 2), Math.round(bounds.top + bounds.height / 2)];
  }, selector);
  return { js, withApp, wait, click, clickText, mouse, center };
}

async function checkWorkbenchPlatform(ui) {
  const result = await ui.js(() => {
    const titlebar = document.querySelector('#titlebar');
    const { width, height } = titlebar.getBoundingClientRect();
    const { paddingLeft, paddingRight } = getComputedStyle(titlebar);
    return { exposed: window.mapMarker.platform, root: document.documentElement.dataset.platform,
      shortcut: document.querySelector('#palette-trigger kbd').textContent, width, height, paddingLeft, paddingRight };
  });
  assert.equal(result.exposed, process.platform);
  assert.equal(result.root, process.platform);
  assert.equal(result.shortcut, process.platform === 'darwin' ? '⌘ K' : 'Ctrl+K');
  if (process.platform === 'darwin') {
    assert.deepEqual([result.width, result.height, result.paddingLeft, result.paddingRight], [1440, 40, '120px', '150px']);
  } else if (process.platform === 'win32') {
    assert.equal(result.paddingLeft, '16px');
    assert.ok(Number.parseFloat(result.paddingRight) >= 156);
  }
  return result;
}

async function checkVersionAndManual(ui, BrowserWindow, folder, opened, copied) {
  assert.equal(await ui.js(() => document.querySelector('#copyright-notice').textContent), '远望谷（宁波）文化科技有限公司');
  await ui.click('#app-version');
  await ui.wait('关于与版本记录', () => document.querySelectorAll('.version-history li').length === 12);
  const versions = await ui.js(() => [...document.querySelectorAll('.version-history strong')].map(row => row.textContent));
  assert.deepEqual(versions, Array.from({ length: 12 }, (_, index) => '1.0.' + (11 - index)));
  await ui.clickText('复制地址');
  await ui.wait('复制项目地址', () => document.querySelector('.version-repo [role=status]').textContent.includes('已复制'));
  assert.equal(copied.at(-1), 'https://github.com/yxwu97/map-marker-tool');
  await ui.clickText('关闭');
  await ui.click('#open-manual');
  const target = join(folder, 'profile', 'docs', 'user-manual.html');
  for (let attempt = 0; attempt < 100 && !opened.length; attempt++) await delay(20);
  assert.deepEqual(opened, [target]);
  assert.deepEqual(await readFile(target), await readFile(new URL('../../../docs/user-manual.html', import.meta.url)));
  const snapshot = await checkManualSearch(BrowserWindow, target);
  const failure = await ui.js(() => window.mapMarker.app.openUserManual());
  assert.deepEqual(opened, [target, target]);
  assert.equal(failure.code, 'IO_ERROR');
  assert.match(failure.message, /默认浏览器/);
  return { versions, search: snapshot, openFailure: failure.code };
}

async function checkManualSearch(BrowserWindow, target) {
  const manual = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await manual.loadFile(target);
    const snapshot = await manual.webContents.executeJavaScript(`(() => {
      const input = document.querySelector('#manual-search');
      if (!input) return null;
      const count = document.querySelectorAll('#faq article').length;
      const searches = ['保存目录', '业务编号', '单面书架', '另存为', '比例尺寸',
        'Windows', 'SmartScreen', 'U盘', '占用', '换机'].map(term => {
        input.value = term;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return { term, marked: document.querySelectorAll('mark').length,
          hidden: document.querySelectorAll('[data-search][hidden]').length };
      });
      return { count, searches, version: document.querySelector('.hero p')?.textContent };
    })()`);
    assert.ok(snapshot.count >= 16);
    assert.match(snapshot.version, /适用版本 1\.0\.11/);
    for (const { term, marked, hidden } of snapshot.searches) assert.ok(marked > 0 && hidden > 0, term);
    return snapshot;
  } finally { manual.destroy(); }
}

async function checkScaleRelation(ui) {
  const modal = '[role="dialog"][aria-label="比例尺寸与坐标关系"]';
  for (const trigger of ['#coordinate-status', '#scale-bar']) {
    await ui.click(trigger);
    const body = await ui.wait('比例尺寸与坐标关系', selector => document.querySelector(selector)?.innerText, modal);
    for (const value of ['0.05 m / 50 mm', '20 格/m', '300 格 · 15 m / 15000 mm', '280 格 · 14 m / 14000 mm',
      '世界坐标 = 原点 + 栅格坐标 × 单栅格尺寸', '导出坐标 = 世界坐标 + 导出偏移', '屏幕 1 px', '当前视图缩放', '比例尺']) {
      assert.ok(body.includes(value), body);
    }
    await ui.clickText('关闭');
  }
}

function setField(ui, selector, value, event = 'input') {
  return ui.js((selector, value, event) => {
    const input = document.querySelector(selector);
    input.value = value;
    input.dispatchEvent(new Event(event, { bubbles: true }));
  }, selector, value, event);
}

async function checkBusinessSearch(ui, shelfId) {
  const search = '[aria-label="按架号、系统号或业务编号筛选"]';
  for (const query of ['010101002', '010101002003']) {
    await setField(ui, search, query);
    assert.deepEqual(await ui.js(() => [...document.querySelectorAll('.shelf-row')].map(row => row.dataset.shelfId)), [shelfId]);
    await ui.js(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true })));
    const palette = '[aria-label="搜索命令或对象"]';
    await ui.wait('⌘K 打开命令面板', selector => Boolean(document.querySelector(selector)), palette);
    await setField(ui, palette, query);
    const locate = '[data-command-item="shelf.locate"]';
    assert.deepEqual(await ui.js(selector => [...document.querySelectorAll(selector)].map(item => item.dataset.objectId), locate), [shelfId]);
    await ui.click(locate);
    await ui.wait('业务编号定位到第一架', id => document.querySelector('.shelf-row.selected')?.dataset.shelfId === id, shelfId);
  }
  await setField(ui, search, '');
}

async function checkRegionalBusinessNumbering(ui) {
  const order = await ui.withApp(workbench => [...workbench.context().shelfLabels.byRegion.values()][0].shelfIds);
  const [first, second, third] = order;
  await ui.withApp((workbench, shelfId) => workbench.run('shelf.editBusiness', { shelfId }), second);
  await setField(ui, '[aria-label="书架面型"]', 'singleA', 'change');
  await ui.clickText('保存属性');
  await ui.wait('保存单面书架', () => !document.querySelector('[data-editor="business"]'));
  await ui.click('[data-tab="regions"]');
  await ui.click('.region-card');
  await ui.click('[data-command="region.businessCode"]');
  const code = '[aria-label="区域业务编号"]';
  await setField(ui, code, '1234');
  await ui.clickText('预览并保存');
  assert.match(await ui.js(() => document.querySelector('[data-business-code-error]').textContent), /6 位/);
  assert.equal(await ui.js(() => Boolean(document.querySelector('#modal-layer .modal-panel'))), false);
  await setField(ui, code, '010101');
  await ui.clickText('预览并保存');
  await ui.wait('显示业务编号变更预览', () => document.querySelector('#modal-layer .modal-panel')?.innerText.includes('010101004'));
  await ui.clickText('确认并保存');
  await ui.wait('区域业务编号已写入', () => document.querySelector('.region-card')?.innerText.includes('010101'));
  await ui.click('[data-tab="shelves"]');
  const numbers = await ui.js(ids => ids.map(id => document.querySelector(`.shelf-row[data-shelf-id="${id}"]`).children[2].textContent),
    [first, second, third]);
  assert.deepEqual(numbers, ['010101001', '010101003', '010101004']);
  await checkBusinessSearch(ui, first);
  return numbers;
}

async function verifyCompanyLink(ui, external, count) {
  assert.equal(await ui.js(() => document.querySelector('#copyright-notice').textContent), '远望谷（宁波）文化科技有限公司');
  await ui.click('#copyright-notice');
  for (let attempt = 0; attempt < 100 && external.length < count; attempt++) await delay(20);
  assert.deepEqual(external, Array(count).fill('https://www.invengo.com/'));
}

async function checkIconToolbar(ui) {
  const buttons = await ui.js(() => [...document.querySelectorAll('#canvas-tools .tool-icon-btn')].map(button => ({
    title: button.getAttribute('aria-label'),
    hasIcon: Boolean(button.querySelector('svg')),
    width: button.getBoundingClientRect().width,
  })));
  assert.equal(buttons.length, 13);
  assert.ok(buttons.every(button => button.title && button.hasIcon && button.width === 34));
  const tool = '#canvas-tools [data-command="shelf.editCorners"]';
  assert.ok(await ui.js(selector => document.querySelector(selector).disabled, tool));
  ui.mouse('mouseMove', ...await ui.center(tool));
  await ui.wait('禁用工具提示', () => {
    const tooltip = document.querySelector('#toolbar-tooltip');
    return !tooltip.hidden && tooltip.textContent.includes('编辑四角') && tooltip.textContent.includes('请选择');
  });
  return buttons;
}

async function checkColumnDistribution(ui, ids) {
  for (const [selected, expected] of [[ids.slice(0, 1), '5'], [ids.slice(2), '6'], [ids, '']]) {
    await ui.withApp((workbench, selected) => {
      workbench.selectShelves(selected);
      return workbench.run('shelf.batchColumns');
    }, selected);
    await ui.wait('列数面板', () => Boolean(document.querySelector('[data-editor="batch"] input[aria-label="列数"]')));
    assert.equal(await ui.js(() => document.querySelector('[data-editor="batch"] input[aria-label="列数"]').value), expected);
    if (!expected) assert.match(await ui.js(() => document.querySelector('[data-column-distribution]').textContent),
      /2 个书架 5 列，3 个书架 6 列/);
    await ui.click('[data-editor="batch"] [aria-label="关闭"]');
  }
  await ui.withApp((workbench, ids) => {
    workbench.selectShelves(ids);
    return workbench.run('shelf.batchColumns');
  }, ids);
  await ui.js(() => {
    const field = document.querySelector('[data-editor="batch"] input[aria-label="列数"]');
    field.value = '7';
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await ui.clickText('应用批量设置');
  await ui.wait('核对变更前后点名', () => Boolean(document.querySelector('[aria-label="核对变更"]')));
  await ui.clickText('确认并保存');
  await ui.wait('统一列数保存完成', () => !document.querySelector('[data-editor="batch"]'));
  const labels = await ui.withApp((workbench, ids) => ids.map(id => workbench.context().shelfLabels.byShelf.get(id)), ids);
  assert.ok(labels.every(label => label.aColumns === 7 && label.bColumns === 7 && label.corners.length === 4));
}

async function checkCornerCollapse(ui, id) {
  await ui.withApp((workbench, shelfId) => workbench.selectShelves([shelfId], shelfId), id);
  await ui.click('[data-command="shelf.editCorners"]');
  await ui.click('[data-corner-collapse]');
  await ui.wait('点位收起', () => document.querySelector('[data-corner-collapse]').getAttribute('aria-expanded') === 'false');
  await ui.click('[data-editor="corners"] [aria-label="关闭"]');
  await ui.click('[data-command="shelf.editCorners"]');
  assert.equal(await ui.js(() => document.querySelector('[data-corner-collapse]').getAttribute('aria-expanded')), 'false');
  await ui.click('[data-editor="corners"] [aria-label="关闭"]');
  const settings = await ui.withApp(workbench => workbench.request('preferences.getSettings'));
  assert.equal(settings.value.cornerPointsCollapsed, true);
}

async function checkLiveCalibration(ui, ids) {
  const open = () => ui.withApp((workbench, id) => {
    workbench.selectShelves([id], id);
    return workbench.run('shelf.calibrate');
  }, ids[0]);
  const ledger = () => ui.withApp(workbench => {
    const { revision, snapshot, operationCursor } = workbench.context();
    return { revision, cursor: operationCursor, shelves: snapshot.shelves };
  });
  const state = await ledger();
  await open();
  const panel = '.shelf-calibration-panel';
  assert.equal(await ui.js(() => document.querySelector('[data-calibration-undo]').disabled), true);
  const left = await ui.js(panel => document.querySelector(panel).getBoundingClientRect().left, panel);
  const before = await ui.center(panel + ' .floating-panel-header h2');
  ui.mouse('mouseDown', ...before, { button: 'left', clickCount: 1 });
  ui.mouse('mouseMove', before[0] + 90, before[1] - 55, { modifiers: ['leftButtonDown'] });
  ui.mouse('mouseUp', before[0] + 90, before[1] - 55, { button: 'left', clickCount: 1 });
  await ui.wait('浮动面板随标题栏移动', (panel, x) =>
    Math.abs(document.querySelector(panel).getBoundingClientRect().left - x) > 20, panel, left);
  const scale = await ui.withApp(workbench => workbench.context().view.scale);
  const canvas = await ui.js(() => document.querySelector('#map-canvas').getBoundingClientRect().toJSON());
  ui.mouse('mouseWheel', Math.round(canvas.right - 150), Math.round(canvas.top + 170), { deltaY: 120 });
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await ui.withApp(workbench => workbench.context().view.scale) !== scale) break;
    await delay(30);
  }
  assert.notEqual(await ui.withApp(workbench => workbench.context().view.scale), scale);
  await ui.withApp((workbench, ids) => workbench.selectShelves(ids), ids.slice(0, 3));
  await ui.wait('非模态切换选中书架', () => document.querySelector('.calibration-selection')?.textContent.includes('已选 3 架'));
  await ui.withApp((workbench, id) => workbench.selectShelves([id], id), ids[0]);
  const applied = '[data-calibration-apply]';
  const undo = '[data-calibration-undo]';
  await ui.wait('校准建议可应用', selector => !document.querySelector(selector).disabled, applied);
  await ui.click(applied);
  await ui.wait('校准入栈后可撤销', selector => !document.querySelector(selector).disabled, undo);
  assert.equal((await ledger()).revision, state.revision + 1);
  await ui.click(undo);
  await ui.wait('撤销本次校准', () => document.querySelector('.calibration-message:not([hidden])')?.textContent.includes('已撤销本次校准'));
  assert.deepEqual((await ledger()).shelves, state.shelves);
  await ui.click(applied);
  await ui.wait('再次校准', selector => !document.querySelector(selector).disabled, undo);
  const second = await ledger();
  await ui.withApp(workbench => workbench.run('shelf.reviewNext'));
  assert.equal((await ledger()).revision, second.revision + 1);
  await ui.wait('无关保存后禁止本次校准撤销', selector => document.querySelector(selector).disabled, undo);
  return { applied: true, exactUndo: true, gate: true };
}

async function runCorrectionScenario() {
  const folder = realpathSync(process.env.MAP_MARKER_E2E_CAPTURE);
  const profile = join(folder, 'profile');
  mkdirSync(profile);
  app.setPath('userData', profile);
  app.setPath('documents', folder);
  registerAppScheme();
  app.on('window-all-closed', () => {});
  const { startDesktop } = await import('../../../src/main/desktop.js');
  const { projectPath, ids } = await correctionFixture(folder);
  await app.whenReady();
  const opened = [];
  const copied = [];
  const external = [];
  const openPath = shell.openPath;
  const openExternal = shell.openExternal;
  const writeText = clipboard.writeText;
  shell.openPath = async path => { opened.push(path); return opened.length === 1 ? '' : 'No default browser'; };
  shell.openExternal = async url => { external.push(url); };
  clipboard.writeText = text => copied.push(text);
  const desktop = await startDesktop({ show: false });
  try {
    const hub = await desktop.openHub();
    const hubUI = correctionDriver(hub);
    await hubUI.wait('工作台', () => Boolean(document.querySelector('#new-project')));
    await verifyCompanyLink(hubUI, external, 1);
    const manual = await checkVersionAndManual(hubUI, BrowserWindow, folder, opened, copied);
    await desktop.openLocalFile(projectPath);
    const window = BrowserWindow.getAllWindows().find(window => window !== hub);
    assert.ok(window);
    const ui = correctionDriver(window);
    await ui.wait('地图工具栏', () => !document.querySelector('#canvas-tools').hidden);
    const platform = await checkWorkbenchPlatform(ui);
    await verifyCompanyLink(ui, external, 2);
    await checkScaleRelation(ui);
    const buttons = await checkIconToolbar(ui);
    await checkColumnDistribution(ui, ids);
    await checkCornerCollapse(ui, ids[0]);
    const calibration = await checkLiveCalibration(ui, ids);
    await writeFile(join(folder, '书架坐标校准.png'), (await window.capturePage()).toPNG());
    const business = await checkRegionalBusinessNumbering(ui);
    await writeFile(join(folder, 'capture.json'),
      JSON.stringify({ buttons, calibration, business, external, manual, platform }, null, 2) + '\n');
    console.log('Electron PASS：平台快捷键与标题栏、十二条版本记录、离线手册搜索与打开错误、工作台功能。');
  } finally {
    shell.openPath = openPath;
    shell.openExternal = openExternal;
    clipboard.writeText = writeText;
    await desktop.dispose();
  }
}

if (process.argv.slice(1).some(arg => resolve(arg) === fileURLToPath(import.meta.url))) {
  void runCorrectionScenario().then(() => app.exit(0), error => {
    console.error(error);
    app.exit(1);
  });
}
