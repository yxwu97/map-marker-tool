import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { createViewTransform } from '../../shared/map/index.js';
import { quadCenter } from '../../shared/annotations/geometry.js';
import { canvasContext, createRasterCache } from './raster.js';
import { DEFAULT_MAP_VIEW, edgeMiddle, fitMapView, highestScreenPoint } from './view.js';

const EMPTY_SNAPSHOT = Object.freeze({ regions: [], shelves: [] });
const cacheByCanvas = new WeakMap();
const MAP_FILL = '#19242D';
const AUXILIARY_STROKE = '#63B3ED';
const CORNER_HALO_RADIUS = 11;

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
  for (const { text, screen: [x, y], color = '#F1F5F9', background, size = 11, align = 'center' } of labels) {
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
      context.textAlign = align;
      context.strokeStyle = '#172228';
      context.lineWidth = 2.5;
      context.strokeText(text, x, y);
      context.fillText(text, x, y);
    }
  }
}

function unitVector([x, y]) {
  const length = Math.hypot(x, y);
  return length > 1e-6 ? [x / length, y / length] : [0, 0];
}

function placeCornerLabel(corners, index, text, options) {
  const [x, y] = corners[index];
  const before = corners[(index + 3) % 4];
  const after = corners[(index + 1) % 4];
  const [bx, by] = unitVector([x - before[0], y - before[1]]);
  const [ax, ay] = unitVector([x - after[0], y - after[1]]);
  const [cx, cy] = quadCenter(corners);
  const [rx, ry] = unitVector([x - cx, y - cy]);
  let [ux, uy] = unitVector([bx + ax, by + ay]);
  if ((!ux && !uy) || ux * rx + uy * ry < 0) [ux, uy] = rx || ry ? [rx, ry] : [0, -1];
  const offset = CORNER_HALO_RADIUS + 9;
  const nearVertical = Math.abs(ux) < 0.32;
  return {
    ...options, text,
    screen: [x + ux * offset, y + uy * offset + (nearVertical ? Math.sign(uy) * 4 : 0)],
    align: nearVertical ? 'center' : ux > 0 ? 'left' : 'right',
  };
}

function addCornerLabels(labels, corners, transform, names) {
  if (!names) return;
  const screen = corners.map(transform.gridToScreen);
  for (const [index, text] of names.entries()) {
    labels.push(placeCornerLabel(screen, index, text, { color: '#BBF8E7', size: 10 }));
  }
}

function drawMarker(context, [x, y], scale, stroke, { radius = 4, fill = false, cross = false, lineWidth = 1.5 } = {}) {
  context.beginPath();
  context.arc(x, y, radius / scale, 0, Math.PI * 2);
  if (fill) {
    context.fillStyle = stroke;
    context.fill();
  } else {
    context.strokeStyle = stroke;
    context.lineWidth = lineWidth / scale;
    context.stroke();
  }
  if (cross) {
    const arm = 7 / scale;
    outline(context, [[x - arm, y], [x + arm, y]], scale, { stroke, close: false });
    outline(context, [[x, y - arm], [x, y + arm]], scale, { stroke, close: false });
  }
}

function drawCornerHandles(context, { points, selectedIndex, hoveredIndex }, scale) {
  if (points[hoveredIndex]) {
    drawMarker(context, points[hoveredIndex], scale, '#FFE082', { radius: CORNER_HALO_RADIUS, lineWidth: 2 });
  }
  for (const [index, point] of points.entries()) {
    const selected = index === selectedIndex;
    drawMarker(context, point, scale, selected ? '#FFD15C' : '#75E4C2', {
      radius: selected ? 6 : 5, fill: true,
    });
    context.strokeStyle = '#0C1217';
    context.lineWidth = 1.5 / scale;
    context.stroke();
  }
}

function arcPoints({ centerGrid, radiusM, startRad = 0, sweepRad = 2 * Math.PI }, resolutionM) {
  const segments = Math.max(1, Math.min(64, Math.ceil(32 * Math.abs(sweepRad) / Math.PI)));
  const [x, y] = centerGrid;
  const rx = radiusM / resolutionM[0];
  const ry = radiusM / resolutionM[1];
  if (!Number.isFinite(rx) || !Number.isFinite(ry)) return [];
  return Array.from({ length: segments + 1 }, (_, index) => {
    const angle = startRad + sweepRad * index / segments;
    return [x + rx * Math.cos(angle), y + ry * Math.sin(angle)];
  });
}

