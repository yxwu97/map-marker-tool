import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkStructuredFaceColumns, describeMapScaleRelation, describeShelfBusinessCodes, findBusinessCodeConflicts,
  formatShelfBusinessCode, matchesShelfBusinessQuery, parseRegionBusinessCode, planRegionBusinessNumbering,
} from '../../src/shared/annotations/business-code.js';

const shelf = (id, faceMode, businessCode = null) => ({
  id, displayCode: id, lifecycle: 'active', faceMode, businessCode, faceConfig: { a: 3, b: 5, startColumn: 2 },
});

test('区域六位编号按书架排号和面数分配，范围边界为 001–999', () => {
  assert.deepEqual(parseRegionBusinessCode('010203'), { code: '010203', library: '01', floor: '02', zone: '03' });
  assert.equal(parseRegionBusinessCode('01020'), null);
  assert.equal(formatShelfBusinessCode('010203', 12), '010203012');
  assert.equal(formatShelfBusinessCode('010203', 1000), null);
  const shelvesById = new Map([shelf('a'), shelf('b', 'singleA'), shelf('c'), shelf('d', 'singleB')]
    .map(item => [item.id, item]));
  const input = { orderedShelfIds: ['a', 'b', 'c', 'd'], shelvesById, regionBusinessCode: '010101' };
  const result = planRegionBusinessNumbering(input);
  assert.equal(result.ok, true);
  assert.deepEqual(result.assignments.map(item => [item.businessCode, item.occupiedFaces]), [
    ['010101001', ['A', 'B']], ['010101003', ['A']], ['010101004', ['A', 'B']], ['010101006', ['B']],
  ]);
  assert.equal(result.endBusinessRack, 6);
  assert.equal(planRegionBusinessNumbering({ ...input, startBusinessRack: 999 }).shelfId, 'a');
  assert.equal(planRegionBusinessNumbering({ ...input, orderedShelfIds: ['d'], startBusinessRack: 999 }).ok, true);
});

test('结构化编号展开有效面和 12 位列范围，旧数字码只占字面值', () => {
  const source = { ...shelf('a', 'double', '010101001'), businessCodeScheme: 'structured' };
  const legacy = [shelf('b', 'double', '010101001'), shelf('c', 'double', '010101002'), shelf('d', 'double', '010101999')];
  assert.deepEqual(findBusinessCodeConflicts(legacy), []);
  const [conflict] = findBusinessCodeConflicts([source, ...legacy.slice(1)]);
  assert.equal(conflict.businessCode, '010101002');
  assert.deepEqual(conflict.faces, ['B', null]);
  const { aRange, bRange } = describeShelfBusinessCodes(source);
  assert.deepEqual(aRange, ['010101001002', '010101001004']);
  assert.deepEqual(bRange, ['010101002002', '010101002006']);
  for (const value of ['010101002', '01010100200', '010101002003']) assert.ok(matchesShelfBusinessQuery(source, null, value));
  for (const value of ['010101002001', '010101002007']) assert.equal(matchesShelfBusinessQuery(source, null, value), false);
  assert.equal(matchesShelfBusinessQuery(legacy[0], null, '010101002003'), false);
  const single = { ...source, faceMode: 'singleB', faceConfig: { a: 10, b: 1, startColumn: 999 } };
  assert.equal(checkStructuredFaceColumns(single), '');
  assert.deepEqual(describeShelfBusinessCodes(single).bRange, ['010101001999', '010101001999']);
  assert.match(checkStructuredFaceColumns({ ...single, faceMode: 'double' }), /a A 面.*999/);
});

test('比例尺寸使用各轴分辨率、视图朝向和导出偏移', () => {
  const parse = { width: 200, height: 100, originM: [1, 2], resolutionM: [0.05, 0.1] };
  const relation = describeMapScaleRelation(parse, { scale: 2, rotation: 90, flipX: true }, { offsetM: { x: -3, y: 4 } });
  assert.deepEqual(relation.resolutionMM, [50, 100]);
  assert.deepEqual(relation.gridsPerMetre, [20, 10]);
  assert.deepEqual(relation.sizeGrid, [200, 100]);
  assert.deepEqual(relation.sizeM, [10, 10]);
  assert.deepEqual(relation.sizeMM, [10000, 10000]);
  assert.deepEqual(relation.originM, [1, 2]);
  assert.deepEqual(relation.offsetM, { x: -3, y: 4 });
  assert.deepEqual(relation.screenPixelMM, [50, 25]);
  assert.equal(relation.scalePercent, 200);
  assert.deepEqual(relation.scaleBar, { pixels: 40, metres: 2 });
});
