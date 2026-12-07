import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { AppError, ERROR_CODES, validateAuxiliary, validateSnapshot } from '../../shared/contracts/index.js';
import { mapMetrics } from '../../shared/map/index.js';
import {
  SHELF_FACE_MODES, STRUCTURED_BUSINESS_SCHEME, checkStructuredFaceColumns, computeRegionalNumbering,
  describeShelfBusinessCodes, describeShelfLabels,
  describeSnapshotNodes, detectNaturalRegions, findBusinessCodeConflicts,
  findDuplicateFormalNodeNames, findRegionShelfConflicts, hitQuad, inMap, isStructuredShelfBusiness, layoutShelves,
  matchRegroupedRegions, mergedCorners, planPadSection, planRegionMutation, planRemoveSection,
  normalizeFaceMode, planRegionBusinessNumbering, planShelfDuplicate, polygonError, polygonsOverlap, positiveInteger, quadError,
  regionShelfConflictMessage, shelfAsGeometry, shelfGeometry, snapshotGeometry, twiceArea,
} from '../../shared/annotations/index.js';

const defaultRule = Object.freeze({
  numberingMode: 'independent', startRack: 1, continueFromRegionId: null, majorAxis: 'column',
  columnOrder: 'ltr', rowOrder: 'ttb', snake: false,
});
const reviewStates = ['pending', 'reviewed'];
const ruleKeys = [...Object.keys(defaultRule), 'defaultFaceConfig'];

export const DETECTOR_VERSION = '1.0.0';
export const requiredPreviewCommands = new Set([
  'shelf.applyLayout', 'shelf.createBatch', 'shelf.merge', 'shelf.restore', 'shelf.unmerge', 'region.applyLayout',
  'region.regroup', 'region.updateBusinessCode',
]);
export const draftCommandKinds = new Set([
  'shelf.create', 'shelf.createBatch', 'shelf.updateGeometry', 'shelf.applyLayout',
  'shelf.removeSection', 'shelf.padSection', 'shelf.transformGeometry', 'shelf.calibrate', 'shelf.duplicate',
  'shelf.updateBusiness', 'shelf.batchSet', 'shelf.review', 'shelf.delete', 'shelf.restore', 'shelf.purge', 'shelf.clearDeleted',
  'shelf.merge', 'shelf.unmerge', 'region.create', 'region.update', 'region.remove', 'region.updateBusinessCode',
  'region.applyLayout', 'region.reorder', 'region.regroup', 'auxiliary.create', 'auxiliary.delete', 'auxiliary.clear',
]);

function invalid(message, objectId) {
  throw new AppError(ERROR_CODES.INVALID_ARGUMENT, message, {
    issues: [{ code: ERROR_CODES.INVALID_ARGUMENT, severity: 'error', message, ...(objectId ? { objectId } : {}) }],
  });
}

function requiredText(value, message) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512) invalid(message);
  return value.trim();
}

function fieldSubset(object, keys) {
  return Object.fromEntries(keys.filter(key => Object.hasOwn(object, key)).map(key => [key, object[key]]));
}

export function initialSnapshot(candidates, proposedRegions) {
  const regions = proposedRegions.map((region, order) => ({
    id: randomUUID(), displayCode: region.id, name: '区域 ' + region.id,
    prefix: region.prefix, prefixCustom: false, boundaryGrid: region.corners, order,
    rule: { ...defaultRule, ...fieldSubset(region, ruleKeys) }, revision: region.rev,
    boundaryMode: 'auto',
  }));
  const regionByCandidate = new Map(proposedRegions.flatMap((region, order) =>
    region.shelfIds.map(id => [id, regions[order].id])));
  const shelves = candidates.map(candidate => ({
    id: randomUUID(), displayCode: candidate.id, businessCode: null,
    cornersGrid: candidate.corners, axis: candidate.axis, regionId: regionByCandidate.get(candidate.id) ?? null,
    faceConfig: null, reviewState: 'pending', lifecycle: 'active',
    source: { kind: 'detection', detectorVersion: DETECTOR_VERSION, candidateId: candidate.id },
  }));
  return validateSnapshot({
    schemaVersion: 1, detectorVersion: DETECTOR_VERSION,
    candidateBaseline: candidates.map(({ id, corners, axis }, index) => ({
      id, sequence: index + 1, cornersGrid: corners, axis,
    })),
    shelves, regions, auxiliaries: [], numberingCounters: { manualShelf: 0, region: regions.length, auxiliary: 0 },
  });
}

function geometry(shelf, corners, map, winding = shelf.cornersGrid ? Math.sign(twiceArea(shelf.cornersGrid)) : -1) {
  const error = quadError(Array.isArray(corners) ? corners : [], winding, map);
  if (error) invalid(error, shelf.id);
  const axis = shelfGeometry(corners, map.resX, map.resY, shelf.axis).axis;
  if (!equal(shelf.cornersGrid, corners)) {
    shelf.cornersGrid = corners;
    shelf.axis = axis;
    shelf.reviewState = 'pending';
    if (shelf.faceConfig && shelf.faceConfig.edge % 2 !== axis) shelf.faceConfig = null;
  }
}

