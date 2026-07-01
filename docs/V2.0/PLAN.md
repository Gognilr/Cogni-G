# 工智策 V2.0 开发计划与进度追踪

> 创建时间：2026-05-27  
> 约束：不增加硬件 / 敏感数据不出局域网 / 不改变总体架构  
> 规则：每个 Session 开始前读此文件确认下一任务，完成后在对应任务行更新状态和完成记录

---

## 状态说明

- `⬜ 待开始` — 尚未启动
- `🔄 进行中` — 当前 Session 正在做
- `✅ 已完成` — 已完成并记录
- `⏸ 已延迟` — 有条件延迟，见延迟原因

---

## Phase 1：安全底座 + 脱敏架构升级

**目标**：建立不可绕过的安全护城河，为所有脱敏能力打好数据模型基础  
**预计周期**：5-6 周 / 10 个任务  
**当前状态**：✅ 全部完成（2026-05-27）

### 任务清单

| # | 状态 | 任务名称 | 改动文件 | 关键实现要点 |
|---|------|---------|---------|------------|
| T1 | ✅ | **Argon2id 密码升级** | `src/main/index.ts`，`package.json` | 引入 `hash-wasm`（纯 WASM 无 native rebuild）；`auth:setPassword` 改用 Argon2id 写入 `password_hash_v2`；`auth:verifyPassword` 自动检测旧 PBKDF2 并无缝迁移；`auth:changePassword` 同步改造；`auth:hasPassword` 兼容两个键 |
| T2 | ✅ | **AJV JSON Schema 强校验** | `src/services/v2-protocol-adapter.ts`，新建 `src/services/schemas/v2-response.schema.ts`，`package.json` | 引入 `ajv@8`（纯 JS）；`parseResponse()` 解析后立即 AJV 校验；`desensitization:restore` 和 `task:receiveOfflineResult` handler 同样接入 Schema 校验；不通过抛 `ValidationError` 返回 `SCHEMA_VALIDATION_FAILED` |
| T3 | ✅ | **IpcResult\<T\> 统一返回格式** | 新建 `src/main/ipc-result.ts`，`src/shared/types/index.ts` | 定义 `{ ok, data?, errorCode?, errorMsg?, auditId?, timestamp }`；提供工厂函数 `ipcOk<T>` / `ipcErr`；仅新增和改动的 handler 采用，存量 handler 保持不变（渐进策略） |
| T4 | ✅ | **高风险 IPC Capability 控制** | 新建 `src/main/ipc-capabilities.ts`，`src/main/index.ts`，`src/main/preload.ts` | 新增 `auth:requestCapability(password, op)` handler：二次验证密码后签发 UUID + 30s TTL 一次性 token；高危 handler（`task:delete` / `task:deleteWithCascade` / `backup:restore` / `model:callExternalModel` / `model:enqueue` / `desensitization:restore` / `cdp:export` / `ml:trainFromArchived`）消费 token，无效则拒绝并记审计日志；前端 `requestCapabilityToken()` helper 封装密码输入弹窗 |
| T5 | ✅ | **外发请求彻底移除真实字段名** | `src/services/desensitization-pipeline.ts`，`src/services/external-model-call-service.ts` | `desensitize()` 输出将 `field_code`/`field_name` 替换为 `task_field_mappings` 表中的脱敏代号；`callExternalModel()` 增加 `stripRealFieldNames()` 过滤，确保 CDP payload 无业务语义字段名 |
| T6 | ✅ | **ML 服务本地鉴权** | `src/main/index.ts`（`startMlService()`），`ml/server.py`，`src/services/ml-bridge-service.ts` | 启动时生成 32 字节随机 token 经环境变量 `ML_AUTH_TOKEN` 传入 Python；`ml-bridge-service.ts` 新增 `setAuthToken()` 方法，所有 HTTP 请求携带 header `X-ML-Token`；`server.py` 请求头不匹配返回 403；ML 进程重启时 token 自动轮换 |
| T7 | ✅ | **字段分级矩阵** | `src/main/database.ts`（`migrateOldTables`），`src/repositories/audit-repository.ts`，`src/main/index.ts`，`src/main/preload.ts` | 新表 `field_classification`（`field_code` / `field_category` / `classification` A/B/C / `restore_whitelist` / `external_send_allowed`）；`desensitize()` 加载此表，C 类字段强制不外发，A 类必须有可逆策略；新增 IPC `field:getClassification` / `field:setClassification` |
| T8 | ✅ | **HMAC 稳定伪名** | `src/services/desensitization-pipeline.ts` | 持久化 HMAC 密钥（首次生成存 `app_settings.desens_hmac_key`）；新增策略类型 `hmac_pseudonym`，同任务内同对象输出 `P_XXXXXXXXXXXX`（12 位大写十六进制），替换现有随机伪名逻辑 |
| T9 | ✅ | **结构化引用回填（restore 重构）** | `src/services/desensitization-pipeline.ts` | LLM 返回 `{ref: "F_XXXXXXXX"}` 结构化引用；`pipelineRestore()` 按白名单（A 类字段）还原，B 类保留脱敏代号加括号注释，C 类替换为 `[REDACTED]`；依赖 T7 字段分级 + T2 Schema 校验 |
| T10 | ✅ | **逐字段恢复审计** | `src/main/database.ts`，`src/repositories/audit-repository.ts` | 新表 `restore_audit_logs`（`task_id` / `snapshot_id` / `field_code` / `restore_mode` / `operator_name` / `restored_at`）；每次 `pipelineRestore()` 字段还原时写入 |

### Phase 1 依赖顺序
```
T1（Argon2id）独立
T6（ML 鉴权）独立
T7（字段分级矩阵）→ T8（HMAC 伪名）→ T9（结构化 restore）→ T10（恢复审计）
T2（AJV Schema）→ T9（restore 依赖 Schema 约束输出结构）
T3（IpcResult）独立，渐进采用
T4（Capability）独立，最后实施
```

### Phase 1 验收标准
1. 已有密码用户首次登录 < 2s 且自动完成 Argon2id 迁移
2. 格式错误的 LLM 响应传入 `desensitization:restore`，返回 `errorCode: SCHEMA_VALIDATION_FAILED`
3. 调用 `task:delete` 不携带 capability token，主进程返回拒绝
4. 对 ML 服务 8765 端口直接发送无 `X-ML-Token` 请求返回 403
5. CDP payload 中无未脱敏的真实字段名
6. `field_classification` / `restore_audit_logs` 表正常建立

### Phase 1 完成记录
> *(每个任务完成后在此追加记录，格式：`[日期] T# 任务名 — 改动摘要`)*

- [2026-05-27] **T1 Argon2id 密码升级** — `package.json` 添加 `hash-wasm^4.11.0`；`settings-repository.ts` 新增 `delete()` 方法；`index.ts` 引入 `argon2id/argon2Verify`，改造 `auth:hasPassword`（兼容 v1/v2）、`auth:setPassword`（Argon2id 写 `password_hash_v2`）、`auth:verifyPassword`（自动迁移旧 PBKDF2）、`auth:changePassword`（Argon2id 重哈希），ARGON2_PARAMS: iterations=3, memorySize=64MB, parallelism=1
- [2026-05-27] **T6 ML 服务本地鉴权** — `index.ts` `startMlService()` 生成 32 字节随机 hex token，传入 `env.ML_AUTH_TOKEN` 并调用 `mlBridgeService.setAuthToken()`，重启时自动轮换；`ml-bridge-service.ts` 新增 `authToken` 字段和 `setAuthToken()` 方法，`callMLService()` 携带 `X-ML-Token` header；`ml/server.py` 读取 `ML_AUTH_TOKEN` 环境变量，`do_POST` / `do_GET` 头部统一鉴权，不匹配返回 403
- [2026-05-27] **T7 字段分级矩阵** — `database.ts` 新增 `field_classification` 表（含 `field_code`/`field_category`/`classification`/`restore_whitelist`/`external_send_allowed`/`notes`/`updated_at`）及索引；`audit-repository.ts` 新增 `listFieldClassifications`/`getFieldClassification`/`upsertFieldClassification`/`batchUpsertFieldClassifications`/`isExternalSendAllowed`/`isRestoreWhitelisted` 六个方法；`index.ts` 新增 `field:listAll`/`field:getByCode`/`field:setClassification`/`field:batchSet` 四个 IPC handler（含参数校验）；`preload.ts` 新增 `field` 命名空间暴露四个方法
- [2026-05-27] **T8 HMAC 稳定伪名** — `desensitization-pipeline.ts` 引入 Node.js `crypto`；新增 `hmacKeyCache` 字段、`getHmacKey()` 方法（从 `desens_hmac_key` 设置加载或首次生成 32 字节随机密钥并持久化）、`computeHmacPseudonym(fieldCode, value)` 方法（HMAC-SHA256 取前 6 字节转大写十六进制，输出 `P_XXXXXXXXXXXX` 格式）；在 processLayer2/3/4/5 中各添加 `hmac_pseudonym` 策略分支（规则命中时调用 `computeHmacPseudonym`，以 `HMAC_PSEUDONYM` 类型写入映射表）
- [2026-05-27] **T5 外发请求彻底移除真实字段名** — `external-model-call-service.ts` 新增 `stripRealFieldNames(pkg)` 方法（加载 `field_classification` C 类字段集合和 `desensitization_rules` 别名映射；对 layer2/3/4/5 各层过滤 C 类字段、替换 `field_name` 为 `alias_field_name`；`field_code` 保持不变以供 restore 关联）；在 `callExternalModel()` 中于 `pruneContextForTokenBudget()` 之后、构建 `contextJson` 之前调用 `stripRealFieldNames()`
- [2026-05-27] **T2 AJV JSON Schema 强校验** — `package.json` 添加 `ajv^8.17.1`；新建 `src/services/schemas/v2-response.schema.ts`（V2_RESPONSE_SCHEMA 常量 + `formatAjvErrors()` 工具函数）；`v2-protocol-adapter.ts` 引入 Ajv、新建 `V2SchemaValidationError` 类（含 `errorCode='SCHEMA_VALIDATION_FAILED'`）、新增 `validateSchema()` 软校验和 `assertValidSchema()` 严格校验方法，`parseResponsePayload()` 各解析路径均添加 AJV 软警告日志；`index.ts` 引入 `v2ProtocolAdapter/V2SchemaValidationError`，`desensitization:restore` handler 添加 `assertValidSchema()` 硬校验（失败返回 `errorCode: SCHEMA_VALIDATION_FAILED`），`task:receiveOfflineResult` 添加根节点类型与 recommendations 字段基础校验
- [2026-05-27] **T3 IpcResult<T> 统一返回格式** — 新建 `src/main/ipc-result.ts`（`IpcResult<T>` 接口 + `ipcOk<T>()` / `ipcErr()` 工厂函数 + `IPC_ERROR_CODES` 常量对象）；`src/shared/types/index.ts` re-export `IpcResult` 和 `IpcErrorCode` 类型；`index.ts` 引入 `ipcOk/ipcErr/IPC_ERROR_CODES`，`field:setClassification` 和 `field:batchSet` handler 改用 IpcResult 格式（渐进策略，存量 handler 不变）
- [2026-05-27] **T9 结构化引用回填（restore 重构）** — `desensitization-pipeline.ts` `restore()` 方法增加字段分级驱动逻辑：加载 `field_classification`（带缓存 Map），A 类（restore_whitelist=1）完整还原，B 类（restore_whitelist=0）保留脱敏代号加括号注释，C 类（external_send_allowed=0）替换为 [REDACTED]；新增 `{ref: "F_XXXXXXXX"}` 结构化引用支持（识别 item.ref 字段并转换为 field_code）；未分级字段保持向后兼容的原有策略逻辑
- [2026-05-27] **T10 逐字段恢复审计** — `database.ts` 新增 `restore_audit_logs` 表（含 task_id/snapshot_id/field_code/restore_mode/operator_name/restored_at）及双索引；`audit-repository.ts` 新增 `writeRestoreAuditLog`/`batchWriteRestoreAuditLogs`/`listRestoreAuditLogs` 三个方法；`restore()` 在处理每个字段后收集审计日志并批量写入（事务提交）；`index.ts` 新增 `field:listRestoreAuditLogs` IPC handler；`preload.ts` 新增对应暴露方法
- [2026-05-27] **T4 高风险 IPC Capability 控制** — 新建 `src/main/ipc-capabilities.ts`（`CapabilityManager` + `CapabilityError` / `CapabilityExpiredError` + `HIGH_RISK_OPS` 集合，包含 8 个高危操作：`task:delete` / `task:deleteWithCascade` / `backup:restore` / `model:callExternalModel` / `model:enqueue` / `desensitization:restore` / `cdp:export` / `ml:trainFromArchived`）；`index.ts` 新增 `auth:requestCapability` handler（二次验证密码后签发 UUID 30s TTL token），并为全部 8 个高危 handler 添加 `capabilityManager.consume()` 强制验证（失败记审计日志并返回 `CAPABILITY_REQUIRED`）；`preload.ts` 所有高危操作签名更新为接受 `capabilityToken` 参数；`app.js` 新增 `requestCapabilityToken(op, hint)` 全局 helper（密码输入弹窗）；`page-backup.js` / `page-ml-monitor.js` / `page-model-results.js` / `page-task-center.js` 共 5 处调用点更新为先申请 capability token 再执行高危操作

---

## Phase 2：预测可信度 + 专家反馈深化 + 工程加固

**目标**：让预测输出可信度可量化，专家反馈形成真正闭环，工程底座长期稳定  
**预计周期**：6-8 周 / 11 个任务  
**当前状态**：✅ 全部完成（2026-05-27）

### 任务清单

| # | 状态 | 任务名称 | 改动文件 | 关键实现要点 |
|---|------|---------|---------|------------|
| T1 | ✅ | **OOD 异常检测引擎** | `ml/server.py`，`src/services/ml-bridge-service.ts` | `IsolationForest(contamination=0.05)` 随 XGBoost 同时训练并持久化为 `ood_detector.pkl`；`predict_with_model()` 返回 `ood_status`（`in_dist` / `near_boundary` / `out_of_dist`）和 `ood_score` 数值 |
| T2 | ✅ | **综合可信度评分** | `ml/server.py`，`src/main/database.ts` | 私有函数 `_compute_confidence_score()` 综合 OOD 状态 + 预测区间宽度 + SHAP 集中度，输出 0-1 数值；`ALTER TABLE recommendations ADD COLUMN confidence_score REAL`；同时保留原有 `high/medium/low` 字段 |
| T3 | ✅ | **物理约束层 SLSQP** | `ml/server.py`（`ReverseInferenceEngine`） | 差分进化结果作为 SLSQP 初始点，接受前端传入 `physical_constraints` JSON（质量守恒/单调性约束）；若 SLSQP 未收敛保留原结果并标注 `refinement_converged: false` |
| T4 | ✅ | **相似案例检索 CBR** | `src/repositories/task-repository.ts`，`src/main/index.ts`，`src/services/prompt-rendering-service.ts` | 新 IPC `ml:findSimilarArchived`：纯 TS 计算归档任务特征向量欧氏距离（缓存 5 分钟），返回 Top-3；检索结果注入 System Prompt `{{similar_cases}}` 占位符；替换 `ml/server.py` 的随机占位实现 |
| T5 | ✅ | **分析快照机制** | `src/main/database.ts`，`src/repositories/audit-repository.ts`，`src/services/external-model-call-service.ts` | 新表 `decision_snapshots`（`snapshot_id` UUID / `task_id` / `desens_version` / `prompt_template_code` / `prompt_version_no` / `rule_version` / `ml_model_version`）；每次 `callExternalModel()` 开始时生成 snapshot_id 并最终写入 |
| T6 | ✅ | **多目标反推 + Pareto 方案** | `ml/server.py`，`src/services/ml-bridge-service.ts` | `/reverse_infer` 端点新增 `num_pareto_solutions: 3` 参数；三个权重向量（保守/平衡/激进）各跑一轮差分进化 + SLSQP；每个方案返回 `expected_gain_score` + `risk_score` + `execution_complexity` |
| T7 | ✅ | **结构化驳回原因** | `src/main/database.ts`，`src/repositories/recommendation-repository.ts`，`src/main/index.ts`，`src/renderer/pages/page-decision-center.js` | `ALTER TABLE recommendations ADD COLUMN rejection_tags_json TEXT`；驳回时强制 tags 非空；前端 Drawer 组件（纯 DOM），树状多级选择（设备/排产/原料/安全/其他），CSS translateX 过渡动画 |
| T8 | ✅ | **动态 Few-Shot 注入** | `src/services/prompt-rendering-service.ts`，`src/repositories/recommendation-repository.ts` | `render()` 调用前查询同类任务历史驳回记录（按 CBR 相似度筛选），格式化为 3 条失败教训注入 `{{rejection_history}}` 占位符 |
| T9 | ✅ | **反馈样本权重分层** | `src/main/database.ts`，`src/services/closed-loop-service.ts`，`ml/server.py` | `ALTER TABLE execution_feedbacks ADD COLUMN sample_class TEXT`（A/B/C）+ `sample_weight REAL`；XGBoost 训练时通过 DMatrix `weight` 参数传入样本权重；C 类驳回样本构成负样本池 |
| T10 | ✅ | **SQLite 冷热分离** | `src/main/database.ts`，新建 `src/services/archive-maintenance-service.ts` | 新增 `archive.db` 第二连接（`getArchiveDatabase()`）；每日凌晨归档 90 天前审计日志；WAL 超 100MB 自动 checkpoint；每周碎片率 > 20% 时 VACUUM；`app.whenReady()` 后 `setInterval` 触发 |
| T11 | ✅ | **Renderer 轻量状态总线** | 新建 `src/renderer/eventBus.js`，新建 `src/renderer/store.js`，`src/renderer/index.html` | 极简发布-订阅 eventBus（30 行以内）；全局 store 存放 `currentUser` / `activeTaskId` / `mlServiceStatus`；`index.html` 中在 `app.js` 之前引入；仅新增页面模块采用，存量页面不改 |

### Phase 2 内部依赖顺序
```
T1（OOD）→ T2（可信度，依赖 OOD 分数）
T3（SLSQP 约束）→ T6（Pareto，每方案跑 SLSQP）
T4（CBR 检索）→ T8（Few-Shot，相似任务下查驳回记录）
T5（Snapshot）→ T4（CBR 结果绑定 snapshot_id）
T7（结构化驳回）→ T8（Few-Shot 使用标签素材）+ T9（标签决定样本分类）
```

### Phase 2 验收标准
1. ML 预测响应包含 `ood_status`（三种状态），OOD 工况分值可观察地低于正常工况
2. `confidence_score` 在 0-1 范围内，OOD 工况评分明显低于正常工况
3. 反推接口返回 3 个 Pareto 方案，每个包含 `solution_type` + 收益/风险/难度三项指标
4. 驳回建议时不填 rejection_tags 返回错误；填写后 DB 正确存储 JSON
5. 新分析任务 System Prompt 包含 ≤3 条历史驳回教训文本
6. Top-3 相似案例基于真实向量距离（多次调用可重现，非随机）
7. `archive.db` 建立，90 天前审计日志已迁移
8. `decision_snapshots` 表每次分析有一条记录

### Phase 2 完成记录

