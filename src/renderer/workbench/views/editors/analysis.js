import {
  collectSnapCandidates, measureCircleArea, measureLinesAngle, measureLineToLine, measurePointDistance,
  measurePointToLine, measurePolygonArea, mid2, projectPointToLine, snapMapEdge, snapMapPoint,
} from '../../../../shared/annotations/index.js';
import { createViewTransform } from '../../../../shared/map/index.js';
import { hitTestAuxiliary, hitTestMap } from '../../../canvas/index.js';
import { button, element, field, select } from '../../core/dom.js';

const tabs = [
  ['distance', '距离测量'],
  ['area', '面积测量'],
  ['angle', '角度测量'],
];
const modes = {
  distance: [['points', '两点距离'], ['point-line', '点到线（或边）'], ['lines', '线与线（或边）']],
  area: [['object', '选择区域或图形'], ['polygon', '逐点划区域'], ['rectangle', '拖拽矩形']],
  angle: [['edges', '选取两条边'], ['points', '临时定线（两点一线）']],
};
const ink = '#FFD47A';
const edgeInk = '#8AD9FF';
const caution = '#FF987D';
const format = (value, unit) => value.toFixed(unit === '°' ? 2 : 3) + (unit === '°' ? unit : ' ' + unit);
const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];
const line = (startGrid, endGrid, label = '临时线') => ({ startGrid, endGrid, label });
const path = (points, stroke = ink, style = {}) => ({ points, stroke, close: false, ...style });
const edgePath = edge => path([edge.startGrid, edge.endGrid], edgeInk, { markers: true });
const labelAt = (point, text) => ({ point, text, color: ink });
const labelOverlay = (point, text) => ({ labels: [labelAt(point, text)] });

function distanceRecord([a, b], parse, offsetM) {
  const { dxM, dyM, distanceM } = measurePointDistance(a, b, parse, offsetM);
  const title = '两点距离 ' + format(distanceM, 'm');
  return {
    title, details: `ΔX ${format(dxM, 'm')} · ΔY ${format(dyM, 'm')}`,
    overlays: [path([a, b], ink, { markers: true, labels: [labelAt(mid2(a, b), title)] })],
  };
}

function perpendicularRecord(point, edge, parse, offsetM) {
  const result = measurePointToLine(point, edge, parse, offsetM);
  if (!result) return null;
  const { footGrid, closestGrid, perpendicularM, onSegment, segmentDistanceM } = result;
  const title = '垂直距离 ' + format(perpendicularM, 'm');
  const direction = result.t >= 0.5 ? edge.startGrid : edge.endGrid;
  const overlays = [edgePath(edge), path([point, footGrid], ink, {
    markers: true, labels: [labelAt(mid2(point, footGrid), title)],
    rightAngles: [{ vertexGrid: footGrid, directionPoints: [point, direction] }],
  })];
  if (!onSegment) overlays.push(path([closestGrid, footGrid], edgeInk, { dash: [4, 3] }),
    path([point, closestGrid], ink, { dash: [2, 4] }));
  return {
    title, details: onSegment ? '垂足在线段上' : '垂足在延长线上 · 到线段 ' + format(segmentDistanceM, 'm'),
    overlays,
  };
}

function linesDistanceRecord([a, b], parse, offsetM) {
  const result = measureLineToLine(a, b, parse, offsetM);
  if (!result) return null;
  const { intersectionGrid, minDistanceM, closestGrid, perpendicularGrid, perpendicularM,
    nearParallel, referencePerpendicularM } = result;
  const title = '最短距离 ' + format(minDistanceM, 'm');
  const overlays = [edgePath(a), edgePath(b)];
  let details = '';
  if (intersectionGrid) {
    details = '两线段相交或重合';
    overlays.push({ ...labelOverlay(intersectionGrid, title), stroke: ink, snapPoint: intersectionGrid });
  } else {
    const pairs = perpendicularGrid && Math.abs(minDistanceM - perpendicularM) < 1e-9 ? perpendicularGrid : closestGrid;
    overlays.push(path(pairs, ink, { markers: true, labels: [labelAt(mid2(...pairs), title)] }));
    if (perpendicularGrid && pairs !== perpendicularGrid) overlays.push(path(perpendicularGrid, ink, { dash: [4, 3] }));
    if (perpendicularM !== null) details = '平行净距 ' + format(perpendicularM, 'm');
    else if (nearParallel) details = '近似平行 · 参考垂距 ' + format(referencePerpendicularM, 'm');
  }
  return { title, details, overlays };
}

