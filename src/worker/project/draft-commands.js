import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { AppError, ERROR_CODES, validateSnapshot } from '../../shared/contracts/index.js';
import { mapMetrics } from '../../shared/map/index.js';
import {
  describeSnapshotNodes, hitQuad, layoutShelves, mergedCorners, planRegionMutation, polygonError,
  polygonsOverlap, quadError, shelfAsGeometry, shelfGeometry, twiceArea,
} from '../../shared/annotations/index.js';

const defaultRule = Object.freeze({
  numberingMode: 'independent', startRack: 1, majorAxis: 'column',
  columnOrder: 'ltr', rowOrder: 'ttb', snake: false,
});
const reviewStates = ['pending', 'reviewed'];
const ruleKeys = [...Object.keys(defaultRule), 'defaultFaceConfig'];

export const DETECTOR_VERSION = '1.0.0';
export const requiredPreviewCommands = new Set([
  'shelf.applyLayout', 'shelf.createBatch', 'shelf.merge', 'shelf.restore', 'shelf.unmerge', 'region.applyLayout',
]);
export const draftCommandKinds = new Set([
  'shelf.create', 'shelf.createBatch', 'shelf.updateGeometry', 'shelf.applyLayout',
  'shelf.updateBusiness', 'shelf.batchSet', 'shelf.review', 'shelf.delete', 'shelf.restore',
  'shelf.merge', 'shelf.unmerge', 'region.create', 'region.update', 'region.remove',
  'region.applyLayout', 'region.reorder',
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
    shelves, regions, numberingCounters: { manualShelf: 0, region: regions.length },
  });
}

