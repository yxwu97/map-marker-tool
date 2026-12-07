import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  classifyLocalShelfFits, computeRegionalNumbering, copyShelfRectangle,
  describeShelfLabels, describeShelfNodes, describeSnapshotNodes, detectBaseShelves, detectShelfCandidates,
  drawShelfRectangle, findRegionShelfConflicts, hitQuad, layoutShelves, loadAutoSparseShelves,
  matchRegroupedRegions, mergedCorners,
  orderRegionShelves, planRegionMutation, quadCenter, quickLayoutOptions, runLocalFit,
  shelvesInBox, suppressUnrecordedSparseShelves, twiceArea,
} from '../../src/shared/annotations/index.js';
import {
  applyVerifiedShelfBounds, applyVerifiedShelfNaming,
} from '../../src/legacy/verifiedPresets.js';
import {
  calibratedCornerCoordinates, cornerGridAxis, formatCornerCoordinates, formatNumberingChange,
  geometryCornerName, shelfCornerName,
} from '../../src/renderer/workbench/views/shelf-corners.js';

const map = {width: 900, height: 800, resX: 0.05, resY: 0.08};
const toGrid = ([x, y]) => [x / map.resX, y / map.resY];
const metric = ([x, y]) => [x * map.resX, y * map.resY];
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' vs ' + expected);

function rack(id, cx, cy, length=5, depth=1, degrees=0) {
  const angle = degrees * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const corners = [[-1,1], [1,1], [1,-1], [-1,-1]].map(([i,j]) => {
    const u = i * length / 2, v = j * depth / 2;
    return toGrid([cx+c*u-s*v, cy+s*u+c*v]);
  });
  return {id, corners};
}

function calculate(selected, options={}, extra={}) {
  return layoutShelves({selected, baseId: selected[0].id, map, options, ...extra});
}

test('非方形栅格中分别对齐起端、中心、末端，旋转和尺寸修正按米制计算', () => {
  const base = rack('基准', 12, 12, 5.9, .8, 28);
  const peer = rack('第二排', 15, 23, 4, .6, 45);
  const radians = 28 * Math.PI / 180;
  const project = point => {
    const [x,y] = metric(point);
    return x*Math.cos(radians) + y*Math.sin(radians);
  };
  for (const align of ['start', 'center', 'end']) {
    const result = calculate([base,peer], {sameDirection:true, sameDepth:true, align});
    assert.equal(result.ok, true);
    const anchors = result.rows.map(row => {
      const coordinates = row.corners.map(project);
      if (align === 'start') return Math.min(...coordinates);
      if (align === 'end') return Math.max(...coordinates);
      return coordinates.reduce((a,b) => a+b)/4;
    });
    close(anchors[0], anchors[1]);
    close(result.rows[1].angle, radians);
    close(result.rows[1].depth, .8);
    close(result.rows[1].length, 4);
  }
});

test('180° 等价方向保留已点名架的 A 面、起始角及四角索引', () => {
  const base = rack('基准', 12, 10);
  const peer = rack('反向', 12, 15, 5, 1, 180);
  peer.corners.push(peer.corners.shift()); // 长边由 P2 → P3 和 P4 → P1 表示
  peer.naming = {edge:3, start:0, rack:7, a:4, b:6};
  const result = calculate([base,peer], {sameDirection:true, sameLength:true, sameDepth:true});
  assert.equal(result.ok,true);
  const row = result.rows.find(row => row.id === peer.id);
  assert.equal(row.axis,1);
  row.corners.forEach((point,i) => point.forEach((n,j) => close(n,peer.corners[i][j])));
});

test('不同进深按实际净距均分，指定净距反向起排只固定新的起排', () => {
  const rows = [rack('中',11,14,5,2), rack('首',10,12,5,1), rack('末',12,21,5,3)];
  const equal = calculate(rows, {spacing:'equal', align:'start'});
  assert.equal(equal.ok,true);
  assert.deepEqual(equal.rows.map(r=>r.id),['首','中','末']);
  close(equal.rows[0].cy*map.resY,12);
  close(equal.rows[2].cy*map.resY,21);
  for(const row of equal.rows.slice(1)) close(row.gap,2.5);
  const reversed = calculate(rows, {spacing:'specified',gap:2,reverse:true});
  assert.equal(reversed.ok,true);
  assert.deepEqual(reversed.rows.map(r=>r.id),['末','中','首']);
  close(reversed.rows[0].cy*map.resY,21);
  close(reversed.rows[1].cy*map.resY,16.5);
  close(reversed.rows[2].cy*map.resY,13);
});