- [2026-05-27] **T1 OOD 异常检测引擎** — `_try_import_ml()` 引入 `IsolationForest`；`TrainingEngine` 新增 `OOD_DETECTOR_FILE` 常量和 `_ood_detector` 字段；`_train_worker` 步骤 4.5 在主模型训练后训练 `IsolationForest(contamination=0.05, n_estimators=100, random_state=42)`，持久化为 `ood_detector.pkl`；`_load_persisted_state()` 启动时自动恢复 OOD 检测器；`clear_data()` 同时删除 OOD 文件；`predict_with_model()` 返回格式改为 `{'predictions': {...}, 'ood_status': ..., 'ood_score': ...}`，阈值分类：score≥-0.1 → in_dist / -0.3~-0.1 → near_boundary / <-0.3 → out_of_dist；`PredictionEngine._format_ml_prediction()` 兼容新格式，`prediction_json` 和顶层响应均包含 OOD 字段；`ml-bridge-service.ts` `MLPredictionOutput` 接口新增 `ood_status?` 和 `ood_score?` 可选字段
- [2026-05-27] **T2 综合可信度评分** — `ml/server.py` 新增 `_compute_confidence_score(ood_status, predictions, shap_values)` 方法（公式：0.40×OOD分量 + 0.40×区间宽度分量 + 0.20×SHAP集中度分量，OOD映射：in_dist=1.0/near_boundary=0.6/out_of_dist=0.2，区间宽度：1-avg_rel_width/2，SHAP集中度：top3_abs/total_abs）；`_format_ml_prediction()` 调用后将 `confidence_score` 写入 `prediction_json` 和顶层响应；公式降级路径固定返回 0.5；`ml-bridge-service.ts` 接口新增 `confidence_score?` 字段；`database.ts` 迁移数组新增 `ALTER TABLE recommendations ADD COLUMN confidence_score REAL` 和 `rejection_tags_json TEXT`；`recommendation-repository.ts` 新增 `bulkUpdateConfidenceScore(taskId, score)` 方法；`external-model-call-service.ts` 在 `bulkUpdateConfidence()` 之后调用 `bulkUpdateConfidenceScore()` 回写 ML 可信度数值
- [2026-05-27] **T3 物理约束层 SLSQP** — `ReverseInferenceEngine.infer()` 新增 `physical_constraints` 参数解析（`mass_balance` 质量守恒 + `monotone_pairs` 单调性对）；差分进化完成后若有物理约束则以 DE 结果为 x0 启动 SLSQP 精化（`sp_optimize.minimize('SLSQP', constraints=...)`），收敛则替换 DE 结果，未收敛则保留 DE 结果；返回结果新增 `refinement_converged` 字段标记 SLSQP 是否成功
- [2026-05-27] **T5 分析快照机制** — `database.ts` 迁移数组新增 `decision_snapshots` 表（含 snapshot_id/task_id/desens_version/prompt_template_code/prompt_version_no/rule_version/ml_model_version/ood_status/confidence_score 字段，双索引）；`audit-repository.ts` 新增 `createDecisionSnapshot()`/`getDecisionSnapshot()`/`listDecisionSnapshotsByTask()` 三个方法；`external-model-call-service.ts` `callExternalModel()` 函数头生成 `snapshotId = uuidv4()`，建议保存成功后异步写入快照（包含模板编码/版本/ML版本/OOD状态/可信度评分）
- [2026-05-27] **T4 相似案例检索 CBR** — `task-repository.ts` 新增 `findSimilarArchivedTasks(taskId, topN=3)` 方法（5 分钟 Map 缓存，按 task_type 分区；从 `task_process_metric_values` 提取特征向量，只使用查询任务与候选任务的共有 field_code，计算归一化欧氏距离，返回按距离升序 Top-N 含 similarity=1/(1+distance)）；`index.ts` 新增 `ml:findSimilarArchived` IPC（ipcOk 格式）；`preload.ts` 新增 `ml.findSimilarArchived`；`prompt-rendering-service.ts` 引入 `taskRepository`，在 `buildRenderContext()` 中调用 CBR 并生成 `similar_cases` 文本注入渲染上下文（`{{similar_cases}}` 占位符，最多 3 条）
- [2026-05-27] **T6 多目标反推 + Pareto 方案** — `ml/server.py` `ReverseInferenceEngine.infer()` 完整重构：提取 `make_objective(deviation_penalty_weight)` 目标函数工厂，提取 `_run_opt(objective_fn, seed)` 辅助函数（DE + SLSQP 串联，物理约束透传 T3）；`_build_solution(x_opt, result, refinement_converged, solution_type, target_loss_fn)` 计算三项指标（expected_gain_score = 1-target_loss，risk_score 基于特征偏离度，execution_complexity 基于 DE 迭代次数）；`num_pareto >= 2` 时运行三组配置（conservative w=2.0 seed=43 / balanced w=0.5 seed=42 / aggressive w=0.0 seed=41）并以 `{'ok': True, 'pareto_solutions': [...]}` 格式返回；`ml-bridge-service.ts` `reverseInfer()` payload 新增 `physical_constraints`/`num_pareto_solutions` 字段，返回类型扩展 `pareto_solutions` 数组（含每方案的 7 个字段），超时从 60s 提升至 120s
- [2026-05-27] **T7 结构化驳回原因** — `recommendation-repository.ts` `decideRecommendation()` 新增 `rejection_tags_json` 参数：驳回时强制校验非空（解析 JSON 数组且长度 > 0，否则抛 Error），UPDATE 语句新增 `rejection_tags_json` 字段写入；`page-decision-center.js` 顶部新增 `REJECTION_REASON_TREE` 常量（5 大类：设备限制/排产计划/原料供应/安全合规/其他，共 17 个子项）；`window.openRejectionDrawer(recId, batchMode)` 动态创建 Drawer overlay（position:fixed + translateX(100%)→translateX(0) CSS 过渡，双 rAF 触发动画）；树形选择器（多选 checkbox + 分类折叠）；`_updateRejectionSubmitBtn()` 实时控制提交按钮 disabled 状态；`window.closeRejectionDrawer()` 反向动画 + setTimeout 移除 DOM；`window._submitRejectionDrawer()` 收集已选标签并调用 `_doDecideRec(recId, 'rejected', null, JSON.stringify(tags))`；`_doBatchReject(tags)` 批量驳回路径；`_renderRejectionTagBadges()` 在卡片中渲染已驳回标签徽章；`decideRec(id, 'rejected')` 和批量驳回均改为先打开 Drawer
- [2026-05-27] **T8 动态 Few-Shot 注入** — `recommendation-repository.ts` 新增 `getRejectedRecommendationsForTasks(taskIds, limit=10)` 方法（JOIN analysis_tasks + 过滤 expert_decision_status=rejected + rejection_tags_json IS NOT NULL + 按 updated_at DESC）；`prompt-rendering-service.ts` 引入 `recommendationRepository`，`buildRenderContext()` 在 CBR similar 结果基础上查询驳回记录，取前 3 条格式化（含任务名称/编码/操作目标/驳回原因标签/专家备注），注入 `rejection_history` 到渲染上下文（`{{rejection_history}}` 占位符，查询失败时退化为"无历史驳回教训"）；`buildPreviewContext()` 添加 `rejection_history` 示例预览文本
- [2026-05-27] **T9 反馈样本权重分层** — `database.ts` 迁移数组新增 `ALTER TABLE execution_feedbacks ADD COLUMN sample_class TEXT` 和 `sample_weight REAL`；`recommendation-repository.ts` 新增 `updateTaskFeedbackSampleClass(taskId, sampleClass, sampleWeight)` 方法（按 task_id 批量更新 execution_feedbacks）；`closed-loop-service.ts` `completeReview()` 中调用 `_classifyFeedbackSample(deviationSummary)` 分类（rejected_count=0→A，≥80%→C，其余→B）并写入权重（A=1.0/B=0.5/C=2.0）；`index.ts` `ml:trainFromArchived` handler 为每个归档样本查询 execution_feedback 权重并附加 `_sample_weight` 字段；`ml/server.py` `_train_worker` 在特征分离后提取 `_sample_weight`（以 _ 开头不会进入特征列），全量最终主模型 XGBoost `DMatrix` 传入 `weight=_w_all`（valid_mask 下的权重子集）
- [2026-05-27] **T10 SQLite 冷热分离** — `database.ts` 新增 `archiveDb` 第二连接变量、`getArchiveDatabasePath()`、`getArchiveDatabase()`（lazy 初始化，创建 `archived_audit_logs` 表含 archived_at 时间戳和三个索引）、`closeArchiveDatabase()` 函数；`closeDatabase()` 更新为同时关闭归档库；新建 `src/services/archive-maintenance-service.ts`（`ArchiveMaintenanceService` 类）：`archiveOldAuditLogs()` 将 90 天前的 audit_logs 以 INSERT OR IGNORE 写入 archive.db 再从主库删除（每次最多 5000 条），`checkWalSize()` 检测 -wal 文件超 100MB 时触发 PRAGMA wal_checkpoint(TRUNCATE)，`checkAndVacuumIfNeeded()` 按 freelist_count/page_count 检测碎片率超 20% 时执行 VACUUM（每周最多一次），`runMaintenance()` 串联调用三个任务；`index.ts` 引入服务，在 `app.whenReady()` 中注册 setTimeout（延迟 5 分钟首次运行）+ setInterval（每 4 小时 MAINTENANCE_INTERVAL_MS）
- [2026-05-27] **T11 Renderer 轻量状态总线** — 新建 `src/renderer/eventBus.js`（极简 pub/sub，29 行；`on`/`off`/`emit`/`once`，`on` 返回取消订阅函数，handler 异常单独 catch 不影响其他订阅者）；新建 `src/renderer/store.js`（全局响应式 store，38 行；`get`/`set`/`getAll`，`set` 值变更时通过 eventBus 广播 `store:change` 和 `store:change:<key>` 事件，三个初始键：currentUser/activeTaskId/mlServiceStatus）；`index.html` 在 `app.js` 之前引入两个脚本，存量页面零改动

---

## Phase 3：商业化体系 + 前端工业化

**目标**：建立可向客户交付的许可证授权体系，前端达到工业级视觉标准  
**预计周期**：4-5 周 / 6 个任务  
**当前状态**：✅ 全部完成（2026-05-27）

### 任务清单

| # | 状态 | 任务名称 | 改动文件 | 关键实现要点 |
|---|------|---------|---------|------------|
| T1 | ✅ | **Ed25519 许可证体系** | 新建 `src/services/license-service.ts`，`src/main/index.ts`，`src/main/preload.ts`，新建 `src/renderer/pages/page-license-center.js`，`src/renderer/index.html` | Node.js 原生 `crypto.verify('ed25519', ...)`，无需第三方库；解析 `{payload: base64JSON, signature: base64}` 格式；公钥硬编码于代码；版本分层（standard/enterprise/flagship）+ 功能位数组 + 到期/宽限期（7 天）+ 可选机器指纹绑定（CPU 型号 + 网卡 MD5）；`requireFeature()` 守卫接入高价值 handler |
| T2 | ✅ | **工业级配色方案** | `src/renderer/styles.css`，新增 `src/renderer/assets/fonts/` | CSS 变量覆盖：底色 `#0E1116`、卡片 `#1C232E`、正常绿 `#00E676`、警告黄 `#FFD600`、阻断红 `#D50000`；本地字体 Inter + JetBrains Mono woff2；支持现有三套主题变量同步调整；不破坏深色/护眼/高对比三主题 |
| T3 | ✅ | **预测可信度看板 UI** | `src/renderer/pages/page-ml-monitor.js`，`src/renderer/styles.css` | 点预测值 + q10-q90 置信区间（HTML 进度条）+ OOD 状态灯（纯 CSS 三色 LED，green/yellow/red 脉冲呼吸效果）+ Top-3 SHAP 贡献柱图（SVG 内联，无需 chart 库）；在 page-ml-monitor 预测查询 Tab 展示 |
| T4 | ✅ | **专家反馈抽屉表单** | `src/renderer/pages/page-decision-center.js` | 驳回按钮触发右侧 Drawer（CSS translateX 过渡）；多级树状驳回原因 JS 常量（设备/排产/原料/安全/其他，各含 3-4 子项）；历史相似案例双视窗对比（Drawer 内异步加载 ml:findSimilarArchived）；输入数值实时物理安全区间校验（decideRec Modal 读取 suggested_range_min/max，oninput 实时验证，越界时提交按钮 disabled） |
| T5 | ✅ | **脱敏分级可视化** | `src/renderer/pages/page-audit-center.js`，`src/renderer/styles.css` | 新增"字段分级矩阵" Tab（从 `field_classification` 表加载），A/B/C 三色标签；C 类字段"查看原值"触发 Capability Token 二次确认弹窗（依赖 Phase 1 T4 和 T7） |
| T6 | ✅ | **Pareto 方案对比卡片** | `src/renderer/pages/page-ml-monitor.js`，`src/renderer/styles.css` | 三列 CSS Grid 卡片（保守/平衡/激进）展示反推结果；每列含推荐参数列表、收益评分图标 + 百分比、风险色条、执行难度星级；新增 mlRunParetoInfer 按钮 |

### Phase 3 依赖顺序
```
T1（许可证）→ T5（分级可视化，高权限操作需 feature guard）
T2（配色）→ T3/T4/T5/T6（UI 组件使用新 CSS 变量）
Phase 2 T7（结构化驳回）→ T4（抽屉表单是 T7 的前端实现）
Phase 2 T6（Pareto）→ T6（Pareto 卡片展示 T6 的输出数据）
```

### Phase 3 验收标准
1. 有效许可证文件可通过 UI 导入，签名篡改的许可证返回明确错误
2. 无许可证时 `ml:trainFromArchived` 返回"功能 ml.train 未授权"
3. 工业配色在全部 16 个现有页面正常显示，无样式破坏
4. OOD 状态灯在 page-ml-monitor 三种颜色均可触发
5. 驳回 Drawer 弹出、选择、提交后 DB 记录正确
6. 字段分级矩阵页面显示 A/B/C 分级，C 类"查看原值"触发二次确认

### Phase 3 完成记录

- [2026-05-27] **T6 Pareto 方案对比卡片** — `page-ml-monitor.js` 新增 `_buildParetoCardsHtml(solutions)` 函数（三列 `auto-fit minmax(260px,1fr)` CSS Grid，每列一个方案卡片）；`_PARETO_CFG` 常量定义三种方案图标/颜色/描述；每卡片含：收益评分进度条（#00E676）、风险色条（三色阈值）、执行难度五星评级（★☆，颜色随难度变化）、推荐参数列表（最多 5 条，超宽截断）、收敛状态徽章 + SLSQP 精化标记；`_buildSingleRecommendationsTable()` 和 `_buildPredictAtOptimumTable()` 重构为独立函数（单方案回退路径复用）；`_buildReverseResultHtml()` 检测 `pareto_solutions.length>=2` 则路由至 Pareto 卡片，否则回退单方案；反推 Tab 新增"⚗ Pareto 多目标反推"按钮，调用 `mlRunParetoInfer()` 以 `num_pareto_solutions:3` 发起请求
- [2026-05-27] **T5 脱敏分级可视化** — `page-audit-center.js` Tab 栏新增"字段分级矩阵" Tab；`_loadFieldClassificationMatrix()` 异步加载 `field:listAll()` 数据，按 A/B/C 三级分组（unset 归尾部），每组展示分级说明横幅 + 字段数据表格（字段编码/名称/分类/可外发/可还原/操作）；C 类字段显示"查看原值"按钮；`viewCFieldOriginalValue(fieldCode)` 调用 `requestCapabilityToken('cdp:export', ...)` 触发密码二次验证弹窗，通过后显示引导提示；`styles.css` 新增 `.field-cls-badge`（圆形徽章，cls-A 绿/cls-B 黄/cls-C 红）
- [2026-05-27] **T4 专家反馈抽屉表单** — `page-decision-center.js` `decideRec()` 采纳路径重构：从 `suggested_range_min/max` 提取物理安全区间并显示提示信息；`decideExecVal` 输入框绑定 `_validateExecValRange()`（oninput 实时校验：空值→合法、超出区间→disabled+红色警告、接近边界→黄色提示、区间内→绿色确认）；`confirmDecideBtn` 动态 disabled 控制；驳回 Drawer 新增"相似案例驳回记录"面板（id=rejection-similar-panel，`_loadRejectionSimilarCases()` 异步调用 `ml:findSimilarArchived(taskId,3)`，展示相似任务名称+相似度百分比的迷你卡片列表）
- [2026-05-27] **T3 预测可信度看板 UI** — `page-ml-monitor.js` 新增四个辅助函数：`_buildOodLed(oodStatus)` 三色脉冲 LED（#00E676/in_dist、#FFD600/near_boundary、#D50000/out_of_dist，CSS oodPulse 关键帧动画）；`_buildConfidenceBar(score)` 0-1 置信度进度条（三色阈值 ≥0.7 绿/≥0.4 黄/<0.4 红）；`_buildIntervalBar(predicted, q10, q90)` q10-q90 区间可视化（相对域 +15% 边距，蓝色区间带 + 垂直预测值标记，宽110px）；`_buildShapBarSvg(topFeatures)` Top-3 SHAP 内联 SVG 水平柱图（200×66px，正贡献红色/负贡献绿色，标签宽90px）；`queryMLResult()` 重构：detail-grid 新增 OOD 状态灯和置信度评分项；预测结果表 "q10-q90" 列改为区间可视化（数值+进度条）；SHAP 区段改为每目标一个 SVG 柱图卡片；异常检测行背景色更新为 rgba(213,0,0,0.08)；`styles.css` 新增 `@keyframes oodPulse` 关键帧
- [2026-05-27] **T2 工业级配色方案** — `styles.css` `:root` 变量更新（--bg-primary #0E1116 / --bg-secondary #141B22 / --bg-tertiary #1A2230 / --bg-card #1C232E / --bg-hover #222B38 / --success #00E676 / --warning #FFD600 / --danger #D50000 / --border #1E2D40 / --border-light #2A3D55）；新增 `--accent-translucent` 变量（dark/light/eye-care 三主题各自适配）；新增 `@font-face` 声明（Inter Variable + JetBrains Mono Variable，`src/renderer/assets/fonts/` 目录，swap 降级）；`body` font-family 改为 Inter 优先；专业导航块侧边栏背景从 `#0b1f3e` 更新为 `#0A1118`/`#080E14` 更深工业黑，边框更新；新建 `src/renderer/assets/fonts/FONTS.txt` 说明字体文件获取方式
- [2026-05-27] **T1 Ed25519 许可证体系** — 新建 `src/services/license-service.ts`（`LicenseService`：Ed25519 SPKI DER 公钥硬编码，`getLicenseStatus()` 1 分钟缓存、`importLicense()` 写入 settings、`revokeLicense()` 清除、`requireFeature()` 守卫、`getMachineFingerprint()` CPU+MAC MD5；`_verifyAndParse()` 完整验证流程：Base64 解码→crypto.verify→JSON 解析→指纹校验→宽限期计算）；`index.ts` 引入 `licenseService`，在 `ml:trainFromArchived` / `cdp:export` / `model:enqueue` 三个高价值 handler 头部调用 `requireFeature()`，新增 4 个 IPC：`auth:getLicenseStatus` / `auth:importLicense` / `auth:revokeLicense` / `auth:getMachineFingerprint`；`preload.ts` 新增 `license` 命名空间（4 个方法）；新建 `src/renderer/pages/page-license-center.js`（状态卡片 + 机器指纹 + JSON 导入表单 + 吊销操作，全局函数 `renderLicenseCenter` / `copyMachineFingerprint` / `importLicense` / `loadLicenseFromFile` / `revokeLicense`）；`index.html` 新增页面 div + 脚本标签 + 侧边栏导航项；`app.js` 新增页面标题映射和 `switchPage` 路由；`styles.css` 新增许可证中心样式（`.license-center-wrap` / `.license-info-grid` / `.license-feature-badge` 等）

---

## 新引入的依赖库

| 库 | 用途 | 引入位置 | npm 命令 | 是否需要 electron-rebuild |
|---|------|---------|---------|--------------------------|
| `hash-wasm` | Argon2id 密码哈希 | 主进程 | `npm install hash-wasm` | **否**（纯 WASM） |
| `ajv@8` | LLM 输出 JSON Schema 校验 | 主进程 src/services | `npm install ajv` | **否**（纯 JS） |
| scikit-learn `IsolationForest` | OOD 检测 | ml/server.py（已在 requirements.txt） | 无需新增 | — |
| scipy `SLSQP` | 物理约束反推优化 | ml/server.py（已有） | 无需新增 | — |
| Node.js `crypto` Ed25519 | 许可证签名校验 | 主进程（Node.js 15+ 原生） | 无需新增 | — |

---

## 推荐 Session 节奏

```
Session 1:  P1-T1（Argon2id）+ P1-T6（ML 鉴权）
Session 2:  P1-T7（字段分级矩阵 DDL + Repository + IPC）
Session 3:  P1-T8（HMAC 伪名）+ P1-T5（移除真实字段名）
Session 4:  P1-T2（AJV Schema）+ P1-T3（IpcResult<T>）
Session 5:  P1-T9（结构化 restore 重构）+ P1-T10（恢复审计表）
Session 6:  P1-T4（Capability Token）
Session 7:  P2-T1（OOD 引擎）+ P2-T2（可信度评分）
Session 8:  P2-T5（Snapshot 机制）+ P2-T4（CBR 相似案例）
Session 9:  P2-T3（SLSQP 物理约束）+ P2-T6（Pareto 方案）
Session 10: P2-T7（结构化驳回 DB + UI Drawer）
Session 11: P2-T8（Few-Shot 注入）+ P2-T9（样本权重）
Session 12: P2-T10（SQLite 冷热分离）+ P2-T11（状态总线）
Session 13: P3-T1（许可证体系：LicenseService + IPC + page-license-center）
Session 14: P3-T2（工业配色 + 本地字体）
Session 15: P3-T3（可信度看板）+ P3-T4（抽屉表单）+ P3-T5/T6（分级可视化 + Pareto 卡片）
```

---

## 追加功能（用户需求驱动）

### 贝叶斯 DAG 因果推断引擎（数据门控版）

**状态**：✅ 已完成（2026-05-28）  
**背景**：原计划"需 200+ 结构化驳回样本后启动"，用户决定先将代码实现到位，通过门控接口等待数据量达标后自动解锁，不再等待。

**改动文件**：`ml/server.py`、`src/services/ml-bridge-service.ts`、`src/main/index.ts`、`src/main/preload.ts`、`src/renderer/pages/page-ml-monitor.js`、`src/renderer/app.js`

**关键实现**：
- `ml/server.py` 新增 `DagAnalysisEngine` 类：实现简化版 PC 算法（Fisher-Z 条件独立性检验 → 图剪枝 → V-结构定向 → Meek R1 规则），无新依赖（numpy/scipy 已有）；新增 `/dag_analysis` HTTP 端点
- `ml-bridge-service.ts` 新增 `dagAnalysis(payload)` 方法（60s 超时）
- `index.ts` 新增两个 IPC handler：
  - `ml:dagStatus`：查询 `recommendations` 表中 `rejection_tags_json IS NOT NULL` 记录数，返回 `{currentCount, requiredCount:200, unlocked, progressPct}`
  - `ml:dagAnalysis`：门控检查（< 200 条返回 INSUFFICIENT_DATA）→ 从归档任务聚合特征矩阵（共有字段 >= 50% 任务 + 最多 30 列）→ 调用 ML 服务运行 PC 算法
