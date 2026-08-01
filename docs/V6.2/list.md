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
> 已冻结契约：[SPEC-工业语义规范v1.md](SPEC-工业语义规范v1.md)（G2 交付，I1/I2/I3/I7/C2/G3 的共同词汇）；[SPEC-版本与哈希契约v1.md](SPEC-版本与哈希契约v1.md)（G3 交付，C1/C2/G4/O5/W6/V1 的版本身份与失效传播规则）。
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
| G2 | ✅ | P0 | **工业语义规范 v1**：定义资产层级、设备类、端口、测点角色、值语义、单位基准、介质/相态、控制关系、事件、周期、批次、状态和证据术语；对齐现有表并给兼容映射。 | GPT-5.6 Sol，超高推理 | G1 | 门 TC62-SEM |
| G3 | ✅ | P0 | **版本与哈希契约**：统一 graph version、feature schema、mechanism schema、constraint set、unit set、evidence snapshot、compiler manifest 和 decision receipt 的 ID/hash/失效传播规则。 | GPT-5.6 Sol，超高推理 | G2 | 门 TC62-VERSION |
| G4 | ✅ | P0 | **资源级 ACL、职责分离与审计原子性**：为批次、图谱 revision、语义、机理/因果断言、模型验证、候选、决策和导出建立 action+resource+site/plant/process scope；落实作者≠复核者、训练者≠验证/激活者、约束编辑者≠批准者，高风险写与审计同事务。 | GPT-5.6 Sol，超高推理 | G2、G3 | 门 TC62-GOV |

### Phase 1 · 现有功能的化工现场语义加深

| ID | 状态 | 优先级 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|---|
| I1 | ✅ | P0 | **图谱叠加语义纠偏**：删除跨字段原始均值；补阶段结果值并按工艺过滤边；按主显示指标、MV/CV/QV/状态槽和逐字段标准化偏差展示；批次选择器读取权威 evidence snapshot，不再手输 ID、取最新任务或混用协调调整量/残差。**另须裁定 `process_code IS NULL` 遗留节点的归属**（见 §九-4，需数据回填决策，不是改 WHERE 就完）。 | GPT-5.6 Sol 高推理 + Terra UI | G2、V6.1 B2～B5/P1/P4/T1/R3/M5/M7/M10 | 门 TC62-OVERLAY |
| I2 | ✅ | P0 | **物料/能量衡算引擎 v2**：以现有 `ReconciliationService` 为正式事实源，补单位和标准状态换算、仪表不确定性、库存积累、反应/相变、损失项、回流和周期设备语义；GraphRAG 简单求和只作组态提醒，结果区分数据问题、仪表问题、不可观测和真实工艺失衡。 | GPT-5.6 Sol，超高推理 | G2、I1 | 门 TC62-BAL |
| I3 | ⏸ | P0 | **测点语义与计量状态强化**：PV/SP/OP/MODE、安装位置、基准、量程、采样周期、质量码、标定有效期、权威来源和替代顺序纳入绑定与消费门。 | GPT-5.6 Sol 高推理 + Terra UI | G2、V6.1 B6～B8/P7/P8/M7 | 门 TC62-MEASURE |
| I4 | ⏸ | P0 | **稳态/批次/时滞口径强化**：复用 V6.1 特征 schema 和证据窗；按工艺/产品/工况定义必需稳态字段，缺失阻断；事件、停留时间和多速率对齐进入判稳/标签配对。 | GPT-5.6 Sol，超高推理 | I3、V6.1 M7/M9/M10 | 门 TC62-STEADY |
| I5 | ⏸ | P1 | **条件匹配黄金批次族**：黄金任务改为按产品、原料、负荷、季节、公用工程、催化剂/设备周期和运行模式匹配的可解释参照集合与包络。 | GPT-5.6 Sol，高推理 | I4、V6.1 M2/M3 | 门 TC62-GOLDEN |
| I6 | ⏸ | P1 | **事件—周期—设备健康证据闭环**：现有事件补来源/动作/恢复/确认原因/影响；周期健康从仅运行天数扩展到处理量、严重工况暴露、启停/切换和检修质量。 | GPT-5.6 Sol 高推理 + Terra UI | I3、I4 | 门 TC62-HEALTH |
| I7 | ⏸ | P1 | **经济与可执行建议口径**：区分预计机会损失/实际生产损失/财务确认收益；建议具备变量、方向、步长、速率、观察期、停止/回退条件、责任人和执行反馈。 | GPT-5.6 Sol 高推理 + Terra UI | I5、I6 | 门 TC62-ACTION |

### Phase 2 · 工业上下文编译器

| ID | 状态 | 优先级 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|---|
| C1 | ✅ | P0 | **权威生产证据快照 v2**：扩展/复用 `production_evidence_snapshots`，冻结批次、时间、图谱、字段血缘、质量、事件、周期、模型和约束引用；上游失效可定向标记 stale/revoked。 | GPT-5.6 Sol，超高推理 | G3、G4、V6.1 M5/M10 | 门 TC62-SNAPSHOT |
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