test('平行容差比较任意两排，0.1° 通过，超过时逐架指示', () => {
  for(const spacing of ['specified','equal']) {
    const options = {spacing, gap:1};
    const base = rack('基准',12,12);
    const pair = [base, rack('甲',12,15,5,1,.1)];
    assert.equal(calculate(pair,options).ok,true);
    pair.push(rack('乙',12,18,5,1,-.05));
    const result = calculate(pair,options);
    assert.equal(result.ok,false);
    assert.ok(result.errors.some(e => e.ids.includes('甲') && e.ids.includes('乙') && /同向/.test(e.message)));
    assert.equal(calculate(pair,{...options,sameDirection:true}).ok,true);
  }
});

test('零负净距、固定端排空间不足、中心重合及越界均拒绝整批并保留输入快照', () => {
  const racks = [rack('A',10,12), rack('B',10,15), rack('C',10,18)];
  const tight = [rack('A',10,12,5,2), rack('B',10,12.9,5,2), rack('C',10,14,5,2)];
  const cases = [
    [racks,{spacing:'specified',gap:0}, {}, /净距/],
    [racks,{spacing:'specified',gap:-.1}, {}, /净距/],
    [tight,{spacing:'equal'}, {}, /足够空间/],
    [[racks[0],rack('B',19,12.04)], {}, {}, /0.05/],
    [racks,{spacing:'specified',gap:60}, {}, /地图/],
    [racks,{spacing:'specified',gap:5}, {region:[[4,10],[16,10],[16,20],[4,20]].map(toGrid)}, /限定区域/],
    [[racks[0],rack('B',10,12.5)], {spacing:'keep'}, {}, /所选书架相交/],
  ];
  for(const [selected,options,extra,message] of cases) {
    const before = structuredClone(selected);
    const result = calculate(selected,options,extra);
    assert.equal(result.ok,false);
    assert.ok(result.errors.some(e=>e.ids.length && message.test(e.message)),JSON.stringify(result.errors));
    assert.deepEqual(selected,before);
  }
});

test('未选书架相交只提示，保持原四角。新建矩形固定 P1 及负绕向', () => {
  const selected = rack('基准',10,12);
  const unselected = [rack('短架',9,12,2,.6)];
  const before = structuredClone(unselected);
  const result = calculate([selected],{},{unselected});
  assert.equal(result.ok,true);
  assert.deepEqual(result.warnings[0].ids,['基准','短架']);
  assert.deepEqual(unselected,before);
  const p1 = toGrid([5,5]), p2 = toGrid([10,5]);
  const rectangle = drawShelfRectangle(p1,p2,toGrid([8,4]),map);
  assert.equal(rectangle.error,'');
  const resized = calculate([{id:'草稿',corners:rectangle.corners}],{anchor:'p1',length:6,depth:2});
  assert.equal(resized.ok,true);
  const row = resized.rows[0];
  assert.equal(row.axis,0);
  assert.deepEqual(row.corners.map(metric),[[5,5],[11,5],[11,3],[5,3]]);
});

const defaultRule = {
  numberingMode: 'independent', startRack: 1,
  columnOrder: 'ltr', rowOrder: 'ttb', snake: false,
};

