import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  AppError, errorResult, okResult, validateDraftBase, validateIssue, validateMutation, validateSnapshot,
} from '../../src/shared/contracts/index.js';
import {
  createViewTransform, fingerprintMap, gridToWorld, mapMetrics, parseMap, readGrid, withRasterDelta, worldToGrid,
} from '../../src/shared/map/index.js';
import {
  buildRegionManifest, buildShelfNodeCsv, cropBounds, cropPixelToGrid, formatExportCoord, NODE_CSV_HEADER,
} from '../../src/shared/exports/index.js';

function field(key, value) {
  const keyBytes = Buffer.from(key);
  const valueBytes = Buffer.from(String(value));
  const record = Buffer.alloc(4 + keyBytes.length + valueBytes.length);
  record.writeUInt16LE(keyBytes.length, 0);
  keyBytes.copy(record, 2);
  record.writeUInt16LE(valueBytes.length, 2 + keyBytes.length);
  valueBytes.copy(record, 4 + keyBytes.length);
  return record;
}

function mapFixture({ metadata = {}, prefixes = [], trailer = [17], raster = [128, 255, 0, 127, 1, 40] } = {}) {
  const fields = Object.entries({
    dimension_width: 3, dimension_height: 2, origin_x: -1.25, origin_y: 5.125,
    resolution_x: 0.125, resolution_y: 0.25, floor: 2, ...metadata,
  }).filter(([, value]) => value !== undefined);
  const header = Buffer.concat([
    Buffer.from('STCM'),
    ...fields.map(([key, value]) => field(key, value)),
    Buffer.from('vnd.slamtec.map-layer/vnd.grid-map+binary\0explore'),
  ]);
  const prefix = Buffer.alloc(prefixes.length * 4);
  prefixes.forEach((value, i) => prefix.writeUInt32LE(value, i * 4));
  const bytes = Buffer.concat([header, prefix, Buffer.from(raster), Buffer.from(trailer)]);
  return { bytes, baseOffsetBytes: header.length + prefix.length };
}

test('STCM reads exact numeric fields, optional legacy length words and signed raster values', () => {
  for (const prefixes of [[], [6], [6, 6, 0]]) {
    const fixture = mapFixture({ prefixes });
    const padded = Buffer.concat([Buffer.from('preamble'), fixture.bytes, Buffer.alloc(64)]);
    const bytes = padded.subarray(8, 8 + fixture.bytes.length);
    const parse = parseMap(bytes);
    assert.equal(parse.baseOffsetBytes, fixture.baseOffsetBytes);
    assert.equal(parse.effectiveOffsetBytes, fixture.baseOffsetBytes);
    assert.equal(parse.floor, '2');
    assert.deepEqual(mapMetrics(parse), { width: 3, height: 2, originX: -1.25, originY: 5.125, resX: 0.125, resY: 0.25 });
    const grid = readGrid(bytes, parse);
    assert.deepEqual([...grid], [-128, -1, 0, 127, 1, 40]);
    grid[0] = 12;
    assert.equal(readGrid(bytes, parse)[0], -128);
  }
});

test('effective offsets reject overflow, missing bytes and invalid dimensions', () => {
  const { bytes, baseOffsetBytes } = mapFixture();
  const parse = parseMap(bytes);
  const positive = withRasterDelta(parse, bytes.length, 1);
  assert.equal(positive.effectiveOffsetBytes, baseOffsetBytes + 1);
  assert.deepEqual([...readGrid(bytes, positive)], [-1, 0, 127, 1, 40, 17]);
  assert.equal(parseMap(bytes, { deltaBytes: -1 }).effectiveOffsetBytes, baseOffsetBytes - 1);
  for (const deltaBytes of [2, -baseOffsetBytes - 1, 0.5, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => parseMap(bytes, { deltaBytes }), { code: 'OFFSET_OUT_OF_BOUNDS' });
  }
  assert.throws(() => readGrid(bytes, { ...parse, effectiveOffsetBytes: baseOffsetBytes - 1 }), { code: 'INVALID_MAP' });
  assert.throws(() => parseMap(bytes.subarray(0, -2)), { code: 'OFFSET_OUT_OF_BOUNDS' });
  assert.throws(() => parseMap(Buffer.from('bad file')), { code: 'INVALID_MAP' });
  for (const metadata of [{ dimension_width: 0 }, { dimension_width: '3x' }, { resolution_y: 0 }, { origin_y: 'bad' }]) {
    assert.throws(() => parseMap(mapFixture({ metadata }).bytes), { code: 'INVALID_MAP' });
  }
});

