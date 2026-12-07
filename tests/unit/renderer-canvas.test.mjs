import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeSnapshotNodes } from '../../src/shared/annotations/index.js';
import { polygonError, quadError } from '../../src/shared/annotations/geometry.js';
import { buildRegionManifest } from '../../src/shared/exports/index.js';
import { createViewTransform, mapMetrics } from '../../src/shared/map/index.js';
import {
  createRasterCache, drawMap, encodeMapPng, encodeRegionPng, fitMapView, hitTestAuxiliary, hitTestCorner, hitTestMap,
  mapPointer, mapScaleBar, resizeMapView, zoomMapAt, PNG_EXPORT_LIMITS, validatePngDimensions,
} from '../../src/renderer/canvas/index.js';
import { clampRecognitionBox, createShelfLabelCache } from '../../src/renderer/workbench/core/canvas-surface.js';
import { shelfCornerName } from '../../src/renderer/workbench/views/shelf-corners.js';
import { adoptableCandidateIds, buildRecognitionOverlays, selectAllState } from
  '../../src/renderer/workbench/views/tools/recognition.js';

const parse = {
  width: 8, height: 6, originM: [4, 5], resolutionM: [0.1, 0.2],
  effectiveOffsetBytes: 444, deltaBytes: 0,
};
const grid = Int8Array.from({ length: parse.width * parse.height }, (_, index) => index - 17);
const boundaryGrid = [[0.7, 0.7], [6.3, 0.7], [0.7, 4.3]];
const cornersGrid = [[1.125, 2.25], [3.625, 2.25], [3.625, 1.125], [1.125, 1.125]];
const region = { id: 'r1', displayCode: 'R001', name: '南厅', prefix: '1区', revision: 1, boundaryGrid };
const makeShelf = (id, displayCode, lifecycle = 'active') => ({
  id, displayCode, lifecycle, cornersGrid, reviewState: 'pending', faceConfig: { edge: 3 },
});
const snapshot = {
  regions: [region],
  shelves: [makeShelf('s1', 'S001'), makeShelf('s2', 'S002'), makeShelf('archived', 'S003', 'deleted')],
};
const viewport = { width: 160, height: 120 };

function closePoint(actual, expected) {
  assert.ok(actual.every((value, i) => Math.abs(value - expected[i]) < 1e-9),
    `${actual} does not match ${expected}`);
}

class RecordedCanvas {
  static encodings = [];
  static allocations = [];

  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.backing = [width, height];
    this.labels = [];
    this.draws = [];
    this.operations = [];
    this.paths = [];
    this.transforms = [[1, 0, 0, 1, 0, 0]];
    const canvas = this;
    this.context = {
      setTransform(...matrix) { canvas.transforms.push(matrix); },
      fillRect() {},
      beginPath() { this.points = []; },
      moveTo(...point) { this.points.push(point); },
      lineTo(...point) { this.points.push(point); },
      closePath() {},
      arc(x, y, radius) { (canvas.arcs ??= []).push({ x, y, radius }); },
      rect() {},
      clip() {},
      fill() {},
      stroke() {
        canvas.operations.push(this.strokeStyle);
        canvas.paths.push({ stroke: this.strokeStyle, points: this.points });
      },
      save() {},
      restore() {},
      setLineDash() {},
      drawImage(source, ...args) { canvas.draws.push({ source, args }); },
      createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
      putImageData(image) { canvas.image = image; },
      fillText(text, ...coordinates) {
        canvas.labels.push({ text, coordinates, align: this.textAlign, matrix: canvas.transforms.at(-1) });
      },
      strokeText() {},
      measureText(text) { return { width: text.length * 7 }; },
    };
    RecordedCanvas.allocations.push(this);
  }

  getContext(kind) {
    assert.equal(kind, '2d');
    return this.context;
  }

  async convertToBlob({ type }) {
    RecordedCanvas.encodings.push(this);
    return new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0)], { type });
  }
}

function recordCanvas(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
  Object.defineProperty(globalThis, 'OffscreenCanvas', { value: RecordedCanvas, configurable: true });
  RecordedCanvas.encodings.length = 0;
  RecordedCanvas.allocations.length = 0;
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'OffscreenCanvas', original);
    else delete globalThis.OffscreenCanvas;
  });
}