test('区域切换主轴、双方向与蛇形时传递实际行进方向', () => {
  const shelves = [rack('西北', 10, 28), rack('西南', 10, 20),
    rack('东北', 28, 28), rack('东南', 28, 20)];
  const orders = [
    [{}, ['西北','西南','东北','东南'], [[1,-1],[1,-1],[1,-1],[1,-1]]],
    [{ majorAxis:'column', snake:true }, ['西北','西南','东南','东北'], [[1,-1],[1,-1],[1,1],[1,1]]],
    [{ majorAxis:'row' }, ['西北','东北','西南','东南'], [[1,-1],[1,-1],[1,-1],[1,-1]]],
    [{ majorAxis:'row', snake:true }, ['西北','东北','东南','西南'], [[1,-1],[1,-1],[-1,-1],[-1,-1]]],
    [{ majorAxis:'row', snake:true, rowOrder:'btt', columnOrder:'rtl' },
      ['东南','西南','西北','东北'], [[-1,1],[-1,1],[1,1],[1,1]]],
    [{ majorAxis:'column', snake:true, rowOrder:'btt', columnOrder:'rtl' },
      ['东南','东北','西北','西南'], [[-1,1],[-1,1],[-1,-1],[-1,-1]]],
  ];
  for (const [rule, ids, directions] of orders) {
    const ordered = orderRegionShelves(shelves, { ...defaultRule, ...rule }, map);
    assert.deepEqual(ordered.map(({ shelf }) => shelf.id), ids);
    assert.deepEqual(ordered.map(({ direction }) => direction), directions);
  }
  const coincident = rack('old', 10, 10);
  const ties = [{ ...coincident, id:'z-uuid', tieBreakKey:'S001' },
    { ...coincident, id:'a-uuid', tieBreakKey:'S002' }];
  assert.deepEqual(orderRegionShelves(ties, defaultRule, map).map(({ shelf }) => shelf.id),
    ['z-uuid','a-uuid']);
});

test('空区域不推进接续编号，重复前缀和超范围末号均被拦截', () => {
  const shelves = [rack('A', 10, 10), rack('B', 10, 20), rack('C', 20, 20)];
  const regions = [
    { ...defaultRule, id:'R001', prefix:'南区', startRack:48, shelfIds:['A'] },
    { ...defaultRule, id:'R002', prefix:'空区', startRack:800, shelfIds:[] },
    { ...defaultRule, id:'R003', prefix:'北区', majorAxis:'row',
      numberingMode:'continue', shelfIds:['B','C'] },
  ];
  const result = computeRegionalNumbering(regions, shelves, map);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.byShelf.get('B').rackCode, '北区49架');
  assert.equal(result.byShelf.get('C').rackCode, '北区50架');
  assert.equal(result.byRegion.get('R002').endRack, null);
  const firstOccupied = computeRegionalNumbering(regions.slice(1), shelves, map);
  assert.equal(firstOccupied.byRegion.get('R003').startRack, 1);
  const duplicate = [{ ...regions[0], prefix:'北区' }, ...regions.slice(1)];
  assert.match(computeRegionalNumbering(duplicate, shelves, map).error, /已被使用/);
  const overflow = [{ ...regions[0], startRack:Number.MAX_SAFE_INTEGER }, ...regions.slice(1)];
  assert.match(computeRegionalNumbering(overflow, shelves, map).error, /安全整数/);
  const unsupported = [{ ...regions[0], majorAxis:'diagonal' }, ...regions.slice(1)];
  assert.match(computeRegionalNumbering(unsupported, shelves, map).error, /编号规则无效/);
});