- `preload.ts` 新增 `ml.dagStatus` / `ml.dagAnalysis`
- `page-ml-monitor.js` 新增"🔬 因果推断" Tab（第五个）：
  - 未解锁：进度条 + 当前样本数 / 200 + 操作引导
  - 已解锁：「开始因果分析」按钮 + 分析结果（SVG 因果图 + 边明细表格）
  - SVG 可视化：网格布局，绿色实线箭头 = 已定向因果边，黄色虚线 = 待定边，最多展示 15 节点

**门控设计**：代码完整实现，样本不足时 UI 展示进度条（已积累 N / 200），达到阈值后按钮自动解锁；无需人工干预。

**完成记录**：
- [2026-05-28] **贝叶斯 DAG 因果推断（门控版）** — 算法基于 numpy/scipy 纯 Python 实现，无新 npm/pip 依赖；前端进度门控 UI 完整，分析结果含 SVG 图 + 边明细表格

### new/ 文档差距分析与补充实现（2026-05-28）

**背景**：读取 `new/` 目录全部 10 份文档（架构蓝图、前沿技术报告、许可证体系设计、V2.0 落地规划书等），对比 V2.0 计划发现 8 项未覆盖的功能点（G1-G8），优先实现前 4 项可操作、高价值的功能。

---

### G1: SQLite PRAGMA 性能调优

**状态**：✅ 已完成（2026-05-28）  
**来源**：`new/工智策 V2.0 落地规划与系统优化规范书.md`

**改动文件**：`src/main/database.ts`

**关键实现**：
- 主库新增 `db.pragma('cache_size = -64000')` — 64 MB 页面缓存，减少磁盘 I/O
- 主库新增 `db.pragma('synchronous = NORMAL')` — WAL 模式下充分安全，兼顾持久性与性能
- 归档库新增 `archiveDb.pragma('cache_size = -16000')` — 16 MB 缓存（归档库读多写少）
- 归档库同步设置 `synchronous = NORMAL`

**完成记录**：
- [2026-05-28] **G1 SQLite PRAGMA** — database.ts `initDatabase()` 和 `getArchiveDatabase()` 均添加 cache_size + synchronous 配置，覆盖主库和备用路径共 3 处

---

### G2: restore() 物理边界沙箱（Double-Gatekeeper）

**状态**：✅ 已完成（2026-05-28）  
**来源**：`new/gemin工智策·系统架构深度优化与演进蓝图.md` §2.2、`new/工智策 V2.0 落地规划与系统优化规范书.md` §3.3

**改动文件**：`src/repositories/process-repository.ts`、`src/services/desensitization-pipeline.ts`

**关键实现**：
- `process-repository.ts` 新增 `getFieldSafeRange(fieldCode)` 方法：依次查询 `process_metric_definitions` → `raw_material_metric_definitions` → `product_quality_metric_definitions`，返回 `{safe_range_min, safe_range_max}`
- `desensitization-pipeline.ts` `restore()` 函数 FULL_RESTORE 路径新增物理边界检验：
  - 对 `recommended_value_restored` / `suggested_actual_restored` / `adjustment_amount_restored` 三个数值字段各自校验
  - 越界则截断（clamp 到边界值），设置 `item._physical_overflow_clamped = true`
  - 同时写入 `CRITICAL_RECOVERY_OVERFLOW` 审计事件（含字段编码、原值、截断值、安全范围）
  - 整个检验块 try-catch 包裹，失败不阻断主流程

**完成记录**：
- [2026-05-28] **G2 物理边界沙箱** — 在 restore() FULL_RESTORE 段添加 `_getFieldSafeRange()` 调用 + 三字段 clamp 逻辑 + `CRITICAL_RECOVERY_OVERFLOW` 审计写入

---

### G3: LLM 候选值安全槽位约束注入

**状态**：✅ 已完成（2026-05-28）  
**来源**：`new/工智策 V2.0 落地规划与系统优化规范书.md` §2.B、`new/gemin工智策·系统架构深度优化与演进蓝图.md` §2.2

**改动文件**：`src/services/prompt-rendering-service.ts`

**关键实现**：
- 导入 `processRepository`
- `buildRenderContext()` 新增 `physical_constraints` 变量：循环任务的 `process_metric_values`，为每个有 `safe_range_min/max` 的字段生成约束行
- 生成带标题的"【系统安全约束指令 — 强制执行】"指令文本，注入为 `{{physical_constraints}}` 占位符
- 查询失败时降级为"无约束"文本，不阻断主流程
- `buildPreviewContext()` 同步添加示例占位

**完成记录**：
- [2026-05-28] **G3 物理约束注入** — prompt-rendering-service.ts `buildRenderContext()` 添加约束文本生成逻辑，提示词模板可使用 `{{physical_constraints}}` 占位符引用强制安全区间约束

---

### G4: 认知/偶然不确定性分解（Aleatoric vs Epistemic）

**状态**：✅ 已完成（2026-05-28）  
**来源**：`new/docs/frontier-technology-report-2026-05-27.md` §2.3

**改动文件**：`ml/server.py`、`src/services/ml-bridge-service.ts`、`src/renderer/pages/page-ml-monitor.js`

**关键实现**：
- `ml/server.py` `predict_with_model()` 新增不确定性分解：
  - `aleatoric_uncertainty` = 各目标分位数区间相对宽度均值 / 0.5（归一化到 0-1），估计数据噪声
  - `epistemic_uncertainty` = min(1, -ood_score / 0.5)（OOD score 越负→认知不确定性越高），估计模型知识缺口
  - 两个字段追加到 `predict_with_model()` 返回值和 `prediction_json` 中
- `_format_ml_prediction()` 透传两个新字段到顶层响应
- `ml-bridge-service.ts` `MLPredictionOutput` 接口新增 `aleatoric_uncertainty?` 和 `epistemic_uncertainty?` 字段
- `page-ml-monitor.js` 新增 `_buildUncertaintyBar(score, color)` 辅助函数（蓝色/黄色进度条）；预测详情面板新增偶然不确定性（蓝 #64B5F6）和认知不确定性（黄 #FFD600）两行显示

**不确定性解读指引**：
- 偶然不确定性高（>50%）→ 工艺本身波动大，需关注过程稳定性
- 认知不确定性高（>50%）→ 当前工况偏离训练数据，建议补充该区域样本（主动学习）

**完成记录**：
- [2026-05-28] **G4 不确定性分解** — server.py 无新依赖（numpy 已有），bridge-service + UI 同步更新；前端进度条蓝色=偶然、黄色=认知，两项指标均来自 predict 响应顶层字段

---

### new/ 文档差距项 G5-G8（2026-05-28 全部完成）

| 项 | 状态 | 功能 | 实现要点 |
|---|------|------|---------|
| G5 | ✅ | **Buckingham π 无量纲化同构脱敏** | `desensitization-pipeline.ts` 新增 `computeBuckinghamPi()` + 四层策略块（processLayer2/3/4/5）；π = (x - μ) / (3σ)，输出 ≈[-1,1]，LLM 无法反推绝对值；`restore()` 新增 `BUCKINGHAM_PI` 分支（逆变换 x = mean + π × scale）；策略类型名 `buckingham_pi` |
| G6 | ✅ | **差分隐私预算追踪（每日调用次数上限）** | `external-model-call-service.ts` 新增 `checkDpBudget()` / `consumeDpBudget()` 私有方法；调用前检查 `app_settings.dp_budget_daily_limit`（默认100），超限返回 `CallStatus.CANCELLED`；成功后 `consumeDpBudget()` 递增 `dp_budget_used_today`，惰性按日期重置；IPC `audit:getDpBudget / setDpBudgetLimit / resetDpBudgetToday`；UI 进度条 + 上限配置表单 |
| G7 | ✅ | **组合重识别风险评分（k-匿名性 Combo 版）** | `desensitization-pipeline.ts` 新增 `computeReidentificationRisk(taskId, externalFieldCount)`；k ≈ datasetSize / 2^n（n=外发字段数），风险评分 = 1 - min(1, k/5)；IPC `audit:computeReidentificationRisk`（自动统计非 P0_BLOCK 字段数）；UI "组合重识别风险"按钮 + 四指标面板 |
| G8 | ✅ | **格式保留加密伪名（FPE Pseudonym）** | `desensitization-pipeline.ts` 新增 `computeFpePseudonym()` — HMAC 种子驱动 Fisher-Yates 置换，大写→大写、小写→小写、数字→数字、标点保留；四层策略块支持 `fpe_pseudonym` 策略类型；`restore()` 新增 `FPE_PSEUDONYM` 分支（使用 original_value 回填） |

**完成记录**：
- [2026-05-28] **G5 Buckingham π** — `processLayer2/3/4/5` 各新增一个策略块，`restore()` 新增 `BUCKINGHAM_PI` 逆变换分支；新增 `computeBuckinghamPi()` 私有方法
- [2026-05-28] **G6 DP 预算** — `external-model-call-service.ts` `checkDpBudget()` + `consumeDpBudget()`；3 个 IPC handler；`page-audit-center.js` 隐私度量 Tab 新增 DP 预算管理卡片（进度条 + 上限配置 + 一键重置）
- [2026-05-28] **G7 重识别风险** — `computeReidentificationRisk()` 公开方法；IPC `audit:computeReidentificationRisk`；UI 四指标网格 + 风险等级色标
- [2026-05-28] **G8 FPE 伪名** — `computeFpePseudonym()` 私有方法（无第三方库，纯 HMAC+Fisher-Yates）；`processLayer2/3/4/5` 各新增 `fpe_pseudonym` 策略块；`restore()` 新增 `FPE_PSEUDONYM` 分支

---

## Phase 4：docx 核心文档新增差距项（DR 系列）

**背景**：2026-05-28 将 `new/` 目录 5 份 `.docx` 文件转换为可读文本后重新进行差距分析，发现 10 项在 Phase 1-3 及追加功能中均未覆盖的关键规范要求，统一收录于此，按优先级分级推进。  
**规范来源**：
- `new/工智策 V2.0 落地规划与系统优化规范书 (深度执行版).txt` — IPC 网关、DDL、算法伪代码
- `new/工智策全栈架构与UI设计永久规范书.txt` — 永久 CSS 设计令牌、HTML5 模板工厂
- `new/工智策本地离线抗疲劳字体操作手册.txt` — 本地字体包下载与注入规范  
**当前状态**：✅ 全部完成（2026-05-28）

### 任务清单

| # | 优先级 | 状态 | 任务名称 | 改动文件 |
|---|--------|------|---------|---------|
| DR-1 | 🔴 紧急 | ✅ 已完成 | **`desens_uuid_map` 跨任务持久 FPE 映射表** | `database.ts`，新建 `src/repositories/desens-uuid-map-repository.ts`，`desensitization-pipeline.ts` |
| DR-2 | 🔴 紧急 | ✅ 已完成 | **`industrial_limits` 绝对物理极值表** | `database.ts`，新建 `src/repositories/industrial-limits-repository.ts`，`src/main/index.ts`，`src/main/preload.ts` |
| DR-3 | 🔴 紧急 | ✅ 已完成 | **本地离线抗疲劳字体包落盘** | 新建 `download-fonts.js`，`src/renderer/assets/fonts/`（4 个 woff2 文件），`src/renderer/styles.css` |
| DR-4 | 🔴 紧急 | ✅ 已完成 | **IPC 令牌桶限流（Token Bucket）** | 新建 `src/main/utils/rate-limiter.ts`，`src/main/index.ts` |
| DR-5 | 🟠 重要 | ✅ 已完成 | **CSS 永久设计令牌修正** | `src/renderer/styles.css` |
| DR-6 | 🟠 重要 | ✅ 已完成 | **Buckingham π 公式修正（依赖 DR-2）** | `src/services/desensitization-pipeline.ts` |
| DR-7 | 🟠 重要 | ✅ 已完成 | **`decision_snapshots` 缺失字段补全** | `src/main/database.ts`，`src/repositories/audit-repository.ts`，`src/services/external-model-call-service.ts` |
| DR-8 | 🟠 重要 | ✅ 已完成 | **贝叶斯 BBN 条件概率增量更新** | `ml/server.py`，`src/main/database.ts`，`src/services/ml-bridge-service.ts`，`src/main/index.ts`，`src/main/preload.ts` |
| DR-9 | 🟡 一般 | ✅ 已完成 | **HTML5 `<template>` 原生组件工厂** | `src/renderer/index.html`，相关新增页面模块 |
| DR-10 | 🟡 一般 | ✅ 已完成 | **IPC 窗口 ID 来源校验** | `src/main/index.ts` |

---

### DR-1：`desens_uuid_map` 跨任务持久 FPE 映射表

**优先级**：🔴 紧急  
**规范来源**：深度执行版 §二.A "FPE 格式保留加密映射表"  
**问题**：现有 `task_field_mappings` 是按任务隔离的临时映射，同一设备位号（如 `R-102A`）在不同任务中会生成不同的 FPE 密文，导致跨任务归档比对时无法复现同一映射关系；且无法提供"仅内部只读"的最高机密存储。

**DDL（严格依照规范书）**：
```sql
CREATE TABLE IF NOT EXISTS desens_uuid_map (
    uuid_anchor VARCHAR(64) PRIMARY KEY,     -- 如 'DEV-9c8b'（FPE 输出密文）
    raw_value   VARCHAR(128) NOT NULL,       -- 真实设备号 'R-102A'
    fpe_cipher  VARCHAR(128) NOT NULL,       -- 与 uuid_anchor 一致，冗余保留字段
    created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_desens_map_raw ON desens_uuid_map(raw_value);
```

**关键实现**：
1. `database.ts` 迁移数组新增建表语句
2. 新建 `src/repositories/desens-uuid-map-repository.ts`：
   - `lookupByRaw(rawValue)` — 按原始值查询已有 uuid_anchor（避免重复生成不同密文）
   - `lookupByAnchor(anchor)` — 按 uuid_anchor 还原原始值（用于 restore 流程）
   - `upsertMapping(rawValue, fpeAnchor)` — 首次写入或幂等更新
3. `desensitization-pipeline.ts` `computeFpePseudonym()` 改造：调用前先 `lookupByRaw()`，若已有则复用同一 uuid_anchor；否则计算后 `upsertMapping()` 持久化；`restore()` 中 `FPE_PSEUDONYM` 分支改为优先查询 `desens_uuid_map.lookupByAnchor()` 还原（比 `original_value` 字段更可靠）

---

### DR-2：`industrial_limits` 绝对物理极值表

**优先级**：🔴 紧急  
**规范来源**：深度执行版 §一.B.2 "逆向恢复物理极值沙箱表"、§三.1 `DimensionlessTransformer`  
**问题**：现有 `process_metric_definitions` 存储的是工艺设计值（可调节的"目标"范围），而非设备/物质的绝对物理极限；Double-Gatekeeper 和 Buckingham π 公式需要的是后者（如反应器绝对耐压上限、物质沸点），两者不可混用。

**DDL（严格依照规范书）**：
```sql
CREATE TABLE IF NOT EXISTS industrial_limits (
    param_code  VARCHAR(32) PRIMARY KEY,     -- 如 'TEMP_REACT_01'（与 field_code 对应）
    param_name  VARCHAR(64) NOT NULL,        -- 可读名称，如 '一号反应器温度'
    min_value   REAL NOT NULL,               -- 物理极限下界（绝对安全最低值）
    max_value   REAL NOT NULL,               -- 物理极限上界（绝对安全最高值）
    unit        VARCHAR(16)                  -- 物理单位，如 '℃'、'MPa'、'kg/h'
);
```

**关键实现**：
1. `database.ts` 迁移数组新增建表语句
2. 新建 `src/repositories/industrial-limits-repository.ts`：
   - `getLimit(paramCode)` → `{min_value, max_value, unit}` | null
   - `listAllLimits()` → 全量列表（供 UI 展示管理）
   - `upsertLimit(paramCode, paramName, minValue, maxValue, unit)`
   - `deleteLimit(paramCode)`
3. `src/main/index.ts` 新增 IPC：
   - `industrialLimits:list` — 列出全部
   - `industrialLimits:upsert` — 新增或更新（含参数校验：`min_value < max_value`）
   - `industrialLimits:delete` — 删除（二次确认，写审计日志）
4. `src/main/preload.ts` 新增 `industrialLimits` 命名空间（3 个方法）
5. 在 `page-audit-center.js` 或 `page-process-modeling.js` 中新增"物理极值管理" Tab，支持增删改查

---

### DR-3：本地离线抗疲劳字体包落盘

**优先级**：🔴 紧急  
**规范来源**：`工智策本地离线抗疲劳字体操作手册.txt` 全文、`工智策本地离线抗疲劳字体配置与打包指南.txt` 全文  
**问题**：Phase 3 T2 仅在 `styles.css` 写了 `@font-face` 声明和占位 `FONTS.txt`，实际 woff2 字体文件未落盘，在断网工控机上无法加载，抗疲劳设计形同虚设。

**4 个必须落盘的字体文件**（Fontsource Latin 子集，总计约 56KB）：
- `src/renderer/assets/fonts/Inter-Regular.woff2`（Inter weight 400，常规阅读防疲劳）
- `src/renderer/assets/fonts/Inter-SemiBold.woff2`（Inter weight 600，标题/卡片头）
- `src/renderer/assets/fonts/JetBrainsMono-Regular.woff2`（等宽数字 weight 400，常规数值表格）
- `src/renderer/assets/fonts/JetBrainsMono-Bold.woff2`（等宽数字 weight 700，核心大屏/超警戒值）

**关键实现**：
1. 新建 `download-fonts.js`（项目根目录）— 双镜像容灾下载脚本（主通道 UNPKG / 备用通道 jsDelivr-Fastly），代码严格按操作手册 §二完整复现，纯原生 Node.js `https` 模块，无外部依赖，支持 HTTP 301/302 自动重定向追踪，15s 超时
2. `src/renderer/styles.css` 顶部（现有 `@font-face` 声明区域）替换为操作手册 §三的标准代码（4 个 `@font-face` 块 + `:root` 字体变量绑定），完整格式：
   ```css
   @font-face {
     font-family: 'Inter';
     src: url('./assets/fonts/Inter-Regular.woff2') format('woff2');
     font-weight: 400; font-style: normal; font-display: swap;
   }
   /* ... SemiBold / JetBrains Regular / Bold 同理 */
   :root {
     --font-family-base: "Inter", -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
     --font-family-mono: "JetBrains Mono", "Roboto Mono", monospace;
   }
   ```
3. 删除 Phase 3 T2 创建的 `src/renderer/assets/fonts/FONTS.txt` 占位文件（已无必要）
4. 验证：`package.json` build 配置的 `"files"` 包含 `"src/renderer/**/*"` 通配符，woff2 文件自动随打包进入 `.exe`（无需额外配置）

**下载命令**（联网开发机上执行一次）：
```bash
node download-fonts.js
```

---

### DR-4：IPC 令牌桶限流（Token Bucket）

**优先级**：🔴 紧急  
**规范来源**：深度执行版 §一.1.B "主进程安全网关拦截器"  
**问题**：现有高危 IPC 只有 Capability Token 一次性授权（Phase 1 T4），无连续调用频率保护；攻击者若拿到 token 可在短时间内暴力调用；规范书要求"单窗口每分钟最多 30 次敏感接口"的令牌桶硬限流。

**关键实现**：
1. 新建 `src/main/utils/rate-limiter.ts`：
   ```typescript
   export class RateLimiter {
     private tokens: number;
     private readonly maxTokens: number;
     private lastRefill: number;
     private readonly intervalMs: number;
     constructor(opts: { tokensPerInterval: number; intervalMs?: number }) {
       this.maxTokens = opts.tokensPerInterval;
       this.tokens = this.maxTokens;
       this.intervalMs = opts.intervalMs ?? 60_000; // 默认 1 分钟
       this.lastRefill = Date.now();
     }
     tryRemoveTokens(count = 1): boolean {
       this._refill();
       if (this.tokens < count) return false;
       this.tokens -= count;
       return true;
     }
     private _refill(): void {
       const now = Date.now();
       const elapsed = now - this.lastRefill;
       if (elapsed >= this.intervalMs) {
         this.tokens = this.maxTokens;
         this.lastRefill = now;
       }
     }
   }
   ```
2. `src/main/index.ts` 顶部附近初始化：
   ```typescript
   import { RateLimiter } from './utils/rate-limiter';
   const sensitiveIpcLimiter = new RateLimiter({ tokensPerInterval: 30 });
   ```
3. 在以下敏感 handler 的参数校验之后、业务逻辑之前，插入限流检查：
   - `model:callExternalModel` / `model:enqueue`
   - `ml:trainFromArchived` / `ml:reverseInfer` / `ml:dagAnalysis`
   - `desensitization:restore`
   - `cdp:export`
   - `backup:restore`
   ```typescript
   if (!sensitiveIpcLimiter.tryRemoveTokens(1)) {
     return ipcErr('IPC_RATE_LIMIT_EXCEEDED', '调用过于频繁，请稍后再试（每分钟最多 30 次）');
   }
   ```
4. 限流触发时同步写入 `audit_logs`（action_code: `'IPC_RATE_LIMIT_HIT'`）

---

### DR-5：CSS 永久设计令牌修正

**优先级**：🟠 重要  
**规范来源**：`工智策全栈架构与UI设计永久规范书.txt` §3.2 "工业级设计令牌字典（永久宪法）"  
**问题**：Phase 3 T2 实现的 CSS 变量色值与永久规范书存在偏差（如底色、文字色、状态色），将导致后续所有模块与规范不一致；规范书明确标注这是"黄金宪法，严禁写死数值"。

**需修正的 CSS 变量**（严格按规范书 §3.2）：

