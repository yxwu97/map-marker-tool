import { mapMetrics } from '../../../../shared/map/index.js';
import { mergedCorners, shelfAsGeometry } from '../../../../shared/annotations/index.js';
import { button, element, field, input, select } from '../../core/dom.js';
import { invalidEdit } from './geometry.js';

export function regionChoices(context, allowKeep = false) {
  return [...(allowKeep ? [['keep', '保持原区域']] : []), ['', '未分配'],
    ...(context.snapshot?.regions ?? []).map(region => [region.id, region.displayCode + ' ' + region.name])];
}

function faceFields(shelf, { batch = false } = {}) {
  const info = shelf?.faceConfig;
  const axis = shelf?.axis ?? 0;
  const active = input('启用 A/B 面点名', { type: 'checkbox', checked: !!info });
  const edge = select('A 面长边', [
    [String(axis), `P${axis + 1} → P${(axis + 1) % 4 + 1}`],
    [String(axis + 2), `P${axis + 3} → P${(axis + 3) % 4 + 1}`],
  ], String(info?.edge ?? axis));
  const start = select('A 面首角', [], '');
  const a = input('A 面列数', { type: 'number', min: 1, step: 1, value: info?.a ?? '' });
  const b = input('B 面列数', { type: 'number', min: 1, step: 1, value: info?.b ?? '' });
  function refreshStart(value) {
    const e = Number(edge.value);
    const possible = [e, (e + 1) % 4];
    start.replaceChildren(...possible.map(i => element('option', { value: i }, 'P' + (i + 1))));
    start.value = String(possible.includes(value) ? value : possible[1]);
  }
  edge.addEventListener('change', () => refreshStart(info?.start));
  refreshStart(info?.start);
  const controls = element('div', { className: 'form-row', hidden: !active.checked },
    batch ? null : [field('A 面长边', edge), field('A 面首角', start)],
    field('A 面列数', a), field('B 面列数', b));
  active.addEventListener('change', () => { controls.hidden = !active.checked; });
  function value() {
    if (!active.checked) return null;
    const columns = [a.valueAsNumber, b.valueAsNumber];
    if (!columns.every(number => Number.isSafeInteger(number) && number > 0)) return undefined;
    return { a: columns[0], b: columns[1], ...(batch ? {} : { edge: Number(edge.value), start: Number(start.value) }) };
  }
  return { body: [element('label', { className: 'form-row' }, active, '设定 A/B 面点名'), controls], value };
}

export function businessEditor(app, shelf) {
  const business = input('业务编号', { value: shelf.businessCode ?? '', maxlength: 120, placeholder: '留空表示未分配' });
  const region = select('归属区域', regionChoices(app.context()), shelf.regionId ?? '');
  const faces = faceFields(shelf);
  return {
    kind: 'business', title: shelf.displayCode + ' · 编辑编号、区域与 A/B 面', submitLabel: '保存属性',
    body: element('div', { className: 'form-stack' }, field('业务编号', business), field('归属区域', region), faces.body),
    confirm() {
      const faceConfig = faces.value();
      return faceConfig === undefined ? invalidEdit('请填写 A/B 面的正整数列数。') : {
        kind: 'shelf.updateBusiness', shelfId: shelf.id, businessCode: business.value, regionId: region.value || null, faceConfig,
      };
    },
  };
}

export function batchEditor(app, shelfIds, initial = 'region') {
  const operation = select('批量操作', [['region', '批量设置区域'], ['face', '批量设置 A/B 面'], ['review', '批量设置复核状态']],
    initial);
  const region = select('归属区域', regionChoices(app.context()), '');
  const state = select('复核状态', [['reviewed', '已复核'], ['pending', '待复核']], 'reviewed');
  const faces = faceFields(null, { batch: true });
  const body = element('div', { className: 'form-stack' });
  function show() {
    const fields = { region: field('归属区域', region), face: faces.body, review: field('复核状态', state) };
    body.replaceChildren(...[field('批量操作', operation), fields[operation.value]].flat());
  }
  operation.addEventListener('change', show);
  show();
  return {
    kind: 'batch', title: `批量处理 · ${shelfIds.length} 架`, submitLabel: '应用批量设置', body,
    needsPreview: () => true,
    confirm() {
      if (operation.value === 'region') return { kind: 'shelf.batchSet', shelfIds, regionId: region.value || null };
      if (operation.value === 'review') return { kind: 'shelf.batchSet', shelfIds, reviewState: state.value };
      const faceConfig = faces.value();
      return faceConfig === undefined ? invalidEdit('请填写 A/B 面的正整数列数。')
        : { kind: 'shelf.batchSet', shelfIds, faceConfig };
    },
  };
}

export function mergeEditor(app, shelves) {
  const main = select('合并主架', shelves.map(shelf => [shelf.id, shelf.displayCode]), shelves[0].id);
  const preview = element('p', { className: 'muted' });
  const map = mapMetrics(app.context().parse);
  const current = () => [shelves.find(shelf => shelf.id === main.value), shelves.find(shelf => shelf.id !== main.value)];
  function update() {
    const [first, second] = current();
    preview.textContent = `保留 ${first.displayCode} 的编号、A/B 面和归属。次架 ${second.displayCode} 纳入已合并清单。`;
    app.repaint();
  }
  main.addEventListener('change', update);
  update();
  return {
    kind: 'merge', title: '两架合并与结果预览', submitLabel: '确认合并',
    body: element('div', { className: 'form-stack' }, field('作为主架保留', main), preview),
    overlays() {
      const [first, second] = current();
      const outline = mergedCorners(shelfAsGeometry(first), shelfAsGeometry(second), map);
      const originals = shelves.map(shelf => ({ points: shelf.cornersGrid, stroke: '#f4bf74', fill: '#f4bf7422' }));
      if (outline) originals.push({ points: outline, stroke: '#75e4c2', fill: '#75e4c21a', dash: [5, 3] });
      return originals;
    },
    needsPreview: () => true,
    confirm: () => ({ kind: 'shelf.merge', shelfIds: shelves.map(s => s.id), mainShelfId: main.value }),
  };
}

