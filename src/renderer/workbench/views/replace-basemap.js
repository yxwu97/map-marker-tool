import { createRasterCache, drawMap, fitMapView, zoomMapAt } from '../../canvas/index.js';
import { button, element, optionNumber } from '../core/dom.js';
import { deliveryDialogSize, deliveryTable } from './publish-dialog.js';

const comparisonLabels = {
  width: '栅格宽度', height: '栅格高度', originX: '原点 X', originY: '原点 Y',
  resolutionX: '分辨率 X', resolutionY: '分辨率 Y', axisConvention: '坐标方向',
  effectiveOffsetBytes: '有效栅格起点',
};

const comparisonText = { same: '一致', different: '有差异', unknown: '未证实' };
const metadataText = { fallback: '默认来源', default: '默认来源', unknown: '来源未证实' };

function formatComparison(field, value, metadata) {
  let shown = value;
  if (field.startsWith('origin')) shown = optionNumber(value) + ' m';
  if (field.startsWith('resolution')) shown = optionNumber(value, 4) + ' m/px';
  if (field === 'effectiveOffsetBytes') shown = value + ' B';
  if (field === 'axisConvention' && value === 'grid-center-x-right-y-up') shown = 'X 向右，Y 向上';
  return shown + (metadataText[metadata] ? ' · ' + metadataText[metadata] : '');
}

export function installReplaceBasemap(workbench) {
  workbench.registerCommand('map.replace', () => openReplaceBasemap(workbench));
}

