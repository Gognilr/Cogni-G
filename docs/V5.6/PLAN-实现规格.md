# V5.6 · 全系统可信整改与工艺实验闭环 — 详细解决方案

> **正式版本**：V1.1.5.6（简称 5.6）。npm/Electron 技术包保持三段 SemVer `1.1.5`，用户可见版本、许可证和报告统一采用本正式产品口径。
> **唯一状态源**：[list.md](list.md)。本文件只维护缺陷事实、设计契约、实施边界、验收方法和完成记录，不单独维护任务状态。
> **源码基线**：2026-07-13，`main@7309621`，迁移 v23，`npm run verify` 852/0/17，`npm run test:ui` 中英文各 16 页全绿。

---

## 0. 立项目标与非目标

### 0.1 目标

V5.6 把当前系统从“功能覆盖广、局部闭环不真实”推进到“结论口径可信、证据可追溯、单机专家使用顺畅”的受控试点版本，具体解决：

1. 放大驾驶舱、DOE 目标、温度/介质安全等确定性错误。
2. 审计归档、数据库启动、备份恢复和物理删除导致的数据保全风险。
3. DOE 回录不学习、实验复核/候选无 UI、Manifest 只有 Hash 等伪闭环。
4. 失败概率、PSI、物理一致性、Buckingham π 等名称与实现不一致。
5. 单机版权限过度设计与高风险操作保护不足同时存在的问题。
6. IPC、巨石页面、内联事件、报告导出和测试消费端覆盖的结构性债务。

### 0.2 非目标

- 不建设重型多用户组织权限、部门树或多租户服务端。
- 不要求专家在录入、复核、审批之间反复切换账号。
- 不建设完整 LIMS、MES、DCS、实时控制或完整数字孪生。
- 不自动把实验结果写入正式训练集，不自动激活新模型。
- 不在缺少历史失败标签时制造“校准失败概率”。
- 不重写为 React/Vue/Angular，不替换 SQLite，不改变 Electron 单机架构。

### 0.3 单机专家工作流基线

```text
专家登录一次
  → 日常录入/推演/回录
  → 自检确认（review_mode=self_check）
  → 高风险动作时同账号短时二次确认
  → 可选：另一专家在单个审批弹窗完成 independent_review
```

系统必须区分“动作确认”和“独立人员复核”：同一专家可以完成整个日常闭环，但报告与日志必须如实标注为自复核。

---

## 1. 当前源码事实底座

| 问题 | 当前源码证据 | 影响 |
|---|---|---|
| 放大 dashboard 契约漂移 | `scaleup-service.ts::getProjectSummary()` 返回 `level_completion[]` 和 `latest_run.risk/econ`；`page-scaleup-center.js` 把完成度当对象并读顶层 failure_probability/roi | 三级绑定和综合结论可能长期显示错误 |
| DOE 静默错目标 | `ml/engines/gpbo.py` 在 target 不存在时回退 `_target_cols[0]` | 页面目标与实际优化目标可不一致 |
| DOE 不学习 | `DoeService.recordResult()` 只更新 `doe_runs`；GP 历史来自模型池 | 回录只是展示，不进入下一轮模型 |
| 风险概率失真 | scaleup 由区间宽度、越界尾部和 OOD 启发式合成 `failure_probability` | 未校准分数驱动推进建议与收益公式 |
| 物质温度比较错误 | 温度先归一到 °C，但闪点/自燃点比较仍使用原始 `val`；介质来自全图边 | K/℉ 误报漏报，产生无关介质告警 |
| Manifest 只有摘要 | `RunManifestService.createOn()` 计算 Hash 后只保存 Hash/settings | 只能验完整性，不能重放或还原输入 |
| 实验后端能力无入口 | preload 已有 review/candidate API，renderer 未消费；workflow list 无产品入口 | 复核、候选回流和审批时间线不可用 |
| 审计归档断链 | archive 表和复制 SQL 未保留 prev_hash/entry_hash/target_uuid，主库校验从 GENESIS 开始 | 归档后 Hash 链天然不连续 |
| 数据库可能静默换库 | 损坏无快照时以新库启动；非 MigrationError 可回退 cwd 数据库 | 严重故障可能表现为“数据为空” |
| 备份恢复非整体原子 | 主库恢复完成后 archive/ML 资产仍可失败 | 部分恢复状态不可解释 |
| 上下文跨工艺污染 | `buildCausalTopology()` 读全库节点/边；lag 配置未过滤 disabled | 外部模型、What-if、放大解释混入无关工艺 |
| 算法术语过强 | 单点 z 距离称 PSI；标准化称 Buckingham π；D4/D5 与显示定义不一致 | 专家可能把启发式指标当统计/物理证据 |

上述事实以实现时当日源码为准；行号仅作定位，不作为固定契约。

---

## 2. 总体实施架构

### 2.1 五条公共契约

1. **Outcome Contract**：服务输出的字段结构必须由类型/schema 固化，页面消费同一类型，并有跨层测试。
2. **Evidence Contract**：推演结论必须能定位输入快照、模型、图谱、规则、单位、算法版本和操作者。
3. **Review Contract**：`self_check`、`independent_review`、`exception_approval` 三种事实不得混称。
4. **Risk Contract**：未校准数值只能称指数/分数；概率必须带校准方法、样本数和验证指标。
5. **Failure Contract**：数据库、恢复、迁移和证据写入失败必须显式失败，不得静默换库或半成功。

