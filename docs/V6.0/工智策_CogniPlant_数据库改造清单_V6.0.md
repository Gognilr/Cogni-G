# 工智策 CogniPlant 生产级落地改造——数据库改造清单 V6.0

## 一、目标

数据库改造的目标不是单纯增加表，而是建立四条生产级主线：

1. **真实生产对象主线**：原料批次 → 装置运行 → 产品批次；
2. **数据血缘主线**：原始值 → 转换值 → 模型输入 → 预测 → 建议；
3. **模型资格主线**：训练证据 → 技术验证 → Offline Shadow Validation → Qualified → active；
4. **执行效果主线**：预测 → 建议 → 批准 → 实际执行 → 最终结果。

原则：

- 不破坏现有任务、规则、经济、ML 主链；
- 新数据表优先使用外键和版本字段；
- 所有生产事实必须可追溯；
- 所有计算结果必须标记来源与版本；
- 数据只来自用户主动选择的本地离线文件或授权人工录入；
- 禁止保存工业系统网络端点、在线凭据、订阅游标或回写配置；
- 过程历史数据按分析所需时间窗导入 SQLite，并保存源文件 SHA-256、文件内定位和导入回执。

---

# 二、迁移策略

## 2.1 迁移版本

建议在现有数据库迁移版本之后连续新增。

示例：

```text
v42 decouple_and_retire_non_core_centers
v43 production_runtime_mode
v44 industrial_semantics
v45 data_provenance
v46 production_batch
v47 batch_alignment
v48 data_quality
v49 reconciliation
v50 economic_semantics
v51 model_qualification
v52 prediction_observation
v53 recommendation_effectiveness
v54 production_evidence
```

截至 2026-07-22，源码 `VERSIONED_MIGRATIONS` head 为 v41，因此本清单从 v42 起连续编号；实施前仍须再次读取源码 head，若已变化则整体顺延，不得复用版本号。

---

# 三、系统模式表

## 3.1 system_runtime_profiles

```sql
CREATE TABLE system_runtime_profiles (
  id INTEGER PRIMARY KEY,
  mode TEXT NOT NULL CHECK(mode IN ('DEMO','DEVELOPMENT','PRODUCTION')),
  is_active INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  activated_at TEXT,
  activated_by TEXT
);

CREATE UNIQUE INDEX idx_runtime_profile_one_active
  ON system_runtime_profiles(is_active) WHERE is_active = 1;
```

约束：

- 同一时间只能有一个 active；
- PRODUCTION 模式下禁止自动执行 demo seed。
- PRODUCTION 仅表示正式证据模式，不表示软件与生产系统联网。

---

# 四、工业变量语义

## 4.1 扩展既有 field_dictionary

`field_dictionary.field_code` 已是全局唯一的字段元数据真相源。V6.0 禁止再建 `industrial_variables`，也禁止把元数据复制进 `cp_graph_node_metrics`。只在既有表上增加当前无法表达的字段：

```sql
ALTER TABLE field_dictionary ADD COLUMN variable_type TEXT;
ALTER TABLE field_dictionary ADD COLUMN variable_role TEXT;
ALTER TABLE field_dictionary ADD COLUMN is_manipulable INTEGER NOT NULL DEFAULT 0;
ALTER TABLE field_dictionary ADD COLUMN can_ml_input INTEGER NOT NULL DEFAULT 1;
ALTER TABLE field_dictionary ADD COLUMN can_econ_input INTEGER NOT NULL DEFAULT 0;
ALTER TABLE field_dictionary ADD COLUMN normal_range_min REAL;
ALTER TABLE field_dictionary ADD COLUMN normal_range_max REAL;
ALTER TABLE field_dictionary ADD COLUMN max_step_change REAL;
ALTER TABLE field_dictionary ADD COLUMN metadata_version INTEGER NOT NULL DEFAULT 1;
```

复用关系：

- 标准单位继续使用 `field_dictionary.unit`；
- 字段类型继续使用 `standard_field_type`；
- 量纲从 `field_type_dimensions` 推导；
- 允许录入单位来自 `units`；
- 线性换算复用 `unit_conversions`；
- 硬极值继续使用 `industrial_limits` 及现有安全范围，不在字段字典重复维护；
- `cp_graph_node_metrics` 只保存节点—字段绑定。

### 建议枚举

`variable_type`：

