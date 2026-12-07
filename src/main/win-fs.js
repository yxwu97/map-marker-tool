import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import { posix, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError, ERROR_CODES } from '../shared/contracts/index.js';

const NON_HARDLINK_CODES = new Set(['EPERM', 'ENOTSUP', 'EXDEV', 'EINVAL', 'ENOSYS']);
const LOCK_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const bigint = { bigint: true };

export function nativeResolvedPath(filePath, platform = process.platform) {
  return (platform === 'win32' ? win32 : posix).resolve(filePath);
}

export function normalizePathKey(filePath, platform = process.platform) {
  const path = nativeResolvedPath(filePath, platform);
  return platform === 'win32' ? path.toLowerCase() : path;
}

export function sameFilePath(first, second, platform = process.platform) {
  return typeof first === 'string' && first.length > 0 && typeof second === 'string' && second.length > 0 &&
    normalizePathKey(first, platform) === normalizePathKey(second, platform);
}

export function hasReliableFileIdentity(entry) {
  return entry?.ino != null && BigInt(entry.ino) > 0n;
}

export function sameReliableFile(first, second) {
  return hasReliableFileIdentity(first) && hasReliableFileIdentity(second) &&
    first.dev != null && second.dev != null &&
    BigInt(first.dev) === BigInt(second.dev) && BigInt(first.ino) === BigInt(second.ino);
}

export function validateWindowsPathBudget(targetPath, { tempSuffixLength = 48, platform = process.platform } = {}) {
  if (platform !== 'win32' || targetPath.startsWith('\\\\?\\')) return;
  const resolved = win32.resolve(targetPath);
  if (resolved.length >= 245 || win32.dirname(resolved).length + 1 + tempSuffixLength >= 259) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '保存路径层级过深或文件名过长，请选择层级更浅的目录后重试。');
  }
}

function exclusiveOpenError(error) {
  if (error.code === 'EEXIST') {
    return new AppError(ERROR_CODES.FILE_DENIED, '目标文件已存在，请重新选择保存位置。');
  }
  if (NON_HARDLINK_CODES.has(error.code)) {
    return new AppError(ERROR_CODES.IO_ERROR, '当前存储位置不支持安全新建文件，请更换至本地磁盘后重试。');
  }
  return error;
}

async function writeExclusive(target, bytes, { open, lstat, unlink }) {
  let handle;
  try {
    handle = await open(target, 'wx', 0o600);
  } catch (error) {
    throw exclusiveOpenError(error);
  }
  let identity;
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    identity = await handle.stat(bigint);
    await handle.close();
    return identity;
  } catch (error) {
    identity ??= await handle.stat(bigint).catch(() => undefined);
    await handle.close().catch(() => {});
    // Keep the original write error and preserve any file that replaced the partial output.
    await unlinkVerifiedWithRetry(target, identity, { lstatFn: lstat, unlinkFn: unlink }).catch(() => {});
    throw error;
  }
}

export async function commitExclusiveNewFile(temporaryPath, targetPath, bytes, { fsImpl } = {}) {
  const operations = { ...fs, ...fsImpl };
  try {
    await operations.link(temporaryPath, targetPath);
  } catch (error) {
    if (!NON_HARDLINK_CODES.has(error.code)) throw error;
    return writeExclusive(targetPath, bytes, operations);
  }
  return operations.stat(targetPath, bigint);
}

function copyContents(sourceFd, targetFd, { readSync, writeSync }) {
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let length;
  while ((length = readSync(sourceFd, buffer, 0, buffer.length, null)) > 0) {
    let offset = 0;
    while (offset < length) {
      const written = writeSync(targetFd, buffer, offset, length - offset, null);
      if (!written) throw new AppError(ERROR_CODES.IO_ERROR, '无法完整写入目标文件，请检查存储位置。');
      offset += written;
    }
  }
}

function closeAfterFailure(fd, closeSync) {
  try { closeSync(fd); } catch { /* Preserve the original write error. */ }
}

function cleanupExclusiveSync(target, fd, { fstatSync, closeSync, lstatSync, unlinkSync }) {
  let identity;
  try { identity = fstatSync(fd, bigint); } catch { /* The output may have already closed. */ }
  closeAfterFailure(fd, closeSync);
  try {
    const current = lstatSync(target, bigint);
    if (current.isFile() && sameReliableFile(identity, current)) unlinkSync(target);
  } catch { /* Preserve the original write error. */ }
}

