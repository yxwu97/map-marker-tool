import {
  centerMapOn, createRasterCache, drawMap, drawMapOverview, fitMapView, hitTestMap,
  mapPointer, mapScaleBar, resizeMapView, zoomMapAt,
} from '../../canvas/index.js';
import { createViewTransform, mapMetrics } from '../../../shared/map/index.js';
import { describeShelfLabels, shelvesInBox, snapshotGeometry } from '../../../shared/annotations/index.js';
import { shelfCornerName } from '../views/shelf-corners.js';
import { byId } from './dom.js';
import { constrainFloatingPanels } from './floating-panel.js';

function pointerLocation(screen, context, event) {
  return { ...mapPointer(screen, context), altKey: event.altKey, shiftKey: event.shiftKey };
}

function canvasInteraction(state) {
  return state.editor ?? state.analysis ?? (state.recognition?.editingNodes?.() ? state.recognition : null);
}

function movedPastClick([x, y], [startX, startY]) {
  return Math.hypot(x - startX, y - startY) > 4;
}

function rect([x1, y1], [x2, y2]) {
  return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
}

export function clampRecognitionBox(points, parse) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const x0 = Math.max(-0.5, Math.min(...xs));
  const y0 = Math.max(-0.5, Math.min(...ys));
  const x1 = Math.min(parse.width - 0.5, Math.max(...xs));
  const y1 = Math.min(parse.height - 0.5, Math.max(...ys));
  if (!(x1 - x0 >= 1 && y1 - y0 >= 1)) return null;
  return [[x0, y0], [x0, y1], [x1, y1], [x1, y0]];
}

function visibleMapCenter(viewport, { width, height }) {
  const box = byId('recognition-slot').firstElementChild?.getBoundingClientRect();
  const [x, y] = [width / 2, height / 2];
  if (!box?.width || !box.height) return [x, y];
  const bounds = viewport.getBoundingClientRect();
  const left = box.left - bounds.left;
  const right = box.right - bounds.left;
  const top = box.top - bounds.top;
  const bottom = box.bottom - bounds.top;
  if (x < left || x > right || y < top || y > bottom) return [x, y];
  const toolbarBottom = byId('canvas-tools').getBoundingClientRect().bottom - bounds.top;
  const footerTop = byId('canvas-footer').getBoundingClientRect().top - bounds.top;
  const strips = [
    [left, [left / 2, y]],
    [width - right, [(width + right) / 2, y]],
    [top - toolbarBottom, [x, (top + toolbarBottom) / 2]],
    [footerTop - bottom, [x, (footerTop + bottom) / 2]],
  ];
  return strips.reduce((best, strip) => strip[0] > best[0] ? strip : best)[1];
}

function cornerFrame(corners, parse, view) {
  const unit = createViewTransform(parse, { ...view, scale: 1 });
  const points = corners.map(unit.gridToScreen);
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  const left = Math.min(...xs), right = Math.max(...xs);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  const smallestEdge = Math.min(...points.map(([x, y], index) => {
    const [u, v] = points[(index + 1) % points.length];
    return Math.hypot(u - x, v - y);
  }));
  return {
    horizontal: right - left, vertical: bottom - top, smallestEdge,
    centerGrid: unit.screenToGrid([(left + right) / 2, (top + bottom) / 2]),
  };
}

function unobstructedRects(space, obstacle) {
  const { left, top, right, bottom } = space;
  if (obstacle.right <= left || obstacle.left >= right || obstacle.bottom <= top || obstacle.top >= bottom) {
    return [space];
  }
  return [
    { ...space, right: obstacle.left }, { ...space, left: obstacle.right },
    { ...space, bottom: obstacle.top }, { ...space, top: obstacle.bottom },
  ].filter(rect => rect.left < rect.right && rect.top < rect.bottom);
}

function recognitionViewingAreas(bounds) {
  const inset = 12;
  const toolbar = byId('canvas-tools').getBoundingClientRect();
  const footer = byId('canvas-footer').getBoundingClientRect();
  const area = {
    left: bounds.left + inset, right: bounds.right - inset,
    top: Math.max(bounds.top, toolbar.bottom) + inset,
    bottom: Math.min(bounds.bottom, footer.top) - inset,
  };
  if (area.left >= area.right || area.top >= area.bottom) return [];
  const obstacles = [byId('recognition-slot').firstElementChild, byId('map-overview')];
  return obstacles.reduce((available, node) => {
    const rect = node?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return available;
    const obstacle = {
      left: rect.left - inset, right: rect.right + inset, top: rect.top - inset, bottom: rect.bottom + inset,
    };
    return available.flatMap(candidate => unobstructedRects(candidate, obstacle));
  }, [area]);
}