test('missing origins and resolutions retain the fallback provenance and independent fingerprints', async () => {
  const { bytes } = mapFixture({ metadata: { origin_x: undefined, resolution_x: '1e-2', resolution_y: undefined } });
  const parse = parseMap(bytes);
  assert.deepEqual(parse.originM, [0, 5.125]);
  assert.deepEqual(parse.resolutionM, [0.01, 0.01]);
  assert.deepEqual(parse.metadataSources, {
    originX: 'default', originY: 'file', resolutionX: 'file', resolutionY: 'default',
  });
  const source = Buffer.from('hello');
  const fingerprint = await fingerprintMap(source);
  assert.deepEqual(fingerprint, {
    byteLength: 5,
    fnv1a32: 1335831723,
    sha256: createHash('sha256').update(source).digest('hex'),
    contentId: 'shelf-review-v1/5/1335831723',
  });
});

function comparePoints(actual, expected) {
  for (let i = 0; i < expected.length; i++) assert.ok(Math.abs(actual[i] - expected[i]) < 1e-11, `${actual} != ${expected}`);
}

test('grid/world and grid/CSS matrices round-trip fractional corners under all flips and rotations', () => {
  const parse = parseMap(mapFixture().bytes);
  const point = [1.125, -0.25];
  const world = gridToWorld(point, parse);
  assert.deepEqual(world, [-1.109375, 5.0625]);
  comparePoints(worldToGrid(world, parse), point);
  for (const flipX of [false, true]) {
    for (const flipY of [false, true]) {
      for (const rotation of [0, 90, 180, 270, -90]) {
        const view = createViewTransform(parse, { flipX, flipY, rotation, scale: 2.25, panX: 83, panY: 46 });
        comparePoints(view.screenToGrid(view.gridToScreen(point)), point);
        comparePoints(view.gridToScreen([1, 0.5]), [83, 46]);
      }
    }
  }
  const defaultView = createViewTransform(parse);
  assert.deepEqual(defaultView.gridToScreen([0, 0]), [0.5, 1.5]);
  assert.deepEqual(defaultView.gridToScreen([0, 1]), [0.5, 0.5]);
  assert.deepEqual(createViewTransform(parse, { rotation: 90 }).gridToScreen([0, 0]), [0.5, 0.5]);
  assert.throws(() => createViewTransform(parse, { scale: 0 }), { code: 'INVALID_ARGUMENT' });
});

const quickShelf = {
  nodes: Array.from({ length: 4 }, (_, i) => ({ displayName: `S006-P${i + 1}`, worldXY: [i, i] })),
};

