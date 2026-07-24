# V6.0 · 生产级落地改造（CogniPlant Production-Grade）— 任务清单（唯一状态源）

> 立项：2026-07-22（老板批准四份 V6.0 方案 + 可行性报告全部修订 + 跃迁建议书 A–G 全章节）
> 图例：✅ 完成 | 🔄 进行中 | ⬜ 待开始 | ⏸ 暂缓 ｜ 模型标注：🔴=Fable 5 亲做/评审 ｜ ⚠=Opus 4.8 及以上 ｜ 无标=Sonnet 4.6 可承接
> **本文件是 V6.0 唯一任务状态源**（Rule 11）：领到即占位（⬜→🔄），完工即更新（🔄→✅）并在文末追加完成记录。
> 基线起点：tsc 零错误，测试 852/0/17，迁移 head **v41**（本清单迁移编号以此为准；**实施前必须重读 `VERSIONED_MIGRATIONS` 实际 head，若已变化整体顺延**）。
> 完工门：每任务过 `npm run verify` 全绿；每 Wave 过对应 TC 验收组（见《生产级验收测试用例》）后才允许开下一 Wave。
> 串行纪律（继承 V5.3/5.4）：`test/run-tests.js` 尾部 + `db-migrations.ts` VERSIONED_MIGRATIONS 同一时间只允许一条线改；新迁移必须在 LATEST_PACK_ARTIFACTS 登记 {drop, check}。

## 规格来源（开工前按需精读，本清单只做分解与状态）

| 文档 | 作用 |
|---|---|
| [工智策_CogniPlant_生产级落地改造方案_V6.0.md](工智策_CogniPlant_生产级落地改造方案_V6.0.md) | 总体架构与二十五章方案 |
| [工智策_CogniPlant_开发任务清单_V6.0.md](工智策_CogniPlant_开发任务清单_V6.0.md) | 工作流 A–Q 原始任务定义（本清单的任务编号与其对应） |
| [工智策_CogniPlant_数据库改造清单_V6.0.md](工智策_CogniPlant_数据库改造清单_V6.0.md) | 全部 DDL 规格（⚠ 其 v42–v54 编号已被本清单迁移阶梯取代，DDL 内容仍为权威） |
| [工智策_CogniPlant_生产级验收测试用例_V6.0.md](工智策_CogniPlant_生产级验收测试用例_V6.0.md) | TC-* 验收组（各 Wave 阻断门） |
| [V6.0方案可行性分析报告.md](V6.0方案可行性分析报告.md) | 五条修订裁定（已全部并入本清单） |
| [V6.0技术跃迁建议书.md](V6.0技术跃迁建议书.md) | §A–G 全部已批准跃迁项的实现思路（本清单 T-* 任务的规格源） |
| [试点数据需求清单.md](试点数据需求清单.md) + [交接模板包/](交接模板包/) | 现场落地工具（G7 的模板基线） |
| [Q1_v42迁移设计.md](Q1_v42迁移设计.md) / [DF1_数据工厂架构.md](DF1_数据工厂架构.md) / [E1_量纲内核类型设计.md](E1_量纲内核类型设计.md) / [I1_数据协调数学规格.md](I1_数据协调数学规格.md) | Fable 🔴 设计产物（2026-07-22 已交付）——Q1/DF1/E1/I1 实现者的直接施工图 |

## 全局裁定（开发中不得违反，违反即返工）

1. **开发环境永远不进真实数据**（永久制度）：真实数据只存在于现场隔离部署机；开发/测试/验收全部使用数据工厂产物。合成数据只能证"软件可靠"，不得宣称"模型/系统已验证"（工程账 ≠ 证据账）。
2. **迁移纪律**：每 Wave 合包一个迁移（下表阶梯），独立事务；legacy 基线冻结；`PRAGMA foreign_key_check` 前后执行。
3. **表达式红线**：`conversion_formulas.expression` 及一切新表达式求值必须复用 V5.3 表达式 AST 安全解析器（函数白名单），禁止新建求值路径。
4. **血缘粒度**：时序数据血缘记到 `import_batch × field_code` 聚合级；仅人工修正值、化验值、经济输入值记逐值级。
5. **不建平行真相源**：禁 `industrial_variables`/`industrial_units`；元数据只在 `field_dictionary`；注册生命周期只在 `ml_model_registry.status`。
6. **CLAUDE.md 永久规则 #15（经济三层边界）/#16（三层披露）/#17（计量学数字）** 对本战线全部任务生效。
7. **UI 归三模式**（跃迁书 §E7）：流水线 / 就绪度清单 / 例外队列，不得自造第四种工作流交互；UX 五公约（Rule 14）照常。
8. **ML 契约**：B3 改造 TaskContextBuilder 不得破坏 predict 六层包契约（feature 键=真实 field_code、What-if 嵌套覆盖）。

## 迁移阶梯（8 包，替代 DB 清单原 v42–v54 编号）

| 迁移 | 内容 | 所属 |
|---|---|---|
| v42 | Q 解耦：`model_training_candidates`/`model_training_runs` 建表 + 迁移训练收据（逐行核对哈希/版本/工艺码）+ 重建 `ml_model_registry`（`training_job_id`→`training_run_evidence_id`）| Wave 0 |
| v43 | Q 删表：16 张专属表及索引/外键（预检：备份 + 除已迁移证据外全空断言，非零行中止）| Wave 0 |
| v44 | A 运行模式：`system_runtime_profiles`（唯一 active 部分索引）| Wave 0 |
| **v45** | **QW1 审计仅追加强制**：`audit_logs` 两只 BEFORE 触发器（UPDATE/DELETE 守卫）｜ Wave 0（快赢，2026-07-24 插占，下方各包整体 +1）|
| v46 | Wave 1 合包：`field_dictionary` 9 列扩展 + `data_lineage_records`/`data_transformations`/`data_usage_links` + `data_quality_assessments`/`data_quality_events` | Wave 1 |
| v47 | Wave 2 合包：`production_batches`/`material_lots`/`batch_material_links`/`batch_process_windows` + `analysis_tasks` 4 列 + `batch_lineage_events.batch_id` 关联列 + `golden_batches.production_batch_id` + `reconciliation_models`/`reconciliation_runs` + 工厂日历表 | Wave 2 |
| v48 | Wave 3 合包：`conversion_formulas` + `economic_calculation_runs`/`economic_calculation_lines` + `batch_economic_results` | Wave 3 |
| v49 | Wave 4 合包：`model_qualifications`/`model_validation_runs`/`model_deployment_history` + `production_evidence_snapshots` + 配置变更集表 | Wave 4 |
| v50 | Wave 5 合包：`prediction_observations` + `recommendation_effectiveness` + 案例沉淀扩展列 | Wave 5 |

> `batch_equipment_runs`/`batch_lab_results`/`batch_product_outputs`/`batch_energy_consumption` 维持 Deferred（DB 清单 §5.5–5.8），真实文件证明现有值表不够用前不建。

---

# Wave 0 · 边界收口 + 快赢（预估 14–17 人天）

**目标**：退役非核心中心、清工业在线残留、运行模式就位、菜单重构一次到位、两项快赢落地。
**验收组**：TC-RUNTIME-001/003/004、TC-SAFE-001/003/004/005（TC-RUNTIME-002 已裁定挪至 Wave 1）。

| # | 状态 | 任务 | 负责 | 依赖 |
|---|------|------|------|------|
| Q1 🔴 | ✅ | （Fable 设计已交付 → [Q1_v42迁移设计.md](Q1_v42迁移设计.md)，Opus 4.8 已实现，见文末完成记录）**v42 解耦迁移**：建通用训练候选/训练证据两表；迁移 `experiment_training_jobs` 中被 `ml_model_registry` 引用的收据（逐行核对 dataset_sha256/model_version/process_code）；重建 `ml_model_registry` 改 `training_run_evidence_id`（保留全部 UNIQUE 约束与每工艺唯一 active 部分索引）；前后 `PRAGMA foreign_key_check`=0。**Fable 出迁移设计并评审产物**，实现可交主力模型 | 🔴 Fable 设计/评审 + 主力实现 | 无 |
| Q2 | ✅ | **scaleup 解耦**：删 `scaleup-service.ts:680` 对 `experiment_records` 的 COUNT 查询（改任务上下文/放大基线口径）；`referential-integrity-service.ts` 摘除全部 experiment/doe 关系声明（见文末完成记录） | Sonnet | Q1 |
| Q3 | ✅ | **代码退役**：DOE/HAZOP/MOC/实验四中心的菜单、路由、页面、IPC（doe.ts/hazop.ts/moc.ts/experiment.ts）、preload 命名空间、许可证功能键、专属种子、报告入口、驾驶舱卡片；只摘 `hazop.edit/moc.edit/doe.edit/experiment.edit/experiment.train` 五个 Capability；SOP 留在案例复盘；en.js 退役词条清理。覆盖启动注册/Dashboard/Demo 服务/实体访问/运行清单/系统搜索/报告/迁移必备表检查（TC-SAFE-003 全清单）（见文末完成记录） | 主力 + Sonnet 分文件 | Q1、Q2 |
| Q4 | ✅（待 Fable 评审） | **v43 删表迁移**：16 张表按依赖序删除；预检（对象清单+行数+备份）；升级测试四路径（新库全量/ v41 升级/中途失败回滚/备份恢复）＝TC-SAFE-005 | 主力 + 🔴 Fable 评审 | Q3 |
| Q5 | ✅ | **测试清账**：run-tests.js 中 DOE/HAZOP/MOC/实验/训练相关测试段摘除或改写至通用训练证据口径；852 基线重整并记录新基线；待测试追踪表清理 | 主力 | Q3、Q4 |
| Q6 | ✅ | **单机离线守卫**：源码/依赖扫描脚本（禁工业系统网络客户端/在线 Adapter/订阅回写；白名单=用户配置的大模型 + 本机 ML）进 `npm run verify`（TC-RUNTIME-004/TC-SAFE-001 自动化） | Sonnet | 无（可先行） |
| A1 | ✅ | **v44 运行模式**：Runtime Mode Service（DEMO/DEVELOPMENT/PRODUCTION）+ PRODUCTION 禁 demo seed/禁测试模型激活/禁降级出正式建议（ASSUMED 拦截推迟到 Wave 1 B1 落地时接线） | 主力 | Q4 |
| A2 | ✅ | **顶部常驻状态条**：28px 细条全页面（模式徽标实色/琥珀斜纹双编码 + ML 服务状态 + 活动账套名）；A-02 落地形态 | Sonnet | A1 |
| E4a | ✅ | **侧栏信息架构重构**（跃迁书 §E4，与 Q3 同一次侧栏手术）：16→13 项 5 组、显示名去"中心"后缀（page id/路由/data-feature 键不动，纯 i18n 层）、菜单序=数据流、"反馈结果"→"反馈与验证"、"ML 服务监控"→"模型治理"、沙盘培训模式感知收敛 | Sonnet | Q3 同步、A1 |
| QW1 | ✅ | **快赢·哈希链审计**（跃迁书 §D3）：审计日志改仅追加哈希链（每条含前条哈希）+ 链校验命令 | 主力 | 无（可先行） |
| QW2 | ✅ | **快赢·formatQuantity**（§G1，规则 #17）：按 `precision_abs` 定有效位数的统一格式化工具 + design-lint 新规则（新代码禁硬编码 toFixed） | Sonnet | 无（可先行） |

