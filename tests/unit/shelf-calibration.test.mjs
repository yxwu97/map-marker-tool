import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeShelfCalibration, buildShelfCalibrationPlan } from '../../src/shared/annotations/index.js';

const parse = { width: 300, height: 300, resolutionM: [0.05, 0.05] };
const shelf = (id, x, y, length = 50, depth = 12, columns = 6) => ({
  id, lifecycle: 'active', cornersGrid: [[x, y + depth], [x + length, y + depth], [x + length, y], [x, y]],
  faceConfig: { a: columns, b: columns, edge: 0 },
});
const diagnose = (shelves, all = shelves) => analyzeShelfCalibration({ shelves, snapshot: { shelves: all }, parse });
const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-7, actual + ' ≠ ' + expected);
const edge = (points, index) => points[(index + 1) % 4].map((value, axis) => value - points[index][axis]);

test('矩形化保持中心并校正直角，平行化保持相邻架各自中心', () => {
  const first = shelf('a', 30, 30);
  const second = shelf('b', 30, 70);
  second.cornersGrid[1][1] += 3;
  second.cornersGrid[2][1] += 2;
  const analysis = diagnose([first, second]);
  assert.equal(analysis.rectangular.count, 1);
  assert.equal(analysis.parallel.needsCalibration, true);
  const plan = buildShelfCalibrationPlan(analysis, { rectangular: true, parallel: true });
  assert.ok(plan.ok, JSON.stringify(plan.errors));
  const corrected = plan.rows.find(row => row.shelfId === second.id);
  const a = edge(corrected.cornersGrid, 0);
  const b = edge(corrected.cornersGrid, 1);
  closeTo(a[0] * b[0] + a[1] * b[1], 0);
  closeTo(a[1], 0);
  closeTo(corrected.displacementMm, 0);
});

test('只选等距仍按各排边缘算通道，0.6/0.6/1.0 米进深结果两段均精确 1 米', () => {
  const shelves = [shelf('a', 30, 40), shelf('b', 30, 69), shelf('c', 30, 105, 50, 20)];
  const plan = buildShelfCalibrationPlan(diagnose(shelves), { uniformSpacing: true, gapMm: 1000 });
  assert.ok(plan.ok, JSON.stringify(plan.errors));
  for (const row of plan.rows.slice(1)) closeTo(row.gapMm, 1000);
  for (const row of plan.rows) {
    const old = shelves.find(shelf => shelf.id === row.shelfId);
    closeTo(Math.hypot(...edge(row.cornersGrid, 1)), Math.hypot(...edge(old.cornersGrid, 1)));
  }
});

test('跳过第三排保留空缺，两排且无相邻证据时由用户决定净距和槽位', () => {
  const all = [shelf('a', 30, 40), shelf('b', 30, 72), shelf('c', 30, 104), shelf('d', 30, 136)];
  const analysis = diagnose([all[0], all[1], all[3]], all);
  assert.deepEqual(analysis.spacing.slotSteps.toSorted(), [1, 2]);
  const plan = buildShelfCalibrationPlan(analysis, { uniformSpacing: true, gapMm: 1000 });
  assert.ok(plan.ok, JSON.stringify(plan.errors));
  const jump = plan.rows.find(row => row.slotSteps === 2);
  closeTo(jump.gapMm, 2600);
  assert.deepEqual(plan.items, []);
  const onlyTwo = diagnose([all[0], all[3]]);
  assert.equal(onlyTwo.spacing.ambiguous, true);
  assert.equal(onlyTwo.spacing.needsCalibration, false);
  assert.deepEqual(buildShelfCalibrationPlan(onlyTwo, {}).items, []);
  const explicit = buildShelfCalibrationPlan(onlyTwo, { uniformSpacing: true, gapMm: 1000, slotSteps: [2] });
  closeTo(explicit.rows[1].gapMm, 2600);
});

test('同宽同长和统一列数可叠加斜线起端对齐，并拒绝无效净距及列数', () => {
  const shelves = [
    shelf('a', 30, 40, 50, 12, 5),
    shelf('b', 36, 72, 51, 13, 6),
    shelf('c', 43, 104, 52, 14, 6),
  ];
  const analysis = diagnose(shelves);
  assert.equal(analysis.alignment.sizeMismatch, true);
  assert.match(analysis.alignment.mode, /^oblique/);
  assert.equal(analysis.columns.recommendedColumns, 6);
  const plan = buildShelfCalibrationPlan(analysis, { sameSize: true, alignMode: 'obliqueStart', unifyColumns: true });
  assert.ok(plan.ok, JSON.stringify(plan.errors));
  for (const { cornersGrid, columns } of plan.rows) {
    closeTo(Math.hypot(...edge(cornersGrid, 0)), 51);
    closeTo(Math.hypot(...edge(cornersGrid, 1)), 13);
    assert.equal(columns, 6);
  }
  const slope = analysis.alignment.fits.find(fit => fit.mode === 'obliqueStart').slope;
  const [first, second] = plan.rows.map(row => row.cornersGrid);
  closeTo((second[0][0] - first[0][0]) / (second[0][1] - first[0][1]), slope);
  assert.equal(buildShelfCalibrationPlan(analysis, { uniformSpacing: true, gapMm: -1 }).ok, false);
  assert.equal(buildShelfCalibrationPlan(analysis, { unifyColumns: true, columns: 2.5 }).ok, false);
});
