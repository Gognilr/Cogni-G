# V6.2 · 工业决策图、可信上下文编译与稳健优化 — 任务清单（唯一状态源）

> 规划日期：2026-07-29。修订日期：2026-07-30（Claude Opus 5 源码复核后收口）。激活日期：2026-08-01（G0 通过，见 §十一）。  
> 规划来源：围绕三个连续专题形成——①图谱中心产品升级空间；②现有图谱/批次/稳态/衡算/黄金批次/周期/经济/建议能力的化工现场语义加深；③面向大模型、混合机理学习、图时序预测和工业极值优化的长期升级。  
> **本文件是 V6.2 唯一任务状态源**（见 `docs/CURRENT_BASELINE.md` 的 `active-status` 机器标记）。V6.1 42 项已全部完成并归档，`docs/V6.1/list.md` 只作前置事实与遗留人工确认项来源，不再领项。  
> 承诺范围：项目负责人 2026-08-01 裁定承诺**全量 45 项**。实施顺序仍按 §10.3 三切片推进，切片一先落地可现场演示；§10.3 关于"一次性交付、中途无法验证方向"的风险提示继续有效，不因承诺全量而撤销。  
> **就绪度规则（⏸ vs ⬜）**：只有依赖列所列任务**全部 ✅** 时才允许标 ⬜；依赖未齐一律保持 ⏸。⬜ 的语义是"现在可以领"，不是"迟早要做"。任何人把 ⏸ 改 ⬜ 前必须逐条核对 §三 前置表与依赖列，并在 §十一 记录依据。  
> 实施任务开工时必须先将对应项由 ⬜ 改为 🔄，写明实际执行模型、推理强度、范围与共享文件所有权；只有代码、测试、文档和指定门禁全部通过后才能改为 ✅。  
> 状态图例：⬜ 待开始（依赖已全部 ✅，可领）｜🔄 进行中｜✅ 完成｜⏸ 前置条件未满足｜🚫 明确禁止。  
> 编号纪律：任务 ID 在本战线内唯一且顺序递增；完成门只声明门名，用例编号在实施时按实际设计分配，禁止在规划阶段预写连续区间（详见 §十）。  
> 详细方案：[PLAN-图谱中心工业决策图与可信优化.md](PLAN-图谱中心工业决策图与可信优化.md)。  
> **不等激活的即办项**：见 §九，那里的缺陷是当前源码的现存 bug，不受本文件激活门约束。

---

## 一、版本定位

V6.2 不以“继续给图谱中心堆按钮”为目标，而是把现有 CogniGraph 从静态工艺拓扑和组态入口升级为：

> **时态—因果—机理—证据工业决策图**：同一份经批次、时间、质量和血缘核验的生产事实，经确定性编译后分别服务本地数值预测、物理/规则校验、根因诊断、受控大模型和稳健优化，并为每个结论生成可复现证据收据。

版本目标：

1. **专业**：节点、边、测点、介质、单位、时滞、控制角色、工况、周期和批次使用明确工业语义。
2. **精确**：预测训练与推理使用同一版本化特征契约；不以更多原始点、更多字段或更大模型冒充准确率提升。
3. **先进**：引入可组合局部机理、灰箱残差、自适应不确定性和风险约束的稳健多目标优化。拓扑感知时序 Challenger（H3）已推迟到 V6.3；"Pareto"一词在非支配集合实现并验证前不得用于产品表述，规划期统一称"策略点"。
4. **可解释**：所有预测、根因和候选方案可追溯到生产快照、图谱版本、字段血缘、模型版本、约束检查和被拒绝方案。
5. **失效安全**：缺证据、OOD、区间过宽、物理冲突、模型分歧或安全门失败时降级/拒答；大模型和学习策略不直接写 DCS。

“独一无二”“准确率提升”“最优收益”均不是规划阶段结论，必须通过同批次分组验证、影子运行和现场签字证明。

## 二、明确边界

### 2.1 必须复用的现有底座

- `cp_graph_nodes/edges/node_metrics`、`field_dictionary` 和单位/物性/工业极值表；
- `TaskContextBuilder` 六层包、GraphRAG 子图、规则引擎和脱敏/恢复链；
- XGBoost/GPR、SHAP、OOD/MSPC、Conformal/Mondrian、SINDy、BBN/DAG；
- `predictEphemeral`、反算、GPBO、DE 策略点（现有 `numPareto`，非真非支配前沿）、What-if；
- `production_evidence_snapshots`、`decision_run_manifests`、`graph_snapshots`、`data_lineage_records/data_usage_links`；
- `model_training_candidates/runs`、`model_qualifications/validation_runs/deployment_history`；
- 数据协调、经济运行、配置变更集、审计哈希链和 Capability Token。

无充分理由不得为这些能力再建平行真相表或第二套引擎。

### 2.2 永久或本版本明确禁止

- 🚫 完整数字孪生平台；只允许边界清晰、可校准、可降级的局部机理片段。
- 🚫 联邦学习、同态加密。
- 🚫 原始 historian 高频点直接外发；大模型只接收经证据窗聚合、脱敏和预算门控制的最小充分上下文。
- 🚫 让大模型充当权威数值预测器、物理求解器或安全控制器。
- 🚫 任何模型、强化学习策略或优化器直接写 DCS/MES 设定值。
- 🚫 跨量纲求和/平均、无单位数值、未声明标准状态的气体体积流量进入衡算。
- 🚫 使用随机任务、最新任务或最近黄金任务猜测批次权威事实。
- 🚫 在同一生产批次落入训练集和验证集的情况下宣称泛化准确率。

## 三、V6.1 硬前置

下表的 `Q` 均指 **V6.1 的 Q1～Q4**。为消除歧义，本文件 Phase 6 的测试相已从 `Q1～Q8` 改名为 `V1～V8`；跨文档引用 V6.1 任务时必须写全"V6.1 Xn"。

| V6.2 能力 | 对应本文件任务 | 必须先完成的 V6.1 任务 | 原因 |
|---|---|---|---|
| 权威批次状态图/回放/叠加 | I1、W2 | B2～B5、P1、P4、T1、R3、M5、M7、M10 | 没有批次事实、ACL、来源范围和真实证据窗就无法生成可信状态图 |
| 图谱驱动映射/测点语义 | I3 | B6～B8、P7、P8、M7 | 先解决来源作用域、映射版本、观测冲突和安全回灌 |
| 训练/预测准确性升级 | H2、H6、V3 | M1～M7、M9～M11 | 先建立批次身份、统一准入、同一特征 schema 和分组验证基线 |
| 受控大模型上下文编译 | C4、C5 | M8～M10 | 先完成嵌套字段白名单、全时序脱敏、Token/字节硬门和真实证据时间轴 |
| DXF/MOC 图谱版本 | W6 | X1～X4、R3 | 先关闭只读写入、无 token、非原子提交和工艺归属问题 |
| operator 运行视图 | W1 | R1～R4、V6.1 Q1～Q3 | 页面可达性必须建立在实体 ACL 和全链恢复上 |

**依赖一致性规则**：本表是权威前置源。任务总表的 `依赖` 列必须是本表对应行的超集；两处不一致时按本表执行。实施前由领项者逐条核对，不得只看任务行的依赖字段就开工。

## 四、全局工程裁定

