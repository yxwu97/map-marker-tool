# 地图标注桌面版 Windows 跨平台代码加固与交付基线（1.0.11）开发计划

2026-12-07 · 方案 01 · 基线版本 `1.0.10`（目标发布版本 `1.0.11`）。配对上游文档：[Windows环境核算清单](../design/地图标注桌面版Windows环境核算清单.md) · [核算清单审核报告](../design/review/地图标注桌面版Windows环境核算清单审核报告-20261207.md) · [编码规则](../code_rule.md) · [开发指南](../AGENTS.md) · [StackPilot 托管说明](../README.md#stackpilot-托管macos-arm64) · [T16 安装包验收记录](../data/t16-evidence/验收记录.md)。

## 1. 目标、范围与上游核算清单对齐

### 1.1 本轮目标与两阶段交付边界

本计划承接经审核修订定稿的 [地图标注桌面版Windows环境核算清单.md](../design/地图标注桌面版Windows环境核算清单.md)，完成**阶段 1（编译前跨平台代码加固、故障注入自动化验证与 `1.0.11` 托管基线交付）**，并为**阶段 2（Windows x64 构建机同版本 `1.0.11` 原生打包及干净断网 Windows 10/11 真机验收）**提供锁定源码提交与交接规程：

1. **非 NTFS 介质防覆盖独占新建落盘与另存为身份重取（`PF-03`）**：针对 FAT32 / exFAT U 盘及部分 SMB 共享不支持硬链接（`link` / `linkSync` 抛出 `EPERM`、`ENOTSUP`、`EXDEV`、`EINVAL`、`ENOSYS`）的问题，在严禁回退 `rename`（避免 `MOVEFILE_REPLACE_EXISTING` 静默覆盖并发创建的未授权同名文件）的前提下，回退至内核级独占新建 `open(target, 'wx', 0o600)` 写入 + `fsync` + 描述符级 `fstat`；遇 `EEXIST` 原子拒绝并完整保留原文件内容，写入中途异常仅清理本次独占创建的半成品；项目【另存为…】在最终提交完成后基于落盘目标取得 `fileKey`（`ino > 0n`），确保与 `attachSavedCopy` 文件身份核验严格一致。
2. **Windows 路径大小写归一化、`ino === 0n` 场景分离与路径预算保护（`PF-01`、`PF-02`、`PF-04`、`PF-05`）**：统一提取 Windows 大小写不敏感路径归一化与比对原语，打通文件授权、偏好存储、另存为和备份源目比对；将 `ino === 0n` 严格拆分为两类策略——备份 `checkTarget` 仅在 `ino > 0n` 时走 `dev:ino` 同文件判重（避免两个不同文件 `0n === 0n` 误拦），而最近项目物理删除 `deleteRecentFile` 强制要求可靠文件身份（`ino > 0n` 的 `dev:ino`），身份不可确认时拒绝删盘、仅允许移除最近记录；前置校验 Windows `MAX_PATH` 目标与临时文件路径长度预算，并补齐 Windows 特殊字符与 UNC 路径转 SQLite `file://` URI 的测试覆盖。
3. **Windows 原子覆盖退避重试、SQLite 句柄彻底释放与删除重试复核（`FL-01`、`FL-02`）**：对已授权覆盖分支的原子 `rename` / `renameSync` 增加 `win32` 短退避重试（遇 `EPERM`、`EBUSY`、`EACCES` 重试 4 次：`40/80/120/160ms`），耗尽后清理 `.tmp` 临时文件并返回明确占用提示；升级 `worker-client.js` 与 `project-host.js` 使 `host.detach()` 等待后台 `utilityProcess` 真正退出并释放 OS 文件句柄；对 `deleteRecentFile` 的删除退避重试强制在每次 `unlink` / `rm` 前重新 `lstat` 复核 `dev:ino` 未被替换。
4. **首次与二次启动命令行路径解析加固（`IL-02`）**：跳过可执行程序、开发态入口脚本与 `-*` / `--*`（含 `--squirrel-*`）标志参数；首次启动以 `process.cwd()` 为解析基准，`second-instance` 事件读取回调第 3 个参数 `workingDirectory` 为解析基准，精准支持不同工作目录下传入同名相对路径 `.mapproject`。
5. **Windows 无边框标题栏避让、隐藏默认菜单栏与平台快捷键文案（`UI-01`、`UI-02`、`UI-03`、`OS-01`、`OS-02`）**：非 `darwin` 平台移除 Electron 默认英文菜单栏（按 `Alt` 不弹出），通过预加载只读暴露 `platform`；`win32` 模式下收窄 `#titlebar` 左侧红绿灯空白至 `16px` 并以 `env(titlebar-area-x)` + `156px` 安全下限避让右上角系统控制按钮，搜索框与命令面板展示 `Ctrl+K` / `Ctrl+S` / `Ctrl+Z` / `Ctrl+Y`（macOS 端保持原像素布局与 `⌘` 文案零变化）；规范化 `showItemInFolder` 原生路径与离线手册打开错误反馈。
6. **离线用户手册 Windows 专题、`1.0.11` 版本记录与托管发布（`BP-05`、`AGENTS.md`）**：同步更新 `docs/user-manual.html`（补充 Windows 安装与 SmartScreen 指引、双平台快捷键对照、U 盘备份导出与 WPS 占用排查 FAQ、双端离线换机步骤）和 `src/shared/version-history.js`（新增 `1.0.11`），保留 `out/make/squirrel.windows/x64/Setup.exe` 历史 `1.0.0` 基线包不动，备份当前 `1.0.10` 后构建发布 macOS arm64 `1.0.11` 至 StackPilot。

### 1.2 需求与上游核算清单全量映射矩阵

| 需求编号 | 需求模块 | 覆盖核算清单编号 | 本轮实现与阶段衔接界定 | 承接任务 | 对应验收 |
| --- | --- | --- | --- | --- | --- |
| R01 | 非 NTFS 独占新建防覆盖落盘、另存为身份重取、路径大小写归一化、`ino === 0n` 分离与 `MAX_PATH` 预算 | `PF-01`、`PF-02`、`PF-03`、`PF-04`、`PF-05` | 全部代码加固与跨平台故障注入测试在本计划落地；物理 U 盘/SMB 实测纳入阶段 2 清单 `T-02`、`T-04`、`T-07` | T01、T02、T05、T06 | AT01、AT02、AT07 |
| R02 | Windows 原子覆盖退避重试、后台进程退出句柄释放闭环与删除重试身份复核 | `FL-01`、`FL-02`、`IL-03` | 关闭拦截既有逻辑保持不变，本计划补齐覆盖退避重试、`client.stop()` 进程退出等待与每次删除重试前 `dev:ino` 复核 | T01、T02、T05、T06 | AT02、AT03、AT07 |
| R03 | 首次/二次启动命令行参数解析（含 `second-instance` 的 `workingDirectory` 基准）与系统资源管理器/手册集成 | `IL-01`、`IL-02`、`OS-01`、`OS-02`、`OS-03` | 保持既有 Squirrel 单实例顶层早退（`IL-01`）与 CSV `UTF-8 BOM + CRLF`（`OS-03`）；本计划落地 `resolveCliProjectPath`、手册打开退避及 `showItemInFolder` 原生路径规范化 | T01、T02、T05、T06 | AT04、AT07 |
| R04 | Windows 标题栏 Overlay 避让、默认菜单栏隐藏、平台快捷键文案及现有 DPI/IME 保护核验 | `UI-01`、`UI-02`、`UI-03`、`UI-04`、`UI-05`、`UI-06` | 本计划落地 `Menu.setApplicationMenu(null)`、`preload` 暴露 `platform`、`:root[data-platform="win32"] #titlebar` 避让与 `Ctrl` 快捷键格式化，保留既有 Canvas DPR 换算与 `isComposing` 拦截；本机以纯函数单测与 macOS 零回归 E2E 核验，真实 Windows DPI 与 Overlay 三键视觉验收归口阶段 2 清单 `T-06` | T01、T02、T03、T05、T06 | AT05、AT07 |
| R05 | 离线用户手册 Windows 安装/SmartScreen/换机专题与 `1.0.11` 版本记录同步 | `BP-02`、`BP-05` | 保持英文 Squirrel `MapMarkerTool` 与中文 `productName` 配置（`BP-02`）；在 `docs/user-manual.html` 增补 Windows 安装 SmartScreen 指引、双端换机与 WPS 占用 FAQ，更新 `version-history.js` 至 `1.0.11` | T01、T04、T05、T06 | AT06、AT07 |
| R06 | 全量自动化回归、历史 `1.0.0` Windows 旧包保护、macOS `1.0.11` 托管发布与 Windows 同号构建交接 | `BP-01`、`BP-03`、`BP-04` | 核验 `forge.config.cjs` 忽略规则、保持 `asar: true`、保护 `1.0.0` 旧 `Setup.exe` 不被覆盖，完成 `1.0.10` 回退备份与 macOS `1.0.11` StackPilot 发布，并固化 Windows `1.0.11` 同源起始版本构建命令 | T05、T06 | AT01–AT07 |

### 1.3 默认不修改清单与禁止项（含理由与破例判据）

1. **禁止在新建输出或新建备份/另存为分支回退至 `rename` / `renameSync`，且禁止在物理删除分支将 `ino === 0n` 回退为路径比对**：
   - **理由**：Windows 下 `fs.rename` 底层附带 `MOVEFILE_REPLACE_EXISTING`，检查不存在后执行 `rename` 存在 TOCTOU 竞态，会静默覆盖并发出现的未授权同名文件（违反 `WR2` 与 `ipc-security.test.mjs` 防覆盖契约）；`deleteRecentFile` 对同一路径前后取状态防外部替换，若回退为路径相等则恒成立，会在检查或退避重试期间误删被替换的新项目文件（违反 `WR3`）。
   - **破例判据与流程**：无破例情形；新建回退必须使用内核独占创建（`'wx'`），物理删除在身份不可确认时必须保留磁盘文件。
2. **禁止在 `src/shared/` 下任何文件中引入 `node:*` 内置模块，且禁止放宽 `src/main/ipc-contract.js` 的 `blockedKeys` 渲染器路径拦截**（默认不修改 [app-protocol.js](../src/main/app-protocol.js)、[ipc-contract.js](../src/main/ipc-contract.js)）：
   - **理由**：`app-protocol.js` 将 `src/renderer/` 与 `src/shared/` 直接作为浏览器 ESM 提供给 `sandbox: true` 且 `nodeIntegration: false` 的渲染进程，一旦 `src/shared/` 出现 `node:fs` 或 `node:path` 导入会导致渲染器加载崩溃；所有 Node 文件系统加固原语统一置于 `src/main/win-fs.js`（仅主进程与 Worker 进程加载）。
   - **破例判据与流程**：无破例情形；跨端 UI 纯函数置于零 Node 依赖的 `src/shared/platform-ui.js`。
3. **禁止在未确认 Windows 打包态故障前修改 `forge.config.cjs` 的 `asar: true`，且禁止修改、移动或覆盖 `out/make/squirrel.windows/x64/Setup.exe` 历史 `1.0.0` 候选安装包**（默认不修改 [forge.config.cjs](../forge.config.cjs)）：
   - **理由**：`asar: true` 已在 macOS 打包态验证通过，过早解包会改变分发目录结构（且若仅解包 `src/worker` 会破坏 `src/shared` 与 `src/legacy` 相对导入，见 `WR5`）；现存 `Setup.exe`（`sha256=238f7fbce29159cc92866dfe2c9ff4f563383ae538c88cf53e32d5df608f59e5`）是阶段 2 覆盖升级验收（核算清单 `T-01`）必需的 `1.0.0` 历史基线包（见 `WR1`、`WR4`）。
   - **破例判据与流程**：仅当阶段 2 在真实 Windows x64 打包态实测复现 `worker_threads` 从 `app.asar` 解析 ESM 失败时，另行提交变更确认并将 `asar` 调整为 `{ unpack: '**/src/{worker,shared,legacy}/**' }` 后重审复验。
4. **禁止升级 SQLite `SCHEMA_VERSION` 或改动节点 CSV / 区域 JSON 导出字节格式**（保持 `SCHEMA_VERSION = 1`，默认不修改 [schema.js](../src/worker/db/schema.js)、[upgrade.js](../src/worker/db/upgrade.js)、[contracts/index.js](../src/shared/contracts/index.js)、[exports/index.js](../src/shared/exports/index.js)）：
   - **理由**：本轮聚焦跨平台运行时、文件系统与窗口交互加固，`.mapproject` 数据库结构版本必须保持双端双向无损换机兼容，诸暨二楼 264 行历史节点 CSV 字节级基线（已采用 `UTF-8 BOM + CRLF`）必须零退化。
   - **破例判据与流程**：无破例情形。

---

## 2. 实施阶段、依赖与文件边界

各阶段按有向无环图（DAG）拓扑拆解，同一并行波次内各任务的 `write_files` 严格互不重叠，所有新增与修改的一般函数均控制在 50 行以内，源码统一采用 UTF-8 无 BOM 格式，错误沿用 `AppError` 与共享 `ERROR_CODES`。

| 任务 | 阶段目标 | 前置依赖 | 输入交接物 | 输出交接物 | 写入文件边界（精确路径） | 需求 | 验收 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T01 | 跨平台 UI 纯函数层、Node 文件系统与命令行加固原语库、`1.0.11` 版本记录 | 无（`[]`） | 现有 `ERROR_CODES`、`AppError` 及 `version-history.js` | 浏览器安全的 `platform-ui.js`、支持故障注入的 `win-fs.js` 原语集、含 `1.0.11` 条目的 `version-history.js` | 新增 `src/shared/platform-ui.js`、新增 `src/main/win-fs.js`、`src/shared/version-history.js` | R01–R05 | AT01–AT07 |
| T02 | 主进程、预加载与 SQLite/备份服务跨平台加固接线 | T01 | T01 导出的 `win-fs.js` 与 `platform-ui.js` 接口 | 接入 `workingDirectory` 的 `index.js`、加固后的 `files.js`/`preferences.js`/`desktop.js`、等待子进程退出的 `worker-client.js`/`project-host.js`、暴露 `platform` 的 `preload/index.cjs`、防覆盖与重取身份的 `backup.js`/`connection.js` | `src/main/index.js`、`src/main/files.js`、`src/main/preferences.js`、`src/main/worker-client.js`、`src/main/project-host.js`、`src/main/desktop.js`、`src/preload/index.cjs`、`src/worker/db/connection.js`、`src/worker/db/backup.js` | R01–R04 | AT01–AT05、AT07 |
| T03 | 渲染端 Windows 标题栏 Overlay 避让与平台快捷键展示适配 | T01 | T01 导出的 `normalizePlatform` 与 `formatShortcutForPlatform` | 支持 `context.platform` 快捷键格式化的 `registry.js`、标记 `data-platform` 与搜索框快捷键的 `app.js`、新增 `win32` 标题栏避让规则的 `workbench.css` | `src/renderer/commands/registry.js`、`src/renderer/workbench/core/app.js`、`src/renderer/workbench/styles/workbench.css` | R04 | AT05、AT07 |
| T04 | 离线 HTML 用户手册 `docs/user-manual.html` Windows 专题与 `1.0.11` 同步 | T01 | T01 `1.0.11` 版本摘要及 R01–R05 跨平台操作指引 | 补充 Windows 安装/SmartScreen、双端快捷键、U 盘导出与 WPS 占用 FAQ、双向换机说明的 `docs/user-manual.html` | `docs/user-manual.html` | R05 | AT06、AT07 |
| T05 | 精简高价值跨平台故障注入单测与平台快捷键单测补齐 | T02、T03、T04 | T02–T04 全部主进程、Worker、渲染端与离线手册改动 | 聚焦核心安全红线的紧凑单测 `windows-compat.test.mjs`（约 130–160 行）与补充平台快捷键断言的 `renderer-commands.test.mjs`（约 +15 行），复用既有 Electron 场景核验版本与手册搜索 | 新增 `tests/unit/windows-compat.test.mjs`，修改 `tests/unit/renderer-commands.test.mjs`、`tests/e2e/scenarios/desktop-functions.mjs` | R01–R06 | AT01–AT06 |
| T06 | 全量回归、`1.0.10` 前置回退备份、macOS arm64 `1.0.11` 打包发布与托管验收 | T05 | T05 全绿自动化测试与 `1.0.10` 现役包 | `data/rollback/1.0.10/` 校验备份、历史 `1.0.0` Windows 包完整性核对记录、`1.0.11` `running-managed` 托管运行态及第 7 节验收记录 | `package.json`、`package-lock.json`、`plan/plan-20261207-01-Windows环境加固.md` | R06 | AT01–AT07 |

> **并行波次调度说明**：
> - **波次 1**：执行 `T01`（建立跨平台公共原语与 `1.0.11` 版本常量）。
> - **波次 2**：`T02`（主进程/预加载/Worker DB）、`T03`（渲染端命令与标题栏样式）、`T04`（离线 HTML 用户手册）三项任务的写入文件集合完全互不重叠，同步并行执行。
> - **波次 3**：汇聚执行 `T05`，完成精简聚焦的跨平台故障注入单测与平台快捷键单测。
> - **波次 4**：执行 `T06`，运行全量回归、备份 `1.0.10`、打包发布 macOS arm64 `1.0.11` 至 StackPilot 并清理临时产物。

### 执行跟踪清单

- [x] T01：新增零 Node 依赖的 `src/shared/platform-ui.js` 与跨平台文件系统/命令行原语库 `src/main/win-fs.js`，并在 `src/shared/version-history.js` 增补 `1.0.11` 版本记录（对应验收：AT01、AT02、AT03、AT04、AT05、AT06、AT07）
- [x] T02：在 `index.js`、`files.js`、`preferences.js`、`worker-client.js`、`project-host.js`、`desktop.js`、`preload/index.cjs`、`connection.js`、`backup.js` 完成路径归一化、独占新建回退、另存为最终身份重取、可靠身份删除重试、句柄退出等待及菜单栏/平台参数注入接线（对应验收：AT01、AT02、AT03、AT04、AT05、AT07）
- [x] T03：升级 `registry.js`、`app.js` 与 `workbench.css`，实现 `win32` 平台下的 `data-platform` 标记、`#titlebar` 左右避让内边距及 `Ctrl` 快捷键文案展示，保持 `darwin` 现有布局与文案零变化（对应验收：AT05、AT07）
- [x] T04：同步更新离线用户手册 `docs/user-manual.html` 至 `1.0.11`，补充 Windows 安装与 SmartScreen 提示、双平台快捷键对照、exFAT/FAT32 外部介质导出、WPS 文件占用排查 FAQ 及 macOS ↔ Windows 双向换机章节（对应验收：AT06、AT07）
- [x] T05：新增紧凑核心单测 `tests/unit/windows-compat.test.mjs` 并扩展 `tests/unit/renderer-commands.test.mjs`，同步 `tests/e2e/scenarios/desktop-functions.mjs` 中的版本记录和手册断言，跑通故障注入测试与平台快捷键断言（对应验收：AT01、AT02、AT03、AT04、AT05、AT06）
- [x] T06：运行 `npm run probe:runtime` 与 `npm test` 全量回归，核对历史 `1.0.0` Windows `Setup.exe` 未被改写，完成 `1.0.10` 回退备份、构建发布 macOS arm64 `1.0.11` 至 StackPilot 并彻底清理临时产物（对应验收：AT01、AT02、AT03、AT04、AT05、AT06、AT07）

---

## 3. 详细实施位置与改法

### 3.1 T01：跨平台 UI 纯函数层与 Node 文件系统/命令行原语库

| 动作 | 文件路径 | 具体符号与改法说明 |
| --- | --- | --- |
| 新增 | `src/shared/platform-ui.js` | 纯 JavaScript 模块（严禁导入任何 `node:*` 模块，每函数 ≤ 50 行）：<br>1. `normalizePlatform(value)`：当 `value` 为 `'darwin'`、`'win32'`、`'linux'` 时原样返回，缺省返回 `'darwin'`。<br>2. `isWindowsLikePlatform(platform)`：`platform === 'win32' \|\| platform === 'linux'`。<br>3. `formatShortcutForPlatform(shortcut, platform)`：当 `typeof shortcut !== 'string' \|\| !shortcut` 时原样返回；若 `isWindowsLikePlatform(platform)` 为真，对包含 `' / '` 的双端快捷键（如 `'⌘S / Ctrl+S'`、`'⌘⇧S / Ctrl+Shift+S'`、`'⌘Z / Ctrl+Z'`、`'⌘⇧Z / Ctrl+Y'`、`'⌘K / Ctrl+K'`）返回 `' / '` 右侧的 `Ctrl+...` 文案，对单段快捷键（如 `'F2'`、`'Enter'`、`'Esc'`、`'当前'`、`'双击'`）原样返回；当 `platform` 为缺省或 `'darwin'` 时原样返回原 `shortcut` 字符串，保证 macOS 现有界面与单测 100% 兼容。<br>4. `paletteTriggerShortcutLabel(platform)`：`isWindowsLikePlatform(platform)` 返回 `'Ctrl+K'`，否则返回 `'⌘ K'`。 |
| 新增 | `src/main/win-fs.js` | 供主进程与 Worker 共用的跨平台文件系统与 CLI 解析原语（支持通过可选 `fsImpl` / `platform` 参数注入测试桩，每函数 ≤ 50 行）：<br>1. **路径归一化与大小写不敏感比对（`PF-01`、`OS-02`）**：<br>   - `nativeResolvedPath(filePath, platform = process.platform)`：`platform === 'win32'` 使用 `win32.resolve(filePath)` 输出原生反斜杠绝对路径，其他平台使用 `resolve(filePath)`。<br>   - `normalizePathKey(filePath, platform = process.platform)`：对 `nativeResolvedPath(filePath, platform)` 在 `platform === 'win32'` 下转换 `.toLowerCase()`（去除末尾冗余分隔符，盘符根目录保留如 `c:\`），其他平台保持原大小写。<br>   - `sameFilePath(first, second, platform = process.platform)`：两路径均为非空字符串且 `normalizePathKey(first, platform) === normalizePathKey(second, platform)`。<br>2. **可靠文件身份判定（`PF-04`）**：<br>   - `hasReliableFileIdentity(entry)`：校验 `entry` 存在且 `entry.ino !== undefined && entry.ino !== null && BigInt(entry.ino) > 0n`。<br>   - `sameReliableFile(first, second)`：要求 `hasReliableFileIdentity(first) && hasReliableFileIdentity(second)` 且 `BigInt(first.dev) === BigInt(second.dev) && BigInt(first.ino) === BigInt(second.ino)`（任一侧 `ino === 0n` 恒返回 `false`，绝不回退路径相等）。<br>3. **Windows `MAX_PATH` 预算前置校验（`PF-05`）**：<br>   - `validateWindowsPathBudget(targetPath, { tempSuffixLength = 48, platform = process.platform } = {})`：仅在 `platform === 'win32'` 且路径未以 `\\?\` 开头时，校验 `resolved = win32.resolve(targetPath)` 长度 `< 245`（预留 `-wal`/`-shm` 后缀）且 `win32.dirname(resolved).length + 1 + tempSuffixLength < 259`（预留同目录临时文件余量）；超限时抛出 `new AppError(ERROR_CODES.INVALID_ARGUMENT, '保存路径层级过深或文件名过长，请选择层级更浅的目录后重试。')`。<br>4. **非硬链接介质防覆盖独占新建提交（`PF-03`）**：<br>   - `NON_HARDLINK_CODES = new Set(['EPERM', 'ENOTSUP', 'EXDEV', 'EINVAL', 'ENOSYS'])`、`LOCK_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])`。<br>   - `commitExclusiveNewFile(temporaryPath, targetPath, bytes, { fsImpl, platform } = {})`（异步，供 `files.js` 使用）：先调用 `await link(temporaryPath, targetPath)`，成功则返回 `await stat(targetPath, { bigint: true })`；若抛出 `error` 且 `!NON_HARDLINK_CODES.has(error.code)`（含 `EEXIST`），直接原样抛出绝不触碰 `targetPath`；若命中 `NON_HARDLINK_CODES`，执行 `handle = await open(targetPath, 'wx', 0o600)`（内核 `O_CREAT \| O_EXCL` / Win32 `CREATE_NEW`）：① 若 `open` 抛出 `EEXIST` 则抛出 `new AppError(ERROR_CODES.FILE_DENIED, '目标文件已存在，请重新选择保存位置。')`（`created = false`，原文件毫发无损）；② 若 `open` 抛出 `NON_HARDLINK_CODES` 则抛出 `new AppError(ERROR_CODES.IO_ERROR, '当前存储位置不支持安全新建文件，请更换至本地磁盘后重试。')`；③ `open` 成功后标记 `created = true`，写入 `bytes`、`await handle.sync()`、通过 `await handle.stat({ bigint: true })` 取得目标文件身份并关闭句柄；仅当 `created === true` 且写入/刷盘中途抛出异常（如 `ENOSPC`）时，关闭句柄后 `await rm(targetPath, { force: true }).catch(() => {})` 清理自建半成品。<br>   - `commitExclusiveNewFileSync(temporaryPath, targetPath, { fsImpl, sleepFn } = {})`（供 `backup.js` 使用）：与异步版严格对称——优先 `linkSync(temporaryPath, targetPath)` 并返回 `statSync(targetPath, { bigint: true })`；命中 `NON_HARDLINK_CODES` 时通过 `targetFd = openSync(targetPath, 'wx', 0o600)` 独占创建目标，以固定 `1 MiB` 缓冲区从 `sourceFd = openSync(temporaryPath, 'r')` 循环 `readSync`/`writeSync` 完整复制，随后对 `targetFd` 执行 `fsyncSync(targetFd)` 与 `fstatSync(targetFd, { bigint: true })` 后关闭双句柄并返回该 `fstat` 结果；`openSync('wx')` 遇 `EEXIST` 绝不删目标并抛 `FILE_DENIED`，仅在 `targetFd` 已成功创建后的复制/刷盘失败时关闭句柄并 `rmSync(targetPath, { force: true })`。<br>5. **已授权覆盖原子 `rename` 短退避重试（`FL-01`）**：<br>   - `renameWithRetry(from, to, { platform = process.platform, retries = 4, baseDelayMs = 40, renameFn = rename, sleepFn = delay, occupiedError = true } = {})`：非 `win32` 直接执行单次 `await renameFn(from, to)`；`win32` 下遇 `LOCK_RETRY_CODES` 按 `40ms, 80ms, 120ms, 160ms` 退避重试最多 4 次，耗尽后若 `occupiedError` 为真则抛出 `new AppError(ERROR_CODES.IO_ERROR, '目标文件正被其他程序（如 WPS / Excel）占用或无写入权限，请关闭占用程序后重试。', { retryable: true })`。<br>   - `renameSyncWithRetry(from, to, options)`：`async` 函数（供本身即为 `async` 的 `backupProject` 在 `replace === true` 分支 `await` 调用），在 `win32` 下对 `renameSync` 执行相同的异步 `await sleepFn` 短退避重试与占用错误包装。<br>6. **每次重试前复核可靠文件身份的安全删除（`PF-04`、`FL-02`）**：<br>   - `unlinkVerifiedWithRetry(targetPath, expectedEntry, { platform = process.platform, retries = 4, baseDelayMs = 40, lstatFn, unlinkFn } = {})`：若 `!hasReliableFileIdentity(expectedEntry)` 立即抛出 `new AppError(ERROR_CODES.FILE_DENIED, '当前存储介质无法确认文件唯一身份，为防止误删已保留磁盘文件。')`；循环内每次尝试删除前均先执行 `current = await lstatFn(targetPath)`（`ENOENT` 直接视作已不存在返回），校验 `current.isFile() && sameReliableFile(expectedEntry, current)`（不满足立即抛出 `new AppError(ERROR_CODES.FILE_DENIED, '删除前目标文件已被替换，已中止磁盘删除。')`），再调用 `await unlinkFn(targetPath)`；仅当 `platform === 'win32'` 且错误码属于 `LOCK_RETRY_CODES` 且未达重试上限时等待退避并进入下一轮重新 `lstat` 复核身份。<br>7. **命令行 `.mapproject` 参数解析（`IL-02`）**：<br>   - `resolveCliProjectPath(argv, { baseDir = process.cwd(), isPackaged = false, platform = process.platform } = {})`：校验 `Array.isArray(argv)`；按 `startIndex = isPackaged ? 1 : 2` 跳过可执行程序与开发态应用入口（若 `argv[1]` 本身即为以 `.mapproject` 结尾的非标志参数则从索引 `1` 起扫描以兼容直接传参测试）；跳过空串及所有以 `-` 开头的标志参数（含 `--squirrel-*`、`--inspect*`、`--user-data-dir=*` 等）；对候选参数去除首尾包裹引号后检查扩展名 `.toLowerCase() === '.mapproject'`，匹配首个候选后使用 `platform === 'win32' ? win32.resolve(baseDir || '.', candidate) : resolve(baseDir || '.', candidate)` 解析并返回规范绝对路径，无匹配返回 `undefined`。 |
| 修改 | `src/shared/version-history.js` | 在 `VERSION_HISTORY` 数组首位新增：`{ version: '1.0.11', summary: '加固 Windows 跨平台文件系统防覆盖与安全删除、文件锁退避重试、二次启动路径解析及高分屏标题栏交互，补充 Windows 离线安装与双端换机手册。' }`。 |

### 3.2 T02：主进程、预加载与 SQLite/备份服务跨平台加固接线

| 动作 | 文件路径 | 具体符号与改法说明 |
| --- | --- | --- |
| 修改 | `src/main/index.js` | 1. 以 `resolveCliProjectPath` 替换原仅识别 `isAbsolute` 的 `projectPath(argv)`。<br>2. `app.on('open-file', (event, filePath) => ...)`：调用 `const resolved = resolveCliProjectPath(['app', filePath], { isPackaged: true });` 命中后 `event.preventDefault(); openProject(resolved);`。<br>3. `app.on('second-instance', (_event, argv, workingDirectory) => ...)`：**显式接收第 3 个参数 `workingDirectory`**，调用 `resolveCliProjectPath(argv, { baseDir: workingDirectory \|\| process.cwd(), isPackaged: app.isPackaged })`，命中则 `openProject(path)`，否则 `void focusDesktop()`。<br>4. `app.whenReady()` 首次启动调用 `resolveCliProjectPath(process.argv, { baseDir: process.cwd(), isPackaged: app.isPackaged })`。 |
| 修改 | `src/main/files.js` | 1. `ioError(error)`：新增 `if (error.code === 'EEXIST') return fileDenied('目标文件已存在，请重新选择保存位置。');` 与 `if (error.code === 'ENAMETOOLONG') return new AppError(ERROR_CODES.INVALID_ARGUMENT, '保存路径层级过深或文件名过长，请选择层级更浅的目录。');`。<br>2. `localFileIdentity(filename, create = false, { platform = process.platform } = {})`：路径键改用 `'path:' + normalizePathKey(path, platform)`；文件身份键改用 `if (hasReliableFileIdentity(info)) keys.push('file:' + String(info.dev) + ':' + String(info.ino));`。<br>3. `pick` 保存分支（`entry.save`）：对解析后的 `path` 调用 `validateWindowsPathBudget(path, { tempSuffixLength: 52 })` 前置拦截超长路径。<br>4. `writeOutputAtomic({ path, observed }, bytes, options)`：前置调用 `validateWindowsPathBudget(path, { tempSuffixLength: 52, platform: options?.platform })`；当 `observed` 存在时调用 `await renameWithRetry(temporary, path, options)`，当 `!observed`（新建文件）时调用 `await commitExclusiveNewFile(temporary, path, bytes, options)`。 |
| 修改 | `src/main/preferences.js` | 1. `createPreferences(file, { defaultProjectDir, platform = process.platform, renameOptions } = {})`：`update` 中 `await rename(temporary, file)` 替换为 `await renameWithRetry(temporary, file, { platform, occupiedError: false, ...renameOptions })`。<br>2. 路径键大小写兼容：`remember` 用 `sameFilePath(item.path, path, platform)` 去重合并最近记录；新增内部辅助函数按 `sameFilePath` 查找 `state.layouts` 与 `state.views` 中的匹配项目路径（精确键优先，大小写变体次之），并在 `copyProjectPreferences(sourcePath, targetPath)` 中用 `sameFilePath` 匹配源目路径，彻底消除 Windows 盘符或目录大小写差异造成的偏好丢失与最近记录重复。 |
| 修改 | `src/main/worker-client.js`、`src/main/project-host.js` | 1. `worker-client.js`：在 `start()` 内创建 `exitPromise = new Promise(resolve => { resolveExit = resolve; })`，在 `instance.on('exit', ...)` 回调中确认进程退出并解除连接。`error` 可以终止请求，但进程存在时仍须等待退出。仅使用 `.on`，兼容现有测试包装桩。`stop(timeoutMs = 1500)` 保存当前进程的退出 Promise 并请求终止，退出后才返回成功。超时返回可重试错误，保留退出跟踪，供后续关闭等待。<br>2. `project-host.js`：`detach()` 的 `finally` 块改为 `await client.stop();`，确保 `host.detach()` 返回时后台 `utilityProcess` 与其持有的 SQLite Windows 文件锁已彻底释放。 |
| 修改 | `src/main/desktop.js`、`src/preload/index.cjs` | 1. `desktop.js`：<br>   - 导入 `Menu` 及 `win-fs.js` 原语；当 `process.platform !== 'darwin'` 时在 `startDesktop` 中执行 `Menu?.setApplicationMenu?.(null)`；<br>   - `newWorkspace()`：保持 `titleOptions` 按 `process.platform === 'darwin'` 分支；窗口配置增加 `autoHideMenuBar: process.platform !== 'darwin'`，并在非 macOS 系统调用 `window.setMenuBarVisibility?.(false)`；`additionalArguments` 追加 `` `--map-marker-platform=${process.platform}` ``；<br>   - `openUserManual()`：`rename` 替换为 `renameWithRetry(temporary, path)`；若 `await shell.openPath(path)` 返回非空错误字符串，抛出 `new AppError(ERROR_CODES.IO_ERROR, '无法在默认浏览器中打开离线用户手册，请检查系统默认浏览器设置。')`；<br>   - `newProjectPath(name)`：生成 `path` 后调用 `validateWindowsPathBudget(path)`；<br>   - `attachSavedCopy`：第 249 行 `binding.path !== actual.path` 替换为 `!sameFilePath(binding.path, actual.path)`；<br>   - `deleteRecentFile(entry)`：① 校验 `!sameFilePath(identity.path, path)` 替代严格字符串不等；② **强制校验可靠删除身份**：若 `!entry.fileKey \|\| !hasReliableFileIdentity(info) \|\| !identity.keys.includes(entry.fileKey)`，立即抛出 `fileDenied('无法确认最近项目文件的唯一磁盘身份或文件已被替换，已保留磁盘文件；您可仅从列表移除记录或手动删除文件。')`；③ 主文件删除改用 `await unlinkVerifiedWithRetry(path, info)`；④ `-wal`/`-shm` 辅助文件清理：若辅助文件存在但 `!hasReliableFileIdentity(original)` 则拒绝删除并报错，否则调用 `await unlinkVerifiedWithRetry(file, original)`；<br>   - `files.reveal` 与 `project.revealRecent`：统一经 `nativeResolvedPath(targetPath)` 规范化后再调用 `shell.showItemInFolder`。<br>2. `preload/index.cjs`：读取 `--map-marker-platform=` 启动参数（缺省回退 `process.platform`），在 `contextBridge.exposeInMainWorld('mapMarker', ...)` 中新增只读字符串属性 `platform`。 |
| 修改 | `src/worker/db/connection.js`、`src/worker/db/backup.js` | 1. `connection.js`：`mapDatabaseError` 增补 `ENAMETOOLONG` 友好提示，并将 `EBUSY` 提示细化为 `'项目文件正被其他程序或云同步盘占用，请关闭占用后重试。'`；`createProjectDb` 失败回滚分支在 `db?.close()` 后使用 `try { unlinkSync(filename); } catch {}` 避免 Windows 瞬时锁掩盖原始建库异常。SQLite URI 中的 Windows UNC 路径采用空 authority 和双斜杠路径（`file:////server/share/...`），以兼容未启用 `SQLITE_ALLOW_URI_AUTHORITY` 的 SQLite，并保留路径字符编码。<br>2. `backup.js`：<br>   - `checkTarget(source, target, replace, observed, platform = process.platform)`：第 54 行 `realpathSync(source) === normalizedTarget` 替换为 `sameFilePath(realpathSync(source), normalizedTarget, platform)`；第 72 行同文件判定改为 `if (hasReliableFileIdentity(sourceIdentity) && hasReliableFileIdentity(targetEntry) && sourceIdentity.dev === targetEntry.dev && sourceIdentity.ino === targetEntry.ino)`（消除 `ino === 0n` 介质上两个不同文件 `0n === 0n` 的误判）；<br>   - `backupProject`：前置调用 `validateWindowsPathBudget(target, { tempSuffixLength: 48, platform })`；当 `replace` 为真时调用 `await renameSyncWithRetry(temporaryPath, target, options)` 并在需要时取 `statSync(target, { bigint: true })`；当 `!replace`（新建备份或新建另存为）时调用 `committedStat = commitExclusiveNewFileSync(temporaryPath, target, options)`；**`projectName !== undefined` 时统一基于最终落盘后的 `target` 状态（`committedStat ?? statSync(target, { bigint: true })`）且仅在 `hasReliableFileIdentity(identity)` 为真时返回 `fileKey: 'file:' + identity.dev + ':' + identity.ino`**，彻底修复非硬链接复制回退下临时文件与目标文件 `ino` 不一致导致的 `attachSavedCopy` 失败。 |

