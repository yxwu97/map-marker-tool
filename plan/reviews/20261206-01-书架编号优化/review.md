# ewan-plan-review — plan-20261206-01-shelf-review

状态：complete；结论：fail；模式：review；独立性：independent

策略：formal-review；对象摘要：`c43bb4e6dc9cc9af7a0510189323cd3edaec77286faab4348fdc1a24a480c8b4`

结构检查通过，7 项任务、8 项验收，零错误及警告。T01 编号分配与接续查重、T02 改点后冲突复核须先修订。四角编辑、刚体变换、说明界面和历史基线可独立推进。其余意见在对应步骤实施或发布前解决。

## 问题
- F01 [high] plan/plan-20261206-01-书架编号优化.md:80：自动架按 effectiveStartRack + autoIndex++ 取号，未避开手动架号。 触发：起号为 1，两架按甲、乙排序。甲锁为 2，乙自动也得 2。；影响：默认起始列相同会触发重名拦截。手动调整一架即使有空号也无法保存。；修法：T01 分配前预留手动号，按区域顺序给自动架分配未占号，同架号分段只预留一次。用两架换号与同号分段验证。；证据：P, R（Contradictory）
- F02 [high] plan/plan-20261206-01-书架编号优化.md:81：按 regionId 查重会遗漏显式接续区域产生的相同完整点名。 触发：接续区继承源区前缀，将其一架手动锁为源区在用架号，两架均从 1 列起算。；影响：属性预览和草稿保存均可成功，发布预检却因 DUPLICATE_NODE_NAME 阻止发布。；修法：T01/T02 按实际输出的完整正式点名跨共享前缀核对，返回冲突双方区域与书架。验证源区与接续区保存和发布预检的一致性。；证据：P, R, U（Source Supported）
- F03 [high] plan/plan-20261206-01-书架编号优化.md:91：“quadError…合法时以覆盖四角替代”保留了改点前的候选分类，未核对新位置的冲突和匹配目标。 触发：把选框内的新候选四角移到已删除架位置，仍保持规定绕序且在地图内，再应用。；影响：可绕过显式恢复流程，在同一位置创建新架。多条候选改点后相互重叠也可沿旧分类写入。；修法：T02 提交前按预览范围、编辑后的候选集合和当前书架复用 classifyLocalShelfFits。发生冲突或匹配目标变化时保留草稿并提示重新确认。；证据：P, D, T, C（Source Supported）
- F04 [medium] plan/plan-20261206-01-书架编号优化.md:98：分别定义单行可选与 adoptableCandidateIds，遗漏实际全选事件遍历 this.checkboxes 的路径。 触发：南昌 12 行都可单选后，在全部结果视图点击全选，再点击应用选中。；影响：实际勾选 12 条，原定须逐条确认的 2 条也被提交。；修法：T03 让 toggleAll 仅遍历当前筛选结果的 adoptableCandidateIds。沿用现有 12 行场景验证真实按钮及提交行号。；证据：P, V（Source Supported）
- F05 [medium] plan/plan-20261206-01-书架编号优化.md:98：“editedCorners.set(row.id, nextPoints)”未随识别预览失效。每次识别的行号都从 1 开始。 触发：改第一轮的行 1，切换识别范围或重新识别，再采用新预览的行 1。；影响：新候选可能收到上一轮书架的四角，版本与 previewId 校验仍然通过。；修法：T03 在既有 invalidate 中清空 editingRow 和 editedCorners，并只提交本预览已选行的覆盖坐标。验证两次识别复用行号。；证据：P, T, V（Source Supported）
- F06 [medium] plan/plan-20261206-01-书架编号优化.md:90：按 shelf.merge 生命周期合并并更新主架 faceConfig，未适配已有 shelf.unmerge 的恢复校验。 触发：把 1 列与 3–5 列两段补齐成 1–5 列，未做其他编辑就选择恢复已合并书架。；影响：现有逻辑比较合并前主架 faceConfig 与合并后当前值，会拒绝显式恢复。草稿 undo 的验收未覆盖该入口。；修法：T02 同时保留合并前原值及合并后校验值，旧 restore 使用旧逻辑。验一次补齐合并后立即恢复两架。；证据：P, C（Source Supported）
- F07 [medium] plan/plan-20261206-01-书架编号优化.md:82：分节示意及截取只接收一个 columns，既有属性和新版属性均允许 A/B 两面列数不同。 触发：对已保存 A 面 4 列、B 面 5 列的书架执行物理删节或补节。；影响：按单一 N 截取不能同时对齐两面的分节边界，重写两面列数可能丢失原编号。；修法：T01/T05 实现此类架的节操作前约定处理方式。最小做法是显示两面列数并提示先显式统一，再开放分节。该限制需用户确认。；证据：P, B（Source Supported）
- F08 [medium] plan/plan-20261206-01-书架编号优化.md:165：构建失败分支仅提到“自动还原版本号”，未将已停机应用恢复到可用状态。 触发：受管应用已退出，Forge 在覆盖输出目录后打包失败。；影响：两个版本文件已恢复，但有效 app 可能缺失，StackPilot 仍然停机。；修法：T07 将打包失败也接入旧包核验、必要时恢复备份、刷新清单、启动并核对旧版本与托管状态的既有步骤。；证据：P, K, G（Source Supported）

