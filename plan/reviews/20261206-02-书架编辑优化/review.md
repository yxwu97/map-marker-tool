# ewan-plan-review — plan-20261206-02-shelf-edit-review

状态：complete；结论：fail；模式：review；独立性：independent

策略：formal-review；对象摘要：`bbd94bd683c4e55d5b39f1fb8aab14822ce8193574debe84301001a76a208c9a`

结构检查识别 8 个任务和 9 项验收，错误和警告均为 0。T01 的异进深等距算法与 T02 的破坏性换图须在各自实现前修订。其余独立工作可按既有依赖推进。四项实施修正见 F03–F06。本次结论来自计划、源码及既有测试的只读核对。

## 问题
- F01 [high] plan/plan-20261206-02-书架编辑优化.md:102：“在事务内更新当前工作版本……并清空旧撤销栈”会覆盖唯一的工作快照。 触发：从未发布且已有手工标注的项目更换底图，采用默认的重新识别。；影响：书架、区域和坐标校准将按新识别结果重建。恢复 1.0.8 应用包无法恢复这些用户数据。；修法：T02 实现破坏性换图前确定恢复点。可复用 project.backup，备份成功后再覆盖。AT06 用含人工标注的项目副本验证一次更换和恢复。；证据：p, replace, pub, backup, desktop（Source Supported）
- F02 [high] plan/plan-20261206-02-书架编辑优化.md:91：“slotSteps[i] * (targetDepthM + targetGapM)”用同一节距移动书架，与允许只勾选等净距矛盾。 触发：进深依次为 0.6、0.6、1.0 米的三架，只勾选净距 1.0 米，按中位进深得到统一中心距 1.6 米。；影响：两个实际通道分别为 1.0 和 0.8 米。仅选两架且没有同带邻架或已知节距时，也无法唯一推出中间跳过几排。；修法：T01 等距部分按相邻架法向投影边界计算净距，可复用 layout.js。证据不足时保留原排位，取得已知节距或明确槽数后再调整。AT08 增加上述异进深实例。；证据：p, r, layout（Contradictory）
- F03 [medium] plan/plan-20261206-02-书架编辑优化.md:59：“去草稿/发布顶栏”列出的写入文件漏了导入和工具页面。 触发：从正常入口导入底图或进入坐标校准工具。；影响：用户仍会看到“导入并创建草稿”“保存到草稿”以及工具页的版本状态，仅检查顶栏无法发现。；修法：在 T03/T07 写集纳入导入弹窗和仍展示旧术语的工具页、识别与辅助图形视图。AT06 沿现有导入和工具操作核对可见文案。；证据：p, r, import, ui, page, rec, aux（Source Supported）
- F04 [medium] plan/plan-20261206-02-书架编辑优化.md:60：T08 要求“全绿自动化测试”，规定的写集漏了 tools-expansion.mjs、tools.mjs。 触发：旧测试先可写打开整个项目，再只读重开并等待该地图状态为 published。另一个场景按“保存到草稿”定位按钮。；影响：自动派生后工作台优先显示 draft，前一断言会超时；修改按钮文案后，后一个场景也无法定位目标。；修法：T08 前将两个脚本纳入写集。用首次只读打开的未派生副本保留只读覆盖，对曾经可写打开的项目断言新工作态，工具按稳定动作定位。；证据：p, test, testui, e2e, app（Source Supported）
- F05 [medium] plan/plan-20261206-02-书架编辑优化.md:100：“先经 localFileIdentity 检查……再安全删除”没有说明如何与另一窗口打开项目互斥。 触发：另一窗口正打开同一文件，Worker 已开始 attach，主进程尚未登记其文件标识。；影响：删除可能通过占用检查，移除已经打开或正在打开的项目。；修法：T02 实施时将身份复核与物理删除一起放入现有 serializeOpen 队列，沿用 project.backup 的做法，用一次打开与删除交错验证。；证据：p, desktop（Source Supported）
- F06 [medium] plan/plan-20261206-02-书架编辑优化.md:124：“撤销上次校准（调用 draft.undo）”会按当前操作游标撤销。 触发：刚打开面板尚未校准，或者校准后又提交了其他编辑，此时触发专用撤销按钮。；影响：用户可能撤销与本次校准无关的编辑。；修法：T05 只在当前版本的栈顶仍是本次校准时启用专用按钮，或直接使用现有通用撤销。验证校准后又有其他编辑的情况。；证据：p, db, undo（Source Supported）