### 3.3 T03：渲染端 Windows 标题栏避让与平台快捷键适配

| 动作 | 文件路径 | 具体符号与改法说明 |
| --- | --- | --- |
| 修改 | `src/renderer/commands/registry.js` | 在 `commandStateAt` 生成返回对象时，引入 `formatShortcutForPlatform(definition.shortcut, context.platform)` 计算 `shortcut` 字段：当 `context.platform` 未传或为 `'darwin'` 时输出与原实现完全一致；当 `context.platform === 'win32'`（或 `'linux'`）时自动输出 `Ctrl+S`、`Ctrl+Shift+S`、`Ctrl+Z`、`Ctrl+Y`、`Ctrl+K` 等平台原生文案。 |
| 修改 | `src/renderer/workbench/core/app.js` | 1. `start()` 初始化时读取 `const platform = normalizePlatform(window.mapMarker?.platform);`，设置 `document.documentElement.dataset.platform = platform;`；当 `platform !== 'darwin'` 时将 `#palette-trigger kbd` 的文本更新为 `paletteTriggerShortcutLabel(platform)`（`'Ctrl+K'`），`darwin` 下保持 HTML 原文 `'⌘ K'` 不变。<br>2. `context()` 返回对象新增 `platform`，使命令面板与上下文菜单自动按当前平台格式化快捷键说明（保持 `navigation.js` 中 `event.metaKey \|\| event.ctrlKey` 双键位兼容与 `event.isComposing \|\| event.key === 'Process'` 输入法保护完全不变）。 |
| 修改 | `src/renderer/workbench/styles/workbench.css` | 保持第 62 行默认 `#titlebar { ... padding: 0 150px 0 120px; ... }` 一字不改（确保 macOS 画板 `1440×900` 盒模型回归零差异）；紧随其后新增 Windows 专属规则：<br>`:root[data-platform="win32"] #titlebar { padding-left: 16px; padding-right: max(156px, calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 12px)); }`，消除左侧多余的 macOS 红绿灯空白，并在 `100%`–`200%` DPI 缩放及 `820px` 最小窗口宽度下可靠避让右上角 Windows `titleBarOverlay` 系统按钮。 |

