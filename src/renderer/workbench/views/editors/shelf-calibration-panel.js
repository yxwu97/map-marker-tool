import { analyzeShelfCalibration, buildShelfCalibrationPlan } from '../../../../shared/annotations/index.js';
import { button, describeIssues, element, field, input, select } from '../../core/dom.js';
import { bindFloatingPanel, constrainFloatingPanels, floatingPanelHeader } from '../../core/floating-panel.js';

const title = '书架坐标校准';
const alignModes = [
  ['start', '起端正交对齐'], ['end', '末端正交对齐'], ['center', '中心对齐'],
  ['obliqueStart', '起端斜线对齐'], ['obliqueEnd', '末端斜线对齐'], ['none', '保持原偏移'],
];
const measure = (value, unit, precision = 1) =>
  Number.isFinite(value) ? Number(value.toFixed(precision)) + unit : '—';

function diagnostic(key, label, ...fields) {
  const control = input(label, { type: 'checkbox', 'data-calibration-option': key });
  const detail = element('small');
  const node = element('div', { className: 'calibration-diagnostic' },
    element('label', { className: 'calibration-toggle' }, control, label), detail,
    fields.length ? element('div', { className: 'form-row calibration-fields' }, fields) : null);
  return { node, control, detail };
}

function maxIn(rows, measureRow) {
  return rows.reduce((largest, row) => Math.max(largest, measureRow(row)), 0);
}

function summarizeSpacing(spacing) {
  if (spacing.ambiguous) return '缺少邻架证据，默认保留原排位。需调整时勾选并填写净距和槽位数。';
  const skipped = spacing.slotSteps.filter(step => step > 1).length;
  return [
    spacing.gapMm ? `参考通道净距 ${measure(spacing.gapMm, ' mm')}` : '请指定通道净距',
    skipped ? `识别到 ${skipped} 处不连续跨排，保留空缺排位。` : '',
  ].filter(Boolean).join(' · ');
}

function summarizeColumns({ distribution, recommendedColumns, needsCalibration }) {
  const counts = distribution.map(({ columns, count, aColumns, bColumns }) =>
    `${count} 架 ${columns ?? `A${aColumns}/B${bColumns}`} 列`);
  return counts.join('，') + (needsCalibration ? `。建议统一为 ${recommendedColumns} 列。` : '。');
}

function isWritable(context) {
  return context.status === 'draft' && !context.readOnly && !context.editor &&
    !context.deletingMap && !context.recognition?.committing?.() && context.saveState === 'saved';
}

function isLastCalibration(context, anchor) {
  if (!anchor || !isWritable(context)) return false;
  const { versionId, revision, operationCursor, version } = context;
  return versionId === anchor.versionId && revision === anchor.revision &&
    Number.isInteger(operationCursor) && operationCursor > 0 && operationCursor === anchor.operationCursor &&
    version?.operations?.some(operation => operation.sequence === operationCursor && operation.kind === 'shelf.calibrate');
}

class ShelfCalibrationPanel {
  constructor({ root, workbench, close }) {
    this.workbench = workbench;
    this.viewport = root.closest('#viewport');
    this.selection = element('p', { className: 'calibration-selection', role: 'status' });
    this.errors = element('p', { className: 'calibration-message form-error', role: 'status', hidden: true });
    this.warnings = element('p', { className: 'calibration-message form-warning', role: 'status', hidden: true });
    this.feedback = element('p', { className: 'calibration-message', role: 'status', hidden: true });
    this.preview = element('ul', { className: 'preview-list calibration-preview', hidden: true });
    this.diagnostics = this.createDiagnostics();
    this.undo = button('撤销本次校准', () => void this.undoCalibration(), {
      'data-calibration-undo': true, disabled: true,
    });
    this.apply = button('应用校准建议', () => void this.applyCalibration(), {
      className: 'primary', 'data-calibration-apply': true, disabled: true,
    });
    this.panel = element('section', {
      className: 'floating-panel shelf-calibration-panel', role: 'dialog', 'aria-label': title, tabindex: '-1',
    }, floatingPanelHeader(title, close),
    element('div', { className: 'editor-body shelf-calibration-body' },
      this.selection, this.diagnostics, this.errors, this.warnings, this.preview, this.feedback),
    element('footer', { className: 'editor-actions' }, this.undo, button('关闭', close), this.apply));
    root.replaceChildren(this.panel);
    bindFloatingPanel(this.panel, this.viewport ?? root);
    this.refreshSelection({ repaint: false });
  }

