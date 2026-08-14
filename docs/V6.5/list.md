# V6.5 · 种子数据深度与 ML 能力解锁任务清单

> 文档状态：**已激活**（2026-08-14，A0 门 TC65-GATE 已通过）。
>
> **本文件是 V6.5 唯一任务状态源**（见 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md) 的 `current-baseline:active-status` 机器标记）。V6.4 产品可用性与主链路修复已完成并归档；[`../V6.4/list.md`](../V6.4/list.md) 仅作历史实现与外部待证边界来源，不再领项。
>
> 事实来源：[`种子数据现状与补全方案.md`](种子数据现状与补全方案.md)（2026-08-14 对实机活动库 + 源码的只读取证）。本清单只登记任务与完成门，事实与设计写在方案文件里，两边冲突时以方案文件的实测底账为准。
>
> 实施遵守 [`../AI_ENGINEERING_CONTRACT.md`](../AI_ENGINEERING_CONTRACT.md)。本清单不预占迁移号、不虚构测试数量、不自动提交或推送。
>
> 动态版本、迁移 head、门禁计数和耗时的当前值只维护在 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md)；本清单下方完成记录中的数值是不可变证据摘录，不是当前基线，也不得被复制为新的状态事实。
>
> 本战线交付的全部数据均为**演示/测试数据**，标 `SYNTHETIC_DEMO`。数据量做大**不改变**任何现场验收或发布结论：本产品仍**尚不满足生产级发布条件**。

---

## 1. 为什么需要 V6.5

V6.4 收口的是「仓库门全绿但功能是死的」。本轮暴露的是下一层：**功能活了，但没有数据可喂**。

2026-08-14 对实机活动库（`%APPDATA%/工智策/chemical-decision.db`，`user_version=90`）的只读取证结论：

1. **随包种子只有"演示装置跑了半天"的量**。全部生产证据压在 `2026-06-20 08:00–12:30` 这 4.5 小时里：3 个生产批次、1 个稳态窗、106 个 historian 样本、1 条闭环预测、1 条执行反馈。
2. **本机看着"有 350 条任务"是假象**。那 320 条归档任务是 `tools/seeds/rebuild_needle_coke_tasks.py` 在 2026-08-09 02:39:07–02:39:10 **三秒内**灌的，`process_code` 全为 `NULL`，**不随安装包走**，且在所有按工艺过滤的入口里等于不存在。
3. **八个 ML 能力门，五个锁死、两个擦线、一个仅 2/5**（实算见方案文件 §2.3）。其中 DAG 门实测 `0/200` 的根因不是数据不够，而是那 230 条驳回证据挂在 `process_code=NULL` 的任务上被工艺过滤掉了。
4. **`production_ready` 八项恒 false 且与数据量无关**：缺 `ml_readiness_configuration` 配置段、缺 `OOD` 验证记录，两处都是结构缺失不是样本不足。
5. **旧 Python 种子脚本已与 v90 schema 脱节**，`tools/seeds/` 下四个脚本中三个填过的表现在整片为 0（专家经验、脱敏映射、因果边、特征谱系、分群标签、偏差状态、位号映射、质量滞后配对……）。

因此 V6.5 的主题是：**把种子数据从"能演示一次"推进到"像一套连续运行了三年的装置"，并让八个能力门是被真实证据顶上去的，不是被行数堆上去的。**

---

## 2. 四轴状态规则（沿用 V6.4）

| 状态轴 | 含义 | 可用证据 | 不可替代它的证据 | 切线时全局状态 |
|---|---|---|---|---|
| 仓库实现/测试 | 源码、迁移、测试、文档门通过 | exit 0、源码 diff、测试收据 | 方案文字、service 存在、夹具字段名 | 逐项推进 |
| 运行时可达 | Electron 真实编排且页面可完成旅程 | IPC E2E、renderer 实点、`pageErrors=[]` | preload 暴露、直接 require service | 逐项推进 |
| 现场验收 | 真实生产环境、真实批次、独立签字 | 现场证据、负责人签字 | `SYNTHETIC_DEMO`/`TEST_SEED` | `NO_FIELD_CONCLUSION` |
| 发布批准 | 签名产物、SBOM/provenance、完整发布门 | release evidence、Authenticode | 本地 build、未签名包 | No-Go |