function checkFaceConfig(config, axis, objectId) {
  if (config === null) return;
  const first = config?.startColumn ?? 1;
  const automatic = config?.columnAligned === true && config.a === undefined && config.b === undefined;
  if (!config || !Number.isInteger(config.edge) || config.edge < 0 || config.edge > 3 ||
      (axis !== null && config.edge % 2 !== axis) ||
      (config.start !== undefined && ![config.edge, (config.edge + 1) % 4].includes(config.start)) ||
      (config.columnAligned !== undefined && typeof config.columnAligned !== 'boolean') ||
      (config.startColumn !== undefined && !positiveInteger(config.startColumn)) ||
      (!automatic && ![config.a, config.b].every(value => positiveInteger(value) && positiveInteger(first + (value - 1))))) {
    invalid('请选择有效的 A 面长边、起点、列数和起始列号。', objectId);
  }
}

function applyFaceConfig(shelf, config, batch) {
  if (config !== null && (!config || typeof config !== 'object' || Array.isArray(config))) {
    invalid('A/B 面参数无效。', shelf.id);
  }
  const edge = config?.edge ?? shelf.axis;
  const normalized = config === null ? null : {
    ...config,
    edge: batch && edge % 2 !== shelf.axis ? shelf.axis : edge,
  };
  checkFaceConfig(normalized, shelf.axis, shelf.id);
  if (!equal(shelf.faceConfig, normalized)) {
    shelf.faceConfig = normalized;
    shelf.reviewState = 'pending';
    if (normalized !== null) delete shelf.source.namingCleared;
  }
}

function ensureReviewed(shelf, map) {
  const error = quadError(shelf.cornersGrid, Math.sign(twiceArea(shelf.cornersGrid)), map);
  if (error) invalid(error, shelf.id);
  checkFaceConfig(shelf.faceConfig, shelf.axis, shelf.id);
  shelf.reviewState = 'reviewed';
}

function changeRackNumber(shelf, rackNumber) {
  if (rackNumber !== null && !positiveInteger(rackNumber)) invalid('架号须为正整数。', shelf.id);
  if ((shelf.rackNumber ?? null) === rackNumber) return;
  shelf.rackNumber = rackNumber;
  shelf.reviewState = 'pending';
}

function snapshotShelfLabels(snapshot, map) {
  const { shelves, regions } = snapshotGeometry(snapshot);
  const labels = describeShelfLabels(regions, shelves, map);
  if (!labels.ok) invalid(labels.error);
  return labels;
}

function shelfLabels(snapshot, map) {
  return snapshotShelfLabels(snapshot, map).byShelf;
}

function setFaceMode(shelf, mode) {
  if (!SHELF_FACE_MODES.includes(mode)) invalid('请选择有效的书架面类型。', shelf.id);
  if (mode === normalizeFaceMode(shelf.faceMode)) return;
  shelf.faceMode = mode;
  shelf.reviewState = 'pending';
}

function setShelfBusinessCode(shelf, command) {
  const before = shelf.businessCode;
  if (Object.hasOwn(command, 'businessCode')) {
    if (command.businessCode !== null && typeof command.businessCode !== 'string') invalid('业务编号须为文字。', shelf.id);
    shelf.businessCode = command.businessCode?.trim() || null;
  }
  const { businessCodeScheme } = command;
  if (![undefined, null, STRUCTURED_BUSINESS_SCHEME].includes(businessCodeScheme)) {
    invalid('无效的业务编号规则。', shelf.id);
  }
  if (businessCodeScheme === STRUCTURED_BUSINESS_SCHEME) {
    shelf.businessCodeScheme = businessCodeScheme;
    if (!isStructuredShelfBusiness(shelf)) invalid('结构化业务编号须为 9 位数字。', shelf.id);
  } else if (businessCodeScheme === null || before !== shelf.businessCode) {
    delete shelf.businessCodeScheme;
  }
}

function setRegionBusinessCode(snapshot, region, shelvesById, command, map) {
  const { businessCode, startBusinessRack, clearShelves } = command;
  if (clearShelves !== undefined && typeof clearShelves !== 'boolean') invalid('清空书架编号选项无效。', region.id);
  if (businessCode === null || businessCode === '') {
    region.businessCode = null;
    if (clearShelves === true) {
      for (const shelf of snapshot.shelves) {
        if (shelf.lifecycle === 'active' && shelf.regionId === region.id) setShelfBusinessCode(shelf, { businessCode: null });
      }
    }
    return;
  }
  const labels = snapshotShelfLabels(snapshot, map);
  const plan = planRegionBusinessNumbering({
    orderedShelfIds: labels.byRegion.get(region.id).shelfIds, shelvesById, labelsByShelf: labels.byShelf,
    regionBusinessCode: businessCode, startBusinessRack,
  });
  if (!plan.ok) invalid(plan.error, plan.shelfId ?? region.id);
  region.businessCode = businessCode;
  for (const { shelfId, ...assignment } of plan.assignments) setShelfBusinessCode(shelvesById.get(shelfId), assignment);
}

function checkBusinessCodes(snapshot, map) {
  const [conflict] = findBusinessCodeConflicts(snapshot.shelves);
  if (conflict) invalid(conflict.message, conflict.shelfIds[1]);
  const structured = snapshot.shelves.filter(shelf => shelf.lifecycle === 'active' && isStructuredShelfBusiness(shelf));
  if (!structured.length) return;
  const labels = shelfLabels(snapshot, map);
  for (const shelf of structured) {
    const error = checkStructuredFaceColumns(shelf, labels.get(shelf.id)) || describeShelfBusinessCodes(shelf).error;
    if (error) invalid(error, shelf.id);
  }
}

