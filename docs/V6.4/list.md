# V6.4 · 产品可用性与主链路修复任务清单（唯一任务状态源）

> 文档状态：**已归档**（2026-08-14，随 V6.5 A0 门 TC65-GATE 切线）。2026-08-07 激活，A0 门 TC64-GATE 曾通过。
>
> **本文件不再是任务状态源，不再领项。** 当前唯一活跃任务状态源为 [`../V6.5/list.md`](../V6.5/list.md)（见 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md) 的 `current-baseline:active-status` 机器标记）。本文件仅作历史实现与外部待证边界来源：表内 `✅` 是各任务自身完成门在当时的证据，归档不改写；第三轴 `NO_FIELD_CONCLUSION` 与第四轴 No-Go 原样继承，不因归档而变。后续工作一律路由到 V6.5，不得重新激活本战线。
>
> V6.3 已完成并归档；[`../V6.3/list.md`](../V6.3/list.md) 仅作历史实现与外部待证边界来源，不再领项。
>
> 事实来源：[`问题.md`](问题.md)（负责人提出的 13 项）与 [`解决方案.md`](解决方案.md)（本轮源码 + 实机取证的排查结论）。
>
> 本清单不预占迁移号、不虚构测试数量、不自动提交或推送。实施遵守 [`../AI_ENGINEERING_CONTRACT.md`](../AI_ENGINEERING_CONTRACT.md)。
>
> 动态版本、迁移 head、门禁计数和耗时的当前值只维护在 [`../CURRENT_BASELINE.md`](../CURRENT_BASELINE.md)；本清单下方完成记录中的数值是不可变证据摘录，不是当前基线，也不得被复制为新的状态事实。

---

## 1. 为什么需要 V6.4

V6.3 收口的是**安全控制面与仓库门**，其四轴中的"运行时可达"只闭合到 R1/R2 声明的决策旅程。本轮 13 项问题暴露的是另一类缺口：**仓库门全绿，但真实用户用不下去**。

按取证结论归类：

1. **主链路被静默拦断且反馈失真**：设为默认模型永远失败却报成功（capability token 从未传入 + `ok === false` 对 `IpcResult` 恒判成功）；云端分析被 C5 成本门拦下，用户看到的却是"检查 Prompt 模板格式"这类与真实原因无关的指引。
2. **已承诺功能在产品中不可达**：权威证据快照的唯一写入路径 `productionEvidence.snapshot` 在 V6.3 R2 preload 收缩中被判 `backend_only` 移出，于是那个下拉结构上永远为空——与 V6.3 §6 认定的 S4/S5/S6 同性质。
3. **名不副实的操作**：「一键确认当前筛选」实际只确认当前一页；「批次谱系」要求手打批次码，而种子数据的 kind 枚举与服务层不一致，输对了也查不出。
4. **零示例与死胡同**：表达式约束无任何种子、行业包也不带该段；空态提示不给出路。
5. **界面一致性欠账**：标题重复、固定像素宽导致字段截断、卡片字号未走档位、同一入口两套弹窗。

因此 V6.4 的主题是：**把"能跑通"从仓库门推进到真实用户手上——先修断链与假反馈，再补可达入口，最后收界面一致性。**

---

## 2. 四轴状态规则（沿用 V6.3）

| 状态轴 | 含义 | 可用证据 | 不可替代它的证据 | 切线时全局状态 |
|---|---|---|---|---|
| 仓库实现/测试 | 源码、迁移、测试、文档门通过 | exit 0、源码 diff、测试收据 | 方案文字、service 存在、夹具字段名 | 逐项推进 |
| 运行时可达 | Electron 真实编排且页面可完成旅程 | IPC E2E、renderer 实点、`pageErrors=[]` | preload 暴露、直接 require service | 逐项推进 |
| 现场验收 | 真实生产环境、真实批次、独立签字 | 现场证据、负责人签字 | SYNTHETIC/DEMO/TEST_SEED | `NO_FIELD_CONCLUSION` |
| 发布批准 | 签名产物、SBOM/provenance、完整发布门 | release evidence、Authenticode | 本地 build、未签名包 | No-Go |

切线时的全局快照继承 V6.3，未因本轮排查改变；V6.3 的 `F1` 保持 `⏸`，其"收口后仍然成立的边界"继续有效。

状态标记：`⬜` 未开始、`🔄` 实施中、`✅` 该任务声明的仓库门通过、`⏸` 仓外待定、`🚫` 明确禁止。`✅` 不自动改变其他三个状态轴。

**切线时除 A0 外所有任务均为 `⬜`。** 建单期只做了只读调查与文档产出，按共同契约四·2 不占位。

---

## 3. 任务总表

| ID | 状态 | 优先级 | 任务 | 来源问题 | 依赖 | 完成门 | 模型建议 |
|---|---|---:|---|---|---|---|---|
| A0 | ✅ | P0 | V6.4 激活门与状态源切换 | — | 负责人明确切线 | TC64-GATE | Opus/Fable |
| **B1** | ✅ | P0 | 默认模型设置链路修复与 `IpcResult` 误判收口 | 2 | A0 | TC64-MODEL-DEFAULT | Opus ⚠ |
| **B2** | ✅ | P0 | Token 计价整维删除 + 失败原因如实回传 | 3 | A0 | TC64-OUTBOUND-REASON | Opus ⚠ |
| **B3** | ✅ | P0 | 批次谱系种类枚举收口与批次选择器 | 6 | A0 | TC64-GENEALOGY | Sonnet ⚠ |
| **B4** | ✅ | P0 | 汇聚中心按筛选真批量确认（服务端事务 + 逐条鉴权） | 13 | A0 | TC64-ATTENTION-BULK | Sonnet ⚠ |
| **D1** | ✅ | P0 | 权威证据快照：批次确认事务内自动生成并打通数据链 | 4④ | A0 | TC64-EVIDENCE-REACH | Opus ⚠ |
| **D2** | ✅ | P1 | 表达式约束种子与行业包 `expression_rules` 段 | 5① | A0 | TC64-EXPR-SEED | Sonnet ⚠ |
| **D3** | ✅ | P1 | 字段语义身份层落数据（内置工艺 30 字段） | 7 前置 | A0 | TC64-SEMANTIC-FILL | Opus ⚠ |
| **U1** | ✅ | P1 | 工艺组态标题去重与四视图说明可读 | 4①③ | A0 | TC64-GRAPH-HEADER | Haiku |
| **U2** | ✅ | P1 | 表达式约束弹窗弹性布局与字段不截断 | 5② | A0 | TC64-EXPR-LAYOUT | Sonnet |
| **U3** | ✅ | P1 | 模型治理就绪度卡片字号与等高 | 8 | A0 | TC64-READINESS-CARD | Haiku |
| **U4** | ✅ | P1 | 新建任务两种创建方式统一骨架、切换不销毁重建 | 9 | A0 | TC64-TASK-CREATE | Sonnet |
| **U5** | ✅ | P1 | 报告时间语义修正与真实时间锚 | 10 | A0 | TC64-REPORT-TIME | Haiku |
| **U6** | ✅ | P1 | 导入流水线首屏可操作性与第 1 步动作入口 | 11 | A0 | TC64-PIPELINE-ENTRY | Sonnet |
| **U7** | ✅ | P2 | 推演族速览筛选下拉与族下钻 | 12 | A0 | TC64-FAMILY-FILTER | Sonnet |
| **G1** | ✅ | P1 | 孤儿工艺数据清理与工艺一致性门 | 4② | A0 | TC64-PROC-DUP① | Sonnet ⚠ |
| **G2** | ✅ | P2 | 「全部工艺」按工艺分区布局，不再叠画 | 4② | G1 | TC64-PROC-DUP② | Sonnet |
| **A1** | ✅ | P2 | Windows AUMID + 产品身份统一 + userData 一次性迁移 | 1 | A0 | TC64-AUMID | Opus ⚠ |
| **Q1** | ✅ | P2 | 放大推演跨装置：如实披露 + 字段映射 + `to` 级可行性边界 | 7 | A0 + D3 | TC64-SCALEUP-SCOPE | Opus ⚠ |
| **X2** | ✅ | P2 | 相邻缺陷（重复失活节点唯一约束 / 预设 id 稳定化） | — | A0 | TC64-ADJACENT | Sonnet ⚠ |
| **P1** | ✅ | P0 | 提示词链路接线修复（RAG 孤儿块 / 预览残留 / 双份输出契约 / few-shot 越界 / createVersion 裸奔） | 审查新暴露 | A0 | TC64-PROMPT-WIRING | Opus ⚠ |
| **P2** | ✅ | P0 | 出境提示词内容治理（脱敏标志误报 / 无关规则占 43% 并枚举位号 / 空块与重复标题） | P1 渲染复核暴露 | P1 | TC64-PROMPT-CONTENT | Opus ⚠ |
| **A2** | ✅ | P1 | 数据目录可配置（现场可把库放到非系统盘／IT 有备份的卷），目标不可用时 fail-closed 不回落 | 现场部署提问 | A1-F | TC64-DATADIR | Opus ⚠ |
| **A1-F** | ✅ | P0 | A1 userData 一次性搬迁从未生效（Electron 先建目录 → `target_exists` 恒真），升级用户开到空库；同轮修 `pre-upgrade-*` 快照无上限增长 | 实机启动暴露 | A1 | TC64-AUMID（扩） + SM2 场景 1b | Opus ⚠ |
| **P3** | ✅ | P0 | 知识段纳入脱敏管线（渲染产物即已清洗，含两处 `desensitized` 错标）+ 专家经验位置维度过滤 | P2 遗留的两条未闭合边界 | P2 | TC64-PROMPT-DESENS | Opus ⚠ |
| **R1** | ✅ | P0 | What-if 单点/扫描把覆盖值写进 `TaskContextPackage` 里**不存在**的扁平键，滑块与响应曲线对预测零影响 | 2026-08-13 复核 | — | TC64-WHATIF-OVERRIDE | Opus ⚠ |
| **R2** | ✅ | P0 | 异常诊断 Tab 用 `.success` 判 `IpcResult`，症状加载与诊断执行恒失败 | 2026-08-13 复核 | — | TC64-DIAG-REACH | Haiku |
| **R3** | ✅ | P0 | 高风险配置直改解封（负责人裁定**不走变更集**）：网关硬拦 + `registerAutoApplied` 双层堵死 18 个通道 | 2026-08-13 复核 + 负责人裁定 | — | TC64-HIGHRISK-DIRECT | Opus ⚠ |
| **R4** | ✅ | P0 | 变更集"半张表单覆盖整行"静默清空未在表单里的列（表达式清空、分级类目重置、系数类型重置） | 2026-08-13 复核 | R3 | TC64-CCS-PARTIAL | Codex 主协调（服务层 + 渲染层 + 门） |
| **R5** | ✅ | P1 | `historian_samples.sampled_at` 同列混存壁钟与 UTC 两种口径，SQL 字符串范围查询按本地口径构造 | 2026-08-13 复核 | — | TC64-TS-CANON | Opus ⚠ |
| **R6** | ✅ | P1 | 数据目录搬迁整目录搬（含 Chromium 运行期句柄）+ 跨卷复制中途失败残留不回收，重试被静默跳过 | 2026-08-13 复核 | — | TC64-MOVE-SAFETY | Opus ⚠ |
| **R7** | ✅ | P2 | 四处失败分支读 `res.error`（`ipcErr` 实为 `errorMsg`），真实原因被替换成无信息文案 | 2026-08-13 复核 | R3 | TC64-ERRFIELD | Codex 主协调（渲染层 + 门） |

说明：

- 模型建议列的 `⚠` 表示触及鉴权、IPC 契约、外发门或数据库，**必须由具备该边界判断力的模型主导，不得下放给机械编辑代理**。
- **本轮无 `⏸` 项、无"另立项/以后再说"的尾巴。** 负责人 2026-08-07 明确：无工期约束，发现问题就彻底解决。13 项问题与相邻缺陷全部在范围内。
- 唯一被主动剔除的是问题 7 的 C 方案（用 `to` 级自己的模型做预测），理由是**命题自相矛盾**而非排期——详见 Q1 规格。剔除范围要写进完成记录，不得悄悄漏掉。
- B1～B4 一律要求"**先证明缺陷（红），再证明修复（绿）**"，且负向用例必须从真实 IPC 发起——夹具直接调 service 或直接写库不算（V6.3 S4~S6 的教训）。
- 本清单不预占迁移号。B2 删列、B3 加 CHECK、D1 建表、Q1 建映射表、X2 加唯一约束**都需要迁移**，实施时必须从 `src/main/migrations/registry.ts` **现读实际 head** 再 +1，并优先考虑合包以免版本号碎片化。
- **R1～R7 是 2026-08-13 全项目复核（Claude Opus 5，只读）暴露的既有缺陷**，一条都不是本战线改动引入的。共同点是**仓库门全绿但功能是死的或结果是错的**——与 §1 归纳的 V6.4 主题同型，因此并入本战线而不另立。**七项预计均不需要迁移**（R5 按第 6 条纪律不做存量回填），实施前仍须现读 `registry.ts` 确认。
- **R3 的范围由负责人 2026-08-13 裁定**：高风险配置**不强制走变更集**。因此 R3 是"解封直改"，不是"补齐变更集入口"。变更集作为**可选**的复核流程保留，但不再是这些配置的唯一通道；R4 修的是变更集自身的数据破坏缺陷，与该裁定不冲突。
- R1～R7 由 ChatGPT 执行、主协调者复核。模型建议列仍按能力档标注：`⚠` 项不得下放给机械编辑代理，交付后由主协调者按本节第 2 条（门要守能力不守实现）逐条复核。

---

## 4. 任务规格

### A0 · V6.4 激活门与状态源切换

范围：

1. 项目负责人明确从 V6.3 切换到 V6.4（或明确 V6.4 与 V6.3 并行及其边界）。
2. 重新读取切线时的源码、迁移 head、Node/npm/Electron/Python 与工作区状态，不沿用本文档中的排查期数值。
3. 更新 `AGENTS.md`、`CLAUDE.md`、`docs/CURRENT_BASELINE.md` 的当前战线与 `current-baseline:active-status`。
4. 把本表的 `⬜/⏸` 固定为切线时的真实状态。

完成门 TC64-GATE：入口文档、动态基线、本清单与当前源码一致；`npm run test:docs-truth`、`npm run test:doc-links`、`git diff --check` 均 exit 0。

### B1 · 默认模型设置链路修复与 `IpcResult` 误判收口

必须实现：

- `src/main/preload.ts` 的 `model.setDefaultProvider` 透传 `capabilityToken`。
- 渲染层改走已有的 `withCapability('model.activate', …)` 统一入口（注意 op 是 `model.activate`，不是 channel 名）。
- `page-model-config.js` 的 `ok === false` 误判修正；**同页 `deleteProvider` 的同一模式一并修**。
- `model:setDefaultProvider` / `model:deleteProvider` 的"裸布尔 or `IpcResult`"混合契约统一为 `ipcOk(boolean)`，并过 `npm run ipc:contract`。
- 全库排查同类误判：凡 handler 可能返回 `IpcResult` 而渲染层用 `x === false` 判失败的站点，登记并逐个处置（不得只修被投诉的这一处）。

反例门 TC64-MODEL-DEFAULT：不带 token 调用必须返回 `CAPABILITY_REQUIRED`，且渲染层在该响应下**必须**报错、**不得**出现「已设为默认」；正例走完二次验证后新旧 provider 的 `is_default` 正确翻转并写入 `MODEL_PROVIDER_ACTIVATED` 审计。

验证等级：C（`npm run build` + 专项 + `ipc:contract` + 受影响回归）。

### B2 · Token 计价整维删除 + 失败原因如实回传

**已裁定（负责人 2026-08-07）：删除 Token 计价这一整维。**

理由：本产品的"决策边际经济"指的是**工艺经济**（收率、能耗、原料单耗、产品等级带来的吨级效益）。一次模型调用几毛钱不构成本产品要管理的成本项，把 LLM API 花费做成门、还用它硬拦主链路，是**用副线卡死主线**。复查也支持：`payload_cost_estimate` 写进 `outbound_security_audits` 后全仓库无任何 SELECT / UI / 经济核算读它。

必须实现：

1. **删除计价（清单见 [`解决方案.md`](解决方案.md) §3）**：`c5-outbound-gate.ts` 的 `cost_per_kilo_token` / `max_cost` 入参与 `cost_estimate` / `cost_status` 输出、`C5_COST_PRICE_NOT_CONFIGURED` 与 `C5_COST_LIMIT_EXCEEDED` 两个阻断码；`context-envelope.ts` 的 `costEstimate`；`external-model-call-service.ts` 与 `model-config-service.ts` 的计价配置字段；`page-model-config.js` 的两个价格输入框；`outbound-security-repository.ts` 的 `payload_cost_estimate` 参数与 INSERT 列；`outbound_security_audits.payload_cost_estimate` 列走**新迁移 DROP COLUMN**（不改 `legacy-baseline.ts`）。
2. **失败原因如实回传**：多模型聚合失败时把 `perModel[].errorMessage` 去重后按 provider 归并进返回的 `error_message`。**这是独立缺陷**——成本门删掉后，下一个阻断码照样会被这层吞掉。
3. **原因码人语化**：渲染层建立 `C5_*` / DP / 密级等阻断码 → 人语 + 修复入口的映射表；失败弹窗的排查指引按实际阻断码分支，不再固定四条与真实原因无关的建议。

**明确保留，不得顺手删掉**：`payload_token_estimate` 与 token / 字节预算（token **量**是外发体量的安全度量，与钱无关）；DP 差分隐私预算（每日外发次数上限，当前真正在生效的频次护栏）；脱敏、密级与 C5 其余维度。**删的是"把 token 折算成钱再当门"，不是"token 计量"。**

明确禁止：

- 不得用默认单价 0 "修"这个问题（`cost_status` 会变 `CONFIGURED` 且估算为 0，等于既关门又伪造"花了 0 元"的假账）。
- 不得停在"半删"——只摘阻断码、留着字段和列。留着就会有人再给它加消费者，等于把这次判断的成本推给下一轮。

`docs-truth-check` 的 DDL 表/列计数会因删列变化，同步更新基线数字并在完成记录里写明差值。这与"为过门调数字"的区别在于：本项有一条对应的删除 diff 可指认。

反例门 TC64-OUTBOUND-REASON：
①**先红**——当前实机 20 个 provider 全无单价，任一云端分析必被 `C5_COST_PRICE_NOT_CONFIGURED` 拦下，删除前先跑一次留证；
②**后绿**——同一任务在不配置任何价格的情况下分析成功，`external_call_audits` 落新行；
③类型断言（非文本 grep）：C5 入参类型中不再存在计价字段，`outbound_security_audits` 不再有 `payload_cost_estimate` 列；
④构造一个必然被 C5 拦下的场景（如超字节预算），用户可见文案必须包含该阻断码的人语说明，且**不得**出现"所有所选模型均未产出可用建议"；
⑤回归：token / 字节预算与 DP 预算的既有专项仍须 exit 0——证明删的是钱不是量。

验证等级：D（含迁移删列 + 外发门语义变更，跑完整 `npm run verify`，退出码单独落盘后回读）。

### B3 · 批次谱系种类枚举收口与批次选择器

必须实现：

- 修正 `src/main/db-seeds-demo.ts` 中 `batch_genealogy` 种子的 `parent_kind/child_kind`：`raw→material`、`batch→production`。
- `batch_genealogy` 的两个 kind 列加 CHECK 约束（新迁移，版本号实施时现读 head+1）。
- 案例复盘的批次码输入框改为可搜索的批次选择器（候选来自 `batch_genealogy` 去重码 + `production_batches`），落实契约二·2「选择优于输入」。

开发阶段前提：库内全是种子数据，直接改正种子并重建，**不做**存量兼容/回填/双验证过渡。

反例门 TC64-GENEALOGY：①非法 kind 写入 `batch_genealogy` 必须被拒；②种子重建后，选「生产批次」+ `NC-GOLDEN-BATCH-20260704` 向上追溯必须返回 `RM-DEMO-FCC-20260704`、向下必须返回 `PROD-DEMO-NC-20260704`——**此用例在修复前必然失败**，即先红后绿的证据。

验证等级：C（含迁移则升 D）。

### B4 · 汇聚中心按筛选真批量确认

必须实现：

- 新增 `attention:bulkAck`，按当前筛选（severity / showMuted）在**服务端单事务**内 upsert 所有匹配且未处理的 `attention_acks`。
- 确认对话框的条数取服务端真实待确认总数，不再用当前页长度。
- 保留"仅确认本页"为次要操作；主按钮必须名副其实。
- **权限不得放宽**：批量接口必须逐条做与现有路径同等的 `assertEntityAccess('recommendation', id, 'write')`，或在 SQL 中带同等作用域条件。批量不是跳过 ACL 的理由。
- **一并解决徽标口径**：969 条 `recommendations` 中 156 条命中"待办"、77 条长期 open，说明"确认"正被当成清理噪音的动作。增加「按任务批量确认」与「自动确认已归档 / 已关闭任务下的发现」两个入口，并把徽标口径限定为"活跃任务下的未处理发现"——否则批量确认修好了，徽标照样因陈年归档任务的残留降不到 0。

反例门 TC64-ATTENTION-BULK：①构造 > 1 页待办，点主按钮后 `counts.total === 0` 且徽标为 0（当前实现必然失败）；②非 admin 用户对无权限的 recommendation 执行批量确认必须被拒且不产生任何 ack 行；③已归档任务下的未处理发现不得计入徽标。

验证等级：C。

### D1 · 权威证据快照：批次确认事务内自动生成并打通数据链

**已裁定（负责人 2026-08-07）：由主进程在"生产批次确认"事务内自动生成，不给手动按钮。**

理由：①快照的语义就是"这份批次事实在此刻的权威冻结"，天然绑定"批次被确认"这一事件；给手动按钮等于允许"已确认但没冻结"的中间态，那正是今天下拉为空的处境。②生成所需的四路锚（graph / semantic / unit / constraint）在批次确认时都已确定，是最早的可用时点。③自动生成**不需要**把 `productionEvidence.snapshot` 重新接回 preload，不再开一个渲染层可达的高危写口，与 V6.3 R2 的 preload 收缩方向一致。④生成失败必须 **fail-closed 阻断批次确认**并给人语原因，不得静默跳过——否则又回到"下拉永远空"。

必须实现：

1. 打通前置数据链：当前 `historian_import_batches` 有回执但 `production_batches` 为 0，六步流水线从未走到批次组装并确认，快照没有素材。这条链本身要走通并留下可复现的操作路径。
2. 在批次确认事务内调用快照生成，补审计与失败可见性；`productionEvidence.snapshot` 保持 `backend_only` 不回 preload。同步修正 `scripts/r2-preload-classifications.json` 的**理由**——从"无渲染层消费者"改为"由主进程在批次确认事务内调用"，不留与实现矛盾的登记。
3. 空态给出路（可独立先行）：把「当前工艺没有可用的权威证据快照」改为说明来源 + 「前往导入流水线」按钮。

完成门 TC64-EVIDENCE-REACH：必须证明"从零到一"——空库 → 走完导入六步并确认批次 → 生成快照 → 工艺组态下拉出现该快照 → 加载叠加成功。**只断言 service 存在或夹具直插快照行不算。**

验证等级：D（若新增迁移，完整 `npm run verify`，退出码单独落盘后回读，不得尾接任何命令）。

### D2 · 表达式约束种子与行业包段

必须实现：

- 随针状焦内置工艺补 3~5 条真实可用的表达式约束，覆盖跨字段比较、带算术偏置、多条件 AND/OR 三种形态。字段一律使用实机已存在的真实 `field_code`（如 `c101_top_temp`、`dc101_top_pressure`），**不得杜撰**。
- 种子标 `source='demo_seed'`，`enabled` 默认 0（示例不参与真实拦截，由用户看懂后自行启用）。
- 行业包 payload 增加 `expression_rules` 段，`scripts/build-industry-packs.js` 统一重生成 19 个 `.cgpack` 并逐个复验。

风险提示（本项最高）：`.cgpack` 是磁盘交换格式，改 payload 结构须确认 `parsePackFile` 的结构校验放行新段，且用户手上导出的旧包行为要明确（响亮失败还是向后兼容），不得静默丢弃。

完成门 TC64-EXPR-SEED：新库初始化后 `expression_rules` 有种子；每条种子都能被规则编译器成功编译（不是只断言行数）；一键装配任一行业包后该工艺也有示例；篡改 `.cgpack` 的 `expression_rules` 段必须被 `parsePackFile` 拒绝。

验证等级：C（含包重生成则加 `test:p0-e-release` 与相关包往返门）。

### D3 · 字段语义身份层落数据（内置工艺 30 字段）

本轮新查出、且是 Q1-B 的**硬前置**：实机 `field_dictionary` 共 30 行，`quantity_kind` **全部为 `UNKNOWN`**、`mapping_status` **全部为 `DRAFT`**、`canonical_unit` 与 `medium` 全为 NULL。三个种子文件（`db-seeds-demo.ts` / `db-seeds-mechanism.ts` / `db-seeds-platform.ts`）**没有任何一处写这些列**。

即 V6.2 G2 交付的语义身份层**结构齐备但数据全空，是一层死层**。任何依赖它做同量对齐、单位归一、跨级映射建议的功能今天都得不到任何输入。

必须实现：

- 为内置针状焦工艺的 30 个字段补全语义身份：`quantity_kind`（受 v070 CHECK 约束的枚举，不得写枚举外值）、`canonical_unit`、`value_semantics`、`instrument_role`、`decision_role`、`medium`、`phase`、`basis_*`。依据字段真实物理含义填写（如 `c101_top_temp` → `TEMPERATURE` / `℃`，`dc101_top_pressure` → `PRESSURE` / `MPa`），**不得为凑覆盖率批量填 `UNKNOWN` 之外的猜测值**——v070 注释原文即"不猜 `quantity_kind`/`canonical_unit`——猜错会让不该合并的量被合并"。填不准的字段保留 `UNKNOWN` 并在完成记录里列出。
- 写进种子，使新库初始化即带语义；`mapping_status` 从 `DRAFT` 推进到已确认态。
- 行业包若携带字段定义，同步补语义段（与 D2 的包结构改动合流，避免两次重生成 19 个 `.cgpack`）。

完成门 TC64-SEMANTIC-FILL：新库初始化后 `field_dictionary` 中 `quantity_kind='UNKNOWN'` 的行数**低于当前的 30**，且每一条非 UNKNOWN 行都能通过 `industrialSemanticService` 的 `enumGuard` 校验；反例——写入枚举外的 `quantity_kind` 必须被 CHECK 约束拒绝。**不得只断言"有非 UNKNOWN 行"**，要断言具体字段的具体量类（抽样锚定 3~5 个字段）。

验证等级：C。

### U1 · 工艺组态标题去重与四视图说明可读

必须实现：删除页内重复的「可视化工艺组态中心」标题；`pgViewModeHint` 去掉单行省略（改两行钳制或独立一行）并补 `title` 全文；视图下拉每项文案加功能后缀；操作手册补四视图对照表。

完成门 TC64-GRAPH-HEADER：`npm run i18n:check`、`npm run design:lint`、`npm run test:ui` exit 0；DOM 断言在"大"字号档（`--font-scale:1.42`）下视图说明不被截断。验证等级：B。

### U2 · 表达式约束弹窗弹性布局

必须实现：操作数内部固定像素宽改为弹性度量（字段下拉 `flex:1 1 140px; min-width:0`）；`.expr-condition-row` 增加断点竖排；`.modal-body` 补 `overflow-x:auto`；字段 `<select>` 加 `title`。

完成门 TC64-EXPR-LAYOUT：1366×768 / 150% 缩放下打开弹窗，断言条件行内所有 `<select>` 的 `scrollWidth <= clientWidth` 且页面 body 无横向滚动。验证等级：B。

### U3 · 模型治理就绪度卡片

必须实现：卡片字号走 `calc(12px * var(--font-scale))` 档位（禁裸 px）；网格显式 `align-items:stretch` + 卡片 flex 撑高；失败分支复用同一骨架不塌缩；≥780px 固定三列。

完成门 TC64-READINESS-CARD：三张卡片同行时 `getBoundingClientRect()` 的宽高两两相等；计算后 `font-size` 与同页参照面板一致。验证等级：B。

### U4 · 新建任务创建方式统一

前置事实（复查后已定，不再是待确认项）：生产批次路径的三项**不是由批次事实推导，是硬编码写死**——`production-batch-task-service.ts:210/212` 写死 `task_type=CURRENT_OPTIMIZATION`、`confidentiality_level=NORMAL`，`forced_routing_policy` 根本不设；`task:createFromProductionBatch` 的入参 schema（`src/main/ipc/task.ts:71-78`）也没有这三个字段，前端想传也传不进去。这是真实的功能限制：生产批次数据往往比研发数据更敏感，密级却被写死为"普通"。

必须实现：