## 覆盖与未检查项
- 1：checked — T01 至 T07 的前置关系、并行写入边界及汇聚顺序已核对。
- 2：checked — 核对指定现有模块、计划新增文件的创建任务、两份地图样本及打包入口。
- 3：checked — 六项需求均有对应任务。异列数历史架的分节语义需局部确认。
- 4：failed — 手动号与自动号的分配伪代码会使合法改号失败。
- 5：checked — 核对 v1 无迁移、旧显式 start、264 行字节基线及草稿点名唯一性约束。
- 6：checked — R01–R06 对应 T01–T07 和 AT01–AT08。全选事件应验最终提交行号。
- 7：failed — 改点到入库、接续区命名到发布存在已证实的跨模块缺口。补节合并需兼顾现有恢复入口。
- 8：checked — 有旧包与版本备份。构建失败分支还需恢复服务可用性。
- 9：checked — 第 6 节说明允许微调的边界、暂停条件及重审流程。

## 执行证据
- structure：python3 /Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py plan/plan-20261206-01-书架编号优化.md --repo . --json；cwd=/Users/solution/v.Vision-Based-Algorithm/map-marker-tool；2026-12-06T06:52:00.271238+00:00 → 2026-12-06T06:52:00.290276+00:00；passed；exit=0
- P：plan/plan-20261206-01-书架编号优化.md；sha256=54dce10b394976889a9cf21dec683cb661833372643da77a11c08a517a677aab；第 22–27、50–59、80–98、113、139–146、154–174 行，需求映射、算法、验收与回退。
- Q：prompt/prompt-20261206-01-书架编号优化.md；sha256=b00ca4245bd0e5ad471ce33ee045fab3bed0d73329450e4157e0e695959634d8；六项需求及物理分节、改点、编号与重名拦截原文。
- R：src/shared/annotations/regions.js；sha256=79b3cc859033dce4730c91b5b437261bfa48fa0cceca941cd9b0d4252cfa2387；第 287–322 行，显式接续继承前缀、采用源区终号计算后一区编号。
- U：src/worker/project/publish-service.js；sha256=c6452dc6d4dd00b8115b87f743de7d443f2985a96fbd2d7bac836bddf46922f4；第 60–76、240、253 行，全图完整点名判重，错误禁止发布。
- D：src/shared/annotations/detector.js；sha256=c84fc3fb77d373cc81c955cb347a5d98d0a4e59f2482739c6ade9f90a2744538；第 804–835 行，按选框、活跃与隐藏书架、其他候选及匹配目标分类。
- T：src/worker/project/tools-service.js；sha256=ae07144a836d949fad25afe4c2fc17f79c5050f348b20bed8a7b1efa565784d4；第 286–297、310–332 行，每轮从 1 分配行号，以原分类调用新增或几何更新，统一提交。
- C：src/worker/project/draft-commands.js；sha256=fa5d00a9af9e0254ae20bc91cbe98f7709b20fa8d206ac1b39136cce155f2cc8；第 326–336、391–406 行，单架创建和改点不重新识别冲突。第 490–516 行，合并恢复保存和比较主架原配置。
- V：src/renderer/workbench/views/tools/recognition.js；sha256=40a2af933cda97678e03e0953bc240daaa2d1dd1fa8ed99ad05f14885c7bf43d；第 276–316、419–432、448–451 行，全选直接操作可选复选框，重跑先 invalidate，再缓存本轮结果。
- B：src/renderer/workbench/views/editors/properties.js；sha256=ec46f5703eea0e2eeb91960aef97c1baa257f97f8ec1dc5e6b198c58b620dd72；第 23–42 行，A/B 节数独立设置、验证与保存。
- K：scripts/build.mjs；sha256=a6b1d84551b94ce17709ed5c4a6a61b8868f5b95295ce5567b76ea8289855f5a；第 25–38 行，失败仅恢复 package.json 和 lockfile。已安装 Forge package.js 第 177 行启用 overwrite，packager.js 第 87–92 行删除输出目录后重建。
- G：README.md；sha256=7aa0e6be1bdc8b6bdc828675d1bb812f825f38bf9f62dfb509dc803e6c0d7f43；第 36–53 行，托管包路径、正常启停、刷新与版本核对。
- L：tests/integration/project-draft-service.test.mjs；sha256=097083ef26a06e9e9a37fe3c86c90a55350362387ccf11fc91b013500f73c01a；第 573–578 行现有存疑候选断言，第 629–654 行已有诸暨 264 行 CSV 字节基线。
- STRUCT：plan/reviews/20261206-01-书架编号优化/structure.json；sha256=38da4532d661cfe588d586959ae593d211e744d3dd4986430f41f74d4dec1c80；结构检查识别 7 个任务与 8 项验收，错误及警告均为零。

