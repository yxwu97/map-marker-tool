import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, win32 } from 'node:path';
import { AppError, ERROR_CODES } from '../shared/contracts/index.js';
import { MAX_MAP_BYTES } from '../shared/map/index.js';
import { commitExclusiveNewFile, hasReliableFileIdentity, normalizePathKey, renameWithRetry,
  validateWindowsPathBudget } from './win-fs.js';

const purposes = Object.freeze({
  'project-create': { save: true, title: '新建地图标注项目', extensions: ['mapproject'] },
  'project-open': { title: '打开地图标注项目', extensions: ['mapproject'] },
  'map-import': { title: '选择地图底图', extensions: ['stcm', 'stcmx'], maxBytes: MAX_MAP_BYTES },
  'legacy-backup': { title: '选择旧标注备份', extensions: ['json'], maxBytes: 64 * 1024 * 1024 },
  'legacy-csv': { title: '选择历史节点 CSV', extensions: ['csv'], maxBytes: 64 * 1024 * 1024 },
  'project-backup': { save: true, title: '备份地图标注项目', extensions: ['mapproject'] },
  'project-save-as': { save: true, title: '项目另存为', extensions: ['mapproject'] },
  'export-csv': { save: true, title: '导出节点 CSV', extensions: ['csv'] },
  'export-region-json': { save: true, title: '导出区域 JSON', extensions: ['json'] },
  'export-region-png': { save: true, title: '导出区域裁图 PNG', extensions: ['png'] },
  'export-map-png': { save: true, title: '导出整图 PNG', extensions: ['png'] },
});
const tokenLifetime = 30 * 60_000;
const maxTokens = 32;
const maxPngBytes = 136 * 1024 * 1024;
const pngMagic = Buffer.from('89504e470d0a1a0a', 'hex');

export const allowedOutputKinds = Object.freeze({
  'node-csv': 'export-csv', 'region-json': 'export-region-json',
  'region-png': 'export-region-png', 'map-png': 'export-map-png',
});

export function fileDenied(message = '文件授权不存在或已失效，请重新选择文件。') {
  return new AppError(ERROR_CODES.FILE_DENIED, message);
}

export function ioError(error) {
  if (error instanceof AppError) return error;
  if (error.code === 'ENOENT') return new AppError(ERROR_CODES.NOT_FOUND, '找不到所选文件或目录。');
  if (error.code === 'EEXIST') return fileDenied('目标文件已存在，请重新选择保存位置。');
  if (error.code === 'ENAMETOOLONG') {
    return new AppError(ERROR_CODES.INVALID_ARGUMENT, '保存路径层级过深或文件名过长，请选择层级更浅的目录。');
  }
  if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) return fileDenied('所选文件或目录不可访问。');
  const reason = error.code === 'ENOSPC' ? '存储空间不足。' : '请检查选定位置和文件占用情况。';
  return new AppError(ERROR_CODES.IO_ERROR, reason, { retryable: true });
}

