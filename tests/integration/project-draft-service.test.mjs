import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { validateSnapshot } from '../../src/shared/contracts/index.js';
import { createProjectService } from '../../src/worker/project/index.js';
import { createPublishMethods } from '../../src/worker/project/publish-service.js';
import { createToolMethods } from '../../src/worker/project/tools-service.js';
import { openProjectDb } from '../../src/worker/db/index.js';
import {
  describeShelfLabels, describeShelfNodes, describeSnapshotNodes, detectBaseShelves, loadAutoSparseShelves,
  planRegionMutation, snapshotGeometry,
} from '../../src/shared/annotations/index.js';
import { applyVerifiedShelfBounds, applyVerifiedShelfNaming } from '../../src/legacy/verifiedPresets.js';
import { buildShelfNodeCsv } from '../../src/shared/exports/index.js';
import { fingerprintMap, gridToWorld, mapMetrics, parseMap, readGrid } from '../../src/shared/map/index.js';
import { nanchangMap, r002Boundary } from '../fixtures/nanchang-r002.mjs';

function mapBytes() {
  const meta = {
    dimension_width: 130, dimension_height: 100, origin_x: 4.5, origin_y: 3.2,
    resolution_x: 0.05, resolution_y: 0.05, floor: 2,
  };
  function field(name, value) {
    const key = Buffer.from(name);
    const text = Buffer.from(String(value));
    const data = Buffer.alloc(4 + key.length + text.length);
    data.writeUInt16LE(key.length, 0);
    key.copy(data, 2);
    data.writeUInt16LE(text.length, 2 + key.length);
    text.copy(data, 4 + key.length);
    return data;
  }
  return Buffer.concat([Buffer.from('STCM'), ...Object.entries(meta).map(([k, v]) => field(k, v)),
    Buffer.from('vnd.slamtec.map-layer/vnd.grid-map+binary\0explore'), Buffer.alloc(130 * 100 + 2)]);
}

const appData = file => new URL('../../../stmc-map/' + file, import.meta.url);
const resultValue = result => {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
};
const rect = (x, y, length = 15, depth = 4) => [[x, y + depth], [x + length, y + depth], [x + length, y], [x, y]];

async function arrange(t, extensions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'map-marker-project-'));
  const path = join(dir, '地图 二楼.mapproject');
  const stcm = join(dir, '地图 二楼.stcmx');
  const emitter = new EventEmitter();
  const events = [];
  const service = createProjectService({ extensions, emit(event) { events.push(event); emitter.emit('job', event); } });
  t.after(async () => {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  });
  function waitEvent(id, predicate = event => event.event === 'job.result') {
    const previous = events.find(entry => entry.jobId === id && predicate(entry));
    if (previous) return Promise.resolve(previous);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        emitter.off('job', receive);
        reject(new Error('Missing project job event for ' + id));
      }, 8000);
      function receive(event) {
        if (event.jobId !== id || !predicate(event)) return;
        clearTimeout(timeout);
        emitter.off('job', receive);
        resolve(event);
      }
      emitter.on('job', receive);
    });
  }
  await writeFile(stcm, mapBytes());
  const project = resultValue(await service.dispatch('project.create', { path, name: '诸暨 地图' }));
  async function prepare(sessionId = project.sessionId, input = {}) {
    const { jobId } = resultValue(await service.dispatch('map.prepareImport', {
      sessionId, path: stcm, name: '二楼', floorLabel: '2F', ...input,
    }));
    return waitEvent(jobId);
  }
  async function importDraft(input) {
    const preview = resultValue(await prepare(project.sessionId, input));
    const importRequest = { sessionId: project.sessionId, previewId: preview.previewId, mutationId: randomUUID() };
    const committed = resultValue(await service.dispatch('map.commitImport', importRequest));
    const scope = { sessionId: project.sessionId, mapId: committed.mapId, versionId: committed.version.versionId };
    return { committed, importRequest, scope };
  }
  return { path, dir, project, service, waitEvent, prepare, importDraft };
}

async function apply(service, scope, expectedRevision, kind, command = {}) {
  return service.dispatch('draft.apply', { ...scope, expectedRevision, kind, ...command, mutationId: randomUUID() });
}

async function previewAndApply(service, scope, expectedRevision, kind, command = {}) {
  const preview = resultValue(await service.dispatch('draft.preview', { ...scope, expectedRevision, kind, ...command }));
  return resultValue(await apply(service, scope, expectedRevision, kind, { previewId: preview.previewId }));
}

async function businessFixture(t, extensions) {
  const { service, importDraft, waitEvent } = await arrange(t, extensions);
  const { scope } = await importDraft();
  const ids = [];
  for (const [index, y] of [70, 48, 26].entries()) {
    const reply = resultValue(await apply(service, scope, index, 'shelf.create', { cornersGrid: rect(25, y, 85, 8) }));
    ids.push(reply.changed.shelves[0].id);
  }
  const region = resultValue(await apply(service, scope, 3, 'region.create', { shelfIds: ids })).changed.regions[0];
  const read = () => service.dispatch('map.getVersion', scope).then(resultValue);
  const command = async (kind, params = {}) => apply(service, scope, (await read()).revision, kind, params);
  const preview = async params => service.dispatch('draft.preview', { ...scope, expectedRevision: (await read()).revision, ...params });
  const assign = async (code = '010101') => previewAndApply(service, scope, (await read()).revision,
    'region.updateBusinessCode', { regionId: region.id, businessCode: code });
  const history = async method => resultValue(await service.dispatch(method,
    { ...scope, expectedRevision: (await read()).revision, mutationId: randomUUID() }));
  const ordered = async () => {
    const version = await read();
    const { shelves, regions } = snapshotGeometry(version.snapshot);
    const labels = describeShelfLabels(regions, shelves, mapMetrics(version.parse));
    const byId = new Map(shelves.map(shelf => [shelf.id, shelf]));
    return labels.byRegion.get(region.id).shelfIds.map(id => byId.get(id));
  };
  return { service, scope, waitEvent, read, command, preview, assign, history, ordered, region };
}

test('区域业务编号混排单/双面，拦截隐含面冲突和末列越界并保持修订，支持撤销重做', async t => {
  const env = await businessFixture(t);
  const [first, second] = await env.ordered();
  const set = (shelfId, config) => env.command('shelf.updateBusiness', { shelfId, ...config });
  resultValue(await set(second.id, { faceMode: 'singleA' }));
  const invalid = await env.preview({ kind: 'region.updateBusinessCode', regionId: env.region.id, businessCode: '0101' });
  assert.equal(invalid.code, 'INVALID_ARGUMENT');
  assert.match(invalid.message, /6 位/);
  const before = await env.read();
  await env.assign();
  const numbered = await env.read();
  assert.equal(numbered.snapshot.regions[0].businessCode, '010101');
  assert.deepEqual((await env.ordered()).map(shelf => shelf.businessCode), ['010101001', '010101003', '010101004']);
  const nodes = version => describeSnapshotNodes(version.snapshot, mapMetrics(version.parse));
  assert.deepEqual(nodes(numbered), nodes(before));
  const collision = await set(second.id, { businessCode: '010101002', businessCodeScheme: 'structured' });
  assert.equal(collision.code, 'INVALID_ARGUMENT');
  assert.match(collision.message, new RegExp(first.displayCode + ' B 面.*' + second.displayCode + ' A 面'));
  const overrun = await set(second.id, { faceConfig: { edge: 0, a: 2, b: 1, startColumn: 999 } });
  assert.equal(overrun.code, 'INVALID_ARGUMENT');
  assert.match(overrun.message, new RegExp(second.displayCode + ' A 面.*999'));
  assert.deepEqual((await env.read()).snapshot, numbered.snapshot);
  assert.equal((await env.read()).revision, numbered.revision);
  resultValue(await set(second.id, { businessCode: '010101020', businessCodeScheme: 'structured' }));
  await env.history('draft.undo');
  assert.equal((await env.ordered())[1].businessCode, '010101003');
  await env.history('draft.redo');
  assert.equal((await env.ordered())[1].businessCode, '010101020');
});