1. **一份事实、四种编译产物**：数值特征包、物理/规则包、根因子图包、大模型语义包都引用同一 evidence snapshot，不各自查库拼装。
2. **静态定义与动态状态分离**：图谱定义版本不可被批次状态覆盖；运行快照只引用定义版本。
3. **量纲优先**：任何聚合、衡算、导数、偏差和优化目标先过单位/量纲/基准检查。
4. **时间是一等公民**：观测时间、有效时间、取样时间、化验完成时间、停留时滞、周期相位和事件窗口不能混用。
5. **机理是边界，不是假精确**：局部机理模型必须声明适用域、参数来源、残差和不确定性；不可用时结构化降级。
6. **LLM 只消费编译结果**：不让模型推测字段含义、单位、因果关系、缺失值或约束；响应必须引用 evidence ID。
7. **极值优化改为稳健最优区**：质量、安全、收率、能耗、设备寿命、排放和经济性共同构成带不确定性的可行域。
8. **复杂模型必须胜过基线**：混合灰箱模型只有在批次留出、跨工况和极端反例上优于既有 XGBoost/GPR 基线才可升级；本条同样约束 V6.3 的图时序模型。
9. **先影子、后建议、禁直控**：所有高级优化先离线回放，再影子运行，再人工批准建议；本版本不进入闭环自动控制。
10. **所有写入同事务或 outbox**：快照、模型结果、证据收据、审计和状态必须同成同败或具备可重试提交语义。
11. **一条候选准入链**：What-if、反算、GPBO、DE 策略点统一输出 `DecisionCandidateEnvelope`，由同一 `CandidateAdmissionService` 执行有限数、MV、单位、步长/斜率、工业极值、机理、OOD、区间、CVaR、证据门和非支配性检查。
12. **业务资格由服务端推导**：renderer、LLM 和优化器都不能自报 `QUALIFIED`、硬因果或可执行状态；证据冲突一律降级或阻断。

## 五、任务总表

### Phase 0 · 激活门与契约冻结

| ID | 状态 | 优先级 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|---|
| D0 | ✅ | P0 | **V6.2 立项与路线图**：整合三个专题、源码边界、目标架构、任务依赖、数据契约和验收矩阵。仅规划，不切换活跃战线。 | GPT-5.6 Sol，高推理；协调者集成 | 无 | 本文件+详细方案；文档门全绿 |
| G0 | ✅ | P0 | **V6.2 激活门**：核对 V6.1 硬前置、迁移 head、测试基线、未完成项和用户现场确认；项目负责人明确切线后更新动态基线。 | GPT-5.6 Sol，高推理 | V6.1 硬前置全部 ✅ | 门 TC62-GATE |
| G1 | ✅ | P0 | **现状表征与不可替代基线**：冻结现有图谱叠加、衡算、XGBoost/GPR、OOD、Conformal、反算、策略点的 characterization 数据集、指标和运行收据；新算法必须同样本对照。**交付物必须包含现存错误行为的 characterization 快照**（跨字段均值、无工艺过滤的边、固定 5% 容差），否则 I1/I2 改完无法用 diff 证明语义已纠正。 | GPT-5.6 Sol，高推理 | G0 | 门 TC62-BASE |
| G2 | ⬜ | P0 | **工业语义规范 v1**：定义资产层级、设备类、端口、测点角色、值语义、单位基准、介质/相态、控制关系、事件、周期、批次、状态和证据术语；对齐现有表并给兼容映射。 | GPT-5.6 Sol，超高推理 | G1 | 门 TC62-SEM |
| G3 | ⏸ | P0 | **版本与哈希契约**：统一 graph version、feature schema、mechanism schema、constraint set、unit set、evidence snapshot、compiler manifest 和 decision receipt 的 ID/hash/失效传播规则。 | GPT-5.6 Sol，超高推理 | G2 | 门 TC62-VERSION |
| G4 | ⏸ | P0 | **资源级 ACL、职责分离与审计原子性**：为批次、图谱 revision、语义、机理/因果断言、模型验证、候选、决策和导出建立 action+resource+site/plant/process scope；落实作者≠复核者、训练者≠验证/激活者、约束编辑者≠批准者，高风险写与审计同事务。 | GPT-5.6 Sol，超高推理 | G2、G3 | 门 TC62-GOV |

### Phase 1 · 现有功能的化工现场语义加深

| ID | 状态 | 优先级 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|---|
| I1 | ⏸ | P0 | **图谱叠加语义纠偏**：删除跨字段原始均值；补阶段结果值并按工艺过滤边；按主显示指标、MV/CV/QV/状态槽和逐字段标准化偏差展示；批次选择器读取权威 evidence snapshot，不再手输 ID、取最新任务或混用协调调整量/残差。**另须裁定 `process_code IS NULL` 遗留节点的归属**（见 §九-4，需数据回填决策，不是改 WHERE 就完）。 | GPT-5.6 Sol 高推理 + Terra UI | G2、V6.1 B2～B5/P1/P4/T1/R3/M5/M7/M10 | 门 TC62-OVERLAY |
| I2 | ⏸ | P0 | **物料/能量衡算引擎 v2**：以现有 `ReconciliationService` 为正式事实源，补单位和标准状态换算、仪表不确定性、库存积累、反应/相变、损失项、回流和周期设备语义；GraphRAG 简单求和只作组态提醒，结果区分数据问题、仪表问题、不可观测和真实工艺失衡。 | GPT-5.6 Sol，超高推理 | G2、I1 | 门 TC62-BAL |
| I3 | ⏸ | P0 | **测点语义与计量状态强化**：PV/SP/OP/MODE、安装位置、基准、量程、采样周期、质量码、标定有效期、权威来源和替代顺序纳入绑定与消费门。 | GPT-5.6 Sol 高推理 + Terra UI | G2、V6.1 B6～B8/P7/P8/M7 | 门 TC62-MEASURE |
| I4 | ⏸ | P0 | **稳态/批次/时滞口径强化**：复用 V6.1 特征 schema 和证据窗；按工艺/产品/工况定义必需稳态字段，缺失阻断；事件、停留时间和多速率对齐进入判稳/标签配对。 | GPT-5.6 Sol，超高推理 | I3、V6.1 M7/M9/M10 | 门 TC62-STEADY |
| I5 | ⏸ | P1 | **条件匹配黄金批次族**：黄金任务改为按产品、原料、负荷、季节、公用工程、催化剂/设备周期和运行模式匹配的可解释参照集合与包络。 | GPT-5.6 Sol，高推理 | I4、V6.1 M2/M3 | 门 TC62-GOLDEN |
| I6 | ⏸ | P1 | **事件—周期—设备健康证据闭环**：现有事件补来源/动作/恢复/确认原因/影响；周期健康从仅运行天数扩展到处理量、严重工况暴露、启停/切换和检修质量。 | GPT-5.6 Sol 高推理 + Terra UI | I3、I4 | 门 TC62-HEALTH |
| I7 | ⏸ | P1 | **经济与可执行建议口径**：区分预计机会损失/实际生产损失/财务确认收益；建议具备变量、方向、步长、速率、观察期、停止/回退条件、责任人和执行反馈。 | GPT-5.6 Sol 高推理 + Terra UI | I5、I6 | 门 TC62-ACTION |

### Phase 2 · 工业上下文编译器

| ID | 状态 | 优先级 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|---|
| C1 | ⏸ | P0 | **权威生产证据快照 v2**：扩展/复用 `production_evidence_snapshots`，冻结批次、时间、图谱、字段血缘、质量、事件、周期、模型和约束引用；上游失效可定向标记 stale/revoked。 | GPT-5.6 Sol，超高推理 | G3、G4、V6.1 M5/M10 | 门 TC62-SNAPSHOT |
| C2 | ⏸ | P0 | **统一图谱投影与一份事实四路编译**：新增唯一 `GraphProjectionService` 和类型化 `CanonicalContextIR`，同一 snapshot 编译数值特征包、物理/规则包、根因子图包和 LLM 语义包；扩展现有 `TaskContextBuilder`，禁止第三个 builder 或消费者再次独立查库拼装。 | GPT-5.6 Sol，超高推理 | C1、I2、I3 | 门 TC62-COMPILER |
| C3 | ⏸ | P1 | **问题锚定与语义子图检索**：按目标、异常、物料流、控制关系、时滞、证据强度和 Token 成本选择最小充分子图；记录入选/排除原因，并消除 `TaskContextBuilder`、`GraphRagService`、`prompt-rendering-service`、`llm-gateway`、`local-context-builder` 五处重复/无作用域的图谱拼装。 | GPT-5.6 Sol，高推理 | C2 | 门 TC62-RETRIEVAL |
| C4 | ⏸ | P0 | **安全动态摘要编译**：统一 mean/std/min/max/slope/n、T-2/T-1/T0、变点、周期相位和无量纲导数；所有派生值引用公式、单位和 schema hash。 | GPT-5.6 Sol，超高推理 | C2、V6.1 M8～M10 | 门 TC62-TEMPORAL |
| C5 | ⏸ | P0 | **外发最小充分包与硬预算**：在 V6.1 M8 上增加语义优先级、最终 Token/字节复验、成本门、字段清单、删减理由、结构化响应 schema 和 evidence 引用校验；最终 HTTP body 只保留一个 canonical graph block，原始 historian 点不出境。 | GPT-5.6 Sol，超高推理 | C3、C4、V6.1 M8～M10 | 门 TC62-LLMCTX |
| C6 | ⏸ | P0 | **携证据决策收据**：复用 `decision_run_manifests`、`production_evidence_snapshots` 和审计链，记录输入/图谱/规则/单位/模型/算法/裁剪/约束/不确定性/候选淘汰/人工决策。 | GPT-5.6 Sol，超高推理 | C1～C5 | 门 TC62-PROOF |

