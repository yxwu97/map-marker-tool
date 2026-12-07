import { createHash } from 'node:crypto';
import { chmodSync, closeSync, fsyncSync, lstatSync, mkdtempSync, openSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import * as sqlite from 'node:sqlite';
import { commitExclusiveNewFileSync, hasReliableFileIdentity, renameSyncWithRetry, sameFilePath,
  sameReliableFile, validateWindowsPathBudget } from '../../main/win-fs.js';
import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { inspectProjectIdentity, mapDatabaseError, openExistingDb, withTransaction } from './connection.js';
import { SCHEMA_VERSION } from './schema.js';

export function projectStateSummary(db, schemaVersion = SCHEMA_VERSION) {
  const identity = inspectProjectIdentity(db, schemaVersion);
  const maps = db.prepare(`
    SELECT id, project_id, name, floor_label, current_published_id, next_version_no, created_at
    FROM maps ORDER BY id
  `).all();
  const versions = db.prepare(`
    SELECT id, map_id, version_no, parent_version_id, asset_id, legacy_source_id,
      status, revision, operation_cursor, updated_at, published_at
    FROM map_versions ORDER BY map_id, version_no
  `).all();
  const published = [];
  const frozen = db.prepare(`
    SELECT id, publish_manifest_json, published_csv
    FROM map_versions WHERE status = 'published' ORDER BY id
  `);
  for (const { id, publish_manifest_json: manifestJson, published_csv: bytes } of frozen.iterate()) {
    const manifest = JSON.parse(manifestJson ?? 'null');
    const sha256 = bytes && createHash('sha256').update(bytes).digest('hex');
    if (!bytes || !manifest || sha256 !== manifest.sha256 || bytes.byteLength !== manifest.byteLength) {
      throw new AppError(ERROR_CODES.IO_ERROR, `版本 ${id} 的冻结 CSV 校验失败。`);
    }
    published.push({ id, sha256, byteLength: bytes.byteLength, manifestJson });
  }
  return { ...identity, maps, versions, published };
}

export function checkIntegrity(db) {
  const integrityCheck = db.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check);
  if (integrityCheck.length !== 1 || integrityCheck[0] !== 'ok') {
    throw new AppError(ERROR_CODES.IO_ERROR, '项目完整性检查失败。');
  }
  const foreignKeyCheck = db.prepare('PRAGMA foreign_key_check').all();
  if (foreignKeyCheck.length) {
    throw new AppError(ERROR_CODES.IO_ERROR, '项目外键检查失败。');
  }
  return { integrityCheck: integrityCheck[0], foreignKeyCheck };
}

