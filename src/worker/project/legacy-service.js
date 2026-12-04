import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { MAX_MAP_BYTES } from '../../shared/map/index.js';
import { backupProject, readProject } from '../db/index.js';
import { defaultCalibration } from './index.js';

const MAX_RECORD_BYTES = 64 * 1024 * 1024;

function invalid(message) {
  throw new AppError(ERROR_CODES.INVALID_ARGUMENT, message);
}

function stale(message) {
  throw new AppError(ERROR_CODES.PREVIEW_STALE, message, { retryable: true });
}

function blocked(code, message, versionId) {
  throw new AppError(code, message, {
    ...(versionId ? { issues: [{ severity: 'error', code, message, objectId: versionId }] } : {}),
  });
}

async function fileBytes(path, cap, signal) {
  if (typeof path !== 'string' || !path) invalid('请选择对应的迁移文件。');
  const info = await stat(path);
  if (!info.isFile() || info.size > cap) invalid('迁移文件不是普通文件，或超出支持的大小。');
  const bytes = await readFile(path, { signal });
  if (bytes.length > cap) invalid('文件在读取期间增大，超出支持的大小。');
  return bytes;
}

function previousSources(db, sourceDigest, mapId) {
  if (!sourceDigest) return [];
  return db.prepare(`
    SELECT legacy_imports.id AS sourceId, maps.id AS mapId, maps.name AS mapName,
      map_versions.id AS versionId, map_versions.version_no AS versionNo, map_versions.status
    FROM legacy_imports JOIN maps ON maps.id = legacy_imports.map_id
    LEFT JOIN map_versions ON map_versions.id = (
      SELECT id FROM map_versions
      WHERE map_versions.legacy_source_id = legacy_imports.id
      ORDER BY version_no DESC LIMIT 1
    )
    WHERE legacy_imports.source_digest = ? AND (? IS NULL OR maps.id = ?)
    ORDER BY maps.name, maps.id
  `).all(sourceDigest, mapId ?? null, mapId ?? null);
}

function targetStatus(context, mapId, sourceDigest) {
  const previous = previousSources(context.db, sourceDigest, mapId);
  const target = mapId ? context.requireMap(mapId) : null;
  const draft = mapId && context.mapRecords().find(map => map.mapId === mapId)?.draftVersionId;
  const prior = previous.find(row => row.mapId === mapId);
  const duplicateBlocks = previous.length && (!mapId || prior?.status !== 'discarded');
  return {
    previous, target, draft, prior,
    canCommit: Boolean(sourceDigest) && !draft && !duplicateBlocks,
    canReopen: Boolean(sourceDigest) && !draft && prior?.status === 'discarded',
  };
}

function previewLegacy(params, context) {
  if (context.session.readOnly) blocked(ERROR_CODES.READ_ONLY, '请以可编辑方式打开迁移目标项目。');
  const { mapId = null, backupPath, mapPath, csvPath } = params;
  if (mapId) context.requireMap(mapId);
  const sourceFilename = basename(mapPath ?? '');
  const extension = extname(sourceFilename).toLowerCase();
  if (!['.stcm', '.stcmx'].includes(extension)) invalid('请选择原始 STCM 或 STCMX 底图。');
  const format = extension === '.stcm' ? 'STCM' : 'STCMX';
  const name = typeof params.name === 'string' ? params.name.trim() : basename(sourceFilename, extension);
  const floorLabel = typeof params.floorLabel === 'string' ? params.floorLabel.trim() : '';
  if (!mapId && (!name || name.length > 512) || floorLabel.length > 512) invalid('目标地图名称或楼层无效。');

  return context.enqueueJob({
    kind: 'legacy.migrate', scope: { mapId },
    run: async ({ compute, progress, signal }) => {
      progress('read', 0.05);
      const [recordBytes, mapBytes, csvBytes] = await Promise.all([
        fileBytes(backupPath, MAX_RECORD_BYTES, signal),
        fileBytes(mapPath, MAX_MAP_BYTES, signal),
        csvPath ? fileBytes(csvPath, MAX_RECORD_BYTES, signal) : null,
      ]);
      const payload = recordBytes.toString('utf8');
      const data = await compute('legacy.migrate', {
        payload, mapBytes, historicalCsv: csvBytes?.toString('utf8'),
        offsetM: params.offsetM, offsetConfirmed: params.offsetConfirmed === true,
      });
      return { data, mapBytes, payload };
    },
    accept: ({ data, mapBytes, payload }, jobId) => {
      const result = targetStatus(context, mapId, data.sourceDigest);
      const { grid, ...preview } = data;
      const currentPublishedId = result.target?.current_published_id ?? null;
      const previewId = context.savePreview('legacy', {
        ...preview, mapId, name, floorLabel, currentPublishedId,
        format, sourceFilename, bytes: mapBytes, payload,
      }, { jobId, mapId });
      return {
        ...preview, grid, previewId, mapId, targetName: result.target?.name ?? name, sourceFilename,
        previous: result.previous, blockingDraftId: result.draft || null,
        canCommit: result.canCommit, canReopen: result.canReopen,
      };
    },
  });
}

