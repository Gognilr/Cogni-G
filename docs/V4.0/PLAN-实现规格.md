# 工智策 V4.0 · 逐功能实现规格书（Implementation Spec）

> **配套**：[PLAN.md](PLAN.md)（战略规划）/ [list.md](list.md)（状态源）/ [工智策_软件功能说明书_v4.0.0.md](工智策_软件功能说明书_v4.0.0.md)（需求源）
> **定位**：本文件是"拿到即可落地"的施工图——每个功能给出**可直接粘贴的 DDL、精确到函数签名的服务/IPC、preload 条目、前端落点与交互、算法步骤、i18n、验收 DoD、测试段**。实现者按卡片逐项写即可，无需再做架构判断。
> **铁律**：遵守 CLAUDE.md 全部永久规则。后端 TS 严格模式、前端 Vanilla JS；写 IPC 必过 Capability Token；经济敏感值（价格/成本/利润）属 C 级**永不进 prompt/外发**；新增 UI 文案即时 i18n（`t('中文')` + 同步 en.js）。

---

## §0 通用脚手架（每次新增"IPC 命名空间"或"页面"的精确接入点）

> 本节是所有卡片复用的接线手册。卡片里只写"按 §0-A 接 IPC""按 §0-B 接页面"，不再重复。

### §0-A 新增一个 IPC 命名空间（以 `econ` 为例）

| 步骤 | 文件 | 动作 |
|---|---|---|
| 1 | `src/main/database.ts` | 在 `SQL_MIGRATIONS` 数组**末尾**追加 `CREATE TABLE IF NOT EXISTS …`（幂等；`ALTER TABLE … ADD COLUMN` 失败静默由现有迁移器吞掉） |
| 2 | `src/main/ipc/econ.ts`（新建） | 仿 [src/main/ipc/economics.ts](../../src/main/ipc/economics.ts) 写 `export function registerEconHandlers(_ctx: IpcContext): void { … }`；写操作开头 `const e = requireEditToken(token); if (e) return e;` |
| 3 | `src/main/ipc/index.ts` | `import { registerEconHandlers } from './econ';` + 在 `registerAllIpcHandlersInner` 内调用 `registerEconHandlers(ctx);` |
| 4 | `src/main/preload.ts` | 在 `window.api` 对象里加 `econ: { … }` 命名空间（仿 `graph:` 段，行 156–204）；写方法签名带 `token?: string` 末参 |
| 5 | `src/main/ipc-capabilities.ts` | **登记新的独立 op**（见下"Token op 铁律"），不复用 `graph.edit` |

**⚠ Token op 铁律（核对 [ipc-capabilities.ts:28-68](../../src/main/ipc-capabilities.ts) + [page-process-graph.js:5503/5509](../../src/renderer/pages/page-process-graph.js) 后定稿）**：
系统**仅二元角色**（`admin` / 操作员=非 admin，见 app.js `isOperatorRole`），**无"专家"角色**。高危 op 走 `HIGH_RISK_OPS` 白名单，设计规范明确（capabilities 行 33-35 `event.edit` 先例）：**轻量域写不应复用 `graph.edit` 这一"图谱拓扑级 token"**——`graph.edit` token 在离开工艺组态中心页时被清缓存，**别的页面取不到**。

**源码排查结论（重要，避免被上一版误导）**：现有 H4 `economics:upsert/delete` 的**全部 4 处写调用都在 `page-process-graph.js`**（经济系数嵌在该页"统一字段编辑器"内，与 `dict.upsertField` **共用同一个 graph.edit token**）。因此**现状无 bug**，复用 graph.edit 在该页是正确的。问题只会在 V4.0 **新建的独立页 `page-economics-center`** 上兑现——它没有 graph.edit token。故：

```ts
// src/main/ipc-capabilities.ts —— HIGH_RISK_OPS 集合内追加（仅给 V4.0 新表/新页用）：
'econ.edit',      // V4.0：价格账套/条目/字段绑定/碳因子/原料替代 等新表写操作（page-economics-center 上取得）
'scaleup.edit',   // V4.0：放大项目/三级数据/推演写操作（page-scaleup-center 上取得）
// OP_TTL_OVERRIDES 内追加（仿 event.edit 8h 会话级）：
'econ.edit': 8 * 60 * 60 * 1000,
'scaleup.edit': 8 * 60 * 60 * 1000,
```
> **不要动 H4**：现有 `economics:list/upsert/delete`（`field_economics` 逐字段边际系数）**保持 graph.edit 不变**——它在工艺组态中心页内工作正常，强行迁到 econ.edit 反而会弄坏 [page-process-graph.js:5509](../../src/renderer/pages/page-process-graph.js)（该处只有 graph.edit）。`field_economics` 系数编辑**继续留在工艺组态中心页**（与字段元数据同源同页）；`page-economics-center` 对 `field_economics` **只读**（`economics:list` 免 token）。`econ.edit` 仅服务于本规格 A3/A5/A8 等**新表**的写操作。**不重命名 economics: 命名空间**（避免触动 4 处既有调用），新表用新 `econ:` 命名空间并存即可。

**鉴权样板**（每个写 handler 复用；econ 命名空间用 `econ.edit`，scaleup 用 `scaleup.edit`）：
```ts
import { capabilityManager } from '../ipc-capabilities';
import { ipcOk, ipcErr } from '../ipc-result';
function requireEconToken(token?: string) {
  try { capabilityManager.verify(token || '', 'econ.edit', { reusable: true }); return null; }
  catch (e) { return ipcErr('CAPABILITY_REQUIRED', (e as Error).message); }
}
```
**前端取 token**：page-economics-center / page-scaleup-center 各自实现 `ensureEconToken()`（仿 [page-process-graph.js `_pgRequestEditToken`](../../src/renderer/pages/page-process-graph.js)：调 `auth:requestCapability(password,'econ.edit')`，前端缓存 ~25s 留余量，**离开页面清缓存**）。
**返回值约定**：一律 `ipcOk(data)` / `ipcErr(code, msg)`（`IpcResult{ ok, data?, errorCode?, errorMsg? }`）。数值入参一律 `parseFloat`/`parseInt`。所有用户/数据值注入 HTML 前必过 `escapeHtml()`。

### §0-B 新增一个页面（以 `page-economics-center` 为例）

| 步骤 | 文件 | 动作 |
|---|---|---|
| 1 | `src/renderer/pages/page-economics-center.js`（新建） | 顶层定义全局函数 `async function renderEconomicsCenter() { var el = getPageContentEl(); if(!el) return; … }`（仿 [page-case-review.js](../../src/renderer/pages/page-case-review.js)，纯 Vanilla JS，用 `window.api.*`、`escapeHtml`、`showToast`、`t()`） |
| 2 | `src/renderer/index.html` | ① 在页面骨架区加 `<div id="page-economics-center" class="page" style="display:none"></div>`；② 在脚本加载区加 `<script src="pages/page-economics-center.js"></script>`（顺序在 app.js 之前，与其它 page-*.js 并列） |
| 3 | `src/renderer/app.js` `switchPage` 的 render 分发 switch（约 1385–1404 行） | 加 `case 'page-economics-center': renderEconomicsCenter(); break;` |
| 4 | `src/renderer/app.js` 顶部 `PAGE_NAMES`（约 8–27 行）+ `PAGE_SUBTITLES`（约 32–51 行） | 加 `'page-economics-center': '经济效益推演中心'` 与副标题 |
| 5 | `src/renderer/index.html` 侧边栏 | 在合适分组加 `<div class="nav-item" data-page="page-economics-center">…图标+文案…</div>`（图标走 `ui-icons.js`） |
| 6 | 角色门（如需限管理员） | `app.js` 的 `isPageAllowedForCurrentRole`（约 1176 行）内登记。**仅二元角色 admin/操作员**：价格账套/条目/碳因子/行业包编辑 = admin-only；分析/What-if/放大推演/沙盘演练 = 操作员可用 |

