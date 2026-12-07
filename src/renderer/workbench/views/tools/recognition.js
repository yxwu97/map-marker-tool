import { recognitionMethodIds, recognitionMethods } from '../../../../shared/annotations/recognition-methods.js';
import { shelfGeometry, snapShelfCorner } from '../../../../shared/annotations/index.js';
import { createViewTransform } from '../../../../shared/map/index.js';
import { hitTestCorner } from '../../../canvas/index.js';
import { button, element, field, input, select } from '../../core/dom.js';
import { constrainFloatingPanels, floatingPanelHeader } from '../../core/floating-panel.js';
import { discardPreview, draftBase, draftCommit, isCurrent, isReadOnly } from './page.js';

const ranges = [['all', '全图'], ['box', '选框'], ['region', '区域']];
const relations = [['new', '新候选'], ['match', '匹配变更'], ['same', '保持'], ['conflict', '冲突']];
const categories = [...relations, ['locate', '待核分段']];
const categoryLabel = Object.fromEntries(relations);
const colors = { new: '#75E4C2', match: '#79A8F3', same: '#9BADB7', conflict: '#F4BF74' };
const echoColors = { paired: '#75E4C2', single: '#F4BF74' };
const resultsLabel = '识别出的书架清单';
const canSelectRow = row => row.status === 'new' || row.status === 'match';
const rowCategory = row => row.adoptable === false && canSelectRow(row) ? 'locate' : row.status;

export function adoptableCandidateIds(rows) {
  return (rows ?? []).filter(row => row.adoptable !== false && canSelectRow(row)).map(row => row.id);
}

export function selectAllState(displayedRows, selected, readOnly) {
  const ids = adoptableCandidateIds(displayedRows);
  const count = ids.filter(id => selected.has(id)).length;
  return {
    checked: ids.length > 0 && count === ids.length,
    indeterminate: count > 0 && count < ids.length,
    disabled: Boolean(readOnly || !ids.length),
  };
}

function updateMethodOptions(method, range) {
  const current = method.value;
  const ids = recognitionMethodIds[range];
  method.replaceChildren(...ids.map(id => element('option', { value: id }, recognitionMethods[id].label)));
  method.value = ids.includes(current) ? current : ids[0];
}

function openMethodHelp(workbench, method) {
  const statements = [['适用场景', method.scenario], ['识别特色', method.features],
    ['建议范围', method.range], ['局限', method.limitations]];
  const body = element('dl', { className: 'recognition-method-help' },
    statements.map(([label, value]) => element('div', {}, element('dt', {}, label), element('dd', {}, value))));
  const dialog = workbench.openModal({
    title: method.label + ' · 识别方式说明', body, narrow: true,
    actions: [button('关闭说明', () => dialog.close(), { className: 'primary' })],
  });
}

function openResultHelp(workbench) {
  const statements = [
    ['新候选', '在底图中识别到新书架。核对外框后可添加到当前地图。'],
    ['匹配变更', '候选对应现有书架。勾选后用候选节点更新原架。'],
    ['保持', '现有书架与识别结果一致，无需更新。'],
    ['冲突', '候选越界、重叠或无法确认匹配目标。请定位后处理。'],
    ['待核分段', '排内回波错位或跨度存疑。可编辑节点，或核对后单独勾选。'],
    ['校验问题', '当前地图已有对象的边界、归属或几何问题。可定位查看。'],
    ['双侧回波', '两端均有双侧实测点支持，书架外框用实线显示。'],
    ['单侧回波', '至少一端仅检测到单侧回波，该端位置由其他实测点推估。'],
    ['缺测', '至少一端没有实测回波，该端外框为推估范围。'],
    ['错位或跨度存疑', '排内测点不齐或有较长未观测区间。请核对是否需要分段。'],
  ];
  const body = element('dl', { className: 'recognition-method-help' },
    statements.map(([label, detail]) => element('div', {}, element('dt', {}, label), element('dd', {}, detail))));
  const dialog = workbench.openModal({
    title: '识别结果类别说明', body, narrow: true,
    actions: [button('关闭说明', () => dialog.close(), { className: 'primary' })],
  });
}

