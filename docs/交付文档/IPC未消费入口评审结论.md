# P2-1 步骤 C：101 个「preload 暴露但渲染端不消费」入口 · 评审结论

> 生成于 2026-07-18。事实底座 = [IPC接口域清单.md](IPC接口域清单.md) §三（步骤 B 产出，机器扫描）。
> 本文在其上叠加**人工判断**：分桶 + 处置建议。
> **本轮不删除任何接口**——删除是独立动作，须逐个确认后分批执行、每批过 `npm run verify`。

## 结论摘要

| 桶 | 数量 | 处置建议 |
|---|---|---|
| A. 测试/门禁契约面 | 41 | **保留**，删除即破测试 |
| B. 被替代的单体读接口 | 9 | 保留（低成本），或随重构顺带清理 |
| C. 未实装功能预留位 | 33 | 保留，标注归属战线 |
| D. 🔴 **被绕过的事务写入路径** | 18 | **不是删除候选，是待修复缺陷** |
| 合计 | 101 | |

**最重要的结论不是"哪些能删"，而是 D 桶暴露的一个未完成的修复。**

---

## ✅ D 桶：`process:saveTaskDataAtomic` —— **原结论已推翻，接口已删除（2026-07-19）**

> 🔴 **本节原判「事务保护被前端绕过、属没做完的修复、应把前端切过来」——经 2026-07-19 复核，该判断错误，且建议方向是反的。**
> 复核结论：**事务保护并不缺失**，接口已删除。原文保留在下方折叠区留档，供追溯判断是怎么错的。
>
> ### 复核事实
> 任务数据树（area→stage→unit→metric）在生产上只由两条路径物化，**两条都已在事务内**：
> | 路径 | 位置 | 事务 | 幂等 |
> |---|---|---|---|
> | 图谱子图导入 `process:importSubgraph`（渲染层 `importFromGraphSubgraph` 调用） | `src/main/ipc/process.ts` | ✅ `db.transaction()` | ✅ 复用已存在 area/stage，`unit_code` 撞码整节点跳过 |
> | 历史库稳态窗口回填 `fillTaskFromWindowStats` | `src/services/historian-import-service.ts` | ✅ `db.transaction()` | — |
>
> 编辑器的 `updateMetricValue(id, val)` 拿的是**已存在的行 id**，一次只改一行——**单行 UPDATE 本身即原子**，不存在「中途失败留半棵树」。原判把「建树」与「改值」混为一谈，才得出「缺事务保护」的结论。
>
> ### 为什么是删而不是接
> 被删实现的语义**劣于**在用路径：纯 INSERT 累加（重复调用重复建树，无幂等），且靠 `SELECT id … ORDER BY id DESC LIMIT 1` 反查刚插入的行，而生产路径用的是 `lastInsertRowid`。**把前端切过去等于用非幂等路换掉幂等路，是净倒退。**
>
> ### 已执行的删除
> `process-repository.ts` 方法（原址留说明注释）、`ipc/process.ts` handler、`preload.ts` 暴露、`scripts/ipc-handler-baseline.json` 条目、`test/p21-save-task-atomic.js` 整文件、`package.json` 的 `test:p21-save-task-atomic` 及 verify 链。三份 IPC 文档已 `npm run ipc:reference` 重生成（handler 602→601、preload 605→604、未消费入口 101→100）。
>
> ### 教训
> 「后端有实现 + 前端零调用」**不等于**「修了一半」。也可能是**同一需求有两份实现，前端选了更好的那份**。判定前必须先找到功能的真实生产路径,而不是从「这个接口没人用」直接推出「所以该用它」。
>
> ⚠ 若将来确需「整树批量写入」API，**请扩展 `importSubgraph` 的幂等逻辑，不要复活本方法**。

<details><summary>📁 原始结论留档（2026-07-18，已被推翻，勿据此行动）</summary>

### 原标题：事务保护被前端绕过

### 事实

