import { randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, clipboard, dialog, ipcMain, session, shell, utilityProcess } from 'electron';
import { AppError, ERROR_CODES, errorResult, okResult } from '../shared/contracts/index.js';
import { cropBounds } from '../shared/exports/index.js';
import { validatePngDimensions } from '../renderer/canvas/png.js';
import { isWorkbenchUrl, serveAppScheme, workbenchUrl } from './app-protocol.js';
import {
  allowedOutputKinds, createFileCapabilities, fileDenied, ioError, localFileIdentity, pngBytes, writeOutputAtomic,
} from './files.js';
import { closeChannel, jobChannel, requestChannel, validateRequest, workerMethods } from './ipc-contract.js';
import { createPreferences } from './preferences.js';
import { createProjectHost } from './project-host.js';

const defaultRoot = fileURLToPath(new URL('../', import.meta.url));
const preload = fileURLToPath(new URL('../preload/index.cjs', import.meta.url));
const worker = fileURLToPath(new URL('../worker/project/utility.js', import.meta.url));
const windowsIcon = process.platform === 'win32'
  ? fileURLToPath(new URL('../assets/app-icon.ico', import.meta.url)) : undefined;
const now = () => Date.now();
const exportLifetime = 10 * 60_000;
const localMethods = new Set([
  'files.pick', 'files.release', 'files.reveal',
  'project.current', 'project.recent', 'project.create', 'project.open', 'project.openRecent', 'project.close',
  'preferences.get', 'preferences.setLayout', 'preferences.setView', 'export.prepare', 'export.savePng',
  'clipboard.writeText', 'window.setCloseGuard', 'window.confirmClose',
]);

const invalid = message => new AppError(ERROR_CODES.INVALID_ARGUMENT, message);

