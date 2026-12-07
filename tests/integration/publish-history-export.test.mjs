import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createProjectService } from '../../src/worker/project/index.js';
import { createPublishMethods } from '../../src/worker/project/publish-service.js';
import { createExportMethods } from '../../src/worker/project/export-service.js';
import { createToolMethods } from '../../src/worker/project/tools-service.js';

const timeZone = 'Asia/Shanghai';
const point = { id: 'P01', gridXY: [0.5, 0] };
const rect = (x, y, width = 15, height = 4) => [[x, y + height], [x + width, y + height], [x + width, y], [x, y]];

function mapBytes(overrides = {}, tail = 0) {
  const metadata = {
    dimension_width: 130, dimension_height: 100, origin_x: 4.5, origin_y: 4.079,
    resolution_x: 0.05, resolution_y: 0.05, floor: 2, ...overrides,
  };
  const fields = Object.entries(metadata).filter(([, value]) => value != null).map(([key, value]) => {
    const name = Buffer.from(key);
    const text = Buffer.from(String(value));
    const entry = Buffer.alloc(4 + name.length + text.length);
    entry.writeUInt16LE(name.length);
    name.copy(entry, 2);
    entry.writeUInt16LE(text.length, 2 + name.length);
    text.copy(entry, 4 + name.length);
    return entry;
  });
  return Buffer.concat([Buffer.from('STCM'), ...fields, Buffer.from('vnd.slamtec.map-layer/vnd.grid-map+binary\0explore'),
    Buffer.alloc(130 * 100 + 1), Buffer.from([tail])]);
}

function ok(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

async function arrange(t, extraExtensions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'map-marker-publish-'));
  const stcm = join(dir, '底图 二层.stcmx');
  const projectPath = join(dir, '地图 标注.mapproject');
  let clock = new Date('2026-12-03T15:59:50Z');
  const now = () => clock;
  const events = new EventEmitter();
  const results = new Map();
  const service = createProjectService({
    extensions: { ...createPublishMethods({ now, timeZone }), ...createExportMethods({ now, timeZone }),
      ...createToolMethods({ now }), ...extraExtensions },
    emit(event) {
      if (event.event !== 'job.result') return;
      results.set(event.jobId, event);
      events.emit(event.jobId, event);
    },
  });
  t.after(async () => {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(stcm, mapBytes());
  const { sessionId } = ok(await service.dispatch('project.create', { name: '测试馆', path: projectPath }));

  const raw = (method, payload = {}) => service.dispatch(method, { sessionId, ...payload });
  const request = async (method, payload = {}) => ok(await raw(method, payload));
  const mutation = (method, payload) => raw(method, { ...payload, mutationId: randomUUID() });

  async function waitJob(jobId) {
    if (results.has(jobId)) return results.get(jobId);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        events.off(jobId, receive);
        reject(new Error('没有收到后台任务结果 ' + jobId));
      }, 8_000);
      function receive(event) {
        clearTimeout(timeout);
        resolve(event);
      }
      events.once(jobId, receive);
    });
  }

  const job = async (method, props) => waitJob((await request(method, props)).jobId);
  async function importDraft(path = stcm) {
    const { previewId } = ok(await job('map.prepareImport', { path }));
    const { mapId, version } = ok(await mutation('map.commitImport', { previewId }));
    return { mapId, versionId: version.versionId };
  }

  return { dir, stcm, projectPath, request, raw, mutation, job, importDraft,
    setClock: value => { clock = new Date(value); } };
}

function edit(env, scope, expectedRevision, kind, extras = {}) {
  return env.mutation('draft.apply', { ...scope, expectedRevision, kind, ...extras });
}

function calibrate(env, scope, expectedRevision, values = {}) {
  return env.mutation('tools.updateCalibration', {
    ...scope, expectedRevision, offsetM: { x: -2, y: 2 }, mode: 'manualOffset', confirmed: true, controlPoints: [point], ...values,
  });
}

async function prepare(env, scope, expectedRevision) {
  return ok(await env.job('version.preparePublish', { ...scope, expectedRevision }));
}