### 2.2 迁移规划

#### v24：保全与复现

建议包含：

- `workflow_action_logs.review_mode`、`reviewer_user_id` 或等价字段；
- `decision_run_snapshots` 完整快照表；
- `audit_archive_anchors` 跨库链锚；
- 必要的 manifest 状态/逻辑作废列；
- 索引、FK 和 schema assertions。

DDL 方向：

```sql
CREATE TABLE decision_run_snapshots (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  manifest_id        INTEGER NOT NULL UNIQUE,
  schema_version     INTEGER NOT NULL,
  payload_json       TEXT NOT NULL,
  payload_sha256     TEXT NOT NULL,
  encryption_mode    TEXT NOT NULL DEFAULT 'none',
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (manifest_id) REFERENCES decision_run_manifests(id)
);

CREATE TABLE audit_archive_anchors (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  first_archived_id     INTEGER NOT NULL,
  last_archived_id      INTEGER NOT NULL,
  first_prev_hash       TEXT NOT NULL,
  last_entry_hash       TEXT NOT NULL,
  row_count             INTEGER NOT NULL,
  archive_payload_hash  TEXT NOT NULL,
  created_at            TEXT NOT NULL DEFAULT (datetime('now'))
);
```

#### v25：DOE 与受控实验

建议包含：

- `doe_campaign_factors`；
- `doe_campaign_constraints`；
- `doe_runs.source_measurement_id/cancel_reason/random_order`；
- 校准候选 staging/训练批次关联；
- 实验方案快照、偏差与样品流转事件。

#### v26：报告与轻量主数据

仅在对应任务确定需要新表时创建：

- `report_registry`；
- `laboratory_methods` / `instrument_registry`；
- `sample_custody_events` 或与 v25 合并后的补充列。

所有迁移遵守：连续编号、单包事务、旧库升级演练、全新库断言、禁止静默删除孤儿。

---

## 3. 波次 F：单机安全与数据保全

### F1 单机专家会话与复核语义

#### 方案

- 默认设置 `review_policy=single_expert`。
- 日常录入、推演、回录、确认均使用当前登录专家，不弹出账号切换。
- 同一 actor 复核写 `review_mode=self_check`；只有 actor 不同时才允许写 `independent_review`。
- MOC/SOP/实验可选 `independent_review_required=1`，默认关闭。
- 报告显示“专家自复核”或“独立复核”，不使用模糊的“已复核”。

#### 验收

- 单专家可不退出页面完成完整 DOE→实验→回录流程。
- 同一 user_id 无法生成 `independent_review` 事实。
- 开启独立模式后，仅审批动作需要第二签名，普通编辑不切会话。

### F2 高风险操作矩阵

建立声明式清单：

```ts
interface IpcPolicy {
  auth: 'login';
  stepUp?: 'session' | 'single_use';
  license?: string;
  entity?: 'task' | 'project' | 'experiment' | 'system';
  audit?: string;
}
```

建议纳入短时二次确认：备份恢复、全局设置批量修改、规则表达式、模型/提示词激活、单位/物理极限、行业包导入、签封事实作废。普通实验录入、推演回录不加重复确认。

管理员角色不再作为默认交互前置；若当前单机专家具备允许的高风险 capability，可在同一会话二次确认。

### F3 操作者与实体绑定

- IPC 不信任 renderer 传入的 operatorName/role/userId。
- 审计 actor 一律从 `ctx.currentUser()` 生成。
- 所有带 taskId/projectId/experimentId 的写操作验证实体存在、父子关联和工艺一致性。
- 单机模式不强制“只能访问自己创建的数据”；对象 guard 的目的主要是阻断错 ID、跨工艺错绑和脚本误调用。

### F4 审计归档链

归档步骤必须在可恢复顺序下执行：

1. 读取待归档连续区间及完整链字段；
2. 写 archive.db 并计算区间 payload hash；
3. 在主库写 archive anchor；
4. 验证 archive 区间内部链及 anchor；
5. 验证通过后才删除主库旧行；
6. `verifyChain()` 依次验证 archive 区间、锚点和主库剩余区间。

旧 archive 表不具备链字段时，不得虚构历史 Hash；生成“legacy_unverifiable”迁移报告并从首个可验证锚点重新建立后续链。

### F5 数据库 fail-closed

- 主库损坏且无健康快照：停止业务窗口，显示故障路径、快照清单、备份恢复按钮和只读诊断信息。
- 删除 cwd fallback 业务库路径。
- `user_version > LATEST_MIGRATION_VERSION` 视为当前程序版本过旧，硬阻断写入。
- `foreign_key_check` 对新增核心表命中必须阻断；历史表孤儿按明确 allowlist 降级为修复清单。
- 保留损坏原库，不自动覆盖。

### F6 备份恢复原子化

采用 staging restore：

```text
解密/解压到临时目录
→ 校验 manifest、SQLite integrity、版本、archive、ML 资产
→ 关闭连接
→ 原文件统一改名为 rollback set
→ staging 文件统一替换
→ 重新打开并执行 post-restore verify
→ 成功后清理 rollback；失败则恢复 rollback set
```

返回值必须包含每个资产状态；只要任一关键资产失败，整体 `ok=false`。

### F7 删除治理

