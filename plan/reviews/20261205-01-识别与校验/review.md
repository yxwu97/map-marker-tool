# ewan-plan-review — plan-20261205-01-recognition-review

状态：complete；结论：pass；模式：review；独立性：independent

策略：formal-review；对象摘要：`1e3fb061145b061e1edec962bf81114feaa554eceeeca973815108c4b9452122`

可开工。结构检查 0 错误、0 警告。五项中风险均可在原任务内修正：处理删除当前楼层、提交中更换目标、定位遮挡、离开选框后的模式复位，以及打包失败后的旧版恢复。另有一项低风险涉及后台对 same 的既有兼容行为。本次为开发计划评审，产品验收由 T03、T04 执行。

## 问题
- F01 [medium] plan/plan-20261205-01-识别与校验.md:71：计划写明“点击切换其他楼层（activateMap）…均经 guardLeave()”，遗漏从项目地图删除当前楼层后的自动切换。 触发：识别面板已显示结果，使用当前楼层的右键删除操作并确认。app.js:875–877 调用 resetMap()，有下一层时以 skipGuard: true 打开。；影响：后台取消旧作业和预览，但前端仍可能保留旧列表和轮廓并画到另一楼层。草稿写入另有作用域校验。；修法：T01 在当前楼层实际删除前处理未应用选择与正在提交状态，取消删除时保留面板。在 resetMap 清理旧会话。使用两层项目副本验证删除后旧列表和轮廓消失。；证据：P, APP, REG, WK, SURF, PG（Source Supported）
- F02 [medium] plan/plan-20261205-01-识别与校验.md:71：“若 state.recognition 已打开…调用 state.recognition.setTarget(target)”位于离开守卫之前；第 78 行又要求提交成功后关闭面板。 触发：应用请求尚未返回，用户从地图区域右键指定新目标或重新框选。；影响：旧提交仍可能成功，它的成功回调会关闭刚切换的新目标，界面反馈与实际提交对象不一致。；修法：T01/T02 在 setTarget 以及直接取消入口检查 committing，提交期间保留原目标直到响应完成。沿用 draftCommit 的 setCommitting 状态。；证据：P, APP, PG, REC（Source Supported）
- F03 [medium] plan/plan-20261205-01-识别与校验.md:70：“调用 centerMapOn”把目标放到整块画布的中心，第 79 行规定的可拖动面板可能正好覆盖该点。 触发：1280px 宽、默认两侧栏展开时，地图视口宽约 744px，中心 x≈372；初始面板占 x=16–388。清单足够长时，纵向也覆盖中心。；影响：即使居中与缩放断言通过，操作员仍可能看不到所定位的书架或回波。；修法：T01/T02 在定位中心被面板遮住时，用剩余可见区域放置目标，其他情况保留既有居中行为。T03 在长清单场景确认目标屏幕坐标位于面板外。；证据：P, APP, CSS, V, SURF（Source Supported）
- F04 [medium] plan/plan-20261205-01-识别与校验.md:128：“scripts/build.mjs 失败会自动回退版本号”，而恢复 .app 并启动旧版的步骤只明确列在新包启动或交互失败之后。 触发：T04 已停止受管应用，npm run package 随后失败。；影响：构建脚本还原两个 npm 文件后退出，旧版不会自动恢复运行。若输出包已被替换，还需使用备份。；修法：T04 明确任何打包失败均先核对原路径 .app，按需从 1.0.5 备份恢复，刷新清单并启动，复核 running-managed 和标题栏版本。；证据：P, B, README（Source Supported）
- F05 [low] plan/plan-20261205-01-识别与校验.md:36：“前后端双重保持该校验约束”容易把 same 理解成后台也须拒绝的输入。 触发：若为了满足这句验收描述修改或测试 tools.applyRecognition 对 same 的处理。；影响：可能增加超出 UI 需求的后台行为变更，影响依赖旧兼容行为的调用。；修法：实施时指明前端排除 same，现有服务允许 same 并跳过。前后台均拒绝采用 conflict 和 adoptable:false 的条目。；证据：P, SVC（Source Supported）
- F06 [medium] plan/plan-20261205-01-识别与校验.md:78：“首次切到 box 且尚无 box 时…自动进入 fit 模式”只规定进入；第 70–71 行处理成功拖拽、Escape 和关闭。 触发：切到选框后还没拖动，先改回全图或区域，再在主地图拖动。；影响：画布仍按 fit 处理拖拽并派发 boxCorners，面板会回到刚退出的选框范围；若此时已取得区域识别结果，它也会被清空。；修法：T02 在离开 box 范围且当前为 fit 时调用 setMode("select")。用一次“选框→区域→地图拖动”验证范围保持。；证据：P, SURF, REC（Source Supported）

