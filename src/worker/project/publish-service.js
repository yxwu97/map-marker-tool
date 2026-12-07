import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { AppError, ERROR_CODES, validateSnapshot } from '../../shared/contracts/index.js';
import {
  CSV_SCHEMA_VERSION, formatExportCoord, MAX_CSV_SHELVES, NODE_CSV_HEADER, UNASSIGNED_GROUP,
} from '../../shared/exports/index.js';
import { MAX_MAP_BYTES, readGrid } from '../../shared/map/index.js';
import { initialSnapshot } from './draft-commands.js';
import { defaultCalibration, replacementNote } from './index.js';
import { geometryIssues, invalidateCalibration, requireRaster, scopedPreview, validCalibrationReview, versionBinding } from './tools-service.js';

const columns = NODE_CSV_HEADER.split(',');
const previewRowLimit = 200;

function invalid(message, issues) {
  return new AppError(ERROR_CODES.INVALID_ARGUMENT, message, issues ? { issues } : undefined);
}

function sourceAsset(context, row) {
  const asset = context.db.prepare('SELECT sha256, byte_length, format FROM map_assets WHERE id = ?').get(row.asset_id);
  if (!asset) throw invalid('此版本引用的底图文件不存在。');
  return {
    id: row.asset_id, fileName: row.source_filename, format: asset.format, byteLength: asset.byte_length, sha256: asset.sha256,
  };
}

function approvalIssues(snapshot, parse, calibration, asset) {
  let issues;
  try {
    validateSnapshot(snapshot);
    issues = geometryIssues(snapshot, parse);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return (error.issues ?? [{ code: error.code, severity: 'error', message: error.message }]).map(issue => {
      const match = /^snapshot\.(shelves|regions)\[(\d+)\]/.exec(issue.field ?? '');
      const objectId = match && snapshot[match[1]]?.[Number(match[2])]?.id;
      return { ...issue, ...(objectId ? { objectId } : {}) };
    });
  }
  let activeCount = 0;
  for (const shelf of snapshot.shelves) {
    if (shelf.lifecycle !== 'active') continue;
    activeCount += 1;
    if (shelf.reviewState !== 'reviewed') {
      issues.push({ code: 'SHELF_REVIEW_PENDING', severity: 'warning', objectId: shelf.id, message: '书架尚待复核。' });
    }
  }
  if (activeCount > MAX_CSV_SHELVES) {
    issues.push({ code: 'CSV_CAPACITY', severity: 'error', message: '单份节点 CSV 最多支持 24,999 架书架。' });
  }
  if (!validCalibrationReview(asset.sha256, parse, calibration)) {
    const outside = calibration?.review?.result === 'outsideTolerance';
    issues.push({ code: outside ? 'CALIBRATION_TOLERANCE' : 'CALIBRATION_REQUIRED', severity: 'error',
      message: outside ? '实测参考点超出允差，请调整偏移后重新核对。' : '发布前须核对当前底图和导出坐标偏移。' });
  }
  return issues;
}

function namedNodeIssues(shelves) {
  const issues = [];
  const names = new Set();
  for (const shelf of shelves) {
    if (shelf.group === UNASSIGNED_GROUP) {
      issues.push({ code: 'UNASSIGNED_REGION', severity: 'warning', objectId: shelf.shelfId, message: '书架尚未归区。' });
    }
    if (shelf.nodes.some(item => !item.formal)) {
      issues.push({ code: 'FALLBACK_NODE_NAMES', severity: 'warning', objectId: shelf.shelfId, message: '此架使用备用点名。' });
    }
    for (const node of shelf.nodes) {
      if (names.has(node.displayName)) {
        issues.push({ code: 'DUPLICATE_NODE_NAME', severity: 'error', objectId: shelf.shelfId,
          message: '输出点名 ' + node.displayName + ' 重复。' });
      }
      names.add(node.displayName);
    }
  }
  return issues;
}

export function localExportDate(now, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now);
  const date = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return [date.year.padStart(4, '0'), date.month, date.day].join('-');
}

