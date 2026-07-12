# V5.4 · PLAN-实现规格（施工图）

> 2026-07-12 Fable 定稿。逐项 DDL/签名/落点/验收，拿到即可写代码。状态源 = [list.md](list.md)。
> 通用纪律：TS 严格模式；渲染层 Vanilla JS + `t('中文')` 即时 i18n；escapeHtml 上屏；UX 五公约；完工过 `npm run verify`；老板手动推 git。

---

## §0 全战线共用约束

1. **迁移合包**：v22 是本战线唯一新迁移，**由 M2 一次落齐**（mechanism_correlations 表 + scaleup_runs.family_tag/mechanism_json + distillation_corpus.quality_score/quality_scored_at）。其余任务只消费。v22 必须在 `test/run-tests.js` 的 LATEST_PACK_ARTIFACTS 登记 `{drop, check}`。
2. **表达式安全红线**（继承 E1）：结构化 AST，无 eval/Function；未知字段/除零/定义域外/非有限结果 → `ExprEvalSkip` 跳过 + loud warning；前后端校验镜像。
3. **run-tests.js 尾部互斥**：M1/M2(+M3)/M4/F1/D1/R4② 各自新增测试段，严格串行接棒。
4. 新增 IPC：读免 token；写走既有 op（机理库/族标签 = `scaleup.edit`；语料评分 = corpus 命名空间既有口径，落地时核实）。

---

## §M1 表达式引擎函数白名单扩展

**落点**：[expression-rule-service.ts](../../src/services/expression-rule-service.ts)（后端本体）、[expr-free-text-parser.js](../../src/renderer/pages/expr-free-text-parser.js)（前端镜像）、page-rules-center.js（fn 节点防崩回退）。

**AST 扩展**（在既有四型上加第五型）：

```ts
| { t: 'fn'; name: FnName; args: ExprNode[] }
// FnName = 'pow' | 'exp' | 'ln' | 'sqrt' | 'abs' | 'min' | 'max'
// 元数：pow/min/max = 2；exp/ln/sqrt/abs = 1。args 全为 number 型，返回 number 型。
```

**validateExprAst 变更**：
- 新增第二参 `opts?: { root?: 'boolean' | 'number' }`，缺省 `'boolean'`（expression_rules 行为完全不变）；机理库传 `'number'`。
- fn 节点校验：name 白名单、元数精确匹配、args 类型全 number；fn 节点计入 MAX_NODES/MAX_DEPTH。

**evaluateExprAst 守卫**（全部抛 `ExprEvalSkip` 中文原因）：
- `ln(x)`：x ≤ 0 → skip「自然对数定义域外」；`sqrt(x)`：x < 0 → skip；
- 一切 fn 求值结果 `!Number.isFinite` → skip「函数结果溢出或非有限」（防 pow(10, pow(10,10)) 溢出炸弹）；
- 新增导出 `evaluateExprNumeric(ast, valuesMap): number`（数值根求值，机理库用；根非 number 则抛 skip）。

**describeExprAst 人语**：pow=「（X）的（Y）次幂」、exp=「e 的（X）次方」、ln=「（X）的自然对数」、sqrt=「（X）的平方根」、abs=「（X）的绝对值」、min/max=「（X 与 Y 的较小值/较大值）」。collectFields 补 fn.args 遍历。

**前端镜像**（expr-free-text-parser.js）：
- tokenizer：`^` 算符 + 标识符后跟 `(` 识别为函数调用 + `,` 分隔；中文别名归一（「次方/次幂」→^、「平方根/根号」→sqrt、「绝对值」→abs、「自然对数」→ln）。
- parser：`^` 优先级最高、**右结合**；函数调用做原子项；MAX_TOKENS=200 不变。
- validateStructure 与后端镜像（fn 白名单/元数/类型/数值根开关）。
- page-rules-center.js 的 `_exprDescribeNode`/`_exprDecompile` 遇 fn 节点**不崩**：回退只读人语展示 + 提示「含函数的表达式请用自由文本编辑」（完整结构化编辑在 M5）。

**测试段 `SMM1`**（run-tests.js 尾部）：≥10 例——白名单外函数拒存、元数错拒存、fn 参与 MAX_NODES 计数、数值根开关（boolean 缺省回归 + number 模式）、pow/exp/ln/sqrt/abs/min/max 求值、ln(-1) skip、溢出 skip、自由文本 `^` 右结合、函数调用解析、既有 SME1/SMW3 全部回归不动。

**验收**：verify 全绿；Fable 安全评审通过后 M2 才开工。

---

## §M2 机理关联式库表 + CRUD + 单位归一

