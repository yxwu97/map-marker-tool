import { createHash } from 'node:crypto';
import {
  describeSnapshotNodes, detectBaseShelves, loadAutoSparseShelves, migrateLegacyRegions,
  planRegionMutation, quadError, regionShelfConflictMessage, shelfGeometry, suppressUnrecordedSparseShelves, twiceArea,
} from '../shared/annotations/index.js';
import { AppError, ERROR_CODES, validateSnapshot } from '../shared/contracts/index.js';
import { buildShelfNodeCsv, DEFAULT_EXPORT_OFFSET_M, NODE_CSV_HEADER } from '../shared/exports/index.js';
import { fingerprintMap, gridToWorld, mapMetrics, parseMap, readGrid } from '../shared/map/index.js';
import { applyVerifiedShelfBounds, applyVerifiedShelfNaming } from './verifiedPresets.js';

const DETECTOR_VERSION = '1.0.0';
const STORAGE_KEY = /^(?:(shelf-annotations-v1|shelf-export-offset-v1|shelf-legacy-v1-backup)\/)?(shelf-review-v1\/\d+\/\d+)(?:\/(-?\d+))?$/;
const SHELF_ID = /^(?:[SM][0-9]{3,}|P[0-9]+_[0-9]+)$/;
const REGION_RULE = {
  numberingMode: 'independent', startRack: 1, majorAxis: 'column',
  columnOrder: 'ltr', rowOrder: 'ttb', snake: false,
};
const ZERO_OFFSET = { x: 0, y: 0 };
const OFFSET_VERSION = /^1\.0\.[23]$/;
const MAX_RECORDS = 30_000;

const own = (object, key) => Object.hasOwn(object, key);
const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isOffset = value => isRecord(value) && Number.isFinite(value.x) && Number.isFinite(value.y);
const checksum = value => createHash('sha256').update(value).digest('hex');
const list = value => Array.isArray(value) && value.length <= MAX_RECORDS;

function invalid(message, objectId) {
  throw new AppError(ERROR_CODES.INVALID_ARGUMENT, message, {
    issues: [{ severity: 'error', code: 'LEGACY_SOURCE_INVALID', message, ...(objectId ? { objectId } : {}) }],
  });
}

function warn(code, message, objectId) {
  return { severity: 'warning', code, message, ...(objectId ? { objectId } : {}) };
}

function parseRecord(value, description) {
  if (typeof value !== 'string') invalid(description + '须为原始 JSON 字符串。');
  try {
    return JSON.parse(value.replace(/^\uFEFF/, ''));
  } catch {
    invalid(description + '损坏，请重新导出对应的浏览器记录。');
  }
}

function sortedJson(value) {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (isRecord(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortedJson(value[key])]));
  return value;
}

function stableId(seed, kind, legacyId) {
  const hash = checksum(seed + '/' + kind + '/' + legacyId);
  return [hash.slice(0, 8), hash.slice(8, 12), '5' + hash.slice(13, 16),
    'a' + hash.slice(17, 20), hash.slice(20, 32)].join('-');
}

export function legacyStorageKeys(contentId, deltaBytes) {
  const review = contentId + '/' + deltaBytes;
  return {
    review,
    annotation: 'shelf-annotations-v1/' + review,
    offset: 'shelf-export-offset-v1/' + contentId,
    backup: 'shelf-legacy-v1-backup/' + review,
  };
}