### Phase 3 · 图谱中心专业工作面

| ID | 状态 | 优先级 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|---|
| W1 | ⏸ | P1 | **运行/分析/组态/审计四视图**：不新增平行中心，在现有页面按角色与工作目的重组工具；operator 只读运行，工程师分析，admin 组态，审计视图只读追溯。 | GPT-5.6 Terra，中等推理 + Sol 权限复核 | I1、V6.1 R1～R4/Q1～Q3 | 门 TC62-VIEW |
| W2 | ⏸ | P1 | **生产批次时间轴与回放**：在现有数据叠加上增加证据窗时间轴，展示关键字段、事件、质量、化验、协调残差和黄金参照的演化；原始点留本地并按像素/窗口聚合。 | GPT-5.6 Sol 高推理 + Terra UI | I1、I4、C1、V6.1 B2～B5/P1/P4/T1/R3 | 门 TC62-REPLAY |
| W3 | ⏸ | P1 | **异常传播与根因证据路径**：以异常节点为锚，显示上下游传播路径、事件、规则、SHAP、统计/因果证据及强度；相关、推断、已验证原因分级，不伪称因果。 | GPT-5.6 Sol 高推理 + Terra UI | I2、I4、C3 | 门 TC62-RCA |
| W4 | ⏸ | P1 | **图谱工业就绪度体检**：拓扑、绑定、单位、量纲、标定、质量、流量边、约束、外发分级、模型覆盖和数据新鲜度形成可修复清单，不输出无依据总分。 | GPT-5.6 Sol 高推理 + Terra UI | I2、I3 | 门 TC62-READY |
| W5 | ⏸ | P1 | **图上选子图生成任务**：选择授权生产批次、问题锚点、证据窗和目标，复用 `process.importSubgraph` 与 V6.1 T1 自动装配任务；展示字段/质量/外发漏斗和阻断项。 | GPT-5.6 Sol 高推理 + Terra UI | W3、C2、V6.1 T1/R3 | 门 TC62-GTASK |
| W6 | ⏸ | P1 | **图谱版本差异与 MOC**：复用 `graph_snapshots` 和配置变更集，提供草稿、影响预览、物理/规则/模型重检、独立复核、发布和替代；历史任务永远引用原图版本。现有 `ConfigurationDomain` 只有 RULE/INDUSTRIAL_LIMIT/FIELD_CLASSIFICATION/ECONOMIC_PRICE_BOOK 四域、四眼只覆盖两域，须扩域并撤 `registerAutoApplied()` 高危路径。 | GPT-5.6 Sol，超高推理 + Terra UI | G3、G4、I2、V6.1 X1～X4/R3 | 门 TC62-MOC |

### Phase 4 · 混合机理与图谱感知预测

| ID | 状态 | 优先级 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|---|
| H1 | ⏸ | P1 | **局部机理片段规范**：为混合器、换热器、储罐、泵/压缩机、反应器、精馏/分离和周期设备定义输入、状态、方程、参数、适用域、误差和降级契约；不建设完整数字孪生。 | GPT-5.6 Sol，超高推理 | G2、I2、C1 | 门 TC62-MECH |
| H2 | ⏸ | P1 | **机理基线+ML 残差灰箱模型**：现有模型学习机理与工厂实绩的残差；训练/推理同 schema，OOD 时基线主导或拒答，参数和残差可追溯。 | GPT-5.6 Sol，超高推理 | H1、C2、V6.1 M1～M7/M9～M11 | 门 TC62-HYBRID |
| H3 | 🚫 | — | **拓扑感知时空 Challenger — 本版本不立项，推迟到 V6.3。** 理由：单机 Electron + 本机 Python、1k～10k 节点的部署形态下，图时序模型跑赢既有 XGBoost/GPR + 灰箱残差的先验概率低，而它会独占 Wave 4 的算力与验证预算。V6.2 只保留其 No-Go 前置定义（节点身份稳定、图谱有 revision、语义/单位完整、快照可重放、无同批次泄漏），供 V6.3 立项时复用。 | — | — | 不适用 |
| H4 | ⏸ | P1 | **时态因果—机理断言与证据层**：新增追加式 assertion/evidence revision，记录工艺/资产范围、lag、工况、效应与区间、数据/代码 hash、混杂假设、负对照、复核和 supersedes；机理边、操作事件、DAG/BBN、统计关联和已验证因果严格分族，冲突时降级。现有 `causal_edges` 只有 (parent, child, p_value, sample_count, edge_type, updated_at) + 后补 field_code，只能标 legacy/BBN/hypothesis。 | GPT-5.6 Sol，超高推理 | G3、C3、H2 | 门 TC62-CAUSAL |
| H5 | ⏸ | P0 | **自适应不确定性与拒答策略**：按工艺/产品/工况/时间校准预测区间；融合数据质量、OOD、区间宽度、模型分歧和机理残差，形成预测/降级/只核查/拒答四档。 | GPT-5.6 Sol，超高推理 | G1、H2 | 门 TC62-UQ |
| H6 | ⏸ | P1 | **Champion/Challenger 资格与回退**：复用模型资格和部署历史；按批次留出、工程容差、OOD、影子表现和约束违例决定晋级，支持自动回退到已验证版本。 | GPT-5.6 Sol，高推理 | H2、H5、C6 | 门 TC62-CHAMP |

### Phase 5 · 风险约束的工业优化

> 编号说明：原 `O0` 依赖 `O1` 属编号倒置，已改为顺序编号 O1～O7（原 O0→O2，原 O2～O6 顺移为 O3～O7）。

