# V5.1 产品化增强 · 任务状态源（list.md）

> **立项**：2026-07-09（Fable 5 规划）
> **定位**：**功能冻结波次**——不新增任何业务能力，只做「已有能力的产品化、可视化、上手体验」。V4.0 20 项 + V5.0 9 项已全部完成，本波次的目标是让它们**被看见、被用起来、5 分钟能上手**。
> **来源合并**（三份文档在此收敛，本文件是唯一状态源）：
> ① GPT5.5《[经济与放大中心产品化升级方案-2026-07-04](../V5.0/经济与放大中心产品化升级方案-2026-07-04.md)》修订版（原方案不知道同日 O3/G9-G13 已落地，已按源码修正数据源）
> ② 《[整改分工-2026-07-04](../V5.0/整改分工-2026-07-04.md)》遗留 S9/S10 → 移交至此（原文件已标注）
> ③ 首页指挥中心 + 上手体验新规划（2026-07-09）
>
> **状态图例**：⬜ 待领 / 🔄 进行中 / ✅ 已完成（领到即占位 ⬜→🔄，完工 🔄→✅ 并在文末追加完成记录）

---

## 〇、三模型分工总原则（token 最省）

| 模型 | 职责边界 | 铁律 |
|------|----------|------|
| **GPT5.5** | 纯后端：服务层聚合、只读 IPC、SQL、种子数据 | **绝不碰 `src/renderer/**`**；只补只读聚合，不重造计算逻辑 |
| **Sonnet 4.6** | 全部渲染层：`pages/*.js`、ui-components 消费侧、i18n 直出 | 只消费既有/GPT 产出的 IPC；组件用 O5 已沉淀的 `gwTabs/gwButton/gwInput/gwSelect/gwField`，**禁止自造 Tab/按钮体系** |
| **Opus 4.8** | 安全敏感（Capability Token 门禁流）、组件 API 设计、ML 契约敏感逻辑、跨层契约定义 | 契约定义后写入本文件对应项，Sonnet/GPT 按契约各改自己那一半 |
| Fable 5 | 规划、评审、验收、本文件维护 | — |

**跨层任务协作方式**：标注「⚙GPT / 🎨Sonnet / 🛡Opus」的任务，各模型只改自己层；接口形状以任务描述中的契约为准，先后端后前端。

**红线（每项都适用）**：Vanilla JS 无框架；`escapeHtml()`；`parseFloat/parseInt`；i18n 即时翻译（`t('中文')` + en.js）；**无实时轮询**（进页拉一次 + 手动刷新）；价格/成本/毛利不出境；颜色/字号只用 styles.css CSS 变量 + `window.icon()`；完工过 `npm run verify`。

---

## 波次 P0 · 上手体验（最高优先——后端已全部就绪，只欠 UI）

> 背景：演示数据启动即幂等播种（[database.ts:291](../../src/main/database.ts) `seedNeedleCokeEconomicDemo/OperationalDemo`），`demo:install/clear`（admin + `demo.manage` 一次性 token）与内置 `.cgpack`（`pack:listBundled/importBundled`）后端全在，但**渲染层零调用**；演示价格账套**默认不激活**导致经济中心一片 0。

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| U1 | **首启向导（本波次最高杠杆）**：库内无用户任务/首次登录时弹三步向导——①载入演示工艺包（`pack.listBundled/importBundled`，参考 [page-process-graph.js:3749](../../src/renderer/pages/page-process-graph.js) 既有调用）②安装并启用演示数据（`demo:install` + 激活演示账套 `econ.activateBook`）③指向 app.js 既有「全流程总向导条」跑一遍针状焦流程。⚙GPT：✅ `demo:status` 返回 `{installed,book_id,book_active,summary,installed_detail_count}`；🛡Opus：向导内 `demo.manage` + `pack.import` 双 token 获取时序（复用 O4 共享缓存约定 `withCapability`），preload 若缺 `demo:clear` 暴露则补一行；🎨Sonnet：向导 UI（gwField/gwButton，可跳过、可在设置页重新打开） | app.js 首启检测 + 新 `pages/onboarding-wizard.js` | ⚙🛡🎨 三层 | ✅ | 2.5 |
| U2 | 设置页「演示数据」区块：安装状态（`demo:status`）+ 一键清除（`demo:clear`，admin 可见）+ 重开首启向导入口 | page-settings.js | 🛡Opus 定 token 流 + 🎨Sonnet UI | ✅ | 0.5 |
| U3 | **全局空状态组件** `gwEmptyState(title, reason, actions[])`：替代各页空表/零值——明确说「缺什么、去哪补、或一键载入演示」。组件 API 由 Opus 并入 O5 规范定稿；随后 Sonnet 替换五处最痛的空状态：经济中心缺价/缺绑定、放大中心无项目、DOE 无战役、安全中心无研究、反馈中心无任务 | ui-components.js + 五页 | 🛡Opus API + 🎨Sonnet 替换 | ✅ | 1.5 |
| U4 | 简易/专家模式：全局「研究级功能」折叠开关（先例：ML 监控页已有研究级分析折叠），操作员角色默认简易——隐藏因果推断/反算/机理发现/π 校核等研究入口，保留任务流五页 + 驾驶舱。复用 `applyRoleVisibility` 既有机制扩展，不新增权限模型 | app.js 可见性层 + 各页 data-attr | 🎨Sonnet（Fable 评审可见性清单） | ✅ | 1 |

---

## 波次 R · 整改遗留收口（移交自《整改分工》S9/S10）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| R1 | **四项只读渲染**（后端数据早已就绪，S9 原文）：①SOP 操作包络带展示（读 content_json P10–P90 带）②放大 π 准数结论卡（`scaleup.assessPiSimilarity` → pass/warn/insufficient 徽标 + conserved/violated 清单；同时在推演结果顶部提示相似性不足）③DOE 收官提示（`doe.convergence` 的 `should_stop/stop_reason` → 收敛进度条 + 「建议停止」横幅；第 0 轮标注 LHS 空间填充）④HAZOP 5×5 风险矩阵图（解析 `risk_rank` `Sx-Ly-level` 编码，CSS grid 着色，无需图表库） | page-case-review / page-scaleup-center / page-doe-center / page-safety-center | 🎨Sonnet | ✅ | 2.5 |
| R2 | 五页复制的工具函数下沉（`_hzUnwrap/_doeErr/_hzJs` 等）到 ui-components.js 单份（S10 原文；结合 O5 的 gw 组件替换四套自造 Tab） | ui-components.js + 五页 | 🎨Sonnet | ✅ | 1 |

---

## 波次 D · 首页指挥中心（一张图，单页 + 场景切换，**不加侧栏菜单项、不做下拉**）

