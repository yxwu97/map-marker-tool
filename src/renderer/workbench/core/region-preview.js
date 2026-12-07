import { element } from './dom.js';

function countRegionMembers(shelves) {
  const counts = new Map();
  for (const { lifecycle, regionId } of shelves.values()) {
    if (lifecycle === 'active' && regionId != null) counts.set(regionId, (counts.get(regionId) ?? 0) + 1);
  }
  return counts;
}

export function regionPreviewRows(snapshot, changed, includeUnchanged = false) {
  const before = new Map(snapshot.regions.map(region => [region.id, region]));
  const after = new Map(before);
  const shelfBefore = new Map(snapshot.shelves.map(shelf => [shelf.id, shelf]));
  const shelfAfter = new Map(shelfBefore);
  const affected = new Set();
  for (const region of changed.regions ?? []) {
    after.set(region.id, region);
    affected.add(region.id);
  }
  for (const id of changed.removedRegionIds ?? []) {
    after.delete(id);
    affected.add(id);
  }
  const recordMembership = (id, next) => {
    const previous = shelfBefore.get(id);
    const previousRegion = previous?.lifecycle === 'active' ? previous.regionId : null;
    const nextRegion = next?.lifecycle === 'active' ? next.regionId : null;
    if (previousRegion !== nextRegion) {
      if (previousRegion) affected.add(previousRegion);
      if (nextRegion) affected.add(nextRegion);
    }
    if (next) shelfAfter.set(id, next);
    else shelfAfter.delete(id);
  };
  for (const shelf of changed.shelves ?? []) recordMembership(shelf.id, shelf);
  for (const id of changed.removedShelfIds ?? []) recordMembership(id, null);
  const beforeCounts = countRegionMembers(shelfBefore);
  const afterCounts = countRegionMembers(shelfAfter);
  return [...new Set([...after.keys(), ...before.keys()])].flatMap(id => {
    if (!includeUnchanged && !affected.has(id)) return [];
    const previous = before.get(id);
    const next = after.get(id);
    return [{
      region: next ?? previous,
      action: previous && next ? '沿用' : next ? '新建' : '删除',
      beforeCount: beforeCounts.get(id) ?? 0,
      afterCount: afterCounts.get(id) ?? 0,
    }];
  });
}

export function regionPreviewList(snapshot, changed, includeUnchanged) {
  const rows = regionPreviewRows(snapshot, changed, includeUnchanged);
  if (!rows.length) return null;
  return element('ul', { className: 'preview-list', 'aria-label': '区域变化' },
    rows.map(({ action, region, beforeCount, afterCount }) => element('li', {},
      element('strong', {}, `${action} · ${region.displayCode} ${region.name}`),
      element('div', {}, `成员 ${beforeCount} 架 → ${afterCount} 架`))));
}
