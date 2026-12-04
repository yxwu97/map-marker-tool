import { button, element, field, optionNumber } from '../core/dom.js';
import { announceExport, exportSelection, saveExport } from './export-controller.js';

export function deliveryDialogSize(panel, width, height) {
  Object.assign(panel.style, {
    width: `min(${width}px, 100%)`, height: `${height}px`,
    maxHeight: 'calc(100% - 40px)', marginBottom: '40px',
  });
  panel.querySelector('.modal-body').style.flex = '1';
}

export function deliveryTable(headers, rows, style = '') {
  const cell = 'padding:7px 9px;text-align:left;border-bottom:1px solid var(--stroke);';
  const top = cell + 'position:sticky;top:0;background:var(--raise);white-space:nowrap;';
  return element('div', { style: 'overflow:auto;border:1px solid var(--stroke);border-radius:6px;' + style },
    element('table', { style: 'border-collapse:separate;border-spacing:0;width:100%;font-variant-numeric:tabular-nums;' },
      element('thead', {}, element('tr', {}, headers.map(title => element('th', { scope: 'col', style: top }, title)))),
      element('tbody', {}, rows.map(values => element('tr', {}, values.map(value =>
        element('td', { style: cell }, value ?? '—')))))));
}

const pairText = values => values?.map(value => optionNumber(value)).join(' / ') ?? '—';
const calibrationMode = review => review?.mode === 'manualOffset' ? '无实测参考点，人工核对代表坐标'
  : review?.mode === 'reference' ? '实测参考点核对' : '尚未核对';

function showCalibration(workbench, calibration) {
  const { review, offsetM, controlPoints = [] } = calibration;
  const modal = workbench.openModal({
    title: '坐标校准依据',
    body: element('div', { className: 'form-stack' },
      element('strong', {}, calibrationMode(review)),
      element('p', {}, `导出偏移　X ${optionNumber(offsetM?.x)} m　Y ${optionNumber(offsetM?.y)} m`),
      review?.basis ? element('p', {}, review.basis) : null,
      review?.confirmedAt ? element('p', {}, '核对时间　' + new Date(review.confirmedAt).toLocaleString('zh-CN')) : null,
      review?.toleranceM ? element('p', {}, '逐轴允差　' + pairText([review.toleranceM.x, review.toleranceM.y]) + ' m') : null,
      controlPoints.length ? deliveryTable(['控制点', '原始坐标', '偏移后坐标', '实测值', '残差'],
        controlPoints.map(point => [point.id, pairText(point.worldM), pairText(point.offsetWorldM),
          pairText(point.referenceM), pairText(point.residualM)]), 'max-height:340px;') : null),
    actions: [button('返回发布预检', () => modal.close())],
  });
}

export function installPublishDialog(workbench) {
  workbench.registerCommand('draft.publish', () => openPublishDialog(workbench));
}

