# ewan-plan-review — plan-20261204-05-independent-review

状态：complete；结论：fail；模式：review；独立性：independent

策略：formal-review；对象摘要：`732cee14d5e19b8c6fbbd58ae92ab6dfcb7161418c4ce8503047ab8548e45289`

原件标题未被结构脚本识别（E001）。仅在临时副本第5行补充标题词，校验除此之外的内容与原件逐字相同，副本结构检查通过。W002、W005源于脚本只识别复选框；任务表第24至29行已含状态和验收映射。W007所指第53行已用空值初始化表达式限定。实质审核发现旧式和显式区域接续混用可形成无法排号的隐式循环，T01相关分支须先修；与排号无关的测量、辅助图形和已删除书架工作可并行开展。其余问题可在相应任务实现或发布前修正。

## 问题
- F01 [high] plan/plan-20261204-05-增加工具.md:42：“未设置 continueFromRegionId 的历史 'continue' 区域回退到…previousEnd + 1”，但第41行仅按显式源引用验环。 触发：A、B 按序均有架。旧 B 隐式接 A，再把 A 的显式源设为 B。；影响：两个起号都必须大于对方末号，配置若能保存则无法产生有效编号。；修法：在 T01 处理显式与旧式混合配置前，将旧 continue 依赖的前一非空区域也纳入编号依赖图。选源和重排共用该判定，保留全旧项目既有输出。；证据：P, N（Source Supported）
- F02 [medium] plan/plan-20261204-05-增加工具.md:52：“先清理…后台作业与 session.previews，再通过 context.mutate”且在进入 mutate 前 requireMap。 触发：删图已提交而应答丢失，同 mutationId 重试；或首删触发事务回滚。；影响：前者提前报 NOT_FOUND，收据无法重放；后者地图留下但预览及作业已被清除。；修法：T02 将地图存在性确认放在 mutate 回调内，事务成功后才清理该地图的会话资源，复用现有重试场景。；证据：P, J, T, C（Source Supported）
- F03 [medium] plan/plan-20261204-05-增加工具.md:53：“在 'continue' 时校验必选有效源区域”也作用于无关的局部更新。 触发：老项目的 continue 无显式源，用户用边界编辑器只提交 boundaryGrid。；影响：历史地图能打开，却无法继续原有边界编辑。；修法：T02 只在新增或显式变更接续规则时强制选源；保留历史继续规则的局部更新。以一个真实边界命令验证。；证据：P, E, D（Source Supported）
- F04 [medium] plan/plan-20261204-05-增加工具.md:43：“<= 0.5° 时返回正交间距…与公垂线段”会把相交的近似平行线段归入平行净距口径。 触发：(0,0)–(10,0) 与 (0,−0.02)–(10,+0.02) 夹角约0.229°，交于(5,0)。；影响：两线并无公垂线。AT04 要求交点和零最短距离，按平行处理会出现错误或含义不明的读数。；修法：T01 先计算真实相交与有限线段最短距离，将0.5°仅用于近似平行提示，真平行再给净距。用上述交叉线段验证。；证据：P（Contradictory）
- F05 [medium] plan/plan-20261204-05-增加工具.md:54：“regionJson 计算起止架号 range 时改用 effectivePrefix”只改一处。 触发：子区自身前缀与源区前缀不同，如2区接1区，按计划第86行导出区域 JSON。；影响：range 显示1区，但 buildRegionManifest 独立写入的 region.prefix 仍是2区，消费者读到矛盾的编号前缀。；修法：T02 调用 buildRegionManifest 时传入只覆盖有效编号前缀的 region 副本，保留自身 name/id，同时断言 region.prefix 与 range。；证据：P, X, S（Source Supported）
- F06 [medium] plan/plan-20261204-05-增加工具.md:77：“注册 'map.delete'…'shelf.restoreDeleted' / 'shelf.purge'”未界定这些入口的作用对象。 触发：套用既有地图可写命令与单架目标时，未导入底图、仅发布地图或已删除行出现。；影响：命令注册器要求 versionId、拒绝已发布写命令，且单架索引只有 active，AT02/03 的目标会被禁用。；修法：T05 用右键行 mapId 和项目可写性判定删除地图；已删除行按目标 shelfId 与 deleted 状态判断。测试可写项目含发布版、无版本地图、只读项目及已删除书架。；证据：P, R, B（Source Supported）
- F07 [medium] plan/plan-20261204-05-增加工具.md:75：T05 提供“清除当前测量”，第12行另有“测量记录保留与一键清空”；AT04/05 没有区分当前操作和多条记录。 触发：连续固定两个结果或切换测量页签，再点击清除。；影响：单次测量实现便能通过当前验收，多条记录与清空行为可能遗漏。；修法：T05 明确至少同地图版本当前分析会话内的已固定记录和清空全部入口；AT04 增加连续测两次再清空，验证修订不变。；证据：P（Contradictory）
- F08 [medium] plan/plan-20261204-05-增加工具.md:103：“按更新前备份恢复”缺少数据备份产生步骤；第100行备份清单只有 .app 和两个版本文件。 触发：1.0.4 验收副本写入新源引用、辅助对象或删图后，需要退回1.0.3。；影响：旧包无法恢复已删除的版本或按新规则解释快照，若没有更新前副本，文中指定的恢复动作无法执行。；修法：T06 在首次新版本写入前保留一份未修改的项目副本或校验过的原始备份，记录恢复位置；仅这些副本参与破坏性验收，回退后独立复开核对。；证据：P, H（Source Supported）
- F09 [low] plan/plan-20261204-05-增加工具.md:9：原需求称“延续源区域的区域名称”，计划写成“编号前缀（prefix）”。计划称已经确认，但原始需求未一并反映该澄清。 触发：源区域名为文学区，编号前缀为1区。；影响：仅看上游文字会得到文学区11架或1区11架两种预期，后续验收者可能误解。；修法：沿用计划已记录的确认口径时，加一个名称与前缀不同的例子，并在配套需求补注已有决定；若实际确认结果不同，仅调整 R01。；证据：P, U, F（Source Supported）

