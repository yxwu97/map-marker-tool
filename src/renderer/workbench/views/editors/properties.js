import { mapMetrics } from '../../../../shared/map/index.js';
import {
  describeShelfBusinessCodes, describeShelfLabels, describeSnapshotNodes, estimateShelfColumns,
  findBusinessCodeConflicts, findDuplicateFormalNodeNames, formatShelfBusinessCode, isStructuredShelfBusiness,
  mergedCorners, normalizeFaceMode, parseRegionBusinessCode, planRegionBusinessNumbering, positiveInteger,
  resolveRegionContinuationGraph, SHELF_BUSINESS_CODE_RE, SHELF_FACE_MODES, shelfAsGeometry, shelfGeometry,
  snapshotGeometry, STRUCTURED_BUSINESS_SCHEME,
} from '../../../../shared/annotations/index.js';
import { button, element, field, input, select } from '../../core/dom.js';
import { geometryCornerName, shelfBusinessFaceLines, shelfFaceModeLabel } from '../shelf-corners.js';
import { invalidEdit } from './geometry.js';

export function regionChoices(context, allowKeep = false) {
  return [...(allowKeep ? [['keep', '保持原区域']] : []), ['', '未分配'],
    ...(context.snapshot?.regions ?? []).map(region => [region.id, region.displayCode + ' ' + region.name])];
}

const positiveField = (label, value) => input(label, { type: 'number', min: 1, step: 1, value });
const rackDigits = value => String(value).padStart(3, '0');
const businessRackInput = value => input('起始业务架号', {
  type: 'text', inputmode: 'numeric', maxlength: 3, value, placeholder: '001–999',
});
const businessRackNo = value => /^\d{1,3}$/.test(value) ? Number(value) : NaN;
const faceModeControl = (value, placeholder = false) => select('书架面型', [
  ...(placeholder ? [['', '请选择面型']] : []),
  ...SHELF_FACE_MODES.map(mode => [mode, shelfFaceModeLabel(mode)]),
], value);
const businessError = () => element('p', { className: 'form-error', 'data-business-code-error': true, role: 'status', hidden: true });
const businessPreview = () => element('ul', { className: 'vertex-preview-list business-code-preview', 'data-business-code-preview': true });

function faceFields(shelf, { batch = false, label } = {}) {
  const info = shelf?.faceConfig;
  const axis = shelf?.axis ?? 0;
  const legacyStart = info?.start !== undefined && info.columnAligned !== true;
  const active = input('启用 A/B 面点名', { type: 'checkbox', checked: positiveInteger(info?.a) });
  const edge = select('A 面长边', [
    [String(axis), '长边一 · 起端 → 末端'],
    [String(axis + 2), '长边二 · 起端 → 末端'],
  ], String(info?.edge ?? label?.aEdge ?? axis));
  const start = select('A 面首角', [], '');
  const a = positiveField('A 面节数', info?.a ?? label?.aColumns ?? label?.estimatedColumns ?? '');
  const b = positiveField('B 面节数', info?.b ?? label?.bColumns ?? label?.estimatedColumns ?? '');
  function refreshStart(value) {
    const e = Number(edge.value);
    const possible = [e, (e + 1) % 4];
    start.replaceChildren(...possible.map(i => element('option', { value: i }, geometryCornerName(axis, i))));
    start.value = String(possible.includes(value) ? value : possible[1]);
  }
  edge.addEventListener('change', () => refreshStart(info?.start));
  refreshStart(info?.start);
  const controls = element('div', { className: 'form-row', hidden: !active.checked },
    batch ? null : [field('A 面长边', edge), legacyStart ? field('A 面首角', start) : null],
    field('A 面节数', a), field('B 面节数', b));
  function setActive(value) { active.checked = value; controls.hidden = !value; }
  active.addEventListener('change', () => setActive(active.checked));
  function value() {
    if (!active.checked) return null;
    const sections = [a.valueAsNumber, b.valueAsNumber];
    if (!sections.every(positiveInteger)) return undefined;
    const direction = legacyStart ? { start: Number(start.value) } : { columnAligned: true };
    return { a: sections[0], b: sections[1], ...(batch ? {} : { edge: Number(edge.value), ...direction }) };
  }
  return { body: [element('label', { className: 'form-row' }, active, '分别设置 A/B 面列数'), controls],
    value, setActive, active, a, b, edge, start };
}

