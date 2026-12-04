import { inMap } from '../../../../shared/annotations/geometry.js';
import { formatExportCoord } from '../../../../shared/exports/index.js';
import { gridToWorld } from '../../../../shared/map/index.js';
import { button, element, field, input, select } from '../../core/dom.js';
import { applyAndClose, draftCommit, makePage, mountPreview, numberField, optionalNumber } from './page.js';

const paths = [['manualOffset', '无实测参考点'], ['reference', '实测参考点']];
const finitePair = pair => pair.length === 2 && pair.every(Number.isFinite);
const showPair = pair => '(' + pair.map(value => formatExportCoord(value) ?? '—').join(', ') + ') m';
const editablePoint = point => ({
  id: point.id, grid: point.gridXY.map(String), reference: point.referenceM?.map(String) ?? ['', ''],
});

export function mountCalibration(options) {
  const { workbench, close, context } = options;
  const page = makePage(options, {
    id: 'calibration', title: '导出坐标校准', detail: '将控制点的原坐标与节点 CSV 的米制偏移结果对照。',
    previewTitle: '控制点与导出坐标对照', action: '保存到草稿', writable: true,
  });
  const { version, parse } = context;
  const stored = version.calibration;
  const points = stored.controlPoints?.length
    ? stored.controlPoints.map(editablePoint)
    : [{ id: 'P01', grid: ['0', '0'], reference: ['', ''] }];
  const frozen = Boolean(page.readOnly);
  const mode = select('核对方式', paths, stored.review?.mode ?? 'manualOffset');
  mode.disabled = frozen;
  const x = numberField('X 偏移（m）', stored.offsetM.x, { disabled: frozen });
  const y = numberField('Y 偏移（m）', stored.offsetM.y, { disabled: frozen });
  const gridX = numberField('控制点栅格 X', points[0].grid[0], { disabled: frozen });
  const gridY = numberField('控制点栅格 Y', points[0].grid[1], { disabled: frozen });
  const refX = numberField('实测 X（m）', points[0].reference[0], { disabled: frozen });
  const refY = numberField('实测 Y（m）', points[0].reference[1], { disabled: frozen });
  const tolX = numberField('X 允差（m）', stored.review?.toleranceM?.x, { min: 0, disabled: frozen });
  const tolY = numberField('Y 允差（m）', stored.review?.toleranceM?.y, { min: 0, disabled: frozen });
  const basis = element('textarea', {
    'aria-label': '核对依据', maxlength: 2000, rows: 2, disabled: frozen,
    placeholder: '填写实测记录、现场说明或核对依据',
  }, stored.review?.basis ?? '');
  const choose = select('控制点', points.map(point => [point.id, point.id]), points[0].id);
  const confirm = input('人工确认', { type: 'checkbox', disabled: frozen });
  confirm.checked = stored.review?.confirmed === true;
  const confirmText = element('span');
  const acknowledgement = element('label', { className: 'tool-check tool-acknowledgement' }, confirm, confirmText);
  const compare = element('dl', { className: 'tool-coordinate-list' });
  const residual = element('p', { className: 'tool-preview-note' });
  const commit = draftCommit(options, page);
  let current = points[0];
  let dirty = false;

  const preview = mountPreview(page.preview, context, {
    label: '控制点地图预览，点击可设置格心坐标',
    showLabels: false,
    onPick: frozen ? undefined : point => {
      current.grid = point.map(String);
      showPoint(current);
      changed();
    },
  });

  function numericPair(values) {
    return values.map(value => String(value).trim() ? Number(value) : undefined);
  }

  function showPoint(point) {
    current = point;
    choose.value = point.id;
    [gridX.value, gridY.value] = point.grid;
    [refX.value, refY.value] = point.reference;
  }

  function syncPoints() {
    choose.replaceChildren(...points.map(point => element('option', { value: point.id }, point.id)));
  }

  const remove = button('移除', () => {
    if (points.length < 2) return;
    const index = points.indexOf(current);
    points.splice(index, 1);
    syncPoints();
    showPoint(points[Math.min(index, points.length - 1)]);
    changed();
  }, { 'aria-label': '移除控制点', disabled: frozen || points.length < 2 });

  const add = button('新增', () => {
    let next = 1;
    const ids = new Set(points.map(point => point.id));
    while (ids.has('P' + String(next).padStart(2, '0'))) next += 1;
    const point = { id: 'P' + String(next).padStart(2, '0'), grid: [...current.grid], reference: ['', ''] };
    points.push(point);
    syncPoints();
    showPoint(point);
    changed();
  }, { 'aria-label': '新增控制点', disabled: frozen });

  const reference = element('div', { className: 'tool-field-group' },
    element('div', { className: 'tool-field-pair' }, field('实测 X（m）', refX), field('实测 Y（m）', refY)),
    element('div', { className: 'tool-field-pair' }, field('X 允差（m）', tolX), field('Y 允差（m）', tolY)),
    field('核对依据', basis, '没有逐轴允差时，填写依据并确认实测差值。'));
  const verify = button('核对控制点', () => {
    if (render()) page.report('请核对所示坐标与残差。');
    else page.report('请先填写有效的控制点与 X、Y 偏移。', 'error');
  }, { className: 'tool-control-action' });

  function render() {
    const isReference = mode.value === 'reference';
    reference.hidden = !isReference;
    const tolerance = [optionalNumber(tolX), optionalNumber(tolY)];
    acknowledgement.hidden = isReference && finitePair(tolerance);
    confirmText.textContent = isReference ? '已人工核对当前实测差值'
      : '无实测参考点，已人工核对当前导出偏移';
    remove.disabled = frozen || points.length < 2;
    const grid = numericPair(current.grid);
    const gridValid = finitePair(grid) && inMap(grid, parse);
    const offset = [x.valueAsNumber, y.valueAsNumber];
    const world = gridValid ? gridToWorld(grid, parse) : null;
    const shifted = world && finitePair(offset) ? world.map((value, axis) => value + offset[axis]) : null;
    const fields = [['控制点', current.id], ['原坐标', world && showPair(world)], ['导出坐标', shifted && showPair(shifted)]];
    if (isReference) {
      const measured = numericPair(current.reference);
      const actual = finitePair(measured) ? measured : null;
      const difference = actual && shifted ? shifted.map((value, axis) => value - actual[axis]) : null;
      fields.push(['实测参考', actual && showPair(actual)], ['逐轴残差', difference && showPair(difference)]);
      const beyond = difference && finitePair(tolerance) &&
        difference.some((value, axis) => Math.abs(value) > tolerance[axis]);
      residual.textContent = beyond ? '本控制点残差超出逐轴允差。' : difference ? '残差按导出坐标减实测参考计算。'
        : '填写实测 X、Y 坐标后可查看残差。';
      residual.classList.toggle('tool-warning', Boolean(beyond));
    } else {
      residual.textContent = '核对代表点后勾选人工确认，偏移才会通过发布预检。';
      residual.classList.remove('tool-warning');
    }
    compare.replaceChildren(...fields.map(([label, value]) => element('div', {},
      element('dt', {}, label), element('dd', { 'data-coordinate': label }, value ?? '—'))));
    preview.setLayers({
      overlays: gridValid ? [{
        points: [grid], markers: true, stroke: '#75E4C2',
        labels: [{ point: grid, text: current.id, color: '#75E4C2', size: 13 }],
      }] : [],
    });
    return Boolean(shifted?.every(Number.isFinite));
  }

  function changed() {
    dirty = true;
    confirm.checked = false;
    page.report('');
    render();
  }

  choose.addEventListener('change', () => {
    showPoint(points.find(point => point.id === choose.value));
    render();
  });
  for (const [control, property, index] of [[gridX, 'grid', 0], [gridY, 'grid', 1],
    [refX, 'reference', 0], [refY, 'reference', 1]]) {
    control.addEventListener('input', () => {
      current[property][index] = control.value;
      changed();
    });
  }
  for (const control of [mode, x, y, tolX, tolY, basis]) control.addEventListener('input', changed);
  confirm.addEventListener('change', () => { dirty = true; });
  page.controls.append(
    element('div', { className: 'field' }, element('span', {}, '控制点'),
      element('div', { className: 'tool-point-actions' }, choose, add, remove)),
    element('div', { className: 'tool-field-pair' }, field('栅格 X', gridX), field('栅格 Y', gridY)),
    element('div', { className: 'tool-field-pair' }, field('X 偏移（m）', x), field('Y 偏移（m）', y)),
    field('核对方式', mode), reference, acknowledgement, verify);
  page.preview.append(compare, residual);

  function invalid(message) {
    page.report(message, 'error');
    return { ok: false, message };
  }

  async function save() {
    if (frozen) return invalid('当前版本只读。');
    const offsetM = { x: x.valueAsNumber, y: y.valueAsNumber };
    if (!Object.values(offsetM).every(Number.isFinite)) return invalid('请填写有限的 X、Y 偏移。');
    const controlPoints = [];
    for (const point of points) {
      const gridXY = numericPair(point.grid);
      if (!finitePair(gridXY) || !inMap(gridXY, parse)) return invalid(point.id + ' 的格心坐标超出地图范围或未填完整。');
      const entry = { id: point.id, gridXY };
      if (mode.value === 'reference' && point.reference.some(value => value !== '')) {
        const referenceM = numericPair(point.reference);
        if (!finitePair(referenceM)) return invalid(point.id + ' 的实测坐标须同时填写 X 和 Y。');
        entry.referenceM = referenceM;
      }
      controlPoints.push(entry);
    }
    let toleranceM;
    if (mode.value === 'reference' && (tolX.value || tolY.value)) {
      toleranceM = { x: tolX.valueAsNumber, y: tolY.valueAsNumber };
      if (!Object.values(toleranceM).every(value => Number.isFinite(value) && value >= 0)) {
        return invalid('逐轴允差须同时填写两个非负数。');
      }
    }
    const reply = await commit('tools.updateCalibration', {
      offsetM, mode: mode.value, controlPoints, toleranceM,
      confirmed: !acknowledgement.hidden && confirm.checked,
      basis: mode.value === 'reference' ? basis.value : '',
    });
    if (reply.ok) {
      dirty = false;
      if (reply.value.calibration.reviewState !== 'reviewed' && !reply.value.issues?.length) {
        page.report('偏移已保存，校准仍待核对。', 'warning');
      }
    }
    return reply;
  }

  render();
  applyAndClose(page, save, workbench, close, value => value.calibration.reviewState === 'reviewed'
    ? '导出坐标校准已保存并完成核对。' : '偏移已保存，校准仍待核对。');
  return { dirty: () => dirty, save, dispose() { preview.dispose(); page.dispose(); } };
}
