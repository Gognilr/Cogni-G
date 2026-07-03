# V5.0 功能池任务清单（9 项 · 2026-07-02 立项）

> 对应 [PLAN-实现规格.md](PLAN-实现规格.md)（施工图：每项 DDL/签名/IPC/前端/算法/验收/测试段，拿到即可写代码）。
> **需求背景**：2026-07-02 产品规划定稿，10 项候选采纳 9 项（「专家经验访谈采集器」不做）。产品主线：研发省实验（DOE）→ 追溯可交差（谱系）→ 安全能过审（HAZOP/MOC/合规报告）→ 经验传下去（SOP/诊断）→ 多机不联网协作（协作包）。
> **状态图例**：⬜ 待领 / 🔄 进行中 / ✅ 已完成 / ⏸ 待决策
> **模型分工图例**：🔴 Fable 5（勿降配）/ ⚠ Opus 4.8 及以上 / 无标 = Sonnet 4.6 可承接（原则同 [../V4.0/list.md](../V4.0/list.md)）。
> **协作规则**：本文件是 V5.0 战线**唯一任务状态源**——领项即占位（⬜→🔄），完工即更新（🔄→✅）并在 PLAN-实现规格.md 文末追加完成记录；完工门 = `npm run verify` 全绿。
> **与 V4.0 的关系**：V5-α/γ/δ 波次与 V4.0 无依赖可并行；**V5-2 依赖 V4.0 B5（图谱 diff 纯函数）**；V5-6 建议在 V4.0 C4 后做（提前做则去掉经济行）。**若 V4.0 尚在推进，V4.0 优先**——本池是 V4.0 完成后的下一战线，速赢项（V5-3/V5-8）可用作模型空闲期的填充任务。

---

## 波次 V5-α · 速赢（无依赖，可立即开工）

| ID | 功能 | 落点 | 状态 | 模型 | 人天 |
|----|------|------|------|------|:---:|
| V5-3 | 数据出境合规报告一键导出 | compliance-report-service + page-audit-center 新区块（零新表） | ✅ | Sonnet 4.6 | 1.5 |
| V5-8 | 导入映射模板记忆（DCS/historian 侧） | historian_mapping_templates 表 + historian-import-service + page-data-gateway（对齐 lab_report_templates 既有范式） | ✅ | Sonnet 4.6 | 2 |
| V5-4 | DOE 实验设计工作台 | doe_campaigns/runs 表 + doe-service + page-doe-center（**引擎 /suggest_sampling 已存在，勿重造**） | ✅ | ⚠ Opus 4.8（服务）+ Sonnet 4.6（UI 可跟） | 4 |
| V5-5 | 批次谱系追溯 | batch_genealogy 表 + batch-trace-service + page-case-review 新 Tab（递归 CTE） | ✅ | Sonnet 4.6 | 4 |

## 波次 V5-β · 安全合规线

| ID | 功能 | 落点 | 状态 | 模型 | 人天 |
|----|------|------|------|------|:---:|
| V5-1 | HAZOP 辅助分析 | hazop_studies/rows 表 + hazop-service + page-safety-center Tab-1（图谱×物性库×规则引擎三源预填） | ✅ | ⚠ Opus 4.8（引擎）+ Sonnet 4.6（报告/UI） | 6 |
| V5-2 | MOC 变更管理 | graph_snapshots/moc_requests 表 + moc-service + page-safety-center Tab-2（**依赖 V4.0 B5 diff 纯函数**） | ✅ | ⚠ Opus 4.8 | 5 |
| V5-6 | SOP 生成器 | sop_documents 表 + sop-service + page-case-review（黄金批次→作业指导书；⚠ 三表三列名 BUG-1 教训） | ✅ | Sonnet 4.6 | 3 |

## 波次 V5-γ · 追溯与诊断

| ID | 功能 | 落点 | 状态 | 模型 | 人天 |
|----|------|------|------|------|:---:|
| V5-7 | 异常诊断向导（根因反推） | diagnosis_sessions 表 + diagnosis-service + page-ml-monitor 新 Tab（causal_edges 反向 BFS + CBR，诚实性优先） | ✅ | ⚠ Opus 4.8 | 4 |

## 波次 V5-δ · 多机协作

| ID | 功能 | 落点 | 状态 | 模型 | 人天 |
|----|------|------|------|------|:---:|
| V5-9 | 离线协作包（.cgxpack） | collab_exchange_log 表 + collab-pack-service + page-backup 新区块（sha256+口令 HMAC；冲突语义触碰铁律 #8） | ✅ | 🔴 Fable 5 | 5 |

---

> **V5.0 功能池 9 项已全部 ✅ 闭环（2026-07-03 收官），原始估算合计 ≈34.5 人天，回归基线 551/0/16（16 跳过均为 ml_server 离线段），ML 端零改动。** 第二批（V5-1/2/7/9）串行推进：四项共享骨架文件（db-migrations/ipc-capabilities/preload/app.js/index.html/en.js）、V5-1 与 V5-2 共用新页 page-safety-center，故串行避免互相覆盖；模型分工 V5-1/2/7=Opus 4.8、V5-9=Fable 5（🔴 未降配）；V5-2 已把 V4.0 B5 的 `diffTopology` 抽出纯函数 `diffGraphSets` 供跨快照复用。逐卡完成记录见 [PLAN-实现规格.md](PLAN-实现规格.md) 文末。
