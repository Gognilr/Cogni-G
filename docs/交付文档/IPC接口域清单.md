# IPC 接口域清单（P2-1 步骤 B）

> 由 `scripts/ipc-reference-gen.js` 从源码自动生成，**请勿手改**；`npm run ipc:reference` 刷新。
> 本文档只读分析产出，不改任何 `src/` 业务代码、不删任何接口、不表示"可删除"结论——分类评审是独立的下一步任务。

- 生成时间：2026-09-24T07:35:07.205Z
- 活口径基线（与 `npm run ipc:contract` 一致）：renderer 617 methods / 976 calls；preload 617；handlers 751；backend-only exceptions 137；exposed without renderer 0

## 〇、对账：域清单行数 vs. 602 个 handler

域清单以 `preload 暴露的 channel ∪ handler 注册的 channel` 为行的并集，逐行标注返回轨/schema/token。

- 域清单总行数：**751**
- 其中能匹配到 handler 的行数：**751**（应等于 handler 总数 602：实测 751）
- 无法匹配到 handler 的行数：**0**（正常应为 0——若非 0，说明该 channel 只有 preload 暴露但没有注册 handler，这是 `ipc:contract` 的 `PRELOAD_WITHOUT_HANDLER` 错误项，理论上已被门禁挡住，不应出现在绿色基线里）
- 差额来源说明：域清单行数按 **channel** 去重（1 channel = 1 行），而不是按 preload **method** 计（因为存在 4 个 channel-alias 例外——report:exportPdf、report:exportDoc、graph:listAll——两个 method 共享同一个 handler，method 数会比 channel 数多；handler 数与 channel 数天然一一对应，故对账以 handler 数 602 为准）。

## 一、新旧双轨与 schema/Capability Token 分布统计

| 维度 | 数量 | 占比（/handlers=602）|
|---|---|---|
| 返回轨 = `ipc_result`（新轨，走 ipcOk/ipcErr/executePolicy） | 566 | 75.4% |
| 返回轨 = `raw_or_unknown`（旧轨，裸返回/未识别） | 185 | 24.6% |
| 返回轨 = `no_handler`（preload 暴露但无对应 handler，见下方对账） | 0 | — |
| 有 schema（handler 体内调用 `parseIpcInput(`） | 214 | 28.5% |
| 判定需要 Capability Token | 69 | 9.2% |

> **schema 判定方法论**：handler 回调体内直接调用 `parseIpcInput(` 记为有 schema；或 handler 使用 `executePolicy(...)` 包装（`src/main/ipc-policy.ts` 内 `executePolicy` 总是先调用 `parseIpcInput` 校验入参，只是该字面量不出现在调用方文本里）也记为有 schema。除此之外的直接 `zod`/`.safeParse(` 用法未纳入统计（当前仅 2 个非 executePolicy 文件直接使用 zod，占比极小）。
>
> **Token 判定方法论**（三种证据来源，命中任一即判定"需要"，详见每行 `token_evidence` 列）：
> 1. handler 体内直接调用 `consumeCapabilityOrErr(token, 'op', …)` 或 `capabilityManager.verify/consume(token, 'op'` ——记录被消费的 op；
> 2. channel 在 `src/main/ipc-capabilities.ts` 的 `IPC_POLICIES` 表中声明了 `capabilityOp`（`executePolicy` 场景，声明式）；
> 3. channel 字面量本身就是 `HIGH_RISK_OPS` 中的一个 op（少数高危 op 直接以 channel 名注册，如 `task:delete`）。
> 这是启发式判定（正则扫描 + 静态映射），非类型级证明；个别间接封装（如二级函数内部消费 token）可能漏判，域清单表逐行给出 `token_evidence`，供人工复核。

## 二、按业务域的接口清单

列说明：**域** / **channel** / **preload 方法** / **渲染端消费方**（file:line，可多个/无）/ **返回轨**（`ipc_result`=新轨，`raw_or_unknown`=旧轨，`no_handler`=无对应 handler）/ **schema**（是否过 `parseIpcInput`）/ **Token**（是否需 Capability Token，见证据列）。

### `accessScope`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `accessScope:grant` | `accessScope.grant` | src/renderer/pages/page-settings.js:1755 | ipc_result | ✓ | — | — |
| `accessScope:listDictionary` | `accessScope.listDictionary` | src/renderer/pages/page-settings.js:1549 | ipc_result | ✓ | — | — |
| `accessScope:listForUser` | `accessScope.listForUser` | src/renderer/pages/page-settings.js:1548 | ipc_result | ✓ | — | — |
| `accessScope:revoke` | `accessScope.revoke` | src/renderer/pages/page-settings.js:1762 | ipc_result | ✓ | — | — |

### `app`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `app:getDisplayVersion` | `app.getDisplayVersion` | src/renderer/app.js:2532<br>src/renderer/pages/page-settings.js:960 | ipc_result | ✓ | — | — |
| `app:relaunch` | `app.relaunch` | src/renderer/pages/ml-build-capsule.js:287 | ipc_result | — | — | — |

### `attention`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `attention:bulkAck` | `attention.bulkAck` | src/renderer/pages/page-attention-center.js:247<br>src/renderer/pages/page-attention-center.js:291 | ipc_result | ✓ | — | — |
| `attention:getOutstanding` | `attention.getOutstanding` | src/renderer/app.js:1947<br>src/renderer/pages/page-attention-center.js:27<br>src/renderer/pages/page-attention-center.js:90 | ipc_result | — | — | — |
| `attention:setAck` | `attention.setAck` | src/renderer/pages/page-attention-center.js:276<br>src/renderer/pages/page-attention-center.js:314 | ipc_result | — | — | — |

### `audit`（27 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `audit:activateTemplateForTaskType` | `audit.activateTemplateForTaskType` | src/renderer/pages/page-audit-center.js:1619<br>src/renderer/pages/page-audit-center.js:1662<br>src/renderer/pages/page-audit-center.js:1700 | raw_or_unknown | — | — | — |
| `audit:complianceReportHtml` | `audit.complianceReportHtml` | src/renderer/pages/audit-compliance.js:104 | ipc_result | — | — | — |
| `audit:complianceStats` | `audit.complianceStats` | src/renderer/pages/audit-compliance.js:87 | ipc_result | — | — | — |
| `audit:computeKAnonymity` | `audit.computeKAnonymity` | src/renderer/pages/page-audit-center.js:1336<br>src/renderer/pages/page-task-center.js:706<br>src/renderer/pages/page-task-center.js:2245 | raw_or_unknown | — | — | — |
| `audit:computeReidentificationRisk` | `audit.computeReidentificationRisk` | src/renderer/pages/page-audit-center.js:1372 | raw_or_unknown | — | — | — |
| `audit:createDesensitizationRule` | `audit.createDesensitizationRule` | src/renderer/pages/page-audit-center.js:1919 | ipc_result | — | — | — |
| `audit:createStrategyTemplate` | `audit.createStrategyTemplate` | src/renderer/pages/page-audit-center.js:1959 | ipc_result | — | — | — |
| `audit:deactivateTemplateForTaskType` | `audit.deactivateTemplateForTaskType` | src/renderer/pages/page-audit-center.js:1626<br>src/renderer/pages/page-audit-center.js:1712 | raw_or_unknown | — | — | — |
| `audit:deleteDesensitizationRule` | `audit.deleteDesensitizationRule` | src/renderer/pages/page-audit-center.js:1130 | ipc_result | — | ✓ | consume(audit:deleteDesensitizationRule); high_risk_op(channel-as-op) |
| `audit:exportPdf` | `audit.exportPdf` | src/renderer/pages/page-task-center.js:956 | raw_or_unknown | — | — | — |
| `audit:getActiveTemplateForTaskType` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `audit:getDpBudget` | `audit.getDpBudget` | src/renderer/pages/page-audit-center.js:1404<br>src/renderer/pages/page-context-view.js:104<br>src/renderer/pages/page-dashboard.js:991 | raw_or_unknown | — | — | — |
| `audit:getExternalCallAuditDetail` | `audit.getExternalCallAuditDetail` | src/renderer/pages/page-audit-center.js:1283 | raw_or_unknown | — | — | — |
| `audit:listAuditLogs` | `audit.listAuditLogs` | src/renderer/pages/page-audit-center.js:170 | raw_or_unknown | — | — | — |
| `audit:listAuditLogsByTask` | `audit.listAuditLogsByTask` | src/renderer/pages/page-decision-center.js:618<br>src/renderer/pages/page-task-center.js:707<br>src/renderer/pages/page-task-center.js:1922<br>src/renderer/pages/page-task-center.js:2247<br>src/renderer/pages/page-task-data-editor.js:558 | raw_or_unknown | — | — | — |
| `audit:listDecisionSnapshots` | `audit.listDecisionSnapshots` | src/renderer/pages/page-decision-center.js:609<br>src/renderer/pages/page-task-center.js:919<br>src/renderer/pages/page-task-center.js:2246 | raw_or_unknown | — | — | — |
| `audit:listDesensitizationRules` | `audit.listDesensitizationRules` | src/renderer/pages/page-audit-center.js:133<br>src/renderer/pages/page-audit-center.js:1926 | raw_or_unknown | — | — | — |
| `audit:listExternalCallAudits` | `audit.listExternalCallAudits` | src/renderer/pages/page-audit-center.js:168 | raw_or_unknown | — | — | — |
| `audit:listStrategyTemplates` | `audit.listStrategyTemplates` | src/renderer/pages/page-audit-center.js:134<br>src/renderer/pages/page-audit-center.js:1635<br>src/renderer/pages/page-audit-center.js:1925 | raw_or_unknown | — | — | — |
| `audit:listTaskFieldMappings` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `audit:listTemplateActivations` | `audit.listTemplateActivations` | src/renderer/pages/page-audit-center.js:137 | raw_or_unknown | — | — | — |
| `audit:resetDpBudgetToday` | `audit.resetDpBudgetToday` | src/renderer/pages/page-audit-center.js:1444 | ipc_result | — | — | — |
| `audit:setDpBudgetLimit` | `audit.setDpBudgetLimit` | src/renderer/pages/page-audit-center.js:1435 | ipc_result | — | — | — |
| `audit:updateDesensitizationRule` | `audit.updateDesensitizationRule` | src/renderer/pages/page-audit-center.js:1115<br>src/renderer/pages/page-audit-center.js:1845 | ipc_result | — | — | — |
| `audit:updateStrategyTemplate` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `audit:upsertRuleForField` | `audit.upsertRuleForField` | src/renderer/pages/page-task-center.js:1670 | ipc_result | — | — | — |
| `audit:verifyChain` | `audit.verifyChain` | src/renderer/pages/page-audit-center.js:1305 | ipc_result | — | — | — |

### `auth`（14 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `auth:changeOwnPassword` | `auth.changeOwnPassword` | src/renderer/app.js:3337 | ipc_result | — | — | — |
| `auth:createInitialAdmin` | `auth.createInitialAdmin` | src/renderer/app.js:2471 | ipc_result | — | — | — |
| `auth:createUser` | `auth.createUser` | src/renderer/pages/page-settings.js:1515 | ipc_result | — | — | — |
| `auth:getCurrentUser` | `auth.getCurrentUser` | src/renderer/app.js:2819 | ipc_result | — | — | — |
| `auth:hasUsers` | `auth.hasUsers` | src/renderer/app.js:2306 | raw_or_unknown | — | — | — |
| `auth:isStepUpRequired` | `auth.isStepUpRequired` | src/renderer/app.js:1172 | ipc_result | ✓ | — | — |
| `auth:listUsers` | `auth.listUsers` | src/renderer/pages/page-settings.js:1441 | ipc_result | — | — | — |
| `auth:lock` | `auth.lock` | src/renderer/app.js:2380 | raw_or_unknown | — | — | — |
| `auth:login` | `auth.login` | src/renderer/app.js:2479 | ipc_result | — | — | — |
| `auth:requestCapability` | `auth.requestCapability` | src/renderer/app.js:1174<br>src/renderer/app.js:1198 | ipc_result | — | — | — |
| `auth:resetPassword` | `auth.resetPassword` | src/renderer/pages/page-settings.js:1531 | ipc_result | — | — | — |
| `auth:setUserActive` | `auth.setUserActive` | src/renderer/pages/page-settings.js:1775<br>src/renderer/pages/page-settings.js:1781 | ipc_result | — | — | — |
| `auth:updateUser` | `auth.updateUser` | src/renderer/pages/page-settings.js:1769 | ipc_result | — | — | — |
| `auth:verifyPassword` | `auth.verifyPassword` | src/renderer/app.js:1712 | raw_or_unknown | — | — | — |

### `backup`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `backup:create` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | ✓ | consume(backup:create); policy(backup:create); high_risk_op(channel-as-op) |
| `backup:createWithStored` | `backup.createWithStored` | src/renderer/pages/page-backup.js:658 | ipc_result | — | ✓ | consume(backup:createWithStored); policy(backup:createWithStored); high_risk_op(channel-as-op) |
| `backup:getArchiveStatus` | `backup.getArchiveStatus` | src/renderer/pages/page-settings.js:865 | raw_or_unknown | — | — | — |
| `backup:hasPassword` | `backup.hasPassword` | src/renderer/pages/page-backup.js:23 | raw_or_unknown | — | — | — |
| `backup:listHistory` | `backup.listHistory` | src/renderer/pages/page-backup.js:564 | raw_or_unknown | — | — | — |
| `backup:restore` | `backup.restore` | src/renderer/pages/page-backup.js:687 | ipc_result | — | ✓ | consume(backup:restore); policy(backup:restore); high_risk_op(channel-as-op) |
| `backup:setPassword` | `backup.setPassword` | src/renderer/pages/page-backup.js:609 | ipc_result | — | ✓ | consume(backup:setPassword); policy(backup:setPassword); high_risk_op(channel-as-op) |
| `backup:verify` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |

### `batchAlignment`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `batchAlignment:listTaskReviews` | `batchAlignment.listTaskReviews` | src/renderer/pages/page-data-gateway.js:667 | ipc_result | ✓ | — | — |
| `batchAlignment:suggest` | `batchAlignment.suggest` | src/renderer/pages/page-data-gateway.js:642 | ipc_result | ✓ | — | — |

### `batchAssembly`（5 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `batchAssembly:confirm` | `batchAssembly.confirm` | src/renderer/pages/data-gateway/pipeline-batch-assembly.js:694 | ipc_result | ✓ | — | — |
| `batchAssembly:createDraft` | `batchAssembly.createDraft` | src/renderer/pages/data-gateway/pipeline-batch-assembly.js:103 | ipc_result | ✓ | — | — |
| `batchAssembly:listCandidates` | `batchAssembly.listCandidates` | src/renderer/pages/data-gateway/pipeline-batch-assembly.js:157 | ipc_result | ✓ | — | — |
| `batchAssembly:preflightConfirm` | `batchAssembly.preflightConfirm` | src/renderer/pages/data-gateway/pipeline-batch-assembly.js:139<br>src/renderer/pages/data-gateway/pipeline-batch-assembly.js:523 | ipc_result | ✓ | — | — |
| `batchAssembly:updateDraft` | `batchAssembly.updateDraft` | src/renderer/pages/data-gateway/pipeline-batch-assembly.js:543<br>src/renderer/pages/data-gateway/pipeline-batch-assembly.js:562<br>src/renderer/pages/data-gateway/pipeline-batch-assembly.js:587<br>src/renderer/pages/data-gateway/pipeline-batch-assembly.js:611<br>src/renderer/pages/data-gateway/pipeline-batch-assembly.js:633 | ipc_result | ✓ | — | — |