test('书架标签按实际排号标注四角的面、端别和节数，反转后与导出点名一致', () => {
  const first = { ...rack('named', 10, 16), naming: { edge: 0, start: 1, a: 4, b: 5 } };
  const pending = rack('pending', 10, 12);
  const unassigned = { ...rack('unassigned', 22, 12), displayCode: 'S003', naming: first.naming };
  const shelves = [first, pending, unassigned];
  const region = { ...defaultRule, id: 'r1', prefix: '1区', shelfIds: [first.id, pending.id] };
  for (const reverse of [false, true]) {
    const regions = [reverse ? { ...region, columnOrder: 'rtl', rowOrder: 'btt' } : region];
    const labels = describeShelfLabels(regions, shelves, map);
    assert.ok(labels.ok, labels.error);
    assert.deepEqual(labels.byRegion.get('r1'), {
      startRack: 1, endRack: 2, shelfIds: reverse ? [pending.id, first.id] : [first.id, pending.id],
      effectiveStartRack: 1, effectivePrefix: '1区', continueFromRegionId: null,
    });
    const named = labels.byShelf.get(first.id);
    assert.equal(named.rackCode, reverse ? '1区2架' : '1区1架');
    assert.equal(named.aEdge, reverse ? 2 : 0);
    assert.deepEqual([named.aColumns, named.bColumns], reverse ? [5, 4] : [4, 5]);
    assert.equal(named.columnsConfirmed, true);
    const faces = reverse ? ['B', 'B', 'A', 'A'] : ['A', 'A', 'B', 'B'];
    assert.deepEqual(named.corners.map(corner => corner.face), faces);
    assert.deepEqual(named.corners.map(corner => corner.end), ['E', 'S', 'E', 'S']);
    assert.deepEqual(named.corners.map(corner => corner.gridXY), first.corners);
    const automatic = labels.byShelf.get(pending.id);
    assert.equal(automatic.columnsConfirmed, true);
    assert.deepEqual([automatic.aColumns, automatic.bColumns], [6, 6]);
    assert.deepEqual(automatic.corners.map(corner => corner.face), faces);
    const slots = reverse ? ['B面6列E', 'B面1列S', 'A面1列S', 'A面6列E']
      : ['A面1列S', 'A面6列E', 'B面6列E', 'B面1列S'];
    assert.deepEqual(automatic.corners.map(corner => corner.displayName),
      slots.map(slot => automatic.rackCode + slot));
    const free = labels.byShelf.get(unassigned.id);
    assert.deepEqual([free.regionId, free.rackCode, free.aEdge], [null, null, null]);
    assert.ok(free.corners.every(corner => corner.face === null && corner.end === null && !corner.formal));
    assert.equal(shelfCornerName(free, 0), '未归区 · 点名待确认');
    const exported = describeShelfNodes(regions, shelves, map);
    for (const { shelfId, nodes } of exported.shelves) {
      for (const [slot, node] of nodes.entries()) {
        const shelfLabel = labels.byShelf.get(shelfId);
        const { face, end, ...label } = shelfLabel.corners[node.cornerIndex];
        assert.deepEqual(label, node);
        if (shelfLabel.regionId) assert.deepEqual([face, end], [slot < 2 ? 'A' : 'B', slot % 2 ? 'E' : 'S']);
        if (node.formal) {
          assert.equal(shelfCornerName(shelfLabel, node.cornerIndex), node.displayName);
        }
      }
    }
  }
});

test('编号预览按 A/B 面的 S/E 槽位显示点名，区分同名自定义区域和未归区', () => {
  const group = '未分配区域';
  const record = suffixes => ({ group, displayNames: suffixes.map(suffix => group + '7架' + suffix) });
  assert.equal(formatNumberingChange(null), '—');
  assert.equal(formatNumberingChange({ group, displayNames: ['S003-P1', 'S003-P2', 'S003-P3', 'S003-P4'] }),
    '未归区 · 点名待确认');
  assert.equal(formatNumberingChange(record(['-P4', '-P3', '-P2', '-P1'])),
    `${group} · ` + ['A面S', 'A面E', 'B面S', 'B面E'].map(slot => `${group}7架${slot} · 点名待确认`).join('、'));
  assert.equal(formatNumberingChange(record(['A面1列S', 'A面4列E', 'B面1列S', 'B面5列E'])),
    `${group} · ` + ['A面1列S', 'A面4列E', 'B面1列S', 'B面5列E'].map(slot => `${group}7架${slot}`).join('、'));
  const customGroup = '历史列S空间';
  assert.equal(formatNumberingChange({ group: customGroup, displayNames: [customGroup + '7架A面1列S'] }),
    '历史列S空间 · 历史列S空间7架A面1列S');
  assert.equal(formatNumberingChange({ group, displayNames: ['7架A面3列S'] }), `${group} · 7架A面3列S`);
});

test('四角编辑端别按原角点索引固定，坐标显示和单轴回算沿用导出校准', () => {
  assert.deepEqual([0, 1, 2, 3].map(index => geometryCornerName(1, index)),
    ['长边二 · 末端', '长边一 · 起端', '长边一 · 末端', '长边二 · 起端']);
  const point = [2.345678, 7.654321];
  const parse = { originM: [1.2345, -6.54321], resolutionM: [0.05, -0.08] };
  const offsets = { x: -3.21, y: 4.56 };
  assert.deepEqual(formatCornerCoordinates(point, parse, offsets), ['-1.858', '-2.596']);
  const values = calibratedCornerCoordinates(point, parse, offsets);
  for (const axis of [0, 1]) close(cornerGridAxis(values[axis], axis, parse, offsets), point[axis]);
  assert.equal(formatCornerCoordinates(point, parse), null);
  assert.equal(calibratedCornerCoordinates([NaN, 2], parse, offsets), null);
  assert.ok(Number.isNaN(cornerGridAxis(3, 0, { ...parse, resolutionM: [0, 0.08] }, offsets)));
});