# Wave 1 · 可信数据底座 + 数据工厂（预估 22–27 人天）

**目标**：每个数字知道自己是什么、从哪来、可不可信；数据工厂成为全战线测试基线。
**验收组**：TC-DATA-001/002/004、TC-SEM-001/002/003/005、TC-DQ-001/002/003、TC-RUNTIME-002（自 Wave 0 挪入）。

| # | 状态 | 任务 | 负责 | 依赖 |
|---|------|------|------|------|
| DF1 🔴 | ✅ | （Fable 架构已交付 → [DF1_数据工厂架构.md](DF1_数据工厂架构.md)；Opus 4.8 已实现，见文末完成记录）**数据工厂·机理层**：图谱驱动生成器——输入任意图谱组态+机理关联式绑定，输出**标准离线文件**（DCS 样式 CSV + 交接模板包格式 xlsx + 化验/价格文件），从导入门喂入做全链黑盒测试；每批次带已知真值清单（端到端强断言用）。**禁写死针状焦拓扑** | 🔴 Fable 架构 + ⚠ 实现 | 无（**与 Wave 0 并行开跑**） |
| DF2 ⚠ | ✅ | **数据工厂·缺陷注入层**：病理清单逐项实现（传感器卡死/漂移、化验时滞抖动、批号断链与一对多、时钟偏差、导出断段、人工补录整数化、原料切换突变、非典型工况）+ 每病理对应一条质量门/例外队列测试断言 | ⚠ | DF1 |
| DF3 | ✅ | **数据工厂·版本化**：数据集版本号 + SHA-256 固定；各 Wave 验收数据集登记；拓扑变异测试工装（加减设备/改循环/换周期结构 → 全流程跑通断言，"任意合法组态跑通"=系统完善的定义） | Sonnet | DF1 |
| V45 | ⬜ | **v45 合包迁移**：字典 9 列 + 血缘 3 表 + 质量 2 表（DDL=DB 清单 §4.1/§6/§7，含 FILE/MANUAL 来源 CHECK 约束） | 主力 | 无 |
| B1 | ⬜ | **四正交维度贯穿**：IndustrialDataPoint 类型 + value_kind/acquisition_source/verification_status/quality_grade 落库与展示；PRODUCTION 下 ASSUMED/BLOCKED 拦截接线（补 A1 留口，TC-RUNTIME-002 在此验收） | 主力 | V45、A1 |
| B3 ⚠ | ⬜ | **TaskContextBuilder 强制带来源**：六层包字段携带来源/性质/核验/等级/变换历史；生产模式缺源 Blocked、研发模式标 Unknown；**ML 六层包契约不得破**（全局裁定 8） | ⚠ | B1 |
| C1 | ⬜ | **data-provenance-service**：recordOrigin/recordTransformation/recordConsumption/traceBack/traceForward；粒度按全局裁定 4 | 主力 | V45 |
| C2 | ⬜ | **统一证据抽屉组件 + 血缘抽屉**（E7 组件首件）：点任意数据→右抽屉→原始来源/变换/时间/操作人/被谁消费；任务编辑器/决策/经济三处接入 | Sonnet | C1 |
| D1 | ⬜ | **变量语义管理**：字典编辑器扩展（variable_type/variable_role/可操纵/ML 准入/经济准入/normal_range/max_step_change）；图谱节点指标编辑器只读摘要（不复制元数据）；MV 角色是 Wave 4 优化门前提 | Sonnet | V45 |
| E1 🔴 | 🔄 | （Fable 类型设计已交付 → [E1_量纲内核类型设计.md](E1_量纲内核类型设计.md)，待 ⚠ 实现）**量纲内核**：industrial-quantity-service（复用 units/unit_conversions/field_type_dimensions，禁平行表）+ **TS branded Quantity 类型**（跃迁书 §A1，编译期量纲安全）+ property-based 测试（fast-check：往返恒等/路径无关/跨量纲必抛） | 🔴 Fable 类型设计 + ⚠ 实现 | 无 |
| E2 | ⬜ | **经济量纲门 + 删归零**：`t×元/t` 类合法、`℃×元/kWh` 类阻断；在既有 `draft_incomplete`/正式快照门基础上把"该行按 0"升级为 `ECON_CALC_BLOCKED` + 缺失字段/修复建议清单（E-03 是收紧不是重建，见可行性报告） | 主力 | E1 |
| H1 ⚠ | ⬜ | **data-quality-gate-service**：完整性/时间一致/范围/变化率/仪表质量码/校准/单位/物料平衡八维 + **确定性探测器**（§D2：flatline/量化分辨率/MAD 突跳/缺失模式）→ 评级 A–D；用 DF2 病理数据逐项断言 | ⚠ | V45、DF2 |
| H2 | ⬜ | **训练准入 + 质量看板**：A 放行/B 专家批准留痕/C 禁正式训练/D 全禁；看板（完整率/异常点/失效仪表/缺失化验/批次等级分布） | Sonnet | H1 |
| G5c | ⬜ | **三层披露组件**（规则 #16）：L1 结论行 / L2 六格证据卡 / L3 抽屉的通用组件，先在决策中心一处落地立样板 | Sonnet | C2 |

# Wave 2 · 离线批次事实链（预估 22–26 人天）

**目标**：文件拖进来→例外处理→批次确认→一键建任务；原料—过程—产品可按批次复核。
**验收组**：TC-BATCH-001/002/003、TC-TIME-001/002、TC-BAL-001/002/003、TC-PERF-003。

| # | 状态 | 任务 | 负责 | 依赖 |
|---|------|------|------|------|
| G1 | ⬜ | **文件适配器统一**：parseLocalFile/validateSchema/mapFields/extractTimeRange/getImportedQuality 五签名收口 CSV/Excel/JSON 三适配器；一切导入走 `historian_import_batches` 回执（SHA-256/导入人/范围/行数/状态）；来源声明字段（source_declared_by/at）收取 | 主力 | 无 |
| G2t | ⬜ | **工厂时间语义**（跃迁书 §G2）：工厂日历（生产日边界/班次/检修期）配置 + `operation_cycles` 升格为时间坐标系（周期相对时间轴）；对齐一律以生产日/周期时间为坐标 | ⚠ | v46 |
| G2 | ⬜ | **LIMS 化验文件适配器**：样品号/采样时间/检测时间/审核状态/方法号保留 | 主力 | G1 |
| G3 | ⬜ | **MES/ERP 导出适配器**：原料批次/采购价/产量/结算价四类文件 | 主力 | G1 |
| G4 ⚠ | ⬜ | **batch-alignment-service**：过程时间窗×原料批×化验时滞×产品批对齐；输出带置信度的批次组装建议；歧义进例外队列（TC-TIME-002 拒绝强行匹配） | ⚠ | G2t、F1 |
| G5p | ⬜ | **导入流水线 UI**（跃迁书 §E6）：`文件→识别→映射→质量检查→稳态/对齐→批次就绪`传送带 + 例外队列（承接 H1 输出，一队两用）+ 模板指纹自动识别（复用 V5-8 映射模板与 `historian_unmapped_rows` 补跑机制）；七 Tab 降专家工具 | 主力 + Sonnet | G1–G3、H1 |
| G7 | ⬜ | **交接模板系统内生成**（G-06）：从 field_dictionary 动态生成 10 张模板 xlsx（以 docs/V6.0/交接模板包 v1 为基线）+ 表头签名识别零映射导入 | Sonnet | G1 |
| F1 | ⬜ | **v46 合包迁移**：批次最小集 4 表 + analysis_tasks 4 列 + 既有对象归宿列 + 协调 2 表 + 工厂日历表（DDL=DB 清单 §5.1–5.4/§8 + 本清单裁定） | 主力 | 无 |
| F2 ⚠ | ⬜ | **batch-lineage-service + 批次组装台**：对齐建议→批次卡（原料批+工艺窗+化验+产量+置信度）→确认成批；质量等级自动评（H1） | ⚠ | F1、G4 |
| F3 | ⬜ | **任务绑定批次 + 一键建任务**：PRODUCTION 强制绑批次（TC-BATCH-002）；选批次→六层上下文自动生成（TC-BATCH-003）；任务数据编辑器转"核对+例外修正"角色（自动灌入值带来源徽标/等级，人工改动强制 MANUAL+核验+审计） | 主力 | F2、B3 |
| F4 | ⬜ | **既有批次对象归宿**（可行性报告风险 5 裁定）：`batch_lineage_events` 补 batch_id 关联新主线作事件流水；`golden_batches` 绑 production_batch_id；两者不废弃、不双写 | Sonnet | F1 |
| I1 🔴⚠ | 🔄 | （Fable 数学规格+验算例已交付 → [I1_数据协调数学规格.md](I1_数据协调数学规格.md)，待 ⚠ 实现，实现仍依赖 F1/E1）**数据协调四件套**（跃迁书 §A2）：WLS 矩阵协调（Σ 从 precision_abs 构造）+ χ² 总体检验 + 测点级 Measurement Test/序贯剔除 + GUM 不确定度传播；Python 引擎（numpy，走 ml_server 新 engine）；**Fable 出数学规格并验算例** | 🔴 数学规格 + ⚠ 实现 | F1、E1 |
| I2 | ⬜ | **装置平衡配置 + 训练前检查**：输入/输出/库存/损耗/允许偏差按装置配置；超限批次不得入 A 级训练池 | Sonnet | I1 |
| A3s ⚠ | ⬜ | **稳态检测升级**（跃迁书 §A3）：detectSteadyWindows 内换 Cao–Rhinehart R 统计量（免调参）+ PELT 工况分段（供 Wave 4 Mondrian 分组）；表结构不动、stats_json 带方法标识；随导入自动跑、候选窗进例外队列 | ⚠ | 无 |
| D1p ⚠ | ⬜ | **Parquet + DuckDB 时序底座**（跃迁书 §D1）：导入同步落 Parquet（按 import_batch 分文件、文件名含 SHA-256）；DuckDB 只读 attach 做聚合分析；uPlot + M4 降采样时序渲染 | ⚠ | G1 |
| E5a | ⬜ | **图谱·数据叠加层**（跃迁书 §E5.3）：批次叠加（节点显实测均值、按偏离黄金批次/质量等级着色）+ 物料平衡 Sankey 叠加（边宽∝流量、边色=协调残差）+ MV/CV/QV 角色徽标 | Sonnet | F2、I1、D1（Wave 1） |