### 3.4 T04：离线 HTML 用户手册 `docs/user-manual.html` 同步更新

| 动作 | 文件路径 | 具体符号与改法说明 |
| --- | --- | --- |
| 修改 | `docs/user-manual.html` | 保持单文件离线自包含结构（零外部 CDN/外链脚本，UTF-8 无 BOM），同步至 `1.0.11`：<br>1. **新增「Windows 安装、离线运行与双端换机」章节**：说明 `Setup.exe` 离线安装与覆盖升级流程、未签名阶段 Windows Defender SmartScreen 提示「更多信息 → 仍要运行」标准操作步骤（承接 `BP-05`），以及 macOS ↔ Windows 通过一致备份 `.mapproject` 离线双向换机核验步骤。<br>2. **更新快捷键速查表**：并列清晰展示 macOS（`⌘`）与 Windows（`Ctrl`）快捷键对照，说明 Windows 版界面自动显示 `Ctrl+K` / `Ctrl+S` / `Ctrl+Shift+S` / `Ctrl+Z` / `Ctrl+Y`。<br>3. **扩充存储介质与 FAQ 问答**：新增「向 U 盘（exFAT / FAT32）备份或导出时需要注意什么」「导出 CSV 时提示文件正被 WPS / Excel 占用怎么办」「为什么在部分网络共享盘或特殊介质上不能直接删除最近项目的磁盘文件」三条高频问答，确保顶部搜索框输入 `Windows`、`SmartScreen`、`U盘`、`占用`、`换机` 均可实时过滤与高亮命中。 |

