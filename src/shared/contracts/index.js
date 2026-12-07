import { resolveRegionContinuationGraph } from '../annotations/regions.js';
import {
  describeShelfBusinessCodes, findBusinessCodeConflicts, parseRegionBusinessCode,
  isStructuredShelfBusiness, SHELF_FACE_MODES, STRUCTURED_BUSINESS_SCHEME,
} from '../annotations/business-code.js';

/** @typedef {{sessionId: string, mapId: string, versionId: string}} Scope */
/** @typedef {Scope & {expectedRevision: number}} DraftBase */
/** @typedef {{mutationId: string}} Mutation */
/** @typedef {{code: string, severity: 'error'|'warning', message: string, objectId?: string, field?: string}} Issue */
/** @template T @typedef {{ok: true, requestId: string, value: T} | {ok: false, requestId: string, code: string, message: string, retryable: boolean, issues?: Issue[], actualRevision?: number}} Result */

export const ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  INVALID_MAP: 'INVALID_MAP',
  OFFSET_OUT_OF_BOUNDS: 'OFFSET_OUT_OF_BOUNDS',
  NOT_FOUND: 'NOT_FOUND',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  REVISION_CONFLICT: 'REVISION_CONFLICT',
  PREVIEW_STALE: 'PREVIEW_STALE',
  DRAFT_EXISTS: 'DRAFT_EXISTS',
  READ_ONLY: 'READ_ONLY',
  MUTATION_ID_REUSED: 'MUTATION_ID_REUSED',
  DB_BUSY: 'DB_BUSY',
  FILE_DENIED: 'FILE_DENIED',
  IO_ERROR: 'IO_ERROR',
  JOB_CANCELLED: 'JOB_CANCELLED',
  WORKER_UNAVAILABLE: 'WORKER_UNAVAILABLE',
  HASH_UNAVAILABLE: 'HASH_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});

export class AppError extends Error {
  constructor(code, message, { retryable = false, issues, actualRevision } = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.retryable = retryable;
    if (issues !== undefined) this.issues = issues;
    if (actualRevision !== undefined) this.actualRevision = actualRevision;
  }
}

export function okResult(requestId, value) {
  return { ok: true, requestId, value };
}

export function errorResult(requestId, error) {
  const publicError = error instanceof AppError
    ? error : new AppError(ERROR_CODES.INTERNAL_ERROR, '操作失败，请重试。');
  const { code, message, retryable, issues, actualRevision } = publicError;
  return {
    ok: false,
    requestId,
    code,
    message,
    retryable,
    ...(issues === undefined ? {} : { issues }),
    ...(actualRevision === undefined ? {} : { actualRevision }),
  };
}

