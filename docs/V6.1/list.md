# V6.1 · 数据接入连续流水线与生产批次闭环 — 任务清单（唯一状态源）

> 立项日期：2026-07-29。  
> 立项原因：现场使用复核确认“导入批次”和“生产批次”概念混用；当前“导入流水线”主要承担页签跳转，普通用户无法在同一工作面连续完成映射、质量、稳态、批次组装和任务创建；生产批次事实链存在后端能力与前端入口不闭合。  
> 状态图例：⬜ 待开始｜🔄 进行中｜✅ 完成｜⏸ 外部条件暂缓。  
> **本文件是 V6.1 唯一任务状态源**：实施任务开工时必须先将对应项由 ⬜ 改为 🔄，写明实际执行模型；只有代码、测试、文档和指定门禁全部通过后才能改为 ✅。  
> 实现规格：[PLAN-导入流水线与生产批次闭环.md](PLAN-导入流水线与生产批次闭环.md)。  
> 跨账号协调接手：[接手提示词-跨账号协调实施.md](接手提示词-跨账号协调实施.md)。
> 当前源码基线：迁移 head 与主回归计数只认 [docs/CURRENT_BASELINE.md](../CURRENT_BASELINE.md)（2026-07-31 实时核对为 v66）。实施前必须重新核对实时 head、测试基线和工作区状态。

---

## 一、版本目标

把当前“跳转式导入导航页”改造成普通用户可从头做到尾的连续工作台：

```text
选择文件
→ 预览与来源声明
→ 位号映射
→ 质量检查
→ 稳态确认与批次对齐
→ 生产批次草稿组装
→ 人工确认成批
→ 一键创建分析任务
```

普通用户完成整个流程期间不离开“导入流水线”；例外处理使用右侧抽屉，关闭后回到原批次、原步骤。专家能力保留，但只对管理员显示为“高级数据工具”，不再作为主流程必经入口。

## 二、已核实问题与源码证据

| ID | 结论 | 证据 |
|---|---|---|
| F-01 | “导入批次”实际是文件导入回执，不是生产批次；相同“批次”称谓造成对象混淆。 | `page-data-gateway.js:_dgLoadBatches()`；`historian_import_batches` |
| F-02 | 当前导入流水线的映射、质量、稳态等按钮主要调用 `dg.switchTab(...)`，属于跳转导航，不是原地工作流。 | `page-data-gateway.js:_dgRenderPipelineTab()`、`dgSwitchTab()` |
| F-03 | 页签切换会替换 `#dgTabContent`；只存在于 DOM 的输入/选择无法保证保留，用户必须手动返回并重新定位。 | `page-data-gateway.js:_dgLoadTab()` |
| F-04 | G4 对齐建议是会话态只读结果；页面明确不生成、不猜测生产批次。 | `page-data-gateway.js:_dgPipelineAlignmentResult`；`batch-alignment-service.ts` |
| F-05 | 后端有 `batchLineage:list/card/confirm`，但渲染进程没有调用 `batchLineage.confirm()` 的批次组装台。 | `main/ipc/batch-lineage.ts`；`services/batch-lineage-service.ts` |
| F-06 | 非测试源码没有建立 `production_batches/material_lots/batch_process_windows/batch_material_links` 主事实的正式写入入口；现有确认服务要求这些事实已预先存在。 | 全源码 `INSERT INTO` 核查；正式写入仅见测试夹具 |
| F-07 | “F2 已确认批次”列表和“一键创建任务”已存在，但只消费 `status='confirmed'` 的生产批次；没有上游事实时列表永久为空。 | `page-data-gateway.js:_dgPipelineBatchTaskCardHtml()` |
| F-08 | 任务中心普通“新建任务”弹窗没有生产批次选择器，也不传 `production_batch_id`；PRODUCTION 模式服务端会阻断未绑批次任务。 | `page-task-center.js:createTask()`；`task-repository.ts:createTask()` |
| F-09 | 10 张交接模板及后端 `handoverTemplate:exportAll` 已实现，但前端没有导出按钮；流水线只有模板识别入口。 | `handover-template-service.ts`；`main/ipc/handover-templates.ts`；`preload.ts` |
| F-10 | 专家工具虽然默认折叠，但普通用户仍可展开并被主流程强制跳入，信息架构没有真正分层。 | `DG_BASIC_TABS`；`renderDataGateway()` |
| F-11 | 当前现场库快照有 7 个文件导入回执、0 个生产批次、0 个批次过程窗、0 个批次物料关联、0 个绑定生产批次的任务。 | 2026-07-29 对用户库只读核验；这是现场快照，不作为通用测试数据 |
| F-12 | 驾驶舱的 ML 训练、SINDy、K-Means 三项能力共用 ML 数据池 `sample_count` 和固定阈值；它既不等于任务数，也没有展示有效样本、独立生产批次、标签、时间跨度和工况覆盖，可能被同批重复样本提前解锁。 | `main/ipc/dashboard.ts:dashboard:getCapabilityProgress`；`ml/engines/training.py` |
| F-13 | 任务训练路径仍按“一任务一训练行”装配，样本只带 `_task_id/_task_type`，没有 `_production_batch_id`；同一生产批次多次建任务会重复加权，已实现的 `group_batch` 验证也拿不到真实分组字段。 | `main/ipc/ml.ts:buildSampleFromContext()/ml:trainFromArchived`；`ml/engines/training.py:_build_validation_splits()` |
| F-14 | 从生产批次创建任务没有“同批次+任务用途”幂等键或服务端重复保护；页面按钮也没有请求中锁。同一已确认批次可被重复建成多个训练任务。 | `production-batch-task-service.ts:create()`；`page-data-gateway.js:dgPipelineCreateTaskFromBatch()`；`analysis_tasks.production_batch_id` 仅普通索引 |
| F-15 | 批次建任务按过程窗时间范围扫描全库 `historian_samples`，没有按来源回执、稳态窗或工艺范围限定；每字段又只取 `MIN(batch_id)` 记录来源，重叠时间文件可能混入，且多来源血缘会漏记。 | `production-batch-task-service.ts:create()` |
| F-16 | “化验标签→稳态特征”配对在所有已确认稳态窗中用首个时间命中项，未按生产批次/导入回执限定；写入 ML 池的样本也不带生产批次、窗口和样本时间元数据。 | `historian-import-service.ts:pairLabelsWithFeatures()` |
| F-17 | 训练哨兵把“同一秒创建 ≥10 个任务”称为可疑批次并让用户排除任务 ID；引入正式生产批次后，该启发式不能替代生产批次身份、来源声明或去重证据。 | `main/ipc/ml.ts:ml:trainSentinelCheck`；`page-ml-monitor.js` |
| F-18 | 已确认样本写入 ML `data_pool.json` 后只登记 `label_pairings`，没有记录可反查的生产批次/导入回执消费关系；删除或失效上游数据时不能定向撤回、重算或证明当前模型池来源。 | `historian-import-service.ts:pairLabelsWithFeatures()`；`ml/engines/training.py` 数据池持久化 |
| F-19 | 重识别风险用“已归档任务数”近似数据集大小；同一生产批次拆成多个任务会虚增估算 k 值并低估风险。 | `desensitization-pipeline.ts:computeReidentificationRisk()` |
| F-20 | SOP 工艺包络按 A 类反馈任务值计数，TrustScore 充分性按闭环任务数判定，DAG 按结构化驳回建议条数解锁；这些证据本来就不应改成原始点数，但都缺少独立生产批次去重/覆盖维度。 | `sop-service.ts:operationEnvelope()`；`trust-score-calibration-service.ts:buildTrustScoreCalibrationReport()`；`main/ipc/ml.ts:ml:dagStatus` |
| F-21 | 模型正式资格模块已经定义独立批次数、时间跨度、原料域、工况域和目标标签门槛，这是正确方向；但当前资格证据由界面/API 填报，尚未由批次事实和不可变数据快照自动派生核验。 | `model-qualification-service.ts:readinessFailures()`；`main/ipc/model-qualification.ts:modelQualification:assess`；`page-ml-monitor.js` |
| F-22 | DXF 导入按钮位于只读工具栏，入口不要求进入编辑模式；`blueprint:commitDxfImport` 没有 `graph.edit` Capability Token、管理员鉴权或真实操作者审计。 | `page-process-graph.js:renderProcessGraph()/pgImportDxf()`；`main/ipc/graph.ts:blueprint:commitDxfImport`；`preload.ts:blueprint` |
| F-23 | DXF 前端分两次提交“先节点、后边”，破坏后端宣称的节点+边单事务；第二次返回结果未检查，边写入失败时可能留下孤立节点仍提示成功。 | `page-process-graph.js:pgDxfConfirmImport()`；`graph-repository.ts:batchCommitDxf()` |
| F-24 | PRODUCTION 下 operator 存在确定性角色闭锁：可见页面不含数据网关，任务中心又不能选择生产批次；admin 代建时任务归 admin，operator 的任务列表仍看不到。 | `app.js:OPERATOR_VISIBLE_PAGES`；`page-task-center.js:createTask()`；`main/ipc/task.ts:task:createFromProductionBatch/task:list` |
| F-25 | 生产批次不是统一访问控制实体；`batchLineage:list/card` 和 `task:createFromProductionBatch` 没有厂区/装置/工艺范围校验，已登录用户可枚举全量批次并把任意已确认批次复制成自己任务。 | `entity-access-guard.ts:EntityKind`；`main/ipc/batch-lineage.ts`；`batch-lineage-service.ts:list()`；`main/ipc/task.ts` |
| F-26 | 图谱批次数据叠加没有批次 ACL，且用“该批次最新更新任务+同工艺全局黄金任务”猜测数据源；同批多任务时结果会随更新时间漂移并可能越权读取。 | `main/ipc/graph.ts:graph:getDataOverlay`；`graph-data-overlay-service.ts:getOverlay()` |
| F-27 | 批次绑定化验血缘和质量事件时只检查当前 `batch_id`，没有从字段、回执、assessment/entity 证明与目标批次同工艺，未绑定记录可能被跨工艺绑定。 | `batch-lineage-service.ts:bindLabLineage()/bindQualityEvents()` |
| F-28 | 批次确认、质量事件绑定、批次建任务和 DXF 提交均先提交业务事务、后单独写审计；审计失败会返回失败但业务已成功，用户重试可造成重复事实。 | `main/ipc/batch-lineage.ts`；`main/ipc/task.ts`；`main/ipc/graph.ts` |
| F-29 | 正式训练准入目前是旁路：归档/活跃任务、Excel、稳态窗和标签配对可直接进入 ML 池，没有统一消费 `model_training_candidates`、调用 `evaluateCandidateAdmission(FORMAL)` 或生成 `model_training_runs` 收据。 | `main/ipc/ml.ts:ml:trainFromArchived`；`main/ipc/ml-training.ts`；`historian-import-service.ts`；`training-admission-service.ts` |
| F-30 | H1 八维质量门未接入真实 historian 导入主链；导入只计算映射覆盖率/行有效率，批次确认却读取 `data_quality_assessments`，导致真实导入通常无正式质量等级。 | `historian-import-service.ts:importFile()`；`data-quality-gate-service.ts`；`batch-lineage-service.ts:confirm()` |
| F-31 | `historian_samples` 以 `(field_code,sampled_at)` 全局唯一并 `INSERT OR IGNORE`；后导入文件的同键修订值会被静默忽略且观测仍归首个回执，回执来源与真实观测版本混为一体。 | `db-migrations.ts` historian DDL；`historian-import-service.ts:importFile()` |
| F-32 | 稳态检测只有“全部关键字段都缺失”才阻断；缺少部分必需键时仍可用剩余字段判稳并形成候选，进而污染批次与训练样本。 | `historian-import-service.ts:detectSteadyWindows()` |
| F-33 | 因果收益归因的对照池仍按任务计数和取样，没有按 `production_batch_id` 去重；同一物理批次多个任务可满足“至少 3 条”并扩大标准差参考池。 | `causal-benefit-attribution-service.ts` |
| F-34 | ML 监控选择当前工艺，但 `ml:trainFromArchived` 不接收工艺并训练全部工艺；页面只监视当前工艺，其他工艺的失败/部分启动可能被隐藏。 | `page-ml-monitor.js:_mlDoTrain()`；`main/ipc/ml.ts:ml:trainFromArchived` |
| F-35 | 批次详情/确认后端虽存在，但 preload 未暴露 `batchLineage.card`，renderer 也未调用 confirm/bind；契约检查把 `card` 作为 backend-only 例外，不能证明功能可达。 | `main/ipc/batch-lineage.ts`；`preload.ts:batchLineage`；`scripts/ipc-contract-check.js` |
| F-36 | DXF 新节点未写当前 `process_code`，在某工艺视图导入后刷新可能消失到未分类范围；DTO 也缺运行时 schema、数量/坐标上限、文件哈希和工艺归属。 | `main/ipc/graph.ts:blueprint:commitDxfImport`；`graph-repository.ts:AddNodeParams` |
| F-37 | 生产批次缺少独立的作废/替代、报告实体、导出与字符串实体 ID 访问语义；这是已确认的能力缺口，但“已确认批次是否允许作废”的业务规则仍待验证。 | `main/ipc/system.ts` 报告实体解析；全源码 production batch void/supersede/export IPC 核查 |
| F-38 | 云端调用虽按 `input_token_limit` 执行 full→external-only→core-only 三级裁剪，但返回 core-only 后不再验证最终 Token 数，也没有请求体字节硬上限；字段/物料/结果很多时仍可能超过供应商上下文或产生不可控费用。 | `external-model-call-service.ts` Token 预算段；`outbound/http-transport.ts:pruneContextForTokenBudget()/executeHttpAttempt()` |
| F-39 | 外发审批表已有 `payload_token_estimate/payload_cost_estimate`，但正式调用创建审批时没有填入；两段式诊断和工具轮复用同一上下文，当前只能按调用次数控制 DP 预算，不能按实际输入 Token/成本预警或阻断。 | `outbound-security-repository.ts:createApproval()`；`external-model-call-service.ts:createApproval()/checkDpBudget()` |
| F-40 | 批次建任务按 `sampled_at` 单列范围聚合全字段，但 historian 现有主要索引以 `(field_code,sampled_at)` 为序；大库下该查询可能扫描大量无关记录，且当前没有固定百万级批次性能门。 | `production-batch-task-service.ts:create()`；`db-migrations.ts:idx_hist_field_time` |
| F-41 | historian 虽按每 1 万样本分事务写入，但解析和字段映射先在内存形成完整 `mapped.samples/unmapped`；单文件允许 50 万数据行、XLSX 最多 200 万单元格，大宽表存在内存峰值和主进程停顿风险。 | `historian-import-service.ts:importFile()`；`file-adapters/shared.ts`；`safe-xlsx-ingestion-service.ts` |
| F-42 | 现有 DCS 位号映射只按 `tag_name.trim()` 精确匹配；大小写、空格、连字符、字段中文名和 `field_dictionary.aliases_json` 均不参与自动识别。只有“来源和位号原文完全相同”的文件能低干预复用。 | `file-adapters/shared.ts:mapTableFields()`；`historian-import-service.ts:loadMappingMap()`；`field_dictionary.aliases_json` |
| F-43 | `historian_tag_mappings.tag_name` 是全局唯一键，没有来源系统、厂区/装置、工艺、模板版本或单位作用域；不同来源出现相同位号但含义/换算不同，当前只能相互覆盖或被迫共用。 | `db-migrations.ts` historian DDL；`historian-import-service.ts:upsertMapping()` |
| F-44 | 页面声称映射模板可“按表头签名自动命中/已套用”，但正式导入从不调用 `findTemplateBySig()`；命中操作只显示提示，不会把模板映射注入导入或建立位号映射，属于界面存在但闭环未完成。 | `page-data-gateway.js:_dgMappingTemplatePanel()/dgCheckMappingTemplate()`；`historian-import-service.ts:importFile()/findTemplateBySig()` |
| F-45 | 文件预览后端已返回 header、sheet、adapter 和 SHA，但前端 `_dgPreview` 没有完整保留/利用这些信息；operator 仍需进入高级面板手工粘贴表头，再点击“检查命中”。 | `historian-import-service.ts:previewFile()`；`page-data-gateway.js:dgPickFile()/_dgTemplateHeadersArray()` |
| F-46 | 映射模板只保存 `source_header/field_code/unit`，不保存 scale/offset、布局、sheet、时区、来源档案和审批版本；相同表头/工艺可重复插入且没有“唯一已发布版本”约束，轻微表头漂移则完全失配。 | `db-migrations.ts:historian_mapping_templates`；`historian-import-service.ts:computeHeaderSig()/saveMappingTemplate()/findTemplateBySig()` |
| F-47 | 普通映射页要求用户理解 DCS 位号、`field_code`、倍率/偏置和单位核验；新字段还会阻断并要求转到字段字典创建，当前不满足无经验操作员“只处理少数例外”的目标。 | `page-data-gateway.js:_dgRenderMappingTab()/dgSaveMapping()/dgDoImport()`；`historian-import-service.ts:upsertMapping()` |
| F-48 | LIMS 未映射化验项目只能在本次预览会话人工选择，页面明确不会沉淀规则；同一来源后续文件会重复要求人工映射。 | `page-data-gateway.js:_dgPipelineLimsHtml()/dgPipelineRefreshLimsPreview()`；`lims-adapter.ts` |
| F-49 | 位号映射只验证目标字段存在，不校验当前工艺、单位/量纲或图节点绑定；图谱绑定是独立操作，未绑定字段后续会进入“历史导入/未绑定测点”兜底，可能让普通用户误以为已经正确接入。 | `historian-import-service.ts:upsertMapping()/fillTaskFromWindowStats()`；`graph-repository.ts:bindMetric()` |
| F-50 | 映射覆盖采用 `ON CONFLICT` 直接改写、删除采用硬删，没有 revision、审批人、适用来源、使用批次和影响预览；映射/模板写 IPC 也未写变更审计，无法证明某次导入使用了哪版规则。 | `historian-import-service.ts:upsertMapping()/deleteMapping()/saveMappingTemplate()`；`main/ipc/historian.ts` mapping handlers |
| F-51 | 现有未映射区只聚合原始位号，不区分歧义匹配、单位冲突、跨工艺冲突、未绑图谱、模板漂移和观测冲突，也没有 Top-N 候选、负责人、批量确认和处理状态。 | `historian-import-service.ts:listUnmappedTags()`；`page-data-gateway.js:_dgRenderMappingTab()` |
| F-52 | 未映射回灌使用 `INSERT OR IGNORE`，即使因 `(field_code,sampled_at)` 冲突未插入也会删除暂存行；接口只返回 matched/inserted/remaining，无法向用户解释丢弃原因。 | `historian-import-service.ts:reprocessUnmapped()` |
| F-53 | 交接模板识别按排序后的表头签名判断，列重排仍会命中，但 `zeroMappings.sourceIndex` 按模板定义顺序生成；未来若消费者按下标接线会错列。当前识别结果只展示，属于待接线前必须修正的潜在契约缺陷。 | `handover-template-service.ts:computeHandoverHeaderSignature()/recognizeFile()` |
| F-54 | 历史稳态窗生成任务时不会复制完整时序；每个有效字段只把 mean 写为 actual/current/average，并把 std 写入过程字段 fluctuation，min/max、真实 slope、n、T-1/T-2、采样间隔和趋势标签不进入任务值表。 | `historian-import-service.ts:confirmWindows()/fillTaskFromWindowStats()`；`task-context-builder.ts:formatMetricValue()` |
| F-55 | 2026-07-29 现场最新任务 #353 由稳态窗 #10 的 9 个字段×22 点（198 点）生成，最终只有 9 条过程参数、其他三类值 0；9 字段均允许外发，但任务未绑定生产批次、质量等级和证据状态。这是现场快照，不代表通用上限。 | 用户库只读核验；`analysis_tasks`、`steady_state_windows`、四类 task value 表、`field_classification` |
| F-56 | 本地 ML 预测只提取 actual/value，并在 T-2/T-1/current/setpoint 存在时生成 rate/accel/dev；稳态窗任务未填这些动态列，已写入的 fluctuation/std 也没有被预测特征提取。historian 配对训练却可能产生 `field__std`，存在训练/预测特征错位。 | `ml/engines/common.py:_extract_feature_row()/_compute_derivative_features()`；`historian-import-service.ts:pairLabelsWithFeatures()/fillTaskFromWindowStats()` |
| F-57 | 六层包的事件时间轴以任务创建时间为中心，而历史稳态窗可能发生在数月前；窗口范围只写在 `expert_note`，没有作为事件、质量、化验和维护记录的统一证据时间轴。 | `task-context-builder.ts:build()/buildEventTimeline()`；`historian-import-service.ts:fillTaskFromWindowStats()` |
| F-58 | Layer 3 脱敏没有完整覆盖 `current_value/t_minus_1/t_minus_2`；当前稳态窗任务恰好未填 T-1/T-2，但手工或后续自动回填时，真实时序绝对值可能进入云端最终消息。 | `desensitization-pipeline.ts` Layer 3 数值变换分支；`task-context-builder.ts:formatMetricValue()` |
| F-59 | 图谱 YAML 时序快照从原始任务值计算 rate/acceleration，并命名为 dimensionless；缺少统一无量纲坐标和脱敏公式证明，可能把带物理量纲的动态差分作为“无量纲”外发。 | `external-model-call-service.ts` graph temporal path；`llm-gateway.ts:buildTemporalSnapshots()` |
| F-60 | Token 三级裁剪仍按顶层 `is_external_send` 和旧扁平键 `raw_materials/process_metrics/product_results` 处理；当前六层包的标记位在嵌套 metrics 中，超限时可能把工艺层静默裁空，core-only 甚至只剩 task summary。 | `outbound/http-transport.ts:extractExternalOnly()/extractCoreOnly()`；`task-context-builder.ts:build()` |
| F-61 | 当前没有按真实生产批次分组的受控对照试验证明“自动稳态窗任务比手工任务更准”；更多原始点或字段只有在相关、对齐、质量合格且与训练特征契约一致时才可能提高准确率，不能以数量直接下结论。 | 全仓稳态任务 vs 手工任务准确性 A/B、group-batch 留出和模型指标核查 |

