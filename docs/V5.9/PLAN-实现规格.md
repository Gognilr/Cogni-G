# V5.9 · 现场测试前 UI 收尾整改 — 实现规格（施工图）

> 配套任务清单：[list.md](list.md)（唯一状态源，先占位再开工）。
> 本文每章 = 一项任务：根因（已排查定案，勿重查）→ 修复规格 → 验收标准 → 防回潮守卫。
> 行号为 2026-07-20 快照，**以当日 grep 为准**，勿盲信。

## 统一纪律（每项都适用）

1. 完工门：`npm run verify` 必须 EXIT=0（tsc + npm test 回归 + i18n:check + design:lint）。**跑构建/测试一律输出重定向到文件后单独 `echo $?`，禁止 `cmd | tail` 判成败**（管道退出码是 tail 的）。
2. 新增 UI 文案当场做 i18n：`t('中文')` 包裹 + en.js 同步「中文 key → 英文值」；`forEach(function(t))` 等 t 遮蔽作用域内用 `window.t()`；禁 `\n` 作 key。
3. 渲染层动态内容一律 `escapeHtml()`；不引入任何框架；只改 `pages/*.js` / `styles.css` / `locales/en.js` / 指定服务文件，勿动 app.js 路由核心。
4. 每项新增的回归守卫**必须做变异验证**：故意撤掉修复 → 守卫必须变红；**每次变异先 `grep -c` 确认真的落到了文件**（perl/sed 没匹配上时计数不变，等于白测）；还原后全绿。
5. 一个元素只能挂一个 `data-action`（gwAction）；showModal 第三参只接受 footer HTML 字符串——ACT01/MDL01 测试段会拦，别撞。

---

## U1 · 删除遗留 `.gw-drawer` 死样式块

**症状**：实验设计中心「实验记录」「运行清单」点击后只见背景压暗、无窗口。playwright 生产库副本实测：抽屉 DOM 创建成功、`display:flex`、标题正确，但视觉不可见。

**根因（已定案）**：`src/renderer/styles.css` 存在两套 `.gw-drawer` 定义：
- ~743 行：现役 `gwDrawer()` 组件样式（`animation: gw-drawer-in 180ms`，无基态位移）——组件本体在 `src/renderer/pages/ui-components.js` ~492 行。
- ~4315–4340 行：**初始提交遗留的另一套抽屉系统**：`.gw-drawer-overlay`（z-index:4000）+ `.gw-drawer { transform: translateX(100%); transition: transform 0.3s; }` + `.gw-drawer.open { transform: translateX(0); }`，还写死 `background:#1A1E26`（亮主题不适配）。

全仓 **没有任何 JS 给 `.gw-drawer` 加 `.open` 类**（`grep -rn "classList.add('open')"` 零命中）→ 纯死代码。但它位于文件后部，`transform` 覆盖现役组件 → 入场动画播完 180ms 后抽屉滑回屏幕外。**受害 8 处调用 / 6 页**：page-doe-center ×3、page-task-center、page-scaleup-center、page-decision-center、page-attention-center、page-design-gallery。

**修复规格**：
1. 删除 ~4315–4340 遗留块（含其 `.gw-drawer-overlay` 重复定义、`.gw-drawer-overlay.hidden`、`.gw-drawer.open`）。
2. **删前必查**该块的子选择器（`.drawer-header` 等，注意与现役 `.gw-drawer-head` 命名不同）是否有其他 CSS/JS 引用；4911/5059 行附近的 `.light-theme .gw-drawer` / `.eye-care-theme .gw-drawer` 主题覆盖要一并核查——若它们是给遗留块配的（写死色值），一起删；若现役组件依赖，保留。
3. 删除后现役组件的 z-index 由 741 行 `z-index:1500` 提供——确认无全局 modal（gw-dialog）压过它的场景（gwDrawer 可传 `parent` 挂进 dialog Top Layer，已有机制，不用改）。

**验收**：
- playwright（或 `npm start` 手测）：DOE 战役详情 →「实验记录」→ 抽屉从右滑入可见可关；「运行清单」同；亮/暗主题各一遍。
- 其余 5 页调用点抽查 2 处（任务中心、研发放大）。

**防回潮守卫**（加到 `test/run-tests.js` 末尾新 section，参考 ACT01/MDL01 写法）：
- 断言 styles.css 中 `.gw-drawer` 相关规则**不含 `translateX(100%)`**；
- 断言 `.gw-drawer` 顶层定义只出现一次（`grep -cE '^\.gw-drawer\s*\{'` == 1），防止再长出第二套。
- 空集断言：styles.css 里 `.gw-drawer` 出现次数 > 0（防选择器改名后守卫空转假绿）。

## U2 · 收敛 `.gw-btn.danger` 双重定义

**根因（已定案）**：styles.css ~4145 行是淡红 token 风格（`rgba(225,29,72,0.15)` 底 + 红字），~4555 行是实心 `#E11D48` 白字，后者在后覆盖前者。经济中心「条目与绑定」等 9 处 `gw-btn danger` 全被渲染成实心深红；规则中心用的 `.btn-danger`（~807 行，`color-mix` 12% 透明底）观感正确，老板以它为标杆。

**修复规格**：
1. 先全仓扫 `gw-btn danger` 使用点（page-economics-center 9 处为主，可能有其他页），确认**没有场景依赖实心红做强警示**（如二次确认弹窗的「确认删除」）。若有，把该场景改用独立类，不许拿全局定义凑。
2. 删除 ~4555 的实心定义（连带其 `:hover` 块），保留 ~4145 淡红定义为唯一事实源。
3. 顺手核对 ~4145 定义用的是写死 rgba 还是 token——**不强制改 token**（styles.css 的 rgba 是 design-lint 豁免区），但若顺手可用 `color-mix(in srgb, var(--danger) …)` 对齐 `.btn-danger` 更好。

