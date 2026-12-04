import { drawMap, fitMapView, createRasterCache } from '../../canvas/index.js';
import { button, element, field, input, optionNumber, select } from '../core/dom.js';

const FILES = {
  backup: { label: '旧标注备份', purpose: 'legacy-backup' },
  map: { label: '对应原底图', purpose: 'map-import' },
  csv: { label: '历史节点 CSV（可选）', purpose: 'legacy-csv' },
};
const offsetLabel = value => `(${optionNumber(value.x)}, ${optionNumber(value.y)}) m`;

export function installLegacyMigration(workbench) {
  workbench.registerCommand('legacy.open', () => openLegacyMigration(workbench));
}

export async function openLegacyMigration(workbench) {
  if (!await workbench.guardLeave()) return;
  const starting = workbench.context();
  if (starting.readOnly) {
    workbench.notify('请以可编辑方式打开迁移目标项目。', { error: true });
    return;
  }
  let project = starting.session;
  let attachedHere = false;
  let adopted = false;
  let closed = false;
  let busy = null;
  let pendingController;
  let preview;
  let mutationId;
  const choices = {};
  const controls = {};
  let modal;

  const status = element('p', { className: 'form-error', role: 'status' });
  const targetNote = element('p', { className: 'muted' });
  const newName = input('新建地图名称', { placeholder: '默认沿用原底图文件名', maxlength: 120 });
  const target = select('目标地图', [['', '新建迁移地图']], '');
  const targetFields = element('div', { className: 'form-stack' }, field('目标地图', target), field('新建地图名称', newName));
  const projectName = input('新建目标项目名称', { placeholder: '例如　诸暨市图书馆', maxlength: 120 });
  const projectControls = element('div', { className: 'form-stack' }, field('目标项目名称', projectName),
    element('div', { className: 'form-row' },
      button('新建目标项目…', () => chooseProject('create')),
      button('打开目标项目…', () => chooseProject('open'))));
  const sections = element('div', { className: 'form-stack' }, ...Object.entries(FILES).map(([key, kind]) => {
    const name = element('span', { className: 'muted' }, '未选择');
    const pick = button('选择文件…', () => chooseFile(key));
    const remove = key === 'csv' ? button('移除', () => {
      void workbench.request('files.release', { token: choices.csv.token });
      delete choices.csv;
      invalidate();
    }, { hidden: true }) : null;
    controls[key] = { name, pick, remove };
    return element('section', { className: 'form-row' }, element('strong', {}, kind.label), name, pick, remove);
  }));
  const resultArea = element('section', { className: 'form-stack' });
  const overlay = element('div', { hidden: true });
  let disposeOverlay;
  const root = element('div', { className: 'form-stack' },
    element('p', {}, '选择旧浏览器导出的标注备份及对应原底图。'),
    projectControls, targetNote, targetFields, sections, status, resultArea, overlay);
  const cancel = button('取消', () => requestClose(modal.close));
  const prepare = button('核对并预览', () => loadPreview(), { className: 'primary' });
  const commit = button('确认迁移', () => commitMigration(), { className: 'primary' });

  function updateControls() {
    projectControls.hidden = Boolean(project);
    targetFields.hidden = !project;
    targetNote.textContent = project ? '目标项目　' + project.project.name : '';
    for (const [key, control] of Object.entries(controls)) {
      control.name.textContent = choices[key]?.name ?? '未选择';
      control.pick.textContent = choices[key] ? '更换文件…' : '选择文件…';
      control.pick.disabled = !project || Boolean(busy);
      if (control.remove) {
        control.remove.hidden = !choices[key];
        control.remove.disabled = Boolean(busy);
      }
    }
    target.disabled = !project || Boolean(busy);
    newName.disabled = Boolean(busy);
    newName.parentElement.hidden = Boolean(target.value);
    prepare.disabled = Boolean(busy) || !choices.backup || !choices.map;
    commit.disabled = Boolean(busy) || !preview?.canCommit;
    commit.hidden = !preview?.canCommit;
    prepare.hidden = Boolean(preview?.canCommit);
    commit.textContent = preview?.canReopen ? '确认重新创建迁移草稿' : '确认迁移';
    cancel.disabled = busy === 'commit';
  }

  function updateTargets(value) {
    target.replaceChildren(element('option', { value: '' }, '新建迁移地图'),
      ...(project?.maps ?? []).map(map => element('option', { value: map.mapId }, map.name)));
    target.value = value ?? '';
  }

  async function chooseProject(mode) {
    if (busy || project || closed) return;
    const name = projectName.value.trim();
    if (mode === 'create' && !name) { status.textContent = '请输入目标项目名称。'; return; }
    busy = 'select';
    status.textContent = '';
    try {
      const picked = await workbench.request('files.pick', { purpose: 'project-' + mode,
        ...(name ? { defaultName: name + '.mapproject' } : {}) });
      if (!picked.ok || closed) { if (!closed) status.textContent = picked.message ?? ''; return; }
      if (!picked.value) return;
      const attached = await workbench.request('project.' + mode, { token: picked.value.token, ...(mode === 'create' ? { name } : {}) });
      if (!attached.ok || !attached.value?.sessionId) {
        if (!closed) status.textContent = attached.message ?? '目标项目已在另一窗口打开，请在该窗口进行迁移。';
        return;
      }
      if (closed || attached.value.readOnly) {
        void workbench.request('project.close', { sessionId: attached.value.sessionId });
        if (!closed) status.textContent = '请以可编辑方式打开迁移目标项目。';
        return;
      }
      project = attached.value;
      attachedHere = true;
      updateTargets();
    } finally { busy = null; updateControls(); }
  }

  function clearPreview() {
    pendingController?.abort();
    pendingController = undefined;
    if (preview?.previewId && project) void workbench.request('job.cancel', {
      sessionId: project.sessionId, previewId: preview.previewId,
    });
    disposeOverlay?.();
    disposeOverlay = undefined;
    overlay.replaceChildren();
    overlay.hidden = true;
    resultArea.replaceChildren();
    preview = undefined;
    mutationId = undefined;
  }

  async function chooseFile(key) {
    if (busy || closed) return;
    busy = 'select';
    updateControls();
    try {
      const picked = await workbench.request('files.pick', { purpose: FILES[key].purpose });
      if (closed) return;
      if (!picked.ok) { status.textContent = picked.message; return; }
      if (!picked.value) return;
      if (choices[key]) void workbench.request('files.release', { token: choices[key].token });
      choices[key] = picked.value;
      clearPreview();
      status.textContent = '';
    } finally { busy = null; updateControls(); }
  }

  function openOverlay(value) {
    if (disposeOverlay) { overlay.hidden = !overlay.hidden; return; }
    const canvas = element('canvas', { 'aria-label': '旧记录与迁移标注叠图' });
    canvas.style.cssText = 'display:block;width:100%;height:260px;border:1px solid var(--stroke);border-radius:6px';
    const baseline = input('显示原候选边界', { type: 'checkbox', checked: true });
    const hidden = input('显示删除及合并架', { type: 'checkbox', checked: true });
    const cache = createRasterCache();
    const draw = () => {
      const viewport = { width: canvas.clientWidth, height: canvas.clientHeight };
      if (!viewport.width || !viewport.height) return;
      const marks = [];
      if (baseline.checked) for (const candidate of value.snapshot.candidateBaseline) {
        marks.push({ points: candidate.cornersGrid, stroke: '#6d8cba', dash: [3, 3], lineWidth: 1 });
      }
      if (hidden.checked) for (const shelf of value.snapshot.shelves) {
        if (shelf.lifecycle !== 'active') marks.push({ points: shelf.cornersGrid,
          stroke: shelf.lifecycle === 'deleted' ? '#f4bf74' : '#bf8fe3', dash: [4, 3] });
      }
      drawMap(canvas, { parse: value.parse, grid: value.grid, snapshot: value.snapshot,
        assetSha256: value.asset.sha256, view: fitMapView(value.parse, viewport), viewport, cache,
        overlays: marks, showLabels: false });
    };
    overlay.replaceChildren(element('div', { className: 'form-row' },
      element('label', {}, baseline, ' 原候选边界'),
      element('label', {}, hidden, ' 删除及合并架')), canvas);
    overlay.hidden = false;
    baseline.addEventListener('change', draw);
    hidden.addEventListener('change', draw);
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    disposeOverlay = () => { observer.disconnect(); cache.clear(); };
    draw();
    overlay.scrollIntoView({ block: 'nearest' });
  }

  function offsetControls(decision) {
    const candidates = decision.candidates;
    const list = select('旧导出偏移候选', candidates.map((item, index) => [String(index),
      offsetLabel(item) + '　' + item.evidence + (item.csvMatches === null ? '' : item.csvMatches ? ' · CSV 匹配' : ' · CSV 不匹配')]), '0');
    const x = input('迁移偏移 X', { type: 'number', step: 'any' });
    const y = input('迁移偏移 Y', { type: 'number', step: 'any' });
    const setCandidate = () => {
      const item = candidates[Number(list.value)];
      x.value = String(item.x);
      y.value = String(item.y);
    };
    setCandidate();
    list.addEventListener('change', setCandidate);
    return element('div', { className: 'form-stack' }, element('p', { className: 'form-warning' }, decision.message),
      field('旧导出偏移候选', list),
      element('div', { className: 'form-row' }, field('迁移偏移 X（m）', x), field('迁移偏移 Y（m）', y),
        button('采用此偏移并复核', () => {
          const offsetM = { x: x.valueAsNumber, y: y.valueAsNumber };
          if (![offsetM.x, offsetM.y].every(Number.isFinite)) { status.textContent = '请输入有效的 X、Y 米制偏移。'; return; }
          void loadPreview(offsetM);
        })));
  }

  function showResult(value) {
    const count = value.counts;
    const lines = [
      element('p', { style: 'color:var(--mint)' }, '底图指纹与栅格增量已核对'),
      element('small', { className: 'muted' }, `FNV-1a ${value.asset.fnv1a32}　·　增量 ${value.parse.deltaBytes} B　·　有效起点 ${value.parse.effectiveOffsetBytes} B`),
      element('small', { className: 'muted', style: 'overflow-wrap:anywhere' }, 'SHA-256　' + value.asset.sha256),
      element('p', {}, `导入前核对　区域 ${count.regions}　书架 ${count.active}　已删除 ${count.deleted}　已合并 ${count.merged}`),
      button('打开叠图预览', () => openOverlay(value)),
    ];
    if (value.offsetDecision.needsConfirmation) lines.push(offsetControls(value.offsetDecision));
    else lines.push(element('p', {}, '迁移导出偏移　' + offsetLabel(value.offsetDecision.selected) + '　·　' + value.offsetDecision.basis));
    for (const issue of value.issues) lines.push(element('p', { className: 'form-warning' }, issue.message));
    if (value.blockingDraftId) lines.push(element('p', { className: 'form-warning' }, '目标地图已有草稿，请先在工作台处理该草稿。'));
    if (value.previous.length) {
      const names = value.previous.map(previous => previous.mapName + ' / V' + String(previous.versionNo ?? 0).padStart(3, '0'));
      lines.push(element('p', { className: 'form-warning' }, '检测到先前的同源记录　' + names.join('、')));
      if (value.canReopen) lines.push(element('p', {}, '此前草稿已结束，确认后将创建新版本。'));
    }
    resultArea.replaceChildren(...lines);
  }

  async function loadPreview(offsetM) {
    if (!project || !choices.map || !choices.backup || busy || closed) return;
    clearPreview();
    const sessionId = project.sessionId;
    busy = 'preview';
    status.textContent = '正在核对指纹、坐标与标注记录…';
    updateControls();
    const controller = new AbortController();
    pendingController = controller;
    try {
      const response = await workbench.waitJob('legacy.prepare', {
        sessionId, backupToken: choices.backup.token, mapToken: choices.map.token,
        ...(choices.csv ? { csvToken: choices.csv.token } : {}),
        ...(target.value ? { mapId: target.value } : {}), ...(newName.value.trim() ? { name: newName.value.trim() } : {}),
        ...(offsetM ? { offsetM, offsetConfirmed: true } : {}),
      }, { signal: controller.signal });
      if (closed || controller.signal.aborted) return;
      status.textContent = response.ok ? '' : response.message;
      if (response.ok) { preview = response.value; showResult(preview); }
    } finally {
      pendingController = undefined;
      busy = null;
      updateControls();
    }
  }

  async function commitMigration() {
    if (!preview?.canCommit || busy || closed) return;
    busy = 'commit';
    updateControls();
    status.textContent = '正在写入目标项目…';
    try {
      mutationId ??= crypto.randomUUID();
      const response = await workbench.request('legacy.commit', { sessionId: project.sessionId,
        previewId: preview.previewId, confirmed: true, reopen: preview.canReopen, mutationId });
      if (!response.ok) { status.textContent = response.message; return; }
      adopted = true;
      modal.close();
      if (attachedHere) await workbench.useProject({ ...project, maps: response.value.maps });
      await workbench.acceptImport(response.value);
      workbench.notify('旧浏览器标注已迁入新草稿。');
    } finally { busy = null; updateControls(); }
  }

  function requestClose(close) { if (busy !== 'commit') close(); }
  function invalidate() { clearPreview(); status.textContent = ''; updateControls(); }
  target.addEventListener('change', invalidate);
  newName.addEventListener('input', invalidate);
  updateTargets(starting.mapId);
  updateControls();
  modal = workbench.openModal({
    title: '核对旧标注备份', body: root, actions: [cancel, prepare, commit],
    className: 'legacy-migration-dialog', onEscape: requestClose,
    onClose() {
      closed = true;
      clearPreview();
      for (const file of Object.values(choices)) void workbench.request('files.release', { token: file.token });
      if (attachedHere && !adopted) void workbench.request('project.close', { sessionId: project.sessionId });
    },
  });
  modal.panel.style.cssText = 'width:min(720px,100%);height:min(626px,100%);transform:translateY(-20px)';
}
