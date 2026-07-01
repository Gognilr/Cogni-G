# 化工工艺智能决策系统 - 完整项目记忆

> 本文档汇总从项目启动到当前修复完成的全部工作记忆，供 Cowork 模式接续开发使用。

---

## 一、项目基本信息

**项目名称**：工厂工艺智能决策系统（ChemDecision Platform / 工知策）
**项目性质**：化工生产场景的单机版智能分析桌面应用
**技术栈**：
- 桌面框架：Electron + Node.js 18+
- 主进程：TypeScript（严格模式）
- 前端渲染：Vanilla JavaScript + HTML/CSS（无前端框架）
- 数据库：SQLite（better-sqlite3）
- ML 服务：Python 3.10+ + Flask + XGBoost + SHAP（当前为桩实现）
- 加密：Electron safeStorage API（AES-256-GCM）

**核心定位**：通过本地 ML 模型 + 规则引擎 + 大模型三轨闭环，在保证数据脱敏的前提下，辅助化工工艺决策，所有建议人工确认，**系统不直接下发控制指令**。

---

## 二、五种任务类型与已知→求解结构

| 任务类型 | 已知条件 | 求解目标 | 必填项 |
|---|---|---|---|
| **target_achievement** 目标达成 | 原料 + 工艺参数 | → 预测产品质量 | 原料★ 工艺★ 成品目标★ |
| **current_optimization** 当前优化 | 工艺参数（含偏差） | → 给出调整建议 | 工艺★（重点偏差）工况事件★ |
| **raw_material_reverse** 原料反推 | 目标产品质量 + 固定工艺 | → 推算原料品质 | 工艺★ 成品目标★（原料填采购约束，品质由AI推算） |
| **process_reverse** 工艺反推 | 原料 + 目标产品质量 | → 推算工艺参数 | 原料★ 成品目标★ |
| **review_diagnosis** 复盘诊断 | 完整生产过程数据 | → 根因+经验 | 工艺★ 成品★ 中间检测★ 工况事件★ |

★ = 必填项。**关键认知**：原料反推任务中，原料的品质指标是 AI 输出结果，不是用户输入。

---

## 三、核心架构：三轨闭环

```
原始生产数据
    ↓
【TaskContextBuilder】构建六层数据包
    ↓
【DesensitizationPipeline】四级脱敏（P0屏蔽/P1偏差率/P2仿射变换/P3代号化）
    ↓
【MLBridgeService】定量预测（XGBoost + SHAP）  ← 轨道1
    ↓
【RuleEngineService】第一道拦截（硬/软约束校验）  ← 轨道2
    ↓
【ExternalModelCallService】渲染Prompt → 大模型调用
    ↓
【DesensitizationPipeline.restore()】逆向还原
    ↓
【RuleEngineService】第二道拦截（还原后再校验）  ← 轨道2
    ↓
【RecommendationRepository】保存建议
    ↓
【ExpertDecision】专家采纳/驳回 → 反馈 → 复盘 → 归档
```

**三轨职责**：
- **ML（算得准）**：免疫脱敏，输出数值预测和 SHAP 贡献度
- **规则引擎（守得住）**：硬约束/软约束两次拦截
- **大模型（说得明）**：逻辑解释、根因分析、调整建议

---

## 四、六层数据模型

| 层 | 内容 | 对应表 | 脱敏级别 |
|---|---|---|---|
| L1 静态基础 | 装置编码、设计参数 | task_device_areas + device_area_templates | P3直传 |
| L2 原料进料 | 原料指标、批次、供应商 | task_raw_materials + task_raw_material_metric_values | P2仿射 |
| L3 工艺动态 | SV/PV/MV、σ、CPK、过程状态 | task_process_metric_values | P2仿射 |
| L4 中间检测 | 转化率、中间体纯度 | task_stage_result_values | P1偏差率 |
| L5 成品质量 | 产品指标目标/预测/实测 | task_product_result_values | P1偏差率 |
| L6 约束边界 | 安全上下限、硬/软约束 | process_metric_definitions | P3直传 |

