import { DEFAULT_MAP_VIEW, fitMapView } from '../../canvas/index.js';
import {
  COMMAND_REASONS, commandState, createCommandController, createSaveController,
  handleWorkbenchKey, menuCommands, reviewNextQueue,
} from '../../commands/index.js';
import { gridToWorld } from '../../../shared/map/index.js';
import { describeMapScaleRelation, quadCenter } from '../../../shared/annotations/index.js';
import { normalizePlatform, paletteTriggerShortcutLabel } from '../../../shared/platform-ui.js';
import { COPYRIGHT_TEXT, REPO_GITHUB_URL, VERSION_HISTORY } from '../../../shared/version-history.js';
import { mountProjectHub } from '../views/project-hub.js';
import { openImportDialog } from '../views/import-dialog.js';
import { cornerEditor, newShelfEditor, regionBoundaryEditor } from '../views/editors/geometry.js';
import {
  batchEditor, businessEditor, mergeEditor, regionBusinessCodeEditor, regionSettingsEditor, restoreEditor,
} from '../views/editors/properties.js';
import { analysisSession } from '../views/editors/analysis.js';
import { auxiliaryEditor } from '../views/editors/auxiliary.js';
import { layoutEditor } from '../views/editors/layout.js';
import { padSectionEditor, removeSectionEditor } from '../views/editors/sections.js';
import { rotateEditor, translateEditor } from '../views/editors/transform.js';
import { mountShelfCalibrationPanel } from '../views/editors/shelf-calibration-panel.js';
import { formatNumberingChange } from '../views/shelf-corners.js';
import { shelfDetails } from '../views/shelf-details.js';
import { installExportController } from '../views/export-controller.js';
import { installBackupDialog } from '../views/backup-dialog.js';
import { installReplaceBasemap } from '../views/replace-basemap.js';
import { install as installTools } from '../views/tools/index.js';
import { createShelfLabelCache, mountCanvas } from './canvas-surface.js';
import { byId, button, describeIssues, element, focusReturn, optionNumber } from './dom.js';
import { bindFloatingPanel, constrainFloatingPanels, floatingPanelHeader } from './floating-panel.js';
import { createInspector } from './inspector.js';
import { createPopups } from './popup.js';
import { regionPreviewList } from './region-preview.js';
import { request, waitJob } from './rpc.js';

const panels = { maps: '项目地图', tools: '工具', operations: '操作记录' };
const tools = [
  ['analysis.distance', '距离测量'], ['analysis.area', '面积测量'], ['analysis.angle', '角度测量'],
  ['auxiliary.point', '辅助点'], ['auxiliary.line', '辅助线'], ['auxiliary.rect', '辅助矩形'], ['auxiliary.circle', '辅助圆'],
  ['tool.display', '显示设置'], ['tool.raster', '栅格对齐'], ['tool.calibration', '导出坐标校准'], ['tool.recognition', '识别与校验'],
];
const colors = { engineering: '工程模式', standard: '标准', inverted: '反相', raw: '原始灰度' };
const actionLabel = {
  'shelf.updateGeometry': '编辑四角', 'shelf.updateBusiness': '修改书架属性', 'shelf.create': '补建书架',
  'shelf.createBatch': '复制成组书架', 'shelf.batchSet': '批量修改书架', 'shelf.review': '确认复核',
  'shelf.removeSection': '移除书架节', 'shelf.padSection': '补齐书架节',
  'shelf.transformGeometry': '平移或旋转书架', 'shelf.duplicate': '复制书架',
  'shelf.delete': '移至已删除', 'shelf.restore': '恢复书架', 'shelf.merge': '合并两架', 'shelf.unmerge': '恢复两架',
  'shelf.applyLayout': '成组排布', 'region.create': '绘制区域', 'region.update': '修改区域',
  'shelf.calibrate': '书架坐标校准',
  'region.updateBusinessCode': '设置区域业务编号',
  'region.reorder': '调整区域顺序', 'region.remove': '删除区域', 'region.applyLayout': '区域成组排布',
  'region.regroup': '整图重新划区',
  'shelf.purge': '彻底删除书架', 'shelf.clearDeleted': '清空已删除',
  'auxiliary.create': '添加辅助图形', 'auxiliary.delete': '删除辅助图形', 'auxiliary.clear': '清空全部辅助',
  'raster.applyAlignment': '应用栅格偏移', 'export.updateCalibration': '保存导出坐标校准',
  'recognition.apply': '应用识别候选',
};
const layoutDefaults = {
  leftCollapsed: false, rightWidth: 322, showCornerNumbers: true, showCornerCoordinates: false, showAuxiliaries: true,
};
const platform = normalizePlatform(window.mapMarker?.platform);
const smallWindow = matchMedia('(max-width: 960px)');
const handlers = Object.create(null);
const shelfLabelCache = createShelfLabelCache();
const state = {
  session: null, map: null, version: null, grid: null,
  selectedIds: [], hoveredShelfId: null, selectedRegionId: null, focusId: null,
  view: { ...DEFAULT_MAP_VIEW }, layout: { ...layoutDefaults }, viewport: { width: 0, height: 0 },
  sidebar: 'maps', mode: 'select', editor: null, tool: null, analysis: null, recognition: null, deletingMap: false,
  shelfCalibration: null, cornerPointsCollapsed: false, savingProjectAs: false,
};
let canvas;
let inspector;
let hub;
let popups;
let save;
let activation = 0;
let pendingMapActivation;
let preferenceTimer;
let noticeTimer;
let pendingLeave;
let pendingSaveAs;
let pendingCornerSwitch = false;
let details;

function scope() {
  return { sessionId: state.session?.sessionId, mapId: state.map?.mapId, versionId: state.version?.versionId };
}