## 三、全局裁定

1. **两个对象必须改名分层**：
   - `historian_import_batches` 对用户显示为“文件导入回执”；
   - `production_batches` 对用户显示为“生产批次”。
2. **普通用户只有一个主入口**：“数据接入 → 导入流水线”。不得要求其跳转到专家页签才能完成主流程。
3. **例外原地处理**：未映射位号、质量异常、稳态候选和批次歧义统一进入右侧抽屉；关闭抽屉后恢复原工作上下文。
4. **专家能力不删除**：普通用户隐藏；管理员通过“高级数据工具”进入跨批次映射、数据浏览、质量诊断、稳态管理、越限回放、化验/时滞工具。
5. **不猜批次、不伪造证据**：批次号、物料批、时间窗、化验和产品对应关系来自本地文件事实或人工明确确认；歧义必须阻断确认。
6. **优先复用现有真相表**：`historian_import_batches`、`material_lots`、`production_batches`、`batch_material_links`、`batch_process_windows`、血缘/质量表和 `analysis_tasks.production_batch_id`。无充分理由不新增平行表。
7. **流水线进度由事实派生**：从导入回执、未映射行、质量评估、稳态窗、批次草稿/确认状态实时计算；不得只保存在前端变量中冒充可恢复状态。
8. **生产模式从严**：PRODUCTION 下只能从已确认生产批次创建任务；DEVELOPMENT 可保留手工任务，但界面必须明确标记“未绑定生产批次/非生产证据”。
9. **模板只负责事实采集**：模板识别不能直接绕过预览、来源声明、字段校验、幂等、质量门和人工确认。
10. **沿用现有技术边界**：Electron + TypeScript 严格模式 + Vanilla JS；新增文案同步 i18n；所有动态 HTML 经 `escapeHtml()`；数值显式解析并校验有限值。
11. **ML 不使用单一“任务数”或“原始点数”总闸**：按能力分别定义有效样本、独立生产批次、已核验标签、时间跨度、原料域/工况域、质量等级和 OOD 覆盖；原始高频点必须先经去重、对齐、稳态窗口聚合和质量准入，不能用十万条同批时序冒充十万个独立样本。
12. **一批一身份、跨批分组验证**：所有进入 ML 池的行必须携带 `production_batch_id`、来源回执/血缘、窗口/样本时间和质量等级；训练/验证按生产批次分组，禁止同一批次同时落入训练集与验证集。
13. **能力门按证据语义保留分工**：DAG 仍看结构化驳回事件，TrustScore 仍看闭环预测与实绩，SOP 仍看 A 类反馈；这些门增加独立批次与覆盖约束，而不是粗暴改成历史测点总数。
14. **上游失效必须可传播**：文件回执、生产批次、质量评估或标签被删除/撤销/降级时，必须能定位受影响的训练样本、模型、资格记录和派生产物，执行阻断、重算或显式作废。
15. **DXF 属于图谱编辑事务**：只在编辑模式显示/启用；解析可预览，确认入库必须使用 `graph.edit` token、服务端管理员鉴权、节点+边单事务、真实操作者审计，并纳入未保存变更/取消/撤销语义。
16. **生产批次是第一等访问控制实体**：按厂区/装置/工艺范围授权，不以“谁创建了某个任务”代替批次 ACL；list/card/create-task/overlay/export/report 使用同一服务端守卫。
17. **operator 主流程可达、管理能力不可达**：operator 必须能在授权范围完成连续流水线和接手任务；跨批次管理、DXF、字典与高危写继续只对 admin + Capability Token 开放。
18. **正式训练只有一条准入入口**：所有来源先冻结候选和证据快照，再通过质量准入、生成训练运行收据并调用 ML；Excel/任务/historian 不得存在绕过候选账的生产训练旁路。
19. **观测与回执解耦**：同字段同时间同值可复用 canonical observation 并追加来源；同键异值进入冲突队列，禁止 `INSERT OR IGNORE` 静默吞掉修订。
20. **业务写与审计同一提交语义**：优先同库同事务；确需异步时使用事务内 outbox，接口响应不得出现“业务成功但返回失败”。
21. **原始批次永不直接外发**：historian 原始点只留本地；外发必须来自批次对齐后的有效窗口/任务聚合、字段白名单、脱敏和最小必要上下文。
22. **外发实行双硬门**：最终序列化请求同时满足 Token 预算和 UTF-8 字节预算；裁剪后仍超限必须阻断并提示拆分/选择字段，不得继续发送或静默丢弃核心证据。
23. **前台简单、后台复杂**：普通操作员目标流程固定为“选文件→看系统识别摘要→只处理少数例外→确认生成任务”；不得要求其理解或手输 `field_code`、图节点 ID、scale/offset、稳态算法参数和内部阶段代号。
24. **新来源一次配置、后续自动复用**：完全未知来源允许由管理员首配一次；经审批发布后，同一来源档案和受控模板的后续导入必须自动识别、自动映射和自动带出单位/时区/工艺。
25. **映射必须有来源作用域**：不再以全局 `tag_name` 单键代表所有系统；至少以来源档案、工艺和原始位号共同确定适用规则，跨来源同名位号不得互相覆盖。
26. **只自动应用确定性规则**：已审批的来源档案精确映射/受控模板可自动应用；别名、近似名称、单位、量纲、工艺和图谱上下文只用于生成可解释候选，歧义或冲突必须人工确认。
27. **普通操作员不创建系统真相**：未知字段、单位换算规则、跨工艺映射和图谱绑定交由管理员配置台；前台只允许“选择建议/提交管理员处理”，不得静默创建 `field_dictionary` 或自动绑图。
28. **DCS 与 LIMS 共用规则沉淀**：人工确认过的位号/化验项目映射必须版本化复用，不能让 LIMS 每次导入都重复选择。
29. **映射版本进入回执血缘**：每次导入记录来源档案版本、模板版本和映射 revision；改规则前显示影响，改后只安全回灌明确选择的回执，冲突进入例外队列而不是静默忽略。
30. **敏感字段识别只在本地执行**：位号、字段别名、工艺和图谱上下文不得为了自动映射直接外发大模型；优先采用确定性规则和本地候选评分。
31. **原始时序不等于任务字段**：任务默认保存可解释的窗特征，不复制百万级逐点序列；必须明确展示“原始点数→有效字段数→任务特征数→外发字段数”的压缩漏斗。
32. **训练与预测特征同契约**：mean/std/min/max/slope/T-2/T-1/T0/设定偏差等特征是否启用必须版本化；训练侧有的字段，预测侧不得静默缺失后靠中位数补齐。
33. **更多数据不直接等于更高准确率**：解锁和准确性验收看独立批次、相关字段、时间对齐、标签、质量、覆盖与 OOD，不看原始点总数；冗余、错批、错工艺或超出模型 schema 的字段不能作为增益。
34. **历史上下文以证据窗对齐**：事件、质量、化验、维护和趋势摘要以生产/稳态证据窗口为基准，不得用任务创建时间代替历史发生时间。
35. **时序外发先安全变换**：完整原始序列默认不外发；只外发经过同坐标脱敏或验证的无量纲轨迹特征，current/T-1/T-2/rate/accel 与 actual 使用同一安全策略。

## 四、任务总表

### Phase 0 · 契约与事实写入闭环（P0）

| ID | 状态 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|
| D0 | ✅ | **V6.1 立项与施工图**：形成唯一状态源、源码证据、目标流程、接口/数据复用方案和验收矩阵。 | GPT-5.6 Sol，高推理 | 无 | 本文件与实现规格落库；`git diff --check` |
| B1 | ✅ GPT-5.6 Terra（中等推理；协调者集成复核） | **交接模板出口接线**：流水线首步增加“下载数据模板包”；直接调用既有 `handoverTemplate.exportAll()`，展示10张模板、保存位置和字段参考数量。 | GPT-5.6 Terra，中等推理 | D0 | TC61-TPL-001/002 |
| B2 | ✅ GPT-5.6 Sol（高推理；子代理实现，Claude Opus 5 协调者集成复核 2026-07-30） | **受控事实导入服务**：为已识别的 02/05/06 等批次类模板增加预览、逐行校验、来源声明、SHA 幂等和事务写入；落现有物料批/生产批次草稿/时间窗/对应关系表。 | GPT-5.6 Sol，高推理 | B1 | TC61-FACT-001～006 |
| B3 | ✅ GPT-5.6 Sol（高推理；子代理实现，Claude Opus 5 协调者集成复核 2026-07-30） | **批次草稿与幂等契约**：业务批号唯一；同文件重复导入阻断；失败整包回滚；草稿可补正、已确认批次锁定不可静默覆盖。 | GPT-5.6 Sol，高推理 | B2 | TC61-IDEM-001～004 |
| B4 | ✅ GPT-5.6 Sol（高推理；子代理后端实现，Claude Opus 5 协调者集成复核 2026-07-30） | **批次组装服务补齐**：对齐建议可显式生成/更新生产批次草稿；原料批、过程窗、化验血缘、产品批和质量事件校验后调用既有确认能力。 | GPT-5.6 Sol，高推理 | B2、B3 | TC61-BATCH-001～007 |
| B5 | ✅ GPT-5.6 Sol（子代理并行实现；Claude Opus 5 协调者补索引/专项、修流式 worker 泄漏并完成全门禁，2026-07-30） | **大批次流式摄入与查询性能门**：适配器→映射→质量→写库采用有界流/分块，避免完整样本常驻主进程；按批次/回执/时间窗设计覆盖索引与查询计划，建立 50 万行/200 万单元格/多回执百万测点基线。 | GPT-5.6 Sol，超高推理 | B2、B3 | TC61-SCALE-001～010 |
| B6 | ✅ GPT-5.6 Sol（高推理；协调者安全复核） | **来源档案与作用域映射底座**：建立版本化 source profile，登记来源系统、厂区/装置、工艺、文件名规则、sheet/layout、时区、质量码和单位约定；映射按 profile+process+raw tag 作用域发布，兼容迁移现有全局 exact 映射。 | GPT-5.6 Sol，高推理 | D0 | TC61-SOURCE-001～008 |
| B7 | ✅ GPT-5.6 Sol（高推理；子代理实现，Claude Opus 5 协调者安全复核 2026-07-30） | **可解释自动映射决策引擎**：按“已审批精确映射→受控模板→规范化位号/字段名/别名+单位量纲+工艺图谱候选”级联；返回 method、reason、evidence、候选和处置级别，只自动应用确定性规则。 | GPT-5.6 Sol，高推理 | B6 | TC61-AUTOMAP-001～010 |
| B8 | ✅ GPT-5.6 Sol（超高推理；子代理实现，Claude Opus 5 协调者迁移/安全复核并修正 v61 2026-07-30） | **映射版本、审计与安全回灌**：规则变更保留 revision/审批/影响范围，导入回执冻结使用版本；回灌按选定回执执行，同键异值/重复/单位冲突进入例外事实，不再 `INSERT OR IGNORE` 后删除证据。 | GPT-5.6 Sol，超高推理 | B6、B7 | TC61-MAPREV-001～009 |

### Phase 1 · 连续流水线工作台（P0）

| ID | 状态 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|
| P1 | ✅ Claude Sonnet 5（子代理后端实现；Claude Opus 5 协调者集成与复核，2026-07-30） | **流水线状态聚合器**：按选中的文件导入回执聚合识别、映射、质量、稳态、对齐、批次草稿/确认状态；刷新后从数据库事实恢复。 | GPT-5.6 Sol，高推理 | B2、B4 | TC61-STATE-001～005 |
| P2 | ✅ Claude Sonnet 5（子代理渲染层实现；Claude Opus 5 协调者集成与复核，2026-07-30） | **原地步骤面板**：六步均在流水线内展开；去除普通流程对 `dg.switchTab(...)` 的依赖；完成一步自动刷新并推进下一步。 | GPT-5.6 Terra，中等推理 | P1 | TC61-PIPE-001～006 |
| P3 | ✅ Claude Opus 5（协调者直接实现，2026-07-30；子代理配额受限） | **例外抽屉**：未映射、质量异常、稳态候选、对齐歧义原地处理；关闭后恢复原导入回执、原步骤和滚动位置。 | GPT-5.6 Terra，中等推理 | P1、P2 | TC61-EXC-001～005 |
| P4 | ✅ Claude Sonnet 5（子代理渲染层实现；Claude Opus 5 协调者集成、安全与治理门收口，2026-07-30） | **生产批次组装面板**：展示草稿批次卡、来源证据、置信度和阻断项；允许受控修正并人工确认，禁止缺事实强制通过。 | GPT-5.6 Sol，高推理 + Terra UI | B4、P2 | TC61-UIBATCH-001～006 |
| P5 | ✅ Claude Sonnet 5（子代理渲染层实现；Claude Opus 5 协调者集成与复核，2026-07-30） | **批次列表内嵌**：流水线末步显示“草稿/待确认/已确认”生产批次，支持筛选、详情和继续处理；不再只有“已确认空列表”。 | GPT-5.6 Terra，中等推理 | P4 | TC61-LIST-001～004 |
| P6 | ✅ Claude Sonnet 5（子代理渲染层实现；Claude Opus 5 协调者 IPC 接线、集成与安全复核，2026-07-30） | **普通操作员三步导入面板**：选文件后自动识别来源/模板/工艺/布局并显示“自动处理、需确认、已阻断”摘要；operator 不显示 field_code、scale/offset 和手工表头签名，只处理例外后确认。 | GPT-5.6 Terra，中等推理 | B6、B7、P1、P3 | TC61-EASY-001～009 |
| P7 | ✅ GPT-5.6 Terra（渲染层与 i18n）+ GPT-5.6 Sol（版本治理后端）+ GPT-5.6 Sol 协调者（集成、安全复核与全门禁，2026-07-30） | **管理员数据源接入配置台**：首次未知来源由 admin 批量复核候选、配置单位换算/图谱绑定、发布 source profile 与映射版本；后续同来源自动复用，支持停用、影响预览和回滚。 | GPT-5.6 Terra，中等推理 + Sol 复核 | B6～B8 | TC61-ONBOARD-001～008 |
| P8 | ✅ GPT-5.6 Sol（子代理实现，协调者补齐 LIMS 复用并完成全门禁，2026-07-30） | **DCS/LIMS 统一例外与规则沉淀**：将 UNMAPPED/AMBIGUOUS/UNIT_CONFLICT/PROCESS_CONFLICT/UNBOUND_FIELD/TEMPLATE_DRIFT/DUPLICATE_CONFLICT 统一进入可恢复队列；DCS 与 LIMS 人工确认均可受控沉淀复用。 | GPT-5.6 Sol，高推理 + Terra UI | B7、B8、P3 | TC61-MAPEXC-001～010 |

### Phase 2 · 任务创建与权限分层（P0/P1）

| ID | 状态 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|
| T1 | ✅ GPT-5.6 Sol（子代理实现，协调者复核修正并完成全门禁，2026-07-30） | **流水线原地一键建任务**：确认批次后直接创建并显示结果；自动绑定 `production_batch_id`、选择最高置信度过程窗、灌入任务上下文并记录血缘。 | GPT-5.6 Sol，高推理 | P4、P5 | TC61-TASK-001～005 |
| T2 | ✅ GPT-5.6 Sol（子代理实现，协调者集成修正并完成全门禁，2026-07-30） | **普通新建任务分流**：DEVELOPMENT 可建未绑批次任务并明确降级标识；PRODUCTION 弹窗必须选择已确认批次，或引导回流水线，不再提交后才报错。 | GPT-5.6 Terra，中等推理 | T1 | TC61-TASK-006～009 |
| R1 | ✅ GPT-5.6 Sol（协调者直接实现并完成全门禁，2026-07-30） | **隐藏普通用户专家菜单**：operator 不显示“专家工具”按钮；admin 显示“高级数据工具”，其中保留跨批次诊断功能。服务端鉴权不因隐藏按钮而放松。 | GPT-5.6 Terra，中等推理 | P2、P3 | TC61-RBAC-001～004 |
| R2 | ✅ GPT-5.6 Sol（术语/空态清理、陈旧测试修正与全门禁，2026-07-30） | **术语与空状态统一**：全 UI 将文件回执与生产批次区分；空状态给出下一动作，不再出现“请去 F2”等开发代号。执行模型：GPT-5.6 Sol，中等推理；本轮先全局清理面向用户的阶段开发代号并建立防回归门禁，不提前宣称尚未完成的批次闭环。 | GPT-5.6 Terra，中等推理 | P5、R1 | TC61-WORD-001～004 |
| R3 | ✅ GPT-5.6 Sol（子代理实现，协调者集成修正并完成全门禁，2026-07-30） | **生产批次 ACL 与责任人模型**：把 production batch 纳入统一实体访问；按厂区/装置/工艺范围限制 list/card/create-task/overlay/bind/export；批次建任务显式分配责任人/执行人，不再固定“调用者=所有者”。 | GPT-5.6 Sol，高推理 | B4、T1 | TC61-BACL-001～009 |
| R4 | ✅ GPT-5.6 Sol（子代理实现，协调者收紧作用域并完成全门禁，2026-07-30） | **角色闭锁解除**：operator 可进入授权范围的连续流水线并看到/继续自己的批次任务；管理页签与高危写仍隐藏/阻断；补 admin 代建后分派给 operator 的闭环。 | GPT-5.6 Terra，中等推理 + Sol 复核 | R3、P2、T2 | TC61-ROLE-001～006 |
| R5 | ✅ Claude Opus 5（协调者直接实现并完成全门禁，2026-07-31；v69 生命周期四列 + 交付报告实体；void/supersede 语义裁定并落地；TC61-BLIFE-001～007，判别力自证 3 项） | **批次纠错与交付语义**：确认“已确认批次可否作废”的业务规则；实现 void/supersede 或明确永久锁定，补批次报告实体、独立导出、字符串 ID 和审计。 | GPT-5.6 Sol，高推理 | R3 | TC61-BLIFE-001～007 |

### Phase 3 · 批次感知的 ML 与证据口径（P0/P1）

