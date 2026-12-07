import { randomUUID } from 'node:crypto';
import { closeSync, openSync, unlinkSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { nativeResolvedPath } from '../../main/win-fs.js';
import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { APPLICATION_ID, INITIAL_SCHEMA, REQUIRED_TABLES, SCHEMA_VERSION } from './schema.js';

export function mapDatabaseError(error) {
  if (error instanceof AppError) return error;

  if (error.code === 'ERR_SQLITE_ERROR') {
    const primary = error.errcode & 0xff;
    if (primary === 5 || primary === 6) {
      return new AppError(ERROR_CODES.DB_BUSY, '项目文件正在使用，请稍后重试。', { retryable: true });
    }
    if (primary === 8) return new AppError(ERROR_CODES.READ_ONLY, '当前项目文件只读。');
    if (/UNIQUE constraint failed: map_versions\.map_id$/.test(error.message)) {
      return new AppError(ERROR_CODES.DRAFT_EXISTS, '当前地图已有一份草稿。');
    }
    if (error.message === 'published version is immutable') {
      return new AppError(ERROR_CODES.READ_ONLY, '已发布版本只读。');
    }
    if (primary === 11 || primary === 26) {
      return new AppError(ERROR_CODES.IO_ERROR, '项目文件损坏或格式不符，请检查原文件或打开备份。');
    }
    if (primary === 10 || primary === 13 || primary === 14) {
      return new AppError(ERROR_CODES.IO_ERROR, '无法读写项目文件，请检查权限、剩余磁盘空间和文件位置。', {
        retryable: true,
      });
    }
  }

  if (error.code === 'ENOENT') return new AppError(ERROR_CODES.NOT_FOUND, '找不到项目文件或其所在目录。');
  if (error.code === 'EEXIST') return new AppError(ERROR_CODES.FILE_DENIED, '目标文件已存在，请选择其他位置。');
  if (error.code === 'ENAMETOOLONG') {
    return new AppError(ERROR_CODES.INVALID_ARGUMENT, '保存路径层级过深或文件名过长，请选择层级更浅的目录。');
  }
  if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) {
    return new AppError(ERROR_CODES.FILE_DENIED, '没有目标位置的访问权限。');
  }
  if (error.code === 'EBUSY') {
    return new AppError(ERROR_CODES.IO_ERROR, '项目文件正被其他程序或云同步盘占用，请关闭占用后重试。', {
      retryable: true,
    });
  }
  if (['ENOSPC', 'EIO'].includes(error.code)) {
    return new AppError(ERROR_CODES.IO_ERROR, '文件被占用或存储不可用，请检查后重试。', { retryable: true });
  }
  return error;
}

export function withTransaction(db, callback) {
  if (db.isTransaction) throw new Error('项目写事务已经开始。');
  try {
    db.exec('BEGIN IMMEDIATE');
    const result = callback(db);
    if (result?.then) throw new TypeError('SQLite 写事务只接受同步回调。');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw mapDatabaseError(error);
  }
}

function configureSession(db) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = FULL;
    PRAGMA recursive_triggers = ON;
  `);
}

export function readProject(db) {
  const rows = db.prepare('SELECT singleton, id, name, created_at FROM projects').all();
  if (rows.length !== 1 || rows[0].singleton !== 1 || !rows[0].id || !rows[0].name) {
    throw new AppError(ERROR_CODES.IO_ERROR, '项目文件缺少有效的项目记录。');
  }
  return { ...rows[0] };
}

export function inspectProjectIdentity(db, expectedVersion = SCHEMA_VERSION) {
  const { application_id: applicationId } = db.prepare('PRAGMA application_id').get();
  if (applicationId !== APPLICATION_ID) {
    throw new AppError(ERROR_CODES.IO_ERROR, '所选文件的格式不是地图标注项目。');
  }
  const { user_version: schemaVersion } = db.prepare('PRAGMA user_version').get();
  if (schemaVersion !== expectedVersion) {
    const message = schemaVersion > expectedVersion
      ? `项目结构版本为 ${schemaVersion}，请使用支持此版本的应用打开。`
      : `项目结构版本为 ${schemaVersion}，请使用相应版本的应用打开或升级。`;
    throw new AppError(ERROR_CODES.IO_ERROR, message);
  }
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
    .all().map(row => row.name));
  if (REQUIRED_TABLES.some(table => !tables.has(table))) {
    throw new AppError(ERROR_CODES.IO_ERROR, '项目数据表不完整，请打开已校验的备份。');
  }
  return { applicationId, schemaVersion, project: readProject(db) };
}

export function existingDatabaseUri(filename, { readOnly = false, platform = process.platform } = {}) {
  const uri = pathToFileURL(nativeResolvedPath(filename, platform), { windows: platform === 'win32' });
  // Keep the UNC host in the filesystem path so SQLite sees an empty URI authority.
  const path = uri.host ? `file:////${uri.host}${uri.pathname}` : uri.href;
  return `${path}?mode=${readOnly ? 'ro' : 'rw'}`;
}

export function openExistingDb(filename, { readOnly = false, schemaVersion = SCHEMA_VERSION } = {}) {
  let db;
  try {
    // SQLite URI mode=rw guarantees a failed open cannot create a new project.
    const uri = existingDatabaseUri(filename, { readOnly });
    db = new DatabaseSync(uri, { readOnly });
    configureSession(db);
    inspectProjectIdentity(db, schemaVersion);
    return db;
  } catch (error) {
    db?.close();
    throw mapDatabaseError(error);
  }
}

export function openProjectDb(filename, { readOnly = false } = {}) {
  return openExistingDb(filename, { readOnly });
}

export function createProjectDb(filename, {
  name, id = randomUUID(), createdAt = new Date().toISOString(),
} = {}) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '请输入项目名称。');
  }
  let db;
  let created = false;
  try {
    const fd = openSync(filename, 'wx', 0o600);
    created = true;
    closeSync(fd);
    db = new DatabaseSync(filename);
    configureSession(db);
    db.exec('PRAGMA journal_mode = DELETE');
    withTransaction(db, () => {
      db.exec(`PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = ${SCHEMA_VERSION}`);
      db.exec(INITIAL_SCHEMA);
      db.prepare('INSERT INTO projects (singleton, id, name, created_at) VALUES (1, ?, ?, ?)')
        .run(id, name.trim(), createdAt);
    });
    return db;
  } catch (error) {
    try { db?.close(); } catch { /* Preserve the original creation error. */ }
    if (created) {
      try { unlinkSync(filename); } catch { /* A Windows file lock may defer cleanup. */ }
    }
    throw mapDatabaseError(error);
  }
}
