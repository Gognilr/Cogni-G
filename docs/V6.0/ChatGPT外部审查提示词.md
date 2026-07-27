# V6.0 · ChatGPT 外部代码审查提示词（可直接复制）

> 用途：请具备本仓库源码读取权限的外部模型（ChatGPT / GPT-5 Codex 等）对全项目做对抗性缺陷审查，**V6.0 战线为最高优先级**。
> 生成日期：2026-07-27 ｜ 审查基线：`3cb5a07~1..HEAD`（V6.0 立项至今：250 文件 / +29176 −8291 行）
>
> **使用方法**：把下面「审查提示词正文」整段复制给对方，每轮只改末尾【本轮任务】一行；其余段落每轮保持不变（保证口径一致）。

---


---

## 分批计划（每轮只做一批）

| 批次 | 范围 | 文件数 / 总行数 | 单独成批的理由 |
|---|---|---|---|
| 1 | `db-migrations.ts` + `db-schema.ts` + `database.ts` | 3 / **6037** | 幻影列 / 迁移断链是 P0 之源，且能独立判定 |
| 2 | `src/main/ipc/` 新增 16 模块 + `preload.ts` + `ipc-capabilities.ts` | 18 / **2182** | 鉴权与输入校验面，横向对比最有效 |
| 3 | `file-adapters/*` + `import-receipt-service.ts` + `data-factory/*` | 16 / **3290** | 外来文件解析 = 安全 + 假绿双高危 |
| 4 | 质量门 / 协调 / 量纲 / 稳态 / 训练准入 | 6 / **2680** | 数学正确性，需要集中脑力 |
| 5 | 经济三件套 + 三层披露 / 证据抽屉 / formatQuantity | 6 / **927** | 规则 #15/#16/#17 合规性 |

---

## 行数对账表（它交报告时逐行核，谎报行数=覆盖不足）

**批次 1**

| 文件 | 行数 |
|---|---|
| `src/main/db-migrations.ts` | 4179 |
| `src/main/database.ts` | 1151 |
| `src/main/db-schema.ts` | 707 |

**批次 2**

| 文件 | 行数 | | 文件 | 行数 |
|---|---|---|---|---|
| `preload.ts` | 956 | | `ipc/lims-import.ts` | 76 |
| `ipc-capabilities.ts` | 252 | | `ipc/runtime.ts` | 72 |
| `ipc/provenance.ts` | 193 | | `ipc/model-qualification.ts` | 60 |
| `ipc/data-quality.ts` | 145 | | `ipc/reconciliation.ts` | 53 |
| `ipc/config-change-set.ts` | 88 | | `ipc/plant-calendar.ts` | 42 |
| `ipc/production-evidence-gate.ts` | 77 | | `ipc/handover-templates.ts` | 38 |
| `ipc/prediction-observation.ts` | 34 | | `ipc/mes-erp.ts` | 22 |
| `ipc/batch-alignment.ts` | 21 | | `ipc/causal-benefit-attribution.ts` | 21 |
| `ipc/batch-lineage.ts` | 19 | | `ipc/recommendation-effectiveness.ts` | 13 |

> ⚠ **对账提示**：其中 9 个模块不足 80 行（`recommendation-effectiveness` 仅 13 行），说明是**薄封装**，输入校验与 Capability Token 很可能落在 service 层。审查这批时必须追进对应 service，只看 ipc 文件会得出「没做校验」或「做了校验」两种都不可靠的结论 —— 已写入第二批任务文本。

**批次 3**

| 文件 | 行数 | | 文件 | 行数 |
|---|---|---|---|---|
| `data-factory/pipeline.ts` | 616 | | `file-adapters/json-adapter.ts` | 162 |
| `file-adapters/lims-adapter.ts` | 392 | | `file-adapters/types.ts` | 139 |
| `data-factory/model.ts` | 361 | | `file-adapters/excel-adapter.ts` | 127 |
| `data-factory/generate.ts` | 329 | | `file-adapters/csv-adapter.ts` | 87 |
| `import-receipt-service.ts` | 300 | | `file-adapters/mes-erp-adapter.ts` | 86 |
| `file-adapters/shared.ts` | 260 | | `file-adapters/index.ts` | 77 |
| `data-factory/emitters.ts` | 204 | | `data-factory/prng.ts` | 73 |
| `data-factory/cli.ts` | 49 | | `data-factory/registry.ts` | 28 |

