import { AppError, ERROR_CODES } from '../contracts/index.js';

export const PARSER_VERSION = '1.0.0';
export const AXIS_CONVENTION = 'grid-center-x-right-y-up';
// Initial import limits. Canvas dimensions and export buffers have separate limits.
export const MAX_MAP_BYTES = 256 * 1024 * 1024;
export const MAX_GRID_CELLS = 64 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder('latin1');
const magic = encoder.encode('STCM');
const layerMarker = encoder.encode('vnd.slamtec.map-layer/vnd.grid-map+binary');
const exploreMarker = encoder.encode('explore');
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const integer = /^[+-]?\d+$/;

function bytesOf(input) {
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '需要底图文件字节。');
}

function findBytes(bytes, needle, start = 0, end = bytes.length) {
  scan: for (let i = start; i <= end - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (bytes[i + j] !== needle[j]) continue scan;
    }
    return i;
  }
  return -1;
}

function invalidMap(message) {
  return new AppError(ERROR_CODES.INVALID_MAP, message);
}

function readNumber(bytes, view, start, end, key, pattern) {
  const name = encoder.encode(key);
  let position = findBytes(bytes, name, start, end);
  while (position >= 0) {
    const offset = position + name.length;
    if (position >= 2 && view.getUint16(position - 2, true) === name.length && offset + 2 <= end) {
      const length = view.getUint16(offset, true);
      const last = offset + 2 + length;
      if (length === 0 || last > end) throw invalidMap(`底图元数据 ${key} 的长度无效。`);
      const encoded = decoder.decode(bytes.subarray(offset + 2, last));
      const value = Number(encoded);
      if (!pattern.test(encoded) || !Number.isFinite(value)) throw invalidMap(`底图元数据 ${key} 不是有效数值。`);
      return value;
    }
    position = findBytes(bytes, name, position + 1, end);
  }
  return undefined;
}

function gridCellCount(width, height) {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 ||
      width > Math.floor(MAX_GRID_CELLS / height)) {
    throw invalidMap(`底图尺寸无效或超过 ${MAX_GRID_CELLS.toLocaleString('zh-CN')} 个栅格的导入上限。`);
  }
  return width * height;
}

export function effectiveOffsetBytes({ baseOffsetBytes, deltaBytes, cellCount, byteLength }) {
  const invalidOffset = () => new AppError(ERROR_CODES.OFFSET_OUT_OF_BOUNDS, '有效栅格起点或完整栅格范围超出文件边界。');
  if (![baseOffsetBytes, deltaBytes, cellCount, byteLength].every(Number.isSafeInteger) ||
      baseOffsetBytes < 0 || cellCount <= 0) throw invalidOffset();
  const offset = baseOffsetBytes + deltaBytes;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > byteLength - cellCount) throw invalidOffset();
  return offset;
}

export function withRasterDelta(parse, byteLength, deltaBytes) {
  const offset = effectiveOffsetBytes({
    baseOffsetBytes: parse.baseOffsetBytes,
    deltaBytes,
    cellCount: gridCellCount(parse.width, parse.height),
    byteLength,
  });
  return { ...parse, deltaBytes, effectiveOffsetBytes: offset };
}

/** Parse both STCM/STCMX containers. All offsets are relative to the supplied byte view. */
export function parseMap(input, { deltaBytes = 0 } = {}) {
  const bytes = bytesOf(input);
  if (bytes.length > MAX_MAP_BYTES) throw invalidMap('底图文件超过 256 MiB 的导入上限。');
  if (findBytes(bytes, magic, 0, magic.length) !== 0) throw invalidMap('缺少 STCM 文件头。');
  const marker = findBytes(bytes, layerMarker, magic.length);
  if (marker < 0) throw invalidMap('找不到 grid-map+binary 栅格图层。');
  const explore = findBytes(bytes, exploreMarker, marker + layerMarker.length);
  if (explore < 0) throw invalidMap('找不到 explore 图层起点。');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = Math.max(0, marker - 512);
  const end = Math.min(explore, marker + 128);
  const meta = (key, pattern = decimal) => readNumber(bytes, view, start, end, key, pattern);
  const width = meta('dimension_width', integer);
  const height = meta('dimension_height', integer);
  const cellCount = gridCellCount(width, height);
  const fileOriginX = meta('origin_x');
  const fileOriginY = meta('origin_y');
  const fileResX = meta('resolution_x');
  const fileResY = meta('resolution_y');
  const resolutionX = fileResX ?? 0.05;
  const resolutionY = fileResY ?? resolutionX;
  if (resolutionX <= 0 || resolutionY <= 0) throw invalidMap('底图分辨率必须为正数。');
  const floor = meta('floor', integer);

  let baseOffsetBytes = explore + exploreMarker.length;
  if (baseOffsetBytes + 4 <= bytes.length && view.getUint32(baseOffsetBytes, true) === cellCount) {
    baseOffsetBytes += 4;
  }
  if (baseOffsetBytes + 8 <= bytes.length && view.getUint32(baseOffsetBytes, true) === cellCount &&
      view.getUint32(baseOffsetBytes + 4, true) === 0) {
    baseOffsetBytes += 8;
  }

  return withRasterDelta({
    schemaVersion: 1,
    parserVersion: PARSER_VERSION,
    width,
    height,
    originM: [fileOriginX ?? 0, fileOriginY ?? 0],
    resolutionM: [resolutionX, resolutionY],
    axisConvention: AXIS_CONVENTION,
    floor: floor === undefined ? '-' : String(floor),
    baseOffsetBytes,
    metadataSources: {
      originX: fileOriginX === undefined ? 'default' : 'file',
      originY: fileOriginY === undefined ? 'default' : 'file',
      resolutionX: fileResX === undefined ? 'default' : 'file',
      resolutionY: fileResY === undefined ? 'default' : 'file',
    },
  }, bytes.length, deltaBytes);
}

