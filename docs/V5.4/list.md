# V5.4 · 可配置增强 + 收官审查 — 任务清单（唯一状态源）

> 立项：2026-07-12（老板批准 Fable 方案）| 图例：✅ 完成 | 🔄 进行中 | ⬜ 待开始 | ⏸ 暂缓
> **本文件是 V5.4 唯一任务状态源**（Rule 11）：领到即占位（⬜→🔄），完工即更新（🔄→✅）并在文末追加完成记录。
> 基线起点：802/0/18，tsc 零错误，迁移已用至 v21（**本战线唯一新迁移 = v22，由 M2 一次落齐全部 DDL**，其余任务只消费不建迁移）。
> 串行纪律（继承 V5.3）：`test/run-tests.js` 尾部 + `db-migrations.ts` VERSIONED_MIGRATIONS 同一时间只允许一条线改；新迁移必须在 run-tests.js 的 LATEST_PACK_ARTIFACTS 登记 {drop, check} 一对，否则 loud 失败。
> 完工门：`npm run verify` 全绿（tsc + npm test + i18n:check + design:lint + secret-scan）。

---

## 波次一览（12 项，~16-19 人天）

### M 组 · 机理关联式库（可配置机理校核）

| # | 状态 | 任务 | 负责 | 依赖 |
|---|------|------|------|------|
| M1 | ✅ 2026-07-12（GPT5.6 实现 + Fable 安全评审**通过**） | **表达式引擎函数白名单扩展**：新增 `{t:'fn', name, args[]}` 节点（pow/exp/ln/sqrt/abs/min/max），validate/evaluate/describe/collectFields 四处镜像 + 数值根开关（`root:'number'`）+ 有限数守卫（溢出/定义域→ExprEvalSkip）；前端 expr-free-text-parser 镜像（`^` 算符 + 函数调用语法 + validateStructure 同步）；E2 编辑器遇 fn 节点不崩（只读人语回退，完整编辑在 M5） | GPT5.6 实现 + **Fable 安全评审** | 无 |
| M2 | ✅ 2026-07-12 | **机理关联式库表 + CRUD**：迁移 **v22 合包**（mechanism_correlations 表 + scaleup_runs.family_tag + distillation_corpus.quality_score/quality_scored_at，一次落齐 M/F/D 全部 DDL + LATEST_PACK_ARTIFACTS 登记）；mechanism-correlation-service（validate 用数值根 + criterion 三态 ratio/range/boolean）+ IPC（读免 token / 写 scaleup.edit）+ 单位归一（求值前走 unit_conversions 到 base）+ 量纲一致性 warning-only（field_type_dimensions） | GPT5.6 | M1 过评审 |
| M3 | ✅ 2026-07-12 | **内置预设包**：6-8 条经典放大关联式（P/V 恒定、雷诺数保持、传热面积比 A/V、停留时间恒定、叶端速度 πND、Arrhenius 温度敏感性等）作为可编辑种子（builtin=1，幂等 seed，可停用可改阈值；公式与默认阈值清单 = PLAN-实现规格 §M3，Fable 定稿） | GPT5.6（与 M2 同棒） | M2 |
| M4 | ✅ 2026-07-12 | **推演接线**：scaleup run 时逐条评估生效关联式（基准级别 vs 目标级别双上下文）→ 校核结果入 run 持久化 + 可行性报告新章节「机理校核」+ What-if 面板透出（复用 E3 通道样式 hard 红/soft 黄） | GPT5.6 | M2 |
| M5 | ✅ 2026-07-12 | **机理库管理前端**：放大推演中心新「机理校核」Tab；判据人语化 + 占位符绑定 UI + 自由文本录入（E2 结构化编辑器架构面向布尔条件行，与数值根公式不兼容，全面回退自由文本，非仅 fn 节点回退）；UX 五公约全守 | Sonnet | M2（IPC 就位） |

### F 组 · 反哺飞轮增强（可配置质量评分）

| # | 状态 | 任务 | 负责 | 依赖 |
|---|------|------|------|------|
| F1 | ✅ 2026-07-12 | **语料质量评分**：权重可配（采纳/驳回/执行反馈 sample_class/人工验证状态，JSON 存设置键 corpus_quality_weights）+ 批量重算（写 distillation_corpus.quality_score）+ SFT/DPO 导出按分数过滤（阈值参数） | GPT5.6 | M2（v22 列就位）；run-tests 尾部与 M4 串行 |
| F2 | ⬜ | **飞轮健康度四卡**：语料增速 / 验证率 / 分数分布 / 导出统计，落反哺语料中心页顶部（指标固定不做配置器） | Sonnet | F1 |

