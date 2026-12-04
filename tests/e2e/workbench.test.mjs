import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const evidence = join(root, 'data/fidelity-evidence/t15-e2e');
const electron = createRequire(import.meta.url)('electron');
const execute = promisify(execFile);
const reference = 'design/desk-version.pen';
const scenarios = [
  { name: 'shell', label: '工作台盒模型、遮罩、上下文菜单和焦点', boards: ['02', '09', '10', '12', '13', '14', '15', '17', '18', '19', '24'], ids: ['A02', 'A03', 'A04'] },
  { name: 'editing', label: '项目隔离、导入、标注、草稿持久化和恢复', boards: ['01', '06', '11'], ids: ['A02', 'A03', 'A04'] },
  { name: 'tools', label: '显示、栅格、双路坐标校准与可取消识别', boards: ['20', '21', '22', '23'], ids: ['A05', 'A06', 'A10'] },
  { name: 'delivery', label: '更换底图、发布预检、历史派生和四类成果', boards: ['03', '04', '05'], ids: ['A06', 'A07'] },
  { name: 'migration', label: '迁移核对、备份校验与副本重开', boards: ['07', '08'], ids: ['A08', 'A09'] },
];

async function productDigest() {
  const files = [
    ...(await readdir(join(root, 'src'), { recursive: true, withFileTypes: true }))
      .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)),
    join(root, 'package.json'), join(root, 'package-lock.json'), join(root, 'forge.config.cjs'),
  ].sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file.slice(root.length)).update('\0');
    hash.update(await readFile(file)).update('\0');
  }
  return hash.digest('hex');
}

function captureDirectory(scenario, scratch) {
  return scenario.name === 'migration' ? join(scratch, 'evidence') : scratch;
}

async function runScenario(scenario, scratch) {
  const file = fileURLToPath(new URL('./scenarios/' + scenario.name + '.mjs', import.meta.url));
  const args = ['--force-device-scale-factor=1', file];
  const env = { ...process.env, MAP_MARKER_E2E_CAPTURE: scratch };
  delete env.ELECTRON_RUN_AS_NODE;
  const startedAt = new Date().toISOString();
  try {
    const { stdout, stderr } = await execute(electron, args, {
      cwd: root, env, timeout: 60_000, maxBuffer: 2 * 1024 * 1024,
    });
    assert.ok(stdout.trim(), 'Electron 进程没有输出验收结果');
    return { name: scenario.name, label: scenario.label, acceptance: scenario.ids, command: [electron, ...args],
      startedAt, finishedAt: new Date().toISOString(), exitCode: 0, stdout, stderr };
  } catch (error) {
    throw new Error(
      `${scenario.label}\n${error.message}\n${error.stdout ?? ''}\n${error.stderr ?? ''}`,
      { cause: error },
    );
  }
}

test('Electron 实机验收 A02–A09 与画板 01–24', { timeout: 5 * 60_000 }, async t => {
  const scratch = await mkdtemp(join(tmpdir(), '地图标注 E2E '));
  const executions = [];
  const boards = {};
  const measurements = {};
  try {
    const initialDigest = await productDigest();
    for (const scenario of scenarios) {
      await t.test(scenario.label, async () => {
        const folder = join(scratch, scenario.name);
        await mkdir(folder);
        executions.push(await runScenario(scenario, folder));
        const capture = captureDirectory(scenario, folder);
        try {
          measurements[scenario.name] = JSON.parse(await readFile(join(capture, 'capture.json'), 'utf8'));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        for (const board of scenario.boards) {
          const path = join(capture, board + '.png');
          const bytes = await readFile(path);
          assert.deepEqual(bytes.subarray(0, 8), Buffer.from('89504e470d0a1a0a', 'hex'));
          const raster = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
          assert.deepEqual(raster, [1440, 900], '画板 ' + board + ' 的截图尺寸');
          boards[board] = { scenario: scenario.name, path, raster,
            sha256: createHash('sha256').update(bytes).digest('hex') };
        }
      });
    }
    assert.equal(Object.keys(boards).length, 23, '画板 16 以检查清单交付，其余画板需要截图');
    assert.equal(await productDigest(), initialDigest, '执行期间产品源文件发生变化');
    await mkdir(evidence, { recursive: true });
    for (const [board, detail] of Object.entries(boards)) {
      const filename = board + '.png';
      await copyFile(detail.path, join(evidence, filename));
      detail.path = filename;
    }
    await copyFile(join(scratch, 'editing/16.md'), join(evidence, '16.md'));
    await writeFile(join(evidence, 'report.json'), JSON.stringify({
      reference, platform: process.platform, architecture: process.arch, node: process.version,
      referenceViewport: [1440, 900], devicePixelRatio: 1, zoomFactor: 1, sourceSha256: initialDigest,
      boards, measurements, executions,
      comparison: {
        native: '系统窗口控制及系统字体回退由 T16 在目标安装环境复核。',
        dynamic: '项目、楼层和栏内数据来自诸暨原图、可复现的编辑步骤及合成楼层。',
        changes: '设计 1.1 增补按行排号、成组参数、四角小数和双校准路径。',
      },
      remaining: 'A10 见 data/benchmarks，双端安装和换机在 T16 复核。',
    }, null, 2) + '\n');
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
