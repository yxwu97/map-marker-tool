# 地图标注桌面版 Claude Code 指南

@AGENTS.md
@code_rule.md

## 常用命令

在项目根目录执行。依赖缺失时用 Node.js 24 和 npm 运行 `npm ci`。

```sh
npm start
npm run probe:runtime
npm test
npm run package -- --platform=darwin --arch=arm64
```

已打包的 macOS arm64 应用由 StackPilot 托管。登记工作区后可执行 `stackpilot up --wait map-marker-tool`、`stackpilot status map-marker-tool` 和 `stackpilot down --wait map-marker-tool`。构建、路径和正常退出说明见 [README.md 的 StackPilot 章节](README.md#stackpilot-托管macos-arm64)。

## 修改入口

- 改界面或操作流程，先看 `src/renderer/workbench/`、`src/renderer/canvas/` 和 `src/renderer/commands/`。
- 改桌面行为或文件选择，沿 `src/main/`、`src/preload/index.cjs` 和 `src/shared/contracts/` 核对调用和授权。
- 改草稿、发布、导出或备份，核对 `src/worker/project/` 的业务入口和 `src/worker/db/` 的存储约束。改旧格式导入时同时查看 `src/legacy/`。
- 需要确认现有交互和验收口径时，查阅 [详细设计](design/地图标注桌面版详细设计.md) 和 [开发计划](design/地图标注桌面版开发计划.md)。