function rightAnglePoints({ vertexGrid, directionPoints }, scale) {
  const vectors = directionPoints.map(point => point.map((value, axis) => value - vertexGrid[axis]));
  const lengths = vectors.map(vector => Math.hypot(...vector));
  if (lengths.some(length => !(length > 0))) return [];
  const [a, b] = vectors.map((vector, i) => vector.map(value => value * 8 / (scale * lengths[i])));
  return [a, a.map((value, axis) => value + b[axis]), b]
    .map(vector => vector.map((value, axis) => value + vertexGrid[axis]));
}

function drawAuxiliaries(context, auxiliaries, labels, { scale, parse, transform, bounds, showLabels }) {
  for (const item of auxiliaries) {
    const isPoint = item.kind === 'point';
    const isCircle = item.kind === 'circle';
    const points = isPoint ? [item.pointGrid] : isCircle ? arcPoints(item, parse.resolutionM) :
      item.kind === 'line' ? [item.startGrid, item.endGrid] : item.cornersGrid;
    if (!visible(points, bounds)) continue;
    if (!isPoint) outline(context, points, scale, { stroke: AUXILIARY_STROKE, dash: [5, 4], close: item.kind !== 'line' });
    const markers = isCircle ? [item.centerGrid] : points;
    for (const mark of markers) drawMarker(context, mark, scale, AUXILIARY_STROKE,
      { radius: isPoint ? 4 : 2.5, fill: !isPoint && !isCircle, cross: isPoint || isCircle });
    if (showLabels && scale >= 0.8) {
      const [x, y] = transform.gridToScreen(markers[0]);
      labels.push({ text: item.displayCode, screen: [x + 9, y - 9], align: 'left', color: AUXILIARY_STROKE });
    }
  }
}

function drawOverlays(context, overlays, labels, scale, transform, resolutionM) {
  for (const overlay of overlays) {
    const { points = [], markers, labels: overlayLabels = [], stroke = '#75E4C2',
      circles = [], arcs = [], rightAngles = [], snapPoint, cornerHandles, avoidCorners } = overlay;
    outline(context, points, scale, { ...overlay, stroke });
    if (markers) for (const point of points) drawMarker(context, point, scale, stroke, { fill: true });
    for (const circle of circles) outline(context, arcPoints(circle, resolutionM), scale, { ...overlay, stroke, close: true });
    for (const arc of arcs) {
      const radiusM = arc.radiusM ?? (28 / scale) * Math.min(...resolutionM);
      outline(context, arcPoints({ ...arc, radiusM }, resolutionM), scale, { stroke, close: false });
    }
    for (const angle of rightAngles) outline(context, rightAnglePoints(angle, scale), scale, { stroke, close: false });
    if (snapPoint) drawMarker(context, snapPoint, scale, stroke, { radius: 5, cross: true });
    if (cornerHandles) drawCornerHandles(context, cornerHandles, scale);
    const corners = avoidCorners?.map(transform.gridToScreen);
    for (const [index, { point, text, color, size }] of overlayLabels.entries()) {
      labels.push(corners?.[index] ? placeCornerLabel(corners, index, text, { color, size }) :
        { text, color, size, screen: transform.gridToScreen(point) });
    }
  }
}

/** Render a published or draft snapshot through one grid-to-CSS transform.
 * Selection and preview geometry are supplied by the caller and are not persisted. */
export function drawMap(canvas, {
  parse, grid, assetSha256, snapshot = EMPTY_SNAPSHOT, view = {}, viewport,
  dpr = globalThis.devicePixelRatio ?? 1, cache, selection = {}, overlays = [], showLabels = true, shelfLabels,
  showAuxiliaries = true,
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

  if (showAuxiliaries) drawAuxiliaries(context, snapshot.auxiliaries ?? [], labels,
    { scale, parse, transform, bounds, showLabels });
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
      const label = shelfLabels?.get(shelf.id);
      labels.push({ text: label?.rackCode ?? shelf.displayCode, screen: transform.gridToScreen(quadCenter(corners)) });
      if (selected && selectedShelves.size === 1) {
        addCornerLabels(labels, corners, transform, selection.cornerNames);
        const faceMode = label?.faceMode ?? shelf.faceMode ?? 'double';
        const edge = label?.aEdge ?? (faceMode === 'double' ? null : shelf.faceConfig?.edge ?? shelf.axis);
        if ([0, 1, 2, 3].includes(edge)) {
          const first = transform.gridToScreen(edgeMiddle(corners, edge));
          const second = transform.gridToScreen(edgeMiddle(corners, edge + 2));
          if (Math.hypot(first[0] - second[0], first[1] - second[1]) >= 16) {
            if (faceMode !== 'singleB') labels.push({ text: 'A', screen: first, color: '#BBF8E7', size: 10 });
            if (faceMode !== 'singleA') labels.push({ text: 'B', screen: second, color: '#BFD9FF', size: 10 });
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
  drawOverlays(context, overlays, labels, scale, transform, parse.resolutionM);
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
