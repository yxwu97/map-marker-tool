import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  APPLICATION_ID, SCHEMA_VERSION, backupProject, createProjectDb, deleteMapCascade, openProjectDb,
  readProject, rebuildTable, upgradeProject, withTransaction,
} from '../../src/worker/db/index.js';

const timestamp = '2026-12-03T12:00:00.000Z';
const csv = Buffer.from('\ufeffid,display_name,type,group,pose.x,pose.y,pose.yaw\r\n20261203-00001,S001-P1,,,0.000,0.000,0');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), '地图标注 数据库-'));
  const path = name => join(directory, name);
  const source = path('原 项目.mapproject');
  const db = createProjectDb(source, { name: ' 图书馆 ', createdAt: timestamp });
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { db, source, path, directory };
}

function addMap(db, id, currentVersion = null) {
  db.prepare(`
    INSERT INTO maps (id, project_id, name, floor_label, current_published_id, created_at)
    VALUES (?, ?, ?, '2F', ?, ?)
  `).run(id, readProject(db).id, id, currentVersion, timestamp);
}

function addAsset(db) {
  const content = Buffer.from('STCM');
  db.prepare("INSERT INTO map_assets VALUES ('a', ?, ?, 'stcm', ?)")
    .run(hash(content), content.byteLength, content);
}

function addVersion(db, {
  id, mapId = 'm1', versionNo = 1, parentId = null, sourceId = null, status = 'draft', manifestHash = hash(csv),
}) {
  const frozen = status === 'published';
  db.prepare(`
    INSERT INTO map_versions (
      id, map_id, version_no, parent_version_id, asset_id, legacy_source_id,
      source_filename, status, snapshot_json, parse_json, calibration_json, created_at, updated_at,
      published_at, publish_manifest_json, published_csv
    ) VALUES (?, ?, ?, ?, 'a', ?, '二楼.stcm', ?, '{}', '{}', '{}', ?, ?, ?, ?, ?)
  `).run(id, mapId, versionNo, parentId, sourceId, status, timestamp, timestamp,
    frozen ? timestamp : null,
    frozen ? JSON.stringify({ sha256: manifestHash, byteLength: csv.byteLength }) : null,
    frozen ? csv : null);
}

function seeded(db) {
  addAsset(db);
  withTransaction(db, () => {
    // The target doesn't exist when the map row is inserted.
    addMap(db, 'm1', 'v1');
    addVersion(db, { id: 'v1', status: 'published' });
  });
  addVersion(db, { id: 'v2', versionNo: 2, parentId: 'v1' });
  db.exec("INSERT INTO draft_operations VALUES ('v2', 1, 'shelf.create', '{}', '2026-12-03')");
  db.exec("UPDATE map_versions SET operation_cursor = 1 WHERE id = 'v2'");
}

test('项目初始化、文件防覆盖、只读重开和未知格式保护', t => {
  const { db, source, path } = workspace(t);
  assert.equal(readProject(db).name, '图书馆');
  for (const [name, value] of Object.entries({
    application_id: APPLICATION_ID, user_version: SCHEMA_VERSION,
    foreign_keys: 1, busy_timeout: 5000, synchronous: 2, journal_mode: 'delete',
  })) {
    const row = db.prepare(`PRAGMA ${name}`).get();
    assert.equal(Object.values(row)[0], value);
  }
  assert.throws(() => createProjectDb(source, { name: '重复' }), { code: 'FILE_DENIED' });
  const reader = openProjectDb(source, { readOnly: true });
  try {
    assert.equal(readProject(reader).id, readProject(db).id);
    assert.throws(() => withTransaction(reader, () => reader.exec("UPDATE projects SET name = 'Other'")),
      { code: 'READ_ONLY' });
  } finally {
    reader.close();
  }

  const missing = path('缺失.mapproject');
  assert.throws(() => openProjectDb(missing), /无法读写项目文件|找不到项目文件/);
  assert.equal(existsSync(missing), false);
  const unknown = path('未知.mapproject');
  writeFileSync(unknown, 'Keep this unrelated file');
  assert.throws(() => openProjectDb(unknown), /损坏或格式不符/);
  assert.equal(readFileSync(unknown, 'utf8'), 'Keep this unrelated file');
});

