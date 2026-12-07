import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeShelfSections, multiShelfPivotCorners, planPadSection, planRemoveSection, planShelfDuplicate,
  rotateShelvesAroundPivot, shelfGeometry, snapShelfCorner, snapShelfRotation, snapShelfTranslation, translateShelves,
} from '../../src/shared/annotations/index.js';

const map = { width: 200, height: 200, resX: 0.05, resY: 0.1 };
const parse = { width: map.width, height: map.height, resolutionM: [map.resX, map.resY] };
const rect = (x, y, length, depth) => [[x, y + depth], [x + length, y + depth], [x + length, y], [x, y]];
const rack = (id, cornersGrid, extras = {}) => ({
  id, displayCode: id, cornersGrid, regionId: 'r1', lifecycle: 'active', axis: 0, faceConfig: null, ...extras,
});
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' vs ' + expected);

test('分节按照实际列端保留间隙，补齐可从前后两段接回同架', () => {
  const shelf = rack('first', rect(40, 50, 85, 5), { rackNumber: 3 });
  const info = describeShelfSections(shelf, undefined, map);
  assert.deepEqual(info.sections.map(item => item.column), [1, 2, 3, 4, 5]);
  assert.equal(info.lengthM, 4.25);
  assert.equal(info.depthM, 0.5);
  const cut = planRemoveSection({ shelf, targetColumn: 2, map });
  assert.equal(cut.mode, 'split');
  const left = { ...shelf, ...cut.primary };
  const right = { ...shelf, id: 'second', ...cut.secondary };
  assert.deepEqual(left.cornersGrid, rect(40, 50, 17, 5));
  assert.deepEqual(right.cornersGrid, rect(74, 50, 51, 5));
  assert.deepEqual([left, right].map(item => [item.rackNumber, item.faceConfig.startColumn, item.faceConfig.a]),
    [[3, 1, 1], [3, 3, 3]]);
  for (const [part, other, side] of [[left, right, 'after'], [right, left, 'before']]) {
    const padded = planPadSection({ shelf: part, side, peers: [{ shelf: other }], map });
    assert.equal(padded.mergedPeerId, other.id);
    assert.equal(padded.faceConfig.startColumn, 1);
    assert.equal(padded.faceConfig.a, 5);
    padded.cornersGrid.forEach((point, i) => point.forEach((value, j) => close(value, shelf.cornersGrid[i][j])));
    const extended = planPadSection({ shelf: part, side, mergeAdjacent: false, peers: [{ shelf: other }], map });
    assert.equal(extended.mergedPeerId, null);
    assert.equal(extended.faceConfig.a, part.faceConfig.a + 1);
  }
  for (const keepNumbers of [true, false]) {
    const start = planRemoveSection({ shelf, targetColumn: 1, keepNumbers, map });
    assert.equal(start.primary.faceConfig.startColumn, keepNumbers ? 2 : 1);
    assert.equal(start.primary.faceConfig.a, 4);
  }
  const asymmetric = { ...shelf, faceConfig: { edge: 0, a: 4, b: 5 } };
  assert.equal(describeShelfSections(asymmetric, undefined, map).asymmetricColumns, true);
  assert.match(planRemoveSection({ shelf: asymmetric, targetColumn: 2, map }).error, /先统一 A 面与 B 面/);
  assert.match(planPadSection({ shelf: asymmetric, side: 'after', map }).error, /先统一 A 面与 B 面/);
});