function prospectiveNumbering(context, shelf, patch) {
  const { snapshot, shelfLabels } = context;
  const shelves = snapshot.shelves.map(peer => peer.id === shelf.id ? { ...peer, ...patch } : peer);
  const source = snapshot.regions.find(region => region.id === shelf.regionId);
  const transfer = patch.regionId != null && patch.regionId !== shelf.regionId && source?.boundaryMode !== 'manual';
  const removeSource = transfer && source && !shelves.some(peer => peer.lifecycle === 'active' && peer.regionId === source.id);
  if (!removeSource) return { ...snapshot, shelves };
  const regions = snapshot.regions.filter(region => region.id !== source.id).map((region, order) => {
    const continuation = region.rule.continueFromRegionId === source.id;
    const startRack = shelfLabels?.byRegion?.get(region.id)?.effectiveStartRack ?? region.rule.startRack;
    const rule = continuation
      ? { ...region.rule, numberingMode: 'independent', continueFromRegionId: null, startRack } : region.rule;
    return { ...region, order, prefix: region.prefixCustom ? region.prefix : (order + 1) + '区', rule };
  });
  return { ...snapshot, shelves, regions };
}

function regionFace(context, shelf, regionId) {
  const chosen = context.snapshot.regions.find(region => region.id === regionId);
  return shelf.faceConfig ?? (!shelf.source?.namingCleared ? chosen?.rule.defaultFaceConfig : null);
}

function editedFaceConfig(shelf, label, controls, previous, changes) {
  if (!changes.columns && !changes.start) return {};
  const startColumn = changes.start ? controls.start.valueAsNumber : previous?.startColumn ?? 1;
  if (!positiveInteger(startColumn)) return invalidEdit('请输入正整数起始列号。');
  const edge = previous?.edge % 2 === shelf.axis ? previous.edge : label?.aEdge ?? shelf.axis;
  const face = changes.columns === 'faces' ? controls.faces.value() : null;
  if (face === undefined) return invalidEdit('请输入 A/B 面的正整数列数。');
  const count = controls.columns.valueAsNumber;
  if (changes.columns === 'manual' && !positiveInteger(count)) return invalidEdit('请输入正整数列数。');
  const numbers = changes.columns === 'manual' ? [count, count] : [previous?.a, previous?.b];
  const [a, b] = face ? [face.a, face.b] : changes.columns === 'auto' ? [] : numbers;
  const automatic = a === undefined && b === undefined;
  const visibleCounts = automatic ? [label?.estimatedColumns ?? 1] : [a, b];
  if (!visibleCounts.every(value => positiveInteger(value) && positiveInteger(startColumn + (value - 1)))) {
    return invalidEdit('末列号超出允许的范围。');
  }
  const directional = face ?? { edge, columnAligned: true };
  return { faceConfig: { ...directional, startColumn, ...(automatic ? {} : { a, b }) } };
}

function businessPatch(context, shelf, label, controls, changes) {
  const regionId = controls.region.value || null;
  const rackNumber = controls.rack.value === '' ? null : controls.rack.valueAsNumber;
  if (changes.rack && rackNumber !== null && !positiveInteger(rackNumber)) return invalidEdit('请输入正整数架号。');
  const face = editedFaceConfig(shelf, label, controls, regionFace(context, shelf, regionId), changes);
  if (face.ok === false) return face;
  if (changes.businessRack && !formatShelfBusinessCode(controls.regionCode(), businessRackNo(controls.businessRack.value))) {
    return invalidEdit('起始业务架号须在 001–999 范围内。');
  }
  const businessCode = controls.business.value.trim() || null;
  return {
    regionId, ...face, ...(changes.rack ? { rackNumber } : {}),
    ...(changes.faceMode ? { faceMode: controls.faceMode.value } : {}),
    ...(changes.business ? {
      businessCode, businessCodeScheme: SHELF_BUSINESS_CODE_RE.test(businessCode ?? '') ? STRUCTURED_BUSINESS_SCHEME : null,
    } : {}),
  };
}