test('仅 B 面书架的复制与中间拆节继承面型，重新赋码只占一个业务架号', async t => {
  const env = await businessFixture(t);
  const [, original] = await env.ordered();
  resultValue(await env.command('shelf.updateBusiness', { shelfId: original.id, faceMode: 'singleB' }));
  await env.assign();
  const copy = resultValue(await env.command('shelf.duplicate', { shelfId: original.id })).changed.shelves
    .find(shelf => shelf.id !== original.id);
  const split = resultValue(await env.command('shelf.removeSection', { shelfId: original.id, targetColumn: 2 })).changed.shelves
    .find(shelf => shelf.id !== original.id);
  assert.ok(copy && split);
  for (const item of [copy, split]) {
    assert.equal(item.faceMode, 'singleB');
    assert.equal(item.businessCode, null);
    assert.equal(item.businessCodeScheme, undefined);
  }
  await env.assign();
  let rack = 1;
  for (const item of await env.ordered()) {
    assert.equal(item.businessCode, '010101' + String(rack).padStart(3, '0'));
    assert.equal(item.businessCodeScheme, 'structured');
    if ([original.id, copy.id, split.id].includes(item.id)) assert.equal(item.faceMode, 'singleB');
    rack += item.faceMode === 'singleB' ? 1 : 2;
  }
  assert.equal(rack, 8);
});

test('旧项目相邻 9 位数字和 999 旧码可正常编辑、撤销换码及发布预检', async t => {
  const env = await businessFixture(t, { ...createPublishMethods(), ...createToolMethods() });
  const oldCodes = ['010101001', '010101002', '010101999'];
  const [first, second, third] = await env.ordered();
  for (const [index, item] of [first, second, third].entries()) {
    resultValue(await env.command('shelf.updateBusiness', { shelfId: item.id, businessCode: oldCodes[index] }));
  }
  resultValue(await env.command('shelf.updateBusiness', { shelfId: third.id, faceMode: 'singleA' }));
  resultValue(await env.command('shelf.updateBusiness', {
    shelfId: second.id, businessCode: '010101020', businessCodeScheme: 'structured',
  }));
  await env.history('draft.undo');
  assert.deepEqual((await env.ordered()).map(item => [item.businessCode, item.businessCodeScheme]),
    oldCodes.map(code => [code, undefined]));
  const { service, scope } = env;
  resultValue(await service.dispatch('tools.updateCalibration', {
    ...scope, expectedRevision: (await env.read()).revision, mutationId: randomUUID(),
    offsetM: { x: -2, y: 2 }, mode: 'manualOffset', confirmed: true, controlPoints: [{ id: 'P01', gridXY: [1, 2] }],
  }));
  const { jobId } = resultValue(await service.dispatch('version.preparePublish', {
    ...scope, expectedRevision: (await env.read()).revision,
  }));
  const prepared = resultValue(await env.waitEvent(jobId));
  assert.equal(prepared.canPublish, true, JSON.stringify(prepared.issues));
});

test('坐标校准将几何和列数组合作为一步提交，交叠失败后可继续操作并一步撤销', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const first = resultValue(await apply(service, scope, 0, 'shelf.create', {
    cornersGrid: rect(10, 10),
  })).changed.shelves[0];
  const second = resultValue(await apply(service, scope, 1, 'shelf.create', {
    cornersGrid: rect(10, 30),
  })).changed.shelves[0];
  const read = () => service.dispatch('map.getVersion', scope).then(resultValue);
  const before = await read();
  const rejected = await apply(service, scope, 2, 'shelf.calibrate', {
    items: [first, second].map(shelf => ({ shelfId: shelf.id, cornersGrid: rect(22, 20), columns: 6 })),
  });
  assert.equal(rejected.code, 'INVALID_ARGUMENT');
  assert.deepEqual((await read()).snapshot, before.snapshot);
  const geometry = [rect(10, 11), rect(10, 33)];
  const applied = resultValue(await apply(service, scope, 2, 'shelf.calibrate', {
    items: [first, second].map((shelf, index) => ({ shelfId: shelf.id, cornersGrid: geometry[index], columns: 6 })),
  }));
  assert.equal(applied.revision, 3);
  const revised = await read();
  assert.equal(revised.operations.find(operation => operation.sequence === revised.operationCursor)?.kind, 'shelf.calibrate');
  for (const [index, shelf] of revised.snapshot.shelves.entries()) {
    assert.deepEqual(shelf.cornersGrid, geometry[index]);
    assert.deepEqual([shelf.faceConfig.a, shelf.faceConfig.b], [6, 6]);
  }
  resultValue(await service.dispatch('draft.undo', { ...scope, expectedRevision: 3, mutationId: randomUUID() }));
  assert.deepEqual((await read()).snapshot, before.snapshot);
});

async function exerciseRegionPreview(service, scope, command) {
  const read = async () => resultValue(await service.dispatch('map.getVersion', scope));
  const before = await read();
  const input = { ...scope, expectedRevision: before.revision, ...command };
  const preview = async () => resultValue(await service.dispatch('draft.preview', input));
  const abandoned = await preview();
  resultValue(await service.dispatch('job.cancel', { sessionId: scope.sessionId, previewId: abandoned.previewId }));
  assert.equal((await apply(service, scope, before.revision, command.kind, { previewId: abandoned.previewId })).code, 'PREVIEW_STALE');
  assert.deepEqual(await read(), before);

  const stale = await preview();
  const approved = await preview();
  const applied = resultValue(await apply(service, scope, before.revision, command.kind, { previewId: approved.previewId }));
  assert.deepEqual(applied.changed, approved.changed);
  assert.equal(applied.revision, before.revision + 1);
  assert.equal(applied.operationCursor, before.operationCursor + 1);
  assert.equal((await apply(service, scope, applied.revision, command.kind, { previewId: stale.previewId })).code, 'PREVIEW_STALE');
  const after = await read();
  assert.equal(after.operations.at(-1).kind, command.kind);

  const move = async (kind, expectedRevision) => resultValue(await service.dispatch(kind, {
    ...scope, expectedRevision, mutationId: randomUUID(),
  }));
  const undone = await move('draft.undo', after.revision);
  assert.equal(undone.operationCursor, before.operationCursor);
  assert.deepEqual((await read()).snapshot, before.snapshot);
  const redone = await move('draft.redo', undone.revision);
  assert.equal(redone.operationCursor, after.operationCursor);
  const current = await read();
  assert.deepEqual(current.snapshot, after.snapshot);
  return { approved, current };
}

test('项目隔离、解析失败与取消不落库、导入确认原子且重复确认幂等', async t => {
  const { service, project, dir, prepare, importDraft } = await arrange(t);
  const broken = join(dir, '损坏图.stcm');
  await writeFile(broken, 'invalid content');
  assert.equal((await prepare(project.sessionId, { path: broken })).code, 'INVALID_MAP');
  assert.deepEqual(resultValue(await service.dispatch('map.list', { sessionId: project.sessionId })), []);
  const abandoned = resultValue(await prepare());
  resultValue(await service.dispatch('job.cancel', { sessionId: project.sessionId, previewId: abandoned.previewId }));
  assert.equal((await service.dispatch('map.commitImport', {
    sessionId: project.sessionId, previewId: abandoned.previewId, mutationId: randomUUID(),
  })).code, 'PREVIEW_STALE');
  const { committed, scope, importRequest } = await importDraft();
  assert.deepEqual(resultValue(await service.dispatch('map.commitImport', importRequest)), committed);
  assert.equal(committed.version.versionNo, 1);
  assert.equal(committed.maps.length, 1);
  const floor = resultValue(await service.dispatch('map.getVersion', { ...scope, includeGrid: true }));
  assert.equal(floor.grid.length, 130 * 100);
  assert.equal(floor.grid.constructor, Int8Array);
  assert.deepEqual(floor.calibration.offsetM, { x: -2, y: 2 });
  const secondProject = resultValue(await service.dispatch('project.create', { name: '馆乙', path: join(dir, '其他馆.mapproject') }));
  assert.deepEqual(secondProject.maps, []);
  assert.equal((await service.dispatch('map.getVersion', { ...scope, sessionId: secondProject.sessionId })).code, 'NOT_FOUND');
});

