import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectSnapCandidates, hasSelfIntersection, measureCircleArea, measureLinesAngle, measureLineToLine,
  measurePointDistance, measurePointToLine, measurePolygonArea, snapMapEdge, snapMapPoint, snapShelfCorner,
} from '../../src/shared/annotations/index.js';
import { createViewTransform } from '../../src/shared/map/index.js';

const parse = { width: 100, height: 100, originM: [100, -30], resolutionM: [1, 2] };
const transform = createViewTransform(parse, { scale: 10, flipX: true, rotation: 90 });
const edge = (startGrid, endGrid) => ({ startGrid, endGrid });
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

test('米制两点和点到线距离保留校准坐标，垂足在延长线上时同时返回最近端点', () => {
  const offsetM = { x: -2, y: 3 };
  assert.deepEqual(measurePointDistance([0, 0], [3, 2], parse, offsetM), {
    startWorldM: [98, -27], endWorldM: [101, -23], dxM: 3, dyM: 4, distanceM: 5,
  });
  const extended = measurePointToLine([8, 2], edge([0, 0], [4, 0]), parse, offsetM);
  assert.deepEqual(extended.footGrid, [8, 0]);
  assert.deepEqual(extended.footWorldM, [106, -27]);
  assert.deepEqual(extended.closestGrid, [4, 0]);
  assert.equal(extended.onSegment, false);
  close(extended.perpendicularM, 4);
  close(extended.segmentDistanceM, Math.sqrt(32));
  const sloped = measurePointToLine([4, 0], edge([0, 0], [4, 4]), parse);
  close(sloped.footGrid[0], 0.8);
  close(sloped.footGrid[1], 0.8);
  assert.equal(sloped.onSegment, true);
  assert.equal(measurePointToLine([0, 0], edge([1, 1], [1, 1]), parse), null);
});

test('线段最短距离区分微倾交叉、近似平行、严格平行、延长线和重合', () => {
  const metreGrid = { ...parse, resolutionM: [1, 1] };
  const first = edge([0, 0], [10, 0]);
  const intersects = measureLineToLine(first, edge([0, -0.02], [10, 0.02]), metreGrid);
  assert.deepEqual(intersects.intersectionGrid, [5, 0]);
  assert.equal(intersects.minDistanceM, 0);
  assert.equal(intersects.perpendicularM, null);
  assert.equal(intersects.nearParallel, false);
  close(intersects.angleDeg, Math.atan(0.004) * 180 / Math.PI);

  const parallel = measureLineToLine(first, edge([9, 1], [3, 1]), parse);
  close(parallel.minDistanceM, 2);
  close(parallel.perpendicularM, 2);
  assert.deepEqual(parallel.perpendicularGrid, [[6, 0], [6, 1]]);

  const disjoint = measureLineToLine(first, edge([12, 1], [16, 1]), parse);
  close(disjoint.minDistanceM, Math.sqrt(8));
  close(disjoint.perpendicularM, 2);
  assert.deepEqual(disjoint.closestGrid, [[10, 0], [12, 1]]);

  const near = measureLineToLine(first, edge([20, 0.02], [30, 0.06]), parse);
  assert.equal(near.nearParallel, true);
  assert.equal(near.perpendicularM, null);
  close(near.minDistanceM, Math.hypot(10, 0.04));
  close(near.referencePerpendicularM, 0.04);

  const overlapping = measureLineToLine(first, edge([12, 0], [9, 0]), parse);
  assert.deepEqual(overlapping.intersectionGrid, [9, 0]);
  assert.equal(overlapping.minDistanceM, 0);
});

test('凹多边形支持鞋带面积，拒绝交叉、回折与退化，角度以米制交点和圆弧表示', () => {
  const concave = [[0, 0], [4, 0], [4, 3], [2, 1], [0, 3]];
  assert.equal(hasSelfIntersection(concave), false);
  const area = measurePolygonArea(concave, parse);
  close(area.areaM2, 16);
  close(area.perimeterM, 16 + 2 * Math.sqrt(20));
  for (const invalid of [
    [[0, 0], [4, 4], [0, 4], [4, 0]],
    [[0, 0], [4, 0], [2, 0], [2, 2], [0, 2]],
    [[0, 0], [4, 0], [4, 0], [0, 2]],
  ]) {
    assert.equal(hasSelfIntersection(invalid), true);
    assert.equal(measurePolygonArea(invalid, parse), null);
  }
  const circle = measureCircleArea([10, 10], 2);
  close(circle.areaM2, 4 * Math.PI);
  close(circle.perimeterM, 4 * Math.PI);
  assert.equal(measureCircleArea([10, 10], 1e200), null);

  const angle = measureLinesAngle(edge([0, 0], [4, 0]), edge([2, 2], [4, 4]), parse);
  close(angle.angleDeg, Math.atan(2) * 180 / Math.PI);
  close(angle.supplementDeg, 180 - angle.angleDeg);
  assert.deepEqual(angle.intersectionGrid, [0, 0]);
  assert.deepEqual(angle.arc.centerGrid, [0, 0]);
  close(angle.arc.sweepRad, Math.atan(2));
  const rounded = measureLinesAngle(edge([0.2, 0.3], [0.9, 1.0]), edge([1.2, 4.3], [1.9, 5.0]), parse);
  assert.deepEqual(rounded, { angleDeg: 0, supplementDeg: 180, intersectionGrid: null, arc: null });
});