- 三项在生产批次弹窗中出现，默认值沿用现有写死值（当前优化 / 普通 / 跟随全局），允许用户修改；IPC schema 与 service 同步接收。
- 标题固定为「创建分析任务」；两路径共用字段顺序，差异集中在一个明确标注的分区。
- 切换只重渲染专属分区、**不销毁重建 `<dialog>`**、保留已填公共字段（现状 `showModal` 首行 `closeModal()` 会整窗销毁重建，输入全丢）。
- 正文设 `min-height` 消抖。

注：补齐三项字段与"骨架统一"是同一件事，不是额外工作量。

完成门 TC64-TASK-CREATE：真实点击旅程——填任务名 → 切换创建方式 → 标题不变、任务名仍在、高度变化在阈值内、`pageErrors=[]`。验证等级：B。

### U5 · 报告时间语义

必须实现：`生成时间` 改为 `打印/导出时间`；报告头补 `任务创建时间`、`分析完成时间`（取最新成功外发或决策快照时间）、`反馈确认时间`；导出件的导出时间写进登记并在「验证报告」结果中回显。

完成门 TC64-REPORT-TIME：静态断言报告 HTML 不再出现"生成时间 + `new Date()`"组合；非空任务的报告头必须渲染 `task.created_at`。验证等级：B。

### U6 · 导入流水线首屏可操作性

必须实现：admin 默认视图改为「三步导入」并持久化用户上次选择；导入两个主操作提升到视图切换同一行、用主按钮样式；**第 1 步「文件与来源」面板内补导入按钮**（当前该面板只有只读信息，是"看得见摸不着"的直接来源）；步骤卡片补 hover/focus 可点提示。

完成门 TC64-PIPELINE-ENTRY：admin 进页默认三步导入；切到流水线状态点第 1 步，面板内出现可聚焦的导入按钮。验证等级：B。

### U7 · 推演族速览筛选与下钻

源码已确定，无需再确认：分页「N 条/页」下拉存在且可用；**缺**级别对 / 族标签筛选下拉；族行不可点击无法下钻；`listFamilyTags` 的结果已缓存进 `window._scaleupFamilyTagOptions` 但从未使用。三条一并修，覆盖"没有下拉"的两种可能理解。

必须实现：补级别对 + 族标签筛选下拉（复用已缓存的标签）；族行可点击、下方推演记录按该族过滤；空态区分"0 条推演"与"同级别对不足 2 条"并给「开始推演」入口。

完成门 TC64-FAMILY-FILTER：筛选下拉改变后列表按预期收敛；点某族后推演记录列表被过滤。验证等级：B。

### A1 · Windows AUMID + 产品身份统一 + userData 一次性迁移

**已裁定（负责人 2026-08-07）：AUMID 与 `productName` 一并做，userData 目录迁移正面解决，不回避。**

必须实现：

1. 主进程在 `whenReady` 前调用 `app.setAppUserModelId(<appId>)`，字符串与 `package.json` `build.appId` 单一来源（禁止两处硬编码）。
2. 根 `package.json` 补顶层 `"productName": "工智策"`，使开发态 `app.getName()`、userData 目录与安装态一致。
3. **userData 一次性迁移**：该改动会把 `app.getPath('userData')` 从 `%APPDATA%\chemical-process-decision-client` 指到 `%APPDATA%\工智策`，影响主库、日志、ML 模型目录、备份信任锚、`window-state.json`。须在 `src/main/index.ts` 顶层、**任何 userData 消费者（`database.ts` / `logger.ts` / `ml-paths.ts` / `backup-trust-service.ts` / `sandbox-mode.ts`）被 require 之前**，判断"旧目录存在且新目录不存在"则整体 `renameSync` 搬迁并写启动审计。迁移失败必须**响亮报错并停止启动**，不得静默落到空库——否则用户会看到"数据全没了"。
4. 打包态图标经 `build.extraResources` 落到 `resources/`，主进程按 `app.isPackaged` 取路径，不依赖 asar 内读取。

注：开发阶段库内全是种子数据，迁移即使失败也可重建；但**不能因此就不写迁移**——这段代码要跟着安装包发到现场。

完成门 TC64-AUMID：静态门断言 `setAppUserModelId` 存在且参数等于 `build.appId`；迁移专项——构造"旧目录有库、新目录不存在"与"两者都存在"两种场景，前者搬迁成功且能开库，后者不动旧目录并按新目录启动；开发态与安装态各留一次任务栏图标的实测记录（含固定到任务栏）。**Windows 图标缓存会掩盖结论**——"重启资源管理器后好了"不得作为代码已修复的证据。验证等级：C + 打包实测。

### Q1 · 放大推演跨装置字段关联口径

源码事实：`runScaleup` 只用 `from` 级的 `process_code`（`to` 级仅提供 `scale_basis_json` 算 `scaleRatio`，用于放宽置信区间），全程在 `from` 级的 `field_code` 空间内完成；`to` 级工艺完全不参与。加上 `field_code` 全局唯一 + 跨工艺撞码命名空间化，两个装置的"同一参数"必然是两个不同 field_code。**跨装置绑定时不报错，但语义与用户预期不同。**

**已裁定（负责人 2026-08-07）：A + B + C′ 本轮一次做完；C 剔除。**

- **A（如实披露）**：`from` 与 `to` 级 `process_code` 不一致时显式警示；推演结果与可行性报告如实标注"跨装置推演未做字段映射、`to` 级工艺未参与计算"，且**纳入结果内容哈希**。现在是不报错、结果看着正常、`to` 级压根没参与计算——静默误导，必须先堵。
- **B（级别间字段映射表）**：新增 `from.field_code → to.field_code` 映射表，按 `field_dictionary` 的量类 / 基准 / 角色**自动建议 + 人工确认**（禁止静默自动绑定）；推演输出同时给出 `to` 级字段口径。**依赖 D3**——今天语义层全空，不先落数据则一条都建议不出来。
- **C′（`to` 级可行性边界）**：把 `to` 级工艺的字段范围、表达式约束、设备能力接进来，推演结果落在边界外时给出"可实现性"判定。这才是 `to` 级工艺在本功能里的正确角色——提供**可行性边界**，不是提供模型。
- **C 剔除（用 `to` 级自己的模型做预测）——理由是命题自相矛盾，不是排期**：放大推演存在的前提就是 `to` 级还没有数据、还没建成，才需要从 `from` 级外推；若 `to` 级已有足够数据训出模型，用户直接做常规预测即可，根本不需要这个功能。此剔除须写进完成记录。

一并修（独立于 A/B/C′）：`scale_basis_json` 的键有两套——`scaleBasis()` 读 `volume_m3` / `throughput_tph`，而实机三级档案用的全是旧键 `reactor_volume_l`（有兼容分支）。两套键都缺时 `scaleRatio` **静默按 1 计、只 warn**，等于"没放大也照算"。三级档案编辑界面须强制统一键并标注单位；两套键都缺时**响亮失败**，不得按 1 计。

完成门 TC64-SCALEUP-SCOPE：
①`from`/`to` 工艺不一致时的显式警示，且"未做字段映射 / `to` 级未参与计算"的标注纳入内容哈希（篡改标注必须导致哈希不匹配，不是只验形状）；
②映射表建立后，同一次跨装置推演的输出同时给出两级字段口径；未建映射的字段必须标为"无映射"而非静默省略；
③推演结果超出 `to` 级约束时给出可实现性否定判定（构造一个必然越界的工况点作为反例）；
④两套规模基准键都缺失时推演被拒——**当前实现下这条必然失败**（现在只 warn 并按 1 计），是现成红点。

### G1 · 孤儿工艺数据清理与工艺一致性门

根因见 [`解决方案.md`](解决方案.md) §4②（三）（四）：实机有 7 个 `process_code='alkylation'` 的活跃节点，但 `process_defs` 无此工艺、`cp_graph_area_defs` 无其 `ALK-*` 区域定义。它在工艺下拉里选不到（下拉只读 `process_defs`），只在「全部工艺」时冒出来并叠在内置针状焦上。

必须实现：

- 一致性检查 + 修复入口：`cp_graph_nodes.process_code` 不在 `process_defs` 中的活跃节点，要么补建 `process_defs` 认领为正式工艺，要么软删除（`is_active=0`）。
- 新增门：活跃节点不得存在无对应 `process_defs` 的 `process_code`（外键或启动期自检，二选一；选外键需新迁移，版本号实施时现读 head+1）。

开发阶段无生产数据，直接清理，不做存量兼容。

完成门 TC64-PROC-DUP①：**该门必须在清理前先跑一次并红**（当前实机就是红的，7 个 alkylation 节点是现成红点），清理后转绿；补反例——插入无 `process_defs` 的活跃节点必须被拒。验证等级：C（含迁移则 D）。

### G2 · 「全部工艺」按工艺分区布局

根因见 §4②（一）：`graph:listAll(undefined)` 返回全部活跃节点，`_pgLoadAndRender()` 按节点自带 `x/y` 逐个 `addNode`，**不按工艺分区、不加偏移**。各工艺坐标独立布置，必然重叠。代码里早已承认（「★ 设为默认」按钮 title 原文即"避免全部工艺节点重叠成一团"），当时只是用"设默认工艺"回避。

必须实现：按工艺算包围盒并在 x 方向依次平移（偏移量只在 `_pgBuildNodeConfig` 里加，**不改库里的坐标**），每个分区上方标工艺名分隔标签；「全部工艺」视图下节点标签加工艺短名前缀或按工艺着色边框，使跨工艺同位号（实机有 6 对：C-101 / F-01 / F-02 / S-01 / SP-01 / V-101）可分辨。

注：`node_code` 跨工艺重复本身合法（位号在装置内唯一即可，与 `field_code` 全局唯一是两回事），要解决的是叠画时无法分辨，不是去重。

完成门 TC64-PROC-DUP②：真实 DOM 断言——两套工艺共存时选「全部工艺」，两个工艺的节点包围盒**不相交**。验证等级：B。

### X2 · 相邻缺陷

本轮顺带查出、不在 13 项内，**一并处置**（两条都有明确修法，没有需要等的信息）：

1. **重复失活节点**：4 个 `process_code IS NULL` 的完全重复行（`反应器 R-01` ×2、`进料口-3 F-03` ×2），说明某条写入路径缺去重 / 唯一约束。修法：清理重复行 + 补 `(process_code, node_code)` 唯一约束。**注意 SQLite 的 NULL 语义**——`process_code IS NULL` 时唯一约束不生效，须用部分索引或把 NULL 归一为哨兵值，否则加了约束这 4 行照样能再进来。
2. **模型预设 id 不稳定**：`initPresets()` 用 `provider_${vendor}_${下标}`（`model-config-service.ts:402-412`），预设数组一改顺序 / 长度就会与旧行 id 不同，实机已出现两套预设并存（20 个 provider，含 `provider_ollama_0`/`_1`、`provider_deepseek_9`/`_0`）。修法：id 改为与下标无关的稳定标识（vendor + 模型名归一化）+ 清理已产生的重复行。

完成门 TC64-ADJACENT：①重复插入同一 `(process_code, node_code)` 必须被拒，`process_code` 为 NULL 的路径同样被拒（反例必须覆盖 NULL 分支，否则等于没修）；②改变 `PRESET_PROVIDERS` 数组顺序后重新 `initPresets()`，已存在预设的 id 不变、不产生重复行。

验证等级：C（含迁移则 D）。

（原第 1 条"孤儿工艺节点"已升级为 G1；`field_dictionary` 语义全空已升级为 D3，均不在此重复登记。）

---

### P1 · 提示词链路接线修复

来源：2026-08-09 负责人要求审查产品内 LLM 提示词模板，只读复核暴露五项缺陷。**共同点是"块建好了但没接上"**，不是文案质量问题。

范围（按此顺序落地，负责人 2026-08-09 明确"全部修"）：

1. **RAG 双块是孤儿占位符**。`fetchRagBlocks()` 每次云端调用都 `await` 检索本厂资料 / 行业参考并注入 `plant_doc_evidence` / `industry_ref_knowledge` 两个渲染上下文键，但九个出厂模板一个都没引用它们，全仓无第二个消费者 → G9 知识包检索完即丢。连带 `V2_OUTPUT_SCHEMA` 要求的 `citations` 恒空（模型手上从来没有文档）。
2. **预览路径必然残留占位符**。`buildPreviewContext()` 的键集合缺 `similar_cases` / `few_shot_examples`，而 `COMMON_DATA_PROMPT` 引用了它们，`renderSegment()` 只替换存在的键 → 提示词中心点"预览"直接显示 `{{similar_cases}}` 原文。
3. **system 与 user 下发两份互相矛盾的输出契约**。C5 `makeResponseInstruction()` 写"根对象必须包含 …、diagnostic_findings"，而非诊断模板的 V2 schema 根本没有该字段；C5 说"说明 `evidence_missing`"、V2 说"在 `reasoning` 中说明"，两个字段名都不在 schema 里（真实字段是 `model_reasoning_summary`）。
4. **few-shot 注入不分路径**。`few-shot-bank-service.ts` 文件头写"仅在 `provider_type=local` 时激活；云端路径不注入"，但 `_buildFewShotBlock()` 无条件调用，`buildRenderContext()` 连 provider 都拿不到 → 云端照样注入。语料取自 `desensitized_prompt`（**不是泄露**），但每条按各自 taskId 脱敏，坐标系与本次不同，等于给模型塞另一套量纲的数字，还白烧 token 挤占 C5 预算。
5. **`prompt:createVersion` 裸奔**。无 `requireAuth`、无长度上限、无占位符校验，与同文件 `activateVersion`（capability token）、`setProcessDomainBlock`（requireAdmin + 8000 字上限）形成对比。UI 把 `output_prompt` 设为 readonly 并标注"系统固定"，但后端接受任意值——前端只读不等于服务端拒绝。

不在本项范围（负责人未要求，且属文案权衡而非缺陷）：九个 `role_prompt` 高度同构、硬约束在五处重复陈述。这两条已在审查中如实告知，留待负责人决定。

完成门 TC64-PROMPT-WIRING（**守能力，不守字符串**）：

- ①**双向占位符闭合**：出厂模板引用的占位符集合 ⊆ 渲染上下文键集合，**且反向**——渲染上下文提供的每个键都必须至少被一个出厂模板引用。反向断言是抓住 ①的那一条，硬编码键名列表则等于没修。
- ②正式渲染与**预览渲染**的输出都不得残留 `{{...}}`（两条路径各断言一次）。
- ③C5 响应契约指令中出现的每个根字段名，必须在对应任务类型模板的 `output_prompt` 里真实存在。
- ④云端路径（`boundCtx` 非空）渲染结果不含 few-shot 块标记；本地路径含。
- ⑤`prompt:createVersion` 未鉴权调用必须被拒；超长段、未知占位符必须被拒。
- 既有 `test/verify-prompt-placeholders.js` 是**诊断脚本不是门**（占位符检测失败只打红字，结尾仍 `process.exit(0)`；且连的是真实用户库而非隔离夹具）。本项不复用它，另建门；是否退役该脚本随本项一并处置。

验证等级：C（触及外发链路与 IPC 鉴权，若改动波及 C5 出站门则升 D）。

---

### P2 · 出境提示词内容治理

来源：P1 收口后按负责人要求**实际渲染一份完整出境 prompt 逐段复核**（而不是读源码片段）暴露的四项。夹具：单字段任务（`c101_top_temp`）+ 云端路径（`boundCtx` 非空），`user_text` 共 8449 字。

范围（按 B→A→C→D 顺序，负责人 2026-08-09 裁定"按你的建议做完"）：

- **B｜云端 `security_context.desensitized` 恒为 `false`（确定的 bug）**。`external-model-call-service.ts` 调 `renderTemplate` 时第 4 参数传 `undefined`，而脱敏包在其上方十几行已算出。于是我们在**告诉模型"这份数据没脱敏"，而它其实脱过**——模型可能据此把脱敏值当真实量级推理。**这条是 P1 该发现而没发现的**：P1 删 `input_context` 时动的正是 `contextData = desensitizedContext ?? …`，它一直走右分支恰恰因为参数没传，当时只确认"这个键没人引用"就删了，没往上追一层。
- **A｜知识约束段占 `user_text` 的 42.9%（3628/8449 字），其中 21/30 条与本任务无关，并枚举 14 种真实装置位号**。`buildKnowledgeContextFromDB` 做了相关性评分（命中任务字段 +20）但**只用于排序、不做过滤**，`slice(0, 30)` 全发。无关条目带出 `C-101 / K-201 / DC-101,102,103 / H-101,102 / V-101 / T-102,103,201 / COKE-HEAT / CALC-KILN`。而 system 策略明写"不得推测、还原、枚举…真实装置/物料标识"——**我们自己在 user 段枚举了它们**，再靠 `scrubOutboundText` 事后清洗；先塞后洗与不塞不等价：清洗是正则替换，漏一个即泄露，且金丝雀扫的是清洗**之后**的文本，正好扫不出这类残留。
- **C｜few-shot 空标题仍下发云端**。修复 4 让云端不注入内容，但模板里的标题行照发，给云端模型留下一个空壳标题且注明"本地模型专用"。实为**双标题**：`fewShotBankService._format()` 生成的块自带 `【Few-Shot 参考示例…】`，模板里那行是第二个。
- **D｜两层标题重复 + 约束说明重复**。`物理安全约束（…）：`＋`【系统安全约束指令 — 强制执行】`、`候选调整值安全槽位（…）：`＋`【候选值安全槽位 — 强制要求】`；另 `task.constraint_summary` 与 `knowledge_context.task_constraint_note` 是同一句话，原样出现两次。

完成门 TC64-PROMPT-CONTENT：

- ①B 云端渲染的 `security_context.desensitized` 必须为 `true`，且本地路径仍为 `false`（两侧各断言一次，只验一侧会让"恒 true"也过）。
- ②A 单字段任务的知识段**不得出现与该任务无关的规则**：以具体位号/字段名取反例（`calcination_temp`、`K-201`、`DC-102` 等必须消失），并断言保留的条数 = 命中条 + 通配全局条。**不接受"条数变少了"这种弱断言**——按 `slice(N)` 调小 N 同样能让条数变少，但留下的仍是无关规则。
- ③C 云端渲染不得出现 few-shot 标题字样；本地路径有内容时标题只能出现一次（防双标题回归）。
- ④D 两个约束块的标题各只出现一次；`task_constraint_note` 不再重复下发。
- ⑤回归护栏：A 的过滤**不得误伤通配全局安全网**（`target_scope_type='global'` 与 `target_scope_code='*'` 必须仍在）——这些是与具体参数无关的平台级守则，删掉它们等于卸掉安全网。

**已知不在本项范围的边界（不得宣称已闭合）**：命中本任务字段的规则，其描述文本里仍会带该装置的位号（如命中 `c101_top_temp` 时出现"焦化分馏塔（C-101）"），这部分继续由既有 `scrubOutboundText` 兜底。本项把位号种类从 14 降到命中项自身，**不等于知识段已做脱敏**；知识段整体纳入脱敏管线是独立改动，不在此登记为已完成。专家经验段有同型的"位置维度只加分不过滤"问题，本项未动（经验条目数量级远小于规则，且已按 `applicable_goal_type` 硬过滤）。

验证等级：**D**（改变外发内容的构成）。

---

### A2 · 数据目录可配置

来源：负责人问"新机器安装后库也建在 C 盘吗，这样安全吗"。核实后先**收回**我先前列的两条——现场是**独立工作组机器 + 共用一个 Windows 账号**，故 ①Roaming 漫游同步、②每个 Windows 账号一个独立库，**均不成立**。真实收益只剩两条，且都不是"安全"：系统盘容量；**IT 备份策略通常不覆盖 `%APPDATA%`**——当前位置下机器一坏数据就没了，除非有人记得手动导备份。静态加密仍建议交给 BitLocker，不上 SQLCipher（无人值守机器的密钥只能放同一台机器上，等于钥匙插在锁上）。

设计（沿用仓库已有的 `sandbox-mode.ts` 启动期重定向模式，不另发明）：

- **指针文件放在默认 userData**（`%APPDATA%\工智策\data-location.json`）——它必然存在且与被指向的数据目录解耦；数据目录本身不能存这个配置（鸡生蛋）。与沙箱的 `FLAG_FILE` 同构。
- 启动**极早期**读指针 → `app.setPath('userData', <配置目录>)`，必须早于 database/logger/ml-paths 任一被 require（与 A1 同一约束），并**早于 A1 旧目录搬迁**——搬迁的目标应当是"实际存数据的地方"。
- **fail-closed 是本项的核心性质**：指针存在但目标不可用时**必须中止启动并明确告知**，绝不静默回落到默认目录。回落＝重新上演刚修完的"我的数据全没了"，而且这次磁盘上是真没有。
- 判据用**主库文件是否在目标位置**，与 A1-F 同源：配置动作本身会先完成数据搬迁、**搬成功之后才写指针**，所以"有指针却没有主库"必定是异常（盘掉线、目录被删），不是合法的中间态。
- 变更入口放应用内（管理员 + capability），执行"校验目标 → 整体搬迁 → 原子写指针 → 要求重启"。装机时配置不做：NSIS 阶段无法搬迁既有数据，且 Program Files 运行期对非管理员不可写。

完成门 TC64-DATADIR：

- ①无指针 → 用默认目录，行为与现状完全一致。
- ②指针指向可用目录且主库在位 → userData 解析到该目录。
- ③**指针存在但目标盘/目录不可用 → 必须抛错中止**，且错误必须含配置路径。**不接受"回落默认目录"**——此时用默认目录会新建空库，用户看到的是"数据全没了"而磁盘上真的没有。
- ④指针存在、目录在但**主库缺失** → 同样中止（配置流程保证写指针时主库已就位，故此态必为异常）。
- ⑤搬迁：整棵子树跟着走（`ml/`、`db-snapshots/`、备份信任锚、归档库逐个断言），**且指针必须在搬迁成功之后才写**——反例：搬迁中途失败时指针不得已被写入，否则下次启动直接进 ③ 的中止态且数据在旧位置。
- ⑥指针文件损坏（非法 JSON／路径为空） → 中止并提示，不得当作"无配置"静默用默认目录（那同样会新建空库）。

验证等级：**D**（启动路径 + 用户数据落盘位置）。

---

### A1-F · userData 一次性搬迁从未生效（A1 回归）

来源：2026-08-10 实机启动应用，界面数据几乎为空。实测两个 userData 目录并存，`%APPDATA%\工智策\chemical-decision.db` 是当天新建的空库（`analysis_tasks=1 / recommendations=0 / cp_graph_nodes=18 / users=1`），而 `%APPDATA%\chemical-process-decision-client\chemical-decision.db` 完好（`324 / 782 / 50 / 3`）。启动日志第一行即 A1 自己打的 `新旧用户数据目录同时存在，按新目录启动`。

**根因（已用最小复现证明，不是推断）**：`migrateLegacyUserDataDir()` 用 `fs.existsSync(targetPath)` 判断"是否已经迁过"，但 **Electron 在主模块被求值之前就已经创建好 userData 目录**。最小复现（一个仅含 `productName` 的空 Electron 应用，主模块第一行探测）输出：

```
PROBE userData = %APPDATA%\工智策-probe-zzz
PROBE 主模块求值时目录是否已存在 = true
```

因此 `target_exists` 分支**恒真**，`renameSync` 那条路径**一次都不可能执行**——A1 的搬迁自交付起就是死代码。A1 原设计"必须在任何 userData 消费者被 require 之前调用"这条前置条件本身不足以救它：**目录不是我们的代码建的**，抢在自己模块之前也没用。

后果按严重性排序：①升级用户打开看到空库，而 A1 注释里预判的正是"这种故障最伤信任"——它预判对了现象，却没防住；②旧目录里的 `ml/`（模型）、`backup-trust-anchor.v1.enc`（备份信任锚）、`db-snapshots/` 一并失联；③老库仍在磁盘上、一个字节没丢，但用户无从得知。

范围：

- **判据换成"目标目录里有没有真正的应用状态"**，而不是"目录在不在"。以主库文件是否存在为准——它是应用写出的第一份不可再生状态，Electron 不会代建。文件名从 `database.ts` 与本模块**共用的单一常量**取，不在两处各写一遍。
- **搬迁方式从 `renameSync(整个目录)` 改为逐项搬入**：目标目录此时已被 Electron 建出来了，`renameSync` 到已存在目录在 Windows 上必失败。逐项搬，**同名项一律跳过并记日志**（此时目标里只可能有 Electron 自己的 `lockfile` 等脚手架，且 `lockfile` 正被本进程占用，抢它只会抛异常）。
- 搬完尝试删除已空的旧目录；删不掉不算失败（下次启动只会再走一遍空搬迁，无副作用）。
- **失败仍必须抛出并中止启动**，这条 A1 定的规矩是对的，保留。

同轮附带（负责人 2026-08-10 裁定"一并修"）：**`pre-upgrade-*` 快照从不轮转**。需先更正一处我说过头的话——这**不是疏漏，是刻意的**，V5.2 B-1 验收明写"独立于滚动池、不被 5 份轮转清理"，[Migration能力审计.md](../V5.2/Migration能力审计.md) 有记录。但那条验收要的是「每次破坏性迁移前必须有备份」，不是「永久保留全部历史备份」；实测一台开发机一个月攒了 11 份共 97 MB 且仍在涨，现场机器上是无上限磁盘增长。改为给它一个**独立于滚动池的**上限 `PRE_UPGRADE_SNAPSHOT_KEEP = 3`，验收意图不变。**代价如实登记**：此后无法回滚任意久远的某次迁移（到 v90 才发现 v57 写错，`v41→v57` 那份已被轮掉）；需要那种可追溯性应另做外部归档，不靠这个池子无限堆积。

完成门（在既有 A1 门上扩，不新开文件——A1 的搬迁行为本就归它管）：

- ①「目标目录已被预先创建但**没有主库**」时必须完成搬迁。**这正是唯一的真实场景**，也是原实现恒假的那一条；不许用"目标目录不存在"当夹具——那个前提在真机上永不成立，断言会变成恒真。
- ②「目标目录里**已有主库**」时必须跳过且不动旧目录（两个真实库不能替用户合并）。
- ③搬迁必须覆盖**整棵子树**，不只是主库：`ml/`、`db-snapshots/`、`backup-trust-anchor.v1.enc` 逐个断言。只验主库会让"只搬 db"的实现也过。
- ④同名项跳过：目标里预置一个与旧目录同名的文件，断言搬迁不抛错、且目标该文件内容未被覆盖。
- ⑤旧目录不存在（全新安装）时不得抛错。
- ⑥（轮转，落在主回归 SM2 场景 1b）升级前快照按上限轮转；**新生成的那份必须还在**（先删后建会让"迁移前一定有备份"失效）；滚动池 `snapshot-*` 不得被误伤。上限值从 `database.ts` **导出的常量**读取，门里不写死数字——写死会在有人调整取值时静默漂移。

验证等级：**D**（启动路径 + 用户数据落盘位置）。

---

### P3 · 知识段脱敏收口与专家经验位置维度过滤

来源：P2 完成记录里如实登记的**两条未闭合边界**，负责人 2026-08-10 裁定"一块处理"。

范围：

- **E｜知识段（含其余全部渲染段）纳入脱敏管线**。现状：`scrubOutboundText` 只在**最终消息层**（`scrubMessagesForOutbound`，发送前一步）执行，`renderTemplate` 的产物本身是**未清洗**的。实测单字段任务的知识段仍原样带 `焦化分馏塔（C-101）`，经 scrub 后才变 `单元1（UNIT_1）`。
  真正的后果不在"模型收到位号"（消息层兜底确实拦住了），而在**两处持久化把未清洗文本当已脱敏存档**：
  - `external_call_audits.rendered_prompt`（`external-model-call-service.ts:771`）存的是 `renderedPrompt.rendered_text`；
  - `distillation_corpus.desensitized_prompt`（同文件 `:2122`）同样存 `rendered_text`，且同行写死 `desens_state: 'desensitized'`——**字段名和状态都声称已脱敏，内容却带真实位号**，而这张表正是 few-shot 语料来源。
  修法：云端路径（`boundCtx` 非空）在 `renderTemplate` 返回前对 `system_text` / `user_text` / `rendered_text` 统一过 `scrubOutboundText`。选**在渲染出口做**而不是只补知识段，是因为脱敏应当是"这条路径的出口不变量"，逐块打补丁的写法下次新增块又会漏；且这样两处持久化自动变成名副其实。`scrubOutboundText` 的别名编号按 `node_code` 排序确定，幂等，与消息层重复执行不冲突。
- **F｜专家经验位置维度由"只加分"改为"声明即须命中"**。`buildKnowledgeContextFromDB` 里 `applicable_area/stage/unit_code` 命中各 +2 分但**不过滤**——与规则侧 A 项修复前完全同型：一条挂在别的装置区的经验照样进出境文本，并把该装置的位号带出去。
  保留判据：三个位置维度**全为 NULL** 的通用经验无条件保留（与规则侧 `target_scope_code='*'` 同构的安全网）；只要声明了任一位置维度，就必须至少命中任务的区/工段/单元之一，否则整条剔除。`applicable_goal_type` 的既有硬过滤不变。

完成门 TC64-PROMPT-DESENS：