async function outputState(path) {
  try {
    const value = await lstat(path, { bigint: true });
    if (!value.isFile()) throw fileDenied('输出位置须为普通文件。');
    return { dev: value.dev, ino: value.ino, size: value.size, mtime: value.mtimeNs };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function sameOutputState(first, second) {
  if (!first || !second) return first === second;
  return Object.keys(first).every(key => first[key] === second[key]);
}

export async function localFileIdentity(filename, create = false, { platform = process.platform } = {}) {
  const absolute = resolve(filename);
  const path = create && !await outputState(absolute)
    ? join(await realpath(dirname(absolute)), basename(absolute))
    : await realpath(absolute);
  const keys = ['path:' + normalizePathKey(path, platform)];
  if (!create || await outputState(path)) {
    const info = await stat(path, { bigint: true });
    if (!info.isFile()) throw fileDenied('请选择普通项目文件。');
    if (hasReliableFileIdentity(info)) keys.push(`file:${info.dev}:${info.ino}`);
  }
  return { path, keys };
}

function safeFilename(value, extension) {
  if (typeof value !== 'string') return undefined;
  const name = basename(win32.basename(value)).replace(/[\u0000-\u001f<>:"|?*]/g, '-').trim();
  if (!name || name === '.' || name === '..') return undefined;
  return extname(name).toLowerCase() === '.' + extension
    ? name
    : name.slice(0, 200) + '.' + extension;
}

/** Host-only capabilities. Every operation rechecks the selecting window's current project. */
export function createFileCapabilities({ dialog, window, scope }) {
  const tokens = new Map();
  const outputs = new Map();

  function prune(entries) {
    const now = Date.now();
    for (const [id, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(id);
    }
    while (entries.size >= maxTokens) entries.delete(entries.keys().next().value);
  }

  async function pick({ purpose, defaultName }) {
    if (!Object.hasOwn(purposes, purpose)) throw fileDenied('文件选择用途未获授权。');
    const entry = purposes[purpose];
    const before = scope();
    const filters = [{ name: entry.title, extensions: entry.extensions }];
    const selected = entry.save
      ? await dialog.showSaveDialog(window, {
        title: entry.title,
        filters,
        defaultPath: safeFilename(defaultName, entry.extensions[0]),
        ...(process.platform === 'linux' ? { properties: ['showOverwriteConfirmation'] } : {}),
      })
      : await dialog.showOpenDialog(window, { title: entry.title, filters, properties: ['openFile'] });
    if (selected.canceled) return null;
    if (window.isDestroyed() || before !== scope()) throw fileDenied('选择文件时项目窗口已切换。');
    const selectedPath = entry.save ? selected.filePath : selected.filePaths[0];
    if (!selectedPath || !entry.extensions.includes(extname(selectedPath).slice(1).toLowerCase())) {
      throw fileDenied('所选文件的扩展名与用途不一致。');
    }
    if (entry.save) validateWindowsPathBudget(selectedPath, { tempSuffixLength: 52 });
    const path = entry.save
      ? join(await realpath(dirname(selectedPath)), basename(selectedPath))
      : await realpath(selectedPath);
    let observed = null;
    if (entry.save) {
      validateWindowsPathBudget(path, { tempSuffixLength: 52 });
      observed = await outputState(path);
    } else {
      const info = await stat(path);
      if (!info.isFile() || (entry.maxBytes && info.size > entry.maxBytes)) {
        throw fileDenied('所选文件类型或大小超出此操作支持的范围。');
      }
    }
    if (window.isDestroyed() || before !== scope()) throw fileDenied('选择文件时项目窗口已切换。');
    prune(tokens);
    const token = randomUUID();
    tokens.set(token, { path, observed, purpose, sessionId: before, expiresAt: Date.now() + tokenLifetime });
    return { token, name: basename(selectedPath) };
  }

  async function take(token, purpose) {
    const value = tokens.get(token);
    if (!value || value.purpose !== purpose || value.sessionId !== scope() || value.expiresAt <= Date.now()) {
      throw fileDenied();
    }
    if (purposes[purpose].save && !sameOutputState(value.observed, await outputState(value.path))) {
      throw fileDenied('选择后目标文件已变化，请重新确认保存位置。');
    }
    return value;
  }

  function rememberOutput(path) {
    prune(outputs);
    const outputId = randomUUID();
    outputs.set(outputId, { path, sessionId: scope(), expiresAt: Date.now() + tokenLifetime });
    return outputId;
  }

  function reveal(outputId) {
    const value = outputs.get(outputId);
    if (!value || value.sessionId !== scope() || value.expiresAt <= Date.now()) throw fileDenied();
    return value.path;
  }

  function clear() {
    tokens.clear();
    outputs.clear();
  }

  return { pick, take, reveal, rememberOutput, clear, release: token => tokens.delete(token) };
}

export function pngBytes(value, { width, height }) {
  if (!(value instanceof Uint8Array) || value.byteLength < 45 || value.byteLength > maxPngBytes) {
    throw fileDenied('PNG 字节为空或超出允许大小。');
  }
  const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (!bytes.subarray(0, 8).equals(pngMagic) || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) {
    throw fileDenied('PNG 类型或像素尺寸与授权导出不一致。');
  }
  return bytes;
}

export async function writeOutputAtomic({ path, observed }, bytes, options = {}) {
  validateWindowsPathBudget(path, { tempSuffixLength: 52, platform: options.platform });
  const temporary = join(dirname(path), '.map-marker-' + randomUUID() + '.tmp');
  let handle;
  const verifyTarget = async () => {
    if (!sameOutputState(observed, await outputState(path))) throw fileDenied('输出目标已变化，请重新选择。');
  };
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;
    if (observed) {
      await renameWithRetry(temporary, path, { ...options, beforeAttempt: verifyTarget });
    } else {
      await verifyTarget();
      await commitExclusiveNewFile(temporary, path, bytes, options);
    }
    return { path, byteLength: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch (error) {
    throw ioError(error);
  } finally {
    await handle?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
  }
}
