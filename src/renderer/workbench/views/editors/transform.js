import {
  hitQuad, multiShelfPivotCorners, quadError, rotateShelvesAroundPivot, snapShelfRotation, snapShelfTranslation,
  translateShelves, twiceArea,
} from '../../../../shared/annotations/index.js';
import { createViewTransform, gridToWorld, mapMetrics } from '../../../../shared/map/index.js';
import { hitTestCorner } from '../../../canvas/index.js';
import { button, element, field, input, select } from '../../core/dom.js';
import { invalidEdit } from './geometry.js';

const formatted = value => String(Number(value.toFixed(9)));
const pair = (a, b, combine) => a.map((value, axis) => combine(value, b[axis]));
const add = (a, b) => pair(a, b, (a, b) => a + b);
const subtract = (a, b) => pair(a, b, (a, b) => a - b);
const isUndoKey = event => (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey;

function numericFields(labels, onChange, remember) {
  return labels.map((label, index) => {
    const control = input(label, { type: 'number', step: 'any' });
    let recorded = false;
    control.addEventListener('focus', () => { recorded = false; });
    control.addEventListener('input', () => {
      if (!recorded) { remember(); recorded = true; }
      onChange(index, control.valueAsNumber, control);
    });
    return control;
  });
}

function fieldRow(labels, controls) {
  return element('div', { className: 'shelf-transform-fields form-row' },
    labels.map((name, index) => field(name, controls[index])));
}

function showSnapLabel(status, snap) {
  const text = snap?.labels.join(' · ') || '按住 Alt 暂停吸附';
  if (status.textContent !== text) status.textContent = text;
}

function transformEditor(app, shelves, {
  kind, title, hint, undoLabel, resetLabel, initial, preview, gesture, buildFields, frameCorners,
}) {
  const { parse } = app.context();
  const original = shelves.map(shelf => shelf.cornersGrid);
  const shelfIds = shelves.map(shelf => shelf.id);
  const history = [];
  const status = element('small', { role: 'status' }, '按住 Alt 暂停吸附');
  let value = initial, drag, snap;
  function repaint(alignment) {
    snap = alignment;
    showSnapLabel(status, snap);
    app.repaint();
  }
  function update(next, source, alignment) {
    value = next;
    controls.sync(value, source);
    back.disabled = !history.length;
    repaint(alignment);
  }
  function remember() { history.push(value); }
  function undo() { if (history.length) update(history.pop()); }
  const back = button(undoLabel, undo, { disabled: true });
  const reset = button(resetLabel, () => { remember(); update(initial); });
  const controls = buildFields({ update, remember, current: () => value });
  controls.sync(value);
  const setup = { app, parse, original, frameCorners, shelfIds, preview, remember, update };
  return {
    kind, title, hint, frameCorners, submitLabel: '确认', needsPreview: () => true,
    body: element('div', { className: 'shelf-transform-controls form-stack' }, controls.body, status,
      element('div', { className: 'shelf-transform-actions form-row' }, back, reset)),
    dirty: () => controls.invalid() || controls.changed(value),
    confirm: () => transformCommand(shelves, preview(value), parse, controls.invalid()),
    overlays: () => transformOverlays(original, preview(value), controls.overlays?.(value), snap),
    pointer(stage, location, screen, view) {
      if (stage === 'down') {
        drag = gesture.start(setup, value, location, screen, view);
        return Boolean(drag);
      }
      if (!drag) return false;
      if (location.inside && (stage === 'move' || (stage === 'up' && drag.moved))) {
        gesture.move(setup, drag, location, screen, view);
      }
      if (stage === 'up') this.cancelPointer();
      return true;
    },
    cancelPointer() { drag = undefined; repaint(); },
    key(event) { if (!isUndoKey(event)) return false; undo(); return true; },
  };
}

function transformCommand(shelves, items, parse, invalid) {
  if (invalid) return invalidEdit('请输入有效的变换数值。');
  const map = mapMetrics(parse);
  for (const [index, { cornersGrid }] of items.entries()) {
    const shelf = shelves[index];
    const error = quadError(cornersGrid, Math.sign(twiceArea(shelf.cornersGrid)), map);
    if (error) return invalidEdit(shelf.displayCode + ' · ' + error);
  }
  return { kind: 'shelf.transformGeometry', items };
}

function transformOverlays(original, items, extra = [], snap) {
  return [
    ...original.map(points => ({ points, stroke: '#F4BF74', dash: [4, 4] })),
    ...items.map(({ cornersGrid: points }) => ({ points, stroke: '#75E4C2', fill: '#75E4C224' })),
    ...extra, ...(snap?.guides ?? []).map(guide => ({ ...guide, close: false, stroke: '#63B3ED', dash: [5, 3] })),
    { rightAngles: snap?.rightAngles, stroke: '#FFD15C' },
  ];
}

function snapContext({ app, parse, shelfIds }, location, view) {
  const { snapshot, layout } = app.context();
  return { parse, snapshot, shelfIds, showAuxiliaries: layout.showAuxiliaries, altKey: location.altKey,
    transform: createViewTransform(parse, view) };
}

function translationFields(origin, { update, remember, current }) {
  const unit = select('平移单位', [['m', 'm'], ['mm', 'mm']], 'm');
  const scale = () => unit.value === 'mm' ? 1000 : 1;
  const offset = numericFields(['ΔX', 'ΔY'], (axis, number, source) => {
    if (!Number.isFinite(number)) return;
    const next = current().slice();
    next[axis] = number / scale();
    update(next, source);
  }, remember);
  const absolute = numericFields(['X', 'Y'], (axis, number, source) => {
    if (!Number.isFinite(number)) return;
    const next = current().slice();
    next[axis] = number / scale() - origin[axis];
    update(next, source);
  }, remember);
  const sync = (delta, source) => {
    const values = [...delta, ...add(origin, delta)];
    [...offset, ...absolute].forEach((control, index) => {
      if (control !== source) control.value = formatted(values[index] * scale());
    });
  };
  unit.addEventListener('change', () => sync(current()));
  return { sync, invalid: () => [...offset, ...absolute].some(control => !Number.isFinite(control.valueAsNumber)),
    changed: values => values.some(value => value !== 0),
    body: element('div', { className: 'form-stack' }, field('单位', unit), fieldRow(['ΔX', 'ΔY'], offset),
      element('small', {}, '首架基准点 P1 的地图坐标'), fieldRow(['X', 'Y'], absolute)),
  };
}

const translationGesture = {
  start({ parse, preview }, value, location, screen, view) {
    if (!location.inside) return null;
    const hit = preview(value).some(({ cornersGrid }) =>
      hitQuad(location.gridXY, cornersGrid) || hitTestCorner(screen, { parse, view, corners: cornersGrid }));
    return hit ? { anchor: location.gridXY, value } : null;
  },
  move(setup, drag, location, _screen, view) {
    const { parse, original, remember, update } = setup;
    if (!drag.moved && Math.hypot(...subtract(location.gridXY, drag.anchor)) * view.scale < 1) return;
    if (!drag.moved) { remember(); drag.moved = true; }
    const resolution = parse.resolutionM;
    const deltaGrid = add(pair(drag.value, resolution, (metres, res) => metres / res),
      subtract(location.gridXY, drag.anchor));
    const snap = snapShelfTranslation(original, deltaGrid, snapContext(setup, location, view));
    update(pair(snap.deltaGrid, resolution, (pixels, res) => pixels * res), undefined, snap);
  },
};

export function translateEditor(app, shelves) {
  const { parse } = app.context();
  const origin = gridToWorld(shelves[0].cornersGrid[0], parse);
  return transformEditor(app, shelves, {
    kind: 'translate', title: '书架平移 · ' + shelves.length + ' 架',
    hint: '在地图上拖动所选书架，或输入位移和基准点坐标',
    undoLabel: '撤销移动', resetLabel: '复位', initial: [0, 0],
    frameCorners: multiShelfPivotCorners(shelves, parse),
    preview: delta => translateShelves(shelves, delta, parse),
    gesture: translationGesture, buildFields: options => translationFields(origin, options),
  });
}

function rotationFields(pivots, single, { update, remember, current }) {
  const pivot = select('旋转中心', pivots.map((_, index) =>
    [String(index), (single ? '书架顶点 P' : '外包区域顶点 P') + (index + 1)]), '0');
  const [angle] = numericFields(['旋转角度（°）'], (_, angleDeg, source) => {
    if (Number.isFinite(angleDeg)) update({ ...current(), angleDeg }, source);
  }, remember);
  pivot.addEventListener('change', () => {
    remember();
    update({ ...current(), pivotIndex: Number(pivot.value) });
  });
  return {
    sync(value, source) {
      pivot.value = String(value.pivotIndex);
      if (angle !== source) angle.value = formatted(value.angleDeg);
    },
    invalid: () => !Number.isFinite(angle.valueAsNumber),
    changed: value => value.angleDeg !== 0,
    overlays: value => [
      { points: pivots, markers: true, stroke: '#8FC8E8', dash: [4, 4],
        labels: pivots.map((point, index) => ({ point, text: 'P' + (index + 1), color: '#D8EEFA', size: 11 })) },
      { snapPoint: pivots[value.pivotIndex], stroke: '#FFD15C' },
    ],
    body: element('div', { className: 'form-stack' }, field('旋转中心', pivot), field('旋转角度（°）', angle)),
  };
}

function pointerHeading(point, pivot, parse) {
  const [x, y] = pair(subtract(point, pivot), parse.resolutionM, (delta, resolution) => delta * resolution);
  return x || y ? Math.atan2(y, x) * 180 / Math.PI : null;
}

const rotationGesture = {
  start({ parse, frameCorners, remember, update }, value, location, screen, view) {
    if (!location.inside) return null;
    const hit = hitTestCorner(screen, { parse, view, corners: frameCorners });
    if (hit) {
      if (hit.index !== value.pivotIndex) { remember(); update({ ...value, pivotIndex: hit.index }); }
      return null;
    }
    const pivot = frameCorners[value.pivotIndex];
    const heading = pointerHeading(location.gridXY, pivot, parse);
    return heading === null ? null : { pivot, heading, value, angle: value.angleDeg };
  },
  move(setup, drag, location, _screen, view) {
    const { parse, original, remember, update } = setup;
    const next = pointerHeading(location.gridXY, drag.pivot, parse);
    if (next === null || (!drag.moved && next === drag.heading)) return;
    if (!drag.moved) { remember(); drag.moved = true; }
    drag.angle += (next - drag.heading + 540) % 360 - 180;
    drag.heading = next;
    const snap = snapShelfRotation(original, drag.pivot, drag.angle, snapContext(setup, location, view));
    update({ ...drag.value, angleDeg: snap.angleDeg }, undefined, snap);
  },
};

export function rotateEditor(app, shelves) {
  const { parse } = app.context();
  const pivots = multiShelfPivotCorners(shelves, parse);
  return transformEditor(app, shelves, {
    kind: 'rotate', title: '书架旋转 · ' + shelves.length + ' 架',
    hint: '点击 P1–P4 切换旋转中心，拖动地图调整角度',
    undoLabel: '撤销旋转', resetLabel: '归零', initial: { pivotIndex: 0, angleDeg: 0 },
    frameCorners: pivots,
    preview: ({ pivotIndex, angleDeg }) => rotateShelvesAroundPivot(shelves, pivots[pivotIndex], angleDeg, parse),
    gesture: rotationGesture, buildFields: options => rotationFields(pivots, shelves.length === 1, options),
  });
}
