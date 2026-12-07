import { hitQuad, minimumShelfTurn, polygonsOverlap, shelfGeometry } from './geometry.js';

const MIN_DEPTH = .38;
const MAX_DEPTH = .84;
const MIN_PITCH = .85;
const MAX_PITCH = 1.85;
const MARGIN = .08;
const NEIGHBOUR_REACH = 16;

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
}

function buckets(points, size) {
  const cells = new Map();
  const key = (x, y) => x + ',' + y;
  points.forEach(point => {
    const cell = key(Math.floor(point.x / size), Math.floor(point.y / size));
    if (!cells.has(cell)) cells.set(cell, []);
    cells.get(cell).push(point);
  });
  return (x, y, radius) => {
    const result = [];
    for (let iy = Math.floor((y - radius) / size); iy <= Math.floor((y + radius) / size); iy++) {
      for (let ix = Math.floor((x - radius) / size); ix <= Math.floor((x + radius) / size); ix++) {
        result.push(...(cells.get(key(ix, iy)) ?? []));
      }
    }
    return result;
  };
}

function axes(angle, map) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return {
    c, s,
    project: (x, y) => [x * c + y * s, -x * s + y * c],
    gridPoint: (u, v) => [(u * c - v * s) / map.resX, (u * s + v * c) / map.resY],
  };
}

function bands(items, position, span) {
  const result = [];
  for (const item of items.slice().sort((a, b) => position(a) - position(b))) {
    if (!result.length || position(item) - position(result.at(-1)[0]) > span) result.push([]);
    result.at(-1).push(item);
  }
  return result;
}

function compactPairs(points, near) {
  const pairs = [];
  const order = new Map(points.map((point, index) => [point, index]));
  for (const a of points) {
    for (const b of near(a.x, a.y, MAX_DEPTH)) {
      if (order.get(a) >= order.get(b)) continue;
      const dx = b.x - a.x, dy = b.y - a.y, depth = Math.hypot(dx, dy);
      if (depth < MIN_DEPTH || depth > MAX_DEPTH) continue;
      pairs.push({ id: pairs.length, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
        nx: dx / depth, ny: dy / depth, depth, a, b });
    }
  }
  return pairs;
}

function openAisles(map, { gridPoint }, lo, hi, sides, count, needed) {
  return sides.every(side => {
    let free = 0;
    for (let j = 0; j < count; j++) {
      const u = lo + (hi - lo) * (j + .5) / count;
      const [x, y] = gridPoint(u, side(u)).map(Math.round);
      if (x >= 0 && x < map.width && y >= 0 && y < map.height && map.grid[y * map.width + x] > 0) free++;
    }
    return free >= needed;
  });
}

function supportedPitch(track, nearby) {
  const gaps = track.slice(1).map((point, i) => point.u - track[i].u);
  const usual = gaps.filter(gap => gap <= 1.90);
  if (usual.length < 2) return;
  const pitch = median(usual);
  if (pitch < MIN_PITCH || pitch > MAX_PITCH) return;
  let bridged = false;
  for (const [i, gap] of gaps.entries()) {
    if (gap <= 1.90) {
      const min = i === 0 || i === gaps.length - 1 ? .60 : .72;
      if (gap < min * pitch || gap > 1.32 * pitch) return;
      continue;
    }
    if (bridged || Math.abs(gap / 2 - pitch) > .24 || !nearby(track[i], track[i + 1])) return;
    bridged = true;
  }
  return pitch;
}

function seedFrame(track) {
  const n = track.length;
  const x = track.reduce((sum, point) => sum + point.x, 0) / n;
  const y = track.reduce((sum, point) => sum + point.y, 0) / n;
  let xx = 0, yy = 0, xy = 0;
  for (const point of track) {
    xx += (point.x - x) ** 2;
    yy += (point.y - y) ** 2;
    xy += (point.x - x) * (point.y - y);
  }
  return { x, y, angle: Math.atan2(2 * xy, xx - yy) / 2 };
}