function echoMarkers(evidence) {
  return (evidence?.stations ?? []).flatMap(station => station.points.map(point => ({
    points: [point], markers: true, close: false, stroke: echoColors[station.kind] ?? colors.new,
  })));
}

function candidatePoints(row, editedCorners) {
  return editedCorners?.get(row.id) ?? row.replacement ?? row.corners;
}

function outlineFor(row, manualSparse, focused, editedCorners, editing) {
  const stroke = colors[row.status] ?? colors.new;
  const points = candidatePoints(row, editedCorners);
  return {
    points,
    stroke: focused ? '#F8FBFC' : stroke,
    fill: (manualSparse ? stroke : colors.new) + (focused ? '44' : '25'),
    lineWidth: focused ? 3 : 2,
    dash: manualSparse && row.evidence?.kind === 'paired' ? [] : [4, 3],
    ...(editing ? { markers: true, labels: points.map((point, index) => ({ point, text: 'P' + (index + 1) })) } : {}),
  };
}

function objectShape(object) {
  return object?.cornersGrid ?? object?.boundaryGrid;
}

export function buildRecognitionOverlays({
  range, box, result, focus, selected, objects, manualSparse, editedCorners, editingRow,
}) {
  const overlays = [];
  if (range === 'box' && box) overlays.push({ points: box, stroke: colors.new, fill: '#75E4C228', dash: [5, 4] });
  for (const row of result?.rows ?? []) {
    if (row === focus || (!manualSparse && !selected.has(row.id))) continue;
    overlays.push(outlineFor(row, manualSparse, false, editedCorners));
  }
  if (focus?.corners || focus?.replacement) {
    overlays.push(outlineFor(focus, manualSparse, true, editedCorners, focus === editingRow));
    if (manualSparse) overlays.push(...echoMarkers(focus.evidence));
  }
  const issueShape = objectShape(objects?.get(focus?.objectId));
  if (issueShape) overlays.push({ points: issueShape, stroke: colors.conflict, lineWidth: 2 });
  return overlays;
}

function createNodeEditor(recognition) {
  const readout = element('strong', { className: 'recognition-node-dimensions' });
  const hint = element('small', { className: 'recognition-node-hint' });
  const reset = button('重置节点', () => recognition.resetNodes(), { 'data-recognition-reset-nodes': true });
  const finish = button('完成节点', () => recognition.finishNodeEdit(), { 'data-recognition-finish-nodes': true });
  const node = element('div', { className: 'recognition-node-editor', 'data-recognition-node-editor': true, hidden: true },
    readout, reset, finish, hint);
  return { node, readout, hint, reset };
}

function tabPanel(name, className, ...children) {
  return element('section', {
    className, id: 'recognition-pane-' + name, 'data-recognition-pane': name,
    role: 'tabpanel', 'aria-labelledby': 'recognition-tab-' + name,
  }, children);
}