```text
Quantity
Flow
Property
State
Quality
Energy
Price
Economic
Derived
```

`variable_role`：

```text
MV
CV
DV
SV
QV
MVL
EV
DERIVED
```

---

## 4.2 复用现有单位体系

不新增 `industrial_units`。`units`、`unit_conversions`、`field_type_dimensions` 是单位与量纲的唯一真相源。V6.0 只补齐缺失单位、索引和一致性校验：`convertible=1` 的单位必须存在有效换算路径；跨量纲换算直接阻断。

---

## 4.3 conversion_formulas

```sql
CREATE TABLE conversion_formulas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  input_schema_json TEXT NOT NULL,
  output_dimension TEXT NOT NULL,
  expression TEXT NOT NULL,
  version INTEGER NOT NULL,
  validation_status TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL
);
```

要求：

- 生产模式只允许使用 Approved 公式；
- 每次经济计算保存 formula version。

---

# 五、生产批次主线

Wave 2 只实施最小批次模型：`material_lots`、`production_batches`、`batch_material_links`、`batch_process_windows`，并通过 `analysis_tasks.production_batch_id` 复用现有任务原料/工艺/产品值表。下列 `batch_equipment_runs`、`batch_lab_results`、`batch_product_outputs`、`batch_energy_consumption` 仅作为后续候选结构；在真实文件证明现有值表无法表达前，不进入 v46，避免一次性过度建模和双写。

## 5.1 material_lots

```sql
CREATE TABLE material_lots (
  id TEXT PRIMARY KEY,
  material_code TEXT NOT NULL,
  material_name TEXT NOT NULL,
  supplier_id TEXT,
  supplier_lot_no TEXT,
  received_at TEXT,
  quantity REAL,
  quantity_unit TEXT,
  storage_location TEXT,
  source_system TEXT,
  source_record_id TEXT,
  quality_grade TEXT,
  created_at TEXT NOT NULL
);
```

---

## 5.2 production_batches

```sql
CREATE TABLE production_batches (
  id TEXT PRIMARY KEY,
  process_code TEXT NOT NULL,
  batch_type TEXT NOT NULL,
  batch_no TEXT NOT NULL UNIQUE,
  parent_batch_id TEXT,
  start_time TEXT,
  end_time TEXT,
  status TEXT NOT NULL,
  product_code TEXT,
  source_system TEXT,
  source_record_id TEXT,
  data_quality_grade TEXT,
  locked_at TEXT,
  locked_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (parent_batch_id) REFERENCES production_batches(id)
);
```

---

## 5.3 batch_material_links

```sql
CREATE TABLE batch_material_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL,
  material_lot_id TEXT NOT NULL,
  relation_type TEXT NOT NULL,
  quantity REAL,
  unit TEXT,
  ratio REAL,
  source_type TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (batch_id) REFERENCES production_batches(id),
  FOREIGN KEY (material_lot_id) REFERENCES material_lots(id)
);
```

`relation_type`：

```text
INPUT
BLEND_COMPONENT
INTERMEDIATE
OUTPUT
BYPRODUCT
```

---

## 5.4 batch_process_windows

```sql
CREATE TABLE batch_process_windows (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  process_code TEXT NOT NULL,
  equipment_node_id INTEGER,
  window_start TEXT NOT NULL,
  window_end TEXT NOT NULL,
  window_type TEXT NOT NULL,
  steady_state_window_id INTEGER,
  confidence REAL,
  alignment_method TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (batch_id) REFERENCES production_batches(id),
  FOREIGN KEY (equipment_node_id) REFERENCES cp_graph_nodes(id),
  FOREIGN KEY (steady_state_window_id) REFERENCES steady_state_windows(window_id)
);
```

---

## 5.5 batch_equipment_runs

**状态：Deferred，非 V6 首批迁移。**

```sql
CREATE TABLE batch_equipment_runs (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  equipment_id TEXT NOT NULL,
  start_time TEXT,
  end_time TEXT,
  operating_mode TEXT,
  status TEXT,
  created_at TEXT NOT NULL
);
```

---

## 5.6 batch_lab_results

**状态：Deferred，非 V6 首批迁移。**

```sql
CREATE TABLE batch_lab_results (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  sample_id TEXT,
  field_code TEXT NOT NULL,
  value REAL,
  unit TEXT,
  sampled_at TEXT,
  tested_at TEXT,
  approved_at TEXT,
  approval_status TEXT,
  method_code TEXT,
  source_system TEXT,
  source_record_id TEXT,
  data_quality_grade TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (batch_id) REFERENCES production_batches(id),
  FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code)
);
```

