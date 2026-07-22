# 工智策 CogniPlant 生产级落地改造——数据库改造清单 V1.0

## 一、目标

数据库改造的目标不是单纯增加表，而是建立四条生产级主线：

1. **真实生产对象主线**：原料批次 → 装置运行 → 产品批次；
2. **数据血缘主线**：原始值 → 转换值 → 模型输入 → 预测 → 建议；
3. **模型资格主线**：训练 → 验证 → Shadow → Production；
4. **执行效果主线**：预测 → 建议 → 批准 → 实际执行 → 最终结果。

原则：

- 不破坏现有任务、规则、经济、ML 主链；
- 新数据表优先使用外键和版本字段；
- 所有生产事实必须可追溯；
- 所有计算结果必须标记来源与版本；
- 高频 Historian 数据不长期复制到 SQLite，只保存索引、窗口和快照。

---

# 二、迁移策略

## 2.1 迁移版本

建议在现有数据库迁移版本之后连续新增。

示例：

```text
v42 production_runtime_mode
v43 industrial_semantics
v44 data_provenance
v45 production_batch
v46 batch_alignment
v47 data_quality
v48 reconciliation
v49 economic_semantics
v50 model_qualification
v51 prediction_observation
v52 recommendation_effectiveness
v53 production_evidence
```

