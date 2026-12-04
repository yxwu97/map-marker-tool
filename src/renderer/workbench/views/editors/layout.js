import { layoutShelves, quickLayoutOptions, shelfAsGeometry } from '../../../../shared/annotations/index.js';
import { mapMetrics } from '../../../../shared/map/index.js';
import { button, element, field, input, select } from '../../core/dom.js';
import { invalidEdit } from './geometry.js';
import { regionChoices } from './properties.js';

export function layoutEditor(app, shelves, regionId) {
  let options = quickLayoutOptions();
  let preview;
  const total = shelves.length;
  const base = select('基准架', shelves.map(shelf => [shelf.id, shelf.displayCode]), shelves[0]?.id);
  const restrict = select('限定区域', [['', '不限区域'], ...regionChoices(app.context()).slice(1)], regionId ?? '');
  const align = select('对齐位置', [['none', '保持'], ['start', '起端'], ['center', '中心'], ['end', '末端']], 'none');
  const spacing = select('净距', [['keep', '保持'], ['equal', '首末架之间均分'], ['specified', '指定净距']], 'keep');
  const sameDirection = input('同向', { type: 'checkbox' });
  const sameLength = input('等长', { type: 'checkbox' });
  const sameDepth = input('等宽', { type: 'checkbox' });
  const reverse = input('反向起排', { type: 'checkbox' });
  const gap = input('指定净距（米）', { type: 'number', step: 'any', min: 0, value: 0.8 });
  const length = input('基准长度（米）', { type: 'number', step: 'any', min: 0, placeholder: '沿用原尺寸' });
  const depth = input('基准宽度（米）', { type: 'number', step: 'any', min: 0, placeholder: '沿用原尺寸' });
  const anchor = select('基准约束点', [['center', '中心'], ['p1', '长边起端']], 'center');
  const problems = element('p', { className: 'form-warning', role: 'status' });
  const rows = element('ol', { className: 'preview-list' });
  const fields = { sameDirection, sameLength, sameDepth, reverse };

  function sync() {
    align.value = options.align;
    spacing.value = options.spacing;
    for (const [name, field] of Object.entries(fields)) field.checked = Boolean(options[name]);
    gap.disabled = spacing.value !== 'specified';
  }
  function recalculate() {
    const { snapshot, parse } = app.context();
    const ids = new Set(shelves.map(shelf => shelf.id));
    const region = snapshot.regions.find(region => region.id === restrict.value);
    preview = layoutShelves({
      selected: shelves.map(shelf => shelfAsGeometry(shelf)),
      unselected: snapshot.shelves.filter(shelf => shelf.lifecycle === 'active' && !ids.has(shelf.id))
        .map(shelf => shelfAsGeometry(shelf)),
      baseId: base.value, map: mapMetrics(parse), region: region?.boundaryGrid, options,
    });
    problems.textContent = [...new Set([...preview.errors, ...preview.warnings].map(problem => problem.message))].join('　');
    const display = new Map(shelves.map(shelf => [shelf.id, shelf.displayCode]));
    rows.replaceChildren(...preview.rows.map(row => element('li', {},
      `${display.get(row.id)}　位移 ${row.displacement.toFixed(3)} m` + (row.gap === null ? '' : `　净距 ${row.gap.toFixed(3)} m`))));
    app.repaint();
  }
  function update() {
    options = {
      ...Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.checked])),
      align: align.value, spacing: spacing.value, anchor: anchor.value,
      ...(gap.value ? { gap: gap.valueAsNumber } : {}),
      ...(length.value ? { length: length.valueAsNumber } : {}),
      ...(depth.value ? { depth: depth.valueAsNumber } : {}),
    };
    gap.disabled = spacing.value !== 'specified';
    recalculate();
  }
  const quick = element('div', { className: 'form-row' }, [
    ['start', '起端对齐'], ['center', '中心对齐'], ['end', '末端对齐'], ['sameDirection', '同向'],
    ['sameLength', '等长'], ['sameDepth', '等宽'], ['spacing', '均分净距'],
  ].map(([id, label]) => button(label, () => { options = quickLayoutOptions(id, options); sync(); recalculate(); })));
  const labels = { sameDirection: '同向', sameLength: '等长', sameDepth: '等宽', reverse: '反向起排' };
  const advanced = element('details', {}, element('summary', {}, '高级排布'),
    element('div', { className: 'form-stack' },
      element('div', { className: 'form-row' }, field('对齐位置', align), field('净距', spacing)),
      element('div', { className: 'form-row' }, field('指定净距（米）', gap), field('基准约束点', anchor)),
      element('div', { className: 'form-row' }, field('基准长度（米）', length), field('基准宽度（米）', depth)),
      element('div', { className: 'form-row' }, Object.entries(fields).map(([key, node]) =>
        element('label', { className: 'form-row' }, node, labels[key])))));
  const form = element('div', { className: 'form-stack', oninput: update },
    element('div', { className: 'form-row' }, field('基准架', base), field('限定区域', restrict)),
    quick, advanced, problems, rows);
  sync();
  recalculate();
  return {
    kind: 'layout', title: `成组排布 · ${total} 架`, submitLabel: '应用排布',
    body: form, baseShelfId: () => base.value,
    overlays: () => [
      ...shelves.map(shelf => ({ points: shelf.cornersGrid, stroke: '#f4bf74', dash: [4, 4] })),
      ...(preview?.rows ?? []).map(row => ({ points: row.corners, stroke: '#75e4c2', fill: '#75e4c224' })),
    ],
    confirm: () => preview?.ok ? {
      kind: regionId ? 'region.applyLayout' : 'shelf.applyLayout',
      shelfIds: shelves.map(shelf => shelf.id), baseId: base.value, options,
      ...(restrict.value ? { regionId: restrict.value } : regionId ? { regionId } : {}),
    } : invalidEdit(preview?.errors[0]?.message ?? '请生成有效排布预览。'),
    needsPreview: () => true,
  };
}
