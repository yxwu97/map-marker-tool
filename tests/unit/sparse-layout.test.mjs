import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { detectShelfCandidates, runLocalFit } from '../../src/shared/annotations/detector.js';
import { hitQuad, insetShelfCorners } from '../../src/shared/annotations/geometry.js';
import { mapMetrics, parseMap, readGrid } from '../../src/shared/map/index.js';
import {
  nanchangMap, nanchangSha256, r002Boundary, r002CentersY, r002ReferenceCorners,
} from '../fixtures/nanchang-r002.mjs';

const nanchang = readFileSync(nanchangMap);
const parse = parseMap(nanchang);
const map = mapMetrics(parse);
const grid = readGrid(nanchang, parse);
const sparse = options => runLocalFit({ methodId: 'sparse-pairs', map, grid, ...options });
const region = options => sparse({ regionBoundary: r002Boundary, ...options });
const nearEcho = ([x, y], map, grid) => [-1, 0, 1].some(dy =>
  [-1, 0, 1].some(dx => grid[(Math.round(y) + dy) * map.width + Math.round(x) + dx] < 0));
const rect = (left, bottom, right, top) => [[left, top], [right, top], [right, bottom], [left, bottom]];
const maxCornerOffset = (a, b) => Math.max(...a.map(([x, y], i) =>
  Math.hypot((x - b[i][0]) * map.resX, (y - b[i][1]) * map.resY)));

test('南昌 R002 实图两轮识别找齐 12 排，证据优先级和原始及内缩四角与测量基线一致', diagnostic => {
  assert.equal(createHash('sha256').update(nanchang).digest('hex'), nanchangSha256);
  const started = performance.now();
  const product = region();
  const elapsed = performance.now() - started;
  const raw = region({ insetCorners: corners => corners });
  const categories = ['single-end', 'single-end', 'staggered', 'paired', 'missing-end', 'missing-end',
    'missing-end', 'paired', 'missing-end', 'single-end', 'staggered', 'paired'];
  assert.equal(raw.candidates.length, 12);
  assert.equal(product.candidates.length, 12);
  assert.equal(product.clipped, 0);
  assert.deepEqual(product.candidates.map(c => c.evidence.kind), categories);
  assert.deepEqual(product.candidates.map((c, i) => c.adoptable ? 0 : i + 1).filter(Boolean), [3, 11]);
  assert.ok(product.candidates[10].evidence.stations.every(station => station.kind === 'paired'));
  assert.ok(product.candidates[3].corners[1][0] > 803, 'A 排末段应纳入外框');
  const offsets = product.candidates.map((row, i) => {
    assert.ok(Math.abs(row.cy - r002CentersY[i]) < 1);
    assert.ok(row.evidence.summary);
    assert.equal(row.evidence.stations.length, 5);
    for (const station of row.evidence.stations) {
      assert.equal(station.points.length, { paired: 2, single: 1, missing: 0 }[station.kind]);
      for (const [x, y] of station.points) {
        assert.ok(nearEcho([x, y], map, grid));
      }
    }
    const reference = r002ReferenceCorners[i];
    return [maxCornerOffset(raw.candidates[i].corners, reference),
      maxCornerOffset(row.corners, insetShelfCorners(reference, 1))];
  });
  const [rawMax, insetMax] = [0, 1].map(i => Math.max(...offsets.map(row => row[i])));
  const tolerance = Math.hypot(map.resX, map.resY);
  assert.ok(rawMax < tolerance && insetMax < tolerance);
  diagnostic.diagnostic(`R002 计算 ${elapsed.toFixed(2)}ms，原始框和内缩框最大单角偏移 ${rawMax.toExponential(3)}m / ${insetMax.toExponential(3)}m`);
});

