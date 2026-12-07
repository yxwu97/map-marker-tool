import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { legacyStorageKeys, prepareLegacyMigration } from '../../src/legacy/legacyMigrator.js';
import { detectBaseShelves, loadAutoSparseShelves, planRegionMutation } from '../../src/shared/annotations/index.js';
import { fingerprintMap, mapMetrics, parseMap, readGrid } from '../../src/shared/map/index.js';
import { openProjectDb } from '../../src/worker/db/index.js';
import { createProjectService } from '../../src/worker/project/index.js';
import { createLegacyMethods } from '../../src/worker/project/legacy-service.js';

const sibling = new URL('../../../stmc-map/', import.meta.url);
const zhujiPath = fileURLToPath(new URL('二楼20261112.stcmx', sibling));
const rightHallPath = fileURLToPath(new URL('data/20261119-5.stcm', sibling));
const officialCsvPath = fileURLToPath(new URL('plan/节点CSV导出验收/诸暨二楼-正式点名.csv', sibling));
const zhuji = await readFile(zhujiPath);
const rightHall = await readFile(rightHallPath);

async function envelope(mapBytes = zhuji, toolVersion = '1.0.2', scannedOffset = 0) {
  const fingerprint = await fingerprintMap(mapBytes);
  const keys = legacyStorageKeys(fingerprint.contentId, scannedOffset);
  const parse = parseMap(mapBytes, { deltaBytes: scannedOffset });
  return {
    keys,
    payload: {
      format: 'legacy-backup', version: 1, toolVersion, detectorVersion: '1.0.0',
      map: { ...fingerprint, fileName: '旧楼层.stcmx', scannedOffset, parse },
      storage: { [keys.review]: null, [keys.annotation]: null, [keys.offset]: null, [keys.backup]: null },
    },
  };
}

const noRegions = { version: 1, rackOrder: 'region-v2', maxRegionNumber: 0, regions: [], shelves: {} };
const shelfOf = (snapshot, legacyId) => snapshot.shelves.find(shelf => shelf.source.legacyId === legacyId);

test('完整备份直接恢复原四角、顺序、区域和业务编号，校验地图证据及确定性摘要', async () => {
  const { payload } = await envelope();
  const corners = [[10.0123456789, 23.500021], [70.125, 23.500021], [70.125, 12], [10.0123456789, 12]];
  const second = corners.map(([x, y]) => [x + 80, y]);
  const third = corners.map(([x, y]) => [x + 170, y]);
  payload.snapshot = {
    shelves: [
      { id: 'M012', corners, axis: 0, lifecycle: 'active', naming: { edge: 0, start: 1, a: 6, b: 7 },
        businessCode: ' 2F-12 ', reviewState: 'reviewed' },
      { id: 'S002', corners: second, axis: 0, lifecycle: 'deleted', removedRegionId: 'R001' },
      { id: 'S003', corners: third, axis: 0, lifecycle: 'merged', mergedInto: 'M012', naming: null },
    ],
    regions: [{ id: 'R001', rev: 2, status: '待 Codex 标注', prefixCustom: true, prefix: '北区',
      shelfIds: ['M012'], corners: [[0, 40], [75, 40], [75, 5], [0, 5]], numberingMode: 'independent',
      startRack: 1, columnOrder: 'ltr', rowOrder: 'ttb', snake: false }],
    maxCreatedNumber: 19, maxRegionNumber: 5,
  };
  const result = await prepareLegacyMigration({ payload, mapBytes: zhuji });
  assert.deepEqual(result.counts, { active: 1, deleted: 1, merged: 1, regions: 1 });
  assert.equal(result.provenance.complete, true);
  const restored = shelfOf(result.snapshot, 'M012');
  assert.deepEqual(restored.cornersGrid, corners);
  assert.equal(restored.businessCode, '2F-12');
  assert.equal(restored.reviewState, 'reviewed');
  assert.equal(restored.regionId, result.snapshot.regions[0].id);
  assert.equal(shelfOf(result.snapshot, 'S002').restore.regionId, restored.regionId);
  assert.equal(shelfOf(result.snapshot, 'S003').mergedIntoId, restored.id);
  assert.equal(shelfOf(result.snapshot, 'S003').source.namingCleared, true);
  assert.equal(result.snapshot.numberingCounters.manualShelf, 19);
  assert.equal(result.snapshot.numberingCounters.region, 5);
  assert.equal(result.issues[0].code, 'LEGACY_MERGE_HISTORY');

  payload.exportedAt = new Date().toISOString();
  payload.map.fileName = '已重新命名.stcmx';
  const moved = await prepareLegacyMigration({ payload: JSON.stringify(payload), mapBytes: zhuji });
  assert.equal(moved.sourceDigest, result.sourceDigest);
  assert.deepEqual(moved.snapshot, result.snapshot);
  await assert.rejects(prepareLegacyMigration({ payload, mapBytes: rightHall }), /指纹/);
  payload.map.parse.deltaBytes = 1;
  await assert.rejects(prepareLegacyMigration({ payload, mapBytes: zhuji }), /解析参数/);
});

