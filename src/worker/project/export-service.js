import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { writeOutputAtomic } from '../../main/files.js';
import { computeRegionalNumbering, snapshotGeometry } from '../../shared/annotations/index.js';
import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { buildRegionManifest, MAX_CSV_SHELVES } from '../../shared/exports/index.js';
import { fnv1a32, mapMetrics } from '../../shared/map/index.js';
import { computeTask } from '../compute/tasks.js';
import { localExportDate } from './publish-service.js';
import { requireRaster, scopedPreview } from './tools-service.js';

function invalid(message, code = ERROR_CODES.INVALID_ARGUMENT) {
  return new AppError(code, message);
}

async function csvBytes(params, context, row, now, timeZone) {
  if (row.status === 'published') {
    const bytes = row.published_csv;
    const manifest = JSON.parse(row.publish_manifest_json);
    if (!bytes || bytes.byteLength !== manifest?.byteLength ||
        createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
      throw invalid('发布版本的冻结 CSV 校验失败。', ERROR_CODES.IO_ERROR);
    }
    return bytes;
  }
  if (params.previewId) {
    const preview = scopedPreview(context, params.previewId, 'publish', row);
    if (!preview.bytes) throw invalid('该预检未生成可下载的 CSV。');
    return preview.bytes;
  }
  context.requireDraft(params, { checkWritable: false });
  const { snapshot, parse, calibration } = context.readDraftState(row);
  if (snapshot.shelves.filter(shelf => shelf.lifecycle === 'active').length > MAX_CSV_SHELVES) {
    throw invalid('单份节点 CSV 最多支持 24,999 架书架。');
  }
  const { byte_length: byteLength } = context.db.prepare('SELECT byte_length FROM map_assets WHERE id = ?').get(row.asset_id);
  requireRaster(parse, byteLength);
  const result = await computeTask('csv', { snapshot, parse, offsetM: calibration.offsetM,
    exportDate: localExportDate(now(), timeZone) });
  if (!result.ok) throw invalid(result.error, result.code);
  return result.bytes;
}

function regionJson(params, context, row) {
  if (row.status === 'draft') context.requireDraft(params, { checkWritable: false });
  const { snapshot, parse } = context.readDraftState(row);
  const region = snapshot.regions.find(item => item.id === params.regionId);
  if (!region) throw invalid('找不到当前版本的指定区域。', ERROR_CODES.NOT_FOUND);
  const { sha256, byte_length: byteLength } = context.db.prepare('SELECT sha256, byte_length FROM map_assets WHERE id = ?')
    .get(row.asset_id);
  requireRaster(parse, byteLength);
  const geometry = snapshotGeometry(snapshot);
  const numbering = computeRegionalNumbering(geometry.regions, geometry.shelves, mapMetrics(parse));
  if (!numbering.ok) throw invalid(numbering.error);
  const { shelfIds, startRack, endRack, effectivePrefix } = numbering.byRegion.get(region.id);
  const prefix = effectivePrefix ?? region.prefix;
  const start = prefix + startRack + '架';
  const end = prefix + endRack + '架';
  const range = !shelfIds.length ? '' : startRack === endRack ? start : start + '–' + end;
  const asset = { fileName: row.source_filename, sha256 };
  if (row.legacy_source_id) {
    const bytes = context.assetBytes(row);
    asset.contentId = 'shelf-review-v1/' + bytes.byteLength + '/' + fnv1a32(bytes);
  }
  const displayCodes = new Map(snapshot.shelves.map(shelf => [shelf.id, shelf.displayCode]));
  const manifest = buildRegionManifest({ parse, asset, region: { ...region, prefix },
    shelfIds: shelfIds.map(id => displayCodes.get(id)), range,
    pngFile: basename(params.path).replace(/\.json$/i, '') + '.png' });
  return Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
}

export function createExportMethods({ now = () => new Date(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone } = {}) {
  return {
    'export.save': async (params, context) => {
      if (!['node-csv', 'region-json'].includes(params.kind) || typeof params.path !== 'string' || !params.path ||
          !Object.hasOwn(params, 'observed')) throw invalid('请选择授权的成果保存位置。', ERROR_CODES.FILE_DENIED);
      const row = context.requireVersion();
      if (row.status === 'discarded') throw invalid('该草稿已结束。', ERROR_CODES.READ_ONLY);
      const bytes = params.kind === 'node-csv'
        ? await csvBytes(params, context, row, now, timeZone)
        : regionJson(params, context, row);
      return writeOutputAtomic({ path: params.path, observed: params.observed }, bytes);
    },
  };
}
