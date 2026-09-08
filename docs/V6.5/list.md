# V6.5 · 种子数据深度与 ML 能力解锁任务清单

> 文档状态：**已归档**（2026-09-07，随 V6.6 切线）。2026-08-14 激活，A0 门 TC65-GATE 曾通过。
>
> **本文件不再是任务状态源，不再领项。** 当前唯一活跃任务状态源为 [`../V6.6/list.md`](../V6.6/list.md)（见 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md) 的 `current-baseline:active-status` 机器标记）。本文件仅作历史实现与外部待证边界来源：表内 `✅` 是各任务自身完成门在当时的证据，归档不改写；第三轴 `NO_FIELD_CONCLUSION` 与第四轴 No-Go 原样继承，不因归档而变。**未完项 R39 / R47 / R50 / G1 / G2 已原编号承接进 V6.6**，本战线不得重新激活。
>
> V6.4 产品可用性与主链路修复已完成并归档；[`../V6.4/list.md`](../V6.4/list.md) 仅作历史实现与外部待证边界来源，不再领项。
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
| **S1** | ✅ | P0 | 三处种子数据缺陷修复（工艺归属空 / 稳态窗关联空 / 样本分级空） | A0 | TC65-SEED-DEFECT | Opus ⚠ |
| **S2** | ✅ | P0 | 旧 Python 种子退役，仓内建立唯一生成入口 | S1 | TC65-SEED-ENTRY | Opus ⚠ |
| **S3** | ✅ | P0 | 三年时序骨架：数据工厂跨度扩展 + 走真实导入链落库 | S2 | TC65-TIMELINE | Opus ⚠ |
| **S4** | ✅ | P0 | 生产批次 / 稳态窗 / 血缘 / 原料域批量生成 | S3 | TC65-BATCH-CORPUS | Opus ⚠ |
| **S5** | ✅ | P0 | 任务—建议—反馈—闭环预测业务链生成（跨 12 状态、铺满 3 年） | S4 | TC65-TASK-CHAIN | Opus ⚠ |
| **S6** | ✅ | P0 | 演示数据隔离不被稀释：一键清除仍彻底、生产模式仍拒绝 | S5 | TC65-DEMO-ISOLATION | Opus ⚠ |
| **S7** | ✅ | P1 | 八个能力门达标验证（按服务原口径实算，不看行数） | S5 | TC65-CAPABILITY | Opus ⚠ |
| **S8** | ✅ | P1 | `production_ready` 的两段结构性证据（能力阈值配置 + OOD 验证运行） | S7 | TC65-PROD-READY | Opus ⚠ |
| **S9** | ✅ | P1 | 基础信息补全（字段语义 4 项 / 图谱节点工艺归属 / 用户角色与授权域 / 位号映射 / 质量滞后配对） | S1 | TC65-BASEINFO | Sonnet ⚠ |
| **S10** | ✅ | P1 | 空表补全（专家经验 / 脱敏映射 / 因果边 / 特征谱系 / 分群标签 / 预测偏差 / 反哺语料） | S5 | TC65-EMPTY-TABLES | Sonnet ⚠ |
| **S11** | ✅ | P1 | 经济与审计时间轴（月度价格版本 / 经济核算运行 / 审计跨年双库分布） | S4 | TC65-ECON-AUDIT | Sonnet ⚠ |
| **S12** | ✅ | P2 | 交付通道：备份三件套产出与现场恢复演练 | S6 + S7 | TC65-DELIVERY | Opus ⚠ |
| **R0** | ✅ | P0 | 主协调者复核修正：七门接链 + v91 RENAME 补 `legacy_alter_table` + S7 门 ④ 死变量转真断言 | S12 | TC65-REVIEW-FIX | Opus ⚠ |
| **R1** | ✅ | P0 | DAG 证据时间轴坍缩：502 个事件挤在 `0.002` 天，服务已报 `TIME_SPAN_INSUFFICIENT` | R0 | TC65-DAG-TIMESPAN | Opus ⚠ |
| **R2** | ✅ | P1 | 准入批次上工况域只有 2 类（第三种窗型全落在 C 级批次），S3 门用表级 SQL 绕过 | R0 | TC65-DOMAIN-REAL | Opus ⚠ |
| **R3** | ✅ | P1 | `trust_score` 表行数 800 / 服务实算 720，S3 门断的是 `COUNT(*)` 不是能力值 | R0 | TC65-ASSERT-TARGET | Opus ⚠ |
| **R4** | ✅ | P1 | S10 产物归桶失真：`cp_cluster_labels` / `causal_edges` 是直接 INSERT 却列为能力产出 | R0 | TC65-PRODUCT-ORIGIN | Sonnet ⚠ |
| **R5** | ✅ | P2 | 披露补正：readiness 阈值来源变更、配对算法改动、4% 落库缺口 | R0 | TC65-DISCLOSURE | Sonnet |
| **R6** | ✅ | P0 | 产出现场可用库与备份三件套（`--db-path` 真实生成，非临时目录） | R1~R4 | TC65-FIELD-ARTIFACT | Opus ⚠ |
| **R7** | ✅ | P0 | 交付库五个账号的密码哈希是占位串，登录页无路可走 | R6 | TC65-FIELD-LOGIN | Opus ⚠ |
| **R8** | ✅ | P0 | 就绪度卡片不传 `model_registry_id`，`production_ready` 在产品界面上永不可达 | R6 | TC65-READINESS-REACH | Opus ⚠ |
| **R9** | ✅ | P1 | 任务编码的日期前缀取生成日，与自身创建时间自相矛盾 | R6 | TC65-CODE-DATE | Sonnet ⚠ |
| **R10** | ✅ | P1 | 驾驶舱在三年库上的首屏填充状态未取得可靠证据（待查，非已判缺陷） | R6 | TC65-DASHBOARD-LOAD | Opus ⚠ |
| **R11** | ✅ | P2 | 主协调者复核修正：登记查询失败被改写成"尚无已发布模型" + `red-r8` 失效标注 + 孤儿脚本清理 | R10 | TC65-REGISTRY-FAULT | Opus ⚠ |
| **R12** | ✅ | P1 | 交付库经营卡片恒亮「缺价/绑定」：活动账套只覆盖 3 个 `v65_*` 项，6 个内置 `demo_*` 项无价 | R6 | TC65-ECON-PRICE-COVER | Sonnet ⚠ |
| **R13** | ✅ | P2 | 「待确认草稿规则（驳回沉淀）」在三年库里恒为 0，驳回沉淀链路没有任何合成产物 | R6 | TC65-REJECTION-SEDIMENT | Sonnet ⚠ |
| **R14** | ✅ | P1 | 主协调者第四轮复核修正：`decision_at` 渲染层可伪造 + R12/R13 孤儿门 + 血缘写在可编辑描述里 | R13 | TC65-DECISION-PROVENANCE | Opus ⚠ |
| **R15** | ✅ | P2 | R13 的唯一草稿指向 `v65_rejection_sediment_anchor`（不在 `field_dictionary`）；三年语料 909 条建议只有一个 target/direction | R14 | TC65-CORPUS-DIVERSITY | Sonnet ⚠ |
| **R16** | ✅ | P2 | 交付库 36 条任务 / 30 个批次日期在生成日之后（最大 `2026-08-30`），与"积累多年的数据"冲突 | R14 | TC65-NO-FUTURE-DATA | Sonnet |
| **R17** | ✅ | P1 | 主协调者第五轮复核修正：「一键清除演示数据」在交付规模下抛异常 + 沉淀草稿不在清除边界内 + V6.5 重门（heavy / R6 工件）不在 `verify` 链内 | R16 | TC65-DEMO-SCALE / TC65-DEMO-DRAFT-BOUNDARY | Opus ⚠ |
| **R18** | ✅ | P2 | 草稿规则描述里的聚合数字是触发瞬间快照（写「14 条 / 64%」，实际 509 条 / 79.6%），且 9 条来源中 5 条来自内置演示种子而非三年语料 | R17 | TC65-DRAFT-EVIDENCE-FRESH | Sonnet ⚠ |
| **R19** | ✅ | P2 | 三年语料四个建议目标方向全为 `increase`，`decrease` 为 0——目标铺开了，方向没有 | R17 | TC65-DIRECTION-DIVERSITY | Sonnet |
| **R20** | ✅ | P2 | `TC65-R18-R19` 的反例另起进程读另一份副本，分辨不出「实时聚合」与「开库算一次就冻住」（已实测：加进程级缓存后该门仍 GREEN） | R19 | TC65-EVIDENCE-LIVENESS | Sonnet ⚠ |
| **R21** | ✅ | P3 | 规则中心证据面板把实时数字与冻结来源数并排且均无标注，方向与目标渲染成裸枚举/裸字段码（同一弹窗内另一行是走解析的） | R19 | TC65-EVIDENCE-PANEL | Haiku |
| **R23** | ✅ | **P1** | `production_evidence_snapshots` 2190/2190 全为 `BLOCKED`——「携证据决策收据」在整个交付物上从未走通过一次 | R19 | TC65-EVIDENCE-CHAIN-REAL | Opus ⚠ |
| **R22** | ✅ | P2 | 三年语料的班次/操作者/创建者/决策者/供应商全是单值，四个 operator 账号零数据——角色与 ACL 有授权无数据 | R19 | TC65-ORG-DIVERSITY | Sonnet ⚠ |
| **R25** | ✅ | P2 | `workflow_action_logs` 只有生成时刻（900 行挤在 9 秒），其关联建议却铺满三年——「业务标识没跟着业务时间走」第三次复现 | R19 | TC65-WORKFLOW-BUSINESS-TIME | Sonnet ⚠ |
| **R24** | ✅ | P2 | `data_quality_assessments` 三列评分恒为满分（8768 行），质量门与训练准入分级从未被真实区分 | R19 | TC65-QUALITY-VARIANCE | Sonnet ⚠ |
| **R26** | ✅ | P2 | 退化面扫描器固化成门 + 显式豁免清单；归档审计三年仅 36 行（门只查跨度未查密度）——**本战线的收口条件** | R22~R25 | TC65-DEGENERACY-SCAN | Opus ⚠ |
| **R27** | ✅ | **P1** | R19 把建议目标铺开后，`unit` / 建议范围 / 执行值仍写死为温度的：200 条压力建议显示「升高到 498~502 ℃」，字典单位是 MPa、实际量程 0.141~0.275 | R19/R26 | TC65-RECOMMENDATION-UNIT-COHERENCE | Sonnet ⚠ |
| **R28** | ✅ | **P1** | R26 交付的不是扫描器而是 6 条硬编码检查：对第六轮退化库只报 5 条、R22~R25 一条报不出；对新库 109 条残余常量覆盖 0 条——**收口条件仍不存在** | R26 | TC65-DEGENERACY-SCAN-COVERAGE | Opus ⚠ |
| **R29** | ✅ | P2 | 「只修被点名的那一列」三处实例：`material_lots.quantity` 恒 1800（与已修的 supplier_id 同一行）、`causal_edges.p_value/sample_count` 恒 0.01/300（同表 parent 已修） | R26 | TC65-ADJACENT-COLUMN-COHERENCE | Sonnet |
| **R30** | ✅ | P2 | 四处新「有机制无数据」：映射档案全 `LEGACY_UNSCOPED`、9954 条质量事件零处理、303 条反馈标 COMPLETE 但实测载荷全 NULL、建议证据 JSON 全 NULL | R22 | TC65-MECHANISM-HAS-DATA | Sonnet ⚠ |
| **R31** | ✅ | P3 | R22~R25 的四个 npm 脚本不在任何链上（R6 直接 spawn 文件），`v65-delivery-routing.js` 未断言 R6 内部子门存在——删掉任一 spawn 无人发现 | R26 | TC65-SUBGATE-ROUTING | Haiku |
| **R32** | ✅ | **P1** | **完整 `npm run verify` 实测 exit `1`**（本轮交付方明确未跑）。阻断者 `test-exit-code-census.js` 匹配字面量 `app.exit(`，而新门绑的是 `electronApp` —— 实测这两个门断言失败时确实 exit `1`，是普查器守实现不守能力 | R23/R24 | TC65-EXIT-CENSUS-CAPABILITY | Sonnet ⚠ |
| **R33** | ✅ | **P1** | 训练写数据池与工件清单重新签名之间有窗口，训练一失败 `data_pool.json` 与 trust manifest 就永久对不上——ML 侧车下次冷启动必然预热失败且自愈不了；失败态下 `/health` 仍报 `status:"ok"`，业务端点直接断连（`ERR_EMPTY_RESPONSE`，无原因码） | R30 | TC65-ML-ARTIFACT-WINDOW | Opus ⚠ |
| **R34** | ✅ | P2 | 建议的 `action_direction` 从未与「提出时刻的权威当前值」对过账（R27 只证到单位与量程）；存量 900 条现在**复算不了**——提出时刻的当前值没有留存 | R30 | TC65-DIRECTION-VS-CURRENT-VALUE | Sonnet |
| **R35** | ✅ | P2 | 数据源发散：应用实际读的活动库与八轮门禁跑的交付语料是两个不相干的库；本机另有 5 份历史副本、2 个游离 userData 目录和 29 份陈旧备份，任何一次误开都会得到"功能都在、数据不对"的假象 | R30 | 实测清点（见记录） | Opus ⚠ |
| **R36** | ✅ | P2 | 安装包装完是空库——只能走「装→启→关→恢复备份→重启」四步，且备份三件套缺一即整体拒绝；功能测试包因此从来不是"装完即可测" | R35 | 打包产物端到端实跑 | Opus ⚠ |
| **R37** | ✅ | P3 | 已按方案 ① 收口：`LIFECYCLE_STATES` 剔除瞬时态 `calling_model`，全谱覆盖由 12 态收窄为 11 态（450 条闭环任务，`calling_model` 计数 0），看门狗首启不再全量回拨；门已接进 `test:v65-light` 常规链 | R36 | TC65-R37-TRANSIENT-STATE | Sonnet |
| **R38** | ✅ | P3 | 打包态 `[A1] 未能从 package.json 读到 build.appId`，`setAppUserModelId` 被跳过（任务栏图标可能归错应用）；`build.appId` 在 package.json 里确实存在，说明打包态的读取路径不对 | R36 | TC64-A1（并入既有产品身份门） | Sonnet |
| **R39** | 🔄 | P3 | `test:v62-g1-characterization-online` 是**不在任何链上的孤儿门且早已是红的**：golden 冻结于 2026-08-01；当前不仅缺少 `supplement_evidence`/`abstain_reasons`/`applicability_domain`/`uncertainty_decision` 等键，数值、OOD 结果与远离/缺失输入分支也发生语义漂移，禁止盲目刷新 golden | R33 | TC65-R39-G1-ONLINE | Opus ⚠ |
| **R40** | ✅ | P3 | 已将针状焦演示经济链切换到六条真实数量字段：进料、燃料气、外购电、蒸汽、针状焦产量、轻烃产量；绑定保持 quantity/direct，三张任务事实表分别使用正确的数值列，旧强度量不再作为数量计价 | R37 | TC65-R40-ECON-QUANTITY | Opus ⚠ |
| **R41** | ✅ | **P1** | R34 的单字段回填顶掉了 R23「整窗落表」守卫，导致 36 个证据候选里 23 个只带一个非 MV 目标字段去发布 → MV 维 `NON_MV` → v2 快照 `QUALIFIED` 由 35 掉到 12，决策中心「待决策+带动作包」同步缩三分之二 | R34/R37 | TC65-R41-EVIDENCE-MV-COVERAGE | Opus ⚠ |
| **R42** | ✅ | P3 | 已拆开三套「BLOCKED」语义：内容裁决继续使用 `evidence_status='BLOCKED'`，发布拒绝结果改为 `REJECTED` 且不落库，v1 遗留生命周期统一进入 `LEGACY_V1` 第五态；v95 已完成存量状态归一化并同步触发器约束 | R41 | TC65-R42-BLOCKED-SEMS | Sonnet |
| **R43** | ✅ | P3 | 已在 v94 增加 `blocked_reason_code` 与 `blocked_dims` 只读投影，兼容 v1 顶层与 v2 `consumer_refs.evidence_gate` 原因路径；v2 发布写入同步投影，哈希与六维投影契约不变 | R41 | TC65-R43-BLOCKED-CAUSE | Sonnet |
| **R44** | ✅ | **P1** | 「一键清除演示数据」在任何带六层任务事实的库上都会 `FOREIGN KEY constraint failed`：`task_device_areas`/`task_process_stages`/`task_process_units`/`task_process_metric_values` 四张既无 `pack_id` 列、外键又是 `NO ACTION` 无级联，且从来不在清理清单里 | R41 | TC65-DEMO-ISOLATION（S6） | Opus ⚠ |
| **R45** | ✅ | P2 | `aleatoric_uncertainty` 会算出**负数**（G1 在线基线实测 `-0.0027`）：`training.py` 里它只夹上界 `min(1.0,…)`，而紧邻的 `epistemic` 两端都夹——不对称即漏写；分位数交叉（q90 < q10）时裸差值为负，且负宽度会与正常项互相抵消，伪装成「零噪声」 | R39 | TC65-R45-UNCERTAINTY-BOUNDS | Opus ⚠ |
| **R46** | ✅ | **P1** | **H5 自适应不确定性校准从未真正生成过**：`build_adaptive_calibration()` 写成 `list(y_values or [])`，而调用方传的是 numpy 数组——`array or []` 触发 `__bool__` 必抛 `ValueError: truth value of an array ... is ambiguous`，异常被调用点 `except` 吞成 `ADAPTIVE_CALIBRATION_BUILD_FAILED` 状态位，每次训练静默回退到既有区间 | R39 | TC65-R46-ADAPTIVE-UQ | Opus ⚠ |
| **E1** | ✅ | **P1** | **经济模块暂时下线 · 可摘边界与门禁分链**：假依赖切除（`readTaskNumericValues` 移出经济服务）、44 条 IPC 收拢到单一注册入口 + preload 单一挂载点、What-if 两层拆分（预测留线上 / 毛利差随开关下线）、运行时总开关（默认关）、主链摘掉 9 个经济专项门并新建 `verify:econ` 保鲜链（**发版前必跑**）、隐藏完整性门（反例须能红）、三个价值优化任务类型主进程侧下线。**经济代码必须留在 `tsc` 编译范围内**——接口漂移即编译红是唯一零成本保鲜机制。事实与设计见 [`../经济模块暂时下线方案.md`](../经济模块暂时下线方案.md) | — | TC65-ECON-OFFLINE-1 | Opus ⚠ |
| **E2** | ✅ | P2 | **经济模块暂时下线 · 消费点降级与测试搬迁**：主进程 6 处 + 渲染层 8 页降级（`page-process-graph.js` 内**五处**最易漏）、价值优化任务类型渲染层三处、入口与路由清理（`index.html` ×3 + `app.js` ×4）、77 个涉经济测试分类搬迁。降级语义=该段不渲染，**不得报错/黑屏/留无提示遮罩**。**不得改任务类型枚举定义与数据库 CHECK 约束**（方案 §2.9 ①⑨） | E1 | TC65-ECON-OFFLINE-2 | Sonnet ⚠ |
| **R50** | ⬜ | P2 | `test/domains/h1-quality-gate.js:150` 用了**未在 `run({...})` 参数里解构、`run-tests.js` 也没传**的 `dbMod`，`dbMod.initDatabase()` 必抛 → 被 `catch` 吞成 `⚠ SH1 建库失败: dbMod is not defined` 并 `skip('SH1 落库段建库失败')`，**SH1 落库往返 + `loadFieldMeta` 整段从未真正执行过**。非 E1 引入，E1 按纪律只登记未修；**E1 完成记录称「已作为独立任务登记」但当时并未落地，由 2026-09-07 独立复核补立本项**。修复须同时给出「回退后该段确实变红」的双向收据，不得只让它不再打印警告 | — | 待建（TC65-R50-SH1-DBMOD） | Sonnet |
| **G1** | ⬜ | P2 | **工艺图谱可视化增强 · 不确定性上图与视觉语义冻结**：把 `{mean,ci_low,ci_high}` 与 `ood_status`/`ood_score` 投影到 `cp_graph_node_metrics` 绑定的节点测点上（区间宽度须按字段量程归一化，否则跨量纲不可比）；复用 `graph:getDataOverlay` 的投影路径与 `production_batch` 实体 ACL，**不得绕过**。同时冻结 G2 只读的视觉契约：四态视觉映射、因果来源标签规则、静态回退形态、field→node 多对一展开规则。**零 ML 改动、零迁移、不做 3D、不引入自动布局**。事实与设计见 [`../工艺图谱可视化增强方案.md`](../工艺图谱可视化增强方案.md) | E2 | TC65-GRAPH-VIZ-1 | Opus ⚠ |
| **G2** | ⬜ | P3 | **工艺图谱可视化增强 · 影响传播点亮与物料流桑基化**：点选节点/测点为锚点调既有 `graph:rootCausePath`，沿路径高亮下游并标注效应量、滞后与证据来源；边宽流量升级为桑基带（**只改边绘制，不动节点位置**）。三条红线：**不得把 SHAP/BBN 统计关联画成已验证因果**（`graph.ts:744` 既有语义）、**动画必须有静态回退**（`prefers-reduced-motion` 会通杀动画，须单独验收）、**CSP 禁内联**（`inline-handler-census` 须保持 `total===0`）。field→node 未落图的边必须显式列出，不得静默丢弃 | G1 | TC65-GRAPH-VIZ-2 | Sonnet ⚠ |
| **R47** | ⬜ | **P1** | R46 修复激活的 H5 自适应校准路径**本身不可复现**：修复前空闲两轮实际输出逐字节相同，修复后三轮两两相差 28/29 个字段（全部集中在预测期及其下游，`metrics.train` 与 `contract.*` 零变化）。**现为 R39 前置①的全部内容**； 已实测：同一模型连续预测 4 次逐字节相同，**不确定性只在训练环节、不在推理环节**，故不阻断出包，只阻断 G1 golden 重标定 | R46 | 待建（TC65-R47-UQ-DETERMINISM） | Opus ⚠ |
| **R49** | ✅ | 🔴 **P0** | `safe-xlsx-ingestion-service` 的**换文件（TOCTOU）防护会静默失效**：`sameFileIdentity()` 比较 Number 形态的 `ino`，而 Windows 的 NTFS File ID 实测量级 ~9.5e15 **超过 `Number.MAX_SAFE_INTEGER`**，double 的 ulp 为 2、相邻创建的两个文件记录号常只差 1 → **两个不同文件的 `ino` 完全相等**，open 后被替换的文件被当成同一个文件放行。实测 400 组并存文件对中 **18 组（4.5%）** 如此 | — | `test/p0b-safe-xlsx.js`（新增确定性 ino 碰撞反例，4.5% → 100% 必现） | Opus |
| **R48** | ✅ | **P1** | 出包前重生成语料时 R26 退化扫描判红，暴露**两个独立缺陷**：①`label_pairings.paired_at` 卡在 1 秒边界上，跑进 1 秒报 `constant_column`、跑过 1 秒改报 `time_collapse`，**扫描结论取决于机器快慢**且两种走向各需一条豁免、必留一条僵尸；②豁免匹配按清单顺序取第一条，一条 `column:null` 的表级宽豁免把 R43 为 `blocked_reason_code`/`blocked_dims` 写的精确豁免整个盖住，导致收据把列归到说不通的理由上、精确豁免被当成僵尸判红 | R26/R43 | TC65-DEGENERACY-SCAN（新增豁免优先级反例） | Opus |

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

完成门 TC65-ECON-AUDIT：`econ_prices` 版本数 ≥ 36 且**经济计算按批次时间取到对应期价格**（反例：同一批次改生效期后核算结果必须跟着变，恒定即说明时间列没被真正消费）；`economic_calculation_runs` 非空且可追溯到具体批次；主库 `audit_logs` 全部落在近 90 天内、归档库 `archived_audit_logs` 跨度 ≥ 1000 天；**跑一次归档维护后两库计数变化符合预期**（不是跑完主库被清空）。

---

### S12 · 交付通道

按既定 B 路线（安装包保持干净 + App 内「恢复数据」），不把库塞进安装包。

要点：备份产出 `.cdbenc`（主库）+ `.archive.cdbenc`（归档库）+ `.mlbak`（ML 模型）**三个都是必需成员**，缺一即拒绝恢复并整体回滚——S11 让归档库首次真正有内容，这条链路要重新验一遍。

完成门 TC65-DELIVERY：全量数据下产出三件套；在干净目标机（或干净 userData）恢复后，八项能力门实算值与源机一致；`ml/models` 目录在打包前已清理（`.mlbak` 读的是目录本身，`files` 过滤对它无效）。

---

### R1 · DAG 证据时间轴坍缩

**取证**（2026-08-14 主协调者独立复跑 `test:v65-s7-s10-capability` 的收据）：

```json
{"capability":"dag","effective_sample_count":502,"time_span_days":0.002,
 "quality_blockers":[{"code":"TIME_SPAN_INSUFFICIENT","count":1}]}
```

其余七项 `time_span_days` 均为 `1094.458`，唯独 DAG 是 **0.002 天（约 3 分钟）**。

根因：`deriveDagEvidenceSummary` 按 `COALESCE(r.updated_at, r.created_at, t.updated_at, t.created_at)` 算跨度，而 502 条 `recommendations` 是生成时一次性写入的，时间戳全挤在一起。**这与 V6.5 立项时诊断的"320 条归档任务在 3 秒内灌完"是同一个病**——新数据把旧毛病原样复刻了一遍。

必须实现：驳回/因果证据事件的时间戳按其所属批次的真实时间铺开，而不是取写入时刻。

完成门 TC65-DAG-TIMESPAN：`deriveDagEvidenceSummary(db,'needle_coke').time_span_days` ≥ 1000；`mlReadinessService` 的 `dag` 项不再出现 `TIME_SPAN_INSUFFICIENT`；**反例**：把事件时间戳统一改回写入时刻后该断言必须重新变红。

---

### R2 · 准入批次上的工况域只有 2 类

**取证**：同一份收据里八项能力的 `operating_domain_count` 全部为 **2**，而 S3 门的 `windows.window_types >= 3` 断言通过。

原因：门查的是 `batch_process_windows` 表级去重，能力侧只统计**已准入（A/B）批次**上的窗型——第三种窗型全部落在 C 级批次上，对所有能力门等于不存在。

必须实现：三类 `window_type` 都要出现在准入批次上。

完成门 TC65-DOMAIN-REAL：`mlReadinessService` 返回的 `operating_domain_count` ≥ 3；S3 门的窗型断言改为读能力返回值，**不再用表级 SQL**。

---

### R3 · 断言对象错位：表行数 vs 能力实算

**取证**：报告与 S3 门都称 `prediction_observations` = `800`（表行数），但 `mlReadinessService` 的 `trust_score.effective_sample_count` 实算是 **720**——按 `batch + target + time` 去重后掉了 80 条。

这正是本战线纪律第 2 条要防的情形：S7 门守住了，S3 门没有。

必须实现：S3 门里凡是有对应能力度量的计数，一律改断言 `mlReadinessService` 返回值；确实没有对应能力度量的（如 historian 行数），保留表级断言但在注释里写明理由。

完成门 TC65-ASSERT-TARGET：`trust_score.effective_sample_count` ≥ 800；S3 门中所有可由能力度量覆盖的断言都改为服务返回值。

---

### R4 · S10 产物归桶失真

**取证**：S7/S10 门收据把 `cp_cluster_labels: 240` 列在 `capabilityProducts`（能力产出）下，但源码里它是取前 240 个窗口直接 `INSERT`（`LIMIT 240` 与行数 240 恰好对应）；`causal_edges` 同样是拿驳回标签硬编码 `weight=0.01 / n=300` 直接写入。

S10 规格原文要求："**能由能力真跑出来的，不要手填**"，且"完成记录写清哪几张是真跑出来的、哪几张是种子化的"。汇报文件却统称"使用现有服务和仓储入口生成"。

必须实现：二选一——要么改走真实分群/因果能力产出，要么如实归入种子化桶并在完成记录中标明。**不接受继续列在 `capabilityProducts` 下。**

完成门 TC65-PRODUCT-ORIGIN：收据里的两个桶名副其实；`pred_bias_state`（确由 `biasCorrectionService.recomputeAndStoreBias()` 产出）保持在能力桶。

---

### R5 · 披露补正

三处已发生但未在汇报中说明的事实，补进完成记录即可，不需要改代码：

1. **readiness 阈值来源已变更**：S8 规格要求在 `model_qualifications.validation_metrics_json` 里补 `ml_readiness_configuration` 段，实际实现改为新建 `ml_readiness_configuration` 表、服务改从新表读、旧 JSON 路径作废。设计更好（单一来源 + fail-closed），但这是能力门机制的契约变更，必须显式登记。
2. **为跑通生成改了生产算法**：`steady-alignment-service.ts` 的标签配对从全量扫描改为二分查找（带乱序回退）。
3. **4% 落库缺口未解释**：汇报自列「原始时序 219000 / 真实导入 210240」，差 8760 行，无任何断言或说明覆盖。

完成门 TC65-DISCLOSURE：三条写入 `list.md` 完成记录；第 3 条须给出缺口的实际成因。

---

### R6 · 产出现场可用库与备份三件套

**取证**：S2–S12 全绿之后，活动库实测仍为 `production_batches=3` / `historian_samples=106` / `steady_state_windows=1` / `econ_prices` 仍 4 列 / `user_version=90`。三年数据只存在于各门的临时目录中，进程结束即销毁。

也就是说：**仓库能力已具备，但"像积累了多年"的产物尚不存在**，现在启动应用与立项前无差别。

必须实现：在 R1~R4 修完之后，用 `--db-path` 跑一次真实生成，产出可交付的库与备份三件套。

完成门 TC65-FIELD-ARTIFACT：产出物上八项能力门实算值与 S7 收据一致；三件套齐备且可恢复；产物路径与校验值写入完成记录。**顺序硬约束**：必须在 R1~R4 之后做，否则产出的库带着坍缩的 DAG 时间轴和 2 类工况域。

---

### R7 · 交付库无法登录

**取证**（2026-08-15 主协调者实跑，非源码推断）：交付库 `users` 五行的 `password_hash` 全部是字面量 `SYNTHETIC_DEMO_SEED_FACTORY_ONLY`。用 `hash-wasm` 的 `argon2Verify` 直接验，任何密码都抛 `Invalid hash`：

```
password="admin"        => THROW: Invalid hash
password="Admin@12345"  => THROW: Invalid hash
```

而 `auth:hasUsers` 判据是 `countAll() > 0` → 库里有五个用户 → 应用渲染**登录表单而非首启初始化表单**（Playwright 实测 `initForm=false loginForm=true`）。两条合起来：**这个库谁也进不去，第一屏就是死路**。主协调者是给副本种了一个真实 argon2 哈希才进去的。

R6 的门没抓到，因为它全程走 service 层与备份恢复，**从未触碰 `auth:login`**。

必须实现：seed-factory 为种子账号写入**真实 Argon2id 哈希**，参数与 `src/main/ipc/auth.ts` 的 `ARGON2_PARAMS` 同源（不得另起一套）。演示口令写进 R6 的 manifest 与完成记录——这是 `SYNTHETIC_DEMO` 数据，明示口令可接受，但必须显式声明而不是让人去猜。

完成门 TC65-FIELD-LOGIN（**必须先红**）：

- ① 用真实 IPC `auth:login`（不是直接调 service、不是直接查库）以种子账号登录成功；
- ② 反例：把该账号哈希改回占位串后，同一条 IPC 路径必须登录失败；
- ③ 该断言并入 R6 的交付门，使"产出的库能不能被人打开"成为交付物的**必检项**。

---

### R8 · `production_ready` 在产品界面上不可达

**取证**：交付库里 `ml_readiness_configuration` 八条齐全且 `active=1`，`model_validation_runs` 含 `OOD` 行；但模型治理页三张就绪度卡片**全部显示「仅技术可运行」**，阻塞码恒为 `PRODUCTION_THRESHOLD_CONFIGURATION_MISSING`（Playwright 截图佐证）。

根因在渲染层 [`../../src/renderer/pages/page-ml-monitor.js`](../../src/renderer/pages/page-ml-monitor.js) 的就绪度调用：

```js
readinessGetFn({ process_code: processCode, capability: capability.key });
```

**没有传 `model_registry_id`**；而 `loadThresholds()` 的第一行就是 `if (!request.model_registry_id …) return null`。对照 [`../../src/main/ipc/dashboard.ts`](../../src/main/ipc/dashboard.ts) 的同类调用是传了 `latestModel?.id` 的，`preload.ts` 的 `readinessGet` 签名也早已声明该可选参数。

于是 S8 建起来的整套生产阈值机制，**门里传 id 所以绿、用户界面不传所以永远红**。这与 V6.4 §1 归纳的"已承诺功能在产品中不可达"同型。

必须实现：渲染层取当前工艺的 active 模型登记 id 并传入。**没有 active 模型时要如实说明**（"该工艺尚无已发布模型，无法评估生产证据门"），不得继续借用 `PRODUCTION_THRESHOLD_CONFIGURATION_MISSING` 这个与实情不符的原因码。

完成门 TC65-READINESS-REACH（**必须先红**）：

- ① 证据充分的库上，经**真实渲染层路径**（Playwright 实点或 renderer E2E）得到 `production_ready` 为真的卡片状态——夹具里手工传 id 不算过门；
- ② 反例：删除 `ml_readiness_configuration` 后同一路径必须回到 `PRODUCTION_THRESHOLD_CONFIGURATION_MISSING`；
- ③ 反例：工艺无 active 模型时显示的是新的如实文案，不是配置缺失码。

---

### R9 · 任务编码的日期前缀取生成日

