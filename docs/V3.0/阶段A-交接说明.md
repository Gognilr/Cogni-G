# 阶段 A 交接说明（多工艺维度地基）

> **给接手者（Sonnet 4.6）**：本文件是开工指令。**唯一权威规格** = [多工艺架构与工艺包扩展-施工计划.md](多工艺架构与工艺包扩展-施工计划.md) 的「三、阶段 A」+「一、已敲定决策」+「六、风险与注意」。先完整读那份文档，再读项目根 [CLAUDE.md](../../CLAUDE.md) 的永久规则，然后按下面清单实现。**只做阶段 A（A1–A6），不要碰阶段 B/C**（提示词隔离、拓扑入包、工艺包创作都不在本次范围）。

## 一句话启动（新会话照此开工）

> 读 `docs/V3.0/阶段A-交接说明.md` 并严格按它执行——这是多工艺架构的阶段 A（工艺维度地基）。开工前先完整读它指向的 `docs/V3.0/多工艺架构与工艺包扩展-施工计划.md`（阶段 A + 决策表 + 风险章）和项目根 `CLAUDE.md` 的永久规则。只做阶段 A（A1–A6），不要碰阶段 B/C。完工标准：`npx tsc --noEmit` 零错 + `npx electron test/run-tests.js` 全绿 + `npm run i18n:check` 0/0，并回填进度日志。

> **接力分工**：阶段 A 由 Sonnet 4.6 实现。阶段 B（提示词隔离，含 D4）建议交回 Opus 实现或先经 Opus 评审——B 涉及脱敏/提示词链路与「不串味」的正确性判断，比 A 更需谨慎。

## 本次范围（只做这些）
在「区域」之上引入「工艺(process)」维度：建 `process_defs` 表 + 给图谱相关表加 `process_code` 列 + 回填存量为 `needle_coke` + Repository/IPC/preload 支持按工艺过滤 + 组态画布加「工艺」下拉。**不实现**任务工艺解析的业务逻辑、提示词隔离、拓扑入包——那些列（如 `analysis_tasks.process_code`、`process_defs.prompt_domain_block`）本次只**建好留空**，供阶段 B 用。

## 要改的文件（按顺序）
1. **`src/main/database.ts`** — `SQL_MIGRATIONS` 数组末尾幂等追加：
   - 建 `process_defs` 表（列见规格 A1，含 `prompt_domain_block TEXT` 占位列）。
   - `ALTER ADD COLUMN`：`cp_graph_nodes`/`cp_graph_area_defs`/`cp_graph_stage_defs`/`field_dictionary` 各加 `process_code TEXT`；`analysis_tasks` 加 `process_code TEXT`。
   - 三个索引（`idx_nodes_process` 等）。
   - 在 `createAllTables` 末尾（紧邻 `importBuiltinNeedleCokePack`/`seedDemoGraphTopology` 处）加迁移回填：`INSERT OR IGNORE` 内置工艺 `needle_coke`；回填 `pack_id='builtin'` 的区域/工段/字典 + `node_id LIKE 'nc-%'` 节点的 `process_code='needle_coke'`。幂等、`try/catch` 不阻断启动。
2. **`src/services/industry-pack-service.ts`** — `importPack` 写区域/工段/字典时带 `process_code`；upsert `process_defs`；`BUILTIN_NEEDLE_COKE_PACK.manifest` 标注 `process_code='needle_coke'`（manifest 接口可能需加可选字段）。
3. **`src/repositories/graph-repository.ts`** — `listAllNodes`/`getSubgraph`/`getStats` 增加**可选** `processCode` 过滤参数（不传=全量，保持向后兼容）；新增 `listProcesses()`；`addNode`/`updateNode` 的参数类型加可选 `processCode` 并落库。
4. **`src/main/ipc/graph.ts`** — 新增 `graph:listProcesses`（读，**免** Capability Token，仿 `graph:getNode` 的无令牌读 handler）；`graph:addNode`/`graph:updateNode` 透传 `processCode`（写操作仍走 `requireGraphEdit` 令牌）。
5. **`src/main/preload.ts`** — `graph` 命名空间加 `listProcesses: () => ipcRenderer.invoke('graph:listProcesses')`；节点新增/更新参数带 `processCode`。
6. **`src/renderer/pages/page-process-graph.js`** — 工具栏加「工艺」下拉（数据来自 `window.api.graph.listProcesses`）；选中后画布/字典管理/子图提取按所选 `processCode` 过滤；新建节点默认带当前工艺。
7. **`src/renderer/locales/en.js`** — 新增 UI 文案补译（约 6–8 条）。
8. **`test/run-tests.js`** — 末尾追加一段 `section('S49 ...')`（或下一个空号）覆盖：`process_defs` 有 `needle_coke`、`nc-*` 节点 `process_code` 已回填、`listAllNodes({processCode})` 过滤正确、`listProcesses()` 返回非空。

## 必须遵守（项目铁律，违反会引入静默 bug）
- **DB 迁移幂等**：`IF NOT EXISTS` / `ALTER ... ADD COLUMN` 失败静默；放 `SQL_MIGRATIONS` 末尾，不改既有迁移。
- **`field_code` 全局唯一**逻辑**不得改动**；本次不碰 field_code 命名（D1 祖父保留）。
- **`process_code` 绝不进入 ML 特征键**（不动 `setSchema`/数据池/`feature_vector_json`），只作分类/过滤维度（规格「六、风险」）。
- **前端 Vanilla JS**，不引框架；改的是 `page-process-graph.js` 字符串模板。注意 **t 遮蔽**：若在 `forEach(function(t){…})`/`var t=…` 作用域内写翻译必须用 `window.t()`（见 CLAUDE.md i18n 章）。
- **i18n 双语本任务一并做完（重要，覆盖 CLAUDE.md Rule 9 延迟策略）**：本次**不走**「先写中文明文、记入待译表、以后批量补」的延迟策略——所有新增 UI 文案当场双语化：① 新文案包 `t()`（本页工具栏既有文案已包 `t()`，沿用；`forEach(function(t))`/`var t=` 作用域内用 `window.t()` 防遮蔽）；② `npm run i18n:extract` 收集后在 `src/renderer/locales/en.js` **把英文译文填满**；③ `npm run i18n:check` 必须 0 待译 / 0 缺失；④ 工艺下拉等新交互建议跑 `npm run test:ui` 双语冒烟兜底 t 遮蔽崩溃。**不要**只在「待 i18n 追踪表」记一笔了事。

## 完工验收（缺一不可）
1. 规格 A6 四条全部满足。
2. `npx tsc --noEmit` → EXIT 0。
3. `npx electron test/run-tests.js` → 全绿（基线 361/0/2，本次新增 S 段后通过数应增加，失败 0）。
4. `npm run i18n:check` → 0 待译 / 0 缺失（**英文译文必须当场填满 en.js，不得延后/不得只记待译表**）。
5. 可选：`npm run build` 后用一次性 electron 脚本验证新库 `process_defs` 与 `nc-*` 节点 `process_code` 回填正确（仿计划文档里 #10 的验证手法）。
6. 完工后在计划文档「七、进度日志」把阶段 A 行改为 ✅ 并写摘要。

## 不在本次范围（留给阶段 B/C，别做）
- 任务→工艺的业务解析、`importSubgraph` 单工艺校验、`analysis_tasks.process_code` 的写入逻辑。
- 提示词/CBR/Few-Shot 按工艺隔离（D4）。
- 行业包携带图谱拓扑、组态中心一键导入。
- 任何工艺包内容创作。