test('重新划区沿用旧区顺序，拆分合并取共同架最多的配对，新区沿用识别顺序', () => {
  const first = { id: 'r1', shelfIds: ['a', 'b', 'c'], prefix: '楼东', prefixCustom: true, startRack: 30 };
  const second = { id: 'r2', shelfIds: ['d', 'e'], prefix: '2区', prefixCustom: false };
  const empty = { id: 'r3', shelfIds: [] };
  const previous = [first, second, empty];
  const before = structuredClone(previous);
  const all = matchRegroupedRegions(previous, [second.shelfIds, first.shelfIds]);
  assert.deepEqual(all, {
    matches: [{ region: first, shelfIds: first.shelfIds }, { region: second, shelfIds: second.shelfIds }],
    newGroups: [], removedRegions: [empty],
  });
  const split = matchRegroupedRegions(previous, [['a'], ['x'], ['b', 'c'], ['d', 'e'], ['y']]);
  assert.deepEqual(split, {
    matches: [{ region: first, shelfIds: ['b', 'c'] }, { region: second, shelfIds: ['d', 'e'] }],
    newGroups: [['a'], ['x'], ['y']], removedRegions: [empty],
  });
  const merged = matchRegroupedRegions(previous, [['a', 'd', 'e'], ['z']]);
  assert.deepEqual(merged, {
    matches: [{ region: second, shelfIds: ['a', 'd', 'e'] }],
    newGroups: [['z']], removedRegions: [first, empty],
  });
  assert.deepEqual(previous, before);
});

test('重新划区重合数并列时先取旧区顺序，再取识别分组顺序', () => {
  const first = { id: 'r1', shelfIds: ['a', 'b'] };
  const second = { id: 'r2', shelfIds: ['c', 'd'] };
  const result = matchRegroupedRegions([first, second], [['a', 'c'], ['b'], ['d']]);
  assert.deepEqual(result, {
    matches: [{ region: first, shelfIds: ['a', 'c'] }, { region: second, shelfIds: ['d'] }],
    newGroups: [['b']], removedRegions: [],
  });
});

test('拉框、叠加快捷排布、连续复制、精度与合并沿用原几何规则', () => {
  const first = rack('A', 12, 15, 4, .7, 12);
  const second = rack('B', 12, 17, 4, .7, 12);
  const initial = structuredClone([first, second]);
  const lower = toGrid([11, 14]), upper = toGrid([13, 18]);
  assert.deepEqual(shelvesInBox([first, second], [upper, lower]), ['A','B']);
  assert.deepEqual(shelvesInBox([first, second], [upper, upper]), []);
  const options = quickLayoutOptions('center', quickLayoutOptions('sameDepth', quickLayoutOptions('spacing')));
  assert.deepEqual(options, {
    sameDirection:false, sameLength:false, sameDepth:true, align:'center', spacing:'equal',
  });
  const rows = [toGrid([20, 20]), toGrid([20, 24])].map(center => copyShelfRectangle(first, center, map));
  for (const [index, copy] of rows.entries()) {
    assert.equal(copy.error, '');
    const [x, y] = metric(quadCenter(copy.corners));
    close(x, 20);
    close(y, 20 + index * 4);
    assert.ok(twiceArea(copy.corners) < 0);
  }
  assert.equal(copyShelfRectangle(first, [-5, -5], map).corners, null);
  const merged = mergedCorners(first, second, map);
  assert.ok(merged);
  assert.ok([...first.corners, ...second.corners].every(point => hitQuad(point, merged)));
  assert.deepEqual([first, second], initial);
});

