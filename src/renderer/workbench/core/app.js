import { DEFAULT_MAP_VIEW, fitMapView } from '../../canvas/index.js';
import {
  commandState, createCommandController, createSaveController, handleWorkbenchKey, menuCommands, reviewNextQueue,
} from '../../commands/index.js';
import { gridToWorld } from '../../../shared/map/index.js';
import { quadCenter } from '../../../shared/annotations/index.js';
import { mountProjectHub } from '../views/project-hub.js';
import { openImportDialog } from '../views/import-dialog.js';
import { cornerEditor, newShelfEditor, regionBoundaryEditor } from '../views/editors/geometry.js';
import { batchEditor, businessEditor, mergeEditor, regionInspector, restoreEditor } from '../views/editors/properties.js';
import { layoutEditor } from '../views/editors/layout.js';
import { installExportController } from '../views/export-controller.js';
import { installBackupDialog } from '../views/backup-dialog.js';
import { installHistoryPanel } from '../views/history-panel.js';
import { installLegacyMigration } from '../views/legacy-migration-dialog.js';
import { installPublishDialog } from '../views/publish-dialog.js';
import { installReplaceBasemap } from '../views/replace-basemap.js';
import { install as installTools } from '../views/tools/index.js';
import { mountCanvas } from './canvas-surface.js';
import { byId, button, describeIssues, element, focusReturn, optionNumber } from './dom.js';
import { createInspector } from './inspector.js';
import { createPopups } from './popup.js';
import { request, waitJob } from './rpc.js';

const panels = { maps: '项目地图', tools: '工具', operations: '操作记录' };
const tools = [
  ['tool.display', '显示设置'], ['tool.raster', '栅格对齐'], ['tool.calibration', '导出坐标校准'], ['tool.recognition', '识别与校验'],
];
const colors = { engineering: '工程模式', standard: '标准', inverted: '反相', raw: '原始灰度' };
const actionLabel = {
  'shelf.updateGeometry': '编辑四角', 'shelf.updateBusiness': '修改书架属性', 'shelf.create': '补建书架',
  'shelf.createBatch': '复制成组书架', 'shelf.batchSet': '批量修改书架', 'shelf.review': '确认复核',
  'shelf.delete': '移至已删除', 'shelf.restore': '恢复书架', 'shelf.merge': '合并两架', 'shelf.unmerge': '恢复两架',
  'shelf.applyLayout': '成组排布', 'region.create': '绘制区域', 'region.update': '修改区域',
  'region.reorder': '调整区域顺序', 'region.remove': '删除区域', 'region.applyLayout': '区域成组排布',
  'raster.applyAlignment': '应用栅格偏移', 'export.updateCalibration': '保存导出坐标校准',
  'recognition.apply': '应用识别候选',
};
const statusLabel = { draft: '草稿', published: '发布版', discarded: '已结束' };
const layoutDefaults = { leftCollapsed: false, rightWidth: 322 };
const smallWindow = matchMedia('(max-width: 960px)');
const handlers = Object.create(null);
const state = {
  session: null, map: null, version: null, grid: null,
  selectedIds: [], hoveredShelfId: null, selectedRegionId: null, focusId: null,
  view: { ...DEFAULT_MAP_VIEW }, layout: { ...layoutDefaults }, viewport: { width: 0, height: 0 },
  sidebar: 'maps', mode: 'select', editor: null, tool: null,
};
let canvas;
let inspector;
let hub;
let popups;
let save;
let activation = 0;
let preferenceTimer;
let noticeTimer;
let pendingLeave;

function scope() {
  return { sessionId: state.session?.sessionId, mapId: state.map?.mapId, versionId: state.version?.versionId };
}

function draftBase() { return { ...scope(), expectedRevision: state.version?.revision }; }
function context() {
  return {
    ...scope(), project: state.session?.project, session: state.session, map: state.map, version: state.version,
    revision: state.version?.revision, status: state.version?.status, readOnly: Boolean(state.session?.readOnly),
    parse: state.version?.parse, snapshot: state.version?.snapshot, grid: state.grid,
    view: { ...state.view }, viewport: { ...state.viewport },
    selectedIds: state.selectedIds.slice(), focusId: state.focusId, selectedRegionId: state.selectedRegionId,
    hoveredShelfId: state.hoveredShelfId, editor: state.editor, operationCursor: state.version?.operationCursor,
    operationCount: state.version?.operationCount, saveState: save?.state.phase,
    visibleShelfIds: inspector?.visible(),
  };
}

function notify(message, { error = false, action, label } = {}) {
  const node = byId('map-notice');
  byId('live-status').textContent = message ?? '';
  clearTimeout(noticeTimer);
  if (!message) { node.hidden = true; return; }
  node.replaceChildren(element('span', {}, message));
  if (action) node.append(button(label, action));
  node.classList.toggle('error', error);
  node.hidden = false;
  noticeTimer = setTimeout(() => { node.hidden = true; }, action ? 9000 : 4800);
}

