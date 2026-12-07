import { createHash } from 'node:crypto';
import {
  chmodSync, closeSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync,
  realpathSync, renameSync, rmSync, statSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import * as sqlite from 'node:sqlite';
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

function checkTarget(source, target, replace, observed) {
  const sourceIdentity = statSync(source, { bigint: true });
  const normalizedTarget = join(realpathSync(dirname(target)), basename(target));
  if (realpathSync(source) === normalizedTarget) {
    throw new AppError(ERROR_CODES.FILE_DENIED, '备份目标必须与源项目文件不同。');
  }
  let targetEntry;
  try {
    targetEntry = lstatSync(target, { bigint: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const changed = '选择后备份目标已变化，请重新确认保存位置。';
  if (!targetEntry) {
    if (observed) throw new AppError(ERROR_CODES.FILE_DENIED, changed);
    return;
  }
  if (observed !== undefined && (!observed || targetEntry.dev !== observed.dev || targetEntry.ino !== observed.ino ||
      targetEntry.size !== observed.size || targetEntry.mtimeNs !== observed.mtime)) {
    throw new AppError(ERROR_CODES.FILE_DENIED, changed);
  }
  if (sourceIdentity.dev === targetEntry.dev && sourceIdentity.ino === targetEntry.ino) {
    throw new AppError(ERROR_CODES.FILE_DENIED, '备份目标与源项目文件指向同一文件。');
  }
  if (!replace || !targetEntry.isFile()) {
    throw new AppError(ERROR_CODES.FILE_DENIED, '备份目标已存在，请选择其他位置。');
  }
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

/**
 * The caller holds its project queue until backup returns. The queue fixes the
 * selected commit boundary while SQLite is writing its consistent copy.
 */
export async function backupProject(db, filename, {
  method = 'auto', replace = false, observed, schemaVersion = SCHEMA_VERSION, projectName,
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
  const source = db.location();
  const selectedMethod = method === 'auto' ? (typeof sqlite.backup === 'function' ? 'backup' : 'vacuum') : method;
  let temporaryDirectory;
  try {
    checkTarget(source, target, replace, observed);
    const expected = projectStateSummary(db, schemaVersion);
    temporaryDirectory = mkdtempSync(join(dirname(target), '.mapproject-backup-'));
    const temporaryPath = join(temporaryDirectory, 'verified.mapproject');
    if (selectedMethod === 'backup') {
      if (typeof sqlite.backup !== 'function') {
        throw new AppError(ERROR_CODES.IO_ERROR, '当前运行时缺少 SQLite 备份接口。');
      }
      await sqlite.backup(db, temporaryPath);
    } else {
      db.prepare('VACUUM INTO ?').run(temporaryPath);
    }
    if (projectName !== undefined) {
      expected.project.name = projectName.trim();
      renameProject(temporaryPath, expected.project.name, schemaVersion);
    }
    const checks = checkCopy(temporaryPath, expected, schemaVersion);
    chmodSync(temporaryPath, 0o600);
    syncFile(temporaryPath);
    const identity = projectName === undefined ? null : statSync(temporaryPath, { bigint: true });
    checkTarget(source, target, replace, observed);
    if (replace) renameSync(temporaryPath, target);
    else linkSync(temporaryPath, target);
    return { path: target, method: selectedMethod, ...checks, summary: expected,
      ...(identity?.ino ? { fileKey: `file:${identity.dev}:${identity.ino}` } : {}) };
  } catch (error) {
    throw mapDatabaseError(error);
  } finally {
    if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
