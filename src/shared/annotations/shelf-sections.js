import {
  dot2, metres, mid2, minimumShelfTurn, offset2, polygonsOverlap, positiveInteger,
  projectionOverlap, projectionRange, quadCenter, quadError, shelfFrame, shelfGeometry,
  toGrid, twiceArea,
} from './geometry.js';
import { mergedCorners } from './layout.js';
import { computeRegionalNumbering, estimateShelfColumns, orderedFaceStart } from './regions.js';
import { snapshotGeometry } from './snapshot.js';

const cornersOf = shelf => shelf.cornersGrid ?? shelf.corners;
const difference = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mapMetric = value => value.resolutionM
  ? { ...value, resX: value.resolutionM[0], resY: value.resolutionM[1] } : value;

function sectionFrame(shelf, label, map) {
  const corners = cornersOf(shelf);
  const { axis, length, depth } = shelfGeometry(corners, map.resX, map.resY, shelf.axis);
  const aColumns = label?.aColumns ?? shelf.faceConfig?.a ?? estimateShelfColumns(length);
  const bColumns = label?.bColumns ?? shelf.faceConfig?.b ?? estimateShelfColumns(length);
  const startColumn = label?.startColumn ?? shelf.faceConfig?.startColumn ?? 1;
  const edge = label?.aEdge ?? shelf.faceConfig?.edge ?? axis;
  const start = (label?.aEdge != null ? label.startCornerIndex : shelf.faceConfig?.start)
    ?? orderedFaceStart(corners, edge, null, map);
  const end = start === edge ? (edge + 1) % 4 : edge;
  const indices = [start, end, (start + 2) % 4, (end + 2) % 4];
  const [a, b, c, d] = indices.map(index => corners[index]);
  const ends = [mid2(a, d), mid2(b, c)].map(point => metres(point, map));
  const delta = difference(ends[1], ends[0]);
  const direction = delta.map(value => value / Math.hypot(...delta));
  return {
    aColumns, bColumns, asymmetricColumns: aColumns !== bColumns,
    columns: aColumns, startColumn, endColumn: startColumn + (aColumns - 1),
    lengthM: length, depthM: depth, direction, axis, edge, indices, ends,
    rackNumber: label?.rack ?? shelf.rackNumber ?? null,
    corners, from: [a, d], to: [b, c],
  };
}

function sectionCorners(frame, from, to) {
  const points = [];
  for (const [side, start] of frame.from.entries()) {
    const span = difference(frame.to[side], start);
    points[frame.indices[side === 0 ? 0 : 3]] = offset2(start, span, from);
    points[frame.indices[side === 0 ? 1 : 2]] = offset2(start, span, to);
  }
  return points;
}

export function describeShelfSections(shelf, label, map) {
  const frame = sectionFrame(shelf, label, mapMetric(map));
  const { columns, startColumn } = frame;
  const sectionAt = index => ({
    column: startColumn + index, from: index / columns, to: (index + 1) / columns,
    cornersGrid: sectionCorners(frame, index / columns, (index + 1) / columns),
  });
  // Render ordinary racks directly. Long numbering ranges can be paged with sectionAt.
  const sections = frame.asymmetricColumns ? [] : Array.from(
    { length: Math.min(columns, 200) }, (_, index) => sectionAt(index),
  );
  return { ...frame, sections, sectionAt };
}

function sectionError(frame) {
  if (frame.asymmetricColumns) return '请先统一 A 面与 B 面的列数再操作书架节。';
  if (!positiveInteger(frame.endColumn)) return '书架列号超出安全整数范围。';
  return '';
}

function sectionChange(frame, map, cornersGrid, startColumn, columns) {
  const error = quadError(cornersGrid, Math.sign(twiceArea(frame.corners)), map);
  if (error) return { error };
  const { axis } = shelfGeometry(cornersGrid, map.resX, map.resY, frame.axis);
  if (axis !== frame.axis) return { error: '调整后沿列方向的长度短于书架进深。' };
  if (!positiveInteger(startColumn + (columns - 1))) return { error: '书架列号超出安全整数范围。' };
  return {
    cornersGrid, rackNumber: frame.rackNumber,
    faceConfig: { edge: frame.edge, a: columns, b: columns, startColumn, columnAligned: true },
  };
}