function createParameters(recognition, target) {
  const range = select('识别范围', ranges, target?.boxCorners ? 'box' : target?.regionId ? 'region' : 'all');
  const region = select('识别区域', []);
  const method = select('识别方式', []);
  method.id = 'recognition-method';
  updateMethodOptions(method, range.value);
  const help = button('？', () => {
    help.focus({ preventScroll: true });
    openMethodHelp(recognition.workbench, recognitionMethods[method.value]);
  }, { className: 'tool-method-help', 'aria-haspopup': 'dialog' });
  const regionField = field('识别区域', region);
  const methodField = element('div', { className: 'field' }, element('div', { className: 'tool-method-heading' },
    element('label', { for: method.id }, '识别方式'), help), method);
  const scopeInfo = element('p', { className: 'tool-preview-note' });
  const rebox = button('重新框选', () => recognition.startBox(), { 'data-recognition-rebox': true });
  const boxControls = element('div', { className: 'recognition-box-controls' }, scopeInfo, rebox);
  const run = button('运行识别与校验', () => recognition.detect());
  const cancel = button('取消识别', () => recognition.cancelWork());
  const progress = element('progress', { max: 1, value: 0, 'aria-label': '识别进度', hidden: true });
  const status = element('p', { className: 'tool-preview-note', role: 'status' });
  for (const control of [range, region, method]) {
    control.addEventListener('change', () => recognition.changeParameters(control === range));
  }
  const panel = tabPanel('params', 'recognition-parameters', field('识别范围', range), regionField, methodField,
    boxControls, element('div', { className: 'tool-recognition-actions' }, run, cancel), progress, status);
  return { panel, range, region, method, help, regionField, scopeInfo, rebox, boxControls, run, cancel, progress, status };
}

function createResults(recognition) {
  const selectAll = input('全选可采用候选', { type: 'checkbox', 'data-recognition-select-all': true, disabled: true });
  const filter = select('候选类别', [['all', '全部候选'], ...categories, ['issues', '校验问题']], 'all');
  const help = button('？', () => {
    help.focus({ preventScroll: true });
    openResultHelp(recognition.workbench);
  }, { className: 'tool-method-help', 'data-recognition-result-help': true,
    'aria-label': '识别结果类别说明', 'aria-haspopup': 'dialog' });
  const toolbar = element('div', { className: 'tool-result-heading' },
    element('label', { className: 'tool-check' }, selectAll, '全选'), filter, help);
  const count = element('p', { className: 'tool-preview-note', 'aria-live': 'polite' });
  const rows = element('div', { className: 'tool-result-rows' });
  const empty = element('p', { className: 'tool-preview-note' }, '运行识别后查看书架清单。');
  selectAll.addEventListener('change', () => recognition.toggleAll());
  filter.addEventListener('change', () => recognition.renderResults());
  const nodeEditor = createNodeEditor(recognition);
  const panel = tabPanel('results', 'tool-recognition-results', toolbar, count, nodeEditor.node, rows, empty);
  return { panel, toolbar, count, filter, selectAll, rows, empty, nodeEditor };
}

function createTabs(recognition) {
  const tabs = {};
  for (const [name, label] of [['params', '操作参数'], ['results', resultsLabel]]) {
    tabs[name] = button(label, () => recognition.showTab(name), {
      id: 'recognition-tab-' + name, 'data-recognition-tab': name, role: 'tab', 'aria-controls': 'recognition-pane-' + name,
    });
    tabs[name].addEventListener('keydown', event => {
      const other = name === 'params' ? 'results' : 'params';
      const next = { ArrowLeft: other, ArrowRight: other, Home: 'params', End: 'results' }[event.key];
      if (!next) return;
      event.preventDefault();
      recognition.showTab(next);
      tabs[next].focus();
    });
  }
  return { tabs, node: element('div', { className: 'recognition-tabs', role: 'tablist', 'aria-label': '识别面板' },
    tabs.params, tabs.results) };
}

function createFooter(recognition, close) {
  const feedback = element('p', { className: 'tool-feedback', role: 'status' });
  const cancel = button('取消', () => { if (!recognition.committing) close(); });
  const apply = button('应用选中候选', () => recognition.applyIds([...recognition.selected]), {
    className: 'tool-apply', 'data-recognition-apply': 'selected',
  });
  const all = button('全部应用', () => recognition.applyIds(recognition.adoptableIds), {
    className: 'primary tool-apply-all', 'data-recognition-apply': 'all',
  });
  const node = element('footer', { className: 'recognition-footer' }, feedback,
    element('div', { className: 'recognition-footer-actions' }, cancel, apply, all));
  return { node, feedback, cancel, apply, all };
}