# Wave 3 · 确定性经济闭环（预估 8–10 人天）

**目标**：任意金额可反查数量、单价、单位、公式、来源；三账不混。
**验收组**：TC-ECON-001/002/003/004。

| # | 状态 | 任务 | 负责 | 依赖 |
|---|------|------|------|------|
| J1 | ⬜ | **v47 合包迁移**：conversion_formulas + 经济运行/明细/批次结果表（DDL=DB 清单 §4.3/§9） | 主力 | F1 |
| J2 | ⬜ | **三账分离 + 批次核算（瘦身版）**：ACTUAL/ESTIMATED/SCENARIO 强制标记、UI 与库双区分；批次实际核算按**规则 #15 最小科目**（主原料成本+主要能耗+主产品收入，边际贡献可复算+缺项显式声明即验收，不追八项全算） | 主力 | J1、E2 |
| J3 | ⬜ | **经济追溯 + 转换公式注册**：每行成本可下钻（数量血缘/单价来源/公式/账套快照 SHA-256）；conversion_formulas 走既有 AST 解析器（全局裁定 3）、生产模式只用 Approved 公式 | 主力 | J1、C1 |
| J4 | ⬜ | **最高采购价反推**：Break-even Purchase Price + 目标利润率（可重复：TC-ECON-004） | Sonnet | J2 |
| J5 | ⬜ | **经济 golden file 复算测试**（跃迁书 §E3）：快照回放复算一致性自动化 | Sonnet | J2 |

# Wave 4 · 模型资格与正式证据门（预估 22–26 人天）

**目标**：模型会拒绝、建议有证据；未经资格、超域、证据不足只能降级或阻断。
**验收组**：TC-MODEL-001~006、TC-OOD-001~003、TC-REC-001~003、TC-EVID-001~004、TC-LLM-001~004、TC-AUDIT-001~003。

| # | 状态 | 任务 | 负责 | 依赖 |
|---|------|------|------|------|
| K1 | ⬜ | **v48 合包迁移**：资格 3 表 + production_evidence_snapshots + 配置变更集表（DDL=DB 清单 §10/§13 + G3c 设计） | 主力 | 无 |
| K2 ⚠ | ⬜ | **model-qualification-service**：数据资格/时间外/批次外/OOD/工程精度/Shadow 六门 + **Data Readiness Gate**（真实批次/时间跨度/原料工况覆盖/标签未达预声明门槛 → 最多 validated，engineering_complete 与 evidence_complete 分开记账）；TC-MODEL-006 三场景全过 | ⚠ | K1 |
| K3 | ⬜ | **模型门 + 晋级流水线 UI**：approved/active 且 Qualified 才进正式链；模型治理页按 E7 流水线渲染 11 关卡（红门点开见缺失证据、可一键发起验证）。**⚑ 绑定裁定（2026-07-24）**：`window.api.modelRegistry.*`（Q1 建的 `ml_model_registry`/`training_run_evidence` 后端）自 Q3 删 DOE 中心后**零渲染层消费者**——此页即其唯一归宿，K3 必须把它作为模型治理页数据源接入（模型注册表列表/active 版本/晋级发起），**不得另建 Wave 0 临时列表**（Rule 2）；接入前该后端非死代码（整个 ML 训练飞轮在写这张表），只是暂无视图 | 主力 + Sonnet UI | K2 |
| K4 ⚠ | ⬜ | **模型卡三联 + Williams 图**（跃迁书 §B5/§B2）：Skill Score（对朴素基线）/ 区间覆盖率校准图（逐工况）/ 误差比工艺允许偏差；Williams 图（杠杆 vs 标准化残差）进模型卡与推理结果页 | ⚠ ml 端 + Sonnet 图 | K2 |
| L1 ⚠ | ⬜ | **OOD 三级 + AD 三重奏**（跃迁书 §B2）：IN_DOMAIN/NEAR_BOUNDARY/OUT_OF_DOMAIN；SIMCA（已有）+ 杠杆 h>3p/n + kNN 距离三重判据；OUT 阻断正式建议、只出"线下 DOE/小试/专家复核"提示（无实验中心入口，TC-OOD-003） | ⚠ ml 端 | 无 |
| B1c ⚠ | ⬜ | **CQR + Mondrian 分组校准**（跃迁书 §B1）：分位数模型与 conformal 合并为 CQR；按 A3s 工况分组各自保证覆盖率 | ⚠ ml 端 | A3s |
| O1 | ⬜ | **LLM 权限收紧**：输出四分类（EXPLANATION/HYPOTHESIS/SUMMARY/REPORT）+ 自造数值检测标记（启发式+不入事实层，脱敏 restore 白名单为底座）+ AI Hypothesis 强制标记 + 未配置/断网/超时不阻断核心闭环复验（TC-LLM-004） | 主力 | 无 |
| N1 🔴 | ⬜ | **production-evidence-gate-service**：数据等级/模型资格/OOD/规则/安全边界/MV/经济状态七项联判 → Qualified/Conditional/Experimental/Blocked 四态；Blocked 不出建议不可提审批、原因清单化；快照入 production_evidence_snapshots。**Fable 出联判规格**，实现交主力 | 🔴 规格 + 主力实现 | K2、L1、J2、H1、D1（角色） |
| N2 | ⬜ | **证据链 UI + 管理层视图**：Why-This-Recommendation 六格证据卡（三层披露 L2）+ **分级可见性**（管理层角色只见等级/状态/误差%/覆盖率，无原始工艺值——老板本人是第一个用户）；MV 过滤（优化器返回非 MV 一律过滤，TC-REC-001）+ max_step_change 裁剪记录（TC-REC-003） | Sonnet | N1、G5c |
| G3c 🔴⚠ | ⬜ | **配置变更集**（跃迁书 §G3）：规则/极值/分级/账套修改走 草稿→diff→影响面预览→版本化生效；极值与分级加双人复核（发起≠批准）；分析快照记录配置版本（与 decision_run_manifests 闭环）。**Fable 出变更集模型设计** | 🔴 设计 + ⚠ 实现 | K1 |
| C2b ⚠ | ⬜ | **约束 BO + 区间校核**（跃迁书 §C2）：constrained EI 把硬极值/max_step_change/机理式编进采集函数；建议值过机理式区间算术校核后才放行 | ⚠ ml 端 | K2、N1 |

# Wave 5 · 结果回录与价值证明（预估 16–19 人天）

**目标**：预测—建议—系统外执行—回录—复盘全链可运转；试点就绪包交付。证据账保持"待完成"（制度性，非工程缺口）。
**验收组**：TC-PA-001~003、TC-EFF-001~003、TC-TRAIN-001~003、TC-PILOT-001（工装就绪）。

| # | 状态 | 任务 | 负责 | 依赖 |
|---|------|------|------|------|
| M1 | ⬜ | **v49 合包迁移 + prediction-observation-service**：预测绑定模型版本/批次，实际值回录后自动算 error/error_percent、区间覆盖统计 | 主力 | F1 |
| M2 | ⬜ | **recommendation-effectiveness-service + 反馈与验证页**：Before/Recommended/Approved/Executed/Observed 五值分离（TC-EFF-001）、兑现率、副作用记录（不得只标"成功"）；反馈只进 model_training_candidates 不自动训练（TC-TRAIN-001/002） | 主力 + Sonnet UI | M1 |
| C4s ⚠ | ⬜ | **相似批次升级**（跃迁书 §C4）：SHAP 重要性加权马氏距离 + DTW 轨迹形状；试点问题一的第一印象 | ⚠ ml 端 | 无 |
| C3a ⚠ | ⬜ | **收益因果归因**（跃迁书 §C3）：actual_benefit 用配对相似批次对照（协变量平衡度报告），弃"执行后−执行前"朴素差分 | ⚠ | M2、C4s |
| C1r ⚠ | ⬜ | **风险—收益前沿**（跃迁书 §C1）：CVaR 进优化目标；建议卡展示期望收益+最差 5% 情形；前沿图（E2 专业图） | ⚠ ml 端 + Sonnet 图 | B1c |
| B3h ⚠ | ⬜ | **分层贝叶斯对照模型**（跃迁书 §B3）：批次随机效应，批间/批内方差分解；与主模型分歧→自动降级 Conditional | ⚠ ml 端 | K2 |
| G4r | ⬜ | **报告即证据**（跃迁书 §G4）：正式报告尾页自动附证据页（文件 SHA-256 清单/模型版本资格/规则与配置版本/快照哈希）+ 系统内报告验证入口 | 主力 | N1 |
| G6a | ⬜ | **案例自动沉淀**（跃迁书 §G6 试点期唯一回路）：走完闭环的批次自动生成结构化案例（工况指纹+决策+结果+偏差）入相似检索语料 | 主力 | M2 |
| P1 🔴 | ⬜ | **试点就绪包**：历史盲测工装（隐藏结果→预测→解锁比对→自动出盲测报告，TC-PILOT-001）+ Offline Shadow 按序导入工装 + **《60 天上线手册》v1**（从第一份 DCS 文件到第一次闭环复盘的逐日剧本，对应就绪度卡与流水线）。**Fable 定手册骨架与盲测报告规格** | 🔴 规格 + 主力实现 | 全 Wave |

# 横切任务（随波次穿插，不单独成 Wave）

| # | 状态 | 任务 | 负责 | 节奏 |
|---|------|------|------|------|
| X1 | ⬜ | **渲染层 TS 化**（跃迁书 §E1 B 档先行）：新页面与被 V6.0 触碰的页面用 TS（Vite 编译）；**A 档（+标准 Web Components/Lit）待老板签字修订规则 #3 后升级**——本清单唯一待决策项 | 主力/Sonnet | 随各 Wave |
| X2 | ⬜ | **性质与蜕变测试**（§E3）：fast-check 用于量纲/换算/协调（随 E1/I1）；ML 管线蜕变测试（单位缩放等比、单调一致，随 Wave 4）；训练环境指纹（requirements lock hash）入模型证据 | 随属主任务 | 随各 Wave |
| X3 | ⬜ | **状态色 token 化**：Qualified/Conditional/Experimental/Blocked 四态唯一颜色+图形编码（design tokens + design-lint 防回潮） | Sonnet | Wave 4 前落地 |
| X4 | ⬜ | **KPI 实测**：每 Wave 验收时在数据工厂标准场景实测"完成一次闭环所需分钟数 + 求助次数"，写进验收记录（老板裁定的核心 KPI） | 各 Wave 验收人 | 每 Wave |

---

## 执行顺序