### 3.5 T05：精简高价值跨平台故障注入单测

本阶段控制在 **约 140～175 行**精简测试增量（运行 `< 1s`），聚焦在 macOS 上即可稳定复现的 3 组高危数据安全红线与 `path.win32` 真实解析逻辑，不额外拉起多余的 Electron `win32` 子进程；真实 Windows 内核文件锁、U 盘、Squirrel 安装及 DPI 视觉归口至阶段 2 真机验收清单 `T-01`～`T-07`。

| 动作 | 文件路径 | 具体符号与改法说明 |
| --- | --- | --- |
| 新增 | `tests/unit/windows-compat.test.mjs` | 紧凑覆盖 4 组核心用例（约 130～160 行）：<br>1. **`PF-03` 非硬链接介质独占新建与另存为身份重取**：向 `writeOutputAtomic` 与 `backupProject` 注入模拟 `link` / `linkSync` 抛 `ENOTSUP` / `EPERM` 的桩函数：① 目标不存在时自动回退 `'wx'` 独占写入 + `fsync`，产出完整文件并通过 SQLite `integrity_check`；② 提交前瞬间出现并发同名文件 `'keep-original'` 时，原子抛出 `FILE_DENIED` 且原文件内容一字未改；③ 模拟 `'wx'` 创建成功后写入中途抛 `ENOSPC`，自建半成品已自动清理；④ 模拟另存为（传 `projectName`）走复制回退时，返回的 `fileKey` 与最终目标真实 `statSync(target)` 的 `dev:ino` 一致。<br>2. **`PF-04` & `FL-02` `ino === 0n` 分离保护与删除重试防误删**：① `ino: 0n` 模拟状态下，`checkTarget` 不将同盘两不同路径误判为同一文件；② `hasReliableFileIdentity({ ino: 0n }) === false`，`unlinkVerifiedWithRetry` 拒绝删盘并抛 `FILE_DENIED`；③ 模拟第 1 次 `unlink` 抛 `EBUSY`、退避间隙同路径文件被替换为新文件（新 `ino`），第 2 次重试前 `lstat` 复核立即中止删除并完整保留新文件。<br>3. **`FL-01` 锁退避重试与 `.tmp` 清理**：模拟 `win32` 下已授权覆盖 `rename` 前 2 次抛 `EBUSY`/`EPERM` 第 3 次成功；模拟连续耗尽重试上限时抛可重试 `IO_ERROR` 占用提示且无 `.tmp` 残留。<br>4. **`PF-01` / `PF-02` / `PF-05` / `IL-02` 轻量纯函数断言**：合并验证 `win32` 大小写路径判重与偏好去重、含中文/空格/`#`/`%`/`()` 的 SQLite 打开读写、超长路径预算拦截，以及 `resolveCliProjectPath` 跳过 `--squirrel-*` 标志并在两个不同 `workingDirectory` 下将同名相对路径解析至各自目录。 |
| 修改 | `tests/unit/renderer-commands.test.mjs` | 追加 1 条精简单测（约 10～15 行）：核验 `paletteTriggerShortcutLabel('win32') === 'Ctrl+K'`、`paletteTriggerShortcutLabel('darwin') === '⌘ K'`，且同一命令上下文在缺省/`platform: 'darwin'` 下保持原 `shortcut`（如 `'⌘S / Ctrl+S'`），在 `platform: 'win32'` 下输出 `'Ctrl+S'`、`'Ctrl+Shift+S'`、`'Ctrl+Z'`、`'Ctrl+Y'`、`'Ctrl+K'`，单键 `'F2'`/`'Enter'`/`'Esc'`/`'当前'`/`'双击'` 保持不变。 |
| 修改 | `tests/e2e/scenarios/desktop-functions.mjs` | 将既有关于弹窗断言更新为 `1.0.11` 至 `1.0.0` 共 12 条，校验手册版本 `1.0.11`，并在同一 Electron 窗口验证 `Windows`、`SmartScreen`、`U盘`、`占用`、`换机` 搜索过滤和高亮。 |

