# ChatGPT 外部源码审查报告（批次 5：经济三件套 / 三层披露 / 证据抽屉 / 数字格式）

> 审查日期：2026-07-27  
> 审查方式：只读；覆盖提示词指定 6 个文件，并向调用链追踪 `economic-calc-service.ts`、`ipc/econ.ts`、preload、经济中心页与相关测试。  
> 对照硬规则：R9（经济边界）、R10（三层披露）、R11（precision_abs 定位数）。

## 头号交付：经济能力真实落点

**结论：实现确有分散，但不能用“分散”解释全部差距；J2/J3/J4 完成记录对关键语义和端到端交付存在夸大。** 基础计价与量纲门主要在既有 `economic-calc-service.ts`，三件套只是薄编排层；J2/J4 有可运行入口，J3 则只有后端查询/公式 API，公式未进入任何经济明细，renderer 也没有逐行下钻或公式管理调用。更严重的是 ACTUAL 与 ESTIMATED 使用同一事实、同一算法，J4 也没有复用 J2 的 ACTUAL 运行。

| 声称能力 | 真实实现位置 | 核验结论 |
|---|---|---|
| 三账枚举、运行/批次三列锚定 | `batch-economic-accounting-service.ts:39-129`；`db-migrations.ts` v52；`ipc/econ.ts:862-879`；`page-economics-center.js:689-728` | **结构实现真实**；但 ACTUAL/ESTIMATED 同调 `calcForTask`，仅标签与 ACTUAL 的“有 batch id”守卫不同，未形成语义分账。 |
| 最小科目、量纲与计价 | `economic-calc-service.ts:261-470,477-660`；`batch-economic-accounting-service.ts:58-117` | **实现分散且真实**；主原料/能耗/产品取任务三张值表并过既有 E2 门，J2 只选每类金额最大行并声明缺项。 |
| 每行成本下钻 | `economic-traceability-service.ts:68-87`；`ipc/econ.ts:882-886`；preload `getBatchRunTrace` | **仅后端查询存在**；全 renderer 无 `getBatchRunTrace` 调用，没有用户可达的逐行下钻。 |
| 转换公式注册、Approved 门、公式版本 | `economic-traceability-service.ts:24-66`；`ipc/econ.ts:889-900` | **孤立 API**；所有经济明细写入都把 `formula_id` 置 null，无正式核算调用 `evaluateFormula`；Approved 可由同一写入者自报姓名直接创建。 |
| 盈亏平衡采购价 | `break-even-purchase-price-service.ts:22-53`；`ipc/econ.ts:903-908`；`page-economics-center.js:709,738-748` | **入口与公式实现真实**；但它实时重跑 `calcForTask`，不读取 J2 的 ACTUAL run/快照，故“严格复用 J2 真实账”不成立。 |
| 企业成本会计 | 全仓关键词和经济服务反查 | **未发现越界实现**；没有结算、财务对账、库存计价、摊销折旧或多币种账务，R9 的永久禁止目前守住。 |

## 总体判断

R9 禁区守住，三层组件的六格、转义和事件委托也基本正确；但经济证据的“账别”和“Approved”主要是可自报标签，J3/J4 未形成宣称的闭环。R10 的 L3 实际只是通用数据血缘，不是六格结论的技术全文；R11 首屏仍可能先以固定两位显示且不自动重绘。

## 发现清单