### D 组 · 推演族聚合卡

| # | 状态 | 任务 | 负责 | 依赖 |
|---|------|------|------|------|
| D1 | 🔄 后端 ✅，待 Sonnet UI | **族聚合**：族口径 = project_id + (from_level→to_level) + COALESCE(family_tag)；手动族标签（下拉选已有可新建，写走 scaleup.edit）；只读聚合 IPC scaleup:familySummary；驾驶舱卡（命中率趋势迷你图 + CI 收窄 + 最近回录偏差 Top3）+ 放大中心族视图入口 | GPT5.6 后端 + Sonnet UI | M2（family_tag 列）；UI 依赖后端 |

### R 组 · 全局收官审查

| # | 状态 | 任务 | 负责 | 依赖 |
|---|------|------|------|------|
| R1 | ⬜ | **安全链路复审**：表达式引擎全面（含 M1 新函数）、脱敏 restore 白名单、IPC 鉴权矩阵抽查（36 模块 528 handle 中高危写操作全查）、外发金丝雀 fail-closed 复验 | **Fable 亲做** | M1 落地后启动（顺带评审） |
| R2 | ✅ 2026-07-12（GPT5.6 报告 + Fable 批次A/B 修复落地） | **契约漂移清账**：架构书 vs 源码逐表核验（重点 v19-v21 新表列）、CLAUDE.md 表清单/api 速查 vs preload 实际、各 PLAN 交叉一致性 → 只读报告不改码 | GPT5.6 | 无（与 M 组并行） |
| R3 | ✅ 2026-07-12（报告完成；批次C死代码裁剪转入收尾棒，见完成记录保护名单） | **死代码与测试缺口**：未引用导出/孤儿函数扫描、待测试追踪表 vs run-tests 清账、18 个 skip 段复核归类 → 只读报告不改码 | GPT5.6 | 无（与 M 组并行） |
| R4 | 🔄 阶段一 ✅ / 阶段二 ✅（2026-07-12，P0 全修 + gw-tag 短类名全仓库清零 + 部分 P1/P2 顺手修，详见完成记录）；阶段三待 Fable 评估定范围 | **视觉巡检 V2**：①V5.x 新页面对照 P1 母本六契约 + UX 五公约出漂移清单（阶段一，只读）→ ②批量修缮（阶段二，Sonnet）→ ③design-lint 存量清零 + 双主题截图基线（阶段三，评估后定） | Sonnet 巡检/修缮 + Fable 抽查 | 阶段二须等 M1 测试段落地（run-tests 尾部串行） |

---

## 执行顺序

```
并行开跑：M1（GPT）｜R2+R3（GPT 另一会话，只读）｜R4 阶段一（Sonnet，只读）
M1 → Fable 安全评审 + R1 → M2+M3（同棒）→ M4 → F1 → D1 后端
                                    ↘ M5（Sonnet）  ↘ F2 / D1-UI（Sonnet）
R4 阶段二修缮穿插在 GPT 棒间隙（run-tests 尾部空闲时）
```

**改码互斥提醒**：凡动 run-tests.js 尾部或迁移注册表的任务（M1/M2/M4/F1/D1/R4②）严格串行；R2/R3/R4① 只读报告随时并行。

---

## 完成记录（完工后追加）