### 3.6 T06：全量回归、`1.0.10` 回退备份、macOS `1.0.11` 托管发布与交接

| 动作 | 文件路径 | 具体符号与改法说明 |
| --- | --- | --- |
| 执行与更新 | `package.json`、`package-lock.json`、`plan/plan-20261207-01-Windows环境加固.md` | 1. 运行 `npm run probe:runtime` 与 `npm test`（含全部单元、集成及 Electron E2E 测试），核验 100% 通过且诸暨二楼 264 行历史节点 CSV 逐字节一致。<br>2. 复算 `out/make/squirrel.windows/x64/Setup.exe` 的 SHA-256，确认与 `data/t16-evidence/SHA256SUMS`（`238f7fbce29159cc92866dfe2c9ff4f563383ae538c88cf53e32d5df608f59e5`）完全一致，历史 `1.0.0` 升级基线包未被触碰。<br>3. 按第 5.1 节流程停止受管 `1.0.10` 应用，将当前 `out/地图标注-darwin-arm64/地图标注.app`、`package.json`、`package-lock.json` 备份至 `data/rollback/1.0.10/` 并生成 `SHA256SUMS`。<br>4. 运行 `npm run package -- --platform=darwin --arch=arm64` 自动递增版本至 `1.0.11`，使用 `npx @electron/asar list out/地图标注-darwin-arm64/地图标注.app/Contents/Resources/app.asar` 核验打包清单包含 `src/assets/app-icon.ico`、`docs/user-manual.html`、`src/shared/platform-ui.js`、`src/main/win-fs.js` 且未混入 `data/`、`design/`、`out/`、`plan/`、`tests/` 或 `.mapproject`/`.stcm*`（静态核验 `BP-04`）。<br>5. 刷新 StackPilot 清单并启动 `map-marker-tool`，核对托管状态 `running-managed` 与界面标题栏 `版本 1.0.11`，清理临时测试目录后将证据写入本计划第 7 节。 |

