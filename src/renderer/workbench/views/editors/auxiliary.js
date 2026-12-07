import {
  collectSnapCandidates, inMap, measureCircleArea, measurePointDistance, mid2, polygonError, projectPointToLine, snapMapPoint,
} from '../../../../shared/annotations/index.js';
import { createViewTransform } from '../../../../shared/map/index.js';
import { button, element, field, input, select } from '../../core/dom.js';
import { invalidEdit } from './geometry.js';

const kinds = [
  ['point', '辅助点'],
  ['line', '辅助线'],
  ['rect', '辅助矩形'],
  ['circle', '辅助圆'],
];
const kindNames = new Map(kinds);
const noAuxiliaries = [];
const stroke = '#8AD9FF';
const guide = (points, extra = {}) => ({ points, close: false, stroke, markers: true, ...extra });
const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];

function finishedCircle(state) {
  const centerGrid = state.points[0];
  const radiusM = state.controls.radius.valueAsNumber;
  return centerGrid && measureCircleArea(centerGrid, radiusM) ? { kind: 'circle', centerGrid, radiusM } : null;
}

function instruction(state) {
  const kind = state.controls.kind.value;
  const count = state.points.length;
  if (state.shape || finishedCircle(state)) return '图形已就绪，可保存辅助图形。';
  if (kind === 'point') return '点击地图放置辅助点。';
  if (kind === 'line') return count ? '点击终点。按住 Shift 可锁定水平或垂直。' : '点击线段起点。';
  if (kind === 'circle') {
    return count ? '点击圆周上的一点，或输入半径。' : '点击圆心，或从圆心拖拽到圆周。';
  }
  if (state.controls.rectMode.value === 'axis') return '沿对角线拖拽矩形。按住 Shift 可绘制正方形。';
  return ['点击第一条边的起点。', '点击第一条边的终点。按住 Shift 可锁定水平或垂直。', '在基准边的任意一侧点击以确定进深。'][count];
}

function dirty(state) {
  return Boolean(state.shape || state.points.length || state.controls.radius.value);
}

function update(state) {
  const { kind, rectField, radiusField, readout, error, reset, snapNote } = state.controls;
  rectField.hidden = kind.value !== 'rect';
  radiusField.hidden = kind.value !== 'circle';
  const text = instruction(state);
  if (readout.textContent !== text) readout.textContent = text;
  if (error.textContent !== state.error) error.textContent = state.error;
  const snap = state.preview?.snap?.label ?? '';
  if (snapNote.textContent !== snap) snapNote.textContent = snap;
  reset.disabled = !dirty(state);
  state.app.repaint();
}

function resetDrawing(state) {
  state.points = [];
  state.gesture = null;
  state.preview = null;
  state.shape = null;
  state.error = '';
  state.controls.radius.value = '';
  update(state);
}

function focusPoint(item) {
  if (item.kind === 'point') return item.pointGrid;
  if (item.kind === 'circle') return item.centerGrid;
  if (item.kind === 'line') return mid2(item.startGrid, item.endGrid);
  return mid2(item.cornersGrid[0], item.cornersGrid[2]);
}

function refresh(state, context = state.app.context()) {
  const { snapshot, layout, parse } = context;
  const showAuxiliaries = layout.showAuxiliaries !== false;
  if (state.snapshot !== snapshot || state.showAuxiliaries !== showAuxiliaries) {
    state.snapshot = snapshot;
    state.showAuxiliaries = showAuxiliaries;
    state.candidates = collectSnapCandidates(snapshot, parse, { showAuxiliaries });
    state.preview = null;
  }
  const items = snapshot.auxiliaries ?? noAuxiliaries;
  if (state.listItems === items) return;
  state.listItems = items;
  state.controls.clear.disabled = !items.length;
  state.controls.empty.hidden = items.length > 0;
  state.controls.list.replaceChildren(...items.map(item => element('li', { 'data-auxiliary-id': item.id },
    element('span', {}, item.displayCode + ' · ' + kindNames.get(item.kind)),
    element('div', { className: 'form-row' },
      button('定位', () => state.app.locatePoint(focusPoint(item)), {
        'data-auxiliary-action': 'locate', 'aria-label': '定位 ' + item.displayCode,
      }),
      button('删除…', () => void state.app.changeAuxiliary({ kind: 'auxiliary.delete', auxiliaryId: item.id }), {
        'data-auxiliary-action': 'delete', 'aria-label': '删除 ' + item.displayCode,
      })))));
}