1. `src/repositories/process-repository.ts:709` 存在 `saveTaskDataAtomic(taskId, payload)`，整树写入（raw_materials / device_areas / stages / units / metrics / stage_results / product_results），失败整体回滚（`:782` `[saveTaskDataAtomic] 事务失败已回滚`）。
2. `src/main/ipc/process.ts:74` 已注册 IPC，带 `ctx.assertTaskAccess(taskId)` P0 鉴权。
3. `src/main/preload.ts:82` 已暴露 `process.saveTaskDataAtomic`。
4. **渲染层零调用**（全仓 `grep saveTaskDataAtomic src/renderer/` 无结果）。
5. **零测试覆盖**（`test/` 无引用）。
6. 渲染层实际写入走逐值 `process.updateMetricValue` 等单条 UPDATE。

### 这不是"死代码"，是没做完的修复

`docs/deprecated/项目完整记忆-Cowork交接.md` 明确记载：

| 行 | 内容 |
|---|---|
| :211 | `2.8 \| saveTaskData 缺事务保护 \| process-repository.ts + main/index.ts \| 新增 saveTaskDataAtomic 方法 + IPC` |
| :332 | `数据录入完整性测试（**如发现 saveTaskDataAtomic 调用问题需修复前端**）` |

即：当年识别出「缺事务保护」，**后端半边修完了，前端切换那半边被留成待办，此后无人接续**。所以这个接口进「未消费」名单不是因为它多余，而是因为**它本该被用却一直没被接上**——按"无引用即可删"处理会把一个未完成的正确性修复当垃圾清掉，且事务保护缺口永久固化。

### 连带发现：历史库回填是 N 次独立事务且吞异常

`src/renderer/pages/page-task-data-editor.js:3461-3476`：

```js
for (var i = 0; i < metrics.length; i++) {
  ...
  try {
    await window.api.process.updateMetricValue(m.id, payload);
    filled++;
  } catch (e) { missed++; }        // ← 失败被吞，只计数
}
```

N 个字段 = N 次独立 IPC + N 个独立事务。中途失败不回滚已写入部分，且异常被 `catch` 吞成 `missed++`，与"历史库本来就没数据"的正常 miss **合并计数、无法区分**。用户看到的提示是「已回填 X 个（Y 个无对应时刻数据）」——写库失败会被伪装成"历史库没数据"。

### 建议

**独立立项，不要塞进 P2-1**（P2-1 是 IPC 表面治理，这是数据写入正确性）。建议动作：
1. 前端批量写入路径切到 `saveTaskDataAtomic`（回填循环是第一顺位）；
2. 补 `saveTaskDataAtomic` 的测试段（当前零覆盖，切过去前必须先有网）；
3. 回填循环区分「写库失败」与「历史库无数据」，前者不得静默计入 missed。

⚠ 切换前须确认 `saveTaskDataAtomic` 的 payload 结构与当前编辑器状态模型可对齐——它要的是整树 payload，编辑器现在是逐行状态，不是改个调用名那么简单。

</details>

其余 D 桶 17 条（`process.saveMetricValues` / `saveProcessStages` / `saveProcessUnits` / `saveProductResultValues` / `saveStageResultValues` / `saveDeviceAreas` / `listEvents` / `saveEvent` / `deleteEvent` / `listLagConfigs` / `saveLagConfig` / `updateLagConfig` / `deleteLagConfig` / `getHistoricalParamStats` / `listFieldTemplates` / `updateCatalogMetric` / `checkFieldDesensitization`）同属「批量写入/辅助查询已具备但前端未接」，性质同上，一并纳入该独立战线评估，**本轮不动**。

---

## A 桶：测试/门禁契约面（41 条）—— 保留

39 条被 `test/` 引用、1 条被 `scripts/ipc-contract-check.js` 引用（`auth:hasUsers`）、1 条为主进程内部调用（`task:delete`，见 `ipc-capabilities.ts:96` + `ipc-capability-guard.ts:10`）。