> 布局决策（2026-07-09 定稿）：**全系统只有一个驾驶舱页面 = 现有 page-dashboard 升级**。GPT 方案的 E1「经营驾驶舱」与 S1「项目驾驶舱」**降格为各中心页内的默认总览 Tab（薄层）**，与首页共用同一套 ui-components 结论卡组件——一套组件、两处渲染，不是三个驾驶舱。首页内部用**顶部分段控件做场景切换**（全局 / 经营 / 研发放大 / 安全合规），侧边栏保持扁平不动。

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| D1 | 场景聚合只读 IPC `dashboard:sceneSummary`：一次返回四域结论——经营（最新任务毛利快照 + 缺价/缺绑定计数，复用 economic-calc + econ_calc_snapshots）、放大（各项目最新推演的 OOD/失败概率/ROI）、实验（各 DOE 战役收敛状态）、安全（HAZOP 未复核行数 + MOC 未关闭单数）。返回 `{economics,scaleup,experiments,safety}`，每域均含 `available` 并独立降级；免 token。 | src/main/ipc/dashboard.ts + preload | ⚙GPT5.5 | ✅ | 1.5 |
| D2 | 首页 bento 重构：顶部场景分段控件（gwTabs）+ 全局场景 =「任务流带（保留）+ 四域结论卡（消费 D1）+ 能力解锁进度卡（保留）+ 分析发现徽标（保留）」；各域场景 = 该域结论放大 + 「进入中心」跳转。KPI 大数字数字滚动动画（CSS/rAF，无库）、结论徽标复用 R1/E/S 的同一套组件 | page-dashboard.js | 🎨Sonnet | ✅ | 2.5 |
| D3 | **SVG 工艺一张图（中央主视觉）**：直读 `cp_graph_nodes.x/y` + edges 画轻量只读 SVG 缩略图（**不引 X6**，避开 389KB page-process-graph 耦合与 W2-4），节点按 `econ:equipmentLossNode` 经济数据着色（毛利贡献/能耗热度，CSS 变量色阶），悬停显示节点名+数值，点击跳图谱页定位。⚠ 红线注记：任务派生静态快照、进页拉一次、无轮询——**这不是数字孪生**（永久规则 #6 边界内） | page-dashboard.js 内独立函数或 ui-components | 🎨Sonnet（Fable 评审红线） | ✅ | 2 |

---

## 波次 E · 经济中心产品化（GPT 方案修订版——已按 07-04 落地的后端能力改写数据源）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| E1 | 驾驶舱总览 Tab（现「核算总览」升级为默认首屏）：毛利大数字 + 结论徽标 + 收入/原料/能耗/碳排四卡 + 缺价/缺绑定/缺模型引导（复用 `dashboard:getCapabilityProgress` + U3 `gwEmptyState`，与 D2 共用结论卡组件） | page-economics-center.js | 🎨Sonnet | ✅ | 1.5 |
| E2 | 成本结构可视化：收入/原料/能耗瀑布图 + 原料成本 TopN + 装置区横向条形（纯 SVG/CSS 组件入 ui-components，数据源 `econ:calcTask/energyByArea` 已有，精确明细表保留） | page-economics-center.js + ui-components | 🎨Sonnet | ✅ | 2 |
| E3 | What-if 推演工作台：当前值 vs 推演值对照、Top5 影响字段、**不确定性区间展示（消费既有 `econ:marginalImpactDistribution` 蒙特卡洛 P10/P50/P90——GPT 原方案不知道它已存在）**、250ms 防抖 + in-flight 守卫、恢复基线按钮、OOD 红色横幅。⚠ ML 契约敏感：What-if 覆盖必须走嵌套 `layer3...metrics[].actual_value`（[V4.0 实现规格 §0-E](../V4.0/PLAN-实现规格.md)） | page-economics-center.js | 🛡Opus 主导（契约）+ 🎨Sonnet 细化 | ✅ | 2.5 |
| E4 | 原料替代决策矩阵：一键对比全部候选 → 按「更优/持平/更差」分组 + 综合结论列；单候选详情保留。⚙GPT：若逐候选循环 `evaluateAlternative` 太慢则补批量只读 `econ:evaluateAllAlternatives`；🎨Sonnet：矩阵 UI | page-economics-center.js（+econ.ts 可选） | ⚙GPT + 🎨Sonnet | ✅ | 1.5 |
| E5 | 自动寻优入口回收：经济中心驾驶舱加「让系统找最优」按钮 + 结果面板（**不做独立 Tab**，避免把割裂搬进中心内部），复用 `econ:optimizeSubmit` + `ml:reverseInferStatus`（手动刷新查进度，无轮询）；失败时明确提示未训练模型/缺经济系数/process_code 为空；ML 监控页入口保留 | page-economics-center.js | 🎨Sonnet（🛡Opus 复核提交-查询时序） | ✅ | 1.5 |
| E6 | 碳排-收益联动：What-if/寻优结果附「减排量 × 能耗成本变化 × 毛利变化」联动卡（数据都在既有返回体里，纯前端拼装） | page-economics-center.js | 🎨Sonnet | ✅ | 1 |

---

## 波次 S · 放大中心产品化（GPT 方案修订版）

| ID | 任务 | 落点 | 模型 | 状态 | 人天 |
|----|------|------|------|:--:|:--:|
| S1 | 项目驾驶舱 Tab（默认首屏）：小试→中试→生产流程带 + 每级完整度 + **综合判定卡**（π 相似 pass/warn ⊕ 失败概率 ⊕ Morris 敏感度 Top3 ⊕ 风险调整 ROI → 一句话结论徽标：建议推进/谨慎中试/暂缓/数据不足）+「下一步建议」。⚙GPT：✅ `scaleup:projectSummary(projectId)` 返回 `{project,level_completion,latest_run,pi_similarity,sensitivity_top3,available}`；🎨Sonnet：UI（消费 R1 的 π 结论卡组件） | scaleup.ts + page-scaleup-center.js | ⚙GPT + 🎨Sonnet | ✅ | 2.5 |
| S2 | 三级档案流程化：横向三阶段流程视图 + 规模基准**结构化输入**（gwField 数值+单位，替代 JSON），绑定工艺弹窗支持搜索 | page-scaleup-center.js | 🎨Sonnet | ✅ | 1.5 |
| S3 | 放大推演向导：替代「目标工况 JSON」textarea（[page-scaleup-center.js:176](../../src/renderer/pages/page-scaleup-center.js)）——选 from/to 级别自动算 scale ratio → 字段化工况表（字段名/当前值/推演值/单位/物理上下限，「使用当前值填充」）。⚙GPT：✅ `scaleup:getLevelCurrentValues(projectId,fromLevel)` 返回 `{project_id,from_level,process_code,task,fields[]}`，字段含 `field_code/field_name/value/unit/min_value/max_value/source`；🎨Sonnet：向导 UI + CI 误差条 + OOD 横幅（复用既有 renderCIBadge/renderOODBanner） | scaleup.ts + page-scaleup-center.js | ⚙GPT + 🎨Sonnet | ✅ | 2.5 |
| S4 | 风险诊断页升级：失败概率仪表盘（SVG 弧）+ 风险构成分解（越界尾概率/CI 宽度/OOD/设备越限，risk_json 已含）+ **敏感度 Tornado 图（消费既有 `scaleup:globalSensitivity` Morris mu*/sigma——GPT 原方案不知道它已存在）** + 设备越限红黄灯表 + 期望损失卡 | page-scaleup-center.js | 🎨Sonnet | ✅ | 2 |
| S5 | 经济性结论增强：ROI/回收期已有，前端拼装 `risk_adjusted_margin = vsCurrentMargin × (1 − failure_probability)`（econ_json × risk_json，均已落库）+ 结论徽标 + 「不替代正式财务核算」声明 | page-scaleup-center.js | 🎨Sonnet | ✅ | 1 |
| S6 | 拓扑差异可视化（**殿后项**）：第一步先做轻量 SVG 差异着色版（同 D3 技术路线：直读两级 x/y 画双缩略图，新增绿/缺失红/变化黄，右侧清单联动定位）；X6 双画布完整版**依赖 W2-4 拆出共享渲染模块后再评估**，不单独为此引 X6 | page-scaleup-center.js | 🎨Sonnet（SVG 版）/ 🛡Opus（X6 版架构，暂缓） | ✅ | 2 |