function linesAngleRecord([a, b], parse) {
  const result = measureLinesAngle(a, b, parse);
  if (!result) return null;
  const { angleDeg, supplementDeg, intersectionGrid, arc } = result;
  const title = '夹角 ' + format(angleDeg, '°');
  const overlays = [edgePath(a), edgePath(b)];
  if (intersectionGrid) {
    for (const edge of [a, b]) {
      const location = projectPointToLine(intersectionGrid, edge.startGrid, edge.endGrid, parse);
      if (location && !location.onSegment) overlays.push(path([location.closestGrid, intersectionGrid], edgeInk, { dash: [4, 3] }));
    }
    overlays.push({ ...labelOverlay(intersectionGrid, title), stroke: ink, arcs: [arc], snapPoint: intersectionGrid });
  } else {
    overlays.push(labelOverlay(mid2(a.startGrid, a.endGrid), title));
  }
  return { title, details: '补角 ' + format(supplementDeg, '°'), overlays };
}

function areaRecord(shape, parse) {
  const { points, circle, name } = shape;
  const area = circle ? measureCircleArea(circle.centerGrid, circle.radiusM) : measurePolygonArea(points, parse);
  if (!area) return null;
  const title = '面积 ' + format(area.areaM2, 'm²');
  const point = circle?.centerGrid ?? points[0];
  return {
    title, details: [name, '周长 ' + format(area.perimeterM, 'm')].filter(Boolean).join(' · '),
    overlays: [{ stroke: ink, points, close: true, fill: '#FFD47A24', circles: circle ? [circle] : [],
      labels: [labelAt(point, title)] }],
  };
}

function currentMode(state) { return state.controls.mode.value; }

function instruction(state) {
  const mode = currentMode(state);
  if (state.tab === 'area') {
    if (mode === 'object') return '点击地图对象，或从列表选取后固定面积。';
    if (mode === 'rectangle') return '沿矩形对角线拖拽，松开固定面积。';
    return `已选 ${state.points.length} 个顶点。点击首点、按 Enter 或点击「固定面积」闭合。`;
  }
  if (state.tab === 'distance' && mode === 'points') return state.points.length ? '点击终点。' : '点击起点。';
  if (state.tab === 'distance' && mode === 'point-line') return state.points.length ? '指向一条边或线，再点击固定。' : '点击要测量的点。';
  const step = state.edges.length ? '第二条线' : '第一条线';
  return state.points.length ? `点击${step}的终点。` :
    mode === 'points' ? `点击${step}的起点。` : `选取${step}，也可在空白处点击两点临时定线。`;
}

function renderReadout(state) {
  const { readout, finish, undo, hint, diagnostic, snapNote } = state.controls;
  const active = state.preview?.record;
  const value = active ? [active.title, active.details].filter(Boolean).join(' · ') : '等待拾取';
  if (readout.textContent !== value) readout.textContent = value;
  const text = instruction(state);
  if (hint.textContent !== text) hint.textContent = text;
  const issue = state.error || state.preview?.error || '';
  if (diagnostic.textContent !== issue) diagnostic.textContent = issue;
  const snapped = state.preview?.snap?.label ?? '';
  if (snapNote.textContent !== snapped) snapNote.textContent = snapped;
  const polygon = state.tab === 'area' && currentMode(state) === 'polygon';
  const object = state.tab === 'area' && currentMode(state) === 'object';
  finish.hidden = !(polygon || object);
  finish.disabled = polygon ? state.points.length < 3 : !state.objects.has(state.controls.object.value);
  undo.hidden = !polygon;
  undo.disabled = !state.points.length;
  state.app.repaint();
}

function renderRecords(state) {
  const { records, clear } = state.controls;
  records.replaceChildren(...state.records.map(({ id, title, details }) => {
    const text = [title, details].filter(Boolean).join(' · ');
    const copy = button('复制', () => void state.app.copyText(text), {
      'data-measurement-action': 'copy', 'aria-label': '复制测量记录',
    });
    const remove = button('移除', () => {
      state.records = state.records.filter(record => record.id !== id);
      renderRecords(state);
    }, { 'data-measurement-action': 'remove', 'aria-label': '移除测量记录' });
    return element('li', { 'data-measurement-record': id },
      element('div', {}, element('strong', {}, title), details && element('small', {}, details)),
      element('div', { className: 'form-row' }, copy, remove));
  }));
  clear.disabled = !state.records.length;
  state.app.repaint();
}