export function planRemoveSection({ shelf, label, targetColumn, keepNumbers = true, map }) {
  map = mapMetric(map);
  const frame = sectionFrame(shelf, label, map);
  const error = sectionError(frame);
  if (error) return { error };
  const { columns, startColumn } = frame;
  const index = targetColumn - startColumn;
  if (columns < 2) return { error: '书架至少保留一节。' };
  if (!positiveInteger(targetColumn) || index < 0 || index >= columns) return { error: '请选择有效的节序号。' };
  const change = (from, to, start, count) =>
    sectionChange(frame, map, sectionCorners(frame, from, to), start, count);
  const after = (index + 1) / columns;
  const before = index / columns;
  const nextStart = targetColumn + Number(keepNumbers);
  if (index === 0 || index === columns - 1) {
    const primary = index === 0 ? change(after, 1, nextStart, columns - 1)
      : change(0, before, startColumn, columns - 1);
    return primary.error ? primary : { mode: 'shrink', primary };
  }
  const primary = change(0, before, startColumn, index);
  const secondary = change(after, 1, nextStart, columns - index - 1);
  if (primary.error || secondary.error) return { error: primary.error ?? secondary.error };
  return { mode: 'split', primary, secondary };
}

function adjacentSection(frame, next, peer, peerLabel, side, map) {
  const match = sectionFrame(peer, peerLabel, map);
  if (sectionError(match) || match.rackNumber !== frame.rackNumber) return false;
  const before = side === 'before';
  const { startColumn, a } = next.faceConfig;
  if (before ? match.endColumn + 1 !== startColumn : startColumn + (a - 1) + 1 !== match.startColumn) {
    return false;
  }
  const along = frame.direction, normal = [-along[1], along[0]];
  if (dot2(along, match.direction) < Math.cos(5 * Math.PI / 180)) return false;
  if (Math.abs(dot2(difference(match.ends[0], frame.ends[0]), normal)) > .25 * frame.depthM) return false;
  const extent = projectionRange(next.cornersGrid.map(point => metres(point, map)), along);
  const other = projectionRange(match.corners.map(point => metres(point, map)), along);
  return Math.abs(before ? extent[0] - other[1] : other[0] - extent[1]) <= .35;
}

function mergeSections(frame, next, peer, peerLabel, map) {
  const edgeOrder = [0, 1, 2, 3].map(index => (index + frame.edge) % 4);
  const corners = mergedCorners({ corners: edgeOrder.map(index => next.cornersGrid[index]) },
    { corners: cornersOf(peer) }, map);
  if (!corners) return { error: '补齐后的合并轮廓超出地图或几何无效。' };
  const indexed = [];
  edgeOrder.forEach((index, slot) => { indexed[index] = corners[slot]; });
  const match = sectionFrame(peer, peerLabel, map);
  return sectionChange(frame, map, indexed, Math.min(next.faceConfig.startColumn, match.startColumn),
    next.faceConfig.a + match.columns);
}

export function planPadSection({ shelf, label, side, mergeAdjacent = true, peers = [], map }) {
  map = mapMetric(map);
  const frame = sectionFrame(shelf, label, map);
  const error = sectionError(frame);
  if (error) return { error };
  if (!['before', 'after'].includes(side)) return { error: '请选择在书架前端或后端补齐。' };
  const { columns, startColumn, rackNumber } = frame;
  const before = side === 'before';
  const cornersGrid = before ? sectionCorners(frame, -1 / columns, 1)
    : sectionCorners(frame, 0, 1 + 1 / columns);
  const next = sectionChange(frame, map, cornersGrid, before ? Math.max(1, startColumn - 1) : startColumn,
    columns + 1);
  if (next.error) return next;
  if (mergeAdjacent && shelf.regionId != null && rackNumber !== null) {
    const match = peers.find(({ shelf: peer, label: peerLabel }) => peer.id !== shelf.id &&
      peer.regionId === shelf.regionId && (!peer.lifecycle || peer.lifecycle === 'active') &&
      adjacentSection(frame, next, peer, peerLabel, side, map));
    if (match) {
      const merged = mergeSections(frame, next, match.shelf, match.label, map);
      return merged.error ? merged : { ...merged, mergedPeerId: match.shelf.id };
    }
  }
  return { ...next, mergedPeerId: null };
}

