import { gridToWorld } from '../map/index.js';
import { dot2, offset2, twiceArea } from './geometry.js';

const parallelTolerance = 1e-9;
const parameterTolerance = 16 * Number.EPSILON;
const toDegrees = radians => radians * 180 / Math.PI;
const metricDelta = (end, start, parse) => parse.resolutionM.map((resolution, axis) =>
  (end[axis] - start[axis]) * resolution);
const delta = (end, start) => [end[0] - start[0], end[1] - start[1]];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const clamp = value => Math.min(1, Math.max(0, value));
const withinSegment = value => value >= -parameterTolerance && value <= 1 + parameterTolerance;
const calibrated = (point, parse, offsetM) => {
  const [x, y] = gridToWorld(point, parse);
  return [x + (offsetM?.x ?? 0), y + (offsetM?.y ?? 0)];
};

export function measurePointDistance(p1Grid, p2Grid, parse, offsetM) {
  const [dxM, dyM] = metricDelta(p2Grid, p1Grid, parse);
  return {
    startWorldM: calibrated(p1Grid, parse, offsetM),
    endWorldM: calibrated(p2Grid, parse, offsetM),
    dxM, dyM, distanceM: Math.hypot(dxM, dyM),
  };
}

export function projectPointToLine(pointGrid, aGrid, bGrid, parse) {
  const line = metricDelta(bGrid, aGrid, parse);
  const length = Math.hypot(...line);
  if (!(length > 0) || !Number.isFinite(length)) return null;
  const direction = line.map(value => value / length);
  const relative = metricDelta(pointGrid, aGrid, parse);
  const t = dot2(relative, direction) / length;
  const gridDirection = delta(bGrid, aGrid);
  const footGrid = offset2(aGrid, gridDirection, t);
  const onSegment = withinSegment(t);
  const closestGrid = onSegment ? footGrid : offset2(aGrid, gridDirection, clamp(t));
  return {
    footGrid, onSegment, closestGrid, t,
    perpendicularM: Math.abs(cross(relative, direction)),
    segmentDistanceM: Math.hypot(...metricDelta(pointGrid, closestGrid, parse)),
  };
}

export function measurePointToLine(pointGrid, edge, parse, offsetM) {
  const projected = projectPointToLine(pointGrid, edge.startGrid, edge.endGrid, parse);
  if (!projected) return null;
  return {
    ...projected,
    pointWorldM: calibrated(pointGrid, parse, offsetM),
    footWorldM: calibrated(projected.footGrid, parse, offsetM),
    closestWorldM: calibrated(projected.closestGrid, parse, offsetM),
  };
}

function lineParameters(a, b, c, d) {
  const first = delta(b, a), second = delta(d, c), displacement = delta(c, a);
  const denominator = cross(first, second);
  if (!denominator) return null;
  return { first, t: cross(displacement, second) / denominator, u: cross(displacement, first) / denominator };
}

function segmentIntersection(a, b, c, d) {
  const parameters = lineParameters(a, b, c, d);
  if (parameters) {
    const { first, t, u } = parameters;
    return withinSegment(t) && withinSegment(u) ? offset2(a, first, clamp(t)) : null;
  }
  const first = delta(b, a);
  if (cross(first, delta(c, a)) !== 0) return null;
  const axis = Math.abs(first[0]) >= Math.abs(first[1]) ? 0 : 1;
  if (!first[axis]) return null;
  const cT = (c[axis] - a[axis]) / first[axis], dT = (d[axis] - a[axis]) / first[axis];
  const lower = Math.max(0, Math.min(cT, dT)), upper = Math.min(1, Math.max(cT, dT));
  return lower <= upper ? offset2(a, first, lower) : null;
}

function lineUnit(edge, parse) {
  const vector = metricDelta(edge.endGrid, edge.startGrid, parse);
  const length = Math.hypot(...vector);
  return length > 0 && Number.isFinite(length) ? vector.map(value => value / length) : null;
}

function nearestSegmentPair(a, b, c, d, parse) {
  const projections = [
    ...[a, b].map(point => ({ point, ...projectPointToLine(point, c, d, parse), reverse: false })),
    ...[c, d].map(point => ({ point, ...projectPointToLine(point, a, b, parse), reverse: true })),
  ];
  const nearest = projections.reduce((best, next) => next.segmentDistanceM < best.segmentDistanceM ? next : best);
  const { point, closestGrid, segmentDistanceM } = nearest;
  return { minDistanceM: segmentDistanceM, closestGrid: nearest.reverse ? [closestGrid, point] : [point, closestGrid] };
}

