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

function matchesScope(workbench, base) {
  const current = workbench.draftBase();
  return current.sessionId === base.sessionId && current.mapId === base.mapId && current.versionId === base.versionId &&
    current.expectedRevision === base.expectedRevision;
}

async function openRestoreBeforeReplace(workbench, base, closeReplace) {
  const stale = '地图已更新，请重新打开更换底图后再恢复。';
  if (!matchesScope(workbench, base)) {
    workbench.notify(stale, { error: true });
    return;
  }
  if (!await workbench.guardLeave()) return;
  if (!matchesScope(workbench, base)) {
    workbench.notify(stale, { error: true });
    return;
  }
  const error = element('p', { className: 'form-error', role: 'status' });
  const params = { ...base, mutationId: crypto.randomUUID() };
  const cancel = button('取消', () => modal.close());
  const confirm = button('确认恢复', restore, { className: 'primary' });
  const modal = workbench.openModal({
    title: '恢复上次换图前数据', className: 'replace-restore-dialog', narrow: true,
    body: element('div', { className: 'form-stack' },
      element('p', {}, '恢复换图前的底图、书架、区域和坐标校准，并将当前地图数据归档。'), error),
    actions: [cancel, confirm],
    onEscape(close) { if (!confirm.disabled) close(); },
  });
  async function restore() {
    if (confirm.disabled) return;
    if (!matchesScope(workbench, base)) {
      error.textContent = stale;
      return;
    }
    cancel.disabled = confirm.disabled = true;
    error.textContent = '';
    const result = await workbench.request('map.restoreBeforeReplace', params);
    if (!result.ok) {
      error.textContent = result.message;
      cancel.disabled = confirm.disabled = false;
      return;
    }
    modal.close();
    closeReplace?.();
    if (!matchesScope(workbench, base)) return;
    await workbench.acceptImport(result.value);
    workbench.notify('已恢复换图前的底图和标注。');
  }
}

export async function openReplaceBasemap(workbench) {
  if (!await workbench.guardLeave()) return;
  const context = workbench.context();
  const { sessionId, mapId, map, readOnly, version, view } = context;
  if (!map || readOnly) return;
  const versionId = version?.versionId ?? map.draftVersionId ?? map.currentPublishedId;
  if (!versionId) return workbench.notify('请选择需要更换底图的地图。', { error: true });
  const scope = { sessionId, mapId, versionId };
  const loaded = version?.versionId === versionId ? { ok: true, value: version }
    : await workbench.request('map.getVersion', scope);
  if (!loaded.ok) return workbench.notify(loaded.message, { error: true });
  const current = workbench.scope();
  if (current.sessionId !== sessionId || current.mapId !== mapId) return;
  const source = loaded.value;
  const base = { ...scope, expectedRevision: source.revision };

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
  const confirm = button('确认更换底图', commit, { className: 'primary', disabled: true });
  const choose = button('选择底图…', pick);
  const cancel = button('取消', () => dismiss(modal.close));
  const restore = source.canRestoreBeforeReplace
    ? button('恢复上次换图前数据', () => openRestoreBeforeReplace(workbench, base, modal.close),
      { 'data-restore-before-replace': true })
    : null;
  const acknowledge = element('input', { type: 'checkbox', onchange: actions });
  const overlay = element('canvas', {
    'aria-label': '新底图与当前地图标注叠图',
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
      element('p', {}, map.name + ' · 当前底图 ' + source.sourceFilename), fileBox, metadata, message),
    actions: [restore, choose, cancel, confirm].filter(Boolean),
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
    cancel.disabled = saving || choosing;
    if (restore) restore.disabled = saving || choosing;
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
      deliveryTable(['核对项', '当前地图', '新底图', '结果'], comparison.map(item => [
        comparisonLabels[item.field] ?? item.field,
        formatComparison(item.field, item.before, item.sourceMetadata),
        formatComparison(item.field, item.after, item.targetMetadata),
        comparisonText[item.state],
      ]), 'max-height:148px;'),
      element('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' },
        button('不继承，重新识别', () => switchMode('recognize'), { 'aria-pressed': String(mode === 'recognize') }),
        button('复制当前地图标注', () => switchMode('copy'), { 'aria-pressed': String(mode === 'copy'), disabled: !canCopy })),
      overlay, overlayTools,
      mode === 'copy'
        ? element('label', { style: 'display:flex;align-items:center;gap:7px;' },
          acknowledge, element('span', {}, '已核对新底图与原标注叠图'))
        : element('small', {},
          `新底图识别出 ${shelfCount} 架候选、${regionCount} 个区域。换图前的底图及标注会在项目内留存，可恢复。`));
    requestAnimationFrame(paintOverlay);
    actions();
  }

  async function pick() {
    if (saving || choosing) return;
    if (!matchesScope(workbench, base)) {
      message.textContent = '地图已更新，请重新打开更换底图。';
      return;
    }
    choosing = true;
    actions();
    const response = await workbench.request('files.pick', { purpose: 'map-import' });
    choosing = false;
    actions();
    if (closed || !matchesScope(workbench, base)) {
      if (response.value?.token) void workbench.request('files.release', { token: response.value.token });
      if (!closed) message.textContent = '地图已更新，请重新打开更换底图。';
      return;
    }
    if (!response.ok) { message.textContent = response.message; return; }
    if (!response.value) return;
    clear();
    authorization = response.value;
    choose.textContent = '重新选择';
    fileBox.replaceChildren(element('strong', {}, authorization.name),
      element('small', {}, '正在解析底图并识别书架…'));
    metadata.replaceChildren();
    message.textContent = '';
    const controller = new AbortController();
    analysis = controller;
    const result = await workbench.waitJob('map.prepareReplace', { ...base, token: authorization.token }, {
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
    if (!matchesScope(workbench, base)) {
      message.textContent = '地图已更新，请重新打开更换底图。';
      return;
    }
    const payload = { ...base, previewId: preview.previewId, mode, overlayConfirmed: acknowledge.checked };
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
      if (['PREVIEW_STALE', 'REVISION_CONFLICT'].includes(result.code)) {
        clear();
        metadata.replaceChildren();
        if (result.code === 'REVISION_CONFLICT') {
          await workbench.refreshVersion();
          message.textContent = '地图已更新，请重新打开更换底图。';
        }
      }
      actions();
      return;
    }
    preview = undefined;
    modal.close();
    if (!matchesScope(workbench, base)) return;
    await workbench.acceptImport(result.value);
    const restoredBase = { sessionId, mapId, versionId: result.value.version.versionId,
      expectedRevision: result.value.version.revision };
    workbench.notify('已更换底图。', result.value.version.canRestoreBeforeReplace ? {
      label: '恢复原数据', action: () => openRestoreBeforeReplace(workbench, restoredBase),
    } : undefined);
  }
}
