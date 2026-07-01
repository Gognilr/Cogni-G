# W3 架构 Spec — 四项跨切面设计（可由 Sonnet 照此执行）

> 创建：2026-06-25 ｜ 作者：Opus（写 spec）｜ 母文档：[UI审查-28项整改方案-任务文档.md](UI审查-28项整改方案-任务文档.md)
> 本文把 §A 数据导入中心总体设计 / §B 功能解锁指示图 / §C 禁用启用统一规范 / §D 单位枚举可扩展
> 落到**确切 file:line + 复制即用的参考片段 + 不变量 + 验收点**。Sonnet 执行时：读对应文件 → 按本 spec 改 → 当场 i18n（新文案 `t()` 包裹 + 入 `en.js`，永久规则 #9）→ `npx electron test/run-tests.js` 全绿 + tsc 零错误。
> 所有 spec 共同铁律：用 `styles.css` CSS 变量，不写死颜色/字号；有 `forEach(function(t))` 遮蔽时翻译用 `window.t()`。

---

## §A 数据导入中心总体设计（覆盖 #8 #10 #11，惠及 #1 #7 #9）

### A0 现状与痛点
- 文件：`src/renderer/pages/page-data-gateway.js`（6 个 Tab：`import/mapping/browse` + 高级 `steady/violation/lab/pairing`）。
- 渲染骨架：`renderDataGateway()`（行 43-64）→ `.audit-tabs` + `#dgTabContent` 同在一个 `.card` 内 → 切 Tab 调 `dgSwitchTab`→ 整页 `renderDataGateway()` 重渲。
- 痛点：① 页签随内容滚走；② 各 Tab「点完上一步才显示下一块」，无首屏引导；③ 术语裸露（z-规格化/时滞/稳态窗）；④ 字段显示 code 不显名。

### A1 统一信息架构「四段式首屏卡」（核心交付物）
为每个 Tab 的内容区**顶部**加一张常驻说明卡，结构固定四段，消除空白白板：

```
[这是什么]  一句话功能定位
[输入要求]  需要什么前置数据 / 格式
[产出去向]  写入「历史训练库」还是「当前任务实测值」，及下游用途（ML 训练 / 决策中心）
[下一步]    引导按钮（如「去位号映射」「选择字段」）
```

实现：在 `page-data-gateway.js` 顶部新增一个工具函数（中文文案当场入 en.js）：
```js
function _dgIntroCard(opts) {
  // opts: { what, input, output, next:[{label,onclick}] }
  var row = function(k, v){ return '<div style="display:flex;gap:8px;margin-bottom:4px"><span style="flex-shrink:0;width:64px;color:var(--text-muted);font-size:calc(11px*var(--font-scale))">'+k+'</span><span style="color:var(--text-secondary);font-size:calc(12px*var(--font-scale));line-height:1.5">'+v+'</span></div>'; };
  var btns = (opts.next||[]).map(function(b){ return '<button class="btn btn-outline btn-sm" onclick="'+b.onclick+'">'+escapeHtml(b.label)+'</button>'; }).join(' ');
  return '<div class="gw-card" style="margin-bottom:12px;padding:12px 14px">' +
    row(t('这是什么'), escapeHtml(opts.what)) + row(t('输入要求'), escapeHtml(opts.input)) +
    row(t('产出去向'), escapeHtml(opts.output)) +
    (btns ? '<div style="margin-top:8px">'+btns+'</div>' : '') + '</div>';
}
```
每个 `_dgRender*Tab()` 开头 `el.innerHTML = _dgIntroCard({...}) + <原内容>`。文案逐 Tab 写实（按真实解析逻辑，勿编造）。

### A2 页签固定（#1，同 §见任务文档）
`renderDataGateway()` 的 `.card` 改 `display:flex;flex-direction:column;height:100%;overflow:hidden`；`.audit-tabs` 加 `flex-shrink:0`（或 `position:sticky;top:0;z-index:5;background:var(--bg-primary)`）；`#dgTabContent` 加 `flex:1;overflow:auto`。⚠ 因 `dgSwitchTab` 整页重渲，sticky 比 flex 更稳妥——优先 flex 列布局。