function conflictMessage(regions, duplicate) {
  const parties = duplicate.regionIds.map((id, index) => {
    const region = regions.find(region => region.id === id);
    return (region ? `${region.name}（${region.displayCode}）` : '未归区') + ' · ' + duplicate.displayCodes[index];
  });
  return `顶点编号 ${duplicate.displayName} 重复（涉及 ${parties.join('、')}）。`;
}

function inspectBusinessChange(context, shelf, patch) {
  if (patch.ok === false) return { error: patch.message };
  const map = mapMetrics(context.parse);
  const snapshot = prospectiveNumbering(context, shelf, patch);
  const described = describeSnapshotNodes(snapshot, map);
  if (!described.ok) return { error: described.error };
  const current = described.shelves.find(row => row.shelfId === shelf.id);
  const { duplicates, error } = findDuplicateFormalNodeNames(snapshot, map);
  const first = duplicates.find(item => item.shelfIds.includes(shelf.id)) ?? duplicates[0];
  const business = inspectBusinessCodes(snapshot, shelf.id, map);
  return {
    current, duplicates, business,
    error: first ? conflictMessage(snapshot.regions, first) : error,
  };
}

function inspectBusinessCodes(snapshot, shelfId, map) {
  const shelf = snapshot.shelves.find(item => item.id === shelfId);
  const [conflict] = findBusinessCodeConflicts(snapshot.shelves);
  const raw = describeShelfBusinessCodes(shelf);
  if (!isStructuredShelfBusiness(shelf)) return { ...raw, error: conflict?.message ?? '' };
  const { regions, shelves } = snapshotGeometry(snapshot);
  const labels = describeShelfLabels(regions, shelves, map);
  const codes = labels.byShelf?.get(shelfId)?.business ?? raw;
  return { ...codes, error: conflict?.message || codes.error || raw.error };
}

function businessControls(context, shelf, label) {
  const previous = regionFace(context, shelf, shelf.regionId);
  const business = input('业务编号', { value: shelf.businessCode ?? '', maxlength: 120, placeholder: '留空表示未分配' });
  const region = select('归属区域', regionChoices(context), shelf.regionId ?? '');
  const faceMode = faceModeControl(normalizeFaceMode(shelf.faceMode));
  const businessRack = businessRackInput('');
  const businessRackField = field('起始业务架号', businessRack);
  const regionCode = () => context.snapshot.regions.find(item => item.id === region.value)?.businessCode;
  const rack = positiveField('架号', label?.rack ?? shelf.rackNumber ?? '');
  rack.placeholder = '自动排号';
  const columns = positiveField('列数', label?.aColumns ?? previous?.a ?? label?.estimatedColumns ?? 1);
  const start = positiveField('起始列号', previous?.startColumn ?? label?.startColumn ?? 1);
  const faces = faceFields(shelf, { label });
  return { business, region, rack, columns, start, faces, faceMode, businessRack, businessRackField, regionCode };
}

function bindBusinessCodeControls(controls, changes, refresh) {
  const { business, region, faceMode, businessRack, businessRackField, regionCode } = controls;
  function syncBusinessRack() {
    const prefix = regionCode();
    businessRackField.hidden = !prefix;
    const code = business.value.trim();
    businessRack.value = prefix && code.startsWith(prefix) && SHELF_BUSINESS_CODE_RE.test(code) ? code.slice(6) : '';
  }
  business.addEventListener('input', () => {
    changes.business = true;
    changes.businessRack = false;
    syncBusinessRack();
    refresh();
  });
  businessRack.addEventListener('input', () => {
    changes.businessRack = changes.business = true;
    const code = formatShelfBusinessCode(regionCode(), businessRackNo(businessRack.value));
    if (code) business.value = code;
    refresh();
  });
  businessRack.addEventListener('blur', () => {
    if (formatShelfBusinessCode(regionCode(), businessRackNo(businessRack.value))) {
      businessRack.value = rackDigits(businessRack.value);
    }
  });
  region.addEventListener('change', () => {
    changes.businessRack = false;
    syncBusinessRack();
    refresh();
  });
  faceMode.addEventListener('change', () => { changes.faceMode = true; refresh(); });
  syncBusinessRack();
}

