import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeRegionalNumbering, describeSnapshotNodes, resolveRegionContinuationGraph, snapshotGeometry,
} from '../../src/shared/annotations/index.js';
import { validateAuxiliary, validateSnapshot } from '../../src/shared/contracts/index.js';

const map = { width: 100, height: 100, resX: 1, resY: 1 };
function region(id, order, name, prefix, rule = {}) {
  return {
    id, order, displayCode: id, name, prefix, prefixCustom: true, revision: 1,
    boundaryGrid: [[0, 0], [10, 0], [10, 5], [0, 5]],
    rule: {
      numberingMode: 'independent', startRack: 1, majorAxis: 'column', columnOrder: 'ltr',
      rowOrder: 'ttb', snake: false, ...rule,
    },
  };
}
function shelf(id, regionId, x) {
  return {
    id, displayCode: id, regionId, lifecycle: 'active', businessCode: null, reviewState: 'pending', source: {},
    cornersGrid: [[x, 1], [x + 4, 1], [x + 4, 2], [x, 2]], axis: 0, faceConfig: { edge: 0, a: 3, b: 4 },
  };
}
function snapshot(regions, shelves) {
  return { schemaVersion: 1, detectorVersion: 'test', candidateBaseline: [], regions, shelves, numberingCounters: {} };
}
const continues = continueFromRegionId => ({ numberingMode: 'continue', continueFromRegionId });
function numbered(value) {
  const { regions, shelves } = snapshotGeometry(value);
  const result = computeRegionalNumbering(regions, shelves, map);
  assert.ok(result.ok, result.error);
  return result;
}

test('显式跨区接续支持源区在后和链式排号，显示、导出分组及点名继承根区前缀', () => {
  const root = region('R001', 2, '文学区', '1区', { startRack: 9 });
  const middle = region('R002', 0, '文学副区', '2区', continues(root.id));
  const leaf = region('R003', 1, '文学第三阅览区', '3区', continues(middle.id));
  const value = snapshot([leaf, root, middle], [
    shelf('S001', root.id, 1), shelf('S002', root.id, 2), shelf('S003', middle.id, 3), shelf('S004', leaf.id, 4),
  ]);
  assert.equal(validateSnapshot(value), value);
  const { byRegion, byShelf } = numbered(value);
  assert.deepEqual([...byRegion.keys()], [middle.id, leaf.id, root.id]);
  assert.equal(byRegion.get(middle.id).startRack, 11);
  assert.equal(byRegion.get(leaf.id).continueFromRegionId, middle.id);
  assert.equal(byShelf.get('S003').rackCode, '1区11架');
  assert.equal(byShelf.get('S004').rackCode, '1区12架');
  const described = describeSnapshotNodes(value, map);
  assert.ok(described.ok, described.error);
  const exported = described.shelves.find(item => item.shelfId === 'S003');
  assert.equal(exported.group, '1区');
  assert.ok(exported.nodes.every(node => node.displayName.startsWith('1区11架')));
  assert.equal(middle.name, '文学副区');
});

test('空源区及空的中间接续区向下保留起号，历史隐式接续仍用自己的编号前缀', () => {
  const root = region('R001', 0, '空区', '1区', { startRack: 33 });
  const middle = region('R002', 1, '空副区', '2区', continues(root.id));
  const leaf = region('R003', 2, '已占用副区', '3区', continues(middle.id));
  const legacy = region('R004', 3, '旧式接续区', '4区', { numberingMode: 'continue' });
  const value = snapshot([root, middle, leaf, legacy], [shelf('S001', leaf.id, 1), shelf('S002', legacy.id, 2)]);
  assert.equal(validateSnapshot(value), value);
  const { byRegion, byShelf } = numbered(value);
  assert.equal(byRegion.get(middle.id).endRack, null);
  assert.equal(byRegion.get(middle.id).effectiveStartRack, 33);
  assert.equal(byShelf.get('S001').rackCode, '1区33架');
  assert.equal(byShelf.get('S002').rackCode, '4区34架');
});

test('显式循环、前序非空区域引起的混合循环、重复源及无效区域引用在快照校验时拦截', () => {
  const a = region('A', 1, '先区', '1区', continues('B'));
  const b = region('B', 0, '旧式接续区', '2区', { numberingMode: 'continue' });
  const memberShelves = [shelf('s1', a.id, 1), shelf('s2', b.id, 3)];
  const original = snapshot([a, b], memberShelves);
  assert.equal(validateSnapshot(original), original);
  for (const [regions, message] of [
    [[a, { ...b, rule: { ...b.rule, ...continues(a.id) } }], /循环/],
    [[{ ...a, order: 0 }, { ...b, order: 1 }], /循环/],
    [[a, b, region('C', 2, '重复接续区', '3区', continues('B'))], /已被其他区域接续/],
    [[{ ...a, rule: { ...a.rule, ...continues('A') } }, b], /接续源区域无效/],
    [[{ ...a, rule: { ...a.rule, ...continues('missing') } }, b], /接续源区域无效/],
  ]) {
    const bad = snapshot(regions, memberShelves);
    assert.throws(() => validateSnapshot(bad), message);
    assert.match(resolveRegionContinuationGraph(snapshotGeometry(bad).regions).error, message);
  }
});

test('v1 快照兼容缺省辅助图形，校验四种类型及独立编号唯一性', () => {
  const value = snapshot([], []);
  assert.equal(validateSnapshot(value), value);
  const items = [
    { id: 'p', displayCode: 'A001', kind: 'point', pointGrid: [1, 2] },
    { id: 'l', displayCode: 'A002', kind: 'line', startGrid: [1, 2], endGrid: [3, 4] },
    { id: 'r', displayCode: 'A003', kind: 'rect', cornersGrid: [[1, 2], [3, 2], [3, 4], [1, 4]] },
    { id: 'c', displayCode: 'A004', kind: 'circle', centerGrid: [1, 2], radiusM: 3 },
  ];
  value.auxiliaries = items;
  assert.equal(validateSnapshot(value), value);
  assert.throws(() => validateAuxiliary({ ...items[0], pointGrid: [Infinity, 2] }), /pointGrid/);
  assert.throws(() => validateAuxiliary({ ...items[1], endGrid: [1, 2] }), /端点不能重合/);
  assert.throws(() => validateAuxiliary({ ...items[2], cornersGrid: [[1, 2], [3, 2], [3, 4], ,] }), /cornersGrid/);
  assert.throws(() => validateAuxiliary({ ...items[3], radiusM: 0 }), /radiusM/);
  assert.throws(() => validateSnapshot({ ...value, auxiliaries: [...items, items[0]] }), /值重复/);
  assert.throws(() => validateSnapshot({ ...value, auxiliaries: [...items, { ...items[0], id: 'other' }] }), /displayCode.*值重复/);
});