---

## 5.7 batch_product_outputs

**状态：Deferred，非 V6 首批迁移。**

```sql
CREATE TABLE batch_product_outputs (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  product_code TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit TEXT NOT NULL,
  quality_grade TEXT,
  destination TEXT,
  created_at TEXT NOT NULL
);
```

---

## 5.8 batch_energy_consumption

**状态：Deferred，非 V6 首批迁移。**

```sql
CREATE TABLE batch_energy_consumption (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  energy_type TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit TEXT NOT NULL,
  source_system TEXT,
  source_record_id TEXT,
  data_quality_grade TEXT,
  created_at TEXT NOT NULL
);
```

---

# 六、数据血缘

## 6.1 data_lineage_records

```sql
CREATE TABLE data_lineage_records (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  field_code TEXT,
  value_kind TEXT NOT NULL CHECK(value_kind IN ('OBSERVED','CALCULATED','PREDICTED','SIMULATED','RECOMMENDED','ASSUMED')),
  acquisition_source TEXT NOT NULL CHECK(acquisition_source IN ('FILE','MANUAL','INTERNAL')),
  verification_status TEXT NOT NULL CHECK(verification_status IN ('UNVERIFIED','VERIFIED','APPROVED')),
  quality_grade TEXT NOT NULL CHECK(quality_grade IN ('A','B','C','BLOCKED')),
  source_system TEXT,
  source_tag TEXT,
  source_record_id TEXT,
  source_file_sha256 TEXT,
  source_locator TEXT,
  import_batch_id INTEGER,
  source_declared_by TEXT,
  source_declared_at TEXT,
  verified_by TEXT,
  verified_at TEXT,
  verification_note TEXT,
  original_value_json TEXT,
  current_value_json TEXT,
  unit TEXT,
  timestamp TEXT,
  quality_code TEXT,
  batch_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code),
  FOREIGN KEY (import_batch_id) REFERENCES historian_import_batches(batch_id),
  FOREIGN KEY (batch_id) REFERENCES production_batches(id),
  CHECK (
    acquisition_source <> 'FILE'
    OR (source_system IS NOT NULL AND source_file_sha256 IS NOT NULL
        AND source_locator IS NOT NULL AND import_batch_id IS NOT NULL
        AND source_declared_by IS NOT NULL AND source_declared_at IS NOT NULL)
  ),
  CHECK (
    acquisition_source <> 'MANUAL'
    OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND verification_note IS NOT NULL)
  )
);

CREATE INDEX idx_data_lineage_entity
  ON data_lineage_records(entity_type, entity_id);
CREATE INDEX idx_data_lineage_import_batch
  ON data_lineage_records(import_batch_id);
```

离线来源约束：

- `source_system` 记录原始业务系统类型，例如 `DCS_FILE_EXPORT`、`LIMS_FILE_EXPORT`、`ERP_FILE_EXPORT`，不得保存网络地址；
- `source_file_sha256` 必须对应导入回执中的文件哈希；
- `source_locator` 保存工作表/行号或 JSON 路径等可复核位置；PDF 默认仅作为证据附件，其中数值只有在人工复核后才能按 `MANUAL` 事实入库；
- `import_batch_id` 优先关联既有 `historian_import_batches.batch_id`，禁止用在线查询指针代替来源证据。
- 文件 SHA-256 证明文件一致性，不证明来源真实性；`source_declared_by/source_declared_at` 与业务复核记录共同承担来源声明。

---

## 6.2 data_transformations

```sql
CREATE TABLE data_transformations (
  id TEXT PRIMARY KEY,
  input_lineage_id TEXT NOT NULL,
  output_lineage_id TEXT NOT NULL,
  transformation_type TEXT NOT NULL,
  formula_id TEXT,
  parameters_json TEXT,
  performed_by TEXT,
  performed_at TEXT NOT NULL
);
```

---

## 6.3 data_usage_links

```sql
CREATE TABLE data_usage_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lineage_id TEXT NOT NULL,
  consumer_type TEXT NOT NULL,
  consumer_id TEXT NOT NULL,
  purpose TEXT,
  created_at TEXT NOT NULL
);
```