### `batchLineage`（6 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `batchLineage:bindQualityEvents` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `batchLineage:card` | `batchLineage.card` | src/renderer/pages/data-gateway/pipeline-batch-assembly.js:134<br>src/renderer/pages/data-gateway/pipeline-batch-list.js:243 | ipc_result | ✓ | — | — |
| `batchLineage:confirm` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `batchLineage:list` | `batchLineage.list` | src/renderer/pages/data-gateway/pipeline-batch-list.js:102<br>src/renderer/pages/data-gateway/pipeline-shell.js:102<br>src/renderer/pages/page-ml-monitor.js:4969<br>src/renderer/pages/page-settings.js:1605<br>src/renderer/pages/page-task-center.js:316 | ipc_result | ✓ | — | — |
| `batchLineage:listAssignableUsers` | `batchLineage.listAssignableUsers` | src/renderer/pages/data-gateway/pipeline-batch-list.js:340<br>src/renderer/pages/page-process-graph.js:1204<br>src/renderer/pages/page-task-center.js:293<br>src/renderer/pages/page-task-center.js:394 | ipc_result | ✓ | — | — |
| `batchLineage:resolveQualityEvents` | `batchLineage.resolveQualityEvents` | src/renderer/pages/data-gateway/pipeline-batch-assembly.js:672 | ipc_result | ✓ | — | — |

### `blueprint`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `blueprint:cancelDxfImport` | `blueprint.cancelDxfImport` | src/renderer/pages/page-process-graph.js:3514 | ipc_result | ✓ | — | — |
| `blueprint:commitDxfImport` | `blueprint.commitDxfImport` | src/renderer/pages/page-process-graph.js:3581 | ipc_result | ✓ | — | — |
| `blueprint:parseDxf` | `blueprint.parseDxf` | src/renderer/pages/page-process-graph.js:3358 | ipc_result | ✓ | — | — |
| `blueprint:pickDxfFile` | `blueprint.pickDxfFile` | src/renderer/pages/page-process-graph.js:3344 | ipc_result | ✓ | — | — |

### `causalAttribution`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `causalAttribution:attribute` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | ✓ | consume(causal.attribution.run) |
| `causalAttribution:list` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |

### `cdp`（5 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `cdp:export` | `cdp.export` | src/renderer/pages/page-task-center.js:1816 | raw_or_unknown | — | ✓ | consume(cdp:export); high_risk_op(channel-as-op) |
| `cdp:import` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `cdp:listExports` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `cdp:pickResultFile` | `cdp.pickResultFile` | src/renderer/pages/page-task-center.js:2111 | raw_or_unknown | — | — | — |
| `cdp:verify` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |

### `collab`（5 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `collab:commitImport` | `collab.commitImport` | src/renderer/pages/page-backup.js:431 | ipc_result | — | ✓ | consume(collab.import) |
| `collab:export` | `collab.export` | src/renderer/pages/page-backup.js:258 | ipc_result | — | ✓ | consume(collab.import) |
| `collab:log` | `collab.log` | src/renderer/pages/page-backup.js:451 | ipc_result | — | — | — |
| `collab:parse` | `collab.parse` | src/renderer/pages/page-backup.js:279 | ipc_result | — | — | — |
| `collab:preview` | `collab.preview` | src/renderer/pages/page-backup.js:296 | ipc_result | — | — | — |

### `configChangeSet`（12 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `configChangeSet:addItem` | `configChangeSet.addItem` | src/renderer/pages/page-config-changeset.js:319 | ipc_result | ✓ | — | — |
| `configChangeSet:apply` | `configChangeSet.apply` | src/renderer/pages/page-config-changeset.js:342 | ipc_result | ✓ | ✓ | policy(config.changeset.apply) |
| `configChangeSet:approve` | `configChangeSet.approve` | src/renderer/pages/page-config-changeset.js:332 | ipc_result | ✓ | ✓ | policy(config.changeset.approve) |
| `configChangeSet:cancel` | `configChangeSet.cancel` | src/renderer/pages/page-config-changeset.js:344 | ipc_result | ✓ | — | — |
| `configChangeSet:cloneAsDraft` | `configChangeSet.cloneAsDraft` | src/renderer/pages/page-config-changeset.js:345 | ipc_result | ✓ | — | — |
| `configChangeSet:createDraft` | `configChangeSet.createDraft` | src/renderer/pages/page-config-changeset.js:309 | ipc_result | ✓ | — | — |
| `configChangeSet:get` | `configChangeSet.get` | src/renderer/pages/page-config-changeset.js:129 | ipc_result | ✓ | — | — |
| `configChangeSet:list` | `configChangeSet.list` | src/renderer/pages/page-config-changeset.js:45 | ipc_result | ✓ | — | — |
| `configChangeSet:previewImpact` | `configChangeSet.previewImpact` | src/renderer/pages/page-config-changeset.js:323 | ipc_result | ✓ | — | — |
| `configChangeSet:reject` | `configChangeSet.reject` | src/renderer/pages/page-config-changeset.js:337 | ipc_result | ✓ | ✓ | policy(config.changeset.reject) |
| `configChangeSet:removeItem` | `configChangeSet.removeItem` | src/renderer/pages/page-config-changeset.js:322 | ipc_result | ✓ | — | — |
| `configChangeSet:submit` | `configChangeSet.submit` | src/renderer/pages/page-config-changeset.js:327 | ipc_result | ✓ | ✓ | policy(config.changeset.submit) |

### `context`（1 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `context:build` | `context.build` | src/renderer/pages/page-context-view.js:41 | raw_or_unknown | — | — | — |

### `corpus`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `corpus:exportDPO` | `corpus.exportDPO` | src/renderer/pages/page-audit-center.js:2365 | ipc_result | — | — | — |
| `corpus:exportSFT` | `corpus.exportSFT` | src/renderer/pages/page-audit-center.js:2351 | ipc_result | — | — | — |
| `corpus:flywheelStats` | `corpus.flywheelStats` | src/renderer/pages/page-audit-center.js:1971 | ipc_result | — | — | — |
| `corpus:getStats` | `corpus.getStats` | src/renderer/pages/page-audit-center.js:2051<br>src/renderer/pages/page-dashboard.js:1015<br>src/renderer/pages/page-ml-monitor.js:3698 | ipc_result | — | — | — |
| `corpus:list` | `corpus.list` | src/renderer/pages/page-audit-center.js:2089 | ipc_result | — | — | — |
| `corpus:recalcQualityScores` | `corpus.recalcQualityScores` | src/renderer/pages/page-audit-center.js:2182 | ipc_result | — | — | — |
| `corpus:updatePreference` | `corpus.updatePreference` | src/renderer/pages/page-audit-center.js:2327 | ipc_result | — | — | — |
| `corpus:validate` | `corpus.validate` | src/renderer/pages/page-audit-center.js:2209 | ipc_result | — | — | — |

### `cycle`（11 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `cycle:delete` | `cycle.delete` | src/renderer/pages/page-process-graph.js:4276 | ipc_result | — | — | — |
| `cycle:end` | `cycle.end` | src/renderer/pages/page-process-graph.js:4257 | ipc_result | — | — | — |
| `cycle:getContext` | `cycle.getContext` | src/renderer/pages/page-task-data-editor.js:207 | ipc_result | — | — | — |
| `cycle:getTimeCoordinate` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `cycle:list` | `cycle.list` | src/renderer/pages/page-process-graph.js:4051 | ipc_result | — | — | — |
| `cycle:listInProgress` | `cycle.listInProgress` | src/renderer/pages/page-task-center.js:416<br>src/renderer/pages/page-task-data-editor.js:214<br>src/renderer/pages/page-task-data-editor.js:387 | ipc_result | — | — | — |
| `cycle:listTypes` | `cycle.listTypes` | src/renderer/pages/page-process-graph.js:4192 | ipc_result | — | — | — |
| `cycle:recordHealthEvidence` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `cycle:resetHealthBaseline` | `cycle.resetHealthBaseline` | src/renderer/pages/page-process-graph.js:4326 | ipc_result | — | — | — |
| `cycle:start` | `cycle.start` | src/renderer/pages/page-process-graph.js:4236 | ipc_result | — | — | — |
| `cycle:update` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `dashboard`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `dashboard:getCapabilityProgress` | `dashboard.getCapabilityProgress` | src/renderer/pages/page-dashboard.js:1038 | ipc_result | — | — | — |
| `dashboard:sceneSummary` | `dashboard.sceneSummary` | src/renderer/pages/page-dashboard.js:131<br>src/renderer/pages/page-dashboard.js:149<br>src/renderer/pages/page-economics-center.js:367 | ipc_result | — | — | — |

### `dataLocation`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `dataLocation:browse` | `dataLocation.browse` | src/renderer/pages/page-settings.js:917 | ipc_result | ✓ | — | — |
| `dataLocation:change` | `dataLocation.change` | src/renderer/pages/page-settings.js:934 | ipc_result | ✓ | — | — |
| `dataLocation:getStatus` | `dataLocation.getStatus` | src/renderer/pages/page-settings.js:806 | ipc_result | ✓ | — | — |
| `dataLocation:resetToDefault` | `dataLocation.resetToDefault` | src/renderer/pages/page-settings.js:948 | ipc_result | ✓ | — | — |

### `dataQuality`（6 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `dataQuality:admission` | `dataQuality.admission` | src/renderer/pages/page-data-gateway.js:3144 | ipc_result | ✓ | — | — |
| `dataQuality:approveTraining` | `dataQuality.approveTraining` | src/renderer/pages/page-data-gateway.js:3400 | ipc_result | ✓ | ✓ | consume(training.admission.approve) |
| `dataQuality:candidates` | `dataQuality.candidates` | src/renderer/pages/page-data-gateway.js:3138 | ipc_result | ✓ | — | — |
| `dataQuality:dashboard` | `dataQuality.dashboard` | src/renderer/pages/page-data-gateway.js:666<br>src/renderer/pages/page-data-gateway.js:3134 | ipc_result | ✓ | — | — |
| `dataQuality:listEvents` | `dataQuality.listEvents` | src/renderer/pages/page-data-gateway.js:3415 | ipc_result | ✓ | — | — |
| `dataQuality:resolveEvents` | `dataQuality.resolveEvents` | src/renderer/pages/page-data-gateway.js:3475 | ipc_result | ✓ | ✓ | consume(data.quality.event.resolve) |

### `decisionPipeline`（5 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `decisionPipeline:cancel` | `decisionPipeline.cancel` | src/renderer/pages/page-decision-center.js:583 | ipc_result | ✓ | — | — |
| `decisionPipeline:get` | `decisionPipeline.get` | src/renderer/pages/page-decision-center.js:582 | ipc_result | ✓ | — | — |
| `decisionPipeline:options` | `decisionPipeline.options` | src/renderer/pages/page-decision-center.js:615 | ipc_result | ✓ | — | — |
| `decisionPipeline:retry` | `decisionPipeline.retry` | src/renderer/pages/page-decision-center.js:584 | ipc_result | ✓ | — | — |
| `decisionPipeline:start` | `decisionPipeline.start` | src/renderer/pages/page-decision-center.js:563 | ipc_result | ✓ | — | — |

### `demo`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `demo:clear` | `demo.clear` | src/renderer/pages/page-settings.js:599 | ipc_result | — | — | — |
| `demo:install` | `demo.install` | src/renderer/pages/onboarding-wizard.js:313 | ipc_result | — | — | — |
| `demo:status` | `demo.status` | src/renderer/pages/onboarding-wizard.js:146<br>src/renderer/pages/onboarding-wizard.js:322<br>src/renderer/pages/page-economics-center.js:368<br>src/renderer/pages/page-settings.js:585 | ipc_result | — | — | — |

### `desensitization`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `desensitization:confirmOutboundFields` | `desensitization.confirmOutboundFields` | src/renderer/pages/page-context-view.js:207 | raw_or_unknown | — | — | — |
| `desensitization:getMappings` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `desensitization:pipelineProcess` | `desensitization.pipelineProcess` | src/renderer/pages/page-context-view.js:43 | raw_or_unknown | — | — | — |
| `desensitization:pipelineRestore` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `desensitization:preview` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `desensitization:previewFull` | `desensitization.previewFull` | src/renderer/pages/page-context-view.js:103<br>src/renderer/pages/page-context-view.js:202<br>src/renderer/pages/page-task-center.js:1368 | raw_or_unknown | — | — | — |
| `desensitization:process` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `desensitization:restore` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | ✓ | consume(desensitization:restore); high_risk_op(channel-as-op) |

### `diag`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `diag:alignmentSuggestions` | `diag.alignmentSuggestions` | src/renderer/pages/ml-monitor/diagnosis-tab.js:89 | ipc_result | — | — | — |
| `diag:run` | `diag.run` | src/renderer/pages/ml-monitor/diagnosis-tab.js:161 | ipc_result | — | — | — |
| `diag:sessions` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `diag:symptoms` | `diag.symptoms` | src/renderer/pages/ml-monitor/diagnosis-tab.js:37 | ipc_result | — | — | — |

### `dict`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `dict:deleteField` | `dict.deleteField` | src/renderer/pages/page-process-graph.js:6791 | ipc_result | — | — | — |
| `dict:getField` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `dict:listFields` | `dict.listFields` | src/renderer/app.js:872<br>src/renderer/format-quantity.js:88<br>src/renderer/pages/data-gateway/source-onboarding-studio.js:138<br>src/renderer/pages/page-audit-center.js:648<br>src/renderer/pages/page-audit-center.js:837<br>src/renderer/pages/page-config-changeset.js:93<br>…共 31 处 | ipc_result | — | — | — |
| `dict:upsertField` | `dict.upsertField` | src/renderer/pages/page-process-graph.js:6727 | ipc_result | — | — | — |