function draftBase() { return { ...scope(), expectedRevision: state.version?.revision }; }
function context() {
  const scoped = scope();
  const { revision, status, parse, snapshot, calibration } = state.version ?? {};
  return {
    ...scoped, platform, project: state.session?.project, session: state.session, map: state.map, version: state.version,
    maps: state.session?.maps, mode: state.mode, deletingMap: state.deletingMap, analysis: state.analysis,
    savingProjectAs: state.savingProjectAs,
    recognition: state.recognition, shelfCalibration: state.shelfCalibration,
    cornerPointsCollapsed: state.cornerPointsCollapsed,
    revision, status, readOnly: Boolean(state.session?.readOnly), parse, snapshot, calibration, grid: state.grid,
    shelfLabels: shelfLabelCache({ ...scoped, revision, parse, snapshot }),
    view: { ...state.view }, viewport: { ...state.viewport }, layout: { ...state.layout },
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
  byId('empty-map').hidden = Boolean(state.version);
  for (const node of root.querySelectorAll('.canvas-chrome')) node.hidden = !state.version;
  const current = context();
  for (const node of root.querySelectorAll('[data-command]')) {
    const availability = commandState(node.dataset.command, current, { shelfId: node.dataset.targetShelfId });
    if (!availability) continue;
    const missing = !handlers[availability.id];
    const reason = availability.reason || (missing ? '当前操作尚不可用。' : '');
    node.disabled = Boolean(reason);
    if (node.closest('#canvas-tools')) {
      node.dataset.toolReason = reason;
      node.removeAttribute('title');
    } else node.title = reason || (node.getAttribute('aria-label') ?? availability.label);
  }
  const revision = byId('save-state');
  const phase = save?.state.phase;
  revision.dataset.phase = phase ?? '';
  revision.textContent = !state.version ? '尚无底图' : state.version.status !== 'draft' || state.session.readOnly
    ? '只读 · 修订 ' + state.version.revision
    : ({ saved: '已保存', submitting: '保存中', saveFailed: '保存失败', conflict: '地图数据已更新' }[phase] ?? '已保存') +
      ' · 修订 ' + state.version.revision;
  byId('display-status').textContent = state.version
    ? `显示：${colors[state.view.colorScheme]} / ${state.view.flipX ? 'X 镜像 / ' : ''}${state.view.flipY ? 'Y 翻转' : 'Y 正向'}` +
      `     ·     栅格偏移：${state.version.parse.deltaBytes} B`
    : '';
  state.shelfCalibration?.refreshSelection();
}

async function setCornerPointsCollapsed(collapsed) {
  state.cornerPointsCollapsed = collapsed;
  const result = await request('preferences.setUi', { cornerPointsCollapsed: collapsed });
  if (!result.ok) notify(result.message, { error: true });
  return result;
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

function syncCornerToggles() {
  for (const node of document.querySelectorAll('[data-corner-toggle]')) {
    node.setAttribute('aria-pressed', String(state.layout[node.dataset.cornerToggle]));
  }
}

function toggleCornerDisplay(key) {
  if (!state.version || !['showCornerNumbers', 'showCornerCoordinates', 'showAuxiliaries'].includes(key)) return;
  setLayout({ [key]: !state.layout[key] });
  syncCornerToggles();
  if (key === 'showAuxiliaries') state.analysis?.refresh?.();
  syncShelfDetails();
  canvas.paint();
}

function closeShelfDetails() {
  const restoreFocus = byId('shelf-details-slot').contains(document.activeElement);
  toggleCornerDisplay('showCornerCoordinates');
  if (restoreFocus) document.querySelector('[data-corner-toggle="showCornerCoordinates"]')?.focus({ preventScroll: true });
}

function syncShelfDetails() {
  const slot = byId('shelf-details-slot');
  const shelf = state.selectedIds.length === 1 ? activeShelf(state.selectedIds[0]) : null;
  const show = Boolean(shelf && state.layout.showCornerCoordinates && !state.editor && !state.tool && !state.analysis);
  slot.hidden = !show;
  if (!shelf && details) {
    details.body.replaceChildren();
    details.version = null;
    details.shelf = null;
  }
  if (!show) return;
  const viewport = byId('viewport');
  if (!details) {
    const body = element('div', { className: 'shelf-details-body' });
    const panel = element('section', { className: 'floating-panel shelf-details-panel',
      'data-shelf-details': true, 'aria-label': '四角详情' },
    floatingPanelHeader('四角详情', closeShelfDetails), body);
    slot.append(panel);
    bindFloatingPanel(panel, viewport);
    details = { body };
  }
  if (details.version !== state.version || details.shelf !== shelf) {
    details.body.replaceChildren(...shelfDetails(shelf, context()));
    details.version = state.version;
    details.shelf = shelf;
  }
  constrainFloatingPanels(viewport);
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

function mapRow(map) {
  const selected = state.map?.mapId === map.mapId;
  const status = map.draftVersionId || map.currentPublishedId ? '已导入底图' : '待导入底图';
  const row = button([element('strong', {}, map.name), element('small', {}, status)],
    () => activateMap(map.mapId), {
      className: 'map-row' + (selected ? ' selected' : ''),
      'data-map-id': map.mapId, 'aria-current': selected ? 'page' : undefined,
    });
  row.addEventListener('contextmenu', event => {
    event.preventDefault();
    showObjectMenu({ surface: 'mapItem', mapId: map.mapId, trigger: row, point: [event.clientX, event.clientY] });
  });
  return row;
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
    const maps = (state.session?.maps ?? []).map(mapRow);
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
      const recognition = id === 'tool.recognition';
      const active = state.tool?.id === id || id === `analysis.${state.analysis?.tab}` ||
        (recognition && Boolean(state.recognition));
      const command = commandState(id, context());
      return button(label, () => run(id), {
        className: 'map-row' + (active ? ' selected' : ''),
        'data-recognition-trigger': recognition,
        'aria-current': active ? 'page' : undefined,
        disabled: !state.version || !handlers[id] || !command?.enabled, title: command?.reason,
      });
    })));
    if (handlers['project.backup']) panel.append(button('备份项目…', () => run('project.backup'), { className: 'side-import' }));
  } else {
    panel.append(element('small', {}, state.map?.name ?? '尚无底图'));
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
    if (!operations.length) panel.append(element('p', { className: 'muted' }, '暂无操作记录。'));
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
  syncShelfDetails();
  canvas?.paint();
}

async function useProject(session, { preferredMapId, preferredVersionId } = {}) {
  closeAnalysis();
  closeRecognition();
  closeShelfCalibration();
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
  state.layout = { ...layoutDefaults, ...(prefs.ok ? prefs.value.layout : {}) };
  if (prefs.ok) state.cornerPointsCollapsed = prefs.value.ui?.cornerPointsCollapsed === true;
  applyLayout();
  syncCornerToggles();
  save.reset();
  render();
  const selected = session.maps.find(map => map.mapId === preferredMapId);
  const first = selected ?? preferredMap(session.maps);
  if (first) await activateMap(first.mapId, selected ? preferredVersionId : undefined, { skipGuard: true });
}

