# 交接：前端 7 项 UI 修复（Sonnet 4.6 执行）

> 创建：2026-06-28 · 来源：Opus 本轮 10 项需求拆分（Q1/Q2/Q4/Q5/Q6/Q7/Q8 归此文档）
> 配套：Opus 自留 Q3（ML 预检接口）/ Q9（seed 稳态窗+配对）/ Q10（X6 边动画），不在此文档。

## 0. 全局铁律（开工前必读，违反即返工）
1. **不用 worktree、不建 .bak**：直接在主树 `E:\Cogni-G` 改（用户自己手动备份）。
2. **前端只改 `src/renderer/pages/*.js` 和 `src/renderer/styles.css`**；不动 `app.js` 核心路由层。后端 TS 严格模式，前端 Vanilla JS，无框架。
3. **即时 i18n**：任何新增中文 UI 文案，当场用 `t('中文')` 包裹，并把「中文→英文」补进 [`src/renderer/locales/en.js`](../../src/renderer/locales/en.js)（中文原文即 key）。⚠ 勿用 `\n` 做 key（多行拆句）。`forEach(function(t))`/`var t=` 等遮蔽作用域内要翻译必须用 `window.t()`。
4. **数值输入**用 `parseFloat`/`parseInt`（项目有 `safeParseFloat`），**所有用户输入进 HTML 前过 `escapeHtml()`**。
5. **完工 DoD**：① `npx electron test/run-tests.js` 全绿（约 2 分钟，回归防线，不可省）；② `npm run build`（tsc）零错误。两者都过才算完工。
6. **颜色用 CSS 变量**，不写死 hex（除非是给 X6 SVG 喂色——本文档 7 项都不涉及 X6，无此问题）。
7. 任务状态源是 [`docs/V3.0/list.md`](list.md)；领项→占位→完工更新。本文档 7 项可一次性领。

---

