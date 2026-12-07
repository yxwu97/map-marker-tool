import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const outputDir = join(root, 'data/benchmarks');
const sampleMap = fileURLToPath(new URL('../../stmc-map/二楼20261112.stcmx', import.meta.url));
const elapsed = started => Math.round((performance.now() - started) * 100) / 100;

function ok(reply) {
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.value;
}

async function waitFor(predicate, label) {
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    const value = await predicate();
    if (value) return value;
    await sleep(25);
  }
  throw new Error('超时：' + label);
}

function stcm(width, height, raster) {
  const fields = { dimension_width: width, dimension_height: height,
    origin_x: 0, origin_y: 0, resolution_x: 0.05, resolution_y: 0.05, floor: 2 };
  const records = Object.entries(fields).map(([key, value]) => {
    const label = Buffer.from(key);
    const data = Buffer.from(String(value));
    const record = Buffer.alloc(4 + label.length + data.length);
    record.writeUInt16LE(label.length);
    label.copy(record, 2);
    record.writeUInt16LE(data.length, 2 + label.length);
    data.copy(record, 4 + label.length);
    return record;
  });
  return Buffer.concat([Buffer.from('STCM'), ...records,
    Buffer.from('vnd.slamtec.map-layer/vnd.grid-map+binary\0explore'), raster]);
}

async function createFixtures(directory) {
  const { parseMap, readGrid } = await import('../src/shared/map/index.js');
  const bytes = await readFile(sampleMap);
  const parse = parseMap(bytes);
  const original = readGrid(bytes, parse);
  const size = 4096;
  const raster = Buffer.alloc(size * size);
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < 4; x++) {
      const baseX = 40 + x * (parse.width + 70);
      const baseY = 40 + y * (parse.height + 80);
      for (let row = 0; row < parse.height; row++) {
        const start = row * parse.width;
        raster.set(original.subarray(start, start + parse.width), (baseY + row) * size + baseX);
      }
    }
  }
  const enlarged = join(directory, '合成 大楼层.stcm');
  const second = join(directory, '切换 对照楼层.stcm');
  await writeFile(enlarged, stcm(size, size, raster));
  await writeFile(second, stcm(128, 96, Buffer.alloc(128 * 96)));
  return { enlarged, second };
}

async function seedHistory(file, mapPath, second, count) {
  const { createProjectService } = await import('../src/worker/project/index.js');
  const { createPublishMethods } = await import('../src/worker/project/publish-service.js');
  const { createToolMethods } = await import('../src/worker/project/tools-service.js');
  const events = new Map();
  const service = createProjectService({
    extensions: { ...createPublishMethods(), ...createToolMethods() },
    emit(event) { if (event.event === 'job.result') events.set(event.jobId, event); },
  });
  const send = async (method, params) => ok(await service.dispatch(method, params));
  const job = async (method, params) => {
    const { jobId } = await send(method, params);
    const result = await waitFor(() => events.get(jobId), method);
    events.delete(jobId);
    return ok(result);
  };
  const change = (method, params) => send(method, { ...params, mutationId: randomUUID() });
  try {
    const { sessionId } = await send('project.create', { path: file, name: '规模验证' });
    const createMap = async (path, name) => {
      const { previewId } = await job('map.prepareImport', { sessionId, path, name });
      return change('map.commitImport', { sessionId, previewId });
    };
    const primary = await createMap(mapPath, '基准楼层');
    const other = await createMap(second, '对照楼层');
    let scope = { sessionId, mapId: primary.mapId, versionId: primary.version.versionId };
    const initial = await send('map.getVersion', scope);
    assert.ok(initial.snapshot.shelves.length > 0);
    const changed = await change('tools.updateCalibration', {
      ...scope, expectedRevision: initial.revision, offsetM: { x: -2, y: 2 },
      mode: 'manualOffset', controlPoints: [], confirmed: true,
    });
    let revision = changed.revision;
    for (let i = 0; i < count; i++) {
      const preview = await job('version.preparePublish', { ...scope, expectedRevision: revision });
      assert.ok(preview.canPublish, JSON.stringify(preview.issues.filter(issue => issue.severity === 'error').slice(0, 10)));
      await change('version.publish', { ...scope, expectedRevision: revision, previewId: preview.previewId,
        note: '规模验证 · ' + (i + 1), warningsConfirmed: true });
      const { version } = await change('version.derive', scope);
      scope = { ...scope, versionId: version.versionId };
      revision = version.revision;
    }
    return { primary: primary.mapId, other: other.mapId, shelves: initial.snapshot.shelves.length,
      width: initial.parse.width, height: initial.parse.height };
  } finally {
    await service.close();
  }
}