### A3 数据浏览 Tab 重排（#8）
位置：`_dgRenderBrowseTab()`（约行 690）。要求：
1. 选字段后**默认渲染近 30 天曲线**（自动查询 `now-30d → now`），并提示「默认近 30 天，点查询可改时段」。
2. 曲线图包进独立 `gw-card`；「相似工况片段」**单独成第二个 `gw-card`，常驻**，框内固定显示说明文案（粗白线=查询窗；彩色线=历史相似片段；z-规格化消除幅度/偏置只比形状）。
3. 「找相似工况」按钮移入该相似框模块内，结果填入框内，**不再点完突现**。

### A4 化验报告预制模板 + 去向显式化（#10）
位置：`_dgRenderLabTab()`（约行 1273）。要求：
1. **预制 1–2 个内置模板**：在 lab template 列表为空时，提供「针状焦原料化验报告」「成品质量报告」两个开箱模板（声明常见单元格/表头映射），用户可「复制为我的模板」再改。预制模板定义放 `lab-report-service.ts`（与现有模板存储同构），前端「+ 新建」旁加「从预制模板创建」。
2. **去向显式化**：解析预览页（`showModal(t('化验报告解析预览')...)`，约行 1648）的页脚加两个明确按钮「写入历史训练库」「写入当前任务实测值」，每个下方一句下游说明（训练库→ML 飞轮；当前任务→决策中心实测对照）。

### A5 时滞配对 Tab（#11）
位置：`_dgRenderPairingTab()`（约行 1184）。要求：套 `_dgIntroCard`（时滞是什么/为何配对/入池条件「ML 在线」/产出）；「预览配对」结果改为常驻框内显示而非弹窗突现。

### A6 字段名双显（#9，可独立先做）
位置：`_dgRenderNoWindowDiagnostics`（约行 578）。`rows.push({field: k/f.field_code})` 改 `field: _dgFieldLabel(code)`，其中 `_dgFieldLabel` 用本页已 `ensureFieldMeta()` 的字段表把 code→`名称(code)`，缺失回退 code。全页其它显示 field_code 处同此处理。

### A7 通用分页/检索（#7③）
位号映射绑定列表、其它长列表统一套回收站分页模式（参考 `page-recycle-bin.js:95-103`：页码状态 + 上一页/下一页 disabled + 条/页 select + 本地 `slice`）。

### A8 验收
6 个 Tab 均有四段式首屏卡；页签固定；数据浏览默认 30 天曲线 + 相似框常驻；化验有预制模板 + 去向按钮；字段双显；长列表分页。i18n 全补。

---

## §B 功能解锁指示图（#27）

### B0 真实门控阈值（已从代码盘出，**勿臆造**）
| 能力 | 门控阈值 | 代码出处 | 数据源 |
|------|---------|---------|--------|
| ML 模型训练 | 最低 5 条可训练；反馈密度拐点 50/200 条 | `ml/server.py:1643`（≥5）、`server.py:3047-3070`（50/200） | 数据池样本数 `len(_data_pool)` |
| 机理发现 (SINDy) | ≥100 样本；<200 标小样本警告 | `server.py:496`（<100 拦）、`:574`（<200 warning） | 数据池样本数 |
| DAG 因果拓扑 (PC 算法) | **结构化驳回样本 ≥200** | `server.py:3717` 注释 + 主进程 IPC 门控 | `recommendations` 含 `rejection_tags_json` 的计数 |
| K-Means 工况分群 | 最小样本量门控 | `server.py:887` | 数据池样本数 |
| BBN 因果增量更新 | 驳回积累触发（同 (field,direction) 总建议≥3 且驳回率≥60%） | `task-context-builder.ts:440` 注释 | 驳回统计 |
| 反哺飞轮/效果对照 | 执行反馈闭环（`execution_feedbacks` 积累） | `closed-loop-service.ts`、`bias-correction-service.ts:75` | `execution_feedbacks` 行数 |
| Few-Shot / DPO 导出 | 反哺语料积累（数据分≥3 条得分跳变） | `external-model-call-service.ts:2642`（cnt≥3） | `distillation_corpus` 行数 |

