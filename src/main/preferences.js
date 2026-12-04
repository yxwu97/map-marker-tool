import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { AppError, ERROR_CODES } from '../shared/contracts/index.js';

const defaultLayout = { leftCollapsed: false, rightWidth: 322 };
const defaultView = { colorScheme: 'engineering', flipX: false, flipY: true, rotation: 0 };
const colorSchemes = ['engineering', 'standard', 'inverted', 'raw'];

function invalid() {
  return new AppError(ERROR_CODES.INVALID_ARGUMENT, '显示偏好参数无效。');
}

function viewOf(value = {}) {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw invalid();
  const {
    colorScheme = 'engineering', flipX = false, flipY = true, rotation = 0, scale, panX, panY,
  } = value;
  if (!colorSchemes.includes(colorScheme) || typeof flipX !== 'boolean' || typeof flipY !== 'boolean' ||
      !Number.isSafeInteger(rotation) || rotation % 90 !== 0 ||
      (scale !== undefined && (!Number.isFinite(scale) || scale <= 0)) ||
      [panX, panY].some(coordinate => coordinate !== undefined && !Number.isFinite(coordinate))) throw invalid();
  return {
    colorScheme, flipX, flipY, rotation: ((rotation % 360) + 360) % 360,
    ...(scale === undefined ? {} : { scale }),
    ...(panX === undefined ? {} : { panX }),
    ...(panY === undefined ? {} : { panY }),
  };
}

const layoutOf = value => {
  if (typeof value.leftCollapsed !== 'boolean' || !Number.isSafeInteger(value.rightWidth) ||
      value.rightWidth < 200 || value.rightWidth > 800) throw invalid();
  return { leftCollapsed: value.leftCollapsed, rightWidth: value.rightWidth };
};

export async function createPreferences(file) {
  const defaults = { recent: [], layouts: {}, views: {} };
  let state = defaults;
  try {
    const value = JSON.parse(await readFile(file, 'utf8'));
    if (Array.isArray(value.recent) && value.layouts && value.views) state = value;
  } catch {
    // An absent or damaged local preference file must not block access to project data.
  }
  let tail = Promise.resolve();

  function update(change) {
    const operation = tail.then(async () => {
      const next = structuredClone(state);
      change(next);
      const temporary = file + '.' + randomUUID() + '.tmp';
      try {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
        await rename(temporary, file);
        state = next;
      } catch {
        throw new AppError(ERROR_CODES.IO_ERROR, '无法保存本机偏好，请检查应用数据目录。', { retryable: true });
      } finally {
        await rm(temporary, { force: true }).catch(() => {});
      }
    });
    tail = operation.catch(() => {});
    return operation;
  }

  function listRecent() {
    return state.recent.map(({ recentId, name, fileName }) => ({ recentId, name, fileName }));
  }

  function findRecent(recentId) {
    return state.recent.find(item => item.recentId === recentId);
  }

  function remember({ path, name, fileName }) {
    return update(next => {
      const recentId = next.recent.find(item => item.path === path)?.recentId ?? randomUUID();
      next.recent = [{ recentId, path, name, fileName }, ...next.recent.filter(item => item.path !== path)].slice(0, 20);
    });
  }

  function viewKey(projectPath, mapId, versionId) {
    return JSON.stringify([projectPath, mapId, versionId]);
  }

  function get(projectPath = '', mapId, versionId) {
    let layout = defaultLayout;
    let view = defaultView;
    try { layout = layoutOf(state.layouts[projectPath] ?? defaultLayout); } catch { /* recover local default */ }
    try { view = viewOf(state.views[viewKey(projectPath, mapId, versionId)]); } catch { /* recover local default */ }
    return { layout: { ...layout }, view: { ...view } };
  }

  function setLayout(projectPath, values) {
    const layout = layoutOf(values);
    return update(next => { next.layouts[projectPath] = layout; }).then(() => layout);
  }

  function setView(projectPath, mapId, versionId, values) {
    const view = viewOf(values);
    return update(next => { next.views[viewKey(projectPath, mapId, versionId)] = view; }).then(() => view);
  }

  return { listRecent, findRecent, remember, get, setLayout, setView };
}
