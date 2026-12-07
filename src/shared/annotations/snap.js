import { projectPointToLine } from './analysis.js';
import { dot2, mid2, offset2, quadError, twiceArea } from './geometry.js';

const pixelMetric = { resolutionM: [1, 1] };
const delta = (end, start) => [end[0] - start[0], end[1] - start[1]];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const distance = (a, b) => Math.hypot(...delta(a, b));

function addSnapShape(candidates, owner, points, closed, includeMidpoints = false) {
  const pointLabel = owner.label + (closed ? ' 角点' : points.length > 1 ? ' 端点' : '');
  for (const [index, gridXY] of points.entries()) {
    candidates.points.push({ ...owner, gridXY, label: pointLabel });
    if (!closed && index === points.length - 1) continue;
    const endGrid = points[(index + 1) % points.length];
    if (!distance(gridXY, endGrid)) continue;
    candidates.edges.push({ ...owner, label: owner.label + ' 边', startGrid: gridXY, endGrid });
    if (includeMidpoints) {
      candidates.points.push({ ...owner, label: owner.label + ' 边中点', gridXY: mid2(gridXY, endGrid) });
    }
  }
}

function addAuxiliaryShape(candidates, item) {
  const owner = { sourceKind: 'auxiliary', sourceId: item.id, label: item.displayCode };
  switch (item.kind) {
    case 'point':
      addSnapShape(candidates, owner, [item.pointGrid], false);
      break;
    case 'line':
      addSnapShape(candidates, owner, [item.startGrid, item.endGrid], false);
      break;
    case 'rect':
      addSnapShape(candidates, owner, item.cornersGrid, true);
      break;
    case 'circle':
      candidates.points.push({ ...owner, gridXY: item.centerGrid, label: item.displayCode + ' 圆心' });
      candidates.circles.push({ ...owner, centerGrid: item.centerGrid, radiusM: item.radiusM, label: item.displayCode + ' 圆周' });
      break;
  }
}

export function collectSnapCandidates(snapshot, _parse, { showAuxiliaries = true } = {}) {
  const candidates = { points: [], edges: [], circles: [] };
  for (const shelf of snapshot.shelves) {
    if (shelf.lifecycle !== 'active') continue;
    addSnapShape(candidates, {
      sourceKind: 'shelf', sourceId: shelf.id, label: shelf.displayCode,
    }, shelf.cornersGrid, true, true);
  }
  for (const region of snapshot.regions) {
    addSnapShape(candidates, {
      sourceKind: 'region', sourceId: region.id, label: region.displayCode,
    }, region.boundaryGrid, true);
  }
  if (showAuxiliaries) {
    for (const item of snapshot.auxiliaries ?? []) addAuxiliaryShape(candidates, item);
  }
  return candidates;
}

function closestPointerCandidate(screenPt, candidates, { gridToScreen }, threshold) {
  let nearest = null, limit = threshold;
  for (const candidate of candidates) {
    const pixels = distance(gridToScreen(candidate.gridXY), screenPt);
    if (pixels > limit || !Number.isFinite(pixels) || (nearest && pixels === limit)) continue;
    nearest = candidate;
    limit = pixels;
  }
  return nearest;
}

function edgeProjection(screenPt, edge, { gridToScreen }) {
  const projected = projectPointToLine(screenPt, gridToScreen(edge.startGrid), gridToScreen(edge.endGrid), pixelMetric);
  if (!projected) return null;
  const t = Math.max(0, Math.min(1, projected.t));
  return {
    gridXY: offset2(edge.startGrid, delta(edge.endGrid, edge.startGrid), t),
    kind: 'edge', edge, label: edge.label, rightAngle: null,
  };
}

export function snapMapEdge(screenPt, candidates, transform, { threshold = 9, altKey = false } = {}) {
  if (altKey) return null;
  const points = candidates.edges.map(edge => edgeProjection(screenPt, edge, transform)).filter(Boolean);
  return closestPointerCandidate(screenPt, points, transform, threshold)?.edge ?? null;
}

function perpendicularCandidate(point, edge, parse) {
  const foot = projectPointToLine(point, edge.startGrid, edge.endGrid, parse);
  if (!foot || !foot.perpendicularM) return null;
  const { footGrid } = foot;
  const direction = foot.t >= 0.5 ? edge.startGrid : edge.endGrid;
  return {
    gridXY: footGrid, kind: 'perpendicular', label: '垂足 ∟', edge,
    rightAngle: { vertexGrid: footGrid, directionPoints: [point, direction] },
  };
}

