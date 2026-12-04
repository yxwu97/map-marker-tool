import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { createViewTransform } from '../../shared/map/index.js';
import { quadCenter } from '../../shared/annotations/geometry.js';
import { canvasContext, createRasterCache } from './raster.js';
import { DEFAULT_MAP_VIEW, edgeMiddle, fitMapView, highestScreenPoint } from './view.js';

const EMPTY_SNAPSHOT = Object.freeze({ regions: [], shelves: [] });
const cacheByCanvas = new WeakMap();
const MAP_FILL = '#19242D';

function backingCanvas(canvas, viewport, dpr) {
  const cssWidth = viewport?.width ?? canvas.clientWidth ?? canvas.width;
  const cssHeight = viewport?.height ?? canvas.clientHeight ?? canvas.height;
  const width = Math.round(cssWidth * dpr);
  const height = Math.round(cssHeight * dpr);
  if (!Number.isFinite(dpr) || dpr <= 0 || !Number.isSafeInteger(width) || width < 1 ||
      !Number.isSafeInteger(height) || height < 1) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '地图视口的尺寸或像素比无效。');
  }
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  return { width: cssWidth, height: cssHeight };
}

function path(context, points, close = true) {
  context.beginPath();
  context.moveTo(...points[0]);
  for (let i = 1; i < points.length; i++) context.lineTo(...points[i]);
  if (close) context.closePath();
}

function visible(points, bounds) {
  return points.some(point => point[0] >= bounds.left) &&
    points.some(point => point[0] <= bounds.right) &&
    points.some(point => point[1] >= bounds.bottom) &&
    points.some(point => point[1] <= bounds.top);
}

function visibleBounds(viewport, transform) {
  const margin = 48;
  const oppositeCorners = [[-margin, -margin], [viewport.width + margin, viewport.height + margin]];
  const [[x0, y0], [x1, y1]] = oppositeCorners.map(transform.screenToGrid);
  return { left: Math.min(x0, x1), right: Math.max(x0, x1), bottom: Math.min(y0, y1), top: Math.max(y0, y1) };
}

function outline(context, points, scale, { stroke, fill, lineWidth = 1.5, dash = [], close = true }) {
  if (!points.length) return;
  path(context, points, close);
  if (fill) {
    context.fillStyle = fill;
    context.fill();
  }
  if (stroke) {
    context.strokeStyle = stroke;
    context.lineWidth = lineWidth / scale;
    context.setLineDash(dash.map(px => px / scale));
    context.stroke();
    if (dash.length) context.setLineDash([]);
  }
}

function shelfStyle(shelf, selected, hovered, base) {
  const normalStroke = shelf.reviewState === 'reviewed' ? '#56D8BE' : '#F4BF74';
  return {
    stroke: base ? '#FFD15C' : selected || hovered ? '#75E4C2' : normalStroke,
    fill: selected ? '#75E4C24A' : hovered ? '#75E4C22E' : '#75E4C216',
    lineWidth: selected ? 2 : hovered ? 1.75 : 1,
  };
}

function drawUprightLabels(context, labels, viewport, dpr) {
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.textBaseline = 'middle';
  context.lineJoin = 'round';
  for (const { text, screen: [x, y], color = '#F1F5F9', background, size = 11 } of labels) {
    if (!text || x < -48 || y < -24 || x > viewport.width + 48 || y > viewport.height + 24) continue;
    context.font = `600 ${size}px "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif`;
    context.fillStyle = color;
    if (background) {
      const width = context.measureText(text).width + 12;
      const left = Math.max(2, Math.min(x, viewport.width - width - 2));
      const top = Math.max(2, y - 22);
      context.fillStyle = background;
      context.fillRect(left, top, width, 18);
      context.fillStyle = color;
      context.textAlign = 'left';
      context.fillText(text, left + 6, top + 9);
    } else {
      context.textAlign = 'center';
      context.strokeStyle = '#172228';
      context.lineWidth = 2.5;
      context.strokeText(text, x, y);
      context.fillText(text, x, y);
    }
  }
}

function drawOverlays(context, overlays, labels, scale, transform) {
  for (const overlay of overlays) {
    const { points, markers, labels: overlayLabels = [], stroke = '#75E4C2' } = overlay;
    outline(context, points, scale, { ...overlay, stroke });
    if (markers) {
      context.fillStyle = stroke;
      for (const [x, y] of points) {
        context.beginPath();
        context.arc(x, y, 4 / scale, 0, Math.PI * 2);
        context.fill();
      }
    }
    for (const { point, text, color, size } of overlayLabels) {
      labels.push({ text, color, size, screen: transform.gridToScreen(point) });
    }
  }
}