function fitSeed(track, nearPoints, map) {
  if (new Set(track.flatMap(({ a, b }) => [a, b])).size !== track.length * 2) return;
  const frame = seedFrame(track), axis = axes(frame.angle, map);
  const station = point => {
    const [u, v] = axis.project(point.x, point.y);
    return { ...point, u, v };
  };
  const stations = track.map(station).sort((a, b) => a.u - b.u);
  const [, center] = axis.project(frame.x, frame.y);
  const residual = Math.max(...stations.map(point => Math.abs(point.v - center)));
  if (residual > .19) return;
  const pitch = supportedPitch(stations, (a, b) => nearPoints((a.x + b.x) / 2, (a.y + b.y) / 2, .7)
    .map(station).some(p => Math.abs(p.u - (a.u + b.u) / 2) <= .22 &&
      Math.abs(Math.abs(p.v - (a.v + b.v) / 2) - (a.depth + b.depth) / 4) <= .14));
  if (!pitch) return;
  const echoes = track.flatMap(({ a, b }) => [...a.cells, ...b.cells]).map(i =>
    axis.project((i % map.width) * map.resX, Math.floor(i / map.width) * map.resY));
  const halfU = (Math.abs(axis.c) * map.resX + Math.abs(axis.s) * map.resY) / 2;
  const halfV = (Math.abs(axis.s) * map.resX + Math.abs(axis.c) * map.resY) / 2;
  const lo = Math.min(...echoes.map(p => p[0])) - halfU, hi = Math.max(...echoes.map(p => p[0])) + halfU;
  const bottom = Math.min(...echoes.map(p => p[1])) - halfV, top = Math.max(...echoes.map(p => p[1])) + halfV;
  if (!openAisles(map, axis, lo, hi, [() => bottom - .25, () => top + .25], 21, 15)) return;
  return { ...frame, track, pitch, residual, depth: median(track.map(p => p.depth)),
    corners: [[lo, top], [hi, top], [hi, bottom], [lo, bottom]].map(p => axis.gridPoint(...p)) };
}

function traceStations(a, b, distance, nearPairs, map) {
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  const { c, s, project } = axes(angle, map);
  const compatible = point => Math.abs(point.nx * c + point.ny * s) < .23 && Math.abs(point.depth - a.depth) < .17;
  if (!compatible(a) || !compatible(b)) return [];
  const nearby = new Set();
  for (let offset = -12; offset <= 12; offset += 1) {
    for (const p of nearPairs(a.x + offset * c, a.y + offset * s, .7)) nearby.add(p);
  }
  const stations = [...nearby].filter(compatible).map(p => {
    const [u, v] = project(p.x - a.x, p.y - a.y);
    return { p, u, v };
  }).filter(p => Math.abs(p.u) < 12 && Math.abs(p.v) < .19)
    .sort((p, q) => p.u - q.u || p.p.id - q.p.id);
  const picks = [];
  for (const station of stations) {
    const previous = picks.at(-1);
    if (!previous || station.u - previous.u >= .35) picks.push(station);
    else if (Math.abs(station.v) < Math.abs(previous.v)) picks[picks.length - 1] = station;
  }
  const tracks = [];
  let track = [];
  for (const [i, station] of picks.entries()) {
    const gap = i ? station.u - picks[i - 1].u : distance;
    if (gap < .82 || gap > 3.70) {
      tracks.push(track);
      track = [];
    }
    track.push(station.p);
  }
  tracks.push(track);
  return tracks.find(items => items.length >= 3 && items.includes(a) && items.includes(b)) ?? [];
}

function seedRows(pairs, nearby, map) {
  const nearPairs = buckets(pairs, MAX_PITCH);
  const tracks = new Map();
  for (const a of pairs) {
    for (const b of nearPairs(a.x, a.y, MAX_PITCH)) {
      if (a.id >= b.id) continue;
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (distance < MIN_PITCH || distance > MAX_PITCH) continue;
      const track = traceStations(a, b, distance, nearPairs, map);
      if (!track.length) continue;
      const key = track.map(p => p.id).sort((x, y) => x - y).join(',');
      if (!tracks.has(key)) tracks.set(key, fitSeed(track, nearby, map));
    }
  }
  const kept = [];
  for (const row of [...tracks.values()].filter(Boolean).sort((a, b) =>
    b.track.length - a.track.length || a.residual - b.residual)) {
    if (!kept.some(peer => polygonsOverlap(peer.corners, row.corners))) kept.push(row);
  }
  return kept;
}

function compatibleRows(a, b, map) {
  const turn = minimumShelfTurn(b.angle - a.angle);
  if (Math.abs(turn) > .13 || Math.abs(a.pitch - b.pitch) > .32 || Math.abs(a.depth - b.depth) > .18) return false;
  const axis = axes(a.angle + turn / 2, map);
  const [along, across] = axis.project(b.x - a.x, b.y - a.y);
  if (Math.abs(along) > 3 || Math.abs(across) < 1 || Math.abs(across) > NEIGHBOUR_REACH) return false;
  const shifts = a.track.flatMap(p => {
    const offsets = b.track.map(q => axis.project(q.x - p.x, q.y - p.y)[0]).sort((x, y) => Math.abs(x) - Math.abs(y));
    return Math.abs(offsets[0]) <= .55 ? [offsets[0]] : [];
  });
  return shifts.length >= 3 && shifts.filter(value => Math.abs(value - median(shifts)) <= .32).length >= 3;
}