function closestEllipseQuadrant(x, y, ratio) {
  const square = ratio ** 2;
  if (!y) {
    const atX = x < 1 - square ? x / (1 - square) : 1;
    return [atX, ratio * Math.sqrt(1 - atX ** 2)];
  }
  if (!x) return [0, ratio];
  // The multiplier is measured from the smaller squared radius so very shallow
  // ellipses and points near the major axis still have a positive bracket.
  let lower = 0, upper = square + Math.hypot(x, ratio * y);
  const minimum = Math.max(ratio * y, x + square - 1);
  lower = Math.max(lower, minimum);
  for (let i = 0; i < 48; i++) {
    const value = (lower + upper) / 2;
    if (Math.hypot(x / (1 - square + value), ratio * y / value) > 1) lower = value;
    else upper = value;
  }
  return [x / (1 - square + upper), square * y / upper];
}

function circleProjection(pointGrid, circle, parse) {
  const { centerGrid, radiusM, label } = circle;
  const radii = parse.resolutionM.map(resolution => radiusM / resolution);
  if (radii.some(radius => !(radius > 0) || !Number.isFinite(radius))) return null;
  const major = radii[0] >= radii[1] ? 0 : 1, minor = 1 - major;
  const [x, y] = [major, minor].map(axis => (pointGrid[axis] - centerGrid[axis]) / radii[major]);
  const [u, v] = closestEllipseQuadrant(Math.abs(x), Math.abs(y), radii[minor] / radii[major]);
  const gridXY = centerGrid.slice();
  gridXY[major] += Math.sign(x || 1) * u * radii[major];
  gridXY[minor] += Math.sign(y || 1) * v * radii[major];
  return { gridXY, kind: 'edge', label, edge: null, rightAngle: null };
}

export function snapMapPoint(screenPt, candidates, transform, parse, {
  threshold = 9, referenceGridPoint, altKey = false,
} = {}) {
  const raw = { gridXY: transform.screenToGrid(screenPt), kind: 'free', label: '', edge: null, rightAngle: null };
  if (altKey) return raw;
  const nearest = points => closestPointerCandidate(screenPt, points, transform, threshold);
  const point = nearest(candidates.points);
  if (point) return { ...point, kind: 'point', edge: null, rightAngle: null };
  if (referenceGridPoint) {
    const feet = candidates.edges.map(edge => perpendicularCandidate(referenceGridPoint, edge, parse)).filter(Boolean);
    const foot = nearest(feet);
    if (foot) return foot;
  }
  const edges = candidates.edges.map(edge => edgeProjection(screenPt, edge, transform)).filter(Boolean);
  const circles = candidates.circles.map(circle => circleProjection(raw.gridXY, circle, parse)).filter(Boolean);
  return nearest([...edges, ...circles]) ?? raw;
}

const rightAngle = (vertexGrid, ...directionPoints) => ({ vertexGrid, directionPoints });
const orthogonalLabel = '书架直角吸附 ∟';
const oppositeParallelLabel = '书架对边平行吸附';

function shelfCornerFrame(index, points, parse) {
  const before = points[(index + 3) % 4], after = points[(index + 1) % 4], opposite = points[(index + 2) % 4];
  const [resX, resY] = parse.resolutionM;
  const metric = point => [point[0] * resX, point[1] * resY];
  const grid = point => [point[0] / resX, point[1] / resY];
  const turn = Math.sign(twiceArea([after, opposite, before]));
  const rays = [before, after].map((start, side) => {
    const [x, y] = metric(delta(start, opposite));
    const sign = side ? -turn : turn;
    return { start, direction: grid([-sign * y, sign * x]) };
  });
  return { before, after, opposite, rays, metric, grid, turn };
}

function rayCandidate(ray, t, opposite, matches = []) {
  if (!(t > 0)) return null;
  const gridXY = offset2(ray.start, ray.direction, t);
  // Preserve the peer's exact coordinate after multiplying the ray parameter.
  for (const { axis, point } of matches) gridXY[axis] = point[axis];
  const candidate = cornerCandidate(gridXY, [rightAngle(ray.start, opposite, gridXY)], matches);
  if (!matches.length) candidate.guides.push({ points: [opposite, ray.start, gridXY] });
  return candidate;
}