async function storedBytes(file) {
  const { openProjectDb } = await import('../src/worker/db/index.js');
  const db = openProjectDb(file, { readOnly: true });
  try {
    const contents = db.prepare(`
      SELECT count(*) AS totalVersions,
        sum(status = 'published') AS publishedVersions,
        sum(length(CAST(snapshot_json AS BLOB))) AS snapshotBytes,
        sum(length(CAST(json_extract(snapshot_json, '$.candidateBaseline') AS BLOB))) AS candidateBaselineBytes,
        sum(coalesce(length(published_csv), 0)) AS publishedCsvBytes
      FROM map_versions
    `).get();
    const { assetBytes } = db.prepare('SELECT sum(byte_length) AS assetBytes FROM map_assets').get();
    const bytes = (await stat(file)).size;
    return {
      bytes, ...contents, assetBytes,
      snapshotRatio: contents.snapshotBytes / bytes,
      candidateBaselineRatio: contents.candidateBaselineBytes / contents.snapshotBytes,
      publishedCsvRatio: contents.publishedCsvBytes / bytes,
    };
  } finally {
    db.close();
  }
}

async function measure(app, desktop, file, sample, expectedPublished, backupDestination, controls, large) {
  const { BrowserWindow } = await import('electron');
  const { openProjectDb } = await import('../src/worker/db/index.js');
  const timings = {};
  let peakWorkingSetKiB = 0;
  const peakByTypeKiB = new Map();
  function sampleMemory() {
    let total = 0;
    for (const process of app.getAppMetrics()) {
      const size = process.memory.workingSetSize;
      total += size;
      peakByTypeKiB.set(process.type, Math.max(size, peakByTypeKiB.get(process.type) ?? 0));
    }
    peakWorkingSetKiB = Math.max(peakWorkingSetKiB, total);
  }
  const sampler = setInterval(sampleMemory, 50);
  sampleMemory();
  const measureTime = async (name, run) => {
    const before = performance.now();
    let value;
    try {
      value = await run();
    } catch (error) {
      throw new Error(name + ' 失败：' + error.message, { cause: error });
    }
    timings[name] = elapsed(before);
    sampleMemory();
    return value;
  };
  try {
    const display = await measureTime('openProjectMs', async () => {
      const windows = new Set(BrowserWindow.getAllWindows());
      await desktop.openLocalFile(file);
      const window = BrowserWindow.getAllWindows().find(item => !windows.has(item));
      assert.ok(window);
      const errors = [];
      window.webContents.on('console-message', event => {
        if (event.level === 'error') errors.push(event.message);
      });
      const js = async (fn, ...args) => {
        try {
          return await window.webContents.executeJavaScript(
            '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', true,
          );
        } catch (error) {
          throw new Error(fn.toString() + '\n' + errors.join('\n'), { cause: error });
        }
      };
      await waitFor(() => js(() => Boolean(document.querySelector('.shelf-row'))), '项目画布加载');
      return { window, js };
    });
    const { js, window } = display;
    const context = () => js(async () => {
      const { workbench } = await import('/renderer/workbench/core/app.js');
      return { ...workbench.draftBase(), count: workbench.context().snapshot.shelves.length };
    });
    const request = (method, params) => js(async (method, params) => {
      const { workbench } = await import('/renderer/workbench/core/app.js');
      return workbench.request(method, params);
    }, method, params).then(ok);
    await js(() => {
      const events = new Map();
      window.mapMarker.job.subscribe(event => {
        if (!events.has(event.jobId)) events.set(event.jobId, []);
        events.get(event.jobId).push(event);
      });
      window.benchmarkEvents = events;
    });
    const events = jobId => js(jobId => window.benchmarkEvents.get(jobId) ?? [], jobId);
    const phase = (jobId, value) => waitFor(async () => (await events(jobId))
      .find(event => event.event === 'job.progress' && event.phase === value), '识别阶段 ' + value);
    const completion = jobId => waitFor(async () => (await events(jobId))
      .find(event => event.event === 'job.result'), '识别完成');
    const recognize = async () => request('tools.prepareRecognition', { ...await context(), range: 'all' });
    const rescan = async () => {
      const { jobId } = await recognize();
      const result = ok(await completion(jobId));
      await request('job.cancel', { sessionId: (await context()).sessionId, previewId: result.previewId });
      return result.rows.length;
    };
    const scope = await context();
    assert.equal(scope.count, sample.shelves);
    const shelf = await js(async () => {
      const { workbench } = await import('/renderer/workbench/core/app.js');
      return workbench.context().snapshot.shelves[0].id;
    });
    const saveDraft = (expectedRevision, code) => request('draft.apply', {
      sessionId: scope.sessionId, mapId: scope.mapId, versionId: scope.versionId,
      expectedRevision, mutationId: randomUUID(), kind: 'shelf.updateBusiness', shelfId: shelf, businessCode: code,
    });
    await measureTime('saveDraftMs', () => saveDraft(scope.expectedRevision, 'BENCH-1'));
    await js(async () => {
      const { workbench } = await import('/renderer/workbench/core/app.js');
      await workbench.refreshVersion();
    });
    const recognitionRows = await measureTime('recognizeAllMs', rescan);
    let overlap;
    let cancellations;
    let rejectedLate;
    if (large) {
      const active = await recognize();
      await phase(active.jobId, 'recognition');
      const queued = await recognize();
      await phase(queued.jobId, 'queued');
      const cancelInput = { sessionId: scope.sessionId };
      await measureTime('cancelQueuedMs', () => request('job.cancel', { ...cancelInput, jobId: queued.jobId }));
      const queuedResult = await completion(queued.jobId);
      assert.equal(queuedResult.code, 'JOB_CANCELLED');
      assert.equal((await events(queued.jobId)).some(event => event.phase === 'recognition'), false);
      await measureTime('cancelRunningMs', () => request('job.cancel', { ...cancelInput, jobId: active.jobId }));
      assert.equal((await completion(active.jobId)).code, 'JOB_CANCELLED');
      cancellations = { queued: queuedResult.code, running: 'JOB_CANCELLED',
        rerunRows: await measureTime('recognitionAfterCancelMs', rescan) };
      assert.equal(cancellations.rerunRows, recognitionRows);

      const overlapping = await recognize();
      await phase(overlapping.jobId, 'recognition');
      const history = await measureTime('historyDuringRecognitionMs',
        () => request('map.listVersions', { sessionId: scope.sessionId, mapId: scope.mapId }));
      assert.equal(history.versions.filter(version => version.status === 'published').length, expectedPublished);
      const originalWindowSize = window.getContentSize();
      await measureTime('windowLayoutDuringRecognitionMs', async () => {
        window.setContentSize(1260, 810);
        await waitFor(() => js(() => innerWidth === 1260 && innerHeight === 810), '大图识别期间的窗口缩放');
      });
      await measureTime('canvasInputDuringRecognitionMs', () => js(async () => {
        const { workbench } = await import('/renderer/workbench/core/app.js');
        const canvas = document.querySelector('#map-canvas');
        const zoomLabel = document.querySelector('#zoom-value');
        const before = workbench.context().view.scale;
        const { x, y } = canvas.getBoundingClientRect();
        canvas.dispatchEvent(new WheelEvent('wheel', { clientX: x + 170, clientY: y + 180,
          deltaY: -120, bubbles: true, cancelable: true }));
        const after = workbench.context().view.scale;
        if (after === before) throw new Error('缩放输入未更新视图');
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (zoomLabel.textContent !== Math.round(after * 100) + '%') throw new Error('缩放比例未更新');
      }));
      const current = await context();
      await measureTime('saveDuringRecognitionMs', () => saveDraft(current.expectedRevision, 'BENCH-2'));
      const stale = await completion(overlapping.jobId);
      assert.equal(stale.code, 'PREVIEW_STALE');
      await js(async () => {
        const { workbench } = await import('/renderer/workbench/core/app.js');
        await workbench.refreshVersion();
      });
      window.setContentSize(...originalWindowSize);
      overlap = { histories: expectedPublished, windowUpdated: true, canvasUpdated: true, result: stale.code };

      controls.hold = true;
      await js(async () => {
        const { workbench } = await import('/renderer/workbench/core/app.js');
        await workbench.run('tool.recognition');
        const button = [...document.querySelectorAll('[data-recognition] button')]
          .find(button => button.textContent.trim() === '运行识别与校验');
        button.click();
      });
      const delivery = await waitFor(() => controls.delivery, '收到实际识别结果并延迟其交付');
      assert.ok(delivery.message.ok);
      await js(() => document.querySelector('[data-panel="maps"]').click());
      assert.equal(await js(() => Boolean(document.querySelector('[data-recognition]'))), true);
      await js(mapId => document.querySelector('[data-map-id="' + mapId + '"]').click(), sample.other);
      await waitFor(() => js(() => document.querySelector('#map-name').textContent === '对照楼层'), '切到另一楼层');
      assert.equal(await js(() => Boolean(document.querySelector('[data-recognition]'))), false);
      const beforeDelivery = await context();
      delivery.forward(delivery.message);
      controls.delivery = undefined;
      await waitFor(async () => (await events(delivery.message.jobId)).some(event => event.event === 'job.result'),
        '真实迟到事件抵达 renderer');
      assert.deepEqual(await context(), beforeDelivery);
      assert.equal(await js(() => Boolean(document.querySelector('[data-recognition], .tool-recognition-results'))), false);
      rejectedLate = { count: 1, matchedSourceMap: delivery.message.mapId === sample.primary };
      assert.ok(rejectedLate.matchedSourceMap);
      await js(mapId => document.querySelector('[data-map-id="' + mapId + '"]').click(), sample.primary);
      await waitFor(() => js(() => document.querySelector('#map-name').textContent === '基准楼层'), '回到基准楼层');
    }
    const png = await measureTime('composePngRoundTripMs', () => js(async () => {
      const { workbench } = await import('/renderer/workbench/core/app.js');
      const { encodeMapPng } = await import('/renderer/canvas/index.js');
      const { parse, grid, snapshot, version, view } = workbench.context();
      const start = performance.now();
      const encoded = await encodeMapPng({ parse, grid, snapshot, view, assetSha256: version.asset.sha256 });
      return { encodeMs: performance.now() - start, width: encoded.width, height: encoded.height,
        bytes: encoded.bytes.byteLength };
    }));
    assert.deepEqual([png.width, png.height], [sample.width, sample.height]);
    const backup = await measureTime('consistentBackupMs', () => js(async () => {
      const { workbench } = await import('/renderer/workbench/core/app.js');
      const picked = await workbench.request('files.pick', { purpose: 'project-backup' });
      return workbench.request('project.backup', { sessionId: workbench.scope().sessionId, token: picked.value.token });
    }).then(ok));
    assert.equal(backup.path, await realpath(backupDestination));
    assert.equal(backup.integrityCheck, 'ok');
    assert.deepEqual(backup.foreignKeyCheck, []);
    const backupDb = openProjectDb(backup.path, { readOnly: true });
    try {
      assert.equal(backupDb.prepare("SELECT count(*) AS n FROM map_versions WHERE status = 'published'").get().n,
        expectedPublished);
    } finally {
      backupDb.close();
    }
    const disk = await storedBytes(file);
    assert.equal(disk.publishedVersions, expectedPublished);
    await js(() => window.mapMarker.window.confirmClose());
    await waitFor(() => window.isDestroyed(), '关闭压测窗口');
    return { width: sample.width, height: sample.height, shelves: sample.shelves, recognitionRows,
      timings, png, disk, onlineBackup: backup.method, peakWorkingSetKiB,
      processPeakKiB: Object.fromEntries(peakByTypeKiB), overlap, cancellations, rejectedLate };
  } finally {
    clearInterval(sampler);
  }
}

