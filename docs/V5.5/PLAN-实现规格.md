# V5.5 · 决策可信闭环与实验工作流补强 — 详细解决方案

> **版本声明**：当前正式产品完整版本号为 **V1.1.5.4**，简称 **5.4**。本文件中的 **V5.5** 是研发规划代号，不等同于正式发布版本号。
> **状态源**：[list.md](list.md) 是唯一任务状态源；本文件负责设计、契约、DDL草案、验收与实施边界，不单独维护任务状态。
> **基线**：`main@69daee0`，迁移 v22，测试 852/0/17，`npm run verify` 全绿。

---

## 0. 目标、非目标与架构原则

### 0.1 目标

V5.5 解决五类已经由源码审计确认的问题：

1. DOE 优化方向和批量策略命名存在确定性错误或夸大。
2. DOE、HAZOP、SOP、MOC、scaleup 的研究级状态与审批留痕不完整。
3. 放大/DOE 有结果数据但没有轻量实验记录、样品、仪器、附件和复现实验底座。
4. ML 验证与可信度展示需要适配制造业时间/批次数据，而非只靠随机 KFold。
5. IPC、Renderer、CSP和业务外键仍有结构性技术债。

### 0.2 非目标

- 不建设完整 LIMS、MES、DCS、电子签章CA或实时控制系统。
- 不把 SQLite 改成服务端数据库。
- 不重写前端框架。
- 不把辅助算法输出提升为自动批准或自动控制指令。
- 不在没有领域公式、样本或验收数据的情况下继续堆机理模型。

### 0.3 关键原则

- **正确性优先于功能面**：A1 未修前不得扩 DOE。
- **事实留痕优先于漂亮状态**：状态必须可达、可解释、可追责。
- **复制新版本，不覆盖历史**：已签发SOP、已批准HAZOP、已完成实验和run manifest不可原地改写。
- **概率措辞必须有校准依据**：否则一律称指标、分数、排序或区间。
- **轻量接入**：实验记录作为现有任务/DOE/scaleup的公共底座，不再新建一个割裂的大中心。

### 0.4 V5.5 协同执行机制

本战线以 **GPT-5.6 为唯一技术主责和最终合并者**：后端、迁移、算法、IPC、测试、集成与验收均由 GPT-5.6 主导。Sonnet 仅承担已冻结契约后的少量纯渲染任务，例如 Drawer/Tab、表格、i18n 和静态UI测试；不得单独修改业务判定、安全边界、迁移或算法。

Terra、Luna、Sol 用于提高独立验证密度，而不是分散核心责任：

| 协作者 | 适用工作 | 努力程度 | 交付物 |
|---|---|---|---|
| Terra | DOE方向、区间口径、时间/分组验证、TrustScore的反例审查 | 高 | 反例集、验收结论、必要时独立测试文件 |
| Luna | ML在线临时环境、端到端矩阵、i18n、双主题与键盘可达性核验 | 中/高 | 可复跑测试步骤、截图/冒烟证据、缺陷清单 |
| Sol | v23 DDL/FK、升级演练、manifest确定性、发布清单 | 高/中 | migration drill、Hash/FK核验、发布证据表 |

努力程度：极高=跨层高风险实现与最终收口；高=完整业务/算法/迁移闭环；中=边界明确实现或验证；低=文案和定向检查。**Claude 不再是V5.5的资源依赖或审批前置。**

---

## 1. 波次 A：DOE 与预测区间正确性

### A1 DOE 优化方向修复

#### 当前缺陷

- `doe_campaigns.sense` 默认 `maximize`，UI也默认最大化。
- `DoeService.suggestNextRound()` 调用 `suggestSampling` 时未传 sense。
- Python `_expected_improvement()` 固定为最小化，且 `y_best=np.min(yh)`。

#### 新契约

```ts
type OptimizationSense = 'maximize' | 'minimize';

interface SuggestSamplingPayload {
  bounds: Record<string, [number, number]>;
  limits: Record<string, [number, number]>;
  acquisition: 'ei' | 'explore' | 'auto';
  top_k: number;
  target: string;
  process_code: string;
  sense: OptimizationSense;
}
```

