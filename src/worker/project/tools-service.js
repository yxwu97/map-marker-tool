import { createHash } from 'node:crypto';
import {
  classifyLocalShelfFits, describeShelfBusinessCodes, describeShelfLabels, findBusinessCodeConflicts,
  findRegionShelfConflicts, hitQuad, inMap, isStructuredShelfBusiness, polygonError, polygonsOverlap, quadError,
  regionShelfConflictMessage, shelfAsGeometry, snapshotGeometry, twiceArea,
} from '../../shared/annotations/index.js';
import { recognitionMethodIds } from '../../shared/annotations/recognition-methods.js';
import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { AXIS_CONVENTION, gridToWorld, mapMetrics, readGrid, withRasterDelta } from '../../shared/map/index.js';
import { evaluateDraftCommand } from './draft-commands.js';

function invalid(message) {
  return new AppError(ERROR_CODES.INVALID_ARGUMENT, message);
}

export function versionBinding(row) {
  return { mapId: row.map_id, versionId: row.id, revision: row.revision, status: row.status };
}

export function scopedPreview(context, id, type, row) {
  const preview = context.getPreview(id, type);
  if (preview.versionId !== row.id || preview.revision !== row.revision) {
    throw new AppError(ERROR_CODES.PREVIEW_STALE, '预览与当前草稿修订不一致，请重新生成。', { retryable: true });
  }
  return preview;
}

const pair = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const coordinates = value => value && Number.isFinite(value.x) && Number.isFinite(value.y);

function controlPoint(parse, offsetM, raw) {
  if (typeof raw?.id !== 'string' || !raw.id.trim() || raw.id.length > 128 ||
      !pair(raw.gridXY) || !inMap(raw.gridXY, parse) ||
      (raw.referenceM != null && !pair(raw.referenceM))) {
    throw invalid('控制点必须有有效编号、地图范围内的格心坐标和有效的参考坐标。');
  }
  const id = raw.id.trim();
  const gridXY = [...raw.gridXY];
  const worldM = gridToWorld(gridXY, parse);
  const offsetWorldM = [worldM[0] + offsetM.x, worldM[1] + offsetM.y];
  if (!offsetWorldM.every(Number.isFinite)) throw invalid('控制点的偏移后坐标超出有效范围。');
  if (raw.referenceM == null) return { id, gridXY, worldM, offsetWorldM };
  const referenceM = [...raw.referenceM];
  const residualM = offsetWorldM.map((value, index) => value - referenceM[index]);
  if (!residualM.every(Number.isFinite)) throw invalid('控制点残差超出有效范围。');
  return { id, gridXY, worldM, offsetWorldM, referenceM, residualM };
}

/** An approval is valid only for these saved coordinates, comparison inputs and base asset. */
function reviewDigest(assetSha256, parse, { offsetM, controlPoints, review }) {
  const inputs = [
    assetSha256,
    [parse.schemaVersion, parse.parserVersion, parse.width, parse.height, parse.originM, parse.resolutionM,
      parse.axisConvention, parse.baseOffsetBytes, parse.deltaBytes, parse.effectiveOffsetBytes,
      parse.metadataSources?.originX, parse.metadataSources?.originY,
      parse.metadataSources?.resolutionX, parse.metadataSources?.resolutionY],
    [offsetM.x, offsetM.y],
    controlPoints.map(point => [point.id, point.gridXY, point.worldM, point.offsetWorldM, point.referenceM,
      point.residualM]),
    [review.mode, review.toleranceM?.x, review.toleranceM?.y, review.basis, review.confirmed, review.result,
      review.confirmedAt],
  ];
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
}

export function validCalibrationReview(assetSha256, parse, calibration) {
  const review = calibration?.review;
  return calibration?.reviewState === 'reviewed' && review?.result === 'pass' &&
    ['reference', 'manualOffset'].includes(review.mode) && !!review.confirmedAt &&
    coordinates(calibration.offsetM) && Array.isArray(calibration.controlPoints) &&
    review.inputDigest === reviewDigest(assetSha256, parse, calibration);
}

