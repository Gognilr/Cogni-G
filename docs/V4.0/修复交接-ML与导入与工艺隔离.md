# 修复交接文档 · ML 服务 / 数据导入 / 工艺隔离

> **来源**：2026-06-30《审查.txt》三轮代码审查结论（ML 监控中心 / 数据导入中心 / 任务中心⇄ML 联动 + 工艺隔离）
> **状态**：核心能力真实可用，**需修复 3 个 P1 后方可上线**。本文件为冷启动可直接接手的修复方案。
> **接手前必读**：项目铁律见 [CLAUDE.md](../../CLAUDE.md)。本次涉及的强制约束：
> - 后端 TypeScript 严格模式、前端 Vanilla JS（不引框架）。
> - 完工前必须 `npx electron test/run-tests.js` **全绿** + `npm run build` **tsc 零错误**（永久规则 #10）。
> - 新增 UI 文案当场 i18n：`t('中文')` + 同步补 [src/renderer/locales/en.js](../../src/renderer/locales/en.js)（永久规则 #9）。
> - `field_code` 全局唯一是铁律（#8）；ML 训练池是 **Python 文件持久化**（`ml/models/<process_code>/data_pool.json`），**不在 SQLite**。
> - 任务协作状态源 [docs/V3.0/list.md](../V3.0/list.md)（领项即占位）。

---

## 0. 一页速览

| ID | 缺陷 | 严重度 | 落点文件 | 性质 |
|----|------|--------|---------|------|
| P1-01 | NULL `process_code` 任务静默调用默认工艺(needle_coke)模型 | 🔴 P1 | external-model-call-service.ts / ml-bridge-service.ts | 安全红线，加硬阻断 |
| P1-02 | 「清除 ML 训练数据」映射到不存在的表，真实文件池清不掉 | 🔴 P1 | ipc/system.ts | 机械修复 |
| P1-03 | 同一 `process_code` 内不同产品/装置无子隔离，数据混训 | 🟠 P1 | 口径声明 + 规范约束 | **已定路线 A**（见下，否决硬拆子键） |
| P2-01 | 无模型公式回退返回编造 SHAP + 写死置信度 | 🟡 P2 | ml/server.py | 置空假归因 |
| P2-02 | 导入中心无数据质量评分 | 🟡 P2 | historian-import-service.ts / page-data-gateway.js | 功能补全 |
| P2-03 | ml_pool 无标签确认 → 空目标训练，无提示 | 🟡 P2 | historian-import-service.ts / 前端 | 加警示 |
| P3-01 | `/similar`、`/anomaly` 假数据端点已弃用未调用 | 🟢 P3 | ml/server.py | 删除 |
| P3-02 | `historian_import_batches.process_code` 死列 | 🟢 P3 | database.ts / historian-import-service.ts | 写入或删除 |
| P3-03 | drift/version/cluster IPC 缺 processCode 静默默认工艺 | 🟢 P3 | ipc/ml.ts | 显式报错 |

---

## P1-01 · NULL 工艺任务静默用错模型（安全红线）

### 现状（证据）
- [src/services/ml-bridge-service.ts:111-121](../../src/services/ml-bridge-service.ts) `processCodeForTask(taskId)`：`analysis_tasks.process_code` 为 NULL 时返回 `undefined`。
- [ml/server.py:4290-4302](../../ml/server.py) `_bundle_for(None)` → `_DEFAULT_PROCESS = needle_coke`，即**任何无工艺归属的任务都会被针状焦模型预测**。
- [src/services/external-model-call-service.ts:283](../../src/services/external-model-call-service.ts) predict 前**无 process_code 非空校验**。
- 安全网仅 OOD 软标记（`out_of_dist`），**无硬阻断**；预测仍照常输出 confidence/trust 并回写 recommendations（:1118-1128）。
- 任务工艺的合法落定路径只有两条：`process:importSubgraph`（[ipc/process.ts:380](../../src/main/ipc/process.ts)，1任务=1工艺，跨工艺已阻断）与稳态窗建任务（[historian-import-service.ts:947](../../src/services/historian-import-service.ts)）。**未走这两条的任务 process_code 恒 NULL**。

### 修复方案（推荐：predict 前硬阻断）
在 `external-model-call-service.ts` 调 `mlBridgeService.predict` 之前，读取 `analysis_tasks.process_code`：
- 若为 NULL → **不调 ML 预测**，将本次分析的 ML 信号标为 `unavailable`（不落 needle_coke 结果），并在决策中心给出可执行提示：「该任务尚未导入工艺子图、未落定所属工艺，已跳过 ML 预测以避免误用模型。请先在『任务数据编辑 → 从工艺图谱导入子图』落定工艺。」
- predict 主链路其余部分（规则拦截/LLM）按 `mlPrediction = null` 既有降级路径继续（该路径已存在，见 :292 catch 分支），不阻断整体分析。

