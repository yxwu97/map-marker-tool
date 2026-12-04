import { quadCenter } from '../../../../shared/annotations/geometry.js';
import { button, element, field, input, select } from '../../core/dom.js';
import {
  applyAndClose, discardPreview, draftBase, draftCommit, isCurrent, makePage, mountPreview,
} from './page.js';

const ranges = [['all', '全图'], ['box', '选框'], ['region', '区域']];
const categories = [['new', '新候选'], ['match', '匹配变更'], ['same', '保持'], ['conflict', '冲突']];
const categoryLabel = Object.fromEntries(categories);
const colors = { new: '#75E4C2', match: '#79A8F3', same: '#9BADB7', conflict: '#F4BF74' };
const pageSize = 40;
const canSelect = row => row.status === 'new' || row.status === 'match';

export function mountRecognition(options) {
  const { workbench, close, context, target } = options;
  const page = makePage(options, {
    id: 'recognition', title: '识别与校验', detail: '定位新候选、匹配变更与冲突，勾选后一次应用到草稿。',
    previewTitle: '底图与识别差异预览', action: '应用选中候选', writable: true,
  });
  const readOnly = Boolean(page.readOnly);
  const range = select('识别范围', ranges, target?.boxCorners ? 'box' : target?.regionId ? 'region' : 'all');
  const regions = context.snapshot.regions.map(region => [region.id, region.displayCode + ' ' + region.name]);
  const objects = new Map([...context.snapshot.shelves, ...context.snapshot.regions].map(item => [item.id, item]));
  const region = select('识别区域', regions.length ? regions : [['', '没有已标注区域']],
    target?.regionId ?? context.selectedRegionId ?? regions[0]?.[0]);
  const method = select('识别方法', [['contour', '轮廓清晰的书架'], ['sparse-pairs', '断续点列的书架']], 'contour');
  const regionField = field('识别区域', region);
  const methodField = field('识别方法', method);
  const scopeInfo = element('p', { className: 'tool-preview-note' });
  const run = button('运行识别与校验', detect, { className: 'tool-control-action', disabled: readOnly });
  const cancel = button('取消识别', cancelWork, { disabled: true });
  const progress = element('progress', { max: 1, value: 0, 'aria-label': '识别进度', hidden: true });
  const progressLabel = element('p', { className: 'tool-preview-note', role: 'status' });
  const resultPanel = element('section', { className: 'tool-recognition-results', hidden: true, 'aria-label': '识别差异' });
  const heading = element('h4', {}, '识别差异');
  const filter = select('候选类别', [['all', '全部候选'], ...categories, ['issues', '校验问题']], 'all');
  const resultRows = element('div', { className: 'tool-result-rows' });
  const pageLabel = element('span', { 'aria-live': 'polite' });
  const previous = button('上一页', () => { index -= 1; renderRows(); });
  const next = button('下一页', () => { index += 1; renderRows(); });
  const count = element('p', { className: 'tool-preview-note', 'aria-live': 'polite' });
  const selected = new Set();
  let box = target?.boxCorners ?? null;
  let result;
  let focus;
  let controller;
  let index = 0;
  let disposed = false;
  const commit = draftCommit(options, page);
  const preview = mountPreview(page.preview, context, {
    label: '识别范围和差异预览',
    onBox: {
      enabled: () => !readOnly && range.value === 'box',
      select(corners) {
        box = corners;
        invalidate();
        renderControls();
      },
    },
  });

  function renderControls() {
    range.disabled = readOnly;
    region.disabled = readOnly || !regions.length;
    method.disabled = readOnly;
    regionField.hidden = range.value !== 'region';
    methodField.hidden = range.value !== 'box';
    scopeInfo.textContent = range.value === 'box'
      ? box ? '已框选范围，可在预览地图重新拖拽。' : '在右侧预览地图拖拽，框出局部识别范围。'
      : range.value === 'region' ? '使用当前区域的边界作为识别范围。' : '扫描当前版本有效栅格。';
    run.disabled = readOnly || Boolean(controller) ||
      (range.value === 'box' && !box) || (range.value === 'region' && !region.value);
    cancel.disabled = !controller;
    progress.hidden = !controller;
    page.setAvailable(Boolean(result && selected.size));
    paint();
  }

  function paint() {
    const overlays = [];
    if (range.value === 'box' && box) overlays.push({ points: box, stroke: '#75E4C2', fill: '#75E4C228', dash: [5, 4] });
    for (const row of result?.rows ?? []) {
      if (focus?.id !== row.id && !selected.has(row.id)) continue;
      if (overlays.length >= pageSize && focus?.id !== row.id) continue;
      overlays.push({ points: row.replacement ?? row.corners, stroke: colors[row.status] ?? '#75E4C2',
        fill: '#75E4C225', lineWidth: 2, dash: [4, 3] });
    }
    const issueObject = objects.get(focus?.objectId);
    const focusShape = focus?.corners ?? issueObject?.cornersGrid ?? issueObject?.boundaryGrid;
    if (issueObject && focusShape) overlays.push({ points: focusShape, stroke: '#F4BF74', lineWidth: 2 });
    preview.setLayers({ overlays, focus: focusShape?.length === 4 ? quadCenter(focusShape)
      : focusShape?.[0] ?? null, regionId: range.value === 'region' ? region.value : context.selectedRegionId });
  }

  function focusItem(item) {
    focus = item;
    paint();
  }

  function renderRows() {
    if (!result) {
      resultPanel.hidden = true;
      page.setAvailable(false);
      return;
    }
    const { rows, issues } = result;
    const category = filter.value;
    const displayed = category === 'issues' ? issues : category === 'all' ? rows : rows.filter(row => row.status === category);
    const totalPages = Math.max(1, Math.ceil(displayed.length / pageSize));
    index = Math.max(0, Math.min(index, totalPages - 1));
    previous.disabled = index === 0;
    next.disabled = index + 1 === totalPages;
    pageLabel.textContent = (index + 1) + ' / ' + totalPages;
    count.textContent = categories.map(([id, name]) => name + ' ' + rows.filter(row => row.status === id).length)
      .concat(['校验问题 ' + issues.length, '已选 ' + selected.size]).join('　');
    resultRows.replaceChildren(...displayed.slice(index * pageSize, (index + 1) * pageSize).map(item =>
      category === 'issues' ? issueRow(item) : candidateRow(item)));
    if (!displayed.length) resultRows.append(element('p', { className: 'tool-preview-note' }, '此类别没有结果。'));
    resultPanel.hidden = false;
    page.setAvailable(selected.size > 0);
  }

  function issueRow(issue) {
    const item = objects.get(issue.objectId);
    return element('div', { className: 'tool-result-row' },
      element('strong', { className: 'tool-warning' }, issue.severity === 'error' ? '错误' : '提示'),
      element('span', {}, (item?.displayCode ? item.displayCode + ' · ' : '') + issue.message),
      button('定位', () => focusItem(issue), { disabled: !item }));
  }

  function candidateRow(row) {
    const label = [row.targetDisplayCode ?? row.candidateId ?? '候选 ' + row.id, row.targetBusinessCode]
      .filter(Boolean).join(' · ');
    const check = input('选择 ' + label, { type: 'checkbox', disabled: !canSelect(row) || readOnly });
    check.checked = selected.has(row.id);
    check.addEventListener('change', () => {
      if (check.checked) selected.add(row.id);
      else selected.delete(row.id);
      page.setAvailable(selected.size > 0);
      count.textContent = count.textContent.replace(/已选 \d+$/, '已选 ' + selected.size);
      paint();
    });
    const restore = row.restoreKind && button(row.restoreKind === 'shelf.restore' ? '恢复已删除' : '恢复已合并', async () => {
      if (await workbench.guardLeave() && isCurrent(workbench, context)) workbench.openRestore(row.targetId);
    });
    return element('div', { className: 'tool-result-row', 'data-candidate-id': row.id },
      check, element('strong', { className: 'tool-result-category ' + row.status }, categoryLabel[row.status]),
      element('span', {}, label, row.message ? element('small', {}, row.message) : null),
      button('定位', () => focusItem(row)), restore);
  }

  function cancelWork() {
    const ongoing = controller;
    controller = undefined;
    ongoing?.abort();
    progressLabel.textContent = '已取消识别。';
    page.report('作业已取消，草稿未写入。');
    renderControls();
  }

  function invalidate() {
    if (controller) cancelWork();
    discardPreview(workbench, context, result?.previewId);
    result = undefined;
    focus = undefined;
    selected.clear();
    index = 0;
    renderRows();
  }

  async function detect() {
    if (run.disabled) return;
    invalidate();
    progress.value = 0;
    progressLabel.textContent = '正在提交识别任务…';
    page.report('');
    const active = new AbortController();
    controller = active;
    renderControls();
    const params = { ...draftBase(context), range: range.value };
    if (range.value === 'region') params.regionId = region.value;
    if (range.value === 'box') Object.assign(params, { boxCorners: box, methodId: method.value });
    const response = await workbench.waitJob('tools.prepareRecognition', params, {
      signal: active.signal,
      onProgress(event) {
        if (disposed || controller !== active) return;
        progress.value = Number.isFinite(event.progress) ? Math.max(0, Math.min(1, event.progress)) : 0;
        progressLabel.textContent = '后台识别进行中 · ' + Math.round(progress.value * 100) + '%';
      },
    });
    if (disposed || controller !== active || !isCurrent(workbench, context)) {
      discardPreview(workbench, context, response.value?.previewId);
      return;
    }
    controller = undefined;
    if (response.ok) {
      result = response.value;
      filter.value = 'all';
      progressLabel.textContent = '识别完成，先核对差异再勾选。';
      renderRows();
    } else {
      progressLabel.textContent = '';
      page.report(response.message, 'error');
    }
    renderControls();
  }

  async function save() {
    if (readOnly || !result || !selected.size) {
      const message = '请勾选要应用的新候选或匹配变更。';
      page.report(message, 'error');
      return { ok: false, message };
    }
    const reply = await commit('tools.applyRecognition', {
      previewId: result.previewId, selectedIds: [...selected],
    });
    if (reply.ok) invalidate();
    return reply;
  }

  for (const control of [range, region, method]) control.addEventListener('change', () => {
    invalidate();
    renderControls();
  });
  filter.addEventListener('change', () => { index = 0; renderRows(); });
  resultPanel.append(element('div', { className: 'tool-result-heading' }, heading, filter),
    count, resultRows, element('div', { className: 'tool-result-pager' }, previous, pageLabel, next));
  page.preview.append(resultPanel);
  page.controls.append(field('识别范围', range), regionField, methodField, scopeInfo,
    element('div', { className: 'tool-recognition-actions' }, run, cancel), progress, progressLabel);
  renderControls();
  applyAndClose(page, save, workbench, close, '已应用所选识别候选，可撤销本次变更。');
  return {
    dirty: () => selected.size > 0,
    save,
    dispose() {
      disposed = true;
      controller?.abort();
      discardPreview(workbench, context, result?.previewId);
      preview.dispose();
      page.dispose();
    },
  };
}