function versionText(version) {
  return version ? version.versionLabel + ' ' + statusLabel[version.status] : '尚无底图';
}

function registerCommand(id, handler) {
  handlers[id] = handler;
  if (canvas) updateChrome();
}

const commands = createCommandController({
  getContext: context, handlers, onDisabled(reason) { notify(reason, { error: true }); },
});

function run(id, target) {
  if (typeof id === 'string' && !commandState(id, context(), target ?? {})) {
    if (handlers[id]) return handlers[id](target ?? {}, context());
    return notify('当前操作尚不可用。', { error: true });
  }
  return commands.run(id, target);
}

function updateChrome() {
  const root = byId('app');
  root.classList.toggle('is-hub', !state.session);
  byId('document-title').textContent = state.session?.fileName ?? '项目中心';
  byId('project-name').textContent = state.session?.project.name ?? '';
  byId('map-name').textContent = state.map?.name ?? '项目地图';
  byId('version').textContent = versionText(state.version);
  byId('empty-map').hidden = Boolean(state.version);
  for (const node of root.querySelectorAll('.canvas-chrome')) node.hidden = !state.version;
  const current = context();
  for (const node of root.querySelectorAll('[data-command]')) {
    const availability = commandState(node.dataset.command, current);
    if (!availability) continue;
    const missing = !handlers[availability.id];
    const reason = availability.reason || (missing ? '当前操作尚不可用。' : '');
    const handlesGuard = state.editor && ['draft.publish'].includes(availability.id);
    node.disabled = Boolean(reason && !handlesGuard);
    node.title = reason || (node.getAttribute('aria-label') ?? availability.label);
  }
  const revision = byId('save-state');
  const phase = save?.state.phase;
  revision.dataset.phase = phase ?? '';
  revision.textContent = !state.version ? '当前无草稿' : state.version.status !== 'draft' || state.session.readOnly
    ? '只读 · 修订 ' + state.version.revision
    : ({ saved: '已保存', submitting: '保存中', saveFailed: '保存失败', conflict: '草稿已更新' }[phase] ?? '已保存') +
      ' · 修订 ' + state.version.revision;
  byId('display-status').textContent = state.version
    ? `显示：${colors[state.view.colorScheme]} / ${state.view.flipX ? 'X 镜像 / ' : ''}${state.view.flipY ? 'Y 翻转' : 'Y 正向'}` +
      `     ·     栅格偏移：${state.version.parse.deltaBytes} B`
    : '';
}

function updateCoordinates(position) {
  const el = byId('coordinate-status');
  if (!position?.inside) { el.textContent = '栅格　—　　 世界坐标　—'; return; }
  const [x, y] = position.gridXY;
  const [wx, wy] = position.worldXY;
  el.textContent = `栅格  X  ${optionNumber(x)}  Y  ${optionNumber(y)}       世界坐标  X  ${optionNumber(wx)} m  Y  ${optionNumber(wy)} m`;
}

function effectiveLayout() {
  const left = state.layout.leftCollapsed || smallWindow.matches;
  return { left, right: Math.max(216, Math.min(state.layout.rightWidth, innerWidth - (left ? 50 : 214) - 280)) };
}

function applyLayout() {
  const { left, right } = effectiveLayout();
  const app = byId('app');
  app.classList.toggle('sidebar-collapsed', left && !state.tool);
  app.style.setProperty('--right', right + 'px');
  const toggle = byId('toggle-sidebar');
  toggle.textContent = left ? '›' : '‹';
  toggle.title = left ? '展开地图栏' : '收起地图栏';
  toggle.setAttribute('aria-label', toggle.title);
  const dims = canvas?.size();
  if (dims?.width && dims.height) state.viewport = dims;
}

function saveLayout() {
  void request('preferences.setLayout', { sessionId: state.session?.sessionId, ...state.layout }).then(result => {
    if (!result.ok) notify(result.message, { error: true });
  });
}

function setLayout(patch, persist = true) {
  Object.assign(state.layout, patch);
  applyLayout();
  if (persist) saveLayout();
}

function flushView() {
  if (!preferenceTimer || !state.version) return;
  clearTimeout(preferenceTimer);
  preferenceTimer = undefined;
  const { sessionId, mapId, versionId } = scope();
  void request('preferences.setView', { sessionId, mapId, versionId, view: state.view });
}

function updateView(patch, { persist = true } = {}) {
  state.view = { ...state.view, ...patch };
  const dims = canvas?.size();
  if (dims?.width && dims.height) state.viewport = dims;
  canvas?.paint();
  if (Object.hasOwn(patch, 'flipX') || Object.hasOwn(patch, 'flipY') || Object.hasOwn(patch, 'colorScheme')) updateChrome();
  if (!persist || !state.version || state.editor?.restoreView) return Promise.resolve({ ok: true });
  const current = scope();
  clearTimeout(preferenceTimer);
  preferenceTimer = setTimeout(() => {
    preferenceTimer = undefined;
    if (current.versionId !== state.version?.versionId) return;
    void request('preferences.setView', { ...current, view: state.view }).then(reply => {
      if (!reply.ok) notify(reply.message, { error: true });
    });
  }, 150);
  return Promise.resolve({ ok: true });
}

