import {
  centerMapOn, createRasterCache, drawMap, drawMapOverview, fitMapView, hitTestMap,
  mapPointer, mapScaleBar, resizeMapView, zoomMapAt,
} from '../../canvas/index.js';
import { createViewTransform } from '../../../shared/map/index.js';
import { shelvesInBox } from '../../../shared/annotations/index.js';
import { byId } from './dom.js';

function rect([x1, y1], [x2, y2]) {
  return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];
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
    const { parse, grid, version, snapshot, view, selectedIds, selectedRegionId, hoveredShelfId, editor } = context;
    if (!parse || !grid) {
      canvas.width = 0;
      canvas.height = 0;
      cache.clear();
      return;
    }
    const overlays = [...(editor?.overlays?.() ?? [])];
    if (drag?.kind === 'box' && drag.current) overlays.push({
      points: rect(drag.anchor, drag.current).map(transform().screenToGrid),
      stroke: '#75e4c2', fill: '#75e4c223', dash: [4, 3],
    });
    drawMap(canvas, {
      parse, grid, assetSha256: version.asset?.sha256, snapshot, view, viewport: dims, cache, overlays,
      selection: { shelfIds: selectedIds, regionId: selectedRegionId, hoveredShelfId,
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

  function locate(gridXY) {
    const { parse, view } = app.context();
    if (parse && size().width) app.updateView(centerMapOn(parse, view, gridXY, size()));
  }

  function frameCorners(corners) {
    const { parse, view } = app.context();
    const { width, height } = size();
    if (!parse || !width || !height) return;
    const unit = createViewTransform(parse, { ...view, scale: 1 });
    const points = corners.map(unit.gridToScreen);
    const xs = points.map(point => point[0]);
    const ys = points.map(point => point[1]);
    const horizontal = Math.max(...xs) - Math.min(...xs);
    const vertical = Math.max(...ys) - Math.min(...ys);
    const smallestEdge = Math.min(...points.map(([x, y], i) => {
      const [u, v] = points[(i + 1) % points.length];
      return Math.hypot(u - x, v - y);
    }));
    const scale = Math.min(16, width * 0.62 / horizontal, height * 0.52 / vertical,
      Math.max(view.scale, 26 / smallestEdge));
    const center = corners.reduce(([x, y], [u, v]) => [x + u / corners.length, y + v / corners.length], [0, 0]);
    const centered = centerMapOn(parse, { ...view, scale }, center, { width: width * 0.88, height: height * 0.91 });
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
    const location = mapPointer(p, state);
    if (event.button === 1 || space || mode() === 'pan') {
      drag = { kind: 'pan', anchor: p, panX: state.view.panX, panY: state.view.panY };
    } else if (state.editor?.pointer) {
      const edit = state.editor.pointer('down', location, p, state.view);
      if (edit === false) return;
      drag = { kind: 'edit' };
    } else {
      const target = hitTestMap(p, state);
      drag = { kind: target.kind === 'shelf' && mode() !== 'fit' ? 'click' : 'box', target, anchor: p,
        append: event.shiftKey, toggle: event.metaKey || event.ctrlKey };
    }
    canvas.setPointerCapture(event.pointerId);
  }

  function pointerMove(event) {
    const state = app.context();
    if (!state.parse) return;
    const p = point(event);
    const position = mapPointer(p, state);
    app.updateCoordinates(position);
    if (!drag) {
      if (state.editor?.pointer) state.editor.pointer('hover', position, p, state.view);
      else {
        const target = hitTestMap(p, state);
        app.hoverShelf(target.kind === 'shelf' ? target.id : null);
      }
      return;
    }
    if (drag.kind === 'pan') {
      app.updateView({ panX: drag.panX + p[0] - drag.anchor[0], panY: drag.panY + p[1] - drag.anchor[1] }, { persist: false });
    } else if (drag.kind === 'box') {
      drag.current = p;
      schedule();
    } else if (drag.kind === 'edit') state.editor?.pointer?.('move', position, p, state.view);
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
      state.editor?.pointer?.('up', mapPointer(p, state), p, state.view);
    } else if (kind === 'pan') {
      app.updateView({});
    } else if (kind === 'box' && Math.hypot(p[0] - anchor[0], p[1] - anchor[1]) > 4) {
      const corners = rect(anchor, p).map(transform().screenToGrid);
      if (mode() === 'fit') {
        app.setMode('select');
        void app.run('tool.recognition', { boxCorners: corners });
      } else {
        const shelves = state.snapshot.shelves.filter(shelf => shelf.lifecycle === 'active')
          .map(shelf => ({ id: shelf.id, corners: shelf.cornersGrid }));
        const ids = shelvesInBox(shelves, corners);
        app.selectShelves(append ? [...new Set([...state.selectedIds, ...ids])] : ids);
      }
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
  canvas.addEventListener('pointercancel', () => { drag = undefined; schedule(); });
  canvas.addEventListener('pointerleave', () => { if (!drag) app.hoverShelf(null); });
  canvas.addEventListener('contextmenu', event => {
    event.preventDefault();
    const context = app.context();
    if (!context.parse) return;
    const target = hitTestMap(point(event), context);
    if (target.kind === 'shelf' && !context.selectedIds.includes(target.id)) app.selectShelves([target.id], target.id);
    if (target.kind === 'region') app.selectRegion(target.id);
    app.showObjectMenu({ surface: 'canvas', shelfId: target.kind === 'shelf' ? target.id : undefined,
      regionId: target.kind === 'region' ? target.id : undefined, gridPoint: target.gridXY,
      point: [event.clientX, event.clientY], trigger: canvas });
  });
  canvas.addEventListener('dblclick', event => {
    const context = app.context();
    if (!context.parse || context.editor) return;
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
    const { parse, view } = app.context();
    if (parse && previous && (previous.width !== next.width || previous.height !== next.height) &&
        Number.isFinite(view.panX) && Number.isFinite(view.panY)) {
      app.updateView(resizeMapView(parse, view, previous, next), { persist: false });
    }
    previous = next;
    schedule();
  }).observe(viewport);
  return { paint: schedule, fit, locate, frameCorners, size, cache };
}
