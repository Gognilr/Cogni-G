# ML 工艺隔离施工设计（#18/#25 方案甲：per-process 模型注册表）

> 立项：2026-06-18 · 决策：用户选方案甲（彻底，per-process 模型注册表）
> 负责人：Opus · 状态：设计待确认 → 分阶段实施

## 1. 现状与问题

- `ml/server.py` 单一全局 `_training_engine = TrainingEngine()`（L3861），单一 `_data_pool`、单一 `_models` 字典。
- 样本入池只带 `_task_id`/`_sid`/`_recorded_at`，**无 process_code**（`add_samples` L968）。
- 所有端点（/predict /train /anomaly /reverse_infer /suggest_sampling /discover_correlations /drift_status /cluster_info /similar_episodes …）都直接用全局引擎。
- 后果：FCC/乙烯/针状焦样本混池训同一模型；field_code 跨工艺唯一 → 特征列不同 → 矩阵稀疏 + 目标混淆 → 预测/OOD/SHAP/反推全不可信。

## 2. 目标架构

**一个工艺一个 TrainingEngine 实例，注册表管理：**
```
_engine_registry: Dict[str, TrainingEngine] = {}
def _engine_for(process_code: str) -> TrainingEngine
```
- 每个引擎独立模型目录：`models/<process_code>/`（data_pool.json / xgb_model_* / scaler / meta / ood / clusters / version_snapshots 全部下沉到该子目录）。
- 所有端点从请求体取 `process_code`，路由到对应引擎。
- `process_code` 缺省值 `'needle_coke'`（兼容存量单池：迁移时把现有 `models/` 下的池/模型归入 needle_coke 子目录）。

## 3. process_code 的来源

`analysis_tasks` 当前**无** process_code 列。补：
- DDL：`ALTER TABLE analysis_tasks ADD COLUMN process_code TEXT`（迁移幂等）。
- 写入点：任务从图谱导入子图时（`process:importSubgraph`）按导入节点的 `cp_graph_nodes.process_code` 回填任务 process_code（同一任务应单一工艺，混导入则阻断/取多数+告警）。
- 回填存量：按任务已绑定字段的 `field_dictionary.process_code` 反推；推不出的归 `needle_coke`。
- TS 训练/预测编排（`ipc/ml.ts` + `ml-bridge`）调用 ML 时带上 `process_code = task.process_code`。

## 4. 分阶段实施