| ID | 状态 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|
| M1 | ✅ GPT-5.6 Sol（子代理实现，协调者复核修正并完成全门禁，2026-07-30） | **能力门槛契约与影响矩阵**：逐项登记 ML 训练、SINDy、聚类、DAG、TrustScore、SOP、模型资格和反哺语料的统计单位、独立性要求、阈值来源、降级行为与 UI 文案；禁止继续共用一个 `sample_count`。 | GPT-5.6 Sol，高推理 | B4 | TC61-MLGATE-001～006 |
| M2 | ✅ GPT-5.6 Sol（子代理实现，协调者集成修正并完成全门禁，2026-07-30） | **批次感知训练样本身份**：任务样本与稳态/化验配对样本统一携带 `production_batch_id`、window/time、来源血缘和质量等级；同批任务去重/权重归一，`group_batch` 强制按真实批次切分并阻断批次泄漏。 | GPT-5.6 Sol，高推理 | B4、T1 | TC61-MLDATA-001～008 |
| M3 | ✅ GPT-5.6 Sol（子代理实现，协调者修正证据去重/授权并完成全门禁，2026-07-30） | **有效样本与能力解锁聚合器**：服务端派生“有效窗口/样本、独立批次、每目标标签、时间/原料/工况覆盖、质量阻断、OOD”多维就绪度；驾驶舱和 ML 监控展示缺口及下一动作。 | GPT-5.6 Sol，高推理 + Terra UI | M1、M2 | TC61-MLREADY-001～007 |
| M4 | ✅ GPT-5.6 Sol（协调者实现并与 M3 聚合器交叉复核，2026-07-30） | **衍生统计口径修正**：训练哨兵改用真实来源与批次异常；SOP、TrustScore、DAG、匿名性风险按各自证据事件计数并增加独立批次去重，不得统一替换为原始点数。 | GPT-5.6 Sol，高推理 | M1、M2 | TC61-METRIC-001～008 |
| M5 | ✅ GPT-5.6 Sol（子代理并行实现；Claude Opus 5 协调者修正连坐失效、补专项并完成全门禁，2026-07-30） | **样本血缘与失效传播**：建立上游回执/批次/窗口/标签到 ML 池、训练运行、模型资格和派生产物的可追踪消费关系；删除、撤销、降级时阻断或作废并可重建。 | GPT-5.6 Sol，高推理 | M2、M3 | TC61-MLLINEAGE-001～007 |
| M6 | ✅ Claude Opus 5（协调者直接实现并完成全门禁，2026-07-31；四条入口统一闸门 + 收据 + 研发隔离；TC61-MLADMIT-001～010，判别力自证 3 项） | **统一正式训练准入**：任务、Excel、稳态窗、标签配对全部先形成冻结 candidate；正式入口强制 `evaluateCandidateAdmission(FORMAL)`、原子消费 candidate、写 `model_training_runs` 和审计，再调用 ML；实验训练明确隔离。 | GPT-5.6 Sol，超高推理 | M2、M5 | TC61-MLADMIT-001～010 |
| M7 | ✅ Kimi-K3 首轮实现 → Claude Opus 5 协调者复核退回、整改并收口（2026-07-31：审出并修复 3 项 P0、3 项 P1 及 7 项次要缺陷；TC61-DQOBS 扩至 001～015，整链 `verify` exit 0） | **质量门与观测版本接线**：historian 导入后执行 H1 正式评估；缺必需稳态键不得成窗；canonical observation 与多回执来源/冲突修订分离，批次质量取受控范围最差等级。 | GPT-5.6 Sol，超高推理 | B2、B4、B8 | TC61-DQOBS-001～010 |
| M8 | ✅ Claude Opus 5（协调者直接实现并完成全门禁，2026-07-31；递归白名单 + 真实核心键 + Token/字节双硬门 + 会话累计账本 + fail-closed；TC61-OUTBOUND-001～012，判别力自证 3 项） | **批次外发上下文信封**：只允许聚合证据进入云端上下文；按当前六层嵌套 DTO 递归执行字段白名单和 Token+字节双硬门，current/T-1/T-2/rate/accel 与 actual 同策略脱敏；记录裁剪清单/哈希/Token/成本，两段式和工具轮计入总会话预算。 | GPT-5.6 Sol，超高推理 | M2、M3 | TC61-OUTBOUND-001～012 |
| M9 | ✅ Kimi-K3 首轮实现 → Claude Opus 5 协调者独立复核并修复收口（2026-07-31：审出并修复 1 项 P0 跨语言阻断泄漏、1 项 P1 降级判据与契约自相矛盾；专项扩至 TC61-WINFEAT-001～013 + v57-m5 漂移用例，判别力自证 3 项，整链 `verify` exit 0） | **稳态窗任务特征契约对齐**：定义并版本化 mean/std/min/max/slope/n、T-2/T-1/T0、setpoint deviation 和周期特征；任务落表、六层包、ML 训练/预测使用同一 schema，缺特征显式说明，不再训练有 `__std` 而预测静默缺失。 | GPT-5.6 Sol，超高推理 | M2、M7 | TC61-WINFEAT-001～013 |
| M10 | ✅ Claude Opus 5（协调者直接实现并完成全门禁，2026-07-31；v67 三列 + 单一解析口径 + 事件/统计两条消费链改口径；TC61-EVTIME-001～007，判别力自证 3 项） | **历史证据时间轴对齐**：任务保存标准 evidence_window_start/end；事件、质量、化验、维护、趋势和血缘按该窗口查询，禁止以任务创建时间替代历史发生时间。 | GPT-5.6 Sol，高推理 | B4、M2 | TC61-EVTIME-001～007 |
| M11 | ✅ Claude Opus 5（协调者直接实现并完成全门禁，2026-07-31；批次分组留出 + 配对自助显著性 + 四态判定 + 不可比标记；TC61-ACCURACY-001～010，判别力自证 3 项） | **自动任务准确性对照验收**：按真实生产批次分组留出，对比手工快照、当前 mean、mean+std/min/max/slope 和安全轨迹特征；固定 MAE/RMSE、区间覆盖、OOD、规则命中及字段缺失率，只有统计显著改善才能宣称准确率提升。 | GPT-5.6 Sol，超高推理 | M3、M7、M9、M10 | TC61-ACCURACY-001～010 |

### Phase 4 · DXF 编辑模式与原子写入（P0/P1）

| ID | 状态 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|
| X1 | ✅ GPT-5.6 Terra（中等推理；子代理前端实现，Claude Opus 5 协调者安全复核 2026-07-30） | **DXF 入口归位**：从只读工具栏移入编辑模式；入口和确认动作双重校验 `_pgEditMode`、管理员角色、许可证与 `graph.edit` token；存在未保存图谱变更时要求先保存或取消。 | GPT-5.6 Terra，中等推理 + Sol 复核 | D0 | TC61-DXF-001～004 |
| X2 | ✅ GPT-5.6 Sol（高推理；子代理后端实现，Claude Opus 5 协调者 IPC/安全集成 2026-07-30） | **DXF 单事务提交**：前端一次提交候选节点、边和临时 ID 映射；后端解析映射并在一个 SQLite 事务内写入，任一节点/边失败整体回滚，审计记录真实操作者、文件哈希和数量。 | GPT-5.6 Sol，高推理 | X1 | TC61-DXF-005～009 |
| X3 | ✅ GPT-5.6 Sol（子代理并行实现；Claude Opus 5 协调者复核、接入门禁链，2026-07-30） | **DXF 工艺归属与输入边界**：提交绑定当前 `process_code` 并校验编辑范围；增加 strict schema、节点/边数量、有限坐标、名称长度、枚举、文件句柄/哈希和端点完整性校验。 | GPT-5.6 Sol，高推理 | X2、R3 | TC61-DXF-010～015 |
| X4 | ✅ Claude Opus 5（2026-07-31；同步解析移出主线程 + 超时/取消/失败恢复 + 候选预览不破坏原画布，TC61-DXF-016～022，判别力自证 4 项；键盘与双语并入 Q2 已过 `test:ui`） | **DXF 稳定性与交互验收**：同步解析移出 Electron 主线程或采用工作线程；覆盖取消、失败恢复、重复提交、超大/恶意文件、键盘与双语，保证候选预览不破坏原画布。 | GPT-5.6 Sol，高推理 + Terra UI | X3 | TC61-DXF-016～021 |

### Phase 5 · 稳定性、可访问性与交付门（P1）

| ID | 状态 | 任务 | 负责模型建议 | 依赖 | 完成门 |
|---|---|---|---|---|---|
| UX1 | ✅ GPT-5.6 Sol（布局复核、抽屉偏移修正与 UI 全门禁，2026-07-30） | **顶部状态栏去重**：移除与底部状态栏重复的开发环境、ML 状态、活动账套常驻横栏及 28px 布局占位；保留运行模式订阅、侧栏模式门、ML 健康检测和沙箱警示横幅。 | GPT-5.6 Sol，中等推理（Codex） | 无 | SA2 静态契约 + renderer 门禁 + UI 冒烟 |
| Q1 | ✅ GLM-5.2 首轮实现 → Claude Opus 5 协调者复核、修复并收口（2026-07-31：专项从未跑通过；修语法错误、三处夹具/API 与真实实现不符、逃生分支，另修 IPC 幂等回放绕过能力令牌的鉴权顺序缺陷；TC61-RECOVER-001～006 全过，整链 `verify` exit 0） | **中断恢复与重复点击防护**：刷新、切页、关闭应用后可从事实恢复；导入/确认/建任务防重复提交；超时后可安全重试。 | GPT-5.6 Sol，高推理 | P1～T2 | TC61-RECOVER-001～006 |
| Q2 | ✅ Claude Opus 5（2026-07-31；委托层键盘等价触发 + 命名界面补可聚焦 + 可达性普查入门禁 + 键盘/响应式/字号/主题真实 DOM 验收，`test:ui` 0 失败 0 警告）。**X4 并入的「候选预览不破坏原画布」仍未验证，见 X4 条目** | **键盘、响应式与双语验收**：步骤、抽屉、表格和批次卡支持键盘；中英文、亮暗主题、100%/125% 字号和窄窗通过。 | GPT-5.6 Terra，中等推理 | R1、R2 | TC61-A11Y-001～006 |
| Q3 | ✅ Claude Opus 5（2026-07-31；全链跑通并发现修复 P0 断链——`batch_process_windows.steady_state_window_id` 全仓只写 NULL，化验配对/六步状态/批次质量摘要/ML 就绪度四条下游链恒空；TC61-E2E-001～008 + 七类反例，判别力自证 3 项，`verify` exit 0） | **全链 E2E 与数据工厂验收**：以离线模板+DCS+LIMS 文件跑通“回执→生产批次→任务→批次分组训练”，注入歧义、重复、坏行、同批重复任务、批次泄漏、DXF 边提交失败和事务失败反例。 | GPT-5.6 Sol，高推理 | 全部实现项 | `npm run verify`、`npm run test:ui`、V6.1 E2E |
| Q4 | ✅ Claude Opus 5（2026-07-31；V6.1 操作手册落地——用户流程/对象词汇表/模板说明/管理员工具/故障恢复五节齐备，未实现项就地标注；新增 `scripts/doc-link-check.js` 活跃范围零断链门并入 `verify:body`，判别力自证 1 项） | **文档与操作手册收口**：更新用户流程、对象词汇表、模板说明、管理员工具说明和故障恢复步骤。 | GPT-5.6 Terra，中等推理 | Q3 | docs-truth + 文档链接检查 |

## 五、优先级与阻断关系

- **P0 阻断项**：B2～B8、P1、P2、P4～P6、P8、T1、T2、R3、R4、M1～M3、M5～M10、X1～X3。未完成前不得宣称“文件导入后可形成生产批次并一键建任务”，也不得宣称“无经验操作员可低干预导入”或用现有通用样本数宣称批次感知 ML 已就绪。
- **P1 必做项**：B1、P3、P7、R1、R2、R5、M4、M11、X4、Q1～Q4。未完成前只能视为内部可用，不满足普通操作员交付标准，也不得宣称自动任务已提高准确率。
- B2/B3/B4 是事实链底座，必须先于“隐藏专家菜单”；否则会把现有唯一操作入口隐藏掉。
- B6/B7 是低干预入口底座；P6 不得在前端伪造“自动识别”，必须消费服务端来源档案和映射决策。B8/P8 完成前，映射变更和异常回灌不得作为生产可追溯闭环宣称完成。
- P2/P3/P4 完成且经过独立复验后，R1 才允许把 operator 的专家入口隐藏。
- M2 是 M3/M4/M5 的身份底座；未携带真实 `production_batch_id` 前不得启用 `group_batch` 资格声明。
- M9 已落地 winfeat.v1 契约：稳态窗任务的 mean/std 落表、训练与预测特征已版本化对齐，缺失显式降级（降级判据按契约声明的 `missing_policy`，不是特征族），契约漂移在 ML 服务边界 fail-closed 转异常、单列 `ML_FEATURE_SCHEMA_DRIFT` 原因码；但 source/sink/sample 路由未落 std 的缺口仍是契约内声明的保留位，6 处硬编码后缀清单尚未收编到注册表，且 M11 通过真实批次留出前不得对外宣称比手工任务更准。
- X1/X2 是 DXF 写安全阻断项；完成前 DXF 不应作为只读模式下的正式图谱写入口对外宣称可用。
- R3/R4 是角色可达性与数据隔离共同底座；不能靠开放页面解决闭锁，也不能靠隐藏页面代替批次 ACL。
- M6/M7 完成前，现有 ML 池只能视为研发/历史兼容数据池，不得作为生产训练准入已闭环的证据。
- 任何需要新增迁移的实现必须重新读取 `VERSIONED_MIGRATIONS` 实际 head，从 head+1 连续登记，并补 `LATEST_PACK_ARTIFACTS {drop,check}`；本规划不预占迁移号。

## 六、每任务统一完成标准

1. 开工前本文件占位并写明实际模型、推理强度、范围和共享文件所有权。
2. 源码、IPC、preload、页面和数据库事实一致；不得用只读建议、测试夹具或前端假数据冒充生产批次。
3. 新写操作具备服务端鉴权、输入 schema、事务、审计、幂等/重复点击保护和人语错误。
4. 新文案同步 `en.js`，动态内容 `escapeHtml()`，数值显式解析并拒绝非有限值。
5. 专项测试通过后，协调者独立执行 `npm run verify`；涉及 UI 的任务同时执行 `npm run test:ui`。
6. 完成记录必须追加：实际修改文件、门禁结果、数据迁移/兼容性结论、仍待人工确认项。
7. 协调者不 commit/push；由项目负责人手动处理 Git。

## 七、完成记录

### 2026-07-31 · M10 历史证据时间轴对齐（Claude Opus 5 协调者直接实现）

**被测缺陷（本轮读源码实测确认，非文档转述）**

- `task-context-builder.buildEventTimeline(taskId, taskDetail.task.created_at)` 拿**任务创建时间**当历史参考时间，取它 ±24h 的 `process_events`。稳态窗任务的数据可能是数周前的，任务今天才落库——查出来的是「今天前后的事件」，与这批数据毫无关系，却作为它的工况事件背景进入六层包。这是裁定 34 与 PLAN §8.9 末段点名的那条链路。
- **任务上根本没有「这批数据发生在什么时候」这一列**。`analysis_tasks` 的 30 余列里没有任何证据窗字段，所以下游消费方除了 `created_at` 之外无据可依——错的不只是那一处调用，是整条链路缺一个事实。
- 附带查实：`buildEventTimeline` 在 `referenceTime` 缺失时会**开着 `includeDeviceLevel` 且不带任何时间边界**，把该装置有史以来的全部事件倒进上下文。手工任务走的正是这条分支。

**交付**

- **v67 迁移**：`analysis_tasks` 加 `evidence_window_start` / `evidence_window_end` / `evidence_window_source` 三列 + `idx_analysis_tasks_evidence_window`。三列均为裸列（与 v47 的 4 列同理：SQLite 的 `DROP COLUMN` 不允许删被外键引用的列，挂 FK 会让反向脚本只能靠重建 `analysis_tasks` 回退）。`V67_REVERSE_SQL` 先摘索引再摘列（顺序反了 SQLite 直接拒绝），已登记 `LATEST_PACK_ARTIFACTS`。
- **存量回填与写侧同规则，不臆造**：稳态窗任务按 `steady_state_windows.task_id` 取 `MIN(win_start)/MAX(win_end)`；生产批次任务**逐字复刻** `production-batch-task-service.prepare()` 的 `ORDER BY confidence DESC, window_end DESC, id DESC LIMIT 1`，回填出的窗与该任务当初实际取数的窗一致。两者都不命中 → 三列保持 NULL。**绝不用 `created_at` 兜底**——那正是本项要消灭的口径，写进列里只是把「不知道」伪装成「知道」。迁移自带不变式守卫：半窗、倒挂窗、未知 source 一律 loud 失败。
- **`src/services/task-evidence-window.ts`（新建）= 唯一口径**：`persistTaskEvidenceWindow`（写侧，建任务同事务内，且只在列为空时写——T1 的幂等重放不得二次改写证据时间）+ `resolveTaskEvidenceWindow`（读侧，列 → 稳态窗 → 批次过程窗 → `source:'none'` 四级）+ `expandEvidenceWindow`（扩边）。全模块**可执行代码里不出现 `created_at`**，并由专项以源码断言钉死。
- **两处写侧接线**：`historian-import-service` 的 `confirmWindows(mode='task')` 与 `productionBatchTaskService.create()`，均在既有事务内落窗。
- **两条读侧消费链改口径**：① 事件时间线以证据窗 ±24h 为查询区间，无窗时只取显式绑定到本任务的事件（不再倒灌装置级），且空结果的自然语言**如实说明范围受限**，不让「查不到」被读成「该时段无事件」；② `getFieldHistoricalPercentiles` 新增可选 `asOf`，`attachFieldStats` 传证据窗末——`recent_mean` 原本是「相对当下的最近 10 点」，对三个月前的证据窗等于**用未来解释过去**。任务实例值那条退路按 `task_id` 近似时序、无可靠时间列，故不做截断，并在注释中如实说明，不假装它也按时间对齐。
- **顺带修一处静默错筛（源码，非测试）**：`eventRepository.list` 的时间边界是**裸字符串比较**，而 `started_at` 库里 `'T'` 分隔与空格分隔混存，`'T'`(0x54) > `' '`(0x20)——同一时刻的两种写法会落到边界两侧被静默错筛。已把两边统一归一化为「去 'T'、截到秒」后再比，并在注释里说明该归一化放弃了时间索引（本表是任务级小表，错筛的代价远高于扫描）。

**刻意不做的两件事（写在这里，避免后续误判为遗漏）**

- **不把 `evidence_window` 加进 `TaskContextPackage`**。该结构是外发六层包，加字段等于在 M8（外发信封白名单与双硬门）落地前擅自加宽外发面。证据窗是生产时间表，属敏感语义。M8 开工时按白名单统一决定是否放行。
- **不为证据窗新增 IPC/preload 出口**。当前无界面消费方，为此造后端专用契约例外正是 F-35 批评过的欠账。

**门禁**

- 专项 `npm run test:v61-m10-evidence-time`：TC61-EVTIME-001～007 全过，exit 0；已接入 `verify:body`（挂在 `test:v61-q1-recovery` 之后）。
- 协调者完整 `npm run verify` **退出码 0**，主回归 `1228/0/29`（本专项为独立进程，不计入该计数）。docs-truth、i18n、design lint、IPC 契约、preload 治理、退出码普查等整链门全绿。
- **未跑 `npm run test:ui`**：本轮零渲染层改动（`git status` 可核），按共同契约的分级验证不重复长跑 UI 冒烟。
- **判别力自证（三项，逐个改坏 → 确认变红 → 还原 → exit 0）**：① 把事件参考时间改回「当下 ±24h」→ 005 红（窗内事件取不到）；② 关掉 `asOf` 截断 → 007 红（`recent_mean` 被窗后数据顶到 900.2）；③ 摘掉生产批次任务的写侧落列 → 003 红（落到低置信度诱饵窗）。夹具刻意造三类事件（窗内 / 窗前 12h / 任务创建时刻附近离窗 90 天）与两个置信度不同的过程窗，旧口径必然「取到第三类、漏掉前两类、选错窗」，任一方向断反都会红。

**数据库**：迁移 head `v66 → v67`。v67 不建表、不改既有列语义、不动任何业务行的值，对存量库无损；反向摘除已由 SM2 场景 1 实测。

**修改文件**：`src/main/db-migrations.ts`（v67 + 反向 + 校验）、`src/services/task-evidence-window.ts`（新建）、`src/services/task-context-builder.ts`、`src/services/production-batch-task-service.ts`、`src/services/historian-import-service.ts`、`src/repositories/event-repository.ts`、`src/repositories/process-repository.ts`、`test/v61-m10-evidence-time.js`（新建）、`test/run-tests.js`（`LATEST_PACK_ARTIFACTS` 登记 v67）、`package.json`、`docs/CURRENT_BASELINE.md`、本文件。

**仍待人工确认**：证据窗只对「稳态窗任务」与「生产批次任务」两条自动路径成立；手工任务按设计保持无窗，其历史上下文范围受限一事目前只在自然语言里声明，**界面尚无提示**（属 Q2 范围）。事件 ±24h 的边距是沿用既有 P0-A4 口径的工程默认值，不是现场标定值；不同装置的诱因/后效时间尺度是否合适，需现场工艺确认。`asOf` 截断只覆盖 historian 侧，任务实例值退路仍是全历史近似。协调者未执行 commit/push。

### 2026-07-31 · Q4 文档与操作手册收口（Claude Opus 5 协调者直接实现）

**被测缺陷**