**取证**：交付库 `analysis_tasks` 共 2644 行，`task_code` 的日期前缀 **2643 行全是 `20260815`**（生成当天），而 `created_at` 正确铺满三年（2023:295 / 2024:882 / 2025:880 / 2026:587）。样例：`AT-20260815-E460A707` 的创建时间是 `2023-09-01T00:00:00`。

后果：任务中心列表里"任务编码"与"创建时间"两列自相矛盾，一眼可见是同一天批量生成的。这与 R1 的 DAG 时间戳、以及立项时诊断的"320 条任务 3 秒内灌完"是同一类问题——**业务标识没跟着业务时间走**。

必须实现：业务编码生成时以该任务的业务时间为日期锚，而不是 `Date.now()`。**先查清编码唯一性怎么保证**——同日同前缀的碰撞概率会随单日任务数上升，改锚之后要复核唯一约束仍成立。

完成门 TC65-CODE-DATE（**必须先红**）：交付库中 `task_code` 日期前缀的去重值 ≥ 30 个月份，且每行前缀与自身 `created_at` 同月；反例：把日期锚改回生成时刻后该断言必须变红。

---

### R10 · 驾驶舱首屏填充状态待查（不是已判缺陷）

**已知事实**：14 页遍历中驾驶舱是唯一的耗时异常值（首次运行 4300ms，其余各页约 1240ms），且点击后约 1.2 秒截图仍是四张空骨架卡。全程 **0 pageerror / 0 console.error**。

**明确未确认**：它最终是否填充、填充需要多久。主协调者三次探针全部偏靶（`!overlay` 恒真导致提前放行 / 采到了应用恢复的上次访问页 / 疑似连续登录触发 `auth:login` 限流使遮罩未退场），**因此不得把驾驶舱记为缺陷**。本条是取证任务，不是修复任务。

必须实现：在三年库上把驾驶舱的首屏填充过程测准——确认激活页确实是驾驶舱之后再采样，给出"从点击到卡片出数"的实测耗时。

完成门 TC65-DASHBOARD-LOAD：给出实测耗时曲线与最终截图。**若确实填不满，就地转为缺陷并修，同时把红态数字写进完成记录；若能填满，如实记录耗时并说明 4300ms 的构成**。两种结局都要有结论，不许停在"看起来没问题"。

---

### R18 · 草稿规则的证据数字是触发瞬间的快照

**取证（2026-08-16 在 `-r15-r16-final-5` 交付库上实测）**：唯一草稿 `id=44` 的描述写的是「根据 **14** 条历史建议（驳回率 **64%**）自动生成」，而该 target/direction 组的真实语料是 **509 条 / 79.6%**（`405/509`）。差 36 倍。

**根因**：`checkAndSeedRejectionDrafts` 是 create-once + `[fp:]` 指纹去重——聚合值在**第一次越过 `≥3 且 ≥60%` 门槛的那一刻**被写死进描述，此后语料继续增长而描述不再更新。

**同时取证的第二件事**：草稿的 9 条来源血缘里，**5 条 `data_origin='LEGACY_EXISTING'`**（内置演示种子的任务 3、4，创建于生成当天），只有 4 条是三年语料（任务 2198）。即 R15 声称的"由真实语料自然产出草稿"成立，但**触发它的证据主要来自内置演示种子**，不是三年语料。

**未定的是产品语义，不是事实**：「记录触发当时的证据」本身是可辩护的设计，但用户在规则中心读到的数字与他此刻能查到的语料差 36 倍，无法自洽。**须先定语义再改代码**，两条路线二选一并写进完成记录：
- (a) 描述只留人话，聚合数字改为渲染时按关联表实时计算；
- (b) 保留快照语义，但描述里明示"触发于 YYYY-MM-DD，当时 N 条 / P%"，并给出"查看当前证据"的入口。

**完成门 TC65-DRAFT-EVIDENCE-FRESH（必须先红）**：红态断言描述内数字与按 `constraint_rule_rejection_sources` + `recommendations` 实算的当前值不一致；绿态按所选语义断言二者一致（路线 a）或断言描述含触发时点且实时值可另行取得（路线 b）。**反例**：语料继续增长后同一断言仍必须成立。

---

### R19 · 建议方向仍然单一

**取证**：R15 把建议目标从 1 个铺到 4 个（`h101_outlet_temp` / `dc101_top_pressure` / `c101_top_temp` / `calcination_temp`），但**四个 `action_direction` 全是 `increase`**，三年 909 条建议里 `decrease` 为 `0`。

**为什么算缺口**：一个跑了三年的系统，专家建议永远只往一个方向调——这和 R15 修掉的"只调一个位号"是同一类反例，只是维度从 target 换成了 direction。驳回聚合门本身是按 `(target, direction)` 分组的，方向恒定意味着这个维度从未被真正验证过。

**必须实现**：让 `action_direction` 按字段语义合理分布（例如温度类既有升高也有降低），并确保至少一个 `decrease` 组也能自然参与驳回聚合判定。**不得为凑分布而伪造驳回率**，也不得下调聚合门。

**完成门 TC65-DIRECTION-DIVERSITY（必须先红）**：红态断言 `distinct(action_direction) = 1`；绿态断言 ≥ 2 且每个方向都有 ≥ 1 个完整的 `(target, direction)` 聚合分组参与判定。**反例**：把方向塌回单一后同一判据必须变红。

---

### R20 · `TC65-R18-R19` 分辨不出「实时」与「开库时算一次就冻住」

**取证（2026-08-16，非推断）**：给 `recommendationRepository.getRejectionEvidence()` 加一个**进程级记忆化缓存**（模拟"开库算一次就冻住"的实现），删 `tsconfig.tsbuildinfo` 全量重编后重跑 `TC65-R18-R19`，结果仍是 **GREEN、exit `0`**。

**原因**：该门的反例（`mutateCurrentCorpus` + 第二次 `launchWorkDir`）是**另起一个 Electron 进程读另一份副本**，因此只证明"数字派生自数据库"，不证明"同一会话中途会刷新"。而 R18 的命题恰恰是后者——"避免语料继续增长后用户看到已经过期的数字"，增长发生在用户开着界面的时候。

**实现本身是对的，已单独证实**：同进程内向 `recommendations` 插入 1 条 rejected 建议后再读 `ruleRepository.listConstraintRules()`，草稿 `44` 由 `250/200` 变为 `251/201`，草稿 `45` 保持 `300/200` 不动。**所以这是门的鉴别力问题，不是修复缺陷**——但按本仓库自己的判据（"回退修复后这条断言还绿吗"），一个合理的错误实现能过门。

**必须实现**：把反例改成**同一进程、同一次会话**内可观测的刷新——例如在同一个已登录窗口里先读一次规则 IPC，经真实决策路径新增一条驳回，再读一次，断言数字变了。**不得**靠再开一个进程绕过这一点。

**完成门 TC65-EVIDENCE-LIVENESS（必须先红）**：把 `getRejectionEvidence` 改成进程级缓存后，该门必须 exit `1`；恢复后 exit `0`。这条反例本身就是判据——现有的跨进程反例达不到。

**R20 开工占位（2026-08-16，Codex / GPT-5，高推理）**：本项由协调者直接负责证据链与 IPC 边界判断；文件所有权为 `test/v65-r18-r19.js`（同会话反例）、`test/v65-r6-field-artifact.js`（交付门接线）、`package.json`（聚焦入口）、本文件与 `docs/CURRENT_BASELINE.md`（状态/事实记录）。生产源码暂不改；若先红复核证明现有实现缺陷，再按源码证据扩展所有权。

---

### R21 · 规则中心「当前驳回证据」面板的三处读不通

**取证**：`src/renderer/pages/page-rules-center.js:461-467` 渲染出来是

```
当前驳回证据 · 实时聚合
目标：h101_outlet_temp　方向：decrease
驳回：200/250 (80%)　来源：4 建议数
```

- **① 实时数字与冻结数字并排且都没有标注**：`200/250` 是当前聚合，`4` 是草稿创建那一刻锚定的血缘行数（实测两条草稿均为 `source_recommendation_count=4` / `source_task_count=1`）。两个数在同一行、量纲不同、都没说自己是哪种，用户读到「200 次驳回」旁边「4 条来源」只会判断这块面板自相矛盾。这是 R18 把一半改成实时、另一半留在快照的直接残留。
- **② 方向渲染成裸枚举**：`escapeHtml(evidence.action_direction)` 字面输出 `decrease`，而两行之上的规则名写的是「降低」。[`page-decision-center.js:960`](../../src/renderer/pages/page-decision-center.js) 已有现成的 `_dirMap`（`increase→升高 / decrease→降低 / hold→维持`）未被复用。
- **③ 目标渲染成裸字段码**：这段绕开了本文件自己的 `_resolveScopeName()` 与 `window.scopeTypeLabels`，而**同一个弹窗**里的「作用域」行（`page-rules-center.js:449`）是走解析的。同一字段在同一面板出现两种形态。

②③ 违反 CLAUDE.md 规则 14 的人语公约（禁裸枚举、禁裸标识符）。

**必须实现**：①给两个数字各自加限定语（当前语料 / 触发时锚定的来源），或把来源行移出这一行；②③复用既有的 `_dirMap` 与 `_resolveScopeName`，不要新写一套。

**完成门 TC65-EVIDENCE-PANEL（必须先红）**：经真实 renderer 断言详情面板文本**不含**裸 `increase`/`decrease`、不含裸 `field_code`，且两个数字各自带限定语。反例：把任一处改回裸值，同一断言必须变红。

**R21 开工占位（2026-08-17，Codex / GPT-5）**：按现有规则中心详情弹窗修复三处人语缺口：证据目标沿用 `_resolveScopeName()` 的指标名称解析，动作方向沿用决策中心已有方向标签语义，当前聚合与触发时锚定来源分别显式标注。验证所有权为 `src/renderer/app.js`（共享方向标签）、`src/renderer/pages/page-decision-center.js`、`src/renderer/pages/page-rules-center.js`、`test/v65-r18-r19.js`（R21 真实 renderer 门）、`test/v65-r6-field-artifact.js`（交付门接线）、`package.json` 与本清单/动态基线；不改数据库和生产服务链。

---

### R22~R26 · 退化面一次性穷举（2026-08-16 扫描，非逐轮撞见）

**为什么合并成一节**：R1（时间戳挤在一起）、R15（目标只有一个）、R18（数字是快照）、R19（方向只有一个）是**同一类**缺陷——「该变的列不变 / 该独立的维度是另一维的函数 / 该带业务时间的行只有生成时刻」。此前一轮抓一条纯属撞见。本节用一次全库机械扫描（177 表 / 858 列 / 低基数列两两函数依赖）把这一类**一次列完**，下列即该类的完整存量，不是分期交付。

**已排除的误报（写下来免得下轮重查）**：`historian_observations` / `production_batches` / `execution_feedbacks` / `steady_state_windows` / `data_lineage_records` 的 `created_at` 确实全部挤在生成时刻，但这五张表**另有铺开 1080 天的业务时间列**（`sampled_at`、`start_time/end_time`、`feedback_time`、`win_start/win_end`、`source_declared_at/verified_at/timestamp`）。批量导入的 `created_at` = 导入时刻，真实装置也是这样，**不算缺陷**。主库 `audit_logs` 全落在生成日同样符合 S11 规格（近 90 天在主库、存量在归档库）。

---

#### R23 · 🔴 每一条生产证据快照都是 BLOCKED（P1）

`production_evidence_snapshots` **2190 行，2190 行**为 `evidence_status=BLOCKED` + `rule_status=unverifiable` + `safety_status=NO_LIMIT_DEFINED` + `economic_status=DECLARED_MISSING`，且 `evidence_window_start/end`、`published_at` 全为 `NULL`。

即：**交付库里没有任何一条走通的生产证据**。这不是多样性不足，是 V6.2 C6「携证据决策收据」这条产品核心承诺在整个交付物上从未成功过一次。用户点开任一批次的证据抽屉，看到的永远是阻断。

**完成门 TC65-EVIDENCE-CHAIN-REAL（必须先红）**：红态断言 `BLOCKED` 占比 = 100%；绿态要求存在**非零比例**的 `evidence_status` 成功快照，且其 `evidence_window_start/end` 非空、可追到具体批次与规则。**不得靠改写状态字面值达标**——必须由真实证据服务产出。反例：抽掉安全限值配置后对应快照必须回到 `NO_LIMIT_DEFINED`。

**R23 开工占位（2026-08-17，Codex / GPT-5，高推理）**：先保留历史交付库的红态底账，再把 C1 v2 权威事实冻结与 N1 七维联判接回同一发布入口。成功快照只能由真实任务事实、批次时间窗、任务血缘、活动规则/工业限值、模型资格/预测与经济核算引用共同产出；安全限值缺失必须继续 fail-closed。验证所有权为 `src/services/production-evidence-gate-service.ts`、`src/services/evidence-snapshot-autopublish.ts`、`src/tools/seed-factory/service.ts`、`test/v65-r23-evidence-chain.js`、`test/v65-r6-field-artifact.js`、`package.json` 与本清单/动态基线；保留既有 legacy `snapshot()` 的 renderer 输入不可信回归。

---

#### R22 · 三年语料的「人 / 组织」维度全是常量（P2）

| 列 | 行数 | distinct |
|---|---:|---:|
| `analysis_tasks.shift_code` | 2644 | **1**（恒 `A`） |
| `analysis_tasks.operator_name` | 2644 | **1**（恒 `演示班组`） |
| `analysis_tasks.creator_user_id` | 2640 | **1**（恒 `1`） |
| `analysis_tasks.responsible_user_id` / `executor_user_id` | 2644 | **全 NULL** |
| `workflow_action_logs.actor_user_id` | 900 | **1**（恒 admin） |
| `material_lots.supplier_id` | 730 | **1**（恒 `SUP-1`，且 `quantity` 恒 1800） |

种子建了 4 个 operator 账号（`v65_model_validator` / `v65_process_engineer` / `v65_operator` / `v65_quality_reviewer`），**一条任务都没建过、一次决策都没做过**。于是 S9 的「用户角色与授权域」、R3 的「生产批次 ACL」、R4 的「角色闭包」在交付库上**有授权、无数据**——机制建好了但从未被任何一行真实数据行使过。

这是"逐条追问"最先撞上的一层：一个跑了三年的装置，没换过班、没换过人、没换过供应商。

**完成门 TC65-ORG-DIVERSITY（必须先红）**：红态断言上表六列的 distinct 均为 1（或全 NULL）；绿态要求班次/操作者/创建者/决策者/供应商各 ≥ 2 且分布与三年时间轴相关（不是随机贴标签），且**至少一个 operator 账号真实产生过任务与决策**。反例：把任一维度塌回单值，同一判据必须变红。

---

#### R25 · 决策工作流日志没有业务时间（P2）

`workflow_action_logs` 900 行**只有 `created_at`**，全部落在生成日的 **9 秒**内；而它们记录的那些决策，在 `recommendations.updated_at` 上是铺满三年的（R12/R13 的 `decision_at` 修的正是那一半）。

**同一个决策，建议表说 2024 年，工作流日志说今天。** 这是 R1（DAG 时间戳坍缩）、R9（任务编码取生成日）之后，「业务标识没跟着业务时间走」的**第三次复现**，只是换了张表。前两次都是修完这张表就结束，没有横向排查——本节的扫描就是为了不再有第四次。

**完成门 TC65-WORKFLOW-BUSINESS-TIME（必须先红）**：红态断言 `workflow_action_logs` 时间跨度 < 1 天而其关联建议跨度 > 1000 天；绿态要求两者跨度同量级、且逐行与所属建议的决策时刻一致。

---

#### R24 · 质量评分三列恒为满分（P2）

`data_quality_assessments` 8768 行，`completeness_score` / `range_score` / `timing_score` **全部 = 1**。三年零质量波动，于是 H1 质量门、训练准入分级在交付库上**从未被真实区分过**——和 R2「第三种窗型全落在 C 级批次，对能力门等于不存在」是同一类。

**完成门 TC65-QUALITY-VARIANCE（必须先红）**：红态断言三列 distinct 均为 1；绿态要求评分有真实分布且**至少一个批次因质量不达标被准入门实际拦下**（断言服务返回的阻断码，不是断表行数）。

---

#### R26 · 把退化面扫描接成门 + 归档密度（P2）

- **归档审计密度**：`archived_audit_logs` 跨度 1066 天满足 S11 的 `≥1000 天`，但**只有 36 行**——三年每月一条。门只查了跨度没查密度，是「守形式不守能力」的又一例。
- **余下常量项（归一处理，不单独立项）**：`batch_material_links.quantity` 恒 520、`causal_edges.parent` 单一、`production_batches.status` 恒 `confirmed` 且 `created_at == updated_at` 全表相等（2190 个批次生下来就是终态，无任何状态流转）。
- **必须实现**：把本次的扫描器固化为 `scripts/v65-degeneracy-scan.js` 并接进 `test:v65-light`，配一份**显式豁免清单**（每条豁免必须写理由，如"`pack_id` 恒定是设计如此"）。

**这条是本战线的收口条件**：门通过 = 扫描输出为空或全部命中豁免清单。**验收标准从此不再是"复核者找不出东西"，而是"扫描器输出为空且每条豁免都写了理由"**——前者无界，后者有界。

---

### R27~R31 · 第七轮主协调者复核（2026-08-17，实测于独立复跑的 R6 工件）

**复核方式**：本机重跑 `npm run build`（exit `0`）与 `npm run test:v65-r6-field-artifact`（exit `0`，退出码单独落盘后回读），生成独立工件后用与第六轮**同一把通用尺子**重扫（40 表 / 606 列，按合成包限定范围），再把 ChatGPT 的扫描器分别指向新旧两个交付库做对照。所有数字均来自只读副本实算，未采信交付记录。

**先记已确认为真修的部分**（不是客套，是缩小后续复查面）：R20 活性门确实在同一 Electron 窗口内走真实 IPC 决策后重读，进程级冻结会当场失败；R21 已抽出共享 `actionDirectionLabel` 并接 `_resolveScopeName`，两个数字改标「当前语料驳回」/「触发时锚定来源」；R23 的 v2 快照要求 `derivation_source='SERVER_DB_FACTS'` 且带真实规则/限值行，摘掉工业限值的反例实测仍 fail-closed 到 `NO_LIMIT_DEFINED`；R24 的缺陷经 data-factory pipeline 注入并由真实 `preflightConfirm()` 返回阻断码；R25 是全量修复（`exact_mismatch_count=0`，跨度 1075 天对齐）；R22 是全量修复（四操作者 / 四班次 / 三供应商）；R6 对每个子门都硬断言了退出码。**本轮的门是历轮最硬的一批。**

---

#### R27 · 🔴 200 条压力建议写着「升高到 498~502 ℃」（P1）

R19（第六轮）为打破「方向 = f(目标)」的退化，把 `action_target_code` 从单一温度字段铺开到四个字段。但 `src/tools/seed-factory/service.ts:1754` 的插入语句里，**单位、建议范围、执行值三个参数仍是硬编码的温度值**：

```
'field', suggestionTarget.code, suggestionTarget.name, suggestionDirectionForTarget(...), 498, 502, '℃', ...
```

实测（独立复跑工件）：

| 目标 | 字典单位 | 建议单位 | 条数 | 建议范围 | 执行值 |
|---|---|---|---:|---|---|
| `dc101_top_pressure`（一号焦炭塔塔顶压力） | **MPa** | **℃** | **200** | 498 ~ 502 | 500 ~ 502 |
| 其余三个温度字段 | ℃ | ℃ | 709 | 498 ~ 502 | — |

该字段 historian 实际量程为 **0.141 ~ 0.275 MPa**（51940 个样本）。即：909 条建议里有 **200 条（22%）**告诉用户把一个 0.2 MPa 的塔顶压力"升高到 500 ℃"，且 `final_execution_value` 记录它**已被执行**。决策中心至少五处渲染 `r.unit`（卡片、建议范围、经济标签「元/℃」、详情弹窗），全部照此显示。

**这是第六轮的修复自己引入的**，且未被任何门发现——包括 R18/R19 自己的门和 R26 的"扫描器"。

**完成门 TC65-RECOMMENDATION-UNIT-COHERENCE（必须先红）**：红态断言存在 `r.unit <> f.unit` 的建议（当前 200 条）；绿态要求单位、建议范围、执行值三者均由 `field_dictionary` / historian 实际量程按目标解析，且 `r.unit <> f.unit` 计数为 0。反例：把任一目标的单位改回硬编码，同一判据必须变红。**不得只改单位**——范围和执行值与单位是同一行绑定的三元组。

---

#### R28 · 🔴 R26 交付的不是扫描器，收口条件仍不存在（P1）

`scripts/v65-degeneracy-scan.js` 实际只有 **6 条硬编码检查，覆盖 3 张表**（`production_batches` 的 pack_id/status/时间戳、`batch_material_links.quantity`、`causal_edges.parent`、归档密度）。R26 原文要求的是"把**本次的扫描器**（177 表 / 858 列 / 低基数列两两函数依赖）固化"；交付物是一份**针对 R26 那一节所列 5 条发现的回归测试**，套用了扫描器的名字。

两个对照实测：

- **指向第六轮那个已证明退化严重的旧交付库**：报 `RED`，5 条 —— 全部是 R26 自己列的"余下常量项"，**R22 / R23 / R24 / R25 一条都报不出来**。即在一个班次、操作者、创建者、供应商全单值、8768 条质量分全满分、工作流日志时间坍缩、2190/2190 证据快照全 BLOCKED 的库上，这把"尺子"认为那四类缺陷不存在。
- **指向本轮新工件**：通用尺子按合成包限定后仍有 **109 条常量列 + 85 条全 NULL 列**（已排除 pack_id / 工艺码 / 标记位等设计性单值），扫描器对其中 **0 条**有覆盖。

因此 `unresolved_findings=[]` 目前只等价于「R26 那一节列的 5 条不在了」，**不等价于「这一类缺陷已清零」**。R26 被指定为本战线的收口条件，是因为它要把验收标准从无界的"复核者找不出东西"换成有界的"扫描输出为空"——**这个换算现在还不成立**，R27/R29/R30 三条就是在扫描器报 GREEN 的同一个库上用通用尺子捞出来的。

**完成门 TC65-DEGENERACY-SCAN-COVERAGE（必须先红）**：扫描器必须改为**按 schema 遍历**（全表 × 全列的 C1 常量 / C2 全空 / C3 低基数函数依赖 / C4 时间坍缩 / C5 created_at==updated_at），而不是枚举已知发现；豁免清单从 1 条扩到覆盖全部设计性单值，每条写理由。红态判据不是"造一个退化夹具"，而是：**把本轮 R27/R29/R30 三条发现所在的库喂给扫描器，必须全部报出**。这条通过之前，本战线不得声称收口。

---

#### R29 · 只修被点名的那一列，没修同一行绑定的其它列（P2）

同一形状本轮出现三次，其中两次是对第六轮登记项的**部分修复**：

| 已修 | 同一行里没修的 | 实测 |
|---|---|---|
| `material_lots.supplier_id` 1 → 3 | `material_lots.quantity` | 730 行**仍恒 1800** |
| `causal_edges.parent` 1 → 4 | `p_value` / `sample_count` | 126 行**恒 0.01 / 恒 300** |
| `recommendations.action_target_code`（R19） | `unit` / 范围 / 执行值 | 见 R27 |

第一条尤其直接：R22 原文写的是「`material_lots.supplier_id` … 恒 `SUP-1`，**且 `quantity` 恒 1800**」——两个字段在同一行文字里，修了前半句。第二条：扫描器专门检查了 `causal_edges.parent`，却没看同一张表上每条因果边都携带**完全相同的显著性统计**（p=0.01, n=300 全部写死）。

**完成门 TC65-ADJACENT-COLUMN-COHERENCE**：并入 R28 的按 schema 遍历即可覆盖，不单独建门；但 R28 的红态判据必须包含这三条。

---

#### R30 · 四处新的「有机制无数据」（P2）

R22 命名的形状（"机制建好了但从未被任何一行真实数据行使过"）在通用重扫下还有四处，均在扫描器报 GREEN 的库上：

- **`historian_import_mapping_receipts`** 2190 行 `mapping_scope` 全为 `LEGACY_UNSCOPED`，`profile_id` / `profile_version` / `mapping_revision` / `template_id` / `mapping_snapshot_sha256` / `rule_approved_by_*` 全 NULL —— V6.1 B7/B8 的映射档案与修订治理（P7/P8 两个页面）在交付语料上零数据。
- **`data_quality_events`** 9954 行 `resolved` 恒 0，`resolved_by` / `resolved_at` 全 NULL —— 三年 9954 条质量事件**没有一条被处理过**。
- **`execution_feedbacks`** 303 行 `feedback_status='completed'` 且 `feedback_evidence_status='COMPLETE'`，但 `actual_quality_json` / `actual_energy_json` / `actual_revenue` / `execution_trajectory_json` **全部为 NULL** —— 状态说证据完整，载荷是空的。
- **`recommendations`** 909 行 `evidence_rules_json` / `evidence_experiences_json` / `evidence_cases_json` / `evidence_fields_json` / `citations_json` / `trust_score_breakdown_json` / `action_package_json` 全 NULL —— 建议侧的"携证据"面与 R23 的批次侧同样是空的。

**完成门 TC65-MECHANISM-HAS-DATA（必须先红）**：对上述四组，绿态要求各自的关键载荷列有非空且分布合理的数据，且**至少一条能经真实服务入口读回**（不断言表行数）。第三条尤其不得靠改状态字面值达标——要么补齐载荷，要么把状态改成与载荷一致的值。

---

#### R31 · 子门只挂在 R6 的函数体里，契约测试没保护（P3）

`test:v65-r22-org-diversity` / `-r23-evidence-chain` / `-r24-quality-variance` / `-r25-workflow-business-time` 四个 npm 脚本**不在任何链上**——真正的调用是 `test/v65-r6-field-artifact.js` 直接 `spawn` 对应文件。而 `test/v65-delivery-routing.js`（第六轮为"门必须接进链"建的静态契约）只断言了 `verify:v65-delivery → R6`，**没有断言 R6 内部跑了哪些子门**。删掉 R6 里任一 `runSpawnedGate` 调用，R6 仍然 exit `0`，没有任何门会发现。

**完成门 TC65-SUBGATE-ROUTING**：在 `v65-delivery-routing.js` 增加对 `v65-r6-field-artifact.js` 的静态断言（必须包含 R7~R31 全部子门的 spawn 与退出码断言），并给出删除任一调用即变红的反例。

---

#### R32 · 🔴 完整 `npm run verify` 实测 exit `1`（P1）

本轮交付记录里逐条写了「完整 `npm run verify` 本条未重跑」。主协调者复跑，落盘 **`VERIFY_EXIT=1`**（后台通知回报的 "exit code 0" 是外层复合命令的码，一律以落盘文件为准）。主回归本身仍 `通过 1224 / 失败 0 / 跳过 33`；阻断者是 `scripts/test-exit-code-census.js`：

```
✗ 发现 2 处 electron 测试段退出码缺陷：
  · test/v65-r23-evidence-chain.js
  · test/v65-r24-quality-variance.js
```

**但这两个门本身是对的。** 实测把 R23 的 green 指向没有 v2 快照的旧交付库，`EXIT=1`——断言失败确实落红。根因在普查器：它用文本正则 `\bapp\.exit\s*\(|\bprocess\.exit\s*\(` 判断有无硬退出，而这两个文件为兼容非 Electron 上下文把绑定命名为 `electronApp`（`const electronApp = typeof electronModule === 'string' ? null : electronModule.app`），`electronApp.exit(1)` 匹配不上字面量 `app.exit(`。

**这是「门守实现不守能力」在本战线内的又一次现形**，且发生在一个专门用来防"退出码被吞"的门上——它守的是变量名，不是"断言失败会不会落红"。

**完成门 TC65-EXIT-CENSUS-CAPABILITY（必须先红）**：修法**不是**把变量改回 `app` 去喂普查器（那正是本轮反复出现的形状）。普查器应改为按能力判定：解析出绑定到 Electron `app` 的标识符后再找 `.exit(`，或直接对候选文件做行为验证。红态判据：一个真正会吞退出码的文件（`app.quit()` + `process.exitCode`）必须被报出，而 `electronApp.exit(1)` 这类改名但行为正确的文件必须放行。**在本条修好之前，本战线不得声称"完整门禁通过"。**

---

#### R33 · 🔴 训练一次，ML 侧车下次冷启动就起不来（P1，本轮实测撞上）

`ml/engines/training.py` 的 `add_samples()` 先 `self._save_data_pool()` **同步写盘**，再起线程训练；而重新签名工件哈希清单的 `write_trust_manifest()` 只在**训练成功收尾时**调用。于是只要训练在这两步之间失败（样本太少、异常、进程被杀），`data_pool.json` 与 `cognig-ml-trust-manifest.v1.json` 就永久对不上。

**下一次冷启动必然预热失败**：`ML 预热失败: 恢复模型失败: ML 工件哈希不匹配: data_pool.json`，且**自愈不了**——重启只会再失败一次，必须有人手工恢复文件或重新签名。

**失败态的对外暴露方式同样是坏的**（这一半更危险）：
- `/health` 仍返回 HTTP 200 且 `status: "ok"`，只有嵌在里面的 `service_state: "failed"` 说明真相；
- 而 `/train`、`/predict`、`/cluster_info`、`/drift_status`、`/rag/status` **直接断开连接**（curl `000`），主进程侧只看到 `net::ERR_EMPTY_RESPONSE`，**没有任何原因码**。

本轮实测就是这么被卡住的：一次 3 天短样本的种子试跑把数据池写坏，此后整整两轮三年语料重生成全部死在 `ML Service connection error: net::ERR_EMPTY_RESPONSE`，而健康检查一路报 ok。恢复办法是 `git checkout -- ml/models/needle_coke/data_pool.json`（提交版与清单哈希逐字节相符）后重启侧车。

**这条直接威胁 `npm run verify` 的可复现性**：R6 每跑一次就会写一次数据池，也就等于给下一次冷启动埋一次预热失败。

**完成门（必须先红）**：造出"池已写盘、清单未更新"的状态，冷启动必须**要么自恢复要么给出结构化错误**，而不是让业务端点无声断连；`/health` 在 `service_state==='failed'` 时不得再报 `status:"ok"`。修法有两条可选，需要负责人裁定：① `add_samples` 写盘后立即重新签名（清单永远与磁盘一致，训练成功后再签一次）；② 预热对 `data_pool.json` 这类**纯 JSON 数据文件**与 `.pkl` 分级处理——防篡改的原始目标是"不加载清单外的 pickle"，数据池不携带可执行内容。

#### R34 · 建议的调整方向从未与"当时的当前值"对过账（P2）

R27 修的是单位与建议区间，R30 的动作包又当场被产品拦下一次：`RecommendationActionError: 目标值与调整方向冲突`——`suggestionDirectionForTarget()` 给 `h101_outlet_temp` 恒定 `DECREASE`，而建议区间围绕 historian 均值取，当前值低于区间中点时"下调到中点"物理上是上调。待决策建议的动作包已改为按"当前值落在建议区间哪一侧"确定方向与目标值。

**但存量 900 条建议的 `action_direction` 是否自洽，现在复算不了**：建议提出时刻的**服务端权威当前值没有留存**（`task_process_metric_values` 只有 35 个任务有，且是发布证据快照时才填的）。这不是"查一下就知道"的事，需要先决定：建议落库时是否应当把当时的当前值一并冻结（它本来就是 `recommendationActionService.build()` 要用的 `CURRENT_VALUE_MISSING` 判据来源）。

**完成门**：`recommendations` 侧留下提出时刻的权威当前值（或可确定性复算的引用），并加断言——方向为 `increase` 的建议其目标区间不得整体低于当时当前值，`decrease` 反之。**在此之前不得声称"建议侧三元组已自洽"**：R27 只证到了单位与量程。

---

### R27~R32 实施记录（2026-08-17，Claude Opus 5 主协调者自行实施）

**R32 ✅ 退出码普查器改按能力判定**：`scripts/test-exit-code-census.js` 不再匹配字面量 `app.exit(`，改为先解析出绑定到 Electron `app` 的标识符（覆盖解构、解构改名、`require().app`、跨行三元派生四种形态）再找 `.exit(`。新增 `--self-test`：9 条双向反例（吞码写法必被报出、改名但行为正确的必被放行），已接进 `verify:body`。**顺带发现并修掉一处更严重的失明**：`inVerifyChain()` 从 `verify` 展开脚本依赖，而 `verify` 就是 `node scripts/verify-runner.js` 一句、展开结果仅 30 字符——**规则 B（链内 electron 段缺硬退出＝硬失败）自立门起从未触发过**。改为从 `verify` + `verify:body` 并集展开（现可见 280 个门），并加了链路可见性下限自检，低于 50 个引用直接判门失效。另：`test/v61-b7-historian-runtime-preview.js:11` 原有一条注释写着「变量必须叫 app……静态守卫看不见」——**此前已有人撞过同一个坑并选择改名喂门**，该注释已更正。

**R27 ✅ 建议单位/量程/执行值按目标解析**：新增 `resolveSuggestionEnvelope()`，单位取 `field_dictionary`，量程优先取字典 `normal_range`、缺失时由该字段 historian 实测分布（均值 ± 0.5σ）导出，执行值在区间内确定性取点；两者都没有就抛错，**不编造量程**。新增门 `test/v65-r27-unit-coherence.js`（`TC65-RECOMMENDATION-UNIT-COHERENCE`），已接入 R6 并登记进路由契约。**红态实测比原登记更严重**：不止压力字段单位错，4 个目标里 **3 个**的建议范围物理上就是错的——`calcination_temp` 实测 1288~1650 ℃ 而建议 498~502，`c101_top_temp` 实测 136~155 而建议 498~502。原登记只对了单位，量程是本门的范围断言捞出来的。