test('旋转翻转画布按屏幕像素依序吸附特征点、垂足和边，隐藏辅助圆不参与吸附', () => {
  const shelf = { id: 'S1', displayCode: 'S001', lifecycle: 'active', cornersGrid: [[2, 2], [12, 2], [12, 5], [2, 5]] };
  const circle = { id: 'C1', displayCode: 'A001', kind: 'circle', centerGrid: [20, 20], radiusM: 2 };
  const snapshot = { shelves: [shelf, { ...shelf, id: 'D1', lifecycle: 'deleted' }], regions: [], auxiliaries: [circle] };
  const candidates = collectSnapCandidates(snapshot, parse);
  assert.equal(candidates.edges.length, 4);
  const snap = (point, options) => snapMapPoint(transform.gridToScreen(point), candidates, transform, parse, options);
  assert.deepEqual(snap([6.99, 2.8]).gridXY, [7, 2]);
  const foot = snap([15.2, 5.1], { referenceGridPoint: [15, 9] });
  assert.equal(foot.kind, 'perpendicular');
  assert.deepEqual(foot.gridXY, [15, 5]);
  assert.deepEqual(foot.rightAngle.directionPoints[0], [15, 9]);
  assert.deepEqual(snap([3.8, 2.3]).gridXY.map(n => +n.toFixed(6)), [3.8, 2]);
  assert.equal(snap([3.8, 2.3], { altKey: true }).kind, 'free');
  assert.equal(snapMapEdge(transform.gridToScreen([3.8, 2.3]), candidates, transform).sourceId, 'S1');
  const circum = snap([20.7, 21.1]);
  assert.match(circum.label, /圆周/);
  close(measurePointDistance([20, 20], circum.gridXY, parse).distanceM, 2);
  const hidden = collectSnapCandidates(snapshot, parse, { showAuxiliaries: false });
  assert.equal(snapMapPoint(transform.gridToScreen([20.7, 21.1]), hidden, transform, parse).kind, 'free');
});

test('四角吸附组合米制正交与同区等值，支持直角圆、隐藏辅助点和 Alt', () => {
  const points = [[10, 10], [20, 10], [20, 20], [10, 20]];
  const peers = (id, x, regionId) => ({
    id, regionId, lifecycle: 'active', cornersGrid: [[x, 36], [x + 8, 36], [x + 8, 38], [x, 38]],
  });
  const snapshot = {
    shelves: [peers('peer', 10.5, 'R1'), peers('unrelated', 10.49, 'R2')],
    auxiliaries: [{ kind: 'point', pointGrid: [8.5, 12] }],
  };
  const options = { parse, transform, snapshot, shelfId: 'shelf', regionId: 'R1' };
  const rectangle = snapShelfCorner(0, points, { ...options, gridXY: [10.25, 10.2], equalAxes: false });
  assert.deepEqual(rectangle.gridXY, [10, 10]);
  assert.equal(rectangle.rightAngles.length, 2);

  const ray = snapShelfCorner(0, points, { ...options, gridXY: [14, 10.3], equalAxes: false });
  assert.deepEqual(ray.gridXY, [14, 10]);
  assert.deepEqual(ray.rightAngles[0].vertexGrid, [20, 10]);

  const combined = snapShelfCorner(0, points, { ...options, gridXY: [10.49, 10.15] });
  assert.deepEqual(combined.gridXY, [10.5, 10]);
  assert.equal(combined.rightAngles.length, 1);
  assert.equal(combined.guides.length, 1);
  assert.deepEqual(combined.guides[0].points[0], [10.5, 36]);

  const circle = snapShelfCorner(0, points, { ...options, gridXY: [8.5, 11], equalAxes: false });
  assert.equal(circle.rightAngles.length, 1);
  assert.deepEqual(circle.rightAngles[0].vertexGrid, circle.gridXY);
  close(measureLinesAngle(edge(circle.gridXY, [10, 20]), edge(circle.gridXY, [20, 10]), parse).angleDeg, 90);

  const raw = [8.55, 12.05];
  assert.deepEqual(snapShelfCorner(0, points, { ...options, gridXY: raw, orthogonal: false }).gridXY, [8.5, 12]);
  assert.deepEqual(snapShelfCorner(0, points, { ...options, gridXY: raw, orthogonal: false, showAuxiliaries: false }).gridXY, raw);
  assert.deepEqual(snapShelfCorner(0, points, { ...options, gridXY: raw, altKey: true }).gridXY, raw);
});