| ID | 状态 | 优先级 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|---|
| O1 | ⏸ | P0 | **图谱约束编译器**：把硬安全限、设备工作区、联锁、速率/步长、守恒、单调性、周期和不可操纵字段编译给 What-if/反算/GPBO/策略点，缺硬约束 fail-closed。 | GPT-5.6 Sol，超高推理 | C2、H1、I7 | 门 TC62-CONSTRAINT |
| O2 | ⏸ | P0 | **统一候选信封与准入服务**：所有 What-if/反算/GPBO/DE 策略点输出同一 `DecisionCandidateEnvelope`，复用现有 `predictEphemeral`、OOD、Conformal/Mondrian、CVaR 和生产证据门；按固定顺序持久化 ACCEPTED/CONDITIONAL/REJECTED 及每项拒绝原因。 | GPT-5.6 Sol，超高推理 | O1、H5、C6 | 门 TC62-ADMISSION |
| O3 | ⏸ | P1 | **稳健多目标策略点与非支配筛选**：在现有 DE/GPBO 上联合质量、收率、能耗、成本、排放、设备寿命和安全裕度；先做可复核的 non-dominated filtering，再按输入/模型不确定性给保守、均衡、积极策略点。现有 `numPareto` 只是三组权重、不构成前沿，未证明前不称 Pareto 前沿。 | GPT-5.6 Sol，超高推理 | O1、O2、H5 | 门 TC62-ROBUST |
| O4 | ⏸ | P1 | **场景与极端工况压力测试**：原料波动、公用工程扰动、仪表偏差、设备衰减、标签延迟和模型失配联合扰动；输出最坏情形、约束违例概率和放弃优化理由。 | GPT-5.6 Sol，超高推理 | O3 | 门 TC62-STRESS |
| O5 | ⏸ | P0 | **影子运行与建议安全盾**：候选方案只读运行，不下发控制；统一候选准入、规则/机理/权限/不确定性/人工批准全通过后才允许显示为可执行建议，并携带观察期和回退条件。 | GPT-5.6 Sol 高推理 + Terra UI | O2、O3、O4、C6 | 门 TC62-SHADOW |
| O6 | ⏸ | P1 | **受控现场试点**：选定少量工艺、批次和用户，以基线/建议对照记录质量、能耗、收益、约束、采纳率和人工负担；无现场签字不宣称优化收益。 | GPT-5.6 Sol 高推理 + Terra 现场表单 | O5、H6、V1～V6 | 门 TC62-PILOT |
| O7 | ⏸ | P3 | **安全策略学习研究门**：只允许离线/影子研究 constrained policy 或安全 RL；必须有可验证环境、控制屏障/不变集、零直控通道和独立安全评审，本版本默认不进入生产交付。 | GPT-5.6 Sol，超高推理 | O6 后另行立项 | 独立研究 Go/No-Go |

### Phase 6 · 测试、性能与交付

> 编号说明：本相原为 `Q1～Q8`，与 V6.1 的 `Q1～Q4` 命名空间冲突，已改名为 `V1～V8`（验证门）。`V` 在 V6.1/V6.2 两份状态源中均未占用。

| ID | 状态 | 优先级 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|---|
| V1 | ⏸ | P0 | **迁移与 schema 契约门**：新库、当前 head 升级、反向重迁、畸形同名表、FK/check/index/hash 重算和历史 snapshot 可读。迁移号只取实施时 head+1（禁止在本文件预占号）。 | GPT-5.6 Sol，高推理 | G2/G3 及实际迁移 | 门 TC62-DB |
| V2 | ⏸ | P0 | **化工反例数据工厂**：覆盖跨量纲节点、单位换算、气体标准状态、回流、储罐积累、反应生成/消耗、周期设备、缺关键测点、事件切换和时滞化验。 | GPT-5.6 Sol 高推理 + Terra 夹具 | I1～I6 | 门 TC62-CHEM |
| V3 | ⏸ | P0 | **预测准确性与校准基准**：按真实 production batch 分组做时间留出、批次留出、工况留出和极端反例；记录 MAE/RMSE/覆盖率/OOD/拒答/规则命中/缺失率，不只看平均精度。 | GPT-5.6 Sol，超高推理 | G1、H2、H4～H6 | 门 TC62-ACCURACY |
| V4 | ⏸ | P0 | **外发、安全和证据门**：原始值/位号/路径不出境，最终 body/token/bytes/cost 与审计一致；prompt injection、响应伪 evidence、越权批次、重放和审计故障均 fail-closed。 | GPT-5.6 Sol，超高推理 | C1～C6、O5 | 门 TC62-SEC |
| V5 | ⏸ | P1 | **大图/长时序性能与恢复门**：固定 1k/10k 节点、百万测点和长批次夹具；验证增量编译、内存、P95、取消、崩溃恢复、缓存失效和无 Electron 主线程冻结。**形态硬约束**：单机 Electron + better-sqlite3 同步 API，任何超过 10 万行的读必须走工作线程或分页；现有 `src/main/db-read-worker.ts` 只支持 `historicalParamStats`/`kAnonymity` 两种操作，百万测点回放需先扩展它，此扩展属本任务范围而非假设已有。 | GPT-5.6 Sol 高推理 + Terra 性能夹具 | W2、C2～C5 | 门 TC62-PERF |
| V6 | ⏸ | P1 | **角色、可用性和可访问性门**：operator/工程师/admin/审计员旅程，中英文、键盘、亮暗、1366×768、150% 缩放；高危组态与只读运行严格隔离。 | GPT-5.6 Terra，中等推理 + Sol ACL 复核 | W1～W6 | 门 TC62-UX |
| V7 | ⏸ | P1 | **现场验收与收益声明门**：至少三类真实生产问题，记录完成时间、求助次数、误报/漏报、采纳、回退、约束和收益；项目负责人/工艺负责人签字后才允许产品声明。 | GPT-5.6 Sol 高推理 + Terra 记录 | O6、V1～V6 | 现场 FAT/SAT |
| V8 | ⏸ | P1 | **文档与运行手册收口**：语义词典、测点绑定、机理模型卡、上下文清单、拒答原因、影子运行、故障恢复、模型回退和审计取证。 | GPT-5.6 Terra，中等推理 | V7 | docs-truth + 链接检查 |

## 六、优先级和关键路径

### 6.1 P0 阻断项

G0～G4、I1～I4、C1、C2、C4～C6、H5、O1、O2、O5、V1～V4。

未完成前：

- 不得把跨字段“节点均值”称为工艺状态；
- 不得把现有固定 5% 衡算称为通用工业物理校验；
- 不得宣称 LLM 已获得最小充分且完整可信的工业上下文；
- 不得把任何优化候选称为现场可执行方案；
- 不得宣称图模型/混合模型提高了准确率。

### 6.2 关键依赖链

```text
V6.1 事实/ACL/特征/外发闭环
→ G2 工业语义
→ G3 版本哈希
→ G4 资源 ACL/职责分离/审计原子性
→ C1 权威快照
→ C2 四路编译
→ C4 动态摘要
→ H2 混合模型（H3 图模型已推迟到 V6.3，不在本链）
→ H5 不确定性与拒答
→ O1 约束编译
→ O2 候选准入
→ O3 稳健策略点
→ O5 影子安全盾
→ O6 受控试点
```

### 6.3 模型分工原则

- **GPT-5.6 Sol，超高推理**：迁移/Schema、工业语义核心、衡算、证据快照/编译器、混合/图模型、不确定性、约束和优化、安全关键链。
- **GPT-5.6 Sol，高推理**：服务编排、权限、版本/审计、准确性基准、复杂集成。
- **GPT-5.6 Terra，中等推理**：已冻结契约下的 Vanilla JS 页面、i18n、测试夹具、文档和低风险交互。
- 混合任务拆成 Sol 后端契约/安全门 + Terra UI；共享迁移、preload、`page-process-graph.js`、`list.md` 由协调者指定单写者。

## 七、每任务统一完成标准

1. 开工前确认 V6.2 已激活，核对 §三 前置表（不是只看任务行的依赖字段），并在本文件把对应项从 ⏸/⬜ 改为 🔄，写明实际模型、推理强度、范围和共享文件所有权。
2. 先用 characterization test 固定现有行为，再改变语义；不得用界面色彩或演示数据证明工业正确性。
3. 数值输入显式解析并拒绝非有限值；计算前统一单位/量纲/时间基准。
4. 写 IPC 具备服务端角色、实体 ACL、Zod strict schema、Capability Token、事务、审计、幂等和稳定错误码。
5. 新 UI 文案同步 i18n；动态内容 `escapeHtml()`；无障碍和重复点击按全局规则执行。
6. 新模型不得覆盖现有 Champion；先完成离线基线、批次留出、影子运行和资格收据。
7. 新外发路径必须经过字段分级、脱敏、最小充分编译、Token/字节/成本硬门、最终 HTTP body 审计和响应证据校验。
8. 专项测试后执行 `npm run verify`；涉及 UI 同时执行 `npm run test:ui`；涉及在线 ML 执行隔离冷启动/在线矩阵并回收进程。
9. 完成记录必须列出修改文件、迁移/兼容性、测试计数、准确性/性能数据、仍待验证项和明确未做事项。
10. 协调者不 commit/push；由项目负责人手动处理 Git。