状态标记：`⬜` 未开始、`🔄` 实施中、`✅` 该任务声明的仓库门通过、`⏸` 仓外待定、`🚫` 明确禁止。`✅` 不自动改变其他三个状态轴。

**本战线有一条专属红线**：本轮所有产出都落在第一轴。生成 100 万行演示数据，**第三轴仍是 `NO_FIELD_CONCLUSION`**。任何完成记录若出现"数据已达生产充分性""模型已具备生产资格"，即为越轴，直接判红。

**切线时除 A0 外所有任务均为 `⬜`。** 建单期只做了只读调查与文档产出，按共同契约四·2 不占位。

---

## 3. 任务总表

| ID | 状态 | 优先级 | 任务 | 依赖 | 完成门 | 模型建议 |
|---|---|---:|---|---|---|---|
| **A0** | ✅ | P0 | V6.5 激活门与状态源切换 | 负责人明确切线 | TC65-GATE | Opus/Fable |
| **S1** | ⬜ | P0 | 三处种子数据缺陷修复（工艺归属空 / 稳态窗关联空 / 样本分级空） | A0 | TC65-SEED-DEFECT | Opus ⚠ |
| **S2** | ⬜ | P0 | 旧 Python 种子退役，仓内建立唯一生成入口 | S1 | TC65-SEED-ENTRY | Opus ⚠ |
| **S3** | ⬜ | P0 | 三年时序骨架：数据工厂跨度扩展 + 走真实导入链落库 | S2 | TC65-TIMELINE | Opus ⚠ |
| **S4** | ⬜ | P0 | 生产批次 / 稳态窗 / 血缘 / 原料域批量生成 | S3 | TC65-BATCH-CORPUS | Opus ⚠ |
| **S5** | ⬜ | P0 | 任务—建议—反馈—闭环预测业务链生成（跨 12 状态、铺满 3 年） | S4 | TC65-TASK-CHAIN | Opus ⚠ |
| **S6** | ⬜ | P0 | 演示数据隔离不被稀释：一键清除仍彻底、生产模式仍拒绝 | S5 | TC65-DEMO-ISOLATION | Opus ⚠ |
| **S7** | ⬜ | P1 | 八个能力门达标验证（按服务原口径实算，不看行数） | S5 | TC65-CAPABILITY | Opus ⚠ |
| **S8** | ⬜ | P1 | `production_ready` 的两段结构性证据（能力阈值配置 + OOD 验证运行） | S7 | TC65-PROD-READY | Opus ⚠ |
| **S9** | ⬜ | P1 | 基础信息补全（字段语义 4 项 / 图谱节点工艺归属 / 用户角色与授权域 / 位号映射 / 质量滞后配对） | S1 | TC65-BASEINFO | Sonnet ⚠ |
| **S10** | ⬜ | P1 | 空表补全（专家经验 / 脱敏映射 / 因果边 / 特征谱系 / 分群标签 / 预测偏差 / 反哺语料） | S5 | TC65-EMPTY-TABLES | Sonnet ⚠ |
| **S11** | ⬜ | P1 | 经济与审计时间轴（月度价格版本 / 经济核算运行 / 审计跨年双库分布） | S4 | TC65-ECON-AUDIT | Sonnet ⚠ |
| **S12** | ⬜ | P2 | 交付通道：备份三件套产出与现场恢复演练 | S6 + S7 | TC65-DELIVERY | Opus ⚠ |

说明：

- 模型建议列的 `⚠` 表示触及鉴权、IPC 契约、数据库或证据链语义，**必须由具备该边界判断力的模型主导，不得下放给机械编辑代理**。
- **S1 是所有生成任务的硬前置**。三处缺陷不修，S3~S5 生成多少数据，DAG 门和 SOP 门都是 0——这是本轮最容易踩的坑。
- **本清单不预占迁移号。** S1 若需给 `batch_process_windows.steady_state_window_id` 加非空约束、S9 若需给图谱节点补工艺归属约束，实施时必须从 [`../../src/main/migrations/registry.ts`](../../src/main/migrations/registry.ts) **现读实际 head** 再 +1，并优先合包以免版本号碎片化。
- **先红后绿**：S1、S6、S7 各有现成红点（见 §4 各任务规格），必须先跑出失败用例再修。
- **开发阶段无生产数据**：库里全是种子数据，破坏性变更不做存量兼容、回填或双验证过渡。若某条修复以"历史数据/已落库"为由降级，先复核这条前提是否真的不成立。
- 本战线由 ChatGPT 执行、主协调者复核。交付后按"门要守能力不守实现"逐条复核：**断言必须是能力门实算值，不得是表行数**。