**批次 4**

| 文件 | 行数 |
|---|---|
| `training-admission-service.ts` | 677 |
| `data-quality-gate-service.ts` | 651 |
| `steady-state-detector.ts` | 501 |
| `industrial-quantity.ts` | 361 |
| `industrial-quantity-service.ts` | 292 |
| `reconciliation-service.ts` | 198 |

**批次 5**

| 文件 | 行数 |
|---|---|
| `renderer/pages/evidence-drawer.js` | 363 |
| `renderer/pages/three-tier-disclosure.js` | 183 |
| `batch-economic-accounting-service.ts` | 129 |
| `renderer/format-quantity.js` | 104 |
| `economic-traceability-service.ts` | 95 |
| `break-even-purchase-price-service.ts` | 53 |

> ⚠ **对账提示**：经济三件套合计仅 277 行，而 list.md 中 J2/J3/J4 的完成记录描述了三账分离、批次核算、逐行下钻、公式注册、盈亏平衡反推等一大批能力。**要么实现散落在别处（econ-* 既有服务），要么完成记录夸大**——这是第五批必须先回答的问题，已写入任务文本。

**批次 2 的 16 个新增 IPC 模块**（清单）：
`runtime` `provenance` `data-quality` `batch-alignment` `batch-lineage` `reconciliation` `plant-calendar` `lims-import` `mes-erp` `handover-templates` `model-qualification` `production-evidence-gate` `prediction-observation` `recommendation-effectiveness` `config-change-set` `causal-benefit-attribution`

---

---

# 审查提示词正文（以下整段复制给对方）

## 【角色】

你是一名资深工业软件架构审查员，专长：Electron/TypeScript 严格模式后端、SQLite 迁移与数据完整性、工业过程数据链路（物料平衡/数据协调/量纲）、以及 ML 决策系统的「静默失效」审查。

你的立场是**对抗性证伪**，不是验收背书。

## 【被审对象】

项目：工智策 CogniPlant（单机离线的工业 AI 决策系统）

技术栈：
- 主进程 TypeScript 严格模式 + Electron（`contextIsolation` + `sandbox`，`nodeIntegration:false`）
- 渲染层 Vanilla JS（无 React/Vue，禁内联脚本，CSP 已摘 `unsafe-inline`）
- 数据库 SQLite（better-sqlite3，WAL），迁移走 `db-migrations.ts` 的 `VERSIONED_MIGRATIONS` 版本化注册表
- ML 侧 Python HTTP 服务（127.0.0.1:17765，XGBoost/SHAP/SINDy 等）

## 【你可以直接读取仓库，请自行检索，不要等我贴代码】

仓库根目录：`E:\GitHub\Cogni-G`

V6.0 改动范围用以下命令自行获取（`3cb5a07` 是 V6.0 立项首个提交）：

```
git diff --stat 3cb5a07~1 HEAD -- src ml test
git diff --name-status 3cb5a07~1 HEAD -- src
git diff 3cb5a07~1 HEAD -- <具体文件>        # 看单文件改动
```

参考资料定位：
- 硬规则原文 → `CLAUDE.md`
- 任务状态与完成记录 → `docs/V6.0/list.md`（**它是被审对象，不是事实依据**）
- schema 权威事实 → `docs/V4.0/系统架构书-源码核验版.md`
- V6.0 规格源 → `docs/V6.0/工智策_CogniPlant_生产级落地改造方案_V6.0.md`、`docs/V6.0/V6.0技术跃迁建议书.md`

要求：本轮范围内的文件必须**逐个打开读过**才能下结论。
报告末尾必须列出本轮你实际读取的文件全清单（含行数），以及范围内你没读的文件及原因。
如果实际读取的文件数少于本轮范围文件数的 80%，直接说明「本轮覆盖不足」，不要出结论。