### `dpo`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `dpo:judgeAndStore` | `dpo.judgeAndStore` | src/renderer/pages/page-decision-center.js:2208 | ipc_result | — | — | — |
| `dpo:listPairs` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `econ`（47 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `econ:activateBook` | `econ.activateBook` | src/renderer/pages/onboarding-wizard.js:331<br>src/renderer/pages/page-economics-center.js:584<br>src/renderer/pages/page-economics-center.js:1862 | ipc_result | — | — | — |
| `econ:approveConversionFormula` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | ✓ | consume(econ.formula.approve) |
| `econ:breakEvenPurchasePrice` | `econ.breakEvenPurchasePrice` | src/renderer/pages/page-economics-center.js:759 | ipc_result | ✓ | — | — |
| `econ:calcTask` | `econ.calcTask` | src/renderer/pages/page-case-review.js:374<br>src/renderer/pages/page-economics-center.js:366<br>src/renderer/pages/page-economics-center.js:784<br>src/renderer/pages/page-economics-center.js:998 | ipc_result | — | — | — |
| `econ:carbonTask` | `econ.carbonTask` | src/renderer/pages/page-economics-center.js:835 | ipc_result | — | — | — |
| `econ:createBatchRun` | `econ.createBatchRun` | src/renderer/pages/page-economics-center.js:747 | ipc_result | ✓ | — | — |
| `econ:deleteAlternative` | `econ.deleteAlternative` | src/renderer/pages/page-economics-center.js:1700 | ipc_result | — | — | — |
| `econ:deleteBook` | `econ.deleteBook` | src/renderer/pages/page-economics-center.js:1878 | ipc_result | — | — | — |
| `econ:deleteCarbonFactor` | `econ.deleteCarbonFactor` | src/renderer/pages/page-economics-center.js:973 | ipc_result | — | — | — |
| `econ:deleteFieldLink` | `econ.deleteFieldLink` | src/renderer/pages/page-economics-center.js:2154 | ipc_result | — | — | — |
| `econ:deleteItem` | `econ.deleteItem` | src/renderer/pages/page-economics-center.js:2084 | ipc_result | — | — | — |
| `econ:deletePrice` | `econ.deletePrice` | src/renderer/pages/page-economics-center.js:1935 | ipc_result | — | — | — |
| `econ:deriveCoefficients` | `econ.deriveCoefficients` | src/renderer/pages/page-process-graph.js:6866 | ipc_result | — | — | — |
| `econ:energyByArea` | `econ.energyByArea` | src/renderer/pages/page-economics-center.js:785 | ipc_result | — | — | — |
| `econ:equipmentLoss` | `econ.equipmentLoss` | src/renderer/pages/page-case-review.js:572<br>src/renderer/pages/page-dashboard.js:372<br>src/renderer/pages/page-ml-monitor.js:527 | ipc_result | — | — | — |
| `econ:equipmentLossNode` | `econ.equipmentLossNode` | src/renderer/pages/page-process-graph.js:1854 | ipc_result | — | — | — |
| `econ:evaluateAlternative` | `econ.evaluateAlternative` | src/renderer/pages/page-economics-center.js:1435<br>src/renderer/pages/page-economics-center.js:1519 | ipc_result | — | — | — |
| `econ:evaluateConversionFormula` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `econ:getBatchRunTrace` | `econ.getBatchRunTrace` | src/renderer/pages/page-economics-center.js:716 | ipc_result | ✓ | — | — |
| `econ:goldenEconRows` | `econ.goldenEconRows` | src/renderer/pages/page-case-review.js:178 | ipc_result | — | — | — |
| `econ:listAlternatives` | `econ.listAlternatives` | src/renderer/pages/page-economics-center.js:1375<br>src/renderer/pages/page-economics-center.js:1508<br>src/renderer/pages/page-economics-center.js:1619 | ipc_result | — | — | — |
| `econ:listBatchRuns` | `econ.listBatchRuns` | src/renderer/pages/page-economics-center.js:697 | ipc_result | ✓ | — | — |
| `econ:listBooks` | `econ.listBooks` | src/renderer/pages/page-case-review.js:180<br>src/renderer/pages/page-economics-center.js:369<br>src/renderer/pages/page-economics-center.js:1716<br>src/renderer/pages/page-economics-center.js:1823<br>src/renderer/pages/page-scaleup-center.js:1676 | ipc_result | — | — | — |
| `econ:listCarbonFactors` | `econ.listCarbonFactors` | src/renderer/pages/page-economics-center.js:836<br>src/renderer/pages/page-economics-center.js:920 | ipc_result | — | — | — |
| `econ:listFieldLinks` | `econ.listFieldLinks` | src/renderer/pages/page-economics-center.js:1952 | ipc_result | — | — | — |
| `econ:listItems` | `econ.listItems` | src/renderer/pages/page-economics-center.js:1363<br>src/renderer/pages/page-economics-center.js:1618<br>src/renderer/pages/page-economics-center.js:1890<br>src/renderer/pages/page-economics-center.js:1951<br>src/renderer/pages/page-economics-center.js:2027<br>src/renderer/pages/page-economics-center.js:2094 | ipc_result | — | — | — |
| `econ:listLegacyFieldLinks` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `econ:listPrices` | `econ.listPrices` | src/renderer/pages/page-economics-center.js:1778 | ipc_result | — | — | — |
| `econ:listResultLayers` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `econ:listSnapshots` | `econ.listSnapshots` | src/renderer/pages/page-economics-center.js:415 | ipc_result | — | — | — |
| `econ:marginalImpact` | `econ.marginalImpact` | src/renderer/pages/page-decision-center.js:649 | ipc_result | — | — | — |
| `econ:marginalImpactDistribution` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `econ:optimizeSubmit` | `econ.optimizeSubmit` | src/renderer/pages/page-economics-center.js:621<br>src/renderer/pages/page-ml-monitor.js:2526 | ipc_result | — | — | — |
| `econ:quickSetup` | `econ.quickSetup` | src/renderer/pages/page-economics-center.js:574 | ipc_result | — | — | — |
| `econ:recordResultLayer` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `econ:registerConversionFormula` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `econ:replayWhatif` | `econ.replayWhatif` | src/renderer/pages/page-economics-center.js:1270 | ipc_result | — | — | — |
| `econ:saveWhatif` | `econ.saveWhatif` | src/renderer/pages/page-economics-center.js:1258 | ipc_result | — | — | — |
| `econ:snapshot` | `econ.snapshot` | src/renderer/pages/page-economics-center.js:603 | ipc_result | — | — | — |
| `econ:upsertAlternative` | `econ.upsertAlternative` | src/renderer/pages/page-economics-center.js:1681 | ipc_result | — | — | — |
| `econ:upsertBook` | `econ.upsertBook` | src/renderer/pages/page-economics-center.js:1852 | ipc_result | — | — | — |
| `econ:upsertCarbonFactor` | `econ.upsertCarbonFactor` | src/renderer/pages/page-economics-center.js:957 | ipc_result | — | — | — |
| `econ:upsertFieldLink` | `econ.upsertFieldLink` | src/renderer/pages/page-economics-center.js:2137 | ipc_result | — | — | — |
| `econ:upsertItem` | `econ.upsertItem` | src/renderer/pages/page-economics-center.js:2068 | ipc_result | — | — | — |
| `econ:upsertPrice` | `econ.upsertPrice` | src/renderer/pages/page-economics-center.js:1922 | ipc_result | — | — | — |
| `econ:whatif` | `econ.whatif` | src/renderer/pages/page-economics-center.js:1108 | ipc_result | — | — | — |
| `econ:whatifFields` | `econ.whatifFields` | src/renderer/pages/page-economics-center.js:997 | ipc_result | — | — | — |

### `economics`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `economics:delete` | `economics.delete` | src/renderer/pages/page-process-graph.js:6737 | ipc_result | — | — | — |
| `economics:list` | `economics.list` | src/renderer/pages/page-decision-center.js:607<br>src/renderer/pages/page-process-graph.js:6322 | ipc_result | — | — | — |
| `economics:upsert` | `economics.upsert` | src/renderer/pages/page-process-graph.js:6735 | ipc_result | — | — | — |

### `event`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `event:create` | `event.create` | src/renderer/pages/page-process-graph.js:7012<br>src/renderer/pages/page-task-data-editor.js:2461<br>src/renderer/pages/page-task-data-editor.js:4404 | ipc_result | — | — | — |
| `event:delete` | `event.delete` | src/renderer/pages/page-process-graph.js:7044<br>src/renderer/pages/page-task-data-editor.js:2491 | ipc_result | — | — | — |
| `event:list` | `event.list` | src/renderer/pages/page-process-graph.js:6916<br>src/renderer/pages/page-task-data-editor.js:2343 | ipc_result | — | — | — |
| `event:update` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `fewShot`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `fewShot:retrieve` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `fewShot:validate` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `field`（10 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `field:batchSet` | `field.batchSet` | src/renderer/pages/page-audit-center.js:937 | ipc_result | — | — | — |
| `field:deleteClassification` | `field.deleteClassification` | src/renderer/pages/page-audit-center.js:741 | ipc_result | — | — | — |
| `field:exportSafetyTemplate` | `field.exportSafetyTemplate` | src/renderer/pages/page-audit-center.js:791 | ipc_result | — | — | — |
| `field:getByCode` | `field.getByCode` | src/renderer/pages/page-audit-center.js:642 | raw_or_unknown | — | — | — |
| `field:importSafetyCsv` | `field.importSafetyCsv` | src/renderer/pages/page-audit-center.js:803 | ipc_result | — | — | — |
| `field:listAll` | `field.listAll` | src/renderer/pages/command-palette.js:121<br>src/renderer/pages/page-audit-center.js:509<br>src/renderer/pages/page-audit-center.js:841<br>src/renderer/pages/page-decision-center.js:773<br>src/renderer/pages/page-task-data-editor.js:159 | raw_or_unknown | — | — | — |
| `field:listRestoreAuditLogs` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `field:markEconomicConfidential` | `field.markEconomicConfidential` | src/renderer/pages/page-audit-center.js:725 | ipc_result | — | — | — |
| `field:setClassification` | `field.setClassification` | src/renderer/pages/page-audit-center.js:710 | ipc_result | — | — | — |
| `field:toggleClassificationEnabled` | `field.toggleClassificationEnabled` | src/renderer/pages/page-audit-center.js:758 | ipc_result | — | — | — |

### `fieldMapping`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `fieldMapping:publishRevision` | `fieldMapping.publishRevision` | src/renderer/pages/data-gateway/source-onboarding-studio.js:1321 | ipc_result | ✓ | — | — |
| `fieldMapping:resolveExact` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |

### `finetune`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `finetune:getProviderInfo` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `finetune:verifyHotswap` | `finetune.verifyHotswap` | src/renderer/pages/page-model-config.js:254 | ipc_result | — | — | — |

### `goldenBatch`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `goldenBatch:isGolden` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `goldenBatch:list` | `goldenBatch.list` | src/renderer/pages/page-feedback-center.js:73 | ipc_result | — | — | — |
| `goldenBatch:pin` | `goldenBatch.pin` | src/renderer/pages/page-feedback-center.js:246 | ipc_result | — | — | — |
| `goldenBatch:unpin` | `goldenBatch.unpin` | src/renderer/pages/page-feedback-center.js:264 | ipc_result | — | — | — |

### `governance`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `governance:grantDuty` | `governance.grantDuty` | src/renderer/pages/page-settings.js:1710 | ipc_result | ✓ | — | — |
| `governance:listDuties` | `governance.listDuties` | src/renderer/pages/page-settings.js:1597 | ipc_result | ✓ | — | — |
| `governance:revokeDuty` | `governance.revokeDuty` | src/renderer/pages/page-settings.js:1720 | ipc_result | ✓ | — | — |

### `graph`（52 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `graph:addEdge` | `graph.addEdge` | src/renderer/pages/page-process-graph.js:2896 | ipc_result | — | — | — |
| `graph:addNode` | `graph.addNode` | src/renderer/pages/page-process-graph.js:2388<br>src/renderer/pages/page-process-graph.js:2559 | ipc_result | — | — | — |
| `graph:appendCausalAssertion` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `graph:batchUpdatePositions` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `graph:bindMetric` | `graph.bindMetric` | src/renderer/pages/page-process-graph.js:3916 | ipc_result | — | — | — |
| `graph:compileConstraints` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `graph:createTaskFromSubgraph` | `graph.createTaskFromSubgraph` | src/renderer/pages/page-process-graph.js:1222 | ipc_result | ✓ | — | — |
| `graph:deleteAreaDef` | `graph.deleteAreaDef` | src/renderer/pages/page-process-graph.js:5202<br>src/renderer/pages/page-process-graph.js:5837 | ipc_result | — | — | — |
| `graph:deleteEdge` | `graph.deleteEdge` | src/renderer/pages/page-process-graph.js:2734 | ipc_result | — | — | — |
| `graph:deleteEquipmentClass` | `graph.deleteEquipmentClass` | src/renderer/pages/process-graph/dict-equipment-class-tab.js:242 | ipc_result | — | — | — |
| `graph:deleteNode` | `graph.deleteNode` | src/renderer/pages/page-process-graph.js:2789 | ipc_result | — | — | — |
| `graph:deleteProductDef` | `graph.deleteProductDef` | src/renderer/pages/page-process-graph.js:6219 | ipc_result | — | — | — |
| `graph:deleteProductMetric` | `graph.deleteProductMetric` | src/renderer/pages/page-process-graph.js:6301 | ipc_result | — | — | — |
| `graph:deleteStageDef` | `graph.deleteStageDef` | src/renderer/pages/page-process-graph.js:5226<br>src/renderer/pages/page-process-graph.js:5928 | ipc_result | — | — | — |
| `graph:extractSubgraph` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `graph:getCausalAssertionHistory` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `graph:getDataOverlay` | `graph.getDataOverlay` | src/renderer/pages/page-process-graph.js:1098 | ipc_result | ✓ | — | — |
| `graph:getEdge` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `graph:getNode` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `graph:getReplayTimeline` | `graph.getReplayTimeline` | src/renderer/pages/page-process-graph.js:1036 | ipc_result | ✓ | — | — |
| `graph:getRetirementStatus` | `graph.getRetirementStatus` | src/renderer/pages/page-process-graph.js:3180 | ipc_result | — | — | — |
| `graph:getStats` | `graph.getStats` | src/renderer/pages/page-dashboard.js:1011 | ipc_result | — | — | — |
| `graph:getSubgraph` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `graph:listAll` | `graph.listAll` / `graph.list` | src/renderer/pages/page-decision-center.js:2346<br>src/renderer/pages/page-process-graph.js:673<br>src/renderer/pages/page-task-center.js:418<br>src/renderer/pages/process-graph-api.js:2<br>src/renderer/pages/task-data-editor-api.js:2 | ipc_result | — | — | — |
| `graph:listAllBoundMetrics` | `graph.listAllBoundMetrics` | src/renderer/pages/page-decision-center.js:2315<br>src/renderer/pages/page-process-graph.js:4368 | ipc_result | — | — | — |
| `graph:listAreaDefs` | `graph.listAreaDefs` | src/renderer/pages/page-process-graph.js:4844<br>src/renderer/pages/page-rules-center.js:34<br>src/renderer/pages/page-rules-center.js:255<br>src/renderer/pages/page-task-data-editor.js:186 | ipc_result | — | — | — |
| `graph:listCausalAssertions` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `graph:listDataOverlayCandidates` | `graph.listDataOverlayCandidates` | src/renderer/pages/page-process-graph.js:1058 | ipc_result | ✓ | — | — |
| `graph:listEdges` | `graph.listEdges` | src/renderer/pages/page-dashboard.js:365<br>src/renderer/pages/page-task-data-editor.js:181 | ipc_result | — | — | — |
| `graph:listEquipmentClasses` | `graph.listEquipmentClasses` | src/renderer/pages/page-process-graph.js:4854 | ipc_result | — | — | — |
| `graph:listNodeMetrics` | `graph.listNodeMetrics` | src/renderer/pages/page-process-graph.js:3723<br>src/renderer/pages/page-process-graph.js:4365 | ipc_result | — | — | — |
| `graph:listNodes` | `graph.listNodes` | src/renderer/pages/page-audit-center.js:2474<br>src/renderer/pages/page-dashboard.js:357<br>src/renderer/pages/page-process-graph.js:6900<br>src/renderer/pages/page-rules-center.js:37<br>src/renderer/pages/page-rules-center.js:258<br>src/renderer/pages/page-scaleup-center.js:1327<br>…共 9 处 | ipc_result | — | — | — |
| `graph:listProcesses` | `graph.listProcesses` | src/renderer/pages/data-gateway/operator-import-panel.js:228<br>src/renderer/pages/data-gateway/source-onboarding-studio.js:128<br>src/renderer/pages/page-audit-center.js:849<br>src/renderer/pages/page-backup.js:233<br>src/renderer/pages/page-case-review.js:155<br>src/renderer/pages/page-config-changeset.js:83<br>…共 18 处 | ipc_result | — | — | — |
| `graph:listProductDefs` | `graph.listProductDefs` | src/renderer/pages/page-process-graph.js:6126 | ipc_result | — | — | — |
| `graph:listProductMetrics` | `graph.listProductMetrics` | src/renderer/pages/page-process-graph.js:6249<br>src/renderer/pages/page-process-graph.js:6293<br>src/renderer/pages/page-process-graph.js:6304 | ipc_result | — | — | — |
| `graph:listStageDefs` | `graph.listStageDefs` | src/renderer/pages/page-process-graph.js:4846<br>src/renderer/pages/page-rules-center.js:35<br>src/renderer/pages/page-rules-center.js:256<br>src/renderer/pages/page-task-data-editor.js:193 | ipc_result | — | — | — |
| `graph:previewTaskGeneration` | `graph.previewTaskGeneration` | src/renderer/pages/page-process-graph.js:1200 | ipc_result | ✓ | — | — |
| `graph:previewVersionMoc` | `graph.previewVersionMoc` | src/renderer/pages/page-process-graph.js:1238 | ipc_result | ✓ | — | — |
| `graph:resetToBuiltin` | `graph.resetToBuiltin` | src/renderer/pages/page-process-graph.js:3155 | ipc_result | — | ✓ | consume(graph.reset) |
| `graph:retireOldTables` | `graph.retireOldTables` | src/renderer/pages/page-process-graph.js:3269 | ipc_result | — | — | — |
| `graph:rootCausePath` | `graph.rootCausePath` | src/renderer/pages/page-process-graph.js:1002 | ipc_result | ✓ | — | — |
| `graph:unbindMetric` | `graph.unbindMetric` | src/renderer/pages/page-process-graph.js:3991<br>src/renderer/pages/page-process-graph.js:4522 | ipc_result | — | — | — |
| `graph:updateEdge` | `graph.updateEdge` | src/renderer/pages/page-process-graph.js:2710 | ipc_result | — | — | — |
| `graph:updateNode` | `graph.updateNode` | src/renderer/pages/page-process-graph.js:2435<br>src/renderer/pages/page-process-graph.js:3687 | ipc_result | — | — | — |
| `graph:upsertAreaDef` | `graph.upsertAreaDef` | src/renderer/pages/page-process-graph.js:5191<br>src/renderer/pages/page-process-graph.js:5823 | ipc_result | — | — | — |
| `graph:upsertEquipmentClass` | `graph.upsertEquipmentClass` | src/renderer/pages/process-graph/dict-equipment-class-tab.js:194<br>src/renderer/pages/process-graph/dict-equipment-class-tab.js:230 | ipc_result | — | — | — |
| `graph:upsertProductDef` | `graph.upsertProductDef` | src/renderer/pages/page-process-graph.js:6207 | ipc_result | — | — | — |
| `graph:upsertProductMetric` | `graph.upsertProductMetric` | src/renderer/pages/page-process-graph.js:6290 | ipc_result | — | — | — |
| `graph:upsertStageDef` | `graph.upsertStageDef` | src/renderer/pages/page-process-graph.js:5216<br>src/renderer/pages/page-process-graph.js:5915 | ipc_result | — | — | — |
| `graph:validatePhysics` | `graph.validatePhysics` | src/renderer/pages/page-process-graph.js:2937 | ipc_result | — | — | — |
| `graph:validateTaskBalance` | `graph.validateTaskBalance` | src/renderer/pages/page-decision-center.js:2307<br>src/renderer/pages/page-task-data-editor.js:3032 | ipc_result | — | — | — |
| `graphReadiness:get` | `graph.getReadiness` | src/renderer/pages/page-process-graph.js:3032 | ipc_result | ✓ | — | — |