function cornerCandidate(gridXY, rightAngles = [], matches = []) {
  const guides = matches.map(({ point }) => ({ points: [point, gridXY] }));
  const labels = matches.map(({ axis }) => (axis === 0 ? 'X' : 'Y') + ' 等值吸附');
  if (rightAngles.length) labels.unshift(orthogonalLabel);
  return { gridXY, rightAngles, guides, labels };
}

function rectangleCorner(frame) {
  const [first, second] = frame.rays;
  const divisor = cross(first.direction, second.direction);
  if (!divisor) return null;
  const between = delta(second.start, first.start);
  const t = cross(between, second.direction) / divisor;
  const u = cross(between, first.direction) / divisor;
  if (t <= 0 || u <= 0) return null;
  const point = offset2(first.start, first.direction, t);
  return cornerCandidate(point, [
    rightAngle(first.start, frame.opposite, point), rightAngle(second.start, frame.opposite, point),
  ]);
}

function thalesCorner(raw, frame) {
  const center = mid2(frame.before, frame.after);
  const radius = Math.hypot(...frame.metric(delta(frame.before, center)));
  const radial = frame.metric(delta(raw, center));
  const length = Math.hypot(...radial);
  if (!radius || !length) return null;
  const point = offset2(center, frame.grid(radial), radius / length);
  const candidate = cornerCandidate(point, [rightAngle(point, frame.before, frame.after)]);
  candidate.guides.push({ points: [frame.before, point, frame.after] });
  return candidate;
}

function oppositeParallelRays(frame) {
  const { before, after, opposite } = frame;
  return [[before, after], [after, before]].map(([start, end]) => ({
    start, end, direction: delta(end, opposite),
  }));
}

function oppositeParallelCorner(point, frame, rays, angle = []) {
  const candidate = cornerCandidate(point, angle);
  candidate.labels.push(oppositeParallelLabel);
  for (const { start, end } of rays) {
    candidate.guides.push({ points: [frame.opposite, end] }, { points: [start, point] });
  }
  return candidate;
}

function projectToRay(point, ray, parse) {
  const projection = projectPointToLine(point, ray.start, offset2(ray.start, ray.direction, 1), parse);
  return projection?.t > 0 ? projection.footGrid : null;
}

function oppositeParallelCandidates(raw, frame, rays, parse) {
  return rays.map(ray => {
    const point = projectToRay(raw, ray, parse);
    return point && oppositeParallelCorner(point, frame, [ray]);
  });
}

function shelfRightAngleCandidates(frame, rays, parse) {
  return rays.map(ray => {
    const point = projectToRay(ray.end, ray, parse);
    return point && oppositeParallelCorner(point, frame, [ray], [rightAngle(point, ray.start, ray.end)]);
  });
}

function shelfAxisMatches(raw, { snapshot, shelfId, regionId, showAuxiliaries, transform }, threshold) {
  const rawScreen = transform.gridToScreen(raw);
  const matches = [new Map(), new Map()];
  function add(point) {
    for (const [axis, candidates] of matches.entries()) {
      const aligned = raw.slice();
      aligned[axis] = point[axis];
      if (distance(transform.gridToScreen(aligned), rawScreen) <= threshold && !candidates.has(point[axis])) {
        candidates.set(point[axis], { axis, point, aligned });
      }
    }
  }
  for (const shelf of snapshot.shelves) {
    if (shelf.lifecycle === 'active' && shelf.id !== shelfId && (regionId == null || shelf.regionId === regionId)) {
      shelf.cornersGrid.forEach(add);
    }
  }
  if (showAuxiliaries) {
    for (const item of snapshot.auxiliaries ?? []) {
      if (item.kind === 'point') add(item.pointGrid);
    }
  }
  return matches.map(candidates => [...candidates.values()]);
}

function nearestCorner(raw, candidates, points, dragIndex, frame, options) {
  const { transform, parse, threshold } = options;
  const screen = transform.gridToScreen(raw);
  let best = null, limit = threshold;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const correction = distance(transform.gridToScreen(candidate.gridXY), screen);
    if (correction > limit || (best && correction === limit)) continue;
    const next = points.slice();
    next[dragIndex] = candidate.gridXY;
    if (quadError(next, frame.turn, parse)) continue;
    best = candidate;
    limit = correction;
  }
  return best;
}