/** Return an independent signed raster suitable for transfer to a compute or renderer process. */
export function readGrid(input, parse) {
  const bytes = bytesOf(input);
  const count = gridCellCount(parse.width, parse.height);
  const offset = effectiveOffsetBytes({
    baseOffsetBytes: parse.baseOffsetBytes,
    deltaBytes: parse.deltaBytes,
    cellCount: count,
    byteLength: bytes.length,
  });
  if (parse.effectiveOffsetBytes !== offset) throw invalidMap('保存的有效栅格起点与基准和增量不一致。');
  return new Int8Array(bytes.buffer, bytes.byteOffset + offset, count).slice();
}

export function fnv1a32(input) {
  let hash = 2166136261;
  for (const byte of bytesOf(input)) hash = Math.imul(hash ^ byte, 16777619);
  return hash >>> 0;
}

export async function sha256Hex(input) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new AppError(ERROR_CODES.HASH_UNAVAILABLE, '当前运行环境无法计算 SHA-256。');
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytesOf(input)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function fingerprintMap(input) {
  const bytes = bytesOf(input);
  const hash = fnv1a32(bytes);
  return {
    byteLength: bytes.length,
    fnv1a32: hash,
    sha256: await sha256Hex(bytes),
    contentId: `shelf-review-v1/${bytes.length}/${hash}`,
  };
}

export function mapMetrics(parse) {
  const { width, height, originM: [originX, originY], resolutionM: [resX, resY] } = parse;
  return { width, height, originX, originY, resX, resY };
}

export function gridToWorld([x, y], { originM, resolutionM }) {
  return [originM[0] + x * resolutionM[0], originM[1] + y * resolutionM[1]];
}

export function worldToGrid([x, y], { originM, resolutionM }) {
  return [(x - originM[0]) / resolutionM[0], (y - originM[1]) / resolutionM[1]];
}

export function transformPoint([a, b, c, d, e, f], [x, y]) {
  return [a * x + c * y + e, b * x + d * y + f];
}

/** Matrices use Canvas 2D order [a,b,c,d,e,f] and map grid centers to CSS pixels.
 * panX/panY locate the map's center. DPR is applied outside this transform. */
export function createViewTransform({ width, height }, {
  flipX = false, flipY = true, rotation = 0, scale = 1, panX, panY,
} = {}) {
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 ||
      typeof flipX !== 'boolean' || typeof flipY !== 'boolean' || !Number.isSafeInteger(rotation) ||
      rotation % 90 !== 0 || !Number.isFinite(scale) || scale <= 0) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '显示变换的尺寸、翻转、旋转或缩放参数无效。');
  }
  const quarter = ((rotation / 90) % 4 + 4) % 4;
  const [cos, sin] = [[1, 0], [0, 1], [-1, 0], [0, -1]][quarter];
  const targetX = panX ?? (quarter % 2 === 0 ? width : height) / 2;
  const targetY = panY ?? (quarter % 2 === 0 ? height : width) / 2;
  const scaleX = flipX ? -scale : scale;
  const scaleY = flipY ? -scale : scale;
  const a = cos * scaleX;
  const b = sin * scaleX;
  const c = -sin * scaleY;
  const d = cos * scaleY;
  const centerX = (width - 1) / 2;
  const centerY = (height - 1) / 2;
  const forward = [a, b, c, d, targetX - a * centerX - c * centerY, targetY - b * centerX - d * centerY];
  const ia = cos / scaleX;
  const ib = -sin / scaleY;
  const ic = sin / scaleX;
  const id = cos / scaleY;
  const inverse = [ia, ib, ic, id, centerX - ia * targetX - ic * targetY, centerY - ib * targetX - id * targetY];
  if (!forward.every(Number.isFinite) || !inverse.every(Number.isFinite)) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '显示变换包含无法计算的坐标。');
  }
  return {
    forward,
    inverse,
    gridToScreen: point => transformPoint(forward, point),
    screenToGrid: point => transformPoint(inverse, point),
  };
}