async function persistView() {
  clearTimeout(preferenceTimer);
  preferenceTimer = undefined;
  return request('preferences.setView', { ...scope(), view: state.view });
}

function renderSidebar() {
  const root = byId('side-content');
  for (const tab of document.querySelectorAll('[data-panel]')) tab.setAttribute('aria-pressed', String(tab.dataset.panel === state.sidebar));
  const panel = element('section', { className: 'side-panel' },
    element('div', { className: 'side-heading' }, element('h2', {}, panels[state.sidebar]),
      state.sidebar === 'maps' ? button('+', workbench.importMap, { className: 'icon', 'aria-label': '新增地图',
        disabled: Boolean(state.session?.readOnly) }) : null));
  if (state.sidebar === 'maps') {
    panel.append(element('small', { className: 'side-project' }, state.session?.project.name ?? ''));
    const maps = (state.session?.maps ?? []).map(map => button([
      element('strong', {}, map.name),
      element('small', {}, map.draftVersionId ? '草稿' : map.currentPublishedId ? '已发布' : '待导入底图'),
    ], () => activateMap(map.mapId), { className: 'map-row' + (map.mapId === state.map?.mapId ? ' selected' : ''),
      'data-map-id': map.mapId }));
    panel.append(element('div', { className: 'side-list' }, maps),
      button('导入底图…', workbench.importMap, { className: 'side-import', disabled: Boolean(state.session?.readOnly) }));
    const parse = state.version?.parse;
    if (parse) {
      panel.append(element('div', { className: 'map-info' },
        element('small', {}, '底图信息'), element('strong', {}, state.version.sourceFilename),
        element('span', {}, `${parse.width} × ${parse.height} px`),
        element('span', {}, `${optionNumber(parse.resolutionM[0], 4)} m/px`),
        element('span', {}, `栅格起点 ${parse.effectiveOffsetBytes} B`)));
      if (handlers['map.replace']) panel.append(button('更换底图…', () => run('map.replace'), {
        className: 'side-import', disabled: Boolean(state.session?.readOnly),
      }));
    }
  } else if (state.sidebar === 'tools') {
    panel.append(element('div', { className: 'side-list' }, tools.map(([id, label]) => {
      const active = state.tool?.id === id;
      return button(label, () => run(id), {
        className: 'map-row' + (active ? ' selected' : ''),
        'aria-current': active ? 'page' : undefined,
        disabled: !state.version || !handlers[id],
      });
    })));
    if (handlers['project.backup']) panel.append(button('备份项目…', () => run('project.backup'), { className: 'side-import' }));
  } else {
    panel.append(element('small', {}, `${state.map?.name ?? ''} / ${versionText(state.version)}`));
    const operations = state.version?.operations ?? [];
    panel.append(element('ol', { className: 'side-ops' }, operations.toReversed().map(operation => {
      const cursor = state.version.operationCursor;
      const display = actionLabel[operation.kind] ?? operation.kind;
      const date = new Date(operation.createdAt);
      const shelfLabels = operation.objectCodes?.length ? ' · ' + operation.objectCodes.join('、') : '';
      return element('li', { className: operation.sequence === cursor ? 'current' : '' },
        element('strong', {}, display + shelfLabels),
        element('small', {}, operation.sequence > cursor ? '可重做' : operation.sequence === cursor ? '当前状态' : '已保存',
          ' · ', date.toLocaleTimeString('zh-CN', { hour12: false })));
    })));
    if (!operations.length) panel.append(element('p', { className: 'muted' }, '暂无草稿操作。'));
    panel.append(element('div', { className: 'form-row' },
      button('撤销', () => run('draft.undo'), { disabled: !(state.version?.operationCursor > 0) }),
      button('重做', () => run('draft.redo'), { disabled: !(state.version?.operationCursor < state.version?.operationCount) })));
  }
  root.replaceChildren(panel);
}

function render() {
  updateChrome();
  renderSidebar();
  inspector?.render();
  canvas?.paint();
}

async function useProject(session) {
  ++activation;
  state.session = session;
  state.map = null;
  state.version = null;
  state.grid = null;
  state.selectedIds = [];
  state.selectedRegionId = null;
  state.view = { ...DEFAULT_MAP_VIEW };
  state.sidebar = 'maps';
  const prefs = await request('preferences.get', { sessionId: session.sessionId });
  if (state.session !== session) return;
  state.layout = prefs.ok ? prefs.value.layout : { ...layoutDefaults };
  applyLayout();
  save.reset();
  render();
  const first = session.maps.find(map => map.draftVersionId || map.currentPublishedId);
  if (first) await activateMap(first.mapId, undefined, { skipGuard: true });
}