> 备选（更严）：在 `mlBridgeService.predict` 内对 `undefined` process_code 直接抛错，由调用方降级。二选一即可，**推荐在 service 层做**，因为可给用户更友好的引导文案。

### 验收
- 新建一个 `process_code IS NULL` 的任务跑分析 → 断言**未**产生 needle_coke 的 `ml_prediction_results`，且决策中心显示跳过提示。
- 回归：已落定工艺的任务预测行为不变。
- i18n：新增提示文案需 `t()` + 补 en.js。

---

## P1-02 · 「清除 ML 训练数据」死引用（机械修复）

### 现状（证据）
- [src/main/ipc/system.ts:467](../../src/main/ipc/system.ts) `sectionTableMap.ml_training = ['ml_training_pool','ml_training_jobs','ml_models','ml_prediction_results']`。
- 经核 [database.ts](../../src/main/database.ts)：`ml_training_pool` / `ml_training_jobs` / `ml_models` **三表不存在**；:483 `DELETE FROM ${tbl}` 用 try/catch 静默吞「表不存在」。
- 真实训练样本池是 Python 文件（`ml/models/<process_code>/data_pool.json`，[server.py:939](../../ml/server.py)）。
- **结果**：用户勾选「清除 ML 训练数据」只清掉了 `ml_prediction_results`（预测缓存），真正训练池纹丝不动。

### 修复方案
在 `system.ts` clearDatabase 的 `ml_training` 分支：
1. 保留 `DELETE FROM ml_prediction_results`（预测缓存确实在 SQLite）。
2. 移除三张不存在的表名。
3. **新增**：调用 `mlBridgeService.clearMLData(pc)` 逐工艺清真实文件池。工艺清单可由 `graphRepository.listProcesses()`（[graph-repository.ts:436](../../src/repositories/graph-repository.ts)）取，对每个 process_code 各清一次；ML 服务离线时给非阻断警告（沿用现有 try/catch 语义）。

### 验收
- `clearData` 后对各工艺 `ml.trainStatus(pc)` 断言 `sample_count === 0`、`model_loaded === false`。
- ML 离线时清库不报错、给出「ML 服务离线，文件池未清，请启动后重试」提示。

---

## P1-03 · 同工艺内产品/装置混训（✅ 决策已定：路线 A）

### 现状（证据）
- [ml/server.py:4290-4308](../../ml/server.py) 引擎束 `_engine_bundles` **仅以 `process_code` 为键**；同一工艺下所有 task_type / 产品 / 装置的样本进同一个 `data_pool.json`、共训同一组目标模型。
- 训练入口 [ipc/ml.ts:480-514](../../src/main/ipc/ml.ts) 也只 `groups by process_code`。
- 即：**跨工艺已隔离，但「同工艺多产品 / 多装置」会数据混训**，预测不分产品。

### 决策结论（2026-06-30）：走路线 A，否决路线 B
**模型的物理正确边界 = 共享同一套机理/设备/进料类别/字段字典的系统 = `process_code`。** 产品/牌号多数是同一机理在不同操作点的产物，差异由特征（原料性质 layer2 + 操作条件 layer3）决定 → **产品是模型的维度，不是模型的边界**。

路线 B（引擎键改 `${process_code}__${product}`）的长期硬伤：① 数据饥饿（工业样本稀缺，再拆 → 高级特征门控永不解锁）；② 模型爆炸（process×product×device 微型池，版本/OOD/MSPC 成倍）；③ 架构债（系统当前无「产品」一等实体——无 `product_defs`、任务无 `product_code`，B 需全栈引入新维度并与 process_code 轴长期并行）。**故否决 B。**

### 正确的三级演进阶梯（替代 A/B 二选一）
1. **第 1 级（现在 = A）**：声明「一工艺一模型」口径 + 工艺选择处 UI 提示。零/轻代码。
2. **第 2 级（产品差异确影响预测时）软隔离**：把「产品牌号/装置号」作为**类别特征**注入同一模型（数据不拆、可互借）。复用系统现有模式（`cluster_id`/`dq_flag_count`/`cycle_phase_hours` 同款特征注入）。→ 列入 V4.x 候选。
3. **第 3 级（机理级异质时）升格工艺**：进料化学/设备/机理确实不同的「产品」→ 给**不同 `process_code`**，复用现有久经测试的隔离，零新架构。