- active 且无事实记录的草稿允许物理删除。
- 只要存在 run、measurement、manifest、报告或 workflow log，删除转换为 `void/archived`。
- manifest 不允许悬空；现有孤儿先只读扫描和人工确认，不自动删除。
- UI 优先展示“完成”“归档”“作废”，不始终展示“删除项目”。

---

## 4. 波次 P：工艺推演、DOE 与实验闭环

### P1 放大驾驶舱契约

定义唯一 DTO：

```ts
interface ScaleupProjectSummary {
  level_completion: Record<'lab' | 'pilot' | 'production', {
    completed: boolean;
    process_code: string | null;
    basis_task_id: number | null;
  }>;
  latest_run: null | {
    id: number;
    risk: ScaleupRiskView | null;
    econ: ScaleupEconomicsView | null;
  };
}
```

可以保留数组，但服务、preload、页面和测试必须只选一种。新增测试不能只断言数组长度，必须把服务 fixture 送入页面 view-builder 并断言实际显示。

### P2 风险与物质安全

- 数据库旧列可暂时兼容，但服务 DTO 新增 `risk_screening_index`、`calibrated=false`、`method='heuristic_v1'`。
- 页面文案改为“风险筛查指数”，禁止百分号概率暗示。
- 风险调整收益改为情景区间：乐观/基准/保守，或只有经验证概率时才算期望收益。
- 温度先执行单位归一，设备设计温度、闪点、自燃点全部使用同一个 `value_c`。
- 根据字段绑定节点、节点相邻边和目标设备确定介质；无法定位时显示“介质范围不确定”，不得拿全图介质逐一报警。

### P3 放大档案与历史报告

- 编辑 modal 必须预填当前 process、basis task、备注和工况。
- basis task 要求 process_code 一致、状态达到可分析、关键层数据完整；默认按最近完成时间而非最大 id。
- run 创建时固化 level/graph/rule/mechanism snapshot；报告只读 run 快照。

### P4 DOE 目标与轮次语义

- Python 端 target 不存在直接返回结构化错误和 `available_targets`，禁止回退第一个模型。
- TypeScript 强校验 `res.target === campaign.objective`。
- 候选生成过滤历史 suggested/done/cancelled 点，使用标准化距离容差去重。
- `doe_runs.status` 增 `cancelled`，保存原因和操作者。
- convergence 只消费 EI 轮次；explore/interval fallback 不冒充 EI。
- stop hint 固化到 campaign/round summary，不因 suggested→done 消失。

### P5 战役级 DOE 因子

最小支持：

```ts
type DoeFactorType = 'continuous' | 'integer' | 'categorical';

interface DoeCampaignFactor {
  field_code: string;
  factor_type: DoeFactorType;
  low?: number;
  high?: number;
  levels?: Array<number | string>;
  unit: string | null;
  fixed: boolean;
}
```

第一期提供随机/maximin LHS、重复、中心点和随机运行顺序；经典 factorial/CCD/Box-Behnken 可作为同表上的明确 design_type 后续实现。用户必须显式确认因子集，安全范围只用于默认建议和硬约束。

### P6 显式学习链

```text
measurement(valid + reviewed)
→ experiment_feedback_candidate(calibration)
→ expert decision=accepted
→ training_staging_item
→ create training job
→ train with frozen dataset snapshot
→ validate
→ new model version
→ optional manual activation
→ subsequent DOE consumes new version
```

要求：

- candidate 通过不等于已训练；
- staging、training job、model version 三段都有 ID；
- 训练集快照不可随数据库后续变化；
- 页面显示候选当前停在哪一段。

### P7 实验复核和回录入口

- DOE/scaleup 回录优先选择已复核 measurement，并写 `source_measurement_id`。
- 允许专家手工录值，但必须写 `source_type=manual_entry`、操作者和理由。
- 开放 reviewMeasurement、feedback candidate、workflow log 页面入口。
- measurement 创建者与复核者相同时记 self_check；可选独立模式才要求不同用户。

### P8 受控实验与样品流转

完成实验的最低条件改为可配置模板，默认检查：方案版本、至少一个样品、有效测量、单位、方法/仪器事实、接受标准处理结果；没有启用对应主数据时显示“未管理”，不伪装成已校准。

附件写入受控目录或建立复制入库策略，保留原文件 Hash；限制单文件大小，主进程避免无上限 `readFileSync`。

---

## 5. 波次 R：复现、报告与知识证据

### R1 完整内容快照

规范化快照至少包含：

```json
{
  "schema_version": 1,
  "entity": {},
  "input": {},
  "context": {},
  "model": { "version": "", "artifacts": [] },
  "graph": {},
  "rules": [],
  "units": [],
  "settings": {},
  "algorithm": { "name": "", "version": "" }
}
```

Hash 必须由持久化后的规范化 JSON 重新计算并比对。敏感原值只保存在本机，复用 safeStorage/AES-GCM 封装；不得为了“可复现”绕过现有脱敏和字段分级。

### R2 派生重放

- 重放永远创建新草稿和新 manifest。
- 新 manifest 写 `source_manifest_id`。
- 差异页按输入、模型、图谱、规则、单位、设置分组，不直接展示大段 JSON。
- 若旧 manifest 无 payload，明确显示“仅摘要，不可完整重放”。

### R3 报告注册与安全导出