实际版本号以当前最新 migration head 为准。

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
```

约束：

- 同一时间只能有一个 active；
- PRODUCTION 模式下禁止自动执行 demo seed。

---

# 四、工业变量语义

## 4.1 industrial_variables

```sql
CREATE TABLE industrial_variables (
  id TEXT PRIMARY KEY,
  process_id TEXT,
  equipment_id TEXT,
  field_code TEXT NOT NULL,
  display_name TEXT NOT NULL,
  variable_type TEXT NOT NULL,
  variable_role TEXT NOT NULL,
  physical_dimension TEXT,
  standard_unit TEXT,
  source_system TEXT,
  source_tag TEXT,
  is_manipulable INTEGER NOT NULL DEFAULT 0,
  can_ml_input INTEGER NOT NULL DEFAULT 1,
  can_econ_input INTEGER NOT NULL DEFAULT 0,
  hard_min REAL,
  hard_max REAL,
  normal_min REAL,
  normal_max REAL,
  max_step_change REAL,
  metadata_json TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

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

## 4.2 industrial_units

```sql
CREATE TABLE industrial_units (
  unit_code TEXT PRIMARY KEY,
  dimension TEXT NOT NULL,
  canonical_unit TEXT NOT NULL,
  conversion_type TEXT NOT NULL,
  factor REAL,
  offset REAL,
  formula_id TEXT,
  is_active INTEGER NOT NULL DEFAULT 1
);
```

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
  process_id TEXT NOT NULL,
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
  updated_at TEXT NOT NULL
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
  created_at TEXT NOT NULL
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
  process_id TEXT NOT NULL,
  equipment_id TEXT,
  window_start TEXT NOT NULL,
  window_end TEXT NOT NULL,
  window_type TEXT NOT NULL,
  steady_state_window_id TEXT,
  confidence REAL,
  alignment_method TEXT,
  created_at TEXT NOT NULL
);
```

---

## 5.5 batch_equipment_runs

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

```sql
CREATE TABLE batch_lab_results (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  sample_id TEXT,
  variable_id TEXT NOT NULL,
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
  created_at TEXT NOT NULL
);
```

---

## 5.7 batch_product_outputs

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
  data_class TEXT NOT NULL,
  source_system TEXT,
  source_tag TEXT,
  source_record_id TEXT,
  original_value_json TEXT,
  current_value_json TEXT,
  unit TEXT,
  timestamp TEXT,
  quality_code TEXT,
  batch_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
```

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
  variable_id TEXT,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  raw_value_json TEXT,
  resolved INTEGER NOT NULL DEFAULT 0,
  resolved_by TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL
);
```

---

# 八、数据协调

## 8.1 reconciliation_models

```sql
CREATE TABLE reconciliation_models (
  id TEXT PRIMARY KEY,
  process_id TEXT NOT NULL,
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
  task_id TEXT,
  calculation_type TEXT NOT NULL,
  price_book_id TEXT,
  price_book_version INTEGER,
  status TEXT NOT NULL,
  raw_cost REAL,
  energy_cost REAL,
  utility_cost REAL,
  product_revenue REAL,
  byproduct_revenue REAL,
  contribution_margin REAL,
  calculation_snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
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
  created_at TEXT NOT NULL
);
```

要求：

- 错误量纲不得写 amount；
- 失败行必须带 error_code；
- 主 run 若存在关键失败行则 Blocked。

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

## 10.1 model_qualifications

```sql
CREATE TABLE model_qualifications (
  id TEXT PRIMARY KEY,
  model_version_id TEXT NOT NULL,
  lifecycle_status TEXT NOT NULL,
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
  updated_at TEXT NOT NULL
);
```

---

## 10.2 model_validation_runs

```sql
CREATE TABLE model_validation_runs (
  id TEXT PRIMARY KEY,
  model_version_id TEXT NOT NULL,
  validation_type TEXT NOT NULL,
  dataset_snapshot_id TEXT,
  metrics_json TEXT NOT NULL,
  pass INTEGER NOT NULL,
  executed_at TEXT NOT NULL,
  executed_by TEXT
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
  model_version_id TEXT NOT NULL,
  previous_model_version_id TEXT,
  action TEXT NOT NULL,
  reason TEXT,
  approved_by TEXT,
  executed_at TEXT NOT NULL
);
```

---

# 十一、预测与真实结果

## 11.1 prediction_observations

```sql
CREATE TABLE prediction_observations (
  id TEXT PRIMARY KEY,
  model_version_id TEXT NOT NULL,
  task_id TEXT,
  batch_id TEXT,
  target_variable_id TEXT NOT NULL,
  predicted_value REAL,
  predicted_lower REAL,
  predicted_upper REAL,
  actual_value REAL,
  actual_unit TEXT,
  actual_lineage_id TEXT,
  error_value REAL,
  error_percent REAL,
  observed_at TEXT,
  created_at TEXT NOT NULL
);
```

---

# 十二、建议执行效果

## 12.1 recommendation_effectiveness

```sql
CREATE TABLE recommendation_effectiveness (
  id TEXT PRIMARY KEY,
  recommendation_id TEXT NOT NULL,
  task_id TEXT,
  batch_id TEXT,
  variable_id TEXT,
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
  updated_at TEXT NOT NULL
);
```

---

# 十三、生产证据

## 13.1 production_evidence_snapshots

```sql
CREATE TABLE production_evidence_snapshots (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  recommendation_id TEXT,
  batch_id TEXT,
  evidence_status TEXT NOT NULL,
  data_grade TEXT,
  model_status TEXT,
  ood_status TEXT,
  rule_status TEXT,
  safety_status TEXT,
  economic_status TEXT,
  evidence_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
```

---

# 十四、任务表改造

现有 task 表建议新增：

```sql
ALTER TABLE tasks ADD COLUMN production_batch_id TEXT;
ALTER TABLE tasks ADD COLUMN runtime_mode TEXT;
ALTER TABLE tasks ADD COLUMN evidence_status TEXT;
ALTER TABLE tasks ADD COLUMN data_quality_grade TEXT;
```

生产模式下：

`production_batch_id` 必填。

---

# 十五、模型表改造

现有模型注册表建议新增：

```sql
ALTER TABLE ml_models ADD COLUMN lifecycle_status TEXT;
ALTER TABLE ml_models ADD COLUMN qualification_id TEXT;
ALTER TABLE ml_models ADD COLUMN champion_flag INTEGER DEFAULT 0;
```

如实际表名不同，以当前 schema 为准。

---

# 十六、工艺指标表改造

现有图谱指标表建议增加：

```sql
ALTER TABLE cp_graph_node_metrics ADD COLUMN variable_type TEXT;
ALTER TABLE cp_graph_node_metrics ADD COLUMN variable_role TEXT;
ALTER TABLE cp_graph_node_metrics ADD COLUMN physical_dimension TEXT;
ALTER TABLE cp_graph_node_metrics ADD COLUMN standard_unit TEXT;
ALTER TABLE cp_graph_node_metrics ADD COLUMN is_manipulable INTEGER DEFAULT 0;
ALTER TABLE cp_graph_node_metrics ADD COLUMN can_econ_input INTEGER DEFAULT 0;
```

---

# 十七、索引建议

必须建立：

```sql
CREATE INDEX idx_batch_time ON production_batches(start_time, end_time);
CREATE INDEX idx_batch_process ON production_batches(process_id);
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
data_class = ASSUMED
runtime_mode = DEMO
```

不得迁移为生产事实。

## 18.2 历史 Excel 数据

保留来源：

```text
source_system = FILE_IMPORT
source_record_id = 文件名 + 行号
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

# 十九、SQLite 使用边界

SQLite 保留：

- 生产批次索引；
- 任务；
- 模型；
- 决策；
- 证据；
- 经济快照；
- 数据质量；
- 血缘。

不建议保存：

- 多年高频秒级 DCS 原始数据。

应保存：

- Historian 查询指针；
- 时间窗口；
- 数据摘要；
- 必要分析快照。

---

# 二十、迁移验收标准

数据库改造完成必须满足：

1. 生产数据与 Demo 数据可完全区分；
2. 任意关键数据能反查来源；
3. 任意批次能追踪原料和产品；
4. 任意预测能绑定模型版本；
5. 任意建议能绑定证据快照；
6. 任意经济结果能反查数量与单价；
7. 错误量纲不能产生金额；
8. Production 模型必须有 qualification；
9. 所有迁移脚本支持回滚或明确不可逆策略；
10. 旧系统主链功能无数据丢失。