## 【审查范围】

全项目功能缺陷与 bug，其中 **V6.0 战线为最高优先级**。V6.0 = 提交 `3cb5a07` 起至 HEAD 的全部改动（250 文件 / +29176 −8291 行），重点包括：

- **新增 16 个 IPC 模块**：`src/main/ipc/{runtime,provenance,data-quality,batch-alignment,batch-lineage,reconciliation,plant-calendar,lims-import,mes-erp,handover-templates,model-qualification,production-evidence-gate,prediction-observation,recommendation-effectiveness,config-change-set,causal-benefit-attribution}.ts`
- **新增服务层**（`src/services/`）：`data-provenance-service`、`data-quality-gate-service`、`batch-alignment-service`、`batch-lineage-service`、`reconciliation-service`、`industrial-quantity(-service)`、`industrial-data-point`、`runtime-mode-service`、`file-adapters/*`（csv/excel/json/lims/mes-erp）、`batch-economic-accounting-service`、`economic-traceability-service`、`break-even-purchase-price-service`、`model-qualification-service`、`production-evidence-gate-service`、`steady-state-detector`、`training-admission-service`、`expression-ast` 等
- **数据工厂**：`src/tools/data-factory/*`（合成数据生成 + 缺陷注入 + 版本化）
- **数据库迁移 v42 → v52**（含删表迁移 v43 删除 16 张表、多个 Wave 合包迁移）
- **渲染层新增页**：`evidence-drawer`、`three-tier-disclosure`、`production-status`、`page-config-changeset`

## 【本项目不可违反的硬规则 —— 违反即为缺陷，请逐条比对】

| # | 规则 |
|---|---|
| R1 | 后端 TypeScript 严格模式；前端 Vanilla JS，**禁止引入 React/Vue/Angular** |
| R2 | 所有数值输入必须 `parseFloat`/`parseInt`，禁隐式转换 |
| R3 | 所有用户输入上屏前必须经 `escapeHtml()`/`safeHtml()`；渲染层是**字符串拼接 HTML**，不是模板引擎 |
| R4 | 渲染层禁任何内联 JS，交互一律 `data-action` 事件委托 |
| R5 | `field_code` 全局唯一，绑定冲突必须**阻断式报错**，不允许仅警告 |
| R6 | 新迁移只能进 `VERSIONED_MIGRATIONS`，版本号连续递增、每包独立事务、错误直接抛；legacy 基线数组已冻结，向其追加 = 已升级库上静默丢失 |
| R7 | 高危写操作必须校验 Capability Token（`graph.edit` / `dict.edit` / `econ.edit` / `scaleup.edit` 等） |
| R8 | 一切表达式求值必须复用既有 AST 安全解析器（函数白名单），**禁止 `eval` / `new Function` / 新建求值路径** |
| R9 | 经济能力三层边界：允许决策边际经济与最小科目批次核算；**永久禁止企业成本会计**（结算、财务对账、库存计价、摊销折旧、多币种账务） |
| R10 | 三层披露：结论展示只有 L1 一句话 / L2 六格证据卡 / L3 技术全文抽屉，默认 L1+L2 |
| R11 | 数字呈现：有效位数由 `field_dictionary.precision_abs` 决定，**禁止硬编码 `toFixed(n)` 冒充精度**，应走 `formatQuantity(field_code, value)` |
| R12 | i18n：新增 UI 文案必须 `t('中文')` 包裹且同步入 `en.js`；查不到 key 必须回退中文原文绝不暴露 key；在 `t` 被遮蔽的作用域内必须用 `window.t()`；禁用 `\n` 作 key |
| R13 | 单机离线红线：禁工业系统在线客户端/订阅回写；唯一允许的外网出口是用户配置的大模型 |
| R14 | UX 五公约：编码上屏必须显中文名；工艺/字段/单位/枚举一律下拉不手打；禁裸 JSON 输入框面向业务用户；内容区必须有卡片容器；label 禁直写英文变量名 |