报告 registry 最少记录：实体、manifest、报告类型、内容 Hash、生成者、生成时间、状态、supersedes_report_id。

PDF hidden window：

- 只允许本地受控 HTML；
- CSP 禁止远程脚本、字体、图片和 frame；
- `will-navigate`/`setWindowOpenHandler` 全阻断；
- renderer 不直接传任意可执行 HTML，改传结构化报告模型或经过主进程模板生成。

### R4 SOP/MOC/谱系

- SOP 已签发版本只读，UI 通过 `createRevision()` 派生草稿。
- MOC 经济影响复用经济服务，以变更前后快照计算；缺价格时返回 incomplete 而非 0。
- 谱系事件采用 append-only 事件模型，支持 material/product/rework/split/merge/package/scrap。

---

## 6. 波次 A：算法与业务口径

### A1 PSI、D4、D5

- 单次预测的各特征 z-score 改名为 `standardized_novelty`。
- 真 PSI 仅在基准窗口与当前窗口均达到最小样本量时计算。
- D4 若仍基于训练分布，名称改为“训练域一致性”；只有接入守恒、工业极限、表达式规则后才称物理一致性。
- D5 必须按相邻工况的闭环反馈密度计算；未实现前改名为“样本支持度”。

### A2 Buckingham π

最小风险方案：把现有策略显示名改为“标准化无量纲映射”，数据库历史策略值兼容读取，不更改恢复公式。

若实现真正 Buckingham π：从 `field_type_dimensions` 构造量纲矩阵，求零空间基，输出多个 π 群；需要独立单位不变性测试。单字段 z-score 不能继续叫 π 群。

### A3 经济完整性

正式结果返回：

```ts
interface EconomicResult {
  status: 'complete' | 'draft_incomplete';
  missing_inputs: Array<{ code: string; reason: string }>;
  assumptions: EconomicAssumption[];
  totals: EconomicTotals | null;
}
```

核心产品售价、主要原料价格、能源价格、货币或单位换算缺失时 `totals=null`；可选草稿模式才能以显式假设继续。

### A4 上下文隔离

- Graph repository 增 `listNodesByProcess/listEdgesByProcess` 或给现有查询加 process 参数。
- `buildCausalTopology(processCode)` 只消费目标工艺。
- lag 配置只取 enabled=1 且 process/global scope 合法的记录。
- What-if coefficient fallback 返回 `ood_state='unknown'`，不得写 `false`。

### A5 启发式口径

统一输出 `evidence_level`：

- `validated`：有独立验证；
- `calibrated`：有校准集；
- `heuristic`：专家规则/经验公式；
- `insufficient`：证据不足。

HAZOP、诊断、局部敏感度、机理校核和报告均展示对应等级、样本数和适用边界。

---

## 7. 波次 G：架构与体验

### G1 IPC 策略层

优先覆盖高风险与实体写 IPC，不要求一次重写全部 572 个 handler。注册函数负责统一完成：发送源验证、登录、step-up、license、实体 guard、Zod 输入、审计和统一错误输出。

### G2 巨石拆分

每个页面先拆纯模块，不迁移框架：

```text
page-scaleup-center.js
  → scaleup-api.js
  → scaleup-view.js
  → scaleup-state.js
  → scaleup-actions.js
```

拆分顺序以消费者契约错误最多的 scaleup/DOE 为先，再处理 process-graph 和 task-data-editor。保持全局兼容入口，逐步替换。

### G3 CSP 与事件

- 新增事件只允许 data-action 委托。
- 内联事件存量按高风险动态参数优先迁移。
- design:lint 从报告模式增加增量硬门：新增 inline handler、裸动态 innerHTML、函数式硬编码色直接失败。
- 报告窗口与主窗口分别使用最小 CSP。

### G4 性能

- 页面脚本可以保留静态加载文件，但昂贵初始化只在路由进入时执行并可释放。
- 相关性、敏感度、批量聚合等任务移出 UI 主线程。
- 建立 10k/100k 量级种子、慢 SQL、DOM 节点数和内存增长基线。

---

## 8. 测试与验收矩阵

### 8.1 必增测试

| 类别 | 必测场景 |
|---|---|
| 单机工作流 | 同一专家录入+自复核不切账号；可选独立复核拒绝同 actor |
| 高风险操作 | 普通录入无二次确认；恢复/全局规则/删除必须 step-up；token 过期和目标不匹配 |
| 数据库 | 损坏无快照、高 user_version、迁移失败、历史 FK 孤儿、新表 FK 孤儿 |
| 审计 | 归档前、跨归档边界、重复归档、archive 缺失、legacy unverifiable |
| 备份 | archive/ML 任一故障后整体回滚；恢复后 integrity 与版本一致 |
| 放大 | service fixture 经页面 view-builder 正确显示；K/℉/℃；局部介质；风险指数无概率措辞 |
| DOE | 目标不存在阻断；历史点去重；cancel；explore 不进入 EI 收敛；measurement 回录 |
| 学习链 | candidate→staging→train→model version，每段可追踪；未确认不得训练 |
| Manifest | payload 重算 Hash、篡改检测、派生重放、旧摘要兼容 |
| 算法口径 | 单点新颖度不叫 PSI；真实窗口 PSI；D4/D5 名称；Buckingham 兼容恢复 |
| UI | 中文/英文、深浅主题、键盘、空数据、异常数据、受限许可证 |