async function confirmPublish(env, scope, expectedRevision, previewId, extras = {}) {
  return env.mutation('version.publish', { ...scope, expectedRevision, previewId, note: '已人工核对',
    warningsConfirmed: true, ...extras });
}

test('校准区分人工勾选、有允差参考和无允差人工核对，逐轴超限阻断发布', async t => {
  const env = await arrange(t);
  const scope = await env.importDraft();
  const unconfirmed = ok(await calibrate(env, scope, 0, { confirmed: false }));
  assert.equal(unconfirmed.calibration.reviewState, 'pending');
  assert.deepEqual(unconfirmed.calibration.controlPoints[0].offsetWorldM.map(value => value.toFixed(3)),
    ['2.525', '6.079']);
  const blocked = await prepare(env, scope, 1);
  assert.equal(blocked.canPublish, false);
  assert.equal(blocked.issues[0].code, 'CALIBRATION_REQUIRED');
  assert.equal((await confirmPublish(env, scope, 1, blocked.previewId)).ok, false);

  const reference = { ...point, referenceM: [2.525, 5.9] };
  const outside = ok(await calibrate(env, scope, 1, {
    mode: 'reference', controlPoints: [reference], toleranceM: { x: 0.1, y: 0.05 },
  }));
  assert.equal(outside.calibration.review.result, 'outsideTolerance');
  assert.equal(outside.issues[0].objectId, 'P01');
  assert.equal((await prepare(env, scope, 2)).canPublish, false);

  const absentBasis = ok(await calibrate(env, scope, 2, {
    mode: 'reference', controlPoints: [reference], basis: '',
  }));
  assert.equal(absentBasis.calibration.review.result, 'pending');
  const manualReference = ok(await calibrate(env, scope, 3, {
    mode: 'reference', controlPoints: [reference], basis: '现场人员已逐轴复核。',
  }));
  assert.equal(manualReference.calibration.review.result, 'pass');
  assert.equal((await prepare(env, scope, 4)).canPublish, true);

  const within = ok(await calibrate(env, scope, 4, {
    mode: 'reference', confirmed: false, controlPoints: [reference], toleranceM: { x: 0.1, y: 0.2 },
  }));
  assert.equal(within.calibration.review.result, 'pass');
  const manualOffset = ok(await calibrate(env, scope, 5));
  assert.equal(manualOffset.calibration.review.result, 'pass');
  assert.equal((await prepare(env, scope, 6)).calibration.review.mode, 'manualOffset');
});

test('栅格偏移保留书架几何，旧预检失效，撤销恢复核对状态', async t => {
  const env = await arrange(t);
  const scope = await env.importDraft();
  const shelf = ok(await edit(env, scope, 0, 'shelf.create', { cornersGrid: rect(10, 10) })).changed.shelves[0];
  ok(await edit(env, scope, 1, 'shelf.review', { shelfId: shelf.id }));
  ok(await calibrate(env, scope, 2));
  const old = await prepare(env, scope, 3);
  assert.equal(old.canPublish, true);
  const initial = await env.request('map.getVersion', scope);
  const aligned = await env.request('tools.prepareAlignment', { ...scope, expectedRevision: 3, deltaBytes: 1 });
  assert.equal(aligned.parse.effectiveOffsetBytes, initial.parse.baseOffsetBytes + 1);
  assert.equal(aligned.grid.length, 130 * 100);
  assert.equal((await env.raw('tools.prepareAlignment', { ...scope, expectedRevision: 3, deltaBytes: 3 })).code, 'OFFSET_OUT_OF_BOUNDS');
  const applied = ok(await env.mutation('tools.applyAlignment', { ...scope, expectedRevision: 3, previewId: aligned.previewId }));
  assert.equal(applied.revision, 4);
  assert.equal(applied.changed.shelves[0].reviewState, 'pending');
  assert.deepEqual(applied.changed.shelves[0].cornersGrid, shelf.cornersGrid);
  assert.equal(applied.changed.calibration.controlPoints[0].reviewState, 'pending');
  assert.equal((await confirmPublish(env, scope, 3, old.previewId)).code, 'PREVIEW_STALE');
  assert.equal((await prepare(env, scope, 4)).canPublish, false);
  const undo = ok(await env.mutation('draft.undo', { ...scope, expectedRevision: 4 }));
  assert.equal(undo.changed.parse.deltaBytes, 0);
  assert.equal(undo.changed.shelves[0].reviewState, 'reviewed');
  assert.equal(undo.changed.calibration.reviewState, 'reviewed');
  assert.equal((await prepare(env, scope, 5)).canPublish, true);
});