## 十一、完成记录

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
- **未做（明确声明）**：① GPR/SINDy/BBN/DAG/漂移四项引擎未纳入本轮基线——它们不在 G1 任务描述列举的七项之内，且 SINDy/BBN 需要另一类样本结构，留待 H4 立项时补；② 在线段用的是合成样本，**不是现场数据**，因此它能证明"算法行为未变"，不能证明"现场准确率"，后者仍归 V3 与 §八 Go/No-Go 第 5 条；③ W-8～W-13 六项只冻结不修复，修复分别归 I1/I2/I7/H5/O1/O2/O3；④ §10.3 切片一的其余任务（G2、G4、I1、I2、C1）当时未开工（G2 已于同日完成，见下）。

### 2026-08-01 · G2 工业语义规范 v1（门 TC62-SEM）

- 执行：Claude Opus 5（契约设计、迁移、服务、测试与文档）。新增迁移 v70；未改动任何既有消费者（`graph-data-overlay-service`、`graph-rag-service`、`econ-optimizer-service` 一行未动），故 G1 的两份 golden 保持不变。未执行 commit/push。
- **交付物**：

| 文件 | 作用 |
|---|---|
| `docs/V6.2/SPEC-工业语义规范v1.md` | 规范全文：12 类术语、身份规则、与现有表的兼容映射、消费门与稳定错误码、下游消费点。 |
| `src/shared/types/industrial-semantics.ts` | 术语枚举与**纯判定**（无 DB、无 I/O），主进程/迁移/测试共用。四道消费门 + `deriveMappingStatus`。 |
| `src/services/industrial-semantic-service.ts` | 语义读写唯一入口：身份不可变、修订追加、别名往返、来源+工艺解析、消费门、例外队列供给。 |
| 迁移 `v70` | `field_dictionary` 补 23 列 + `field_semantic_revisions` 追加式历史表 + 两条身份触发器 + `V70_REVERSE_SQL`。 |
| `test/v62-g2-industrial-semantics.js` | 门 TC62-SEM，29 项，已接入 `verify:body`。 |

- **门 TC62-SEM 覆盖 PLAN §10.1 为本门列出的全部三条反例**：①同字段现场别名往返 → `semantic_id` 不变且 `semantic_revision` 不虚增，真语义修订留 revision/操作者/原因/哈希（001～003）；②两个来源同 tag、不同工艺 → 按 profile + process 隔离，且作用域不匹配时**不做跨作用域回退**（004～006）；③映射置信度低或多候选 → `AMBIGUOUS`，衡算与入模双向阻断并进例外队列（007～009b）。另有消费门 010～016、迁移 017～022、触发器 023～024、存量库升级演练 025～026、迁移自足性 027。
- **关键设计裁定**：
  - **身份下沉到数据库触发器**。`field_dictionary` 现有四条写入路径（`graph-repository.upsertField`、`database.ts` 种子、`collab-pack-service`、`industry-pack-service`），逐个改既侵入又必然漏掉未来新增的路径，而不可变身份漏一次就不再是身份。故用 `AFTER INSERT` 自动分配 + `BEFORE UPDATE OF` 拒绝改写，并对绕过服务层的裸 `INSERT`/`UPDATE` 直接断言（023/024）。
  - **`semantic_id` 不由 `field_code` 派生**。派生身份会随 `field_code` 重命名或加工艺命名空间前缀一起变，那就不是不可变身份。用 `randomblob(16)` 一次性分配。
  - **回填只做逐值可逆的对应**。`variable_role → decision_role`、`phase_hint → phase` 无损搬运；`quantity_kind` 与 `canonical_unit` **一律不猜**（`unit` 是展示文本不是规范单位）；`lag_minutes` 刻意不搬到 `expected_lag_s`（前者是化验标签配对偏移，后者是物料停留时滞，语义不同）。测试有反向断言防止未来加"聪明的"启发式回填。
  - **不注册 IPC**。G2 只交付服务端能力与契约，界面入口属 I3。少一个未经验证的写通道就少一个攻击面。
- **本轮踩的真实坑（已修，附防复发用例）**：初版 v70 的兼容回填直接 `UPDATE ... WHERE lower(phase_hint)=...`，索引又写成 `(mapping_status, process_code)`。`phase_hint`、`process_code`、`variable_role` 三者**都是后期 ALTER 追加列**，在 `M4 clean-v1-to-current`（v1 fixture 整链升 LATEST）的历史库上并不存在，于是 v70 以 `no such column` 整包回滚——**可选的兼容映射把必需的迁移炸了**。主回归据此报 `1226/2/29`。修法：回填前先探列，索引只建在本包自己新增的列上。新增 TC62-SEM-027 在只有最小 `field_dictionary` 结构的库上直接跑 v70，断言其自足。
  - 附带记录一次**我自己的报告纪律失误**：首轮完整门禁我用 `npm run verify > log 2>&1; echo "EXIT=$?"` 起后台，任务通知回报的 exit 0 其实是 `echo` 的退出码，不是 verify 的。若不逐行查日志就会把 `1226/2/29` 误报成通过。后续一律不在门禁命令尾部追加任何命令。