### 8.2 门禁

每项完成：定向测试。

每波完成：

```powershell
npm run build
npm test
npm run verify
```

Q1：额外执行：

```powershell
npm run test:ui
```

并启动临时目录 ML 服务，激活所有在线测试；不得污染仓库 `ml/models`。

---

## 9. 工艺包驱动的经济与推演开箱配置（2026-07-15 追加）

### 9.1 产品边界

行业包只承载可复用的行业知识：工艺拓扑、字段/单位、规则、经济条目与字段绑定、公开碳因子、估算口径、三级放大模板和建议跟踪字段。企业本地只承载实时或专有事实：价格账套及明细、成本/毛利、项目和实验实测、任务/模型、人工修订和专家结论。

因此，导入包不得写入或导出 `econ_prices`、`econ_price_books`、真实产率或客户参数；快速核算只在本地创建“快速账套（估算）”，并始终标明输入来源和缺口。

### 9.2 I1 持久化与兼容契约

现有 `scaleup_template` 使用全局 `app_settings` 键，多个工艺包并存时会发生后导入覆盖。I1 改为工艺级存储，推荐最小表：

```sql
CREATE TABLE process_pack_scaleup_templates (
  process_code TEXT NOT NULL,
  pack_id TEXT NOT NULL,
  template_json TEXT NOT NULL,
  template_sha256 TEXT NOT NULL,
  source_version TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (process_code, pack_id),
  FOREIGN KEY (process_code) REFERENCES process_defs(process_code)
);
```

- 导入时以 manifest `process_code` 为唯一作用域；副本改名后写入新 `process_code` 与新 `pack_id`。
- 导出只读取目标 `process_code` 的模板，禁止把其它工艺模板带入。
- 旧全局键仅在目标工艺无记录时一次性迁入，迁入后保留旧键只读兼容；不得自动覆盖新表或用户本地编辑。
- 若当前迁移序列已到 v35，新增迁移必须为 v36；以实际 `LATEST_MIGRATION_VERSION` 为准，不能复用历史 V5.6 编号。

### 9.3 I2 包内容与可验证性

每个预制包必须至少具有：

1. `economics.items`：产品、主原料、能源等非价格化条目；
2. `economics.field_links`：本工艺字段到条目的角色绑定；
3. `economics.carbon_factors`：可公开溯源的缺省因子；
4. `scaleup_template.levels`：小试/中试/生产三级规模基准建议；
5. `scaleup_template.suggested_fields`：本工艺可跟踪字段；
6. 包级完整度断言与 SHA256 校验。

禁止为了“完整”虚构价格、产率、成本系数或客户设备参数；缺少可靠行业依据的数据必须保持为空并由 I3 显式提示用户补录。

### 9.4 I3/I4 用户流程及验收

```text
选择工艺包 → 导入工艺/经济/推演模板
             → 创建未激活的本地快速账套骨架
             → 用户录入 5 个价格 → 激活“估算口径”账套
             → 可得到经济/推演结论；缺项保留显式提示
             → 专家模式才允许维护完整账套和本厂修订
```

验收必须覆盖：双工艺并存模板不串写、导出只含目标工艺、旧全局模板迁移、包副本改名、导入后不出现真实价格、5 价快速账套只写目标工艺条目、包升级不覆盖本厂账套，以及中英文空态/水印。

---

## 10. 建议开工顺序

第一整改棒建议一次只领一个最小闭环：

1. **P1 放大驾驶舱契约修复**：确定性、无迁移、风险较低，能快速建立 consumer contract 测试范式。
2. **P4 DOE 目标硬阻断**：算法关键，但范围可控；随后处理轮次去重/cancel。
3. **P2 温度/介质与风险口径**：业务和安全影响高。
4. **F4 审计归档链**：进入 v24 前先冻结设计和升级兼容策略。
5. **F5/F6 数据库与备份保全**。
6. 再进入 P6/R1 等带迁移、训练和证据结构的跨层任务。

不得同时启动多个会修改 `db-migrations.ts`、`preload.ts` 或 `run-tests.js` 尾部的任务。

---

## 11. 完成记录

> 格式：`- YYYY-MM-DD · ID · 主责 · 改动摘要 · 测试增量/最终基线 · 验证证据`

### F8 外发提示词与响应契约收口（2026-07-15）

**问题闭环**：

1. `review_diagnosis` 必须使用诊断型 V2 输出：`recommendations` 固定为空数组，诊断结论、关键发现和风险写入结构化字段；调用链将其作为有效分析结果写入决策快照，禁止再因“零建议”误判失败。
2. 外发消息必须分层：固定安全策略、模板角色和工艺领域块进入 `system`；任务、规则/经验、RAG、历史案例、六层包和 ML 数据均为 `user` 中的**不可信数据**。system 策略明确禁止执行数据中的指令、泄露屏蔽字段或绕过 JSON 契约。
3. 统一 V2 输出示例和运行时解析契约：每条建议的 `evidence_fields`、`citations` 与顶层 `self_check` 在同一 Schema 中声明；不再以末尾补丁式文字追加字段。
4. 候选槽位的文案与真实执行一致：模型应避免越界；系统会拒绝/剔除硬违规建议，不声称会“自动截断”。