const object = value => value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const nonnegativeInt = value => Number.isSafeInteger(value) && value >= 0;
const nullableId = value => value === null || nonempty(value);
const pair = value => Array.isArray(value) && value.length === 2 &&
  Number.isFinite(value[0]) && Number.isFinite(value[1]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireField(valid, field, message = '字段值无效。') {
  if (valid) return;
  throw new AppError(ERROR_CODES.INVALID_ARGUMENT, `${field}：${message}`, {
    issues: [{ code: ERROR_CODES.INVALID_ARGUMENT, severity: 'error', field, message }],
  });
}

export function validateScope(value) {
  requireField(object(value), 'scope');
  for (const key of ['sessionId', 'mapId', 'versionId']) requireField(nonempty(value[key]), key);
  return value;
}

export function validateDraftBase(value) {
  validateScope(value);
  requireField(nonnegativeInt(value.expectedRevision), 'expectedRevision');
  return value;
}

export function validateMutation(value) {
  requireField(object(value) && typeof value.mutationId === 'string' && uuid.test(value.mutationId), 'mutationId');
  return value;
}

export function validateIssue(value) {
  requireField(object(value), 'issue');
  requireField(nonempty(value.code), 'issue.code');
  requireField(value.severity === 'error' || value.severity === 'warning', 'issue.severity');
  requireField(nonempty(value.message), 'issue.message');
  for (const field of ['objectId', 'field']) {
    if (value[field] !== undefined) requireField(nonempty(value[field]), `issue.${field}`);
  }
  return value;
}

function validateRegion(region, field) {
  requireField(object(region), field);
  for (const key of ['id', 'displayCode', 'name', 'prefix']) requireField(nonempty(region[key]), `${field}.${key}`);
  requireField(!/[,\r\n]/.test(region.prefix), `${field}.prefix`);
  requireField(region.businessCode == null || parseRegionBusinessCode(region.businessCode), `${field}.businessCode`);
  requireField(typeof region.prefixCustom === 'boolean', `${field}.prefixCustom`);
  requireField(nonnegativeInt(region.order), `${field}.order`);
  requireField(nonnegativeInt(region.revision), `${field}.revision`);
  requireField(Array.isArray(region.boundaryGrid) && region.boundaryGrid.length >= 3 &&
    Array.from(region.boundaryGrid).every(pair), `${field}.boundaryGrid`);
  const { rule } = region;
  requireField(object(rule), `${field}.rule`);
  requireField(['independent', 'continue'].includes(rule.numberingMode), `${field}.rule.numberingMode`);
  requireField(rule.continueFromRegionId == null || nonempty(rule.continueFromRegionId),
    `${field}.rule.continueFromRegionId`);
  requireField(nonnegativeInt(rule.startRack) && rule.startRack > 0, `${field}.rule.startRack`);
  requireField(['column', 'row'].includes(rule.majorAxis), `${field}.rule.majorAxis`);
  requireField(['ltr', 'rtl'].includes(rule.columnOrder), `${field}.rule.columnOrder`);
  requireField(['ttb', 'btt'].includes(rule.rowOrder), `${field}.rule.rowOrder`);
  requireField(typeof rule.snake === 'boolean', `${field}.rule.snake`);
  if (rule.defaultFaceConfig !== undefined && rule.defaultFaceConfig !== null) {
    requireField(object(rule.defaultFaceConfig), `${field}.rule.defaultFaceConfig`);
  }
}

function validateShelfBusiness(shelf, field) {
  requireField(shelf.businessCode === null ||
    (nonempty(shelf.businessCode) && shelf.businessCode === shelf.businessCode.trim()), `${field}.businessCode`);
  requireField(shelf.faceMode === undefined || SHELF_FACE_MODES.includes(shelf.faceMode), `${field}.faceMode`);
  requireField(shelf.businessCodeScheme === undefined || shelf.businessCodeScheme === STRUCTURED_BUSINESS_SCHEME,
    `${field}.businessCodeScheme`);
  if (shelf.businessCodeScheme === STRUCTURED_BUSINESS_SCHEME) {
    requireField(isStructuredShelfBusiness(shelf), `${field}.businessCode`, '结构化业务编号须为 9 位数字。');
    if (shelf.lifecycle === 'active') {
      const { error } = describeShelfBusinessCodes(shelf);
      requireField(!error, `${field}.businessCode`, error);
    }
  }
}

function validateShelf(shelf, field) {
  requireField(object(shelf), field);
  for (const key of ['id', 'displayCode']) requireField(nonempty(shelf[key]), `${field}.${key}`);
  requireField(Array.isArray(shelf.cornersGrid) && shelf.cornersGrid.length === 4 &&
    [...shelf.cornersGrid].every(pair), `${field}.cornersGrid`);
  requireField(shelf.axis === 0 || shelf.axis === 1, `${field}.axis`);
  requireField(nullableId(shelf.regionId), `${field}.regionId`);
  requireField(shelf.faceConfig === null || object(shelf.faceConfig), `${field}.faceConfig`);
  requireField(shelf.rackNumber == null ||
    (nonnegativeInt(shelf.rackNumber) && shelf.rackNumber > 0), `${field}.rackNumber`);
  const { startColumn, columnAligned } = shelf.faceConfig ?? {};
  requireField(startColumn === undefined ||
    (nonnegativeInt(startColumn) && startColumn > 0), `${field}.faceConfig.startColumn`);
  requireField(columnAligned === undefined || typeof columnAligned === 'boolean',
    `${field}.faceConfig.columnAligned`);
  requireField(['pending', 'reviewed'].includes(shelf.reviewState), `${field}.reviewState`);
  requireField(object(shelf.source), `${field}.source`);
  requireField(['active', 'deleted', 'merged'].includes(shelf.lifecycle), `${field}.lifecycle`);
  validateShelfBusiness(shelf, field);
  if (shelf.lifecycle === 'merged') {
    requireField(nonempty(shelf.mergedIntoId) && shelf.mergedIntoId !== shelf.id, `${field}.mergedIntoId`);
  }
}

function addUnique(seen, value, field) {
  requireField(!seen.has(value), field, '值重复。');
  seen.add(value);
}

export function validateAuxiliary(item, field = 'auxiliary') {
  requireField(object(item), field);
  for (const key of ['id', 'displayCode']) requireField(nonempty(item[key]), `${field}.${key}`);
  requireField(['point', 'line', 'rect', 'circle'].includes(item.kind), `${field}.kind`);
  switch (item.kind) {
    case 'point':
      requireField(pair(item.pointGrid), `${field}.pointGrid`);
      break;
    case 'line':
      requireField(pair(item.startGrid), `${field}.startGrid`);
      requireField(pair(item.endGrid), `${field}.endGrid`);
      requireField(item.startGrid.some((value, axis) => value !== item.endGrid[axis]), `${field}.endGrid`, '线段端点不能重合。');
      break;
    case 'rect':
      requireField(Array.isArray(item.cornersGrid) && item.cornersGrid.length === 4 &&
        Array.from(item.cornersGrid).every(pair), `${field}.cornersGrid`);
      break;
    case 'circle':
      requireField(pair(item.centerGrid), `${field}.centerGrid`);
      requireField(Number.isFinite(item.radiusM) && item.radiusM > 0, `${field}.radiusM`);
      break;
  }
  return item;
}

function validateAuxiliaries(items) {
  if (items === undefined) return;
  requireField(Array.isArray(items), 'snapshot.auxiliaries');
  const ids = new Set(), codes = new Set();
  for (const [i, item] of items.entries()) {
    const field = `snapshot.auxiliaries[${i}]`;
    validateAuxiliary(item, field);
    addUnique(ids, item.id, `${field}.id`);
    addUnique(codes, item.displayCode, `${field}.displayCode`);
  }
}

function validateRegionContinuations(regions, membersByRegion) {
  const graph = resolveRegionContinuationGraph(regions.slice().sort((a, b) => a.order - b.order).map(region => ({
    ...region.rule, id: region.id, prefix: region.prefix, shelfIds: membersByRegion.get(region.id),
  })));
  requireField(graph.ok, 'snapshot.regions', graph.error);
}

/** Validate the v1 snapshot structure and current object references, leaving geometry rules to annotations. */
export function validateSnapshot(snapshot) {
  requireField(object(snapshot) && snapshot.schemaVersion === 1, 'snapshot.schemaVersion');
  requireField(nonempty(snapshot.detectorVersion), 'snapshot.detectorVersion');
  requireField(Array.isArray(snapshot.candidateBaseline), 'snapshot.candidateBaseline');
  requireField(Array.isArray(snapshot.regions), 'snapshot.regions');
  requireField(Array.isArray(snapshot.shelves), 'snapshot.shelves');
  requireField(object(snapshot.numberingCounters) && Object.values(snapshot.numberingCounters).every(nonnegativeInt),
    'snapshot.numberingCounters');

  const regionIds = new Set();
  const membersByRegion = new Map();
  const regionCodes = new Set();
  const regionPrefixes = new Set();
  for (const [i, region] of snapshot.regions.entries()) {
    const field = `snapshot.regions[${i}]`;
    validateRegion(region, field);
    addUnique(regionIds, region.id, `${field}.id`);
    addUnique(regionCodes, region.displayCode, `${field}.displayCode`);
    addUnique(regionPrefixes, region.prefix, `${field}.prefix`);
    membersByRegion.set(region.id, []);
  }

  const shelfIds = new Set();
  const activeDisplayCodes = new Set();
  for (const [i, shelf] of snapshot.shelves.entries()) {
    const field = `snapshot.shelves[${i}]`;
    validateShelf(shelf, field);
    addUnique(shelfIds, shelf.id, `${field}.id`);
    requireField(shelf.regionId === null || regionIds.has(shelf.regionId), `${field}.regionId`, '关联区域不存在。');
    if (shelf.lifecycle !== 'active') continue;
    membersByRegion.get(shelf.regionId)?.push(shelf.id);
    addUnique(activeDisplayCodes, shelf.displayCode, `${field}.displayCode`);
  }
  const [conflict] = findBusinessCodeConflicts(snapshot.shelves);
  if (conflict) {
    const index = snapshot.shelves.findIndex(shelf => shelf.id === conflict.shelfIds[1]);
    requireField(false, `snapshot.shelves[${index}].businessCode`, conflict.message);
  }
  for (const [i, shelf] of snapshot.shelves.entries()) {
    if (shelf.lifecycle === 'merged') {
      requireField(shelfIds.has(shelf.mergedIntoId), `snapshot.shelves[${i}].mergedIntoId`, '合并目标不存在。');
    }
  }
  validateRegionContinuations(snapshot.regions, membersByRegion);
  validateAuxiliaries(snapshot.auxiliaries);
  return snapshot;
}