function resetPick(state, render = true) {
  Object.assign(state, { points: [], edges: [], anchor: null, preview: null, error: '' });
  state.controls.object.value = '';
  if (render) renderReadout(state);
}

function fixRecord(state, record) {
  if (!record) return;
  state.records.push({ ...record, id: ++state.sequence });
  resetPick(state);
  renderRecords(state);
}

function undoPoint(state) {
  state.points.pop();
  state.preview = null;
  state.error = '';
  renderReadout(state);
}

function areaObjects(snapshot, showAuxiliaries, shelfLabels) {
  const objects = new Map();
  for (const region of snapshot.regions) {
    objects.set('region:' + region.id, { points: region.boundaryGrid, name: `${region.displayCode} ${region.name}` });
  }
  for (const shelf of snapshot.shelves) {
    if (shelf.lifecycle !== 'active') continue;
    const rack = shelfLabels?.byShelf.get(shelf.id)?.rackCode;
    objects.set('shelf:' + shelf.id, { points: shelf.cornersGrid, name: `${shelf.displayCode}${rack ? ' ' + rack : ' 书架'}` });
  }
  if (showAuxiliaries) {
    for (const item of snapshot.auxiliaries ?? []) {
      if (item.kind === 'rect') objects.set('auxiliary:' + item.id, { points: item.cornersGrid, name: item.displayCode + ' 辅助矩形' });
      if (item.kind === 'circle') objects.set('auxiliary:' + item.id, { circle: item, name: item.displayCode + ' 辅助圆' });
    }
  }
  return objects;
}

function refreshSources(state, context = state.app.context()) {
  const { snapshot, parse, layout, shelfLabels } = context;
  const showAuxiliaries = layout.showAuxiliaries !== false;
  if (state.snapshot === snapshot && state.showAuxiliaries === showAuxiliaries) return showAuxiliaries;
  state.snapshot = snapshot;
  state.showAuxiliaries = showAuxiliaries;
  state.preview = null;
  state.candidates = collectSnapCandidates(snapshot, parse, { showAuxiliaries });
  state.objects = areaObjects(snapshot, showAuxiliaries, shelfLabels);
  const { object } = state.controls;
  const selected = object.value;
  object.replaceChildren(element('option', { value: '' }, '选择地图对象'),
    ...Array.from(state.objects, ([value, shape]) => element('option', { value }, shape.name)));
  object.value = state.objects.has(selected) ? selected : '';
  return showAuxiliaries;
}

function selectObject(state, id) {
  const { parse } = state.app.context();
  const shape = state.objects.get(id);
  return shape ? areaRecord(shape, parse) : null;
}

function finishArea(state) {
  if (state.tab !== 'area') return;
  const mode = currentMode(state);
  const record = mode === 'object' ? selectObject(state, state.controls.object.value) :
    mode === 'polygon' ? areaRecord({ points: state.points.slice() }, state.app.context().parse) : null;
  if (record) fixRecord(state, record);
  else {
    state.error = mode === 'polygon' ? '需要至少三个有效顶点。区域边界不能自交，面积必须大于零。' : '请选择要测面积的对象。';
    renderReadout(state);
  }
}

function applyTab(state, tab) {
  if (!Object.hasOwn(modes, tab)) return;
  state.tab = tab;
  const { mode, modeField, objectField, buttons } = state.controls;
  mode.replaceChildren(...modes[tab].map(([value, label]) => element('option', { value }, label)));
  modeField.hidden = false;
  for (const [id, tabButton] of buttons) tabButton.setAttribute('aria-pressed', String(id === tab));
  objectField.hidden = tab !== 'area' || currentMode(state) !== 'object';
  resetPick(state);
}