function geometry(shelf, corners, map) {
  const winding = shelf.cornersGrid ? Math.sign(twiceArea(shelf.cornersGrid)) : -1;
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
  if (!config || !Number.isInteger(config.edge) || config.edge < 0 || config.edge > 3 ||
      (axis !== null && config.edge % 2 !== axis) ||
      (config.start !== undefined && ![config.edge, (config.edge + 1) % 4].includes(config.start)) ||
      ![config.a, config.b].every(value => Number.isSafeInteger(value) && value > 0)) {
    invalid('请选择有效的 A 面长边、起点和正整数列数。', objectId);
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
    const regions = next.regions.map(region => ({
      ...region.rule, id: region.id, prefix: region.prefix, prefixCustom: region.prefixCustom,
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
  for (const [index, region] of next.regions.entries()) {
    const boundaryError = polygonError(region.boundaryGrid, map);
    if (boundaryError) invalid(boundaryError, region.id);
    if (next.regions.slice(0, index).some(other => polygonsOverlap(region.boundaryGrid, other.boundaryGrid))) {
      invalid('区域边界相互重叠。', region.id);
    }
    const outside = members.get(region.id).find(shelf =>
      !shelf.cornersGrid.every(point => hitQuad(point, region.boundaryGrid)));
    if (outside) invalid('书架角点超出归属区域。', outside.id);
    const old = oldRegions.get(region.id);
    if (old && !equal(old, region)) region.revision = old.revision + 1;
  }
}

export function evaluateDraftCommand(state, command) {
  if (!draftCommandKinds.has(command.kind)) invalid('未知的草稿命令。');
  const snapshot = structuredClone(state.snapshot);
  const map = mapMetrics(state.parse);
  const affectedRegions = new Set();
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
    if (shelf.regionId !== null) affectedRegions.add(shelf.regionId);
    if (regionId !== null) affectedRegions.add(regionId);
    shelf.regionId = regionId;
  }

  function updateGeometry(shelf, corners) {
    if (equal(shelf.cornersGrid, corners)) return;
    geometry(shelf, corners, map);
    if (shelf.regionId !== null) affectedRegions.add(shelf.regionId);
  }

  function create(input) {
    const shelf = {
      id: randomUUID(), displayCode: nextCode(snapshot, 'manualShelf', 'M', snapshot.shelves),
      regionId: null, lifecycle: 'active', businessCode: null, faceConfig: null,
      reviewState: 'pending', axis: 0, source: { kind: 'manual' },
    };
    geometry(shelf, input.cornersGrid, map);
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

  function updateRegionFields(region) {
    if (Object.hasOwn(command, 'name')) region.name = requiredText(command.name, '请输入区域名称。');
    if (Object.hasOwn(command, 'prefix')) {
      region.prefix = requiredText(command.prefix, '请输入区域前缀。');
      region.prefixCustom = true;
    }
    if (Object.hasOwn(command, 'prefixCustom')) region.prefixCustom = command.prefixCustom;
    if (command.rule) region.rule = { ...region.rule, ...fieldSubset(command.rule, ruleKeys) };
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

  switch (command.kind) {
    case 'shelf.create':
      create(command);
      break;
    case 'shelf.createBatch': {
      if (!Array.isArray(command.shelves) || !command.shelves.length) invalid('没有可创建的书架。');
      const created = command.shelves.map(create);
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
        if (command.kind === 'shelf.updateBusiness' && Object.hasOwn(command, 'businessCode')) {
          if (command.businessCode !== null && typeof command.businessCode !== 'string') invalid('业务编号须为文字。');
          shelf.businessCode = command.businessCode?.trim() || null;
        }
        if (Object.hasOwn(command, 'regionId')) move(shelf, command.regionId);
        if (Object.hasOwn(command, 'faceConfig')) applyFaceConfig(shelf, command.faceConfig, command.kind === 'shelf.batchSet');
        if (Object.hasOwn(command, 'reviewState')) {
          if (!reviewStates.includes(command.reviewState)) invalid('无效的复核状态。');
          if (command.reviewState === 'reviewed') ensureReviewed(shelf, map);
          else shelf.reviewState = 'pending';
        }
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
      const regionId = Object.hasOwn(command, 'regionId') ? command.regionId : shelf.restore?.regionId ?? null;
      shelf.lifecycle = 'active';
      move(shelf, regionId);
      delete shelf.restore;
      break;
    }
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
        },
        mergedCornersGrid: corners,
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
      if (!source.restore?.mainGeometry || !equal(source.restore.mergedCornersGrid, main.cornersGrid) ||
          !equal(source.restore.mainGeometry.faceConfig, main.faceConfig)) {
        invalid('主架四角或 A/B 面已变更，无法直接恢复合并前的两架。', main.id);
      }
      const excluded = new Set([source.id, main.id]);
      checkRestoreOverlap(source, excluded);
      const restore = source.restore;
      const activeMain = { ...main, ...restore.mainGeometry };
      checkRestoreOverlap(activeMain, excluded);
      Object.assign(main, restore.mainGeometry);
      affectedRegions.add(main.regionId);
      source.lifecycle = 'active';
      delete source.mergedIntoId;
      delete source.restore;
      move(source, Object.hasOwn(command, 'regionId') ? command.regionId : restore.regionId);
      break;
    }
    case 'region.create': {
      const displayCode = nextCode(snapshot, 'region', 'R', snapshot.regions);
      const region = {
        id: randomUUID(), displayCode, name: '区域 ' + displayCode, prefixCustom: false,
        prefix: '', order: snapshot.regions.length, boundaryGrid: [], rule: { ...defaultRule },
        revision: 1, boundaryMode: 'auto',
      };
      snapshot.regions.push(region);
      regionsById.set(region.id, region);
      updateRegionFields(region);
      affectedRegions.add(region.id);
      break;
    }
    case 'region.update':
      updateRegionFields(regionFor(command.regionId));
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
  }

  normalizeRegions(state.snapshot, snapshot, affectedRegions, map);
  validateSnapshot(snapshot);
  if (command.kind.startsWith('region.') || affectedRegions.size) {
    const numbering = describeSnapshotNodes(snapshot, map);
    if (!numbering.ok) invalid(numbering.error);
    const prior = describeSnapshotNodes(state.snapshot, map);
    const nameGroups = result => result.ok ? new Map(result.shelves.map(({ shelfId, group, nodes }) => [
      shelfId, { group, displayNames: nodes.map(node => node.displayName) },
    ])) : new Map();
    const before = nameGroups(prior);
    const after = nameGroups(numbering);
    numberingChanges = [];
    for (const shelfId of new Set([...before.keys(), ...after.keys()])) {
      const old = before.get(shelfId) ?? null;
      const next = after.get(shelfId) ?? null;
      if (!equal(old, next)) numberingChanges.push({ shelfId, before: old, after: next });
    }
  }
  return {
    state: { ...state, snapshot }, issues,
    ...(layout ? { layout } : {}),
    ...(numberingChanges ? { numberingChanges } : {}),
  };
}