| 编号 | 严重级 | 文件:行 | 问题 | 触发条件 | 代码证据 | 修复建议 |
|---|---|---|---|---|---|---|
| B5-01 | P0 | `src/services/batch-economic-accounting-service.ts:39-52,72-117`；补充 `economic-calc-service.ts:261-300`、`causal-benefit-attribution-service.ts:51-70` | ACTUAL 与 ESTIMATED 没有事实来源或算法差异，二者都读取同一任务三张值表、同一价格账套并调用 `calcForTask`；ACTUAL 只多检查 `production_batch_id` 非空，连批次状态/工艺关系都不核。任意已绑批次任务可把估算输入贴成 COMPLETE ACTUAL，随后被因果收益链当作真实经济证据。 | 任务挂有任意 batch id，任务值/价格实际仍是估算、计划或当前账套；用户选择“生成 ACTUAL 账”。 | 50-52 行只有 SCENARIO 走不同函数；ACTUAL/ESTIMATED 落入完全相同分支。事实查询只来自 task 值表。下游因果服务仅 JOIN `actual_run_id` 且 `status='COMPLETE'`，不复核事实来源。 | 为账别建立可验证来源契约：ACTUAL 只能从 confirmed 批次的观测/执行事实和生效时点价格快照生成；ESTIMATED 明确从预测/计划值生成；SCENARIO 从基线+有效覆盖生成。把来源种类、批次状态、时间口径和 lineage hash 纳入运行证据，下游复核而非只信列名。 |
| B5-02 | P1 | `src/services/economic-traceability-service.ts:31-55`；补充 `src/main/ipc/econ.ts:889-895` | 转换公式可由持有通用 `econ.edit` token 的同一调用者直接创建为 APPROVED，并从 payload 自填任意 `approved_by`；没有独立审批人、稳定 user id、状态流转或审计原子性。 | 写入者提交 `validation_status:'APPROVED', approved_by:'任意名字'`。 | 服务只检查 `approvedBy` 非空即写 APPROVED 与当前时间；IPC 原样转发客户端字段。现有 J3 测试也直接用字符串 `J3-reviewer` 创建 Approved 版本。 | 创建只能是 DRAFT；审批设独立 handler/capability，审批人来自 `ctx.currentUser()` 稳定 ID，禁止客户端声明身份；至少 enforce maker≠checker，并把 AST hash、版本、理由与审计链同事务写入。 |
| B5-03 | P1 | `src/services/batch-economic-accounting-service.ts:99-110`；`src/services/economic-traceability-service.ts:57-65,73-84` | 转换公式与经济明细没有接线：J2 写每条行时 `formula_id` 固定传 null；全仓没有其他 economic line 写路径调用 `evaluateFormula`。因此 J3 trace 的公式名/版本/status 在正常核算中永远为空，生产 Approved 门不保护实际金额。 | 任意正式 J2 核算，即使字段需要 approved conversion。 | 唯一 `economic_calculation_lines` INSERT 的第 12 个参数是 null；`evaluateFormula` 只被独立 IPC 调用，其返回值不落经济运行。 | 正式核算在 `pricing_eligibility='approved_conversion'` 时必须解析绑定的 Approved formula，验证输入/输出量纲，记录 formula id/version/input hash/result；无绑定或非 Approved 时阻断该行。补“公式改变金额且 trace 可复算”的端到端测试。 |
| B5-04 | P1 | `src/services/economic-traceability-service.ts:68-87`；补充 `src/main/ipc/econ.ts:882-886`、`src/renderer/pages/page-economics-center.js:689-748` | “每行成本可下钻”未形成 UI 交付，且 trace IPC 缺任务实体访问校验。renderer 只列运行汇总，没有任何 `getBatchRunTrace` 调用；任意登录用户若获知 run UUID，可直接读取价格、数量、来源等 C 级经济明细。 | 用户点击经济三账页；或低权限用户调用 preload `getBatchRunTrace(runId)`。 | preload/IPC 已暴露查询，但 handler 只验 UUID并调用 service；不像 listBatchRuns 那样 `ctx.assertEntityAccess('task',...)`。全 renderer grep 仅 preload 命中 trace API。 | 先按 run 反查 task_id，再执行 task read 权限；在经济页为每个 run/line 提供一次点击下钻，并按角色投影敏感字段。未接 UI 前，list.md 不应把“每行可下钻”标为完整交付。 |
| B5-05 | P1 | `src/services/break-even-purchase-price-service.ts:22-50` | J4 没有复用 J2 的 ACTUAL run/价格快照，而是每次实时调用 `economicCalcService.calcForTask`。账套改价、任务值改写或默认激活账套切换后，同一历史批次的采购上限会漂移；未绑批次的任务也可计算。 | 生成过 ACTUAL 账后修改任务值/价格，或直接对未绑生产批次的任务调用 J4。 | 服务只接 task_id/item/rate/book，既不接/查 actual_run_id，也不要求 batch；完成记录声称“严格复用 J2 的真实任务经济账”与控制流不符。 | J4 输入应锚定一个 COMPLETE ACTUAL run，从其不可变明细和封签价格快照反推；输出记录 run id/hash。若提供“基于当前估算”的试算，必须另名并明确 ESTIMATED，不能叫实际盈亏平衡。 |
| B5-06 | P1 | `src/services/batch-economic-accounting-service.ts:19-27,47-52`；补充 `economic-calc-service.ts:510-523,650-658` | SCENARIO 只要求 overrides 有一个有限键，不要求该键属于任务经济绑定或确实改变核算。未知 field_code 会被下层仅记 warning 后忽略，仍可生成与 ESTIMATED 完全相同的 SCENARIO 账。 | overrides 为 `{typo_or_unknown:1}`。 | `asFiniteNumberMap` 接受任意非空 key；`calcWithOverrides` 将未绑定字段加入 `unlinkedFields`，最终只 `warn`，不令 status incomplete；J2 随后仍按标签落 SCENARIO。 | 下层返回 `applied_overrides`；J2 要求至少一个覆盖成功命中并改变有效经济输入，未知/被阻断覆盖应拒绝或显式 INCOMPLETE。快照保存基线值、覆盖值和差异。 |
| B5-07 | P1 | `src/renderer/pages/three-tier-disclosure.js:75-99,137-175`；`src/renderer/pages/evidence-drawer.js:198-270,282-333` | R10 的 L3 “技术全文”实际只带 entityType/entityId/fieldCode 到通用 EvidenceDrawer；抽屉展示来源、变换、消费者，不展示 L2 六格对应的模型资格、OOD、规则命中、区间计算和风险证据。按钮文案把“数据血缘”夸成了“结论技术全文”。 | 从任意三层披露卡点击“查看技术全文”。 | disclosure model 没有六格 evidence payload/refs，只存一个实体锚点；EvidenceDrawer 没有模型/规则/区间/风险渲染区。 | 为每格携带正式 evidence ref，并由 L3 按同一结论快照渲染逐格依据；数据血缘可作为其中一节，不能替代整份技术全文。若仅有血缘，按钮应明确写“查看数据来源”。 |
| B5-08 | P1 | `src/renderer/format-quantity.js:19-20,63-98` | R11 在首次渲染和元数据变更后不稳定：同步 `formatQuantity` 在字典未加载时立刻用固定 `fallbackDecimals=2` 上屏，异步加载只填缓存，不触发 DOM 重绘；缓存也无失效接口。首屏/长会话可能一直显示冒充精度的两位数。 | 应用刚打开首次渲染；或运行期修改 `precision_abs` 后不刷新进程/不手工 prime。 | 探针同一值先输出 `1.23`，`primeQuantityDict({precision_abs:0.1})` 后才输出 `1.2`；现有代码没有订阅/重绘回调。renderer 全仓除 EvidenceDrawer 外没有其他 `formatQuantity` 调用，说明 R11 也未成为全局上屏法律。 | 页面渲染前统一 await 字典准备，或让组件返回可更新节点并在加载/变更事件后重绘；字典写/行业包导入后失效缓存。design-lint 从“基线只降不升”逐步收敛存量，新增 V6 数值展示必须实际调用 formatter。 |
| B5-09 | P1 | `src/services/economic-traceability-service.ts:31-65` | 公式的 `input_schema` 和 `output_dimension` 只是任意 JSON/字符串标签；执行仅检查所声明 key 有有限值，不验证输入单位、量纲齐性、输出 DimensionKey 或有限结果。即使后续接入核算，也不能证明是合法“转换公式”。 | 注册 `output_dimension:'mass'`，AST 实际输出温度/金额或产生极端溢出；输入 schema 伪写单位。 | `parseAst` 只做数值 AST 白名单；`outputDimension` 只检查非空；`evaluateExprNumeric` 结果直接返回裸 number，未调用 E1 Quantity 服务。 | input schema 使用受限结构（字段/单位/量纲），注册时静态量纲检查 AST，输出必须是登记 DimensionKey；执行时构造 Quantity、检查有限值并落输入/输出单位证据。 |

