# ewan-plan-review — 20261204-desktop-function-plan-review

状态：complete；结论：fail；模式：review；独立性：independent

策略：formal-review；对象摘要：`1d187dcffc54d6d6b681cd59f89d0709a2c303ba91e0dcbcb090b4dc2602c2d4`

独立审核不通过。步骤 1 可以先准备基线。区域命令实施前补足预览和恢复归属，替换受管应用前补足回退。业务决定由依赖该决定的步骤各自确认。结构检查退出码为 0，提示 W002、W005、W007。现有步骤表可跟踪阶段，补 G1–G4 与步骤和验收记录的对应关系即可。第 78 行的性能验证边界见 F06。此次为静态计划审核，应用运行及测试属于实施验收。项目无 Git 提交可绑定，使用当前工作区文件原始字节摘要。

## 问题
- F01 [high] plan/plan-20261204-桌面功能核查.md:54：第 22–24 行要求预览区域沿用、新建、删除和成员变化，第 54 行只规定复用 confirmCommand。现有确认框只显示受影响对象计数和点名变化，单独返回的 removedRegionIds 未展示。第 96 行的强制预览承诺也宽于第 45 行仅将 regroup 加入 requiredPreviewCommands 的改动。 触发：整图重新划区删除一个无有效书架的旧区，或由所选书架建区取空来源区时。前者尤其可能没有任何点名差异。；影响：用户确认前无法看到要移除的区域，G1/G2 可在应用与撤销测试通过时仍漏掉关键预览内容。；修法：步骤 3–4 前明确本轮命令与入口的预览约束。使用响应已有的 changed.regions、removedRegionIds 与原快照按区域 ID 展示保留、新建和删除，沿用 numberingChanges。用一个空区删除分支验证确认框内容及取消无写入。；证据：plan, ui, history, commands, worker（Source Supported）
- F02 [high] plan/plan-20261204-桌面功能核查.md:46：第 22–23、45–46 行增加自动删除来源区域，方案未衔接已删除书架和已合并次架的恢复归属。现有恢复路径默认提交旧 restore.regionId，经 move 要求该区域仍存在。 触发：被自动删除的区域曾有一架被删除或合并，用户日后按恢复编辑器默认的保留归属操作。；影响：恢复或拆分默认路径会收到无效区域错误。显式选其他区或未归区依然可用，但自动删区新增了触发机会，现有新命令撤销测试覆盖不到。；修法：步骤 3 前明确已不存在的旧归属如何处理。优先复用已有恢复编辑器，检测旧归属失效时默认提示并选择未归区或要求显式选择，保留有效旧归属的默认行为。用取空后恢复的代表场景验证。；证据：plan, commands, restore（Source Supported）
- F03 [high] plan/plan-20261204-桌面功能核查.md:83：第 82–85 行安排同路径构建、刷新和启动，没有保留当前可用的应用包并恢复托管的步骤。Forge 开启 overwrite，Packager 先删除原目录。构建脚本失败仅恢复两份版本文件。 触发：旧应用正常退出后，新构建在删除旧包后失败，或新包刷新、启动、版本核对失败。；影响：StackPilot 固定路径可能缺包或引用故障包，旧版本无法按原路径恢复服务。影响发布步骤。；修法：步骤 8 前确认当前版本和托管路径，独立保留已验证的现用应用包及对应版本文件。构建、刷新或启动失败时恢复路径、刷新并启动，核对托管状态和界面版本。新版验证完成前保留回退副本。；证据：plan, manifest, build, forge, packager, readme（Source Supported）
- F04 [medium] plan/plan-20261204-桌面功能核查.md:46：方案要求「被部分取走的区域边界随成员收缩」。现行 normalizeRegions 仅重建自动边界，手绘区域的旧边界会保留。 触发：多选取走手绘区域里的部分成员，自动新边界仍落在原手绘边界内。；影响：现有重叠校验拒绝该操作。直接让手绘边界收缩会扩大覆盖用户自绘边界的业务行为。；修法：步骤 3 实施时明确自动源区可收缩，手绘源区沿用边界并在重叠时提示拒绝。若需要自动重绘这类手绘区，在该分支开发前由用户确认。；证据：plan, commands, agents（Source Supported）
- F05 [medium] plan/plan-20261204-桌面功能核查.md:77：新导入、改 S005、反转方向后，方案直接要求发布并核对 SQLite。新导入使用默认校准，未核对坐标是发布错误。历史 264 行字节测试使用既定正式配置，方案未写清它与主动改名验收的样本状态。 触发：按第 77 行操作新导入诸暨样本，然后直接发布，或对主动编辑后的 CSV 仍要求原字节相同。；影响：发布验收会被现有坐标检查挡住，或产生对历史回归和业务预期变化的错误结论。仅影响步骤 7 执行。；修法：步骤 7 前补现行坐标审核和预检警告确认。保留已有历史样本的 264 行逐字节对比。对新导入副本按修改前后四角归属、点名和导出一致性验收，随后按计划核对数据库。；证据：plan, prompt, test, worker, publish（Source Supported）
- F06 [medium] plan/plan-20261204-桌面功能核查.md:78：「按需运行」的现成脚本量度一次含事件触发、等待动画帧和状态确认的画布输入响应，不能以它直接报告逐帧绘制耗时。 触发：步骤 7 或风险对策第 98 行按脚本结果比较标签缓存改动前后帧耗时。；影响：会用不同指标给出性能结论，且在基线没有保留时无法对比。；修法：在步骤 1 确定采用同环境同样本的现有 canvasInputDuringRecognitionMs 作为交互响应对照，或在需要验证缓存时用既有测试核对连续绘制只重复查表。明确启用条件与记录指标。；证据：plan, bench（Source Supported）
- F07 [medium] plan/plan-20261204-桌面功能核查.md:39：第 22、39 行只规定按成员重合最多继承，未约定同一旧区对应多个新组、重合并列或匹配后区域顺序如何处理。共享排号的接续读取前一区尾号，默认区前缀也随顺序计算。 触发：旧区拆成两个都有重合的新组，或多个跨区接续的旧区在调整前后相对顺序改变。；影响：不同实现可能继承错区域或在相同几何基础上得到不同架号。步骤 2 的匹配输出会影响步骤 3 和节点预览。；修法：决定 1 确认并实施时写清一对一匹配、稳定的平局规则、沿用区和新建区的顺序以及前缀冲突如何提示。沿用已列拆分、合并单测加断言即可。；证据：plan, regions, commands（Inferred）