Python端统一实现方向变换，不复制两套公式：

```python
direction = 1.0 if sense == 'maximize' else -1.0
mu_eff = direction * mu
y_best_eff = max(direction * y_history)
improvement = mu_eff - y_best_eff - xi
```

也可保留“最小化公式”，但必须将 maximize 的 `y`、`mu` 统一取负；两种实现只能选一种并通过镜像测试。

#### 验收

- 相同 `mu/sigma/history` 下，maximize 选择最大均值候选，minimize 选择最小均值候选。
- sense 缺失只为兼容旧调用，默认必须与 campaign 已存值一致；服务内部不得凭空默认覆盖数据库值。
- DOE convergence、历史最佳值、UI方向标签和ML采样方向四处一致。

### A2 批量策略诚实化

本期默认采用最小修复：

- `single_ei`：top_k=1。
- `ei_topk`：同一候选池按EI排序取Top-K，仅表示候选列表。
- `explore_topk`：按预测标准差排序。
- `interval_ood`：分位区间宽度与OOD边缘度组合。

只有实现顺序幻想值、局部惩罚、Kriging believer或真正qEI后，才允许使用 `batch_ei`/`qei` 命名。数据库历史值不改写，UI对旧值做兼容人语映射。

### A3 区间语义

新增统一展示结构：

```ts
interface PredictionIntervalView {
  low: number | null;
  high: number | null;
  method: 'quantile' | 'gpr_normal' | 'conformal' | 'fallback';
  nominal_coverage: number | null;
  calibrated: boolean;
  sample_count: number | null;
}
```

规则：

- XGBoost q10/q90 → nominal_coverage=0.80，名称“80%分位预测区间”。
- GPR mean±1.645σ → nominal_coverage≈0.90，名称“约90%正态预测区间”。
- Conformal → 使用实际配置的 nominal coverage；若校准样本不足，`calibrated=false`并明确提示。
- 禁止再用q10/q90字段名推断区间覆盖率；由method与nominal_coverage决定文案。

---

## 2. 波次 W：工作流与审批留痕

### W1 通用工作流日志

#### v23 DDL草案

```sql
CREATE TABLE workflow_action_logs (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type      TEXT NOT NULL,
  entity_id        INTEGER NOT NULL,
  action           TEXT NOT NULL,
  from_status      TEXT,
  to_status        TEXT NOT NULL,
  actor_user_id    INTEGER,
  actor_name       TEXT NOT NULL,
  actor_role       TEXT,
  note             TEXT,
  content_sha256   TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_workflow_entity
  ON workflow_action_logs(entity_type, entity_id, created_at);
```

`workflowService.transition()`必须接收允许跳转表、目标实体当前状态查询、业务更新函数和Hash计算函数，并在同一个SQLite transaction中执行。任何日志失败都必须回滚业务状态。

### W2 DOE 状态机

```text
active --complete--> completed --reopen(admin)--> active
```

完成条件：

- 至少有一个done run；
- 不存在用户决定保留但未处理的suggested run；
- convergence仅作建议，不自动完成战役。

完成后禁止新增推荐和修改历史结果；reopen不删除历史轮次，只恢复追加能力。

### W3 HAZOP 状态机

```text
draft → in_review → reviewed → approved
  ↑         │           │
  └─ return ┴── return ─┘
```

批准硬条件：

- `reviewed_count == row_count`；
- 每行至少保存最后复核人和复核时间；
- 研究内容Hash与审批动作绑定；
- approved后行不可直接编辑，只能复制为新研究版本。

建议给`hazop_rows`增加：`reviewed_by_user_id`、`reviewed_by_name`、`reviewed_at`。给`hazop_studies`增加：`version_no`、`parent_study_id`、`approved_by_user_id/name`、`approved_at`、`content_sha256`。

### W4 SOP版本链