function identifySource(payload, asset) {
  if (!isRecord(payload)) invalid('旧版备份须为 JSON 对象。');
  const tagged = payload.format === 'legacy-backup';
  if (tagged && payload.version !== 1) invalid('旧版备份格式版本当前无法读取。');
  if (payload.format && !tagged) invalid('所选 JSON 不是旧浏览器标注备份。');
  const manifest = tagged ? payload.map : undefined;
  const storage = tagged ? payload.storage ?? {} : payload;
  if (!isRecord(storage) || (manifest !== undefined && !isRecord(manifest))) invalid('地图指纹或浏览器记录格式不正确。');

  const matching = Object.keys(storage).map(key => STORAGE_KEY.exec(key))
    .filter(match => match?.[2] === asset.contentId);
  if (manifest) {
    if (manifest.contentId !== asset.contentId || Number(manifest.byteLength) !== asset.byteLength ||
        Number(manifest.fnv1a32) !== asset.fnv1a32) invalid('原底图长度或 FNV-1a 指纹与备份不一致。');
    if (manifest.sha256 != null && (typeof manifest.sha256 !== 'string' ||
        manifest.sha256.toLowerCase() !== asset.sha256)) invalid('原底图的 SHA-256 与备份不一致。');
  } else if (!matching.length) {
    invalid('旧记录的地图指纹与所选原底图不一致。');
  }

  const deltas = [...new Set(matching.filter(match => match[3] !== undefined).map(match => Number(match[3])))];
  const deltaBytes = manifest?.scannedOffset ?? (deltas.length === 1 ? deltas[0] : undefined);
  if (!Number.isSafeInteger(deltaBytes)) invalid('无法确定旧记录的栅格字节增量。');
  if (deltas.length && !deltas.includes(deltaBytes)) invalid('备份注明的字节增量与浏览器键不一致。');
  return { tagged, manifest, storage, deltaBytes, keys: legacyStorageKeys(asset.contentId, deltaBytes) };
}

function verifyParse(source, actual) {
  if (source == null) return;
  if (!isRecord(source)) invalid('备份内的解析参数无效。');
  for (const key of ['width', 'height', 'originM', 'resolutionM', 'axisConvention', 'baseOffsetBytes',
    'deltaBytes', 'effectiveOffsetBytes']) {
    if (own(source, key) && JSON.stringify(source[key]) !== JSON.stringify(actual[key])) {
      invalid('原地图解析参数与备份不一致：' + key);
    }
  }
}

function legacyRecordPair(storage, keys) {
  let review = storage[keys.review];
  let annotation = storage[keys.annotation];
  if (review == null && annotation == null && storage[keys.backup] != null) {
    const previous = parseRecord(storage[keys.backup], '历史回退备份');
    if (!isRecord(previous) || typeof previous.reviewExists !== 'boolean' ||
        typeof previous.annotationExists !== 'boolean') invalid('历史回退备份缺少记录状态。');
    if (previous.reviewExists && typeof previous.reviewRaw !== 'string' ||
        previous.annotationExists && typeof previous.annotationRaw !== 'string') invalid('历史回退备份缺少原始记录。');
    review = previous.reviewExists ? previous.reviewRaw : null;
    annotation = previous.annotationExists ? previous.annotationRaw : null;
  }
  const removedIds = review == null ? [] : parseRecord(review, '删除记录');
  if (!list(removedIds) || removedIds.some(id => typeof id !== 'string' || !SHELF_ID.test(id))) invalid('删除记录包含无效书架编号。');
  const annotations = annotation == null ? null : parseRecord(annotation, '注记记录');
  if (annotations !== null && (!isRecord(annotations) || annotations.version !== 1 ||
      !list(annotations.regions) || !isRecord(annotations.shelves) ||
      (annotations.createdShelves !== undefined && !list(annotations.createdShelves)))) invalid('注记记录格式无效。');
  return { removedIds: new Set(removedIds), annotations };
}

function validCorners(corners, map, id, winding) {
  const checked = Array.isArray(corners) ? corners : [];
  const direction = winding ?? (checked.every(point => Array.isArray(point) && point.length === 2)
    ? Math.sign(twiceArea(checked)) : -1);
  const error = quadError(checked, direction, map);
  if (error) invalid('书架 ' + id + ' 的四角无法恢复：' + error, id);
  return checked.map(point => [...point]);
}

function namingOf(source, id) {
  if (source == null) return null;
  if (!isRecord(source) || ![0, 1, 2, 3].includes(source.edge) ||
      (source.start !== undefined && ![source.edge, (source.edge + 1) % 4].includes(source.start)) ||
      ![source.a, source.b].every(value => Number.isSafeInteger(value) && value > 0)) {
    invalid('书架 ' + id + ' 的 A/B 面或列数无效。', id);
  }
  const { edge, start, a, b } = source;
  return { edge, ...(start === undefined ? {} : { start }), a, b };
}