## Q1 决策中心结论图 & 任务编辑图 增加节点悬停胶囊
**参照基准**：图谱中心已有胶囊（名称＋位号＋介质），实现见 [`page-process-graph.js:641-677`](../../src/renderer/pages/page-process-graph.js#L641)（`_pgEnsureTooltipEl` / `_pgShowNodeTooltip` / `_pgMoveNodeTooltip` / `_pgHideNodeTooltip`）。

**改法**：
1. 在 `src/renderer/pages/` 抽一个**共享胶囊助手**（建议放 `ui-components.js`，导出 `window.makeGraphNodeTooltip()` 或直接复制三个函数到两页，避免和 `_pg*` 命名冲突）。胶囊内容：第一行 `display_name`（加粗）、第二行 `node_code`（等宽次要色）、若有 `medium` 再加「介质：xxx」。样式照搬基准（fixed 定位、`pointer-events:none`、`var(--color-bg-elevated)` 底、`var(--border)` 边、`z-index:9999`）。
2. **决策中心**：在 [`page-decision-center.js:1672`](../../src/renderer/pages/page-decision-center.js#L1672) `model.nodes.forEach(... addNode(_buildDecisionOverlayNodeCfg(nd)))` 处，确保节点 `data` 里带上 `node_code/display_name/medium`（查 `_buildDecisionOverlayNodeCfg`，缺啥补啥到 `data`）。然后在 [`_decisionOverlayGraph` 创建后（约 1699 行 `node:click` 旁）](../../src/renderer/pages/page-decision-center.js#L1699)补 `node:mouseenter/mouseleave/mousemove` 三个监听，调共享胶囊。
3. **任务编辑图**：同理在 [`page-task-data-editor.js:1371`](../../src/renderer/pages/page-task-data-editor.js#L1371) 的节点 `data` 补 `node_code/display_name/medium`（看 `_editorBuildGraphViewNode`），并在 [`_editorGraph` 的 `node:click`（约 1376 行）](../../src/renderer/pages/page-task-data-editor.js#L1376)旁补三个 hover 监听。
4. 两页 X6 实例 `dispose()` 时记得隐藏/移除胶囊，避免残留。

**DoD**：决策中心结论图、任务编辑工况图，鼠标悬停任一节点都弹出与图谱中心一致的胶囊；移开消失；切页/重渲不残留。

---

## Q2 任务区卡片按任务类型显示「必填/建议填/选填」常驻徽标
**现状**：要求等级元数据**已存在**但只在「空态」用：
- [`page-task-data-editor.js:2582` `_EDITOR_SECTION_REQUIREMENT`](../../src/renderer/pages/page-task-data-editor.js#L2582)：`{ taskType: { source/sample/sink: 'required'|'suggested'|'optional'|'reverse'|'na' } }`。
- [`1694` 行引导矩阵](../../src/renderer/pages/page-task-data-editor.js#L1694)：按 taskType × {raw/proc/stage/prod} 给更细文案（★必填 / 建议填 / 选填 / 不需要 …）。
- 空态渲染在 [`_editorSectionEmptyState`（约 2591-2608）](../../src/renderer/pages/page-task-data-editor.js#L2591)。

**改法**：把要求等级做成**常驻徽标**，挂到每个任务区卡片/分区表头（有无数据都显示，不再只在空态）：
1. 写一个 `_editorReqBadge(level)` 返回小徽标 HTML：`required`→「★必填」、`suggested`→「建议填」、`optional`→「选填」、`reverse`/`na`→不显示或「反推专用」/「不需要」。**颜色用 CSS 变量、低饱和**（必填可用 `--danger`/`--warning` 描边 tag，建议填/选填用中性 `--text-secondary`），统一走项目 `gw-tag` 风格（见 rules-center 的 `gw-tag tag-success/tag-warning`）。
2. 找到各任务区/分区**表头渲染处**（source/device/sample/sink 区块标题），把徽标插到标题右侧。device（工艺/装置区）若细分 raw/proc/stage/prod，用 1694 矩阵取对应等级；source/sample/sink 用 `_EDITOR_SECTION_REQUIREMENT`。
3. 当前任务类型从编辑器现有 `taskType` 变量取（搜 `_EDITOR_SECTION_REQUIREMENT[taskType]` 现有用法照抄）。

**DoD**：切换不同任务类型，各区块标题旁的「必填/建议填/选填」徽标随类型变化且与空态文案口径一致；填了数据后徽标仍在。新文案补 en.js。

---

## Q4 字典管理：检索移到「新增」前，并给所有页签都加
**现状**：字段字典 Tab 检索框在**表体顶部整行**（[`page-process-graph.js:5109`](../../src/renderer/pages/page-process-graph.js#L5109)，`#pgDictFieldSearch` + `_pgDictFilterFields`），「新增字段」在 header actions（[`5106`](../../src/renderer/pages/page-process-graph.js#L5106)）。其余 Tab（区域/工段/原料/产品/设备类目/单位/物性关联式）**无检索**。
- 面板外壳：[`_pgDictPanelShell(opts)`（4365）](../../src/renderer/pages/page-process-graph.js#L4365)，header 右侧渲染 `opts.actions`。
- 新增按钮工厂：[`_pgDictAddBtn(onclick,label)`（4380）](../../src/renderer/pages/page-process-graph.js#L4380)。
- 各 Tab 调用点：区域 [`4507`](../../src/renderer/pages/page-process-graph.js#L4507)、工段 [`4591`](../../src/renderer/pages/page-process-graph.js#L4591)、原料 [`4692`](../../src/renderer/pages/page-process-graph.js#L4692)、产品 [`4879`](../../src/renderer/pages/page-process-graph.js#L4879)、字段 [`5104`](../../src/renderer/pages/page-process-graph.js#L5104)、设备类目 [`5676`](../../src/renderer/pages/page-process-graph.js#L5676)、单位 [`6124`](../../src/renderer/pages/page-process-graph.js#L6124)、物性 [`6201`](../../src/renderer/pages/page-process-graph.js#L6201)。

**改法**：
1. 给 `_pgDictPanelShell` 增加可选 `opts.search`（一段 `<input>` HTML），渲染在 header actions 区**「新增」按钮左侧**（即 `actions` 容器里 search 在前、addBtn 在后）。
2. 写统一的**纯 DOM 子串过滤**（照搬字段 Tab 的 `data-fsearch` 方案，见 [`5050-5057`](../../src/renderer/pages/page-process-graph.js#L5050) 和行上的 `data-fsearch` 属性 [`5081`](../../src/renderer/pages/page-process-graph.js#L5081)）：每个 Tab 的每行加 `data-search="<小写 拼接的可搜字段>"`，过滤函数按 Tab 各自的容器 id 切换显隐、保持输入焦点。
3. **把字段 Tab 现有的体内检索框移到 header**（用新的 `opts.search` 槽），删掉表体顶部那行，行为不变。
4. 给区域/工段/原料/产品/设备类目/单位/物性各 Tab 都接上同款检索（占位文案如「检索区域（编码/名称）」），位置一致（新增左侧）。

**DoD**：每个字典页签都有检索框、位于「新增」按钮左侧、只过滤本页签行、输入不失焦；字段页签行为与原来一致。新占位文案补 en.js。

---

## Q5 规则与约束中心 vs 物理极值管理：三处一致化（已定：中性无色）
**落点**：[`page-rules-center.js`](../../src/renderer/pages/page-rules-center.js)。约束规则表 [`143-190`](../../src/renderer/pages/page-rules-center.js#L143)；物理极值表 [`610-646`](../../src/renderer/pages/page-rules-center.js#L610)。

**三处改法**：
1. **禁用行置灰**：物理极值行（[`613-627`](../../src/renderer/pages/page-rules-center.js#L613) `var rows = ilPaged.map(...)` 的 `<tr>`）当 `row.enabled === 0` 时给 `<tr style="opacity:0.5">`（对齐约束规则 [`185`](../../src/renderer/pages/page-rules-center.js#L185) 的写法）。**操作列按钮保持可点**（opacity 不挡点击，启用/删除照常工作，已验证按钮 onclick 用 idx 缓存方案没问题）。
2. **上下限着色统一为中性无色**：把物理极值「极限下界」`min_value`（[`616`](../../src/renderer/pages/page-rules-center.js#L616) 现 `color:var(--success)`）和「极限上界」`max_value`（[`617`](../../src/renderer/pages/page-rules-center.js#L617) 现 `color:var(--danger)`）的语义色**去掉**，改为默认正文色 + 右对齐 + 等宽（`mono-num` 保留，`color` 用 `var(--text-primary)` 或不写）。约束规则的下限/上限本就中性，无需改。（符合 ISA-101：强饱和色只留给越界/告警。）
3. **编码列样式统一**：约束规则「规则编码」`rule_code`（表列定义 [`146`](../../src/renderer/pages/page-rules-center.js#L146) `mono:true`）与物理极值「参数编码」`param_code`（[`614`](../../src/renderer/pages/page-rules-center.js#L614) `class="mono-num text-xs" style="color:var(--accent)"`）样式不一。统一为同一口径——**建议两边都用等宽 + accent 蓝**（即给约束规则 rule_code 也上 accent 蓝），或都中性等宽；二选一即可，**保持两表一致**。π均值/π半程那两列的次要色保留。

**DoD**：物理极值禁用行半透明置灰且启用/删除/编辑仍可点；两表的上下限均为中性等宽右对齐、无绿红；两表编码列样式一致。

---

## Q6 大面积表格不滚动（ML 监控全页签 / 备份 / 许可证）——根因已锁定
**真因**：`#mlTabContent` 等容器同时挂 `.data-panel` + `.overflow-y-auto`，而 [`.data-panel{overflow:hidden}`（styles.css:5322）](../../src/renderer/styles.css#L5322)在源码顺序上**晚于** [`.overflow-y-auto{overflow-y:auto}`（4154）](../../src/renderer/styles.css#L4154)，同特异度后者被覆盖 → 内容被裁、不滚动。受影响：[`page-ml-monitor.js:138`](../../src/renderer/pages/page-ml-monitor.js#L138)、[`page-backup.js:48`](../../src/renderer/pages/page-backup.js#L48)、[`page-license-center.js:246`](../../src/renderer/pages/page-license-center.js#L246)（都写了 `class="data-panel flex-1 overflow-y-auto"`）。

**改法**：
1. **一条 CSS 全局修复**：在 `styles.css` 适当位置（建议紧跟 `.data-panel` 定义之后）加：
   ```css
   .data-panel.overflow-y-auto { overflow-x: hidden; overflow-y: auto; }
   ```
   双类选择器特异度（0,0,2,0）> `.data-panel`（0,0,1,0），稳定生效，一次修好三页。
2. **收益矩阵结果表「锁表头、仅数据滚」**：增益矩阵结果表渲染在 [`page-ml-monitor.js:3823+`](../../src/renderer/pages/page-ml-monitor.js#L3823)（`mlGainMatrixCompute`/结果 panel）。把结果表包进一个**限高滚动容器**（如 `style="max-height:52vh;overflow:auto"`）并给 `<thead>` 加 `class="sticky-head"`（项目已有 `.data-table thead.sticky-head th{position:sticky;top:0}` [`styles.css:1153`](../../src/renderer/styles.css#L1153)，照预测/历史 Tab 的 `data-table` + `sticky-head` 用法，见 [`2852`](../../src/renderer/pages/page-ml-monitor.js#L2852)/[`2887`](../../src/renderer/pages/page-ml-monitor.js#L2887)）。

**DoD**：ML 监控所有页签、备份页、许可证中心页内容超高时可滚；收益矩阵结果表表头吸顶、仅数据区滚动。建议跑起来用 DevTools 复测。

---

## Q7 敏感性分析：滑块名 + 右侧曲线看不懂
**落点**：[`page-ml-monitor.js`](../../src/renderer/pages/page-ml-monitor.js) whatif 段。

**(a) 滑块只显示 code、无单位 —— 是个 bug**：[`3388`](../../src/renderer/pages/page-ml-monitor.js#L3388) `var db_rows = await window.api.dict.listFields({ limit: 1000 });` 两处错：①`dict.listFields(category?, processCode?)` 不接 `{limit}` 对象（误当 category）；②返回是 IpcResult `{ok,data}`，但 [`3390`](../../src/renderer/pages/page-ml-monitor.js#L3390) 用 `Array.isArray(db_rows)` 判断 → 恒 false → `fieldMeta` 恒空 → 所有滑块回退 `fieldCode`、`unit` 全空。
**修**：
```js
var dictRes = await window.api.dict.listFields();
var db_rows = (dictRes && dictRes.data) ? dictRes.data : (Array.isArray(dictRes) ? dictRes : []);
```
（同页 [`513`](../../src/renderer/pages/page-ml-monitor.js#L513) 已有正确写法可照抄。）修完后 [`3414`](../../src/renderer/pages/page-ml-monitor.js#L3414) `meta.field_name`、`meta.unit` 即生效，滑块显示「字段名称 (code)」+ 单位。

**(b) 曲线让人看不懂**：图 [`_buildSweepChartSvg`（3580）](../../src/renderer/pages/page-ml-monitor.js#L3580) 无图例、无轴标题。`_buildSweepResultHtml`（[`3560`](../../src/renderer/pages/page-ml-monitor.js#L3560)）只在顶部写了「调节字段/范围」。
**修**：
1. 在结果区（`_buildSweepResultHtml` 头部或每张图下方）加**图例**：实线=预测值、半透明阴影带=q10–q90 置信区间、灰色虚线段=超出模型经验范围(OOD)。
2. 每张 SVG 加**轴标题**：X 轴=「<调节字段名> (<单位>)」、Y 轴=「<目标名> (<单位>)」（目标名走现有 `_mlFieldLabel(target)` [`3642`](../../src/renderer/pages/page-ml-monitor.js#L3642)）。可在 SVG 内加 `<text>` 或在图外用小字标注。

**DoD**：滑块显示人类可读字段名+单位；曲线有图例和 XY 轴含义说明，非专业用户也能看懂。新文案补 en.js。

---

## Q8 目标反算：目标/可调参数下拉混乱、撞「尚未训练」
**根因**：[`_mlBuildFieldOptgroups(fields, priorityCats)`（480）](../../src/renderer/pages/page-ml-monitor.js#L480) 把**非优先分类也全部 append**（[`490` `Object.keys(byCat).forEach(... order.push(c))`](../../src/renderer/pages/page-ml-monitor.js#L490)），所以 [`mlPopulateReverseDropdowns`（507）](../../src/renderer/pages/page-ml-monitor.js#L507) 的两个下拉都灌了全量字段：目标下拉（[`520-522`](../../src/renderer/pages/page-ml-monitor.js#L520)）和可调参数下拉（[`524-526`](../../src/renderer/pages/page-ml-monitor.js#L524)）互相串味——「产品硫含量」既能当目标又能当可调参数。

**改法**：
1. 给 `_mlBuildFieldOptgroups` 加一个可选 `allowedCats`（白名单）参数；为空时维持旧行为（其它调用点不受影响），传了就**只渲染白名单分类**。
2. 目标下拉：`allowedCats = ['product','intermediate']`；可调参数下拉：`allowedCats = ['process','raw_material']`。这样产品类不再出现在可调参数、工艺类不再出现在目标。
3. **互斥**：已被添加为「目标指标」的字段，不能再选为可调参数（反之亦然）。在 `mlAddReverseTarget` / `mlAddReverseConstraint`（搜这两个函数）里加重复/冲突校验，命中给 `showToast(...,'error')`。
4.（推荐，非必须）目标下拉**优先/只列已训练目标**，从源头消除「尚未训练」死路：已训练目标列表可参考 [`_mlReverseTabOnEnter`（1954）](../../src/renderer/pages/page-ml-monitor.js#L1954) 和「尚未训练」错误卡（[`1994`](../../src/renderer/pages/page-ml-monitor.js#L1994)）现有数据源。若实现成本高，本条可留 TODO，但 1-3 必须做。

**DoD**：目标下拉只含产品/中间产物，可调参数下拉只含工艺/原料；同一字段不能同时进两边；选目标后不再轻易撞「尚未训练」。新文案补 en.js。

---

## 完工后
- 跑 `npx electron test/run-tests.js` 全绿 + `npm run build` 零错误。
- 在 [`docs/V3.0/PLAN.md`](PLAN.md) 追加完成记录（Rule 7），更新 `list.md` 状态。
- 7 项均为前端，**理论不需要 ML 服务在线**（S55 那类离线会 skip，属正常）。