**R29 ✅ 同一行绑定的邻列**：`material_lots.quantity` 由恒 1800 改为按 lot 序号铺开（1620~1980 t），储罐同步铺开；`causal_edges.p_value` / `sample_count` 不再写死 0.01/300，改为**真有出处**——sample_count 是该控制量在语料中的真实建议条数，p_value 是「该目标驳回率是否偏离全语料基线」的二项检验（正态近似，erf 用 A&S 7.1.26）结果，可由同一份数据复算。

**R31 ✅ 子门接进契约测试**：`test/v65-delivery-routing.js` 增加逐门断言——12 个 R6 子门的 **spawn + 退出码断言 + 收据令牌**三件齐全，退出码那条按变量名串起来（从收据断言回溯最近的 `const x = await run…()`），故"保留 spawn 但删掉退出码断言"也会被抓到。新增 `--self-test`：三向变异（删 spawn / 删退出码断言 / 删收据令牌）必须全部落红，已接进 `test:v65-light`。

**R28 🟡 扫描器已改按 schema 遍历，收口条件尚未成立**：
- `scripts/v65-degeneracy-scan.js` 重写为全表 × 全列遍历，实测覆盖 **177 表 / 588 列**（旧版 3 表）。检查族：C1 常量列 / C2 全空列 / C3 低基数函数依赖 / C4 时间坍缩 / C5 从未更新 / 归档跨度与密度。
- **红态判据按登记执行**（不是造夹具）：把修复前的语料喂进去，R27/R29/R30 的 **9 条发现全部报出**（material_lots.quantity、causal_edges.p_value、causal_edges.sample_count、data_quality_events.resolved、execution_feedbacks.actual_quality_json、actual_revenue、mapping_scope、recommendations.evidence_rules_json、recommendations.unit）。
- **当场抓到一条新缺陷**：`operator_name` / `creator_user_id` **完全由 `shift_code` 决定**——R22 的四班次四操作者都从同一个 `seedTimeBand()` 派生并对 4 取模，表面达标实际只有一个自由度，与 R19「方向 = f(目标)」同款。已拆开（班次按任务序轮转、操作者按四批一轮换）。
- 豁免清单按 `(check, table, column)` 精确匹配，每条写理由；加载时强制校验理由长度，`test/v65-r26-degeneracy-scan.js` 另有列级精确性反例（给 A 列的豁免不得连带放行同表 B 列）。
- **✅ 收口条件已成立**：三族（`constant_column` / `all_null_column` / `functional_dependency`）**逐条分诊完毕，`report_only_checks` 已清空**。最终实测：扫描 **177 表 / 588 列**，命中 **596 条全部匹配到书面豁免，未决 0、只报告 0**，`result=GREEN`。分诊过程中在生成器里补出分布的部分见下一节；判定为设计如此的写成 **154 条豁免**，每条注明为什么这不是缺陷。

**三族逐条分诊的实做（474 → 0）**：
- **扫描器自身的假阳性**（改判据，不是放宽）：规范化关系 `x_code ↔ x_name` 原来只单向识别，且 `actor_user_id ↔ actor_name` 这类同实体不同后缀的配对识别不到。改为按实体词干双向判定。
- **在生成器里补出分布的真退化**：
  - 建议侧 `goal_type` / `goal_text` / `constraint_notes` / `model_reasoning_summary` 三年恒定 → 按控制量的真实工艺意图分派（煅烧温度提真密度、塔顶压力提收率、分馏塔顶温降能耗）；`priority_level` / `confidence_level` 按序号与决策结果铺开。
  - 四个"人"维度仍只有一个自由度：`operator_name → creator_user_id → responsible_user_id → executor_user_id` 互为函数（上一版只差一个 offset）→ 改为 4/3/5/7 四个互不相同的轮换周期，`operator_name` 也不再直接复用 creator。
  - 批次建账人恒为 admin → 按批次序在四名操作者间轮换。
  - 决策角色恒为 operator（三年没有一次升级复核）→ 每第 7 个闭环任务由管理员决策。
  - 原料牌号 / 供应商 / 储罐三列共用 `floor(i/3)%3`，表面三维实际一维 → 周期改为 2/3/5。
  - 执行记录与偏差原因恒定 → 按批次号与 A/B/C 分组给出各自说明。
- 🔴 **产品质量四项没配工业限值，拖垮了整条证据链的安全维**：`prod_needle_coke_cte` / `_sulfur` / `_true_density` / `_crystallite_size` 无限值 → 每条 v2 快照的 `safety_status` 都被短路成 `NO_LIMIT_DEFINED`，尽管四个过程量明明都判到 `WITHIN`。**连带后果是 R23 的限值反例恒真**——本来就全是 `NO_LIMIT_DEFINED`，摘掉一条工业限值后状态毫无变化，那条断言测不出任何东西。补齐规格限后：安全维真正参与评估，**v2 快照从 `CONDITIONAL` 全部升为 `QUALIFIED`（35/35）**，而限值反例仍正确落回 `NO_LIMIT_DEFINED`——现在它是有判别力的反例了。
- **补限值又踩了一次 R17 的清除边界**：新加的四条工业限值带 `pack_id` 却不在「一键清除演示数据」的删除范围内，S6 的 pack_id 残留探针当场报出 `{"industrial_limits":4}`——清除后用户库里会留下四条来路不明的安全限值。已补进 `demo-data-service` 的清除清单。**顺带把这条断言的报错做实**：它原先只报总数（`4 !== 0`），定位得靠人肉遍历 schema；现在带残留明细，本来就该这样。
- **补记（2026-08-18，R30 续做时发现）：豁免清单只增不减地烂下去，收口条件就名存实亡。** R30 修完四处缺陷后，当初为它们写的豁免全部变成了假话——"质量例外产品无写入点"、"SCOPED 被导入侧阻断"等 **7 条僵尸豁免**留在清单里，而扫描器**完全看不见**它们（只报未决，不报未命中）。现在扫描器额外输出 `unused_exemptions`，交付扫描（R6）加 `--strict-exemptions` 后僵尸豁免**直接判红**。
  - 判据刻意做了收窄：只有"这项检查确实在这张表这一列上跑过、却没有任何命中"才算僵尸。表行数不到阈值（v2 证据快照 35 行）、列基数超出 FD 上限（`evidence_window_start` 有几千个取值）这类情形下检查压根没运行，把它们判成僵尸会**逼人删掉仍然正确的判断**。`test/v65-r26-degeneracy-scan.js` 为此加了**双向**反例：真僵尸（绿态夹具里已经多值的列还留着"常量列"豁免）必须在 strict 下判红，指向从未被求值目标的豁免必须放行；删掉僵尸后同一口径必须转绿。
- **R22 的绿态判据本身是看运气的**：它用「首行与末行的班次/操作者/创建者不相等」证明多样性。四个取值时首尾撞车有 1/4 概率——解耦周期后正好撞上，门就红了。这不是回归，是判据错。已改为**每一维在时间轴的首年与末年各自都有 ≥2 个取值**（实测均为 4/4），既更强也不受生成顺序影响。

**实施过程中撞到并修掉的两处（都不在原登记里）**：
- 🔴 **纯 node 子门在 Electron 下失败会挂死整条 R6，而不是落红**。R6 用 `process.execPath`（在 Electron 主进程里就是 `electron.exe`）spawn 子门，而 `v65-r22-org-diversity.js` / `v65-r25-workflow-business-time.js` / 新建的 `v65-r27-unit-coherence.js` 都是纯 node 脚本、只在成功路径尾部写 `process.exit(0)`。Electron 下顶层未捕获异常**不会**结束进程（事件循环还在），实测 R27 断言失败后整条 R6 卡死 **22 分钟无进展**、留下 6 个常驻 electron。三个文件均已补 try/catch + 显式 `process.exit(1)`。**这与 R32 是同一族**：`test-exit-code-census.js` 只扫 `require('electron')` 的文件，而这些文件不 require electron、却被 electron 执行，普查器结构上看不见它们。
- **R27 门的范围错误（我自己写的门）**：首启内置演示种子（`LEGACY_EXISTING`）也会建建议，`MIN(suggested_range_min)` 把一条无关的内置建议算了进来，把 `h101_outlet_temp` 的下界拉到 1，判成本包缺陷。已按 `pack_id` 限定，与 R22/R25 一致。

**R30 ✅ 四项全部完成（2026-08-18 续做，含导入侧与两处产品缺口）**

**① 执行反馈载荷 ✅**：不再直写表，改走 `recommendationRepository.saveExecutionFeedback()`（并给仓储加了可选 `feedback_time`，否则默认 `new Date()` 会重演 R25）。质量与操作快照由该批次窗口内的**真实 historian 观测**聚合，能量与收入按与经济账套同源的口径给出，`feedback_evidence_status` 由**产品自己的判据**决定而不是写死。为此把账套/月度价格从 `ensureEconomicTimeline()` 拆出前移（`ensureEconomicPriceBook()`）。
- **顺带证实了一条比原登记更严重的事实**：把状态改成诚实的那一刻，R6 立即失败在 `sop_envelope` 能力门（`effective_sample_count: 0`）。根因是 `updateTaskFeedbackSampleClass()` 明确拒绝把证据不完整的反馈评为 A 类训练样本——**旧语料的 A 类样本与 sop_envelope 就绪度，是靠那个载荷全空的假 COMPLETE 挣来的**。

**② 映射回执 SCOPED ✅（根因与上一轮登记的不同，导入侧已改）**

上一轮登记说根因是"计划没覆盖时间列"。**实测不是**：根因是**单位**。`buildAutomaticMappingPreview()` 对每一列硬写 `source_unit: null`（宽表 CSV 的表头确实没有单位行，这一点是诚实的），而已审批映射 revision 也不声明单位；于是 `checkUnitCompatibility()` 拿到 `sourceUnit=null` 而目标字段有单位，整列判 `UNIT_CONFLICT` → 计划零 AUTO_APPLY → 映射集合为空 → `timeFrom` 为 `null` → 下游契约校验报 `eventTime 不能为空`。「来源列携带的是什么单位」本来就该由已审批的来源档案回答，所以修的是映射 revision（按字段字典声明 `source_unit`/`target_unit`），不是去合并旧映射表——那会把 V6.1 B6 明确摘掉的"旧 `historian_tag_mappings` 自动应用"又接回来。

导入侧改了两处，都是**让它报真原因**，不是放宽校验：
- `importFile` 在**解析之前**校验 `mappingPlan`（`validateAutomaticMappingPlan`），零 AUTO_APPLY 直接以 `HISTORIAN_IMPORT_PLAN_NO_AUTO_APPLY` 阻断并列出逐列原因码；原实现要把整份文件解析完、一条也映射不上，最后死在一个与映射无关的报错上。冻结回执用的也是入口处校验过的**同一个** plan 对象，不再二次读 `opts`。
- 映射覆盖率为 0 时原地以 `HISTORIAN_IMPORT_NO_MAPPED_READING` 报出真实原因并列出文件里实际出现的位号——`timeFrom`/`timeTo` 只由**已映射**读数产生（见 `historian-stream-worker` 的 `take()`），把这种情况说成"时间戳缺失"会让人去查源文件的时间列。

种子侧改走产品正门：逐切片 `previewFile(..., { automaticMapping })` 生成计划 → **原样**提交给 `importFile`。**实测 2190/2190 回执落 SCOPED**，`profile_id` / `profile_version` / `mapping_revision` / `mapping_snapshot_sha256` / 审批人五项齐全，并经 `MappingRevisionService.listReceiptsByScope('SCOPED')` 真实服务入口读回、逐条带着来源档案三元组。

- 🔴 **顺带发现：交付语料的生成路径一直挂在一个测试专用逃生口上**。`loadMappingMap()` 只在 `NODE_ENV==='test'` 或 argv 里有 `test/*.js` 时才读旧映射表。本机 `NODE_ENV=production`，直连 CLI 复跑**改动前**的代码，第一片就死在 `eventTime 不能为空`——也就是说旧交付语料能生成出来，靠的是那个回归专用分支。改走计划之后不再依赖它。

**③ 质量例外处理入口 ✅（产品缺口已补齐）**

`data_quality_events.resolved` / `resolved_by` / `resolved_at` 自 v46 建表起**全仓库没有任何写入点**。本轮补齐：
- `src/services/data-quality-event-service.ts` —— 唯一实现（`resolveQualityEvents` / `listQualityEvents`），幂等重放不改写既有处理人与处理时刻；
- 两个入口，**缺一不可**：`batchLineage:resolveQualityEvents`（批次卡，按生产批次 write 作用域 + `graph.edit` 令牌，`scopeBatchId` 限定只能处理已绑定到该批次的例外）与 `dataQuality:listEvents` / `dataQuality:resolveEvents`（数据质量域，admin + 新能力位 `data.quality.event.resolve` 一次性令牌）。**为什么必须有第二个**：三年语料 9954 条例外里 **9927 条挂在导入回执/字段序列上、没有生产批次绑定**，批次卡那个入口结构上够不着它们；
- 两处 UI：批次装配页质量段的勾选处理、数据质量页的"处理质量例外"抽屉。处理结论按 UX 公约以**选择**为主，只有"其他"才要求补充文字；处理说明本表没有对应列（也不为此加列），落审计明细；
- **处理时刻一律服务端取当前时刻，不开可传入的时间参数**。本表的 `created_at` 记的就是评估**运行**时刻，没有可对齐的业务时间；开这个口子只会被拿去编一条看着分散的处理时间线。
- 语料侧经**同一个服务入口**处理：`minor`/`major`/`critical` 按 5 条一轮换分给四名处理人，每 7 条留 1 条在办；`info` 级（8771 条 `calibration_unknown`）一条不处理——那是长期存在的登记状态，现场不会逐条销项。**实测 1009 已处理 / 8939 待处理，四名处理人各 250 条上下，无一条"半处理"行**。

**④ 建议携证据面 ✅（服务端检索装配，不是伪造模型输出）**

新增 `src/services/recommendation-evidence-service.ts`。它与 `v2-protocol-adapter` 是**两条来源、两种语义**，代码头注释写清了：模型路径写的是"模型声称自己引用了什么"，本模块写的是"服务端按这条建议的目标与所属任务，检索到哪些**真实存在**的约束规则 / 专家经验 / 案例复盘 / 事实字段 / 本地知识文档"。三条硬约束：
1. 只引用**能解析回真行**的编码；
2. 经验与案例必须**在时间上先于**这条建议被提出——按其**来源任务的业务时刻**判定，不是按 `expert_experiences.created_at`（那是沉淀脚本的运行时刻）；
3. 只填空列，且**拒绝改写任何来自模型调用的建议**（带 `source_model_name`/`source_provider_id` 的行直接抛错）。

**装配排在经验/案例成批生成之后单跑一遍**，不是在建议插入的那一刻做：专家经验由 `ensureClosedLoopArtifacts()` 在整条任务链跑完后才生成。第一版按插入时装配，实测 902 条建议里**只有 1 条**能引到经验——等于把"机制无数据"从一列挪到另一列。分两遍不会让引用失真，因为时间先后约束是按"来源任务业务时刻 < 建议提出时刻"判的，门也逐条复核。

**实测：935 条建议携证据，经验引用 4581 条、案例引用 4475 条、字段引用 2185 条、知识引用 805 条；四个目标各自都有建议引到经验和案例；悬空引用 0、时序倒挂 0。**

**可执行动作包 ✅**：三年 909 条建议**全部已决策**（`expert_decision_status` 只有 accepted/rejected 两个取值——决策中心的"待决策"这一态在语料上从未出现过），而产品的状态机规定动作包**只能在决策之前**生成（决策后 `ACTION_PACKAGE_LOCKED`）且必须引用已发布的证据快照。所以正确的语料形态就是：在已发布 v2 快照的任务上各留一条**待决策**建议并为它生成真实动作包。**前置条件一条都没有放宽**——当前值取自该任务的过程事实表、审批证据引用刚发布的那条 v2 快照、目标变量是字典声明的可操纵 MV。**实测 35 条动作包，全部挂在待决策建议上，哈希逐条复算一致。**

**这一步捞出两条旧语料的硬矛盾**（新门在旧交付库上已复现红态）：
- 🔴 **`action_target_type` 900 条写的是 `'field'`——不是 `ActionTargetType` 的合法取值**（枚举只有 `area`/`stage`/`unit`/`metric`）。绕过枚举直写表的代价，也正是 `recommendationActionService.build()` 一律判"只有测点变量建议可以生成可执行动作包"而拒绝的原因。
- 🔴 **`calcination_temp` / `dc101_top_pressure` / `c101_top_temp` 三个字典标着不可操纵（`is_manipulable=0`、`variable_role` 为空），语料却一直在建议"上调/下调"它们。** 四个位号是 TIC-1101 / TIC-2201 / PIC-1301 / TIC-1401，即四个控制回路的设定值，物理上就是操作员可调的 MV——**修的是字典**。旧注释写的"不把整个控制工程伪装成已完成"这条克制，与语料实际在做的事直接矛盾。
- 生成动作包时产品又当场拦下第三条：**`RecommendationActionError: 目标值与调整方向冲突`**。`suggestionDirectionForTarget()` 给 h101 恒定 `DECREASE`，而建议区间是围绕 historian 均值取的，当前值低于区间中点时"下调到中点"在物理上是上调。动作包的方向与目标值因此改为**由"当前值落在建议区间的哪一侧"确定**。（存量 900 条建议的 `action_direction` 与当时的当前值是否自洽**无法复算**——提出时刻的权威当前值没有留存，这条另行登记，见 R34。）

**⑤ `trust_score_breakdown_json` 明确保持为空 —— 这是"状态与载荷一致"，不是没做**

该列是 `ml/server.py` 里 `_compute_trust_score_5d` 的五维计算结果，只在真实模型调用返回时由 `bulkUpdateTrustScore` 写入。在 TS 侧另写一遍等于给同一个量造第二个真相源（本战线纪律四）。本包没有模型调用，故该列为空——与 R30 原文"要么补齐载荷，要么把状态改成与载荷一致的值"的第二条一致。

**完成门 `TC65-MECHANISM-HAS-DATA`**（`test/v65-r30-mechanism-has-data.js`，已接进 R6 + `v65-delivery-routing` 路由契约 + `package.json`）。判据一律**不断言表行数**：
- 映射回执经**真实服务入口**读回并逐条要求来源档案三元组；
- 质量例外要求两种处理状态并存、处理人 ≥ 2、且**不存在半处理行**；
- 证据引用逐条解析回真行、逐条复核时序，并要求**每个目标变量**都有建议引到经验和案例（只数总量挡不住"902 条里只有 1 条"，实测出现过这个状态）；
- 动作包哈希由产品自己的规范化函数复算、目标必须是可操纵 MV、引用的快照必须存在；
- 附加两条一致性断言：`action_target_type` 必须落在枚举内、建议目标必须是可操纵 MV。

**红态实测**（旧交付库）：五条全部复现——无 SCOPED 回执、无任何已处理例外、无任何携证据行、无任何动作包、`action_target_type` 越界 900 条。绿态实测见上。

**顺带修掉一处门的范围错误**：`TC65-WORKFLOW-BUSINESS-TIME`（R25）把**全部**建议数与 `expert_decision` 工作流日志数比对。待决策建议一进语料，这条计数断言就判红（935 ≠ 900）——而待决策建议本来就不该有决策日志。已限定为 `expert_decision_status <> 'pending'`，实测 900/900 逐条配对、跨度 1076.7 天。

**门禁实测（2026-08-18）**：
- `npm run verify:v65-delivery -- --db-path <新目录>/chemical-decision.db` 落盘 **EXIT=0**（含 `build` + `test:v65-heavy` + R6 全链）。R6 内 13 个子门收据齐全，`TC65-MECHANISM-HAS-DATA` = GREEN。
- R6 内的退化扫描（本轮起带 `--strict-exemptions`）：**扫描 177 表 / 588 列，命中 598 条全部匹配书面豁免，未决 0、僵尸豁免 0**；归档侧车 144 行、跨度 1087 天、3.97 行/月。
- `npm run test:v65-light` 落盘 **EXIT=0**：S6 演示隔离在新增的来源画像 / 映射 revision / 映射回执 / 质量滞后配置 / 工业限值上 `markerResidue=0`、`originResidue={}`。
- 完整 `npm run verify` 落盘 **EXIT=0**，主回归 **通过 1224 / 失败 0 / 跳过 33**。`test:docs-truth` / `test:doc-links` / `git diff --check` 均 0。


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

（每条须含：范围、根因、落地、**实测门与退出码**、剔除范围、越轴声明。）

### A0 · V6.5 激活门与状态源切换（2026-08-14，Claude Opus 5 主协调）

- **范围**：负责人 2026-08-14 明确从 V6.4 切换到 V6.5，不并行。本条只做状态源切换与入口文档对齐，不含任何数据生成。
- **切线时现读事实**（未沿用建单期数值）：迁移登记表末项 `v090`，与 `current-baseline:migration-head=90` 一致；Node `v24.14.1`、npm `11.11.0`、根与网关 Electron 均 `43.2.0`、应用版本 `1.1.5`，与基线四个机器标记逐项一致，**无漂移，故基线除活跃战线三行外未改动**。
- **落地（文件所有权）**：`docs/CURRENT_BASELINE.md`（`active-status` 标记 + 活跃/上一/上上一战线三行）、`CLAUDE.md`、`AGENTS.md`（当前活跃战线、强制阅读顺序、当前工作路由）、`docs/V6.4/list.md`（头部标为已归档、不再领项）、本文件（头部状态、A0 状态位、S11 裁定、本记录）。
- **负责人裁定同批落记**：`econ_prices` 加时间列走迁移（不用多账套绕），已写入 S11 规格与方案文件 §4.7。
- **实测门 TC65-GATE**（退出码单独落盘后回读，无尾接命令、未用管道判定）：`node scripts/docs-truth-check.js` exit 0；`node scripts/doc-link-check.js` exit 0（活跃范围零断链）；`git diff --check` exit 0。
- **先红证据（防恒真断言）**：三门全绿本身不能证明门在看新清单——切线前它看的是 V6.4。故做了一次反例：把本文件头部"门禁计数**和**耗时"改成"**与**耗时"（仅一字），`docs-truth-check` 立即 exit 1 并报 `活跃战线文档真值门：V6.5 list.md 未声明动态版本/迁移/门禁计数只维护在 CURRENT_BASELINE`；改回后 exit 0。这条证明 `active-status` 切换真实生效、且本文件已被门接管。
- **剔除范围**：本条不动 V6.4 任何任务状态位——V6.4 表内的 `✅` 是其自身完成门的历史证据，归档不改写历史。V6.4 的第三/四轴结论（`NO_FIELD_CONCLUSION` / No-Go）原样继承，不因归档而变。
- **越轴声明**：本条为文档与状态源变更，无代码、无数据产出，不构成任何现场或发布结论。

### S1 · 三处种子数据缺陷修复（2026-08-14，Codex 继续执行）

- **范围与根因**：修复新库/正式演示种子写入路径中的三处结构缺陷：任务创建没有稳定携带工艺归属；historian 导入批次与稳态窗种子没有写入 `process_code`；反馈样本直接写表，绕过 `closedLoopService.completeReview()` 的 A/B/C 分级。按任务书约束，没有对活动库的 320 条历史任务、1 条空关联稳态窗或 1 条空分级反馈做回填或重导。
- **落地**：`src/repositories/task-repository.ts` 在绑定生产批次时推导并校验 `process_code`，拒绝显式工艺不匹配；`src/services/production-batch-task-service.ts` 与 `src/services/historian-import-service.ts` 将真实工艺归属传入任务创建；`src/services/seed-data.ts` 为导入批次/确认稳态窗写入 `process_code`，并新增三条 `SYNTHETIC_DEMO` 闭环反馈样本，分别用 0/1、1/3、4/5 驳回比例，通过 repository + `closedLoopService.completeReview()` 生成 A/B/C，而非直接写 `sample_class`；`src/services/demo-data-service.ts` 增加这些样本及其子表的可逆清理；`src/shared/enums/task.ts`、`test/seed-needle-coke.js` 补齐演示任务来源/工艺字段。新增 [`../../test/v65-s1-seed-defect.js`](../../test/v65-s1-seed-defect.js) 与 `npm run test:v65-s1-seed-defect` 门禁。
- **关联回归修复**：S1 的无实际值闭环任务暴露了 `scaleupService.getLevelCurrentValues()` 按 `created_at` 盲取同工艺最新任务的问题；已在 [`../../src/services/scaleup-service.ts`](../../src/services/scaleup-service.ts) 增加三层真实数值存在性筛选，避免空壳反馈任务污染放大基准入口。该筛选不放松任何 S1 断言。
- **先红证据**：改动前只读复查活动库 `C:\Users\Administrator\AppData\Roaming\工智策\chemical-decision.db`（`user_version=90`、`quick_check=ok`）得到 `process_code IS NULL=320`、`steady` 行 `steady_state_window_id IS NULL=1`、`sample_class` 为空/非法=1，整体为 `RED`。该红态是任务书要求的错误行为对照；活动库未被用作绿态判据，且未触碰 R5 明确作废的 Excel 时序结论。
- **实测门与退出码**：`npm run build` exit 0；`npm run test:v65-s1-seed-defect` exit 0，隔离新库断言 `null_process_tasks=0`、确认稳态窗 1 条且实际关联 1 条、A/B/C 三条反馈样本全部合法（A=0/1、B=1/3、C=4/5，权重分别 1/0.5/2）；独立核心套件 `npx electron --no-sandbox test/run-tests.js` exit 0，汇总 `1224 passed / 0 failed / 33 skipped`；完整 `npm run verify` exit 0（验证器隔离目录运行，未写活动库）。完整门中迁移/故障注入日志属于既有反例测试，最终退出码为唯一通过判据。
- **活动库复核与迁移边界**：完整门后以只读方式复查活动库仍为 `user_version=90`、`quick_check=ok`、`320 / 1 / 1`、整体 `RED`，因此没有把旧存量伪装成已修复；旧 320 条仍按开发阶段规则留待清除重建。没有新增迁移、触发器或约束，迁移 head 保持 90；真实稳态行的非空关联由 `steady-window-batch-link-service.ts` 服务路径保证，`production_cycle` 容器行保留允许为空的语义。
- **剔除范围**：不退役 `tools/seeds/` 旧 Python 入口（留给 S2）；不扩展三年时序、批量任务/批次生成、能力门或 `production_ready` 证据（留给 S3~S8）；不回填/重导活动库，不采用任何已导入 Excel 时序样本作稳态窗或配对结论。
- **越轴声明**：本条只证明 V6.5 新库初始化与演示种子链的结构性缺陷已修复，以及仓库门通过；所有新增闭环数据均标为 `SYNTHETIC_DEMO`，不构成生产充分性、现场可用性、模型可上线或发布批准结论。

### S2 · 旧 Python 种子退役，仓内建立唯一生成入口（2026-08-14，Codex）

- **范围与根因**：旧 `tools/seeds/` 四个 Python 脚本直接操作 SQLite，绕过哈希规范化、枚举归一、服务层证据快照和闭环分级；它们与 v90/v91 结构已经脱节。新入口统一落在 TypeScript `seed-factory`，由真实 service/repository 链生成。
- **落地**：新增 `src/tools/seed-factory/{cli,service,types}.ts`，补齐 `npm run test:v65-s2-seed-entry`；四个 Python 文件加入 `DEPRECATED (V6.5 S2)` 声明，`tools/seeds/README.md` 说明退役路径，提交 `tools/seeds/GIT-RM-LIST.txt` 供负责人后续按清单 `git rm`，没有在本轮擅自删除旧文件。
- **先红证据**：S2 规格没有另设必须先跑出的恒红断言，不能伪造红数字；改前事实是四个旧入口仍可见且存在直写 SQLite 路径。S2 的反例边界由 `--dry-run` 不落库和双次同 seed 可复现断言守住。
- **实测门与退出码**：`npm run test:v65-s2-seed-entry` exit 0（内含 `npm run build` exit 0）。同一 seed 两次生成摘要一致：historian `600`、批次 `6`、任务 `456`（含锚点任务与生命周期任务）、反馈 `300`、预测 `800`；dry-run 前后输出目录不变，四个旧 Python 入口均有退役声明，数据集摘要一致。
- **剔除范围**：不在本条删除 Python 文件，不把 `dist/tools` 纳入安装包，不触碰活动用户库；三年数据与能力门由 S3~S12 的隔离门继续验证。
- **越轴声明**：本条产出及验证数据均为 `SYNTHETIC_DEMO`，只证明仓库唯一生成入口与可复现性，不构成现场或发布结论。

### S3 · 三年时序骨架（2026-08-14，Codex）

- **范围与根因**：旧数据工厂仅覆盖约 10 天，活动库实测生产证据又只集中在 2026-06-20 的 4.5 小时；时序没有能力门所需的跨年窗口。新增 `needle-coke-3y` 场景，跨度为 2023-09-01 至 2026-08-30 的 1095 天，并把 DCS/化验生成结果送入真实 historian 导入服务链，而非直接插入 `historian_samples`。
- **落地**：新增 `src/tools/data-factory/scenarios/needle-coke-3y.json`，更新 `model.ts`、`generate.ts`、`dataset-registry.json`，由 `seed-factory/service.ts` 使用半日片段调用 `historianImportService.importFile`；保留三个既有数据集哈希锚点不变。
- **先红证据**：改前场景规格为 `span_days=10`，活动库只读底账为 4.5 小时/106 个 historian 样本；该底账没有被拿来做绿态，也没有把已经导入的 Excel 时序样本用于稳态窗或配对判断。
- **实测门与退出码**：`npm run test:v65-s3-s5-corpus` exit 0（内含 `npm run build` exit 0）。`TC65-TIMELINE` 实测时序 `219000` 行，`first_at=2023-09-01T00:00:00`、`last_at=2026-08-30T23:30:00`、单一时间口径、坏时间 `0`；DCS 真实导入为 `210240` samples，最终 `historian_samples` 总量为 `219000`（另含 `8760` 条 LIMS/化验标签投影），批次 `2190`，数据集 SHA-256 为 `563b7564a059c67dcfe78af10ef737b3dd85b03880b059847278bd876c9db7a0`。
- **剔除范围**：不修改既有三个 frozen dataset hash，不回填/重导活动库，不复用 Excel 时序样本结论；本条只在隔离临时库生成并验证三年演示时序。
- **越轴声明**：时序均标为 `SYNTHETIC_DEMO`，跨年数量不等于现场连续运行证据，不构成现场或发布结论。

### S4 · 生产批次、稳态窗、血缘与原料域（2026-08-14，Codex）

- **范围与根因**：活动库原先只有 3 个生产批次、1 个稳态窗和 1 个原料域，不能支撑能力服务的批次独立性、运行域和原料域计算；生成器需要通过批次确认、稳态识别、谱系与证据快照服务形成可追溯事实。
- **落地**：`seed-factory/service.ts` 批量创建 2190 个批次，保留 A/B/C 三档质量、三类 `window_type` 和三类原料域；每个准入批次经真实血缘与 `productionEvidenceGateService.snapshot` 留证，并显式维护 `pack_id/data_origin`。
- **先红证据**：改前活动库只读底账的批次/稳态窗/原料域覆盖为 `3 / 1 / 1`；这只是待修错误行为的基线，不是本轮绿态判据。S4 门实际检查准入批次、稳态窗去重、原料域和血缘/快照关系。
- **实测门与退出码**：与 S3 同一隔离门 `npm run test:v65-s3-s5-corpus` exit 0。`production_batches` 为 `2190`（其中 A/B 准入 `2080`，质量等级 `3` 种）；去重稳态窗 `2190`、窗口类型 `3`、原料域 `3`、血缘缺失 `0`、权威生产证据快照 `2190`。
- **剔除范围**：不对活动库存量批次做回填，不把 Excel 样本重导后的派生稳态窗或配对结果带入结论，不扩展至真实工厂域配置。
- **越轴声明**：批次、稳态窗、血缘和证据快照均为 `SYNTHETIC_DEMO`，只证明仓库事实链能被真实服务填充，不构成现场验收或发布批准。

### S5 · 任务—建议—反馈—闭环预测业务链（2026-08-14，Codex）

- **范围与根因**：旧活动库只有极少闭环预测/反馈，任务状态没有跨 12 状态、跨 3 年的连续业务链；生成器原先还会把生命周期任务集中绑定到少数批次，不能代表完整时间轴。现按批次时间均匀铺开，并通过闭环服务生成建议、反馈、预测—实绩闭环与 DAG 证据。
- **落地**：`seed-factory/service.ts` 生成 450 条生命周期任务、2190 条批次证据锚点任务、300 条 A/B/C 反馈、800 条完整预测观察和真实 DAG/血缘产物；生命周期任务覆盖 12 个状态和 36 个自然月，闭环反馈使用 `closedLoopService.completeReview()`。
- **先红证据**：改前活动库只读底账为 1 条闭环预测、1 条执行反馈，任务又集中在三秒内生成的无工艺归属历史脚本数据；该错误样本没有作为新库绿态依据。
- **实测门与退出码**：`npm run test:v65-s3-s5-corpus` exit 0。报告任务总数 `2640`（`2190` 锚点 + `450` 生命周期），生命周期状态数 `12`、月份数 `36`；反馈 `300` 且分类 `300`、A 批次 `100`；预测 `800`、目标字段 `4`、月份 `36`、不完整 `0`；DAG 独立批次 `200`。
- **剔除范围**：不把“任务行数”当成能力门结论，不宣称预测准确率、现场闭环收益或模型上线资格；经济时间轴另由 S11 验证。
- **越轴声明**：所有任务链事实均为 `SYNTHETIC_DEMO`，不构成现场可用、生产充分或发布结论。