新增列：

```sql
ALTER TABLE sop_documents ADD COLUMN parent_sop_id INTEGER;
ALTER TABLE sop_documents ADD COLUMN issued_by_user_id INTEGER;
ALTER TABLE sop_documents ADD COLUMN issued_by_name TEXT;
ALTER TABLE sop_documents ADD COLUMN issued_at TEXT;
ALTER TABLE sop_documents ADD COLUMN content_sha256 TEXT;
```

签发时对规范化后的`content_json`计算SHA-256；新版本通过`createRevision(issuedSopId)`生成draft副本，禁止直接UPDATE已签发记录。

### W5 职责分离

- MOC默认要求 requester_user_id != approver_user_id。
- 单机只有一个管理员时，可启用 `allow_self_approval_single_user=1`；启用、使用和关闭都必须写审计日志，报告显式标注“单人例外批准”。
- scaleup项目状态：active/completed/archived；有正在回录或风险评估未完成的run时不得completed。

---

## 3. 波次 E：实验记录与样品模型

### E1 v23数据模型

```sql
CREATE TABLE experiment_records (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  code                   TEXT NOT NULL UNIQUE,
  title                  TEXT NOT NULL,
  process_code           TEXT NOT NULL,
  status                 TEXT NOT NULL DEFAULT 'draft',
  owner_user_id          INTEGER,
  owner_name             TEXT,
  linked_task_id         INTEGER,
  linked_doe_campaign_id INTEGER,
  linked_doe_run_id      INTEGER,
  linked_scaleup_run_id  INTEGER,
  linked_batch_code      TEXT,
  protocol_name          TEXT,
  protocol_version       TEXT,
  started_at             TEXT,
  completed_at           TEXT,
  void_reason            TEXT,
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at             TEXT
);

CREATE TABLE experiment_samples (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_id     INTEGER NOT NULL,
  sample_code       TEXT NOT NULL UNIQUE,
  parent_sample_id  INTEGER,
  batch_code        TEXT,
  sample_type       TEXT,
  collected_at      TEXT,
  collected_by      TEXT,
  storage_condition TEXT,
  status            TEXT NOT NULL DEFAULT 'active',
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (experiment_id) REFERENCES experiment_records(id),
  FOREIGN KEY (parent_sample_id) REFERENCES experiment_samples(id)
);

CREATE TABLE experiment_measurements (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_id         INTEGER NOT NULL,
  sample_id             INTEGER,
  field_code            TEXT NOT NULL,
  value_number          REAL,
  value_text            TEXT,
  unit                  TEXT,
  method_code           TEXT,
  method_version        TEXT,
  instrument_code       TEXT,
  reagent_lot           TEXT,
  measured_at           TEXT,
  measured_by_user_id   INTEGER,
  measured_by_name      TEXT,
  source_task_id        INTEGER,
  source_measurement_id INTEGER,
  status                TEXT NOT NULL DEFAULT 'valid',
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (experiment_id) REFERENCES experiment_records(id),
  FOREIGN KEY (sample_id) REFERENCES experiment_samples(id)
);

CREATE TABLE experiment_attachments (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_id  INTEGER NOT NULL,
  sample_id      INTEGER,
  file_name      TEXT NOT NULL,
  local_path     TEXT NOT NULL,
  file_sha256    TEXT NOT NULL,
  mime_type      TEXT,
  file_size      INTEGER,
  attachment_type TEXT,
  created_by     TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (experiment_id) REFERENCES experiment_records(id),
  FOREIGN KEY (sample_id) REFERENCES experiment_samples(id)
);
```

约束说明：

- 附件只存路径与Hash；备份时要么明确包含附件目录，要么在报告中标记“附件未纳入备份”，不可假装完整。
- measurement必须满足value_number/value_text至少一个非空；数值必须是有限数。
- field_code优先引用field_dictionary现有字段，不允许业务用户手打编码。
- void只改状态和原因，不物理删除。

### E2服务与权限

