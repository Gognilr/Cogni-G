# V4.0 修复任务清单 · ML / 数据导入 / 工艺隔离（已全完成）

> **来源**：[审查报告-ML与导入与工艺隔离.md](审查报告-ML与导入与工艺隔离.md)（2026-06-30 三轮代码审查）
> **方案**：[修复交接-ML与导入与工艺隔离.md](修复交接-ML与导入与工艺隔离.md)
> **说明**：本文件原为 `list.md` 内容，2026-06-30 拆分——`list.md` 现专放 V4.0 功能升级任务清单（A/B/C/D 20 项），本文件独立承载此前已完成的 9 项修复记录。
> **状态图例**：⬜ 待领 / 🔄 进行中 / ✅ 已完成 / ⏸ 待决策

---

## 进度总览

| ID | 缺陷 | 严重度 | 状态 | 落点 |
|----|------|--------|------|------|
| P1-02 | 「清除 ML 训练数据」死引用 | 🔴 P1 | ✅ | ipc/system.ts + page-settings.js |
| P1-01 | NULL 工艺任务静默用错模型 | 🔴 P1 | ✅ | external-model-call-service.ts |
| P1-03 | 同工艺内产品/装置混训 | 🟠 P1 | ✅ 已定路线A | 口径声明 + 规范约束 + UI 提示 |
| P2-01 | 公式回退假 SHAP + 写死置信度 | 🟡 P2 | ✅ | ml/server.py |
| P2-02 | 导入中心无数据质量评分 | 🟡 P2 | ✅ | historian-import-service.ts + page-data-gateway.js |
| P2-03 | ml_pool 无标签 → 空目标训练 | 🟡 P2 | ✅ | historian-import-service.ts + page-data-gateway.js |
| P3-01 | `/similar`、`/anomaly` 假端点 | 🟢 P3 | ✅ | server.py + ml.ts + bridge + preload |
| P3-02 | batches.process_code 死列 | 🟢 P3 | ✅ | historian-import-service.ts |
| P3-03 | drift/version/cluster 缺 pc 默认工艺 | 🟢 P3 | ✅ | page-ml-monitor.js |

> **全部 9 项已完成。** 最新回归（无 token 独立 dev ML 在线 + LLM 桩）：`npm run build` tsc 零错误 · `npx electron test/run-tests.js` **465 通过 / 0 失败 / 1 跳过**（新增 S63 离线 5 + S64 ML 在线 4 + S65 LLM 桩端到端 3；S55+S64+S65 共 12 例端到端已真实执行）· `npm run i18n:check` 字典缺失 0。

---

## 完成记录

### ✅ P1-02 「清除 ML 训练数据」死引用（2026-06-30）
**改动**：
- [src/main/ipc/system.ts](../../src/main/ipc/system.ts)：`sectionTableMap.ml_training` 由 `['ml_training_pool','ml_training_jobs','ml_models','ml_prediction_results']` 改为仅 `['ml_prediction_results']`（前三表不存在，DELETE 静默失败）；清库后若勾选 ml_training，逐工艺 `mlBridgeService.clearMLData(pc)`（工艺取 `graphRepository.listProcesses()` + 默认 needle_coke），清真实 Python 文件池（data_pool.json / 模型 / OOD / MSPC / 快照）；ML 离线时返回 `mlPoolWarning` 非阻断。
- [src/renderer/pages/page-settings.js:1483](../../src/renderer/pages/page-settings.js)：清库回调展示 `mlPoolWarning` 警告 toast。
**验证**：tsc 零错误；`npx electron test/run-tests.js` 447/0/3 全绿。
**遗留**：`mlPoolWarning` 为后端动态中文串（showToast 直传），EN 模式显示中文——边缘管理员告警，暂不入 en.js。

### ✅ P1-01 NULL 工艺任务静默用错模型（2026-06-30）
**改动**：
- [src/services/external-model-call-service.ts:282](../../src/services/external-model-call-service.ts)：`mlBridgeService.predict` 前加安全门——`task.process_code` 为空（null/空串）时**不调 ML 预测**，`mlPrediction=null` 走既有降级路径（规则/LLM 不受影响），并写审计 `ML_PREDICT_SKIPPED_NO_PROCESS`。杜绝 `processCodeForTask` 返回 undefined → Python 落默认工艺(needle_coke)的静默模型误用。
**验证**：tsc 零错误；测试 447/0/3 全绿。
**遗留**：用户侧引导文案仅落在审计日志 + firstRuleResult.summary，决策中心可见的醒目提示可作为 P2 微改进（非阻断）。
**建议补测**（登记，未写）：建 process_code=NULL 任务跑分析 → 断言无 needle_coke 的 ml_prediction_results 落库。

### ✅ P2-01 公式回退假 SHAP + 写死置信度（2026-06-30）
- [ml/server.py PredictionEngine.predict 公式回退](../../ml/server.py)：无训练模型时 ① `top_features` 一律置空（不再编造「设定值偏差/历史趋势/原料波动」）；② `confidence_score`/`trust_score`/`breakdown` 输出 `null`（旧值 0.5/0.48 写死）；新增 `no_model_note`。前端按 `source='formula'` 显示"结果仅供参考"。