### 3.7 跨阶段接缝核查

1. **非硬链接复制回退与项目【另存为…】会话切换接缝（`win-fs.js` ↔ `backup.js` ↔ `desktop.js` ↔ `preferences.js`）**：`backup.js` 在非硬链接介质回退 `commitExclusiveNewFileSync` 时，直接通过新创建的目标描述符 `fstatSync(targetFd, { bigint: true })` 获取目标文件自身 `dev:ino` 作为返回值 `saved.fileKey`（若介质返回 `ino === 0n` 则不生成伪 `fileKey`），与 `desktop.js:attachSavedCopy` 中 `localFileIdentity(target.path)` 的 `hasReliableFileIdentity` 规则完全对齐，且 `binding.path` 与 `actual.path` 比对及 `preferences.copyProjectPreferences` 均走 `sameFilePath`，跨介质与大小写变体路径下另存为均零阻塞切换。
2. **后台子进程退出、句柄释放与安全物理删除接缝（`worker-client.js` ↔ `project-host.js` ↔ `desktop.js` ↔ `win-fs.js`）**：用户关闭项目后再删除最近项目时，`closeProject` 内的 `await state.host.detach()` 会等待 `project.close` 关闭 `DatabaseSync` 并等待 `client.stop()` 收到 `utilityProcess` 进程 `'exit'` 事件后才返回；紧随其后的 `deleteRecentFile` 仍保留 `win32` 短退避重试兜底 Defender 瞬时扫描锁，且每次重试前均强制重新 `lstat` 复核 `ino > 0n` 的 `dev:ino` 身份，打通“不因句柄未放报占用、不因重试窗口误删替换文件”的完整闭环。
3. **主进程平台注入、沙箱预加载与渲染端布局/快捷键接缝（`desktop.js` ↔ `preload/index.cjs` ↔ `app-protocol.js` ↔ `app.js` ↔ `registry.js` / `workbench.css`）**：`src/shared/platform-ui.js` 保持零 `node:*` 导入，经 `app-protocol.js` 安全加载至沙箱渲染器；`desktop.js` 通过 `--map-marker-platform=${process.platform}` 向 `preload/index.cjs` 传递平台标识并暴露为 `window.mapMarker.platform`；macOS 本机由现有 `tests/e2e/workbench.test.mjs` 实测沙箱加载与零回归，Windows 端三键视觉避让与无菜单栏交互在阶段 2 真机 `T-06` 实测闭环。

---

## 4. 验收矩阵与验证命令

所有自动化测试均在 `os.tmpdir()` 隔离临时目录中使用只读样本副本运行，严禁修改用户真实文档目录及 `out/make/squirrel.windows/x64/Setup.exe` 历史基线包。