V6.1 把整条数据工厂主线做完了，但**没有一份面向操作员的文档**：`docs/V6.1/` 下只有 PLAN、list 和接手提示词，全是给实施者看的。现场拿到的是一套"能跑但没人知道怎么跑"的系统。同时，全仓 Markdown 的相对链接**从未被校验过**——实测 232 份文档里有 94 条链接指向不存在的文件。

**交付**

- **`docs/V6.1/操作手册-数据工厂与生产批次闭环.md`（新建）**，八节：
  ① **对象词汇表**——12 个名词逐条给出"它是什么"**和"它不是什么"**。后一列才是重点：现场"批次"一词同时指导入回执、原料批次、生产批次三样东西，不把它们钉开，后面所有沟通都是错的。
  ② **主线操作流程**——六步流水线（`source→template→mapping→quality→steady_state→batch_assembly`）+ 建任务 + 化验时滞配对，含质量等级 × 训练用途的完整准入真值表。
  ③ 界面导航速查（标注为按源码导航结构整理、未逐控件运行态复核）。
  ④ **模板说明**——10 个模板的"一行代表什么"和业务键，加 5 条会导致整份文件被拒的填报纪律。
  ⑤ **管理员工具**——备份恢复、更新回滚、映射版本审批、训练候选批准等；**批次作废/被取代与批次报告文件导出两项就地标注为"尚无入口/未实现"**，不含糊过去。
  ⑥ 稳态窗归属规则（Q3 新增行为）与歧义处理步骤。
  ⑦ **故障与恢复速查**——按导入/映射/训练准入/稳态窗与批次/DXF 五类列出真实错误码与处置动作，先讲清"失败不留残留、重复点击安全、阻断不等于故障"三条通用原则。
  ⑧ 手册自身边界的如实声明。
- **`scripts/doc-link-check.js`（新建）并入 `verify:body`**：校验仓库内相对链接是否真的存在，剥离锚点、查询串与 `:行号` 后缀，相对路径失败再按仓库根兜底（历史文档大量写成 `src/...`，为此判红只是噪声）。**分级门禁**：活跃范围（`CLAUDE.md`/`AGENTS.md`/`docs` 顶层/V6.x/reference/交付文档）**必须零断链**；已收口版本目录（V2.0～V5.9、deprecated）只报告不 gate——那些文档记录的是当时的事实，里面指向早已退役文件的链接是**历史正确**的，改写它们等于篡改记录。当前：活跃范围 0，历史范围 30。

**判别力自证**：在手册里插入一条指向不存在文件的链接 → 立即红并精确报出 `文件:行 → 目标`；删除后复绿。

**门禁**：`npm run test:docs-truth` 通过（34 项任务状态、19 条源码断言、DDL 事实源 184 表 / 2057 列）；`npm run test:doc-links` 活跃范围零断链；`npm run verify` **exit 0**。

**修改文件**：`docs/V6.1/操作手册-数据工厂与生产批次闭环.md`（新建）、`scripts/doc-link-check.js`（新建）、`package.json`、`CLAUDE.md`（仅加一条路由）、`docs/CURRENT_BASELINE.md`、本文件。

**仍待人工确认**：① 手册第三节的界面导航按 `src/renderer/index.html` 结构整理，**未逐控件在运行态复核**；页内控件的确切位置与文案需现场走一遍确认。② 手册只覆盖数据工厂主线，决策分析、经济推演、放大推演、沙盘培训四条线**没有操作手册**，属后续版本范围。③ 历史范围 30 条断链保持原样，是有意为之，不是欠账。④ 协调者未执行 commit/push。

### 2026-07-31 · Q3 全链 E2E 与数据工厂验收（Claude Opus 5 协调者直接实现）

**被测缺陷（本轮全链实测确认，非文档转述）——P0 断链**

`batch_process_windows.steady_state_window_id` 这一列，**全仓只有一个写入点**（受控模板 05 的 `handover-batch-ingestion-repository`），而那里它被**硬编码写 NULL**；没有任何一处 UPDATE 会把它改成非空。也就是说「DCS 回执的稳态窗 ↔ 生产批次」这条关联**从未在生产上建立过**。四个消费者因此恒空：

- `pairLabelsWithFeatures`：`production_batch_count` 恒为 0 → 每条化验值都落 unpaired。**「化验时滞配对入池」这条链在生产上一次都没成功过**，界面上表现为"配对不出东西"，而不是报错。
- `pipeline-state-service`：三表 JOIN 取不到关联生产批次，六步流水线的批次组装步骤永远不完成。
- `batch-quality-summary.resolveScopeReceiptIds`：批次质量摘要溯不回 DCS 回执。
- `ml-readiness-service`：窗证据恒空，就绪度被系统性低估。

这条断链单看任何一个模块的专项测试都发现不了——每个模块自己的用例都用夹具把那一列填好了。**它只在把整条链真的接起来跑时才暴露**，这正是 Q3 的价值。

**交付**

- **`src/services/steady-window-batch-link-service.ts`（新建）**：补上那个缺失的写入点。归属规则**只用包含关系，不猜**——稳态窗 [s,e] 必须被同工艺生产周期窗 [S,E] 完整包含（S ≤ s 且 e ≤ E）才算归属；仅重叠不算，横跨两个周期的窗不属于其中任何一个。命中 0 个 → `NO_MATCH`，命中 ≥2 个 → `AMBIGUOUS`，**两者都不写库**，与下游 `production_batch_count !== 1` 的防泄漏口径同源。链接行主键由窗 ID 派生（`steady-link:<window_id>`），重复确认复用同一行。
- **接入 `confirmWindows` 两种模式**，且与"标记 confirmed"**同事务**——确认成功而链接丢失，正是上面那种"没有报错的静默失效"。返回值新增 `batch_link` 汇总（`linked/already_linked/ambiguous/unmatched` + 候选批次明细），归属歧义时给操作员**可读告警并要求先改准生产周期边界**，优先级高于"无标签"告警。
- **`test/v61-q3-full-chain-e2e.js`（新建，TC61-E2E-001～008 + NEG-1～7）**：真实迁移库上从**离线模板包导出**开始，受控事实 02/05/06 → 回执与生产批次谱系 → DCS 宽表导入 → 稳态窗识别 → 质量评估定级 → 正式训练准入（含 B 级专家批准）→ 稳态窗链接 → LIMS 化验导入 → 时滞配对入池 → 批次确认 → 建任务，每步调真实服务入口，夹具只造前置条件。
- **七类反例全部注入**：①歧义（一列命中多个字段候选 → `BLOCKED/AMBIGUOUS_MATCH`，不自动选边）；②重复（同 SHA 再导被拒，只留一个回执）；③坏行（整文件阻断，回执与领域事实零残留）；④同批重复任务（服务端去重，只留一个）；⑤批次泄漏（稳态窗同时落在两个生产周期内 → 拒绝归属、不写链接行，其上化验值留在未配对队列）；⑥DXF 边提交失败（整事务回滚，且**回执/批次/任务/链接四类事实一个都不动**，移除故障后可无残留重试）；⑦事务失败（导入中途失败零残留，失败文件的 SHA 不登记，同一文件可安全重试）。

**判别力自证（三项，改坏→红→还原→绿）**：① 摘掉 `confirmWindows` 里的链接调用 → TC-006 红（`linked` 0≠1）；② 歧义时改成任选第一个 → NEG-5 红；③ 链接行主键改成随机 → TC-006 幂等断言红（`LINKED`≠`ALREADY_LINKED`）。三项还原后全绿。

**实现期自查（两处如实登记）**：① 首版 DCS 夹具用**恒定值**序列，被质量门的"传感器卡死"探测器判 major → C 级，正式训练准入直接挡死。这不是质量门的错——恒定值在现场就该报警；改为确定性小噪声后评为 B 级。② 化验序列只有 1 个点时质量门判 D（时间戳不足），补到 3 条后为 A/B。两处都说明**夹具必须像真实数据，否则测的是自己造的假前提**。

**ML 边界（如实声明）**：`confirmWindows('ml_pool')` 与 `pairLabelsWithFeatures(commit)` 会真调 Python ML 服务。本专项对 `mlBridgeService.trainFromSamples` 做替身并**捕获真实入池样本**——样本的批次身份、标签值、特征列、来源种类仍是被断言对象，但 **Python 训练本身不在本专项覆盖内**（group_batch 切分的防泄漏由 M2 的 `test/v61-m2-group-batch-runtime.py` 在真实引擎上覆盖）。

**门禁**：`npm run verify` **exit 0**，主回归 `通过 1228 / 失败 0 / 跳过 29`，`test:v61-q3-full-chain` 已并入 `verify:body`。

**修改文件**：`src/services/steady-window-batch-link-service.ts`（新建）、`src/services/historian-import-service.ts`（链接接线 + `SteadyLinkSummary` + 返回类型）、`test/v61-q3-full-chain-e2e.js`（新建）、`package.json`、`docs/CURRENT_BASELINE.md`、本文件。

**仍待人工确认**：① 归属规则采用**严格包含**，是本轮为"不编造归属"选的保守口径；现场若存在稳态窗跨越切塔时刻的正常工况，会表现为 `unmatched` 增多，需要工艺侧确认是放宽为"重叠占比阈值"还是维持保守——**在有现场数据之前不得擅自放宽**。② 链接只在"确认稳态窗"时发生；对**先确认窗、后补生产周期**的顺序，现有链接不会自动回补，需要重新确认或后续补一个回灌入口。③ 本轮未跑 `npm run test:ui`（Q3 的改动不涉及渲染层，UI 门禁在 Q2 已过）。④ 协调者未执行 commit/push。

### 2026-07-31 · Q2 键盘、响应式与双语验收（Claude Opus 5 协调者直接实现）

**被测缺陷（本轮实测普查确认，非文档转述）**

渲染层交互全走 `gwAction` 事件委托（P1-4 的产物，委托本身没问题），但**宿主标签决定键盘能不能够到**：940 处挂在 `<button>` 上没问题，另有 **89 处挂在 `<div>`/`<span>`/`<tr>` 上——默认不可聚焦，Tab 到不了，屏幕阅读器也读不出这是个控件**。

更隐蔽的一层：**光补 `tabindex` 没用**。委托层只监听 `click`，聚焦的 `<div>` 上按 Enter **不会**合成 click。用户能看到焦点框却按不动——比根本聚焦不到更容易误判成程序卡死。

**交付**

- **委托层键盘等价触发**（`ui-components.js` 一处改动覆盖全部）：Enter/Space 对**非原生可聚焦宿主**补合成派发。两个细节都是必须的：① 只对非原生控件补——否则浏览器合成的 click 加上这里再补一次 = 双击语义，会重复提交；② Space 必须 `preventDefault`，否则页面同时滚一屏。派发时传**真实事件**而非合成对象——动作处理器可能调 `preventDefault`，给个假 ev 会在键盘路径上抛 "not a function"，而那是只有键盘用户才会踩到的坑。
- **Q2 命名界面 8 处补 `tabindex`/`role`**：流水线步骤（含 `aria-expanded`）、证据抽屉徽章、三层披露徽章、数据网关页签/违规行/化验模板项、来源接入分段。89 → 81。
- **`scripts/keyboard-reachability-census.js` 并入 `verify:body`**，锁定基数 81、**只降不升**：存量欠账不堵门禁，但新增一个纯鼠标控件立即红。已双向实测（81 通过；把基数调到 80 立即 exit 1）。剩余 81 处集中在反馈中心(14)、任务中心(14)、任务数据编辑(11)、驾驶舱(9) 等，**不在 Q2 命名的四类界面内**，作为存量欠账被基数锁住。
- **真实 DOM 验收并入 `test:ui`**（这些都不是源码正则能证明的）：① 键盘——注册探针 action，聚焦后派发 Enter 与 Space 断言恰好触发 2 次，并断言原生 `<button>` 上**不被重复合成**；② 响应式——1280×800 / 1024×700 / 1024×700+大字号三档断言无横向溢出（容 2px 亚像素误差）；③ 主题——断言暗色与亮色背景**确实不同**（否则开关是摆设）且两个主题下文字与背景**不同色**（同色 = 一片看不见的界面）。中英文双语沿用既有 zh/en 双轮遍历 + `pageerror` 监听。

**门禁**：`npm run test:ui` `168.8s`，**0 失败 0 警告**；主题实测亮 `rgb(239,236,230)` / 暗 `rgb(18,21,28)`。键盘普查已进 `verify:body`。

**实现期自查（一次真实失败，如实登记）**：主题检查首轮红——我在 `page.evaluate` 里把函数字符串 `eval` 进页面，被 `script-src 'self'`（无 `unsafe-eval`）直接拒绝。**CSP 没问题，是测试自己踩了本项目 P1-4 的加固线**，改为整个函数体内联传入后通过。这条留在记录里：写 UI 断言时不得用 eval 绕过 CSP。

**仍待人工确认**：X4 并入的「候选预览不破坏原画布」**未验证**——需要真实 DXF 文件 + 编辑模式 + 能力令牌，属重夹具，见 X4 条目。剩余 81 处不可达控件是存量欠账，需要单独一轮清理战线（参照 P1-4 内联脚本清零的做法）。

### 2026-07-31 · X4 DXF 稳定性（后端部分，Claude Opus 5 协调者直接实现；UI 验收并入 Q2）

**被测缺陷（本轮读源码实测确认）**

`blueprint:parseDxf` 直接在 **Electron 主线程**同步调用 `parseDxf(filePath)`。一张复杂 P&ID 就能把界面冻住数秒——窗口不重绘、按钮不响应、用户以为死机。此前唯一的缓解是一道 20MB 文件大小护栏，但**"多大算卡"取决于实体数而非字节数**：3MB 含十万实体的图纸照样卡，15MB 的简单图纸并不卡。**护栏防的是内存，不是卡顿**，两者都要。

**交付（后端）**

- 按仓库既有 worker 模式（`db-read-worker`）新增 `src/main/dxf-parse-worker.ts` 与 `src/main/dxf-parse-worker-service.ts`，IPC 改为 `await dxfParseWorkerService.parse(filePath).promise`；大小护栏保留且仍在解析之前（TC-021 断言顺序）。
- **超时必须终止线程，不是只 reject**：同步解析中的线程不响应协作式取消，只 reject 会留下继续吃 CPU 的僵尸线程——用户"取消"了反而更卡。
- **取消后迟到的结果绝不回填**：否则用户取消后画布会被上一张图的候选覆盖。
- **失败可恢复**：解析错误 / 线程崩溃 / 异常退出三类各有专用错误码，连续三次失败后仍能正常解析——一次坏文件不得让导入功能此后不可用。
- **并发提交互不串扰**：两次提交各拿各的结果，取消其一不连坐另一。

**门禁**：专项 `npm run test:v61-x4-dxf-stability`（TC61-DXF-016～021）全过；已接入 `verify:body`；完整 `verify` 退出码 0（主回归 `1228/0/29`）。用注入的假 worker 精确控制时序——拿真文件测超时会变成看运气的假失败。

**判别力自证（三项）**：① 超时不终止线程 → 017 红；② 取消不终止线程 → 018 红；③ 摘掉 `exit` 事件处理 → 019 红（错误码从 `DXF_WORKER_EXIT` 退化成 `DXF_PARSE_TIMEOUT`）。

**一处测试局限如实登记**：TC-018 里"取消后迟到结果不回填"这条，**实际由 Promise 只能 settle 一次的语义保证**，不是由 `settled` 守卫保证——拿掉守卫测试仍绿，那不是一次有效自证。该守卫的真实作用是避免重复清理定时器与重复终止线程。已改用真正有判别力的破坏点作为第三项自证。

**本项剩余三项 UI 验收的收口（2026-07-31 补记，本项已置 ✅）**

- **键盘操作、中英文双语**：并入 Q2 一次跑完（两者的 UI 门禁不必各跑一遍 166 秒），`test:ui` 0 失败 0 警告。
- **候选预览不破坏原画布** → **新增 TC61-DXF-022**，两条腿都必须成立：
  ① **库不被动**——用**真 worker + 真 DXF 文件 + 真迁移库**（不是假 worker）跑一次预览解析，前后 `cp_graph_nodes`/`cp_graph_edges` 计数必须一致；
  ② **未保存编辑不被吞**——读源码确认渲染层进入预览会 `_pgGraph.clearCells()` **清空画布**，取消时又用 `_pgLoadAndRender()` 从库重载；若此时存在未保存的拖动/改名变更（它们只进 `_pgPendingChanges`，**不自动落库**），这一清一重载就会把用户的编辑静默毁掉。实测该守卫**已存在**（预览前提示"请先保存，保存成功后继续导入 DXF；或取消导入"），本轮做的是把它**钉成断言**：守卫条件、位置在渲染之前、命中即 `return`、渲染体内不得调写接口、取消必须重载真实图谱。
- **判别力自证（第 4 项）**：把守卫条件里的变量改名使其失效 → 022 红；还原后复绿。第一版断言只找 `_pgPendingChanges` 这个词，**改坏后仍然绿**（守卫下方"保存成功再继续"的分支里也有这个词），已收紧为匹配完整条件表达式后才具备判别力——这条自查值得留在记录里。

### 2026-07-31 · R5 批次纠错与交付语义（Claude Opus 5 协调者直接实现）

**被测缺陷（本轮读源码实测确认）**

`batchLineageService.confirm()` 把批次置为 `confirmed` 并写 `locked_at/locked_by` 之后，**全仓没有任何回退路径**——没有作废、没有更正、没有取代。现场一旦确认错了批次（时间窗划错、绑错化验、原料批次接反），唯一"办法"是直接改库或另建一个批号相近的新批次：**前者破坏审计，后者让两个批次都声称代表同一段生产**。

**本轮裁定的业务规则（先定规则再定数据模型）**

> **已确认批次不可原地改，也不可硬删。** 它是证据锚——任务、训练候选、质量评估、经济结果和血缘全都指向它。改它等于把已经发生的结论悄悄换掉；删它等于让下游全部变成孤儿。

纠错只有两条合法路径：

- **`void`（作废）**：仅当**尚无任何下游消费**时可用。有消费方必须**点名拒绝**并给出条数——"作废了但下游还在引用"是最坏的状态，比不让作废更糟。拒绝文案同时指出正确路径是"取代"，操作者不必猜为什么按钮不灵。
- **`supersede`（取代）**：建更正后的后继批次指向前身，旧批次转 `superseded`。**历史证据不迁移**——历史任务当时用的就是那批数据，把它们改指到后继批次等于篡改已发生的分析前提。新工作用后继批次，历史保持为真。

**交付**

- **v69 迁移**：`production_batches` 加 `voided_at/voided_by/void_reason/superseded_by_batch_id` 四列 + 生命周期索引；新表 `batch_delivery_reports`。`superseded_by_batch_id` **刻意不加外键**——加了之后反向摘列会被 SQLite 拒绝，引用完整性改由服务层在同一事务内校验（后继必须存在、同工艺、非作废/非已被取代）。迁移守卫含不变式：作废三列同生共死、`superseded` 必有后继、后继不得指向自身。`V69_REVERSE_SQL` 先摘索引再摘列，已登记 `LATEST_PACK_ARTIFACTS`。
- **`src/services/batch-lifecycle-service.ts`（新建）**：`voidBatch` / `supersedeBatch` / `generateBatchDeliveryReport` / `getBatchDeliveryReport` / `verifyBatchDeliveryReport`，全部强制原因与操作者身份并写审计（新增三个审计码）。
- **消费方统计刻意不用外键反查**：`data_lineage_records.batch_id` 这类引用在不同版本里有的有 FK 有的没有，靠 FK 反查会漏掉恰恰最该拦的那几张表。改为显式登记六张表；新增引用批次的表时必须同步登记——**漏登记会让"无人消费"这个判断变成谎话**，注释已写明。
- **交付报告是快照**：字符串 ID `RPT-<批号>-<内容哈希前12位>`（自增整数在跨系统交付时无法自证属于哪个批次，而交付物往往要脱离本系统流转）；内容定版并落 sha256；批次事实变化后重新生成得到**新 ID**，旧报告原样保留且仍自洽——"三月十号交出去的那份写了什么"永远查得到。报告正文含生命周期结论（已作废/已被取代/有效），一份交付物必须自己说清楚"这批数据现在还算不算数"。

**门禁**

- 专项 `npm run test:v61-r5-batch-lifecycle`（TC61-BLIFE-001～007）全过，exit 0；已接入 `verify:body`。
- **判别力自证（三项）**：① 去掉消费方检查 → 003 红；② 取代时把历史任务迁移到后继 → 004 红（"篡改已发生的分析前提"）；③ 报告 ID 去掉内容哈希改成同 ID 覆盖 → 006 红。
- **零渲染层改动**。迁移 head `v68 → v69`。