class RecognitionPanel {
  constructor(options) {
    const { workbench, context, target, root, close } = options;
    Object.assign(this, { workbench, context, close });
    this.viewport = root.closest('#viewport');
    this.selected = new Set();
    this.adoptableIds = [];
    this.displayed = [];
    this.checkboxes = new Map();
    this.editedCorners = new Map();
    this.editButtons = new Map();
    this.editedBadges = new Map();
    this.committing = false;
    this.box = target?.boxCorners ?? null;
    this.readOnly = Boolean(isReadOnly(context));
    this.params = createParameters(this, target);
    this.results = createResults(this);
    this.footer = createFooter(this, close);
    const { tabs, node: tabBar } = createTabs(this);
    this.tabs = tabs;
    this.header = floatingPanelHeader('识别与校验', () => void workbench.guardLeave());
    this.commit = draftCommit(options, {
      report: (message, tone) => this.report(message, tone),
      setCommitting: value => {
        this.committing = value;
        if (!this.disposed) this.renderControls();
      },
    });
    this.setSnapshot(context.snapshot, target?.regionId ?? context.selectedRegionId);
    this.panel = element('section', {
      className: 'floating-panel recognition-panel', 'data-recognition': true,
      role: 'dialog', 'aria-label': '识别与校验', tabindex: -1,
    }, this.header, tabBar, this.params.panel, this.results.panel, this.footer.node);
    root.replaceChildren(this.panel);
    this.showTab('params');
    this.report(this.readOnly ? '当前版本只读，可查看工具参数。' : '', 'warning');
    this.renderResults();
    this.renderControls();
  }

  showTab(name) {
    for (const [key, tab] of Object.entries(this.tabs)) {
      const active = name === key;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      this[key].panel.hidden = !active;
    }
    if (name !== 'results') this.cancelPointer();
    constrainFloatingPanels(this.viewport);
  }

  report(message, tone = 'neutral') {
    if (this.disposed) return;
    this.footer.feedback.textContent = message ?? '';
    this.footer.feedback.title = message ?? '';
    this.footer.feedback.dataset.tone = tone;
    constrainFloatingPanels(this.viewport);
  }

  setSnapshot(snapshot, preferredRegion) {
    const { region } = this.params;
    const regions = snapshot.regions;
    const current = preferredRegion ?? region.value;
    this.objects = new Map();
    for (const item of snapshot.shelves) this.objects.set(item.id, item);
    for (const item of regions) this.objects.set(item.id, item);
    region.replaceChildren(...regions.map(item => element('option', { value: item.id }, item.displayCode + ' ' + item.name)));
    if (!regions.length) region.append(element('option', { value: '' }, '没有已标注区域'));
    region.value = regions.some(item => item.id === current) ? current : regions[0]?.id ?? '';
  }

  renderControls() {
    const { range, region, method, help, regionField, scopeInfo, boxControls, run, cancel, rebox, progress } = this.params;
    const locked = this.readOnly || this.committing;
    const boxed = range.value === 'box';
    range.disabled = locked;
    region.disabled = locked || !region.value;
    method.disabled = locked || range.value === 'all';
    help.setAttribute('aria-label', recognitionMethods[method.value].label + '方式说明');
    regionField.hidden = range.value !== 'region';
    boxControls.hidden = !boxed;
    scopeInfo.textContent = this.box ? '已框选识别范围。' : '在地图上拖拽框选识别范围。';
    run.disabled = Boolean(locked || this.controller || (boxed && !this.box) || (range.value === 'region' && !region.value));
    rebox.disabled = locked;
    cancel.disabled = !this.controller;
    progress.hidden = !this.controller;
    this.header.querySelector('button').disabled = Boolean(this.committing);
    this.footer.cancel.disabled = Boolean(this.committing);
    this.results.panel.inert = Boolean(this.committing);
    this.syncSelection();
    constrainFloatingPanels(this.viewport);
  }