- ①E 云端渲染产物 `user_text` **不得包含任何 `cp_graph_nodes.node_code` 或 `display_name`**，按库里全部启用位号逐个取反例，不是只验 `C-101` 一个。
- ②E 本地路径**必须仍保留真实位号**（本地不出机、保留真实名以激活本机知识库）。只验云端会让"两侧都清洗"的实现也过，那是功能退化。
- ③E 幂等：对已清洗文本再过一次 `scrubOutboundText` 结果不变（消息层会重复执行，别名编号漂移会让同一实体在一次外发里出现两个代号）。
- ④F 声明了位置维度但不命中任务的经验必须整条消失（按其标题与 `recommended_action` 取反例）；命中的必须保留。
- ⑤F 三维度全 NULL 的通用经验不得被误伤（安全网，与规则侧 ⑤同理）。
- ⑥回归护栏：`field_code`（如 `c101_top_temp`）**不得**被清洗——`restore()` 依赖它做回填，清洗掉等于断掉还原链路。

**已知不在本项范围的边界（不得宣称已闭合）**：`scrubOutboundText` 是按 DB 清单做字符串替换的机制，能覆盖的只有已登记的位号/C 类字段名/物料名；自由文本里未登记的厂区专有名词不在其内。本项把"渲染产物已清洗"变成可断言的出口不变量，**不等于出境文本已无任何敏感信息**，出境金丝雀仍是独立兜底防线。

验证等级：**D**（改变外发内容与两张表的持久化内容）。

---

### R1 · What-if 覆盖打在不存在的键，滑块与响应曲线对预测零影响

**根因（已实证，非推测）**：

1. `taskContextBuilder.build()` 的返回类型 `TaskContextPackage`（`src/shared/types/process.ts:259`）**没有** `process_metric_values` 这个键——工艺参数嵌在 `layer3_process_dynamic[].stages[].units[].metrics[]`。
2. `ml:whatIfPoint`（`src/main/ipc/ml.ts:1854`）与 `ml:whatIfSweep`（`:1793`）都只遍历 `modCtx['process_metric_values']`。该键恒为 `undefined`，于是走兜底分支**新建一个顶层数组**把覆盖值塞进去。
3. ML 侧 `_extract_feature_row`（`ml/engines/common.py:250`）的工艺参数**只**取自 `layer3_process_dynamic[...].metrics[].actual_value`，从不读顶层 `process_metric_values`。

**用户可见后果**：ML 监控页 What-if 面板拖动任何滑块，"联动预测"数字不变；点响应曲线，20 个采样点得到一条水平直线，而界面把它当作"该参数对目标无影响"的结论呈现——**错误结论比无结论更坏**。

**同类缺陷本仓库已修过两次，这两处是漏网**：`ml:computeGainMatrix` 的 `#B3-4`（`ml.ts:1675` 注释原文："±扰动对模型输入零影响 → 中心差分恒为 0 → 整张增益矩阵全 ≈0"）与 `#22②`（`ml.ts:1596`）。**正确实现已存在**：`whatif-service.ts:376` 的 `applyNestedOverrides`。

范围：

1. 抽出**唯一实现**的嵌套覆盖函数（复用 `whatif-service.ts` 的 `applyNestedOverrides` 语义，或提为共享工具），让 `whatIfPoint`、`whatIfSweep`、`computeGainMatrix` 三处共用——三份各自演化的覆盖代码正是本缺陷的成因。
2. 覆盖函数必须**返回未命中的 field_code 列表**。当前两处的兜底"没命中就 push 一条新记录"是伪装成健壮性的静默失败：字段不在图谱里就该**如实告诉用户"该字段不在本任务的工艺拓扑中，无法参与 What-if"**，而不是编一条模型根本不读的记录。
3. 顺带核对 `_wiState.sliders` 的字段来源（`page-ml-monitor.js`）与 layer3 实际字段集是否一致，避免修好覆盖后大量字段落进"未命中"。

完成门 **TC64-WHATIF-OVERRIDE**（先红后绿）：

- ① **先证明缺陷**：用真实任务上下文调 `whatIfPoint`，对同一字段传两个差异极大的覆盖值，断言修复前**两次预测完全相同**（这就是当前行为，本门据此才证明得了任何事）。
- ② 修复后断言两次预测不同，且第二次的输入特征行里该 `field_code` 等于覆盖值（读 `_extract_feature_row` 的等价路径或 ML 回执，不靠"源码里出现 layer3 字符串"的形状断言）。
- ③ `whatIfSweep` 的 20 点曲线断言**至少两点预测不等**（修复前必然全等）。
- ④ 未命中字段必须出现在返回的未命中列表里，且不得被 push 进上下文包。
- ⑤ 反例：把嵌套覆盖改回只写扁平键，① 必须转红。

验证等级：**C**（单模块 + ML 契约）；`npm run build` + 本门 + `test:v63-q1-s64-online-ml`（若本机 ML 在线）+ 主回归。

---

### R2 · 异常诊断 Tab 判据错配 `IpcResult`，症状加载与诊断恒失败

**根因**：`src/renderer/pages/ml-monitor/diagnosis-tab.js:38` 与 `:162` 判 `!res.success`，而 `src/main/ipc/diag.ts:10/15` 返回 `ipcOk(...)`（`{ok, data, timestamp}`，**无 `success` 字段**）。判据永真 → 每次都抛 `t('加载失败')`。下一行又在读 `res.data`（IpcResult 的字段），可见是判据写错而非形状不符。

**同文件 `:90` 的 `alignmentSuggestions` 判的是 `res.ok`**——一个文件里两种写法并存，是遗漏无疑。全仓扫描确认 `IpcResult × .success` 的错配只有这两处（`handoverTemplate.exportAll` 写 `r.ok || r.success`，兼容，不动）。

**用户可见后果**：点开「异常诊断」Tab（入口 `page-ml-monitor.js:156`，进入即调 `mlDiagLoadSymptoms()`）立即显示"症状清单加载失败：加载失败"——**连失败原因都是假的**，真实原因是判据本身。

范围：两处判据改为 `!res || !res.ok`，错误文案改用 `gwApiErr(res, ...)`（`ui-components.js:957`，与 `:90` 一致）。**不要**顺手改 `diag.ts` 的返回形状——那会打瘫 `:90` 已经写对的那条。

完成门 **TC64-DIAG-REACH**（先红后绿）：在真实 Electron 窗口打开模型治理页 → 切「异常诊断」Tab → 断言 ①症状面板渲染出至少一个分组且**不含"加载失败"**；②勾选一个症状点「开始诊断」后结果面板出现证据等级行；③`pageErrors=[]`。反例：把判据改回 `.success`，① 必须转红。

验证等级：**B**（渲染层）；`build` + `i18n:check` + `design:lint` + 本门。

---

### R3 · 高风险配置直改解封（负责人裁定：不走变更集）

#### ✅ 完成记录（2026-08-13，Claude Opus 5，高推理强度）

文件所有权：`src/services/governance-service.ts`、`src/services/configuration-change-set-service.ts`、`src/main/ipc/rule.ts`、`src/main/ipc/audit.ts`、`src/main/ipc/economics.ts`、`test/v64-r3-highrisk-direct.js`（新）、`test/v62-g4-governance.js`、`test/domains/g3c-configuration-change-set.js`、`test/v60-x1-renderer-build.js`、`package.json`。**未新增迁移**（head 保持 `v90`）。`src/main/ipc-auth-gate.ts` 最终未改动——拦截分支原样保留，只把清单清空。

- **两层堵死，只摘一层完全无效**。① `ipc-auth-gate.ts:78` 对 18 个通道无条件返回 `GOV_CHANGESET_REQUIRED`；② `registerAutoApplied()` 无条件抛 `GOV_HIGH_RISK_AUTO_APPLY_BLOCKED`，而 7 个调用点（`ipc/audit.ts` ×5、`ipc/rule.ts` ×2、`ipc/economics.ts` ×2）**全部在 `db.transaction()` 内**——只摘网关，写操作仍在事务里抛错回滚。**反例实测**：只解封网关、第二层保持抛错 → **6/27 exit 1，五个域真相表全部无行**。这条反例比正例更有价值，它把"修一半等于没修"变成可复现的事实。
- **解封不降低安全性**：18 个 handler 的 `requireAdmin` / zod / 一次性 Capability Token / 事务内 before-after 快照 / 审计日志一律未动。门第三组专门守这个：无令牌、伪造令牌、**非 admin（真建 operator 账号并切换登录）** 三种情形逐一断言仍被拒。
- **`registerAutoApplied` 恢复为补记而非拒绝**，三条实现约束写进函数头：不自开事务（调用方已在事务内，补记失败必须连带主写入回滚）、不要求业务职责授权（否则重演 O64-2 的整层不可达）、**不谎报复核**——旧实现把 `reviewed_by` 填成操作者自己，等于在台账上伪造一次复核；现在 `reviewed_by`/`reviewed_at` 留空、`requires_four_eyes` 记 0、`review_note` 明写未经复核，而"该域按策略本应四眼"这件事不丢，写进 `impact_preview.four_eyes_required_by_policy`。
- **门逼出两个复核阶段没看见的事实**：①**约束规则的 8 个通道一个都没调 `registerAutoApplied`**（原以为只有 `field:*` 的 5 个漏了）——直改写进真相表却零台账痕迹，已给 create/update/delete 三个单条通道补上（在 handler 外层包事务，service 内部事务降级为 SAVEPOINT，补记与主写入同事务）；②**`field:deleteClassification` 连审计日志都不写**，而它改的是外发边界，已补齐。
- **既有断言按裁定改判，不是删**：`v62-g4-governance` TC62-GOV-007 由「必须抛错」改为「必须留痕且不写真相表、不谎报复核」；同门 TC62-GOV-011 由「清单非空」改为「**机制**仍在」（清单为空是裁定结果，机制没了才是回归）；`test/domains/g3c` SG3c-8 同型改判。`test/v63-q1-g3c` 契约门只断言源码含 `registerAutoApplied` 字符串，无需改。实测 `test:v62-g4-governance` **11/11 exit 0**、`test:v63-q1-g3c-configuration-change-set` exit 0。
- **门 TC64-HIGHRISK-DIRECT 先红后绿**（退出码均单独落盘后回读）：修复前 **6/27 exit 1**（红点原文 `GOV_CHANGESET_REQUIRED` 与 `高风险配置域 INDUSTRIAL_LIMIT 禁止绕过变更集复核直接登记生效`）→ 修复后 **27/27 exit 0**。两条反例：把任一通道填回清单 → **21/27 exit 1**（红点 `仍被 IPC 网关硬拦`）；只修网关那一层 → **6/27 exit 1**。已接入 `test:quality-gates` 链尾。
- **门自身的两处夹具缺陷当场修掉**（都属"断言打在空跑路径上"）：①`auth:createUser` 的参数名是 `displayName` 而非 `display_name`，传错只得到 `INVALID_PARAM`，于是 operator 切换从未发生、后面两条越权断言全是空跑——已补一条"角色确实切换成功"的前置断言把它钉死；②`registerAutoApplied` 在红态下抛错会中止整个门，前面几十条 check 一条都打不出来，已在 `evaluate` 内自兜异常，**红态下必须能完整报告**。
- **同轮修掉一条 O64-7 遗留的既有失败**（登记为 §7 的 O64-8）：`test/v60-x1-renderer-build.js` 的判据硬编码 `run(npm, ['run','build'])` 这个**函数调用字面形式**，而 O64-7 为绕开 Node 20+ 批处理限制把它改成 `runNpm(['run','build'])`——能力还在、令牌对不上，断言恒红。已改为匹配传给 npm 的**参数数组**本身（能力的真实载体），反例实测：把 build 从发布流程摘掉 → exit 1，还原 → exit 0。用 `git show HEAD:` 对照确证它在本轮改动之前就红，**未使用 `git stash`**（工作区有他人改动，不冒险）。

**⚠ 完整 `npm run verify` 本轮未取得 exit 0，不得据此宣称完整门通过。** 两轮实测退出码均为 **1**（落盘回读；**两轮后台通知都回报 "exit code 0"，累计第 6、7 次通知与落盘不一致**）：第一轮卡在 `renderer:check`（即 O64-8，已修）；第二轮卡在 `test:v60-review-b3`，红点 `actual '2026-02-28T11:00:00' / expected '2026-02-28T02:00:00Z'`——**这属于 R5 的收尾而非 R3**：`normalizeTimestamp` 已被并发执行者统一为壁钟口径（`formatUtcIso`→`formatLocalIso`），但该断言仍守着旧的 UTC 期望值。两条卡点都与 R3 的改动面无交集。

**⚠ 本轮证据受并发施工影响，效力有限。** 实测发现另一执行者在 12:49–12:53 并发改动同一工作区（`src/services/file-adapters/shared.ts` 及 `test/v64-r1/r2/r5/r6-*.js`），而第二轮 `verify` 正好跑在那个区间。虽然跑前跑后 `git status --porcelain` 快照一致、日志无 `SOURCE_POLLUTION`，但**该 exit 1 是在一个混合状态上取得的**，其中 R5 的实现改动已生效、配套断言尚未同步。R3 自身的专项门与两条反例是在 11:4x–11:5x 的稳定状态下取得的，不受影响。**R3 的仓库轴据专项门判定为 ✅；完整门通过与否须在工作区收敛后由单一执行者重跑认定。**

#### 补正（2026-08-13 同日，复核轮）：漏了第三处守旧语义的门

R3 当轮改判了 `v62-g4-governance` 与 `test/domains/g3c-configuration-change-set.js`，**漏掉 `test/p0a-rule-governance.js`**——它有四组断言守着"高风险直改必被阻断并回滚"（表达式规则直删、工业限值 upsert / setEnabled / delete）。之所以拖到复核轮才暴露，是因为前五次完整 `verify` 依次卡在更上游（`renderer:check` -> `review-b3` -> `review-b2` -> `test-exit-code-census`），`remediation-core` 一直没被执行到——**又一次"长链上游红着，下游的绿毫无意义"**。

- 四组已按裁定改判：由「期望失败 + 断言真相行未变」改为「期望成功 + 断言真相行确实变了 + 表达式规则直删留下 APPLIED 变更集快照」。
- **同段内另有三处 `INDUSTRIAL_LIMIT_MUTATION_FAILED` 刻意不动**：它们在 `writeAuditLog` 注入失败的 try 块内，守的是"审计失败必须回滚业务写"，与本裁定无关——改它们等于把一条真防线一起删掉。
- 一处夹具连带修正：工业限值 upsert 改判为成功后，原先为补位而手工 `INSERT` 的 `P0A_LIMIT_SUCCESS` 会主键冲突，已删除该 INSERT 并注明原因。
- 实测 `p0a-rule-governance` 由 exit 1 转 **exit 0**。随后全仓扫描 `GOV_CHANGESET_REQUIRED` / `GOV_HIGH_RISK_AUTO_APPLY_BLOCKED` / 「禁止绕过」/「高风险…阻」，确认**旧语义断言已清零**（`v62-g4` 剩余一处是本轮新写的"网关必须保留拦截分支"，`v64-r3` 里的是 `notStrictEqual` 反向断言，`g3c:96` 测的是变更集内四眼复核，均应保留）。
- **教训**：裁定推翻一个行为时，必须**一次性全仓搜完守着该行为的断言**，而不是等门一轮轮把它们逼出来——每轮完整 `verify` 十几分钟，逐轮试错的代价远高于一次彻底的搜索。

四轴不变：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。未执行 Git commit/push。

**负责人 2026-08-13 裁定**：高风险配置**不必强制走配置变更集**。因此本项是解封直改路径，不是补齐变更集入口。

**根因是两层堵死，缺一层都不通**：

1. **网关层**：`src/main/ipc-auth-gate.ts:78` 对 `HIGH_RISK_DIRECT_MUTATION_CHANNELS`（`src/services/governance-service.ts:110`，18 个通道）**无条件返回** `GOV_CHANGESET_REQUIRED`，在 listener 之前拦截。
2. **服务层**：`configuration-change-set-service.ts:314` 的 `registerAutoApplied()` 被改成**无条件抛** `GOV_HIGH_RISK_AUTO_APPLY_BLOCKED`（函数体里 `void` 掉全部入参）。而 `audit.ts:51/652/683/718`、`economics.ts:23`、`rule.ts:436/467` 都在**事务内**调用它——即使摘掉网关拦截，这些写操作仍会在事务里抛错回滚。

**被堵死的 18 个通道每一个都还有活的 UI 入口**：规则中心的约束规则增删改/导入/草稿确认与忽略、表达式约束保存与删除（`page-rules-center.js:401` 等）、字段分级全部写操作（`page-audit-center.js:793` 起）、工业限值增删改（`page-rules-center.js:1419` 起）。用户先过一遍二次验证弹窗，然后必定失败。

**这些 handler 的鉴权链条是完整的，解封不降低安全性**：逐个核对确认它们都已有 `requireAdmin`（或 `authorizeConstraintMutation`）+ zod schema 校验 + `consumeCapabilityOrErr` 一次性令牌 + 事务内 before/after 快照 + `writeAuditLog`。堵死的只是最后那道"补记变更集痕迹"。

范围：

1. **网关**：`HIGH_RISK_DIRECT_MUTATION_CHANNELS` 清空为空集合（**保留常量与 `ipc-auth-gate.ts` 的判断分支**，供将来按需重新纳管；直接删机制会让下次想拦时无处可挂），并在常量处写明裁定出处与日期。
2. **服务层**：`registerAutoApplied()` **恢复其原本语义**——把已落库的改动补记为一条 `status='APPLIED'` 的变更集（写 `configuration_change_sets` + `configuration_change_items` 的 before/after 快照 + 一条 `CONFIG_CHANGESET_AUTO_APPLIED` 审计），**不写真相表**（真相已由调用方写完）。这是"§3.3 ① 防审计黑洞"的原始设计，不是新功能。三条实现约束：
   - **不得自开事务**：调用方全部已在 `db.transaction()` 内。用裸 `db.prepare().run()`。
   - **不得要求业务职责授权**：直改路径已有 admin + 一次性令牌；在这里再加一道 `assertGovernedAction` 会重演 O64-2 的"整层不可达"。
   - `configuration_version` 取 `MAX+1`，与 `apply()` 同一序列，保证版本号连续可查。
3. **清死代码**：`rule.ts:441-443` 捕获 `GOV_HIGH_RISK_AUTO_APPLY_BLOCKED` 并转 `ipcErr` 的分支解封后不可达，删除；`audit.ts:49-52` 与 `economics.ts:19-24` 的注释（"高风险域不得再依赖 auto-applied 旁路"）与裁定相反，须改写而不是留着误导下一个人。
4. **补齐缺失的登记点**：`field:*` 六个通道中**只有 `field:setClassification` 调了 `autoRegister`**（`audit.ts:416`）。`batchSet` / `markEconomicConfidential` / `deleteClassification` / `toggleClassificationEnabled` / `importSafetyCsv` 只写 `audit_logs`。解封后要么补齐，要么在代码注释里**明确声明**这几条只留审计日志痕迹——不得让"有的域有快照、有的没有"成为无人知晓的默认。
5. **同步测试**：`test/v62-g4-governance.js:155`（断言 `registerAutoApplied` 必抛）、`:237-238`（断言网关引用了清单且清单非空）、`test/domains/g3c-configuration-change-set.js:111`、`test/v63-q1-g3c-configuration-change-set-contract.js:30` 都断言的是"堵死"这个行为。**按裁定改判据，不是删断言**：改为断言 `registerAutoApplied` 成功登记一条 APPLIED 变更集且**不修改真相表**。

完成门 **TC64-HIGHRISK-DIRECT**（先红后绿，负向用例必须**从真实 IPC 发起**）：

- ① **先证明缺陷**：修复前，经真实 IPC 调 `rule:createConstraintRule`（带合法 admin 会话与有效令牌）必须失败于 `GOV_CHANGESET_REQUIRED`。
- ② 修复后同一调用成功，且 `constraint_rules` 真的多出该行。
- ③ 每类域各取一条（约束规则 / 表达式规则 / 字段分级 / 工业限值 / 账套系数）验证直改成功且**各留下一条 APPLIED 变更集快照**（`before_json`/`after_json` 与真相表实际前后值逐字段相等）。
- ④ **安全不回退**：不带令牌、令牌过期、非 admin 三种情形逐一断言仍被拒（这是解封最容易顺手弄丢的东西）。
- ⑤ `registerAutoApplied` **不得写真相表**：构造一次 before≠after 的调用，断言它只增变更集行、真相表一字未动。
- ⑥ 反例：把 `HIGH_RISK_DIRECT_MUTATION_CHANNELS` 填回任一通道，① 必须转红。

验证等级：**D**（鉴权与治理边界）；完整 `npm run verify` + `test:ui`。

---

### R4 · 变更集"半张表单覆盖整行"，静默清空未在表单里的列

**根因**：`page-config-changeset.js:196` 的 `_ccsCollectAfter` 只收表单上那几个字段 → 服务端 `normalizeAfter`（`configuration-change-set-service.ts:404`）对缺失项**填默认值** → `writeTruth` 整行 UPSERT。三处实测后果：

| 域 | 表单收集的字段 | 被静默覆盖的列 |
|---|---|---|
| `RULE`（表达式规则） | id / 名称 / 严重级 / 启用 | `expr_json` → `"{}"`（**表达式整条清空**）、`process_code` → `null` |
| `FIELD_CLASSIFICATION` | 字段码 / 分级 / 外发 / 白名单 | `field_category` → 一律 `process_metric`、`notes` → 清空 |
| `ECONOMIC_PRICE_BOOK` | 字段码 / 系数值 / 币种 | `coeff_type` → `per_unit_change`、`note` → 清空 |

**复核环节挡不住**：影响面摘要 `_ccsAfterSummary`（`:148`）只展示名称/严重级/启用，被清掉的列不在展示里——双人复核看到的是"只改了启用状态"。

**门为什么没抓到**：`test/v62-g4-governance.js:122-129` 直接调 service 并传**完整** after 对象，而唯一的真实生产者是那个只填 4 个字段的表单。夹具比现实更完整，属"反事实夹具"同族。

范围（**推荐路线：服务端合并语义 + 表单补全，两条都要**）：

1. **服务端**（根治）：`normalizeAfter` 的缺省填充语义改为**与真相表当前行合并**——未在 `after` 中出现的列保持原值，只有显式传入的列才覆盖。新建（真相表无该行）时才用默认值。理由：单靠改表单，下一个新增域又会重蹈覆辙；把不变量放在服务端，UI 传多传少都不会毁数据。
2. **表单**（可用性）：`RULE` 域补 `expr_json` 的结构化编辑入口与 `process_code` 下拉（**禁裸 JSON**，按共同契约二·3；可复用规则中心已有的表达式行编辑器）、`FIELD_CLASSIFICATION` 补 `field_category` 下拉与备注、`ECONOMIC_PRICE_BOOK` 补 `coeff_type` 下拉与备注。
3. **标签名不实**：变更集里的 `RULE` 域标签是「约束规则」（`page-config-changeset.js:16`），但它写的是 `expression_rules`（表达式约束），与规则中心的「约束规则」（`constraint_rules`）不是一张表。改为「表达式约束」。
4. **域清单与服务端能力对齐**：服务端已实现 `CONSTRAINT_RULE` 与 `GRAPH_REVISION` 两个域（`normalizeAfter`/`writeTruth`/`readTruth` 齐全），渲染层零引用。R3 解封后它们不再是死路，但**清单不一致本身要有明确结论**：要么补 UI，要么在服务端域清单处注明"不由变更集 UI 覆盖，走直改路径"。不得沉默。

完成门 **TC64-CCS-PARTIAL**（先红后绿）：

- ① **先证明缺陷**：预置一条 `expr_json` 非空、`process_code` 非空的表达式规则 → 用**渲染层表单实际产生的那个 4 字段 payload** 走 `addItem`→`submit`→`approve`→`apply` → 断言修复前 `expr_json` 变成 `"{}"`、`process_code` 变成 `null`。
- ② 修复后同一 payload 只改动启用状态，`expr_json` 与 `process_code` **逐字节不变**。
- ③ 分级域、账套域各一条同型断言。
- ④ 新建路径不受影响：真相表无该行时仍按默认值建行。
- ⑤ 反例：把合并语义改回"缺失即默认"，① 必须转红。

验证等级：**C**（写真相表，但不含迁移与鉴权改动）；`build` + 本门 + `test:v62-g4-governance` + 主回归。

---

### R5 · `sampled_at` 同列混存壁钟与 UTC 两种口径

**根因**：`src/services/file-adapters/shared.ts:36` 的 `normalizeTimestamp` 有两条出口——

- 无时区文本（`2026-08-13 10:00:00`）→ **本地壁钟** `2026-08-13T10:00:00`（无 `Z`）；
- `Date` 实例或带 `Z`/偏移的 ISO → **UTC** `formatUtcIso()` → `...Z`。

Excel 走 `cellDates: true`（`src/services/xlsx-parse-worker.ts:93`），日期格式单元格进 `excel-adapter.ts:105` 变 `Date`。**已实测**（本机 UTC+9）：同一个在 Excel 里显示为 `2026-08-13 10:00` 的值，日期单元格落库 `2026-08-13T01:00:00Z`，同列的文本单元格落库 `2026-08-13T10:00:00`——**同一列、同一时刻、两种表示、差一个本地时区偏移**（CST 下 8 小时）。

**为什么这是硬缺陷而不是风格问题**：`historian-import-service.ts:2500` 的注释明写"本地 ISO 同格式字符串比较安全"，并用 `toLocal()` 构造**无 Z** 的 SQL 范围边界。带 `Z` 的行因此要么落在窗口外（取不到），要么被偏移后的时间窗命中（**取到错值**）——查 01:00 返回的是实际发生在 10:00 的样本。同样影响 `cycle_features` 窗口取数（`:2719`）与 C1 血缘的"时刻全等"匹配。

范围：

1. **定一个口径并写进单一实现**。推荐**壁钟为准**（与既有 SQL 比较、`toLocal()` 边界构造和现场"DCS 导出不带时区"的现实一致，改动面最小）：`normalizeTimestamp` 收到 `Date` 时改用 `getFullYear()/getMonth()...` 取**本地字段**输出无 `Z` 形；收到带 `Z`/偏移的 ISO 时先换算到本地再输出无 `Z` 形。**口径必须写进函数头注释并由门钉住**——两条出口各写各的正是本缺陷的成因。
2. **禁止再出现第二种形状**：给 `normalizeTimestamp` 的返回加断言（或在门里对全部出口做属性测试），任何带 `Z`/偏移的返回值都判红。
3. **存量数据不回填**（共同契约与 §5 第 6 条：库里全是种子数据）。功能测试包里若已导入过 Excel 时序，**重导即可**；这一条要写进完成记录，不得含糊成"已兼容"。
4. 顺带核对 `lims-adapter.ts:278/286`、`mes-erp-adapter.ts:76`、`handover-batch-ingestion-service.ts:731` 四个调用方在口径统一后的行为，确认没有别处依赖 `Z` 后缀做判断。

完成门 **TC64-TS-CANON**（先红后绿）：

- ① **先证明缺陷**：构造一个 Excel（一列日期格式单元格、一列同值文本单元格）→ 导入 → 断言修复前两条 `sampled_at` **不相等**（这就是当前行为）。
- ② 修复后两条逐字节相等，且都无 `Z` 后缀。
- ③ `queryTemporal` 对经日期单元格导入的样本能取到正确值（修复前取不到或取到偏移 N 小时的样本，N=本地 UTC 偏移，门里按 `getTimezoneOffset()` 动态算，**不写死 8**）。
- ④ 属性断言：对一组覆盖全部输入形态的时间串，`normalizeTimestamp` 的返回全部匹配同一形状。
- ⑤ 反例：把 `Date` 分支改回 `formatUtcIso`，① 必须转红。

验证等级：**C**（数据口径，无迁移）；`build` + 本门 + `test:v63-q1-historian-outbound` + `test:v63-q1-g1-file-adapters` + `test:v63-q1-g2-lims-adapter` + 主回归。

---

### R6 · 数据目录搬迁：整目录搬 + 跨卷残留不回收

**两个独立缺陷，都在 `src/main/user-data-layout.ts`：**

1. **搬的是 userData 全部条目**（`:63` 的 `readdirSync(from)` 无过滤），包含 Chromium 运行期文件（`Cache`、`Network`、`Cookies`、`Local Storage\leveldb`、`GPUCache`、`lockfile`）。`:66` 的"同名跳过"规则只在**目标已存在同名项**时生效，而 A2 的典型场景是搬到一个**新空目录**，于是这些正被本进程持有句柄的文件全部进入 rename 路径。这正是 A2 完成记录里登记的未闭合边界①的**具体机理**。
2. **跨卷分支残留不回收**：`:36` 的 `cpSync` 复制到一半失败时，该条目没进 `moved` 数组，回滚循环（`:72`）不管它，**目标目录留下半份拷贝**，而错误文案却说"已回滚，`from` 保持原样"。用户重试时 `:66` 的 `existsSync(dst)` 为真 → **该条目被当成"已存在"跳过** → 本次搬迁报成功，但那份数据其实还留在旧目录。主库文件有 `data-location.ts:209`（`changeDataDir` 搬迁前的"目标已有主库"闸）与 `:147`（启动期"目标缺主库"闸）两道独立守卫兜底，`ml/` 与 `db-snapshots/` 一道都没有。

