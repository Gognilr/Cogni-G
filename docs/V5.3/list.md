# V5.3 推演闭环 + 规则引擎 2.0 · 任务状态源（list.md）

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
| T1 | **推演溯源固化 + 基准任务可选**：`scaleup_runs` 加 `basis_task_id`/`model_version`/`ci_k_used`/`extrapolation_limit_used` 四列（与 T2 的 `actual_json` 合并同一迁移版本包）；`runScaleup`/`assessRisk` 敏感度/`assessEcon`/`makePredictMeans` 四处 `ORDER BY id DESC LIMIT 1` 改为「可选指定基准任务，默认最近」并把实际所用 task_id 落库；推演向导加基准任务下拉（人语显示 task_name+日期，默认最近）；推演记录卡展示溯源信息 | src/main/db-migrations.ts / scaleup-service.ts / ipc/scaleup.ts / preload / page-scaleup-center.js / test | 🛡Opus（迁移+服务）+ 🎨Sonnet（UI） | ⬜ | 2 |
| T2 | **实测回录 + 预测命中率**：`scaleup_runs.actual_json`（{field_code:{value,measured_at,source_task_id}}）+ `verified_at`；推演记录卡加「回录实测」入口（结构化行编辑，支持从 to 级指定任务一键带入产品结果值，禁裸 JSON）；回录后卡片并排展示 预测均值±CI vs 实测值 + 是否落于 CI 内；驾驶舱加「预测命中率」卡（实测落 CI 内比例 + 样本数，样本 <3 显示数据不足而非百分比）；命中率联动 `scaleup_ci_k` 校准提示（仅提示建议值，不自动改） | db-migrations.ts（与 T1 同包）/ scaleup-service.ts / ipc + preload / page-scaleup-center.js / test | 🛡Opus（迁移+服务）+ 🎨Sonnet（UI） | ⬜ | 2.5 |
| T3 | **设备越限筛查局部化 + 单位归一**：`assessEquipmentRisk` 改为优先经 `cp_graph_node_metrics.field_code→node_id` 定位字段所属设备，仅对该节点及邻边做包络比对（找不到绑定回退现有全图最小值，保留保守性并在 flag 上注明匹配方式）；压力/温度候选值与设计值先过 `unit_conversions` 归一到 base 单位再比较（跨量纲仍按现有口径报错/跳过），消除「假定 MPa/°C 同单位」warning 的适用面 | scaleup-service.ts / test | 🔴 Fable 方案 + ⚙GPT | ⬜ | 2 |
| T4 | **放大可行性报告导出**：复用既有 report-service PDF/Word 链路，把单条 run 的 predict（含 CI/OOD）+ risk + econ + π 相似 + 拓扑差异摘要 + 溯源信息（T1）一键导出「放大可行性评估报告」；导出文案跟随语言；免责声明（不替代财务核算与工程评估）固定入页脚 | report/local-report-service / ipc / page-scaleup-center.js / test | ⚙GPT（后端）+ 🎨Sonnet（入口按钮） | ⬜ | 1.5 |
| T5 | **scaleup→DOE 接力**：风险 Tab 敏感度结果区加「转 DOE 战役」按钮：预填 process_code（from 级绑定工艺）、objective（首个预测目标）、因子（敏感度 Top≤5 字段及其 industrial_limits 区间）跳转 DOE 新建弹窗；DOE 侧只加预填入口不改算法；反向（DOE 完成→提示回放大中心）仅 toast 引导 | page-scaleup-center.js / page-doe-center.js / test（静态接线断言） | 🎨Sonnet | ⬜ | 1 |

---