```
并行开跑：Q1（Fable 设计→主力实现）｜ DF1（Fable 架构→⚠实现）｜ Q6 / QW1 / QW2（先行快赢）
Wave 0：Q1 → Q2 → Q3(+E4a 同步) → Q4 → Q5 ｜ A1 → A2 ｜ 验收门 TC-RUNTIME/TC-SAFE
Wave 1：V45 → B1 → B3 ｜ C1 → C2 → G5c ｜ D1 ｜ E1 → E2 ｜ DF2 → H1 → H2 ｜ DF3
Wave 2：F1 → (G2t、F4) ｜ G1 → G2/G3/G7 → G5p ｜ G4 → F2 → F3 ｜ I1 → I2 ｜ A3s、D1p、E5a 穿插
Wave 3：J1 → J2 → J3 → J4/J5
Wave 4：K1 → K2 → K3/K4 ｜ L1、B1c、O1 并行 ｜ N1 → N2 ｜ G3c、C2b
Wave 5：M1 → M2 → C3a/G6a ｜ C4s、C1r、B3h、G4r 并行 ｜ P1 收官
```

**改码互斥**：凡动 run-tests.js 尾部或 VERSIONED_MIGRATIONS 的任务（各 Wave 的迁移任务 + 测试段落地）严格串行；只读设计/报告类随时并行。
**预估总量**：104–125 人天（六 Wave + 横切）。数据工厂（DF1–DF3）最优先——它是所有后续 Wave 的验收基线。

## Definition of Done（每任务）

1. `npm run verify` 全绿；2. 新测试段落地（或登记待测试追踪表）；3. 生产模式异常路径有测试；4. 涉 UI 过 UX 五公约 + 三层披露 + 三模式归属；5. 涉迁移过四路径升级测试；6. i18n 即时翻译；7. 本文件状态更新 + 文末完成记录；8. 涉及"验证/证据"表述的，严守工程账/证据账两本账话术。

## 完成记录

（完工后逐条追加：日期 ｜ 任务号 ｜ 负责模型 ｜ 一句话结果 ｜ 测试基线变化）