---

## 4. 任务规格

### A0 · V6.5 激活门与状态源切换

范围：

1. 负责人明确从 V6.4 切换到 V6.5（或明确二者并行及其边界）。
2. 重新读取切线时的源码、迁移 head、Node/npm/Electron/Python 与工作区状态，不沿用建单期数值。
3. 更新 `AGENTS.md`、`CLAUDE.md`、`docs/CURRENT_BASELINE.md` 的当前战线与 `current-baseline:active-status`，并把 V6.4 标为已归档。
4. 把本表的 `⬜` 固定为切线时的真实状态；把本文件头部的"未激活（建单期）"改为"已激活"。

完成门 TC65-GATE：入口文档、动态基线、本清单与当前源码一致；`npm run test:docs-truth`、`npm run test:doc-links`、`git diff --check` 均 exit 0。

> ⚠ `scripts/docs-truth-check.js` 按 `active-status` 定位活跃清单并断言其章节。切换后本文件即受该门看守，§2 的四轴表、"`✅` 不自动改变其他三个状态轴"、"尚不满足生产级发布条件"、"动态值只维护在 CURRENT_BASELINE"四处声明**不得删改**。

---

### S1 · 三处种子数据缺陷修复

这三处是**结构性缺陷**，不是数据量问题。方案文件 §2.4 有实测证据。

必须实现：

1. **旧任务工艺归属为空**：320 条 `analysis_tasks.process_code IS NULL`（`creator_name='针状焦种子'`）。按"开发阶段无存量兼容"前提，**清除重建**而非回填。同时排查全库还有哪些表存在同类工艺归属缺失（已知 `cp_graph_nodes` 有 32 行为 `NULL`，归 S9）。
2. **稳态窗关联为空**：`batch_process_windows.steady_state_window_id` 允许 `NULL`，`DEMO-NC-PROD-BATCH-002` 的窗即为 `NULL`，导致该窗对分群门与机理门完全不计。修种子写入路径；是否加数据库层约束按 §3 第 3 条现读迁移 head 决定。
3. **样本分级为空**：唯一那条 `execution_feedbacks.sample_class` 是 `NULL`，SOP 包络门因此恒 `0/3`。根因是演示种子直接写表，**没有经过** [`../../src/repositories/recommendation-repository.ts`](../../src/repositories/recommendation-repository.ts) 的 `updateTaskFeedbackSampleClass`（由 `closedLoopService.completeReview()` 调用）。修法是让种子走该路径，不是直接补一个 `'A'` 字面量。

完成门 TC65-SEED-DEFECT（**必须先红**）：

- ① 新库初始化后，`analysis_tasks` 中 `process_code IS NULL` 的行数为 0；
- ② 新库初始化后，`batch_process_windows` 中 `steady_state_window_id IS NULL` 的行数为 0；
- ③ 新库初始化后，每条 `execution_feedbacks` 的 `sample_class` ∈ {A,B,C}，且其值与 `updateTaskFeedbackSampleClass` 的分级规则一致（用例须构造 A/B/C 三种驳回比例各验一次，不是只验一条 A）；
- ④ 修复前对照：①②③在改动前必须能跑出红态，红态数字须写进完成记录。

---

### S2 · 旧 Python 种子退役，仓内建立唯一生成入口

必须实现：