function csvPreviewRows(shelves, exportDate, offsetM) {
  const prefix = exportDate.replaceAll('-', '');
  const rows = [];
  for (const shelf of shelves) {
    for (const node of shelf.nodes) {
      if (rows.length === previewRowLimit) return rows;
      const serial = String(rows.length + 1).padStart(5, '0');
      rows.push([
        prefix + '-' + serial, node.displayName, '', shelf.group,
        formatExportCoord(node.worldXY[0], offsetM.x), formatExportCoord(node.worldXY[1], offsetM.y), '0',
      ]);
    }
  }
  return rows;
}

function compareBasemaps(source, target) {
  const fields = [
    ['width', source.width, target.width], ['height', source.height, target.height],
    ['originX', source.originM[0], target.originM[0], true], ['originY', source.originM[1], target.originM[1], true],
    ['resolutionX', source.resolutionM[0], target.resolutionM[0], true],
    ['resolutionY', source.resolutionM[1], target.resolutionM[1], true],
    ['axisConvention', source.axisConvention, target.axisConvention],
    ['effectiveOffsetBytes', source.effectiveOffsetBytes, target.effectiveOffsetBytes],
  ];
  const comparison = fields.map(([field, before, after, checkSource]) => {
    const sourceMetadata = checkSource ? source.metadataSources?.[field] ?? 'unknown' : 'file';
    const targetMetadata = checkSource ? target.metadataSources?.[field] ?? 'unknown' : 'file';
    const state = sourceMetadata !== 'file' || targetMetadata !== 'file' ? 'unknown' : before === after ? 'same' : 'different';
    return { field, before, after, sourceMetadata, targetMetadata, state };
  });
  const eligibility = comparison.some(item => item.state === 'different') ? 'different'
    : comparison.some(item => item.state === 'unknown') ? 'unknown' : 'same';
  return { comparison, eligibility, canCopy: eligibility === 'same' };
}

function storeAsset(db, asset, format, bytes) {
  const existing = db.prepare('SELECT id FROM map_assets WHERE sha256 = ?').get(asset.sha256);
  if (existing) return existing.id;
  const id = randomUUID();
  db.prepare('INSERT INTO map_assets (id, sha256, byte_length, format, content) VALUES (?, ?, ?, ?, ?)')
    .run(id, asset.sha256, asset.byteLength, format, bytes);
  return id;
}

function requireReplaceRevision(params, row) {
  if (params.expectedRevision !== undefined && params.expectedRevision !== row.revision) {
    throw new AppError(ERROR_CODES.REVISION_CONFLICT, '地图已更新，请重新预览。', {
      retryable: true, actualRevision: row.revision,
    });
  }
}

function prepareReplace(params, context) {
  if (context.session.readOnly) throw new AppError(ERROR_CODES.READ_ONLY, '当前项目只读。');
  const map = context.requireMap(params.mapId);
  const sourceId = params.versionId ?? context.db.prepare(
    "SELECT id FROM map_versions WHERE map_id = ? AND status = 'draft'",
  ).get(map.id)?.id ?? map.current_published_id;
  if (!sourceId || typeof params.path !== 'string' || !params.path) throw invalid('请选择当前地图和更换底图。');
  const row = context.requireVersion({ ...params, versionId: sourceId });
  if (row.status === 'discarded') throw invalid('请选择当前地图再更换底图。');
  requireReplaceRevision(params, row);
  const source = context.readDraftState(row);
  const sourceFilename = basename(params.path);
  const format = extname(sourceFilename).toLowerCase() === '.stcmx' ? 'STCMX' : 'STCM';
  const scope = versionBinding(row);
  return context.enqueueJob({
    kind: 'import',
    scope,
    run: async ({ compute, progress, signal }) => {
      progress('read', 0.05);
      const info = await stat(params.path);
      if (!info.isFile() || info.size > MAX_MAP_BYTES) throw invalid('请选择 256 MiB 以内的底图文件。');
      const bytes = await readFile(params.path, { signal });
      const parsed = await compute('import', { bytes, deltaBytes: params.deltaBytes ?? 0 });
      return { ...parsed, bytes };
    },
    accept: (data, jobId) => {
      const { bytes, parse, asset } = data;
      const comparison = compareBasemaps(source.parse, parse);
      const preview = { ...data, ...comparison, ...scope, sourceFilename, format };
      // Replacement previews own the original bytes. Retain the newest one per session.
      for (const [id, entry] of context.session.previews) {
        if (entry.type === 'replace') context.deletePreview(id);
      }
      const previewId = context.savePreview('replace', preview, { ...scope, jobId });
      return {
        previewId, sourceVersionId: row.id, sourceVersionNo: row.version_no, sourceParse: source.parse,
        parse, asset: { ...asset, fileName: sourceFilename, format }, grid: readGrid(bytes, parse), sourceFilename,
        shelfCount: data.shelves.length, regionCount: data.regions.length, ...comparison,
      };
    },
  });
}