test('无应答幂等、同 ID 异负载拒绝、重新打开仍可撤销重做，结束草稿清理步骤保留收据', async t => {
  const { service, path, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const command = {
    ...scope, expectedRevision: 0, mutationId: randomUUID(), kind: 'shelf.create',
    cornersGrid: rect(15.24258513, 32.68791449),
  };
  const saved = resultValue(await service.dispatch('draft.apply', command, 'first'));
  const [newShelf] = saved.changed.shelves;
  assert.equal(newShelf.cornersGrid[0][0], 15.24258513);
  assert.equal(saved.revision, 1);
  const conflict = await apply(service, scope, 0, 'shelf.review', { shelfId: newShelf.id });
  assert.equal(conflict.code, 'REVISION_CONFLICT');
  assert.equal(conflict.actualRevision, 1);
  const noOp = resultValue(await apply(service, scope, 1, 'shelf.updateGeometry', {
    shelfId: newShelf.id, cornersGrid: newShelf.cornersGrid,
  }));
  assert.equal(noOp.revision, 1);
  await service.dispatch('project.close', { sessionId: scope.sessionId });
  const reopened = resultValue(await service.dispatch('project.open', { path }));
  const resumed = { ...scope, sessionId: reopened.sessionId };
  assert.deepEqual(resultValue(await service.dispatch('draft.apply', { ...command, sessionId: reopened.sessionId }, 'again')), saved);
  assert.equal((await service.dispatch('draft.apply', {
    ...command, sessionId: reopened.sessionId, cornersGrid: rect(40, 50),
  })).code, 'MUTATION_ID_REUSED');
  const step = (name, revision, extra = {}) => service.dispatch(name, {
    ...resumed, expectedRevision: revision, mutationId: randomUUID(), ...extra,
  });
  assert.equal(resultValue(await step('draft.undo', 1)).operationCursor, 0);
  assert.equal(resultValue(await step('draft.redo', 2)).operationCursor, 1);
  assert.equal(resultValue(await step('draft.undo', 3)).operationCursor, 0);
  const branch = resultValue(await apply(service, resumed, 4, 'shelf.create', { cornersGrid: rect(35, 65) }));
  assert.equal(branch.operationCursor, 1);
  assert.equal((await step('draft.redo', 5)).code, 'INVALID_ARGUMENT');
  const discard = { ...resumed, expectedRevision: 5, mutationId: randomUUID(), confirm: true };
  const ended = resultValue(await service.dispatch('draft.discard', discard));
  assert.equal(ended.status, 'discarded');
  assert.deepEqual(resultValue(await service.dispatch('draft.discard', discard)), ended);
  const db = openProjectDb(path, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM draft_operations').get().n, 0);
    assert.ok(db.prepare('SELECT count(*) n FROM mutation_receipts').get().n >= 6);
  } finally {
    db.close();
  }
});

test('书架合并保留主架身份与 A/B，删除和合并可独立恢复，编号只约束活跃非空项', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const batch = await previewAndApply(service, scope, 0, 'shelf.createBatch', {
    shelves: [ { cornersGrid: rect(20, 22) }, { cornersGrid: rect(20, 28) }, { cornersGrid: rect(54, 52) } ],
  });
  const [main, secondary, third] = batch.changed.shelves;
  const named = resultValue(await apply(service, scope, 1, 'shelf.updateBusiness', {
    shelfId: main.id, businessCode: '   主架  ', faceConfig: { edge: 0, start: 0, a: 2, b: 2 },
  }));
  assert.equal(named.changed.shelves[0].businessCode, '主架');
  assert.equal((await apply(service, scope, 2, 'shelf.updateBusiness', {
    shelfId: secondary.id, businessCode: '主架',
  })).code, 'INVALID_ARGUMENT');
  const merged = await previewAndApply(service, scope, 2, 'shelf.merge', {
    shelfIds: [main.id, secondary.id], mainShelfId: main.id,
  });
  assert.equal(merged.changed.shelves.find(shelf => shelf.id === main.id).faceConfig.a, 2);
  assert.equal(merged.changed.shelves.find(shelf => shelf.id === secondary.id).mergedIntoId, main.id);
  const unmerged = await previewAndApply(service, scope, 3, 'shelf.unmerge', { shelfId: secondary.id });
  assert.deepEqual(unmerged.changed.shelves.find(shelf => shelf.id === main.id).cornersGrid, main.cornersGrid);
  const deleted = resultValue(await apply(service, scope, 4, 'shelf.delete', { shelfId: third.id }));
  assert.equal(deleted.changed.shelves[0].lifecycle, 'deleted');
  assert.equal((await previewAndApply(service, scope, 5, 'shelf.restore', { shelfId: third.id })).changed.shelves[0].lifecycle, 'active');
});

test('区域规则预览列出点名变化，修改排号保持已复核，预览无法跨修订使用', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const batch = await previewAndApply(service, scope, 0, 'shelf.createBatch', {
    shelves: [ { cornersGrid: rect(20, 22) }, { cornersGrid: rect(50, 26) } ],
  });
  const shelfIds = batch.changed.shelves.map(shelf => shelf.id);
  const geometry = resultValue(await apply(service, scope, 1, 'region.create', { shelfIds }));
  const [region] = geometry.changed.regions;
  resultValue(await apply(service, scope, 2, 'shelf.review', { shelfIds }));
  const command = { kind: 'region.update', regionId: region.id, prefix: '二楼甲', rule: { majorAxis: 'row' } };
  const preview = resultValue(await service.dispatch('draft.preview', { ...scope, expectedRevision: 3, ...command }));
  assert.equal(preview.numberingChanges.length, 2);
  const applied = resultValue(await apply(service, scope, 3, command.kind, { previewId: preview.previewId }));
  assert.equal(applied.changed.shelves.length, 0);
  assert.equal(applied.changed.regions[0].rule.majorAxis, 'row');
  const current = resultValue(await service.dispatch('map.getVersion', scope));
  assert.equal(current.snapshot.shelves.filter(shelf => shelf.reviewState === 'reviewed').length, 2);
  const stale = resultValue(await service.dispatch('draft.preview', {
    ...scope, expectedRevision: 4, kind: 'shelf.updateBusiness', shelfId: shelfIds[0], businessCode: '新',
  }));
  resultValue(await apply(service, scope, 4, 'shelf.updateBusiness', { shelfId: shelfIds[0], businessCode: '先写' }));
  assert.equal((await apply(service, scope, 5, 'shelf.updateBusiness', { previewId: stale.previewId })).code, 'PREVIEW_STALE');
});

test('所选书架建区取空来源区域，预览删除并可撤销重做', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const batch = await previewAndApply(service, scope, 0, 'shelf.createBatch', {
    shelves: [[20, 22], [20, 28], [55, 22], [95, 22]].map(([x, y]) => ({ cornersGrid: rect(x, y) })),
  });
  const shelfIds = batch.changed.shelves.map(shelf => shelf.id);
  const old = resultValue(await apply(service, scope, 1, 'region.create', { shelfIds: shelfIds.slice(0, 2) })).changed.regions[0];
  const partial = resultValue(await apply(service, scope, 2, 'region.create', { shelfIds: shelfIds.slice(2) })).changed.regions[0];
  const { approved, current } = await exerciseRegionPreview(service, scope, { kind: 'region.create', shelfIds: shelfIds.slice(0, 3) });
  assert.deepEqual(approved.changed.removedRegionIds, [old.id]);
  const [retained, region] = current.snapshot.regions;
  assert.notEqual(region.id, old.id);
  assert.equal(region.boundaryMode, 'auto');
  assert.equal(region.prefix, '2区');
  assert.equal(retained.id, partial.id);
  assert.equal(retained.prefix, '1区');
  assert.ok(Math.min(...retained.boundaryGrid.map(point => point[0])) > Math.min(...partial.boundaryGrid.map(point => point[0])));
  assert.deepEqual(current.snapshot.shelves.map(shelf => shelf.regionId), [region.id, region.id, region.id, retained.id]);
});