## 已确认的合规点

1. **R9**：范围内没有企业结算、财务对账、库存计价、摊销折旧或多币种账务；J2 快照明确声明只做最小三科目，不替代 ERP。
2. **R10 组件骨架**：`buildDisclosureModel` 恒产出固定六格，缺项显式 `unknown`；L1+L2 默认渲染，L3 不自动展开。
3. **XSS 与事件委托**：目标两个 renderer 组件对动态文本统一走 `escapeHtml`，`gwAction` 在共享组件中对 data 属性做转义并由 document 委托；本轮未确认可利用 XSS 或失效的事件处理器。
4. **证据诚实性**：J2 找不到真实数量血缘时保存 null 并标 `CALCULATED_UNTRACED`，没有伪造 FK；缺最小科目会生成 `DECLARED_MISSING` 行。

## 待核实假设

1. 价格账套是决策快照而非财务真相源，因此固定两位货币显示不直接等同 R11 的字段测量精度；本报告没有把 `_econMoney` 的两位小数单独判为违规。
2. 若产品明确把“ACTUAL”定义为“对任务当前录入值做当前价复算”而非批次实际事实，必须改名并禁止其进入 causal attribution 的实际收益证据链；现有文案和下游均把它当真实账。
3. UUID 不易猜中只能降低 B5-04 的可利用性，不能替代实体授权；运行列表、日志、导出或本地调试都可能暴露 UUID。