**补充数据块**：
- 工况事件 `task_process_events`（开停车/检修/报警等）
- 数据质量标记 `task_data_quality_flags`（缺失/异常/估算）
- 时间滞后配置 `quality_lag_configs`

---

## 五、四级脱敏方案

| 级别 | 处理方式 | 逆向公式 | 适用字段 |
|---|---|---|---|
| **P0 屏蔽** | 替换为`[已屏蔽]` | 不需还原 | 催化剂配方等核心机密 |
| **P1 偏差率** | `较目标偏低3.2%` | `actual = target × (1 + rate)` | 关键质量指标 |
| **P2 仿射变换** | `x' = a·x + b + ε` | `x = (x' - ε - b) / a` | 温度/压力等工艺参数 |
| **P3 代号化** | `R-101 → Unit-A` | 查映射字典 | 设备位号/原料名称 |

**关键约定**：大模型输出 JSON 必须包含 `field_code`，系统据此查 `task_field_mappings` 表执行还原。

---

## 六、任务状态机（12 个状态）

```
draft → ready_for_review → calling_model → result_generated
                              ↓
                          analysis_failed → calling_model (重试)
                          
result_generated → awaiting_expert_decision → decision_finalized
                                                  ↓
                                       awaiting_feedback → feedback_completed
                                                              ↓
                                                          reviewing → review_completed → archived
```

**用户感知合并为 5 个阶段**：数据录入 → 脱敏审查 → 模型分析 → 专家决策 → 归档复盘

---

## 七、源码结构

```
chem-decision/
├── src/
│   ├── main/
│   │   ├── database.ts          # SQLite初始化，createAllTables + migrateOldTables
│   │   ├── index.ts             # Electron主进程，IPC注册（约160+个handle）
│   │   └── preload.ts           # contextBridge暴露window.api
│   ├── repositories/
│   │   ├── task-repository.ts        # 任务CRUD
│   │   ├── process-repository.ts     # 工艺数据CRUD + 模板查询 + saveTaskDataAtomic
│   │   ├── audit-repository.ts       # 脱敏映射 + 审计日志 + clearTaskFieldMappings
│   │   ├── recommendation-repository.ts
│   │   ├── rule-repository.ts
│   │   ├── prompt-template-repository.ts
│   │   └── settings-repository.ts    # 系统设置 + 模型配置（API Key加密）
│   ├── services/
│   │   ├── task-context-builder.ts        # 六层数据包构建
│   │   ├── desensitization-pipeline.ts    # 四级脱敏（含逆向还原）
│   │   ├── desensitization-service.ts     # 旧版脱敏（保留兼容）
│   │   ├── external-model-call-service.ts # 完整模型调用链
│   │   ├── multi-model-dispatch-service.ts # 并行多模型分发
│   │   ├── rule-engine-service.ts          # 两道规则拦截
│   │   ├── ml-bridge-service.ts            # HTTP调用Python ML服务
│   │   ├── model-config-service.ts         # 模型提供商配置
│   │   ├── prompt-rendering-service.ts     # Prompt模板渲染
│   │   ├── task-state-machine.ts           # 状态机 + 数据完整性校验
│   │   ├── closed-loop-service.ts          # 偏差摘要/经验生成
│   │   ├── cdp-export-service.ts           # CDP离线文件导出/导入
│   │   ├── offline-update-service.ts       # 离线升级
│   │   ├── backup-service.ts               # 数据备份
│   │   ├── seed-data.ts                    # 初始数据
│   │   └── v2-protocol-adapter.ts          # 大模型协议适配（含JSON容错解析）
│   ├── renderer/
│   │   ├── app.js              # 前端主文件（约3438行）
│   │   ├── index.html
│   │   └── styles.css
│   └── shared/
│       ├── types/              # TypeScript类型定义
│       └── enums/              # 枚举（TaskType/TaskStatus/ConfidentialityLevel等）
├── ml/
│   ├── server.py               # Python ML服务（当前为桩实现）
│   ├── requirements.txt        # xgboost shap flask scikit-learn pandas
│   └── start.bat
├── package.json
└── tsconfig.json
```