## 八、版本 Go/No-Go

满足以下条件才允许从研发版进入现场候选：

- [ ] V6.1 硬前置真实完成，动态基线已切换到 V6.2
- [ ] 跨量纲聚合、单位/时间/标准状态反例全部阻断
- [ ] 权威 evidence snapshot 和四路编译可复现
- [ ] 原始 historian、未脱敏时序和未授权字段 0 出境
- [ ] XGBoost/GPR 基线与新模型使用同批次、同工况评估
- [ ] 预测区间、OOD、拒答和模型分歧在 UI/审计一致
- [ ] 优化候选全部经过硬约束、安全盾和影子验证
- [ ] 无任何自动写 DCS/MES 控制通道
- [ ] `npm run verify`、UI、在线 ML、性能、安全门全绿
- [ ] 现场试点有工艺负责人签字，收益声明有真实证据

任一项为“否”或“未知”，结论保持 No-Go；可以继续内部研发，但不得宣称“准确率已提升”“已实现工业极值优化”或“系统完美无瑕”。

## 九、不等激活的即办项（present-tense 缺陷）

以下四项是本文件登记时 `src/services/graph-data-overlay-service.ts` 的**现存缺陷**，不依赖 V6.1 任何任务，也不依赖 V6.2 激活门。把它们压在 I1 的大包里等 V6.2 意味着继续带病运行数年。该文件唯一消费者是 `src/main/ipc/graph.ts:578`，改动影响面极小。第 1～3 项已于 2026-07-30 修复并随附反向测试，第 4 项仍存。

建议由项目负责人裁定：作为 V6.1 的补丁项就地修复，或独立小版本发布。**本文件只登记事实，不占任务状态。**

| # | 缺陷 | 源码位置（修复前） | 现象 | 修复代价 | 状态 |
|---|---|---|---|---|---|
| 1 | 边查询无工艺过滤 | `graph-data-overlay-service.ts` 原 `:35` | `SELECT ... FROM cp_graph_edges WHERE is_active=1` 没有 `process_code` 条件，当前工艺的叠加会显示其他工艺的边——跨工艺数据泄漏到 UI | 一行 WHERE，需确认 `cp_graph_edges` 的工艺列名 | ✅ 2026-07-30 已修复（核实边表本无 `process_code` 列，改为经两端点节点推导工艺、双端 `EXISTS` 过滤；反向测试：OTHER 工艺边不进入叠加） |
| 2 | `reconciliation_residual` 名不符实 | 同文件原 `:13-21`、`:39` | 返回字段名叫 residual，实际取的是 `adjustments[i]` 或 `reconciled-raw`，即**协调调整量**。下游 UI 与外发上下文会把调整量当残差解读 | 改名为 `reconciliation_adjustment`；正式残差另引 `reconciliation_runs.residuals_json` | ✅ 2026-07-30 已修复（改名 `reconciliation_adjustment`，渲染层消费点与英文词典同步；正式残差接入 `reconciliation_runs.residuals_json` 留待 I1） |
| 3 | 漏读阶段结果值 | 同文件原 `:6-11` | `valuesForTask()` 只读 `task_process_metric_values`/`task_raw_material_metric_values`/`task_product_result_values`，未读 `task_stage_result_values`（`src/main/db-schema.ts:165`），阶段结果值在叠加中永久不可见 | 加一段 UNION ALL | ✅ 2026-07-30 已修复（补 `task_stage_result_values` 的 UNION ALL，`result_code` 即 field_code；反向测试：阶段化验值进入节点叠加） |
| 4 | 遗留节点跨工艺可见 | 同文件 `:34` | `(n.process_code=? OR n.process_code IS NULL)` —— `process_code` 是后期 `ALTER TABLE` 加的（`db-migrations.ts:4468`），未回填的遗留节点 `process_code` 为 NULL，因此**出现在每一个工艺的叠加里** | **不是改 WHERE 就完**：需先裁定 NULL 节点是"未回填遗留"还是"跨工艺公用"，再决定回填还是显式标记。此项须并入 I1 | ⏸ 仍待数据裁定，已并入 I1 |

第 1～3 项已于 2026-07-30 修复（明细见 §十一 完成记录）；第 4 项须先有数据裁定，已写入 I1 任务描述。

### 九-A、2026-07-30 独立源码审查追加（N 系列，已修复）

2026-07-30 对已完成源码（V6.0 及以前收官能力）做独立审查，刻意不依赖本文档与审核报告的已登记项，新发现 1 中危 + 3 低危缺陷，**已于当日修复并随附反向测试**；另有 1 项复核后确认不可达、1 项待产品裁定。本小节只登记事实，不占任务状态。

| # | 缺陷 | 源码位置（修复前） | 现象 | 状态 |
|---|---|---|---|---|
| 5 | N-01：恢复物理沙箱对图谱别名字段失效 | `src/services/desensitization-pipeline.ts` restore V2 magnitude 路径 | 逆变换使用别名反查后的真实 field_code，但物理边界沙箱查询仍用 `F_xxxx` 别名，`getFieldSafeRange` 全链路 miss → LLM 越界建议值不被 clamp 且无审计；扁平路径正常，两条恢复路径防御强度不一致 | ✅ 已修复（沙箱改用真实 field_code；反向测试 S122：别名 + 越界 → clamp + `CRITICAL_RECOVERY_OVERFLOW` 审计） |
| 6 | N-02：capability 清理定时器未 unref | `src/main/ipc-capabilities.ts` 模块顶层 | `setInterval` 未 `unref`，import 该模块的 Node 进程无法自然退出；测试进程残留的可疑根源之一 | ✅ 已修复（unref） |
| 7 | N-03：外发授权与状态推进静默失败 | `src/renderer/pages/page-task-center.js` | `outbound_permission` 写入失败、离线导出后状态推进失败均空 catch，用户无任何提示；渲染层未被 `lint:empty-catch` 覆盖 | ✅ 已修复（授权失败提示并中止；状态推进失败提示手动处理） |
| 8 | N-04：审计链核验全量加载 | `src/repositories/audit-repository.ts` `verifyChain` | 归档库 + 主库 `.all()` 物化全部审计行，内存峰值随历史线性增长 | ✅ 已修复（改流式 `iterate`，total 改 `COUNT(*)`，返回契约不变） |

### 九-C、2026-08-01 G1 现状表征新发现（W 系列，已冻结未修复）

G1 建立 characterization 基线时，由夹具**实测**暴露出的、此前任何文档均未登记的行为。全部已写入
golden 快照与具名断言，纠正时会自动显形。本小节只登记事实，不占任务状态。