### S6 · 演示数据隔离与生产模式拒绝（2026-08-14，Codex）

- **范围与根因**：旧一键清理入口只覆盖旧演示表，无法识别 V6.5 `pack_id/data_origin` 形成的跨表事实链；若只清主表会留下外键子表、审计来源、ML 配置和授权域残留。新增按标记/来源动态枚举并按依赖顺序清理的入口，并保留幂等行为；生成器同时对 `PRODUCTION` fail-closed。
- **落地**：`src/services/demo-data-service.ts` 新增 `clearSyntheticSeedData()`，由原 `clearNeedleCokeDemoData()` 复用；v91 为核心生成表、模型/经济/ML readiness 表增加 `pack_id/data_origin` 溯源列，`seed-factory` 统一写入 `v65-needle-coke-3y/SYNTHETIC_DEMO`。
- **先红证据**：修复前运行 `test/v65-s6-red-before-fix.js`，生成批次 `6`，旧入口清理后残留 `6`，输出 `TC65-DEMO-ISOLATION-RED-BEFORE-FIX` / `result=RED`；这是实际错误行为，不是放松后的判据。
- **实测门与退出码**：`npm run test:v65-s6-demo-isolation` exit 0（内含 `npm run build` exit 0）。清理后 `markerResidue=0`、`originResidue=0`、经济孤儿 `0`、historian 来源孤儿 `0`，重复清理幂等；生产模式生成被 `RUNTIME_MODE_FORBIDDEN`（规则 `A-01①`）拒绝。
- **剔除范围**：只在隔离临时库演练，不删除活动用户数据，不把清理门改成只数主表，不把演示数据清理误作生产数据迁移方案。
- **越轴声明**：本条清理/拒绝证据针对 `SYNTHETIC_DEMO`，不构成现场或发布结论。

### S7 · 八个能力门达标验证（2026-08-14，Codex）

- **范围与根因**：补全数据后必须从 `mlReadinessService.getAll('needle_coke', model_registry_id)` 的真实返回值验证八项能力，而不能把表行数冒充能力达标；服务原口径需要有效样本、独立批次、时间跨度、运行域、原料域、质量和 evidence snapshot 同时可追溯。
- **落地**：`seed-factory/service.ts` 生成真实模型/训练快照、稳态特征、标签、DAG、机理/聚类/信任/SOP/资格/语料证据；`test/v65-s7-s10-capability.js` 只断言 readiness 服务返回的 `runnable`、质量阻塞和 `evidence_snapshot_id`。
- **先红证据**：门内把全部生成批次改为 `C` 后重新调用 readiness 服务，八项 `production_ready` 全部为假，出现 `QUALITY_GRADE_C` 阻塞，`redRunnableCount=6`；恢复等级后八项 `runnable` 恢复。这一反例验证的是当前错误行为，不是把门改松。
- **实测门与退出码**：`npm run test:v65-s7-s10-capability` exit 0（内含 `npm run build` exit 0）。基线返回 8 项且 `runnable` 全真、每项有 `evidence_snapshot_id`；S7 红态及恢复态均由 `mlReadinessService` 返回值判定。
- **剔除范围**：不调整 `capability-gate-contract.ts` 的 `runnableMinimum`，不以 `COUNT(*)` 替代服务实算，不把演示 readiness 字段外推成真实模型资格。
- **越轴声明**：八项能力只在 `SYNTHETIC_DEMO` 隔离数据上验证服务链活跃，不构成现场或发布结论。

### S8 · production_ready 两段结构性证据（2026-08-14，Codex）

- **范围与根因**：`production_ready` 之前不仅缺样本，还缺阈值配置和 OOD 验证运行两段结构性证据；只堆数据不能替代缺配置时的 fail-closed 语义。新增 v91 `ml_readiness_configuration`，按八项能力写入来源/版本/阈值和 OOD validation runs。
- **落地**：`src/main/migrations/v091.ts`、`src/services/ml-readiness-service.ts`、`src/services/model-qualification-service.ts` 与 `seed-factory/service.ts` 形成配置、OOD、资格评估和 readiness 回指链；测试分别压低八项 `max_ood_rate` 和删除八项配置。
- **先红证据**：在真实服务调用上把八项阈值降到 `0.001`，八项均报告 `OOD_RATE_EXCEEDED` 且不再 `production_ready`；删除全部配置后八项均 fail-closed 到 `PRODUCTION_THRESHOLD_CONFIGURATION_MISSING`。没有修改门槛算法或把断言改松。
- **实测门与退出码**：`npm run test:v65-s7-s10-capability` exit 0（内含 `npm run build` exit 0）。恢复原配置后八项均有绿色 readiness 结果和 evidence snapshot；两组反例的服务返回均符合上述阻断码。
- **剔除范围**：不把 `production_ready` 演示值写成现场批准，不补真实工厂 OOD 样本，不修改能力阈值算法，不用额外账套绕过 `econ_prices`/readiness 结构。
- **越轴声明**：S8 的 `production_ready` 只表示演示数据上的判定链可运行，全部产物为 `SYNTHETIC_DEMO`，第三轴仍为 `NO_FIELD_CONCLUSION`。

### S9 · 基础信息补全（2026-08-14，Codex）

- **范围与根因**：活动库底账仍有活跃图谱节点工艺归属空缺、字段语义未收口、位号映射/质量滞后配对和职责授权域不足，导致能力事实不能正确按工艺和角色消费。生成器补齐语义修订、图谱归属、最小职责账号/作用域、映射、周期/标签配对、来源档案和模型配置。
- **落地**：`seed-factory/service.ts` 调用 `industrialSemanticService.revise`、来源档案/映射治理和真实对齐服务；S9 相关表均带 pack/origin 归属，四个 named users 分配最小 scope，不创建生产管理员替代职责分离。
- **先红证据**：方案底账记录活跃 `cp_graph_nodes` 有 `32` 行 `process_code IS NULL`，且旧入口的位号映射、质量滞后配对等表为空；这些存量事实只作为修复前对照，未被回填为绿态。
- **实测门与退出码**：`npm run test:v65-s7-s10-capability` exit 0。四个必需语义字段均有非 UNKNOWN、非 DRAFT 语义和追加修订；活跃图谱节点缺工艺数 `0`；四个职责账号和作用域存在；位号映射 `8`、质量滞后配置 `4`，标签配对、周期特征、来源档案/映射 revision、模型配置均由门核实为非空。
- **剔除范围**：不回填活动库 32 个旧节点，不把演示账号当作现场人员，不扩展真实组织权限矩阵或现场工艺语义审批。
- **越轴声明**：S9 仅补齐 `SYNTHETIC_DEMO` 基础信息和授权测试事实，不构成现场验收、生产授权或发布结论。

### S10 · 空表补全（2026-08-14，Codex）

- **范围与根因**：专家经验、脱敏映射、因果边、特征谱系、分群标签、预测偏差和反哺语料此前为空或没有真实上游动作；若直接填数会掩盖能力链断点。现将能由能力服务产生的结果从真实动作产出，其他确需种子化的条目标明 synthetic 来源。
- **落地**：`seedFactoryService.ensureClosedLoopArtifacts()` 生成聚类标签、偏差重算、特征消费谱系、真实预测结果/样本池/语料，并通过闭环、因果、经验和映射服务生成其余条目；测试区分能力产品与种子化表。
- **先红证据**：改前方案底账明确上述空表为零，且分群标签/预测偏差/特征谱系没有上游产出；本门不接受只插入 `COUNT(*)` 的假绿，要求测试能指出真实服务产物集合。
- **实测门与退出码**：`npm run test:v65-s7-s10-capability` exit 0。能力产出：`pred_bias_state=1`、`feature_lineage=8`；明确种子化的演示产物：分群标签 `240`、专家经验 `108`、任务字段映射 `96`、因果边 `122`、预测结果 `300`、ML 池样本 `120`、蒸馏语料 `36`，全部非空且由门检查 pack 归属；种子化记录不冒充能力实时输出。
- **剔除范围**：不把空表非空等同于模型质量，不回填活动库，不宣称因果边已得到现场验证，不把种子化专家经验冒充真实专家签字。
- **越轴声明**：S10 产物均为 `SYNTHETIC_DEMO`；能力产物的仓库门通过不构成现场或发布结论。

### S11 · 经济与审计时间轴（2026-08-14，Codex）

- **范围与根因**：旧 `econ_prices` 只有账套/条目二维唯一形状，经济计算服务会把整账套价格读成一个 Map，无法按批次时点消费历史版本；同时历史审计没有跨年归档分布。按负责人裁定走 v91 迁移，把价格主键改为 `(book_id,item_code,effective_at)`，并让计算、批次快照和 IPC 写入/读取全部使用生效时点。
- **落地**：新增 `src/main/migrations/v091.ts`；更新 `economic-calc-service.ts`、`batch-economic-accounting-service.ts`、`src/main/ipc/econ.ts` 和审计写入，使价格快照记录 `task_effective_at`；seed factory 生成 36 个月价格版本、36 次真实经济运行/快照，并把历史审计前缀放在运行时 bootstrap 审计之前，供真实归档维护搬运。
- **先红证据**：首次 S11 隔离门在修正前真实返回 `archiveOldAuditLogs().archived=0`，原因是运行时初始化审计先于生成器写入，所谓历史前缀排在当前启动审计之后，不能落入 90 天外窗口；回查后修正数据放置位置，未把归档断言改松。另保留“未来价格不得污染过去任务、过去生效期价格改变毛利”的时态反例。
- **实测门与退出码**：`npm run test:v65-s11-economic-audit` exit 0（内含 `npm run build` exit 0）。价格生效版本 `36`、价格明细 `108`、经济运行 `36`、经济快照 `36`；未来版本被忽略且修改历史生效期价格使毛利改变；首次维护归档 `36` 条，主库由 `7258` 保留近期 `7222` 条，归档库为 `36` 条，归档跨度 `1066` 天，主库 `integrity_check=ok`。
- **剔除范围**：不修改活动库经济数据，不用多账套模拟时间，不把历史 Excel 时序导入结论用于经济/稳态判断，不把演示经济结果当作财务确认。
- **越轴声明**：经济运行、价格版本和跨库审计均为 `SYNTHETIC_DEMO`，只证明仓库时间态与审计归档链可运行，不构成现场或发布结论。

### S12 · 交付通道（2026-08-14，Codex）

- **范围与根因**：三资产恢复链必须把主库、审计归档库和 ML 侧车视为一个不可拆包；缺任一成员时要在交换前 fail-closed，完整恢复后 readiness 服务返回不能漂移。S12 在隔离临时 userData 做了加密打包、缺 ML 成员拒绝和干净目标恢复演练。
- **落地**：新增 `test/v65-s12-delivery.js` 与 npm 脚本；复用现有 `backupService` 的 `.cdbenc`、`.archive.cdbenc`、`.mlbak` 三资产签名/哈希/quarantine/回滚链，并将 ML 路径定向到隔离 `userData/ml/models`，确保开发仓库 `ml/models` 不成为打包输入。
- **先红证据**：门内先将 `.mlbak` 重命名为缺失成员，再调用真实 `restoreBackup`；返回失败且错误明确指出 ML/资产，现有目标未切换。该反例保留缺件时的当前错误行为，不把失败改成“尽力恢复”。
- **实测门与退出码**：`npm run test:v65-s12-delivery` exit 0（内含 `npm run build` exit 0）。主库、归档库、ML 三文件均存在且完整性校验通过，三者 `backupId` 相同；打包前 ML 目录为空；归档前搬运 `36` 条；缺件拒绝为真；干净目标恢复 `success=true/state=COMMITTED`，恢复后 readiness 仍为 `8` 项且服务摘要一致。
- **剔除范围**：这是隔离临时库/临时 ML 目录的仓库演练，不是现场介质恢复、签名发布或灾备 RTO/RPO 验收；不写活动用户库，不提交或推送 Git。
- **越轴声明**：三件套和恢复产物均为 `SYNTHETIC_DEMO` 演示/测试资产，不构成现场可恢复性、生产发布或最终 Go/No-Go 结论。

### R0 · 主协调者复核修正（2026-08-15，Claude Opus 5 主协调）

- **范围**：对 S2–S12 交付做独立复核（只读取证 + 独立复跑 `test:v65-s7-s10-capability`），并直接修掉复核暴露的三条；其余五条（R1~R6）登记退回。
- **复核确认成立的**（逐条独立验证，不采信汇报文字）：三个 frozen dataset hash 确未改动，只新增 `needle-coke-3y`；S1 门确按 A/B/C 三种驳回比例（`0/1`、`1/3`、`4/5`）各验一次且同时断言 `sample_class` 与 `sample_weight`；S7 门确断 `mlReadinessService` 返回值而非 `COUNT(*)`；S6 先红确为真跑（真生成 → 调旧清理入口 → 断言残留 > 0）；`v052` 的 forward-columns 追加沿用既有机制、未放松断言；seed-factory 确经 `historianImportService.importFile/detectSteadyWindows`、`closedLoopService.completeReview`、`productionEvidenceGateService.snapshot`、`economicCalcService.snapshot`、`recordSeedRevision` 等真实入口。
- **独立复跑收据**（主协调者本机实跑，非转述）：`test:v65-s7-s10-capability` exit 0，八项 `runnable` 全真；`production_ready` 为 **5 真 3 假**（`dag`/`trust_score`/`sop_envelope` 分别被自己冻结的 `TIME_SPAN_INSUFFICIENT`、`EFFECTIVE_SAMPLE_COUNT_INSUFFICIENT`、`INDEPENDENT_BATCH_COUNT_INSUFFICIENT` 挡下）——**这条证明阈值不是凑着能过的数字**，是本次复核最重要的正向证据。
- **修正一（P0，门未接链）**：七个 `test:v65-*` 门此前**未被任何门链引用**（`verify` / `verify:body` / `test:quality-gates` / `ci:pr` / `verify:nightly` 全部零命中），`npm run verify` exit 0 从未跑过任何 V6.5 门。已按耗时分级接入：轻量三门（`span=3`：S1/S2/S6）经新增的 `test:v65-light` 挂进 `test:quality-gates`（即 `verify` 链）；重量四门（`span=1095`，单门约十分钟：S3-S5/S7-S10/S11/S12）经 `test:v65-heavy` 挂进 `verify:nightly`。同时按仓库既有惯例摘掉七个脚本内嵌的 `npm run build &&`（链上已统一构建，内嵌会造成七次重复构建）。`test/v65-s6-red-before-fix.js` 是修复前红态记录、修复后必然失败，**有意不接链、不设 npm 脚本**。
- **修正二（P1，迁移重解析风险）**：`v091.ts` 的 `econ_prices` 建表重建法裸跑 `ALTER TABLE … RENAME`，未包 `PRAGMA legacy_alter_table`——与 `v042`/`v049`/`v085` 三个同类迁移的既定做法相反，而 `v085` 的注释已写明理由（RENAME 会重解析整个 schema，老库升级链上一处既有损坏触发器会炸出与本迁移无关的报错）。正向迁移与 `V91_REVERSE_SQL` 的 RENAME 均已包上，用完立刻关回。新装库不受影响，风险面是**存量库 v90→v91**，即现场已装机器。
- **修正三（P1，死变量当反例）**：S7 完成门 ④ 原文"八项必须重新变红"**不可满足**，且实现里把 `redRunnableCount` 算出来后未作任何断言（死变量）。不可满足的根因在服务实现：`dag` 走 `deriveDagEvidenceSummary` 只按 `process_code` 过滤、全程不读 `data_quality_grade`；`model_qualification` 直接 `COUNT(model_qualifications)`，同样不看批次等级。**这是主协调者在建单期写错的规格，不是执行方的偏差**；执行方已在 S7 完成记录中如实登记 `redRunnableCount=6`。现改为 `assert.strictEqual(redRunnableCount, 6)` + `assert.deepStrictEqual(stillRunnable, ['dag','model_qualification'])`，写死 6 而非 `>=6`：将来若某项能力开始跟随批次等级、或第三项变得免疫，本断言都必须红，那是能力语义变化，需要人判断。
- **实测门 TC65-REVIEW-FIX**（退出码单独落盘后回读，未用管道判定）：`npm run build` exit 0；`npm run test:v63-q1-migration-reliability` exit 0（v91 改动后）；`npm run test:v65-light` exit 0（三门均产出真实收据 `TC65-SEED-DEFECT` / `TC65-SEED-ENTRY` / `TC65-DEMO-ISOLATION+TC65-PRODUCTION-REJECTION`，且已在无内嵌 build 的链上形态下运行）；`npm run test:v65-s7-s10-capability` exit 0（新断言生效后复跑，`redRunnableCount=6` / `result=GREEN`）；`node scripts/test-exit-code-census.js` exit 0；`docs-truth-check`、`doc-link-check`、`git diff --check` 均 exit 0。**完整 `npm run verify` 本轮实测 exit 0**，主回归 `1224 通过 / 0 失败 / 33 跳过 / 共 1257`；日志内确认三条 V6.5 收据均在链上产出，且日志尾部即为新接入的最后一道门——证明接线真正跑穿，不是只在 `package.json` 里写了一行。
- **新断言的反例验证**（防恒真，本条是 TC65-REVIEW-FIX 的核心证据）：把期望值临时改成 `7` 后整门复跑，实测 **exit 1** 并抛出 `AssertionError: 全 C 后应恰好 6 项失去 runnable，实际 6`，改回 `6` 后恢复 exit 0。这同时坐实两件事：新断言是活的（不是算了不判），以及 v65 测试段的失败退出码能真正传出——该测试用 `finally { app.quit() }` + `.catch(app.exit(1))` 的形态，正是仓库记录过的"`app.quit` 吞退出码"高危写法，此处实测未被吞。
- **剔除范围**：R1~R6 六项由本次复核暴露但**不在本条修复范围内**——R1~R4 触及生成逻辑与门断言对象，退回执行方；R5 是披露补正；R6 必须排在 R1~R4 之后，否则产出的库会带着坍缩的 DAG 时间轴与只有 2 类的工况域。本条不动任何 S1~S12 的状态位：那些 `✅` 是各自完成门在当时的证据，复核发现的是**新增缺陷**，不是推翻既有收据。
- **越轴声明**：本条为门链接线、迁移 PRAGMA 与测试断言修正，无新增数据产出。第三轴仍为 `NO_FIELD_CONCLUSION`，第四轴仍为 No-Go。未执行 Git commit/push。

### R1 · DAG 证据时间轴修复（2026-08-15，Codex）

- **根因与修复**：原实现把反馈/因果事件的时间写成生成时的当前时间，导致 `deriveDagEvidenceSummary()` 看到的 502 个事件只跨 `0.002` 天；反馈槽位也集中在时间轴前段。现改为用所属生产批次的 `start_time/end_time` 锚定反馈建议与因果边，并把 300 个真实 `completeReview()` 反馈槽位按三年批次时间轴交错铺开（A/B/C 各 100），保留一个真实 `review_completed` 状态。
- **先红与反例**：在修复前只加入首条当前错误行为断言，`npm run test:v65-s3-s5-corpus` 实测 exit 1，错误为 `TC65-DAG-TIMESPAN 证据跨度不足: 0.002`。修复后的 S3 门又将全部拒绝建议时间临时坍缩到当前时刻，实测 `collapsedDag.time_span_days=0`，且 readiness 返回 `TIME_SPAN_INSUFFICIENT`；反例之后恢复原值。
- **实测门与退出码**：`npm run test:v65-s3-s5-corpus` 最终 exit 0（退出码单独落盘后回读）；DAG `effective_event_count=502`、重复事件 `3`、独立批次 `200`、变量 `503`、证据跨度 `1088` 天，readiness 的 `dag` 不再含 `TIME_SPAN_INSUFFICIENT`。同一门同时承载 R2/R3 的最终收据。
- **边界**：三年时间轴仍是 `SYNTHETIC_DEMO`，没有用活动库或已导入 Excel 样本推导现场结论；R1 只闭合合成演示数据的时间证据链。

### R2 · 准入工况域修复（2026-08-15，Codex）

- **根因与修复**：原批次等级条件先命中 `n % 10 === 0` 的 C 级分支，导致第三种窗口类型只落在 C 级批次；表级窗口计数为 3，却不代表能力准入样本有 3 类。现把 `n % 20 === 0` 的 upset 批次明确设为 B 级，并让 A/B 准入批次覆盖三种窗口类型；S3 不再用表级 SQL 冒充能力事实，改断 `mlReadinessService.getAll()` 的 `operating_domain_count`。
- **实测门与退出码**：随 `npm run test:v65-s3-s5-corpus` exit 0 复核；总批次 `2190`、准入批次 `2080`、等级 `3` 类，八项 readiness 的 `operating_domain_count` 均为 `3`，`TC65-DOMAIN-REAL` 通过。
- **边界**：`operating_domain_count=3` 是合成数据在当前能力服务口径下的可运行证据，不等同现场工况覆盖充分性或 `production_ready` 全部为真。

### R3 · 有效样本断言接链（2026-08-15，Codex）

- **根因与修复**：预测表的 800 行中有 80 行属于 C 级批次，表行数不能代表 `trust_score` 的有效样本。现让预测观测只锚定 A/B 准入批次，并把 S3 能力断言改为直接读取 readiness 的 `trust_score.effective_sample_count`；表级总行数只作为观察性一致性检查，不再作为能力门目标。
- **实测门与退出码**：`npm run test:v65-s3-s5-corpus` exit 0；预测观测 `800` 行、目标 `4` 个、覆盖 `36` 个月、不完整 `0`，readiness `trust_score.effective_sample_count=800`，`TC65-ASSERT-TARGET` 通过。
- **边界**：有效样本达到门槛不代表模型已取得现场验证或上线批准；来源仍为 `SYNTHETIC_DEMO`。

### R4 · 能力产出/种子化产物归桶修复（2026-08-15，Codex）

- **根因与修复**：`cp_cluster_labels`、`causal_edges` 等记录是 seed-factory 的明确演示种子化落库，不是由能力服务实时推导的结果；原收据把它们误列在能力产出桶。现将收据分成两个桶，并在源码注释中明确 `SYNTHETIC_DEMO` seedized 语义；`pred_bias_state` 保持能力产出，`feature_lineage` 也保留在能力桶。
- **能力产出桶**：`pred_bias_state=1`、`feature_lineage=8`。
- **种子化产物桶**：`cp_cluster_labels=240`、`expert_experiences=108`、`task_field_mappings=96`、`causal_edges=122`、`ml_prediction_results=300`、`ml_pool_samples=120`、`distillation_corpus=36`。
- **实测门与退出码**：`npm run test:v65-s7-s10-capability` exit 0；门同时复核八项 readiness 全部 `runnable=true`、有效 DAG 跨度 `1088` 天、`trust_score` 有效样本 `800`，`TC65-PRODUCT-ORIGIN` 通过。
- **边界**：种子化桶非现场专家签字、非现场因果发现、非模型质量结论；能力桶通过也不改变第三/第四轴边界。

### R5 · 披露补正（2026-08-15，Codex）

- **阈值来源契约**：S8 原规格曾要求把 `ml_readiness_configuration` 段放进 `model_qualifications.validation_metrics_json`；实际实现改为独立 `ml_readiness_configuration` 表，`src/services/ml-readiness-service.ts` 的 `loadThresholds()` 只从该表读取，旧 JSON 路径作废，缺配置时 fail-closed。该变更是能力门机制的契约变化，已在本记录登记。
- **标签配对算法契约**：`src/services/steady-alignment-service.ts` 的 `alignLabelToWindows()` 对按时间有序窗口使用二分查找裁剪候选范围；检测到窗口乱序时退回原全量扫描语义。算法变更不放宽时滞、工艺、事件阻断和 I4 元数据校验。
- **`219000 → 210240` 口径**：这不是落库丢失。最终库按包查询为 `219000` 行，其中 DCS 导入链为 `2190` 个半日文件 × `24` 个采样点 × `4` 个 DCS 测点 = `210240` 行；每个批次另有 `4` 个 LIMS/化验标签，经 `observationIngestionService.ingestObservations()` canonical 写入并投影到 `historian_samples`，为 `2190 × 4 = 8760` 行；两者合计 `210240 + 8760 = 219000`。因此旧汇报把 DCS 原始导入量当作 historian 总量，才产生了所谓 4% 缺口。
- **门**：本条为披露补正，事实由 R6 最终库只读查询和 `TC65-FIELD-ARTIFACT` 收据复核；不把上述口径推导为现场数据质量结论。

### R6 · 显式现场交付库与三件套（2026-08-15，Codex）