test('同一小数角点在默认、镜像和 90° 旋转视图命中相同原图坐标', () => {
  const corner = cornersGrid[0];
  const modes = [{}, { flipX: true }, { flipY: false }, { rotation: 90, flipX: true }];
  for (const mode of modes) {
    const view = fitMapView(parse, viewport, mode);
    const transform = createViewTransform(parse, view);
    const screen = transform.gridToScreen(corner);
    const target = hitTestMap(screen, { parse, view, snapshot });
    assert.equal(target.kind, 'shelf');
    assert.equal(target.id, 's2');
    closePoint(target.gridXY, corner);
    const pointer = mapPointer(screen, { parse, view });
    assert.equal(pointer.inside, true);
    closePoint(pointer.worldXY, [4.1125, 5.45]);
    assert.equal(hitTestCorner(screen, { parse, view, corners: cornersGrid }).index, 0);
    const regionPoint = transform.gridToScreen([1, 3.8]);
    assert.equal(hitTestMap(regionPoint, { parse, view, snapshot }).kind, 'region');
    const empty = transform.gridToScreen([7, 5]);
    assert.equal(hitTestMap(empty, { parse, view, snapshot }).kind, 'empty');
  }
});

test('屏幕指针缩放、调整分栏和比例尺都通过同一个变换换算', () => {
  const view = fitMapView(parse, viewport, { rotation: 90, flipX: true });
  const pointer = [95, 62];
  const before = createViewTransform(parse, view);
  const zoomed = zoomMapAt(parse, view, pointer, view.scale * 2.7);
  const after = createViewTransform(parse, zoomed);
  closePoint(after.screenToGrid(pointer), before.screenToGrid(pointer));

  const next = { width: 240, height: 160 };
  const resized = resizeMapView(parse, zoomed, viewport, next);
  closePoint(createViewTransform(parse, resized).screenToGrid([120, 80]),
    after.screenToGrid([80, 60]));
  const bar = mapScaleBar(parse, zoomed);
  assert.ok(Math.abs(bar.metres - bar.pixels * 0.2 / zoomed.scale) < 1e-9);
});

test('识别框选在反向拖拽、镜像和旋转下保持合法绕向并裁剪至地图边缘', () => {
  const modes = [{}, { flipX: true }, { flipY: false }, { rotation: 90 }, { rotation: 180 }, { rotation: 270 },
    { rotation: 90, flipX: true, flipY: false }];
  const cases = [
    { endpoints: [[1, 2], [4, 4]], expected: [[1, 2], [1, 4], [4, 4], [4, 2]] },
    { endpoints: [[-2, -3], [9, 8]], expected: [[-0.5, -0.5], [-0.5, 5.5], [7.5, 5.5], [7.5, -0.5]] },
  ];
  for (const mode of modes) {
    const transform = createViewTransform(parse, fitMapView(parse, viewport, mode));
    for (const { endpoints, expected } of cases) {
      const projected = endpoints.map(transform.gridToScreen);
      for (const [[x0, y0], [x1, y1]] of [projected, projected.toReversed()]) {
        const points = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(transform.screenToGrid);
        const box = clampRecognitionBox(points, parse);
        assert.ok(box);
        box.forEach((point, i) => closePoint(point, expected[i]));
        assert.equal(polygonError(box, parse), '');
        assert.equal(quadError(box, -1, parse), '');
      }
    }
  }
  assert.equal(clampRecognitionBox([[-2, 0], [-2, 3], [-1, 3], [-1, 0]], parse), null);
  assert.equal(clampRecognitionBox([[2, 1], [2, 4], [2.75, 4], [2.75, 1]], parse), null);
  assert.equal(clampRecognitionBox([[2, 1], [2, 1.75], [5, 1.75], [5, 1]], parse), null);
});

