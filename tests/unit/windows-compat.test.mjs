import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import * as fs from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { localFileIdentity, writeOutputAtomic } from '../../src/main/files.js';
import { createPreferences } from '../../src/main/preferences.js';
import { createProjectHost } from '../../src/main/project-host.js';
import {
  hasReliableFileIdentity, nativeResolvedPath, resolveCliProjectPath, sameFilePath,
  unlinkVerifiedWithRetry, validateWindowsPathBudget,
} from '../../src/main/win-fs.js';
import { backupProject } from '../../src/worker/db/backup.js';
import { createProjectDb, existingDatabaseUri, openExistingDb, readProject } from '../../src/worker/db/connection.js';

const windows = { platform: 'win32' };
const kept = Buffer.from('keep-original');
const bytes = Buffer.from('完整输出');
const digest = content => createHash('sha256').update(content).digest('hex');
const fail = code => { throw Object.assign(new Error(code), { code }); };

function workspace(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'map-marker-win-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withExistingDb(path, read) {
  const db = openExistingDb(path);
  try { return read(db); }
  finally { db.close(); }
}

test('硬链接不可用时独占导出，保留同名文件并清理写入失败的半成品', async t => {
  const dir = workspace(t);
  const path = join(dir, '导出.csv');
  const output = fsImpl => writeOutputAtomic({ path, observed: null }, bytes, { ...windows, fsImpl });
  let synced = false;
  const result = await output({
    link: () => fail('ENOTSUP'),
    async open(file, flags, mode) {
      assert.equal(file, path);
      assert.equal(flags, 'wx');
      const handle = await open(file, flags, mode);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { await sync(); synced = true; };
      return handle;
    },
  });
  assert.ok(synced);
  assert.deepEqual(fs.readFileSync(path), bytes);
  assert.equal(result.sha256, digest(bytes));
  fs.unlinkSync(path);
  await assert.rejects(output({ link() { fs.writeFileSync(path, kept); fail('ENOTSUP'); } }), { code: 'FILE_DENIED' });
  assert.deepEqual(fs.readFileSync(path), kept);
  fs.unlinkSync(path);
  await assert.rejects(output({
    link: () => fail('ENOTSUP'),
    async open(...args) {
      const handle = await open(...args);
      handle.writeFile = async () => { await handle.write(bytes.subarray(0, 1)); fail('ENOSPC'); };
      return handle;
    },
  }), { code: 'IO_ERROR' });
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('独占备份副本与已校验临时库字节一致，另存为使用最终文件身份', async t => {
  const dir = workspace(t);
  const source = join(dir, '原项目.mapproject');
  const target = join(dir, '副本.mapproject');
  const db = createProjectDb(source, { name: '源项目' });
  try {
    let expected;
    const fsImpl = { linkSync(path) { expected = digest(fs.readFileSync(path)); fail('EPERM'); } };
    for (const projectName of [undefined, '另存项目']) {
      const result = await backupProject(db, target, { ...windows, fsImpl, projectName });
      assert.equal(digest(fs.readFileSync(target)), expected);
      withExistingDb(target, copy => {
        assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
        assert.deepEqual(copy.prepare('PRAGMA foreign_key_check').all(), []);
        assert.equal(readProject(copy).name, projectName ?? '源项目');
      });
      const { dev, ino } = fs.statSync(target, { bigint: true });
      assert.equal(result.fileKey, projectName && 'file:' + dev + ':' + ino);
      fs.unlinkSync(target);
    }
    await assert.rejects(backupProject(db, target, { ...windows,
      fsImpl: { linkSync() { fs.writeFileSync(target, kept); fail('EPERM'); } },
    }), { code: 'FILE_DENIED' });
    assert.deepEqual(fs.readFileSync(target), kept);
    const withoutInode = fn => (...args) => Object.assign(fn(...args), { ino: 0n });
    await backupProject(db, target, { ...windows, replace: true,
      fsImpl: { statSync: withoutInode(fs.statSync), lstatSync: withoutInode(fs.lstatSync) },
    });
    assert.deepEqual(readProject(db), withExistingDb(target, readProject));
    fs.unlinkSync(target);
    await assert.rejects(backupProject(db, target, { ...windows,
      fsImpl: { ...fsImpl, writeSync(fd, data) { fs.writeSync(fd, data.subarray(0, 1)); fail('ENOSPC'); } },
    }), { code: 'IO_ERROR' });
    assert.deepEqual(fs.readdirSync(dir), ['原项目.mapproject']);
    await assert.rejects(backupProject(db, join(dir, '原项目.MAPPROJECT'), windows), { code: 'FILE_DENIED' });
  } finally { db.close(); }
});

test('删除要求可靠文件身份且每次退避后重新核对目标', async t => {
  const path = join(workspace(t), '项目.mapproject');
  fs.writeFileSync(path, bytes);
  const expected = fs.lstatSync(path, { bigint: true });
  const noIdentity = { dev: expected.dev, ino: 0n };
  assert.equal(hasReliableFileIdentity(noIdentity), false);
  await assert.rejects(unlinkVerifiedWithRetry(path, noIdentity, windows), { code: 'FILE_DENIED' });
  assert.deepEqual(fs.readFileSync(path), bytes);
  let attempts = 0;
  await assert.rejects(unlinkVerifiedWithRetry(path, expected, { ...windows,
    unlinkFn() { attempts++; fail('EBUSY'); },
    sleepFn() { fs.renameSync(path, path + '.old'); fs.writeFileSync(path, kept); },
  }), { code: 'FILE_DENIED' });
  assert.equal(attempts, 1);
  assert.deepEqual(fs.readFileSync(path), kept);
});

test('已授权覆盖遇到占用会退避，耗尽或目标变化后保留文件', async t => {
  const dir = workspace(t);
  const path = join(dir, '导出.csv');
  fs.writeFileSync(path, kept);
  const replace = options => {
    const { dev, ino, size, mtimeNs } = fs.lstatSync(path, { bigint: true });
    return writeOutputAtomic({ path, observed: { dev, ino, size, mtime: mtimeNs } }, bytes, { ...windows, ...options });
  };
  const delays = [];
  let attempts = 0;
  const sleepFn = delay => delays.push(delay);
  await replace({ sleepFn, renameFn(from, to) {
    if (++attempts < 3) fail(attempts === 1 ? 'EBUSY' : 'EPERM');
    fs.renameSync(from, to);
  } });
  assert.deepEqual(delays.splice(0), [40, 80]);
  assert.deepEqual(fs.readFileSync(path), bytes);
  fs.writeFileSync(path, kept);
  await assert.rejects(replace({ sleepFn, renameFn: () => fail('EACCES') }),
    { code: 'IO_ERROR', retryable: true, message: /请关闭占用程序/ });
  assert.deepEqual(delays, [40, 80, 120, 160]);
  assert.deepEqual(fs.readFileSync(path), kept);
  await assert.rejects(replace({
    renameFn: () => fail('EBUSY'),
    sleepFn() { fs.renameSync(path, path + '.old'); fs.writeFileSync(path, bytes); },
  }), { code: 'FILE_DENIED' });
  assert.deepEqual(fs.readFileSync(path), bytes);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['导出.csv', '导出.csv.old'].sort());
});

test('关闭项目等待后台真实退出', async t => {
  const path = join(workspace(t), '项目.mapproject');
  fs.writeFileSync(path, bytes);
  const child = new EventEmitter();
  const calls = [];
  child.postMessage = ({ method, requestId }) => {
    calls.push(method);
    child.emit('message', { type: 'result', requestId, ok: true, value: { sessionId: 'worker' } });
  };
  child.kill = () => child.emit('killed');
  const host = createProjectHost(() => child, () => {});
  await host.attach('project.open', { path }, {}, 'open');
  const killed = once(child, 'killed');
  let closed = false;
  const closing = host.detach().then(() => { closed = true; });
  try {
    await killed;
    await setImmediate();
    assert.deepEqual(calls, ['project.open', 'project.close']);
    assert.equal(closed, false);
  } finally {
    child.emit('exit', 0);
    await closing;
  }
  assert.equal(host.sessionId, null);
});

test('Windows 路径判重、偏好与带特殊字符的 SQLite 文件', async t => {
  const dir = workspace(t);
  const path = join(dir, '中文 # %().mapproject');
  createProjectDb(path, { name: '原项目' }).close();
  withExistingDb(path, db => {
    db.prepare('UPDATE projects SET name = ?').run('可写');
    assert.equal(readProject(db).name, '可写');
  });
  const identity = await localFileIdentity(path, false, windows);
  assert.equal(identity.keys[0], 'path:' + win32.resolve(path).toLowerCase());
  const original = 'C:\\Projects\\Map.mapproject';
  const alias = 'c:/projects/MAP.mapproject';
  assert.equal(sameFilePath(original, alias, 'win32'), true);
  const prefs = await createPreferences(join(dir, 'preferences.json'), windows);
  await prefs.remember({ path: original, name: '原项目' });
  const id = prefs.listRecent()[0].recentId;
  await prefs.remember({ path: alias, name: '原项目' });
  assert.deepEqual(prefs.listRecent().map(entry => entry.recentId), [id]);
  const layout = await prefs.setLayout(original, { leftCollapsed: true, rightWidth: 410 });
  const view = await prefs.setView(original, 'floor', 'draft', { rotation: 90, scale: 2 });
  assert.deepEqual(prefs.get(alias, 'floor', 'draft'), { layout, view, ui: { cornerPointsCollapsed: false } });
  const target = 'D:\\Projects\\Copy.mapproject';
  await prefs.copyProjectPreferences(alias, target);
  assert.deepEqual(prefs.get(target.toLowerCase(), 'floor', 'draft'), prefs.get(alias, 'floor', 'draft'));
});

test('Windows 路径预算、启动目录和 SQLite URI 保留路径语义', () => {
  assert.throws(() => validateWindowsPathBudget('C:\\' + 'a'.repeat(250) + '.mapproject', windows),
    { code: 'INVALID_ARGUMENT' });
  assert.equal(nativeResolvedPath('c:/项目/./目录', 'win32'), 'c:\\项目\\目录');
  const relative = '.\\测试 项目.mapproject';
  for (const baseDir of ['C:\\a', 'D:\\b']) {
    const argv = ['electron.exe', 'app', '--squirrel-updated=keep.mapproject', '"' + relative + '"'];
    assert.equal(resolveCliProjectPath(argv, { ...windows, baseDir }), win32.join(baseDir, relative));
  }
  assert.equal(resolveCliProjectPath(['MapMarkerTool.exe', '--squirrel-install'], { ...windows, isPackaged: true }), undefined);
  const encoded = '%E4%B8%AD%E6%96%87%20%23%20%25().mapproject';
  assert.equal(existingDatabaseUri('D:\\中文 # %().mapproject', windows), 'file:///D:/' + encoded + '?mode=rw');
  assert.equal(existingDatabaseUri('\\\\Server\\Share\\中文 # %().mapproject', { ...windows, readOnly: true }),
    'file:////server/Share/' + encoded + '?mode=ro');
});