test('取空区域后，可默认恢复原区内已删除书架与已合并次架', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const batch = await previewAndApply(service, scope, 0, 'shelf.createBatch', {
    shelves: [{ cornersGrid: rect(20, 22) }, { cornersGrid: rect(20, 28) }, { cornersGrid: rect(53, 22) }],
  });
  const [main, secondary, deleted] = batch.changed.shelves.map(shelf => shelf.id);
  const original = resultValue(await apply(service, scope, 1, 'region.create', { shelfIds: [main, secondary, deleted] }));
  const originalId = original.changed.regions[0].id;
  resultValue(await apply(service, scope, 2, 'shelf.delete', { shelfId: deleted }));
  await previewAndApply(service, scope, 3, 'shelf.merge', { shelfIds: [main, secondary], mainShelfId: main });
  const moved = await previewAndApply(service, scope, 4, 'region.create', { shelfIds: [main] });
  assert.deepEqual(moved.changed.removedRegionIds, [originalId]);
  for (const [kind, shelfId] of [['shelf.restore', deleted], ['shelf.unmerge', secondary]]) {
    const failed = await service.dispatch('draft.preview', { ...scope, expectedRevision: 5, kind, shelfId, regionId: originalId });
    assert.equal(failed.code, 'INVALID_ARGUMENT');
  }
  const restored = await previewAndApply(service, scope, 5, 'shelf.restore', { shelfId: deleted, regionId: null });
  const split = await previewAndApply(service, scope, 6, 'shelf.unmerge', { shelfId: secondary });
  for (const [id, result] of [[deleted, restored], [secondary, split]]) {
    const shelf = result.changed.shelves.find(shelf => shelf.id === id);
    assert.equal(shelf.lifecycle, 'active');
    assert.equal(shelf.regionId, null);
    assert.equal(shelf.restore, undefined);
  }
});

test('从手绘区域取走部分或全部书架时保留边界，完整重复包含阻断预览', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const batch = await previewAndApply(service, scope, 0, 'shelf.createBatch', {
    shelves: [{ cornersGrid: rect(20, 22) }, { cornersGrid: rect(20, 43) }],
  });
  const shelfIds = batch.changed.shelves.map(shelf => shelf.id);
  const boundaryGrid = rect(10, 10, 42, 55);
  resultValue(await apply(service, scope, 1, 'region.create', { shelfIds, boundaryGrid }));
  const before = resultValue(await service.dispatch('map.getVersion', scope));
  for (const selection of [[shelfIds[0]], shelfIds]) {
    const blocked = await service.dispatch('draft.preview', {
      ...scope, expectedRevision: before.revision, kind: 'region.create', shelfIds: selection,
    });
    assert.equal(blocked.code, 'INVALID_ARGUMENT');
    assert.match(blocked.message, /书架 M001.*R001、R002.*同时完整包含/);
  }
  assert.deepEqual(resultValue(await service.dispatch('map.getVersion', scope)), before);
});

test('更新边界同步完整落入的书架、释放越界原架并收缩其他自动区域', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const batch = await previewAndApply(service, scope, 0, 'shelf.createBatch', {
    shelves: [[20, 22], [20, 34], [41, 32], [62, 33], [91, 34]].map(([x, y]) => ({ cornersGrid: rect(x, y) })),
  });
  const [outside, retained, unassigned, incoming, other] = batch.changed.shelves.map(shelf => shelf.id);
  const target = resultValue(await apply(service, scope, 1, 'region.create', { shelfIds: [outside, retained] })).changed.regions[0];
  const source = resultValue(await apply(service, scope, 2, 'region.create', { shelfIds: [incoming, other] })).changed.regions[0];
  const boundaryGrid = rect(14, 30, 65, 14);
  const { approved, current } = await exerciseRegionPreview(service, scope, { kind: 'region.update', regionId: target.id, boundaryGrid });
  assert.deepEqual(new Set(approved.numberingChanges.map(change => change.shelfId)), new Set([outside, unassigned, incoming, other]));
  assert.deepEqual(approved.changed.removedRegionIds, []);
  assert.deepEqual(current.snapshot.regions[0].boundaryGrid, boundaryGrid);
  assert.equal(current.snapshot.regions[0].boundaryMode, 'manual');
  assert.ok(Math.min(...current.snapshot.regions[1].boundaryGrid.map(point => point[0])) >
    Math.min(...source.boundaryGrid.map(point => point[0])));
  const membership = new Map(current.snapshot.shelves.map(shelf => [shelf.id, shelf.regionId]));
  assert.deepEqual([outside, retained, unassigned, incoming, other].map(id => membership.get(id)),
    [null, target.id, target.id, target.id, source.id]);

  const expanded = rect(14, 30, 95, 14);
  const applied = await exerciseRegionPreview(service, scope, { kind: 'region.update', regionId: target.id, boundaryGrid: expanded });
  assert.deepEqual(applied.approved.changed.removedRegionIds, [source.id]);
  resultValue(await apply(service, scope, applied.current.revision, 'region.update', { regionId: target.id, shelfIds: [] }));
  const cleared = resultValue(await service.dispatch('map.getVersion', scope));
  assert.deepEqual(cleared.snapshot.regions.map(region => [region.id, region.boundaryGrid]), [[target.id, expanded]]);
  assert.ok(cleared.snapshot.shelves.every(shelf => shelf.regionId === null));
});

test('手绘建区推导成员，允许空区、部分书架和相触边界，重开后可撤销取空的来源区', async t => {
  const { service, path, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const batch = await previewAndApply(service, scope, 0, 'shelf.createBatch', {
    shelves: [20, 60].map(x => ({ cornersGrid: rect(x, 22) })),
  });
  const shelfIds = batch.changed.shelves.map(shelf => shelf.id);
  const source = resultValue(await apply(service, scope, 1, 'region.create', { shelfIds })).changed.regions[0];
  const first = resultValue(await apply(service, scope, 2, 'region.create', { boundaryGrid: rect(14, 20, 24, 10) }));
  assert.equal(first.changed.shelves[0].regionId, first.changed.regions.at(-1).id);
  assert.ok(first.changed.regions.find(region => region.id === source.id).boundaryGrid.every(point => point[0] > 50));
  const partial = resultValue(await apply(service, scope, 3, 'region.create', { boundaryGrid: rect(31, 23, 34, 15) }));
  const touch = resultValue(await apply(service, scope, 4, 'region.create', { boundaryGrid: rect(65, 24, 23, 14) }));
  assert.deepEqual(partial.changed.shelves, []);
  assert.deepEqual(touch.changed.shelves, []);

  const before = resultValue(await service.dispatch('map.getVersion', scope));
  const { approved, current } = await exerciseRegionPreview(service, scope, {
    kind: 'region.create', boundaryGrid: rect(55, 21, 27, 9),
  });
  assert.deepEqual(approved.changed.removedRegionIds, [source.id]);
  assert.equal(current.snapshot.shelves[1].regionId, current.snapshot.regions.at(-1).id);

  resultValue(await service.dispatch('project.close', { sessionId: scope.sessionId }));
  const reopened = resultValue(await service.dispatch('project.open', { path }));
  const reopenedScope = { ...scope, sessionId: reopened.sessionId };
  const read = async () => resultValue(await service.dispatch('map.getVersion', reopenedScope));
  assert.deepEqual((await read()).snapshot, current.snapshot);
  const step = async (kind, expectedRevision) => resultValue(await service.dispatch(kind, {
    ...reopenedScope, expectedRevision, mutationId: randomUUID(),
  }));
  const undone = await step('draft.undo', current.revision);
  assert.deepEqual((await read()).snapshot, before.snapshot);
  await step('draft.redo', undone.revision);
  assert.deepEqual((await read()).snapshot, current.snapshot);
  const db = openProjectDb(path, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});

test('单架与批量修改归属，先收缩有成员的自动来源区，再一次清理取空的来源区', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const batch = await previewAndApply(service, scope, 0, 'shelf.createBatch', {
    shelves: [[20, 20], [45, 20], [20, 50], [75, 50]].map(([x, y]) => ({ cornersGrid: rect(x, y) })),
  });
  const [a, b, c, d] = batch.changed.shelves.map(shelf => shelf.id);
  const source = resultValue(await apply(service, scope, 1, 'region.create', { shelfIds: [a, b] })).changed.regions[0];
  const target = resultValue(await apply(service, scope, 2, 'region.create', { shelfIds: [c] })).changed.regions[0];
  const another = resultValue(await apply(service, scope, 3, 'region.create', { shelfIds: [d] })).changed.regions[0];
  const moved = await previewAndApply(service, scope, 4, 'shelf.updateBusiness', { shelfId: a, regionId: target.id });
  assert.deepEqual(moved.changed.removedRegionIds, []);
  assert.ok(moved.changed.regions.find(region => region.id === source.id).boundaryGrid.every(point => point[0] > 39));
  const { approved, current } = await exerciseRegionPreview(service, scope, {
    kind: 'shelf.batchSet', shelfIds: [b, d], regionId: target.id,
  });
  assert.deepEqual(approved.changed.removedRegionIds, [source.id, another.id]);
  assert.ok(current.snapshot.shelves.every(shelf => shelf.regionId === target.id));
});

test('恢复已归区书架或把未归区书架移动到两个区域内，草稿和操作记录保持原状', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const region = resultValue(await apply(service, scope, 0, 'region.create', { boundaryGrid: rect(10, 10, 40, 40) })).changed.regions[0];
  const shelf = resultValue(await apply(service, scope, 1, 'shelf.create', {
    cornersGrid: rect(32, 30), regionId: region.id,
  })).changed.shelves[0];
  resultValue(await apply(service, scope, 2, 'shelf.delete', { shelfId: shelf.id }));
  resultValue(await apply(service, scope, 3, 'region.create', { boundaryGrid: rect(30, 20, 40, 40) }));
  const unassigned = resultValue(await apply(service, scope, 4, 'shelf.create', { cornersGrid: rect(80, 30) })).changed.shelves[0];
  const before = resultValue(await service.dispatch('map.getVersion', scope));
  const commands = [
    ['shelf.restore', { shelfId: shelf.id }, /M001.*R001、R002.*同时完整包含/],
    ['shelf.updateGeometry', { shelfId: unassigned.id, cornersGrid: shelf.cornersGrid }, /M002.*R001、R002.*同时完整包含/],
  ];
  for (const [kind, input, message] of commands) {
    const blocked = await service.dispatch('draft.preview', { ...scope, expectedRevision: before.revision, kind, ...input });
    assert.equal(blocked.code, 'INVALID_ARGUMENT');
    assert.match(blocked.message, message);
    assert.deepEqual(resultValue(await service.dispatch('map.getVersion', scope)), before);
  }
});