| 变量名 | 规范书要求值 | 当前实现值 | 用途 |
|--------|-------------|-----------|------|
| `--color-bg-base` | `#14171E` | `#0E1116` | 最底层消光碳黑背景 |
| `--color-bg-surface` | `#1C1F2A` | `#1C232E` | 卡片、面板背景 |
| `--color-bg-elevated` | `#252936` | 缺失 | 悬停、弹窗背景 |
| `--color-border-subtle` | `rgba(255,255,255,0.04)` | 缺失 | 极弱对齐格线 |
| `--color-border-base` | `rgba(255,255,255,0.08)` | `#1E2D40` | 标准边界分割线 |
| `--color-text-primary` | `#DDE3EC` | `#FFFFFF` | 核心工艺数字（消光乳白） |
| `--color-text-regular` | `#94A1B5` | 缺失 | 正文、参数描述 |
| `--color-text-muted` | `#5C6A7F` | 缺失 | 占位符、单位、注释 |
| `--color-status-safe` | `#10B981` | `#00E676` | 正常/就绪（静默正绿） |
| `--color-status-warning` | `#EAB308` | `#FFD600` | 偏离预警（温和琥珀黄） |
| `--color-status-critical` | `#F43F5E` | `#D50000` | 物理阻断（冷调暗红） |
| `--color-status-info` | `#3B82F6` | 缺失 | AI 建议/系统提示（工业蓝） |

**同时新增规范书要求的工业 CSS 类**（§3.3 抗疲劳视觉公理）：
```css
/* 核心数字等宽对齐规约 */
.industrial-value {
  font-family: var(--font-family-mono);
  font-variant-numeric: tabular-nums lining-nums;
  letter-spacing: -0.01em;
  text-align: right;
}
/* High-Performance 数据表格（斑马纹 + 悬停十字追踪） */
.gw-table { width: 100%; border-collapse: collapse; }
.gw-table tr:nth-child(even) td { background: rgba(255,255,255,0.01); }
.gw-table td { padding: 8px 12px; border-bottom: 1px solid var(--color-border-subtle); font-size: var(--text-sm); }
.gw-table tr:hover td { background: rgba(59,130,246,0.08) !important; color: #FFF; }
/* 推荐卡片左侧 4px 指示条（废弃全色块，仅条状提示） */
.gw-rec-card { position: relative; background: var(--color-bg-surface); border: 1px solid var(--color-border-base); border-radius: var(--radius-md); padding: var(--space-md); overflow: hidden; }
.gw-rec-card::before { content: ""; position: absolute; top: 0; left: 0; bottom: 0; width: 4px; background: var(--color-status-info); }
.gw-rec-card.p1::before { background: var(--color-status-critical); }
.gw-rec-card.p2::before { background: var(--color-status-warning); }
.gw-rec-card.p4::before { background: var(--color-status-safe); }
```

**注意**：修改时必须同步检查深色/护眼/高对比三套主题变量块，确保覆盖关系正确，不破坏现有视觉效果。

---

### DR-6：Buckingham π 公式修正（依赖 DR-2）

**优先级**：🟠 重要  
**规范来源**：深度执行版 §三.1 `DimensionlessTransformer.encode()` 伪代码  
**问题**：G5 实现的 `computeBuckinghamPi()` 使用历史统计量（均值 μ、标准差 σ）作为参数，与规范书要求不符；规范书明确要求从 `industrial_limits` 表获取物理极值，公式为 `π = (x - mean_v) / ((max_v - min_v) / 2.0)`（mean_v 为极值中点），输出保证 [-1, 1]，且与绝对值完全解耦（即便攻击者知道公式，缺少 industrial_limits 数据也无法反推）。此任务必须在 DR-2 完成后执行。

**规范公式（严格依照 `DimensionlessTransformer.encode()`）**：
```
mean_v = (max_value + min_value) / 2.0
π = (raw_value - mean_v) / ((max_value - min_value) / 2.0)
```
**逆变换（decode，用于 restore）**：
```
raw_restored = π × ((max_value - min_value) / 2.0) + mean_v
```

**关键实现**：
1. `desensitization-pipeline.ts` 引入 `industrialLimitsRepository`
2. `computeBuckinghamPi(fieldCode, x)` 重构：
   - 先查 `industrialLimitsRepository.getLimit(fieldCode)`
   - 若无记录 → 回退为当前历史σ算法并打 `[WARN] buckingham_pi fallback to σ-mode for ${fieldCode}` 日志
   - 若有记录 → 使用规范公式，`scale = (max_value - min_value) / 2.0`，`mean = mean_v`
3. `restore()` 中 `BUCKINGHAM_PI` 分支同步更新逆变换：`raw_restored = pi × scale + mean`（参数存于 mapping.extra_params_json）
4. 存储到 `task_field_mappings.extra_params_json` 的格式统一为 `{"mean": <mean_v>, "scale": <half_range>, "source": "industrial_limits" | "sigma_fallback"}`

---

### DR-7：`decision_snapshots` 缺失字段补全

**优先级**：🟠 重要  
**规范来源**：深度执行版 §一.A.1 "决策链快照表" DDL  
**问题**：Phase 2 T5 建立的 `decision_snapshots` 表缺少规范书要求的 4 个关键字段，导致不可篡改证据链不完整，无法支持事后审计溯源。

**缺失字段（规范书原始 DDL）**：
```sql
raw_input_hash      VARCHAR(128) NOT NULL,  -- 原始输入的 SHA256（防篡改用）
physics_corrected_value REAL,              -- SLSQP 物理纠偏后的最终推荐值
triggered_rules     TEXT,                  -- JSON 数组：触发的强制红线规则列表
llm_explanation     TEXT                   -- LLM 生成的完整解释文本（脱敏后）
```

**关键实现**：
1. `database.ts` 迁移数组新增 4 条 `ALTER TABLE` 语句（SQLite 支持 `ALTER TABLE ... ADD COLUMN`，默认值需可选）
2. `audit-repository.ts` `createDecisionSnapshot()` 方法入参扩展，新增 `rawInputHash?`、`physicsCorrectedValue?`、`triggeredRules?`（JSON 序列化写入）、`llmExplanation?`
3. `external-model-call-service.ts` `callExternalModel()` 中：
   - 生成 `rawInputHash`：在构建 contextJson 之后，`crypto.createHash('sha256').update(contextJson).digest('hex')`
   - LLM 响应后，将 `triggeredRules`（来自 rule engine 结果）和 `llmExplanation`（LLM response 中的 analysis 字段）写入快照更新调用
   - 调用 `auditRepository.updateDecisionSnapshot(snapshotId, { rawInputHash, triggeredRules, llmExplanation })`（新增 update 方法）

---

### DR-8：贝叶斯 BBN 条件概率增量更新

**优先级**：🟠 重要  
**规范来源**：深度执行版 §四.2 "贝叶斯 BBN 条件概率增量更新伪代码"、架构书 §2.3.2 "贝叶斯 DAG 因果引擎"  
**问题**：已实现的 DAG 门控版（2026-05-28 追加功能）使用 PC 算法做批量因果发现，但规范书要求的核心价值是"每次专家驳回后增量更新 CPT（条件概率表）"，使因果图随专家操作自我进化，实现"越用越像老总工"的特征；这一在线学习机制尚未实现。

**`causal_edges` 表 DDL**（规范书 §2.3.2 引用）：
```sql
CREATE TABLE IF NOT EXISTS causal_edges (
    parent        VARCHAR(64) NOT NULL,    -- 父节点（如 '传感器漂移'、'泵体老化'）
    child         VARCHAR(64) NOT NULL,    -- 子节点（如 '温度异常'、'流量偏低'）
    p_value       REAL NOT NULL DEFAULT 0.5,   -- 条件概率权重 P(child|parent)
    sample_count  INTEGER NOT NULL DEFAULT 0,  -- 累积观测次数
    edge_type     TEXT DEFAULT 'inferred',     -- 'initial'（P&ID 导入）/ 'inferred'（PC 算法）
    updated_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (parent, child)
);
```

**关键实现**：
1. `database.ts` 迁移数组新增 `causal_edges` 建表语句
2. `ml/server.py` 新增 `BayesianBeliefUpdater` 类（严格按规范书伪代码实现）：
   ```python
   class BayesianBeliefUpdater:
       def __init__(self, db_path):
           import sqlite3
           self.db = sqlite3.connect(db_path, check_same_thread=False)
       
       def update_cpt(self, parent_node, child_node, expert_rejection_type):
           """Laplace 平滑增量更新"""
           row = self.db.execute(
               "SELECT p_value, sample_count FROM causal_edges WHERE parent=? AND child=?",
               (parent_node, child_node)
           ).fetchone()
           if row is None:
               current_p, count = 0.5, 0  # 先验：均匀分布
           else:
               current_p, count = row
           alpha = 1.0  # 拉普拉斯平滑系数
           new_count = count + 1
           new_p = (current_p * count + 1.0 + alpha) / (new_count + 2 * alpha)
           self.db.execute(
               "INSERT INTO causal_edges(parent, child, p_value, sample_count, updated_at) "
               "VALUES(?,?,?,?,CURRENT_TIMESTAMP) "
               "ON CONFLICT(parent,child) DO UPDATE SET p_value=excluded.p_value, "
               "sample_count=excluded.sample_count, updated_at=CURRENT_TIMESTAMP",
               (parent_node, child_node, round(new_p, 6), new_count)
           )
           self.db.commit()
   ```
3. `ml/server.py` 新增 `/update_bbn` HTTP 端点（POST）：接受 `{parent, child, rejection_type}` → 调用 `BayesianBeliefUpdater.update_cpt()` → 返回更新后的 `p_value` 和 `sample_count`
4. `src/services/ml-bridge-service.ts` 新增 `updateBbn(parent: string, child: string, rejectionType: string)` 方法
5. `src/main/index.ts` 新增 IPC `ml:updateBbn`；在 `recommendation:decide`（驳回路径）handler 中，根据 `rejection_tags_json` 的根节点标签构建 parent→child 映射并异步调用 `mlBridgeService.updateBbn()`
6. `src/main/preload.ts` 新增 `ml.updateBbn`

---

### DR-9：HTML5 `<template>` 原生组件工厂

**优先级**：🟡 一般  
**规范来源**：架构规范书 §3.4 "原生组件化工程实现（Native Template Factory）"（标注"禁止"使用 innerHTML）  
**问题**：现有大量页面模块使用 `innerHTML = \`...${variable}...\`` 拼接 DOM，在大数据量刷新时产生全量重绘，存在 XSS 注入风险（即使有 escapeHtml），且不符合规范书永久规定。

**规范书要求的模式**（§3.4，永久强制执行）：
```html
<!-- index.html 底部隐蔽声明区 -->
<template id="tpl-metric-row">
  <tr>
    <td class="metric-name" style="text-align:left;color:var(--color-text-regular);font-weight:500;"></td>
    <td class="metric-value industrial-value" style="color:var(--color-text-primary);"></td>
    <td class="metric-unit unit-col"></td>
  </tr>
</template>
```
```javascript
// 工厂函数（app.js 或公共模块）
function createMetricRow(name, value, unit) {
  const tpl = document.getElementById('tpl-metric-row');
  const clone = tpl.content.cloneNode(true);
  clone.querySelector('.metric-name').textContent = name;   // 安全，无 XSS
  clone.querySelector('.metric-value').textContent = value;
  clone.querySelector('.metric-unit').textContent = unit;
  return clone;
}
```

**关键实现**（渐进式，仅对新增组件强制执行，不回头改存量）：
1. `src/renderer/index.html` 底部（`</body>` 前）新增 `<template>` 声明区，至少包含：
   - `tpl-metric-row`（工艺参数表格行）
   - `tpl-rec-card`（推荐建议卡片外壳）
   - `tpl-audit-log-row`（审计日志行）
2. `src/renderer/app.js` 新增 `createFromTemplate(tplId, fillFn)` 全局工厂辅助函数
3. DR-8 的 BBN 结果展示、DR-2 的 industrial_limits 管理表格等**新增** UI 组件必须使用此模式
4. 存量页面（16 个已有页面）**不要求回头修改**（避免回归风险），但 CLAUDE.md 记录此规范为后续新增组件的永久约束

---

### DR-10：IPC 窗口 ID 来源校验

**优先级**：🟡 一般  
**规范来源**：深度执行版 §一.1.B "主进程安全网关拦截器"（`const windowId = event.sender.id`）  
**问题**：现有 IPC handler 均未验证 `event.sender.id`，任何能访问 ipcRenderer 的渲染进程（包括被 XSS 劫持的页面或第三方插件注入的内容）均可调用高危接口；规范书要求将 windowId 记录进审计日志并可选进行白名单校验。

**关键实现**：
1. `src/main/index.ts` 顶部附近，在 `app.whenReady()` 后记录主窗口 ID：
   ```typescript
   let mainWindowId: number | null = null;
   // 在 createWindow() 后: mainWindowId = mainWindow.webContents.id;
   ```
2. 对以下高危 handler 在参数校验开头添加发送者校验：
   - `model:callExternalModel`、`ml:trainFromArchived`、`desensitization:restore`、`cdp:export`、`backup:restore`
   ```typescript
   const senderId = event.sender.id;
   if (mainWindowId !== null && senderId !== mainWindowId) {
     auditRepository.writeAuditLog({ action_code: 'IPC_UNAUTHORIZED_SENDER', details: JSON.stringify({ senderId, mainWindowId }) });
     return ipcErr('IPC_UNAUTHORIZED_SENDER', '非法渲染进程来源，请求已拒绝');
   }
   ```
3. 所有审计日志写入时追加 `sender_id` 字段（现有 `audit_logs` 表的 `target_id` 字段可复用，或新增 `sender_id INTEGER` 列）

---

### Phase 4 依赖顺序

```
DR-2（industrial_limits 表）→ DR-6（Buckingham π 公式修正，依赖极值数据）
DR-2（industrial_limits 表）→ DR-1（desens_uuid_map，同批迁移，减少 migration 数量）
DR-3（字体落盘）→ DR-5（CSS 令牌修正，字体变量 --font-family-base/mono 生效前提）
DR-4（限流）→ DR-10（窗口校验，同一批安全层改造，可合并一个 Session 完成）
DR-8（BBN 在线更新）→ 需要 DAG 门控版（已完成 2026-05-28）中的 causal_edges 表基础
DR-9（template 工厂）→ DR-2/DR-8 的 UI 实现（新增组件必须使用模板工厂）
```

### Phase 4 推荐 Session 节奏

```
Session 16: DR-1（desens_uuid_map）+ DR-2（industrial_limits）— 数据库与 Repository 层
Session 17: DR-3（字体落盘 download-fonts.js + @font-face）+ DR-5（CSS 令牌修正）
Session 18: DR-6（Buckingham π 公式修正，依赖 DR-2）+ DR-7（decision_snapshots 补字段）
Session 19: DR-4（令牌桶限流）+ DR-10（窗口 ID 校验）
Session 20: DR-8（BBN 增量更新，Python + IPC + 驳回触发）
Session 21: DR-9（template 工厂，index.html + 新组件适配）
```

### Phase 4 验收标准

1. 同一设备位号（如 `R-102A`）在不同任务中的 FPE 密文相同（`desens_uuid_map` 跨任务命中）
2. `industrial_limits` 表可通过 UI 录入物理极值；Buckingham π 输出在 [-1, 1] 范围内（使用极值中点公式）
3. 断网工控机上字体正常渲染（数字 0 中间有斜线，1 有底托，等宽对齐无抖动）
4. 每分钟连续调用 `model:callExternalModel` 超过 30 次后，第 31 次返回 `IPC_RATE_LIMIT_EXCEEDED`
5. `styles.css` 中 `--color-bg-base` 值为 `#14171E`，`--color-status-safe` 值为 `#10B981`（规范书精确值）
6. `decision_snapshots` 表中每行包含 `raw_input_hash`（SHA256 格式）
7. 专家驳回某建议后，`causal_edges` 表中对应 parent→child 的 `p_value` 发生增大，`sample_count` 递增
8. 来自非主窗口的高危 IPC 调用被拒绝并记录 `IPC_UNAUTHORIZED_SENDER` 审计日志

### Phase 4 完成记录

> *(每个任务完成后在此追加记录，格式：`[日期] DR-# 任务名 — 改动摘要`)*

- [2026-05-28] **DR-1 `desens_uuid_map` 跨任务持久 FPE 映射表** — `database.ts` migrations 新增 `desens_uuid_map` 建表语句（uuid_anchor PK / raw_value / fpe_cipher / created_at）及 `idx_desens_map_raw` 索引；新建 `src/repositories/desens-uuid-map-repository.ts`（`DesensFpeMapRepository` 类，包含 `lookupByRaw` / `lookupByAnchor` / `upsertMapping` / `listAll` / `deleteByRaw` 5 个方法）；`desensitization-pipeline.ts` 顶部引入 `desensFpeMapRepository`；新增私有方法 `_getOrCreateFpePseudonym(fieldCode, origStr)`（先查全局 `desens_uuid_map`，命中则复用，未命中则计算后写入持久化）；processLayer2/3/4/5 四个 FPE 块从 `computeFpePseudonym` 改为 `_getOrCreateFpePseudonym`；`restore()` 中 `FPE_PSEUDONYM` 分支改为优先调用 `lookupByAnchor()` 从全局表还原，fallback 到 `task_field_mappings.original_value`；`src/repositories/index.ts` 新增 `desensFpeMapRepository` 导出