test('规范快照按区域排序并保留显式清空 A/B 的迁移架，跳过已删除或合并架', () => {
  const makeShelf = (id, displayCode, y, fields) => ({
    id, displayCode, businessCode:'客户业务编号', regionId:'north', lifecycle:'active',
    cornersGrid:rack(id, 10, y).corners, faceConfig:null, ...fields,
  });
  const snapshot = {
    shelves:[
      makeShelf('one','S001',24,{ source:{ legacyId:'S001', namingCleared:true } }),
      makeShelf('two','S002',20,{}),
      makeShelf('three','S003',18,{ lifecycle:'deleted' }),
      makeShelf('four','S004',15,{ lifecycle:'merged' }),
      makeShelf('five','S005',10,{ regionId:null }),
      makeShelf('six','S006',6,{ regionId:'south' }),
    ],
    regions:[
      { id:'north', displayCode:'R007', prefix:'北厅', order:1,
        rule:{...defaultRule, numberingMode:'continue', defaultFaceConfig:{ edge:0, start:1, a:7, b:7 }} },
      { id:'south', displayCode:'R003', prefix:'南厅', order:0,
        rule:{...defaultRule, startRack:11} },
    ],
  };
  const result = describeSnapshotNodes(snapshot, map);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.shelves.map(shelf => [shelf.shelfId, shelf.group]),
    [['six','南厅'],['one','北厅'],['two','北厅'],['five','未分配区域']]);
  const [[six], [one], [two], [five]] = result.shelves.map(shelf => shelf.nodes);
  assert.equal(six.displayName, '南厅11架A面1列S');
  assert.match(one.displayName, /^北厅12架-P/);
  assert.match(two.displayName, /^北厅13架A面1列S$/);
  assert.deepEqual(five, {
    cornerIndex:0, displayName:'S005-P1', gridXY:snapshot.shelves[4].cornersGrid[0], formal:false,
  });
  assert.notStrictEqual(five.gridXY, snapshot.shelves[4].cornersGrid[0]);
});

function sample(name) {
  return readFileSync(new URL('../../../stmc-map/' + name, import.meta.url));
}

// Independent fixture reader for the two fixed reference files. T02 checks
// the production parser separately, and the pipeline joins them in T05.
function referenceGrid(name) {
  const bytes = sample(name);
  const field = key => {
    const offset = bytes.indexOf(key) + key.length;
    return Number(bytes.toString('ascii', offset + 2, offset + 2 + bytes.readUInt16LE(offset)));
  };
  const width = field('dimension_width');
  const height = field('dimension_height');
  const start = bytes.indexOf('explore') + 'explore'.length;
  return {
    width, height, resX:field('resolution_x'), resY:field('resolution_y'),
    originX:field('origin_x'), originY:field('origin_y'), offsetDelta:0,
    grid:new Int8Array(bytes.buffer, bytes.byteOffset + start, width * height),
  };
}

test('诸暨旧基线 66 架、54 架正式点名与 264 行节点结构逐项匹配', () => {
  const floor = referenceGrid('二楼20261112.stcmx');
  const key = 'shelf-review-v1/1756791/705882688';
  const { base, exclusionBounds } = detectBaseShelves(floor);
  assert.ok(base.every(shelf => !shelf.naming));
  applyVerifiedShelfBounds(base, key, floor);
  applyVerifiedShelfNaming(base, key, floor);
  const automatic = loadAutoSparseShelves(floor.grid, [...exclusionBounds, ...base], floor);
  const shelves = [...base, ...automatic];
  assert.equal(automatic.length, 0);
  assert.equal(shelves.length, 66);
  assert.equal(shelves.filter(shelf => shelf.hasVerifiedNaming).length, 54);
  assert.equal(createHash('sha256').update(JSON.stringify(shelves.map(shelf => [shelf.id, shelf.corners]))).digest('hex'),
    'acbb10dec5261d2890530b7c8b315c86938ade64c4aa958c83abb81f434466e1');
  const planned = planRegionMutation({ regions:[], shelves, map:floor, action:{ type:'auto' } });
  assert.equal(planned.ok, true, planned.error);
  assert.deepEqual(planned.regions.map(region => region.shelfIds.length), [30,24]);
  const described = describeShelfNodes(planned.regions, shelves, floor);
  assert.equal(described.ok, true, described.error);
  const positions = new Map(shelves.map(shelf => [shelf.id, shelf.corners]));
  const traversed = described.shelves.flatMap(({ shelfId, group, nodes }) => nodes.map(node => {
    assert.deepEqual(node.gridXY, positions.get(shelfId)[node.cornerIndex]);
    assert.equal(node.formal, /架[AB]面/.test(node.displayName));
    const [x, y] = node.gridXY;
    return [
      node.displayName, group,
      (floor.originX + x * floor.resX).toFixed(3), (floor.originY + y * floor.resY).toFixed(3),
    ];
  }));
  assert.equal(traversed.length, 264);
  assert.equal(traversed.filter(([name]) => /架[AB]面/.test(name)).length, 216);
  const expected = sample('plan/节点CSV导出验收/诸暨二楼-正式点名.csv').toString('utf8')
    .trim().split('\r\n').slice(1).map(line => {
      const [, name, , group, x, y] = line.split(',');
      return [name, group, x, y];
    });
  assert.deepEqual(traversed, expected);
});