- 2026-07-23 ｜ Q1（实现）｜ Opus 4.8 ｜ v42 训练解耦迁移落地：新建 `model_training_candidates`/`model_training_runs` 两表 + 逐行核对（process_code/dataset_sha256/training_run_id/model_version 同侧/快照哈希重算/validated+succeeded 合一）迁移被 `ml_model_registry` 引用的收据 + 重建 `ml_model_registry`（`training_job_id`→`training_run_evidence_id`，保 id 护 `ml_model_cards` 外键，前后 `foreign_key_check` 均 0）；`model-registry-service` 改 `verifyRun` 读新表；experiment-service 训练完成物化训练候选/证据（薄壳，Q3 退役）；LATEST_PACK_ARTIFACTS 登记 v42 反向脚本 + 新增 SQ1 四路径段（反向/升级/中途失败回滚 + 证据连续性 + 孤儿 job 不迁）。**偏离设计 1 处**：Fable 裁定的 `legacy_alter_table 改名法`经实测不能阻止 SQLite RENAME 改写子表外键（该 PRAGMA 仅管 trigger/view），改为父+叶子子表 `ml_model_cards` 一并重建（保 id）以保外键干净锚定 ｜ 测试基线 945/0/21 → **955/0/21**（+10 全通过；tsc 0 + i18n/design-lint/offline-guard/secret-scan/inline-handler/empty-catch/ipc-gate 均绿）
- 2026-07-22 ｜ Q1（设计部分）｜ Fable 5 ｜ v42 迁移设计定稿：对 DB 清单 §10.0 作三处裁定修正（model_training_runs 扩列保证据哈希可重算、registry 重建逐行保 id 护 ml_model_cards 外键、legacy_alter_table 改名法解决事务内 FK 重建）+ 同包代码改造清单 + 四路径/证据连续性测试要求 + 给 Q4 的两条前置裁定；实现待主力模型领取 ｜ 无代码改动
- 2026-07-22 ｜ DF1（架构部分）｜ Fable 5 ｜ 数据工厂七级流水线架构定稿（tools/data-factory、黑盒正门喂入、确定性铁律、TruthLedger 真值账、DF2/DF3 扩展点预留、AST 白名单复用、极简三节点场景作防写死验收）；实现待 ⚠ 级模型领取 ｜ 无代码改动
- 2026-07-22 ｜ E1（类型设计部分）｜ Fable 5 ｜ branded Quantity 类型设计定稿（unique symbol + phantom 量纲双 brand、构造即归一、Temperature/TemperatureDelta 分立、CUR 伪量纲、assertDim 唯一窄化口、fast-check 五组性质、design-lint 两条防回潮）；实现待 ⚠ 级模型领取 ｜ 无代码改动
- 2026-07-22 ｜ I1（数学规格部分）｜ Fable 5 ｜ 数据协调四件套规格定稿（WLS 闭式解/χ² 总体检验/Measurement Test+Šidák 序贯剔除/GUM 传播；σ 唯一来源=precision_abs/√3；线性范围裁定；可观测性预检；单约束无定位力诚实性条款；三流股验算例已 numpy 复核）；实现待 ⚠ 级模型领取 ｜ 无代码改动
- 2026-07-23 ｜ Q6 ｜ Sonnet 4.6 ｜ 新增 `scripts/offline-guard.js`（依赖名黑名单 + src/ 源码 import 黑名单 + 工业系统专名/网络语境共现检测，白名单=用户配置大模型 API + 127.0.0.1:17765 本机 ML），接入 `npm run verify`（secret-scan 之后）并暴露独立 `npm run offline:guard`；`test/run-tests.js` 新增 SQ6 三段（干净基线放行 / modbus-serial 变异注入必拦截 / verify 挂载断言）｜ 测试基线由（改动前）926/0/21 → **929/0/21**（+3 全通过，0 失败）
- 2026-07-23 ｜ DF1 ｜ Opus 4.8 ｜ 数据工厂·机理层落地 `src/tools/data-factory/`（七级流水线：TopologyModel/CycleScheduler/BatchComposer/MechanismEngine/DefectInjector[pass-through]/Emitters/Manifest+TruthLedger）：图谱驱动生成器，从 `.cgpack`（needle-coke，真实针状焦包）或内联组态导出 JSON（极简三节点）产出标准离线文件（DCS 宽表 CSV + 交接模板包 10 张 xlsx + 化验/价格 xlsx），逐文件 SHA-256 + TruthLedger 真值账（收率/守恒残差/血缘树/质量真值）；确定性铁律（mulberry32 + UTC 墙钟，同 seed 逐字节一致，实测通过）；守恒层精确闭合（残差 0，闭合流股吸收余量）；机理式**复用 V5.3 AST 白名单求值器**——为此把纯核心抽出 `src/services/expression-ast.ts`（无 DB 依赖，expression-rule-service 原样 re-export，零调用点改动）；黑盒正门喂入历史导入网关映射覆盖率 100% 实测通过；`npm run df:gen` CLI + electron-builder 排除 `dist/tools`（不进安装包）。**待上级裁定 1 点**：为满足「随主工程 tsc + 不进安装包」的健壮性，落地路径取 `src/tools/data-factory/`（主 tsc 直接编译、门禁自动覆盖）而非顶层 `tools/`；DF2/DF3 扩展点（DefectInjector 接口 + 数据集版本化）已预留 ｜ 测试基线 937/0/21 → **945/0/21**（新增 SDF1 八段全通过：生成/确定性/守恒/任意组态/AST白盒/血缘/黑盒导入/DF1护栏）；tsc 零错误、i18n:check/design:lint/offline:guard/secret-scan/各 census/docs-truth 均绿
- 2026-07-23 ｜ QW2 ｜ Sonnet 4.6 ｜ 交付 `formatQuantity(field_code, value)` 双实现——主进程/服务层 `src/services/quantity-format.ts`（同步查 `graphRepository.getField`，precision_abs→小数位=`ceil(-log10(a))`，缺失退化 fallbackDecimals=2，支持 `uncertainty` 附加 ±）+ 渲染层镜像 `src/renderer/format-quantity.js`（`window.formatQuantity`，懒加载 `dict.listFields()` 并缓存，未就位时先兜底位数不阻塞渲染），已挂入 `index.html`；design-lint 新增 `toFixedLiteralByFile` 规则（硬编码 `.toFixed(数字字面量)` census，按 pages/*.js+app.js 文件基线只降不升，登记当日存量 136 处不误伤，仅新增回潮才挡）；`test/run-tests.js` 新增 SQW2 八段（小数位换算/缺失退化/占位符/±不确定度/按 field_code 同步查字典/未登记兜底）｜ 测试基线由 929/0/21 → **937/0/21**（+8 全通过，0 失败）；`npx tsc`/design-lint/i18n:check 均绿
- 2026-07-23 ｜ Q1（Fable 评审）｜ Fable 5 ｜ v42 迁移 diff 评审**通过**：逐项核对迁移全序/两表 DDL/registry 重建保 id/包尾断言与设计一致；v34/v35 DDL 逐列比对确认 `INSERT…SELECT *` 回填安全；staging.status 与候选表 CHECK 同域无违例；证据哈希 canonical 零改动。**批准偏离**：legacy_alter_table 前提实测不成立，父+叶子子表一并重建手法等价达成设计目标，已在 Q1_v42迁移设计.md §0 裁定 3 记入勘误（Q4/v43 重建带子表父表照此办理，勿再依赖 legacy_alter_table）。**评审修复 1 处**：设计要求 model_version 值相等核对，原实现只查单侧 NULL（值漂移不拦），已改 strict 全等（db-migrations.ts）并复跑全量回归 ｜ 测试基线 **955/0/21** 不变（tsc 0）
- 2026-07-23 ｜ Q2 ｜ Sonnet 4.6 ｜ scaleup 解耦：`scaleup-service.ts` 放大项目删除处置的 `experiments` COUNT 改为不依赖 `experiment_records`——用 `scaleup_runs.actual_json` 有值计数（即该项目下已回录实测的推演数），语义等价（有事实证据不可物理删除），evidence 字段同步改名 `verified_runs`；`referential-integrity-service.ts` 摘除全部 experiment/doe 关系声明（`doe_runs.campaign_id→doe_campaigns.id` 及 6 条 experiment_* 关系共 19 条），`scanManifests` 摘除 `doe_run` 映射，为 Q4/v43 删表清路（保留 hazop/scaleup/manifest 等无关声明） ｜ 测试基线 **955/0/21** 不变（tsc 0，i18n:check/design:lint 均绿）
- 2026-07-23 ｜ Q3 ｜ Opus 4.8 ｜ **DOE/HAZOP/MOC/实验四中心代码退役**（TC-SAFE-003 零残留）。**删文件 13**：`src/main/ipc/{doe,hazop,moc,experiment}.ts`、`src/services/{doe,hazop,moc,experiment}-service.ts`、`src/renderer/pages/{page-doe-center,page-safety-center,doe-api,doe-state,doe-view}.js`（同删对应 dist 陈留产物）。**改文件**：`ipc/index.ts`（4 注册摘除）、`preload.ts`（doe/experiment/hazop/moc 四命名空间摘除 + manifest.get 去 `doe_run`）、`ipc-capabilities.ts`（**只摘 5 个** `hazop.edit/moc.edit/doe.edit/experiment.edit/experiment.train`——HIGH_RISK_OPS+OP_TTL_OVERRIDES+doe:* 策略；其余高危门禁全保留）、`license-service.ts`（去 `'doe'` 功能键）、`referential-integrity-service.ts`（摘 hazop_rows→hazop_studies 关系）、`entity-access-guard.ts`（摘 doe_campaign/doe_run 解析器+manifest 分支）、`run-manifest{.ts,-service.ts}`（ManifestEntityType 去 doe_run）、`system.ts`（报告实体解析摘 doe/experiment/hazop/moc）、`dashboard.ts`（sceneSummary 去 experiments/safety 两域）、`db-seeds-demo.ts`+`demo-data-service.ts`（DOE/HAZOP/MOC 演示种子/清理/计数移除）、`app.js`（页标题/副标题/PAGE_FEATURE_KEYS/renderCurrentPage case + **白屏兜底**）、`index.html`（2 nav + 2 page 容器 + 5 script 标签）、`page-dashboard.js`（实验/安全场景 Tab+卡+详情渲染+放大↔实验互链全摘）、`page-scaleup-center.js`（scaleup→DOE 接力 + 内嵌「关联实验记录」抽屉整体摘除）、`onboarding-wizard.js`/`page-settings.js`（演示文案去 DOE/HAZOP）、`en.js`（退役词条清理 + 3 新键）。**白屏兜底**：`switchPage` 首行加「容器不存在→toast+回驾驶舱」硬兜底 + `gwSafePageRestore.isSafe` 加 `document.getElementById` 校验，覆盖登录恢复/互链/直达所有路径，本地偏好残留 `page-doe-center`/`page-safety-center` 安全回落不白屏。**SOP 保留**（sop_documents/案例复盘/知识库 HAZOP 文档类目未动）。run-tests.js 因引用已删产物崩溃/失败的 6 处最小 skip/改写（SMT5×5、C3-5、ipc/doe license、SMX3-3/4、S103-2、S2-7 去 doe 段），标注清账归 Q5。**待上级裁定 3 点**：①`scaleup:recordActuals` 的 `source_measurement_id` 仍走 `assertEntityAccess('measurement')`→实验表，`entity-access-guard` 的 experiment/measurement 解析器与该耦合一并保留（未随 doe 一起摘），Q4 删表前需先决定此 scaleup↔experiment 耦合去留；②`ml:exportExperimentPlanCsv`（ml 命名空间的实验计划 CSV 导出，纯函数、不碰实验表）判定为 ML 自有能力予以**保留**（非 doe:*/experiment:* 产品接口）；③`db-migrations.ts` 的 `POST_MIGRATION_SENTINEL_TABLES` 仍含 moc_requests/doe_campaigns/experiment_records（Q3 不删表，哨兵仍应通过），须由 Q4/v43 删表时同步摘除。en.js 深层页体词条（源自已删页）尚存少量孤儿（i18n:check 不拦孤儿、门禁全绿），建议并入 Q5 清账 ｜ 测试基线 **955/0/21 → 911/0/60**（0 失败；四中心 guarded 段随服务删除自动跳过 + 上述显式 skip，通过数降/跳过升属退役预期；tsc 0、run-tests.js/i18n:check/design:lint 三门全绿。⚠ 完整 `npm run verify` 链另跑的外部 v57-s2e-doe/s2f-experiment/m1/m2、ipc-contract(doe-persistence) 等**按功能拆分的独立测试文件**引用已删 IPC 会失败——属 Q5「测试清账」范围，非本 Q3 完工门）
- 2026-07-23 ｜ Q3 后·协调者裁定（Fable 5，供 Q4/Q5 遵循）｜ Q3 暴露 3 个跨任务耦合点，逐一裁决：**①【给 Q4，删表前置·阻断级】scaleup↔experiment 测量耦合**：`scaleup-service.ts` 的 `source_type='experiment_measurement'` 分支 + `ipc/scaleup.ts:493` `assertEntityAccess('measurement')` 仍活着解析实验表；Q4 删 `experiment_*` 表**之前必须先**退役 scaleup 该分支——改为只保留 `manual_entry` + `task 产品结果`口径（`ipc/scaleup.ts:505` 已有 to 级任务产品结果候选值路径），并同步摘除 entity-access-guard 中 measurement 解析器对实验表的依赖；否则回录实测带 measurement_id 时删表后 `no such table`。**②【给 Q4】哨兵表摘除**：`POST_MIGRATION_SENTINEL_TABLES`（db-migrations.ts:1357）仍含 `moc_requests/doe_campaigns/experiment_records`，v43 删表时同步从该数组摘除，否则 verifyPostMigration 硬停（Q1 设计 §4 已预告）。**③【给 Q5】en.js 孤儿词条 + 外部独立测试文件清账**：Q3 已清确定性块，剩余通用词孤儿 + `test/v57-s2e-doe/s2f-experiment/m1/m2`、ipc-contract doe-persistence 等 require 已删 IPC 的外部测试文件归 Q5 统一摘除/改写——**在 Q5 完成前 `npm run verify` 全链不会全绿属计划接受的中间态**（Q3 内部 run-tests.js 门 = build+run-tests.js+i18n+design 已全绿）。裁定依据：list.md 执行序 Q3→Q4→Q5，测试清账集中在 Q5。
- 2026-07-23 ｜ Q4（实现）｜ Opus 4.8 ｜ **v43 非核心模块退役删表落地（待 Fable 评审）**。前置 A（scaleup↔experiment 解耦）：`scaleup-service.ts` recordActuals 删除 `experiment_measurement` 分支 + `source_measurement_id` 字段，`ScaleupActualEntry.source_type` 收窄为 `'manual_entry'`（task 产品结果口径经 getActualCandidates 带出、source_task_id 溯源保留，UI 早在 Q3 已只提供 manual_entry）；`ipc/scaleup.ts` 摘除 `source_measurement_id`→`assertEntityAccess('measurement')` 块；`entity-access-guard.ts` 摘除 experiment/measurement/experiment_candidate/training_staging_item/training_job 五个解析器 + `hasExperimentAssignment` + experiment_assignment 分支 + EntityRootKind/reason 去 experiment（training_session 培训会话无关，保留）；`ipc-capabilities.ts` IpcPolicy.entity 去 experiment。前置 B：`POST_MIGRATION_SENTINEL_TABLES` 摘除 moc_requests/doe_campaigns/experiment_records。v43 迁移（db-migrations.ts）：预检①待删对象清单（表+索引名，log 留痕）②fkBefore 仅记录（**偏离**：不硬断言=0，见下）③空表断言（14 表须 0 行 + experiment_training_jobs/training_staging_items 豁免"已被 model_training_runs.source_reference 引用"的迁移行，非豁免行→MigrationError 报表名+行数）；按子→父序 DROP 16 表（IF EXISTS，索引随表自动删）；收尾断言退役表零残留 + fkAfter===0。SQ4 新增 6 段全绿覆盖 TC-SAFE-005 五副本：①空库到 head 零残留②v42 空表→完整删除+SOP/users/核心数据不变③stray experiment_records→阻断+回滚不变④豁免面已迁移 job/staging→放行删表+model_training_runs 保留 ④b 真实 v41→v42→v43 升级链（v42 证据连续性 evidence_sha256 不变+cards JOIN+model_training_runs 迁移，v43 因 experiment 业务数据未清理而安全阻断停 v42，等价覆盖原 SQ1）⑤orphan job→阻断+升级前备份存在且可恢复。**SQ1 转 10 skip**（v43 删表后其"init 到 head 再插 experiment_* 表"构造 v42 前态的路径必然崩溃，覆盖并入 SQ4）。连带修复：S103-4 去 doe/hazop/moc 演示计数、SM3 哨兵测试改 whatif_runs、SM4 drill（migration-drill.js）hasMoc/hasDoe→retiredTablesGone+hasModelTrainingRuns、SM2 LATEST_PACK_ARTIFACTS 登记 v43 反向（V43_RECREATE_RETIRED_SQL 重建 16 表）｜ 测试基线 **911/0/60 → 907/0/70**（SQ1 10 pass→skip、SQ4 +6 pass；0 失败；tsc 0、i18n:check/design:lint/empty-catch/inline-handler/ipc-gate/test-exit-code/secret-scan/offline-guard 全绿）。**需 Fable 裁定 1 点**：任务书要求"事务提交前后 fk_check 均=0"，但 Q1 设计的空表豁免面（jobs/staging 保留迁移行、而其 FK 祖先 experiment_records 须 0 行）在真实带 FK 的 v42 库上**必然**产生 jobs/staging→experiment_records 的悬挂外键（fkBefore>0），强制 fkBefore===0 会误杀正要放行的已迁移场景——故实现改为 fkBefore 仅记录不阻断、fkAfter===0 硬断言（16 表连同相互外键一并删除、保留表对退役表零外键已核验，删净后必然=0）。若 Fable 坚持 fkBefore 也须=0，则空表豁免面需重新定义（如同时豁免 experiment_records 等祖先），请裁定。
- 2026-07-23 ｜ Q4（Fable 评审）｜ Fable 5 ｜ v43 删表迁移 diff 评审**通过**（未改代码，实现即达标）：①**fkAfter=0 命门核验**——grep 全库对 16 张退役表的 FK 引用，确认全部为退役表**内部互引**（experiment_records 内 linked_doe_*、experiment_feedback_candidates 内 experiment_id 等，随包一并删）或 v34 旧 DDL（v42 已重建掉），**无任何保留表活引退役表**，故 16 表全删后 fkAfter 必为 0，代理"零外键"核验属实；②前置 A 解耦充分——scaleup source_type 收窄为唯一 `'manual_entry'`、experiment_measurement 分支与 entity-guard 五解析器（experiment/measurement/candidate/staging/job）摘净、task 产品结果口径经 source_task_id 保溯源，tsc 0 编译干净、scaleup 回录功能未失效；③前置 B 哨兵数组三表摘净；④删除序子→父 16 表 + 空表断言豁免面 + SQ4 五副本覆盖 TC-SAFE-005 全部齐备。**批准偏离（fkBefore 由"断言=0"改"仅记录"）**：空表豁免面（jobs/staging 保留已迁移行、而其 FK 祖先 experiment_records 须 0 行）在真实带 FK 的 v42 库上必然使 fkBefore>0，强制=0 会误杀正要放行的已迁移场景；fkAfter===0 硬断言才是有意义不变量且已证安全——此为对规格"提交前后 fk_check"的忠实精化，非削弱（等同 Q1 的实施勘误性质，Q5 后可复核）。测试基线 **907/0/70**（SQ1→skip 并入 SQ4、SQ4 +6），Q4 评审闭环

