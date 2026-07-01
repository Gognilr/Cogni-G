# Sonnet 开工提示词 — W4 CSS 批量 + W3 spec 落地

> 用法：把下面「==== 开工提示词 ====」之间的内容整段发给 Sonnet 4.6 会话。
> 它是自包含的：Sonnet 读两份 spec 文档即可独立执行，无需本会话上下文。

---

==== 开工提示词 开始 ====

你是工智策（E:\Cogni-G，Electron + TypeScript 主进程 + Vanilla JS 渲染层）的接力开发。Opus 已完成一轮 UI 审查并写好两份 spec，现在由你执行其中**低风险**的 UI/CSS 批量整改与架构 spec 落地。**严格照 spec 做，不扩大范围。**

## 先读这两份文档（唯一事实来源）
1. `docs/V3.0/UI审查-28项整改方案-任务文档.md` — 28 项的逐项定位/方案/归属，每项有确切 file:line。
2. `docs/V3.0/W3-架构spec-数据导入中心+功能解锁+禁用启用+单位.md` — §A/§B/§C/§D 四项架构 spec，含复制即用片段。

## 铁律（违反即返工）
- 后端 TS 严格模式，前端 Vanilla JS，**不引入框架**。
- 所有颜色/字号用 `styles.css` 的 CSS 变量（`var(--text-*)`/`var(--success)` 等），**不写死**。
- 用户输入入 HTML 前必过 `escapeHtml()`；数值用 `parseFloat/parseInt`。
- 图标用 `window.icon()`（ui-icons.js），**禁用 emoji**。
- 语义按钮（删除/禁用/确认）用**色调化**按钮（btn-tonal 风格），不用实色铺满；强饱和色只给告警/越界。
- **i18n 即时翻译**：每个新增中文文案用 `t('中文')` 包裹，并同步把「中文 key → 英文值」补进 `src/renderer/locales/en.js`。⚠ 有 `forEach(function(t))`/`var t=` 遮蔽时，翻译必须用 `window.t()`；勿用 `\n` 做 key（多行拆句）。
- **每完成一项**：`npx tsc --noEmit` 零错误 + `npx electron test/run-tests.js` 必须 **427/0/3 全绿**（约 2 分钟，这是回归防线，不可省）。

## 你做的范围（W4 CSS 批量 + W3 落地）
按下面顺序，**一项一提交、一项一回归**：

### 波次 1 · 纯 CSS/文案速胜（最低风险，先做）
- **#2** 案例复盘详情弹窗（`page-case-review.js`）：复盘摘要行加 `word-break:break-word;overflow-wrap:anywhere` 去溢出；结果摘要/偏差摘要正文字号统一 `calc(12px*var(--font-scale))`、`line-height:1.6`。
- **#3** 驾驶舱（`page-dashboard.js`）：① 移除页内冗余大标题「驾驶舱」；② 给「知识与系统底座」列表项补与「风险预警与待办行动」同款 hover 阴影——先 grep 风险预警卡用的确切 class **直接复用**。
- **#4⑥** 工艺组态设备健康基准：「已运行 N 天」颜色改 `var(--success)` 系淡绿；与「运行周期 已运行 N 小时」字号统一（同 12px）；两处颜色统一。
- **#4⑧** 编号规则（`page-process-graph.js:327` 的 `pgOpenCodeRuleEditor`）：把裸占位符 `{prefix}{segment}{seq}{seq:02}` 改成人话表格（前缀/区域段/流水号/补零流水号）+ 一行示例 `TIC-{segment}-{seq:02} → TIC-A-01`。
- **#18** 提示词模板（`page-prompt-center.js`）：列表加载后默认选中第一个并渲染详情，避免右侧空白。
- **#26①③④⑥** 系统设置（`page-settings.js`）：① 功能页签固定（同 §A2 的 flex 列布局思路）；③ 模型卡片按 `is_default desc, enabled desc` 置顶；④ 高级参数 Temperature 加中文「采样温度 Temperature」、加宽参数面板（左侧模型卡 grid 列数 -1 让出宽度）；⑥ 升级历史容器 `flex:1` 撑满、边框到底。
  > #26② 工作区底纹「删除」由 Opus 决策，**你先不动**。#26⑤ 已由 Opus 修。