## 波次 E · 规则引擎 2.0（跨字段/条件规则）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| E1 | **表达式约束类型（服务层）**：`constraint_type` 新增 `expression`；规则携带 `expr_json`（结构化 AST：字段引用/常量/算符 + - * / 比较 且或非，**不接受自由文本表达式**）；求值复用既有 `evaluateComputeExpr`（prop-correlation-service）或按其模式实现受限求值器——**安全红线：无 eval/Function，字段引用仅允许当前任务上下文已有 field_code，未知字段=规则跳过并 loud warning**；双道拦截（checkMLOutput/checkRestoredRecommendations）消费表达式规则，违规记录含表达式人语描述；违反表达式规则的判级沿用 hard/soft 语义 | rule-engine-service.ts / prop-correlation-service（如需导出助手）/ db（rules 表加列走迁移包）/ test | 🔴 Fable 方案评审 + 🛡Opus | ⬜ | 2.5 |
| E2 | **规则中心结构化表达式编辑器**：字段下拉（人语 gwFieldLabel + 编码次要标注）+ 算符选择器 + 常量输入拼装 AST，实时预览人语描述（如「反应温度 必须 > 夹套温度 + 5」）；**守公约②③：禁手打编码、禁裸表达式文本框**；已有单字段区间规则 UI 不动 | page-rules-center.js / en.js / test（UI 冒烟） | 🎨Sonnet | ⬜ | 2 |
| E3 | **表达式规则消费接线 + 回归**：What-if 结果面板与 scaleup 风险 Tab 透出表达式规则违规（复用双道拦截返回体，不重复实现求值）；SM 回归段覆盖：跨字段规则命中/未知字段跳过 loud/AST 非法拒存/hard 阻断 soft 告警四路径 | whatif-service.ts / scaleup-service.ts / test/run-tests.js | ⚙GPT | ⬜ | 1.5 |

---

## 波次 X · 系统级收尾小项（穿插填充，无相互依赖）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| X1 | **诊断症状与字段体系对齐**（全局报告 S-2）：驳回打标 Drawer 加可选「关联字段」下拉（写 causal_edges 时随标签挂 field_code）；diagnosis 症状清单双索引（标签文本 + field_code），同字段不同表述聚合展示；存量标签提供一次性「对齐建议」只读清单（不自动改写历史数据） | page-decision-center.js（打标 Drawer）/ diagnosis-service.ts / ipc/rule.ts / test | 🎨Sonnet（UI）+ ⚙GPT（服务） | ⬜ | 2 |
| X2 | **经济全表聚合优化**（S-6，1.02s@100万）：按 P2 慢查询报告结论做 keyset 分页或按任务增量物化（二选一，以最小改动过 10 万级 <200ms 为验收）；不改业务口径 | economic-calc-service.ts 或相关仓库 / scripts/slow-query-sample.js 复测 | ⚙GPT | ⬜ | 1.5 |
| X3 | **驾驶舱跨中心接力链接**（S-3 余项）：What-if 结果面板加「转放大推演」（携带工况点提示，仅导航+toast，项目选择由用户完成，仿 openScaleupWithProcess 既有模式）；驾驶舱场景卡补齐推演族互链 | page-decision-center.js / page-dashboard.js / test（静态接线） | 🎨Sonnet | ⬜ | 1 |
| X4 | **平台表消费审计脚本**（S-4 制度化）：扫描 unit_conversions/field_type_dimensions/substance_safety_props/substance_molar_mass 的读取调用点，产出「谁建的谁在用」清单入 metrics/；零消费表标红；并入 arch-metrics 或独立脚本均可，报告模式不阻断 | scripts/ + docs/V5.3/metrics/ | ⚙GPT | ⬜ | 0.8 |
| X5 | **结果 JSON 轻量 schema 断言**（S-7）：predict_json/risk_json/econ_json/actual_json 落库前做键存在性断言（缺关键键抛错不静默），断言函数集中一处供 scaleup/whatif 复用 | src/services/schemas/ 或 scaleup-service.ts / test | ⚙GPT | ⬜ | 0.8 |

---

## 暂不纳入 V5.3 的事项

| 事项 | 原因 |
|------|------|
| 合并四个推演页为一页 | V5.1 单驾驶舱+场景切换已是正确答案，接力链接（T5/X3）即可 |
| 机理模型/CFD/实时数据/数字孪生 | 违反项目永久红线 |
| Sobol 全局敏感度 | Morris 预算论证已否决（scaleup-service.ts:1412） |
| 反哺飞轮增强 | 商业定位调整（旗舰增值）属交付口径，非代码任务 |
| 自由文本表达式规则 | 安全面不可控，只做结构化 AST（E1 红线） |
| HAZOP 七引导词全量 | 按客户需求牵引再做，先在导出报告注明覆盖范围即可 |

---

## 完成记录

> 格式：`- YYYY-MM-DD · ID · 模型 · 摘要 · 验证`

- 2026-07-11 · INIT · Fable 5 · 依据两份 2026-07-11 审查报告立项 V5.3：波次 T（推演闭环 5 项）/ 波次 E（规则引擎 2.0 三项）/ 波次 X（系统级收尾 5 项），共 13 项 ~21 人天；明确执行顺序 T1→T2→(T3/T4/T5)→E1→(E2/E3)、迁移合包纪律与表达式安全红线 · 文档项，未运行代码验证。