范围：

1. **改为显式白名单**：只搬应用自己的数据（主库、归档库、`ml/`、`db-snapshots/`、备份信任锚、日志目录），Chromium 缓存本就该在新位置重建。白名单常量与 `MAIN_DB_FILE_NAME` 同处 `user-data-layout.ts`（**唯一事实源**），新增需要随迁的数据目录时只改这一处。**A1-F 的旧目录搬迁与 A2 的数据目录变更共用该白名单**——两份各自演化的清单迟早分叉。
2. **失败路径清残留**：`moveEntry` 的 `cpSync` 分支失败时先 `rmSync(dst, {recursive:true, force:true})` 再抛；`moveDirectoryContents` 的 catch 里同样要清掉**当前失败条目**的目标侧残留，然后才回滚已搬项。清理失败时错误文案必须同时给出两个路径（现有 `rollbackFailed` 分支的写法是对的，扩展到本情形）。
3. **跳过项要能被调用方判别**：`skipped` 当前混合了"Electron 脚手架，正常"与"上次失败的残留，危险"两种语义。白名单化后 skipped 理应恒空，非空即异常——`changeDataDir` 应据此拒绝并说明，而不是当成正常返回值。

完成门 **TC64-MOVE-SAFETY**（先红后绿）：

- ① 白名单：源目录预置 `Cache/`、`GPUCache/`、`Cookies` 与主库、`ml/`、`db-snapshots/`，断言搬迁后目标只有后三类、前三类留在原地。
- ② 跨卷失败清残留：桩掉 `renameSync` 抛 `EXDEV`、`cpSync` 在第二个条目上抛错，断言目标目录**不含**该条目的任何残留，且源目录完整。
- ③ 重试语义：接 ② 之后再跑一次搬迁，断言该条目**真的被搬走**（修复前会被 skip 而静默漏搬）。
- ④ skipped 非空时 `changeDataDir` 必须拒绝并给出路径。
- ⑤ 反例：去掉残留清理，③ 必须转红。

验证等级：**C**（本地文件系统语义，不含鉴权与迁移）；`build` + 本门 + `test:v64-a2-data-location` + `test:v64-a1-product-identity`。

**仍不闭合的边界（不得由本项外推）**：A2 完成记录登记的"实机把库搬到 D 盘、重启后打开新位置"仍**必须由负责人在真机走一次**。本项把"运行期句柄导致必然失败"这个机理消掉，但不构成实机证据。

---

### R7 · 失败分支读错错误字段，真实原因被替换成无信息文案

**根因**：`ipcErr()` 产出的是 `errorMsg` / `errorCode` / `messageCode`（`src/main/ipc-result.ts:56`），**没有 `error` 字段**。四处失败分支读 `res.error`：

- `src/renderer/pages/page-audit-center.js:794`、`:825`
- `src/renderer/pages/page-config-changeset.js:25`（`_ccsErr` 读 `r.error || r.message`）
- `src/renderer/pages/page-process-graph.js:4569`

**与 R3 叠加**：字段分级被网关拦下时，真实原因"高风险配置修改必须通过配置变更集提交"被丢掉，用户只看到"保存失败"——与 §1 归纳的"反馈失真"完全同型。R3 解封后这条依然要修：任何后续失败（令牌过期、schema 不合法）同样会被吞成同一句无信息文案。

范围：四处统一改用 `gwApiErr(res, fallback)`（`ui-components.js:957`，已处理 `messageCode` 翻译与 `errorMsg` 回退）。**顺带核对**：`gwApiErr` 已覆盖 `res.error` 作为第二回退，所以改造不会让任何现存正确路径变差。

完成门 **TC64-ERRFIELD**：静态断言四处不再出现 `.error ||` 形式的裸取值；动态取其中一处，构造一次真实 `ipcErr`（如令牌过期），断言 toast 文案包含服务端给的原因而非 fallback。反例：改回 `res.error`，动态断言转红。

验证等级：**B**（渲染层）；`build` + `i18n:check` + `design:lint` + 本门。

---

## 5. 实施纪律（本轮特别强调）

1. **先红后绿**：B1～B4、D1、G1、Q1、X2 的完成门必须先跑出失败用例再修。当前有**七条**"必然失败"的现成红点——①设默认模型不带 token；②无单价云端 provider 发起分析（`C5_COST_PRICE_NOT_CONFIGURED`）；③按 `production` 追溯种子批次；④多页待办一键确认；⑤工艺一致性检查（7 个 alkylation 孤儿节点）；⑥两套规模基准键都缺失时推演仍按 1 计；⑦`field_dictionary` 30 行 `quantity_kind` 全为 `UNKNOWN`。别浪费它们。
2. **门要守能力不守实现**：新增断言不得硬编码算法名、函数行数或某处 CSS 像素值当令牌；改实现时若撞红，先判断是"能力没了"还是"令牌过时"。
3. **退出码单独落盘后回读**：任何形式的尾接命令（`; echo`、`&& echo`）都会掩盖门禁退出码。后台任务通知回报的 "exit code 0" **不可作为门禁结论**（V6.3 累计已 5 次踩此坑）。
4. **哈希/摘要类断言不得只验形状**：`assert.match(x, /^[a-f0-9]{64}$/)` 既不证明算的是这份数据，也不证明篡改会被拒。要么独立复算，要么补真篡改反例。
5. **不做完一项就跑完整门**：按共同契约第五节分级验证。B 级界面改动跑 build + i18n + design lint + 对应 UI 门；只有 D1 含迁移或发布收口才跑完整 `npm run verify`。
6. **开发阶段无生产数据**：库里全是种子数据，破坏性变更不必留存量兼容、回填或双验证过渡。若某条修复以"历史数据/已落库"为由降级，先复核这条前提是否真的不成立。
7. **保留工作区**：不清理、不覆盖其他执行者的无关差异；Git commit/push 由负责人自行处理。

---

## 6. 完成记录

按项追加：任务 ID、执行模型、文件所有权、实测门与退出码、四轴影响、是否新增迁移。

### A0 · V6.4 激活门与状态源切换（2026-08-07，Claude Opus 5）

- 文件所有权：`docs/CURRENT_BASELINE.md`、`AGENTS.md`、`CLAUDE.md`、`docs/V6.3/list.md`（归档头）、`docs/V6.4/list.md`、`scripts/docs-truth-check.js`。未改任何业务源码。
- 切线事实（切线时现读，不沿用排查期数值）：迁移 head `v83`（`src/main/migrations/registry.ts` 最高 `v083`）；Node `24.14.1`、npm `11.11.0`、Electron `43.2.0`，与机器标记一致。
- **顺带修掉一个路径写死的门**：`scripts/docs-truth-check.js` 中活跃战线的四轴/动态事实断言原按 `docs/V6.3/list.md` **单一路径**读取。切线后它会继续守着已归档的 V6.3，而真正在领项的 V6.4 清单无人看守——门守的是"活跃清单四轴齐备、不冒充现场/发布通过、不写死动态数字"这项**能力**，不是文件名。已改为从 `current-baseline:active-status` 解析（`validateV63DocsTruth` → `validateActiveLineDocsTruth`）。
- 新增三条自检反例（先证明门会红）：①`active-status` 标记缺失时响亮失败，不静默跳过；②把标记改指 `docs/V9.9/list.md` 后，四轴断言的报错前缀真的变成 `V9.9`，证明断言跟着标记走而非跟着文件名走；③"上一战线已归档"不接受自指句（活跃战线是 V6.3 时写"V6.3 已归档"必须被拒）。
- 实测门（退出码单独落盘后回读，未使用任何尾接命令）：`node scripts/docs-truth-check.js --self-test` exit 0；`node scripts/docs-truth-check.js` exit 0（切线**前**先跑一次确认泛化未改变对 V6.3 的守护，切线**后**再跑一次）；`node scripts/doc-link-check.js` exit 0，活跃范围零断链；`git diff --check` 对本次改动的 5 个文件 exit 0。
- 独立复算：另起脚本从机器标记解析活跃清单并复验四轴锁定，输出 `docs/V6.4/list.md` / 四轴齐全 / 现场轴 `NO_FIELD_CONCLUSION` / 发布轴 No-Go / 上一战线归档句存在——不依赖门自己的报告。
- 四轴影响：仅闭合 A0 的仓库实现/测试轴。运行时可达、现场验收、发布批准**均不变**（现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go）。本项无新增迁移。
- 边界：`git diff --check` 全仓库为 exit 2，来源是负责人自己对 `docs/V6.0/60天上线手册_v1.md` 的既有修改（行尾空白），按"保留工作区改动"纪律**未处理**。未执行 Git commit/push。

### B1 · 默认模型设置链路修复与 `IpcResult` 误判收口（2026-08-07，Claude Opus 5）

- 文件所有权：`src/main/preload.ts`、`src/main/ipc/model.ts`、`src/renderer/pages/page-model-config.js`、`src/renderer/pages/page-prompt-center.js`、`src/renderer/pages/page-rules-center.js`、`src/renderer/locales/en.js`、`scripts/preload-stepup-token-gate.js`（新）、`test/v64-b1-model-default.js`（新）、`package.json`（仅接链 4 行）。无新增迁移。
- **全库排查查出的不止投诉的这一处**：新建的 `scripts/preload-stepup-token-gate.js` 把「策略表声明需要 step-up × preload 是否透传 token」做成交叉普查，实测红点 **3 个**——`model:setDefaultProvider`、`prompt:activateVersion`、`rule:saveExpressionRule`。即「激活 Prompt 版本」和「保存/启停表达式约束」此前同样是 **100% 失败**，与被投诉的设默认模型是同一个缺陷的三个实例。preload 里那句"list/save 免 token"的注释与策略表、handler 三方矛盾，已一并更正。
- **门自身先出过误报，已就地做实**：首版按 `capabilityToken` 这个名字识别，对 11 条报红，逐行核对后发现 8 条是仓库既有的合规写法（`token?: string` 简称、以及把 token 放进单个对象入参类型里随对象转发）。判据已改为守能力——"有含 token 的形参就必须传给 invoke；没有独立 token 形参但入参类型带 `capabilityToken` 就必须整体转发"，并把这三种真实写法写成自检夹具，防止再退回按名字认。
- 渲染层误判：`page-model-config.js` 用 `ok === false` 判失败，而失败时拿到的是 `IpcResult` 对象，对象恒不等于 `false` → 必落成功分支。已统一为 `_mcFailed()`（兼容 IpcResult 失败对象 / 裸 `false` / `null`），同页 `deleteProvider` 同款一并修。**全库普查 `=== false` 共 18 处，逐条核对后确认其余 16 处都是对业务数据字段的合法判断**（如 `enabled === false`、`available === false`），不是 IpcResult 误判，未做无谓改动。
- 契约统一：`model:setDefaultProvider` / `model:deleteProvider` 原本"成功返回裸布尔、失败返回 `IpcResult`"的混合契约，已统一为成功 `ipcOk(true)`、业务性拒绝 `ipcErr` + 具体原因码（`PROVIDER_NOT_ACTIVATABLE` / `PROVIDER_NOT_DELETABLE`），渲染层不再需要猜返回形态。
- 补齐缺失审计：`IPC_POLICIES` 早已为该通道声明 `audit='MODEL_PROVIDER_ACTIVATED'`，但**全仓库该动作码只出现在策略表那一行，成功路径从未写过审计**。已在成功分支补写。
- **先红后绿（两条独立证据）**：①静态门在修复前 exit 1、报出上述 3 个通道，修复后 exit 0（34 个已暴露 step-up 通道全部透传）。②动态门 `test/v64-b1-model-default.js` 走真实 Electron 窗口 → renderer → preload → IPC → service：把编译产物 `dist/main/preload.js` 的桥接**回退成修复前形态**后重跑，实测 **7/11**，失败项正是"新 provider 成为默认""只剩一个默认""写入激活审计"；还原后 **11/11**。红点日志已落盘。
- 动态门覆盖：不带 token 必返回 `CAPABILITY_REQUIRED` 且默认模型不得变化；显式断言"失败对象 `!== false`"——这条锁住的正是假成功的成因本身，任何回退到 `=== false` 判据的改动都会重新触发；用户取消二次验证时不得出现「已设为默认」；正例走完二次验证后新旧 `is_default` 正确翻转且全局只剩一个默认；`MODEL_PROVIDER_ACTIVATED` 与 `capability_rejected` 两条审计都要落库；`pageErrors=[]`。
- 门已接进链（不是只加脚本）：`test:v64-b1-preload-stepup` 接入 `verify:body`（紧邻 `ipc-new-handler-gate`），`test:v64-b1-model-default` 接入 `test:quality-gates` 尾部。`package.json` 只改 4 行，未重排格式。
- 实测门（退出码单独落盘后回读，无尾接命令）：`npm run build` exit 0；`test:v64-b1-preload-stepup` exit 0（含自检）；`test/v64-b1-model-default.js` exit 0（11/11）；`npm run ipc:contract` exit 0（renderer 577/919、preload 577、handlers 715、preload-only 0）；`node scripts/ipc-new-handler-gate.js` exit 0；`npm run i18n:check` exit 0（新增 8 条英文词条后）；`node scripts/design-lint.js` exit 0；`node scripts/inline-handler-census.js` exit 0；受影响测试域 `page-auth-safety`、`service-authorization-ipc`、`expression-scaleup-parsing` 均 exit 0。
- 四轴影响：闭合 B1 的仓库实现/测试轴，并因动态门是真实窗口旅程，同时给出该链路的**运行时可达**证据。现场验收与发布批准**不变**（`NO_FIELD_CONCLUSION` / No-Go）。
- 边界：本项只证明"带 token 能切换成功"，**未**验证多用户并发切换、也未验证 token TTL 到期后的重试路径；`prompt:activateVersion` 与 `rule:saveExpressionRule` 两条同型缺陷已修复且被静态门覆盖，但**尚无各自的动态旅程门**，将随 D2/U 系列补。未执行 Git commit/push。

### B2 · Token 计价整维删除 + 失败原因如实回传（2026-08-07，Claude Opus 5）

- 文件所有权：`src/services/outbound/c5-outbound-gate.ts`、`src/services/outbound/context-envelope.ts`、`src/services/external-model-call-service.ts`、`src/services/model-config-service.ts`、`src/repositories/outbound-security-repository.ts`、`src/renderer/pages/page-model-config.js`、`src/renderer/app.js`、`src/renderer/locales/en.js`、`src/main/migrations/v084.ts`（新）、`src/main/migrations/registry.ts`、`src/main/db-migrations.ts`、`scripts/docs-truth-check.js`、`test/v64-b2-cost-dimension-removal.js`（新）、`test/v62-c5-outbound.js`、`test/v61-m8-outbound-envelope.js`、`package.json`（接链 2 行）。
- **新增迁移 `v84`**：`ALTER TABLE outbound_security_audits DROP COLUMN payload_cost_estimate`。迁移 head `v83 → v84`，`docs/CURRENT_BASELINE.md` 机器标记与事实表同步更新。迁移内含双向断言——删不掉要响亮失败，且 `payload_token_estimate` **必须仍在**（写错表名/列名时不许静默"成功"）。
- 删除范围：C5 门的计价入参与 `cost_estimate`/`cost_per_kilo_token`/`max_cost`/`cost_status` 四个报告字段、`C5_COST_PRICE_NOT_CONFIGURED` 与 `C5_COST_LIMIT_EXCEEDED` 两个阻断码；信封的 `costPerKiloToken`/`costEstimate`；两个 service 的计价配置字段；审计仓储的写入参数与列；模型配置中心的两个价格输入框。
- 保留范围（已由门锁住）：`payload_token_estimate`、token/字节预算、DP 次数预算、脱敏与密级。**删的是"把 token 折算成钱当门"，不是"token 计量"。**
- 失败原因如实回传：多模型聚合失败时把逐模型 `errorMessage` 去重后按 provider 列出，固定文案退化为兜底。**这是独立缺陷**——成本门已删，但这层仍会吞掉下一个阻断码。
- 原因码人语化：`app.js` 新增 `_blockReasonGuidance()`，按 `error_message` 中出现的阻断码给人语说明与修复入口；匹配不到时**不假装认识**，退回通用指引并指向审计中心原始记录。原来的四条固定指引在实机上一条都没命中真实原因。
- **先红后绿**：`test/v64-b2-cost-dimension-removal.js` 修复前实测 **5/12**（主链路被 `C5_COST_PRICE_NOT_CONFIGURED` 拦下、报告仍带成本字段、六个承载文件仍含计价符号、审计表仍有该列），修复后 **12/12**。红点日志已落盘。
- **顺带修掉事实源的一个盲区**：`docs-truth-check.js` 的列提取只认 `CREATE TABLE` 与 `ALTER … ADD COLUMN`，**不认 `DROP COLUMN`**——迁移删掉的列会永远留在"DDL 事实源"里，架构书继续断言它照样过门，而按它写 SQL 会运行时 `no such column`（与本门当初为之而建的 BUG-1 同型）。已补 DROP 处理，并**必须剔除 `VNN_REVERSE_SQL` 回滚区**：那里的 DROP 删的正是该版本刚加、head 上真实存在的列，首版没剔就一次误删了列。补了三条自检反例（DROP 生效、不误删同表其它列、跨文件先 DROP 后 ADD 仍生效、回滚区 DROP 不得被当真）。DDL 事实源列数 **2202 → 2201**，差值恰为本次删除的一列，可逐条指认。
- **本轮自己制造并修掉的一个真实回归**：按行删除 `payload_cost_estimate` 时，INSERT 列清单那一行同时含 `desens_field_map_json, payload_hash, payload_token_estimate`，整行删除把三列一并删掉，导致外发审批单无法创建、`test:v63-s6-outbound-gate` 由绿转红。用 `git stash` 做改前/改后对照确认是本轮引入而非既有红点，已补回三列并同步调整 VALUES 占位符。**教训：删列不能按行删，要看那一行上还挂着谁。**
- 守旧实现的断言已跟着能力走（不是改宽）：`v62-c5-outbound` 原断言 `cost_status==='CONFIGURED'` 与"未配价格必须被拦下"，现反转为"必须放行 + 不得再出现成本类阻断码"，并**同时新增 token/字节预算仍会拦的正例**，防止把护栏一起拆掉；`v61-m8` 报告字段清单去掉 `costEstimate` 并改为断言其不存在。
- 实测门（退出码单独落盘后回读，无尾接命令）：`npm run build` exit 0；`test/v64-b2-cost-dimension-removal.js` exit 0（12/12）；`npm run test:v62-c5-outbound` exit 0；`npm run test:v61-m8-outbound-envelope` exit 0；`npm run test:v63-s6-outbound-gate` exit 0（改前基线对照亦 exit 0）；`npm run ipc:contract` exit 0；`npm run i18n:check` exit 0；`node scripts/design-lint.js` exit 0；`node scripts/docs-truth-check.js --self-test` 与正式运行均 exit 0；`node scripts/doc-link-check.js` exit 0。
- 门已接链：`test:v64-b2-cost-removal` 接入 `test:quality-gates`。
- 四轴影响：闭合 B2 的仓库实现/测试轴。**运行时可达未闭合**——尚未在真实窗口里跑通"无价格云端 provider 发起分析并成功落 `external_call_audits` 新行"，该项需真实模型端点，留待现场。现场验收与发布批准不变（`NO_FIELD_CONCLUSION` / No-Go）。
- 边界：本项含新增迁移，按规格应走 D 级完整 `npm run verify`；**本轮尚未取得完整门 exit 0**，故不得据此宣称完整门通过。完整门将在本战线若干项收口后集中执行一次。未执行 Git commit/push。

### B3 · 批次谱系种类枚举收口与批次选择器（2026-08-07，Claude Opus 5）

- 文件所有权：`src/main/migrations/v085.ts`（新）、`src/main/migrations/registry.ts`、`src/main/db-migrations.ts`、`src/main/db-seeds-demo.ts`、`src/main/ipc/trace.ts`、`src/main/preload.ts`、`src/services/batch-trace-service.ts`、`src/renderer/pages/page-case-review.js`、`src/renderer/locales/en.js`、`src/main/migrations/v084.ts`（修老库路径）、`test/v64-b3-genealogy.js`（新）、`test/domains/migration-reliability.js`（登记 v84/v85 迁移包产物）、`docs/CURRENT_BASELINE.md`、`package.json`（接链 2 行）。
- 根因（与登记一致，已在源码核实）：`batch_genealogy` 的两个 kind 列是裸 TEXT 无约束，种子按 `raw/batch` 写、遍历按 `material/production/product` 读，两套词汇长期并存互不知情——种子确实落了两条边，界面上却永远追溯不到。这不是显示问题，是**枚举没有唯一事实源**。
- **新增迁移 `v85`**：存量 `raw→material`、`batch→production` **归一**（不是丢弃），并用建表重建法给两个 kind 列补 CHECK。迁移 head `v84 → v85`。遇到既非旧词汇也非新词汇的 kind 时**整包回滚并报错**（静默丢血缘行比迁移失败危险得多）；行数核对用「归一去重后的期望值」而不是原始行数，否则合法去重会被误判成数据丢失。
- 约束落在**数据库层**而不是只在 service：种子、行业包、迁移脚本都能绕过 `normalizeKind` 直接写库，只守 service 等于没守。
- 批次选择器：新增只读 `trace:listBatchCodes`（经 `parseIpcInput` + zod 枚举校验），候选取「谱系表已成边的码」∪「业务表已有但尚未成边的码」（原料取 `task_raw_materials`、生产取 `analysis_tasks.linked_batch_code`），未成边的在界面上标注「未成边」。**不这样做则新库里选择器恒空，「回填任务批次边」也就无从下手。** 案例复盘页的手输框已换成 `<select>`，换种类时清掉界面上已看不见的旧选中值。
- **先红后绿**：`git stash` 摘掉本轮源码改动后重新 build，`test/v64-b3-genealogy.js` 实测 **0/15**（含"向上追溯应含 material:RM-DEMO-FCC-20260704，实际只有自身节点"这条直指问题 6 的红点）；恢复后 **15/15**。
- **修掉 B2 遗留的两处老库升级回归**（B2 当轮未跑主回归，故当时没暴露）：① `v84` 在 `outbound_security_audits` 缺席时抛错，而该表由 `legacy-baseline` 建、只对 version=0 的库跑，停在 v1/v2 的历史 fixture 根本没有它——纯删列包缺表即无事可做，改为跳过（成例 v47）；② 迁移可靠性门的 `LATEST_PACK_ARTIFACTS` 未登记 v84，且删列包的产物是「该列不存在」，沿用其它包「查到即通过」的写法会把它判成永远失败，故 v84 的 check 用 `NOT EXISTS`。
- **`ALTER TABLE … RENAME` 会重解析整个 schema**：老库升级链里 `trg_production_evidence_v2_insert_contract` 引用了该库不存在的 `analysis_tasks` 列（既有历史不一致，非本包制造），重解析时炸出与本迁移毫无关系的报错。已按 SQLite 官方 12 步法用 `PRAGMA legacy_alter_table` 包住 RENAME 并在 `finally` 里关回去。已单独实验证明该 pragma 在事务内同样有效。
- 实测门（退出码单独落盘后回读，无尾接命令）：`npm run build` exit 0；`test/v64-b3-genealogy.js` exit 0（15/15，改前对照 0/15）；**主回归 `test/run-tests.js` exit 0（1223 通过 / 0 失败 / 33 跳过，共 1256）**；`npm run test:v63-q1-seed-lineage-demo` exit 0；`npm run test:v57-s2d2-access` exit 0；`npm run test:v64-b1-model-default`、`test:v64-b2-cost-removal` 均 exit 0（确认未回退）；`node scripts/ipc-new-handler-gate.js` exit 0（新 channel 首版因未过 `parseIpcInput` 被该门拦下，已按门要求补齐）；`npm run ipc:contract` exit 0；`npm run i18n:check` exit 0（新增 7 条词条，同时摘掉 3 条已无用的手输文案）；`npm run design:lint` exit 0；`node scripts/docs-truth-check.js` exit 0。
- 门已接链：`test:v64-b3-genealogy` 接入 `test:quality-gates`。
- 四轴影响：闭合 B3 的仓库实现/测试轴。**运行时可达未闭合**——追溯逻辑与候选查询已由真实库证明，但"在真实窗口里选批次并看到图"尚未跑动态旅程门，留待 U 系列 UI 门一并覆盖。现场验收与发布批准不变（`NO_FIELD_CONCLUSION` / No-Go）。
- 边界：本项含新增迁移，按规格应走 D 级完整 `npm run verify`；本轮已取得**主回归 exit 0**，但完整 `verify` 仍未跑，不得据此宣称完整门通过。未执行 Git commit/push。

### B4 · 汇聚中心按筛选真批量确认（2026-08-07，Claude Opus 5）

- 文件所有权：`src/services/attention-query-service.ts`、`src/main/ipc/dashboard.ts`、`src/main/preload.ts`、`src/renderer/pages/page-attention-center.js`、`src/renderer/locales/en.js`、`test/v64-b4-attention-bulk.js`（新）、`package.json`（接链 2 行）。
- 根因（源码核实）：`_attnBulkHandleCurrent()` 只遍历渲染层缓存 `_attnCache.findings`，那是**当前一页**（默认 limit 20），提示却写"当前筛选"。待办超过一页时按几次都降不到 0；且逐条 `setAck` 的返回值从不检查，失败被吞掉，提示仍按目标条数报"已确认 N 条"。
- 新增 `attention:bulkAck`：范围判定搬到服务端，用与列表**同一个 `CANDIDATE_CTE`** 选候选——范围一致由构造保证，而不是两处各写一遍筛选逻辑。接口**不接受渲染层传来的 findingKey 清单**，否则等于仍由渲染层决定"当前筛选"是什么。入参经 `parseIpcInput` + zod `.strict()` 校验。
- 权限未放宽：逐条走与单条路径同等的 `assertEntityAccess('recommendation', id, 'write')`，无权的**跳过并如实计数**（`denied` + `deniedFindingKeys`），不静默吞、也不因一条无权就整批失败。写入在单事务内完成，不留"确认了一半"的中间态——那种中间态在界面上与"按钮没反应"无法区分，正是本项要根治的现象。
- 归属服务端权威：`ack_user_id/ack_user_name` 由主进程会话取，不信渲染层自报（与既有单条路径一致）。
- 界面：主按钮改走服务端全集并显示服务端真实待确认总数；新增次要操作「仅确认本页」（保留是因为"先处理眼前这批"是真实需求，但它必须自报是本页）；每行新增「确认该任务全部」，范围仍由服务端裁定为「当前筛选 ∩ 该任务」。失败与无权限如实分开回报，不再混进"已确认"。
- **登记的一个子项经源码核实后不成立，已如实剔除**：登记要求"自动确认已归档/已关闭任务下的发现"，理由是陈年归档任务的残留会让徽标降不到 0。但 `CANDIDATE_CTE` 本就带 `t.is_archived = 0`，徽标口径（`counts.total`）从来不含归档任务的发现——给它们写 ack 行没有任何可观察效果，只会凭空产生一批没人看的数据。**这是命题不成立，不是工作量取舍**；该性质已由门的第 ③ 条锁住，防止日后有人把 `is_archived` 条件删掉。
- **先红后绿**：`git stash` 摘掉本轮源码改动后重新 build，`test/v64-b4-attention-bulk.js` 实测 **3/8**（`bulkAckAttention` 不存在、47 条待办一条 ack 也没落、主按钮仍遍历本页缓存）；恢复后 **8/8**。夹具刻意造 47 条待办（> 一页 20 条），并单列一条"待办确实超过一页"的前置断言——否则日后有人把 limit 调大，这个门会在毫不知情的情况下退化成测不出旧缺陷。
- 实测门（退出码单独落盘后回读，无尾接命令）：`npm run build` exit 0；`test/v64-b4-attention-bulk.js` exit 0（8/8，改前对照 3/8）；**主回归 `test/run-tests.js` exit 0（1223/0/33，共 1256）**；`node scripts/ipc-new-handler-gate.js` exit 0（717 channel）；`npm run ipc:contract` exit 0；`npm run i18n:check` exit 0（新增 9 条词条）；`npm run design:lint` exit 0。
- 门已接链：`test:v64-b4-attention-bulk` 接入 `test:quality-gates`。
- 四轴影响：闭合 B4 的仓库实现/测试轴。**运行时可达未闭合**——批量语义与 ACL 已由真实库证明，但"在真实窗口里点主按钮并看到徽标归零"尚未跑动态旅程门，留待 U 系列一并覆盖。现场验收与发布批准不变（`NO_FIELD_CONCLUSION` / No-Go）。
- 边界：无新增迁移，按共同契约走 C 级验证。完整 `npm run verify` 本轮仍未跑，不据此宣称完整门通过。未执行 Git commit/push。

### D1 · 权威证据快照：从零到一打通（2026-08-07，Claude Opus 5）

