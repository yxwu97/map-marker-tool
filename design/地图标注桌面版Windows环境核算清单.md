# 地图标注桌面版 Windows 环境核算清单

2026-12-07 · 基线版本 `1.0.10`（Electron `45.6.0` · Node.js `>=24.0.0`） · 适用于 Windows 编译版交付前预检与真机验收

## 1. 核算目标与交付边界

本清单面向**同一套源码分别编译产出 macOS 版与 Windows 版可执行程序**的交付模式，不涉及将开发环境迁移至 Windows。系统在 macOS 完成功能验证后，通过本清单对 Windows 编译产物（`Setup.exe` 离线安装包，或包含同目录 `resources/` 与运行时依赖的完整应用目录归档，`MapMarkerTool.exe` 不作为脱离同目录资源的裸单文件分发）进行上线前核算。

核算分为两个闭环阶段：
1. **编译前静态核算与代码加固**：消除路径大小写、非 NTFS 硬链接回退竞态、不可靠 `ino` 物理误删、Windows 文件占用锁、二次启动相对路径基准及无边框标题栏遮挡等跨平台差异。
2. **Windows 编译版离线真机验收**：将指定源码提交构建出的新版安装包（绑定版本号与 SHA-256，严禁混用 `out/` 下历史 `1.0.0` 旧候选包）置于**无开发环境的干净 Windows 10/11 x64 桌面断网（离线）环境**，覆盖多 DPI 缩放、外部存储介质及 **macOS ↔ Windows 双向换机**（闭环总计划 `A01` / `T16` 待办项）。

---

## 2. Windows 环境核算清单（按检查类）

### 2.1 构建与打包产物（Build & Packaging）