### `handoverTemplate`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `handoverTemplate:commitFacts` | `handoverTemplate.commitFacts` | src/renderer/pages/data-gateway/operator-import-panel.js:1109 | ipc_result | ✓ | ✓ | consume(historian.import) |
| `handoverTemplate:exportAll` | `handoverTemplate.exportAll` | src/renderer/pages/page-data-gateway.js:390 | ipc_result | ✓ | — | — |
| `handoverTemplate:previewFacts` | `handoverTemplate.previewFacts` | src/renderer/pages/data-gateway/operator-import-panel.js:1009 | ipc_result | ✓ | — | — |
| `handoverTemplate:recognize` | `handoverTemplate.recognize` | src/renderer/pages/data-gateway/operator-import-panel.js:895<br>src/renderer/pages/page-data-gateway.js:586 | ipc_result | ✓ | — | — |

### `health`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `health:fix` | `health.fix` | src/renderer/pages/page-settings.js:249 | ipc_result | — | — | — |
| `health:runCheck` | `health.runCheck` | src/renderer/pages/page-settings.js:236 | ipc_result | — | — | — |

### `historian`（30 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `historian:commitLabelPairing` | `historian.commitLabelPairing` | src/renderer/pages/page-data-gateway.js:2397 | ipc_result | — | — | — |
| `historian:computeHeaderSig` | `historian.computeHeaderSig` | src/renderer/pages/page-data-gateway.js:1056 | ipc_result | — | — | — |
| `historian:confirmWindows` | `historian.confirmWindows` | src/renderer/pages/page-data-gateway.js:1589 | ipc_result | — | — | — |
| `historian:createViolationTask` | `historian.createViolationTask` | src/renderer/pages/page-data-gateway.js:2189 | ipc_result | — | — | — |
| `historian:deleteBatch` | `historian.deleteBatch` | src/renderer/pages/page-data-gateway.js:959 | ipc_result | — | — | — |
| `historian:deleteMapping` | `historian.deleteMapping` | src/renderer/pages/page-data-gateway.js:1255 | ipc_result | — | — | — |
| `historian:deleteMappingTemplate` | `historian.deleteMappingTemplate` | src/renderer/pages/page-data-gateway.js:1130 | ipc_result | — | — | — |
| `historian:detectWindows` | `historian.detectWindows` | src/renderer/pages/page-data-gateway.js:1381 | ipc_result | — | — | — |
| `historian:estimateResidence` | `historian.estimateResidence` | src/renderer/pages/page-process-graph.js:6773 | ipc_result | — | — | — |
| `historian:findSimilarEpisodes` | `historian.findSimilarEpisodes` | src/renderer/pages/page-data-gateway.js:1707 | ipc_result | — | — | — |
| `historian:getBatchDetail` | `historian.getBatchDetail` | src/renderer/pages/data-gateway/operator-import-panel.js:150<br>src/renderer/pages/page-data-gateway.js:2532 | ipc_result | — | — | — |
| `historian:importFile` | `historian.importFile` | src/renderer/pages/data-gateway/operator-import-panel.js:1065<br>src/renderer/pages/page-data-gateway.js:841 | ipc_result | — | — | — |
| `historian:importMappingsCsv` | `historian.importMappingsCsv` | src/renderer/pages/page-data-gateway.js:1269 | ipc_result | — | — | — |
| `historian:listBatches` | `historian.listBatches` | src/renderer/pages/data-gateway/pipeline-shell.js:113<br>src/renderer/pages/page-data-gateway.js:916<br>src/renderer/pages/page-data-gateway.js:1289<br>src/renderer/pages/page-data-gateway.js:2486 | ipc_result | — | — | — |
| `historian:listMappings` | `historian.listMappings` | src/renderer/pages/page-data-gateway.js:1139 | ipc_result | — | — | — |
| `historian:listMappingTemplates` | `historian.listMappingTemplates` | src/renderer/pages/page-data-gateway.js:1113 | ipc_result | — | — | — |
| `historian:listSampleFields` | `historian.listSampleFields` | src/renderer/pages/page-data-gateway.js:1624<br>src/renderer/pages/page-data-gateway.js:1912 | ipc_result | — | — | — |
| `historian:listUnmappedTags` | `historian.listUnmappedTags` | src/renderer/pages/page-data-gateway.js:665<br>src/renderer/pages/page-data-gateway.js:987 | ipc_result | — | — | — |
| `historian:listWindows` | `historian.listWindows` | src/renderer/pages/page-data-gateway.js:665<br>src/renderer/pages/page-data-gateway.js:1512 | ipc_result | — | — | — |
| `historian:matchTemplate` | `historian.matchTemplate` | src/renderer/pages/page-data-gateway.js:1066 | ipc_result | — | — | — |
| `historian:pickFile` | `historian.pickFile` | src/renderer/pages/data-gateway/operator-import-panel.js:880<br>src/renderer/pages/page-data-gateway.js:584<br>src/renderer/pages/page-data-gateway.js:771 | ipc_result | — | — | — |
| `historian:pickMappingCsv` | `historian.pickMappingCsv` | src/renderer/pages/page-data-gateway.js:1265 | ipc_result | — | — | — |
| `historian:previewFile` | `historian.previewFile` | src/renderer/pages/data-gateway/operator-import-panel.js:914<br>src/renderer/pages/page-data-gateway.js:774 | ipc_result | ✓ | — | — |
| `historian:previewLabelPairing` | `historian.previewLabelPairing` | src/renderer/pages/page-data-gateway.js:2358 | ipc_result | — | — | — |
| `historian:querySamples` | `historian.querySamples` | src/renderer/pages/page-data-gateway.js:1832<br>src/renderer/pages/page-data-gateway.js:2086 | ipc_result | — | — | — |
| `historian:rejectWindow` | `historian.rejectWindow` | src/renderer/pages/page-data-gateway.js:1610 | ipc_result | — | — | — |
| `historian:replayViolations` | `historian.replayViolations` | src/renderer/pages/page-data-gateway.js:1969 | ipc_result | — | — | — |
| `historian:reprocessUnmapped` | `historian.reprocessUnmapped` | src/renderer/pages/page-data-gateway.js:907 | ipc_result | — | — | — |
| `historian:saveMappingTemplate` | `historian.saveMappingTemplate` | src/renderer/pages/page-data-gateway.js:1095 | ipc_result | — | — | — |
| `historian:upsertMapping` | `historian.upsertMapping` | src/renderer/pages/page-data-gateway.js:1219<br>src/renderer/pages/page-data-gateway.js:1241 | ipc_result | — | — | — |

### `industrialLimits`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `industrialLimits:delete` | `industrialLimits.delete` | src/renderer/pages/page-rules-center.js:1579 | ipc_result | — | ✓ | consume(industrialLimits.edit); policy(industrialLimits.edit) |
| `industrialLimits:list` | `industrialLimits.list` | src/renderer/pages/page-rules-center.js:1311 | raw_or_unknown | — | — | — |
| `industrialLimits:setEnabled` | `industrialLimits.setEnabled` | src/renderer/pages/page-rules-center.js:1469 | ipc_result | — | ✓ | consume(industrialLimits.edit); policy(industrialLimits.edit) |
| `industrialLimits:upsert` | `industrialLimits.upsert` | src/renderer/pages/page-rules-center.js:1558 | ipc_result | — | ✓ | consume(industrialLimits.edit); policy(industrialLimits.edit) |

### `integrity`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `integrity:getRepairMode` | `integrity.getRepairMode` | src/renderer/app.js:2518 | ipc_result | — | — | — |
| `integrity:orphanReport` | `integrity.orphanReport` | src/renderer/app.js:2521 | ipc_result | — | — | — |
| `integrity:refreshRepairMode` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `integrity:scanOrphans` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `knowledge`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `knowledge:addDoc` | `knowledge.addDoc` | src/renderer/pages/page-audit-center.js:2496<br>src/renderer/pages/page-task-data-editor.js:1964 | ipc_result | — | — | — |
| `knowledge:deleteDoc` | `knowledge.deleteDoc` | src/renderer/pages/page-audit-center.js:2504 | ipc_result | — | — | — |
| `knowledge:listDocs` | `knowledge.listDocs` | src/renderer/pages/page-audit-center.js:2387<br>src/renderer/pages/page-task-data-editor.js:1925 | ipc_result | — | — | — |

### `labReport`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `labReport:applyAndPreview` | `labReport.applyAndPreview` | src/renderer/pages/page-data-gateway.js:2924 | ipc_result | — | — | — |
| `labReport:deleteTemplate` | `labReport.deleteTemplate` | src/renderer/pages/page-data-gateway.js:2901 | ipc_result | — | — | — |
| `labReport:listTemplates` | `labReport.listTemplates` | src/renderer/pages/page-data-gateway.js:2430 | ipc_result | — | — | — |
| `labReport:parseFile` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `labReport:pickFile` | `labReport.pickFile` | src/renderer/pages/page-data-gateway.js:2917 | ipc_result | — | — | — |
| `labReport:upsertTemplate` | `labReport.upsertTemplate` | src/renderer/pages/page-data-gateway.js:2883 | ipc_result | — | — | — |
| `labReport:writeToHistorian` | `labReport.writeToHistorian` | src/renderer/pages/page-data-gateway.js:3005 | ipc_result | — | — | — |
| `labReport:writeToTask` | `labReport.writeToTask` | src/renderer/pages/page-data-gateway.js:3050 | ipc_result | — | — | — |

### `license`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `auth:getLicenseStatus` | `license.getStatus` | src/renderer/app.js:1575<br>src/renderer/app.js:2215<br>src/renderer/pages/page-license-center.js:20<br>src/renderer/pages/page-license-center.js:364<br>src/renderer/pages/page-settings.js:146<br>src/renderer/pages/page-settings.js:1825 | raw_or_unknown | — | — | — |
| `auth:getMachineFingerprint` | `license.getMachineFingerprint` | src/renderer/pages/page-license-center.js:21<br>src/renderer/pages/page-license-center.js:365<br>src/renderer/pages/page-settings.js:149 | raw_or_unknown | — | — | — |
| `auth:importLicense` | `license.import` | src/renderer/pages/page-license-center.js:288 | ipc_result | — | — | — |
| `auth:revokeLicense` | `license.revoke` | src/renderer/pages/page-license-center.js:345 | ipc_result | — | — | — |

### `limsImport`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `limsImport:importFile` | `limsImport.importFile` | src/renderer/pages/page-data-gateway.js:576 | ipc_result | ✓ | — | — |
| `limsImport:listForAlignment` | `limsImport.listForAlignment` | src/renderer/pages/data-gateway/pipeline-shell.js:335 | ipc_result | ✓ | — | — |
| `limsImport:pickFile` | `limsImport.pickFile` | src/renderer/pages/page-data-gateway.js:485 | ipc_result | ✓ | — | — |
| `limsImport:preview` | `limsImport.preview` | src/renderer/pages/page-data-gateway.js:494 | ipc_result | ✓ | — | — |

### `lineage`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `lineage:getByTask` | `lineage.getByTask` | src/renderer/pages/page-decision-center.js:745 | ipc_result | — | — | — |
| `lineage:getModeStats` | `lineage.getModeStats` | src/renderer/pages/page-dashboard.js:988 | ipc_result | — | — | — |

### `llmExtract`（1 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `llmExtract:fromText` | `llmExtract.fromText` | src/renderer/pages/page-task-data-editor.js:4177 | ipc_result | — | — | — |

### `local`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `local:clearHealthCache` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `local:ping` | `local.ping` | src/renderer/app.js:2054<br>src/renderer/pages/page-model-config.js:287 | ipc_result | — | — | — |

### `localReport`（1 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `localReport:generate` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `loop`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `loop:completeReview` | `loop.completeReview` | src/renderer/pages/page-task-center.js:2004 | raw_or_unknown | — | — | — |
| `loop:convertDraftToExperience` | `loop.convertDraftToExperience` | src/renderer/pages/page-decision-center.js:1868<br>src/renderer/pages/page-task-center.js:2063 | raw_or_unknown | — | — | — |
| `loop:generateDeviationSummary` | `loop.generateDeviationSummary` | src/renderer/pages/page-task-center.js:1919 | raw_or_unknown | — | — | — |
| `loop:generateExperienceDrafts` | `loop.generateExperienceDrafts` | src/renderer/pages/page-decision-center.js:1797<br>src/renderer/pages/page-task-center.js:1920 | raw_or_unknown | — | — | — |