test('识别全选只包含可采用项，支持半选与只读，并绘制全部 45 个已选轮廓', () => {
  const rows = Array.from({ length: 45 }, (_, index) => ({
    id: String(index), status: index % 2 ? 'new' : 'match', corners: cornersGrid,
  }));
  const blocked = [
    { id: 'same', status: 'same' }, { id: 'conflict', status: 'conflict' },
    { id: 'locate', status: 'new', adoptable: false }, { id: 'issue', message: '待复核' },
  ];
  const displayed = [...rows, ...blocked];
  const ids = adoptableCandidateIds(displayed);
  assert.deepEqual(ids, rows.map(row => row.id));
  assert.deepEqual(selectAllState(displayed, new Set(), false),
    { checked: false, indeterminate: false, disabled: false });
  assert.deepEqual(selectAllState(displayed, new Set(ids.slice(0, 1)), false),
    { checked: false, indeterminate: true, disabled: false });
  assert.deepEqual(selectAllState(displayed, new Set(ids), false),
    { checked: true, indeterminate: false, disabled: false });
  assert.deepEqual(selectAllState(displayed, new Set(), true),
    { checked: false, indeterminate: false, disabled: true });
  assert.deepEqual(selectAllState(blocked, new Set(ids), false),
    { checked: false, indeterminate: false, disabled: true });

  const overlays = buildRecognitionOverlays({ range: 'all', result: { rows: displayed },
    selected: new Set(ids), objects: new Map(), manualSparse: false });
  assert.equal(overlays.length, 45);
  assert.ok(overlays.every(overlay => overlay.points === cornersGrid));
});

test('DPR 2 视口中保持几何翻转，区域、书架、端点和预览文字正立', t => {
  recordCanvas(t);
  const canvas = new RecordedCanvas(1, 1);
  const view = fitMapView(parse, viewport, { rotation: 90, flipX: true });
  const frame = drawMap(canvas, {
    parse, grid, snapshot, view, viewport, dpr: 2,
    selection: { shelfIds: ['s2'], cornerNames: [0, 1, 2, 3].map(index => shelfCornerName(undefined, index)) },
    overlays: [{ points: cornersGrid, dash: [5, 3], labels: [{ point: [1, 2], text: '预览' }] }],
  });
  assert.equal(canvas.width, 320);
  assert.equal(canvas.height, 240);
  assert.deepEqual(canvas.transforms[2], frame.transform.forward.map(value => value * 2));
  assert.ok(canvas.labels.length >= 8);
  for (const { matrix } of canvas.labels) assert.deepEqual(matrix, [2, 0, 0, 2, 0, 0]);
  const names = canvas.labels.map(record => record.text);
  for (const label of ['南厅', 'S002', '未归区 · 点名待确认', '预览']) assert.ok(names.includes(label));
  assert.ok(!names.includes('S003'));
});

test('辅助图层与米制圆弧按原图坐标绘制，隐藏辅助时保留测量叠加', t => {
  recordCanvas(t);
  const auxiliaries = [
    { id: 'point', displayCode: 'A001', kind: 'point', pointGrid: [1, 4] },
    { id: 'line', displayCode: 'A002', kind: 'line', startGrid: [1, 1], endGrid: [1, 4] },
    { id: 'rect', displayCode: 'A003', kind: 'rect', cornersGrid },
    { id: 'circle', displayCode: 'A004', kind: 'circle', centerGrid: [5, 3], radiusM: 0.2 },
  ];
  const view = fitMapView(parse, viewport, { rotation: 90, flipX: true });
  const transform = createViewTransform(parse, view);
  const scene = { ...snapshot, auxiliaries };
  const options = { parse, snapshot: scene, view };
  assert.equal(hitTestAuxiliary(transform.gridToScreen([6.9, 3]), options).id, 'circle');
  assert.equal(hitTestAuxiliary(transform.gridToScreen([5, 4.1]), options), null);
  assert.equal(hitTestAuxiliary(transform.gridToScreen([1, 4]), { ...options, kinds: ['point'] }).id, 'point');
  assert.equal(hitTestAuxiliary(transform.gridToScreen([1, 3]), options).id, 'line');
  assert.equal(hitTestAuxiliary(transform.gridToScreen([2, 2]), options).id, 'rect');
  assert.equal(hitTestAuxiliary(transform.gridToScreen([5, 3]), { ...options, showAuxiliaries: false }), null);

  for (const showAuxiliaries of [true, false]) {
    const canvas = new RecordedCanvas(1, 1);
    drawMap(canvas, { ...options, grid, viewport, showAuxiliaries, overlays: [{ stroke: '#FFD15C',
      arcs: [{ centerGrid: [5, 3], radiusM: 0.2, startRad: 0, sweepRad: Math.PI / 2 }],
      rightAngles: [{ vertexGrid: [5, 3], directionPoints: [[7, 3], [5, 4]] }], snapPoint: [5, 3],
    }] });
    const circle = canvas.paths.find(item => item.stroke === '#63B3ED' && item.points.length === 65);
    assert.equal(Boolean(circle), showAuxiliaries);
    assert.equal(canvas.labels.some(item => item.text === 'A004'), showAuxiliaries);
    if (circle) {
      closePoint(circle.points[0], [7, 3]);
      closePoint(circle.points[16], [5, 4]);
    }
    const arc = canvas.paths.find(item => item.stroke === '#FFD15C' && item.points.length === 17);
    closePoint(arc.points.at(-1), [5, 4]);
    assert.ok(canvas.paths.some(item => item.stroke === '#FFD15C' && item.points.length === 3));
  }
});