新增`experiment.edit` Capability，8小时页面会话级复用。管理员可查看全部；operator默认只可访问owner_user_id等于本人或被显式分配的实验。任何completed/void记录禁止修改测量值。

### E3永久关联

- DOE回录结果时允许选择experiment/sample；`doe_runs.result_json`继续保留兼容视图，但真实来源写`source_measurement_id`。
- scaleup实测回录同理；`actual_json`增加source_measurement_id，不只保存source_task_id。
- batch genealogy可从experiment sample/batch生成边，但不得自动猜测没有批次码的关系。

### E4 UI

不新建平行大中心：

- DOE战役详情增加“实验记录”Tab/Drawer；
- scaleup run增加“关联实验/样品”入口；
- 任务详情增加只读关联实验列表；
- 表单全部为字段字典下拉、单位下拉、时间选择、仪器/方法文本或后续字典，不向用户暴露JSON。

---

## 4. 波次 R：不可变运行清单与复现

### R1 Run Manifest

```sql
CREATE TABLE decision_run_manifests (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type           TEXT NOT NULL,
  entity_id             INTEGER NOT NULL,
  task_id               INTEGER,
  input_snapshot_sha256 TEXT NOT NULL,
  model_version         TEXT,
  model_pool_sha256     TEXT,
  graph_snapshot_id     INTEGER,
  graph_sha256          TEXT,
  rule_set_sha256       TEXT,
  unit_set_sha256       TEXT,
  settings_json         TEXT NOT NULL,
  algorithm_version     TEXT,
  manifest_sha256       TEXT NOT NULL,
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(entity_type, entity_id)
);
```

规范化Hash输入必须固定键排序和数值格式，禁止直接对不稳定的`JSON.stringify(object)`结果做Hash。Manifest创建后无UPDATE接口。

### R2 同事务签封

- `scaleupService.runScaleup()`：run落库与manifest落库同事务；ML调用在事务外完成，最终写入事务内完成。
- DOE建议轮次：一批round创建完后，每条run均有manifest；部分失败整批回滚。
- What-if默认不持久化；只有用户点击“保存为决策快照”时才建manifest。

### R3 复现入口

“复现”不是覆盖历史，而是：

1. 读取manifest和当前环境；
2. 展示模型/图谱/规则/单位/设置差异；
3. 用户确认后复制为新草稿或新run；
4. 新记录写`source_manifest_id`并生成自己的manifest。

### R4 回流候选

实验完成并reviewed后只生成候选：

- `golden_batch_candidate`：需人工确认才调用现有pin逻辑；
- `model_calibration_candidate`：需人工确认才进入训练池；
- 候选被拒绝也要记原因，防止重复提示。

---

## 5. 波次 M：工业算法验证

### M1验证切分

新增训练配置：

```json
{
  "validation_mode": "group_batch",
  "validation_group_field": "linked_batch_code",
  "validation_time_field": "sampled_at",
  "validation_folds": 5
}
```

- random_kfold：仅适用于可认为独立同分布的样本。
- group_batch：同一批次不得跨训练/验证折。
- time_rolling：训练只使用验证窗口之前的数据。
- group/time字段缺失时不得静默退回random；返回明确warning并要求用户确认。

### M2区间校准

每个target保存：method、nominal_coverage、empirical_coverage、calibration_n、evaluation_n、split_mode。Conformal residual必须来自OOF或独立校准集；小样本in-sample回退只能标记`calibrated=false`。

### M3 TrustScore

- 修正D3为真正`sum(top3_abs_shap)/sum(all_abs_shap)`。
- TrustScore只称“可信度指标”，不显示“72%概率”。
- 按执行反馈把0–1分箱，展示每箱实际命中率/采纳率；样本不足不画校准曲线。

### M4诊断措辞

把`posterior`兼容字段保留给历史契约，新返回增加`relative_suspicion`；UI主展示后者。只有具备独立标注集、Brier score/校准曲线后，才能恢复概率口径。

### M5在线测试隔离

