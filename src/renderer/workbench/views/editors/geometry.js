import { createViewTransform, mapMetrics } from '../../../../shared/map/index.js';
import {
  copyShelfRectangle, drawShelfRectangle, polygonError, quadError, shelfGeometry, snapShelfCorner, twiceArea,
} from '../../../../shared/annotations/index.js';
import { hitTestCorner } from '../../../canvas/index.js';
import { button, element, field, input, select } from '../../core/dom.js';
import { constrainFloatingPanels } from '../../core/floating-panel.js';
import { calibratedCornerCoordinates, cornerGridAxis, geometryCornerName, shelfCornerName } from '../shelf-corners.js';

export const invalidEdit = message => ({ ok: false, message });

const boundary = points => ({ points, stroke: '#75e4c2', dash: [5, 3], fill: '#75e4c21f' });
const isEnter = event => event.key === 'Enter' && !event.target?.matches('input,select,textarea,button');
const labelPoints = (points, name = index => 'P' + (index + 1)) =>
  points.map((point, index) => ({ text: name(index), point, color: '#c3ffe8', size: 10 }));
const newShelfCornerName = index => geometryCornerName(0, index);

function cornerInputs(grid, names, coordinates, writeAxis, remember) {
  const fields = names.map((label, index) => {
    const pair = ['X', 'Y'].map((name, axis) => {
      const control = input(`${label} ${name}（m）`, {
        type: 'number', step: 'any', value: coordinates(index, axis), 'data-corner': `P${index + 1}${name}`,
      });
      let recorded = false;
      control.addEventListener('focus', () => { recorded = false; });
      control.addEventListener('input', () => {
        if (!recorded) { remember(); recorded = true; }
        writeAxis(index, axis, control.valueAsNumber);
      });
      return control;
    });
    grid.append(element('strong', {}, label), ...pair);
    return pair;
  });
  return () => {
    for (const [index, pair] of fields.entries()) {
      for (const [axis, control] of pair.entries()) control.value = coordinates(index, axis);
    }
  };
}