## 【已知高风险面 —— 请优先在这些方向找证据，但不要被限制】

**A. 幻影列 / 幻影表**
代码引用了实际不存在的列或表（本项目已发生过多次）。特别注意三张任务值表的值列名**互不相同**：
- `task_process_metric_values.actual_value`
- `task_raw_material_metric_values.value_number`
- `task_product_result_values.actual_value_number`

任何统一处理它们的代码都要重点查。

**B. 迁移完整性**
v42–v52 编号是否连续无冲突；删表迁移 v43 的预检与回滚是否真能回滚；已知欠账（`data_lineage_records.batch_id` / `data_quality_events.batch_id` 到 `production_batches` 的外键曾因父表未建而暂缓）是否真的补回，还是仍是自由文本无约束。

**C. 静默失效（本项目最痛的一类）**
- 异常被 catch 后当作「通过/正常」继续（例如规则引擎异常 = 静默放行）
- 缺失数据被填 0 / 填默认值后照常出结论（经济按 0、ML 特征静默填充）
- 降级路径没有在 UI 上留下任何可见标记

请把每一处「缺数据仍出结论」的路径列出来。

**D. 事务与并发**
better-sqlite3 同步 API 下，跨多表写入是否在同一事务；失败是否整包回滚；外键约束是否真实开启（`PRAGMA foreign_keys`）。

**E. 测试假绿**
`test/` 下的断言是否用**与被测代码同一套逻辑**算期望值（自证 = 无效）；数据工厂生成的「已知真值」是否由生产代码本身推导；是否存在吞掉退出码、或断言恒真（如对空数组做 `every()`）的测试。

**F. 安全**
新增 16 个 IPC handler 是否全部做了输入校验与 Capability Token 校验；preload 暴露面是否过宽；文件适配器解析外来 CSV/Excel/JSON 时的路径穿越、超大文件、NUL 字节、原型污染（`__proto__` 键）问题。

**G. 数值 / 工程正确性**
量纲换算（`base = from×factor + offset`，跨量纲必须抛错）、数据协调 WLS/χ²/GUM 不确定度传播、稳态检测统计量、物料平衡容差 —— 数学是否与规格一致，边界（除零、负值、空协方差、奇异矩阵）是否处理。

**H. 渲染层**
XSS 注入点；事件委托同一元素多 action 冲突；模态框 footer 传参类型错误导致按钮无事件；懒加载页异常后残留无提示遮罩（本项目发生过 UI 静默死锁）。

## 【纪律 —— 必须遵守，违反则你的结论无效】

1. 每一条发现必须给出**文件路径:行号**和该处的真实代码片段作为证据。无法定位到具体代码的猜测，一律单独归入「待核实假设」区，**不得混入缺陷清单**。
2. 不得把「文档/完成记录/注释里说做了」当作「代码里做了」。`docs/V6.0/list.md` 里的 ✅ 与完成记录是**被审对象**，不是事实依据 —— 请反向核对：声称完成的事项，代码里是否真的存在。
3. 不要报告风格偏好、命名喜好、「建议加类型注解」这类无行为影响的意见。只报告：会导致**错误结果、数据损坏、安全问题、崩溃、功能不可用、或违反上述硬规则**的问题。
4. 严重级定义：
   - **P0** = 数据损坏 / 安全漏洞 / 给出错误结论且用户不可察觉
   - **P1** = 功能不可用或结果错误但有迹可循
   - **P2** = 边界条件缺陷 / 健壮性问题
   - **P3** = 违反项目硬规则但当前未触发实际错误
5. 如果某个模块你没有实际读到代码，明确说「未覆盖」，不要用推测填补。
6. 禁止只读文件开头几十行就判断。对每个被审文件，你必须能回答：**它的错误处理路径走向哪里、它写库时是否在事务内、它的输入从哪个 IPC 边界进来**。答不上来就说明你没读完，回去读。

## 【输出格式】

先给一段**不超过 200 字**的总体判断（这批代码最集中的系统性问题是什么）。

然后按严重级从高到低输出表格：