**实现期自查（TC-005 抓出，已如实调整）**：环检测在正常状态下是**死代码**——闭环总会先被"后继不可用"（后继已是 `superseded`）拦下。原测试强求命中 `SUPERSEDE_CYCLE` 是错的。已改为：正常路径断言"被拒且原因明确、不留下任何取代关系"，另起一例用**手改过的不一致行**（`superseded_by` 已设而 `status` 未改）专门触发环检测——这种行在历史库和人工修数据里真实存在，不能因为"正常流程走不到"就不设防。

**仍待人工确认**：`void`/`supersede` **无 IPC/preload 出口，界面尚无入口**——服务层能力与审计已具备，但未落地前不得宣称"操作员可自助纠错"。该出口属 Q2/Q3 范围（且需要与 R3 的批次 ACL 对齐：谁有权作废）。批次报告的**文件导出**（PDF/Excel 落盘）本轮未做，当前只到"报告实体可生成、可追溯、可校验"；导出格式属 Q4 文档与交付范围。

### 2026-07-31 · M11 自动任务准确性对照验收（Claude Opus 5 协调者直接实现）

**这一项的性质与其它项不同**：它交付的不是功能，而是一道**禁止乱宣称的闸门**。只有在按真实生产批次分组留出、批次数达标、且配对显著性检验通过时，才允许说"自动任务比手工任务准"；其余一律"当前无结论"，而不是把一个看起来更小的 MAE 端上去。

**交付 `src/services/accuracy-benchmark-service.ts`（新建）**

- **按真实 `production_batch_id` 分组留出**：同一物理批次绝不跨训练/留出两侧——批次泄漏会把"记住了这批"冒充成"学会了规律"，是伪提升的头号来源。无批次身份的样本直接排除并**如实披露排除数**，不允许以 null 凑数。运行期还有一道泄漏自检：一旦发现同批跨侧，整份报告当场作废（那已经是伪证据，不是可以打折使用的结果）。
- **先判够不够格下结论，再判有没有差异**：顺序刻意如此。反过来（先看 MAE 谁小、再补一句样本少）就是在用一个数字诱导读者。批次数 < `max(minBatches, folds)` 时结论恒为 `no_conclusion`，**即便 MAE 差一个数量级**（TC-003 用 10 倍差距锁死这条）。
- **配对自助法显著性**：两个变体跑在同一批留出样本上，逐样本相减消掉样本难度带来的方差；各算各的均值再比大小会把样本差异误判成模型差异。95% 置信区间跨 0 即"无显著提升"。
- **四态判定全部可达**（PLAN §13.3 的"当前无结论/有显著提升/无显著提升/退化"）：TC-008 断言四种结论在真实输入下都能出现——不存在只会说好话的判定器。退化必须被明确说成"退化"，不得含糊成"无差异"。
- **不可比标记**：两个变体的字段缺失率差异超阈值即判 `no_conclusion`——特征多但缺失率也高，等于拿中位数填充值在比，这正是 M9 `degraded` 关心的同一件事在验收侧的投影。
- **结论可复现**：自助法用固定种子的 xorshift32，同数据同种子给出逐字节相同的报告。用 `Math.random` 会让同一份数据今天显著、明天不显著。
- **预测来源可插拔**：本模块只做分组、度量、检验与判定，**不自造第二套建模栈**。真实验收注入调用 ML 服务的预测函数；专项注入确定性桩，保证判定逻辑本身可测。

**门禁**

- 专项 `npm run test:v61-m11-accuracy-benchmark`（TC61-ACCURACY-001～010）全过，exit 0；已接入 `verify:body`。
- **判别力自证（三项）**：① 分组留出退化成随机切分 → 001 红（8 项连带红）；② 去掉"批次不足即无结论"门 → 003 红；③ 显著性判定改成只看均值大小 → 006 红。
- **第三项自证第一次没红，是测试不够而不是实现不够**：原 TC-006 的 delta 恰好≈0，无法区分"看均值"与"看区间"。已补上真正需要置信区间的情形——**均值上候选更好（delta>0）但方差大到不显著**，只比 MAE 大小的判定器会在这里说"有提升"。补强后自证成立（实测输出 `significant_improvement，区间 [-1.07, 2.5]`）。
- **零渲染层改动**，未新增迁移（head 仍 v68）。

**仍待人工确认**：本轮交付的是验收框架与判定纪律，**尚未跑出针对现场数据的实际结论**——现场没有足够独立生产批次前，框架给出的就是"当前无结论"，这本身是正确输出。因此 **V6.1 结论段关于"不得宣称自动任务更准"的限制维持不变**，要解除必须有真实批次留出的报告。PLAN §13.3 要求的准确性比较**页面**（四态展示）属 Q2 渲染层范围；与 ML 服务对接的预测函数注入点留给 Q3 全链 E2E。

### 2026-07-31 · M8 批次外发上下文信封（Claude Opus 5 协调者直接实现）

**被测缺陷（本轮读源码实测确认，并由 TC-001/002 对旧实现直接取证）**

旧 `pruneContextForTokenBudget` 的**两级降级都是空转，而且降级后照发不误**：

- **`extractExternalOnly` 只看顶层数组成员的 `is_external_send`**。六层包的 `layer3_process_dynamic` 成员是"区域"，区域上没有这个标记 → 整层被判不合格**全部丢掉**。它不是"只留外发字段"，是"删掉整层"。真正该过滤的 `metrics[]` 藏在 区域→工段→装置→测点 四层之下，**从未被看过**。TC-001 实测：8 个工艺测点的包降级后工艺层为 `[]`。
- **`extractCoreOnly` 取的四个键里有三个在当前 DTO 中根本不存在**（`raw_materials`/`process_metrics`/`product_results`，真实键是 `layer1_static`…`layer6_constraint_boundary`）。TC-002 实测：core_only 的结果只剩一个 `task_summary`，测点数为 0。
- **两级降级后没有任何终止条件**：仍超预算照发，且**从不检查字节数**。

合起来：**上下文一旦超预算，发给云端模型的是一份近乎空白的包**，模型据此"分析"出建议，本地看不出任何异常——比直接报错危险得多。这条链路上还挂着决策中心、建议落库和外发审批，空包分析会一路走完。

**交付**

- **`src/services/outbound/context-envelope.ts`（新建）**：递归白名单（任意深度遇到带 `field_code` 的对象就按 `is_external_send` 判定，不看它在第几层）；容器空壳整个移除（一个装置只剩 `unit_name` 而测点全被剔除，留着既费 Token 又对模型暗示"这里有数据只是没给你"）；core_only 用**真实层键** `layer2/3/5` + 五个受保护键（目标与约束摘要、安全边界、质量警告、时滞口径、脱敏说明）——核心约束、目标、单位、质量警告、血缘引用**永不静默丢失**。
- **Token + UTF-8 字节双硬门**：Token 是估算值、字节是事实值，两道独立判定。只看 Token 会让超限以供应商 413 的形式暴露——**那时数据已经出境**。最小上下文仍超即 `blocked`，`external-model-call-service` 据此 `stopForMissingDecisionEvidence('OUTBOUND_BUDGET_EXCEEDED')`，外部端点收到 0 次请求。
- **最终请求体二次判定**：信封只管住上下文包，真正出境的 `apiBody` 还含 prompt、ML 块、两段式诊断块与工具结果块，因此在 `buildProviderRequestBody` 之后按事实字节数与会话累计 Token 再判一次。
- **会话累计账本 `OutboundSessionBudget`**：两段式诊断、工具轮与最终开方共用一本账——只看单条消息的预算，等于允许把一次会话拆成 N 段绕过上限。已发生的外发即便导致超支也如实记账（账本要反映真实消耗，不是理想消耗）。
- **可解释裁剪报告随审批落库**：`payload_token_estimate` / `payload_cost_estimate` 两列此前**恒为 null**，现写入真实估算；`escalation_detail.envelope` 记裁剪级别、裁剪前后条目数、逐条裁剪原因与数量、最终字节数、费用等级与 payload 哈希。

**门禁**

- 专项 `npm run test:v61-m8-outbound-envelope`（TC61-OUTBOUND-001～012）全过，exit 0；已接入 `verify:body`。**001/002 是对旧实现的直接取证**——缺陷是实测出来的，不是文档转述。
- **判别力自证（三项，改坏→红→还原→绿）**：① 递归白名单退回顶层过滤 → 003/004 红；② 取消 fail-closed → 008/009 红；③ 会话账本改成只看单轮 → 011 红。
- **零渲染层改动**，未新增迁移（head 仍 v68）。

**口径如实说明**：`countMetrics` 数的是"带 `field_code` 的条目"，约束边界与时滞配置条目也计入。它们属受保护键、从不被裁，在 before/after 里是同一个常数，不影响"裁掉了多少"的解读；逐条裁剪量以 `drops[]` 为准。

**仍待人工确认**：PLAN §8.6-7 要求的**调用前 UI 预览**（估算 Token、费用等级、将发送字段数、被裁剪证据）未做——那是渲染层工作，属 Q2 范围；本轮只保证数据齐备且已落审批记录。工具轮的账本接线只覆盖了两段式诊断与最终开方两处，`runToolLoop` 一类的多轮工具调用若存在独立出网点，需在 Q3 全链 E2E 中复核。费用估算依赖 provider 单价配置，当前配置结构里没有该字段，`costEstimate` 恒为 null（`costTier` 仍按 Token 分档给出），接入单价属配置面工作。

### 2026-07-31 · M6 统一正式训练准入（Claude Opus 5 协调者直接实现）

**被测缺陷（本轮读源码实测确认，非文档转述）**

- **四条训练入口有三条完全绕过准入**：`model_training_candidates` 全仓只有反馈闭环（`recommendation-effectiveness-service`）会建；任务归档训练（`ipc/ml.ts trainFromArchived`）、Excel 训练（`ipc/ml-training.ts trainFromExcel`）、稳态窗入池与化验配对（`historian-import-service` 两处）**直接调 `mlBridgeService.trainFromSamples/trainFromExcel`**——不冻结数据集、不调 `evaluateCandidateAdmission`、不写收据。H2 建的准入门（`decideAdmission` 真值表、B 级专家批准）此前只有 UI 自查在用，训练路径一次都没经过它。
- **`model_training_runs` 在运行期全仓无人写入**：只有 v42 迁移回填过历史行。而 `model-registry-service` 拿 `status='validated'` 的收据当"训练证据"发模型资格——于是"这个模型有训练证据"这件事，在**任何新训练上都不成立**。
- **训练与实验没有隔离**：Excel 外部数据集从未过质量评估，却和归档任务训练走同一条路，产出的模型同样可被晋级。

**交付**

- **统一闸门 `src/services/formal-training-run-service.ts`（新建）**，四条入口共用，顺序不可换：① 冻结 candidate（快照规范化 + sha256 定版）→ ② `evaluateCandidateAdmission(purpose)` → ③ 数据集哈希漂移校验 → ④ **原子消费**（`UPDATE ... WHERE id=? AND status='ready'` 单语句，重复点击只可能成功一次）→ ⑤ `model_training_runs` 收据 + 审计（与 ①～④ 同事务）→ ⑥ **事务提交后才调 ML**（跨进程调用不能进事务，收据先落地才谈得上可追溯）。
- **四条入口全部接线**：`trainFromArchived`（新增 `purpose` 参数，**缺省 FORMAL**——默认走研发等于把门拆了）、`confirmWindows('ml_pool')`、`pairLabelsWithFeatures(commit)` 三条走 FORMAL；`trainFromExcel` 明确按 **RESEARCH** 开跑并在返回值里如实告知"未经质量评估，不产出可晋级模型"——不伪装成正式训练，也不直接把功能砍掉。`training_run_id` 贯穿 ML 调用（`/train` payload）、收据与审计。
- **研发训练隔离的机器含义**：RESEARCH **不消费**候选（同一数据集可反复试跑），收据即便成功也停在 `status='candidate'`，`model-registry-service` 的 `status='validated'` 前置因此永远不成立。
- **失败必须释放候选**：候选表是 `UNIQUE(process_code, dataset_sha256)`，同一数据集重新冻结只会拿回同一行；失败后若停在 `consumed`，这份数据集将**永久不可重训**。`finishTrainingRun` 在 FORMAL 失败时把候选放回 `ready`，TC-007 用"释放后真的能再跑起来"验证，不只看状态字段。
- **审计码**：新增 `TRAINING_CANDIDATE_FROZEN` / `TRAINING_RUN_STARTED` / `TRAINING_RUN_FINISHED` / `TRAINING_RUN_BLOCKED`。阻断审计**独立于主事务**——主事务要整体回滚，但"有人试图在不合格数据上训练"必须留痕。

**实现期自造缺陷两轮，均由测试抓出（已修，如实登记）**

同一个错误的两个层次：**把训练特征列名当成质量评估实体**。等级会恒为"未评估"，于是**所有正式训练被永久挡死**，而界面只显示"数据没过质量门"，极难归因。

- **第一轮（TC-009 当场抓出）**：特征里混着 `__std`/`__rate`/`dq_flag_count` 这类派生列与标量键，H1 从不为它们出评估。已新增 `assessableEntitiesForFeatureKeys()`，按 M9 的 winfeat 注册表把特征键归约回基字段码。
- **第二轮（完整 `verify` 抓出，一次退出码 1）**：归约后仍不够——训练样本还混着 `regime_index` 这类 Mondrian 分层元数据键，既不是注册后缀也不是标量字面键，归类会落到"基字段"上变成**字典里根本不存在的幻影测点**。首轮 M6 `verify` 因此在 M9 专项处失败（`confirmWindows('ml_pool')` 被自己的闸门挡住）。已改为再过一遍 `field_dictionary`：只有真实存在的 `field_code` 才是可评估实体。TC-001 补断言锁死（派生列还原、标量/元数据/未登记键一律丢弃）。
- **连带修正 M9 专项夹具**：稳态窗入池与化验配对自 M6 起是正式训练入口，夹具必须先有质量评估。这**不是为了让测试变绿而放宽**——夹具现在满足的是一条真实生产前置：没过质量门的数据本来就不该进正式训练池。

**门禁**

- 专项 `npm run test:v61-m6-training-admission`（TC61-MLADMIT-001～010）全过，exit 0；已接入 `verify:body`。
- **判别力自证（三项，改坏→红→还原→绿，原始退出码实测）**：① 摘掉准入检查 → 002 红；② 原子消费改成无条件 UPDATE → 004 红；③ 摘掉失败释放 → 007 红。
- **零渲染层改动**，按分级验证未重复长跑 `test:ui`。**未新增迁移**（复用 v42 的 candidates/runs 两表，head 仍 v68）。

**数据模型取舍（如实登记）**：`model_training_candidates.source_type` 的 CHECK 只有 `FEEDBACK/IMPORTED_DATASET/MANUAL_SELECTION` 三档，四类来源装不下。为一个枚举去重建带外键的表、再写反向脚本，风险大于收益，故精确来源记在 `source_reference` 前缀与快照的 `source_kind` 键里（两者都参与哈希、都可审计）。若后续需要按来源种类做统计口径，再升迁移扩 CHECK。

**仍待人工确认**：`trainFromArchived` 的 `purpose` 参数渲染层尚未接线（按钮仍走缺省 FORMAL），"数据没过质量门 → 改走研发训练"这条人机路径属 Q2 范围；Excel 训练的研发定性目前只在返回值里，界面提示待 Q2。`model-registry-service` 的晋级前置本轮未改（它读 `status='validated'` 的既有语义正好与本轮隔离设计吻合），但"研发模型不得晋级"这条目前靠收据状态保证，未加独立断言，属 M11 验收范围。

### 2026-07-31 · M9 稳态窗任务特征契约对齐（Kimi-K3 首轮实现，独立复核待 Claude）

**被测缺陷（本轮读源码实测确认，非文档转述）**

- **三侧特征空间各写各的，无版本化契约**：训练侧 `pairLabelsWithFeatures()` 与 `confirmWindows('ml_pool')` 装配 `field`（mean）+ `field__std`（std）两列；预测侧 `common.py:_extract_feature_row()` 只取 `actual_value/value` + T-2/T-1 导数，从不读 `fluctuation_value`、从不产出 `__std`——带 `__std` 特征列的模型在预测时对该列静默中位数填充（`training.py` 既有 fill 逻辑），结果仍被当作正常预测返回。
- **任务路径训练特征同样缺 `__std`**：`task-repository.buildFeatureContextForTask()` 不读 `fluctuation_value` 列，任务样本训练与 historian 配对训练的特征空间互不一致。
- **落表口径无身份**：稳态窗任务把 mean/std 写进任务值表，但任务、训练快照、模型工件上都没有「这批特征按哪版契约产生」的记录，口径漂移后无法识别。

**交付**

- **版本化契约 `winfeat.v1`（双端唯一事实来源）**：`src/shared/ml/window-feature-schema.ts`（TS 权威）+ `ml/engines/window_feature_schema.py`（逐字镜像）。17 个条目逐项声明启用位/后缀/落表列/缺失策略：mean（`''`）、std（`__std`→`fluctuation_value`）启用；slope/min/max/n 为**已声明保留位**（声明≠可用，启用须升版本）；导数 `__rate/__accel/__dev`、周期 `__cyc_*`、标量三键沿用既有 P6-1/P0-D2 口径并纳入同一注册表。规范化 JSON（键递归字典序、数组保序、无空白）→ sha256，两端哈希钉死同一字面量（`a54d2891…1a4347`），任一字符漂移双侧专项同时红。
- **v68 迁移**：新表 `ml_window_feature_schemas`（version PK + definition_json + schema_hash UNIQUE）；种子行直接取自共享模块（不在迁移里复制第二份定义）；同版本号哈希漂移 → 迁移 loud 失败。`ml_training_snapshots` 与 `analysis_tasks` 各加 `window_feature_schema_hash` 裸列（存量如实 NULL，不回填假哈希）。`V68_REVERSE_SQL` 摘表摘列，已登记 `LATEST_PACK_ARTIFACTS`。
- **三侧对齐**：① 任务训练特征 `buildFeatureContextForTask` 读 `fluctuation_value` 产出 `{fc}__std`；② 预测侧 `_extract_feature_row` 同源产出 `{fc}__std`；③ 落表口径哈希随 `fillTaskFromWindowStats` 写入任务列（`confirmWindows` 与生产批次建任务共用此唯一路径）。
- **缺失显式降级与漂移阻断（TC61-NEG-032）**：`training.py` 新增 `compute_feature_alignment(context)`——模型特征列中被中位数填充的若含启用窗统计族（mean/std），返回 `degraded:true` + 逐列点名 + `missing_rate`；模型工件契约版本/哈希与运行时不一致 → 结构化 `blockers`，`predict_with_model` 直接阻断且 `predict()` **不回退公式预测**（回退=换路静默出数，比失败更危险）。对齐证据随 `prediction_json` 与顶层 `feature_alignment` 一并返回；legacy 模型（无契约记录）如实 `schema_match:false`，不伪造对齐。
- **哈希溯源链**：`setSchema` 全链接线（`ml.ts trainFromArchived` → `ml-bridge-service` → `server.py` → `set_schema`），训练落模型工件 meta + `recordTrainingSnapshot` 写快照列；任务/快照/模型三处可按哈希对表。

**门禁**

- 专项 `npm run test:v61-m9-window-feature`（JS 侧 001～008 + Python 运行时 009～012）全过，exit 0；已接入 `verify:body`（挂在 `test:v61-m10-evidence-time` 之后）。
- 协调者完整 `npm run verify` **退出码 0**（含迁移安全链 SM2 的 v68 反向→重迁、docs-truth、i18n、IPC 契约等整链）。
- **未跑 `npm run test:ui`**：本轮零渲染层改动，按分级验证不重复长跑 UI 冒烟。
- **判别力自证（两侧，改坏→红→还原→绿，原始退出码实测）**：① 摘掉预测侧 `__std` 产出（`common.py`）→ Python 专项 **exit 1**（010 红）→ 还原 **exit 0**；② 摘掉任务训练特征 `__std` 产出（`task-repository.ts`）→ JS 专项 **exit 1**（004 红）→ 还原 **exit 0**。

**数据库**：迁移 head `v67 → v68`。纯加表加列，不改既有列语义、不动业务行值；反向摘除已由 SM2 场景 1 与专项 002 双重实测。

**修改文件**：`src/shared/ml/window-feature-schema.ts`（新建）、`ml/engines/window_feature_schema.py`（新建）、`src/main/db-migrations.ts`（v68 + 反向 + 校验）、`src/repositories/task-repository.ts`、`src/services/historian-import-service.ts`、`src/services/ml-lineage-invalidation-service.ts`、`src/services/ml-bridge-service.ts`、`src/main/ipc/ml.ts`、`ml/engines/common.py`、`ml/engines/training.py`、`ml/engines/predict.py`、`ml/server.py`、`test/v61-m9-window-feature-contract.js`（新建）、`test/v61-m9-window-feature-runtime.py`（新建）、`test/run-tests.js`、`package.json`、`docs/CURRENT_BASELINE.md`、本文件。