- **交付路径**：在 R1–R4 收口后，用真实 `electron --no-sandbox dist/tools/seed-factory/cli.js --scenario needle-coke --span-days 1095 --seed 76543210 --db-path ...` 生成持久库，不使用当前活动 userData 或临时目录。最终接受路径为 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r6-final-3`；主库为 `chemical-decision.db`，三件套位于 `backups\`，完整收据为 `v65-field-artifact-manifest.json`，独立恢复校验目录为 `restore-check\`。
- **最终门与退出码**：`npm run build` exit 0；`npm run test:v65-r6-field-artifact -- --db-path E:\GitHub\Cogni-G-field-delivery-2026-08-15-r6-final-3\chemical-decision.db --backup-dir E:\GitHub\Cogni-G-field-delivery-2026-08-15-r6-final-3\backups` exit 0，退出码文件回读为 `0`。CLI 子进程 exit `0`，主库 `user_version=91`、`quick_check=ok`、`historian_samples=219000`、`production_batches=2190`、`steady_state_windows=2262`、`economic_prices=108`；八项 readiness 全部 runnable、工况域各 `3`，DAG 跨度 `1088` 天且无时间轴阻断，trust score 有效样本 `800`。
- **三件套收据**：共同 `backup_id=aee57b52-5635-48be-9a1d-e733dc17ec70`。主库备份 `backups\v65-field.cdbenc`（`169797750` bytes，SHA-256 `68a441c4a268da96b922893497291cefdb3e4200ef017fc5426a0db163d20a8c`）；归档库备份 `backups\v65-field.archive.cdbenc`（`59521` bytes，SHA-256 `a20e56308d8cbf8d84a2b82dbc3b439da3d698db8a1d3a2dd13f9014610ccba1`）；ML 侧车 `backups\v65-field.mlbak`（`9964508` bytes，SHA-256 `6b13e1db23846e464ef90b2cccfc903684377e90097940d39399b2a4949ceba7`）。三件套逐件 `valid=true`。
- **恢复证据**：复制同一发布上下文的 `backup-trust-anchor.v1.enc` 到 `restore-check` 后，调用真实 `restoreBackup`，返回 `success=true/state=COMMITTED`；恢复前后 readiness 摘要相等，`restore-check\ml\models` 存在。首次恢复演练中出现的 trust-anchor、恢复目录和开发态 ML 路径问题均保留为失败诊断，未把失败改报成绿；最终修复为显式 `ML_MODEL_DIR` 隔离和源/目标同锚校验。
- **产物与边界**：manifest 中明确 `data_origin=SYNTHETIC_DEMO`、`conclusion=NO_FIELD_CONCLUSION`。R6 是仓库交付物和恢复可重复性证据，不是现场权限、真实介质、RTO/RPO、生产发布或最终 Go/No-Go 验收。活动用户库仍未被演示数据改写，迁移 head 为 `v91`，未执行 Git commit/push。
- **为什么 `test:v65-r6-field-artifact` 不接门链**（主协调者 2026-08-15 复核补记）：该门强制要求 `--db-path` / `--backup-dir` 两个外部路径参数，且会**拒绝覆盖已存在的交付目录**——它是一次性产物生成与校验工具，不是可重复运行的 CI 门。接进 `verify` 链会在干净检出上因缺参数直接失败。与 `test/v65-s6-red-before-fix.js`（修复前红态记录）同属**有意不接链**，此处显式登记，避免下一次复核重新把它当成"孤儿门"提一遍。

### R7 · 交付库真实登录入口修复（2026-08-15，Codex）

- **范围与根因**：R6 交付库的五个合成账号都写入字面量 `SYNTHETIC_DEMO_SEED_FACTORY_ONLY`；`auth:hasUsers` 因已有用户显示登录表单，但 `auth:login` 对占位串执行 Argon2 校验时抛 `Invalid hash`，因此用户入口实际不可用。
- **先红证据**：使用旧交付副本 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r6-final-3`，`node test/v65-r7-r10-ui.js --artifact-dir ... --mode red-r7` 真实提交可见登录表单，输出 `TC65-FIELD-LOGIN / RED / ipc=auth:login / Invalid hash`，该“应红”夹具 exit `0`。
- **落地**：新增 [`../../src/main/auth-password.ts`](../../src/main/auth-password.ts)，集中维护 `parallelism=1, iterations=3, memorySize=65536, hashLength=32` 和 Argon2id 哈希封装；`src/main/ipc/auth.ts` 保留 `ARGON2_PARAMS` 导出位置但改从单一来源取值；seed-factory 为五个保留演示账号写入真实 Argon2id 哈希，演示口令为 `V65SeedAdmin@2026!`。
- **实测门与退出码**：R6 重新生成的最终副本 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r7-final-3` 中，`npm run test:v65-r6-field-artifact -- --db-path ... --backup-dir ...` exit `0`，其中真实窗口门 `TC65-R7-R10-UI` exit `0`：可见登录成功；同一表单/同一 `auth:login` IPC 在临时副本把哈希改回占位串后失败并保留错误；R6 manifest 已写入演示账号与 `SYNTHETIC_DEMO` 范围。
- **剔除范围**：只在交付生成副本和 UI 门的临时副本中验证，不修改活动用户库；明示口令只属于本交付副本演示账号，不是现场或生产凭据。
- **越轴声明**：真实登录入口闭合不构成现场身份体系、生产凭据或发布批准；产物仍标记 `SYNTHETIC_DEMO` / `NO_FIELD_CONCLUSION`。

### R8 · 就绪度真实渲染路径修复（2026-08-15，Codex）

- **范围与根因**：`page-ml-monitor.js` 原来调用 readiness IPC 时只传 `process_code` 和 `capability`，省略了阈值查询所需的 `model_registry_id`；服务层因而稳定回到 `PRODUCTION_THRESHOLD_CONFIGURATION_MISSING`，界面永远只有“仅技术可运行”。
- **先红证据**：旧交付副本用合法 Argon2 哈希仅解除 R7 登录阻塞后，`node test/v65-r7-r10-ui.js --artifact-dir ... --mode red-r8` 的真实页面输出三张卡均为 `productionReady=false, technicalOnly=true, missingConfig=true`，夹具 exit `0`；判据未放松。
- **落地**：默认真实 renderer 路径先经 `window.api.modelRegistry.list(processCode)` → `modelRegistry:list` IPC 选择 `status='active'` 的模型，再把其 id 传给三张 `window.api.ml.readinessGet` 卡片；没有 active 模型时渲染“尚无已发布模型 / 暂不能评估生产证据”，不伪报配置缺失。既有 `_mlReadinessGetFn` 测试替身只用于布局测试，未替代生产路径。
- **实测门与退出码**：同一 `TC65-R7-R10-UI` exit `0`：证据充分交付库三张卡全部 `productionReady=true`；隔离副本停用配置后三张均回到 `PRODUCTION_THRESHOLD_CONFIGURATION_MISSING`；恢复配置并退休 active 模型后三张均出现 `no_active_model=true` 的如实文案，缺失码为 `0`。这三组均通过真实 renderer → preload → IPC 路径。
- **剔除范围**：只修复模型治理页面的模型 ID 传递和无 active 模型展示，不调 readiness 阈值、不把八项服务结果行数当能力结论；活动用户库未修改。
- **越轴声明**：三张合成数据卡片达到 `production_ready=true` 只表示当前演示副本满足服务口径，不等于现场模型发布或生产批准。

### R9 · 任务编码业务日期锚修复（2026-08-15，Codex）

- **范围与根因**：旧生成器所有批量任务编码取 `new Date()` 的生成日，旧交付副本 `2640` 条中 `2568` 条与自身 `created_at` 月份错位，首行是 `AT-20260815-E460A707` / `2023-09-01T00:00:00`。
- **先红证据**：对旧交付副本运行 `node test/v65-r7-r10-ui.js --artifact-dir ... --mode red-r9`，输出 `TC65-CODE-DATE / RED / task_count=2640 / mismatch_count=2568`，exit `0`；这是修复前实际交付库的错误行为，不是放松判据后的模拟红点。
- **落地**：`TaskRepository.generateTaskCode(at)` 接受业务时间；seed-factory 的批次锚任务和生命周期任务在创建时传入各自历史业务时间，任务编码前缀与最终 `created_at` 同轴。`analysis_tasks.task_code TEXT NOT NULL UNIQUE` 原约束保留；新增同日期碰撞时最多重试 8 次后缀的处理，非 task-code 约束错误仍原样抛出。IPC 入口剥离内部 `business_at`，避免渲染进程伪造历史日期。
- **实测门与退出码**：`TC65-R7-R10-UI` 随 R6 集成门 exit `0`：合成任务 `2640` 条、日期前缀覆盖 `36` 个月、非法编码 `0`、与 `created_at` 月份错位 `0`；临时副本把所有日期坍缩回生成日后，同一判据变红 `2568` 条。
- **剔除范围**：不回填旧活动库任务编码；不改变任务编码唯一约束，不将表行数当成 readiness 能力判据；旧 Excel 时序样本未参与任何 R9 判断。
- **越轴声明**：36 个月编码一致性是合成交付副本的数据整形证据，不构成现场业务时间治理或生产历史结论。

### R10 · 驾驶舱真实首屏取证（2026-08-15，Codex）

- **范围与结论**：本条按规格作为取证任务执行，不预判缺陷。真实登录后先离开任务中心，再点击实际导航项 `.nav-item[data-page="page-dashboard"]`，确认 `#page-dashboard.active` 后按 `0/100/250/500/1000/2000/4000/8000/12000ms` 采样骨架、主网格和图谱加载插槽。
- **实测门与退出码**：`TC65-R7-R10-UI` exit `0`；最终页面 `hasGrid=true`、`skeletonCount=0`、`graphLoading=false`、`page_errors=[]`、`console_errors=[]`。最终交付收据显示从真实点击到首个“主网格已形成且无骨架/图谱加载”采样为 `493ms`，t+0 到 t+12000 的 9 个采样点全部已填充；最终截图写入 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r7-final-3\r7-r10-evidence\dashboard-final.png`。
- **对 4300ms 的解释边界**：本次校准旅程没有复现 4300ms；旧探针曾混入启动/页面恢复等待且没有稳定确认激活页，不能把它拆成某个内部请求耗时。当前可证事实是本次真实点击后的 `493ms` 首次可见完整网格，不能把该值外推为所有机器的固定性能承诺。
- **剔除范围**：没有把驾驶舱转写成缺陷，没有修改 dashboard 数据聚合或阈值；未执行活动用户库清理或重建。
- **越轴声明**：R10 只证明合成交付副本上的一次真实窗口测量，不构成现场性能、容量、长期稳定性或发布 Go/No-Go。

### 第三轮非规格变更登记（2026-08-15，Codex）

- `src/main/auth-password.ts`：为满足“生成器与登录端同源 Argon2 参数”新增共享密码哈希模块；`auth.ts` 只保留兼容导出，不改变登录协议。
- `TaskRepository`：为保留 `task_code UNIQUE` 增加同业务日期后缀碰撞重试；IPC 入口剥离仅供内部生成器使用的 `business_at`。
- `test/v65-r6-field-artifact.js` / `test/v65-r7-r10-ui.js` 与 package script：把真实登录、就绪度 renderer 旅程、R9 反例和 R10 取证接入 R6，并记录演示账号、截图、错误数组和时间曲线。
- 夹具兼容性修正仅作用于测试：支持 Node/Electron 两种启动方式、使用隔离副本直接注入故障、用 `window.lockApp()` 表现真实锁屏，不改变产品业务路径。
- 本轮未新增数据库迁移，未修改活动用户库，未执行 Git commit/push。

### R11 · 主协调者第三轮复核修正（2026-08-15，Claude）

R7~R10 的实现与取证经独立复算全部成立（用户库 5 行哈希实测可验、2640 条任务 36 个月零错位、驾驶舱收据文本确有 339 在办 / 149 待介入 / 18 节点图谱 / 8-8 能力解锁）。本条只修三处复核发现，不改 R7~R10 的结论。

- **① 登记查询失败被改写成业务断言**（渲染层，与 R8 修的是同一类病）：`_mlUnwrapIpc` 对任何 `ok:false` 一律返回 `null`，R8 的新分支据此判定 `no_active_model`。于是会话过期的 `UNAUTHORIZED`、库异常的 `MODEL_REGISTRY_LIST_FAILED` 都会被显示成「该工艺尚无已发布模型」——把一次调用失败讲成一句关于工艺的事实。
  - **落地**：`page-ml-monitor.js` 拆出 `registryError` 状态，失败卡如实写「模型登记读取失败 / 读不到模型登记（{code}）…」；`id` 取不到正整数归为 `MODEL_REGISTRY_INVALID_ID`，同样不算"没有模型"。
  - **反例门**：`TC65-R7-R10-UI` 新增 R8-④，在隔离副本上 `ALTER TABLE ml_model_registry RENAME TO …`（`legacy_alter_table` 圈住）制造真实 `MODEL_REGISTRY_LIST_FAILED`。库里模型仍在且仍 `active`，因此断言是**两条**：`registryError` 恰好 3 张、`noActiveModel` 恰好 `0` 张——只断前者的话，把失败改写回"无模型"仍能过门。改名还原后必须回到 `productionReady===3`。
  - **operator 复核结论**：`modelRegistry:list` 要 admin 而 `mlReadiness:get` 只要 `requireAuth`，本以为是操作员回归；实查 `page-ml-monitor` 不在 `OPERATOR_VISIBLE_PAGES` 内且 `switchPage` 会弹模态拦截，**不存在该回归**，记此以免下轮重提。
- **② `--mode red-r8` 是修复前一次性收据，现在必然 exit 1**：主协调者用旧交付库 `…-r6-final-3` 实跑三个红态模式，`red-r7` exit `0`、`red-r9` exit `0`（2568 条错位）、**`red-r8` exit `1`**，同一旧库现在三张卡全 `production_ready=true`。原因是红点承载位置不同：red-r7/red-r9 的红点在**数据**里（占位哈希、坍缩的日期前缀），换成修好的代码照样红；red-r8 的红点在**代码**里，修完即不可复现。这反而是 R8 修复生效的证据——旧库从来不缺阈值配置，"配置缺失"纯属渲染层假象。防回退靠绿态的 `productionReady===3`，不靠该模式。已在测试文件头显式标注，避免下轮把它的 exit 1 当成回归。
- **③ 孤儿 npm 脚本**：`test:v65-r7-r10-ui` 不被任何链引用（R6 门是按文件路径 `spawn` 的），且裸跑必抛 `缺少 --artifact-dir 参数` exit `1`——一个永远跑不通的入口。已删除该脚本，运行方式写进测试文件头；与 `test/v65-s6-red-before-fix.js`（同样无 npm script）取齐。
- **越轴声明**：本条只修渲染层失败文案与门/脚本登记，不改 readiness 阈值、不改登录协议、不动交付库数据；未新增迁移，未执行 Git commit/push。

### R12 · 交付库经营价格覆盖（2026-08-15，Codex）

- **先红收据**：在旧交付副本 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r7-final-3` 上，`TC65-ECON-PRICE-COVER` 通过真实 renderer → preload → `dashboard:sceneSummary` 返回 `missing_price_count=6`、`missing_binding_count=0`，红点承载在旧交付数据而不是断言文本。
- **语义裁定与修复**：`dashboard:sceneSummary` 的缺价口径是“当前 active book 是否覆盖 `econ_items` 全集”；6 个内置 `demo_*` 维度仍是当前交付库的一部分，不能靠切换到停用账套或放宽阈值掩盖。因此在 `seed-factory` 的 active synthetic book 中为 6 个 `demo_*` 项补齐 36 个月的明确 `SYNTHETIC_DEMO` 月度价格，保留 `econ_prices` v91 时态表结构不变。
- **绿态收据**：新隔离交付目录 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r12-final-2` 的 `TC65-R12-R13` exit `0`；真实 dashboard 返回 `missing_price_count=0`、`missing_binding_count=0`。在同一临时副本删除 active book 的 `demo_fcc_slurry` 36 条价格版本后，真实返回重新变为 `missing_price_count=1`、`missing_binding_count=0`，再恢复临时副本，不修改交付源库。
- **边界**：R12 未回填活动用户库；活动用户库仍按纪律保持 v90。新交付库主库 `user_version=91`、`quick_check=ok`，生成数据标记 `SYNTHETIC_DEMO`，不推出现场或发布结论。

### R13 · 驳回沉淀链路空转（2026-08-15，Codex）

- **先红收据**：旧交付副本经真实 renderer → preload → `rule:countDraftRules` 返回 `draft_rule_count=0`；同一副本存在 `505` 条 rejected recommendations、`32` 条 manual rules。红点是当前数据/生成链路共同承载的错误行为，未放松“先红”判据。
- **根因与修复**：原合成闭环把 accepted/rejected 状态直接写入 recommendations，未走正式决策工作流，也没有调用沉淀入口；同时原有 900+ 建议的同一模式驳回率不足以达到既有 `≥3 且 ≥60%` 聚合门。现改为 `pending → recommendationDecisionWorkflowService.decide() → sedimentRejectionDrafts()`；保留 300 条 A/B/C 反馈的 `0/1、1/3、4/5` 既定比例，另在无执行反馈任务上用 repository 生成 3 条 `V65-SEDIMENT-*` 驳回来源建议，触发同一真实沉淀路径。
- **来源追溯与反例**：`aggregateRejectionPatterns()` 返回 rejected recommendation/task 主键；`ruleRepository` 将其写入草稿描述的来源标记，并且 `countDraftRules()` 只统计来源推荐仍存在、仍为 rejected、且对应任务仍存在的 disabled 草稿。新隔离交付库真实返回 `draft_count=1`，草稿 `id=44` 来源为 recommendations `910,911,912` / task `2644`，`source='auto_from_rejection'`、`enabled=0`。在临时副本删除这 3 条来源推荐后，真实 `countDraftRules()` 变为 `0`，反例成立。
- **完成门与边界**：`TC65-REJECTION-SEDIMENT` 已纳入 `test/v65-r12-r13.js`，与 R12 绿态门合计 exit `0`；未直接向 `constraint_rules` 写入 `source='auto_from_rejection'`，未启用草稿，未新增迁移，未修改活动用户库。

### 第四轮非规格变更登记（2026-08-15，Codex）

- 新增 [`test/v65-r12-r13.js`](../../test/v65-r12-r13.js)：只复制外部交付库到临时 userData，红态/绿态均从真实 renderer → preload → IPC 取数；故障删除只发生在临时副本。
- `DecisionInput.decision_at` 与 repository 的可选更新时间参数只供合成历史回放保留业务发生时间，避免正式工作流把三年事件压成当前时刻；普通用户决策不传仍使用当前时间。该修复直接保持了 R6 DAG 约 1090 天的时间跨度。
- R12/R13 未新增数据库迁移；活动用户库未回填、未重导，未执行 Git commit/push。

### R14 · 主协调者第四轮复核修正（2026-08-15，Claude）

R12/R13 的实现经独立复算成立：R12 用驾驶舱自身 SQL 复算为 `missing_price_count=0 / missing_binding_count=0`（活动账套 9 项 × 36 个月 = `324` 条，价格有形状、单位正确、覆盖 2023-09~2026-08），且**没有下调阈值或切换账套**；R13 把整个 900 条语料改走真实 `decide()` 工作流（原为直接 INSERT 终态）并调用 `sedimentRejectionDrafts()`，也**没有下调 `≥3 且 ≥60%` 聚合门**——真实语料 `h101_outlet_temp/increase` 是 `505/909=55.6%`，够不着，如实认了。本条只修三处复核发现。

- **① 🔴 `decision_at` 渲染层可伪造（P1）**：`recommendation:decide` 的 handler 把 `rest` 原样 `...(rest as any)` 展开进 `decide()`，preload 是 `decide(params: unknown)` 整包透传，`decideBatch` 同样直传 `inputs`。而 `decision_at` 写的是 `recommendations.updated_at`——**专家决策发生的时刻**。R9 已给 `task:create` 的内部 `business_at` 做过剥离，同一条纪律这里漏了。
  - **落地**：`rule.ts` 增 `stripInternalDecisionFields()`，单条与批量入口都剥离。
  - **反例门（非恒真，已实证）**：`TC65-R12-R13` 增 R14-①，经**真实 renderer** `window.api.recommendation.decide({... decision_at: '2000-01-01T00:00:00.000Z'})` 调用，断言三条缺一不可——调用必须真成功、`updated_at` 必须真被改写、且改成的不是伪造值。**第一版写成了恒真断言并已修**：交付库没有 `pending` 建议，不传 `expected_decision_status` 会被并发校验挡在写库之前（收据 `call.ok=false`），那样剥不剥离都"没被改成 2000 年"。修正后实测 `call.ok=true`、`updated_at` 由 `2026-08-28T13:36:00` 改写为服务端当前时刻；**把剥离回退后同一门实测 exit `1`，报错原文 `R14 渲染层伪造的 decision_at 被写进了 recommendations.updated_at：2000-01-01T00:00:00.000Z`**——洞是实的，断言也是实的。
- **② 🔴 R12/R13 门是完全孤儿（P1）**：`test/v65-r12-r13.js` 没有 npm script、不被 R6 spawn、不在任何链里——**谁都不会跑它**。已并入 `test/v65-r6-field-artifact.js`（抽出 `runSpawnedGate()`，与 R7~R10 同一路径按文件名 spawn），生成交付工件即连带验证经营价格覆盖与驳回沉淀，manifest 增 `econ_sediment_gate` 段。
- **③ 血缘写在用户可编辑的自由文本里（P2）**：R13 把 `[source_recommendations:...][source_tasks:...]` 塞进 `constraint_rules.rule_description`，而该列在规则中心详情面板**原样渲染**、在编辑抽屉进 **textarea 再原样存回**（`page-rules-center.js` 的 `erDesc`）——用户顺手删掉那段"乱码"，草稿就从驾驶舱待办里消失；且该组全部 rejected 主键都会进描述，`h101_outlet_temp` 一旦越过 60% 就是几百个 id 糊在人话里。
  - **落地**：新增迁移 **v92**（迁移 head `v91` → `v92`）建 `constraint_rule_rejection_sources` 关联表（`ON DELETE CASCADE`），把既有草稿的标记一次性搬进去并从描述摘除；`checkAndSeedRejectionDrafts` 改为草稿与来源**同事务**写入，一条来源都挂不上就整笔回退，不留没有依据的草稿。
  - **判据由 `all` 改为 `some`**：三条来源删掉一条，那个模式并没有被推翻，草稿仍成立；原 `all` 语义下删一条就整条待办消失。新增反例断言"删 1 条后计数不变、删光后归零"——**只断"删光归零"的话，`all` 与 `some` 分辨不出来**。
  - **两个面统一判据**：`liveDraftRuleIds()` 是唯一事实源，`rule:countDraftRules` 同响应带回 `live_draft_rule_ids`，规则中心 `_ruleIsDraft` 据此判定。顺带修掉一个既有缺陷：规则中心读的是 `draftRes.count`（少一层 `data`），恒为 `undefined`，**Tab 徽标「N 待确认」从来没亮过**；驾驶舱那侧读 `r.data.count` 是对的。
- **④ 本条自身引入并修掉的一个迁移缺陷（必须记下）**：v92 首版的 `assertV92()` 无守卫地查询 `constraint_rules`，而 v1/v2 老库夹具跑到 v92 时该表由更靠后的迁移建、此刻并不存在 → 抛 `no such table: constraint_rules` 并让**整包 v92 回滚**，完整 `verify` 实测 exit `1`（`1222 通过 / 2 失败`，两条均为 `M4` 老库升级链夹具）。这正是仓库既有教训「迁移不得依赖尚不存在的表/列」，本次是**断言**踩的坑而非 DDL。已用 `tableExists` 守住；另实测确认 `CREATE TABLE` 引用尚不存在的父表在 SQLite 下是允许的，FK 声明本身不是原因，不必为此拆成两套 schema。修复后 `verify` exit `0`（`1224 通过 / 0 失败 / 33 跳过`，共 `1257`）。
- **实测**：`npm run build` exit `0`；**完整 `npm run verify` exit `0`（1224/0/33）**；`test:docs-truth`（DDL 事实源 `199` 表 / `2225` 列，+1 表恰为本次新表）、`test:doc-links`、`i18n:check`、`ipc-new-handler-gate`（730 channel）、`git diff --check` 均 exit `0`；`TC65-R12-R13` 在 v91 旧交付库上 exit `0`——该库开库时实跑 v92 迁移与回填，草稿 `id=44` 的来源 `910,911,912` 完整搬进关联表、描述已无标记、`live_draft_rule_ids=[44]`、删 1 条来源计数仍为 `1`、删光后为 `0`。
- **越轴声明**：本条只修 IPC 边界、门的接线与血缘承载位置，不改 readiness 阈值、不改聚合门、不动交付库数据口径；未回填活动用户库，未执行 Git commit/push。

### R15 · 语料多样性与合成锚点（已完成）

- **实测事实**：交付库 `recommendations` 全表只有两个 target/direction —— `h101_outlet_temp/increase` `505/909=55.6%`，以及 R13 为触发沉淀而外挂的 `v65_rejection_sediment_anchor/increase` `3/3=100%`。后者在 `field_dictionary` 里**查无此行**。
- **为什么算缺口**：用户从驾驶舱「待确认草稿规则」点进去，看到的是一条针对系统自己都不认识的字段的规则；而一个跑了三年、结案 114 单的系统，全部 909 条建议只调同一个位号的同一个方向。这是交付库"看起来像多年运行"的直接反例。
- **要求**：让建议目标铺开到真实 `field_dictionary` / 图谱位号上，并让**某个真实字段**的驳回率自然越过 `≥3 且 ≥60%`，从而由真实语料自己产出草稿；随后移除 `v65_rejection_sediment_anchor` 锚点。**不得下调聚合门**，也不得直接 INSERT 规则。
- **完成门（先红）**：`TC65-CORPUS-DIVERSITY` 修复前须实测 `distinct(target,direction) = 2` 且锚点字段不在字典中；修复后 distinct 显著上升、草稿来源字段全部可在 `field_dictionary` 查到、锚点字段行数为 `0`。反例：把语料塌回单一 target 后同一判据必须变红。

### R16 · 交付库不得含未来日期（已完成）

- **实测事实**：`analysis_tasks` 有 `36` 条 `created_at` 晚于生成日，`production_batches` 有 `30` 条 `end_time` 晚于生成日，最大均为 `2026-08-30`（跨度 1095 天自 `2023-09-01` 起算，超出生成日约两周）。
- **要求**：三年窗口的结束端锚到生成日，而不是从固定起点加 1095 天。不接受"把未来行删掉"了事——那会在时间轴末端留一个缺口。
- **完成门（先红）**：`TC65-NO-FUTURE-DATA` 修复前须实测未来行 `36 / 30`；修复后两者均为 `0`，且总跨度仍 ≥ `1080` 天、月份覆盖仍为 `36`（不能靠砍数据达标）。

### R15 · 语料多样性与合成锚点（2026-08-16，Codex）

- **范围与先红**：以旧交付副本 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r12-final-2` 做只读红态复核，`TC65-CORPUS-DIVERSITY` exit `0` 捕获原错误行为：target/direction 只有 `2` 组，分别为 `h101_outlet_temp/increase=505/909` 与不在 `field_dictionary` 的 `v65_rejection_sediment_anchor/increase=3/3`；锚点字段在字典中为 `false`。红态测试没有因红点难跑而放松断言。
- **根因与落地**：删除生成器外挂的 `v65_rejection_sediment_anchor` 三条建议；把正式反馈链的建议目标按真实字段字典交错铺开：`h101_outlet_temp`、`dc101_top_pressure`、`c101_top_temp`、`calcination_temp`，仍经既有 recommendation/rejection workflow 产生沉淀，不直接 `INSERT` `constraint_rules`。其中真实 `h101_outlet_temp` 组自然达到 `405/509=79.57%`，不改 `≥3 且 ≥60%` 聚合门。
- **绿态收据**：最终隔离交付库 `E:\GitHub\Cogni-G-field-delivery-2026-08-16-r15-r16-final-5` 的 `TC65-R15-R16` exit `0`；四组 target/direction 为 `h101_outlet_temp 509/405`、`dc101_top_pressure 200/50`、`c101_top_temp 150/50`、`calcination_temp 50/0`；草稿 `id=44`，来源字段全部能在 `field_dictionary` 找到，未知来源字段 `0`，锚点建议 `0`。把临时副本语料塌回单一 `h101_outlet_temp` 后 distinct 变为 `1` 且 `green=false`，反例成立。
- **剔除范围**：不新增字段字典锚点、不降低驳回聚合门、不把规则写库绕过服务/仓储；活动用户库未修改，未回填旧 Excel 时序数据。
- **越轴声明**：四组字段和一个合成草稿只证明演示语料与沉淀判定链路可运行，全部数据仍为 `SYNTHETIC_DEMO`，不构成现场字段覆盖、专家认可、模型质量或发布结论；未执行 Git commit/push。

### R16 · 交付库不得含未来日期（2026-08-16，Codex）

- **范围与先红**：以旧交付副本 `E:\GitHub\Cogni-G-field-delivery-2026-08-15-r12-final-2` 的 manifest 生成日为边界只读复核，`TC65-NO-FUTURE-DATA` exit `0` 捕获原错误行为：未来任务 `36` 条、未来批次 `30` 条，最大日期为 `2026-08-30`；没有把红态断言改松。
- **根因与落地**：`seed-factory` 对三年请求按生成日 UTC 当天动态收口，保留 `2023-09-01` 起的完整历史轴；为保持 R9 既有 `2640` 条合成任务门而不制造未来数据，在历史窗内将少量半日 DCS 切片拆成六小时切片，确保三年批次密度仍达到 `2,190` 个锚。ML 训练/验证元数据同样使用实际计划窗口，不再固定写到 `2026-08-31`。
- **绿态收据**：同一最终交付库 `TC65-R15-R16` exit `0`，生成日 cutoff 为 `2026-08-16T23:59:59.999`；未来任务 `0`、未来批次 `0`；任务 `created_at` 从 `2023-09-01T00:00:00` 到 `2026-08-16T12:00:00`，36 个月；批次从 `2023-09-01T00:00:00` 到 `2026-08-16T23:30:00`，36 个月，跨度 `1080.9791666665114` 天，满足 ≥1080。
- **剔除范围**：没有删除末端未来行来凑门，也没有把时间跨度阈值改低；活动用户库未修改，旧 Excel 时序样本未参与判断。
- **越轴声明**：这是生成器合成时间轴的边界修复，不证明现场历史数据连续性、数据新鲜度或生产运行事实；全部交付数据仍为 `SYNTHETIC_DEMO`，不构成现场或发布 Go/No-Go 结论；未执行 Git commit/push。

### 第五轮非规格变更登记（2026-08-16，Codex）

- `src/tools/seed-factory/service.ts`：为生成日收口新增动态三年跨度；为保住既有 R9 交付数量门，在历史窗内做少量切片密度补偿，不向未来补数据。
- `test/v65-r6-field-artifact.js`：迁移头断言改为读取源码 `LATEST_MIGRATION_VERSION`；R15/R16 子门前写入同一生成日的临时 manifest 头，子门结束后覆盖为完整 manifest，并将 R15/R16 接入 R6。
- `test/v65-r15-r16.js`：新增 R15/R16 只读红/绿门、临时副本坍缩反例和明确 `process.exit` 退出路径；不修改交付源库和活动用户库。
- 本轮未新增数据库迁移；当前交付实测 head 为 `v92`，活动用户库仍按既有边界保持未触碰；未执行 Git commit/push。

### R17 · 主协调者第五轮复核修正（2026-08-16，Claude）

R15/R16 的实现经独立复算成立：R15 的四组 target/direction 全部能在 `field_dictionary` 查到，`h101_outlet_temp` 自然到 `405/509=79.6%`，**聚合门未被下调**，锚点建议为 `0`；R16 未来任务 `0`、未来批次 `0`，`2023-09-01`→`2026-08-16`、36 个月、2190 批次、跨度 `1080.98` 天。两个红态夹具重跑均 exit `0`，R15/R16 门这次**确实挂进了 R6**（3 处引用）。本条只修三处复核发现。

- **① 🔴 「一键清除演示数据」在任何交付规模的库上都抛异常（P1）**：把 `-r15-r16-final-5` 交付库复制出来实跑 `demoDataService.clearNeedleCokeDemoData()`，得 `RangeError: Maximum call stack size exceeded`，栈顶是 `demo-data-service.js` 的 `deleteIn`。根因是 `deleteIn` 拼 `IN (?,?,…)` 一个 id 一个占位符再 `run(...values)` **把整个数组展开成函数实参**，而该库 `historian_observations` 有 **216312** 行。
  - **两条上限都实测过，不是估算**：SQLite 编译常量 `SQLITE_MAX_VARIABLE_NUMBER` 二分实测为 **32766**（超一个即 `too many SQL variables`）；`run(...values)` 的实参展开在 V8 上于 **12.5 万~15 万之间**抛 RangeError（10 万通过、15 万失败）。216312 两条线全撞。
  - **不是本轮引入**：上一版 `-r12-final-2` 有 219000 行，同样会崩。即这个能力**从来没有在真实规模上跑通过**；缓和点是整段包在 `db.transaction()` 里，抛错即回滚，fail-closed 而非删一半。
  - **为什么门没抓到**：`TC65-DEMO-ISOLATION` 只生成 `spanDays:3` = **6 个批次**（verify 日志 `"generated":6`）。「一键清除仍彻底」这句话在 6 个批次上是**恒真**的——清理走的是 `id IN (…)`，只有列表长度越过上限才会暴露。门在 6 个批次上证明了这句话，对 2190 个批次一个字都没说。
  - **落地**：`deleteIn` 分块（`ID_CHUNK=900`，不贴着 32766——老 SQLite 构建默认上限是 999），新增分块版 `selectIn` 替掉 `observationIds` 的单发收集；顺带把「逐个 id `db.prepare` 探测是否还被回执引用」（交付规模 = **21.6 万次语句编译**）并进 DELETE 的 `NOT EXISTS` 子句，语义不变。修复后同一交付库实测 **2753ms 跑完**，删除 216312 观测 + 216312 回执 + 216312 样本 + 2190 导入批次 + 2190 生产批次 + 2644 任务，全库 `pack_id` 残留 `{}`，二次清除删除数 `0`。
- **② 沉淀草稿完全不在清除边界内（P2，R13/R15 新造）**：逐条读 `clearNeedleCokeDemoData` 的删除清单，`constraint_rules` / `constraint_rule_rejection_sources` **都不在里面**。①修好之后，草稿 `id=44`（`[草稿] h101_outlet_temp 升高方向历史高驳回`）会永久留在规则中心；而 S6 的两个残留探针（`markerResidue` / `originResidue`）**结构上看不见它**——规则表既没有 `pack_id` 也没有 `data_origin`。
  - **落地**：在 `clearSyntheticSeedData` 事务内，删建议**之前**先记下"引用了演示建议的草稿"（删完这层关系就查不到了），事务末尾① 摘掉建议已不存在的来源行（正常路径由 FK `ON DELETE CASCADE` 做掉，含前一段删除的内置演示建议；老库未开 FK 时兜底）② 删掉"曾引用演示建议、且现在一条来源都不剩"的自动草稿。判据与 `ruleRepository.liveDraftRuleIds()` **同源**：没有来源的草稿就是死草稿。**混合来源的草稿仍有真实驳回撑着，来源行不空 → 不删。**
- **③ V6.5 重门不在 `verify` 链内（P2，范围经自我更正后缩小）**：`test:v65-heavy`（s3-s5 / s7-s10 / s11 / s12 四门）与 `test:v65-r6-field-artifact` **不被 `verify` 触及**，只能靠人记得手动跑。
  - **⚠ 本条我第一版判错了范围并已回退**：我最初断言"V6.5 全部十个门都不在链内"，据此往 `verify:body` 插了一行 `npm run test:v65-light`。**错在展开脚本依赖时从 `verify` 起算**——而 `verify` 就是 `node scripts/verify-runner.js` 一句，不含任何 `npm run`，从它出发展开必然一个门都找不到。正确起点是 `verify:body`。实际情况是 **`test:v65-light`（s1 + s2 + s6）早已挂在 `test:quality-gates` 里**，本轮新增的规模/草稿边界断言从一开始就在强制门内跑（同一次 `verify` 日志里 S6 收据出现两次，正是重复接线的证据）。插入行已撤回，`package.json` 恢复原状（`git diff --stat` 为空）。
  - **留下的真问题**：heavy 四门 + R6 工件门确实无人调用。它们要生成三年语料并打交付包（heavy 实测跑到 s11 时已 **29 分钟**，我为给 `verify` 让机器主动终止，故 s11/s12 本轮**无结论、不是失败**），属发布路径量级，接进 `verify:body` 不合适。**正确归宿是 `verify:release` 还是独立发布门，涉及发布边界口径，本条不擅自改，见下方遗留。**
- **反例门（三条红态全部实证，非恒真）**：`TC65-DEMO-ISOLATION` 扩出 `TC65-DEMO-SCALE` 与 `TC65-DEMO-DRAFT-BOUNDARY`。规模维度不靠"多生成几年"（那会把门拖成分钟级），而是在生成后直接注入 **33000** 条观测 + 回执把 id 列表撑到 **33600** > 32766，并**先断言这个数字真的越过了上限**，否则反例自身恒真。草稿边界造两条草稿把边界**两侧**都钉死：`packOnly`（来源全在包内）必须消失、`mixed`（一半来源挂在用户自建任务上）必须存活且用户侧来源行完好。实测三个红态：
  - **RED-A**（取消分块）→ exit `1`，`SqliteError: too many SQL variables at deleteIn`；
  - **RED-B**（去掉草稿清理）→ exit `1`，`一键清理后来源全在演示包内的驳回沉淀草稿仍残留在规则中心 1 !== 0`；
  - **RED-C**（把草稿一律删光，即过度删除）→ exit `1`，`一键清理误删了仍有用户侧驳回证据支撑的草稿 0 !== 1`。
- **④ 本条自身踩到并记下的一个陷阱**：验证红态时把补丁打在 `dist/` 上，再用 `npx tsc` 恢复——**`tsconfig.json` 开了 `incremental`，源码没变时 tsc 直接跳过 emit，dist 里的红态补丁原样留着**，导致一次 `test:v65-light` 假红。`npx tsc --force` 不是合法用法（`--force` 只配 `--build`）；正确做法是删掉 `tsconfig.tsbuildinfo` 再编译，并**回读 dist 确认补丁已消失**再判结论。
- **实测**：`tsc` exit `0`；`npm run test:v65-light` exit `0`（三门全 GREEN，16 秒）；`TC65-DEMO-ISOLATION+TC65-DEMO-SCALE+TC65-DEMO-DRAFT-BOUNDARY+TC65-PRODUCTION-REJECTION` 收据 `scale.packObservationReceipts=33600 / leftAfterClear=0`、`draftBoundary.packOnlyDraftLeft=0 / mixedDraftLeft=1 / mixedDraftSources=[910] / userRecommendationLeft=1 / danglingDraftSources=0`、`markerResidue=0 / originResidue=0`、幂等成立、生产模式仍被 `RUNTIME_MODE_FORBIDDEN` 拒绝。
  **完整 `npm run verify` 落盘退出码 `0`（627 秒；主回归 `通过 1224 / 失败 0 / 跳过 33`，共 `1257`，与上一轮持平）**；同一份日志里 S6 收据恰好出现 **1 次**（回退重复接线后的应有结果，也复证了它确实经 `test:quality-gates` 在链内跑）。`test:docs-truth`、`test:doc-links`、`git diff --check` 均 exit `0`。
- **过程记录（一次不予援引的红）**：第二次完整 `verify` 落盘 exit `1`，卡在 `test:v63-r2-reachability` 的 `page.waitForFunction: Timeout 40000ms exceeded`（`test/v63-r2-reachability.js:244`，首启建管理员后等遮罩退场）。**判为负载敏感、非本轮回归**，依据有三条：① 同一次运行的主回归仍是 `1224/0/33`；② 同源码的前一次完整 `verify` 该门通过；③ 单独复跑两次均 **exit `0`、12 秒**，离 40 秒预算很远。该门的参数位置缺陷早已修好（源码有注释说明），贴界值问题已登记为 O64-6，**未量过耗时分布前不调数字**。另注意：后台任务通知回报的是外层复合命令的码（本次报 "exit code 0"），**成败一律以落盘文件为准**。
- **遗留（已登记，未做）**：`test:v65-heavy` 与 `test:v65-r6-field-artifact` 仍不在任何强制链内。二者的运行代价属发布路径量级（heavy 实测 ≥29 分钟仍未跑完），**接进 `verify:body` 会把每次提交的门拖长**；正确归宿是 `verify:release` 或独立发布门，但该判断涉及发布边界口径，本条不擅自改，交由下一轮连同 R18/R19 一并裁定。
- **越轴声明**：本条只修清除路径的批量语义、清除边界与门的接线，不改 readiness 阈值、不改驳回聚合门、不动交付库数据口径；未回填活动用户库，未执行 Git commit/push。

### R18 · 草稿证据改为当前实时聚合（2026-08-16，Codex）

- **先红**：在旧交付副本 `E:\GitHub\Cogni-G-field-delivery-2026-08-16-r15-r16-final-5` 上只读实跑 `TC65-DRAFT-EVIDENCE-FRESH`，草稿 `id=44` 的旧描述仍写 `14 条 / 64%`，而关联 `(h101_outlet_temp, increase)` 的当前语料为 `509` 条、拒绝 `405` 条、拒绝率 `79.5678%`；旧描述与当前事实不一致，红态断言成立。旧来源中另有 `5/9` 条来自 `LEGACY_EXISTING` 内置演示种子，未把这部分事实抹掉或改松。
- **语义裁定与根因修复**：采用路线 **(a)**——描述只保留人话，不再写入触发瞬间的计数/比例；规则仓储通过 `constraint_rule_rejection_sources` 找到当前来源 target/direction，再由 `recommendationRepository.getRejectionEvidence()` 在读取时按当前 `recommendations` 聚合 `total/rejected/rate`，通过规则 IPC 返回并在规则中心列表与详情渲染“当前驳回证据”。v92 的来源关联表继续作为血缘事实，不把血缘重新塞回可编辑描述。
- **绿态收据**：最终隔离交付目录 `E:\GitHub\Cogni-G-field-delivery-2026-08-16-r18-r19-final-8` 的 `TC65-R18-R19` exit `0`；真实 renderer → preload → rule IPC → repository 取到草稿 `id=44` 当前证据 `250` 条 / 拒绝 `200` 条 / `80%`，列表和详情均显示该实时值，描述不含旧快照数字。
- **反例**：在临时副本新增一条 rejected recommendation（不更新原行，确保语料真的增长）后重新走真实 Electron/IPC 读取，当前值变为 `251/201/80.079681%`，同一断言仍成立；因此不是只在固定样本上比对文本。旧的 numeric snapshot 描述没有被改写为新的伪快照。
- **范围与边界**：没有改变 `≥3 且 ≥60%` 聚合门，没有直接 INSERT 自动规则，没有回填/重导活动用户库；本项只证明隔离合成语料上的当前证据可追溯、可刷新，全部数据仍为 `SYNTHETIC_DEMO`。