async function commitReplace(params, context) {
  const result = await context.mutate(() => {
    const preview = context.getPreview(params.previewId, 'replace');
    if (params.mapId !== preview.mapId || (params.versionId && params.versionId !== preview.versionId)) {
      throw invalid('更换底图预览不属于当前地图。');
    }
    if (!['copy', 'recognize'].includes(params.mode)) throw invalid('请选择复制当前地图标注或重新识别。');
    if (params.mode === 'copy' && (!preview.canCopy || params.overlayConfirmed !== true)) {
      throw invalid('复制标注需要已证实的同基准底图，并须确认叠图。');
    }
    const row = context.requireVersion({ ...params, versionId: preview.versionId });
    requireReplaceRevision(params, row);
    let snapshot;
    let calibration;
    if (params.mode === 'copy') {
      const previous = context.readDraftState(row);
      snapshot = previous.snapshot;
      for (const shelf of snapshot.shelves) if (shelf.lifecycle === 'active') shelf.reviewState = 'pending';
      calibration = invalidateCalibration(previous.calibration, preview.parse);
    } else {
      snapshot = initialSnapshot(preview.shelves, preview.regions);
      calibration = defaultCalibration();
    }
    const assetId = storeAsset(context.db, preview.asset, preview.format, preview.bytes);
    if (row.status === 'draft') context.archiveDraft(row);
    const version = context.insertDraft({
      mapId: row.map_id, assetId, sourceFilename: preview.sourceFilename, parse: preview.parse, snapshot, calibration,
      parentVersionId: row.id, note: replacementNote,
      legacySourceId: params.mode === 'copy' ? row.legacy_source_id : null,
    });
    return replacementResult(context, row.map_id, version);
  });
  context.deletePreview(params.previewId);
  return result;
}

function replacementResult(context, mapId, version) {
  return { version, maps: context.mapRecords(), mapId, currentPublishedId: context.requireMap(mapId).current_published_id };
}

function restoreBeforeReplace(params, context) {
  return context.mutate(() => {
    const row = context.requireDraft();
    if (row.note !== replacementNote || !row.parent_version_id) {
      throw invalid('当前地图没有可恢复的换图前数据。');
    }
    const source = context.requireVersion({ ...params, versionId: row.parent_version_id });
    if (source.status === 'draft') throw invalid('当前地图没有可恢复的换图前数据。');
    const earlierReplacement = source.status === 'discarded' && source.note === replacementNote && source.parent_version_id;
    context.archiveDraft(row);
    const version = context.cloneDraft(source, earlierReplacement
      ? { note: replacementNote, parentVersionId: source.parent_version_id } : {});
    return replacementResult(context, row.map_id, version);
  });
}

