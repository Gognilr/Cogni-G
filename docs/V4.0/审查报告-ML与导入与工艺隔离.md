# 代码审查报告 · ML 服务监控中心 / 数据导入中心 / 任务中心⇄ML / 工艺隔离

> **审查日期**：2026-06-30
> **审查依据**：[docs/V4.0/审查.txt](审查.txt)（资深工业软件代码审查，分三轮）
> **审查方式**：基于真实源码，每条结论附文件/函数/行号/表名证据；已排除 `ml/.venv`、`ml/dist`、`dist` 等依赖与产物。
> **配套文档**：修复方案见 [修复交接-ML与导入与工艺隔离.md](修复交接-ML与导入与工艺隔离.md)；修复进度见 [list.md](list.md)。
>
> **🟢 修复落地状态（2026-06-30 更新）**：本报告 Bug 清单 9 项**已全部修复/决策**（P1×3 + P2×3 + P3×3）。回归 `npm run build` tsc 零错误 · `npx electron test/run-tests.js` **465 通过 / 0 失败 / 1 跳过**（新增 S63 离线 5 + S64 ML 在线 4 + S65 LLM 桩端到端 3；S55+S64+S65 共 12 例端到端已真实执行通过；配套 `test/llm-stub-server.js` 确定性 LLM 桩，仅测试用）· `npm run i18n:check` 字典缺失 0。原"未修 P1 → 阻断上线"已解除，详见 [list.md](list.md)。

---

## 总体结论

| 模块 | 评级 | 一句话 |
|------|------|--------|
| ML 服务监控中心 | **A** | 训练/预测/SHAP/OOD/MSPC/Conformal/反推全为真实 sklearn/xgboost/shap 实现，无假数据混入主路径 |
| 数据导入中心 | **B+** | 导入→映射→稳态→样本生成真实闭环；短板：无数据质量评分 |
| 任务中心⇄ML 交互 | **A-** | 真正调用 ML，结果真实参与拦截/路由/可信度/复核/快照；执行反馈真实回流训练 |
| 工艺组态隔离 | **B** | 引擎/训练/稳态/CBR/全局规则多处正确隔离；扣分：模型仅工艺粒度（无产品/装置子键）+ NULL 工艺回退默认模型 |

**上线判断**：核心能力真实可用、整体工程质量高，但**需修复 3 个 P1 后方可上线**（详见 Bug 清单）。

---

## 已审查文件清单

| 文件 | 行数 | 内容 |
|------|------|------|
| ml/server.py | 4903 | HTTP 服务 + TrainingEngine/PredictionEngine/ReverseInferenceEngine/Similarity/Anomaly/DAG/RAG |
| src/services/ml-bridge-service.ts | 625 | 主进程→ML HTTP 桥，工艺路由 |
| src/main/ipc/ml.ts | 1477 | 46 个 `ml:*` IPC handler |
| src/main/bootstrap.ts | — | ML 服务进程 spawn/kill/token 注入 |
| src/renderer/pages/page-ml-monitor.js | 4162 | ML 监控前端 |
| src/services/historian-import-service.ts | 1641 | 导入/映射/稳态/样本/时滞配对 |
| src/main/ipc/historian.ts | 397 | 28 个 `historian:*` IPC handler |
| src/renderer/pages/page-data-gateway.js | — | 数据导入中心前端 |
| src/services/external-model-call-service.ts | 3254 | 三轨闭环编排 |
| src/services/task-context-builder.ts | 1185 | 六层包 + 数据质量 |
| src/services/rule-engine-service.ts | 552 | 两道拦截 + 全局元规则 |
| src/main/ipc/process.ts | — | importSubgraph（1任务=1工艺） |

---

## 第一轮 · ML 服务监控中心

### 真实性核验（A）
- **进程生命周期**：`bootstrap.ts` 真实 spawn/kill + `ML_AUTH_TOKEN` / `X-ML-Token` 鉴权；`ml:restart` 真重启 + 60×500ms 就绪轮询。
- **训练**：`_train_worker`（server.py:1602）XGBoost + 分位数子模型(q10/q90) + Conformal 校准 + StandardScaler + 超参搜索 + 单调约束 + 灰箱基线 + 链式多目标。
- **OOD**：IsolationForest 随主模型拟合（:2198）+ score_samples 阈值分类（:1501）。
- **MSPC**：`_mspc_fit`（:170）PCA T²/SPE 控制限 + 超限贡献图。
- **SHAP**：`_compute_real_shap`（:3295）shap.TreeExplainer 真实计算；GPR 用 permutation importance。
- **可信度/TrustScore**：`_compute_confidence_score`(:3033) + `_compute_trust_score_5d`(:3184) 加权几何平均，真实由 OOD/区间/SHAP/物理/反馈密度算出。
- **不确定性分解、PSI、DAG(PC算法)、BBN(Laplace)、反推(差分进化+SLSQP)、版本快照、预测-实绩看板(coverage/MAE join)**：全部真实。
- **反馈飞轮**：`ml:trainFromArchived`（ml.ts:334）双数据源（归档 + 活跃反馈完成任务），`sample_weight` 真实取自 `execution_feedbacks`，按 process_code 分组训练。

