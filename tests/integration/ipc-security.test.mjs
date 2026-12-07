import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { validateRequest } from '../../src/main/ipc-contract.js';
import { writeOutputAtomic } from '../../src/main/files.js';

const require = createRequire(import.meta.url);
const execute = promisify(execFile);
const file = name => new URL(name, import.meta.url);

test('传输边界拒绝渲染器磁盘路径、非有限数值和通用二进制载荷', () => {
  assert.throws(() => validateRequest('map.prepareImport', { path: '/tmp/file.stcm' }), { code: 'FILE_DENIED' });
  assert.throws(() => validateRequest('project.backup', { result: { targetPath: 'D:\\file.mapproject' } }), {
    code: 'FILE_DENIED',
  });
  assert.throws(() => validateRequest('project.backup', { observed: null }), { code: 'FILE_DENIED' });
  assert.throws(() => validateRequest('project.saveAs', { sessionId: 'session', token: 'token', path: '/tmp/其他.mapproject' }),
    { code: 'FILE_DENIED' });
  assert.throws(() => validateRequest('project.saveAs', { sessionId: 'session' }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => validateRequest('tools.updateCalibration', { offsetM: { x: Infinity, y: 0 } }), {
    code: 'INVALID_ARGUMENT',
  });
  assert.throws(() => validateRequest('map.list', { bytes: new Uint8Array(1) }), { code: 'INVALID_ARGUMENT' });
  for (const method of ['project.create', 'project.removeRecent', 'project.revealRecent', 'preferences.pickProjectDir']) {
    assert.throws(() => validateRequest(method, { recentId: 'known', name: '测试', path: '/tmp/外部.mapproject' }),
      { code: 'FILE_DENIED' });
  }
  assert.throws(() => validateRequest('project.removeRecent', { recentId: 'known', deleteFile: 1 }),
    { code: 'INVALID_ARGUMENT' });
  assert.throws(() => validateRequest('preferences.setUi', { cornerPointsCollapsed: 'true' }),
    { code: 'INVALID_ARGUMENT' });
});

test('原子输出保留意外出现的目标文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), '地图标注 输出保护 '));
  try {
    const path = join(dir, '楼层 输出.png');
    await writeFile(path, 'previous');
    await assert.rejects(writeOutputAtomic({ path, observed: null }, Buffer.from('replacement')), {
      code: 'FILE_DENIED',
    });
    assert.equal(await readFile(path, 'utf8'), 'previous');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function stcmFixture() {
  const fields = { dimension_width: 64, dimension_height: 48, origin_x: 1, origin_y: 2,
    resolution_x: 0.05, resolution_y: 0.05, floor: 2 };
  const records = Object.entries(fields).map(([name, value]) => {
    const label = Buffer.from(name);
    const payload = Buffer.from(String(value));
    const field = Buffer.alloc(4 + label.length + payload.length);
    field.writeUInt16LE(label.length);
    label.copy(field, 2);
    field.writeUInt16LE(payload.length, label.length + 2);
    payload.copy(field, label.length + 4);
    return field;
  });
  return Buffer.concat([
    Buffer.from('STCM'), ...records, Buffer.from('vnd.slamtec.map-layer/vnd.grid-map+binary\0explore'), Buffer.alloc(64 * 48),
  ]);
}

async function exerciseElectron({
  assert, app, BrowserWindow, utilityProcess, randomUUID, desktopFactory, registerAppScheme,
  workbenchUrl, preloadPath, utilityPath, fixtureRoot, projectPath, backupPath, mapPath, pngPath,
  failedCopyPath, preferencesPath, copyFile, readFile,
}) {
  let desktop;
  let droppedRequest = null;
  let lostReply;
  let workerStarts = 0;
  let deferOpen;
  let failNextCopyOpen = false;
  const openSelections = [mapPath, projectPath, backupPath];
  const saveSelections = [projectPath, pngPath, projectPath, failedCopyPath];
  const nativeDialog = {
    async showOpenDialog() {
      const path = openSelections.shift();
      return path ? { canceled: false, filePaths: [path] } : { canceled: true, filePaths: [] };
    },
    async showSaveDialog() {
      const path = saveSelections.shift();
      return path ? { canceled: false, filePath: path } : { canceled: true, filePath: '' };
    },
  };

  function forkWorker() {
    workerStarts += 1;
    const child = utilityProcess.fork(utilityPath);
    return {
      on(name, listener) {
        child.on(name, message => {
          if (name === 'message' && message.type === 'result' && droppedRequest &&
              message.requestId === droppedRequest && message.ok) {
            droppedRequest = false;
            lostReply = message.value;
            child.kill();
            return;
          }
          listener(message);
        });
      },
      postMessage(message) {
        if (failNextCopyOpen && message.method === 'project.open') {
          failNextCopyOpen = false;
          child.postMessage({ ...message, params: { ...message.params, path: message.params.path + '-missing' } });
          return;
        }
        if (deferOpen && message.method === 'project.open') {
          deferOpen(() => child.postMessage(message));
          deferOpen = undefined;
          return;
        }
        if (droppedRequest === true && message.method === 'draft.apply') droppedRequest = message.requestId;
        child.postMessage(message);
      },
      kill: () => child.kill(),
    };
  }

  const invoke = (browser, name, params = {}) => {
    const [group, call] = name.split('.');
    return browser.webContents.executeJavaScript(
      'window.mapMarker[' + JSON.stringify(group) + '][' + JSON.stringify(call) + '](' + JSON.stringify(params) + ')',
    );
  };
  const valueOf = async response => {
    const result = await response;
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.value;
  };

  async function checkSaveAsFailure(window, scope, shelfId) {
    const saveAs = async () => {
      const { token } = await valueOf(invoke(window, 'files.pick', { purpose: 'project-save-as' }));
      return invoke(window, 'project.saveAs', { sessionId: scope.sessionId, token });
    };
    assert.equal((await saveAs()).code, 'FILE_DENIED');
    failNextCopyOpen = true;
    assert.equal((await saveAs()).code, 'IO_ERROR');
    assert.equal(failNextCopyOpen, false);
    assert.equal((await valueOf(invoke(window, 'project.current'))).sessionId, scope.sessionId);
    const saved = await valueOf(invoke(window, 'draft.apply', {
      ...scope, expectedRevision: 1, mutationId: randomUUID(), kind: 'shelf.updateBusiness',
      shelfId, businessCode: '失败恢复后保存',
    }));
    assert.equal(saved.revision, 2);
    assert.equal((await valueOf(invoke(window, 'map.getVersion', scope))).snapshot.shelves[0].businessCode, '失败恢复后保存');
  }

  registerAppScheme();
  await app.whenReady();
  try {
    desktop = await desktopFactory({ sourceRoot: fixtureRoot, nativeDialog, forkWorker, show: false });
    const window = await desktop.openHub();
    const properties = await window.webContents.executeJavaScript(
      '[typeof require,typeof process,typeof window.mapMarker.project.open,typeof window.mapMarker.invoke]',
    );
    assert.deepEqual(properties, ['undefined', 'undefined', 'function', 'undefined']);
    assert.deepEqual(window.getContentSize(), [1440, 900]);

    const unrelated = new BrowserWindow({ show: false, webPreferences: {
      preload: preloadPath, contextIsolation: true, sandbox: true, nodeIntegration: false,
    } });
    try {
      await unrelated.loadURL(workbenchUrl);
      const denied = await invoke(unrelated, 'project.current');
      assert.equal(denied.code, 'FILE_DENIED');
    } finally {
      unrelated.destroy();
    }

    const forged = await invoke(window, 'project.open', { token: randomUUID() });
    assert.equal(forged.code, 'FILE_DENIED');
    const badRequest = await invoke(window, 'project.open', { path: projectPath });
    assert.equal(badRequest.code, 'FILE_DENIED');
    const location = await valueOf(invoke(window, 'files.pick', { purpose: 'project-create', defaultName: '第一层' }));
    assert.deepEqual(Object.keys(location).sort(), ['name', 'token']);
    assert.equal(location.name, '资源 项目.mapproject');
    const project = await valueOf(invoke(window, 'project.create', { ...location, name: '图书馆 本地项目' }));
    assert.equal(project.project.name, '图书馆 本地项目');
    assert.equal(project.readOnly, false);
    const { sessionId } = project;

    const imported = await window.webContents.executeJavaScript(`(async () => {
      const file = await window.mapMarker.files.pick({purpose:'map-import'});
      if (!file.ok || !file.value) return file;
      return await new Promise(resolve => {
        const stop = window.mapMarker.job.subscribe(event => {
          if (event.event === 'job.result') { stop(); resolve(event); }
        });
        window.mapMarker.map.prepareImport({
          sessionId:${JSON.stringify(sessionId)}, token:file.value.token, name:'馆藏 二楼',
        }).then(result => { if (!result.ok) { stop(); resolve(result); } });
      });
    })()`);
    const preview = await valueOf(Promise.resolve(imported));
    assert.equal(imported.sessionId, sessionId);
    const committed = await valueOf(invoke(window, 'map.commitImport', {
      sessionId, previewId: preview.previewId, mutationId: randomUUID(),
    }));
    const { mapId, version: { versionId } } = committed;
    const scope = { sessionId, mapId, versionId };
    const mutation = {
      ...scope, expectedRevision: 0, mutationId: randomUUID(), kind: 'shelf.create',
      cornersGrid: [[2.125, 8.875], [15.25, 8.875], [15.25, 5.375], [2.125, 5.375]],
    };
    droppedRequest = true;
    const interrupted = await invoke(window, 'draft.apply', mutation);
    assert.equal(interrupted.code, 'WORKER_UNAVAILABLE');
    assert.equal(interrupted.retryable, true);
    assert.equal(lostReply.revision, 1);
    const replay = await valueOf(invoke(window, 'draft.apply', mutation));
    assert.deepEqual(replay, lostReply);
    assert.ok(workerStarts >= 2);
    const version = await valueOf(invoke(window, 'map.getVersion', { ...scope, includeGrid: true }));
    assert.equal(version.snapshot.shelves.length, 1);
    assert.equal(version.revision, 1);
    assert.equal(version.grid.length, 64 * 48);
    assert.deepEqual(version.snapshot.shelves[0].cornersGrid, mutation.cornersGrid);

    await valueOf(invoke(window, 'preferences.setLayout', { sessionId, leftCollapsed: true, rightWidth: 402 }));
    await valueOf(invoke(window, 'preferences.setView', { ...scope, view: { flipX: true, rotation: 90, scale: 0.5 } }));
    const preferences = await valueOf(invoke(window, 'preferences.get', scope));
    assert.equal(preferences.layout.rightWidth, 402);
    assert.equal(preferences.view.rotation, 90);
    const afterPreferences = await valueOf(invoke(window, 'map.getVersion', scope));
    assert.equal(afterPreferences.revision, 1);
    assert.equal(JSON.parse(await readFile(preferencesPath, 'utf8')).recent[0].name, '图书馆 本地项目');

    const output = await valueOf(invoke(window, 'files.pick', { purpose: 'export-map-png' }));
    const exportJob = await valueOf(invoke(window, 'export.prepare', {
      ...scope, expectedRevision: 1, kind: 'map-png', view: { rotation: 90 }, token: output.token,
    }));
    const saveArgs = { ...scope, kind: 'map-png', jobId: exportJob.jobId, revision: 1 };
    const wrongVersion = await invoke(window, 'export.savePng', { ...saveArgs, versionId: randomUUID() });
    assert.equal(wrongVersion.code, 'FILE_DENIED');
    const saved = await valueOf(window.webContents.executeJavaScript(`(async () => {
      const canvas = new OffscreenCanvas(48,64);
      canvas.getContext('2d').fillRect(0,0,1,1);
      const blob = await canvas.convertToBlob({type:'image/png'});
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return window.mapMarker.export.savePng({...${JSON.stringify(saveArgs)}, bytes});
    })()`));
    const png = await readFile(pngPath);
    assert.equal(saved.byteLength, png.length);
    assert.equal(png.readUInt32BE(16), 48);
    assert.equal(png.readUInt32BE(20), 64);
    await checkSaveAsFailure(window, scope, version.snapshot.shelves[0].id);

    const hub = await desktop.openHub();
    assert.notEqual(hub, window);
    const sameFile = await valueOf(invoke(hub, 'files.pick', { purpose: 'project-open' }));
    assert.deepEqual(await valueOf(invoke(hub, 'project.open', sameFile)), { reused: true });
    await assert.rejects(readFile(backupPath), { code: 'ENOENT' });
    const currentRecent = (await valueOf(invoke(window, 'project.recent')))[0];
    const deleteArgs = { recentId: currentRecent.recentId, deleteFile: true };
    assert.equal((await invoke(hub, 'project.removeRecent', deleteArgs)).code, 'FILE_DENIED');
    await valueOf(invoke(window, 'project.close', { sessionId }));
    await copyFile(projectPath, backupPath);
    const workerWaiting = new Promise(resolve => { deferOpen = resolve; });
    const opening = invoke(window, 'project.openRecent', { recentId: currentRecent.recentId });
    const resumeOpen = await workerWaiting;
    const deleting = invoke(hub, 'project.removeRecent', deleteArgs);
    resumeOpen();
    await valueOf(opening);
    assert.equal((await deleting).code, 'FILE_DENIED');
    assert.ok((await readFile(projectPath)).length);
    const newFile = await valueOf(invoke(hub, 'files.pick', { purpose: 'project-open' }));
    const backup = await valueOf(invoke(hub, 'project.open', newFile));
    assert.equal(backup.project.id, project.project.id);
    assert.notEqual(backup.sessionId, sessionId);
    assert.equal(backup.fileName, '项目 副本.mapproject');
  } finally {
    await desktop?.dispose();
  }
}

test('Electron 沙箱校验授权、中文路径、PNG 原子落盘及异常退出对账', { timeout: 55_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), '地图标注 IPC 中文 路径 '));
  try {
    const source = join(directory, 'ui');
    const workbench = join(source, 'renderer', 'workbench');
    const userData = join(directory, 'user-data');
    const projectPath = join(directory, '资源 项目.mapproject');
    const backupPath = join(directory, '项目 副本.mapproject');
    const mapPath = join(directory, '楼层 栅格.stcm');
    const pngPath = join(directory, '楼层 成果.png');
    const failedCopyPath = join(directory, '另存 验证副本.mapproject');
    const entry = join(directory, 'electron-test.mjs');
    await Promise.all([mkdir(workbench, { recursive: true }), mkdir(userData)]);
    await Promise.all([
      writeFile(join(workbench, 'index.html'), '<!doctype html><meta charset="UTF-8"><title>地图标注测试</title>'),
      writeFile(mapPath, stcmFixture()),
    ]);
    const inputs = {
      fixtureRoot: source, projectPath, backupPath, mapPath, pngPath, failedCopyPath,
      userData, preferencesPath: join(userData, 'workspace-preferences.json'),
      utilityPath: fileURLToPath(file('../../src/worker/project/utility.js')),
      preloadPath: fileURLToPath(file('../../src/preload/index.cjs')),
    };
    await writeFile(entry, [
      'import assert from "node:assert/strict";',
      'import { randomUUID } from "node:crypto";',
      'import { copyFile, readFile } from "node:fs/promises";',
      'import { app, BrowserWindow, utilityProcess } from "electron";',
      'import { startDesktop as desktopFactory } from ' + JSON.stringify(file('../../src/main/desktop.js').href) + ';',
      'import { registerAppScheme, workbenchUrl } from ' + JSON.stringify(file('../../src/main/app-protocol.js').href) + ';',
      'const inputs = ' + JSON.stringify(inputs) + ';',
      'app.setPath("userData", inputs.userData);',
      'void (' + exerciseElectron.toString() + ')({ ...inputs, assert, app, BrowserWindow, utilityProcess,',
      'randomUUID, desktopFactory, registerAppScheme, workbenchUrl, copyFile, readFile })',
      '.then(() => { console.log("ELECTRON_IPC_PASS"); app.exit(0); }, error => { console.error(error); app.exit(1); });',
    ].join('\n'));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await execute(require('electron'), [entry], { env, timeout: 45_000, maxBuffer: 2 * 1024 * 1024 });
    assert.match(stdout, /ELECTRON_IPC_PASS/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('macOS 可取消受保护的退出，并在下次确认后结束 Electron 进程', {
  skip: process.platform !== 'darwin',
  timeout: 20_000,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), '地图标注退出测试 '));
  try {
    const entry = join(directory, 'test.mjs');
    const page = join(directory, 'renderer', 'workbench', 'index.html');
    await mkdir(join(directory, 'renderer', 'workbench'), { recursive: true });
    await writeFile(page, '<!doctype html><meta charset="UTF-8"><title>退出测试</title>');
    await writeFile(entry, `
      import assert from 'node:assert/strict';
      import { app } from 'electron';
      import { startDesktop } from ${JSON.stringify(file('../../src/main/desktop.js').href)};
      import { registerAppScheme } from ${JSON.stringify(file('../../src/main/app-protocol.js').href)};

      const directory = ${JSON.stringify(directory)};
      app.setPath('userData', directory);
      registerAppScheme();
      app.on('quit', () => console.log('ELECTRON_QUIT_PASS'));
      void app.whenReady().then(async () => {
        const desktop = await startDesktop({ sourceRoot: directory, show: false });
        const window = await desktop.openHub();
        const contents = window.webContents;
        await contents.executeJavaScript(\`
          window.approveQuit = false;
          window.firstDecision = new Promise(resolve => {
            window.mapMarker.window.onCloseRequested(async ({ quitRequestId }) => {
              const reply = await window.mapMarker.window.confirmClose({ quitRequestId, approved: window.approveQuit });
              resolve({ quitRequestId, reply });
            });
          });
          void 0;
        \`);
        app.quit();
        const { quitRequestId, reply } = await contents.executeJavaScript('window.firstDecision');
        assert.ok(quitRequestId && reply.ok && reply.value);
        assert.equal(window.isDestroyed(), false);
        await contents.executeJavaScript('window.approveQuit = true');
        app.quit();
      }).catch(error => { console.error(error); app.exit(1); });
    `);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout, stderr } = await execute(require('electron'), [entry], { env, timeout: 9_000 });
    assert.match(stdout, /ELECTRON_QUIT_PASS/, stdout + '\n' + stderr);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