function rayCandidates(raw, frame, matches) {
  const projected = [], combined = [];
  for (const ray of frame.rays) {
    const direction = frame.metric(ray.direction), fromStart = frame.metric(delta(raw, ray.start));
    const t = dot2(direction, fromStart) / dot2(direction, direction);
    projected.push(rayCandidate(ray, t, frame.opposite));
    for (const match of matches.flat()) {
      const axisDirection = ray.direction[match.axis];
      const difference = match.point[match.axis] - ray.start[match.axis];
      if (!axisDirection && difference) continue;
      const along = axisDirection ? difference / axisDirection : t;
      combined.push(rayCandidate(ray, along, frame.opposite, [match]));
    }
  }
  return { projected, combined };
}

function closestAxisMatch(raw, matches) {
  return matches.reduce((best, match) => !best ||
    Math.abs(match.point[match.axis] - raw[match.axis]) < Math.abs(best.point[best.axis] - raw[best.axis])
    ? match : best, null);
}

const metricVector = (vector, parse) => vector.map((value, axis) => value * parse.resolutionM[axis]);
const gridVector = (vector, parse) => vector.map((value, axis) => value / parse.resolutionM[axis]);
const edgeGuide = edge => ({ points: [edge.startGrid, edge.endGrid] });
const nearbyDistanceM = 25;

function nearbyEdges(points, { snapshot, shelfId, shelfIds = [], showAuxiliaries = true, parse }) {
  const ignored = new Set(shelfIds);
  ignored.add(shelfId);
  if (!snapshot) return [];
  const candidates = collectSnapCandidates({ ...snapshot, regions: snapshot.regions ?? [] }, parse, { showAuxiliaries });
  return candidates.edges.filter(edge => !(edge.sourceKind === 'shelf' && ignored.has(edge.sourceId)) &&
    points.some(point => (projectPointToLine(point, edge.startGrid, edge.endGrid, parse)?.segmentDistanceM ??
      Infinity) <= nearbyDistanceM));
}

function edgeAlignedCorner(raw, anchor, edge, parse, perpendicular) {
  let direction = delta(edge.endGrid, edge.startGrid);
  const reference = direction;
  if (perpendicular) {
    const [x, y] = metricVector(direction, parse);
    direction = gridVector([-y, x], parse);
  }
  const projected = projectPointToLine(raw, anchor, offset2(anchor, direction, 1), parse);
  if (!projected || !distance(projected.footGrid, anchor)) return null;
  const gridXY = projected.footGrid;
  return {
    gridXY, guides: [edgeGuide(edge), { points: [anchor, gridXY] }],
    labels: [perpendicular ? '边线垂直吸附 ∟' : '书架边平行吸附'],
    rightAngles: perpendicular ? [rightAngle(anchor, gridXY, offset2(anchor, reference, 1))] : [],
  };
}

function edgeCornerCandidates(raw, frame, edges, parse, parallel, perpendicularEdge) {
  return edges.flatMap(edge => {
    const candidates = [];
    if (parallel) {
      const foot = projectPointToLine(raw, edge.startGrid, edge.endGrid, parse);
      if (foot) {
        candidates.push({
          gridXY: foot.footGrid, labels: ['边线共线吸附'], rightAngles: [],
          guides: [edgeGuide(edge), { points: [foot.closestGrid, foot.footGrid] }],
        });
      }
    }
    for (const anchor of [frame.before, frame.after]) {
      if (parallel) candidates.push(edgeAlignedCorner(raw, anchor, edge, parse, false));
      if (perpendicularEdge) candidates.push(edgeAlignedCorner(raw, anchor, edge, parse, true));
    }
    return candidates;
  });
}

