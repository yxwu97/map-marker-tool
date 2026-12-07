import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import {
  AppError, ERROR_CODES, errorResult, okResult, validateDraftBase, validateMutation, validateScope, validateSnapshot,
} from '../../shared/contracts/index.js';
import { MAX_MAP_BYTES, readGrid } from '../../shared/map/index.js';
import { DEFAULT_EXPORT_OFFSET_M } from '../../shared/exports/index.js';
import { createComputeQueue } from '../compute/index.js';
import { backupProject, createProjectDb, deleteMapCascade, mapDatabaseError, openProjectDb, readProject, withTransaction } from '../db/index.js';
import { draftCommandKinds, evaluateDraftCommand, initialSnapshot, requiredPreviewCommands } from './draft-commands.js';
import { describeChanges, diffDraft, moveDraftCursor, readDraftState, writeDraftStep } from './draft-history.js';

const previewLifetime = 20 * 60_000;
const previewLimit = 12;
const previewImportLimit = 2;
const versionFields = `id, map_id, version_no, parent_version_id, asset_id, legacy_source_id, source_filename,
  status, revision, operation_cursor, note, created_at, updated_at, published_at`;
const transportKeys = ['sessionId', 'requestId', 'mutationId'];
const ignoredInCommand = ['sessionId', 'mapId', 'versionId', 'expectedRevision', 'requestId', 'mutationId', 'previewId'];
export const replacementNote = 'map.replace';

function invalid(message) {
  return new AppError(ERROR_CODES.INVALID_ARGUMENT, message);
}

function stale() {
  return new AppError(ERROR_CODES.PREVIEW_STALE, '预览已过期，请重新生成。', { retryable: true });
}

function serialValue(value) {
  if (Array.isArray(value)) return value.map(serialValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, serialValue(value[key])]));
  }
  return value;
}

function withoutFields(value, omitted) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !omitted.includes(key)));
}

function requestHash(method, params) {
  // A preview ID is part of the operation's identity, even if a retry outlives its cache entry.
  const request = withoutFields(params, transportKeys);
  return createHash('sha256').update(JSON.stringify(serialValue([method, request]))).digest('hex');
}

function commandParams(params) {
  return withoutFields(params, ignoredInCommand);
}

function projectView(db) {
  const { id, name, created_at: createdAt } = readProject(db);
  return { id, name, createdAt };
}

function versionSummary(row) {
  return {
    versionId: row.id, mapId: row.map_id, versionNo: row.version_no,
    versionLabel: 'V' + String(row.version_no).padStart(3, '0'),
    parentVersionId: row.parent_version_id, assetId: row.asset_id, legacySourceId: row.legacy_source_id,
    status: row.status, revision: row.revision, operationCursor: row.operation_cursor,
    sourceFilename: row.source_filename, note: row.note, createdAt: row.created_at,
    updatedAt: row.updated_at, publishedAt: row.published_at,
    canRestoreBeforeReplace: row.status === 'draft' && row.note === replacementNote && Boolean(row.parent_version_id),
  };
}