| 验收 | 检查内容与量化通过标准 | 承接任务 | 验证命令 / 证据落点 |
| --- | --- | --- | --- |
| AT01 | **非 NTFS 独占新建防覆盖与另存为身份一致性验收（`PF-03`）**：模拟 `link` / `linkSync` 抛出 `ENOTSUP` 与 `EPERM` 时：① `writeOutputAtomic`（新建）与 `backupProject`（新建备份及带 `projectName` 的另存为）均自动通过 `'wx'` 独占写入 + `fsync` 落盘，产出文件 SHA-256 一致且备份库 `PRAGMA integrity_check = 'ok'`、`foreign_key_check = []`；② 提交前出现并发同名文件时，均抛出 `code === 'FILE_DENIED'` 且既有同名文件字节内容 100% 保留；③ 写入中途注入 `ENOSPC` 时，自建半成品被自动清理且无 `.tmp` 残留；④ 另存为复制回退返回的 `fileKey` 与最终目标文件的 `dev:ino` 完全一致。 | T01、T02、T05、T06 | `node --test tests/unit/windows-compat.test.mjs`、`node --test tests/unit/sqlite-schema.test.mjs` |
| AT02 | **Windows 路径大小写归一化、`ino === 0n` 分离保护与 `MAX_PATH` 预算验收（`PF-01`、`PF-02`、`PF-04`、`PF-05`）**：① `win32` 模式下盘符或目录大小写不同的同一路径在 `localFileIdentity`、`preferences`（最近记录去重、布局/视角读取与复制）和 `backupProject` 自覆盖检查中均判定为同一路径；② 含中文、空格、`#`、`%`、`()` 的路径可正常建库与 `openExistingDb` 读写；③ `ino === 0n` 模拟状态下，`backupProject` 允许备份至同盘不同文件名，而 `unlinkVerifiedWithRetry` / `deleteRecentFile` 拒绝物理删除磁盘文件（返回 `FILE_DENIED`，原文件保留）；④ `win32` 下非 `\\?\` 且超预算路径提前返回 `INVALID_ARGUMENT`。 | T01、T02、T05、T06 | `node --test tests/unit/windows-compat.test.mjs`、`node --test tests/unit/preferences.test.mjs` |
| AT03 | **Windows 锁退避重试、子进程句柄退出等待与防替换删除验收（`FL-01`、`FL-02`）**：① `win32` 模式下已授权覆盖 `rename` 前 2 次抛 `EBUSY`/`EPERM` 时自动退避重试成功，连续耗尽重试上限时抛 `code === 'IO_ERROR'`（`retryable === true`，含关闭占用程序提示）且临时文件清零；② `host.detach()` 等待 `worker-client.stop()` 子进程退出完成后返回；③ 删除重试退避间隙若同路径文件被替换为新文件（`ino` 变化），下一轮重试前立即检出并抛 `FILE_DENIED`，新文件完整保留。 | T01、T02、T05、T06 | `node --test tests/unit/windows-compat.test.mjs`、`node --test tests/integration/ipc-security.test.mjs` |
| AT04 | **首次/二次启动命令行解析与系统集成验收（`IL-02`、`OS-01`、`OS-02`）**：① `resolveCliProjectPath` 准确跳过可执行文件、开发态入口与 `--squirrel-*` 等标志参数；② 传入两个不同 `workingDirectory` 与相同相对路径 `.\测试 项目.mapproject` 时，分别精确解析到两个工作目录下的绝对路径；③ `openUserManual` 支持覆盖退避重试并在 `shell.openPath` 返回错误字符串时抛出明确 `IO_ERROR`；④ `showItemInFolder` 接收平台原生分隔符绝对路径。 | T01、T02、T05、T06 | `node --test tests/unit/windows-compat.test.mjs`、`node --test tests/integration/ipc-security.test.mjs` |
| AT05 | **Windows 平台快捷键格式化、标题栏 CSS 规则与 macOS 零回归验收（`UI-01`、`UI-02`、`UI-03`）**：① `renderer-commands.test.mjs` 断言 `win32` 下搜索框与命令面板输出 `'Ctrl+K'`、`'Ctrl+S'`、`'Ctrl+Shift+S'`、`'Ctrl+Z'`、`'Ctrl+Y'` 且无 `'⌘'` 字符，缺省/`darwin` 保持原输出；② `workbench.css` 新增 `:root[data-platform="win32"] #titlebar`（左内边距 `16px`、右内边距 `>= 156px` 且兼容 `env(titlebar-area-x)`）且未改动默认 `#titlebar` 规则，`desktop.js` 非 `darwin` 隐藏默认菜单栏；③ macOS 本机真实 Electron `tests/e2e/workbench.test.mjs` 全绿，确认 `#titlebar`（`1440×40`）盒模型与 `'⌘ K'` 文案 100% 保持不变（Windows 实机 DPI 与三键视觉避让在阶段 2 `T-06` 核验）。 | T01、T02、T03、T05、T06 | `node --test tests/unit/renderer-commands.test.mjs`、`node --test tests/e2e/workbench.test.mjs` |
| AT06 | **离线用户手册 Windows 专题与 `1.0.11` 版本记录验收（`BP-05`、`AGENTS.md`）**：① `docs/user-manual.html` 包含 Windows 安装与 SmartScreen 指引、macOS/Windows 快捷键对照、exFAT/FAT32 U 盘备份导出、WPS 占用排查 FAQ 及双端离线换机说明，搜索框输入关键词过滤与高亮正常；② `VERSION_HISTORY` 首条为 `1.0.11`（共 12 条版本记录），应用版本弹窗展示一致。 | T01、T04、T05、T06 | `node --test tests/e2e/workbench.test.mjs` |
| AT07 | **全量回归、ASAR 清单核验、历史旧包保护与 macOS `1.0.11` StackPilot 交付（`BP-01`、`BP-04`）**：① `SCHEMA_VERSION === 1`，诸暨二楼 264 行历史节点 CSV 逐字节一致，`npm run probe:runtime` 与 `npm test` 100% 通过；② `out/make/squirrel.windows/x64/Setup.exe` 的 SHA-256 保持 `238f7fbce29159cc92866dfe2c9ff4f563383ae538c88cf53e32d5df608f59e5` 不变；③ `1.0.10` 已完整备份至 `data/rollback/1.0.10/` 并生成 `SHA256SUMS`；④ `npm run package -- --platform=darwin --arch=arm64` 成功产出 `1.0.11`，`app.asar` 清单含 `app-icon.ico`、`user-manual.html`、`platform-ui.js`、`win-fs.js` 且不含开发/测试目录与样本；⑤ StackPilot 刷新清单并启动后状态为 `running-managed`，标题栏显示 `版本 1.0.11`，临时文件清零。 | T01–T06 | `npm run probe:runtime`、`npm test`、`shasum -a 256 -c data/t16-evidence/SHA256SUMS`、`npx @electron/asar list`、StackPilot CLI |

---

## 5. 发布、Windows 同版构建交接、临时产物清理与回退预案

### 5.1 本机（macOS arm64）发布与托管更新步骤

1. **停机与 `1.0.10` 前置回退备份**：
   - 运行 `/Users/software/StackPilot/dist/stackpilot status map-marker-tool` 核对当前托管状态，执行 `/Users/software/StackPilot/dist/stackpilot down --wait map-marker-tool` 正常退出受管 `1.0.10` 应用（若界面存在未确认编辑提示，先按界面提示处理后再确认 `stopped`）。
   - 将当前有效 `out/地图标注-darwin-arm64/地图标注.app`、`package.json`、`package-lock.json` 完整备份至 `data/rollback/1.0.10/`，并生成 `data/rollback/1.0.10/SHA256SUMS`。
2. **打包、ASAR 核验与 StackPilot 刷新启动**：
   - 在仓库根目录运行 `npm run package -- --platform=darwin --arch=arm64`，由 `scripts/build.mjs` 自动将补丁版本从 `1.0.10` 递增至 `1.0.11`。
   - 核对 `package.json`、`package-lock.json`、`src/shared/version-history.js` 首条记录与 `地图标注.app/Contents/Info.plist` 版本号均为 `1.0.11`，并用 `npx @electron/asar list` 核验包内文件清单。
   - 刷新 StackPilot 清单后运行 `/Users/software/StackPilot/dist/stackpilot up --wait map-marker-tool` 与 `status` 核对 `running-managed`，确认桌面窗口标题栏显示 `版本 1.0.11`。