function checkTarget(source, target, replace, observed, { platform, fsImpl }) {
  const { statSync: stat = statSync, lstatSync: lstat = lstatSync, realpathSync: realpath = realpathSync } = fsImpl ?? {};
  const sourceIdentity = stat(source, { bigint: true });
  const normalizedTarget = join(realpath(dirname(target)), basename(target));
  if (sameFilePath(realpath(source), normalizedTarget, platform)) {
    throw new AppError(ERROR_CODES.FILE_DENIED, '备份目标必须与源项目文件不同。');
  }
  let targetEntry;
  try {
    targetEntry = lstat(target, { bigint: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const changed = '选择后备份目标已变化，请重新确认保存位置。';
  if (!targetEntry) {
    if (observed) throw new AppError(ERROR_CODES.FILE_DENIED, changed);
    return null;
  }
  if (observed !== undefined && (!observed || targetEntry.dev !== observed.dev || targetEntry.ino !== observed.ino ||
      targetEntry.size !== observed.size || targetEntry.mtimeNs !== observed.mtime)) {
    throw new AppError(ERROR_CODES.FILE_DENIED, changed);
  }
  if (sameReliableFile(sourceIdentity, targetEntry)) {
    throw new AppError(ERROR_CODES.FILE_DENIED, '备份目标与源项目文件指向同一文件。');
  }
  if (!replace || !targetEntry.isFile()) {
    throw new AppError(ERROR_CODES.FILE_DENIED, '备份目标已存在，请选择其他位置。');
  }
  return { dev: targetEntry.dev, ino: targetEntry.ino, size: targetEntry.size, mtime: targetEntry.mtimeNs };
}

function syncFile(path) {
  const fd = openSync(path, 'r+');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function renameProject(path, name, schemaVersion) {
  const copy = openExistingDb(path, { schemaVersion });
  try {
    withTransaction(copy, () => {
      copy.prepare('UPDATE projects SET name = ? WHERE singleton = 1').run(name);
    });
  } finally {
    copy.close();
  }
}

function checkCopy(path, expected, schemaVersion) {
  const copy = openExistingDb(path, { readOnly: true, schemaVersion });
  try {
    const checks = checkIntegrity(copy);
    if (JSON.stringify(expected) !== JSON.stringify(projectStateSummary(copy, schemaVersion))) {
      throw new AppError(ERROR_CODES.IO_ERROR, '备份副本与所选提交状态不一致。');
    }
    return checks;
  } finally {
    copy.close();
  }
}

async function copyDatabase(db, path, method) {
  if (method === 'backup') {
    if (typeof sqlite.backup !== 'function') {
      throw new AppError(ERROR_CODES.IO_ERROR, '当前运行时缺少 SQLite 备份接口。');
    }
    await sqlite.backup(db, path);
  } else {
    db.prepare('VACUUM INTO ?').run(path);
  }
}

async function commitCopy(source, target, temporaryPath, replace, observed, options) {
  const verifyTarget = () => checkTarget(source, target, replace, observed, options);
  if (replace) {
    await renameSyncWithRetry(temporaryPath, target, { ...options, beforeAttempt: verifyTarget });
    return;
  }
  verifyTarget();
  return commitExclusiveNewFileSync(temporaryPath, target, options);
}

/**
 * The caller holds its project queue until backup returns. The queue fixes the
 * selected commit boundary while SQLite is writing its consistent copy.
 */
export async function backupProject(db, filename, {
  method = 'auto', replace = false, observed, schemaVersion = SCHEMA_VERSION, projectName, ...options
} = {}) {
  if (!['auto', 'backup', 'vacuum'].includes(method)) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '备份方式无效。');
  }
  if (db.isTransaction || !db.location()) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '一致备份需要已提交的本地项目文件。');
  }
  if (projectName !== undefined && (typeof projectName !== 'string' || !projectName.trim())) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '请输入另存项目的名称。');
  }
  const target = resolve(filename);
  validateWindowsPathBudget(target, { tempSuffixLength: 48, platform: options.platform });
  const source = db.location();
  const selectedMethod = method === 'auto' ? (typeof sqlite.backup === 'function' ? 'backup' : 'vacuum') : method;
  let temporaryDirectory;
  try {
    const initial = checkTarget(source, target, replace, observed, options);
    const expected = projectStateSummary(db, schemaVersion);
    temporaryDirectory = mkdtempSync(join(dirname(target), '.mapproject-backup-'));
    const temporaryPath = join(temporaryDirectory, 'verified.mapproject');
    await copyDatabase(db, temporaryPath, selectedMethod);
    if (projectName !== undefined) {
      expected.project.name = projectName.trim();
      renameProject(temporaryPath, expected.project.name, schemaVersion);
    }
    const checks = checkCopy(temporaryPath, expected, schemaVersion);
    chmodSync(temporaryPath, 0o600);
    syncFile(temporaryPath);
    const committed = await commitCopy(source, target, temporaryPath, replace, observed ?? initial, options);
    const stat = options.fsImpl?.statSync ?? statSync;
    const identity = projectName === undefined ? null : committed ?? stat(target, { bigint: true });
    return { path: target, method: selectedMethod, ...checks, summary: expected,
      ...(hasReliableFileIdentity(identity) ? { fileKey: `file:${identity.dev}:${identity.ino}` } : {}) };
  } catch (error) {
    throw mapDatabaseError(error);
  } finally {
    if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