  renderResults() {
    const { toolbar, count, filter, rows, empty } = this.results;
    const result = this.result;
    this.tabs.results.textContent = result ? resultsLabel + ' (' + result.rows.length + ')' : resultsLabel;
    toolbar.hidden = count.hidden = rows.hidden = !result;
    empty.hidden = Boolean(result);
    const issues = filter.value === 'issues';
    const candidates = result?.rows ?? [];
    this.displayed = issues ? result?.issues ?? [] : filter.value === 'all' ? candidates
      : candidates.filter(row => rowCategory(row) === filter.value);
    this.checkboxes.clear();
    this.editButtons.clear();
    this.editedBadges.clear();
    const list = document.createDocumentFragment();
    for (const item of this.displayed) list.append(issues ? this.issueRow(item) : this.candidateRow(item));
    if (result && !this.displayed.length) list.append(element('p', { className: 'tool-preview-note' }, '此类别没有结果。'));
    rows.replaceChildren(list);
    rows.scrollTop = 0;
    this.syncSelection();
    constrainFloatingPanels(this.viewport);
  }

  syncSelection() {
    const { count, selectAll } = this.results;
    Object.assign(selectAll, selectAllState(this.displayed, this.selected, this.readOnly || this.committing));
    count.textContent = this.result ? this.summary + '　已选 ' + this.selected.size : '';
    const locked = this.readOnly || this.committing;
    this.footer.apply.disabled = Boolean(locked || !this.selected.size);
    this.footer.all.disabled = Boolean(locked || !this.adoptableIds.length);
    this.workbench.repaint();
  }

  toggleAll() {
    if (this.results.selectAll.disabled) return;
    const checked = this.results.selectAll.checked;
    for (const id of adoptableCandidateIds(this.displayed)) {
      this.checkboxes.get(id).checked = checked;
      if (checked) this.selected.add(id);
      else this.selected.delete(id);
    }
    this.syncSelection();
  }

  issueRow(issue) {
    const object = this.objects.get(issue.objectId);
    return element('div', { className: 'tool-result-row' },
      element('strong', { className: 'tool-warning' }, issue.severity === 'error' ? '错误' : '提示'),
      element('span', {}, (object?.displayCode ? object.displayCode + ' · ' : '') + issue.message),
      button('定位', () => this.focusItem(issue), { disabled: !objectShape(object)?.length }));
  }

  candidateRow(row) {
    const label = [row.targetDisplayCode ?? row.candidateId ?? '候选 ' + row.id, row.targetBusinessCode]
      .filter(Boolean).join(' · ');
    const adoptable = canSelectRow(row);
    const check = input('选择 ' + label, { type: 'checkbox', disabled: !adoptable || this.readOnly });
    check.checked = this.selected.has(row.id);
    if (adoptable) this.checkboxes.set(row.id, check);
    check.addEventListener('change', () => {
      if (check.disabled || this.committing) return;
      if (check.checked) this.selected.add(row.id);
      else this.selected.delete(row.id);
      this.syncSelection();
    });
    const restore = row.restoreKind && button(row.restoreKind === 'shelf.restore' ? '恢复已删除' : '恢复已合并', async () => {
      if (await this.workbench.guardLeave() && isCurrent(this.workbench, this.context)) this.workbench.openRestore(row.targetId);
    });
    const edit = adoptable && !this.readOnly && button('编辑节点', () => this.startNodeEdit(row),
      { 'data-recognition-edit-nodes': true });
    const badge = edit && element('small', { className: 'tool-node-edited',
      'data-recognition-node-edited': true, hidden: !this.editedCorners.has(row.id) }, '已改点');
    if (edit) {
      this.editButtons.set(row.id, edit);
      this.editedBadges.set(row.id, badge);
    }
    return element('div', { className: 'tool-result-row', 'data-candidate-id': row.id },
      check, element('strong', { className: 'tool-result-category ' + row.status }, categoryLabel[row.status]),
      element('span', {}, label, row.evidence?.summary ? element('small', { className: 'tool-echo-evidence' }, row.evidence.summary) : null,
        rowCategory(row) === 'locate' ? element('small', {}, '待核分段') : null,
        row.message ? element('small', {}, row.message) : null, badge),
      button('定位', () => this.focusItem(row)), edit, restore);
  }