- 2026-07-12 M1：完成函数白名单 AST 与数值根入口；后端加入 `fn` 节点、`root:'number'` 校验、函数定义域/有限数 `ExprEvalSkip` 守卫及人语/字段遍历；前端自由文本支持 `^` 右结合、函数调用与中文别名，并为结构化编辑器提供函数只读人语回退。改动：`src/services/expression-rule-service.ts`、`src/renderer/pages/expr-free-text-parser.js`、`src/renderer/pages/page-rules-center.js`、`src/renderer/locales/en.js`、`test/run-tests.js`、`docs/V5.4/list.md`、`docs/V5.4/PLAN-实现规格.md`。验证：`npm run verify` 全绿，815/0/18（833 项）。待 Fable 安全评审后方可启动 M2。
- 2026-07-12 M1 安全评审（Fable，**通过**）：全文通读后端 diff——白名单/元数/定义域（ln≤0、sqrt<0）/结果有限数守卫齐全，共用求值器纯解释无动态执行，validate 缺省布尔根向后兼容，const 非有限防御为加分项；前端镜像完整（右结合、arity、resolveIdents 走 args、MAX_TOKENS 闸未动），showToast 走 textContent 无注入面，_exprFreeTextShowMsg 已 escapeHtml；Fable 亲跑 verify 复核 815/0/18 四门禁全过。两条非阻断备注：①「次方」中文别名只支持「X ^ 3」/「X 次方 3」词序，自然语序「X 的 3 次方」会因「的」并入标识符而解析失败（报错清晰可自纠，M5 做输入提示时补一行示例即可）；②SMM1 依赖缺失 skip 路径补 12 条与实际 13 例差 1（纯计数美观，无功能影响，顺手活）。**M2+M3 准予开工**。
- 2026-07-12 R2+R3（GPT5.6 报告 + Fable 处置）：报告落 `docs/V5.4/审查报告-R2R3-契约漂移与死代码.md`（P0 0 / P1 3 / P2 4）。Fable 当日落地批次A+B：①架构书补 §8.1（v17/v19/v20/v21 结构 + 「全量 DDL = db-schema.ts + 迁移两段合并读取」口径）+ causal_edges 行补 v21 列；②CLAUDE.md api 速查修正「规划新增」过时措辞 + 标注 preload 为 57 命名空间唯一事实源；③outbound-canary-service 导出 CONSTANT_SIGNATURES（仅供测试断言），S35-6 从死 skip 转真实断言；④S121 段 skip 文案纠正。验证：verify 全绿 **815/0/17**（S35-6 转正，双计数消除后共计 832）。**批次C（死代码裁剪）转入战线收尾棒**，保护名单：`evaluateExprNumeric` 由 M2 消费**不得删**；其余 4 导出 + 17 个 window 函数按报告逐项确认后再动。
- 2026-07-12 M2/M3 Fable 核验（**通过**）：亲跑 verify 全绿 **821/0/17**；v22 合包完整（机理表 + scaleup_runs 两列 + distillation_corpus 两列，addIfMissing 兼容存量库）且 LATEST_PACK_ARTIFACTS 已登记；IPC 写操作 license+scaleup.edit 双闸齐全；七条预设幂等 seed、出厂停用、reset 不动用户行均有测试实证。**两处口径钉住**：①ratio 阈值列名最终为 **deviation_pct**（规格原写 threshold_pct，已同步规格，M4/M5 消费按此）；②evaluateCorrelation 入参 MechanismValue 支持 `{value, unit}` 形态自动走 unit_conversions 归一。备注（非阻断，留收尾棒）：dimensionWarnings 对 pow(x, n) 未按指数放大量纲（Re 式中 D² 记作 L¹），warning-only 层级影响有限。
- 2026-07-12 R4 阶段一（Sonnet 子代理，只读巡检完成）：报告落 `docs/V5.4/审查报告-R4-视觉巡检V2-漂移清单.md`，23 条漂移（P0 4 类/P1 5 类/P2 5 类）。要点：①page-economics-center What-if 目标表整列裸 field_code 违反公约①（P0）；②page-doe-center 兜底路径存在裸 JSON textarea 违反公约③ + 3 处 field_code 裸奔（P0）；③旧版 `.gw-tag` 短类名残留 7 文件 31 处，硬编码 hex 且无浅色主题覆盖（系统性）；④design:lint 两个检测盲区：rgba() 函数式硬编码色（人工找到 37 处）与旧短类名拼接；⑤gwDrawer 全库仅 3 处引用，决策中心驳回打标 Drawer 仍是手搓实现缺 focus-trap。rules-center/dashboard/training-center/ml-monitor 诊断 Tab 基本通过。阶段二修缮待 M2 棒完成后由 Sonnet 领。
- 2026-07-12 M2+M3：完成 v22 唯一迁移合包（`mechanism_correlations`、`scaleup_runs.family_tag/mechanism_json`、`distillation_corpus.quality_score/quality_scored_at`；新库预置列和极简历史夹具均经条件补列兼容）并在 `LATEST_PACK_ARTIFACTS` 登记；新增 `mechanism-correlation-service`（AST 数值/布尔根校验、占位符绑定闸、解析 loud skip、ratio/range/boolean、单位 base 归一、量纲 warning-only）及 `mechanism:*` IPC/preload（读免 token，写 `scaleup.edit`）。M3 已落 7 条 builtin 默认停用预设，种子补缺幂等，reset 仅恢复 builtin、不动用户行；Arrhenius 固定 50000 J/mol 并注明按体系修改。改动：`src/main/db-migrations.ts`、`src/main/db-seeds-mechanism.ts`、`src/main/database.ts`、`src/services/mechanism-correlation-service.ts`、`src/main/ipc/scaleup.ts`、`src/main/preload.ts`、`test/run-tests.js`、`docs/V5.4/list.md`。验证：`npm run verify` 全绿，821/0/17（838 项）。给 M4：调用 `mechanismCorrelationService.list(processCode)` 取作用域关联式、`evaluateCorrelation(row,basisValues,targetValues)`；值可传 `number` 或 `{ value, unit }`，skip 为 `passed:null, skipped:true, warning`，结果直接可写 `mechanism_json`。给 M5：preload 已暴露 `window.api.scaleup.mechanismList/mechanismSave/mechanismDelete/mechanismResetBuiltins`，写入需现有 `scaleup.edit` token；预设可编辑，未完成 `$` 绑定不得启用。
- 2026-07-12 M4 Fable 核验（**通过**）：亲跑 verify 全绿 **826/0/17**，SMM4 五例实证（含键断言拦截与 escapeHtml）。diff 抽查：三张任务值表列名全部正确（actual_value/value_number/actual_value_number，BUG-1 教训守住）、带单位 MechanismValue 归一、skip 入库不判违规、报告第八章双语 + 空库缺省文案。**一处并入 R4 阶段二**：`_scaleupWhatIfMechanismCheckHtml` 用了 `.gw-tag success/danger/warning/neutral` 旧短类名（恰是 R4 巡检点名的系统性漂移③），随 31 处存量一起迁移。
- 2026-07-12 M4：放大推演在 ML 预测后以基准任务的三张实测值表构造带单位 basis map，并用预测值与用户覆盖构造 target map；消费全局/同工艺且 enabled=1 的关联式，结果（含 skip）写入 `scaleup_runs.mechanism_json`，集中 JSON 断言会阻断缺少 name/passed/criterion/severity/description 的行。可行性报告新增第八章「机理校核」，无结果明确显示「未启用机理关联式」；放大中心 What-if 结果卡按 hard 红、soft 黄、skip 灰展示。改动：`src/services/scaleup-service.ts`、`src/services/schemas/scaleup-json-schemas.ts`、`src/renderer/pages/page-scaleup-center.js`、`src/renderer/locales/en.js`、`test/run-tests.js`、`docs/V5.4/list.md`、`docs/V5.4/PLAN-实现规格.md`。验证：`npm run verify` 全绿，826/0/17（843 项）。给 M5：run 的 `mechanism_json` 是数组；每项至少有 `name/passed/criterion/severity/description`，并可含 `basis_value/target_value/deviation_pct/skipped/warning/limit_pct/range_lo/range_hi`，所有上屏动态值须 escapeHtml。
- 2026-07-12 M5+R4 阶段二（Sonnet 一棒串行）：**M5** 在放大推演中心新增「机理校核」Tab（`_scaleupRenderMechanismTab` + `scaleupRenderMechanismBox`），消费 `window.api.scaleup.mechanismList/mechanismSave/mechanismDelete/mechanismResetBuiltins`。设计取舍：E2（page-rules-center.js）结构化编辑器面向**布尔比较条件行**，机理关联式是**数值根公式**（无比较符），架构本质不兼容，故全面采用 W3 自由文本录入（`ExprFreeTextParser.parseExprFreeText(text, fieldOpts, overrides, {root})`）+ 人语只读预览作为唯一编辑通道（不是仅 fn 节点回退，而是整体架构判断——已在 PLAN 完成记录注明，未强求改造 E2）；builtin 预设公式结构固定不可改，编辑仅开放占位符绑定（下拉选字段，人语标签 + 编码/单位次要标注）+ 判据阈值/级别/启停；未绑齐占位符时前端预判阻断启用（后端 save() 仍是最终闸门）。新增纯函数 `_mechCriterionLabel`/`_mechBindingStatus`/`_mechCanEnable`/`_mechDescribeAst` 等，UX 五公约全守（字段下拉、人语优先、禁裸 JSON、gw-card 容器、t() 全包裹）。新增测试段 `SMM5-UI`（6 例，纯函数/静态断言级）。
  **R4 阶段二**修缮范围：P0 4 类全修——①economics-center What-if 预测目标表/汇总人语化（`window.gwFieldLabel` + title 次要标注，表头「字段编码」改「目标字段」）；②doe-center 裸 JSON textarea 兜底路径改阻断提示（禁用保存按钮），建议点/实测结果/回录表单 3 处 field_code 裸奔改 `gwFieldLabel`；③旧版 `.gw-tag` 短类名系统性迁移——不局限于报告点名的 7 文件 31 处，repo-wide grep 复核后追加迁移 page-case-review.js/page-data-gateway.js/page-experience-center.js 共 3 个 V2/V3 遗留页面（另发现多处**动态**拼接的短类名未被字符串字面量 grep 命中，逐一手工核对补齐，包括 page-safety-center.js 的 `MOC_STATUS_CLASS`/风险标签、page-dashboard.js 战役状态标签等），迁移后全仓库 `gw-tag success|danger|warning|neutral|info` 字符串拼接**零残留**，styles.css 旧短类名定义块（原 ~4109-4133 与 ~4637-4641 两处重复定义）已确认无引用后删除。P1：rules-center `showExpressionRuleModal` 内 `form-input`/`form-select` 与 `gw-select`/`gw-input` 混用已统一为 `gw-*`；`gwToolbar`/`gwDataTable` 全面采纳（5 文件）、`page-decision-center.js` 驳回 Drawer 迁移 `gwDrawer`、ml-monitor/decision-center rgba() 硬编码色（34 处）**因单项工作量各超预估、且非本次 M5/P0 核心路径而 ⏭ 跳过**，留 R4 阶段三/收尾棒（Fable 已知悉，未削弱既有可用性，仅是组件契约层面技术债）。P2：顺手修 `page-safety-center.js` RANK_BG rgba() 3 处、`page-scaleup-center.js` 拓扑差异图例 `var(--color-legacy-*)` 3 处均改 `color-mix(in srgb, var(--success|warning|danger) …)` / `var(--success|warning|danger)` 语义令牌；`page-ml-monitor.js` 症状勾选 `onchange` 改 `gwOnArg()`；字段字典为空兜底手打编码输入框（economics-center 行 1928 附近 / doe-center 行 269 附近）判定触发条件罕见，**⏭ 跳过**（留收尾棒）；`gw-card`→`gwPanel` 全面替换判定为长期技术债非公约违例，明确不做。
  改动文件：`src/renderer/pages/page-scaleup-center.js`（M5 新增 Tab + R4 gw-tag 迁移 + legacy 色迁移）、`src/renderer/pages/page-economics-center.js`（R4 P0 field_code 人语化 + gw-tag 迁移）、`src/renderer/pages/page-doe-center.js`（R4 P0 裸 JSON 阻断 + field_code 人语化）、`src/renderer/pages/page-safety-center.js`（R4 gw-tag 迁移 + RANK_BG rgba 迁移）、`src/renderer/pages/page-ml-monitor.js`（R4 gw-tag 迁移 + gwOnArg）、`src/renderer/pages/page-training-center.js`（R4 gw-tag 迁移）、`src/renderer/pages/page-dashboard.js`（R4 gw-tag 迁移）、`src/renderer/pages/page-rules-center.js`（P1 form-* 统一 gw-*）、`src/renderer/pages/page-case-review.js`/`page-data-gateway.js`/`page-experience-center.js`（补充 gw-tag 迁移，达成全仓库零残留）、`src/renderer/styles.css`（删除旧短类名定义块两处）、`src/renderer/locales/en.js`（新增/补齐全部译文）、`test/run-tests.js`（新增 `SMM5-UI` 段 + 修正 `SMT2-UI-3`/`SMM4-5` 两条既有断言以对齐新长类名）、`docs/V5.4/list.md`、`docs/V5.4/审查报告-R4-视觉巡检V2-漂移清单.md`（逐条追加已修/跳过标注）。
  验证：`npm run verify` 全绿（tsc 零错误 + `npm test` **832/0/17**，共 849 项 + i18n:check 0 缺失 + design:lint 0 违例 + secret-scan 通过）。
  给收尾棒：R4 阶段三（design-lint 存量清零 + 双主题截图基线）与本次跳过的 gwToolbar/gwDataTable 全面采纳、gwDrawer 迁移、ml-monitor/decision-center rgba() 34 处、两处字段字典为空兜底改阻断提示，留待 Fable 评估范围后排期。