## 覆盖与未检查项
- 1：checked — 步骤 1 建立基线，步骤 2–6 衔接共享逻辑、持久化和界面。区域匹配需要稳定规则，业务决定在相关步骤前确认。
- 2：checked — 已核对计划指向的现有脚本、测试、源码和新详情模块父目录。版本基线为 1.0.1，实际交付版本由构建结果核对。
- 3：checked — 四项优先工作流及历史基线均有承接。边界同步、矩形、区域继承和偏好已待确认。部分取走手绘区成员见 F04。
- 4：checked — 命令和项目约束均有真实入口，补足发布校准和性能指标见 F05–F06。
- 5：checked — 计划明确范围及数据库结构、导出格式、IPC 等约束。范围变更适用项目既有规则。
- 6：checked — G1 对应步骤 2–4、7，G2 对应步骤 3–4、7，G3 对应步骤 2、5、7，G4 对应步骤 6–7。预览和样本验收见 F01、F05。
- 7：checked — 核查预览响应至确认框、持久化与恢复、渲染与共享命名、端到端入口。问题见 F01–F02。
- 8：checked — 计划包含草稿撤销重做和原样本保护。受管包覆盖的恢复见 F03。
- 9：checked — 五项业务待确认已有记录，项目规则规定范围及验收变更须先确认。更新相关计划后重审受影响步骤。