## 结构化结果

```json review-summary
{
  "schema_version": "1.0",
  "toolkit_version": "0.1.0",
  "run_id": "plan-20261206-01-shelf-review",
  "skill": "ewan-plan-review",
  "mode": "review",
  "status": "complete",
  "verdict": "fail",
  "review_mode": "independent",
  "delegation": {
    "role": "ewan-plan-reviewer",
    "skill": "ewan-plan-review",
    "run_id": "/root/review",
    "dispatcher_id": "/root",
    "record_path": "plan/reviews/20261206-01-书架编号优化/delegation.json",
    "record_sha256": "89b9230707dfe35bbba5a67d4545df7d64796f3a341a8f0cde7d050ac499de23"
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
        "path": "plan/plan-20261206-01-书架编号优化.md",
        "state": "present",
        "sha256": "54dce10b394976889a9cf21dec683cb661833372643da77a11c08a517a677aab"
      },
      {
        "path": "prompt/prompt-20261206-01-书架编号优化.md",
        "state": "present",
        "sha256": "b00ca4245bd0e5ad471ce33ee045fab3bed0d73329450e4157e0e695959634d8"
      },
      {
        "path": "scripts/build.mjs",
        "state": "present",
        "sha256": "a6b1d84551b94ce17709ed5c4a6a61b8868f5b95295ce5567b76ea8289855f5a"
      },
      {
        "path": "src/renderer/workbench/views/editors/properties.js",
        "state": "present",
        "sha256": "ec46f5703eea0e2eeb91960aef97c1baa257f97f8ec1dc5e6b198c58b620dd72"
      },
      {
        "path": "src/renderer/workbench/views/tools/recognition.js",
        "state": "present",
        "sha256": "40a2af933cda97678e03e0953bc240daaa2d1dd1fa8ed99ad05f14885c7bf43d"
      },
      {
        "path": "src/shared/annotations/detector.js",
        "state": "present",
        "sha256": "c84fc3fb77d373cc81c955cb347a5d98d0a4e59f2482739c6ade9f90a2744538"
      },
      {
        "path": "src/shared/annotations/regions.js",
        "state": "present",
        "sha256": "79b3cc859033dce4730c91b5b437261bfa48fa0cceca941cd9b0d4252cfa2387"
      },
      {
        "path": "src/worker/project/draft-commands.js",
        "state": "present",
        "sha256": "fa5d00a9af9e0254ae20bc91cbe98f7709b20fa8d206ac1b39136cce155f2cc8"
      },
      {
        "path": "src/worker/project/publish-service.js",
        "state": "present",
        "sha256": "c6452dc6d4dd00b8115b87f743de7d443f2985a96fbd2d7bac836bddf46922f4"
      },
      {
        "path": "src/worker/project/tools-service.js",
        "state": "present",
        "sha256": "ae07144a836d949fad25afe4c2fc17f79c5050f348b20bed8a7b1efa565784d4"
      },
      {
        "path": "tests/integration/project-draft-service.test.mjs",
        "state": "present",
        "sha256": "097083ef26a06e9e9a37fe3c86c90a55350362387ccf11fc91b013500f73c01a"
      }
    ],
    "git": null
  },
  "environment": {
    "host": "Codex",
    "model": "unavailable",
    "runtime": "Python 3.11.18，当前工作树只读审核"
  },
  "findings": [
    {
      "id": "F01",
      "severity": "high",
      "check": "4",
      "location": "plan/plan-20261206-01-书架编号优化.md:80",
      "problem": "自动架按 effectiveStartRack + autoIndex++ 取号，未避开手动架号。",
      "trigger": "起号为 1，两架按甲、乙排序。甲锁为 2，乙自动也得 2。",
      "impact": "默认起始列相同会触发重名拦截。手动调整一架即使有空号也无法保存。",
      "fix": "T01 分配前预留手动号，按区域顺序给自动架分配未占号，同架号分段只预留一次。用两架换号与同号分段验证。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "P",
        "R"
      ]
    },
    {
      "id": "F02",
      "severity": "high",
      "check": "7",
      "location": "plan/plan-20261206-01-书架编号优化.md:81",
      "problem": "按 regionId 查重会遗漏显式接续区域产生的相同完整点名。",
      "trigger": "接续区继承源区前缀，将其一架手动锁为源区在用架号，两架均从 1 列起算。",
      "impact": "属性预览和草稿保存均可成功，发布预检却因 DUPLICATE_NODE_NAME 阻止发布。",
      "fix": "T01/T02 按实际输出的完整正式点名跨共享前缀核对，返回冲突双方区域与书架。验证源区与接续区保存和发布预检的一致性。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "R",
        "U"
      ]
    },
    {
      "id": "F03",
      "severity": "high",
      "check": "7",
      "location": "plan/plan-20261206-01-书架编号优化.md:91",
      "problem": "“quadError…合法时以覆盖四角替代”保留了改点前的候选分类，未核对新位置的冲突和匹配目标。",
      "trigger": "把选框内的新候选四角移到已删除架位置，仍保持规定绕序且在地图内，再应用。",
      "impact": "可绕过显式恢复流程，在同一位置创建新架。多条候选改点后相互重叠也可沿旧分类写入。",
      "fix": "T02 提交前按预览范围、编辑后的候选集合和当前书架复用 classifyLocalShelfFits。发生冲突或匹配目标变化时保留草稿并提示重新确认。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "D",
        "T",
        "C"
      ]
    },
    {
      "id": "F04",
      "severity": "medium",
      "check": "6",
      "location": "plan/plan-20261206-01-书架编号优化.md:98",
      "problem": "分别定义单行可选与 adoptableCandidateIds，遗漏实际全选事件遍历 this.checkboxes 的路径。",
      "trigger": "南昌 12 行都可单选后，在全部结果视图点击全选，再点击应用选中。",
      "impact": "实际勾选 12 条，原定须逐条确认的 2 条也被提交。",
      "fix": "T03 让 toggleAll 仅遍历当前筛选结果的 adoptableCandidateIds。沿用现有 12 行场景验证真实按钮及提交行号。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "V"
      ]
    },
    {
      "id": "F05",
      "severity": "medium",
      "check": "7",
      "location": "plan/plan-20261206-01-书架编号优化.md:98",
      "problem": "“editedCorners.set(row.id, nextPoints)”未随识别预览失效。每次识别的行号都从 1 开始。",
      "trigger": "改第一轮的行 1，切换识别范围或重新识别，再采用新预览的行 1。",
      "impact": "新候选可能收到上一轮书架的四角，版本与 previewId 校验仍然通过。",
      "fix": "T03 在既有 invalidate 中清空 editingRow 和 editedCorners，并只提交本预览已选行的覆盖坐标。验证两次识别复用行号。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "T",
        "V"
      ]
    },
    {
      "id": "F06",
      "severity": "medium",
      "check": "7",
      "location": "plan/plan-20261206-01-书架编号优化.md:90",
      "problem": "按 shelf.merge 生命周期合并并更新主架 faceConfig，未适配已有 shelf.unmerge 的恢复校验。",
      "trigger": "把 1 列与 3–5 列两段补齐成 1–5 列，未做其他编辑就选择恢复已合并书架。",
      "impact": "现有逻辑比较合并前主架 faceConfig 与合并后当前值，会拒绝显式恢复。草稿 undo 的验收未覆盖该入口。",
      "fix": "T02 同时保留合并前原值及合并后校验值，旧 restore 使用旧逻辑。验一次补齐合并后立即恢复两架。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "C"
      ]
    },
    {
      "id": "F07",
      "severity": "medium",
      "check": "3",
      "location": "plan/plan-20261206-01-书架编号优化.md:82",
      "problem": "分节示意及截取只接收一个 columns，既有属性和新版属性均允许 A/B 两面列数不同。",
      "trigger": "对已保存 A 面 4 列、B 面 5 列的书架执行物理删节或补节。",
      "impact": "按单一 N 截取不能同时对齐两面的分节边界，重写两面列数可能丢失原编号。",
      "fix": "T01/T05 实现此类架的节操作前约定处理方式。最小做法是显示两面列数并提示先显式统一，再开放分节。该限制需用户确认。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "B"
      ]
    },
    {
      "id": "F08",
      "severity": "medium",
      "check": "8",
      "location": "plan/plan-20261206-01-书架编号优化.md:165",
      "problem": "构建失败分支仅提到“自动还原版本号”，未将已停机应用恢复到可用状态。",
      "trigger": "受管应用已退出，Forge 在覆盖输出目录后打包失败。",
      "impact": "两个版本文件已恢复，但有效 app 可能缺失，StackPilot 仍然停机。",
      "fix": "T07 将打包失败也接入旧包核验、必要时恢复备份、刷新清单、启动并核对旧版本与托管状态的既有步骤。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "K",
        "G"
      ]
    }
  ],
  "unchecked": [],
  "evidence": [
    {
      "id": "P",
      "path": "plan/plan-20261206-01-书架编号优化.md",
      "summary": "第 22–27、50–59、80–98、113、139–146、154–174 行，需求映射、算法、验收与回退。",
      "sha256": "54dce10b394976889a9cf21dec683cb661833372643da77a11c08a517a677aab"
    },
    {
      "id": "Q",
      "path": "prompt/prompt-20261206-01-书架编号优化.md",
      "summary": "六项需求及物理分节、改点、编号与重名拦截原文。",
      "sha256": "b00ca4245bd0e5ad471ce33ee045fab3bed0d73329450e4157e0e695959634d8"
    },
    {
      "id": "R",
      "path": "src/shared/annotations/regions.js",
      "summary": "第 287–322 行，显式接续继承前缀、采用源区终号计算后一区编号。",
      "sha256": "79b3cc859033dce4730c91b5b437261bfa48fa0cceca941cd9b0d4252cfa2387"
    },
    {
      "id": "U",
      "path": "src/worker/project/publish-service.js",
      "summary": "第 60–76、240、253 行，全图完整点名判重，错误禁止发布。",
      "sha256": "c6452dc6d4dd00b8115b87f743de7d443f2985a96fbd2d7bac836bddf46922f4"
    },
    {
      "id": "D",
      "path": "src/shared/annotations/detector.js",
      "summary": "第 804–835 行，按选框、活跃与隐藏书架、其他候选及匹配目标分类。",
      "sha256": "c84fc3fb77d373cc81c955cb347a5d98d0a4e59f2482739c6ade9f90a2744538"
    },
    {
      "id": "T",
      "path": "src/worker/project/tools-service.js",
      "summary": "第 286–297、310–332 行，每轮从 1 分配行号，以原分类调用新增或几何更新，统一提交。",
      "sha256": "ae07144a836d949fad25afe4c2fc17f79c5050f348b20bed8a7b1efa565784d4"
    },
    {
      "id": "C",
      "path": "src/worker/project/draft-commands.js",
      "summary": "第 326–336、391–406 行，单架创建和改点不重新识别冲突。第 490–516 行，合并恢复保存和比较主架原配置。",
      "sha256": "fa5d00a9af9e0254ae20bc91cbe98f7709b20fa8d206ac1b39136cce155f2cc8"
    },
    {
      "id": "V",
      "path": "src/renderer/workbench/views/tools/recognition.js",
      "summary": "第 276–316、419–432、448–451 行，全选直接操作可选复选框，重跑先 invalidate，再缓存本轮结果。",
      "sha256": "40a2af933cda97678e03e0953bc240daaa2d1dd1fa8ed99ad05f14885c7bf43d"
    },
    {
      "id": "B",
      "path": "src/renderer/workbench/views/editors/properties.js",
      "summary": "第 23–42 行，A/B 节数独立设置、验证与保存。",
      "sha256": "ec46f5703eea0e2eeb91960aef97c1baa257f97f8ec1dc5e6b198c58b620dd72"
    },
    {
      "id": "K",
      "path": "scripts/build.mjs",
      "summary": "第 25–38 行，失败仅恢复 package.json 和 lockfile。已安装 Forge package.js 第 177 行启用 overwrite，packager.js 第 87–92 行删除输出目录后重建。",
      "sha256": "a6b1d84551b94ce17709ed5c4a6a61b8868f5b95295ce5567b76ea8289855f5a"
    },
    {
      "id": "G",
      "path": "README.md",
      "summary": "第 36–53 行，托管包路径、正常启停、刷新与版本核对。",
      "sha256": "7aa0e6be1bdc8b6bdc828675d1bb812f825f38bf9f62dfb509dc803e6c0d7f43"
    },
    {
      "id": "L",
      "path": "tests/integration/project-draft-service.test.mjs",
      "summary": "第 573–578 行现有存疑候选断言，第 629–654 行已有诸暨 264 行 CSV 字节基线。",
      "sha256": "097083ef26a06e9e9a37fe3c86c90a55350362387ccf11fc91b013500f73c01a"
    },
    {
      "id": "STRUCT",
      "path": "plan/reviews/20261206-01-书架编号优化/structure.json",
      "sha256": "38da4532d661cfe588d586959ae593d211e744d3dd4986430f41f74d4dec1c80",
      "summary": "结构检查识别 7 个任务与 8 项验收，错误及警告均为零。"
    }
  ],
  "coverage": [
    {
      "id": "1",
      "status": "checked",
      "note": "T01 至 T07 的前置关系、并行写入边界及汇聚顺序已核对。",
      "evidence_ids": [
        "P",
        "STRUCT"
      ]
    },
    {
      "id": "2",
      "status": "checked",
      "note": "核对指定现有模块、计划新增文件的创建任务、两份地图样本及打包入口。",
      "evidence_ids": [
        "P",
        "L",
        "K",
        "G"
      ]
    },
    {
      "id": "3",
      "status": "checked",
      "note": "六项需求均有对应任务。异列数历史架的分节语义需局部确认。",
      "evidence_ids": [
        "P",
        "Q",
        "B"
      ]
    },
    {
      "id": "4",
      "status": "failed",
      "note": "手动号与自动号的分配伪代码会使合法改号失败。",
      "evidence_ids": [
        "P",
        "R"
      ]
    },
    {
      "id": "5",
      "status": "checked",
      "note": "核对 v1 无迁移、旧显式 start、264 行字节基线及草稿点名唯一性约束。",
      "evidence_ids": [
        "P",
        "L",
        "U"
      ]
    },
    {
      "id": "6",
      "status": "checked",
      "note": "R01–R06 对应 T01–T07 和 AT01–AT08。全选事件应验最终提交行号。",
      "evidence_ids": [
        "P",
        "Q",
        "V"
      ]
    },
    {
      "id": "7",
      "status": "failed",
      "note": "改点到入库、接续区命名到发布存在已证实的跨模块缺口。补节合并需兼顾现有恢复入口。",
      "evidence_ids": [
        "P",
        "R",
        "D",
        "U",
        "T",
        "C"
      ]
    },
    {
      "id": "8",
      "status": "checked",
      "note": "有旧包与版本备份。构建失败分支还需恢复服务可用性。",
      "evidence_ids": [
        "P",
        "K",
        "G"
      ]
    },
    {
      "id": "9",
      "status": "checked",
      "note": "第 6 节说明允许微调的边界、暂停条件及重审流程。",
      "evidence_ids": [
        "P"
      ]
    }
  ],
  "executions": [
    {
      "id": "structure",
      "acceptance_ids": [
        "1",
        "2"
      ],
      "command": [
        "python3",
        "/Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py",
        "plan/plan-20261206-01-书架编号优化.md",
        "--repo",
        ".",
        "--json"
      ],
      "cwd": "/Users/solution/v.Vision-Based-Algorithm/map-marker-tool",
      "started_at": "2026-12-06T06:52:00.271238+00:00",
      "finished_at": "2026-12-06T06:52:00.290276+00:00",
      "returncode": 0,
      "outcome": "passed",
      "log_evidence_id": "STRUCT",
      "source_unchanged": true
    }
  ],
  "policy_id": "formal-review",
  "summary": "结构检查通过，7 项任务、8 项验收，零错误及警告。T01 编号分配与接续查重、T02 改点后冲突复核须先修订。四角编辑、刚体变换、说明界面和历史基线可独立推进。其余意见在对应步骤实施或发布前解决。",
  "plan": "plan/plan-20261206-01-书架编号优化.md",
  "issues_found": 8,
  "severity": {
    "critical": 0,
    "high": 3,
    "medium": 5,
    "low": 0
  },
  "issues": [
    {
      "id": "F01",
      "severity": "high",
      "check": "4",
      "location": "plan/plan-20261206-01-书架编号优化.md:80",
      "problem": "自动架按 effectiveStartRack + autoIndex++ 取号，未避开手动架号。",
      "trigger": "起号为 1，两架按甲、乙排序。甲锁为 2，乙自动也得 2。",
      "impact": "默认起始列相同会触发重名拦截。手动调整一架即使有空号也无法保存。",
      "fix": "T01 分配前预留手动号，按区域顺序给自动架分配未占号，同架号分段只预留一次。用两架换号与同号分段验证。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "P",
        "R"
      ]
    },
    {
      "id": "F02",
      "severity": "high",
      "check": "7",
      "location": "plan/plan-20261206-01-书架编号优化.md:81",
      "problem": "按 regionId 查重会遗漏显式接续区域产生的相同完整点名。",
      "trigger": "接续区继承源区前缀，将其一架手动锁为源区在用架号，两架均从 1 列起算。",
      "impact": "属性预览和草稿保存均可成功，发布预检却因 DUPLICATE_NODE_NAME 阻止发布。",
      "fix": "T01/T02 按实际输出的完整正式点名跨共享前缀核对，返回冲突双方区域与书架。验证源区与接续区保存和发布预检的一致性。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "R",
        "U"
      ]
    },
    {
      "id": "F03",
      "severity": "high",
      "check": "7",
      "location": "plan/plan-20261206-01-书架编号优化.md:91",
      "problem": "“quadError…合法时以覆盖四角替代”保留了改点前的候选分类，未核对新位置的冲突和匹配目标。",
      "trigger": "把选框内的新候选四角移到已删除架位置，仍保持规定绕序且在地图内，再应用。",
      "impact": "可绕过显式恢复流程，在同一位置创建新架。多条候选改点后相互重叠也可沿旧分类写入。",
      "fix": "T02 提交前按预览范围、编辑后的候选集合和当前书架复用 classifyLocalShelfFits。发生冲突或匹配目标变化时保留草稿并提示重新确认。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "D",
        "T",
        "C"
      ]
    },
    {
      "id": "F04",
      "severity": "medium",
      "check": "6",
      "location": "plan/plan-20261206-01-书架编号优化.md:98",
      "problem": "分别定义单行可选与 adoptableCandidateIds，遗漏实际全选事件遍历 this.checkboxes 的路径。",
      "trigger": "南昌 12 行都可单选后，在全部结果视图点击全选，再点击应用选中。",
      "impact": "实际勾选 12 条，原定须逐条确认的 2 条也被提交。",
      "fix": "T03 让 toggleAll 仅遍历当前筛选结果的 adoptableCandidateIds。沿用现有 12 行场景验证真实按钮及提交行号。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "V"
      ]
    },
    {
      "id": "F05",
      "severity": "medium",
      "check": "7",
      "location": "plan/plan-20261206-01-书架编号优化.md:98",
      "problem": "“editedCorners.set(row.id, nextPoints)”未随识别预览失效。每次识别的行号都从 1 开始。",
      "trigger": "改第一轮的行 1，切换识别范围或重新识别，再采用新预览的行 1。",
      "impact": "新候选可能收到上一轮书架的四角，版本与 previewId 校验仍然通过。",
      "fix": "T03 在既有 invalidate 中清空 editingRow 和 editedCorners，并只提交本预览已选行的覆盖坐标。验证两次识别复用行号。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "T",
        "V"
      ]
    },
    {
      "id": "F06",
      "severity": "medium",
      "check": "7",
      "location": "plan/plan-20261206-01-书架编号优化.md:90",
      "problem": "按 shelf.merge 生命周期合并并更新主架 faceConfig，未适配已有 shelf.unmerge 的恢复校验。",
      "trigger": "把 1 列与 3–5 列两段补齐成 1–5 列，未做其他编辑就选择恢复已合并书架。",
      "impact": "现有逻辑比较合并前主架 faceConfig 与合并后当前值，会拒绝显式恢复。草稿 undo 的验收未覆盖该入口。",
      "fix": "T02 同时保留合并前原值及合并后校验值，旧 restore 使用旧逻辑。验一次补齐合并后立即恢复两架。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "C"
      ]
    },
    {
      "id": "F07",
      "severity": "medium",
      "check": "3",
      "location": "plan/plan-20261206-01-书架编号优化.md:82",
      "problem": "分节示意及截取只接收一个 columns，既有属性和新版属性均允许 A/B 两面列数不同。",
      "trigger": "对已保存 A 面 4 列、B 面 5 列的书架执行物理删节或补节。",
      "impact": "按单一 N 截取不能同时对齐两面的分节边界，重写两面列数可能丢失原编号。",
      "fix": "T01/T05 实现此类架的节操作前约定处理方式。最小做法是显示两面列数并提示先显式统一，再开放分节。该限制需用户确认。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "B"
      ]
    },
    {
      "id": "F08",
      "severity": "medium",
      "check": "8",
      "location": "plan/plan-20261206-01-书架编号优化.md:165",
      "problem": "构建失败分支仅提到“自动还原版本号”，未将已停机应用恢复到可用状态。",
      "trigger": "受管应用已退出，Forge 在覆盖输出目录后打包失败。",
      "impact": "两个版本文件已恢复，但有效 app 可能缺失，StackPilot 仍然停机。",
      "fix": "T07 将打包失败也接入旧包核验、必要时恢复备份、刷新清单、启动并核对旧版本与托管状态的既有步骤。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "K",
        "G"
      ]
    }
  ]
}
```