### 波次 2 · 数据导入中心相关（参考 §A）
- **#1 / §A2** 数据导入中心页签固定：`page-data-gateway.js:renderDataGateway()` 的 `.card` 改 flex 列布局，`.audit-tabs` `flex-shrink:0`，`#dgTabContent` `flex:1;overflow:auto`。
- **#9 / §A6** 稳态诊断字段名双显：`_dgRenderNoWindowDiagnostics`（约 578）把 `field_code` 经本页 `ensureFieldMeta()` 字段表转成 `名称(code)`，缺失回退 code。
- **#7①②③** 位号映射（`_dgRenderMappingTab` 约 338）：① 倍率/偏置 placeholder 缩短（如「×1」「+0」）或改 label 防截断；② 倍率/偏置说明框 `width:100%` 拉满；③ 绑定列表套回收站分页（参考 `page-recycle-bin.js:95-103`）。
- **§A 四段式首屏卡**：实现 `_dgIntroCard`（spec §A1 有完整函数），给 6 个 `_dgRender*Tab()` 开头加常驻说明卡（文案按各 Tab 真实逻辑写实）。**数据浏览 #8（§A3）/化验预制模板 #10（§A4）涉及较多逻辑，先做四段式卡 + 排版框，复杂交互（默认30天曲线/相似框常驻/预制模板）若拿不准，标注 TODO 留给 Opus 复核，不要硬编。**

### 波次 3 · 禁用启用统一（§C，6 列表）
照 §C1 三条规范 + 复制即用片段，先改**一个**列表（建议脱敏规则）跑通模板，再铺开其余 5 个。
- **#12** 专家经验中心加删除按钮：若 `window.api` 已有经验删除 IPC 则直接用 + 二次确认（参考 `deleteDesenRule`）；**若无删除 IPC，标 TODO 给 Opus 补**，你先做其余。
- 案例复盘补独立状态列；约束规则补禁用整行置灰；字段分级矩阵/脱敏规则把状态列改为「只显示」、切换按钮移操作列 + 整行置灰。

### 波次 4 · 其余 CSS/显示项
- **#15①③** 审计日志（`page-audit-center.js`）：① 列表 `flex:1` 撑满到底、分页贴底；③ 操作/目标类型/目标ID 三列 `white-space:nowrap` + 合理列宽。（**#15② 任务ID 显示语义由 Opus 定，你先不动**。）
- **#19②③** 知识库：② 列表加分页（同回收站模式）；③ 预览 Modal 排版整理（标题/来源/正文滚动区/引用）。（#19① 已由 Opus 修。）
- **#20②** 反哺语料：任务类型 code→中文名（用 `taskTypeLabels` 单一事实来源）；用途 Few-Shot/DPO/SFT/RAG 加 tooltip 人话注释。（**#20① 导出文件夹对话框由 Opus 做**。）
- **#21** ML 预测查询空态文案重排为「一句话主因 + 三条短编号 + 一句行动」结构卡；预测概览改卡片/表格网格。
- **#25 滑块名** 敏感性分析滑块标签 field_code→field_name（同 #9 模式）。（#25①/② 后端由 Opus 处理。）
- **#5①** 规则与约束：补「约束规则」页签说明（随页签切换）+ 物理极值加同款检索框。

### 波次 5 · §B / §D
- **§D 方案 A**：`app.js:UNIT_OPTIONS` 补能量/电/体积单位 + `unitSelectHtml` 加「＋自定义…」入口（spec §D1 有做法，零 schema 改动）。
- **§B 功能解锁卡 UI**：驾驶舱卡片 + 接 `dashboard:getCapabilityProgress` IPC。**该聚合 IPC 由 Opus 写**——若 IPC 尚不存在，先做卡片骨架 + mock，标 TODO 等 Opus 的 IPC。

## 明确不要碰（Opus 高风险区，已修或待 Opus）
#22/#23/#24/#25①②（ML/Python/反算状态机）、#16①②（任务类型语义/关联规则）、#17/#19①/#28（已修）、#26②⑤（已定/已修）、#15②、#20①、#4③（X6 边 label 配置，需 Opus 给精确配置）、#4④⑤（X6 tooltip/日历，可做但拿不准就标 TODO）、§B 聚合 IPC、§C 专家经验删除 IPC（若缺）。

## 交付
每波完工：tsc 0 + `run-tests.js` 427/0/3 + i18n 补全；在 `docs/V3.0/PLAN.md` 末尾追加完成记录（一条波次一段，写清改了哪些 file 与要点）。遇到「拿不准是否属高风险/会动后端语义」的，**标 TODO 停手，写清卡点**，不要猜着改。

==== 开工提示词 结束 ====
