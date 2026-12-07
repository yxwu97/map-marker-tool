# ewan-plan-review — mmt-20261207-03-review

状态：complete；结论：fail；模式：review；独立性：independent

策略：formal-review；对象摘要：`ed345a8e89a3e1640a4233d742d3ea38512189b3b8aef4dad46870581c7e1bcb`

结构检查零错误、零警告。两项高风险分别须在 T01 的编号契约和 T02 的另存为会话切换前修订。四项中风险可在对应实施或发布步骤修正。工作台布局、官网入口、比例尺寸和手册中已确定的内容可独立推进。

## 问题
- F1 [high] plan/plan-20261206-03-业务编号优化.md:84：计划按“9 位纯数字”启用双面占号。同一串数字在 1.0.9 中可能只是用户输入的自由文本。 触发：旧草稿有两架分别使用 010101001 和 010101002，或一架使用 010101999。现行 validateSnapshot 的内存样例同时接受这三个值。；影响：第一架的隐含 B 面将占用第二架的编号，尾号 999 的双面架会越界。无关属性编辑、撤销恢复旧值以及发布预检均可能失败。；修法：在 T01 编号契约落地前确定采用新体系的显式标记。只在区域或单架确认赋码时启用，旧文本保持原值与已有的精确唯一性。用相邻九位旧码验证普通编辑、换码、撤销及发布预检。；证据：plan, contract, draft, history, publish, legacy（Contradictory）
- F2 [high] plan/plan-20261206-03-业务编号优化.md:93：计划要求“关闭当前旧会话绑定”之后再打开副本，第 165 行却要求失败时原会话仍可用。 触发：副本已通过 SQLite 校验，但 Worker 可写打开或随后获取文件身份失败。；影响：原绑定、Worker 和文件登记均已释放，界面持有的原 sessionId 不能再保存。；修法：T02 实现另存为前明确交接顺序。在同一互斥区先用临时 host 可写打开副本并取得落盘后的文件身份，再切换窗口绑定、更新登记、释放旧 host。为 AT04 注入打开失败并验证原窗口仍能保存。原件比较基线取用户处理完未确认编辑后的状态。；证据：plan, desktop, host, app（Contradictory）
- F3 [medium] plan/plan-20261206-03-业务编号优化.md:92：按“以 sourcePath 为前缀”匹配视图键会漏掉记录。第 123 行给 useProject 传入的 preferredMapId 也未被现行实现读取。 触发：在多楼层项目的第二层调整缩放或镜像后另存。；影响：切换副本时会回到默认楼层，或丢失已调好的视角。；修法：T02 按视图键 JSON 数组的路径分量匹配并复用 viewKey 写回。T06 等待当前视图持久化，按传入 mapId 选层。用调整过视角的第二层核验一次。；证据：plan, prefs, app（Source Supported）
- F4 [medium] plan/plan-20261206-03-业务编号优化.md:83：“列号 1..999”写在派生规则中，赋码和后续改列时缺少越界处置。 触发：有效面的起始列为 999，列数为 2，现有系统允许末列 1000。；影响：该面最后一列无法生成或检索对应的 12 位编号。；修法：T01/T02 对新体系按有效面的起始列加列数减一核验，赋码与后续更改列数复用此规则。越界时指出书架和面并保留原草稿，旧文本继续沿用原规则。；证据：plan, contract, regions（Source Supported）
- F5 [medium] plan/plan-20261206-03-业务编号优化.md:95：面型修改覆盖了单架和批量编辑，但现有复制与中间拆节路径都会另建书架，只传递现有面列配置。 触发：复制单面书架，或移除其中间一节产生第二个架体，随后执行区域重新赋码。；影响：新架默认变为双面，多占一个面号，后续业务编号顺延。；修法：T02 在复制件和拆出的同源架上继承 faceMode；新架业务码沿用现有清空规则。用仅 B 面书架派生后再排号，检查新架只占一号。；证据：plan, draft（Source Supported）
- F6 [medium] plan/plan-20261206-03-业务编号优化.md:164：第 25 行规定全量测试通过后备份 1.0.9，第 164 行却要求任一验收失败都立即停机并从该备份恢复。 触发：AT01–AT06 的发布前测试失败时，受管应用仍是有效的 1.0.9，本轮备份尚未生成。；影响：按计划回退会误停可用应用，并尝试使用尚未建立的恢复点。；修法：T07 按发布进度处理。停机前失败就停止发布，已停机但未替换应用包时重启原包，替换后失败才用已校验的备份恢复。；证据：plan, readme, pkg（Contradictory）