async function commitLegacy(params, context) {
  const saved = await context.mutate(() => {
    if (params.confirmed !== true) invalid('请先确认迁移叠图与导出偏移口径。');
    const record = context.getPreview(params.previewId, 'legacy');
    if (!record.sourceDigest || !record.offsetDecision.selected) invalid('请先确认旧导出偏移。');
    const result = targetStatus(context, record.mapId, record.sourceDigest);
    if (result.draft && !result.prior) {
      blocked(ERROR_CODES.DRAFT_EXISTS, '目标地图已有草稿，请先处理该草稿。', result.draft);
    }
    if (!result.canCommit) {
      const previous = result.previous[0];
      const message = `这份旧标注已用于「${previous?.mapName ?? record.name}」的 V${String(previous?.versionNo ?? 0).padStart(3, '0')}。`;
      blocked('LEGACY_SOURCE_EXISTS', message, previous?.versionId);
    }
    if (result.canReopen && params.reopen !== true) {
      blocked('LEGACY_REOPEN_REQUIRED', '此前的同源草稿已结束，请明确确认重新创建草稿。', result.prior.versionId);
    }
    if ((result.target?.current_published_id ?? null) !== record.currentPublishedId) {
      stale('目标地图的当前发布版已经变化，请重新预览。');
    }
    const { db } = context;
    const timestamp = new Date().toISOString();
    const mapId = record.mapId ?? randomUUID();
    if (!record.mapId) {
      db.prepare(`INSERT INTO maps (id, project_id, name, floor_label, created_at)
        VALUES (?, ?, ?, ?, ?)`).run(mapId, readProject(db).id, record.name, record.floorLabel, timestamp);
    }
    const asset = db.prepare('SELECT id FROM map_assets WHERE sha256 = ?').get(record.asset.sha256);
    const assetId = asset?.id ?? randomUUID();
    if (!asset) {
      db.prepare(`INSERT INTO map_assets(id, sha256, byte_length, format, content)
        VALUES (?, ?, ?, ?, ?)`).run(assetId, record.asset.sha256, record.asset.byteLength, record.format, record.bytes);
    }
    const legacySourceId = result.prior?.sourceId ?? randomUUID();
    if (!result.prior) {
      const manifest = {
        ...record.provenance, sha256: record.asset.sha256, fnv1a32: record.asset.fnv1a32,
        byteLength: record.asset.byteLength, offsetDecision: record.offsetDecision, counts: record.counts,
        oldShelfIds: Object.fromEntries(record.snapshot.shelves.map(shelf => [shelf.source.legacyId, shelf.id])),
      };
      db.prepare(`INSERT INTO legacy_imports(id, map_id, source_digest, source_manifest_json, legacy_payload, imported_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(legacySourceId, mapId, record.sourceDigest, JSON.stringify(manifest), record.payload, timestamp);
    }
    const calibration = { ...defaultCalibration(), source: 'legacy', offsetM: record.offsetDecision.selected };
    const version = context.insertDraft({
      mapId, assetId, sourceFilename: record.sourceFilename, parse: record.parse, snapshot: record.snapshot,
      calibration, legacySourceId, parentVersionId: record.currentPublishedId,
    });
    return { mapId, version, maps: context.mapRecords(), sourceDigest: record.sourceDigest, legacySourceId };
  });
  context.deletePreview(params.previewId);
  return saved;
}

export function createLegacyMethods() {
  return {
    'legacy.prepare': previewLegacy,
    'legacy.commit': commitLegacy,
    'project.backup': (params, context) => {
      if (typeof params.path !== 'string' || !params.path || extname(params.path).toLowerCase() !== '.mapproject') {
        invalid('请选择 .mapproject 备份文件位置。');
      }
      return context.serialize(() => backupProject(context.db, params.path, {
        replace: params.replace === true, observed: params.observed,
      }));
    },
  };
}