async function closeProject() {
  if (!await guardLeave()) return;
  flushView();
  const sessionId = state.session?.sessionId;
  if (!sessionId) return;
  const result = await request('project.close', { sessionId });
  if (!result.ok) { notify(result.message, { error: true }); return; }
  ++activation;
  Object.assign(state, {
    session: null, map: null, version: null, grid: null, selectedIds: [], selectedRegionId: null,
    focusId: null, hoveredShelfId: null, view: { ...DEFAULT_MAP_VIEW }, mode: 'select',
  });
  save.reset();
  render();
  await hub.refresh();
}

async function refreshMaps() {
  const sessionId = state.session?.sessionId;
  if (!sessionId) return [];
  const result = await request('map.list', { sessionId });
  if (result.ok && state.session?.sessionId === sessionId) {
    state.session = { ...state.session, maps: Array.isArray(result.value) ? result.value : (result.value.maps ?? []) };
    state.map = state.session.maps.find(map => map.mapId === state.map?.mapId) ?? state.map;
    renderSidebar();
    return state.session.maps;
  }
  return state.session?.maps ?? [];
}

async function activateMap(mapId, versionId, { skipGuard = false } = {}) {
  if (!skipGuard && !await guardLeave()) return false;
  const map = state.session?.maps.find(item => item.mapId === mapId);
  if (!map) { notify('请选择当前项目中的地图。', { error: true }); return false; }
  const target = versionId ?? map.draftVersionId ?? map.currentPublishedId;
  const sessionId = state.session.sessionId;
  if (!target) return false;
  flushView();
  const runId = ++activation;
  const [result, prefs] = await Promise.all([
    request('map.getVersion', { sessionId, mapId, versionId: target, includeGrid: true }),
    request('preferences.get', { sessionId, mapId, versionId: target }),
  ]);
  if (!result.ok) { if (runId === activation) notify(result.message, { error: true }); return false; }
  if (runId !== activation || state.session?.sessionId !== sessionId) return false;
  const sameMap = state.map?.mapId === mapId;
  state.map = map;
  state.version = result.value;
  state.grid = result.value.grid;
  state.selectedIds = sameMap ? state.selectedIds.filter(id => result.value.snapshot.shelves
    .some(shelf => shelf.id === id && shelf.lifecycle === 'active')) : [];
  state.selectedRegionId = sameMap && result.value.snapshot.regions.some(region => region.id === state.selectedRegionId)
    ? state.selectedRegionId : null;
  state.focusId = state.selectedIds.includes(state.focusId) ? state.focusId : null;
  state.hoveredShelfId = null;
  state.mode = 'select';
  const viewport = canvas.size();
  const currentView = { ...DEFAULT_MAP_VIEW, ...(prefs.ok ? prefs.value.view : {}) };
  state.view = Number.isFinite(prefs.value?.view?.panX) && Number.isFinite(prefs.value?.view?.panY)
    ? currentView : fitMapView(result.value.parse, viewport, currentView);
  save.reset();
  setMode('select');
  updateCoordinates();
  render();
  return true;
}

async function refreshVersion({ includeGrid = false } = {}) {
  const previous = scope();
  if (!previous.versionId) return null;
  const result = await request('map.getVersion', { ...previous, includeGrid });
  if (!result.ok || previous.versionId !== state.version?.versionId || previous.sessionId !== state.session?.sessionId) return result;
  if (result.value.revision < state.version.revision) return result;
  const changedGrid = result.value.parse.effectiveOffsetBytes !== state.version.parse.effectiveOffsetBytes ||
    result.value.asset.id !== state.version.asset.id;
  if (changedGrid && !includeGrid) return refreshVersion({ includeGrid: true });
  state.version = result.value;
  if (includeGrid) state.grid = result.value.grid;
  const active = new Set(result.value.snapshot.shelves.filter(shelf => shelf.lifecycle === 'active').map(shelf => shelf.id));
  state.selectedIds = state.selectedIds.filter(id => active.has(id));
  if (!result.value.snapshot.regions.some(region => region.id === state.selectedRegionId)) state.selectedRegionId = null;
  render();
  return result;
}

async function acceptImport(value) {
  state.session = { ...state.session, maps: value.maps ?? state.session.maps };
  await activateMap(value.mapId, value.version.versionId, { skipGuard: true });
}

function selectShelves(ids, focusId = ids.at(-1), { reveal = false } = {}) {
  state.selectedIds = [...new Set(ids)];
  state.focusId = focusId ?? null;
  inspector?.updateSelection();
  if (reveal && focusId) inspector?.reveal(focusId);
  canvas?.paint();
}

function hoverShelf(id) {
  if (id === state.hoveredShelfId) return;
  state.hoveredShelfId = id;
  inspector?.updateSelection();
  canvas?.paint();
}

function selectRegion(id, { show = false } = {}) {
  state.selectedRegionId = id;
  if (show) inspector?.setPage('regions');
  else inspector?.render();
  canvas?.paint();
}