function analysisControls(state) {
  const buttons = new Map(tabs.map(([tab, title]) => [tab,
    button(title, () => applyTab(state, tab), { 'data-analysis-tab': tab })]));
  const mode = select('测量方式', []);
  mode.dataset.analysisMode = '';
  const modeField = field('测量方式', mode);
  const object = select('面积测量对象', []);
  object.dataset.analysisObject = '';
  const objectField = field('面积测量对象', object);
  const hint = element('p', { className: 'muted' });
  const diagnostic = element('p', { className: 'form-error' });
  const snapNote = element('small', { className: 'analysis-snap' });
  const readout = element('p', { className: 'analysis-readout', 'data-analysis-readout': '', role: 'status' });
  const records = element('ol', { className: 'measurement-records', 'aria-label': '已固定测量' });
  const undo = button('撤回末点', () => undoPoint(state), { 'data-analysis-action': 'undo' });
  const finish = button('固定面积', () => finishArea(state), { 'data-analysis-action': 'finish' });
  const reset = button('重置当前拾取', () => resetPick(state), { 'data-analysis-action': 'reset' });
  const clear = button('清空全部测量', () => {
    state.records = [];
    resetPick(state);
    renderRecords(state);
  }, { 'data-analysis-action': 'clear' });
  mode.addEventListener('change', () => {
    objectField.hidden = state.tab !== 'area' || currentMode(state) !== 'object';
    resetPick(state);
  });
  object.addEventListener('change', () => {
    state.preview = { record: selectObject(state, object.value) };
    state.error = '';
    renderReadout(state);
  });
  const body = element('div', { className: 'form-stack analysis-tools' },
    element('div', { className: 'form-row analysis-tabs', role: 'group', 'aria-label': '测量类型' }, [...buttons.values()]),
    modeField, objectField, hint, readout, snapNote, diagnostic,
    element('div', { className: 'form-row' }, finish, undo, reset), records, clear);
  return { body, buttons, mode, modeField, object, objectField, hint, diagnostic, snapNote, readout, records, undo, finish, clear };
}

function nearbyPoint(center, screen, transform, tolerance = 9) {
  const [x, y] = transform.gridToScreen(center);
  return Math.hypot(x - screen[0], y - screen[1]) <= tolerance;
}

function candidateArea(state, location, screen, context, transform, showAuxiliaries) {
  const { parse } = context;
  const mode = currentMode(state);
  if (mode === 'object') {
    const auxiliary = hitTestAuxiliary(screen, { ...context, showAuxiliaries, kinds: ['rect', 'circle'] });
    const hit = auxiliary ? { kind: 'auxiliary', id: auxiliary.id } : hitTestMap(screen, context);
    const id = hit.kind + ':' + hit.id;
    return { objectId: id, record: selectObject(state, id) };
  }
  const snap = snappedPoint(state, location, screen, transform, parse, state.anchor?.point ?? state.points.at(-1));
  if (mode === 'rectangle') {
    if (!state.anchor) return { snap };
    const [x1, y1] = state.anchor.point;
    const [x2, y2] = snap.gridXY;
    const points = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
    const [px, py] = state.anchor.screen;
    const record = Math.hypot(screen[0] - px, screen[1] - py) > 4 ? areaRecord({ points }, parse) : null;
    return { snap, record };
  }
  const close = state.points.length >= 3 && nearbyPoint(state.points[0], screen, transform);
  const points = close ? state.points.slice() : [...state.points, snap.gridXY];
  const record = points.length >= 3 ? areaRecord({ points }, parse) : null;
  return {
    snap, close, record,
    guides: record ? [] : [path(points, points.length >= 3 ? caution : ink, { markers: true })],
    error: !record && points.length >= 3 ? '候选边界自交、重复或没有有效面积。' : '',
  };
}

function snappedPoint(state, location, screen, transform, parse, referenceGridPoint) {
  return snapMapPoint(screen, state.candidates, transform, parse, { altKey: location.altKey, referenceGridPoint });
}

function candidateDistance(state, location, screen, { parse, calibration }, transform) {
  const start = state.points[0];
  const snap = snappedPoint(state, location, screen, transform, parse, start);
  const mode = currentMode(state);
  if (mode === 'points') {
    return { point: snap.gridXY, snap, record: start ? distanceRecord([start, snap.gridXY], parse, calibration?.offsetM) : null };
  }
  if (!start) return { point: snap.gridXY, snap };
  const picked = snap.edge && snap.kind === 'perpendicular' ? snap.edge :
    snapMapEdge(screen, state.candidates, transform, { altKey: location.altKey });
  return { snap, edge: picked, record: picked ? perpendicularRecord(start, picked, parse, calibration?.offsetM) : null };
}