export function createShelfLabelCache() {
  let cached;
  return ({ sessionId, versionId, revision, snapshot, parse }) => {
    if (!snapshot || !parse) {
      cached = undefined;
      return undefined;
    }
    if (!cached || cached.sessionId !== sessionId || cached.versionId !== versionId || cached.revision !== revision) {
      const { regions, shelves } = snapshotGeometry(snapshot);
      cached = { sessionId, versionId, revision, labels: describeShelfLabels(regions, shelves, mapMetrics(parse)) };
    }
    return cached.labels;
  };
}

export function mountCanvas(app) {
  const viewport = byId('viewport');
  const canvas = byId('map-canvas');
  const overview = byId('overview-canvas');
  const cache = createRasterCache();
  let overviewTransform;
  let previous;
  let queued = false;
  let drag;
  let space = false;

  function size() { return { width: viewport.clientWidth, height: viewport.clientHeight }; }
  function point(event) {
    const bounds = canvas.getBoundingClientRect();
    return [event.clientX - bounds.left, event.clientY - bounds.top];
  }
  function transform() {
    const { parse, view } = app.context();
    return createViewTransform(parse, view);
  }

  function paint() {
    queued = false;
    const context = app.context();
    const dims = size();
    if (!dims.width || !dims.height) return;
    const { parse, grid, version, snapshot, view, layout, selectedIds, selectedRegionId,
      hoveredShelfId, editor, shelfLabels, recognition } = context;
    canvas.style.cursor = editor?.cursor?.() ?? '';
    if (!parse || !grid) {
      canvas.width = 0;
      canvas.height = 0;
      cache.clear();
      return;
    }
    const overlays = [...(context.analysis?.overlays?.() ?? []), ...(editor?.overlays?.() ?? []),
      ...(recognition?.overlays?.() ?? []), ...(context.shelfCalibration?.overlays?.() ?? [])];
    if (drag?.kind === 'box' && drag.current) overlays.push({
      points: rect(drag.anchor, drag.current).map(transform().screenToGrid),
      stroke: '#75e4c2', fill: '#75e4c223', dash: [4, 3],
    });
    const showCornerNumbers = !editor && layout.showCornerNumbers;
    const cornerNames = showCornerNumbers && selectedIds.length === 1
      ? [0, 1, 2, 3].map(index => shelfCornerName(shelfLabels?.byShelf?.get(selectedIds[0]), index))
      : undefined;
    drawMap(canvas, {
      parse, grid, assetSha256: version.asset?.sha256, snapshot, view, viewport: dims, cache, overlays,
      shelfLabels: shelfLabels?.byShelf, showAuxiliaries: layout.showAuxiliaries,
      selection: { shelfIds: selectedIds, regionId: recognition?.regionId?.() ?? selectedRegionId, hoveredShelfId, cornerNames,
        baseShelfId: editor?.baseShelfId?.() },
    });
    overviewTransform = drawMapOverview(overview, {
      parse, grid, assetSha256: version.asset?.sha256, viewport: { width: 86, height: 108 },
      view, cache, mainViewport: dims,
    }).transform;
    const scale = mapScaleBar(parse, view, 72);
    const bar = byId('scale-bar');
    bar.style.width = Math.round(scale.pixels) + 'px';
    bar.textContent = scale.label;
    byId('zoom-value').textContent = Math.round((view.scale ?? 1) * 100) + '%';
  }

  function schedule() {
    if (!queued) {
      queued = true;
      requestAnimationFrame(() => {
        try { paint(); } catch (error) { app.notify(error.message, { error: true }); }
      });
    }
  }

  function fit() {
    const { parse, view } = app.context();
    if (parse && size().width) app.updateView(fitMapView(parse, size(), view));
  }

  function locate(gridXY, minScale = 0) {
    const { parse, view } = app.context();
    const dims = size();
    if (!parse || !dims.width || !dims.height) return;
    const scaled = { ...view, scale: Math.max(view.scale ?? 1, minScale) };
    const centered = centerMapOn(parse, scaled, gridXY, dims);
    if (minScale > 0) {
      const [x, y] = visibleMapCenter(viewport, dims);
      centered.panX += x - dims.width / 2;
      centered.panY += y - dims.height / 2;
    }
    app.updateView(centered);
  }

  function frameCorners(corners) {
    const { parse, view } = app.context();
    const { width, height } = size();
    if (!parse || !width || !height) return;
    const { horizontal, vertical, smallestEdge } = cornerFrame(corners, parse, view);
    const scale = Math.min(16, width * 0.62 / horizontal, height * 0.52 / vertical,
      Math.max(view.scale, 26 / smallestEdge));
    const center = corners.reduce(([x, y], [u, v]) => [x + u / corners.length, y + v / corners.length], [0, 0]);
    const centered = centerMapOn(parse, { ...view, scale }, center, { width: width * 0.88, height: height * 0.91 });
    app.updateView(centered, { persist: false });
  }

  function frameRecognitionCorners(corners) {
    const { parse, view } = app.context();
    const dims = size();
    if (!parse || !dims.width || !dims.height) return;
    const bounds = canvas.getBoundingClientRect();
    const { horizontal, vertical, smallestEdge, centerGrid } = cornerFrame(corners, parse, view);
    const best = recognitionViewingAreas(bounds).map(area => ({
      ...area, fit: Math.min((area.right - area.left) / horizontal, (area.bottom - area.top) / vertical),
    })).reduce((best, area) => (!best || area.fit > best.fit ? area : best), null);
    if (!best) return frameCorners(corners);
    const scale = Math.min(16, best.fit, Math.max(view.scale, 2, 26 / smallestEdge));
    const centered = centerMapOn(parse, { ...view, scale }, centerGrid, dims);
    centered.panX += (best.left + best.right) / 2 - bounds.left - dims.width / 2;
    centered.panY += (best.top + best.bottom) / 2 - bounds.top - dims.height / 2;
    app.updateView(centered, { persist: false });
  }

  function zoom(pixels, scale) {
    const { parse, view } = app.context();
    if (!parse) return;
    app.updateView(zoomMapAt(parse, view, pixels, Math.min(20, Math.max(0.025, scale))));
  }

  function mode() { return viewport.dataset.mode || 'select'; }

  function pointerDown(event) {
    const state = app.context();
    if (!state.parse || ![0, 1].includes(event.button)) return;
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    const p = point(event);
    const location = pointerLocation(p, state, event);
    const interaction = canvasInteraction(state);
    const pan = { anchor: p, panX: state.view.panX, panY: state.view.panY };
    if (event.button === 1 || space || mode() === 'pan') {
      drag = { kind: 'pan', ...pan };
    } else if (interaction?.pointer) {
      const response = interaction.pointer('down', location, p, state.view);
      if (response === 'miss' && state.editor?.kind === 'corners') {
        const target = hitTestMap(p, state);
        const shelfId = target.kind === 'shelf' && target.id !== state.editor.shelfId() ? target.id : null;
        drag = { kind: 'editor-miss', ...pan, interaction, shelfId };
      } else if (response === false) {
        if (interaction !== state.recognition) return;
        drag = { kind: 'editor-miss', ...pan, interaction };
      } else {
        drag = { kind: 'edit', interaction };
      }
    } else {
      const target = hitTestMap(p, state);
      const recognizing = mode() === 'fit';
      drag = { kind: target.kind === 'shelf' && !recognizing ? 'click' : 'box', target, anchor: p, recognizing,
        append: event.shiftKey, toggle: event.metaKey || event.ctrlKey };
    }
    canvas.setPointerCapture(event.pointerId);
  }

  function pointerMove(event) {
    const state = app.context();
    if (!state.parse) return;
    const p = point(event);
    const position = pointerLocation(p, state, event);
    const interaction = canvasInteraction(state);
    app.updateCoordinates(position);
    if (!drag) {
      if (interaction?.pointer) interaction.pointer('hover', position, p, state.view);
      else {
        const target = hitTestMap(p, state);
        app.hoverShelf(target.kind === 'shelf' ? target.id : null);
      }
      return;
    }
    if (drag.kind === 'editor-miss' && drag.interaction === interaction && movedPastClick(p, drag.anchor)) {
      drag.kind = 'pan';
    }
    if (drag.kind === 'pan') {
      app.updateView({ panX: drag.panX + p[0] - drag.anchor[0], panY: drag.panY + p[1] - drag.anchor[1] }, { persist: false });
    } else if (drag.kind === 'box') {
      drag.current = p;
      schedule();
    } else if (drag.kind === 'edit' && drag.interaction === interaction) interaction.pointer('move', position, p, state.view);
  }

  function finishRecognitionBox(anchor, p, parse) {
    if (mode() !== 'fit') return;
    const corners = clampRecognitionBox(rect(anchor, p).map(transform().screenToGrid), parse);
    if (!corners) {
      app.notify('请在地图范围内框选至少 1 格的识别区域。', { error: true });
      return;
    }
    app.setMode('select');
    void app.run('tool.recognition', { boxCorners: corners });
  }

  function pointerUp(event) {
    if (!drag) return;
    const previousDrag = drag;
    drag = undefined;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    const state = app.context();
    if (!state.parse) return;
    const p = point(event);
    const { kind, anchor, target, append, toggle } = previousDrag;
    if (kind === 'edit') {
      const interaction = canvasInteraction(state);
      if (interaction === previousDrag.interaction) interaction.pointer('up', pointerLocation(p, state, event), p, state.view);
    } else if (kind === 'editor-miss') {
      const { shelfId, interaction } = previousDrag;
      if (shelfId && state.editor === interaction && !movedPastClick(p, anchor)) {
        void app.switchCornerShelf(shelfId, { reveal: true });
      }
    } else if (kind === 'pan') {
      app.updateView({});
    } else if (previousDrag.recognizing) {
      finishRecognitionBox(anchor, p, state.parse);
    } else if (kind === 'box' && movedPastClick(p, anchor)) {
      const corners = rect(anchor, p).map(transform().screenToGrid);
      const shelves = state.snapshot.shelves.filter(shelf => shelf.lifecycle === 'active')
        .map(shelf => ({ id: shelf.id, corners: shelf.cornersGrid }));
      const ids = shelvesInBox(shelves, corners);
      app.selectShelves(append ? [...new Set([...state.selectedIds, ...ids])] : ids);
    } else if (target?.kind === 'shelf') {
      const selected = state.selectedIds;
      const ids = toggle || append
        ? (toggle && selected.includes(target.id) ? selected.filter(id => id !== target.id) : [...new Set([...selected, target.id])])
        : [target.id];
      app.selectShelves(ids, target.id, { reveal: true });
    } else if (target?.kind === 'region') {
      app.selectShelves([]);
      app.selectRegion(target.id, { show: true });
    } else if (!append) {
      app.selectShelves([]);
    }
    schedule();
  }

  canvas.addEventListener('wheel', event => {
    const { parse, view } = app.context();
    if (!parse) return;
    event.preventDefault();
    zoom(point(event), (view.scale ?? 1) * Math.exp(-Math.max(-200, Math.min(event.deltaY, 200)) * 0.0025));
  }, { passive: false });
  canvas.addEventListener('pointerdown', pointerDown);
  canvas.addEventListener('pointermove', pointerMove);
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', () => {
    if (drag?.kind === 'edit') drag.interaction.cancelPointer?.();
    drag = undefined;
    schedule();
  });
  canvas.addEventListener('pointerleave', () => {
    if (drag) return;
    const { editor } = app.context();
    if (editor?.kind === 'corners') editor.pointer('leave');
    app.hoverShelf(null);
  });
  canvas.addEventListener('contextmenu', event => {
    event.preventDefault();
    const context = app.context();
    if (!context.parse) return;
    const target = hitTestMap(point(event), context);
    if (target.kind === 'shelf' && context.editor?.kind !== 'corners' && !context.selectedIds.includes(target.id)) {
      app.selectShelves([target.id], target.id);
    }
    if (target.kind === 'region') app.selectRegion(target.id);
    app.showObjectMenu({ surface: 'canvas', shelfId: target.kind === 'shelf' ? target.id : undefined,
      regionId: target.kind === 'region' ? target.id : undefined, gridPoint: target.gridXY,
      point: [event.clientX, event.clientY], trigger: canvas });
  });
  canvas.addEventListener('dblclick', event => {
    const context = app.context();
    if (!context.parse || canvasInteraction(context)) return;
    const target = hitTestMap(point(event), context);
    if (target.kind === 'shelf') void app.run('shelf.locate', { shelfId: target.id });
  });
  canvas.addEventListener('keydown', event => {
    if (event.code === 'Space' && !event.metaKey && !event.ctrlKey) { space = true; event.preventDefault(); }
  });
  window.addEventListener('keyup', event => { if (event.code === 'Space') space = false; });
  window.addEventListener('blur', () => { space = false; });
  overview.addEventListener('pointerdown', event => {
    if (!overviewTransform) return;
    const bounds = overview.getBoundingClientRect();
    locate(overviewTransform.screenToGrid([event.clientX - bounds.left, event.clientY - bounds.top]));
  });
  for (const [id, factor] of [['zoom-in', 1.25], ['zoom-out', 0.8], ['zoom-value', 0]]) {
    byId(id).addEventListener('click', () => {
      const view = app.context().view;
      const { width, height } = size();
      zoom([width / 2, height / 2], factor ? (view.scale ?? 1) * factor : 1);
    });
  }
  new ResizeObserver(() => {
    const next = size();
    if (!next.width || !next.height) return;
    constrainFloatingPanels(viewport);
    const { parse, view } = app.context();
    if (parse && previous && (previous.width !== next.width || previous.height !== next.height) &&
        Number.isFinite(view.panX) && Number.isFinite(view.panY)) {
      app.updateView(resizeMapView(parse, view, previous, next), { persist: false });
    }
    previous = next;
    schedule();
  }).observe(viewport);
  return { paint: schedule, fit, locate, frameCorners, frameRecognitionCorners, size, cache };
}