function renderBusinessPreview(list, error, codes) {
  list.replaceChildren(...shelfBusinessFaceLines(codes).map(line => element('li', {}, line)));
  list.hidden = !list.childElementCount;
  error.hidden = !codes?.error;
  error.textContent = codes?.error ?? '';
}

function renderVertexPreview(preview, result) {
  const names = new Set(result.duplicates?.map(item => item.displayName));
  const nodes = result.current?.nodes ?? [];
  preview.list.replaceChildren(...nodes.map(node => element('li',
    { className: names.has(node.displayName) ? 'vertex-conflict' : undefined },
    `P${node.cornerIndex + 1} · ${node.displayName}`)));
  preview.error.hidden = !result.error;
  preview.error.textContent = result.error ?? '';
}

function currentRack(current) {
  if (!current) return '';
  return /^([0-9]+)架/.exec(current.nodes[0]?.displayName.slice(current.group.length))?.[1] ?? '';
}

function bindBusinessControls(controls, changes, label, refresh) {
  const { rack, columns, start, faces } = controls;
  const automatic = button('自动排号', () => { changes.rack = true; rack.value = ''; refresh(); });
  const recalculate = button('按架长重算', () => {
    changes.columns = 'auto';
    columns.value = label?.estimatedColumns ?? 1;
    faces.setActive(false);
    refresh();
  });
  rack.addEventListener('input', () => { changes.rack = true; refresh(); });
  start.addEventListener('input', () => { changes.start = true; refresh(); });
  columns.addEventListener('input', () => {
    changes.columns = 'manual';
    faces.a.value = faces.b.value = columns.value;
    refresh();
  });
  faces.active.addEventListener('change', () => {
    changes.columns = faces.active.checked ? 'faces' : 'auto';
    if (!faces.active.checked) columns.value = label?.estimatedColumns ?? 1;
    refresh();
  });
  for (const control of [faces.a, faces.b, faces.edge, faces.start]) {
    control.addEventListener(control.tagName === 'SELECT' ? 'change' : 'input', () => {
      changes.columns = 'faces';
      columns.value = faces.a.value;
      refresh();
    });
  }
  return { automatic, recalculate };
}

export function businessEditor(app, shelf) {
  const context = app.context();
  const label = context.shelfLabels?.byShelf?.get(shelf.id);
  const controls = businessControls(context, shelf, label);
  const { business, region, rack, columns, start, faces, faceMode, businessRackField } = controls;
  const changes = {};
  const preview = {
    list: element('ol', { className: 'vertex-preview-list', 'data-vertex-preview': true, 'aria-label': '顶点编号预览' }),
    error: element('p', { className: 'form-error vertex-conflict', 'data-vertex-conflict': true, role: 'status', hidden: true }),
  };
  const codePreview = businessPreview(), codeError = businessError();
  function refresh() {
    const patch = businessPatch(context, shelf, label, controls, changes);
    const result = inspectBusinessChange(context, shelf, patch);
    if (!changes.rack && !shelf.rackNumber) rack.value = currentRack(result.current);
    const previous = regionFace(context, shelf, region.value);
    if (!changes.start) start.value = previous?.startColumn ?? 1;
    if (!changes.columns) {
      const endName = result.current?.nodes.find(node => node.formal && /A面[0-9]+列E$/.test(node.displayName))?.displayName;
      const end = Number(/A面([0-9]+)列E$/.exec(endName)?.[1]);
      columns.value = positiveInteger(end) ? end - start.valueAsNumber + 1 : previous?.a ?? label?.estimatedColumns ?? 1;
    }
    renderVertexPreview(preview, result);
    renderBusinessPreview(codePreview, codeError, result.business);
    return { patch, error: result.error || result.business?.error };
  }
  bindBusinessCodeControls(controls, changes, refresh);
  const { automatic, recalculate } = bindBusinessControls(controls, changes, label, refresh);
  refresh();
  return {
    kind: 'business', title: shelf.displayCode + ' · 编辑编号、区域与 A/B 面', submitLabel: '保存属性',
    body: element('div', { className: 'form-stack' }, field('归属区域', region),
      element('div', { className: 'form-row' }, field('业务编号', business), businessRackField),
      field('书架面型', faceMode), codePreview, codeError,
      element('div', { className: 'form-row' }, field('架号', rack), automatic),
      element('div', { className: 'form-row' }, field('列数', columns), recalculate), field('起始列号', start),
      faces.body, preview.list, preview.error),
    confirm() {
      const { patch, error } = refresh();
      return error ? invalidEdit(error) : { kind: 'shelf.updateBusiness', shelfId: shelf.id, ...patch };
    },
  };
}