function reconstruct(storage, keys, map, asset, deltaBytes) {
  const { annotations, removedIds } = legacyRecordPair(storage, keys);
  const { base, exclusionBounds } = detectBaseShelves(map);
  applyVerifiedShelfBounds(base, asset.contentId, { ...map, offsetDelta: deltaBytes });
  applyVerifiedShelfNaming(base, asset.contentId, { offsetDelta: deltaBytes });
  const automatic = loadAutoSparseShelves(map.grid, [...exclusionBounds, ...base], map);
  const baseline = [...base, ...automatic].map(({ id, corners, axis }) => ({ id, cornersGrid: corners, axis }));
  const manual = (annotations?.createdShelves ?? []).map(item => {
    if (!/^M[0-9]{3,}$/.test(item?.id ?? '')) invalid('人工书架缺少有效编号。');
    const corners = validCorners(item.corners, map, item.id, -1);
    return { ...shelfGeometry(corners, map.resX, map.resY), id: item.id, corners, naming: null };
  });

  const candidates = [...base, ...automatic, ...manual];
  const byId = new Map(candidates.map(candidate => [candidate.id, candidate]));
  if (byId.size !== candidates.length) invalid('旧书架编号重复，无法确认唯一对应关系。');
  const overrides = annotations?.shelves ?? {};
  for (const [id, override] of Object.entries(overrides)) {
    const shelf = byId.get(id);
    if (!shelf) invalid('找不到注记对应的书架 ' + id + '。', id);
    if (!isRecord(override)) invalid('书架 ' + id + ' 的旧注记无效。', id);
    if (own(override, 'corners')) {
      const corners = validCorners(override.corners, map, id, Math.sign(twiceArea(shelf.corners)));
      Object.assign(shelf, shelfGeometry(corners, map.resX, map.resY, override.axis === 1 ? 1 : 0), { corners });
    }
    if (own(override, 'naming')) {
      shelf.naming = namingOf(override.naming, id);
      shelf.namingCleared = override.naming === null;
    }
    if (own(override, 'mergedInto')) {
      if (typeof override.mergedInto !== 'string' || !byId.has(override.mergedInto)) invalid('合并目标无法对应：' + id, id);
      shelf.mergedInto = override.mergedInto;
    }
    if (own(override, 'removedRegionId')) {
      if (typeof override.removedRegionId !== 'string') invalid('原区域编号无效：' + id, id);
      shelf.removedRegionId = override.removedRegionId;
    }
  }
  for (const id of removedIds) if (!byId.has(id)) invalid('找不到已删除书架 ' + id + '。', id);
  const accepted = suppressUnrecordedSparseShelves(candidates, automatic, [...removedIds], annotations, overrides);
  for (const shelf of accepted) {
    shelf.lifecycle = shelf.mergedInto ? 'merged' : removedIds.has(shelf.id) ? 'deleted' : 'active';
  }
  const active = accepted.filter(shelf => shelf.lifecycle === 'active');
  const savedRegions = annotations?.regions ?? [];
  let maxRegionNumber = annotations?.maxRegionNumber ?? 0;
  let action = { type: 'auto' };
  if (annotations?.rackOrder === 'region-v2') {
    action = { type: 'replace', regions: savedRegions };
  } else if (savedRegions.length) {
    const restored = migrateLegacyRegions(savedRegions, active, map, maxRegionNumber);
    const [conflict] = restored.conflicts;
    if (conflict) invalid('旧区域无法恢复：' + regionShelfConflictMessage(conflict), conflict.shelf.id);
    if (restored.invalidIds.length) invalid('旧区域存在无效边界，请补充完整快照。', restored.invalidIds[0]);
    action = { type: 'replace', regions: restored.regions };
    maxRegionNumber = restored.maxRegionNumber;
  }
  const planned = planRegionMutation({ regions: [], shelves: active, map, maxRegionNumber, action });
  if (!planned.ok) invalid('旧区域无法逐项恢复：' + planned.error);
  return {
    shelves: accepted, regions: planned.regions, baseline,
    maxRegionNumber: planned.maxRegionNumber, maxCreatedNumber: annotations?.maxCreatedNumber ?? 0,
  };
}