1. `tools/seeds/` 下四个脚本（`rebuild_needle_coke_tasks.py`、`rebuild_ml_import_center.py`、`rebuild_experience_lab_desens.py`、`rebuild_perf_report_actuals.py`）与 v90 schema 已脱节，且直接写库绕过全部服务层不变量（哈希规范化、枚举归一、证据快照事务、样本分级）。**加废弃声明并交出 `git rm` 清单**，不由本轮直接删文件。
2. 新生成入口落在 **`src/tools/seed-factory/`**，TypeScript，随主工程 `tsc` 编译到 `dist/tools/`，`electron-builder` 的 `files` 已排除 `dist/tools`，**不进安装包**。参照 [`../../src/tools/data-factory/cli.ts`](../../src/tools/data-factory/cli.ts) 的既有形态。
3. **必须以 `electron --no-sandbox dist/tools/seed-factory/cli.js` 方式运行**，走真实 service/repository 层。理由：批次确认要触发 V6.4 D1 的证据快照事务、谱系写入要过 V6.4 B3 的枚举约束、哈希要走唯一规范化入口。裸 Node 直连 sqlite 会绕过全部这些不变量——这是旧 Python 脚本的原罪，不得复制。
4. CLI 参数至少含：`--scenario`、`--span-days`、`--seed`（PRNG 种子，保证可复现）、`--dry-run`。

完成门 TC65-SEED-ENTRY：`npm run build` exit 0；生成器以同一 `--seed` 连跑两次，产出的能力门实算值与关键表行数完全一致（可复现性）；`--dry-run` 不写库；`tools/seeds/` 四脚本均带废弃声明且 `git rm` 清单已交出。

---

### S3 · 三年时序骨架

必须实现：

1. [`../../src/tools/data-factory/scenarios/needle-coke.json`](../../src/tools/data-factory/scenarios/needle-coke.json) 现为 `span_days: 10`、`cycle_hours: 24`、`sample_interval_min: 30`。扩展到覆盖 **2023-09-01 ~ 2026-08-31（约 1095 天）**。`epoch` 同步前移。
2. 扩展跨度**不得**通过改 `dataset-registry.json` 里已冻结的 `expected_dataset_sha256` 来"顺过去"——那三个数据集是 TC-NEEDLE-COKE 等既有夹具的真值锚点。**新增一个 `dataset_id`（如 `needle-coke-3y`）**，老锚点原样保留。
3. 生成的 DCS 宽表与化验单**走应用真实导入链落库**（历史数据导入 → 位号映射 → 稳态识别），不得由生成器直接 `INSERT INTO historian_samples`。
4. 时间锚必须是壁钟/UTC 口径一致的——V6.4 R5 刚收口 `historian_samples.sampled_at` 的混存问题，本轮 5 万行是该修复的第一次规模化检验，**不得引入第二套口径**。

完成门 TC65-TIMELINE：`historian_samples` ≥ 50,000 行且 `sampled_at` 最小/最大跨度 ≥ 1000 天；全部行的时间口径单一（用 R5 收口时的判据复验）；老三个数据集的 `expected_dataset_sha256` 未被改动。

---

### S4 · 生产批次 / 稳态窗 / 血缘 / 原料域

目标量与依据见方案文件 §3.2。要点：

1. **批次不能全是 A 级**。需保留约 10% 的 `C`/`draft`/异常批，否则质量门、负样本、数据病理识别全部失去对照。
2. **稳态窗 `window_type` 至少三类**（如 `steady`/`ramp`/`upset`），因为 `operating_domain_count` 直接由它去重得出。全是 `steady` 等于工况域覆盖恒为 1。
3. **原料牌号至少 3 个**（现只有 `FCC-SLURRY` 一个），否则 `raw_material_domain_count` 恒为 1，原料域门永远过不了。
4. 批次确认必须走服务层事务，让 V6.4 D1 的权威证据快照自动生成——`production_evidence_snapshots` 现在只有 2 行，规模化后应与确认批次数同量级。

完成门 TC65-BATCH-CORPUS：`production_batches` 中 `status='confirmed' AND data_quality_grade IN ('A','B')` ≥ 1000；去重稳态窗 ≥ 1500 且 `window_type` 去重 ≥ 3；`material_lots.material_code` 去重 ≥ 3；每个已准入批次都有对应的 `data_lineage_records`（`SOURCE_LINEAGE_MISSING` 阻塞计数为 0）与权威证据快照。

---

### S5 · 任务—建议—反馈—闭环预测业务链

必须实现：