### ✅ P2-02 导入中心数据质量评分（2026-06-30）
- [historian-import-service.ts importFile](../../src/services/historian-import-service.ts)：ImportReport 新增 `qualityScore`（= 映射覆盖率 × 行有效率）+ `qualityBreakdown{mappingCoverage,rowValidity}`。
- [page-data-gateway.js:326](../../src/renderer/pages/page-data-gateway.js)：导入完成卡展示"数据质量分"色块（≥90% 绿 / ≥70% 橙 / 否则红）+ 分量 tooltip。i18n：数据质量分/映射覆盖率/行有效率 入 en.js。

### ✅ P2-03 ml_pool 无标签空目标训练警示（2026-06-30）
- [historian-import-service.ts confirmWindows](../../src/services/historian-import-service.ts)：ml_pool 确认时检测窗口与 extra.labels 是否含产品/中间产物标签字段；无标签 → 返回 `warning`。
- [page-data-gateway.js:823](../../src/renderer/pages/page-data-gateway.js)：确认后弹 warning toast 引导先做化验时滞配对。

### ✅ P3-01 删除 `/similar`、`/anomaly` 假数据端点（2026-06-30）
- [ml/server.py](../../ml/server.py)：删 `SimilarityEngine`（hash 编造相似度）+ `AnomalyEngine`（写死阈值 ±10）类、模块级实例、do_POST 两路由分支、启动 banner 文本。
- [ipc/ml.ts:109](../../src/main/ipc/ml.ts) 删 `ml:findSimilarTasks` handler；[ml-bridge-service.ts](../../src/services/ml-bridge-service.ts) 删 `findSimilarTasks`/`computeAnomaly`；[preload.ts:359](../../src/main/preload.ts) 删暴露项。相似案例统一走真实 CBR `findSimilarArchived`。

### ✅ P3-02 批次 process_code 死列回填（2026-06-30）
- [historian-import-service.ts importFile](../../src/services/historian-import-service.ts)：建批次时据已映射样本字段所属工艺（fieldProcessMap）回填 `process_code`——唯一非空工艺 → 落定；跨工艺/全未分类 → NULL。批次表 process_code 不再恒空。

### ✅ P3-03 监控页工艺选择器静默默认工艺（2026-06-30）
- [page-ml-monitor.js mlPopulateProcessSelect](../../src/renderer/pages/page-ml-monitor.js)：当部署无 needle_coke 工艺却默认落「默认(needle_coke)」空项时，自动选中首个真实工艺并触发切换，杜绝静默错工艺/空池误读。含 needle_coke 的部署行为不变。

### ✅ P1-03 路线 A 配套 UI 提示（2026-06-30）
- [page-ml-monitor.js _buildSchemaTabHtml](../../src/renderer/pages/page-ml-monitor.js)：工艺选择器下方加"一工艺一模型"口径提示。i18n 入 en.js。

---

## 修复建议（按层）· 落地对照

> 审查报告第 10 节"修复建议(按层)"逐条落地情况。

| 层 | 建议 | 落地 | 状态 |
|----|------|------|------|
| 数据库层 | 删/写 `historian_import_batches.process_code` 死列 | importFile 回填写入（P3-02） | ✅ |
| 后端层 | predict 前校验 task.process_code 非空，空则阻断 ML | external-model-call-service 安全门（P1-01） | ✅ |
| IPC 层 | clearDatabase 接真实文件池清理 | system.ts clearMLData(pc)（P1-02） | ✅ |
| IPC 层 | drift/version/cluster 缺 processCode 显式处理 | 监控页自动选真实工艺（P3-03） | ✅ |
| Python ML 层 | 公式回退置空 top_features / trust 输出 null | server.py（P2-01） | ✅ |
| Python ML 层 | 删假数据端点 /similar /anomaly | server.py（P3-01） | ✅ |
| 前端层 | ml_pool 无标签警示 | page-data-gateway warning（P2-03） | ✅ |
| 前端层 | 导入报告补质量分 | page-data-gateway 质量分色块（P2-02） | ✅ |
| 工艺隔离层 | 明确"模型粒度=process_code"口径 + 异质升格工艺 | 规范约束 + UI 提示（P1-03 路线 A） | ✅ |

---

## ✅ P1-03 决策结论（2026-06-30，同工艺内产品/装置混训）

**已定：走路线 A（一工艺一模型），否决路线 B（按 `${pc}__${product}` 硬拆模型）。**

### 决策依据（根源层级正确性）
模型的物理正确边界是"共享同一套机理/设备/进料类别/字段字典"的系统 = `process_code`；产品/牌号在多数化工场景是同一机理在不同操作点的产物，差异由原料性质(layer2)+ 操作条件(layer3)等**模型输入特征**决定。故：
> **产品不是模型的边界，产品是模型的一个维度。**

