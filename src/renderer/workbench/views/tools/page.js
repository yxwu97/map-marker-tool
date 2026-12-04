import {
  centerMapOn, createRasterCache, drawMap, fitMapView, mapPointer,
} from '../../../canvas/index.js';
import { byId, button, describeIssues, element, input } from '../../core/dom.js';

const statusLabels = { draft: '草稿', published: '发布版', discarded: '已结束' };
export const viewSettings = view => ({
  colorScheme: view.colorScheme, flipX: view.flipX, flipY: view.flipY, rotation: view.rotation,
});

export function isCurrent(workbench, context) {
  const scope = workbench.scope();
  return scope.sessionId === context.sessionId && scope.mapId === context.mapId &&
    scope.versionId === context.versionId;
}

export function draftBase(context) {
  return {
    sessionId: context.sessionId, mapId: context.mapId,
    versionId: context.versionId, expectedRevision: context.revision,
  };
}

export function isReadOnly(context) {
  return context.readOnly || context.status !== 'draft';
}

export function optionalNumber(control) {
  return control.value === '' ? undefined : control.valueAsNumber;
}

export function numberField(label, value, attributes = {}) {
  return input(label, { type: 'number', step: 'any', value: value ?? '', ...attributes });
}

export function makePage({ root, close, workbench, context }, descriptor) {
  const { id, title, detail, previewTitle, action } = descriptor;
  const readOnly = descriptor.writable && isReadOnly(context);
  const feedback = element('p', { role: 'status', className: 'tool-feedback' });
  const controls = element('section', { className: 'tool-panel tool-parameters', 'aria-label': '操作参数' },
    element('h3', {}, '操作参数'));
  const previewBody = element('div', { className: 'tool-preview-body' });
  const preview = element('section', { className: 'tool-panel tool-preview', 'aria-label': previewTitle },
    element('h3', {}, previewTitle), previewBody);
  const back = button('←　返回标注工作台', () => workbench.guardLeave(), { className: 'tool-back' });
  const cancel = button('取消', close);
  const apply = button(action, () => {}, { className: 'primary tool-apply', disabled: Boolean(readOnly) });
  const heading = element('h2', { id: 'active-tool-title' }, title);
  const page = element('article', { className: 'tool-page', 'data-tool': id, 'aria-labelledby': heading.id },
    element('header', { className: 'tool-heading' },
      back,
      element('div', { className: 'tool-trail' },
        ['工具', context.map?.name, [context.version?.versionLabel, statusLabels[context.status]].filter(Boolean).join(' ')]
          .filter(Boolean).join(' / ')),
      heading, element('p', { className: 'tool-description' }, detail)),
    element('div', { className: 'tool-columns' }, controls, preview),
    element('footer', { className: 'tool-footer' },
      element('div', {}, element('p', {}, '返回后保留地图位置和书架选择。'), feedback),
      element('div', { className: 'tool-actions' }, cancel, apply)));
  root.replaceChildren(page);
  const returnToTrigger = document.activeElement;
  back.focus({ preventScroll: true });
  let canApply = !readOnly;
  let committing = false;

  function syncButtons() {
    apply.disabled = committing || !canApply || Boolean(readOnly);
    cancel.disabled = committing;
    back.disabled = committing;
    controls.inert = committing;
    previewBody.inert = committing;
  }

  function report(message, tone = 'neutral') {
    feedback.textContent = message ?? '';
    feedback.dataset.tone = tone;
  }

  if (readOnly) report('当前版本只读，可查看工具参数。', 'warning');
  return {
    controls, preview: previewBody, apply, report, readOnly,
    setAvailable(value) { canApply = value; syncButtons(); },
    setCommitting(value) { committing = value; syncButtons(); },
    dispose() {
      if (returnToTrigger?.isConnected && returnToTrigger.getClientRects().length) {
        returnToTrigger.focus({ preventScroll: true });
      } else if (byId('map-canvas')) {
        requestAnimationFrame(() => {
          if (!byId('app')?.classList.contains('tool-open')) byId('map-canvas')?.focus({ preventScroll: true });
        });
      }
    },
  };
}