**仍待人工确认**：source/sink/sample 路由的任务值表无 `fluctuation_value` 列，v1 契约将该缺口声明为保留位（schema note 已写明），是否为这三类路由也落 std 需产品/工艺裁定（届时升 `winfeat.v2`）。`degraded` 证据目前只到预测响应 JSON，界面尚无降级提示（属 Q2/M11 范围）。模型侧消费 `feature_alignment` 的 UI/外发策略接线属 M8/M11。协调者未执行 commit/push；独立复核待 Claude。

#### 协调者独立复核与修复（Claude Opus 5，2026-07-31）

**复核结论：首轮质量显著高于 M7/Q1 首轮。** 专项全部走真实服务入口（`confirmWindows`、`buildFeatureContextForTask`、`pairLabelsWithFeatures`、`recordTrainingSnapshot`、真实 `predict_with_model`），无逃生分支、无抄实现自证、无猜表；双端哈希钉死同一字面量是有效的跨语言锚。协调者独立复跑 `tsc`、专项 001～012、主回归（`1228/0/29`）、`docs-truth` 均 exit 0。但审出两条必须修的问题——**核心承诺在跨语言边界断了**。

- **🔴 P0 阻断在 Python 侧成立，跨到 TS 就变成「ML 全部通过」（已修）**：阻断响应是 `{"predictions": [], "source": "blocked"}` + 顶层 `blocked: true`。TS 侧 `external-model-call-service` 只校验 `Array.isArray(parsed.predictions)`（空数组通过），`blocked` 无人读；`ruleEngineService.checkMLOutput` 的守卫是 `!predictions`，**空数组是真值**，于是循环零次、`passed=true`、summary「全部通过」。净效果：一次特征契约硬阻断在决策链上表现为「ML 通过、零违规」并继续外发，正是本任务立的「回退=换路静默出数」那条规矩被绕过，只是绕过点在语言边界另一侧。附带：`saveMLPrediction` 是 `INSERT OR REPLACE`，这条空预测还会**抹掉任务已保存的有效基线预测**。
  修复取**服务边界 fail-closed**：`ml-bridge-service` 新增 `MlFeatureContractBlockedError`（`code='ML_FEATURE_SCHEMA_DRIFT'`）与 `isMlFeatureContractBlocked()`，`predict()` 在 `saveMLPrediction` **之前**、`predictEphemeral()` 在返回之前就地把 `blocked` 转成异常——一处收口覆盖全部调用方（含反事实复算，否则会拿空对照宣称「施加建议后无变化」）。`external-model-call-service` 单列原因码 `ML_FEATURE_SCHEMA_DRIFT` / `ml_status='failed'`，与可重试的 `ML_PREDICT_UNAVAILABLE` 分开记账：契约漂移重试多少次都只会算出错值，混进环境抖动就会被当成"重启一下就好"。
  **可达性如实说明**：`blockers` 只在模型工件契约版本/哈希 ≠ 运行时时触发，当前全仓只有 `winfeat.v1`，因此是升 v2 或加载陈旧/被篡改工件那天才现形的**潜伏缺陷**——但修复前「绝不静默出数」这条承诺不成立，不能按已闭环记账。
- **🟠 P1 降级判据与契约自身声明矛盾，`degraded` 常态误报（已修）**：`compute_feature_alignment` 按「family=window_stat 且 enabled」判降级，**这包含 window.mean**；而 mean 在契约表里声明的是 `missing_policy='median_fill_report'`，只有 std 是 `report_degraded`。加上 `classify` 把一切未命中后缀的裸键兜底归为 `window.mean`，后果是**任何一个基础特征列缺失（日常极常见）都会 `degraded: true`**，把 M9 真正要举的 `__std` 信号淹掉；同时让 `missing_policy` 这一列沦为装饰。已改为按契约条目自己的 `missing_policy` 判定（双端新增 `is_report_degraded_feature_key` / `isReportDegradedFeatureKey`，`SCHEMA` 字典未动 → **哈希不变，无需升版本**），并新增 `missing_degrade_features`（触发降级的列，是 `missing_window_features` 的子集）；基础列缺失仍如实计入 `missing/missing_rate` 与既有 `input_coverage`，只是不再置 `degraded`。
- **专项补强**：JS 侧新增 **TC61-WINFEAT-013**——先落一次有效基线预测（没有它「未被覆盖」这条断言没有判别力），再喂阻断响应，硬断言 `predict()` 抛出且 `code==='ML_FEATURE_SCHEMA_DRIFT'`、**基线预测逐字未动**、`predictEphemeral` 同样阻断。`test/v57-m5-decision-evidence.js` 新增契约漂移用例，断言 `state='blocked'`、`ml_status='failed'`、命中 `ML_FEATURE_SCHEMA_DRIFT` 且**不得**命中 `ML_PREDICT_UNAVAILABLE`、provider/HTTP 零调用。Python 011 补基础列缺失用例（`missing_degrade_features==[]`、`degraded is False`）——首轮只测了 `__std` 缺失与 payload 齐备两种，所以 P1 没红。
- **判别力自证（三项，改坏→红→还原→绿，原始退出码实测）**：① 摘掉 `assertFeatureContractNotBlocked` 调用 → TC-013 红（"契约阻断必须抛异常"）；② 关掉 `isContractDrift` 判定 → v57-m5 红（"契约漂移是证据不可用，不是服务不可用"）；③ 降级判据退回族判定 → Python 011 红，实测输出正是原缺陷形态：裸 `M9_TEMP` 缺失被判 `degraded: True`。三项还原后整链 exit 0。
- **未修、如实登记的残留**：`ruleEngineService.checkMLOutput` 对**空 predictions** 仍返回「全部通过」（`!predictions` 守卫对空数组无效）。P0 修复后阻断响应已不再走到这里，故本轮不动它——`test/v57-m5-decision-evidence.js` 的正常路径夹具本身就用空 `predictions`，顺手改会牵动无关专项的基线。这是**既有隐患**（任何其它产出空预测的路径都会被记成「零违规通过」），登记待 M8/M11 一并裁定，不算 M9 欠账。
- **契约"唯一事实来源"只在 3 个消费点成立**：`ml.ts:1426`、`health.ts:153`、`ml-training.ts:41`、`whatif-service.ts:495`、`page-ml-monitor.js:4041`、`app.js:708` 共 6 处硬编码后缀清单未收编。行为今天等价，但 `winfeat.v2` 启用 `__slope` 时要人肉找齐这 6 处，漏一处就是"派生列被当成可调参数/真实测点"——恰是本契约要消灭的漂移。属 v2 或 M8/M11 范围。
- **其余小账**：`compute_feature_alignment` 每次预测重跑一遍 `_extract_feature_row`（`_extract_features_from_context` 刚算过），热路径重复开销；v68 的 `addCol(table, ddl)` 存在性检查硬编码列名不看 `ddl` 参数（当前两次调用同名所以对，复用即坑）。均未改。
- **协调者修改文件**：`src/services/ml-bridge-service.ts`、`src/services/external-model-call-service.ts`、`src/shared/ml/window-feature-schema.ts`、`ml/engines/window_feature_schema.py`、`ml/engines/training.py`、`test/v61-m9-window-feature-contract.js`、`test/v61-m9-window-feature-runtime.py`、`test/v57-m5-decision-evidence.js`、本文件。**未新增迁移**（P0/P1 均不涉及 schema，head 仍 v68）。协调者未执行 commit/push。

### 2026-07-31 · Q1 中断恢复与重复点击防护（GLM-5.2 首轮实现 → Claude Opus 5 协调者修复）

**首轮交付（GLM-5.2）**：`ipc/historian.ts` 加导入在途防重（`_inflightImports`，`finally` 清理，注释如实说明"不替代服务层 SHA 去重"）；`ipc/batch-lineage.ts` 加确认幂等回放（已确认批次返回 `already_confirmed` 而非抛错）；`pipeline-shell.js` 在 `_pickDefaultReceipt` 与 `_reloadState` 两条路径上从事实恢复展开步骤。源码改动共 27 行，方向正确、注释诚实、边界克制。

**协调者复核结论：专项从未被执行过一次。**

- **语法错误**：`app.whenReady().then(() => {...})` 非 async 却内含 5 处 `await`，文件在 `node --check` 阶段即失败。它已被挂进 `verify:body`，把整条门禁链顶断（协调者一次完整 `verify` 因此报废）。已改为 `async`。
- **猜表**：TC-001 查 `pipeline_step_states`，该表不存在——六步状态是 `pipelineStateService.getState()` 从事实**推导**的（这恰恰正是"可从事实恢复"的实现基础）。GLM 写了 `if (steps.length === 0)` 的降级分支，但 `prepare()` 先抛 `no such table`，该分支永远到不了。已改为调真实服务并断言六步码序与映射步骤状态。
- **类型错**：TC-004 往 `steady_state_windows.window_id`（`INTEGER PRIMARY KEY AUTOINCREMENT`）插字符串 `'Q1-W1'` → `datatype mismatch`；`batch_process_windows` 插入漏了 `id`/`window_start`/`window_end`/`window_type`/`created_at` 全部 NOT NULL 列；且把 `batch_process_windows.id` 与 `steady_state_windows.window_id` 混用同一个值（两者是不同实体）。已按真实 schema 造齐前置（原料批次 + `batch_material_links` 对齐关联 + 稳态窗 + 工艺窗）。
- **臆造 API**：TC-005 调 `productionBatchTaskService.createFromProductionBatch(input, {userId, username})` —— 真实入口是同步的 `create(input)`，要求显式 `creator_name`/`responsible_user_id`/`executor_user_id`；任务落 `analysis_tasks` 而非臆造的 `production_batch_tasks`。已改为真实 API 并断言 `reused` 与任务唯一性。
- **失败被跳过掩盖**：TC-004/005 原本用 `try{...}catch{ console.log('跳过') }` + `if (locked_at) {...} else { 跳过 }` 包裹。由于夹具必然失败，这两条——Q1 防重复提交的**核心**——会永远打印"跳过"而通过。已删除全部逃生分支，改为硬断言。
- **🔴 鉴权顺序缺陷（源码，非测试）**：`batchLineage:confirm` 的 `already_confirmed` 早返回被放在 `const auth = editable(token)` **之前**，未持有效 `graph.edit` 能力令牌的调用方也能经该出口拿到确认状态与 `data_quality_grade`——一次写操作的鉴权门被改成了可绕过的读出口。已把幂等回放移到鉴权之后，并在 TC-004 加顺序断言防复发。
**收尾补强（GLM-5.2 已停止工作，由协调者接手补齐首轮遗留的三条短板）**

- **TC-002 改为真实重启验证**：首轮只是在同一连接上再查一次 `historian_import_batches`，那证明的是"SQLite 能读表"，不是"不依赖会话态"。现改为**真的 `closeDatabase()` → `initDatabase()` 重开**，再比对回执列表、六步状态、以及按 `STEP_ORDER` 推导的待展开步骤三者与重启前逐字节一致。这同时把渲染层 `_expandedStep` 的恢复契约（第一个非 COMPLETED 步骤）纳入了行为验证，不再只有源码正则。
- **TC-006 改为真实的中断重试验证**：首轮名为"超时后重试"，实际做的是"导入另一个文件并断言 batchId 不同"——与重试无关，且与 TC-003 重叠。"重试安全"的真正含义是①已提交则被 SHA 去重（TC-003 已证）②**中途失败必须整事务回滚不留残留**，②此前无任何覆盖。现注入真实的事务内失败（未审批 mapping revision，该步骤位于 `writeImportReceipt` 之后），断言回执/样本/canonical 观测三者计数不变、失败文件的 SHA 未被登记（否则重试会被误判为"已导入"而永久卡死），随后同一文件重试成功且只留一个回执。
- **判别力自证（四项）**：关掉服务端建任务去重 → TC-005 红；把鉴权顺序还原成首轮写法 → TC-004 红；撤掉 TC-006 的失败注入 → TC-006 红（"注入必须真的抛错"这条自检生效）；给 `listBatches` 掺入会话态计数器 → TC-002 红。四项均还原后 exit 0。
- **仍待人工确认**：渲染层 `_expandedStep` 的**界面呈现**（展开动画、焦点位置、窄窗表现）仍无 UI 级验证，属 Q2 键盘/响应式验收范围；本专项覆盖的是其数据契约（选哪一步）而非视觉呈现。

### 2026-07-31 · M7 质量门与观测版本接线（Kimi-K3 首轮实现 → Claude Opus 5 协调者复核整改）

**首轮交付（Kimi-K3 / Codex）**

- **观测与回执解耦**（裁定 19 / PLAN §8.3-13）：新增 v66 迁移，建 `historian_observations`（canonical observation，`(field_code, sampled_at)` 唯一）、`historian_observation_sources`（多来源关系）、`historian_observation_conflicts`（同键异值冲突队列）。新建 `observation-ingestion-service.ts` 作为观测写入口：同键同值复用 canonical 并追加来源，同键异值进冲突队列不静默吞。`importFile` 主链与 `reprocessUnmapped` 回灌均从 `INSERT OR IGNORE` 改为经 `ingestObservations` 写入。存量 `historian_samples` 回填为 canonical + 单来源。
- **H1 质量门接入导入主链**（PLAN §8.3-11）：`importFile` 事务提交后逐字段 `assessQuality` → `persistAssessment`，评估失败不阻断导入但如实标记 `qualityAssessmentError`。
- **按工艺必需稳态键**（PLAN §8.3-12）：`field_dictionary.is_steady_required` 列（复用既有真相表）。`detectSteadyWindows` 缺任一必需键时生成 `insufficient_data` 状态窗（带缺失键元数据），不再用剩余字段判稳形成 candidate。
- **批次质量取受控范围最差等级**（PLAN §8.3-14）：确认门与质量抄录从"读单条最新评估"改为取最差等级。不建视图——视图依赖的表在反向演练时会被摘除变孤儿。该判断经复核确认正确，予以保留。

**协调者复核结论：退回重做。** 首轮专项 10/10 全绿、`verify` 声称整链 exit 0，但复核审出 3 项 P0、3 项 P1，其中一项已实测复现数据丢失。根因不在设计（方向正确）而在收口：跨模块接线未验证、既有不变式被破坏、测试无判别力。

**整改（Claude Opus 5，逐条实测验证）**

- **🔴 P0-1 删回执后重导致观测永久丢失（已实测复现）**：`deleteBatch` 删投影行却保留 canonical 观测，重导同一文件时 `ingestObservations` 命中残留 canonical 走"同值复用"分支、只补来源不补投影，`historian_samples` 从此永久为空——而稳态检测、质量评估、批次组装读的都是这张投影表。探针实测：删回执→重导后 `samples=0 / observations=5`。已改为回收"已无任何来源"的孤儿观测（下游消费的回执在 `purgeBatchLineage` 处即被阻断，到不了这里）。
- **🔴 P0-2 H1 评估与批次质量聚合完全不连通**：导入侧 `persistAssessment` 不传 `batchId`（导入时尚不存在生产批次），写入 `batch_id=NULL`；而聚合 SQL 查 `WHERE batch_id=<生产批次字符串id>`。两者是不同 ID 空间且一边恒为 NULL，导入链产出的评估**一条也读不到**，批次因此永远表现为"未评估"而无法确认。已新建 `src/services/batch-quality-summary.ts` 作为"受控范围最差等级"的唯一实现：受控范围 = 该生产批次自身的评估 ∪ 经「生产批次→工艺窗→稳态窗→导入回执」血缘溯源到的回执逐字段评估。
- **🟠 P0-3（复核后降级为 P1）导入提交阶段内存无界**：首轮对整张暂存样本表 `.all()` 再 `.map()`，内存随文件线性增长，而 B5 的设计属性是 O(1)。已改为按 rowid 分页（`STAGE_PAGE_ROWS=5000`）。**注：初判"击穿 B5 320 MiB 门限"经实测不成立**——50 万行下 `.all()+.map()` 常驻 65.9 MiB、分页版 31.5 MiB（后者多为未回收垃圾，活跃集为一页），按 ~135 字节/行外推约 240 万行才触门。属真实的无界增长缺陷，非当下即破的 P0。（另：`.iterate()` 不可用——better-sqlite3 在游标未读完时禁止同一连接执行其它语句，边读边写会抛 `database connection is busy`。）
- **🟠 P1-4 质量评估只增不改 + 取全历史最差 = 整改无法解除阻断**：全仓无任何 `DELETE/UPDATE data_quality_assessments`，一次 D 级评估会永久留在聚合里，整改后重评为 A 也解不开确认门。已改为"每实体（entity_type, entity_id）只取最新一条评估，再在这些当前评估之间取最差"。配套把导入侧评估身份改为 `entity_type='import_receipt_field'` + `entity_id='<回执ID>#<字段码>'`——首轮整个回执共用一个 `entity_id`，"每实体取最新"会让同回执各字段互相覆盖、最差字段被抹掉。
- **🟠 P1-5 `insufficient_data` 窗在界面上被标成「候选」**：`_dgLoadWindows` 不带 status 过滤，`statusTag()` 无该分支、兜底渲染成"候选"。数据库层语义正确而界面说谎，恰好否定 M7 的核心承诺。已补状态分支（"数据不足"）并在摘要列改显缺失的必需键（该窗无字段统计，原本是空白格）。
- **🟠 P1-6 专项无判别力**：006/007/008 把聚合 SQL 抄一份到测试里对手工插入的行执行，服务层删光也照样通过；"H1 接入导入主链"整条主线唯一证据是一句源码正则（P0-2 因此得以蒙混过关）；010 的夹具直接 `INSERT historian_samples`，违反本服务自己定的不变式，测试库从头两表不同步而无人察觉。已重写为 TC61-DQOBS-001～015：聚合一律经 `batch-quality-summary` 真模块，导入侧一律经真实 `importFile()`，观测一律经 `ingestObservations()`；未评估/D 级阻断改为断言 `batchAssemblyService.preflightConfirm` 的真实结果。
- **🟡 其余**：`resolveObservationConflict` 补审计（裁定 20，新增 `OBSERVATION_CONFLICT_RESOLVED`）、拒绝空裁决人、REPLACE 时摘除只提供过旧值的来源（留着等于让该回执为从未上报过的值背书）；文档注释承诺的"把原值记为新冲突"首轮并未实现，已按实际行为改写注释；冲突入队去重（回灌重跑不再把裁决队列刷成同一件事的成百上千条）；v66 重建守卫与 `V66_REVERSE_SQL` 补上"多来源观测"判据（首轮理由"多来源必然落冲突表"不成立——同值复用不产生冲突行，而 `historian_samples` 的全局 UNIQUE 决定多来源无法从投影重建）；反向守卫从只挡 OPEN 冲突改为挡全部冲突记录；`deleteBatch` 补 `insufficient_data` 窗清理，冲突证据按责任归属处理（本回执为"新值来源"的随之回收，仅为"原值来源"的留证并摘外键）；`GRADE_ORDER` 不含 'D' 导致最差为 D 时抄录成 NULL（等于把最坏情况记成"无评估"）已修；批次卡与确认门统一到同一聚合口径（此前卡片显示"最新单条"、确认按"受控范围最差"，同一批次两处显示矛盾）。
- **判别力自证**：三处 P0/P1 修复逐个改坏 → 确认 exit 1（分别命中 011/012/013 的断言）→ 还原 → exit 0。
- **门禁**：`npm run build`、`tsc --noEmit`、`i18n-check`、`design-lint`、`ipc-contract-check`、`docs-truth-check` 均 exit 0；`npm run verify` 整链 exit 0（详见本条末尾）。
- **迁移**：head v65→v66（本轮未新增版本，只修 v66 自身的守卫与注释）。`V66_REVERSE_SQL` 已登记 `LATEST_PACK_ARTIFACTS`。
- **修改文件**：`src/services/batch-quality-summary.ts`（新建，聚合口径唯一实现）、`src/main/db-migrations.ts`（v66 守卫/反向/注释）、`src/services/observation-ingestion-service.ts`（流式入参、投影 upsert、冲突去重、裁决审计与来源摘除）、`src/services/historian-import-service.ts`（分页读暂存、评估身份与序列来源、孤儿观测回收、冲突归属、窗清理）、`src/services/batch-assembly-service.ts`、`src/services/batch-lineage-service.ts`（改用统一聚合）、`src/shared/enums/audit.ts`（新增审计码）、`src/renderer/pages/page-data-gateway.js` + `src/renderer/locales/en.js`（状态标签与缺键摘要）、`test/v61-m7-dqobs.js`（重写为 001～015）。
- **仍待人工确认**：`is_steady_required` 列已建但现场尚未配置具体必需键（需工艺管理员在字段字典中勾选）；**冲突裁决无 IPC/preload 出口**（服务层能力已具备并有审计，界面属 P8 例外抽屉或独立裁决面板范围；为此造后端专用例外正是 F-35 批评的欠账，故不加）——未落地前不得宣称"冲突可由操作员裁决"；M5 失效传播的 `QUALITY_DOWNGRADE` 触发链未接（等 M9），观测值经 REPLACE 改写后不会自动作废已消费该观测的训练快照；内存与吞吐基线均为本机合成数据，不替代现场真实大文件验收。