### 🔒 规范约束（须长期遵守）
> **真需对产品/装置做硬隔离的场景，不得新增 `product` 子键拆模型，而应将其升格为独立的 `process_code`。** 模型粒度永远 = process_code；产品/装置差异先用特征（第 2 级）消化，机理级异质才升格工艺（第 3 级）。此约束杜绝隔离轴二元化与数据碎片化。

### 第 2 级（软特征）落地提示词（V4.x 候选，需要时再开会话）
> 任务：为 Cogni-G ML 模型增加「产品牌号」**软特征列**（审查 P1-03 第 2 级，**不拆模型**）。先读 [docs/V4.0/修复交接-ML与导入与工艺隔离.md](docs/V4.0/修复交接-ML与导入与工艺隔离.md) P1-03 节。做法：在任务样本装配处（ipc/ml.ts buildSampleFromContext + historian-import-service confirmWindows/pairLabels）追加 `product_grade` 类别特征列，与 `cluster_id`/`dq_flag_count` 同款注入路径；Python `_extract_features_from_context` 已按 feature_cols 取值，无需改引擎键。完工跑 `npx electron test/run-tests.js` 全绿 + tsc 零错误。**严禁改 `_bundle_for` 引擎键引入 product 维度**（违反规范约束）。

---

## P2 / P3 修复要点（限期 / 改进）

### P2-01 公式回退假 SHAP
[ml/server.py:2929-2951](../../ml/server.py) 无模型回退路径：`_extract_predictions`(:3408 写死 `actual+(setpoint-actual)*0.3`)、`_compute_shap`(:3425 编造「设定值偏差/历史趋势/原料波动」)、`confidence_score=0.5 / trust_score=0.48` 写死。
**改**：回退路径 `top_features` 置 `[]`、`trust_score`/`confidence_score` 输出 `null`（让前端按 source='formula' 显示「无模型，结果仅供参考」），杜绝假归因被当真实展示。

### P2-02 导入中心无质量评分
[historian-import-service.ts](../../src/services/historian-import-service.ts) `importFile` 返回值（:409-420）仅有 `badRows`/`duplicateSamples`/`unmappedTags` 计数，无聚合质量分（`grep 质量/quality/score` 全无）。
**改**：在 importReport 增 `qualityScore`（如 `1 - (badRows + unmappedRows)/totalRows` 截断到 [0,1]）+ 前端 page-data-gateway.js 展示。注意：`data_quality.overall_score` 是**任务上下文**的（task-context-builder.ts:133），与导入中心无关，勿混。

### P2-03 ml_pool 空目标训练
[historian-import-service.ts:886-924](../../src/services/historian-import-service.ts) confirmWindows mode='ml_pool' 若无 labels，入池样本只有特征列无标签 → 训不出目标模型。
**改**：confirm 前若所选窗均无标签且未传 `extra.labels` → 前端弹警示「这些窗口无产品质量标签，仅入特征不会训练出预测目标，建议先做『化验时滞配对』补标签」。

### P3-01 删假端点
[ml/server.py:3468 `SimilarityEngine.find_similar`](../../ml/server.py)（hash 编造）、:3492 `AnomalyEngine.compute`（写死阈值）——渲染层无调用（UI 用 `findSimilarArchived` 真实 CBR）。建议删端点 + preload `findSimilarTasks` 暴露项。

### P3-02 死列
[database.ts:2687](../../src/main/database.ts) 加的 `historian_import_batches.process_code` 从不写入。要么在 `importFile` INSERT 时按样本字段唯一工艺回填，要么删列。

### P3-03 IPC 默认工艺
[ml-bridge-service.ts:431/440/519](../../src/services/ml-bridge-service.ts) drift/version/cluster 缺 processCode 时恒落 needle_coke（注释已自承）。监控页已用 `_mlCurrentProcessCode` 选择器规避，但 IPC 层无强校验。建议缺省时显式报错而非静默默认。

---

## 上线判断

- **未修 P1 → 阻断上线**（P1-01 安全红线 + P1-02 数据治理失真 + P1-03 口径未明）。
- 修完 3 个 P1 → **可上线**；P2 限期、P3 改进。
- 模块评级：ML 监控 A / 数据导入 B+ / 任务⇄ML A- / 工艺隔离 B。

## 完工检查清单（每项修复后）
- [ ] `npm run build` tsc 零错误
- [ ] `npx electron test/run-tests.js` 全绿（新增逻辑补 `section('S..')` 用例，见 §11 测试清单）
- [ ] 新增 UI 文案已 `t()` + 补 en.js（`npm run i18n:check` 0 缺失 0 空值）
- [ ] 在 [docs/V3.0/list.md](../V3.0/list.md) / [docs/V3.0/PLAN.md](../V3.0/PLAN.md) 追加完成记录