- **防假绿**：初版 TC62-SEM-019 断言"`variable_role` 与 `decision_role` 回填一致"，但实测出厂 30 个字段的 `variable_role`/`phase_hint` **全为空**，该断言在零行上空过——与 2026-07-18 假绿同型。已改为真正的**存量库升级演练**（`V70_REVERSE_SQL` 摘产物 → 插入带旧列的存量字段 → 回拨 `user_version` → `finalizeMigrationBaseline` 重迁），在有数据的前提下验证回填（025～026）。另做变异检验：把跨量纲判据改成恒真后，TC62-SEM-010 以 `exit=1` 失败；恢复后 `exit=0`。
- **实测事实（登记，非缺陷）**：新库 30 个出厂字段的 `quantity_kind` 全为 `UNKNOWN`、`mapping_status` 全为 `DRAFT`，因此**当前没有任何字段能通过衡算门**。这是正确输出而非缺陷——在工艺侧声明语义之前，系统本就不该假装知道哪个数能进守恒式。存量字段一律按未批准处理，不假定既有配置已被审过。
- 门禁：`tsc` 退出码 0；`npm run test:v62-g2-semantics` 29 项通过；`npm run verify` 见基线更新段；`test:docs-truth`、`test:doc-links` 通过。本轮未改渲染层，未跑 `npm run test:ui`。
- **未做（明确声明）**：① 未对存量字段做任何语义标注，标注需工艺人员参与，属 I3 与现场配置范围，未落地前不得宣称"工艺管理员可自助维护字段语义"；② 资产层级、事件族、周期相位、证据等级四类术语**只定义未落库**，存储分属 I3/I6/C1，定义它们是为了让那些任务开工时有统一词汇，不是声称已实现；③ 未接管单位换算，`canonical_unit` 只是声明，换算仍走 `industrial-quantity-service`；④ 未改动任何现有消费者，接入是 I1/I2/I7 的工作；⑤ 无 IPC/preload 出口。

### 2026-08-01 · G3 版本与哈希契约（门 TC62-VERSION）

- 执行：Claude Opus 5（超高推理），协调者单写者，无子代理。新增迁移 v71。未执行 commit/push。
- **立项时的四条实测事实**（全仓扫描 + 逐处源码核对，不是推断）：
  1. `createHash('sha256')` 出现在 **53 个文件、88 处**；其中自建"规范化"四份（`workflow-service.ts:44`、`run-manifest-service.ts:61` 的逐字副本、`ml-lineage-invalidation-service.ts:90` 的字符串拼接版、`window-feature-schema.ts:264`），彼此对 `undefined` 与数组的处理并不一致；其余数十处直接裸 `JSON.stringify`，**键顺序即书写顺序**。
  2. `decision_run_manifests` 的 `graph_sha256`/`rule_set_sha256`/`unit_set_sha256` 三个版本锚列**恒为 NULL**——`scaleup-service.ts:984` 显式写 `graphSha256: null`，`whatif-service.ts:115` 与 `ipc/task.ts:466` 连传都不传。"上游变了 → 历史决策失效"此前**没有输入**。
  3. `graph_snapshots` 自 v13 建表起 `src/` 内无任何写入或读取方（唯一引用是 `referential-integrity-service.ts:59` 的孤儿检查），原写入方 MOC 已在 v43 退役删表。故图谱版本锚不能取自该表。
  4. 失效传播只覆盖 ML 血缘一条线，来源枚举仅 `IMPORT_RECEIPT|PRODUCTION_BATCH|STEADY_WINDOW|LABEL|LINEAGE`，没有任何一条边通向"图谱改了"或"单位改了"。
- **交付物**：

| 文件 | 作用 |
|---|---|
| `docs/V6.2/SPEC-版本与哈希契约v1.md` | 规范全文：规范化 8 条规则、九类工件、依赖 DAG、四状态与传播规则、锚的内容边界、18 个稳定错误码。 |
| `src/shared/contracts/canonical-hash.ts` | 规范化与内容哈希的**唯一**实现（纯函数、无 DB）。含 `assertPythonMirrorSafe` 跨语言安全子集校验。 |
| `src/shared/contracts/artifact-version.ts` | 九类工件的种类规格、依赖 DAG、状态语义与跃迁规则（纯定义）。 |
| `src/services/artifact-version-service.ts` | 注册（幂等）、四个根锚的计算、影响面预览、失效传播、钉校验。 |
| 迁移 `v71` | `artifact_versions` + `artifact_dependency_edges` + `artifact_invalidations` 三表、三条不可变/单调触发器、`decision_run_manifests` 补 `compiler_artifact_uid`、`V71_REVERSE_SQL`。 |
| `test/v62-g3-version-contract.js` | 门 TC62-VERSION，40 项，已接入 `verify:body`。 |