test('整图重新划区继承旧区、重算自动前缀并建立新区，持久化一个草稿操作', async t => {
  const { service, path, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const batch = await previewAndApply(service, scope, 0, 'shelf.createBatch', {
    shelves: [[20, 22], [20, 28], [20, 34], [94, 65], [94, 71], [94, 77]]
      .map(([x, y]) => ({ cornersGrid: rect(x, y) })),
  });
  const empty = resultValue(await apply(service, scope, 1, 'region.create', { boundaryGrid: rect(59, 58, 12, 9) })).changed.regions[0];
  const firstGroup = batch.changed.shelves.slice(0, 3).map(shelf => shelf.id);
  const old = resultValue(await apply(service, scope, 2, 'region.create', {
    shelfIds: firstGroup, boundaryGrid: rect(14, 16, 29, 28), name: '原区域', rule: { startRack: 12, majorAxis: 'row' },
  })).changed.regions[0];
  assert.equal((await apply(service, scope, 3, 'region.regroup')).code, 'PREVIEW_STALE');
  const conflicting = await apply(service, scope, 3, 'region.update', { regionId: old.id, prefix: '2区' });
  const conflict = await service.dispatch('draft.preview', { ...scope, expectedRevision: resultValue(conflicting).revision, kind: 'region.regroup' });
  assert.equal(conflict.code, 'INVALID_ARGUMENT');
  assert.match(conflict.message, /区域前缀 2区 已被使用/);
  resultValue(await apply(service, scope, 4, 'region.update', { regionId: old.id, prefixCustom: false }));

  const { approved, current } = await exerciseRegionPreview(service, scope, { kind: 'region.regroup' });
  const [retained, added] = current.snapshot.regions;
  assert.deepEqual(approved.changed.removedRegionIds, [empty.id]);
  assert.deepEqual([retained.id, retained.displayCode, retained.name, retained.rule],
    [old.id, old.displayCode, old.name, old.rule]);
  assert.equal(retained.boundaryMode, 'auto');
  assert.equal(retained.prefix, '1区');
  assert.equal(added.prefix, '2区');
  assert.ok(approved.numberingChanges.some(change => change.after?.displayNames.includes('1区12架A面1列S')));
  assert.deepEqual(current.snapshot.shelves.map(shelf => shelf.regionId), [retained.id, retained.id, retained.id, added.id, added.id, added.id]);
  resultValue(await service.dispatch('project.close', { sessionId: scope.sessionId }));
  const reopened = resultValue(await service.dispatch('project.open', { path }));
  assert.deepEqual(resultValue(await service.dispatch('map.getVersion', { ...scope, sessionId: reopened.sessionId })), current);
});

test('重新划区预览删除无书架区域，即使点名差异为空', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const empty = resultValue(await apply(service, scope, 0, 'region.create', { boundaryGrid: rect(10, 10) })).changed.regions[0];
  const { approved, current } = await exerciseRegionPreview(service, scope, { kind: 'region.regroup' });
  assert.deepEqual(approved.changed.removedRegionIds, [empty.id]);
  assert.deepEqual(approved.numberingChanges, []);
  assert.deepEqual(current.snapshot.regions, []);
});

test('后台识别期间可查询版本，运行中与排队作业均可取消，线程重建可再次识别并拒绝旧修订结果', async t => {
  const bytes = readFileSync(appData('data/20261119-5.stcm'));
  const parse = parseMap(bytes);
  const grid = readGrid(bytes, parse);
  const snapshot = { shelves: [], regions: [] };
  const extensions = {
    'test.recognize': (params, context) => {
      const row = context.requireDraft();
      return context.enqueueJob({
        kind: 'recognition', scope: { mapId: row.map_id, versionId: row.id, revision: row.revision },
        computeInput: { parse, grid, snapshot },
      });
    },
  };
  const { service, waitEvent, importDraft } = await arrange(t, extensions);
  const { scope } = await importDraft();
  const recognize = async revision => resultValue(await service.dispatch('test.recognize', { ...scope, expectedRevision: revision }));
  const { jobId: running } = await recognize(0);
  const { jobId: waiting } = await recognize(0);
  await waitEvent(running, event => event.phase === 'recognition');
  assert.equal(resultValue(await service.dispatch('map.getVersion', scope)).revision, 0);
  for (const jobId of [waiting, running]) {
    assert.equal(resultValue(await service.dispatch('job.cancel', { sessionId: scope.sessionId, jobId })).cancelled, true);
    assert.equal((await waitEvent(jobId)).code, 'JOB_CANCELLED');
  }
  const { jobId: becomesStale } = await recognize(0);
  resultValue(await apply(service, scope, 0, 'shelf.create', { cornersGrid: rect(20, 22) }));
  assert.equal((await waitEvent(becomesStale)).code, 'PREVIEW_STALE');
  const { jobId: next } = await recognize(1);
  const recognized = resultValue(await waitEvent(next));
  assert.equal(recognized.candidates.length, 147);
  assert.ok(recognized.rows.every(row => row.status === 'new' || row.status === 'conflict'));
});

test('识别范围及方式无效时在创建作业前拒绝，旧调用仍可识别', async t => {
  const { service, waitEvent, importDraft } = await arrange(t, createToolMethods());
  const { scope } = await importDraft();
  const corners = rect(12, 15, 60, 40);
  const region = resultValue(await apply(service, scope, 0, 'region.create', { boundaryGrid: corners })).changed.regions[0];
  const base = { ...scope, expectedRevision: 1 };
  const invalidInputs = [
    { range: 'all', methodId: 'sparse-pairs' },
    { range: 'box', boxCorners: corners, methodId: 'auto' },
    { range: 'region', regionId: region.id, methodId: 'unknown' },
    { range: 'region', regionId: region.id, methodId: null },
    { range: 'region', regionId: randomUUID(), regionBoundary: corners },
    { range: 'box', boxCorners: [] },
  ];
  for (const input of invalidInputs) {
    const reply = await service.dispatch('tools.prepareRecognition', { ...base, ...input });
    assert.equal(reply.code, 'INVALID_ARGUMENT', JSON.stringify(input));
    assert.match(reply.message, /识别/);
  }
  for (const input of [{ range: 'region', regionId: region.id }, { range: 'box', boxCorners: corners }]) {
    const { jobId } = resultValue(await service.dispatch('tools.prepareRecognition', { ...base, ...input }));
    assert.deepEqual(resultValue(await waitEvent(jobId)).rows, []);
  }
  const { jobId } = resultValue(await service.dispatch('tools.prepareRecognition', {
    ...base, range: 'box', boxCorners: corners.slice().reverse(),
  }));
  const reversed = await waitEvent(jobId);
  assert.equal(reversed.code, 'INVALID_ARGUMENT');
  assert.match(reversed.message, /按原顺序构成严格凸四边形/);
});