test('画布使用区域架号，排号方向反转后 A/B 面随节点命名换边', t => {
  recordCanvas(t);
  const getLabels = createShelfLabelCache();
  const labelViewport = { width: 240, height: 180 };
  const view = fitMapView(parse, labelViewport);
  const active = { ...snapshot.shelves[1], regionId: region.id, faceConfig: { edge: 0, a: 4, b: 5 } };
  const centres = [];
  for (const [revision, rowOrder] of ['ttb', 'btt'].entries()) {
    const rule = { numberingMode: 'independent', startRack: 1, majorAxis: 'column', columnOrder: 'ltr', rowOrder, snake: false };
    const versionSnapshot = { regions: [{ ...region, order: 0, rule }], shelves: [snapshot.shelves[0], active] };
    const result = getLabels({ sessionId: 'session', versionId: 'version', revision, snapshot: versionSnapshot, parse });
    assert.ok(result.ok);
    const canvas = new RecordedCanvas(1, 1);
    const frame = drawMap(canvas, { parse, grid, snapshot: versionSnapshot, view, viewport: labelViewport,
      selection: { shelfIds: [active.id] }, shelfLabels: result.byShelf });
    const rendered = new Map(canvas.labels.map(({ text, coordinates }) => [text, coordinates]));
    assert.ok(rendered.has('1区1架'));
    assert.ok(rendered.has('S001'));
    assert.ok(!rendered.has('S002'));
    const exported = describeSnapshotNodes(versionSnapshot, mapMetrics(parse)).shelves.find(shelf => shelf.shelfId === active.id);
    for (const face of ['A', 'B']) {
      const [start, end] = exported.nodes.filter(node => node.displayName.includes(`${face}面`)).map(node => node.gridXY);
      const midpoint = start.map((value, i) => (value + end[i]) / 2);
      assert.ok(rendered.has(face));
      closePoint(rendered.get(face), frame.transform.gridToScreen(midpoint));
    }
    centres.push(rendered.get('A'));
  }
  assert.notDeepEqual(centres[0], centres[1]);
});

test('选中单面架时画布只标注有效面，节点仍沿用系统点名', t => {
  recordCanvas(t);
  const labelViewport = { width: 240, height: 240 };
  const view = fitMapView(parse, labelViewport, { rotation: 90, flipX: true });
  const active = { ...snapshot.shelves[0], regionId: region.id, faceConfig: { edge: 0, a: 4, b: 5 } };
  const rule = { numberingMode: 'independent', startRack: 1, majorAxis: 'column', columnOrder: 'ltr', rowOrder: 'ttb', snake: false };
  const getLabels = createShelfLabelCache();
  const regions = [{ ...region, order: 0, rule }];
  const original = describeSnapshotNodes({ regions, shelves: [active] }, mapMetrics(parse));
  for (const [revision, [faceMode, expected]] of [['double', ['A', 'B']], ['singleA', ['A']], ['singleB', ['B']]].entries()) {
    const current = { regions, shelves: [{ ...active, faceMode, businessCode: '010101001', businessCodeScheme: 'structured' }] };
    const labels = getLabels({ sessionId: 'session', versionId: 'version', revision, snapshot: current, parse });
    const canvas = new RecordedCanvas(1, 1);
    drawMap(canvas, { parse, grid, snapshot: current, view, viewport: labelViewport,
      selection: { shelfIds: [active.id] }, shelfLabels: labels.byShelf });
    assert.deepEqual(canvas.labels.map(item => item.text).filter(text => text === 'A' || text === 'B'), expected);
    assert.deepEqual(describeSnapshotNodes(current, mapMetrics(parse)), original);
  }
});