## 安全探针结果

探针仅在 Node VM 中执行 renderer 纯函数，不访问数据库或 DOM：

```text
formatQuantity 首次（字典未就绪） = 1.23
同字段 prime precision_abs=0.1 后 = 1.2
ThreeTierDisclosure 缺数据模型 = 固定 6 格，全部 unknown
EvidenceDrawer 空输入 = empty:true，未伪造来源
```

## 实际读取文件与行数

提示词登记与当前源码一致：6/6，合计 927 行。

| 文件 | 行数 |
|---|---:|
| `src/renderer/pages/evidence-drawer.js` | 363 |
| `src/renderer/pages/three-tier-disclosure.js` | 183 |
| `src/services/batch-economic-accounting-service.ts` | 129 |
| `src/renderer/format-quantity.js` | 104 |
| `src/services/economic-traceability-service.ts` | 95 |
| `src/services/break-even-purchase-price-service.ts` | 53 |

补充追踪：`economic-calc-service.ts`、`ipc/econ.ts`、`preload.ts`、`page-economics-center.js`、v52 迁移、J2/J3/J4 测试与 ACTUAL 下游消费点。

## 未覆盖

1. 未用真实多角色 UI 会话动态攻击 trace IPC；权限缺口由 handler 控制流确认。
2. 未构造完整经济临时库复跑未知 SCENARIO override 和价格漂移；相关结论由确定分支与现有测试缺口确认。
3. 未对 renderer 做浏览器 fuzz/CSP 绕过；未发现直接 XSS，不代表所有共享 renderer 组件均已审完。
4. 未改源码、未补测试。

## 修复优先级 Top 5

1. 建立 ACTUAL/ESTIMATED 的真实事实来源边界，阻止标签式 ACTUAL 污染因果证据。
2. 将公式审批改为真实身份/独立状态流，并把 Approved 公式接入经济明细与量纲门。
3. 让 J4 锚定不可变 ACTUAL run，而非实时重算。
4. 给 trace IPC 补任务实体授权并交付用户可达的逐行下钻。
5. 补齐 R10 技术全文与 R11 字典就绪/缓存失效后的可靠重绘。

---

## 修复复验记录（2026-07-27）

本批 9 项已全部修复，状态为 **9/9 已关闭**。

| 编号 | 状态 | 修复结果 |
|---|---|---|
| B5-01 | ✅ | ACTUAL 仅接受 confirmed 同工艺批次、同批次 OBSERVED+VERIFIED/APPROVED 血缘和具 `effective_from` 的价格口径；来源契约与哈希随运行落库，下游因果链复核。 |
| B5-02 | ✅ | 公式注册只能 DRAFT；新增单次 `econ.formula.approve`、稳定用户身份、maker≠checker、审批理由和同事务审计。 |
| B5-03 | ✅ | `approved_conversion` 绑定正式接入经济计算，执行 Approved AST，落 formula id、版本与输入哈希；缺绑定/非 Approved 阻断。 |
| B5-04 | ✅ | trace IPC 先反查 task 再授权；经济页增加逐行追溯入口，并按角色投影敏感字段。 |
| B5-05 | ✅ | J4 改为锚定 COMPLETE ACTUAL run 的不可变明细/封签，不再调用实时 `calcForTask`；结果带 run id/hash。 |
| B5-06 | ✅ | SCENARIO 必须全部覆盖键有效命中且至少改变一个经济输入；快照保存基线、覆盖和差异。 |
| B5-07 | ✅ | 结论技术全文携带六格细节、理由与条件，由统一 EvidenceDrawer 渲染；仅有血缘时明确标为“查看数据来源”。 |
| B5-08 | ✅ | 字典未就绪时显示等待态而非固定两位；提供就绪事件与失效 API，字典/图谱/行业包写入后触发重载。 |
| B5-09 | ✅ | 公式 schema 限定输入单位/量纲和输出单位；注册时静态推断 AST 量纲，执行时验证有限结果并落单位证据。 |

复验证据：v57 四路径迁移、`test/v60-external-review-b5.js`、更新后的 J2/J3/J4/C3a 回归均通过；完整 `npm run verify` 退出码 0（主回归 **1221/0/29**），`npm run test:ui` **0 失败、1 条既有环境性 init-admin 警告**。