## 覆盖与未检查项
- 1：checked — 核对七项任务的交付物、依赖和并行边界。
- 2：failed — 偏好键和 useProject 的接口须与当前实现对齐。
- 3：failed — 五项原始需求均有对应任务，旧项目兼容规则需要修订。
- 4：failed — 现有列范围可能超出业务列码的三位容量。
- 5：checked — 核对快照版本、节点 CSV 与主进程文件授权的限制。
- 6：failed — AT03 和 AT04 的正常路径明确，须承接相邻旧码和副本打开失败两个反例。
- 7：failed — 拆分和复制面型、会话切换、视图恢复有明确实现缺口。
- 8：failed — 核对应用回退和用户数据恢复。另存为的原会话在关闭后无法沿用。发布前的测试失败也会误触发停机回退。
- 9：checked — 第 172–173 行明确允许的调整、文件边界和重审条件。

## 执行证据
- check-structure：python3 /Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py plan/plan-20261206-03-业务编号优化.md --repo . --json；cwd=.；2026-12-07T09:33:09.309959+08:00 → 2026-12-07T09:33:09.338427+08:00；passed；exit=0
- plan：plan/plan-20261206-03-业务编号优化.md；sha256=07851a96fa109cb8eff64b1cbf0ee58c9193fd1386b9116856ec03a6227168a0；本次审核的任务边界、编号契约、验收与发布回退。
- req：prompt/prompt-20261206-03-业务编号优化.md；sha256=fc5d3a189cf7d20864b421c11a5af22c8cfbb9962a056bbc322d2125c53bbb0d；五项产品需求与业务架面对应关系。
- rules：AGENTS.md；sha256=65799ca0d06d3d319d210758e0f671a1903a311ef542dc356c84d24a15679180；兼容性、验收和托管发布约定。
- coding：code_rule.md；sha256=cd868046be408c274fb5326ce9d4d8abc0aa049873f7e2ddcdae03443f0f4e68；编码约束和现有接口复用要求。
- readme：README.md；sha256=7aa0e6be1bdc8b6bdc828675d1bb812f825f38bf9f62dfb509dc803e6c0d7f43；StackPilot 托管与一致备份约定。
- contract：src/shared/contracts/index.js；sha256=4d752a5106108cc99e75a21ff830292fef8c338e117e1a85a180e80c5d42b598；第130、139、235行。现行自由文本业务编号、列号及活动书架精确唯一性。
- history：src/worker/project/draft-history.js；sha256=0c4569ca9815bd917bba05d2bf68c8519758f8d35335f89cebbb9540739cbac8；第92行。草稿保存及历史回放复用快照校验。
- publish：src/worker/project/publish-service.js；sha256=33ce4d034fea3747204a3591726fbc34e2b99b351579283e543fa32721d71d0f；第31行。发布校验重用快照契约。
- draft：src/worker/project/draft-commands.js；sha256=7cdd44f1c424d9236f61990f15eea3043f168f2879eb5c9345d42b577690aa60；第450、513、737行。拆架、复制与草稿校验。
- host：src/main/project-host.js；sha256=b05acb665c35f0a0e775f63b31c3b5b9f2c52243495cf35cbc5db77c07fc3734；第66、107行。绑定新项目、关闭旧会话和停止 Worker 的顺序。
- desktop：src/main/desktop.js；sha256=1396b8c334ee81e515ba7176eeab90444f324c035dff9383029d56050a251e01；第110、211行。释放窗口项目及使用落盘后的文件身份登记。
- prefs：src/main/preferences.js；sha256=e41cdb9ae2b8035f47a0ed281aabcf11104d2f2a0830399e4354888cde05f387；视图键由项目路径、地图和版本三项序列化而成。
- app：src/renderer/workbench/core/app.js；sha256=2426104a2b568803c0d27fcc30244dbf79b209e396e8bfaebeb62da6f321d745；第262、376、849行。视图保存、选层及未确认编辑处理。
- regions：src/shared/annotations/regions.js；sha256=6e28b4958e19a88be43ea19614d3d9ade0182b77e1d739c4a61330008e7fbff0；第245行。各面的末列由实际起列和该面列数计算。
- scale：src/renderer/canvas/view.js；sha256=77fe86f373ae57caa111719a1001c2ecb9c08a9ee421b453a8c320a4fdbf6107；现有比例尺使用视图逆变换计算横向物理长度。
- pkg：package.json；sha256=55c4244bde6e5c8fe9197ebc90ba273e57f688cb20d799b0029f249acda839b5；基线应用版本和打包入口。
- csv：src/shared/exports/index.js；sha256=ff1b7d9c57e2ed3bd028838d2d509ad07039d561cb34b8c0209455f7b7530a88；历史节点 CSV 格式与生成逻辑。
- test：tests/integration/project-draft-service.test.mjs；sha256=c316da06ff7f262bdebcfa5f0e2bafff3965956e3200d80e2797d9e8b63f8ce3；既有草稿业务命令、草稿历史与区域排号测试。
- legacy：src/legacy/legacyMigrator.js；sha256=59b73d2dea9285f9c5cb38fa0c392a2d32ec49a677002310e09e5980798e024d；第272行。迁移时保留原业务编号文本。
- structure：plan/reviews/20261206-03-业务编号优化/structure.json；sha256=9d27aed422c67c43b3ec04a9ea54e8e470a8ab8a361ed6896fd2f800614c0d30；文档型计划，检查器退出 0，errors 和 warnings 均为空。