## 执行证据
- structure：python3 /Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py plan/plan-20261204-桌面功能核查.md --repo /Users/solution/v.Vision-Based-Algorithm/map-marker-tool --json；cwd=/Users/solution/v.Vision-Based-Algorithm/map-marker-tool；2026-12-04T10:25:13+08:00 → 2026-12-04T10:25:13+08:00；passed；exit=0
- plan：plan/plan-20261204-桌面功能核查.md；sha256=bbb653fc61401a69a78c7720b70176accbee9621a1d7af5ced2bdb69a66d4c93；G1–G4、实施步骤、业务决定与风险对策。
- prompt：prompt/prompt-20261204-桌面功能核查.md；sha256=46ba685a42f04a0b75fd18afd9e8cff95a774aa95882f1a2baa4a0a3c69087e4；第 8–22、38 行提供需求优先级及历史基线。
- agents：AGENTS.md；sha256=36358e70372ec02911e85475a6457de792762cda4d10a2b8fd5e3f24cbda85b4；第 7–11、27–33 行规定范围确认、StackPilot 交付和版本。
- rules：code_rule.md；sha256=cd868046be408c274fb5326ce9d4d8abc0aa049873f7e2ddcdae03443f0f4e68；第 5–8、12–15、20 行规定兼容、进程分工和样本验收。
- ui：src/renderer/workbench/core/app.js；sha256=0ea06a7b28bc69a764e029e8b514550dfebd84b7cc84b3ebde90f1906e2043f7；第 490–517 行展示修改对象总数与点名变化，第 530–537 行由确认框提交预览。
- history：src/worker/project/draft-history.js；sha256=75c7fe7ed761ce44dcd2985d97103a68c8d7f238c69c89b181ea34481db6d089；第 48–54 行分别返回新状态区域与被删区域 ID。
- commands：src/worker/project/draft-commands.js；sha256=a44d37cb576b01449c7002c7140e03a235cdf10cd7b4fb80b963fd22e58d123d；第 18–25 行预览门禁，第 126–159 行只重建自动边界，第 193–198 行检查归属，第 326–383 行保存和读取恢复归属。
- worker：src/worker/project/index.js；sha256=b79cfed0316abbbbfd5904385c44c829ac5928b4761b16ab8302a717dd2febfc；第 76、375–377 行默认校准，第 385–416 行预览生成与应用。
- restore：src/renderer/workbench/views/editors/properties.js；sha256=4c7e9bbb5e902d11587aab591f212f2c040711b607fcd8a49e1bb74562c56e7b；第 112–123 行恢复编辑器默认保留原归属，支持显式选区或未归区。
- manifest：.stackpilot/system.yaml；sha256=983f0066c5196900809967d22c436482bcae6143d3590b6635b08107c9989c40；第 8–10 行指向当前托管包路径。
- build：scripts/build.mjs；sha256=a6b1d84551b94ce17709ed5c4a6a61b8868f5b95295ce5567b76ea8289855f5a；第 26–38 行失败恢复两份版本文件。
- forge：node_modules/@electron-forge/core/dist/api/package.js；sha256=e5ae558c37ecf18d588013c359f2c22a1c2a15fb866cc2ec00c8e5b070e62961；第 177 行启用覆盖打包。
- packager：node_modules/@electron/packager/dist/packager.js；sha256=a78c083a46a12db12884a13b19a2ee0916e90759339aa03c476a4467d8d54f89；第 87–90、126–130 行先删除目标目录，再构建。
- readme：README.md；sha256=7aa0e6be1bdc8b6bdc828675d1bb812f825f38bf9f62dfb509dc803e6c0d7f43；第 38–53 行受管路径、正常退出、清单刷新和构建参数。
- test：tests/integration/project-draft-service.test.mjs；sha256=da2a9ed7e92050a38770237cabbbf5a9fe53696ba7e0d79aea9f394a84ad35f6；第 255–279 行用固定日期、偏移、共享检测和命名重现正式 CSV。
- e2e：tests/e2e/workbench.test.mjs；sha256=d715ca0bbddcf8ef8f8fd5f6a85c5649127dcf9879a84060e831d9ad51cb7988；第 17–22、43–51 行启动 Electron 的实施验收场景。
- publish：src/worker/project/publish-service.js；sha256=c6452dc6d4dd00b8115b87f743de7d443f2985a96fbd2d7bac836bddf46922f4；第 41–68 行区分校准错误和预检警告，第 240–256 行发布约束。
- bench：scripts/benchmark-scale.mjs；sha256=35dbefd83cbaffe60dee8530f42803e8fcb4892c609d1c8d60bca9f5fd4776dd；第 164–173、264–285 行为操作用时及一次带动画帧等待的画布输入响应。
- labels：src/shared/annotations/snapshot.js；sha256=40a0345e2c60ed0d201fb895c4e752eace68e87e7142648b04caf8608875eee4；第 5–32 行转换有效配置，第 36–65 行生成共享节点结果。
- regions：src/shared/annotations/regions.js；sha256=dc921ec642de6d982259998ff3daea30caa8fcebcef567d0a34f73fec67542d0；第 109–115 行排序自然分组，第 191–223 行按区域顺序计算架号与接续。
- preferences：src/main/preferences.js；sha256=d7b48ce4283019831b3a769069c923c257980ce84712e1c79d4fba690e5286e1；第 31–35、87–98 行验证和按项目路径读写布局。
- STRUCT：plan/reviews/20261204-桌面功能核查/structure.json；sha256=502436d13b2439c953a1ab945dd16b809388c745a0f514333fac5f970f452ca4；结构检查退出码 0。文档形态，无错误。W002 缺复选框，W005 验收编号缺机械引用，W007 第 78 行「按需」。

## 结构化结果