test('发布警告须确认，跨午夜冻结原字节，旧版派生保留当前发布指针', async t => {
  const env = await arrange(t);
  const scope = await env.importDraft();
  ok(await edit(env, scope, 0, 'shelf.create', { cornersGrid: rect(10, 10) }));
  ok(await edit(env, scope, 1, 'shelf.create', { cornersGrid: rect(40, 10) }));
  ok(await calibrate(env, scope, 2));
  const preview = await prepare(env, scope, 3);
  assert.equal(preview.manifest.exportDate, '2026-12-03');
  assert.equal(preview.columns.length, 7);
  assert.equal(preview.rows.length, 8);
  assert.equal(preview.rows[0][0], '20261203-00001');
  assert.equal(preview.canPublish, true);
  assert.ok(preview.issues.some(issue => issue.code === 'FALLBACK_NODE_NAMES'));
  assert.equal((await confirmPublish(env, scope, 3, preview.previewId, { warningsConfirmed: false })).ok, false);

  const previewFile = join(env.dir, '预览.csv');
  await env.request('export.save', { ...scope, previewId: preview.previewId, kind: 'node-csv', path: previewFile, observed: null });
  env.setClock('2026-12-03T16:00:15Z');
  const publishInput = { ...scope, expectedRevision: 3, mutationId: randomUUID(), previewId: preview.previewId, warningsConfirmed: true };
  const published = await env.request('version.publish', publishInput);
  assert.deepEqual(await env.request('version.publish', publishInput), published);
  assert.equal(published.status, 'published');
  assert.equal(published.manifest.exportDate, '2026-12-03');
  assert.equal(published.publishedAt, '2026-12-03T16:00:15.000Z');
  assert.equal((await env.request('map.getVersion', scope)).operationCount, 0);

  const historical = join(env.dir, '原版.csv');
  const output = await env.request('export.save', { ...scope, kind: 'node-csv', path: historical, observed: null });
  const bytes = await readFile(historical);
  assert.deepEqual(bytes, await readFile(previewFile));
  assert.equal(output.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(output.sha256, preview.manifest.sha256);

  const second = ok(await env.mutation('version.derive', scope));
  const secondScope = { ...scope, versionId: second.version.versionId };
  const current = await prepare(env, secondScope, 0);
  assert.equal(current.manifest.exportDate, '2026-12-04');
  ok(await confirmPublish(env, secondScope, 0, current.previewId));
  const third = ok(await env.mutation('version.derive', scope));
  assert.equal(third.version.versionNo, 3);
  assert.equal(third.version.parentVersionId, scope.versionId);
  assert.equal(third.currentPublishedId, secondScope.versionId);
  assert.equal((await env.mutation('version.derive', scope)).code, 'DRAFT_EXISTS');
});

test('同基准替换确认叠图保留稳定标注，异基准与缺省来源仅开放重识别', async t => {
  const env = await arrange(t);
  const scope = await env.importDraft();
  const shelf = ok(await edit(env, scope, 0, 'shelf.create', { cornersGrid: rect(10, 10) })).changed.shelves[0];
  ok(await edit(env, scope, 1, 'shelf.review', { shelfId: shelf.id }));
  ok(await calibrate(env, scope, 2));
  const published = await prepare(env, scope, 3);
  ok(await confirmPublish(env, scope, 3, published.previewId));

  const exact = join(env.dir, '对齐图.stcmx');
  await writeFile(exact, mapBytes({}, 9));
  const same = ok(await env.job('map.prepareReplace', { ...scope, path: exact }));
  assert.equal(same.eligibility, 'same');
  assert.ok(same.comparison.every(field => field.state === 'same'));
  const replace = { mapId: scope.mapId, previewId: same.previewId, mode: 'copy' };
  assert.equal((await env.mutation('map.commitReplace', replace)).ok, false);
  const copy = ok(await env.mutation('map.commitReplace', { ...replace, overlayConfirmed: true }));
  const copyScope = { ...scope, versionId: copy.version.versionId };
  const view = await env.request('map.getVersion', copyScope);
  assert.equal(view.snapshot.shelves[0].id, shelf.id);
  assert.deepEqual(view.snapshot.shelves[0].cornersGrid, shelf.cornersGrid);
  assert.equal(view.snapshot.shelves[0].reviewState, 'pending');
  assert.equal(view.calibration.reviewState, 'pending');
  assert.equal(copy.currentPublishedId, scope.versionId);
  ok(await env.mutation('draft.discard', { ...copyScope, expectedRevision: 0, confirm: true }));

  const shifted = join(env.dir, '异基准.stcmx');
  await writeFile(shifted, mapBytes({ origin_x: 5.5 }));
  const different = ok(await env.job('map.prepareReplace', { ...scope, path: shifted }));
  assert.equal(different.eligibility, 'different');
  assert.equal(different.comparison.find(item => item.field === 'originX').state, 'different');
  assert.equal((await env.mutation('map.commitReplace', { ...replace, previewId: different.previewId, overlayConfirmed: true })).ok, false);

  // Omit the Y resolution while preserving the same byte offset and fallback numeric value.
  const missing = join(env.dir, '缺省参数.stcmx');
  const missingBytes = mapBytes({ resolution_y: null });
  const insert = missingBytes.indexOf('vnd.slamtec.map-layer');
  const padded = Buffer.concat([missingBytes.subarray(0, insert),
    Buffer.alloc(mapBytes().length - missingBytes.length), missingBytes.subarray(insert)]);
  await writeFile(missing, padded);
  const unverified = ok(await env.job('map.prepareReplace', { ...scope, path: missing }));
  assert.equal(unverified.eligibility, 'unknown');
  assert.equal(unverified.comparison.find(item => item.field === 'resolutionY').targetMetadata, 'default');
  const fresh = ok(await env.mutation('map.commitReplace', { ...replace, previewId: unverified.previewId, mode: 'recognize' }));
  assert.equal(fresh.version.parentVersionId, scope.versionId);
  assert.equal((await env.request('map.getVersion', { ...scope, versionId: fresh.version.versionId })).snapshot.shelves.length, 0);
});

test('发布校验重复活跃业务编号，区域导出保留原坐标且防竞态误覆盖', async t => {
  const env = await arrange(t, {
    'test.duplicateCode': (_params, context) => {
      const row = context.requireVersion();
      const { snapshot } = context.readDraftState(row);
      snapshot.shelves.forEach(shelf => { shelf.businessCode = 'DUP'; });
      context.db.prepare('UPDATE map_versions SET snapshot_json = ? WHERE id = ?').run(JSON.stringify(snapshot), row.id);
    },
  });
  const scope = await env.importDraft();
  const first = ok(await edit(env, scope, 0, 'shelf.create', { cornersGrid: rect(10, 10) })).changed.shelves[0];
  const second = ok(await edit(env, scope, 1, 'shelf.create', { cornersGrid: rect(40, 10) })).changed.shelves[0];
  const boundaryGrid = rect(5, 5, 75, 25);
  const region = ok(await edit(env, scope, 2, 'region.create', { boundaryGrid, shelfIds: [first.id, second.id] })).changed.regions[0];
  ok(await calibrate(env, scope, 3, { offsetM: { x: 800, y: -900 } }));
  const path = join(env.dir, '第一分区.json');
  const request = { ...scope, expectedRevision: 4, kind: 'region-json', regionId: region.id, path, observed: null };
  const exported = await env.request('export.save', request);
  const rawBytes = await readFile(path);
  const manifest = JSON.parse(rawBytes);
  assert.equal(exported.byteLength, rawBytes.length);
  assert.equal(manifest.version, 1);
  assert.deepEqual(manifest.region.corners[0], { grid_xy: [5, 30], world_xy_m: [4.75, 5.579] });
  assert.deepEqual(manifest.crop.top_left_grid_xy, [5, 30]);
  assert.equal(manifest.crop.png_file, '第一分区.png');
  assert.deepEqual(manifest.region.shelf_ids, [first.displayCode, second.displayCode]);
  assert.equal((await env.raw('export.save', request)).code, 'FILE_DENIED');
  assert.deepEqual(await readFile(path), rawBytes);
  const file = await lstat(path, { bigint: true });
  await env.request('export.save', { ...request, observed: { dev: file.dev, ino: file.ino, size: file.size, mtime: file.mtimeNs } });

  await env.request('test.duplicateCode', scope);
  const checked = await prepare(env, scope, 4);
  assert.equal(checked.canPublish, false);
  assert.ok(checked.issues.some(issue => issue.field.endsWith('businessCode') && issue.objectId === second.id));
});

test('不同前缀与起号形成相同正式点名时阻断发布并标出对象', async t => {
  const env = await arrange(t, {
    'test.legacyDuplicateName': ({ regionId }, context) => {
      const row = context.requireVersion();
      const { snapshot } = context.readDraftState(row);
      snapshot.regions.find(region => region.id === regionId).prefix = 'X';
      context.db.prepare('UPDATE map_versions SET snapshot_json = ? WHERE id = ?').run(JSON.stringify(snapshot), row.id);
    },
  });
  const scope = await env.importDraft();
  const first = ok(await edit(env, scope, 0, 'shelf.create', { cornersGrid: rect(10, 10) })).changed.shelves[0];
  const second = ok(await edit(env, scope, 1, 'shelf.create', { cornersGrid: rect(50, 10) })).changed.shelves[0];
  const defaultFaceConfig = { edge: 0, a: 3, b: 3 };
  ok(await edit(env, scope, 2, 'region.create', {
    boundaryGrid: rect(4, 4, 30, 30), shelfIds: [first.id], prefix: 'X1',
    rule: { startRack: 1, defaultFaceConfig },
  }));
  const collision = await edit(env, scope, 3, 'region.create', {
    boundaryGrid: rect(45, 4, 30, 30), shelfIds: [second.id], prefix: 'X',
    rule: { startRack: 11, defaultFaceConfig },
  });
  assert.equal(collision.code, 'INVALID_ARGUMENT');
  assert.match(collision.message, /X11架.*重复/);
  const otherRegion = ok(await edit(env, scope, 3, 'region.create', {
    boundaryGrid: rect(45, 4, 30, 30), shelfIds: [second.id], prefix: 'Y',
    rule: { startRack: 11, defaultFaceConfig },
  })).changed.regions[0];
  ok(await calibrate(env, scope, 4));
  // Simulate a project saved before editing rejected duplicate formal names.
  await env.request('test.legacyDuplicateName', { ...scope, regionId: otherRegion.id });
  const preview = await prepare(env, scope, 5);
  assert.equal(preview.canPublish, false);
  assert.equal(preview.manifest.rowCount, 8);
  assert.ok(preview.issues.some(issue => issue.code === 'DUPLICATE_NODE_NAME' && issue.objectId === second.id));
  assert.equal((await confirmPublish(env, scope, 5, preview.previewId)).ok, false);
});

test('仅旧发布记录的项目只读不改库，可写打开派生工作数据且仍能恢复换图', async t => {
  const env = await arrange(t);
  const scope = await env.importDraft();
  const corner = rect(10, 10);
  const [shelf] = ok(await edit(env, scope, 0, 'shelf.create', { cornersGrid: corner })).changed.shelves;
  ok(await edit(env, scope, 1, 'region.create', { shelfIds: [shelf.id] }));
  ok(await calibrate(env, scope, 2));
  const preview = await prepare(env, scope, 3);
  const published = ok(await confirmPublish(env, scope, 3, preview.previewId));
  await env.request('project.close');
  const beforeBytes = await readFile(env.projectPath);
  const readOnly = await env.request('project.open', { path: env.projectPath, readOnly: true });
  assert.equal(readOnly.maps[0].draftVersionId, null);
  assert.equal(readOnly.maps[0].currentPublishedId, published.version.versionId);
  await env.request('project.close', { sessionId: readOnly.sessionId });
  assert.deepEqual(await readFile(env.projectPath), beforeBytes);
  const working = await env.request('project.open', { path: env.projectPath });
  const workingScope = { sessionId: working.sessionId, mapId: scope.mapId, versionId: working.maps[0].draftVersionId };
  assert.ok(workingScope.versionId);
  const initial = await env.request('map.getVersion', workingScope);
  assert.equal(initial.parentVersionId, published.version.versionId);
  assert.equal(initial.canRestoreBeforeReplace, false);
  const updated = ok(await edit(env, workingScope, 0, 'shelf.updateBusiness', { shelfId: shelf.id, businessCode: '继续标注' }));
  const original = await env.request('map.getVersion', workingScope);
  const replacement = ok(await env.job('map.prepareReplace', { ...workingScope, path: env.stcm, expectedRevision: updated.revision }));
  const installed = ok(await env.mutation('map.commitReplace', {
    ...workingScope, expectedRevision: updated.revision, previewId: replacement.previewId, mode: 'recognize',
  }));
  assert.equal(installed.version.canRestoreBeforeReplace, true);
  const recovered = ok(await env.mutation('map.restoreBeforeReplace', {
    ...workingScope, versionId: installed.version.versionId, expectedRevision: installed.version.revision,
  }));
  const after = await env.request('map.getVersion', { ...workingScope, versionId: recovered.version.versionId });
  for (const field of ['snapshot', 'parse', 'calibration', 'asset']) assert.deepEqual(after[field], original[field], field);
  assert.equal(recovered.currentPublishedId, published.version.versionId);
});

test('接续区的独立名称与编号继承同时写入区域 JSON 和节点 CSV，辅助图形不导出', async t => {
  const env = await arrange(t);
  const scope = await env.importDraft();
  const first = ok(await edit(env, scope, 0, 'shelf.create', { cornersGrid: rect(10, 10) })).changed.shelves[0];
  const second = ok(await edit(env, scope, 1, 'shelf.create', { cornersGrid: rect(50, 10) })).changed.shelves[0];
  const defaultFaceConfig = { edge: 0, a: 3, b: 5 };
  const source = ok(await edit(env, scope, 2, 'region.create', {
    shelfIds: [first.id], name: '文学区', prefix: '1区', rule: { startRack: 10, defaultFaceConfig },
  })).changed.regions[0];
  const child = ok(await edit(env, scope, 3, 'region.create', {
    shelfIds: [second.id], name: '文学副区', prefix: '2区',
    rule: { numberingMode: 'continue', continueFromRegionId: source.id, defaultFaceConfig },
  })).changed.regions[0];
  ok(await edit(env, scope, 4, 'auxiliary.create', { auxiliary: { kind: 'point', pointGrid: [4, 6] } }));
  const regionPath = join(env.dir, '文学副区.json');
  const csvPath = join(env.dir, '书架节点.csv');
  const input = { ...scope, expectedRevision: 5, observed: null };
  await env.request('export.save', { ...input, kind: 'region-json', regionId: child.id, path: regionPath });
  await env.request('export.save', { ...input, kind: 'node-csv', path: csvPath });
  const { region } = JSON.parse(await readFile(regionPath, 'utf8'));
  assert.equal(region.name, '文学副区');
  assert.equal(region.prefix, '1区');
  assert.equal(region.range, '1区11架');
  assert.equal(region.region_id, child.displayCode);
  assert.equal(region.stable_id, child.id);
  const rows = (await readFile(csvPath, 'utf8')).trim().split(/\r?\n/).slice(1).map(line => line.split(','));
  assert.equal(rows.length, 8);
  assert.ok(rows.every(row => row[3] === '1区'));
  assert.equal(rows.filter(row => row[1].startsWith('1区11架')).length, 4);
});

test('发布预检定位完整重复包含的书架，合法交叠区域发布后可导出区域和冻结节点', async t => {
  const env = await arrange(t, {
    'test.restoreBoundary': (params, context) => {
      const row = context.requireVersion();
      const { snapshot } = context.readDraftState(row);
      snapshot.regions[1].boundaryGrid = params.boundaryGrid;
      context.db.prepare('UPDATE map_versions SET snapshot_json = ? WHERE id = ?').run(JSON.stringify(snapshot), row.id);
    },
  });
  const scope = await env.importDraft();
  const shelf = ok(await edit(env, scope, 0, 'shelf.create', { cornersGrid: rect(15, 12) })).changed.shelves[0];
  const first = ok(await edit(env, scope, 1, 'region.create', { boundaryGrid: rect(10, 7, 28, 22) })).changed.regions[0];
  const partial = rect(25, 7, 25, 22);
  const second = ok(await edit(env, scope, 2, 'region.create', { boundaryGrid: partial })).changed.regions.at(-1);
  ok(await calibrate(env, scope, 3));

  await env.request('test.restoreBoundary', { ...scope, boundaryGrid: rect(12, 7, 38, 22) });
  const before = await env.request('map.getVersion', scope);
  const blocked = await prepare(env, scope, 4);
  assert.equal(blocked.canPublish, false);
  assert.deepEqual(blocked.issues.find(issue => issue.code === 'REGION_SHELF_CONFLICT'), {
    code: 'REGION_SHELF_CONFLICT', severity: 'error', objectId: shelf.id, field: 'cornersGrid',
    message: `书架 ${shelf.displayCode} 被区域 ${first.displayCode}、${second.displayCode} 同时完整包含，请调整区域边界。`,
  });
  assert.equal((await confirmPublish(env, scope, 4, blocked.previewId)).ok, false);
  assert.deepEqual(await env.request('map.getVersion', scope), before);

  await env.request('test.restoreBoundary', { ...scope, boundaryGrid: partial });
  const preview = await prepare(env, scope, 4);
  assert.equal(preview.canPublish, true);
  const published = ok(await confirmPublish(env, scope, 4, preview.previewId));
  for (const [region, shelves] of [[first, [shelf.displayCode]], [second, []]]) {
    const path = join(env.dir, `${region.displayCode}.json`);
    await env.request('export.save', { ...scope, kind: 'region-json', path, regionId: region.id, observed: null });
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    assert.deepEqual(manifest.region.shelf_ids, shelves);
    assert.deepEqual(manifest.region.corners.map(corner => corner.grid_xy), region.boundaryGrid);
  }
  const path = join(env.dir, '合法交叠.csv');
  const output = await env.request('export.save', { ...scope, kind: 'node-csv', path, observed: null });
  assert.equal(output.sha256, published.manifest.sha256);
  assert.equal(output.sha256, createHash('sha256').update(await readFile(path)).digest('hex'));
});

test('识别差异隐藏项仅通过恢复入口，勾选的匹配更新记为一个可撤销操作', async t => {
  const env = await arrange(t);
  const actual = fileURLToPath(new URL('../../../stmc-map/二楼20261112.stcmx', import.meta.url));
  const scope = await env.importDraft(actual);
  const original = await env.request('map.getVersion', scope);
  const [removed, moved] = original.snapshot.shelves.filter(shelf => !shelf.regionId);
  assert.ok(removed && moved);
  ok(await edit(env, scope, 0, 'shelf.delete', { shelfId: removed.id }));
  const shifted = moved.cornersGrid.map(([x, y]) => [x + 1, y]);
  ok(await edit(env, scope, 1, 'shelf.updateGeometry', { shelfId: moved.id, cornersGrid: shifted }));

  const preview = ok(await env.job('tools.prepareRecognition', { ...scope, expectedRevision: 2, range: 'all' }));
  const conflict = preview.rows.find(item => item.targetId === removed.id);
  const match = preview.rows.find(item => item.targetId === moved.id);
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.restoreKind, 'shelf.restore');
  assert.equal(match.status, 'match');
  const apply = { ...scope, expectedRevision: 2, previewId: preview.previewId };
  assert.equal((await env.mutation('tools.applyRecognition', { ...apply, selectedIds: [conflict.id] })).ok, false);
  const updated = ok(await env.mutation('tools.applyRecognition', { ...apply, selectedIds: [match.id] }));
  assert.equal(updated.operationCount, 3);
  assert.equal(updated.changed.shelves[0].id, moved.id);
  assert.deepEqual(updated.changed.shelves[0].cornersGrid, moved.cornersGrid);
  const undo = ok(await env.mutation('draft.undo', { ...scope, expectedRevision: 3 }));
  assert.deepEqual(undo.changed.shelves[0].cornersGrid, shifted);
});