支持追踪：

- task；
- econ_calc；
- model_run；
- recommendation；
- report。

---

# 七、数据质量

## 7.1 data_quality_assessments

```sql
CREATE TABLE data_quality_assessments (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  batch_id TEXT,
  grade TEXT NOT NULL,
  completeness_score REAL,
  consistency_score REAL,
  range_score REAL,
  timing_score REAL,
  balance_score REAL,
  overall_score REAL,
  gate_status TEXT NOT NULL,
  rule_version TEXT,
  assessed_at TEXT NOT NULL,
  assessed_by TEXT
);
```

---

## 7.2 data_quality_events

```sql
CREATE TABLE data_quality_events (
  id TEXT PRIMARY KEY,
  assessment_id TEXT,
  batch_id TEXT,
  field_code TEXT,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  raw_value_json TEXT,
  resolved INTEGER NOT NULL DEFAULT 0,
  resolved_by TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (assessment_id) REFERENCES data_quality_assessments(id),
  FOREIGN KEY (batch_id) REFERENCES production_batches(id),
  FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code)
);
```

---

# 八、数据协调

## 8.1 reconciliation_models

```sql
CREATE TABLE reconciliation_models (
  id TEXT PRIMARY KEY,
  process_code TEXT NOT NULL,
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  input_definition_json TEXT NOT NULL,
  output_definition_json TEXT NOT NULL,
  inventory_definition_json TEXT,
  loss_definition_json TEXT,
  tolerance REAL,
  status TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL
);
```

---

## 8.2 reconciliation_runs

```sql
CREATE TABLE reconciliation_runs (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  raw_balance_error REAL,
  reconciled_balance_error REAL,
  status TEXT NOT NULL,
  residuals_json TEXT,
  adjusted_values_json TEXT,
  created_at TEXT NOT NULL
);
```

---

# 九、经济生产化

## 9.1 economic_calculation_runs

```sql
CREATE TABLE economic_calculation_runs (
  id TEXT PRIMARY KEY,
  batch_id TEXT,
  task_id INTEGER NOT NULL,
  calculation_type TEXT NOT NULL,
  price_book_id INTEGER,
  price_book_updated_at TEXT,
  price_snapshot_sha256 TEXT,
  status TEXT NOT NULL,
  raw_cost REAL,
  energy_cost REAL,
  utility_cost REAL,
  product_revenue REAL,
  byproduct_revenue REAL,
  contribution_margin REAL,
  calculation_snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (batch_id) REFERENCES production_batches(id),
  FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
  FOREIGN KEY (price_book_id) REFERENCES econ_price_books(id)
);
```

`calculation_type`：

```text
ACTUAL
ESTIMATED
SCENARIO
```

---

## 9.2 economic_calculation_lines

```sql
CREATE TABLE economic_calculation_lines (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  line_type TEXT NOT NULL,
  item_code TEXT NOT NULL,
  quantity REAL,
  quantity_unit TEXT,
  unit_price REAL,
  price_unit TEXT,
  amount REAL,
  quantity_lineage_id TEXT,
  price_source TEXT,
  formula_id TEXT,
  status TEXT NOT NULL,
  error_code TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES economic_calculation_runs(id),
  FOREIGN KEY (quantity_lineage_id) REFERENCES data_lineage_records(id),
  FOREIGN KEY (formula_id) REFERENCES conversion_formulas(id)
);
```

要求：

- 错误量纲不得写 amount；
- 失败行必须带 error_code；
- 主 run 若存在关键失败行则 Blocked。
- `calculation_snapshot_json` 必须固化当次账套与价格明细，`price_snapshot_sha256` 用于复算一致性；不能把不存在的账套版本号当作版本证据。

---

## 9.3 batch_economic_results

```sql
CREATE TABLE batch_economic_results (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  actual_run_id TEXT,
  estimated_run_id TEXT,
  scenario_run_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

---

# 十、模型资格认证

## 10.0 通用训练候选与训练证据

实验设计中心退役后，反馈候选与模型训练证据必须成为 ML 核心基础设施，而不是继续依赖 `training_staging_items/experiment_training_jobs`。在退役迁移中先创建：

```sql
CREATE TABLE model_training_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  process_code TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK(source_type IN ('FEEDBACK','IMPORTED_DATASET','MANUAL_SELECTION')),
  source_reference TEXT,
  dataset_snapshot_json TEXT NOT NULL,
  dataset_sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('ready','consumed','rejected')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  created_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(process_code, dataset_sha256)
);