```json review-summary
{
  "schema_version": "1.0",
  "toolkit_version": "0.1.0",
  "run_id": "20261204-desktop-function-plan-review",
  "skill": "ewan-plan-review",
  "mode": "review",
  "status": "complete",
  "verdict": "fail",
  "review_mode": "independent",
  "delegation": {
    "role": "ewan-plan-reviewer",
    "skill": "ewan-plan-review",
    "run_id": "/root/independent_review",
    "dispatcher_id": "/root",
    "record_path": "plan/reviews/20261204-桌面功能核查/delegation.json",
    "record_sha256": "b99cc76c26dcb8353356998503a429b798382a1909491d1ea75eacadb256e92f"
  },
  "policy_id": "formal-review",
  "plan": "plan/plan-20261204-桌面功能核查.md",
  "subject": {
    "git": null,
    "files": [
      {
        "path": ".stackpilot/system.yaml",
        "state": "present",
        "sha256": "983f0066c5196900809967d22c436482bcae6143d3590b6635b08107c9989c40"
      },
      {
        "path": "AGENTS.md",
        "state": "present",
        "sha256": "36358e70372ec02911e85475a6457de792762cda4d10a2b8fd5e3f24cbda85b4"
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
        "path": "node_modules/@electron-forge/core/dist/api/package.js",
        "state": "present",
        "sha256": "e5ae558c37ecf18d588013c359f2c22a1c2a15fb866cc2ec00c8e5b070e62961"
      },
      {
        "path": "node_modules/@electron/packager/dist/packager.js",
        "state": "present",
        "sha256": "a78c083a46a12db12884a13b19a2ee0916e90759339aa03c476a4467d8d54f89"
      },
      {
        "path": "plan/plan-20261204-桌面功能核查.md",
        "state": "present",
        "sha256": "bbb653fc61401a69a78c7720b70176accbee9621a1d7af5ced2bdb69a66d4c93"
      },
      {
        "path": "prompt/prompt-20261204-桌面功能核查.md",
        "state": "present",
        "sha256": "46ba685a42f04a0b75fd18afd9e8cff95a774aa95882f1a2baa4a0a3c69087e4"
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
        "path": "src/main/preferences.js",
        "state": "present",
        "sha256": "d7b48ce4283019831b3a769069c923c257980ce84712e1c79d4fba690e5286e1"
      },
      {
        "path": "src/renderer/workbench/core/app.js",
        "state": "present",
        "sha256": "0ea06a7b28bc69a764e029e8b514550dfebd84b7cc84b3ebde90f1906e2043f7"
      },
      {
        "path": "src/renderer/workbench/views/editors/properties.js",
        "state": "present",
        "sha256": "4c7e9bbb5e902d11587aab591f212f2c040711b607fcd8a49e1bb74562c56e7b"
      },
      {
        "path": "src/shared/annotations/regions.js",
        "state": "present",
        "sha256": "dc921ec642de6d982259998ff3daea30caa8fcebcef567d0a34f73fec67542d0"
      },
      {
        "path": "src/shared/annotations/snapshot.js",
        "state": "present",
        "sha256": "40a0345e2c60ed0d201fb895c4e752eace68e87e7142648b04caf8608875eee4"
      },
      {
        "path": "src/worker/project/draft-commands.js",
        "state": "present",
        "sha256": "a44d37cb576b01449c7002c7140e03a235cdf10cd7b4fb80b963fd22e58d123d"
      },
      {
        "path": "src/worker/project/draft-history.js",
        "state": "present",
        "sha256": "75c7fe7ed761ce44dcd2985d97103a68c8d7f238c69c89b181ea34481db6d089"
      },
      {
        "path": "src/worker/project/index.js",
        "state": "present",
        "sha256": "b79cfed0316abbbbfd5904385c44c829ac5928b4761b16ab8302a717dd2febfc"
      },
      {
        "path": "src/worker/project/publish-service.js",
        "state": "present",
        "sha256": "c6452dc6d4dd00b8115b87f743de7d443f2985a96fbd2d7bac836bddf46922f4"
      },
      {
        "path": "tests/e2e/workbench.test.mjs",
        "state": "present",
        "sha256": "d715ca0bbddcf8ef8f8fd5f6a85c5649127dcf9879a84060e831d9ad51cb7988"
      },
      {
        "path": "tests/integration/project-draft-service.test.mjs",
        "state": "present",
        "sha256": "da2a9ed7e92050a38770237cabbbf5a9fe53696ba7e0d79aea9f394a84ad35f6"
      }
    ]
  },
  "environment": {
    "host": "Codex Desktop on Darwin arm64",
    "model": "unavailable",
    "runtime": "Python 3.11.18"
  },
  "summary": "独立审核不通过。步骤 1 可以先准备基线。区域命令实施前补足预览和恢复归属，替换受管应用前补足回退。业务决定由依赖该决定的步骤各自确认。结构检查退出码为 0，提示 W002、W005、W007。现有步骤表可跟踪阶段，补 G1–G4 与步骤和验收记录的对应关系即可。第 78 行的性能验证边界见 F06。此次为静态计划审核，应用运行及测试属于实施验收。项目无 Git 提交可绑定，使用当前工作区文件原始字节摘要。",
  "evidence": [
    {
      "id": "plan",
      "path": "plan/plan-20261204-桌面功能核查.md",
      "sha256": "bbb653fc61401a69a78c7720b70176accbee9621a1d7af5ced2bdb69a66d4c93",
      "summary": "G1–G4、实施步骤、业务决定与风险对策。"
    },
    {
      "id": "prompt",
      "path": "prompt/prompt-20261204-桌面功能核查.md",
      "sha256": "46ba685a42f04a0b75fd18afd9e8cff95a774aa95882f1a2baa4a0a3c69087e4",
      "summary": "第 8–22、38 行提供需求优先级及历史基线。"
    },
    {
      "id": "agents",
      "path": "AGENTS.md",
      "sha256": "36358e70372ec02911e85475a6457de792762cda4d10a2b8fd5e3f24cbda85b4",
      "summary": "第 7–11、27–33 行规定范围确认、StackPilot 交付和版本。"
    },
    {
      "id": "rules",
      "path": "code_rule.md",
      "sha256": "cd868046be408c274fb5326ce9d4d8abc0aa049873f7e2ddcdae03443f0f4e68",
      "summary": "第 5–8、12–15、20 行规定兼容、进程分工和样本验收。"
    },
    {
      "id": "ui",
      "path": "src/renderer/workbench/core/app.js",
      "sha256": "0ea06a7b28bc69a764e029e8b514550dfebd84b7cc84b3ebde90f1906e2043f7",
      "summary": "第 490–517 行展示修改对象总数与点名变化，第 530–537 行由确认框提交预览。"
    },
    {
      "id": "history",
      "path": "src/worker/project/draft-history.js",
      "sha256": "75c7fe7ed761ce44dcd2985d97103a68c8d7f238c69c89b181ea34481db6d089",
      "summary": "第 48–54 行分别返回新状态区域与被删区域 ID。"
    },
    {
      "id": "commands",
      "path": "src/worker/project/draft-commands.js",
      "sha256": "a44d37cb576b01449c7002c7140e03a235cdf10cd7b4fb80b963fd22e58d123d",
      "summary": "第 18–25 行预览门禁，第 126–159 行只重建自动边界，第 193–198 行检查归属，第 326–383 行保存和读取恢复归属。"
    },
    {
      "id": "worker",
      "path": "src/worker/project/index.js",
      "sha256": "b79cfed0316abbbbfd5904385c44c829ac5928b4761b16ab8302a717dd2febfc",
      "summary": "第 76、375–377 行默认校准，第 385–416 行预览生成与应用。"
    },
    {
      "id": "restore",
      "path": "src/renderer/workbench/views/editors/properties.js",
      "sha256": "4c7e9bbb5e902d11587aab591f212f2c040711b607fcd8a49e1bb74562c56e7b",
      "summary": "第 112–123 行恢复编辑器默认保留原归属，支持显式选区或未归区。"
    },
    {
      "id": "manifest",
      "path": ".stackpilot/system.yaml",
      "sha256": "983f0066c5196900809967d22c436482bcae6143d3590b6635b08107c9989c40",
      "summary": "第 8–10 行指向当前托管包路径。"
    },
    {
      "id": "build",
      "path": "scripts/build.mjs",
      "sha256": "a6b1d84551b94ce17709ed5c4a6a61b8868f5b95295ce5567b76ea8289855f5a",
      "summary": "第 26–38 行失败恢复两份版本文件。"
    },
    {
      "id": "forge",
      "path": "node_modules/@electron-forge/core/dist/api/package.js",
      "sha256": "e5ae558c37ecf18d588013c359f2c22a1c2a15fb866cc2ec00c8e5b070e62961",
      "summary": "第 177 行启用覆盖打包。"
    },
    {
      "id": "packager",
      "path": "node_modules/@electron/packager/dist/packager.js",
      "sha256": "a78c083a46a12db12884a13b19a2ee0916e90759339aa03c476a4467d8d54f89",
      "summary": "第 87–90、126–130 行先删除目标目录，再构建。"
    },
    {
      "id": "readme",
      "path": "README.md",
      "sha256": "7aa0e6be1bdc8b6bdc828675d1bb812f825f38bf9f62dfb509dc803e6c0d7f43",
      "summary": "第 38–53 行受管路径、正常退出、清单刷新和构建参数。"
    },
    {
      "id": "test",
      "path": "tests/integration/project-draft-service.test.mjs",
      "sha256": "da2a9ed7e92050a38770237cabbbf5a9fe53696ba7e0d79aea9f394a84ad35f6",
      "summary": "第 255–279 行用固定日期、偏移、共享检测和命名重现正式 CSV。"
    },
    {
      "id": "e2e",
      "path": "tests/e2e/workbench.test.mjs",
      "sha256": "d715ca0bbddcf8ef8f8fd5f6a85c5649127dcf9879a84060e831d9ad51cb7988",
      "summary": "第 17–22、43–51 行启动 Electron 的实施验收场景。"
    },
    {
      "id": "publish",
      "path": "src/worker/project/publish-service.js",
      "sha256": "c6452dc6d4dd00b8115b87f743de7d443f2985a96fbd2d7bac836bddf46922f4",
      "summary": "第 41–68 行区分校准错误和预检警告，第 240–256 行发布约束。"
    },
    {
      "id": "bench",
      "path": "scripts/benchmark-scale.mjs",
      "sha256": "35dbefd83cbaffe60dee8530f42803e8fcb4892c609d1c8d60bca9f5fd4776dd",
      "summary": "第 164–173、264–285 行为操作用时及一次带动画帧等待的画布输入响应。"
    },
    {
      "id": "labels",
      "path": "src/shared/annotations/snapshot.js",
      "sha256": "40a0345e2c60ed0d201fb895c4e752eace68e87e7142648b04caf8608875eee4",
      "summary": "第 5–32 行转换有效配置，第 36–65 行生成共享节点结果。"
    },
    {
      "id": "regions",
      "path": "src/shared/annotations/regions.js",
      "sha256": "dc921ec642de6d982259998ff3daea30caa8fcebcef567d0a34f73fec67542d0",
      "summary": "第 109–115 行排序自然分组，第 191–223 行按区域顺序计算架号与接续。"
    },
    {
      "id": "preferences",
      "path": "src/main/preferences.js",
      "sha256": "d7b48ce4283019831b3a769069c923c257980ce84712e1c79d4fba690e5286e1",
      "summary": "第 31–35、87–98 行验证和按项目路径读写布局。"
    },
    {
      "id": "STRUCT",
      "path": "plan/reviews/20261204-桌面功能核查/structure.json",
      "sha256": "502436d13b2439c953a1ab945dd16b809388c745a0f514333fac5f970f452ca4",
      "summary": "结构检查退出码 0。文档形态，无错误。W002 缺复选框，W005 验收编号缺机械引用，W007 第 78 行「按需」。"
    }
  ],
  "findings": [
    {
      "id": "F01",
      "severity": "high",
      "check": "7",
      "location": "plan/plan-20261204-桌面功能核查.md:54",
      "problem": "第 22–24 行要求预览区域沿用、新建、删除和成员变化，第 54 行只规定复用 confirmCommand。现有确认框只显示受影响对象计数和点名变化，单独返回的 removedRegionIds 未展示。第 96 行的强制预览承诺也宽于第 45 行仅将 regroup 加入 requiredPreviewCommands 的改动。",
      "trigger": "整图重新划区删除一个无有效书架的旧区，或由所选书架建区取空来源区时。前者尤其可能没有任何点名差异。",
      "impact": "用户确认前无法看到要移除的区域，G1/G2 可在应用与撤销测试通过时仍漏掉关键预览内容。",
      "fix": "步骤 3–4 前明确本轮命令与入口的预览约束。使用响应已有的 changed.regions、removedRegionIds 与原快照按区域 ID 展示保留、新建和删除，沿用 numberingChanges。用一个空区删除分支验证确认框内容及取消无写入。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "ui",
        "history",
        "commands",
        "worker"
      ]
    },
    {
      "id": "F02",
      "severity": "high",
      "check": "7",
      "location": "plan/plan-20261204-桌面功能核查.md:46",
      "problem": "第 22–23、45–46 行增加自动删除来源区域，方案未衔接已删除书架和已合并次架的恢复归属。现有恢复路径默认提交旧 restore.regionId，经 move 要求该区域仍存在。",
      "trigger": "被自动删除的区域曾有一架被删除或合并，用户日后按恢复编辑器默认的保留归属操作。",
      "impact": "恢复或拆分默认路径会收到无效区域错误。显式选其他区或未归区依然可用，但自动删区新增了触发机会，现有新命令撤销测试覆盖不到。",
      "fix": "步骤 3 前明确已不存在的旧归属如何处理。优先复用已有恢复编辑器，检测旧归属失效时默认提示并选择未归区或要求显式选择，保留有效旧归属的默认行为。用取空后恢复的代表场景验证。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "commands",
        "restore"
      ]
    },
    {
      "id": "F03",
      "severity": "high",
      "check": "8",
      "location": "plan/plan-20261204-桌面功能核查.md:83",
      "problem": "第 82–85 行安排同路径构建、刷新和启动，没有保留当前可用的应用包并恢复托管的步骤。Forge 开启 overwrite，Packager 先删除原目录。构建脚本失败仅恢复两份版本文件。",
      "trigger": "旧应用正常退出后，新构建在删除旧包后失败，或新包刷新、启动、版本核对失败。",
      "impact": "StackPilot 固定路径可能缺包或引用故障包，旧版本无法按原路径恢复服务。影响发布步骤。",
      "fix": "步骤 8 前确认当前版本和托管路径，独立保留已验证的现用应用包及对应版本文件。构建、刷新或启动失败时恢复路径、刷新并启动，核对托管状态和界面版本。新版验证完成前保留回退副本。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "manifest",
        "build",
        "forge",
        "packager",
        "readme"
      ]
    },
    {
      "id": "F04",
      "severity": "medium",
      "check": "3",
      "location": "plan/plan-20261204-桌面功能核查.md:46",
      "problem": "方案要求「被部分取走的区域边界随成员收缩」。现行 normalizeRegions 仅重建自动边界，手绘区域的旧边界会保留。",
      "trigger": "多选取走手绘区域里的部分成员，自动新边界仍落在原手绘边界内。",
      "impact": "现有重叠校验拒绝该操作。直接让手绘边界收缩会扩大覆盖用户自绘边界的业务行为。",
      "fix": "步骤 3 实施时明确自动源区可收缩，手绘源区沿用边界并在重叠时提示拒绝。若需要自动重绘这类手绘区，在该分支开发前由用户确认。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "commands",
        "agents"
      ]
    },
    {
      "id": "F05",
      "severity": "medium",
      "check": "6",
      "location": "plan/plan-20261204-桌面功能核查.md:77",
      "problem": "新导入、改 S005、反转方向后，方案直接要求发布并核对 SQLite。新导入使用默认校准，未核对坐标是发布错误。历史 264 行字节测试使用既定正式配置，方案未写清它与主动改名验收的样本状态。",
      "trigger": "按第 77 行操作新导入诸暨样本，然后直接发布，或对主动编辑后的 CSV 仍要求原字节相同。",
      "impact": "发布验收会被现有坐标检查挡住，或产生对历史回归和业务预期变化的错误结论。仅影响步骤 7 执行。",
      "fix": "步骤 7 前补现行坐标审核和预检警告确认。保留已有历史样本的 264 行逐字节对比。对新导入副本按修改前后四角归属、点名和导出一致性验收，随后按计划核对数据库。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "prompt",
        "test",
        "worker",
        "publish"
      ]
    },
    {
      "id": "F06",
      "severity": "medium",
      "check": "4",
      "location": "plan/plan-20261204-桌面功能核查.md:78",
      "problem": "「按需运行」的现成脚本量度一次含事件触发、等待动画帧和状态确认的画布输入响应，不能以它直接报告逐帧绘制耗时。",
      "trigger": "步骤 7 或风险对策第 98 行按脚本结果比较标签缓存改动前后帧耗时。",
      "impact": "会用不同指标给出性能结论，且在基线没有保留时无法对比。",
      "fix": "在步骤 1 确定采用同环境同样本的现有 canvasInputDuringRecognitionMs 作为交互响应对照，或在需要验证缓存时用既有测试核对连续绘制只重复查表。明确启用条件与记录指标。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "bench"
      ]
    },
    {
      "id": "F07",
      "severity": "medium",
      "check": "1",
      "location": "plan/plan-20261204-桌面功能核查.md:39",
      "problem": "第 22、39 行只规定按成员重合最多继承，未约定同一旧区对应多个新组、重合并列或匹配后区域顺序如何处理。共享排号的接续读取前一区尾号，默认区前缀也随顺序计算。",
      "trigger": "旧区拆成两个都有重合的新组，或多个跨区接续的旧区在调整前后相对顺序改变。",
      "impact": "不同实现可能继承错区域或在相同几何基础上得到不同架号。步骤 2 的匹配输出会影响步骤 3 和节点预览。",
      "fix": "决定 1 确认并实施时写清一对一匹配、稳定的平局规则、沿用区和新建区的顺序以及前缀冲突如何提示。沿用已列拆分、合并单测加断言即可。",
      "evidence_type": "Inferred",
      "evidence_ids": [
        "plan",
        "regions",
        "commands"
      ]
    }
  ],
  "coverage": [
    {
      "id": "1",
      "status": "checked",
      "note": "步骤 1 建立基线，步骤 2–6 衔接共享逻辑、持久化和界面。区域匹配需要稳定规则，业务决定在相关步骤前确认。",
      "evidence_ids": [
        "plan",
        "regions"
      ]
    },
    {
      "id": "2",
      "status": "checked",
      "note": "已核对计划指向的现有脚本、测试、源码和新详情模块父目录。版本基线为 1.0.1，实际交付版本由构建结果核对。",
      "evidence_ids": [
        "plan",
        "readme",
        "build",
        "e2e",
        "bench"
      ]
    },
    {
      "id": "3",
      "status": "checked",
      "note": "四项优先工作流及历史基线均有承接。边界同步、矩形、区域继承和偏好已待确认。部分取走手绘区成员见 F04。",
      "evidence_ids": [
        "plan",
        "prompt",
        "agents",
        "rules",
        "commands",
        "labels",
        "preferences"
      ]
    },
    {
      "id": "4",
      "status": "checked",
      "note": "命令和项目约束均有真实入口，补足发布校准和性能指标见 F05–F06。",
      "evidence_ids": [
        "plan",
        "readme",
        "test",
        "worker",
        "publish",
        "bench"
      ]
    },
    {
      "id": "5",
      "status": "checked",
      "note": "计划明确范围及数据库结构、导出格式、IPC 等约束。范围变更适用项目既有规则。",
      "evidence_ids": [
        "plan",
        "prompt",
        "agents",
        "rules"
      ]
    },
    {
      "id": "6",
      "status": "checked",
      "note": "G1 对应步骤 2–4、7，G2 对应步骤 3–4、7，G3 对应步骤 2、5、7，G4 对应步骤 6–7。预览和样本验收见 F01、F05。",
      "evidence_ids": [
        "plan",
        "prompt",
        "ui",
        "test",
        "e2e",
        "preferences"
      ]
    },
    {
      "id": "7",
      "status": "checked",
      "note": "核查预览响应至确认框、持久化与恢复、渲染与共享命名、端到端入口。问题见 F01–F02。",
      "evidence_ids": [
        "ui",
        "history",
        "worker",
        "commands",
        "restore",
        "labels",
        "e2e"
      ]
    },
    {
      "id": "8",
      "status": "checked",
      "note": "计划包含草稿撤销重做和原样本保护。受管包覆盖的恢复见 F03。",
      "evidence_ids": [
        "plan",
        "history",
        "manifest",
        "build",
        "forge",
        "packager"
      ]
    },
    {
      "id": "9",
      "status": "checked",
      "note": "五项业务待确认已有记录，项目规则规定范围及验收变更须先确认。更新相关计划后重审受影响步骤。",
      "evidence_ids": [
        "plan",
        "agents",
        "rules"
      ]
    }
  ],
  "unchecked": [],
  "executions": [
    {
      "id": "structure",
      "acceptance_ids": [
        "1",
        "2",
        "6",
        "9"
      ],
      "outcome": "passed",
      "log_evidence_id": "STRUCT",
      "command": [
        "python3",
        "/Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py",
        "plan/plan-20261204-桌面功能核查.md",
        "--repo",
        "/Users/solution/v.Vision-Based-Algorithm/map-marker-tool",
        "--json"
      ],
      "cwd": "/Users/solution/v.Vision-Based-Algorithm/map-marker-tool",
      "started_at": "2026-12-04T10:25:13+08:00",
      "finished_at": "2026-12-04T10:25:13+08:00",
      "returncode": 0,
      "source_unchanged": true
    }
  ],
  "issues_found": 7,
  "severity": {
    "critical": 0,
    "high": 3,
    "medium": 4,
    "low": 0
  },
  "issues": [
    {
      "id": "F01",
      "severity": "high",
      "check": "7",
      "location": "plan/plan-20261204-桌面功能核查.md:54",
      "problem": "第 22–24 行要求预览区域沿用、新建、删除和成员变化，第 54 行只规定复用 confirmCommand。现有确认框只显示受影响对象计数和点名变化，单独返回的 removedRegionIds 未展示。第 96 行的强制预览承诺也宽于第 45 行仅将 regroup 加入 requiredPreviewCommands 的改动。",
      "trigger": "整图重新划区删除一个无有效书架的旧区，或由所选书架建区取空来源区时。前者尤其可能没有任何点名差异。",
      "impact": "用户确认前无法看到要移除的区域，G1/G2 可在应用与撤销测试通过时仍漏掉关键预览内容。",
      "fix": "步骤 3–4 前明确本轮命令与入口的预览约束。使用响应已有的 changed.regions、removedRegionIds 与原快照按区域 ID 展示保留、新建和删除，沿用 numberingChanges。用一个空区删除分支验证确认框内容及取消无写入。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "ui",
        "history",
        "commands",
        "worker"
      ]
    },
    {
      "id": "F02",
      "severity": "high",
      "check": "7",
      "location": "plan/plan-20261204-桌面功能核查.md:46",
      "problem": "第 22–23、45–46 行增加自动删除来源区域，方案未衔接已删除书架和已合并次架的恢复归属。现有恢复路径默认提交旧 restore.regionId，经 move 要求该区域仍存在。",
      "trigger": "被自动删除的区域曾有一架被删除或合并，用户日后按恢复编辑器默认的保留归属操作。",
      "impact": "恢复或拆分默认路径会收到无效区域错误。显式选其他区或未归区依然可用，但自动删区新增了触发机会，现有新命令撤销测试覆盖不到。",
      "fix": "步骤 3 前明确已不存在的旧归属如何处理。优先复用已有恢复编辑器，检测旧归属失效时默认提示并选择未归区或要求显式选择，保留有效旧归属的默认行为。用取空后恢复的代表场景验证。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "commands",
        "restore"
      ]
    },
    {
      "id": "F03",
      "severity": "high",
      "check": "8",
      "location": "plan/plan-20261204-桌面功能核查.md:83",
      "problem": "第 82–85 行安排同路径构建、刷新和启动，没有保留当前可用的应用包并恢复托管的步骤。Forge 开启 overwrite，Packager 先删除原目录。构建脚本失败仅恢复两份版本文件。",
      "trigger": "旧应用正常退出后，新构建在删除旧包后失败，或新包刷新、启动、版本核对失败。",
      "impact": "StackPilot 固定路径可能缺包或引用故障包，旧版本无法按原路径恢复服务。影响发布步骤。",
      "fix": "步骤 8 前确认当前版本和托管路径，独立保留已验证的现用应用包及对应版本文件。构建、刷新或启动失败时恢复路径、刷新并启动，核对托管状态和界面版本。新版验证完成前保留回退副本。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "manifest",
        "build",
        "forge",
        "packager",
        "readme"
      ]
    },
    {
      "id": "F04",
      "severity": "medium",
      "check": "3",
      "location": "plan/plan-20261204-桌面功能核查.md:46",
      "problem": "方案要求「被部分取走的区域边界随成员收缩」。现行 normalizeRegions 仅重建自动边界，手绘区域的旧边界会保留。",
      "trigger": "多选取走手绘区域里的部分成员，自动新边界仍落在原手绘边界内。",
      "impact": "现有重叠校验拒绝该操作。直接让手绘边界收缩会扩大覆盖用户自绘边界的业务行为。",
      "fix": "步骤 3 实施时明确自动源区可收缩，手绘源区沿用边界并在重叠时提示拒绝。若需要自动重绘这类手绘区，在该分支开发前由用户确认。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "commands",
        "agents"
      ]
    },
    {
      "id": "F05",
      "severity": "medium",
      "check": "6",
      "location": "plan/plan-20261204-桌面功能核查.md:77",
      "problem": "新导入、改 S005、反转方向后，方案直接要求发布并核对 SQLite。新导入使用默认校准，未核对坐标是发布错误。历史 264 行字节测试使用既定正式配置，方案未写清它与主动改名验收的样本状态。",
      "trigger": "按第 77 行操作新导入诸暨样本，然后直接发布，或对主动编辑后的 CSV 仍要求原字节相同。",
      "impact": "发布验收会被现有坐标检查挡住，或产生对历史回归和业务预期变化的错误结论。仅影响步骤 7 执行。",
      "fix": "步骤 7 前补现行坐标审核和预检警告确认。保留已有历史样本的 264 行逐字节对比。对新导入副本按修改前后四角归属、点名和导出一致性验收，随后按计划核对数据库。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "prompt",
        "test",
        "worker",
        "publish"
      ]
    },
    {
      "id": "F06",
      "severity": "medium",
      "check": "4",
      "location": "plan/plan-20261204-桌面功能核查.md:78",
      "problem": "「按需运行」的现成脚本量度一次含事件触发、等待动画帧和状态确认的画布输入响应，不能以它直接报告逐帧绘制耗时。",
      "trigger": "步骤 7 或风险对策第 98 行按脚本结果比较标签缓存改动前后帧耗时。",
      "impact": "会用不同指标给出性能结论，且在基线没有保留时无法对比。",
      "fix": "在步骤 1 确定采用同环境同样本的现有 canvasInputDuringRecognitionMs 作为交互响应对照，或在需要验证缓存时用既有测试核对连续绘制只重复查表。明确启用条件与记录指标。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "bench"
      ]
    },
    {
      "id": "F07",
      "severity": "medium",
      "check": "1",
      "location": "plan/plan-20261204-桌面功能核查.md:39",
      "problem": "第 22、39 行只规定按成员重合最多继承，未约定同一旧区对应多个新组、重合并列或匹配后区域顺序如何处理。共享排号的接续读取前一区尾号，默认区前缀也随顺序计算。",
      "trigger": "旧区拆成两个都有重合的新组，或多个跨区接续的旧区在调整前后相对顺序改变。",
      "impact": "不同实现可能继承错区域或在相同几何基础上得到不同架号。步骤 2 的匹配输出会影响步骤 3 和节点预览。",
      "fix": "决定 1 确认并实施时写清一对一匹配、稳定的平局规则、沿用区和新建区的顺序以及前缀冲突如何提示。沿用已列拆分、合并单测加断言即可。",
      "evidence_type": "Inferred",
      "evidence_ids": [
        "plan",
        "regions",
        "commands"
      ]
    }
  ]
}
```