  createDiagnostics() {
    this.base = select('基准架', []);
    this.gap = input('目标通道净距（mm）', { type: 'number', min: 0, step: 'any' });
    this.slots = input('槽位数', { type: 'number', min: 1, step: 1, value: 1 });
    this.slotField = field('槽位数（相邻为 1）', this.slots);
    this.sameSize = input('统一宽度和长度', { type: 'checkbox' });
    this.align = select('对齐方式', alignModes, 'none');
    this.columns = input('目标列数', { type: 'number', min: 1, step: 1 });
    this.rows = {
      rectangular: diagnostic('rectangular', '书架矩形化'),
      parallel: diagnostic('parallel', '多架平行平移', field('基准架', this.base)),
      uniformSpacing: diagnostic('uniformSpacing', '等通道间距', field('目标通道净距（mm）', this.gap), this.slotField),
      alignment: diagnostic('alignment', '同宽同长与对齐',
        element('label', { className: 'calibration-toggle' }, this.sameSize, '统一宽度和长度'), field('对齐方式', this.align)),
      unifyColumns: diagnostic('unifyColumns', '统一列数', field('目标列数', this.columns)),
    };
    return element('div', { className: 'calibration-diagnostics', oninput: event => this.changeOptions(event) },
      Object.values(this.rows).map(row => row.node));
  }

  refreshSelection({ repaint = true } = {}) {
    const context = this.workbench.context();
    const selectedIds = new Set(context.selectedIds ?? []);
    const key = JSON.stringify([context.sessionId, context.mapId, context.versionId, [...selectedIds].sort()]);
    const changedSelection = key !== this.selectionKey;
    const changed = changedSelection || context.revision !== this.revision || context.snapshot !== this.snapshot;
    if (changed) {
      const order = new Map([...selectedIds].map((id, index) => [id, index]));
      this.selectionKey = key;
      this.revision = context.revision;
      this.snapshot = context.snapshot;
      this.shelves = (context.snapshot?.shelves ?? [])
        .filter(shelf => selectedIds.has(shelf.id) && shelf.lifecycle === 'active')
        .sort((first, second) => order.get(first.id) - order.get(second.id));
      this.names = new Map(this.shelves.map(shelf => [shelf.id,
        context.shelfLabels?.byShelf?.get(shelf.id)?.rackCode ?? shelf.displayCode]));
      this.analyze(context, changedSelection ? undefined : this.base.value);
      if (changedSelection) {
        this.setDefaults();
        this.report('');
      }
      this.recalculate(context, repaint);
    } else {
      this.updateAvailability(context);
    }
    return changed;
  }

  analyze(context, baseId) {
    const { parse, snapshot, shelfLabels } = context;
    this.analysis = parse && this.shelves.length
      ? analyzeShelfCalibration({ shelves: this.shelves, snapshot, shelfLabels, parse, baseId }) : null;
    const ids = new Set(this.analysis?.selected.map(({ frame }) => frame.shelfId) ?? []);
    this.base.replaceChildren(...this.shelves.filter(shelf => ids.has(shelf.id)).map(shelf =>
      element('option', { value: shelf.id }, this.names.get(shelf.id))));
    this.base.value = this.analysis?.parallel.baseId ?? '';
    this.describeAnalysis();
  }