async function saveProjectCopy() {
  const session = state.session;
  if (!session || !await guardLeave() || session.sessionId !== state.session?.sessionId) return;
  if (pendingMapActivation) return notify('楼层正在加载，请稍后另存为。');
  const { mapId, versionId, sessionId } = scope();
  state.savingProjectAs = true;
  updateChrome();
  try {
    if (versionId) {
      const savedView = await persistView();
      if (!savedView.ok) return notify(savedView.message, { error: true });
    }
    const picked = await request('files.pick', {
      purpose: 'project-save-as', defaultName: session.project.name + '-副本.mapproject',
    });
    if (!picked.ok) return notify(picked.message, { error: true });
    if (!picked.value) return;
    const result = await request('project.saveAs', { sessionId, token: picked.value.token });
    if (!result.ok) return notify(result.message, { error: true });
    await useProject(result.value, { preferredMapId: mapId, preferredVersionId: versionId });
    notify(`已另存为「${result.value.fileName}」`);
  } finally {
    state.savingProjectAs = false;
    updateChrome();
  }
}

function saveProjectAs() {
  pendingSaveAs ??= saveProjectCopy().finally(() => { pendingSaveAs = undefined; });
  return pendingSaveAs;
}

async function closeProject() {
  if (!await guardLeave()) return;
  flushView();
  const sessionId = state.session?.sessionId;
  if (!sessionId) return;
  const result = await request('project.close', { sessionId });
  if (!result.ok) { notify(result.message, { error: true }); return; }
  if (state.session?.sessionId !== sessionId) return;
  closeRecognition();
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

function preferredMap(maps) {
  return maps.find(map => map.draftVersionId || map.currentPublishedId) ?? maps[0];
}

function resetMap(map = null) {
  closeAnalysis();
  closeRecognition();
  closeShelfCalibration();
  Object.assign(state, { map, version: null, grid: null, selectedIds: [], selectedRegionId: null,
    focusId: null, hoveredShelfId: null, view: { ...DEFAULT_MAP_VIEW } });
  save.reset();
  setMode('select');
  updateCoordinates();
  render();
}

async function activateMap(mapId, versionId, { skipGuard = false } = {}) {
  if (!skipGuard && !await guardLeave()) return false;
  const map = state.session?.maps.find(item => item.mapId === mapId);
  if (!map) { notify('请选择当前项目中的地图。', { error: true }); return false; }
  const target = versionId ?? map.draftVersionId ?? map.currentPublishedId;
  const sessionId = state.session.sessionId;
  flushView();
  const runId = ++activation;
  if (!target) {
    resetMap(map);
    return true;
  }
  if (target !== state.version?.versionId || mapId !== state.map?.mapId) {
    closeAnalysis();
    closeShelfCalibration();
  }
  pendingMapActivation = runId;
  const [result, prefs] = await Promise.all([
    request('map.getVersion', { sessionId, mapId, versionId: target, includeGrid: true }),
    request('preferences.get', { sessionId, mapId, versionId: target }),
  ]).finally(() => { if (pendingMapActivation === runId) pendingMapActivation = undefined; });
  if (!result.ok) { if (runId === activation) notify(result.message, { error: true }); return false; }
  if (runId !== activation || state.session?.sessionId !== sessionId) return false;
  closeRecognition();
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
  state.analysis?.refresh?.();
  state.recognition?.refresh?.();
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
  const selected = [...new Set(ids)];
  if (selected.length === 1 && state.editor?.kind === 'corners' && selected[0] !== state.editor.shelfId()) {
    return switchCornerShelf(selected[0], { reveal });
  }
  state.selectedIds = selected;
  state.focusId = focusId ?? null;
  updateChrome();
  inspector?.updateSelection();
  if (reveal && focusId) inspector?.reveal(focusId);
  syncShelfDetails();
  canvas?.paint();
}

function confirmCornerSwitch(shelf) {
  return new Promise(resolve => {
    let decision;
    let modal;
    const finish = next => () => { decision = next; modal.close(); };
    modal = popups.openModal({
      title: '切换编辑书架', narrow: true,
      body: element('p', {}, '请处理当前四角修改，再切换到 ' + shelf.displayCode + '。'),
      actions: [
        button('留在当前书架', finish(null)),
        button('放弃修改并切换', finish('discard')),
        button('保存并切换', finish('save'), { className: 'primary' }),
      ],
      onClose: () => resolve(decision),
    });
  });
}

function loadCornerShelf(editor, shelfId, reveal) {
  const shelf = activeShelf(shelfId);
  if (!shelf || state.editor !== editor) return false;
  editor.loadShelf(shelf);
  editor.base = draftBase();
  editor.diagnostic('');
  const panel = byId('editor-slot').firstElementChild;
  panel.querySelector('.floating-panel-header h2').textContent = editor.title;
  panel.setAttribute('aria-label', editor.title);
  setMode('select');
  selectShelves([shelfId], shelfId, { reveal });
  canvas.frameCorners(editor.frameCorners);
  constrainFloatingPanels(byId('viewport'));
  return true;
}

async function switchCornerShelf(shelfId, { reveal = false } = {}) {
  const editor = state.editor;
  const target = activeShelf(shelfId);
  if (editor?.kind !== 'corners' || !target || editor.shelfId() === shelfId || pendingCornerSwitch) return false;
  if (save.state.phase === 'submitting') {
    notify('正在保存，请等待结果。');
    return false;
  }
  if (!editor.isDirty()) return loadCornerShelf(editor, shelfId, reveal);
  pendingCornerSwitch = true;
  try {
    const decision = await confirmCornerSwitch(target);
    if (!decision || state.editor !== editor) return false;
    if (decision === 'save' && !(await saveOpenEditor(editor))?.ok) return false;
    if (decision === 'discard') save.reset();
    return loadCornerShelf(editor, shelfId, reveal);
  } finally {
    pendingCornerSwitch = false;
  }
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
  inspector?.render();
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
  if (mode === 'fit' && state.recognition?.committing?.()) {
    notify('请等待当前操作完成。');
    return;
  }
  state.mode = mode;
  byId('viewport').dataset.mode = mode;
  for (const node of document.querySelectorAll('[data-mode]')) {
    if (node.tagName === 'BUTTON') node.setAttribute('aria-pressed', String(node.dataset.mode === mode));
  }
  const hint = byId('canvas-hint');
  hint.textContent = state.editor?.hint ?? (mode === 'fit' ? '拖出识别范围，按 Esc 取消' : '');
  hint.hidden = !hint.textContent;
}

function showObjectMenu(options) {
  const target = options.trigger ?? document.activeElement;
  const position = target?.getBoundingClientRect();
  const point = options.point ?? (position ? [position.right, position.bottom] : [innerWidth / 2, innerHeight / 2]);
  const shelf = state.version?.snapshot.shelves.find(item => item.id === options.shelfId);
  const region = options.surface === 'region' ? selectedRegion(options.regionId) : null;
  const heading = region ? [region.displayCode, region.name].filter(Boolean).join(' · ')
    : shelf && ['row', 'deletedRow'].includes(options.surface)
      ? [shelf.displayCode, shelf.businessCode].filter(Boolean).join(' · ') : undefined;
  popups.openMenu(menuCommands(context(), options), { point, trigger: target, heading });
}

function showRegionMenu(regionId, point) {
  if (!selectedRegion(regionId)) return;
  selectRegion(regionId);
  const trigger = byId('inspector-content').querySelector(`.region-card[data-region-id="${CSS.escape(regionId)}"]`);
  showObjectMenu({ surface: 'region', regionId, point, trigger });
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
  syncShelfDetails();
  canvas.paint();
  current.returnFocus()?.focus({ preventScroll: true });
}

function showEditor(editor) {
  if (state.editor || state.tool || state.recognition?.dirty?.() || state.recognition?.committing?.()) {
    return notify('请先完成当前编辑。', { error: true });
  }
  closeRecognition();
  closeAnalysis();
  closeShelfCalibration();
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
  const close = () => closeEditor({ resetSave: true });
  const submit = button(editor.submitLabel, saveEditor, { className: 'primary', disabled: editor.canConfirm?.() === false });
  if (editor.canConfirm) {
    editor.body.addEventListener('editor-validity', () => { submit.disabled = !editor.canConfirm(); });
  }
  const node = element('section', { className: 'floating-panel editor-panel' + (editor.pointsCollapsed ? ' collapsed' : ''),
    'data-editor': editor.kind,
    role: 'dialog', 'aria-label': editor.title, tabindex: '-1' },
  floatingPanelHeader(editor.title, close), element('div', { className: 'editor-body' }, editor.body, diagnostic),
  element('footer', { className: 'editor-actions' },
    button('取消', close), submit));
  const viewport = byId('viewport');
  byId('editor-slot').replaceChildren(node);
  bindFloatingPanel(node, viewport);
  viewport.dataset.drawing = String(Boolean(editor.pointer));
  syncShelfDetails();
  constrainFloatingPanels(viewport);
  node.focus({ preventScroll: true });
  setMode('select');
  if (editor.frameCorners) canvas.frameCorners(editor.frameCorners);
  updateChrome();
  canvas.paint();
}

async function approvePreview(preview, title, kind, snapshot = state.version?.snapshot) {
  const issues = describeIssues(preview.issues);
  const regions = snapshot && preview.changed && kind?.startsWith('region.')
    ? regionPreviewList(snapshot, preview.changed, kind === 'region.regroup') : null;
  const counts = preview.changed ? [
    preview.changed.shelves?.length ? `涉及 ${preview.changed.shelves.length} 架书架` : null,
    !regions && preview.changed.regions?.length ? `涉及 ${preview.changed.regions.length} 个区域` : null,
  ].filter(Boolean).join(' · ') : '';
  const numbering = preview.numberingChanges ?? [];
  const items = Array.isArray(numbering) ? numbering : (numbering.shelves ?? []);
  const changes = element('ul', { className: 'preview-list' });
  const more = button('显示下一批', () => appendChanges(), { hidden: items.length <= 20 });
  const shelfCodes = new Map(snapshot?.shelves.map(shelf => [shelf.id, shelf.displayCode]) ?? []);
  let displayed = 0;
  function appendChanges() {
    const next = items.slice(displayed, displayed + 20);
    changes.append(...next.map(item => element('li', {},
      element('strong', {}, shelfCodes.get(item.shelfId) ?? '新增'),
      element('div', {}, '修改前　', formatNumberingChange(item.before)),
      element('div', {}, '修改后　', formatNumberingChange(item.after)))));
    displayed += next.length;
    more.hidden = displayed >= items.length;
  }
  if (items.length) appendChanges();
  return ask(title, element('div', { className: 'form-stack' },
    counts ? element('p', {}, counts) : null,
    regions,
    issues ? element('p', { className: 'form-warning' }, issues) : null,
    items.length ? [element('p', {}, kind === 'region.updateBusinessCode'
      ? `${items.length} 架书架的业务编号有变化。` : `${items.length} 架的属性或点名有变化。`), changes, more] : null),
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
  const version = state.version;
  const preview = await request('draft.preview', { ...base, ...command });
  if (!preview.ok) { notify(preview.message, { error: true }); return preview; }
  const { previewId } = preview.value;
  const isCurrent = () => state.version === version && scope().sessionId === base.sessionId;
  const apply = isCurrent() && await approvePreview(preview.value, title, command.kind, version.snapshot);
  if (apply && isCurrent()) return submitMutation({ ...base, kind: command.kind, previewId });
  await request('job.cancel', { sessionId: base.sessionId, previewId });
  return { ok: false, code: 'CANCELLED' };
}

async function prepareEditor(editor) {
  const command = editor.confirm();
  if (!command || command.ok === false) {
    editor.diagnostic?.(command?.message ?? '请完成当前编辑。');
    return command;
  }
  if (editor.base.versionId !== state.version?.versionId || editor.base.expectedRevision !== state.version?.revision) {
    const message = '地图数据已变更，请重新打开编辑器。';
    editor.diagnostic?.(message);
    return { ok: false, code: 'REVISION_CONFLICT', message };
  }
  if (!editor.needsPreview?.()) return { ...editor.base, ...command };
  if (editor.previewId) void request('job.cancel', { sessionId: editor.base.sessionId, previewId: editor.previewId });
  const reply = await request('draft.preview', { ...editor.base, ...command });
  if (!reply.ok) { editor.diagnostic?.(reply.message); return reply; }
  editor.previewId = reply.value.previewId;
  const shouldAsk = ['restore', 'batch', 'region-boundary', 'regionSettings', 'regionBusinessCode'].includes(editor.kind) ||
    (reply.value.issues?.length ?? 0) > 0;
  if (shouldAsk && !await approvePreview(reply.value, '核对变更', command.kind)) {
    delete editor.previewId;
    await request('job.cancel', { sessionId: editor.base.sessionId, previewId: reply.value.previewId });
    return { ok: false, code: 'CANCELLED' };
  }
  return { ...editor.base, kind: command.kind, previewId: reply.value.previewId };
}

async function saveEditor() {
  if (!state.editor && state.tool?.save) return state.tool.save();
  if (!state.editor && (state.recognition?.dirty?.() || state.recognition?.committing?.())) {
    return state.recognition.save();
  }
  return saveOpenEditor();
}

async function saveOpenEditor(retain) {
  const current = state.editor;
  const result = await save.save();
  if (state.editor !== current) return result;
  if (result?.ok) {
    if (current && (current === retain || current.afterSave?.(result))) {
      current.base = draftBase();
      current.diagnostic('');
    } else closeEditor();
  } else if (result?.message && current) {
    current.diagnostic?.(result.message);
    if (result.code === 'INVALID_ARGUMENT' && !result.retryable) save.reset();
  }
  return result;
}

async function submitMutation(command) {
  if (state.recognition?.committing?.()) {
    const message = '请等待当前操作完成。';
    notify(message);
    return { ok: false, message };
  }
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
  syncShelfDetails();
  canvas.paint();
}

function closeTransientTools() {
  stopTool();
  closeRecognition();
  closeShelfCalibration();
}

async function guardLeave() {
  if (pendingLeave) return pendingLeave;
  if (state.savingProjectAs) {
    notify(COMMAND_REASONS.savingProjectAs);
    return false;
  }
  if (state.deletingMap || save.state.phase === 'submitting' || state.recognition?.committing?.()) {
    notify('请等待当前操作完成。');
    return false;
  }
  const current = state.editor;
  const tool = state.tool ?? state.recognition;
  if ((!current || current.dirty?.() === false) && !tool?.dirty?.()) {
    closeEditor({ resetSave: true });
    closeAnalysis();
    closeTransientTools();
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
      if (saved?.ok || saved === true) {
        result = true;
        closeTransientTools();
        close();
      } else if (dialog.panel.isConnected) {
        dialog.panel.hidden = false;
        report.textContent = saved?.message ?? '请完成当前编辑后重试。';
      }
    }, { className: 'primary' });
    dialog = popups.openModal({ title: '还有未确认编辑', body: element('div', { className: 'form-stack' },
      element('p', {}, '切换工作区之前，请处理当前编辑。'), report), narrow: true,
    actions: [button('继续编辑', close), button('取消本次编辑', () => {
      if (save.state.phase === 'submitting' || state.recognition?.committing?.()) return;
      closeEditor({ resetSave: true });
      closeTransientTools();
      result = true;
      close();
    }), submit], onClose() { resolve(completed && result); } });
  }).finally(() => { pendingLeave = undefined; });
  return pendingLeave;
}