## 覆盖与未检查项
- 1：checked — 核对 T01 至 T08 的前置依赖、并行波次和汇合点。
- 2：failed — T03/T07/T08 的文件清单遗漏在用视图与端到端场景，见 F03、F04。
- 3：failed — 八项上游需求均有映射；去草稿化和通道净距在指定实现中未完整兑现，见 F02、F03。
- 4：failed — 校准公式和专用撤销按钮在常规输入下产生可复核的错误结果。
- 5：checked — 明确保护 SQLite v1、受控 IPC 和历史 CSV 输出，并约束例外。
- 6：failed — AT06、AT08 缺少恢复用户标注和异进深净距实例，AT09 与现有场景有冲突。
- 7：failed — 文件占用登记和删除的先后关系需贯穿同一个串行队列。
- 8：failed — 应用构建具备版本回退，换底图覆盖工作数据后没有对应的项目恢复步骤。
- 9：checked — 第 190、191 行规定允许的变更和超出文件边界时的处理流程，F03、F04 指明需补入写集的位置。

## 执行证据
- check-plan-structure：python3 /Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py plan/plan-20261206-02-书架编辑优化.md --repo . --json；cwd=/Users/solution/v.Vision-Based-Algorithm/map-marker-tool；2026-12-06T20:20:23.847265+08:00 → 2026-12-06T20:20:23.870018+08:00；passed；exit=0
- p：plan/plan-20261206-02-书架编辑优化.md；sha256=3d6ee0ce0fa117a9d02359a9e290302ec3e083ca7b0203e2785bdfd3aada46da；第 54–60、91、100、102、124、159–162、182、190–191 行规定实现、验收和写入范围。
- r：prompt/prompt-20261206-02-书架编辑优化.md；sha256=f2bf141466546ee7b0599b61a510a1488e67823c3f0c7c57964e2fee7aa2fef3；优化 6 要求统一保存，优化 8 要求等通道净距并考虑不连续书架。
- layout：src/shared/annotations/layout.js；sha256=b439dd869044c1aaa66574e8abe5808d5f7b711ae4dc5448d7f4d5095e69c939；第 189–206 行按各架相邻投影边界计算净距，支持不同进深。
- replace：src/renderer/workbench/views/replace-basemap.js；sha256=29a19646b784e74e64a19bb1619b9414472fa0061a2394feab2450d01907f6d5；第 54、94、202 行显示重新识别是换图默认方式，复制标注另有确认条件。
- pub：src/worker/project/publish-service.js；sha256=c6452dc6d4dd00b8115b87f743de7d443f2985a96fbd2d7bac836bddf46922f4；第 189–198 行新建识别快照及校准数据并插入新工作版本，保留原版本。
- backup：src/worker/db/backup.js；sha256=935592d3967a10ff3738e59e66516fd14e3188c7ea55a12e7dca22b7c8fb2d14；第 93 行起提供已实现的 SQLite 项目备份。
- import：src/renderer/workbench/views/import-dialog.js；sha256=ddada6a1fe82583aa0246c2581d62ecc8f501916e96d315b6eac6b8c72e2cabe；第 19 行将导入按钮显示为“导入并创建草稿”。
- ui：src/renderer/workbench/views/tools/calibration.js；sha256=c5854bb77961ac57300baecef97d6f94d0a6ac8c99f37e0bf96c8381ce86b2b6；第 18 行提供“保存到草稿”的坐标校准按钮。
- test：tests/e2e/scenarios/tools-expansion.mjs；sha256=f17d212b55334fe488eb470b1be0f0f1b7a0bef1b7e564300b5b41f15c0ea772；第 99–106、430–453、505–530 行建立只有已发布版本的地图，先可写打开，再以只读方式重开并等待 published。
- e2e：tests/e2e/workbench.test.mjs；sha256=4433fe91445294522c88a6aeaf9ee38433147a71743f5629ef7e16c856aa69ab；第 20–24 行覆盖 tools 和 tools-expansion 桌面场景。
- testui：tests/e2e/scenarios/tools.mjs；sha256=1e436289dbffd37db3bc5ed7b37f279d71a4e872af29e3a01d9aef2ae39c2e8f；第 867、879 行用旧按钮文案定位坐标校准操作。
- app：src/renderer/workbench/core/app.js；sha256=4a059243e0306dfbadd9085ef7da461530d571a6f85dabb4799e431d856d5f30；第 444 行选择数据时优先打开当前工作版本。
- desktop：src/main/desktop.js；sha256=aa0ac2b7515b3e4d13fa0e0363a1d8b59213f141351d281db9bf568c5f9912cd；第 50、140–158、263、288 行管理打开、备份和关闭项目的串行队列及文件占用登记。
- undo：src/worker/project/draft-history.js；sha256=0c4569ca9815bd917bba05d2bf68c8519758f8d35335f89cebbb9540739cbac8；第 123 行起按当前操作游标执行撤销。
- db：src/worker/project/index.js；sha256=b0987f158856bd46a5d253c8efcac28e7996842c92ea5848e89f10ed2315dbd5；第 455 行的 draft.undo 撤销当前工作版本的游标操作。
- rules：AGENTS.md；sha256=27720492772ad2a5a159d737249da4a3931e14fb8fb4c8ec519abc761d93bb05；项目要求保留历史数据和既有调用行为，并按实际影响验证。
- build：scripts/build.mjs；sha256=a6b1d84551b94ce17709ed5c4a6a61b8868f5b95295ce5567b76ea8289855f5a；现有打包脚本递增补丁版本，打包失败回写原版本文件。
- pkg：package.json；sha256=7fc357aead428db10fda897877cd58bdbb2b19bb73ec602ac2bcb658ab7ea507；项目记录当前版本 1.0.8 及全量测试入口。
- page：src/renderer/workbench/views/tools/page.js；sha256=074d2dfffc2ec1534af7329899dce5b23213cf344a4a0e9ad41d304129bd7661；第 53 行按版本状态生成工具页上下文。
- rec：src/renderer/workbench/views/tools/recognition.js；sha256=04a418969498a94558117f18448e62a4310ad73a6f8f905e2e28cfc4a540a948；第 53 行起在识别信息中使用草稿文案。
- aux：src/renderer/workbench/views/editors/auxiliary.js；sha256=b77cdaf2ef6e401c2d9997c524e537e9f5ffaa94f43f66672d4733829eff48fa；第 29 行在可见操作提示中使用草稿文案。
- structure：plan/reviews/20261206-02-书架编辑优化/structure.json；sha256=8e0686f8e388112c912120a69f452f3fda595041cdb9516f704d7a85b9a3db84；计划含 8 项任务、9 项验收，结构检查错误和警告均为 0。

