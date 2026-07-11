# V5.3 推演闭环 + 规则引擎 2.0 · 任务状态源（list.md）

> **✅ 战线已收官（2026-07-12）**：全部 16 项（T1-T5 / E1-E3 / X1-X5 / W1-W3）完成，最终基线 802/0/18、verify 全绿；迁移用至 **v21**（下一版 v22）。⏸ 暂缓项（机理基线增强/反哺飞轮增强/推演族聚合卡）待用户需求样例后另行立项。

> **立项**：2026-07-11（基于[《全局系统审查报告_2026-07-11》](../V5.2/全局系统审查报告_2026-07-11.md)与[《工艺推演中心与全系统专业审查报告_2026-07-11》](../V5.2/工艺推演中心与全系统专业审查报告_2026-07-11.md)第四节）
> **定位**：功能小专项——把放大推演从「一次性预估工具」升级为「可校准推演台」，把规则引擎教会表达真实工艺知识。**不越红线**：单机·非实时、零新 Python 端点、禁 React/Vue/Angular、渲染层 UX 五公约、i18n 即时翻译。
> **状态图例**：⬜ 待领 / 🔄 进行中 / ✅ 已完成 / ⏸ 暂缓 / ⚠ 需复核
> **协作规则**：本文件是 V5.3 唯一任务状态源；领项即占位（⬜→🔄），完工即更新（🔄→✅）并在文末追加完成记录。完工门 `npm run verify`（tsc + 回归 + i18n + design-lint + secret-scan）；涉迁移项必须带 SM 回归且遵守 db-migrations.ts `VERSIONED_MIGRATIONS` 唯一入口（版本连续递增，legacy 基线勿动）。
> **前置提醒（发布阻断，独立于本战线）**：V5.2 F6 外部收尾（云端历史密钥轮换/吊销、正式版本号与许可证分发口径）仍待用户处置，先于任何新版本发布。

---

## 〇、执行顺序与并行规则

**顺序**：T1 → T2（共用一个迁移版本包，先后落列）→ T3/T4/T5 可并行 → E1 → E2/E3 → X 系穿插填充。
**并行规则**：同一时间最多两条线（一条后端线 + 一条渲染线）；T1/T2 与 E1 均动 scaleup-service / rule-engine 核心，**不得与同文件任务并行**。
**迁移纪律**：T1+T2 的新列合并进**同一个** `VERSIONED_MIGRATIONS` 版本包（scaleup_runs 加 5 列一次到位），避免连续两版琐碎迁移。

---

## 一、模型分工与红线

| 模型 | 本战线职责 | 红线 |
|------|-----------|------|
| **Fable 5** | 方案定稿、验收标准、状态源维护、E1 表达式安全边界评审 | 不直接替代源码证据 |
| **GPT5.5** | 后端服务改造、导出链路、指标/审计脚本、性能优化 | 默认不碰 `src/renderer/**` |
| **Opus 4.8** | 迁移包、表达式求值安全面（E1）、跨层契约 | 迁移/安全改动必须带回归 |
| **Sonnet 4.6** | 渲染层全部 UI、DOE 接力、结构化表达式编辑器 | 守 UX 五公约与 i18n 三铁律；不自造框架 |
| **Codex** | 收尾语义核验、交付前专项回归 | 不以门禁全绿替代语义核验 |

---