- [2026-05-28] **DR-3 本地离线抗疲劳字体包落盘** — 新建 `download-fonts.js`（项目根目录）：双镜像容灾下载脚本，严格按操作手册 §二，主通道 UNPKG / 备用通道 jsDelivr-Fastly，纯原生 Node.js `https` 模块，15s 超时 + HTTP 301/302 自动重定向，下载 4 个 Fontsource Latin 子集 woff2（Inter-Regular/SemiBold + JetBrainsMono-Regular/Bold，合计约 56KB）；`styles.css` 顶部替换 Variable 字体声明为 4 个独立权重 `@font-face` 块（严格按操作手册 §三 CSS 规约：weight=400/600/400/700，font-display: swap，url 路径 `./assets/fonts/`）；`body` 声明改用 `var(--font-family-base)` 并添加 `-webkit-font-smoothing: antialiased`
- [2026-05-28] **DR-5 CSS 永久设计令牌修正** — `styles.css` `:root` 块完整重写：新增 12 个永久规范书 §3.2 标准命名变量（`--color-bg-base: #14171E` / `--color-bg-surface: #1C1F2A` / `--color-bg-elevated: #252936` / `--color-border-subtle: rgba(255,255,255,0.04)` / `--color-border-base: rgba(255,255,255,0.08)` / `--color-text-primary: #DDE3EC` / `--color-text-regular: #94A1B5` / `--color-text-muted: #5C6A7F` / `--color-status-safe: #10B981` / `--color-status-warning: #EAB308` / `--color-status-critical: #F43F5E` / `--color-status-info: #3B82F6`），新增字体/尺度/空间/阴影令牌（--font-family-base/mono / --text-xs~xl / --space-xs~lg / --radius-md / --shadow-base）；向后兼容别名同步更新值（--bg-primary=#14171E / --success=#10B981 / --warning=#EAB308 / --danger=#F43F5E 等）；`.light-theme` 和 `.eye-care-theme` 各追加对应永久变量覆盖块；新增规范书 §3.3 工业 CSS 类：`.industrial-value`（等宽数字对齐）/ `.gw-table`（斑马纹+悬停十字追踪）/ `.gw-rec-card`（左 4px 指示条代替全色块）
- [2026-05-28] **DR-2 `industrial_limits` 绝对物理极值表** — `database.ts` migrations 新增 `industrial_limits` 建表语句（param_code PK / param_name / min_value / max_value / unit / updated_at）；新建 `src/repositories/industrial-limits-repository.ts`（`IndustrialLimitsRepository` 类，包含 `getLimit` / `listAllLimits` / `upsertLimit`（含 min<max 校验）/ `deleteLimit` / `batchUpsert` 5 个方法）；`src/repositories/index.ts` 新增 `industrialLimitsRepository` 导出；`src/main/index.ts` 引入 `industrialLimitsRepository`，新增 3 个 IPC handler：`industrialLimits:list`（全量列表）/ `industrialLimits:upsert`（带参数校验 + 审计日志）/ `industrialLimits:delete`（含审计日志）；`src/main/preload.ts` 新增 `industrialLimits` 命名空间（list/upsert/delete）；`src/renderer/pages/page-audit-center.js` Tab 栏新增"物理极值管理"Tab，内含表格（展示 param_code/name/min/max/mean_v/scale/unit）+ 新增/编辑表单（实时校验 min<max，含 disabled 控制）+ 删除确认；`_loadIndustrialLimitsTable()` / `openIndustrialLimitForm()` / `editIndustrialLimit()` / `validateIndustrialLimitForm()` / `submitIndustrialLimit()` / `deleteIndustrialLimit()` 共 6 个全局函数
- [2026-05-28] **DR-6 Buckingham π 公式修正** — `desensitization-pipeline.ts` `computeBuckinghamPi()` 完整重构：Step 1 优先查 `industrialLimitsRepository.getLimit(fieldCode)`，命中时按规范书公式 `mean_v=(max+min)/2`、`scale=(max-min)/2`、`π=(x-mean_v)/scale` 计算，输出严格 [-1,1]，source 标记为 `'industrial_limits'`；未命中时回退至历史 σ 算法（G5 原有实现），打 `[WARN]` 日志，source 标记为 `'sigma_fallback'`；`extra_params_json` 统一格式 `{"mean":…,"scale":…,"source":…}`；`restore()` 中 `BUCKINGHAM_PI` 逆变换分支同步更新（`x = mean + π × scale`，两条路径逆变换公式相同，source 字段仅用于审计追溯）；processLayer2/3/4/5 四处调用均传入统一的 `bpi.mean` / `bpi.scale` / `bpi.source` 到 `extra_params_json`
- [2026-05-28] **DR-7 `decision_snapshots` 缺失字段补全** — `database.ts` migrations 数组在 `idx_decision_snapshots_snapshot` 之后新增 4 条 `ALTER TABLE decision_snapshots ADD COLUMN` 语句（`raw_input_hash TEXT` / `physics_corrected_value REAL` / `triggered_rules TEXT` / `llm_explanation TEXT`）；`audit-repository.ts` `createDecisionSnapshot()` 入参扩展新增 4 个可选字段，INSERT 语句同步扩展（14 列）；新增 `updateDecisionSnapshot(snapshotId, updates)` 方法（动态生成 SET 子句，仅更新非 undefined 字段）；`external-model-call-service.ts` 在 `contextJson = JSON.stringify(...)` 之后立即计算 `rawInputHash = crypto.createHash('sha256').update(contextJson, 'utf8').digest('hex')`；snapshot 创建块重构：汇总 `firstRuleResult.violations` + `secondRuleResult.violations` 生成 `triggeredRulesJson`（JSON 数组，rule_code + violation_level），从 `responsePayload.explanations.model_reasoning_summary` 或 `result_summary` 提取 `llmExplanation`（截断 2000 字符防 BLOB 膨胀），一次性写入 `createDecisionSnapshot()` 含全部 DR-7 字段（`physics_corrected_value` 留 null 供 reverseInfer 独立回填）
- [2026-05-28] **DR-4 IPC 令牌桶限流** — 新建 `src/main/utils/rate-limiter.ts`（`RateLimiter` 类，`tokensPerInterval=30`，`intervalMs=60000`，`tryRemoveTokens(count=1)` 消耗令牌，`getRemainingTokens()` 查询，`_refill()` 私有整批重填，无外部依赖）；`index.ts` 顶部引入 `RateLimiter`，`let mainWindowId: number | null = null`，`const sensitiveIpcLimiter = new RateLimiter({ tokensPerInterval: 30 })`；8 个敏感 handler 在 Capability 验证通过后、业务逻辑前添加 `sensitiveIpcLimiter.tryRemoveTokens()` 检查：`model:callExternalModel`、`model:enqueue`、`backup:restore`、`desensitization:restore`、`ml:trainFromArchived`、`ml:reverseInfer`、`ml:dagAnalysis`、`cdp:export`；限流触发时写入 `IPC_RATE_LIMIT_HIT` 审计日志，返回 `IPC_RATE_LIMIT_EXCEEDED` 错误码
- [2026-05-28] **DR-10 IPC 窗口 ID 来源校验** — `index.ts` `app.whenReady()` 中 `createWindow()` 之后设置 `mainWindowId = mainWindow.webContents.id`；5 个高危 handler（`model:callExternalModel`、`backup:restore`、`desensitization:restore`、`ml:trainFromArchived`、`cdp:export`）在所有其他检查之前添加 `event.sender.id !== mainWindowId` 校验（`_event` 改为 `event`）；校验失败写入 `IPC_UNAUTHORIZED_SENDER` 审计日志，返回对应错误码；`mainWindowId` 为 null（窗口未创建）时跳过校验不阻断
- [2026-05-28] **DR-8 贝叶斯 BBN 条件概率增量更新** — `database.ts` migrations 新增 `causal_edges` 表（parent/child 联合主键 / p_value DEFAULT 0.5 / sample_count DEFAULT 0 / edge_type / updated_at）及两个索引；`ml/server.py` 新增 `BayesianBeliefUpdater` 类（静态方法 `compute_new_cpt(current_p, current_count, expert_rejection_type)`，Laplace 平滑公式：`new_count=count+1`、`new_p=(p*count+1+alpha)/(new_count+2*alpha)`，alpha=1.0，4位小数精度，返回 delta_p 用于监控，无 DB 依赖纯计算）；`do_POST` 新增 `/update_bbn` 端点（接收 `parent/child/rejection_type/current_p_value/current_sample_count`，返回 `new_p_value/new_sample_count/delta_p`）；`ml-bridge-service.ts` 新增 `updateBbn(parent, child, rejectionType, currentPValue=0.5, currentCount=0)` 方法（10s 超时）；`index.ts` 新增 `ml:updateBbn` IPC handler（读取主库 `causal_edges` 当前值 → 调用 Python 计算 → upsert 回主库）；`recommendation:decide` handler 改为 async，驳回路径异步解析 `rejection_tags_json`，对每个 `{category, label}` 标签构建 parent→child 边并异步触发 `mlBridgeService.updateBbn()`（失败静默 warn 不阻断主流程）；`preload.ts` 新增 `ml.updateBbn`
- [2026-05-28] **DR-9 HTML5 `<template>` 原生组件工厂** — `app.js` 在 `escapeHtml` 之后新增 `createFromTemplate(tplId, fillFn)` 全局工厂函数（克隆 template.content，通过 fillFn 回调填充 textContent，异常单独 catch 不阻断，返回 DocumentFragment）；`index.html` 在 `</body>` 前新增 4 个 `<template>` 声明：`tpl-metric-row`（工艺参数三列行）/ `tpl-audit-log-row`（审计日志五列行）/ `tpl-rec-card`（推荐卡片外壳含优先级徽章）/ `tpl-causal-edge-row`（BBN 因果边四列行，配合 DR-8 UI 展示）；规范：存量页面不强制回头修改，新增组件必须使用此模式

---

## 暂缓项

| 暂缓项 | 原因 | 前置条件 |
|--------|------|---------|
| 贝叶斯 DAG 因果引擎 | **已实现门控版（2026-05-28）**，等数据量到 200 条自动解锁 | — |
| Nuitka 编译 ML 服务 | 编译环境复杂，MSVC 依赖，调试困难 | Phase 1 T6 ML 本地鉴权已覆盖安全目标 |
| Node-API 原生许可证模块 | Rust/C++ 环境，electron-rebuild 兼容性风险 | Phase 3 T1 Node.js crypto 等效 |
| Windows 代码签名证书 | 商务采购，2-4 周申请 | 与完整性 hash manifest 捆绑为 Phase 4 |
| 完整同态加密 / 联邦学习 / 完整数字孪生 | 需多节点/GPU，与"不增加硬件"根本冲突 | **永久不做** |

---

---

## Phase 5：CogniGraph 工艺图谱与立体拓扑重构

**架构决议**：2026-05-28 正式批准《工智策·CogniGraph 架构重构决议与 Phase 5 演进令》  
**当前状态**：⬜ 待开始  
**核心动机**：现有"六层数据包"是平铺 JSON，无法描述设备间的物料流、能量流、反馈回路拓扑；CogniGraph 引入图数据库范式（节点 + 有向边），使 GraphRAG 成为可能——提取工况异常子图注入 LLM，替代现有静态 YAML 上下文拼接，实现更精准的工艺感知。  

**技术选型**：
- 图存储：SQLite + `cp_graph_nodes` / `cp_graph_edges` 两张表（零新硬件，纯离线）
- 子图遍历：SQLite `WITH RECURSIVE` CTE（BFS，无需 Neo4j 等图数据库）
- 图可视化：AntV X6（框架无关，纯 Canvas/SVG，无 React 依赖）已获批准引入
- 旧表策略：双轨并行运行（旧六层 JSON 表读写不变，图表渐进补全），5.5 条件触发退役

### 任务清单

| # | 状态 | 任务名称 | 改动文件 | 关键实现要点 |
|---|------|---------|---------|------------|
| 5.1 | ✅ | **双轨 DB 迁移 + GraphRepository** | `src/main/database.ts`，新建 `src/repositories/graph-repository.ts`，`src/main/index.ts`，`src/main/preload.ts` | 新建 `cp_graph_nodes`（`node_id` UUID PK / `node_type` 枚举 reactor/tank/heat-exchanger/pump/valve/sensor / `display_name` / `x REAL` / `y REAL` / `z REAL` / `physical_constraints_json TEXT` / `unit VARCHAR(16)` / `is_active INTEGER DEFAULT 1` / `created_at`）+ `cp_graph_edges`（`edge_id` UUID PK / `from_node` FK / `to_node` FK / `edge_type` 枚举 material/energy/signal / `flow_quantity REAL` / `flow_unit VARCHAR(16)` / `design_params_json TEXT` / `is_feedback_loop INTEGER DEFAULT 0` / `is_active INTEGER DEFAULT 1`）+ 双索引；`GraphRepository` 含 `addNode/updateNode/softDeleteNode/addEdge/updateEdge/softDeleteEdge/getSubgraph(nodeId, upDepth=2, downDepth=1)/listAllNodes/listAllEdges`；`getSubgraph` 用 `WITH RECURSIVE` CTE 双向 BFS；新增 IPC `graph:addNode/updateNode/deleteNode/addEdge/updateEdge/deleteEdge/getSubgraph/listAll`；旧六层数据表**不删除** |
| 5.2 | ✅ | **AntV X6 只读画布（P&ID 可视化）** | `src/renderer/index.html`，新建 `src/renderer/pages/page-process-graph.js`，`src/renderer/styles.css`，`package.json` | `npm install @antv/x6`；新页面 `page-process-graph`（侧边栏新增"工艺图谱"导航项）；`new Graph({ container, autoResize: true })` 加载节点/边数据；节点样式：圆形 = 操作单元（反应器/泵），矩形 = 储罐/换热器，fill=`var(--color-bg-surface)`，stroke=`var(--color-border-base)`；边样式：实线箭头 = 物料流，虚线 = 能量流，`var(--color-status-critical)` = 反馈回路；**只读模式**（`interacting: false`），点击节点右侧面板展示节点详情（physical_constraints_json 格式化展示）；工具栏：放大/缩小/居中/全屏 |
| 5.3 | ✅ | **可编辑画布（P&ID 拖拽创作）** | `src/renderer/pages/page-process-graph.js`，`src/main/index.ts` | 编辑模式按钮（Capability Token 二次确认，`graph.edit` feature）切换画布为 `interacting: true`；拖拽节点后 `node:moved` 事件触发 `graph:updateNode` IPC 更新 x/y；双击节点/边 → 内联属性面板编辑 `display_name` / `flow_quantity` / `is_feedback_loop`；右键菜单（原生 DOM 实现）：新增节点 / 连边 / 软删除；"保存"按钮批量写入待提交变更；Ctrl+Z 本地撤销（维护 undoStack 数组，最多 20 步）；写操作消费 Capability Token |
| 5.4 | ✅ | **GraphRAG 子图提取 + 物理验证器** | 新建 `src/services/graph-rag-service.ts`，`src/services/prompt-rendering-service.ts`，`src/services/external-model-call-service.ts` | `GraphRagService` 类：`extractSubgraph(anomalyNodeId, upDepth=2, downDepth=1)` — 调用 `graphRepository.getSubgraph()` BFS 抽取子图，序列化为 YAML（含节点类型/物理约束/流量设计值），注入 `{{process_graph}}` 占位符；**质量守恒验证器**：对每个非端点节点检验 `|ΣF_in − ΣF_out| / ΣF_in ≤ 0.05`，违规写 `MASS_BALANCE_VIOLATION` 审计日志（severity=WARNING）；**液压头验证器**：检查 z 坐标从高到低的非反馈边（`is_feedback_loop=0`），若逆向流动写 `HYDRAULIC_HEAD_WARNING` 审计日志；验证失败不阻断主流程，写入审计后继续；`buildRenderContext()` 中调用 `GraphRagService`，存在异常节点时自动提取子图 |
| 5.5 | ✅ | **旧表退役（条件触发）** | `src/main/database.ts`，`src/renderer/pages/page-process-graph.js`，`src/main/index.ts` | **触发前提**（同时满足）：① `cp_graph_nodes` 节点数 ≥ 10；② GraphRAG 已在 ≥ 5 次分析任务中被调用；③ 管理员手动点击"图谱完整性确认"按钮（需 Flagship license）；执行动作：将六层 JSON 快照归档到 `archive.db` `archived_context_snapshots` 表，主库六层表停止写入（`is_graph_mode=1` 设置项），不物理删除旧表结构（保留兼容读取） |

### Phase 5 依赖顺序
```
5.1（DB + Repository）→ 5.2（只读画布，依赖数据层）
5.2（只读画布）→ 5.3（可编辑，在只读基础上增加交互层）
5.1（getSubgraph API）→ 5.4（GraphRAG 依赖子图查询）
5.4（GraphRAG 稳定运行）→ 5.5（旧表退役，条件触发）
```

### Phase 5 推荐 Session 节奏
```
Session 22: 5.1（DB 迁移 + GraphRepository + 全部 IPC，不含 UI）
Session 23: 5.2（npm install @antv/x6，page-process-graph 只读画布页）
Session 24: 5.3（编辑模式 + Capability 守卫 + 撤销栈）
Session 25: 5.4（GraphRagService + 物理验证器 + prompt 注入）
Session 26: 5.5（退役机制 + 条件检查 UI）
```

### Phase 5 验收标准
1. `cp_graph_nodes` + `cp_graph_edges` 表建立，可通过 `graph:addNode` / `graph:addEdge` IPC 写入并查询
2. AntV X6 画布在 `page-process-graph` 本地正常渲染节点和边（断网可用）
3. 拖拽节点后坐标持久化到 SQLite，重新打开页面位置保持一致
4. `GraphRagService.extractSubgraph()` 返回含正确上/下游节点的 YAML 片段（`{{process_graph}}` 占位符在 Prompt 预览中可见）
5. 质量守恒违规时 `audit_logs` 产生 `MASS_BALANCE_VIOLATION` 记录
6. 旧六层数据包流程在 Phase 5.1-5.4 全程正常运行（双轨并行，无回归）

### Phase 5 完成记录

> *(每个任务完成后在此追加记录，格式：`[日期] 5.# 任务名 — 改动摘要`)*

- [2026-05-28] **5.5 旧表退役（条件触发）** — `src/main/database.ts` `getArchiveDatabase()` 扩展：新增 `archived_context_snapshots` 表（`task_id / task_code / task_name / snapshot_json TEXT / archived_at`，两个索引）；`src/services/graph-rag-service.ts` 在 `buildProcessGraphContext()` 图谱非空时递增 `app_settings.graph_rag_call_count`（`settingsRepository.set` UPSERT），供退役条件②检查；`src/services/archive-maintenance-service.ts` 新增 `archiveContextSnapshots()` 方法：遍历 `analysis_tasks` 全表，对每条任务调用 `processRepository.getTaskDetail()` 序列化为 JSON，在 archive.db 事务中批量写入 `archived_context_snapshots`（`INSERT OR IGNORE` 防重复），返回 `{archived, total}`；`src/main/index.ts` 新增 2 个 IPC handler：① `graph:getRetirementStatus` — 纯只读查询，返回 `{node_count, edge_count, graph_rag_call_count, is_retired, conditions:{nodes_ok, calls_ok}}`；② `graph:retireOldTables` — 先检查 `flagship` license feature `graph.retire`（无则拒绝），再校验节点数 ≥ 10 + 调用次数 ≥ 5，通过后调用 `ams.archiveContextSnapshots()`，置 `is_graph_mode=1`，写 `GRAPH_MODE_ACTIVATED` 审计日志；`src/main/preload.ts` `graph` 命名空间补充 `getRetirementStatus() / retireOldTables()` 两个方法；`src/renderer/pages/page-process-graph.js` 只读工具栏新增"📦 退役管理"按钮；`pgCheckRetirement()` 异步查询状态并用 `showModal` 展示三项条件的满足情况（✅/❌ 条件行 + 操作说明），条件全满足时显示"⚠ 执行图谱退役"按钮；`pgRetireOldTables()` 调用 `confirm()` 二次确认后发起 IPC，成功显示归档数量 toast

- [2026-05-28] **5.4 GraphRAG 子图提取 + 物理验证器** — 新建 `src/services/graph-rag-service.ts`（`GraphRagService` 类）：① `serializeToYaml(nodes, edges, anchorNodeId?)` — 将节点/边列表序列化为 YAML 格式（含节点类型/z 坐标/物理约束/关联字段码，边含流量/反馈标志，锚节点标注 `anchor_node:`）；② `validateMassBalance(nodes, edges)` — 对图中每个"中间节点"（同时有入边 + 出边且 flow_quantity 已填）检验 `|ΣF_in − ΣF_out| / ΣF_in ≤ 0.05`（5% 容差），端点节点跳过，返回 `MassBalanceViolation[]`；③ `validateHydraulicHead(nodes, edges)` — 对所有非反馈边检验 `from_node.z ≥ to_node.z`（非泵节点驱动的逆重力流动为警告），返回 `HydraulicHeadWarning[]`；④ `buildProcessGraphContext(taskId)` — 主入口：加载全图 → 运行质量守恒验证（违规写 `MASS_BALANCE_VIOLATION` 审计日志含 node_id/f_in/f_out/imbalance_ratio）→ 运行液压头验证（警告写 `HYDRAULIC_HEAD_WARNING` 审计日志含 from/to 节点名称和 z 坐标）→ 若有质量违规则以第一个违规节点为锚点 BFS 提取子图（回退到全图）→ 序列化 YAML + 追加物理验证摘要注释；⑤ `runValidationPreview()` — 纯计算版（不写审计日志），供 UI 展示；⑥ `extractSubgraph(anchorNodeId, upDepth, downDepth)` — 子图提取工具函数（供未来精确 GraphRAG 使用）；`src/services/index.ts` 导出 `graphRagService` + 三个类型；`src/services/prompt-rendering-service.ts` `buildRenderContext()` 末尾调用 `graphRagService.buildProcessGraphContext(task.id)`，绑定 `process_graph` 占位符（异常不阻断主流程），同时在 `buildPreviewContext()` 加入示例 YAML 预览值；`src/main/index.ts` 新增 2 个 IPC handler：`graph:validatePhysics`（纯预览验证，返回 `{mass_violations, head_warnings}`）、`graph:extractSubgraph(anchorNodeId, upDepth, downDepth)`（返回 YAML 字符串）；`src/main/preload.ts` `graph` 命名空间补充 `validatePhysics()` + `extractSubgraph()` 两个方法；`src/renderer/pages/page-process-graph.js` 只读工具栏新增"🔬 物理验证"按钮，`pgRunPhysicsValidation()` 调用 `validatePhysics` IPC 并用 `showModal` 以表格形式展示质量守恒+液压头验证结果（合格绿色 ✅/违规红黄色，附"正式分析时自动写入审计"提示）

- [2026-05-28] **5.3 可编辑画布（P&ID 拖拽创作）** — `page-process-graph.js` 在只读画布基础上新增完整编辑层：模块级状态变量 `_pgEditMode / _pgUndoStack（最大 20 步）/ _pgPendingChanges`；`pgEnterEditMode()` 调用 `requestCapabilityToken('graph.edit', ...)` 二次确认后切换 X6 到 `interacting.nodeMovable=true`，注册 `node:moved` 事件（push undo 记录 + 记入 pendingChanges）、右键 contextmenu 事件（区分节点/空白区域）、Ctrl+Z 键盘钩子；`pgExitEditMode()` / `_pgLeaveEditMode()` 恢复只读模式并移除事件监听；`pgSaveChanges()` 遍历 `_pgPendingChanges` 逐个调用 `window.api.graph.updateNode()`；`pgUndo()` 弹出 undoStack 栈顶并按 op 类型（move/addNode/deleteNode/deleteEdge）还原 X6 视图；`pgAddNodeDialog(canvasX, canvasY)` 弹出 showModal 表单（节点名称/类型/坐标/关联字段码）后调用 `window.api.graph.addNode()`；`_pgShowCtxMenu(clientX, clientY, nodeId)` 节点右键菜单（重命名/连边/删除）；`_pgShowCtxMenuBlank(...)` 画布空白右键菜单（在鼠标位置添加节点）；`pgCtxRename()` prompt 重命名 + pendingChanges；`pgCtxDeleteNode()` confirm 软删除 + X6 移除节点；`pgCtxConnectMode()` 弹出选择目标节点 + 边类型 + 流量 + 反馈回路的表单后调用 `window.api.graph.addEdge()`；`leave_page-process-graph` 生命周期钩子清理 ctx menu、dispose X6 实例、重置所有状态变量

- [2026-05-28] **5.2 AntV X6 只读画布** — `package.json` 新增 `@antv/x6: ^2.18.1` 依赖；`index.html` 侧边栏"业务分析"分区新增"工艺图谱"导航项（`page-process-graph`），页面 div 和 script 引用，加载 `../../node_modules/@antv/x6/dist/x6.js` UMD bundle（离线可用，无 CDN 依赖）；`app.js` 新增 `pageTitles['page-process-graph']` + `renderCurrentPage()` 路由分支；新建 `src/renderer/pages/page-process-graph.js`：模块状态变量（`_pgGraph` X6 实例 + `_pgSelectedNodeId` + `leave_` 钩子）；`renderProcessGraph()` 渲染工具栏（适应窗口/缩放/刷新）+ 图例说明栏（物料/能量/信号三色线型）+ 画布区 + 可收缩右侧详情面板；`_pgInitGraph()` 创建 X6.Graph（只读模式：`interacting.nodeMovable=false` + panning + mousewheel；X6 未加载时渲染安装提示）；`_pgLoadAndRender()` 调用 `window.api.graph.listAll()`，空图谱展示 Phase 5.3 引导提示；`_pgBuildNodeConfig()` 按 node_type 映射七种形状（reactor=圆角矩形/tank=椭圆/pump-valve=小椭圆/sensor=小矩形）+ 工业配色；`_pgBuildEdgeConfig()` 物料绿/能量黄/信号蓝，反馈回路红色加粗，flow_quantity 显示为边标签；节点点击事件 → 高亮描边 + 展开右侧详情面板（节点基本信息 + 物理约束 JSON 展开 + 关联边列表）；ResizeObserver 自动调整画布尺寸；全局工具函数 `pgFitView/pgZoomIn/pgZoomOut/pgReload/pgCloseDetail`