1. `analysis_tasks` ≥ 450，**均匀分布在 12 个生命周期状态上**，且 `created_at` 铺满三年——不是像现在这样 323 条全部落在同一天。
2. `recommendations` 的驳回证据要**绑真实批次**：DAG 门按 `batch:<production_batch_id>` 去重，挂在 `legacy-task:` 上的证据独立性存疑。去重后有效事件 ≥ 300。
3. `execution_feedbacks` ≥ 300，经 `completeReview()` 得出 A/B/C 分级，其中 **A 类覆盖 ≥ 50 个已准入批次**。
4. `prediction_observations` ≥ 800 条闭环（同时有 `predicted_lower`/`predicted_upper`/`actual_value`），覆盖多个目标字段与多个时间分箱，让 TrustScore 的偏差曲线有形状而不是一个点。

完成门 TC65-TASK-CHAIN：上述四项计数达标；`analysis_tasks` 按月分组后，连续 36 个月中有任务的月份 ≥ 30；`deriveDagEvidenceSummary(db,'needle_coke')` 的 `independent_batch_count` ≥ 100（不是 0，也不是全靠 `legacy-task:` 撑起来的）。

---

### S6 · 演示数据隔离不被稀释

数据量放大 300 倍后，两条既有安全边界必须仍然成立：

1. **一键清除仍彻底**：`demoDataService` 的清除路径当前按演示标记删行。新增的 5 万行时序、1000 个批次、450 个任务**必须全部带上同一套演示标记**（`pack_id` / `data_origin='SYNTHETIC_DEMO'` / `task_source`），否则清除后残留一片孤儿数据，比不清更糟。
2. **生产模式仍拒绝**：`assertDemoSeedAllowed` 是唯一的门。生成器是新的调用方，**必须同样受该门约束**，不得因为"它是开发工具"就绕过去。

完成门 TC65-DEMO-ISOLATION（**必须先红**）：

- ① 生成全量数据后调用清除，复核统计全 0，且**跨表孤儿检查**为 0（不能只查演示表自己）；
- ② 在生产运行模式下调用生成器，必须被 `assertDemoSeedAllowed` 拒绝并给出原因码；
- ③ ①②在生成器接入该门之前必须能跑出红态。

---

### S7 · 八个能力门达标验证

**这是本战线的核心验收门，也是最容易造假的一环。**

必须实现：验证用例按 [`../../src/services/ml-readiness-service.ts`](../../src/services/ml-readiness-service.ts) 的原口径调用 `mlReadinessService.getAll('needle_coke', <model_registry_id>)`，逐项断言 `runnable`。

| 能力 | 度量 | 最低线 | 建单期实测 | 目标 |
|---|---|---:|---:|---|
| ML 模型训练 | `effective_training_rows` | 5 | **2** | ≥ 1000 |
| 机理发现 SINDy | `ordered_sequence_points` | 100 | **57** | ≥ 20000 |
| 工况自动分群 | `deduplicated_window_rows` | 300 | **1** | ≥ 1500 |
| DAG 因果拓扑 | `structured_causal_events` | 200 | **0** | ≥ 300 |
| TrustScore | `closed_loop_prediction_events` | 1 | **1** | ≥ 800 |
| SOP 工艺包络 | `a_class_feedback_facts` | 3 | **0** | ≥ 50 |
| 模型正式资格 | `immutable_readiness_snapshots` | 1 | **1** | ≥ 1 |
| 反哺语料导出 | `approved_corpus_events` | 3 | **2** | ≥ 30 |

完成门 TC65-CAPABILITY（**必须先红**）：

- ① 八项 `runnable` 全部为 `true`，且断言的是 `mlReadinessService` 返回的 `effective_sample_count`，**不是任何一张表的 `COUNT(*)`**；
- ② `quality_blockers` 中 `SOURCE_LINEAGE_MISSING`、`VERIFIED_LABEL_MISSING`、`STEADY_WINDOW_MISSING`、`CONFIRMED_BATCH_MISSING` 计数均为 0；
- ③ 改动前的红态数字（上表"建单期实测"列）必须由用例实跑复现一次并写进完成记录；
- ④ **反例**：把 `production_batches` 的 `data_quality_grade` 全改成 `C` 后，八项必须重新变红——证明门是被准入证据顶上去的，不是被行数顶上去的。

---

### S8 · `production_ready` 的两段结构性证据

建单期实测：八项 `production_ready` 全为 `false`，且**与数据量无关**。两个根因：