## 波次 T · 推演闭环（放大推演中心 → 可校准推演台）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| T1 | **推演溯源固化 + 基准任务可选**：`scaleup_runs` 加 `basis_task_id`/`model_version`/`ci_k_used`/`extrapolation_limit_used` 四列（与 T2 的 `actual_json` 合并同一迁移版本包）；`runScaleup`/`assessRisk` 敏感度/`assessEcon`/`makePredictMeans` 四处 `ORDER BY id DESC LIMIT 1` 改为「可选指定基准任务，默认最近」并把实际所用 task_id 落库；推演向导加基准任务下拉（人语显示 task_name+日期，默认最近）；推演记录卡展示溯源信息 | src/main/db-migrations.ts / scaleup-service.ts / ipc/scaleup.ts / preload / page-scaleup-center.js / test | 🛡Opus（迁移+服务）+ 🎨Sonnet（UI） | ✅ Opus 后端 + Sonnet UI 双半边完成 | 2 |
| T2 | **实测回录 + 预测命中率**：`scaleup_runs.actual_json`（{field_code:{value,measured_at,source_task_id}}）+ `verified_at`；推演记录卡加「回录实测」入口（结构化行编辑，支持从 to 级指定任务一键带入产品结果值，禁裸 JSON）；回录后卡片并排展示 预测均值±CI vs 实测值 + 是否落于 CI 内；驾驶舱加「预测命中率」卡（实测落 CI 内比例 + 样本数，样本 <3 显示数据不足而非百分比）；命中率联动 `scaleup_ci_k` 校准提示（仅提示建议值，不自动改） | db-migrations.ts（与 T1 同包）/ scaleup-service.ts / ipc + preload / page-scaleup-center.js / test | 🛡Opus（迁移+服务）+ 🎨Sonnet（UI） | ✅ Opus 后端 + Sonnet UI 双半边完成 | 2.5 |
| T3 | **设备越限筛查局部化 + 单位归一**：`assessEquipmentRisk` 改为优先经 `cp_graph_node_metrics.field_code→node_id` 定位字段所属设备，仅对该节点及邻边做包络比对（找不到绑定回退现有全图最小值，保留保守性并在 flag 上注明匹配方式）；压力/温度候选值与设计值先过 `unit_conversions` 归一到 base 单位再比较（跨量纲仍按现有口径报错/跳过），消除「假定 MPa/°C 同单位」warning 的适用面 | scaleup-service.ts / test | 🔴 Fable 方案 + ⚙GPT | ✅ | 2 |
| T4 | **放大可行性报告导出**：复用既有 report-service PDF/Word 链路，把单条 run 的 predict（含 CI/OOD）+ risk + econ + π 相似 + 拓扑差异摘要 + 溯源信息（T1）一键导出「放大可行性评估报告」；导出文案跟随语言；免责声明（不替代财务核算与工程评估）固定入页脚 | report/local-report-service / ipc / page-scaleup-center.js / test | ⚙GPT（后端）+ 🎨Sonnet（入口按钮） | ✅ | 1.5 |
| T5 | **scaleup→DOE 接力**：风险 Tab 敏感度结果区加「转 DOE 战役」按钮：预填 process_code（from 级绑定工艺）、objective（首个预测目标）、因子（敏感度 Top≤5 字段及其 industrial_limits 区间）跳转 DOE 新建弹窗；DOE 侧只加预填入口不改算法；反向（DOE 完成→提示回放大中心）仅 toast 引导 | page-scaleup-center.js / page-doe-center.js / test（静态接线断言） | 🎨Sonnet | ✅ | 1 |

---

## 波次 E · 规则引擎 2.0（跨字段/条件规则）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| E1 | **表达式约束类型（服务层）**：`constraint_type` 新增 `expression`；规则携带 `expr_json`（结构化 AST：字段引用/常量/算符 + - * / 比较 且或非，**不接受自由文本表达式**）；求值复用既有 `evaluateComputeExpr`（prop-correlation-service）或按其模式实现受限求值器——**安全红线：无 eval/Function，字段引用仅允许当前任务上下文已有 field_code，未知字段=规则跳过并 loud warning**；双道拦截（checkMLOutput/checkRestoredRecommendations）消费表达式规则，违规记录含表达式人语描述；违反表达式规则的判级沿用 hard/soft 语义 | rule-engine-service.ts / prop-correlation-service（如需导出助手）/ db（rules 表加列走迁移包）/ test | 🔴 Fable 方案评审 + 🛡Opus | ✅ Opus 主体 + Fable 收尾 07-11 | 2.5 |
| E2 | **规则中心结构化表达式编辑器**：字段下拉（人语 gwFieldLabel + 编码次要标注）+ 算符选择器 + 常量输入拼装 AST，实时预览人语描述（如「反应温度 必须 > 夹套温度 + 5」）；**守公约②③：禁手打编码、禁裸表达式文本框**；已有单字段区间规则 UI 不动 | page-rules-center.js / en.js / test（UI 冒烟） | 🎨Sonnet | ✅ | 2 |
| E3 | **表达式规则消费接线 + 回归**：What-if 结果面板与 scaleup 风险 Tab 透出表达式规则违规（复用双道拦截返回体，不重复实现求值）；SM 回归段覆盖：跨字段规则命中/未知字段跳过 loud/AST 非法拒存/hard 阻断 soft 告警四路径 | whatif-service.ts / scaleup-service.ts / test/run-tests.js | ⚙GPT | ✅ | 1.5 |

---