- 文件所有权：`src/services/evidence-snapshot-autopublish.ts`（新）、`src/services/production-batch-task-service.ts`、`src/main/ipc/task.ts`、`src/main/ipc/access-scope.ts`、`src/main/preload.ts`、`src/renderer/pages/page-process-graph.js`、`src/renderer/pages/page-settings.js`、`src/renderer/locales/en.js`、`scripts/r2-preload-classifications.json`、`test/v64-d1-evidence-reach.js`（新）、`package.json`（接链 2 行）。
- **根因不止一层，逐层都在源码里核实过**：
  1. 全仓库**没有任何路径注册过四个根锚**（GRAPH_REVISION / FIELD_SEMANTIC_SET / UNIT_SET / CONSTRAINT_SET）——只有引用方。而 `validateExplicitAnchorsV2` 要求显式给出四个 ACTIVE uid 且服务绝不自己 resolveCurrent。所以权威快照不是"没人去生成"，是**任何路径都生成不出来**。
  2. `governanceService.grantAccess()` **全仓库零调用者**，而 `assertResourceAccess()` 有十余处调用者且一律 fail-closed、没有 admin 旁路。也就是说凡走业务职责校验的能力（权威快照、决策候选流水线、配置变更集、模型验证）对**所有用户**永久不可达。这是与 V6.2 语义身份层同类的**死层**。
  3. `production_batches` 为 0、六步流水线从未走到批次组装并确认，快照没有素材。
- **裁定的落点做了一处必要的修正，理由是契约不成立而非工作量**：裁定要求"在批次确认事务内自动生成"。但 `collectAuthoritativeSnapshotFactsV2` 第一步就按 `task_id` 找任务，找不到直接 `C1_TASK_NOT_FOUND`；它还要求任务有冻结证据窗、至少一条可冻结事实值、以及对应的血缘消费记录。而受控路径 `task:createFromProductionBatch` 的前置条件恰恰是"批次已 confirmed"——批次确认那一刻任务必然还不存在。硬按字面放进批次确认事务并 fail-closed，结果是**任何批次都确认不了**，那不是收紧而是把功能关掉。故落点取"全部前置事实齐备的最早时刻"：`productionBatchTaskService.create()` 的**同一个事务**，紧跟事实灌入与血缘登记之后。**裁定的意图完整保留**——不给手动按钮、fail-closed、不存在"已确认但没冻结"的中间态（任务一旦落库其权威快照必然同事务落库，否则整包回滚）。
- 新增 `evidence-snapshot-autopublish.ts`：同事务内先 `ensureCurrentAnchors()` 登记/顶替四个根锚，再把四个 uid **显式钉给**快照服务（解析由调用方负责、校验由快照服务负责，这是原设计本来的分工）。BLOCKED 一律抛错回滚，原因码与人语原因一并带出。
- 时区不猜本机：优先取 `plant_calendars.timezone`，取不到回退 UTC 并把 `timezone_source` 如实写进审计。本机时区是"这台电脑在哪"，与"这批料在哪产的"无关，拿它填 `evidence_timezone` 等于伪造现场事实。
- 补上业务职责授权的**写入路径**：`governance:grantDuty` / `governance:listDuties` / `governance:revokeDuty` 三个具名 admin IPC（入参经 `parseIpcInput` + zod `.strict()`，作用域由主进程按真实业务关系反查、不接受渲染层自报），并在用户管理的授权抽屉里加"业务职责授权"分区（生产批次走选择器，不是手输）。**不加 admin 旁路、不改授权语义**，职责分离（不得自授复核/批准/验证/激活）仍由服务端把守。契约门 `ipc:contract` 一开始就以 `UNCLASSIFIED_PRELOAD_EXPOSURE` 拦下了只有桥接没有消费者的版本——正是它逼出了这个界面入口，否则又是一个新的死层。
- 空态给出路：工艺组态的快照下拉空态从一句"没有可用快照"改为说明**它是怎么产生的**（导入流水线 → 确认生产批次 → 由该批次建任务时自动冻结，不需要手动创建）并给「前往导入流水线」按钮。原文案与"功能坏了"无法区分。
- 修正 `scripts/r2-preload-classifications.json` 中 `productionEvidence.snapshot` 的**理由**：原写"无渲染层消费者"，实际理由是"由主进程在建任务事务内调用；给渲染层开发布入口等于把 D1 刚删掉的手动可跳过步骤放回来"。登记与实现不再互相矛盾。
- **先红后绿是逐层被逼出来的**，红点日志已落盘：先 2/9（批次确认缺 `batch_material_links` 关联）→ 3/9（快照被 `GOV_ACCESS_DENIED` 挡住，暴露死层）→ 补授权路径后 **10/10**。门全程只调真实服务，`production_evidence_snapshots` 一行都不直插。
- 门覆盖：起点空库、六步链走到装配确认、业务职责可被授予、建任务回报快照 id、快照落库且是 v2/VALID、四个根锚均为 ACTIVE、**工艺组态的下拉查询能查到它**（可达性而非只是落库）、自动发布写审计、幂等不重复发布、以及"快照被阻断时任务行数不变"的 fail-closed 反例。
- 实测门（退出码单独落盘后回读，无尾接命令）：`npm run build` exit 0；`test/v64-d1-evidence-reach.js` exit 0（10/10）；`npm run ipc:contract` exit 0（renderer 582/926、preload 582、handlers 720、preload-only 0）；`node scripts/ipc-new-handler-gate.js` exit 0（720 channel）；`npm run i18n:check` exit 0（新增 18 条词条）；`npm run design:lint` exit 0；`node scripts/inline-handler-census.js` exit 0。
- 门已接链：`test:v64-d1-evidence-reach` 接入 `test:quality-gates`。
- 四轴影响：闭合 D1 的仓库实现/测试轴，并因门全程走真实服务链，同时给出该链路的**运行时可达**证据（服务层，不含真实窗口点击）。现场验收与发布批准不变（`NO_FIELD_CONCLUSION` / No-Go）。
- 边界与如实记录的限制：①**多样本窗口下权威快照结构上不可得**——`fillTaskFromWindowStats` 把窗口**均值**写成任务事实，而血缘校验要求逐条血缘的值/单位/时刻与任务事实完全相等，只有单样本窗口才自然成立。这不是本项引入的，但由本项首次暴露，需要"聚合事实自带血缘"才能根治，已作为新开放项登记（见 §7）。②本项未新增迁移。③完整 `npm run verify` 待全战线收口后集中执行。未执行 Git commit / push。

### Q1 · 放大推演跨装置字段关联口径（2026-08-07，Claude Opus 5）

- 文件所有权：`src/services/scaleup-service.ts`、`src/services/scaleup-field-mapping-service.ts`（新）、`src/main/migrations/v090.ts`（新）、`src/main/migrations/registry.ts`、`src/main/db-migrations.ts`、`src/main/ipc-capabilities.ts`、`src/main/ipc/scaleup.ts`、`src/main/preload.ts`、`src/renderer/pages/page-scaleup-center.js`、`src/renderer/pages/page-ml-monitor.js`（一行根因修复，见末条）、`src/renderer/locales/en.js`、`test/v64-q1-scaleup-scope.js`（新）、`test/domains/expression-scaleup-parsing.js`、`test/domains/migration-reliability.js`、`package.json`（接链 2 行）。
- **新增迁移 `v90`**：`scaleup_runs` 补 `cross_scope_json` / `cross_scope_hash`。迁移 head `v89 → v90`，`docs/CURRENT_BASELINE.md` 机器标记与事实表同步；`test/domains/migration-reliability.js` 的 `LATEST_PACK_ARTIFACTS` 已登记 v90 产物。**两列分开存放是有意的**——摘要与正文同在一个 JSON 字符串里时，改正文的人顺手改摘要不需要多写一行代码；分列后"改了正文没改摘要"会被校验直接抓住，这正是完成门 ① 的反例。历史行不回填：给旧 run 补一份事后算出来的披露就是伪造当时的结论，两列为空即表示"该次推演在本能力落地之前执行"，读方如实显示。
- **C 剔除理由复述（负责人裁定，理由是命题自相矛盾而非排期）**：不实现"用 `to` 级自己的模型做预测"。放大推演存在的前提就是 `to` 级还没有数据、还没建成，才需要从 `from` 级外推；若 `to` 级已有足够数据训出模型，用户直接做常规预测即可，根本不需要这个功能。`to` 级在本功能里的正确角色是提供**可行性边界**，不是提供模型——这一点已写进 `ScaleupCrossScope.to_process_participated_in_computation`（恒 `false`）的注释与运行时披露。
- **A（如实披露）**：`runScaleup` 新增 `buildCrossProcessScope()`，两级 `process_code` 不一致时向 `warnings` 写显式警示，并把作用域、"`to` 级工艺未参与任何数值计算"、"未做字段映射的字段数"、"建议未经确认不参与计算"逐句落成 `disclosure[]`。整块披露经 `semanticHashRef('scaleup-cross-process-scope', …)` 得内容哈希，正文入 `cross_scope_json`、摘要入 `cross_scope_hash`，并把该摘要一并写进运行清单的 `inputSnapshot`（清单的 `input_snapshot_sha256` 给它一个独立于 `scaleup_runs` 行的锚）。可行性报告新增第 ⑨ 段，且**取 run 上固化的那一份并校验，不在报告里重算**——报告重算等于允许"报告说的"和"当时记的"不一致；校验不通过时如实写进限制条款并改口结论。
- **B（级别间字段映射）**：新服务 `scaleup-field-mapping-service.ts` 落在 v89 的表上。**自动建议用到 `field_dictionary` 的哪几列、为什么这样判"同量"**——硬条件四项：`quantity_kind`（两侧都不能是 `UNKNOWN`，D3 显式保留的 4 个字段因此一条建议都不会给，对它们建议就是在猜）、`value_semantics`（在线瞬时值与化验结果即使量类相同也不是同一个量）、`basis_mass_or_molar`（质量分数与摩尔分数数值不可互换）、`basis_actual_or_standard` + 参比温压（20℃ 密度与 0℃ 密度是两个口径）。`canonical_unit` **不作硬条件但不同即标注"须人工确认换算"**——同量不同单位是正常的，而静默换算与静默自动绑定是同一类错误。`medium` / `phase` / `decision_role` / `instrument_role` 与字段码/名称的词元重合度只用于**在多个合格候选间排序**，不单独构成同量条件。最高分**并列时一条都不写**并登记为"候选歧义"：从并列候选里挑一个就是替用户断言了一件它没证据的事。
- **B 的红线（禁止静默自动绑定）在三处同时把住**：DDL（`CHECK (mapping_status <> 'CONFIRMED' OR (confirmed_by_user_id IS NOT NULL AND confirmed_at IS NOT NULL))`，一条裸 UPDATE 伪造不出"人工确认"）、服务层（`resolveConfirmedMappings()` 只取 CONFIRMED，`SUGGESTED` 一条不返回）、门（"仅有 SUGGESTED 时推演仍标为无映射"单列一条断言）。`REJECTED` 保留行用于抑制重复建议，重跑建议 `inserted=0`。
- **C′（`to` 级可行性边界）**：`assessToLevelFeasibility()` 只对**已确认映射**后的 to 级字段判定，三类边界——字段范围（`field_dictionary.safe_range_min/max` + `constraint_type` 硬/软）、物理极值（`industrial_limits`）、表达式约束与设备能力（**直接复用既有的 `assessExpressionRisk` / `assessEquipmentRisk`，只把工艺换成 to 级、值换成映射后的值**；不另写一套判据——两套判据迟早给出不同结论）。任一 critical 即 `INFEASIBLE`。**两级规范单位不同的字段一律不判**并如实登记未判定原因：本系统不自动换算，拿原值去比 to 级边界会给出错误结论，不判不等于"没问题"。
- **一并修（规模基准键统一）**：`scaleBasis()` 取不到值时不再 warn+按 1 计，而由 `runScaleup` 用 `scaleBasisMissingError()` **响亮拒绝**并点名该填哪个键；旧键 `reactor_volume_l` 的识别保留（门里单列一条断言防止收紧顺手打掉兼容分支）。三级档案编辑弹窗把四个键的单位标进 label（m³ / t/h / 无量纲 / kg），并在"容积与处理量都空"时当场拒绝保存——服务层同样会拒，UI 只是把话说在用户还看着表单的时候。
- **先红后绿（同一份门，改动前后各跑一次）**：把编译产物 `dist/services/scaleup-service.js` 回退成修复前形态（基准缺失只 warn 按 1 计、不构造/不落库/不返回跨装置披露）后实测 **5/18、exit 1**；④ 的红点原文为 `基准缺失必须被拒，实际 ok=true（scale_ratio=null）——按 1 倍静默估算等于"没放大也照算"`；①②③ 的红点为 `返回体必须带 cross_scope` / `Cannot read properties of null (reading 'field_mapping')` 等能力缺失。还原后 **18/18、exit 0**。红点日志已落盘。
- **门自身首轮出过一次误判，已就地做实**：断言曾写成"任何映射行都不许指向 to 级液位字段"，而 from 级本来就有 `LEVEL` 量类的 `t101_interface_level`，它映到 to 级液位是**正确**的同量建议。判据已改为守"两侧量类必须相同"这项能力（逐行比对字典量类），而不是"某个 to 字段一次都不许出现"这个形状。
- **顺带修掉一条守实现不守能力的存量断言**：`test/domains/expression-scaleup-parsing.js` 的 `SMT4-1` 写死 `Object.keys(report.sections).length === 8`，新增一个正当章节即转红（本轮主回归就是这么红的）。它要守的是"必备章节一个都不能少"，不是"总数恰好是 8"，已改为必备集合的包含判定（少一个仍会红）并把新章节纳入必备集合。
- **另修一条与 Q1 无关、但在本轮工作区里已经红着的门**：`ml.readinessGet` 被 `scripts/r2-preload-classification-gate.js` 判为"无渲染层消费者的 preload-only 暴露"。根因是 U3 为可测性加的间接层写成了**取函数引用**（`window._mlReadinessGetFn || window.api.ml.readinessGet`），而 `ipc-contract-check` 只把 `window.api.x.y(...)` 这种**调用表达式**算作消费者。修法是把兜底分支写成真实调用（行为完全不变），**不是**把台账 `expectedPreloadOnlyCount` 从 0 调到 1——那属于为过门调基线。
- 鉴权：四个写通道（`suggestFieldMappings` / `confirmFieldMapping` / `rejectFieldMapping` / `setFieldMapping`）在 `IPC_POLICIES` 声明 `scaleup.edit` session step-up，preload 全部透传 token（`preload-stepup-token-gate` 已覆盖，38 个通道全绿）。**有意不声明 `audit`**：确认人/确认时刻是映射表自身的一等列且 DDL 强制非空，不随 `audit_logs` 的 90 天归档消失；再往审计表写一份反而制造两个可能不一致的真相源。
- 实测门（退出码单独落盘后回读，无尾接命令）：`npm run build` exit 0；`node test/v64-q1-scaleup-scope.js`（electron）exit 0（**18/18**）；**主回归 `npx electron --no-sandbox test/run-tests.js` exit 0（1223 / 0 / 33，共 1256）**；`npm run ipc:contract` exit 0（renderer 588 methods/933 calls、preload 588、handlers 726、preload-only 0）；`node scripts/ipc-new-handler-gate.js` exit 0（726 channel）；`node scripts/r2-preload-classification-gate.js` exit 0（current=0）；`npm run test:v64-b1-preload-stepup` exit 0；`npm run i18n:check` exit 0（新增 47 条英文词条）；`node scripts/design-lint.js`、`node scripts/inline-handler-census.js` 均 exit 0；`node scripts/docs-truth-check.js` exit 0（DDL 事实源 197 表 / **2204** 列，+2 恰为本次新增两列）；`node scripts/doc-link-check.js` exit 0；`npm run test:v63-q1-expression-scaleup-parsing` exit 0。门已接链：`test:v64-q1-scaleup-scope` 接入 `test:quality-gates` 尾部。
- **完整 `npm run verify` 的真实结果：exit 1，不宣称完整门通过。** 退出码单独落盘后回读，未使用任何尾接命令。链内 **主回归 `1223 passed / 0 failed / 33 skipped`（共 1256）已 exit 0**；卡点是两条**与 Q1 无关的既有红点**，已登记为 §7 的 **O64-3**（D1 的 fail-closed 快照自动发布 × O64-1 的聚合值无血缘 ⇒ 多样本窗口下建生产任务 100% 失败，`test:v61-t1-batch-task-pipeline` exit 1）与 **O64-4**（M1 只降不升门被 U1/G2/U3 的行数增长顶红：`page-process-graph.js` 7574→7718、`page-ml-monitor.js` 5447→5466、`pageDomSignals` 4100→4102）。因 `test:quality-gates` 在 M1 处即中止，链尾 15 个 `test:v64-*` 门已**逐个单独执行并全部 exit 0**（含本项 `test:v64-q1-scaleup-scope`）。**没有取得 exit 0 就不写"完整门通过"。**
  - **后续（2026-08-08）**：O64-3 与 O64-4 均已收口，**完整 `npm run verify` 已取得 exit 0**（见 §7 各条收口记录）。本段保留 Q1 收口当时的实测原状，不做事后改写——当时确实是 exit 1。
- **收口过程中顺带修掉两个由完整门逼出来的真实缺陷（都不是 Q1 引入的，但都做了根因修复而非调基线）**：
  - **D3 让 O1 约束编译对循环比恒判缺单位**：D3 把 `recycle_ratio` 的 `decision_role` 正确标成 `MV`，它随之进入 MV 白名单；而 `constraint-compiler-service` 对 MV 字段一律要求 `unit` + `dimension`，循环比是**无量纲量**、`canonical_unit` 本就为 NULL，于是每次 O1 编译都吐 `UNIT_MISSING:recycle_ratio` + `DIMENSION_MISSING:recycle_ratio` 并把整条决策流水线判成 `O1_CONSTRAINTS_BLOCKED`。`test:v63-r2-reachability` 因此 exit 1（真实窗口点击启动后永远等不到 COMPLETED）。修法是让判据守"是否真的知道它的量纲"这项能力：`quantity_kind ∈ {RATIO, DIMENSIONLESS, COUNT}` 是**显式声明的无量纲**，缺单位是正确状态；`UNKNOWN` 或未标注仍照旧报缺。**不是**给循环比编一个假单位，也**不是**把 D3 的 `MV` 标注改回去（循环比确实是可操作变量）。修后 `test:v63-r2-reachability` exit 0、`test:v62-c2-compiler` exit 0、主回归仍 1223/0/33。
  - **`v60-f3` 夹具从未被授予业务职责**：见 §7 O64-3 第四条。
- 四轴影响：闭合 Q1 的仓库实现/测试轴。**运行时可达轴不闭合**——本门是真实服务 + 真实 IPC 策略 + 真实库，但走的是主进程内直调而非 Electron 窗口点击旅程，字段映射弹窗与推演卡上的披露段落尚无真实 DOM 点击证据。现场验收与发布批准**不变**（`NO_FIELD_CONCLUSION` / No-Go）。
- 边界（如实披露）：①门桩掉了 `predictEphemeral` 这一次调用（被测对象是跨装置口径披露与可行性边界，不是 ML 服务），故本门的绿**不证明** ML 在线链路可用；②`assessToLevelFeasibility` 复用的设备包络判定只覆盖压力/温度两类量（沿用 `fieldKind()` 的既有边界），其余量类只走字段范围与表达式约束；③单位换算全程不自动做，跨单位字段永远落在"未判定"，这是取舍不是遗漏；④`processFieldCodes()` 按"活跃图谱节点测点 ∪ 该工艺任务值表出现过的字段"取工艺字段集，两处都不出现的字典行不参与建议。未执行 Git commit/push。

## 7. 本轮新暴露的开放项

实施过程中由门逼出来的、**不属于原登记 13 项范围**的事实。登记在此是为了不让它们随本轮收口一起消失。

> **2026-08-08 状态**：O64-1 / O64-3 / O64-4 均已收口（各自条目下有收口记录），**完整 `npm run verify` 首次取得 exit 0**（退出码单独落盘后回读；主回归 `1223 passed / 0 failed / 33 skipped`，共 1256；日志无 `SOURCE_POLLUTION`）。O64-2 仍开放但本轮又推进了五条下游链路（见其条目）。
>
> 打通 `verify` 链的过程中还暴露出**八条此前从未被跑到的既有失败**——它们都在 t1 之后的链段，而 t1 一直红着让整条链提前中止，于是这些红点长期无人知晓。逐条列在 O64-5。

### O64-1 · 聚合事实没有自己的血缘，导致多样本窗口的权威快照结构上不可得

- 事实：`historian-import-service.fillTaskFromWindowStats()` 把窗口**均值**写进 `task_process_metric_values.actual_value`，`sampled_at` 取窗口起点；而 `collectValidatedSnapshotReferencesV2()` 要求每条任务事实都能找到一条血缘，其**值、单位、时刻**与任务事实完全相等。只有"窗口内恰好一个样本"时均值等于样本值，两者才自然对得上。
- 影响：窗口内有多个样本时，权威证据快照必然 `C1_FACT_INVALID` / `C1_LINEAGE_*` 阻断——而这才是现场的常态。D1 的门用单样本窗口证明了链路可达，**不代表多样本窗口可达**。
- 这不是 D1 引入的，是 D1 首次把它暴露出来。根治需要"聚合事实自带血缘"：为窗口聚合值生成一条 `value_kind=CALCULATED` 的派生血缘记录（上游指向参与聚合的原始样本），而不是让聚合值去冒充某一条原始观测。
- 不在本轮范围内草率改：它动的是血缘语义的定义，改错会让"证据"这个词失去意义。
- **✅ 2026-08-08 已收口**（负责人指示"哪条最优你按哪条"，选定路线①：给聚合值生成派生血缘）。落地与实测见下方 O64-3 的收口记录——两条登记同一根因，一并解决。

### O64-2 · 业务职责授权层此前整层不可达（已在 D1 修复，但影响面远大于 D1）

- 事实：`governanceService.grantAccess()` 修复前**全仓库零调用者**，`governance_acl_grants` 因此恒空；而 `assertResourceAccess()` 有十余处调用者、一律 fail-closed 且**没有 admin 旁路**。
- 影响面不止权威快照：决策候选流水线（`ipc/pipeline.ts`）、模型验证（`champion-challenger-service`）、配置变更集（`configuration-change-set-service`）、ML 候选（`ipc/ml.ts`）都走同一道校验，此前对所有用户同样不可达。
- D1 补的是**授予路径**本身（IPC + 用户管理界面），已使这些能力在原理上可达；但**各条链路各自是否真的走得通尚未逐条验证**，不得由 D1 的门外推。
- **2026-08-08 进展（仍不视为收口）**：为打通完整 `verify`，又逐条补齐了五处此前从未走过业务职责授权的链路，全部走真实 `governanceService.grantAccess`、不直插表、不放宽服务端 fail-closed：`v60-f3`（Q1 轮已补）、`v61-m10-evidence-time`、`v61-q1-recovery`、`v61-q3-full-chain-e2e`、`v63-s4-scope-grant`。其中 `v63-s4` 暴露了一条值得记住的边界：**`user_access_scopes`（工艺作用域）与 `governance_acl_grants`（业务职责）是两层**，只授前者的用户在建任务（同事务发布权威快照）时仍会被挡住。`ipc/pipeline.ts`、`champion-challenger-service`、`configuration-change-set-service`、`ipc/ml.ts` 四条链路**依然未逐条验证**。

### O64-3 · D1 的 fail-closed 自动发布 × O64-1，使多样本窗口下「由已确认批次建任务」100% 失败

- 由本轮 Q1 收口时**第一次跑完整 `npm run verify`** 逼出来。`verify:body` 的 `test:v61-t1-batch-task-pipeline`（内含 `test/v60-f3-production-batch-task.js`）**exit 1**。
- 链条：D1 让 `productionBatchTaskService.create()` 在同事务内 `autopublishEvidenceSnapshot()` 且 BLOCKED 一律抛错回滚 → 快照要求每条任务事实都能找到**值、单位、时刻全等**的血缘 → 而窗口聚合值（均值，`sampled_at` 取窗口起点）在多样本窗口下与任何一条原始样本都不相等（这正是 O64-1）。实测原因码：`C1_LINEAGE_MISSING` / `C1_FACT_INVALID`。
- **影响面比一条测试大得多**：O64-1 已写明"窗口内有多个样本才是现场的常态"。也就是说这条产品主路径在常态下不可用，而不只是夹具没配好。
- 本轮**先修掉了同一条链上确实属于夹具的那一半**：`v60-f3` 的夹具建于 V6.0，其用户从未被授予业务职责，于是先在 `governanceService.grantAccess` 这一关就 fail-closed（`缺少匹配 action、resource 与生产作用域的业务授权`）。已让夹具走真实 `grantAccess` 授权（不直插表），这是 O64-2 登记的"授予路径已补、各下游链路未逐条验证"里的一条。修完后剩下的失败就**只有** O64-1 这一个根因，判据因此变得干净。
- **本轮不动它，理由是实质性的**：它要改的是"聚合值的血缘语义"——要么给窗口聚合值生成 `value_kind=CALCULATED` 的派生血缘（上游指向参与聚合的原始样本），要么放弃 D1 的"不允许任务已建、证据未冻结"的中间态禁令。前者是 O64-1 已经写明的根治方向且动的是"证据"这个词的定义，后者要推翻负责人对 D1 的裁定。两者都不该由 Q1 顺手决定。
- 因此：**完整 `npm run verify` 在本轮无法取得 exit 0**，卡点不在 Q1。详见 Q1 完成记录中的实测登记。

#### ✅ 收口记录（2026-08-08，Claude Opus 5）

- **路线选定：①给聚合值生成派生血缘**。负责人把两条互斥路线的取舍交回执行者判断，选①的理由是实质性的：路线②（放弃 D1 的"任务已建即证据已冻结"禁令）**并不解决问题**——多样本窗口照样永远拿不到有效快照，只是把失败推后，同时还削弱了 D1 刚建立的不变量。让均值停止冒充某条原始观测，只有①做得到。
- 新增 `src/services/window-aggregate-lineage-service.ts`：为每条窗口聚合事实登记一条 `value_kind='CALCULATED'` 的血缘节点（值/单位/时刻/批次逐项与任务事实对齐），并用 `data_transformations` 连回上游。三条纪律写进文件头：
  - **不逐点建行**。全局裁定 4 规定时序血缘只到 `import_batch × field_code` 聚合级，故上游指向回执聚合行，样本数、统计量与窗口边界写进变换的 `parameters_json`。O64-1 原文写"上游指向参与聚合的原始样本"，逐样本建行会**直接违反裁定 4**，这里取等价表达并在门里单列一条"不得逐样本建血缘行"的断言。
  - **不伪造来源**。上游一条都找不到（样本直接写库、从未走过导入回执）时派生行照样落库，但一律 `UNVERIFIED`、不建变换边，并如实回报原因；随后被 `C1_LINEAGE_UNVERIFIED` 挡住是应有结果。
  - **核验状态不凭空提升**。上游回执行仍是 `UNVERIFIED`，本模块一个字节都不改它们（全仓库确实没有任何路径把回执行提升上来，逐条原始样本没人核验过）。派生行能称 `VERIFIED`，凭据是**另一件事**：该批次已由具名操作者在质量门通过后确认锁定（`status='confirmed'` + `locked_by` + `locked_at` + 等级在 A/B/C），凭据不齐一律 fail-closed。