---

## 执行顺序与依赖

1. **P0 先行**（U1→U3→U2→U4）：客户能上手是一切产品化的前提；U1 的 GPT/Opus 部分可与 U3 的 Opus API 定稿并行。
2. **R 收口**（R1/R2）：纯只读渲染零依赖，Sonnet 可与 P0 并行领。R1 的 π 结论卡是 S1 的前置组件。
3. **D 指挥中心**（D1→D2→D3）：D1 后端先行；D2/D3 消费。
4. **E/S 两线并行**：各自 E1/S1 驾驶舱 Tab 先做（复用 D2 组件），可视化项（E2/S4）次之，E3/S3 涉契约的排后，S6 殿后。
5. 涉及新只读 IPC 的项（D1/E4/S1/S3）：GPT5.5 交付后在本文件对应行补一句返回体形状，Sonnet 再接。

**总量**：约 37 人天（P0=5.5 / R=3.5 / D=6 / E=10 / S=11.5），全部为前端与只读聚合，无 DB 迁移、无 ML 契约变更（E3 消费既有契约）。

---

## 🛡 Opus 契约定稿（Sonnet/GPT 唯一施工依据）

> 本节由 Opus（安全/契约层）交付。涉及的每一条都是 token 门禁、ML 契约或组件 API 的**权威形状**，
> Sonnet 建 UI、GPT 补后端时**照此实现，不得自行改形**。有疑问在对应任务行留言，勿擅自绕过。

### U1 · 首启向导双 token 时序（demo.manage + pack.import，均一次性 30s 消费）

**铁律**：`demo.manage` 与 `pack.import` 都**不在 OP_TTL_OVERRIDES**——是 30s 一次性 consume token，
**不是** `econ.edit`/`graph.edit` 那种 8h 会话级 reusable。故向导三步里**每一次**破坏性写都要**当场**取新 token，
`withCapability` 会在缓存命中失败/过期时自动重取，但**不要**跨步复用同一 token。

三步向导的 token 获取/消费顺序（**边到边取，不预取**——避免第 1 步取的 token 到第 2 步已过期）：

| 步骤 | 动作 | IPC | token | 说明 |
|------|------|-----|-------|------|
| ① 载入演示工艺包 | `window.withCapability('pack.import', hint, t => window.api.pack.importBundled(file, opts, t))` | `pack:importBundled` | `pack.import`（admin） | 参考 [page-process-graph.js:3781](../../src/renderer/pages/page-process-graph.js) `pgDoImportBundled` 既有范式，含 #8 同名冲突处置 |
| ② 安装演示数据 | `window.withCapability('demo.manage', hint, t => window.api.demo.install(t))` | `demo:install` | `demo.manage`（admin） | 成功后再激活账套（③前） |
| ②b 激活演示账套 | `window.withCapability('econ.edit', hint, t => window.api.econ.activateBook(bookId, t))` | `econ:activateBook` | `econ.edit`（8h reusable，取自 `demo:status.book_id`） | book_id 来自 GPT 已交付的 `demo:status` 返回体 |
| ③ 跑总向导条 | 纯前端跳转，无 token | — | — | 复用 app.js 既有「全流程总向导条」 |

**失败回退**（每步独立）：任一 `withCapability` 返回 `null`（用户取消二次验证）→ **停在当前步、不静默跳过、不回滚已完成步**，
向导给「稍后在设置页继续」出口（U2 的重开入口）。IPC 返回 `!ok`：按 `errorCode` 提示——
`UNAUTHORIZED`=非 admin（隐藏该步）、`CAPABILITY_REQUIRED`=token 失效（`withCapability` 已自动清缓存重试一次，仍失败则提示重来）、
`INSTALL_FAILED`/业务错误=显示 `errorMsg`。**幂等由后端保证**（重复 install 只补缺），失败后可安全重试整步。
preload `window.api.demo.{status,install,clear}` 三件套**已全部暴露**（[preload.ts:621](../../src/main/preload.ts)），无需补。

### U2 · 设置页演示数据清除 token 流

- 可见性：仅 admin 可见「清除演示数据」按钮（非 admin 后端返回 `UNAUTHORIZED`，前端亦应隐藏，双保险）。
- 调用契约（**必须走共享缓存 withCapability，不自算 TTL**）：
  ```js
  const res = await window.withCapability(
    'demo.manage',
    t('清除演示数据将按演示标记批量删除演示行，请输入密码确认'),
    (tok) => window.api.demo.clear(tok)
  );
  if (res === null) return;                    // 用户取消二次验证
  if (!res.ok) { showToast(t('清除失败：') + (res.errorMsg || ''), 'error'); return; }
  // res.data = clearNeedleCokeDemoData() 返回的分项删除计数
  ```
- **安全红线**：清除是**按演示 pack_id / 演示标记逆向删除**（对齐 O2 范式），**绝不误伤用户自建任务/数据**——
  这条由后端 `clearNeedleCokeDemoData` 保证，前端**不得**自行拼「删全部任务」之类的兜底删除。
- 清除/安装后刷新 `demo:status` 重渲染区块（安装态 + 明细计数），不整页重建。

### U3 · `gwEmptyState` 组件 API（已落 [ui-components.js](../../src/renderer/pages/ui-components.js)）