  describeAnalysis() {
    const count = this.analysis?.count ?? 0;
    this.diagnostics.hidden = !count;
    if (!count) {
      this.selection.textContent = '请在地图上选择有效书架。';
      return;
    }
    this.selection.textContent = count === this.shelves.length ? `已选 ${count} 架书架` :
      `已选 ${this.shelves.length} 架书架，其中 ${count} 架可校准。`;
    const { rectangular, parallel, spacing, alignment, columns } = this.analysis;
    this.rows.rectangular.detail.textContent = `${rectangular.count} 架建议矩形化 · 最大角偏差 ` +
      `${measure(maxIn(rectangular.rows, row => row.maxAngleErrorDeg), '°', 2)} · 最大对边差 ` +
      measure(maxIn(rectangular.rows, row => Math.max(row.lengthDiffMm, row.depthDiffMm)), ' mm');
    this.rows.parallel.detail.textContent = count > 1
      ? `按基准架统一方向 · 最大角偏差 ${measure(parallel.maxAngleErrorDeg, '°', 2)}` : '请选择至少两架书架。';
    this.rows.uniformSpacing.detail.textContent = count > 1 ? summarizeSpacing(spacing) : '请选择至少两架书架。';
    this.rows.alignment.detail.textContent = count > 1 ? [
      alignModes.find(([mode]) => mode === alignment.mode)?.[1],
      `最大偏移 ${measure(alignment.maxResidualMm, ' mm')}`,
      `长 ${measure(alignment.lengthMm, ' mm')} × 进深 ${measure(alignment.depthMm, ' mm')}`,
    ].join(' · ') : '请选择至少两架书架。';
    this.rows.unifyColumns.detail.textContent = summarizeColumns(columns);
    this.slotField.hidden = !spacing.ambiguous;
  }

  setDefaults() {
    const current = this.analysis;
    this.rows.rectangular.control.checked = Boolean(current?.rectangular.needsCalibration);
    this.rows.parallel.control.checked = Boolean(current?.parallel.needsCalibration);
    this.rows.uniformSpacing.control.checked = Boolean(current?.spacing.needsCalibration);
    this.rows.alignment.control.checked = Boolean(current?.alignment.needsCalibration);
    this.rows.unifyColumns.control.checked = Boolean(current?.columns.needsCalibration);
    this.sameSize.checked = Boolean(current?.alignment.sizeMismatch);
    this.align.value = current?.alignment.mode ?? 'none';
    this.gap.value = current?.spacing.ambiguous ? '' : (current?.spacing.gapMm ?? '');
    this.slots.value = '1';
    this.columns.value = current?.columns.recommendedColumns ?? '';
  }

  changeOptions({ target }) {
    const context = this.workbench.context();
    if (target === this.base) this.analyze(context, this.base.value);
    this.report('');
    this.recalculate(context);
  }

  options() {
    const multi = this.analysis?.count > 1;
    const enabled = key => multi && this.rows[key].control.checked;
    return {
      rectangular: this.rows.rectangular.control.checked,
      parallel: enabled('parallel'), uniformSpacing: enabled('uniformSpacing'),
      gapMm: this.gap.valueAsNumber,
      slotSteps: this.analysis?.spacing.ambiguous ? this.slots.valueAsNumber : undefined,
      sameSize: enabled('alignment') && this.sameSize.checked,
      alignMode: enabled('alignment') ? this.align.value : 'none',
      unifyColumns: enabled('unifyColumns'), columns: this.columns.valueAsNumber,
    };
  }

  recalculate(context, repaint = true) {
    this.plan = this.analysis?.count ? buildShelfCalibrationPlan(this.analysis, this.options()) : null;
    this.errors.textContent = describeIssues(this.plan?.errors);
    this.errors.hidden = !this.errors.textContent;
    this.warnings.textContent = describeIssues(this.plan?.warnings);
    this.warnings.hidden = !this.warnings.textContent;
    this.preview.hidden = !this.plan?.items.length;
    this.preview.replaceChildren(...this.previewRows());
    this.updateAvailability(context);
    if (this.viewport) constrainFloatingPanels(this.viewport);
    if (repaint) this.workbench.repaint();
  }