test('R002 区域点列预览保留回波证据，整批校验后按区域应用并可撤销', async t => {
  const { service, waitEvent, importDraft, path } = await arrange(t, createToolMethods());
  const { scope } = await importDraft({ path: fileURLToPath(nanchangMap) });
  const pentagon = [...r002Boundary.slice(0, 3), [649, 745], r002Boundary[3]];
  const region = resultValue(await apply(service, scope, 0, 'region.create', { boundaryGrid: pentagon })).changed.regions[0];
  const before = resultValue(await service.dispatch('map.getVersion', scope));
  const read = async () => resultValue(await service.dispatch('map.getVersion', scope));
  const recognize = async (expectedRevision, methodId = 'sparse-pairs') => {
    const { jobId } = resultValue(await service.dispatch('tools.prepareRecognition', {
      ...scope, expectedRevision, range: 'region', regionId: region.id, methodId,
    }));
    return resultValue(await waitEvent(jobId));
  };
  const adopt = (expectedRevision, { previewId }, selectedIds, editedCorners) => service.dispatch('tools.applyRecognition', {
    ...scope, expectedRevision, previewId, selectedIds, editedCorners, mutationId: randomUUID(),
  });
  assert.deepEqual((await recognize(1, 'auto')).rows, []);
  const preview = await recognize(1);
  assert.equal(preview.rows.length, 12);
  const [first, , third] = preview.rows;
  assert.equal(first.status, 'new');
  assert.equal(third.evidence.kind, 'staggered');
  assert.ok(third.evidence.stations.flatMap(station => station.points).every(([x, y]) => x > 650 && y > 1000));
  assert.equal(third.adoptable, false);
  const cancelled = await recognize(1);
  resultValue(await service.dispatch('job.cancel', { sessionId: scope.sessionId, previewId: cancelled.previewId }));
  assert.equal((await adopt(1, cancelled, [first.id])).code, 'PREVIEW_STALE');
  assert.deepEqual(await read(), before);
  const preEdit = await recognize(1);
  const flagged = preview.rows.filter(row => row.adoptable === false);
  assert.deepEqual(flagged.map(row => row.id), ['3', '11']);
  const applied = resultValue(await adopt(1, preview, flagged.map(row => row.id)));
  assert.equal(applied.revision, 2);
  assert.equal(applied.changed.shelves.length, 2);
  assert.ok(applied.changed.shelves.every(shelf => shelf.regionId === region.id));
  assert.deepEqual(applied.changed.shelves.map(shelf => shelf.cornersGrid), flagged.map(row => row.corners));
  assert.equal((await adopt(2, preEdit, [first.id])).code, 'PREVIEW_STALE');
  const undone = resultValue(await service.dispatch('draft.undo', { ...scope, expectedRevision: 2, mutationId: randomUUID() }));
  assert.equal(undone.revision, 3);
  assert.deepEqual((await read()).snapshot, before.snapshot);

  const row = preview.rows[10];
  const [a, b, c, d] = row.corners;
  const along = (from, to, fraction) => from.map((value, index) => value + (to[index] - value) * fraction);
  const segments = [
    [a, along(a, b, 0.45), along(d, c, 0.45), d],
    [along(a, b, 0.55), b, c, along(d, c, 0.55)],
  ];
  for (const [index, cornersGrid] of segments.entries()) {
    resultValue(await apply(service, scope, 3 + index, 'shelf.create', { cornersGrid, regionId: region.id }));
  }
  const disputed = (await recognize(5)).rows[10];
  assert.equal(disputed.status, 'conflict');
  assert.equal(disputed.evidence.kind, 'staggered');
  assert.match(disputed.message, /多个现有书架/);
  assert.equal(disputed.adoptable, false);
  assert.equal((await adopt(5, await recognize(5), [disputed.id])).code, 'INVALID_ARGUMENT');
  const { changed } = resultValue(await apply(service, scope, 5, 'shelf.create', {
    cornersGrid: first.corners, regionId: region.id,
  }));
  resultValue(await apply(service, scope, 6, 'shelf.delete', { shelfId: changed.shelves[0].id }));
  const retryable = await recognize(7);
  const hidden = retryable.rows[0];
  assert.equal(hidden.status, 'conflict');
  assert.match(hidden.message, /已删除/);
  assert.equal(hidden.restoreKind, 'shelf.restore');
  const movable = retryable.rows.find(item => item.status === 'new' && item.adoptable !== false);
  assert.ok(movable);
  const beforeOverride = await read();
  const rejected = await adopt(7, retryable, [movable.id], { [movable.id]: first.corners });
  assert.equal(rejected.code, 'INVALID_ARGUMENT');
  assert.match(rejected.message, /已删除/);
  assert.deepEqual(await read(), beforeOverride);
  const corners = movable.corners.map(([x, y]) => [x + 0.15, y]);
  const override = resultValue(await adopt(7, retryable, [movable.id], { [movable.id]: corners }));
  assert.deepEqual(override.changed.shelves[0].cornersGrid, corners);
  resultValue(await service.dispatch('draft.undo', { ...scope, expectedRevision: 8, mutationId: randomUUID() }));
  assert.deepEqual((await read()).snapshot, beforeOverride.snapshot);

  const db = openProjectDb(path);
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});

test('正式诸暨二楼图经共享检测、排号、节点导出得到原 264 行 CSV 字节', async () => {
  const bytes = readFileSync(appData('二楼20261112.stcmx'));
  const formalCsv = readFileSync(appData('plan/节点CSV导出验收/诸暨二楼-正式点名.csv'));
  const parse = parseMap(bytes);
  const { contentId } = await fingerprintMap(bytes);
  const grid = readGrid(bytes, parse);
  const map = { ...mapMetrics(parse), grid, offsetDelta: parse.deltaBytes };
  const { base, exclusionBounds } = detectBaseShelves(map);
  applyVerifiedShelfBounds(base, contentId, map);
  applyVerifiedShelfNaming(base, contentId, map);
  const shelves = [...base, ...loadAutoSparseShelves(grid, [...exclusionBounds, ...base], map)];
  const planned = planRegionMutation({ regions: [], shelves, map, action: { type: 'auto' } });
  assert.equal(planned.ok, true, planned.error);
  const nodes = describeShelfNodes(planned.regions, shelves, map);
  assert.equal(nodes.ok, true, nodes.error);
  const csv = buildShelfNodeCsv({
    shelves: nodes.shelves.map(shelf => ({
      ...shelf, nodes: shelf.nodes.map(node => ({ ...node, worldXY: gridToWorld(node.gridXY, parse) })),
    })),
    exportDate: '2026-11-29', offsetM: { x: 0, y: 0 },
  });
  assert.equal(csv.rowCount, 264);
  assert.deepEqual(Buffer.from(csv.bytes), formalCsv);
  assert.equal(createHash('sha256').update(csv.bytes).digest('hex'),
    'cd94e95dac8cc56dd6196d71bb0b1f60c4095e845d2a431d8d915d13a2dc2b6e');
});

