import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { createViewTransform, gridToWorld } from '../../shared/map/index.js';
import { hitQuad, inMap, mid2 } from '../../shared/annotations/geometry.js';

export const DEFAULT_MAP_VIEW = Object.freeze({
  colorScheme: 'engineering', flipX: false, flipY: true, rotation: 0, scale: 1,
});

export function orientedMapSize({ width, height }, rotation = 0) {
  return rotation % 180 === 0 ? { width, height } : { width: height, height: width };
}

export function fitMapView(parse, viewport, view = {}, padding = 20) {
  const { width, height } = orientedMapSize(parse, view.rotation);
  const gap = Math.min(padding, viewport.width / 4, viewport.height / 4);
  const scale = Math.min((viewport.width - 2 * gap) / width, (viewport.height - 2 * gap) / height);
  return { ...DEFAULT_MAP_VIEW, ...view, scale, panX: viewport.width / 2, panY: viewport.height / 2 };
}

function pinGridPoint(parse, view, gridPoint, target) {
  const position = createViewTransform(parse, { ...view, panX: 0, panY: 0 }).gridToScreen(gridPoint);
  return { ...view, panX: target[0] - position[0], panY: target[1] - position[1] };
}

/** Apply the new scale without moving the grid point currently beneath the pointer. */
export function zoomMapAt(parse, view, point, newScale) {
  const gridPoint = createViewTransform(parse, view).screenToGrid(point);
  return pinGridPoint(parse, { ...view, scale: newScale }, gridPoint, point);
}

export function centerMapOn(parse, view, point, viewport) {
  return pinGridPoint(parse, view, point, [viewport.width / 2, viewport.height / 2]);
}

export function resizeMapView(parse, view, previousViewport, nextViewport) {
  const previousCenter = [previousViewport.width / 2, previousViewport.height / 2];
  const gridCenter = createViewTransform(parse, view).screenToGrid(previousCenter);
  return centerMapOn(parse, view, gridCenter, nextViewport);
}

export function mapPointer(point, { parse, view }) {
  const gridXY = createViewTransform(parse, view).screenToGrid(point);
  return { gridXY, worldXY: gridToWorld(gridXY, parse), inside: inMap(gridXY, parse) };
}

/** Snapshot array order is the drawing order. Selection highlighting has no effect on hit priority. */
export function hitTestMap(point, { parse, snapshot, view }) {
  const gridXY = createViewTransform(parse, view).screenToGrid(point);
  if (inMap(gridXY, parse)) {
    for (let index = snapshot.shelves.length - 1; index >= 0; index--) {
      const shelf = snapshot.shelves[index];
      if (shelf.lifecycle === 'active' && hitQuad(gridXY, shelf.cornersGrid)) {
        return { kind: 'shelf', id: shelf.id, gridXY };
      }
    }
    for (let index = snapshot.regions.length - 1; index >= 0; index--) {
      const region = snapshot.regions[index];
      if (hitQuad(gridXY, region.boundaryGrid)) return { kind: 'region', id: region.id, gridXY };
    }
  }
  return { kind: 'empty', id: null, gridXY };
}

function distanceToSegment([x, y], [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared)) : 0;
  return Math.hypot(x - ax - dx * t, y - ay - dy * t);
}

function hitsAuxiliary(item, { point, gridXY, gridToScreen, resolutionM, tolerance }) {
  switch (item.kind) {
    case 'point': {
      const [x, y] = gridToScreen(item.pointGrid);
      return Math.hypot(x - point[0], y - point[1]) <= tolerance;
    }
    case 'line':
      return distanceToSegment(point, gridToScreen(item.startGrid), gridToScreen(item.endGrid)) <= tolerance;
    case 'rect':
      return hitQuad(gridXY, item.cornersGrid);
    case 'circle':
      return Math.hypot(...gridXY.map((value, axis) => (value - item.centerGrid[axis]) * resolutionM[axis])) <= item.radiusM;
    default:
      return false;
  }
}

export function hitTestAuxiliary(point, { parse, snapshot, view, showAuxiliaries = true, kinds, tolerance = 8 }) {
  if (!showAuxiliaries || !snapshot.auxiliaries?.length) return null;
  const { gridToScreen, screenToGrid } = createViewTransform(parse, view);
  const geometry = { point, gridXY: screenToGrid(point), gridToScreen, resolutionM: parse.resolutionM, tolerance };
  return snapshot.auxiliaries.findLast(item => (!kinds || kinds.includes(item.kind)) && hitsAuxiliary(item, geometry)) ?? null;
}

export function hitTestCorner(point, { parse, view, corners, tolerance = 8 }) {
  const transform = createViewTransform(parse, view);
  let result = null;
  for (const [index, gridXY] of corners.entries()) {
    const [x, y] = transform.gridToScreen(gridXY);
    const distance = Math.hypot(point[0] - x, point[1] - y);
    if (distance <= tolerance && (!result || distance < result.distance)) result = { index, gridXY, distance };
  }
  return result;
}

export function mapScaleBar(parse, view, targetPixels = 92) {
  const { inverse: [gridX, gridY] } = createViewTransform(parse, view);
  const [resX, resY] = parse.resolutionM;
  const metresPerPixel = Math.hypot(gridX * resX, gridY * resY);
  const target = targetPixels * metresPerPixel;
  if (!Number.isFinite(target) || target <= 0) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '当前比例尺无法计算。');
  }
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const factor = [5, 2, 1].find(candidate => magnitude * candidate <= target);
  const metres = (factor ?? 1) * magnitude;
  return {
    pixels: metres / metresPerPixel,
    metres,
    label: metres < 1 ? `${Number((metres * 100).toPrecision(3))} cm` : `${Number(metres.toPrecision(3))} m`,
  };
}

export function highestScreenPoint(points, transform) {
  return points.map(transform.gridToScreen).reduce((best, point) => point[1] < best[1] ? point : best);
}

export function edgeMiddle(corners, edge) {
  return mid2(corners[edge % 4], corners[(edge + 1) % 4]);
}
