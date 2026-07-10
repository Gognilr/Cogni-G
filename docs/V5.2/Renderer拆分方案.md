# V5.2 R1 · Renderer 拆分方案

> **结论**：先切“无状态或只读渲染片段”，保留现有同步 script、全局页面入口和 `window.*` 回调；不先引入 ES module、路由懒加载或框架。每一刀可由 `npm run verify` 与对应页面冒烟单独回归。
>
> **范围**：本方案只定义边界与首刀，不实施拆分。R2/R3 按本方案落地时仍须逐项核对当日源码。

---

## 1. 当前耦合事实与约束

| 事实 | 源码证据 | 对拆分的约束 |
|---|---|---|
| 页面由 `app.js` 的 `renderCurrentPage()` 同步分派 | `src/renderer/app.js:1523-1550` | 保留 `renderProcessGraph`、`renderMLMonitor`、`renderTaskDataEditor` 这三个全局入口。首刀不能修改路由或切页时序。 |
| 切页会调用 `window['leave_' + currentPage]`，且图谱与编辑器属于内容保留页 | `src/renderer/app.js:1400-1426` | 页面级状态和清理函数继续留在原文件；新模块不得自行注册第二套生命周期。 |
| 图谱页持有 X6 实例、编辑 token、未保存变更和字典缓存 | `page-process-graph.js:10-29, 3584-3585, 4476-4487` | 第一刀不得移动 `_pgGraph`、编辑模式、token、保存/撤销、field_code 绑定及字典写操作。 |
| ML 页的 tab 切换同时触发轮询、异步加载和服务操作 | `page-ml-monitor.js:94-191, 161-191` | 先移动纯 HTML builder，不移动 `mlSwitchTab`、服务启停、训练/反算轮询或 process_code 状态。 |
| 编辑器在一次入口中加载任务详情、图谱/字段映射并安装事件监听 | `page-task-data-editor.js:479-540` | 任务上下文缓存、保存、导入、OCR/LLM、图谱跳转和编辑器事件绑定先不动。 |
| 三页有大量字符串 `onclick`，加载方式也是同步全局脚本 | `index.html` 页面脚本区；三页的 `window.*` 回调 | R1/R2 不能假定 ES module、闭包私有化或删除全局回调；R3 才按 H4 的 `data-* + gwOnArg` 渐进迁移。 |

## 2. 目标边界图

```mermaid
flowchart LR
  APP["app.js\n路由、权限、生命周期、全局基础设施"] --> PG["page-process-graph.js\n状态、X6 生命周期、读写动作"]
  APP --> ML["page-ml-monitor.js\nTab 状态、服务/训练/推理动作"]
  APP --> ED["page-task-data-editor.js\n任务上下文、保存与导入动作"]

  PG --> PGV["process-graph-view-builders.js\n纯视图配置/HTML 片段"]
  ML --> MLV["ml-monitor-tab-views.js\n纯 Tab HTML builders"]
  ED --> EDV["task-editor-layout-views.js\n纯布局/进度/导航 builders"]
  APP --> REG["page-registry.js\n只读页面元数据与分派表"]

  PGV -. "不得写 IPC / 不持有 X6" .-> PG
  MLV -. "不得启停服务 / 不持有 timer" .-> ML
  EDV -. "不得保存、导入或绑定事件" .-> ED
```

新文件在 `index.html` 中以普通 `<script>` 方式、且位于原页面脚本之前加载；只暴露一个命名空间（例如 `window.CGProcessGraphViews`），避免再次扩张裸 `window.*` API。页面文件仍负责调用它，故可随时回滚为原内部函数。

## 3. 分文件边界与首刀