- [2026-05-28] **5.1 双轨 DB 迁移 + GraphRepository** — `database.ts` migrations 数组追加 `cp_graph_nodes`（node_id UUID PK / node_type / display_name / x/y/z 坐标 / physical_constraints_json / unit / linked_field_code / is_active 软删除 / 时间戳，3 个索引）+ `cp_graph_edges`（edge_id UUID PK / from_node→to_node FK / edge_type / flow_quantity / flow_unit / design_params_json / is_feedback_loop / is_active，3 个索引）；新建 `src/repositories/graph-repository.ts`（`GraphRepository` 类：`addNode/getNode/updateNode/softDeleteNode/listAllNodes` + `addEdge/getEdge/updateEdge/softDeleteEdge/listAllEdges` + `getSubgraph(anchorId, upDepth=2, downDepth=1)` — 使用 WITH RECURSIVE 双向 BFS CTE（upstream + downstream + all_node_ids 三个 CTE），单次 SQL 查询返回节点集合及其内部边 + `getStats()` 统计活跃节点数/边数供 Phase 5.5 退役条件检查）；`src/repositories/index.ts` 新增 `graphRepository` 导出及全部类型 re-export；`src/main/index.ts` 新增 `graphRepository` + 类型导入，`registerIpcHandlers()` 末尾新增 12 个 IPC handler：`graph:addNode`（含节点类型校验 + 审计日志）/ `graph:getNode` / `graph:updateNode`（动态 SET）/ `graph:deleteNode`（软删除 + 审计）/ `graph:listNodes` / `graph:addEdge`（含边类型校验 + 节点存在性校验 + 审计）/ `graph:getEdge` / `graph:updateEdge` / `graph:deleteEdge`（软删除 + 审计）/ `graph:listEdges` / `graph:getSubgraph`（upDepth/downDepth 参数范围 clamp 到 [0,5]）/ `graph:listAll`（返回 {nodes, edges}）/ `graph:getStats`；`src/main/preload.ts` 新增 `graph` 命名空间（12 个方法全量暴露）；旧六层 JSON 数据表全程不动，双轨并行

---

## Phase 6：UI 差距补齐 + 高级功能排期

**背景**：2026-05-28 对 `new/` 目录 V3.0 终极完整版、V2.0 全文档汇总报告、永久规范书进行全量比对，发现以下未覆盖项，按实现成本分三级处理。  
**当前状态**：⬜ 待开始

### 低成本即做项（UI-1 ~ UI-3，建议合并 Session 27）

| # | 状态 | 任务名称 | 改动文件 | 关键实现要点 |
|---|------|---------|---------|------------|
| UI-1 | ✅ | **V3.0 色值基准最终校准** | `src/renderer/styles.css` | DR-5 使用永久规范书色值，V3.0 终极版为最终权威：修正 3 个令牌差异：`--color-bg-base: #12151C`（DR-5 为 #14171E）、`--color-status-warning: #F59E0B`（DR-5 为 #EAB308 黄-500，V3.0 为 Amber-400）、`--color-status-critical: #E11D48`（DR-5 为 #F43F5E，V3.0 为 Rose-600）；`--color-status-safe: #10B981` 已一致，无需改；同步更新 `.light-theme` / `.eye-care-theme` 覆盖块及向后兼容别名（`--success` / `--warning` / `--danger`）|
| UI-2 | ✅ | **登录页程序化 CAD 网格背景** | `src/renderer/styles.css`，`src/renderer/app.js`，`src/renderer/index.html` | 将登录/锁屏页 `.auth-overlay` 背景从 `img/登录页背景.png`（外部图片，有白屏风险）改为纯 CSS 程序化实现：`repeating-linear-gradient` 生成 28px CAD 正交网格（1px 线宽，`rgba(16,185,129,0.06)` 正常绿描线，底色 `var(--color-bg-base)`）；叠加内联 SVG 六边形水印（V3.0 §5：居中展示，3×3 排列，每格 80px，fill `rgba(16,185,129,0.04)`）；彻底消除图片加载白屏、断网图片缺失问题 |
| UI-3 | ✅ | **侧边栏 Logo 内联 SVG 化** | `src/renderer/index.html`，`src/renderer/styles.css` | 将侧边栏 `<img src="../../img/1.png">` 替换为内联 `<svg>` 标签（几何图标风格：左侧竖线 + 六边形蜂巢 + "工智策" 文字，尺寸 `32×32`，fill=`var(--color-status-safe)` 主题自适应）；`img/1.png` 保留仅供 `BrowserWindow.setIcon()` 使用；消除图片资源加载依赖 |

### 中等成本项（UI-4 ~ UI-5，建议合并 Session 28）

| # | 状态 | 任务名称 | 改动文件 | 关键实现要点 |
|---|------|---------|---------|------------|
| UI-4 | ✅ | **无边框窗口 + 自定义拖拽标题栏** | `src/main/index.ts`，`src/renderer/index.html`，`src/renderer/styles.css`，`src/main/preload.ts` | `BrowserWindow` 配置 `frame: false`；侧边栏顶部 Logo + 标题区（36px 高）新增 `style="-webkit-app-region: drag"`；正文区显式 `-webkit-app-region: no-drag`（防止输入框/按钮区域误触）；侧边栏顶部右侧新增三个自定义窗口控制按钮（最小化 `⊟` / 最大化 `⊡` / 关闭 `✕`，纯 CSS + hover 高亮）；新增 IPC `window:minimize` / `window:maximize` / `window:close`（三行实现 mainWindow.minimize 等），`preload.ts` 暴露 `window.api.window.*`；不影响现有内容区域布局 |
| UI-5 | ✅ | **switchPage 统一 leave() 生命周期** | `src/renderer/app.js`，需要改动的页面模块 | `switchPage(toPage)` 开头新增调用：`if (currentPage) { const leaveFn = window['leave_' + currentPage]; if (typeof leaveFn === 'function') { try { leaveFn(); } catch(e) { console.warn(...); } } }`；以下页面各自导出可选 `leave_` 函数：① `page-ml-monitor`：clearInterval 训练状态轮询定时器；② `page-task-center`：clearTimeout 搜索防抖定时器；③ `page-decision-center`：若 Drawer 已打开则关闭并清理 DOM；④ `page-task-data-editor`：blur 当前焦点输入（A1 迁移）；`page-process-graph` 已有 leave_ 钩子；规则：`leave_` 函数必须是幂等的（多次调用安全） |

### 高级功能（ADV-1 ~ ADV-5，范围确认后排入 Phase 7）

> **说明**：以下各项工作量较大，部分与"不增加硬件/单机部署"约束需再权衡，或与已有功能有较强耦合，建议逐项单独确认范围后再排期实施。

| # | 状态 | 任务名称 | 成本 | 来源文档 | 主要说明 |
|---|------|---------|------|---------|---------|
| ADV-1 | ✅ | **5 维 TrustScore 几何平均** | 🔴 大 | V3.0 §3.2、汇总报告 §5.2 | 在现有 3 维 confidence_score（OOD + 区间宽度 + SHAP 集中度）基础上新增 2 维：`Physics Align Score`（SLSQP 收敛情况 + 物理约束符合度）+ `Feedback Accumulation Score`（该工况附近已积累的反馈样本密度），5 维加权几何平均输出最终 TrustScore；UI 蜘蛛图（SVG 内联 5 轴）展示各维度分解；需改 `ml/server.py` + `recommendations` 表 |
| ADV-2 | ✅ | **多模型仲裁器（5 分制评分）** | 🔴 大 | V3.0 §4.1、汇总报告 §5.4 | 多模型并发结果存在时，新增仲裁评分层：`向量相似度`（各模型推荐值欧氏距离）+ `安全约束符合度`（与工业极值表比对）+ `可信度加权`（各模型 confidence_score）；拒绝评分最低的方案；仅 `multi.model.dispatch` license feature 激活时生效；需改 `recommendation-repository.ts` 及 `page-model-results.js` |
| ADV-3 | ✅ | **候选值约束空间 LLM 注入** | 🟠 中大 | V3.0 §3.3、汇总报告 §4.3 | `callExternalModel()` System Prompt 中注入"候选值安全槽位"：每个可调参数的最终候选集 = Pareto 反推方案集 ∩ `industrial_limits` 表安全范围；LLM 被要求仅在候选集内输出调整值，减少推荐值超出物理安全区间的幻觉；已有 G3（物理约束注入）+ G2（物理边界 clamp）为此功能打基础 |
| ADV-4 | ✅ | **工况分群建模（K-Means 自适应）** | 🔴 大 | V3.0 §2.1、汇总报告 §3.2 | 训练前对历史工况用 K-Means（K=3-8，肘部法则自动选 K）聚类，每个工况簇独立训练 XGBoost 子模型；预测时按工况特征归入最近分簇，调用对应子模型预测（CBR 相似案例检索同簇优先）；需新增 `cp_cluster_labels` 表存储样本-簇映射；依赖充足的训练样本（建议 ≥ 300 条） |
| ADV-5 | ✅ | **特征谱系表（版本溯源）** | 🟡 中 | V3.0 §5.2、汇总报告 §6.3 | 新表 `feature_lineage`（`feature_code` / `source_table` / `transformation` 描述 / `added_at` / `deprecated_at` / `model_version_range` TEXT）；每次 `/set_schema` 或 ML 训练版本更新时自动写入谱系记录；`page-ml-monitor.js` 新增"特征谱系" Tab 展示版本演进时间线（按 added_at 升序的竖向时间线 SVG） |

### Phase 6 依赖顺序
```
UI-1（色值校准）→ UI-2/UI-3（新 UI 组件使用最终色值）
UI-2/UI-3（独立，无依赖）
UI-4（无边框窗口）→ 确认视觉效果无回归后再做 UI-5
ADV-1（TrustScore）→ 依赖 Phase 5.4（物理验证器 Physics Align Score 分量）
ADV-3（候选空间注入）→ 依赖 Phase 2 T6（Pareto 已完成）+ DR-2（industrial_limits 已完成）
ADV-4（工况分群）→ 样本量门控（≥300 条），独立可做
```

### Phase 6 推荐 Session 节奏
```
Session 27: UI-1（色值校准）+ UI-2（CAD 网格登录页）+ UI-3（SVG Logo）
Session 28: UI-4（无边框窗口）+ UI-5（leave 生命周期）
Phase 7 排期: ADV-1~5（逐项确认范围后单独安排 Session）
```

### Phase 6 验收标准
1. `--color-bg-base` 值为 `#12151C`，`--color-status-warning` 为 `#F59E0B`，`--color-status-critical` 为 `#E11D48`
2. 登录/锁屏页背景为 CSS CAD 网格（无图片加载，断网正常显示），无白屏
3. 侧边栏 Logo 为内联 SVG，主题切换时颜色随 CSS 变量同步变化
4. 无边框窗口拖拽标题栏可正常拖动窗口；三个自定义控制按钮功能正常
5. 切换出 page-ml-monitor 后，训练状态轮询定时器已清理（无 console 错误）
6. ADV 系列：待用户逐项确认后补充验收标准

### Phase 6 完成记录

> *(每个任务完成后在此追加记录，格式：`[日期] UI-# 任务名 — 改动摘要`)*

- [2026-05-28] **UI-1 V3.0 色值基准最终校准** — `styles.css` `:root` 修正 3 个令牌：① `--color-bg-base: #12151C`（原 #14171E）；② `--color-status-warning: #F59E0B`（原 #EAB308，Amber-400 更亮可辨）；③ `--color-status-critical: #E11D48`（原 #F43F5E，Rose-600 冷调深红）；同步更新向后兼容别名 `--bg-primary: #12151C / --warning: #F59E0B / --danger: #E11D48`；`.light-theme` / `.eye-care-theme` 的状态色保留其主题特定值（如 #d97706 / #dc2626），不受影响

- [2026-05-28] **UI-2 登录页程序化 CAD 网格背景** — `styles.css` 将 `.auth-overlay` 的 `background-image: url('../../img/登录页背景.png')` 替换为纯 CSS 程序化实现：① `background-color: var(--color-bg-base, #12151C)` 底色；② 两个叠加的 `repeating-linear-gradient`（0° + 90°）生成 28px 正交网格（1px 线宽，`rgba(16,185,129,0.06)` 正常绿描线）；③ 新增 `.auth-overlay::before` 伪元素（`position: absolute; inset: 0; z-index: 0`）通过 data URL 嵌入 SVG 六边形水印（240×240px，3×3 排列，9 个 flat-top 六边形，fill `rgba(16,185,129,0.04)`，`background-repeat: no-repeat; background-position: center`）；`.auth-bg-overlay` 升 `z-index: 1`（高于 `::before`）；`.auth-box` 升 `z-index: 2`（高于毛玻璃层）；彻底消除外部图片加载白屏和断网缺失问题

- [2026-05-28] **UI-3 侧边栏 Logo 内联 SVG 化** — `index.html` 将侧边栏 `<img class="brand-logo" src="../../img/1.png">` 替换为内联 SVG（32×32 viewBox）：左侧竖线（`rect x=2 y=4 width=3 height=24`）+ 中央六边形（points=16,5 23,9 23,17 16,21 9,17 9,9，`opacity=0.85`）+ 内层镂空小六边形（`fill=var(--color-bg-base)`）+ 右下连接线 + 末端圆点，所有颜色使用 `var(--color-status-safe, #10B981)` 主题自适应；`img/1.png` 保留仅供 `BrowserWindow.setIcon()` 使用；`styles.css` `.brand-logo-box` 从白底（`rgba(255,255,255,0.96)`）改为深色背景（`var(--color-bg-elevated)`），`.brand-logo` 改为固定尺寸（48×48px，移除 `object-fit: contain`）；`.light-theme .brand-logo-box` 同步改为 `var(--color-bg-elevated, #EDF1F7)`

- [2026-05-28] **UI-4 无边框窗口 + 自定义拖拽标题栏** — `index.ts` BrowserWindow 新增 `frame: false`；新增 IPC `window:minimize / window:maximize / window:close`（mainWindow.minimize/isMaximized+restore+maximize/close）；`preload.ts` 暴露 `window.api.window.*` 三方法；`index.html` 侧边栏顶部增加 `-webkit-app-region: drag`，logo-box 和 win-controls 均加 `-webkit-app-region: no-drag`，新增三个 macOS 风格圆形控制按钮（最小化⊟ 黄色 / 最大化⊡ 绿色 / 关闭✕ 红色）；`styles.css` 新增 `.win-controls` / `.win-ctrl-btn` / `.win-ctrl-min/max/close` 样式（14px 圆形按钮，hover 放大 1.15x）

- [2026-05-28] **UI-5 switchPage 统一 leave() 生命周期** — `app.js` `switchPage()` 开头替换为统一 leave_ 钩子调用（`window['leave_' + currentPage]` try-catch 执行），移除旧版 ML 监控和 task-data-editor 特殊判断；各页面新增 leave_ 函数：① `page-ml-monitor.js` 末尾新增 `window['leave_page-ml-monitor']`（clearInterval mlTrainStatusTimer）；② `page-task-center.js` 末尾新增 `window['leave_page-task-center']`（clearTimeout _taskFilterTimer 防抖清理）；③ `page-decision-center.js` 末尾新增 `window['leave_page-decision-center']`（直接移除 rejection-drawer-overlay DOM，无动画跨页面残留）；④ `page-task-data-editor.js` 末尾新增 `window['leave_page-task-data-editor']`（blur activeElement，迁移 A1 修复）；`page-process-graph.js` 已有 leave_ 钩子，自动接入

---

## 全局任务总览（Phase 5 + Phase 6）

### 即将执行的计划表（供用户审批）

| 阶段 | 编号 | 任务名称 | 成本估计 | 优先级 | Session | 前置依赖 |
|------|------|---------|---------|--------|---------|---------|
| Phase 5 | 5.1 | 双轨 DB 迁移 + GraphRepository | 中（纯后端） | 🔴 高 | 22 | — |
| Phase 5 | 5.2 | AntV X6 只读画布 | 中（新依赖 + UI） | 🔴 高 | 23 | 5.1 |
| Phase 5 | 5.3 ✅ | 可编辑画布 + P&ID 拖拽 | 中（交互层） | 🟠 中 | 24 | 5.2 |
| Phase 5 | 5.4 ✅ | GraphRAG + 物理验证器 | 中大（新服务层） | 🟠 中 | 25 | 5.1 |
| Phase 5 | 5.5 ✅ | 旧表退役（条件触发） | 小（管理员功能） | 🟡 低 | 26 | 5.4 稳定 |
| Phase 6 | UI-1 | V3.0 色值最终校准 | 小（纯 CSS） | 🔴 高 | 27 | — |
| Phase 6 | UI-2 | 登录页 CAD 网格背景 | 小（CSS + SVG） | 🟠 中 | 27 | UI-1 |
| Phase 6 | UI-3 | 侧边栏 Logo SVG 内联 | 小（HTML 改动） | 🟠 中 | 27 | UI-1 |
| Phase 6 | UI-4 | 无边框窗口 + 标题栏 | 中（涉及 frame 变更） | ✅ 完成 | 28 | — |
| Phase 6 | UI-5 | switchPage leave() 生命周期 | 中（多页面改动） | ✅ 完成 | 28 | — |
| Phase 7 | ADV-1 | 5 维 TrustScore | 大 | ✅ 完成 | 29 | Phase 5.4 |
| Phase 7 | ADV-2 | 多模型仲裁器 | 大 | ✅ 完成 | 29 | — |
| Phase 7 | ADV-3 | 候选空间约束 LLM | 中大 | ✅ 完成 | 29 | DR-2 已完成 |
| Phase 7 | ADV-4 | 工况分群 K-Means | 大 | ✅ 完成 | Session 32 | 样本量达标后 |
| Phase 7 | ADV-5 | 特征谱系表 | 中 | ✅ 完成 | Session 33 | — |

### Phase 7 完成记录

> *(每个任务完成后在此追加记录，格式：`[日期] ADV-# 任务名 — 改动摘要`)*

- [2026-05-28] **ADV-1 5 维 TrustScore 几何平均** — `ml/server.py` `PredictionEngine` 新增 `_compute_physics_align_score()`（预测值 vs 训练目标 ±σ 校验，返回 0.1/0.4/0.7/1.0）+ `_compute_feedback_accumulation_score()`（OOD score + 样本量代理密度，返回 0.3/0.6/0.9）+ `_compute_trust_score_5d()`（5维加权几何平均，权重 0.25/0.25/0.20/0.15/0.15，返回 `{trust_score, breakdown{d1_ood,d2_interval,d3_shap,d4_physics,d5_feedback}}`）；`_format_ml_prediction()` 调用新方法并将 `trust_score` + `trust_score_breakdown` 写入 `prediction_json` 和顶层响应；公式回退路径新增中立值占位（trust_score=0.48）；`database.ts` ALTER TABLE recommendations 新增 `trust_score REAL` + `trust_score_breakdown_json TEXT` 两列；`recommendation-repository.ts` 新增 `bulkUpdateTrustScore()`；`external-model-call-service.ts` 在 confidence_score 回写后新增 trust_score 回写；`ml-bridge-service.ts` 接口新增 `trust_score` + `trust_score_breakdown` 字段声明；`page-ml-monitor.js` 新增 `_buildTrustScoreSection()` 函数（190×170 SVG 蜘蛛图：5 轴正五边形、4 层背景等高线、绿色填充多边形、维度数据点、分数百分比居中展示）+ 右侧维度进度条列表，嵌入 ML 预测结果区

- [2026-05-28] **ADV-2 多模型仲裁器** — `multi-model-dispatch-service.ts` `DispatchResult` 新增 `arbitration_score?` + `arb_breakdown?` 字段；新增 `_computeArbitration()` 私有方法：① 许可证门控（`requireFeature('multi.model.dispatch')`，无效则跳过）；② D1 向量相似度（解析 restored_response 的 recommendations 提取 `action_target_code → midpoint(min,max)` 向量，计算各模型到质心欧氏距离，归一化为 1-dist/maxDist）；③ D2 安全约束符合度（查询 `industrial_limits` 表，检查推荐中点是否在 [min_value, max_value]，比例归一化，无限值记录时降级 0.7）；④ D3 可信度（直接使用 confidence_score）；⑤ 加权汇总 D1×0.35+D2×0.40+D3×0.25；`compareResults()` 调用仲裁后优先按 arbitration_score 排名（无仲裁分时回退 confidence_score），返回含 best_arbitration + arb_breakdown 的 rank 数组；`index.ts` IPC handler 新增 best_arbitration 透传 + rank 数组扩展 arbitration_score/arb_breakdown；`page-model-results.js` 排名表动态检测 hasArbitration，有仲裁分时显示 7 列（含仲裁分/相似度/安全合规/可信度），无仲裁分时显示原始 4 列 + 提示文字

