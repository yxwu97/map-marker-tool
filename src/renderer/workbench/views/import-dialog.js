import { button, element, field, input, optionNumber } from '../core/dom.js';

export function openImportDialog(workbench) {
  const { sessionId } = workbench.scope();
  if (!sessionId) return;
  let preview;
  let exportedJobId;
  let activeRequest;
  let busy = false;
  let closed = false;
  let fileAuthorization;
  const headers = element('div', { className: 'import-file' }, '请选择 .stcm 或 .stcmx 文件');
  const details = element('dl', { className: 'import-attributes' });
  const status = element('p', { role: 'status', className: 'form-error' });
  const label = input('地图名称', { placeholder: '例如　二楼', maxlength: 100 });
  const floor = input('楼层标识', { placeholder: '可留空', maxlength: 64 });
  const namePane = element('div', { className: 'form-row' }, field('地图名称', label), field('楼层标识', floor));
  const choose = button('选择底图…', chooseMap);
  const confirm = button('导入并创建草稿', commit, { className: 'primary', disabled: true });
  let confirmation;

  function clearPreview() {
    activeRequest?.abort();
    activeRequest = undefined;
    if (preview) void workbench.request('job.cancel', { sessionId, jobId: exportedJobId, previewId: preview.previewId });
    preview = undefined;
    exportedJobId = undefined;
    if (fileAuthorization) void workbench.request('files.release', { token: fileAuthorization });
    fileAuthorization = undefined;
    confirm.disabled = true;
  }

  async function chooseMap() {
    if (busy) return;
    const picked = await workbench.request('files.pick', { purpose: 'map-import' });
    if (closed) {
      if (picked.value?.token) void workbench.request('files.release', { token: picked.value.token });
      return;
    }
    if (!picked.ok) { status.textContent = picked.message; return; }
    if (!picked.value) return;
    clearPreview();
    fileAuthorization = picked.value.token;
    confirmation = undefined;
    const source = picked.value.name;
    if (!label.value.trim()) label.value = source.replace(/\.stcmx?$/i, '');
    const controller = new AbortController();
    activeRequest = controller;
    headers.replaceChildren(element('strong', {}, source), element('small', {}, '正在读取底图并识别书架…'));
    details.replaceChildren();
    status.textContent = '';
    const result = await analyze(controller);
    if (closed || activeRequest !== controller) return;
    if (!result.ok) { status.textContent = result.message; return; }
    present(result);
  }

  async function analyze(controller) {
    return workbench.waitJob('map.prepareImport', {
      sessionId, token: fileAuthorization, name: label.value.trim(), floorLabel: floor.value.trim(),
    }, { signal: controller.signal, onProgress: item => {
      if (activeRequest === controller) headers.lastElementChild.textContent = '正在分析底图… ' + Math.round((item.progress ?? 0) * 100) + '%';
    } });
  }

  function present(result) {
    preview = result.value;
    exportedJobId = result.jobId;
    const { parse, asset } = preview;
    headers.replaceChildren(element('strong', {}, preview.sourceFilename), element('small', {}, 'SHA-256　' + asset.sha256));
    const pairs = [
      ['目标地图', preview.name], ['栅格尺寸', `${parse.width} × ${parse.height} px`],
      ['原点 X / Y', parse.originM.map(value => optionNumber(value)).join(' / ') + ' m'],
      ['分辨率 X / Y', parse.resolutionM.map(value => optionNumber(value, 4)).join(' / ') + ' m/px'],
      ['方向', 'X 向右，Y 向上'], ['栅格起点', `${parse.effectiveOffsetBytes} B`],
      ['检测候选', `${preview.shelfCount} 架 · ${preview.regionCount} 个区域`],
    ];
    details.replaceChildren(...pairs.map(([term, value]) => element('div', {}, element('dt', {}, term), element('dd', {}, value))));
    confirm.disabled = false;
  }

  async function commit() {
    if (busy || !preview) return;
    if (!label.value.trim()) { status.textContent = '请输入地图名称。'; label.focus(); return; }
    busy = true;
    confirm.disabled = true;
    choose.disabled = true;
    status.textContent = '';
    try {
      if (label.value.trim() !== preview.name || floor.value.trim() !== preview.floorLabel) {
        await workbench.request('job.cancel', { sessionId, previewId: preview.previewId });
        const controller = new AbortController();
        activeRequest = controller;
        const reparsed = await analyze(controller);
        if (!reparsed.ok) { status.textContent = reparsed.message; return; }
        present(reparsed);
        confirmation = undefined;
      }
      confirmation ??= { sessionId, previewId: preview.previewId, mutationId: crypto.randomUUID() };
      const result = await workbench.request('map.commitImport', confirmation);
      if (!result.ok) { status.textContent = result.message; return; }
      preview = undefined;
      modal.close();
      await workbench.acceptImport(result.value);
    } finally {
      busy = false;
      choose.disabled = false;
      confirm.disabled = !preview;
    }
  }

  const dismiss = close => { if (!busy) close(); };
  const modal = workbench.openModal({
    title: '确认导入底图', className: 'import-dialog',
    body: element('div', { className: 'form-stack' }, headers, namePane, details, status),
    actions: [choose, button('取消', () => dismiss(modal.close)), confirm],
    onEscape: dismiss, onClose: () => { closed = true; clearPreview(); },
  });
  return modal;
}