test('node CSV preserves order, BOM, valid quoting, full precision calibration and CRLF', () => {
  const shelf = {
    group: '南"厅',
    nodes: [{ displayName: '含,"\n字', worldXY: [4.525, 4.079] }, ...quickShelf.nodes.slice(1)],
  };
  const result = buildShelfNodeCsv({ shelves: [shelf, quickShelf], exportDate: '2026-11-29' });
  assert.ok(result.ok);
  assert.equal(result.rowCount, 8);
  assert.deepEqual([...result.bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(new TextDecoder().decode(result.bytes), result.csv);
  assert.ok(result.csv.startsWith(`${NODE_CSV_HEADER}\r\n20261129-00001,"含,""\n字",,"南""厅",2.525,6.079,0\r\n`));
  assert.ok(result.csv.endsWith('20261129-00008,S006-P4,,未分配区域,1.000,5.000,0'));
  assert.equal(formatExportCoord(0.00049, 0.00021), '0.001');
  assert.equal(formatExportCoord(-0.0001), '0.000');
  assert.equal(formatExportCoord(1e21), '1000000000000000000000.000');
  assert.equal(formatExportCoord(Number.MAX_VALUE, Number.MAX_VALUE), null);
  const empty = buildShelfNodeCsv({ shelves: [], exportDate: new Date(2026, 10, 29) });
  assert.equal(empty.csv, NODE_CSV_HEADER);
  assert.equal(empty.rowCount, 0);
  assert.equal(buildShelfNodeCsv({ shelves: [], exportDate: '2026-02-30' }).ok, false);
});

test('node CSV permits 24,999 shelves and rejects 25,000 without partial output', () => {
  const shelves = Array(24_999).fill(quickShelf);
  const result = buildShelfNodeCsv({ shelves, exportDate: '2026-11-29', offsetM: { x: 0, y: 0 } });
  assert.equal(result.rowCount, 99_996);
  assert.ok(result.csv.endsWith('20261129-99996,S006-P4,,未分配区域,3.000,3.000,0'));
  shelves.push(quickShelf);
  const blocked = buildShelfNodeCsv({ shelves, exportDate: '2026-11-29' });
  assert.equal(blocked.code, 'CSV_CAPACITY');
  assert.equal(blocked.bytes.length, 0);
});

test('region JSON v1 uses raw world coordinates and exactly the PNG crop mapping', () => {
  const parse = parseMap(mapFixture({ metadata: { dimension_width: 4, dimension_height: 5 }, raster: Array(20).fill(1) }).bytes);
  const boundaryGrid = [[-0.5, 3.5], [2.5, 3.5], [2.5, 0.5], [-0.5, 0.5]];
  const bounds = cropBounds(boundaryGrid, parse.width, parse.height);
  assert.deepEqual(bounds, { x0: 0, yMax: 3, width: 3, height: 3 });
  assert.deepEqual(cropPixelToGrid([2, 2], bounds), [2, 1]);
  const manifest = buildRegionManifest({
    parse,
    asset: { fileName: '二楼.stcmx', contentId: 'shelf-review-v1/20/123', sha256: 'sample-sha' },
    region: { id: 'region-uuid', displayCode: 'R001', boundaryGrid, revision: 12, name: '南厅', prefix: '2区' },
    shelfIds: ['S002', 'S001'],
    range: '2区1架–2区2架',
    pngFile: '二楼-R001.png',
  });
  assert.equal(manifest.version, 1);
  assert.equal(manifest.map.content_id, 'shelf-review-v1/20/123');
  assert.equal(manifest.map.byte_offset, parse.effectiveOffsetBytes);
  assert.equal(manifest.region.region_id, 'R001');
  assert.deepEqual(manifest.region.shelf_ids, ['S002', 'S001']);
  assert.deepEqual(manifest.region.corners[0], { grid_xy: [-0.5, 3.5], world_xy_m: [-1.3125, 6] });
  assert.deepEqual(manifest.crop.top_left_grid_xy, [0, 3]);
  assert.deepEqual([manifest.crop.width, manifest.crop.height, manifest.crop.png_file], [3, 3, '二楼-R001.png']);
  assert.throws(() => cropBounds([[5, 5], [6, 5], [6, 6]], 4, 5), { code: 'INVALID_ARGUMENT' });
});

test('shared IPC and snapshot contracts validate stable references and only unique active, nonempty business codes', () => {
  const draft = { sessionId: 'session', mapId: 'map', versionId: 'version', expectedRevision: 0 };
  assert.equal(validateDraftBase(draft), draft);
  assert.throws(() => validateDraftBase({ ...draft, expectedRevision: -1 }), { code: 'INVALID_ARGUMENT' });
  const mutation = { mutationId: '00000000-0000-0000-0000-000000000001' };
  assert.equal(validateMutation(mutation), mutation);
  assert.throws(() => validateMutation({ mutationId: 'm1' }), { code: 'INVALID_ARGUMENT' });
  const issue = { code: 'REVIEW', severity: 'warning', objectId: 'S001', message: '书架待复核' };
  assert.equal(validateIssue(issue), issue);
  assert.deepEqual(okResult('req', {}), { ok: true, requestId: 'req', value: {} });
  assert.deepEqual(errorResult('req', new AppError('REVISION_CONFLICT', '草稿已更新', { retryable: true, actualRevision: 2 })), {
    ok: false, requestId: 'req', code: 'REVISION_CONFLICT', message: '草稿已更新', retryable: true, actualRevision: 2,
  });

  const makeShelf = (id, displayCode, businessCode = null) => ({
    id, displayCode, businessCode, cornersGrid: [[0, 3], [3, 3], [3, 0], [0, 0]],
    axis: 0, regionId: null, faceConfig: null, reviewState: 'pending', source: {}, lifecycle: 'active',
  });
  const snapshot = {
    schemaVersion: 1, detectorVersion: '1', candidateBaseline: [], numberingCounters: { shelf: 4 }, regions: [],
    shelves: [
      makeShelf('id1', 'S001'), makeShelf('id2', 'S002'), makeShelf('id3', 'S003', '2F-006'),
      { ...makeShelf('id4', 'S004', '2F-006'), lifecycle: 'merged', mergedIntoId: 'id3' },
    ],
  };
  assert.equal(validateSnapshot(snapshot), snapshot);
  snapshot.shelves[1].businessCode = '2F-006';
  assert.throws(() => validateSnapshot(snapshot), { code: 'INVALID_ARGUMENT' });
  snapshot.shelves[1].businessCode = '';
  assert.throws(() => validateSnapshot(snapshot), { code: 'INVALID_ARGUMENT' });
  snapshot.shelves[1].businessCode = null;
  snapshot.shelves[3].mergedIntoId = 'missing';
  assert.throws(() => validateSnapshot(snapshot), { code: 'INVALID_ARGUMENT' });
});