function regionBusinessFields(region) {
  const code = input('区域业务编号', {
    type: 'text', inputmode: 'numeric', maxlength: 6, value: region.businessCode ?? '', placeholder: '例如 010101',
  });
  const segmentLabels = ['馆编号', '楼编号', '区编号'];
  const segments = segmentLabels.map(label => input(label, { type: 'text', inputmode: 'numeric', maxlength: 2 }));
  const start = businessRackInput('001');
  function syncSegments() {
    for (const [i, segment] of segments.entries()) segment.value = code.value.slice(i * 2, i * 2 + 2);
  }
  function syncCode() {
    const digits = segments.map(segment => {
      const value = segment.value;
      return /^\d{1,2}$/.test(value) ? value.padStart(2, '0') : value;
    });
    code.value = digits.join('');
  }
  syncSegments();
  code.addEventListener('input', syncSegments);
  for (const segment of segments) {
    segment.addEventListener('input', syncCode);
    segment.addEventListener('blur', () => {
      if (/^\d$/.test(segment.value)) segment.value = segment.value.padStart(2, '0');
    });
  }
  start.addEventListener('blur', () => {
    if (/^\d{1,3}$/.test(start.value)) start.value = rackDigits(start.value);
  });
  return { code, segments, start, syncSegments, body: [
    field('区域业务编号', code, '馆、楼、区各两位数字。'),
    element('div', { className: 'form-row business-code-segments' },
      ...segments.map((segment, i) => field(segmentLabels[i], segment))),
    field('起始业务架号', start, '双面书架占两个连续架号，单面书架占一个。'),
  ] };
}

function previewRegionBusiness(context, region, code, start) {
  if (!parseRegionBusinessCode(code)) return { error: '区域业务编号须为 6 位数字。' };
  const { snapshot, shelfLabels } = context;
  const members = shelfLabels?.byRegion?.get(region.id);
  if (!members) return { error: shelfLabels?.error || '当前区域排号不可用。' };
  const shelvesById = new Map(snapshot.shelves.map(shelf => [shelf.id, shelf]));
  const plan = planRegionBusinessNumbering({
    orderedShelfIds: members.shelfIds, shelvesById, labelsByShelf: shelfLabels.byShelf,
    regionBusinessCode: code, startBusinessRack: start,
  });
  if (!plan.ok) return plan;
  const updated = new Map(plan.assignments.map(assignment => {
    const { shelfId, businessCode, businessCodeScheme } = assignment;
    return [shelfId, { ...shelvesById.get(shelfId), businessCode, businessCodeScheme }];
  }));
  const [conflict] = findBusinessCodeConflicts(snapshot.shelves.map(shelf => updated.get(shelf.id) ?? shelf));
  const shelves = [...updated.values()];
  const columnIssue = shelves.map(shelf => describeShelfBusinessCodes(shelf).error).find(Boolean);
  return { error: conflict?.message || columnIssue, total: updated.size, rows: shelves.slice(0, 8).map(shelf => {
    const label = shelfLabels.byShelf.get(shelf.id);
    const name = [label?.rackCode, shelf.displayCode, shelfFaceModeLabel(shelf.faceMode)].filter(Boolean).join(' · ');
    return name + ' → ' + shelfBusinessFaceLines(describeShelfBusinessCodes(shelf, label)).join(' / ');
  }) };
}