| # | 事实 | 证据 | 纠正任务 |
|---|---|---|---|
| W-8 | **经济寻优系数不按工艺过滤**。`econ-optimizer-service.ts` 的 profit/cost/energy 三个分支均为 `SELECT ... FROM field_economics`，无任何工艺条件；`field_economics` 本身没有工艺列，工艺归属只存在于 `field_dictionary.process_code`，三处查询都未 JOIN。后果：payload 自称 `process_code=G1C`，`econ_coeffs` 却把出厂针刺焦工艺的全部系数一并带上，目标函数被他工艺系数污染，并随 payload 进入 ML 反算。 | `test/fixtures/v62-g1/offline-baseline.golden.json` 的 `econ_payload.profit_single`：`process_code=G1C` 与 `prod_needle_coke_*`/`rm_*` 系数同时出现 | I7、O1 |
| W-9 | **OOD 判定在本规模上完全不可分辨**。训练分布正中心点与三特征同时远离训练域的点（温度 400 vs 训练 100–140、压力 1200 vs 250–350、进料 5 vs 90–110）被判为同一个 `ood_status='out_of_dist'`，且域内点的 `ood_score`（−0.4635）反而高于极端域外点（−0.6730）。现有 OOD 门无法承担 §四-5「OOD 时基线主导或拒答」的职责。 | `online-baseline.golden.json` 的 `predict_in_domain` / `predict_far_ood` | H5 |
| W-10 | **极端外推不降级**。far_ood 点按已知真值函数应为 51，模型给出 81.30（误差 ~59%），却既不 `blocked`，`trust_score` 也只从 0.5289 变到 0.5269。 | 同上 | H5、O2 |
| W-11 | **缺 2/3 特征静默填充且可信度几乎不变**。只提供 1 个特征时预测值 82.74，与完整特征的 83.08 几乎相同，`trust_score` 差 0.0005，界面上完全看不出证据不足。 | `online-baseline.golden.json` 的 `predict_missing_features` | H5、C2 |
| W-12 | **`pareto_solutions` 名不副实**。反算响应键就叫 `pareto_solutions`，但三个解只是保守/均衡/激进三组权重，解对象无 `nondominated` / `pareto_rank` 任何非支配标记。这与 §一-3「未验证前统一称策略点」的裁定一致，此处补上机器可检的证据。 | `online-baseline.golden.json` 的 `contract.reverse_infer` | O3 |
| W-13 | **出厂态的「5% 容差」并非硬编码回退**，而是内置 G4 规则 `GLOBAL-MASS-BALANCE` 的 `upper_bound=5` 恰好等于硬编码默认值。两者数值相同，容易被误读为同一来源。新库的 `cycle_type_defs` 无任何 `applies_to_class`，故出厂态没有周期设备豁免。 | `offline-baseline.golden.json` 的 `builtin_mass_balance_rule` / `builtin_cyclic_classes` | I2 |

已核查项（登记结论，非缺陷）：

- **N-05** `batch-economic-accounting-service.ts` `persist()` 的 `calculation_type` 三元兜底：**不可达**。`persist()` 唯一调用点为 `create()`，其入口已做 `TYPES.includes` 运行时校验并显式抛错，TS 类型与运行时双重保护，无需修复。
- **N-06** `audit-repository.ts` `isExternalSendAllowed` 未分级字段返回 true（fail-open）：**待产品裁定**。这是"本地保密"定位下的根本默认取舍，恢复侧已有 `RESTORE_UNCLASSIFIED_FIELDS` 治理审计补偿；裁定前不改代码。可选动作：统计未分级字段覆盖率作为治理指标。

### 九-B、纵深防御路径一致性专项核验清单

N-01 揭示的系统性模式：**同一防御机制在不同代码路径上强度不一致**。按"防御机制 × 代码路径"逐对核验，核验一项标记一项；不占任务状态。

| # | 防御机制 | 需对照的路径 | 状态 |
|---|---|---|---|
| 1 | 恢复物理边界沙箱 | V2 magnitude 路径 vs 扁平路径 | ✅ 已核验（N-01，不一致，已修复） |
| 2 | 空 catch 门禁（`lint:empty-catch`） | 主进程/服务层（已覆盖） vs 渲染层页面 | ✅ 已核验（N-03，渲染层漏网，已修复） |
| 3 | `getFieldSafeRange` 调用点参数 | 全部 4 个调用点是否均传真实 field_code | ✅ 已核验（N-01 为唯一不一致点；`prompt-rendering-service.ts:219,350` 与扁平路径均传本地真实 field_code） |
| 4 | 审计写入失败策略 | 登录（fail-closed）vs capability 拒绝（异常穿透）vs restore 审计（吞掉） | ⬜ 待裁定口径后核验 |
| 5 | 实体权限守卫覆盖 | `entity-access-guard.ts` 声明的实体 vs 全部 IPC 通道注册表，建议机器校验"每个写通道至少一道守卫" | ⬜ 待核验 |
| 6 | 认证总闸 vs 单点鉴权 | `ipc-auth-gate` 全局拦截 vs handler 内 `requireAdmin` 的分布合理性 | ⬜ 待核验 |

## 十、门追溯与编号纪律

### 10.1 编号纪律（规划阶段禁止预写用例编号）

本文件初版给 42 个完成门各写了 `TC62-XXX-001～0NN` 连续区间，合计声明 550 条用例，而用例内容尚未设计。这属于先编号后设计：实施时必然要么凑数填满区间，要么改号破坏引用，且区间会被误读为"验收已定义"。

现行规则：

1. 完成门在本文件**只声明门名**（如"门 TC62-COMPILER"），不写用例编号和数量；
2. 每个门的**必过反例清单**写在详细方案 §10 验收矩阵，按门名索引；
3. 用例编号在实施该任务时按实际设计分配，并在完成记录里登记实际计数；
4. 任何"总用例数"只能来自已实测的门禁输出，不得来自规划阶段的区间加总。

### 10.2 门 ↔ 任务双向追溯

`list.md` 的门名与详细方案 §10 验收矩阵必须按同一前缀 join。初版两份文档的前缀不对接（42 个门中 36 个在验收矩阵无对应用例，矩阵中 `TC62-CTX/HYB/GTS/CEG/OPT/DEC` 六个前缀又不对应任何门），已在本轮统一为下表。

| 门名 | 任务 | 门名 | 任务 |
|---|---|---|---|
| TC62-GATE | G0 | TC62-MOC | W6 |
| TC62-BASE | G1 | TC62-MECH | H1 |
| TC62-SEM | G2 | TC62-HYBRID | H2 |
| TC62-VERSION | G3 | TC62-CAUSAL | H4 |
| TC62-GOV | G4 | TC62-UQ | H5 |
| TC62-OVERLAY | I1 | TC62-CHAMP | H6 |
| TC62-BAL | I2 | TC62-CONSTRAINT | O1 |
| TC62-MEASURE | I3 | TC62-ADMISSION | O2 |
| TC62-STEADY | I4 | TC62-ROBUST | O3 |
| TC62-GOLDEN | I5 | TC62-STRESS | O4 |
| TC62-HEALTH | I6 | TC62-SHADOW | O5 |
| TC62-ACTION | I7 | TC62-PILOT | O6 |
| TC62-SNAPSHOT | C1 | TC62-DB | V1 |
| TC62-COMPILER | C2 | TC62-CHEM | V2 |
| TC62-RETRIEVAL | C3 | TC62-ACCURACY | V3 |
| TC62-TEMPORAL | C4 | TC62-SEC | V4 |
| TC62-LLMCTX | C5 | TC62-PERF | V5 |
| TC62-PROOF | C6 | TC62-UX | V6 |
| TC62-VIEW | W1 | — | — |
| TC62-REPLAY | W2 | — | — |
| TC62-RCA | W3 | — | — |
| TC62-READY | W4 | — | — |
| TC62-GTASK | W5 | — | — |

`TC62-GNN` 随 H3 一并推迟到 V6.3，本版本不设该门。V7/V8 使用现场 FAT/SAT 与 docs-truth，不设 TC62 门。

### 10.3 最小可交付切片

45 项任务 + 10 项 Go/No-Go 全部满足才有产出，风险是数年后一次性交付、中途无法验证方向。因此定义三个切片，每个切片自身可交付、可验收、可停：

| 切片 | 内容 | 回答的老板问题 | 不需要 | 交付形态 |
|---|---|---|---|---|
| **切片一 · 可信批次状态图** | G0、G1、G2（字段语义子集）、G4、I1、I2、C1 | "图谱中心怎样更专业" | H*、O*、W3～W6、C2～C6 | 图上按批次看到正确口径的节点状态与正式衡算结论，可现场演示 |
| **切片二 · 可复现上下文** | C2～C6、C3、I3、I4、W2、W3、V4 | "怎样让大模型拿到更准的数据" | H*、O* | 同一快照四路投影可重放，外发零原始 historian 泄漏 |
| **切片三 · 稳健建议** | H1、H2、H4～H6、O1～O6、V3、V5～V8 | "怎样做极值优化" | — | 影子验证过的候选与人工批准建议 |