test('删图事务失败保留后台作业和预览，成功后取消并可重放原回执', async t => {
  let releaseJob;
  const { service, project, path, importDraft, waitEvent } = await arrange(t, {
    'test.holdMapJob': ({ mapId }, context) => context.enqueueJob({
      kind: 'hold', scope: { mapId }, run: () => new Promise(resolve => { releaseJob = resolve; }),
    }),
  });
  const { scope } = await importDraft();
  const session = { sessionId: project.sessionId };
  const deleteMap = { ...session, mapId: scope.mapId, mutationId: randomUUID(), confirm: true };
  const command = { ...scope, expectedRevision: 0, kind: 'shelf.create', cornersGrid: rect(10, 10) };
  const { previewId } = resultValue(await service.dispatch('draft.preview', command));
  const held = async () => {
    const { jobId } = resultValue(await service.dispatch('test.holdMapJob', { ...session, mapId: scope.mapId }));
    await waitEvent(jobId, event => event.event === 'job.progress');
    return jobId;
  };
  const setBlock = active => {
    const db = openProjectDb(path);
    try {
      db.exec(active ? `CREATE TRIGGER reject_map_delete BEFORE DELETE ON maps
        BEGIN SELECT RAISE(ABORT, 'forced map deletion failure'); END;` : 'DROP TRIGGER reject_map_delete');
    } finally { db.close(); }
  };
  assert.equal((await service.dispatch('map.delete', { ...deleteMap, confirm: false })).code, 'INVALID_ARGUMENT');
  const firstJob = await held();
  setBlock(true);
  assert.equal((await service.dispatch('map.delete', deleteMap)).ok, false);
  releaseJob('still running');
  assert.equal(resultValue(await waitEvent(firstJob)), 'still running');
  resultValue(await apply(service, scope, 0, command.kind, { previewId }));

  setBlock(false);
  const nextJob = await held();
  const after = resultValue(await service.dispatch('map.delete', deleteMap));
  releaseJob('late result');
  assert.equal((await waitEvent(nextJob)).code, 'JOB_CANCELLED');
  assert.deepEqual(after, { deletedMapId: scope.mapId, maps: [] });
  assert.deepEqual(resultValue(await service.dispatch('map.delete', deleteMap)), after);
  assert.equal((await service.dispatch('map.getVersion', scope)).code, 'NOT_FOUND');
  assert.deepEqual(resultValue(await service.dispatch('map.list', session)), []);
  const reader = resultValue(await service.dispatch('project.open', { path, readOnly: true }));
  assert.equal((await service.dispatch('map.delete', { ...deleteMap, sessionId: reader.sessionId })).code, 'READ_ONLY');
});