| 对象 | 留在页面/核心文件 | 可抽离边界 | **首刀（唯一允许的第一步）** | 不可碰红线 | 验收 |
|---|---|---|---|---|---|
| `page-process-graph.js` | `_pgGraph`、所有 `_pg*` 状态、X6 创建/释放、数据加载、编辑/保存/撤销、图谱/字典 IPC、Capability token | 不读写 DOM 的 X6 节点/边配置构造、颜色解析和文本格式化 | 新建 `process-graph-view-builders.js`；只迁 `_pgCssColor`、`_pgNodeLabelText`、`_pgBuildNodeConfig`、`_pgBuildEdgeConfig`，改为显式传入 node/edge 与依赖 | `field_code` 全局唯一、`upsertField` 冲突语义、`pgSaveChanges`、`pgInspectorBindField`、X6 事件注册 | 工艺图谱可打开、切工艺、缩放、选节点；编辑态新增/绑定/保存一次；`npm run verify` |
| `page-ml-monitor.js` | `mlMonitorTab`、`_mlCurrentProcessCode`、timer/poll、`mlSwitchTab`、ML 服务启停、训练/反算/What-if/DAG IPC 调用 | 只返回字符串的 Tab 内容 builder、无副作用展示工具 | 新建 `ml-monitor-tab-views.js`；先迁 `_buildStatusTabHtml` 与 `_buildHistoryTabHtml`，保留 `_renderMlTabContent` 和所有加载函数在原页 | `mlCheckHealth`、`_mlStartOrRestart`、训练锁、反算轮询、process_code 路由、任何 ML payload | 服务状态页与训练历史页切换正常；服务检测/刷新历史各一次；离线 ML 路径不报错；`npm run verify` |
| `page-task-data-editor.js` | `renderTaskDataEditor`、任务详情加载、所有 `_editor*` 缓存、保存/提交、导入、OCR/LLM、图谱跳转、粘贴/校验事件 | 编辑器布局、步骤条、TOC/侧栏的纯 HTML 组装 | 新建 `task-editor-layout-views.js`；先迁 `renderEditorStepper`、`_buildEditorTOC`、`_buildEditorPaneSpec`，以传入 detail/状态生成 HTML 或规格 | `currentEditTaskId`、`_editorGraph`、字段分级/外发语义、任务保存/审核、图谱子图导入 | 任选草稿任务：进入编辑器、切向导/专家模式、步骤跳转、保存、提交前校验；`npm run verify` |
| `app.js` | 登录/角色/许可证、Capability、`switchPage` 生命周期、状态持久化、全局弹窗、`window.api` 约定 | 静态页面标题/副标题/feature 元数据和“页 id → renderer 名”只读表 | 新建 `page-registry.js`；仅迁 `pageTitles`、`pageSubtitles`、`PAGE_FEATURE_KEYS` 的数据声明与读取函数，`switchPage`/`renderCurrentPage` 仍留原处并读取 registry | `switchPage`、`renderCurrentPage` 行为、角色/许可证闸、鉴权与 Capability、任何全局工具 | 登录后切三个目标页和受限页；中英文标题随 `setLang` 切换；标准/旗舰页权限不回退；`npm run verify` |

## 4. 公共接口与依赖纪律

1. 新模块只接收显式参数：数据、已解析色值、`t`/`escapeHtml`/`icon` 等展示依赖；不得直接调用 `window.api`。
2. 仅页面文件注册 `window.pg*`、`window.ml*`、`window.*Editor*` 回调。新模块不得注册字符串 `onclick` 所需的全局动作。
3. 纯 builder 返回 HTML 时，动态文本仍由调用方或 builder 内的 `escapeHtml()` 处理；不得因“抽模块”放宽 XSS 与 i18n 规则。
4. 先采用普通 script + 命名空间；待 R1/R2/R3 降低全局依赖后，再复核 R4 的真正懒加载试点。这与 `页面懒加载评估.md` 的否决前提一致。
5. 每次只移动一个边界块，先保留原函数为薄代理；回归通过后才删除代理。一次拆分不得同时改变事件绑定方式。

## 5. 建议执行序列与回归矩阵

| 序号 | 改动 | 页面回归 | 防回归观察点 |
|---:|---|---|---|
| 1 | R2 图谱纯配置 builder | 打开、筛选、节点详情、编辑保存 | X6 渲染、field_code 绑定、编辑 token |
| 2 | ML 纯 Tab builder | 服务检测、历史刷新、离线服务提示 | timer/poll 无重复、process_code 不串池 |
| 3 | 编辑器布局 builder | 向导/专家切换、保存、导入、提交前校验 | `currentEditTaskId`、字段分级、图谱跳转 |
| 4 | app 页面 registry | 页面切换、角色/License 拦截、中英文标题 | `switchPage` 生命周期和 feature guard |
| 5 | R3 才逐页替换内联事件 | 每页迁移后冒烟 | 内联事件数按页只降不升 |

## 6. 暂不做的事项

- 不重写为 React/Vue/Angular，不改变 Electron + Vanilla JS 架构。
- 不把三页一次性拆成多个 ES module，不提前做动态 import 或路由懒加载。
- 不在 R2 触碰图谱 `field_code` 全局唯一、Capability token 或 X6 主生命周期。
- 不把 `app.js` 的认证、角色、许可证、弹窗与全局工具搬出；这些是跨页安全/兼容边界，不是 Renderer 首刀对象。

## 7. 复核命令

```powershell
npm run verify
npm run test:ui
node scripts/arch-metrics.js
```

最后一条用于记录 R 波次对文件规模、内联事件和 `innerHTML` 残量的实际影响；它是趋势证据，不替代页面行为回归。