- **关键设计裁定**：
  - **宁可抛错，不做静默降级。** `NaN`/`±Infinity`/数组洞/`Date`/`Map`/`BigInt`/循环引用一律 loud fail。理由是最危险的失效不是"同内容不同哈希"，而是"不同内容同哈希"——`JSON.stringify` 把 `{v:NaN}`、`{v:Infinity}`、`{v:null}` 折叠成同一字节串，于是「哈希一致 ⇒ 内容一致」这个**反向推断**失效，而收据复现校验依赖的正是反向推断。用例 TC62-VERSION-004/005 同时断言"我们拒绝"和"JSON.stringify 确实会折叠"，把问题前提也钉进门里。
  - **对象 `undefined` 属性剔除、数组洞抛错**，两者刻意不对称：对象是无序键值集合（JSON 里"没这个键"与"值为 undefined"本不可区分），数组是有序序列（静默补 `null` 会让"缺值"与"值为 null"合并）。
  - **不笼统宣称"与 Python 字节一致"。** 实测三条真实分歧：指数记法位数（JS `1e-7` vs Python `1e-07`）、键排序基准（UTF-16 码元 vs Unicode 码位，星芒面字符处顺序相反）、孤立代理转义。改为提供 `assertPythonMirrorSafe()` 显式校验载荷是否落在可证同构的子集内。
  - **身份 = `kind@scope#sha256`，由 CHECK 钉死等式**，不用自增主键或 UUID——那样同内容重复注册会得到两个身份，幂等与"同输入同哈希"就都失去意义。
  - **`SUPERSEDED` 不传播。** 一份历史清单引用的是被顶替的那版图谱，这恰恰是它应该引用的东西，标脏是错的。`STALE` 与 `REVOKED` 的区别不是程度而是种类：前者"不是最新"，后者"从来就不对"，故只有后者毁掉复现价值（TC62-VERSION-027/028 分别断言两侧）。
  - **传播规则不设边级豁免。** 一旦允许"某些边可以吸收撤销"，"这份收据依据的数据是错的但收据仍然有效"就成了可配置的说法，而那正是失效传播要防的事。
  - **`COMPILER_MANIFEST` 直连三个根锚**，而不是只经由 `EVIDENCE_SNAPSHOT`：那三个锚是清单自己的列；且 C1 交付前根本没有快照，只留间接路径的话改一次图谱传播不到任何清单——**而清单此刻就在生产**。C1 落地后形成菱形，DAG 允许菱形。
  - **未交付的两类（机理规范/决策收据）主动拒绝注册**（`AV_KIND_NOT_IMPLEMENTED`）；证据快照已由 C1 v2 落地。契约冻结不等于能力具备，不许用空内容冒充"已有版本"。
  - **画布坐标不进图谱版本。** 挪一个节点的位置不应让全部历史决策过期。这是刻意取舍，TC62-VERSION-034 把它钉住，改动须升契约版本。
  - **约束集只取启用的规则。** 禁用一条规则等于放宽准入，必须换版本；但改一条从未生效的规则不应让全部历史结论过期。TC62-VERSION-036 另断言恢复后回到原版本（内容寻址的直接体现）。
- **本轮修的一个真实缺陷（我自己写的）**：初版 `canonicalize` 先递归再让 `JSON.stringify` 抛环错误，结果自引用对象会先撞上深度上界，报成 `CANON_DEPTH_EXCEEDED`——诊断指向错误方向，而这两种输入的修法完全不同。改为在递归入口维护祖先集，出栈即移除（共享子对象是合法 DAG，只有回到自身祖先才是环）。由 TC62-VERSION-009 钉死。
  - 另修一处：`propagateStatus()` 起初只是文档性的纯函数，服务层平行地直接用 `targetStatus`——同一条规则两个实现点，改规则必漏改其一。已让服务的下游标记统一经由该函数。
- **防假绿（变异检验，两轮）**：① 摘掉 `canonicalize` 的键排序 → TC62-VERSION-001 失败，`exit=1`；② 把 `propagateStatus` 改成恒返回 `'STALE'`（即"撤销的边级豁免"）→ TC62-VERSION-015 失败，`exit=1`。两处恢复后均 `exit=0`。另：审计断言初版按 `created_at DESC LIMIT 1` 取"最后一条"，同秒内两次传播的 ISO 时间戳可能相同会随机取错行，已改为按 `propagate` 返回的 `invalidation_id` 精确取。
- **本轮暴露的一处存量脆弱断言（已修）**：G2 的 TC62-SEM-026 把重迁后的期望版本**写死为 70**，v71 一落地该用例立刻红（首轮完整门禁即因此以 `exit=1` 停在 G2 段，主回归本身是 `1228/0/29` 干净的）。改为断言"推进到 `LATEST_MIGRATION_VERSION`"，并另加一条"v70 的身份触发器必须被装回来"——版本号不再代劳，v70 是否真的重放由列/触发器/回填三组断言各自证明。**给后续每一个新增迁移的人**：回拨 `user_version` 重迁类用例一律不得写死版本号。
- **就绪度裁定**：G3 ✅ 后，依赖列全部满足的只有 **G4**（依赖 G2、G3），已由 ⏸ 改 ⬜。C1 依赖 G3、G4 与 V6.1 M5/M10，G4 未完成故保持 ⏸；V1 依赖"G2/G3 **及实际迁移**"，本战线迁移尚未收口，保持 ⏸。
- 门禁：`tsc` 退出码 0；`npm run test:v62-g3-version` 40 项通过；`npm run verify` 见基线更新段；`test:docs-truth`、`test:doc-links` 通过。本轮未改渲染层，未跑 `npm run test:ui`。
- **未做（明确声明）**：① **未迁移那 53 个文件的既有哈希调用**——逐处替换会同时改动数十条业务路径的哈希值，属独立轮次；在那之前 `canonical-hash.ts` 是**新代码的强制入口**，不是存量的现状描述，不得据此宣称“全仓哈希已统一”；② `DECISION_RECEIPT`/`MECHANISM_SCHEMA` 只有契约没有实体，分属 O5/H1；`EVIDENCE_SNAPSHOT` 已由 C1 v2 实现；③ 未做工件的资源级 ACL，属 G4；本服务不注册 IPC，无渲染层出口；④ 未接管 `graph_snapshots`，该表仍是死表，是否复活由 W6 裁定；⑤ 未做跨语言哈希的实际比对，只提供校验器，Python 侧实现留待需要跨语言收据时补；⑥ **未回填历史清单的三个锚列**——历史行的 NULL 是当时的真实状态，补一个“今天算出来的版本”进去等于伪造历史证据；⑦ `whatif-service` 与离线导入路径未显式传 `processCode`，会退回按 `analysis_tasks.process_code` 解析，解析不到则如实留空。