function auxiliaryControls(state, initialKind) {
  const kind = select('辅助图形', kinds, initialKind);
  kind.dataset.auxiliaryKind = '';
  const rectMode = select('矩形方式', [['axis', '拖拽轴对齐'], ['oriented', '三点定向']], 'axis');
  rectMode.dataset.auxiliaryRectMode = '';
  const rectField = field('矩形方式', rectMode);
  const radius = input('半径（m）', { type: 'number', min: 0, step: 'any', 'data-auxiliary-radius': '' });
  const radiusField = field('半径（m）', radius);
  const continuous = input('保存后继续添加', { type: 'checkbox', 'data-auxiliary-continue': '' });
  const readout = element('p', { className: 'muted', role: 'status' });
  const snapNote = element('small', { className: 'analysis-snap' });
  const error = element('p', { className: 'form-error' });
  const reset = button('重画', () => resetDrawing(state), { 'data-auxiliary-action': 'reset' });
  const clear = button('清空全部辅助…', () => void state.app.changeAuxiliary({ kind: 'auxiliary.clear' }), {
    'data-auxiliary-action': 'clear',
  });
  const empty = element('small', { className: 'muted' }, '当前地图没有辅助图形。');
  const list = element('ul', { className: 'auxiliary-list', 'aria-label': '当前辅助图形' });
  kind.addEventListener('change', () => resetDrawing(state));
  rectMode.addEventListener('change', () => resetDrawing(state));
  radius.addEventListener('input', () => {
    state.error = '';
    state.preview = null;
    update(state);
  });
  const body = element('div', { className: 'form-stack auxiliary-tools' },
    field('辅助图形', kind), rectField, radiusField, readout, snapNote, error,
    element('div', { className: 'form-row' }, reset, element('label', {}, continuous, '保存后继续添加')),
    element('div', { className: 'form-row' }, element('strong', {}, '当前辅助图形'), clear), empty, list);
  return { body, kind, rectMode, rectField, radius, radiusField, continuous, readout, snapNote, error, reset, clear, empty, list };
}

function snapped(state, location, screen, transform, parse, lockAxis = false, reference = state.points.at(-1)) {
  const snap = snapMapPoint(screen, state.candidates, transform, parse, { referenceGridPoint: reference, altKey: location.altKey });
  const point = inMap(snap.gridXY, parse) ? snap.gridXY : location.gridXY;
  const usable = point === snap.gridXY ? snap : null;
  if (!reference || !location.shiftKey || !lockAxis) return { point, snap: usable };
  const [dx, dy] = point.map((value, axis) => Math.abs(value - reference[axis]) * parse.resolutionM[axis]);
  const aligned = dx >= dy ? [point[0], reference[1]] : [reference[0], point[1]];
  return {
    point: aligned,
    snap: samePoint(point, aligned) ? usable : { gridXY: aligned, kind: 'axis', label: dx >= dy ? '水平锁定' : '垂直锁定' },
  };
}

function auxiliaryRectangle(points, parse) {
  const error = polygonError(points, parse);
  return error ? { error } : { shape: { kind: 'rect', cornersGrid: points } };
}

function axialRectangle(a, b, parse, square) {
  let [x, y] = b;
  if (square) {
    const [rx, ry] = parse.resolutionM;
    const size = Math.max(Math.abs(x - a[0]) * rx, Math.abs(y - a[1]) * ry);
    x = a[0] + Math.sign(x - a[0] || 1) * size / rx;
    y = a[1] + Math.sign(y - a[1] || 1) * size / ry;
  }
  return auxiliaryRectangle([a, [x, a[1]], [x, y], [a[0], y]], parse);
}

function orientedRectangle(a, b, c, parse) {
  const projection = projectPointToLine(c, a, b, parse);
  if (!projection) return { error: '基准边的两点不能重合。' };
  const offset = c.map((value, axis) => value - projection.footGrid[axis]);
  return auxiliaryRectangle([a, b, b.map((value, axis) => value + offset[axis]),
    a.map((value, axis) => value + offset[axis])], parse);
}

function byRadius(centerGrid, point, parse) {
  const { distanceM: radiusM } = measurePointDistance(centerGrid, point, parse);
  return measureCircleArea(centerGrid, radiusM)
    ? { shape: { kind: 'circle', centerGrid, radiusM }, radiusGuide: [centerGrid, point] }
    : { error: '圆周点须与圆心不同。' };
}

function isAxial(state) {
  return state.controls.kind.value === 'rect' && state.controls.rectMode.value === 'axis';
}

function begin(state, location, screen, transform, parse) {
  const kind = state.controls.kind.value;
  if (isAxial(state) || (kind === 'circle' && !state.points.length)) {
    const { point, snap } = snapped(state, location, screen, transform, parse);
    state.gesture = { point, screen };
    state.preview = { point, snap };
    update(state);
  }
  return true;
}