export function requireRaster(parse, byteLength) {
  if (!pair(parse.originM) || !pair(parse.resolutionM) ||
      parse.resolutionM.some(value => value <= 0) || parse.axisConvention !== AXIS_CONVENTION ||
      withRasterDelta(parse, byteLength, parse.deltaBytes).effectiveOffsetBytes !== parse.effectiveOffsetBytes) {
    throw invalid('底图解析参数或有效栅格起点无效。');
  }
}

export function invalidateCalibration(calibration, parse, { retainPoints = true } = {}) {
  return {
    ...calibration,
    reviewState: 'pending',
    controlPoints: retainPoints
      ? calibration.controlPoints.map(point => ({ ...controlPoint(parse, calibration.offsetM, point), reviewState: 'pending' }))
      : [],
    review: null,
  };
}

function makeCalibration(params, state, sha256, now) {
  const { mode, toleranceM, confirmed } = params;
  if (!coordinates(params.offsetM) || !['reference', 'manualOffset'].includes(mode)) {
    throw invalid('请填写有效的 X、Y 偏移和核对方式。');
  }
  if (toleranceM != null && (!coordinates(toleranceM) || toleranceM.x < 0 || toleranceM.y < 0)) {
    throw invalid('逐轴允差必须为有效的非负数值。');
  }
  if (params.basis != null && (typeof params.basis !== 'string' || params.basis.length > 2_000)) {
    throw invalid('核对依据须为 2,000 字以内的文字。');
  }
  if (params.controlPoints != null && (!Array.isArray(params.controlPoints) || params.controlPoints.length > 2_000)) {
    throw invalid('控制点列表无效或超出 2,000 项。');
  }
  const offsetM = { x: params.offsetM.x, y: params.offsetM.y };
  const points = params.controlPoints ?? state.calibration.controlPoints;
  const inputs = !points.length && mode === 'manualOffset' ? [{ id: 'P01', gridXY: [0, 0] }] : points;
  const controlPoints = inputs.map(raw => controlPoint(state.parse, offsetM, raw));
  if (new Set(controlPoints.map(point => point.id)).size !== controlPoints.length) {
    throw invalid('控制点编号不能重复。');
  }
  const references = controlPoints.filter(point => point.referenceM);
  if (mode === 'manualOffset' && (references.length || toleranceM != null)) {
    throw invalid('已有实测参考点或允差时，请使用参考点核对。');
  }
  const basis = params.basis?.trim() ?? '';
  const tolerance = toleranceM == null ? null : { x: toleranceM.x, y: toleranceM.y };
  const exceeds = point => tolerance && point.residualM &&
    (Math.abs(point.residualM[0]) > tolerance.x || Math.abs(point.residualM[1]) > tolerance.y);
  const outside = references.filter(exceeds);
  const passed = mode === 'manualOffset'
    ? confirmed === true
    : references.length > 0 && (tolerance ? !outside.length : confirmed === true && !!basis);
  const review = {
    mode, toleranceM: tolerance, basis, confirmed: confirmed === true,
    result: passed ? 'pass' : outside.length ? 'outsideTolerance' : 'pending',
    confirmedAt: passed ? now().toISOString() : null,
  };
  for (const point of controlPoints) {
    point.reviewState = passed && (mode === 'manualOffset' || point.referenceM) ? 'reviewed' : 'pending';
  }
  const calibration = {
    schemaVersion: 1, offsetM, controlPoints, source: 'operator',
    reviewState: passed ? 'reviewed' : 'pending', review,
  };
  review.inputDigest = reviewDigest(sha256, state.parse, calibration);
  const issues = outside.map(point => ({
    code: 'CALIBRATION_TOLERANCE', severity: 'error', objectId: point.id,
    field: 'referenceM', message: '实测参考点的残差超出逐轴允差。',
  }));
  return { calibration, issues };
}

function rectangleBounds(corners) {
  const xs = corners.map(point => point[0]);
  const ys = corners.map(point => point[1]);
  return { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) };
}