| 阶段 | 内容 | 文件 | 验收 |
|------|------|------|------|
| **P1** ✅ | **已完成（既有）**：`analysis_tasks.process_code` 列已存在（database.ts:1979）；importSubgraph 已在事务内 `UPDATE analysis_tasks SET process_code`（process.ts:342，含"1任务1工艺"阻断校验）；prompt-rendering 已按 task.process_code 取领域块。**仅缺存量任务回填**（可选，按已绑字段 field_dictionary.process_code 反推）。 | database.ts / ipc/process.ts | 任务有正确 process_code（已具备） |
| **P2** ✅ | **已完成（2026-06-18）**：`TrainingEngine.__init__(process_code)` + 实例级 models/<pc>/ 路径 + `_migrate_legacy_flat_files`（旧扁平文件幂等迁入 needle_coke）；注册表 `_bundle_for/_engine_for/_predict_engine_for/_reverse_engine_for`（training+prediction+reverse 一束，similarity/anomaly/rag 全局）；`_clear_all` 仅清本工艺子目录；`_training_engine` 等全局别名指向默认工艺束（向后兼容）。**实测**：import 成功、旧池 320 条迁入 needle_coke 加载、`_bundle_for('fcc')` 建 models/fcc、py_compile 通过、零行为变更。 | ml/server.py | 旧池迁移后单工艺行为与现状一致 ✓ |
| **P3** ✅ | **已完成（2026-06-18）**：do_POST 解析 payload 后按 `process_code` 解析出本工艺引擎束局部变量 `_te/_pe/_re`，方法内 17 处 `_training_engine.`/1 处 `_prediction_engine.`/1 处 `_reverse_engine.` 全部改局部变量（do_GET 仍用默认全局，互不影响）；suggest/discover handler 也传 `_te`。缺省 process_code → 默认工艺。py_compile 通过、import 实测路由正确。 | ml/server.py | 每端点带 process_code 命中对应引擎；缺省走 needle_coke ✓ |
| **P4a** ✅ | **已完成（2026-06-18）**：`mlBridgeService.processCodeForTask(taskId)`（查 analysis_tasks.process_code，查不到→undefined→JSON 省略→ML 缺省默认工艺）；predict/predictEphemeral 注入 process_code。needle_coke 任务行为不变；其它工艺路由到各自（未训练则诚实返回无模型，而非错用 needle_coke 模型）。tsc 0、build OK、测试 389/0/2。 | services/ml-bridge-service.ts | task 级预测按工艺路由 ✓ |
| **P4b** ✅ | **已完成（2026-06-18）**：①`analysis_tasks_archive` 加 `process_code` 列（**CREATE TABLE 本体** + `idx_archive_process`；SQL_MIGRATIONS 在主 schema CREATE 前执行，纯 ALTER 在全新库会"no such table"跳过，故列须落 CREATE，ALTER 仅作存量库升级）+ 存量从主表 `original_task_id` 回填（主表行随归档保留）；归档写入落 `task.process_code`（task-repository.ts archiveTask）。②`ml:trainFromArchived`（ipc/ml.ts）重构为按工艺分组：每条归档样本随附 `pc`（NULL→needle_coke）+ 自身 feat/label 列；exclude/dedupe 后 `groups = Map<pc, samples[]>`，逐组 `setSchema(cols, pc)` + `trainFromSamples(samples, pc)`，返回 `_per_process` 摘要；sample 本身保持洁净，工艺路由经 payload `process_code` 透传至 Python 引擎束。③ml-bridge `trainFromSamples/setSchema/clearMLData/getTrainStatus` 全加可选 `processCode`；IPC `ml:clearData/trainStatus/setSchema` + preload 透传；ML 监控「服务状态」页加工艺选择器（`mlProcessSelect` + `_mlCurrentProcessCode`），切换刷新训练状态/重置 Schema 选择器，clearData/setSchema/loadSchemaMetrics 均按所选工艺隔离。Python 侧 P2/P3 已就绪（/train /set_schema /clear_data /train_status 均经 do_POST `_te` 路由）。tsc 0、`npm run build` 全量重建后测试 394/0/2 全绿（含 #16 新增 S54）。**遗留（P4b 已闭核心，可选增强）**：①ML 监控应用 Schema 本地回显快照（`ml_schema_applied`）仍全局非按工艺；②端到端真实多工艺训练验收需 ML 在线（→ P6 测试段）。 | ipc/ml.ts / database.ts / ml-bridge-service.ts / preload.ts / page-ml-monitor.js | FCC 训练/预测只用 FCC 池 ✓ |
| **P5** ✅ | **已完成（2026-06-18）**：历史库取时序/池写入按工艺分桶=#13 已就位。本轮补齐**相似工况检索（G8 findSimilarEpisodes）事件富化按工艺过滤**：MASS 检索本身已按单字段隔离（field_code 全局唯一→唯一工艺），唯事件富化此前纯按时间窗拉全部 process_events → 会把他工艺事件混入本字段工况片段。修复（`historian-import-service.ts`，纯服务层）：①推导查询字段所属工艺（`field_dictionary.process_code`）；②事件查询增取 `task_id`/`affected_node_ids_json`，JS 计算每条事件工艺归属集合（task 工艺 ∪ 影响节点工艺）；③仅保留「本工艺事件」+「无归属装置级事件（空集）」，剔除他工艺事件；查询字段未分类（process_code NULL）→ 不过滤（保持原全量行为，无工艺语境可依据）；④SQL 预取上限 20→100 后过滤再 slice(0,20)，避免他工艺事件挤占名额。tsc 0、build OK、测试 395/0/2 全绿。 | historian-import-service.ts / similar_episodes | 取数不跨工艺 ✓ |
| **P6** ✅ | **已完成（2026-06-18，ML 在线实测）**：新增测试段 **S55**（5 例，需 ml_server 在线，离线则 skip）。用两个合成工艺码 `p6iso_a`/`p6iso_b`（不触碰真实 needle_coke/fcc 池）端到端验证：①setSchema 按工艺路由维度各自正确（A=2特征1目标 / B=3特征2目标）；②两工艺各自训练成功且池样本数互不混入（各 40，A 的 40 不进 B 池、反之亦然）；③训练后各引擎 targets/feature_count 各自正确不串味；④按任务 `analysis_tasks.process_code` 路由预测，A 仅返回 `p6a_y`、B 仅返回 `p6b_y1/p6b_y2`，互不含对方目标（=「FCC 样本不进 needle_coke 模型」同构验证）；⑤清空一个工艺池（clearData(A)）不影响另一个（B 仍 40 样本 + 模型在线）。**坑**：XGBoost 路径 `prediction_json.predictions` 是 `[{field_code,...}]` 列表（非以目标为键的字典），断言须读 `field_code`。全套 **401/0/1 全绿**（ML 在线，S20 predict 不再 skip；S55 5 例全过）。 | test/run-tests.js | 新增测试全绿 ✓ |

## 5. 向后兼容 / 迁移

- 旧 `models/*.json|*.pkl` → 迁移脚本移入 `models/needle_coke/`（首次启动检测：若 `models/data_pool.json` 存在且 `models/needle_coke/` 不存在则搬迁）。
- 端点 `process_code` 缺省 `needle_coke`，老前端/老调用不传也不崩。
- `clear_data` / `train_status` 等按 process_code 作用域；不传则作用 needle_coke（兼容）。

## 6. 风险

- server.py ~30+ 处 `_training_engine.` 引用需逐一改为 `_engine_for(pc).`——量大，分 P2/P3 小步 + 每步 `python -c ast.parse` + 现有 standalone 脚本回归。
- 持久化路径下沉：所有 `os.path.join(ML_MODEL_DIR, ...)` 常量改为实例级 `self._model_dir`。
- 并发：注册表多引擎各自 `_lock`，训练互不阻塞（原单锁 → 每工艺一锁）。
- field_code 跨工艺唯一性（#38 Layer2 未放宽）继续保证各工艺特征列互不重名 → per-process 模型天然干净，**本方案不依赖 Layer2**。

## 7. 实施记录

- 2026-06-18 设计成稿，待用户确认后从 P1 起。