1. `model_qualifications.validation_metrics_json` 里没有 `ml_readiness_configuration` 段 → `loadThresholds()` 恒返回 `null` → 恒报 `PRODUCTION_THRESHOLD_CONFIGURATION_MISSING`。
2. `model_validation_runs` 只有 `TIME_HOLDOUT`，没有 `validation_type='OOD'` 的行 → 恒报 `OOD_EVIDENCE_MISSING`。

必须实现：补齐这两段证据，使 `production_ready` 在演示数据上可转真。**同时必须保住语义**：`ml_readiness_configuration` 是"按 process_code + model/schema/version + capability 冻结的配置"，不是全工艺常量；写入的阈值必须来自可复核的配置动作，不得由生成器凭空塞一组刚好能过的数字。

完成门 TC65-PROD-READY：至少一项能力的 `production_ready` 为 `true`，且其 `evidence_snapshot_id` 非空、可复算；**反例**：把 `max_ood_rate` 调到低于实测 OOD 率后必须重新变红（`OOD_RATE_EXCEEDED`）；删除 `ml_readiness_configuration` 段后必须重新变红（`PRODUCTION_THRESHOLD_CONFIGURATION_MISSING`）。

> ⚠ 越轴红线：本任务让 `production_ready` 在**演示数据**上转真，仅证明该判定链路是活的。它**不构成**任何现场或发布结论，第三轴仍为 `NO_FIELD_CONCLUSION`。完成记录必须写这句。

---

### S9 · 基础信息补全

| 项 | 建单期实测 | 目标 |
|---|---|---|
| `field_dictionary` 语义 | 4 条仍 `quantity_kind='UNKNOWN'` + `mapping_status='DRAFT'`（`rm_fuel_gas_heat_value`、`prod_needle_coke_cte`、`prod_needle_coke_crystallite_size`、`prod_light_hc_distillation`） | 全部补齐 |
| `cp_graph_nodes` 工艺归属 | 50 行中 **32 行 `process_code` 为 NULL** | 归属明确或清理 |
| 用户与授权 | 3 个账号**全是 admin**，`user_access_scopes` 0 行 | 补工艺工程师/操作员/质检员角色 + 授权域 |
| `historian_tag_mappings` | 0 | 覆盖全部字段的位号映射 |
| `quality_lag_configs` / `label_pairings` | 0 / 0 | 质量滞后配对可演示 |
| `operation_cycles` / `cycle_features` | 0 / 0 | 与 `cycle_type_defs`（13 条）配套 |
| `source_profiles` 及映射三表 | 全 0 | 数据源画像可演示 |
| `model_configs` | 0 | 至少一个本地模型配置 |

注：`field_dictionary` 语义补齐必须经 `industrialSemanticService.recordSeedRevision()` 登记修订（V6.2 G2 的 `TC62-SEM-019` 就是因为种子直接 `UPDATE` 而判红的），不得直接 `UPDATE`。

完成门 TC65-BASEINFO：上表各项达标；`quantity_kind='UNKNOWN'` 与 `mapping_status='DRAFT'` 行数为 0 且 `field_semantic_revisions` 有对应登记；三个非 admin 角色各自登录后可见的功能集与 `user_access_scopes` 一致。

---

### S10 · 空表补全

`expert_experiences`（专家经验中心全空）、`task_field_mappings`（脱敏映射全空，重识别检查报"暂无脱敏映射记录"）、`causal_edges`、`feature_lineage`、`cp_cluster_labels`、`pred_bias_state`、`ml_prediction_results`、`ml_pool_samples`、`distillation_corpus`（现 2 条）。

要点：这些表不是孤立填数就行——`cp_cluster_labels` 应由分群能力在 S4 的窗口上真跑产出，`pred_bias_state` 应由 S5 的闭环回录统计得出，`feature_lineage` 应与真实训练消费对应。**能由能力真跑出来的，不要手填**；确实只能种子化的（专家经验、脱敏映射），标 `SYNTHETIC_DEMO`。

完成门 TC65-EMPTY-TABLES：各表非空；且由能力产出的三张表（分群标签 / 预测偏差 / 特征谱系）必须能指出其上游产出动作，完成记录写清哪几张是真跑出来的、哪几张是种子化的。

---

### S11 · 经济与审计时间轴

