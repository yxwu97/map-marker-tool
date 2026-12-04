import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const [command, ...args] = process.argv.slice(2);
if (command !== 'package' && command !== 'make') throw new Error('构建命令必须是 package 或 make。');

function run(program, arguments_) {
  const result = spawnSync(program, arguments_, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${program} 退出：${result.status ?? result.signal}`);
}

const forge = 'node_modules/@electron-forge/cli/dist/electron-forge.js';
const reusePackage = command === 'make' && args.some(arg => ['--from-package', '--skip-package'].includes(arg));
const versioned = !reusePackage && !args.some(arg => ['--help', '-h', '--version', '-V'].includes(arg));
if (!versioned) {
  run(process.execPath, [forge, command, ...args]);
} else {
  mkdirSync('out', { recursive: true });
  const lock = 'out/.versioned-build';
  mkdirSync(lock);
  try {
    const files = ['package.json', 'package-lock.json'].map(path => ({ path, content: readFileSync(path) }));
    const { version } = JSON.parse(files[0].content);
    if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
      throw new Error(`版本号必须采用 x.x.x 格式，当前值为 ${version}。`);
    }
    try {
      const npm = process.env.npm_execpath;
      if (!npm) throw new Error('请从 npm run package 或 npm run make 运行构建。');
      run(process.execPath, [npm, 'version', 'patch', '--no-git-tag-version', '--ignore-scripts']);
      run(process.execPath, [forge, command, ...args]);
    } catch (error) {
      for (const { path, content } of files) writeFileSync(path, content);
      throw error;
    }
  } finally {
    rmdirSync(lock);
  }
}