export async function openPublishDialog(workbench) {
  if (!await workbench.guardLeave()) return;
  let selection = exportSelection(workbench);
  if (selection.version?.status !== 'draft') return;
  let base = workbench.draftBase();
  let preview;
  let mutation;
  let job;
  let closed = false;
  let publishing = false;
  let downloading = false;
  const summary = element('p', { role: 'status' });
  const report = element('div', { className: 'form-stack' });
  const feedback = element('p', { role: 'status', className: 'form-error' });
  const note = element('textarea', { 'aria-label': '版本备注', maxlength: 4000, rows: 2, placeholder: '填写本次发布备注' });
  const confirmed = element('input', { type: 'checkbox', onchange: updateActions });
  const confirm = button('确认发布 ' + selection.version.versionLabel, publish, { className: 'primary', disabled: true });
  const refresh = button('重新预检', rerun, { hidden: true });
  const modal = workbench.openModal({
    title: '发布地图版本',
    className: 'publish-dialog',
    body: element('div', { className: 'form-stack', 'data-publish-preview': true }, summary, report,
      field('版本备注', note), feedback),
    actions: [refresh, button('取消', () => dismiss(modal.close)), confirm],
    onEscape: dismiss,
    onClose() { closed = true; clearPreview(); },
  });
  deliveryDialogSize(modal.panel, 780, 690);
  void analyze();
  return modal;

  function dismiss(close) {
    if (!publishing && !downloading) close();
  }

  function clearPreview() {
    job?.abort();
    if (preview) void workbench.request('job.cancel', { sessionId: base.sessionId, previewId: preview.previewId });
    preview = undefined;
  }

  function updateActions() {
    confirm.disabled = publishing || downloading || !preview?.canPublish ||
      (preview.manifest.issueSummary.warnings > 0 && !confirmed.checked);
  }

  function goToIssue(issue) {
    if (publishing || downloading) return;
    modal.close();
    if (issue.code.startsWith('CALIBRATION_')) workbench.run('tool.calibration');
    else workbench.locateObject(issue.objectId);
  }

  function issuesPanel(issues) {
    const paged = element('div', { style: 'max-height:142px;overflow:auto;display:grid;gap:4px;' });
    const ordered = [...issues].sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'));
    const ids = new Map([...selection.version.snapshot.shelves, ...selection.version.snapshot.regions]
      .map(item => [item.id, item.displayCode]));
    let page = 0;
    function draw() {
      const rows = ordered.slice(page * 30, (page + 1) * 30).map(issue => {
        const message = [issue.severity === 'error' ? '阻断' : '警告', ids.get(issue.objectId), issue.message].filter(Boolean).join(' · ');
        return issue.objectId || issue.code.startsWith('CALIBRATION_')
          ? button(message, () => goToIssue(issue), { style: 'text-align:left;', className: 'publish-issue', disabled: publishing })
          : element('p', {}, message);
      });
      if (ordered.length > 30) rows.push(element('div', { style: 'display:flex;gap:8px;align-items:center;' },
        button('上一批', () => { page -= 1; draw(); }, { disabled: page === 0 }),
        element('span', {}, `${page * 30 + 1}–${Math.min((page + 1) * 30, ordered.length)} / ${ordered.length}`),
        button('下一批', () => { page += 1; draw(); }, { disabled: (page + 1) * 30 >= ordered.length })));
      paged.replaceChildren(...rows);
    }
    draw();
    return paged;
  }

  function present() {
    const { manifest, calibration, issues, columns, rows } = preview;
    const { errors, warnings } = manifest.issueSummary;
    summary.textContent = `${selection.version.versionLabel} · 已保存修订 ${manifest.sourceRevision} · 导出日期 ${manifest.exportDate}`;
    const download = button('下载草稿预览', downloadPreview, { disabled: !manifest.sha256 });
    const sections = [element('strong', {}, '发布前校验'),
      issues.length ? element('details', { open: errors > 0 },
        element('summary', { className: errors ? 'form-error' : '', style: 'cursor:pointer;' },
          `${errors} 项阻断 · ${warnings} 项警告`), issuesPanel(issues))
        : element('p', {}, '几何、命名与坐标核对通过。'),
      element('div', { className: 'import-file', style: 'grid-template-columns:minmax(0,1fr) auto;align-items:center;' },
        element('div', { style: 'display:grid;gap:5px;' },
          element('strong', {}, '导出坐标校准 · ' + calibrationMode(calibration.review)),
          element('span', {}, `X ${optionNumber(calibration.offsetM?.x)} m　Y ${optionNumber(calibration.offsetM?.y)} m`)),
        button('查看校准依据', () => showCalibration(workbench, calibration))),
      element('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:10px;' },
        element('strong', {}, `节点 CSV 预览 · ${manifest.rowCount.toLocaleString()} 行`), download),
      deliveryTable(columns, rows, 'max-height:106px;'),
      rows.length < manifest.rowCount ? element('small', {}, `当前预览前 ${rows.length} 行。下载文件包含全部节点。`) : null,
      warnings ? element('label', { style: 'display:flex;align-items:center;gap:8px;' },
        confirmed, element('span', {}, '我已核对警告并确认继续发布')) : null];
    report.replaceChildren(...sections.filter(Boolean));
    updateActions();
  }

  async function analyze() {
    clearPreview();
    confirmed.checked = false;
    mutation = undefined;
    confirm.disabled = true;
    refresh.hidden = true;
    feedback.textContent = '';
    summary.textContent = `正在预检 ${selection.version.versionLabel} · 修订 ${base.expectedRevision}…`;
    report.replaceChildren();
    const controller = new AbortController();
    job = controller;
    const response = await workbench.waitJob('version.preparePublish', base, { signal: controller.signal });
    if (closed || job !== controller) return;
    job = undefined;
    if (!response.ok) {
      feedback.textContent = response.message;
      refresh.hidden = false;
      return;
    }
    preview = response.value;
    present();
  }

  async function rerun() {
    const current = await workbench.refreshVersion();
    if (closed) return;
    if (current?.ok && current.value.versionId === base.versionId && current.value.status === 'draft') {
      base = workbench.draftBase();
      selection = exportSelection(workbench);
      await analyze();
    } else {
      feedback.textContent = current?.message ?? '草稿已变更，请关闭预检后重新打开。';
    }
  }

  async function downloadPreview() {
    if (publishing || downloading || !preview?.manifest.sha256) return;
    downloading = true;
    updateActions();
    const result = await saveExport(workbench, 'node-csv', { ...selection, previewId: preview.previewId });
    downloading = false;
    if (closed) return;
    updateActions();
    if (result.ok) announceExport(workbench, result);
    else if (!result.cancelled) {
      feedback.textContent = result.message;
      if (['PREVIEW_STALE', 'REVISION_CONFLICT'].includes(result.code)) {
        refresh.hidden = false;
        clearPreview();
        updateActions();
      }
    }
  }

  async function publish() {
    if (confirm.disabled) return;
    const payload = { ...base, previewId: preview.previewId, note: note.value, warningsConfirmed: confirmed.checked };
    const key = JSON.stringify(payload);
    if (mutation?.key !== key) mutation = { key, id: crypto.randomUUID() };
    publishing = true;
    feedback.textContent = '';
    updateActions();
    const response = await workbench.request('version.publish', { ...payload, mutationId: mutation.id });
    publishing = false;
    if (closed) return;
    if (!response.ok) {
      feedback.textContent = response.message;
      if (['PREVIEW_STALE', 'REVISION_CONFLICT', 'READ_ONLY'].includes(response.code)) {
        clearPreview();
        refresh.hidden = false;
      }
      updateActions();
      return;
    }
    preview = undefined;
    modal.close();
    await workbench.refreshMaps();
    await workbench.refreshVersion();
    workbench.notify('已发布 ' + response.value.version.versionLabel);
  }
}