- [2026-05-28] **ADV-3 候选值约束空间 LLM 注入** — `prompt-rendering-service.ts` `buildRenderContext()` 新增 `candidate_space` 键位；新增私有 `_buildCandidateSpaceText(taskDetail)` 方法：① 加载 `industrial_limits` 表（物理极值上下界）；② 遍历 `context_data.layer3_process_dynamic` 工艺动态参数；③ 对每个参数取 `processRepository.getFieldSafeRange()`（设计安全范围）与 `industrial_limits`（物理极限）的交集；④ 汇总格式化为"【候选值安全槽位 — 强制要求】"中文指令段，强制 LLM 仅在此范围内输出调整值；`buildPreviewContext()` 新增对应占位；新功能无需改 DB，依赖已有 DR-2（industrial_limits 表）和 Phase 2 T3（SLSQP 物理约束设计范围）

- [2026-05-28] **ADV-5 特征谱系表** — `database.ts` migrations 追加 `feature_lineage` 表 DDL（feature_code UNIQUE / feature_name / source_table / transformation / added_at / deprecated_at / model_version_range）及索引；`index.ts` `ml:setSchema` handler 改造：upsert 当前特征列（source_table: schema_feature/schema_label），对消失的特征写入 deprecated_at，确保谱系自动追踪变更；新增 `ml:getFeatureLineage` IPC handler（按 added_at ASC 全量查询）；`preload.ts` 暴露 `window.api.ml.getFeatureLineage`；`page-ml-monitor.js` Tab 栏新增"🧬 特征谱系"按钮，`tabOrder` 数组扩展 'lineage'；新增 `_buildLineageTabHtml()`（带说明面板 + 懒加载内容区）；新增 `window.mlLoadFeatureLineage()`（读取谱系记录 → 渲染：活跃/废弃统计摘要 + 竖向 SVG 时间轴：主轴线/节点圆/横连虚线 + 右侧特征卡片（feature_code/来源类型色标/变换描述/added_at/deprecated_at/版本覆盖区间），废弃特征半透明显示）

- [2026-05-28] **ADV-4 K-Means 工况分群建模** — `ml/server.py` TrainingEngine 新增 `CLUSTER_DIR = 'ml/models/clusters'` + `KMEANS_MIN_SAMPLES = 300`；`_train_worker` Step 3.5 在标准化后加入 K-Means 肘部法（K=3..8，SSE 相对降幅 < 15% 停止），每簇独立训练 XGBoost 子模型并持久化至 `CLUSTER_DIR/c{k}_{target}.pkl`；`predict_with_model` 预测后追加簇路由（找最近质心 → 调用簇子模型，若无子模型退化为全局预测），返回 `cluster_id` + `n_clusters`；`_load_persisted_state` 从 meta.kmeans_info 恢复分群参数和子模型；新增 `/cluster_info` HTTP GET 端点返回分群状态（n_clusters/cluster_sample_counts/cluster_centers/has_cluster_models/min_samples_required/current_sample_count）；`ml-bridge-service.ts` 新增 `clusterInfo()` 方法（调用 `/cluster_info`，5s 超时）；`database.ts` migrations 新增 `cp_cluster_labels` 表（feature_hash/cluster_id/distance_to_center/n_clusters_total/assigned_at）及索引；同时新增 `feature_lineage` 表 DDL（ADV-5 预建）；`index.ts` 新增 `ml:clusterInfo` IPC handler；`preload.ts` 暴露 `window.api.ml.clusterInfo`；`page-ml-monitor.js` 状态 Tab 末尾新增"工况分群信息"卡片：样本不足时显示进度条（current/required），有分群模型时显示总簇数 + 总样本数 + 各簇样本水平条形图（多色，比例归一化）；初始化和 Tab 切换时自动调用 `mlLoadClusterInfo()`

---

---

## 追加功能（2026-05-30）— ML 预测能力增强 + 架构缺陷修复

### 背景

阅读《复杂化工工艺中基于离散脱敏人工数据的产品质量预测提升研究》后，对照系统实际实现进行深度源码核查，发现三项可改进点及四项隐藏架构缺陷（其中一项涉及核心保密设计与 ML 功能的根本矛盾）。本次 Session 全部实施修复。

---

### ML-ENH-1：无量纲偏差比注入（已完成 2026-05-30）

**改动文件**：`src/services/task-context-builder.ts`

**关键实现**：
- 新增模块级 `deviationRatio(actual, base)` 辅助函数（(a/b - 1) 四舍五入 4 位）
- `formatMetricValue`（layer3 工艺参数）新增 `setpoint_deviation_ratio = actual/setpoint - 1`
- `layer4_intermediate` 新增 `target_deviation_ratio = current/target - 1`
- `layer5_product_quality` 新增 `target_deviation_ratio = actual(或current)/target - 1`
- 三个字段以无量纲相对偏差形式传入 LLM，既不暴露绝对量级，又保留"偏了多少"的关键信息

**完成记录**：
- [2026-05-30] **ML-ENH-1** — task-context-builder.ts 新增 deviationRatio() + 三层无量纲偏差比字段，tsc --noEmit 通过

---

### ML-ENH-2：分析提示块（已完成 2026-05-30）

**改动文件**：`src/services/external-model-call-service.ts`

**关键实现**：
- 新增 `buildAnalysisHints(pkg)` 私有方法，在 LLM userContent 中追加"【分析提示（请在推理中遵循）】"块
- 时滞提示：若 `lag_config` 非空，指引模型按传递时延对齐因果，不做同时刻直接归因
- 数据质量提示：若 `data_quality.flags` 非空，告知模型按质量标记调整对异常值的信任度
- 偏差比提示：解释 `target_deviation_ratio` / `setpoint_deviation_ratio` 含义，引导优先据此判断偏离幅度
- 数据不存在时返回空字符串，不污染 prompt

**完成记录**：
- [2026-05-30] **ML-ENH-2** — external-model-call-service.ts 新增 buildAnalysisHints()，注入位置在 contextJson 后、mlBlock 前

---

### ML-FIX-A/B/C/E：ML 预测闭环架构修复（已完成 2026-05-30）

**背景**：深度阅读源码后发现四个互相纠缠的缺陷：
- **缺陷 A**：`archiveTask` 快照无特征列 → `trainFromArchived` 样本为空 → 归档训练静默失败（UI 有主按钮但必报错）
- **缺陷 B**：运行时预测 `_extract_features_from_context` 读 `raw_material`，但真实上下文包里键是 `layer2_raw_material` 嵌套列表 → 原料特征永远取不到
- **缺陷 C**：Excel 训练特征 `EXCEL_FEATURE_COLS`（density_20...）与运行时提取 `field_code`（density...）命名空间不相交 → Excel 模型预测时全为中位数填充
- **缺陷 E（根因）**：ML 消费脱敏数据，而脱敏用任务级随机仿射盐（`getTaskSalt()` 每任务随机 0.70–1.30 倍），同一物理量在不同任务映射不同随机数 → 跨任务训练/预测数学上不自洽，是缺陷 A/B/C 修不好的根因

**方案①（已实施）**：本地可信 ML 直接消费原始数据；脱敏**仅**用于外发 LLM

**改动文件**：`src/services/external-model-call-service.ts`、`src/repositories/task-repository.ts`、`src/main/ipc/ml.ts`、`ml/server.py`

**关键实现**：

*external-model-call-service.ts*：
- ML predict 改传原始 `contextPackage`（非脱敏），规则校验直接用原始预测值
- 删除 `restoreMLPredictions()` 逆变换（已无用）
- `buildMLContextBlock` 全面改为**无量纲/相对**表达（SHAP→贡献占比%、预测→相对偏差%+区间宽度%、规则→相对超限%），不再有任何绝对数值外发

*task-repository.ts* `archiveTask`：
- 归档时额外持久化原始扁平特征：`features`（工艺 actual_value + 原料 value_number）、`labels`（产品质量值）、`dq_flag_count`（数据质量标记计数，即 ML-ENH-3 的 Item 2）
- 全部为真实物理值，不受脱敏影响，构建失败不阻断归档主流程

*ipc/ml.ts* `trainFromArchived`：
- 读取 `snapshot.feature_context` 中的扁平特征/标签/dq_flag_count
- 动态调用 `setSchema(featureColSet, labelColSet)` 后再训练
- 旧版无特征的归档给出明确提示，不再静默失败

*ml/server.py*：
- 新增模块级 `_extract_feature_row(context)` 统一特征提取函数：兼容 `raw_material` 扁平（旧/Excel 路径）+ `layer2_raw_material` 嵌套列表（真实任务路径），同时附加 `dq_flag_count`
- `_extract_features_from_context`、`compute_drift_status`、`_compute_psi` 三处全改用 `_extract_feature_row()`
- `add_samples` 新增按 `_task_id` 去重逻辑，使「从归档训练」幂等（重复点击不累积污染）

**完成记录**：
- [2026-05-30] **ML-FIX-A/B/C/E** — 方案①：本地ML改吃原始数据，归档快照持久化特征，trainFromArchived真正打通，特征提取统一；tsc --noEmit 通过，python -m py_compile 通过

---

### 其他修复（已完成 2026-05-30）

**CJK 正则遗漏实例修复**：`src/main/ipc/model.ts:183` + `src/main/ipc/system.ts:111/221/252` 共 4 处 CJK 字面量替换为 `一-鿿`（上一批次只修了已废弃的旧 index.ts，新模块化 ipc/ 文件漏修）。

---

### 遗留隐患处理（2026-05-30 补充修复）

原三项隐患全部已处理：

| 编号 | 处理方式 |
|---|---|
| D 目标类型不一致 | `_extract_predictions`（公式路径）加 `prediction_target_type: 'process_parameter'`；`_format_ml_prediction`（ML路径）加 `prediction_target_type: 'product_quality'`；`buildMLContextBlock`(TS) 按此字段动态显示"XGBoost 产品质量预测"或"工艺参数趋势估算（公式回退；目标类型与有模型时不同）" |
| Excel 命名契约 | `_load_excel` 新增三级匹配：精确→模糊（去尾部 `_数字` 再匹配，如 `density_20` → `density`）→ 位置推断兜底；未匹配列在 Python 日志输出详细报告（期望列名、实际命中列、未命中列），帮助用户诊断表头问题 |
| `ml:predict` IPC | 加 `ctx.requireAuth()` 防止未认证进程绕过业务层触发 ML；加详细注释说明原始数据要求和正确使用方式 |

---

## 研究报告借鉴增强（2026-05-30，依据《面向离散手工数据的化工流程大模型脱敏推演与因果反推深度研究报告》）

> 背景：对照研究报告与 ChatGPT 差距分析，逐项核实源码后分批实施。核心原则——所有外发 LLM 的内容一律用无量纲/相对量/定性等级/脱敏代号，不泄露绝对物理值；ml_context（requestPayload）仅审计不外发，真正外发面是 userContent 内的各 block。

### 第一批（最高 ROI，已完成）

| 编号 | 任务 | 改动文件 | 关键实现 |
|---|---|---|---|
| ① | **LLM 不确定性注入 + 推理规则** | `external-model-call-service.ts` | `buildMLContextBlock` 新增"整体可信度与不确定性"段（§0）：OOD 定性状态 + 综合可信度/TrustScore/认知不确定性/偶然不确定性（全 0-1 分值，安全外发）；嵌入推理规则——认知不确定性/OOD 高→保守结论+建议补采样，TrustScore 低→输出"信息不足，建议补测"而非强结论 |
| ② | **数值化时滞** | `task-context-builder.ts` | `buildLagConfig` 保留 `window` 文本的同时新增 `lag_min_minutes`/`lag_max_minutes`/`aggregation` 数值字段；`analysisHints` 引导 LLM 按 [lag_min, lag_max] 区间做时间对齐，窗口无数据时禁止强因果结论 |

### 第二批（已完成）

| 编号 | 任务 | 改动文件 | 关键实现 |
|---|---|---|---|
| ③ | **semantic_summary（TabLLM 式语义摘要）** | `task-context-builder.ts`、`shared/types/process.ts` | 新增 `buildSemanticSummary()` 生成 5 类固定模板中文句：CPK 退化、参数趋势、超限时长、数据质量标记汇总、工况事件影响；全用 field_code + 无量纲/定性/时长量；`TaskContextPackage` 加 `semantic_summary?: string[]`；`analysisHints` 引导优先据摘要快速定位 |
| ⑤ | **主动补采样建议（Citrine 主动学习闭环，规则版）** | `external-model-call-service.ts` | 新增 `buildResamplingSuggestions()`，复用链路已算信号零额外 ML 往返：认知不确定性>0.5、OOD=out_of_dist、PSI 漂移 high（读 prediction_json.psi_info）、数据质量 missing 字段、高严重度事件→各自输出补采样建议；独立 block 拼入 userContent |

### ④ DAG/因果拓扑统一注入（含前端联动开关，已完成）

| 步骤 | 改动文件 | 关键实现 |
|---|---|---|
| 第 1 步：统一 `causal_topology` | `shared/types/process.ts`、`task-context-builder.ts` | `TaskContextPackage` 加 `causal_topology`（nodes/edges/inferred_edges/source）；`buildCausalTopology()` 读图谱节点/边并**脱敏代号化**（节点名/位号不外发，节点用 N1/N2，仅留 node_type + linked_field，边留通用 edge_type）；无图谱返回 undefined |
| 第 2 步：DAG 融合（开关控制） | `ipc/ml.ts`、`task-context-builder.ts` | `dagAnalysis` 成功时缓存因果边到设置 `dag_cached_topology`；`buildCausalTopology` 在 `dag_topology_fusion_enabled='1'` 且有缓存时，把 DAG 边作为低置信 `inferred_edges`（field_code 级）合并，source 转 'merged'；全程同步读 settings，零额外 ML 往返 |
| 前端联动开关 | `page-ml-monitor.js` | DAG 标签页"已解锁"卡片新增「🔗 因果拓扑融合至分析」开关；解锁后提示先运行分析再开启；`mlToggleDagFusion()` 写设置 + Toast + 刷新 |
| LLM 引导 | `external-model-call-service.ts` | `analysisHints` 加因果拓扑引导：沿 edges 流向上游追溯根因，勿调下游无因果贡献参数；inferred_edges 标注为统计推断、置信度低于人工拓扑 |

### 明确不做（对本项目过度工程）

- PIML/ROM 连续化重构（报告 §3.1/3.2）、TSSUMP 时序合成（§4.1）：需领域 PDE/代理模型/连续时序，与"手工稀疏录入、不加硬件、单机"硬约束契合度低
- Time-LLM 重编程（§5.2）：需训练模型，对 API 调用的外部大模型不适用（仅 TabLLM 模板化适用，已由 ③ 落地）

### 验证
- TS 侧：`npx tsc --noEmit` exit 0；Python 侧：`python -m py_compile ml/server.py` OK；前端：`node --check` 语法通过

**完成记录**：
- [2026-05-30] **报告借鉴 ①②③⑤④** — LLM 不确定性注入+推理规则、数值化时滞、semantic_summary、主动补采样建议、causal_topology 统一+DAG 融合（含前端联动开关）；外发内容全程无量纲/脱敏，零额外 ML 往返

---

---

## 端到端业务闭环测试与脱敏链路修复（2026-05-31）

### 测试成果

基于油系针状焦两炉三塔工艺，完成 Task A（在线 DeepSeek V4 Pro）+ Task B（CDP 离线网关）完整业务闭环测试。

| 验证项 | 结果 |
|---|---|
| Task A 在线 LLM 分析（DeepSeek V4 Pro，93s） | ✅ 3 条建议，专家决策+反馈+归档全链路通过 |
| Task B CDP 导出→网关→导入主程序 | ✅ 5 条建议成功导入，决策+归档通过 |
| C类字段（Ni/V）不外发 | ✅ 实测 request_payload_preview 验证完全未出现 |
| A类字段建议值 FULL_RESTORE | ✅ 修复后 restore_audit_logs 产生 3 条（煅烧温/炉温/塔压） |
| 物理边界沙箱 | ✅ V2 路径同样 clamp 到 safe_range |
| 字段分级矩阵 | ✅ A=12 / B=4 / C=2，针状焦全字段已配置 |

### restore() V2 嵌套 schema 修复（desensitization-pipeline.ts）

**背景**：自从采用 V2 嵌套 schema（`suggestion_five_part.action/magnitude`）后，`restore()` 的 `resolveFieldCode()` 只认扁平结构（`item.field_code`），对每条建议都返回 null → restoration_failed → restore_audit_logs = 0。专家看到的建议数值是脱敏数而非真实物理量（由于 DeepSeek 恰好用领域知识返回了真实值才没暴露）。

**修复内容**（`src/services/desensitization-pipeline.ts` `restore()` 方法）：
- 新增 `inverseTransform()` 统一逆变换（P2_AFFINE / BUCKINGHAM_PI / P1_DEVIATION）
- 新增 **V2 嵌套 schema 分支**：从 `suggestion_five_part.action.action_target_code` 取字段码，原地还原 `suggestion_five_part.magnitude.suggested_range_min/max`
- A/B/C 分级在 V2 路径生效，FULL_RESTORE/LABEL_ONLY/REDACTED 审计齐全
- 物理边界沙箱对还原后的 min/max 双向 clamp

### 已知限制：图谱模式 F_xxxx 别名无法还原（待修计划）

**问题描述**：图谱模式（`_graphModeEnabled=true`，App 有图谱节点时激活）下，`ObfuscationContext.aliasField()` 把字段代号（如 `calcination_temp`）变成临时自增别名（`F_0001`/`F_0003`）发给大模型。分析结束后 `ObfuscationContext.clear()` 清空映射，`restore()` 时无法从 `F_0003` 反查回原代号 → `restoration_failed`。

**根本原因**：图谱 YAML 路径（`llm-gateway.ts`）与标准脱敏路径（`desensitization-pipeline.ts`）使用两套独立的字段标识符命名空间，没有打通。

**影响范围**：图谱节点存在（工艺建模完成）时的所有分析。App 有 16 个针状焦图谱节点，意味着当前所有分析都走图谱路径。

**待修方案**：  
- **方案 A（推荐）持久化别名映射**：`aliasField()` 时同步写 `task_field_mappings`（额外字段 `alias_code` → `original_field_code`），`restore()` 时反查 alias_code。改动：`obfuscation-engine.ts`（aliasField 写 DB）+ `desensitization-pipeline.ts`（restore 反查）。  
- **方案 B** 统一命名空间：图谱路径放弃 `F_xxxx` 别名，直接用 `desensitization_rules` 的 `alias_field_name`。改动面更大，需重写 `llm-gateway.ts`。

**当前状态**：✅ **已修复（2026-05-31）**，详见下方完成记录。

**完成记录**：
- [2026-05-31] **restore() V2 还原链路修复** — desensitization-pipeline.ts 新增 V2 嵌套 schema 分支 + inverseTransform() + V2 物理边界沙箱；restore_audit_logs 从 0 → 3；C类字段实测 payload 验证未外发
- [2026-05-31] **图谱别名（F_xxxx）修复（方案 A）** — obfuscation-engine.ts 加 `getFieldAliasEntries()`；external-model-call-service.ts 在 `_graphObfCtx.clear()` 前把别名写入 task_field_mappings（strategy_type='FIELD_ALIAS'）；restore() 加 `aliasToCode` 反查表，F_0003 等临时别名可还原；restore_audit_logs 累计 5 条；tsc 通过 + 真机验证通过

---

## 代码审查安全修复（2026-05-31）— new/1/ 报告六项

**来源**：读取 `new/1/` 目录代码审查报告，对照源码逐项核实，本次 Session 全部实施。

| # | 等级 | 问题 | 文件 | 修复要点 |
|---|------|------|------|---------|
| SEC-1 | 🔴 Critical | API Key 明文泄露到渲染层 | `src/main/ipc/model.ts`，`page-model-config.js` | `maskProvider()` 剥离 api_key，返回 `api_key_configured: boolean`；`saveProvider` 空值保留存储密钥；前端输入框不预填明文 |
| SEC-2 | 🟠 High | Backup 完整性校验公式错误 | `src/services/backup-service.ts:287` | 去掉多余的 `+ AUTH_TAG_LENGTH`（authTag 在 headerBuffer 内，不应重复计入） |
| SEC-3 | 🟡 Medium | 前后端密码验证不一致 | `src/renderer/pages/page-backup.js` | 从"≥6位"升级为"≥8位+大写+小写+数字"，placeholder 同步更新 |
| SEC-4 | ⚪ Low | `--border-color` CSS 变量未定义 | `src/renderer/styles.css:699,712` | 两处替换为 `var(--border)` |
| SEC-5 | 🔴 Critical | Zip Slip 路径逃逸（升级包解压） | `src/services/offline-update-service.ts` | 逐 entry `path.resolve()` + `startsWith(destBase)` 校验；加 Zip Bomb 三道限制（≤500 entry / 单文件≤100MB / 总量≤500MB） |
| SEC-6 | ⚪ Low | 主题/偏好保存失败弹 toast | `src/renderer/app.js` | `_silentSettingKeys` 白名单（theme/font_size/workspace_bg_theme 等）失败时静默 `console.warn`，关键设置保留 toast |

**测试**：S24 安全修复回归（19 用例）已全部通过；套件从 151 → 170/170。

**完成记录**：
- [2026-05-31] **SEC-1~6 六项安全修复** — 见上表；tsc 编译通过；测试套件 170/170

---