```js
// 对象式（规范）：
gwEmptyState({
  title:  '还没有价格账套',                 // 缺什么（中文原文，内部 _t，en 自动翻译）
  reason: '经济核算需要至少一个已激活账套，否则毛利全为 0。',  // 为什么空 / 影响
  icon:   'info',                            // 可选，默认 'info'，走 window.icon()
  actions: [                                 // 0..n 个引导动作
    { label: '一键载入演示', onclick: 'onboardingOpenFromEmpty()', variant: 'primary', icon: 'play' },
    { label: '去新建账套',   onclick: "navigateTo('economics-center')", variant: 'outline' },
  ],
});
// 位置式（等价，list.md 草签签名）：gwEmptyState(title, reason, actions)
```
- 返回 HTML 字符串，复用 `.gw-empty*` 令牌类（纯 var()，无写死色/字号）。
- `actions[].onclick` 逐个走 `gwButton` → 经 `_esc` **整体转义**；onclick 是**开发者常量表达式**（如 `'demoInstallFromEmpty()'`），
  **绝不可拼用户数据**（若需带参，用 `data-*` + 事件委托，勿把 DB 值塞进 onclick 串）。
- `title`/`reason` 内部走 `_t`，Sonnet 直接传中文原文；查不到 key 回退中文（永久规则 #9）。
- 与既有 `gwEmpty` 关系：`gwEmpty` 只接单个已组装 action HTML；富化/多动作场景一律用 `gwEmptyState`。
- Sonnet 替换五处：经济中心缺价/缺绑定、放大中心无项目、DOE 无战役、安全中心无研究、反馈中心无任务。

### E3 · What-if 工作台前端契约（ML 契约敏感——Opus 主导）

**关键事实**：嵌套覆盖、in-flight seq 守卫、`predictEphemeral`（不落库）**已全部封装在后端**
[whatif-service.ts](../../src/services/whatif-service.ts)。前端**只调 `window.api.econ.whatif`，绝不在渲染层构造/改六层包**。

1. **调用形状**：`window.api.econ.whatif({ taskId, overrides, bookId? })`，其中
   `overrides = { [field_code]: number }` —— **扁平 `{field_code: 值}` map**（后端会自行遍历嵌套
   `layer3_process_dynamic[].stages[].units[].metrics[].actual_value` 施加，§0-E.2）。
   > ⚠ 前端传的是**扁平 map 给 IPC**（正确）；后端做嵌套改写（正确）。**渲染层禁止**自己深拷贝 context、
   > 禁止改扁平 `process_metric_values` 数组、禁止调 `ml:predict`/`predictEphemeral` 绕开 whatif-service——
   > 那会重蹈 B3-4「改扁平数组=静默空转」的坑。
2. **field_code 来源**：可调字段与滑杆范围一律取自 `window.api.econ.whatifFields(taskId)`
   （返回 `WhatIfField[]`：`fieldCode/fieldName/unit/currentValue/minValue/maxValue/step/rangeSource`）。
   overrides 的 key **必须是真实 field_code**（小写蛇形），不是显示名；值走 `parseFloat`。
3. **防抖 + in-flight 守卫（前端侧，双保险）**：滑杆/输入 change → **250ms 防抖** 才发 `whatif`；
   同时前端维护一个**请求序号**，`await` 回来后**只有序号 == 最新**才渲染（丢弃过期响应）。
   后端另有 per-taskId seq 守卫，过期请求会返回 `{ stale:true }` —— 前端**收到 `result.stale===true` 时静默丢弃、不渲染**。
4. **返回体渲染语义**（`WhatIfResult`）：`baseEcon` vs `newEcon` 对照；`deltaProfit`/`deltaEnergyCost` 差量卡；
   `predicted`/`deltaYield` Top5 影响字段；`oodFlag===true` → **红色 OOD 横幅**「已超模型训练域，仅供参考」；
   `confidence` 为 null 时不显伪精度；`warnings[]` 逐条列出（含「公式回退/未训练/系数估算」等降级说明）。
   「恢复基线」= 清空 overrides 重渲染（不必再调 whatif，直接显 `baseEcon`）。
5. **不确定性区间（消费 `econ:marginalImpactDistribution`）**：该 IPC **按 `recommendationId` 键**（不是 taskId！），
   返回 `{ p10, p50, p90, mean, std, samples_used, has_uncertainty, point_delta_profit, basis }`。
   展示语义：`has_uncertainty===false || samples_used===0` → 分布**退化为单点**（p10=p50=p90=point），
   UI **只显单值、不画假区间**；有区间时显 `P50 [P10 – P90]` 带（与 `renderCIBadge` 同口径，禁止只显 mean）。
   仅在「已保存建议」上下文有 recommendationId 时才可调；What-if 临时推演本身无 recommendationId，勿硬凑。

### E5 · 寻优提交-查询时序复核结论（🛡Opus 复核，Sonnet 施工照此）

- 提交：`window.api.econ.optimizeSubmit({ process_code, targetMetric:'profit'|'energy'|'cost', sense?, constraints?, numPareto? })`
  → 成功返回 `{ ok:true, data:{ job_id } }`。**process_code 为空后端直接阻断**（`INVALID_PARAM`），前端提交前先校验非空。
- **进度查询键陷阱（复核核心发现）**：进度**按 `process_code` 查**，**不是** job_id——
  `window.api.ml.reverseInferStatus(process_code)` / 取消 `window.api.ml.reverseInferCancel(process_code)`。
  `job_id` 仅供展示/审计，**Sonnet 切勿拿 job_id 去查 status**。查询用的 process_code 必须与提交时**同一个**。
- **无轮询**（红线）：查进度=用户**手动点「刷新进度」**按钮触发一次 `reverseInferStatus`，禁止 setInterval 轮询。
- 失败提示按后端 errorCode/errorMsg 直出：未训练模型 / 缺经济系数 / process_code 为空 三类要能分辨。
- 单用户单机：同一 process_code 同时只跑一个寻优（status 按 process_code 键的天然约束），无需前端做并发编排。

---

## 完成记录

> 按 CLAUDE.md 规则 7/11：每完成一项在此追加（ID + 改动文件 + 验证结果 + 遗留），并同步上方状态表。