  previewRows() {
    if (!this.plan?.items.length) return [];
    const changed = new Set(this.plan.items.map(item => item.shelfId));
    const rows = this.plan.rows.filter(row => changed.has(row.shelfId));
    const nodes = rows.slice(0, 10).map(row => {
      const gap = row.gapMm === null ? null :
        `${row.slotSteps > 1 ? '跨排净距' : '净距'} ${measure(row.gapMm, ' mm')}`;
      const parts = [this.names.get(row.shelfId), `位移 ${measure(row.displacementMm, ' mm')}`,
        gap, row.columns === undefined ? null : `${row.columns} 列`];
      return element('li', {}, parts.filter(Boolean).join(' · '));
    });
    if (rows.length > nodes.length) nodes.push(element('li', {}, `另有 ${rows.length - nodes.length} 架书架`));
    return nodes;
  }

  updateAvailability(context) {
    const multi = this.analysis?.count > 1;
    const writable = isWritable(context) && !this.busy;
    this.diagnostics.inert = !writable;
    for (const [key, { control }] of Object.entries(this.rows)) control.disabled = !multi && key !== 'rectangular';
    this.base.disabled = !multi;
    this.gap.disabled = !multi || !this.rows.uniformSpacing.control.checked;
    this.slots.disabled = this.gap.disabled || this.slotField.hidden;
    this.sameSize.disabled = this.align.disabled = !multi || !this.rows.alignment.control.checked;
    this.columns.disabled = !multi || !this.rows.unifyColumns.control.checked;
    this.apply.disabled = !writable || !this.plan?.ok || !this.plan.items.length;
    this.undo.disabled = Boolean(this.busy || !isLastCalibration(context, this.lastApplied));
  }

  report(message, error = false) {
    this.feedback.textContent = message;
    this.feedback.hidden = !message;
    this.feedback.classList.toggle('form-error', error);
  }

  async applyCalibration() {
    if (this.refreshSelection() || this.apply.disabled) return;
    const command = { kind: 'shelf.calibrate', items: this.plan.items };
    const result = await this.runMutation(() => this.workbench.applyCalibration(command));
    if (result?.ok && this.panel.isConnected) {
      const { versionId, revision, operationCursor } = result.value;
      this.lastApplied = { versionId, revision, operationCursor };
      this.report(`已校准 ${command.items.length} 架书架。`);
      this.updateAvailability(this.workbench.context());
    }
  }

  async undoCalibration() {
    this.refreshSelection();
    if (this.undo.disabled) return;
    const result = await this.runMutation(() => this.workbench.undoCalibration(this.lastApplied));
    if (result?.ok && this.panel.isConnected) {
      this.lastApplied = undefined;
      this.report('已撤销本次校准。');
      this.updateAvailability(this.workbench.context());
    }
  }

  async runMutation(submit) {
    this.busy = true;
    this.report('');
    this.updateAvailability(this.workbench.context());
    try {
      const result = await submit();
      if (!result?.ok) this.report(result?.message ?? '校准操作未完成。', true);
      return result;
    } catch (error) {
      this.report(error?.message ?? '校准操作未完成。', true);
      return null;
    } finally {
      this.busy = false;
      if (this.panel.isConnected) this.refreshSelection();
    }
  }

  overlays() {
    if (!this.plan?.items.length) return [];
    const changed = new Set(this.plan.items.map(item => item.shelfId));
    return [
      ...this.shelves.filter(shelf => changed.has(shelf.id)).map(shelf =>
        ({ points: shelf.cornersGrid, stroke: '#f4bf74', dash: [4, 4] })),
      ...this.plan.items.map(item => ({ points: item.cornersGrid, stroke: '#75e4c2', fill: '#75e4c224' })),
    ];
  }
}

export function mountShelfCalibrationPanel(options) {
  const panel = new ShelfCalibrationPanel(options);
  return {
    panel: panel.panel,
    refreshSelection: () => panel.refreshSelection(),
    overlays: () => panel.overlays(),
  };
}