function fullSnapshot(snapshot, map) {
  if (!isRecord(snapshot) || !list(snapshot.shelves) || !list(snapshot.regions)) invalid('完整标注快照格式无效。');
  const shelves = snapshot.shelves.map(shelf => {
    if (!isRecord(shelf) || !SHELF_ID.test(shelf.id ?? '') ||
        !['active', 'deleted', 'merged'].includes(shelf.lifecycle)) invalid('完整快照存在无效书架编号或状态。');
    const corners = validCorners(shelf.corners, map, shelf.id);
    const axis = shelf.axis === 0 || shelf.axis === 1 ? shelf.axis : shelfGeometry(corners, map.resX, map.resY).axis;
    return { ...shelf, corners, axis, naming: namingOf(shelf.naming, shelf.id),
      namingCleared: own(shelf, 'naming') && shelf.naming === null };
  });
  const active = shelves.filter(shelf => shelf.lifecycle === 'active');
  const planned = planRegionMutation({
    regions: [], shelves: active, map, maxRegionNumber: snapshot.maxRegionNumber ?? 0,
    action: { type: 'replace', regions: snapshot.regions },
  });
  if (!planned.ok) invalid('完整快照的区域引用无法恢复：' + planned.error);
  const baseline = shelves.filter(shelf => !shelf.id.startsWith('M'))
    .map(({ id, corners, axis }) => ({ id, cornersGrid: corners, axis }));
  return {
    shelves, regions: planned.regions, baseline, maxRegionNumber: planned.maxRegionNumber,
    maxCreatedNumber: snapshot.maxCreatedNumber ?? 0,
  };
}

function counter(value, highest, description) {
  if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(highest)) invalid('历史' + description + '计数无效。');
  return Math.max(value, highest);
}

function canonicalSnapshot(legacy, sourceKey, detectorVersion, issues) {
  const shelfById = new Map(legacy.shelves.map(shelf => [shelf.id, shelf]));
  if (shelfById.size !== legacy.shelves.length) invalid('旧书架编号重复，无法确认唯一对应关系。');
  const shelfIds = new Map(legacy.shelves.map(shelf => [shelf.id, stableId(sourceKey, 'shelf', shelf.id)]));
  const regionIds = new Map(legacy.regions.map(region => [region.id, stableId(sourceKey, 'region', region.id)]));
  const memberRegions = new Map(legacy.regions.flatMap(region =>
    region.shelfIds.map(id => [id, regionIds.get(region.id)])));
  let highestManual = 0;
  let missingMergeHistory = 0;
  const shelves = legacy.shelves.map(shelf => {
    const { id, lifecycle, mergedInto, removedRegionId } = shelf;
    if (id.startsWith('M')) highestManual = Math.max(highestManual, Number(id.slice(1)));
    const source = {
      legacyId: id, kind: id.startsWith('M') ? 'manual' : id.startsWith('P') ? 'sparse' : 'detection',
      ...(shelf.namingCleared ? { namingCleared: true } : {}),
      ...(removedRegionId ? { legacyRemovedRegionId: removedRegionId } : {}),
    };
    if (lifecycle === 'merged') {
      const visited = new Set([id]);
      let current = mergedInto;
      do {
        if (!shelfById.has(current) || visited.has(current)) invalid('书架合并目标缺失或循环：' + id, id);
        visited.add(current);
        const target = shelfById.get(current);
        if (target.lifecycle !== 'merged') break;
        current = target.mergedInto;
      } while (true);
      source.legacyMergedInto = mergedInto;
      missingMergeHistory++;
    }
    const businessCode = typeof shelf.businessCode === 'string' ? shelf.businessCode.trim() || null : null;
    return {
      id: shelfIds.get(id), displayCode: id, businessCode,
      cornersGrid: shelf.corners, axis: shelf.axis,
      regionId: lifecycle === 'active' ? memberRegions.get(id) ?? null : null,
      faceConfig: shelf.naming ?? null, reviewState: shelf.reviewState === 'reviewed' ? 'reviewed' : 'pending',
      source, lifecycle,
      ...(lifecycle === 'merged' ? { mergedIntoId: shelfIds.get(mergedInto) } : {}),
      ...(lifecycle === 'deleted' ? { restore: { regionId: regionIds.get(removedRegionId) ?? null } } : {}),
    };
  });
  if (missingMergeHistory) issues.push(warn('LEGACY_MERGE_HISTORY',
    `已保留 ${missingMergeHistory} 条合并关系。旧版未保存合并前的主架四角，成对恢复需要原始记录。`));
  const regions = legacy.regions.map((region, order) => ({
    id: regionIds.get(region.id), displayCode: region.id,
    name: (typeof region.name === 'string' && region.name.trim()) || '区域 ' + region.id,
    prefix: region.prefix, prefixCustom: region.prefixCustom, boundaryGrid: region.corners,
    boundaryMode: 'auto', order, revision: region.rev,
    rule: Object.fromEntries(Object.entries(REGION_RULE).map(([key, value]) => [key, region[key] ?? value])),
  }));
  return validateSnapshot({
    schemaVersion: 1, detectorVersion, shelves, regions,
    candidateBaseline: legacy.baseline.map((candidate, i) => ({ ...candidate, sequence: i + 1 })),
    numberingCounters: {
      manualShelf: counter(legacy.maxCreatedNumber, highestManual, '人工架'),
      region: counter(legacy.maxRegionNumber, 0, '区域'),
    },
  });
}