function closeRecognition() {
  const current = state.recognition;
  if (!current) return;
  state.recognition = null;
  current.dispose();
  byId('recognition-slot').replaceChildren();
  if (state.mode === 'fit') setMode('select');
  renderSidebar();
  syncShelfDetails();
  updateChrome();
  canvas.paint();
  (current.returnFocus() ?? byId('map-canvas')).focus({ preventScroll: true });
}

async function openRecognition(target, mount) {
  if (pendingMapActivation === activation) return false;
  const current = state.recognition;
  if (current) {
    if (target?.boxCorners || target?.regionId) {
      if (current.committing()) { notify('请等待当前操作完成。'); return false; }
      current.setTarget(target);
    }
    current.panel.focus({ preventScroll: true });
    return true;
  }
  const restore = focusReturn();
  const fromSidebar = document.activeElement?.hasAttribute('data-recognition-trigger');
  if (!await guardLeave() || !state.version || pendingMapActivation === activation) return false;
  if (state.recognition) return openRecognition(target, mount);
  const viewport = byId('viewport');
  const root = byId('recognition-slot');
  const session = mount({ root, close: closeRecognition, target, workbench });
  const panel = root.firstElementChild;
  const returnFocus = () => restore() ??
    (fromSidebar ? document.querySelector('[data-recognition-trigger]') : null);
  state.recognition = { ...session, panel, returnFocus };
  if (state.mode === 'fit') setMode('select');
  bindFloatingPanel(panel, viewport);
  constrainFloatingPanels(viewport);
  renderSidebar();
  syncShelfDetails();
  updateChrome();
  canvas.paint();
  panel.focus({ preventScroll: true });
  return true;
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
  syncShelfDetails();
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
  refreshMaps, acceptImport, guardLeave, openTool, openRecognition, closeRecognition, updateView, persistView,
  setMode, selectShelves, selectRegion, switchCornerShelf, setCornerPointsCollapsed,
  applyCalibration: submitMutation, undoCalibration,
  hoverShelf, locateObject, showObjectMenu, showRegionMenu, confirmCommand, updateCoordinates, changeAuxiliary, copyText,
  locatePoint: (point, minScale) => canvas.locate(point, minScale),
  frameRecognitionCorners: corners => canvas.frameRecognitionCorners(corners),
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
  repaint: () => canvas?.paint(),
};