## 覆盖与未检查项
- 1：failed — T02/T03可在T01交接后并行；T01内部编号图遗漏历史隐式依赖。
- 2：checked — 已有修改路径和验收目标文件可定位，新文件归属明确；导出字段需按F05接线。
- 3：checked — 上游四组优化对应R01–R06；R01补充源名称与前缀不同的例子。
- 4：failed — T02 的事务外存在性检查破坏重试，T01 的近似平行口径对相交线段不成立。
- 5：checked — 可选字段、旧快照、已发布保护、CSV排除及只读限制有可观测判据。
- 6：failed — T01–T06与AT01–AT09已有表格映射；测量记录的保留、清空未被承接。
- 7：failed — 核查后端历史更新、JSON生成与右键命令作用域；F03、F05、F06给出了修正点。
- 8：failed — 应用备份有生成与恢复步骤；项目数据恢复所需原始副本见F08。
- 9：checked — 仓库规则要求扩大范围或变更验收时说明并获确认。

## 执行证据
- structure-original：python3 /Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py plan/plan-20261204-05-增加工具.md --repo . --json；cwd=/Users/solution/v.Vision-Based-Algorithm/map-marker-tool；2026-12-04T08:05:01.295044+00:00 → 2026-12-04T08:05:01.315219+00:00；failed；exit=1
- structure-heading_normalized：python3 /Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py /var/folders/_5/z2mdbnvs1xsg0kzr023t_c3h0000gn/T/map-plan-review-91p2fjg0/plan/plan-20261204-05-增加工具.md --repo . --json；cwd=/Users/solution/v.Vision-Based-Algorithm/map-marker-tool；2026-12-04T08:05:01.315284+00:00 → 2026-12-04T08:05:01.332577+00:00；passed；exit=0
- P：plan/plan-20261204-05-增加工具.md；sha256=35bf4962a9dcca97c589f5032a83c23e382e02a821d7936f563eee7c1a444473；原始计划，原件结构检查 E001；下列行号均为原件。
- U：prompt/prompt-20261204-05-增加工具.md；sha256=152a643a6dfa131fdd821775b5b5b18b42074e60e114ae0a13ed6d218f8fde39；原始需求，含跨区命名与地图测量。
- G：AGENTS.md；sha256=48ff26fd85068e2e2edd6184f9f393a8c1d4dd02ca70d8fb1af862fb8d0b7fb3；任务范围、回退和发布规则。
- C：code_rule.md；sha256=cd868046be408c274fb5326ce9d4d8abc0aa049873f7e2ddcdae03443f0f4e68；原有调用行为和写入重试约束。
- N：src/shared/annotations/regions.js；sha256=4b93d6adbdfc653492eb00fe28ac682fb43954d0a51547c386b066cb9558a84b；246–261，非空区域更新 previousEnd，旧式 continue 取 previousEnd+1。
- J：src/worker/project/index.js；sha256=b79cfed0316abbbbfd5904385c44c829ac5928b4761b16ab8302a717dd2febfc；181–184 目标地图存在性检查，237–259 回执重放先于事务，359、381 导入在提交后清理预览。
- E：src/renderer/workbench/views/editors/geometry.js；sha256=de3ee77a620f15fb97eaae51270e09ed23912f0bec7bf380049be673fe8a6ee4；298 边界编辑只提交 boundaryGrid。
- D：src/worker/project/draft-commands.js；sha256=177180c2e96abeb5bb62d45a6549768d8d61eb03e23687d7a29ceb04e6152892；293–309、458 部分区域更新共用入口。
- X：src/shared/exports/index.js；sha256=ff1b7d9c57e2ed3bd028838d2d509ad07039d561cb34b8c0209455f7b7530a88；126 导出 JSON 的 region.prefix 直接取参数 region.prefix。
- S：src/worker/project/export-service.js；sha256=b2bab50dafc81b3777bd1d700afba4bd3de42c39dcf779cec2aee6c0870d4cd6；55–65 范围和原始 region 分开传入 manifest。
- R：src/renderer/commands/registry.js；sha256=aaf2e26282d2e94cb55e043e291aa42814492fd6968b13569cadbc8aa67d946c；96–99 只索引 active 书架，113–116 区分地图版本、已发布状态与项目只读。
- B：src/renderer/workbench/core/app.js；sha256=20fe2b2ebd878527682ce11305f8806e9f2e2ecc4f1c6b7e4a3303521abc7e46；390–396 当前 activateMap 遇到无版本直接返回。
- F：src/renderer/workbench/views/editors/properties.js；sha256=cdcc3efff586ad5b7c72cd2973859be9ac5b9daf39aaad7f8855c799a94e4754；140–141 区域名称与编号前缀为两个可不同的用户输入。
- T：tests/integration/project-draft-service.test.mjs；sha256=bfc5a77511f6e94a5e5de132bbe347b7f13a97f969ba4cac9542d621d86cc270；156 既有无回执重试及幂等回归。
- H：README.md；sha256=7aa0e6be1bdc8b6bdc828675d1bb812f825f38bf9f62dfb509dc803e6c0d7f43；72–76 项目备份与独立复开方式。
- STRUCT-ORIG：plan/reviews/20261204-05-增加工具/structure.json；sha256=2645d8e99ad592ea3e4fa6526b84da25a0f13e983e21b36c0a7a791febae13bb；原件 E001，第一节标题补“目标与范围”的临时副本通过。W002、W005 对应表格任务，T01–T06 已有状态与 AT 映射。W007 第 53 行已用 ??= [] 明确初始化条件。