async function runBenchmark() {
  const { app, utilityProcess } = await import('electron');
  const { registerAppScheme } = await import('../src/main/app-protocol.js');
  const { startDesktop } = await import('../src/main/desktop.js');
  const directory = process.argv[2];
  assert.ok(directory, '请通过 node scripts/benchmark-scale.mjs 启动');
  const profile = join(directory, 'profile');
  await mkdir(profile);
  app.setPath('userData', profile);
  app.on('window-all-closed', () => {});
  registerAppScheme();
  let desktop;
  const controls = { hold: false, delivery: undefined };
  let backupDestination;
  try {
    await app.whenReady();
    const fixtures = await createFixtures(directory);
    desktop = await startDesktop({
      show: false,
      nativeDialog: { async showSaveDialog() { return { canceled: false, filePath: backupDestination }; } },
      forkWorker() {
        const child = utilityProcess.fork(join(root, 'src/worker/project/utility.js'), [], {
          serviceName: '地图标注规模验证',
        });
        return {
          on(type, listener) {
            child.on(type, message => {
              if (controls.hold && type === 'message' && message.event === 'job.result' &&
                  message.ok && Array.isArray(message.value?.rows)) {
                controls.hold = false;
                controls.delivery = { message, forward: listener };
              } else listener(message);
            });
          },
          postMessage: message => child.postMessage(message),
          kill: () => child.kill(),
        };
      },
    });
    const records = [];
    for (const item of [
      { name: '诸暨二楼原图', input: sampleMap, published: 3 },
      { name: '4096² 合成场地', input: fixtures.enlarged, published: 24 },
    ]) {
      const target = join(directory, item.name + '.mapproject');
      const fixture = await seedHistory(target, item.input, fixtures.second, item.published);
      backupDestination = join(directory, item.name + ' 备份.mapproject');
      records.push({ name: item.name, ...await measure(app, desktop, target, fixture, item.published,
        backupDestination, controls, item.published > 3) });
      console.log(item.name + ' 完成');
    }
    const report = {
      acceptance: 'A10', capturedAt: new Date().toISOString(),
      platform: process.platform, architecture: process.arch, electron: process.versions.electron,
      host: { processor: cpus()[0]?.model, logicalCpus: cpus().length, physicalMemoryBytes: totalmem() },
      memory: '每 50 ms 采样 Electron 应用进程工作集，报告同期合计最大值和各进程类型的单进程峰值。共享页可能重复统计。',
      fixture: '真实诸暨底图及八块分隔平铺形成的 4096 × 4096 合成生产场地，分别包含 3 和 24 个已发布版本，每个项目含两个楼层。',
      threshold: '用于 ADR-02/ADR-03 容量评估。正式上线阈值按现场最大楼层及目标机器配置确认。',
      records,
    };
    await mkdir(outputDir, { recursive: true });
    await writeFile(join(outputDir, 'scale.json'), JSON.stringify(report, null, 2) + '\n');
    const rows = records.map(({ name, width, height, shelves, timings, disk, peakWorkingSetKiB }) =>
      `| ${name} | ${width} × ${height} | ${shelves} | ${disk.publishedVersions} | ${timings.openProjectMs} | ${timings.saveDraftMs} | ${timings.recognizeAllMs} | ${timings.composePngRoundTripMs} | ${timings.consistentBackupMs} | ${(peakWorkingSetKiB / 1024).toFixed(1)} | ${(disk.bytes / 1024 ** 2).toFixed(1)} |`);
    const percent = ratio => (100 * ratio).toFixed(2) + '%';
    const byteRows = records.map(({ name, disk }) =>
      `| ${name} | ${disk.snapshotBytes} | ${percent(disk.snapshotRatio)} | ${disk.candidateBaselineBytes} | ${percent(disk.candidateBaselineRatio)} | ${disk.publishedCsvBytes} | ${percent(disk.publishedCsvRatio)} |`);
    const large = records.at(-1);
    await writeFile(join(outputDir, 'scale.md'), [
      '# A10 规模实测', '', report.fixture, '',
      '| 样本 | 栅格 | 书架 | 发布版 | 打开 ms | 保存 ms | 重检 ms | PNG ms | 备份 ms | 峰值 MiB | 项目 MiB |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      ...rows, '', report.memory, '',
      '| 样本 | 快照字节 | 快照／项目 | 候选基线字节 | 候选基线／快照 | CSV 字节 | CSV／项目 |',
      '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
      ...byteRows, '',
      `合成场地排队取消 ${large.timings.cancelQueuedMs} ms，运行中取消 ${large.timings.cancelRunningMs} ms，重跑返回 ${large.cancellations.rerunRows} 架。识别中查历史、调整窗口、缩放画布和保存草稿均成功。切楼层期间延迟投递的 1 条旧结果未进入新楼层。`,
      '', report.threshold, '',
    ].join('\n'));
    console.log(JSON.stringify(report));
  } finally {
    await desktop?.dispose();
  }
}

if (process.versions.electron && process.type === 'browser') {
  const { app } = await import('electron');
  void runBenchmark().then(() => app.exit(0), error => {
    console.error(error);
    app.exit(1);
  });
} else {
  const electron = createRequire(import.meta.url)('electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const directory = await mkdtemp(join(tmpdir(), '地图标注 规模 '));
  try {
    const child = spawn(electron, [fileURLToPath(import.meta.url), directory], { env, stdio: 'inherit' });
    const [code, signal] = await once(child, 'exit');
    if (signal) console.error('Electron 压测进程异常退出，信号 ' + signal);
    process.exitCode = code ?? 1;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