/** Fit a separate canvas without changing the active map transform. */
export function mountPreview(root, context, { label, onPick, onBox, showLabels = true } = {}) {
  const canvas = element('canvas', { 'aria-label': label ?? '底图预览', ...(onPick || onBox ? { tabindex: 0 } : {}) });
  const surface = element('div', { className: 'tool-canvas' }, canvas);
  root.append(surface);
  const cache = createRasterCache();
  let parse = context.parse;
  let grid = context.grid;
  let settings = viewSettings(context.view);
  let overlays = [];
  let selectedIds = context.selectedIds;
  let selectedRegionId = context.selectedRegionId;
  let view;
  let focus = null;
  let drag = null;
  const size = () => ({ width: surface.clientWidth, height: surface.clientHeight });
  const boxPoints = (a, b) => {
    const x0 = Math.min(a[0], b[0]);
    const x1 = Math.max(a[0], b[0]);
    const y0 = Math.min(a[1], b[1]);
    const y1 = Math.max(a[1], b[1]);
    return [[x0, y0], [x0, y1], [x1, y1], [x1, y0]];
  };

  function paint() {
    const viewport = size();
    if (!viewport.width || !viewport.height || !grid) return;
    view = fitMapView(parse, viewport, settings, 12);
    if (focus) {
      view = centerMapOn(parse, { ...view, scale: Math.max(view.scale, 1) }, focus, viewport);
    }
    const dragOverlay = drag?.end && {
      points: boxPoints(drag.start, drag.end), fill: '#75E4C227', stroke: '#75E4C2', dash: [5, 4],
    };
    drawMap(canvas, {
      parse, grid, snapshot: context.snapshot, view, viewport, cache, showLabels,
      assetSha256: context.version.asset.sha256,
      selection: { shelfIds: selectedIds, regionId: selectedRegionId },
      overlays: dragOverlay ? [...overlays, dragOverlay] : overlays,
    });
  }

  function gridAt(event) {
    if (!view) paint();
    if (!view) return null;
    const bounds = canvas.getBoundingClientRect();
    return mapPointer([event.clientX - bounds.left, event.clientY - bounds.top], { parse, view });
  }

  function dragPoint(event) {
    const point = gridAt(event)?.gridXY;
    if (!point) return null;
    return [Math.max(-.5, Math.min(parse.width - .5, point[0])),
      Math.max(-.5, Math.min(parse.height - .5, point[1]))];
  }

  if (onPick) canvas.addEventListener('click', event => {
    const position = gridAt(event);
    if (position?.inside) onPick(position.gridXY);
  });
  if (onBox) {
    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !onBox.enabled()) return;
      const proposed = gridAt(event);
      if (!proposed?.inside) return;
      canvas.setPointerCapture(event.pointerId);
      drag = { pointerId: event.pointerId, start: proposed.gridXY };
    });
    canvas.addEventListener('pointermove', event => {
      if (drag?.pointerId !== event.pointerId) return;
      drag.end = dragPoint(event);
      paint();
    });
    canvas.addEventListener('pointerup', event => {
      if (drag?.pointerId !== event.pointerId) return;
      const end = dragPoint(event);
      const start = drag.start;
      drag = null;
      if (end && Math.abs(end[0] - start[0]) >= 1 && Math.abs(end[1] - start[1]) >= 1) {
        onBox.select(boxPoints(start, end));
      }
      paint();
    });
    canvas.addEventListener('pointercancel', () => { drag = null; paint(); });
  }

  const observer = new ResizeObserver(paint);
  observer.observe(surface);
  paint();
  return {
    setLayers(next) {
      if (next.parse) parse = next.parse;
      if (next.grid) grid = next.grid;
      if (next.settings) settings = next.settings;
      if (next.overlays) overlays = next.overlays;
      if ('focus' in next) focus = next.focus;
      if (next.selectedIds) selectedIds = next.selectedIds;
      if ('regionId' in next) selectedRegionId = next.regionId;
      paint();
    },
    dispose() { observer.disconnect(); cache.clear(); },
  };
}

/** Preserve the submitted mutation ID across an interrupted response. */
export function draftCommit({ workbench, context }, page, includeGrid = false) {
  let last;
  let pending;
  return (method, payload) => {
    if (pending) return pending;
    if (!isCurrent(workbench, context)) return Promise.resolve({ ok: false, message: '已切换到其他地图版本。' });
    const params = { ...draftBase(context), ...payload };
    const key = JSON.stringify([method, params]);
    if (key !== last?.key) last = { key, request: { ...params, mutationId: crypto.randomUUID() } };
    page.setCommitting(true);
    pending = (async () => {
      const reply = await workbench.request(method, last.request);
      if (!reply.ok) {
        page.report(reply.message, 'error');
        return reply;
      }
      if (isCurrent(workbench, context)) {
        const current = await workbench.refreshVersion({ includeGrid });
        if (current?.ok) context.revision = current.value.revision;
        else if (Number.isSafeInteger(reply.value?.revision)) context.revision = reply.value.revision;
      }
      const issues = reply.value?.issues ?? [];
      if (issues.length) page.report(describeIssues(issues), 'warning');
      return reply;
    })().finally(() => {
      pending = null;
      page.setCommitting(false);
    });
    return pending;
  };
}

export function discardPreview(workbench, context, previewId) {
  if (previewId) void workbench.request('job.cancel', { sessionId: context.sessionId, previewId });
}

export function applyAndClose(page, save, workbench, close, message) {
  page.apply.addEventListener('click', async () => {
    const reply = await save();
    if (!reply?.ok) return;
    close();
    workbench.notify(typeof message === 'function' ? message(reply.value) : message);
  });
}