## 结构化结果

```json review-summary
{
  "schema_version": "1.0",
  "toolkit_version": "0.1.0",
  "run_id": "plan-20261204-05-independent-review",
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
    "record_path": "plan/reviews/20261204-05-增加工具/delegation.json",
    "record_sha256": "5e95dff971d41bfb0c596a00ef2ddb98b0de17586b61810a04e27fa9619db173"
  },
  "subject": {
    "files": [
      {
        "path": "AGENTS.md",
        "state": "present",
        "sha256": "48ff26fd85068e2e2edd6184f9f393a8c1d4dd02ca70d8fb1af862fb8d0b7fb3"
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
        "path": "plan/plan-20261204-05-增加工具.md",
        "state": "present",
        "sha256": "35bf4962a9dcca97c589f5032a83c23e382e02a821d7936f563eee7c1a444473"
      },
      {
        "path": "prompt/prompt-20261204-05-增加工具.md",
        "state": "present",
        "sha256": "152a643a6dfa131fdd821775b5b5b18b42074e60e114ae0a13ed6d218f8fde39"
      },
      {
        "path": "src/renderer/commands/registry.js",
        "state": "present",
        "sha256": "aaf2e26282d2e94cb55e043e291aa42814492fd6968b13569cadbc8aa67d946c"
      },
      {
        "path": "src/renderer/workbench/core/app.js",
        "state": "present",
        "sha256": "20fe2b2ebd878527682ce11305f8806e9f2e2ecc4f1c6b7e4a3303521abc7e46"
      },
      {
        "path": "src/renderer/workbench/views/editors/geometry.js",
        "state": "present",
        "sha256": "de3ee77a620f15fb97eaae51270e09ed23912f0bec7bf380049be673fe8a6ee4"
      },
      {
        "path": "src/renderer/workbench/views/editors/properties.js",
        "state": "present",
        "sha256": "cdcc3efff586ad5b7c72cd2973859be9ac5b9daf39aaad7f8855c799a94e4754"
      },
      {
        "path": "src/shared/annotations/regions.js",
        "state": "present",
        "sha256": "4b93d6adbdfc653492eb00fe28ac682fb43954d0a51547c386b066cb9558a84b"
      },
      {
        "path": "src/shared/exports/index.js",
        "state": "present",
        "sha256": "ff1b7d9c57e2ed3bd028838d2d509ad07039d561cb34b8c0209455f7b7530a88"
      },
      {
        "path": "src/worker/project/draft-commands.js",
        "state": "present",
        "sha256": "177180c2e96abeb5bb62d45a6549768d8d61eb03e23687d7a29ceb04e6152892"
      },
      {
        "path": "src/worker/project/export-service.js",
        "state": "present",
        "sha256": "b2bab50dafc81b3777bd1d700afba4bd3de42c39dcf779cec2aee6c0870d4cd6"
      },
      {
        "path": "src/worker/project/index.js",
        "state": "present",
        "sha256": "b79cfed0316abbbbfd5904385c44c829ac5928b4761b16ab8302a717dd2febfc"
      },
      {
        "path": "tests/integration/project-draft-service.test.mjs",
        "state": "present",
        "sha256": "bfc5a77511f6e94a5e5de132bbe347b7f13a97f969ba4cac9542d621d86cc270"
      }
    ],
    "git": null
  },
  "environment": {
    "host": "Codex desktop macOS",
    "model": "unavailable",
    "runtime": "Python 3.11.18"
  },
  "findings": [
    {
      "id": "F01",
      "severity": "high",
      "check": "兼容及依赖",
      "location": "plan/plan-20261204-05-增加工具.md:42",
      "problem": "“未设置 continueFromRegionId 的历史 'continue' 区域回退到…previousEnd + 1”，但第41行仅按显式源引用验环。",
      "trigger": "A、B 按序均有架。旧 B 隐式接 A，再把 A 的显式源设为 B。",
      "impact": "两个起号都必须大于对方末号，配置若能保存则无法产生有效编号。",
      "fix": "在 T01 处理显式与旧式混合配置前，将旧 continue 依赖的前一非空区域也纳入编号依赖图。选源和重排共用该判定，保留全旧项目既有输出。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "N"
      ]
    },
    {
      "id": "F02",
      "severity": "medium",
      "check": "事务及重试",
      "location": "plan/plan-20261204-05-增加工具.md:52",
      "problem": "“先清理…后台作业与 session.previews，再通过 context.mutate”且在进入 mutate 前 requireMap。",
      "trigger": "删图已提交而应答丢失，同 mutationId 重试；或首删触发事务回滚。",
      "impact": "前者提前报 NOT_FOUND，收据无法重放；后者地图留下但预览及作业已被清除。",
      "fix": "T02 将地图存在性确认放在 mutate 回调内，事务成功后才清理该地图的会话资源，复用现有重试场景。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "J",
        "T",
        "C"
      ]
    },
    {
      "id": "F03",
      "severity": "medium",
      "check": "兼容及正常入口",
      "location": "plan/plan-20261204-05-增加工具.md:53",
      "problem": "“在 'continue' 时校验必选有效源区域”也作用于无关的局部更新。",
      "trigger": "老项目的 continue 无显式源，用户用边界编辑器只提交 boundaryGrid。",
      "impact": "历史地图能打开，却无法继续原有边界编辑。",
      "fix": "T02 只在新增或显式变更接续规则时强制选源；保留历史继续规则的局部更新。以一个真实边界命令验证。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "E",
        "D"
      ]
    },
    {
      "id": "F04",
      "severity": "medium",
      "check": "正确性与验收",
      "location": "plan/plan-20261204-05-增加工具.md:43",
      "problem": "“<= 0.5° 时返回正交间距…与公垂线段”会把相交的近似平行线段归入平行净距口径。",
      "trigger": "(0,0)–(10,0) 与 (0,−0.02)–(10,+0.02) 夹角约0.229°，交于(5,0)。",
      "impact": "两线并无公垂线。AT04 要求交点和零最短距离，按平行处理会出现错误或含义不明的读数。",
      "fix": "T01 先计算真实相交与有限线段最短距离，将0.5°仅用于近似平行提示，真平行再给净距。用上述交叉线段验证。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "P"
      ]
    },
    {
      "id": "F05",
      "severity": "medium",
      "check": "导出接缝",
      "location": "plan/plan-20261204-05-增加工具.md:54",
      "problem": "“regionJson 计算起止架号 range 时改用 effectivePrefix”只改一处。",
      "trigger": "子区自身前缀与源区前缀不同，如2区接1区，按计划第86行导出区域 JSON。",
      "impact": "range 显示1区，但 buildRegionManifest 独立写入的 region.prefix 仍是2区，消费者读到矛盾的编号前缀。",
      "fix": "T02 调用 buildRegionManifest 时传入只覆盖有效编号前缀的 region 副本，保留自身 name/id，同时断言 region.prefix 与 range。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "X",
        "S"
      ]
    },
    {
      "id": "F06",
      "severity": "medium",
      "check": "命令入口",
      "location": "plan/plan-20261204-05-增加工具.md:77",
      "problem": "“注册 'map.delete'…'shelf.restoreDeleted' / 'shelf.purge'”未界定这些入口的作用对象。",
      "trigger": "套用既有地图可写命令与单架目标时，未导入底图、仅发布地图或已删除行出现。",
      "impact": "命令注册器要求 versionId、拒绝已发布写命令，且单架索引只有 active，AT02/03 的目标会被禁用。",
      "fix": "T05 用右键行 mapId 和项目可写性判定删除地图；已删除行按目标 shelfId 与 deleted 状态判断。测试可写项目含发布版、无版本地图、只读项目及已删除书架。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "R",
        "B"
      ]
    },
    {
      "id": "F07",
      "severity": "medium",
      "check": "验收覆盖",
      "location": "plan/plan-20261204-05-增加工具.md:75",
      "problem": "T05 提供“清除当前测量”，第12行另有“测量记录保留与一键清空”；AT04/05 没有区分当前操作和多条记录。",
      "trigger": "连续固定两个结果或切换测量页签，再点击清除。",
      "impact": "单次测量实现便能通过当前验收，多条记录与清空行为可能遗漏。",
      "fix": "T05 明确至少同地图版本当前分析会话内的已固定记录和清空全部入口；AT04 增加连续测两次再清空，验证修订不变。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "P"
      ]
    },
    {
      "id": "F08",
      "severity": "medium",
      "check": "回退",
      "location": "plan/plan-20261204-05-增加工具.md:103",
      "problem": "“按更新前备份恢复”缺少数据备份产生步骤；第100行备份清单只有 .app 和两个版本文件。",
      "trigger": "1.0.4 验收副本写入新源引用、辅助对象或删图后，需要退回1.0.3。",
      "impact": "旧包无法恢复已删除的版本或按新规则解释快照，若没有更新前副本，文中指定的恢复动作无法执行。",
      "fix": "T06 在首次新版本写入前保留一份未修改的项目副本或校验过的原始备份，记录恢复位置；仅这些副本参与破坏性验收，回退后独立复开核对。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "H"
      ]
    },
    {
      "id": "F09",
      "severity": "low",
      "check": "上游口径",
      "location": "plan/plan-20261204-05-增加工具.md:9",
      "problem": "原需求称“延续源区域的区域名称”，计划写成“编号前缀（prefix）”。计划称已经确认，但原始需求未一并反映该澄清。",
      "trigger": "源区域名为文学区，编号前缀为1区。",
      "impact": "仅看上游文字会得到文学区11架或1区11架两种预期，后续验收者可能误解。",
      "fix": "沿用计划已记录的确认口径时，加一个名称与前缀不同的例子，并在配套需求补注已有决定；若实际确认结果不同，仅调整 R01。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "U",
        "F"
      ]
    }
  ],
  "unchecked": [],
  "evidence": [
    {
      "id": "P",
      "path": "plan/plan-20261204-05-增加工具.md",
      "sha256": "35bf4962a9dcca97c589f5032a83c23e382e02a821d7936f563eee7c1a444473",
      "summary": "原始计划，原件结构检查 E001；下列行号均为原件。"
    },
    {
      "id": "U",
      "path": "prompt/prompt-20261204-05-增加工具.md",
      "sha256": "152a643a6dfa131fdd821775b5b5b18b42074e60e114ae0a13ed6d218f8fde39",
      "summary": "原始需求，含跨区命名与地图测量。"
    },
    {
      "id": "G",
      "path": "AGENTS.md",
      "sha256": "48ff26fd85068e2e2edd6184f9f393a8c1d4dd02ca70d8fb1af862fb8d0b7fb3",
      "summary": "任务范围、回退和发布规则。"
    },
    {
      "id": "C",
      "path": "code_rule.md",
      "sha256": "cd868046be408c274fb5326ce9d4d8abc0aa049873f7e2ddcdae03443f0f4e68",
      "summary": "原有调用行为和写入重试约束。"
    },
    {
      "id": "N",
      "path": "src/shared/annotations/regions.js",
      "sha256": "4b93d6adbdfc653492eb00fe28ac682fb43954d0a51547c386b066cb9558a84b",
      "summary": "246–261，非空区域更新 previousEnd，旧式 continue 取 previousEnd+1。"
    },
    {
      "id": "J",
      "path": "src/worker/project/index.js",
      "sha256": "b79cfed0316abbbbfd5904385c44c829ac5928b4761b16ab8302a717dd2febfc",
      "summary": "181–184 目标地图存在性检查，237–259 回执重放先于事务，359、381 导入在提交后清理预览。"
    },
    {
      "id": "E",
      "path": "src/renderer/workbench/views/editors/geometry.js",
      "sha256": "de3ee77a620f15fb97eaae51270e09ed23912f0bec7bf380049be673fe8a6ee4",
      "summary": "298 边界编辑只提交 boundaryGrid。"
    },
    {
      "id": "D",
      "path": "src/worker/project/draft-commands.js",
      "sha256": "177180c2e96abeb5bb62d45a6549768d8d61eb03e23687d7a29ceb04e6152892",
      "summary": "293–309、458 部分区域更新共用入口。"
    },
    {
      "id": "X",
      "path": "src/shared/exports/index.js",
      "sha256": "ff1b7d9c57e2ed3bd028838d2d509ad07039d561cb34b8c0209455f7b7530a88",
      "summary": "126 导出 JSON 的 region.prefix 直接取参数 region.prefix。"
    },
    {
      "id": "S",
      "path": "src/worker/project/export-service.js",
      "sha256": "b2bab50dafc81b3777bd1d700afba4bd3de42c39dcf779cec2aee6c0870d4cd6",
      "summary": "55–65 范围和原始 region 分开传入 manifest。"
    },
    {
      "id": "R",
      "path": "src/renderer/commands/registry.js",
      "sha256": "aaf2e26282d2e94cb55e043e291aa42814492fd6968b13569cadbc8aa67d946c",
      "summary": "96–99 只索引 active 书架，113–116 区分地图版本、已发布状态与项目只读。"
    },
    {
      "id": "B",
      "path": "src/renderer/workbench/core/app.js",
      "sha256": "20fe2b2ebd878527682ce11305f8806e9f2e2ecc4f1c6b7e4a3303521abc7e46",
      "summary": "390–396 当前 activateMap 遇到无版本直接返回。"
    },
    {
      "id": "F",
      "path": "src/renderer/workbench/views/editors/properties.js",
      "sha256": "cdcc3efff586ad5b7c72cd2973859be9ac5b9daf39aaad7f8855c799a94e4754",
      "summary": "140–141 区域名称与编号前缀为两个可不同的用户输入。"
    },
    {
      "id": "T",
      "path": "tests/integration/project-draft-service.test.mjs",
      "sha256": "bfc5a77511f6e94a5e5de132bbe347b7f13a97f969ba4cac9542d621d86cc270",
      "summary": "156 既有无回执重试及幂等回归。"
    },
    {
      "id": "H",
      "path": "README.md",
      "sha256": "7aa0e6be1bdc8b6bdc828675d1bb812f825f38bf9f62dfb509dc803e6c0d7f43",
      "summary": "72–76 项目备份与独立复开方式。"
    },
    {
      "id": "STRUCT-ORIG",
      "path": "plan/reviews/20261204-05-增加工具/structure.json",
      "sha256": "2645d8e99ad592ea3e4fa6526b84da25a0f13e983e21b36c0a7a791febae13bb",
      "summary": "原件 E001，第一节标题补“目标与范围”的临时副本通过。W002、W005 对应表格任务，T01–T06 已有状态与 AT 映射。W007 第 53 行已用 ??= [] 明确初始化条件。"
    }
  ],
  "coverage": [
    {
      "id": "1",
      "status": "failed",
      "note": "T02/T03可在T01交接后并行；T01内部编号图遗漏历史隐式依赖。",
      "evidence_ids": [
        "P",
        "N"
      ]
    },
    {
      "id": "2",
      "status": "checked",
      "note": "已有修改路径和验收目标文件可定位，新文件归属明确；导出字段需按F05接线。",
      "evidence_ids": [
        "P",
        "X",
        "S"
      ]
    },
    {
      "id": "3",
      "status": "checked",
      "note": "上游四组优化对应R01–R06；R01补充源名称与前缀不同的例子。",
      "evidence_ids": [
        "P",
        "U",
        "G",
        "F"
      ]
    },
    {
      "id": "4",
      "status": "failed",
      "note": "T02 的事务外存在性检查破坏重试，T01 的近似平行口径对相交线段不成立。",
      "evidence_ids": [
        "P",
        "J",
        "T"
      ]
    },
    {
      "id": "5",
      "status": "checked",
      "note": "可选字段、旧快照、已发布保护、CSV排除及只读限制有可观测判据。",
      "evidence_ids": [
        "P",
        "G"
      ]
    },
    {
      "id": "6",
      "status": "failed",
      "note": "T01–T06与AT01–AT09已有表格映射；测量记录的保留、清空未被承接。",
      "evidence_ids": [
        "P"
      ]
    },
    {
      "id": "7",
      "status": "failed",
      "note": "核查后端历史更新、JSON生成与右键命令作用域；F03、F05、F06给出了修正点。",
      "evidence_ids": [
        "P",
        "E",
        "D",
        "X",
        "S",
        "R",
        "B"
      ]
    },
    {
      "id": "8",
      "status": "failed",
      "note": "应用备份有生成与恢复步骤；项目数据恢复所需原始副本见F08。",
      "evidence_ids": [
        "P",
        "H"
      ]
    },
    {
      "id": "9",
      "status": "checked",
      "note": "仓库规则要求扩大范围或变更验收时说明并获确认。",
      "evidence_ids": [
        "G",
        "C"
      ]
    }
  ],
  "executions": [
    {
      "id": "structure-original",
      "acceptance_ids": [
        "plan-structure"
      ],
      "command": [
        "python3",
        "/Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py",
        "plan/plan-20261204-05-增加工具.md",
        "--repo",
        ".",
        "--json"
      ],
      "cwd": "/Users/solution/v.Vision-Based-Algorithm/map-marker-tool",
      "started_at": "2026-12-04T08:05:01.295044+00:00",
      "finished_at": "2026-12-04T08:05:01.315219+00:00",
      "returncode": 1,
      "outcome": "failed",
      "log_evidence_id": "STRUCT-ORIG",
      "source_unchanged": true
    },
    {
      "id": "structure-heading_normalized",
      "acceptance_ids": [
        "plan-structure"
      ],
      "command": [
        "python3",
        "/Users/ewanwu/.codex/skills/ewan-plan-review/scripts/check_plan_structure.py",
        "/var/folders/_5/z2mdbnvs1xsg0kzr023t_c3h0000gn/T/map-plan-review-91p2fjg0/plan/plan-20261204-05-增加工具.md",
        "--repo",
        ".",
        "--json"
      ],
      "cwd": "/Users/solution/v.Vision-Based-Algorithm/map-marker-tool",
      "started_at": "2026-12-04T08:05:01.315284+00:00",
      "finished_at": "2026-12-04T08:05:01.332577+00:00",
      "returncode": 0,
      "outcome": "passed",
      "log_evidence_id": "STRUCT-ORIG",
      "source_unchanged": true
    }
  ],
  "policy_id": "formal-review",
  "summary": "原件标题未被结构脚本识别（E001）。仅在临时副本第5行补充标题词，校验除此之外的内容与原件逐字相同，副本结构检查通过。W002、W005源于脚本只识别复选框；任务表第24至29行已含状态和验收映射。W007所指第53行已用空值初始化表达式限定。实质审核发现旧式和显式区域接续混用可形成无法排号的隐式循环，T01相关分支须先修；与排号无关的测量、辅助图形和已删除书架工作可并行开展。其余问题可在相应任务实现或发布前修正。",
  "plan": "plan/plan-20261204-05-增加工具.md",
  "issues_found": 9,
  "severity": {
    "critical": 0,
    "high": 1,
    "medium": 7,
    "low": 1
  },
  "issues": [
    {
      "id": "F01",
      "severity": "high",
      "check": "兼容及依赖",
      "location": "plan/plan-20261204-05-增加工具.md:42",
      "problem": "“未设置 continueFromRegionId 的历史 'continue' 区域回退到…previousEnd + 1”，但第41行仅按显式源引用验环。",
      "trigger": "A、B 按序均有架。旧 B 隐式接 A，再把 A 的显式源设为 B。",
      "impact": "两个起号都必须大于对方末号，配置若能保存则无法产生有效编号。",
      "fix": "在 T01 处理显式与旧式混合配置前，将旧 continue 依赖的前一非空区域也纳入编号依赖图。选源和重排共用该判定，保留全旧项目既有输出。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "N"
      ]
    },
    {
      "id": "F02",
      "severity": "medium",
      "check": "事务及重试",
      "location": "plan/plan-20261204-05-增加工具.md:52",
      "problem": "“先清理…后台作业与 session.previews，再通过 context.mutate”且在进入 mutate 前 requireMap。",
      "trigger": "删图已提交而应答丢失，同 mutationId 重试；或首删触发事务回滚。",
      "impact": "前者提前报 NOT_FOUND，收据无法重放；后者地图留下但预览及作业已被清除。",
      "fix": "T02 将地图存在性确认放在 mutate 回调内，事务成功后才清理该地图的会话资源，复用现有重试场景。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "J",
        "T",
        "C"
      ]
    },
    {
      "id": "F03",
      "severity": "medium",
      "check": "兼容及正常入口",
      "location": "plan/plan-20261204-05-增加工具.md:53",
      "problem": "“在 'continue' 时校验必选有效源区域”也作用于无关的局部更新。",
      "trigger": "老项目的 continue 无显式源，用户用边界编辑器只提交 boundaryGrid。",
      "impact": "历史地图能打开，却无法继续原有边界编辑。",
      "fix": "T02 只在新增或显式变更接续规则时强制选源；保留历史继续规则的局部更新。以一个真实边界命令验证。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "E",
        "D"
      ]
    },
    {
      "id": "F04",
      "severity": "medium",
      "check": "正确性与验收",
      "location": "plan/plan-20261204-05-增加工具.md:43",
      "problem": "“<= 0.5° 时返回正交间距…与公垂线段”会把相交的近似平行线段归入平行净距口径。",
      "trigger": "(0,0)–(10,0) 与 (0,−0.02)–(10,+0.02) 夹角约0.229°，交于(5,0)。",
      "impact": "两线并无公垂线。AT04 要求交点和零最短距离，按平行处理会出现错误或含义不明的读数。",
      "fix": "T01 先计算真实相交与有限线段最短距离，将0.5°仅用于近似平行提示，真平行再给净距。用上述交叉线段验证。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "P"
      ]
    },
    {
      "id": "F05",
      "severity": "medium",
      "check": "导出接缝",
      "location": "plan/plan-20261204-05-增加工具.md:54",
      "problem": "“regionJson 计算起止架号 range 时改用 effectivePrefix”只改一处。",
      "trigger": "子区自身前缀与源区前缀不同，如2区接1区，按计划第86行导出区域 JSON。",
      "impact": "range 显示1区，但 buildRegionManifest 独立写入的 region.prefix 仍是2区，消费者读到矛盾的编号前缀。",
      "fix": "T02 调用 buildRegionManifest 时传入只覆盖有效编号前缀的 region 副本，保留自身 name/id，同时断言 region.prefix 与 range。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "X",
        "S"
      ]
    },
    {
      "id": "F06",
      "severity": "medium",
      "check": "命令入口",
      "location": "plan/plan-20261204-05-增加工具.md:77",
      "problem": "“注册 'map.delete'…'shelf.restoreDeleted' / 'shelf.purge'”未界定这些入口的作用对象。",
      "trigger": "套用既有地图可写命令与单架目标时，未导入底图、仅发布地图或已删除行出现。",
      "impact": "命令注册器要求 versionId、拒绝已发布写命令，且单架索引只有 active，AT02/03 的目标会被禁用。",
      "fix": "T05 用右键行 mapId 和项目可写性判定删除地图；已删除行按目标 shelfId 与 deleted 状态判断。测试可写项目含发布版、无版本地图、只读项目及已删除书架。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "R",
        "B"
      ]
    },
    {
      "id": "F07",
      "severity": "medium",
      "check": "验收覆盖",
      "location": "plan/plan-20261204-05-增加工具.md:75",
      "problem": "T05 提供“清除当前测量”，第12行另有“测量记录保留与一键清空”；AT04/05 没有区分当前操作和多条记录。",
      "trigger": "连续固定两个结果或切换测量页签，再点击清除。",
      "impact": "单次测量实现便能通过当前验收，多条记录与清空行为可能遗漏。",
      "fix": "T05 明确至少同地图版本当前分析会话内的已固定记录和清空全部入口；AT04 增加连续测两次再清空，验证修订不变。",
      "evidence_type": "Contradictory",
      "evidence_ids": [
        "P"
      ]
    },
    {
      "id": "F08",
      "severity": "medium",
      "check": "回退",
      "location": "plan/plan-20261204-05-增加工具.md:103",
      "problem": "“按更新前备份恢复”缺少数据备份产生步骤；第100行备份清单只有 .app 和两个版本文件。",
      "trigger": "1.0.4 验收副本写入新源引用、辅助对象或删图后，需要退回1.0.3。",
      "impact": "旧包无法恢复已删除的版本或按新规则解释快照，若没有更新前副本，文中指定的恢复动作无法执行。",
      "fix": "T06 在首次新版本写入前保留一份未修改的项目副本或校验过的原始备份，记录恢复位置；仅这些副本参与破坏性验收，回退后独立复开核对。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "H"
      ]
    },
    {
      "id": "F09",
      "severity": "low",
      "check": "上游口径",
      "location": "plan/plan-20261204-05-增加工具.md:9",
      "problem": "原需求称“延续源区域的区域名称”，计划写成“编号前缀（prefix）”。计划称已经确认，但原始需求未一并反映该澄清。",
      "trigger": "源区域名为文学区，编号前缀为1区。",
      "impact": "仅看上游文字会得到文学区11架或1区11架两种预期，后续验收者可能误解。",
      "fix": "沿用计划已记录的确认口径时，加一个名称与前缀不同的例子，并在配套需求补注已有决定；若实际确认结果不同，仅调整 R01。",
      "evidence_type": "Source Supported",
      "evidence_ids": [
        "P",
        "U",
        "F"
      ]
    }
  ]
}
```