- 落表入口 `historian-import-service.fillTaskFromWindowStats()` 在**同一个事务**内登记派生血缘——事实已落库而血缘没落库，就是 D1 明令禁止的中间态换了个位置。四处任务值表（PROCESS / RAW_MATERIAL / PRODUCT_RESULT / STAGE_RESULT）逐条登记；降级结果经 `onLineage` 回传并写进 `PRODUCTION_BATCH_TASK_CREATED` 审计的 `window_aggregate_lineage`，"快照发出来了但某些字段其实是 UNVERIFIED"这件事不再无人可见。
- **顺带补上了 C1 缺失的那把逐行 FK**：派生血缘的 `entity_id` 就是 `任务:值表来源:字段`，`collectAuthoritativeSnapshotFactsV2` 命中唯一一条这样的声明行时按声明取值。这不是"猜最新一条"，而是读取写入方自己留下的绑定；未声明时行为一字未变，`C1_LINEAGE_AMBIGUOUS` 等原有阻断语义全部保留。取值口径同时抽成唯一实现 `factFromLineage()`。
- 反例门 `test/v64-o64-3-window-aggregate-lineage.js`（**14/14 exit 0**，已接入 `test:quality-gates`）：夹具刻意造**三个样本、均值 103 不等于任何一条样本值**的窗口，并把这件事本身单列成第一条断言——单样本窗口证明不了任何东西。上游血缘走真实 `recordAggregateFileLineage`，批次走真实 `confirmBatch`，授权走真实 `grantAccess`，全程不直插血缘表。**先红后绿**：把编译产物里的 `recordWindowAggregateLineage` 换成空操作后实测 **4/14 exit 1**，红点原文 `建任务失败：权威证据快照被阻断，已回滚建任务……C1_LINEAGE_BATCH_MISMATCH / C1_LINEAGE_UNVERIFIED`；还原后 **14/14 exit 0**。另含三条反例：删掉派生血缘的消费链接后必须重新阻断在 `C1_LINEAGE_*`、批次未确认锁定时只能 `UNVERIFIED`、无上游时不建变换边也不许自称已核验。
- **`test:v61-t1-batch-task-pipeline` 由 exit 1 转 exit 0**（O64-3 登记的那条卡点）。剩余失败的三处都是同一类**夹具残缺**，逐条按真实服务补齐而非放宽服务端：①`v60-f3` 的批次只写了 `locked_at` 没有 `locked_by`（确认是具名行为）；②该夹具直接写 `historian_samples` 而从未登记回执血缘（现场数据一定经导入回执进来，真实导入路径在 `ingestObservations` 之后紧跟 `recordAggregateFileLineage`）；③`f3_temp` 在字段字典里没有单位，而 C1 要求事实与血缘的单位都非空且相等——无单位的字段本就不该成为权威证据。注意 f3 夹具的窗内是 100 与 104 两个样本、均值 102，**它本身就是多样本场景**，此前一直红在这里。
- **同轮修掉一处此前从未被跑到的既有失败**：`test:v61-m10-evidence-time` 在 D1 落地后就红了，只因 `verify` 链在 t1 处提前中止而从未暴露。三处夹具残缺：不传 `creator_user_id`（默认 0 → `C1_AUTOPUBLISH_THREW: 用户不存在或已停用`，属 O64-2 的下游链路之一）、批次没写 `start_time`/`end_time`（`C1_BATCH_WINDOW_MISSING`）、只写观测不登记回执血缘。修后 **7/7 exit 0**。
- 实测（退出码均单独落盘后回读）：`npm run build` exit 0；`test/v64-o64-3-window-aggregate-lineage.js` exit 0（14/14）；`test:v61-t1-batch-task-pipeline` exit 0；`test:v61-m10-evidence-time` exit 0；`test:v64-d1-evidence-reach` exit 0（10/10，单样本路径未被打瘫）；`test:v62-c1-snapshot` / `test:v63-q1-c1-provenance` / `test:v63-q1-n1-production-evidence` / `test:v63-q1-derived-evidence` / `test:v62-c6-proof` 均 exit 0；**主回归 exit 0（1223/0/33，共 1256）**。本项**未新增迁移**（复用 v46 建的三张血缘表与既有 `DERIVED` 数据类别）。
- 残余边界（如实登记，不当成已解决）：①派生血缘的上游粒度是回执聚合行，"哪几条样本参与了这次聚合"要靠 `parameters_json` 里的窗口与样本数回 `historian_samples` 复算，不是逐点边；②`VERIFIED` 的语义是"该批次被具名确认锁定"，不是"每条原始样本都被人核验过"，这一句写进了 `verification_note` 随行落库；③统计量当前只有 `mean` 一种口径，换口径必须同时改变换参数里的 `statistic`。

### O64-4 · M1 可维护性"只降不升"门被 U1/G2/U3 的行数增长顶红

- 同一次完整门里 `test:v63-m1-maintainability` **exit 1**，三条 critical 恶化：`page-process-graph.js` 7574 → **7718**（U1 标题去重 + G2 按工艺分区布局）、`page-ml-monitor.js` 5447 → **5466**（U3 就绪度卡片骨架统一）、`pageDomSignals` 最差值 4100 → **4102**（同为 U3，热点仍是 `page-ml-monitor.js`）。
- 这三项**都不是 Q1 引入的**：Q1 在 `page-ml-monitor.js` 上只有一处一行的根因修复，已刻意做成行数中性（替换等量注释）；`page-scaleup-center.js` 不在 critical 清单里。
- 门的规则是"critical 文件严格只降不升"，且明令**不得为过门调大基线**。所以正确处置是给这三处做补偿性重构（把 U1/G2 新增的分区布局与 U3 的卡片骨架拆成独立模块），而不是改 `scripts/m1-maintainability-baseline.json` 里的数字。
- 未在本轮做：拆 7718 行与 5466 行的页面属于独立重构，风险与工作面都不在 Q1 的判断域内；且 U1/G2/U3 的功能改动本身是正当的，需要的是补偿而不是回退。

#### ✅ 收口记录（2026-08-08，Claude Opus 5）

- 补偿性重构，**基线一个数字未动**（门里另加三条断言把 `5447 / 7574 / 4100` 钉死，防止后来者"顺手调大"）：
  - `page-ml-monitor.js` **5466 → 4802**：拆出 `src/renderer/pages/ml-monitor/dag-causal-tab.js`（因果关系分析 Tab）与 `ml-monitor/diagnosis-tab.js`（异常诊断 Tab），经 `index.html` 装载。
  - `page-process-graph.js` **7718 → 7209**：拆出 `src/renderer/pages/process-graph/dict-equipment-class-tab.js` 与 `process-graph/dict-unit-property-tab.js`（字典管理的设备类目 / 单位 / 物性关联式三个 Tab）。**这是全仓库唯一的懒加载页**，模块必须登记在 `app.js` 的 `_pageRuntimeScripts` 而不是 `index.html`，门里为此单列断言（含"必须排在主文件之前"与"不得写进 index.html"两条）。
  - `pageDomSignals` 最差值 **4102 → 3481**（热点由 `page-ml-monitor.js` 转为 `page-process-graph.js`，两者都在基线之下）。
  - 搬迁纪律：函数体一个字节未改，仍是非模块脚本的顶层声明（因此仍是全局），调用方（Tab 分发与 `gwRegisterActions` 注册表）零改动。
- **`design-lint` 的 `toFixedLiteralByFile` 存量按总量守恒重分配**，不是新开额度：`page-ml-monitor.js` 52 → 36、新增 `dag-causal-tab.js` 15 与 `diagnosis-tab.js` 1，**36+15+1=52 与拆分前一字不差**，算式写进基线文件的 `description`，门里单列一条守恒断言。这些字面量本身多是 p 值、得分、边权等无量纲统计量，`formatQuantity()` 面向带单位的工艺量、不适用，故只搬不改。
- **拆文件真的打瘫了三条按单文件路径读源码的既有断言**（正是"拆文件会打瘫按路径写死的门"那一类）：`SMX1-UI-2`、`SMX1-UI-3`（`test/domains/dashboard-diagnostics.js`）与 `V59-UX02-4`（`test/domains/presentation-safety-regression.js`）都在 `page-ml-monitor.js` 里定位诊断相关函数体。修法是把读取改成**目录感知**（主文件 + `pages/ml-monitor/*.js` 全量拼接）——它们守的是"这套实现存在于模型治理页的代码里"，不是"它恰好在某个文件名里"。
- 反例门 `test/v64-o64-4-page-split.js`（**10/10 exit 0**，已接入 `test:quality-gates`）：静态一段查拆分事实、装载登记、M1 口径（**直接调 `scripts/maintainability-score.js` 的 `collect()`，不复制度量公式**）与 design-lint 存量守恒；动态一段在**真实 Electron 窗口**里点开四个 Tab（走真实 `data-action` 事件委托），并断言搬出的函数在运行时可见。**先红后绿**：把 `app.js` 里两行懒加载登记摘掉后实测 **6/10 exit 1**，红点原文 `_pgDictRenderEquipClassPanel 未装载：'undefined' !== 'function'` 与页面未捕获错误 `_pgDictLoadEquipClasses is not defined`——这正是"函数还在仓库里、静态断言全绿、运行时却 undefined"那种静默失效；还原后 **10/10 exit 0**。
- 实测：`test:v63-m1-maintainability` **exit 0（`failures: []`）**、`test:v63-m1-maintainability-metric` exit 0、`npm run design:lint` exit 0、`node scripts/inline-handler-census.js` exit 0、`npm run i18n:check` exit 0、`npm run renderer:build` / `renderer:check` exit 0、`test:v64-u234-ui` exit 0（18/18）、`test:v64-u1-g2-process-graph` exit 0（11/11）、**主回归 exit 0（1223/0/33）**。
- 残余边界：拆出的四个模块只是**整段搬迁**，没有降低这两页的内在复杂度；`page-process-graph.js` 仍有 7209 行、`page-ml-monitor.js` 仍有 4802 行，都远高于 4000 行的 critical 阈值。历史债依旧在，本轮只是把 U1/G2/U3 的增量还了回去。

### O64-5 · 打通 verify 链后暴露的八条既有失败（2026-08-08 已全部修复）

`test:v61-t1-batch-task-pipeline` 长期红着，`verify:body` 在它那里就中止，链尾大量测试**从未被执行过**。
O64-3 修好 t1 之后，它们一个接一个露头。**八条没有一条是本轮改动引入的**，逐条按根因修、不放宽判据：

1. `test:v61-m10-evidence-time`：夹具不传 `creator_user_id`（默认 0 → `用户不存在或已停用`）、批次缺 `start_time/end_time`、只写观测不登记回执血缘。
2. `test:v61-t2-task-center-routing` 与 3. `test:v61-r4-role-closure`：两处断言把 U4 重构前的**局部变量名** `confirmedBatches` 硬编码成过门令牌，U4 改存 `_ctConfirmedBatchesCache` 后能力还在、令牌对不上，恒红。判据改为守"PRODUCTION 且无已确认批次时先阻断"这个性质。`r4` 还有个更坏的表现：静态断言在模块顶层失败时 Electron 打出 `App threw an error during load` 后**挂住不退出**，整条 verify 表现为卡死而不是失败——已补 `uncaughtException` 钩子硬落非零退出码。
4. `test:v61-q1-recovery`：缺业务职责授权 + 批次缺起止时间。
5. `test:v61-q3-full-chain-e2e`：缺业务职责授权；另暴露派生血缘的上游只认导入回执聚合行会让**化验值字段**（`q3_yield`，LIMS 逐值级血缘）永远"无上游"→ 恒 UNVERIFIED → 快照恒阻断。已把上游改为「该窗内该字段已登记的全部来源」取并集：时序走回执聚合行、逐值级走落在窗内的逐值行，派生行自身排除以免把上次聚合当上游。
6. `test:v62-g2-semantics` 的两条：①`TC62-SEM-019` 判红是**对的**——D3 的语义种子直接 UPDATE 了 26 个字段却没登记修订，`semantic_revision` 还停在 1，台账里查不到这 26 次判断的来源。修法是让种子经 `industrialSemanticService.recordSeedRevision()` 登记（与人工修订共用同一份规范化 JSON 与哈希，不另起算法），而不是放宽断言。②存量库升级演练直接 `db.exec(V70_REVERSE_SQL)`，而 v88 在 v70 那些列上建了触发器，先摘列会让 SQLite 重解析 schema 时报 `no such column: NEW.quantity_kind`——**反向脚本必须从新到旧执行**，已先跑 `V88_REVERSE_SQL`。同一根因也打瘫了 `test:remediation-auth-a11y` 的造库函数（它的注释早就写着"每新增一个迁移包都要在这里加一条"，而 v76 之后无人添加）。
7. `test:v63-s2-release-model-trust`：受跟踪文件里现在含**已发布的信任清单本身**，夹具连产物一起拷进临时 staging，`writeExclusive`（flag `wx`，故意不覆盖既有清单）必然 EEXIST。拷贝时排除产物，生成器"不静默覆盖"的安全性质不动。
8. `scripts/test-exit-code-census.js` 抓出 `test:v64-b1-model-default` 与 `test:v64-u234-ui` 只设 `process.exitCode` 而无硬退出——Electron 下 `app.quit()` 会吞掉它，**断言失败仍 exit 0**。两处已补 `process.exit(1)`。这两个门此前的"绿"不能证明它们真的绿过。
- 教训（与 2026-07-18 那次同型）：**一条长链上游红着，下游的绿是没有意义的**——它们根本没跑。修 t1 的收益远大于一条测试。

### O64-7 · 打包路径此前完全不可用（两个缺陷，已修；正式发布门仍未验证）

由负责人 2026-08-10 要求"发一个安装版本去另一台机器做功能测试"逼出来。**这份工作区自 A1 以来一次包都没成功打出来过**，两个缺陷各自都能单独让打包在第一步失败：

1. **`npm run dist` 在锁定工具链上起不来**：`scripts/ml-release-build.js` 有三处 `spawnSync('npm.cmd' / 'electron-builder.cmd')`，而 Node 20+ 为缓解命令注入（CVE-2024-27980）**禁止不带 shell 启动批处理**，实测直接 `EINVAL`。掩盖它的是 `ml:release:check` ——该子命令的 npm 版本是从**契约常量**里读的、不真的起 npm，所以它一直是绿的。已改为绕开批处理外壳、用当前 Node 直接跑 `npm-cli.js` / `electron-builder/out/cli/cli.js`；**没有加 `shell: true`**——那等于把刚被缓解掉的注入面在发布路径上重新打开。
2. **`package.json` 的 `build.extraResources[0]` 带了 `_comment` 键**（A1 轮加的说明文字），electron-builder 的 FileSet schema 是 `additionalProperties: false`，打包在**配置校验阶段**就整体失败，报 `configuration.extraResources.0 should be one of these: string`。说明文字已挪进 `src/main/product-identity.ts` 的文件头（那里本来就在讲图标与 AUMID），内容一字未丢。

**为什么两个缺陷能同时活这么久**：`npm run dist` 只在 `verify:release` 链里，而完整 `npm run verify` **不包含它**。也就是说日常门禁再绿，也从不触碰打包这条路径。

**本轮只证明了本地未签名包能打出来**，`npm run verify:release`（含 `source:package` + 源码包一致性 + reparse 门 + `dist`）**未跑**，因为它另外还硬性要求 `assertCleanRepository()`（完全 clean 的 commit）与受控离线 wheelhouse（`COGNIG_PYTHON_EXE` / `COGNIG_ML_WHEELHOUSE`），两者都不在执行者手里。**发布轴仍为 No-Go，本项不改变它。**

#### 补充：把 ML 侧车打进功能测试包（负责人追加要求"新环境没有 Python"）

- 新增 `scripts/prepare-fieldtest-ml-staging.js` + `scripts/electron-builder-fieldtest.cjs`，产出**含 ML 侧车的未签名功能测试包**。两者都**不碰也不放宽发布路径**：`electron-release-config.js` 里"release 配置不得绕过 manifest 读取 `ml/dist` / `ml/models`"那道闸原样保留，正式发布仍只能走 `ml-release-build.js`。为防止三个月后有人顺手拿这份配置当发布产物，配置在 `COGNIG_FIELD_TEST_BUILD=1` 缺失时**直接抛错**。
- **先修掉两个会让"打进去也没用"的坑**：
  1. `ml/dist/ml_server/ml_server.exe` 是 2026-07-15 冻结的，而 `ml/server.py` 2026-07-31 改过——**打包态没有源码回退**（`startMlService` 的陈旧自愈只在开发模式下改走脚本模式），直接打进去在目标机上表现为"ML 服务在、新功能报 404"。已用 `ml/.venv`（PyInstaller 6.21.0 / Python 3.11.9）按 `ml_server.spec` 重新冻结，并在两个脚本里各加一道**硬失败**：冻结产物比 `server.py` 旧就拒绝打包。
  2. **仓库里现成的模型信任清单严重不全**：`ml/models/needle_coke` 的清单只登记了 **2 个文件**（目录里 45 个），`fcc` / `alkylation` 根本没有清单。而 `ml/engines/safe_artifact_loader.py` 是**按清单白名单 fail-closed** 加载的——照搬的后果是"ML 起来了但一加载模型就被拒"。已改为在 staging 上**重新生成**清单（与正式路径同一个 `generateTrustManifests`），实测 `needle_coke` 由 2 → **45**。
- **判据与生成器同口径**：只有真带 `.pkl`/`.joblib` 的目录才该有清单。首版校验写严了，把只有 `data_pool.json` 的 `alkylation` 与**空目录** `fcc` 判成"未生成清单"而误停——已改正，并让脚本**如实打印**"这些工艺目录随包但没有模型、不可预测"，避免"包里有 fcc 目录"被误读成 fcc 模型已随包。
- 实测：冻结 exe（38.0 MB + `_internal`，合计 557 MB）单独启动取得 `ML_READY / model_loaded=true / sample_count=320`；打包后**再从包内路径启动一次**同样取得 `ML_READY`，包内清单以同一 epoch 复验通过。产物 `release/工智策 Setup 1.1.5.exe`，**335.9 MB**、`SHA-256 866a70ba8c2f4d68b1242792b417dcc1c743560365a7e07a925893878d1136fc`、`NotSigned`。
- **仍不改变发布轴**：无签名、无 provenance、无 SBOM 绑定，清单只保证"加载器能按哈希白名单校验这批文件"，**不构成可复现构建证明**。`npm run verify:release` 依然未跑。

### O64-6 · `test:v63-r2-reachability` 贴着 40s 界值，链内偶发超时（未收口）

- 事实：A2 轮首次完整 `verify` **exit 1**，停在 `test:v63-r2-reachability`，报 `page.waitForFunction: Timeout 40000ms exceeded`——等的是"创建初始管理员后 `authOverlay` / `startupOverlay` 消失"。**单独复跑绿；第二次完整 `verify` 同一步也绿（整链 exit 0）**。
- **不判定为偶发**，理由是数字对得上：这个文件正是 2026-08-10 A1-F 轮修过 `waitForFunction` 参数位置的文件之一——修之前 options 写在第 2 位、超时静默回落默认 30s，修之后才是真的 40s。也就是说它**在 30s 下一直是过的**，说明真实耗时本就贴着界值，链内负载稍高即翻车。
- 已排除的方向：A2 改动不在启动/登录路径上（`#authInitForm` 已出现并完成填写，卡的是点提交之后），且 `GZT_SMOKE=1` 下 A2/A1 的 userData 处理整段跳过。
- 未做的事：**没有测过这一步的真实耗时分布**。正确做法是先量（在该 wait 前后打点、跑若干轮取分位数），再决定是"应用启动确实慢了、该修应用"还是"预算给少了、该调门"。**在没量之前直接把 40000 调大就是掩盖**，与本轮反复在纠的"名不副实"同型，故不动。

### O64-8 · O64-7 改了发布路径却没跑主链 verify，`renderer:check` 就此恒红（2026-08-13 已修）

- 由 R3 的完整 `verify` 逼出。`test/v60-x1-renderer-build.js` 的判据硬编码 `run(npm, ['run','build'])` 这个**函数调用的字面形式**；而 O64-7 为绕开 Node 20+ 的批处理限制（CVE-2024-27980 缓解使 `spawnSync('npm.cmd')` 直接 `EINVAL`）把调用改成用当前 Node 直跑 `npm-cli.js`、外层函数更名为 `runNpm([...])`——**能力还在、令牌对不上**，断言恒红。
- **为什么潜伏到现在**：这条断言在 `verify` 主链的 `renderer:check` 里，而 O64-7 那轮的完成记录明写"`npm run verify:release` 未跑"——它跑的是打包路径，没跑主链。于是从 2026-08-10 起，任何一次完整 `verify` 都会停在这里，**它下游的所有链段都不会被执行**（与 O64-5 完全同型：一条长链上游红着，下游的绿是没有意义的）。
- 修法按"门要守能力不守实现"：改为匹配传给 npm 的**参数数组** `['run', 'build']` 本身——它才是"跑一次 build、因而带上渲染产物"这件事的真实载体，换外层封装不会失配，真把 build 从发布流程摘掉则必然失配。反例实测：把该调用改成 `['run','noop-not-build']` → exit 1，还原 → exit 0。
- 用 `git show HEAD:` 逐文件对照确证它在 R3 改动之前就红，**未使用 `git stash`**——当时工作区有他人的并发改动，stash 会把别人的工作一起卷走。
- **教训（第三次登记同型）**：改动正确的实现会撞出一批"守着旧实现细节而不是守着能力"的断言。除了 grep 旧实现的名字字符串，**还要 grep 被改函数的调用形状**——O64-7 只检查了自己改的文件能不能跑通，没检查有谁在断言它长什么样。

### U1 · 工艺组态标题去重与四视图说明可读（2026-08-07，Claude Opus 5）

- 文件：`src/renderer/pages/page-process-graph.js`、`src/renderer/pages/process-graph-view.js`、`src/renderer/locales/en.js`、`docs/V6.1/操作手册-数据工厂与生产批次闭环.md`、`test/v64-u1-g2-process-graph.js`（新，与 G2 合门）。
- 页壳标题栏已有「工艺组态」，工具栏又写「可视化工艺组态中心」——同一件事说两遍，白占一整行工具栏宽度，把真正需要读的视图说明挤成省略号。删的是重复那一处，页壳标题保留（门里单列一条断言，防止"去重"变成"把标题删没了"）。
- 视图说明原为 `white-space:nowrap` + 单行省略，在「大」字号档（`--font-scale:1.42`）下只剩前几个字，等于把唯一解释视图用途的文案裁掉。改两行钳制 + `title` 全文兜底：钳制只能是视觉截断，不能丢信息。
- 视图下拉每项补功能后缀（运行=看现场 / 分析=查原因 / 组态=改配置 / 审计=追证据），把"该选哪个"放进选项本身，而不是只放在选完之后的说明里。
- 操作手册补四视图对照表（用途 / 谁能进 / 可写吗 / 典型动作），并写明"看不到某个视图不是故障，是该角色没有这项职责"。

### G2 ·「全部工艺」按工艺分区布局（2026-08-07，Claude Opus 5）

- 文件：`src/renderer/pages/page-process-graph.js`、`test/v64-u1-g2-process-graph.js`（新）。
- 按工艺算包围盒并在 x 方向依次平移，顶边统一对齐；**偏移只加在 `_pgBuildNodeConfig` 的渲染坐标上，库里的 `x/y` 一个字节都不动**——那是组态视图编辑的对象，为显示需求去改它等于用显示污染事实。门里单列一条断言锁住这一点，并静态禁止源码出现对节点坐标的回写。
- 每个分区上方加工艺名分隔标签（带区分色虚线框）；「全部工艺」下节点标签加工艺短名前缀（`[NC]` / `[ALK]`），使跨工艺同位号可分辨。`node_code` 跨工艺重复本身合法（位号在装置内唯一即可，与 `field_code` 全局唯一是两回事），要解决的是叠画时无法分辨，不是去重——这条写进了代码注释，防止后来者"顺手去重"。
- 门用**真实分区函数**算几何（把实现段在受控上下文里求值后直接调用），不做"源码里出现某字符串就算过"的形状断言。第一条断言先证明"未分区时两个工艺的包围盒确实相交"——这就是修复前的实际行为，本门据此才证明得了任何事；随后断言分区后不相交。单工艺视图偏移必须恒为 0，不污染正常视图。
- 实测：`node test/v64-u1-g2-process-graph.js` exit 0（**11/11**）；`npm run design:lint` exit 0；`node scripts/inline-handler-census.js` exit 0；`npm run i18n:check` exit 0。

### U6 / U7 · 导入流水线首屏可操作性、放大推演族筛选（2026-08-07，Sonnet 子代理，主协调者复核）

- U6：admin 默认视图从硬编码 `pipeline` 改为 `operator` 并持久化用户选择；两个主导入操作提为主按钮样式并同时出现在第 1 步「文件与来源」面板（原面板只有 6 个只读字段，"看得见摸不着"属实）；六步传送带卡片补 hover/focus 视觉反馈。
- U7：补级别对 / 族标签两个筛选下拉，**复用此前写入后从未被任何地方读取的 `window._scaleupFamilyTagOptions` 死缓存**；族行改为可点击下钻并联动过滤推演记录；空态区分「项目 0 条推演」与「同级别对不足 2 条聚合门槛」两种情形并给「开始推演」入口——原来两种情形共用一句"暂无可聚合的推演族"，用户无从判断该补什么。
- 子代理先红后绿实测：改前 0/8、改后 8/8；`design:lint`、`inline-handler-census` 均 exit 0。主协调者复核：合并其 11 条英文词条后 `i18n:check` exit 0，`node test/v64-u567-ui.js` exit 0，门已接入 `test:quality-gates`。
- **U5 未由该子代理完成**：其全部实现面（`_buildReportHtml` 与三个报告导出 handler）都在 `page-task-center.js`，该文件当时由另一执行者独占。这是文件所有权边界导致的阻塞，不是判断项不成立；已由主协调者接手，另行记录。

### A1 · Windows AUMID + 产品身份统一 + userData 一次性迁移（2026-08-07，Claude Opus 5）

- 文件：`src/main/product-identity.ts`（新）、`src/main/index.ts`、`package.json`（`productName` + `extraResources` 补 `img/`）、`test/v64-a1-product-identity.js`（新）。
- AUMID 从 `package.json` 的 `build.appId` **读出来**而不是再抄一遍：两处硬编码迟早对不上，而对不上的表现（图标偶尔正确、固定到任务栏后又变回去）极难归因。门里直接断言源码中**不得出现该 ID 的字面量**——这守的是"单一来源"这个能力，不是"字符串恰好相等"这个形状。另断言 `setAppUserModelId` 位置早于任何 `new BrowserWindow`。
- `productName: "工智策"` 使开发态 `app.getName()`、userData 目录与安装态一致。
- **userData 一次性搬迁**放在 `index.ts` 顶层、早于 `WINDOW_STATE_FILE` 解析与 `applySandboxRedirectAtStartup()`（门用调用点而非 import 行定位，首版就是因为 `indexOf` 命中 import 行而误报，已修正断言）。三种情形：旧目录不存在→无事可做；新目录已存在→**不动旧目录**按新目录启动（合并两个库没有正确答案，不替用户做主）；旧有新无→`renameSync` 整体搬迁。失败**抛错中止启动**，绝不静默落空库——静默继续会让用户看到"数据全没了"，而磁盘上其实一字未丢。
- 迁移用**真实文件系统跑三种场景**，不用桩：搬家错一次就是数据事故，形状断言证明不了它。场景一还校验库文件内容原样搬过去（不是新建的空文件）、子目录整体跟着走、旧目录不残留。
- 图标改走 `extraResources` 落到 `resources/`，主进程按 `app.isPackaged` 取路径：`Tray`/`nativeImage` 从 asar 读图标在 Windows 上不可靠，且该现象极易被图标缓存掩盖成"时好时坏"。
- 实测：`npm run build` exit 0；`test/v64-a1-product-identity.js` exit 0（**9/9**）；`npm run test:p0d-electron-policy` exit 0。
- **打包实测未做**：规格要求"开发态与安装态各留一次任务栏图标的实测记录（含固定到任务栏）"。本轮未执行 `npm run dist`，故 A1 的**现场/打包轴未闭合**；且按规格提示，"重启资源管理器后好了"不得作为代码已修复的证据。此项留待发布收口时补做。

### D2 / G1 · 表达式约束种子与行业包段、孤儿工艺数据一致性（2026-08-07，Sonnet 子代理，主协调者复核并补迁移）

- D2 根因（子代理源码复核）：`expression_rules` 自 v019 建表以来**没有任何 INSERT 种子**，全仓库只有两处用户写入路径，19 个随包行业包 payload 也没有这一段——用户新建首个表达式约束前，弹窗和文档一样空，看不出这个功能长什么样。
- D2 落地：4 条针状焦演示种子（跨字段比较 / 算术偏置 / 多条件 OR 三种形态，字段全取自真实 `field_dictionary`，`enabled=0` 只供参考不参与拦截）；行业包补 `expression_rules` 段（导入前 `validateExprAst` 校验、非法条目跳过不拖累整包；`cloneWithProcessPrefix` 递归改写 AST 里的 `field.code`，否则工艺改名克隆后表达式仍指向旧字段）；19 个 `.cgpack` 已重新生成。绿点判据不是"插了几行"，而是每条种子经**真实 `constraintCompilerService.compile()`** 编译为 `EXPRESSION_RULE` 且 `status≠BLOCKED`；另实测篡改包内 `expression_rules.op` 后 `parsePackFile` 必抛内容散列不匹配。
- **主协调者补的迁移 v87**：`expression_rules` 加 `source` 列。种子侧是探测式写入（列不在就不打标记），故补列不需要回头改种子。语义：空/NULL=用户自建，`demo_seed`=随演示种子下发。**不加 CHECK**——来源取值会随行业包机制演进，过早钉死等于逼下一次扩展再开一支迁移。
- G1 根因与**实际**数据（子代理直查实机库副本，与登记的 7 个一致）：7 个 `alkylation` 活跃节点（`alk-*`），另有 8 条相连活跃边、10 条测点绑定；`process_defs` 只有 `needle_coke` 一行，`cp_graph_area_defs` 也没有它引用的三个区域。
- G1 处置口径：**软删除**（`is_active=0`，保留可审计痕迹），不硬删、也不"补建 process_defs 认领为正式工艺"——孤儿数据没有配套区域/字段定义，认领等于伪造一套配置去凑数。检测 SQL 只有一处实现（`findOrphanProcessGraphNodes`），修复入口与门脚本共用，避免两处各写一遍判据。
- G1 选了"启动期自检"而非外键（登记明确二选一）：`cp_graph_nodes.process_code` 无 FK，加 FK 要新迁移；自检路线不新增迁移即可满足完成门，理由已写进代码注释与测试。
- 先红后绿：G1 对**真实库副本**操作——孤儿数=7（红）→ 自检修复后 `orphan_count=0`、7 节点 8 边均为 `is_active=0`、行仍在（绿）；门用照抄实机 id 的重放场景，不依赖某台机器的库文件。D2 的红是结构性事实（建表 DDL 无 INSERT、包 payload 无该段）。
- 实测：`test/v64-d2-expression-seed.js` exit 0（**14/14**）；`test/v64-g1-process-consistency.js` exit 0（**14/14**）；`test:v63-q1-seed-lineage-demo` / `industry-pack` / `economic-expression-rules` / `expression-scaleup-parsing` / `p0-e-release` / `process-pack-roundtrip` / `graph-builder` 均 exit 0；主协调者复核：接入 v87 后 `npm run build` exit 0、两门仍 exit 0、**主回归 exit 0（1223/0/33）**、`docs-truth-check` exit 0（DDL 事实源 197 表 / **2202** 列，+1 恰为本次新增的 `source`）。
- 门已接链：`test:v64-d2-expression-seed`、`test:v64-g1-process-consistency` 接入 `test:quality-gates`；另加现场巡检用 `db:process-consistency-gate`。

