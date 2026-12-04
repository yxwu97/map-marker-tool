import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRegionManifest } from '../../src/shared/exports/index.js';
import { createViewTransform } from '../../src/shared/map/index.js';
import {
  createRasterCache, drawMap, encodeMapPng, encodeRegionPng, fitMapView, hitTestCorner, hitTestMap,
  mapPointer, mapScaleBar, resizeMapView, zoomMapAt, PNG_EXPORT_LIMITS, validatePngDimensions,
} from '../../src/renderer/canvas/index.js';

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
    this.transforms = [[1, 0, 0, 1, 0, 0]];
    const canvas = this;
    this.context = {
      setTransform(...matrix) { canvas.transforms.push(matrix); },
      fillRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      arc() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() { canvas.operations.push(this.strokeStyle); },
      save() {},
      restore() {},
      setLineDash() {},
      drawImage(source, ...args) { canvas.draws.push({ source, args }); },
      createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
      putImageData(image) { canvas.image = image; },
      fillText(text, ...coordinates) { canvas.labels.push({ text, coordinates, matrix: canvas.transforms.at(-1) }); },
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

test('DPR 2 视口中保持几何翻转，区域、书架、端点和预览文字正立', t => {
  recordCanvas(t);
  const canvas = new RecordedCanvas(1, 1);
  const view = fitMapView(parse, viewport, { rotation: 90, flipX: true });
  const frame = drawMap(canvas, {
    parse, grid, snapshot, view, viewport, dpr: 2,
    selection: { shelfIds: ['s2'], showCorners: true },
    overlays: [{ points: cornersGrid, dash: [5, 3], labels: [{ point: [1, 2], text: '预览' }] }],
  });
  assert.equal(canvas.width, 320);
  assert.equal(canvas.height, 240);
  assert.deepEqual(canvas.transforms[2], frame.transform.forward.map(value => value * 2));
  assert.ok(canvas.labels.length >= 8);
  for (const { matrix } of canvas.labels) assert.deepEqual(matrix, [2, 0, 0, 2, 0, 0]);
  const names = canvas.labels.map(record => record.text);
  for (const label of ['南厅', 'S002', 'P1', 'P2', 'P3', 'P4', '预览']) assert.ok(names.includes(label));
  assert.ok(!names.includes('S003'));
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
    selection: { shelfIds: ['s2'], showCorners: true },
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