### `manifest`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `manifest:compare` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `manifest:get` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `mappingException`（9 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `mappingException:approveRule` | `mappingException.approveRule` | src/renderer/pages/data-gateway/pipeline-exception-drawer.js:415 | ipc_result | ✓ | — | — |
| `mappingException:assign` | `mappingException.assign` | src/renderer/pages/data-gateway/pipeline-exception-drawer.js:369 | ipc_result | ✓ | — | — |
| `mappingException:finish` | `mappingException.finish` | src/renderer/pages/data-gateway/pipeline-exception-drawer.js:442 | ipc_result | ✓ | — | — |
| `mappingException:get` | `mappingException.get` | src/renderer/pages/data-gateway/pipeline-exception-drawer.js:383 | ipc_result | ✓ | — | — |
| `mappingException:list` | `mappingException.list` | src/renderer/pages/data-gateway/pipeline-exception-drawer.js:222 | ipc_result | ✓ | — | — |
| `mappingException:materializeReceipt` | `mappingException.materializeReceipt` | src/renderer/pages/data-gateway/pipeline-exception-drawer.js:211 | ipc_result | ✓ | — | — |
| `mappingException:previewRuleImpact` | `mappingException.previewRuleImpact` | src/renderer/pages/data-gateway/pipeline-exception-drawer.js:392 | ipc_result | ✓ | — | — |
| `mappingException:proposeRule` | `mappingException.proposeRule` | src/renderer/pages/data-gateway/pipeline-exception-drawer.js:343<br>src/renderer/pages/page-data-gateway.js:549 | ipc_result | ✓ | — | — |
| `mappingException:submit` | `mappingException.submit` | src/renderer/pages/data-gateway/pipeline-exception-drawer.js:457 | ipc_result | ✓ | — | — |

### `mappingRevision`（5 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `mappingRevision:backfillSelectedReceipts` | `mappingRevision.backfillSelectedReceipts` | src/renderer/pages/data-gateway/source-onboarding-studio.js:1524 | ipc_result | ✓ | — | — |
| `mappingRevision:getSnapshot` | `mappingRevision.getSnapshot` | src/renderer/pages/data-gateway/source-onboarding-studio.js:926<br>src/renderer/pages/data-gateway/source-onboarding-studio.js:1235 | ipc_result | ✓ | — | — |
| `mappingRevision:listHistory` | `mappingRevision.listHistory` | src/renderer/pages/data-gateway/source-onboarding-studio.js:1167 | ipc_result | ✓ | — | — |
| `mappingRevision:listReceiptsByScope` | `mappingRevision.listReceiptsByScope` | src/renderer/pages/data-gateway/source-onboarding-studio.js:1493 | ipc_result | ✓ | — | — |
| `mappingRevision:previewImpact` | `mappingRevision.previewImpact` | src/renderer/pages/data-gateway/source-onboarding-studio.js:1277 | ipc_result | ✓ | — | — |

### `measurement`（6 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `measurement:bind` | `measurement.bind` | src/renderer/pages/page-process-graph.js:4499<br>src/renderer/pages/page-process-graph.js:6748 | ipc_result | ✓ | — | — |
| `measurement:evaluateBinding` | `measurement.evaluateBinding` | src/renderer/pages/page-process-graph.js:3861 | ipc_result | ✓ | — | — |
| `measurement:get` | `measurement.get` | src/renderer/pages/page-process-graph.js:3926 | ipc_result | ✓ | — | — |
| `measurement:listExceptions` | `measurement.listExceptions` | src/renderer/pages/page-process-graph.js:3863 | ipc_result | ✓ | — | — |
| `measurement:revise` | `measurement.revise` | src/renderer/pages/page-process-graph.js:3972 | ipc_result | ✓ | — | — |
| `measurement:select` | `measurement.select` | src/renderer/pages/page-process-graph.js:3862 | ipc_result | ✓ | — | — |

### `mesErp`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `mesErp:pickFile` | `mesErp.pickFile` | src/renderer/pages/page-data-gateway.js:596 | ipc_result | ✓ | — | — |
| `mesErp:previewFile` | `mesErp.previewFile` | src/renderer/pages/page-data-gateway.js:598 | ipc_result | ✓ | — | — |

### `ml`（51 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `ml:admitCandidates` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `ml:autoDetectPython` | `ml.autoDetectPython` | src/renderer/pages/page-ml-monitor.js:1465<br>src/renderer/pages/page-settings.js:1398 | raw_or_unknown | — | — | — |
| `ml:browsePythonPath` | `ml.browsePythonPath` | src/renderer/pages/page-ml-monitor.js:1445<br>src/renderer/pages/page-settings.js:1382 | raw_or_unknown | — | — | — |
| `ml:buildExe` | `ml.buildExe` | src/renderer/pages/ml-build-capsule.js:260 | raw_or_unknown | — | — | — |
| `ml:clearBiasState` | `ml.clearBiasState` | src/renderer/pages/page-ml-monitor.js:4360 | raw_or_unknown | — | — | — |
| `ml:clearData` | `ml.clearData` | src/renderer/pages/page-ml-monitor.js:1913 | raw_or_unknown | — | — | — |
| `ml:clusterInfo` | `ml.clusterInfo` | src/renderer/pages/page-ml-monitor.js:1294 | raw_or_unknown | — | — | — |
| `ml:computeGainMatrix` | `ml.computeGainMatrix` | src/renderer/pages/page-ml-monitor.js:4455 | raw_or_unknown | — | — | — |
| `ml:dagAnalysis` | `ml.dagAnalysis` | src/renderer/pages/ml-monitor/dag-causal-tab.js:143 | ipc_result | — | — | — |
| `ml:dagStatus` | `ml.dagStatus` | src/renderer/pages/ml-monitor/dag-causal-tab.js:30 | ipc_result | — | — | — |
| `ml:discoverCorrelations` | `ml.discoverCorrelations` | src/renderer/pages/page-ml-monitor.js:1210 | ipc_result | — | — | — |
| `ml:driftStatus` | `ml.driftStatus` | src/renderer/pages/page-dashboard.js:985 | raw_or_unknown | — | — | — |
| `ml:exportExperimentPlanCsv` | `ml.exportExperimentPlanCsv` | src/renderer/pages/page-ml-monitor.js:1143 | ipc_result | — | — | — |
| `ml:exportTemplate` | `ml.exportTemplate` | src/renderer/pages/page-ml-monitor.js:1889 | raw_or_unknown | — | — | — |
| `ml:findSimilarArchived` | `ml.findSimilarArchived` | src/renderer/pages/page-decision-center.js:2048 | ipc_result | — | — | — |
| `ml:getBiasState` | `ml.getBiasState` | src/renderer/pages/page-ml-monitor.js:3331<br>src/renderer/pages/page-ml-monitor.js:4292 | raw_or_unknown | — | — | — |
| `ml:getBundleStatus` | `ml.getBundleStatus` | src/renderer/pages/page-ml-monitor.js:1370<br>src/renderer/pages/page-ml-monitor.js:1403<br>src/renderer/pages/page-settings.js:1346 | raw_or_unknown | — | — | — |
| `ml:getCausalEdges` | `ml.getCausalEdges` | src/renderer/pages/ml-monitor/dag-causal-tab.js:156 | ipc_result | — | — | — |
| `ml:getFeatureLineage` | `ml.getFeatureLineage` | src/renderer/pages/page-ml-monitor.js:3582 | raw_or_unknown | — | — | — |
| `ml:getPerformanceReport` | `ml.getPerformanceReport` | src/renderer/pages/page-ml-monitor.js:4245 | raw_or_unknown | — | — | — |
| `ml:getPrediction` | `ml.getPrediction` | src/renderer/pages/page-decision-center.js:605<br>src/renderer/pages/page-decision-center.js:1642<br>src/renderer/pages/page-ml-monitor.js:3330<br>src/renderer/pages/page-ml-monitor.js:3895<br>src/renderer/pages/page-task-center.js:705<br>src/renderer/pages/page-task-center.js:2244 | raw_or_unknown | — | — | — |
| `ml:getPythonPath` | `ml.getPythonPath` | src/renderer/pages/page-ml-monitor.js:1380<br>src/renderer/pages/page-ml-monitor.js:1400 | raw_or_unknown | — | — | — |
| `ml:getStatus` | `ml.getStatus` | src/renderer/pages/page-ml-monitor.js:1530 | raw_or_unknown | — | — | — |
| `ml:getTrustScoreCalibrationReport` | `ml.getTrustScoreCalibrationReport` | src/renderer/pages/page-ml-monitor.js:3010 | raw_or_unknown | — | — | — |
| `ml:getVersionSnapshot` | `ml.getVersionSnapshot` | src/renderer/pages/page-ml-monitor.js:2268 | raw_or_unknown | — | — | — |
| `ml:handleDiscoveredFormula` | `ml.handleDiscoveredFormula` | src/renderer/pages/page-ml-monitor.js:1276 | ipc_result | — | — | — |
| `ml:health` | `ml.health` | src/renderer/app.js:2026<br>src/renderer/pages/page-dashboard.js:983<br>src/renderer/pages/page-ml-monitor.js:1527 | raw_or_unknown | — | — | — |
| `ml:modelCardEvidence` | `ml.modelCardEvidence` | src/renderer/pages/page-ml-monitor.js:3530 | ipc_result | ✓ | — | — |
| `ml:pickExcelFile` | `ml.pickExcelFile` | src/renderer/pages/page-ml-monitor.js:1781 | raw_or_unknown | — | — | — |
| `ml:predict` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `ml:restart` | `ml.restart` | src/renderer/pages/page-ml-monitor.js:1504<br>src/renderer/pages/page-ml-monitor.js:1637 | raw_or_unknown | — | — | — |
| `ml:reverseInfer` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `ml:reverseInferCancel` | `ml.reverseInferCancel` | src/renderer/pages/page-ml-monitor.js:2560 | raw_or_unknown | — | — | — |
| `ml:reverseInferStatus` | `ml.reverseInferStatus` | src/renderer/pages/page-economics-center.js:641<br>src/renderer/pages/page-ml-monitor.js:2580<br>src/renderer/pages/page-ml-monitor.js:2610 | raw_or_unknown | — | — | — |
| `ml:reverseInferSubmit` | `ml.reverseInferSubmit` | src/renderer/pages/page-ml-monitor.js:2480 | raw_or_unknown | — | — | — |
| `ml:sampleClassStats` | `ml.sampleClassStats` | src/renderer/pages/page-dashboard.js:1019<br>src/renderer/pages/page-ml-monitor.js:2315 | raw_or_unknown | — | — | — |
| `ml:setPythonPath` | `ml.setPythonPath` | src/renderer/pages/page-ml-monitor.js:1500<br>src/renderer/pages/page-settings.js:1366 | raw_or_unknown | — | — | — |
| `ml:setSchema` | `ml.setSchema` | src/renderer/pages/page-ml-monitor.js:2158<br>src/renderer/pages/page-ml-monitor.js:2179 | raw_or_unknown | — | — | — |
| `ml:stop` | `ml.stop` | src/renderer/pages/page-ml-monitor.js:1603 | raw_or_unknown | — | — | — |
| `ml:suggestSampling` | `ml.suggestSampling` | src/renderer/pages/page-ml-monitor.js:1079 | ipc_result | — | — | — |
| `ml:trainFromArchived` | `ml.trainFromArchived` | src/renderer/pages/page-ml-monitor.js:1707 | raw_or_unknown | — | ✓ | consume(ml:trainFromArchived); high_risk_op(channel-as-op) |
| `ml:trainFromExcel` | `ml.trainFromExcel` | src/renderer/pages/page-ml-monitor.js:1859 | raw_or_unknown | — | — | — |
| `ml:trainingVersions` | `ml.trainingVersions` | src/renderer/pages/page-ml-monitor.js:2209 | raw_or_unknown | — | — | — |
| `ml:trainSentinelCheck` | `ml.trainSentinelCheck` | src/renderer/pages/page-ml-monitor.js:1736 | ipc_result | — | — | — |
| `ml:trainStatus` | `ml.trainStatus` | src/renderer/app.js:2171<br>src/renderer/pages/page-ml-monitor.js:951 | raw_or_unknown | — | — | — |
| `ml:updateBbn` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `ml:validateExcel` | `ml.validateExcel` | src/renderer/pages/page-ml-monitor.js:1794 | raw_or_unknown | — | — | — |
| `ml:whatIfPoint` | `ml.whatIfPoint` | src/renderer/pages/page-ml-monitor.js:4087 | raw_or_unknown | — | — | — |
| `ml:whatIfSweep` | `ml.whatIfSweep` | src/renderer/pages/page-ml-monitor.js:4067 | raw_or_unknown | — | — | — |
| `mlReadiness:coldStartStatus` | `ml.productionColdStartStatus` | src/renderer/pages/page-ml-monitor.js:436 | ipc_result | ✓ | — | — |
| `mlReadiness:get` | `ml.readinessGet` | src/renderer/pages/page-ml-monitor.js:395 | ipc_result | ✓ | — | — |

### `model`（19 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `model:callExternalModel` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | ✓ | consume(model:callExternalModel); high_risk_op(channel-as-op) |
| `model:deleteConfig` | `model.deleteConfig` | src/renderer/pages/page-settings.js:785 | ipc_result | — | — | — |
| `model:deleteProvider` | `model.deleteProvider` | src/renderer/pages/page-model-config.js:480 | ipc_result | — | — | — |
| `model:diagnoseConnection` | `model.diagnoseConnection` | src/renderer/pages/page-model-config.js:397 | ipc_result | ✓ | — | — |
| `model:enqueue` | `model.enqueue` | src/renderer/pages/page-task-center.js:1295 | ipc_result | — | ✓ | consume(model:enqueue); high_risk_op(channel-as-op) |
| `model:getActiveConfig` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `model:getConfig` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `model:getProvider` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `model:listArbitration` | `model.listArbitration` | src/renderer/pages/page-decision-center.js:664 | raw_or_unknown | — | — | — |
| `model:listConfigs` | `model.listConfigs` | src/renderer/pages/page-settings.js:672<br>src/renderer/pages/page-settings.js:744 | raw_or_unknown | — | — | — |
| `model:listProviders` | `model.listProviders` | src/renderer/app.js:2013<br>src/renderer/app.js:2045<br>src/renderer/pages/page-model-config.js:30<br>src/renderer/pages/page-model-config.js:345<br>src/renderer/pages/page-model-config.js:358<br>src/renderer/pages/page-model-config.js:470<br>…共 8 处 | raw_or_unknown | — | — | — |
| `model:queueStatus` | `model.queueStatus` | src/renderer/app.js:3468 | raw_or_unknown | — | — | — |
| `model:resetProviders` | `model.resetProviders` | src/renderer/pages/page-model-config.js:493 | ipc_result | — | — | — |
| `model:resolveOutboundPreview` | `model.resolveOutboundPreview` | src/renderer/pages/page-task-center.js:2930<br>src/renderer/pages/page-task-center.js:3010<br>src/renderer/pages/page-task-center.js:3020 | ipc_result | ✓ | — | — |
| `model:saveProvider` | `model.saveProvider` | src/renderer/pages/page-model-config.js:341<br>src/renderer/pages/page-model-config.js:356<br>src/renderer/pages/page-model-config.js:553 | ipc_result | — | — | — |
| `model:setConfig` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `model:setDefaultProvider` | `model.setDefaultProvider` | src/renderer/pages/page-model-config.js:467 | ipc_result | — | ✓ | consume(model.activate); policy(model.activate) |
| `model:testConnection` | `model.testConnection` | src/renderer/pages/page-model-config.js:372 | raw_or_unknown | — | — | — |
| `model:upsertConfig` | `model.upsertConfig` | src/renderer/pages/page-settings.js:775 | ipc_result | — | — | — |

### `modelChampion`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `modelChampion:autoRollback` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `modelChampion:evaluate` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `modelChampion:promote` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `modelChampion:rollback` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |

### `modelQualification`（7 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `modelQualification:activeThresholds` | `modelQualification.activeThresholds` | src/renderer/pages/page-ml-monitor.js:4858<br>src/renderer/pages/page-ml-monitor.js:4956 | ipc_result | ✓ | — | — |
| `modelQualification:assess` | `modelQualification.assess` | src/renderer/pages/page-ml-monitor.js:5087 | ipc_result | ✓ | ✓ | consume(model.qualification.assess) |
| `modelQualification:declaredTargets` | `modelQualification.declaredTargets` | src/renderer/pages/page-ml-monitor.js:4877 | ipc_result | ✓ | — | — |
| `modelQualification:freezeThresholds` | `modelQualification.freezeThresholds` | src/renderer/pages/page-ml-monitor.js:4928 | ipc_result | ✓ | ✓ | consume(model.qualification.assess) |
| `modelQualification:latest` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `modelQualification:listLatest` | `modelQualification.listLatest` | src/renderer/pages/page-ml-monitor.js:4776 | ipc_result | ✓ | — | — |
| `modelQualification:readinessProgress` | `modelQualification.readinessProgress` | src/renderer/pages/page-ml-monitor.js:4702 | ipc_result | ✓ | — | — |

### `modelRegistry`（11 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `modelRegistry:activate` | `modelRegistry.activate` | src/renderer/pages/page-ml-monitor.js:5103 | ipc_result | — | — | — |
| `modelRegistry:approve` | `modelRegistry.approve` | src/renderer/pages/page-ml-monitor.js:5099 | ipc_result | — | — | — |
| `modelRegistry:generateCard` | `modelRegistry.generateCard` | src/renderer/pages/page-ml-monitor.js:5118 | ipc_result | — | — | — |
| `modelRegistry:getCard` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `modelRegistry:list` | `modelRegistry.list` | src/renderer/pages/page-dashboard.js:309<br>src/renderer/pages/page-ml-monitor.js:402<br>src/renderer/pages/page-ml-monitor.js:4773 | ipc_result | — | — | — |
| `modelRegistry:listTrainingReceipts` | `modelRegistry.listTrainingReceipts` | src/renderer/pages/page-ml-monitor.js:4762 | ipc_result | ✓ | — | — |
| `modelRegistry:recordIndustrialValidation` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `modelRegistry:registerCandidate` | `modelRegistry.registerCandidate` | src/renderer/pages/page-ml-monitor.js:4751 | ipc_result | — | — | — |
| `modelRegistry:releaseGate` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `modelRegistry:rollback` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `modelRegistry:validate` | `modelRegistry.validate` | src/renderer/pages/page-ml-monitor.js:5095 | ipc_result | — | — | — |

### `modelValidation`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `modelValidation:list` | `modelValidation.list` | src/renderer/pages/page-ml-monitor.js:5272 | ipc_result | ✓ | — | — |
| `modelValidation:record` | `modelValidation.record` | src/renderer/pages/page-ml-monitor.js:5256 | ipc_result | ✓ | ✓ | consume(model.validation.record) |

### `ocr`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `ocr:extractFromImage` | `ocr.extractFromImage` | src/renderer/pages/page-task-data-editor.js:3999 | ipc_result | — | — | — |
| `ocr:selectImage` | `ocr.selectImage` | src/renderer/pages/page-task-data-editor.js:3996 | ipc_result | — | — | — |

### `orchestrator`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `orchestrator:applyDecision` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `orchestrator:getStatus` | `orchestrator.getStatus` | src/renderer/app.js:2842<br>src/renderer/app.js:3039<br>src/renderer/pages/page-settings.js:997<br>src/renderer/pages/page-settings.js:1157 | ipc_result | — | — | — |
| `orchestrator:preview` | `orchestrator.preview` | src/renderer/pages/page-task-center.js:1273 | ipc_result | — | — | — |

### `outbound`（5 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `outbound:approve` | `outbound.approve` | src/renderer/pages/page-settings.js:1227 | ipc_result | — | — | — |
| `outbound:getPending` | `outbound.getPending` | src/renderer/pages/page-settings.js:1255 | ipc_result | — | — | — |
| `outbound:listAudits` | `outbound.listAudits` | src/renderer/pages/page-settings.js:1307 | ipc_result | — | — | — |
| `outbound:listPending` | `outbound.listPending` | src/renderer/pages/page-settings.js:1176 | ipc_result | ✓ | — | — |
| `outbound:reject` | `outbound.reject` | src/renderer/pages/page-settings.js:1238 | ipc_result | — | — | — |

### `pack`（6 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `pack:export` | `pack.export` | src/renderer/pages/page-process-graph.js:4834 | ipc_result | — | — | — |
| `pack:exportDemoPack` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `pack:import` | `pack.import` | src/renderer/pages/page-process-graph.js:4739 | ipc_result | — | ✓ | consume(pack.import); policy(pack.import) |
| `pack:importBundled` | `pack.importBundled` | src/renderer/pages/onboarding-wizard.js:287<br>src/renderer/pages/page-process-graph.js:4813 | ipc_result | — | ✓ | consume(pack.import); policy(pack.import) |
| `pack:listBundled` | `pack.listBundled` | src/renderer/pages/onboarding-wizard.js:125<br>src/renderer/pages/page-process-graph.js:4769 | ipc_result | — | — | — |
| `pack:selectAndPreview` | `pack.selectAndPreview` | src/renderer/pages/page-process-graph.js:4690 | ipc_result | — | — | — |

### `pipeline`（1 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `pipeline:getState` | `pipeline.getState` | src/renderer/pages/data-gateway/pipeline-shell.js:157 | ipc_result | ✓ | — | — |

### `plantCalendar`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `plantCalendar:coordinate` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `plantCalendar:get` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `plantCalendar:list` | `plantCalendar.list` | src/renderer/pages/page-process-graph.js:4593 | ipc_result | ✓ | — | — |
| `plantCalendar:upsert` | `plantCalendar.upsert` | src/renderer/pages/page-process-graph.js:4618 | ipc_result | ✓ | — | — |

### `predictionObservation`（6 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `predictionObservation:coverage` | `predictionObservation.coverage` | src/renderer/pages/page-ml-monitor.js:4963 | ipc_result | ✓ | — | — |
| `predictionObservation:get` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `predictionObservation:listByModel` | `predictionObservation.listByModel` | src/renderer/pages/page-ml-monitor.js:4962 | ipc_result | ✓ | — | — |
| `predictionObservation:recordActual` | `predictionObservation.recordActual` | src/renderer/pages/page-ml-monitor.js:5062 | ipc_result | ✓ | — | — |
| `predictionObservation:recordPrediction` | `predictionObservation.recordPrediction` | src/renderer/pages/page-ml-monitor.js:5045 | ipc_result | ✓ | — | — |
| `predictionObservation:summaryForTask` | `predictionObservation.summaryForTask` | src/renderer/pages/page-decision-center.js:613 | ipc_result | ✓ | — | — |

### `process`（40 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `process:backfillFromHistorian` | `process.backfillFromHistorian` | src/renderer/pages/page-task-data-editor.js:3459 | ipc_result | ✓ | — | — |
| `process:checkFieldDesensitization` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:clearTaskSection` | `process.clearTaskSection` | src/renderer/pages/page-task-data-editor.js:3248 | raw_or_unknown | — | — | — |
| `process:createCatalogMetric` | `process.createCatalogMetric` | src/renderer/pages/page-process-graph.js:6103 | raw_or_unknown | — | — | — |
| `process:createRawMaterialCatalog` | `process.createRawMaterialCatalog` | src/renderer/pages/page-process-graph.js:6020<br>src/renderer/pages/page-task-data-editor.js:3324 | raw_or_unknown | — | — | — |
| `process:deleteCatalogMetric` | `process.deleteCatalogMetric` | src/renderer/pages/page-process-graph.js:6114 | raw_or_unknown | — | — | — |
| `process:deleteDeviceArea` | `process.deleteDeviceArea` | src/renderer/pages/page-task-data-editor.js:3228 | raw_or_unknown | — | — | — |
| `process:deleteEvent` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:deleteLagConfig` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:deleteProductResultValue` | `process.deleteProductResultValue` | src/renderer/pages/page-task-data-editor.js:2971 | raw_or_unknown | — | — | — |
| `process:deleteRawMaterial` | `process.deleteRawMaterial` | src/renderer/pages/page-task-data-editor.js:3201 | raw_or_unknown | — | — | — |
| `process:deleteRawMaterialCatalog` | `process.deleteRawMaterialCatalog` | src/renderer/pages/page-process-graph.js:6033<br>src/renderer/pages/page-task-data-editor.js:3350 | raw_or_unknown | — | — | — |
| `process:deleteRawMaterialMetricValue` | `process.deleteRawMaterialMetricValue` | src/renderer/pages/page-task-data-editor.js:3211 | raw_or_unknown | — | — | — |
| `process:getHistoricalParamStats` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:importSubgraph` | `process.importSubgraph` | src/renderer/pages/page-process-graph.js:1224<br>src/renderer/pages/page-task-data-editor.js:2299 | raw_or_unknown | — | — | — |
| `process:listCatalogMetrics` | `process.listCatalogMetrics` | src/renderer/pages/page-process-graph.js:6063<br>src/renderer/pages/page-process-graph.js:6106<br>src/renderer/pages/page-process-graph.js:6116<br>src/renderer/pages/page-task-data-editor.js:3170 | raw_or_unknown | — | — | — |
| `process:listDataQualityFlags` | `process.listDataQualityFlags` | src/renderer/pages/page-task-data-editor.js:2505 | raw_or_unknown | — | — | — |
| `process:listEvents` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:listFieldTemplates` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:listLagConfigs` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:listRawMaterialCatalog` | `process.listRawMaterialCatalog` | src/renderer/pages/page-process-graph.js:5940<br>src/renderer/pages/page-task-data-editor.js:3109<br>src/renderer/pages/page-task-data-editor.js:3261<br>src/renderer/pages/page-task-data-editor.js:3326<br>src/renderer/pages/page-task-data-editor.js:3334<br>src/renderer/pages/page-task-data-editor.js:3352 | raw_or_unknown | — | — | — |
| `process:saveDataQualityFlag` | `process.saveDataQualityFlag` | src/renderer/pages/page-task-data-editor.js:2604 | raw_or_unknown | — | — | — |
| `process:saveDeviceAreas` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveEvent` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveLagConfig` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveMetricValues` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveProcessStages` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveProcessUnits` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveProductResultValues` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveRawMaterial` | `process.saveRawMaterial` | src/renderer/pages/page-task-data-editor.js:3161 | raw_or_unknown | — | — | — |
| `process:saveRawMaterialMetrics` | `process.saveRawMaterialMetrics` | src/renderer/pages/page-task-data-editor.js:3182 | raw_or_unknown | — | — | — |
| `process:saveStageResultValues` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:updateCatalogMetric` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:updateLagConfig` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:updateMetricValue` | `process.updateMetricValue` | src/renderer/pages/page-task-data-editor.js:3373<br>src/renderer/pages/page-task-data-editor.js:3380<br>src/renderer/pages/page-task-data-editor.js:3404 | raw_or_unknown | — | — | — |
| `process:updateProductMetricValue` | `process.updateProductMetricValue` | src/renderer/pages/page-task-data-editor.js:3806 | raw_or_unknown | — | — | — |
| `process:updateRawMaterialCatalog` | `process.updateRawMaterialCatalog` | src/renderer/pages/page-process-graph.js:6015<br>src/renderer/pages/page-task-data-editor.js:3333 | raw_or_unknown | — | — | — |
| `process:updateRawMaterialMetricValue` | `process.updateRawMaterialMetricValue` | src/renderer/pages/page-task-data-editor.js:3362<br>src/renderer/pages/page-task-data-editor.js:3364<br>src/renderer/pages/page-task-data-editor.js:3478 | raw_or_unknown | — | — | — |
| `process:updateStageResultValue` | `process.updateStageResultValue` | src/renderer/pages/page-task-data-editor.js:3797 | raw_or_unknown | — | — | — |
| `process:valueSanityCheck` | `process.valueSanityCheck` | src/renderer/pages/page-task-data-editor.js:3905 | raw_or_unknown | — | — | — |

### `productionEvidence`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `productionEvidence:assess` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `productionEvidence:get` | `productionEvidence.get` | src/renderer/pages/page-decision-center.js:635 | ipc_result | ✓ | — | — |
| `productionEvidence:listByTask` | `productionEvidence.listByTask` | src/renderer/pages/page-decision-center.js:611 | ipc_result | ✓ | — | — |
| `productionEvidence:snapshot` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | ✓ | consume(production.evidence.snapshot) |

### `prompt`（17 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `prompt:activateVersion` | `prompt.activateVersion` | src/renderer/pages/page-prompt-center.js:204 | ipc_result | — | ✓ | consume(prompt.activate); policy(prompt.activate) |
| `prompt:canDeleteVersion` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:createVersion` | `prompt.createVersion` | src/renderer/pages/page-prompt-center.js:403 | ipc_result | — | — | — |
| `prompt:deleteVersion` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:getActiveTemplate` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:getProcessDomainBlock` | `prompt.getProcessDomainBlock` | src/renderer/pages/page-prompt-center.js:421 | ipc_result | — | — | — |
| `prompt:getTemplateDetail` | `prompt.getTemplateDetail` | src/renderer/pages/page-prompt-center.js:38<br>src/renderer/pages/page-prompt-center.js:98 | raw_or_unknown | — | — | — |
| `prompt:getUsageByTask` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:getVersionDetail` | `prompt.getVersionDetail` | src/renderer/pages/page-prompt-center.js:213<br>src/renderer/pages/page-prompt-center.js:259<br>src/renderer/pages/page-prompt-center.js:260<br>src/renderer/pages/page-prompt-center.js:356 | raw_or_unknown | — | — | — |
| `prompt:getVersionWinRates` | `prompt.getVersionWinRates` | src/renderer/pages/page-prompt-center.js:104 | raw_or_unknown | — | — | — |
| `prompt:isSeedVersion` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:listTemplates` | `prompt.listTemplates` | src/renderer/app.js:1968<br>src/renderer/pages/page-prompt-center.js:8<br>src/renderer/pages/page-settings.js:1811 | raw_or_unknown | — | — | — |
| `prompt:listVersions` | `prompt.listVersions` | src/renderer/pages/page-prompt-center.js:40<br>src/renderer/pages/page-prompt-center.js:100 | raw_or_unknown | — | — | — |
| `prompt:renderPreview` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:renderTemplate` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:rollbackVersion` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | ✓ | consume(prompt.activate); policy(prompt.activate) |
| `prompt:setProcessDomainBlock` | `prompt.setProcessDomainBlock` | src/renderer/pages/page-prompt-center.js:498 | ipc_result | — | — | — |

### `prop`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `prop:deleteCorrelation` | `prop.deleteCorrelation` | src/renderer/pages/process-graph/dict-unit-property-tab.js:272 | ipc_result | — | — | — |
| `prop:listCorrelations` | `prop.listCorrelations` | src/renderer/pages/page-process-graph.js:7088 | ipc_result | — | — | — |
| `prop:lookup` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `prop:upsertCorrelation` | `prop.upsertCorrelation` | src/renderer/pages/process-graph/dict-unit-property-tab.js:210<br>src/renderer/pages/process-graph/dict-unit-property-tab.js:251 | ipc_result | — | — | — |