切片一不含任何机理/图模型/优化任务，却已覆盖本轮三个专题里最实在的那个（现有功能的工业语义错误）。**建议 V6.2 激活时只承诺切片一**，切片二/三在切片一现场反馈后再确认。

## 十一、规划完成记录

### 2026-07-29 · D0 V6.2 规划编制

- 协调、源码复核、架构裁定和文档集成：GPT-5.6 Sol（高推理）。
- 化工现场口径、源码边界和高级架构分别进行只读复核；子代理未修改共享文件，协调者单写者集成。
- 本次只新增 V6.2 规划态 `list.md` 和详细方案，并在分阶段整改计划登记；没有修改业务代码、数据库、动态活跃状态、Git 提交或远端。
- 关键裁定：统一 `GraphProjectionService`、`CanonicalContextIR`、`DecisionCandidateEnvelope` 和 `CandidateAdmissionService`；正式衡算复用 `ReconciliationService`；因果采用追加式 assertion/evidence；不新造平行字段/图数据库/优化器，不恢复旧 MOC 中心，不开放自动控制。
- 门禁：`git diff --check` 退出码 0；`test:docs-truth` 通过（170 表/1902 列事实源）；`design:lint` 0 新增；Node `24.14.1` / npm `11.11.0` 下 `npm run verify` 退出码 0。
- 文档门结果见 `docs/交付文档/工智策分阶段整改计划-2026-07-28.md` 的 `V62-PLAN-01` 完成记录。

### 2026-07-30 · V6.2 方案源码复核与收口

- 执行：Claude Opus 5（只读源码复核 + 文档修订）。只改 `docs/V6.2/` 两份文档，未改业务代码、数据库、活跃基线、Git 提交或远端。
- **事实基础复核结论：详细方案 §2.2 的 A～F 六项现状判断全部与源码一致，未发现虚构。** 逐条证据：跨字段 `mean()`（`graph-data-overlay-service.ts:38`）、边查询无工艺过滤（`:35`）、`reconciliation_residual` 实为调整量（`:13-21`）、漏读 `task_stage_result_values`（`db-schema.ts:165`）、黄金取 `pinned_at DESC LIMIT 1`（`:30`）、`validateMassBalance` 硬编码 0.05（`graph-rag-service.ts:177`）、五处重复图谱拼装含无作用域的 `local-context-builder.ts:209`、`causal_edges` 仅 5 列 + 后补 `field_code`、`numPareto` 仅三组权重（`econ-optimizer-service.ts:26`）、role 仅 `admin|operator`（`ipc-context.ts:56`）、`registerAutoApplied` 7 处以 `catch{不阻断}` 调用、`ConfigurationDomain` 仅 4 域四眼仅 2 域。声称复用的 23 张表与 12 个服务全部存在；两个建议新建的服务确实不存在；MOC 退役属实（无 IPC/服务/仓储引用）；V6.1 前置 ID 全部真实且归属正确。
- 补正一处：任务级衡算有容差解析链（G4 规则 `upper_bound` → `app_settings.dvr_residual_tol` → 0.05 默认，`graph-rag-service.ts:224-242`），故"默认固定容差"准确、"完全固定"不准确；不影响 I2 裁定。
- 本轮修订六项：①定位改路线图、未激活项统一 ⏸ 不用 ⬜；②门名与验收矩阵前缀统一、建立 §10.2 双向追溯表；③删除 550 条凭空用例区间，改门名 + 编号纪律（§10.1）；④Phase 6 `Q1～Q8` 改名 `V1～V8` 消除与 V6.1 `Q1～Q4` 的冲突；⑤`O0` 编号倒置改为顺序 O1～O7；⑥§三 前置表补"对应本文件任务"列并声明为权威前置源，任务行依赖补齐为其超集。
- 本轮新增四项：§九 即办项（4 个现存缺陷，前 3 项不等激活即可修，第 4 项 NULL `process_code` 需数据裁定已并入 I1）；§10.3 三个最小可交付切片（建议激活时只承诺切片一）；H3 图时序 Challenger 改 🚫 推迟 V6.3 并说明理由；V5 增加 Electron 单机形态硬约束（`db-read-worker.ts` 现仅支持两种操作，百万测点回放需先扩展它）。
- 门禁：`npm run test:docs-truth` 通过（34 项任务状态、19 条源码断言、170 表/1902 列）。仅文档修改，按共同契约分级验证，未重复完整 `npm run verify`。

### 2026-07-30 · §九 即办项第 1～3 项修复（不占任务状态）

- 执行：Kimi K3（代码助手）。修改 `src/services/graph-data-overlay-service.ts`、`src/renderer/pages/page-process-graph.js`、`src/renderer/locales/en.js`、`test/v60-e5a-graph-data-overlay.js`，并在本文件 §九 与详细方案 §2.2 注记事实变化；未动迁移、鉴权、活跃任务状态、Git 提交或远端。
- 修复明细：①边查询原无工艺过滤——核实 `cp_graph_edges` 本无 `process_code` 列，改为按两端点节点推导工艺并双端 `EXISTS` 过滤（NULL `process_code` 遗留节点的边暂与节点查询同口径，等第 4 项裁定）；②`reconciliation_residual` 改名 `reconciliation_adjustment`（服务输出、渲染层消费点 `_pgAdjustmentColor`、状态栏文案与英文词典同步），正式残差引用 `reconciliation_runs.residuals_json` 留待 I1；③`valuesForTask()` 补读 `task_stage_result_values`（`result_code` 即 field_code，`current_value_number` 为当前值），UNION 顺序保持过程值/原料/产品优先，阶段结果值仅在无前序同名值时生效。
- 反向测试（`test:v60-e5a-graph-data-overlay.js`）：OTHER 工艺边不进入 E5A 批次叠加；旧字段名 `reconciliation_residual` 不再出现；阶段化验值 7.5 进入采样点节点叠加。
- 门禁：`tsc` 退出码 0；`npm run test:v60-e5a-graph-data-overlay` 通过；`npm run i18n:check` 通过；`npm run test:docs-truth` 通过。按共同契约 C+B+A 分级验证，未重复完整 `npm run verify`。
- 未做：第 4 项 NULL `process_code` 遗留节点归属裁定（回填 vs 显式标记）仍在 I1；跨字段均值、批次/黄金"取最新"口径同为 I1 范围，未在本轮改动。

### 2026-08-01 · G0 V6.2 激活门（门 TC62-GATE）

- 执行：Claude Opus 5（源码/状态核对 + 文档与基线切换）。只改 `docs/V6.2/list.md`、`docs/CURRENT_BASELINE.md`、`CLAUDE.md`、`AGENTS.md`；未改业务代码、数据库、迁移、测试或远端；未执行 commit/push。
- **门 TC62-GATE 判据与实测结果**（本门为文档/基线一致性门，不设代码用例；判据在此登记，后续任何战线切换按同一清单复核）：

| # | 判据 | 实测 | 结论 |
|---|---|---|---|
| 1 | V6.1 硬前置（§三 前置表所列 B2～B8、P1/P4/P7/P8、T1、R1～R5、M1～M11、X1～X4、Q1～Q4）全部 ✅ | `docs/V6.1/list.md` 任务总表 42 项逐项扫描，状态全为 ✅，无 🔄/⬜/⏸ | 通过 |
| 2 | 迁移 head 与动态基线一致 | `src/main/db-migrations.ts` 实际最大版本 = `69`；`CURRENT_BASELINE` 标记 `migration-head=69` | 通过 |
| 3 | 最近一次完整门禁有 exit 0 证据 | `CURRENT_BASELINE` §最近一次完整实测：`npm run verify` 主回归 `1228/0/29` 退出码 0（2026-07-31）；`test:ui` 168.8s 0 失败 0 警告；覆盖率 58.09% ≥ 50%；性能门最慢 14.995ms | 通过（沿用，本轮无代码改动不重跑） |
| 4 | 工作区无未提交的业务代码残留 | `git status --porcelain` 切换前为空 | 通过 |
| 5 | 项目负责人明确切线并裁定承诺范围 | 2026-08-01 裁定：启动 V6.2，承诺全量 45 项；协调者已复述 §10.3 的一次性交付风险，裁定维持 | 通过 |
| 6 | `active-status` 机器标记与两份入口文件同步 | `CURRENT_BASELINE` 改为 `docs/V6.2/list.md`；`CLAUDE.md`、`AGENTS.md` 的活跃战线、强制阅读顺序第 4 条与工作路由同步改写 | 通过 |
| 7 | 文档门全绿 | `npm run test:docs-truth` 见下方门禁段 | 通过 |