**迁移 v22（合包，全部 DDL 一次落齐）**：

```sql
CREATE TABLE IF NOT EXISTS mechanism_correlations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,            -- 人语名（如「单位体积功率 P/V 恒定」）
  description   TEXT,                     -- 机理说明 + 适用范围
  process_code  TEXT,                     -- NULL=全局
  expr_json     TEXT NOT NULL,            -- 数值根 AST（M1 扩展后；field.code 可为 $占位符）
  binding_json  TEXT,                     -- {"$placeholder": "真实field_code"} 占位符绑定
  placeholder_labels_json TEXT,           -- {"$placeholder": "中文名+单位提示"} 供 UI 下拉
  criterion_type TEXT NOT NULL DEFAULT 'ratio',  -- 'ratio' | 'range' | 'boolean'
  deviation_pct REAL,                     -- ratio：|目标/基准−1|×100 允许上限（落地时定名 deviation_pct，2026-07-12 已随 v22 入库，以此为准）
  range_lo REAL, range_hi REAL,           -- range：目标级别表达式值区间（可单边）
  severity      TEXT NOT NULL DEFAULT 'soft',    -- 'hard'|'soft'（hard 报告标红，不阻断推演）
  builtin       INTEGER NOT NULL DEFAULT 0,      -- 1=内置预设（可改可停用可删，seed 幂等恢复）
  pack_id       TEXT,                     -- 预设来源（'builtin'）
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_mech_corr_scope ON mechanism_correlations(process_code, enabled);
ALTER TABLE scaleup_runs ADD COLUMN family_tag TEXT;          -- D1 用
ALTER TABLE scaleup_runs ADD COLUMN mechanism_json TEXT;      -- M4 校核结果持久化
ALTER TABLE distillation_corpus ADD COLUMN quality_score REAL;      -- F1 用
ALTER TABLE distillation_corpus ADD COLUMN quality_scored_at TEXT;  -- F1 用
```

**新服务 `src/services/mechanism-correlation-service.ts`**：
- CRUD（save 前：validateExprAst(expr, {root:'number'})，criterion='boolean' 时用 boolean 根；占位符未全绑定 → 拒绝 enabled=1，loud 中文错误）。
- `resolveAst(row)`：$占位符经 binding_json 替换为真实 field_code；未解析 → skip loud。
- `evaluateCorrelation(row, basisValues, targetValues)`：求值前两侧 valuesMap 各走单位归一（复用既有 unit_conversions 归一函数到 base 单位，T3 已有能力，grep `unit_conversions` 找现成入口）；ratio：基准值 |x|<1e-12 → skip「基准值过小无法计算比值」；返回 `{ passed, basis_value, target_value, deviation_pct?, criterion, severity, description }`。
- 量纲一致性检查（field_type_dimensions 可查到的字段做 M/L/T/Θ 指数校核）**warning-only**，查不到的字段静默放过。

**IPC（`src/main/ipc/` 挂 scaleup 模块或新 mechanism.ts）**：`mechanism:list / save / delete / resetBuiltins`（写走 `scaleup.edit` token）；preload 同步 `window.api.scaleup.mechanism*` 或独立命名空间（与既有风格一致即可）。

**测试段 `SMM2`**：建表/合包演练（LATEST_PACK_ARTIFACTS v22）、CRUD、占位符绑定闸、ratio/range/boolean 三态、基准除零 skip、单位归一生效、量纲 warning。

---

## §M3 内置预设包（7 条，与 M2 同棒）

幂等 seed（builtin=1, pack_id='builtin'，enabled=0 出厂**默认停用**，绑定后由用户启用）。占位符 + 中文标签 + 默认判据（Fable 定稿，实现照抄）：

| 名称 | 公式（数值根 AST） | 占位符 | 判据默认 |
|------|------|------|------|
| 单位体积功率 P/V 恒定 | $power / $volume | $power=搅拌功率(kW)、$volume=有效体积(m³) | ratio ±20% soft |
| 搅拌雷诺数保持 | $density * $rpm * pow($impeller_d, 2) / $viscosity | $density=密度、$rpm=转速(1/s)、$impeller_d=桨径(m)、$viscosity=粘度(Pa·s) | ratio ±30% soft |
| 叶端速度恒定 | 3.14159265 * $rpm * $impeller_d | 同上两项 | ratio ±15% soft |
| 传热比表面积 A/V | $heat_area / $volume | $heat_area=传热面积(m²)、$volume=有效体积(m³) | ratio ±50% soft（放大传热瓶颈提示） |
| 停留时间恒定 | $volume / $flow_rate | $volume、$flow_rate=进料体积流量(m³/h) | ratio ±10% soft |
| Arrhenius 温度敏感性 | exp(0 - 50000 / (8.314 * $temp_k)) | $temp_k=反应绝对温度(K)；活化能 50000 J/mol 为 const，描述注明「请按体系修改」 | ratio ±20% soft |
| 弗劳德数保持 | pow($rpm, 2) * $impeller_d / 9.81 | 同雷诺数占位 | ratio ±20% soft |