ML测试不得写仓库`ml/models`。建议支持环境变量`ML_MODEL_DIR`，测试启动时指向临时目录，复制最小fixture或现场训练；进程结束清理临时目录。在线矩阵至少覆盖：health、train、predict、reverse、DOE sense、scaleup、OOD、interval method。

---

## 6. 波次 G/Q：数据完整性、架构与发布

### G1外键和历史孤儿

SQLite对已有表补FK通常需要重建表。实施顺序：

1. 只读统计孤儿并输出修复报告；
2. 若无孤儿，在v23事务内重建并复制；
3. 若有孤儿，迁移硬停并保留升级前备份，不得静默删除；
4. `foreign_key_check`从“仅告警”升级为“V5.5新表/重建表硬失败，历史未触及表仍告警”。

### G2 Renderer首刀

- 驳回Drawer迁移`gwDrawer`，获得focus trap、Esc关闭、焦点归还。
- 新增data-action事件委托母本；禁止新页面继续扩大量内联onclick。
- 先在一页完成闭环，不全仓大爆改；刷新design-lint按文件基线，只降不升。

### G3 IPC与页面拆分

`ipc/ml.ts`建议拆成：

```text
ipc/ml-training.ts
ipc/ml-prediction.ts
ipc/ml-analysis.ts
ipc/ml-admin.ts
```

`page-ml-monitor.js`第一刀只拆纯HTML builder和格式化函数，不迁移全局状态/X6生命周期/权限逻辑，避免功能回归。

### G4版本口径

- 当前正式版本：`V1.1.5.4`。
- 简称：`5.4`。
- V5.5：研发战线代号，未发布前不得在“关于”、报告页脚、安装包或许可证中宣称正式版本。
- 正式发布前统一核对package、installer、报告、license payload、ReleaseChecklist和用户文档。

### Q1验收矩阵

| 场景 | 必测内容 |
|---|---|
| 全新安装 | v23完整建库、首启、demo、实验记录、工作流 |
| v22升级 | 升级前快照、v23原子迁移、数据保持、manifest/FK |
| 脏数据 | DOE/HAZOP/scaleup孤儿不得被静默删除 |
| DOE | maximize/minimize、EI/explore/auto、完成/reopen |
| HAZOP/SOP/MOC | 提交、退回、批准、签发、职责分离、Hash |
| 实验记录 | 样品、测量、附件Hash、作废、关联DOE/scaleup |
| ML离线 | 17项条件skip仍诚实，核心非ML功能不崩 |
| ML在线 | 现有skip激活，模型目录隔离，算法契约通过 |
| 安全 | operator越权、Capability、XSS、附件路径、日志 |
| UI | 中英双语、三主题、键盘可达、空态、无裸JSON/编码 |

---

## 7. 风险与回滚

| 风险 | 控制措施 |
|---|---|
| v23内容过多 | 单一负责人合包；DDL先评审；升级前自动备份；fixture覆盖v22/脏库 |
| 工作流让单机用户操作过重 | 支持单人例外，但必须显式配置和审计，不默认绕过 |
| 实验记录演变为完整LIMS | 严守四表轻量模型；仪器/方法主数据后续按真实需求接入 |
| ML在线测试污染模型 | `ML_MODEL_DIR`临时目录；测试结束清理；git status必须干净 |
| 旧报告/旧UI契约破坏 | 兼容读取旧status/strategy字段；新写统一新口径 |
| CSP改造范围失控 | 只做一页事件委托首刀，不在V5.5全仓重写 |

---

## 8. 完成记录

> 每项完成后追加：日期、ID、最终契约偏差、实际文件、测试增量、最终基线和验证限制。