test('稀疏补检保留 5 个稳定候选，局部识别发现已删除冲突', () => {
  const floor = referenceGrid('data/20261119-5.stcm');
  const { base, automatic } = detectShelfCandidates(floor);
  assert.equal(base.length, 142);
  assert.equal(automatic.length, 5);
  assert.equal(new Set(automatic.map(shelf => shelf.id)).size, 5);
  assert.ok(automatic.every(shelf => /^P\d+_\d+$/.test(shelf.id)));
  const box = [[2335,1365],[2430,1365],[2430,1065],[2335,1065]];
  const fitted = runLocalFit({ methodId:'sparse-pairs', grid:floor.grid, map:floor, boxCorners:box });
  assert.equal(fitted.error, undefined);
  const matches = classifyLocalShelfFits({
    ...fitted, box, map:floor, shelves:[...base,...automatic.slice(1)], removed:[automatic[0]],
  });
  assert.deepEqual(matches.map(match => match.targetId), automatic.slice(0,3).map(shelf => shelf.id));
  assert.equal(matches[0].status, 'conflict');
  assert.match(matches[0].message, /已删除/);
  assert.ok(matches.slice(1).every(match => ['same','match'].includes(match.status)));

  const [suppressed, explicit] = automatic;
  const manual = [
    { id:'M001', corners:suppressed.corners },
    { id:'M002', corners:explicit.corners },
  ];
  const candidates = [...automatic, ...manual];
  const annotations = { regions:[{ shelfIds:[explicit.id] }] };
  const result = suppressUnrecordedSparseShelves(candidates, automatic, [], annotations);
  assert.deepEqual(result.map(shelf => shelf.id), [...automatic.slice(1), ...manual].map(shelf => shelf.id));
});

test('区域包含以有效书架的全部四角为准，外接框保留边界容差', () => {
  const west = { id: 'R001', corners: [[0, 20], [20, 20], [20, 0], [0, 0]] };
  const east = { id: 'R002', corners: [[10, 20], [30, 20], [30, 0], [10, 0]] };
  const partial = { id: '部分', corners: [[5, 8], [12, 8], [12, 3], [5, 3]] };
  const touching = { id: '边界相触', corners: [[5, 13], [10, 13], [10, 9], [5, 9]] };
  const contained = { id: '容差内', regionId: null, corners: [[11, 7], [20 + 2e-10, 7], [20 + 2e-10, 2], [11, 2]] };
  const outside = { ...contained, id: '容差外', corners: contained.corners.map(([x, y]) => [x + 1e-9, y]) };
  assert.ok(contained.corners.every(point => hitQuad(point, west.corners)));
  assert.deepEqual(findRegionShelfConflicts([west, east], [
    partial, touching, contained, outside, { ...contained, id: '已删除', lifecycle: 'deleted' },
  ]), [{ shelf: contained, regions: [west, east] }]);
});

test('自动留边可以与另一区域交叠，完整包含同一书架时退回紧边界', () => {
  const make = (id, x) => ({ id, corners: [[x, 25], [x + 15, 25], [x + 15, 20], [x, 20]] });
  const first = make('S001', 20);
  const second = make('S002', 22);
  const create = shelves => {
    const a = planRegionMutation({ map, shelves, regions: [], action: { type: 'create', shelfIds: [first.id] } });
    assert.equal(a.ok, true, a.error);
    const b = planRegionMutation({ map, shelves, regions: a.regions, action: { type: 'create', shelfIds: [second.id] } });
    assert.equal(b.ok, true, b.error);
    return b.regions;
  };
  const tight = create([first, second]);
  assert.deepEqual(tight.map(({ corners }) => corners.length), [4, 4]);
  const padded = create([first, make(second.id, 36)]);
  assert.ok(padded.every(({ corners }) => corners.length > 4));
  assert.ok(Math.max(...padded[0].corners.map(([x]) => x)) > Math.min(...padded[1].corners.map(([x]) => x)));
});