### 2026-08-01 · G4 开工占位（门 TC62-GOV）

- 执行模型：GPT-5.6 Sol（超高推理）；§九-B 4～6 精确路径核验：GPT-5.6 Sol（超高推理，只读、限界后立即收口）；独立安全审查：Codex Auto Review（高推理）；协调与集成复核：GPT-5.6 Sol（主线程，中等推理）。
- 范围：资源级 action+resource+site/plant/process/batch ACL、职责分离、高风险配置变更禁用 auto-apply、业务写与审计/变更记录原子性，以及门 TC62-GOV 的专项反例与防假绿检查。
- 文件所有权：执行代理单写 G4 业务源码、`src/main/db-migrations.ts`、G4 专项测试及必要的测试脚本注册；协调者单写 `docs/V6.2/list.md`、`docs/CURRENT_BASELINE.md` 与最终门禁记录。既有 G0～G3 未提交差异全部保留，不覆盖、不清理。
- 依赖核对：G2、G3 均为 ✅；G4 是当前唯一 ⬜ 可领项。C1 仍依赖 G4，其他任务继续按依赖保持 ⏸。

### 2026-08-01 · G4 资源级 ACL、职责分离与审计原子性（门 TC62-GOV）

- 执行：GPT-5.6 Sol（超高推理）实现与精确路径核验；Codex Auto Review（高推理）独立安全审查；协调者以中等推理完成冲突检查、受影响夹具迁移与本地集成。未执行 commit/push，未读取或同步 GitHub/远端。
- 迁移与服务：新增 v72 `governance_acl_grants`，权限由 action+resource+site/plant/process/batch scope 精确匹配；授权不可变、撤销终态，数据库触发器阻断互斥职责。新增 `governance-service.ts`，admin 对高风险动作无旁路；生产批次导出/删除、模型创建/验证/批准/激活与配置变更统一接入服务端事实授权。
- 职责分离与原子性：作者≠复核者、训练者≠验证/批准/激活者、配置提出者≠审批者由服务和数据库双层约束；十类配置域全部四眼，高风险旧直写 IPC 由总闸阻断，`registerAutoApplied()` 对高风险域稳定拒绝；业务写、审计与状态推进使用同一事务。
- 服务端推导：模型资格不再信任 renderer 自报 flags/criteria；验证事实必须来自独立且有权的数据库执行者。当前尚无冻结的服务端 readiness 配置，故最多推导到 `VALIDATED`。生产证据的批次/模型从数据库解析；OOD、规则、安全、经济、MV 缺权威来源时 fail-closed，renderer 不能伪造 `QUALIFIED`。
- 门 TC62-GOV：`npm run test:v62-g4-governance` 实测 **11/11**、exit 0；覆盖 ACL 精确作用域、无 admin 高危旁路、三组职责分离、十域四眼、auto-apply 阻断、审计原子性、模型资格与生产证据 fail-closed、v72 正反迁移/最小库自足性。`npm run build` exit 0；主回归独立重跑 **1228 passed / 0 failed / 29 skipped**。
- 受影响回归：V5.7 M1/M2/M3/M6/T2、V5.9 runtime、V6.0 B2/K2/M1、V6.1 R3、P0-A、S3、P1 state/auth/audit、remediation auth/main-thread/core、docs-truth、doc-links、release supply-chain、quality gates 全部 exit 0；`git diff --check` exit 0。为避免 Windows 冷启动假超时，仅放宽测试夹具的 8 万行真实 worker 预算为 30s、回收夹具为 1s，生产默认 15s 未改，专门的挂起/超时/重建断言保留并通过。
- 完整聚合门事实：最后一次 `npm run verify` 在执行器 **1804.1s** 上限处超时，未取得退出码，超时后无本轮 Node 子进程残留；因此**不宣称完整门通过，也不把超时记成测试失败**。按项目负责人本轮裁定，后续普通任务使用专项+受影响回归+build，完整门只在高风险切片/发布收口集中执行一次；§八发布 Go/No-Go 的完整门条件仍保持未满足。
- 就绪度裁定：G4 ✅ 后按切片一顺序只解锁 I1（⬜）。C1 虽已满足表面依赖，但其权威快照与 I1 的批次选择/叠加消费存在契约耦合，待 I1 接口边界冻结后再领，避免并行造出两套快照口径。
- 明确未做：未建立现场用户/授权数据，未新增治理 UI，未开放自动控制或 DCS/MES 写通道，未证明现场 IAM/组织职责配置，未完成发布门；这些均不得由本地 ACL 测试外推。

