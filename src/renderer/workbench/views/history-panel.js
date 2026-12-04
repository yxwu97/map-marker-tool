import { button, element } from '../core/dom.js';
import { announceExport, exportSelection, saveExport } from './export-controller.js';
import { deliveryDialogSize } from './publish-dialog.js';

function localDate(value) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—';
}

export function installHistoryPanel(workbench) {
  workbench.registerCommand('map.history', () => openHistoryPanel(workbench));
}

export async function openHistoryPanel(workbench) {
  if (!await workbench.guardLeave()) return;
  const initial = workbench.context();
  const mapScope = { sessionId: initial.sessionId, mapId: initial.mapId };
  if (!mapScope.mapId) return;
  let history;
  let selected;
  let details;
  let detailRequest = 0;
  let pending = false;
  let closed = false;
  let deriveMutation;
  const list = element('div', {
    'aria-label': '版本列表', style: 'display:grid;gap:8px;align-content:start;overflow:auto;max-height:360px;',
  });
  const info = element('section', { style: 'min-width:0;display:grid;gap:12px;align-content:start;' });
  const feedback = element('p', { role: 'status', className: 'form-error' }, '正在读取版本历史…');
  const blocker = element('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;' });
  const derive = button('从此版创建草稿', createDraft, { className: 'primary', disabled: true });
  const modal = workbench.openModal({
    title: '查阅历史版本',
    className: 'history-panel',
    body: element('div', { className: 'form-stack', 'data-version-history': true },
      element('p', {}, initial.map.name + ' · 草稿与发布版本'),
      element('div', { style: 'display:grid;grid-template-columns:minmax(135px,248px) minmax(0,1fr);gap:24px;' }, list, info),
      blocker, feedback),
    actions: [button('关闭', () => dismiss(modal.close)), derive],
    onEscape: dismiss,
    onClose() { closed = true; detailRequest += 1; },
  });
  deliveryDialogSize(modal.panel, 760, 620);
  void loadHistory(initial.versionId);
  return modal;

  function dismiss(close) {
    if (!pending) close();
  }

  function draft() {
    return history?.versions.find(version => version.status === 'draft');
  }

  function active() {
    return history?.versions.find(version => version.versionId === selected);
  }

  function versionName(id) {
    return history?.versions.find(version => version.versionId === id)?.versionLabel ?? '—';
  }

  function versionStatus(version) {
    if (version.status === 'draft') return '草稿';
    return version.versionId === history.currentPublishedId ? '当前发布' : '历史发布';
  }

  function renderList() {
    const items = history?.versions.map(version => button(element('span', { style: 'display:grid;gap:4px;' },
      element('strong', {}, version.versionLabel + ' · ' + versionStatus(version)),
      element('small', {}, version.status === 'draft'
        ? `父版本 ${versionName(version.parentVersionId)} · 修订 ${version.revision}`
        : localDate(version.publishedAt))), () => choose(version.versionId), {
      'data-history-version': version.versionLabel,
      'aria-pressed': String(version.versionId === selected),
      style: 'text-align:left;width:100%;padding:9px 12px;',
      disabled: pending,
    })) ?? [];
    list.replaceChildren(...items);
  }

  function renderActions() {
    const occupying = draft();
    const source = active();
    derive.disabled = pending || initial.readOnly || source?.status !== 'published' || Boolean(occupying);
    derive.title = initial.readOnly ? '当前项目只读。' : occupying ? `已有 ${occupying.versionLabel} 草稿。` : '';
    if (source?.status === 'published' && occupying) {
      blocker.replaceChildren(element('span', {}, `已有 ${occupying.versionLabel} 草稿。结束后可从此版创建草稿。`),
        button('结束当前草稿…', () => confirmDiscard(occupying), { disabled: pending || initial.readOnly }));
    } else if (source?.status === 'draft') {
      blocker.replaceChildren(element('span', {}, source.versionLabel + ' · 草稿仍可编辑'),
        button('结束当前草稿…', () => confirmDiscard(source), { disabled: pending || initial.readOnly }));
    } else blocker.replaceChildren();
  }

  function renderDetails() {
    const version = active();
    if (!version) {
      info.replaceChildren(element('p', {}, '此地图暂时没有草稿或发布版本。'));
      return;
    }
    const fields = [
      ['底图文件', details?.asset.fileName ?? version.sourceFilename],
      ['底图 SHA-256', details?.asset.sha256 ?? '正在读取…'],
      ['父版本', version.parentVersionId ? versionName(version.parentVersionId) : '—'],
      ['备注', version.note || '—'],
      ['节点 CSV', version.status === 'published' ? '已冻结 · 历史原文件' : '草稿预览'],
    ];
    info.replaceChildren(
      element('h3', { style: 'font-size:20px;' }, version.versionLabel + ' · ' + (version.status === 'published' ? '只读' : '草稿')),
      element('p', {}, version.status === 'published' ? '发布于 ' + localDate(version.publishedAt)
        : '最近保存 ' + localDate(version.updatedAt)),
      element('dl', { className: 'import-attributes', style: 'grid-template-columns:1fr;gap:10px;margin:0;' },
        fields.map(([term, value]) => element('div', { style: 'display:grid;grid-template-columns:90px minmax(0,1fr);gap:8px;' },
          element('dt', {}, term), element('dd', {}, value)))),
      element('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;' },
        button('预览地图', () => previewMap(version), { disabled: pending }),
        version.status === 'published' ? button('下载原版 CSV', () => download(version), { disabled: pending }) : ''));
  }

  function render() {
    renderList();
    renderActions();
    renderDetails();
  }

  async function loadHistory(preferred) {
    const response = await workbench.request('map.listVersions', mapScope);
    if (closed) return;
    if (!response.ok) { feedback.textContent = response.message; return; }
    history = response.value;
    feedback.textContent = '';
    const version = history.versions.find(item => item.versionId === preferred)
      ?? history.versions.find(item => item.versionId === history.currentPublishedId)
      ?? history.versions[0];
    if (version) await choose(version.versionId);
    else {
      selected = undefined;
      details = undefined;
      render();
    }
  }

  async function choose(versionId) {
    if (pending || closed) return;
    if (selected !== versionId) deriveMutation = undefined;
    const requestId = ++detailRequest;
    selected = versionId;
    details = undefined;
    render();
    const result = await workbench.request('map.getVersion', { ...mapScope, versionId });
    if (closed || requestId !== detailRequest) return;
    if (result.ok) {
      details = result.value;
      renderDetails();
    } else feedback.textContent = result.message;
  }

  async function previewMap(version) {
    if (pending || closed) return;
    pending = true;
    render();
    const active = await workbench.activateMap(mapScope.mapId, version.versionId);
    pending = false;
    if (active) modal.close();
    else if (!closed) render();
  }

  async function download(version) {
    if (pending || closed) return;
    pending = true;
    render();
    const result = await saveExport(workbench, 'node-csv', exportSelection(workbench, {
      scope: { ...mapScope, versionId: version.versionId },
      version: details?.versionId === version.versionId ? details : version,
    }));
    pending = false;
    if (closed) return;
    if (result.ok) announceExport(workbench, result);
    else if (!result.cancelled) feedback.textContent = result.message;
    render();
  }

  async function createDraft() {
    const source = active();
    if (derive.disabled || !source) return;
    deriveMutation ??= crypto.randomUUID();
    pending = true;
    render();
    const response = await workbench.request('version.derive', {
      ...mapScope, versionId: source.versionId, mutationId: deriveMutation,
    });
    pending = false;
    if (closed) return;
    if (!response.ok) {
      if (response.code === 'DRAFT_EXISTS') await loadHistory(source.versionId);
      feedback.textContent = response.message;
      render();
      return;
    }
    modal.close();
    await workbench.acceptImport({ ...response.value, mapId: mapScope.mapId });
    workbench.notify(`已从 ${source.versionLabel} 创建 ${response.value.version.versionLabel} 草稿。`);
  }

  function confirmDiscard(version) {
    let request;
    let saving = false;
    const status = element('p', { role: 'status', className: 'form-error' });
    const confirm = button('结束 ' + version.versionLabel + ' 草稿', async () => {
      if (saving) return;
      request ??= {
        ...mapScope, versionId: version.versionId, expectedRevision: version.revision,
        confirm: true, mutationId: crypto.randomUUID(),
      };
      saving = true;
      confirm.disabled = true;
      const response = await workbench.request('draft.discard', request);
      saving = false;
      confirm.disabled = false;
      if (!response.ok) {
        status.textContent = response.message;
        if (response.code === 'REVISION_CONFLICT') {
          confirm.disabled = true;
          await loadHistory(selected);
        }
        return;
      }
      prompt.close();
      await workbench.refreshMaps();
      const target = history.currentPublishedId;
      if (workbench.scope().versionId === version.versionId) {
        if (target) await workbench.activateMap(mapScope.mapId, target, { skipGuard: true });
        else await workbench.refreshVersion();
      }
      await loadHistory(selected);
      feedback.textContent = '已结束 ' + version.versionLabel + ' 草稿。';
    }, { className: 'primary' });
    const dismissPrompt = close => { if (!saving) close(); };
    const prompt = workbench.openModal({
      title: '确认结束草稿',
      body: element('div', { className: 'form-stack' },
        element('p', {}, `结束 ${version.versionLabel} 后将无法继续编辑此草稿。`), status),
      actions: [button('取消', () => dismissPrompt(prompt.close)), confirm],
      onEscape: dismissPrompt, narrow: true,
    });
  }
}