function copyExclusiveSync(source, target, operations) {
  const { openSync, closeSync, fsyncSync, fstatSync } = operations;
  const sourceFd = openSync(source, 'r');
  try {
    let targetFd;
    try {
      targetFd = openSync(target, 'wx', 0o600);
    } catch (error) {
      throw exclusiveOpenError(error);
    }
    try {
      copyContents(sourceFd, targetFd, operations);
      fsyncSync(targetFd);
      const identity = fstatSync(targetFd, bigint);
      closeSync(targetFd);
      return identity;
    } catch (error) {
      cleanupExclusiveSync(target, targetFd, operations);
      throw error;
    }
  } finally {
    closeAfterFailure(sourceFd, closeSync);
  }
}

export function commitExclusiveNewFileSync(temporaryPath, targetPath, { fsImpl } = {}) {
  const operations = { ...fsSync, ...fsImpl };
  try {
    operations.linkSync(temporaryPath, targetPath);
  } catch (error) {
    if (!NON_HARDLINK_CODES.has(error.code)) throw error;
    return copyExclusiveSync(temporaryPath, targetPath, operations);
  }
  return operations.statSync(targetPath, bigint);
}

async function retryWindowsLock(operation, {
  platform = process.platform, retries = 4, baseDelayMs = 40, sleepFn = delay,
  beforeAttempt, occupiedError = false,
}) {
  for (let attempt = 0; ; attempt++) {
    if (beforeAttempt) await beforeAttempt();
    try {
      return await operation();
    } catch (error) {
      if (platform !== 'win32' || !LOCK_RETRY_CODES.has(error.code)) throw error;
      if (attempt >= retries) {
        if (!occupiedError) throw error;
        throw new AppError(ERROR_CODES.IO_ERROR,
          '目标文件正被其他程序（如 WPS / Excel）占用或无写入权限，请关闭占用程序后重试。',
          { retryable: true });
      }
      await sleepFn(baseDelayMs * (attempt + 1));
    }
  }
}

export function renameWithRetry(from, to, { renameFn = fs.rename, ...options } = {}) {
  return retryWindowsLock(() => renameFn(from, to), { occupiedError: true, ...options });
}

export function renameSyncWithRetry(from, to, { renameFn = fsSync.renameSync, ...options } = {}) {
  return renameWithRetry(from, to, { renameFn, ...options });
}

export async function unlinkVerifiedWithRetry(targetPath, expectedEntry, {
  lstatFn = fs.lstat, unlinkFn = fs.unlink, ...options
} = {}) {
  if (!hasReliableFileIdentity(expectedEntry)) {
    throw new AppError(ERROR_CODES.FILE_DENIED, '当前存储介质无法确认文件唯一身份，为防止误删已保留磁盘文件。');
  }
  await retryWindowsLock(async () => {
    try {
      const current = await lstatFn(targetPath, bigint);
      if (!current.isFile() || !sameReliableFile(expectedEntry, current)) {
        throw new AppError(ERROR_CODES.FILE_DENIED, '删除前目标文件已被替换，已中止磁盘删除。');
      }
      await unlinkFn(targetPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }, options);
}

function cliProjectArgument(value, pathApi) {
  if (typeof value !== 'string') return undefined;
  const candidate = value.replace(/^(['"])(.*)\1$/, '$2');
  if (!candidate.startsWith('-') && pathApi.extname(candidate).toLowerCase() === '.mapproject') return candidate;
}

export function resolveCliProjectPath(argv, {
  baseDir = process.cwd(), isPackaged = false, platform = process.platform,
} = {}) {
  if (!Array.isArray(argv)) return undefined;
  const pathApi = platform === 'win32' ? win32 : posix;
  const start = (isPackaged || cliProjectArgument(argv[1], pathApi)) ? 1 : 2;
  for (let index = start; index < argv.length; index++) {
    const candidate = cliProjectArgument(argv[index], pathApi);
    if (candidate) return pathApi.resolve(baseDir || '.', candidate);
  }
}