### X2 · 相邻缺陷（2026-08-07，Claude Opus 5）

- 文件：`src/main/migrations/v086.ts`（新）、`src/main/migrations/registry.ts`、`src/main/db-migrations.ts`、`src/services/model-config-service.ts`、`test/v64-x2-adjacent.js`（新）、`test/domains/migration-reliability.js`（登记 v86 产物）。
- **①重复失活节点**：新增 v86，用**表达式索引** `COALESCE(process_code, '<无工艺>')` 把 NULL 归一为哨兵值参与唯一性判定——普通 `UNIQUE(process_code, node_code)` 在 `process_code IS NULL` 时根本不生效（NULL 互不相等），加了约束那 4 行照样能再进来，等于没修。门里为此单列一条 NULL 分支反例。约束只作用于**活跃行**：位号在装置内唯一说的是"同时只能有一个活的 R-101"，把失活行也纳入会堵死"删掉再重建同名节点"这条正常运维路径。
- **约束键做了一处收窄，理由是命题冲突而非工作量**：登记写"补 `(process_code, node_code)` 唯一约束"，但仅按这两列唯一会打掉一条**既有且有意**的写入路径——内置针状焦拓扑重播时节点先以 `process_code = NULL` 插入、随后才回填 `needle_coke`（`resetBuiltinGraphTopology`），插入那一刻全部落在同一个"无工艺"桶里；S53 用例正是断言这条路径必须走得通。**这个冲突是主回归替我抓出来的**：首版按字面实现后 S53-1/S53-2/S113 三项转红（内置拓扑重播出 0 个节点）。故把键收窄为**整行身份**（工艺+位号+类型+显示名），既堵住登记的"完全重复行"，又不禁止"两个确实不同的节点碰巧共用一个位号字符串"。
- 清理只删**能证明删了不丢信息**的行：完全重复、失活、且没有任何边引用；有边引用的一律保留（宁可留脏也不断血缘）。活跃行若存在冲突则**响亮失败**并把冲突项报出来，不替用户决定"哪一个 R-101 才是真的"。
- **②模型预设 id 不稳定**：`provider_${vendor}_${下标}` 改为与下标无关的稳定标识（vendor + 模型名归一化）。存量下标式 id 由 `normalizePresetIds()` 幂等归一并**合并**重复行——合并而不是丢弃，因为被淘汰那行可能独有 `api_key`／启用状态，挑错行就是丢用户配置。认不回 `PRESET_PROVIDERS` 的行是用户自建 provider，一律原样保留。门里真的把 `PRESET_PROVIDERS` 数组顺序颠倒再取一次 id 做比对，不复制一份公式跟自己比。
- 实测：`npm run build` exit 0；`test/v64-x2-adjacent.js` exit 0（**11/11**）；**主回归 exit 0（1223/0/33）**。
- **本轮还顺带修掉一次子代理造成的行尾回归**：`page-scaleup-center.js` 被整体从 LF 改成 CRLF，打瘫了一个按 `
}
` 定位函数体的既有测试（`SMM5-UI-3`）。已恢复 LF。教训：Windows 上用脚本改文件必须保行尾，改完要看主回归而不是只看自己的门。

### D3 · 字段语义身份层落数据（2026-08-07，Claude Opus 5）

- 文件：`src/main/db-seeds-semantics.ts`（新）、`src/main/database.ts`、`src/main/migrations/v088.ts`（新）、`registry.ts`、`db-migrations.ts`、`test/v64-d3-semantic-fill.js`（新）、`test/domains/migration-reliability.js`。
- 落数据：30 个内置字段中 **26 个**补齐 `quantity_kind` / `canonical_unit` / `value_semantics` / `instrument_role` / `decision_role` / `medium` / `phase` / `basis_*`，`mapping_status` 从 `DRAFT` 推进到 `APPROVED`。种子幂等，且**只写仍未标注的行**——语义是人做的判断，种子无权改写它（门里单列一条反例锁住这点）。
- **保留 4 个 UNKNOWN，理由写进代码而不是留白**：`prod_light_hc_distillation`（馏程是温度**区间**不是温度点，标 TEMPERATURE 会被当作可与塔顶温度互换的量）、`prod_needle_coke_crystallite_size`（枚举里没有「长度」）、`prod_needle_coke_cte`（没有对应量类）、`rm_fuel_gas_heat_value`（MJ/Nm³ 是单位体积能量，与 `ENERGY` 量纲不同）。v70 的原话就是"不猜"——猜错的后果不是少一点信息，而是**不该合并的量被合并**。门断言这 4 个必须仍是 UNKNOWN：日后谁为了把覆盖率做好看而顺手填上，这门会红。
- 参比基准只在**确有声明**时写：标注「20℃」的密度显式声明 `STANDARD` + 20℃ / 101.325 kPa，`mg/Nm³` 的 `Nm³` 指常态体积故记 0℃ / 101.325 kPa；其余一律留空。门里正反两条都断言（声明标准态必须带参比、没声明的不得凭空带参比）。`basis_dry_or_wet` 全部留空——干湿基是化验方法的属性，源数据没声明，猜它会直接改变数值口径。
- **门抓出一个此前无人知道的缺陷，已一并修掉**：`field_dictionary` 的语义枚举**只在迁移后的不变式检查里被验证，DDL 上根本没有 CHECK**。运行时随便一条 UPDATE 就能把 `quantity_kind` 写成 `TEMPRATURE`，当场无声成功，直到**下次启动跑迁移校验**才 loud 失败——那时脏语义已经跑了不知道多久，且失败点离成因十万八千里。新增 **v88** 用 `BEFORE INSERT/UPDATE` 触发器强制枚举（INSERT 路径同样守，只守 UPDATE 等于留后门）。**选触发器不选 CHECK 是权衡后的决定**：SQLite 加 CHECK 只能建表重建，而 `field_dictionary` 被十几张表引用，重建要承担外键连带与 `ALTER … RENAME` 整库 schema 重解析（v85 刚在这上面栽过）；两者收益等价——都让越界值写不进去——故取风险小的那个。
- 门的判据是"写不进去"这个**能力**，不是错误文案的形状：触发器报的是中文 + `SQLITE_CONSTRAINT_TRIGGER`，首版按 `/CHECK/` 匹配会把"守住了"误判成"没守住"，已改为同时断言抛错与**原值纹丝不动**。
- **行业包侧未同步补语义段，这是有实质理由的取舍**：另外 18 个预制包对应的是本产品没有物理依据的工艺，给它们批量填量类正是本项明令禁止的"为凑覆盖率写猜测值"。内置针状焦的字段字典由行业包建行、由本种子补语义，功能上等价。
- 实测：`npm run build` exit 0；`test/v64-d3-semantic-fill.js` exit 0（**15/15**）；**主回归 exit 0（1223/0/33）**；`docs-truth-check` exit 0（DDL 事实源 197 表 / 2202 列）。门已接入 `test:quality-gates`。
- 边界：Q1-B 的硬前置由此解除，但**Q1-B 本身是否走得通尚未验证**，不得由本项外推。

### U2 / U3 / U4 · 表达式弹窗弹性布局、就绪度卡片、统一建任务弹窗（2026-08-07，Sonnet 子代理，主协调者复核）

- U2 根因：操作数 `<select>`/`<input>` 在 `display:inline-flex` 里用固定 `width:150px/140px`，且没有 `title`；`.modal-body` 有 `overflow-y:auto` 却没有 `overflow-x:auto`——内容一宽就被裁掉且无从查看。改为弹性布局 + 字段下拉挂 `title`，`.modal-body` 补横向滚动。
- U3 根因：就绪度卡片的**失败分支**渲染的是两行骨架、成功分支渲染的是完整卡片，两者结构不同；卡片没有显式字号，继承了 body 的 13px 档，与同排面板的 11/12px 不齐；栅格没有三列断点。已统一骨架与字号档位并补断点。**子代理顺带查出并修掉一个真实布局 bug**：`.data-panel + .data-panel{margin-top:12px}` 在横向排布 + `align-items:stretch` 时会吃掉 12px 高度。
- U4 根因（三处叠加）：`production-batch-task-service.ts` 硬编码 `task_type=CURRENT_OPTIMIZATION` 与 `confidentiality_level=NORMAL`、`forced_routing_policy` 从不设置；`task:createFromProductionBatch` 的 zod schema 里**根本没有这三个字段**——不是服务端不接受用户选择，是渲染层想传都传不进来；建任务弹窗在两条路径间切换时走 `showModal → closeModal → 新建 <dialog>`，把用户已填内容整个销毁。**生产批次数据往往比研发数据更敏感，却被永远标成"普通"密级，这是真实功能限制而不是设计取舍。**
- U4 落地：三个字段进 schema（`z.nativeEnum`）与 service（校验枚举，缺省仍回退原默认值，不改变既有调用方行为）；弹窗重构为公共字段 + 路径分区，切换路径时**原地更新分区**而不是重建弹窗。
- 子代理先红后绿：**4/11 → 18/18**（红点含 `期望 profit_max，实得 current_optimization`、`有 8 个字段下拉缺 title 属性`，以及两条真实窗口旅程超时）。门是真实 Electron 窗口旅程 + 真实 IPC，不是静态断言。
- 子代理如实披露的一处测试隔离：其用例把 D1 的快照自动发布桩掉一次调用，因为 D1 要求的授权 + 血缘 + 窗口 + 值匹配链在空白开发库里不成立。**这是合法的测试隔离，但也意味着它的绿不证明"批次确认 → 快照 → 建任务"整条链走得通**——那是 D1 自己的门（已由 `test/v64-d1-evidence-reach.js` 10/10 独立证明）。
- 主协调者复核与整合：合并其 3 条词条后 `i18n:check` exit 0；**发现并修掉一批行尾污染**——子代理把 9 个源文件从 LF 改成了 CRLF（其中 `page-scaleup-center.js` 已打瘫既有的 `SMM5-UI-3`，该用例按 `
}
` 定位函数体），已全部归一回 LF 并重新 build；`node test/v64-u234-ui.js` exit 0（18/18），`design:lint` / `inline-handler-census` / `ipc:contract` / `ipc-new-handler-gate` 均 exit 0，门已接链。

### U5 · 报告时间语义（2026-08-07，Claude Opus 5）

- 文件：`src/renderer/pages/page-task-center.js`、`src/renderer/locales/en.js`、`test/v64-u5-report-time.js`（新）。
- 根因：报告头只有一个「生成时间」，值取的是**渲染这一刻**（`new Date()` 派生的 `today`）。读者会把它当成"这份分析是那天做的"，而真正的业务时间——建任务、分析完成、反馈确认——**三个都不在报告上**。这不是措辞问题：一份工艺分析报告如果说不清它对应的是哪一段生产，它就不能作为决策依据。
- 落地：①「生成时间：」→「打印/导出时间：」、「生成人」→「导出人」；②报告头新增一行三个业务时间（任务创建 / 分析完成 / 反馈确认），反馈确认取**最新一条**反馈，不拿建议生成时间冒充；③报告登记列表的「生成时间」列改名「导出时间」（该列存的本就是登记时刻）；④「验证报告」通过时回显登记里的**导出时间**，不再只回一句"通过"——只说通过，用户无从判断这份文件是哪一次导出的，而这正是登记存在的意义。
- **取不到的时间保留标签并显示「—」**，不把整项藏起来：缺失本身是信息，藏起来会让人以为这份报告天然就没有这个环节。门里单列一条断言锁住它。
- 门用**真实函数**跑（把实现段在受控上下文里求值后直接调用），不做"源码里出现某几个词就算过"的形状断言：齐全/缺失/多条反馈取最新三种情形各跑一次。
- 实测：`node test/v64-u5-report-time.js` exit 0（**7/7**）；`npm run i18n:check` exit 0（新增 7 条词条）；`design:lint` / `inline-handler-census` exit 0；门已接入 `test:quality-gates`。
- 边界：U5 是渲染层文案与取数口径的修正，**未改任何导出件的二进制格式或登记结构**；导出时间本就已写进 `report_registry.generated_at`，本项补的是回显。

### P1 · 提示词链路接线修复（2026-08-09，Claude Opus 5）

- 触发：负责人要求审查产品内 LLM 提示词模板。只读复核的结论是**文案不是主要问题**（`OUTBOUND_SYSTEM_POLICY` 的注入防御/屏蔽字段/输出格式三层写得扎实），五项缺陷全部是"块建好了但没接上"。负责人裁定"全部修，按 1→5 顺序落地"。
- 文件所有权：`src/services/prompt-rendering-service.ts`、`src/services/seed-data.ts`、`src/services/prompt-management-service.ts`、`src/services/outbound/c5-outbound-gate.ts`、`src/main/ipc/prompt.ts`、`src/renderer/pages/page-prompt-center.js`、`test/v64-p1-prompt-wiring.js`（新）、`test/verify-prompt-placeholders.js`（加废弃声明）、`package.json`（新增脚本 + 接链 1 处）。**未新增迁移，head 保持 `v90`。**
- **先红后绿：4/12 → 13/13**。红点逐条对应审查结论，不是补写的：孤儿键 `input_context、process_graph、plant_doc_evidence、industry_ref_knowledge`；预览残留 `similar_cases、few_shot_examples`；C5 要求的 `diagnostic_findings` 在七个非诊断模板里都不存在；`evidence_missing` 无处定义；超长段与未知占位符"Missing expected exception"。
- **①RAG 双块是孤儿占位符**：`fetchRagBlocks()` 每次云端调用都真去检索本厂资料/行业参考，注入两个上下文键，而九个出厂模板一个都没引用 → 检索完即丢，`citations` 恒空。已把两块接进 `COMMON_DATA_PROMPT`。**同时清掉两个真孤儿**：`input_context`（六层数据在 `userContent` 里已作为独立 JSON 附加，模板再引一份是同一份数据外发两遍、白占 C5 预算）与 `process_graph`（值只是一句"由统一检索器注入"的说明文，C3 早已把图谱路径收敛走），以及随之成为死代码的 `buildInputContext()`。存量库靠既有的 `updateSeedOutputPrompts()` 覆盖（它只刷 `is_system_seed=1` 的 v1），无需迁移。
- **②预览必然残留占位符**：`buildPreviewContext()` 键集合缺 `similar_cases`/`few_shot_examples`，而 `renderSegment()` 只替换存在的键 → 提示词中心点"预览"直接显示 `{{原文}}`。已补齐，并新增 `PROMPT_PLACEHOLDER_KEYS` 常量把**白名单/正式渲染/预览渲染三方锁死**，任一侧单独增删即红。
- **③system 与 user 下发两份矛盾契约**：C5 `makeResponseInstruction()` 是**全局** system 文本，却枚举"根对象必须包含 …、diagnostic_findings"，而该字段只存在于复盘诊断模板。已改为"结构以用户消息的输出契约为准，不得增删根字段"——输出结构的唯一权威源是模板的 `output_prompt`。同时把两处指向不存在字段的措辞（C5 的 `evidence_missing`、V2 schema 的"在 `reasoning` 中说明"）统一改为真实字段 `evidence.model_reasoning_summary`。
- **④few-shot 注入不分路径**：`few-shot-bank-service.ts` 文件头声明"仅 `provider_type=local` 激活"，但调用无条件、`buildRenderContext()` 也拿不到 provider——云端一直在注入。判据改用 `boundCtx` 非空（与同方法内 `physical_constraints`/`candidate_space` 的云端判据**同源**，不新增参数）。**这不是泄露**：语料取自 `desensitized_prompt`；问题是每条按各自 taskId 脱敏，坐标系与本次不同，等于给模型塞另一套量纲的数字，还白占预算（C5 超限时删的是真实数据数组尾项，不是这些块）。
- **⑤`prompt:createVersion` 裸奔**：无鉴权、无长度上限、无占位符校验，与同文件 `activateVersion`（capability token）、`setProcessDomainBlock`（requireAdmin + 8000 字上限）门槛不一致；UI 把 `output_prompt` 设为 readonly 并标注"系统固定"，但**前端只读不等于服务端拒绝**。已加 `requireAuth` + service 层校验。**校验刻意放在 service 而非 handler**：模板文本最终原样进入出境 prompt，任何绕过 handler 的路径都得受同一道约束；也因此门的 ⑤a/⑤b 走服务层真实调用，在"handler 校验、service 裸奔"时会红。
- **裁定：createVersion 只加 requireAuth，不加 capability token。** 高危动作是*激活*（已由 token 守住），创建的是未激活草稿；再加一道 step-up 会打断提示词中心的正常编辑流，收益不抵成本。这是取舍不是遗漏，若负责人认为草稿也需 step-up，改动点是 `ipc/prompt.ts` 一处 + renderer 取 token。
- **连带修掉一个 B1 同型缺陷**：handler 改为返回 `ipcErr` 后，renderer 原本的 `try/catch` 写法会把失败当成"版本创建成功"（不抛异常就走成功分支）。已在 `page-prompt-center.js` 显式判 `res.ok === false`，与同文件 `activatePromptVersion` 口径一致。
- 门自身踩的两个坑（已写进门内注释，避免下一个人重踩）：①`returnedObjectKeys` 最初抓到方法内箭头函数的 `return {`（`buildRenderContext` 里的 `mapBound` 返回 `{v, drop}`），改为按缩进 4 空格定位顶层 return；②键行形如 `key: JSON.stringify({`，行尾括号深度不为 0，按行尾深度判断会把这类键整片漏掉，改用**行首**深度。③ 的断言最初红在修复者自己的注释上（复述被删原文时被当成违规），已改为剥注释后只看实际下发文本——**指令门只能看实际外发的字节**。
- **三个 `test/*prompt*` 一次性脚本的处置（负责人 2026-08-09 裁定"一块处置"）**。共同问题：连的是**真实用户库**（`AppData/Roaming/chemical-process-decision-client`）而不是隔离夹具、不被任何链引用、无有效退出码。**删除操作被环境策略连续两次拒绝（`Remove-Item` 与 `rm` 各一次），未绕过**；实际退役需负责人手动执行下面三条：

  ```bash
  git rm test/verify-prompt-placeholders.js test/verify-prompts.js test/fix-prompts.js
  ```

  | 文件 | 性质 | 本轮实际处置 |
  |---|---|---|
  | `verify-prompt-placeholders.js` | 假绿：占位符检测失败只打红字，结尾仍无条件 `process.exit(0)`；只测正式路径，**预览残留因此长期无人发现** | 已加醒目废弃声明 |
  | `verify-prompts.js` | 纯打印无断言，恒 `exit 0`；只读（只 SELECT） | 已加醒目废弃声明 |
  | `fix-prompts.js` | **最危险：会写真实用户库**（按注释是"修复 App DB 中的提示词模板，补入新占位符"），且文件本身**编码已损坏**（中文注释在 UTF-8 下是乱码，实为 GBK） | **未改动** —— 重写非 UTF-8 文件会连带破坏其余字节（参见仓库既有的"改文件毁行尾/编码"教训），风险高于收益。**建议直接删除，不要尝试修复它** |

  三者要查的事已由 TC64-PROMPT-WIRING 以内存库夹具 + 占位符双向闭合 + 正式/预览两路径断言完整覆盖，且会真的红。处置后 `node scripts/test-exit-code-census.js`（唯一扫 `test/` 全目录的门）、`test:docs-truth`、`test:doc-links` 均 exit 0。
- 实测（退出码均单独落盘后回读，无任何尾接命令）：`npm run test:v64-p1-prompt-wiring` exit 0（**13/13**，先红 4/12）；`npm run build` exit 0；`node test/v56-f8-outbound-prompt-contract.js`、`test:v62-c5-outbound`、`i18n:check`、`design:lint`、`ipc:contract`（renderer 588/933、preload 588、handlers 726、preload-only 0）、`ipc-new-handler-gate`、`test:v57-s2b-access` 均 exit 0。**完整 `npm run verify` exit 0**，主回归 `1223 passed / 0 failed / 33 skipped`（共 1256，与基线持平），日志无 `SOURCE_POLLUTION`。新门接链后**重跑完整门**（链变了，旧的 exit 0 不能代表新链）。
- **收尾：硬约束重复陈述收敛（负责人 2026-08-09 追加裁定"按你建议来"）**。原分布共 7 处静态重复 + 4 处权威陈述，且措辞不统一（"拒绝或剔除"／"应避免生成"／"不得生成"／"不得超出"四种）。
  - **改的理由是一致性不是省预算**：这些套话合计约 150–200 字，对 C5 预算影响很小——**此前把它说成"挤占真实数据"是夸大了量级，已更正**。真实问题是同一条约束用四种强度措辞下发，模型对其效力产生歧义。
  - 删除判据：只删**在别处已有更强形式**（带具体数值、或位于 system 层）的重复；**保留所有携带独立信息的半句**。例如"建议幅度须在ML预测置信区间内、不违反硬约束"只删后半，"ML预测的置信区间不得超出硬约束"讲的是**区间上下界而非点值**，属独立信息，改写保留。共删 7 处，无一处删掉新信息。
  - 措辞统一：`OUTBOUND_SYSTEM_POLICY` 里最弱的祈使句"越界建议应避免生成"改为事实陈述"越界建议会被系统拒绝或剔除，不要生成"——与另三处对齐，且事实陈述（告知后果）比祈使句更有效。
  - **删减的真实风险是删过头**：真正起作用的不是模板里的静态套话，而是紧贴具体界值/槽位的**就近后果说明**（模型看到 `[100, 200]` 的同时就看到越界后果）与 system 层纪律。门新增 ③c 守住这三处，并**分块断言**（两个块共用一个正则的话，删掉其中一个不会被发现）。
  - ③c 刻意打在**正式渲染**而非预览上——预览用的是静态占位文本，验它等于没验真正外发的路径；为此夹具落一条真实 `industrial_limits` 逼出动态块，并断言"插入极值后必须生成候选槽位块"，防止该断言在夹具失效时退化成摆设。
  - **反例已实测**：临时删掉候选槽位块的"拒绝或剔除"后，门 **13/14 exit 1**，红点精确指向该块；还原后 14/14 exit 0。
  - **未做也无法做的事**：本轮没有 A/B 评测能力，**不能证明删减后模型的约束遵守率不变**。依据是"现代模型对重复指令收益递减"这一判断，加上保留了全部就近约束与 system 层纪律。若日后 `getVersionWinRates` 积累到真实对比数据，这是可回溯复核的。
- 四轴不变：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。未执行 Git commit/push。
- 边界：本项只修接线与指令一致性，**未改脱敏管线、未改 C5 预算/字节门的判定逻辑、未改 RAG 检索实现**；RAG 双块现在真的进 prompt 了，但其召回质量（查询串构造、片段长度）不在本项范围。审查中提到的另一条——九个 `role_prompt` 高度同构——负责人未要求处置，本项未动（真正的角色约束在 `OUTBOUND_SYSTEM_POLICY`，模板里那句边际价值低，但删它需要逐模板判断是否有残余信息，收益不明确）。

### P2 · 出境提示词内容治理（2026-08-09，Claude Opus 5）

- 触发：P1 收口后**实际渲染一份完整出境 prompt 逐段读**（而不是读源码片段）——这一步是 P1 没做而应该做的，四项缺陷全部是读渲染产物才看得见的。
- 文件所有权：`src/services/prompt-rendering-service.ts`、`src/services/seed-data.ts`、`src/services/external-model-call-service.ts`、`test/v64-p2-prompt-content.js`（新）、`package.json`（新增脚本 + 接链 1 处）。**未新增迁移，head 保持 `v90`。**
- **先红后绿：5/10 → 11/11**（补入调用方断言后总数 11）。
- **治理效果（同一夹具：单字段任务 + 云端路径）**：

  | 指标 | 前 | 后 |
  |---|---:|---:|
  | `user_text` 总长 | 8449 | **5971**（−29.3%） |
  | 知识段字数 / 占比 | 3628 / 42.9% | **1237 / 20.7%** |
  | 规则条数 | 30（21 条无关） | **9**（1 命中 + 8 通配，无关 **0**） |
  | 真实装置位号种类 | 14 | **1**（仅命中项自身） |
  | few-shot 空标题 | 有 | 无 |

- **B**：`renderTemplate` 第 4 参数按 provider 分流——**不能无条件传脱敏包**，否则本地路径会反过来谎报"已脱敏"；本地不传（false），云端传（true）。
- **A**：保留判据三选一——`target_scope_type='global'`、`target_scope_code='*'`、或 scope 命中任务的区/工段/单元/字段。前两类是**平台级安全网，任何情况下不过滤**。顺带补空态文案：过滤后可能一条不剩，退化成空串会让知识段看起来像渲染出错。
- **C/D**：删掉 few-shot 的**第二个**标题（`fewShotBankService._format()` 生成的块本就自带 `【Few-Shot 参考示例…】`，模板那行是重复的）、两处与动态块重叠的段标题，以及与 `task.constraint_summary` 完全重复的 `task_constraint_note`。
- **门的两处先红验证**：②A 天然先红（红点列出全部 21 条无关规则）；**①B 的调用方断言是修复之后才加的**，故单独把参数改回 `undefined` 实测 **10/11 exit 1**、红点精确指向调用方，再还原。
- **补掉一个差点重犯的坑**：③C 的"标题只出现一次"原本是**恒真断言**——内存库没语料、本地路径产不出块，0 次也满足"≤1"。已在夹具插入真实 few-shot 语料，并加断言"块必须真的产出且含夹具语料"。这与 P1 收尾轮 ③c 是同一类问题（断言打在没被逼出的路径上）。
- **②A 刻意不验"条数变少了"**：把 `slice(30)` 调成 `slice(9)` 同样能让条数变少，留下的却仍是无关规则。改为按具体位号取反例（`K-201`/`DC-102`/`calcination_temp` 等必须消失）+ 断言保留条数恰等于「命中条 + 通配条」。
- 实测（退出码均单独落盘后回读）：`test:v64-p2-prompt-content` exit 0（11/11）；`test:v64-p1-prompt-wiring` **14/14 未被撞红**；`build`、`v56-f8-outbound-prompt-contract`、`test:v62-c5-outbound` 均 exit 0。**完整 `npm run verify` exit 0**，主回归 `1223 passed / 0 failed / 33 skipped`（共 1256，持平），日志无 `SOURCE_POLLUTION`，两个门均在链内取得绿。
- 四轴不变：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。未执行 Git commit/push。
- **未闭合边界（不得外推）**：①命中本任务字段的规则，其描述仍带该装置位号（本例剩 `C-101`），继续由 `scrubOutboundText` 兜底——**位号 14→1 不等于知识段已脱敏**，知识段整体纳入脱敏管线是独立改动；②专家经验段有同型的"位置维度只加分不过滤"问题，本项未动（条目数量级远小于规则，且已按 `applicable_goal_type` 硬过滤）；③本项只减少无关内容，**未做任何输出质量评测**，不能断言模型表现变好。
- 后续：边界①②已由 **P3** 闭合（2026-08-10）；边界③仍开放。

---

### A2 · 数据目录可配置（2026-08-10，Claude Opus 5）

- 触发：负责人实机提问"本地数据库存放位置的设置放到哪了？是系统初始化时设置吗？系统设置里能不能改（重启生效那种）"。核实结论：启动期重定向与 fail-closed 判据**已在**（`src/main/data-location.ts` + `index.ts` 极早期调用，早于 A1 搬迁），**但没有任何应用内入口**——只能手工在默认 userData 下写 `data-location.json`。本轮补的就是缺的那一半。
- 交付：`src/main/ipc/data-location.ts`（`dataLocation:getStatus / browse / change / resetToDefault`）+ preload 命名空间 + 系统设置「存储维护」Tab 顶部的**数据存放位置**卡片。写路径 = `requireAdmin` + 一次性 `datadir.change` token（已同时登记进 `HIGH_RISK_OPS` 与 `ADMIN_ONLY_CAPABILITY_OPS`——只登记前者的话 operator 也签得出令牌）+ 审计。
- **三处顺序是本项的全部难点，都不是随手写对的**：
  - **审计写在关库之前**。关了就写不进去了，故记的是"发起变更"这个事实，不在此假装已经成功。
  - **停 ML → 关库 → 搬 → 写指针 → 重启**。Windows 上主库连接还开着、ML 子进程还占着 `ml/` 时，整目录搬迁必 EBUSY。
  - **搬迁失败要把库重新打开**。库已经关了，直接返回错误会留下一个"数据一个字节没动、界面却连不上库"的状态；重开失败才退化为重启。