### 问题
- **P1-02**：「清除 ML 训练数据」映射到 `ml_training_pool`/`ml_training_jobs`/`ml_models` 三张**不存在的表**（system.ts:467），真实训练池是 Python 文件 `ml/models/<pc>/data_pool.json`，清不掉。
- **P2-01**：无模型公式回退路径（server.py:2929）返回**编造 SHAP**（设定值偏差/历史趋势/原料波动）+ 写死 `confidence=0.5/trust=0.48`，有 `source='formula'` 标注但假归因可能被当真实展示。
- **P3-01**：`/similar`（hash 编造相似度）、`/anomaly`（写死阈值）为假数据端点，**渲染层无调用**（UI 用真实 CBR `findSimilarArchived`），死代码。
> 审查清单假设的 `ml_models`/`ml_training_samples`/`model_retrain_records`/`feedback_sample_grades` 四表——**源码未发现**，模型与样本均文件持久化，样本分层落 `execution_feedbacks.sample_class/sample_weight`。

---

## 第二轮 · 数据导入中心

### 真实性核验（B+）
- **导入**：`importFile`（:294）SHA256 文件级防重 + 宽/长表双布局 + tag→field_code 映射(scale/offset) + 坏行归因 + `INSERT OR IGNORE` 行级幂等（UNIQUE(field_code,sampled_at)）。
- **未映射处理**：暂存 `historian_unmapped_rows` + `reprocessUnmapped` 补录回灌 + 稳态识别前自动回灌（:571）。
- **稳态窗识别**：`detectSteadyWindows`（:560）**真实算法**——用 `is_steady_key` 字段（为空阻断），线性回归斜率 + std 对 MAD 稳健尺度判稳，双指针扫描 + 窗合并 + 失败归因诊断；**按 field_dictionary.process_code 分桶**，防跨工艺字段串入同一窗（:725）。
- **稳态→ML 样本**：`confirmWindows` ml_pool（:886）窗 stats(mean + `{field}__std`)→ `splitSampleByProcess` 分桶 → `trainFromSamples(pc)`。
- **时滞配对**：`pairLabelsWithFeatures`（:973）化验值（产品/中间产物，带 `lag_minutes`）按 `t_feat = sampled_at − lag·60000` 找覆盖稳态窗 → 特征+标签完整样本，`label_pairings` 幂等。
- **导入→任务**：稳态窗建 draft 任务（单工艺落 process_code）+ 越限重放 `createViolationTask`。

### 问题
- **P2-02**：导入中心**无数据质量评分**（grep 质量/quality/score 全无），仅 badRows/dup/unmapped 计数。`data_quality.overall_score` 属任务上下文构建器（task-context-builder.ts:133），与导入中心无关。
- **P3-02**：`historian_import_batches.process_code` 列（迁移 database.ts:2687）**从不写入**，死列；工艺隔离实际完全靠 field 级 `field_dictionary.process_code`。
- **P3-03（升 P2-03）**：ml_pool 无标签确认 → 入池只有特征列无标签 → 训不出目标模型（"导入成功但训练样本为空"可达工况），无前端提示。

### 隔离小结
位号**未直接绑定装置/工段/设备/节点**，只绑 field_code；工艺归属一律经 `field_code → field_dictionary.process_code` 间接派生，但稳态与入池两处**已正确分桶**。

---

## 第三轮 · 任务中心⇄ML⇄导入联动 + 全程工艺隔离

### 任务中心调用 ML 数据流（逐行核实）
```
深度分析 → mlBridgeService.predict({task_id, contextPackage})    [ext-call:283]
   ↳ processCodeForTask = analysis_tasks.process_code            [bridge:111]
   ↳ Python 按工艺路由独立模型束 → 落库 ml_prediction_results
 → checkMLOutput 第一道拦截(预测值 vs safe_range)               [ext-call:289]
 → evaluateGlobalConstraints(燃爆/能量,按子图 process_code 隔离) [rule:311/387]
 → 取 trust/confidence/ood → GD-3 hybrid 路由升级               [ext-call:338]
 → LLM 外发(脱敏/明文) → 还原 → checkRestoredRecommendations 第二道拦截
 → 回写 confidence_score / trust_score+breakdown 到 recommendations [ext-call:1118]
 → recommendationVerifier 反事实复算(predictEphemeral)→ verdict  [ext-call:1135]
 → SHAP 一致性 + P2-4 四分量聚合最终置信度                       [ext-call:1156]
 → decision_snapshots(ml_model_version/ood_status/confidence)
执行反馈 → execution_feedbacks.sample_weight → trainFromArchived 回流训练
```
**结论**：任务中心**真正调用 ML**，结果**真实参与**拦截/路由/可信度/复核/快照；执行反馈**真实回流**训练。