test('彻底删架清理多级已合并次架，可撤销重做并在重开后保留结果', async t => {
  const { service, path, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const batch = await previewAndApply(service, scope, 0, 'shelf.createBatch', {
    shelves: [10, 31, 52, 80].map(x => ({ cornersGrid: rect(x, 20) })),
  });
  const [first, second, main, separate] = batch.changed.shelves;
  await previewAndApply(service, scope, 1, 'shelf.merge', { shelfIds: [first.id, second.id], mainShelfId: first.id });
  await previewAndApply(service, scope, 2, 'shelf.merge', { shelfIds: [main.id, first.id], mainShelfId: main.id });
  resultValue(await apply(service, scope, 3, 'shelf.delete', { shelfIds: [main.id, separate.id] }));
  const read = () => service.dispatch('map.getVersion', scope).then(resultValue);
  const before = (await read()).snapshot;
  assert.equal((await apply(service, scope, 4, 'shelf.purge', { shelfId: first.id })).code, 'INVALID_ARGUMENT');
  const purged = resultValue(await apply(service, scope, 4, 'shelf.purge', { shelfId: main.id }));
  assert.deepEqual(new Set(purged.changed.removedShelfIds), new Set([first.id, second.id, main.id]));
  assert.doesNotThrow(() => validateSnapshot(before));
  assert.deepEqual((await read()).snapshot.shelves.map(shelf => shelf.id), [separate.id]);
  const move = (action, expectedRevision) => service.dispatch('draft.' + action, {
    ...scope, expectedRevision, mutationId: randomUUID(),
  }).then(resultValue);
  await move('undo', 5);
  assert.deepEqual((await read()).snapshot, before);
  await move('redo', 6);
  const cleared = resultValue(await apply(service, scope, 7, 'shelf.clearDeleted'));
  assert.deepEqual(cleared.changed.removedShelfIds, [separate.id]);
  assert.equal((await apply(service, scope, 8, 'shelf.clearDeleted')).code, 'INVALID_ARGUMENT');
  resultValue(await service.dispatch('project.close', { sessionId: scope.sessionId }));
  const reopened = resultValue(await service.dispatch('project.open', { path }));
  const restored = resultValue(await service.dispatch('map.getVersion', { ...scope, sessionId: reopened.sessionId }));
  assert.deepEqual(restored.snapshot.shelves, []);
});

test('辅助四种图形校验坐标和编号，单删与清空可撤销重做并持久化', async t => {
  const { service, path, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const inputs = [
    { kind: 'point', pointGrid: [4.25, 6.5] },
    { kind: 'line', startGrid: [0, 1], endGrid: [3, 9] },
    { kind: 'rect', cornersGrid: rect(15, 20) },
    { kind: 'circle', centerGrid: [90, 40], radiusM: 0.75 },
  ];
  for (const invalid of [{ kind: 'point', pointGrid: [-1, 0] },
    { kind: 'line', startGrid: [4, 9], endGrid: [4, 9] }, { ...inputs[3], radiusM: 0 }]) {
    assert.equal((await apply(service, scope, 0, 'auxiliary.create', { auxiliary: invalid })).code, 'INVALID_ARGUMENT');
  }
  const items = [];
  for (const [revision, auxiliary] of inputs.entries()) {
    const [item] = resultValue(await apply(service, scope, revision, 'auxiliary.create', { auxiliary })).changed.auxiliaries;
    assert.deepEqual(item, { ...auxiliary, id: item.id, displayCode: `A00${revision + 1}` });
    items.push(item);
  }
  const { id: auxiliaryId } = items[1];
  const removed = resultValue(await apply(service, scope, 4, 'auxiliary.delete', { auxiliaryId }));
  assert.deepEqual(removed.changed.removedAuxiliaryIds, [auxiliaryId]);
  const kept = items.filter(item => item.id !== auxiliaryId);
  const move = (action, expectedRevision, sessionId = scope.sessionId) => service.dispatch('draft.' + action, {
    ...scope, expectedRevision, sessionId, mutationId: randomUUID(),
  }).then(resultValue);
  assert.deepEqual((await move('undo', 5)).changed.auxiliaries, [items[1]]);
  assert.deepEqual((await move('redo', 6)).changed.removedAuxiliaryIds, [auxiliaryId]);
  assert.deepEqual(resultValue(await apply(service, scope, 7, 'auxiliary.clear')).changed.removedAuxiliaryIds,
    kept.map(item => item.id));
  resultValue(await service.dispatch('project.close', { sessionId: scope.sessionId }));
  const { sessionId } = resultValue(await service.dispatch('project.open', { path }));
  await move('undo', 8, sessionId);
  const current = resultValue(await service.dispatch('map.getVersion', { ...scope, sessionId }));
  assert.deepEqual(current.snapshot.auxiliaries, kept);
  const db = openProjectDb(path, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

async function continuationFixture(t) {
  const env = await arrange(t);
  const { scope } = await env.importDraft();
  const batch = await previewAndApply(env.service, scope, 0, 'shelf.createBatch', {
    shelves: [10, 40, 70].map(x => ({ cornersGrid: rect(x, 10) })),
  });
  const regions = [];
  for (const [index, shelf] of batch.changed.shelves.entries()) {
    const res = resultValue(await apply(env.service, scope, index + 1, 'region.create', {
      shelfIds: [shelf.id], rule: { startRack: index === 0 ? 10 : 1 },
    }));
    regions.push(res.changed.regions[0]);
  }
  return { ...env, scope, regions, shelves: batch.changed.shelves };
}

test('显式接续需指定有效源，链式排号随源删除回退并支持预览、撤销和重做', async t => {
  const { scope, service, regions: [source, middle, end], shelves } = await continuationFixture(t);
  const rule = id => ({ numberingMode: 'continue', continueFromRegionId: id });
  const update = (regionId, sourceId, revision) => apply(service, scope, revision, 'region.update', {
    regionId, rule: rule(sourceId),
  });
  assert.equal((await update(middle.id, null, 4)).code, 'INVALID_ARGUMENT');
  assert.equal((await update(middle.id, middle.id, 4)).code, 'INVALID_ARGUMENT');
  resultValue(await update(middle.id, source.id, 4));
  assert.equal((await update(end.id, source.id, 5)).code, 'INVALID_ARGUMENT');
  resultValue(await update(end.id, middle.id, 5));
  assert.equal((await update(source.id, end.id, 6)).code, 'INVALID_ARGUMENT');
  const { snapshot, parse } = resultValue(await service.dispatch('map.getVersion', scope));
  const nodes = describeSnapshotNodes(snapshot, mapMetrics(parse));
  assert.deepEqual(nodes.shelves.map(shelf => shelf.group), ['1区', '1区', '1区']);
  assert.match(nodes.shelves.find(item => item.shelfId === shelves[2].id).nodes[0].displayName, /^1区12架/);
  const detached = await exerciseRegionPreview(service, scope, { kind: 'region.remove', regionId: source.id });
  assert.deepEqual(detached.current.snapshot.regions.find(region => region.id === middle.id).rule, {
    ...middle.rule, numberingMode: 'independent', continueFromRegionId: null, startRack: 11,
  });
  assert.equal(detached.current.snapshot.regions.find(region => region.id === end.id).rule.continueFromRegionId, middle.id);
});

test('历史无源接续可单独编辑边界，选择源或重排时混合依赖成环被拦截', async t => {
  const { path, scope, service, regions: [first, legacy, last] } = await continuationFixture(t);
  const db = openProjectDb(path);
  try {
    const row = db.prepare('SELECT snapshot_json FROM map_versions WHERE id = ?').get(scope.versionId);
    const snapshot = JSON.parse(row.snapshot_json);
    const rule = snapshot.regions[1].rule;
    delete rule.continueFromRegionId;
    rule.numberingMode = 'continue';
    db.prepare('UPDATE map_versions SET snapshot_json = ? WHERE id = ?').run(JSON.stringify(snapshot), scope.versionId);
  } finally { db.close(); }
  resultValue(await apply(service, scope, 4, 'region.update', {
    regionId: legacy.id, boundaryGrid: rect(35, 5, 25, 20),
  }));
  const legacyNow = resultValue(await service.dispatch('map.getVersion', scope)).snapshot.regions[1];
  assert.equal(Object.hasOwn(legacyNow.rule, 'continueFromRegionId'), false);
  const withSource = (regionId, sourceId) => ({ regionId, rule: { numberingMode: 'continue', continueFromRegionId: sourceId } });
  assert.equal((await apply(service, scope, 5, 'region.update', withSource(first.id, legacy.id))).code, 'INVALID_ARGUMENT');
  resultValue(await apply(service, scope, 5, 'region.update', withSource(last.id, legacy.id)));
  assert.equal((await apply(service, scope, 6, 'region.reorder', { regionIds: [first.id, last.id, legacy.id] })).code,
    'INVALID_ARGUMENT');
});

test('分节操作保留同架号，补齐后显式恢复可还原两段，撤销重做保持角点与编号', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const first = resultValue(await apply(service, scope, 0, 'shelf.create', {
    cornersGrid: rect(25, 55, 85, 8),
  })).changed.shelves[0];
  const second = resultValue(await apply(service, scope, 1, 'shelf.create', {
    cornersGrid: rect(25, 32, 85, 8),
  })).changed.shelves[0];
  resultValue(await apply(service, scope, 2, 'region.create', { shelfIds: [first.id, second.id] }));
  const read = async () => resultValue(await service.dispatch('map.getVersion', scope));
  const move = async kind => resultValue(await service.dispatch(kind, {
    ...scope, expectedRevision: (await read()).revision, mutationId: randomUUID(),
  }));
  const original = await read();
  resultValue(await apply(service, scope, 3, 'shelf.removeSection', { shelfId: first.id, targetColumn: 2 }));
  const divided = await read();
  const split = divided.snapshot.shelves.filter(shelf => shelf.rackNumber === 1);
  assert.deepEqual(split.map(shelf => [shelf.faceConfig.startColumn, shelf.faceConfig.a]), [[1, 1], [3, 3]]);
  assert.deepEqual(split.map(shelf => shelf.cornersGrid), [rect(25, 55, 17, 8), rect(59, 55, 51, 8)]);
  const names = describeSnapshotNodes(divided.snapshot, mapMetrics(divided.parse)).shelves;
  assert.ok(names.find(shelf => shelf.shelfId === second.id).nodes.every(node => node.displayName.startsWith('1区2架')));
  await move('draft.undo');
  assert.deepEqual((await read()).snapshot, original.snapshot);
  await move('draft.redo');
  assert.deepEqual((await read()).snapshot, divided.snapshot);
  resultValue(await apply(service, scope, 6, 'shelf.padSection', { shelfId: first.id, side: 'after' }));
  const joined = await read();
  const main = joined.snapshot.shelves.find(shelf => shelf.id === first.id);
  for (const [index, point] of main.cornersGrid.entries()) {
    assert.ok(point.every((value, axis) => Math.abs(value - first.cornersGrid[index][axis]) < 1e-8));
  }
  assert.equal(main.faceConfig.a, 5);
  assert.equal(joined.snapshot.shelves.find(shelf => shelf.id === split[1].id).lifecycle, 'merged');
  await previewAndApply(service, scope, 7, 'shelf.unmerge', { shelfId: split[1].id });
  const recovered = (await read()).snapshot.shelves.filter(shelf => shelf.rackNumber === 1);
  assert.deepEqual(recovered.map(shelf => [shelf.cornersGrid, shelf.faceConfig, shelf.lifecycle]),
    split.map(shelf => [shelf.cornersGrid, shelf.faceConfig, 'active']));
});

test('锁定架号让同区自动架避让，跨共享前缀重复时预览与保存一致拦截', async t => {
  const { service, importDraft } = await arrange(t);
  const { scope } = await importDraft();
  const read = async () => resultValue(await service.dispatch('map.getVersion', scope));
  const shelves = [];
  for (const [index, y] of [65, 48, 25].entries()) {
    const { changed } = resultValue(await apply(service, scope, index, 'shelf.create', { cornersGrid: rect(20, y, 85, 8) }));
    shelves.push(changed.shelves[0]);
  }
  const [sourceShelf, nextShelf, continuationShelf] = shelves;
  const source = resultValue(await apply(service, scope, 3, 'region.create', {
    name: '源区', shelfIds: [sourceShelf.id, nextShelf.id],
  })).changed.regions[0];
  resultValue(await apply(service, scope, 4, 'region.create', {
    name: '接续区', shelfIds: [continuationShelf.id],
    rule: { numberingMode: 'continue', continueFromRegionId: source.id },
  }));
  resultValue(await apply(service, scope, 5, 'shelf.updateBusiness', { shelfId: sourceShelf.id, rackNumber: 2 }));
  const current = await read();
  const described = describeSnapshotNodes(current.snapshot, mapMetrics(current.parse)).shelves;
  assert.deepEqual(shelves.map(shelf => described.find(item => item.shelfId === shelf.id).nodes[0].displayName),
    ['1区2架A面1列S', '1区1架A面1列S', '1区3架A面1列S']);
  const invalid = { kind: 'shelf.updateBusiness', shelfId: continuationShelf.id, rackNumber: 2 };
  const preview = await service.dispatch('draft.preview', { ...scope, ...invalid, expectedRevision: 6 });
  const rejected = await apply(service, scope, 6, invalid.kind, invalid);
  assert.equal(preview.code, 'INVALID_ARGUMENT');
  assert.equal(rejected.code, preview.code);
  assert.equal(rejected.message, preview.message);
  assert.match(rejected.message, /1区2架A面1列S.*源区.*M001.*接续区.*M003/);
  assert.deepEqual(await read(), current);
  const saved = resultValue(await apply(service, scope, 6, invalid.kind, { ...invalid, startColumn: 7, columns: 4 }));
  assert.equal(saved.changed.shelves[0].faceConfig.startColumn, 7);
  const batched = resultValue(await apply(service, scope, 7, 'shelf.batchSet', {
    shelfIds: [sourceShelf.id, continuationShelf.id], columns: 3,
  }));
  assert.deepEqual(batched.changed.shelves.map(shelf => [shelf.faceConfig.startColumn, shelf.faceConfig.a]), [[1, 3], [7, 3]]);
});