路线 B 的长期硬伤：① 数据饥饿（工业样本稀缺，再按 product×device 拆 → 高级特征门控永不解锁，违背"同机理数据越多越好"）；② 模型爆炸（process×product×device 海量微型池，各自版本/快照/OOD/MSPC 成倍）；③ 架构债（系统当前**无"产品"一等实体**——无 `product_defs` 表、任务无 `product_code`，B 需全栈引入新维度，与已稳定的 process_code 轴长期并行）。

### 正确的三级演进阶梯（替代"A vs B 二选一"）
- **第 1 级（现在，= 路线 A）**：声明"一工艺一模型"口径 + 工艺选择处 UI 提示。零/轻代码。
- **第 2 级（产品差异确影响预测时）软隔离**：把"产品牌号/装置号"作为**类别特征**喂进同一模型（数据不拆、可互借）。系统已用此模式：`cluster_id`(ADV-4)/`dq_flag_count`/`cycle_phase_hours` 均如此注入 → 加 `product_grade` 特征是自然延伸。列入 **V4.x 候选**。
- **第 3 级（机理级异质时）升格工艺**：若两"产品"进料化学/设备/机理确实不同（如同装置区既产针状焦又产海绵焦），它们**本就是不同工艺路线 → 给不同 `process_code`**，复用现有久经测试的隔离，零新架构。

> 关键约束（已写入修复交接文档规范节）：**真需硬隔离的场景，不加 product 子键，而是升格为独立 process_code。**

### 落地动作
- [x] 口径决策记录（本节）
- [ ] 工艺选择处 UI 提示"同一工艺的数据共训一个模型"（轻改，可随 P2 批次做）
- [ ] V4.x 候选登记：product_grade 软特征列（第 2 级）
- [x] 规范约束写入 [修复交接-ML与导入与工艺隔离.md](修复交接-ML与导入与工艺隔离.md) P1-03 节

---

## 必须补充的测试用例（审查报告第 11 节，逐条落地）

> 已写入 `test/run-tests.js`：**S63**（5 例离线）+ **S64**（4 例 ML 在线）+ **S65**（3 例 LLM 桩端到端）。
> 配套：`test/llm-stub-server.js`（确定性 LLM 桩，OpenAI 兼容 SSE，仅测试用、不进生产）。
> 最终回归（无 token 独立 dev ML 在线 + LLM 桩）：**465 通过 / 0 失败 / 1 跳过**——S55(5)+S64(4)+S65(3) 共 12 例端到端**已真实执行通过**。

| # | 用例 | 关联 | 落地 | 状态 |
|---|------|------|------|------|
| 1 | NULL 工艺路由 → 不落 needle_coke + 写守门审计 | P1-01 | **S65-2**（callExternalModel + 桩 E2E） | ✅ |
| 2 | 跨工艺 importSubgraph 阻断 | 隔离 | S62 邻域覆盖 process_code 隔离 | ✅ 既有 |
| 3 | 清库真清池 clearData(pc) sample_count 归零 | P1-02 | **S64-1** | ✅ |
| 4 | 稳态→样本→训练贯通 | 导入闭环 | **S64-2** | ✅ |
| 5 | 时滞配对两工艺不串味 | 隔离 | S62 字段分桶 + S64-2/3 | ✅ |
| 6 | 反馈回流 sample_weight 进样本 | 飞轮 | **S65-1**（权重写入 + 进可训练集 + 特征/标签可构建） | ✅ |
| 7 | 可信度回写 / 链路联通（桩→建议落库） | 联动 | **S65-3**（桩 SSE→图谱建议落库）；confidence 数值回写需训练模型对齐任务，代码已验 | ◐ 链路✅，数值回写集成态 |
| 8 | 公式回退不输出假 SHAP top_features | P2-01 | **S63-5 + S64-4** | ✅ |
| + | 导入批次工艺回填 | P3-02 | **S63-1** | ✅ |
| + | 数据质量分（满分 + 拉低两态） | P2-02 | **S63-2 / S63-3** | ✅ |
| + | 假端点删除（bridge + server.py） | P3-01 | **S63-4 / S63-5** | ✅ |
| + | ml_pool 无标签 → warning（运行时） | P2-03 | **S64-3** | ✅ |

> **运行 ML 在线 / LLM 桩测试的方法**：S55/S64/S65 需连**无 token 的独立 dev ML**（App 内嵌 ML 带随机 token，测试进程无法鉴权）；S65 的 LLM 桩在测试内自启（`test/llm-stub-server.js`，18901）。流程：① 退出 App 释放 17765；② `ML_AUTH_TOKEN="" ML_PORT=17765 ml/.venv/Scripts/python.exe ml/server.py`；③ `npx electron test/run-tests.js`。测试用合成工艺码（S64_*/p6iso_*/S65_FB），跑完自动 clearMLData；如残留空目录可删 `ml/models/{S64_*,p6iso_*,S65_FB}`。
>
> **剩余 ◐（#7 数值回写）**：S65-3 已验证「桩→callExternalModel→图谱建议落库」全链路联通；其中 ML confidence 数值回写需「为任务工艺训练好特征对齐的模型」，fixture 较重，代码路径（bulkUpdateConfidenceScore/TrustScore）已审读验证，留作集成测试环境补全。