function historyMatches(historicalCsv, snapshot, parse, offsetM) {
  if (historicalCsv == null) return null;
  const actual = historicalCsv.replace(/^\uFEFF/, '').replace(/\r?\n$/, '');
  const firstDate = /^\d{8}(?=-\d{5},)/m.exec(actual)?.[0];
  if (!firstDate) return actual === NODE_CSV_HEADER && !snapshot.shelves.some(shelf => shelf.lifecycle === 'active');
  const exportDate = [firstDate.slice(0, 4), firstDate.slice(4, 6), firstDate.slice(6)].join('-');
  const described = describeSnapshotNodes(snapshot, mapMetrics(parse));
  if (!described.ok) return false;
  const shelves = described.shelves.map(shelf => ({
    ...shelf,
    nodes: shelf.nodes.map(node => ({ ...node,
      worldXY: gridToWorld(node.gridXY, parse).map(value => Number(value.toFixed(3))) })),
  }));
  const built = buildShelfNodeCsv({ shelves, exportDate, offsetM });
  return built.ok && built.csv.replaceAll('\r\n', '\n') === actual.replaceAll('\r\n', '\n');
}

function chooseOffset({ toolVersion, raw, provided, historicalCsv, snapshot, parse, offsetM, offsetConfirmed, issues }) {
  const candidates = [];
  const add = (value, evidence) => {
    if (!isOffset(value) || candidates.some(item => item.x === value.x && item.y === value.y)) return;
    candidates.push({ x: value.x, y: value.y, evidence });
  };
  let preference;
  let reason;
  let stored;
  try { if (typeof raw === 'string') stored = JSON.parse(raw); } catch { /* old release uses its default */ }
  const validStored = stored?.version === 1 && isOffset(stored);
  if (toolVersion === '1.0.1') {
    preference = ZERO_OFFSET;
    reason = '1.0.1 的节点坐标未加偏移';
  } else if (OFFSET_VERSION.test(toolVersion ?? '') && raw !== undefined) {
    preference = DEFAULT_EXPORT_OFFSET_M;
    reason = '1.0.2 起的缺键默认值';
    if (raw !== null) {
      if (validStored) {
        preference = { x: stored.x, y: stored.y };
        reason = '按旧地图保存的偏移键';
      } else {
        issues.push(warn('LEGACY_OFFSET_DAMAGED', '旧导出偏移键已损坏，旧页使用默认偏移（-2, +2）m。'));
        reason = '损坏键的旧版回退值';
      }
    }
  }
  add(preference, reason);
  if (validStored && toolVersion !== '1.0.1') add(stored, '旧地图存储的偏移值');
  add(provided, '备份记录的实际导出偏移');
  add(ZERO_OFFSET, '旧口径（0, 0）m');
  add(DEFAULT_EXPORT_OFFSET_M, '默认偏移（-2, +2）m');
  for (const option of candidates) option.csvMatches = historyMatches(historicalCsv, snapshot, parse, option);
  const preferenceEvidence = preference && candidates.find(item => item.x === preference.x && item.y === preference.y);
  const contradiction = preference && isOffset(provided) && (provided.x !== preference.x || provided.y !== preference.y);
  const ambiguity = !preference || contradiction || preferenceEvidence?.csvMatches === false;
  if (!ambiguity) return { needsConfirmation: false, selected: { ...preference }, candidates, basis: reason };
  const message = !preference ? '旧导出版本或偏移键状态不明确，请核对后选择偏移。'
    : contradiction ? '备份中的实际偏移与旧键推定值不一致，请明确确认。'
      : '提供的历史 CSV 与推定的旧导出口径不一致，请明确确认。';
  if (offsetConfirmed && isOffset(offsetM)) {
    issues.push(warn('LEGACY_OFFSET_CONFIRMED', message));
    return { needsConfirmation: false, selected: { x: offsetM.x, y: offsetM.y }, candidates, basis: '人工确认' };
  }
  return { needsConfirmation: true, selected: null, candidates, message };
}