test('同一参照内的单排、多排、裁断、空通道与凸多边形按实际边界返回', () => {
  const all = region().candidates;
  for (const boxCorners of [rect(676, 965, 817, 1017), rect(675, 812, 817, 1017)]) {
    const result = sparse({ boxCorners, referenceBoundary: r002Boundary });
    assert.equal(result.clipped, 0);
    assert.deepEqual(result.candidates, all.filter(row => row.corners.every(p => hitQuad(p, boxCorners))));
  }
  const gap = sparse({ boxCorners: rect(682, 850, 815, 893), referenceBoundary: r002Boundary });
  assert.deepEqual(gap, { candidates: [], clipped: 0 });
  const cut = sparse({ boxCorners: rect(680, 967, 785, 1015), referenceBoundary: r002Boundary });
  assert.deepEqual(cut, { candidates: [], clipped: 1 });
  const boxWithNoReference = sparse({ boxCorners: rect(676, 965, 817, 1017) });
  assert.equal(boxWithNoReference.candidates.length, 1);
  assert.equal(boxWithNoReference.clipped, 0);
  const target = [[685, 1020], [823, 1015], [824, 982], [805, 962], [675, 969]];
  const narrow = sparse({ regionBoundary: target });
  assert.equal(narrow.candidates.length, 1);
  assert.ok(narrow.candidates[0].corners.every(point => hitQuad(point, target)));
  assert.equal(narrow.clipped, 0);
  const triangular = sparse({ regionBoundary: [[668, 1018], [818, 1018], [818, 965]] });
  assert.deepEqual(triangular, { candidates: [], clipped: 1 });
});

function eraseA(keepMiddle) {
  const changed = grid.slice();
  for (let y = 970; y <= 1013; y++) {
    for (let x = 660; x <= 824; x++) {
      if ((!keepMiddle || x < 706 || x > 761) && changed[y * map.width + x] < 0) changed[y * map.width + x] = 1;
    }
  }
  return changed;
}

test('A 排全部移除或仅剩两处实测位置时，邻排参照不生成预计框', () => {
  for (const keepMiddle of [false, true]) {
    const { candidates } = region({ grid: eraseA(keepMiddle) });
    assert.equal(candidates.length, 11);
    assert.ok(candidates.every(row => Math.abs(row.cy - r002CentersY[3]) > 14));
  }
});

function orthogonalRows() {
  const map = { width: 264, height: 180, resX: .05, resY: .08 };
  const grid = new Int8Array(map.width * map.height).fill(100);
  const occupy = (x, y) => { grid[Math.round(y / map.resY) * map.width + Math.round(x / map.resX)] = -20; };
  for (const x of [2, 3.3, 4.6]) {
    for (const y of [3, 4.2, 5.4]) {
      occupy(x - .225, y);
      occupy(x + .225, y);
    }
  }
  for (const y of [6.8, 8.1, 9.4]) {
    for (const x of [7, 8.2, 9.4]) {
      occupy(x, y - .30);
      occupy(x, y + .30);
    }
  }
  return { grid, map };
}

test('非方形栅格中两组不同朝向分开拟合，三条窄排的法向短跨距保留整组对齐', () => {
  const { grid, map } = orthogonalRows();
  const regionBoundary = [[10, 130], [220, 130], [220, 55], [204, 17], [10, 17]];
  // A long continuous obstacle touches the padded crop edge outside the actual
  // region. Its cut section must not be counted as a separate compact return.
  for (let y = 1; y < 18; y++) grid[y * map.width + 40] = -20;
  const { candidates, clipped } = sparse({ grid, map, regionBoundary });
  assert.equal(clipped, 0);
  assert.equal(candidates.length, 6);
  const vertical = candidates.filter(row => Math.abs(row.angle) > 1);
  const horizontal = candidates.filter(row => Math.abs(row.angle) < .1);
  assert.equal(vertical.length, 3);
  assert.equal(horizontal.length, 3);
  assert.deepEqual(vertical.map(row => Math.round(row.cx * map.resX * 10)), [20, 33, 46]);
  assert.deepEqual(horizontal.map(row => Math.round(row.cy * map.resY * 10)), [94, 81, 68]);
  for (const row of candidates) {
    assert.equal(row.evidence.kind, 'paired');
    assert.equal(row.evidence.stations.length, 3);
    assert.ok(row.length > 2.3 && row.length < 2.6);
    for (const { points } of row.evidence.stations) {
      assert.ok(points.every(([x, y]) => grid[Math.round(y) * map.width + Math.round(x)] < 0));
    }
  }
  assert.ok(vertical.every(row => row.depth > .40 && row.depth < .58), vertical.map(row => row.depth));
});

test('南昌全图基线及选框错误路径保留', () => {
  const { base, automatic } = detectShelfCandidates({ ...map, grid });
  assert.equal(base.length, 25);
  assert.equal(automatic.length, 0);
  const boxCorners = rect(676, 965, 817, 1017);
  assert.match(sparse({ boxCorners: boxCorners.slice().reverse() }).error, /严格凸四边形/);
  assert.match(sparse({ boxCorners: rect(10, 10, 10.5, 13) }).error, /每条边至少/);
  assert.match(sparse({ boxCorners: [[10, 10], [11, 10], [12, 10.5], [11, 10.5]] }).error, /面积至少/);
});