function insertWorkingDraft(db, {
  mapId, assetId, sourceFilename, snapshotJson, parseJson, calibrationJson,
  parentVersionId = null, legacySourceId = null, note = '',
}) {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO map_versions (id, map_id, version_no, parent_version_id, asset_id, legacy_source_id,
    source_filename, status, snapshot_json, parse_json, calibration_json, note, created_at, updated_at)
    SELECT ?, id, next_version_no, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ? FROM maps WHERE id = ?`)
    .run(id, parentVersionId, assetId, legacySourceId, sourceFilename, snapshotJson, parseJson,
      calibrationJson, note, now, now, mapId);
  db.prepare('UPDATE maps SET next_version_no = next_version_no + 1 WHERE id = ?').run(mapId);
  return versionSummary(db.prepare(`SELECT ${versionFields} FROM map_versions WHERE id = ?`).get(id));
}

function cloneWorkingDraft(db, row, { parentVersionId = row.id, note = '' } = {}) {
  return insertWorkingDraft(db, {
    mapId: row.map_id, assetId: row.asset_id, sourceFilename: row.source_filename, legacySourceId: row.legacy_source_id,
    snapshotJson: row.snapshot_json, parseJson: row.parse_json, calibrationJson: row.calibration_json,
    parentVersionId, note,
  });
}

function ensureWorkingDrafts(db) {
  const missing = db.prepare(`
    SELECT published.id FROM maps JOIN map_versions AS published ON published.id = maps.current_published_id
    WHERE published.status = 'published' AND NOT EXISTS (
      SELECT 1 FROM map_versions AS current WHERE current.map_id = maps.id AND current.status = 'draft'
    )
  `);
  if (!missing.get()) return;
  withTransaction(db, () => {
    const source = db.prepare('SELECT * FROM map_versions WHERE id = ?');
    for (const { id } of missing.all()) cloneWorkingDraft(db, source.get(id));
  });
}

function mapSummary(row) {
  return {
    mapId: row.id, name: row.name, floorLabel: row.floor_label,
    currentPublishedId: row.current_published_id, draftVersionId: row.draft_version_id,
    nextVersionNo: row.next_version_no, createdAt: row.created_at,
  };
}

export function defaultCalibration() {
  return {
    schemaVersion: 1, offsetM: { ...DEFAULT_EXPORT_OFFSET_M }, source: 'default',
    reviewState: 'pending', controlPoints: [], review: null,
  };
}

export function createProjectService({ emit = () => {}, extensions = {} } = {}) {
  const sessions = new Map();
  const jobs = new Map();
  const compute = createComputeQueue();

  function sessionOf(sessionId) {
    const session = sessions.get(sessionId);
    if (!session || session.closing) throw new AppError(ERROR_CODES.SESSION_EXPIRED, '项目会话已关闭，请重新打开。');
    return session;
  }

  function sendEvent(type, fields) {
    emit({ event: type, ...fields });
  }

  function enqueueJob(session, requestId, { kind, scope = {}, computeInput, run, accept }) {
    const jobId = randomUUID();
    const envelope = { ...scope, sessionId: session.id, requestId, jobId };
    const job = { id: jobId, session, envelope, cancelled: false, controller: new AbortController() };
    jobs.set(jobId, job);
    const progress = (phase, fraction) => {
      if (!job.cancelled) sendEvent('job.progress', { ...envelope, phase, progress: fraction });
    };
    const calculate = (task, input) => {
      if (job.cancelled) throw new AppError(ERROR_CODES.JOB_CANCELLED, '作业已取消。');
      return compute.run(jobId, task, input, progress);
    };
    setImmediate(async () => {
      if (job.cancelled) return;
      try {
        progress('queued', 0);
        const data = run ? await run({ compute: calculate, progress, signal: job.controller.signal }) : await calculate(kind, computeInput);
        if (job.cancelled || session.closing) return;
        if (scope.versionId && scope.revision !== undefined) {
          const current = session.db.prepare('SELECT status, revision FROM map_versions WHERE id = ? AND map_id = ?')
            .get(scope.versionId, scope.mapId);
          if (!current || current.revision !== scope.revision || (scope.status && current.status !== scope.status)) throw stale();
        }
        const value = accept ? await accept(data, jobId) : data;
        if (job.cancelled || session.closing) return;
        sendEvent('job.result', { ...envelope, ok: true, value });
      } catch (error) {
        if (!job.cancelled && !session.closing) sendEvent('job.result', { ...envelope, ...errorResult(requestId, mapDatabaseError(error)) });
      } finally {
        jobs.delete(jobId);
      }
    });
    return { jobId };
  }

  function cancelJob(session, { jobId, previewId }) {
    const job = jobs.get(jobId);
    if (job?.session === session) {
      job.cancelled = true;
      job.controller.abort();
      compute.cancel(job.id);
      jobs.delete(jobId);
      sendEvent('job.result', { ...job.envelope,
        ...errorResult(job.envelope.requestId, new AppError(ERROR_CODES.JOB_CANCELLED, '作业已取消。')) });
      return { cancelled: true, jobId };
    }
    for (const [id, preview] of session.previews) {
      if ((previewId && previewId === id) || (jobId && preview.scope.jobId === jobId)) {
        session.previews.delete(id);
        return { cancelled: true, jobId };
      }
    }
    return { cancelled: false, jobId };
  }

  function newSession(db, readOnly) {
    try {
      const project = projectView(db);
      if (!readOnly) ensureWorkingDrafts(db);
      const maps = listMaps(db);
      const session = { id: randomUUID(), db, readOnly, queue: Promise.resolve(), previews: new Map(), closing: false };
      sessions.set(session.id, session);
      return { sessionId: session.id, readOnly, project, maps };
    } catch (error) {
      db.close();
      throw error;
    }
  }

  async function closeSession(session) {
    session.closing = true;
    for (const job of jobs.values()) if (job.session === session) cancelJob(session, { jobId: job.id });
    session.previews.clear();
    await session.queue;
    sessions.delete(session.id);
    session.db.close();
    return { closed: true };
  }

  function listMaps(db) {
    return db.prepare(`
      SELECT maps.*, drafts.id AS draft_version_id FROM maps
      LEFT JOIN map_versions AS drafts ON maps.id = drafts.map_id AND drafts.status = 'draft'
      ORDER BY maps.created_at, maps.id
    `).all().map(mapSummary);
  }

  function contextFor(session, method, params, requestId) {
    const db = session.db;
    const context = { session, db, method, params, requestId };

    function requireMap(mapId) {
      const map = typeof mapId === 'string' && db.prepare('SELECT * FROM maps WHERE id = ?').get(mapId);
      if (!map) throw new AppError(ERROR_CODES.NOT_FOUND, '未找到指定地图。');
      return map;
    }

    function requireVersion(scope = params) {
      validateScope(scope);
      if (scope.sessionId !== session.id) throw new AppError(ERROR_CODES.SESSION_EXPIRED, '项目会话不匹配。');
      const row = db.prepare('SELECT * FROM map_versions WHERE id = ? AND map_id = ?')
        .get(scope.versionId, scope.mapId);
      if (!row) throw new AppError(ERROR_CODES.NOT_FOUND, '未找到指定地图版本。');
      return row;
    }

    function requireDraft(base = params, { checkWritable = true } = {}) {
      validateDraftBase(base);
      const row = requireVersion(base);
      if ((checkWritable && session.readOnly) || row.status !== 'draft') {
        throw new AppError(ERROR_CODES.READ_ONLY, '当前版本只读。');
      }
      if (row.revision !== base.expectedRevision) {
        throw new AppError(ERROR_CODES.REVISION_CONFLICT, '草稿已更新，请重新预览。', {
          retryable: true, actualRevision: row.revision,
        });
      }
      return row;
    }

    function assetBytes(row) {
      return db.prepare('SELECT content FROM map_assets WHERE id = ?').get(row.asset_id).content;
    }

    function versionView(row, { includeGrid = false } = {}) {
      const state = readDraftState(row);
      const assetRow = db.prepare('SELECT id, sha256, byte_length, format FROM map_assets WHERE id = ?').get(row.asset_id);
      const asset = {
        id: assetRow.id, sha256: assetRow.sha256, byteLength: assetRow.byte_length,
        format: assetRow.format, fileName: row.source_filename,
      };
      const operations = db.prepare(`
        SELECT sequence, kind, created_at FROM draft_operations WHERE version_id = ? ORDER BY sequence
      `).all(row.id).map(entry => ({ sequence: entry.sequence, kind: entry.kind, createdAt: entry.created_at }));
      return {
        ...versionSummary(row), ...state, asset, operations, operationCount: operations.length,
        publishManifest: row.publish_manifest_json ? JSON.parse(row.publish_manifest_json) : null,
        ...(includeGrid ? { grid: readGrid(assetBytes(row), state.parse) } : {}),
      };
    }

    function serialize(fn) {
      const result = session.queue.then(fn);
      session.queue = result.catch(() => {});
      return result;
    }

    function mutate(fn) {
      validateMutation(params);
      const digest = requestHash(method, params);
      return serialize(() => {
        const select = db.prepare('SELECT kind, request_hash, result_json FROM mutation_receipts WHERE mutation_id = ?');
        const replay = receipt => {
          if (receipt.kind !== method || receipt.request_hash !== digest) {
            throw new AppError(ERROR_CODES.MUTATION_ID_REUSED, '此操作标识已用于另一项修改。');
          }
          return JSON.parse(receipt.result_json);
        };
        const earlier = select.get(params.mutationId);
        if (earlier) return replay(earlier);
        if (session.readOnly) throw new AppError(ERROR_CODES.READ_ONLY, '当前项目以只读模式打开。');
        return withTransaction(db, () => {
          const insertedMeanwhile = select.get(params.mutationId);
          if (insertedMeanwhile) return replay(insertedMeanwhile);
          const result = fn();
          if (result?.then) throw new TypeError('写入函数须同步完成。');
          db.prepare(`INSERT INTO mutation_receipts (mutation_id, kind, request_hash, result_json, committed_at)
            VALUES (?, ?, ?, ?, ?)`).run(params.mutationId, method, digest, JSON.stringify(result), new Date().toISOString());
          return result;
        });
      });
    }

    function savePreview(type, data, scope = {}) {
      if (session.closing) throw stale();
      const id = randomUUID();
      for (const [key, entry] of session.previews) {
        if (entry.expiresAt <= Date.now()) session.previews.delete(key);
      }
      const similar = [...session.previews].filter(([, entry]) => entry.type === type);
      const limit = type === 'import' ? previewImportLimit : previewLimit;
      if (similar.length >= limit) session.previews.delete(similar[0][0]);
      if (session.previews.size >= previewLimit) session.previews.delete(session.previews.keys().next().value);
      session.previews.set(id, { type, data, scope, expiresAt: Date.now() + previewLifetime });
      return id;
    }

    function getPreview(id, type) {
      const item = session.previews.get(id);
      if (!item || (type !== undefined && item.type !== type)) throw stale();
      if (item.expiresAt <= Date.now()) {
        session.previews.delete(id);
        throw stale();
      }
      const { mapId, versionId, revision, status } = item.scope;
      if (versionId && revision !== undefined) {
        const current = db.prepare('SELECT status, revision FROM map_versions WHERE id = ? AND map_id = ?')
          .get(versionId, mapId);
        if (!current || current.revision !== revision || (status && status !== current.status)) throw stale();
      }
      return item.data;
    }

    function insertDraft({
      mapId, assetId, sourceFilename, parse, snapshot, calibration, parentVersionId, legacySourceId, note,
    }) {
      requireMap(mapId);
      const existing = db.prepare("SELECT id FROM map_versions WHERE map_id = ? AND status = 'draft'").get(mapId);
      if (existing) throw new AppError(ERROR_CODES.DRAFT_EXISTS, '此地图已有一份草稿。', {
        issues: [{ severity: 'error', code: ERROR_CODES.DRAFT_EXISTS, objectId: existing.id, message: '请先处理现有草稿。' }],
      });
      if (parentVersionId && !db.prepare("SELECT 1 FROM map_versions WHERE map_id = ? AND id = ? AND status <> 'draft'")
        .get(mapId, parentVersionId)) throw invalid('找不到当前地图的来源记录。');
      validateSnapshot(snapshot);
      return insertWorkingDraft(db, {
        mapId, assetId, sourceFilename, parentVersionId, legacySourceId, note, snapshotJson: JSON.stringify(snapshot),
        parseJson: JSON.stringify(parse), calibrationJson: JSON.stringify(calibration),
      });
    }

    function archiveDraft(row) {
      db.prepare('DELETE FROM draft_operations WHERE version_id = ?').run(row.id);
      db.prepare(`UPDATE map_versions SET status = 'discarded', revision = revision + 1,
        operation_cursor = 0, updated_at = ? WHERE id = ? AND status = 'draft'`).run(new Date().toISOString(), row.id);
    }

    return Object.assign(context, {
      requireMap, requireVersion, requireDraft, versionView, assetBytes, serialize, mutate, savePreview, getPreview,
      insertDraft, archiveDraft, readDraftState,
      cloneDraft: (row, options) => cloneWorkingDraft(db, row, options),
      mapRecords: () => listMaps(db),
      enqueueJob: spec => enqueueJob(session, requestId, spec),
      deletePreview: id => session.previews.delete(id),
      applyEdit: (row, state, kind, issues) => writeDraftStep(db, row, state, kind, issues),
    });
  }

  async function prepareImport(params, context) {
    if (context.session.readOnly) throw new AppError(ERROR_CODES.READ_ONLY, '当前项目以只读模式打开。');
    if (typeof params.path !== 'string' || !params.path) throw invalid('请选择底图文件。');
    const filename = basename(params.path);
    const mapId = params.mapId ?? null;
    if (mapId) context.requireMap(mapId);
    const name = (typeof params.name === 'string' && params.name.trim()) || basename(filename, extname(filename));
    const floorLabel = typeof params.floorLabel === 'string' ? params.floorLabel.trim() : '';
    if (!name || name.length > 512 || floorLabel.length > 512) throw invalid('地图名称或楼层无效。');

    return context.enqueueJob({
      kind: 'import',
      scope: { mapId },
      run: async ({ compute: calculate, progress, signal }) => {
        progress('read', 0.05);
        const info = await stat(params.path);
        if (!info.isFile() || info.size > MAX_MAP_BYTES) throw invalid('请选择 256 MiB 以内的底图文件。');
        const bytes = await readFile(params.path, { signal });
        const result = await calculate('import', { bytes, deltaBytes: params.deltaBytes ?? 0 });
        return { ...result, bytes };
      },
      accept: (result, jobId) => {
        const { parse, asset, shelves, regions } = result;
        const format = extname(filename).toLowerCase() === '.stcmx' ? 'STCMX' : 'STCM';
        const preview = { ...result, mapId, name, floorLabel, filename, format };
        const previewId = context.savePreview('import', preview, { jobId, mapId });
        return {
          previewId, mapId, name, floorLabel, sourceFilename: filename, parse,
          asset: { ...asset, format, fileName: filename }, shelfCount: shelves.length, regionCount: regions.length,
        };
      },
    });
  }

  async function commitImport(params, context) {
    const result = await context.mutate(() => {
      const input = context.getPreview(params.previewId, 'import');
      const { db } = context;
      let mapId = input.mapId;
      if (!mapId) {
        mapId = randomUUID();
        db.prepare(`INSERT INTO maps (id, project_id, name, floor_label, created_at) VALUES (?, ?, ?, ?, ?)`)
          .run(mapId, readProject(db).id, input.name, input.floorLabel, new Date().toISOString());
      } else if (context.requireMap(mapId).current_published_id !== null) {
        throw invalid('已有底图的地图请使用更换底图。');
      }
      const assetFound = db.prepare('SELECT id FROM map_assets WHERE sha256 = ?').get(input.asset.sha256);
      const assetId = assetFound?.id ?? randomUUID();
      if (!assetFound) db.prepare('INSERT INTO map_assets (id, sha256, byte_length, format, content) VALUES (?, ?, ?, ?, ?)')
        .run(assetId, input.asset.sha256, input.asset.byteLength, input.format, input.bytes);
      const version = context.insertDraft({
        mapId, assetId, sourceFilename: input.filename, parse: input.parse,
        snapshot: initialSnapshot(input.shelves, input.regions), calibration: defaultCalibration(),
      });
      return { mapId, version, maps: context.mapRecords() };
    });
    context.deletePreview(params.previewId);
    return result;
  }

  function previewDraft(params, context) {
    const row = context.requireDraft();
    const before = readDraftState(row);
    const proposed = evaluateDraftCommand(before, commandParams(params));
    const binding = {
      mapId: row.map_id, versionId: row.id, revision: row.revision, status: row.status,
    };
    const preview = { proposed, commandKey: JSON.stringify(serialValue(commandParams(params))), ...binding };
    const previewId = context.savePreview('draft', preview, binding);
    return {
      previewId, versionId: row.id, revision: row.revision, changed: describeChanges(diffDraft(before, proposed.state)),
      issues: proposed.issues, ...(proposed.layout ? { layout: proposed.layout } : {}),
      ...(proposed.numberingChanges ? { numberingChanges: proposed.numberingChanges } : {}),
    };
  }

  async function applyDraft(params, context) {
    const result = await context.mutate(() => {
      const row = context.requireDraft();
      const command = commandParams(params);
      let proposed;
      if (params.previewId) {
        const preview = context.getPreview(params.previewId, 'draft');
        const commandKey = JSON.stringify(serialValue(command));
        if (preview.versionId !== row.id || preview.revision !== row.revision ||
            (preview.commandKey !== commandKey && Object.keys(command).length !== 1)) throw stale();
        if (JSON.parse(preview.commandKey).kind !== command.kind) throw stale();
        proposed = preview.proposed;
      } else {
        if (requiredPreviewCommands.has(command.kind)) throw stale();
        proposed = evaluateDraftCommand(readDraftState(row), command);
      }
      return context.applyEdit(row, proposed.state, command.kind, proposed.issues);
    });
    context.deletePreview(params.previewId);
    return result;
  }

  async function deleteMap(params, context) {
    const { confirm, mapId } = params;
    if (confirm !== true || typeof mapId !== 'string' || !mapId.trim()) throw invalid('删除地图前须明确确认。');
    if (context.session.readOnly) throw new AppError(ERROR_CODES.READ_ONLY, '当前项目以只读模式打开。');
    const result = await context.mutate(() => {
      deleteMapCascade(context.db, mapId);
      return { deletedMapId: mapId, maps: context.mapRecords() };
    });
    const { session } = context;
    for (const job of jobs.values()) {
      if (job.session === session && job.envelope.mapId === mapId) cancelJob(session, { jobId: job.id });
    }
    for (const [id, preview] of session.previews) {
      if (preview.scope.mapId === mapId) session.previews.delete(id);
    }
    return result;
  }

  const base = {
    'project.saveAs': (params, context) => context.serialize(() => backupProject(context.db, params.path, {
      replace: params.replace, observed: params.observed, projectName: params.name,
    })),
    'map.list': (_params, context) => context.mapRecords(),
    'map.delete': deleteMap,
    'map.listVersions': (params, context) => {
      const map = context.requireMap(params.mapId);
      const records = context.db.prepare(`SELECT ${versionFields} FROM map_versions
        WHERE map_id = ? AND status <> 'discarded' ORDER BY version_no DESC`).all(map.id);
      return { mapId: map.id, currentPublishedId: map.current_published_id, versions: records.map(versionSummary) };
    },
    'map.getVersion': (params, context) => context.versionView(context.requireVersion(), { includeGrid: params.includeGrid === true }),
    'map.prepareImport': prepareImport,
    'map.commitImport': commitImport,
    'draft.preview': previewDraft,
    'draft.apply': applyDraft,
    'draft.undo': (_params, context) => context.mutate(() => moveDraftCursor(context.db, context.requireDraft(), 'undo')),
    'draft.redo': (_params, context) => context.mutate(() => moveDraftCursor(context.db, context.requireDraft(), 'redo')),
    'draft.discard': (params, context) => context.mutate(() => {
      const row = context.requireDraft();
      if (params.confirm !== true) throw invalid('结束草稿前须明确确认。');
      context.archiveDraft(row);
      return {
        versionId: row.id, mapId: row.map_id, revision: row.revision + 1,
        status: 'discarded', operationCursor: 0, operationCount: 0, maps: context.mapRecords(),
      };
    }),
    'job.cancel': (params, context) => cancelJob(context.session, params),
  };

  async function dispatch(method, params = {}, requestId = randomUUID()) {
    try {
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw invalid('业务参数无效。');
      let value;
      if (method === 'project.create' || method === 'project.open') {
        if (typeof params.path !== 'string' || !params.path) throw invalid('请选择项目文件。');
        if (method === 'project.create') value = newSession(createProjectDb(params.path, params), false);
        else value = newSession(openProjectDb(params.path, { readOnly: params.readOnly === true }), params.readOnly === true);
      } else {
        const session = sessionOf(params.sessionId);
        if (method === 'project.close') value = await closeSession(session);
        else {
          const handler = Object.hasOwn(extensions, method) ? extensions[method]
            : Object.hasOwn(base, method) ? base[method] : undefined;
          if (!handler) throw invalid('未知的地图标注请求。');
          value = await handler(params, contextFor(session, method, params, requestId));
        }
      }
      return okResult(requestId, value);
    } catch (error) {
      return errorResult(requestId, mapDatabaseError(error));
    }
  }

  async function close() {
    await Promise.all([...sessions.values()].filter(session => !session.closing).map(closeSession));
    await compute.close();
  }

  return { dispatch, close };
}

export { draftCommandKinds, readDraftState };