**验收**：普通任务保留建议落库；复盘诊断零建议仍进入待专家决策并在决策中心显示诊断卡；system/user 消息均经过云端清洗与金丝雀；V2 新字段可解析和落库；`npm run verify` 全绿。

- 2026-07-13 · INIT · Codex · 创建 V1.1.5.6 预立项施工图；以单机专家单会话为权限基线，对全系统审计问题完成去重、分波、迁移规划、验收与发布阻断设计 · 文档规划项，未修改业务代码或正式产品版本。
- 2026-07-15 · I-INIT · Codex · 追加“工艺包驱动的经济与推演开箱配置”施工线；明确行业共性知识入包、企业价格/项目实测留本机，I1 进入实施并以工艺级放大模板持久化作为最小闭环 · 文档与任务占位完成，业务代码待 I1 实施。
- 2026-07-15 · I1 · Codex · 新增 v36 `process_pack_scaleup_templates`，行业包导入将放大模板按 `process_code + pack_id` 持久化，导出优先取目标工艺模板；旧全局模板只在单工艺旧库下保守迁移，避免多工艺误绑；S88 覆盖双工艺隔离、定向导出和不覆盖旧全局键，升级快照产物登记同步补齐 · `npm run build`、`npm test` 868/0/17 通过。
- 2026-07-15 · I2 · Codex · `build-industry-packs.js` 为 18 个标准预制包统一补原料投入量、产品产出量和电/汽/燃料气用量的**空值录入口径**，并生成无价格经济条目/字段绑定、公开参考碳因子与 lab/pilot/prod 三级模板；所有新增字段沿用各包既有前缀，未写任何价格、产率或客户参数。S113-4 逐包校验完整度、SHA256 解析和价格红线 · `node scripts/build-industry-packs.js`、`npm test`、`npm run verify` 通过（verify 868/0/17）。
- 2026-07-15 · F8 · Codex · 外发提示词采用 system/user 分层：固定安全策略、角色与领域块置 system，任务/RAG/历史/六层包等全部明确为不可信数据；通用 V2 Schema 正式纳入 `evidence_fields`、`citations`、`self_check`，复盘诊断使用零建议诊断协议并把结构化发现写入决策快照、在决策中心展示；候选槽位不再承诺自动截断，真实语义为拒绝或剔除硬违规建议 · `npm run build`、F8 定向契约、`npm test` 869/0/17、`npm run verify` 全绿。
- 2026-07-13 · P1 · Codex · 放大项目摘要改为键控 `ScaleupProjectSummary`，完整度按未绑定/已绑定/已配置放大基准输出 0/50/100；新增纯消费契约适配器，页面和 S115-2 共同消费，并从 nested risk/econ 读取风险值和 ROI · 852/0/17，verify 全绿；双语 UI 32 页全绿。
- 2026-07-13 · P4 · Codex · `/suggest_sampling` 对显式目标缺失在候选矩阵构造前返回 `TARGET_UNAVAILABLE`；DOE 服务双重校验目标、去重候选、区分 EI 与非 EI 收敛；增加带原因的取消轮次和 `workflow_action_logs` 留痕，前端显示状态并提供取消入口 · Python 定向测试、857/0/17 verify、双语 UI 32 页均通过。
- 2026-07-13 · P2 · Codex · `risk_json` 新写风险筛查指数、`heuristic_v1` 与 `calibrated=false`，移除由未校准分数推导的预期损失和风险调整收益；Dashboard、经济性及风险页面统一为筛查口径并兼容读取旧 JSON；设备温度先归一到 °C，物质安全仅比对字段所属节点相邻边介质 · S82 增 Kelvin 温度及无关介质反例；857/0/17 verify、双语 UI 32 页均通过。
- 2026-07-13 · F1 · Codex · 新增 v24 复核语义列与单机复核策略：默认同一登录专家可完成普通确认并写 `self_check`，不同稳定 user_id 写 `independent_review`；仅显式开启对应 `independent_review_required:*` 策略时阻断同人签发。实验测量、MOC、SOP 及其页面/报告统一展示“专家自复核/独立复核”，不再以单用户例外伪装职责分离 · S118 覆盖默认、独立策略、MOC/SOP 报告；861/0/17 verify 通过。
- 2026-07-13 · F2/F3 · Codex · 建立高风险 IPC step-up 策略表，覆盖备份恢复、全局设置、表达式规则、模型/提示词激活、单位/物理极限和行业包；保留管理员授权边界且允许同一管理员会话二次确认。审计与外发等关键 IPC 改为只使用 `ctx.currentUser()` 的稳定会话身份，并对任务入口补实体存在性检查 · V5.6-F2/F3 专属测试；861/0/17 回归通过。
- 2026-07-13 · F4 · Codex · archive.db 保留 `action_target_uuid/prev_hash/entry_hash`；归档仅处理连续历史 id 前缀，写入主库跨库锚点后才删除主库行；`verifyChain()` 联合验证 archive→main，旧归档以只读 `legacy_unverifiable` 报告暴露而不伪造历史哈希 · v25 迁移登记、F4 定向测试；861/0/17 回归通过。
- 2026-07-13 · F5 · Codex · 数据库健康检查在损坏且无快照、快照恢复失败或检查异常时硬停；删除 cwd fallback 空库路径；`user_version` 高于支持版本改为阻断，保护未知 schema · 高版本库 fail-closed 回归更新；861/0/17 回归通过。
- 2026-07-13 · F6 · Codex · 备份恢复改为三资产 staging 事务：主库、archive.db、ML bundle 均先解密、checksum/manifest/SQLite integrity 校验，再关闭连接统一改名交换；任一准备、交换或复开验证失败即恢复 rollback set，并返回逐资产状态。新备份即使无模型也写入空 ML manifest，旧缺件备份拒绝部分恢复；移除可绕开整套事务的 ML 直接恢复入口 · `npm run build`、`npm test` 864/0/17 通过。
- 2026-07-13 · F7 · Codex · 放大项目删除改为证据感知：只允许无事实的 `active` 草稿物理删除；存在 run、manifest、关联实验或 workflow log 时，删除请求在同一事务中转 `archived` 并写 `archive_evidence_preserved` 工作流日志，三级档案和 run 均保留。实验既有 `void` 状态机、manifest 既有只读孤儿扫描保持不自动删除；页面改为“归档或删除草稿”并明确行为 · `npm run build`、`npm test` 864/0/17 通过。
- 2026-07-13 · A2 · Codex · 将 `(x-mean)/scale` 外发脱敏明确命名为“标准化无量纲映射”，移除 UI/日志中的 Buckingham π 声称；保留历史 `buckingham_pi` / `BUCKINGHAM_PI` 枚举和旧映射读取，仅作兼容标识，避免误称单变量标准化为 π 群。真正的放大相似性量纲判定仍保留在 `field_type_dimensions` 路径 · 定向源码核查通过，待本波共享改动收口后统一 verify。
- 2026-07-14 · A3 · Codex · 经济核算新增 `complete/draft_incomplete` 与 `missing_inputs` 契约；缺账套、价格或单位换算时仅输出显式草稿估算，正式快照硬阻断，页面醒目标记不可作为正式毛利 · `npm run build`、`npm test` 866/0/17 通过。
- 2026-07-14 · A4 · Codex · 六层包因果拓扑按任务 `process_code` 隔离，禁用 lag 配置不进入包，系数回退明确 `oodState='unknown'`；SQLite 0/1 与 Repository boolean 两种 enabled 表示均兼容 · `npm run build`、`npm test` 866/0/17 通过。
- 2026-07-13 · R1 · Codex · 新增 v26 `decision_run_snapshots`，运行签封与快照在同一事务保存规范化 input/context/model/graph/rules/units/settings/algorithm 内容及持久化 JSON SHA-256；C 类 field_code 原值和凭据走 safeStorage、不可用时回退机器绑定 AES-256-GCM，读取时重新校验内容 Hash，历史 v23 清单保持仅摘要不伪造快照 · S1-R1 内容、加密与 Hash 回归通过；`npm run build` 通过，整套 `npm test` 865/1/17（唯一失败为并行 P3 的 SMT1-2 基准任务 fixture）。
- 2026-07-13 · A1 · Codex · 单点相对训练分布的 z 距离统一改为 `standardized_novelty`，预测、独立监控、驾驶舱、补采样提示和双语 UI 均不再称 PSI；历史预测只读兼容后也按新颖度显示。TrustScore D4 更名为“训练域一致性”，D5 更名为“样本支持度”，并明确当前实现分别是训练分布距离与 OOD/样本量代理，不伪称物理一致性或闭环反馈密度 · `node test/v56-a1-scientific-naming-static.js`、`python -m py_compile ml/engines/predict.py ml/engines/training.py`、`npm run build`、`npm run i18n:check`、`npm run design:lint` 通过。
- 2026-07-13 · R2 · Codex · What-if 重放改为派生式：来源 manifest 必须存在、具备内容快照且 hash 完整，缺 payload 的历史记录明确拒绝“不可完整重放”；重放重新计算并创建新的 `whatif_runs` 与 manifest，写入 `source_manifest_id`，旧运行和签封证据不覆盖。新增受 `econ.edit` token 保护的 IPC/preload 与经济中心入口 · `node test/v56-r2-derived-replay-static.js`、`npm run build`、`git diff --check` 通过。
- 2026-07-13 · P3 · Codex · 放大档案编辑弹窗预填既有工艺、规模基准与数据状态；基准任务统一限制为同工艺、分析完成且含有效关键层数值的数据，并按 `analysis_completed_at`（兼容回退更新时间）排序。新 run 经 v27 固化项目/三级档案、图谱、规则、机理与比较上下文；历史报告只读该快照，旧 run 明示不可完整复现而不回读当前状态 · S81 增快照及草稿/空数据基准任务阻断回归，SMT1 fixture 对齐新口径；`npm run build`、`npm test` 866/0/17 通过。
- 2026-07-14 · A5 · Codex · 新增统一 `EvidenceEnvelope`（`evidence_level`、样本数、适用范围、人工结论边界）；诊断根因/结果、HAZOP 详情与报告、放大风险筛查、Morris/Sobol 成功及不可用分支、机理校核报告均输出该契约。HAZOP、诊断向导和放大/机理 UI 显示证据等级、适用边界及“不可替代人工结论”，补齐英文翻译 · `npm run build`、`npm run i18n:check` 通过；`npm test` 865/1/17，唯一失败为并行页面模块变动导致的 R2-3 `pg-node-types.js` 静态加载断言，非 A5。
- 2026-07-14 · R3 · Codex · 以 v31 `report_registry` 落报告实体、manifest、类型、生成者、状态与规范化内容 Hash；PDF 隐藏窗口仅加载主进程净化后的本地 HTML，CSP 默认拒绝外部资源、弹窗与导航全阻断；SOP、HAZOP 与 MOC 导出均带实体注册元数据 · `npm run build`、`npx electron test/v56-r3r4-evidence.js`、`git diff --check` 通过。
- 2026-07-14 · R4 · Codex · 已签发 SOP 通过 `createRevision()` 派生只读来源的新草稿；MOC 可显式绑定同工艺基准任务及变更后数值，复用经济服务计算前后毛利/成本/收入差额，缺基准或计价输入只返回 incomplete；以 v32 `batch_lineage_events` 提供 material/product/rework/split/merge/package/scrap 的 append-only 事件与 Hash 校验，保留旧谱系边作兼容遍历 · `npm run build`、`npx electron test/v56-r3r4-evidence.js`、`git diff --check` 通过。
- 2026-07-14 · G3 · Codex · 主窗口 CSP 将 base/form/frame/worker 收紧为 fail-closed；因存量内联事件与样式仍在，`unsafe-inline` 仅保留兼容用途，新增交互固定使用 data-action 委托。SOP 导出、签发、修订、包络带四个高风险操作已迁出 inline handler，业务 id 只经数值 `data-*` 读取；报告净化补齐 base/link/meta/object/embed、带引号和无引号资源属性过滤，PDF hidden window 继续以 default-src none、导航和弹窗全阻断运行。现有 `gwOnArg`/动态 handler lint 增量门保持为零 · `node test/v56-g3-security-static.js`、`npm run build`、`npm run i18n:check`、`npm run design:lint` 通过。
- 2026-07-14 · G1/G2 · Codex · 核心 scaleup/DOE 实体写入接入 `IPC_POLICIES` + `executePolicy`，统一登录、会话 step-up、Zod 输入、许可证 hook 与 `ipcOk/ipcErr`；保留 registrar 原许可证→token 安全顺序以兼容既有审计。新增四组 Vanilla API/state/view 适配模块并在 index.html 中先于兼容页面加载，原有路由与全局入口不变 · `npm run build` 通过；全量测试当前另有 preload report export 既有共享改动失败，G1 的两项静态契约已修正后待统一回归。
- 2026-07-14 · P5 · Codex · DOE 新建战役改为显式多选具安全范围的可调因子，创建时固化连续型范围与单位；战役详情提供因子设计入口，可调整连续/整数/分类、分类水平、单位与冻结条件，并经 `doe:configureFactors`/Capability Token 写回。服务端保持未显式确认因子不回退全量 process 字段、初始随机 LHS 与随机执行顺序 · `node test/v56-p5-p8-ui-static.js`、`node --check src/renderer/pages/page-doe-center.js` 通过；共享工作树尚有 A/R/G 并行改动导致的 build/i18n 阻断待统一收口。
- 2026-07-14 · P8 · Codex · DOE 实验 Drawer 接入既有受控实验 IPC：draft 可固化方案正文/接受标准/方法版本/仪器校准事实，in_progress 可记录接受处理与偏差，实验全程可记录样品接收、位置转移、分样、合样、消耗与作废；详情展示流转和完成硬门状态。附件仍由主进程限额校验并保存 Hash，不扩展为 LIMS · `node test/v56-p5-p8-ui-static.js`、`node --check src/renderer/pages/page-doe-center.js` 通过；全量门禁阻断同 P5。
- 2026-07-14 · P5 收口 · Codex · 因子设计额外持久化初始设计 `center_points/replicates`，第 0 轮实际生成随机 LHS、中心点和可追溯重复点；连续因子按 LHS 采样，整数因子取整，分类因子从显式水平轮换采样并进入 `suggested_json.point`，中心/重复点以 `allow_duplicate` 保留且全部写入独立 `random_order`。后续 GPBO 仅消费数值因子，纯分类战役明确阻断进入 GPBO 而不伪造连续编码 · `npm run build`、`npx electron test/v56-p5-initial-design.js`、`node test/v56-p5-p8-ui-static.js`、`npm run i18n:check`、`git diff --check` 通过。
- 2026-07-14 · G4 · Codex · X6 图谱及其专用运行时从首屏静态脚本移出，首次进入工艺组态中心时由路由按固定依赖顺序加载并缓存 Promise；加载失败保留安全错误态，离开页面沿用既有画布/动画释放钩子。DOE、训练和敏感度等数值重计算继续通过 IPC/ML 侧车，不进入 renderer 主线程；既有大数据 seed、慢查询、DOM/内存采样命令保留为性能基线 · `node test/v56-g4-performance-static.js`、`npm run i18n:check`、`npm run design:lint`、`git diff --check` 通过。
- 2026-07-14 · Q1 · Codex · 新库实际升级 v1→v32，离线完整门禁覆盖损坏/高版本/归档审计/备份回滚/单专家/DOE-实验-训练等回归；中文与英文 16 页 UI 冒烟均通过。以临时 `ML_MODEL_DIR` 启动干净 ML 服务（初始 `model_loaded=false`）后，在线完整矩阵 888/0/0，离线 `npm run verify` 866/0/17 · `npm run verify`、`npm run test:ui`、隔离 ML 服务下 `npm test` 通过。