- **沙箱态一律拒绝**：沙箱本身就是一次 userData 重定向，两层叠加后"指针指向哪"与"实际在哪"必然对不上，正是 A1-F 那类事故的温床。
- `resetToDefault` **先搬回默认目录、搬成功之后才删指针**。反过来（先删指针再搬）一旦搬失败，就成了"指针没了、数据还在外面"，下次启动在默认目录新建空库——正是 A2 全篇在防的那件事。
- **同轮修掉一个既有缺陷（不是新功能）**：`moveDirectoryContents` 中途失败**不回滚**。`changeDataDir` 的错误文案对用户承诺"配置未写入、下次启动仍使用原数据目录、数据未丢失"，而逐项搬迁天然有"搬了 k 个、第 k+1 个炸了"的中间态——不回滚这句话就是假的，后果是应用带着**半个数据目录**重启，比直接失败难查得多。现改为失败时把已搬走的条目整体退回；**回滚本身再失败时，错误里同时给出两个路径**，让人能手工救。A1-F 与 A2 共用这份实现，两侧同时受益。
- **先红后绿（四条新断言逐条回退，退出码单独落盘后回读）**：
  - 去掉回滚 → **13/16 exit 1**（红点：`a.db 没有退回原目录——原目录此刻是残缺的`）。
  - `datadir.change` 移出 `ADMIN_ONLY_CAPABILITY_OPS` → 13/16（红点：`operator 也能拿到令牌`）。
  - `resetToDefault` 的沙箱门删掉 → 13/16（红点指名该 handler，不是笼统报"沙箱门缺失"——分块取片断言，整文件查会让"两个门写在同一个 handler 里、另一个裸奔"照样通过）。
  - 关库挪到搬迁之后 → **14/16**（红点：`关库必须在搬迁之前`）。
  - 全部还原后 **16/16**。
- **一条断言当场被自己证伪并改掉**：「注册调用存在」原写成宽正则 `/registerDataLocationHandlers\(ctx\)/`，把注册整行**注释掉**实测仍是绿的——注释同样匹配。已改为行首锚定 `/^[ 	]*registerDataLocationHandlers\(ctx\);/m`，回退后如实转红。这正是"先红后绿"本身的价值：不逐条回退就发现不了。
- **顺带修掉 `scripts/init-and-seed.js` 的两个真问题**（它是负责人重建种子的入口，不修就会持续复发）：
  - userData 目录**写死**成 `chemical-process-decision-client`——那是 A1 改名**之前**的目录名，今天跑一次是往一个应用根本不会打开的目录灌种子，得到的结论会是"种子跑了但界面还是空的"。改为与应用同源解析（`resolveProductName()`）并跟随 A2 指针。
  - 内嵌的是 2026-06-05 签发的 **8 键**旧证，缺 `econ.advanced` / `scaleup` / `doe`。渲染层语义是「有有效证 = 按 `features` 白名单显隐」，**漏键 = 入口静默消失且不报任何错**——负责人本轮报的"左侧推演工具里没有放大推演菜单"就是它，而每跑一次该脚本就把坑重挖一遍。已换成 `scripts/.keys/license_flagship_1784528309029.json` 的 11 键证（已用应用同款公钥独立验签通过）。
  - **修好路径解析反而放大了风险**：该脚本第二步是 `DELETE FROM analysis_tasks` 等十余张业务表，此前打的是空目录、跑错也不伤人，现在对准的是**正在用的那个库**。故补一道显式闸：先打印目标目录与将被清空的行数，没有 `COGNIG_SEED_CONFIRM=1` 一律 `exit 2` 不动手。
- 实测：`TC64-DATADIR` **16/16**（链内取得绿）；`TC64-AUMID` 11/11（共用搬家实现受影响，单独复验）；`ipc:contract`（renderer 592 methods/937 calls、preload 592、handlers 730、preload-only **0**）、`ipc-new-handler-gate`（730 channel）、`i18n:check`、`design:lint`、`inline-handler-census` 均 exit 0。**完整 `npm run verify` exit 0**（退出码单独落盘后回读；主回归 `1224 通过 / 0 失败 / 33 跳过`，共 1257，与上一轮持平；无 `SOURCE_POLLUTION`）。**`npm run test:ui` exit 0**（169.6s，中英文各 14 页，0 失败 / 0 警告）。未新增迁移，head 保持 `v90`。
- **过程记录（首轮 exit 1，不援引）**：第一次完整门停在 `test:v63-r2-reachability`，报 `page.waitForFunction: Timeout 40000ms exceeded`（等"创建初始管理员后遮罩消失"）。单独复跑绿、第二次完整门同一步也绿。**不据此判定为偶发**：该文件正是上一轮修过 `waitForFunction` 参数位置的文件之一，实际超时预算从 30s 变成了真 40s，说明它本就贴着界值；本项改动不在启动/登录路径上（`#authInitForm` 已出现并完成填写）。已登记为下方开放项 **O64-6**，不当作已解决。
- 四轴不变：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。未执行 Git commit/push。
- **未闭合边界（不得外推）**：①应用内变更入口的门**只验到接线与鉴权（源码断言）**——真跑一次 `dataLocation:change` 会关掉测试进程自己的库、搬走目录并重启进程，门内不可行；**"按钮点下去真能把库搬到 D 盘、且重启后打开的是新位置"必须由负责人在实机走一次**，本项不代表该结论。②跨卷（C:→D:）仍只由 EXDEV 桩逼出，真实跨卷还涉及权限、长路径、卷影/加密属性。③沙箱态拒绝、失败后重开库两条同样是源码断言，未在运行期逼出。

---

### A1-F · userData 搬迁从未生效 + 升级前快照无上限增长（2026-08-10，Claude Opus 5）

- 触发：实机启动应用，界面数据几乎为空。两个 userData 目录并存，新目录是当天新建的空库（`analysis_tasks=1 / recommendations=0 / cp_graph_nodes=18 / users=1`），旧目录完好（`324 / 782 / 50 / 3`）。**数据一字未丢，是开错库**。
- 根因**用最小复现证明，不是读代码推断**：只含 `productName` 的空 Electron 应用，主模块第一行 `fs.existsSync(app.getPath('userData'))` 即为 `true` —— Electron 在主模块被求值之前就建好了目录。原判据 `fs.existsSync(targetPath)` 因此恒真，整体搬迁**交付即死代码**。A1 原设的前置条件（抢在自己模块之前调用）救不了它：**目录不是我们的代码建的**。
- 修法：判据换成**目标目录里有没有主库文件**（应用写出的第一份不可再生状态，Electron 不会代建），文件名收进新模块 `src/main/user-data-layout.ts` 由 `database.ts` 与搬迁逻辑共用——该模块刻意**无副作用**，为了拿这个常量去 import `database.ts` 会把"模块顶层解析 userData"的那批代码一起拉起来，正好破坏它要守的前置条件。搬迁从 `renameSync(整个目录)` 改为**逐项搬入**（目标此刻已存在，整体 rename 在 Windows 上必失败），同名项跳过并如实登记（此时目标里只可能是 Electron 自建脚手架，`lockfile` 还正被本进程占用）。
- **门自己就是坑，这才是要害**：`TC64-AUMID` 原场景一是「旧目录有库、新目录**不存在**」——**该前提在真机上永不成立**。夹具替实现造了一个现实产生不出来的前提，于是门一直绿而功能是死的。**这比恒真断言更糟**：恒真断言至少不骗人，反事实夹具读起来完全像在验真东西。已改为真机唯一会出现的前提，并**单独钉住"Electron 会预建目录"这个前提本身**（它若变了，判据需重新评估）；子树覆盖从只验主库扩到 `ml/` / `db-snapshots/` / `backup-trust-anchor.v1.enc`（只验主库会让"只搬 db"的实现也过）；新增同名项跳过场景。
- 这是同一根问题的**第四次**——见 [[vacuous-assertions-on-unforced-paths]] 记的 P1 ③c / P2 ③C / P3 ①E。前三次是自己写的，这次是复核别人的门也没看出来。
- 附带修 `pre-upgrade-*` 无上限增长（见上方范围说明）。轮转**必须在新快照落盘成功之后**：先删后建一旦建失败，就成了"备份比原来还少"，而该函数的全部意义就是"迁移前一定有备份"。清理失败只记日志不抛（磁盘卫生，不是安全属性）；**生成失败仍必须硬停**，V5.2 那条规矩不动。两池靠前缀严格互斥，由 `_listSnapshotsByPrefix` 保证，不靠调用方自觉。
- **先红后绿（退出码均单独落盘后回读）**：
  - 判据改回 `fs.existsSync(targetPath)` → `TC64-AUMID` **9/11 exit 1**，红点为新场景一与同名项跳过；还原后 11/11。
  - 轮转置空 → 主回归 SM2 场景 1b 红，信息为「应轮转至上限 3 份，实际 **8** 份」；还原后 `1224 通过 / 0 失败 / 33 跳过`。
- **自查纠错两处**：①场景 1b 最初断言"滚动池剩 2 份"，但 `initDatabase` 每次都会给健康库补一份 `snapshot-*`，总数不是常数——已改为**按文件名**钉死预置的两份仍在；②门里最初写死数字 3，已改为从 `database.ts` 导出的 `PRE_UPGRADE_SNAPSHOT_KEEP` 读取，避免有人调值时静默漂移。
- 实测：`TC64-AUMID` 11/11；主回归 `1224 / 0 / 33`（较上一轮 +1，即新增的场景 1b）。**完整 `npm run verify` exit 0**（落盘回读）。未新增迁移（head 仍 v90）。
- **过程记录（一次 74 不是失败）**：A1-F 首轮 verify 返回 **74（`VERIFY_SOURCE_POLLUTION`）**——body 已全绿（`1223/0/33`、四门齐绿），但负责人在运行期间提交了工作区，runner 的前后 `git status` 快照对不上即判 74。工作区转 clean 后重跑取得 exit 0。**74 不等于门禁通过**，故按规矩重跑而非援引首轮结果。
- **同轮附带修掉一个把自己伪装成偶发的真 bug**：最终门首跑挂在 `v64-o64-4-page-split`，报 `Timeout 30000ms exceeded`——而调用点写的是 `{ timeout: 40000 }`。**这个对不上就是线索**：Playwright 签名是 `waitForFunction(fn, arg, options)`，options 写在第 2 位会被当成传给页面函数的 `arg`，超时静默回落默认 30s。全仓 **10 处 `waitForFunction` 全是这么写的**，写下的超时从未生效；其中 5 处写 40000、实际 30000，`page-split` 就卡在这 10 秒差额上。**差点当偶发重跑了事**——单独复跑确实是绿的，若就此认定"偶发"，这个缺陷会一直留着并周期性地把完整门染红。
- **上一条里有一处我刻意没"顺手修好"**：`v64-u234-ui.js` 两处写 `15000`，按参数位置修正后会变成真的 15s，**比它一直实际享有的 30s 更紧**。已保留 30s 并在代码里写明理由：作者从未观察过 15s 下的表现，收紧是新引入的风险而不是修复；借修参数位置之名改变实际行为，与本轮反复在纠的"名不副实"是同一类问题。
- 四轴不变：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。未执行 Git commit/push。
- **未闭合边界（不得外推）**：①`%APPDATA%` 下的目录改名/删除在本环境被策略拦截，**实机上的目录恢复由负责人手工执行**，本项只保证"删掉空的新目录后下次启动会自动搬迁"这条代码路径正确，未在真机上跑过一次完整搬迁；②轮转上限取 3 是判断不是实测最优，若后续出现"需要回滚较久远迁移"的真实场景，应改为外部归档而不是调大这个数。

---

### P3 · 知识段脱敏收口与专家经验位置维度过滤（2026-08-10，Claude Opus 5）

- 触发：负责人指定把 P2 完成记录里登记的未闭合边界①②**一块处理**。
- **E 做在渲染出口，不是只补知识段**。原始诉求是"知识段纳入脱敏管线"，但逐块打补丁下次新增块又会漏。实现改为：云端路径（`boundCtx` 非空）在 `renderTemplate` 返回前对 `system_text` / `user_text` 统一过 `scrubOutboundText`，`rendered_text` 与 `rendered_hash` 都建立在清洗后的文本上——脱敏成为该路径的**出口不变量**，可被单条断言钉住。
- **E 的实际后果不在"模型收到位号"**：`scrubMessagesForOutbound` 在发送前一步确实拦住了，实测知识段 `焦化分馏塔（C-101）` 经消息层清洗后变 `单元1（UNIT_1）`。真正的缺陷是**两处持久化把未清洗文本当已脱敏存档**：
  - `external_call_audits.rendered_prompt`（`external-model-call-service.ts:771`）；
  - `distillation_corpus.desensitized_prompt`（同文件 `:2122`），同一行还写死 `desens_state: 'desensitized'`——**字段名与状态都声称已脱敏，内容却带真实位号**，而这张表正是 few-shot 语料来源。修在渲染出口后两处自动名副其实。
- **F 用"命中其一"而非"声明的全部都要命中"**：任务的 `process_units` 未必登记齐，全命中会把"区已对上、只是单元没登记"的经验也误删。残余位号由 E 覆盖——**两条修复互补**：F 管相关性，E 管标识。三个位置维度全 NULL 的通用经验无条件保留（与规则侧 `*` 同构的安全网）。
- **两侧各自证红**（退出码均单独落盘后回读）：
  - 回退 E（云端判据置假）→ **6/9 exit 1**，红点为 ①E 位号、①E 设备真实名、③E 幂等；
  - 回退 F（过滤语句短路）→ **8/9 exit 1**，红点为 ④F 无关经验未剔除，错误信息列出该经验的合成标记串。
- **又抓到一条自己写的恒真断言**：「①E `system_text` 不含位号」在回退 E 的红态下**照样通过**——种子模板 `role_prompt` 本就不带位号，断言打在没被逼出的路径上。已改为往角色段注入一个位号把路径逼出来，并先断言夹具确实进了 `system_text` 再验清洗。**这是同一类坑的第三次**（P1 收尾 ③c、P2 ③C、本项 ①E），三处完成记录均已登记。
- **两条反向护栏是刻意加的**：②E 断言**本地路径仍保留真实位号**（只验云端为空会让"两侧都清洗"的实现也过，那是功能退化——本地保留真实名才能激活本机化工知识库）；⑥ 断言 `field_code` 未被清洗（`restore()` 靠它关联 `task_field_mappings` 回填，断掉即无法还原）。
- 幂等已实测：对已清洗文本二次执行 `scrubOutboundText` 逐字符相同（别名编号按 `node_code` 排序确定），与消息层重复执行不会给同一台设备产生第二个代号。
- 实测：`test:v64-p3-prompt-desens` exit 0（9/9）；`test:v64-p1-prompt-wiring` **14/14**、`test:v64-p2-prompt-content` **11/11** 均未被撞红。**完整 `npm run verify` exit 0**（落盘回读），主回归 `1223 通过 / 0 失败 / 33 跳过`（共 1256，持平），日志无 `SOURCE_POLLUTION`，三个提示词门均在链内取得绿。未新增迁移（head 仍 v90）。
- 四轴不变：现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。未执行 Git commit/push。
- **未闭合边界（不得外推）**：`scrubOutboundText` 是按 DB 清单做字符串替换，只覆盖已登记的位号 / C 类字段名 / 物料名。本项把"渲染产物已按该清单清洗"变成可断言的出口不变量，**不等于出境文本已无任何敏感信息**——自由文本里未登记的厂区专有名词不在其内，出境金丝雀仍是独立兜底防线。另 P2 边界③（未做输出质量评测）本项同样未动。

### R1 · What-if 嵌套过程指标覆盖（2026-08-13，ChatGPT 主协调 + 并行执行代理）

- 文件所有权：`src/main/ipc/ml.ts`、`src/services/whatif-service.ts`、`test/v64-r1-whatif-override.js`。未修改 R3 文件、`package.json` 或迁移；迁移 head 保持 `v90`。
- 修复：抽出唯一 `applyNestedOverrides()`，由 `ml:whatIfPoint`、`ml:whatIfSweep`、`ml:computeGainMatrix` 及 `WhatIfService.run()` 共用；只写 `layer3_process_dynamic[].stages[].units[].metrics[]` 的 `actual_value/current_value`，未命中字段返回 `unmatched_field_codes`，不再伪造顶层 `process_metric_values`。
- **先红后绿**：修复前真实 IPC 门 `npx electron --no-sandbox test/v64-r1-whatif-override.js` 对两个极值覆盖得到相同预测，exit 1；修复后同门 exit 0。临时回退为 flat-only 后同一门再次 exit 1。门覆盖单点输入特征、20 点扫描至少两点变化、增益矩阵非零和未命中字段不入平面数组。
- 实测：`npm run build` exit 0；R1 门 exit 0；`test:v57-s2b-ml-access` exit 0；`test:v63-q1-s64-online-ml` exit 0。主回归 `npm test` exit 1（`1223/1/33`），唯一失败为 R3 尚未收口的 SG3c-8 旧断言，不属于 R1 文件。
- 边界：未运行完整 `npm run verify`；不把受控 ML 回执门外推为真实 ML 现场结论。现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go；未执行 Git commit/push。

### R2 · 异常诊断 Tab `IpcResult` 判据修复（2026-08-13，ChatGPT 主协调 + 并行执行代理）

- 文件所有权：`src/renderer/pages/ml-monitor/diagnosis-tab.js`、`test/v64-r2-contract.js`、`test/v64-r2-diagnosis.js`。保持 `src/main/ipc/diag.ts` 返回形状不变。
- 修复：症状加载和诊断执行两处由 `.success` 改为 `!res || !res.ok`，失败文案统一走 `gwApiErr(res, fallback)`。
- **先红后绿**：修复前 `node test/v64-r2-contract.js` 用真实 `{ok,data}` 回执进入“症状清单加载失败”，exit 1；修复后合同门 exit 0，且把 `.ok` 反向改回 `.success` 会再次变红。`npm run build`、`npm run i18n:check`、`npm run design:lint`、既有诊断合同门均 exit 0。
- **状态仍为 `🔄` 而非 `✅`**：真实 Electron 门 `npx electron --no-sandbox test/v64-r2-diagnosis.js` 在首窗口启动阶段超时，exit 124，未取得症状分组、诊断结果和 `pageErrors=[]` 的窗口证据。不得把合同门绿外推成真实 UI 门绿；超时不改松判据。
- 未运行完整 `npm run verify`、`npm test` 之外的 UI 全链路；未执行 Git commit/push。现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go。

#### ✅ 独立复核补正（2026-08-13，Claude Opus 5）：动态门"超时"不是环境慢，是三个夹具缺陷叠加

上条把 `test/v64-r2-diagnosis.js` 的红判成"首窗口启动阶段超时"并据此保留 `🔄`——**判断偏了，但保留 `🔄` 的决定是对的**（没把合同门的绿外推成 UI 门的绿）。逐条定位后，该门在触达被测功能之前就死掉，三处**任何一处**都足以让它红：

1. **测试账号密码不合策略**：`'R2@12345'` 没有小写字母，而 `validateAccountPassword` 要求 ≥8 位且同时含大写/小写/数字。创建初始管理员被 `WEAK_PASSWORD` 拒绝 → `authOverlay` 永不消失 → 稳定卡满 40s。**表现得像环境慢，实际是门从未登录成功**；连跑两次均为同一处红，不是偶发。
2. **「异常诊断」是研究级 Tab，默认不渲染**：只有点开「高级分析」后才出现（基础 4 个常显）。门直接定位该 Tab，必然 10s 超时。已改为先探测、必要时点开再定位。
3. **全局模态拦截点击**：进页面后 `<dialog id="globalModal">` 覆盖在上层，Playwright 报 `intercepts pointer events` 并一直重试。已在点击前显式关闭，而不是加长等待——等再久它也不会自己消失。
- 修正后该门 **exit 0**，产出 `{"ok":true,"symptomGroups":17,"pageErrors":[]}`——**这是 R2 第一次真正跑到被测功能**。反例：把 `diagnosis-tab.js:38` 的判据改回 `.success`，门按原判据转红，红点原文 `症状清单仍进入失败分支：症状清单加载失败：加载失败`；还原后复绿。故 R2 仓库轴改判 **✅**。
- **教训**：一个门稳定红在"超时"上时，先确认它有没有走到被测功能——超时是症状，不是根因。这三处都属"夹具前提在真机不成立"（与 A1-F 的反事实夹具同族）：门看起来在验诊断 Tab，实际连登录都没过。

### R5 · `sampled_at` canonical wall-clock 统一（2026-08-13，ChatGPT 主协调 + 并行执行代理）

- 文件所有权：`src/services/file-adapters/shared.ts`、`test/v64-r5-ts-canon.js`。未新增迁移、回填或第二种时间形状；迁移 head 保持 `v90`。
- 修复：`Date` 与带 `Z`/offset 的 ISO 都用本地 getters 输出，未带时区文本保留墙上时钟；所有出口统一为 `YYYY-MM-DDTHH:mm:ss`，不带 `Z` 或 offset。测试用 `getTimezoneOffset()` 动态计算期望，不写死 UTC+8。
- **先红后绿**：修复前 `node test/v64-r5-ts-canon.js` 观测到 Date=`2026-08-13T01:00:00Z`、文本=`2026-08-13T10:00:00`，exit 1；修复后两者均为 `2026-08-13T10:00:00`，门 exit 0。真实 XLSX worker、Date/text 边界和多种输入形态均通过。
- 实测：`npm run build` exit 0；`test:v63-q1-historian-outbound`、`test:v63-q1-g1-file-adapters`、`test:v63-q1-g2-lims-adapter` 均 exit 0；主回归 `npm test` 的唯一失败仍为 R3 SG3c-8。独立 `queryTemporal` 运行时门未取得证据（普通 Node 加载受 Electron 主模块依赖阻断），不宣称该条已实跑。
- **存量数据纪律**：本项没有回填旧库；功能测试机若已有 Excel 时序样本，基于旧时间轴的稳态窗/配对结论作废，必须在修复后重新导入再判断。现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go；未执行 Git commit/push。

### R6 · userData 搬迁白名单与失败清理（2026-08-13，ChatGPT 主协调 + 并行执行代理）

- 文件所有权：`src/main/user-data-layout.ts`、`src/main/data-location.ts`、`test/v64-r6-move-safety.js`，并最小校正 `test/v64-a2-data-location.js` 与 `test/v64-a1-product-identity.js` 的旧契约断言。未修改 `package.json` 或迁移；迁移 head 保持 `v90`。
- 修复：显式白名单仅迁移主库、归档库、`ml/`、`db-snapshots/`、备份信任锚和 `logs/`；Chromium `Cache/GPUCache/Cookies/Network/Local Storage/lockfile` 留在源目录且不计入 `skipped`。目标冲突先预检，跨卷 `cpSync` 失败清理目标残留后再回滚已迁项目；`changeDataDir` 对白名单冲突拒绝并包含路径。
- **先红后绿**：修复前 `node test/v64-r6-move-safety.js` exit 1，分别暴露缓存被搬走、部分目标残留、重试静默 skip、冲突未拒绝；修复后 `TC64-MOVE-SAFETY` 5/5 exit 0。
- 实测：`npm run build`、`npx tsc --noEmit` exit 0；`npm run test:v64-a2-data-location` 16/16；`npm run test:v64-a1-product-identity` 11/11；R6 门 exit 0。A1 旧门已按新白名单契约改为断言 `lockfile` 不计入应用数据冲突，未把任意 `.db` 加入白名单。
- 边界：未进行真实 C:→D: 物理卷和应用重启后的现场验收；两者仍由负责人实机确认，不能由 EXDEV 桩替代。现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go；未执行 Git commit/push。

### R4 · 变更集部分提交保护（2026-08-13，Codex 主协调）

- 文件所有权：`src/services/configuration-change-set-service.ts`、`src/renderer/pages/page-config-changeset.js`、`src/renderer/locales/en.js`、`test/v64-r4-partial.js`、`package.json`。服务端按当前真相行合并部分 `after`，仅新行走默认值；渲染层补齐表达式结构化编辑器与工艺作用域、字段类目与备注、系数类型与备注，并把 `RULE` 标签改为「表达式约束」；`CONSTRAINT_RULE` / `GRAPH_REVISION` 的服务端支持与当前变更集 UI 未覆盖关系已写明。未新增迁移、未回填存量，迁移 head 保持 `v90`。
- **先红后绿**：修复前 `node test/v64-r4-partial.js` exit 1，`2/6`，第一组红点按当前错误行为观测到 `process_code=null`、`expr_json` 缺失，随后 FIELD 类目/备注与 ECON 系数类型/备注也被重置；修复后同一门 exit 0，`TC64-CCS-PARTIAL 6/6`。把服务端合并语义回退为“缺失即默认”后，门按原断言转红（`3/6`，`mutationRed=true`）。`test:v62-g4-governance` exit 0（11/11），`npm test` exit 0（1224 通过 / 0 失败 / 33 跳过）。
- 其余门：`npm run build`、`npm run i18n:check`、`npm run design:lint` 均 exit 0；未宣称完整 `npm run verify` 或真实现场/发布验收。现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go；未执行 Git commit/push。

#### ✅ 独立复核补正（2026-08-13，Claude Opus 5）：合并语义打瘫了一条安全断言

R4 的合并语义本身是对的（根治位置正确、门用真实表单 payload 而非 service 夹具），但它**引入了一个只有完整 `verify` 才看得见的安全回归**——`test/v60-external-review-b2.js:173` 的 `dangerous JSON keys must be rejected` 转红。R4 交付时只跑了 `npm test` 主回归，而 b2 属 `verify` 链、不在主回归内，因此没被发现。

- **机制**：该断言把 `JSON.parse('{"__proto__":{…}}')` 经真实 IPC 传给 `configChangeSet:addItem`。**结构化克隆会把这个键剥掉**，服务端实际收到的是**空对象**。合并语义落地前，空 `after` 会在 `nonEmpty(after.name ?? '', 'name')` 处抛错而被拒——**这条防线是偶然的**，靠的是"该域必填字段缺失"；改为以真相行作基线后，空 patch 合并出一份完全合法的 after，非法载荷就此静默通过。
- **顺带更正一条长期误解**：这条断言名叫"危险键必须被拒"，但它实际验的是**非法/空 payload 被拒**——危险键在到达服务端之前就已经没了。名不副实的断言与本轮反复在纠的是同一类问题，故在代码注释里写明真实语义，不改断言名（改名会让它与 b2 里其余同族断言失去对应）。
- **修法（两条都保留）**：①`normalizeAfter` 构造 patch 时**显式拒绝** `__proto__`/`constructor`/`prototype`——不再依赖字段完整性这条偶然防线，直接调 service 的路径（IPC 不会剥离）同样被挡；②**空 patch 一律拒绝**，一个不声明任何字段的变更项本身就没有业务意义。
- 实测：`npm run build` exit 0；`v60-external-review-b2` 由 exit 1 转 **exit 0**；`test/v64-r4-partial.js` 未被打瘫，仍 **6/6 exit 0**。
- **独立反例复核**：把合并语义回退为"缺失即默认"后 R4 门确实 exit 1，但红态表现是 harness 崩溃（`NOT NULL constraint failed: expression_rules.expr_json`，0/1），**与 R4 完成记录所述的"按原断言转红 3/6"不一致**。门能抓到缺陷这点成立，红态不够干净这点按实测登记。

### R7 · IPC 错误字段统一（2026-08-13，Codex 主协调）

- 文件所有权：`src/renderer/pages/page-audit-center.js`、`src/renderer/pages/page-config-changeset.js`、`src/renderer/pages/page-process-graph.js`、`test/v64-r7-errfield.js`、`package.json`。四处失败分支统一经 `gwApiErr(res, fallback)`，真实 `ipcErr` 的 `errorMsg`、`errorCode`、`messageCode` 能抵达用户提示，同时保留旧 `error` 字段回退兼容。
- **先红后绿**：修复前 `node test/v64-r7-errfield.js` exit 1，`1/3`，静态门首先暴露 `audit-center` 裸读 `res.error`，动态门随后只得到 fallback「操作失败」；修复后同一门 exit 0，`TC64-ERRFIELD 3/3`。把四处调用改回裸 `res.error` 后，真实 `ipcErr` 动态断言按原判据转红（`mutationRed=true`）。
- 其余门：`npm run build`、`npm run i18n:check`、`npm run design:lint` 均 exit 0；未宣称完整 `npm run verify` 或真实现场/发布验收。现场继续 `NO_FIELD_CONCLUSION`，发布继续 No-Go；未执行 Git commit/push。