export function snapShelfCorner(dragIndex, points, {
  gridXY = points[dragIndex], parse, transform, snapshot, shelfId, regionId, showAuxiliaries = true,
  orthogonal = true, equalAxes = true, parallel = true, perpendicularEdge = true,
  shelfRightAngle = orthogonal, oppositeParallel = parallel, threshold = 9, altKey = false,
}) {
  const raw = cornerCandidate(gridXY);
  if (altKey || !gridXY?.every(Number.isFinite) || !points.every(point => point.every(Number.isFinite))) return raw;
  const frame = shelfCornerFrame(dragIndex, points, parse);
  const available = equalAxes && snapshot
    ? shelfAxisMatches(gridXY, { snapshot, shelfId, regionId, showAuxiliaries, transform }, threshold) : [[], []];
  const choose = candidates => nearestCorner(gridXY, candidates, points, dragIndex, frame, { transform, parse, threshold });
  const [x, y] = available.map(matches => closestAxisMatch(gridXY, matches));
  const axes = available.flat().map(match => cornerCandidate(match.aligned, [], [match]));
  const dualAxis = x && y ? cornerCandidate([x.point[0], y.point[1]], [], [x, y]) : null;
  const { projected, combined } = shelfRightAngle ? rayCandidates(gridXY, frame, available)
    : { projected: [], combined: [] };
  const oppositeRays = oppositeParallel ? oppositeParallelRays(frame) : [];
  const parallelogram = oppositeParallel
    ? oppositeParallelCorner(offset2(frame.before, oppositeRays[0].direction, 1), frame, oppositeRays) : null;
  const rightCorner = shelfRightAngle ? rectangleCorner(frame) : null;
  // A rectangle can satisfy both constructions at the same point.
  if (rightCorner && parallelogram && distance(rightCorner.gridXY, parallelogram.gridXY) <= 1e-8) {
    rightCorner.guides.push(...parallelogram.guides);
    rightCorner.labels.push(...parallelogram.labels);
  }
  const compound = shelfRightAngle ? shelfRightAngleCandidates(frame, oppositeRays, parse) : [];
  const primary = choose([rightCorner, dualAxis, ...combined]);
  if (primary) return primary;
  // Reserve a small target around each joint lock so a nearby single ray
  // does not mask the exact parallel/orthogonal vertex.
  const joint = nearestCorner(gridXY, [parallelogram, ...compound], points, dragIndex, frame, {
    transform, parse, threshold: Math.min(2, threshold),
  });
  if (joint) return joint;
  const previous = choose([...projected, shelfRightAngle ? thalesCorner(gridXY, frame) : null, ...axes]);
  const edges = !previous && (parallel || perpendicularEdge)
    ? nearbyEdges([gridXY], { snapshot, shelfId, showAuxiliaries, parse }) : [];
  const existing = previous ?? choose(edgeCornerCandidates(gridXY, frame, edges, parse, parallel, perpendicularEdge));
  return choose([existing, ...oppositeParallelCandidates(gridXY, frame, oppositeRays, parse)]) ?? raw;
}

function translationMatches(moved, candidates, context) {
  const { parse, transform, threshold } = context;
  return [0, 1].map(axis => {
    let nearest = null, limit = threshold;
    for (const point of moved) {
      for (const peer of candidates) {
        if (Math.hypot(...metricVector(delta(peer.gridXY, point), parse)) > nearbyDistanceM) continue;
        const aligned = point.slice();
        aligned[axis] = peer.gridXY[axis];
        const pixels = distance(transform.gridToScreen(aligned), transform.gridToScreen(point));
        if (pixels > limit || (nearest && pixels === limit)) continue;
        nearest = { axis, point, peer: peer.gridXY, correction: aligned[axis] - point[axis] };
        limit = pixels;
      }
    }
    return nearest;
  });
}

function translationEdges(corners, edges, context) {
  const { parse, transform, threshold } = context;
  let best = null, limit = threshold;
  for (const quad of corners) for (const [index, start] of quad.entries()) {
    const end = quad[(index + 1) % quad.length];
    const span = metricVector(delta(end, start), parse);
    for (const edge of edges) {
      const reference = metricVector(delta(edge.endGrid, edge.startGrid), parse);
      const tolerance = Math.hypot(...span) * Math.hypot(...reference) * 1e-4;
      const perpendicular = Math.abs(dot2(span, reference)) <= tolerance;
      if (!perpendicular && Math.abs(cross(span, reference)) > tolerance) continue;
      const foot = projectPointToLine(start, edge.startGrid, edge.endGrid, parse);
      if (!foot || foot.segmentDistanceM > nearbyDistanceM) continue;
      const correction = delta(foot.footGrid, start);
      const pixels = distance(transform.gridToScreen(foot.footGrid), transform.gridToScreen(start));
      if (pixels > limit || (best && pixels === limit)) continue;
      best = {
        correction, guides: [edgeGuide(edge), { points: [foot.closestGrid, foot.footGrid] }],
        labels: [perpendicular ? '边线垂直吸附 ∟' : '边线共线吸附'],
        rightAngles: perpendicular ? [rightAngle(foot.footGrid,
          offset2(foot.footGrid, delta(end, start), 1),
          offset2(foot.footGrid, delta(edge.endGrid, edge.startGrid), 1))] : [],
      };
      limit = pixels;
    }
  }
  return best;
}