export function regionBusinessCodeEditor(app, region) {
  const context = app.context();
  const controls = regionBusinessFields(region);
  const { code, start, segments } = controls;
  const list = businessPreview(), error = businessError();
  const summary = element('p', { className: 'muted', role: 'status' });
  let clearing = false;
  let dirty = false;
  function refresh() {
    start.disabled = clearing;
    const result = clearing ? {} : previewRegionBusiness(context, region, code.value, businessRackNo(start.value));
    list.replaceChildren(...(result.rows ?? []).map(line => element('li', {}, line)));
    list.hidden = !list.childElementCount;
    error.hidden = !result.error || !dirty && !code.value;
    error.textContent = error.hidden ? '' : result.error;
    summary.textContent = clearing ? '清空区域编号，已分配的书架业务编号继续保留。' : result.total == null ? ''
      : `将更新 ${result.total} 架书架` + (result.total > 8 ? '，下方显示前 8 架。' : '。');
    return result;
  }
  function changed() { clearing = false; dirty = true; refresh(); }
  for (const field of [code, ...segments, start]) field.addEventListener('input', changed);
  const clear = button('清空区域业务编号', () => {
    clearing = dirty = true;
    code.value = '';
    controls.syncSegments();
    refresh();
  }, { disabled: !region.businessCode });
  refresh();
  return {
    kind: 'regionBusinessCode', title: region.displayCode + ' · 业务编号', submitLabel: '预览并保存',
    body: element('div', { className: 'form-stack' }, controls.body, clear, summary, list, error),
    needsPreview: () => true, dirty: () => dirty,
    confirm() {
      dirty = true;
      const result = refresh();
      if (result.error) return invalidEdit(result.error);
      return { kind: 'region.updateBusinessCode', regionId: region.id, businessCode: clearing ? null : code.value,
        ...(clearing ? {} : { startBusinessRack: businessRackNo(start.value) }) };
    },
  };
}

function summarizeShelfColumns({ snapshot, parse, shelfLabels }, shelfIds) {
  const shelves = new Map(snapshot.shelves.map(shelf => [shelf.id, shelf]));
  const groups = new Map();
  for (const id of shelfIds) {
    const shelf = shelves.get(id);
    if (!shelf) continue;
    const label = shelfLabels?.byShelf?.get(id);
    const estimate = label?.estimatedColumns ??
      estimateShelfColumns(shelfGeometry(shelf.cornersGrid, ...parse.resolutionM, shelf.axis).length);
    const a = label?.aColumns ?? shelf.faceConfig?.a ?? estimate;
    const b = label?.bColumns ?? shelf.faceConfig?.b ?? estimate;
    const key = a + '/' + b;
    if (!groups.has(key)) groups.set(key, { a, b, count: 0 });
    groups.get(key).count++;
  }
  const rows = [...groups.values()].sort((left, right) => left.a - right.a || left.b - right.b);
  const [first] = rows;
  const common = rows.length === 1 && first.a === first.b ? first.a : '';
  const format = ({ a, b }) => a === b ? a + ' 列' : 'A 面 ' + a + ' 列 / B 面 ' + b + ' 列';
  const single = shelfIds.length === 1;
  const message = single ? (first ? '当前所选：' + format(first) : '') :
    common !== '' ? `当前共 ${shelfIds.length} 个书架，均为 ${common} 列` :
      '当前列数分布：' + rows.map(row => `${row.count} 个书架 ${format(row)}`).join('，');
  return { common, message, shelfName: single ? shelves.get(shelfIds[0])?.displayCode : undefined };
}

