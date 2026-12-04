import { AppError, ERROR_CODES } from '../contracts/index.js';
import { gridToWorld } from '../map/index.js';

export const CSV_SCHEMA_VERSION = 1;
export const NODE_CSV_HEADER = 'id,display_name,type,group,pose.x,pose.y,pose.yaw';
export const MAX_CSV_SHELVES = 24_999;
export const DEFAULT_EXPORT_OFFSET_M = Object.freeze({ x: -2, y: 2 });
export const UNASSIGNED_GROUP = '未分配区域';
export const EXPORT_OFFSET_ERROR = '导出坐标偏移值无效，请填写有效的 X、Y 数值（米）。';

const encoder = new TextEncoder();
const largeDecimalFormatter = new Intl.NumberFormat('en-US', {
  useGrouping: false,
  minimumFractionDigits: 3,
  maximumFractionDigits: 3,
});

/** Format only after adding the output calibration to the full precision coordinate. */
export function formatExportCoord(coord, offset = 0) {
  if (!Number.isFinite(coord) || !Number.isFinite(offset)) return null;
  const shifted = coord + offset;
  if (!Number.isFinite(shifted)) return null;
  const formatted = Math.abs(shifted) < 1e21 ? shifted.toFixed(3) : largeDecimalFormatter.format(shifted);
  return formatted === '-0.000' ? '0.000' : formatted;
}

function datePrefix(date) {
  if (date instanceof Date && Number.isFinite(date.getTime())) {
    const year = String(date.getFullYear()).padStart(4, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    date = `${year}-${month}-${day}`;
  }
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const utc = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) return null;
  return date.replaceAll('-', '');
}

function csvCell(value) {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function csvFailure(code, error) {
  return { ok: false, code, error, csv: '', bytes: new Uint8Array(), rowCount: 0 };
}

/** Serialize shelves and their four nodes in the order supplied by the annotation layer.
 * csv is the body for compatibility with legacy adapters. bytes adds the UTF-8 BOM. */
export function buildShelfNodeCsv({ shelves, exportDate, offsetM = DEFAULT_EXPORT_OFFSET_M }) {
  if (!Array.isArray(shelves)) return csvFailure(ERROR_CODES.INVALID_ARGUMENT, '节点 CSV 缺少书架数据。');
  if (shelves.length > MAX_CSV_SHELVES) {
    return csvFailure('CSV_CAPACITY', '本次导出超过五位序号容量（99,999 条节点）。');
  }
  if (!Number.isFinite(offsetM?.x) || !Number.isFinite(offsetM?.y)) {
    return csvFailure('INVALID_EXPORT_OFFSET', EXPORT_OFFSET_ERROR);
  }
  const prefix = datePrefix(exportDate);
  if (!prefix) return csvFailure(ERROR_CODES.INVALID_ARGUMENT, '需要有效的节点 CSV 导出日期。');

  const lines = [NODE_CSV_HEADER];
  let sequence = 0;
  for (const shelf of shelves) {
    if (!Array.isArray(shelf?.nodes) || shelf.nodes.length !== 4 ||
        (shelf.group != null && typeof shelf.group !== 'string')) {
      return csvFailure(ERROR_CODES.INVALID_ARGUMENT, '每架必须提供四个有序节点及区域前缀。');
    }
    const group = csvCell(shelf.group ?? UNASSIGNED_GROUP);
    for (const point of shelf.nodes) {
      if (typeof point?.displayName !== 'string' || !point.displayName ||
          !Array.isArray(point.worldXY) || point.worldXY.length !== 2) {
        return csvFailure(ERROR_CODES.INVALID_ARGUMENT, '书架节点缺少有效点名或世界坐标。');
      }
      const x = formatExportCoord(point.worldXY[0], offsetM.x);
      const y = formatExportCoord(point.worldXY[1], offsetM.y);
      if (x === null || y === null) return csvFailure('INVALID_EXPORT_OFFSET', EXPORT_OFFSET_ERROR);
      const id = `${prefix}-${String(++sequence).padStart(5, '0')}`;
      lines.push(`${id},${csvCell(point.displayName)},,${group},${x},${y},0`);
    }
  }
  const csv = lines.join('\r\n');
  return { ok: true, csv, bytes: encoder.encode(`\ufeff${csv}`), rowCount: sequence, error: '' };
}

/** Bound a grid-center polygon by cells that intersect its envelope, clipped to the raster. */
export function cropBounds(boundaryGrid, width, height) {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 ||
      !Array.isArray(boundaryGrid) || boundaryGrid.length < 3) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '区域裁图需要有效的地图尺寸与边界。');
  }
  let left = Infinity;
  let right = -Infinity;
  let bottom = Infinity;
  let top = -Infinity;
  for (const point of boundaryGrid) {
    if (!Array.isArray(point) || point.length !== 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
      throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '区域裁图边界包含无效格心坐标。');
    }
    const [x, y] = point;
    left = Math.min(left, x);
    right = Math.max(right, x);
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
  }
  const x0 = Math.max(0, Math.floor(left + 0.5));
  const xMax = Math.min(width - 1, Math.ceil(right - 0.5));
  const yMin = Math.max(0, Math.floor(bottom + 0.5));
  const yMax = Math.min(height - 1, Math.ceil(top - 0.5));
  if (x0 > xMax || yMin > yMax) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '裁图范围为空，请检查区域角点。');
  }
  return { x0, yMax, width: xMax - x0 + 1, height: yMax - yMin + 1 };
}