### `provenance`（7 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `provenance:get` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `provenance:ofEntity` | `provenance.ofEntity` | src/renderer/pages/evidence-drawer.js:369 | ipc_result | ✓ | — | — |
| `provenance:record` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `provenance:recordConsumption` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `provenance:recordTransformation` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `provenance:traceBack` | `provenance.traceBack` | src/renderer/pages/evidence-drawer.js:374 | ipc_result | ✓ | — | — |
| `provenance:traceForward` | `provenance.traceForward` | src/renderer/pages/evidence-drawer.js:375 | ipc_result | ✓ | — | — |

### `rag`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `rag:distillRule` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `rag:rebuild` | `rag.rebuild` | src/renderer/pages/page-ml-monitor.js:3761 | ipc_result | — | — | — |
| `rag:retrieve` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `rag:status` | `rag.status` | src/renderer/pages/page-ml-monitor.js:3694 | ipc_result | — | — | — |

### `recommendation`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `recommendation:buildActionPackage` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `recommendation:decide` | `recommendation.decide` | src/renderer/pages/page-decision-center.js:1315 | raw_or_unknown | — | — | — |
| `recommendation:decideBatch` | `recommendation.decideBatch` | src/renderer/pages/page-decision-center.js:1391 | ipc_result | — | — | — |
| `recommendation:getActionPackage` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `recommendation:getDetail` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `recommendation:getFeedbacks` | `recommendation.getFeedbacks` | src/renderer/pages/page-task-center.js:2243 | raw_or_unknown | — | — | — |
| `recommendation:listByTask` | `recommendation.listByTask` | src/renderer/pages/page-decision-center.js:603<br>src/renderer/pages/page-feedback-center.js:409<br>src/renderer/pages/page-task-center.js:2242 | raw_or_unknown | — | — | — |
| `recommendation:saveFeedback` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |

### `recommendationEffectiveness`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `recommendationEffectiveness:list` | `recommendationEffectiveness.list` | src/renderer/pages/page-feedback-center.js:411 | ipc_result | ✓ | — | — |
| `recommendationEffectiveness:prefillImported` | `recommendationEffectiveness.prefillImported` | src/renderer/pages/page-feedback-center.js:415 | ipc_result | ✓ | — | — |
| `recommendationEffectiveness:upsert` | `recommendationEffectiveness.upsert` | src/renderer/pages/page-feedback-center.js:447 | ipc_result | ✓ | — | — |

### `reconciliation`（6 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `reconciliation:approveModel` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | ✓ | consume(graph.edit) |
| `reconciliation:getModel` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `reconciliation:listModels` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `reconciliation:listRuns` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `reconciliation:run` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `reconciliation:saveModel` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | ✓ | consume(graph.edit) |

### `report`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `report:exportDoc` | `report.exportDoc` / `report.exportDocRegistered` | src/renderer/pages/audit-compliance.js:109<br>src/renderer/pages/page-scaleup-center.js:1149<br>src/renderer/pages/page-case-review.js:394<br>src/renderer/pages/page-task-center.js:2362 | raw_or_unknown | — | — | — |
| `report:exportPdf` | `report.exportPdf` / `report.exportPdfRegistered` | src/renderer/pages/audit-compliance.js:109<br>src/renderer/pages/page-scaleup-center.js:1148<br>src/renderer/pages/page-task-center.js:2334 | raw_or_unknown | — | — | — |
| `report:pickAndVerify` | `report.pickAndVerify` | src/renderer/pages/page-task-center.js:2301 | ipc_result | ✓ | — | — |

### `routing`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `routing:getConfig` | `routing.getConfig` | src/renderer/pages/page-settings.js:999<br>src/renderer/pages/page-task-center.js:1384 | ipc_result | — | — | — |
| `routing:getModeStatus` | `routing.getModeStatus` | src/renderer/pages/page-context-view.js:105 | ipc_result | — | — | — |
| `routing:setConfig` | `routing.setConfig` | src/renderer/app.js:3026 | ipc_result | — | ✓ | consume(setting.setMultiple) |

### `rule`（25 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `rule:confirmDraftRule` | `rule.confirmDraftRule` | src/renderer/pages/page-rules-center.js:576 | ipc_result | — | ✓ | policy(rule:confirmDraftRule); high_risk_op(channel-as-op) |
| `rule:countDraftRules` | `rule.countDraftRules` | src/renderer/pages/page-dashboard.js:1003<br>src/renderer/pages/page-rules-center.js:109 | ipc_result | — | — | — |
| `rule:createCaseReviewFromTask` | `rule.createCaseReviewFromTask` | src/renderer/pages/page-case-review.js:547 | raw_or_unknown | — | — | — |
| `rule:createConstraintRule` | `rule.createConstraintRule` | src/renderer/pages/page-rules-center.js:431 | ipc_result | — | ✓ | policy(rule.expression.edit) |
| `rule:createExpertExperience` | `rule.createExpertExperience` | src/renderer/pages/page-experience-center.js:259 | raw_or_unknown | — | — | — |
| `rule:deleteCaseReview` | `rule.deleteCaseReview` | src/renderer/pages/page-case-review.js:699 | raw_or_unknown | — | — | — |
| `rule:deleteConstraintRule` | `rule.deleteConstraintRule` | src/renderer/pages/page-rules-center.js:562 | ipc_result | — | ✓ | policy(rule:deleteConstraintRule); high_risk_op(channel-as-op) |
| `rule:deleteExpertExperience` | `rule.deleteExpertExperience` | src/renderer/pages/page-experience-center.js:341 | ipc_result | — | ✓ | policy(rule:deleteExpertExperience); high_risk_op(channel-as-op) |
| `rule:deleteExpressionRule` | `rule.deleteExpressionRule` | src/renderer/pages/page-rules-center.js:823 | ipc_result | — | ✓ | policy(rule:deleteExpressionRule); high_risk_op(channel-as-op) |
| `rule:exportConstraintRules` | `rule.exportConstraintRules` | src/renderer/pages/page-rules-center.js:604 | raw_or_unknown | — | — | — |
| `rule:getCaseReviewDetail` | `rule.getCaseReviewDetail` | src/renderer/pages/page-case-review.js:556 | raw_or_unknown | — | — | — |
| `rule:getConstraintRuleDetail` | `rule.getConstraintRuleDetail` | src/renderer/pages/page-rules-center.js:442<br>src/renderer/pages/page-rules-center.js:484 | raw_or_unknown | — | — | — |
| `rule:getExpertExperienceDetail` | `rule.getExpertExperienceDetail` | src/renderer/pages/page-experience-center.js:303 | raw_or_unknown | — | — | — |
| `rule:ignoreDraftRule` | `rule.ignoreDraftRule` | src/renderer/pages/page-rules-center.js:594 | ipc_result | — | ✓ | policy(rule:ignoreDraftRule); high_risk_op(channel-as-op) |
| `rule:importConstraintRules` | `rule.importConstraintRules` | src/renderer/pages/page-rules-center.js:665 | ipc_result | — | ✓ | policy(rule:importConstraintRules); high_risk_op(channel-as-op) |
| `rule:listCaseReviews` | `rule.listCaseReviews` | src/renderer/pages/page-case-review.js:170<br>src/renderer/pages/page-case-review.js:493 | raw_or_unknown | — | — | — |
| `rule:listConstraintRules` | `rule.listConstraintRules` | src/renderer/pages/command-palette.js:107<br>src/renderer/pages/page-dashboard.js:1031<br>src/renderer/pages/page-rules-center.js:108<br>src/renderer/pages/page-rules-center.js:289 | raw_or_unknown | — | — | — |
| `rule:listExpertExperiences` | `rule.listExpertExperiences` | src/renderer/pages/page-experience-center.js:30 | raw_or_unknown | — | — | — |
| `rule:listExpressionRules` | `rule.listExpressionRules` | src/renderer/pages/page-rules-center.js:713 | ipc_result | — | — | — |
| `rule:markCaseAsGoldenTask` | `rule.markCaseAsGoldenTask` | src/renderer/pages/page-case-review.js:661 | ipc_result | — | ✓ | policy(rule:markCaseAsGoldenTask); high_risk_op(channel-as-op) |
| `rule:previewConstraintRulesImport` | `rule.previewConstraintRulesImport` | src/renderer/pages/page-rules-center.js:619 | ipc_result | ✓ | — | — |
| `rule:saveExpressionRule` | `rule.saveExpressionRule` | src/renderer/pages/page-rules-center.js:811<br>src/renderer/pages/page-rules-center.js:1207 | ipc_result | — | ✓ | consume(rule.expression.edit); policy(rule.expression.edit) |
| `rule:updateCaseReview` | `rule.updateCaseReview` | src/renderer/pages/page-case-review.js:673<br>src/renderer/pages/page-case-review.js:686 | raw_or_unknown | — | — | — |
| `rule:updateConstraintRule` | `rule.updateConstraintRule` | src/renderer/pages/page-rules-center.js:538<br>src/renderer/pages/page-rules-center.js:550 | ipc_result | ✓ | ✓ | policy(rule.expression.edit) |
| `rule:updateExpertExperience` | `rule.updateExpertExperience` | src/renderer/pages/page-experience-center.js:328 | raw_or_unknown | — | — | — |

### `rulecheck`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `rule:checkMLOutput` | `rulecheck.checkMLOutput` | src/renderer/pages/page-decision-center.js:703 | raw_or_unknown | — | — | — |
| `rule:checkRestored` | `rulecheck.checkRestored` | src/renderer/pages/page-decision-center.js:709 | raw_or_unknown | — | — | — |

### `runtime`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `runtime:getMode` | `runtime.getMode` | src/renderer/app.js:2281<br>src/renderer/pages/page-task-center.js:475 | ipc_result | ✓ | — | — |
| `runtime:listProfiles` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `runtime:switchMode` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | ✓ | consume(runtime.switchMode) |

### `sandbox`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `sandbox:enter` | `sandbox.enter` | src/renderer/pages/page-settings.js:339 | ipc_result | — | — | — |
| `sandbox:exit` | `sandbox.exit` | src/renderer/pages/page-settings.js:358 | ipc_result | — | ✓ | consume(sandbox.wipe) |
| `sandbox:getStatus` | `sandbox.getStatus` | src/renderer/app.js:2244<br>src/renderer/app.js:2545<br>src/renderer/pages/page-context-view.js:106<br>src/renderer/pages/page-settings.js:274<br>src/renderer/pages/page-training-center.js:270 | ipc_result | — | — | — |

### `scaleup`（33 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `mechanism:delete` | `scaleup.mechanismDelete` | src/renderer/pages/page-scaleup-center.js:2578 | ipc_result | — | — | — |
| `mechanism:list` | `scaleup.mechanismList` | src/renderer/pages/page-scaleup-center.js:2258 | ipc_result | — | — | — |
| `mechanism:resetBuiltins` | `scaleup.mechanismResetBuiltins` | src/renderer/pages/page-scaleup-center.js:2589 | ipc_result | — | — | — |
| `mechanism:save` | `scaleup.mechanismSave` | src/renderer/pages/page-scaleup-center.js:2545<br>src/renderer/pages/page-scaleup-center.js:2567 | ipc_result | — | — | — |
| `scaleup:archiveProject` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `scaleup:assessEcon` | `scaleup.assessEcon` | src/renderer/pages/page-scaleup-center.js:2099 | ipc_result | — | — | — |
| `scaleup:assessRisk` | `scaleup.assessRisk` | src/renderer/pages/page-scaleup-center.js:1635 | ipc_result | — | — | — |
| `scaleup:completeProject` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `scaleup:confirmFieldMapping` | `scaleup.confirmFieldMapping` | src/renderer/pages/page-scaleup-center.js:2026 | ipc_result | ✓ | ✓ | policy(scaleup.edit); executePolicy |
| `scaleup:createProject` | `scaleup.createProject` | src/renderer/pages/page-scaleup-center.js:1793 | ipc_result | ✓ | ✓ | policy(scaleup.edit); executePolicy |
| `scaleup:crossScope` | `scaleup.crossScope` | src/renderer/pages/page-scaleup-center.js:887 | ipc_result | ✓ | — | — |
| `scaleup:deleteProject` | `scaleup.deleteProject` | src/renderer/pages/page-scaleup-center.js:564 | ipc_result | — | — | — |
| `scaleup:diffTopology` | `scaleup.diffTopology` | src/renderer/pages/page-scaleup-center.js:1326 | ipc_result | — | — | — |
| `scaleup:exportFeasibilityReport` | `scaleup.exportFeasibilityReport` | src/renderer/pages/page-scaleup-center.js:1143 | ipc_result | — | — | — |
| `scaleup:familySummary` | `scaleup.familySummary` | src/renderer/pages/page-dashboard.js:848<br>src/renderer/pages/page-scaleup-center.js:948 | ipc_result | — | — | — |
| `scaleup:getActualCandidates` | `scaleup.getActualCandidates` | src/renderer/pages/page-scaleup-center.js:1072 | ipc_result | — | — | — |
| `scaleup:getDeletionDisposition` | `scaleup.getDeletionDisposition` | src/renderer/pages/page-scaleup-center.js:536<br>src/renderer/pages/page-scaleup-center.js:2125 | ipc_result | ✓ | — | — |
| `scaleup:getLevelCurrentValues` | `scaleup.getLevelCurrentValues` | src/renderer/pages/page-scaleup-center.js:671 | ipc_result | — | — | — |
| `scaleup:getProject` | `scaleup.getProject` | src/renderer/pages/page-scaleup-center.js:203<br>src/renderer/pages/scaleup-api.js:7 | ipc_result | — | — | — |
| `scaleup:globalSensitivity` | `scaleup.globalSensitivity` | src/renderer/pages/page-scaleup-center.js:1641 | ipc_result | — | — | — |
| `scaleup:listBasisTasks` | `scaleup.listBasisTasks` | src/renderer/pages/page-scaleup-center.js:703 | ipc_result | — | — | — |
| `scaleup:listFamilyTags` | `scaleup.listFamilyTags` | src/renderer/pages/page-scaleup-center.js:954 | ipc_result | — | — | — |
| `scaleup:listFieldMappings` | `scaleup.listFieldMappings` | src/renderer/pages/page-scaleup-center.js:1917 | ipc_result | ✓ | — | — |
| `scaleup:listProjects` | `scaleup.listProjects` | src/renderer/pages/page-scaleup-center.js:200<br>src/renderer/pages/scaleup-api.js:6 | ipc_result | — | — | — |
| `scaleup:listRuns` | `scaleup.listRuns` | src/renderer/pages/page-scaleup-center.js:782<br>src/renderer/pages/page-scaleup-center.js:949<br>src/renderer/pages/page-scaleup-center.js:1360<br>src/renderer/pages/page-scaleup-center.js:1675<br>src/renderer/pages/scaleup-api.js:8 | ipc_result | — | — | — |
| `scaleup:projectSummary` | `scaleup.projectSummary` | src/renderer/pages/page-scaleup-center.js:256<br>src/renderer/pages/page-scaleup-center.js:486<br>src/renderer/pages/page-scaleup-center.js:783<br>src/renderer/pages/page-scaleup-center.js:1361<br>src/renderer/pages/page-scaleup-center.js:1677 | ipc_result | — | — | — |
| `scaleup:recordActuals` | `scaleup.recordActuals` | src/renderer/pages/page-scaleup-center.js:1113 | ipc_result | — | — | — |
| `scaleup:rejectFieldMapping` | `scaleup.rejectFieldMapping` | src/renderer/pages/page-scaleup-center.js:2037 | ipc_result | ✓ | ✓ | policy(scaleup.edit); executePolicy |
| `scaleup:run` | `scaleup.run` | src/renderer/pages/page-scaleup-center.js:2065 | ipc_result | ✓ | ✓ | policy(scaleup.edit); executePolicy |
| `scaleup:setFamilyTag` | `scaleup.setFamilyTag` | src/renderer/pages/page-scaleup-center.js:927 | ipc_result | — | — | — |
| `scaleup:setFieldMapping` | `scaleup.setFieldMapping` | src/renderer/pages/page-scaleup-center.js:1990 | ipc_result | ✓ | ✓ | policy(scaleup.edit); executePolicy |
| `scaleup:suggestFieldMappings` | `scaleup.suggestFieldMappings` | src/renderer/pages/page-scaleup-center.js:2005 | ipc_result | ✓ | ✓ | policy(scaleup.edit); executePolicy |
| `scaleup:upsertLevel` | `scaleup.upsertLevel` | src/renderer/pages/page-scaleup-center.js:1863 | ipc_result | ✓ | ✓ | policy(scaleup.edit); executePolicy |

