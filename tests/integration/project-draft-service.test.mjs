import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createProjectService } from '../../src/worker/project/index.js';
import { openProjectDb } from '../../src/worker/db/index.js';
import {
  describeShelfNodes, detectBaseShelves, loadAutoSparseShelves, planRegionMutation,
} from '../../src/shared/annotations/index.js';
import { applyVerifiedShelfBounds, applyVerifiedShelfNaming } from '../../src/legacy/verifiedPresets.js';
import { buildShelfNodeCsv } from '../../src/shared/exports/index.js';
import { fingerprintMap, gridToWorld, mapMetrics, parseMap, readGrid } from '../../src/shared/map/index.js';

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
  async function importDraft() {
    const preview = resultValue(await prepare());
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