## 结构化结果

```json review-summary
{
  "schema_version": "1.0",
  "toolkit_version": "0.1.0",
  "run_id": "mmt-20261207-03-review",
  "skill": "ewan-plan-review",
  "mode": "review",
  "status": "complete",
  "verdict": "fail",
  "review_mode": "independent",
  "delegation": {
    "role": "ewan-plan-reviewer",
    "skill": "ewan-plan-review",
    "dispatcher_id": "/root",
    "run_id": "/root/review",
    "record_path": "plan/reviews/20261206-03-业务编号优化/delegation.json",
    "record_sha256": "e0d9afddfe5bdd5bf4b4ec810b5280f4c813db7e7a4a15bc5ec6934489986dd4"
  },
  "subject": {
    "files": [
      {
        "path": "AGENTS.md",
        "state": "present",
        "sha256": "65799ca0d06d3d319d210758e0f671a1903a311ef542dc356c84d24a15679180"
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
        "sha256": "55c4244bde6e5c8fe9197ebc90ba273e57f688cb20d799b0029f249acda839b5"
      },
      {
        "path": "plan/plan-20261206-03-业务编号优化.md",
        "state": "present",
        "sha256": "07851a96fa109cb8eff64b1cbf0ee58c9193fd1386b9116856ec03a6227168a0"
      },
      {
        "path": "prompt/prompt-20261206-03-业务编号优化.md",
        "state": "present",
        "sha256": "fc5d3a189cf7d20864b421c11a5af22c8cfbb9962a056bbc322d2125c53bbb0d"
      },
      {
        "path": "src/legacy/legacyMigrator.js",
        "state": "present",
        "sha256": "59b73d2dea9285f9c5cb38fa0c392a2d32ec49a677002310e09e5980798e024d"
      },
      {
        "path": "src/main/desktop.js",
        "state": "present",
        "sha256": "1396b8c334ee81e515ba7176eeab90444f324c035dff9383029d56050a251e01"
      },
      {
        "path": "src/main/preferences.js",
        "state": "present",
        "sha256": "e41cdb9ae2b8035f47a0ed281aabcf11104d2f2a0830399e4354888cde05f387"
      },
      {
        "path": "src/main/project-host.js",
        "state": "present",
        "sha256": "b05acb665c35f0a0e775f63b31c3b5b9f2c52243495cf35cbc5db77c07fc3734"
      },
      {
        "path": "src/renderer/canvas/view.js",
        "state": "present",
        "sha256": "77fe86f373ae57caa111719a1001c2ecb9c08a9ee421b453a8c320a4fdbf6107"
      },
      {
        "path": "src/renderer/workbench/core/app.js",
        "state": "present",
        "sha256": "2426104a2b568803c0d27fcc30244dbf79b209e396e8bfaebeb62da6f321d745"
      },
      {
        "path": "src/shared/annotations/regions.js",
        "state": "present",
        "sha256": "6e28b4958e19a88be43ea19614d3d9ade0182b77e1d739c4a61330008e7fbff0"
      },
      {
        "path": "src/shared/contracts/index.js",
        "state": "present",
        "sha256": "4d752a5106108cc99e75a21ff830292fef8c338e117e1a85a180e80c5d42b598"
      },
      {
        "path": "src/shared/exports/index.js",
        "state": "present",
        "sha256": "ff1b7d9c57e2ed3bd028838d2d509ad07039d561cb34b8c0209455f7b7530a88"
      },
      {
        "path": "src/worker/project/draft-commands.js",
        "state": "present",
        "sha256": "7cdd44f1c424d9236f61990f15eea3043f168f2879eb5c9345d42b577690aa60"
      },
      {
        "path": "src/worker/project/draft-history.js",
        "state": "present",
        "sha256": "0c4569ca9815bd917bba05d2bf68c8519758f8d35335f89cebbb9540739cbac8"
      },
      {
        "path": "src/worker/project/publish-service.js",
        "state": "present",
        "sha256": "33ce4d034fea3747204a3591726fbc34e2b99b351579283e543fa32721d71d0f"
      },
      {
        "path": "tests/integration/project-draft-service.test.mjs",
        "state": "present",
        "sha256": "c316da06ff7f262bdebcfa5f0e2bafff3965956e3200d80e2797d9e8b63f8ce3"
      }
    ],
    "git": null
  },
  "environment": {
    "host": "Darwin 25.6.0 arm64",
    "model": "unavailable",
    "runtime": "Python 3.11.18"
  },
  "findings": [
    {
      "id": "F1",
      "severity": "high",
      "check": "存量业务编号兼容",
      "location": "plan/plan-20261206-03-业务编号优化.md:84",
      "problem": "计划按“9 位纯数字”启用双面占号。同一串数字在 1.0.9 中可能只是用户输入的自由文本。",
      "trigger": "旧草稿有两架分别使用 010101001 和 010101002，或一架使用 010101999。现行 validateSnapshot 的内存样例同时接受这三个值。",
      "impact": "第一架的隐含 B 面将占用第二架的编号，尾号 999 的双面架会越界。无关属性编辑、撤销恢复旧值以及发布预检均可能失败。",
      "fix": "在 T01 编号契约落地前确定采用新体系的显式标记。只在区域或单架确认赋码时启用，旧文本保持原值与已有的精确唯一性。用相邻九位旧码验证普通编辑、换码、撤销及发布预检。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "plan",
        "contract",
        "draft",
        "history",
        "publish",
        "legacy"
      ]
    },
    {
      "id": "F2",
      "severity": "high",
      "check": "另存为失败后的会话恢复",
      "location": "plan/plan-20261206-03-业务编号优化.md:93",
      "problem": "计划要求“关闭当前旧会话绑定”之后再打开副本，第 165 行却要求失败时原会话仍可用。",
      "trigger": "副本已通过 SQLite 校验，但 Worker 可写打开或随后获取文件身份失败。",
      "impact": "原绑定、Worker 和文件登记均已释放，界面持有的原 sessionId 不能再保存。",
      "fix": "T02 实现另存为前明确交接顺序。在同一互斥区先用临时 host 可写打开副本并取得落盘后的文件身份，再切换窗口绑定、更新登记、释放旧 host。为 AT04 注入打开失败并验证原窗口仍能保存。原件比较基线取用户处理完未确认编辑后的状态。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "plan",
        "desktop",
        "host",
        "app"
      ]
    },
    {
      "id": "F3",
      "severity": "medium",
      "check": "另存后恢复楼层与视角",
      "location": "plan/plan-20261206-03-业务编号优化.md:92",
      "problem": "按“以 sourcePath 为前缀”匹配视图键会漏掉记录。第 123 行给 useProject 传入的 preferredMapId 也未被现行实现读取。",
      "trigger": "在多楼层项目的第二层调整缩放或镜像后另存。",
      "impact": "切换副本时会回到默认楼层，或丢失已调好的视角。",
      "fix": "T02 按视图键 JSON 数组的路径分量匹配并复用 viewKey 写回。T06 等待当前视图持久化，按传入 mapId 选层。用调整过视角的第二层核验一次。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "prefs",
        "app"
      ]
    },
    {
      "id": "F4",
      "severity": "medium",
      "check": "有效面末列边界",
      "location": "plan/plan-20261206-03-业务编号优化.md:83",
      "problem": "“列号 1..999”写在派生规则中，赋码和后续改列时缺少越界处置。",
      "trigger": "有效面的起始列为 999，列数为 2，现有系统允许末列 1000。",
      "impact": "该面最后一列无法生成或检索对应的 12 位编号。",
      "fix": "T01/T02 对新体系按有效面的起始列加列数减一核验，赋码与后续更改列数复用此规则。越界时指出书架和面并保留原草稿，旧文本继续沿用原规则。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "contract",
        "regions"
      ]
    },
    {
      "id": "F5",
      "severity": "medium",
      "check": "拆分与复制单面架",
      "location": "plan/plan-20261206-03-业务编号优化.md:95",
      "problem": "面型修改覆盖了单架和批量编辑，但现有复制与中间拆节路径都会另建书架，只传递现有面列配置。",
      "trigger": "复制单面书架，或移除其中间一节产生第二个架体，随后执行区域重新赋码。",
      "impact": "新架默认变为双面，多占一个面号，后续业务编号顺延。",
      "fix": "T02 在复制件和拆出的同源架上继承 faceMode；新架业务码沿用现有清空规则。用仅 B 面书架派生后再排号，检查新架只占一号。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "draft"
      ]
    },
    {
      "id": "F6",
      "severity": "medium",
      "check": "发布失败的回退时点",
      "location": "plan/plan-20261206-03-业务编号优化.md:164",
      "problem": "第 25 行规定全量测试通过后备份 1.0.9，第 164 行却要求任一验收失败都立即停机并从该备份恢复。",
      "trigger": "AT01–AT06 的发布前测试失败时，受管应用仍是有效的 1.0.9，本轮备份尚未生成。",
      "impact": "按计划回退会误停可用应用，并尝试使用尚未建立的恢复点。",
      "fix": "T07 按发布进度处理。停机前失败就停止发布，已停机但未替换应用包时重启原包，替换后失败才用已校验的备份恢复。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "plan",
        "readme",
        "pkg"
      ]
    }
  ],
  "unchecked": [],
  "evidence": [
    {
      "id": "plan",
      "path": "plan/plan-20261206-03-业务编号优化.md",
      "sha256": "07851a96fa109cb8eff64b1cbf0ee58c9193fd1386b9116856ec03a6227168a0",
      "summary": "本次审核的任务边界、编号契约、验收与发布回退。"
    },
    {
      "id": "req",
      "path": "prompt/prompt-20261206-03-业务编号优化.md",
      "sha256": "fc5d3a189cf7d20864b421c11a5af22c8cfbb9962a056bbc322d2125c53bbb0d",
      "summary": "五项产品需求与业务架面对应关系。"
    },
    {
      "id": "rules",
      "path": "AGENTS.md",
      "sha256": "65799ca0d06d3d319d210758e0f671a1903a311ef542dc356c84d24a15679180",
      "summary": "兼容性、验收和托管发布约定。"
    },
    {
      "id": "coding",
      "path": "code_rule.md",
      "sha256": "cd868046be408c274fb5326ce9d4d8abc0aa049873f7e2ddcdae03443f0f4e68",
      "summary": "编码约束和现有接口复用要求。"
    },
    {
      "id": "readme",
      "path": "README.md",
      "sha256": "7aa0e6be1bdc8b6bdc828675d1bb812f825f38bf9f62dfb509dc803e6c0d7f43",
      "summary": "StackPilot 托管与一致备份约定。"
    },
    {
      "id": "contract",
      "path": "src/shared/contracts/index.js",
      "sha256": "4d752a5106108cc99e75a21ff830292fef8c338e117e1a85a180e80c5d42b598",
      "summary": "第130、139、235行。现行自由文本业务编号、列号及活动书架精确唯一性。"
    },
    {
      "id": "history",
      "path": "src/worker/project/draft-history.js",
      "sha256": "0c4569ca9815bd917bba05d2bf68c8519758f8d35335f89cebbb9540739cbac8",
      "summary": "第92行。草稿保存及历史回放复用快照校验。"
    },
    {
      "id": "publish",
      "path": "src/worker/project/publish-service.js",
      "sha256": "33ce4d034fea3747204a3591726fbc34e2b99b351579283e543fa32721d71d0f",
      "summary": "第31行。发布校验重用快照契约。"
    },
    {
      "id": "draft",
      "path": "src/worker/project/draft-commands.js",
      "sha256": "7cdd44f1c424d9236f61990f15eea3043f168f2879eb5c9345d42b577690aa60",
      "summary": "第450、513、737行。拆架、复制与草稿校验。"
    },
    {
      "id": "host",
      "path": "src/main/project-host.js",
      "sha256": "b05acb665c35f0a0e775f63b31c3b5b9f2c52243495cf35cbc5db77c07fc3734",
      "summary": "第66、107行。绑定新项目、关闭旧会话和停止 Worker 的顺序。"
    },
    {
      "id": "desktop",
      "path": "src/main/desktop.js",
      "sha256": "1396b8c334ee81e515ba7176eeab90444f324c035dff9383029d56050a251e01",
      "summary": "第110、211行。释放窗口项目及使用落盘后的文件身份登记。"
    },
    {
      "id": "prefs",
      "path": "src/main/preferences.js",
      "sha256": "e41cdb9ae2b8035f47a0ed281aabcf11104d2f2a0830399e4354888cde05f387",
      "summary": "视图键由项目路径、地图和版本三项序列化而成。"
    },
    {
      "id": "app",
      "path": "src/renderer/workbench/core/app.js",
      "sha256": "2426104a2b568803c0d27fcc30244dbf79b209e396e8bfaebeb62da6f321d745",
      "summary": "第262、376、849行。视图保存、选层及未确认编辑处理。"
    },
    {
      "id": "regions",
      "path": "src/shared/annotations/regions.js",
      "sha256": "6e28b4958e19a88be43ea19614d3d9ade0182b77e1d739c4a61330008e7fbff0",
      "summary": "第245行。各面的末列由实际起列和该面列数计算。"
    },
    {
      "id": "scale",
      "path": "src/renderer/canvas/view.js",
      "sha256": "77fe86f373ae57caa111719a1001c2ecb9c08a9ee421b453a8c320a4fdbf6107",
      "summary": "现有比例尺使用视图逆变换计算横向物理长度。"
    },
    {
      "id": "pkg",
      "path": "package.json",
      "sha256": "55c4244bde6e5c8fe9197ebc90ba273e57f688cb20d799b0029f249acda839b5",
      "summary": "基线应用版本和打包入口。"
    },
    {
      "id": "csv",
      "path": "src/shared/exports/index.js",
      "sha256": "ff1b7d9c57e2ed3bd028838d2d509ad07039d561cb34b8c0209455f7b7530a88",
      "summary": "历史节点 CSV 格式与生成逻辑。"
    },
    {
      "id": "test",
      "path": "tests/integration/project-draft-service.test.mjs",
      "sha256": "c316da06ff7f262bdebcfa5f0e2bafff3965956e3200d80e2797d9e8b63f8ce3",
      "summary": "既有草稿业务命令、草稿历史与区域排号测试。"
    },
    {
      "id": "legacy",
      "path": "src/legacy/legacyMigrator.js",
      "sha256": "59b73d2dea9285f9c5cb38fa0c392a2d32ec49a677002310e09e5980798e024d",
      "summary": "第272行。迁移时保留原业务编号文本。"
    },
    {
      "id": "structure",
      "path": "plan/reviews/20261206-03-业务编号优化/structure.json",
      "sha256": "9d27aed422c67c43b3ec04a9ea54e8e470a8ab8a361ed6896fd2f800614c0d30",
      "summary": "文档型计划，检查器退出 0，errors 和 warnings 均为空。"
    }
  ],
  "coverage": [
    {
      "id": "1",
      "status": "checked",
      "note": "核对七项任务的交付物、依赖和并行边界。",
      "evidence_ids": [
        "plan",
        "structure"
      ]
    },
    {
      "id": "2",
      "status": "failed",
      "note": "偏好键和 useProject 的接口须与当前实现对齐。",
      "evidence_ids": [
        "plan",
        "prefs",
        "app"
      ]
    },
    {
      "id": "3",
      "status": "failed",
      "note": "五项原始需求均有对应任务，旧项目兼容规则需要修订。",
      "evidence_ids": [
        "plan",
        "req",
        "contract"
      ]
    },
    {
      "id": "4",
      "status": "failed",
      "note": "现有列范围可能超出业务列码的三位容量。",
      "evidence_ids": [
        "plan",
        "regions"
      ]
    },
    {
      "id": "5",
      "status": "checked",
      "note": "核对快照版本、节点 CSV 与主进程文件授权的限制。",
      "evidence_ids": [
        "plan",
        "contract",
        "csv",
        "desktop"
      ]
    },
    {
      "id": "6",
      "status": "failed",
      "note": "AT03 和 AT04 的正常路径明确，须承接相邻旧码和副本打开失败两个反例。",
      "evidence_ids": [
        "plan",
        "history",
        "host"
      ]
    },
    {
      "id": "7",
      "status": "failed",
      "note": "拆分和复制面型、会话切换、视图恢复有明确实现缺口。",
      "evidence_ids": [
        "plan",
        "draft",
        "host",
        "prefs",
        "app"
      ]
    },
    {
      "id": "8",
      "status": "failed",
      "note": "核对应用回退和用户数据恢复。另存为的原会话在关闭后无法沿用。发布前的测试失败也会误触发停机回退。",
      "evidence_ids": [
        "plan",
        "desktop",
        "host"
      ]
    },
    {
      "id": "9",
      "status": "checked",
      "note": "第 172–173 行明确允许的调整、文件边界和重审条件。",
      "evidence_ids": [
        "plan",
        "rules"
      ]
    }
  ],
  "executions": [
    {
      "id": "check-structure",
      "acceptance_ids": [
        "structure"
      ],
      "command": [
        "python3",
        "/Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py",
        "plan/plan-20261206-03-业务编号优化.md",
        "--repo",
        ".",
        "--json"
      ],
      "cwd": ".",
      "started_at": "2026-12-07T09:33:09.309959+08:00",
      "finished_at": "2026-12-07T09:33:09.338427+08:00",
      "returncode": 0,
      "outcome": "passed",
      "log_evidence_id": "structure",
      "source_unchanged": true
    }
  ],
  "policy_id": "formal-review",
  "summary": "结构检查零错误、零警告。两项高风险分别须在 T01 的编号契约和 T02 的另存为会话切换前修订。四项中风险可在对应实施或发布步骤修正。工作台布局、官网入口、比例尺寸和手册中已确定的内容可独立推进。",
  "plan": "plan/plan-20261206-03-业务编号优化.md",
  "issues_found": 6,
  "severity": {
    "critical": 0,
    "high": 2,
    "medium": 4,
    "low": 0
  },
  "issues": [
    {
      "id": "F1",
      "severity": "high",
      "check": "存量业务编号兼容",
      "location": "plan/plan-20261206-03-业务编号优化.md:84",
      "problem": "计划按“9 位纯数字”启用双面占号。同一串数字在 1.0.9 中可能只是用户输入的自由文本。",
      "trigger": "旧草稿有两架分别使用 010101001 和 010101002，或一架使用 010101999。现行 validateSnapshot 的内存样例同时接受这三个值。",
      "impact": "第一架的隐含 B 面将占用第二架的编号，尾号 999 的双面架会越界。无关属性编辑、撤销恢复旧值以及发布预检均可能失败。",
      "fix": "在 T01 编号契约落地前确定采用新体系的显式标记。只在区域或单架确认赋码时启用，旧文本保持原值与已有的精确唯一性。用相邻九位旧码验证普通编辑、换码、撤销及发布预检。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "plan",
        "contract",
        "draft",
        "history",
        "publish",
        "legacy"
      ]
    },
    {
      "id": "F2",
      "severity": "high",
      "check": "另存为失败后的会话恢复",
      "location": "plan/plan-20261206-03-业务编号优化.md:93",
      "problem": "计划要求“关闭当前旧会话绑定”之后再打开副本，第 165 行却要求失败时原会话仍可用。",
      "trigger": "副本已通过 SQLite 校验，但 Worker 可写打开或随后获取文件身份失败。",
      "impact": "原绑定、Worker 和文件登记均已释放，界面持有的原 sessionId 不能再保存。",
      "fix": "T02 实现另存为前明确交接顺序。在同一互斥区先用临时 host 可写打开副本并取得落盘后的文件身份，再切换窗口绑定、更新登记、释放旧 host。为 AT04 注入打开失败并验证原窗口仍能保存。原件比较基线取用户处理完未确认编辑后的状态。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "plan",
        "desktop",
        "host",
        "app"
      ]
    },
    {
      "id": "F3",
      "severity": "medium",
      "check": "另存后恢复楼层与视角",
      "location": "plan/plan-20261206-03-业务编号优化.md:92",
      "problem": "按“以 sourcePath 为前缀”匹配视图键会漏掉记录。第 123 行给 useProject 传入的 preferredMapId 也未被现行实现读取。",
      "trigger": "在多楼层项目的第二层调整缩放或镜像后另存。",
      "impact": "切换副本时会回到默认楼层，或丢失已调好的视角。",
      "fix": "T02 按视图键 JSON 数组的路径分量匹配并复用 viewKey 写回。T06 等待当前视图持久化，按传入 mapId 选层。用调整过视角的第二层核验一次。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "prefs",
        "app"
      ]
    },
    {
      "id": "F4",
      "severity": "medium",
      "check": "有效面末列边界",
      "location": "plan/plan-20261206-03-业务编号优化.md:83",
      "problem": "“列号 1..999”写在派生规则中，赋码和后续改列时缺少越界处置。",
      "trigger": "有效面的起始列为 999，列数为 2，现有系统允许末列 1000。",
      "impact": "该面最后一列无法生成或检索对应的 12 位编号。",
      "fix": "T01/T02 对新体系按有效面的起始列加列数减一核验，赋码与后续更改列数复用此规则。越界时指出书架和面并保留原草稿，旧文本继续沿用原规则。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "contract",
        "regions"
      ]
    },
    {
      "id": "F5",
      "severity": "medium",
      "check": "拆分与复制单面架",
      "location": "plan/plan-20261206-03-业务编号优化.md:95",
      "problem": "面型修改覆盖了单架和批量编辑，但现有复制与中间拆节路径都会另建书架，只传递现有面列配置。",
      "trigger": "复制单面书架，或移除其中间一节产生第二个架体，随后执行区域重新赋码。",
      "impact": "新架默认变为双面，多占一个面号，后续业务编号顺延。",
      "fix": "T02 在复制件和拆出的同源架上继承 faceMode；新架业务码沿用现有清空规则。用仅 B 面书架派生后再排号，检查新架只占一号。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "plan",
        "draft"
      ]
    },
    {
      "id": "F6",
      "severity": "medium",
      "check": "发布失败的回退时点",
      "location": "plan/plan-20261206-03-业务编号优化.md:164",
      "problem": "第 25 行规定全量测试通过后备份 1.0.9，第 164 行却要求任一验收失败都立即停机并从该备份恢复。",
      "trigger": "AT01–AT06 的发布前测试失败时，受管应用仍是有效的 1.0.9，本轮备份尚未生成。",
      "impact": "按计划回退会误停可用应用，并尝试使用尚未建立的恢复点。",
      "fix": "T07 按发布进度处理。停机前失败就停止发布，已停机但未替换应用包时重启原包，替换后失败才用已校验的备份恢复。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "plan",
        "readme",
        "pkg"
      ]
    }
  ]
}
```