export function translateShelves(shelves, deltaWorldM, parse) {
  const delta = toGrid(deltaWorldM, mapMetric(parse));
  return shelves.map(shelf => ({
    shelfId: shelf.id, cornersGrid: cornersOf(shelf).map(point => offset2(point, delta, 1)),
  }));
}

export function multiShelfPivotCorners(shelves, parse) {
  if (shelves.length < 2) return shelves.length ? cornersOf(shelves[0]).map(point => point.slice()) : [];
  const map = mapMetric(parse);
  const points = shelves.flatMap(shelf => cornersOf(shelf).map(point => metres(point, map)));
  const [left, right] = projectionRange(points, [1, 0]);
  const [bottom, top] = projectionRange(points, [0, 1]);
  return [[left, top], [right, top], [right, bottom], [left, bottom]].map(point => toGrid(point, map));
}

export function rotateShelvesAroundPivot(shelves, pivotGrid, angleDeg, parse) {
  const map = mapMetric(parse), pivot = metres(pivotGrid, map);
  const radians = (angleDeg % 360) * Math.PI / 180;
  const c = Math.cos(radians), s = Math.sin(radians);
  return shelves.map(shelf => ({
    shelfId: shelf.id,
    cornersGrid: cornersOf(shelf).map(point => {
      const [x, y] = difference(metres(point, map), pivot);
      return toGrid([pivot[0] + c * x - s * y, pivot[1] + s * x + c * y], map);
    }),
  }));
}

function layoutGaps(frame, peers, map) {
  const axis = projectionRange(frame.points, frame.u);
  const spans = [frame, ...peers.map(peer => shelfFrame(peer, map))]
    .filter(item => Math.abs(minimumShelfTurn(frame.angle - item.angle)) <= 5 * Math.PI / 180 &&
      projectionOverlap(axis, projectionRange(item.points, frame.u)) >= .5 * Math.min(frame.length, item.length))
    .map(item => projectionRange(item.points, frame.v))
    .sort((a, b) => a[0] - b[0]);
  const ordered = spans.slice(1).map(([near], index) => near - spans[index][1])
    .filter(gap => gap > 1e-7).sort((a, b) => a - b);
  if (!ordered.length) return .8;
  const mid = Math.floor(ordered.length / 2);
  const median = ordered.length % 2 ? ordered[mid] : (ordered[mid - 1] + ordered[mid]) / 2;
  return Math.min(2.5, Math.max(.35, median));
}

function duplicateShape(shelf) {
  const corners = cornersOf(shelf), faceConfig = shelf.faceConfig;
  if (twiceArea(corners) < 0) return { corners, faceConfig };
  const indices = [1, 0, 3, 2];
  const reversed = faceConfig && { ...faceConfig, edge: (4 - faceConfig.edge) % 4 };
  if (reversed?.start !== undefined) reversed.start = indices.indexOf(reversed.start);
  return { corners: indices.map(index => corners[index]), faceConfig: reversed };
}

export function planShelfDuplicate({ shelf, snapshot, map }) {
  map = mapMetric(map);
  const { shelves, regions } = snapshotGeometry(snapshot);
  const source = shelves.find(item => item.id === shelf.id);
  if (!source) return { error: '当前书架不可复制。' };
  const numbering = computeRegionalNumbering(regions, shelves, map);
  if (!numbering.ok) return { error: numbering.error };
  const direction = numbering.byShelf.get(source.id)?.direction;
  const frame = shelfFrame(source, map);
  const dim = Math.abs(frame.v[0]) > Math.abs(frame.v[1]) ? 0 : 1;
  const sign = direction && frame.v[dim] * direction[dim] < 0 ? -1 : 1;
  const gapM = source.regionId == null ? .8 : layoutGaps(frame, shelves.filter(peer =>
    peer.id !== source.id && peer.regionId === source.regionId), map);
  const [near, far] = projectionRange(frame.points, frame.v);
  const step = toGrid(frame.v.map(value => value * sign * (far - near + gapM)), map);
  const { corners, faceConfig } = duplicateShape(shelf);
  for (let index = 1; ; index += 1) {
    const cornersGrid = corners.map(point => offset2(point, step, index));
    const error = quadError(cornersGrid, -1, map);
    if (error) return { error: '沿区域排号方向没有可复制的地图空间。' };
    if (shelves.every(peer => !polygonsOverlap(cornersGrid, peer.corners))) return { cornersGrid, gapM, faceConfig };
  }
}
