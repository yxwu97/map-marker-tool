# 地图标注桌面版开发指南

## 项目目标

本项目是基于 Electron 的离线地图标注工具，支持导入 STCM 和 STCMX 楼层底图、标注书架和区域，以及保存、导出和备份。一个 `.mapproject` 文件保存多层底图和标注数据。交付可运行、可维护并符合本项目规范的改动，编码细则见 [code_rule.md](code_rule.md)。

## 开发范围与验收

- 开工前明确本轮目标、范围和实际验收标准。优先复用现有实现，保留已有项目文件、旧格式和调用方依赖的行为。需扩大已确认范围或改变验收标准时，先说明影响并取得确认。
- 修改集中在需求涉及的文件和方法。需调整已有接口、删除方法或重写文件时，先核对调用关系和兼容性。交付时给出可复核的文件位置、差异及真实验证结果。
- 仅在用户明确要求创建 `prompt` 文件时，才在 `prompt/` 下新增文件，记录需求、Bug 描述及分析。实施步骤、执行状态和验收安排存入 `plan/`。文件名按 Codex 全局 `AGENTS.md` 的日期、顺序号和摘要约定生成。

## 技术栈和目录

| 路径 | 职责 |
| --- | --- |
| `src/main/` | Electron 主进程、窗口、IPC、文件授权和项目后台进程管理 |
| `src/preload/` | 通过 `contextBridge` 暴露受限的 `window.mapMarker` 接口 |
| `src/renderer/` | 原生 HTML、CSS、JavaScript 工作台与 Canvas 绘制 |
| `src/worker/` | 项目业务、`node:sqlite` 持久化与后台计算 |
| `src/shared/`、`src/legacy/` | 共享契约、地图与标注逻辑、导出与旧数据迁移 |
| `tests/`、`scripts/`、`design/` | 单元、集成和桌面端到端测试，运行工具及设计基线 |
| `forge.config.cjs`、`.stackpilot/system.yaml` | Electron Forge 打包配置、macOS 桌面应用托管清单 |

使用 Node.js 24 和 npm，Electron、Forge 和其他依赖版本以 `package.json`、`package-lock.json` 为准。应用使用本地文件和 SQLite 保持离线运行。

## 启动、验证与本机交付

- 开发运行用 `npm start`。运行时探针用 `npm run probe:runtime`，自动测试用 `npm test`。性能变更按需运行 `node scripts/benchmark-scale.mjs`。Electron 测试需要可启动桌面进程的会话，地图样本来自上一级工作区的 `stmc-map/`。
- macOS arm64 的打包态应用通过 StackPilot 启停。打包、登记、状态查询和正常退出命令见 [README.md 的 StackPilot 章节](README.md#stackpilot-托管macos-arm64)。重打包前先正常退出受管应用。界面若提示处理未保存的编辑，按界面选择后再次核对状态。
- 每轮修改完成后，使用 `npm run package` 构建 macOS arm64 应用并发布到 StackPilot。刷新工作区清单后实际启动，核对托管状态和界面标题栏中的应用版本再交付。
- 应用版本采用 `x.x.x`。每次成功构建自动递增补丁位，保持 `package.json`、`package-lock.json`、应用包和界面版本一致。复用已构建应用制作安装包时沿用该应用版本。
- 项目在 [docs/user-manual.html](docs/user-manual.html) 维护带搜索和 FAQ 的离线用户手册，在 [src/shared/version-history.js](src/shared/version-history.js) 维护版本记录。每次版本更新涉及功能、界面交互或使用方式变更时，必须同步更新用户手册和版本记录后再打包交付。
- 变更按实际影响验证。涉及项目文件读写、迁移或发布时，使用样本或副本检查兼容性，并核对 SQLite 完整性、外键或导出结果。使用到真实桌面或安装包时，记录对应平台、版本和通过情况。

## 编码、异常和日志

- 按现有主进程、预加载、渲染进程和后台进程分工组织实现。保持 Electron 隔离设置及 IPC 文件授权边界，错误沿用现有 `AppError` 和错误码。
- 源码、配置、日志和用户可见错误统一使用 UTF-8，源码和配置使用无 BOM 格式。记录必要的操作结果和异常上下文，保留中文可读性，日志避免包含凭据、用户文件内容等敏感信息。

## 临时产物管理

- 开发、构建和测试各阶段结束时检查并清理已确认无用的本任务临时文件、缓存、重复构建和测试进程。按路径及进程身份确认归属，验证完成后确认已收口。
- 保留用户原始地图和项目文件、有效安装包、StackPilot 当前引用的应用包、验收证据和必要回退备份。
- PPT、Word、Excel、PDF 等文档需使用办公软件操作时统一使用 WPS Office，默认宋体。交付时提醒可清理的临时脚本、预览图、中间文件及校验报告的位置，待用户要求后清理。