## 波次 X · 系统级收尾小项（穿插填充，无相互依赖）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| X1 | **诊断症状与字段体系对齐**（全局报告 S-2）：驳回打标 Drawer 加可选「关联字段」下拉（写 causal_edges 时随标签挂 field_code）；diagnosis 症状清单双索引（标签文本 + field_code），同字段不同表述聚合展示；存量标签提供一次性「对齐建议」只读清单（不自动改写历史数据） | page-decision-center.js（打标 Drawer）/ diagnosis-service.ts / ipc/rule.ts / test | 🎨Sonnet（UI）+ ⚙GPT（服务） | ✅ | 2 |
| X2 | **经济全表聚合优化**（S-6，1.02s@100万）：按 P2 慢查询报告结论做 keyset 分页或按任务增量物化（二选一，以最小改动过 10 万级 <200ms 为验收）；不改业务口径 | economic-calc-service.ts 或相关仓库 / scripts/slow-query-sample.js 复测 | ⚙GPT | ✅ | 1.5 |
| X3 | **驾驶舱跨中心接力链接**（S-3 余项）：What-if 结果面板加「转放大推演」（携带工况点提示，仅导航+toast，项目选择由用户完成，仿 openScaleupWithProcess 既有模式）；驾驶舱场景卡补齐推演族互链 | page-decision-center.js / page-dashboard.js / test（静态接线） | 🎨Sonnet | ✅ | 1 |
| X4 | **平台表消费审计脚本**（S-4 制度化）：扫描 unit_conversions/field_type_dimensions/substance_safety_props/substance_molar_mass 的读取调用点，产出「谁建的谁在用」清单入 metrics/；零消费表标红；并入 arch-metrics 或独立脚本均可，报告模式不阻断 | scripts/ + docs/V5.3/metrics/ | ⚙GPT | ✅ | 0.8 |
| X5 | **结果 JSON 轻量 schema 断言**（S-7）：predict_json/risk_json/econ_json/actual_json 落库前做键存在性断言（缺关键键抛错不静默），断言函数集中一处供 scaleup/whatif 复用 | src/services/schemas/ 或 scaleup-service.ts / test | ⚙GPT | ✅ | 0.8 |

---

## 波次 W · 扩展项（2026-07-11 用户要求把原「暂不纳入」可行部分纳入；经 Fable 分类后立项）

> 排序在 T/E/X 之后执行；W3 依赖 E1/E2。全部动 run-tests.js 尾部，继续守串行纪律。

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| W1 | **HAZOP 引导词全量化**：GUIDEWORD_MAP 扩展至标准七引导词（no/more/less/as well as/part of/reverse/other than），按参数类适用性映射并可配置（settings 或表，二选一最小实现）；导出报告注明引导词覆盖范围 | hazop-service.ts / page-safety-center.js（如需下拉）/ test | ⚙GPT | ✅ | 1.5 |
| W2 | **Sobol 受限模式**：全局敏感度在 Morris 之外增加 Sobol 一阶指数可选法（Saltelli 采样，TS 侧调 predictEphemeral，零新 Python 端点）；**硬预算 cap：字段 ≤4、总调用 ≤300**，超限报错并引导用 Morris；默认仍 Morris，UI 仅加方法选择 | scaleup-service.ts / page-scaleup-center.js（方法下拉）/ test | 🛡Opus（算法）+ 🎨Sonnet（下拉） | ✅ | 2 |
| W3 | **表达式自由文本语法糖**（依赖 E1/E2）：编辑器之上加「输入一行公式 → 安全解析为 AST」——自研 tokenizer/parser，token 白名单（字段名/数字/算符/括号），**无 eval/Function**，解析产物仍走 E1 的 AST 校验；解析失败给人语错误定位；字段名支持中文 field_name 匹配到 field_code（多义时要求用户从候选中选） | 共享 parser 模块 / page-rules-center.js / test | 🎨Sonnet 实现 + 🛡Opus 安全评审 | ✅ | 1.5 |

**分类说明（用户 2026-07-11 要求纳入原排除项，Fable 复核结论）**：

| 原排除项 | 处置 | 理由 |
|------|------|------|
| HAZOP 七引导词 / Sobol / 自由文本表达式 | ✅ 纳入 = W1/W2/W3 | 技术可行，各带安全/预算护栏后风险可控 |
| 机理模型增强 | ⏸ 待需求样例 | 有界替代 = 给 ml/baselines.py（既有灰箱模块，非新端点）加关联式，但**机理公式是领域知识**，需用户提供目标工艺的具体关联式清单才能做，不能凭空编造；给出清单即立项 |
| 反哺飞轮增强 | ⏸ 待需求明确 | 需用户指明具体增强点（语料筛选 UI？导出格式？评审流？）再拆任务 |
| 合并四个推演页 | ⏸ 不做合并，替代已在轨 | 与 V5.1 已定「单驾驶舱+场景切换」产品决策冲突；T5/X3 接力已打通动线；仍嫌分散可在驾驶舱加"推演族"聚合场景卡，提需求即立项 |
| CFD / 实时数据 / 完整数字孪生 | ❌ 维持排除 | CLAUDE.md 永久规则 #6（完整数字孪生永久禁止）+「单机·非实时」产品边界；除非用户明确修改永久规则 |