> ⚠ 实施时**以上述代码位为单一事实来源**逐一核对当前阈值，勿写死过期数字。建议新增一个只读 IPC（如 `dashboard:getCapabilityProgress`）在主进程聚合：数据池样本数（向 ML `/train_status` 取 `sample_count`）、结构化驳回数、execution_feedbacks 数、distillation_corpus 数，返回 `[{key,label,current,threshold,unlocked,unlockedDesc,gotoPage}]`。

### B1 呈现（驾驶舱「能力解锁进度卡」）
位置：`src/renderer/pages/page-dashboard.js`，与「风险预警与待办行动」「知识与系统底座」同级新增一张卡。每能力一行：
```
[图标] 能力名         [进度条 current/threshold]  已解锁✓ / 还差 N
       解锁后可：<一句话价值>            [去补数据 →]（链接到对应页）
```
- 进度条用 CSS 变量；已解锁 `var(--success)` 绿勾；未解锁灰条 + 差额。
- 「去补数据」`onclick="switchPage('page-data-gateway')"` 等对应页。
- 图标用 `window.icon()`（记忆：禁 emoji）。

### B2 不变量 / 验收
- 阈值与代码一致（评审时逐条核对 B0 出处）；
- 数据为 0 / ML 离线时优雅降级（显示「ML 离线，进度暂不可用」而非报错）；
- 不阻塞驾驶舱首屏渲染（异步加载，先骨架后填充）。

### B3 归属
🅞 Opus 写聚合 IPC（`dashboard:getCapabilityProgress`，触达 ML + 多表计数，属后端语义）；🅢 Sonnet 做驾驶舱卡片 UI + 接数。

---

## §C 禁用/启用统一规范（#13，并入 #12 专家经验删除）

### C0 目标 6 个列表
1. 约束规则（`page-rules-center.js`，**风格基准**）
2. 物理极值管理（`page-rules-center.js` 另一 Tab；**仅当其有启用/禁用语义时**套用，否则只统一检索/分页）
3. 专家经验中心（`page-experience-center.js`，**需补删除按钮 #12**）
4. 案例复盘中心（`page-case-review.js`，**整行置灰基准**）
5. 脱敏规则（`page-audit-center.js`）
6. 字段分级矩阵（`page-audit-center.js`）

### C1 统一规范（三条）
**① 风格沿用约束规则**：边框/tag 样式以 rules-center 为准。

**② 必有「状态」列，只显示不可点改**（复制即用，来自 `page-rules-center.js:118`）：
```html
<th>状态</th>
...
<td><span class="tag ' + (r.enabled ? 'tag-success' : 'tag-draft') + '">' + (r.enabled ? t('启用') : t('禁用')) + '</span></td>
```
- 启用＝`tag-success`（绿字）；禁用＝`tag-draft`（灰）；草稿态（如约束规则 `auto_from_rejection && !enabled`）＝`tag-warning` 显「草稿」。
- **状态列不再放切换按钮**；切换按钮移到「操作」列（与状态显示分离）。
- 案例复盘这种「停用」**同时**在名称后加「已停用」徽标（见 ③），不与状态列冲突——状态列显示规范状态，名称徽标是案例复盘既有习惯，二者并存。

**③ 禁用后整行置灰，保留「启用 / 删除」可点**（复制即用，来自 `page-case-review.js:64-68`）：
```js
var disabled = (r.enabled === 0 || r.enabled === false);
'<tr' + (disabled ? ' style="opacity:0.5"' : '') + '>' +
  ... '<td>' + escapeHtml(name) + (disabled ? ' <span class="gw-tag" style="background:rgba(148,163,184,0.15);color:var(--text-muted)">' + t('已停用') + '</span>' : '') + '</td>' ...
```
- 整行 `opacity:0.5`；但操作列的「启用」「删除」按钮必须**不受置灰影响仍可点**（opacity 是视觉，pointer 仍有效；确保按钮不被 `pointer-events:none`）。