function proposal(state, location, screen, transform, parse) {
  const kind = state.controls.kind.value;
  const first = state.gesture?.point ?? state.points[0];
  const lockAxis = kind === 'line' || kind === 'circle' ||
    (kind === 'rect' && !isAxial(state) && state.points.length === 1);
  const { point, snap } = snapped(state, location, screen, transform, parse, lockAxis, state.gesture?.point);
  const result = { point, snap };
  if (kind === 'point') return { ...result, shape: { kind, pointGrid: point } };
  if (!first) return result;
  if (state.gesture) {
    const [x, y] = state.gesture.screen;
    const dragged = Math.hypot(screen[0] - x, screen[1] - y) > 4;
    if (!dragged) return { ...result, point: first };
    const shape = isAxial(state) ? axialRectangle(first, point, parse, location.shiftKey)
      : byRadius(first, point, parse);
    return { ...result, ...shape };
  }
  if (kind === 'line') {
    return samePoint(first, point) ? { ...result, error: '线段两端须为不同点。' }
      : { ...result, shape: { kind, startGrid: first, endGrid: point } };
  }
  if (kind === 'circle') return { ...result, ...byRadius(first, point, parse) };
  if (state.points.length === 2) return { ...result, ...orientedRectangle(first, state.points[1], point, parse) };
  return samePoint(first, point) ? { ...result, error: '基准边的两点不能重合。' } : result;
}

function accept(state, proposed) {
  const kind = state.controls.kind.value;
  if (proposed.shape?.kind === 'circle') {
    state.points = [proposed.shape.centerGrid];
    state.controls.radius.value = proposed.shape.radiusM;
  } else if (proposed.shape) state.shape = proposed.shape;
  else if (proposed.error) state.error = proposed.error;
  else if (!isAxial(state)) state.points = [...state.points, proposed.point];
  state.preview = null;
  state.gesture = null;
}

function pointer(state, stage, location, screen, view) {
  if (!location.inside) {
    state.preview = null;
    if (stage === 'up') state.gesture = null;
    update(state);
    return stage !== 'down';
  }
  const context = state.app.context();
  const { parse } = context;
  refresh(state, context);
  if (state.shape || finishedCircle(state)) return true;
  const transform = createViewTransform(parse, view);
  if (stage === 'down') return begin(state, location, screen, transform, parse);
  const proposed = proposal(state, location, screen, transform, parse);
  state.error = proposed.error ?? '';
  state.preview = proposed;
  if (stage === 'up') accept(state, proposed);
  update(state);
  return true;
}

function shapeGuide(shape) {
  switch (shape.kind) {
    case 'point': return { stroke, snapPoint: shape.pointGrid };
    case 'line': return guide([shape.startGrid, shape.endGrid], { dash: [5, 3] });
    case 'rect': return guide(shape.cornersGrid, { close: true, dash: [5, 3], fill: '#8AD9FF22' });
    case 'circle': return { stroke, circles: [shape], snapPoint: shape.centerGrid, dash: [5, 3] };
  }
}

function overlays(state) {
  const { preview, points, gesture } = state;
  const shape = state.shape ?? finishedCircle(state) ?? preview?.shape;
  const items = [];
  if (shape) items.push(shapeGuide(shape));
  else {
    const provisional = gesture ? [gesture.point] : points.slice();
    if (preview?.point && !provisional.some(point => samePoint(point, preview.point))) provisional.push(preview.point);
    if (provisional.length) items.push(guide(provisional, { dash: [4, 4] }));
  }
  if (preview?.radiusGuide) items.push(guide(preview.radiusGuide, { dash: [4, 4] }));
  const { snap } = preview ?? {};
  if (snap && snap.kind !== 'free') items.push({
    stroke: '#FFD47A', snapPoint: snap.gridXY, rightAngles: snap.rightAngle ? [snap.rightAngle] : [],
  });
  return items;
}

export function auxiliaryEditor(app, initialKind = 'point') {
  const state = { app, points: [], error: '' };
  state.controls = auxiliaryControls(state, kindNames.has(initialKind) ? initialKind : 'point');
  refresh(state);
  update(state);
  return {
    kind: 'auxiliary', title: '添加辅助图形', submitLabel: '保存辅助', body: state.controls.body,
    pointer: (...args) => pointer(state, ...args),
    overlays: () => overlays(state),
    dirty: () => dirty(state),
    refresh() { refresh(state); update(state); },
    cancelPointer() { state.gesture = null; state.preview = null; update(state); },
    afterSave() {
      if (!state.controls.continuous.checked) return false;
      resetDrawing(state);
      refresh(state);
      return true;
    },
    confirm() {
      const auxiliary = state.shape ?? finishedCircle(state);
      if (!auxiliary) {
        state.error = state.controls.kind.value === 'circle' && state.points.length
          ? '请输入有效的正数半径，或点击圆周。' : '请在地图上完成当前辅助图形。';
        update(state);
        return invalidEdit(state.error);
      }
      return { kind: 'auxiliary.create', auxiliary };
    },
    key(event) {
      if (event.target?.matches?.('input,select,textarea,button,[contenteditable]')) return false;
      if (event.key === 'Enter') { void app.run('draft.save'); return true; }
      if (event.key === 'Backspace' && dirty(state)) {
        if (state.shape || finishedCircle(state)) resetDrawing(state);
        else {
          state.points.pop();
          state.preview = null;
          state.error = '';
          update(state);
        }
        return true;
      }
      return false;
    },
  };
}