### `setting`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `setting:clearDatabase` | `setting.clearDatabase` | src/renderer/pages/page-settings.js:1991 | ipc_result | — | ✓ | consume(setting.clearDatabase) |
| `setting:getSuperDevPasswordStatus` | `setting.getSuperDevPasswordStatus` | src/renderer/pages/page-settings.js:1869 | raw_or_unknown | — | — | — |
| `setting:selectDirectory` | `setting.selectDirectory` | src/renderer/pages/page-backup.js:518<br>src/renderer/pages/page-backup.js:716 | raw_or_unknown | — | — | — |
| `setting:setSuperDevPassword` | `setting.setSuperDevPassword` | src/renderer/pages/page-settings.js:1942 | ipc_result | — | ✓ | consume(setting.setSuperDevPassword) |

### `settingsControl`（17 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `settingsControl:getBackupPolicy` | `settingsControl.getBackupPolicy` | src/renderer/pages/page-backup.js:15<br>src/renderer/pages/page-backup.js:728 | ipc_result | ✓ | — | — |
| `settingsControl:getCanaryMode` | `settingsControl.getCanaryMode` | src/renderer/pages/page-audit-center.js:155 | ipc_result | ✓ | — | — |
| `settingsControl:getCorpusQualityWeights` | `settingsControl.getCorpusQualityWeights` | src/renderer/pages/page-audit-center.js:2146 | ipc_result | ✓ | — | — |
| `settingsControl:getDagFusionEnabled` | `settingsControl.getDagFusionEnabled` | src/renderer/pages/ml-monitor/dag-causal-tab.js:40 | ipc_result | ✓ | — | — |
| `settingsControl:getNodeCodeRule` | `settingsControl.getNodeCodeRule` | src/renderer/pages/page-process-graph.js:5268 | ipc_result | ✓ | — | — |
| `settingsControl:getPreference` | `settingsControl.getPreference` | src/renderer/app.js:3096<br>src/renderer/app.js:3136<br>src/renderer/app.js:3286<br>src/renderer/app.js:3306<br>src/renderer/pages/page-decision-center.js:2479<br>src/renderer/pages/page-ml-monitor.js:84<br>…共 12 处 | ipc_result | ✓ | — | — |
| `settingsControl:listPreferences` | `settingsControl.listPreferences` | src/renderer/app.js:1934<br>src/renderer/app.js:2790<br>src/renderer/pages/page-data-gateway.js:1296<br>src/renderer/pages/page-settings.js:50 | ipc_result | ✓ | — | — |
| `settingsControl:migrateSecrets` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `settingsControl:rotateSecrets` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | — | — |
| `settingsControl:setBackupPolicy` | `settingsControl.setBackupPolicy` | src/renderer/pages/page-backup.js:743 | ipc_result | ✓ | ✓ | policy(settings.control.admin) |
| `settingsControl:setCanaryMode` | `settingsControl.setCanaryMode` | src/renderer/pages/page-audit-center.js:1457 | ipc_result | ✓ | ✓ | policy(settings.control.admin) |
| `settingsControl:setCorpusQualityWeights` | `settingsControl.setCorpusQualityWeights` | src/renderer/pages/page-audit-center.js:2171 | ipc_result | ✓ | ✓ | policy(settings.control.admin) |
| `settingsControl:setDagFusionEnabled` | `settingsControl.setDagFusionEnabled` | src/renderer/pages/ml-monitor/dag-causal-tab.js:120 | ipc_result | ✓ | ✓ | policy(settings.control.admin) |
| `settingsControl:setDpBudgetLimit` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | ✓ | ✓ | policy(settings.control.admin) |
| `settingsControl:setNodeCodeRule` | `settingsControl.setNodeCodeRule` | src/renderer/pages/page-process-graph.js:5390<br>src/renderer/pages/page-process-graph.js:5406 | ipc_result | ✓ | ✓ | policy(settings.control.admin) |
| `settingsControl:setPreference` | `settingsControl.setPreference` | src/renderer/app.js:3073<br>src/renderer/app.js:3079<br>src/renderer/app.js:3087<br>src/renderer/app.js:3236<br>src/renderer/app.js:3275<br>src/renderer/app.js:3299<br>…共 10 处 | ipc_result | ✓ | — | — |
| `settingsControl:setPreferences` | `settingsControl.setPreferences` | src/renderer/pages/page-data-gateway.js:1372 | ipc_result | ✓ | — | — |

### `sop`（7 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `sop:createRevision` | `sop.createRevision` | src/renderer/pages/page-case-review.js:412 | ipc_result | — | — | — |
| `sop:generate` | `sop.generate` | src/renderer/pages/page-case-review.js:385 | ipc_result | — | — | — |
| `sop:get` | `sop.get` | src/renderer/pages/page-case-review.js:443 | ipc_result | — | — | — |
| `sop:issue` | `sop.issue` | src/renderer/pages/page-case-review.js:402 | ipc_result | — | — | — |
| `sop:list` | `sop.list` | src/renderer/pages/page-case-review.js:366 | ipc_result | — | — | — |
| `sop:reportHtml` | `sop.reportHtml` | src/renderer/pages/page-case-review.js:392 | ipc_result | — | — | — |
| `sop:update` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `sourceProfile`（9 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `sourceProfile:bindHeaderFingerprint` | `sourceProfile.bindHeaderFingerprint` | src/renderer/pages/data-gateway/operator-import-panel.js:1035 | ipc_result | ✓ | — | — |
| `sourceProfile:confirmOperatorMappings` | `sourceProfile.confirmOperatorMappings` | src/renderer/pages/data-gateway/operator-import-panel.js:974 | ipc_result | ✓ | ✓ | consume(historian.import) |
| `sourceProfile:disable` | `sourceProfile.disable` | src/renderer/pages/data-gateway/source-onboarding-studio.js:605 | ipc_result | ✓ | — | — |
| `sourceProfile:list` | `sourceProfile.list` | src/renderer/pages/data-gateway/source-onboarding-studio.js:148 | ipc_result | ✓ | — | — |
| `sourceProfile:listLegacyExactMappings` | `sourceProfile.listLegacyExactMappings` | src/renderer/pages/data-gateway/source-onboarding-studio.js:157 | ipc_result | ✓ | — | — |
| `sourceProfile:listMappingRevocations` | `sourceProfile.listMappingRevocations` | src/renderer/pages/data-gateway/source-onboarding-studio.js:1168 | ipc_result | ✓ | — | — |
| `sourceProfile:publish` | `sourceProfile.publish` | src/renderer/pages/data-gateway/source-onboarding-studio.js:587 | ipc_result | ✓ | — | — |
| `sourceProfile:revokeMappingRevision` | `sourceProfile.revokeMappingRevision` | src/renderer/pages/data-gateway/source-onboarding-studio.js:1209 | ipc_result | ✓ | — | — |
| `sourceProfile:saveDraft` | `sourceProfile.saveDraft` | src/renderer/pages/data-gateway/source-onboarding-studio.js:564 | ipc_result | ✓ | — | — |

### `task`（22 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `task:archive` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `task:clone` | `task.clone` | src/renderer/pages/page-task-center.js:975 | raw_or_unknown | — | — | — |
| `task:create` | `task.create` | src/renderer/pages/page-task-center.js:668 | ipc_result | — | — | — |
| `task:createFromProductionBatch` | `task.createFromProductionBatch` | src/renderer/pages/data-gateway/pipeline-batch-list.js:462<br>src/renderer/pages/page-task-center.js:609 | ipc_result | ✓ | — | — |
| `task:delete` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | ✓ | consume(task:delete); high_risk_op(channel-as-op) |
| `task:deleteWithCascade` | `task.deleteWithCascade` | src/renderer/pages/page-task-center.js:1146 | ipc_result | — | ✓ | consume(task:deleteWithCascade); high_risk_op(channel-as-op) |
| `task:getByCode` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `task:getById` | `task.getById` | src/renderer/pages/page-decision-center.js:604<br>src/renderer/pages/page-decision-center.js:1362<br>src/renderer/pages/page-task-center.js:987<br>src/renderer/pages/page-task-center.js:2031<br>src/renderer/pages/page-task-center.js:2240 | raw_or_unknown | — | — | — |
| `task:getDetail` | `task.getDetail` | src/renderer/pages/page-ml-monitor.js:3933<br>src/renderer/pages/page-task-center.js:704<br>src/renderer/pages/page-task-center.js:2241<br>src/renderer/pages/page-task-data-editor.js:398<br>src/renderer/pages/page-task-data-editor.js:470<br>src/renderer/pages/page-task-data-editor.js:494<br>…共 10 处 | raw_or_unknown | — | — | — |
| `task:handoffImportedReceipt` | `task.handoffImportedReceipt` | src/renderer/pages/data-gateway/operator-import-panel.js:1158 | ipc_result | ✓ | — | — |
| `task:list` | `task.list` | src/renderer/app.js:1821<br>src/renderer/pages/command-palette.js:92<br>src/renderer/pages/data-gateway/operator-import-panel.js:192<br>src/renderer/pages/data-gateway/operator-import-panel.js:1130<br>src/renderer/pages/onboarding-wizard.js:34<br>src/renderer/pages/page-audit-center.js:150<br>…共 22 处 | raw_or_unknown | — | — | — |
| `task:listArchived` | — | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `task:listSoftArchived` | `task.listSoftArchived` | src/renderer/pages/page-recycle-bin.js:34 | raw_or_unknown | — | — | — |
| `task:previewDeleteImpact` | `task.previewDeleteImpact` | src/renderer/pages/page-task-center.js:1103 | ipc_result | ✓ | — | — |
| `task:previewFromProductionBatch` | `task.previewFromProductionBatch` | src/renderer/pages/data-gateway/pipeline-batch-list.js:339 | ipc_result | ✓ | — | — |
| `task:receiveOfflineResult` | `task.receiveOfflineResult` | src/renderer/pages/page-task-center.js:2197 | raw_or_unknown | — | — | — |
| `task:restoreArchived` | `task.restoreArchived` | src/renderer/pages/page-task-center.js:1183 | raw_or_unknown | — | — | — |
| `task:saveLocalNotes` | `task.saveLocalNotes` | src/renderer/pages/page-task-data-editor.js:1957 | ipc_result | — | — | — |
| `task:setUnread` | `task.setUnread` | src/renderer/pages/page-decision-center.js:599<br>src/renderer/pages/page-decision-center.js:1636<br>src/renderer/pages/page-task-center.js:699<br>src/renderer/pages/page-task-center.js:2233 | raw_or_unknown | — | — | — |
| `task:softArchive` | `task.softArchive` | src/renderer/pages/page-task-center.js:1030 | raw_or_unknown | — | — | — |
| `task:transition` | `task.transition` | src/renderer/pages/page-decision-center.js:1365<br>src/renderer/pages/page-task-center.js:989<br>src/renderer/pages/page-task-center.js:1304<br>src/renderer/pages/page-task-center.js:1654<br>src/renderer/pages/page-task-center.js:1827<br>src/renderer/pages/page-task-center.js:1863<br>…共 10 处 | raw_or_unknown | — | — | — |
| `task:update` | `task.update` | src/renderer/pages/page-task-center.js:1807<br>src/renderer/pages/page-task-data-editor.js:437<br>src/renderer/pages/page-task-data-editor.js:459 | raw_or_unknown | — | — | — |

### `template`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `template:exportTaskData` | `template.exportTaskData` | src/renderer/pages/page-task-data-editor.js:3838 | raw_or_unknown | — | — | — |
| `template:importTaskData` | `template.importTaskData` | src/renderer/pages/page-task-data-editor.js:3871 | raw_or_unknown | — | — | — |

### `trace`（9 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `trace:addEdge` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `trace:appendEvent` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `trace:deleteEdge` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `trace:down` | `trace.down` | src/renderer/pages/page-case-review.js:348 | ipc_result | — | — | — |
| `trace:impact` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `trace:listBatchCodes` | `trace.listCodes` | src/renderer/pages/page-case-review.js:296 | ipc_result | ✓ | — | — |
| `trace:listEvents` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `trace:seedAll` | `trace.seedAll` | src/renderer/pages/page-case-review.js:358 | ipc_result | — | — | — |
| `trace:up` | `trace.up` | src/renderer/pages/page-case-review.js:348 | ipc_result | — | — | — |

### `training`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `training:action` | `training.action` | src/renderer/pages/page-training-center.js:340 | ipc_result | — | — | — |
| `training:finish` | `training.finish` | src/renderer/pages/page-training-center.js:350 | ipc_result | — | — | — |
| `training:listSessions` | `training.listSessions` | src/renderer/pages/page-training-center.js:281 | ipc_result | — | — | — |
| `training:start` | `training.start` | src/renderer/pages/page-training-center.js:304<br>src/renderer/pages/page-training-center.js:317 | ipc_result | — | — | — |

### `unit`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `unit:add` | `unit.add` | src/renderer/pages/process-graph/dict-unit-property-tab.js:78 | ipc_result | — | ✓ | policy(graph.edit) |
| `unit:delete` | `unit.delete` | src/renderer/pages/process-graph/dict-unit-property-tab.js:88 | ipc_result | — | ✓ | policy(graph.edit) |
| `unit:listAll` | `unit.listAll` | src/renderer/pages/process-graph/dict-unit-property-tab.js:11 | ipc_result | — | — | — |
| `unit:listForSelect` | `unit.listForSelect` | src/renderer/app.js:2926 | ipc_result | — | — | — |

### `window`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `window:close` | `window.close` | src/renderer/pages/index-actions.js:28 | raw_or_unknown | — | — | — |
| `window:maximize` | `window.maximize` | src/renderer/pages/index-actions.js:27 | raw_or_unknown | — | — | — |
| `window:minimize` | `window.minimize` | src/renderer/pages/index-actions.js:26 | raw_or_unknown | — | — | — |

### `workflow`（1 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `workflow:submitExecutionFeedback` | `workflow.submitExecutionFeedback` | src/renderer/pages/page-decision-center.js:1772 | ipc_result | — | — | — |

## 三、101 个「preload 暴露但渲染端不消费」入口（评审专用，仅事实标注，不作删除结论）

来自 `ipc-contract-check.js` 的 `EXPOSED_API_WITHOUT_RENDERER` 警告（report-only，不影响 `ipc:contract` PASS）。
下表按域列出，并在仓库内 `scripts/ test/ docs/ src/main/ src/services/ ml/`（排除 preload.ts 与 handler 注册文件自身）搜索该 channel 字面量的其他引用，作为「谁在用」的事实线索。
**分类仅描述"在哪类文件中找到引用"，不代表可删除评估；"未发现仓库内其他引用"也不意味着应删除**（可能是预留接口/规划中功能/仅供未来 CDP 网关或外部集成调用），需人工逐条核实。

- 未消费入口总数：**0**（与 `ipc:contract` 活口径一致：0）
- 域分布：

| 域 | API | channel | 分类 | 仓库内其他引用 |
|---|---|---|---|---|