## Phase 8：本地模型混合架构（Hybrid Local-Cloud AI）

> **创建**：2026-05-31 · 经用户与 Claude 联合架构探讨后立项
> **依据**：`new/2/ai_model_selection_and_hybrid_architecture_plan.md` + `new/2/化工大模型协同预测与优化.md`
> **目标硬件**：Lenovo System x3650 M5 · 双路 Xeon E5 v3/v4 · 64GB · **无 GPU** · 已装 PVE
> **当前状态**：⬜ 待开始（蓝图已定，等待动手批准）

### 核心架构决议（已与用户对齐）

1. **三模式并存，模式 A 自动保留**：
   - `cloud_only`（模式 A）= 现状零改动，无本地服务器企业的默认 → **必须保留**
   - `local_only`（模式 B）= 全本地、原始数据不脱敏、断网可用 → 模式 C 机制的退化特例，顺带可用
   - `hybrid`（模式 C，**V2.0 旗舰交付目标**）= 本地优先 → 难题脱敏上云 → 反哺
2. **脱敏开关跟"每次调用解析出的 provider_type"走，绝不跟全局标志**。本地 `provider_type='local'` 跳过脱敏喂原始数据；云端 `provider_type='cloud'` 走现有确定性脱敏管道（FPE/HMAC/别名）。
3. **调和两文档冲突**：本地不脱敏 ↔ 上云必脱敏，二者不矛盾（适用对象不同）。**坚决不让任何 LLM（含本地）承担脱敏/逆向脱敏**——确定性映射永远是程序脚本（采纳文档二结论）。
4. **模型选型（用户定：两个都装，按任务切）**：
   - 交互主力 **Qwen2.5-14B-Instruct** Q4_K_M（~9GB，4-8 t/s）
   - 离线深度 **Qwen2.5-32B-Instruct / DeepSeek-R1-Distill-32B** Q4_K_M（~20GB，2-4 t/s）
   - 嵌入 **bge-m3**（RAG 必备，跑在 Python ML 服务内）
   - ⚠️ 硬件修正：x3650 M5 仅 **AVX2 无 AVX-512**；速度按 AVX2 + 内存带宽（~60-75GB/s 单 NUMA）保守预期。
5. **反哺：全局设计就绪，训练执行推迟**（用户定：不着急上线、全考虑周到、不后期补）：
   - **免训练反哺立即建设**：RAG 规则蒸馏 + Few-Shot 范例银行 + 反哺语料积累（无需 GPU）
   - **权重微调(SFT/LoRA/DPO)架构就位、执行推迟**：语料表从第一天起按 SFT/DPO 全保真采集，导出脚本与微调 Runbook 预先写好；微调模型本身就是"再加一个 local provider"——**热插拔已天然支持，零重构**。有 GPU 那天直接跑,不回头改任何已有代码。
6. **路由信号复用现有资产**：`ood_status`（ADV-1）/ `trust_score` 5 维（ADV-1）/ `confidence_score`（Phase 2）/ 规则引擎拦截 —— 判断"本地搞不定→升级云端"的决策器已现成，不从零造。
7. **全局优先原则（本次定调）**：先把跨模式的**契约层(Stage 0)**钉死，再铺功能。所有"后期会补"的东西（数据保真度、模型血缘、安全审计、热插拔点）一律前置到地基,宁可地基多花时间,不要事后迁移。

### 四级漏斗（三轨闭环升级版）

```
任务 → AI 编排器（读 trust/ood/复杂度）
  ├─ XGBoost 定量秒回（最快）
  ├─ 本地 LLM 推理 + RAG 规则落地（免费/不出网；消费 XGBoost+SHAP 做软测量融合）
  │     └─ trust_score ≥ 阈值 且 in_distribution → 本地直接出结果
  └─ 否则(OOD/低可信/高复杂) → 确定性脱敏 → 云端"老教授"攻坚 → 程序化逆向脱敏(已有)
                                                            → 本地 LLM 融合本地语境 + HAZOP/RAG 二次安全校验 → 最终报告
```

---

### Stage 0 —— 全局契约层（地基；"现在不钉死、以后必返工"的七项）

> 这一层不产出用户可见功能，但它是整个 Phase 8 不返工的前提。**Stage 0 不完成不进 Stage 1。**
> 📐 **完整技术设计（表结构/TS接口/审计字段/IPC签名）见 `PHASE8_DESIGN.md`（已冻结）。** 下表为索引，细节以设计文档为准。

| 契约 | 名称 | 一句话定义 | 不做的后果 |
|------|------|-----------|-----------|
| **GD-1** | **统一 AI 结果契约** | 四个"大脑"(XGBoost / 规则引擎 / 本地LLM / 云端LLM)统一输出 `{value, confidence, trust, provenance(model_id+version+type), desens_state}`；编排器与报告层只认契约，不认来源 | 每加一个大脑都要改下游所有消费方 |
| **GD-2** | **provider_type 安全闸 + 审计双签** | 脱敏决策只在**单一收口点**按解析出的 provider 做，并写审计("目标=local/cloud, 是否脱敏=Y/N")；任何调用不可绕过 | 机密出网的系统性风险 |
| **GD-3** | **路由策略=数据非代码** | `ai_routing_policy`(cloud_only/local_only/hybrid) + 阈值表存 DB；编排器读策略+信号决策 | 加模式/调阈值都要改代码重新编译 |
| **GD-4** | **反哺语料超集 Schema** | `distillation_corpus` 一张表同时服务 RAG(现在)/Few-Shot(现在)/SFT(将来)/DPO(将来)；从第一天全保真采集(完整prompt/CoT/偏好对/脱敏态/血缘/时间戳) | 将来微调发现字段没存→历史语料全部作废重攒 |
| **GD-5** | **模型血缘贯穿** | 每条建议/报告记录是哪个(些)模型+版本+模式(local/cloud/hybrid)产出；扩展现有 `model_version`/`decision_snapshots`/`feature_lineage` | 无法复现、无法给反哺打"该奖励谁"的标 |
| **GD-6** | **模式 A 不变性回归锁** | 一组回归用例锁定 `cloud_only` 路径与现状逐字节一致；CI 红线 | 改着改着把现有客户的行为改了 |
| **GD-7** | **本地模型热插拔点** | 模型一律 config 驱动(local provider 已支持)；微调后的 GGUF = 新增一个 local provider，编排器按版本路由 | 将来上微调模型要改调用链 |

### Stage 1 —— 本地推理能力（让本地 LLM 成为一等大脑）

| # | 状态 | 任务 | 关键要点 |
|---|------|------|---------|
| 8.1 | ✅ | **条件脱敏网关** | 落地 GD-2：`external-model-call-service.ts` isLocalProvider 分支：local→原始数据(real field names)；cloud→现有脱敏管道(GD-6 零回归)；T3 出站审计记录(Stage1 auto-approved)；GD-5 血缘写入 |
| 8.2 | ✅ | **本地模型健康检查服务** | 新建 `local-model-health-service.ts`：ping/getLoadedModels/30s缓存；支持 Ollama /api/tags + OpenAI /v1/models；新增 IPC `local:ping/clearHealthCache`；preload 暴露 `window.api.local.*` |
| 8.3 | ✅ | **软测量融合(XGBoost+SHAP→本地LLM)** | 新建 `local-context-builder.ts`：buildLocalContextPack()；XGBoost预测+SHAP Top-12(含真实字段名+绝对值+置信区间)；时序趋势文本化；真实原料名；evidence_block_text 注入本地 LLM prompt |

### Stage 2 —— 编排与三模式（把路由接起来）

| # | 状态 | 任务 | 关键要点 |
|---|------|------|---------|
| 8.4 | ✅ | **AI 编排器服务** | 新建 `ai-orchestrator-service.ts`：decide()/applyDecision()/getStatus()；三模式决策算法(trust/ood/confidence/rule信号+manual_override)；按interactive切14B/32B；IPC orchestrator:getStatus/preview/applyDecision |
| 8.5 | ✅ | **路由策略服务** | GD-3 路由策略 = 数据；routingPolicyRepository + 编排器服务层封装；IPC routing:getConfig/setConfig/getModeStatus；preload window.api.routing.* + window.api.orchestrator.* |
| 8.6 | ✅ | **本地化二次报告生成** | 新建 `local-report-service.ts`：generate()调用本地LLM(非流式HTTP)；融合云端结果+LocalContextPack+HAZOP规则；降级策略保留云端原始结果；IPC localReport:generate |
| 8.7 | ✅ | **模式 A 不变性回归锁（S25）** | 新增测试 S25（25个用例）：编排器三模式决策验证 + GD-3守卫 + T3审批状态机(pending/approve/consume/reject/防重放) + T4语料库 + T5血缘；修复 SQLite datetime UTC 解析 bug |

### Stage 3 —— 免训练反哺（无 GPU 即可闭环）

| # | 状态 | 任务 | 关键要点 |
|---|------|------|---------|
| 8.8 | ✅ | **反哺语料采集管道** | external-model-call-service.ts 成功块自动写 T4：desensitized_prompt/cloud_response_full/cloud_cot(R1思维链)/usable_for_sft(有CoT)/usable_for_fewshot；云端路径自动落库，本地路径不采集 |
| 8.9 | ✅ | **RAG 规则蒸馏服务** | 新建 `rule-distillation-service.ts`；ml/server.py 新增 `RagEngine`(TF-IDF主/bge-m3可选/numpy存储) + /rag/embed /rag/retrieve /rag/rebuild /rag/status；T4 markAsRagRule()；T2 本地文档纳入检索；callRag() 通用桥接；IPC rag:* + preload window.api.rag.* |
| 8.10 | ✅ | **Few-Shot 范例银行** | 新建 `few-shot-bank-service.ts`：retrieve() 按任务类型检索 T4 validated 条目；prompt-rendering-service.ts 新增 `_buildFewShotBlock()` + `{{few_shot_examples}}` 占位符；IPC fewShot:retrieve/validate + preload window.api.fewShot.* |

### Stage 4 —— 权重微调反哺（架构就绪，执行推迟到有 GPU）

> 本 Stage **现在只做"设计与导出"**，不做训练。GD-4 保证语料已全保真，GD-7 保证模型可热插拔，因此训练当天**不触碰任何已有代码**。

| # | 状态 | 任务 | 关键要点 |
|---|------|------|---------|
| 8.11 | ✅ | **SFT/LoRA 导出脚本 + Runbook** | `scripts/export-corpus.js`（Electron）：导出 sft_data.jsonl/dpo_data.jsonl/stats/manifest；安全过滤(desens_state+validated)；`FINETUNE_RUNBOOK.md`：环境/数据/训练/转换/部署/飞轮全流程 |
| 8.12 | ✅ | **DPO 偏好对采集（云端当裁判）** | 新建 `dpo-judge-service.ts`：judgeAndStore()调用云端LLM对A/B方案评审→T4落库；IPC dpo:judgeAndStore/listPairs；preload window.api.dpo.* |
| 8.13 | ✅ | **微调模型热插拔验证（GD-7）** | ModelProviderConfig 新增6个GD-7可选字段；saveProvider新建路径支持微调字段；orchestrator.getFinetuneInfo()；verifyHotswap() IPC；S27回归11个用例(注册→路由→血缘零改动) |

### 三模式覆盖矩阵（交付即三模式齐全）

| 能力 | 模式A cloud_only | 模式B local_only | 模式C hybrid |
|------|:---:|:---:|:---:|
| 数据脱敏 | 全程脱敏 | **不脱敏(原始)** | 本地不脱/上云才脱 |
| 需要外网 | 是 | **否(可断网)** | 仅升级时 |
| XGBoost 定量轨 | ✓ | ✓ | ✓ |
| 本地 LLM | — | ✓ | ✓ |
| 云端 LLM | ✓ | — | 仅难题 |
| RAG/Few-Shot 反哺 | — | ✓(本地积累) | ✓(云端反哺最强) |
| 适用客户 | 无服务器 | 涉密/无外网 | 有服务器的旗舰 |
| 实现来源 | 现状零改 | C机制退化特例 | **本次主交付** |

### Phase 8 依赖顺序
```
Stage 0（GD-1~7 契约）  ←── 必须最先，全部钉死
   └─► Stage 1: 8.1(脱敏闸/GD-2) → 8.2(双模型) → 8.3(软测量融合)
          └─► Stage 2: 8.4(编排器/GD-1·3) → 8.5(三模式UI) → 8.6(本地化报告) → 8.7(模式A回归锁/GD-6)
   └─► Stage 3: 8.8(语料采集/GD-4，可早启动蓄水) → 8.9(RAG蒸馏) + 8.10(Few-Shot) → 反哺 8.6
   └─► Stage 4: 8.11/8.12(导出，依赖 8.8 语料) → 8.13(热插拔验证/GD-7)
```

### 风险登记
| 风险 | 等级 | 缓解 |
|------|------|------|
| 机密随云端调用出网(脱敏被绕过) | 🔴 | GD-2 单一收口 + 审计双签 + 模式A回归锁(8.7) |
| 无 GPU 误上微调 | 🟠 | Stage 4 明确"只设计不训练"；8.13 用小模型验证通道 |
| CPU 推理过慢拖垮交互 | 🟠 | 14B 交互/32B 离线分流；编排器超时回退云端或 XGBoost |
| 反哺语料字段缺失致历史作废 | 🟠 | GD-4 超集 Schema 一次到位，宁多存不少存 |
| 双路 NUMA 跨槽内存拖速 | 🟡 | 部署绑核单 NUMA；llama.cpp 替代 Ollama 做精细调度 |

### Phase 8 验收标准
1. **三模式齐全**：A 与现状逐字节一致(8.7 回归锁通过)；B 全本地断网可用；C 完整路由
2. 模式 C：trust ≥ 阈值且 in_dist 的任务本地直出(不发云/不脱敏/有审计)
3. 模式 C：OOD/低可信任务自动脱敏升级云端，逆向脱敏后本地 LLM 出最终报告
4. **安全红线**：发往 cloud 的请求审计可证已脱敏；发往 local 的请求审计标注"原始数据未出本机"
5. 本地 LLM 上下文含 XGBoost+SHAP 证据块（软测量融合可观察）
6. RAG 规则库非空时本地推理检索到规则并在输出体现(Rule Grounding)
7. `distillation_corpus` 全保真采集，可一键导出 SFT 与 DPO 两种格式
8. 微调模型热插拔链路(8.13)用占位模型跑通，证明将来上微调零重构

### Phase 8 完成记录
> *(每个任务完成后在此追加，格式：`[日期] 8.# 任务名 — 改动摘要`)*

- [2026-05-31] **Stage 0 全局契约层（GD-1~7）** — 新建 5 张表(ai_routing_config/local_knowledge_docs/outbound_security_audits/distillation_corpus/ai_inference_lineage)+ 5 个 repository + IPC 18 个 handler + preload 5 命名空间 + GD-1 ai-envelope.ts 接口；测试套件 175/175
- [2026-05-31] **Stage 1 · 8.1 条件脱敏网关** — external-model-call-service.ts 在 `desensitize()` 前插入 isLocalProvider 分支：local 路径跳过脱敏/裁剪/字段剥离，使用原始数据并注入证据块；cloud 路径行为精确复现；T3 出站审计 Stage1 自动批准；GD-5 血缘记录
- [2026-05-31] **Stage 1 · 8.2 本地模型健康检查** — 新建 local-model-health-service.ts(ping/模型列表/30s缓存/Ollama+vLLM双协议)；IPC local:ping/clearHealthCache；preload window.api.local.*
- [2026-05-31] **Stage 1 · 8.3 软测量融合** — 新建 local-context-builder.ts(buildLocalContextPack)：XGBoost+SHAP Top-12含真实字段名/绝对值/置信区间/相对偏差；时序趋势文本化；真实原料名；evidence_block_text 在 isLocalProvider=true 时自动注入 prompt
- [2026-05-31] **Stage 2 · 8.4 AI 编排器** — 新建 ai-orchestrator-service.ts：三模式决策(cloud_only/local_only/hybrid)；trust/ood/confidence/rule 信号组合判断；14B/32B 按 interactive 切换；IPC orchestrator:*
- [2026-05-31] **Stage 2 · 8.5 路由策略服务** — 编排器 getStatus() 封装 GD-3 守卫（无 local → 强制 cloud_only）；IPC routing:* + preload window.api.routing.*
- [2026-05-31] **Stage 2 · 8.6 本地化报告** — 新建 local-report-service.ts：非流式 HTTP 调本地 LLM；融合云端结果+证据块+HAZOP；IPC localReport:generate；preload window.api.localReport.*
- [2026-05-31] **Stage 2 · 8.7 S25 回归锁** — 25 个用例：编排器 7 决策路径 + GD-3 守卫 + T3 状态机 5 路径 + T4/T5 基础操作；修复 SQLite datetime UTC 解析 bug；测试套件 175→200/200
- [2026-05-31] **Stage 3 · 8.8 语料采集管道** — external-model-call-service.ts 成功块自动写 T4（仅云端路径）；提取 R1 CoT；usable_for_sft/fewshot 自动标记
- [2026-05-31] **Stage 3 · 8.9 RAG 规则蒸馏** — ml/server.py 新增 RagEngine(TF-IDF+numpy 零新依赖，bge-m3 可选) + 4 端点；rule-distillation-service.ts；T4 markAsRagRule()；T2 本地文档纳入检索；ml-bridge-service.ts callRag()
- [2026-05-31] **Stage 3 · 8.10 Few-Shot 银行** — few-shot-bank-service.ts；prompt-rendering-service.ts `{{few_shot_examples}}` 占位符；S26 回归 9 用例；测试套件 200→209/209
- [2026-05-31] **Stage 4 · 8.11 导出脚本+Runbook** — scripts/export-corpus.js(Electron,SFT/DPO双格式,安全过滤,manifest)；FINETUNE_RUNBOOK.md(环境/数据/训练/GGUF/Ollama/飞轮全流程)
- [2026-05-31] **Stage 4 · 8.12 DPO云端裁判** — dpo-judge-service.ts(judgeAndStore/批量存T4)；IPC dpo:judgeAndStore/listPairs；preload window.api.dpo.*
- [2026-05-31] **Stage 4 · 8.13 GD-7热插拔验证** — ModelProviderConfig+6个可选字段(model_role/is_finetuned/base_model/finetune_method等)；saveProvider新建路径修复；orchestrator.getFinetuneInfo()；verifyHotswap() IPC；S27回归11用例；测试套件 209→220/220

**Phase 8 全部完成：Stage 0-4，13个子任务全部 ✅，测试套件 151→220（+69用例）**

---

---

## 缺陷修复与功能补全（2026-06-03）

### B 类缺陷修复（B1-B9 全部完成）

- [2026-06-03] **B1** 经验编码 NOT NULL — `_typePrefix` 补全全部枚举键 + 空值守卫
- [2026-06-03] **B2** SQLite boolean — `pmToggleRawEnabled` 明确传 integer 0/1
- [2026-06-03] **B4** 工艺图谱二次点击失效 — `node:click` 时 `disablePanning/enablePanning` 重置状态
- [2026-06-03] **B5** 完成反馈多次点击 — `submitFeedback` 加防重锁
- [2026-06-03] **B6** 填写反馈时页面刷新 — `renderFeedbackCenter` 检测 modal 打开则跳过
- [2026-06-03] **B7** ML Tab 选中状态 — `mlSwitchTab` 改用 onclick 属性匹配而非 index
- [2026-06-03] **B8** 路由策略保存不了 — 空值传 null + `.catch` 错误提示
- [2026-06-03] **B9** 许可证导入按钮无效 — 删除重复 `licenseJsonInput` textarea；`revokeLicense` 修正 showModal 签名
- [2026-06-03] **F8（补全）** 专家经验状态切换 — 新增 `updateExpertExperience` 到 rule-repository + IPC + preload

### F 类功能补全（F1/F3/F4/F6/F9/F10 全部完成）

- [2026-06-03] **F1** 本地知识库预览 — `_kdDocCache` + `previewKnowledgeDoc()` Modal（`<pre>` 全文展示）
- [2026-06-03] **F3** 语料查看详情 — `_corpusEntryCache` + `showCorpusDetail()` 分区块 Modal（System Prompt/脱敏提示词/响应/CoT/RAG/Few-Shot/DPO 偏好对）
- [2026-06-03] **F4** 脱敏规则状态切换 — 状态列改为切换按钮 + `toggleDesenRuleEnabled()`
- [2026-06-03] **F6** 策略模板按任务类型激活 — 新建 `strategy_template_activations` 表（task_type UNIQUE，global 兜底）；AuditRepository 4 个方法；3 个 IPC；preload；脱敏管道优先查激活表再回退旧 settings 键；前端激活槽位面板 + 多选激活 Modal
- [2026-06-03] **F9** 水印日期格式 — settings 新增 `watermark_date_format` 下拉（5 种格式）；`openTaskReport` 按格式生成日期
- [2026-06-03] **F10①** 原料目录编辑按钮 — 新增"编辑"按钮 + `pmEditRaw()` + `pmSaveRawEdit()` Modal
- [2026-06-03] **F10②** 原料检验指标管理 — DB 迁移 `raw_material_catalog_metrics` 加 `enabled`+`description` 字段；`updateCatalogMetric` Repository+IPC+preload；工艺建模原料 Tab 展开子表（新增/启用/禁用/删除）

---

*计划版本：V2.3.1 | 创建：2026-05-27 | 最后更新：2026-06-03（B1-B9 + F1/F3/F4/F6/F9/F10 全部完成 · 测试 220/220）*