---

## 八、已交付文档清单

所有文档都在 `/mnt/user-data/outputs/`：

1. **化工智能决策系统-完整改造提示词.docx** — 第一版完整设计提示词
2. **化工智能决策系统-最终融合方案.docx** — 融合三模型建议的最终方案
3. **化工智能决策系统-源码改造衔接提示词.docx** — 给执行模型的衔接指南
4. **补充开发需求提示词-脱敏还原+多模型+离线升级.docx** — 脱敏逆向 + 4套Prompt模板 + 离线导出 + 升级
5. **化工生产历史数据录入模板.xlsx** — 七工作表的历史数据录入模板
6. **ChemDecision-设计书与说明书.docx** — 技术设计书 + 用户操作说明书
7. **任务流程设计vs实现对照分析.docx** — 13节点流程对照
8. **前端问题诊断与改造方案.docx** — 13个具体问题的修复方案
9. **源码诊断与改造提示词.docx** — 源码全面诊断 + 10项改造说明
10. **深度审视报告.docx** — 资深架构师视角的问题清单（3严重+8高+6中+5低）
11. **修复变更说明.md** — 本次修复的完整变更记录
12. **chemical-decision-source.zip** — 完整修复后的源码（不含node_modules）
13. **fixed-files-only.zip** — 仅修改过的14个文件
14. **app.js** — 已修改的前端文件单独输出
15. **xxxxxx-fixed.zip** — 早期前端修改后的源码包

---

## 九、本次修复完成的问题（在 chemical-decision-source.zip 中）

### 🔴 严重级（3/3 全部修复）

| # | 问题 | 修复文件 | 修复方式 |
|---|---|---|---|
| 1.1 | 仿射变换缓存跨任务污染 | desensitization-pipeline.ts | desensitize() 入口 `affineParamsCache.clear()` |
| 1.2 | 映射表重复插入暴涨 | audit-repository.ts + desensitization-pipeline.ts | 新增 `clearTaskFieldMappings(taskId, externalCallId?)`，desensitize 入口先清理 |
| 1.3 | API Key 字段名误导（明文存储） | settings-repository.ts + model-config-service.ts | Electron safeStorage 加密，`enc:` 前缀区分新旧格式 |

### 🟠 高优先级（7/8 修复，剩 2.3 Python ML 真实模型）

| # | 问题 | 修复文件 | 修复方式 |
|---|---|---|---|
| 2.1 | 多模型分发映射表保障 | multi-model-dispatch-service.ts | dispatch 入口检查映射表，缺失时补脱敏 |
| 2.2 | ML 预测值坐标系不匹配规则校验 | external-model-call-service.ts | 新增 `restoreMLPredictions()`，规则校验前反变换 |
| 2.3 | **Python ML 是桩实现** | ml/server.py | **未修复**：需独立工程化训练真实XGBoost+SHAP模型 |
| 2.4 | process_state 脱敏过弱 | desensitization-pipeline.ts | 新增 `desensitizeProcessStateText()`：多格式设备编号+数值脱敏+敏感词词典 |
| 2.5 | 任务删除外键级联未处理 | task-repository.ts | deleteTask 改事务，显式删除17张子表 |
| 2.6 | 任务克隆字段冲突 | task-repository.ts | cloneTask 加注释明确字段重置规则 |
| 2.7 | 提交前缺数据完整性校验 | task-state-machine.ts | transition 到 ready_for_review 时调用 `validateTaskForSubmission`，按任务类型校验 |
| 2.8 | saveTaskData 缺事务保护 | process-repository.ts + main/index.ts | 新增 `saveTaskDataAtomic` 方法 + IPC |

### 🔵 中优先级（4/6 修复）