典型：`desensitization:*`（5 条，`v57-s2a-audit-access.js` 权限矩阵用）、`outbound:*`（4 条，`v57-s2b-phase8-access.js`）、`prompt:*`（8 条，`run-tests.js`）、`backup:create/verify`、`integrity:*`。

**这些是权限矩阵与故障注入测试的被测面**——渲染端不调用是正常的，测试正是要验证「即使绕过 UI 直接打 IPC 也拦得住」。**删除等于拆掉安全测试的靶子**，严禁清理。

## B 桶：被替代的单体读接口（9 条）—— 可保留

`graph.getNode` / `getEdge` / `getSubgraph` / `extractSubgraph`、`model.getConfig` / `getActiveConfig` / `getProvider`、`dict.getField`、`task.getByCode`。

渲染层一律走 `list*` 批量接口后在客户端过滤（实测：`api.graph.listNodes` 10 处、`listProcesses` 17 处；`api.model.listProviders` 8 处、`listConfigs` 2 处），单体 `get*` 因此闲置。

保留成本极低（各自几行），且单体查询在数据量增长后反而是更优路径。**建议保留**，若 P2-2 拆分 `process-graph`（6.3K 行）时改为按需单查，这些接口正好派上用场。

## C 桶：未实装功能预留位（33 条）—— 保留并标注归属

`scaleup.archiveProject` / `completeProject`、`sop.update`、`cycle.update`、`event.update`、`orchestrator.applyDecision`、`modelRegistry.generateCard` / `getCard` / `releaseGate` / `recordIndustrialValidation`、`fewShot.retrieve` / `validate`、`rag.distillRule`、`ml.reverseInfer` / `updateBbn`、`trace.impact` / `deleteEdge`、`diag.sessions`、`experiment.assign` / `listFeedbackCandidates`、`prop.lookup`、`labReport.parseFile`、`pack.exportDemoPack`、`local.clearHealthCache`、`update.getVersion`、`finetune.getProviderInfo`、`cdp.import` / `verify`、`econ.listLegacyFieldLinks` / `marginalImpactDistribution`、`dpo.listPairs`、`goldenBatch.isGolden`、`recommendation.getDetail` 等。

多数是 V5.x 各战线交付了后端、UI 侧只用了部分能力。`cdp.import` / `cdp.verify` 尤其注意：**CDP 是离线网关通道，本就设计为非渲染端调用**（外部系统/命令行导入），列在「未消费」是扫描口径使然，不是缺陷。

**处置**：保留。建议后续在 preload 里给这类接口加 `// 预留：<战线>` 注释，让下一轮扫描能自动归类，而不是每次重新人肉判断。

---

## 对「未消费 = 可删」这一直觉的纠正

101 条里，**真正意义上"多余"的一条都没有**：

- 41 条是测试靶子，删了安全测试失效；
- 33 条是预留位或非渲染端通道（CDP）；
- 9 条是可用而未用的更优路径；
- 18 条是**该用而没用**，其中 1 条还挂着一个未完成的事务保护修复。

所以 `ipc-contract-check.js` 把「暴露未消费」设为 report-only 是正确设计，**不应改为硬失败**。建议保持现状，本文档作为这 101 条的解释性存档，避免后来者反复重查。

---

## 后续动作登记

| 动作 | 归属 | 状态 |
|---|---|---|
| ~~`saveTaskDataAtomic` 前端接入~~ → **改为删除接口** | 复核推翻原判：事务保护本就不缺，实现劣于在用路径 | ✅ 2026-07-19 已删 |
| 回填循环区分「写库失败」/「历史库无数据」 | 原 D 桶第 3 项，与本接口无关 | ✅ 2026-07-19 已修（SHB-1~7） |
| preload 预留接口加 `// 预留：<战线>` 注释 | 可并入 P2-2 或随手做 | ⬜ |
| 本文档随 IPC 表面变化复核 | 下次 `ipc:contract` 数字变动时 | — |