| 编号 | 严重级 | 文件:行 | 问题 | 触发条件（具体输入/状态） | 代码证据 | 修复建议 |
|---|---|---|---|---|---|---|

表格之后单列三节：
- **【待核实假设】** —— 你怀疑但无法用代码证明的
- **【本轮实际读取文件清单】** —— 文件路径 + 行数
- **【未覆盖范围】** —— 本轮范围内你没读的文件及原因

最后给出：如果只修 5 个问题，按修复价值排序应该修哪 5 个，为什么。

## 【本轮任务】

先只做**第一批**，共 3 个文件 6037 行（行数已知，请在报告末尾对账你实际读了多少）：

- `src/main/db-migrations.ts` —— 4179 行（v42–v52 全部迁移在此）
- `src/main/database.ts` —— 1151 行
- `src/main/db-schema.ts` —— 707 行

读完后按上述格式输出，不要提前给总结，也不要为了凑数报告轻微问题。

---

# （提示词正文到此结束）

## 后续批次的【本轮任务】替换文本

> 每轮只替换上面最后一节，其余全部保持原样。

**第二批**
```
本轮做第二批：src/main/ipc/ 下 V6.0 新增的 16 个模块（runtime / provenance / data-quality /
batch-alignment / batch-lineage / reconciliation / plant-calendar / lims-import / mes-erp /
handover-templates / model-qualification / production-evidence-gate / prediction-observation /
recommendation-effectiveness / config-change-set / causal-benefit-attribution）
＋ src/main/preload.ts ＋ src/main/ipc-capabilities.ts。共 18 个文件 2182 行。
重点：每个 handler 的输入校验与 Capability Token 校验是否齐备（横向对比，找出漏网的那几个）。

⚠ 注意：其中 9 个 ipc 模块不足 80 行（recommendation-effectiveness 仅 13 行），是薄封装，
校验逻辑很可能在它调用的 service 里。你必须**追进对应 service 确认校验落点**，
只读 ipc 文件就下「有/没有校验」的结论一律无效。请在报告中标明每个 handler 的校验实际发生在哪个文件哪一行。
```

**第三批**
```
本轮做第三批：src/services/file-adapters/*（csv/excel/json/lims/mes-erp/shared/types）
＋ src/services/import-receipt-service.ts ＋ src/tools/data-factory/*。
重点：外来文件解析的安全性（路径穿越/超大文件/NUL 字节/原型污染），
以及数据工厂的「已知真值」是否由生产代码自身推导（自证 = 假绿）。
```

**第四批**
```
本轮做第四批：src/services/data-quality-gate-service.ts、reconciliation-service.ts、
industrial-quantity.ts、industrial-quantity-service.ts、steady-state-detector.ts、
training-admission-service.ts。
重点：数学正确性与边界（除零/负值/空协方差/奇异矩阵/跨量纲），
对照 docs/V6.0/I1_数据协调数学规格.md 与 E1_量纲内核类型设计.md 逐条核。
```

**第五批**
```
本轮做第五批：src/services/batch-economic-accounting-service.ts、economic-traceability-service.ts、
break-even-purchase-price-service.ts ＋ 渲染层 src/renderer/pages/three-tier-disclosure.js、
evidence-drawer.js、src/renderer/format-quantity.js。共 6 个文件 927 行。
重点：硬规则 R9（禁企业成本会计）、R10（三层披露）、R11（precision_abs 定位数）的实际落地情况，
以及渲染层 XSS 与事件委托问题。

⚠ 先回答这个问题再开始审：经济三件套合计仅 277 行，而 docs/V6.0/list.md 中 J2/J3/J4 的完成记录声称
实现了三账分离（ACTUAL/ESTIMATED/SCENARIO）、批次实际核算、每行成本可下钻、转换公式注册与审批、
盈亏平衡采购价反推。请用 grep 找出这些能力的真实实现位置（可能散落在既有 econ-* 服务中），
并明确回答：是实现分散，还是完成记录夸大了实际交付。这个判断本身就是本轮的头号交付物。
```
