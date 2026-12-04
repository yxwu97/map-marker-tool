import { mapMetrics } from '../../../../shared/map/index.js';
import {
  copyShelfRectangle, drawShelfRectangle, hitQuad, polygonError, quadError, shelfAsGeometry, twiceArea,
} from '../../../../shared/annotations/index.js';
import { hitTestCorner } from '../../../canvas/index.js';
import { button, element, input } from '../../core/dom.js';

export const invalidEdit = message => ({ ok: false, message });

const boundary = points => ({ points, stroke: '#75e4c2', dash: [5, 3], fill: '#75e4c21f' });
const isEnter = event => event.key === 'Enter' && !event.target?.matches('input,select,textarea,button');
const labelPoints = points => points.map((point, index) => ({ text: 'P' + (index + 1), point, color: '#c3ffe8', size: 10 }));

export function cornerEditor(app, shelf) {
  const title = shelf.displayCode + ' · 编辑四角';
  const saved = shelf.cornersGrid;
  let points = structuredClone(saved);
  let dragIndex;
  let dragged = false;
  const undo = [];
  const fields = [];
  const validation = element('p', { className: 'form-error' });
  const warning = element('small', { className: 'form-warning' }, '未保存到草稿');
  const grid = element('div', { className: 'corner-grid' }, ['点位', 'X（px）', 'Y（px）'].map(text => element('small', {}, text)));

  function updateInputs() {
    for (let i = 0; i < 4; i++) for (let axis = 0; axis < 2; axis++) {
      fields[i][axis].value = Number.isFinite(points[i][axis]) ? points[i][axis].toFixed(3) : '';
    }
    back.disabled = !undo.length;
    app.repaint();
  }

  function undoChange() {
    if (!undo.length) return;
    points = undo.pop();
    validation.textContent = '';
    updateInputs();
  }

  const back = button('撤销上一步', undoChange, { disabled: true });
  for (let i = 0; i < 4; i++) {
    const label = 'P' + (i + 1);
    const pair = [];
    for (const [axis, name] of ['X', 'Y'].entries()) {
      const control = input(label + ' ' + name, { type: 'number', step: 'any', value: points[i][axis].toFixed(3),
        'data-corner': label + name });
      let before;
      let changed = false;
      control.addEventListener('focus', () => {
        before = structuredClone(points);
        changed = false;
        if (Number.isFinite(points[i][axis])) control.value = String(points[i][axis]);
      });
      control.addEventListener('input', () => {
        if (!changed) { undo.push(before ?? structuredClone(points)); changed = true; }
        points[i][axis] = control.value.trim() === '' ? NaN : control.valueAsNumber;
        back.disabled = false;
        validation.textContent = '';
        app.repaint();
      });
      control.addEventListener('blur', () => {
        if (Number.isFinite(points[i][axis])) control.value = points[i][axis].toFixed(3);
      });
      pair.push(control);
    }
    fields.push(pair);
    grid.append(element('strong', {}, label), ...pair);
  }
  return {
    kind: 'corners', title, submitLabel: '保存几何修改', frameCorners: saved,
    hint: `正在编辑 ${shelf.displayCode} · 拖动控制点或输入栅格坐标`,
    body: element('div', { className: 'form-stack' },
      element('small', {}, '仅修改当前书架，保存前可撤销。'), grid,
      element('div', { className: 'form-row' }, back, warning), validation),
    confirm() {
      const error = points.some(point => point.some(value => !Number.isFinite(value)))
        ? '请输入有效的四角小数坐标。'
        : quadError(points, Math.sign(twiceArea(saved)), mapMetrics(app.context().parse));
      if (error) { validation.textContent = error; return invalidEdit(error); }
      return { kind: 'shelf.updateGeometry', shelfId: shelf.id, cornersGrid: points };
    },
    overlays() {
      const current = points.map((p, i) => p.map((value, axis) => Number.isFinite(value) ? value : saved[i][axis]));
      return [{ ...boundary(current), markers: true, labels: labelPoints(current) }];
    },
    pointer(stage, location, screen, view) {
      if (stage === 'down') {
        const hit = hitTestCorner(screen, { parse: app.context().parse, view, corners: points });
        dragIndex = hit?.index;
        dragged = false;
        return dragIndex !== undefined;
      }
      if (stage === 'move' && dragIndex !== undefined && location.inside) {
        if (!dragged) { undo.push(structuredClone(points)); dragged = true; }
        points[dragIndex] = location.gridXY;
        updateInputs();
      }
      if (stage === 'up') dragIndex = undefined;
      return true;
    },
    key(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey) {
        undoChange();
        return true;
      }
      return false;
    },
  };
}

