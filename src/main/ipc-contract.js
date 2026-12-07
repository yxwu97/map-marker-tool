import { AppError, ERROR_CODES, validateDraftBase, validateMutation, validateScope } from '../shared/contracts/index.js';
import { parseRegionBusinessCode, SHELF_FACE_MODES, STRUCTURED_BUSINESS_SCHEME } from '../shared/annotations/business-code.js';
import { fileDenied } from './files.js';

export const requestChannel = 'map-marker:request';
export const jobChannel = 'map-marker:job';
export const closeChannel = 'map-marker:close-requested';

export const workerMethods = new Set([
  'map.list', 'map.listVersions', 'map.getVersion', 'map.delete', 'map.prepareImport', 'map.commitImport',
  'map.prepareReplace', 'map.commitReplace', 'map.restoreBeforeReplace', 'draft.preview', 'draft.apply', 'draft.undo',
  'draft.redo', 'draft.discard', 'version.preparePublish', 'version.publish', 'version.derive',
  'tools.prepareAlignment', 'tools.applyAlignment', 'tools.updateCalibration',
  'tools.prepareRecognition', 'tools.applyRecognition', 'export.save', 'legacy.prepare',
  'legacy.commit', 'project.backup', 'project.saveAs', 'job.cancel',
]);

const draftBaseMethods = new Set([
  'draft.preview', 'draft.apply', 'draft.undo', 'draft.redo', 'draft.discard',
  'version.preparePublish', 'version.publish', 'map.restoreBeforeReplace',
]);
const scopeMethods = new Set(['map.getVersion', 'version.derive', 'export.prepare', 'export.save', 'export.savePng']);
const mutationMethods = new Set([
  'map.delete', 'map.commitImport', 'map.commitReplace', 'map.restoreBeforeReplace', 'draft.apply', 'draft.undo', 'draft.redo',
  'draft.discard', 'version.publish', 'version.derive', 'legacy.commit',
]);
const blockedKeys = /^(?:__proto__|constructor|prototype|path|paths|filepaths?|targetpath|sourcepath|backuppath|mappath|csvpath|replace|observed|readfile|writefile)$/i;
const maxString = 1_048_576;
const maxItems = 600_000;
const maxText = 4 * maxString;

function invalid(message = '地图标注请求的参数无效。') {
  return new AppError(ERROR_CODES.INVALID_ARGUMENT, message);
}