## 结构化结果

```json review-summary
{
  "status": "complete",
  "verdict": "fail",
  "unchecked": [],
  "summary": "结构检查识别 8 个任务和 9 项验收，错误和警告均为 0。T01 的异进深等距算法与 T02 的破坏性换图须在各自实现前修订。其余独立工作可按既有依赖推进。四项实施修正见 F03–F06。本次结论来自计划、源码及既有测试的只读核对。",
  "evidence": [
    {
      "id": "p",
      "path": "plan/plan-20261206-02-书架编辑优化.md",
      "summary": "第 54–60、91、100、102、124、159–162、182、190–191 行规定实现、验收和写入范围。",
      "sha256": "3d6ee0ce0fa117a9d02359a9e290302ec3e083ca7b0203e2785bdfd3aada46da"
    },
    {
      "id": "r",
      "path": "prompt/prompt-20261206-02-书架编辑优化.md",
      "summary": "优化 6 要求统一保存，优化 8 要求等通道净距并考虑不连续书架。",
      "sha256": "f2bf141466546ee7b0599b61a510a1488e67823c3f0c7c57964e2fee7aa2fef3"
    },
    {
      "id": "layout",
      "path": "src/shared/annotations/layout.js",
      "summary": "第 189–206 行按各架相邻投影边界计算净距，支持不同进深。",
      "sha256": "b439dd869044c1aaa66574e8abe5808d5f7b711ae4dc5448d7f4d5095e69c939"
    },
    {
      "id": "replace",
      "path": "src/renderer/workbench/views/replace-basemap.js",
      "summary": "第 54、94、202 行显示重新识别是换图默认方式，复制标注另有确认条件。",
      "sha256": "29a19646b784e74e64a19bb1619b9414472fa0061a2394feab2450d01907f6d5"
    },
    {
      "id": "pub",
      "path": "src/worker/project/publish-service.js",
      "summary": "第 189–198 行新建识别快照及校准数据并插入新工作版本，保留原版本。",
      "sha256": "c6452dc6d4dd00b8115b87f743de7d443f2985a96fbd2d7bac836bddf46922f4"
    },
    {
      "id": "backup",
      "path": "src/worker/db/backup.js",
      "summary": "第 93 行起提供已实现的 SQLite 项目备份。",
      "sha256": "935592d3967a10ff3738e59e66516fd14e3188c7ea55a12e7dca22b7c8fb2d14"
    },
    {
      "id": "import",
      "path": "src/renderer/workbench/views/import-dialog.js",
      "summary": "第 19 行将导入按钮显示为“导入并创建草稿”。",
      "sha256": "ddada6a1fe82583aa0246c2581d62ecc8f501916e96d315b6eac6b8c72e2cabe"
    },
    {
      "id": "ui",
      "path": "src/renderer/workbench/views/tools/calibration.js",
      "summary": "第 18 行提供“保存到草稿”的坐标校准按钮。",
      "sha256": "c5854bb77961ac57300baecef97d6f94d0a6ac8c99f37e0bf96c8381ce86b2b6"
    },
    {
      "id": "test",
      "path": "tests/e2e/scenarios/tools-expansion.mjs",
      "summary": "第 99–106、430–453、505–530 行建立只有已发布版本的地图，先可写打开，再以只读方式重开并等待 published。",
      "sha256": "f17d212b55334fe488eb470b1be0f0f1b7a0bef1b7e564300b5b41f15c0ea772"
    },
    {
      "id": "e2e",
      "path": "tests/e2e/workbench.test.mjs",
      "summary": "第 20–24 行覆盖 tools 和 tools-expansion 桌面场景。",
      "sha256": "4433fe91445294522c88a6aeaf9ee38433147a71743f5629ef7e16c856aa69ab"
    },
    {
      "id": "testui",
      "path": "tests/e2e/scenarios/tools.mjs",
      "summary": "第 867、879 行用旧按钮文案定位坐标校准操作。",
      "sha256": "1e436289dbffd37db3bc5ed7b37f279d71a4e872af29e3a01d9aef2ae39c2e8f"
    },
    {
      "id": "app",
      "path": "src/renderer/workbench/core/app.js",
      "summary": "第 444 行选择数据时优先打开当前工作版本。",
      "sha256": "4a059243e0306dfbadd9085ef7da461530d571a6f85dabb4799e431d856d5f30"
    },
    {
      "id": "desktop",
      "path": "src/main/desktop.js",
      "summary": "第 50、140–158、263、288 行管理打开、备份和关闭项目的串行队列及文件占用登记。",
      "sha256": "aa0ac2b7515b3e4d13fa0e0363a1d8b59213f141351d281db9bf568c5f9912cd"
    },
    {
      "id": "undo",
      "path": "src/worker/project/draft-history.js",
      "summary": "第 123 行起按当前操作游标执行撤销。",
      "sha256": "0c4569ca9815bd917bba05d2bf68c8519758f8d35335f89cebbb9540739cbac8"
    },
    {
      "id": "db",
      "path": "src/worker/project/index.js",
      "summary": "第 455 行的 draft.undo 撤销当前工作版本的游标操作。",
      "sha256": "b0987f158856bd46a5d253c8efcac28e7996842c92ea5848e89f10ed2315dbd5"
    },
    {
      "id": "rules",
      "path": "AGENTS.md",
      "summary": "项目要求保留历史数据和既有调用行为，并按实际影响验证。",
      "sha256": "27720492772ad2a5a159d737249da4a3931e14fb8fb4c8ec519abc761d93bb05"
    },
    {
      "id": "build",
      "path": "scripts/build.mjs",
      "summary": "现有打包脚本递增补丁版本，打包失败回写原版本文件。",
      "sha256": "a6b1d84551b94ce17709ed5c4a6a61b8868f5b95295ce5567b76ea8289855f5a"
    },
    {
      "id": "pkg",
      "path": "package.json",
      "summary": "项目记录当前版本 1.0.8 及全量测试入口。",
      "sha256": "7fc357aead428db10fda897877cd58bdbb2b19bb73ec602ac2bcb658ab7ea507"
    },
    {
      "id": "page",
      "path": "src/renderer/workbench/views/tools/page.js",
      "summary": "第 53 行按版本状态生成工具页上下文。",
      "sha256": "074d2dfffc2ec1534af7329899dce5b23213cf344a4a0e9ad41d304129bd7661"
    },
    {
      "id": "rec",
      "path": "src/renderer/workbench/views/tools/recognition.js",
      "summary": "第 53 行起在识别信息中使用草稿文案。",
      "sha256": "04a418969498a94558117f18448e62a4310ad73a6f8f905e2e28cfc4a540a948"
    },
    {
      "id": "aux",
      "path": "src/renderer/workbench/views/editors/auxiliary.js",
      "summary": "第 29 行在可见操作提示中使用草稿文案。",
      "sha256": "b77cdaf2ef6e401c2d9997c524e537e9f5ffaa94f43f66672d4733829eff48fa"
    },
    {
      "id": "structure",
      "path": "plan/reviews/20261206-02-书架编辑优化/structure.json",
      "sha256": "8e0686f8e388112c912120a69f452f3fda595041cdb9516f704d7a85b9a3db84",
      "summary": "计划含 8 项任务、9 项验收，结构检查错误和警告均为 0。"
    }
  ],
  "coverage": [
    {
      "id": "1",
      "status": "checked",
      "note": "核对 T01 至 T08 的前置依赖、并行波次和汇合点。",
      "evidence_ids": [
        "p"
      ]
    },
    {
      "id": "2",
      "status": "failed",
      "note": "T03/T07/T08 的文件清单遗漏在用视图与端到端场景，见 F03、F04。",
      "evidence_ids": [
        "p",
        "import",
        "test"
      ]
    },
    {
      "id": "3",
      "status": "failed",
      "note": "八项上游需求均有映射；去草稿化和通道净距在指定实现中未完整兑现，见 F02、F03。",
      "evidence_ids": [
        "p",
        "r",
        "layout",
        "ui"
      ]
    },
    {
      "id": "4",
      "status": "failed",
      "note": "校准公式和专用撤销按钮在常规输入下产生可复核的错误结果。",
      "evidence_ids": [
        "p",
        "layout",
        "undo"
      ]
    },
    {
      "id": "5",
      "status": "checked",
      "note": "明确保护 SQLite v1、受控 IPC 和历史 CSV 输出，并约束例外。",
      "evidence_ids": [
        "p",
        "rules"
      ]
    },
    {
      "id": "6",
      "status": "failed",
      "note": "AT06、AT08 缺少恢复用户标注和异进深净距实例，AT09 与现有场景有冲突。",
      "evidence_ids": [
        "p",
        "pub",
        "layout",
        "test"
      ]
    },
    {
      "id": "7",
      "status": "failed",
      "note": "文件占用登记和删除的先后关系需贯穿同一个串行队列。",
      "evidence_ids": [
        "p",
        "desktop"
      ]
    },
    {
      "id": "8",
      "status": "failed",
      "note": "应用构建具备版本回退，换底图覆盖工作数据后没有对应的项目恢复步骤。",
      "evidence_ids": [
        "p",
        "pub",
        "backup",
        "pkg",
        "build"
      ]
    },
    {
      "id": "9",
      "status": "checked",
      "note": "第 190、191 行规定允许的变更和超出文件边界时的处理流程，F03、F04 指明需补入写集的位置。",
      "evidence_ids": [
        "p"
      ]
    }
  ],
  "findings": [
    {
      "id": "F01",
      "severity": "high",
      "check": "换图后恢复用户数据",
      "location": "plan/plan-20261206-02-书架编辑优化.md:102",
      "problem": "“在事务内更新当前工作版本……并清空旧撤销栈”会覆盖唯一的工作快照。",
      "trigger": "从未发布且已有手工标注的项目更换底图，采用默认的重新识别。",
      "impact": "书架、区域和坐标校准将按新识别结果重建。恢复 1.0.8 应用包无法恢复这些用户数据。",
      "fix": "T02 实现破坏性换图前确定恢复点。可复用 project.backup，备份成功后再覆盖。AT06 用含人工标注的项目副本验证一次更换和恢复。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "p",
        "replace",
        "pub",
        "backup",
        "desktop"
      ]
    },
    {
      "id": "F02",
      "severity": "high",
      "check": "等通道净距",
      "location": "plan/plan-20261206-02-书架编辑优化.md:91",
      "problem": "“slotSteps[i] * (targetDepthM + targetGapM)”用同一节距移动书架，与允许只勾选等净距矛盾。",
      "trigger": "进深依次为 0.6、0.6、1.0 米的三架，只勾选净距 1.0 米，按中位进深得到统一中心距 1.6 米。",
      "impact": "两个实际通道分别为 1.0 和 0.8 米。仅选两架且没有同带邻架或已知节距时，也无法唯一推出中间跳过几排。",
      "fix": "T01 等距部分按相邻架法向投影边界计算净距，可复用 layout.js。证据不足时保留原排位，取得已知节距或明确槽数后再调整。AT08 增加上述异进深实例。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "p",
        "r",
        "layout"
      ]
    },
    {
      "id": "F03",
      "severity": "medium",
      "check": "去草稿化的用户流程",
      "location": "plan/plan-20261206-02-书架编辑优化.md:59",
      "problem": "“去草稿/发布顶栏”列出的写入文件漏了导入和工具页面。",
      "trigger": "从正常入口导入底图或进入坐标校准工具。",
      "impact": "用户仍会看到“导入并创建草稿”“保存到草稿”以及工具页的版本状态，仅检查顶栏无法发现。",
      "fix": "在 T03/T07 写集纳入导入弹窗和仍展示旧术语的工具页、识别与辅助图形视图。AT06 沿现有导入和工具操作核对可见文案。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "p",
        "r",
        "import",
        "ui",
        "page",
        "rec",
        "aux"
      ]
    },
    {
      "id": "F04",
      "severity": "medium",
      "check": "回归用例与写入边界",
      "location": "plan/plan-20261206-02-书架编辑优化.md:60",
      "problem": "T08 要求“全绿自动化测试”，规定的写集漏了 tools-expansion.mjs、tools.mjs。",
      "trigger": "旧测试先可写打开整个项目，再只读重开并等待该地图状态为 published。另一个场景按“保存到草稿”定位按钮。",
      "impact": "自动派生后工作台优先显示 draft，前一断言会超时；修改按钮文案后，后一个场景也无法定位目标。",
      "fix": "T08 前将两个脚本纳入写集。用首次只读打开的未派生副本保留只读覆盖，对曾经可写打开的项目断言新工作态，工具按稳定动作定位。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "p",
        "test",
        "testui",
        "e2e",
        "app"
      ]
    },
    {
      "id": "F05",
      "severity": "medium",
      "check": "打开与删除项目的并发处理",
      "location": "plan/plan-20261206-02-书架编辑优化.md:100",
      "problem": "“先经 localFileIdentity 检查……再安全删除”没有说明如何与另一窗口打开项目互斥。",
      "trigger": "另一窗口正打开同一文件，Worker 已开始 attach，主进程尚未登记其文件标识。",
      "impact": "删除可能通过占用检查，移除已经打开或正在打开的项目。",
      "fix": "T02 实施时将身份复核与物理删除一起放入现有 serializeOpen 队列，沿用 project.backup 的做法，用一次打开与删除交错验证。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "p",
        "desktop"
      ]
    },
    {
      "id": "F06",
      "severity": "medium",
      "check": "浮动面板的撤销语义",
      "location": "plan/plan-20261206-02-书架编辑优化.md:124",
      "problem": "“撤销上次校准（调用 draft.undo）”会按当前操作游标撤销。",
      "trigger": "刚打开面板尚未校准，或者校准后又提交了其他编辑，此时触发专用撤销按钮。",
      "impact": "用户可能撤销与本次校准无关的编辑。",
      "fix": "T05 只在当前版本的栈顶仍是本次校准时启用专用按钮，或直接使用现有通用撤销。验证校准后又有其他编辑的情况。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "p",
        "db",
        "undo"
      ]
    }
  ],
  "schema_version": "1.0",
  "toolkit_version": "0.1.0",
  "skill": "ewan-plan-review",
  "mode": "review",
  "policy_id": "formal-review",
  "review_mode": "independent",
  "plan": "plan/plan-20261206-02-书架编辑优化.md",
  "run_id": "plan-20261206-02-shelf-edit-review",
  "delegation": {
    "role": "ewan-plan-reviewer",
    "skill": "ewan-plan-review",
    "run_id": "/root/review",
    "dispatcher_id": "/root",
    "record_path": "plan/reviews/20261206-02-书架编辑优化/delegation.json",
    "record_sha256": "99b1dd2e44df5cf4f82d1a556e24aec2c3424bff5c0a96ceb9f563664b1140e7"
  },
  "environment": {
    "host": "Darwin 25.6.0 arm64",
    "model": "unavailable",
    "runtime": "Python 3.11.18"
  },
  "executions": [
    {
      "id": "check-plan-structure",
      "acceptance_ids": [
        "structure"
      ],
      "command": [
        "python3",
        "/Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py",
        "plan/plan-20261206-02-书架编辑优化.md",
        "--repo",
        ".",
        "--json"
      ],
      "cwd": "/Users/solution/v.Vision-Based-Algorithm/map-marker-tool",
      "started_at": "2026-12-06T20:20:23.847265+08:00",
      "finished_at": "2026-12-06T20:20:23.870018+08:00",
      "returncode": 0,
      "outcome": "passed",
      "log_evidence_id": "structure",
      "source_unchanged": true
    }
  ],
  "subject": {
    "files": [
      {
        "path": "AGENTS.md",
        "state": "present",
        "sha256": "27720492772ad2a5a159d737249da4a3931e14fb8fb4c8ec519abc761d93bb05"
      },
      {
        "path": "README.md",
        "state": "present",
        "sha256": "7aa0e6be1bdc8b6bdc828675d1bb812f825f38bf9f62dfb509dc803e6c0d7f43"
      },
      {
        "path": "code_rule.md",
        "state": "present",
        "sha256": "cd868046be408c274fb5326ce9d4d8abc0aa049873f7e2ddcdae03443f0f4e68"
      },
      {
        "path": "package.json",
        "state": "present",
        "sha256": "7fc357aead428db10fda897877cd58bdbb2b19bb73ec602ac2bcb658ab7ea507"
      },
      {
        "path": "plan/plan-20261206-02-书架编辑优化.md",
        "state": "present",
        "sha256": "3d6ee0ce0fa117a9d02359a9e290302ec3e083ca7b0203e2785bdfd3aada46da"
      },
      {
        "path": "prompt/prompt-20261206-02-书架编辑优化.md",
        "state": "present",
        "sha256": "f2bf141466546ee7b0599b61a510a1488e67823c3f0c7c57964e2fee7aa2fef3"
      },
      {
        "path": "scripts/build.mjs",
        "state": "present",
        "sha256": "a6b1d84551b94ce17709ed5c4a6a61b8868f5b95295ce5567b76ea8289855f5a"
      },
      {
        "path": "src/main/desktop.js",
        "state": "present",
        "sha256": "aa0ac2b7515b3e4d13fa0e0363a1d8b59213f141351d281db9bf568c5f9912cd"
      },
      {
        "path": "src/renderer/workbench/core/app.js",
        "state": "present",
        "sha256": "4a059243e0306dfbadd9085ef7da461530d571a6f85dabb4799e431d856d5f30"
      },
      {
        "path": "src/renderer/workbench/views/editors/auxiliary.js",
        "state": "present",
        "sha256": "b77cdaf2ef6e401c2d9997c524e537e9f5ffaa94f43f66672d4733829eff48fa"
      },
      {
        "path": "src/renderer/workbench/views/import-dialog.js",
        "state": "present",
        "sha256": "ddada6a1fe82583aa0246c2581d62ecc8f501916e96d315b6eac6b8c72e2cabe"
      },
      {
        "path": "src/renderer/workbench/views/replace-basemap.js",
        "state": "present",
        "sha256": "29a19646b784e74e64a19bb1619b9414472fa0061a2394feab2450d01907f6d5"
      },
      {
        "path": "src/renderer/workbench/views/tools/calibration.js",
        "state": "present",
        "sha256": "c5854bb77961ac57300baecef97d6f94d0a6ac8c99f37e0bf96c8381ce86b2b6"
      },
      {
        "path": "src/renderer/workbench/views/tools/page.js",
        "state": "present",
        "sha256": "074d2dfffc2ec1534af7329899dce5b23213cf344a4a0e9ad41d304129bd7661"
      },
      {
        "path": "src/renderer/workbench/views/tools/recognition.js",
        "state": "present",
        "sha256": "04a418969498a94558117f18448e62a4310ad73a6f8f905e2e28cfc4a540a948"
      },
      {
        "path": "src/shared/annotations/layout.js",
        "state": "present",
        "sha256": "b439dd869044c1aaa66574e8abe5808d5f7b711ae4dc5448d7f4d5095e69c939"
      },
      {
        "path": "src/worker/db/backup.js",
        "state": "present",
        "sha256": "935592d3967a10ff3738e59e66516fd14e3188c7ea55a12e7dca22b7c8fb2d14"
      },
      {
        "path": "src/worker/project/draft-history.js",
        "state": "present",
        "sha256": "0c4569ca9815bd917bba05d2bf68c8519758f8d35335f89cebbb9540739cbac8"
      },
      {
        "path": "src/worker/project/index.js",
        "state": "present",
        "sha256": "b0987f158856bd46a5d253c8efcac28e7996842c92ea5848e89f10ed2315dbd5"
      },
      {
        "path": "src/worker/project/publish-service.js",
        "state": "present",
        "sha256": "c6452dc6d4dd00b8115b87f743de7d443f2985a96fbd2d7bac836bddf46922f4"
      },
      {
        "path": "tests/e2e/scenarios/tools-expansion.mjs",
        "state": "present",
        "sha256": "f17d212b55334fe488eb470b1be0f0f1b7a0bef1b7e564300b5b41f15c0ea772"
      },
      {
        "path": "tests/e2e/scenarios/tools.mjs",
        "state": "present",
        "sha256": "1e436289dbffd37db3bc5ed7b37f279d71a4e872af29e3a01d9aef2ae39c2e8f"
      },
      {
        "path": "tests/e2e/workbench.test.mjs",
        "state": "present",
        "sha256": "4433fe91445294522c88a6aeaf9ee38433147a71743f5629ef7e16c856aa69ab"
      }
    ],
    "git": null
  },
  "issues": [
    {
      "id": "F01",
      "severity": "high",
      "check": "换图后恢复用户数据",
      "location": "plan/plan-20261206-02-书架编辑优化.md:102",
      "problem": "“在事务内更新当前工作版本……并清空旧撤销栈”会覆盖唯一的工作快照。",
      "trigger": "从未发布且已有手工标注的项目更换底图，采用默认的重新识别。",
      "impact": "书架、区域和坐标校准将按新识别结果重建。恢复 1.0.8 应用包无法恢复这些用户数据。",
      "fix": "T02 实现破坏性换图前确定恢复点。可复用 project.backup，备份成功后再覆盖。AT06 用含人工标注的项目副本验证一次更换和恢复。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "p",
        "replace",
        "pub",
        "backup",
        "desktop"
      ]
    },
    {
      "id": "F02",
      "severity": "high",
      "check": "等通道净距",
      "location": "plan/plan-20261206-02-书架编辑优化.md:91",
      "problem": "“slotSteps[i] * (targetDepthM + targetGapM)”用同一节距移动书架，与允许只勾选等净距矛盾。",
      "trigger": "进深依次为 0.6、0.6、1.0 米的三架，只勾选净距 1.0 米，按中位进深得到统一中心距 1.6 米。",
      "impact": "两个实际通道分别为 1.0 和 0.8 米。仅选两架且没有同带邻架或已知节距时，也无法唯一推出中间跳过几排。",
      "fix": "T01 等距部分按相邻架法向投影边界计算净距，可复用 layout.js。证据不足时保留原排位，取得已知节距或明确槽数后再调整。AT08 增加上述异进深实例。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "p",
        "r",
        "layout"
      ]
    },
    {
      "id": "F03",
      "severity": "medium",
      "check": "去草稿化的用户流程",
      "location": "plan/plan-20261206-02-书架编辑优化.md:59",
      "problem": "“去草稿/发布顶栏”列出的写入文件漏了导入和工具页面。",
      "trigger": "从正常入口导入底图或进入坐标校准工具。",
      "impact": "用户仍会看到“导入并创建草稿”“保存到草稿”以及工具页的版本状态，仅检查顶栏无法发现。",
      "fix": "在 T03/T07 写集纳入导入弹窗和仍展示旧术语的工具页、识别与辅助图形视图。AT06 沿现有导入和工具操作核对可见文案。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "p",
        "r",
        "import",
        "ui",
        "page",
        "rec",
        "aux"
      ]
    },
    {
      "id": "F04",
      "severity": "medium",
      "check": "回归用例与写入边界",
      "location": "plan/plan-20261206-02-书架编辑优化.md:60",
      "problem": "T08 要求“全绿自动化测试”，规定的写集漏了 tools-expansion.mjs、tools.mjs。",
      "trigger": "旧测试先可写打开整个项目，再只读重开并等待该地图状态为 published。另一个场景按“保存到草稿”定位按钮。",
      "impact": "自动派生后工作台优先显示 draft，前一断言会超时；修改按钮文案后，后一个场景也无法定位目标。",
      "fix": "T08 前将两个脚本纳入写集。用首次只读打开的未派生副本保留只读覆盖，对曾经可写打开的项目断言新工作态，工具按稳定动作定位。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "p",
        "test",
        "testui",
        "e2e",
        "app"
      ]
    },
    {
      "id": "F05",
      "severity": "medium",
      "check": "打开与删除项目的并发处理",
      "location": "plan/plan-20261206-02-书架编辑优化.md:100",
      "problem": "“先经 localFileIdentity 检查……再安全删除”没有说明如何与另一窗口打开项目互斥。",
      "trigger": "另一窗口正打开同一文件，Worker 已开始 attach，主进程尚未登记其文件标识。",
      "impact": "删除可能通过占用检查，移除已经打开或正在打开的项目。",
      "fix": "T02 实施时将身份复核与物理删除一起放入现有 serializeOpen 队列，沿用 project.backup 的做法，用一次打开与删除交错验证。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "p",
        "desktop"
      ]
    },
    {
      "id": "F06",
      "severity": "medium",
      "check": "浮动面板的撤销语义",
      "location": "plan/plan-20261206-02-书架编辑优化.md:124",
      "problem": "“撤销上次校准（调用 draft.undo）”会按当前操作游标撤销。",
      "trigger": "刚打开面板尚未校准，或者校准后又提交了其他编辑，此时触发专用撤销按钮。",
      "impact": "用户可能撤销与本次校准无关的编辑。",
      "fix": "T05 只在当前版本的栈顶仍是本次校准时启用专用按钮，或直接使用现有通用撤销。验证校准后又有其他编辑的情况。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "p",
        "db",
        "undo"
      ]
    }
  ],
  "issues_found": 6,
  "severity": {
    "critical": 0,
    "high": 2,
    "medium": 4,
    "low": 0
  }
}
```
