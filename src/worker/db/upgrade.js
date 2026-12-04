import { randomUUID } from 'node:crypto';
import { AppError, ERROR_CODES } from '../../shared/contracts/index.js';
import { backupProject, checkIntegrity, projectStateSummary } from './backup.js';
import { openExistingDb, withTransaction } from './connection.js';

const quoteIdentifier = name => '"' + name.replaceAll('"', '""') + '"';
const foreignKeysOn = db => db.prepare('PRAGMA foreign_keys').get().foreign_keys === 1;

/**
 * Run the table replacement inside a dedicated upgrade transaction. The caller
 * supplies the new schema and column mapping and lists views that read the table.
 */
export function rebuildTable(db, { table, create, copy, views = [] }) {
  if (!db.isTransaction || foreignKeysOn(db)) {
    throw new Error('重建表须在关闭外键的升级事务中执行。');
  }
  const objects = db.prepare(`
    SELECT sql FROM sqlite_schema WHERE tbl_name = ?
      AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY type, name
  `).all(table);
  const readView = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'view' AND name = ?");
  const viewDefinitions = views.map(name => {
    const definition = readView.get(name);
    if (!definition) throw new Error(`升级找不到视图 ${name}。`);
    return { name, ...definition };
  });
  for (const { name } of viewDefinitions.toReversed()) db.exec(`DROP VIEW ${quoteIdentifier(name)}`);
  const source = quoteIdentifier(table);
  const target = quoteIdentifier(`_new_${table}_${randomUUID()}`);
  db.exec(create(target));
  db.exec(copy({ source, target }));
  db.exec(`DROP TABLE ${source}; ALTER TABLE ${target} RENAME TO ${source}`);
  for (const { sql } of [...objects, ...viewDefinitions]) db.exec(sql);
}

function persistentState(summary) {
  const { schemaVersion, ...state } = summary;
  return JSON.stringify(state);
}

/**
 * Run one registered migration under an exclusive application project session.
 * The caller closes ordinary business connections before invoking this method.
 */
export async function upgradeProject(filename, {
  fromVersion, toVersion, backupPath, rebuild = false, migrate, verify,
} = {}) {
  if (!Number.isSafeInteger(fromVersion) || fromVersion < 1 ||
      !Number.isSafeInteger(toVersion) || toVersion <= fromVersion || toVersion > 0x7fffffff ||
      typeof migrate !== 'function') {
    throw new AppError(ERROR_CODES.INVALID_ARGUMENT, '数据库升级步骤无效。');
  }
  const db = openExistingDb(filename, { schemaVersion: fromVersion });
  let backup;
  try {
    const target = backupPath ?? `${filename}.before-v${toVersion}-${randomUUID()}.mapproject`;
    backup = await backupProject(db, target, { schemaVersion: fromVersion });
    const expectedState = persistentState(backup.summary);
    if (rebuild) {
      db.exec('PRAGMA foreign_keys = OFF');
      if (foreignKeysOn(db)) throw new Error('无法为表重建关闭外键。');
    }
    withTransaction(db, () => {
      const before = projectStateSummary(db, fromVersion);
      if (expectedState !== persistentState(before)) throw new Error('备份后源数据发生变化。');
      const migrationResult = migrate(db);
      if (migrationResult?.then) throw new TypeError('数据库迁移只接受同步函数。');
      checkIntegrity(db);
      const rebuilt = projectStateSummary(db, fromVersion);
      if (expectedState !== persistentState(rebuilt)) {
        throw new Error('重建后的对象关系或冻结 CSV 与升级前不一致。');
      }
      const verification = verify?.(db, { before, after: rebuilt });
      if (verification?.then) throw new TypeError('数据库升级校验只接受同步函数。');
      if (verification === false) throw new Error('升级后的业务数据校验失败。');
      db.exec(`PRAGMA user_version = ${toVersion}`);
    });
    return { fromVersion, toVersion, backupPath: backup.path };
  } catch (error) {
    if (backup) {
      throw new AppError(ERROR_CODES.IO_ERROR, `项目升级失败：${error.message} 升级前备份：${backup.path}`);
    }
    throw error;
  } finally {
    try {
      db.exec('PRAGMA foreign_keys = ON');
      if (!foreignKeysOn(db)) throw new Error('无法恢复项目外键检查。');
    } finally {
      db.close();
    }
  }
}