export function snapShelfTranslation(movingCornersList, deltaGrid, context) {
  const { parse, transform, snapshot, shelfIds = [], showAuxiliaries = true, altKey = false, threshold = 9 } = context;
  const raw = { deltaGrid, guides: [], labels: [], rightAngles: [] };
  if (!snapshot || altKey) return raw;
  const moved = movingCornersList.map(corners => corners.map(point => offset2(point, deltaGrid, 1)));
  const points = moved.flat();
  const excluded = new Set(shelfIds);
  const source = { ...snapshot, regions: snapshot.regions ?? [] };
  const available = collectSnapCandidates(source, parse, { showAuxiliaries }).points
    .filter(point => point.sourceKind !== 'shelf' || !excluded.has(point.sourceId));
  const matches = translationMatches(points, available, { parse, transform, threshold }).filter(Boolean);
  const shift = [0, 0];
  for (const match of matches) shift[match.axis] = match.correction;
  const edges = nearbyEdges(points, context);
  const alignment = translationEdges(moved, edges, { parse, transform, threshold });
  const pixels = correction => distance(transform.gridToScreen(correction), transform.gridToScreen([0, 0]));
  if (alignment && (!matches.length || pixels(alignment.correction) < pixels(shift))) {
    return { ...alignment, deltaGrid: offset2(deltaGrid, alignment.correction, 1) };
  }
  return matches.length ? {
    deltaGrid: offset2(deltaGrid, shift, 1),
    guides: matches.map(({ point, peer }) => ({ points: [peer, offset2(point, shift, 1)] })),
    labels: matches.map(({ axis }) => (axis === 0 ? 'X' : 'Y') + ' 等值吸附'),
    rightAngles: [],
  } : raw;
}

function rotatedGridPoint(point, pivot, angle, parse) {
  const [x, y] = metricVector(delta(point, pivot), parse);
  const c = Math.cos(angle), s = Math.sin(angle);
  return offset2(pivot, gridVector([c * x - s * y, s * x + c * y], parse), 1);
}

const headingDegrees = ([x, y]) => Math.atan2(y, x) * 180 / Math.PI;
const orthogonalAdjustment = degrees => Math.round(degrees / 90) * 90 - degrees;

function rotationTargets(corners, near, rawAngleDeg, parse) {
  const targets = [];
  for (const quad of corners) for (const [index, start] of quad.entries()) {
    const relative = delta(quad[(index + 1) % quad.length], start);
    const movingHeading = headingDegrees(metricVector(relative, parse)) + rawAngleDeg % 360;
    for (const edge of near) {
      const reference = headingDegrees(metricVector(delta(edge.endGrid, edge.startGrid), parse));
      const difference = movingHeading - reference;
      const adjustment = orthogonalAdjustment(difference);
      const perpendicular = Math.abs(Math.round(difference / 90) % 2) === 1;
      targets.push({ adjustment, edge, start, relative, perpendicular });
    }
  }
  return targets;
}

export function snapShelfRotation(baseCornersList, pivotGrid, rawAngleDeg, context) {
  const { parse, altKey = false, angleThreshold = 3 } = context;
  const raw = { angleDeg: rawAngleDeg, guides: [], labels: [], rightAngles: [] };
  if (altKey || !Number.isFinite(rawAngleDeg)) return raw;
  const radians = rawAngleDeg % 360 * Math.PI / 180;
  const moved = baseCornersList.flat().map(point => rotatedGridPoint(point, pivotGrid, radians, parse));
  const edges = nearbyEdges(moved, context);
  const right = { adjustment: orthogonalAdjustment(rawAngleDeg % 360) };
  const targets = rotationTargets(baseCornersList, edges, rawAngleDeg, parse);
  const best = targets.reduce((result, target) =>
    Math.abs(target.adjustment) < Math.abs(result.adjustment) ? target : result, right);
  if (Math.abs(best.adjustment) > angleThreshold) return raw;
  const angleDeg = rawAngleDeg + best.adjustment;
  const label = best.edge
    ? best.perpendicular ? '边线垂直吸附 ∟' : '边线平行吸附' : '正交角度吸附';
  const guides = best.edge ? [edgeGuide(best.edge)] : [];
  const rightAngles = [];
  if (best.perpendicular) {
    const angle = angleDeg % 360 * Math.PI / 180;
    const anchor = rotatedGridPoint(best.start, pivotGrid, angle, parse);
    const end = rotatedGridPoint(offset2(best.start, best.relative, 1), pivotGrid, angle, parse);
    rightAngles.push(rightAngle(anchor, end, offset2(anchor, delta(best.edge.endGrid, best.edge.startGrid), 1)));
  }
  return { angleDeg, guides, labels: [label], rightAngles };
}