export function createPublishMethods({ now = () => new Date(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone } = {}) {
  return {
    'map.prepareReplace': prepareReplace,
    'map.commitReplace': commitReplace,
    'map.restoreBeforeReplace': restoreBeforeReplace,
    'version.preparePublish': (params, context) => {
      const row = context.requireDraft();
      const { snapshot, parse, calibration } = context.readDraftState(row);
      const asset = sourceAsset(context, row);
      const exportDate = localExportDate(now(), timeZone);
      const scope = versionBinding(row);
      return context.enqueueJob({
        kind: 'csv',
        scope,
        run: async ({ compute }) => {
          const issues = approvalIssues(snapshot, parse, calibration, asset);
          try {
            requireRaster(parse, asset.byteLength);
          } catch (error) {
            if (!(error instanceof AppError)) throw error;
            issues.push({ code: error.code, severity: 'error', message: error.message, field: 'effectiveOffsetBytes' });
          }
          if (issues.some(issue => issue.severity === 'error' && !issue.code.startsWith('CALIBRATION_'))) return { issues };
          const result = await compute('csv', { snapshot, parse, exportDate, offsetM: calibration.offsetM });
          if (!result.ok) return { issues: [...issues, { code: result.code, severity: 'error', message: result.error }] };
          return { ...result, issues: [...issues, ...namedNodeIssues(result.shelves)] };
        },
        accept: ({ issues, bytes, shelves, rowCount = 0 }, jobId) => {
          const counts = { errors: 0, warnings: 0 };
          for (const issue of issues) counts[issue.severity === 'error' ? 'errors' : 'warnings'] += 1;
          const manifest = {
            sourceRevision: row.revision, csvSchemaVersion: CSV_SCHEMA_VERSION, exportDate, timeZone,
            sha256: bytes ? createHash('sha256').update(bytes).digest('hex') : null,
            byteLength: bytes?.byteLength ?? 0, rowCount, issueSummary: counts,
            assetSha256: asset.sha256, calibrationInputDigest: calibration.review?.inputDigest ?? null,
            calibrationMode: calibration.review?.mode ?? null,
          };
          const canPublish = !!bytes && counts.errors === 0;
          const preview = { ...scope, manifest, bytes, canPublish, issues };
          const previewId = context.savePreview('publish', preview, { ...scope, jobId });
          return { previewId, manifest, calibration, issues, canPublish, columns,
            rows: shelves ? csvPreviewRows(shelves, exportDate, calibration.offsetM) : [] };
        },
      });
    },
    'version.publish': async (params, context) => {
      const published = await context.mutate(() => {
        const preview = scopedPreview(context, params.previewId, 'publish',
          { id: params.versionId, revision: params.expectedRevision });
        const row = context.requireDraft();
        if (!preview.canPublish) throw invalid('请先处理发布预检中的阻断项。', preview.issues);
        if (preview.manifest.issueSummary.warnings && params.warningsConfirmed !== true) {
          throw invalid('请先核对并确认预检警告。', preview.issues.filter(issue => issue.severity === 'warning'));
        }
        if (params.note != null && (typeof params.note !== 'string' || params.note.length > 4_000)) {
          throw invalid('发布备注须为 4,000 字以内的文字。');
        }
        const asset = sourceAsset(context, row);
        const { calibration, parse } = context.readDraftState(row);
        if (asset.sha256 !== preview.manifest.assetSha256 ||
            calibration.review?.inputDigest !== preview.manifest.calibrationInputDigest ||
            !validCalibrationReview(asset.sha256, parse, calibration)) {
          throw new AppError(ERROR_CODES.PREVIEW_STALE, '预检校准依据已变化，请重新生成预检。', { retryable: true });
        }
        const timestamp = now().toISOString();
        const update = context.db.prepare(`
          UPDATE map_versions SET status = 'published', operation_cursor = 0, updated_at = ?, published_at = ?,
            note = ?, publish_manifest_json = ?, published_csv = ?
          WHERE id = ? AND map_id = ? AND status = 'draft' AND revision = ?
        `).run(timestamp, timestamp, params.note?.trim() ?? '', JSON.stringify(preview.manifest), preview.bytes,
          row.id, row.map_id, row.revision);
        if (update.changes !== 1) throw new AppError(ERROR_CODES.PREVIEW_STALE, '草稿状态已经变化，请重新预检。', { retryable: true });
        context.db.prepare('UPDATE maps SET current_published_id = ? WHERE id = ?').run(row.id, row.map_id);
        context.db.prepare('DELETE FROM draft_operations WHERE version_id = ?').run(row.id);
        const version = context.versionView(context.requireVersion());
        const { snapshot: _snapshot, parse: _parse, calibration: _calibration, operations: _operations, ...summary } = version;
        return { ...summary, version: summary, manifest: preview.manifest, currentPublishedId: row.id, maps: context.mapRecords() };
      });
      context.deletePreview(params.previewId);
      return published;
    },
    'version.derive': (_params, context) => context.mutate(() => {
      const row = context.requireVersion();
      if (row.status !== 'published') throw invalid('只有已发布版本可以派生草稿。');
      const { snapshot, parse, calibration } = context.readDraftState(row);
      const version = context.insertDraft({
        mapId: row.map_id, assetId: row.asset_id, sourceFilename: row.source_filename,
        parse, snapshot, calibration, parentVersionId: row.id, legacySourceId: row.legacy_source_id,
      });
      return { version, maps: context.mapRecords(), currentPublishedId: context.requireMap(row.map_id).current_published_id };
    }),
  };
}