### ML 能力 × 任务中心接入矩阵
| 能力 | 被任务中心消费 | 接入点 |
|------|---------------|--------|
| 预测 / OOD / confidence / TrustScore / SHAP | ✅ | ext-call 主链路 |
| MSPC | ✅ 间接（进 data_quality） | task-context-builder:769 |
| 反事实复算 | ✅ | ext-call:1135 |
| 反推/Pareto | ⚠ 半接入（决策中心独立触发） | — |
| DAG/BBN | ⚠ 旁路（专家驳回→CPT） | ml.ts:253 |
| 漂移/版本/分群 | ❌ 仅监控页 | — |

### 工艺隔离审查表（全局）
| 审查项 | 结论 |
|--------|------|
| 字段绑定图谱节点 | ⚠ 间接（cp_graph_node_metrics.field_code） |
| 位号绑定装置/工段/设备/节点 | ❌ 仅绑 field_code |
| 历史样本带工艺标识 | ❌ 隐式（靠 field_code 全局唯一） |
| 稳态窗按工艺识别 | ✅ |
| 训练样本按工艺隔离 | ✅ |
| 模型绑任务类型/产品/装置/工段/工艺路线 | ⚠ **仅绑工艺** |
| 任务调用按工艺选模型 | ✅（NULL→默认工艺缺口） |
| 不同工艺混训 | ✅ 已隔离 |
| 不同产品/装置混训 | 🔴 **同工艺内混训** |
| 同名位号/字段跨工艺误用 | ✅ 已防（field_code 全局唯一 + `pc__` 命名空间 + tag_name UNIQUE） |
| 任务调用错误模型风险 | 🔴 **存在**（NULL process_code 静默落 needle_coke） |

---

## Bug 清单（三轮汇总）

**P0**：未发现致崩溃/数据损坏的 P0 缺陷。

**P1（上线前必须修复）**
- 🔴 **P1-01** NULL `process_code` 任务静默调用默认工艺(needle_coke)模型 → 模型误用安全红线。
- 🔴 **P1-02** 「清除 ML 训练数据」死引用，真实文件池清不掉。
- 🟠 **P1-03** 同工艺内不同产品/装置无子隔离混训 → 须明确产品口径或补子键。

**P2（限期修复）**
- 🟡 **P2-01** 无模型公式回退返回编造 SHAP + 写死置信度。
- 🟡 **P2-02** 导入中心无数据质量评分。
- 🟡 **P2-03** ml_pool 无标签 → 空目标训练，无提示。

**P3（改进）**
- 🟢 **P3-01** `/similar`、`/anomaly` 假数据端点已弃用未调用。
- 🟢 **P3-02** `historian_import_batches.process_code` 死列。
- 🟢 **P3-03** drift/version/cluster IPC 缺 processCode 静默默认工艺。

---

## 修复建议（按层）
- **数据库层**：删/写 `historian_import_batches.process_code` 死列。
- **后端层**：predict 前校验 task.process_code 非空，空则阻断 ML（P1-01）。
- **IPC 层**：clearDatabase 接真实文件池清理（P1-02）；drift/version/cluster 缺 processCode 显式报错（P3-03）。
- **Python ML 层**：公式回退置空 top_features / trust 输出 null（P2-01）。
- **前端层**：ml_pool 无标签警示（P2-03）；导入报告补质量分（P2-02）。
- **工艺隔离层**：明确"模型粒度=process_code"口径；如需产品/装置子隔离，引擎束键改 `${process_code}__${product}`（P1-03）。

## 必须补充的测试用例
1. NULL 工艺路由：建 process_code=NULL 任务 predict → 断言不落 needle_coke。
2. 跨工艺阻断：importSubgraph 选跨工艺节点 → 断言阻断（已有 S62 邻域）。
3. 清库真清池：clearData(pc) 后 train_status.sample_count 归零。
4. 稳态→样本→训练贯通。
5. 时滞配对工艺隔离（两工艺各 label 字段不串味）。
6. 反馈回流 sample_weight 进样本。
7. 可信度回写 recommendations.confidence_score/trust_score 非空。
8. 公式回退不输出假 SHAP top_features（修复后）。

## 最终上线判断
- **未修 P1 → 阻断上线**。
- 修完 3 个 P1 → **可上线**；P2 限期、P3 改进。
- 评级：ML 监控 A / 数据导入 B+ / 任务⇄ML A- / 工艺隔离 B。