### 2026-08-01 · I1 开工占位（门 TC62-OVERLAY）

- 执行模型：GPT-5.6 Sol（高推理）负责服务端叠加契约、权威批次/快照解析与专项测试；GPT-5.6 Terra（中等推理）先只读核对现有图谱 UI、批次选择和 i18n 消费点，待后端契约冻结后再做低风险 UI 接入；Codex Auto Review（高推理）负责完成后的只读限界审查；协调者以中等推理负责 NULL `process_code` 裁定、共享文件、冲突复核与集成。
- 文件所有权：Sol 单写 `src/services/graph-data-overlay-service.ts`、必要的图谱 IPC/服务端辅助模块与 `test/v62-i1-*`；Terra 首轮只读，不改共享文件；协调者单写 `docs/V6.2/list.md`、`docs/CURRENT_BASELINE.md`、`package.json`/验证脚本及最终 UI 文件分配。既有 G0～G4 未提交差异全部保留。
- 范围：删除跨量纲节点均值，输出逐字段 `metric_slots[]` 与明确主显示指标；保留阶段结果值和已修的边工艺过滤；区分协调调整量与正式残差；批次选择改用授权的权威事实/快照，不再手输 ID、猜最新任务或猜最新黄金；为 NULL 工艺归属建立显式、可审计、fail-closed 的处置。
- 验证策略：本任务只跑 `TC62-OVERLAY`、既有 E5A/G1 characterization 受影响回归、build、i18n/文档门；不逐项重复完整 `npm run verify`，完整门集中到切片一高风险收口。

### 2026-08-01 · I1 图谱叠加语义纠偏（门 TC62-OVERLAY）

- 执行：GPT-5.6 Sol（高推理）实现服务端契约与动态反例；GPT-5.6 Terra（中等推理）先只读审计、后接入 UI；Codex Auto Review（高推理）完成只读限界审查；协调者复核实库、裁定 NULL 归属并独立跑合并专项。未 commit/push，未访问 GitHub/远端。
- 权威输入：`graph:getDataOverlay` 从批次 ID 改为 strict `{ snapshot_id }`，仅接受 `derivation_source=SERVER_DB_FACTS` 且 snapshot/task/batch/process 一致、生产批次状态为 `confirmed` 的显式快照；新增 ACL 过滤后的最小候选列表。无快照、legacy renderer 输入、draft/voided/superseded 批次均 fail-closed，不回退“最新任务”。
- 逐字段叠加：节点输出 `metric_slots[]`（字段、值、单位、量类/值语义、MV/CV/QV/STATE 槽、质量、观测/相对时间、黄金差值和标准化偏差）及确定性主指标；彻底移除 `measured_mean/golden_mean/relative_deviation`。黄金只认快照显式引用的同工艺、active、不同 snapshot/task/batch 来源；单位或 `precision_abs` 尺度不可证明时不计算标准化偏差。
- 协调语义：只消费快照 refs 钉定的 reconciliation run；`adjusted_values_json` 与 `residuals_json` 分别按自身 labels 映射，调整量、正式残差和残差标准分分列。正式残差缺 labels 时返回 `null + PARTIAL_RESIDUAL_LABELS_MISSING`，不猜数组下标。
- NULL 工艺裁定：协调者只读核验当前主库 30 个节点中 5 个 `process_code=NULL`，包含重复“反应器/进料口-3”且 31 条边均未连接这些节点；两个现有工艺间无可证明映射。故不回填、不猜“全局公用”，节点与关联边从任何工艺叠加严格排除，仅返回 `UNASSIGNED_PROCESS_NODES_EXCLUDED` 计数诊断。
- UI：图谱页以具名、可访问的权威快照选择器替代 `window.prompt`；只渲染服务端主指标槽并使用计量格式化，详情分列字段/单位/角色/质量/时间/黄金/残差；候选与叠加请求均用 generation+process 守卫，切工艺、切快照、清除或离页后的迟到响应不得回写。
- 独立审查先发现 4 项阻塞并全部补反例修复：黄金自/同源伪零偏差、adjusted/residual 标签错配、ACL 前快照状态枚举、工艺切换旧候选覆盖；协调者另补非 confirmed 批次失效门。审查复核未再发现 latest 回退、跨字段均值、NULL 跨工艺或 adjustment/residual 混名。
- 门禁：`npm run test:v62-i1-overlay` 实测后端 **25/25** + UI **8/8**、exit 0；`test:v60-e5a-graph-data-overlay`、`test:v62-g1-characterization`（characterization v3）、`test:v61-r3-production-batch-acl`、`npm run build`、`i18n:check`、`ipc-new-handler-gate`、`test:docs-truth`、`git diff --check` 均 exit 0。按项目负责人裁定未逐项重复完整 `verify`/`test:ui`。
- 就绪度裁定：I1 ✅ 后只解锁 I2（⬜）；C1 保持 ⏸，待 I2 正式衡算事实接口冻结后再落权威快照 v2，避免把旧粗衡算写入新快照合同。
- 明确未做：未改写用户主库或自动生成证据快照；当前旧用户库没有快照候选时 UI 正确显示空态。未实现黄金条件 cohort（I5）、时间轴回放（W2）或衡算 v2（I2）；未证明现场数据语义/单位配置完整，也未完成发布门。