## 覆盖与未检查项
- 1：checked — T01 提供槽位与大地图接口，T02 挂载组件，T03 联合验证后由 T04 发布。
- 2：checked — 现有入口、测试脚本和 npm 命令与任务约定一致。#recognition-slot 和新会话方法由 T01 产出。
- 3：checked — 紧凑标题、页签、无分页、全选、全部应用和主地图分别有任务及验收；定位目标需在面板外可见。
- 4：checked — 大部分实现路径明确，切换识别目标、范围和楼层时的状态处置可在现有文件补齐。
- 5：checked — 后台保护和原工具页均有保留范围与例外条件，same 项兼容策略见问题说明。
- 6：checked — AT01–AT06 有任务承接，42 行显示、筛选全选和真实草稿应用分别有验证入口。补足下列边界场景即可。
- 7：checked — 已核对画布、会话、草稿提交和删除地图的实际调用路径。
- 8：checked — 已有可恢复的旧包备份步骤，需要把打包命令失败也接到旧包核验与启动。
- 9：checked — 第 6 节对写入范围、后台改动、命令与验收调整规定了确认和重审流程。

## 执行证据
- structure：python3 /Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py plan/plan-20261205-01-识别与校验.md --repo . --json；cwd=/Users/solution/v.Vision-Based-Algorithm/map-marker-tool；2026-12-05T20:06:33.929976+08:00 → 2026-12-05T20:06:33.953718+08:00；passed；exit=0
- P：plan/plan-20261205-01-识别与校验.md；sha256=9e9b0266a5a58e4d45fbcf4b408edc4774e716a7816386e3d584d0114fdf3d94；T01、T02 的面板生命周期和定位契约，T03 的验证安排，以及 T04 的发布与回退步骤。
- R：prompt/prompt-20261205-01-识别与校验.md；sha256=d367b52f9fbef0f8e5b6583686e9c7ad055afd12f0614d2710b24313f98b1dd8；原始需求的紧凑标题、页签、主地图、全选与全部应用。
- A：AGENTS.md；sha256=27720492772ad2a5a159d737249da4a3931e14fb8fb4c8ec519abc761d93bb05；项目交付、验证和变更约束。
- C：code_rule.md；sha256=cd868046be408c274fb5326ce9d4d8abc0aa049873f7e2ddcdae03443f0f4e68；编码与兼容性、重试和数据一致性约束。
- APP：src/renderer/workbench/core/app.js；sha256=55e3fa97a6c8dc889a91c9ec83f10cd4b813484516af98e2676710d670b558c6；第 282–294、416–427、856–877 行，地图行右键、重置和跳过守卫的自动切换。第 169–179 行设置左右栏。
- REG：src/renderer/commands/registry.js；sha256=a63cba2a640fbcd843e662e21bada3a595bea548a5d88de9ca39c83639e76dea；第 35、107、147–155 行，地图删除入口和可用条件。
- WK：src/worker/project/index.js；sha256=b0987f158856bd46a5d253c8efcac28e7996842c92ea5848e89f10ed2315dbd5；第 423–438 行，删除地图时取消关联作业并清理后台预览。
- PG：src/renderer/workbench/views/tools/page.js；sha256=074d2dfffc2ec1534af7329899dce5b23213cf344a4a0e9ad41d304129bd7661；isCurrent 的作用域检查以及 draftCommit 等待回复、刷新修订、复位提交状态的顺序。
- REC：src/renderer/workbench/views/tools/recognition.js；sha256=618d26c445fdaaba4fea8065a880b6a96d51aced7757a50ed183f3f8b7fc6019；第 209–226、278–282 行，失效预览、清空勾选和范围切换逻辑。
- SURF：src/renderer/workbench/core/canvas-surface.js；sha256=e86a1138731b5321a3852b22aaa7d869423c1d9fc28a990018526e682a72a4cf；paint 合并叠加层；第 107–110 行按画布中心定位，第 199–204 行在 fit 模式下分发识别选框。
- V：src/renderer/canvas/view.js；sha256=77fe86f373ae57caa111719a1001c2ecb9c08a9ee421b453a8c320a4fdbf6107；第 31–33 行，使用整个视口的宽高计算定位点。
- CSS：src/renderer/workbench/styles/workbench.css；sha256=c34d50f48cb1b8ad3867a0d6d16e721afb976ec95b0958bac6c0e31a08ec2c39；工作台三栏布局、浮动面板与窄窗规则。
- SVC：src/worker/project/tools-service.js；sha256=ae07144a836d949fad25afe4c2fc17f79c5050f348b20bed8a7b1efa565784d4；第 302–335 行，后台批量校验、跳过 same 以及一次 applyEdit。
- B：scripts/build.mjs；sha256=a6b1d84551b94ce17709ed5c4a6a61b8868f5b95295ce5567b76ea8289855f5a；第 26–38 行，构建失败只还原两个 npm 版本清单。
- README：README.md；sha256=7aa0e6be1bdc8b6bdc828675d1bb812f825f38bf9f62dfb509dc803e6c0d7f43；StackPilot 使用项目内 .app 的托管和刷新、启停流程。
- PKG：package.json；sha256=e9ff54a610f36a01815e12e22c97739aedebe9a79661ac1765316a9a8bf27cfc；当前基线 1.0.5，package、probe 和 test 命令。
- E2E：tests/e2e/scenarios/tools.mjs；sha256=32948a419750cda0c957f658f97ba0fdd6c7b29ffd0bfab24fa6e9a9ebcdc81b；已有点列、42 候选、单次应用撤销和区域入口场景。
- BENCH：scripts/benchmark-scale.mjs；sha256=35dbefd83cbaffe60dee8530f42803e8fcb4892c609d1c8d60bca9f5fd4776dd；第 296–319 行，真实识别结果延迟递送与切层验证。
- structure：plan/reviews/20261205-01-识别与校验/structure.json；sha256=8f1c9eb6266bb40a08d2bb52f50021869eac82049328556c1cc4f0906dae4554；检查器识别 4 个任务、6 项验收，0 错误、0 警告。