export function restoreEditor(app, shelf) {
  const paired = shelf.lifecycle === 'merged';
  const region = select('归属区域', regionChoices(app.context(), true), 'keep');
  return {
    kind: 'restore', title: shelf.displayCode + (paired ? ' · 恢复两架' : ' · 恢复书架'), submitLabel: '确认恢复',
    body: element('div', { className: 'form-stack' },
      element('p', { className: 'muted' }, paired ? '复核主架和次架的恢复条件，恢复后重新检查编号。' : '核对原位置和区域，可调整恢复后的归属。'),
      field('归属区域', region)),
    overlays: () => [{ points: shelf.cornersGrid, dash: [4, 3], stroke: '#75e4c2', fill: '#75e4c22c' }],
    needsPreview: () => true,
    confirm: () => ({ kind: paired ? 'shelf.unmerge' : 'shelf.restore', shelfId: shelf.id,
      ...(region.value === 'keep' ? {} : { regionId: region.value || null }) }),
  };
}

export function regionInspector(app, region) {
  const { status, readOnly } = app.context();
  const locked = status !== 'draft' || readOnly;
  const name = input('区域名称', { value: region.name, maxlength: 100 });
  const prefix = input('编号前缀', { value: region.prefix, maxlength: 64 });
  const custom = input('自定义前缀', { type: 'checkbox', checked: region.prefixCustom });
  const major = select('区域主轴', [['column', '按列'], ['row', '按行']], region.rule.majorAxis);
  const columns = select('列顺序', [['ltr', '从左到右'], ['rtl', '从右到左']], region.rule.columnOrder);
  const rows = select('行顺序', [['ttb', '从上到下'], ['btt', '从下到上']], region.rule.rowOrder);
  const snake = input('蛇形折返', { type: 'checkbox', checked: region.rule.snake });
  const number = select('起号方式', [['independent', '区域独立'], ['continue', '跨区接续']], region.rule.numberingMode);
  const first = input('起始架号', { type: 'number', min: 1, step: 1, value: region.rule.startRack });
  const error = element('p', { className: 'form-error', role: 'status' });
  const commands = {
    edit: event => app.run('region.boundary', { regionId: region.id }, event),
    layout: event => app.run('region.layout', { regionId: region.id }, event),
    move: delta => app.confirmCommand({ kind: 'region.reorder', regionId: region.id, delta }, '调整区域顺序'),
    remove: () => app.confirmCommand({ kind: 'region.remove', regionId: region.id }, '删除区域'),
  };
  function preview(event) {
    event.preventDefault();
    if (!name.value.trim() || custom.checked && !prefix.value.trim() ||
        !Number.isSafeInteger(first.valueAsNumber) || first.valueAsNumber < 1) {
      error.textContent = '请填写区域名称、有效前缀和正整数起号。';
      return;
    }
    void app.confirmCommand({
      kind: 'region.update', regionId: region.id, name: name.value, prefixCustom: custom.checked,
      ...(custom.checked ? { prefix: prefix.value } : {}),
      rule: { majorAxis: major.value, columnOrder: columns.value, rowOrder: rows.value,
        snake: snake.checked, numberingMode: number.value, startRack: first.valueAsNumber },
    }, '预览区域编号');
  }
  const adjustControls = () => {
    prefix.disabled = !custom.checked;
    first.readOnly = number.value === 'continue';
  };
  number.addEventListener('change', adjustControls);
  custom.addEventListener('change', adjustControls);
  prefix.addEventListener('input', () => { custom.checked = true; });
  adjustControls();
  const content = element('fieldset', { disabled: locked, className: 'form-stack' },
    field('系统编号', input('系统编号', { value: region.displayCode, readonly: true })),
    field('区域名称', name), field('编号前缀', prefix),
    element('label', { className: 'form-row' }, custom, '自定义前缀'),
    field('区域主轴', major), element('div', { className: 'form-row' }, field('列顺序', columns), field('行顺序', rows)),
    element('label', { className: 'form-row' }, snake, '蛇形折返'),
    element('div', { className: 'form-row' }, field('起号方式', number), field('起始架号', first)), error,
    element('div', { className: 'form-row' }, button('上移', () => commands.move(-1)), button('下移', () => commands.move(1)),
      button('编辑区域边界', commands.edit), button('成组排布…', commands.layout)),
    element('div', { className: 'form-row' }, element('button', { type: 'submit', className: 'primary' }, '预览编号并保存'),
      button('删除区域…', commands.remove)));
  return element('form', { className: 'region-form form-stack', onsubmit: preview }, content,
    element('h3', {}, '区域成果'), element('div', { className: 'form-row' },
      button('区域 JSON', () => app.run('region.json', { regionId: region.id })),
      button('区域裁图 PNG', () => app.run('region.png', { regionId: region.id }))));
}
