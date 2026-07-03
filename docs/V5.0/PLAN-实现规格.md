# 工智策 V5.0 功能池 · 逐功能实现规格书（Implementation Spec）

> **成文时间**：2026-07-02（源码复核基线 git `main`，全部 file:line 当日实测）
> **需求源**：2026-07-02 产品规划讨论定稿——10 项候选中采纳 9 项（原第 6 项「专家经验访谈采集器」不做）。
> **配套**：[list.md](list.md)（**本战线唯一任务状态源**，领项占位于此）/ [../V4.0/系统架构书-源码核验版.md](../V4.0/系统架构书-源码核验版.md)（schema 权威）/ [../V4.0/PLAN-实现规格.md](../V4.0/PLAN-实现规格.md)（V4.0 施工图，本文件复用其 §0 脚手架约定）。
> **定位**：与 V4.0 同标准的"拿到即可落地"施工图——每卡含 DDL / 服务签名 / IPC / 前端落点 / 算法步骤 / 验收 DoD / 测试段 / 模型分工。
> **启动时机**：V5-3 / V5-8 / V5-4 / V5-5 无 V4.0 依赖可随时开工；V5-2 依赖 V4.0 B5；V5-6 建议在 V4.0 C4 后做（可提前，去掉经济列即可）。

---

## §0 通用约定（全卡强制，继承 V4.0 规格）