export async function prepareLegacyMigration({ payload, mapBytes, historicalCsv, offsetM, offsetConfirmed = false } = {}) {
  const input = typeof payload === 'string' ? parseRecord(payload, '旧标注备份') : payload;
  const asset = await fingerprintMap(mapBytes);
  const source = identifySource(input, asset);
  const parse = parseMap(mapBytes, { deltaBytes: source.deltaBytes });
  verifyParse(source.manifest?.parse, parse);
  const grid = readGrid(mapBytes, parse);
  const map = { ...mapMetrics(parse), grid };
  const detectorVersion = source.tagged && input.detectorVersion || DETECTOR_VERSION;
  if (typeof detectorVersion !== 'string' || !detectorVersion.trim()) invalid('旧检测版本字段无效。');
  if (detectorVersion !== DETECTOR_VERSION && !input.snapshot) invalid('旧检测版本与当前兼容模式不同，请提供完整快照。');
  if (historicalCsv != null && typeof historicalCsv !== 'string') invalid('历史 CSV 必须是原始文本。');
  const issues = [];
  const complete = source.tagged && input.snapshot != null;
  const legacy = complete ? fullSnapshot(input.snapshot, map)
    : reconstruct(source.storage, source.keys, map, asset, source.deltaBytes);
  const sourceKey = asset.sha256 + '/' + source.deltaBytes;
  const snapshot = canonicalSnapshot(legacy, sourceKey, detectorVersion, issues);
  const toolVersion = source.tagged && typeof input.toolVersion === 'string' ? input.toolVersion : null;
  const offsetDecision = chooseOffset({
    toolVersion, raw: source.storage[source.keys.offset], provided: input.exportOffset,
    historicalCsv, snapshot, parse, offsetM, offsetConfirmed, issues,
  });
  const counts = { active: 0, deleted: 0, merged: 0, regions: snapshot.regions.length };
  for (const shelf of snapshot.shelves) counts[shelf.lifecycle]++;
  const sourceDigest = offsetDecision.selected ? checksum(JSON.stringify(sortedJson({
    sourceKey, toolVersion, detectorVersion, snapshot, offset: offsetDecision.selected,
  }))) : null;
  return {
    parse, grid, asset, snapshot, counts, issues, offsetDecision, sourceDigest,
    provenance: { toolVersion, detectorVersion, complete, keys: source.keys,
      byteDelta: source.deltaBytes, sourceFilename: source.manifest?.fileName ?? null },
  };
}