function locateObject(id) {
  const shelf = state.version?.snapshot.shelves.find(entry => entry.id === id);
  const region = state.version?.snapshot.regions.find(entry => entry.id === id);
  if (shelf) {
    if (shelf.lifecycle === 'active') selectShelves([id], id, { reveal: true });
    canvas.locate(quadCenter(shelf.cornersGrid));
  } else if (region) {
    selectRegion(id, { show: true });
    const count = region.boundaryGrid.length;
    canvas.locate(region.boundaryGrid.reduce(([x, y], [u, v]) => [x + u / count, y + v / count], [0, 0]));
  }
}

function setMode(mode) {
  state.mode = mode;
  byId('viewport').dataset.mode = mode;
  for (const node of document.querySelectorAll('[data-mode]')) {
    if (node.tagName === 'BUTTON') node.setAttribute('aria-pressed', String(node.dataset.mode === mode));
  }
  const hint = byId('canvas-hint');
  hint.textContent = state.editor?.hint ?? (mode === 'fit' ? '拖出识别范围' : '');
  hint.hidden = !hint.textContent;
}

function showObjectMenu(options) {
  const target = options.trigger ?? document.activeElement;
  const position = target?.getBoundingClientRect();
  const point = options.point ?? (position ? [position.right, position.bottom] : [innerWidth / 2, innerHeight / 2]);
  const shelf = state.version?.snapshot.shelves.find(item => item.id === options.shelfId);
  const heading = shelf && options.surface === 'row' ? [shelf.displayCode, shelf.businessCode].filter(Boolean).join(' · ') : undefined;
  popups.openMenu(menuCommands(context(), options), { point, trigger: target, heading });
}

function closeEditor({ resetSave = false } = {}) {
  const current = state.editor;
  if (!current) return;
  if (resetSave && save.state.phase === 'submitting') {
    notify('正在保存，请等待结果。');
    return;
  }
  if (current.previewId) void request('job.cancel', { sessionId: scope().sessionId, previewId: current.previewId });
  state.editor = null;
  if (current.restoreView) updateView(current.restoreView, { persist: false });
  byId('editor-slot').replaceChildren();
  byId('viewport').dataset.drawing = 'false';
  if (resetSave) save.reset();
  setMode('select');
  updateChrome();
  canvas.paint();
  current.returnFocus()?.focus({ preventScroll: true });
}

function showEditor(editor) {
  if (state.editor || state.tool) return notify('请先完成当前编辑。', { error: true });
  editor.returnFocus = focusReturn();
  editor.base = draftBase();
  if (editor.frameCorners) {
    flushView();
    editor.restoreView = { ...state.view };
  }
  state.editor = editor;
  const diagnostic = element('p', { className: 'form-error', role: 'status', hidden: true });
  editor.diagnostic = message => {
    diagnostic.hidden = !message;
    diagnostic.textContent = message;
  };
  const node = element('section', { className: 'editor-panel', 'data-editor': editor.kind,
    role: 'dialog', 'aria-label': editor.title, tabindex: '-1' },
  element('h2', {}, editor.title), element('div', { className: 'editor-body' }, editor.body, diagnostic),
  element('footer', { className: 'editor-actions' },
    button('取消', () => closeEditor({ resetSave: true })), button(editor.submitLabel, saveEditor, { className: 'primary' })));
  byId('editor-slot').replaceChildren(node);
  byId('viewport').dataset.drawing = String(Boolean(editor.pointer));
  node.focus({ preventScroll: true });
  setMode('select');
  if (editor.frameCorners) canvas.frameCorners(editor.frameCorners);
  updateChrome();
  canvas.paint();
}

async function approvePreview(preview, title) {
  const issues = describeIssues(preview.issues);
  const counts = preview.changed ? [
    preview.changed.shelves?.length ? `涉及 ${preview.changed.shelves.length} 架书架` : null,
    preview.changed.regions?.length ? `涉及 ${preview.changed.regions.length} 个区域` : null,
  ].filter(Boolean).join(' · ') : '';
  const numbering = preview.numberingChanges ?? [];
  const items = Array.isArray(numbering) ? numbering : (numbering.shelves ?? []);
  const changes = element('ul', { className: 'preview-list' });
  const more = button('显示下一批', () => appendChanges(), { hidden: items.length <= 20 });
  const shelfCodes = new Map(state.version?.snapshot.shelves.map(shelf => [shelf.id, shelf.displayCode]) ?? []);
  let displayed = 0;
  function appendChanges() {
    const format = value => value ? `${value.group} · ${value.displayNames.join('、')}` : '—';
    const next = items.slice(displayed, displayed + 20);
    changes.append(...next.map(item => element('li', {},
      element('strong', {}, shelfCodes.get(item.shelfId) ?? '新增'),
      element('div', {}, '修改前　', format(item.before)),
      element('div', {}, '修改后　', format(item.after)))));
    displayed += next.length;
    more.hidden = displayed >= items.length;
  }
  if (items.length) appendChanges();
  return ask(title, element('div', { className: 'form-stack' },
    counts ? element('p', {}, counts) : null,
    issues ? element('p', { className: 'form-warning' }, issues) : null,
    items.length ? [element('p', {}, `${items.length} 架的区域、架号或点名有变化。`), changes, more] : null),
  '确认并保存');
}