function candidateLinePair(state, location, screen, { parse, calibration }, transform) {
  const start = state.points[0];
  const picked = !start && !(state.tab === 'angle' && currentMode(state) === 'points')
    ? snapMapEdge(screen, state.candidates, transform, { altKey: location.altKey }) : null;
  const snap = picked ? null : snappedPoint(state, location, screen, transform, parse, start);
  const point = snap?.gridXY;
  const edge = picked ?? (start && !samePoint(start, point) ? line(start, point) : null);
  const first = state.edges[0];
  const record = first && edge ? (state.tab === 'angle' ? linesAngleRecord([first, edge], parse)
    : linesDistanceRecord([first, edge], parse, calibration?.offsetM)) : null;
  return { snap, point, edge, record, guides: edge && !record ? [edgePath(edge)] : [] };
}

function applyPick(state, candidate) {
  if (!candidate) return;
  const mode = currentMode(state);
  if (state.tab === 'area') {
    if (mode === 'object') state.controls.object.value = state.objects.has(candidate.objectId) ? candidate.objectId : '';
    if (mode !== 'polygon' || candidate.close) { fixRecord(state, candidate.record); return; }
    const point = candidate.snap.gridXY;
    if (state.points.some(previous => samePoint(previous, point))) return;
    state.points.push(point);
    state.preview = candidate;
    return;
  }
  if (candidate.record) { fixRecord(state, candidate.record); return; }
  if (candidate.edge && (state.tab === 'angle' || mode === 'lines')) {
    state.edges = [candidate.edge];
    state.points = [];
    state.preview = null;
  } else if (candidate.point && !state.points.length) {
    state.points = [candidate.point];
    state.preview = null;
  }
}

function pointer(state, stage, location, screen, view) {
  const context = { ...state.app.context(), view };
  const { parse } = context;
  const showAuxiliaries = refreshSources(state, context);
  if (!location.inside) {
    state.preview = null;
    if (stage === 'up') state.anchor = null;
    renderReadout(state);
    return stage !== 'down';
  }
  const transform = createViewTransform(parse, view);
  const mode = currentMode(state);
  if (stage === 'down') {
    if (state.tab === 'area' && mode === 'rectangle') {
      const snap = snappedPoint(state, location, screen, transform, parse);
      state.anchor = { screen, point: snap.gridXY };
      state.preview = { snap };
      renderReadout(state);
    }
    return true;
  }
  state.error = '';
  const candidate = state.tab === 'area' ? candidateArea(state, location, screen, context, transform, showAuxiliaries)
    : state.tab === 'distance' && mode !== 'lines' ? candidateDistance(state, location, screen, context, transform)
      : candidateLinePair(state, location, screen, context, transform);
  state.preview = candidate;
  if (stage === 'up') {
    applyPick(state, candidate);
    state.anchor = null;
    if (state.tab === 'area' && mode === 'rectangle') state.preview = null;
  }
  renderReadout(state);
  return true;
}

function overlays(state) {
  const items = state.records.flatMap(record => record.overlays);
  const { preview, points, edges, anchor } = state;
  if (preview?.record) items.push(...preview.record.overlays);
  else {
    if (edges.length) items.push(...edges.map(edgePath));
    if (preview?.guides?.length) items.push(...preview.guides);
    else if (points.length || anchor) items.push(path(anchor ? [anchor.point] : points, ink, { markers: true }));
  }
  const { snap } = preview ?? {};
  if (snap && snap.kind !== 'free') items.push({
    stroke: edgeInk, snapPoint: snap.gridXY, rightAngles: snap.rightAngle ? [snap.rightAngle] : [],
  });
  return items;
}

export function analysisSession(app, initialTab = 'distance') {
  const state = { app, records: [], sequence: 0, objects: new Map() };
  state.controls = analysisControls(state);
  refreshSources(state);
  applyTab(state, Object.hasOwn(modes, initialTab) ? initialTab : 'distance');
  renderRecords(state);
  return {
    body: state.controls.body,
    get tab() { return state.tab; },
    setTab(tab) { if (state.tab !== tab) applyTab(state, tab); },
    pointer: (...args) => pointer(state, ...args),
    overlays: () => overlays(state),
    cancelPointer() {
      state.anchor = null;
      state.preview = null;
      renderReadout(state);
    },
    refresh() {
      refreshSources(state);
      renderReadout(state);
    },
    key(event) {
      if (event.key === 'Escape') { resetPick(state); return true; }
      if (event.target?.matches?.('input,select,textarea,button,[contenteditable]')) return false;
      if (state.tab !== 'area' || currentMode(state) !== 'polygon') return false;
      if (event.key === 'Enter') { finishArea(state); return true; }
      if (event.key === 'Backspace' && state.points.length) { undoPoint(state); return true; }
      return false;
    },
  };
}