- **2026-07-09 · U1 ⚙ 后端**：`src/services/demo-data-service.ts`、`src/main/ipc/demo.ts`、`test/run-tests.js`；`demo:status` 已补演示账套 id/激活态/分项及明细总数；`npm run verify` 596/0/16。遗留：Opus token 时序与 Sonnet UI。
- **2026-07-09 · D1**：`src/main/ipc/dashboard.ts`、`src/main/preload.ts`、`test/run-tests.js`；四域只读聚合及逐域 `available:false` 降级完成；`npm run verify` 596/0/16。遗留：无后端遗留。
- **2026-07-09 · S1 ⚙ 后端**：`src/services/scaleup-service.ts`、`src/main/ipc/scaleup.ts`、`src/main/preload.ts`、`test/run-tests.js`；项目三级完整度/最近推演/π/风险敏感度/经济摘要聚合完成；`npm run verify` 596/0/16。遗留：Sonnet UI。
- **2026-07-09 · S3 ⚙ 后端**：`src/services/scaleup-service.ts`、`src/main/ipc/scaleup.ts`、`src/main/preload.ts`、`test/run-tests.js`；最近任务三表三值列统一读取并附字典/物理上下限完成；`npm run verify` 596/0/16。遗留：Sonnet 向导 UI。
- **2026-07-09 · E4 ⚙ 核查**：现有 `evaluateAlternative` 每候选均需独立 What-if/`predictEphemeral`；新增批量 SELECT 无法减少 ML 次数，且并发会冲击本地 ML 限流，因此按“仅当逐候选循环太慢时”条件不新增 IPC、不占位。遗留：前端应串行调用并提供 in-flight 状态。
- **2026-07-09 · U3 🛡 组件 API**：`src/renderer/pages/ui-components.js` 新增 `gwEmptyState(optsOrTitle, reason?, actions?)`（对象式/位置式双形态，复用 `.gw-empty*` 令牌类，actions 逐个走 `gwButton` → onclick 整体 `_esc` 转义，title/reason 走 `_t`）；API 已并入本文件「Opus 契约定稿 · U3」。`npm run verify` 600/0/16（design:lint 报告模式，新增无硬编码色/裸 px）。遗留：Sonnet 替换五处空状态。
- **2026-07-09 · U1/U2 🛡 token 时序**：核对 preload `window.api.demo.{status,install,clear}` 三件套已全暴露（无需补）；`demo.manage`+`pack.import` 均为 30s 一次性 consume（非会话级 reusable）双 token 时序、失败回退路径、U2 清除调用契约已写入「Opus 契约定稿 · U1/U2」；新增 `test/run-tests.js` S116 段（4 例：高危注册/30s 一次性/consume 后失效/再签发作废）。`npm run verify` 600/0/16。遗留：Sonnet 建向导 UI 与设置页区块。
- **2026-07-09 · E3 🛡 ML 契约**：核实后端 `whatif-service.ts` 已封装嵌套 `layer3...metrics[].actual_value` 覆盖 + per-taskId seq 守卫 + `predictEphemeral` 不落库；前端契约（扁平 `{field_code:值}` map 传 `econ:whatif`、field_code 取自 `whatifFields`、250ms 防抖 + 前端请求序号守卫 + `stale` 丢弃、`marginalImpactDistribution` 按 recommendationId 键的 P10/P50/P90 单点退化语义）已写入「Opus 契约定稿 · E3」。遗留：Sonnet 细化 UI。
- **2026-07-09 · E5 🛡 复核**：核实 `econ:optimizeSubmit` 返回 `{job_id}` 但进度须按 **process_code** 查（`ml:reverseInferStatus(process_code)`，非 job_id）——契约陷阱与手动刷新无轮询结论已写入「Opus 契约定稿 · E5」。遗留：Sonnet 施工。
- **2026-07-09 · U2 🎨 前端 UI**：`page-settings.js` 「数据」分组新增 `demo_data` Tab（`renderDemoDataSection` + `_refreshSettingsDemoStatus` + `settingsClearDemoData`）：安装状态文案消费 `demo:status`（安装行数 + 账套激活态）、「打开向导」按钮直接调 `window.onboardingOpen()`（无需重新实现）、清除按钮仅 admin 可见并严格按 Opus 契约走 `withCapability('demo.manage', ..., t => window.api.demo.clear(t))`（取消返回 null 静默放弃、`!ok` 走 `errorMsg` 提示）。en.js 新增 18 条译文。`npm run verify` 600/0/16（tsc 零错误 + 回归全绿 + i18n:check 0 缺失 + design:lint 报告模式无新增违例）。遗留：Electron 实机交互冒烟未做，已登记 [docs/V3.0/待测试追踪表.md](../V3.0/待测试追踪表.md)。
- **2026-07-09 · U3 🎨 前端替换**：五处空状态替换为 `gwEmptyState`（经济中心缺价账套 [page-economics-center.js](../../src/renderer/pages/page-economics-center.js) + 缺字段绑定同文件；放大中心无项目 [page-scaleup-center.js](../../src/renderer/pages/page-scaleup-center.js)；DOE 无战役 [page-doe-center.js](../../src/renderer/pages/page-doe-center.js)；HAZOP 无研究 [page-safety-center.js](../../src/renderer/pages/page-safety-center.js)；反馈中心无任务 [page-feedback-center.js](../../src/renderer/pages/page-feedback-center.js)）。每处均加「一键载入演示」（`onboardingOpenFromEmpty()`，始终可见）+ 「去新建 XXX」（复用各页已有创建函数 `_econEditBook/_econEditLink/scaleupShowProjectModal/doeShowCampaignModal/hazopShowGenerateModal`，反馈中心为跳转 `switchPage('page-task-center')`，四页均按各自既有 `canManage`/`canEdit` 变量联动隐藏，与原生「新建」按钮同一判断口径，operator 角色只看到「一键载入演示」）双动作；title/reason 复用各页原有已译文案（避免重复词条），仅新增 7 条动作按钮译文入 en.js；顺手把 HAZOP 空态图标 `shield-check`（不存在于图标集）修正为 `shield`。`npm run verify` 600/0/16（tsc 零错误 + 回归全绿 + i18n:check 0 缺失 + design:lint 报告模式无新增违例）。遗留：Electron 实机交互冒烟未做，已登记待测试追踪表；各页列表侧栏（非详情区）的次要空态占位未升级（如 `_scaleupRenderProjectList`/`_doeRenderCampaignList`/`_hazopRenderStudyList` 仍用简版 `gwEmpty`，属列表窄栏无操作空间，非本次「最痛五处」范围）。
- **2026-07-09 · R2 🎨 工具函数下沉 + Tab 统一**：`ui-components.js` 新增 `gwParseNum/gwJsEsc/gwApiErr/gwParseJson/gwUnwrap` 五个通用函数（全局暴露）；[page-doe-center.js](../../src/renderer/pages/page-doe-center.js) 删除 `_doeErr/_doeNum/_doeParseJson/_doeJs` 四个私有实现，改为 `var _doeErr=gwApiErr; var _doeNum=gwParseNum; var _doeParseJson=gwParseJson`（别名兼容，调用方无改动）；[page-safety-center.js](../../src/renderer/pages/page-safety-center.js) 删除 `_hzErr/_hzJs` 私有实现，改别名；同时 `_safetyTabBtn` 手工 div-pill Tab 替换为 `gwTabs({ tabs, active:_safetyActiveTab, onSelect:'safetySwitchTab' })`；[page-case-review.js](../../src/renderer/pages/page-case-review.js) `_caseNum` 改别名；[page-scaleup-center.js](../../src/renderer/pages/page-scaleup-center.js) `_scaleupErr` 改别名，`_scaleupRenderDetail` 的手工按钮 Tab 替换为 `gwTabs({ tabs, active:_scaleupTab, onSelect:'scaleupSwitchTab' })`（`id` 字段重命名为 `key` 以对齐 gwTabs API）。`npm run verify` 600/0/16（tsc 零错误 + 回归全绿 + i18n:check 0 缺失 + design:lint 报告模式无新增违例）。遗留：各页 `_Xunwrap` 私有函数保留（各自有 op 专属 token 缓存清除逻辑，`gwUnwrap` 仅供未来新页直接使用）。
- **2026-07-09 · R1 🎨 四项只读渲染**：①SOP 包络带（[page-case-review.js](../../src/renderer/pages/page-case-review.js)）：`_renderSopList` 每行加「包络带」展开按钮（内联 `<tr id="sopEnvRow-{id}">` 懒加载），`caseSopToggleEnvelope` 按需拉 `window.api.sop.get(id)` 解析 `content_json.sections[].param_rows[].operation_envelope`，`_renderSopEnvelope` 渲染 P10/P90/sample_count/source 表格；②π 准数结论卡（[page-scaleup-center.js](../../src/renderer/pages/page-scaleup-center.js)）：新 `window.renderPiSimilarityCard(pi)`（全局暴露供 S1 复用）+ `_scaleupRenderPiTab/scaleupRenderPiBox` 异步加载 `projectSummary`；tabs 数组插入 `'pi'` 分支；`scaleupRenderRunsBox` 并行拉 projectSummary 在顶部加 warn/insufficient 告警横幅；③DOE 收官提示（[page-doe-center.js](../../src/renderer/pages/page-doe-center.js)）：`_doeRenderConvergence` 顶部加 `should_stop` banner + 轮次统计，`_doeRenderRuns` 轮次 `'0'` 标注「LHS 初始设计」gw-tag；④HAZOP 5×5 矩阵（[page-safety-center.js](../../src/renderer/pages/page-safety-center.js)）：修复 `HAZOP_RISK_LABEL` `mid→medium`、补 `_hazopParseRiskRank`（解析 `S3-L2-medium` 格式）、`_hazopRenderMatrix` CSS grid 5×5 着色，插入 `_hazopRenderDetail` 的分析行前；`_hazopRowTr` riskLabel 改用 parser 输出带 gw-tag 的富化标签；hazopEditRow 下拉 `'mid'→'medium'`。en.js 新增 36 条译文（R1 专属块）。`npm run verify` 600/0/16（tsc 零错误 + 回归全绿 + i18n:check 0 缺失 + design:lint 报告模式无新增违例）。遗留：Electron 实机冒烟未做（已登记待测试追踪表）；`window.renderPiSimilarityCard` 已全局暴露，S1 驾驶舱直接消费无需再实现。
- **2026-07-09 · E2 🎨 成本结构可视化**：`page-economics-center.js` 新增 `_econWaterfallSvg(revenue, rawCost, energyCost, margin)` SVG 四柱瀑布图（收入全柱绿/原料浮动红/能耗浮动黄/毛利底部绿或红，虚线连接器，scale 动态计算，底部坐标轴）和 `_econTopNBars(lines, currency, topN)` 水平条形 TopN 图；在 `_econRenderOverview` KPI 三卡下方插入 2 列网格（左：瀑布图，右：原料成本 Top5）；精确明细表保留在下方不动。en.js 新增 3 条 E2 译文。`npm run verify` 600/0/16（全绿）。遗留：Electron 实机冒烟未做。
- **2026-07-09 · E1 🎨 经济中心驾驶舱总览**：`page-economics-center.js` 升级 `_econRenderOverview`：任务空态从 `gwEmpty` 改为 `gwEmptyState`（加「一键载入演示」+「去任务中心」双动作）；并行拉 `calcTask + dashboard:sceneSummary` 获取缺价/缺绑定计数；有缺口时在首屏显示 gwEmptyState 引导横幅（`去完善价格`→books Tab / `去配置绑定`→items Tab）；新增大毛利数字卡（`font-size 28px + success/danger 色阶`）+ 结论徽标（盈利健康/盈利偏薄/毛利为负，阈值 15% 毛利率）；4 KPI 卡改为 3 卡（移除重复毛利，毛利已在大数字区）。en.js 新增 11 条 E1 译文。`npm run verify` 600/0/16（全绿）。遗留：Electron 实机冒烟未做。
- **2026-07-09 · S5 🎨 经济性结论增强**：`page-scaleup-center.js` 修改 `scaleupRenderEconomyBox` 在渲染前从同一 selectedRun 解析 `risk_json.failure_probability`，传入 `scaleupRenderEconResult(econ, fp)`；`scaleupRenderEconResult` 增加：① 结论徽标（fp > 0.3 或 vsMargin < 0 → 建议暂缓，fp > 0.1 → 谨慎评估，其他 → 经济性良好），② 风险调整收益行（`vsCurrentMargin × (1 − failure_probability)`，跨列显示，正绿负红），③「不替代正式财务核算与工程评估」声明（复用 S1 S2 已有 i18n key）。en.js 新增 3 条 S5 译文。`npm run verify` 600/0/16（全绿）。遗留：Electron 实机冒烟未做。
- **2026-07-09 · S4 🎨 风险诊断页升级**：`page-scaleup-center.js` 新增 `_scaleupFpGauge(fp)` SVG 弧形仪表（半圆 path + stroke-dasharray，成功/警告/危险三色阈值 0.1/0.3）；`scaleupRenderRiskBox` 改为并行拉 `listRuns + projectSummary`（获取 `sensitivity_top3`），将 `morrisTop3` 透传给 `scaleupRenderRiskResult(risk, morrisTop3)`；`scaleupRenderRiskResult` 全面重写：顶部仪表盘+基础指标横排、期望损失卡带 danger 边框突出、设备越限表升级为交通灯小圆点（critical=红/warning=黄）+ `gw-tag`，Morris Top3 Tornado 水平条（首选 `projectSummary.sensitivity_top3`，无则回退 1D `risk.sensitivity` 表格）。en.js 新增 1 条（全局）。`npm run verify` 600/0/16（全绿）。遗留：Electron 实机冒烟未做（已登记待测试追踪表）。
- **2026-07-09 · S3 🎨 放大推演向导**：`page-scaleup-center.js` 重写 `_scaleupRenderRuns`：面板改为 400px 宽 + `放大推演向导` 标题；「目标工况 JSON」textarea 替换为结构化工况区（`<div id=suPointTable>` + 「使用当前值填充」按钮）；`from级别` select 加 `onchange=scaleupLoadTargetFields()`，进页后自动调一次；新增 `window.scaleupLoadTargetFields`（调 `scaleup:getLevelCurrentValues`→ `_scaleupRenderTargetTable` 渲染含 min/max 的字段行、target input）、`window.scaleupFillCurrentValues`（填充 current 值到 target input）；修改 `window.scaleupRun` 改从 `input[data-fc]` 收集 `operating_point` 替代 JSON textarea 解析（无表格时安全降级为空 `{}`）。en.js 新增 7 条 S3 译文。`npm run verify` 600/0/16（全绿）。遗留：Electron 实机冒烟未做（已登记待测试追踪表）。
- **2026-07-09 · S2 🎨 三级档案流程化**：`page-scaleup-center.js` 重写 `_scaleupRenderLevels`：从三列网格升级为 flex 横向流程带（卡片间加 `icon('arrow-right')` 箭头、步骤编号①②③、完整度进度条），新增 `_scaleupLevelCompletePct(row)` 本地计算完整度（process_code/scale_basis 有值/dataset_note 各占 1/3）；`scaleupShowLevelModal` 在工艺 select 前加关键词搜索 input（`id=suProcessSearch`），新增 `window.scaleupFilterProcess(q)` 过滤 option.hidden；规模基准依旧 `_scaleupBasisText` 结构化展示，无需替换 JSON。en.js 新增 3 条 S2 译文（工艺搜索/输入关键词过滤/编辑）。`npm run verify` 600/0/16（tsc 零错误 + 回归全绿 + i18n:check 0 缺失 + design:lint 无违例）。遗留：Electron 实机冒烟未做（已登记待测试追踪表）。
- **2026-07-09 · S1 🎨 项目驾驶舱 Tab**：`page-scaleup-center.js` 新增 `'dashboard'` 为默认首屏 Tab（原 `'levels'`）；`_scaleupRenderDetail` tabs 数组头部插入 `{ key:'dashboard', label:t('驾驶舱') }`；新增 `_scaleupRenderDashboard`（异步占位 `<div id=scaleupDashBox>`）、`window.scaleupRenderDashboardBox`（拉 `scaleup:projectSummary`）、`_scaleupRenderDashboardContent`（组合四块）、`_scaleupCalcVerdict`（建议推进/谨慎中试/建议暂缓/数据不足四档判定）、`_scaleupRenderLevelStrip`（三列流程带 + 完整度进度条）、`_scaleupRenderVerdictCard`（综合判定 + 失败概率 + ROI + 风险调整收益）、`_scaleupRenderSensTop3`（Morris μ* 水平条 Tornado 图）；底部复用 `window.renderPiSimilarityCard(pi)`（R1-② 全局组件）。en.js 新增 19 条 S1 译文。`npm run verify` 600/0/16（tsc 零错误 + 回归全绿 + i18n:check 0 缺失 + design:lint 报告模式无新增违例）。遗留：Electron 实机交互冒烟未做（已登记待测试追踪表）。
- **2026-07-09 · U4 🎨 简易/专家模式**：① `app.js` 扩展 `applyRoleVisibility`：新增一段查询所有 `[data-research]` 元素，operator 隐藏、非 operator 还原——后续任何页面在元素上加 `data-research="true"` 属性即自动参与管控，无需再改 app.js；② `page-ml-monitor.js` 「高级分析」切换按钮加 `data-research="true"` 属性——operator 进 ML 监控页不见该按钮，即无法展开因果推断/反算/机理发现/敏感性分析等 7 个研究级 Tab（按钮隐藏后 `_mlAdvancedMode` 始终 false，研究 Tab 自然不渲染）；③ `page-scaleup-center.js` `_scaleupRenderDetail` 改为按 `isOperatorRole()` 动态组装 tabs 数组——operator 下 `pi`（π 相似）Tab 从列表移除；若当前 `_scaleupTab === 'pi'` 时自动跳回 dashboard。无新增权限模型，无 en.js 新增（无新中文字面量）。`npm run verify` 600/0/16（全绿）。遗留：其他研究级功能（如反算提交入口、因果网编辑等）若需对 operator 隐藏，只需在对应元素加 `data-research="true"` 即可；Electron 实机冒烟未做（已登记待测试追踪表）。
- **2026-07-09 · S6 🎨 拓扑差异 SVG 可视化**：`page-scaleup-center.js` 升级 `scaleupRunDiff`：并行调 `scaleup:diffTopology` + `graph:listNodes`，将全量节点附在 `data.__allNodes`；新增 `_scaleupTopoSvg(data)`：按 `process_a`/`process_b` 筛出有 x/y 坐标的节点，坐标归一化到 480×180 视窗，按 node_code 匹配 diff 结果着色（新增绿 #22c55e / 缺失红 #ef4444 / 变化黄 #f59e0b / 无差异灰 0.3 透明度），SVG 内含 `<title>` 悬停提示（位号 + 名称 + 状态），顶部图例行（新增/缺失/变化/无差异）；两个工艺节点坐标各绘一遍，同 node_code 只画一次（去重）；SVG 插入在差异摘要徽标下方、节点差异清单上方，过无节点坐标时静默不渲染。en.js 新增 4 条 S6 译文（新增/缺失/变化/无差异）。`npm run verify` 600/0/16（全绿）。遗留：X6 双画布完整版依赖 W2-4，不单独引入 X6；Electron 实机冒烟未做（已登记待测试追踪表）。
- **2026-07-09 · E6 🎨 碳排-收益联动**：`page-economics-center.js` 新增 `_econCarbonLinkCard(deltaEnergy, deltaProfit, currency)`：当 What-if 结果有显著 `deltaEnergyCost`/`deltaProfit` 时，在预测目标表格下方追加「碳排-收益联动」卡——能耗节约时显「减排正向」绿色徽标+方向说明+「去碳排核算」跳转按钮，能耗增加时显「碳排增加」警告徽标；同时展示 `deltaEnergyCost`（带符号着色）和 `deltaProfit`（带符号着色）两行明细；精确 CO₂ 吨数由用户在碳排核算页查阅（whatif 返回体不含 CO₂ 字段，故此处仅做方向性提示）。en.js 新增 6 条 E6 译文。`npm run verify` 600/0/16（全绿）。遗留：Electron 实机冒烟未做（已登记待测试追踪表）。
- **2026-07-09 · E5 🎨 自动寻优入口**：`page-economics-center.js` 在 `_econRenderOverview` 头部按钮区加「让系统找最优」按钮（`icon('target')`，仅当当前任务有 `process_code` 时可见）；页面内插入 `<div id="econOptimPanel">` 占位；新增 `window._econLaunchOptimize(processCode)` 调 `econ:optimizeSubmit({process_code,targetMetric:'profit'})`，失败按 errorCode 分三类提示（INVALID_PARAM=工艺/系数不完整、OPTIMIZE_FAILED=模型未训练、其他=通用）；新增 `window._econRefreshOptimStatus(processCode)` 调 `ml:reverseInferStatus(processCode)`（**按 process_code 查，非 job_id**，对齐 Opus 契约），展示状态徽标 + 最优参数 Top5 + 预期毛利改善；新增 `_econOptimPanelHtml(jobId,processCode,status)` 渲染面板（含 job_id 标注 + 手动刷新按钮 + 关闭按钮）；严格无轮询，手动刷新。en.js 新增 16 条 E5 译文。`npm run verify` 600/0/16（全绿）。遗留：Electron 实机冒烟未做（已登记待测试追踪表）。
- **2026-07-09 · E4 🎨 原料替代决策矩阵**：`page-economics-center.js` 在替代分析页头部新增「一键对比全部」按钮（候选数 >1 才显示）；新增 `window._econCompareAllAlternatives`：按任务序号 `_econAltSeq` 串行逐个调 `econ:evaluateAlternative`，进度实时更新面板文字（`评估中：N / M`），单条失败静默跳过不阻断；新增 `_econAltMatrixHtml(results)` 渲染决策矩阵——结果按 verdict 分三组（更优绿/持平灰/更差红），每组内按 `deltaMargin` 倒序，表格列：候选名称 / 候选单价 / 毛利变化（带符号着色）/ 品质影响（Top3 field_code 缩写）/ 综合结论徽标；单候选「对比当前」详情面板保留不变。en.js 新增 9 条 E4 译文。`npm run verify` 600/0/16（全绿）。遗留：Electron 实机冒烟未做（已登记待测试追踪表）。
- **2026-07-09 · E3 🎨 What-if 工作台 UI 升级**：`page-economics-center.js` 升级 `_econWhatIfResultHtml`：① OOD 横幅改用 `window.renderOODBanner('out_of_dist')` 取代自造 div；② 新增 `baseEcon` vs `newEcon` 对照双卡（毛利绝对值 + 毛利率，调参后卡按涨跌上色），仅当两者同时存在时展示；③ `_econWhatIfDeltaSummary` Top 字段从 3 扩至 5；④ 结果面板底部新增「恢复基线」按钮（`econRestoreBaseline` → 调 `_econResetWhatIf`，不重发 whatif，直接还原初态）。`marginalImpactDistribution` P10/P50/P90 区间：per 契约仅在 recommendationId 上下文有效，What-if 临时推演无 recommendationId，本次不伪调。en.js 新增 3 条 E3 译文（基线/调参后/恢复基线）。`npm run verify` 600/0/16（全绿）。遗留：Electron 实机冒烟未做（已登记待测试追踪表）。
- **2026-07-09 · D2 🎨 首页 bento 重构**：`page-dashboard.js` 新增 `_dashScene='global'` 状态变量 + `_DASH_SCENE_TABS`（全局/经营/研发放大/实验/安全合规）+ `window.dashSwitchScene(scene)` 全局切换；`_dashboardShell()` 顶部插入 `gwTabs`；`_loadDashboard()` 按场景路由：域场景 → 只拉 `dashboard:sceneSummary` 渲染 `_sceneDomainView`，全局场景 → 并行拉原 14 项 + sceneSummary 并在任务流带与分析发现之间插入 `_sceneSummaryRow`（4 张可点击迷你 KPI 卡）；新增 `_sceneMiniCard/_numRoll/_sceneDomainView/_sceneDomainEconomics/_sceneDomainScaleup/_sceneDomainExperiments/_sceneDomainSafety`。en.js 新增 40+ 条 D2 译文。`npm run verify` 600/0/16（tsc 零错误 + 回归全绿 + i18n:check 0 缺失 + design:lint 报告模式无新增违例）。遗留：Electron 实机交互冒烟未做（已登记待测试追踪表）。
- **2026-07-09 · D3 🎨 SVG 工艺一张图**：`page-dashboard.js` 新增 `_loadProcessGraphAsync(taskId, processCode)` 和 `_processGraphSvg(nodes, edges, lossMap)`；`_loadDashboard` 在 `#dashGraphSlot` 占位后异步调用（不阻塞页面渲染）。并行拉 `graph:listNodes`（过滤 `is_active` + 有坐标）+ `graph:listEdges`（过滤两端均在 nodeIds 内）+ `econ:equipmentLoss(taskId)`（可选，按 `node_code` 键 `dailyLossCny`），坐标归一化至 560×220 视窗（PAD=14，R=7）；边渲灰色半透明 line，节点按损失强度三色阶（低损=`#22c55e` / 中损=`#f59e0b` / 高损=`#ef4444`，无损失=`var(--text-muted)` 0.35 透明度），`<title>` 悬停提示 node_code + 日损值，点击节点跳 `switchPage('page-process-graph')`；顶部有损失数据时显三色图例；卡片头部右侧「静态快照·非实时」tag + 「完整图谱」跳转按钮；若筛后节点为空则静默不渲染 slot。en.js 新增 6 条 D3 译文（工艺一张图/静态快照·非实时/完整图谱/低损/中损/高损）。`npm run verify` 600/0/16（tsc 零错误 + 回归全绿 + i18n:check 0 缺失 + design:lint 报告模式无新增违例）。遗留：Electron 实机冒烟未做（已登记待测试追踪表）；图中仅渲染有 x/y 坐标的节点，X6 画布 V5.1 无 W2-4 不引入。
- **2026-07-09 · U1 🎨 前端 UI**：新增 `src/renderer/pages/onboarding-wizard.js`（`onboardingOpen/onboardingMaybeAutoShow/onboardingOpenFromEmpty` 三个入口，内部三步状态机 `_ow.step`）；`app.js` submitAuth 登录成功分支加 900ms 延时调用 `onboardingMaybeAutoShow()`（admin + 库内无任务 + 本机 `localStorage.__onboarding_shown_v1` 未置位才自动弹）；`index.html` 补 script 标签（ui-components.js 之后）。步骤①`pack.importBundled('needle-coke-demo.cgpack',...)`（按 `pack.listBundled` 命中 `manifest.process_code==='needle_coke'` 定位文件名，同名冲突复用既有 `chooseProcessConflictResolution`）走 `pack.import` token；步骤②`demo:install`→`demo:status`取`book_id`→`econ:activateBook` 走 `demo.manage`+`econ.edit` 双 token（严格按 Opus 时序，不预取不跨步复用）；步骤③纯前端 `switchPage('page-task-center')` 交给既有 `renderFlowGuide` 接管。非 admin 打开直接跳步骤③（隐藏 1/2）。任一步 `withCapability` 返回 null 或 IPC `!ok` → 停在当前步不静默跳过。步骤指示条复用既有 `.flow-step*` CSS 类（无新增样式），按钮全走 `gwButton`。en.js 新增 27 条译文（0 缺失）。`npm run verify` 600/0/16（tsc 零错误 + 回归全绿 + i18n:check 0 缺失 + design:lint 报告模式无新增违例）。遗留：Electron 实机交互冒烟未做（已登记 [docs/V3.0/待测试追踪表.md](../V3.0/待测试追踪表.md) 2026-07-09 U1 段）；U2 设置页重开入口/U3 空状态按钮均可直接调 `window.onboardingOpen()` 复用本向导，无需改动本文件。