  focusItem(item) {
    if (this.editingRow && this.editingRow !== item) this.finishNodeEdit(false);
    this.focus = item;
    const shape = candidatePoints(item, this.editedCorners) ?? objectShape(this.objects.get(item.objectId));
    if (this.editingRow === item && shape?.length === 4) {
      this.workbench.frameRecognitionCorners(shape);
    } else if (shape?.length) {
      const count = shape.length;
      const point = shape.reduce(([x, y], [u, v]) => [x + u / count, y + v / count], [0, 0]);
      this.workbench.locatePoint(point, 1);
    }
    this.workbench.repaint();
  }

  overlays() {
    const { range, method } = this.params;
    const { box, result, focus, selected, objects, editedCorners } = this;
    const editingRow = this.editingNodes() ? this.editingRow : null;
    return [...buildRecognitionOverlays({ range: range.value, box, result, focus, selected, objects, editedCorners,
      editingRow, manualSparse: method.value === 'sparse-pairs' }), ...this.nodeGuides(editingRow)];
  }

  nodeGuides(row) {
    if (!row) return [];
    const points = candidatePoints(row, this.editedCorners);
    return [
      ...(this.snap?.guides ?? []).map(guide => ({ ...guide, close: false, stroke: '#63B3ED', dash: [5, 3] })),
      { snapPoint: points[this.activeCorner], rightAngles: this.snap?.rightAngles, stroke: '#FFD15C' },
    ];
  }

  editingNodes() {
    return Boolean(this.editingRow && !this.results.panel.hidden && !this.committing && !this.disposed);
  }

  startNodeEdit(row) {
    if (this.readOnly || this.committing || !canSelectRow(row) || !this.result?.rows.includes(row)) return;
    this.editingRow = row;
    this.activeCorner = 0;
    this.selected.add(row.id);
    const checkbox = this.checkboxes.get(row.id);
    if (checkbox) checkbox.checked = true;
    this.cancelPointer();
    this.syncSelection();
    this.report('');
    this.focusItem(row);
  }

  refreshNodeEditor() {
    const { node, readout, hint, reset } = this.results.nodeEditor;
    const row = this.editingRow;
    node.hidden = !row;
    if (!row) return;
    const points = candidatePoints(row, this.editedCorners);
    const { length, depth } = shelfGeometry(points, ...this.context.parse.resolutionM);
    readout.textContent = `宽 ${Math.round(depth * 1000)} mm · 长 ${Math.round(length * 1000)} mm`;
    hint.textContent = this.snap?.labels.join(' · ') || '拖动地图上的四个节点，按住 Alt 暂停吸附。';
    reset.disabled = !this.editedCorners.has(row.id);
  }

  finishNodeEdit(restoreFocus = true) {
    const row = this.editingRow;
    this.editingRow = null;
    this.cancelPointer();
    constrainFloatingPanels(this.viewport);
    if (restoreFocus && row) (this.editButtons.get(row.id) ?? this.results.filter).focus({ preventScroll: true });
  }

  setNodeCorners(row, corners) {
    const original = candidatePoints(row);
    const edited = corners && corners.some((point, index) => point.some((coordinate, axis) =>
      coordinate !== original[index][axis]));
    if (edited) this.editedCorners.set(row.id, corners);
    else this.editedCorners.delete(row.id);
    const badge = this.editedBadges.get(row.id);
    if (badge) badge.hidden = !edited;
    this.refreshNodeEditor();
    this.workbench.repaint();
  }