test('旧双键按真实检测恢复 S/P/M 并按明确成员、删除及合并记录抑制点列补检', async () => {
  const { keys, payload } = await envelope(rightHall);
  const parse = parseMap(rightHall), grid = readGrid(rightHall, parse);
  const map = { ...mapMetrics(parse), grid };
  const { base, exclusionBounds } = detectBaseShelves(map);
  const [suppressed, deleted, merged, retained, explicit] = loadAutoSparseShelves(grid, [...exclusionBounds, ...base], map);
  const moved = { ...retained, corners: retained.corners.map(([x, y]) => [x + 0.4, y - 0.3]) };
  const planned = planRegionMutation({ map, shelves: [moved, explicit], regions: [],
    action: { type: 'create', shelfIds: [moved.id, explicit.id] } });
  assert.equal(planned.ok, true, planned.error);
  payload.storage[keys.review] = JSON.stringify([deleted.id, 'S060']);
  payload.storage[keys.annotation] = JSON.stringify({
    ...noRegions, regions: planned.regions, maxRegionNumber: 1, maxCreatedNumber: 2,
    createdShelves: [
      { id: 'M001', corners: suppressed.corners }, { id: 'M002', corners: explicit.corners },
    ],
    shelves: {
      [moved.id]: { corners: moved.corners, axis: moved.axis, naming: { edge: 0, start: 1, a: 8, b: 9 } },
      [merged.id]: { mergedInto: moved.id }, S060: { removedRegionId: 'R001' },
    },
  });
  const { snapshot } = await prepareLegacyMigration({ payload, mapBytes: rightHall });
  assert.ok(shelfOf(snapshot, 'S053'));
  assert.equal(shelfOf(snapshot, suppressed.id), undefined);
  assert.deepEqual(shelfOf(snapshot, 'M001').cornersGrid, suppressed.corners);
  assert.deepEqual(shelfOf(snapshot, 'M002').cornersGrid, explicit.corners);
  assert.deepEqual(shelfOf(snapshot, moved.id).cornersGrid, moved.corners);
  assert.deepEqual(shelfOf(snapshot, moved.id).faceConfig, { edge: 0, start: 1, a: 8, b: 9 });
  assert.equal(shelfOf(snapshot, deleted.id).lifecycle, 'deleted');
  assert.equal(shelfOf(snapshot, merged.id).mergedIntoId, shelfOf(snapshot, moved.id).id);
  assert.equal(shelfOf(snapshot, explicit.id).regionId, snapshot.regions[0].id);
  assert.equal(shelfOf(snapshot, 'S060').restore.regionId, snapshot.regions[0].id);
});

test('诸暨预设可被显式清空及自定义覆盖，双键缺失时读取历史回退封套', async () => {
  const { payload, keys } = await envelope();
  const annotationRaw = JSON.stringify({
    version: 1, maxRegionNumber: 0, regions: [],
    shelves: { S005: { naming: { edge: 0, start: 1, a: 8, b: 9 } }, S008: { naming: null } },
  });
  delete payload.storage[keys.review];
  delete payload.storage[keys.annotation];
  payload.storage[keys.backup] = JSON.stringify({
    reviewExists: true, reviewRaw: '[]', annotationExists: true, annotationRaw,
  });
  const { snapshot } = await prepareLegacyMigration({ payload, mapBytes: zhuji });
  assert.equal(snapshot.shelves.length, 66);
  assert.equal(snapshot.regions.length, 2);
  assert.deepEqual(shelfOf(snapshot, 'S005').faceConfig, { edge: 0, start: 1, a: 8, b: 9 });
  assert.equal(shelfOf(snapshot, 'S008').faceConfig, null);
  assert.equal(shelfOf(snapshot, 'S008').source.namingCleared, true);
  assert.equal(shelfOf(snapshot, 'S064').faceConfig.a, 6);
});