- 2026-07-23 ｜ Q5（测试清账）｜ 主力（Opus）+ 协调者独立复核 ｜ **`npm run verify` 全链恢复全绿**（VERIFY_EXIT=0，代理 4 次整链 + 协调者独立抽验）；run-tests.js 新基线 **901/0/29**（原 907/0/70——四中心/experiment skip 段整段删除，剩 29 skip = ml_server 离线 + SQ1 已并入 SQ4 的 10 条，零四中心残留）。**决策规则**：experiment/doe/hazop/moc 测试文件与段落**摘除** + 从 package.json verify 链剪除；training(m1/m2)**改写至通用训练证据口径**(model_training_runs + model-registry-service.verifyRun)。**删除文件 10**：test/ 下 v57-s2e-doe-access、v57-s2f-experiment-access、v57-w1-w2-doe-persistence、v55-w5-moc-separation、v55-r4-experiment-feedback、v56-p5-initial-design、v55-e4-doe-experiment-static、v55-r3-doe-manifest-static、v56-p5-p8-ui-static、v57-m4-learning-ui。**训练改写 2**：m1-training-receipt（证「数据集验证收据≠已训练模型版本」，篡改/未验证一律 fail-closed 不铸版本）、m2-training-adapter（证「缺真实训练收据必须 fail-closed」）——原 experiment-service.validateTrainingJob 等承载功能已随 experiment-service 整体删除，唯一幸存承载点即 verifyRun。**外科手术**：t2-core-e2e（删 DOE/experiment 注册与断言段，M3 发布链改由直接构造 validated model_training_runs 证据驱动，核心三轨闭环原样保留，独立复跑通过）、s2d1-ingest（剪 MOC 留 lab/llm/sop）、s2c-system/manifest/dashboard（删 hazop/moc/doe 夹具与断言）、s2e-scaleup（回录改 manual_entry）、s1-entity-access-guard、a1-ipc-dto-contract、w1-w2-ipc-contract、v55-algorithm-contract、v56-r4-honest-econ-static、ui-smoke、t1-permission-matrix。**run-tests.js**：整段删 S92/S94/S95/S106/S108/S111/S112/S118/SMT5/SMW1 + 手术 SMC2 + 清 4 处 Q3 遗留 skip 存根。**package.json**：test:ipc-contract 去 electron doe-persistence 半、test:v57-s2e-access 去 doe 半、删 test:v57-s2f-access 与 test:v57-m4-learning-ui 脚本及 verify 引用。**待测试追踪表**：划去 R1-③/R1-④，O4 收敛为 econ/scaleup 两页。**协调者独立复核**（依「子代理守卫必须独立复核」教训）：①grep test/ 零残留死 require ✓ ②独立复跑 run-tests.js 得 901/0/29 与代理一致 ✓ ③独立复跑改动最激进的 t2-core-e2e EXIT=0 ✓ ④ipc-contract 降级点核实合理。**⚠ 协调者裁定·须知会（Q5 暴露的结构后果）**：Q3 删 page-doe-center.js 后，`modelRegistry.*` 发布闭环 IPC/服务仍在（Q1 verifyRun 等，M3/M6/T2 覆盖）**但已无 renderer 消费者**——ipc-contract-check 的 CRITICAL_RENDERER_CONTRACTS 已把 modelRegistry.* 降为 report-only（形状一致性仍由通用校验兜底），并留注释「模型发布 UI 迁新家后重新登记」。即**模型发布/审批/激活后端活着但当前 UI 不可达**，须由后续任务（E4a 侧栏重构或 Wave-1 发布 UI 迁址）重新接线，属计划接受的过渡态。**既有 flake（非 Q5 引入）**：run-tests.js 存在间歇性 electron 退出竞态（will-quit/process.exit 退出机械是原有代码），4 次整链 2 次在打印绿色汇总后卡进程退出；可另立 chip 用 app.exit(code) 硬退治理。

- 2026-07-24 ｜ A1（v44 运行模式）｜ 主力（Opus）+ 协调者独立复核并直接修迁移守卫 ｜ **`npm run verify` 全链绿**；新基线 **921/0/29**（原 901/0/29 + SA1 20 项）。**v44 迁移**：纯建表 `system_runtime_profiles`（DB 清单 §3.1 逐列原样）+ `idx_runtime_profile_one_active` 唯一部分索引；**零增列**（未给任何既有表加列，模型"测试来源"判定全部从 v42 既有证据列派生，守住全局裁定 5 不建平行真相源）；`POST_MIGRATION_SENTINEL_TABLES` 增登该表，`LATEST_PACK_ARTIFACTS[44]` 已登记 {drop, check}。**⚠ 协调者直接修复（迁移纪律真实性）**：代理原将建表 DDL 置于 `statements[]`、又在 `run()` 内做"前后 `foreign_key_check`"——但框架契约是 **`run` 在 `statements` 之后执行**（interface 注释明载），故 fkBefore 实测于 DDL 之后、与 fkAfter 恒等，该断言**结构上永不可能触发**，是以"满足全局裁定 2"之名写的装饰性空转。已按本文件既有成例（v3 的 `statements: []` + DDL 落 `run`）改造，使前后读数真实（纯零外键建表本不会引入违规，但迁移线纪律不得是摆设）；改后 tsc 0、SA1-15/16/17 v44 四路径全过。**Service**（`src/services/runtime-mode-service.ts`）：`getActiveMode/isProductionMode/switchMode/ensureRuntimeProfile/listRuntimeProfiles` + 三个守卫 `assertDemoSeedAllowed`/`assertModelPromotionAllowed`/`assertFormalRecommendationAllowed` + `classifyTrainingEvidence` + `RuntimeModeViolationError`。**A-01 五条规则本任务落地 ①③⑤**：①禁 demo seed → `database.ts:290`（PRODUCTION 整段跳过 `seedBuiltinNeedleCokeDemo`，平台级基准数据——单位换算/分子量/量纲/燃爆物性/通用规则——仍无条件补齐）+ `demo-data-service.ts:34` 手动入口断言，阻断均落审计 `PRODUCTION_DEMO_SEED_BLOCKED` 不静默；③禁测试模型晋级 → `model-registry-service.ts:247(approve)/268(activate)` 双点，判据=证据非 validated / `source_type='LEGACY_MIGRATED'`（退役实验中心迁来的历史收据）/ 数据集快照带演示合成标记；⑤禁降级出正式建议 → `external-model-call-service.ts:918`，位置在**最终请求体构造之前**（降级则连外发都不发），返回 `decision_allowed=false / PRODUCTION_PIPELINE_DEGRADED` 并置任务 ANALYSIS_FAILED。**②④ 显式推迟且留具名接线点**（service 文末 TODO）：②ASSUMED 拦截→Wave 1 B1 落 value_kind 后加 `assertNoAssumedValues`（TC-RUNTIME-002 已随 list.md 挪 Wave 1）；④未知来源数据进正式经济核算→依赖 v45 `data_lineage_records`，届时加 `assertEconomicInputsTraceable` 挂经济核算入口——**现无血缘表，硬造来源判定=伪证据，故不实现**（此取舍经协调者确认）。**默认模式 = DEVELOPMENT**：PRODUCTION 会让零真实数据的新库自称正式并当场撞证据门，DEMO 会让演示数据成为默认真相（正是 A-01 要根治的）；现场首装可用环境变量 `COGNIG_RUNTIME_MODE=PRODUCTION` 钉死（仅首次建档读一次，之后只以库为准），PRODUCTION 初始化写审计 `RUNTIME_PRODUCTION_INITIALIZED`（TC-RUNTIME-001）。**PRODUCTION 不含任何网络语义**，只切证据门严格度。**Capability op** `runtime.switchMode`（admin-only + 一次性消费）。**A2 接口已备**：`window.api.runtime.getMode()`（免 token）+ `runtime:modeChanged` 主进程广播订阅 + `runtime.listProfiles()`（admin）。**协调者独立复核**：①v44 编号连续43→44、纯建表、失败抛 MigrationError、索引终检 ✓ ②三条守卫**均在真实调用点被调用**（非"定义了却没接线"，逐一验到 file:line）✓ ③tsc 0 ✓ ④独立复跑得 921/0/29 与代理一致、SA1 全 20 项绿 ✓。**⚠ flake 升级认定**：Q5 报告的 run-tests.js 退出竞态经本轮实测**比描述更严重**——非单纯"卡住"，而是退出时**无限忙等烧 CPU**（单进程累积 3000+ CPU 秒仍不退），CI 中会永久挂住；汇总行已正常打印后才发生，故不影响结果可信度，但**建议尽快用 `app.exit(code)` 硬退治理**。

- 2026-07-24 ｜ A2（顶部常驻状态条）｜ Sonnet + 协调者独立复核 ｜ 新基线 **931/0/29**（原 921/0/29 + SA2 10 项），tsc 0，三道渲染层门全过（i18n 0 缺失 / design-lint 各类别未上升 / **inline-handler 0 内联**，CSP 红线守住），**ui-smoke 失败 0 警告 0**（全页面正常渲染，外壳改动未伤任何页）。**改动仅 5 个文件、零 `.ts`**：`index.html`（`#runtimeStatusBar` 28px 常驻条 + `#rsbMode`/`#rsbMl`/`#rsbLedger` 三锚点，置于沙箱横幅与 `#app` 之间）、`styles.css`（`.runtime-status-bar` 三态样式 + `#app.layout-shell` 让出 28px、沙箱叠加时 56px）、`app.js`（`RSB_MODE_META`/`applyRuntimeModeBadge`/`initRuntimeStatusBar`，冷启动 `applyStoredSettings` 与登录成功回调两处各挂一次）、`en.js`（+7 词条）、`run-tests.js`（SA2 段）。**三态文案与双编码**：PRODUCTION →「正式数据 / Production Evidence」实色填充 + 盾牌图标（文案刻意不提联网/已连接，满足 TC-RUNTIME-003 与"PRODUCTION 非网络语义"）；DEMO →「演示环境 / Demo」琥珀 45° 斜纹 + 烧瓶图标；DEVELOPMENT（默认态，A-02 未点名，代理自拟）→「开发环境 / Development」中性虚框 + 扳手图标。三态**图标+文字+纹理/边框三重编码，不单靠颜色**（无障碍）。**数据来源**：模式 = 启动取一次 `runtime.getMode()` + 订阅 `onRuntimeModeChanged` 推送，**不轮询**（SA2-5 反面静态断言：30s 心跳体内不得出现 `runtime.getMode`）；ML 状态 = 复用既有 30s 心跳的 `ml:health` 结果，未新增独立轮询回路；活动账套 = 同心跳周期内 `econ.listBooks()` 取 `is_active` 首行。**降级**：三处取数异常均 catch 降级（模式退 DEVELOPMENT 徽标、其余显「未知」），绝不抛错阻塞页面渲染（守住"异常不得留下无提示遮罩"的历史教训）。**协调者裁定三条**：①**DEVELOPMENT 态自拟文案与视觉批准**（与三态双编码要求一致，无战线冲突）；②**批准不补跑其余约 30 个 `test:v57-*` 套件**——协调者独立核实近 25 分钟内被修改文件**恰为上述 5 个、零 `.ts`**，那些套件测的是主进程 TS（IPC 鉴权/模型注册/权限矩阵），与本次改动**无源码交集**，代理的风险判断由断言升为可验证事实；③**账套名用 `textContent`（`setSbItem`）而非 `escapeHtml()+innerHTML` 予以认可**——不进 HTML 解析器，比规则 5 的字面做法更稳，且避免 `&`/`<` 被二次转义显示成实体；模式徽标文案系内置枚举常量，仍走 `escapeHtml(t(...))`。**A2 因 verify 链在本机被 electron 退出竞态 flake 阻断（链式 `&&` 单点挂起即整体卡死），改为拆项逐条执行全部通过**；协调者另行独立复跑 run-tests.js 得 931/0/29 且**本轮 EXIT=0 干净退出**，证实该 flake 为**间歇性**而非必现。