function businessCodeIssues(snapshot, map) {
  const issues = findBusinessCodeConflicts(snapshot.shelves).map(conflict => ({
    code: 'DUPLICATE_BUSINESS_CODE', severity: 'error', objectId: conflict.shelfIds[1],
    field: 'businessCode', message: conflict.message,
  }));
  const structured = snapshot.shelves.filter(shelf => shelf.lifecycle === 'active' && isStructuredShelfBusiness(shelf));
  if (!structured.length) return issues;
  const { regions, shelves } = snapshotGeometry(snapshot);
  const labels = describeShelfLabels(regions, shelves, map).byShelf;
  for (const shelf of structured) {
    const error = labels?.get(shelf.id)?.business.error || describeShelfBusinessCodes(shelf).error;
    if (error) issues.push({ code: 'INVALID_BUSINESS_CODE', severity: 'error', objectId: shelf.id,
      field: 'businessCode', message: error });
  }
  return issues;
}

export function geometryIssues(snapshot, parse) {
  const map = mapMetrics(parse);
  const issues = businessCodeIssues(snapshot, map);
  const regions = new Map(snapshot.regions.map(region => [region.id, region]));
  const validRegions = [];
  const bounds = [];
  for (const region of snapshot.regions) {
    const error = polygonError(region.boundaryGrid, map);
    if (error) issues.push({ code: 'INVALID_REGION', severity: 'error', objectId: region.id, field: 'boundaryGrid', message: error });
    else validRegions.push(region);
  }
  for (const shelf of snapshot.shelves) {
    const { id, cornersGrid, regionId } = shelf;
    const error = quadError(cornersGrid, Math.sign(twiceArea(cornersGrid)), map);
    if (error) issues.push({ code: 'INVALID_CORNERS', severity: 'error', objectId: id, field: 'cornersGrid', message: error });
    if (shelf.lifecycle !== 'active') continue;
    const region = regions.get(regionId);
    if (region && !cornersGrid.every(point => hitQuad(point, region.boundaryGrid))) {
      issues.push({ code: 'OUTSIDE_REGION', severity: 'error', objectId: id, field: 'regionId', message: '书架角点超出所属区域。' });
    }
    if (!error) bounds.push({ shelf, ...rectangleBounds(cornersGrid) });
  }

  for (const conflict of findRegionShelfConflicts(validRegions, bounds.map(({ shelf }) => shelf))) {
    issues.push({ code: 'REGION_SHELF_CONFLICT', severity: 'error', objectId: conflict.shelf.id,
      field: 'cornersGrid', message: regionShelfConflictMessage(conflict) });
  }
  bounds.sort((a, b) => a.left - b.left);
  const warned = new Set();
  for (const [index, a] of bounds.entries()) {
    for (let next = index + 1; next < bounds.length && bounds[next].left < a.right; next++) {
      const b = bounds[next];
      if (a.top <= b.bottom || b.top <= a.bottom || warned.has(a.shelf.id) && warned.has(b.shelf.id)) continue;
      if (!polygonsOverlap(a.shelf.cornersGrid, b.shelf.cornersGrid)) continue;
      for (const [shelf, other] of [[a.shelf, b.shelf], [b.shelf, a.shelf]]) {
        if (warned.has(shelf.id)) continue;
        warned.add(shelf.id);
        issues.push({ code: 'SHELF_OVERLAP', severity: 'warning', objectId: shelf.id, field: 'cornersGrid',
          message: '疑似与书架 ' + other.displayCode + ' 重叠。' });
      }
    }
    if (warned.size === bounds.length) break;
  }
  return issues;
}

function containingRegion(corners, regions) {
  let smallest;
  let area = Infinity;
  for (const { boundaryGrid } of regions) {
    const size = Math.abs(twiceArea(boundaryGrid));
    if (size < area && corners.every(point => hitQuad(point, boundaryGrid))) {
      smallest = boundaryGrid;
      area = size;
    }
  }
  return smallest;
}