CREATE TABLE model_training_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id INTEGER,
  process_code TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK(source_type IN ('LOCAL_TRAINING','IMPORTED_MODEL','LEGACY_MIGRATED')),
  source_reference TEXT,
  dataset_snapshot_json TEXT NOT NULL,
  dataset_sha256 TEXT NOT NULL,
  training_metrics_json TEXT NOT NULL,
  validation_json TEXT NOT NULL,
  artifact_paths_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('candidate','validated','failed','retired')),
  created_by_user_id INTEGER,
  created_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(process_code, dataset_sha256, created_at),
  FOREIGN KEY (candidate_id) REFERENCES model_training_candidates(id)
);
```

`ml_model_registry` 必须通过重建表的方式，把原有 `training_job_id` 外键替换为 `training_run_evidence_id INTEGER NOT NULL REFERENCES model_training_runs(id)`。不得使用 SQLite 关闭外键后直接删除父表的方式绕过迁移。

## 10.1 model_qualifications

```sql
CREATE TABLE model_qualifications (
  id TEXT PRIMARY KEY,
  model_registry_id INTEGER NOT NULL,
  qualification_status TEXT NOT NULL CHECK(qualification_status IN ('DEVELOPMENT','VALIDATED','QUALIFIED','SUSPENDED','RETIRED')),
  engineering_complete INTEGER NOT NULL DEFAULT 0,
  evidence_complete INTEGER NOT NULL DEFAULT 0,
  training_batch_count INTEGER,
  validation_batch_count INTEGER,
  training_time_start TEXT,
  training_time_end TEXT,
  validation_time_start TEXT,
  validation_time_end TEXT,
  raw_material_domain_json TEXT,
  operating_domain_json TEXT,
  engineering_tolerance_json TEXT,
  validation_metrics_json TEXT,
  ood_metrics_json TEXT,
  shadow_metrics_json TEXT,
  qualified_by TEXT,
  qualified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id)
);
```

---

## 10.2 model_validation_runs

```sql
CREATE TABLE model_validation_runs (
  id TEXT PRIMARY KEY,
  model_registry_id INTEGER NOT NULL,
  validation_type TEXT NOT NULL,
  dataset_snapshot_id TEXT,
  metrics_json TEXT NOT NULL,
  pass INTEGER NOT NULL,
  executed_at TEXT NOT NULL,
  executed_by TEXT,
  FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id)
);
```

`validation_type`：

```text
TIME_HOLDOUT
BATCH_HOLDOUT
OOD
ENGINEERING_TOLERANCE
SHADOW
```

---

## 10.3 model_deployment_history

```sql
CREATE TABLE model_deployment_history (
  id TEXT PRIMARY KEY,
  model_registry_id INTEGER NOT NULL,
  previous_model_registry_id INTEGER,
  action TEXT NOT NULL,
  reason TEXT,
  approved_by TEXT,
  executed_at TEXT NOT NULL,
  FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id),
  FOREIGN KEY (previous_model_registry_id) REFERENCES ml_model_registry(id)
);
```

---

# 十一、预测与真实结果

## 11.1 prediction_observations

```sql
CREATE TABLE prediction_observations (
  id TEXT PRIMARY KEY,
  model_registry_id INTEGER NOT NULL,
  task_id INTEGER,
  batch_id TEXT,
  target_field_code TEXT NOT NULL,
  predicted_value REAL,
  predicted_lower REAL,
  predicted_upper REAL,
  actual_value REAL,
  actual_unit TEXT,
  actual_lineage_id TEXT,
  error_value REAL,
  error_percent REAL,
  observed_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (model_registry_id) REFERENCES ml_model_registry(id),
  FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
  FOREIGN KEY (batch_id) REFERENCES production_batches(id),
  FOREIGN KEY (target_field_code) REFERENCES field_dictionary(field_code),
  FOREIGN KEY (actual_lineage_id) REFERENCES data_lineage_records(id)
);
```

---

# 十二、建议执行效果

## 12.1 recommendation_effectiveness

```sql
CREATE TABLE recommendation_effectiveness (
  id TEXT PRIMARY KEY,
  recommendation_id INTEGER NOT NULL,
  task_id INTEGER,
  batch_id TEXT,
  field_code TEXT,
  before_value REAL,
  recommended_value REAL,
  approved_value REAL,
  actual_executed_value REAL,
  predicted_result_json TEXT,
  actual_result_json TEXT,
  expected_benefit REAL,
  actual_benefit REAL,
  side_effect_json TEXT,
  effectiveness_status TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (recommendation_id) REFERENCES recommendations(id),
  FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
  FOREIGN KEY (batch_id) REFERENCES production_batches(id),
  FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code)
);
```

---

# 十三、生产证据

## 13.1 production_evidence_snapshots

```sql
CREATE TABLE production_evidence_snapshots (
  id TEXT PRIMARY KEY,
  task_id INTEGER NOT NULL,
  recommendation_id INTEGER,
  batch_id TEXT,
  evidence_status TEXT NOT NULL,
  data_grade TEXT,
  model_status TEXT,
  ood_status TEXT,
  rule_status TEXT,
  safety_status TEXT,
  economic_status TEXT,
  evidence_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
  FOREIGN KEY (recommendation_id) REFERENCES recommendations(id),
  FOREIGN KEY (batch_id) REFERENCES production_batches(id)
);
```

---

# 十四、任务表改造

现有 `analysis_tasks` 表建议新增：

```sql
ALTER TABLE analysis_tasks ADD COLUMN production_batch_id TEXT;
ALTER TABLE analysis_tasks ADD COLUMN runtime_mode TEXT;
ALTER TABLE analysis_tasks ADD COLUMN evidence_status TEXT;
ALTER TABLE analysis_tasks ADD COLUMN data_quality_grade TEXT;
```

生产模式下：

`production_batch_id` 必填。

---

# 十五、模型表改造

现有模型表是 `ml_model_registry`，其 `status` 与“每工艺仅一个 active”索引继续作为注册生命周期和 Champion 唯一真相源。不得新增 `lifecycle_status` 或 `champion_flag` 平行字段。

V6.0 只做两项结构调整：

1. 在 v42 退役迁移中重建 `ml_model_registry`，把 `training_job_id` 替换为 `training_run_evidence_id` 并关联 `model_training_runs`；
2. 资格状态、工程完成和证据完成写入 `model_qualifications`，不反向复制到注册表。

---

# 十六、工艺指标表改造

`cp_graph_node_metrics` 不增加工业语义字段，继续只承担节点—字段绑定。变量类型、角色、单位、量纲和经济/模型准入属性统一从 `field_dictionary` 及现有单位表读取，避免节点绑定和字段字典出现双写漂移。

---

# 十七、索引建议

必须建立：

```sql
CREATE INDEX idx_batch_time ON production_batches(start_time, end_time);
CREATE INDEX idx_batch_process ON production_batches(process_code);
CREATE INDEX idx_lineage_batch ON data_lineage_records(batch_id);
CREATE INDEX idx_lineage_source ON data_lineage_records(source_system, source_record_id);
CREATE INDEX idx_quality_batch ON data_quality_assessments(batch_id);
CREATE INDEX idx_prediction_batch ON prediction_observations(batch_id);
CREATE INDEX idx_effectiveness_batch ON recommendation_effectiveness(batch_id);
```

---

# 十八、数据迁移规则

## 18.1 Demo 数据

必须标记：

```text
value_kind = ASSUMED
runtime_mode = DEMO
```

不得迁移为生产事实。

## 18.2 历史 Excel 数据

保留来源：

```text
source_system = FILE_IMPORT
source_record_id = 业务记录标识
source_file_sha256 = 原文件 SHA-256
source_locator = 文件名 + 工作表/行号
import_batch_id = historian_import_batches.batch_id
```

若无法识别真实生产批次：

不得自动标记为 A 级。

## 18.3 历史任务数据

不强行补造 Batch。

没有真实 Batch 的：

```text
production_batch_id = NULL
```

并标记为：

```text
LEGACY_UNVERIFIED
```

---

# 十九、非核心模块退役迁移

项目尚未进入生产环境，且不存在 DOE、HAZOP、MOC、实验记录等生产数据。V6.0 使用当前 migration head + 1 的独立事务迁移清理以下专属结构：

```text
doe_campaign_constraints
doe_campaign_factors
doe_runs
doe_campaigns
experiment_training_jobs
training_staging_items
experiment_sample_events
experiment_feedback_candidates
experiment_attachments
experiment_measurements
experiment_samples
experiment_assignments
experiment_records
hazop_rows
hazop_studies
moc_requests
```

`sop_documents` 不在退役清单中：SOP 作为案例复盘的知识与证据资产保留，但不再属于独立安全合规中心。

`experiment_training_jobs` 不能直接删除。现有 `ml_model_registry.training_job_id` 对其存在 `NOT NULL` 外键。v42 必须按以下顺序执行：

1. 建立 `model_training_runs`；
2. 将每个仍被 `ml_model_registry` 引用的训练收据迁移为通用训练证据，并逐行核对数据集哈希、模型版本和工艺编码；
3. 重建 `ml_model_registry`，改用 `training_run_evidence_id`；
4. 执行 `PRAGMA foreign_key_check`，结果必须为 0；
5. 确认无未迁移引用后，才允许删除实验训练与实验生命周期表。

研发放大主链也必须先解除 `scaleup-service → experiment_records` 依赖，改为任务上下文、放大项目基线或离线结果文件；数据库迁移不得通过保留无入口的实验表规避代码解耦。

迁移规则：

1. 迁移前生成待删除对象清单、各表记录数和当前数据库备份，不满足预检条件不得执行；
2. 先通过受控 Demo 清理删除已知演示记录；除已完成核对的模型训练证据迁移外，所有待退役表必须为空，任一非零行都中止并输出表名和数量；
3. 子表、索引、外键引用按依赖顺序清理，每个迁移包独立事务；
4. `graph_snapshots`、`workflow_action_logs`、`report_registry`、`sop_documents` 等共享或保留表不得整体删除，只清理确定属于退役模块且无业务数据的专属引用；
5. 不修改 v10/v12/v13/v23/v28/v29/v30 等历史迁移，确保迁移链连续可验证；
6. 启动注册、Dashboard、研发放大、模型注册、Demo 服务、实体访问、引用完整性、运行清单、系统搜索、报告和迁移必备表检查必须同步移除退役依赖；
7. 新装数据库执行完整迁移后不得残留退役表；升级测试必须验证 SQL 失败时整包事务回滚，结构删除成功后的恢复依赖迁移前备份；
8. 事务提交前后均执行 `PRAGMA foreign_key_check`；升级后还必须完成模型注册、研发放大、系统启动、搜索、报告和完整性检查回归。

---

# 二十、SQLite 使用边界

SQLite 保留：

- 生产批次索引；
- 任务；
- 模型；
- 决策；
- 证据；
- 经济快照；
- 数据质量；
- 血缘。

按需保存：

- 用户选定时间窗内的离线过程历史数据；
- 原始文件 SHA-256、导入回执和文件内定位；
- 稳态窗口、数据摘要和必要分析快照；
- 支撑结论复算所需的最小原始记录集。

禁止保存：

- DCS/PLC/SCADA/Historian/LIMS/MES/ERP 网络地址或在线凭据；
- 实时订阅游标、后台同步状态和控制写回配置；
- 无明确分析用途的企业多年全量高频数据副本。

---

# 二十一、迁移验收标准

数据库改造完成必须满足：

1. 生产数据与 Demo 数据可完全区分；
2. 任意关键数据能反查来源；
3. 任意批次能追踪原料和产品；
4. 任意预测能绑定模型版本；
5. 任意建议能绑定证据快照；
6. 任意经济结果能反查数量与单价；
7. 错误量纲不能产生金额；
8. 正式建议使用的 `active` 模型必须有 `Qualified` 资格记录；
9. 所有迁移脚本支持回滚或明确不可逆策略；
10. 旧系统主链功能无数据丢失；
11. 退役模块专属表、索引和外键引用全部清除；
12. 数据库不存在工业系统在线端点、凭据、订阅或回写配置；
13. 任意外部事实均能反查源文件 SHA-256、文件内定位和导入回执。
14. 退役迁移执行前存在可验证备份；预检失败不会改变 schema 或数据；迁移中途失败可整包回滚。
15. `PRAGMA foreign_key_check` 返回 0，模型注册记录全部关联通用训练证据，研发放大不再查询实验表；
16. 不存在 `industrial_variables`、`industrial_units` 等平行真相源，字段语义只由 `field_dictionary` 和现有单位体系提供；
17. 新库全量迁移、v41 升级迁移、失败回滚和备份恢复四种路径均通过。