function object(value) {
  return value && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const identifier = value => typeof value === 'string' && value.length <= 128 && Boolean(value.trim());
const corners = value => Array.isArray(value) && value.length === 4 &&
  Array.from(value).every(point => Array.isArray(point) && point.length === 2 && Array.from(point).every(Number.isFinite));

function validateShelfCommand(params) {
  const { shelfId, items, side, targetColumn, keepNumbers, mergeAdjacent } = params;
  switch (params.kind) {
    case 'shelf.removeSection':
      if (!identifier(shelfId) || !positiveInteger(targetColumn) ||
          (keepNumbers !== undefined && typeof keepNumbers !== 'boolean')) throw invalid();
      break;
    case 'shelf.padSection':
      if (!identifier(shelfId) || !['before', 'after'].includes(side) ||
          (mergeAdjacent !== undefined && typeof mergeAdjacent !== 'boolean')) throw invalid();
      break;
    case 'shelf.transformGeometry':
    case 'shelf.calibrate':
      if (!Array.isArray(items) || !items.length || !Array.from(items).every(item =>
        object(item) && identifier(item.shelfId) && corners(item.cornersGrid) &&
        (params.kind !== 'shelf.calibrate' || item.columns === undefined || positiveInteger(item.columns)))) throw invalid();
      break;
    case 'shelf.duplicate':
      if (!identifier(shelfId)) throw invalid();
      break;
    case 'shelf.updateBusiness':
    case 'shelf.batchSet':
      if ((params.rackNumber != null && !positiveInteger(params.rackNumber)) ||
          (params.columns !== undefined && !positiveInteger(params.columns)) ||
          (params.startColumn !== undefined && !positiveInteger(params.startColumn)) ||
          (params.faceMode !== undefined && !SHELF_FACE_MODES.includes(params.faceMode)) ||
          (params.businessCodeScheme !== undefined && (params.kind !== 'shelf.updateBusiness' ||
            ![null, STRUCTURED_BUSINESS_SCHEME].includes(params.businessCodeScheme)))) throw invalid();
      break;
    case 'region.updateBusinessCode':
      if (!identifier(params.regionId) ||
          (params.businessCode !== null && !parseRegionBusinessCode(params.businessCode)) ||
          (params.startBusinessRack !== undefined && !positiveInteger(params.startBusinessRack)) ||
          (params.clearShelves !== undefined && typeof params.clearShelves !== 'boolean')) throw invalid();
      break;
  }
}

function validateEditedRecognition({ editedCorners, selectedIds }) {
  if (editedCorners === undefined) return;
  if (!object(editedCorners) || !Array.isArray(selectedIds)) throw invalid();
  const selected = new Set(selectedIds);
  if (Object.entries(editedCorners).some(([id, points]) => !selected.has(id) || !corners(points))) throw invalid();
}

export function validateRequest(method, params) {
  if (!object(params)) throw invalid();
  let totalItems = 0;
  let totalText = 0;

  function scan(value, depth, key) {
    totalItems += 1;
    if (depth > 14 || totalItems > maxItems) throw invalid('请求内容超过允许范围。');
    if (typeof value === 'string') {
      totalText += value.length;
      if (value.length > maxString || totalText > maxText) throw invalid('请求文本超过允许长度。');
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw invalid();
    } else if (Array.isArray(value)) {
      if (value.length > maxItems - totalItems) throw invalid('请求数组超过允许长度。');
      for (const item of value) scan(item, depth + 1);
    } else if (method === 'export.savePng' && depth === 1 && key === 'bytes' && value instanceof Uint8Array) {
      return; // Main validates the bounded PNG byte view against its authorized job.
    } else if (value && typeof value === 'object' && object(value)) {
      for (const [name, item] of Object.entries(value)) {
        if (blockedKeys.test(name)) throw fileDenied('磁盘位置只能通过原生文件对话框授权。');
        if (name.length > 100) throw invalid();
        scan(item, depth + 1, name);
      }
    } else if (value !== null && value !== undefined && typeof value !== 'boolean') {
      throw invalid();
    }
  }

  scan(params, 0);
  for (const key of ['sessionId', 'mapId', 'versionId', 'token', 'mapToken', 'backupToken', 'csvToken',
    'jobId', 'regionId', 'recentId', 'outputId']) {
    const value = params[key];
    if (value !== undefined && value !== null && (typeof value !== 'string' || !value.trim() || value.length > 128)) {
      throw invalid();
    }
  }
  if (params.readOnly !== undefined && typeof params.readOnly !== 'boolean') throw invalid();
  if (params.includeGrid !== undefined && typeof params.includeGrid !== 'boolean') throw invalid();
  if (method === 'preferences.setUi' && typeof params.cornerPointsCollapsed !== 'boolean') throw invalid();
  if (method === 'project.saveAs' && (!identifier(params.sessionId) || !identifier(params.token))) throw invalid();
  if (['project.revealRecent', 'project.removeRecent'].includes(method) && !identifier(params.recentId)) throw invalid();
  if (method === 'project.removeRecent' && params.deleteFile !== undefined && typeof params.deleteFile !== 'boolean') throw invalid();
  if (method === 'project.create' && params.token === undefined &&
      (typeof params.name !== 'string' || !params.name.trim() || params.name.length > 120)) throw invalid('请输入有效的项目名称。');
  if (params.defaultName !== undefined && (typeof params.defaultName !== 'string' || params.defaultName.length > 240)) {
    throw invalid('默认文件名无效。');
  }
  if (draftBaseMethods.has(method)) validateDraftBase(params);
  if (scopeMethods.has(method)) validateScope(params);
  if (mutationMethods.has(method)) validateMutation(params);
  if (method === 'draft.preview' || (method === 'draft.apply' && !identifier(params.previewId))) validateShelfCommand(params);
  if (method === 'tools.applyRecognition') validateEditedRecognition(params);
  return params;
}