1. **价格曲线**：`econ_prices` 现为单版 8 条，表只有 `book_id/item_code/unit_price/unit` 四列，**无时间维**。

   > **负责人 2026-08-14 裁定：给 `econ_prices` 加时间列，走迁移。** 不采用"多账套模拟时间"的绕法——那会把时间语义塞进账套名，账套本身的语义（不同定价口径）就没了。
   >
   > 实施要点：①迁移号从 [`../../src/main/migrations/registry.ts`](../../src/main/migrations/registry.ts) **现读实际 head** 再 +1；②主键形状会变（现在按 `book_id+item_code` 唯一，加时间列后要按生效期区分），**这是承载位置变更，必须先查清下游还有谁按老形状读**（经济计算、盈亏平衡、放大评估、批次核算至少四条链路）；③迁移不得依赖后期 ALTER 追加的可选列，先 `PRAGMA` 探列；④新迁移必须登记进 `LATEST_PACK_ARTIFACTS`；⑤补 36 期月度版本，让经济复盘/盈亏平衡/放大评估有价格波动可看。
2. **经济核算运行**：`economic_calculation_runs`、`batch_economic_results`、`econ_calc_snapshots` 均为 0——经济能力整段没有历史结果。应由 S4 的批次触发真实核算产出。
3. **审计跨年，但必须按归档规则分布**：`archive-maintenance-service` 会把 **90 天前**的 `audit_logs` 搬到归档库并从主库删除。因此正确目标不是"主库 5000 条跨 3 年"（那批数据一次维护就没了），而是：**主库近 90 天有量 + 归档库 `archived_audit_logs` 承载三年存量**。归档库现在两张表都是 0 行。

完成门 TC65-ECON-AUDIT：`econ_prices` 版本数 ≥ 36 且经济计算能取到对应期价格；`economic_calculation_runs` 非空且可追溯到具体批次；主库 `audit_logs` 全部落在近 90 天内、归档库 `archived_audit_logs` 跨度 ≥ 1000 天；**跑一次归档维护后两库计数变化符合预期**（不是跑完主库被清空）。

---

### S12 · 交付通道

按既定 B 路线（安装包保持干净 + App 内「恢复数据」），不把库塞进安装包。

要点：备份产出 `.cdbenc`（主库）+ `.archive.cdbenc`（归档库）+ `.mlbak`（ML 模型）**三个都是必需成员**，缺一即拒绝恢复并整体回滚——S11 让归档库首次真正有内容，这条链路要重新验一遍。

完成门 TC65-DELIVERY：全量数据下产出三件套；在干净目标机（或干净 userData）恢复后，八项能力门实算值与源机一致；`ml/models` 目录在打包前已清理（`.mlbak` 读的是目录本身，`files` 过滤对它无效）。

---

## 5. 实施纪律（本战线专属）

1. **先红后绿**：S1、S6、S7、S8 的完成门都写了反例。**红态数字必须实跑记录**，不得从本文件抄。
2. **门守能力不守实现**：S7 断言 `mlReadinessService` 的返回值，不断言表行数。任何"把 `COUNT(*)` 写进断言"的写法一律判红重做。
3. **不得为过门调阈值**：`capability-gate-contract.ts` 的 `runnableMinimum` 是现有算法入口下限，**不是本轮可调参数**。数据补不上去就是补不上去，不许改门。
4. **不得绕服务层写库**：生成器一律走 service/repository。旧 Python 脚本的教训是绕过去之后，哈希、枚举、证据快照、样本分级四类不变量全部失守，表面有数据、能力门实测为 0。
5. **越轴红线**：所有产出标 `SYNTHETIC_DEMO`。完成记录不得出现"生产充分""现场可用""模型可上线"。
6. **不预占迁移号**：需要迁移时现读 `registry.ts` 的实际 head 再 +1，优先合包。
7. **Git 由用户自行处理**：不自动 commit/push。
8. **验证分级**：数据生成器与文档改动按共同契约五的分级执行；触及数据库约束、鉴权、证据链的（S1/S6/S8）必须跑完整门，且**退出码单独落盘后回读**，不用管道判定成败。

---

## 6. 立项完成记录

（A0 通过后按任务逐条追加。每条须含：范围、根因、落地、**实测门与退出码**、剔除范围、越轴声明。）