export async function openReplaceBasemap(workbench) {
  if (!await workbench.guardLeave()) return;
  const context = workbench.context();
  const { sessionId, mapId, map, readOnly, version, view } = context;
  if (!map || readOnly) return;
  if (map.draftVersionId) {
    return workbench.notify('此地图已有草稿。请先在版本历史中结束或发布当前草稿。', {
      error: true, label: '查看历史版本', action: () => workbench.run('map.history'),
    });
  }
  const versionId = map.currentPublishedId;
  if (!versionId) return workbench.notify('更换底图需要已发布的来源版本。', { error: true });
  const scope = { sessionId, mapId, versionId };
  const loaded = version.versionId === versionId ? { ok: true, value: version }
    : await workbench.request('map.getVersion', scope);
  if (!loaded.ok) return workbench.notify(loaded.message, { error: true });
  const current = workbench.scope();
  if (current.sessionId !== sessionId || current.mapId !== mapId) return;
  const source = loaded.value;

  let authorization;
  let preview;
  let analysis;
  let closed = false;
  let choosing = false;
  let saving = false;
  let mutation;
  let mode = 'recognize';
  let overlayReady = false;
  let overlayView;
  const cache = createRasterCache({ maxBytes: 16 * 1024 * 1024 });
  const metadata = element('div', { className: 'form-stack', 'data-replace-status': true });
  const fileBox = element('div', { className: 'import-file' }, '请选择 .stcm 或 .stcmx 文件');
  const message = element('p', { className: 'form-error', role: 'status' });
  const confirm = button('导入并创建草稿', commit, { className: 'primary', disabled: true });
  const choose = button('选择底图…', pick);
  const cancel = button('取消', () => dismiss(modal.close));
  const acknowledge = element('input', { type: 'checkbox', onchange: actions });
  const overlay = element('canvas', {
    'aria-label': '新底图与发布版标注叠图',
    style: 'display:block;width:100%;height:160px;border:1px solid var(--stroke);border-radius:6px;',
  });
  const overlayTools = element('div', { style: 'display:flex;gap:7px;' },
    button('−', () => zoomOverlay(0.8), { 'aria-label': '缩小叠图' }),
    button('+', () => zoomOverlay(1.25), { 'aria-label': '放大叠图' }),
    button('适配叠图', () => { overlayView = undefined; paintOverlay(); }));
  overlay.addEventListener('wheel', event => {
    if (!preview || !overlayView) return;
    event.preventDefault();
    const { x, y } = overlay.getBoundingClientRect();
    zoomOverlay(event.deltaY > 0 ? 0.8 : 1.25, [event.clientX - x, event.clientY - y]);
  }, { passive: false });
  const modal = workbench.openModal({
    title: '确认更换底图', className: 'replace-basemap',
    body: element('div', { className: 'form-stack' },
      element('p', {}, map.name + ' · 来源 ' + source.versionLabel), fileBox, metadata, message),
    actions: [choose, cancel, confirm],
    onEscape: dismiss,
    onClose() { closed = true; clear(); cache.clear(); },
  });
  deliveryDialogSize(modal.panel, 660, 608);
  return modal;

  function dismiss(close) {
    if (!saving && !choosing) close();
  }

  function actions() {
    confirm.disabled = !preview || saving || choosing ||
      (mode === 'copy' && (!preview.canCopy || !overlayReady || !acknowledge.checked));
    choose.disabled = saving || choosing;
    cancel.disabled = saving;
  }

  function clear() {
    analysis?.abort();
    analysis = undefined;
    if (preview) void workbench.request('job.cancel', { sessionId, previewId: preview.previewId });
    if (authorization) void workbench.request('files.release', { token: authorization.token });
    preview = undefined;
    authorization = undefined;
    mutation = undefined;
    overlayReady = false;
    overlayView = undefined;
    acknowledge.checked = false;
    actions();
  }

  function paintOverlay() {
    overlayReady = false;
    if (!preview || !overlay.isConnected) return;
    const viewport = { width: overlay.clientWidth, height: overlay.clientHeight };
    if (!viewport.width || !viewport.height) return;
    overlayView ??= fitMapView(preview.parse, viewport, view);
    try {
      drawMap(overlay, {
        parse: preview.parse, grid: preview.grid, assetSha256: preview.asset.sha256,
        snapshot: mode === 'copy' ? source.snapshot : undefined, view: overlayView, viewport, cache,
      });
      overlayReady = true;
    } catch (error) {
      message.textContent = error.message || '无法绘制底图预览。';
    }
    actions();
  }

  function zoomOverlay(factor, point = [overlay.clientWidth / 2, overlay.clientHeight / 2]) {
    if (!preview || !overlayView) return;
    const scale = Math.min(8, Math.max(0.02, overlayView.scale * factor));
    overlayView = zoomMapAt(preview.parse, overlayView, point, scale);
    paintOverlay();
  }

  function switchMode(next) {
    if (saving || !preview || (next === 'copy' && !preview.canCopy)) return;
    mode = next;
    acknowledge.checked = false;
    showComparison();
  }

  function showComparison() {
    const { eligibility, comparison, canCopy, shelfCount, regionCount } = preview;
    const reason = eligibility === 'same' ? '底图基准一致，可选择继承标注。'
      : eligibility === 'unknown' ? '底图基准来源未证实，请重新识别。' : '底图基准有差异，请重新识别。';
    metadata.replaceChildren(
      element('strong', {}, reason),
      deliveryTable(['核对项', '发布版', '新底图', '结果'], comparison.map(item => [
        comparisonLabels[item.field] ?? item.field,
        formatComparison(item.field, item.before, item.sourceMetadata),
        formatComparison(item.field, item.after, item.targetMetadata),
        comparisonText[item.state],
      ]), 'max-height:148px;'),
      element('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' },
        button('不继承，重新识别', () => switchMode('recognize'), { 'aria-pressed': String(mode === 'recognize') }),
        button('复制当前版标注', () => switchMode('copy'), { 'aria-pressed': String(mode === 'copy'), disabled: !canCopy })),
      overlay, overlayTools,
      mode === 'copy'
        ? element('label', { style: 'display:flex;align-items:center;gap:7px;' },
          acknowledge, element('span', {}, '已核对新底图与原标注叠图'))
        : element('small', {}, `新底图识别出 ${shelfCount} 架候选、${regionCount} 个区域。`));
    requestAnimationFrame(paintOverlay);
    actions();
  }

  async function pick() {
    if (saving || choosing) return;
    choosing = true;
    actions();
    const response = await workbench.request('files.pick', { purpose: 'map-import' });
    choosing = false;
    actions();
    if (!response.ok) { message.textContent = response.message; return; }
    if (!response.value || closed) return;
    clear();
    authorization = response.value;
    choose.textContent = '重新选择';
    fileBox.replaceChildren(element('strong', {}, authorization.name),
      element('small', {}, '正在解析底图并识别书架…'));
    metadata.replaceChildren();
    message.textContent = '';
    const controller = new AbortController();
    analysis = controller;
    const result = await workbench.waitJob('map.prepareReplace', { ...scope, token: authorization.token }, {
      signal: controller.signal, onProgress: event => {
        if (analysis === controller) fileBox.lastElementChild.textContent =
          '正在解析底图… ' + Math.round((event.progress ?? 0) * 100) + '%';
      },
    });
    if (closed || analysis !== controller) return;
    analysis = undefined;
    if (!result.ok) {
      fileBox.lastElementChild.textContent = '底图准备失败';
      if (result.code !== 'JOB_CANCELLED') message.textContent = result.message;
      return;
    }
    preview = result.value;
    mode = 'recognize';
    fileBox.lastElementChild.textContent = 'SHA-256　' + preview.asset.sha256;
    showComparison();
  }

  async function commit() {
    if (confirm.disabled) return;
    const payload = { sessionId, mapId, previewId: preview.previewId, mode, overlayConfirmed: acknowledge.checked };
    const key = JSON.stringify(payload);
    if (mutation?.key !== key) mutation = { key, id: crypto.randomUUID() };
    saving = true;
    actions();
    message.textContent = '';
    const result = await workbench.request('map.commitReplace', { ...payload, mutationId: mutation.id });
    saving = false;
    if (closed) return;
    if (!result.ok) {
      message.textContent = result.message;
      if (result.code === 'PREVIEW_STALE') {
        clear();
        metadata.replaceChildren();
      }
      actions();
      return;
    }
    preview = undefined;
    modal.close();
    await workbench.acceptImport(result.value);
    workbench.notify('已创建 ' + result.value.version.versionLabel + ' 更换底图草稿。');
  }
}