function numberingDiff(previous, current, map) {
  const nameGroups = snapshot => {
    const result = describeSnapshotNodes(snapshot, map);
    if (!result.ok) return { error: result.error, byShelf: new Map() };
    const shelvesById = new Map(snapshot.shelves.map(shelf => [shelf.id, shelf]));
    const byShelf = new Map(result.shelves.map(({ shelfId, group, nodes }) => {
      const { businessCode, businessCodeScheme, faceMode } = shelvesById.get(shelfId);
      return [shelfId, { group, displayNames: nodes.map(node => node.displayName),
        businessCode, businessCodeScheme, faceMode: normalizeFaceMode(faceMode) }];
    }));
    return { byShelf };
  };
  const after = nameGroups(current);
  if (after.error) invalid(after.error);
  const { byShelf: before } = nameGroups(previous);
  const changes = [];
  for (const shelfId of new Set([...before.keys(), ...after.byShelf.keys()])) {
    const old = before.get(shelfId) ?? null;
    const next = after.byShelf.get(shelfId) ?? null;
    if (!equal(old, next)) changes.push({ shelfId, before: old, after: next });
  }
  return changes;
}

function updateShelfColumns(shelf, command, label, region) {
  const columns = Object.hasOwn(command, 'columns') ? command.columns : undefined;
  const startColumn = Object.hasOwn(command, 'startColumn') ? command.startColumn : label.startColumn;
  if ((Object.hasOwn(command, 'columns') && !positiveInteger(columns)) || !positiveInteger(startColumn)) {
    invalid('列数和起始列号须为正整数。', shelf.id);
  }
  const inherited = !shelf.source.namingCleared ? region?.rule.defaultFaceConfig : null;
  const previous = shelf.faceConfig ?? inherited;
  const edge = previous?.edge % 2 === shelf.axis ? previous.edge : (label.aEdge ?? shelf.axis);
  const a = columns ?? previous?.a;
  const b = columns ?? previous?.b;
  const config = { edge, ...(a === undefined && b === undefined ? {} : { a, b }), startColumn, columnAligned: true };
  applyFaceConfig(shelf, config, false);
}

const nameAffectingShelfCommands = new Set([
  'shelf.create', 'shelf.createBatch', 'shelf.updateGeometry', 'shelf.applyLayout', 'shelf.removeSection',
  'shelf.padSection', 'shelf.transformGeometry', 'shelf.calibrate', 'shelf.duplicate', 'shelf.updateBusiness', 'shelf.batchSet',
  'shelf.delete', 'shelf.restore', 'shelf.merge', 'shelf.unmerge',
]);

function checkFormalNames(snapshot, map) {
  const result = findDuplicateFormalNodeNames(snapshot, map);
  if (result.ok) return;
  const [duplicate] = result.duplicates;
  if (!duplicate) invalid(result.error);
  const regions = new Map(snapshot.regions.map(region => [region.id, region]));
  const parties = duplicate.regionIds.map((id, index) => {
    const region = regions.get(id);
    return (region ? `${region.name}（${region.displayCode}）` : '未归区') + ' · ' + duplicate.displayCodes[index];
  });
  invalid(`顶点编号 ${duplicate.displayName} 重复（涉及 ${parties.join('、')}）。`, duplicate.shelfIds[0]);
}

function nextCode(snapshot, key, prefix, entities) {
  const used = new Set(entities.map(entity => entity.displayCode));
  let counter = snapshot.numberingCounters[key] ?? 0;
  let code;
  do {
    if (!Number.isSafeInteger(++counter)) invalid('显示编号超出范围。');
    code = prefix + String(counter).padStart(3, '0');
  } while (used.has(code));
  snapshot.numberingCounters[key] = counter;
  return code;
}

function newRegion(snapshot) {
  const displayCode = nextCode(snapshot, 'region', 'R', snapshot.regions);
  return {
    id: randomUUID(), displayCode, name: '区域 ' + displayCode, prefixCustom: false,
    prefix: '', order: snapshot.regions.length, boundaryGrid: [], rule: { ...defaultRule },
    revision: 1, boundaryMode: 'auto',
  };
}

function retainRegions(snapshot, regions) {
  snapshot.regions = regions;
  const retained = new Set(regions.map(region => region.id));
  for (const shelf of snapshot.shelves) {
    if (shelf.regionId !== null && !retained.has(shelf.regionId)) shelf.regionId = null;
  }
}

function regroupRegions(snapshot, map, affected) {
  const { regions, shelves } = snapshotGeometry(snapshot);
  const { matches, newGroups } = matchRegroupedRegions(regions, detectNaturalRegions(shelves, map));
  const oldById = new Map(snapshot.regions.map(region => [region.id, region]));
  const assignments = new Map();
  const next = [];
  function append(region, shelfIds) {
    region.boundaryMode = 'auto';
    next.push(region);
    affected.add(region.id);
    for (const shelfId of shelfIds) assignments.set(shelfId, region.id);
  }
  for (const { region, shelfIds } of matches) append(oldById.get(region.id), shelfIds);
  for (const shelfIds of newGroups) append(newRegion(snapshot), shelfIds);
  retainRegions(snapshot, next);
  for (const shelf of snapshot.shelves) {
    if (shelf.lifecycle === 'active') shelf.regionId = assignments.get(shelf.id) ?? null;
  }
}

