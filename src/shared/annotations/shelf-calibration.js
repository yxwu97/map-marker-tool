import {
  dot2, mid2, minimumShelfTurn, offset2, polygonsOverlap, positiveInteger,
  projectionOverlap, projectionRange, quadCenter, quadError, shelfFrame, shelfGeometry, toGrid, twiceArea,
} from './geometry.js';
import { estimateShelfColumns } from './regions.js';

const angleToleranceDeg = 0.15;
const sizeToleranceM = 0.002;
const radiansToDegrees = 180 / Math.PI;
const toMm = metres => metres * 1000;
const difference = (a, b) => offset2(a, b, -1);
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const shelfCorners = shelf => shelf.cornersGrid ?? shelf.corners;
const active = shelf => shelf && (shelf.lifecycle === 'active' || shelf.lifecycle == null);
const sizeVaries = values => Math.max(...values) - Math.min(...values) > sizeToleranceM;

function median(values) {
  const ordered = values.slice().sort((first, second) => first - second);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

function frameFor(shelf, labels, map) {
  const corners = shelfCorners(shelf);
  if (corners?.length !== 4 || corners.some(point => point?.length !== 2 || !point.every(Number.isFinite))) return null;
  const winding = Math.sign(twiceArea(corners));
  if (!winding || quadError(corners, winding, map)) return null;
  const frame = shelfFrame({ ...shelf, corners }, map);
  const label = (labels?.byShelf ?? labels)?.get(shelf.id);
  const estimated = estimateShelfColumns(frame.length);
  return {
    ...frame, corners, winding, shelfId: shelf.id, startColumn: label?.startColumn ?? shelf.faceConfig?.startColumn ?? 1,
    aColumns: label?.aColumns ?? shelf.faceConfig?.a ?? estimated,
    bColumns: label?.bColumns ?? shelf.faceConfig?.b ?? estimated,
  };
}

function rectangularDiagnosis(frames) {
  const rows = frames.map(({ shelfId, points, axis }) => {
    const edges = points.map((point, index) => difference(points[(index + 1) % 4], point));
    const lengths = edges.map(edge => Math.hypot(...edge));
    const errors = edges.map((edge, index) => {
      const next = (index + 1) % 4;
      const cos = dot2(edge, edges[next]) / (lengths[index] * lengths[next]);
      return Math.abs(Math.asin(Math.min(1, Math.abs(cos))) * radiansToDegrees);
    });
    return {
      shelfId, maxAngleErrorDeg: Math.max(...errors),
      lengthDiffMm: toMm(Math.abs(lengths[axis] - lengths[axis + 2])),
      depthDiffMm: toMm(Math.abs(lengths[1 - axis] - lengths[3 - axis])),
    };
  });
  const count = rows.filter(row => row.maxAngleErrorDeg > angleToleranceDeg ||
    Math.max(row.lengthDiffMm, row.depthDiffMm) > toMm(sizeToleranceM)).length;
  return { rows, count, needsCalibration: count > 0 };
}

function projectFrame(frame, u, v, points = frame.points) {
  const center = quadCenter(points);
  const along = projectionRange(points, u);
  const [low, high] = projectionRange(points, v);
  return { frame, points, along, across: dot2(center, v), low, high };
}

function sharesShelfBand(first, second) {
  const overlap = projectionOverlap(first.along, second.along);
  const length = row => row.along[1] - row.along[0];
  return overlap >= Math.min(length(first), length(second)) / 2;
}

function facesSameDirection(first, second) {
  return Math.abs(minimumShelfTurn(first.frame.angle - second.frame.angle)) * radiansToDegrees <= 10;
}

function hasClearance(previous, row) {
  return row.low - previous.high > sizeToleranceM && sharesShelfBand(previous, row) &&
    facesSameDirection(previous, row);
}

function isSpacingPeer(peer, selected) {
  const sameBand = selected.filter(row => sharesShelfBand(row, peer) && facesSameDirection(row, peer));
  return sameBand.length > 0 &&
    sameBand.every(row => projectionOverlap([row.low, row.high], [peer.low, peer.high]) <= sizeToleranceM);
}

function referenceSpacing(selected, peers, typicalDepth) {
  const rows = [...selected, ...peers].sort((first, second) => first.across - second.across);
  const unselected = new Set(peers);
  const gaps = [];
  let hasNeighborEvidence = false;
  for (let index = 1; index < rows.length; index++) {
    const [previous, row] = [rows[index - 1], rows[index]];
    if (!hasClearance(previous, row)) continue;
    gaps.push(row.low - previous.high);
    if (unselected.has(previous) || unselected.has(row)) hasNeighborEvidence = true;
  }
  if (!gaps.length) return { referenceGap: null, hasNeighborEvidence };
  gaps.sort((first, second) => first - second);
  const lowerQuartile = gaps[Math.floor((gaps.length - 1) / 4)];
  const clusterWidth = (typicalDepth + lowerQuartile) * 0.3;
  const referenceGap = median(gaps.filter(gap => Math.abs(gap - lowerQuartile) <= clusterWidth));
  return { referenceGap, hasNeighborEvidence };
}

function spacingBetween(previous, row, peers, referenceGap, typicalDepth, ambiguous) {
  const clearance = row.low - previous.high;
  const skipped = peers.filter(peer => hasClearance(previous, peer) && hasClearance(peer, row));
  const pitch = typicalDepth + referenceGap;
  const extra = clearance - referenceGap;
  const estimated = referenceGap > 0 && !ambiguous && sharesShelfBand(previous, row)
    ? Math.max(0, Math.round(extra / pitch)) : 0;
  const skippedCount = skipped.length || estimated;
  const skippedSpanM = skipped.length
    ? skipped.reduce((total, peer) => total + peer.high - peer.low, 0) : estimated * typicalDepth;
  return {
    shelfId: row.frame.shelfId, previousShelfId: previous.frame.shelfId,
    gapMm: toMm(clearance), slotSteps: skippedCount + 1, skippedSpanM,
  };
}

function spacingDiagnosis(selected, peers) {
  if (selected.length < 2) return { needsCalibration: false, ambiguous: false, gapMm: null, slotSteps: [], rows: [] };
  const matching = peers.filter(peer => isSpacingPeer(peer, selected));
  const typicalDepth = median([...selected, ...matching].map(item => item.high - item.low));
  const { referenceGap, hasNeighborEvidence } = referenceSpacing(selected, matching, typicalDepth);
  const ambiguous = selected.length === 2 && !hasNeighborEvidence;
  const rows = selected.slice(1).map((row, index) =>
    spacingBetween(selected[index], row, matching, referenceGap, typicalDepth, ambiguous));
  const needsCalibration = !ambiguous && referenceGap > 0 && rows.some(row =>
    Math.abs(row.gapMm - toMm(row.skippedSpanM + row.slotSteps * referenceGap)) > toMm(sizeToleranceM));
  return {
    rows, needsCalibration, ambiguous, slotSteps: rows.map(row => row.slotSteps),
    gapMm: toMm(referenceGap ?? Math.max(0, rows[0].gapMm)) || null,
  };
}

function alignmentReference(row, mode) {
  if (mode === 'start' || mode === 'obliqueStart') return row.along[0];
  if (mode === 'end' || mode === 'obliqueEnd') return row.along[1];
  return mean(row.along);
}

function fitAlignment(rows, mode) {
  const across = mean(rows.map(row => row.across));
  const values = rows.map(row => alignmentReference(row, mode));
  const along = mode.startsWith('oblique') ? mean(values) : median(values);
  const offsets = rows.map(row => row.across - across);
  const variance = offsets.reduce((sum, offset) => sum + offset ** 2, 0);
  const slope = mode.startsWith('oblique') && variance > 1e-12
    ? values.reduce((sum, value, index) => sum + (value - along) * offsets[index], 0) / variance : 0;
  const maxResidual = Math.max(...values.map((value, index) => Math.abs(value - along - slope * offsets[index])));
  return { mode, along, across, slope, maxResidual };
}

const orthogonalModes = ['start', 'end', 'center'];
const obliqueModes = ['obliqueStart', 'obliqueEnd'];

function alignmentDiagnosis(rows) {
  const lengths = rows.map(row => row.frame.length);
  const depths = rows.map(row => row.frame.depth);
  const sizeMismatch = sizeVaries(lengths) || sizeVaries(depths);
  const fits = [...orthogonalModes, ...obliqueModes].map(mode => fitAlignment(rows, mode));
  const best = candidates => candidates.reduce((a, b) => b.maxResidual < a.maxResidual - 1e-9 ? b : a);
  const straight = best(fits.slice(0, orthogonalModes.length));
  const oblique = fits.slice(orthogonalModes.length).filter(fit =>
    rows.length >= 3 && Math.abs(fit.slope) > Math.tan(2 / radiansToDegrees) && fit.maxResidual < 0.12);
  const angled = oblique.length ? best(oblique) : null;
  const preferred = angled && angled.maxResidual < straight.maxResidual ? angled : straight;
  const alignmentMismatch = preferred.maxResidual > sizeToleranceM;
  return {
    sizeMismatch, alignmentMismatch, needsCalibration: sizeMismatch || alignmentMismatch,
    mode: preferred.mode, maxResidualMm: toMm(preferred.maxResidual), fits,
    lengthMm: toMm(median(lengths)), depthMm: toMm(median(depths)),
  };
}

function columnsDiagnosis(frames) {
  const distribution = new Map();
  const frequency = new Map();
  for (const { aColumns, bColumns } of frames) {
    const columns = aColumns === bColumns ? aColumns : null;
    const key = columns ?? aColumns + '/' + bColumns;
    const entry = distribution.get(key) ?? { columns, count: 0, aColumns, bColumns };
    entry.count++;
    distribution.set(key, entry);
    for (const value of [aColumns, bColumns]) frequency.set(value, (frequency.get(value) ?? 0) + 1);
  }
  const count = Math.max(0, ...frequency.values());
  const modes = [...frequency].filter(([, times]) => times === count).map(([value]) => value);
  return {
    distribution: [...distribution.values()], needsCalibration: frames.length > 1 && frequency.size > 1,
    recommendedColumns: modes.length ? Math.round(median(modes)) : null,
  };
}

export function analyzeShelfCalibration({ shelves = [], snapshot, shelfLabels, parse, baseId }) {
  const [resX, resY] = parse.resolutionM ?? [parse.resX, parse.resY];
  const map = { width: parse.width, height: parse.height, resX, resY };
  const frames = shelves.filter(active).map(shelf => frameFor(shelf, shelfLabels, map)).filter(Boolean);
  const originals = new Set(shelves.map(shelf => shelf.id));
  const base = frames.find(frame => frame.shelfId === baseId) ?? frames[0];
  const u = base?.u ?? [1, 0], v = [-u[1], u[0]];
  const selected = frames.map(frame => projectFrame(frame, u, v)).sort((a, b) => a.across - b.across);
  const unselected = (snapshot?.shelves ?? []).filter(shelf => active(shelf) && !originals.has(shelf.id));
  const peers = unselected.map(shelf => frameFor(shelf, shelfLabels, map)).filter(Boolean)
    .map(frame => projectFrame(frame, u, v));
  const maxAngleErrorDeg = base
    ? Math.max(...frames.map(frame => Math.abs(minimumShelfTurn(frame.angle - base.angle)) * radiansToDegrees)) : 0;
  return {
    map, u, v, base, selected, peers, count: selected.length,
    rectangular: rectangularDiagnosis(frames),
    parallel: { needsCalibration: maxAngleErrorDeg > angleToleranceDeg, maxAngleErrorDeg, baseId: base?.shelfId },
    spacing: spacingDiagnosis(selected, peers),
    alignment: selected.length ? alignmentDiagnosis(selected) : { needsCalibration: false, mode: 'none', fits: [] },
    columns: columnsDiagnosis(frames),
  };
}

function rectangle(frame, length, depth) {
  const { center, axis, u, v } = frame;
  const first = offset2(offset2(center, u, -length / 2), v, -depth / 2);
  const second = offset2(first, u, length);
  const ordered = [first, second, offset2(second, v, depth), offset2(first, v, depth)];
  return frame.points.map((_, index) => ordered[(index - axis + 4) % 4]);
}

function resize(frame, length, depth) {
  const points = [];
  const ratio = length / frame.length;
  for (const side of [0, 1]) {
    const first = (frame.axis + side * 2) % 4, second = (first + 1) % 4;
    const center = mid2(frame.points[first], frame.points[second]);
    const shift = (side - 0.5) * (depth - frame.depth);
    for (const index of [first, second]) {
      const scaled = offset2(center, difference(frame.points[index], center), ratio);
      points[index] = offset2(scaled, frame.v, shift);
    }
  }
  return points;
}

function prepareRow(frame, analysis, options) {
  const length = options.sameSize ? analysis.alignment.lengthMm / 1000 : frame.length;
  const depth = options.sameSize ? analysis.alignment.depthMm / 1000 : frame.depth;
  let points = frame.points;
  if (options.rectangular) points = rectangle(frame, length, depth);
  else if (options.sameSize) points = resize(frame, length, depth);
  if (options.parallel) {
    const heading = minimumShelfTurn(analysis.base.angle - frame.angle);
    const c = Math.cos(heading), s = Math.sin(heading);
    points = points.map(point => {
      const [x, y] = difference(point, frame.center);
      return offset2(frame.center, [c * x - s * y, s * x + c * y], 1);
    });
  }
  return projectFrame(frame, analysis.u, analysis.v, points);
}

function calibrationSettings(analysis, options, errors) {
  const gapMm = options.gapMm ?? analysis.spacing.gapMm;
  const columns = options.columns ?? analysis.columns.recommendedColumns;
  const slotSteps = options.slotSteps ?? analysis.spacing.slotSteps;
  const steps = Array.isArray(slotSteps) ? slotSteps : [slotSteps];
  if (options.uniformSpacing && analysis.count > 1 &&
    (!(gapMm > 0) || !Number.isFinite(gapMm) || steps.length !== analysis.count - 1 || !steps.every(positiveInteger))) {
    errors.push({ ids: [], message: '指定通道净距须大于零，每段槽位数须为正整数。' });
  }
  if (options.unifyColumns && !positiveInteger(columns)) {
    errors.push({ ids: [], message: '列数须为正整数。' });
  }
  const alignment = analysis.alignment.fits.find(fit => fit.mode === options.alignMode);
  return { ...options, gapMm, columns, steps, alignment };
}

function placeRows(analysis, settings) {
  let previousHigh = null;
  return analysis.selected.map(({ frame }, index) => {
    const row = prepareRow(frame, analysis, settings);
    const segment = analysis.spacing.rows[index - 1];
    const slotSteps = segment ? settings.steps[index - 1] : null;
    let moveAcross = 0;
    if (settings.uniformSpacing && segment) {
      const adjustSkipped = settings.sameSize || slotSteps !== segment.slotSteps;
      const depth = settings.sameSize ? analysis.alignment.depthMm / 1000 : row.high - row.low;
      const skipped = adjustSkipped ? (slotSteps - 1) * depth : segment.skippedSpanM;
      moveAcross = previousHigh + slotSteps * settings.gapMm / 1000 + skipped - row.low;
    }
    const alignment = settings.alignment;
    const alongGoal = alignment
      ? alignment.along + alignment.slope * (row.across + moveAcross - alignment.across) : null;
    const moveAlong = alignment ? alongGoal - alignmentReference(row, alignment.mode) : 0;
    const points = row.points.map(point => offset2(offset2(point, analysis.v, moveAcross), analysis.u, moveAlong));
    const gapMm = index > 0 ? toMm(row.low + moveAcross - previousHigh) : null;
    previousHigh = row.high + moveAcross;
    const cornersGrid = points.map(point => toGrid(point, analysis.map));
    return {
      shelfId: frame.shelfId, cornersGrid, gapMm, slotSteps,
      displacementMm: toMm(Math.hypot(...difference(quadCenter(points), frame.center))),
      ...(settings.unifyColumns ? { columns: settings.columns } : {}),
    };
  });
}

function validateCalibration(analysis, rows, settings, errors, warnings) {
  const { map, selected, peers } = analysis;
  for (const [index, row] of rows.entries()) {
    const { frame } = selected[index];
    const error = quadError(row.cornersGrid, frame.winding, map);
    if (error) errors.push({ ids: [row.shelfId], message: error });
    else if (shelfGeometry(row.cornersGrid, map.resX, map.resY, frame.axis).axis !== frame.axis) {
      errors.push({ ids: [row.shelfId], message: '校准会调换书架长边与短边，请调整校准选项。' });
    }
    if (settings.unifyColumns && !positiveInteger(frame.startColumn + (settings.columns - 1))) {
      errors.push({ ids: [row.shelfId], message: '书架列号超出安全整数范围。' });
    }
    for (const other of rows.slice(0, index)) {
      if (polygonsOverlap(row.cornersGrid, other.cornersGrid)) {
        errors.push({ ids: [row.shelfId, other.shelfId], message: '校准后所选书架相交。' });
      }
    }
    for (const peer of peers) {
      if (polygonsOverlap(row.cornersGrid, peer.frame.corners)) {
        warnings.push({ ids: [row.shelfId, peer.frame.shelfId], message: '校准后与未选书架相交，请核对地图。' });
      }
    }
  }
  if (settings.sameSize && !settings.unifyColumns && analysis.columns.needsCalibration) {
    warnings.push({ ids: [], message: '所选书架的列数不同，统一尺寸会改变每列的平均长度。' });
  }
}

export function buildShelfCalibrationPlan(analysis, options = {}) {
  const errors = [], warnings = [];
  if (!analysis.count) errors.push({ ids: [], message: '请选择有效书架。' });
  const settings = calibrationSettings(analysis, options, errors);
  if (errors.length) return { ok: false, rows: [], items: [], errors, warnings };
  const rows = placeRows(analysis, settings);
  validateCalibration(analysis, rows, settings, errors, warnings);
  const items = [];
  for (const [index, { shelfId, cornersGrid, columns }] of rows.entries()) {
    const { frame } = analysis.selected[index];
    const moved = cornersGrid.some((point, i) => Math.hypot(...difference(point, frame.corners[i])) > 1e-8);
    const changedColumns = columns !== undefined && (columns !== frame.aColumns || columns !== frame.bColumns);
    if (moved || changedColumns) items.push({ shelfId, cornersGrid, ...(changedColumns ? { columns } : {}) });
  }
  return { ok: !errors.length, rows, items, errors, warnings };
}