| # | 问题 | 修复文件 | 状态 |
|---|---|---|---|
| 3.1 | HTTP 重试机制 | external-model-call-service.ts | **未修复** |
| 3.2 | ML 健康检查 + 超时优化 | ml-bridge-service.ts + ml/server.py | ✅ 30秒缓存+POST /health |
| 3.3 | JSON 解析容错 | v2-protocol-adapter.ts | ✅ markdown清理+贪婪+括号平衡三策略 |
| 3.4 | 软约束 margin 硬编码 | rule-engine-service.ts | ✅ 从settings读取`rule_engine_soft_margin` |
| 3.5 | 归档任务清理 | — | **未修复** |
| 3.6 | 置信度算法粗糙 | — | **未修复** |

### ⚪ 低优先级（0/5 修复，全部未做）

- 任务列表分页/过滤
- 状态变更桌面通知
- ML 预测结果前端展示
- 审计报告 PDF 导出
- 用户/角色权限控制

---

## 十、关键设计决策记录

| 决策 | 内容 |
|---|---|
| **任务约束 vs 全局规则** | 任务约束 `constraint_summary`（每任务不同的文字背景）改名为「生产背景说明」；全局规则在工艺建模中心配置 `safe_range_min/max`，规则引擎自动加载 |
| **原料反推数据处理** | 原料指标不填，AI 推算；用户只填采购约束 `is_replaceable` + `procurement_constraint` |
| **不删除现有文件** | 只新增或追加；后端不动只改前端的原则 |
| **Copula 脱敏推后** | Phase 3（数据量>500条后）才考虑；当前用仿射变换 |
| **时序分析推后** | 当前是批次数据，连续时间序列分析推到后续版本 |
| **数据质量标记UI** | 改为行内⚠按钮（原设计独立Tab体验差） |
| **任务类型差异化** | 五种类型显示不同必填提示，原料反推/工艺反推隐藏中间检测Tab |
| **任务删除规则** | 只允许删除 draft 状态，删除按钮仅在 draft 显示，已流转任务通过归档管理 |

---

## 十一、关键 IPC 接口清单

### 核心已注册的IPC（节选）
```
task:create / getById / list / update / delete / transition / clone
process:saveRawMaterial / saveRawMaterialMetrics / saveDeviceAreas / 
        saveProcessStages / saveProcessUnits / saveMetricValues / 
        saveStageResultValues / saveProductResultValues
process:saveTaskDataAtomic                    ← 本次新增
process:listDeviceAreaTemplates / listProcessStageTemplates / 
        listProcessUnitTemplates / listMetricDefinitions
desensitization:preview / pipelineProcess / pipelineRestore / getMappings
model:callExternalModel / listProviders / saveProvider
multiModel:dispatch
recommendation:listByTask / decide / saveFeedback
rule:checkTask
ml:predict / isAvailable
cdp:export / import / validate
update:getCurrentVersion / validate / apply / rollback / history
loop:generateDeviationSummary / generateExperienceDrafts / completeReview
audit:writeLog / listLogs
```

---

## 十二、四类任务 Prompt 模板（精简版）

四套 Prompt 都存在 `prompt_template_versions` 表，每套包含五段：
- **role_prompt** — 角色定位
- **task_prompt** — 任务说明
- **data_prompt** — 数据上下文（自动注入 `{{desensitization_note}}`）
- **reasoning_prompt** — 推理步骤
- **output_prompt** — 严格 JSON 输出格式（必须含 `field_code` 供逆向还原）

每套对应不同任务类型的输出 JSON 字段：
- **target_achievement** → `quality_predictions[]`
- **current_optimization** → `recommendations[]`
- **raw_material_reverse** → `raw_material_requirements[]`
- **review_diagnosis** → `diagnosis + lessons_learned[]`

详细 Prompt 模板内容在 `补充开发需求提示词-脱敏还原+多模型+离线升级.docx`。

---

## 十三、待开发功能（后续工作清单）

### 必须做（上线前）

1. **替换 Python ML 真实模型** — 当前 `ml/server.py` 是简单公式 `predicted = actual + (setpoint - actual) * 0.3 + noise`，必须用 XGBoost 训练真实模型，用 shap 库计算真实 SHAP 值
2. **历史数据录入** — 用提供的 `化工生产历史数据录入模板.xlsx` 录入至少 50-100 条历史归档任务作为 ML 训练样本