function parallelSpacing(a, b, c, d, parse) {
  const left = projectPointToLine(c, a, b, parse), right = projectPointToLine(d, a, b, parse);
  if (!left.perpendicularM) return {};
  const lower = Math.max(0, Math.min(left.t, right.t)), upper = Math.min(1, Math.max(left.t, right.t));
  if (lower > upper) return { perpendicularM: left.perpendicularM, perpendicularGrid: [left.footGrid, c] };
  const point = offset2(a, delta(b, a), (lower + upper) / 2);
  const projected = projectPointToLine(point, c, d, parse);
  return { perpendicularM: projected.perpendicularM, perpendicularGrid: [point, projected.footGrid] };
}

export function measureLineToLine(edgeA, edgeB, parse, offsetM) {
  const first = lineUnit(edgeA, parse), second = lineUnit(edgeB, parse);
  if (!first || !second) return null;
  const { startGrid: a, endGrid: b } = edgeA, { startGrid: c, endGrid: d } = edgeB;
  const sine = Math.abs(cross(first, second));
  const angleDeg = toDegrees(Math.atan2(sine, Math.abs(dot2(first, second))));
  const intersectionGrid = segmentIntersection(a, b, c, d);
  const nearest = intersectionGrid ? { minDistanceM: 0, closestGrid: [intersectionGrid, intersectionGrid] }
    : nearestSegmentPair(a, b, c, d, parse);
  const nearParallel = !intersectionGrid && sine > parallelTolerance && angleDeg <= 0.5;
  const referencePerpendicularM = nearParallel ? projectPointToLine(c, a, b, parse).perpendicularM : null;
  const spacing = !intersectionGrid && sine <= parallelTolerance ? parallelSpacing(a, b, c, d, parse) : {};
  return {
    ...nearest, intersectionGrid, angleDeg, nearParallel, referencePerpendicularM,
    perpendicularM: null, perpendicularGrid: null, ...spacing,
    closestWorldM: nearest.closestGrid.map(point => calibrated(point, parse, offsetM)),
  };
}

export function hasSelfIntersection(pointsGrid) {
  const count = pointsGrid.length;
  for (const [i, a] of pointsGrid.entries()) {
    const b = pointsGrid[(i + 1) % count];
    const c = pointsGrid[(i + 2) % count];
    const first = delta(b, a), next = delta(c, b);
    if (!dot2(first, first) || (!cross(first, next) && dot2(first, next) < 0)) return true;
    for (let j = i + 2; j < count; j++) {
      if (i === 0 && j === count - 1) continue;
      if (segmentIntersection(a, b, pointsGrid[j], pointsGrid[(j + 1) % count])) return true;
    }
  }
  return false;
}

export function measurePolygonArea(pointsGrid, parse) {
  if (pointsGrid.length < 3 || hasSelfIntersection(pointsGrid)) return null;
  const pointsM = pointsGrid.map(point => metricDelta(point, pointsGrid[0], parse));
  const areaM2 = Math.abs(twiceArea(pointsM)) / 2;
  if (!(areaM2 > 0) || !Number.isFinite(areaM2)) return null;
  const edgeLengthsM = pointsM.map((point, i) => Math.hypot(...delta(pointsM[(i + 1) % pointsM.length], point)));
  return { areaM2, perimeterM: edgeLengthsM.reduce((sum, length) => sum + length, 0), edgeLengthsM };
}

export function measureCircleArea(centerGrid, radiusM) {
  const areaM2 = Math.PI * radiusM ** 2;
  if (!(radiusM > 0) || !Number.isFinite(areaM2)) return null;
  return { centerGrid: centerGrid.slice(), radiusM, areaM2, perimeterM: 2 * Math.PI * radiusM };
}

export function measureLinesAngle(edgeA, edgeB, parse) {
  const first = lineUnit(edgeA, parse), second = lineUnit(edgeB, parse);
  if (!first || !second) return null;
  const cosine = dot2(first, second), sine = cross(first, second);
  if (Math.abs(sine) <= parallelTolerance) {
    return { angleDeg: 0, supplementDeg: 180, intersectionGrid: null, arc: null };
  }
  const sweepRad = Math.atan2(cosine < 0 ? -sine : sine, Math.abs(cosine));
  const angleDeg = toDegrees(Math.abs(sweepRad));
  const { startGrid: a, endGrid: b } = edgeA, { startGrid: c, endGrid: d } = edgeB;
  const parameters = lineParameters(a, b, c, d);
  const intersectionGrid = parameters ? offset2(a, parameters.first, parameters.t) : null;
  const arc = intersectionGrid ? { centerGrid: intersectionGrid, startRad: Math.atan2(first[1], first[0]), sweepRad } : null;
  return { angleDeg, supplementDeg: 180 - angleDeg, intersectionGrid, arc };
}
