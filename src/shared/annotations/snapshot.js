import {
  computeRegionalNumbering, facePointIndices, pointNames, regionalShelfNaming,
} from './regions.js';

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

export function describeShelfNodes(regions, shelves, map) {
  const numbering = computeRegionalNumbering(regions, shelves, map);
  if (!numbering.ok) return { ok: false, error: numbering.error };
  const prefixes = new Map(regions.map(region => [region.id, region.prefix]));
  const shelvesById = new Map(shelves.map(shelf => [shelf.id, shelf]));
  const ids = [...regions.flatMap(region => numbering.byRegion.get(region.id).shelfIds),
    ...numbering.unassignedIds];
  const described = ids.map(shelfId => {
    const shelf = shelvesById.get(shelfId);
    const regional = numbering.byShelf.get(shelfId);
    const naming = regionalShelfNaming(shelf, regional?.direction, map);
    const { corners } = shelf;
    const rackCode = regional?.rackCode;
    const names = pointNames(corners, naming, rackCode, map);
    const indices = naming ? facePointIndices(corners, naming, map) : [0, 1, 2, 3];
    const group = prefixes.get(regional?.regionId) ?? '未分配区域';
    const nodes = indices.map(cornerIndex => ({
      cornerIndex,
      displayName: names[cornerIndex] || (rackCode || shelf.displayCode || shelfId) + '-P' + (cornerIndex + 1),
      gridXY: corners[cornerIndex].slice(),
      formal: Boolean(names[cornerIndex]),
    }));
    return { shelfId, group, nodes };
  });
  return { ok: true, error: '', shelves: described };
}

export function describeSnapshotNodes(snapshot, map) {
  const { regions, shelves } = snapshotGeometry(snapshot);
  return describeShelfNodes(regions, shelves, map);
}