### R19 · 建议方向补齐 increase/decrease（2026-08-16，Codex）

- **先红**：在旧交付副本上只读实跑 `TC65-DIRECTION-DIVERSITY`，`distinct(action_direction)=1`，仅有 `increase`，`decrease` 建议数为 `0`；红态断言照原规格成立，没有把方向判据改松。
- **根因修复**：`seed-factory` 仍经正式 recommendation decision workflow 生成建议，仅按真实字段语义选择方向：`h101_outlet_temp` 组使用 `decrease`，`calcination_temp` 及其他目标使用 `increase`；驳回率和聚合阈值保持原值，不生成假状态、不为凑分布下调门槛。
- **绿态收据**：同一 `TC65-R18-R19` exit `0`；当前有 `increase` 与 `decrease` 两个方向，并各自有完整的 `(target,direction)` 聚合组：`calcination_temp/increase=200/300=66.6667%`，`h101_outlet_temp/decrease=200/250=80%`。R15 的其余真实目标组仍保留，不以一组人工数据替代完整语料。
- **反例**：把临时副本方向塌回单一方向后，`distinct_direction_count` 回到 `1`，绿态判据为 `false`；方向维度确实能被错误实现重新打红。
- **范围与边界**：未改变聚合门、未新增字段字典锚点、未修改活动用户库；这只证明合成建议语料同时覆盖两个方向并能进入真实驳回聚合链，不能推出现场专家偏好或工艺结论。

### 第六轮非规格变更与重门路由（2026-08-16，Codex）

- **重门路由裁定**：新增显式 `npm run verify:v65-delivery -- --db-path <chemical-decision.db> --backup-dir <backups>`，编排顺序固定为 `build → test:v65-heavy → test:v65-r6-field-artifact`，各子进程直接传参并传播 exit code；不把三年 heavy/R6 量级拖进每次常规 `verify`，`test:v65-light` 继续由常规质量链负责轻门。`test:v65-delivery-routing` 对该契约有静态断言并已通过。
- **最终全链实测**：`verify:v65-delivery` 在全新 `final-8` 目录 exit `0`；S3–S5、S7–S10、S11、S12、R6 字段制品、R7–R10 UI、R12–R13、R15–R16、R18–R19 全部取得 GREEN。最终 manifest 的 `user_version=92`、`quick_check=ok`，三件套 valid，恢复为 `COMMITTED`，`data_origin=SYNTHETIC_DEMO`、`conclusion=NO_FIELD_CONCLUSION`。
- **最终工件**：主库 `E:\GitHub\Cogni-G-field-delivery-2026-08-16-r18-r19-final-8\chemical-decision.db`；R18/R19 收据为 `...\r18-r19-evidence\v65-r18-r19.json`；manifest 为 `...\v65-field-artifact-manifest.json`。这取代第五轮 `final-5` 成为包含本轮 R18/R19 证据的最终隔离副本；此前诊断目录均保留，不覆盖或删除。
- **活动库与迁移**：未新增迁移，仓库/交付实测 head 保持 `v92`；活动用户库只读核验为 `v90`、`quick_check=ok`、`users=3`，现存规则仅 `source='manual'` 的 `32` 条、自动草稿 `0`。没有迁移、回填、重导，也没有使用旧 Excel 时序样本作判断。
- **未完成的外部边界**：最终隔离工件与重门通过不等于现场字段、现场权限、真实灾备介质、签名发布或最终 Go/No-Go；未执行 Git commit/push。

### R20 · 同一会话内当前驳回证据实时性（2026-08-16，Codex）

- **范围与根因**：R18/R19 原反例会另起一个 Electron 进程读取另一份临时副本；在 `getRejectionEvidence()` 加进程级缓存后，该旧门仍能 GREEN，无法证明用户在同一窗口中继续产生驳回后能看到新数字。源码复核确认当前实现每次从 `recommendations` 重算，缺陷在门的鉴别力，不在生产实现。
- **落地**：`test/v65-r18-r19.js --mode liveness` 首次经同一已登录 Electron 窗口读取规则 IPC；随后只在临时副本加入一条 `pending` 测试夹具，再由同一窗口的 renderer → preload → `recommendation:decide` → `recommendationDecisionWorkflowService` 真实完成 `rejected` 状态迁移；最后再次经同一规则 IPC 读取。SQL 仅建立待决策夹具，没有直接 INSERT rejected 绕过被测工作流。聚焦入口为 `npm run test:v65-evidence-liveness`，并由 `test/v65-r6-field-artifact.js` 接入交付门的 `r20-evidence`。
- **先红收据**：临时加入进程级缓存并重编译后，`TC65-EVIDENCE-LIVENESS` exit `1`；同一会话第二次读取仍返回 `250/200`，只读数据库已为 `251/201`，断言按预期捕获冻结实现。恢复源码、重编译后回读 `src` 与 `dist`，无临时缓存符号残留。
- **绿态收据**：最终聚焦门 `TC65-EVIDENCE-LIVENESS` exit `0`；同一 Electron 窗口中建议 `id=910`（复制夹具源 `id=17`）真实驳回，证据由 `h101_outlet_temp/decrease` 的 `250` 条/`200` 条驳回刷新为 `251` 条/`201` 条驳回，驳回率由 `80%` 变为 `80.079681%`，`idempotent=false`。原 `TC65-R18-R19` 回归门同样 exit `0`，R18/R19 的现有数字与方向判据未被放松。
- **验证与接线**：`npm run build` exit `0`；`node --check test/v65-r18-r19.js`、`node --check test/v65-r6-field-artifact.js`、`node test/v65-delivery-routing.js`、`git diff --check` 均 exit `0`。共享登录夹具改为 locator 定位并断言用户名/密码实际落入各自输入框，避免启动期表单重绘造成的错位输入；未改生产源码，R6 分钟级整包重跑留待显式交付门执行。
- **剔除范围**：只改 R20 测试夹具、聚焦 npm 入口、R6 交付门接线和状态/基线文档；临时缓存只用于先红后已移除。没有新增迁移、没有回填或重导活动用户库、没有修改正式 `final-8` 交付库，也未执行完整 `npm run verify` 或 `verify:v65-delivery`。
- **越轴声明**：本条只证明 `SYNTHETIC_DEMO` 隔离副本内同会话证据刷新链与门的鉴别力；不推出现场连续运行、现场权限、真实生产数据、签名发布或最终 Go/No-Go 结论。未执行 Git commit/push。

### R21 · 规则中心当前驳回证据面板人语化（2026-08-17，Codex）

- **先红**：在最终聚焦门形态下临时把方向标签回退为裸 `evidence.action_direction` 并重编译；同一 `TC65-EVIDENCE-PANEL` 经真实 Electron renderer 打开规则中心详情后以 exit `1` 失败，明确捕获 `方向：decrease`。此前把旧面板整体恢复时同样捕获过实时聚合数字没有“当前语料”限定的 exit `1`；门不是静态字符串扫描。
- **实现**：`src/renderer/app.js` 提取规则中心与决策中心共用的 `actionDirectionLabel()`；决策中心改用该 helper；规则中心详情的目标改走既有 `_resolveScopeName()`，映射缺失时不回退裸字段码；证据块增加 `.rejection-evidence-panel` 边界，并把 `200/250` 标为“当前语料驳回”、把 `4` 标为“触发时锚定来源”。没有改数据库、迁移、IPC 或规则服务。
- **绿态收据**：`npm run test:v65-evidence-panel -- --artifact-dir E:\GitHub\Cogni-G-field-delivery-2026-08-16-r18-r19-final-8 --evidence-dir <独立证据目录>` exit `0`，真实 renderer 详情证据块文本为“目标：一号加热炉出口温度　方向：降低 / 当前语料驳回：200/250 (80%)　触发时锚定来源：4 条建议”，不含裸 `increase`/`decrease` 或裸 `h101_outlet_temp`。收据 gate 为 `TC65-EVIDENCE-PANEL`、draft `id=44`。
- **回归与仓库门**：`npm run build`、`node --check test/v65-r18-r19.js`、`node --check test/v65-r6-field-artifact.js`、R18/R19 真实 renderer 回归、R20 `test:v65-evidence-liveness` 回归均 exit `0`；R21 已接入 `test/v65-r6-field-artifact.js` 的交付 manifest 路径。R6 分钟级整包与完整 `npm run verify` 本条未重跑。
- **边界**：验证只复制 `final-8` 到临时 userData，正式交付库和活动用户库未写入；`data_origin=SYNTHETIC_DEMO`、现场仍 `NO_FIELD_CONCLUSION`、发布仍 No-Go；未执行 Git commit/push。

### R23 · 生产证据快照真实推导链（2026-08-17，Codex）

- **先红**：在既有交付副本上只读实跑 `TC65-EVIDENCE-CHAIN-REAL --mode red`，历史 v1 快照 `2190` 条全部为 `BLOCKED`，证据窗 `0`、发布时间 `0`；红态确认旧链从未产出可复核的 v2 证据收据。
- **实现**：`production-evidence-gate-service` 新增 `deriveSnapshotEvidenceV2()`，从服务端数据库事实推导规则、安全限值、模型/OOD、MV 和经济五个维度，并把推导轨迹写入 `evidence_json.consumer_refs.evidence_gate`；`createV2()` 不再硬编码 `BLOCKED/no-limit/econ-missing`。种子工厂补齐唯一演示 MV `h101_outlet_temp`、精确任务窗/批次/模型观测绑定、窗口聚合血缘和 `PRODUCTION_ACTUAL` 经济账，再经正式 autopublish 入口发布 v2 行；旧 v1 行保留，不被覆盖或改判。
- **绿态**：`npm run build` exit `0`；`npm run test:v65-s3-s5-corpus` exit `0`，时间线覆盖 `2023-09-01`–`2026-08-17`、`2190` 个确认批次、`207744` 条 historian 样本、`800` 条预测观测，快照总数 `2225`。聚焦门 `npm run test:v65-r23-evidence-chain -- --artifact-dir C:\Users\Administrator\AppData\Local\Temp\cognig-v65-s3-zeoDE6 --mode green --evidence-dir C:\Users\Administrator\AppData\Local\Temp\cognig-v65-s3-zeoDE6\r23-evidence` exit `0`：legacy v1 `2190` 条仍 `BLOCKED`，v2 `35` 条、成功 `35` 条，状态均为 `CONDITIONAL`，每条均有有效证据窗、发布时间和服务端五维推导轨迹。
- **反例**：同一聚焦门将隔离副本中的 `c101_top_temp` 工业限值禁用后，调用真实 `productionEvidenceGateService.createV2()` 生成替代快照，结果 `safety_status=NO_LIMIT_DEFINED`，反例仍 fail-closed；未以删除限值后仍沿用旧安全结论的方式放松断言。
- **验证与边界**：R23 红/绿门均保留为真实数据库读写与主进程服务调用，`test:v65-r23-evidence-chain.js`、`test/v65-r6-field-artifact.js` 语法检查通过，既有 V6.3 Q1 与 V6.4 evidence reach 回归均 exit `0`。R6 分钟级整包、`verify:v65-delivery` 和完整 `npm run verify` 本条未重复执行；全部数据仍为隔离 `SYNTHETIC_DEMO`，现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go，活动用户库未写入，未执行 Git commit/push。

### R22 · 组织、角色与供应商多样性（2026-08-17，Codex）

- **先红**：在既有 `final-8` 交付副本上只读实跑 `TC65-ORG-DIVERSITY`，班次/操作者为全空（distinct `0`）、创建者 distinct `1`、责任人/执行人 distinct `0` 且各 `2640` 条全空、决策 actor distinct `1`、供应商 distinct `1`；四个 operator 账号任务数和决策数均为 `0`。红态使用“单值或全空”判据，没有把规格扫描表中的 `A` 常量误写成唯一合法红态。
- **根因与落地**：扩展 `TaskRepository` 的内部责任人/执行人分派入口，并由 seed-factory 先调用 `productionBatchAccessService.assertAssignees()` 再写入；任务按三年时间带轮换四个 operator 的创建者、操作者、责任人和执行人，班次为 `A/B/C/D` 四段轮换。建议决策不再统一使用 admin actor，而是通过既有 `recommendationDecisionWorkflowService` 由四个 operator 真实写入 `workflow_action_logs`；原料 lot 的供应商按批次时间轮换为 `SUP-1/2/3`。没有直接 INSERT 伪造决策日志。
- **绿态**：`npm run build` exit `0`；`npm run test:v65-s3-s5-corpus` exit `0`；`npm run test:v65-r22-org-diversity -- --artifact-dir C:\Users\Administrator\AppData\Local\Temp\cognig-v65-s3-ZWvpJ6 --mode green --evidence-dir C:\Users\Administrator\AppData\Local\Temp\cognig-v65-s3-ZWvpJ6\r22-evidence-final` exit `0`。收据为 `TC65-ORG-DIVERSITY/GREEN`：班次/操作者/创建者/责任人/执行人均 distinct `4`，责任人/执行人空值 `0`，供应商 distinct `3` 且覆盖 `36` 个月，真实专家决策 `900` 条、actor distinct `4`，四个 operator 均同时有任务和决策（任务数 `654–666`，决策数 `216/234`）。三年任务时间为 `2023-09-01`–`2026-08-17`。
- **回归与接线**：R22 已加入 `test/v65-r6-field-artifact.js` 的交付 manifest 路径；R23 在同一新种子库复跑 `TC65-EVIDENCE-CHAIN-REAL` exit `0`，legacy v1 `2190` 条仍 BLOCKED，v2 `35/35` 为 CONDITIONAL，限值反例仍 `NO_LIMIT_DEFINED`。R6 分钟级整包、`verify:v65-delivery` 和完整 `npm run verify` 本条未重跑。
- **边界**：全部数据仍为隔离 `SYNTHETIC_DEMO`，角色分布不代表现场班组或权限批准；活动用户库未写入，迁移 head 未新增，现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go，未执行 Git commit/push。

### R25 · 工作流日志沿用决策业务时间（2026-08-17，Codex）

- **先红**：在既有 `final-8` 交付副本上只读实跑 `TC65-WORKFLOW-BUSINESS-TIME --mode red`，900 条合成建议的 `recommendations.updated_at` 跨度为 `1074.5` 天，而 900 条关联 `expert_decision` 工作流日志只跨 `0.000104` 天（约 9 秒），逐行时间错位 `900/900`；红态不是由固定日期断言构造。
- **根因与落地**：`WorkflowService.transition()` 原先依赖 `workflow_action_logs.created_at` 的数据库默认当前时间；新增仅供内部历史回放的 `createdAt` 参数，并用 `COALESCE(?, CURRENT_TIMESTAMP)` 保持普通实时路径的原有默认语义。`recommendationDecisionWorkflowService` 把已校验的 `decision_at` 同时传给建议 `updated_at` 和工作流日志；单条与批量 IPC 继续剥离 `decision_at`，渲染层不能伪造历史业务时刻。没有直接 INSERT 工作流日志。
- **绿态**：`npm run build`、`npm run test:v65-s3-s5-corpus` 均 exit `0`；新隔离库 `C:\Users\Administrator\AppData\Local\Temp\cognig-v65-s3-JJ15OK` 的 `TC65-WORKFLOW-BUSINESS-TIME --mode green` exit `0`。收据为 900 条建议/900 条日志，双方跨度均 `1075.5` 天，首尾均为 `2023-09-02T12:00:00`–`2026-08-13T00:00:00`，逐行精确错位 `0`、时间错位 `0`。
- **回归与接线**：R25 已接入 `test/v65-r6-field-artifact.js` 的交付 manifest 路径；同一新库复跑 R22 `TC65-ORG-DIVERSITY` exit `0`、R23 `TC65-EVIDENCE-CHAIN-REAL` exit `0`，R23 legacy v1 `2190` 条仍为 `BLOCKED`，v2 `35/35` 仍为 `CONDITIONAL`，限值反例仍为 `NO_LIMIT_DEFINED`。R6 分钟级整包、`verify:v65-delivery` 和完整 `npm run verify` 本条未重跑。
- **边界**：全部数据仍为隔离 `SYNTHETIC_DEMO`，只证明历史回放的工作流业务时间与建议决策时刻同源；活动用户库未写入，迁移 head 未新增，现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go，未执行 Git commit/push。

### R24 · 质量评分真实分布与批次阻断（2026-08-17，Codex）

- **先红**：在既有 `final-8` 交付副本上只读实跑 `TC65-QUALITY-VARIANCE --mode red`，`data_quality_assessments` 为 `8768` 行，完整性/范围/时间评分的数值 distinct 均为 `1`，最小最大值均为 `1`，等级分布只有 A/B/C（`7602/835/331`），没有 D 级阻断批次；红态证明旧语料没有真实质量方差。
- **根因与落地**：seed-factory 的三年 materialize 覆盖通过既有 data-factory `injectDefects` 确定性注入 7 分钟时钟偏移、导出断段和短时越限漂移，随后仍经 DCS CSV → `historianImportService.importFile` → `assessQuality/persistAssessment`。新增批次级局部质量评估由 `batchLineageService.refreshQualityGrade()` 复用 `batch-quality-summary` 正式口径刷新等级；正式训练只跳过 H1 已判定为 C/D/未达标的过程特征，并把排除字段写入候选快照事实，不放宽 C/D 准入。
- **绿态**：`npm run build` exit `0`；`npm run test:v65-s3-s5-corpus` exit `0`，隔离工件为 `C:\Users\Administrator\AppData\Local\Temp\cognig-v65-s3-p5rpkL`，时间线 `2023-09-01T00:00:00`–`2026-08-17T23:30:00`、`216456` 条 historian 样本、`2190` 个确认批次、A/B 通过 `2078`；readiness 真实质量阻断为 C `111`、D `1`。`TC65-QUALITY-VARIANCE --mode green` exit `0`：评估 `8771` 行，完整性数值 distinct `4`、范围 `4`、时间 `2`（`0.75–1`），等级 A/B/C/D 为 `7598/836/334/3`。
- **阻断反例与回归**：绿态门在隔离副本复制出的数据库上调用真实 `batchAssemblyService.preflightConfirm()`，批次 `V65-NC-01419` 返回 `preflight_ok=false`，缺失项为 `quality_exceptions`，D/BLOCKED 由服务返回而非 COUNT 行数推断。R22、R23、R25 在同一 `p5rpkL` 工件上均 exit `0`：组织五维 distinct 均 `4`、供应商 `3/36` 个月；R23 v2 `35/35` 为 `CONDITIONAL` 且限值反例仍 `NO_LIMIT_DEFINED`；R25 建议/工作流均 `900` 行、跨度 `1075.5` 天、精确与时间错位均 `0`。R24 红/绿均经 R6 路径接线；本条未重跑分钟级 R6、`verify:v65-delivery` 或完整 `npm run verify`。
- **边界**：R24 缺陷覆盖仅用于隔离 `SYNTHETIC_DEMO` seed-factory 语料，原始 `needle-coke-3y` registry/hash 锚点未改；活动用户库未写入，迁移 head 仍 `v92`，现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go，未执行 Git commit/push。

### R26 · 退化面扫描、归档密度与本战线收口（2026-08-17，Codex）

- **先红**：R6 交付目录 `C:\Users\Administrator\AppData\Local\Temp\cognig-v65-r26-r6` 的只读 `TC65-DEGENERACY-SCAN` 首次发现 `archived_audit_logs` 虽跨 `1066` 天，却只有 `36` 行、约 `1.013` 行/月，未满足每月至少 `3` 行的密度门；该红态不是调整阈值造成。扫描同时确认物料数量、因果父节点、批次生命周期三个退化项已被真实数据暴露并可修复。
- **实现**：新增只读 `scripts/v65-degeneracy-scan.js`、`scripts/v65-degeneracy-exemptions.json` 和 `test/v65-r26-degeneracy-scan.js`；扫描接入 `test:v65-light`，绿态只允许空未决项或命中有理由的显式豁免。seed-factory 通过真实入口补齐：每月 `4` 类历史审计事件、批次物料数量 `6` 个取值（`520–560`）、真实建议目标对应的 `4` 类因果父节点，以及 `confirmed/draft/ready_for_confirmation` 三类批次状态和创建/更新时间差异。R7–R10 的 R9 校验同步改按不可变 `target_summary` 合成标记取样，兼容 R22 的四操作者数据分布，不再假设 creator 是固定字符串。
- **聚焦与轻门**：`npm run build`、`npm run test:v65-r26-degeneracy-scan`、`npm run test:v65-light` 均 exit `0`；R26 红/绿隔离夹具均实际执行，扫描器保持 query-only 且用前后哈希证明不写库。
- **最终 R6 收据**：`npm run test:v65-r6-field-artifact -- --db-path C:\Users\Administrator\AppData\Local\Temp\cognig-v65-r26-r6d\chemical-decision.db --backup-dir C:\Users\Administrator\AppData\Local\Temp\cognig-v65-r26-r6d\backups` exit `0`。`TC65-FIELD-ARTIFACT` manifest、三件套备份、独立恢复和 R7–R25 子门均为 `exit_code=0`；主库 `user_version=92`、`quick_check=ok`、historian `216456`、批次 `2190`、稳态窗 `2260`、经济价格 `324`。R26 收据为 `...\r26-degeneracy-evidence\v65-degeneracy-scan.json`：归档 `144` 行、跨度 `1087` 天、约 `3.974` 行/月；批次状态为 `2188/1/1`，`sameCreatedUpdated=2185/2190`；物料数量 distinct `6`；因果父节点 distinct `4`；`unresolved_findings=[]`。
- **唯一豁免与边界**：`production_batches.pack_id` distinct `1` 仅命中 `v65-pack-id-constant`，理由是同一 V6.5 synthetic corpus 必须使用单一演示包隔离键；除此之外扫描无未决项。全部数据仍为隔离 `SYNTHETIC_DEMO`，R6 manifest 结论仍 `NO_FIELD_CONCLUSION`；活动用户库未写入，未新增迁移，现场连续运行/真实权限/真实介质/签名发布/最终 Go-No-Go 不由本轮推出，未执行 Git commit/push。

### R35 · 数据源收敛为唯一活动库（2026-08-18，Claude）