3. **阶段 2（Windows x64 `1.0.11` 同号构建与离线真机验收）交接规程**：
   - 遵循 `BP-01`、`AGENTS.md` 与 `scripts/build.mjs` 版本自增契约，双端同号 `1.0.11` 统一以**同一源码提交与同一发布前起始版本 `1.0.10`** 配对构建，可选两种执行环境：
     - **环境 A（局域网 / 本地 Windows x64 构建机）**：检出起始版本 `1.0.10` 的同源源码树，执行 `npm ci && npm test`（直接在真实 Windows 内核上运行含 `windows-compat.test.mjs` 在内的全量自动化测试），通过后运行 `npm run make -- --platform=win32 --arch=x64` 自增至 `1.0.11` 产出 `Setup.exe`（若先执行了 `npm run package -- --platform=win32 --arch=x64` 得到 `1.0.11` 应用目录，则制作安装包时运行 `npm run make -- --from-package --platform=win32 --arch=x64` 在同一隔离源码工作树使用默认 `out/` 中的应用包并沿用该版本）。执行全量测试前，按 README 将授权的测试样本放在同级 `stmc-map/` 目录；
     - **环境 B（GitHub Actions `windows-latest` 手动触发工作流）**：若本地暂无 Windows 开发机，可在远程仓库通过 `windows-latest` 运行上述相同 `npm ci && npm test` 与 `npm run make` 命令（运行测试前同样准备授权样本）并下载 `Setup.exe` 工件。
   - 将新产出的 `Setup.exe` 与 `MapMarkerTool-1.0.11-full.nupkg` 归档至独立版本目录（如 `data/win-release/1.0.11/`）并记录 `SHA256SUMS`，**严禁覆盖 `out/make/squirrel.windows/x64/Setup.exe` 历史 `1.0.0` 基线包**，随后在物理断网且无开发环境的干净 Windows 10/11 x64 真机逐项执行 [Windows环境核算清单](../design/地图标注桌面版Windows环境核算清单.md#32-端到端必测用例清单全流程断网执行) 的 `T-01` ~ `T-07`。
4. **临时产物清理**：
   - 各阶段结束及最终交付前，检查并彻底清理 `os.tmpdir()` 下的测试临时目录（`地图标注*`）、`.map-marker-*.tmp`、`.mapproject-backup-*` 及残留测试进程；保留原始底图样本、用户项目文件、历史 `1.0.0` 安装包、当前受管 `1.0.11` 应用包、`data/rollback/` 回退备份及验收证据。

### 5.2 失败与回退预案

1. **按发布阶段分级回退**：
   - **发布前测试阶段失败**：若 `npm run probe:runtime` 或 `npm test` 任一用例未通过，此时受管 `1.0.10` 尚未停机且版本未变更，**立即中止打包并定位修复代码**，不触碰运行中的托管应用。
   - **已停机备份、但应用包与版本号尚未改写时中断**：核对原 `out/地图标注-darwin-arm64/地图标注.app` 与 `package.json` 仍为 `1.0.10` 后，直接执行 `/Users/software/StackPilot/dist/stackpilot up --wait map-marker-tool` 恢复运行。
   - **打包中途失败或 `1.0.11` 托管启动/验收异常**：`scripts/build.mjs` 在 Forge 退出非 0 时会自动恢复 `package.json` 与 `package-lock.json`；若应用包已被部分改写或启动核验未通过，执行 `/Users/software/StackPilot/dist/stackpilot down --wait map-marker-tool`，从经 `SHA256SUMS` 核验的 `data/rollback/1.0.10/` 完整恢复 `地图标注.app`、`package.json`、`package-lock.json` 并回退源码改动，刷新 StackPilot 清单后重启恢复 `1.0.10` `running-managed` 状态。
2. **文件写入与删除数据安全回退**：
   - `commitExclusiveNewFile` / `commitExclusiveNewFileSync` 仅在 `open(..., 'wx')` 成功取得新建句柄后才设置 `created = true`，从根源上保证 `EEXIST` 或权限错误时绝不误删目标路径原有文件，而在磁盘写满（`ENOSPC`）时精确清理自建半成品；
   - `unlinkVerifiedWithRetry` 在无法读取非零 `ino` 或检测到 `dev:ino` 变化时立即中止物理删除，用户数据零丢失风险。
3. **运行环境权限预案**：Electron 集成/端到端测试、本地打包签名或 StackPilot CLI 若在默认沙箱内受阻，仅对单个受阻命令申请沙箱外运行，严禁跳过真实 Electron 验证或托管状态核验。

---

## 6. 计划变更控制

- 2026-12-07 经用户确认，T05 新增一个既有测试文件 `tests/e2e/scenarios/desktop-functions.mjs`，同步版本记录、手册断言和 Windows 专题搜索验证。AT01–AT07 判据沿用。

1. **允许的局部实现微调**：在不改变第 1 节需求边界与安全契约、第 2 节各任务 `write_files` 文件边界及第 4 节 AT01–AT07 量化通过标准的前提下，允许在所属文件内微调 `win-fs.js` 内部私有辅助函数拆分（保持每函数 ≤ 50 行）、错误提示措辞细节及离线用户手册 Windows 章节段落排版。
2. **必须暂停确认与重审的变更**：实施过程中若发现需要跨出任务声明的 `write_files` 边界、触碰第 1.3 节默认不修改清单（如修改 `forge.config.cjs` 的 `asar` 配置、修改 `ipc-contract.js` 拦截规则、升级 `SCHEMA_VERSION` 或改动 CSV 导出格式），或需调整 AT01–AT07 任一验收判据，执行者必须**立即暂停改码**，向用户说明原因与影响并取得确认，先修订本计划并重新通过计划结构与语义评审后再继续执行。

---

## 7. 执行与验收记录

本机阶段 1 于 2026-12-07 完成。验收环境为 macOS arm64，应用版本 `1.0.11`。Windows x64 原生构建及断网真机验收见下文。

| 范围 | 实际结果 | 证据 |
| --- | --- | --- |
| AT01–AT04 文件系统、锁重试、CLI 与系统集成 | 通过本机自动化。测试覆盖硬链接失败后的独占写入、备份字节和 SQLite 完整性、并发同名文件保护、另存为最终身份、写满后清理、`ino=0` 备份判重与拒删、覆盖授权重检、后台退出等待、特殊字符及 UNC URI、路径预算和二次启动目录解析。经过退避的覆盖每次都会复核授权状态。故障清理仅移除仍可确认为本次创建的半成品。 | [全量回归](../data/20261207-01-Windows环境加固-evidence/t06-npm-test.log) · [运行时探针](../data/20261207-01-Windows环境加固-evidence/t06-probe-runtime.log) |
| AT05–AT06 平台界面、版本与离线手册 | 通过快捷键单测和真实 Electron 验证。macOS 标题栏实测 1440×40，左、右留白为 120、150 px，搜索入口显示 `⌘ K`。Windows 快捷键按 `Ctrl` 格式化，标题栏右侧以 Overlay 可用区右缘计算并保留 156 px 下限。版本弹窗显示 12 条记录，首条 `1.0.11`。手册十项搜索含五个新增 Windows 主题，全部可过滤及高亮。默认浏览器打开失败时返回 `IO_ERROR`。 | [Electron 报告](../data/20261207-01-Windows环境加固-evidence/t06-e2e/report.json) · [离线手册](../docs/user-manual.html) |
| AT07 回归、ASAR、历史包及 StackPilot | 运行时探针 8/8，全量回归 163/163。诸暨二楼 264 行历史 CSV 逐字节一致，`SCHEMA_VERSION = 1`。构建前后历史 Windows `Setup.exe` 哈希均为 `238f7fbce29159cc92866dfe2c9ff4f563383ae538c88cf53e32d5df608f59e5`。已校验 `1.0.10` 回退备份的 268 项 SHA-256。macOS arm64 `1.0.11` 构建、签名及 ASAR 校验通过，94 个源文件和手册与工作区内容一致。StackPilot 刷新、启动后为 `running-managed`，实际窗口显示「版本 1.0.11」。 | [旧包校验](../data/20261207-01-Windows环境加固-evidence/historical-packages-after.log) · [回退 SHA-256](../data/rollback/1.0.10/SHA256SUMS) · [ASAR 校验](../data/20261207-01-Windows环境加固-evidence/package-version-check.log) · [托管状态](../data/20261207-01-Windows环境加固-evidence/stackpilot-final.json) · [界面核验](../data/20261207-01-Windows环境加固-evidence/managed-ui-verification.md) |
| 临时产物清理 | 已清理本轮基线、故障注入和完整回归的隔离目录，核对测试进程均已退出且无构建锁残留。保留本轮验收证据、Windows 源码交接包、正在运行的 `1.0.11` 和 `1.0.10` 回退包。 | [测试清理记录](../data/20261207-01-Windows环境加固-evidence/t06-cleanup.log) · [发布进程检查](../data/20261207-01-Windows环境加固-evidence/release-process-check.log) |
| 计划复审 | 用户确认将既有 E2E 版本、手册断言纳入 T05。修订后的计划通过结构检查和独立语义复审。 | [复审验收记录](../data/20261207-01-Windows环境加固-evidence/计划复审.md) |

### Windows x64 同版交接

使用隔离提交 `ed8e6ba6afd45832bf858299159cb9605d0d2968`，从应用起始版本 `1.0.10` 构建为 `1.0.11`。Git 交接包可独立克隆，已通过 `git bundle verify`、独立克隆和 `git fsck`，主开发工作树未生成提交。参见 [Windows 构建步骤](../data/20261207-01-Windows环境加固-evidence/t06-windows-handoff.md) 和 [源码交接包](../data/20261207-01-Windows环境加固-evidence/t06-source.bundle)。

阶段 2 待在 Windows x64 构建机产出同号安装包，并在干净断网的 Windows 10/11 x64 真机执行核算清单 T-01～T-07。原生内核文件锁、FAT32/exFAT、UNC 共享盘、系统菜单与标题栏缩放、Squirrel 安装升级和双向离线换机以该阶段结果为准。

2026-12-07 已用同一锁定提交生成 Windows x64 `1.0.11` 交叉构建安装包，完成 PE、内嵌载荷、发布清单及 ASAR 校验。Windows 原生构建和断网真机安装仍待验收。 [安装包](../data/win-release/1.0.11/Setup.exe) · [核验记录](../data/win-release/1.0.11/验收记录.md)
