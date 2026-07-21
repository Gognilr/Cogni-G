# V5.9 · 现场测试前 UI 收尾整改 — 任务清单（唯一状态源）

> **立项**：2026-07-20。老板逐条实测报告 6 项问题，Claude Fable 已全部排查定因（含 playwright 生产库副本复现），本清单只做修复实施。
> **性质**：渲染层 + 少量服务层文案结构化；不改数据库 schema、不改业务状态机、不提产品版本。
> **状态图例**：⬜ 待领 / 🔄 进行中（**领到即占位**）/ ✅ 已完成。**本文件是 V5.9 唯一任务状态源**：开工 ⬜→🔄，完工 🔄→✅ 并在文末「完成记录」追加一条。
> **模型标注**：无标 = Sonnet 4.6 / GPT 5.6 可承接；⚠ = 建议 Opus 4.8 及以上承接。
> **动手前必读**：同目录 [PLAN-实现规格.md](PLAN-实现规格.md) 对应章节（根因、修复规格、验收标准、防回潮守卫都在那里）。

| # | 项 | 状态 | 规模 | 一句话摘要 |
|---|----|------|------|-----------|
| U1 | 删除遗留 `.gw-drawer` 死样式块（六页抽屉复活） | ✅ | 小 | styles.css ~4315–4340 的死代码用 `translateX(100%)` 把现役 gwDrawer 组件推出屏幕外，实验设计中心「实验记录/运行清单」等 6 页 8 处抽屉全部弹不出来 |
| U2 | 收敛 `.gw-btn.danger` 双重定义（删除按钮底色过深） | ✅ | 小 | styles.css ~4555 实心大红定义覆盖 ~4145 淡红 token 定义，经济中心 9 处删除按钮观感与规则中心不一致 |
| U3 | 补 `.table-wrap` 样式（英文态表格溢出） | ✅ | 小 | CSS 只有 `.table-wrapper`，`table-wrap` 零定义 → DOE/驾驶舱/上下文/ML监控/安全中心 共 7 处表格无横向滚动兜底，英文长标签撑破卡片 |
| U4 | 补提示词模板名称 en.js 词条 ×3 | ✅ | 微 | 「利润最大化/能耗最小化/成本最低化任务模板」缺词条，英文态回退中文。模板**内容**按老板决策不翻译（是发给 LLM 的指令，非 UI 文案） |
| U5 | 主进程中文提示结构化改造（econ + scaleup 双服务） | ✅ ⚠ | 中 | economic-calc-service ~10 处 + scaleup-service ~12 处服务层写死中文，经 `warnings` / `missing_inputs` 直传前端，英文态无法翻译。改为结构化 code+参数、渲染层参数化 `t()` 拼句 |

## 完成记录

### 2026-07-21 · U1–U5 全部收官（Claude Opus 4.8 承接实施）

- **U1**（[styles.css](../../src/renderer/styles.css)）：删除 ~4314–4389 遗留 `.gw-drawer` 死样式块（`translateX(100%)` + 写死 `#1A1E26`），及 3 条 `theme .gw-drawer .drawer-*` 死后代规则。删前已核实：现役 `showDrawer`（app.js:269）用的是 `.drawer` 类（独立定义 styles.css:3416–3423），与遗留块 `.gw-drawer` 前缀不冲突；现役 gwDrawer 组件子元素（`.gw-drawer-head/foot/body`）全走 token，主题自动跟随。**playwright 生产库副本实测**：实验设计中心「实验记录」「运行清单」抽屉从右滑入可见可关，z-index 从被劫持的 4000 回落到现役 1500。
- **U2**（styles.css）：删除 ~4478–4487 实心大红 `.gw-btn.danger`，保留 ~4145 淡红 token 定义为唯一。已扫全仓 `gw-btn danger` 9 处（econ 7 + doe「确认取消」+ task「重试」），确认无场景依赖实心红做强警示。
- **U3**（styles.css）：`.table-wrapper` 旁新增 `.table-wrap { overflow-x:auto; max-width:100% }`（此前零定义，7 处使用）。
- **U4**（en.js）：补「利润最大化/能耗最小化/成本最低化任务模板」名称 + 3 条描述词条（均 `window.t(变量)` 动态消费）。模板内容不译（老板决策）。
- **U5**（新增 [service-messages.ts](../../src/services/service-messages.ts) + economic-calc-service.ts + scaleup-service.ts + ui-components.js + page-economics-center.js + page-scaleup-center.js + en.js）：**结构化双写**——服务层 `createWarnCollector` 同时产出 `warnings`（中文串逐字不变）+ `warning_items`（`{tpl,params}`）；渲染层新增 `window.gwSvcMsg/gwSvcMsgList` 用 `t(tpl,params)` 翻译，缺 items 回退中文。econ 服务全部 push 改 warn()（残量 0）；scaleup π/经济段 + paybackHint 结构化（paybackHint 拆出 `paybackHintItem` 供两态复用）。en.js 补 32 条模板词条。
  - **验收①中文逐字不变**：electron+生产库副本实测 60 任务 **1077 条提示逐字一致、零不匹配**；en.js 覆盖运行期 6 个模板零缺失。
  - **验收②英文态**：真实应用登录 → `setLang('en')` → 5 条含占位符（metric/field/years/factor）提示全部正确英文，占位符正确填充。
- **回归守卫（均变异验证）**：
  - **I18N-SRV01-1**：服务层 `warnings.push('中文…')` 按文件基线（econ=0 / scaleup=20）只降不升。变异（econ 加一条 push 中文）→ ✗；还原 → ✓。
  - **I18N-SRV01-2**：两服务须用 `createWarnCollector`、ui-components 须有 gwSvcMsg/List。
- **踩坑记录**：python 脚本改文件在 Windows 上默认把整文件行尾转成 **CRLF**，污染了 scaleup-service/page-economics-center/page-scaleup-center/en.js（原为纯 LF），导致既有测试 SMM5-UI-3 的 `\n}\n` 正则失配（假失败）。已全部转回 LF。**教训：Windows 上禁用 python/`io.open('w')` 改代码文件，改用 sed 或 Edit 工具。**
- **验证**：`npm run verify` EXIT=0，`npm test` **916/0/21**（较基线 914 增 I18N-SRV01 两段、零回归），i18n 三项缺失 0，design-lint / docs-truth / inline-handler / empty-catch 全通过。
- ⚠ 本轮改动使既有安装包过期，**打包仍暂停**（等老板 `npm start` 验收满意）。git 由老板手动推。
