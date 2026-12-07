import { DEFAULT_EXPORT_OFFSET_M } from '../exports/index.js';
import { createViewTransform } from '../map/index.js';

export const SHELF_FACE_MODES = Object.freeze(['double', 'singleA', 'singleB']);
export const STRUCTURED_BUSINESS_SCHEME = 'structured';
export const REGION_BUSINESS_CODE_RE = /^\d{6}$/;
export const SHELF_BUSINESS_CODE_RE = /^\d{9}$/;
export const COLUMN_BUSINESS_CODE_RE = /^\d{12}$/;

const facesByMode = Object.freeze({
  double: Object.freeze(['A', 'B']),
  singleA: Object.freeze(['A']),
  singleB: Object.freeze(['B']),
});
const pad3 = value => String(value).padStart(3, '0');
const validRack = value => Number.isInteger(value) && value >= 1 && value <= 999;
const shelfName = shelf => shelf.displayCode ?? shelf.id ?? '当前书架';

export function normalizeFaceMode(value) {
  return SHELF_FACE_MODES.includes(value) ? value : 'double';
}

export function isStructuredShelfBusiness(shelf) {
  return shelf?.businessCodeScheme === STRUCTURED_BUSINESS_SCHEME &&
    typeof shelf.businessCode === 'string' && SHELF_BUSINESS_CODE_RE.test(shelf.businessCode);
}

export function parseRegionBusinessCode(value) {
  if (typeof value !== 'string' || !REGION_BUSINESS_CODE_RE.test(value)) return null;
  return { code: value, library: value.slice(0, 2), floor: value.slice(2, 4), zone: value.slice(4) };
}

export function formatShelfBusinessCode(regionCode, rackNo) {
  if (!parseRegionBusinessCode(regionCode) || !validRack(rackNo)) return null;
  return regionCode + pad3(rackNo);
}

function columnBounds(shelf, label, face) {
  const key = face.toLowerCase();
  const first = shelf.faceConfig?.startColumn ?? label?.startColumn ?? 1;
  const columns = label?.[key + 'Columns'] ?? shelf.faceConfig?.[key] ?? label?.estimatedColumns;
  if (columns == null) return { first, last: null };
  return { first, last: Number.isSafeInteger(columns) ? first + (columns - 1) : NaN };
}

export function checkStructuredFaceColumns(shelf, label) {
  for (const face of facesByMode[normalizeFaceMode(shelf.faceMode)]) {
    const { first, last } = columnBounds(shelf, label, face);
    if (!validRack(first) || (last !== null && (!validRack(last) || last < first))) {
      return `书架 ${shelfName(shelf)} ${face} 面列号须在 001–999 范围内。`;
    }
  }
  return '';
}

function shelfOccupancies(shelf) {
  const raw = shelf.businessCode;
  if (!isStructuredShelfBusiness(shelf)) return raw ? [{ businessCode: raw, face: null }] : [];
  const regionCode = raw.slice(0, 6);
  const startRack = Number(raw.slice(6));
  const faces = facesByMode[normalizeFaceMode(shelf.faceMode)];
  if (!validRack(startRack) || !validRack(startRack + faces.length - 1)) return [];
  return faces.map((face, index) => ({ businessCode: regionCode + pad3(startRack + index), face }));
}

function codeRange(shelf, label, face, code) {
  if (!code) return null;
  const { first, last } = columnBounds(shelf, label, face);
  return last === null ? null : [code + pad3(first), code + pad3(last)];
}

export function describeShelfBusinessCodes(shelf, label) {
  const raw = shelf.businessCode ?? null;
  const occupied = shelfOccupancies(shelf);
  const result = {
    raw, regionCode: null, startRack: null, aCode: null, bCode: null, aRange: null, bRange: null,
    occupiedCodes: occupied.map(entry => entry.businessCode), error: '',
  };
  if (!isStructuredShelfBusiness(shelf)) return result;
  result.regionCode = raw.slice(0, 6);
  result.startRack = Number(raw.slice(6));
  if (!occupied.length) {
    result.error = `书架 ${shelfName(shelf)} 的有效面业务架号须在 001–999 范围内。`;
    return result;
  }
  for (const { businessCode, face } of occupied) result[face.toLowerCase() + 'Code'] = businessCode;
  result.error = checkStructuredFaceColumns(shelf, label);
  if (!result.error) {
    result.aRange = codeRange(shelf, label, 'A', result.aCode);
    result.bRange = codeRange(shelf, label, 'B', result.bCode);
  }
  return result;
}