### C2 逐列表落地清单
- **脱敏规则**：现状态列里就是切换按钮（`page-audit-center.js` 表头已有 `状态` + 按钮）。改：状态列只放 `tag-success/tag-draft` 显示；切换按钮移「操作」列；禁用行整行 `opacity:0.5`（保留 启用/编辑/删除 可点）。
- **字段分级矩阵**：已有启用/禁用（行 525/659）。补状态列（tag 显示）+ 整行置灰；切换按钮归操作列。
- **专家经验中心**：补删除按钮（#12，色调化 danger + 二次确认，走经验删除 IPC——若无则 🅞 Opus 补 IPC）+ 状态列 + 置灰。
- **案例复盘**：已有置灰 + 已停用徽标；补**独立状态列**（tag-success/tag-draft）以与其它统一。
- **约束规则**：已是基准；补「禁用行整行置灰」（当前可能只 tag 不置灰）。
- **物理极值**：若无启用语义，仅统一检索框 + 分页样式（见 #5①）。

### C3 验收
6 列表状态列样式一致；状态列不可点改；禁用整行置灰且启用/删除可点；案例复盘名称「已停用」徽标保留；专家经验有删除。i18n 全补。

### C4 归属
🅞 Opus：若专家经验无删除 IPC 需补（含 Capability Token 二次确认，参考 `deleteDesenRule`）。🅢 Sonnet：6 列表照 C1 模板套用。

---

## §D 单位枚举可扩展（#6）

### D0 现状
`src/renderer/app.js:2072 window.UNIT_OPTIONS`（9 组硬编码）；`unitSelectHtml`（行 2085）仅当 `current` 不在枚举内时保留为「(自定义)」选项，**无主动新增入口**。被 `page-process-graph.js`、`page-rules-center.js` 复用。

### D1 方案 A（本期做，低成本）
1. **补常见缺失单位**到 `UNIT_OPTIONS`（不破坏现有）：能量族 `kJ/mol、kcal/mol、kJ/kg`；电/功率 `A、V、kW、kW·h`；体积 `m³、L、mL`；面积 `m²、cm²`。按族归入或新增 optgroup。
2. **加「＋ 自定义…」入口**：`unitSelectHtml` 生成的 `<select>` 末尾追加 `<option value="__custom__">＋ 自定义…</option>`；并在该 select 上绑 `onchange`：选到 `__custom__` 时 `showPromptModal(t('输入自定义单位'), '', cb)`，回填后把输入值作为一个 `selected` 的临时 option 插入并选中（落库仍为字符串，零 schema 改动）。
   - ⚠ `unitSelectHtml` 当前只产 HTML 无事件绑定；新增一个 `window.unitSelectOnChange(selectEl)` 辅助函数处理 `__custom__` 分支，并在调用处的 select 加 `onchange="window.unitSelectOnChange(this)"`（或在 `unitSelectHtml` 内联该 onchange）。

### D2 方案 B（列 V4 候选，本期不做）
把 `UNIT_OPTIONS` 数据化——平台已有 `unit_conversions` 表（同族换算因子，单一事实来源）。下拉从该表 `SELECT DISTINCT unit, family` 动态生成、按 family 分组；新增单位＝插一行换算因子，同时打通 G7 `unit_convert` 工具。属架构活，Opus 主导，触达换算链需回归 S58 单位换算用例。

### D3 验收
新增单位可选；自定义输入入口可用且落库正确；现有单位/自定义值零回归；i18n 补「输入自定义单位」「＋ 自定义…」。

### D4 归属
🅢 Sonnet 做方案 A（补单位 + 自定义入口）；🅞 方案 B 留 V4 由 Opus 主导。

---

## 实施建议（W3 → W4/W5 衔接）
- §A/§C 是多页改动，**先按本 spec 切一个列表/一个 Tab 验证模板**，再批量铺开，避免走样。
- §B 先做 Opus 的聚合 IPC，再做 UI。
- §D 方案 A 可与 W4 CSS 批一起交 Sonnet。
- 每项完工：i18n 当场补 + `run-tests.js` 全绿 + tsc 零错误；§D 方案 B 若动需回归 S58。