test('四角点名在镜像和旋转后仍对应原角点，由编号开关控制', t => {
  recordCanvas(t);
  const labelViewport = { width: 420, height: 300 };
  const shelf = { ...snapshot.shelves[1], regionId: region.id, faceConfig: { edge: 0, a: 4, b: 5 } };
  const rule = { numberingMode: 'independent', startRack: 1, majorAxis: 'column', columnOrder: 'ltr',
    rowOrder: 'ttb', snake: false };
  const versionSnapshot = { regions: [{ ...region, order: 0, rule }], shelves: [shelf] };
  const { byShelf } = createShelfLabelCache()({ snapshot: versionSnapshot, parse });
  const label = byShelf.get(shelf.id);
  const points = label.corners;
  const names = points.map(({ cornerIndex }) => shelfCornerName(label, cornerIndex));
  for (const mode of [{}, { flipX: true }, { flipY: false }, { rotation: 90 }, { rotation: 90, flipX: true }]) {
    const view = fitMapView(parse, labelViewport, mode);
    const options = { parse, grid, snapshot: versionSnapshot, view, viewport: labelViewport, shelfLabels: byShelf };
    for (const showCornerNumbers of [false, true]) {
      const canvas = new RecordedCanvas(1, 1);
      const { transform } = drawMap(canvas, { ...options, dpr: 2,
        selection: { shelfIds: [shelf.id], cornerNames: showCornerNumbers ? names : undefined } });
      const mapped = points.map(point => transform.gridToScreen(point.gridXY));
      const center = [0, 1].map(axis => mapped.reduce((sum, position) => sum + position[axis] / mapped.length, 0));
      for (const [index, text] of names.entries()) {
        const [x, y] = mapped[index];
        const name = canvas.labels.find(row => row.text === text);
        assert.equal(Boolean(name), showCornerNumbers);
        if (!name) continue;
        const [labelX, labelY] = name.coordinates;
        assert.ok((labelX - x) * (x - center[0]) + (labelY - y) * (y - center[1]) > 0);
        const width = text.length * 7;
        const left = name.align === 'left' ? labelX : name.align === 'right' ? labelX - width : labelX - width / 2;
        const right = left + width;
        const dx = Math.max(0, left - x, x - right);
        const dy = Math.max(0, Math.abs(labelY - y) - 7);
        assert.ok(Math.hypot(dx, dy) > 11, `第 ${index + 1} 角点名覆盖悬停外环`);
      }
      assert.ok(canvas.labels.every(row => !row.text.endsWith(' px')));
    }
  }
});

test('编辑四角绘制四个控制点和单个悬停外环', t => {
  recordCanvas(t);
  const canvas = new RecordedCanvas(1, 1);
  const view = fitMapView(parse, viewport);
  drawMap(canvas, { parse, grid, snapshot, view, viewport, dpr: 2,
    overlays: [{ cornerHandles: { points: cornersGrid, selectedIndex: 0, hoveredIndex: 1 } }] });
  const handles = canvas.arcs.map(({ x, y, radius }) => ({
    point: [x, y], radius: radius * view.scale,
  }));
  assert.deepEqual(handles.filter(handle => Math.abs(handle.radius - 11) < 1e-9).map(handle => handle.point),
    [cornersGrid[1]]);
  assert.deepEqual(handles.filter(handle => handle.radius >= 5 - 1e-9 && handle.radius <= 6 + 1e-9)
    .map(handle => handle.point), cornersGrid);
});

test('同一版本修订连续绘制只计算一次标签，修订、版本或会话变化重新计算', t => {
  recordCanvas(t);
  const canvas = new RecordedCanvas(1, 1);
  const getLabels = createShelfLabelCache();
  const view = fitMapView(parse, viewport);
  const unassigned = { ...snapshot, regions: [] };
  let reads = 0;
  const current = {
    sessionId: 'session', versionId: 'version', revision: 0, parse,
    snapshot: { regions: [], get shelves() { reads++; return unassigned.shelves; } },
  };
  for (let i = 0; i < 2; i++) {
    const labels = getLabels(current);
    drawMap(canvas, { parse, grid, view, viewport, snapshot: unassigned, shelfLabels: labels.byShelf });
  }
  assert.equal(reads, 1);
  getLabels({ ...current, revision: 1 });
  getLabels({ ...current, versionId: 'another version', revision: 1 });
  getLabels({ ...current, sessionId: 'another session', versionId: 'another version', revision: 1 });
  assert.equal(reads, 4);
});