function ask(title, body, label = '确认', narrow = true) {
  return new Promise(resolve => {
    let answer = false;
    let modal;
    const approve = button(label, () => { answer = true; modal.close(); }, { className: 'primary' });
    modal = popups.openModal({ title, body, actions: [button('取消', () => modal.close()), approve], narrow,
      onClose: () => resolve(answer) });
  });
}

async function confirmCommand(command, title) {
  const base = draftBase();
  const preview = await request('draft.preview', { ...base, ...command });
  if (!preview.ok) { notify(preview.message, { error: true }); return preview; }
  const apply = await approvePreview(preview.value, title);
  if (!apply) void request('job.cancel', { sessionId: base.sessionId, previewId: preview.value.previewId });
  if (!apply) return { ok: false, code: 'CANCELLED' };
  return submitMutation({ ...base, kind: command.kind, previewId: preview.value.previewId });
}

async function prepareEditor(editor) {
  const command = editor.confirm();
  if (!command || command.ok === false) {
    editor.diagnostic?.(command?.message ?? '请完成当前编辑。');
    return command;
  }
  if (editor.base.versionId !== state.version?.versionId || editor.base.expectedRevision !== state.version?.revision) {
    const message = '草稿已变更，请重新打开编辑器。';
    editor.diagnostic?.(message);
    return { ok: false, code: 'REVISION_CONFLICT', message };
  }
  if (!editor.needsPreview?.()) return { ...editor.base, ...command };
  if (editor.previewId) void request('job.cancel', { sessionId: editor.base.sessionId, previewId: editor.previewId });
  const reply = await request('draft.preview', { ...editor.base, ...command });
  if (!reply.ok) { editor.diagnostic?.(reply.message); return reply; }
  editor.previewId = reply.value.previewId;
  const shouldAsk = ['restore', 'batch', 'region-boundary'].includes(editor.kind) || (reply.value.issues?.length ?? 0) > 0;
  if (shouldAsk && !await approvePreview(reply.value, '核对变更')) return null;
  return { ...editor.base, kind: command.kind, previewId: reply.value.previewId };
}

async function saveEditor() {
  if (!state.editor && state.tool?.save) return state.tool.save();
  const result = await save.save();
  if (result?.ok) closeEditor();
  else if (result?.message && state.editor) {
    state.editor.diagnostic?.(result.message);
    if (result.code === 'INVALID_ARGUMENT' && !result.retryable) save.reset();
  }
  return result;
}

async function submitMutation(command) {
  const result = await save.submit(command);
  if (result?.code === 'INVALID_ARGUMENT' && !result.retryable) save.reset();
  return result;
}

function stopTool() {
  if (!state.tool) return;
  state.tool.dispose?.();
  state.tool = null;
  const area = byId('tool-workspace');
  area.replaceChildren();
  area.hidden = true;
  byId('app').classList.remove('tool-open');
  applyLayout();
  renderSidebar();
  canvas.paint();
}

async function guardLeave() {
  if (pendingLeave) return pendingLeave;
  const current = state.editor;
  const tool = state.tool;
  if (!current && !tool?.dirty?.()) {
    stopTool();
    return true;
  }
  pendingLeave = new Promise(resolve => {
    let result = false;
    let completed = false;
    const close = () => {
      completed = true;
      dialog.close();
    };
    let dialog;
    const report = element('p', { className: 'form-error' });
    const submit = button('完成并保存', async () => {
      dialog.panel.hidden = true;
      const saved = current ? await saveEditor() : await tool.save?.();
      if (saved?.ok || saved === true) { result = true; stopTool(); close(); }
      else if (dialog.panel.isConnected) {
        dialog.panel.hidden = false;
        report.textContent = saved?.message ?? '请完成当前编辑后重试。';
      }
    }, { className: 'primary' });
    dialog = popups.openModal({ title: '还有未确认编辑', body: element('div', { className: 'form-stack' },
      element('p', {}, '切换工作区之前，请处理当前编辑。'), report), narrow: true,
    actions: [button('继续编辑', close), button('取消本次编辑', () => {
      if (save.state.phase === 'submitting') return;
      closeEditor({ resetSave: true }); stopTool(); result = true; close();
    }), submit], onClose() { resolve(completed && result); } });
  }).finally(() => { pendingLeave = undefined; });
  return pendingLeave;
}

async function openTool(id, mount) {
  if (state.tool?.id === id) return true;
  if (!await guardLeave()) return false;
  if (!state.version) return false;
  const area = byId('tool-workspace');
  state.viewport = canvas.size();
  state.tool = { id };
  state.sidebar = 'tools';
  area.hidden = false;
  byId('app').classList.add('tool-open');
  applyLayout();
  renderSidebar();
  const result = mount({ root: area, close: stopTool, workbench });
  if (typeof result === 'function') state.tool.dispose = result;
  else if (result) Object.assign(state.tool, result);
  return true;
}