function removeEmptiedTransferSources(snapshot, sourceIds) {
  if (!sourceIds.size) return;
  const occupied = new Set(snapshot.shelves.filter(shelf => shelf.lifecycle === 'active').map(shelf => shelf.regionId));
  retainRegions(snapshot, snapshot.regions.filter(region => region.boundaryMode === 'manual' ||
    !sourceIds.has(region.id) || occupied.has(region.id)));
}

function detachBrokenContinuations(snapshot, previousSnapshot, map) {
  const keptIds = new Set(snapshot.regions.map(region => region.id));
  const previousRegions = new Map(previousSnapshot.regions.map(region => [region.id, region]));
  const broken = snapshot.regions.filter(({ id, rule }) => {
    const source = rule.continueFromRegionId;
    return source != null && !keptIds.has(source) && previousRegions.has(source) &&
      previousRegions.get(id)?.rule.continueFromRegionId === source;
  });
  if (!broken.length) return;
  const { regions, shelves } = snapshotGeometry(previousSnapshot);
  const prior = computeRegionalNumbering(regions, shelves, map);
  if (!prior.ok) invalid(prior.error);
  for (const region of broken) {
    Object.assign(region.rule, { numberingMode: 'independent', continueFromRegionId: null,
      startRack: prior.byRegion.get(region.id).effectiveStartRack });
  }
}

function updateRegionRule(region, patch, creating) {
  if (patch) region.rule = { ...region.rule, ...fieldSubset(patch, ruleKeys) };
  if (region.rule.numberingMode !== 'continue') {
    if (Object.hasOwn(region.rule, 'continueFromRegionId')) region.rule.continueFromRegionId = null;
    return;
  }
  const source = region.rule.continueFromRegionId;
  if ((creating || patch?.numberingMode === 'continue' || Object.hasOwn(patch ?? {}, 'continueFromRegionId')) &&
      (typeof source !== 'string' || !source.trim())) invalid('请选择接续源区域。', region.id);
}

function purgeShelves(snapshot, targets) {
  if (!targets.length) invalid('没有可清理的已删除书架。');
  const removed = new Set(targets.map(shelf => shelf.id));
  const mergedByMain = new Map();
  for (const shelf of snapshot.shelves) {
    if (shelf.lifecycle !== 'merged') continue;
    if (!mergedByMain.has(shelf.mergedIntoId)) mergedByMain.set(shelf.mergedIntoId, []);
    mergedByMain.get(shelf.mergedIntoId).push(shelf.id);
  }
  // Newly added children are visited too, including chains of earlier merges.
  for (const id of removed) {
    for (const child of mergedByMain.get(id) ?? []) removed.add(child);
  }
  snapshot.shelves = snapshot.shelves.filter(shelf => !removed.has(shelf.id));
}

const auxiliaryFields = {
  point: ['pointGrid'], line: ['startGrid', 'endGrid'], rect: ['cornersGrid'], circle: ['centerGrid', 'radiusM'],
};

function createAuxiliary(snapshot, input, map) {
  const kind = input?.kind;
  if (!Object.hasOwn(auxiliaryFields, kind)) invalid('请选择有效的辅助图形。');
  const items = snapshot.auxiliaries ??= [];
  const item = validateAuxiliary({
    id: randomUUID(), displayCode: nextCode(snapshot, 'auxiliary', 'A', items), kind,
    ...fieldSubset(input, auxiliaryFields[kind]),
  });
  const points = kind === 'rect' ? item.cornersGrid : auxiliaryFields[kind].filter(key => key.endsWith('Grid'))
    .map(key => item[key]);
  if (points.some(point => !inMap(point, map))) invalid('辅助图形的定点须在底图内。');
  if (kind === 'rect') {
    const error = polygonError(points, map);
    if (error) invalid(error);
  }
  items.push(item);
}

function normalizeRegions(previous, next, affected, map) {
  const active = next.shelves.filter(shelf => shelf.lifecycle === 'active');
  const members = new Map(next.regions.map(region => [region.id, []]));
  for (const shelf of active) members.get(shelf.regionId)?.push(shelf);
  for (const [index, region] of next.regions.entries()) {
    region.order = index;
    if (!region.prefixCustom) region.prefix = (index + 1) + '区';
  }
  if (affected.size && next.regions.length) {
    // Rebuild affected auto boundaries together so reassignment compares both
    // new tight hulls. Unchanged and manually drawn boundaries stay in place.
    // Numbering is validated against the full membership after this partial geometry pass.
    const regions = next.regions.map(region => ({
      ...defaultRule, id: region.id, displayCode: region.displayCode, prefix: region.prefix, prefixCustom: region.prefixCustom,
      corners: region.boundaryGrid, rev: region.revision,
      shelfIds: affected.has(region.id) && region.boundaryMode !== 'manual'
        ? members.get(region.id).map(shelf => shelf.id) : [],
    }));
    const planned = planRegionMutation({
      regions, shelves: active.map(shelf => shelfAsGeometry(shelf)), map, action: { type: 'geometry' },
    });
    if (!planned.ok) invalid(planned.error);
    const plannedBoundaries = new Map(planned.regions.map(region => [region.id, region.corners]));
    for (const region of next.regions) region.boundaryGrid = plannedBoundaries.get(region.id);
  }
  const oldRegions = new Map(previous.regions.map(region => [region.id, region]));
  for (const region of next.regions) {
    const boundaryError = polygonError(region.boundaryGrid, map);
    if (boundaryError) invalid(boundaryError, region.id);
    const outside = members.get(region.id).find(shelf =>
      !shelf.cornersGrid.every(point => hitQuad(point, region.boundaryGrid)));
    if (outside) invalid('书架角点超出归属区域。', outside.id);
    const old = oldRegions.get(region.id);
    if (old && !equal(old, region)) region.revision = old.revision + 1;
  }
  if (!affected.size) {
    const [conflict] = findRegionShelfConflicts(next.regions, active);
    if (conflict) invalid(regionShelfConflictMessage(conflict), conflict.shelf.id);
  }
}