**测试段并入 SMM2**：seed 幂等（跑两次不重复）、resetBuiltins 恢复默认、出厂 enabled=0。

---

## §M4 推演接线

**落点**：[scaleup-service.ts](../../src/services/scaleup-service.ts)（run 主流程 + `buildFeasibilityReport`）、page-economics-center.js / page-scaleup-center.js（What-if 透出，复用 E3 的 `_econWhatIfRuleCheckHtml` 样式口径 hard 红/soft 黄）。

- run 时组 basis/target 双 valuesMap（基准=basis_task 实测/录入值，目标=预测+用户覆盖），逐条评估生效关联式（全局 + 同工艺），结果数组写 `scaleup_runs.mechanism_json`（过 X5 键断言口径：落库前键存在性校验）。
- `buildFeasibilityReport` sections 增第八章「机理校核」：逐条 名称/基准值/目标值/偏差%/判据/结论（通过✔/超限⚠/跳过原因），全部人语。
- ML 契约不变：不新增 Python 端点（校核纯 TS 侧）。

**测试段 `SMM4`**：双上下文评估、mechanism_json 落库 + 键断言、报告章节存在、skip 不判违规、What-if HTML 片段含 soft 黄标。

---

## §F1 语料质量评分（可配权重）

- 设置键 `corpus_quality_weights`（走 window.api.setting）：`{ base:50, adopted:+20, rejected:-15, class_a:+15, class_b:+5, class_c:-5, verified:+10 }`，clamp 0-100。
- 关联口径：corpus → task_id → recommendations（采纳/驳回）→ execution_feedbacks.sample_class；preferred_label 非空视作人工验证。
- IPC：`corpus:recalcQualityScores`（批量重算，写 quality_score/quality_scored_at）+ list 返回带分；SFT/DPO 导出函数加 `minScore?` 参数过滤。
- 前端：语料中心权重配置行编辑（数字输入，禁裸 JSON）+「重算评分」按钮 + 列表分数列。

**测试段 `SMF1`**：默认权重打分、自定义权重生效、clamp、导出过滤、未评分行为 NULL 不参与过滤误杀。

---

## §F2 飞轮健康度四卡（Sonnet）

语料中心页顶部四张 gw-card：30 天语料增速（周分桶迷你条形）/ 验证率（已验证÷总数）/ 分数分布（高≥70 中 40-70 低<40 三段）/ 导出统计（SFT/DPO 次数与最近时间，来源 audit 或导出流水，落地时 grep）。纯只读聚合 IPC `corpus:flywheelStats`。测试段 `SMF2`（聚合口径）。

---

## §D1 推演族聚合

- **族键** = `project_id + from_level + '→' + to_level + COALESCE(family_tag,'')`；family_tag 写走 `scaleup.edit`（`scaleup:setFamilyTag`），UI 下拉选已有标签可新建。
- 只读 IPC `scaleup:familySummary`：每族返回 run 数、时间序命中率（复用 T2 命中率管道逐 run 算）、首末 run 的 CI 宽度比（ci_k_used×σ 口径，取 predict_json 区间宽度均值比）、最近一次回录偏差 Top3（|actual−predict|/|predict| 逐字段）。
- 驾驶舱卡：命中率趋势迷你折线（Canvas，复用 What-if 曲线画法）+ CI 收窄百分比 + 偏差 Top3 人语字段名；点击跳放大中心族视图（路由带 context）。
- **测试段 `SMD1`**：族键聚合（含 NULL tag）、命中率序列、CI 比值、空族/单 run 优雅缺省。

---

## §R 组 全局收官审查

- **R1（Fable）**：expression 引擎（含 M1 diff 全文评审）、desensitization-pipeline restore 白名单、ipc-capabilities HIGH_RISK_OPS 覆盖 vs 36 模块写操作清单逐条比对、金丝雀 fail-closed 复验。产出：docs/V5.4/审查报告-R1-安全链路.md。
- **R2+R3（GPT5.6，只读同棒）**：产出 docs/V5.4/审查报告-R2R3-契约漂移与死代码.md，问题按 P0（错误事实/安全相关）/P1（漂移会误导接手者）/P2（整洁度）分级，**不改任何代码**。修复由 Fable 按级排波次。
- **R4（Sonnet）**：阶段一产出 docs/V5.4/审查报告-R4-视觉巡检V2-漂移清单.md（逐页逐条：页面/位置/违反的契约/建议改法）；阶段二按清单批量修缮（每页小批提交口径）；阶段三（design-lint 存量清零 + Playwright 双主题截图基线）待阶段一结果评估后由 Fable 定范围。