### 2026-07-29 · R2 阶段开发代号用户文案清理

- 已清理数据接入、模型监控、工艺组态、审计中心、决策中心和配置变更详情中面向用户的 `H1/G4/F2/K4/G2/G6/G7/H4/P0-D3/P0-D4/P6-*` 等阶段开发代号，统一改为数据质量规则、批次对齐、批次组装、独立评估证据、物性计算、经济系数等稳定业务术语。
- 已同步英文词典，并清理模型卡、模型注册、因果收益、生产证据门和迁移异常中可能透传给用户的阶段代号；迁移标签、源码注释、测试名称和机器状态保留原编号用于工程溯源。
- 新增 `scripts/user-facing-task-code-check.js` 并接入 `verify:body`；正式的 P0～P3 脱敏等级、六层上下文、设备位号、Excel 单元格及统计/算法代码不受影响。
- 专项证据：`npm run build`、`npm run i18n:check`、`npm run design:lint`、`npm run ui:task-code-check` 均通过；主回归 `1226/0/29`；`npm run test:ui` 0 失败、1 条既有 `init-admin` 环境警告。
- 完整门禁说明：首次 `npm run verify` 发现旧模型卡测试仍断言必须包含 `Q2`，已改为断言“现场确认”业务语义且专项复验通过；第二次完整链运行 30 分钟后被外层执行器超时终止，无测试失败输出，未取得整链 exit 0。按项目负责人指示不再为本次文案整改重复全量长跑。
- 数据库兼容性：未新增迁移、未修改表结构，迁移 head 仍为 v59；仅修改 v49 异常中的人工处置文案。
- R2 仍保持 🔄：本记录只完成“用户文案去阶段代号”子项；文件回执/生产批次全局术语收口与依赖 P5、R1 的完整空状态验收仍待后续任务完成。

### 2026-07-29 · B1/B6 第一实施波

- B1：`page-data-gateway.js` 的流水线首步已接通既有 `handoverTemplate.exportAll()`；具备请求中锁、取消中性提示、成功回执、动态内容转义和中英文文案。专项 `test/v61-b1-template-export.js` 通过。
- B6：新增 v59 四表来源档案/映射版本底座、严格迁移校验与反向演练；新增 `SourceProfileService`、管理员 + `historian.import` Capability 写 IPC、preload 契约及 TC61-SOURCE-001～008。草稿、发布、停用、映射发布均具备持久化幂等回执、乐观并发、事务内同步审计和作用域/图谱/字段校验。
- 兼容裁定：旧 `historian_tag_mappings` 不在正式导入/回灌路径自动生效，只列为待归属；旧算法回归仅在明确测试运行时启用兼容读取。B7 完成前，不向 renderer 暴露由前端自报文件指纹的 `matchPreview`。
- 迁移与回归：迁移 head v59；新库、v58→v59、反向重迁、畸形同名表回滚均覆盖；主回归 `1222/0/29`，B1/B6 专项、IPC 契约、i18n、design lint、docs-truth 和门禁尾链均已通过。
- 仍待完成：B2～B5、B7/B8 及后续流水线/批次/ML/DXF 项保持 ⬜；当前不得宣称普通操作员已可低干预形成生产批次，或来源自动识别已接入正式导入。

### 2026-07-30 · B2/B3/B4/B7/B8/X1/X2 波次收口（Claude Opus 5 协调者）

- 收口范围：B2、B3、B4、B7、B8、X1、X2 由 🔄 改 ✅。本轮协调者的独立复核集中在 B8 的迁移、类型契约和 IPC 安全面（下列三处缺陷均为本轮实测发现并修复）；B2/B3/B4/X1/X2 的证据是各自专项反例测试与整链门禁，未逐行重审其实现。
- 接手时工作区的 v61 修正是半成品：迁移已写但类型层未跟进，`tsc` 报 4 处错误。已新增 `MappingReceiptFreezeActor`（仅"导入回执冻结"一条路径允许 `userId` 为 null，管理员写路径继续用严格 `MappingRevisionActor`），同步放开 `FrozenReceiptRow`、`FrozenMappingReceipt` 与审计事件的 actor 类型；`operator_name` 保持 NOT NULL 作为身份底线，IPC 层从登录态注入真实 userId。
- 本轮修复的三处门禁欠账（均因 v60/v61 落地时未跑完整链而遗留）：
  1. `mappingRevision:previewImpact/backfillSelectedReceipts/listReceiptsByScope` 入参未过 `parseIpcInput`，违反 `ipc-new-handler-gate` 规则②；已接入边界 schema，651 个 channel 全合规。
  2. `test/rb-auth-navigation.js` 造 v57 存量库时只反演 v59+v58 就压低 `user_version`，v60/v61 产物残留导致重迁撞 `table source_mapping_revision_governance already exists`；已改为从新到旧逐包反演并加防再犯注释。
  3. `test/rc-preload-governance.js` 悬空 preload 暴露基线仍是 128，而 B2 的 `handoverTemplate.previewFacts/commitFacts` 已后端先行暴露（→130）；基线抬到 130 并写明 P4/P6 接线后必须降回 128，只降不升。
  4. `test/v61-b7-historian-runtime-preview.js` 把 electron app 存为 `electronApp`，运行时硬退出有效但静态守卫按 `app.exit(` 文本判定看不见，被判规则 A 缺陷；已改名并注释。
- 新增覆盖：TC61-MAPREV-010（无登录态冻结记 `operator_user_id=null`、管理员写路径仍拒绝 null、`operatorName` 空白仍拒绝）；B8 测试夹具 DDL 与 v61 对齐。
- 门禁结果：`npm run verify` 整链退出码 0，主回归 `1228/0/29`；V6.1 专项 B1、B2 6/6、B3 4/4、B4 7/7、B6、B7（含 runtime preview）、B8 10/10 + WIRE 11 项、X1、X2 全通过。`npm run test:ui` 本轮未跑（本波次无渲染层改动，X1 的前端入口沿用上一波已过的 UI 门）。
- 数据库：迁移 head v61；v61 为 DROP+CREATE 重建，执行前断言回执表 `COUNT(*)=0`，非空则 loud 失败，不静默丢数据；`LATEST_PACK_ARTIFACTS` 与反向演练已登记 v61。
- 仍待人工确认：B5（大批次流式摄入与性能门）未开工，当前不得宣称 50 万行/百万测点规模已验证；P1～P8、T1/T2、R1～R5、M1～M11、X3/X4、Q1～Q4 未完成，普通操作员仍不能在界面上完整走通"文件→生产批次→任务"。

### 2026-07-30 · P1/P2 连续工作台第一段（Claude 协调者）

- P1：新增 `src/shared/types/pipeline-state.ts`、`src/services/pipeline-state-service.ts`、`src/main/ipc/pipeline.ts`、`test/v61-p1-pipeline-state.js`。`pipeline:getState` 纯只读聚合六步状态，入参过 `parseIpcInput`，登录态即可调用（与既有只读 IPC 同惯例），回执不存在返回 `PIPELINE_RECEIPT_NOT_FOUND`。
- 关联链复用既有三表 JOIN（`steady_state_windows` → `batch_process_windows` → `production_batches`），协调者已逐列核实列名存在；**未新增迁移、未建平行表**，迁移 head 仍为 v61。
- 空结果集陷阱已防：回执尚未派生生产批次时质量步强制 `NOT_STARTED`，不把无关批次的未解决事件算到本回执头上；专项对此有独立反例断言。
- P2：新增 `src/renderer/pages/data-gateway/pipeline-shell.js`（`GwPipelineShell` 命名空间）与 `test/v61-p2-pipeline-inplace.js`；`_dgRenderPipelineTab()` 改为薄壳，六步状态全部来自 `pipeline.getState`，**普通流程不再调用 `dg.switchTab(...)`**，映射/质量/稳态三个既有工具改为接受可选容器参数后原地内嵌，保存成功经 `notifyMutation()` 重取事实并自动推进下一步。
- 协调者复核修正两处：①子代理写出面向用户的阶段代号「待确认（P4 提供原地确认）」，违反 R2 建立的 `user-facing-task-code-check` 门，已改为「草稿待确认」；②默认回执选择逐条串行 `getState`，回执累积后会打出 N 次 IPC 往返，已加 20 条扫描上界。
- 按项目负责人 2026-07-30 指示改为分级验证：本波跑 `tsc`+`npm run build`+P1/P2 专项+i18n+design lint+内联 handler+IPC 新 handler 门+退出码普查+preload 治理+`npm run test:ui`，全部通过（UI 冒烟 171.4s、0 失败 0 警告；preload 悬空暴露仍为 130，说明 `pipeline.getState` 已被渲染层真实消费）。**本波未跑完整 `npm run verify`**，按新分级留到 Phase 1 收口时统一执行。
- 仍待完成：P3 例外抽屉、P4 批次组装面板、P5 批次列表、P6 操作员三步面板、P7 管理员配置台、P8 统一例外队列。P2 已为 P3/P4 预留容器位与回调位（`#psExceptionDrawerSlot-<step>`、`#psBatchAssemblySlot`）。
- 待验证项：`historian_mapping_exceptions.status` 目前全仓只写 `'OPEN'`，未解决例外数按该值计数；P8 定义终态流转后必须回来复核该查询。

### 2026-07-30 · P3 例外抽屉（Claude Opus 5 协调者直接实现）

- 新增 `src/renderer/pages/data-gateway/pipeline-exception-drawer.js`（`GwExceptionDrawer`）与 `test/v61-p3-exception-drawer.js`；`pipeline-shell.js` 的例外容器位改为真实入口，并新导出 `currentBatchId/currentStep/restoreContext` 三个上下文接口。
- 抽屉壳**复用既有 `gwDrawer()`**（ui-components.js 已实现 Esc 关闭、focus-trap、关闭后焦点还给触发元素），不重造轮子；P3 只负责四类例外的内容装配与上下文还原。
- 四类例外均复用既有工具，不新写后端、不新增 IPC：未映射位号→`_dgRenderMappingTab`、质量异常→`_dgRenderQualityTab`、稳态候选→`_dgRenderSteadyTab`、对齐歧义→`_dgPipelineAlignmentPanelHtml`。
- 关闭还原三要素已实现且被测试锁定：打开前快照回执/展开步骤/`scrollTop`，关闭后先经 `restoreContext` 拨回上下文并重取聚合状态，再用双 `requestAnimationFrame` 还原滚动位置（新 DOM 未就位时直接写 `scrollTop` 会被浏览器截断成 0）。
- 例外入口只在 `blockedCount + pendingCount > 0` 时出现，计数一律取自 `pipeline:getState`，数值经 `isFinite` 校验；抽屉内不自增自减计数冒充进度，测试对此有独立断言。
- 专项证据：`node test/v61-p3-exception-drawer.js` 通过，并**故意把"无例外不显示入口"的边界条件改坏，确认 exit 1 后还原**；`npm run build`、i18n（新增 13 条英文词条）、内联 handler 仍为 0、阶段代号检查、design lint、P1 5/5、P2 契约均通过。已登记 `test:v61-p3-exception-drawer` 并接入 `verify:body`。
- 已知取舍：步骤面板内嵌的既有工具与例外抽屉当前是通往同一工具的两条路径（面板=常规工作区，抽屉=聚焦例外队列）。P8「DCS/LIMS 统一例外队列」应把两者收敛为一条，本轮不提前重构，以免破坏 P2 已通过的契约。
- 本波同样**未跑完整 `npm run verify`**，按 2026-07-30 分级约定留到 Phase 1 收口统一执行。

### 2026-07-30 · P4 生产批次组装面板

- 新增 `src/renderer/pages/data-gateway/pipeline-batch-assembly.js`（`GwBatchAssembly`）与 `test/v61-p4-batch-assembly-panel.js`；协调者集成 `pipeline-shell.js` 挂载（草稿行「继续组装」按钮 + 默认打开第一个未确认草稿）、`index.html` 脚本行、78 条英文词条与 preload 出口。
- 确认链路按 PLAN 6.3 落地：每次加载先调**只读** `batchAssembly.preflightConfirm`，把后端结构化 `missing[]` 的 reason/action **逐条渲染成人语**（不 `JSON.stringify` 裸数组）；阻断字段为 `batch_identity`/`material_lot`/`process_window`/`process_window_samples`/`alignment_evidence`/`quality_gate`/`quality_exceptions`，全部由后端 `computeMissing` 派生，面板只透传不自造。
- 「确认生产批次」仅在 `管理员 && 预检通过 && 非请求中` 时可点；提交时若竞态仍返回 `BATCH_CONFIRM_BLOCKED`，用新 `missing[]` 覆盖展示，**不静默通过**。`updateDraft` 一律回传批次卡的 `expectedUpdatedAt`，遇 `BATCH_ASSEMBLY_STALE` 只提示刷新重试，不重试、不覆盖。所有写操作在请求中锁内，并在动作处理器内二次校验管理员身份作纵深防御；无 force/ignoreMissing 之类绕过入口。
- **协调者独立复核发现并修复一处治理漏洞（存量，非本任务引入）**：`scripts/design-lint.js` 用扁平 `readdirSync` 收集 `pages/*.js`，**不递归子目录**，导致 V6.1 P2 起拆分到 `pages/data-gateway/` 的 3 个新模块整体逃出该门（未转义插值、硬编码颜色、裸 px 字号、`toFixed` 冒充精度全不检查）。已改为递归；改完立即抓到 P4 模块 2 处硬编码 `toFixed(2)`，已改为走 `formatQuantityValue()` 纯函数（置信度是 0~1 内部评分、不是字典物理量，故不套 `formatQuantity(fieldCode, ...)`）。`inline-handler-census.js` 本来就递归，未受影响。
- IPC 治理契约同步收口：`batchAssembly:createDraft/updateDraft/preflightConfirm/confirm` 与 `batchLineage:card` 已有真实渲染层消费者，5 项从 `BACKEND_ONLY_ALLOWLIST` 摘除，`rc-preload-governance.js` 的 `removed` 断言同步更新；悬空暴露计数仍为 130（未因 P4 上升），剩余两项是 B2 的 `handoverTemplate.previewFacts/commitFacts`，其消费者是 P6，届时须降回 128。
- 专项证据：P4 专项通过并经"改坏断言→exit 1→改回"验证；`npm run build`、i18n（新增 78 条）、design lint（递归后）、阶段代号检查、内联 handler 仍 0、IPC 新 handler 门 652 channel、preload 治理、P1 5/5、P2/P3 契约、docs-truth 均通过。
- **待 R3/R4 处理的角色问题（重要）**：`batch-assembly.ts` 的写操作要求 `requireAdmin()` + `graph.edit` token，因此 **operator 走到批次组装这一步只能查看批次卡与阻断项，无法补正事实或确认批次**，必须等管理员介入。这与裁定 17「operator 主流程可达」存在实质张力，不是渲染层能绕开的；R3/R4 必须明确该确认动作的授权模型（是否为 operator 开放受限确认、或明确定义为人工交接点）。
- 其他已知取舍：原料批/化验血缘/产品批当前是**已知实体 ID 文本输入**而非下拉选择（缺检索型 IPC），后端对未知 ID 直接阻断、不静默造实体，但违反「能选择就不让输入」公约精神，建议 P7/P8 补轻量检索接口后升级为选择控件；`alignmentMethod` 沿用当前值回填，未开放更换（现有唯一枚举值为 `production_day_and_lag_window`）。
- 本波同样未跑完整 `npm run verify`，按分级约定留到 Phase 1 收口统一执行。

### 2026-07-30 · P5 批次列表内嵌

- 新增 `src/renderer/pages/data-gateway/pipeline-batch-list.js`（`GwBatchList`）与 `test/v61-p5-batch-list.js`；协调者集成末步面板挂载、`index.html` 脚本行、21 条英文词条与测试注册。
- 状态分组用**源码核实过的真实枚举** `draft`/`ready_for_confirmation`/`confirmed`（`batch-assembly-service.ts:300`、`batch-lineage-service.ts:76`；协调者另核 `handover-batch-ingestion-repository.ts` 三处 `status IN (...)` 与之一致）。未知取值归入「其他（原值）」并原样显示，不吞。任务标题里的"草稿/待确认/已确认"是产品说法，不等于数据库枚举。
- F-07「已确认批次列表永久为空」已解决：两种空态文案与动作明确区分——数据库层面无批次 → 引导先完成导入与稳态识别、**不给**"清除筛选"；筛选后为空 → 报出总条数并提供"清除筛选"。测试对两条文案不相等有独立断言。
- 支持状态/工艺/批号关键字筛选（纯前端过滤已拉取列表，不新增 IPC）、行内详情（消费既有 `batchLineage.card`，证据摘要人语呈现、无裸 JSON）、未确认批次「继续处理」直接挂载 P4 的 `GwBatchAssembly`；已确认批次不显示该入口。
- **协调者改了子代理的挂载方案**：它建议挂在 `_paint()` 全局位置，那样前五步展开时页面底部会长期挂一份三态全量列表，与本步"本回执关联批次"表重复。改为只挂在末步面板内（`#psBatchListSlot`），符合任务原文"流水线末步显示"。
- 如实保留的局限：后端 `batchLineage.list()` 硬编码 `LIMIT 500`，工艺筛选下拉的选项取自这 500 条内的 distinct `process_code`，某工艺批次全部落在 500 条之外时不会出现在下拉中。界面已如实提示"最多显示最近 500 条"，不在渲染层假装全量。
- 专项证据：P5 专项通过并经"改坏断言→exit 1→改回"验证（改坏点：去掉 `status !== 'confirmed'` 排除后，已确认批次冒出"继续处理"入口即判红）；`npm run build`、i18n、design lint（递归后）、阶段代号、内联 handler 仍 0、IPC 门 652、preload 治理、P2/P3/P4 契约全过；`npm run test:ui` 245.0s、0 失败 0 警告。
- 本波未跑完整 `npm run verify`，按分级约定留到 Phase 1 收口统一执行。

### 2026-07-30 · P6 操作员三步导入面板

- 协调者先补了**真正的卡点**：服务端 `previewFile()` 早已支持 B7 的 `automaticMapping`，但 `historian:previewFile` handler 只透传 `{adapterKind, sheet}`，渲染层拿不到决策计划。已加 zod 校验并透传；入参只含服务端可自行核验的选择上下文（`processCode`/`layout`/`sourceSystemCode`/`plantCode`/`unitCode`），表头指纹、模板命中与字段映射一律服务端从文件本体重算，前端报不了。B6 记录中"不向 renderer 暴露前端自报文件指纹的 matchPreview"针对的是另一类接口，与本入参无关。已过 `ipc-new-handler-gate`（强制 `parseIpcInput`）、W1/W2 契约与 A1 DTO 契约。
- 新增 `src/renderer/pages/data-gateway/operator-import-panel.js`（`GwOperatorImport`）与 `test/v61-p6-operator-import.js`。三类计数（自动处理/需确认/已阻断）取自服务端 `plan.summary`，模块不自行计数；`automaticMapping.status !== 'READY'` 时导入被直接拦住，`BLOCKED` 进不到确认步。
- 裁定 23 落地：面板不渲染字段内部编码、缩放/偏移系数、手工表头签名哈希、来源档案内部编号、图节点编号、稳态算法参数与阶段代号；专项测试以禁露词表逐项断言源码不出现这些标识。
- 裁定 27 落地：候选只做只读展示（人语名称/单位/样例值/推荐原因），**没有**"采纳候选并写映射"的按钮；未映射/单位冲突/跨工艺/未绑图一律只给「提交管理员处理」，为进程内本地标记，不写库、不新增 IPC、不创建 `field_dictionary`、不自动绑图。测试另断言面板禁止调用 `dict.upsertField`/`graph.bindMetric`/`fieldMapping.publishRevision`/`sourceProfile.publish`。
- 集成方案由协调者定：同一入口下两个视图——「三步导入」（操作员低干预路径）与「流水线状态」（P2~P5 六步事实视图），默认视图按角色选（operator→三步导入，admin→流水线状态）。**代码内已注明这只是默认值、不是权限**；真正的入口可见性与服务端鉴权属 R1/R4，该切换不得被当作访问控制手段。
- **协调者纠正了一处假绿风险**：子代理两次断连，第二次断在"改坏断言已确认 exit 1、正在还原"这一步，测试文件里**残留了故意改坏的断言**（真实文案被替换为不存在的字符串），跑起来直接红。协调者判定被改坏的是断言侧而非源码侧（面板确有「提交管理员处理」入口），已还原为真实检查并复跑通过。子代理未能交回报告，P6 的实现复核全部由协调者独立完成。
- preload 悬空暴露 **130 → 128**：`handoverTemplate.previewFacts/commitFacts` 获得真实消费者，两项清零回到 B2 之前的原值；`rc-preload-governance.js` 断言与三段变化说明已同步。
- 专项证据：P6 专项通过（含协调者亲历的"改坏→exit 1→还原→exit 0"）；`npm run build`、i18n（新增 53 条）、design lint、阶段代号、内联 handler 仍 0、IPC 三道契约门、preload 治理、P2~P5 专项全过；`npm run test:ui` 176.4s、0 失败、1 条既有 `init-admin` 环境警告（2026-07-29 记录已载明，非本轮引入）。
- 本波未跑完整 `npm run verify`，按分级约定留到 Phase 1 收口统一执行。