- 2026-07-12 · INIT · 根据全系统源码审计建立V5.5实现规格；当前正式产品版本声明为 **V1.1.5.4（简称5.4）**；V5.5仅为研发任务代号。文档规划项，未修改产品代码。
- 2026-07-12 · A1/A2 · GPT-5.6 + Terra · DOE campaign `sense` 已贯穿服务、ML bridge 与 GP-EI；独立候选 Top-K 策略改为 `ei_topk`，不再伪称 qEI · 新增 `ml/tests/test_gpbo_sense.py`；Python 定向测试、`py_compile`、`npm run build` 通过。
- 2026-07-12 · A3 · GPT-5.6 + Sonnet · 预测页按区间方法和名义覆盖率展示；q10/q90 固定为中心80%分位区间，未知语义不再虚称90% · `node --check` 与 `npm run i18n:check` 通过。
- 2026-07-12 · W1/W2 · GPT-5.6 · v23 新增原子工作流动作日志与稳定内容Hash服务；DOE 已实现 active→completed→active、收官条件、管理员 reopen、完成后禁止推荐/回录及页面入口 · `npm run build`、`node --check page-doe-center.js`、`npm run i18n:check` 通过；全套迁移/流程回归待 Q1 合并执行。
- 2026-07-12 · M5（第一阶段）· GPT-5.6 + Sol · ML 服务共享模型根目录支持 `ML_MODEL_DIR` 覆盖，默认仍为仓库原目录，在线测试可使用临时目录 · `test/v55-m5-ml-model-dir.py`、Python `py_compile` 通过；完整在线矩阵待后续启动临时服务执行。
- 2026-07-12 · W3/W4/W5 · GPT-5.6 + Sol · HAZOP 研究级审批与修订草稿、SOP 不可变签发/版本链、MOC 职责分离与放大项目生命周期已落地；状态改变均写工作流审计 · 独立 Electron 回归通过。
- 2026-07-12 · E1–E4/R1–R4 · GPT-5.6 + Sonnet/Sol · v23 实验记录/样品/测量/附件/候选/Manifest 底座、DOE/放大关联 Drawer、回流候选和只读运行清单已落地；What-if 显式保存也同事务签封 · 静态、Electron 与迁移回归通过。
- 2026-07-12 · M1–M4/A4 · GPT-5.6 + Terra/Sonnet · 分组/时间验证、隔离式区间校准、TrustScore Top-3 SHAP 指标、执行反馈分箱事实报告及诊断相对怀疑度已落地；所有概率措辞受限于校准证据 · Python/Node 定向回归通过。
- 2026-07-12 · G1–G3 · GPT-5.6 + Sol/Sonnet · 引用完整性只读扫描、Drawer/事件委托首刀、ML 训练 IPC 拆分完成 · `npm run design:lint` 与静态/独立回归通过。
- 2026-07-12 · Q1 · GPT-5.6 + Terra/Luna/Sol · V5.5 代码与产品验收收口：`npm run verify` 通过（852 passed / 0 failed / 17 ML离线条件跳过），中英文 16 页 UI 冒烟通过（0 failures / 0 warnings）；定向 Node、Electron、Python 回归均通过。G4 的云端历史密钥轮换/吊销、许可证签发与发行分发仍需持钥责任人完成，故不得将 V5.5 宣称为正式发布完成。
- 2026-07-13 · G4（仓库内收口）· GPT-5.6 + Sol 审计 · 建立 `product-version.ts` 作为正式展示版本唯一来源；状态栏、升级页、原生关于窗、PDF/Word 统一显示 **V1.1.5.4（5.4）**，技术包仍保留 Electron Builder 所需三段 SemVer `1.1.5`；升级包文件名兼容四段展示版本。新增 `test/v55-g4-product-version-static.js`；该定向测试、`npm run verify`（852/0/17）及中英文 UI 冒烟（16+16页，0/0）通过。G4 外部密钥、许可证、签名发行事项未完成，状态保持进行中。
- 2026-07-13 · G4（发布确认）· 持钥/发布责任人确认历史云端 API 密钥已轮换并吊销旧凭据，许可证私钥核查/吊销清单/新许可证分发已完成，正式安装包版本显示、签名与发放渠道已确认；`RELEASE-CHECKLIST.md` 全项闭合。V5.5 的 27 项任务与规定验收门均已完成。