export function newShelfEditor(app, initial) {
  const points = initial ? [initial] : [];
  const copies = [];
  let tentative;
  let base;
  let running = false;
  const summary = element('p', { className: 'muted' });
  const error = element('p', { className: 'form-error' });
  const copyAction = button('确认基准并连续复制', () => { running = true; update(); }, { disabled: true });
  const back = button('撤回上一复制', undoCopy, { disabled: true });
  const reset = button('重画基准架', () => { points.length = 0; copies.length = 0; base = undefined; running = false; update(); });
  function undoCopy() {
    if (copies.length) copies.pop();
    update();
  }
  function update() {
    summary.textContent = running ? `基准架已确认，点击每个目标中心。已复制 ${copies.length} 架。`
      : base ? '检查基准矩形，保存单架或确认后连续复制。'
        : ['点击长边起端 P1。', '点击长边末端 P2。', '点击对侧确定进深。'][points.length];
    copyAction.disabled = !base || running;
    back.disabled = !copies.length;
    app.repaint();
  }
  function pointer(stage, location) {
    if (!location.inside && stage !== 'hover') return false;
    if (stage === 'hover') { tentative = location.inside ? location.gridXY : undefined; app.repaint(); }
    if (stage !== 'up') return true;
    const map = mapMetrics(app.context().parse);
    error.textContent = '';
    if (running) {
      const result = copyShelfRectangle({ corners: base }, location.gridXY, map);
      if (result.error) error.textContent = result.error;
      else copies.push(result.corners);
    } else if (!base) {
      if (points.length < 2) points.push(location.gridXY);
      else {
        const result = drawShelfRectangle(...points, location.gridXY, map);
        if (result.error) error.textContent = result.error;
        else base = result.corners;
      }
    }
    update();
    return true;
  }
  update();
  return {
    kind: 'draw-shelf', title: '手工补建 · 三点画架', submitLabel: '加入草稿',
    body: element('div', { className: 'form-stack' }, summary, error,
      element('div', { className: 'form-row' }, copyAction, back, reset)), pointer,
    overlays() {
      const items = [];
      if (base) {
        items.push({ ...boundary(base), markers: true });
        for (const corners of copies) items.push(boundary(corners));
        if (running && tentative) {
          const proposed = copyShelfRectangle({ corners: base }, tentative, mapMetrics(app.context().parse));
          if (proposed.corners) items.push({ ...boundary(proposed.corners), stroke: '#f4bf74' });
        }
      } else if (points.length || tentative) {
        const guide = tentative ? [...points, tentative] : points;
        items.push({ ...boundary(guide), close: false, markers: true, labels: labelPoints(points) });
        if (points.length === 2 && tentative) {
          const result = drawShelfRectangle(...points, tentative, mapMetrics(app.context().parse));
          if (!result.error) items.push(boundary(result.corners));
        }
      }
      return items;
    },
    key(event) {
      if (event.key === 'Backspace' && running && copies.length) {
        undoCopy(); return true;
      }
      return false;
    },
    confirm() {
      if (!base) return invalidEdit('请先完成三点基准矩形。');
      return copies.length ? { kind: 'shelf.createBatch', shelves: [base, ...copies].map(cornersGrid => ({ cornersGrid })) }
        : { kind: 'shelf.create', cornersGrid: base };
    },
    needsPreview: () => copies.length > 0,
  };
}

export function regionBoundaryEditor(app, region, initial) {
  let points = region ? structuredClone(region.boundaryGrid) : initial ? [initial] : [];
  let target;
  let tentative;
  const summary = element('p', { className: 'muted' });
  const error = element('p', { className: 'form-error' });
  function update() {
    summary.textContent = region ? '拖动控制点调整边界，或重画整个轮廓。' : `按顺序点击区域边界，已选择 ${points.length} 个点。`;
    app.repaint();
  }
  const redraw = button('重画边界', () => { points = []; target = undefined; update(); });
  const remove = button('撤回末点', () => { points.pop(); update(); });
  function pointer(stage, location, screen, view) {
    if (stage === 'hover') { tentative = location.inside ? location.gridXY : undefined; app.repaint(); return true; }
    if (stage === 'down') {
      if (!location.inside) return false;
      target = hitTestCorner(screen, { parse: app.context().parse, view, corners: points })?.index;
    } else if (stage === 'move' && target !== undefined && location.inside) {
      points[target] = location.gridXY;
      update();
    } else if (stage === 'up') {
      if (target === undefined && location.inside) points.push(location.gridXY);
      target = undefined;
      update();
    }
    return true;
  }
  update();
  return {
    kind: 'region-boundary', title: region ? region.displayCode + ' · 编辑边界' : '绘制区域',
    submitLabel: '保存区域', body: element('div', { className: 'form-stack' }, summary, error,
      element('div', { className: 'form-row' }, remove, redraw)), pointer,
    overlays() {
      const visiblePoints = !region && tentative ? [...points, tentative] : points;
      return visiblePoints.length ? [{ ...boundary(visiblePoints), markers: true, labels: labelPoints(points) }] : [];
    },
    key(event) {
      if (event.key === 'Backspace' && points.length) { points.pop(); update(); return true; }
      if (isEnter(event)) { void app.run('draft.save'); return true; }
      return false;
    },
    confirm() {
      const issue = polygonError(points, mapMetrics(app.context().parse));
      if (issue) { error.textContent = issue; return invalidEdit(issue); }
      if (region) return { kind: 'region.update', regionId: region.id, boundaryGrid: points };
      const shelfIds = app.context().snapshot.shelves
        .filter(shelf => shelf.lifecycle === 'active' && shelfAsGeometry(shelf).corners.every(point => hitQuad(point, points)))
        .map(shelf => shelf.id);
      return { kind: 'region.create', boundaryGrid: points, shelfIds };
    },
    needsPreview: () => true,
  };
}