/** Assemble the desktop host. Dialog and worker injection keeps tests on real IPC and isolated files. */
export async function startDesktop({
  sourceRoot = defaultRoot,
  nativeDialog = dialog,
  forkWorker = () => utilityProcess.fork(worker, [], { serviceName: '地图标注项目服务' }),
  show = true,
} = {}) {
  const preferences = await createPreferences(join(app.getPath('userData'), 'workspace-preferences.json'));
  const workspaces = new Map();
  const documents = new Map();
  let openTail = Promise.resolve();
  let quitRequestId;
  const stopProtocol = serveAppScheme(sourceRoot);
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const blockDownload = event => event.preventDefault();
  session.defaultSession.on('will-download', blockDownload);

  function serializeOpen(fn) {
    const result = openTail.then(fn);
    openTail = result.catch(() => {});
    return result;
  }

  function unbindDocument(state) {
    for (const key of state.fileKeys) {
      if (documents.get(key) === state) documents.delete(key);
    }
    state.fileKeys = [];
  }

  async function closeProject(state) {
    state.files.clear();
    state.exports.clear();
    const value = await state.host.detach();
    unbindDocument(state);
    return value;
  }

  function rememberAppQuit() {
    quitRequestId = randomUUID();
  }

  function resumeAppQuit() {
    const pendingQuit = quitRequestId;
    if (!pendingQuit) return;
    // A guarded close cancels Electron's first quit attempt. Retry after the approved windows close.
    setImmediate(() => {
      if (quitRequestId === pendingQuit && !workspaces.size) app.quit();
    });
  }

  function newWorkspace() {
    const titleOptions = process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 13, y: 13 } }
      : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#0C1217', symbolColor: '#E9F0F4', height: 40 } };
    const window = new BrowserWindow({
      ...titleOptions, width: 1440, height: 900, useContentSize: true, minWidth: 820, minHeight: 610,
      icon: windowsIcon,
      title: '地图标注', backgroundColor: '#0C1217', show: false,
      webPreferences: {
        preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
        additionalArguments: [`--map-marker-app-version=${app.getVersion()}`],
      },
    });
    const contents = window.webContents;
    const contentsId = contents.id;
    const state = { window, contents, fileKeys: [], exports: new Map(), guard: false, approveClose: false };
    state.host = createProjectHost(forkWorker, value => {
      if (!contents.isDestroyed()) contents.send(jobChannel, value);
    });
    state.files = createFileCapabilities({ dialog: nativeDialog, window, scope: () => state.host.sessionId });
    workspaces.set(contentsId, state);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => {
      if (!isWorkbenchUrl(event.url)) event.preventDefault();
    });
    contents.on('will-frame-navigate', event => {
      if (!event.isMainFrame || !isWorkbenchUrl(event.url)) event.preventDefault();
    });
    window.on('close', event => {
      if (state.approveClose || !state.guard || contents.isDestroyed()) return;
      event.preventDefault();
      contents.send(closeChannel, { sessionId: state.host.sessionId, quitRequestId });
    });
    contents.on('render-process-gone', () => { state.guard = false; });
    window.on('closed', () => {
      workspaces.delete(contentsId);
      state.closed = serializeOpen(() => closeProject(state));
    });
    return state;
  }

  async function load(state) {
    await state.window.loadURL(workbenchUrl);
    if (show) state.window.show();
    return state.window;
  }

  function openHub() {
    const existing = [...workspaces.values()].find(state => !state.host.sessionId && !state.window.isDestroyed());
    if (existing) {
      existing.window.focus();
      return Promise.resolve(existing.window);
    }
    return load(newWorkspace());
  }

  function openDocument({ method, path, name, readOnly, current, requestId }) {
    return serializeOpen(async () => {
      const file = await localFileIdentity(path, method === 'project.create');
      const previous = file.keys.map(key => documents.get(key)).find(state => state && !state.window.isDestroyed());
      if (previous) {
        if (previous.window.isMinimized()) previous.window.restore();
        previous.window.focus();
        return previous === current ? previous.host.current() : { reused: true };
      }
      if (current?.window.isDestroyed()) throw fileDenied('发起文件选择的窗口已关闭。');
      const state = current && !current.host.sessionId ? current : newWorkspace();
      try {
        const value = await state.host.attach(method, file, { ...(name ? { name } : {}), readOnly }, requestId);
        const actual = await localFileIdentity(file.path);
        state.fileKeys = actual.keys;
        for (const key of state.fileKeys) documents.set(key, state);
        state.files.clear();
        if (state !== current) await load(state);
        await preferences.remember({
          path: actual.path, name: value.project.name, fileName: basename(actual.path),
        }).catch(() => {});
        return state === current || !current ? value : { reused: true };
      } catch (error) {
        if (state !== current && !state.window.isDestroyed()) state.window.destroy();
        else if (state.host.sessionId) await closeProject(state);
        throw error;
      }
    });
  }

  function requireCaller(event) {
    const state = workspaces.get(event.sender.id);
    const frame = event.senderFrame;
    if (!state || state.contents !== event.sender || !frame ||
        frame.frameTreeNodeId !== event.sender.mainFrame.frameTreeNodeId || !isWorkbenchUrl(frame.url)) {
      throw fileDenied('当前页面无法使用地图标注接口。');
    }
    return state;
  }

  async function preparePng(state, params, requestId) {
    const { kind, token, regionId, mapId, versionId, sessionId, expectedRevision, view = {} } = params;
    const purpose = allowedOutputKinds[kind];
    if (kind !== 'region-png' && kind !== 'map-png') throw invalid('不支持此 PNG 导出类型。');
    await state.files.take(token, purpose);
    const version = await state.host.send('map.getVersion', { sessionId, mapId, versionId, includeGrid: true }, requestId);
    if (version.status === 'discarded') throw invalid('该草稿已结束。');
    if ((version.status === 'draft' || expectedRevision !== undefined) && version.revision !== expectedRevision) {
      throw new AppError(ERROR_CODES.REVISION_CONFLICT, '草稿已更新，请重新发起导出。', {
        retryable: true, actualRevision: version.revision,
      });
    }
    let dimensions = version.parse;
    if (kind === 'region-png') {
      const region = version.snapshot.regions.find(item => item.id === regionId);
      if (!region) throw invalid('请选择一个有效的区域。');
      dimensions = cropBounds(region.boundaryGrid, version.parse.width, version.parse.height);
    } else {
      const rotation = view.rotation ?? 0;
      if (!Number.isSafeInteger(rotation) || rotation % 90 !== 0) throw invalid('整图旋转角度无效。');
      if (rotation % 180 !== 0) dimensions = { width: version.parse.height, height: version.parse.width };
    }
    validatePngDimensions(dimensions);
    for (const [id, job] of state.exports) if (job.expiresAt <= now()) state.exports.delete(id);
    if (state.exports.size >= 4) state.exports.delete(state.exports.keys().next().value);
    const jobId = randomUUID();
    state.exports.set(jobId, {
      kind, token, sessionId, mapId, versionId, revision: version.revision,
      width: dimensions.width, height: dimensions.height, expiresAt: now() + exportLifetime,
    });
    return { ...version, kind, jobId, ...(regionId ? { regionId } : {}) };
  }

  async function savePng(state, params) {
    const job = state.exports.get(params.jobId);
    state.host.requireBinding(params.sessionId);
    if (!job || job.expiresAt <= now() ||
        !['sessionId', 'mapId', 'versionId', 'revision', 'kind'].every(key => params[key] === job[key])) {
      throw fileDenied('PNG 回传版本或文件授权不匹配，请重新发起导出。');
    }
    if (job.saving) throw fileDenied('该 PNG 正在保存。');
    job.saving = true;
    try {
      const authorized = await state.files.take(job.token, allowedOutputKinds[job.kind]);
      const saved = await writeOutputAtomic(authorized, pngBytes(params.bytes, job));
      state.exports.delete(params.jobId);
      state.files.release(job.token);
      return { ...saved, outputId: state.files.rememberOutput(saved.path) };
    } finally {
      job.saving = false;
    }
  }

  async function sendWorker(state, method, params, requestId) {
    const { token, backupToken, mapToken, csvToken, ...input } = params;
    if (method === 'map.prepareImport' || method === 'map.prepareReplace') {
      const file = await state.files.take(token, 'map-import');
      return state.host.send(method, { ...input, path: file.path }, requestId);
    }
    if (method === 'legacy.prepare') {
      const [backup, map, csv] = await Promise.all([
        state.files.take(backupToken, 'legacy-backup'), state.files.take(mapToken, 'map-import'),
        csvToken ? state.files.take(csvToken, 'legacy-csv') : undefined,
      ]);
      return state.host.send(method, {
        ...input, backupPath: backup.path, mapPath: map.path, ...(csv ? { csvPath: csv.path } : {}),
      }, requestId);
    }
    if (method === 'export.save' || method === 'project.backup') {
      const purpose = method === 'project.backup' ? 'project-backup' : allowedOutputKinds[input.kind];
      if (!['project-backup', 'export-csv', 'export-region-json'].includes(purpose)) throw invalid('此成果类型需要专用导出操作。');
      const save = async () => {
        const file = await state.files.take(token, purpose);
        if (method === 'project.backup') {
          const identity = await localFileIdentity(file.path, true);
          if (identity.keys.some(key => documents.has(key))) throw fileDenied('备份不能覆盖正在打开的项目。');
        }
        const output = await state.host.send(method, {
          ...input, path: file.path, replace: !!file.observed, observed: file.observed,
        }, requestId);
        state.files.release(token);
        return { ...output, outputId: state.files.rememberOutput(file.path) };
      };
      return method === 'project.backup' ? serializeOpen(save) : save();
    }
    return state.host.send(method, input, requestId);
  }

  async function route(state, method, params, requestId) {
    const { sessionId, token, mapId, versionId } = params;
    switch (method) {
      case 'files.pick': return state.files.pick(params);
      case 'files.release': return state.files.release(token);
      case 'files.reveal': shell.showItemInFolder(state.files.reveal(params.outputId)); return true;
      case 'project.current': return state.host.current();
      case 'project.recent': return preferences.listRecent();
      case 'project.create':
      case 'project.open': {
        const file = await state.files.take(token, method === 'project.create' ? 'project-create' : 'project-open');
        return openDocument({ method, path: file.path, name: params.name, readOnly: params.readOnly, current: state, requestId });
      }
      case 'project.openRecent': {
        const entry = preferences.findRecent(params.recentId);
        if (!entry) throw fileDenied('该最近项目已失效，请重新定位。');
        return openDocument({
          method: 'project.open', path: entry.path, readOnly: params.readOnly, current: state, requestId,
        });
      }
      case 'project.close': return serializeOpen(() => {
        state.host.requireBinding(sessionId);
        return closeProject(state);
      });
      case 'preferences.get':
      case 'preferences.setLayout': {
        const path = sessionId ? state.host.requireBinding(sessionId).path : '';
        return method === 'preferences.get' ? preferences.get(path, mapId, versionId) : preferences.setLayout(path, params);
      }
      case 'preferences.setView': {
        const { path } = state.host.requireBinding(sessionId);
        if (!mapId || !versionId) throw invalid('请选择保存显示偏好的版本。');
        return preferences.setView(path, mapId, versionId, params.view);
      }
      case 'export.prepare': return preparePng(state, params, requestId);
      case 'export.savePng': return savePng(state, params);
      case 'clipboard.writeText':
        if (typeof params.text !== 'string' || params.text.length > 32_768) throw invalid('复制内容无效。');
        clipboard.writeText(params.text);
        return true;
      case 'window.setCloseGuard':
        if (typeof params.active !== 'boolean') throw invalid('关闭确认状态无效。');
        state.guard = params.active;
        return true;
      case 'window.confirmClose':
        if (params.quitRequestId !== undefined && params.quitRequestId !== quitRequestId) return false;
        if (params.approved === false) {
          if (params.quitRequestId) quitRequestId = undefined;
          return true;
        }
        state.approveClose = true;
        setImmediate(() => { if (!state.window.isDestroyed()) state.window.close(); });
        return true;
      default: return sendWorker(state, method, params, requestId);
    }
  }

  app.on('before-quit', rememberAppQuit);
  app.on('window-all-closed', resumeAppQuit);
  ipcMain.handle(requestChannel, async (event, method, rawParams) => {
    const requestId = randomUUID();
    try {
      const state = requireCaller(event);
      if (!localMethods.has(method) && !workerMethods.has(method)) throw fileDenied('该接口未获授权。');
      const params = validateRequest(method, rawParams);
      return okResult(requestId, await route(state, method, params, requestId));
    } catch (error) {
      return errorResult(requestId, error instanceof AppError ? error : ioError(error));
    }
  });

  async function dispose() {
    app.removeListener('before-quit', rememberAppQuit);
    app.removeListener('window-all-closed', resumeAppQuit);
    ipcMain.removeHandler(requestChannel);
    session.defaultSession.removeListener('will-download', blockDownload);
    stopProtocol();
    const opened = [...workspaces.values()];
    for (const state of opened) state.window.destroy();
    await Promise.all(opened.map(state => state.closed));
  }

  return {
    openHub, dispose,
    openLocalFile: path => openDocument({ method: 'project.open', path, requestId: randomUUID() }),
  };
}