export function batchEditor(app, shelfIds, initial = 'region') {
  const context = app.context();
  const { common, message, shelfName } = summarizeShelfColumns(context, shelfIds);
  const operation = select('批量操作', [
    ['region', '批量设置区域'], ['face', '批量设置 A/B 面'],
    ['faceMode', '批量设置单/双面'],
    ['columns', shelfName ? '设置列数' : '批量设置列数'], ['review', '批量设置复核状态'],
  ], initial);
  const region = select('归属区域', regionChoices(context), '');
  const state = select('复核状态', [['reviewed', '已复核'], ['pending', '待复核']], 'reviewed');
  const columns = positiveField('列数', common);
  const distribution = element('p', { className: 'muted', 'data-column-distribution': true }, message);
  if (message) {
    distribution.id = 'batch-column-distribution';
    columns.setAttribute('aria-describedby', distribution.id);
  }
  const faces = faceFields(null, { batch: true });
  const faceMode = faceModeControl('', true);
  const body = element('div', { className: 'form-stack' });
  let title = `批量处理 · ${shelfIds.length} 架`;
  if (initial === 'columns') title = shelfName ? shelfName + ' · 设置列数' : `批量设置列数 · ${shelfIds.length} 架`;
  function show() {
    const fields = { region: field('归属区域', region), face: faces.body, faceMode: field('书架面型', faceMode),
      columns: [message ? distribution : null, field('列数', columns)].filter(Boolean),
      review: field('复核状态', state) };
    body.replaceChildren(...[field('批量操作', operation), fields[operation.value]].flat());
  }
  operation.addEventListener('change', show);
  show();
  return {
    kind: 'batch', title, submitLabel: '应用批量设置', body,
    needsPreview: () => true,
    confirm() {
      if (operation.value === 'region') return { kind: 'shelf.batchSet', shelfIds, regionId: region.value || null };
      if (operation.value === 'review') return { kind: 'shelf.batchSet', shelfIds, reviewState: state.value };
      if (operation.value === 'faceMode') return faceMode.value
        ? { kind: 'shelf.batchSet', shelfIds, faceMode: faceMode.value } : invalidEdit('请选择书架面型。');
      if (operation.value === 'columns') return positiveInteger(columns.valueAsNumber)
        ? { kind: 'shelf.batchSet', shelfIds, columns: columns.valueAsNumber } : invalidEdit('请输入正整数列数。');
      const faceConfig = faces.value();
      return faceConfig === undefined ? invalidEdit('请填写 A/B 面的正整数节数。')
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
  const context = app.context();
  const previousId = shelf.restore?.regionId;
  const regionMissing = previousId != null && !context.snapshot.regions.some(region => region.id === previousId);
  const region = select('归属区域', regionChoices(context, !regionMissing), regionMissing ? '' : 'keep');
  return {
    kind: 'restore', title: shelf.displayCode + (paired ? ' · 恢复两架' : ' · 恢复书架'), submitLabel: '确认恢复',
    body: element('div', { className: 'form-stack' },
      element('p', { className: 'muted' }, paired ? '复核主架和次架的恢复条件，恢复后重新检查编号。' : '核对原位置和区域，可调整恢复后的归属。'),
      regionMissing ? element('p', { className: 'form-warning' }, '原区域已删除，默认恢复到未分配。') : null,
      field('归属区域', region)),
    overlays: () => [{ points: shelf.cornersGrid, dash: [4, 3], stroke: '#75e4c2', fill: '#75e4c22c' }],
    needsPreview: () => true,
    confirm: () => ({ kind: paired ? 'shelf.unmerge' : 'shelf.restore', shelfId: shelf.id,
      ...(region.value === 'keep' ? {} : { regionId: region.value || null }) }),
  };
}

function continuationSources({ snapshot, shelfLabels }, currentId) {
  const { regions } = snapshotGeometry(snapshot);
  const names = new Map(snapshot.regions.map(({ id, name }) => [id, name]));
  const sources = new Map();
  for (const region of regions) {
    if (region.id === currentId) continue;
    const numbering = shelfLabels?.byRegion?.get(region.id);
    if (!numbering) continue;
    const candidate = regions.map(item => item.id === currentId
      ? { ...item, numberingMode: 'continue', continueFromRegionId: region.id } : item);
    if (!resolveRegionContinuationGraph(candidate).ok) continue;
    const { endRack, effectiveStartRack, effectivePrefix } = numbering;
    const startRack = endRack === null ? effectiveStartRack : endRack + 1;
    if (!Number.isSafeInteger(startRack)) continue;
    const range = endRack === null ? `起始 ${startRack} 架` : `最大 ${endRack} 架`;
    sources.set(region.id, {
      startRack, effectivePrefix,
      label: `${region.displayCode} ${names.get(region.id)}（前缀 ${effectivePrefix} · ${range}）`,
    });
  }
  return sources;
}

function numberingFields(app, region) {
  const sources = continuationSources(app.context(), region.id);
  const { numberingMode, startRack, continueFromRegionId } = region.rule;
  const number = select('起号方式', [['independent', '区域独立'], ['continue', '跨区接续']], numberingMode);
  const source = select('接续源区域', [['', '请选择接续源区域'],
    ...[...sources].map(([id, { label }]) => [id, label])], continueFromRegionId ?? '');
  const first = input('起始架号', { type: 'number', min: 1, step: 1, value: startRack });
  const hint = element('small', { role: 'status' });
  const sourceField = field('接续源区域', source);
  sourceField.append(hint);
  let independentStart = first.value;
  function update() {
    const continuing = number.value === 'continue';
    const chosen = sources.get(source.value);
    sourceField.hidden = source.disabled = !continuing;
    source.required = first.readOnly = continuing;
    first.value = continuing ? chosen?.startRack ?? '' : independentStart;
    hint.textContent = chosen ? `沿用编号前缀 ${chosen.effectivePrefix}`
      : sources.size ? '请选择要接续的区域' : '当前地图没有可接续的区域';
  }
  first.addEventListener('input', () => { if (!first.readOnly) independentStart = first.value; });
  number.addEventListener('change', update);
  source.addEventListener('change', update);
  update();
  return {
    body: [element('div', { className: 'form-row' }, field('起号方式', number), field('起始架号', first)), sourceField],
    value() {
      const continuing = number.value === 'continue';
      if (continuing && !sources.has(source.value)) return invalidEdit('请选择有效的接续源区域。');
      const firstRack = continuing ? startRack : first.valueAsNumber;
      if (!Number.isSafeInteger(firstRack) || firstRack < 1) return invalidEdit('请输入正整数起号。');
      return { numberingMode: number.value, startRack: firstRack, continueFromRegionId: continuing ? source.value : null };
    },
  };
}

export function regionSettingsEditor(app, region) {
  const name = input('区域名称', { value: region.name, maxlength: 100 });
  const prefix = input('编号前缀', { value: region.prefix, maxlength: 64 });
  const custom = input('自定义前缀', { type: 'checkbox', checked: region.prefixCustom });
  const major = select('区域主轴', [['column', '按列'], ['row', '按行']], region.rule.majorAxis);
  const columns = select('列顺序', [['ltr', '从左到右'], ['rtl', '从右到左']], region.rule.columnOrder);
  const rows = select('行顺序', [['ttb', '从上到下'], ['btt', '从下到上']], region.rule.rowOrder);
  const snake = input('蛇形折返', { type: 'checkbox', checked: region.rule.snake });
  const numbering = numberingFields(app, region);
  function confirm() {
    if (!name.value.trim() || custom.checked && !prefix.value.trim()) {
      return invalidEdit('请填写区域名称和有效前缀。');
    }
    const rule = numbering.value();
    if (rule.ok === false) return rule;
    return {
      kind: 'region.update', regionId: region.id, name: name.value, prefixCustom: custom.checked,
      ...(custom.checked ? { prefix: prefix.value } : {}),
      rule: { majorAxis: major.value, columnOrder: columns.value, rowOrder: rows.value,
        snake: snake.checked, ...rule },
    };
  }
  prefix.disabled = !custom.checked;
  custom.addEventListener('change', () => { prefix.disabled = !custom.checked; });
  const body = element('div', { className: 'form-stack' },
    field('系统编号', input('系统编号', { value: region.displayCode, readonly: true })),
    field('区域名称', name), field('编号前缀', prefix),
    element('label', { className: 'form-row' }, custom, '自定义前缀'),
    field('区域主轴', major), element('div', { className: 'form-row' }, field('列顺序', columns), field('行顺序', rows)),
    element('label', { className: 'form-row' }, snake, '蛇形折返'),
    numbering.body);
  return {
    kind: 'regionSettings', title: region.displayCode + ' · 区域设置', submitLabel: '预览编号并保存',
    body, confirm, needsPreview: () => true,
  };
}