test('真实旧版布局双键保留原手工架和合并关系，按现有区域规则重新排号', async () => {
  const mapBytes = await readFile(new URL('data/南昌县图书馆/南昌县图书馆二楼20261022.stcmx', sibling));
  const payload = JSON.parse(await readFile(new URL('plan/界面布局梳理验收/实施前-双键原值.json', sibling), 'utf8'));
  const annotationKey = Object.keys(payload).find(key => key.startsWith('shelf-annotations-v1/'));
  const legacy = JSON.parse(payload[annotationKey]);
  const result = await prepareLegacyMigration({ payload, mapBytes, offsetM: { x: 0, y: 0 }, offsetConfirmed: true });
  assert.deepEqual(result.counts, { active: 24, deleted: 1, merged: 1, regions: 1 });
  assert.equal(shelfOf(result.snapshot, 'S023').lifecycle, 'deleted');
  assert.equal(shelfOf(result.snapshot, 'S002').lifecycle, 'merged');
  assert.deepEqual(shelfOf(result.snapshot, 'M001').cornersGrid, legacy.createdShelves[0].corners);
  assert.equal(result.snapshot.regions[0].rule.startRack, 1);
  assert.equal(result.snapshot.regions[0].rule.majorAxis, 'column');
  assert.equal(legacy.routes.R001.startRack, 401);
});

test('旧双键保留合法交叠的空区域，拒绝完整重复包含并指出旧书架和两个区域', async () => {
  const { payload, keys } = await envelope();
  const corners = (left, bottom, right, top) => [[left, top], [right, top], [right, bottom], [left, bottom]];
  const region = (id, boundary) => ({ id, rev: 1, status: '待 Codex 标注', corners: boundary });
  const annotations = {
    version: 1, maxRegionNumber: 2, shelves: {},
    createdShelves: [{ id: 'M001', corners: corners(20, 15, 34, 21) }],
    regions: [region('R001', corners(17, 12, 38, 24)), region('R002', corners(33, 12, 42, 24))],
  };
  payload.storage[keys.annotation] = JSON.stringify(annotations);
  const { snapshot } = await prepareLegacyMigration({ payload, mapBytes: zhuji });
  const [first, second] = snapshot.regions;
  assert.equal(shelfOf(snapshot, 'M001').regionId, first.id);
  assert.equal(second.displayCode, 'R002');
  assert.deepEqual(second.boundaryGrid, annotations.regions[1].corners);
  assert.ok(snapshot.shelves.every(shelf => shelf.regionId !== second.id));

  annotations.regions[1].corners = corners(18, 12, 38, 24);
  payload.storage[keys.annotation] = JSON.stringify(annotations);
  await assert.rejects(prepareLegacyMigration({ payload, mapBytes: zhuji }), /旧区域无法恢复.*M001.*R001、R002.*同时完整包含/);
  annotations.regions[1].corners = corners(18, 12, 18, 24);
  payload.storage[keys.annotation] = JSON.stringify(annotations);
  await assert.rejects(prepareLegacyMigration({ payload, mapBytes: zhuji }), /旧区域存在无效边界/);
});

test('偏移针对 1.0.1、缺键、自定义和损坏键重建，历史不符及未知来源要求确认', async () => {
  const historicalCsv = await readFile(officialCsvPath, 'utf8');
  const { payload, keys } = await envelope(zhuji, '1.0.1');
  let result = await prepareLegacyMigration({ payload, mapBytes: zhuji, historicalCsv });
  assert.deepEqual(result.offsetDecision.selected, { x: 0, y: 0 });
  assert.equal(result.offsetDecision.candidates[0].csvMatches, true);
  payload.toolVersion = '1.0.2';
  result = await prepareLegacyMigration({ payload, mapBytes: zhuji });
  assert.deepEqual(result.offsetDecision.selected, { x: -2, y: 2 });
  result = await prepareLegacyMigration({ payload, mapBytes: zhuji, historicalCsv });
  assert.equal(result.offsetDecision.needsConfirmation, true);
  assert.equal(result.sourceDigest, null);
  result = await prepareLegacyMigration({ payload, mapBytes: zhuji, historicalCsv,
    offsetConfirmed: true, offsetM: { x: 0, y: 0 } });
  assert.deepEqual(result.offsetDecision.selected, { x: 0, y: 0 });
  payload.storage[keys.offset] = JSON.stringify({ version: 1, x: 1.25, y: -3.5 });
  result = await prepareLegacyMigration({ payload, mapBytes: zhuji });
  assert.deepEqual(result.offsetDecision.selected, { x: 1.25, y: -3.5 });
  payload.storage[keys.offset] = '损坏JSON';
  result = await prepareLegacyMigration({ payload, mapBytes: zhuji });
  assert.equal(result.issues[0].code, 'LEGACY_OFFSET_DAMAGED');
  assert.deepEqual(result.offsetDecision.selected, { x: -2, y: 2 });
  result = await prepareLegacyMigration({ payload: { [keys.review]: '[]' }, mapBytes: zhuji });
  assert.equal(result.offsetDecision.needsConfirmation, true);
});