### 建议做（提升体验）

3. **HTTP 重试机制** — 大模型调用网络抖动时的指数退避重试
4. **置信度算法精细化** — 当前线性扣分过于粗糙
5. **任务列表分页/过滤** — 任务量上百条后需要
6. **状态变更桌面通知** — Electron Notification API
7. **ML 预测结果前端展示** — 当前 ml_prediction_results 表数据已保存但前端没展示
8. **归档任务自动清理** — 搬运到 analysis_tasks_archive 表

### 可选做（长期规划）

9. **审计报告 PDF 导出** — 合规检查需要
10. **用户角色权限** — 区分创建人/决策专家/操作员
11. **DCS/SCADA 实时数据对接** — 当前是人工批次录入
12. **Copula 脱敏映射** — 数据量充足后启用
13. **机理模型物理校验器** — 三轨之上加第四轨
14. **A/B 测试和实验框架** — 系统化记录"采纳vs不采纳"的效果

---

## 十四、Cowork 模式接续工作建议

### 立即可做的工作

1. **联调测试整个任务流程**：从新建任务 → 录入数据 → 脱敏预览 → 提交模型 → 专家决策 → 反馈 → 归档，跑通完整链路
2. **录入测试数据**：用 Excel 模板录入至少 10 条不同类型的任务做端到端测试
3. **配置真实大模型 API Key**：在系统设置中配置 Claude/GPT/通义/智谱等模型，测试在线调用
4. **测试离线模式**：导出 .cdp 文件，手动处理后导入，验证完整链路

### 下一阶段开发优先级

1. **Python ML 真实模型**（最高优先级，工作量 3-5 天）
2. **数据录入完整性测试**（如发现 saveTaskDataAtomic 调用问题需修复前端）
3. **HTTP 重试 + 置信度优化**
4. **前端 ML 预测结果展示**

### 注意事项

- **脱敏映射的关键约定**：大模型输出 JSON 必须含 `field_code`，否则无法逆向还原
- **状态流转校验**：现在 transition 到 ready_for_review 会做数据完整性校验，可能会阻挡未填完的任务，调试时注意
- **API Key 加密升级是向后兼容的**：旧明文 key 仍能工作，新保存的会自动加密
- **删除任务**：只能删 draft 状态，已流转的任务删除按钮不显示
- **任务克隆**：会重置 task_code、created_at、task_status='draft'、outbound_permission=0

---

## 十五、调试和验证命令

```bash
# 解压源码
unzip chemical-decision-source.zip -d chem-decision
cd chem-decision

# 安装依赖
npm install

# TypeScript 编译检查（应该零错误）
npx tsc --noEmit

# 启动 Python ML 服务（新终端）
cd ml
pip install -r requirements.txt
python server.py
# 访问 http://localhost:5001/health 应返回 {"status":"ok"}

# 启动 Electron 应用
npm run dev

# 仅编译不启动
npm run build
```

---

## 十六、关键源码片段索引（方便快速定位）

- 任务创建：`src/main/index.ts` → `task:create` IPC → `taskRepository.createTask`
- 五段式录入页：`src/renderer/app.js` → `renderTaskDataEditor` / `renderEditorDataContent`
- 脱敏预览：`src/renderer/app.js` → `openDesensPreview` → `window.api.desensitization.preview`
- 模型调用：`src/services/external-model-call-service.ts` → `callExternalModel`
- 专家决策：`src/renderer/app.js` → `viewDecisionDetail` / `decideRec` / `decideRecPartial`
- 状态流转：`src/services/task-state-machine.ts` → `transition` / `validateTaskForSubmission`
- 脱敏入口：`src/services/desensitization-pipeline.ts` → `desensitize`
- 逆向还原：`src/services/desensitization-pipeline.ts` → `restore`
- 规则引擎：`src/services/rule-engine-service.ts` → `checkMLOutput` / `checkRestoredRecommendations`

---

**文档生成时间**：基于 2026-05-18 完成的修复版本
**对应源码包**：`chemical-decision-source.zip`（363KB）