function recognitionRange(params, state) {
  const methods = typeof params.range === 'string' && Object.hasOwn(recognitionMethodIds, params.range)
    ? recognitionMethodIds[params.range] : null;
  if (!methods) throw invalid('请选择全图、区域或选框识别。');
  const methodId = params.methodId === undefined ? methods[0] : params.methodId;
  if (!methods.includes(methodId)) throw invalid('当前识别范围不支持所选识别方式。');
  if (params.range === 'all') return { methodId };
  if (params.range === 'region') {
    const region = state.snapshot.regions.find(item => item.id === params.regionId);
    if (!region) throw invalid('请选择当前地图中的识别区域。');
    return { regionBoundary: region.boundaryGrid, regionId: region.id, methodId };
  }
  const corners = params.boxCorners;
  if (!Array.isArray(corners) || corners.length !== 4 || !corners.every(pair) || polygonError(corners, state.parse)) {
    throw invalid('请在地图范围内框选有效的识别区域。');
  }
  const referenceBoundary = methodId === 'sparse-pairs' ? containingRegion(corners, state.snapshot.regions) : undefined;
  return { boxCorners: corners, methodId, referenceBoundary };
}

function recognitionBox(range, { width, height }) {
  return range.boxCorners ?? range.regionBoundary ?? [
    [-0.5, height - 0.5], [width - 0.5, height - 0.5], [width - 0.5, -0.5], [-0.5, -0.5],
  ];
}

function recognizeEditedCorners(selected, overrides, preview, state) {
  if (overrides === undefined) return selected;
  if (!overrides || ![Object.prototype, null].includes(Object.getPrototypeOf(overrides))) {
    throw invalid('候选节点修改须按已选行编号提交。');
  }
  const ids = new Set(selected.map(item => item.id));
  const keys = Object.keys(overrides);
  if (keys.some(id => !ids.has(id))) throw invalid('候选节点修改须对应本次选中的结果。');
  if (!keys.length) return selected;
  const map = mapMetrics(state.parse);
  const candidates = selected.map(item => {
    if (!Object.hasOwn(overrides, item.id)) return item;
    const corners = overrides[item.id];
    const winding = Math.sign(twiceArea(item.replacement ?? item.corners));
    const error = !Array.isArray(corners) || corners.length !== 4 || !Array.from(corners).every(pair)
      ? '请输入四个有效节点。' : quadError(corners, winding, map);
    if (error) throw invalid(`候选 ${item.id} 的节点无效。${error}`);
    return { ...item, corners };
  });
  const { shelves } = snapshotGeometry(state.snapshot);
  const hidden = lifecycle => state.snapshot.shelves.filter(shelf => shelf.lifecycle === lifecycle)
    .map(shelf => shelfAsGeometry(shelf));
  const checked = classifyLocalShelfFits({
    candidates, box: preview.box, shelves, removed: hidden('deleted'), merged: hidden('merged'), map,
  });
  for (const [index, item] of checked.entries()) {
    const prior = selected[index];
    if (item.status === 'conflict') throw invalid(`候选 ${item.id} 的节点复核未通过。${item.message}`);
    const sameMatch = prior.status === 'match' && item.status === 'same';
    if ((!sameMatch && item.status !== prior.status) || item.targetId !== prior.targetId) {
      throw invalid(`候选 ${item.id} 的匹配目标或状态已变更，请重新调整节点。`);
    }
  }
  return checked;
}