- 2026-07-24 ｜ E4a（侧栏信息架构重构）｜ Sonnet + 协调者独立复核 ｜ 新基线 **941/0/29**（原 931/0/29 + SE4A 10 项），tsc 0，i18n 0 缺失 / design-lint 各类别未上升 / inline-handler 0 内联 / **ui-smoke 失败 0**（中英文各 13 页遍历，页面全可达）。**开工对账的关键发现**：Q3 退役两中心 + SOP 并入案例复盘时**已实际完成 16→13**，E4a 开工时侧栏已是 13 项，故本任务**未删并任何项**，纯为重新分组 + 顺序 + 改名 + 模式感知（代理按要求先拉真实清单对账而非照抄规格表，避免了静默增删）。**结构（13 项 4 组 + 驾驶舱置顶 + 底栏）**：生产主线 = 数据接入(page-data-gateway) → 分析任务(page-task-center) → 决策分析(page-decision-center) → **反馈与验证**(page-feedback-center，指定改名)；工艺资产 = 工艺组态(page-process-graph) → 规则与约束(page-rules-center) → 专家经验(page-experience-center) → 案例复盘(page-case-review)；推演工具 = 经济推演(page-economics-center) → 放大推演(page-scaleup-center)；治理与监控 = **模型治理**(page-ml-monitor，指定改名) → 保密与审计(page-audit-center) → 沙盘培训(page-training-center)。分组=`.nav-section` + `.nav-section-title` **纯视觉分隔，无折叠容器**（V5.1 禁下拉偏好）。**🔴 许可证联动键零改动（协调者独立核验）**：14 个 `data-page`（驾驶舱 + 13 项）与规格精确吻合；`data-feature="scaleup"` 原样保留；`PAGE_FEATURE_KEYS = { 'page-scaleup-center': 'scaleup' }` 完好未动——此为历史事故「菜单又没了」的静默炸点（漏键=入口永久消失），SE4A-2 已立回归护栏（含"其余 12 项不得被误挂 data-feature"反向检查）。**代理另行处理了分组引入的新隐患**：`applyFeatureVisibility` 增加"功能键收拢后重跑 nav-section 隐藏逻辑，避免空分组标题残留"——推演工具组仅 2 项，若 scaleup 未授权 + 另一项被角色闸隐藏，组标题会孤悬。**沙盘培训模式感知收敛 = 置灰 + 悬停说明（不隐藏）**：PRODUCTION 时 `#navTrainingCenter` 加 `.nav-item-mode-restricted`（opacity 0.45 + not-allowed）+ title「正式数据模式下不可用」，`switchPage` 增直达拦截弹 modal 说明；由 A1 的启动取值 + `onRuntimeModeChanged` 推送触发，**不新增轮询**；选择理由=隐藏会复现"菜单又没了"的困惑。**该层叠加于既有 H6 训练沙箱硬闸之上、互不替代**，H6 原逻辑与其静态断言原样未动。**i18n**：+18 词条（4 组标题 + 13 项新短名 + 收敛提示 + modal 正文）；旧词条**故意保留未删**（`数据导入中心` 等仍被各页内部标题/topbar 副标题引用，非孤儿），SE4A-10 立显式护栏。**协调者复核过程记录**：ui-smoke 曾报 1 条 init-admin 阶段 console.error，追查发现 A2 注释已载明「冷启动时登录门可能挡掉 getMode」，遂试改 `initRuntimeStatusBar` 加未登录短路——但复跑显示该警告**间歇出现**（四次运行：改前 1、1，改后 1、0），信号不足以归因，且本机 ML 离线时心跳探测报错恰落入 init-admin 标签窗口即符合工具自标的"环境性"；**四次运行 `failures` 恒为 0**（无 pageerror/无崩溃，这才是该门的实质保证）。故按最小 diff 原则**撤回该试探性改动**，不将未经请求的行为变更夹带进 E4a（app.js 已还原，ui-smoke.js 临时调试行亦已还原至与 HEAD 一致）。**模型发布 UI 迁址可行性评估（代理调查、不实现）**：`modelRegistry.*`（list/registerCandidate/validate/approve/activate/rollback/generateCard/getCard/recordIndustrialValidation/releaseGate）preload 与后端 IPC 齐全，`src/renderer` 内**零消费者**；改名后的「模型治理」（page-ml-monitor，现 5014 行）语义上是天然新家（候选注册→校验→审批→激活→回滚→发布门 = 治理生命周期）。规模约等于一个中等 M 系功能（候选列表 tab + 审批/激活按钮 + 模型卡查看器 + Capability Token 接线 + 测试段），**建议另立任务**，E4a 未动手（超范围）。