**验收**：经济中心「条目与绑定」「价格簿」删除按钮观感与规则中心一致；亮/暗主题各看一遍；hover 态正常。

**防回潮守卫**：断言 styles.css `.gw-btn.danger` 顶层定义恰好 1 处（含空集断言 >0）。

## U3 · 补 `.table-wrap` 样式

**根因（已定案）**：CSS 只有 `.table-wrapper`（~3916 行，`overflow:auto`），`class="table-wrap"` **零定义**。使用点 7 处 / 5 页：page-dashboard ×3、page-doe-center、page-context-view、page-ml-monitor、page-safety-center。中文标签短掩盖了问题，英文长字段名直接撑破 gw-card。

**修复规格**（二选一，推荐 A）：
- **A（推荐）**：在 styles.css `.table-wrapper` 附近补一条：
  ```css
  /* .table-wrap：轻量表格滚动兜底（与 .table-wrapper 的 flex 布局版区分；7 处使用见 V5.9-U3） */
  .table-wrap { overflow-x: auto; max-width: 100%; }
  ```
  不改任何 JS，风险最小。
- B：7 处统一改名为 `.table-wrapper`——但 `.table-wrapper` 带 `flex:1; min-height:0`，在非 flex 容器里行为不同，**需逐页回归**，不推荐本轮做。

**验收**：EN 模式下 DOE 战役详情 Round1/Round2 表格内容不溢出卡片（出横向滚动条）；驾驶舱三处表格抽查。

**防回潮守卫**：断言 styles.css 存在 `.table-wrap` 顶层定义（`overflow-x`），防止未来"清理无用 CSS"时误删。

## U4 · 补提示词模板名称 en.js 词条 ×3

**根因**：展示处已包 `window.t(template_name)`（DB 名字作 key），但 `src/services/seed-data.ts` 8 个种子模板名中 3 个不在 en.js：`利润最大化任务模板` / `能耗最小化任务模板` / `成本最低化任务模板`。

**修复规格**：en.js 追加 3 条（建议：`Profit Maximization Task Template` / `Energy Minimization Task Template` / `Cost Minimization Task Template`）。**模板内容不翻译**（老板决策：内容是发给 LLM 的指令且属用户数据）。

**验收**：EN 模式提示词模板列表 8 个名字全英文；`npm run verify` 的 i18n:check 0 缺失。

## U5 ⚠ · 主进程中文提示结构化改造（econ + scaleup）

**根因（已定案）**：服务层在**主进程**拼好中文塞进返回值，渲染层原样上屏，`t()` 无从介入：
- `src/services/economic-calc-service.ts`：~270 / ~382 行 `missingInputs.push({ reason: \`${metricType}不能直接计价\`, suggested_action: '请补充对应数量字段，或配置经审核的换算公式', … })`；~498 / ~733 行等 warnings。共约 10 处。
- `src/services/scaleup-service.ts`：~1621 行 `warnings.push(\`字段 ${key} 未登记量纲，未参与 π 相似校核\`)`；~1632 行 `'有量纲规模基准仅展示放大比率，不参与 π 守恒判定'`；~1698 / ~1721 行经济草稿提示等。共约 12 处。

**方案取舍（已定，照做）**：走 **B 路线——服务层输出结构化 code + 参数，渲染层参数化 `t()` 拼句**。不走服务层双语（主进程不知用户语言，传语言下去改动面更大）。`missing_inputs` 本就是结构化对象（有 `code`/`metric_type`/`field_label` 等字段），只是 `reason`/`suggested_action` 混了成品中文——顺势补 `reason_code` 即可。

**修复规格**：
1. **服务层**：每处中文提示补一个稳定 code 字段（**保留原中文字段不删**，兼容既有消费方/测试/报告导出）：
   - `missing_inputs[]` 增加 `reason_code`（如 `METRIC_NOT_PRICEABLE` / `UNIT_NOT_CONVERTIBLE` / `QTY_FIELD_MISSING`…），参数已有字段够用。
   - `warnings` 数组：新增平行的 `warning_items: [{ code, params }]` 字段（**保留原 `warnings` 字符串数组**）；scaleup 的 π 警告 code 如 `PI_FIELD_NO_DIMENSION`（params: `{field}`）、`PI_SCALE_BASIS_RATIO_ONLY`、`ECON_DRAFT_ESTIMATE` 等。
   - code 清单在两个服务文件顶部各建一个导出常量对象集中登记，禁止散落字符串。
2. **渲染层**（page-economics-center / page-scaleup-center）：优先消费 `reason_code` / `warning_items`，按 code 查参数化 `t()` 词条（en.js 同步补英文值；中文值 = 现有原句，保证中文态零变化）；code 查不到时回退原中文字符串（旧数据/旧快照兼容）。
3. **报告导出**（scaleup-service ~1190 行 `L()` 双语区）不在本项范围，勿动。
4. **验收红线：中文态逐字不变**。改造前后中文界面同一场景截图/文本比对必须一致。

**验收**：
- EN 模式：经济中心「经济输入不完整」卡片、研发放大 π 相似标签的警告全英文；
- 中文模式：与改造前逐字一致；
- `npm run verify` EXIT=0（含既有 econ/scaleup 测试段零回归——这两个服务被 S 系列多个测试段覆盖，跑完看清楚）。

**防回潮守卫**：新 section 断言两个服务文件中 `warnings.push('` / `warnings.push(\`` 双引号中文字面量数量 **只降不升**（登记当前基线数），防止后续又往 warnings 里塞成品中文。带空集断言。

---

## 完成记录

（与 list.md 同步：日期 / 项号 / 改动文件 / verify 结果 / 守卫变异验证结论）