const activeShelf = id => state.version?.snapshot.shelves.find(shelf => shelf.id === id && shelf.lifecycle === 'active');
const selectedShelves = ids => ids.map(activeShelf).filter(Boolean);
const selectedRegion = id => state.version?.snapshot.regions.find(region => region.id === id);

export const workbench = {
  registerCommand, run, context, scope, draftBase, request, waitJob, notify, activateMap, useProject, refreshVersion,
  refreshMaps, acceptImport, guardLeave, openTool, updateView, persistView, setMode, selectShelves, selectRegion,
  hoverShelf, locateObject, showObjectMenu, confirmCommand, updateCoordinates,
  importMap: async () => {
    if (state.session?.readOnly || !await guardLeave()) return;
    return openImportDialog(workbench);
  },
  openModal: config => popups.openModal(config),
  openMenu: (items, options) => popups.openMenu(items, options),
  openRestore: id => {
    const shelf = state.version?.snapshot.shelves.find(item => item.id === id);
    if (!shelf || shelf.lifecycle === 'active' || state.session.readOnly || state.version.status !== 'draft') return;
    if (state.tool) stopTool();
    showEditor(restoreEditor(workbench, shelf));
  },
  regionInspector: region => regionInspector(workbench, region),
  repaint: () => canvas?.paint(),
};

function bindCommands() {
  const actions = {
    'command.open': ({ trigger }) => popups.openPalette(trigger),
    'map.import': workbench.importMap,
    'map.fit': () => canvas.fit(),
    'map.selectionTool': () => setMode('select'),
    'map.panTool': () => setMode('pan'),
    'map.copyWorldPoint': async ({ gridPoint }) => {
      const point = gridToWorld(gridPoint, state.version.parse).map(value => optionNumber(value)).join(', ');
      const copied = await request('clipboard.writeText', { text: point });
      notify(copied.ok ? '已复制世界坐标　' + point : copied.message, { error: !copied.ok });
    },
    'shelf.copyBusiness': async ({ shelfId }) => {
      const copied = await request('clipboard.writeText', { text: activeShelf(shelfId).businessCode });
      notify(copied.ok ? '已复制业务编号。' : copied.message, { error: !copied.ok });
    },
    'shelf.locate': ({ shelfId }) => locateObject(shelfId),
    'selection.clear': () => selectShelves([]),
    'shelf.editCorners': ({ shelfId }) => showEditor(cornerEditor(workbench, activeShelf(shelfId))),
    'shelf.editBusiness': ({ shelfId }) => showEditor(businessEditor(workbench, activeShelf(shelfId))),
    'shelf.new': () => showEditor(newShelfEditor(workbench)),
    'shelf.newAt': ({ gridPoint }) => showEditor(newShelfEditor(workbench, gridPoint)),
    'shelf.fit': () => setMode('fit'),
    'shelf.fitAt': () => setMode('fit'),
    'shelf.batch': ({ shelfIds }) => showEditor(batchEditor(workbench, shelfIds)),
    'shelf.batchRegion': ({ shelfIds }) => showEditor(batchEditor(workbench, shelfIds, 'region')),
    'shelf.batchFace': ({ shelfIds }) => showEditor(batchEditor(workbench, shelfIds, 'face')),
    'shelf.layout': ({ shelfIds }) => showEditor(layoutEditor(workbench, selectedShelves(shelfIds))),
    'shelf.merge': ({ shelfIds }) => showEditor(mergeEditor(workbench, selectedShelves(shelfIds))),
    'shelf.batchReview': ({ shelfIds }) => confirmCommand({ kind: 'shelf.review', shelfIds }, '确认批量复核'),
    'shelf.reviewNext': async ({ shelfId }, before) => {
      const queue = reviewNextQueue(before, shelfId);
      const result = await submitMutation({ kind: 'shelf.review', shelfId });
      if (!result.ok) return result;
      const next = queue.find(id => activeShelf(id)?.reviewState === 'pending');
      if (next) locateObject(next);
      else notify('当前复核队列已完成。');
      return result;
    },
    'shelf.delete': async ({ shelfIds }) => {
      if (!await ask('移至已删除', element('p', {}, `将 ${shelfIds.length} 架书架移至已删除清单？`), '移至已删除')) return;
      const result = await submitMutation({ kind: 'shelf.delete', shelfIds });
      if (!result.ok) return;
      const latest = state.version;
      const revision = result.value.revision;
      const cursor = result.value.operationCursor;
      notify(`已移至已删除 · ${shelfIds.length} 架`, { label: '撤销删除', action: () => {
        if (state.version.versionId === latest.versionId &&
            state.version.revision === revision && state.version.operationCursor === cursor) void run('draft.undo');
        else notify('当前已有其他操作，请从已删除清单恢复。', { error: true });
      } });
    },
    'region.new': () => showEditor(regionBoundaryEditor(workbench)),
    'region.newAt': ({ gridPoint }) => showEditor(regionBoundaryEditor(workbench, undefined, gridPoint)),
    'region.boundary': ({ regionId }) => showEditor(regionBoundaryEditor(workbench, selectedRegion(regionId))),
    'region.layout': ({ regionId }) => {
      const shelves = state.version.snapshot.shelves.filter(shelf => shelf.lifecycle === 'active' && shelf.regionId === regionId);
      if (!shelves.length) return notify('当前区域没有可排布的书架。', { error: true });
      showEditor(layoutEditor(workbench, shelves, regionId));
    },
    'draft.history': () => showSidebar('operations'),
    'draft.save': saveEditor,
    'draft.undo': () => submitMutation({ actionMethod: 'draft.undo' }),
    'draft.redo': () => submitMutation({ actionMethod: 'draft.redo' }),
    'export.menu': ({ trigger }) => showObjectMenu({ surface: 'export', trigger }),
  };
  Object.assign(handlers, actions);
}