### 2026-08-01 · I2 开工占位（门 TC62-BAL）

- 执行模型：GPT-5.6 Sol（超高推理）单写正式衡算语义、必要迁移与动态化工反例；协调者以中等推理负责共享状态/脚本、集成复核和定向门；实现与首轮定向回归完成后，由 Codex Auto Review（高推理）做一次独立只读安全/数值审查，不参与实现、不与执行代理双写。
- 审查整改分工：独立审查发现版本不可变、治理资源、迁移登记和精度单位域问题后，原 Sol 执行代理仅短时派生两个同模型/同推理档的只读模式核对（governance patterns、migration patterns），主代理保持唯一写入者；不再增加代理，核对完成即回收。
- 文件所有权：执行代理可修改 `src/services/reconciliation-service.ts`、`src/services/industrial-quantity-service.ts`、`src/services/graph-rag-service.ts`、必要的 reconciliation IPC/契约、`src/main/db-migrations.ts` 与 `test/v62-i2-*`/受影响衡算测试；不得修改 renderer、`package.json`、`docs/V6.2/list.md`、`docs/CURRENT_BASELINE.md`。协调者保留这些共享文件单写权。
- 范围：正式物料/能量衡算的流股边界、质量/摩尔/实际与标准体积基准、时间窗、干湿基/组成/密度、库存积累、损失/回流、反应与相变、仪表方差/可观测性、模式/周期与版本批准；结果稳定区分 `DATA_ISSUE`、`INSTRUMENT_SUSPECT`、`PROCESS_IMBALANCE`、`NOT_OBSERVABLE`。GraphRAG 原始求和只能输出组态完整性/明显异常提醒，不能冒充正式通过结论。
- 必过动态反例：kg/h+t/h；kg/h+kmol/h 缺分子量；Nm³/h+实际 m³/h 缺标准状态；库存上升；内部回流；化学计量；信号/能量边排除质量衡算；精度或秩不足不可观测。另须保持 V6.0 I2/B4、训练资格与 I1 residual labels 契约回归。
- 验证策略：`TC62-BAL` + 受影响 reconciliation/GraphRAG/I1 回归 + build/docs；不逐项重复完整 `verify`，切片一完成后再集中评估完整门。

### 2026-08-01 · I2 物料/能量衡算引擎 v2（门 TC62-BAL）

- 状态：I2 ✅。迁移 head 由 v72 推进到 v73；未新建平行衡算或单位真相表，正式结论只认既有 `reconciliation_models` / `reconciliation_runs` 与 `ReconciliationService`。
- 正式语义：流股显式声明边界、方向、外部进料/产品/回流/放空/排污/损失/库存/反应/相变/焓流/功率/热损失；支持质量、摩尔、实际/标准体积、干湿基、组成、密度、速率/累计窗口、模式与周期相位。缺分子量、参比状态、证据窗、精度或矩阵冗余时 fail-closed，结果区分 `PASSED`、`DATA_ISSUE`、`INSTRUMENT_SUSPECT`、`PROCESS_IMBALANCE`、`NOT_OBSERVABLE`。
- 版本与治理：v2 模型按同表追加 revision 保存，active 定义不可原地覆盖；新 revision 批准时原子替代旧 active，历史 run 封存完整 canonical definition、series/supersedes、version 与 hash。新增独立 `RECONCILIATION_MODEL` 治理资源，CREATE/EDIT/APPROVE/EXECUTE 均在 service 层走权威 resolver；申请人与批准人分离，模型保存/批准/run 与哈希链审计同事务。
- 精度与消费：`precision_abs` 先从 `field_dictionary.unit` 换算到 base delta，再传播主测点、密度与组成方差；实际使用的辅助事实缺精度时按未测量处理。I1 residual 保持测点坐标 `y-x_hat`，方程符号贡献另列；GraphRAG 只输出 `CONFIGURATION_ADVISORY / NOT_CHECKED`，不得形成正式 PASS 或训练事实。
- 动态证据：`npm run test:v62-i2-balance` **18/18**，覆盖 v73 reverse→forward、追加 revision/旧 run 重放、独立 ACL、四眼与审计回滚、kg/h↔t/h、kg/h↔kmol/h 缺分子量、标准/实际体积、库存、回流、反应/相变、能量、秩/冗余、干湿基/组成/密度、证据时间窗、异单位 sigma 与辅助精度缺失；G4 **11/11**、V6.0 I2 真实引擎回归、`tsc`、build、scoped diff check 均 exit 0。
- 独立复核：Codex Auto Review（高推理）首次指出“版本原地覆盖、错误治理资源、v73 门未接线、精度单位域”四项阻塞；整改后逐项复核均 `CLOSED`，未发现直接新回归。低优先级测试盲点仅为未单列“错误 `MODEL_VALIDATION` grant 执行 run 被拒”用例，源码 EXECUTE 已走独立 `RECONCILIATION_MODEL` 权威 resolver。
- 验证边界：按项目负责人裁定未逐项重复完整 `npm run verify`；本轮绿灯不等于发布 Go/No-Go。I2 完成后，切片一下一项 C1 已由 ⏸ 解锁为 ⬜；I3 及其他任务继续按依赖/切片顺序保持 ⏸。

