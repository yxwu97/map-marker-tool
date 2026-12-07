import {
  computeRegionalNumbering, estimateShelfColumns, facePointIndices, pointNames, regionalShelfNaming,
} from './regions.js';
import { positiveInteger, shelfGeometry } from './geometry.js';
import { describeShelfBusinessCodes, normalizeFaceMode } from './business-code.js';

export function shelfAsGeometry(shelf, defaultFaceConfig = null) {
  return {
    ...shelf,
    corners: shelf.cornersGrid,
    // Imported edits can explicitly clear a name. An ordinary empty config
    // inherits the region's default when one has been set.
    naming: shelf.faceConfig ?? (shelf.source?.namingCleared ? null : defaultFaceConfig),
    tieBreakKey: shelf.source?.legacyId ?? shelf.displayCode,
  };
}

export function snapshotGeometry(snapshot) {
  const membersByRegion = new Map(snapshot.regions.map(region => [region.id, []]));
  const regionsById = new Map(snapshot.regions.map(region => [region.id, region]));
  const shelves = snapshot.shelves.filter(shelf => shelf.lifecycle === 'active').map(shelf => {
    membersByRegion.get(shelf.regionId)?.push(shelf.id);
    return shelfAsGeometry(shelf, regionsById.get(shelf.regionId)?.rule.defaultFaceConfig);
  });
  const regions = snapshot.regions.slice().sort((a, b) => a.order - b.order).map(region => ({
    ...region.rule,
    continueFromRegionId: region.rule.continueFromRegionId ?? null,
    id: region.id,
    displayCode: region.displayCode,
    prefix: region.prefix,
    prefixCustom: region.prefixCustom,
    corners: region.boundaryGrid,
    rev: region.revision,
    shelfIds: membersByRegion.get(region.id),
  }));
  return { shelves, regions };
}

function describeShelf(shelf, regional, map) {
  const { corners } = shelf;
  const rack = regional?.rack ?? (positiveInteger(shelf.rackNumber) ? shelf.rackNumber : null);
  const naming = regional || rack !== null
    ? regionalShelfNaming(shelf, regional?.direction, map, regional?.rule) : null;
  const rackCode = regional?.rackCode ?? (rack === null ? null : rack + '架');
  const backupCode = rackCode || shelf.displayCode || shelf.id;
  const names = pointNames(corners, naming, rackCode, map);
  const indices = naming ? facePointIndices(corners, naming, map) : [0, 1, 2, 3];
  const nodes = corners.map((point, cornerIndex) => ({
    cornerIndex,
    displayName: names[cornerIndex] || backupCode + '-P' + (cornerIndex + 1),
    gridXY: point.slice(),
    formal: Boolean(names[cornerIndex]),
  }));
  return { naming, indices, nodes, rack, rackCode };
}

function describeShelfLabel(shelf, regional, map) {
  const { naming, indices, nodes, rack, rackCode } = describeShelf(shelf, regional, map);
  const { length } = shelfGeometry(shelf.corners, map.resX, map.resY, shelf.axis);
  const corners = nodes.map(node => {
    const slot = indices.indexOf(node.cornerIndex);
    return {
      ...node,
      face: naming ? (slot < 2 ? 'A' : 'B') : null,
      end: naming ? (slot % 2 ? 'E' : 'S') : null,
    };
  });
  const label = {
    shelfId: shelf.id,
    regionId: regional?.regionId ?? null,
    rack,
    rackLocked: positiveInteger(shelf.rackNumber),
    rackCode,
    aEdge: naming?.edge ?? null,
    aColumns: positiveInteger(naming?.a) ? naming.a : null,
    bColumns: positiveInteger(naming?.b) ? naming.b : null,
    startColumn: naming?.startColumn ?? 1,
    startCornerIndex: indices[0],
    columnAligned: naming?.columnAligned === true,
    estimatedColumns: estimateShelfColumns(length),
    columnsConfirmed: corners.every(corner => corner.formal),
    corners,
    faceMode: normalizeFaceMode(shelf.faceMode),
  };
  return { ...label, business: describeShelfBusinessCodes(shelf, label) };
}

export function describeShelfLabels(regions, shelves, map) {
  const numbering = computeRegionalNumbering(regions, shelves, map);
  if (!numbering.ok) return { ok: false, error: numbering.error };
  const byShelf = new Map(shelves.map(shelf =>
    [shelf.id, describeShelfLabel(shelf, numbering.byShelf.get(shelf.id), map)]));
  return { ok: true, error: '', byShelf, byRegion: numbering.byRegion };
}

export function describeShelfNodes(regions, shelves, map) {
  const numbering = computeRegionalNumbering(regions, shelves, map);
  if (!numbering.ok) return { ok: false, error: numbering.error };
  const shelvesById = new Map(shelves.map(shelf => [shelf.id, shelf]));
  const ids = [...regions.flatMap(region => numbering.byRegion.get(region.id).shelfIds),
    ...numbering.unassignedIds];
  const described = ids.map(shelfId => {
    const shelf = shelvesById.get(shelfId);
    const regional = numbering.byShelf.get(shelfId);
    const { indices, nodes } = describeShelf(shelf, regional, map);
    const group = numbering.byRegion.get(regional?.regionId)?.effectivePrefix ?? '未分配区域';
    return { shelfId, group, nodes: indices.map(index => nodes[index]) };
  });
  return { ok: true, error: '', shelves: described };
}

export function describeSnapshotNodes(snapshot, map) {
  const { regions, shelves } = snapshotGeometry(snapshot);
  return describeShelfNodes(regions, shelves, map);
}

export function findDuplicateFormalNodeNames(snapshot, map) {
  const described = describeSnapshotNodes(snapshot, map);
  if (!described.ok) return { ...described, duplicates: [] };
  const shelves = new Map(snapshot.shelves.map(shelf => [shelf.id, shelf]));
  const named = new Map();
  for (const { shelfId, group, nodes } of described.shelves) {
    for (const { displayName, formal } of nodes) {
      if (!formal) continue;
      if (!named.has(displayName)) named.set(displayName, { displayName, group, shelves: [] });
      named.get(displayName).shelves.push(shelves.get(shelfId));
    }
  }
  const duplicates = [...named.values()].filter(entry => entry.shelves.length > 1)
    .map(({ displayName, group, shelves: conflicts }) => ({
      displayName, group, shelfIds: conflicts.map(shelf => shelf.id),
      regionIds: conflicts.map(shelf => shelf.regionId),
      displayCodes: conflicts.map(shelf => shelf.displayCode),
    }));
  return { ok: !duplicates.length, duplicates };
}