test('反转、旋转和窗口变化不重建栅格，变更字节起点和配色会重建', t => {
  recordCanvas(t);
  const canvas = new RecordedCanvas(1, 1);
  const cache = createRasterCache();
  const options = { parse, grid, viewport, cache, assetSha256: 'test-sha', dpr: 1 };
  drawMap(canvas, { ...options, view: fitMapView(parse, viewport) });
  drawMap(canvas, { ...options, view: fitMapView(parse, viewport, { rotation: 90, flipX: true }) });
  drawMap(canvas, { ...options, view: fitMapView(parse, viewport, { colorScheme: 'inverted' }) });
  drawMap(canvas, { ...options, parse: { ...parse, effectiveOffsetBytes: 445, deltaBytes: 1 },
    view: fitMapView(parse, viewport) });
  assert.equal(canvas.draws.length, 4);
  const [first, rotated, recolored, shifted] = canvas.draws.map(record => record.source);
  assert.equal(first, rotated);
  assert.notEqual(first, recolored);
  assert.notEqual(first, shifted);
  assert.deepEqual(canvas.draws[0].args, [-0.5, -0.5, parse.width, parse.height]);
});

test('区域裁图与 JSON 左上格心、像素尺寸一致，区域外保留透明', async t => {
  recordCanvas(t);
  const encoded = await encodeRegionPng({ parse, grid, region });
  const manifest = buildRegionManifest({
    parse, asset: { fileName: '示例.stcmx', sha256: 'asset' }, region, shelfIds: [], range: '', pngFile: 'region.png',
  });
  const { width, height, top_left_grid_xy } = manifest.crop;
  assert.deepEqual([encoded.width, encoded.height], [width, height]);
  assert.deepEqual([encoded.bounds.x0, encoded.bounds.yMax], top_left_grid_xy);
  const image = RecordedCanvas.encodings.at(-1).image.data;
  const topLeftValue = grid[encoded.bounds.yMax * parse.width + encoded.bounds.x0];
  const gray = Math.round(40 * (1 - topLeftValue / 60));
  assert.deepEqual([...image.slice(0, 4)], [gray, gray, gray, 255]);
  assert.deepEqual([...image.slice((width - 1) * 4, width * 4)], [0, 0, 0, 0]);
  assert.deepEqual([...encoded.bytes.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
});

test('整图输出捕获翻转和 90° 视图，忽略临时选框和缩放，超限提前拒绝', async t => {
  recordCanvas(t);
  const result = await encodeMapPng({
    parse, grid, snapshot,
    view: { rotation: 90, flipX: true, flipY: false, scale: 5, panX: 300, panY: -600 },
    selection: { shelfIds: ['s2'], showCornerNumbers: true, showCornerCoordinates: true },
    overlays: [{ points: cornersGrid, labels: [{ text: '临时' }] }],
  });
  assert.deepEqual([result.width, result.height], [parse.height, parse.width]);
  const canvas = RecordedCanvas.encodings.at(-1);
  assert.deepEqual(canvas.transforms[2], createViewTransform(parse, { rotation: 90, flipX: true, flipY: false }).forward);
  assert.ok(canvas.labels.some(label => label.text === 'S002'));
  assert.ok(!canvas.labels.some(label => label.text === 'P1' || label.text === '临时' || label.text === 'S003'));
  for (const label of canvas.labels) assert.deepEqual(label.matrix, [1, 0, 0, 1, 0, 0]);
  assert.throws(() => validatePngDimensions({ width: PNG_EXPORT_LIMITS.maxSide + 1, height: 1 }),
    { code: 'PNG_TOO_LARGE' });
  assert.throws(() => validatePngDimensions({ width: 8192, height: 4097 }),
    { code: 'PNG_TOO_LARGE' });
});