/** Render a published or draft snapshot through one grid-to-CSS transform.
 * Selection and preview geometry are supplied by the caller and are not persisted. */
export function drawMap(canvas, {
  parse, grid, assetSha256, snapshot = EMPTY_SNAPSHOT, view = {}, viewport,
  dpr = globalThis.devicePixelRatio ?? 1, cache, selection = {}, overlays = [], showLabels = true,
}) {
  const dimensions = backingCanvas(canvas, viewport, dpr);
  const context = canvasContext(canvas);
  const display = { ...DEFAULT_MAP_VIEW, ...view };
  const transform = createViewTransform(parse, display);
  const { scale, colorScheme } = display;
  const bounds = visibleBounds(dimensions, transform);
  const labels = [];
  const selectedShelves = new Set(selection.shelfIds);
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.fillStyle = MAP_FILL;
  context.fillRect(0, 0, canvas.width, canvas.height);

  context.setTransform(...transform.forward.map(value => value * dpr));
  if (!cache) {
    if (!cacheByCanvas.has(canvas)) cacheByCanvas.set(canvas, createRasterCache());
    cache = cacheByCanvas.get(canvas);
  }
  cache.draw(context, { parse, grid, assetSha256, colorScheme, transform, viewport: dimensions, scale, dpr });

  for (const region of snapshot.regions) {
    const points = region.boundaryGrid;
    if (!visible(points, bounds)) continue;
    const active = region.id === selection.regionId;
    outline(context, points, scale, { stroke: '#79A8F3', fill: '#75A7EC13' });
    if (showLabels) labels.push({
      text: region.name || region.prefix || region.displayCode,
      screen: highestScreenPoint(points, transform),
      background: active ? '#365D91' : '#223952',
    });
  }

  const highlighted = [];
  for (const shelf of snapshot.shelves) {
    const corners = shelf.cornersGrid;
    if (shelf.lifecycle !== 'active' || !visible(corners, bounds)) continue;
    const selected = selectedShelves.has(shelf.id);
    const hovered = shelf.id === selection.hoveredShelfId;
    const base = selected && shelf.id === selection.baseShelfId && selectedShelves.size > 1;
    outline(context, corners, scale, shelfStyle(shelf, false, false, false));
    if (selected || hovered) highlighted.push({ shelf, selected, hovered, base });
    if (showLabels && (scale >= 0.8 || selected || hovered)) {
      labels.push({ text: shelf.displayCode, screen: transform.gridToScreen(quadCenter(corners)) });
      if (selected && selectedShelves.size === 1) {
        if (selection.showCorners) {
          for (const [index, point] of corners.entries()) {
            const [x, y] = transform.gridToScreen(point);
            labels.push({ text: `P${index + 1}`, screen: [x, y - 8], color: '#BBF8E7', size: 10 });
          }
        }
        const edge = shelf.faceConfig?.edge;
        if ([0, 1, 2, 3].includes(edge)) {
          const first = transform.gridToScreen(edgeMiddle(corners, edge));
          const second = transform.gridToScreen(edgeMiddle(corners, edge + 2));
          if (Math.hypot(first[0] - second[0], first[1] - second[1]) >= 16) {
            labels.push({ text: 'A', screen: first, color: '#BBF8E7', size: 10 });
            labels.push({ text: 'B', screen: second, color: '#BFD9FF', size: 10 });
          }
        }
      }
    }
  }

  const activeRegion = snapshot.regions.find(region => region.id === selection.regionId);
  if (activeRegion) outline(context, activeRegion.boundaryGrid, scale, { stroke: '#A7C9FF', lineWidth: 2 });
  for (const { shelf, selected, hovered, base } of highlighted) {
    outline(context, shelf.cornersGrid, scale, shelfStyle(shelf, selected, hovered, base));
  }
  drawOverlays(context, overlays, labels, scale, transform);
  drawUprightLabels(context, labels, dimensions, dpr);
  return { transform, viewport: dimensions, dpr };
}

export function drawMapOverview(canvas, {
  parse, grid, assetSha256, viewport, view = {}, dpr = globalThis.devicePixelRatio ?? 1, cache, mainViewport,
}) {
  const overview = fitMapView(parse, viewport, view, 4);
  let overlays = [];
  if (mainViewport) {
    const transform = createViewTransform(parse, view);
    const { width, height } = mainViewport;
    const points = [[0, 0], [width, 0], [width, height], [0, height]].map(transform.screenToGrid);
    overlays = [{ points, stroke: '#75E4C2', fill: '#75E4C228', lineWidth: 1 }];
  }
  return drawMap(canvas, {
    parse, grid, assetSha256, viewport, view: overview, dpr, cache, overlays, showLabels: false,
  });
}