async function copyText(text, message = '已复制测量结果。') {
  const result = await request('clipboard.writeText', { text });
  notify(result.ok ? message : result.message, { error: !result.ok });
  return result;
}

function closeShelfCalibration() {
  const current = state.shelfCalibration;
  if (!current) return;
  state.shelfCalibration = null;
  const returnFocus = current.panel.contains(document.activeElement);
  byId('shelf-calibration-slot').replaceChildren();
  if (returnFocus) byId('map-canvas').focus({ preventScroll: true });
  canvas?.paint();
}

function openShelfCalibration({ shelfIds }) {
  if (state.tool || state.recognition?.dirty?.() || state.recognition?.committing?.()) {
    return notify('请先完成当前编辑。', { error: true });
  }
  closeAnalysis();
  closeRecognition();
  selectShelves(shelfIds);
  if (state.mode === 'fit') setMode('select');
  state.shelfCalibration ??= mountShelfCalibrationPanel({
    root: byId('shelf-calibration-slot'), workbench, close: closeShelfCalibration,
  });
  constrainFloatingPanels(byId('viewport'));
  state.shelfCalibration.panel.focus({ preventScroll: true });
  canvas.paint();
}

function undoCalibration(anchor) {
  const version = state.version;
  const cursor = version?.operationCursor;
  if (!anchor || !version || anchor.versionId !== version.versionId || anchor.revision !== version.revision ||
      anchor.operationCursor !== cursor || save.state.phase !== 'saved' ||
      version.operations?.find(operation => operation.sequence === cursor)?.kind !== 'shelf.calibrate') {
    const message = '当前操作记录已变化，无法撤销本次校准。';
    notify(message, { error: true });
    return { ok: false, message };
  }
  return submitMutation({ ...draftBase(), actionMethod: 'draft.undo' });
}