- 2026-07-24 ｜ DF3（数据工厂·版本化）｜ Sonnet 子代理实现 + 协调者独立复核 ｜ 新基线 **980/0/29**（原 971/0/29 + SDF3 9 项），tsc 0、build 0、offline:guard/design:lint 绿。三块交付：**① 数据集版本号 + 全量 SHA-256 固定**：`Scenario` 加 `dataset_version`（三场景各补 "1.0.0"，validateScenario 校验非空串）；新增锁定整集的根摘要 `dataset_sha256 = sha256(stableStringify(generated_files.map([rel,sha256])))`（对内容文件逐文件哈希列表再哈希，**不含 manifest.json 自身**避免自引用），写进 Manifest + GenerateResult（额外暴露 `datasetSha256`）。**② 各 Wave 验收数据集登记 + 漂移守卫**：新增 `dataset-registry.json`（needle-coke→W3/W4、minimal-3node→W1/W2 拓扑无关基线、defects-showcase→H1 病理夹具，各带实际回填的 expected_dataset_sha256）+ `registry.ts::loadDatasetRegistry()`；SDF3-4 逐条 regenerate 断言实际 dataset_sha256===登记值，失败信息明确提示"输出已变、有意变更须更新登记值并升 dataset_version"——版本化的执行力=输出漂移必被显式感知不许静默。**③ 拓扑变异测试工装**（本任务灵魂，"任意合法组态跑通"=系统完善定义）：以 minimal-3node（inline）为基座程序化生成 5 个合法变体——加缓冲节点+重连、撤缓冲节点+重连、缩周期+加检修窗、跨度加倍+三班制、串联第二转化节点（自带 yield_expr/质量式/node_metrics）；每变体断言 generate() 不抛错 + 守恒残差<1e-9 + 血缘自洽 + manifest/ledger/dcs/handover×10 全套产出。**⚑ 子代理发现并修复的真实潜在 bug（协调者已核实修复正确）**：`stableStringify()` 原用**全局 WeakSet** 做环检测，会把"同一对象被树中不同分支合法共享引用"（多转化节点场景下同一周期 setpoints 对象被两个 CycleResult 共享）**误判为循环引用抛错**——此前三场景都单转化节点故从未跑到，变体⑤（串联第二转化节点）首次触发。已改为**按当前递归路径（祖先链 path push/pop + try/finally）**检测真实环，允许共享 DAG 引用；排序逻辑不变→对既有三场景 dataset_sha256 字节完全不变（协调者复核确认：仅无环结构行为一致，只是不再误伤合法共享引用）。**协调者独立复核**（依「子代理守卫必须独立复核」教训）：①独立 tsc 0 + build 0 ✓ ②精读 stableStringify 改动，确认祖先链环检测正确、排序不变、对无环结构字节输出与原实现完全一致（既有哈希不漂移）——这是真 bug 的正确修复非引入回归 ✓ ③读 SDF3 全 9 条，确认 5 变体真跑完整 generate() 且断言守恒/血缘/文件、登记漂移守卫逐条比对 ✓ ④独立复跑得 980/0/29 与代理一致、SDF3-1..5 全绿含 5 变体、SDF1/SDF2 未回归 ✓ ⑤offline:guard/design:lint 独立绿 ✓。**低优先遗留（非阻断，已知悉）**：`loadDatasetRegistry()` 默认路径用 `__dirname` 指向 dist（tsc 不拷 .json 故 dist 无该文件），当前仅测试用且都显式传 src 路径故不影响；若未来 CLI 用默认路径会炸，届时需 build 拷 JSON 或改默认解析到 src。**flake 复现**：退出竞态又现，本轮用"后台跑+200s 后若未退则杀 electron 让 `| grep` 管道 flush"稳定抓到 980/0/29 汇总行。**数据工厂 DF1→DF2→DF3 三件套收官**：机理层+缺陷注入+版本化/变异工装齐备，H1（消费病理夹具的质量门）与全战线验收数据基线就位。
- 2026-07-24 ｜ DF2（数据工厂·缺陷注入层）｜ ⚠ Opus 子代理实现 + 协调者独立复核 ｜ 新基线 **971/0/29**（原 958/0/29 + SDF1-8 改写 + SDF2 13 项），tsc 0、build 0、offline:guard/design:lint 绿。**在 DF1 的第⑤级 DefectInjector 扩展点上实现八类病理确定性注入**（`injectDefects` 由 pass-through 重写）：flatline 卡死（窗内锁常值）、drift 漂移（线性斜坡）、manual_integerization 整数化（Math.round）、clock_skew 时钟偏差（ts 平移）、export_gap 导出断段（删窗内点）、material_step 原料切换突变（after_lot_index 后 assay 台阶 + 传导掺混批）、atypical_regime 非典型工况（周期设定点越界 OOD）、batch_break 批号断链（进料批 blend_id 指向不存在批=血缘孤儿）、lab_lag_jitter 化验时滞抖动（pipeline 挂 `lab_lag_overrides` per-batch 覆盖，emitter 存在即读否则退回场景常量——对 `defects:[]` 旧场景字节零变化，保 SDF1 绿）。**DefectSpec 判别联合**（type 判别 + target{tag/field_code/batch/cycle 定位} + window{ms 或 from_day/to_day} + params），`Scenario.defects: unknown[]`→`DefectSpec[]`；每注入一处 push 一条 `InjectedTruth{type,target,window,params,expected_signature}` 进 `ledger.injected_defects`——`expected_signature` 是给下游 H1 的已知真值锚点。**确定性**：注入仅用 `rng.derive('defects')` 再按 `defect:${i}:${type}` 派生独立子流（注入顺序无关），仅 lab_lag_jitter 用随机且来自派生流；SDF2-12 验含 defects 场景同 seed 两跑 manifest+ledger 逐字节一致。新场景 `scenarios/defects-showcase.json`（9 条 defects、8 类全覆盖、各落独立位号/目标零交叉）。**两处 DF1 护栏移除**：pipeline.ts 旧 `defects.length>0 抛错` 被新 injectDefects 取代；generate.ts:236 空数组硬约束替换为逐条 `validateDefectSpec`（type 枚举 + 类型必需 target/params 校验，含 export_gap 强制 window 防删空整条序列）。**SDF1-8 改写**：原断言「defects 非空→阻断」已失效，改断言「合法 defects 通过 / 未知 type 或缺必需参数被拒」。**⚠ 协调者范围裁定（已写入 brief 并核实遵守）**：任务清单原文「每病理对应一条**质量门/例外队列**测试断言」——但 **H1 数据质量门服务尚未建**（Wave 1、且依赖 DF2、晚于本任务）。故 DF2 的 SDF2 **只断言病理"签名存在 + 已进真值账 + 每条带 expected_signature"，绝不断言"质量门捕获"**（那是 H1 的活，H1 将消费 defects-showcase 夹具逐项断言）——工程账≠证据账纪律。逐项复核：SDF2-2..10 断言的是方差≈0/单调偏移/整数列/ts 偏移/断段/assay 台阶/OOD 越界/孤儿 blend/抖动互异，无一句 gate 捕获断言，范围守住。**协调者独立复核**（依「子代理守卫必须独立复核」教训）：①独立 tsc 0 + build 0 ✓ ②通读 injectDefects 全八类，确认全为确定性纯变换、随机源仅派生子流 ✓ ③读 validateDefectSpec 确认护栏移除后有真实校验替代（非裸放开）✓ ④读 SDF2 全 13 条确认只断言存在性、守住范围裁定 ✓ ⑤独立复跑得 971/0/29 与代理一致、SDF1 全绿含确定性 SDF1-2/改写 SDF1-8 ✓ ⑥offline:guard/design:lint 独立复跑绿 ✓。**既有 flake 复现**：run-tests.js 退出竞态本轮又现（`| grep` 管道在进程挂起时永不 flush、抓不到汇总，杀 electron 后管道 close 才 flush 出 971/0/29）——汇总行权威、结果可信，治理仍挂 chip。**DF2 是 DF1→DF2→DF3 中段**：DF3（版本化 + 拓扑变异工装）与 H1（消费 DF2 病理数据的质量门）可在此基础上开跑。
- 2026-07-24 ｜ Wave 0 收尾·两项遗留处置｜ 主力（Opus）自实现 + 独立验证 ｜ 新基线 **958/0/29**（原 953/0/29 + SDBR 5 项），tsc 0、offline:guard/design:lint 绿。**① 存量库升级路径（解 QW1 暴露的"真实开发库卡 v41 无法升级"阻断）**：v43「非空即中止」是 Q4 评审通过的防静默删设计，**不改**（启动期自动删=静默，违反裁定）；正解是给操作员**显式**逃生工具。新增 `scripts/db-retire-noncore.js` + `npm run db:retire-noncore`（同 audit:verify-chain electron 惯例，**裸开库 `new Database()` 不走 initDatabase**——否则会触发正要绕开的 v43、链式自锁）：默认预演只报告将导出/清空哪些退役表多少行；`--confirm` 才执行=先把非空退役表整表导出成带时间戳 JSON 存档（现场数据兜底、绝不真丢）→ 清空行（子→父序、单事务，仅清行不删表——删表仍留给下次启动的 v43）。重启后 v43 预检见空表即放行。裁定 1（开发环境数据=合成/演示）下清空安全。清行逻辑抽入 db-migrations 三个共用函数 `collectRetiredNonCoreRows`/`dumpRetiredNonCoreRows`/`purgeRetiredNonCoreRows`（复用 `V43_RETIRE_TABLES` 单一清单，裁定 5，改 `export`），CLI 与 SDBR 测试段共用零重复。此工具同时解开 QW1 那个 `audit:verify-chain` 的 exit 2——操作员先跑 db:retire-noncore 清场，之后 app 与 audit-verify CLI 均正常。SDBR 5 段覆盖 collect/dump/purge（含真实外键 foreign_keys ON 下子→父序不违例 + 保留表 analysis_tasks 零影响 + 只清行不删表 + 幂等）+ CLI 静态契约（裸开库/不带参调 initDatabase/复用清行函数/package.json 登记）。**② 模型发布 UI 迁址（E4a 暴露的 modelRegistry.* 孤儿后端）——协调裁定：不在 Wave 0 打临时补丁，钉进 Wave 4 K3**：核实 `window.api.modelRegistry.*` 在 `src/renderer` 零消费者；但 K3 本就要建「模型门 + 晋级流水线 UI……模型治理页按 E7 流水线渲染」，page-ml-monitor（E4a 已改名"模型治理"）即其天然唯一归宿。现造 Wave 0 临时列表 = K3 重做的抛弃工作、违反 Rule 2「不随便扩大功能范围」。已在 K3 任务格追加 **⚑ 绑定裁定**（modelRegistry.* 后端非死代码、整个 ML 飞轮在写这张表，K3 必须接它作数据源、不得另建临时列表）。**独立验证**：build 后 run-tests.js 得 958/0/29（先撞 SDBR-5 假失败——其 `!/initDatabase\(/` 正则误伤 CLI 注释里散文的空括号 `initDatabase()`，改判据为"带参真实调用" `initDatabase\([^)]` 后复跑全绿）；offline:guard 确认新脚本无网络代码。**既有 flake 复现**：run-tests.js 退出竞态本轮又现（前台 `| grep` 管道跑通、后台 run_in_background 输出 0 字节 GUI stdout 未 flush），汇总行已打印后发生、不影响结果——治理仍挂 chip。
- 2026-07-24 ｜ QW1（快赢·哈希链审计）｜ 主力（Opus）+ 协调者独立复核并修真 bug ｜ **⚠ 范围经协调者核实修正**：跃迁书 §D3 称「现状=审计日志是普通表」**已过时**——哈希链早以既有「H2 审计哈希链」全量实现（`audit_logs.prev_hash/entry_hash` + `audit-repository` 事务内原子落链 + `database.ts` 启动回填 + `verifyChain()` 全链校验含 archive.db + `audit_archive_anchors` 归档续接 + 已接 IPC/审计中心页/设置页/测试）。故 QW1 **未重建链**，只补真实缺口三项。新基线 **953/0/29**（+12 SQW1）。①**修真缺陷**：`system.ts:764` 原「清除备份历史」`DELETE FROM audit_logs` 会从链中间挖行、令 `verifyChain` 报断裂（探针实测确认）——改为拒删审计行（`audit_logs` 移出清除删表列表）+ 新增 `clearBackupHistory()` 追加 `BACKUP_HISTORY_CLEARED` 标记、`listBackupHistory` 按标记过滤：用户意图满足、链一字未动、清除动作本身入链。归档删除路径（`archive-maintenance-service:82`）未误伤。②**补 CLI 校验命令** `npm run audit:verify-chain`（`scripts/audit-chain-verify.js`，electron 运行因 better-sqlite3 按 Electron ABI 编译）：复用 `verifyChain()` 零复制哈希算法，健康 exit 0 / 断裂 exit 1 / 失败 exit 2。③**补仅追加强制**：v45 迁移加两只 BEFORE 触发器——UPDATE 守卫 `WHEN OLD.entry_hash IS NOT NULL`（放行 entry_hash 回填等未封链写）、DELETE 守卫 `WHEN NOT EXISTS(锚点覆盖)`（放行归档、阻断其余）；INSERT 无守卫是必要设计（先插后算哈希，插入时 entry_hash 必 NULL）。**占迁移 v45**（DDL 在 `run` 内使前后 fk_check 真实；`LATEST_PACK_ARTIFACTS[45]` 已登记）——**迁移阶梯连锁：Wave 1 合包顺延 v45→v46，后续各包依次 +1**（协调者裁定）。顺带修既有隐患：`backfillTaskCreatorUserId` 裸插 OWNERSHIP 行留 NULL entry_hash 致链分叉，改为插后就地 `backfillAuditChain`。**🔴 协调者独立复核发现并直接修复代理漏掉的真 bug（假绿）**：代理声称 953/0/**0**，独立复跑实为 **952/1/29——SQW1-8 失败**（"清除标记之后的备份事件应可见: 0≠1"）。根因=`getBackupHistoryCutoff` 用 `MAX(created_at)`，而 `created_at` 走 `datetime('now')` **秒级粒度**：同一秒内清除标记与后续备份事件时间戳字符串相等，strict `>` 过滤误删该事件（用户清完历史后同一秒建的备份会**静默消失**，非 flake 是真缺陷；代理那次侥幸跨过秒边界所以绿）。**协调者直接修复**：`getBackupHistoryCutoff`→`getBackupHistoryCutoffId` 改用标记行 **id**（单调自增）作分界、`listBackupHistory` 过滤改 `id > cutoffId` 且 `ORDER BY id DESC`，彻底消除时钟粒度依赖；tsc 0、复跑 **953/0/29**、审计披露专项通过。**改动文件**：db-migrations.ts(v45)、audit-repository.ts(clearBackupHistory + id 分界修复)、ipc/system.ts、database.ts、desensitization-service.ts(createAuditLog 改走 writeAuditLog 统一落链)、page-settings.js、en.js(+4)、scripts/audit-chain-verify.js(新)、package.json、run-tests.js(SQW1 + v45 artifact)。**⚠ 两处需协调者/老板知悉（见下方独立条目）**：真实开发库卡 v41 无法升级 + CLI 默认迁移真库。
