import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { AppError, ERROR_CODES } from '../shared/contracts/index.js';

const defaultLayout = {
  leftCollapsed: false, rightWidth: 322, showCornerNumbers: true, showCornerCoordinates: false,
  showAuxiliaries: true,
};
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

function layoutOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const {
    leftCollapsed, rightWidth, showCornerNumbers = defaultLayout.showCornerNumbers,
    showCornerCoordinates = defaultLayout.showCornerCoordinates, showAuxiliaries = defaultLayout.showAuxiliaries,
  } = value;
  if (typeof leftCollapsed !== 'boolean' || !Number.isSafeInteger(rightWidth) || rightWidth < 200 || rightWidth > 800 ||
      [showCornerNumbers, showCornerCoordinates, showAuxiliaries].some(value => typeof value !== 'boolean')) throw invalid();
  return { leftCollapsed, rightWidth, showCornerNumbers, showCornerCoordinates, showAuxiliaries };
}

function projectDirectory(value) {
  return typeof value === 'string' && value.trim() && !value.includes('\0') && isAbsolute(value);
}

export async function createPreferences(file, { defaultProjectDir } = {}) {
  const defaults = {
    recent: [], layouts: {}, views: {}, defaultProjectDir,
    ui: { cornerPointsCollapsed: false },
  };
  let state = defaults;
  try {
    const value = JSON.parse(await readFile(file, 'utf8'));
    if (Array.isArray(value.recent) && value.layouts && value.views) {
      state = {
        ...value,
        defaultProjectDir: projectDirectory(value.defaultProjectDir) ? value.defaultProjectDir : defaultProjectDir,
        ui: { cornerPointsCollapsed: value.ui?.cornerPointsCollapsed === true },
      };
    }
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
    return state.recent.map(({ recentId, name, fileName, path, openedAt }) => ({
      recentId, name, fileName, location: typeof path === 'string' ? dirname(path) : '', openedAt: openedAt ?? null,
    }));
  }

  function findRecent(recentId) {
    return state.recent.find(item => item.recentId === recentId);
  }

  function remember({ path, name, fileName, fileKey, openedAt = new Date().toISOString() }) {
    return update(next => {
      const recentId = next.recent.find(item => item.path === path)?.recentId ?? randomUUID();
      next.recent = [{ recentId, path, name, fileName, fileKey, openedAt },
        ...next.recent.filter(item => item.path !== path)].slice(0, 20);
    });
  }

  function removeRecent(recentId) {
    return update(next => { next.recent = next.recent.filter(item => item.recentId !== recentId); });
  }

  function getSettings() {
    return { defaultProjectDir: state.defaultProjectDir, ...state.ui };
  }

  function setDefaultProjectDir(path) {
    if (!projectDirectory(path)) throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '请选择有效的项目保存目录。');
    return update(next => { next.defaultProjectDir = path; }).then(getSettings);
  }

  function setUiPreferences({ cornerPointsCollapsed }) {
    if (typeof cornerPointsCollapsed !== 'boolean') throw invalid();
    return update(next => { next.ui.cornerPointsCollapsed = cornerPointsCollapsed; }).then(getSettings);
  }

  function viewKey(projectPath, mapId, versionId) {
    return JSON.stringify([projectPath, mapId, versionId]);
  }

  function get(projectPath = '', mapId, versionId) {
    let layout = defaultLayout;
    let view = defaultView;
    try { layout = layoutOf(state.layouts[projectPath] ?? defaultLayout); } catch { /* recover local default */ }
    try { view = viewOf(state.views[viewKey(projectPath, mapId, versionId)]); } catch { /* recover local default */ }
    return { layout: { ...layout }, view: { ...view }, ui: { ...state.ui } };
  }

  function setLayout(projectPath, values) {
    const layout = layoutOf(values);
    return update(next => { next.layouts[projectPath] = layout; }).then(() => layout);
  }

  function setView(projectPath, mapId, versionId, values) {
    const view = viewOf(values);
    return update(next => { next.views[viewKey(projectPath, mapId, versionId)] = view; }).then(() => view);
  }

  function copyProjectPreferences(sourcePath, targetPath) {
    return update(next => {
      if (Object.hasOwn(next.layouts, sourcePath)) next.layouts[targetPath] = structuredClone(next.layouts[sourcePath]);
      else delete next.layouts[targetPath];
      const copied = [];
      for (const [key, view] of Object.entries(next.views)) {
        let parts;
        try { parts = JSON.parse(key); } catch { continue; }
        if (!Array.isArray(parts) || parts.length !== 3) continue;
        const [projectPath, mapId, versionId] = parts;
        if (projectPath === targetPath) delete next.views[key];
        if (projectPath === sourcePath) copied.push([viewKey(targetPath, mapId, versionId), structuredClone(view)]);
      }
      for (const [key, view] of copied) next.views[key] = view;
    });
  }

  return {
    listRecent, findRecent, remember, removeRecent, getSettings, setDefaultProjectDir, setUiPreferences,
    get, setLayout, setView, copyProjectPreferences,
  };
}