---

## 完成记录（各项完工由当事模型追加）

- 2026-07-12 D1 后端：完成手动族标签与只读族聚合，未改 UI/推演主流程/ML 端。`scaleup:setFamilyTag` 写入 `family_tag`（trim 空串→NULL，`scaleup.edit` token）；`listFamilyTags(projectId?)` 返回去重标签；`familySummary(projectId?)` 一次查询 runs 后内存分组，输出 run 数、按时间排序的 T2 同口径逐 run 命中率、首末 CI 宽度均值比和最新回录偏差 Top3（批量字段字典人语名回退）。单 run/无 CI/无回录均返回 null 或空数组而不抛错。`SMD1` 覆盖分族、鉴权闸、空串、命中率、CI、Top3 和缺省。验证：`npm run verify` 全绿，842/0/17（859 项）。

- 2026-07-12 F1：完成可配语料质量评分。设置键 `corpus_quality_weights` 缺省为 `{base:50, adopted:20, rejected:-15, class_a:15, class_b:5, class_c:-5, verified:10}`；按建议最终态、任务级 A/B/C 样本分类和非空 `preferred_label` 批量重算并 clamp 0–100，写入既有 v22 的 `quality_score/quality_scored_at`。`corpus:recalcQualityScores` 沿用 corpus 写操作鉴权；SFT/DPO 导出接收可选 `minScore`，仅过滤已评分低分条目，未评分 NULL 不误杀。语料中心新增结构化权重编辑、重算操作、分数列表列和最低分导出对话框。`SMF1` 覆盖默认/自定义权重、clamp、SFT+DPO 阈值和 NULL 分。验证：`npm run verify` 全绿，837/0/17（854 项）。

- 2026-07-12 M1：完成函数白名单 AST 与数值根入口；后端加入 `fn` 节点、`root:'number'` 校验、函数定义域/有限数 `ExprEvalSkip` 守卫及人语/字段遍历；前端自由文本支持 `^` 右结合、函数调用与中文别名，并为结构化编辑器提供函数只读人语回退。改动：`src/services/expression-rule-service.ts`、`src/renderer/pages/expr-free-text-parser.js`、`src/renderer/pages/page-rules-center.js`、`src/renderer/locales/en.js`、`test/run-tests.js`、`docs/V5.4/list.md`、`docs/V5.4/PLAN-实现规格.md`。验证：`npm run verify` 全绿，815/0/18（833 项）。待 Fable 安全评审后方可启动 M2。
- 2026-07-12 M4：接通 `mechanismCorrelationService` 到放大 run、报告与结果卡。基准 map 取 basis_task 三值表并携带字段单位；目标 map 由预测均值叠加用户覆盖；仅评估 enabled=1 的全局/同工艺关联式，skip 原样落库且不阻断。`mechanism_json` 通过集中关键键断言，报告新增第八章，人机界面按 hard 红/soft 黄/skip 灰呈现。验证：`npm run verify` 全绿，826/0/17（843 项）。
- 2026-07-12 M5+R4 阶段二：M5 机理库管理前端落地「机理校核」Tab，鉴于 E2 结构化编辑器面向布尔条件行、与机理库数值根公式架构不兼容，全面改用 W3 自由文本 + 人语只读预览为唯一编辑通道（非仅 fn 节点回退），builtin 预设仅开放占位符绑定与判据/级别/启停编辑。R4 阶段二完成 P0 全部 4 类修缮（经济中心 What-if 人语化、DOE 裸 JSON 阻断化 + 3 处人语化、gw-tag 短类名全仓库零残留并删除 styles.css 旧定义块）+ 部分 P1/P2 顺手修（rules-center form-* 统一、safety-center/scaleup-center 硬编码色改语义令牌、ml-monitor gwOnArg）；gwToolbar/gwDataTable 全面采纳、gwDrawer 迁移、ml-monitor/decision-center 剩余 34 处 rgba() 因工作量超出本次核心路径 ⏭ 跳过，留 R4 阶段三/收尾棒。验证：`npm run verify` 全绿，**832/0/17**（849 项）。详见 list.md 完成记录。
