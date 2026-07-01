# 工智策 · 技术说明书

> **版本**：2026-05-27  
> **用途**：系统全貌说明，供外部 AI 模型或技术评审参考  
> **注意**：本文档基于源码直接分析生成，描述的是当前已实现状态

---

## 目录

1. [系统定位与技术选型](#1-系统定位与技术选型)
2. [总体架构：三轨闭环](#2-总体架构三轨闭环)
3. [应用组成：两个 Electron 应用](#3-应用组成两个-electron-应用)
4. [数据库设计（28 张表）](#4-数据库设计28-张表)
5. [任务状态机（12 状态）](#5-任务状态机12-状态)
6. [脱敏管道（5 级优先级）](#6-脱敏管道5-级优先级)
7. [ML 子系统（Python 服务）](#7-ml-子系统python-服务)
8. [AI 调用子系统](#8-ai-调用子系统)
9. [CDP 数据包流程](#9-cdp-数据包流程)
10. [安全设计](#10-安全设计)
11. [前端架构](#11-前端架构)
12. [IPC 接口完整列表（window.api）](#12-ipc-接口完整列表windowapi)
13. [完整数据流示例](#13-完整数据流示例)
14. [已知局限与改进建议](#14-已知局限与改进建议)

---

## 1. 系统定位与技术选型

### 1.1 产品定位

**工智策**（化工工艺智能决策系统）是一款面向化工行业的 Electron 单机桌面应用。核心价值：

- **本地保密**：所有生产数据留在本机，对外发送前强制脱敏
- **三轨并行**：XGBoost ML 定量预测 + 规则引擎两道拦截 + 大模型语义分析
- **闭环归档**：专家决策 → 执行反馈 → 案例复盘 → ML 再训练

### 1.2 技术栈

| 层 | 技术 | 说明 |
|---|---|---|
| 主进程 | TypeScript 严格模式 + Electron | IPC 注册，数据库访问，AI 调用，ML 控制 |
| 渲染进程 | Vanilla JS + HTML/CSS | 无框架，无打包工具，16 个页面模块 |
| 数据库 | SQLite（better-sqlite3） | WAL 模式，外键约束，28 张表 |
| ML 服务 | Python 3.10 HTTP 服务（端口 8765） | XGBoost + SHAP + Conformal 校准 |
| 加密 | Electron safeStorage（AES-256-GCM） | API Key 落盘加密，前缀 `ENC:` |
| Excel | xlsx ^0.18.5 | 模板导入/导出，训练数据 |
| PDF | puppeteer / electron-pdf | 审计报告导出 |

### 1.3 关键依赖

```json
{
  "electron": "^28.x",
  "better-sqlite3": "^9.x",
  "xlsx": "^0.18.5",
  "uuid": "^9.x",
  "python ML": "numpy/pandas/scikit-learn/xgboost/shap/openpyxl/joblib/scipy"
}
```

---

## 2. 总体架构：三轨闭环

```
原始生产数据（任务数据编辑页录入）
    │
    ▼
TaskContextBuilder（构建六层数据包）
  - task_meta        任务基本信息
  - raw_materials    原料参数 + 指标
  - device_areas     设备区域
  - process_stages   工艺阶段
  - process_metrics  单元参数测量值
  - product_results  产品质量指标
    │
    ▼
DesensitizationPipeline（5级规则脱敏）
  - 生成 task_field_mappings 映射表（含加密 original_value）
    │
    ├──→【轨道1】MLBridgeService → Python:8765 → XGBoost 定量预测
    │        预测值 + SHAP + 分位数区间 + 异常标志
    │
    ├──→【轨道2 第一道】RuleEngineService.checkPreRecommendation()
    │        命中 reject 级规则 → 终止流程
    │
    ▼
ExternalModelCallService（V2协议 → HTTP → OpenAI 兼容 API）
  - 提示词渲染（6段结构化模板）
  - 指数退避重试（最多5次）
  - 响应流截断（50MB 上限）
    │
    ▼
DesensitizationPipeline.restore()（逆向还原）
  - 将大模型返回的脱敏代号还原为真实字段值
    │
    ▼
【轨道2 第二道】RuleEngineService.checkPostRecommendation()
  - 对还原后的建议再次拦截
    │
    ▼
RecommendationRepository.save()
  - 建议持久化，confidence_level 综合计算
    │
    ▼
专家在「决策分析中心」采纳/驳回
    │
    ▼
执行反馈 → 案例复盘 → 归档 → ML 再训练（闭环）
```

### 2.1 置信度算法

`confidence_level` 由以下维度综合计算，分 `high/medium/low`：
- ML 预测 R² 分数
- 规则引擎命中数量（命中越多 → 置信度越高）
- 相似案例数量（`task_similarity_cache`）
- 大模型返回的自评分（若有）

---

## 3. 应用组成：两个 Electron 应用

### 3.1 Claudeprogram（主应用）

- 路径：`E:\GitHub\program\Claudeprogram\`
- 功能：完整的化工决策工作台（数据录入 → 脱敏 → AI 分析 → 专家决策 → 归档）
- 端口：无对外端口，仅通过 IPC 与主进程通信

### 3.2 CdpGateway（网关应用）

- 路径：`E:\GitHub\program\CdpGateway\`
- 功能：离线场景下的 AI 调用中转网关
  - 从主应用接收 `.cdp` 文件（已脱敏的 CDP 数据包）
  - 配置多个 AI 模型 Provider
  - 并行向多模型发送请求
  - 每模型生成一个 `.cdp` 响应文件，导入回主应用
- 安全：`sandbox: true`，`contextIsolation: true`，`nodeIntegration: false`

---

## 4. 数据库设计（28 张表）

数据库文件路径：`%APPDATA%\chemical-decision-system\chemical-decision.db`  
模式：WAL 模式（`PRAGMA journal_mode = WAL`），外键约束（`PRAGMA foreign_keys = ON`）

### 4.1 核心业务表

#### analysis_tasks（分析任务主表）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | INTEGER PK | 自增主键 |
| task_code | TEXT UNIQUE | 任务编号（唯一） |
| task_name | TEXT | 任务名称 |
| task_type | TEXT | 任务类型（枚举） |
| task_status | TEXT | 任务状态（12状态机） |
| confidentiality_level | TEXT | 保密等级（normal/sensitive/top_secret） |
| outbound_permission | INTEGER | 是否允许外发（0/1） |
| target_summary | TEXT | 优化目标描述 |
| constraint_summary | TEXT | 约束条件描述 |
| created_at / updated_at | TEXT | ISO 8601 时间戳 |

索引：task_code, task_type, task_status, created_at, confidentiality_level

#### recommendations（建议表）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | INTEGER PK | 自增主键 |
| task_id | INTEGER FK | 关联任务 |
| recommendation_type | TEXT | 建议类型 |
| goal_type / goal_text | TEXT | 目标类型与描述 |
| action_target_* | TEXT | 操作目标（参数/设备/工序） |
| action_direction | TEXT | 调整方向（increase/decrease/maintain） |
| suggested_range_min/max | REAL | 建议范围 |
| priority_level | TEXT | 优先级（high/medium/low） |
| risk_level | TEXT | 风险等级 |
| confidence_level | TEXT | 置信度（high/medium/low） |
| expert_decision_status | TEXT | 专家决策（pending/accepted/rejected） |
| evidence_rules_json | TEXT | 关联规则 JSON |
| evidence_experiences_json | TEXT | 关联经验 JSON |
| model_reasoning_summary | TEXT | 模型推理摘要 |

### 4.2 工艺建模表（7张）

```
device_area_templates           设备区域模板
  └── process_stage_templates   工艺阶段模板
        └── process_unit_templates       操作单元模板
              └── process_metric_definitions  参数定义

raw_material_metric_definitions  原料参数定义
product_quality_metric_definitions  产品质量指标定义
stage_result_definitions         阶段结果定义
```

### 4.3 任务数据表（8张）

```
task_raw_materials               任务原料信息
  └── task_raw_material_metric_values   原料参数值
task_device_areas                任务设备区域
  └── task_process_stages        任务工艺阶段
        └── task_process_units   任务操作单元
              └── task_process_metric_values  参数测量值
task_stage_result_values         阶段中间结果值
task_product_result_values       产品质量结果值
task_process_events              工况事件（异常/切换/停机等）
task_data_quality_flags          数据质量标记（缺失/可疑/估算等）
```

### 4.4 脱敏与审计表（5张）

```
desensitization_rules            脱敏规则（字段级策略配置）
desensitization_strategy_templates  脱敏策略模板（规则组合）
task_field_mappings              任务脱敏映射记录（含加密原值）
external_call_audits             外部调用审计日志
audit_logs                       系统操作审计日志
```

### 4.5 提示词管理表（3张）

```
prompt_templates                 提示词模板（含版本管理）
prompt_template_versions         模板版本（6段结构）
prompt_template_usages           模板使用记录
```

### 4.6 ML 与规则表（5张）

```
constraint_rules                 规则约束库
expert_experiences               专家经验库
case_reviews                     案例复盘库
ml_prediction_results            ML 预测结果
rule_check_logs                  规则检查日志
```

### 4.7 其他表（5张）

```
app_settings                     系统设置（K/V）
task_similarity_cache            任务相似度缓存
quality_lag_configs              质量-工艺滞后配置
execution_feedbacks              执行反馈
raw_material_catalog             原料目录（规范化管理）
```

---

## 5. 任务状态机（12 状态）

```
draft
  │ submit
  ▼
ready_for_review
  │ start_model_call
  ▼
calling_model ──── (失败) ──→ analysis_failed
  │ model_complete              │ retry
  ▼                             │
result_generated ←─────────────┘
  │ submit_to_expert
  ▼
awaiting_expert_decision
  │ expert_decide
  ▼
decision_finalized
  │ request_feedback
  ▼
awaiting_feedback
  │ feedback_submit
  ▼
feedback_completed
  │ start_review
  ▼
reviewing
  │ review_complete
  ▼
review_completed
  │ archive
  ▼
archived
```

**关键约束**：
- `calling_model` 时自动加锁，防止并发调用
- `analysis_failed` 可重试，但需先恢复到 `ready_for_review`
- 只有 `outbound_permission = 1` 的任务才能进入 `calling_model`
- 归档任务不可删除，只可软归档（`task_source = 'archived'`）

---

## 6. 脱敏管道（5 级优先级）

### 6.1 规则优先级体系

```
Level 1（最高）: category + fieldCode 精确匹配
                 key = "category:fieldCode"
Level 2:         standard_field_type 匹配
                 key = standard_field_type（标准字段类型）
Level 3:         sensitivity_level 匹配
                 key = sensitivity_level（敏感等级）
Level 4:         field_category 类别默认规则
Level 5（兜底）: systemDefault（全局默认策略）
```

### 6.2 脱敏策略类型

| 策略 | 说明 |
|---|---|
| `alias` | 字段名替换为别名 |
| `affine` | 仿射变换 y = ax + b（任务级盐，safeStorage 加密存储） |
| `laplace` | Laplace 差分隐私噪声（inverse-CDF 采样） |
| `generalize` | 数值泛化（区间化） |
| `suppress` | 完全抑制（字段不外发） |
| `k_anonymize` | k-匿名化分组 |

### 6.3 仿射盐机制

- 每个任务生成独立随机盐 `(scale, offset)`
- 参数通过 `safeStorage.encryptString()` 加密后存入 `task_field_mappings.original_value`
- 前缀 `ENC:` 标识已加密字段
- 还原时从 `task_field_mappings` 取出并解密

### 6.4 k-匿名性度量

`audit:computeKAnonymity` 接口：计算当前任务数据集中满足 k-匿名性的最小 k 值，通过审计中心页面展示。

---

## 7. ML 子系统（Python 服务）

### 7.1 服务架构

```
主进程（TypeScript）
  └── spawn ml/dist/ml_server.exe (或 ml/server.py)
        HTTP 端口 8765，本地环回，不对外暴露
        最多重启 5 次，指数退避（基础延迟 2s，最长 30s）
```

### 7.2 核心端点

| 端点 | 方法 | 说明 |
|---|---|---|
| `/predict` | POST | 基于 XGBoost 模型推理预测 |
| `/train` | POST | 使用归档任务数据训练模型 |
| `/train_from_excel` | POST | 从 Excel 文件批量训练 |
| `/train_status` | GET | 训练进度轮询 |
| `/clear_data` | POST | 清除训练数据集 |
| `/drift_status` | GET | PSI 漂移检测结果 |
| `/training_versions` | GET | 训练版本历史（最近20条） |
| `/reverse_infer` | POST | 反推推理（给定目标值，推导参数） |
| `/set_schema` | POST | 动态 Schema 配置 |
| `/health` | GET | 健康检查 |

### 7.3 ML 模型技术栈

**训练**：
- 多目标 XGBoost 回归（每个产品质量指标一个子模型）
- 5-Fold 交叉验证（R²±std / MAE±std）
- 分位数回归（q10 / q90 预测区间）
- Conformal 校准（基于残差历史校准置信区间）
- 模型持久化到 `ml/models/`（joblib 序列化）

**解释性**：
- TreeSHAP（XGBoost 原生 SHAP，非近似值）
- SHAP Top-N 特征重要性

**漂移检测**：
- PSI（Population Stability Index）Z-score 检测
- 实时对比训练集分布与当前批次数据分布

**反推推理**：
- scipy `differential_evolution` + `L-BFGS-B` 双阶段优化
- 给定产品质量目标 → 推导最优工艺参数组合

**差分隐私**：
- Laplace 机制（ε-差分隐私，inverse-CDF 采样）
- 化工专有词典（催化剂/工艺名/供应商）用于文本泛化

### 7.4 预测结果结构

```json
{
  "predictions": [
    {
      "target": "产品纯度",
      "predicted_value": 98.5,
      "q10": 97.8,
      "q90": 99.1,
      "unit": "%",
      "confidence": "high"
    }
  ],
  "shap_values": { "top_features": [...] },
  "anomaly_flags": [
    { "field_code": "T_reactor", "flag_type": "out_of_range", "value": 320 }
  ],
  "model_version": "v3_20260515"
}
```

---

## 8. AI 调用子系统

### 8.1 V2 协议格式

**请求体（V2RequestPayload）**：

```json
{
  "schema_version": "v2",
  "request_id": "<uuid>",
  "task_type": "optimization",
  "model_type": "claude-3-5-sonnet",
  "task": { "task_code": "...", "target_summary": "...", ... },
  "input_context": {
    "raw_materials": [...],
    "process_stages": [...],
    "process_metrics": [...],
    "product_results": [...]
  },
  "knowledge_context": {
    "constraint_rules": [...],
    "expert_experiences": [...],
    "similar_cases": [...]
  },
  "analysis_options": { "require_quantitative_range": true, ... },
  "security_context": {
    "desensitization_version": "...",
    "field_alias_map": { "alias_A1": "真实字段名" }
  },
  "ml_context": { "predictions": [...], "shap_top_features": [...] }
}
```

**响应体（V2ResponsePayload）**：

```json
{
  "schema_version": "v2",
  "request_id": "<uuid>",
  "result_summary": "本次分析发现3项关键优化机会...",
  "recommendations": [
    {
      "recommendation_code": "REC-001",
      "suggestion_five_part": {
        "goal": { "goal_type": "quality", "goal_text": "提升产品纯度" },
        "action": {
          "action_target_code": "alias_T1",
          "action_direction": "increase"
        },
        "magnitude": { "suggested_range_min": 85, "suggested_range_max": 90, "unit": "°C" },
        "constraints_and_risks": { "constraint_notes": [...], "risk_level": "medium" },
        "evidence": { "rules": [...], "model_reasoning_summary": "..." }
      },
      "priority_level": "high",
      "confidence_level": "high"
    }
  ],
  "predicted_results": [...],
  "risk_analysis": { "overall_risk_level": "medium", "risk_items": [...] },
  "explanations": { "key_factors": [...] }
}
```

### 8.2 HTTP 调用细节

- **兼容层**：OpenAI Chat Completions 格式（messages 数组 + system/user 角色）
- **重试策略**：指数退避，最多 5 次，初始延迟 1s，最大延迟 32s
- **响应截断**：流式读取，超过 50MB 强制中断
- **超时**：从 `app_settings` 读取，默认 30000ms
- **Token 裁剪**：上下文超过 `input_token_limit` 时自动截断低优先级知识库内容

### 8.3 提示词模板（6段结构）

| 段 | 字段名 | 说明 |
|---|---|---|
| 1 | role_prompt | 角色设定（化工专家/分析助手） |
| 2 | task_prompt | 任务描述（本次分析目标） |
| 3 | data_prompt | 数据上下文（通过 {{variable}} 注入） |
| 4 | reasoning_prompt | 推理要求（思维链引导） |
| 5 | output_prompt | 输出格式（JSON schema 约束） |
| 6 | extra_prompt | 可选补充（特殊场景） |

### 8.4 多模型调度（MultiModelDispatchService）

- 配置多个 Provider（每 Provider 可有 name/endpoint/key/model_type/temperature/max_tokens）
- 并行向所有启用的 Provider 发送相同请求
- 每个 Provider 独立维护进度状态，失败不影响其他
- 可单独 Abort 任意一个 Provider 的调用

---

## 9. CDP 数据包流程

### 9.1 CDP 二进制格式

```
[ 4 bytes: Magic "CDP1" ]
[ 4 bytes: version (uint32 LE) ]
[ 32 bytes: SHA-256 payload hash ]
[ N bytes: JSON payload (UTF-8) ]
```

### 9.2 主应用 → CdpGateway

1. 用户在主应用触发「导出 CDP 包」
2. `CdpExportService.buildPayload()` 构建包含：
   - 任务元数据（task_code/task_type/target_summary 等）
   - 工艺结构（device_areas/stages/units，**不含**真实测量值）
   - ML 预测摘要（已脱敏，可外发）
3. 生成 `.cdp` 文件（magic + hash + JSON）
4. 用户将文件传输到 CdpGateway 机器

### 9.3 CdpGateway → AI → 主应用

1. CdpGateway 读取 `.cdp` 文件，验证 SHA-256
2. 并行向多个 AI Provider 发送 V2 格式请求
3. 每个 Provider 的响应保存为独立 `.cdp` 响应文件（文件名含 `model_name`）
4. 将响应文件传回主应用
5. 主应用「离线结果导入」（支持多文件同时选择），按 `model_name` 合并推荐
6. 推荐经 `DesensitizationPipeline.restore()` 还原为真实字段值

---

## 10. 安全设计

### 10.1 API Key 存储

```typescript
// 写入：encryptString → "ENC:" + base64
const encrypted = safeStorage.encryptString(plainKey);
const stored = 'ENC:' + encrypted.toString('base64');

// 读取：检测前缀 → decryptString
if (value.startsWith('ENC:')) {
  const buf = Buffer.from(value.slice(4), 'base64');
  return safeStorage.decryptString(buf);
}
```

safeStorage 底层使用系统级密钥存储（Windows：DPAPI，macOS：Keychain，Linux：libsecret）

### 10.2 文件路径安全

所有接受文件路径的 IPC 调用均通过 `assertSafeFilePath()` 验证：
- 路径不得包含 `..`（路径穿越攻击防护）
- 路径长度限制 512 字符

### 10.3 IPC 参数类型守卫

新增三个类型断言工具函数，应用于所有高风险 IPC handler：

```typescript
function assertPositiveInt(val, name)   // 必须是正整数
function assertString(val, name)         // 必须是字符串
function assertNonEmptyString(val, name) // 非空字符串
```

已应用于：`task:update`，`task:delete`，`task:clone`，`task:transition`，`task:receiveOfflineResult`，`recommendation:decide`，`setting:set`，`setting:setMultiple`

`setting:set` 额外限制：key ≤ 128 字符，value ≤ 65536 字符

### 10.4 渲染进程隔离

```typescript
// 主应用
webPreferences: {
  contextIsolation: true,
  nodeIntegration: false,
  // sandbox: false（兼容 preload script）
}

// CdpGateway
webPreferences: {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,  // 额外沙盒隔离
}
```

### 10.5 认证保护

主进程维护 `isAuthenticated: boolean` 会话状态，密码验证通过后置为 `true`。所有敏感 IPC handler 开头调用 `requireAuth()`，未认证则直接抛出错误（不执行任何业务逻辑）。

### 10.6 HTML XSS 防护

前端所有用户输入展示到 HTML 前必须通过 `escapeHtml()`：

```javascript
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
```

### 10.7 数值输入安全

前端所有数值输入使用 `safeParseFloat()` / `safeParseInt()`（定义于 `app.js`，全局可用）：

```javascript
function safeParseFloat(val, defaultVal = null) {
  const n = parseFloat(val);
  return isNaN(n) ? defaultVal : n;
}
function safeParseInt(val, defaultVal = null) {
  const n = parseInt(val, 10);
  return isNaN(n) ? defaultVal : n;
}
```

---

## 11. 前端架构

### 11.1 模块结构

```
src/renderer/
  index.html          # 页面骨架（所有 16 个页面 div 预置）
  app.js              # 核心约 643 行：路由/认证/主题/全局工具
  styles.css          # 全局样式
  pages/
    page-task-center.js         # 分析任务中心
    page-process-modeling.js    # 工艺建模中心
    page-rules-center.js        # 规则与约束中心
    page-decision-center.js     # 决策分析中心
    page-experience-center.js   # 专家经验中心
    page-case-review.js         # 案例复盘中心
    page-model-config.js        # 模型接口配置
    page-prompt-center.js       # 提示词中心
    page-audit-center.js        # 保密与审计中心
    page-task-data-editor.js    # 任务数据编辑
    page-context-view.js        # 上下文预览
    page-ml-monitor.js          # ML 服务监控
    page-model-results.js       # 多模型结果对比
    page-backup.js              # 数据备份中心
    page-settings.js            # 系统设置
    page-feedback-center.js     # 反馈结果中心
```

### 11.2 路由机制

`switchPage(pageId)` 函数（`app.js`）：
1. 隐藏所有 `.page` div
2. 显示目标 `#${pageId}` div
3. 调用对应 `render${PageName}()` 函数
4. 离开 `page-task-data-editor` 时自动 blur 焦点输入（防止意外提交）

### 11.3 全局工具函数（app.js 导出）

```javascript
showToast(message, type)              // 轻提示（success/error/warning/info）
showModal(title, content, buttons)    // 确认对话框
showProgress(title, message)          // 进度遮罩
hideProgress()                        // 隐藏进度遮罩
escapeHtml(str)                       // XSS 防护
safeParseFloat(val, defaultVal)       // 安全浮点解析
safeParseInt(val, defaultVal)         // 安全整数解析
formatDate(dateStr)                   // 日期格式化
```

### 11.4 主题系统

支持浅色/深色主题切换（`app_settings` 持久化），`body` 添加 `.dark-theme` class，CSS 变量覆盖。

### 11.5 认证流程

1. 应用启动显示解锁屏（`.auth-overlay`，背景图 `登录页背景.png`）
2. 用户输入密码 → `window.api.auth.unlock(password)`
3. 主进程验证（当前版本：与 `setting:get('auth_password')` 对比）
4. 验证通过 → `isAuthenticated = true` → 渲染主界面

---

## 12. IPC 接口完整列表（window.api）

### 12.1 task 命名空间

```
task.create(params)                          创建任务
task.list(params)                            列表（支持分页/过滤/状态筛选）
task.getById(taskId)                         按 ID 查询
task.getByCode(taskCode)                     按编号查询
task.update(taskId, updates)                 更新字段
task.delete(taskId)                          删除（非归档任务）
task.clone(taskId, creatorName)              克隆任务
task.transition(taskId, toStatus, operator)  状态流转
task.getDetail(taskId)                       获取完整数据包
task.archive(taskId, operator)               正式归档
task.listArchived(params)                    归档任务列表
task.softArchive(taskId)                     软归档（隐藏不删）
task.restoreArchived(taskId)                 恢复软归档
task.listSoftArchived(params)               软归档列表
task.deleteWithCascade(taskId)              级联删除（含所有关联数据）
task.receiveOfflineResult(taskId, jsonTexts, operator)  导入离线结果（多文件）
```

### 12.2 process 命名空间

```
process.saveRawMaterial / saveRawMaterialMetrics
process.saveDeviceAreas / saveProcessStages / saveProcessUnits
process.saveMetricValues / saveStageResultValues / saveProductResultValues
process.listDeviceAreaTemplates / createDeviceAreaTemplate / updateDeviceAreaTemplate
process.listProcessStageTemplates / createProcessStageTemplate / updateProcessStageTemplate
process.listProcessUnitTemplates / createProcessUnitTemplate / updateProcessUnitTemplate
process.listMetricDefinitions / createMetricDefinition / updateMetricDefinition
process.listStageResultDefinitions / createStageResultDefinition / updateStageResultDefinition
process.listProductMetricDefinitions / createProductMetricDefinition / updateProductMetricDefinition
process.deleteProductMetricDefinition
process.listAllProcessMetricDefinitions
process.checkFieldDesensitization(params)
process.saveEvent / listEvents / deleteEvent              工况事件
process.saveDataQualityFlag / listDataQualityFlags       数据质量标记
process.listLagConfigs / saveLagConfig / updateLagConfig / deleteLagConfig  滞后配置
process.getHistoricalParamStats(fieldCode)               历史参数统计
process.deleteRawMaterialMetricValue / deleteRawMaterial / deleteDeviceArea
process.updateRawMaterialMetricValue / updateMetricValue / updateStageResultValue / updateProductMetricValue
process.listRawMaterialCatalog / createRawMaterialCatalog / updateRawMaterialCatalog / deleteRawMaterialCatalog
process.listCatalogMetrics / createCatalogMetric / deleteCatalogMetric
```

### 12.3 audit 命名空间

```
audit.exportPdf(taskId, outputDir, operator)            审计报告 PDF 导出
audit.listExternalCallAudits(params)                    外部调用审计列表
audit.getExternalCallAuditDetail(auditId)               审计详情
audit.listAuditLogsByTask(taskId)                       任务操作日志
audit.listAuditLogs(params)                             全局审计日志
audit.listDesensitizationRules / createDesensitizationRule / updateDesensitizationRule
audit.listStrategyTemplates / createStrategyTemplate / updateStrategyTemplate
audit.listTaskFieldMappings(taskId)                     任务脱敏映射
audit.computeKAnonymity(taskId)                         k-匿名性计算
audit.upsertRuleForField(category, fieldCode, ...)      字段级规则快速配置
```

### 12.4 desensitization 命名空间

```
desensitization.preview(taskId)                         预览脱敏结果
desensitization.previewFull(taskId)                     完整预览（含原值）
desensitization.confirmOutboundFields(taskId, ...)      确认外发字段
desensitization.process(taskId, operator, callId)       执行脱敏
desensitization.restore(taskId, result, operator)       还原脱敏
```

### 12.5 model 命名空间

```
model.getActiveProvider()                               获取当前活跃 Provider
model.setActiveProvider(config)                         设置 Provider
model.listProviders()                                   Provider 列表
model.createProvider(data)                              新增 Provider
model.updateProvider(id, data)                          更新 Provider
model.deleteProvider(id)                                删除 Provider
model.callModel(taskId, operator)                       触发 AI 调用
model.abortCall(taskId)                                 中止调用
model.getCallStatus(taskId)                             调用状态查询
```

### 12.6 ml 命名空间

```
ml.predict(taskId)                                      预测当前任务
ml.trainFromArchived(options)                           从归档任务训练
ml.trainFromExcel(filePath)                             从 Excel 训练
ml.clearData()                                          清除训练数据
ml.trainStatus()                                        训练状态
ml.driftStatus()                                        PSI 漂移检测
ml.trainingVersions()                                   训练版本历史
ml.setSchema(schema)                                    动态 Schema 配置
ml.reverseInfer(targets)                                反推推理
ml.getServiceStatus()                                   ML 服务健康状态
```

### 12.7 backup 命名空间

```
backup.create(label)                                    创建备份
backup.restore(filePath)                                恢复备份
backup.listHistory()                                    备份历史
backup.export(outputDir)                                导出备份文件
```

### 12.8 cdp 命名空间

```
cdp.export(taskId, options)                             导出 CDP 包
cdp.selectOfflineResultFiles()                          打开多文件选择器（.cdp/.json）
cdp.importResult(filePath)                              导入单个结果文件
```

### 12.9 template 命名空间

```
template.exportTaskData(taskId, outputPath)             导出任务数据为 Excel（4 Sheet）
template.importTaskData(taskId, filePath)               从 Excel 导入数据填充任务
```

### 12.10 其余命名空间

```
setting.get(key) / set(key, value) / setMultiple(obj) / list()

rule.list / create / update / delete / enable / disable / check(taskId)

recommendation.list(taskId) / decide(id, status, note)

rulecheck.preCheck(taskId) / postCheck(taskId)          两道规则拦截

prompt.listTemplates / createTemplate / updateTemplate / deleteTemplate
prompt.listVersions / createVersion / renderPreview

report.generate(taskId, type) / exportWord(taskId)

auth.unlock(password) / lock() / changePassword(old, new)

system.getVersion() / openDevTools() / restart()
```

---

## 13. 完整数据流示例

以"提升丙烯产率"优化任务为例，全流程：

```
1. 任务创建
   page-task-center → window.api.task.create({
     task_name: "丙烯产率优化2026Q2",
     task_type: "optimization",
     target_summary: "将丙烯产率从87%提升至90%以上"
   })

2. 数据录入
   page-task-data-editor → 录入工况：
   - 原料：丙烷进料量 2.5t/h，纯度 99.2%
   - 反应器温度 485°C，压力 1.8MPa
   - 催化剂床层温差 12°C
   - 产品：丙烯 87%，乙烯 5.2%

3. 外发确认
   desensitization.preview(taskId) → 查看脱敏预览
   → 确认敏感字段（催化剂型号→别名A1，进料量→仿射变换后数值）
   → task.update(taskId, { outbound_permission: 1 })

4. 规则预检
   rulecheck.preCheck(taskId)
   → constraint_rules 检查：反应器温度是否在 [450, 520] 范围内 ✓
   → 无 reject 级规则命中 ✓

5. ML 预测
   ml.predict(taskId)
   → HTTP POST http://127.0.0.1:8765/predict
   → 返回：丙烯预测值 88.3%（q10=87.1%, q90=89.5%）
   → SHAP Top-3：床层温差(+0.82) > 进料量(+0.45) > 压力(-0.31)

6. AI 分析
   model.callModel(taskId, "张工")
   → TaskContextBuilder 构建六层数据包
   → DesensitizationPipeline 执行5级脱敏，生成映射表
   → 渲染提示词（6段模板）
   → HTTP POST → Claude/GPT endpoint
   → 接收 V2ResponsePayload（3条建议）
   → DesensitizationPipeline.restore() 还原别名→真实字段
   → RuleEngineService.postCheck() 二次规则拦截 ✓

7. 专家决策
   page-decision-center → 查看3条建议
   → 采纳建议1：将床层温差控制范围从 12°C 降至 8-10°C（风险：medium）
   → 驳回建议2：提高进料量（原因：设备限制）
   → recommendation.decide(rec_id_1, "accepted", "本月可实施")

8. 执行反馈
   实施后记录：实际产率 89.1%，床层温差降至 9°C
   → 生成案例复盘（golden_flag=0，结果偏差+0.8%）

9. ML 再训练
   ml.trainFromArchived({ min_archived_at: "2026-01-01" })
   → 将新归档任务加入训练集，重新训练模型
   → 预期下次预测精度提升
```

---

## 14. 已知局限与改进建议

### 14.1 技术局限

| 项目 | 当前状态 | 风险 |
|---|---|---|
| 认证机制 | 密码明文对比（hashing 缺失） | 中：密码泄露后无盐值保护 |
| IPC 返回值格式 | 各 handler 返回格式不统一 | 低：前端需逐一适配 |
| CSP | CdpGateway 保留 `unsafe-inline` | 低：网关不处理用户数据 |
| 并发写保护 | 无全局写锁（依赖 SQLite 行级锁） | 低：单用户桌面场景 |
| ML 服务认证 | 本地 HTTP 无 token 认证 | 低：仅监听 127.0.0.1 |

### 14.2 设计建议

1. **密码加盐哈希**：使用 `crypto.scrypt` 或 `argon2` 替代明文对比
2. **IPC 标准返回格式**：统一为 `{ success: boolean, data?: T, error?: string }`
3. **ML 服务 Token**：启动时生成随机 token，主进程与 ML 服务通过 header 验证
4. **备份加密**：备份文件增加 AES-256-GCM 加密选项
5. **审计日志完整性**：审计记录增加 HMAC 签名防篡改
6. **错误边界**：渲染进程各页面增加 try/catch 统一错误上报机制

### 14.3 扩展点

- **规则引擎**：当前为静态规则表，可扩展为 Drools/Rete 网络
- **ML 服务**：当前单节点，可容器化为微服务
- **多用户**：当前单用户设计，需加用户管理层才能多人使用
- **数据同步**：当前纯离线，可增加加密数据包上传机制

---

*文档生成时间：2026-05-27*  
*基于源码直接分析，覆盖 Claudeprogram + CdpGateway 全部已实现功能*
