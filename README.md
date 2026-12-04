# 地图标注桌面版

地图标注用于离线处理 STCM 和 STCMX 楼层地图。一个 `.mapproject` 文件可保存多层底图、书架和区域标注、草稿、发布历史及冻结的节点 CSV。

## 使用流程

1. 新建项目，导入底图，在地图或清单上选取书架并完成标注和复核。使用 `⌘S` 或 `Ctrl+S` 保存草稿。
2. 打开「导出坐标校准」，核对控制点和偏移。发布前在预检窗口核对警告和节点 CSV。
3. 从「导出」保存节点 CSV、区域 JSON、区域 PNG 或整图 PNG。区域成果需先选择区域。
4. 从工具区制作一致备份。换机时复制校验通过的 `.mapproject`，在项目中心打开。新打开的项目副本可独立保存和派生草稿。

## 开发与验证

需要 Node.js 24 和 npm。依赖版本由 `package-lock.json` 固定。

```sh
npm ci
npm start
npm run probe:runtime
npm test
node scripts/benchmark-scale.mjs
```

运行 Electron 专项、端到端测试及压测需要系统允许启动桌面进程。项目测试使用仓库旁的 `stmc-map` 本地样本。相关原图和试标数据保存在原工作区，安装时由用户选择导入。

| 计划验收项 | 对应检查 |
| --- | --- |
| A01 双端安装、离线启动与换机 | 运行时探针、安装包布局与项目备份实测 |
| A02–A05 项目、标注、草稿和工具页 | 单测、真实 Electron 端到端、画板截图及盒模型 |
| A06–A07 发布、历史、四类成果和兼容 | 发布集成测试、诸暨 264 行历史 CSV 字节比对、原图与裁图坐标核验 |
| A08–A09 迁移、备份与升级 | 旧键和完整快照迁移、SQLite 完整性检查、循环外键升级与回滚 |
| A10 大地图与历史版本 | 实测诸暨底图及 4096 × 4096 合成地图，覆盖作业取消、迟到结果、PNG 和备份 |

画板参照尺寸为 1440 × 900 CSS 像素。画板 16 用实测交互清单记录。界面、安装包及容量测量见 [高保真证据](data/fidelity-evidence/t15-e2e)、[安装验收](data/t16-evidence) 和 [规模实测](data/benchmarks/scale.md)。项目基线和各阶段结果见 [开发计划](design/地图标注桌面版开发计划.md)。

## StackPilot 托管（macOS arm64）

本机控制台中的项目名称是「地图标注桌面版」，系统 ID 为 `map-marker-tool`。需要已运行的 StackPilot 控制面，且其 `/version` 公布 `phase3.macos-desktop-app`。托管清单引用项目内的打包应用 `out/地图标注-darwin-arm64/地图标注.app`，Bundle ID 为 `com.mapmarkertool.desktop`。清单见 [system.yaml](.stackpilot/system.yaml)。

在项目根目录构建和登记。以下命令使用本机已有的 StackPilot CLI，也可以使用 PATH 中的 `stackpilot`。

```sh
npm run package -- --platform=darwin --arch=arm64
STACKPILOT=/Users/software/StackPilot/dist/stackpilot
"$STACKPILOT" workspace add "$PWD"
"$STACKPILOT" up --wait map-marker-tool
"$STACKPILOT" status map-marker-tool
"$STACKPILOT" down --wait map-marker-tool
```

首次登记后，可从 StackPilot 控制台启动、激活、重启或正常退出应用。若从 Finder 打开的是清单中的同一份应用，可在控制台确认接管。正常退出时若应用提示处理未保存草稿，先完成该操作，再核对状态。更新受管应用时，先正常退出，再按相同路径重新打包，然后在 StackPilot 工作区详情中点击「刷新清单」以重新校验应用包。离线打包可用 `MAP_MARKER_ELECTRON_ZIP_DIR` 指定已缓存的官方归档目录。

每轮修改完成后构建并发布到 StackPilot。`npm run package` 和重新构建应用的 `npm run make` 自动递增 `x.x.x` 的补丁位，失败时恢复原版本。项目中心和地图工作台在标题栏右侧显示应用版本。发布后核对 StackPilot 的运行状态和界面版本。

## 候选安装包与构建

在 macOS arm64 上制作 DMG，在 Windows x64 上制作 Squirrel 安装包。当前 Windows x64 候选在隔离容器中交叉构建。构建端兼容处理和安装包核验记录见 [T16 验收记录](data/t16-evidence/验收记录.md)。

```sh
npm run make -- --platform=darwin --arch=arm64
npm run make -- --platform=win32 --arch=x64
```

已缓存的 Electron 45.6.0 官方 ZIP 可通过 `MAP_MARKER_ELECTRON_ZIP_DIR` 指定归档目录。准备好 npm 依赖和对应平台归档后，可在隔离环境执行构建。

- [macOS arm64 DMG](out/make/dmg/arm64/地图标注-1.0.0-arm64.dmg)
- [Windows x64 Setup.exe](out/make/squirrel.windows/x64/Setup.exe)
- [安装包 SHA-256](data/t16-evidence/SHA256SUMS)

macOS 候选采用本地临时签名，已在 macOS 26.6 arm64 上验证。Windows 候选是无签名离线安装程序，已完成包内文件与载荷校验。Windows 实机断网安装、原生界面和双向换机待验收。正式分发前需确认目标机的系统版本、架构及签名、公证要求。

## 备份与故障处理

- 写入或备份失败时，检查目录权限、可用空间和目标文件是否被占用。优先选择本机磁盘上的新文件位置。
- 备份完成时会报告数据库完整性和外键校验结果。移动备份后，先独立打开并核对项目和版本，再继续编辑。
- 升级过程会先生成经校验的旧版副本。升级失败时使用对应版本打开该副本，并核对最近一次发布和草稿修订。
- 旧试标页可用「导出桌面迁移备份」保存旧注记。在桌面迁移时同时选择对应原始底图，以核对指纹和字节偏移。