---

## 暂不纳入 V5.3 的事项（分类后余项）

| 事项 | 原因 |
|------|------|
| CFD / 实时数据 / 完整数字孪生 | 永久红线（CLAUDE.md 规则 #6 + 单机·非实时边界） |
| 机理基线增强 / 反哺飞轮增强 / 推演族聚合卡 | ⏸ 待用户给出需求样例后立项（见波次 W 分类说明） |

---

## 完成记录

> 格式：`- YYYY-MM-DD · ID · 模型 · 摘要 · 验证`

- 2026-07-11 · E1 · Opus 4.8（主体）+ Fable 5（收尾） · 规则引擎 2.0 表达式约束服务层落地。新建 `src/services/expression-rule-service.ts`：受限布尔 AST（field/const/bin/not，op 白名单 + - * / 比较 且或非）的 validateExprAst（节点≤50/深度≤10/**静态类型推导根须布尔**，非法拒存中文报错）/ evaluateExprAst（缺字段/除零抛 ExprEvalSkip → 整条规则跳过 + loud warning，== 用 1e-9 容差，无 eval/Function）/ describeExprAst（人语化：字段中文名 + 「必须大于/且/或」文言）/ CRUD + checkExpressionRules（按 process_code NULL=全局 + 同工艺过滤，违规带 severity/人语描述/字段值快照）。迁移 v19 新建 `expression_rules` 表（独立表最小侵入，既有单字段区间规则零变化）。`rule-engine-service.ts` 双道拦截接入：第一道上下文=任务当前值叠加预测值、第二道叠加建议区间**中点**，hard 翻 passed=false / soft 仅告警，跳过警示并入 summary 不静默。IPC `rule:listExpressionRules/saveExpressionRule/deleteExpressionRule`（delete 走 Capability 二次确认，已入 HIGH_RISK_OPS）+ preload 同步 + 审计留痕。SME1 6 例（AST 四类拒存/CRUD 拒存/求值三态/双道 hard/soft/中点语义）；SM2 迁移演练同步加固：场景1 改「最新包产物登记表」（未登记新版本 loud 失败）、场景2 显式钉死 v16→v17 重复列硬停（对后续新版本永久稳定）。Opus 子代理因会话额度中断于收尾，Fable 补 preload 三通道/错误码修正（INTERNAL_ERROR/SCHEMA_VALIDATION_FAILED）/SME1/SM2 加固 · 验证：`npm run build` 零错误，`npm test` 752/0/18，`npm run verify` 全绿（i18n 0 缺失 / design-lint 未上升 / secret-scan 通过）。**给 E2（Sonnet UI）契约**：`window.api.rule.listExpressionRules(processCode?)→ExpressionRuleView[]（含 expr AST + description 人语）/ saveExpressionRule({id?,name,process_code?,expr,severity,enabled?})（校验失败 SCHEMA_VALIDATION_FAILED 中文消息）/ deleteExpressionRule(id, capabilityToken)`；AST 形状见 expression-rule-service.ts 头注释。
- 2026-07-12 · X1 · GPT（服务）+ Sonnet 5（UI）· 诊断症状与字段体系对齐（V5.3 收官项）。服务半边（commit 5725609）：迁移 **v21** `causal_edges` 加可空 `field_code` 列（历史行 NULL 不动，LATEST_PACK_ARTIFACTS 已登记）；打标写入走 `rejection_tags_json` 每条 tag 可选 `field_code`（rule:decide 透传，ON CONFLICT 用 COALESCE 保护既有关联）；`ml.updateBbn` 加第四可选参；症状清单双索引（field_code 聚合优先/历史文本回退，`matched_by` 标注）；只读接口 `diag:alignmentSuggestions`（历史无码标签 × field_dictionary 对齐候选，不改写数据）；SMX1 三例。UI 半边：打标 Drawer 每条已选标签旁可选「关联字段」下拉（dict.listFields 人语名主/编码次标注，默认不关联，未选不带键）；诊断向导 Tab（page-ml-monitor.js）加「历史标签对齐建议」只读清单（gw-card 容器+「仅为建议清单」说明+空态，全程无写操作）；en.js 补 9 条；SMX1-UI 静态断言 3 例 · 验证：`npm test` 802/0/18（Fable 复跑确认）、`npm run verify` 全绿。**至此 V5.3 全部 16 项（13 立项 + 波次 W 3 项）完成，战线收官。**
- 2026-07-12 · X5 · GPT · 新建集中断言模块 `src/services/schemas/scaleup-json-schemas.ts`：predict_json/risk_json/econ_json/actual_json 四类 JSON 落库前键存在性断言（缺关键键抛中文错误含键名与 JSON 类别，宽松策略允许扩展键），scaleup-service 全部写入点接线（What-if 不写 scaleup_runs 经核实无需接线）；只管新写入不校验历史行；SMX5 六例 · 验证：`npm test` 796/0/18（Fable 复跑确认）、`npm run verify` 全绿（commit d5f13ed）。
- 2026-07-12 · W1 · GPT · HAZOP GUIDEWORD_MAP 扩展至标准七引导词（no/more/less/as well as/part of/reverse/other than，中英文名与说明齐全）；按参数类默认适用矩阵（温度无 no、reverse 仅流量/压差等）并支持 app_settings JSON 配置覆盖；**迁移 v20** `hazop_studies` 加 `guideword_coverage_json` 列——每份研究落覆盖范围快照，防全局配置变更篡改历史报告（`LATEST_PACK_ARTIFACTS` 已合规登记 v20，登记表制度首次对外部模型生效）；page-safety-center.js 最小 UI；SMW1 四例 · 验证：同上全绿（commit ce98d31）。
- 2026-07-12 · X3 · Sonnet 5 · 驾驶舱跨中心接力：What-if 结果面板（page-economics-center.js）加「转放大推演」按钮——仅导航+toast「已从 What-if 携带工况上下文，请选择目标项目」，复用既有 `openScaleupWithProcess(processCode)` 跨中心导航（与 page-feedback-center.js「放大对照」同模式），工艺未绑定时人语报错不跳转；page-dashboard.js 放大/实验两张场景卡互补「进入实验中心/进入放大中心」outline 入口闭合推演族互链（含空态）；en.js 补 3 条；SMX3 静态断言 5 例（含「不自行 switchPage、委托既有导航」的显式断言）· 验证：`npm test` 789/0/18（Fable 复跑确认）、`npm run verify` 全绿。
- 2026-07-12 · W3 · Sonnet 5（实现）+ Fable 5（安全评审+修复） · 表达式自由文本语法糖：新建渲染层共享模块 `expr-free-text-parser.js`（自研 tokenizer + 递归下降 parser，纯函数无 eval/Function，双导出 window/module.exports 供浏览器与 Node 测试共用）；文法优先级 or<and<not<比较<加减<乘除<括号，中文算符别名（且/或/非）归一白名单 op；字段名 name/code 双向精确匹配三态（唯一→field 节点/多义→暂停返回候选弹选/零命中→人语报错）；结构校验镜像后端（MAX_NODES=50/MAX_DEPTH=10/根须布尔）；UI 快捷输入区解析成功走 `_exprDecompile` 回填结构化条件行（**产物不直存**，仍需用户确认保存，代码注释已写明不违反 UX 公约③）；en.js 补 28 条。**安全评审结论**：无动态执行面、token 白名单闭合、错误消息回显用户输入全 escapeHtml、overrides 只来自字典候选点击——通过；发现并修复一处爆栈缺陷（超深括号嵌套在递归下降阶段先于 MAX_DEPTH 校验触发 RangeError 绕过人语错误通道 → 增设 MAX_TOKENS=200 tokenize 后拦截）。SMW3 10 例（行为级 9 + eval 静态断言，含 3000 层括号炸弹用例）· 验证：`npm test` 784/0/18、`npm run verify` 全绿。
- 2026-07-12 · W2 · Opus 4.8 · 全局敏感度新增 Sobol 一阶可选法（默认仍 Morris，既有路径零变化）：Saltelli A/B/AB_i 采样 + Jansen 估计式 `S1_i=(V−mean[(g(B)−g(AB_i))²]/2)/V`（AB_i=A 行第 i 列换 B，解析函数 f=X1+2X2 验证 S1=[0.211,0.801] 对齐理论 [0.2,0.8]），截断 [0,1]、负小值归零置 estimate_noise；硬预算 cap `deriveSobolSampleSize` 反推 N=floor(300/(k+2))，k>4 或预算不足抛中文错误引导 Morris 不静默降级；复用 predictEphemeral 零新 Python 端点、复用 `scaleup:globalSensitivity` 通道加可选 method 参（向后兼容）；UI 方法下拉 + Sobol S1 面板复用条形图样式；en.js 补 11 条；SMW2 六例（预算校验/N 反推/解析验证/默认 Morris/下拉静态×2）；无迁移（v20 仍空闲）· 验证：`npm test` 774/0/18（Fable 复跑确认）、`npm run verify` 全绿。
- 2026-07-12 · T4（前端半边）· Sonnet 5 · `page-scaleup-center.js` run 卡操作区新增「导出报告」按钮（只读导出不受 canManage 门控）：`scaleupShowExportReportModal` 轻量弹窗二选一 → `scaleupExportFeasibilityReport(runId, kind)` 调后端取报告结构后走既有 `report.exportPdf/exportDoc` 通道写出，成功 toast 路径、失败 toast 中文 message、loading 态 try/finally 恢复；en.js 补 4 条（其余复用既有 key）；SMT4-UI 静态断言 3 例 · 验证：`npm test` 768/0/18（Fable 复跑确认）、`npm run verify` 全绿。T4 前后端齐 → 整项 ✅。
- 2026-07-12 · E3 · GPT · 表达式规则消费接线：`whatif-service.ts` What-if 结果返回体并入 `ruleCheck`（复用 rule-engine 双道拦截返回体，不重复实现求值），`page-economics-center.js` What-if 结果面板新增 `_econWhatIfRuleCheckHtml` 违规透出（硬约束红标/软约束黄标，escapeHtml + t 齐全）；`scaleup-service.ts` 风险评估并入表达式规则违规 flag。SME3 四路径回归（跨字段命中/未知字段 loud 跳过/非法 AST 拒存/hard 阻断 soft 告警）· 验证：Fable 复跑 `npm test` 765/0/18、`npm run verify` 全绿。
- 2026-07-12 · T4（后端半边）· GPT · `scaleup-service.ts` 新增 `buildFeasibilityReport(runId)`：七章节（溯源/预测/设备风险/经济/π+拓扑/实测对比/结论限制）+ 免责声明页脚 + 双语跟随（返回体 `ScaleupFeasibilityReport{title,file_name,html,sections,disclaimer}`）；IPC `scaleup:exportFeasibilityReport`（license+auth 校验）+ preload `window.api.scaleup.exportFeasibilityReport(runId)`；文件写出复用 `report.exportPdf/exportDoc` 不新造导出栈；SMT4 离线断言 · 验证：同上 765/0/18 全绿。入口按钮（Sonnet）另记。
- 2026-07-12 · E2 · Sonnet 5 · 规则中心新增「表达式约束」标签页（与既有约束规则/物理极值并列，既有 UI 零改动）：列表区（名称/作用域/人语描述/severity 红黄标签/启用开关/编辑/删除，空态引导）；结构化条件行编辑器（字段下拉 dict.listFields 人语名优先 + 可选算术 ±×÷ + 比较符 + 右操作数，多行且/或连接，**无裸表达式文本框/无手打编码**）；`_exprBuildFullAst` 组装嵌套 AST 提交 saveExpressionRule；编辑期 `_exprDecompile` 反解析（无法反解的复杂 AST 给中文提示拒开编辑器，不暴露裸 JSON）；实时人语预览 `_exprDescribeNode` 措辞对齐后端 describeExprAst；删除走 `requestCapabilityToken('rule:deleteExpressionRule')` 二次确认；作用域下拉 graph.listProcesses。en.js 补 33 条 key。SME2 静态断言 6 例（三通道调用/无裸输入/AST 组装路径/字典人语/token 删除/预览对齐）。过程中自查修复 3 处 H4 内联事件字符串参数未 gwOnArg 违例 · 验证：`npm run build` 零错误，`npm test` 758/0/18（Fable 复跑确认），`npm run verify` 全绿。
- 2026-07-11 · INIT · Fable 5 · 依据两份 2026-07-11 审查报告立项 V5.3：波次 T（推演闭环 5 项）/ 波次 E（规则引擎 2.0 三项）/ 波次 X（系统级收尾 5 项），共 13 项 ~21 人天；明确执行顺序 T1→T2→(T3/T4/T5)→E1→(E2/E3)、迁移合包纪律与表达式安全红线 · 文档项，未运行代码验证。
- 2026-07-11 · X2 · GPT · 新增 v18 `idx_task_metric_values_field_value(field_code, actual_value)` 覆盖索引，保持经济全表 `GROUP BY field_code / COUNT / AVG(actual_value)` SQL 与口径不变；SMX2 覆盖索引存在性及逐字段 COUNT/AVG 与旧行级聚合等值。`slow-query-sample`：10 万行 29.826ms→5.131ms，100 万行历史 999.663ms→96.319ms · `npm run build`、`npm test`（742/0/18）、`npm run verify` 全绿。
- 2026-07-11 · X4 · GPT · 新增无依赖静态扫描器 `scripts/platform-table-usage.js` 与 `npm run audit:platform-tables`；按 main/services/repositories/renderer 分层统计四张平台表的读取、非种子写入、`db-seeds-platform.ts` 种子及建表点，输出 Markdown/JSON 明细和 file:line 消费模块清单；零消费表结论标红。当前识别 `substance_molar_mass` 仅种子/建表、无业务读取，其余三表已消费；结论区逐表给出接入建议，`unit_conversions` 明确指向已立项的 T3、勿重复领 · `node --check scripts/platform-table-usage.js`、`npm run audit:platform-tables`、`npm run verify` 全绿。
- 2026-07-11 · T1 · Opus 4.8（后端）+ Sonnet 5（UI）· 后端：`db-migrations.ts` 新版本包给 `scaleup_runs` 加 `basis_task_id`/`model_version`/`ci_k_used`/`extrapolation_limit_used`；`listBasisTasks(projectId, fromLevel)` 按绑定工艺取最近 20 个任务（时间倒序，未绑定工艺阻断报错 `LIST_BASIS_TASKS_FAILED`）；`getLevelCurrentValues` 加可选 `taskId` 参数按指定基准任务取值；`runScaleup` 加可选 `basis_task_id`，任务与工艺不符时 `ok:false`（`SCALEUP_FAILED`）。UI：`page-scaleup-center.js` 推演向导「从级别」后加「基准任务」下拉（`scaleupLoadBasisTasks` 人语显示 `task_name · 日期`，默认选最近一条，无任务时禁用态提示 `该级别暂无任务`；`scaleupOnBasisTaskChange` 无参 handler 仅重载工况字段表）；`scaleupRun` 收集 `basis_task_id`（`isFinite` 判空，未选不传，保持后端默认行为）；`scaleupRenderRunsBox` 每张 run 卡按需展示「基准任务」（优先用已加载的 `_scaleupBasisTasksMap` 兜底人语名，不逐 run 发请求）/「模型版本」/`ci_k_used`+`外推上限` 合并次要标注，历史 null 行不显示空标签；en.js 同步补 `该级别暂无任务`/`外推上限` 两条 key · 验证：`npm run build`（tsc 0 错）/ `npm test` 726/0/18（含新增 SMT1 后端 3+1 跳过、SMT1-UI 前端静态断言 4 例，均通过，无回归）/ `npm run i18n:check` 0 缺失 / `node scripts/design-lint.js` 0 上升，四门齐过。
- 2026-07-11 · T2 · Opus 4.8（后端，此前已交付）+ Sonnet 5（UI）· 后端半边（`scaleup-service.ts` `recordActuals`/`getActualCandidates` + IPC/preload + SMT2 后端测试 5 例）此前已落地全绿。本次交付 UI 半边：`page-scaleup-center.js` 推演记录卡加「回录实测」入口（`canManage` 门控，`scaleupShowActualsModal(run.id)` 弹出结构化行编辑表——目标字段走 `gwFieldLabel` 人语显示、预测均值±CI 只读展示、实测值/测定日期为 number/date 结构化输入，禁裸 JSON；弹窗顶部「从任务带入」调 `getActualCandidates` 回填候选值并 toast 来源任务，失败仅提示不阻断手工输入；保存走 `ensureScaleupToken` + `recordActuals`，按钮 loading 态 try/finally 恢复，后端错误消息原样 toast）；run 卡新增预测 vs 实测对比（命中 `ci_low≤actual≤ci_high` 打 `gw-tag success`，未命中打 `danger`；已回录的 run 卡头加「已回录」标签 + `verified_at` 日期，未回录 run 不变）；驾驶舱新增「预测命中率」卡（`_scaleupRenderHitRateCard` 消费 `projectSummary.hit_rate`，`samples<3` 显示「数据不足」，否则显示百分比 mono-num（≥80% success/<80% warning 色）+ hits/samples 明细 + `ci_k_hint` 提示文案）；新增 `_scaleupRunsCache` 缓存 run 行供弹窗直接取数，不重复拉取；事件绑定沿用既有数字 id 直接拼接模式（无 H4 违例）；en.js 同步补 18 条新 key（`预测命中率`/`回录实测`/`实测`/`已从任务「{name}」带入 {n} 个候选值` 等，`{name}`/`{n}` 命名参数） · 验证：`npm run build`（tsc 0 错）/ `npm test` 735/0/18（新增 SMT2-UI 静态断言 4 例全通过，无回归，基线 731→735）/ `npm run i18n:check` 0 缺失 / `node scripts/design-lint.js` 0 上升 / `npm run verify` 全绿（含 secret-scan）。
- 2026-07-11 · T3 · GPT · `assessEquipmentRisk` 从“每个候选字段对整张目标图谱取最小设计压力/温度”改为优先按 `cp_graph_node_metrics.field_code→node_id` 定位：命中字段仅比较所属设备自身温度约束及其相邻边设计包络，避免反应器工况被远端低压仪表/管线误报；未绑定字段仍回退全图最小值以保留默认保守性。风险 flag 新增 `match=node_bound|global_min`、定位说明及 `unit_normalized`；候选字段单位与 MPa/℃ 设计约定经 `unit_conversions` 折算至 base 后比较，未登记单位维持旧直接比较但逐字段告警，跨量纲字段跳过并告警；物质闪点/自燃点段保持原逻辑。SMT3 离线自清理覆盖局部邻边、全图回退、kPa→Pa 归一、未登记单位兼容四例 · 验证：`npm run build`、`npm test`（746/0/18）、`npm run verify` 全绿。
- 2026-07-11 · T5 · Sonnet 5 · scaleup→DOE 接力（纯前端，未改后端/IPC/算法）。`page-scaleup-center.js`：`scaleupRenderRiskResult` 增 `opts` 参数，敏感度结果区之后按需（`opts.canManage` 且因子非空）渲染「转 DOE 战役」按钮；新增 `_scaleupRelayFactors(top3, risk)` 统一取因子——Morris `top3` 优先按 `mu_star` 降序，否则回退 `risk.sensitivity` 按 `rank` 升序，去重取 Top≤5 `field_code`；因子/from_level/objective（`predict_json` 首键）存入 `_scaleupRiskRelayCtx[run_id]`（渲染期副作用赋值，规避内联事件字符串插值）；`scaleupTransferToDoe(runId)` 按 `_scaleupDetailCache.levels[from_level].process_code` 解析绑定工艺，未绑定/无预测目标均 toast 中止（优雅降级，不跳转），成功则组装 `window._doeRelayContext = {process_code, objective, factors, source:'scaleup'}` 并 `switchPage('page-doe-center')`；新增模块级 `_scaleupDetailCache`（`renderScaleupCenter` 每次拉取项目详情后缓存，供接力解析工艺绑定，不重复请求）。`page-doe-center.js`：`renderDoeCenter` 渲染完成后检测 `window._doeRelayContext.source==='scaleup'`，`canManage` 时以 `setTimeout` 打开 `doeShowCampaignModal(_relayCtx)`，**读取后立即清空** `window._doeRelayContext = null`（防刷新残留）；`doeShowCampaignModal` 增可选 `prefill` 参数——按 `prefill.process_code`/`prefill.objective` 给工艺/目标字段下拉打 `selected`（找不到匹配项时该下拉退化为未选中，不阻断，仍是普通新建弹窗），`prefill.factors` 仅作只读 `gw-tag` 提示（因新建战役表单本无因子输入字段——`suggestNext` 时才按 `process_code` 自动从字段字典 `safe_range` 生成可调区间，故未新造只读接口，符合「照现有机制预填」要求）；全程只预填不自动提交，用户仍需人工点击「创建」。en.js 同步补 7 条新 key（`转 DOE 战役`/`携带绑定工艺…`/`该级别尚未绑定工艺…`/`来自放大推演的敏感度因子…` 等）。`test/run-tests.js` 新增 SMT5 静态断言 5 例：按钮与接力上下文组装（canManage 门控 + 数字参数 onclick，非字符串插值）、因子排序函数（mu_star 降序/rank 升序 + Top≤5 裁剪）、`scaleupTransferToDoe` 中止路径与上下文字段完整性、DOE 侧消费后立即清空且不直接调用 `doeCreateCampaign`、`doeShowCampaignModal(prefill)` 预填且未新造写接口 · 验证：`npm run build`（tsc 0 错）/ `npm test` 740/0/18（新增 SMT5-1~5 全通过，无回归，基线 735→740）/ `npm run i18n:check` 0 缺失 / `node scripts/design-lint.js` 0 上升 / `npm run verify` 全绿（含 secret-scan）。