- 2026-07-12 M5+R4 阶段二 Fable 核验（**通过**）：亲跑 verify 全绿 **832/0/17**（849 项），SMM5-UI 六例实证（含 escapeHtml/长类名/Token 二次确认/无 eval 断言）；独立 grep 复核渲染层 `gw-tag 短类名` **零残留**属实。E2 全面回退自由文本的架构判断**予以认可**（E2 是布尔条件行编辑器，数值根公式确实装不进去，强改反而破坏 E2）；SMT2-UI-3/SMM4-5 两条既有断言随类名迁移同步更新，属正当联动修改。M 组 M1-M5 至此**全线收口**。
- 2026-07-12 F1：新增 `corpus_quality_weights` 可配权重（缺省 `{base:50, adopted:20, rejected:-15, class_a:15, class_b:5, class_c:-5, verified:10}`）；批量 IPC `corpus:recalcQualityScores` 沿用 corpus 写操作的窗口来源与登录鉴权，按任务建议最终态（accepted/partially_accepted、rejected）、任务级样本分类（A/B/C）与 `preferred_label` 计算并 clamp 0–100，落库 `quality_score/quality_scored_at`。SFT/DPO 导出新增可选 `minScore`，仅排除已评分低分行，NULL 分保留。语料中心提供结构化权重行编辑、重算按钮/行数 toast、评分列与导出阈值对话框（全量 t()/escapeHtml）。改动：`src/repositories/distillation-corpus-repository.ts`、`src/main/ipc/phase8.ts`、`src/main/preload.ts`、`src/renderer/pages/page-audit-center.js`、`src/renderer/locales/en.js`、`test/run-tests.js`、`docs/V5.4/list.md`、`docs/V5.4/PLAN-实现规格.md`。验证：`npm run verify` 全绿，**837/0/17（854 项）**。给 F2：`corpus:list()` 的每行已含 `quality_score`（NULL=尚未评分）与 `quality_scored_at`；可用 `quality_score IS NULL` 与 `preferred_label IS NOT NULL` 直接形成未评分/验证率，分布按分数高≥70、中40–69、低<40 聚合；无须新增迁移或改动 F1 IPC。
- 2026-07-12 D1 后端：新增 `scaleup:setFamilyTag(runId, tag|null, token)`（license + `scaleup.edit` 双闸，trim 后空串=NULL）、`scaleup:listFamilyTags(projectId?)` 与 `scaleup:familySummary(projectId?)`，preload 已暴露同名 camelCase 方法。聚合单次 SQL 拉取 runs 后内存按 `project_id|from_level→to_level|family_tag` 分组，逐 run 命中率严格复用 T2 `(actual.value in [ci_low,ci_high])` / samples<3→rate=null 口径；CI 宽度比=末/首（不足两条有 CI 的 run→null）；最新回录 run 的偏差 Top3 为 `abs(actual-predict)/abs(predict)`，字段名批量查 `field_dictionary`，缺失回退 field_code。改动：`src/services/scaleup-service.ts`、`src/main/ipc/scaleup.ts`、`src/main/preload.ts`、`test/run-tests.js`、`docs/V5.4/list.md`、`docs/V5.4/PLAN-实现规格.md`。验证：`npm run verify` 全绿，**842/0/17（859 项）**。
  给 D1-UI：`await window.api.scaleup.familySummary(projectId?)` 返回数组；每族完整键：`family_key, project_id, from_level, to_level, family_tag, run_count, hit_rate_series, ci_width_ratio, first_ci_width, last_ci_width, latest_actual_run_id, latest_actual_at, deviation_top3`。示例：`{family_key:'12|lab→pilot|批次甲',project_id:12,from_level:'lab',to_level:'pilot',family_tag:'批次甲',run_count:2,hit_rate_series:[{run_id:71,created_at:'2026-07-12 10:00:00',samples:3,hits:2,rate:0.6667}],ci_width_ratio:0.8,first_ci_width:10,last_ci_width:8,latest_actual_run_id:71,latest_actual_at:'2026-07-12 10:00:00',deviation_top3:[{field_code:'yield',field_name:'收率',actual:82,predict:80,deviation_rate:0.025}]}`。无回录时序列为空、latest 两键为 null、Top3=[]；单 run 或少于两条有 CI 的 run 时三项 CI 键均为 null。标签下拉用 `listFamilyTags(projectId?)` 的 `string[]`；写入后以 `setFamilyTag(runId, tagOrNull, token)` 调用，token 沿用 `ensureScaleupToken()`。