export function createToolMethods({ now = () => new Date() } = {}) {
  return {
    'tools.prepareAlignment': (params, context) => {
      const row = context.requireDraft();
      const state = context.readDraftState(row);
      const bytes = context.assetBytes(row);
      const parse = withRasterDelta(state.parse, bytes.byteLength, params.deltaBytes);
      const binding = versionBinding(row);
      const previewId = context.savePreview('alignment', { ...binding, parse }, binding);
      return { previewId, parse, grid: readGrid(bytes, parse) };
    },
    'tools.applyAlignment': async (params, context) => {
      const value = await context.mutate(() => {
        const preview = scopedPreview(context, params.previewId, 'alignment',
          { id: params.versionId, revision: params.expectedRevision });
        const row = context.requireDraft();
        const state = context.readDraftState(row);
        if (preview.parse.deltaBytes !== state.parse.deltaBytes) {
          state.parse = preview.parse;
          state.calibration = invalidateCalibration(state.calibration, state.parse);
          for (const shelf of state.snapshot.shelves) if (shelf.lifecycle === 'active') shelf.reviewState = 'pending';
        }
        return context.applyEdit(row, state, 'raster.applyAlignment');
      });
      context.deletePreview(params.previewId);
      return value;
    },
    'tools.updateCalibration': (params, context) => context.mutate(() => {
      const row = context.requireDraft();
      const state = context.readDraftState(row);
      const asset = context.db.prepare('SELECT sha256 FROM map_assets WHERE id = ?').get(row.asset_id);
      const { calibration, issues } = makeCalibration(params, state, asset.sha256, now);
      state.calibration = calibration;
      return { ...context.applyEdit(row, state, 'export.updateCalibration', issues), calibration };
    }),
    'tools.prepareRecognition': (params, context) => {
      const row = context.requireDraft();
      const state = context.readDraftState(row);
      const { regionId, ...range } = recognitionRange(params, state);
      const scope = versionBinding(row);
      return context.enqueueJob({
        kind: 'recognition', scope,
        run: ({ compute }) => compute('recognition', {
          ...range, ...state, grid: readGrid(context.assetBytes(row), state.parse),
        }),
        accept: ({ rows: candidates, clipped }, jobId) => {
          const shelves = new Map(state.snapshot.shelves.map(shelf => [shelf.id, shelf]));
          const rows = candidates.map((candidate, index) => {
            const target = shelves.get(candidate.targetId);
            const restoreKind = target?.lifecycle === 'deleted' ? 'shelf.restore'
              : target?.lifecycle === 'merged' ? 'shelf.unmerge' : undefined;
            return {
              ...candidate, candidateId: candidate.id ?? null, id: String(index + 1),
              ...(target ? { targetDisplayCode: target.displayCode, targetBusinessCode: target.businessCode } : {}),
              ...(restoreKind ? { restoreKind } : {}),
            };
          });
          const issues = geometryIssues(state.snapshot, state.parse);
          const box = recognitionBox(range, state.parse);
          const previewId = context.savePreview('recognition', { ...scope, rows, regionId, box }, { ...scope, jobId });
          return { previewId, rows, issues, clipped };
        },
      });
    },
    'tools.applyRecognition': async (params, context) => {
      const result = await context.mutate(() => {
        const preview = scopedPreview(context, params.previewId, 'recognition',
          { id: params.versionId, revision: params.expectedRevision });
        const row = context.requireDraft();
        if (!Array.isArray(params.selectedIds) || !params.selectedIds.length ||
            new Set(params.selectedIds).size !== params.selectedIds.length) throw invalid('请选择待应用的识别结果。');
        const byId = new Map(preview.rows.map(candidate => [candidate.id, candidate]));
        const selected = params.selectedIds.map(id => byId.get(id));
        if (selected.some(item => !item || !['new', 'match', 'same'].includes(item.status))) {
          throw invalid('冲突候选须先定位复核，已删除或已合并的书架须经显式恢复。');
        }
        let state = context.readDraftState(row);
        const issues = [];
        for (const item of recognizeEditedCorners(selected, params.editedCorners, preview, state)) {
          if (item.status === 'same') continue;
          const command = item.status === 'new'
            ? { kind: 'shelf.create', cornersGrid: item.corners, regionId: preview.regionId ?? null }
            : { kind: 'shelf.updateGeometry', shelfId: item.targetId, cornersGrid: item.replacement };
          const applied = evaluateDraftCommand(state, command);
          state = applied.state;
          issues.push(...applied.issues);
          if (item.status === 'new') {
            const shelf = state.snapshot.shelves.at(-1);
            shelf.source = { kind: 'detection', detectorVersion: state.snapshot.detectorVersion, candidateId: item.candidateId };
          }
        }
        return context.applyEdit(row, state, 'recognition.apply', issues);
      });
      context.deletePreview(params.previewId);
      return result;
    },
  };
}