  resetNodes() {
    if (!this.editingNodes()) return;
    this.cancelPointer();
    this.setNodeCorners(this.editingRow);
    this.report('');
  }

  moveNode(location, view) {
    const row = this.editingRow;
    const points = candidatePoints(row, this.editedCorners);
    const { parse, snapshot, layout } = this.workbench.context();
    const { index } = this.drag;
    this.snap = snapShelfCorner(index, points, {
      gridXY: location.gridXY, parse, transform: createViewTransform(parse, view), snapshot,
      shelfId: row.targetId, regionId: this.regionId(), showAuxiliaries: layout.showAuxiliaries, altKey: location.altKey,
    });
    this.setNodeCorners(row, points.map((point, cornerIndex) => cornerIndex === index ? this.snap.gridXY : point));
  }

  pointer(stage, location, screen, view) {
    if (!this.editingNodes()) return false;
    if (stage === 'down') {
      const hit = hitTestCorner(screen, {
        parse: this.context.parse, view, corners: candidatePoints(this.editingRow, this.editedCorners),
      });
      if (!hit) return false;
      this.activeCorner = hit.index;
      this.drag = { index: hit.index, screen, moved: false };
      this.report('');
      this.workbench.repaint();
    } else if (this.drag) {
      this.drag.moved ||= screen.some((value, axis) => value !== this.drag.screen[axis]);
      if (location.inside && this.drag.moved && (stage === 'move' || stage === 'up')) this.moveNode(location, view);
      if (stage === 'up') this.cancelPointer();
    }
    return true;
  }

  cancelPointer() {
    this.drag = null;
    this.snap = null;
    this.refreshNodeEditor();
    this.workbench.repaint();
  }

  regionId() {
    const { range, region } = this.params;
    return range.value === 'region' ? (region.value || null) : undefined;
  }

  startBox() {
    if (this.readOnly || this.committing) return;
    this.box = null;
    this.invalidate();
    this.report('');
    this.workbench.setMode('fit');
    this.viewport.querySelector('#map-canvas').focus({ preventScroll: true });
    this.renderControls();
  }

  leaveBoxMode() {
    if (this.workbench.context().mode === 'fit') this.workbench.setMode('select');
  }

  changeParameters(rangeChanged) {
    if (this.committing || this.readOnly) return;
    const { range, method } = this.params;
    if (rangeChanged) updateMethodOptions(method, range.value);
    if (rangeChanged && range.value === 'box' && !this.box) return this.startBox();
    this.invalidate();
    this.report('');
    this.renderControls();
    if (range.value !== 'box') this.leaveBoxMode();
  }

  setTarget({ boxCorners, regionId }) {
    if (this.committing) return;
    const { range, method, region } = this.params;
    if (boxCorners) {
      this.box = boxCorners;
      range.value = 'box';
    } else if (regionId) {
      region.value = regionId;
      range.value = 'region';
    }
    this.leaveBoxMode();
    updateMethodOptions(method, range.value);
    this.invalidate();
    if (!this.readOnly) this.report('');
    this.showTab('params');
    this.renderControls();
  }

  refresh() {
    if (!isCurrent(this.workbench, this.context)) return;
    const { revision, snapshot } = this.workbench.context();
    if (revision === this.context.revision) return;
    Object.assign(this.context, { revision, snapshot });
    this.setSnapshot(snapshot);
    this.invalidate();
    if (!this.committing) this.report('地图数据已更新，请重新运行识别。');
    this.renderControls();
  }

  abortWork() {
    const active = this.controller;
    this.controller = undefined;
    active?.abort();
  }

  cancelWork() {
    this.abortWork();
    this.params.status.textContent = '已取消识别。';
    this.report('作业已取消，未写入当前地图。');
    this.renderControls();
  }