export function cropPixelToGrid([u, v], { x0, yMax }) {
  return [x0 + u, yMax - v];
}

/** Build the same v1 manifest consumed with the corresponding region PNG. */
export function buildRegionManifest({ parse, asset, region, shelfIds, range, pngFile }) {
  const bounds = cropBounds(region.boundaryGrid, parse.width, parse.height);
  const regionData = {
    region_id: region.displayCode ?? region.id,
    rev: region.revision,
    status: region.status ?? 'saved',
    prefix: region.prefix,
    shelf_ids: [...shelfIds],
    range,
    corners: region.boundaryGrid.map(point => ({ grid_xy: [...point], world_xy_m: gridToWorld(point, parse) })),
  };
  if (region.name !== undefined) regionData.name = region.name;
  if (region.id !== regionData.region_id) regionData.stable_id = region.id;
  return {
    version: 1,
    map: {
      file_name: asset.fileName,
      content_id: asset.contentId ?? asset.sha256,
      floor: parse.floor,
      width: parse.width,
      height: parse.height,
      origin_xy_m: [...parse.originM],
      resolution_xy_m: [...parse.resolutionM],
      offset_delta: parse.deltaBytes,
      byte_offset: parse.effectiveOffsetBytes,
      ...(asset.sha256 === undefined ? {} : { sha256: asset.sha256 }),
    },
    region: regionData,
    crop: {
      png_file: pngFile,
      width: bounds.width,
      height: bounds.height,
      top_left_grid_xy: cropPixelToGrid([0, 0], bounds),
      axes: '向右为栅格 +X，向下为栅格 −Y',
      grid_transform: '像素格心 (u,v) 对应原图 (x0+u,yMax−v)，其中 (x0,yMax) 为 top_left_grid_xy。',
    },
    instructions: [
      '仅标注 region.corners 多边形内的书架。输出每架四个外端点的原图格心坐标 grid_xy 及世界坐标 world_xy_m。',
      '按 shelf_ids 的书架顺序，每架先 A 面后 B 面。两面沿书架的相对长边，点名格式为 <区域前缀><数字架号>架<面>面<列号>列<S或E>。',
      '无法核实架号、面向或列数时，保留坐标并将点名标为待确认。',
    ],
  };
}