function closeAnalysis() {
  const current = state.analysis;
  if (!current) return;
  state.analysis = null;
  byId('analysis-slot').replaceChildren();
  byId('viewport').dataset.drawing = 'false';
  syncShelfDetails();
  canvas?.paint();
  current.returnFocus?.()?.focus({ preventScroll: true });
}

async function openAnalysis(tab) {
  if (state.analysis) {
    state.analysis.setTab(tab);
    setMode('select');
    renderSidebar();
    return;
  }
  if (!await guardLeave() || !state.version) return;
  const analysis = analysisSession(workbench, tab);
  analysis.returnFocus = focusReturn();
  state.analysis = analysis;
  const panel = element('section', { className: 'floating-panel analysis-panel', 'data-analysis': true,
    role: 'dialog', 'aria-label': '测量分析', tabindex: '-1' },
  floatingPanelHeader('测量分析', () => { closeAnalysis(); renderSidebar(); }),
  element('div', { className: 'editor-body' }, analysis.body));
  const viewport = byId('viewport');
  byId('analysis-slot').replaceChildren(panel);
  bindFloatingPanel(panel, viewport);
  setMode('select');
  viewport.dataset.drawing = 'true';
  constrainFloatingPanels(viewport);
  panel.focus({ preventScroll: true });
  syncShelfDetails();
  renderSidebar();
  canvas.paint();
}

async function deleteMap({ mapId }) {
  const sessionId = scope().sessionId;
  const map = state.session.maps.find(map => map.mapId === mapId);
  if (!map || !await ask('删除地图', element('p', {},
    `彻底删除「${map.name}」及其全部标注和保留数据？此操作无法撤销。`), '删除地图')) return;
  if (state.map?.mapId === mapId && state.recognition && !await guardLeave()) return;
  if (scope().sessionId !== sessionId || !commandState('map.delete', context(), { mapId }).enabled) return;
  state.deletingMap = true;
  updateChrome();
  try {
    const command = { sessionId, mapId, confirm: true, mutationId: crypto.randomUUID() };
    let result = await request('map.delete', command);
    if (result.code === 'WORKER_UNAVAILABLE') result = await request('map.delete', command);
    if (!result.ok) return notify(result.message, { error: true });
    if (scope().sessionId !== sessionId) return result;
    state.session = { ...state.session, maps: result.value.maps };
    if (state.map?.mapId === mapId) {
      ++activation;
      if (preferenceTimer) clearTimeout(preferenceTimer);
      preferenceTimer = undefined;
      const next = preferredMap(result.value.maps);
      resetMap();
      if (next) await activateMap(next.mapId, undefined, { skipGuard: true });
    }
    notify(`已删除地图「${map.name}」。`);
    return result;
  } finally {
    state.deletingMap = false;
    render();
  }
}

async function purgeShelves(kind, shelfId) {
  const one = kind === 'shelf.purge';
  const title = one ? '彻底删除书架' : '清空已删除书架';
  const shelf = state.version.snapshot.shelves.find(item => item.id === shelfId);
  const before = draftBase();
  const description = one ? `彻底删除 ${shelf?.displayCode} 及其已合并的次架？` : '彻底删除全部已删除书架及其已合并的次架？';
  if (!await ask(title, element('p', {}, description, ' 保存后可从操作记录撤销。'), one ? '彻底删除' : '清空已删除')) return;
  if (before.versionId !== scope().versionId || before.sessionId !== scope().sessionId) return;
  return submitMutation({ ...before, kind, ...(one ? { shelfId } : {}) });
}

async function changeAuxiliary(command) {
  const phase = save.state.phase;
  if (phase !== 'saved') return notify(COMMAND_REASONS[phase], { error: phase !== 'submitting' });
  const current = state.editor;
  const before = draftBase();
  const clear = command.kind === 'auxiliary.clear';
  const title = clear ? '清空全部辅助' : '删除辅助图形';
  if (!await ask(title, element('p', {}, clear ? '删除当前地图中的全部辅助图形？' : '删除选中的辅助图形？'), title)) return;
  if (before.versionId !== scope().versionId || before.sessionId !== scope().sessionId ||
      save.state.phase !== 'saved') return;
  const result = await submitMutation({ ...before, ...command });
  if (result?.ok && current && state.editor === current) {
    current.base = draftBase();
    current.refresh?.();
    canvas.paint();
  }
  return result;
}

async function duplicateShelf({ shelfId }) {
  if (state.recognition?.dirty?.()) return notify('请先完成当前编辑。', { error: true });
  const result = await submitMutation({ kind: 'shelf.duplicate', shelfId });
  if (!result.ok || result.value.versionId !== state.version?.versionId) return result;
  const copy = result.value.changed.shelves.find(shelf => shelf.id !== shelfId);
  if (copy && activeShelf(copy.id)) {
    selectShelves([copy.id], copy.id, { reveal: true });
    const rackCode = context().shelfLabels?.byShelf?.get(copy.id)?.rackCode;
    notify('已复制书架 · ' + (rackCode ?? copy.displayCode));
  }
  return result;
}