  invalidate() {
    this.abortWork();
    discardPreview(this.workbench, this.context, this.result?.previewId);
    this.result = undefined;
    this.focus = undefined;
    this.editingRow = null;
    this.editedCorners.clear();
    this.cancelPointer();
    this.adoptableIds = [];
    this.selected.clear();
    this.params.status.textContent = '';
    this.renderResults();
  }

  acceptResult(result) {
    this.result = result;
    this.adoptableIds = adoptableCandidateIds(result.rows);
    const totals = new Map();
    for (const row of result.rows) {
      const category = rowCategory(row);
      totals.set(category, (totals.get(category) ?? 0) + 1);
    }
    this.summary = ['全部 ' + result.rows.length, ...categories.map(([id, label]) => label + ' ' + (totals.get(id) ?? 0)),
      '校验问题 ' + result.issues.length].join('　');
    this.results.filter.value = 'all';
    this.params.status.textContent = '识别完成。';
    const focusWasInParams = this.params.panel.contains(document.activeElement);
    this.showTab('results');
    this.renderResults();
    if (focusWasInParams) this.tabs.results.focus({ preventScroll: true });
  }

  async detect() {
    const { run, range, method, region, progress, status } = this.params;
    if (run.disabled || this.workbench.context().mode === 'fit') return;
    this.invalidate();
    progress.value = 0;
    status.textContent = '正在提交识别任务…';
    this.report('');
    const active = new AbortController();
    this.controller = active;
    this.renderControls();
    const params = { ...draftBase(this.context), range: range.value, methodId: method.value };
    if (range.value === 'region') params.regionId = region.value;
    if (range.value === 'box') params.boxCorners = this.box;
    const response = await this.workbench.waitJob('tools.prepareRecognition', params, {
      signal: active.signal,
      onProgress: event => {
        if (this.controller !== active) return;
        progress.value = Number.isFinite(event.progress) ? Math.max(0, Math.min(1, event.progress)) : 0;
        status.textContent = '后台识别进行中 · ' + Math.round(progress.value * 100) + '%';
      },
    });
    if (this.controller !== active || !isCurrent(this.workbench, this.context)) {
      discardPreview(this.workbench, this.context, response.value?.previewId);
      return;
    }
    this.controller = undefined;
    if (response.ok) this.acceptResult(response.value);
    else {
      status.textContent = '';
      this.report(response.message, 'error');
    }
    this.renderControls();
  }

  async applyIds(ids) {
    if (this.committing) return { ok: false, message: '请等待当前操作完成。' };
    if (this.readOnly || !this.result || !ids.length) {
      const message = '请选择要应用的新候选或匹配变更。';
      this.report(message, 'error');
      return { ok: false, message };
    }
    const editedCorners = Object.fromEntries(ids.filter(id => this.editedCorners.has(id)).map(id => [id, this.editedCorners.get(id)]));
    const reply = await this.commit('tools.applyRecognition', {
      previewId: this.result.previewId, selectedIds: ids, ...(Object.keys(editedCorners).length ? { editedCorners } : {}),
    });
    if (reply.ok && !this.disposed) {
      this.result = undefined;
      this.close();
      this.workbench.notify('已应用所选识别候选，可撤销本次变更。');
    }
    return reply;
  }

  dispose() {
    this.disposed = true;
    this.abortWork();
    discardPreview(this.workbench, this.context, this.result?.previewId);
  }
}

export function mountRecognition(options) {
  const recognition = new RecognitionPanel(options);
  return {
    dirty: () => recognition.selected.size > 0,
    committing: () => Boolean(recognition.committing),
    save: () => recognition.applyIds([...recognition.selected]),
    setTarget: target => recognition.setTarget(target),
    refresh: () => recognition.refresh(),
    overlays: () => recognition.overlays(),
    editingNodes: () => recognition.editingNodes(),
    pointer: (...event) => recognition.pointer(...event),
    cancelPointer: () => recognition.cancelPointer(),
    regionId: () => recognition.regionId(),
    dispose: () => recognition.dispose(),
  };
}