| 编号 | 风险 | 检查类 | 检查内容（含代码落点） | 检查目标 | 修改方案 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| BP-01 | 高 | 构建与打包 | Windows 安装包构建链路与双端版本配对<br>[forge.config.cjs](../forge.config.cjs#L36-L46) · [build.mjs](../scripts/build.mjs#L17-L35) | 稳定产出 Windows 安装包，双端同版发布号严格对齐，保留历史旧包供升级对照且不破坏 macOS 打包流程 | `build.mjs` 对每次非复用构建均会自增补丁号：同一发布若要求双端同号，须从**同一源码提交与同一发布前起始版本**在双端隔离工作树分别构建（同平台基于已打包目录打安装包时传 `--from-package` 沿用该版本号）；在 Windows x64（Node.js 24）执行 `npm ci` 与 `npm run make -- --platform=win32 --arch=x64`，按版本号与 `SHA256SUMS` 分别归档升级前后安装包（保留历史 `1.0.0` `Setup.exe` 作升级基线，防同名覆盖）；如需免安装版可补充 `@electron-forge/maker-zip`（交付完整应用目录）。 | [ ] |
| BP-02 | 中 | 构建与打包 | 中文 `productName` 与 Squirrel 安装元数据兼容<br>[package.json](../package.json#L3) · [forge.config.cjs](../forge.config.cjs#L39-L45) | 安装目录、开始菜单/桌面快捷方式、控制面板卸载项名称无乱码，应用数据目录读写正常 | 保持 Squirrel `name` 与 `exe` 为英文（`MapMarkerTool` / `MapMarkerTool.exe`）；在 Windows 真机核对 `productName`（`"地图标注"`）生成的快捷方式名及 `%APPDATA%\地图标注` 目录访问。 | [ ] |
| BP-03 | 高 | 构建与打包 | `asar: true` 下嵌套后台进程与计算线程加载<br>[forge.config.cjs](../forge.config.cjs#L9) · [desktop.js](../src/main/desktop.js#L82) · [compute/index.js](../src/worker/compute/index.js#L24) · [compute/tasks.js](../src/worker/compute/tasks.js#L1-L8) | Windows 打包态下 `utilityProcess.fork` + `node:worker_threads` + `node:sqlite` 可正常启动、通信、取消终止及重建 | 先保持现有 `asar: true` 配置在 Windows 打包态实测识别、取消、重跑与 CSV 导出；**仅当实测确认 `app.asar` 内 ESM 线程模块解析故障时**才启用解包方案，且解包范围须完整覆盖线程相对导入依赖树（`{ unpack: '**/src/{worker,shared,legacy}/**' }`）并修正 worker 入口路径，严禁仅解包 `src/worker/**` 导致 `src/shared` / `src/legacy` 相对导入断裂，修改后须用新安装包完整复验。 | [ ] |
| BP-04 | 中 | 构建与打包 | ASAR 忽略规则与内置静态资源完整性<br>[forge.config.cjs](../forge.config.cjs#L24-L28) · [desktop.js](../src/main/desktop.js#L21-L23) | `resources/app.asar` 未混入 `data/`、`out/`、`.mapproject` 等开发文件，且完整保留 `app-icon.ico` 与 `docs/user-manual.html` | Windows 构建完成后执行 `npx @electron/asar list resources/app.asar` 核对打包清单，确认忽略正则在 Windows 构建路径下完全生效。 | [ ] |
| BP-05 | 低 | 构建与打包 | Windows 代码签名与 SmartScreen 提示 | 终端用户下载运行 `Setup.exe` / `MapMarkerTool.exe` 时安装启动流程顺畅可控 | 正式对外分发时在 `maker-squirrel` 配置 Windows 代码签名证书；未签名阶段在用户手册补充 SmartScreen「更多信息 → 仍要运行」指引。 | [ ] |

### 2.2 安装、启动与生命周期（Install & Lifecycle）

| 编号 | 风险 | 检查类 | 检查内容（含代码落点） | 检查目标 | 修改方案 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| IL-01 | 中 | 安装与生命周期 | Squirrel 安装/更新/卸载钩子与单实例锁<br>[index.js](../src/main/index.js#L27-L41) | 安装、覆盖升级、卸载过程无异常弹窗；运行中再次点击图标能唤醒原窗口而非多开 | 保持 `squirrelStartup \|\| !app.requestSingleInstanceLock()` 顶层早退；在 Windows 实测首次安装、带旧数据覆盖升级、卸载及二次启动聚焦。 | [ ] |
| IL-02 | 中 | 安装与生命周期 | 命令行与二次启动文件传参解析<br>[index.js](../src/main/index.js#L11-L13) · [index.js](../src/main/index.js#L37-L41) | 首次或二次启动通过命令行/文件关联传入含空格、中文、相对路径的 `.mapproject` 时均能定位到正确项目 | 增强 `projectPath(argv, baseDir)`：跳过 `process.execPath`、应用入口和 `--*` 标志参数（含 `--squirrel-*`）；**首次启动以 `process.cwd()` 为 `baseDir`，`second-instance` 事件读取回调第三个参数 `workingDirectory` 为 `baseDir`**，执行 `resolve(baseDir, candidate)` 后校验 `.mapproject` 后缀，避免主实例按自身工作目录误解析二次启动的相对路径；以两个不同目录下的同名测试项目副本验收。 | [ ] |
| IL-03 | 中 | 安装与生命周期 | 窗口关闭未保存拦截与进程彻底退出<br>[index.js](../src/main/index.js#L43) · [desktop.js](../src/main/desktop.js#L164-L174) | 点击右上角 `×`、`Alt+F4`、任务栏关闭窗口均可触发草稿未保存确认；确认退出后后台无残留进程 | 实测三种关闭方式下的拦截恢复与确认退出；退出后通过 Windows 任务管理器确认无残留 `MapMarkerTool.exe` 及后台 `utilityProcess`。 | [ ] |

### 2.3 路径、文件系统与存储介质（Path & Filesystem）

| 编号 | 风险 | 检查类 | 检查内容（含代码落点） | 检查目标 | 修改方案 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| PF-01 | 高 | 路径与文件系统 | Windows 路径大小写不敏感比对<br>[backup.js](../src/worker/db/backup.js#L53-L56) · [desktop.js](../src/main/desktop.js#L313) · [files.js](../src/main/files.js#L63) | 盘符或目录大小写不同（如 `C:\Proj\a.mapproject` 与 `c:\proj\A.mapproject`）时，同文件防覆盖与删除校验准确无误 | 统一提取跨平台路径比较辅助函数（`win32` 下对 `realpath` 结果做 `.toLowerCase()`），替换 `backup.js` 中 `realpathSync(source) === normalizedTarget` 和 `desktop.js` 中 `identity.path !== path` 的区分大小写判断。 | [ ] |
| PF-02 | 高 | 路径与文件系统 | SQLite URI 模式打开特殊 Windows 路径<br>[connection.js](../src/worker/db/connection.js#L100) | 包含中文、空格、`#`、`%`、括号以及 UNC 网络共享路径（`\\server\share\...`）的项目均可正常读写 | 实测 `pathToFileURL(resolve(filename)).href + '?mode=...'` 在本地多盘符特殊字符目录及 UNC 路径下的 `DatabaseSync` 打开行为，补充 Windows 路径格式单元测试。 | [ ] |
| PF-03 | 高 | 路径与文件系统 | 新建文件硬链接在非 NTFS 存储介质上的防覆盖兼容<br>[files.js](../src/main/files.js#L185-L188) · [backup.js](../src/worker/db/backup.js#L153-L158) · [desktop.js](../src/main/desktop.js#L239-L246) | 向 FAT32 / exFAT（常见 U 盘）或 SMB 共享执行新建导出、备份、另存为时不报错，且**严格保持新建绝不静默覆盖并发同名文件的原子安全契约** | **严禁回退至 `rename` / `renameSync`**（Windows 下 `rename` 含 `MOVEFILE_REPLACE_EXISTING`，存在检查后瞬间出现同名文件被未授权覆盖的 TOCTOU 漏洞）。当新建分支（`!observed` / `!replace`）的 `link` / `linkSync` 抛出不支持硬链接错误码（`EPERM` / `ENOTSUP` / `EXDEV` / `EINVAL` / `ENOSYS`）时：① 改用内核级拒绝同名目标的独占复制 `copyFile` / `copyFileSync(tmp, target, constants.COPYFILE_EXCL)` 并对 `target` 执行 `fsync`（遇 `EEXIST` 直接拒绝并保留原文件；仅在复制本身半途失败如 `ENOSPC` 时清理自建半成品）；② **另存为改用复制后须对最终 `target` 重新 `statSync` 取得 `fileKey`**，防止沿用临时文件 `ino` 导致 `attachSavedCopy` 身份校验失败；③ 若介质连独占创建复制亦不支持，保留现场并提示更换保存位置。以“提交前出现同名文件、原内容完整保留”为单测与真机验收条件。 | [ ] |
| PF-04 | 高 | 路径与文件系统 | 非 NTFS 介质 `ino === 0n` 时的同文件判重与物理删除保护分离<br>[files.js](../src/main/files.js#L67) · [backup.js](../src/worker/db/backup.js#L68-L74) · [desktop.js](../src/main/desktop.js#L59-L61) · [desktop.js](../src/main/desktop.js#L305-L335) | 在 `ino` 返回 `0n` 的介质上：既不将两个不同文件误判为同一文件，也**绝不在物理删除时因退化为路径比对而误删被替换的文件** | 将两类用途严格分离：① **防自覆盖定位（`backup.js:checkTarget`）**：仅当 `sourceIdentity.ino > 0n && targetEntry.ino > 0n` 时按 `dev + ino` 判定同文件，`ino === 0n` 时依赖 `PF-01` 大小写归一化的 `realpath` 比对；② **物理删除身份保护（`desktop.js:sameFile` 与 `deleteRecentFile`）**：**严禁回退为路径相等**，`sameFile` 必须要求 `first.ino > 0n && second.ino > 0n && first.dev === second.dev && first.ino === second.ino`；当介质无法提供可靠文件身份（`ino === 0n` 或缺失 `entry.fileKey`）时，拒绝执行磁盘 `unlink`/`rm`（保留磁盘文件，仅允许移除最近记录并提示用户手动删除），并用同路径替换的项目副本验证防误删。 | [ ] |
| PF-05 | 中 | 路径与文件系统 | 默认项目目录 OneDrive 重定向与 MAX_PATH 限制<br>[desktop.js](../src/main/desktop.js#L47) · [desktop.js](../src/main/desktop.js#L86) | 系统 `Documents` 被 OneDrive 接管或目录层级较深时，新建与保存有稳定表现或明确提示 | 校验完整目标路径长度，在 Windows 未启用长路径且接近 `260` 字符上限（如 `>= 245`）时提前提示缩短路径；若检测到同步盘占用报 `EBUSY`/`EPERM`，返回可理解的占用提示。 | [ ] |

### 2.4 文件锁、原子覆盖与句柄释放（File Lock & Concurrency）

| 编号 | 风险 | 检查类 | 检查内容（含代码落点） | 检查目标 | 修改方案 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| FL-01 | 高 | 文件锁与句柄 | 原子覆盖 `rename` 受杀毒扫描或外部程序占用影响<br>[files.js](../src/main/files.js#L186) · [preferences.js](../src/main/preferences.js#L77) · [desktop.js](../src/main/desktop.js#L70) · [backup.js](../src/worker/db/backup.js#L155) | 高频写 `workspace-preferences.json`、提取手册或覆盖导出文件时，不因 Defender 瞬时扫描锁偶发失败；若被 Excel/WPS 持续打开则提示清晰且无 `.tmp` 残留 | 封装带短退避重试的原子重命名工具（`win32` 下遇 `EPERM` / `EBUSY` / `EACCES` 重试 4 次，间隔 `40ms~160ms`）；重试耗尽后确保 `finally` 清理临时文件并提示“目标文件正被其他程序占用，请关闭后重试”。 | [ ] |
| FL-02 | 高 | 文件锁与句柄 | 关闭、另存为切换、删除最近项目时的 SQLite 句柄释放与删除重试复核<br>[desktop.js](../src/main/desktop.js#L266) · [desktop.js](../src/main/desktop.js#L305-L335) · [connection.js](../src/worker/db/connection.js#L139) | 关闭项目后立即删除本地 `.mapproject`（含 `-wal`/`-shm`）、另存为切换主机或建库失败回滚时，不触发占用报错，且重试期间文件若被替换绝不误删 | 确保 `host.detach()` 等待后台进程彻底关闭 `DatabaseSync` 连接后再返回；对 `deleteRecentFile` 中的 `unlink`/`rm` 增加 `win32` 短退避重试，但**每次重试删除前必须重新 `lstat` 并通过可靠文件身份（`ino > 0n` 的 `dev:ino`）复核目标及辅助文件未被替换**，身份变化或不可确认时立即中止删除并保留磁盘文件。 | [ ] |

### 2.5 窗口、高分屏 DPI 与键鼠交互（UI, DPI & Input）

| 编号 | 风险 | 检查类 | 检查内容（含代码落点） | 检查目标 | 修改方案 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| UI-01 | 中 | 窗口与交互 | Windows `titleBarOverlay` 控制按钮遮挡与左右留白<br>[desktop.js](../src/main/desktop.js#L139-L141) · [workbench.css](../src/renderer/workbench/styles/workbench.css#L62) | 在 100%/125%/150%/200% 缩放及最小窗口宽度 `820px` 下，右上角最小化/最大化/关闭按钮不遮挡「用户手册 / 版本号」，左侧无多余红绿灯空白 | 在 `preload` 暴露只读 `platform`，渲染端在根元素标记 `data-platform="win32"`；Windows 下将 `#titlebar` 左内边距由 `120px` 收窄为 `16px`，右内边距优先使用 `env(titlebar-area-x)` / 充足安全宽度避让系统按钮。 | [ ] |
| UI-02 | 低 | 窗口与交互 | 界面快捷键文案与操作系统习惯一致<br>[index.html](../src/renderer/workbench/index.html#L22) · [registry.js](../src/renderer/commands/registry.js#L38-L112) | Windows 版界面显示 `Ctrl+K`、`Ctrl+S`、`Ctrl+Z`、`Ctrl+Y`，不显示 macOS 专属符号 `⌘` | 保持 [navigation.js](../src/renderer/commands/navigation.js#L29) 现有的 `metaKey \|\| ctrlKey` 逻辑不变，按运行平台格式化顶部搜索框 `<kbd>` 和命令面板中的快捷键展示文案。 | [ ] |
| UI-03 | 中 | 窗口与交互 | Windows 默认应用菜单栏与 `Alt` 键行为<br>[desktop.js](../src/main/desktop.js#L142-L150) | 按下 `Alt` 键不会弹出英文 Electron 默认菜单栏，不挤压自定义标题栏布局 | 非 macOS 平台在应用初始化时设置 `Menu.setApplicationMenu(null)` 或对窗口设置 `autoHideMenuBar: true` + `window.setMenuBarVisibility(false)`。 | [ ] |
| UI-04 | 中 | 窗口与交互 | 非整数缩放比（125% / 150% / 175%）下 Canvas 清晰度与拾取精度<br>[draw.js](../src/renderer/canvas/draw.js#L230) · [draw.js](../src/renderer/canvas/draw.js#L305) | Windows 常见非整数 DPI 下底图与标注线条清晰，框选、拖拽书架四角、测量与小地图定位无坐标偏移 | 在 125% 与 150% 系统缩放下实测画布缩放平移与四角编辑；核对物理像素尺寸取整与 CSS 像素事件坐标换算一致。 | [ ] |
| UI-05 | 低 | 窗口与交互 | Windows 中文字体回退与 Unicode 图标字形渲染<br>[workbench.css](../src/renderer/workbench/styles/workbench.css#L3) · [index.html](../src/renderer/workbench/index.html#L21-L38) | `Microsoft YaHei` 字体下按钮不截断、不换行，导航栏图标（`⌂`、`⌕`、`▤`、`⚙`、`↶`）无缺字或基线偏移 | 真机核对各面板字号行高与图标显示；若部分 Windows 版本下 Unicode 符号字形不一致，统一替换为与画布工具条一致的内联 SVG 图标。 | [ ] |
| UI-06 | 中 | 窗口与交互 | Windows 中文输入法（IME）组合态按键隔离<br>[navigation.js](../src/renderer/commands/navigation.js#L28) | 使用微软拼音/搜狗输入法输入中文选词时，按 `Enter`、`Esc`、`Space` 不会误触发画布或工作台快捷键 | 保持 `event.isComposing \|\| event.key === 'Process'` 拦截；在 Windows 实测属性面板、命名弹窗及命令搜索框的中文输入与取消。 | [ ] |

### 2.6 系统集成与产物兼容性（OS Integration & Outputs）

| 编号 | 风险 | 检查类 | 检查内容（含代码落点） | 检查目标 | 修改方案 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| OS-01 | 中 | 系统集成 | 离线用户手册提取打开与外部链接唤起<br>[desktop.js](../src/main/desktop.js#L63-L76) · [desktop.js](../src/main/desktop.js#L486-L488) | 打包态点击「用户手册」可在 Windows 默认浏览器正常打开且搜索/FAQ 可用；官网与仓库外链正常跳转 | 实测中文 Windows 用户名路径下 `userData\docs\user-manual.html` 的写入与 `shell.openPath` 返回值；若返回非空错误字符串，转换并提示用户检查默认浏览器设置。 | [ ] |
| OS-02 | 低 | 系统集成 | 资源管理器定位导出成果与最近项目<br>[desktop.js](../src/main/desktop.js#L454) · [desktop.js](../src/main/desktop.js#L479) | 点击「在文件夹中显示」能唤起 Windows 资源管理器并准确高亮目标文件 | 确保传入 `shell.showItemInFolder` 的路径经过 `path.resolve` 规范化为 Windows 原生反斜杠分隔符格式。 | [ ] |
| OS-03 | 中 | 系统集成 | 导出 CSV / JSON / PNG 在 Windows 办公与看图软件中的兼容性<br>[exports/index.js](../src/shared/exports/index.js#L81-L82) | 节点 CSV 用 Windows 版 WPS Office 直接双击打开中文无乱码、列分隔正确；JSON UTF-8 无 BOM；PNG 尺寸校验与预览正常 | 当前节点 CSV 已采用 `UTF-8 BOM (\ufeff)` + `CRLF (\r\n)`；遵循项目 `AGENTS.md` 规范，在离线 Windows 真机**以 WPS Office 为必测办公软件基线**（Microsoft Excel 作为可选兼容补充）双击打开核验编码和小数精度。 | [ ] |

---

## 3. Windows 编译版真机验收矩阵

### 3.1 构建身份绑定与离线验收环境约束

- **产物构建与身份绑定**：
  - 从指定 Git 提交在 Windows x64（Node.js 24）执行 `npm ci`、`npm run make -- --platform=win32 --arch=x64`（若与 macOS 同版发布，按 `BP-01` 从同一发布前起始版本隔离构建以保持版本号一致）。
  - 保留历史 `1.0.0` 候选 `Setup.exe`（`sha256=238f7fbc...`）专供覆盖升级前基线使用，**严禁在未核对版本与哈希的情况下直接取用 `out/` 目录既有旧包**。
  - 验收报告必须同时记录：**源码提交 SHA、安装包文件名与 SHA-256、内嵌 `.nupkg` 版本号、界面标题栏实测版本号、目标机 Windows 版本/内部版本号**。
- **纯净断网（离线）要求**：
  - 所有端到端真机用例均须在**无 Node.js / Git / Electron 开发环境、且已物理断网（禁用网卡/拔除网线并关闭 Wi-Fi）的干净 Windows x64 桌面**中执行，验证安装包离线安装与离线全流程运行无任何外部网络依赖。
- **建议验收环境组合**：
  - **操作系统**：Windows 10 22H2（x64）、Windows 11 23H2/24H2（x64）
  - **显示缩放**：`100%`（1920×1080）、`125%` 或 `150%`（高分屏笔记本常见默认缩放）
  - **存储路径覆盖**：
    - 本地系统盘与数据盘（`C:\`、`D:\`，含中文、空格、`#`、`()` 目录名）
    - OneDrive 接管的 `Documents` 默认文档目录（离线缓存态）
    - 外部移动存储（exFAT / FAT32 格式 U 盘）
    - 局域网无外网隔离共享目录（`\\server\share\...` 或映射驱动器，单独测跨协议文件读写，完成后恢复纯单机断网）
  - **外部软件联动**：Windows 默认浏览器（Edge / Chrome，离线打开本地 HTML 手册）、**WPS Office**（必测基线；Microsoft Excel 可选）、Windows 系统看图工具、Windows Defender 实时保护开启状态

### 3.2 端到端必测用例清单（全流程断网执行）

- [ ] **T-01 离线安装、旧版升级与卸载**（关联 `BP-01, BP-02, BP-05, IL-01` · 对应总计划 `A01`）：在干净断网 Windows x64 机器先安装留存旧版 `Setup.exe`（如 `1.0.0`）并创建测试项目 → 执行本轮新构建 `Setup.exe` 覆盖升级 → 启动核对标题栏版本号与本轮构建版本及 SHA-256 记录完全一致 → 验证最近项目记录、历史数据与快捷方式中文名完好 → 执行卸载并复验全新安装本轮 `Setup.exe`。
- [ ] **T-02 项目生命周期、命令行相对路径与防误删**（关联 `IL-02, IL-03, PF-01, PF-02, PF-04, PF-05, FL-02` · 对应总计划 `A02–A05`）：在默认目录新建项目 → 在 `D:\测试 项目 (1)\#2F\` 打开/导入本地 `.stcm` 与 `.stcmx` 样本 → 编辑草稿、撤销重做、保存 → 保持主窗口运行，分别从两个含同名 `.mapproject` 副本的不同工作目录以相对路径执行命令行唤起，确认按调用端工作目录精准打开对应副本 → 另存为到新文件 → 关闭项目并在项目中心验证：① 正常删除本地项目及 `-wal`/`-shm`；② 同路径文件被外部替换或位于不可确认 `ino` 的介质时，拒绝误删磁盘文件。
- [ ] **T-03 打包态重计算、取消与线程重建**（关联 `BP-03, BP-04` · 对应总计划 `A10`）：在断网打包态触发全图识别、框选识别、底图对齐与替换底图；在识别进行中点击取消，紧接着再次发起识别并导出节点 CSV，验证 `app.asar` 下后台 `utilityProcess` 与 `worker_threads` 终止及重建稳定。
- [ ] **T-04 跨介质防覆盖备份、导出与离线手册**（关联 `PF-03, OS-01, OS-02, OS-03` · 对应总计划 `A06–A09`）：将项目备份、另存为及四类导出成果（节点 CSV、区域 JSON、区域裁图 PNG、整图 PNG）分别保存至本地 `D:\` 与 exFAT U 盘；验证新建保存过程中若目标路径已出现未授权同名文件时拒绝覆盖并完整保留原文件内容；点击「在文件夹中显示」定位高亮文件，用 **WPS Office** 双击打开 CSV 核验无乱码与精度一致，点击「用户手册」验证离线浏览器正常打开且搜索/FAQ 可用。
- [ ] **T-05 占用冲突与异常恢复**（关联 `FL-01` · 对应总计划 `A07`）：在 **WPS Office** 中打开已导出的 `nodes.csv` 保持文件锁占用状态，从应用再次确认覆盖导出同名文件，验证短退避重试耗尽后占用报错提示明确、应用不崩溃、原文件未损坏且目录无 `.map-marker-*.tmp` 残留。
- [ ] **T-06 高分屏、标题栏与输入法交互**（关联 `UI-01 ~ UI-06` · 对应总计划 `A02–A05`）：在 `150%` 缩放下将窗口缩至最小尺寸（`820×610`）及最大化，检查标题栏左右留白合理、右侧系统控制按钮不遮挡「用户手册 / 版本号」、按 `Alt` 不弹出默认英文菜单栏、界面快捷键显示 `Ctrl`、中文输入法选词按 `Enter`/`Esc`/`Space` 无快捷键误触、未保存状态下按 `Alt+F4` 正常弹出保存确认且确认退出后任务管理器无残留进程。
- [ ] **T-07 macOS ↔ Windows 双向离线换机验证**（关联 `BP-01, PF-02, PF-03` · 对应总计划 `A01, A09`）：① 将 macOS 端制作并通过完整性校验的 `.mapproject` 备份离线拷入断网 Windows 测试机，打开核对多层底图、书架/区域标注及已冻结发布 CSV 一致，继续派生/编辑草稿并保存，再从 Windows 端制作新备份；② 将 Windows 生成的 `.mapproject` 备份拷回 macOS 打开，核验 SQLite `integrity_check` 与 `foreign_key_check` 均为通过，且可继续编辑保存草稿。

---

## 4. 代码加固实施优先级

1. **P0（产出 Windows 正式包前必改）**
   - `PF-03`：`files.js` 与 `backup.js` 中新建输出遇非硬链接介质时改用 `COPYFILE_EXCL` 独占复制 + `fsync`（严禁回退 `rename` 覆盖未授权同名文件），并在另存为复制后对最终目标重取 `fileKey` 身份。
   - `PF-01` & `PF-04`：Windows 路径大小写归一化比对；分离 `checkTarget` 同文件判重（要求 `ino > 0n`）与 `deleteRecentFile` 物理删除保护（身份不可确认时保留磁盘文件，严禁退化为路径相等删除）。
   - `FL-01` & `FL-02`：Windows 下已授权原子覆盖 `rename` 的短退避重试，以及 `host.detach()` 句柄彻底释放与每次删除重试前的可靠文件身份复核。
   - `BP-01` & `BP-03`：按配对起始版本构建并归档 Windows 安装包（保留旧版基线包），在断网打包态实测 `asar` + `utilityProcess` + `worker_threads` + `node:sqlite`（仅在确认模块解析故障时才整体解包 `src/{worker,shared,legacy}`）。
2. **P1（Windows 桌面交互体验对齐）**
   - `UI-01`、`UI-02`、`UI-03`：标题栏左右留白与 Overlay 避让、快捷键提示按平台显示 `Ctrl`、隐藏 Windows 默认菜单栏。
   - `IL-02` & `OS-02`：首次/二次启动（含 `second-instance` 的 `workingDirectory` 基准）命令行路径解析、`showItemInFolder` 路径规范化。
3. **P2（分发体验增强）**
   - `PF-05`、`UI-05`、`BP-05`：超长路径前置提醒、Unicode 字符图标统一 SVG 化、Windows 代码签名配置。

---

## 5. Skill 化沉淀结构定义（后续复用规范）

本核算清单采用标准化四要素（**检查类、检查内容、检查目标、修改方案**），后续可直接抽离为跨项目通用的 Electron/桌面端跨平台发布核查技能（遵循个人技能命名约定，建议命名 `ewan-win-release-audit`）：

| Skill 组成部分 | 职责说明 |
| --- | --- |
| `SKILL.md` | 定义标准工作流：① 扫描工程打包配置与主进程/文件模块 → ② 按 6 大检查类输出项目专属核算表 → ③ 按 P0/P1 修复跨平台代码差异 → ④ 生成绑定构建哈希的离线真机验收打勾表。 |
| `references/checklist-template.md` | 沉淀本文件中的 6 大通用检查类（`BP` / `IL` / `PF` / `FL` / `UI` / `OS`）、检查目标与标准修复模式（如非硬链接介质 `COPYFILE_EXCL` 独占防覆盖回退、可靠文件身份删除保护、Windows 原子覆盖退避重试、二次启动 `workingDirectory` 解析、路径大小写归一化、无边框标题栏避让）。 |
| `scripts/scan-win-risks.mjs` | 自动检索目标源码中的高危跨平台特征：`link(` / `linkSync(`、`rename(` / `renameSync(`、`ino` 零值判断、`realpath` 直接字符串比较、`second-instance` 参数签名、`pathToFileURL` + SQLite、`utilityProcess` / `worker_threads` + `asar`、`titleBarOverlay`、硬编码 `⌘`、`shell.openPath` / `showItemInFolder` 等，直接输出待核查文件与行号。 |