export function planRegionBusinessNumbering({
  orderedShelfIds, shelvesById, labelsByShelf, regionBusinessCode, startBusinessRack = 1,
}) {
  if (!parseRegionBusinessCode(regionBusinessCode)) return { ok: false, error: '区域业务编号须为 6 位数字。' };
  if (!validRack(startBusinessRack)) return { ok: false, error: '起始业务架号须在 001–999 范围内。' };
  const assignments = [];
  let cursor = startBusinessRack;
  for (const shelfId of orderedShelfIds) {
    const shelf = shelvesById.get(shelfId);
    if (!shelf || (shelf.lifecycle && shelf.lifecycle !== 'active')) continue;
    const error = checkStructuredFaceColumns(shelf, labelsByShelf?.get(shelfId));
    if (error) return { ok: false, shelfId, error };
    const faceMode = normalizeFaceMode(shelf.faceMode);
    const occupiedFaces = facesByMode[faceMode];
    if (!validRack(cursor + occupiedFaces.length - 1)) {
      return { ok: false, shelfId, error: '区域内书架业务架号超出三位数字上限（999）。' };
    }
    assignments.push({ shelfId, businessCode: regionBusinessCode + pad3(cursor),
      businessCodeScheme: STRUCTURED_BUSINESS_SCHEME, faceMode, occupiedFaces: [...occupiedFaces] });
    cursor += occupiedFaces.length;
  }
  return { ok: true, assignments, endBusinessRack: cursor - 1 };
}

export function findBusinessCodeConflicts(shelves) {
  const byCode = new Map();
  for (const shelf of shelves) {
    if (shelf.lifecycle !== 'active') continue;
    for (const { businessCode, face } of shelfOccupancies(shelf)) {
      if (!byCode.has(businessCode)) byCode.set(businessCode, []);
      byCode.get(businessCode).push({ shelf, face });
    }
  }
  const conflicts = [];
  for (const [businessCode, owners] of byCode) {
    if (owners.length < 2) continue;
    const shelfIds = owners.map(({ shelf }) => shelf.id);
    const displayCodes = owners.map(({ shelf }) => shelfName(shelf));
    const faces = owners.map(({ face }) => face);
    const names = displayCodes.map((name, index) => faces[index] ? `${name} ${faces[index]} 面` : name);
    conflicts.push({ businessCode, shelfIds, displayCodes, faces,
      message: `业务编号 ${businessCode} 重复（${names.join('、')}）。` });
  }
  return conflicts;
}

function matchesColumnPrefix(range, query) {
  if (!range || range[0].slice(0, 9) !== query.slice(0, 9)) return false;
  const digits = query.slice(9);
  const first = Number(digits.padEnd(3, '0'));
  const last = Number(digits.padEnd(3, '9'));
  return first <= Number(range[1].slice(9)) && last >= Number(range[0].slice(9));
}

export function matchesShelfBusinessQuery(shelf, label, term) {
  const query = String(term ?? '').normalize('NFKC').trim().toLocaleLowerCase();
  if (!query) return false;
  if (shelf.businessCode?.normalize('NFKC').toLocaleLowerCase().includes(query)) return true;
  if (!isStructuredShelfBusiness(shelf)) return false;
  const { bCode, aRange, bRange } = describeShelfBusinessCodes(shelf, label);
  if (bCode?.includes(query)) return true;
  return /^\d{10,12}$/.test(query) && (matchesColumnPrefix(aRange, query) || matchesColumnPrefix(bRange, query));
}

function scaleBar(metresPerPixel) {
  const target = 72 * metresPerPixel;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const factor = [5, 2, 1].find(value => magnitude * value <= target) ?? 1;
  const metres = factor * magnitude;
  return { pixels: metres / metresPerPixel, metres };
}

export function describeMapScaleRelation(parse, view, calibration) {
  const { width, height, resolutionM, originM } = parse;
  const [resX, resY] = resolutionM;
  const { inverse: [a, b, c, d] } = createViewTransform(parse, view);
  const scale = view?.scale ?? 1;
  const sizeGrid = [width, height];
  const sizeM = [width * resX, height * resY];
  const horizontalM = Math.hypot(a * resX, b * resY);
  const verticalM = Math.hypot(c * resX, d * resY);
  const toMM = value => value * 1000;
  return {
    resolutionM: [...resolutionM], resolutionMM: resolutionM.map(toMM),
    gridsPerMetre: resolutionM.map(value => 1 / value),
    originM: [...originM], offsetM: { ...(calibration?.offsetM ?? DEFAULT_EXPORT_OFFSET_M) },
    sizeGrid, sizeM, sizeMM: sizeM.map(toMM), scale, scalePercent: scale * 100,
    screenPixelMM: [horizontalM, verticalM].map(toMM), scaleBar: scaleBar(horizontalM),
  };
}