test('刚体变换在非方像素上保长保宽，复制取区域净距和推进方向', () => {
  const upper = rack('first', rect(40, 50, 85, 5));
  const lower = rack('second', rect(40, 34, 85, 5));
  const shelves = [upper, lower];
  assert.deepEqual(multiShelfPivotCorners([upper], parse), upper.cornersGrid);
  assert.deepEqual(multiShelfPivotCorners(shelves, parse), [[40, 55], [125, 55], [125, 34], [40, 34]]);
  assert.deepEqual(translateShelves(shelves, [0.5, -1], parse).map(item => item.cornersGrid),
    [rect(50, 40, 85, 5), rect(50, 24, 85, 5)]);
  const pivot = upper.cornersGrid[0];
  const rotated = rotateShelvesAroundPivot(shelves, pivot, 71, parse);
  assert.deepEqual(rotated.map(item => item.shelfId), ['first', 'second']);
  assert.deepEqual(rotated[0].cornersGrid[0], pivot);
  for (const { cornersGrid } of rotated) {
    const geometry = shelfGeometry(cornersGrid, map.resX, map.resY);
    close(geometry.length, 4.25);
    close(geometry.depth, 0.5);
  }
  const rule = { numberingMode: 'independent', startRack: 1, majorAxis: 'column',
    columnOrder: 'ltr', rowOrder: 'ttb', snake: false };
  const region = { id: 'r1', prefix: '1区', order: 0, rule, boundaryGrid: rect(5, 5, 150, 75) };
  const duplicate = planShelfDuplicate({ shelf: lower, snapshot: { shelves, regions: [region] }, map });
  close(duplicate.gapM, 1.1);
  assert.deepEqual(duplicate.cornersGrid.map(point => point.map(Math.round)), rect(40, 18, 85, 5));
  const unpaired = planShelfDuplicate({ shelf: lower, snapshot: { shelves: [lower], regions: [region] }, map });
  close(unpaired.gapM, 0.8);
  assert.deepEqual(unpaired.cornersGrid.map(point => point.map(Math.round)), rect(40, 21, 85, 5));
});

test('平行与边线垂直吸附产生精确节点、导引线和直角标记，Alt 暂停吸附', () => {
  const points = rect(20, 20, 20, 10);
  const snapshot = { shelves: [rack('neighbor', rect(22, 36, 20, 10))], regions: [] };
  const transform = { gridToScreen: point => point.map(value => value * 2) };
  const context = { parse, transform, snapshot, threshold: 4, orthogonal: false, equalAxes: false };
  const parallel = snapShelfCorner(0, points, { ...context, perpendicularEdge: false, gridXY: [20.4, 31] });
  assert.deepEqual(parallel.gridXY, [20, 31]);
  assert.match(parallel.labels.join(), /平行/);
  assert.ok(parallel.guides.length >= 2);
  const perpendicular = snapShelfCorner(0, points, { ...context, parallel: false, gridXY: [19, 29] });
  assert.deepEqual(perpendicular.gridXY, [20, 29]);
  assert.match(perpendicular.labels.join(), /垂直.*∟/);
  assert.equal(perpendicular.rightAngles.length, 1);
  const translated = snapShelfTranslation([points], [1.9, 15.9], context);
  assert.deepEqual(translated.deltaGrid, [1.9, 16]);
  assert.match(translated.labels.join(), /共线/);
  const rotated = snapShelfRotation([points], points[0], 88, context);
  assert.equal(rotated.angleDeg, 90);
  assert.equal(snapShelfRotation([points], points[0], 88, { ...context, altKey: true }).angleDeg, 88);
});

test('无邻架时歪斜书架可按自身直角、单对边及双对边吸附', () => {
  const corners = [[23, 28], [44, 30], [40, 20], [20, 20]];
  const transform = { gridToScreen: point => point.map(value => value * 2) };
  const gridXY = [24.4, 30.3];
  const common = { parse, transform, gridXY, threshold: 4, equalAxes: false };
  const right = snapShelfCorner(0, corners, { ...common, orthogonal: true, parallel: false });
  assert.deepEqual(right.labels, ['书架直角吸附 ∟']);
  const [angle] = right.rightAngles;
  const [a, b] = angle.directionPoints.map(point => point.map((value, i) =>
    (value - angle.vertexGrid[i]) * parse.resolutionM[i]));
  close(a[0] * b[0] + a[1] * b[1], 0);
  assert.ok(right.guides.length);
  const opposite = { ...common, orthogonal: false, parallel: true };
  const pair = snapShelfCorner(0, corners, opposite);
  assert.deepEqual(pair.gridXY, [24, 30]);
  assert.deepEqual(pair.labels, ['书架对边平行吸附']);
  assert.equal(pair.guides.length, 4);
  const single = snapShelfCorner(0, corners, { ...opposite, gridXY: [30, 30.5] });
  assert.deepEqual(single.gridXY, [30, 30]);
  assert.equal(single.guides.length, 2);
  assert.deepEqual(snapShelfCorner(0, corners, { ...opposite, altKey: true }).gridXY, gridXY);
});