function seedFamilies(seeds, map) {
  const near = buckets(seeds, NEIGHBOUR_REACH);
  const pending = new Set(seeds), families = [];
  for (const seed of seeds) {
    if (!pending.delete(seed)) continue;
    const family = [seed];
    for (const row of family) {
      for (const peer of near(row.x, row.y, NEIGHBOUR_REACH)) {
        if (!pending.has(peer) || !compatibleRows(row, peer, map)) continue;
        pending.delete(peer);
        family.push(peer);
      }
    }
    if (family.length >= 3) families.push(family);
  }
  return families;
}

function fitRails(seeds, axis) {
  const positions = seeds.flatMap((row, index) => row.track.map(p => {
    const [u, v] = axis.project(p.x, p.y);
    return { u, v, index };
  }));
  return bands(positions, p => p.u, .88).flatMap(band => {
    if (new Set(band.map(p => p.index)).size < 3) return [];
    const slopes = band.flatMap(p => band.filter(q => p.v - q.v > 3).map(q => (p.u - q.u) / (p.v - q.v)));
    const slope = slopes.length ? median(slopes) : 0;
    const intercept = median(band.map(p => p.u - slope * p.v));
    return [v => slope * v + intercept];
  });
}

function stationSlots(points, axis, rails, seeds) {
  const slots = rails.map(() => []);
  const across = seeds.map(row => axis.project(row.x, row.y)[1]);
  const low = Math.min(...across) - 4.5, high = Math.max(...across) + 4.5;
  for (const point of points) {
    const [u, v] = axis.project(point.x, point.y);
    if (v < low || v > high) continue;
    let index = -1, distance = .46;
    for (let i = 0; i < rails.length; i++) {
      const offset = Math.abs(u - rails[i](v));
      if (offset > distance) continue;
      index = i;
      distance = offset;
    }
    if (index >= 0) slots[index].push({ u, v, point });
  }
  return slots;
}

function familyPairs(slots, seedDepth) {
  const min = Math.max(MIN_DEPTH, seedDepth - .18), max = Math.min(MAX_DEPTH, seedDepth + .18);
  return slots.flatMap((slot, col) => {
    const sorted = slot.sort((a, b) => a.v - b.v);
    const pairs = [];
    for (const [i, a] of sorted.entries()) {
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j], depth = b.v - a.v;
        if (depth > max) break;
        if (depth < min || Math.abs(b.u - a.u) > .15) continue;
        pairs.push({ col, u: (a.u + b.u) / 2, v: (a.v + b.v) / 2, depth, points: [a.point, b.point] });
      }
    }
    return pairs;
  });
}

function supportedStations(band, rails, depth) {
  const picks = new Map();
  for (const pair of band) {
    const cost = Math.abs(pair.depth - depth) + .3 * Math.abs(pair.u - rails[pair.col](pair.v));
    if (!picks.has(pair.col) || picks.get(pair.col).cost > cost) picks.set(pair.col, { pair, cost });
  }
  return [...picks.values()].map(({ pair }) => pair).sort((a, b) => a.col - b.col);
}

function rowCenter(strong) {
  const u0 = median(strong.map(p => p.u));
  const slopes = strong.flatMap(p => strong.filter(q => p.u > q.u).map(q => (p.v - q.v) / (p.u - q.u)));
  const measured = median(slopes);
  const adjacent = strong.slice(1).flatMap((p, i) => {
    const q = strong[i];
    return p.col === q.col + 1 ? [(p.v - q.v) / (p.u - q.u)] : [];
  });
  const agree = strong.length >= 4 && adjacent.filter(slope => Math.abs(slope - measured) < .055).length >= 2;
  const slope = agree ? Math.max(-.055, Math.min(.055, .6 * measured)) : 0;
  const vc = median(strong.map(p => p.v - (p.u - u0) * slope));
  return { vc, center: u => vc + (u - u0) * slope };
}

function rowEvidence(strong, slots, rails, { vc, center }, depth, map) {
  return slots.map((slot, col) => {
    const pair = strong.find(p => p.col === col);
    const u = rails[col](vc);
    const matches = pair ? [] : slot.flatMap(p => {
      const across = Math.abs(Math.abs(p.v - center(p.u)) - depth / 2), along = Math.abs(p.u - u);
      return across <= .23 && along <= .46 ? [{ point: p.point, cost: across + .35 * along }] : [];
    }).sort((a, b) => a.cost - b.cost);
    const points = pair ? pair.points : matches.slice(0, 1).map(item => item.point);
    return { kind: pair ? 'paired' : points.length ? 'single' : 'missing',
      points: points.map(p => [p.x / map.resX, p.y / map.resY]) };
  });
}

const summaries = {
  paired: '两端都有双侧回波。',
  'single-end': '端部只有单侧回波，外框为预计范围。',
  'missing-end': '端部缺测，外框为预计范围。',
  staggered: '排内回波错位或跨度存疑，可编辑节点或核对后勾选确认。',
};