- **先红（实测清点，非推断）**：应用启动实际读的 `%APPDATA%\工智策\chemical-decision.db` 停在 2026-08-10、`user_version=90`、176 表，`data_quality_events`/`historian_import_mapping_receipts`/`expert_experiences` **全为 0 行**；而八轮门禁跑的交付语料在 session 临时目录里，`user_version=92`、178 表、9948/2190/108 行。**两者互不相干**——凡是直接启动应用做的观察，观察的都不是被验证过的那份数据。同机另有：`.bak_20260628` / `.corrupt-20260628` / `.preseed_20260629` / `.v1-misaligned` 四份历史残件、`premigrate_v36_20260720` 目录、29 份陈旧备份与快照（166 MB）、`工智策-probe-zzz` 与 `工智策.empty-parked-20260810` 两个游离 userData 目录，以及交付目录内的 `restore-check/` 与 `db-snapshots/` 两份 200 MB 级重复副本。
- **落地**：`VACUUM INTO` 导出权威副本（200.2 → 189.1 MB，`integrity_check=ok`、`user_version=92`、178 表），装入 `%APPDATA%\工智策\` 作为唯一活动库；同时把 6月6日那张 **8 键旧许可证**换成 `scripts/.keys/license_flagship_1784528309029.json` 的 **11 键新证**（旧证缺 `econ.advanced`/`scaleup`，"有证按白名单"语义下会让放大推演整页与经济中心进阶 Tab 静默消失），并带入 `model_providers_config`。全部非权威副本移入单一隔离目录 `E:\CogniG-quarantine-20260818\`（778.9 MB，未删除，交负责人一次性清理）。
- **绿态（真实 UI 巡检，非只读查库）**：Playwright 驱动真实 Electron 主进程 + 权威活动库，以 `v65_seed_admin` 实登录后遍历全部 **15 个导航页**：`pageerror 0`、遗留遮罩 0，仅 `page-training-center` 为空——该页是沙箱专属工作台，正式数据模式下由 `switchPage` 的 fail-closed 分支弹窗拦截，空白是设计行为。驾驶舱在办任务 `339`、核心行动焦点 `149`；任务中心 `190` 条；决策中心 6183 字符真实条目；案例复盘 10914 字符。R30 三项定点复验：数据网关→高级数据工具→数据质量→「处理质量例外」抽屉真实拉出 200 条待处理例外（截图留证）；`dataQuality.listEvents/resolveEvents` 与 `batchLineage.resolveQualityEvents` 实调返回真实行，已处理样例的处理人为四名合成角色。
- **边界**：隔离目录只是移出、未删除；本条只收敛本机数据源，不改变 `NO_FIELD_CONCLUSION` 与发布 No-Go；未执行 Git commit/push。

### R36 · 功能测试安装包携语料首启植入（2026-08-18，Claude）

- **先红**：2026-07-20 既定的 B 路线是"安装包保持干净 + 走 App 内恢复数据"，目标机需要「装→启一次→关→恢复三件套→重启→重录 API Key」六步，且 `.cdbenc`/`.archive.cdbenc`/`.mlbak` 三者皆为必需成员、缺 `.mlbak` 直接拒绝恢复并整体回滚。实测本轮打包产物首启确实得到空库。
- **实现**：`bootstrap.ts` 新增 `seedBundledDatabaseIfAbsent()`，置于 `initDatabase()` **之前**（库文件一旦被打开就没有安全替换时机）。三条 fail-closed 约束：① 只在 `app.isPackaged` 执行，开发态 userData 是本机正式目录绝不覆盖；② 主库位置存在 `.db` / `-wal` / `-shm` **任一**痕迹即整体放弃，两个库要么一起植入要么都不植入，不允许"新主库 + 老归档库"的跨库血缘错配；③ 先复制到 `.seeding` 临时名再同目录 `rename`，避免截断文件顶着正式库名被下次迁移当成损坏老库。失败不阻断启动（回落空库 + 备份恢复路径仍可用）并清理残留临时文件。`package.json` 增 `resources/seed-db/`（189.1 MB 语料）与 `resources/cognig-ml-release/`（553.2 MB，PyInstaller onedir + needle_coke 模型）两条 `extraResources`；两个目录均已入 `.gitignore`（产物非源码，且远超仓库承载范围）。
- **两条分支都实测**：全新目录首启 → 日志 `已植入随包主库：189.1 MB` / `已植入随包归档库：0.1 MB`；随后在库里种入 `implant_guard_probe=KEEP-ME-2026-08-18` 标记并二次启动 → 日志 `目标机已存在数据库（chemical-decision.db），跳过随包语料植入`，**标记完好**，证明反面分支不是恒真。
- **绿态**：`node node_modules/electron-builder/out/cli/cli.js --win` exit `0`，产物 `release\工智策 Setup 1.1.5.exe` 346.6 MB。用 `win-unpacked` 产物 + 全新 userData 做端到端巡检：登录成功、15 页 `pageerror 0`、放大推演菜单可见（证明 11 键新证随库到位）、ML 侧车以**已打包模式**起来且 `readiness_code=ML_READY`、`model_loaded=true`。needle_coke 信任清单 30 条逐条 sha256 复算 `异常 0`。
- **边界**：包为**未签名**功能测试包，不走 `npm run dist` 的 `assertCleanRepository()` 与受控离线 wheelhouse，也未经 `verifyTrustManifests` 的发布级校验，**不得当作发布产物**。随包库内含有效 flagship 授权（2027-07-20 到期、不绑机器），**等同一份可用授权，不得外流**。云端 API Key 为 DPAPI 绑机器+账户，换机必失效且 `model-config-service` 只 log 不抛错——目标机必须重录。未执行 Git commit/push。

#### R37 · 语料把 38 个任务停在瞬时态（P2，登记未做）

`analysis_tasks` 的 13 种状态各铺 37–38 条，看得出是刻意做的状态全谱覆盖。但其中 `calling_model` 是**调用模型期间只存在几秒的瞬时态**，`runCallingModelWatchdog()` 在**每一次**启动都会把它们判为僵死并全量回拨 `analysis_failed`——本机首启和打包产物首启都实测复现（`发现 38 个僵死的 calling_model 任务`）。后果是：全谱覆盖在第一次启动后即失效（`calling_model` 归 0、`analysis_failed` 由 38 变 76），且目标机上同样会发生一次。

看门狗的行为是**正确的产品行为**，错的是语料把任务停在了一个静态语料里本就不该长期存在的状态上。两种修法需裁定：① 承认 `calling_model` 不可静态覆盖，语料改铺稳定态，全谱覆盖的口径相应收窄；② 给这批任务补上"未超时"的 `updated_at`，让看门狗放行——但那等于把语料的时间线钉到构建时刻，与 R25 刚统一的历史业务时间冲突。**倾向 ①**。

#### R38 · 打包态读不到 build.appId（P3，登记未做）

打包产物首启日志第一行即 `[A1] 未能从 package.json 读到 build.appId，跳过 setAppUserModelId（任务栏图标可能归错应用）`，而 `package.json` 的 `build.appId` 确实是 `com.gongzhice.client`。开发态无此告警，所以是打包态的读取路径不对——asar 内的 `package.json` 被 electron-builder 改写过（`build` 字段在打包时会被剥离），需要改为在构建期把 appId 固化进代码或单独的运行时配置，而不是运行时回读 `package.json`。影响面限于任务栏图标归组，不影响功能。

### R33 · 训练写数据池与工件清单签名之间的窗口（2026-08-18，Claude Opus 5）

- **先红（手工复现原缺陷，非构造断言）**：隔离 `ML_MODEL_DIR` 指向 `ml/models/needle_coke` 真实副本，向 `/train` 送 2 条无 schema 样本使训练必然失败 → 池与清单哈希实测不一致（清单 `c2fee722…` vs 磁盘 `2314e50a…`）→ 冷启动 `service_state:"failed"`、`readiness_code:"ML_PREWARM_FAILED"`，而 `/health` 仍返回 `"status":"ok"`。门的红态用 `git archive` 把 `ml/` 的 HEAD 版本导到临时目录再把同一把尺子指过去（`--ml-root`，不动工作区）：**exit `1`，RED 22/39**，17 条失败横跨全部四个场景。
- **修法与被否决的方案**：选「写盘即重签」消除窗口，**明确否决「纯 JSON 一律放宽」**。否决理由是本仓库的事实而非口径偏好——`model_meta.json` 同样是纯 JSON，但 `_restore_persisted_model` 用它的 `target_cols` 拼出 `xgb_model_<target>.pkl` 与 `clusters/c{c}_{target}.pkl` 的文件名并决定以何种类型送进 `safe_joblib_load`，**按扩展名放宽等于给「操纵白名单内 pickle 的加载路径与用途」开口子**。自愈边界因此按文件语义逐个论证并写死为 `QUARANTINABLE_ARTIFACTS = ('data_pool.json',)`；自愈方式是**丢弃并移出信任根**（带时间戳留在 `<process>.quarantine/`），不是"读进来再重签放行"——任何时刻都不存在未经校验的内容被当作可信。**pickle 的 fail-closed 语义一行未动。**
- **落地**：`safe_artifact_loader.py` 新增 `MlArtifactIntegrityError`（消息文本一字未改，v63-s2 的文本断言原样通过）与 `atomic_write_json()`（同目录临时名 + fsync + `os.replace`）；`training.py` 的 `_persist_json_artifact()` 在**同一把 `_artifact_lock` 内**原子写后立即重签，`add_samples` 落盘失败改为**回滚内存池并返回 `ML_DATA_POOL_PERSIST_FAILED`**（不再吞掉、不再把状态卡在 TRAINING），`clear_data` 删完补重签，冷启动做隔离自愈；`server.py` 的 `/health` 在 `failed` 态返回 `status:'error'` 并给出结构化 `artifact_integrity`/`artifact_recovery`。**`degraded` 保持 `ok` 是有依据的**：`ml-bridge-service.getHealthStatus()` 的 `healthAvailable` 判据包含 degraded，改掉会把"公式降级"这个设计内可用形态判成不可用并触发探针三连失败后的强杀重启。重签成本实测 45–51 ms/次（9.9 MB、30 文件）。
- **绿态**：`TC65-ML-ARTIFACT-WINDOW` exit `0`（39/39）；`npm run build`、`test:p0-c-ml-cold-start`、`test:v63-s2-safe-artifact-loader`、`test:v63-s2-release-model-trust`、`test:v57-q1-online`（1248/0/14）、`test:v62-h5-uq`、`test:v61-m2-batch-aware-training`、`test:v63-q1-online-ml-gate`、`test-exit-code-census`、`git diff --check` 均 exit `0`。真实 9.9 MB 模型目录副本上注入坏池后冷启动得 `service_state:"ready"`、`model_loaded:true`、`sample_count:0`、`artifact_recovery.code=ML_DATA_POOL_QUARANTINED`。
- **反例（三种独立变异，证明断言非恒真）**：删掉重签一行 → exit `1`，精确红在 S1.5（38/39）；把 `model_meta.json`/`ood_detector.pkl` 加进可隔离名单 → exit `1`，S3A/S3B 各 5 条红（29/39）；整体回退 HEAD → exit `1`（22/39）。**关键发现：S1.8「冷启动不失败」在第一种变异下仍是绿的——自愈把它救了，说明只靠"能起来"不足以钉死窗口，S1.5 才是。** 安全边界断言 S3\*.6 在"回退 HEAD"下是绿的（HEAD 根本没有自愈），专门用第二种变异证明它有判别力。
- 🔴 **顺带修掉一处结构性根因（不在原登记内）**：`server.py` 的 `do_POST` 的 try 只包住路由分发，鉴权、Content-Length 解析、body 读取、JSON 解析、引擎束创建全在**外面**，`do_GET` 完全没有 try。这些位置抛异常时 socketserver 只在服务端打印 traceback 就关连接，客户端拿到 **0 字节**，而 `/health` 一路正常——正是"业务端点断连、健康检查报 ok"的形状。实测反例：`Content-Length: abc` → `ValueError` → 响应体 `b''`。现已统一兜底为带 `readiness_code` 的结构化 500。
- ⚠️ **如实说明的开放项**：**R33 原文那次事故的断连，未能证明就是这条路径。** 在哈希不匹配态下逐个探过 `/predict`、`/train_status`、`/rag/status`、`/cluster_info`、`/drift_status`，**全部返回 HTTP 200**，`/predict` 悄悄降级为 `source:"formula"`。所以「哈希不匹配 → 业务端点断连」这个因果**复现不出来，不予认定**；修掉的是同一族、可复现的那条洞。原事故是否另有触发点（OOM／段错误／父进程看门狗 `os._exit`）仍为开放项。
- **集成（由主协调者落地）**：新增 `test:v65-r33-ml-artifact-window` 并接入 `test:v65-heavy`（heavy 已在 `verify:nightly` 链上，满足 R31「门必须在链上」的契约）；因需起真侧车、耗时 3–4 分钟且依赖 `ml/.venv`，**不塞进常规 `verify`**。`src/services/ml-bridge-service.ts` 的 `MLHealthStatus.status` 由写死的 `'ok'` 改为 `'ok' | 'error'`（此前是**假类型**：编译期看着不可能出现的分支运行时一直可能出现），并补 `artifact_integrity?` / `artifact_recovery?` 两个可选字段。
- **边界**：`ml/models/*` 一字节未动；未 commit/push。

### R34 · 建议方向与提出时刻权威当前值对账（2026-08-18，Claude Sonnet 5）

- **先红**：`recommendations` 表 48 列实测**没有任何一列保存提出时刻的权威当前值**，方向自洽性在库里无从校验。门的红态用"把 `saveRecommendations()` 里的校验调用换成直通、重新 build 后复跑同一门"取得：**exit `1`**，失败点精确落在断言 003（方向矛盾的建议不得入库）——冲突建议真的被插入了库；恢复后 exit `0`。
- **入口选择**：产品侧唯一的 `INSERT INTO recommendations` 收口是 `src/repositories/recommendation-repository.ts::saveRecommendations()`，被 `external-model-call-service`（模型主路径，两处调用）、`src/main/ipc/task.ts:receiveOfflineResult`（离线导入）、`src/services/seed-data.ts`（首启内置演示种子）共用。修在收口上，三条路径同时受益，不各自重复实现。
- **落地**：迁移 `v093` 只做三条 `ALTER TABLE ADD COLUMN`（`current_value_at_proposal` / `current_value_unit_at_proposal` / `current_value_source_table_at_proposal`），已登记进 `registry.ts`、`db-migrations.ts`（导出 `V93_REVERSE_SQL`）与 `test/domains/migration-reliability.js` 的 `LATEST_PACK_ARTIFACTS`（不登记会让该门自身 loud 失败）。`recommendation-action-service.ts` 把原私有取值逻辑导出为 `resolveAuthoritativeCurrentValue()` 作为**唯一取值口径**（四表逐级回退，返回 `value`/`unit`/`sourceTable`）。方向与目标区间中点相对当前值矛盾时 **fail-closed 拒绝入库**并写审计原因码 `DIRECTION_CONFLICT_VS_CURRENT_VALUE`，**不静默纠正方向**（静默纠正会让错误的模型输出看起来是对的）；无法解析当前值时不阻断创建、三列留空。
- **迁移可靠性钻**：新库直迁 v93；`user_version=92` 旧库应用 `V93_REVERSE_SQL` 后三列消失；重新 `initDatabase()` 触发正向迁移，三列恢复、`user_version=93`——exit `0`。
- **诚实标注的弱项**：7 条断言中只有 003/004 用回退实测证明了非恒真，005/006/007 是防误伤的边界断言（hold 方向不拦、无法解析不阻断、存量写法不因新列报错），只单独验证了分支行为。
- **未闭合边界**：存量 900 条建议的方向自洽性依然无法复算（提出时刻当前值未留存，且明确不做回填——开发阶段库全是种子数据，留空是诚实状态）。`recommendation-action-service.ts::build()` 里的 `DIRECTION_CONFLICT` 判据与本次创建时校验是两处独立实现同一条数学关系，未合并，因二者输入形状不同。**种子工厂是直接 `INSERT`、绕过该收口**，故新校验对语料不生效，种子侧由 R37 按交回的规格落地。
- **边界**：活动用户库未触碰，全程只在临时目录操作；未 commit/push。

### R38 · 打包态读不到 build.appId（2026-08-18，Claude Sonnet 5）

- **根因（实测证据，非推断）**：解包 `release/win-unpacked/resources/app.asar` 内的 `package.json`，实际只剩 `name`/`version`/`productName`/`description`/`main`/`engines`/`packageManager`/`dependencies`，**`build` 与 `scripts` 都不存在**。定位到 `node_modules/app-builder-lib/out/fileTransformer.js` 的 `ignoredPackageMetadataProperties`，`build` 在 `cleanupPackageJson()` 里被**无条件**删除，**无配置开关**。这是 electron-builder 自身固定行为，不是本仓库配置错误。
- **修法**：用 electron-builder 自带的 `build.extraMetadata`——`modifyMainPackageJson()` 会在剥离 `build` **之前**把它深合并进正在打包的 `package.json`，其键不受剥离名单管，于是 appId 以顶格字段存活进 asar。`build.appId` 仍是 electron-builder 解析安装标识唯一读的字段；两个字面量相邻同处 `build` 段，靠断言防漂移，**不是分裂到源码里的第二次抄写**。`product-identity.ts` 拆出纯函数 `resolveAppUserModelIdFromPackageJson(pkg)`，两级读法：`pkg.build.appId`（开发态）→ 回退 `pkg.appId`（打包态投影）。
- **门（并入既有 `test/v64-a1-product-identity.js`）**：新增两条断言，其中一条直接 `require` **electron-builder 真实安装的** `createTransformer()`，喂真实 `package.json` + 真实 `extraMetadata` 产出"打包态会长成什么样"的忠实模拟，再交给被测函数——**测的是被测函数本身，不是测试自己重写的一份逻辑副本**。
- **反例（四种独立回退，退出码均落盘回读）**：绿态 exit `0`（13/13）；去掉 `packagedAppId` 回退分支 → exit `1`（12/13）；`extraMetadata.appId` 值漂移 → exit `1`（11/13，两条同时红）；整段删掉 `build.extraMetadata` → exit `1`（11/13）。复原后两次复跑均 exit `0`。
- **实机验证**：`--dir` 出包 exit `0`，解包确认包内 `package.json` 顶格多出 `"appId": "com.gongzhice.client"` 且 `build` 键确实不存在；全新 userData 首启后 `grep -in "a1\]\|appid\|setappusermodel"` 对整份 `app.log` **零命中**，告警确认消失。
- 🔴 **同轮事故（执行者主动披露）**：核实根因时误用 `npx asar extract-file`，该命令实际往**当前目录**写 `package.json`，把仓库根目录的 `package.json` 覆盖成了包内精简版，**丢失了当时未提交的若干 npm 脚本入口**（R22–R27、R30 的子门便捷入口）。执行者已从 HEAD 恢复并重新叠加自身改动，但 HEAD 恢复不了未提交内容。**主协调者已查清损失范围并按 R6 的真实调用形式（`electron --no-sandbox`）全部补回**；结构上未致命——`test/v65-delivery-routing.js` 校验的是 R6 直接 spawn 文件而非经 npm，实测 exit `0`（13 个子门 spawn/退出码/收据三件齐全）。**教训：`npx asar extract-file` 的写出位置与直觉不符，只读探测包内文件请改用 `npx asar list` 或解到明确的临时目录。**
- **边界**：只覆盖 `resolveAppUserModelId()` 这一条读取路径；`resolveProductName()` 读的是 `productName`/`name`，不受 `build` 剥离影响，未改动。未 commit/push。

### R41 · v2 证据快照 MV 维在语料侧塌掉（2026-08-18，Claude Opus 5）

- **先红（本轮自己引入的回归，非历史遗留）**：R34/R37 合入后重新生成三年语料，实测 v2 快照总数仍为 35，但 `evidence_status='QUALIFIED'` 由 **35 掉到 12**、`BLOCKED` 由 0 涨到 **23**；`buildSeedActionPackages()` 只对非 BLOCKED 快照建动作包，于是决策中心「待决策 + 带动作包」由 35 缩到 12——**功能测试人员最常点的那块少了三分之二**。
- **主协调者先后排错两次，均已更正**：① 一度按"任务状态"归因，实测同一 `task_status` 下 BLOCKED 与 QUALIFIED 都有，不成立；② 一度断言"BLOCKED 快照没有任何地方记录原因"，**不成立**——原因一直写在 `evidence_json.consumer_refs.evidence_gate`（`createV2()` 把 `derivation.trace` 塞进 `consumer_refs`），只列顶层键就下结论是错的。
- **真实判别式**：写入点 `production-evidence-gate-service.ts:1603`（`evidence_status: derivation.verdict.status`），值来自同文件 `evaluate()`。23 条的首因唯一，就是第 124 行 `dims.mv !== 'MV_ACTIONABLE'` → `MV / TARGET_NOT_MV`；`ruleBlocked` 与 `physicsCheckPassed` 都没参与。`dims.mv`（1001–1016 行）要同时满足「目标字段在字典里是 MV」**和**「该字段在本快照冻结的 `authoritative.facts` 里有有限数值」，塌掉的是后者。
- **根因是 R34，不是 R37**：`taskValues` 按 `index % 12 === 0` 取 36 个任务作发布候选，而 `feedbackSlots` 的槽位集合恰好覆盖「模 3 余 0 或 1」的下标，**12 的倍数一律 ≡0 (mod 3)，于是每个证据候选同时也是反馈任务**。R34 在 `createFeedbackForTask` 新增的 `resolveOrBackfillTaskCurrentValue()` 为留存"提出时刻当前值"只回填**一个**字段，而 R23 的发布守卫写的是「`task_process_metric_values` 一行都没有才整窗落表」——单字段回填把这条守卫顶掉，整窗事实不再落表，快照 facts 只剩那一个字段，而发布恒以 `h101_outlet_temp` 为 `target_field_code`，不在 facts 里即 `NON_MV`。**12/23 可算得出**：候选 k 的反馈序号 `fi=8k`，只有 `k ≡ 1 (mod 3)` 时轮转到 h101，k=1..35 中共 12 个，与实测逐位相符。**R37 无辜**——它把状态循环从 12 态改为 11 态，使 `12 % 11 = 1`，候选逐个换状态，只是让相关性看起来像因果。
- **结论：产品判据正确，语料喂错了。一条产品判据都没放宽。** 修在 `seed-factory/service.ts`：`publishSeedEvidenceSnapshots()` 的守卫由「表空不空」改为**按字段补齐**（先取四张任务值表已有 field_code 的并集，只把缺的喂给同一个 `fillTaskFromWindowStats()`；重复字段会被 C1 判 `C1_FACT_AMBIGUOUS` 整份发不出来，故必须逐字段去重）；并新增 `mergeDuplicateTaskStructure()`——`fillTaskFromWindowStats()` 每次调用无条件新建整套 area/stage/unit，补齐是第二次调用，实测 22 个任务的「焦化区」在任务详情里出现两次（3 区变 4 区），按业务码合并回一份并重排序号，值行一条不动。修后形状与旧语料完全一致：**3 区 / 4 工段 / 4 装置 / 4 过程值 / 11 条 facts**。
- **绿态与反例（退出码全部落盘回读）**：夹具用 `--span-days 40`（20 秒）——**不能用 3 天**，因为任务数恒 450、候选恒 36，而经济血缘 id 按 (批次,字段) 唯一，批次少于约 38 个时多候选共用同一条血缘行，C1 直接 `C1_FACT_INVALID` 拒发（3 天实测只发出 1 条即抛错）。修复前 exit `1`（34 条快照 / **21 BLOCKED**，`blocked_reason_codes=["MV:TARGET_NOT_MV"]`，六个已存列两组完全相同）；修复后 exit `0`（0 BLOCKED、34/34 各带 11 条 facts）。逐条回退：R41-002/003/004/005 全部转红（21 条），R41-006 单独回退 `mergeDuplicateTaskStructure` 一行也独立转红（22 个任务重复装置区）且 002–005 保持绿；R41-001 是**夹具有效性守卫**（防空集恒真），本身不随该缺陷变化，其红态收据是 3 天夹具那次（只发出 1 条 + 发布抛错，exit `1`）。回退探针已全部还原并复跑 exit `0`。
- **主协调者集成**：门原本要求显式 `--work` 否则 exit 2，改为缺参时 `mkdtemp` 自建一次性目录——按 R31「门必须接进链」的教训，硬写固定临时路径会在并发/残留时互相污染；随后接线。**接线位置改过一次**：先接进 `test:v65-light`，完整 `verify` 实测 exit `1`——该门的夹具要真跑一次语料生成，而生成需要 ML 侧车在 `127.0.0.1:17765`，`test:v65-light` 属于常规 `verify` 链、**不得依赖外部服务**（R33 的报告专门提醒过同一件事，我给 R33 挂了 heavy 却对 R41 犯了反向错误）。已改挂 `test:v65-heavy`（在 `verify:nightly` 链上，与 R33 同类）。单跑实测 exit `0`（6/6 GREEN，侧车在跑）；**heavy 整条未重跑**，如实标注。
- ⚠️ **未坐实项**：执行者实测到的是「BLOCKED 归零（34/34 非 BLOCKED）」，夹具规模下模型资格账未完成故落 `EXPERIMENTAL`；「三年语料恢复到 35 个 QUALIFIED」是**推导不是实测**，由主协调者的完整重生成坐实。

### R44 · 「一键清除演示数据」删不掉带六层任务事实的库（2026-08-18，Claude Opus 5）

- **先红**：R41 合入后完整 `npm run verify` 落盘 exit `1`（通知报 0，本轮第五次），失败在 `test:v65-s6-demo-isolation` → `clearSyntheticSeedData` → `deleteMarked('analysis_tasks')`，报 **`SqliteError: FOREIGN KEY constraint failed`**。
- **排错更正一次**：先猜是 R41 新建的行没打 `pack_id` 标记，实测修复前后 `task_raw_materials` / `task_raw_material_metric_values` / `task_product_result_values` 的未标记行数**完全相同**（1 / 2 / 144，全是内置演示种子的行），假设不成立。改查外键才看清。
- **根因（产品侧缺口，不是语料错）**：`task_device_areas` / `task_process_stages` / `task_process_units` / `task_process_metric_values` 四张表**没有 `pack_id` 列**（`deleteMarked` 够不着）、外键实测全是 **`NO ACTION`（无级联）**、且**从来不在清理清单里**。以前不暴露是因为合成语料不给已标记任务建层级——层级行只属于未标记的内置演示任务，删已标记任务碰不到。R41 让 `fillTaskFromWindowStats()` 为 35 个证据候选补齐事实后，已标记任务也有了层级行（实测 `task_device_areas` **106→372**、stages/units **141→407**、metric_values **142→408**），这个洞当场现形。**结论：「一键清除演示数据」在任何带六层任务事实的库上都会失败，只是此前没人喂给它这种库。**
- **修法**：把这四张按**子→父**顺序（过程值 → 装置 → 工段 → 区）补进 `demo-data-service.ts` 的清理，插在 `deleteMarked('analysis_tasks')` 之前。**只补这四张**——它们正是 `historian-import-service.fillTaskFromWindowStats()` 会写的全部表（实测 `INSERT INTO` 只有这四条），不多删也不少删。
- **反例双向坐实**：摘掉这四行重新编译 → S6 exit `1`，报文即 `FOREIGN KEY constraint failed`；还原重编译 → exit `0`，`markerResidue=0`、`originResidue={"total":0,"byTable":{}}`、`result=GREEN`。
- **与 R41 同型**：两条都不是新写的 bug，而是**并行改动把一条从没被行使过的路径第一次真正跑起来**，潜伏缺陷才现形（R41 是"宣称对某 MV 给建议却没冻结它的当值"，R44 是"清理服务从没见过带六层事实的合成库"）。

### R49 · 换文件防护因 `ino` 精度丢失而静默失效（2026-08-20，Claude Opus 5）

🔴 **入口是一次"未复现的偶发失败"，查下去是真缺陷，不是 flaky。**

- **起点**：接链后第一次完整 `verify` 停在 `test/p0b-safe-xlsx.js` 的 TOCTOU 竞争夹具，`parseFile()` **根本没抛错**。单跑 **30/30 通过**，第三次 `verify` 也未复现。两次 `verify` 日志到该行前**逐字节相同**——同代码同夹具，只有结果不同。
- **先排除的三条**（都实测，不是推断）：①单跑 30 轮、②CPU+I/O 满载下简化复现 40 轮、③"Windows 上 `ino` 恒 0" —— 本机实测 `ino` 可区分、open 后 rename 换文件确实判为身份不同。
- **根因**：`sameFileIdentity()` 比较的是 `fs.Stats` 的 **Number 形态 `ino`**。Windows 的 NTFS File ID 是 `(序列号 << 48) | MFT 记录号`，实测量级 **~9.5e15，已超过 `Number.MAX_SAFE_INTEGER`（9007199254740991）**，转 double 后 **ulp = 2**；而先后创建的两个文件 MFT 记录号往往**只差 1**，四舍五入落进同一个 double 桶。

  ```
  真实 File ID: 9570149209539972 / 9570149209539973   （差 1）
  Number 形态:  9570149209539972 / 9570149209539972   （相等）
  ```

- **实测发生率**：按夹具同样的方式（`copyFileSync` 连造两个并存文件）取 **400 组**，其中 **18 组（4.5%）** 真实 File ID 不同而 Number 形态相等，最小真实差值为 `1`。这解释了为什么"单跑复现不了、跑完整 verify 偶尔中招"——命中与否取决于当时 MFT 分配到的记录号是否落在同一个桶里。
- **影响面**：`sameFileIdentity()` 对**两个不同的文件返回 true**，即 open 之后被替换的文件被当成同一个文件放行——**这是一条安全控制的静默失效，不是测试问题**。全仓 grep `\.ino`，该模式**仅此一处**（另一处是本轮新加的诊断输出）。
- **修法**：身份比较改用 `bigint` 形态精确比较（`fs.statSync(realPath, { bigint: true })` + `fs.fstatSync(fd, { bigint: true })`）。`opened` 仍保留 Number 形态供 size 判定使用——它取自 fd，不受路径竞争影响；对同一 fd 再取一次 bigint stat 不引入新竞争窗口，路径侧仍然只 stat 一次。**未改动 size / isFile / 软链接 / reparse 任何一条既有判定。**
- **反例把 4.5% 变成 100%**：新增夹具直接喂一对「真实值差 1、Number 形态相等」的 ino（`9570149209539972n` / `...73n`），并**先断言这对前提成立**（两值不等 + Number 形态相等），否则这条反例逼不出精度问题。只覆写 `ino`，size/mode/isFile 沿用真实 stat，避免顺带放宽别的判定。
  - **先证红**：把 dist 里两处 `{ bigint: true }` 摘掉（即修复前写法）→ exit `1`，报文与当初那次神秘失败**完全一致**（`应拒绝并返回 XLSX_FILE_CHANGED`）。还原 → exit `0`，**连跑 10 轮 10 绿**。
- **顺带补上的诊断**：原断言只说"应拒绝并返回 XLSX_FILE_CHANGED"，无法区分「夹具没换成」与「换了但没检出」，而这两者根因完全不同——这正是当初无法定位的原因。现在失败会带出 `replacedAfterOpen` / `swapError` / 观测到的 open 调用 / 三个文件各自的 ino。**断言强度未变**。

### R48 · 出包重生成语料时 R26 判红暴露的两个独立缺陷（2026-08-20，Claude Opus 5）

发现路径：用户要求"重生成语料 + 出包"，第一次 R6 交付门实跑 **落盘 exit `1`**（后台通知报 0，仍是那个已知陷阱），阻断点为 `TC65-DEGENERACY-SCAN` = `RED`。两条缺陷此前从未被行使过——8-18 那轮语料生成恰好跑进了 1 秒内，而 R43 的两条精确豁免是 8-19 才写下、从没进过一次真实交付跑。

**缺陷① `label_pairings.paired_at` 的结论取决于机器快慢**

- 实测未决项：`time_collapse label_pairings.paired_at`，8045 行跨度 `0.0000` 天（06:11:56 ~ 06:11:57），门槛 ≥ 1 天。
- **先判定"是不是真缺陷"**：`label_pairings` 的业务时间由 `label_sampled_at` 承载，实测 **8045 行铺满 1085 个不同日期、2023-09-01 ~ 生成日**；`paired_at` 全仓只在建表语句里出现一次（`DEFAULT (datetime('now'))`），**无任何代码读取**，不参与哈希/外键/枚举。它是记账列，与已有 9 条 `time_collapse` 豁免（`imported_at`/`assessed_at`/`computed_at`/`performed_at` …）完全同类。**生产上取当下是正确行为，不改产品代码。**
- **真正的缺陷在于不确定**：整包配对是一次批量提交，8045 行恰好卡在 1 秒边界——跑进 1 秒→单值触发 `constant_column`，跑过 1 秒→双值改触发 `time_collapse`。两种走向各需一条豁免，而**未命中的豁免在 `--strict-exemptions`（交付口径）下单独就判红**（`test/v65-r26-degeneracy-scan.js:184`：unresolved=0 仍 RED），所以无论怎么配都必留一条僵尸。
- **修法**：`seed-factory/service.ts` 在 `pairLabelsWithFeatures()` 之后，把本包范围内的 `paired_at` 统一收敛到**本次提交的最早实际时刻**（`MIN(paired_at)`，是真实观测值不是编造时间）。"批量生成瞬间完成"从偶然变成明确事实，扫描随之确定：恒定单值 → 只报 `constant_column`，由既有 `bulk-generation-paired-at` 消化。同时把该豁免的理由改写为指名 `label_sampled_at` 承载业务时间并记录实测跨度。
- **重生成后实测**：`paired_at` 8045 行 **distinct=1**；`label_sampled_at` 仍 1085 天不变。

**缺陷② 宽豁免把精确豁免整个盖住（门自身的缺陷）**

- `matchExemption()` 用 `Array.find` **按清单顺序取第一条**。`production_evidence_snapshots.blocked_reason_code` / `blocked_dims`（各 2225 行全 NULL）被表级宽豁免 `evidence-snapshot-lifecycle-nulls` 抢先吸收，而那条的理由逐列列举的是 `invalidated_at` / `recommendation_id` 等，**根本没提这两列**。
- **两层后果**：①收据把这两列归到一个说不通的理由上（收据的可追问性直接失效）；②R43 为它们写的两条精确豁免永远不被命中，在交付口径下当成僵尸判红。
- **修法**：改为**取最精确的匹配**（精确列 2 分 > 精确表 1 分 > 全通配 0 分，同分保留先出现的）。
- **反例（新增进 TC65-DEGENERACY-SCAN）**：红态夹具上同时挂宽豁免 `fixture-wide-null`（**故意排在前面**）与精确豁免 `fixture-precise-note`，断言发现必须归给精确那条、且精确那条不得进 `unused_exemptions`。**先证红**：把 `matchExemption` 换回取第一条 → exit `1`，报文 `同时命中时必须归给精确豁免，实际归给了 fixture-wide-null`；还原 → exit `0`。
- **只读复核坐实**：用修好的匹配器重扫第一份（未重生成的）语料，两列已分别归到 `evidence-snapshot-blocked-reason-projection-null` / `evidence-snapshot-blocked-dims-projection-null`，那两条僵尸消失，只剩 `paired_at` 一条未决——与上述分工完全吻合。

**缺陷③（同轮发现）：这道门根本不在任何链里**

- 本轮完整 `verify` 日志里 `TC65-DEGENERACY-SCAN` 命中 **0 次**；`package.json` 中 `test:v65-r26-degeneracy-scan` **不被任何脚本引用**。唯一跑过扫描器的是手工调用、同样不在链内的 R6 交付门，且它直接 spawn `scripts/v65-degeneracy-scan.js`、**绕过夹具门**——所以缺陷②的匹配逻辑从来没被任何断言守过。
- **修法**：接入 `test:v65-light`（→ `test:quality-gates` → `verify:body` → `verify`），排在 `test:v65-delivery-routing` 之后。

**与 R41/R44 同型**：三条都不是新写的 bug，而是**一次真实执行第一次把某条从没被行使过的路径跑起来**，潜伏缺陷当场现形。

### R47 · R46 修复激活的 H5 自适应校准路径本身不可复现（2026-08-20，Claude Opus 5）

🔴 **这是 R46 修复带出来的新问题，必须在重标定 G1 golden 之前解决——它现在是 R39 前置①的全部内容。**

- **受控实测（三轮连跑，同一后台任务内、期间无任何并发命令）**：

  | 对比 | R46 修复**前** | R46 修复**后** |
  |---|---|---|
  | 空闲两轮实际输出差异 | **0（逐字节相同）** | **28**（A/B）、**29**（B/C）、**29**（A/C） |

  修复前那条路径每轮都抛异常回退，回退是确定的，所以整体确定；修复后它第一次真正参与计算，不确定性随之显形。**修复没有制造缺陷，是让一条一直存在的不确定路径开始生效。**
- **差异边界（已测实，不是推断）**：`metrics.train` 的 mae/r2 与整个 `contract.*` 段**零变化**；变的全部集中在预测期与其下游——`raw_in_domain_prediction.q10/q90/conf_lo/conf_hi`、三处 `aleatoric_uncertainty`、`confidence_score`/`trust_score`，以及被这些带着走的 `reverse_infer` 整个解（`risk_score`、`cvar_5`、`feature_recommendations` 等）。
- **机制线索（未坐实，标为线索不是结论）**：`build_adaptive_calibration()` 自身是纯计算，`uncertainty.py` 全文无 `now()`，`_time_bucket` 还显式拒绝伪造时间戳——**该模块本身是确定的**，所以不确定性在它的**入参**或**消费端**。消费端在 `training.py` 预测路径的 `calibrate_interval(pred, q10, q90, {'adaptive': _adaptive})`：`_adaptive` 由 `unavailable` 变为真实校准后，区间随之改变。但**差异起点是 `q10/q90` 本身**，它们来自分位数 booster 与 GP 回退分支（`_residual ± 1.645·gp_std`），仍需隔离。
- ✅ **上述边界已实测，严重度据此下调**：隔离服务里训练一次后对同一输入连续预测 4 次，**四次结果逐字节相同**（`predicted_value=83.453`、`q10=83.3504`、`q90=83.1829`、`conf_lo=82.03890991`、`conf_hi=84.49438477`、`confidence=0.8996`、`trust=0.7911`、`aleatoric=0.004`）。**结论：不确定性只在训练环节，不在推理环节。** 生产上「同一任务两次预测给出不同区间」不会发生；变的只是"重训得到略有不同的模型"，属常规 ML 行为。**因此本条不阻断出包，只阻断 G1 golden 的重标定。**
- **顺带印证 R45**：上面这组实测里 `q10 = 83.3504` **大于** `q90 = 83.1829`——**分位数交叉真实且常见，不是边角情形**；`abs()` 修复后 aleatoric 得 `0.004`（正值）。修复前这里会得到负数。
- **与 R39 的关系**：R39 前置①原本描述为"负载相关、根因未定位"，现在收窄为**明确目标**——让 H5 自适应校准这条路径成为确定的（或证明其不确定性在可接受范围并相应设计容差）。前置②（绝对容差下限）已交付。

### R46 · H5 自适应不确定性校准从未真正生成过（2026-08-20，Claude Opus 5）

- **怎么发现的**：查 R39 负载相关性时，给侧车加 `PYTHONUNBUFFERED=1` 拿到了此前一直丢失的 stdout，第一行就是 `[ML] H5 adaptive UQ calibration build failed; existing interval retained: The truth value of an array with more than one element is ambiguous`。**每一轮训练都在报，从来没人看见。**
- **根因**：`ml/engines/uncertainty.py` 的 `build_adaptive_calibration()` 用 `ys = list(y_values or [])` 取默认值。调用方 `training.py` 的 H5 段传进来的是 **numpy 数组**，`array or []` 会触发 numpy 的 `__bool__`，多元素数组直接抛 `ValueError`。异常被调用点的 `except` 吞成 `_interval_payload['adaptive'] = {'status':'unavailable','reason':'ADAPTIVE_CALIBRATION_BUILD_FAILED'}` —— 一个没有任何人读的状态位。
- **先红（实测复现，非构造）**：直接以 numpy 数组调用该函数 → `ValueError: The truth value of an array with more than one element is ambiguous`；同样数据换成 python list → `status='available'`、`calibration_n=4`。**证明整条 H5 自适应作用域校准（process/product/condition/cycle/time 分组裕度）在生产路径上从未产出过。**
- **修法**：三处默认值改为显式与 `None` 比较，不依赖真值性。verified：numpy 入参 → `status=available`、`scope_axes=['process_code']`；`None` 与空数组 → 优雅 `unavailable`（不伪造校准）；长度不一致仍响亮抛错（不顺手放宽既有校验）。
- **反例**：把三行退回 `list(x or [])` → 门 exit `1`，**只有 S1 转红**。这与门内注释一致并已实测：`None or []` 与 `array([]) or []` 都不抛，**只测 None/空值抓不住这个 bug**，必须用多元素 numpy 数组。
- **绿态与接线**：`npm run test:v65-r46-adaptive-uq` exit `0`（5/5），挂 `test:v65-heavy`（需 `ml/.venv`）。已连带重新冻结 PyInstaller exe。
- **已扫同类第二处，结论是没有**：按 `\b(list|len|sorted|tuple|dict|iter)\(\s*\w+\s+or\s+[\[\{\(]` 扫全部 `ml/**/*.py`（排除 `.venv` 与 `dist` 内的第三方副本），其余命中为 `training.py:602/603/3032/3034`、`uncertainty.py:423`、`gpbo.py:147`——入参分别来自 JSON schema 的 list/dict 与 `_feature_medians`（`training.py:1302` 循环里构造的普通 dict，三处赋值均不涉及 pandas/numpy），`x or default` 对它们是安全的。**同一个 bug 很少只出现一次，所以扫过；这次确实只有一处。**
- ⚠️ **本条与 R39 的关系**：R39 把在线基线的漂移归因于「弃权/不确定性机制落地」，而这套机制的**自适应校准分支其实是坏的**。R39 重标定时必须重新评估——现在 golden 冻的是"校准失败后的回退区间"。

### R45 · 偶然不确定性可算出负数 + R42 门由源码正则改造为行为门（2026-08-20，Claude Opus 5）

**R45 修复**

- **先红（实测，非构造）**：G1 在线基线跑出 `metrics.predict_in_domain.aleatoric_uncertainty = -0.0027`。不确定性是方差量纲的归一化量，负值无物理意义。
- **根因**：`ml/engines/training.py` 里 `aleatoric = round(min(1.0, mean(widths)/0.5), 4)` **只夹上界**，而紧挨着的下一句 `epistemic = round(min(1.0, max(0.0, -ood_score/0.5)), 4)` **两端都夹**。触发条件是分位数交叉（q90 < q10）使 `widths` 出现负项。
- **判据不是"和 golden 差多少"，是"这个量纲允许负数吗"**。同文件的 conformal 路径早已用 `min()`/`max()` 兜住交叉（见 `conf_lo`/`conf_hi`），证明交叉是本代码库**已知且已被防御**的情况——aleatoric 那行只是漏了。
- **修法**：宽度取 `abs(q90-q10)`，与 conformal 同口径；`max(0.0,…)` 作纵深防御；交叉事实通过 `[ML Uncertainty] 分位数交叉` 告警暴露，**夹住数值但不吞掉事实**。为让这段能被直接调用测试，从 `TrainingEngine` 内联块提取为模块级 `decompose_uncertainty()`（内联时无法构造交叉输入验证边界）。
- 🔴 **反例实测两轮，结论与直觉相反，务必照抄结论不要照抄直觉**：
  - **反例 A**（去掉 `abs`，保留 clamp）→ **只有 S3 转红**。S1/S4 那两条"不得为负"**抓不住它**——`max(0.0,…)` 把负值夹回 `0.0`，断言照样通过。真正有鉴别力的是 S3 断的**具体值**：裸差值下正负宽度互相抵消得 `0.0`（伪装成"零噪声"），取绝对值才得 `0.08`。**只断区间不断值，这个 bug 就漏过去了。**
  - **反例 B**（保留 `abs`，摘掉 clamp）→ **6 条全绿，无一转红**。即 clamp 当前是**不可达的防御**，没有任何输入能逼出它。**如实标注：本门无法证明 clamp 必要**，留着只是防日后有人改动宽度算法时静默重新引入负值；S1/S4 的价值是输出域契约，不是在守 clamp。
- **绿态与接线**：`npm run test:v65-r45-uncertainty-bounds` exit `0`（6/6）。因需 `ml/.venv`，按 `test:p0-c-ml-cold-start` 与 R33 的既有惯例挂 `test:v65-heavy`（在 `verify:nightly` 链上），**不进常规 `verify`**。
- ⚠️ 改了 `ml/engines/*.py` 已连带重新冻结 PyInstaller exe——打包态没有源码回退，陈旧 exe 打进去就是跑没修过的侧车。

**R42 门加固（原门 12 条全是源码文本正则）**

- **问题**：原门守的是"代码里有没有这几个字符串"，一次无关重构就能把它顶红，真出行为回归却不一定发现——属「门要守能力不守实现」。
- **改造后 11 条断言，行为 10 条 / 文本 1 条**：在**真实迁移后的 schema** 上行使 CHECK 与触发器（读 `sqlite_master`，不是读源码）；直接调用纯函数 `evaluate()` 验证内容裁决 BLOCKED 仍活着**并配反向用例**（全绿七维判 QUALIFIED，证明前一条非恒真）；在 v95 之前形态的表上实跑归一化，验 v1→LEGACY_V1、v2 的 VALID/STALE 一个没动、**4 行 `snapshot_sha256` 零漂移**；fail-closed 与**整包回滚**各一条。只有"发布结果类型改名 REJECTED"无法从运行时观测，保留 1 条文本断言并在门内显式标注。
- 🔴 **改造过程中门抓到了我自己的两处夹具错误**，这恰是行为门相对文本门的价值：
  - 第一版 CHECK 探针没补齐 NOT NULL 列，实际撞的是 `NOT NULL constraint failed: task_id`，**根本没走到 CHECK**。门因为只认 `/CHECK constraint/` 而拒绝判绿——若当初写成"只要报错就算守住"，就会得到一条恒真断言。
  - 第二版 fail-closed 断言按 `/BLOCKED/` 匹配报错文本，而 SQLite 报的是允许集 `CHECK constraint failed: snapshot_status IN ('VALID','STALE','REVOKED','LEGACY_V1')`，不含违规值。
- **顺带查清一件事**：直接调 `migrateV95ForTest` 失败后会留下半迁移残留（`ADD COLUMN` 的默认值已落到所有行）。**这不是缺陷**——真实运行器 `db-migrations.ts` 是「每包独立事务，失败整包回滚、`user_version` 不前进」。已把这条保证本身写成断言（同样的事务包法复现一次，要求表结构与数据零变化）。
- **反例**：把 `dist/main/migrations/v095.js` 的 `LEGACY_V1` 全量退回 `BLOCKED`（13 处）→ 门在第 3 条 CHECK 行为断言处 exit `1`；从备份还原后 11 条全绿 exit `0`。

### R37 · 语料瞬时态收口与门接线（2026-08-20，Claude Opus 5）

- **裁定采用方案 ①**（登记里"倾向 ①"的那一条）：承认 `calling_model` 不可静态覆盖，语料改铺稳定态，全谱覆盖口径由 12 态收窄为 **11 态**。方案 ② 被否决的理由是实质的而非省事：给这批任务补"未超时"的 `updated_at` 等于把语料时间线钉死在构建时刻，与 R25 刚统一的历史业务时间直接冲突，且换机器/换日期后又会复发。
- **实现早已落地、缺的是收尾**：`src/tools/seed-factory/service.ts` 的 `LIFECYCLE_STATES` 已从 12 态剔除 `TaskStatus.CALLING_MODEL`（保留 `AWAITING_OFFLINE_RESULT`——经核实它不受任何启动期逻辑改写，是合法稳定态，不能一并误删）。本轮补的是**门接线与实施记录**这两件，此前门写好了却不在任何链上，属 R31「门必须接进链」的原样复发。
- **绿态**：`npm run test:v65-r37-transient-state` 落盘 exit `0`——`literalLifecycleStateCount=11`，生成 450 条闭环任务、**`calling_model` 计数为 0**、稳定态 11 种（`reviewing` 54 / `review_completed` 27 / 其余各 41，合计 450）。
- **反例（先红后绿，实测非恒真）**：把 `TaskStatus.CALLING_MODEL` 加回 `LIFECYCLE_STATES` → 门落盘 exit `1`，报文即预期的 `R37 反例命中：LIFECYCLE_STATES 又把瞬时态 CALLING_MODEL 铺回了静态语料`；还原后复绿。
- ⚠️ **如实标注的反例边界**：字面量前置检查在生成之前就 abort，因此上述反例**只坐实了字面量那一条断言**，没有坐实"生成结果里没有 calling_model"那一条。后者不是恒真断言——它读的是真生成出来的 450 条任务的实际状态分布，且门同时断言 `生成态数 === 字面量条目数 === 11`（三者任一不符即红）；要单独给它做反例需连带重编译 `dist`，本轮未做。
- **接线**：挂进 `test:v65-light`（→ `test:quality-gates` → `verify:body`，即常规 `verify` 链）。位置正确的依据是它**不依赖真实 ML 侧车**——用的是 `test/helpers/v65-ml-contract-stub`，与同组的 `v65-s2-seed-entry` / `v65-s6-demo-isolation` 同规格（`spanDays:3`，隔离临时库，不触碰活动库）。接线后 `npm run test:v65-light` 整条落盘 exit `0`，链内 10 道门全绿。

### R39 · G1 在线 characterization golden 漂移（2026-08-19，Codex）

- **先红（两次独立落盘）**：`C:\Users\Administrator\AppData\Local\Temp\cognig-r39-before-20260819\r39-before.exit=1`；稳定复跑 `C:\Users\Administrator\AppData\Local\Temp\cognig-r39-repeat-20260819\r39-repeat.exit=1`。两次均由 golden 差异触发，不是超时或未执行。
- **差异不止新增字段**：当前 `predict.py` 额外返回 `abstain_reasons`、`abstained`、`applicability_domain`、`supplement_evidence`、`uncertainty`、`uncertainty_decision` 等键；同时观察到 in-domain confidence/trust、reverse-risk、OOD 判定以及 far/missing 输入的预测/区间与旧 golden 不同。该结果超过“只新增三个 response key”的安全刷新边界。
- **按提示词止损**：没有刷新 `test/fixtures/v62-g1/online-baseline.golden.json`，没有把孤儿门接入 `test:v65-heavy`，也没有修改 ML 预测实现；R39 保持 `🔄`，待单独登记 golden/模型语义重标定任务后再处理。

#### R39 补充诊断（2026-08-20，Claude Opus 5）——漂移**不是腐坏，是它要测的改进真的落地了**

本协调者独立复跑一次，落盘 `exit=1`（**后台通知谎报 `exit=0`，按纪律只认落盘**），并把 163 条差异逐段归因。结论与"语义漂移、需重标定"的定性一致，但**性质完全不同**，据此定的方案也不同：

- **contract 段的大量差异是比对方式的假象，不是 163 处独立变化。** `response_keys` 是排序数组且**逐下标精确比对**，往前面插入几个新键会让其后每个下标全部错位。实际只有两处键集合扩张：① `train_status` 多出 `artifact_integrity` / `artifact_recovery`——这是 **R33 本轮自己加的**；② `predict_*` 多出 `abstained` / `abstain_reasons` / `applicability_domain` / `supplement_evidence` / `uncertainty` / `uncertainty_decision`——弃权机制。
- 🔴 **G1 冻结的那条已知缺陷已经被修好了**：`contract.predict_in_domain.ood_status` 实际 `in_dist`、golden 期望 `out_of_dist`。域内样本被判域外正是 G1 当年**有意冻结**的 13 条现存错误行为之一。`predict_far_ood` 的 `out_of_dist` 未变（仍然正确）。**判别器现在真的能分辨了。**
- **metrics 段的变化同样有单一解释——弃权机制接管了不该预测的场景**：`far_ood` 与 `missing_features` 的 `predicted_value` / `conf_lo` / `conf_hi` / `interval_width` / `empirical_coverage` 全部由具体数值变为 `null`，`confidence_score` / `trust_score` 一律落到 `0.15` 地板；而 `in_domain` 反而升高（confidence `0.579→0.900`、trust `0.529→0.791`，区间由 `3.279` 收窄到 `3.113`）。即：**该拒答的拒答、该自信的更自信**，方向与 §四-8「复杂模型必须胜过基线」一致。
- **因此方案由「重刷 golden」改为「以改进为由重新标定并同步摘除该条冻结缺陷」**：这不是修一个烂掉的 fixture，而是 G1 存在的目的达成了。重标定时必须**同时把「OOD 不可分辨」从 G1 的现存缺陷冻结清单里摘掉**，否则下一个人会把已修好的行为当成"又漂了"。仍需负责人确认弃权机制的落地是预期内变更后再执行，然后接进 `test:v65-heavy`。
#### R39 再补充（2026-08-20，Claude Opus 5）——🔴 **推翻上面"可以重标定"的结论：夹具本身不可复现**

修完 R45 后连跑两轮（同代码、同种子、相隔数分钟），**同一指标在两轮之间大幅摆动**，远超 5% 容差：

| 指标 | 轮1 | 轮2 | 摆幅 |
|---|---|---|---|
| `predict_in_domain.aleatoric_uncertainty` | `0.0014` | 落回容差内（≈`0.0067`） | ~380% |
| `predict_far_ood.aleatoric_uncertainty` | `0.0911` | 落回容差内（≈`0.0671`） | ~36% |
| `predict_in_domain.interval_width` | `3.0561` | 落回容差内（≈`3.2786`） | ~7% |
| 差异总条数 | 163 | 160 | — |

**结论修正**：先前记录里"漂移是弃权机制落地的预期改进、可以重标定"这一半仍然成立（`ood_status` 由 `out_of_dist` 变 `in_dist` 等语义结论不受影响）；但**"重标定后接进 heavy"这个动作不能现在做**——在一个不可复现的夹具上冻 golden，冻出来的是一道**永远在闪红**的门，比现在的孤儿门更糟。**本条是实测推翻先前建议，不是补充。**

**⚠ 上表的措辞已被后续受控实验修正，见下面「R39 三补充」——准确说法是「**负载相关**」而不是「不可复现」。**

🔴 **另一个独立问题：容差模型对接近 0 的指标结构性不可满足（算术可证，与非确定性无关）**。比较用 `scale = max(|期望|, 1e-6)`，等于没有绝对下限；而指标一律 `round(x, 4)`，量化步长 `1e-4`。要让 5% 相对容差可满足，需 `1e-4 / |期望| ≤ 0.05`，即 **`|期望| ≥ 0.002`**。golden 冻的 `reverse_infer.risk_score = 0.0002` 低了一个数量级——两轮实测都稳定为 `0.0003`，**它不是 flaky，是数学上永远不可能通过**：一个舍入步就是 50% 相对偏差。golden 里 `< 0.002` 的冻结项需逐条按此重定口径。

**因此 R39 的正确顺序是三步，不能跳**：① 定位并消除夹具的非确定性；② 给接近 0 的指标加绝对容差下限（或改为不冻结这类指标）；③ **然后**才重标定 golden、同步把「OOD 不可分辨」从 G1 冻结缺陷清单摘除、接进 `test:v65-heavy`。R39 保持 `🔄`。

#### R39 三补充（2026-08-20，Claude Opus 5）——受控实验：不是"不可复现"，是**负载相关**

用 `V62_G1_UPDATE_GOLDEN=1` 抓取实际输出逐对对拆（不是看与 golden 的差异，而是看**两次实测之间**的差异）：

| 对比 | 条件 | 实测差异字段数 |
|---|---|---|
| A vs B | 两轮都在机器空闲时 | **0（逐字节相同）** |
| A vs C | 空闲 vs 人为把 CPU 压到 100% | **26** |
| D vs E | 同上，但把线程池钉成单线程后 | **28** |

**修正结论**：夹具在**空闲机器上完全可复现**；一旦机器繁忙就变。满载轮里 `reverse_infer.risk_score` 由 `0.0077` 变 `0.0244`（+217%）、`execution_complexity` 由 `0` 变 `0.3333`、`raw_in_domain_prediction.q10` 由 `83.4974` 变 `83.2422`，整个反算解随之挪位；而 `contract.*` 的键集与状态、`metrics.train` 的 mae/r2 **一处未变**。对一道 CI 门来说这仍是必须修的——没有 CI 保证机器空闲——但"不可复现"这个说法不准确。

🔴 **两条候选假设已被实验证伪，不要再走**：
- **① 超参搜索的墙钟预算**（`_search_xgb_hyperparams(..., time_budget_s=60.0)`）：拿到侧车日志后确认 `P6-3 超参搜索` **一次都没打印**——该分支要求 `validation_mode == 'random_kfold'` 才有 `kf`，本夹具走的不是这条路，搜索根本没执行。**假设关闭。**
- **② 多线程浮点归约顺序**：给子进程钉上 `OMP_NUM_THREADS=1` 等四个变量后重做满载实验，差异**从 26 变成 28，没有改善**。改动已回退，不留无效代码。**假设关闭。**

**根因仍未定位，如实标注为开放项。** 已排除：训练本身、超参搜索、线程数、反算优化器自身（`workers=1`、`seed=42`、按迭代数而非墙钟收敛）。

🔴 **顺带发现一个诊断盲区（这是上面查了两轮才看见侧车日志的原因）**：测试用 `stdio:'pipe'` 接侧车 stdout，Python 在非 TTY 下是**块缓冲**，而测试结束时 `kill` 子进程 → **缓冲区整体丢失**。实测五份日志里 `[G1 ML]` 前缀 **0 行**；加 `PYTHONUNBUFFERED=1` 后立刻出现 12 行。**在此之前我基于"日志里没有搜索行"下过一次结论，那是建立在缺失数据上的，不成立**——已作废重做。侧车侧的告警长期不可见，正是 R46 那个缺陷能潜伏这么久的直接原因。

**② 已交付**：`compareMetrics` 加入绝对容差下限 `METRIC_ATOL = 2e-4`（两个量化步），判据改为 `max(相对, 绝对)` 取宽者，并在报文里说明是哪一侧生效。取值依据见上：`2e-4` 足以吸收 `round(x,4)` 的舍入边界，又远小于实测的负载相关摆动（`1e-3`~`2e-2` 量级），**只吸收量化噪声，不掩盖不确定性**。

- 🔴 **一处不被上述故事解释的真缺陷（已于本轮修复，见 R45）**：`metrics.predict_in_domain.aleatoric_uncertainty` 实际为 **`-0.0027`（负数）**。偶然不确定性是方差量纲，负值无物理意义。根因在 `ml/engines/training.py:1084`——`aleatoric_uncertainty = round(min(1.0, mean(widths)/0.5), 4)` **只夹了上界没夹下界**，而紧挨着的下一句 `epistemic_uncertainty = round(min(1.0, max(0.0, -ood_score/0.5)), 4)` **两端都夹**，两者不对称说明是漏写而非设计。触发条件是分位数交叉（`q90 < q10`）使 `widths` 出现负项。**已于本轮修复并接线**：详见本文件 R45 记录（宽度改取 `abs()` 与 conformal 同口径、保留分位数交叉告警、提取为可直接调用的 `decompose_uncertainty()` 以便真测），并已连带重新冻结 PyInstaller exe。修复后该值实测由 `-0.0027` 变为非负。

### R40 · 演示经济链切换为真实数量字段（2026-08-19，Codex）

- **红态**：`C:\Users\Administrator\AppData\Local\Temp\cognig-r39r40r42r43-red-20260819\r40-red-final.exit=1`，旧实现无法在 `field_dictionary` 找到六条数量字段（实际为 `[]`）。
- **绿态**：`C:\Users\Administrator\AppData\Local\Temp\cognig-r39r40r42r43-green-20260819\r40-green-2.exit=0`，`TC65-R40-ECON-QUANTITY GREEN`。六条字段及单位为：浆料进料 `t`、燃料气 `Nm3`、外购电 `kWh`、蒸汽 `t`、针状焦产量 `t`、轻烃产量 `t`；进程量、原料量、产品量分别落入 `actual_value`、`value_number`、`actual_value_number`，绑定为 `measurement_role=quantity`、`pricing_eligibility=direct`。
- **边界与清理**：`seedDemoFieldEconomics` 未改动，密度/热值/温度仍作为质量或边际系数事实；六条数量字段随后经 D3 语义入口登记为 `MASS/VOLUME/ENERGY`，并在清理时先删对应语义修订历史再删字段，重载后不残留旧数量绑定。`required_for_formal_calc` 保持原有非必填语义，未为演示字段放宽正式核算判据。

### R42 · BLOCKED 三语义拆分与生命周期第五态（2026-08-19，Codex）

- **红态**：`C:\Users\Administrator\AppData\Local\Temp\cognig-r39r40r42r43-red-20260819\r42-red.exit=1`，旧发布结果类型仍要求 `SnapshotBuildBlockedV2`。
- **绿态**：`C:\Users\Administrator\AppData\Local\Temp\cognig-r39r40r42r43-green-20260819\r42-green-1.exit=0`，`TC65-R42-BLOCKED-SEMS GREEN`；`npx tsc --pretty false` 的最终落盘收据为 `C:\Users\Administrator\AppData\Local\Temp\cognig-r39r40r42r43-final-20260819\tsc-final.exit=0`。
- **实现与影响分析**：内容裁决仍持久化 `evidence_status='BLOCKED'`；发布事实/锚点/引用失败返回 `{status:'REJECTED', persisted:false}`；v1 生命周期列改为 `LEGACY_V1`，v95 对存量 `snapshot_status='BLOCKED'` 做归一化并同步 CHECK/触发器。已审阅所有 `snapshot_status` 读取点，未把遗留行冒充 `VALID`，未改动快照哈希或 evidence JSON。

### R43 · BLOCKED 原因与维度只读投影（2026-08-19，Codex）

- **红态**：`C:\Users\Administrator\AppData\Local\Temp\cognig-r39r40r42r43-red-20260819\r43-red-final.exit=1`，v94 专项入口尚未导出。
- **绿态**：`C:\Users\Administrator\AppData\Local\Temp\cognig-r39r40r42r43-green-20260819\r43-green-1.exit=0`，`TC65-R43-BLOCKED-CAUSE GREEN`；v94 在主回归的全新库与迁移可靠性场景中均随 v95 连续应用。
- **实现与边界**：v94 增加 nullable `blocked_reason_code`、`blocked_dims` 及索引，兼容 v1 顶层 `reasons[]` 与 v2 嵌套 `consumer_refs.evidence_gate.reasons[]`，发布 INSERT 同步投影；qualified 行保持两列为 NULL，未扩展 MV 维、未改变内容哈希。退化扫描中的两条全空列属于本包没有 legacy/v1 blocker 的结构性豁免，`npm run test:v65-r26-degeneracy-scan` 已以 `exit=0` 复核为非僵尸豁免。

### R39/R40/R42/R43 联合门证据（2026-08-19）

- `npm run test:v65-light` 落盘 `exit=0`；主回归 `npm test` 落盘 `exit=0`，汇总为 **1224 passed / 0 failed / 33 skipped / 1257 total**。
- `test:v64-d3-semantic-fill` 为 **15/15**；`npm run verify` 第二轮落盘 `C:\Users\Administrator\AppData\Local\Temp\cognig-r39r40r42r43-final-20260819\verify-final-green.exit=0`，同轮 `git diff --check` 为 `0`。首轮 verify 的旧 `30/4` 硬编码断言已按 R40 合法扩展为 36 行、保留 30 UNKNOWN 改善基线后修正，未放宽产品判据。
- `test:v64-d3-semantic-fill` 为 **15/15**；`npm run test:v65-r26-degeneracy-scan`、`npm run verify` 第二轮分别落盘 `exit=0`，verify 收据为 `C:\Users\Administrator\AppData\Local\Temp\cognig-r39r40r42r43-final-20260819\verify-final-green.exit=0`，同轮 `git diff --check` 为 `0`。首轮 verify 的旧 `30/4` 硬编码断言已按 R40 合法扩展为 36 行、保留 30 UNKNOWN 改善基线后修正，未放宽产品判据。
- 轻门迁移日志确认新库从旧 head 连续应用至 **v95**；v94/v95 的 reverse/forward 可靠性场景均在主回归与完整 verify 中通过。未执行 Git commit/push。

### E1 · 经济模块暂时下线 · 可摘边界与门禁分链（2026-09-06，Claude Opus 5）

- **交付范围**：方案 §5 的 T1-1 ~ T1-8 全部完成，交接清单 §7 已填满。**零新增迁移、零删表、零删列、零删文件**，migration head 仍为 `v95`；经济代码全部留在 `tsc` 编译范围内（判断一），`tsconfig` 未做任何排除。
- **T1-1 假依赖切除**：`readTaskNumericValues` 移到中性的 `src/services/task-field-values.ts`（三张任务值表列名各异的读取口径唯一实现）。`rule-engine-service` 不再 import 经济服务；`economic-calc-service` / `material-substitution-service` / What-if 预测层改为共用该模块。
- **T1-2 单一注册边界**：新增 `src/main/ipc/economics-module.ts::registerEconomicsModule(ctx)`，`ipc/index.ts` 不再直接调两个 registrar。preload 侧 `econ` / `economics` 收拢为单一条件挂载点 `economicsApiNamespaces()`。**实测经济通道 50 条**（`econ.ts` 47 + `economics.ts` 3，方案 §2.3 写的 44 是旧数，已在 §7.5 修正），preload 桥接 43 条。
- **T1-3 What-if 两层拆分**：新增 `whatif-predict-service.ts`（核心层：字段覆盖 → ML 预测 → 预测差，**零经济依赖**），`whatif-service.ts` 降为经济层（预测差 → 毛利差）。对外 API、`WhatIfResult` 形态与既有静态断言全部保持不变。R1 红线未动：`applyNestedOverrides` 仍是唯一实现，覆盖仍打在嵌套 `layer3...metrics[].actual_value`；`ml.ts` 三处改从核心层 import。
- **T1-4 运行时总开关**：`src/shared/economics-flag.ts`，env `COGNIG_ECONOMICS`，**默认关**。主进程在建窗前归一化成 `'1'/'0'`，sandbox preload 由继承的 env 读同一值（该路径经真机 BrowserWindow 实测确认可用）。渲染层能力查询接口 `window.moduleEnabled('economics')` + `applyModuleVisibility()`，已接在 `applyRoleVisibility` / `applyFeatureVisibility` 尾部各一次。
- **T1-5 门禁分链**：主链摘掉 J2/J3/J4/J5（`verify:body`）、B2 与 5 个 Q1 影子契约门（`test:quality-gates`）、R40（`test:v65-light`）、S2D1 经济访问（复合脚本拆分）；主回归的 5 个经济域随同一开关条件执行。新建 `npm run verify:econ`（`scripts/verify-econ.js`，18 个子门，全程打开态），保鲜纪律「发版前必跑」已写入 `package.json` 的 `//verify:econ` 说明键、脚本文件头与本记录。
- **T1-6 隐藏完整性门**：`test/v65-e1-econ-offline.js`（`test:v65-e1-econ-offline`，已接进 `test:v65-light` → 主链），**70 条断言**，覆盖①调不到②拿不到③看不见④可摘⑤不陪跑且没丢。通道清单从源码现解析，**不硬编码条数**。
- **T1-7 归因不修**：`test/v65-e1-golden-econ-attribution.js`，真实链路实跑收据见方案 §7.5 ①。比方案判断三多出一层：**整个仓库没有任何非测试代码写 `consumer_refs.golden_admission`**，真实快照一律先撞 `GOLDEN_ADMISSION_METADATA_MISSING`；四个生产口径值逐个实跑均被 `GOLDEN_ECONOMIC_STATUS_BLOCKED` 排除，对照组 `EXPLAINABLE` 入选（证明排除确由经济列造成，非其它维度）。**已归因、未修复**，修复须连同该门一起解冻。
- **T1-8 价值优化任务类型（主进程侧）**：`seed-data.ts` 三个脱敏模板与 `ECON_FLAG` 策略激活循环改条件补种（且关闭态不写 settings 标记，开关翻回还能补）；`db-seeds-demo.ts` 演示黄金任务类型改为条件取值。**`TaskType` 枚举定义与 `legacy-baseline.ts:1176` 的 CHECK 约束原样未动**（§2.9 ①⑨）。渲染层三处（`app.js` 标签映射、`page-task-center.js` 元数据块与创建下拉）按方案移交 E2。
- **连带改到的既有门（非顺手修复，是搬迁的必要连带，详见 §7.5 ③）**：`scripts/ipc-contract-check.js` 的 `parsePreload` 新增「跟随展开工厂」——不改则整片经济契约面会从该门视野里静默消失（不跟随时实测 108 条 `RENDERER_WITHOUT_PRELOAD`）；`test/v64-r1-whatif-override.js` 反例注入点跟随 helper 迁移，改后双向实测绿 `exit 0` / 反例 `exit 1`。
- **反例逐条实跑（六条，全部真红，非恒真断言）**：

  | 反例 | 注入点 | 实测 |
  |---|---|---|
  | RED-1 无条件注册 | 摘掉 `registerEconomicsModule` 的开关判断 | `exit 1`：`关闭态 registerEconomicsModule 不应注册任何通道：实得 true` |
  | RED-2 preload 无条件挂载 | 摘掉 `economicsApiNamespaces()` 的条件返回 | `exit 1`：`关闭态 window.api.econ 必须是 undefined：实得 {}` |
  | RED-3 摘掉侧栏属性 | 删 `index.html` 的 `data-module="economics"` | `exit 1`：`侧栏经济入口必须挂 data-module` |
  | RED-4 预测层加回经济依赖 | 给 `whatif-predict-service` 加一条经济 import | `exit 1`：`What-if 预测层不得依赖任何经济模块` |
  | RED-5a 经济门放回主链 | 往 `verify:body` 塞回 J2 | `exit 1`：`v60-j2-batch-accounting.js 仍留在主链上` |
  | RED-5b 从保鲜链删门 | 从 `verify-econ.js` 删掉 S11 | `exit 1`：`v65-s11-economic-audit.js 不在 verify:econ 里` |

  另有 `test:v64-r1-whatif-override` 的既有反例 `R1_FLAT_REVERT=1` 在 helper 迁移后仍实测 `exit 1`。

- **完整门（T1-9）实测，退出码均单独落盘后回读**（后台通知报的退出码不可信，本轮四次通知全报 0、落盘两次为 1）：
  - **`npm run verify` 落盘 `exit 0`**；同轮主回归 **`通过 1167 / 失败 0 / 跳过 35`，共 `1202`**。
  - **`npm run verify:econ` 落盘 `exit 0`**，18 个子门逐条 `exit 0`（收据见 §7.4 表与运行输出）；其中打开态主回归为 **`通过 1224 / 失败 0 / 跳过 33`，共 `1257`**——**与 E1 之前的历史基线逐数相等**，说明那 55 条经济用例是被条件跳过、不是被删掉。
  - `npm run test:ui` 关闭态落盘 `exit 0`（含新增断言「经济下线态侧栏无经济入口」，真实 Playwright 渲染层核验）。
  - `npm run build`、`npm run ipc:contract`、`npm run test:docs-truth`、`npm run test:doc-links`、`i18n:check`、`design:lint`、`inline-handler-census`、`keyboard-reachability-census`、`test-exit-code-census`、`test:v63-m1-maintainability` 均 `exit 0`。
- **本轮修掉的两处与经济无关但挡在门上的问题**（都给了实质理由，不是为过门调数字）：
  - 🔴 **`test/v62-i3-measurement.js` 是一颗按日期引爆的定时炸弹，2026-09-01 起必红，与 E1 无关**。`listExceptions` 内部 `evaluateBinding` **不传 `at`**，按真实墙钟判标定有效期；夹具最后一步却把 `calibration_valid_until` 写死成 `'2026-09-01'`。归因证据：把该字面量改成 `2099-01-01` 后同一文件立刻 `exit 0`，其余一字未动。已改为相对真实时钟取远期上界，**门的成败不再取决于今天是几号**。
  - `test/domains/expression-scaleup-parsing.js` 的 SME3-1/2 调 `whatIfSvc.checkRules`——该方法随 T1-3 下沉到预测层（它本来就是工艺侧的第一道规则拦截，不是经济）。已改指向真正的持有者 `whatIfPredictService`，被测能力不变。
- **本轮发现但按纪律未修、已单独登记的既存缺陷**：`test/domains/h1-quality-gate.js:150` 用了未在 `run({...})` 参数里解构、`run-tests.js` 也没传的 `dbMod`，于是 SH1 落库段每次都打印 `⚠ SH1 建库失败: dbMod is not defined` 并 skip——**从来没真正跑过**。非本轮引入，不在 E1 范围，已作为独立任务登记。
- **四轴不变**：本轮全部落在第一轴（仓库实现/测试）。现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go。**零新增迁移**（head 仍 `v95`）、**零删表删列删文件**、未触碰活动用户库、未执行 Git commit/push。

### E2 · 经济模块暂时下线 · 消费点降级与测试搬迁（2026-09-07，Claude Sonnet 5）

- **交付范围**：方案 §6 的 T2-1 ~ T2-6 全部完成，交接记录已登记进方案 §7.6。**零新增迁移、零删表、零删列、零删文件**，migration head 仍为 `v95`。详细逐点记录（含两处对自身前序判断的纠正）见 [`../经济模块暂时下线方案.md`](../经济模块暂时下线方案.md) §7.6。
- **T2-1 主进程 6 处降级**：`scaleup-service.ts::assessEcon()` 加 `isEconomicsEnabled()` 前置拦截（关闭态 `throw`）；`buildFeasibilityReport()`/`getProjectSummary()` 的 `econ` 字段按约定跳过；`audit-pdf-service.ts` 的 `formalStatus` 判定与「经济依据」封面行按开关短路；`services/index.ts` 的 `economicResultService` 单例条件导出；`seed-factory/service.ts` 的两处经济生成调用条件化；`causal-benefit-attribution-service.ts` 验证既有降级已安全，未改代码；`demo-data-service.ts::installNeedleCokeDemoData()` 条件跳过经济演示子调用。
- **T2-2 渲染层 8 页降级**：`page-dashboard.js`「经营」场景整块 + 设备损耗调用点；`page-case-review.js` 黄金批次经济面板整块；`page-process-graph.js` **五处**全部处理（经济准入徽标、`can_econ_input` 复选框含保存回退旧值、健康经济损失面板、行业包预览徽标、经济系数录入段+列表列+推导按钮）；`page-scaleup-center.js`「经济性」标签页从 tab 列表摘除；`page-ml-monitor.js`「设备健康经济损失」面板 + 「经济目标寻优」整块；`onboarding-wizard.js` 引导文案条件化并修复账套激活调用点的未捕获拒绝风险（见下）；`page-decision-center.js`/`evidence-drawer.js` 核实既有代码已安全，未改动。
- **T2-3 价值优化任务类型渲染层三处**：`app.js` 标签映射、`page-task-center.js` 元数据块与创建下拉三个 option 均条件化；`TaskType` 枚举与 CHECK 约束原样未动。
- **T2-4 入口与路由**：`index.html` 页容器补 `data-module="economics"`；`app.js` 的 `switchPage()` 加经济模块专属 fail-closed 分支（容器 div 未删除，仅隐藏挡不住绕过菜单的直达调用）。**`pageTitles`/`pageSubtitles` 核实后判定不应条件化**（与 `page-scaleup-center` 同规格，且被既有门 `test:v63-q1-shell-navigation-ui` 的 SE4A-5 静态一致性断言覆盖，条件化会导致该门判红——已改回无条件注册，只加固可达性把关点）。
- **T2-5 测试分类（77 个涉经济测试）**：72 个不受影响原地留主链（多数是 `economic_status`/`reconciliation` 假阳性，少数依赖无条件内置播种或绕开注册边界的用例）；2 个用例（`scaleup-risk-topology.js` S83-1/S83-2、`security-credibility-regression.js` SGX-7）因直接断言 `assessEcon()` 真实计算值，移交按 `economicsOnline` 域内跳过（`verify:econ` 打开态真执行）；3 个用例（`v65-s3-timeline.js`/`v65-s7-s10-capability.js`/`v65-s12-delivery.js`，均属 `test:v65-heavy`/`verify:nightly`）因三年语料触发 R23 v2 证据发布硬依赖 `economic_calculation_runs`，改为文件内强制 `COGNIG_ECONOMICS=1`；0 个双跑（触达经济核心计算的场景两态期望值天然不可能相容，只能二选一移交）。
- **一处运行时 bug 顺带修复（T2-1 副作用的必要连带，非顺手改动）**：`database.ts::seedBuiltinNeedleCokeDemo()` 在 DEVELOPMENT/DEMO 模式下无条件播种经济演示账套（不受总开关影响），导致 `onboarding-wizard.js` 原代码在关闭态仍会走到 `window.api.econ.activateBook(...)`（该通道未注册，`window.api.econ === undefined`），且该调用点不在 try/catch 内，会造成未捕获 Promise 拒绝，安装演示数据按钮在关闭态点击后静默不完成安装流程。已补 `moduleEnabled('economics')` 前置判断。
- **T2-6 交付门实测，退出码均单独落盘后回读**：
  - **`npx tsc -p .` 全量重编译 `exit 0`**。
  - **`electron --no-sandbox test/v65-e1-econ-offline.js`（T1-6 隐藏完整性门）`exit 0`，70 条断言通过**——确认 T2 未破坏 T1 的边界承诺。
  - **`npm run verify:econ` 落盘 `exit 0`**，18 个子门逐条 `exit 0`；打开态主回归 **通过 1224 / 失败 0 / 跳过 33，共 1257**——与 E1 交付时的历史基线逐数相等。
  - **`npm run verify` 落盘 `exit 0`**（关闭态、主链形态）：`run-tests.js` 内层 **通过 1164 / 失败 0 / 跳过 38，共 1202**，随后 271 个独立子门逐条通过。首次实跑 `test:v63-r2-reachability` 曾因系统负载下的 Playwright 超时 `exit 1`（与经济模块任何改动无关，单独重跑立即通过），清空残留进程后完整重跑全链 `exit 0`。
- **四轴不变**：本轮全部落在第一轴（仓库实现/测试）。现场仍 `NO_FIELD_CONCLUSION`，发布仍 No-Go。**零新增迁移**（head 仍 `v95`）、**零删表删列删文件**、未触碰活动用户库、未执行 Git commit/push。