### 2026-08-01 · C1 开工占位（门 TC62-SNAPSHOT）

- 执行模型：GPT-5.6 Sol（超高推理）单写快照 v2 契约、既有 `production_evidence_snapshots` 最小扩展、上游工件依赖/失效传播和动态反例；协调者以中等推理负责共享状态、package/docs、集成复核与定向门。首轮实现完成前不预占第二实现模型。
- 文件所有权：执行代理可修改快照/证据门/工件版本相关 service 与 contract、必要 IPC/preload、`src/main/db-migrations.ts`、`test/v62-c1-*` 及直接受影响测试；不得修改 renderer、`package.json`、`docs/V6.2/list.md`、`docs/CURRENT_BASELINE.md`。协调者保留共享文件单写权。
- 事实边界：复用 `production_evidence_snapshots`，不得为数值/物理/根因/LLM 四个消费者另建快照；`graph_snapshots` 仍是死表，图谱锚必须使用 G3 从活图谱计算的 `GRAPH_REVISION` 工件，不得伪造空 graph snapshot。快照只接受确认批次、显式证据窗、权威 lineage/fact/event/cycle/model/reconciliation/constraint 引用，读取必须执行 process/batch ACL。
- 必过动态反例：同一规范输入 canonical hash 相同；已发布快照不可原地修改，只能 supersede；跨批次/跨工艺/未授权读取拒绝；缺图谱/语义/单位/血缘/时间窗或引用已失效时 BLOCKED；上游 REVOKED 定向撤销依赖快照并使下游 manifest stale/revoked，非依赖快照不连坐；审计故障原子回滚。验证只跑 `TC62-SNAPSHOT`、G3/G4/I1/证据门受影响回归、build/docs，不逐项重复完整 `verify`。
- IPC 边界预留：`reconciliation.approveModel` 保留为主进程批准入口，由 I2 服务契约与 IPC 形状测试覆盖；当前没有渲染消费者，后续 UI/编译任务接入前不得宣称已有用户界面验收。

### 2026-08-01 · C1 权威生产证据快照 v2（门 TC62-SNAPSHOT）

- 状态：C1 ✅。新增迁移 v74，继续复用 `production_evidence_snapshots`；v2 快照以确认批次、显式 evidence window、process scope 和服务端权威事实为准，钉住图谱、语义、单位、血缘、约束四路工件锚及自身 canonical hash，不复活 `graph_snapshots`。
- 可靠性与治理：快照创建/读取执行 process/batch ACL 与 fail-closed 引用校验；同输入幂等；已发布快照只允许 supersede，不允许原地修改或删除；替代链、状态单调性、上游 REVOKED 定向传播、下游 manifest stale/revoked 和审计写入均有数据库/事务约束。`reconciliation.approveModel` 保留主进程批准入口，由 I2 服务/IPC 契约覆盖，当前无 renderer 消费者，未宣称 UI 验收。
- 交付文件：`src/main/db-migrations.ts`、`src/shared/contracts/production-evidence-snapshot-v2.ts`、`src/services/production-evidence-gate-service.ts`、`src/services/artifact-version-service.ts`、`test/v62-c1-snapshot.js` 及直接受影响的迁移/契约测试与脚本。
- 门禁证据：`npm run test:v62-c1-snapshot`、G2 **29/29**、G3 **40/40**、G4 **11/11**、I1 后端 **25/25** + UI **8/8**、I2 **18/18**、主回归 **1228 passed / 0 failed / 29 skipped**、`npm run build`、`npm run test:ipc-contract`、`test-exit-code-census`、`test:docs-truth`、`test:doc-links`、`git diff --check` 均通过；最终 `npm run verify` 取得 exit 0（约 312s）。
- 完成边界：C1 只提供权威快照与证据门，尚未把四路编译或新的 renderer 交互提前并入；C2 仍等待 I3 等依赖，发布 Go/No-Go 仍不因本轮通过而自动成立。