1. **脚手架**：新增 IPC 命名空间按 [V4.0 规格 §0-A](../V4.0/PLAN-实现规格.md) 六步（database.ts SQL_MIGRATIONS 末尾建表 → `src/main/ipc/<ns>.ts` → ipc/index.ts 注册 → preload → ipc-capabilities 登记 op → `ipcOk/ipcErr`）；新增页面按 §0-B 六步（pages/*.js → index.html → app.js switchPage/PAGE_NAMES/侧边栏/角色门）。
2. **Token op**（仿 `event.edit` 8h 会话级先例，[ipc-capabilities.ts:35/58](../../src/main/ipc-capabilities.ts)）本期新增：
   ```ts
   // HIGH_RISK_OPS 追加：
   'hazop.edit',    // V5-1 HAZOP 研究写操作（page-safety-center 取得）
   'moc.edit',      // V5-2 变更管理写操作（page-safety-center 取得）
   'doe.edit',      // V5-4 实验轮次写操作（page-doe-center 取得）
   'trace.edit',    // V5-5 谱系边手动补录（page-case-review 取得）
   'sop.edit',      // V5-6 SOP 文档写操作（page-case-review 取得）
   'collab.import', // V5-9 协作包导入（admin-only，仿 pack.import）
   // OP_TTL_OVERRIDES 全部 8h（collab.import 建议 10 分钟一次性，见 V5-9 卡）
   ```
   只读通道一律免 token。轻量本地日志型写入（V5-7 诊断会话记录）免 token（非高危、纯审计增益，先例=decision_snapshots 落库口径）。
3. **DDL 纪律**：只用 `CREATE TABLE IF NOT EXISTS` 追加 SQL_MIGRATIONS 末尾，**禁止 ALTER 既有表**（W1-1 重构前迁移器吞错，同 V4.0 约定）。
4. **UI/i18n/单机红线**：V4.0 规格 §0-D 八条原样生效（CSS 变量 / `window.icon()` 无 emoji / `--text-*` / 等宽数字 / escapeHtml / `t()` 即时 i18n / 无轮询无流式，一切数值=用户动作触发的静态快照）。
5. **ML 契约**：涉及 ML 的卡严格按 V4.0 规格 §0-E 六条；本期新增依赖的既有端点均已核实存在：
   - `/suggest_sampling`（[server.py:282](../../ml/server.py) `_suggest_sampling_handler`；payload `{bounds:{field:[lo,hi]}, limits:{field:[lo,hi]}, acquisition:'ei'|'explore'|'auto', top_k, target}`；**前置=该工艺已训模型**，未训返回 error；输出 `{ok, suggestions[], acquisition_used, fallback_reason?}`）。TS 侧全链已通：`mlBridgeService.suggestSampling`（[ml-bridge-service.ts:144](../../src/services/ml-bridge-service.ts)）→ `ml:suggestSampling`（[ipc/ml.ts:759](../../src/main/ipc/ml.ts)，**bounds/limits 组装范式在此，直接复用**）→ `window.api.ml.suggestSampling`（preload:381）→ 消费范式 [page-ml-monitor.js:723](../../src/renderer/pages/page-ml-monitor.js)。
   - `/similar_episodes`：`mlBridgeService.similarEpisodes(query, series, topK, qStart)`（[ml-bridge-service.ts:131](../../src/services/ml-bridge-service.ts)；调用范式 historian-import-service.ts:1303）。
   - BBN/因果：`causal_edges(parent, child, p_value, sample_count, edge_type)`（[database.ts:1423](../../src/main/database.ts)，PK=(parent,child)）——V5-7 在 **TS 侧 SQLite 遍历**，不新增 Python 端点。
6. **报告导出**：统一走既有通道 `report:exportPdf(html, taskCode)` / `report:exportDoc(html, taskCode)`（[preload.ts:426-428](../../src/main/preload.ts)，前端拼 HTML）。V5 各报告卡只负责"拼 HTML + 调用"，不新造导出机制。
7. **模型分工**：🔴=Fable 5 / ⚠=Opus 4.8 及以上 / 无标=Sonnet 4.6 可承接（CLAUDE.md Rule 11）。

---

## 波次 V5-α · 速赢（无 V4.0 依赖，可立即开工）

### V5-3 · 数据出境合规报告一键导出 ｜ Sonnet 4.6 ｜ ≈1.5 人天

**目标**：审计中心一键生成"给安全/保密负责人看"的周期合规报告（PDF/Word）：外发次数、脱敏执行率、C 类拦截量、恢复审计、金丝雀状态。

**数据来源（全部既有表，零新表）**：
- `outbound_security_audits`（[database.ts:1651](../../src/main/database.ts)）：`desensitization_required/applied`、`field_a_count/field_b_count/field_c_blocked_count`、`payload_hash`、`target_provider_type`、时间列。
- `restore_audit_logs`：恢复操作次数/字段数。
- `audit_logs`：高危操作（Capability Token 使用）计数。
- 金丝雀段：开发时 `grep -rn "canary" src/` 核实 [outbound-canary-service.ts](../../src/services/outbound-canary-service.ts) 的检出事件**是否落库**——有表则统计检出数（应为 0），无表则本段仅展示"机制启用状态 + 种子集规模"，**不臆造统计**。

**后端** `src/services/compliance-report-service.ts`：
```ts
export interface ComplianceStats {
  period: { from: string; to: string };
  outbound: { total: number; desensApplied: number; desensRate: number; cBlockedFields: number; byProviderType: Record<string, number> };
  restore: { operations: number; fields: number };
  highRiskOps: { total: number; byOp: Record<string, number> };
  canary: { mechanism: 'active'|'inactive'; seedCount: number; detections: number|null }; // null=无落库统计
}
export class ComplianceReportService {
  stats(fromIso: string, toIso: string): ComplianceStats;
  buildReportHtml(stats: ComplianceStats, lang: string): string;  // 拼 HTML，前端调 report:exportPdf/Doc
}
```
**IPC**：`audit:complianceStats(from, to)` 免 token（只读，挂**既有** audit 命名空间文件，grep `registerAuditHandlers` 定位）；导出在前端调 `window.api.report.*`。
**前端**（page-audit-center 新区块「合规报告」）：周期选择（本月/本季/自定义）→ 统计卡预览 → 「导出 PDF/Word」。页脚固定声明"本报告由系统审计数据自动生成，供内部保密合规使用"。
**验收 DoD**：构造 2 条外发审计 + 1 条恢复审计 → 统计数正确；缺金丝雀落库时 detections=null 且 UI 显示"机制启用（无检出统计）"不臆造 0。
**测试段**：`S90 合规报告`（stats 聚合 + 空周期 + null 降级 ≈3 例，纯 DB 离线）。

---

### V5-8 · 导入映射模板记忆（DCS/historian 侧） ｜ Sonnet 4.6 ｜ ≈2 人天

**目标**：DCS 导出表头千厂千面，现在每次导入重新映射。把"表头 → field_code 映射"存成模板，再次导入**按表头签名自动命中**。
**既有范式（先读再写）**：化验单侧已有同款机制 `lab_report_templates(template_id, template_name, file_type, mapping_json, anchor_json, enabled)`（[database.ts:2176](../../src/main/database.ts)）+ [lab-report-service.ts](../../src/services/lab-report-service.ts)——**historian 侧对齐此范式**，勿另起炉灶。

**DDL**：
```sql
CREATE TABLE IF NOT EXISTS historian_mapping_templates (
  template_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  template_name  TEXT NOT NULL,
  header_sig     TEXT NOT NULL,        -- 表头签名：列名数组规范化(trim/小写/排序)后 SHA256，自动命中键
  mapping_json   TEXT NOT NULL DEFAULT '[]',  -- [{source_header, field_code, unit?}]
  source_hint    TEXT,                 -- 备注（如"1#装置 DCS 日报导出"）
  process_code   TEXT,                 -- 可空；填了则仅该工艺导入时候选
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_hist_map_sig ON historian_mapping_templates(header_sig, enabled);
```
**后端**（并入 [historian-import-service.ts](../../src/services/historian-import-service.ts)，勿新建服务）：
- `computeHeaderSig(headers: string[]): string`（规范化+SHA256，hash-wasm 或 node crypto 均可）。
- `findTemplateBySig(sig, processCode?)` / `saveTemplate(name, sig, mapping, processCode?)` / `touchTemplate(id)`。
- 解析流程接入点：`/parse_historian_xlsx` 返回表头后（grep 该调用点定位），先算 sig 查模板——命中 → 预填映射并在 UI 顶部横幅"已套用模板 X（可修改）"；未命中 → 用户手动映射完成导入时弹「保存为模板？」。
**IPC**（挂 historian 既有 IPC 文件，grep `parse_historian` 的 handler 所在文件定位）：`historian:listMappingTemplates()` 免 / `historian:matchTemplate(headerSig, processCode?)` 免 / `historian:saveMappingTemplate(p)` / `historian:deleteMappingTemplate(id)`——写通道鉴权口径**对齐 lab_report_templates 既有写通道**（开发时 grep 核实其是否要 token，同口径即可，勿自创）。
**前端**（page-data-gateway 导入向导映射步骤）：命中横幅 + 模板管理小表（列表/改名/停用）。
**验收**：同表头文件二次导入自动预填；改列序/加列后 sig 变化不误命中；模板停用后不命中。
**测试段**：`S91 映射模板`（sig 稳定性/命中/未命中/停用 ≈4 例，纯 DB 离线）。

---

### V5-4 · DOE 实验设计工作台（"下一组实验做什么"） ｜ ⚠ Opus 4.8（服务）+ Sonnet 4.6（UI 可跟） ｜ ≈4 人天

**目标**：把已存在的 GP 贝叶斯采样引擎（`/suggest_sampling`，含 EI/纯探索采集与物理极限剔除）从"ML 监控页的一次性建议"升级为**实验轮次管理工作台**：建实验战役 → 系统推荐下一组实验点 → 录入实验结果 → 收敛跟踪 → 沉淀报告。
**⚠ 勿重复造引擎**：算法、bounds/limits 组装（safe_range ∩ industrial_limits）、IPC、前端消费范式**全部已存在**（§0.5 四处 file:line）。本卡工作 = 轮次状态机 + 结果回录 + 收敛可视化。

**DDL**：
```sql
CREATE TABLE IF NOT EXISTS doe_campaigns (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  process_code  TEXT NOT NULL,               -- 路由到已训模型（前置：该工艺已训练）
  objective     TEXT NOT NULL,               -- 优化目标列（真实 field_code）
  sense         TEXT NOT NULL DEFAULT 'maximize',  -- maximize / minimize
  status        TEXT NOT NULL DEFAULT 'active',    -- active / converged / archived
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS doe_runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id   INTEGER NOT NULL,            -- → doe_campaigns.id
  round_no      INTEGER NOT NULL,            -- 轮次号
  suggested_json TEXT NOT NULL,              -- 推荐点 {field_code: value}（来自 suggest_sampling）
  acquisition   TEXT,                        -- ei / explore / auto / interval_ood（引擎实际用的）
  status        TEXT NOT NULL DEFAULT 'suggested', -- suggested / done / skipped
  result_json   TEXT,                        -- 实测结果 {field_code: value}（目标列必填）
  result_note   TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  done_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_doe_runs_campaign ON doe_runs(campaign_id, round_no);
```
**后端** `src/services/doe-service.ts`：
```ts
export class DoeService {
  createCampaign(p): number;  listCampaigns(): Campaign[];  getCampaign(id): CampaignDetail; // 含 runs
  /** 推荐下一轮：复用 ipc/ml.ts:759 的 bounds/limits 组装 → mlBridgeService.suggestSampling
   *  → 每个建议点落一条 doe_runs(status='suggested')。未训模型 → ipcErr('MODEL_REQUIRED') 优雅降级 */
  suggestNextRound(campaignId: number, acquisition: 'ei'|'explore'|'auto', topK: number): Promise<Run[]>;
  /** 回录实测：写 result_json + status='done'。⚠ 仅落 DOE 自己的表——不自动写 ML 训练集
   *  （并入训练走既有数据导入通道，避免旁路污染样本权重体系；UI 提供"导出为导入模板"按钮引导） */
  recordResult(runId: number, resultJson: Record<string, number>, note?: string): void;
  /** 收敛视图数据：按轮次的目标值序列 + 历史最优线 + 各轮采集函数 */
  convergence(campaignId: number): { rounds: { round: number; best: number; values: number[] }[] };
}
```
**IPC 命名空间** `doe:`（新文件 `src/main/ipc/doe.ts`；写 ✔`doe.edit`）：`doe:listCampaigns` 免 / `doe:createCampaign(p,token)` / `doe:getCampaign(id)` 免 / `doe:suggestNext(campaignId,acq,topK,token)` / `doe:recordResult(runId,result,note,token)` / `doe:convergence(id)` 免。
**前端**（新页 `page-doe-center.js`「实验设计中心」，按 §0-B）：战役列表 → 详情三区：① 轮次时间线（每轮推荐点表格，等宽数字；`fallback_reason` 非空时显示引擎回退提示——引擎已回传该字段，见 server.py:341）；② 录结果表单（目标列必填校验）；③ 收敛曲线（纯 SVG：轮次 × 目标最优值 + 建议点散点）。**红线**：推荐点仅为建议，UI 注脚"实验方案须经工艺安全审查后执行"；越 `industrial_limits` 的点引擎已剔除，UI 不再二次放宽。
**验收**：建战役（已训工艺）→ 推荐 5 点全在 bounds∩limits 内 → 录 3 轮结果 → 收敛曲线正确；未训工艺 MODEL_REQUIRED 降级提示；acquisition=explore 且数据不足时 fallback_reason 展示。
**测试段**：`S92 DOE 工作台`（战役 CRUD + 轮次状态机 + 收敛聚合离线 ≈4 例；suggestNext 需 ML 在线，随 S64 模式 skip ≈2 例）。

---

### V5-5 · 批次谱系追溯（batch genealogy） ｜ Sonnet 4.6 ｜ ≈4 人天

**目标**：回答质量追溯三问："这批产品用了哪批原料？当时工况如何？同批原料的其他生产批次有没有异常？"
**现状核实**：批次字段已存在但为松散 TEXT——`analysis_tasks.linked_batch_code`（[database.ts:230](../../src/main/database.ts)，生产批次）、`task_raw_materials.material_batch_code`（:282，原料批次），**无谱系关系表**。

**DDL**：
```sql
CREATE TABLE IF NOT EXISTS batch_genealogy (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_kind  TEXT NOT NULL,      -- material / production / product
  parent_code  TEXT NOT NULL,      -- 批次码（原文，展示前 escapeHtml）
  child_kind   TEXT NOT NULL,
  child_code   TEXT NOT NULL,
  task_id      INTEGER,            -- 关联任务（自动建边时填）→ analysis_tasks.id
  source       TEXT NOT NULL DEFAULT 'auto',  -- auto(导入自动) / manual(手动补录)
  note         TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(parent_kind, parent_code, child_kind, child_code)
);
CREATE INDEX IF NOT EXISTS idx_genealogy_parent ON batch_genealogy(parent_kind, parent_code);
CREATE INDEX IF NOT EXISTS idx_genealogy_child  ON batch_genealogy(child_kind, child_code);
```
**后端** `src/services/batch-trace-service.ts`：
- **自动建边**：`seedFromTask(taskId)`——任务保存/导入完成钩子处调用（grep 任务落库完成点接入）：对每条 `task_raw_materials.material_batch_code` 非空 × `analysis_tasks.linked_batch_code` 非空 → upsert 边 material→production；产品批次边留手动/后续导入。**存量回填**：提供一次性 `seedFromAllTasks()`（IPC 触发，admin）。
- **双向追溯**：`traceUp(kind, code)` / `traceDown(kind, code)`——`WITH RECURSIVE` CTE（范式=图谱 BFS，见 graph-repository 子图提取），深度上限 6，返回树 `{node:{kind,code}, tasks:[...], children:[...]}`；节点挂关联任务摘要（工况快照入口）。
- `impactSet(kind, code)`：受影响批次扁平清单（质量投诉场景一键导出用）。
**IPC 命名空间** `trace:`（新文件；手动补录写 ✔`trace.edit`）：`trace:up(kind,code)` 免 / `trace:down` 免 / `trace:impact` 免 / `trace:addEdge(p,token)` / `trace:deleteEdge(id,token)` / `trace:seedAll(token)`（admin）。
**前端**（page-case-review 新 Tab「批次谱系」，不建新页）：批次码搜索 → 上下游树（纯 HTML 缩进树或复用 X6 只读小画布，二选一从简）→ 节点点开=关联任务列表（跳任务详情）→「导出受影响清单」调 report。手动补录 Modal（kind/code 两端 + 备注）。
**验收**：构造 原料 A→生产 B1/B2、B1→产品 C → traceDown(material,A) 返回两支；traceUp(product,C) 回到 A；重复建边被 UNIQUE 吸收；深度>6 截断不死循环。
**测试段**：`S93 批次谱系`（自动建边/递归上下溯/环保护/impact ≈4 例，纯 DB 离线）。

---

## 波次 V5-β · 安全合规线（V5-2 依赖 V4.0 B5，其余独立）

### V5-1 · HAZOP 辅助分析 ｜ ⚠ Opus 4.8（生成引擎）+ Sonnet 4.6（报告/UI 可跟） ｜ ≈6 人天

**目标**：选装置区 → 自动生成 HAZOP 分析底稿（节点 × 参数 × 引导词矩阵，预填设计参数/介质危险性/既有保护措施），专家补偏差后果与建议 → 导出标准 HAZOP 报告。**定位=辅助生成底稿，不是自动 HAZOP、更不是数字孪生**（UI 常驻声明"分析结论以专家评审会为准"）。

**数据来源（全部既有，逐项核实）**：
| 素材 | 来源 |
|---|---|
| 分析节点 | `cp_graph_nodes`（按 `parent_area_code` 圈定装置区）+ `cp_graph_edges`（管线，含 `medium/design_pressure/design_temperature`——**设计参数在边上**） |
| 分析参数 | 节点绑定测点 `cp_graph_node_metrics` → `field_dictionary.standard_field_type`（温度/压力/流量/液位类才参与） |
| 介质危险性 | `substance_safety_props`（[database.ts:2294](../../src/main/database.ts)：lel/uel/flash_point/autoignition/tlv/idlh/hazard_class，经 `aliases_json` 按边 medium 匹配——匹配范式 grep `GLOBAL-FLAMMABILITY-MARGIN` 的实现） |
| 既有保护措施 | `constraint_rules`（[database.ts:422](../../src/main/database.ts)：target_scope 命中该节点/字段的 enabled 规则，`hit_action` 即保护动作）+ `industrial_limits`（有极值=有硬限位） |

**DDL**：
```sql
CREATE TABLE IF NOT EXISTS hazop_studies (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  title        TEXT NOT NULL,
  process_code TEXT NOT NULL,
  area_code    TEXT,                          -- 装置区范围（空=整工艺）
  status       TEXT NOT NULL DEFAULT 'draft', -- draft / in_review / closed
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS hazop_rows (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  study_id     INTEGER NOT NULL,              -- → hazop_studies.id
  node_code    TEXT NOT NULL,
  parameter    TEXT NOT NULL,                 -- field_code 或参数语义名
  guideword    TEXT NOT NULL,                 -- none/more/less/reverse/part_of/other（标签 i18n）
  deviation    TEXT,                          -- 自动拼："温度 高于设计值"
  causes       TEXT,                          -- 专家填（预填候选：BBN causal_edges 反查该参数的 parent，有则列）
  consequences TEXT,                          -- 专家填（预填候选：介质危险性提示，如"介质丙烷 LEL 2.1%…"）
  safeguards   TEXT,                          -- 自动预填：命中的 constraint_rules 名 + industrial_limits 区间
  recommendation TEXT,                        -- 专家填
  risk_rank    TEXT,                          -- 专家评（high/mid/low，UI 语义色）
  ai_prefilled INTEGER NOT NULL DEFAULT 1,    -- 1=系统预填行（专家改后置 0，留痕"人已复核"）
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hazop_rows_study ON hazop_rows(study_id, node_code);
```
**后端** `src/services/hazop-service.ts`：
- `generateStudy(processCode, areaCode?, title): {studyId, rowCount}`——算法：① graphRepository 取区内节点+关联边；② 每节点取绑定测点过滤四类参数；③ 参数 × 引导词全组合生成行（温度/压力/流量默认 more/less，流量加 none/reverse——映射表写死在服务内可配）；④ safeguards 预填=命中的 constraint_rules（`target_scope_code` 匹配 node/field）+ industrial_limits 区间；⑤ consequences 候选=边 medium 匹配 substance_safety_props 的危险性一句话（燃爆区间/闪点/毒性），**只作提示前缀，不写结论**；⑥ causes 候选=causal_edges 中 child≈该参数字段的 parent 列表（无则空）。单事务落库。
- `updateRow(rowId, patch)` / `getStudy(id)` / `buildReportHtml(studyId, lang)`（标准 HAZOP 表格式 → 前端调 report:exportDoc）。
**IPC 命名空间** `hazop:`（写 ✔`hazop.edit`）：`hazop:listStudies` 免 / `hazop:generate(p,token)` / `hazop:getStudy(id)` 免 / `hazop:updateRow(p,token)` / `hazop:deleteStudy(id,token)` / `hazop:reportHtml(id)` 免。
**前端**（新页 `page-safety-center.js`「安全合规中心」Tab-1「HAZOP」，按 §0-B；与 V5-2 共页）：研究列表 → 生成向导（选工艺/装置区）→ 行编辑表格（按节点分组折叠；ai_prefilled 行标"AI 预填"徽标，专家改后自动转"已复核"）→ 导出报告。**声明常驻**："底稿由系统按图谱与规则自动生成，分析结论以专家评审会为准"。
**验收**：含 2 节点（一个绑温度/压力测点、一条丙烷介质边）的装置区 → 生成行数=Σ(参数×引导词)；safeguards 预填命中规则；介质危险提示出现在 consequences 候选；改行后 ai_prefilled→0；报告导出含全部行。
**测试段**：`S94 HAZOP`（生成行数/预填命中/updateRow/报告 HTML 非空 ≈4 例，纯 DB 离线）。

---

### V5-2 · MOC 变更管理（Management of Change） ｜ ⚠ Opus 4.8 ｜ ≈5 人天 ｜ **前置：V4.0 B5 已完成**

**目标**：工艺变更走系统流程：发起（改前图谱快照锚定）→ 影响分析（图谱 diff + 规则重检 + 经济影响）→ 审批留痕 → 实施确认。安监检查"变更管理"条目的直接证据链。

**DDL**：
```sql
CREATE TABLE IF NOT EXISTS graph_snapshots (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  process_code  TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,       -- graphRepository.listAll(processCode) 全量序列化（节点+边+测点绑定）
  sha256        TEXT NOT NULL,
  reason        TEXT,                -- 'moc' / 'manual'
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS moc_requests (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  title         TEXT NOT NULL,
  process_code  TEXT NOT NULL,
  requester     TEXT NOT NULL,
  reason        TEXT,
  before_snapshot_id INTEGER,        -- → graph_snapshots.id（发起时自动拍）
  after_snapshot_id  INTEGER,        -- 影响分析时拍
  diff_json     TEXT,                -- 拓扑差异结果
  rule_check_json TEXT,              -- 变更后规则/极值重检结果
  econ_impact_json TEXT,             -- V4.0 C3 边际估算（V4.0 未就绪时为 null，UI 显示"待经济模块"）
  status        TEXT NOT NULL DEFAULT 'draft', -- draft/assessed/approved/rejected/implemented
  approver      TEXT,  approved_at TEXT,  approve_note TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
```
**后端** `src/services/moc-service.ts`：
- `createRequest(p)`：落 moc_requests + **自动拍改前快照**（listAll→JSON→sha256）。
- `assess(mocId)`：拍改后快照 → **diff 复用 V4.0 B5**——⚠ 架构要求：B5 的 diff 核心必须是**纯函数** `diffGraphSets(setA, setB)`（输入两份 {nodes, edges, metrics}），供跨 process（B5）与同 process 跨快照（本卡）共用；若领本卡时 B5 已把 diff 写死在 scaleup-service 内，先抽纯函数再用，勿复制粘贴。→ 变更涉及的节点/边跑规则重检（constraint_rules + industrial_limits + substance_safety_props 裕度，复用 HAZOP 服务的 safeguards 查询）→ 可用时调 V4.0 `econ:marginalImpact` 同款边际估算。
- `approve(mocId, verdict, note)`：admin-only（角色二元，无"专家"角色）；状态机单向（draft→assessed→approved/rejected→implemented），非法跳转 `ipcErr('BAD_STATE')`。
**IPC 命名空间** `moc:`（写 ✔`moc.edit`；approve 额外校验 admin 角色）：`moc:list` 免 / `moc:create(p,token)` / `moc:assess(id,token)` / `moc:approve(id,verdict,note,token)` / `moc:get(id)` 免 / `moc:reportHtml(id)` 免（变更单报告→report:exportDoc）。
**前端**（page-safety-center Tab-2「变更管理」）：变更单列表（状态徽标语义色）→ 详情：改前/改后 diff 视图（复用 B5 的差异高亮清单，新增绿/缺失红/变化黄）+ 规则重检红黄灯 + 经济影响卡（待模块时灰显）→ 审批区（admin 可见）。
**验收**：建变更单自动拍快照；改图谱后 assess 出正确 diff + 规则重检命中；非 admin 审批被拒；状态机非法跳转被拒；变更单报告含完整证据链（两快照 sha256）。
**测试段**：`S95 MOC`（快照 sha256 稳定/diff 正确/状态机/权限 ≈5 例，纯 DB 离线）。

---

### V5-6 · SOP 生成器 ｜ Sonnet 4.6 ｜ ≈3 人天 ｜ 建议 V4.0 C4 后做（提前亦可，去掉经济行）

**目标**：从黄金批次一键生成标准作业指导书（SOP）草稿：参数目标值（黄金批次实测）± 控制区间（safe_range）+ 安全红线（industrial_limits）+ 越限处置（constraint_rules.hit_action）→ 专家编辑 → 导出 Word。把"系统知道的最优实践"变成"车间墙上的文件"。

**DDL**：
```sql
CREATE TABLE IF NOT EXISTS sop_documents (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  title          TEXT NOT NULL,
  process_code   TEXT NOT NULL,
  golden_task_id INTEGER,            -- 来源黄金批次（→ golden_batches.task_id）
  content_json   TEXT NOT NULL,      -- 结构化正文：sections[{heading, param_rows[], free_text}]
  version        INTEGER NOT NULL DEFAULT 1,
  status         TEXT NOT NULL DEFAULT 'draft',  -- draft / issued
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT
);
```
**后端** `src/services/sop-service.ts`：
- `generateFromGolden(goldenTaskId): {sopId}`——① 任务字段值读取用**三表三正确列 UNION**（⚠ BUG-1 教训，正确范式=[golden-batch-repository.ts:71-78](../../src/repositories/golden-batch-repository.ts)）；② 每字段拼参数行：目标值=黄金批次实测、控制区间=`field_dictionary.safe_range_min/max`、红线=`industrial_limits`、越限处置=命中 constraint_rules 的 rule_name+hit_action；③ 按图谱装置区分节（`cp_graph_node_metrics`→node→area 上卷，同 V4.0 A2 归属范式）；④ 落 content_json。
- `updateSop(id, contentJson)`（version+1）/ `buildHtml(id, lang)`（→report:exportDoc；页脚"本 SOP 由黄金批次数据辅助生成，签发前须工艺负责人审核"）。
**IPC 命名空间**挂 `sop:`（写 ✔`sop.edit`）：`sop:list(processCode?)` 免 / `sop:generate(goldenTaskId,token)` / `sop:get(id)` 免 / `sop:update(p,token)` / `sop:issue(id,token)`（status→issued，admin）/ `sop:reportHtml(id)` 免。
**前端**（page-case-review 黄金批次区每行加「生成 SOP」按钮 + 新 Tab「SOP 文档」列表/编辑器——分节折叠、参数行表格等宽数字、自由文本段 textarea）。
**验收**：黄金批次生成 SOP → 参数行三层区间正确（目标值∈safe_range⊂红线）；缺 safe_range 的字段行显示"未设定"不臆造；导出 Word 成功；issue 后不可再改（重新生成新版本）。
**测试段**：`S96 SOP`（生成参数行/三层区间/version 递增/issue 锁定 ≈4 例，纯 DB 离线）。

---

## 波次 V5-γ · 追溯与诊断

### V5-7 · 异常诊断向导（根因反推） ｜ ⚠ Opus 4.8 ｜ ≈4 人天

**目标**：用户勾选症状（哪些指标异常、方向）→ 沿 BBN 因果网**反向**排序可能根因 → 每个根因挂历史相似案例。把 causal_edges 从"驳回→更新"的单向用法变成可交互诊断工具。

**算法（TS 侧 SQLite 遍历，无新 Python 端点，诚实性优先）**：
1. 症状映射：UI 症状项 = `causal_edges` 中出现过的 child 节点名（`SELECT DISTINCT child`）∪ 常用字段异常语义（field_dictionary 温度/压力/质量类，节点名规约与 BBN 写入侧一致——grep `update_bbn` 的 TS 调用侧确认节点命名口径后对齐）。
2. 反向遍历：从每个选中症状出发沿 `child→parent` BFS（深度≤4，防环用已访问集）；根因得分 = 各症状到该根因**最强路径**的 `p_value` 连乘取 max，再对多症状求和；`sample_count` 总和 < 5 的根因标记 `weak_evidence`。
3. **不夸大**：结果卡显示 score、路径链（"根因→…→症状"逐边 p_value）、样本数；weak_evidence 徽标"证据弱（样本<5）"；无任何路径时明确"因果网暂无相关边，仅供参考案例检索"。
4. 相似案例：对选中症状构造查询调 `mlBridgeService.similarEpisodes`（§0.5 签名；ML 离线则该区显示"ML 服务离线，案例检索不可用"降级）+ 本地 case-review 关键词检索兜底。

**DDL**（轻量会话日志，免 token 写，口径=decision_snapshots）：
```sql
CREATE TABLE IF NOT EXISTS diagnosis_sessions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  symptoms_json TEXT NOT NULL,
  results_json  TEXT NOT NULL,      -- 排序后的根因+得分+路径
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
```
**后端** `src/services/diagnosis-service.ts`：`listSymptoms()` / `diagnose(symptoms: string[]): { roots: {name, score, paths, sampleCount, weakEvidence}[], sessionId }` / `listSessions()`。
**IPC 命名空间** `diag:`（全免 token，只读+轻日志）：`diag:symptoms` / `diag:run(symptoms)` / `diag:sessions`。
**前端**（page-ml-monitor 新 Tab「异常诊断」）：症状多选（分组 checkbox）→ 根因排序卡（得分条 + 路径链可展开 + weak 徽标 amber）→ 相似案例区（跳案例复盘）→ 「记入案例复盘」快捷入口。
**验收**：构造 A→B→C 链（p=0.8/0.7）选症状 C → 根因 A 得分 0.56 排首；环 A→B→A 不死循环；sample_count<5 出 weak 徽标；ML 离线案例区降级不崩。
**测试段**：`S97 异常诊断`（反向 BFS 得分/环保护/weak 标记/空网降级 ≈4 例，纯 DB 离线）。

---

## 波次 V5-δ · 多机协作

### V5-9 · 离线协作包（USB 摆渡增强） ｜ 🔴 Fable 5 ｜ ≈5 人天

**目标**：内网物理隔离的多台单机（工艺办/研发/中控各一台）之间，用带完整性与真实性校验的**协作包**（`.cgxpack`）交换知识资产：图谱 / 规则 / 案例复盘 / 黄金批次 / 字段字典。**不联网实现协作**，这是"单机红线"内做多机协作的唯一正确形态。
**🔴 定级理由**：导入外来文件=攻击面（同 pack.import 级）；冲突合并直接触碰铁律 #8（field_code 全局唯一）；错误合并会静默污染知识库。

**包格式**（复用 [industry-pack-service.ts](../../src/services/industry-pack-service.ts) 的 manifest/payload/sha256 三段范式与 [cdp-export-service.ts](../../src/services/cdp-export-service.ts) 文件落盘范式）：
```jsonc
{
  "manifest": { "kind": "cgxpack", "version": "1.0", "pack_uuid": "...", "machine_label": "研发-01",
                "created_at": "...", "content_kinds": ["graph","rules","cases","golden","dictionary"] },
  "payload":  { "graph": {...}, "rules": [...], "cases": [...], "golden": [...], "dictionary": [...] },
  "sha256":   "<SHA256(JSON.stringify(payload))>",       // 完整性（防损坏）
  "hmac":     "<HMAC-SHA256(sha256, 口令)>"              // 真实性（可选；两端管理员各自输入同一口令，口令不落盘不入包）
}
```
> **签名方案定稿**：不建 PKI/不生成机器密钥对（运维成本高、密钥分发本身要摆渡）。真实性 = **口令 HMAC**（Node `crypto.createHmac`，导出时输入口令→算 hmac 入包；导入时再输一次→本地重算比对）。不输口令则仅 sha256 完整性校验并在导入预览**醒目警示"未验证来源"**。**绝不包含**：价格/成本（C 级）、许可证、用户表、审计日志、`desens_uuid_map`（脱敏映射出机=泄密）。导出前过一遍 C 级字段过滤（复用 field_classification `external_send_allowed=0` 清单剔除 dictionary 段中的敏感行值）。

**后端** `src/services/collab-pack-service.ts`：
```ts
export class CollabPackService {
  exportPack(opts: { kinds: string[]; processCode?: string; passphrase?: string; outPath: string }): { sha256: string };
  /** 三步导入：parse(校验 sha256/hmac) → preview(冲突清单) → commit(单事务) */
  parsePack(filePath: string, passphrase?: string): { manifest; summary; hmacVerified: boolean|null };
  previewImport(filePath: string): ImportPreview;   // 每段：新增 n / 冲突 m（逐条列出）
  commitImport(filePath: string, resolutions: ConflictResolution[], token: string): ImportResult;
}
```
**冲突语义（逐段定稿，实现者勿自创）**：
| 段 | 冲突键 | 处置 |
|---|---|---|
| dictionary | `field_code` | 已存在且内容不同 → **默认跳过**，用户可选"覆盖"（逐条勾选）；**绝不自动改码**——铁律 #8 的 `pc__` 命名空间化只属于 upsertField 交互路径，批量导入不隐式改码 |
| graph | `process_code` 已存在 | 整段二选一：跳过 / 存为新 process（`${code}_import_<日期>`，走正常 field 绑定校验，撞码即阻断报错=铁律 #8 兜底） |
| rules | `rule_code` | 跳过 / 覆盖（逐条） |
| cases / golden | 业务主键（task 维） | 只增不改（重复 sha 判定跳过） |
**IPC 命名空间** `collab:`（新文件；`collab:commitImport` ✔`collab.import`——**TTL 覆写为 10 分钟一次性**（`OP_TTL_OVERRIDES` 短时值，不给 8h），admin-only）：`collab:export(opts,token)`（admin）/ `collab:parse(path,passphrase?)` 免 / `collab:preview(path)` 免 / `collab:commitImport(path,resolutions,token)` / `collab:log()` 免。
**DDL**（交换台账）：
```sql
CREATE TABLE IF NOT EXISTS collab_exchange_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  direction   TEXT NOT NULL,        -- export / import
  pack_uuid   TEXT NOT NULL,
  machine_label TEXT,
  kinds_json  TEXT,
  sha256      TEXT NOT NULL,
  hmac_verified INTEGER,            -- 1/0/NULL(未提供口令)
  result_json TEXT,                 -- 各段 新增/跳过/覆盖 计数
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
```
**前端**（page-backup「数据备份中心」新区块「离线协作包」）：导出向导（勾选段 + 可选口令）→ 导入三步（选文件 → 校验结果横幅：hmac ✓绿 / 未验证 amber 警示 / sha256 失败红色阻断 → 冲突清单逐条选择 → 提交）。台账表。
**验收**：导出→异机（或删表模拟）导入全量落库；篡改 payload 一字节 → sha256 校验阻断；错口令 → hmac 失败警示；field_code 冲突默认跳过、勾选覆盖生效；`desens_uuid_map`/价格数据永不入包（构造后断言包内无）；导入全程单事务（中途抛错零残留）。
**测试段**：`S98 协作包`（导出结构/防篡改/冲突三态/敏感排除/事务回滚 ≈6 例，纯 DB 离线）。

---

## §9 总装清单与里程碑

**新增表 ×11**：`hazop_studies` `hazop_rows` `graph_snapshots` `moc_requests` `doe_campaigns` `doe_runs` `batch_genealogy` `sop_documents` `diagnosis_sessions` `historian_mapping_templates` `collab_exchange_log`
**新增服务 ×8**：`compliance-report-service` `doe-service` `batch-trace-service` `hazop-service` `moc-service` `sop-service` `diagnosis-service` `collab-pack-service`（V5-8 并入 historian-import-service）
**新增 IPC 命名空间 ×7**：`hazop:` `moc:` `doe:` `trace:` `sop:` `diag:` `collab:`（V5-3 挂既有 audit、V5-8 挂既有 historian）
**新增页面 ×2**：`page-safety-center`（HAZOP+MOC）`page-doe-center`（DOE）；其余全部挂既有页（case-review / ml-monitor / audit-center / data-gateway / backup）
**新增 Token op ×6**：`hazop.edit` `moc.edit` `doe.edit` `trace.edit` `sop.edit` `collab.import`（后者 10 分钟一次性）
**ML 端改动**：**零**（全部复用既有端点，这是本期最大的风险优势）
**新增测试段**：S90–S98（全部离线可跑，仅 S92 的 suggestNext 段需 ML 在线随 S64 模式 skip）

**每卡 DoD（同 V4.0 验收门）**：`npm run verify` 全绿（tsc + 回归≥当日基线 + i18n 0 缺失 + design:lint）；写 IPC 过 token；报告类输出带边界声明；完工 [list.md](list.md) 🔄→✅ + 本文件文末追加完成记录。

**工作量汇总**：V5-α 7.5 人天 / V5-β 14 人天 / V5-γ 8 人天 / V5-δ 5 人天，**合计 ≈34.5 人天**（多人并行约 3-4 周）。

---

## 完成记录

（待开工后追加：功能编号 + 改动文件 + 验证结果 + 遗留）

### 2026-07-03 · V5-3/V5-8/V5-5/V5-6 速赢闭环

- **V5-3 数据出境合规报告一键导出**：新增 `src/services/compliance-report-service.ts`，在 `audit:` IPC / preload / `page-audit-center` 接入合规统计与 HTML 报告导出；统计外发、脱敏执行、C 类阻断、恢复审计、高危操作，金丝雀检出表缺席时明确返回 `detections=null`，不臆造落库。
- **V5-8 导入映射模板记忆**：在 v9 迁移新增 `historian_mapping_templates`，扩展 `historian-import-service` 的表头签名、模板保存/命中/停用能力，并在 `historian:` IPC / preload / `page-data-gateway` 增加模板面板。
- **V5-5 批次谱系追溯**：在 v9 迁移新增 `batch_genealogy`，新增 `src/services/batch-trace-service.ts` 与 `trace:` IPC / preload，并在 `page-case-review` 增加批次谱系工具；支持任务自动建边、手工补边/删边、上下游递归追溯与环保护。
- **V5-6 SOP 生成器**：在 v9 迁移新增 `sop_documents`，新增 `src/services/sop-service.ts` 与 `sop:` IPC / preload，并在 `page-case-review` 增加黄金批次生成 SOP、列表、导出、签发入口；SOP 参数读取严格使用三表三正确值列，字段专属处置规则优先于全局规则。
- **安全与门禁**：新增 `trace.edit`、`sop.edit` Capability Token 写操作；新增 S90/S91/S93/S96 回归段覆盖合规统计、映射模板、批次谱系、SOP 生成/签发锁定。
- **验证**：`npm run build` 通过；`npm test` 通过（527/0/14，跳过均为 ML 离线段）；`npm run verify` 通过（tsc + 回归 + i18n 0 缺失/0 待译 + design lint 报告模式）。
- **遗留**：未启动 V5-1/V5-2/V5-4/V5-7/V5-9；本轮未新增 ML 端能力。

### 2026-07-03 · V5-4 DOE 实验设计工作台闭环

- **数据库与权限**：在 v10 版本迁移新增 `doe_campaigns`、`doe_runs` 及查询索引；新增高危写操作 `doe.edit`，战役创建、推荐点落库、结果回录均经 Capability Token 校验。
- **服务与 IPC**：新增 `src/services/doe-service.ts` 与 `src/main/ipc/doe.ts`，支持战役创建/列表/详情、下一轮推荐、结果回录、收敛曲线；推荐逻辑复用既有 ML `/suggest_sampling`，不新增 ML 引擎，ML 离线或未训练模型时阻断式返回降级错误；`recordResult` 只更新 DOE 轮次表，不写 ML 训练数据。
- **前端工作台**：新增 `src/renderer/pages/page-doe-center.js`、导航与 preload `window.api.doe`，提供战役列表、轮次表、推荐下一轮、结果 JSON 回录、SVG 收敛曲线与安全执行边界说明；新增 UI 文案同步补入 `src/renderer/locales/en.js`。
- **测试段**：新增 `S92 DOE 实验设计`，覆盖战役 create/list/get、目标字段缺失阻断、回录不污染训练数据、maximize 收敛曲线；ML 在线推荐段在 ml_server 离线时按既有模式 skip。
- **验证**：`npm run build` 通过；`npm test` 通过（531/0/16，跳过均为 ML 离线相关段）；`npm run verify` 通过（tsc + 回归 531/0/16 + i18n 0 缺失/0 待译 + design lint 报告模式）。
- **遗留**：未启动 V5-1/V5-2/V5-7/V5-9；本卡未新增 ML 端能力，仅复用已存在 `/suggest_sampling`。

### 2026-07-03 · V5-7 异常诊断向导（根因反推）

- **数据库**：`src/main/db-migrations.ts` 的 `VERSIONED_MIGRATIONS` 新增 v11 包 `diagnosis_sessions`（轻量会话日志 + created_at 索引，免 token 写，口径=decision_snapshots）；legacy 基线数组未动。
- **服务**：新增 `src/services/diagnosis-service.ts`——`listSymptoms()`（症状源=causal_edges DISTINCT child ∪ field_dictionary 温度/压力/质量类字段，分组返回）/ `diagnose(symptoms)`（沿 causal_edges child→parent 反向 BFS，深度≤4，已访问集防环；根因得分=各症状到该根因最强路径 p_value 连乘取 max 再对多症状求和；命中路径逐边 sample_count 合计<5 标 weak_evidence；无路径明确降级文案；相似案例=本地 case-review 关键词检索 + `mlBridgeService.similarEpisodes` 探针，ML 离线降级不崩）/ `listSessions()`。BBN 节点命名口径已核实与写入侧一致（ipc/rule.ts 以驳回标签 category=parent / label=child 建边，节点名=自由中文文本）。
- **IPC**：新增 `src/main/ipc/diag.ts` 命名空间 `diag:`（`diag:symptoms` / `diag:run` / `diag:sessions`，全免 token），在 `ipc/index.ts` 注册；`preload.ts` 暴露 `window.api.diag.*`。
- **前端**：`src/renderer/pages/page-ml-monitor.js` 新增高级 Tab「异常诊断」——症状分组多选 checkbox → 根因排序卡（得分条 + 命中样本数 + weak 徽标 amber + 逐边 p_value/样本数路径链可展开）→ 相似案例区（可跳案例复盘）→「记入案例复盘」快捷入口；只用 CSS 变量 + `icon()` 无 emoji + 等宽数字 + escapeHtml；新增文案同步 `src/renderer/locales/en.js`。
- **测试段**：新增 `S97 异常诊断`——反向 BFS 得分（A→B→C 链 p=0.8/0.7，症状 C 反推 A 得分 0.56、B 得分 0.7）/ 环 A→B→A 防死循环 / sample_count<5 出 weak / 空网降级不崩，纯 DB 离线 4 例。
- **偏离卡片说明**：卡片验收写「选症状 C → 根因 A 得分 0.56 排首」。实测按算法（中间节点 B 亦为合法根因，路径 B→C 强度 0.7 > A 的 0.56）B 排首、A 次之，A 得分独立正确=0.56。此为算法诚实性优先的正确行为（更直接的根因得分更高），非缺陷；测试据此断言 A 得分=0.56 且 B 排首。
- **验证**：`npm run build` 通过（tsc 零错误）；`npm run verify` 通过——回归 **535/0/16**（跳过均为 ML 离线段）+ i18n 0 缺失/0 待译 + design lint 报告模式。

### 2026-07-03 · V5-1 HAZOP 辅助分析

- **数据库**：`src/main/db-migrations.ts` 的 `VERSIONED_MIGRATIONS` 新增 v12 包 `hazop_studies` + `hazop_rows`（+ `idx_hazop_rows_study` 索引）；legacy 基线数组未动。
- **服务**：新增 `src/services/hazop-service.ts`——`generateStudy(processCode, areaCode?, title)` 按卡片六步：① `cp_graph_nodes`（process_code + parent_area_code 圈定）取区内节点 + 关联边；② 节点绑定测点经 `field_dictionary.standard_field_type` 过滤温度/压力/流量/液位四类；③ 参数×引导词全组合（温压液默认 more/less，流量加 none/reverse，映射表写死服务内）；④ safeguards 预填=命中 `constraint_rules`(target_scope_code=field/node/node_code) + `industrial_limits` 区间；⑤ consequences 候选=边 medium 匹配 `substance_safety_props`（别名归一匹配范式对齐 rule-engine `GLOBAL-FLAMMABILITY-MARGIN`，只作危险性提示前缀不写结论）；⑥ causes 候选=`causal_edges` 中 child=参数 field_code 的 parent 列表。`updateRow` 改后置 `ai_prefilled=0`（留痕已复核）；`getStudy` / `listStudies` / `deleteStudy` / `buildReportHtml(studyId, lang)`（标准 HAZOP 表 + 常驻声明，中英表头切换）。单事务落库。
- **IPC / 权限**：新增 `src/main/ipc/hazop.ts` 命名空间 `hazop:`（`listStudies`/`getStudy`/`reportHtml` 免 token；`generate`/`updateRow`/`deleteStudy` 走 `hazop.edit`），在 `ipc/index.ts` 注册；`ipc-capabilities.ts` HIGH_RISK_OPS + OP_TTL_OVERRIDES(8h) 新增 `hazop.edit`；`preload.ts` 暴露 `window.api.hazop.*`。
- **前端**：新建页面 `src/renderer/pages/page-safety-center.js`「安全合规中心」，Tab 骨架内实现 Tab-1「HAZOP」——研究列表 → 生成向导（工艺/装置区）→ 行编辑表格（按节点分组折叠、AI 预填/已复核徽标、改行转已复核）→ 导出报告（走 `report:exportDoc`），常驻声明「分析结论以专家评审会为准」。**Tab-2「变更管理」(V5-2) 预留接入点见 `page-safety-center.js` 内 `SAFETY_TAB_2 接入点①`（`renderSafetyCenter` 内 tab 按钮处，第 48 行）与 `接入点②`（`_safetyRenderActiveTab` 内容分派处，第 78 行）**，两处均已 disabled 占位。index.html 引入脚本/页容器/侧边栏项，app.js 挂 PAGE_NAMES/副标题/switchPage 分派 `renderSafetyCenter`。新增文案同步 `src/renderer/locales/en.js`。
- **测试段**：新增 `S94 HAZOP`（纯 DB 离线 5 例）——生成行数=Σ(参数×引导词)=8（N1 温+压=4，N2 流量 4 引导词=4，非四类字段不参与）/ safeguards 命中规则+硬限位+causes BBN 候选 / 丙烷介质危险提示进 consequences / updateRow 后 ai_prefilled→0 / 报告 HTML 非空含全部行且中英表头切换。
- **验证**：`npm run build` 通过（tsc 零错误）；`npm run verify` 通过——回归 **540/0/16**（+5 S94，跳过均为 ML 离线段）+ i18n 0 缺失/0 待译 + design lint 报告模式。
- **遗留**：Tab-2 变更管理（V5-2）未实现，仅预留骨架；本卡 ML 端零改动。
- **遗留**：未启动 V5-1/V5-2/V5-9；本卡零 ML 端改动（similarEpisodes 为既有端点，诊断向导无当前任务序列上下文时该区按设计降级为不可用）。

---

### ✅ V5-2 · MOC 变更管理 — 完成记录（2026-07-03）

- **前置抽取（架构要求，先抽再用）**：把 B5 的读库内联版 `diffTopology` 的 diff 核心抽为**纯函数** `diffGraphSets(setA, setB)`，落在 `src/services/scaleup-service.ts`（模块级导出函数，约第 178 行；同时导出类型 `GraphDiffSet` / `GraphSetsDiff` / `DiffEdgeEntry`，及模块级 `diffNodeChanges`/`diffEdgeChanges`/`diffNodeBrief`/`diffCanonicalJson`/`diffSortKeys`）。`diffTopology` 改为「读库→`loadGraphByCode`+`buildEdgeMap` 组装两份 set→调 `diffGraphSets`→包裹 project/level/warnings 元数据」，删除原 `nodeBrief/nodeChanges/edgeChanges/canonicalJson/sortKeys` 私有方法。**等价重构**：S84-1/S84-2 既有测试仍全绿，行为未变。MOC 跨快照对比调同一纯函数（`toDiffSet` 从快照 JSON 还原 `nodesByCode`+`edgeMap`）。
- **数据库**：`db-migrations.ts` `VERSIONED_MIGRATIONS` 新增 **v13** 包 `graph_snapshots`（process_code/snapshot_json/sha256/reason）+ `moc_requests`（状态机列 + before/after_snapshot_id + diff/rule_check/econ_impact JSON + approver/approved_at/approve_note）+ 两索引；legacy 数组未动。
- **服务**：新建 `src/services/moc-service.ts`——`createRequest(p)` 落库 + 自动拍改前快照（`listAllNodes`+`listAllEdges`+每节点 `listNodeMetrics` 全量序列化→键排序 canonical JSON→sha256，同图两拍 sha 稳定一致）；`assess(mocId)` 拍改后快照→`diffGraphSets` 出 diff→**规则重检**（变更涉及节点/边跑 `constraint_rules` 红灯 + `industrial_limits` 黄灯 + 边介质 `substance_safety_props` 燃爆/自燃裕度黄灯，复用 HAZOP safeguards 查询范式）→**econ_impact_json 置 null**（`econ:marginalImpact` 需 recommendation 上下文，MOC 快照场景不适用，UI 显示"待经济模块"）；`approve(mocId, verdict, note, approver)` 状态机单向 `draft→assessed→approved/rejected→implemented`，非法跳转抛 `code='BAD_STATE'`；`get`/`listAll`/`getSnapshot`/`buildReportHtml(id, lang)`（含两快照 sha256 + diff + 规则重检证据链，中英切换）。
- **IPC / 权限**：新建 `src/main/ipc/moc.ts` 命名空间 `moc:`（`list`/`get`/`reportHtml` 免 token；`create`/`assess`/`approve` 走 `moc.edit`；**`approve` 额外 `ctx.requireAdmin()` admin-only**，requester/approver 以 `ctx.currentUser()` 为准防伪造），`ipc/index.ts` 注册；`ipc-capabilities.ts` HIGH_RISK_OPS + OP_TTL_OVERRIDES(8h) 新增 `moc.edit`；`preload.ts` 暴露 `window.api.moc.*`。
- **前端**：`page-safety-center.js` 接入点①（去 disabled + `safetySwitchTab` 放行 `moc`）②（内容分派加 `renderMocInto`）已启用；实现 Tab-2「变更管理」——变更单列表（状态徽标语义色：草稿灰/已分析蓝/批准绿/驳回红/实施主色）→ 详情：改前/改后 diff 视图（新增绿/缺失红/变化黄清单）+ 规则重检红黄灯 + 经济影响卡（待模块灰显）+ 审批区（admin 可见，批准/驳回/确认实施）→ 导出记录单（`report:exportDoc`）。CSS 变量 / `window.icon()` 无 emoji / 等宽数字 / escapeHtml；新增文案 `t()` + `en.js` 同步（遮蔽作用域 map 回调内用 `window.t()`）。Tab-1 HAZOP 内容未动。
- **测试段**：新增 `S95 MOC`（纯 DB 离线 5 例）——快照 sha256 稳定/`diffGraphSets` 纯函数节点边差集/改图谱后 assess 出 diff + 硬限位黄灯命中/状态机非法跳转（assessed→implement）抛 BAD_STATE + 合法链 approve→implement/报告含两快照 sha256 + 中英表头。S84 等价重构测试仍绿。
- **验证**：`npm run build` 零错误；`npm run verify` 通过——回归 **545/0/16**（+5 S95，跳过均为 ML 离线段）+ i18n 0 缺失 + design lint 报告模式通过。
- **偏离说明**：卡片写「econ:marginalImpact 可用时调」，但源码 `economicCalcService.marginalImpact(recommendationId)` 入参是**建议 ID**（依赖 recommendation 的结构化调整字段），MOC 快照 diff 场景无 recommendation 上下文，无法直接套用——按卡片第 261 行兜底约定 `econ_impact_json=null`，UI 显示「待经济模块」。**以源码为准**。

---

### ✅ V5-9 · 离线协作包（.cgxpack） — 完成记录（2026-07-03）

- **包格式**：manifest（kind='cgxpack'/version/pack_uuid/machine_label/created_at/content_kinds/process_code）+ payload（五段白名单：graph/rules/cases/golden/dictionary）+ `sha256`=SHA256(JSON.stringify(payload)) 完整性 + `hmac`=HMAC-SHA256(sha256, 口令) 真实性（可选；`crypto.createHmac`，口令不落盘不入包）。sha256 不匹配 → parse 抛 `SHA256_MISMATCH` 红色阻断；口令错/包未签名 → `hmacVerified=false` 警示；未提供口令 → `null`「未验证来源」amber 警示。文件上限 100MB（外来文件=攻击面）。
- **敏感排除（导出侧强制）**：只 SELECT 五段白名单表，价格/许可证/用户/审计/`desens_uuid_map` 结构性不可能入包；再过 `field_classification external_send_allowed=0 AND enabled=1` 黑名单——dictionary 段整行剔除、graph 段涉敏测点绑定剔除、节点 `linked_field_code`/边 `linked_flow_field_code` 涉敏引用置 null；graph 段不导出 `calibration_date`/health 等本机运行态列。测试断言包文本内无 C 类字段码、无 desens 原始值、payload 键 ⊆ 五段白名单。
- **冲突语义（逐段照卡片第 364-370 行）**：dictionary 键=field_code，已存在且内容不同→默认跳过、`dictionaryOverwrite[]` 逐条勾选覆盖，**绝不自动改码**；graph 键=process_code 已存在→整段二选一 skip（默认）/ `new_process`（`${code}_import_<YYYYMMDD>` 或用户自定义，撞码抛 `PROCESS_EXISTS` 阻断；节点/边全部换新 UUID；测点绑定走正常校验——field_code 已绑定任一本机节点 → 抛 `FIELD_BOUND` **阻断式报错**=铁律 #8 兜底，字典缺字段则跳过该绑定不隐式建字段）；rules 键=rule_code 跳过/`rulesOverwrite[]` 逐条覆盖；cases/golden 按 task_code 只增不改（case_code 已存在、任务本机不存在、golden 已钦定均跳过）。
- **数据库**：`db-migrations.ts` `VERSIONED_MIGRATIONS` 新增 **v14** 包 `collab_exchange_log`（direction/pack_uuid/machine_label/kinds_json/sha256/hmac_verified/result_json + created_at 索引）；legacy 数组未动。
- **服务**：新建 `src/services/collab-pack-service.ts`——`exportPack(opts)`（收集五段 + 敏感过滤 + 写盘 + 台账）/ `parsePack(filePath, passphrase?)`（结构/大小/sha256 硬校验 + hmac 软返回）/ `previewImport(filePath)`（每段 新增 n/重复 n/冲突 m 逐条列出；graph 段预警 processExists + boundFieldConflicts + missingFields）/ `commitImport(filePath, resolutions)`（**单事务**：dictionary→rules→graph→cases→golden→台账，任一段抛错整体回滚零残留，含台账行本身）/ `listExchangeLog()`。
- **IPC / 权限**：新建 `src/main/ipc/collab.ts` 命名空间 `collab:`——`collab:export(opts, token)` / `collab:commitImport(path, resolutions, token)` 均 **admin + `collab.import` token 一次性消费**（export 在保存对话框确认后、写盘前消费，取消不消费）；`collab:parse(path?, passphrase?)`（path 空则弹打开对话框）/ `collab:preview(path)` / `collab:log()` 免 token；导出/导入写 audit_logs（COLLAB_PACK_EXPORTED / COLLAB_PACK_IMPORTED）。`ipc-capabilities.ts` HIGH_RISK_OPS 新增 `collab.import`，**OP_TTL_OVERRIDES 覆写 10 分钟一次性**（刻意不给 8h）。`ipc/index.ts` 注册；`preload.ts` 暴露 `window.api.collab.*`。
- **前端**：`page-backup.js`「数据备份中心」新增区块——导出向导（五段勾选 + 工艺下拉 `graph:listProcesses` + 本机标识 + 可选口令）→ 导入三步（选文件并校验 → 校验横幅：hmac ✓绿 / 未验证来源 amber / sha256 失败红阻断 → 冲突清单逐条勾选（dictionary/rules 复选框、graph radio skip/存为新工艺 + 新码输入、绑定撞码红色预警）→ 提交（单事务））+ 交换台账表（方向/来源机/内容段/SHA256 等宽/来源验证/结果计数/时间）。CSS 变量 / `window.icon()` 无 emoji / 等宽数字 / escapeHtml 全部动态文本；新增文案 `t()` + `en.js` 同步。
- **测试段**：新增 `S98 协作包`（纯 DB 离线 6 例）——导出结构四段齐全 + 台账 / 敏感排除（C 类字段、desens_uuid_map、价格断言包内无）/ 篡改 payload 一字节 → SHA256_MISMATCH 阻断 / 口令 HMAC 三态（对 true / 错 false / 未提供 null）/ dictionary 冲突默认跳过 + 勾选覆盖生效且绝不改码 / graph 绑定撞已绑定字段 → FIELD_BOUND 阻断且零残留（字典/工艺/节点/台账全回滚）。
- **验证**：`npm run build` 零错误；`npm run verify` 通过（exit 0）——回归 **551/0/16**（+6 S98，跳过均为 ML 离线段）+ i18n 0 缺失 + design lint 报告模式通过。
- **设计取舍说明**：① 卡片 IPC 签名 `collab:export(opts,token)` 带 token——实现按字面从严：导出与导入同走 `collab.import` 一次性 token（导出=知识资产出机，同属高危，宁保守勿激进）。② graph 段「存为新 process」不复用 industry-pack 的 `cloneWithProcessPrefix` 整包改码路径——卡片明令「批量导入绝不隐式改码」，故只换 node/edge UUID、field_code 原样走绑定校验、撞码即阻断。③ cases 段 `linked_task_id NOT NULL`，异机导入按 task_code 解析本机任务，解析不到跳过并在预览标注「本机无对应任务」（跨机任务本体不入包，属知识资产红线外）。