### §0-D · UI / 字体 / 令牌合规铁律（所有卡片强制遵守，源：[视觉系统精装修-总体设计方案.md](../V3.0/视觉系统精装修-总体设计方案.md) + styles.css）

> 本节是硬约束。下方卡片里出现的任何"图标符号/颜色/字号"描述均为**语义示意**，落地一律按本节规范，不得照抄 emoji 或硬编码色值。

1. **无 emoji，统一图标**：所有图标走 `window.icon('name')`（[ui-icons.js](../../src/renderer/pages/ui-icons.js)），**禁止 emoji**（💰🔒💸✓ 等本规格内仅为示意）。缺图标名则新增到 ui-icons.js，不临时塞字符。
2. **只用 CSS 变量，不写死色值**：正负/告警颜色用 `var(--color-status-safe)`(#10B981 绿)/`var(--color-status-critical)`(#E11D48 红)/`var(--color-status-warning)`(amber)/`var(--color-status-info)`(蓝)；背景/文字用 `--color-bg-*`/`--color-text-*`。SVG 图表内的 stroke/fill 同样引 `var(--…)`。
3. **字号走 `--text-*` 阶梯**（12/13/14/16/22 + KPI 大号 `--text-2xl/3xl`），间距走 `--space-*`，圆角走 `--radius-*`。禁 `calc(9px)`/`calc(10px)` 等碎片。
4. **数字等宽**：毛利/成本/CI/碳排等一切关键数字用 JetBrains Mono + `font-variant-numeric: tabular-nums`（复用 `.data-table` 既有范式）。
5. **标准页面外壳**：新页用既有页头/工具栏/（可选）状态栏组件契约与既有类（`.toolbar`/`.card`/`.data-table`/`.btn`/`.btn-primary`/语义色调按钮 `.btn-danger/-warning/-success`），不自造布局；实色 CTA 仅 `.btn-primary`。
6. **escapeHtml**：所有用户/DB 值注入 innerHTML 前过 `escapeHtml()`。
7. **即时 i18n**：新文案 `t('中文')` 包裹并同步入 [en.js](../../src/renderer/locales/en.js)；`forEach(function(t){…})`/`var t=` 等**遮蔽作用域内用 `window.t()`**；**禁用 `\n` 作 key**（多行拆句）。
8. **单机·非实时红线**：V4.0 不引入任何实时轮询/ticking/活数/流式/在线遥测。一切经济/放大数值=**任务派生静态快照**，刷新时机=用户点算/跑推演。A4 What-if 的"拖动即时重算"是**用户驱动的本地重算**（防抖 250ms），非实时数据流——文案与动效不得暗示在线遥测。

### §0-C 经济数据模型总览（A 模块公共底座，先建后用）

本规格把经济数据拆成**两套互补模型**，实现者务必理解分工：

| 模型 | 表 | 用途 | 谁用 |
|---|---|---|---|
| **绝对模型** | `econ_items` + `econ_prices` + `econ_field_links` + `econ_price_books` | 全量成本/收入/毛利核算 | A1、A2、A8、B4、C4 |
| **边际模型** | `field_economics`（**已存在**，H4） | 每单位变化的 CNY 系数，快速算 Δ利润 | A4、A6、A7、C3、C5 |

> 两套并存不冲突：绝对模型回答"现在赚多少"，边际模型回答"这一调动赚/亏多少"。A6 优化目标用边际系数（轻、快、可微）；A1 总览用绝对模型（全、准、可追溯）。

---

### §0-E · ML 调用契约（A4/A5/A6/B2 公共底层，**防 B3-4 同类坑**，核对 [ml-bridge-service.ts:65/318](../../src/services/ml-bridge-service.ts) + [ipc/ml.ts:1230](../../src/main/ipc/ml.ts)）

> 上一轮审查在 ML 这层抓到**最易放大的契约错误**。凡卡片涉及 ML，一律按本节，不得自创扁平特征接口。

1. **预测入参不是"扁平特征向量"**：`mlBridgeService.predict / predictEphemeral` 的签名是 `{ task_id:number, context_json:Record<string,unknown> }`，`context_json` = **原始** `TaskContextPackage`，**非脱敏包**。取包的规范两行式（[ipc/ml.ts:1067/1320/1401](../../src/main/ipc/ml.ts) 实证）：
   ```ts
   const taskDetail = processRepository.getTaskDetail(taskId);
   const contextPkg = taskContextBuilder.build(taskDetail);
   ```
   进程内服务层直接调 `mlBridgeService.*`，**不走 IPC**。
2. **What-if/反事实覆盖必须改嵌套结构**：Python `_extract_feature_row` 的工艺参数**只从 `layer3_process_dynamic[].stages[].units[].metrics[].actual_value` 读，从不读扁平 `process_metric_values`**（[ipc/ml.ts:1230-1233](../../src/main/ipc/ml.ts) 的 B3-4 修复教训）。故施加 override = **深拷贝 context_json 后，遍历该嵌套路径按 field_code 改 `actual_value`**（仿 ml.ts 的 `makeCtx`）。改扁平数组 = 静默空转、预测不变。
   > **⚠ 别被架构报告的"Layer 1–6"概念名误导**：报告 5.1 把六层叫"基础工艺参数/时序/原料质量/设备/图谱/经验"，那是**讲解性命名，不是 JSON key**。真实 JSON 键是 `layer3_process_dynamic` 等——**一律以 `taskContextBuilder.build()` 实际产出的键为准**（用调试打印或读 task-context-builder.ts 确认），不要按报告的层号去猜键名。
3. **临时预测用 `predictEphemeral`**：它**不落库**，不会覆盖任务已存基线预测；`predict()` 会 `saveMLPrediction`，What-if/原料替代/放大推演**必须用 `predictEphemeral`**。
4. **读输出走顶层字段**：`MLPredictionOutput` 已顶层暴露 `ood_status('in_dist'|'near_boundary'|'out_of_dist'|'unknown')`、`ood_score`、`confidence_score`、`trust_score`、`trust_score_breakdown`、`prediction_json(string，需 JSON.parse)`、`anomaly_flags_json`。OOD 判定 = `ood_status !== 'in_dist'`，**不要**自己解析 prediction_json 找 OOD。
5. **反推（A6/A7）契约**：`reverseInfer/reverseInferSubmit` payload **必须带 `process_code`**（[page-ml-monitor.js:1924](../../src/renderer/pages/page-ml-monitor.js) 实证：`{ target_values, process_code }`）；`target_values` / `feature_bounds` / `fixed_features` / `econ_coeffs` 的**键必须是真实 field_code**（小写蛇形，与训练模型列一致——见记忆「ML 特征命名必须匹配字段字典」）。**前置条件**：该 process 已训练 **XGBoost** 模型（非 xgboost/未训练时 reverseInfer 返回 `error`，A6 须优雅降级提示"先训练模型"）。输出 = `feature_recommendations[]` + `predicted_at_optimum` +（numPareto≥2 时）`pareto_solutions[]`。
6. **进程路由统一**：一切 ML 调用按 task 的 `process_code` 路由；`process_code` 为空时遵守 **P1-01 安全门**（不调 ML、走降级），不得静默落默认工艺 needle_coke。

---

## A 模块 · 经济效益推演中心

### A3 · 经济数据字典与价格账套管理 ★地基，最先做

**目标**：管理原料/产品/能源的可计价条目（item）与多套价格账套（book），账套可切换、带生效期。

**数据模型**（追加到 `database.ts` SQL_MIGRATIONS 末尾，可直接粘贴）：
```sql
CREATE TABLE IF NOT EXISTS econ_items (
  item_code    TEXT PRIMARY KEY,                 -- 平台级可计价条目码（如 raw_naphtha / prod_needle_coke / energy_steam_mp）
  item_type    TEXT NOT NULL,                    -- raw / product / energy
  name         TEXT NOT NULL,
  default_unit TEXT,                             -- 计价单位（t / kWh / Nm3 / GJ…），与 unit_conversions 同族
  note         TEXT,
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS econ_price_books (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  name           TEXT NOT NULL,                  -- 账套名（如 "2026Q3 现价" / "长协价"）
  currency       TEXT NOT NULL DEFAULT 'CNY',
  is_active      INTEGER NOT NULL DEFAULT 0,     -- 1=当前激活账套（全局至多一个）
  effective_from TEXT,                           -- 生效日 ISO
  note           TEXT,
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS econ_prices (
  book_id    INTEGER NOT NULL,                   -- → econ_price_books.id
  item_code  TEXT NOT NULL,                      -- → econ_items.item_code
  unit_price REAL NOT NULL,                      -- C 级商业机密：永不出境
  unit       TEXT,                               -- 价格单位；空=用 econ_items.default_unit
  PRIMARY KEY (book_id, item_code)
);
-- 测量字段 → 可计价条目 绑定（哪个位号是某条目的消耗量/产出量/能耗量）
CREATE TABLE IF NOT EXISTS econ_field_links (
  field_code TEXT PRIMARY KEY,                   -- → field_dictionary.field_code（全局唯一，沿用铁律#8）
  item_code  TEXT NOT NULL,                      -- → econ_items.item_code
  link_role  TEXT NOT NULL DEFAULT 'consume',    -- consume(原料/能耗消耗量) / output(产品产出量)
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```
> **C 级定级落实**：`econ_prices.unit_price` 与一切派生成本/毛利属 C 级。实现 A1 时，参与核算的"价格/成本/利润"字段必须在 `field_classification` 标 `external_send_allowed=0`，由现有脱敏管线 P0_BLOCK（[desensitization-pipeline.ts:512](../../src/services/desensitization-pipeline.ts)）强制屏蔽——这就是 C1。

**IPC**（按 §0-A，文件 `src/main/ipc/econ.ts`，命名空间 `econ:`；✔=需 `econ.edit` token，按 §0-A `requireEconToken`；写操作 admin-only）：
| 通道 | 入参 | 鉴权 | 逻辑 |
|---|---|---|---|
| `econ:listItems` | `(itemType?)` | 免 | `SELECT * FROM econ_items [WHERE item_type=?] ORDER BY item_type,name` |
| `econ:upsertItem` | `(params,token)` | ✔ | INSERT…ON CONFLICT(item_code) DO UPDATE |
| `econ:deleteItem` | `(itemCode,token)` | ✔ | DELETE；前置检查无 econ_prices/econ_field_links 引用，有则 `ipcErr('IN_USE',…)` |
| `econ:listBooks` | `()` | 免 | 全部账套，is_active DESC |
| `econ:upsertBook` | `(params,token)` | ✔ | upsert |
| `econ:activateBook` | `(bookId,token)` | ✔ | 事务：`UPDATE econ_price_books SET is_active=0; UPDATE … SET is_active=1 WHERE id=?` |
| `econ:deleteBook` | `(bookId,token)` | ✔ | 级联删 econ_prices |
| `econ:listPrices` | `(bookId)` | 免 | JOIN econ_items 取 name/type |
| `econ:upsertPrice` | `(params,token)` | ✔ | upsert(book_id,item_code) |
| `econ:listFieldLinks` | `()` | 免 | JOIN field_dictionary 取 field_name |
| `econ:upsertFieldLink` | `(params,token)` | ✔ | upsert(field_code) |
| `econ:deleteFieldLink` | `(fieldCode,token)` | ✔ | DELETE |

**preload**（`window.api.econ.*`，全部写方法末参带 `token`）：照搬上表通道名 camelCase。

**前端**（按 §0-B 建 `page-economics-center.js`；A3 是该页一个 Tab "价格账套"）：
- 三块：① 账套列表（激活按钮高亮当前；新建/编辑 Modal：name/currency/effective_from）；② 选中账套的价格明细表（item × unit_price，行内编辑，单价用等宽数字）；③ 条目目录与字段绑定（econ_items CRUD + econ_field_links 下拉绑 field_code→item_code，field_code 选项来自 `window.api.dict` 或 `graph.listAllBoundMetrics`）。
- 写操作前取 `econ.edit` token（按 §0-A `ensureEconToken()`）；价格编辑为 admin-only（操作员只读）。

**i18n**：账套/激活/生效日/单价/计价条目/字段绑定/消耗量/产出量… 即时入 en.js。

**验收 DoD**：建 2 账套→切换 is_active 唯一性成立；绑定 field_code→item_code 后 A1 能取到价；删被引用 item 被 `IN_USE` 阻断。
**测试段**：`S70 经济账套`（建账套/激活互斥/价格 upsert/字段绑定/删引用阻断 ≈5 例，纯 DB+IPC 离线）。

---

### A2 · 能耗成本核算（分装置分项）

**目标**：把电/蒸汽/循环水/燃料气/氮气/压缩空气等能耗折算为成本，可按装置（node）分项汇总。

**数据模型**：复用 A3——能耗项 = `econ_items` 中 `item_type='energy'`；能耗量位号 = `econ_field_links` 中 `link_role='consume'` 且其 item 为 energy。**分装置归属**：能耗位号 `field_code` 通过 `cp_graph_node_metrics`（field_code→node_id）天然带节点归属，再由 `cp_graph_nodes.parent_area_code` 上卷到装置区。**无需新表**。

**后端服务** `src/services/economic-calc-service.ts`（A1/A2 共用，先建）：
```ts
export interface EnergyCostLine { item_code: string; name: string; node_code: string|null; area_code: string|null; qty: number; unit: string; unit_price: number; cost: number; }
export interface EconCalcResult {
  book_id: number; currency: string;
  raw_cost: number; energy_cost: number; product_revenue: number; gross_margin: number;
  raw_lines: CostLine[]; energy_lines: EnergyCostLine[]; product_lines: CostLine[];
  warnings: string[];   // 缺价/缺绑定/缺单位换算的提示
}
export class EconomicCalcService {
  /** 核算某任务在某账套下的成本/收入/毛利。bookId 省略=当前激活账套。 */
  calcForTask(taskId: number, bookId?: number): EconCalcResult;
  /** 仅能耗分项（A2 页面用），按 area_code 二次聚合 */
  energyByArea(taskId: number, bookId?: number): { area_code: string; cost: number }[];
}
```
**算法**（calcForTask）：
1. `book = bookId ?? activeBook`；无激活账套 → `warnings.push('未激活价格账套')`，价格按 0。
2. 取任务字段值映射 `Map<field_code, qty>`。**⚠ 不得复用 `goldenBatchRepository.getFieldValues`——它是坏的（见架构书 §10 BUG-1：对 raw/product 表用了不存在的 `actual_value` 列，prepare 即抛错）。** 在 economic-calc-service 内用**三表三正确列**读（见 [系统架构书-源码核验版.md §3.2](系统架构书-源码核验版.md)）：
   ```sql
   SELECT field_code, actual_value        AS v FROM task_process_metric_values     WHERE task_id=? AND actual_value        IS NOT NULL
   UNION ALL
   SELECT field_code, value_number        AS v FROM task_raw_material_metric_values WHERE task_id=? AND value_number        IS NOT NULL
   UNION ALL
   SELECT field_code, actual_value_number AS v FROM task_product_result_values      WHERE task_id=? AND actual_value_number IS NOT NULL
   ```
   （顺带：建议同时修 BUG-1 本体，让黄金批次对照恢复——见架构书 §10。）
3. 遍历 `econ_field_links`：对每个有值的绑定字段，查 `econ_items` 得 type/default_unit、查 `econ_prices(book,item)` 得 unit_price/unit。
4. **单位对齐**：若字段单位（field_dictionary.unit）≠ 价格单位，用 `unit_conversions`（[架构书 §8](系统架构书-源码核验版.md)：`base=from*factor+offset`，UNIQUE(from_unit,dimension,pack_id)，**只到 base 单位、无任意 from→to 直对**）——qty 先 `from_unit→base`，价格单位 `price_unit→base`，在 base 域相除对齐；**跨 dimension 不可换算**（factor 查不到/dimension 不一致）→ `warnings` 且该行 cost=0，不臆造。
5. `cost = qty × unit_price`。按 link_role/item_type 归入 raw_cost / energy_cost / product_revenue。
6. energy 行附 node_code（查 cp_graph_node_metrics）+ area_code（查 cp_graph_nodes）。
7. `gross_margin = product_revenue − raw_cost − energy_cost`。

**IPC**（econ.ts 续）：`econ:calcTask (taskId, bookId?)` 免 token（只读、本地）→ `ipcOk(EconCalcResult)`；`econ:energyByArea (taskId, bookId?)`。
**preload**：`econ.calcTask` / `econ.energyByArea`。

**前端**（page-economics-center Tab "能耗成本"）：能耗分项表（item × node × area × qty × 单价 × 成本）+ 按装置区分组小计条形。**边界声明常驻**："工艺优化边际测算，不替代财务核算"。
**验收**：构造含 2 能耗位号（不同 area）的任务 → 分项与 area 小计正确；缺价走 0+warning 不崩。
**测试段**：`S71 能耗核算`（calcForTask 三段金额 + energyByArea 聚合 ≈3 例）。

---

### A1 · 经济效益核算总览（毛利）★A 模块门面

**目标**：当前工况一键核算"原料成本 + 能耗成本 + 产品收入 = 毛利"，结果快照可追溯。

**数据模型**（核算快照，防篡改，仿 decision_snapshots）：
```sql
CREATE TABLE IF NOT EXISTS econ_calc_snapshots (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id         INTEGER NOT NULL,
  book_id         INTEGER,
  raw_cost        REAL, energy_cost REAL, product_revenue REAL, gross_margin REAL,
  breakdown_json  TEXT,                          -- 完整 EconCalcResult 序列化（C 级，本地存）
  sha256          TEXT,                          -- 对 breakdown_json 取哈希，防篡改
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_econ_snap_task ON econ_calc_snapshots(task_id, created_at);
```
**后端**：`EconomicCalcService.snapshot(taskId, bookId?): {id, sha256}`（calcForTask → JSON → sha256 → 落库）。
**IPC**：`econ:snapshot (taskId,bookId?,token)`（写，✔token）；`econ:listSnapshots (taskId)`（免）。
**前端**（page-economics-center 默认 Tab "核算总览"）：
- 顶部"毛利大数字卡"（绿/红随正负，等宽数字 tabular-nums）+ 三分量卡（原料成本/能耗成本/产品收入）。
- 瀑布图（收入−原料−能耗=毛利，用纯 SVG 或现有图表工具，**不引框架**）。
- "生成快照"按钮 + 历史快照列表（时间/毛利/sha256 前 8 位）。
- warnings 区（缺价/缺绑定醒目提示，引导去 A3 补全）。
**融合**：分析任务中心任务行加"经济核算"入口 → `switchPage('page-economics-center')` 并传 taskId（用现有全局 `currentEconTaskId` 模式，参考 `currentEditTaskId`）。
**验收**：核算数与手算一致；快照 sha256 稳定可校验；切账套重算变化。
**测试段**：`S72 核算总览`（snapshot 落库 + sha256 校验 + listSnapshots ≈3 例）。

---

### C1 · 经济字段脱敏与本地核算（融入·保密与审计中心）

**目标**：价格/成本/利润字段一律本地计算，**禁止外发**（进 prompt/外发文本/云调用一律屏蔽）。

**实现**（几乎零新代码，靠既有机制配置化）：
1. **定级**（**核对 [database.ts:1579-1585](../../src/main/database.ts) + [audit-repository.ts:458-468](../../src/repositories/audit-repository.ts)；注意：`external_send_allowed` 在 `field_classification` 表，不在 `field_dictionary`——架构报告 5.3/7.1 此处有误**）：A 模块涉及的价值字段（凡进入 `field_economics` 或 `econ_prices` 语义的 field_code）在 `field_classification` 写 `classification='C'` + `external_send_allowed=0` + **`enabled=1`**（列：`field_code/field_category/classification/restore_whitelist/external_send_allowed/notes/pack_id/enabled`）。提供一键脚本：把已绑定 econ_field_links 为 product/price 的字段批量标 C。
   > **⚠ enabled 陷阱（务必守）**：`getFieldClassification` 只取 `enabled IS NULL OR enabled=1` 的行——**C 类行若被置 `enabled=0`，脱敏管道视其为"未配置"→回退默认策略→经济值可能被放行外发**。故经济字段的分级行必须保持 `enabled=1`，且审计页对"禁用 C 类经济字段"的操作要二次确认+红色警示。
2. **强制屏蔽已天然生效**：[desensitization-pipeline.ts:512 `isHardBlocked`](../../src/services/desensitization-pipeline.ts) 对 `external_send_allowed=0` 字段在所有层最前置 P0_BLOCK，优先于一切策略。**核实**：A 模块算出的毛利/成本是**渲染层派生值**，根本不进六层包/外发链路——确认 economic-calc 结果只走 `econ:*` 只读 IPC 到前端，绝不写入 task-context-builder 的六层包。
3. **第三道防线·金丝雀（强化项，已核实机制存在）**：[outbound-canary-service.ts:193](../../src/services/outbound-canary-service.ts) **已把 `field_economics` 的值播种为 `economics:${field_code}` 金丝雀**，外发文本若出现经济值即触发泄漏检测。V4.0 把**新增绝对模型的派生敏感量**（`econ_prices.unit_price`、核算出的 `gross_margin/raw_cost/energy_cost`）**一并加入金丝雀种子集**（在 canary 服务的 seed 扫描里追加 econ_prices 与快照分量），让价格/成本/毛利享受同款外泄兜底。
4. **审计中心标识**（page-audit-center）：字段分级表给 `external_send_allowed=0` 的经济字段加"经济机密·永不出境"徽标列（图标走 `window.icon('lock')`，无 emoji；徽标用 `var(--color-status-critical)` 色调）。
**验收**：标 C 的价格字段构造任务跑外发预览（page-context-view）→ 断言其值不出现在脱敏后文本；审计页徽标显示。
**测试段**：`S73 经济脱敏`（给 field 标 external_send_allowed=0 → desensitize 输出不含其值 ≈2 例，复用既有脱敏测试夹具）。

---

### C2 · 价值优化任务类型（融入·分析任务中心）

**目标**：任务可选"利润最大化/能耗最小化/成本最低化"目标，**零 schema 改动**（`analysis_tasks.task_type` 已是自由 TEXT，[database.ts:215](../../src/main/database.ts)）。

**实现**：
1. **枚举登记**：在任务创建向导（page-task-center 的 `showCreateTaskModal`）的 task_type 下拉加三个值：`profit_max` / `energy_min` / `cost_min`（中文标签即时 i18n）。
2. **策略模板联动**：`strategy_template_activations.task_type` 已按 task_type 激活脱敏模板（[database.ts:1546](../../src/main/database.ts)）→ 新增 task_type 自动可被模板绑定，无需改。
3. **提示词联动**：`prompt_templates.task_type`（[database.ts:607](../../src/main/database.ts)）按类型选模板 → 为三类各备一条"经济优化"领域提示词（指示 LLM 关注收率/能耗/成本权衡，但**不喂任何价格**）。
4. **下游识别**：external-model-call-service / 决策中心读 `task.task_type` 时识别这三类，触发 C3 经济影响展示。
**验收**：建 profit_max 任务 → 走通分析链路；模板/提示词按类型命中。
**测试段**：`S74 价值任务类型`（建三类任务 + 模板激活命中 ≈2 例）。

---

### C3 · AI 建议经济影响评估（融入·决策分析中心）

**目标**：决策中心每条 AI 建议旁显示"预计收益 / 成本变化 / 风险等级"。**全程本地**（用边际模型，不外发价格）。

**后端**：`EconomicCalcService.marginalImpact(recommendation): { deltaProfit:number|null, deltaCost:number|null, riskLevel:'low'|'mid'|'high', basis:string[] }`
**算法**：
1. 解析建议的结构化"参数调整"（recommendations 已有 `evidence_fields_json` + 建议正文里的目标字段与建议值；若无结构化 Δ 则返回 null，UI 显示"经济影响待量化"）。
2. 对每个调整字段 `f`，Δ = 建议值 − 当前值；查 `field_economics.value`（CNY/unit）→ `deltaProfit += Δ × value`。
3. riskLevel：由现有规则引擎拦截结果 + 物理验证 `physics_check_passed` + OOD 映射（已拦截=high；存疑=mid；通过=low）。
**IPC**：`econ:marginalImpact (recommendationId)` 免 token（只读本地）。
**前端**（page-decision-center 每条建议卡）：加一行"预计收益 +¥X/批 · 成本 Δ¥Y · 风险 中"（图标 `window.icon('coin')`/`window.icon('shield')`，金额等宽数字，正收益用 `var(--color-status-safe)`、亏损用 `var(--color-status-critical)`）。无系数字段灰显"待标注经济系数（去 A3/H4 补）"。
**红线**：deltaProfit 是**估算**，卡片注脚"边际估算，非财务核算"。
**验收**：给字段配 field_economics → 建议卡显示正确 Δ 利润；无系数优雅降级。
**测试段**：`S75 建议经济影响`（marginalImpact 计算 + 降级 ≈2 例）。

---

### A4 · What-if 利润推演

**目标**：滑动调整温度/压力/流量/配比 → **拖动即时重算**（用户驱动的本地重算，非实时遥测，守 §0-D.8 单机·非实时红线）质量、收率、能耗、利润变化。

**后端** `src/services/whatif-service.ts`（**严格按 §0-E**）：
```ts
export interface WhatIfInput { taskId:number; overrides: Record<string,number>; bookId?:number; } // 键=真实 field_code
export interface WhatIfResult {
  predicted: Record<string,number>;          // 解析自 prediction_json 的质量/收率/能耗目标
  baseEcon: EconCalcResult; newEcon: EconCalcResult;
  deltaProfit:number; deltaEnergyCost:number; deltaYield:Record<string,number>;
  oodFlag:boolean; confidence:number|null; warnings:string[];
}
export class WhatIfService { run(input: WhatIfInput): Promise<WhatIfResult>; }
```
**算法**（**勿用扁平向量——见 §0-E.2**）：
1. 取任务详情 → `const ctx = taskContextBuilder.build(taskDetail)`（原始六层包）；`process_code` 取自 task，空则按 P1-01 不调 ML、仅用边际系数（`field_economics`）估算 ΔProfit 并 `warnings.push('无工艺模型，经济差量为系数估算')`。
2. **深拷贝 ctx**，遍历 `layer3_process_dynamic[].stages[].units[].metrics[]`，对 `field_code ∈ overrides` 的项改写 `actual_value`（仿 ml.ts `makeCtx`；命中不到的 field_code 计入 warnings）。
3. `const out = await mlBridgeService.predictEphemeral({ task_id: taskId, context_json: modifiedCtx })`（**不落库**）；`predicted = JSON.parse(out.prediction_json)`；`oodFlag = out.ood_status !== 'in_dist'`；`confidence = out.confidence_score ?? null`。
4. 用 predicted 的产出/能耗量喂 `economic-calc` 算 newEcon；与 baseEcon（同任务原始预测/实测）求差。
5. oodFlag=true 醒目警示"已超出模型训练域，推演仅供参考"。
**IPC**：`econ:whatif (input)` 免 token（只读本地；overrides 是工艺参数非价格，全本地）。**注意**：本 handler 在主进程服务层直接调 `mlBridgeService`，前端经 `econ:whatif` IPC 触发即可，不要在渲染层拼 context_json。
**前端**（page-economics-center Tab "What-if"）：左侧参数滑杆（每个可调字段一条，范围取 industrial_limits/±3σ），右侧四仪表（质量/收率/能耗/利润）随拖动重算刷新（防抖 250ms，**用户驱动非遥测**）+ OOD 红条（`var(--color-status-critical)`）。
**验收**：调高某收率驱动参数 → deltaProfit 同号变化；OOD 触发警示。
**测试段**：`S76 What-if`（需 ML 在线，跟 S64 模式；run 返回 delta 一致性 ≈2 例）。

---

### A5 · 原料替代经济评估

**目标**：比较不同供应商/品质/价格原料切换后的综合经济效果。

**数据模型**（候选原料方案，轻表）：
```sql
CREATE TABLE IF NOT EXISTS econ_material_alternatives (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  item_code   TEXT NOT NULL,                     -- 被替代的原料条目 → econ_items
  alt_name    TEXT NOT NULL,                     -- 候选（供应商/品质标识）
  unit_price  REAL NOT NULL,                     -- 候选单价（C 级）
  quality_json TEXT,                             -- 候选品质字段覆盖 {field_code: value}
  note        TEXT,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
```
**后端** `src/services/material-substitution-service.ts`：`evaluate(taskId, alternativeId, bookId?): { base:EconCalcResult; alt:EconCalcResult; deltaMargin; predictedQualityDelta; verdict }`
**算法**：把候选的 `quality_json` 作为 overrides 走 A4 `whatif`（品质变化影响收率/质量），同时把 base 原料单价替换为候选 unit_price 算成本 → 综合 deltaMargin = 收益变化 − 成本变化。
**IPC/preload**：`econ:listAlternatives(itemCode)` / `econ:upsertAlternative(p,token)` / `econ:deleteAlternative(id,token)` / `econ:evaluateAlternative(taskId,altId,bookId?)`。
**前端**（Tab "原料替代"）：候选表 + "对比当前"按钮 → 双列对照（成本/品质/收率/毛利）+ verdict 徽标（更优/持平/更差）。
**验收**：低价低质候选 → 成本降但收率降，deltaMargin 符号正确。
**测试段**：`S77 原料替代`（evaluate 双列差 ≈2 例，ML 在线）。

---

### A6 · 差分进化经济目标自动寻优　＋　A7 · Pareto 多目标

**目标**：以利润最大/能耗最低/成本最低为目标，自动反推参数组合（A6）；并在利润/质量/能耗间求帕累托前沿（A7）。**复用现有 DE/Pareto 引擎**，仅新增"经济目标函数"。

**ML 端改动**（`ml/server.py` `ReverseInferenceEngine.infer`）：
- 新增 payload 字段：
  - `objective_kind`: `'target'`（现状默认）| `'economic'`（新）
  - `econ_coeffs`: `{ feature_or_target_col: cny_per_unit }`（来自 field_economics，**本地传入**，localhost 计算不外发）
  - `econ_sense`: `'maximize'`（利润）| `'minimize'`（能耗/成本）
- economic 目标函数（替换 target_loss）：对候选 x→预测各目标→`profit = Σ econ_coeffs[col]×value(col) + Σ econ_coeffs[feat]×x[feat]`；DE 最小化 `−profit`（maximize）或 `+cost`（minimize）。**保留**既有 `physical_constraints`（质量守恒/单调性）罚项与 bounds。
- Pareto（A7）：现有 `num_pareto_solutions>=2` 三方案模式已在（[server.py:3825](../../ml/server.py)）；为经济模式提供三目标权重组合（利润优先/质量优先/能耗优先）复用同框架，输出 `pareto_solutions[]`。
- **不新建优化器**：仅在 `make_objective` 内分支 `objective_kind`。

**TS 端**：`src/services/econ-optimizer-service.ts`（**严格按 §0-E.5**）
```ts
export class EconOptimizerService {
  /** 组装经济目标 → 调 ml-bridge reverseInferSubmit；返回 job_id（异步轮询沿用现有 #24 机制） */
  optimizeEconomic(processCode:string, opts:{ sense:'maximize'|'minimize'; targetMetric:'profit'|'energy'|'cost'; constraints?:Record<string,[number,number]>; numPareto?:number }): Promise<{job_id:string}>;
}
```
逻辑：从 `field_economics` 取相关 **field_code（真实小写蛇形列名）→value** 组成 `econ_coeffs`；energy/cost 模式只取能耗/成本类系数；构造 payload **必须含 `process_code`**（[page-ml-monitor.js:1924](../../src/renderer/pages/page-ml-monitor.js) 范式）+ `objective_kind:'economic'` + `econ_sense` + `num_pareto_solutions` → 复用 `mlBridgeService.reverseInferSubmit/Status/Cancel`（已存在 #24 异步三件套）。**前置**：processCode 须已训练 XGBoost 模型，否则 reverseInfer 返回 error → 降级提示"请先为该工艺训练模型"（不臆造解）。结果消费 `feature_recommendations[]` / `predicted_at_optimum` / `pareto_solutions[]`。
**IPC**：`econ:optimizeSubmit` / 复用现有 `ml:reverseInferStatus|Cancel`（无需新增轮询通道）。
**前端**（page-ml-monitor 反算面板增"经济目标"模式开关，或 page-economics-center Tab "自动寻优"）：选目标（利润/能耗/成本）+ 约束（参数上下限）+ 方案数（1 或 3=Pareto）→ 进度条（复用现有反算进度 UI）→ 结果：推荐参数组合 + 预期毛利 + 帕累托三方案对照表。
**红线**：寻优结果必须经规则引擎/物理验证二次校验后才提示"可执行"；超 industrial_limits 的解标红剔除。
**验收**：profit_max 寻优给出毛利≥基线的参数解；numPareto=3 返回三张差异化方案；约束被遵守。
**测试段**：`S78 经济寻优`（ML 在线：economic 目标 submit→status→done，解在 bounds 内，毛利≥基线 ≈3 例）。

---

### A8 · 碳排与绿色工厂核算

**目标**：能耗折算碳排，评估节能改造效益与碳成本影响。

**数据模型**（碳因子，平台级，行业包可提供）：
```sql
CREATE TABLE IF NOT EXISTS econ_carbon_factors (
  energy_type   TEXT PRIMARY KEY,                -- electricity / steam_mp / fuel_gas / …（与 econ_items energy 对齐）
  kg_co2_per_unit REAL NOT NULL,
  unit          TEXT NOT NULL,                   -- 因子分母单位（kWh / GJ / t…）
  source        TEXT,                            -- 因子出处（如"电网基准 0.581 kgCO2/kWh"）
  pack_id       TEXT NOT NULL DEFAULT 'builtin'
);
```
**后端** `src/services/carbon-accounting-service.ts`：`carbonForTask(taskId, bookId?): { totalKgCo2:number; lines:{energy_type,qty,kgCo2}[]; carbonCost?:number }`（qty 来自 A2 能耗分项，单位经 unit_conversions 对齐因子单位）；可选碳价 → carbonCost。`savingsOf(scenarioDeltaEnergy)` 估节能改造减排。
**IPC/preload**：`econ:carbonTask(taskId,bookId?)` 免 token；碳因子 CRUD `econ:listCarbonFactors`/`upsertCarbonFactor(p,token)`。
**前端**（Tab "碳排核算"）：总碳排大数字 + 分能源种类堆叠条 + 与 A6 节能方案联动显示"减排 X t/年"。
**验收**：能耗 × 因子 = 碳排正确；缺因子 warning。
**测试段**：`S79 碳排`（carbonForTask 折算 ≈2 例）。

---

## B 模块 · 研发放大推演中心

> **总览**：小试→中试→生产三级，各绑一套工艺图谱（复用 process_code 隔离）。B 模块**强制不确定性**：任何放大预测必须输出置信区间 + OOD/外推警示，禁止点估计当真值（红线二）。

### B1 · 小试→中试→生产三级数据管理 ★B 地基

**数据模型**：
```sql
CREATE TABLE IF NOT EXISTS scaleup_projects (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  description TEXT,
  status      TEXT NOT NULL DEFAULT 'active',   -- active / archived
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS scaleup_levels (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id    INTEGER NOT NULL,               -- → scaleup_projects.id
  level         TEXT NOT NULL,                  -- lab / pilot / prod
  process_code  TEXT,                           -- 绑定的工艺图谱（→ cp_graph_nodes.process_code）
  scale_basis_json TEXT,                        -- 规模基准 {volume_m3, throughput_tph, geom_ratio…}（放大准则用）
  dataset_note  TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(project_id, level)
);
```
**后端**：`src/services/scaleup-service.ts`（B1–B5 总编排）—— B1 段：`createProject` / `listProjects` / `upsertLevel(projectId, level, processCode, scaleBasis)` / `getProject(id)`（含三级 levels）。
**IPC 命名空间** `scaleup:`（按 §0-A，新文件 `src/main/ipc/scaleup.ts`，写需 token）：`scaleup:listProjects`/`createProject(p,token)`/`upsertLevel(p,token)`/`getProject(id)`/`deleteProject(id,token)`。
**前端**（按 §0-B 建 `page-scaleup-center.js`，菜单"研发放大推演中心"）：项目列表 + 项目详情三列卡（小试/中试/生产，各显示绑定工艺、规模基准、数据状态、"绑定图谱"按钮调 `graph.listProcesses` 选 process_code）。
**验收**：建项目→三级各绑不同 process_code→getProject 返回三级；level 唯一约束生效。
**测试段**：`S80 放大项目`（建项目 + 三级 upsert + 唯一约束 ≈3 例）。

### B2 · 放大推演引擎 ★核心，强制置信区间

**目标**：基于 SINDy 动力学 + 相似放大准则 + ML 预测，推演放大后的质量/收率/能耗，**带不确定性**。

**实现路线（**优先低风险 TS 编排，避免新 Python 端点引入新 bug 面**）**：
- **首选（TS 编排，复用既有 predict）**：B2 用 from_level（小试/中试）process 的**已训练模型**做预测——按 §0-E 构造 from_level 任务的原始 context_json、把 `operating_point` 覆盖进嵌套 `layer3...metrics[].actual_value`，调 `predictEphemeral` 得 `predicted` + `ood_status` + `interval`（若模型支持分位）。**不确定性放大在 TS 侧做**：`ci_width = base_interval × (1 + k·ln(scale_ratio))`（scale_ratio 越大越宽）；OOD = `out.ood_status!=='in_dist'` 或 scale_ratio 超出已记录的训练尺度域。**零新 Python 端点**。
- **可选增强（仅当需跨尺度物理校正时再加）**：`/discover_correlations` 增 `scale_invariant:true`（复用 `field_type_dimensions` 做 Buckingham π 无量纲化，[database.ts](../../src/main/database.ts) 已有该表）输出无量纲式，供 TS 侧对预测趋势做相似准则校正。**不新增 `/scaleup_predict` 整端点**，把校正逻辑放 scaleup-service，便于单测与回滚。
**TS 端**（scaleup-service B2 段）：`runScaleup(projectId, fromLevel, toLevel, operatingPoint): Promise<ScaleupRun>` → 由两级 `scale_basis_json` 的 volume/throughput 比算 `scale_ratio` → 走上面"首选"路线 → 落 `scaleup_runs`。
**数据模型**：
```sql
CREATE TABLE IF NOT EXISTS scaleup_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL,
  from_level  TEXT NOT NULL, to_level TEXT NOT NULL,
  scale_ratio REAL,
  predict_json TEXT,                            -- {col:{mean,ci_low,ci_high}}
  risk_json   TEXT,                             -- B3 填
  econ_json   TEXT,                             -- B4 填
  ood         INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
```
**IPC**：`scaleup:run(projectId,fromLevel,toLevel,operatingPoint,token)` ✔；`scaleup:listRuns(projectId)`。
**前端**（page-scaleup-center "推演" Tab）：选 from/to 级 + 录入目标工况点 → 结果卡每个目标显示 `均值 ±CI`（误差棒 SVG）；**OOD 时整卡红边 + "超训练域，仅供参考"横幅**。
**红线落实**：UI 永远显示 CI，绝不只显示 mean；ood/extrapolation_warning 必须可见。
**验收**：scale_ratio 增大 → CI 变宽；超域触发 ood 红条；predict_json 落库可回看。
**测试段**：`S81 放大推演`（ML 在线：runScaleup 经 predictEphemeral 返回 CI 且 ratio↑→CI 变宽、超域 ood=1 ≈3 例）。

### B3 · 放大风险量化评估

**目标**：评估放大失败概率、设备风险、原料与时间损失、参数敏感度。
**后端**（scaleup-service B3 段）：`assessRisk(runId): RiskReport`
**算法**（设备约束的真实落点见 [系统架构书 §4.3/4.4/4.6](系统架构书-源码核验版.md)）：① **失败概率**：由 B2 的 CI 宽度 + OOD + 关键目标越界概率（预测分布落在 `industrial_limits.min_value/max_value` 外的尾概率，主键 `param_code`=field_code）合成 0–1 分；② **参数敏感度**：复用 DE/反算的局部梯度，或对 operating_point 各维 ±5% 扰动跑 B2 推演看目标变化幅度排序；③ **设备风险（⚠ 列在边/节点上，不在"节点 design_pressure"）**：放大后工况对照——**管线/流体**越限读 `cp_graph_edges.design_pressure/design_temperature/medium`（边），**设备本体**越限读 `cp_graph_nodes.physical_constraints_json`（如 `{"max_temp":250}`）+ `class_attrs_json`；物质安全裕度按 `edges.medium`→`substance_safety_props`（via aliases）匹配；④ **原料/时间损失**：失败概率 × 单次放大试验成本（用户录入或 econ 估）。
**IPC**：`scaleup:assessRisk(runId,token)` ✔（写 risk_json）。
**前端**（"风险" Tab）：失败概率仪表 + 敏感度 Tornado 图 + 设备越限红黄灯表。
**验收**：高 CI/超域 run → 高失败概率；敏感度排序稳定；设备越限正确点亮。
**测试段**：`S82 放大风险`（assessRisk 三段 ≈2 例）。

### B4 · 放大经济性评估

**目标**：放大后毛利/成本/收益及替代现有生产的经济价值。
**后端**（scaleup-service B4 段）：`assessEcon(runId, bookId?): EconCalcResult & { roi, paybackHint, vsCurrentMargin }` —— 把 B2 预测的产出/能耗量喂 `economic-calc`（绝对模型）算放大级毛利；与当前生产级黄金批次毛利比；ROI = 年化毛利增量 / 改造投资（投资用户录入）。
**IPC**：`scaleup:assessEcon(runId,bookId?,token)` ✔（写 econ_json）。
**前端**（"经济性" Tab）：放大级毛利卡 + 与现产对照 + ROI/回收期（注脚"边际估算，不替代财务核算"）。
**验收**：放大级毛利由预测量正确推出；vsCurrent 差额符号正确。
**测试段**：`S83 放大经济`（assessEcon ≈2 例，ML 在线）。

### B5 · 三级图谱拓扑差异对比

**目标**：对比三级图谱，标注新增/缺失/变化的设备与管线。
**⚠ 架构要求（2026-07-02 追加，V5.0 MOC 复用）**：diff 核心必须写成**纯函数** `diffGraphSets(setA, setB)`（输入两份 `{nodes, edges, metrics}` 集合，不感知 project/level），放独立模块（如 `src/services/graph-diff-util.ts`）；`diffTopology` 只做"取两级数据 → 调纯函数"的薄封装。V5.0 的 MOC 变更管理（同 process 跨时间快照 diff，见 [../V5.0/PLAN-实现规格.md](../V5.0/PLAN-实现规格.md) V5-2）将直接复用该纯函数。
**后端**（scaleup-service B5 段；列归属见 [系统架构书 §4.3/4.4](系统架构书-源码核验版.md)）：`diffTopology(projectId, levelA, levelB): { addedNodes, removedNodes, changedNodes, addedEdges, removedEdges, changedEdges }` —— 各级 `process_code` 调 `graphRepository.listAll(processCode)` 取节点/边：**节点**按 `node_code` 求集合差，changedNodes 比 `physical_constraints_json/class_attrs_json/equipment_class/node_type`；**边**按 `(from_node,to_node,medium)` 求集合差，changedEdges 比 `design_pressure/design_temperature/flow_quantity`。
**IPC**：`scaleup:diffTopology(projectId, levelA, levelB)` 免 token（只读）。
**前端**（"拓扑差异" Tab，也可挂 page-process-graph）：左右双画布（AntV X6，复用现有只读画布渲染）+ 差异高亮（新增绿/缺失红/变化黄）+ 差异清单表。
**验收**：两级图谱节点/边差集正确；变化属性逐项列出。
**测试段**：`S84 拓扑差异`（diffTopology 集合差 ≈2 例，纯 DB）。

---

## C 模块剩余 · C4 / C5

### C4 · 黄金批次库经济增强（融入·黄金批次/案例复盘）

**目标**：黄金批次增毛利/单位能耗成本/单位原料成本/综合经济评分，可按经济指标筛选。
**实现**（不改 golden_batches 表结构，经济值**按需动态计算**而非冗余存，避免账套切换后陈旧；非实时遥测，仅在打开页面/切账套时算）：
1. `GoldenBatchRepository` 或前端调 `econ:calcTask(task_id)` 为每条黄金批次算 EconCalcResult。
2. 综合经济评分 = 归一化(毛利) 加权（可配权重，默认毛利 0.5 / 单位能耗成本 0.3 / 单位原料成本 0.2）。
3. **IPC**：`econ:goldenEconRows()` → 对 `goldenBatchRepository.listActive()` 每条附经济分量（一次性批量算）。
**前端**（page-case-review 黄金批次区）：表格加"毛利/单位能耗成本/单位原料成本/经济评分"列 + 按经济评分排序/筛选。
**验收**：黄金批次行显示经济列；切账套后数值随之变（因按需动态算）。
**测试段**：`S85 黄金批次经济`（goldenEconRows 附加分量 ≈2 例）。

### C5 · 设备健康经济损失诊断（融入·工艺图谱/ML 监控/案例复盘）

**目标**：把结垢、催化剂失活、效率下降等转化为"每天经济损失"。
**后端** `src/services/equipment-loss-service.ts`（复用 [equipment-health.ts](../../src/services/equipment-health.ts) 的运行时长/相位派生）：
```ts
export interface LossEstimate { node_code:string; degradationKind:string; dailyLossCny:number; basis:string[]; confidence:number|null; }
export class EquipmentLossService {
  /** 由设备退化（健康基线偏移）→ 经济损失/天 */
  estimateForNode(taskId:number, nodeId:string): LossEstimate;
  estimateForTask(taskId:number): LossEstimate[];
}
```
**算法**：① 由 equipment-health 取运行时长/相位 → 退化程度代理量（如换热器结垢用传热效率下降代理：当前 vs 基线 ΔT/能耗上升）；② 退化导致的能耗增量或收率下降 → 用 `field_economics`（边际系数）或 econ 能耗价折算 → CNY/天；③ confidence 来自 ML 预测可信度，缺则 null。
**IPC**：`econ:equipmentLoss(taskId)` / `econ:equipmentLossNode(taskId,nodeId)` 免 token。
**前端**：① page-process-graph 节点属性面板加"估计损失 ¥X/天"（`window.icon('alert')`，等宽数字，损失额 `var(--color-status-warning)`）；② page-ml-monitor 设备健康卡汇总；③ case-review 复盘附损失。
**红线**：损失是估算，注脚标注；退化代理量缺数据时不臆测（返回 null + "数据不足"）。
**验收**：构造能耗较基线上升的节点 → dailyLoss>0；缺基线返回 null 不崩。
**测试段**：`S86 设备损失`（estimateForNode 折算 + 缺数据降级 ≈2 例）。

---

## D 模块 · 复用能力外壳

### D1 · 操作员虚拟推演培训（融入·H6 沙箱）

**⚠ 先核对 H6 真实机制（[sandbox-mode.ts](../../src/main/sandbox-mode.ts)）**：沙箱**不是独立 DB 文件**，而是把**整个 userData 重定向**到 `<userData>/sandbox/` 并**重启进入**（非进程内热切换）。含义：① 跑的是**同一套 database.ts**，故 `training_sessions` 表**正常进 `SQL_MIGRATIONS`**（不要裸建表），它会物理落在"当前激活的 userData"——沙箱模式下落沙箱目录、生产模式下落生产库（生产库里只是空表，不影响）；② 进入沙箱 = 写 `.sandbox-active` 标记 + 重启，是重操作。**D1 演练只在已处于沙箱模式时可用**：`training:*` 入口先 `isSandboxActive()`，否则返回 `SANDBOX_ONLY` 并引导用户去系统设置"进入训练沙箱"（触发重启），不在演练页内即时切沙箱。

**目标**：基于 H6 沙箱（userData 级隔离/模型隔离/不耗 ε/强制 local_only）做培训外壳：案例训练→参数演练→后果推演→评分→培训报告。
**数据模型**（追加到 `database.ts` `SQL_MIGRATIONS` 末尾，与其它表一致；运行期由 sandbox 重定向决定落哪个 userData）：
```sql
CREATE TABLE IF NOT EXISTS training_sessions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  trainee     TEXT,                              -- 学员标识
  case_ref    TEXT,                              -- 来源案例/异常工况 ID
  scenario_json TEXT,                            -- 初始工况
  actions_json  TEXT,                            -- 学员参数调整序列
  score_json    TEXT,                            -- {safety,quality,economy,energy,total}
  report_json   TEXT,                            -- 复盘报告
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
```
**后端** `src/services/training-service.ts`（**仅在沙箱模式下可用**，强制 local_only）：
- `startSession(caseRef): {sessionId, scenario}` —— 从 case-review/异常工况载入初始工况。
- `applyAction(sessionId, overrides): WhatIfResult` —— 复用 A4 `whatif`（沙箱模型）算后果（质量/能耗/成本/风险）。
- `finishSession(sessionId): { score, report }` —— 评分：安全性（规则引擎未触红线得分）/质量达标率/经济性（毛利）/能耗，加权综合；报告记录关键决策点。
**IPC 命名空间** `training:`（新文件 `src/main/ipc/training.ts`；**入口前置断言** `sandboxMode.isActive()`，非沙箱直接 `ipcErr('SANDBOX_ONLY',…)`）：`training:start`/`training:action`/`training:finish`/`training:listSessions`。
**前端**（沙箱模式下 case-review/黄金批次加"进入沙盘演练"入口；演练界面：工况展示 + 参数调整 + 即时后果四仪表（拖动即时重算，非遥测）+ 提交评分 + 报告导出复用 report 服务）。
**红线**：全程 local_only、不耗差分隐私 ε、数据隔离在沙箱 userData 目录——这些由 H6 既有机制（userData 重定向）保证，training-service **不得**绕过。
**验收**：沙箱内建会话→调参→后果刷新→评分报告生成；非沙箱调 training:* 被拒。
**测试段**：`S87 沙盘培训`（沙箱内 start→action→finish + 非沙箱拒绝 ≈3 例）。

### D2 · 行业工艺包管理增强（融入·G0 行业包）

**目标**：在现有行业包机制（[industry-pack-service.ts](../../src/services/industry-pack-service.ts) + 12 个 `.cgpack`）补"经济模型模板"与"放大推演模板"两段，并完善导入/安装/升级/卸载。
**实现**（核对 [industry-pack-service.ts](../../src/services/industry-pack-service.ts)：现 `.cgpack` payload 含 12 段——field_dictionary/constraint_rules/cp_graph_nodes/edges/node_metrics/equipment_classes/cycle_types/area·stage·product_definitions/prompt_templates/industrial_limits；`sha256 = SHA256(JSON.stringify(payload))`；导入单事务 INSERT OR IGNORE/REPLACE）：
1. **`.cgpack` 序列化扩展**：`manifest.version` 由 `'1.0'` 升 `'1.1'`；payload 新增两**可选**段（**向后兼容**：老包 v1.0 无此段，解析时按缺省空段处理，不报错；sha256 自然覆盖新段无需特殊处理）：
   - `economics`: `{ items:[econ_items 行], carbon_factors:[econ_carbon_factors 行], field_links:[econ_field_links 行] }`（**绝不含价格/账套**——`econ_prices`/`econ_price_books` 是厂内 C 级机密，永不随包分发）。
   - `scaleup_template`: `{ levels:[{level, scale_basis_json}], suggested_fields:[…] }`（放大数据结构骨架）。
2. **导入**（industry-pack-service `importPack`，在现 12 段事务内追加两段）：解析两新段 → upsert 到 econ_items/econ_carbon_factors/econ_field_links/（放大模板写 scaleup 骨架）；沿用现 SHA256 校验 + Capability Token（`pack.import`，已在 HIGH_RISK_OPS）+ 单事务回滚。
3. **导出**（`exportPack`）：把当前 builtin 经济条目/碳因子/字段绑定（**剔除价格**）+ 放大模板打入包。
4. **卸载/升级**：复用现有包生命周期；经济段卸载只删 pack_id 匹配的 builtin-外条目。
**前端**（行业包管理 UI）：包详情用徽标展示"含经济模型 / 含放大模板"（`window.icon('check')`，无 emoji，CSS 变量着色）；导入预览列出将写入的条目数。导入为 admin-only。
**红线**：**价格/成本绝不入包**（仅条目/因子/绑定结构）；导入写操作过 `pack.import` token。
**验收**：导出含经济段的包 → 在空库导入 → econ_items/carbon_factors 落库且无任何价格；老包仍可导入。
**测试段**：`S88 行业包经济段`（exportPack 含经济段无价格 + importPack 回填 ≈3 例）。

---

## §9 总装与里程碑校验清单

> 每阶段合并前逐条打勾，对齐 PLAN.md 验收门。

**通用（每个 PR）**：
- [ ] `npm run build` tsc 零错误
- [ ] `npx electron test/run-tests.js` 全绿（新增 S 段已加）
- [ ] `npm run i18n:check` 0 缺失 0 空值（新文案已入 en.js）
- [ ] 写 IPC 全部过 Capability Token；经济敏感字段经 page-context-view 验证不外发
- [ ] 经济/放大输出带边界声明 + 不确定性（CI/OOD）

**新增表汇总**（建库后核对存在）：`econ_items` `econ_price_books` `econ_prices` `econ_field_links` `econ_calc_snapshots` `econ_material_alternatives` `econ_carbon_factors` `scaleup_projects` `scaleup_levels` `scaleup_runs` `training_sessions`（正常进 SQL_MIGRATIONS；运行期落当前激活 userData，沙箱模式下即沙箱目录）。
**新增服务**：`economic-calc-service` `whatif-service` `material-substitution-service` `econ-optimizer-service` `carbon-accounting-service` `scaleup-service` `equipment-loss-service` `training-service`。
**新增 IPC 命名空间**：`econ:`（**与既有 `economics:` 并存，不合并不重命名**——见 §0-A Token 铁律的源码排查）、`scaleup:`、`training:`。
**新增页面**：`page-economics-center` `page-scaleup-center`。
**ML 端改动**：`/reverse_infer` +`objective_kind=economic`（A6/A7，**必带 process_code**）；`/discover_correlations` +`scale_invariant`（**可选**，B2 仅跨尺度物理校正时）。**B2 首选 TS 编排 `predictEphemeral`，不新增 `/scaleup_predict` 整端点**（降风险，见 B2 卡）。
**新增测试段**：S70–S88（离线段可常规跑；S76/S78/S81/S83/S88 等需 ML 在线，按 list-修复文档 S64 流程起无 token dev ML）。