async function showSidebar(panel) {
  if (state.tool && !await guardLeave()) return;
  state.sidebar = panel;
  if (state.layout.leftCollapsed && !smallWindow.matches) setLayout({ leftCollapsed: false });
  renderSidebar();
}

function bindUi() {
  byId('back-to-hub').addEventListener('click', closeProject);
  byId('first-import').addEventListener('click', workbench.importMap);
  byId('rail').addEventListener('click', event => {
    if (event.target.dataset.panel) void showSidebar(event.target.dataset.panel);
  });
  byId('toggle-sidebar').addEventListener('click', async () => {
    if (state.tool && !await guardLeave()) return;
    setLayout({ leftCollapsed: !state.layout.leftCollapsed });
  });
  byId('app').addEventListener('click', event => {
    const trigger = event.target.closest('[data-command]');
    const id = trigger?.dataset.command;
    if (id) void run(id, { trigger });
  });
  const divider = byId('resize-inspector');
  let drag = false;
  divider.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    drag = true;
    divider.setPointerCapture(event.pointerId);
  });
  divider.addEventListener('pointermove', event => {
    if (!drag) return;
    setLayout({ rightWidth: Math.max(216, Math.min(700, Math.round(innerWidth - event.clientX))) }, false);
  });
  divider.addEventListener('pointerup', () => { if (drag) saveLayout(); drag = false; });
  divider.addEventListener('lostpointercapture', () => { drag = false; });
  divider.addEventListener('dblclick', () => setLayout({ rightWidth: 322 }));
  divider.addEventListener('keydown', event => {
    if (['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) {
      event.preventDefault();
      setLayout({ rightWidth: event.key === 'Home' ? 322 : Math.max(216, Math.min(700,
        state.layout.rightWidth + (event.key === 'ArrowLeft' ? 16 : -16))) });
    }
  });
  window.addEventListener('resize', applyLayout);
  smallWindow.addEventListener('change', applyLayout);
  document.addEventListener('keydown', event => {
    if (popups.modalKey(event)) return;
    handleWorkbenchKey(event, {
      run, popup: popups.menu, modal: popups.hasModal, editorActive: Boolean(state.editor),
      onEditorKey: event => state.editor?.key?.(event),
      cancelEditor: () => { closeEditor({ resetSave: true }); return true; }, getContext: context,
      getFocusedRow: event => event.target.closest?.('.shelf-row'),
      openRowMenu: row => showObjectMenu({ surface: 'row', shelfId: row.dataset.shelfId, trigger: row }),
    });
  });
  window.mapMarker?.window?.onCloseRequested(async ({ quitRequestId }) => {
    const approved = await guardLeave();
    if (approved && preferenceTimer && state.version) await persistView();
    if (approved || quitRequestId) void request('window.confirmClose', { approved, quitRequestId });
  });
}

let started = false;
export async function start() {
  if (started) return workbench;
  started = true;
  const appVersion = window.mapMarker?.appVersion;
  if (appVersion) {
    const label = byId('app-version');
    label.textContent = `版本 ${appVersion}`;
    label.hidden = false;
  }
  popups = createPopups(workbench);
  save = createSaveController({
    getContext: context, confirmEditor: prepareEditor,
    write: async ({ actionMethod = 'draft.apply', ...params }) => {
      const result = await request(actionMethod, params);
      if (result.ok && params.versionId === state.version?.versionId) await refreshVersion();
      return result;
    },
    onState: updateChrome,
    onFeedback: (message, result) => notify(message, { error: result?.ok === false }),
    onConflict: () => { void refreshVersion(); },
  });
  canvas = mountCanvas(workbench);
  inspector = createInspector(workbench);
  bindCommands();
  installExportController(workbench);
  installHistoryPanel(workbench);
  installPublishDialog(workbench);
  installReplaceBasemap(workbench);
  installTools(workbench);
  installLegacyMigration(workbench);
  installBackupDialog(workbench);
  hub = mountProjectHub(workbench);
  bindUi();
  const result = await request('project.current');
  if (result.ok && result.value?.sessionId) await useProject(result.value);
  else { render(); await hub.refresh(); }
  return workbench;
}

void start();