test('独立地图外键、跨图复合外键及延迟发布指针在事务中生效', t => {
  const { db } = workspace(t);
  seeded(db);
  assert.equal(db.prepare("SELECT current_published_id FROM maps WHERE id = 'm1'").get().current_published_id, 'v1');
  assert.throws(() => addVersion(db, { id: 'orphan', mapId: 'missing' }), /FOREIGN KEY/);
  addMap(db, 'm2');
  assert.throws(() => addVersion(db, { id: 'foreign-parent', mapId: 'm2', parentId: 'v1' }), /FOREIGN KEY/);
  db.exec("INSERT INTO legacy_imports VALUES ('old', 'm1', 'digest', '{}', '{}', '2026-12-03')");
  assert.throws(() => addVersion(db, { id: 'foreign-source', mapId: 'm2', sourceId: 'old' }), /FOREIGN KEY/);
  assert.throws(() => withTransaction(db, () => {
    db.exec("UPDATE maps SET name = '改名', current_published_id = 'v1' WHERE id = 'm2'");
  }), /FOREIGN KEY/);
  const restored = db.prepare("SELECT name, current_published_id FROM maps WHERE id = 'm2'").get();
  assert.equal(restored.name, 'm2');
  assert.equal(restored.current_published_id, null);
});

test('唯一草稿、发布快照只读及资产长度由数据库保护', t => {
  const { db } = workspace(t);
  seeded(db);
  assert.throws(() => withTransaction(db, () => addVersion(db, { id: 'other', versionNo: 3 })),
    { code: 'DRAFT_EXISTS' });
  assert.throws(() => withTransaction(db, () => db.exec("UPDATE map_versions SET note = '改写' WHERE id = 'v1'")),
    { code: 'READ_ONLY' });
  assert.throws(() => db.exec("DELETE FROM map_versions WHERE id = 'v1'"), /immutable/);
  assert.throws(() => db.exec("INSERT INTO map_assets SELECT 'bad', printf('%064d', 1), 1, format, content FROM map_assets"),
    /CHECK constraint failed/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM map_versions').get().n, 2);
});

test('删除地图级联清理各版本和旧导入，保留共享资产及其发布版保护', t => {
  const { db } = workspace(t);
  seeded(db);
  db.exec("INSERT INTO legacy_imports VALUES ('old', 'm1', 'digest', '{}', '{}', '2026-12-03')");
  addVersion(db, { id: 'v3', versionNo: 3, parentId: 'v1', sourceId: 'old', status: 'published' });
  withTransaction(db, () => {
    addMap(db, 'shared', 'v4');
    addVersion(db, { id: 'v4', mapId: 'shared', status: 'published' });
  });

  assert.throws(() => deleteMapCascade(db, 'm1'), /事务/);
  withTransaction(db, () => deleteMapCascade(db, 'm1'));
  for (const table of ['draft_operations', 'legacy_imports']) {
    assert.equal(db.prepare(`SELECT count(*) AS count FROM ${table}`).get().count, 0);
  }
  assert.deepEqual(db.prepare('SELECT id FROM map_versions').all().map(row => row.id), ['v4']);
  assert.equal(db.prepare('SELECT count(*) AS count FROM map_assets').get().count, 1);
  assert.throws(() => db.exec("DELETE FROM map_versions WHERE id = 'v4'"), /immutable/);
  assert.throws(() => db.exec("UPDATE map_versions SET note = '改写' WHERE id = 'v4'"), /immutable/);
  withTransaction(db, () => deleteMapCascade(db, 'shared'));
  assert.equal(db.prepare('SELECT count(*) AS count FROM map_assets').get().count, 0);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
  assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check), ['ok']);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('删图事务失败回滚已发布记录、父版本指针及暂时移除的触发器', t => {
  const { db } = workspace(t);
  seeded(db);
  db.exec(`CREATE TRIGGER reject_map_delete BEFORE DELETE ON maps
    BEGIN SELECT RAISE(ABORT, 'forced map deletion failure'); END;`);
  assert.throws(() => withTransaction(db, () => deleteMapCascade(db, 'm1')), /forced map deletion failure/);
  assert.equal(db.prepare("SELECT current_published_id FROM maps WHERE id = 'm1'").get().current_published_id, 'v1');
  assert.equal(db.prepare("SELECT parent_version_id FROM map_versions WHERE id = 'v2'").get().parent_version_id, 'v1');
  assert.equal(db.prepare('SELECT count(*) AS count FROM draft_operations').get().count, 1);
  assert.throws(() => db.exec("DELETE FROM map_versions WHERE id = 'v1'"), /immutable/);
  assert.throws(() => db.exec("UPDATE map_versions SET note = '改写' WHERE id = 'v1'"), /immutable/);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('在线备份和 VACUUM INTO 生成通过完整性、外键、项目摘要及冻结 CSV 核对的独立文件', async t => {
  const { db, path, directory } = workspace(t);
  seeded(db);
  for (const method of ['backup', 'vacuum']) {
    const name = `副本 ${method}.mapproject`;
    const result = await backupProject(db, path(name), { method });
    assert.equal(result.method, method);
    assert.equal(result.integrityCheck, 'ok');
    assert.deepEqual(result.foreignKeyCheck, []);
    assert.equal(result.summary.versions.find(row => row.id === 'v2').operation_cursor, 1);
    assert.equal(result.summary.published[0].sha256, hash(csv));
    const copy = openProjectDb(path(name));
    try {
      assert.deepEqual(readProject(copy), readProject(db));
      assert.deepEqual(
        Buffer.from(copy.prepare("SELECT published_csv FROM map_versions WHERE id = 'v1'").get().published_csv),
        csv,
      );
      copy.exec("UPDATE projects SET name = '独立副本'");
    } finally {
      copy.close();
    }
    assert.equal(readProject(db).name, '图书馆');
  }
  assert.equal(readdirSync(directory).some(name => name.startsWith('.mapproject-backup-')), false);
});

test('备份拒绝占用目标或源文件别名，并保留未通过校验的目标原文件', async t => {
  const { db, source, path, directory } = workspace(t);
  seeded(db);
  const existing = path('既有文件.mapproject');
  writeFileSync(existing, 'keep');
  await assert.rejects(backupProject(db, existing), { code: 'FILE_DENIED' });
  const { dev, ino, size, mtimeNs } = lstatSync(existing, { bigint: true });
  writeFileSync(existing, 'changed after file selection');
  await assert.rejects(backupProject(db, existing, {
    replace: true, observed: { dev, ino, size, mtime: mtimeNs },
  }), { code: 'FILE_DENIED' });
  assert.equal(readFileSync(existing, 'utf8'), 'changed after file selection');
  writeFileSync(existing, 'keep');
  await assert.rejects(backupProject(db, source, { replace: true }), { code: 'FILE_DENIED' });
  const alias = path('源文件别名.mapproject');
  linkSync(source, alias);
  await assert.rejects(backupProject(db, alias, { replace: true }), { code: 'FILE_DENIED' });

  addVersion(db, { id: 'damaged', versionNo: 3, status: 'published', manifestHash: 'invalid' });
  await assert.rejects(backupProject(db, existing, { replace: true }), /冻结 CSV 校验失败/);
  assert.equal(readFileSync(existing, 'utf8'), 'keep');
  assert.equal(readdirSync(directory).some(name => name.startsWith('.mapproject-backup-')), false);
});

function rebuildVersions(db) {
  const definition = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'map_versions'").get().sql;
  rebuildTable(db, {
    table: 'map_versions',
    views: ['published_versions'],
    create: target => definition.replace(/^CREATE TABLE map_versions/, `CREATE TABLE ${target}`),
    copy: ({ source, target }) => `INSERT INTO ${target} SELECT * FROM ${source}`,
  });
}

test('循环引用表按 12 步重建并保留旧版副本、视图、索引与冻结规则', async t => {
  const { db, source, path } = workspace(t);
  seeded(db);
  db.exec("CREATE VIEW published_versions AS SELECT id FROM map_versions WHERE status = 'published'");
  db.close();
  const result = await upgradeProject(source, {
    fromVersion: 1,
    toVersion: 2,
    backupPath: path('升级前.mapproject'),
    rebuild: true,
    migrate: dedicated => {
      assert.equal(dedicated.prepare('PRAGMA foreign_keys').get().foreign_keys, 0);
      rebuildVersions(dedicated);
    },
  });
  const before = openProjectDb(result.backupPath);
  const after = new DatabaseSync(source);
  try {
    assert.equal(before.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(after.prepare('PRAGMA user_version').get().user_version, 2);
    assert.deepEqual(after.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(after.prepare('SELECT id FROM published_versions').get().id, 'v1');
    assert.throws(() => addVersion(after, { id: 'other', versionNo: 3 }), /UNIQUE/);
    assert.throws(() => after.exec("UPDATE map_versions SET note = '改写' WHERE id = 'v1'"), /immutable/);
    assert.throws(() => addVersion(after, { id: 'orphan', mapId: 'missing' }), /FOREIGN KEY/);
  } finally {
    before.close();
    after.close();
  }
});

test('升级外键校验失败即回滚并能用旧版打开源文件与备份', async t => {
  const { db, source, path } = workspace(t);
  seeded(db);
  db.close();
  const backupPath = path('失败保留.mapproject');
  let dedicated;
  await assert.rejects(upgradeProject(source, {
    fromVersion: 1,
    toVersion: 2,
    backupPath,
    rebuild: true,
    migrate: connection => {
      dedicated = connection;
      connection.exec("UPDATE map_versions SET map_id = 'missing' WHERE id = 'v2'");
    },
  }), /外键检查失败.*升级前备份/s);
  assert.equal(dedicated.isOpen, false);
  for (const available of [source, backupPath]) {
    const reader = openProjectDb(available);
    try {
      assert.equal(reader.prepare('PRAGMA user_version').get().user_version, 1);
      assert.equal(reader.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
      assert.equal(reader.prepare("SELECT map_id FROM map_versions WHERE id = 'v2'").get().map_id, 'm1');
    } finally {
      reader.close();
    }
  }
});