### 2026-07-30 · P7/R1/R2/UX1 协调收口（GPT-5.6 Sol 协调者）

- P7：新增管理员专属「数据源接入配置」页签并接通来源档案草稿/发布/停用、精确作用域映射发布、发布前影响预览、选定回执安全回灌；变更摘要、审批理由和影响预览哈希作为强制治理字段进入同库事务。新增映射历史与快照只读接口；回滚按「读取旧快照 → 编辑/预览 → 审批 → 发布新版本」执行，不原地改写历史版本，损坏快照 loud fail。
- P7 安全边界：renderer、preload、IPC、service、repository 和共享类型已贯通；历史/快照接口与发布写链均要求 admin，IPC 入参经过 schema 校验。未新增迁移，数据库 head 保持 v61；6 个既有 source profile / field mapping preload 出口获得真实消费者，悬空暴露基线 `128 → 122`。
- R1：operator 进入数据导入中心时 fail closed 到普通流水线/例外入口，不渲染高级数据工具按钮与高级页签；admin 才能展开跨回执诊断及来源接入配置。隐藏菜单不替代服务端鉴权。R4 仍负责 operator 主流程可达性与批次确认授权模型，本轮不越界放宽后端权限。
- R2：面向用户的文件事实统一称「文件导入回执」，与「生产批次」明确区分；无回执空态直接给出时序/LIMS 导入动作，质量分组与流水线提示移除阶段代号和过时开发术语。同步把 B1 模板出口测试从已退役的单文件阶段 HTML 定位改为当前模块化入口按钮顺序，继续锁定「下载模板先于导入」业务契约。
- UX1：复核顶部重复状态横栏与 28px 主布局占位已经移除，并修正全局抽屉遮罩偏移：正常模式从顶边覆盖，操作员沙箱仅为真实警示横幅保留 28px，不再遗留幽灵空白。
- 专项与全门禁：P7 renderer、P7 映射版本治理 4/4、R1 RBAC、B1 模板出口专项均通过；`npm run verify` 整链退出码 0，主回归 `1228/0/29`；`npm run test:ui` 166.6s、0 失败、0 警告；i18n `8301` 条、0 缺失，design lint 0 新违规，IPC 新 handler 门 654 channel，preload 治理通过。
- 仍待完成：P8 统一例外队列尚未开工，因此 Phase 1 尚未整体收口；B5、T1/T2、R3/R4/R5、M1～M11、X3/X4、Q1～Q4 继续保持未完成，不把本轮四项完成扩大解释为版本已发布。

### 2026-07-30 · P8/T1/M1 协调收口（GPT-5.6 Sol 协调者）

- P8：迁移 head 升至 v62，原表重建为 DCS/LIMS/BACKFILL 共用的七类映射例外队列，具备 OPEN/ASSIGNED/PENDING_APPROVAL/RESOLVED/REJECTED 五态、负责人、候选、处理意见、乐观并发、同步审计与审批发布。v61 存量 BACKFILL 证据及 hash 原样保全；反向脚本只在没有 P8 工作流事实时允许执行，存在任一业务事实即 loud fail。
- P8 规则闭环：DCS 冻结计划先做 JSON、hash 与结构/内部汇总三重校验；LIMS 预览由服务端按工艺、文件名、表头强指纹唯一匹配受控来源档案，并读取当前已审批 mapping revision 自动应用。本次人工选择可提交统一队列并形成待审批规则，审批发布后后续同来源文件自动复用；会话选择与已审批规则冲突时直接阻断。规则发布不自动回灌历史回执，仍须用户显式选择。
- T1：已确认生产批次卡原地生成创建前摘要并创建任务，绑定 `production_batch_id`、最高置信度过程窗、字段统计、来源回执和血缘；同批次同用途未归档任务事务内复用。协调者修正了按时间窗跨工艺混样、来源回执只取每字段最早批次，以及旧入口绕过预览直接创建三处缺陷。
- M1：新增八项能力门槛契约，分别使用有效训练行、有效序列点、去重窗口、结构化因果事件、闭环预测事件、A 类反馈事实、不可变资格快照和获授权语料事件；技术可运行与生产证据充分分开判定，SINDy/聚类不再借用通用 `sample_count`，驾驶舱明确显示“仅技术可运行”及缺口动作。
- 专项证据：P8 队列 `8/8`、LIMS 已审批规则复用 `3/3`、T1 批次建任务、M1 能力门槛、P3 渲染安全、事件委托、i18n、IPC、preload 治理和 design lint 均通过。协调者完整 `npm run verify` 第四次整链 exit 0（206.1s）；前三次分别真实发现并修复幂等键静态转义形态、用户文案内部阶段代号、LIMS 新按钮未注册三项问题。`npm run test:ui` 166.5s，0 失败、0 警告。
- 本轮未执行 commit/push。下一波依赖已解锁：T2、R3、M2；B5、R4/R5、M3～M11、X3/X4、Q1～Q4 仍保持未完成。

### 2026-07-30 · T2/R3/M2 协调收口（GPT-5.6 Sol 协调者）

- T2：`src/renderer/pages/page-task-center.js` 改为运行模式读取失败/未知时 fail closed 并提供重试；PRODUCTION 新建弹窗只允许选择已确认生产批次，并显式选择责任人和执行人。`src/renderer/locales/en.js`、`test/v61-t2-task-center-routing.js` 与 `package.json` 同步补齐英文、路由专项和完整门禁接线。
- R3：`src/main/db-migrations.ts` 新增 v63 `user_access_scopes` 及批次厂区/装置/创建人、任务责任人/执行人字段；`src/main/entity-access-guard.ts`、`src/services/production-batch-access-service.ts`、批次/任务/图谱/报告 IPC 与仓储统一按实体作用域授权。生产批次建任务必须显式分派且服务端校验可分派范围，操作员列表与投影不再泄露越权批次或来源内部标识。
- M2：`src/main/ipc/ml.ts`、`src/main/ipc/ml-training.ts`、`src/services/historian-import-service.ts` 与 `ml/server.py` 统一携带真实生产批次、窗口/时间、来源回执/血缘、质量和核验身份；同批去重保留最高权重，`group_batch` 只按真实 `_production_batch_id` 分组并阻断组间泄漏，缺批次组时不再随机降级。
- 新增/强化证据：`test/v61-r3-production-batch-acl.js`、`test/v61-m2-batch-aware-training.js`、`test/v61-m2-group-batch-runtime.py`，并修正 P5 动态责任人标签转义、P8 对动态迁移 head 的陈旧断言、RB 旧迁移夹具重建父表后空授权表 FK 漂移，以及主回归 S44 的真实批次配对夹具。
- 数据库与兼容性：迁移 head 升至 v63；新库、最小 v1/v2 夹具、回拨重迁、字符串生产批次报告和反向 loud-fail 均覆盖。空且列结构精确的授权表若因旧包重建父表导致 FK 漂移，可事务内重建；已有授权事实时拒绝自动重建，反向迁移存在任一授权/责任/批次报告事实时同样阻断。
- 门禁结果：协调者第四次完整 `npm run verify` 取得 exit 0（210.9s），主回归 `1228/0/29`；前三次分别发现并修复 P5 动态标签静态转义、P8 迁移 head 陈旧断言、RB 回拨夹具 FK 漂移。`npm run test:ui` 166.4s，0 失败、0 警告。
- 仍待人工确认：本轮没有进行现场多账号业务验收；R4 仍负责 operator 从授权流水线继续被分派任务的完整交互验收。协调者未执行 commit/push。

### 2026-07-30 · R4/M3/M4 协调收口（GPT-5.6 Sol 协调者）

- R4：operator 可进入数据接入低干预流水线；工艺定义、文件导入回执、稳态窗和生产批次均按授权范围收窄，越权读写 fail closed。admin 的批次管理、映射字典、DXF/图谱和删除等高危写继续由服务端 `requireAdmin`/Capability 守卫；admin 分派责任人/执行人后，operator 可在任务列表继续读、写和执行。协调者额外修正了 process-only 回执的授权语义：仅 plant/unit 但没有明确 process 的作用域不能推导并读取缺少厂区/装置字段的回执或就绪聚合。
- M3：新增按 `process_code + capability + model/schema/version` 聚合的服务与只读 IPC，输出有效样本、独立生产批次、已核验目标标签、时间跨度、原料域、工况域、质量阻断、OOD、证据快照和下一动作；阈值只读正式模型资格中的冻结配置，缺配置时保持 `production_ready=false`。驾驶舱与 ML 监控明确区分“技术可运行”和“生产证据已就绪”，不再把一个通用 `sample_count` 复用给全部能力。
- M4：新增训练哨兵和 DAG 证据派生服务；训练哨兵按真实 `production_batch_id` 与来源消费血缘报告缺失/重复异常，不再按任务创建秒数伪造批次，异常任务默认强制排除。DAG 按结构化因果事件与真实批次去重，TrustScore 保留独立批次/时间覆盖，SOP 每批只取一条 A 类反馈，重识别风险缺批次证据时 fail closed。协调者将 M3 的 DAG/TrustScore 就绪计数接到同一派生口径，避免页面与分析入口再次漂移。
- 实际修改覆盖 `production-batch-access-service.ts`、historian/graph/handover/pipeline IPC、任务中心与数据接入角色视图、`ml-readiness-service.ts`/IPC/preload/驾驶舱/ML 监控、`derived-metric-service.ts`、`ml.ts`、TrustScore/SOP/脱敏服务及三个 V6.1 专项；新增脚本均已接入 `verify:body`。本轮没有新增数据库迁移，head 保持 v63；历史库兼容路径不把缺失批次或来源证据降级成生产就绪。
- 门禁结果：协调者完整 `npm run verify` exit 0（215.3s），主回归 `1228/0/29`；R4、M3、M4 专项、IPC 新 handler 门（666 channels）、i18n（8460 keys、0 缺失）、design lint、preload 治理、docs-truth 及其余整链门均通过。`npm run test:ui` exit 0（167.1s；冒烟内部计时 166.3s），0 失败、0 警告。
- 仍待人工确认：本轮 UI 门是隔离库自动化冒烟，不替代现场多账号、真实工艺授权与真实生产证据配置验收；没有真实冻结阈值/OOD/域覆盖证据时，M3 会按设计显示未生产就绪。协调者未执行 commit/push。

### 2026-07-30 · B5/M5/X3 协调收口（Claude Opus 5 协调者）

- 接手状态：三项由上一波并行子代理写出代码后停在 🔄，均**未注册进门禁链、未跑过完整 `verify`**。本轮协调者的工作是独立复核 + 补齐缺口 + 全门禁，下列缺陷全部为本轮实测发现。
- **B5**：流式摄入实现（worker 解析 → 5,000 读数分块 → SQLite 暂存 → 单事务入库）经复核成立，本轮补三件事：
  1. 新增 v65 索引包。原 F-40 判断需**修正**：带 `field_dictionary` JOIN 的时间窗聚合并不退化——无统计信息时 SQLite 以 `idx_field_process` 驱动外层、对每字段走 `idx_hist_field_time` 范围定位，已是最优形态。真正无索引可用的是**不带字段 JOIN 的纯时间窗探测**（补 `idx_hist_time`）和**全部按 `batch_id` 的回执维度查询**（补 `idx_hist_batch_time`，该列此前只有外键没有索引），两者百万测点下实测均为全表扫描。刻意不铺宽覆盖索引：historian_samples 是全库最大表，多余宽索引等于复制一份表数据。
  2. 修 `historian-stream-ingestion-service.ts` 的**工作线程泄漏**：原实现只在取消路径 `terminate()`，成功与失败路径都靠"worker 自然退出"。解析中途 fail（如超行数上限）时线程仍持有文件读流，主进程长期运行会累积线程与文件句柄。已改为任一结算路径统一终止。
  3. 新增 `test/v61-b5-stream-ingest.js` + `test/v61-b5-query-scale.js`（TC61-SCALE-001～010）。50 万行 ×(1 时间列+3 位号列)=200 万单元格实测：300 个分块、单块 ≤5000 读数、主进程峰值堆增量 10.1 MiB（完整常驻需数百 MiB，故该探针有判别力）；查询半场 100 万测点 /5 回执，时间窗聚合 median 37ms、纯时间窗探测 0.0ms、回执计数 9ms。
- **B5 刻意拆成两个进程**：摄入半场开工作线程、查询半场建数十 MiB 库，两者同进程时退出阶段工作线程与大文件句柄同时收尾，Windows 上 libuv IOCP 报 `PostQueuedCompletionStatus` 并把退出码顶成 **3**——所有断言已通过却拿不到 exit 0。分进程后各自稳定 exit 0，已连跑复核。
- **M5**：血缘登记、内容寻址快照、SQLite 池重建、回执删除阻断经复核成立。本轮**发现并修复一处实质缺陷**：失效传播原按**快照粒度**批量作废——撤销一个批次会连坐作废同快照内其他批次/回执的样本，并把无关来源的消费关系一并标失效，导致那些回执反而变成"无人消费"而**可被删除**，直接断掉仍在训练池里的样本的事实链。已改为：快照整体失效（清单确实不再有效），但样本与消费关系**按来源精确**失效；`rebuildMlPoolFromSqlite` 同步改为只按样本自身 `lineage_status` 过滤，不再因快照被撤而逐出无关好样本。
- **M5 未接 IPC/preload 是有意决定**：M5 的真实业务触发点是 R5（批次作废/替代）与 M7（质量降级），两者均未开工。为"作废"临时造一个管理员 IPC 会新增两条后端专用例外，正是 F-35 批评的"契约例外不能证明功能可达"。因此本轮只交付服务层能力（`previewMlUpstreamInvalidation` / `propagateMlUpstreamInvalidation`，含事务内审计 sink 接口），由 R5/M7 落地时直接调用并决定是否需要界面出口。**当前 M5 的自动触发面只有"回执被消费即禁止删除"这一条阻断路径**，撤销/降级尚无业务事件可挂。
- **v64（M5 迁移，上一波遗留）本轮修两处**，均因当时未跑完整链：① 前置表检查把 `historian_import_batches`/`production_batches` 也列入，但 v64 对它们既不建外键也不改结构，导致最小 v1/v2 夹具升级时整包 loud 失败；已收窄为真正引用的四张表。② 建表用裸 `CREATE TABLE`，夹具回拨 user_version 重迁时撞 `table already exists`；已改为"空表允许重建、有 M5 事实则 loud 失败"。v65 同类问题一并规避：`historian_samples` 由 legacy 基线创建（仅 `user_version < v1` 时执行），最小夹具没有该表，v65 遇缺表直接 no-op，同时把两条索引加进 legacy 基线，新库/夹具与存量升级互为兜底。
- **X3**：复核后判定实现完整（工艺归属校验、strict DTO、节点/边限额、有限坐标、枚举、受控文件句柄+哈希+nonce、精确幂等回执、端点完整性），专项 `test/v61-x3-dxf-boundary.js` 已存在且通过；本轮只补门禁链注册。
- 判别力自证：B5 摄入分块上界、M5 连坐失效两处均执行"改坏→确认 exit 1→还原→exit 0"；M5 的破坏方式是把样本失效改回按快照粒度，确认专项能抓住该退化。B5 查询半场另有常驻断言——摘掉两条新索引后两类查询必须退化为 `SCAN`，否则判定断言无判别力。
- 门禁结果：协调者完整 `npm run verify` **退出码 0**，主回归 `1228/0/29`；前两次分别真实发现并修复 v64（9 项失败）与 v65（2 项失败）的夹具兼容缺陷。B5 摄入/查询、M5、X3 专项均单独 exit 0；`test-exit-code-census`、i18n、design lint、阶段代号、IPC 新 handler 门（667 channel）、IPC 契约、preload 治理、docs-truth 全通过。`npm run test:ui` 退出码 0、`166.6s`、0 失败 0 警告。
- 数据库：迁移 head `v63 → v65`（v64 为 M5 上一波已写、本轮修正；v65 为本轮新增纯索引包）。`LATEST_PACK_ARTIFACTS` 已登记 v65 的 `{drop,check}`，反向摘除与重迁回补由 TC61-SCALE-010 实测。v65 不改表结构、不动任何一行数据，对存量库无损。
- 仍待人工确认：B5 的规模基线是本机合成数据（50 万行 CSV / 100 万测点库），不等于现场真实文件的编码、时区、列宽和磁盘条件；`rowValidity` 是两位小数评分，50 万行下 9 条坏行四舍五入后仍显示 1.00（坏行权威口径是 `badRows`/`badRowExamples`，评分粒度问题属 M7 范围，本轮不改评分语义）。M5 的失效传播尚无自动业务触发。协调者未执行 commit/push。

## 八、当前结论

V6.1 已完成 Phase 0 的 B1～B8（全部），Phase 1 的 P1～P8，Phase 2 的 T1/T2、R1～R4，Phase 3 的 M1～M5、M7、M9 与 M10，Phase 4 的 X1～X3，Phase 5 的 Q1，以及 UX1：受控事实导入、完整导入流水线、DCS/LIMS 统一例外与审批规则复用、任务模式分流、生产批次 ACL/显式责任分派、授权角色闭锁、批次感知训练身份、多维生产就绪聚合、派生指标按真实批次/事件去重、观测与回执解耦及批次质量受控范围聚合、中断恢复与重复提交防护、管理员来源治理、普通用户专家菜单隔离、术语/空态统一、顶部状态栏去重与 DXF 编辑能力均有专项证据；本轮完整 `verify` 为 exit 0（主回归 1228/0/29）。

尚未完成：R5、Phase 3 的 M6、M8、M11、X4 与 Phase 5 的 Q2～Q4。M10 已把任务证据时间轴落成数据库事实并接通事件与历史统计两条消费链，但**证据窗只覆盖稳态窗与生产批次两条自动路径**，手工任务按设计无窗；证据窗刻意未进外发六层包（等 M8 的白名单统一裁定），也未开 IPC 出口。授权范围内的 operator 流水线与任务继续执行已有自动化闭环证据，但现场多账号验收、真实生产数据充分性和正式训练准入仍未收口；当前不得宣称 V6.1 已发布，也不得把“技术可运行”解释为“生产证据充分”。

M9 已落地稳态窗特征契约 winfeat.v1（三侧同 schema、缺失显式降级、漂移阻断），**M11 的特征契约前置已齐**；但 source/sink/sample 路由未落 std 的缺口仍是契约内声明的保留位（届时升 winfeat.v2），`feature_alignment.degraded` 证据目前只到预测响应 JSON，界面与外发策略接线属 M8/M11/Q2 范围。

M5 已交付样本血缘与失效传播的**服务层能力和自动阻断**（回执被消费即禁止删除）。M7 已接通观测冲突裁决与批次质量受控范围聚合，但**撤销/降级的自动触发链仍未接**：观测值经人工裁决 REPLACE 改写后，不会自动作废已消费该观测的训练快照（M9 收口范围是特征契约，该触发点仍属 R5/后续裁定）。因此仍不得宣称“上游失效已端到端自动传播”。M7 的冲突裁决无 IPC/preload 出口，未落地前不得宣称“冲突可由操作员裁决”。B5 的规模基线是本机合成数据，不替代现场大文件验收。

**M7、Q1 两项均系首轮交付经协调者复核后退回整改**：首轮专项分别以“全绿但无判别力”和“从未跑通过”的形态提交。两项现有的判别力自证（改坏→确认变红→还原）是本轮补上的，后续派单应把该自证记录列为交付物的组成部分。