## 结构化结果

```json review-summary
{
  "schema_version": "1.0",
  "toolkit_version": "0.1.0",
  "run_id": "plan-20261205-01-recognition-review",
  "skill": "ewan-plan-review",
  "mode": "review",
  "status": "complete",
  "verdict": "pass",
  "review_mode": "independent",
  "delegation": {
    "role": "ewan-plan-reviewer",
    "skill": "ewan-plan-review",
    "run_id": "/root/review",
    "dispatcher_id": "/root",
    "record_path": "plan/reviews/20261205-01-识别与校验/delegation.json",
    "record_sha256": "9c326cd8b76d4f669b26f5d225296332dae0b926292d79aac7543d878fbea577"
  },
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
        "sha256": "e9ff54a610f36a01815e12e22c97739aedebe9a79661ac1765316a9a8bf27cfc"
      },
      {
        "path": "plan/plan-20261205-01-识别与校验.md",
        "state": "present",
        "sha256": "9e9b0266a5a58e4d45fbcf4b408edc4774e716a7816386e3d584d0114fdf3d94"
      },
      {
        "path": "prompt/prompt-20261205-01-识别与校验.md",
        "state": "present",
        "sha256": "d367b52f9fbef0f8e5b6583686e9c7ad055afd12f0614d2710b24313f98b1dd8"
      },
      {
        "path": "scripts/benchmark-scale.mjs",
        "state": "present",
        "sha256": "35dbefd83cbaffe60dee8530f42803e8fcb4892c609d1c8d60bca9f5fd4776dd"
      },
      {
        "path": "scripts/build.mjs",
        "state": "present",
        "sha256": "a6b1d84551b94ce17709ed5c4a6a61b8868f5b95295ce5567b76ea8289855f5a"
      },
      {
        "path": "src/renderer/canvas/view.js",
        "state": "present",
        "sha256": "77fe86f373ae57caa111719a1001c2ecb9c08a9ee421b453a8c320a4fdbf6107"
      },
      {
        "path": "src/renderer/commands/registry.js",
        "state": "present",
        "sha256": "a63cba2a640fbcd843e662e21bada3a595bea548a5d88de9ca39c83639e76dea"
      },
      {
        "path": "src/renderer/workbench/core/app.js",
        "state": "present",
        "sha256": "55e3fa97a6c8dc889a91c9ec83f10cd4b813484516af98e2676710d670b558c6"
      },
      {
        "path": "src/renderer/workbench/core/canvas-surface.js",
        "state": "present",
        "sha256": "e86a1138731b5321a3852b22aaa7d869423c1d9fc28a990018526e682a72a4cf"
      },
      {
        "path": "src/renderer/workbench/styles/workbench.css",
        "state": "present",
        "sha256": "c34d50f48cb1b8ad3867a0d6d16e721afb976ec95b0958bac6c0e31a08ec2c39"
      },
      {
        "path": "src/renderer/workbench/views/tools/page.js",
        "state": "present",
        "sha256": "074d2dfffc2ec1534af7329899dce5b23213cf344a4a0e9ad41d304129bd7661"
      },
      {
        "path": "src/renderer/workbench/views/tools/recognition.js",
        "state": "present",
        "sha256": "618d26c445fdaaba4fea8065a880b6a96d51aced7757a50ed183f3f8b7fc6019"
      },
      {
        "path": "src/worker/project/index.js",
        "state": "present",
        "sha256": "b0987f158856bd46a5d253c8efcac28e7996842c92ea5848e89f10ed2315dbd5"
      },
      {
        "path": "src/worker/project/tools-service.js",
        "state": "present",
        "sha256": "ae07144a836d949fad25afe4c2fc17f79c5050f348b20bed8a7b1efa565784d4"
      },
      {
        "path": "tests/e2e/scenarios/tools.mjs",
        "state": "present",
        "sha256": "32948a419750cda0c957f658f97ba0fdd6c7b29ffd0bfab24fa6e9a9ebcdc81b"
      }
    ],
    "git": null
  },
  "environment": {
    "host": "Codex / macOS",
    "model": "unavailable",
    "runtime": "3.11.18"
  },
  "findings": [
    {
      "id": "F01",
      "severity": "medium",
      "check": "会话与楼层切换",
      "location": "plan/plan-20261205-01-识别与校验.md:71",
      "problem": "计划写明“点击切换其他楼层（activateMap）…均经 guardLeave()”，遗漏从项目地图删除当前楼层后的自动切换。",
      "trigger": "识别面板已显示结果，使用当前楼层的右键删除操作并确认。app.js:875–877 调用 resetMap()，有下一层时以 skipGuard: true 打开。",
      "impact": "后台取消旧作业和预览，但前端仍可能保留旧列表和轮廓并画到另一楼层。草稿写入另有作用域校验。",
      "fix": "T01 在当前楼层实际删除前处理未应用选择与正在提交状态，取消删除时保留面板。在 resetMap 清理旧会话。使用两层项目副本验证删除后旧列表和轮廓消失。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "APP",
        "REG",
        "WK",
        "SURF",
        "PG"
      ]
    },
    {
      "id": "F02",
      "severity": "medium",
      "check": "提交期间更换识别目标",
      "location": "plan/plan-20261205-01-识别与校验.md:71",
      "problem": "“若 state.recognition 已打开…调用 state.recognition.setTarget(target)”位于离开守卫之前；第 78 行又要求提交成功后关闭面板。",
      "trigger": "应用请求尚未返回，用户从地图区域右键指定新目标或重新框选。",
      "impact": "旧提交仍可能成功，它的成功回调会关闭刚切换的新目标，界面反馈与实际提交对象不一致。",
      "fix": "T01/T02 在 setTarget 以及直接取消入口检查 committing，提交期间保留原目标直到响应完成。沿用 draftCommit 的 setCommitting 状态。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "APP",
        "PG",
        "REC"
      ]
    },
    {
      "id": "F03",
      "severity": "medium",
      "check": "定位目标可见性",
      "location": "plan/plan-20261205-01-识别与校验.md:70",
      "problem": "“调用 centerMapOn”把目标放到整块画布的中心，第 79 行规定的可拖动面板可能正好覆盖该点。",
      "trigger": "1280px 宽、默认两侧栏展开时，地图视口宽约 744px，中心 x≈372；初始面板占 x=16–388。清单足够长时，纵向也覆盖中心。",
      "impact": "即使居中与缩放断言通过，操作员仍可能看不到所定位的书架或回波。",
      "fix": "T01/T02 在定位中心被面板遮住时，用剩余可见区域放置目标，其他情况保留既有居中行为。T03 在长清单场景确认目标屏幕坐标位于面板外。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "APP",
        "CSS",
        "V",
        "SURF"
      ]
    },
    {
      "id": "F04",
      "severity": "medium",
      "check": "打包失败回退",
      "location": "plan/plan-20261205-01-识别与校验.md:128",
      "problem": "“scripts/build.mjs 失败会自动回退版本号”，而恢复 .app 并启动旧版的步骤只明确列在新包启动或交互失败之后。",
      "trigger": "T04 已停止受管应用，npm run package 随后失败。",
      "impact": "构建脚本还原两个 npm 文件后退出，旧版不会自动恢复运行。若输出包已被替换，还需使用备份。",
      "fix": "T04 明确任何打包失败均先核对原路径 .app，按需从 1.0.5 备份恢复，刷新清单并启动，复核 running-managed 和标题栏版本。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "B",
        "README"
      ]
    },
    {
      "id": "F05",
      "severity": "low",
      "check": "后台兼容口径",
      "location": "plan/plan-20261205-01-识别与校验.md:36",
      "problem": "“前后端双重保持该校验约束”容易把 same 理解成后台也须拒绝的输入。",
      "trigger": "若为了满足这句验收描述修改或测试 tools.applyRecognition 对 same 的处理。",
      "impact": "可能增加超出 UI 需求的后台行为变更，影响依赖旧兼容行为的调用。",
      "fix": "实施时指明前端排除 same，现有服务允许 same 并跳过。前后台均拒绝采用 conflict 和 adoptable:false 的条目。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "SVC"
      ]
    },
    {
      "id": "F06",
      "severity": "medium",
      "check": "退出框选模式",
      "location": "plan/plan-20261205-01-识别与校验.md:78",
      "problem": "“首次切到 box 且尚无 box 时…自动进入 fit 模式”只规定进入；第 70–71 行处理成功拖拽、Escape 和关闭。",
      "trigger": "切到选框后还没拖动，先改回全图或区域，再在主地图拖动。",
      "impact": "画布仍按 fit 处理拖拽并派发 boxCorners，面板会回到刚退出的选框范围；若此时已取得区域识别结果，它也会被清空。",
      "fix": "T02 在离开 box 范围且当前为 fit 时调用 setMode(\"select\")。用一次“选框→区域→地图拖动”验证范围保持。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "SURF",
        "REC"
      ]
    }
  ],
  "unchecked": [],
  "evidence": [
    {
      "id": "P",
      "path": "plan/plan-20261205-01-识别与校验.md",
      "sha256": "9e9b0266a5a58e4d45fbcf4b408edc4774e716a7816386e3d584d0114fdf3d94",
      "summary": "T01、T02 的面板生命周期和定位契约，T03 的验证安排，以及 T04 的发布与回退步骤。"
    },
    {
      "id": "R",
      "path": "prompt/prompt-20261205-01-识别与校验.md",
      "sha256": "d367b52f9fbef0f8e5b6583686e9c7ad055afd12f0614d2710b24313f98b1dd8",
      "summary": "原始需求的紧凑标题、页签、主地图、全选与全部应用。"
    },
    {
      "id": "A",
      "path": "AGENTS.md",
      "sha256": "27720492772ad2a5a159d737249da4a3931e14fb8fb4c8ec519abc761d93bb05",
      "summary": "项目交付、验证和变更约束。"
    },
    {
      "id": "C",
      "path": "code_rule.md",
      "sha256": "cd868046be408c274fb5326ce9d4d8abc0aa049873f7e2ddcdae03443f0f4e68",
      "summary": "编码与兼容性、重试和数据一致性约束。"
    },
    {
      "id": "APP",
      "path": "src/renderer/workbench/core/app.js",
      "sha256": "55e3fa97a6c8dc889a91c9ec83f10cd4b813484516af98e2676710d670b558c6",
      "summary": "第 282–294、416–427、856–877 行，地图行右键、重置和跳过守卫的自动切换。第 169–179 行设置左右栏。"
    },
    {
      "id": "REG",
      "path": "src/renderer/commands/registry.js",
      "sha256": "a63cba2a640fbcd843e662e21bada3a595bea548a5d88de9ca39c83639e76dea",
      "summary": "第 35、107、147–155 行，地图删除入口和可用条件。"
    },
    {
      "id": "WK",
      "path": "src/worker/project/index.js",
      "sha256": "b0987f158856bd46a5d253c8efcac28e7996842c92ea5848e89f10ed2315dbd5",
      "summary": "第 423–438 行，删除地图时取消关联作业并清理后台预览。"
    },
    {
      "id": "PG",
      "path": "src/renderer/workbench/views/tools/page.js",
      "sha256": "074d2dfffc2ec1534af7329899dce5b23213cf344a4a0e9ad41d304129bd7661",
      "summary": "isCurrent 的作用域检查以及 draftCommit 等待回复、刷新修订、复位提交状态的顺序。"
    },
    {
      "id": "REC",
      "path": "src/renderer/workbench/views/tools/recognition.js",
      "sha256": "618d26c445fdaaba4fea8065a880b6a96d51aced7757a50ed183f3f8b7fc6019",
      "summary": "第 209–226、278–282 行，失效预览、清空勾选和范围切换逻辑。"
    },
    {
      "id": "SURF",
      "path": "src/renderer/workbench/core/canvas-surface.js",
      "sha256": "e86a1138731b5321a3852b22aaa7d869423c1d9fc28a990018526e682a72a4cf",
      "summary": "paint 合并叠加层；第 107–110 行按画布中心定位，第 199–204 行在 fit 模式下分发识别选框。"
    },
    {
      "id": "V",
      "path": "src/renderer/canvas/view.js",
      "sha256": "77fe86f373ae57caa111719a1001c2ecb9c08a9ee421b453a8c320a4fdbf6107",
      "summary": "第 31–33 行，使用整个视口的宽高计算定位点。"
    },
    {
      "id": "CSS",
      "path": "src/renderer/workbench/styles/workbench.css",
      "sha256": "c34d50f48cb1b8ad3867a0d6d16e721afb976ec95b0958bac6c0e31a08ec2c39",
      "summary": "工作台三栏布局、浮动面板与窄窗规则。"
    },
    {
      "id": "SVC",
      "path": "src/worker/project/tools-service.js",
      "sha256": "ae07144a836d949fad25afe4c2fc17f79c5050f348b20bed8a7b1efa565784d4",
      "summary": "第 302–335 行，后台批量校验、跳过 same 以及一次 applyEdit。"
    },
    {
      "id": "B",
      "path": "scripts/build.mjs",
      "sha256": "a6b1d84551b94ce17709ed5c4a6a61b8868f5b95295ce5567b76ea8289855f5a",
      "summary": "第 26–38 行，构建失败只还原两个 npm 版本清单。"
    },
    {
      "id": "README",
      "path": "README.md",
      "sha256": "7aa0e6be1bdc8b6bdc828675d1bb812f825f38bf9f62dfb509dc803e6c0d7f43",
      "summary": "StackPilot 使用项目内 .app 的托管和刷新、启停流程。"
    },
    {
      "id": "PKG",
      "path": "package.json",
      "sha256": "e9ff54a610f36a01815e12e22c97739aedebe9a79661ac1765316a9a8bf27cfc",
      "summary": "当前基线 1.0.5，package、probe 和 test 命令。"
    },
    {
      "id": "E2E",
      "path": "tests/e2e/scenarios/tools.mjs",
      "sha256": "32948a419750cda0c957f658f97ba0fdd6c7b29ffd0bfab24fa6e9a9ebcdc81b",
      "summary": "已有点列、42 候选、单次应用撤销和区域入口场景。"
    },
    {
      "id": "BENCH",
      "path": "scripts/benchmark-scale.mjs",
      "sha256": "35dbefd83cbaffe60dee8530f42803e8fcb4892c609d1c8d60bca9f5fd4776dd",
      "summary": "第 296–319 行，真实识别结果延迟递送与切层验证。"
    },
    {
      "id": "structure",
      "path": "plan/reviews/20261205-01-识别与校验/structure.json",
      "sha256": "8f1c9eb6266bb40a08d2bb52f50021869eac82049328556c1cc4f0906dae4554",
      "summary": "检查器识别 4 个任务、6 项验收，0 错误、0 警告。"
    }
  ],
  "coverage": [
    {
      "id": "1",
      "status": "checked",
      "note": "T01 提供槽位与大地图接口，T02 挂载组件，T03 联合验证后由 T04 发布。",
      "evidence_ids": [
        "P",
        "structure"
      ]
    },
    {
      "id": "2",
      "status": "checked",
      "note": "现有入口、测试脚本和 npm 命令与任务约定一致。#recognition-slot 和新会话方法由 T01 产出。",
      "evidence_ids": [
        "P",
        "APP",
        "SURF",
        "PKG",
        "E2E"
      ]
    },
    {
      "id": "3",
      "status": "checked",
      "note": "紧凑标题、页签、无分页、全选、全部应用和主地图分别有任务及验收；定位目标需在面板外可见。",
      "evidence_ids": [
        "R",
        "P",
        "V"
      ]
    },
    {
      "id": "4",
      "status": "checked",
      "note": "大部分实现路径明确，切换识别目标、范围和楼层时的状态处置可在现有文件补齐。",
      "evidence_ids": [
        "P",
        "APP",
        "REC",
        "PG"
      ]
    },
    {
      "id": "5",
      "status": "checked",
      "note": "后台保护和原工具页均有保留范围与例外条件，same 项兼容策略见问题说明。",
      "evidence_ids": [
        "P",
        "SVC",
        "C"
      ]
    },
    {
      "id": "6",
      "status": "checked",
      "note": "AT01–AT06 有任务承接，42 行显示、筛选全选和真实草稿应用分别有验证入口。补足下列边界场景即可。",
      "evidence_ids": [
        "P",
        "E2E",
        "BENCH",
        "structure"
      ]
    },
    {
      "id": "7",
      "status": "checked",
      "note": "已核对画布、会话、草稿提交和删除地图的实际调用路径。",
      "evidence_ids": [
        "APP",
        "SURF",
        "REG",
        "WK",
        "PG",
        "SVC"
      ]
    },
    {
      "id": "8",
      "status": "checked",
      "note": "已有可恢复的旧包备份步骤，需要把打包命令失败也接到旧包核验与启动。",
      "evidence_ids": [
        "P",
        "B",
        "README"
      ]
    },
    {
      "id": "9",
      "status": "checked",
      "note": "第 6 节对写入范围、后台改动、命令与验收调整规定了确认和重审流程。",
      "evidence_ids": [
        "P",
        "A"
      ]
    }
  ],
  "executions": [
    {
      "id": "structure",
      "acceptance_ids": [
        "structure"
      ],
      "command": [
        "python3",
        "/Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py",
        "plan/plan-20261205-01-识别与校验.md",
        "--repo",
        ".",
        "--json"
      ],
      "cwd": "/Users/solution/v.Vision-Based-Algorithm/map-marker-tool",
      "started_at": "2026-12-05T20:06:33.929976+08:00",
      "finished_at": "2026-12-05T20:06:33.953718+08:00",
      "returncode": 0,
      "outcome": "passed",
      "log_evidence_id": "structure",
      "source_unchanged": true
    }
  ],
  "policy_id": "formal-review",
  "summary": "可开工。结构检查 0 错误、0 警告。五项中风险均可在原任务内修正：处理删除当前楼层、提交中更换目标、定位遮挡、离开选框后的模式复位，以及打包失败后的旧版恢复。另有一项低风险涉及后台对 same 的既有兼容行为。本次为开发计划评审，产品验收由 T03、T04 执行。",
  "plan": "plan/plan-20261205-01-识别与校验.md",
  "issues_found": 6,
  "severity": {
    "critical": 0,
    "high": 0,
    "medium": 5,
    "low": 1
  },
  "issues": [
    {
      "id": "F01",
      "severity": "medium",
      "check": "会话与楼层切换",
      "location": "plan/plan-20261205-01-识别与校验.md:71",
      "problem": "计划写明“点击切换其他楼层（activateMap）…均经 guardLeave()”，遗漏从项目地图删除当前楼层后的自动切换。",
      "trigger": "识别面板已显示结果，使用当前楼层的右键删除操作并确认。app.js:875–877 调用 resetMap()，有下一层时以 skipGuard: true 打开。",
      "impact": "后台取消旧作业和预览，但前端仍可能保留旧列表和轮廓并画到另一楼层。草稿写入另有作用域校验。",
      "fix": "T01 在当前楼层实际删除前处理未应用选择与正在提交状态，取消删除时保留面板。在 resetMap 清理旧会话。使用两层项目副本验证删除后旧列表和轮廓消失。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "APP",
        "REG",
        "WK",
        "SURF",
        "PG"
      ]
    },
    {
      "id": "F02",
      "severity": "medium",
      "check": "提交期间更换识别目标",
      "location": "plan/plan-20261205-01-识别与校验.md:71",
      "problem": "“若 state.recognition 已打开…调用 state.recognition.setTarget(target)”位于离开守卫之前；第 78 行又要求提交成功后关闭面板。",
      "trigger": "应用请求尚未返回，用户从地图区域右键指定新目标或重新框选。",
      "impact": "旧提交仍可能成功，它的成功回调会关闭刚切换的新目标，界面反馈与实际提交对象不一致。",
      "fix": "T01/T02 在 setTarget 以及直接取消入口检查 committing，提交期间保留原目标直到响应完成。沿用 draftCommit 的 setCommitting 状态。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "APP",
        "PG",
        "REC"
      ]
    },
    {
      "id": "F03",
      "severity": "medium",
      "check": "定位目标可见性",
      "location": "plan/plan-20261205-01-识别与校验.md:70",
      "problem": "“调用 centerMapOn”把目标放到整块画布的中心，第 79 行规定的可拖动面板可能正好覆盖该点。",
      "trigger": "1280px 宽、默认两侧栏展开时，地图视口宽约 744px，中心 x≈372；初始面板占 x=16–388。清单足够长时，纵向也覆盖中心。",
      "impact": "即使居中与缩放断言通过，操作员仍可能看不到所定位的书架或回波。",
      "fix": "T01/T02 在定位中心被面板遮住时，用剩余可见区域放置目标，其他情况保留既有居中行为。T03 在长清单场景确认目标屏幕坐标位于面板外。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "APP",
        "CSS",
        "V",
        "SURF"
      ]
    },
    {
      "id": "F04",
      "severity": "medium",
      "check": "打包失败回退",
      "location": "plan/plan-20261205-01-识别与校验.md:128",
      "problem": "“scripts/build.mjs 失败会自动回退版本号”，而恢复 .app 并启动旧版的步骤只明确列在新包启动或交互失败之后。",
      "trigger": "T04 已停止受管应用，npm run package 随后失败。",
      "impact": "构建脚本还原两个 npm 文件后退出，旧版不会自动恢复运行。若输出包已被替换，还需使用备份。",
      "fix": "T04 明确任何打包失败均先核对原路径 .app，按需从 1.0.5 备份恢复，刷新清单并启动，复核 running-managed 和标题栏版本。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "B",
        "README"
      ]
    },
    {
      "id": "F05",
      "severity": "low",
      "check": "后台兼容口径",
      "location": "plan/plan-20261205-01-识别与校验.md:36",
      "problem": "“前后端双重保持该校验约束”容易把 same 理解成后台也须拒绝的输入。",
      "trigger": "若为了满足这句验收描述修改或测试 tools.applyRecognition 对 same 的处理。",
      "impact": "可能增加超出 UI 需求的后台行为变更，影响依赖旧兼容行为的调用。",
      "fix": "实施时指明前端排除 same，现有服务允许 same 并跳过。前后台均拒绝采用 conflict 和 adoptable:false 的条目。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "SVC"
      ]
    },
    {
      "id": "F06",
      "severity": "medium",
      "check": "退出框选模式",
      "location": "plan/plan-20261205-01-识别与校验.md:78",
      "problem": "“首次切到 box 且尚无 box 时…自动进入 fit 模式”只规定进入；第 70–71 行处理成功拖拽、Escape 和关闭。",
      "trigger": "切到选框后还没拖动，先改回全图或区域，再在主地图拖动。",
      "impact": "画布仍按 fit 处理拖拽并派发 boxCorners，面板会回到刚退出的选框范围；若此时已取得区域识别结果，它也会被清空。",
      "fix": "T02 在离开 box 范围且当前为 fit 时调用 setMode(\"select\")。用一次“选框→区域→地图拖动”验证范围保持。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "SURF",
        "REC"
      ]
    }
  ]
}
```