export function sparseLayoutEvidence(stations, staggered, source = 'layout') {
  const ends = [stations[0]?.kind, stations.at(-1)?.kind];
  const kind = staggered ? 'staggered' : ends.includes('missing') ? 'missing-end' :
    ends.includes('single') ? 'single-end' : 'paired';
  return { kind, summary: summaries[kind], stations, source };
}

function fitFamilyRow(strong, slots, rails, axis, depth, map) {
  if (strong.length < 2) return;
  const row = rowCenter(strong);
  const stations = rowEvidence(strong, slots, rails, row, depth, map);
  if (stations.filter(station => station.points.length).length < 3) return;
  const lo = rails[0](row.vc) - MARGIN, hi = rails.at(-1)(row.vc) + MARGIN;
  const side = (u, sign, margin) => row.center(u) + sign * (depth / 2 + margin);
  if (!openAisles(map, axis, lo, hi, [-1, 1].map(sign => u => side(u, sign, .33)), 25, 18)) return;
  const shifted = strong.slice(1).some((p, i) => p.col === strong[i].col + 1 && Math.abs(p.v - strong[i].v) > .28);
  const unobservedSpan = stations.slice(1, -1).some((station, index) =>
    station.kind === 'missing' && stations[index + 2]?.kind === 'missing' &&
    stations.slice(index + 3).some(following => following.points.length) &&
    stations.slice(0, index + 1).some(previous => previous.points.length));
  const staggered = shifted || unobservedSpan;
  const corners = [[lo, 1], [hi, 1], [hi, -1], [lo, -1]].map(([u, sign]) =>
    axis.gridPoint(u, side(u, sign, MARGIN)));
  return { corners, adoptable: !staggered, evidence: sparseLayoutEvidence(stations, staggered),
    measurements: { groups: stations.length, pairedGroups: strong.length }, across: row.vc };
}

function normalizeHeading(angle) {
  const x = Math.cos(angle), y = Math.sin(angle);
  return (Math.abs(x) >= Math.abs(y) ? x : y) < 0 ? angle + Math.PI : angle;
}

function scanFamily(family, points, map) {
  const initial = family[0].angle;
  const angle = median(family.map(row => initial + minimumShelfTurn(row.angle - initial)));
  const axis = axes(normalizeHeading(angle), map);
  const rails = fitRails(family, axis);
  if (rails.length < 3) return [];
  const slots = stationSlots(points, axis, rails, family);
  const paired = familyPairs(slots, median(family.map(row => row.depth)));
  if (!paired.length) return [];
  const depth = median(paired.map(p => p.depth));
  return bands(paired, p => p.v, .87).flatMap(band => {
    const strong = supportedStations(band, rails, depth);
    return fitFamilyRow(strong, slots, rails, axis, depth, map) ?? [];
  }).sort((a, b) => b.across - a.across);
}

function centreOf(row) {
  return row.corners.reduce(([x, y], [u, v]) => [x + u / 4, y + v / 4], [0, 0]);
}

function resolveFamilyFit(row, legacy, map) {
  const overlaps = legacy.filter(peer => polygonsOverlap(peer.corners, row.corners));
  if (!overlaps.length) return [row];
  // A template should not obscure two independently observed spans, or
  // truncate a longer run that has direct paired returns past its end.
  if (overlaps.length > 1) return overlaps;
  const frame = shelfGeometry(row.corners, map.resX, map.resY);
  const previous = shelfGeometry(overlaps[0].corners, map.resX, map.resY);
  return previous.length <= frame.length * 1.20 ? [row] : overlaps;
}

export function fitSparseLayout({ map, clusters, target, legacy }) {
  const points = clusters.filter(point => point.compact).sort((a, b) => a.x - b.x || a.y - b.y);
  const nearby = buckets(points, MIN_PITCH);
  const pairs = compactPairs(points, nearby);
  const families = seedFamilies(seedRows(pairs, nearby, map), map).map(family => scanFamily(family, points, map))
    .filter(family => family.some(row => polygonsOverlap(row.corners, target) ||
      hitQuad(centreOf(row), target)));
  const fits = [];
  for (const family of families.sort((a, b) => centreOf(b[0])[1] - centreOf(a[0])[1] ||
      centreOf(a[0])[0] - centreOf(b[0])[0])) {
    for (const row of family.flatMap(fit => resolveFamilyFit(fit, legacy, map))) {
      if (!fits.some(peer => polygonsOverlap(peer.corners, row.corners))) fits.push(row);
    }
  }
  for (const row of legacy) {
    if (!fits.some(peer => polygonsOverlap(peer.corners, row.corners))) fits.push(row);
  }
  return { fits, hasReference: families.length > 0 };
}