test('存在错误 SHA、越界物理增量、书架或合并引用歧义时立即阻断', async () => {
  const { payload, keys } = await envelope();
  payload.map.sha256 = 'f'.repeat(64);
  await assert.rejects(prepareLegacyMigration({ payload, mapBytes: zhuji }), /SHA-256/);
  payload.map.sha256 = null;
  payload.map.scannedOffset = 999999;
  payload.storage = {};
  await assert.rejects(prepareLegacyMigration({ payload, mapBytes: zhuji }), /越出|超出|超界/);
  payload.map.scannedOffset = 0;
  payload.storage[keys.annotation] = JSON.stringify({ ...noRegions, shelves: { S001: { mergedInto: 'S999' } } });
  await assert.rejects(prepareLegacyMigration({ payload, mapBytes: zhuji }), /合并目标无法对应/);
  payload.storage[keys.annotation] = JSON.stringify({ ...noRegions, shelves: { S999: { naming: null } } });
  await assert.rejects(prepareLegacyMigration({ payload, mapBytes: zhuji }), /找不到注记对应/);
});

test('项目事务原子迁移、拒绝重复、显式废弃重开和换机备份独立重开', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'map-office-legacy-test-'));
  const openPath = join(directory, '迁移项目.mapproject');
  const backupPath = join(directory, '校验 副本.mapproject');
  const rawPath = join(directory, '浏览器原始备份.json');
  const responses = new Map();
  const service = createProjectService({
    extensions: createLegacyMethods(),
    emit(event) { if (event.event === 'job.result') responses.get(event.jobId)?.(event); },
  });
  t.after(async () => { await service.close(); await rm(directory, { recursive: true, force: true }); });
  const ask = (method, params) => service.dispatch(method, params);
  const need = async (method, params) => {
    const response = await ask(method, params);
    assert.equal(response.ok, true, JSON.stringify(response));
    return response.value;
  };
  const { payload } = await envelope();
  await writeFile(rawPath, JSON.stringify(payload));
  const project = await need('project.create', { path: openPath, name: '老数据迁移' });
  const sessionId = project.sessionId;
  const preview = async params => {
    const { jobId } = await need('legacy.prepare', { sessionId, backupPath: rawPath, mapPath: zhujiPath, ...params });
    return new Promise(resolve => responses.set(jobId, resolve));
  };
  const wrong = await preview({ mapPath: rightHallPath });
  assert.equal(wrong.ok, false);
  let db = openProjectDb(openPath, { readOnly: true });
  try {
    for (const table of ['maps', 'map_assets', 'map_versions', 'legacy_imports']) {
      assert.equal(db.prepare('SELECT count(*) AS value FROM ' + table).get().value, 0);
    }
  } finally { db.close(); }
  const prepared = await preview({});
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  assert.equal(prepared.value.canCommit, true);
  const mutation = { sessionId, previewId: prepared.value.previewId, confirmed: true, mutationId: randomUUID() };
  const first = await need('legacy.commit', mutation);
  const replayed = await need('legacy.commit', mutation);
  assert.deepEqual(replayed, first);
  const duplicate = (await preview({ mapId: first.mapId })).value;
  assert.equal(duplicate.canCommit, false);
  assert.equal(duplicate.previous[0].versionId, first.version.versionId);
  assert.equal((await ask('legacy.commit', { ...mutation, previewId: duplicate.previewId,
    mutationId: randomUUID() })).code, 'LEGACY_SOURCE_EXISTS');
  await need('draft.discard', { sessionId, versionId: first.version.versionId, mapId: first.mapId,
    expectedRevision: 0, confirm: true, mutationId: randomUUID() });
  const discarded = (await preview({ mapId: first.mapId })).value;
  assert.equal(discarded.canReopen, true);
  const reopening = { ...mutation, previewId: discarded.previewId, mutationId: randomUUID() };
  assert.equal((await ask('legacy.commit', reopening)).code, 'LEGACY_REOPEN_REQUIRED');
  const next = await need('legacy.commit', { ...reopening, reopen: true });
  assert.notEqual(next.version.versionId, first.version.versionId);
  assert.equal(next.legacySourceId, first.legacySourceId);

  const saved = await need('project.backup', { sessionId, path: backupPath, replace: false, observed: null });
  assert.equal(saved.integrityCheck, 'ok');
  assert.deepEqual(saved.foreignKeyCheck, []);
  const another = await need('project.open', { path: backupPath });
  assert.equal(another.project.id, project.project.id);
  const version = await need('map.getVersion', {
    sessionId: another.sessionId, mapId: next.mapId, versionId: next.version.versionId,
  });
  assert.equal(version.snapshot.shelves.length, 66);
  db = openProjectDb(backupPath, { readOnly: true });
  try {
    const stored = db.prepare('SELECT * FROM legacy_imports').all();
    assert.equal(stored.length, 1);
    assert.deepEqual(JSON.parse(stored[0].legacy_payload), payload);
    assert.equal(Object.keys(JSON.parse(stored[0].source_manifest_json).oldShelfIds).length, 66);
  } finally { db.close(); }
});