export function evaluateDraftCommand(state, command) {
  if (!draftCommandKinds.has(command.kind)) invalid('未知的草稿命令。');
  const snapshot = structuredClone(state.snapshot);
  const map = mapMetrics(state.parse);
  const affectedRegions = new Set();
  const transferSources = new Set();
  const issues = [];
  let layout;
  let numberingChanges;
  const shelvesById = new Map(snapshot.shelves.map(shelf => [shelf.id, shelf]));
  const regionsById = new Map(snapshot.regions.map(region => [region.id, region]));

  function regionFor(id) {
    const region = regionsById.get(id);
    if (!region) invalid('请选择有效的区域。', id);
    return region;
  }

  function shelfFor(id, lifecycle = 'active') {
    const shelf = shelvesById.get(id);
    if (!shelf || shelf.lifecycle !== lifecycle) invalid('书架已不存在或状态已变化。', id);
    return shelf;
  }

  function shelfList(ids = command.shelfIds ?? [command.shelfId]) {
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) invalid('请重新选择书架。');
    return ids.map(id => shelfFor(id));
  }

  function move(shelf, regionId) {
    if (regionId !== null) regionFor(regionId);
    if (shelf.regionId === regionId) return;
    if (shelf.regionId !== null) {
      affectedRegions.add(shelf.regionId);
      if (regionId !== null && shelf.lifecycle === 'active') transferSources.add(shelf.regionId);
    }
    if (regionId !== null) affectedRegions.add(regionId);
    shelf.regionId = regionId;
  }

  function updateGeometry(shelf, corners) {
    if (equal(shelf.cornersGrid, corners)) return;
    geometry(shelf, corners, map);
    if (shelf.regionId !== null) affectedRegions.add(shelf.regionId);
  }

  function create(input, winding = -1) {
    const shelf = {
      id: randomUUID(), displayCode: nextCode(snapshot, 'manualShelf', 'M', snapshot.shelves),
      regionId: null, lifecycle: 'active', businessCode: null, faceConfig: null,
      reviewState: 'pending', axis: 0, source: { kind: 'manual' },
    };
    if (input.faceMode !== undefined) {
      if (!SHELF_FACE_MODES.includes(input.faceMode)) invalid('请选择有效的书架面类型。', shelf.id);
      shelf.faceMode = input.faceMode;
    }
    geometry(shelf, input.cornersGrid, map, winding);
    if (input.regionId != null) move(shelf, input.regionId);
    snapshot.shelves.push(shelf);
    shelvesById.set(shelf.id, shelf);
    return shelf;
  }

  function assignRegion(region, ids) {
    const selected = new Set(shelfList(ids).map(shelf => shelf.id));
    for (const shelf of snapshot.shelves) {
      if (shelf.lifecycle !== 'active') continue;
      if (selected.has(shelf.id)) move(shelf, region.id);
      else if (shelf.regionId === region.id) move(shelf, null);
    }
  }

  function assignBoundaryMembers(region) {
    for (const shelf of snapshot.shelves) {
      if (shelf.lifecycle !== 'active') continue;
      if (shelf.cornersGrid.every(point => hitQuad(point, region.boundaryGrid))) move(shelf, region.id);
      else if (shelf.regionId === region.id) move(shelf, null);
    }
  }

  function restoreRegionId(previousId) {
    if (Object.hasOwn(command, 'regionId')) return command.regionId;
    return regionsById.has(previousId) ? previousId : null;
  }

  function updateRegionFields(region, creating) {
    if (Object.hasOwn(command, 'name')) region.name = requiredText(command.name, '请输入区域名称。');
    if (Object.hasOwn(command, 'prefix')) {
      region.prefix = requiredText(command.prefix, '请输入区域前缀。');
      region.prefixCustom = true;
    }
    if (Object.hasOwn(command, 'prefixCustom')) region.prefixCustom = command.prefixCustom;
    updateRegionRule(region, command.rule, creating);
    if (region.rule.defaultFaceConfig !== undefined) checkFaceConfig(region.rule.defaultFaceConfig, null, region.id);
    if (Object.hasOwn(command, 'boundaryGrid')) {
      const error = polygonError(command.boundaryGrid, map);
      if (error) invalid(error, region.id);
      region.boundaryGrid = twiceArea(command.boundaryGrid) > 0
        ? command.boundaryGrid.toReversed() : command.boundaryGrid;
      region.boundaryMode = 'manual';
    }
    if (Object.hasOwn(command, 'shelfIds')) {
      if (!Array.isArray(command.shelfIds)) invalid('区域书架选择无效。');
      if (command.shelfIds.length) assignRegion(region, command.shelfIds);
      else for (const shelf of snapshot.shelves.filter(shelf => shelf.regionId === region.id)) move(shelf, null);
    }
  }

  function checkRestoreOverlap(shelf, excluded = new Set()) {
    const conflict = snapshot.shelves.find(other => other.id !== shelf.id && other.lifecycle === 'active' &&
      !excluded.has(other.id) && polygonsOverlap(shelf.cornersGrid, other.cornersGrid));
    if (conflict) invalid('恢复位置与书架 ' + conflict.displayCode + ' 重叠。', shelf.id);
  }

  function applySectionGeometry(shelf, change) {
    updateGeometry(shelf, change.cornersGrid);
    applyFaceConfig(shelf, change.faceConfig, false);
    changeRackNumber(shelf, change.rackNumber);
  }

  function removeSection(shelf) {
    const { targetColumn, keepNumbers } = command;
    if (keepNumbers !== undefined && typeof keepNumbers !== 'boolean') invalid('是否保留节序号须为布尔值。', shelf.id);
    const label = shelfLabels(snapshot, map).get(shelf.id);
    const change = planRemoveSection({ shelf, label, targetColumn, keepNumbers, map });
    if (change.error) invalid(change.error, shelf.id);
    applySectionGeometry(shelf, change.primary);
    if (change.mode === 'split') {
      const secondary = create({ ...change.secondary, regionId: shelf.regionId, faceMode: shelf.faceMode },
        Math.sign(twiceArea(shelf.cornersGrid)));
      applySectionGeometry(secondary, change.secondary);
    }
  }

  function padSection(shelf) {
    const { side, mergeAdjacent } = command;
    if (mergeAdjacent !== undefined && typeof mergeAdjacent !== 'boolean') invalid('是否合并书架须为布尔值。', shelf.id);
    const labels = shelfLabels(snapshot, map);
    const peers = snapshot.shelves.filter(peer => peer.lifecycle === 'active' &&
      peer.id !== shelf.id && peer.regionId === shelf.regionId)
      .map(peer => ({ shelf: peer, label: labels.get(peer.id) }));
    const change = planPadSection({ shelf, label: labels.get(shelf.id), side, mergeAdjacent, peers, map });
    if (change.error) invalid(change.error, shelf.id);
    const conflict = snapshot.shelves.find(peer => peer.lifecycle === 'active' &&
      peer.id !== shelf.id && peer.id !== change.mergedPeerId && polygonsOverlap(change.cornersGrid, peer.cornersGrid));
    if (conflict) invalid('补节后的书架与 ' + conflict.displayCode + ' 重叠。', shelf.id);
    if (change.mergedPeerId) {
      const peer = shelfFor(change.mergedPeerId);
      const { cornersGrid, axis, faceConfig, rackNumber = null, reviewState, faceMode } = shelf;
      peer.restore = {
        regionId: peer.regionId,
        mainGeometry: { cornersGrid, axis, faceConfig, rackNumber, reviewState, ...(faceMode === undefined ? {} : { faceMode }) },
        mergedCornersGrid: change.cornersGrid, mergedFaceConfig: change.faceConfig, mergedRackNumber: change.rackNumber,
        mergedFaceMode: normalizeFaceMode(faceMode),
      };
      peer.lifecycle = 'merged';
      peer.mergedIntoId = shelf.id;
      move(peer, null);
    }
    applySectionGeometry(shelf, change);
  }

  function transformGeometry(items, calibrate = false) {
    const selected = shelfList(Array.isArray(items) ? Array.from(items, item => item?.shelfId) : null);
    const labels = calibrate && items.some(item => item.columns !== undefined) ? shelfLabels(snapshot, map) : null;
    for (const [index, shelf] of selected.entries()) {
      const item = items[index];
      const axis = shelf.axis;
      updateGeometry(shelf, item.cornersGrid);
      if (calibrate && shelf.axis !== axis) invalid('校准会调换书架长边与短边，请调整校准选项。', shelf.id);
      if (calibrate && item.columns !== undefined) {
        updateShelfColumns(shelf, { columns: item.columns }, labels.get(shelf.id), regionsById.get(shelf.regionId));
      }
    }
    const selectedIds = new Set(selected.map(shelf => shelf.id));
    const peers = snapshot.shelves.filter(shelf => shelf.lifecycle === 'active' && !selectedIds.has(shelf.id));
    for (const [index, shelf] of selected.entries()) {
      const overlaps = peer => polygonsOverlap(shelf.cornersGrid, peer.cornersGrid);
      if (selected.slice(0, index).some(overlaps)) invalid('变换后的所选书架相互重叠。', shelf.id);
      const conflict = peers.find(overlaps);
      if (conflict) issues.push({ code: 'OVERLAP_UNSELECTED', severity: 'warning', objectId: shelf.id,
        message: '变换后的书架与未选书架 ' + conflict.displayCode + ' 重叠，请核对。' });
    }
  }

  function duplicateShelf(shelf) {
    const change = planShelfDuplicate({ shelf, snapshot, map });
    if (change.error) invalid(change.error, shelf.id);
    const region = regionsById.get(shelf.regionId);
    if (region?.boundaryMode === 'manual' && !change.cornersGrid.every(point => hitQuad(point, region.boundaryGrid))) {
      invalid('复制位置超出手绘区域 ' + region.displayCode + '，请先调整区域边界。', shelf.id);
    }
    const copy = create({ cornersGrid: change.cornersGrid, regionId: shelf.regionId, faceMode: shelf.faceMode });
    copy.rackNumber = null;
    if (change.faceConfig) applyFaceConfig(copy, change.faceConfig, false);
  }

  switch (command.kind) {
    case 'shelf.create':
      create(command);
      break;
    case 'shelf.createBatch': {
      if (!Array.isArray(command.shelves) || !command.shelves.length) invalid('没有可创建的书架。');
      const created = command.shelves.map(input => create(input));
      for (const [index, shelf] of created.entries()) {
        if (created.slice(0, index).some(other => polygonsOverlap(shelf.cornersGrid, other.cornersGrid))) {
          invalid('批量创建的书架相互重叠。', shelf.id);
        }
      }
      break;
    }
    case 'shelf.updateGeometry':
      updateGeometry(shelfFor(command.shelfId), command.cornersGrid);
      break;
    case 'shelf.removeSection':
      removeSection(shelfFor(command.shelfId));
      break;
    case 'shelf.padSection':
      padSection(shelfFor(command.shelfId));
      break;
    case 'shelf.transformGeometry':
      transformGeometry(command.items);
      break;
    case 'shelf.calibrate':
      transformGeometry(command.items, true);
      break;
    case 'shelf.duplicate':
      duplicateShelf(shelfFor(command.shelfId));
      break;
    case 'shelf.applyLayout':
    case 'region.applyLayout': {
      const selected = command.shelfIds?.length ? shelfList() : [];
      const newShelves = command.newShelves ?? [];
      if (!Array.isArray(newShelves)) invalid('新建书架参数无效。');
      const aliases = new Map();
      for (const item of newShelves) {
        const shelf = create(item);
        if (item.id) aliases.set(item.id, shelf.id);
        selected.push(shelf);
      }
      const region = command.regionId ? regionFor(command.regionId) : null;
      if (command.kind === 'region.applyLayout' && !region) invalid('请选择要排布的区域。');
      if (region && !selected.length) selected.push(...snapshot.shelves.filter(shelf => shelf.regionId === region.id &&
        shelf.lifecycle === 'active'));
      const selectedIds = new Set(selected.map(shelf => shelf.id));
      layout = layoutShelves({
        selected: selected.map(shelf => shelfAsGeometry(shelf)),
        unselected: snapshot.shelves.filter(shelf => shelf.lifecycle === 'active' && !selectedIds.has(shelf.id))
          .map(shelf => shelfAsGeometry(shelf)),
        baseId: aliases.get(command.baseId) ?? command.baseId,
        map, region: region?.boundaryGrid, options: command.options,
      });
      if (!layout.ok) invalid(layout.errors[0]?.message ?? '排布无法应用。', layout.errors[0]?.ids[0]);
      for (const row of layout.rows) updateGeometry(shelfFor(row.id), row.corners);
      for (const warning of layout.warnings) {
        issues.push({ code: 'OVERLAP_UNSELECTED', severity: 'warning', objectId: warning.ids[0], message: warning.message });
      }
      break;
    }
    case 'shelf.updateBusiness':
    case 'shelf.batchSet': {
      const selected = command.kind === 'shelf.updateBusiness' ? [shelfFor(command.shelfId)] : shelfList();
      for (const shelf of selected) {
        if (command.kind === 'shelf.updateBusiness') setShelfBusinessCode(shelf, command);
        if (Object.hasOwn(command, 'regionId')) move(shelf, command.regionId);
        if (Object.hasOwn(command, 'faceConfig')) applyFaceConfig(shelf, command.faceConfig, command.kind === 'shelf.batchSet');
        if (Object.hasOwn(command, 'rackNumber')) changeRackNumber(shelf, command.rackNumber);
      }
      if (Object.hasOwn(command, 'columns') || Object.hasOwn(command, 'startColumn')) {
        const labels = shelfLabels(snapshot, map);
        for (const shelf of selected) updateShelfColumns(shelf, command, labels.get(shelf.id), regionsById.get(shelf.regionId));
      }
      for (const shelf of selected) {
        if (Object.hasOwn(command, 'reviewState')) {
          if (!reviewStates.includes(command.reviewState)) invalid('无效的复核状态。');
          if (command.reviewState === 'reviewed') ensureReviewed(shelf, map);
          else shelf.reviewState = 'pending';
        }
        if (Object.hasOwn(command, 'faceMode')) setFaceMode(shelf, command.faceMode);
      }
      break;
    }
    case 'shelf.review':
      for (const shelf of shelfList()) ensureReviewed(shelf, map);
      break;
    case 'shelf.delete':
      for (const shelf of shelfList()) {
        shelf.restore = { regionId: shelf.regionId };
        move(shelf, null);
        shelf.lifecycle = 'deleted';
      }
      break;
    case 'shelf.restore': {
      const shelf = shelfFor(command.shelfId, 'deleted');
      checkRestoreOverlap(shelf);
      shelf.lifecycle = 'active';
      move(shelf, restoreRegionId(shelf.restore?.regionId));
      delete shelf.restore;
      break;
    }
    case 'shelf.purge':
      purgeShelves(snapshot, [shelfFor(command.shelfId, 'deleted')]);
      break;
    case 'shelf.clearDeleted':
      purgeShelves(snapshot, snapshot.shelves.filter(shelf => shelf.lifecycle === 'deleted'));
      break;
    case 'shelf.merge': {
      const selected = shelfList();
      const main = selected.find(shelf => shelf.id === (command.mainShelfId ?? command.shelfId));
      if (selected.length !== 2 || !main) invalid('合并须选择两架并明确主架。');
      const source = selected.find(shelf => shelf !== main);
      const corners = mergedCorners(shelfAsGeometry(main), shelfAsGeometry(source), map);
      if (!corners) invalid('无法合出符合地图边界的书架。', main.id);
      const mergedAxis = shelfGeometry(corners, map.resX, map.resY, main.axis).axis;
      if (main.faceConfig && main.faceConfig.edge % 2 !== mergedAxis) {
        invalid('合并会改变主架长边，无法保留现有 A/B 面配置。', main.id);
      }
      source.restore = {
        regionId: source.regionId, mainGeometry: {
          cornersGrid: main.cornersGrid, axis: main.axis, faceConfig: main.faceConfig, reviewState: main.reviewState,
          ...(main.faceMode === undefined ? {} : { faceMode: main.faceMode }),
        },
        mergedCornersGrid: corners, mergedFaceMode: normalizeFaceMode(main.faceMode),
      };
      source.lifecycle = 'merged';
      source.mergedIntoId = main.id;
      move(source, null);
      updateGeometry(main, corners);
      main.reviewState = 'pending';
      break;
    }
    case 'shelf.unmerge': {
      const source = shelfFor(command.shelfId, 'merged');
      const main = shelfFor(source.mergedIntoId);
      const restore = source.restore;
      const mergedFaceConfig = restore && Object.hasOwn(restore, 'mergedFaceConfig')
        ? restore.mergedFaceConfig : restore?.mainGeometry?.faceConfig;
      if (!restore?.mainGeometry || !equal(restore.mergedCornersGrid, main.cornersGrid) ||
          !equal(mergedFaceConfig, main.faceConfig) || (Object.hasOwn(restore, 'mergedRackNumber') &&
            restore.mergedRackNumber !== (main.rackNumber ?? null)) ||
          (restore.mergedFaceMode !== undefined && restore.mergedFaceMode !== normalizeFaceMode(main.faceMode))) {
        invalid('主架四角、架号或 A/B 面已变更，无法直接恢复合并前的两架。', main.id);
      }
      const excluded = new Set([source.id, main.id]);
      checkRestoreOverlap(source, excluded);
      const activeMain = { ...main, ...restore.mainGeometry };
      checkRestoreOverlap(activeMain, excluded);
      Object.assign(main, restore.mainGeometry);
      affectedRegions.add(main.regionId);
      source.lifecycle = 'active';
      delete source.mergedIntoId;
      delete source.restore;
      move(source, restoreRegionId(restore.regionId));
      break;
    }
    case 'region.create':
    case 'region.update': {
      const creating = command.kind === 'region.create';
      const region = creating ? newRegion(snapshot) : regionFor(command.regionId);
      if (creating) {
        snapshot.regions.push(region);
        regionsById.set(region.id, region);
        affectedRegions.add(region.id);
      }
      updateRegionFields(region, creating);
      if (Object.hasOwn(command, 'boundaryGrid') && !Object.hasOwn(command, 'shelfIds')) assignBoundaryMembers(region);
      break;
    }
    case 'region.updateBusinessCode':
      setRegionBusinessCode(snapshot, regionFor(command.regionId), shelvesById, command, map);
      break;
    case 'region.regroup':
      regroupRegions(snapshot, map, affectedRegions);
      break;
    case 'region.remove': {
      const region = regionFor(command.regionId);
      for (const shelf of snapshot.shelves.filter(shelf => shelf.regionId === region.id)) move(shelf, null);
      snapshot.regions = snapshot.regions.filter(candidate => candidate !== region);
      break;
    }
    case 'region.reorder': {
      if (Array.isArray(command.regionIds)) {
        if (command.regionIds.length !== snapshot.regions.length ||
          new Set(command.regionIds).size !== command.regionIds.length) invalid('区域顺序须包含每个区域一次。');
        snapshot.regions = command.regionIds.map(regionFor);
      } else {
        const from = snapshot.regions.indexOf(regionFor(command.regionId));
        const to = from + command.delta;
        if (![-1, 1].includes(command.delta) || to < 0 || to >= snapshot.regions.length) invalid('区域已在顺序边界。');
        [snapshot.regions[from], snapshot.regions[to]] = [snapshot.regions[to], snapshot.regions[from]];
      }
      break;
    }
    case 'auxiliary.create':
      createAuxiliary(snapshot, command.auxiliary, map);
      break;
    case 'auxiliary.delete': {
      const items = snapshot.auxiliaries ?? [];
      const index = items.findIndex(item => item.id === command.auxiliaryId);
      if (index === -1) invalid('辅助图形已不存在。', command.auxiliaryId);
      items.splice(index, 1);
      break;
    }
    case 'auxiliary.clear':
      if (!snapshot.auxiliaries?.length) invalid('没有可清理的辅助图形。');
      snapshot.auxiliaries = [];
      break;
  }

  removeEmptiedTransferSources(snapshot, transferSources);
  detachBrokenContinuations(snapshot, state.snapshot, map);
  normalizeRegions(state.snapshot, snapshot, affectedRegions, map);
  checkBusinessCodes(snapshot, map);
  validateSnapshot(snapshot);
  if (command.kind.startsWith('region.') || nameAffectingShelfCommands.has(command.kind)) checkFormalNames(snapshot, map);
  if (command.kind.startsWith('region.') || affectedRegions.size ||
      ['businessCode', 'businessCodeScheme', 'faceMode'].some(key => Object.hasOwn(command, key))) {
    numberingChanges = numberingDiff(state.snapshot, snapshot, map);
  }
  return {
    state: { ...state, snapshot }, issues,
    ...(layout ? { layout } : {}),
    ...(numberingChanges ? { numberingChanges } : {}),
  };
}