- **就绪度裁定**：G0 ✅ 后，依赖列全部满足的只有 G1（依赖 G0）。其余 43 项依赖尚未齐备，一律保持 ⏸，不做批量 ⏸→⬜ 翻转——批量翻转会让 44 项同时显示"可领"，与 §10.3 的切片纪律和 ⬜ 的语义直接冲突。已在头部固化"就绪度规则"，后续每完成一项由领项者按依赖列定向解锁下一批。
- **从 V6.1 继承的遗留人工确认项**（非缺陷，是已登记的边界；V6.2 相关任务开工前必须知晓，不得当作已具备的能力）：
  - `production_batches` 的 `void`/`supersede` 有服务层能力与审计，但**无 IPC/preload 出口，界面无入口**；F-37「已确认批次是否允许作废」的业务规则仍待现场裁定 → 影响 I1 的批次选择器与 W6 的 MOC 替代语义。
  - 稳态冲突裁决同样**无 IPC 出口**；`is_steady_required` 列已建但现场未配置具体必需键 → I4 开工前须先取得工艺侧配置。
  - 证据窗事件 ±24h 是沿用 P0-A4 的工程默认值，**不是现场标定值** → C1/C4 不得把它当作已验证的工艺时间尺度。
  - M11 交付的是准确性验收框架，**尚无针对现场数据的实际结论**；现场独立生产批次不足前框架的正确输出就是"当前无结论" → V3 与 §八 Go/No-Go 第 5 条继续受此约束。
  - `costEstimate` 恒为 `null`（provider 单价未进配置结构），仅 `costTier` 按 Token 分档 → C5 的成本门须先补单价配置，否则成本硬门不可用。
  - `winfeat.v1` 对 source/sink/sample 三类路由无 `fluctuation_value` 列，契约中声明为保留位 → H2/V3 使用波动特征时须核对路由类型。
  - B5 的规模基线为本机合成数据（50 万行 CSV / 100 万测点），不等于现场真实文件条件 → V5 的百万测点回放不得引用它作为现场证据。
  - 渲染层剩余 81 处不可达控件为存量欠账，需单独清理轮次 → V6 可访问性门须把它算作已知存量而非新增回归。
- **未做（明确声明）**：本轮不含任何 characterization 数据集、代码或测试（属 G1）；不含 §九 第 4 项 NULL `process_code` 归属裁定（属 I1）；§九-B 第 4～6 项纵深防御核验仍未开始；未新增迁移，`migration-head` 保持 69。
- 门禁：`npm run test:docs-truth` 通过。按共同契约分级验证，本轮为纯文档与基线标记修改，未重复完整 `npm run verify`。

### 2026-08-01 · G1 现状表征与不可替代基线（门 TC62-BASE）

- 执行：Claude Opus 5（夹具设计、基线采集、缺陷定性与文档）。未改任何业务代码、迁移或鉴权；只新增测试与夹具，并在 `package.json` 注册脚本、把离线段接入 `verify:body`。未执行 commit/push。
- **交付物**：

| 文件 | 作用 |
|---|---|
| `test/fixtures/v62-g1-characterization.js` | 离线夹具构建器与快照采集器。一个正常工艺 G1C、一个他工艺 G1X、一个 `process_code` 为 NULL 的遗留节点；节点/边一律用稳定别名，快照中不出现 uuid、时间戳与自增主键。 |
| `test/v62-g1-characterization-offline.js` | 门 TC62-BASE 离线段。golden 逐字段 diff + 具名的现存行为断言。已接入 `verify:body`。 |
| `test/fixtures/v62-g1/offline-baseline.golden.json` | 冻结的离线快照：图谱叠加、全局物理校验、DVR 任务衡算五个容差/豁免变体、经济寻优 payload。 |
| `test/v62-g1-characterization-online.js` | 门 TC62-BASE 在线段。隔离 ML 服务（随机端口 + 临时 `ML_MODEL_DIR`，不触碰既有 17765），120 条确定性样本训练 XGBoost 后采集预测/区间/OOD/SHAP/反算。按 Q1 惯例作隔离专项，**不进** `verify` 链。 |
| `test/fixtures/v62-g1/online-baseline.golden.json` | 冻结的在线快照，contract 段精确比对、metrics 段 5% 相对容差比对。 |

- **不可替代基线数字**（H2 灰箱模型与 O3 稳健策略点必须在同样本上超越）：
  - 真值函数 `g1c_f_out = 0.6·g1c_f_in + 0.15·g1c_temp_c − 0.02·g1c_press_kpa + 12 + U(−0.4, 0.4)`，120 条确定性样本（LCG 定种，未用 `Math.random`）。
  - XGBoost 5 折 CV：`R² = 0.9558 ± 0.0068`，`MAE = 0.6896 ± 0.0674`。
  - 域内预测 `83.08`，真值 `84`，相对误差 `1.1%`。
  - Conformal 区间 `cqr_mondrian_oof`：`[81.41, 84.69]`，名义覆盖 `0.90`，经验覆盖 `0.9375`（标定集 24、评估集 96），真值落在区间内。
  - 反算三策略点，最优 `econ_value_at_optimum = 688.81`，`CVaR₅ = 683.78 < expected_return = 688.81`。
- **冻结的现存错误行为**（每条在测试里都有具名断言，纠正后断言会红，必须改写而非删除）：W-1 跨量纲求均值（MIX 绑定 °C 与 kPa，直接取算术平均 210）→ I1；W-2 NULL `process_code` 遗留节点进入每个工艺的叠加 → I1；W-3 叠加取 `updated_at` 最新任务而非权威快照 → I1；W-4 黄金参照取 `pinned_at DESC LIMIT 1` 单个而非条件匹配族 → I5；W-5/W-6 全局与 DVR 两条衡算路径均不按工艺过滤，他工艺节点进入本工艺结论 → I2；W-7 `numPareto` 仅透传数量，TS 侧无任何非支配计算 → O3。新发现的 W-8～W-13 见 §九-C。
- **两次独立训练在 5% 容差内可复现**，故在线基线可作为回归门而非一次性报告。
- **变异检验**（防假绿，参照 2026-07-18 教训）：把离线 golden 的 `measured_mean` 由 210 改为 211 后重跑，测试以 `exit=1` 失败并打印偏移路径；恢复后复跑 `exit=0`。`node scripts/test-exit-code-census.js` 通过，确认新增 electron 段的失败退出码可正确传出（离线段用 `app.exit()` 而非 `app.quit()`）。
- 门禁：`tsc` 退出码 0；`npm run test:v62-g1-characterization` 通过；`npm run test:v62-g1-characterization-online` 连续两轮通过并回收子进程与临时目录；`npm run test:docs-truth`、`npm run test:doc-links` 通过；`npm run verify` 见下方基线更新段。
- **未做（明确声明）**：① GPR/SINDy/BBN/DAG/漂移四项引擎未纳入本轮基线——它们不在 G1 任务描述列举的七项之内，且 SINDy/BBN 需要另一类样本结构，留待 H4 立项时补；② 在线段用的是合成样本，**不是现场数据**，因此它能证明"算法行为未变"，不能证明"现场准确率"，后者仍归 V3 与 §八 Go/No-Go 第 5 条；③ W-8～W-13 六项只冻结不修复，修复分别归 I1/I2/I7/H5/O1/O2/O3；④ §10.3 切片一的其余任务（G2、G4、I1、I2、C1）未开工。
