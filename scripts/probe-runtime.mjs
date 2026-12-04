import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, Worker, parentPort, workerData } from 'node:worker_threads';

const entry = fileURLToPath(import.meta.url);
const require = createRequire(import.meta.url);

function checkCopy(DatabaseSync, file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check), ['ok']);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.deepEqual(db.prepare('SELECT value FROM drafts ORDER BY id').all().map(row => row.value), ['初稿', '已发布']);
  } finally {
    db.close();
  }
}

async function probeSqlite(directory, pass) {
  const { DatabaseSync, backup } = await import('node:sqlite');
  const db = new DatabaseSync(join(directory, '楼层 项目.mapproject'));
  try {
    pass('node:sqlite');
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      CREATE TABLE maps (id TEXT PRIMARY KEY);
      CREATE TABLE drafts (
        id INTEGER PRIMARY KEY,
        map_id TEXT NOT NULL REFERENCES maps (id),
        status TEXT NOT NULL,
        value TEXT NOT NULL
      );
      CREATE UNIQUE INDEX one_draft_per_map ON drafts (map_id) WHERE status = 'draft';
      INSERT INTO maps VALUES ('F2');
    `);
    const insert = db.prepare('INSERT INTO drafts (map_id, status, value) VALUES (?, ?, ?)');
    assert.throws(() => insert.run('missing', 'draft', '孤立草稿'), /FOREIGN KEY constraint failed/);
    pass('SQLite foreign keys');
    insert.run('F2', 'draft', '初稿');
    assert.throws(() => insert.run('F2', 'draft', '重复草稿'), /UNIQUE constraint failed/);
    insert.run('F2', 'published', '已发布');
    pass('SQLite partial unique index');

    const backupFile = join(directory, '一致 备份.mapproject');
    await backup(db, backupFile);
    checkCopy(DatabaseSync, backupFile);
    pass('sqlite.backup consistency');

    const vacuumFile = join(directory, '整理 备份.mapproject');
    db.prepare('VACUUM INTO ?').run(vacuumFile);
    checkCopy(DatabaseSync, vacuumFile);
    pass('VACUUM INTO consistency');
  } finally {
    db.close();
  }
}

function receiveWorkerMessage(worker) {
  return new Promise((resolve, reject) => {
    const onExit = code => reject(new Error(`Worker exited before responding (${code})`));
    worker.once('exit', onExit);
    worker.once('error', reject);
    worker.once('message', message => {
      worker.removeListener('exit', onExit);
      worker.removeListener('error', reject);
      resolve(message);
    });
  });
}

async function probeWorker(pass) {
  const busy = new Worker(entry, { workerData: 'busy' });
  try {
    assert.equal(await receiveWorkerMessage(busy), 'working');
  } finally {
    assert.equal(await busy.terminate(), 1);
  }
  pass('worker_threads termination');

  const replacement = new Worker(entry, { workerData: 'replacement' });
  try {
    const exit = once(replacement, 'exit');
    // Settle both promises even if a worker fails before it can post a result.
    const [result, [code]] = await Promise.all([receiveWorkerMessage(replacement), exit]);
    assert.equal(result, 42);
    assert.equal(code, 0);
  } finally {
    await replacement.terminate();
  }
  pass('worker_threads recreation');
}

async function probeUtilityProcess() {
  const port = process.parentPort;
  const directory = await mkdtemp(join(tmpdir(), 'map-marker-probe-'));
  try {
    const pass = name => port.postMessage({ pass: name });
    pass('utilityProcess IPC');
    await probeSqlite(directory, pass);
    await probeWorker(pass);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  port.once('message', ({ data }) => {
    process.exit(data === 'acknowledged' ? 0 : 1);
  });
  port.postMessage({ done: true });
}

async function probeElectron({ app, utilityProcess }) {
  await app.whenReady();
  console.log(`Electron ${process.versions.electron} · Node ${process.versions.node} · ${process.platform}-${process.arch}`);
  const child = utilityProcess.fork(entry, [], { serviceName: 'Map Marker Runtime Probe' });
  await new Promise((resolve, reject) => {
    let done = false;
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('Runtime probe timed out'));
    }, 30_000);

    child.on('message', message => {
      if (message.pass) console.log(`PASS ${message.pass}`);
      if (message.done) {
        done = true;
        child.postMessage('acknowledged');
      }
    });
    child.once('exit', code => {
      clearTimeout(timeout);
      if (code === 0 && done) resolve();
      else reject(new Error(`Runtime probe subprocess exited (${code})`));
    });
  });
}

async function launchElectron() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [entry], { env, stdio: 'inherit' });
  const [code, signal] = await once(child, 'exit');
  if (signal) throw new Error(`Electron exited with signal ${signal}`);
  process.exitCode = code;
}

if (!isMainThread) {
  if (workerData === 'busy') {
    parentPort.postMessage('working');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  } else {
    parentPort.postMessage(6 * 7);
  }
} else if (process.parentPort) {
  try {
    await probeUtilityProcess();
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
} else if (process.type === 'browser') {
  const electron = require('electron');
  // Let Electron finish loading this entry before awaiting its ready event.
  void probeElectron(electron).then(
    () => electron.app.exit(0),
    error => {
      console.error('FAIL', error);
      electron.app.exit(1);
    },
  );
} else {
  try {
    await launchElectron();
  } catch (error) {
    console.error('FAIL', error);
    process.exitCode = 1;
  }
}