const finiteCorners = points => points.every(point => point.every(Number.isFinite));
const undoKey = event => (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !event.shiftKey;

function cornerDimensions(points, { resolutionM }, axis, unit) {
  if (!finiteCorners(points)) return '宽度（进深） — · 长度 —';
  const { depth, length, angle } = shelfGeometry(points, ...resolutionM, axis);
  const [rx, ry] = resolutionM;
  const gridScale = direction => Math.hypot(Math.cos(direction) / rx, Math.sin(direction) / ry);
  const size = (metres, direction) => {
    if (unit === 'grid') return (metres * gridScale(direction)).toFixed(2) + ' 格';
    if (unit === 'm') return metres.toFixed(3) + ' m';
    return (metres * 1000).toFixed(0) + ' mm (' + metres.toFixed(3) + ' m)';
  };
  return '宽度（进深） ' + size(depth, angle + Math.PI / 2) + ' · 长度 ' + size(length, angle);
}

function disambiguatedNames(shelf, label) {
  const names = shelf.cornersGrid.map((_, index) => shelfCornerName(label, index));
  return names.map((name, index) => names.indexOf(name) === names.lastIndexOf(name)
    ? name : name + ' · ' + geometryCornerName(shelf.axis, index));
}

class CornerEditor {
  kind = 'corners';
  submitLabel = '保存几何修改';
  hoveredCorner = null;

  constructor(app, shelf) {
    this.app = app;
    this.grid = element('div', { className: 'corner-grid' });
    this.description = element('small');
    this.dimensions = element('output');
    this.unit = select('长宽单位', [['mm', 'mm'], ['m', '坐标 m'], ['grid', '栅格']], 'mm');
    this.unit.addEventListener('change', () => this.refreshReadouts());
    this.collapse = button('收起点位', () => this.togglePoints(), { 'data-corner-collapse': true, 'aria-expanded': 'true' });
    this.orthogonal = input('书架直角', { type: 'checkbox', checked: true });
    this.parallel = input('对边/邻边平行', { type: 'checkbox', checked: true });
    this.equalAxes = input('X/Y 等值', { type: 'checkbox', checked: true });
    this.snapNote = element('small', { role: 'status' });
    this.warning = element('small', { className: 'form-warning', hidden: true }, '未保存修改');
    this.back = button('撤销上一步', () => this.undoChange(), { disabled: true });
    this.body = element('div', { className: 'form-stack' },
      element('div', { className: 'corner-dimensions form-row' }, this.dimensions, this.unit, this.collapse),
      this.description, this.grid,
      element('div', { className: 'form-row corner-snap-options' },
        element('label', {}, this.orthogonal, '书架直角'),
        element('label', {}, this.parallel, '对边/邻边平行'),
        element('label', {}, this.equalAxes, 'X/Y 等值')), this.snapNote,
      element('div', { className: 'form-row' }, this.back, this.warning));
    this.setPointsCollapsed(app.context().cornerPointsCollapsed === true);
    this.loadShelf(shelf);
  }

  get title() { return this.shelf.displayCode + ' · 编辑四角'; }
  get hint() { return '正在编辑 ' + this.shelf.displayCode + ' · 单击或拖动控制点，也可输入节点 CSV 坐标（m）'; }
  get frameCorners() { return this.saved; }
  shelfId() { return this.shelf.id; }
  isDirty() { return this.points.some((point, i) => point.some((value, axis) => value !== this.saved[i][axis])); }
  dirty() { return this.isDirty(); }

  loadShelf(shelf) {
    const { parse, calibration, shelfLabels } = this.app.context();
    this.shelf = shelf;
    this.parse = parse;
    this.offsetM = calibration?.offsetM;
    this.saved = shelf.cornersGrid;
    this.points = structuredClone(this.saved);
    this.names = disambiguatedNames(shelf, shelfLabels?.byShelf?.get(shelf.id));
    this.selectedCorner = 0;
    this.hoveredCorner = null;
    this.drag = undefined;
    this.snap = undefined;
    this.undo = [];
    this.grid.replaceChildren(...['点位', 'X（m）', 'Y（m）'].map(label => element('small', {}, label)));
    this.description.textContent = calibratedCornerCoordinates(this.saved[0], parse, this.offsetM)
      ? '节点 CSV 坐标（m），保存前可撤销。' : '节点 CSV 坐标不可用。';
    this.refreshInputs = cornerInputs(this.grid, this.names, (index, axis) => this.coordinates(index, axis),
      (index, axis, value) => this.writeCoordinate(index, axis, value), () => this.remember());
    this.refresh();
    return this;
  }

  togglePoints() {
    this.setPointsCollapsed(!this.pointsCollapsed);
    void this.app.setCornerPointsCollapsed(this.pointsCollapsed);
  }

  setPointsCollapsed(collapsed) {
    this.pointsCollapsed = collapsed;
    this.grid.hidden = collapsed;
    this.description.hidden = collapsed;
    this.collapse.textContent = collapsed ? '展开点位' : '收起点位';
    this.collapse.setAttribute('aria-expanded', String(!collapsed));
    this.body.closest('.editor-panel')?.classList.toggle('collapsed', collapsed);
    const viewport = this.body.closest('#viewport');
    if (viewport) constrainFloatingPanels(viewport);
  }

  visiblePoints() {
    return this.points.map((point, index) =>
      point.map((value, axis) => Number.isFinite(value) ? value : this.saved[index][axis]));
  }

  coordinates(index, axis) {
    if (!Number.isFinite(this.points[index][axis])) return '';
    const point = this.points[index].map((value, i) => Number.isFinite(value) ? value : this.saved[index][i]);
    const pair = calibratedCornerCoordinates(point, this.parse, this.offsetM);
    return pair ? String(pair[axis]) : '';
  }

  writeCoordinate(index, axis, value) {
    this.selectedCorner = index;
    if (String(value) !== this.coordinates(index, axis)) {
      this.points[index][axis] = cornerGridAxis(value, axis, this.parse, this.offsetM);
    }
    this.refresh(false);
  }

  remember() { this.undo.push(structuredClone(this.points)); }

  undoChange() {
    if (!this.undo.length) return;
    this.points = this.undo.pop();
    this.snap = undefined;
    this.refresh();
  }

  refreshReadouts() {
    this.dimensions.textContent = cornerDimensions(this.points, this.parse, this.shelf.axis, this.unit.value);
    const hint = this.snap?.labels.join(' · ') || '按住 Alt 暂停吸附';
    if (this.snapNote.textContent !== hint) this.snapNote.textContent = hint;
  }

  refresh(updateInputs = true) {
    if (updateInputs) this.refreshInputs();
    this.refreshReadouts();
    this.back.disabled = !this.undo.length;
    this.warning.hidden = !this.isDirty();
    this.diagnostic?.('');
    this.app.repaint();
  }

  movePoint(location, view) {
    if (!this.drag.moved) this.remember();
    this.drag.moved = true;
    const { snapshot, layout } = this.app.context();
    const { parse, shelf, selectedCorner } = this;
    this.snap = snapShelfCorner(selectedCorner, this.points, {
      gridXY: location.gridXY, parse, transform: createViewTransform(parse, view), snapshot,
      shelfId: shelf.id, regionId: shelf.regionId, showAuxiliaries: layout.showAuxiliaries,
      shelfRightAngle: this.orthogonal.checked, equalAxes: this.equalAxes.checked,
      oppositeParallel: this.parallel.checked, parallel: this.parallel.checked,
      perpendicularEdge: this.parallel.checked, altKey: location.altKey,
    });
    this.points[selectedCorner] = this.snap.gridXY;
    this.refresh();
  }

  confirm() {
    const error = finiteCorners(this.points)
      ? quadError(this.points, Math.sign(twiceArea(this.saved)), mapMetrics(this.parse))
      : '请输入有效的四角米制坐标。';
    if (error) return invalidEdit(error);
    return { kind: 'shelf.updateGeometry', shelfId: this.shelf.id, cornersGrid: this.points };
  }

  overlays() {
    const points = this.visiblePoints();
    return [
      { ...boundary(points), avoidCorners: points, labels: labelPoints(points, index => this.names[index]) },
      ...(this.snap?.guides ?? []).map(guide => ({ ...guide, close: false, stroke: '#63B3ED', dash: [5, 3] })),
      {
        cornerHandles: { points, selectedIndex: this.selectedCorner, hoveredIndex: this.hoveredCorner },
        rightAngles: this.snap?.rightAngles, stroke: '#FFD15C',
      },
    ];
  }

  hitCorner(screen, view) {
    return hitTestCorner(screen, { parse: this.parse, view, corners: this.visiblePoints(), tolerance: 10 })?.index ?? null;
  }

  hoverCorner(index) {
    if (this.hoveredCorner === index) return;
    this.hoveredCorner = index;
    this.app.repaint();
  }

  cursor() {
    if (this.drag) return 'grabbing';
    return this.hoveredCorner === null ? '' : 'pointer';
  }

  pointer(stage, location, screen, view) {
    if (stage === 'leave') this.hoverCorner(null);
    else if (stage === 'hover') this.hoverCorner(this.hitCorner(screen, view));
    else if (stage === 'down') {
      const index = this.hitCorner(screen, view);
      if (index === null) {
        this.hoverCorner(null);
        return 'miss';
      }
      this.selectedCorner = index;
      this.hoveredCorner = index;
      this.drag = { moved: false };
      this.app.repaint();
    } else if (this.drag) {
      if (location.inside && (stage === 'move' || (stage === 'up' && this.drag.moved))) this.movePoint(location, view);
      if (stage === 'up') this.cancelPointer(this.hitCorner(screen, view));
    }
    return true;
  }

  cancelPointer(hoveredCorner = null) {
    this.drag = undefined;
    this.hoveredCorner = hoveredCorner;
    this.snap = undefined;
    this.refreshReadouts();
    this.app.repaint();
  }

  key(event) {
    if (!undoKey(event)) return false;
    this.undoChange();
    return true;
  }
}

export function cornerEditor(app, shelf) {
  return new CornerEditor(app, shelf);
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
        : [`点击${newShelfCornerName(0)}。`, `点击${newShelfCornerName(1)}。`, '点击对侧确定进深。'][points.length];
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
    kind: 'draw-shelf', title: '手工补建 · 三点画架', submitLabel: '确认添加',
    body: element('div', { className: 'form-stack' }, summary, error,
      element('div', { className: 'form-row' }, copyAction, back, reset)), pointer,
    overlays() {
      const items = [];
      if (base) {
        items.push({ ...boundary(base), markers: true, labels: labelPoints(base, newShelfCornerName) });
        for (const corners of copies) items.push(boundary(corners));
        if (running && tentative) {
          const proposed = copyShelfRectangle({ corners: base }, tentative, mapMetrics(app.context().parse));
          if (proposed.corners) items.push({ ...boundary(proposed.corners), stroke: '#f4bf74' });
        }
      } else if (points.length || tentative) {
        const guide = tentative ? [...points, tentative] : points;
        items.push({ ...boundary(guide), close: false, markers: true, labels: labelPoints(points, newShelfCornerName) });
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

function regionRectangleGesture(update, apply) {
  let anchor;
  let preview;
  function clear() { anchor = undefined; preview = undefined; }
  return {
    clear,
    points: () => preview,
    pointer(stage, location, screen) {
      if (stage === 'down') {
        if (!location.inside) return false;
        anchor = { screen, gridXY: location.gridXY };
      } else if (anchor && (stage === 'move' || stage === 'up')) {
        const [x1, y1] = anchor.gridXY;
        const [x2, y2] = location.gridXY;
        const drag = Math.hypot(screen[0] - anchor.screen[0], screen[1] - anchor.screen[1]);
        preview = location.inside && drag > 4 && x1 !== x2 && y1 !== y2
          ? [[x1, y1], [x2, y1], [x2, y2], [x1, y2]] : undefined;
        if (stage === 'up') {
          if (preview) apply(preview);
          clear();
        }
      }
      update();
      return true;
    },
  };
}

export function regionBoundaryEditor(app, region, initial) {
  let points = region ? structuredClone(region.boundaryGrid) : initial ? [initial] : [];
  let target;
  let tentative;
  const summary = element('p', { className: 'muted' });
  const error = element('p', { className: 'form-error' });
  const mode = select('绘制方式', [['polygon', '逐点绘制'], ['rectangle', '拖拽矩形']], 'polygon');
  const rectangle = regionRectangleGesture(update, next => { points = next; });
  const rectangular = () => mode.value === 'rectangle';
  function update() {
    summary.textContent = rectangular() ? '在地图上沿对角线拖拽，绘制矩形边界。'
      : region ? '拖动控制点调整边界，或重画整个轮廓。' : `按顺序点击区域边界，已选择 ${points.length} 个点。`;
    remove.hidden = rectangular();
    error.textContent = '';
    app.repaint();
  }
  function resetGesture() {
    target = undefined;
    tentative = undefined;
    rectangle.clear();
    update();
  }
  const redraw = button('重画边界', () => { points = []; resetGesture(); });
  const remove = button('撤回末点', () => { points.pop(); update(); });
  mode.addEventListener('change', resetGesture);
  function pointer(stage, location, screen, view) {
    if (rectangular()) return rectangle.pointer(stage, location, screen);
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
    submitLabel: '保存区域', body: element('div', { className: 'form-stack' }, field('绘制方式', mode), summary, error,
      element('div', { className: 'form-row' }, remove, redraw)), pointer, cancelPointer: resetGesture,
    overlays() {
      const preview = rectangle.points();
      const visiblePoints = preview ?? (!region && tentative ? [...points, tentative] : points);
      return visiblePoints.length ? [{ ...boundary(visiblePoints), markers: true, labels: labelPoints(preview ?? points) }] : [];
    },
    key(event) {
      if (!rectangular() && event.key === 'Backspace' && points.length) { points.pop(); update(); return true; }
      if (isEnter(event)) { void app.run('draft.save'); return true; }
      return false;
    },
    confirm() {
      const issue = polygonError(points, mapMetrics(app.context().parse));
      if (issue) { error.textContent = issue; return invalidEdit(issue); }
      if (region) return { kind: 'region.update', regionId: region.id, boundaryGrid: points };
      return { kind: 'region.create', boundaryGrid: points };
    },
    needsPreview: () => true,
  };
}