function bindCommands() {
  const actions = {
    'command.open': ({ trigger }) => popups.openPalette(trigger),
    'project.saveMenu': ({ trigger }) => showObjectMenu({ surface: 'save', trigger }),
    'project.saveAs': saveProjectAs,
    'map.import': workbench.importMap,
    'map.delete': deleteMap,
    'analysis.menu': ({ trigger }) => showObjectMenu({ surface: 'analysis', trigger }),
    'analysis.distance': () => openAnalysis('distance'),
    'analysis.area': () => openAnalysis('area'),
    'analysis.angle': () => openAnalysis('angle'),
    'auxiliary.menu': ({ trigger }) => showObjectMenu({ surface: 'auxiliary', trigger }),
    'auxiliary.point': () => showEditor(auxiliaryEditor(workbench, 'point')),
    'auxiliary.line': () => showEditor(auxiliaryEditor(workbench, 'line')),
    'auxiliary.rect': () => showEditor(auxiliaryEditor(workbench, 'rect')),
    'auxiliary.circle': () => showEditor(auxiliaryEditor(workbench, 'circle')),
    'auxiliary.clear': () => changeAuxiliary({ kind: 'auxiliary.clear' }),
    'map.fit': () => canvas.fit(),
    'map.selectionTool': () => { closeAnalysis(); setMode('select'); renderSidebar(); },
    'map.panTool': () => setMode('pan'),
    'map.copyWorldPoint': async ({ gridPoint }) => {
      const point = gridToWorld(gridPoint, state.version.parse).map(value => optionNumber(value)).join(', ');
      return copyText(point, '已复制世界坐标　' + point);
    },
    'shelf.copyBusiness': ({ shelfId }) => copyText(activeShelf(shelfId).businessCode, '已复制业务编号。'),
    'shelf.locate': ({ shelfId }) => locateObject(shelfId),
    'selection.clear': () => selectShelves([]),
    'shelf.editCorners': ({ shelfId }) => showEditor(cornerEditor(workbench, activeShelf(shelfId))),
    'shelf.calibrate': openShelfCalibration,
    'shelf.editBusiness': ({ shelfId }) => showEditor(businessEditor(workbench, activeShelf(shelfId))),
    'shelf.removeSection': ({ shelfId }) => showEditor(removeSectionEditor(workbench, activeShelf(shelfId))),
    'shelf.padSection': ({ shelfId }) => showEditor(padSectionEditor(workbench, activeShelf(shelfId))),
    'shelf.translate': ({ shelfIds }) => showEditor(translateEditor(workbench, selectedShelves(shelfIds))),
    'shelf.rotate': ({ shelfIds }) => showEditor(rotateEditor(workbench, selectedShelves(shelfIds))),
    'shelf.duplicate': duplicateShelf,
    'shelf.new': () => showEditor(newShelfEditor(workbench)),
    'shelf.newAt': ({ gridPoint }) => showEditor(newShelfEditor(workbench, gridPoint)),
    'shelf.fit': () => setMode('fit'),
    'shelf.fitAt': () => setMode('fit'),
    'shelf.batch': ({ shelfIds }) => showEditor(batchEditor(workbench, shelfIds)),
    'shelf.batchRegion': ({ shelfIds }) => showEditor(batchEditor(workbench, shelfIds, 'region')),
    'shelf.batchFace': ({ shelfIds }) => showEditor(batchEditor(workbench, shelfIds, 'face')),
    'shelf.batchFaceMode': ({ shelfIds }) => showEditor(batchEditor(workbench, shelfIds, 'faceMode')),
    'shelf.batchColumns': ({ shelfIds }) => showEditor(batchEditor(workbench, shelfIds, 'columns')),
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
    'shelf.restoreDeleted': ({ shelfId }) => workbench.openRestore(shelfId),
    'shelf.purge': ({ shelfId }) => purgeShelves('shelf.purge', shelfId),
    'shelf.clearDeleted': () => purgeShelves('shelf.clearDeleted'),
    'region.new': () => showEditor(regionBoundaryEditor(workbench)),
    'region.newAt': ({ gridPoint }) => showEditor(regionBoundaryEditor(workbench, undefined, gridPoint)),
    'region.fromSelection': ({ shelfIds }) => confirmCommand({ kind: 'region.create', shelfIds }, '由所选书架建区'),
    'region.regroup': () => confirmCommand({ kind: 'region.regroup' }, '整图重新划区'),
    'region.settings': ({ regionId }) => showEditor(regionSettingsEditor(workbench, selectedRegion(regionId))),
    'region.businessCode': ({ regionId }) => showEditor(regionBusinessCodeEditor(workbench, selectedRegion(regionId))),
    'region.boundary': ({ regionId }) => showEditor(regionBoundaryEditor(workbench, selectedRegion(regionId))),
    'region.layout': ({ regionId }) => {
      const shelves = state.version.snapshot.shelves.filter(shelf => shelf.lifecycle === 'active' && shelf.regionId === regionId);
      if (!shelves.length) return notify('当前区域没有可排布的书架。', { error: true });
      showEditor(layoutEditor(workbench, shelves, regionId));
    },
    'region.orderMenu': ({ regionId, trigger }) => showObjectMenu({ surface: 'regionOrder', regionId, trigger }),
    'region.moveUp': ({ regionId }) => confirmCommand({ kind: 'region.reorder', regionId, delta: -1 }, '调整区域顺序'),
    'region.moveDown': ({ regionId }) => confirmCommand({ kind: 'region.reorder', regionId, delta: 1 }, '调整区域顺序'),
    'region.remove': ({ regionId }) => confirmCommand({ kind: 'region.remove', regionId }, '删除区域'),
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

async function openUserManual(report) {
  const result = await request('app.openUserManual');
  if (report) report.textContent = result.ok ? '' : result.message;
  else if (!result.ok) {
    const dialog = popups.openModal({ title: '用户手册',
      body: element('p', { className: 'form-error' }, result.message), narrow: true,
      actions: [button('关闭', () => dialog.close())] });
  }
}

async function openCompanyWebsite() {
  const result = await request('app.openCompanyUrl');
  if (!result.ok) {
    const dialog = popups.openModal({ title: '访问远望谷官网', narrow: true,
      body: element('p', { className: 'form-error' }, result.message),
      actions: [button('关闭', () => dialog.close())] });
  }
}

function scaleRelationBody(relation) {
  const { resolutionM, resolutionMM, gridsPerMetre, originM, offsetM, sizeGrid, sizeM, sizeMM,
    scalePercent, screenPixelMM, scaleBar } = relation;
  const number = value => String(Number(value.toPrecision(7)));
  const dimensions = axis => `${sizeGrid[axis]} 格 · ${number(sizeM[axis])} m / ${number(sizeMM[axis])} mm`;
  const rows = [
    ['单栅格尺寸', ...resolutionM.map((value, axis) => `${number(value)} m / ${number(resolutionMM[axis])} mm`)],
    ['每米栅格数', ...gridsPerMetre.map(value => `${number(value)} 格/m`)],
    ['底图总尺寸', dimensions(0), dimensions(1)],
  ];
  const grid = element('table', { className: 'scale-relation-grid' },
    element('thead', {}, element('tr', {}, ['地图尺寸', 'X 轴', 'Y 轴']
      .map(label => element('th', { scope: 'col' }, label)))),
    element('tbody', {}, rows.map(([label, x, y]) => element('tr', {},
      element('th', { scope: 'row' }, label), element('td', {}, x), element('td', {}, y)))));
  return element('div', { className: 'form-stack' }, grid,
    element('div', { className: 'scale-formulae' },
      element('h3', {}, '坐标换算'),
      element('p', {}, '世界坐标 = 原点 + 栅格坐标 × 单栅格尺寸（X、Y 分别计算）'),
      element('p', {}, '栅格坐标 =（世界坐标 − 原点）÷ 单栅格尺寸'),
      element('p', {}, '导出坐标 = 世界坐标 + 导出偏移'),
      element('p', { className: 'muted' }, `原点（${originM.map(number).join('，')}）m · 导出偏移（${number(offsetM.x)}，${number(offsetM.y)}）m`)),
    element('div', { className: 'scale-formulae' },
      element('h3', {}, `当前视图缩放 ${Math.round(scalePercent)}%`),
      element('p', {}, `屏幕 1 px 对应横向 ${number(screenPixelMM[0])} mm，纵向 ${number(screenPixelMM[1])} mm`),
      element('p', {}, `比例尺 ${Math.round(scaleBar.pixels)} px 对应 ${number(scaleBar.metres)} m`)));
}

function openScaleDialog() {
  if (!state.version?.parse) return notify('请先导入或打开底图。');
  const relation = describeMapScaleRelation(state.version.parse, state.view, state.version.calibration);
  const dialog = popups.openModal({ title: '比例尺寸与坐标关系', body: scaleRelationBody(relation),
    actions: [button('关闭', () => dialog.close(), { className: 'primary' })] });
}

function openVersionDialog() {
  const report = element('p', { role: 'status', className: 'muted' });
  const copy = button('复制地址', async () => {
    const result = await request('clipboard.writeText', { text: REPO_GITHUB_URL });
    report.textContent = result.ok ? '已复制 GitHub 地址。' : result.message;
  });
  const open = button('在浏览器中打开', async () => {
    const result = await request('app.openRepoUrl');
    report.textContent = result.ok ? '' : result.message;
  });
  const history = element('ol', { className: 'version-history' }, VERSION_HISTORY.map(({ version, summary }) =>
    element('li', {}, element('strong', {}, version), element('p', {}, summary))));
  const body = element('div', { className: 'form-stack' },
    element('div', { className: 'version-repo' }, element('strong', {}, '项目 GitHub 地址'),
      element('code', {}, REPO_GITHUB_URL),
      element('div', { className: 'form-row' }, copy, open, button('用户手册', () => openUserManual(report))), report),
    element('h3', {}, '版本记录'), history);
  const dialog = popups.openModal({ title: '关于与版本记录', body,
    actions: [button('关闭', () => dialog.close(), { className: 'primary' })] });
}

function bindToolbarTooltip() {
  const tools = byId('canvas-tools');
  const tooltip = byId('toolbar-tooltip');
  const hide = () => { tooltip.hidden = true; };
  const show = event => {
    const hit = event.target.closest('.tool-hit');
    if (!hit) return;
    const control = hit.querySelector('button');
    const label = control.getAttribute('aria-label');
    if (!label) return;
    const reason = control.disabled ? control.dataset.toolReason : '';
    tooltip.textContent = [label, reason].filter(Boolean).join(' · ');
    tooltip.hidden = false;
    const bounds = hit.getBoundingClientRect();
    tooltip.style.left = Math.max(6, Math.min(bounds.left, innerWidth - tooltip.offsetWidth - 6)) + 'px';
    tooltip.style.top = bounds.bottom + 6 + 'px';
  };
  tools.addEventListener('pointerover', show);
  tools.addEventListener('focusin', show);
  for (const type of ['pointerout', 'focusout']) {
    tools.addEventListener(type, event => {
      const hit = event.target.closest('.tool-hit');
      if (hit && !hit.contains(event.relatedTarget)) hide();
    });
  }
  tools.addEventListener('click', hide);
  window.addEventListener('resize', hide);
}

function bindUi() {
  byId('back-to-hub').addEventListener('click', closeProject);
  byId('first-import').addEventListener('click', workbench.importMap);
  byId('app-version').addEventListener('click', openVersionDialog);
  byId('open-manual').addEventListener('click', () => openUserManual());
  byId('copyright-notice').addEventListener('click', openCompanyWebsite);
  byId('coordinate-status').addEventListener('click', openScaleDialog);
  byId('scale-bar').addEventListener('click', openScaleDialog);
  bindToolbarTooltip();
  byId('rail').addEventListener('click', event => {
    if (event.target.dataset.panel) void showSidebar(event.target.dataset.panel);
  });
  byId('toggle-sidebar').addEventListener('click', async () => {
    if (state.tool && !await guardLeave()) return;
    setLayout({ leftCollapsed: !state.layout.leftCollapsed });
  });
  byId('app').addEventListener('click', event => {
    const cornerToggle = event.target.closest('[data-corner-toggle]');
    if (cornerToggle) { toggleCornerDisplay(cornerToggle.dataset.cornerToggle); return; }
    const trigger = event.target.closest('[data-command]');
    const id = trigger?.dataset.command;
    if (id) void run(id, { trigger, shelfId: trigger.dataset.targetShelfId });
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
    if (event.key === 'Escape' && !popups.menu && !popups.hasModal && state.mode === 'fit') {
      event.preventDefault();
      setMode('select');
      return;
    }
    if (state.analysis && !popups.menu && !popups.hasModal && state.analysis.key?.(event)) {
      event.preventDefault();
      return;
    }
    handleWorkbenchKey(event, {
      run, popup: popups.menu, modal: popups.hasModal, editorActive: Boolean(state.editor),
      onEditorKey: event => state.editor?.key?.(event),
      cancelEditor: () => { closeEditor({ resetSave: true }); return true; }, getContext: context,
      getFocusedRow: event => event.target.closest?.('.shelf-row, .region-card'),
      openRowMenu: row => {
        if (row.dataset.regionId) showRegionMenu(row.dataset.regionId);
        else showObjectMenu({
          surface: row.dataset.lifecycle === 'deleted' ? 'deletedRow' : 'row', shelfId: row.dataset.shelfId, trigger: row,
        });
      },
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
  document.documentElement.dataset.platform = platform;
  if (platform !== 'darwin') {
    document.querySelector('#palette-trigger kbd').textContent = paletteTriggerShortcutLabel(platform);
  }
  const appVersion = window.mapMarker?.appVersion;
  byId('copyright-notice').textContent = COPYRIGHT_TEXT;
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
  installReplaceBasemap(workbench);
  installTools(workbench);
  installBackupDialog(workbench);
  hub = mountProjectHub(workbench);
  bindUi();
  const result = await request('project.current');
  if (result.ok && result.value?.sessionId) await useProject(result.value);
  else { render(); await hub.refresh(); }
  return workbench;
}

void start();
