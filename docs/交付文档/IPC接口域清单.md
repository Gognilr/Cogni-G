# IPC 接口域清单（P2-1 步骤 B）

> 由 `scripts/ipc-reference-gen.js` 从源码自动生成，**请勿手改**；`npm run ipc:reference` 刷新。
> 本文档只读分析产出，不改任何 `src/` 业务代码、不删任何接口、不表示"可删除"结论——分类评审是独立的下一步任务。

- 生成时间：2026-07-18T11:13:54.663Z
- 活口径基线（与 `npm run ipc:contract` 一致）：renderer 504 methods / 848 calls；preload 605；handlers 602；backend-only exceptions 1；exposed without renderer 101

## 〇、对账：域清单行数 vs. 602 个 handler

域清单以 `preload 暴露的 channel ∪ handler 注册的 channel` 为行的并集，逐行标注返回轨/schema/token。

- 域清单总行数：**602**
- 其中能匹配到 handler 的行数：**602**（应等于 handler 总数 602：实测 602）
- 无法匹配到 handler 的行数：**0**（正常应为 0——若非 0，说明该 channel 只有 preload 暴露但没有注册 handler，这是 `ipc:contract` 的 `PRELOAD_WITHOUT_HANDLER` 错误项，理论上已被门禁挡住，不应出现在绿色基线里）
- 差额来源说明：域清单行数按 **channel** 去重（1 channel = 1 行），而不是按 preload **method** 计（因为存在 4 个 channel-alias 例外——report:exportPdf、report:exportDoc、auth:hasUsers、graph:listAll——两个 method 共享同一个 handler，method 数会比 channel 数多；handler 数与 channel 数天然一一对应，故对账以 handler 数 602 为准）。

## 一、新旧双轨与 schema/Capability Token 分布统计

| 维度 | 数量 | 占比（/handlers=602）|
|---|---|---|
| 返回轨 = `ipc_result`（新轨，走 ipcOk/ipcErr/executePolicy） | 398 | 66.1% |
| 返回轨 = `raw_or_unknown`（旧轨，裸返回/未识别） | 204 | 33.9% |
| 返回轨 = `no_handler`（preload 暴露但无对应 handler，见下方对账） | 0 | — |
| 有 schema（handler 体内调用 `parseIpcInput(`） | 5 | 0.8% |
| 判定需要 Capability Token | 39 | 6.5% |

> **schema 判定方法论**：handler 回调体内直接调用 `parseIpcInput(` 记为有 schema；或 handler 使用 `executePolicy(...)` 包装（`src/main/ipc-policy.ts` 内 `executePolicy` 总是先调用 `parseIpcInput` 校验入参，只是该字面量不出现在调用方文本里）也记为有 schema。除此之外的直接 `zod`/`.safeParse(` 用法未纳入统计（当前仅 2 个非 executePolicy 文件直接使用 zod，占比极小）。
>
> **Token 判定方法论**（三种证据来源，命中任一即判定"需要"，详见每行 `token_evidence` 列）：
> 1. handler 体内直接调用 `consumeCapabilityOrErr(token, 'op', …)` 或 `capabilityManager.verify/consume(token, 'op'` ——记录被消费的 op；
> 2. channel 在 `src/main/ipc-capabilities.ts` 的 `IPC_POLICIES` 表中声明了 `capabilityOp`（`executePolicy` 场景，声明式）；
> 3. channel 字面量本身就是 `HIGH_RISK_OPS` 中的一个 op（少数高危 op 直接以 channel 名注册，如 `task:delete`）。
> 这是启发式判定（正则扫描 + 静态映射），非类型级证明；个别间接封装（如二级函数内部消费 token）可能漏判，域清单表逐行给出 `token_evidence`，供人工复核。

## 二、按业务域的接口清单

列说明：**域** / **channel** / **preload 方法** / **渲染端消费方**（file:line，可多个/无）/ **返回轨**（`ipc_result`=新轨，`raw_or_unknown`=旧轨，`no_handler`=无对应 handler）/ **schema**（是否过 `parseIpcInput`）/ **Token**（是否需 Capability Token，见证据列）。

### `app`（1 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `app:relaunch` | `app.relaunch` | src/renderer/pages/ml-build-capsule.js:287 | ipc_result | — | — | — |

### `attention`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `attention:getOutstanding` | `attention.getOutstanding` | src/renderer/app.js:1619<br>src/renderer/pages/page-attention-center.js:27<br>src/renderer/pages/page-attention-center.js:90 | ipc_result | — | — | — |
| `attention:setAck` | `attention.setAck` | src/renderer/pages/page-attention-center.js:230<br>src/renderer/pages/page-attention-center.js:247 | ipc_result | — | — | — |

### `audit`（27 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `audit:activateTemplateForTaskType` | `audit.activateTemplateForTaskType` | src/renderer/pages/page-audit-center.js:1694<br>src/renderer/pages/page-audit-center.js:1740<br>src/renderer/pages/page-audit-center.js:1781 | raw_or_unknown | — | — | — |
| `audit:complianceReportHtml` | `audit.complianceReportHtml` | src/renderer/pages/audit-compliance.js:95 | ipc_result | — | — | — |
| `audit:complianceStats` | `audit.complianceStats` | src/renderer/pages/audit-compliance.js:86 | ipc_result | — | — | — |
| `audit:computeKAnonymity` | `audit.computeKAnonymity` | src/renderer/pages/page-audit-center.js:1421<br>src/renderer/pages/page-task-center.js:435 | raw_or_unknown | — | — | — |
| `audit:computeReidentificationRisk` | `audit.computeReidentificationRisk` | src/renderer/pages/page-audit-center.js:1457 | raw_or_unknown | — | — | — |
| `audit:createDesensitizationRule` | `audit.createDesensitizationRule` | src/renderer/pages/page-audit-center.js:2004 | ipc_result | — | — | — |
| `audit:createStrategyTemplate` | `audit.createStrategyTemplate` | src/renderer/pages/page-audit-center.js:2044 | ipc_result | — | — | — |
| `audit:deactivateTemplateForTaskType` | `audit.deactivateTemplateForTaskType` | src/renderer/pages/page-audit-center.js:1703<br>src/renderer/pages/page-audit-center.js:1796 | raw_or_unknown | — | — | — |
| `audit:deleteDesensitizationRule` | `audit.deleteDesensitizationRule` | src/renderer/pages/page-audit-center.js:1215 | ipc_result | — | ✓ | consume(audit:deleteDesensitizationRule); high_risk_op(channel-as-op) |
| `audit:exportPdf` | `audit.exportPdf` | src/renderer/pages/page-task-center.js:665 | raw_or_unknown | — | — | — |
| `audit:getActiveTemplateForTaskType` | `audit.getActiveTemplateForTaskType` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `audit:getDpBudget` | `audit.getDpBudget` | src/renderer/pages/page-audit-center.js:1489<br>src/renderer/pages/page-context-view.js:104<br>src/renderer/pages/page-dashboard.js:926 | raw_or_unknown | — | — | — |
| `audit:getExternalCallAuditDetail` | `audit.getExternalCallAuditDetail` | src/renderer/pages/page-audit-center.js:1368 | raw_or_unknown | — | — | — |
| `audit:listAuditLogs` | `audit.listAuditLogs` | src/renderer/pages/page-audit-center.js:255 | raw_or_unknown | — | — | — |
| `audit:listAuditLogsByTask` | `audit.listAuditLogsByTask` | src/renderer/pages/page-task-data-editor.js:556 | raw_or_unknown | — | — | — |
| `audit:listDecisionSnapshots` | `audit.listDecisionSnapshots` | src/renderer/pages/page-decision-center.js:233<br>src/renderer/pages/page-task-center.js:628 | raw_or_unknown | — | — | — |
| `audit:listDesensitizationRules` | `audit.listDesensitizationRules` | src/renderer/pages/page-audit-center.js:216<br>src/renderer/pages/page-audit-center.js:2011 | raw_or_unknown | — | — | — |
| `audit:listExternalCallAudits` | `audit.listExternalCallAudits` | src/renderer/pages/page-audit-center.js:253 | raw_or_unknown | — | — | — |
| `audit:listStrategyTemplates` | `audit.listStrategyTemplates` | src/renderer/pages/page-audit-center.js:217<br>src/renderer/pages/page-audit-center.js:1713<br>src/renderer/pages/page-audit-center.js:2010 | raw_or_unknown | — | — | — |
| `audit:listTaskFieldMappings` | `audit.listTaskFieldMappings` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `audit:listTemplateActivations` | `audit.listTemplateActivations` | src/renderer/pages/page-audit-center.js:220 | raw_or_unknown | — | — | — |
| `audit:resetDpBudgetToday` | `audit.resetDpBudgetToday` | src/renderer/pages/page-audit-center.js:1529 | ipc_result | — | — | — |
| `audit:setDpBudgetLimit` | `audit.setDpBudgetLimit` | src/renderer/pages/page-audit-center.js:1520 | ipc_result | — | — | — |
| `audit:updateDesensitizationRule` | `audit.updateDesensitizationRule` | src/renderer/pages/page-audit-center.js:1200<br>src/renderer/pages/page-audit-center.js:1930 | ipc_result | — | — | — |
| `audit:updateStrategyTemplate` | `audit.updateStrategyTemplate` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `audit:upsertRuleForField` | `audit.upsertRuleForField` | src/renderer/pages/page-task-center.js:1321 | ipc_result | — | — | — |
| `audit:verifyChain` | `audit.verifyChain` | src/renderer/pages/page-audit-center.js:1390 | ipc_result | — | — | — |

### `auth`（13 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `auth:changeOwnPassword` | `auth.changeOwnPassword` | src/renderer/app.js:2856 | ipc_result | — | — | — |
| `auth:createInitialAdmin` | `auth.createInitialAdmin` | src/renderer/app.js:2061 | ipc_result | — | — | — |
| `auth:createUser` | `auth.createUser` | src/renderer/pages/page-settings.js:1307 | ipc_result | — | — | — |
| `auth:getCurrentUser` | `auth.getCurrentUser` | src/renderer/app.js:2356 | ipc_result | — | — | — |
| `auth:hasUsers` | `auth.hasUsers` / `auth.hasPassword` | src/renderer/app.js:1924 | raw_or_unknown | — | — | — |
| `auth:listUsers` | `auth.listUsers` | src/renderer/pages/page-settings.js:1243 | ipc_result | — | — | — |
| `auth:lock` | `auth.lock` | src/renderer/app.js:1970 | raw_or_unknown | — | — | — |
| `auth:login` | `auth.login` | src/renderer/app.js:2069 | ipc_result | — | — | — |
| `auth:requestCapability` | `auth.requestCapability` | src/renderer/app.js:1009 | ipc_result | — | — | — |
| `auth:resetPassword` | `auth.resetPassword` | src/renderer/pages/page-settings.js:1323 | ipc_result | — | — | — |
| `auth:setUserActive` | `auth.setUserActive` | src/renderer/pages/page-settings.js:1335<br>src/renderer/pages/page-settings.js:1341 | ipc_result | — | — | — |
| `auth:updateUser` | `auth.updateUser` | src/renderer/pages/page-settings.js:1329 | ipc_result | — | — | — |
| `auth:verifyPassword` | `auth.verifyPassword` | src/renderer/app.js:1407 | raw_or_unknown | — | — | — |

### `backup`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `backup:create` | `backup.create` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `backup:createWithStored` | `backup.createWithStored` | src/renderer/pages/page-backup.js:615 | ipc_result | — | — | — |
| `backup:getArchiveStatus` | `backup.getArchiveStatus` | src/renderer/pages/page-settings.js:786 | raw_or_unknown | — | — | — |
| `backup:hasPassword` | `backup.hasPassword` | src/renderer/pages/page-backup.js:20 | raw_or_unknown | — | — | — |
| `backup:listHistory` | `backup.listHistory` | src/renderer/pages/page-backup.js:558 | raw_or_unknown | — | — | — |
| `backup:restore` | `backup.restore` | src/renderer/pages/page-backup.js:642 | ipc_result | — | ✓ | consume(backup:restore); policy(backup:restore); high_risk_op(channel-as-op) |
| `backup:setPassword` | `backup.setPassword` | src/renderer/pages/page-backup.js:601 | ipc_result | — | — | — |
| `backup:verify` | `backup.verify` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |

### `blueprint`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `blueprint:commitDxfImport` | `blueprint.commitDxfImport` | src/renderer/pages/page-process-graph.js:2589<br>src/renderer/pages/page-process-graph.js:2615 | ipc_result | — | — | — |
| `blueprint:parseDxf` | `blueprint.parseDxf` | src/renderer/pages/page-process-graph.js:2406 | ipc_result | — | — | — |
| `blueprint:pickDxfFile` | `blueprint.pickDxfFile` | src/renderer/pages/page-process-graph.js:2394 | ipc_result | — | — | — |

### `cdp`（5 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `cdp:export` | `cdp.export` | src/renderer/pages/page-task-center.js:1461 | raw_or_unknown | — | ✓ | consume(cdp:export); high_risk_op(channel-as-op) |
| `cdp:import` | `cdp.import` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `cdp:listExports` | `cdp.listExports` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `cdp:pickResultFile` | `cdp.pickResultFile` | src/renderer/pages/page-task-center.js:1748 | raw_or_unknown | — | — | — |
| `cdp:verify` | `cdp.verify` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |

### `collab`（5 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `collab:commitImport` | `collab.commitImport` | src/renderer/pages/page-backup.js:430 | ipc_result | — | ✓ | consume(collab.import) |
| `collab:export` | `collab.export` | src/renderer/pages/page-backup.js:257 | ipc_result | — | ✓ | consume(collab.import) |
| `collab:log` | `collab.log` | src/renderer/pages/page-backup.js:450 | ipc_result | — | — | — |
| `collab:parse` | `collab.parse` | src/renderer/pages/page-backup.js:278 | ipc_result | — | — | — |
| `collab:preview` | `collab.preview` | src/renderer/pages/page-backup.js:295 | ipc_result | — | — | — |

### `context`（1 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `context:build` | `context.build` | src/renderer/pages/page-context-view.js:41 | raw_or_unknown | — | — | — |

### `corpus`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `corpus:exportDPO` | `corpus.exportDPO` | src/renderer/pages/page-audit-center.js:2440 | ipc_result | — | — | — |
| `corpus:exportSFT` | `corpus.exportSFT` | src/renderer/pages/page-audit-center.js:2426 | ipc_result | — | — | — |
| `corpus:flywheelStats` | `corpus.flywheelStats` | src/renderer/pages/page-audit-center.js:2056 | ipc_result | — | — | — |
| `corpus:getStats` | `corpus.getStats` | src/renderer/pages/page-audit-center.js:2136<br>src/renderer/pages/page-dashboard.js:951<br>src/renderer/pages/page-ml-monitor.js:3673 | ipc_result | — | — | — |
| `corpus:list` | `corpus.list` | src/renderer/pages/page-audit-center.js:2174 | ipc_result | — | — | — |
| `corpus:recalcQualityScores` | `corpus.recalcQualityScores` | src/renderer/pages/page-audit-center.js:2257 | ipc_result | — | — | — |
| `corpus:updatePreference` | `corpus.updatePreference` | src/renderer/pages/page-audit-center.js:2402 | ipc_result | — | — | — |
| `corpus:validate` | `corpus.validate` | src/renderer/pages/page-audit-center.js:2284 | ipc_result | — | — | — |

### `cycle`（9 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `cycle:delete` | `cycle.delete` | src/renderer/pages/page-process-graph.js:3142 | ipc_result | — | — | — |
| `cycle:end` | `cycle.end` | src/renderer/pages/page-process-graph.js:3123 | ipc_result | — | — | — |
| `cycle:getContext` | `cycle.getContext` | src/renderer/pages/page-task-data-editor.js:207 | ipc_result | — | — | — |
| `cycle:list` | `cycle.list` | src/renderer/pages/page-process-graph.js:2917 | ipc_result | — | — | — |
| `cycle:listInProgress` | `cycle.listInProgress` | src/renderer/pages/page-task-center.js:272<br>src/renderer/pages/page-task-data-editor.js:214<br>src/renderer/pages/page-task-data-editor.js:385 | ipc_result | — | — | — |
| `cycle:listTypes` | `cycle.listTypes` | src/renderer/pages/page-process-graph.js:3058 | ipc_result | — | — | — |
| `cycle:resetHealthBaseline` | `cycle.resetHealthBaseline` | src/renderer/pages/page-process-graph.js:3192 | ipc_result | — | — | — |
| `cycle:start` | `cycle.start` | src/renderer/pages/page-process-graph.js:3102 | ipc_result | — | — | — |
| `cycle:update` | `cycle.update` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `dashboard`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `dashboard:getCapabilityProgress` | `dashboard.getCapabilityProgress` | src/renderer/pages/page-dashboard.js:974 | ipc_result | — | — | — |
| `dashboard:sceneSummary` | `dashboard.sceneSummary` | src/renderer/pages/page-dashboard.js:130<br>src/renderer/pages/page-dashboard.js:142<br>src/renderer/pages/page-economics-center.js:346 | ipc_result | — | — | — |

### `demo`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `demo:clear` | `demo.clear` | src/renderer/pages/page-settings.js:595 | ipc_result | — | — | — |
| `demo:install` | `demo.install` | src/renderer/pages/onboarding-wizard.js:175 | ipc_result | — | — | — |
| `demo:status` | `demo.status` | src/renderer/pages/onboarding-wizard.js:61<br>src/renderer/pages/onboarding-wizard.js:184<br>src/renderer/pages/page-economics-center.js:347<br>src/renderer/pages/page-settings.js:581 | ipc_result | — | — | — |

### `desensitization`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `desensitization:confirmOutboundFields` | `desensitization.confirmOutboundFields` | src/renderer/pages/page-context-view.js:207 | raw_or_unknown | — | — | — |
| `desensitization:getMappings` | `desensitization.getMappings` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `desensitization:pipelineProcess` | `desensitization.pipelineProcess` | src/renderer/pages/page-context-view.js:43 | raw_or_unknown | — | — | — |
| `desensitization:pipelineRestore` | `desensitization.pipelineRestore` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `desensitization:preview` | `desensitization.preview` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `desensitization:previewFull` | `desensitization.previewFull` | src/renderer/pages/page-context-view.js:103<br>src/renderer/pages/page-context-view.js:202<br>src/renderer/pages/page-task-center.js:1019 | raw_or_unknown | — | — | — |
| `desensitization:process` | `desensitization.process` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `desensitization:restore` | `desensitization.restore` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | ✓ | consume(desensitization:restore); high_risk_op(channel-as-op) |

### `diag`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `diag:alignmentSuggestions` | `diag.alignmentSuggestions` | src/renderer/pages/page-ml-monitor.js:4681 | ipc_result | — | — | — |
| `diag:run` | `diag.run` | src/renderer/pages/page-ml-monitor.js:4753 | ipc_result | — | — | — |
| `diag:sessions` | `diag.sessions` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `diag:symptoms` | `diag.symptoms` | src/renderer/pages/page-ml-monitor.js:4629 | ipc_result | — | — | — |

### `dict`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `dict:deleteField` | `dict.deleteField` | src/renderer/pages/page-process-graph.js:5509 | ipc_result | — | — | — |
| `dict:getField` | `dict.getField` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `dict:listFields` | `dict.listFields` | src/renderer/app.js:706<br>src/renderer/pages/page-audit-center.js:733<br>src/renderer/pages/page-audit-center.js:922<br>src/renderer/pages/page-dashboard.js:962<br>src/renderer/pages/page-data-gateway.js:435<br>src/renderer/pages/page-data-gateway.js:898<br>…共 27 处 | ipc_result | — | — | — |
| `dict:upsertField` | `dict.upsertField` | src/renderer/pages/page-process-graph.js:5448 | ipc_result | — | — | — |

### `doe`（10 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `doe:cancelRun` | `doe.cancelRun` | src/renderer/pages/page-doe-center.js:530 | ipc_result | — | — | — |
| `doe:completeCampaign` | `doe.completeCampaign` | src/renderer/pages/page-doe-center.js:427 | ipc_result | — | — | — |
| `doe:configureFactors` | `doe.configureFactors` | src/renderer/pages/page-doe-center.js:392 | ipc_result | ✓ | ✓ | policy(doe.edit); executePolicy |
| `doe:convergence` | `doe.convergence` | src/renderer/pages/doe-api.js:2<br>src/renderer/pages/page-doe-center.js:83<br>src/renderer/pages/page-doe-center.js:265 | ipc_result | — | — | — |
| `doe:createCampaign` | `doe.createCampaign` | src/renderer/pages/page-doe-center.js:348 | ipc_result | ✓ | ✓ | policy(doe.edit); executePolicy |
| `doe:getCampaign` | `doe.getCampaign` | src/renderer/pages/doe-api.js:2<br>src/renderer/pages/page-doe-center.js:82<br>src/renderer/pages/page-doe-center.js:264<br>src/renderer/pages/page-doe-center.js:360<br>src/renderer/pages/page-doe-center.js:447<br>src/renderer/pages/page-doe-center.js:597 | ipc_result | — | — | — |
| `doe:listCampaigns` | `doe.listCampaigns` | src/renderer/pages/doe-api.js:2<br>src/renderer/pages/page-doe-center.js:78 | ipc_result | — | — | — |
| `doe:recordResult` | `doe.recordResult` | src/renderer/pages/page-doe-center.js:509 | ipc_result | — | ✓ | policy(doe.edit) |
| `doe:reopenCampaign` | `doe.reopenCampaign` | src/renderer/pages/page-doe-center.js:437 | ipc_result | — | — | — |
| `doe:suggestNext` | `doe.suggestNext` | src/renderer/pages/page-doe-center.js:416 | ipc_result | — | ✓ | policy(doe.edit) |

### `dpo`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `dpo:judgeAndStore` | `dpo.judgeAndStore` | src/renderer/pages/page-decision-center.js:1741 | ipc_result | — | — | — |
| `dpo:listPairs` | `dpo.listPairs` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `econ`（38 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `econ:activateBook` | `econ.activateBook` | src/renderer/pages/onboarding-wizard.js:189<br>src/renderer/pages/page-economics-center.js:561<br>src/renderer/pages/page-economics-center.js:1756 | ipc_result | — | — | — |
| `econ:calcTask` | `econ.calcTask` | src/renderer/pages/page-case-review.js:328<br>src/renderer/pages/page-economics-center.js:345<br>src/renderer/pages/page-economics-center.js:678<br>src/renderer/pages/page-economics-center.js:892 | ipc_result | — | — | — |
| `econ:carbonTask` | `econ.carbonTask` | src/renderer/pages/page-economics-center.js:729 | ipc_result | — | — | — |
| `econ:deleteAlternative` | `econ.deleteAlternative` | src/renderer/pages/page-economics-center.js:1592 | ipc_result | — | — | — |
| `econ:deleteBook` | `econ.deleteBook` | src/renderer/pages/page-economics-center.js:1772 | ipc_result | — | — | — |
| `econ:deleteCarbonFactor` | `econ.deleteCarbonFactor` | src/renderer/pages/page-economics-center.js:867 | ipc_result | — | — | — |
| `econ:deleteFieldLink` | `econ.deleteFieldLink` | src/renderer/pages/page-economics-center.js:2050 | ipc_result | — | — | — |
| `econ:deleteItem` | `econ.deleteItem` | src/renderer/pages/page-economics-center.js:1980 | ipc_result | — | — | — |
| `econ:deletePrice` | `econ.deletePrice` | src/renderer/pages/page-economics-center.js:1829 | ipc_result | — | — | — |
| `econ:deriveCoefficients` | `econ.deriveCoefficients` | src/renderer/pages/page-process-graph.js:5584 | ipc_result | — | — | — |
| `econ:energyByArea` | `econ.energyByArea` | src/renderer/pages/page-economics-center.js:679 | ipc_result | — | — | — |
| `econ:equipmentLoss` | `econ.equipmentLoss` | src/renderer/pages/page-case-review.js:526<br>src/renderer/pages/page-dashboard.js:238<br>src/renderer/pages/page-ml-monitor.js:319 | ipc_result | — | — | — |
| `econ:equipmentLossNode` | `econ.equipmentLossNode` | src/renderer/pages/page-process-graph.js:1044 | ipc_result | — | — | — |
| `econ:evaluateAlternative` | `econ.evaluateAlternative` | src/renderer/pages/page-economics-center.js:1327<br>src/renderer/pages/page-economics-center.js:1411 | ipc_result | — | — | — |
| `econ:goldenEconRows` | `econ.goldenEconRows` | src/renderer/pages/page-case-review.js:173 | ipc_result | — | — | — |
| `econ:listAlternatives` | `econ.listAlternatives` | src/renderer/pages/page-economics-center.js:1267<br>src/renderer/pages/page-economics-center.js:1400<br>src/renderer/pages/page-economics-center.js:1511 | ipc_result | — | — | — |
| `econ:listBooks` | `econ.listBooks` | src/renderer/pages/page-case-review.js:175<br>src/renderer/pages/page-economics-center.js:348<br>src/renderer/pages/page-economics-center.js:1608<br>src/renderer/pages/page-economics-center.js:1717<br>src/renderer/pages/page-scaleup-center.js:1582 | ipc_result | — | — | — |
| `econ:listCarbonFactors` | `econ.listCarbonFactors` | src/renderer/pages/page-economics-center.js:730<br>src/renderer/pages/page-economics-center.js:814 | ipc_result | — | — | — |
| `econ:listFieldLinks` | `econ.listFieldLinks` | src/renderer/pages/page-economics-center.js:1846 | ipc_result | — | — | — |
| `econ:listItems` | `econ.listItems` | src/renderer/pages/page-economics-center.js:1255<br>src/renderer/pages/page-economics-center.js:1510<br>src/renderer/pages/page-economics-center.js:1784<br>src/renderer/pages/page-economics-center.js:1845<br>src/renderer/pages/page-economics-center.js:1923<br>src/renderer/pages/page-economics-center.js:1990 | ipc_result | — | — | — |
| `econ:listLegacyFieldLinks` | `econ.listLegacyFieldLinks` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `econ:listPrices` | `econ.listPrices` | src/renderer/pages/page-economics-center.js:1672 | ipc_result | — | — | — |
| `econ:listSnapshots` | `econ.listSnapshots` | src/renderer/pages/page-economics-center.js:396 | ipc_result | — | — | — |
| `econ:marginalImpact` | `econ.marginalImpact` | src/renderer/pages/page-decision-center.js:250 | ipc_result | — | — | — |
| `econ:marginalImpactDistribution` | `econ.marginalImpactDistribution` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `econ:optimizeSubmit` | `econ.optimizeSubmit` | src/renderer/pages/page-economics-center.js:598<br>src/renderer/pages/page-ml-monitor.js:2263 | ipc_result | — | — | — |
| `econ:quickSetup` | `econ.quickSetup` | src/renderer/pages/page-economics-center.js:551 | ipc_result | — | — | — |
| `econ:replayWhatif` | `econ.replayWhatif` | src/renderer/pages/page-economics-center.js:1164 | ipc_result | — | — | — |
| `econ:saveWhatif` | `econ.saveWhatif` | src/renderer/pages/page-economics-center.js:1152 | ipc_result | — | — | — |
| `econ:snapshot` | `econ.snapshot` | src/renderer/pages/page-economics-center.js:580 | ipc_result | — | — | — |
| `econ:upsertAlternative` | `econ.upsertAlternative` | src/renderer/pages/page-economics-center.js:1573 | ipc_result | — | — | — |
| `econ:upsertBook` | `econ.upsertBook` | src/renderer/pages/page-economics-center.js:1746 | ipc_result | — | — | — |
| `econ:upsertCarbonFactor` | `econ.upsertCarbonFactor` | src/renderer/pages/page-economics-center.js:851 | ipc_result | — | — | — |
| `econ:upsertFieldLink` | `econ.upsertFieldLink` | src/renderer/pages/page-economics-center.js:2033 | ipc_result | — | — | — |
| `econ:upsertItem` | `econ.upsertItem` | src/renderer/pages/page-economics-center.js:1964 | ipc_result | — | — | — |
| `econ:upsertPrice` | `econ.upsertPrice` | src/renderer/pages/page-economics-center.js:1816 | ipc_result | — | — | — |
| `econ:whatif` | `econ.whatif` | src/renderer/pages/page-economics-center.js:1002 | ipc_result | — | — | — |
| `econ:whatifFields` | `econ.whatifFields` | src/renderer/pages/page-economics-center.js:891 | ipc_result | — | — | — |

### `economics`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `economics:delete` | `economics.delete` | src/renderer/pages/page-process-graph.js:5456 | ipc_result | — | — | — |
| `economics:list` | `economics.list` | src/renderer/pages/page-decision-center.js:231<br>src/renderer/pages/page-process-graph.js:5109 | ipc_result | — | — | — |
| `economics:upsert` | `economics.upsert` | src/renderer/pages/page-process-graph.js:5454 | ipc_result | — | — | — |

### `event`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `event:create` | `event.create` | src/renderer/pages/page-process-graph.js:5969<br>src/renderer/pages/page-task-data-editor.js:2459<br>src/renderer/pages/page-task-data-editor.js:4413 | ipc_result | — | — | — |
| `event:delete` | `event.delete` | src/renderer/pages/page-process-graph.js:6001<br>src/renderer/pages/page-task-data-editor.js:2489 | ipc_result | — | — | — |
| `event:list` | `event.list` | src/renderer/pages/page-process-graph.js:5873<br>src/renderer/pages/page-task-data-editor.js:2341 | ipc_result | — | — | — |
| `event:update` | `event.update` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `experiment`（21 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `experiment:addAttachment` | `experiment.addAttachment` | src/renderer/pages/page-doe-center.js:958 | ipc_result | — | — | — |
| `experiment:addMeasurement` | `experiment.addMeasurement` | src/renderer/pages/page-doe-center.js:950 | ipc_result | — | — | — |
| `experiment:addSample` | `experiment.addSample` | src/renderer/pages/page-doe-center.js:940 | ipc_result | — | — | — |
| `experiment:assign` | `experiment.assign` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `experiment:create` | `experiment.create` | src/renderer/pages/page-doe-center.js:796<br>src/renderer/pages/page-scaleup-center.js:850 | ipc_result | — | — | — |
| `experiment:createFeedbackCandidate` | `experiment.createFeedbackCandidate` | src/renderer/pages/page-doe-center.js:819 | ipc_result | — | — | — |
| `experiment:createTrainingJob` | `experiment.createTrainingJob` | src/renderer/pages/page-doe-center.js:847 | ipc_result | — | — | — |
| `experiment:decideFeedbackCandidate` | `experiment.decideFeedbackCandidate` | src/renderer/pages/page-doe-center.js:831 | ipc_result | — | — | — |
| `experiment:get` | `experiment.get` | src/renderer/pages/page-doe-center.js:755<br>src/renderer/pages/page-scaleup-center.js:819 | ipc_result | — | — | — |
| `experiment:list` | `experiment.list` | src/renderer/pages/page-doe-center.js:601<br>src/renderer/pages/page-scaleup-center.js:794 | ipc_result | — | — | — |
| `experiment:listFeedbackCandidates` | `experiment.listFeedbackCandidates` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `experiment:recordAcceptanceResult` | `experiment.recordAcceptanceResult` | src/renderer/pages/page-doe-center.js:931 | ipc_result | — | — | — |
| `experiment:recordSampleEvent` | `experiment.recordSampleEvent` | src/renderer/pages/page-doe-center.js:968 | ipc_result | — | — | — |
| `experiment:reviewMeasurement` | `experiment.reviewMeasurement` | src/renderer/pages/page-doe-center.js:810 | ipc_result | — | — | — |
| `experiment:setControlledProtocol` | `experiment.setControlledProtocol` | src/renderer/pages/page-doe-center.js:923 | ipc_result | — | — | — |
| `experiment:stageTrainingCandidate` | `experiment.stageTrainingCandidate` | src/renderer/pages/page-doe-center.js:839 | ipc_result | — | — | — |
| `experiment:startTrainingJob` | `experiment.startTrainingJob` | src/renderer/pages/page-doe-center.js:870 | ipc_result | — | — | — |
| `experiment:syncTrainingJob` | `experiment.syncTrainingJob` | src/renderer/pages/page-doe-center.js:878 | ipc_result | — | — | — |
| `experiment:trainingState` | `experiment.trainingState` | src/renderer/pages/page-doe-center.js:759 | ipc_result | — | — | — |
| `experiment:transition` | `experiment.transition` | src/renderer/pages/page-doe-center.js:913 | ipc_result | — | — | — |
| `experiment:validateTrainingJob` | `experiment.validateTrainingJob` | src/renderer/pages/page-doe-center.js:855 | ipc_result | — | — | — |

### `fewShot`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `fewShot:retrieve` | `fewShot.retrieve` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `fewShot:validate` | `fewShot.validate` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `field`（10 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `field:batchSet` | `field.batchSet` | src/renderer/pages/page-audit-center.js:1022 | ipc_result | — | — | — |
| `field:deleteClassification` | `field.deleteClassification` | src/renderer/pages/page-audit-center.js:826 | ipc_result | — | — | — |
| `field:exportSafetyTemplate` | `field.exportSafetyTemplate` | src/renderer/pages/page-audit-center.js:876 | ipc_result | — | — | — |
| `field:getByCode` | `field.getByCode` | src/renderer/pages/page-audit-center.js:727 | raw_or_unknown | — | — | — |
| `field:importSafetyCsv` | `field.importSafetyCsv` | src/renderer/pages/page-audit-center.js:888 | ipc_result | — | — | — |
| `field:listAll` | `field.listAll` | src/renderer/pages/command-palette.js:121<br>src/renderer/pages/page-audit-center.js:594<br>src/renderer/pages/page-audit-center.js:926<br>src/renderer/pages/page-decision-center.js:362<br>src/renderer/pages/page-task-data-editor.js:159 | raw_or_unknown | — | — | — |
| `field:listRestoreAuditLogs` | `field.listRestoreAuditLogs` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `field:markEconomicConfidential` | `field.markEconomicConfidential` | src/renderer/pages/page-audit-center.js:810 | ipc_result | — | — | — |
| `field:setClassification` | `field.setClassification` | src/renderer/pages/page-audit-center.js:795 | ipc_result | — | — | — |
| `field:toggleClassificationEnabled` | `field.toggleClassificationEnabled` | src/renderer/pages/page-audit-center.js:843 | ipc_result | — | — | — |

### `finetune`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `finetune:getProviderInfo` | `finetune.getProviderInfo` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `finetune:verifyHotswap` | `finetune.verifyHotswap` | src/renderer/pages/page-model-config.js:252 | ipc_result | — | — | — |

### `goldenBatch`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `goldenBatch:isGolden` | `goldenBatch.isGolden` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `goldenBatch:list` | `goldenBatch.list` | src/renderer/pages/page-feedback-center.js:68 | ipc_result | — | — | — |
| `goldenBatch:pin` | `goldenBatch.pin` | src/renderer/pages/page-feedback-center.js:234 | ipc_result | — | — | — |
| `goldenBatch:unpin` | `goldenBatch.unpin` | src/renderer/pages/page-feedback-center.js:252 | ipc_result | — | — | — |

### `graph`（40 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `graph:addEdge` | `graph.addEdge` | src/renderer/pages/page-process-graph.js:2077 | ipc_result | — | — | — |
| `graph:addNode` | `graph.addNode` | src/renderer/pages/page-process-graph.js:1569<br>src/renderer/pages/page-process-graph.js:1740 | ipc_result | — | — | — |
| `graph:batchUpdatePositions` | `graph.batchUpdatePositions` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `graph:bindMetric` | `graph.bindMetric` | src/renderer/pages/page-process-graph.js:2843<br>src/renderer/pages/page-process-graph.js:3365<br>src/renderer/pages/page-process-graph.js:5466 | ipc_result | — | — | — |
| `graph:deleteAreaDef` | `graph.deleteAreaDef` | src/renderer/pages/page-process-graph.js:4022<br>src/renderer/pages/page-process-graph.js:4628 | ipc_result | — | — | — |
| `graph:deleteEdge` | `graph.deleteEdge` | src/renderer/pages/page-process-graph.js:1915 | ipc_result | — | — | — |
| `graph:deleteEquipmentClass` | `graph.deleteEquipmentClass` | src/renderer/pages/page-process-graph.js:5835 | ipc_result | — | — | — |
| `graph:deleteNode` | `graph.deleteNode` | src/renderer/pages/page-process-graph.js:1970 | ipc_result | — | — | — |
| `graph:deleteProductDef` | `graph.deleteProductDef` | src/renderer/pages/page-process-graph.js:5009 | ipc_result | — | — | — |
| `graph:deleteProductMetric` | `graph.deleteProductMetric` | src/renderer/pages/page-process-graph.js:5091 | ipc_result | — | — | — |
| `graph:deleteStageDef` | `graph.deleteStageDef` | src/renderer/pages/page-process-graph.js:4046<br>src/renderer/pages/page-process-graph.js:4718 | ipc_result | — | — | — |
| `graph:extractSubgraph` | `graph.extractSubgraph` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `graph:getEdge` | `graph.getEdge` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `graph:getNode` | `graph.getNode` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `graph:getRetirementStatus` | `graph.getRetirementStatus` | src/renderer/pages/page-process-graph.js:2268 | ipc_result | — | — | — |
| `graph:getStats` | `graph.getStats` | src/renderer/pages/page-dashboard.js:947 | ipc_result | — | — | — |
| `graph:getSubgraph` | `graph.getSubgraph` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `graph:listAll` | `graph.listAll` / `graph.list` | src/renderer/pages/page-decision-center.js:1879<br>src/renderer/pages/page-process-graph.js:486<br>src/renderer/pages/page-task-center.js:274<br>src/renderer/pages/process-graph-api.js:2<br>src/renderer/pages/task-data-editor-api.js:2 | ipc_result | — | — | — |
| `graph:listAllBoundMetrics` | `graph.listAllBoundMetrics` | src/renderer/pages/page-decision-center.js:1848<br>src/renderer/pages/page-process-graph.js:3234 | ipc_result | — | — | — |
| `graph:listAreaDefs` | `graph.listAreaDefs` | src/renderer/pages/page-process-graph.js:3665<br>src/renderer/pages/page-rules-center.js:32<br>src/renderer/pages/page-rules-center.js:223<br>src/renderer/pages/page-safety-center.js:334<br>src/renderer/pages/page-task-data-editor.js:186 | ipc_result | — | — | — |
| `graph:listEdges` | `graph.listEdges` | src/renderer/pages/page-dashboard.js:231<br>src/renderer/pages/page-task-data-editor.js:181 | ipc_result | — | — | — |
| `graph:listEquipmentClasses` | `graph.listEquipmentClasses` | src/renderer/pages/page-process-graph.js:3675 | ipc_result | — | — | — |
| `graph:listNodeMetrics` | `graph.listNodeMetrics` | src/renderer/pages/page-process-graph.js:2745<br>src/renderer/pages/page-process-graph.js:3231 | ipc_result | — | — | — |
| `graph:listNodes` | `graph.listNodes` | src/renderer/pages/page-audit-center.js:2549<br>src/renderer/pages/page-dashboard.js:223<br>src/renderer/pages/page-process-graph.js:5857<br>src/renderer/pages/page-rules-center.js:35<br>src/renderer/pages/page-rules-center.js:226<br>src/renderer/pages/page-safety-center.js:330<br>…共 10 处 | ipc_result | — | — | — |
| `graph:listProcesses` | `graph.listProcesses` | src/renderer/pages/page-audit-center.js:934<br>src/renderer/pages/page-backup.js:232<br>src/renderer/pages/page-case-review.js:153<br>src/renderer/pages/page-data-gateway.js:26<br>src/renderer/pages/page-decision-center.js:73<br>src/renderer/pages/page-doe-center.js:280<br>…共 17 处 | ipc_result | — | — | — |
| `graph:listProductDefs` | `graph.listProductDefs` | src/renderer/pages/page-process-graph.js:4916 | ipc_result | — | — | — |
| `graph:listProductMetrics` | `graph.listProductMetrics` | src/renderer/pages/page-process-graph.js:5039<br>src/renderer/pages/page-process-graph.js:5083<br>src/renderer/pages/page-process-graph.js:5094 | ipc_result | — | — | — |
| `graph:listStageDefs` | `graph.listStageDefs` | src/renderer/pages/page-process-graph.js:3667<br>src/renderer/pages/page-rules-center.js:33<br>src/renderer/pages/page-rules-center.js:224<br>src/renderer/pages/page-task-data-editor.js:193 | ipc_result | — | — | — |
| `graph:resetToBuiltin` | `graph.resetToBuiltin` | src/renderer/pages/page-process-graph.js:2243 | ipc_result | — | ✓ | consume(graph.reset) |
| `graph:retireOldTables` | `graph.retireOldTables` | src/renderer/pages/page-process-graph.js:2357 | ipc_result | — | — | — |
| `graph:unbindMetric` | `graph.unbindMetric` | src/renderer/pages/page-process-graph.js:2857<br>src/renderer/pages/page-process-graph.js:3388 | ipc_result | — | — | — |
| `graph:updateEdge` | `graph.updateEdge` | src/renderer/pages/page-process-graph.js:1891 | ipc_result | — | — | — |
| `graph:updateNode` | `graph.updateNode` | src/renderer/pages/page-process-graph.js:1616<br>src/renderer/pages/page-process-graph.js:2709 | ipc_result | — | — | — |
| `graph:upsertAreaDef` | `graph.upsertAreaDef` | src/renderer/pages/page-process-graph.js:4012<br>src/renderer/pages/page-process-graph.js:4614 | ipc_result | — | — | — |
| `graph:upsertEquipmentClass` | `graph.upsertEquipmentClass` | src/renderer/pages/page-process-graph.js:5787<br>src/renderer/pages/page-process-graph.js:5823 | ipc_result | — | — | — |
| `graph:upsertProductDef` | `graph.upsertProductDef` | src/renderer/pages/page-process-graph.js:4997 | ipc_result | — | — | — |
| `graph:upsertProductMetric` | `graph.upsertProductMetric` | src/renderer/pages/page-process-graph.js:5080 | ipc_result | — | — | — |
| `graph:upsertStageDef` | `graph.upsertStageDef` | src/renderer/pages/page-process-graph.js:4036<br>src/renderer/pages/page-process-graph.js:4705 | ipc_result | — | — | — |
| `graph:validatePhysics` | `graph.validatePhysics` | src/renderer/pages/page-process-graph.js:2118 | ipc_result | — | — | — |
| `graph:validateTaskBalance` | `graph.validateTaskBalance` | src/renderer/pages/page-decision-center.js:1840<br>src/renderer/pages/page-task-data-editor.js:3029 | ipc_result | — | — | — |

### `hazop`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `hazop:createRevision` | `hazop.createRevision` | src/renderer/pages/page-safety-center.js:315 | ipc_result | — | — | — |
| `hazop:deleteStudy` | `hazop.deleteStudy` | src/renderer/pages/page-safety-center.js:442 | ipc_result | — | — | — |
| `hazop:generate` | `hazop.generate` | src/renderer/pages/page-safety-center.js:382 | ipc_result | — | — | — |
| `hazop:getStudy` | `hazop.getStudy` | src/renderer/pages/page-safety-center.js:150<br>src/renderer/pages/page-safety-center.js:292<br>src/renderer/pages/page-safety-center.js:398 | ipc_result | — | — | — |
| `hazop:listStudies` | `hazop.listStudies` | src/renderer/pages/page-safety-center.js:146 | ipc_result | — | — | — |
| `hazop:reportHtml` | `hazop.reportHtml` | src/renderer/pages/page-safety-center.js:453 | ipc_result | — | — | — |
| `hazop:transitionStudy` | `hazop.transitionStudy` | src/renderer/pages/page-safety-center.js:305 | ipc_result | — | — | — |
| `hazop:updateRow` | `hazop.updateRow` | src/renderer/pages/page-safety-center.js:430 | ipc_result | — | — | — |

### `health`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `health:fix` | `health.fix` | src/renderer/pages/page-settings.js:245 | ipc_result | — | — | — |
| `health:runCheck` | `health.runCheck` | src/renderer/pages/page-settings.js:232 | ipc_result | — | — | — |

### `historian`（31 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `historian:commitLabelPairing` | `historian.commitLabelPairing` | src/renderer/pages/page-data-gateway.js:1769 | ipc_result | — | — | — |
| `historian:computeHeaderSig` | `historian.computeHeaderSig` | src/renderer/pages/page-data-gateway.js:513 | ipc_result | — | — | — |
| `historian:confirmWindows` | `historian.confirmWindows` | src/renderer/pages/page-data-gateway.js:962 | ipc_result | — | — | — |
| `historian:createViolationTask` | `historian.createViolationTask` | src/renderer/pages/page-data-gateway.js:1561 | ipc_result | — | — | — |
| `historian:deleteBatch` | `historian.deleteBatch` | src/renderer/pages/page-data-gateway.js:418 | ipc_result | — | — | — |
| `historian:deleteMapping` | `historian.deleteMapping` | src/renderer/pages/page-data-gateway.js:710 | ipc_result | — | — | — |
| `historian:deleteMappingTemplate` | `historian.deleteMappingTemplate` | src/renderer/pages/page-data-gateway.js:587 | ipc_result | — | — | — |
| `historian:detectWindows` | `historian.detectWindows` | src/renderer/pages/page-data-gateway.js:813 | ipc_result | — | — | — |
| `historian:estimateResidence` | `historian.estimateResidence` | src/renderer/pages/page-process-graph.js:5491 | ipc_result | — | — | — |
| `historian:findSimilarEpisodes` | `historian.findSimilarEpisodes` | src/renderer/pages/page-data-gateway.js:1076 | ipc_result | — | — | — |
| `historian:getBatchDetail` | `historian.getBatchDetail` | src/renderer/pages/page-data-gateway.js:1896 | ipc_result | — | — | — |
| `historian:importFile` | `historian.importFile` | src/renderer/pages/page-data-gateway.js:300 | ipc_result | — | — | — |
| `historian:importMappingsCsv` | `historian.importMappingsCsv` | src/renderer/pages/page-data-gateway.js:723 | ipc_result | — | — | — |
| `historian:listBatches` | `historian.listBatches` | src/renderer/pages/page-data-gateway.js:375<br>src/renderer/pages/page-data-gateway.js:741<br>src/renderer/pages/page-data-gateway.js:1850 | ipc_result | — | — | — |
| `historian:listMappings` | `historian.listMappings` | src/renderer/pages/page-data-gateway.js:596 | ipc_result | — | — | — |
| `historian:listMappingTemplates` | `historian.listMappingTemplates` | src/renderer/pages/page-data-gateway.js:570 | ipc_result | — | — | — |
| `historian:listSampleFields` | `historian.listSampleFields` | src/renderer/pages/page-data-gateway.js:993<br>src/renderer/pages/page-data-gateway.js:1284 | ipc_result | — | — | — |
| `historian:listUnmappedTags` | `historian.listUnmappedTags` | src/renderer/pages/page-data-gateway.js:444 | ipc_result | — | — | — |
| `historian:listWindows` | `historian.listWindows` | src/renderer/pages/page-data-gateway.js:901 | ipc_result | — | — | — |
| `historian:matchTemplate` | `historian.matchTemplate` | src/renderer/pages/page-data-gateway.js:523 | ipc_result | — | — | — |
| `historian:pickFile` | `historian.pickFile` | src/renderer/pages/page-data-gateway.js:230 | ipc_result | — | — | — |
| `historian:pickMappingCsv` | `historian.pickMappingCsv` | src/renderer/pages/page-data-gateway.js:719 | ipc_result | — | — | — |
| `historian:previewFile` | `historian.previewFile` | src/renderer/pages/page-data-gateway.js:233 | ipc_result | — | — | — |
| `historian:previewLabelPairing` | `historian.previewLabelPairing` | src/renderer/pages/page-data-gateway.js:1730 | ipc_result | — | — | — |
| `historian:querySamples` | `historian.querySamples` | src/renderer/pages/page-data-gateway.js:1205<br>src/renderer/pages/page-data-gateway.js:1458 | ipc_result | — | — | — |
| `historian:queryTemporal` | `historian.queryTemporal` | src/renderer/pages/page-task-data-editor.js:3457 | ipc_result | — | — | — |
| `historian:rejectWindow` | `historian.rejectWindow` | src/renderer/pages/page-data-gateway.js:980 | ipc_result | — | — | — |
| `historian:replayViolations` | `historian.replayViolations` | src/renderer/pages/page-data-gateway.js:1341 | ipc_result | — | — | — |
| `historian:reprocessUnmapped` | `historian.reprocessUnmapped` | src/renderer/pages/page-data-gateway.js:366 | ipc_result | — | — | — |
| `historian:saveMappingTemplate` | `historian.saveMappingTemplate` | src/renderer/pages/page-data-gateway.js:552 | ipc_result | — | — | — |
| `historian:upsertMapping` | `historian.upsertMapping` | src/renderer/pages/page-data-gateway.js:676<br>src/renderer/pages/page-data-gateway.js:697 | ipc_result | — | — | — |

### `industrialLimits`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `industrialLimits:delete` | `industrialLimits.delete` | src/renderer/pages/page-rules-center.js:1441 | ipc_result | — | ✓ | policy(industrialLimits.edit) |
| `industrialLimits:list` | `industrialLimits.list` | src/renderer/pages/page-rules-center.js:1179 | raw_or_unknown | — | — | — |
| `industrialLimits:setEnabled` | `industrialLimits.setEnabled` | src/renderer/pages/page-rules-center.js:1335 | ipc_result | — | ✓ | policy(industrialLimits.edit) |
| `industrialLimits:upsert` | `industrialLimits.upsert` | src/renderer/pages/page-rules-center.js:1422 | ipc_result | — | ✓ | policy(industrialLimits.edit) |

### `integrity`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `integrity:getRepairMode` | `integrity.getRepairMode` | src/renderer/app.js:2103 | ipc_result | — | — | — |
| `integrity:orphanReport` | `integrity.orphanReport` | src/renderer/app.js:2106 | ipc_result | — | — | — |
| `integrity:refreshRepairMode` | `integrity.refreshRepairMode` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `integrity:scanOrphans` | `integrity.scanOrphans` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `knowledge`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `knowledge:addDoc` | `knowledge.addDoc` | src/renderer/pages/page-audit-center.js:2571<br>src/renderer/pages/page-task-data-editor.js:1962 | ipc_result | — | — | — |
| `knowledge:deleteDoc` | `knowledge.deleteDoc` | src/renderer/pages/page-audit-center.js:2579 | ipc_result | — | — | — |
| `knowledge:listDocs` | `knowledge.listDocs` | src/renderer/pages/page-audit-center.js:2462<br>src/renderer/pages/page-task-data-editor.js:1923 | ipc_result | — | — | — |

### `labReport`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `labReport:applyAndPreview` | `labReport.applyAndPreview` | src/renderer/pages/page-data-gateway.js:2288 | ipc_result | — | — | — |
| `labReport:deleteTemplate` | `labReport.deleteTemplate` | src/renderer/pages/page-data-gateway.js:2265 | ipc_result | — | — | — |
| `labReport:listTemplates` | `labReport.listTemplates` | src/renderer/pages/page-data-gateway.js:1794 | ipc_result | — | — | — |
| `labReport:parseFile` | `labReport.parseFile` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `labReport:pickFile` | `labReport.pickFile` | src/renderer/pages/page-data-gateway.js:2281 | ipc_result | — | — | — |
| `labReport:upsertTemplate` | `labReport.upsertTemplate` | src/renderer/pages/page-data-gateway.js:2247 | ipc_result | — | — | — |
| `labReport:writeToHistorian` | `labReport.writeToHistorian` | src/renderer/pages/page-data-gateway.js:2369 | ipc_result | — | — | — |
| `labReport:writeToTask` | `labReport.writeToTask` | src/renderer/pages/page-data-gateway.js:2414 | ipc_result | — | — | — |

### `license`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `auth:getLicenseStatus` | `license.getStatus` | src/renderer/app.js:1312<br>src/renderer/app.js:1878<br>src/renderer/pages/page-dashboard.js:927<br>src/renderer/pages/page-license-center.js:20<br>src/renderer/pages/page-license-center.js:369<br>src/renderer/pages/page-settings.js:142<br>…共 7 处 | raw_or_unknown | — | — | — |
| `auth:getMachineFingerprint` | `license.getMachineFingerprint` | src/renderer/pages/page-license-center.js:21<br>src/renderer/pages/page-license-center.js:370<br>src/renderer/pages/page-settings.js:145 | raw_or_unknown | — | — | — |
| `auth:importLicense` | `license.import` | src/renderer/pages/page-license-center.js:293 | ipc_result | — | — | — |
| `auth:revokeLicense` | `license.revoke` | src/renderer/pages/page-license-center.js:350 | ipc_result | — | — | — |

### `lineage`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `lineage:getByTask` | `lineage.getByTask` | src/renderer/pages/page-decision-center.js:334 | ipc_result | — | — | — |
| `lineage:getModeStats` | `lineage.getModeStats` | src/renderer/pages/page-dashboard.js:923 | ipc_result | — | — | — |

### `llmExtract`（1 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `llmExtract:fromText` | `llmExtract.fromText` | src/renderer/pages/page-task-data-editor.js:4186 | ipc_result | — | — | — |

### `local`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `local:clearHealthCache` | `local.clearHealthCache` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `local:ping` | `local.ping` | src/renderer/app.js:1720<br>src/renderer/pages/page-model-config.js:285 | ipc_result | — | — | — |

### `localReport`（1 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `localReport:generate` | `localReport.generate` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `loop`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `loop:completeReview` | `loop.completeReview` | src/renderer/pages/page-task-center.js:1639 | raw_or_unknown | — | — | — |
| `loop:convertDraftToExperience` | `loop.convertDraftToExperience` | src/renderer/pages/page-decision-center.js:1400<br>src/renderer/pages/page-task-center.js:1698 | raw_or_unknown | — | — | — |
| `loop:generateDeviationSummary` | `loop.generateDeviationSummary` | src/renderer/pages/page-task-center.js:1563 | raw_or_unknown | — | — | — |
| `loop:generateExperienceDrafts` | `loop.generateExperienceDrafts` | src/renderer/pages/page-decision-center.js:1329<br>src/renderer/pages/page-task-center.js:1564 | raw_or_unknown | — | — | — |

### `manifest`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `manifest:compare` | `manifest.compare` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `manifest:get` | `manifest.get` | src/renderer/pages/page-doe-center.js:1004 | ipc_result | — | — | — |

### `ml`（47 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `ml:autoDetectPython` | `ml.autoDetectPython` | src/renderer/pages/page-ml-monitor.js:1223<br>src/renderer/pages/page-settings.js:1200 | raw_or_unknown | — | — | — |
| `ml:browsePythonPath` | `ml.browsePythonPath` | src/renderer/pages/page-ml-monitor.js:1203<br>src/renderer/pages/page-settings.js:1184 | raw_or_unknown | — | — | — |
| `ml:buildExe` | `ml.buildExe` | src/renderer/pages/ml-build-capsule.js:260 | raw_or_unknown | — | — | — |
| `ml:clearBiasState` | `ml.clearBiasState` | src/renderer/pages/page-ml-monitor.js:4335 | raw_or_unknown | — | — | — |
| `ml:clearData` | `ml.clearData` | src/renderer/pages/page-ml-monitor.js:1658 | raw_or_unknown | — | — | — |
| `ml:clusterInfo` | `ml.clusterInfo` | src/renderer/pages/page-ml-monitor.js:1052 | raw_or_unknown | — | — | — |
| `ml:computeGainMatrix` | `ml.computeGainMatrix` | src/renderer/pages/page-ml-monitor.js:4430 | raw_or_unknown | — | — | — |
| `ml:dagAnalysis` | `ml.dagAnalysis` | src/renderer/pages/page-ml-monitor.js:3279 | ipc_result | — | — | — |
| `ml:dagStatus` | `ml.dagStatus` | src/renderer/pages/page-ml-monitor.js:3176 | ipc_result | — | — | — |
| `ml:discoverCorrelations` | `ml.discoverCorrelations` | src/renderer/pages/page-ml-monitor.js:971 | ipc_result | — | — | — |
| `ml:driftStatus` | `ml.driftStatus` | src/renderer/pages/page-dashboard.js:920 | raw_or_unknown | — | — | — |
| `ml:exportExperimentPlanCsv` | `ml.exportExperimentPlanCsv` | src/renderer/pages/page-ml-monitor.js:905 | ipc_result | — | — | — |
| `ml:exportTemplate` | `ml.exportTemplate` | src/renderer/pages/page-ml-monitor.js:1634 | raw_or_unknown | — | — | — |
| `ml:findSimilarArchived` | `ml.findSimilarArchived` | src/renderer/pages/page-decision-center.js:1581 | ipc_result | — | — | — |
| `ml:getBiasState` | `ml.getBiasState` | src/renderer/pages/page-ml-monitor.js:2941<br>src/renderer/pages/page-ml-monitor.js:4267 | raw_or_unknown | — | — | — |
| `ml:getBundleStatus` | `ml.getBundleStatus` | src/renderer/pages/page-ml-monitor.js:1128<br>src/renderer/pages/page-ml-monitor.js:1161<br>src/renderer/pages/page-settings.js:1148 | raw_or_unknown | — | — | — |
| `ml:getCausalEdges` | `ml.getCausalEdges` | src/renderer/pages/page-ml-monitor.js:3292 | ipc_result | — | — | — |
| `ml:getFeatureLineage` | `ml.getFeatureLineage` | src/renderer/pages/page-ml-monitor.js:3557 | raw_or_unknown | — | — | — |
| `ml:getPerformanceReport` | `ml.getPerformanceReport` | src/renderer/pages/page-ml-monitor.js:4220 | raw_or_unknown | — | — | — |
| `ml:getPrediction` | `ml.getPrediction` | src/renderer/pages/page-decision-center.js:229<br>src/renderer/pages/page-decision-center.js:1174<br>src/renderer/pages/page-ml-monitor.js:2940<br>src/renderer/pages/page-ml-monitor.js:3870<br>src/renderer/pages/page-task-center.js:434 | raw_or_unknown | — | — | — |
| `ml:getPythonPath` | `ml.getPythonPath` | src/renderer/pages/page-ml-monitor.js:1138<br>src/renderer/pages/page-ml-monitor.js:1158 | raw_or_unknown | — | — | — |
| `ml:getStatus` | `ml.getStatus` | src/renderer/pages/page-ml-monitor.js:1288 | raw_or_unknown | — | — | — |
| `ml:getTrustScoreCalibrationReport` | `ml.getTrustScoreCalibrationReport` | src/renderer/pages/page-ml-monitor.js:2704 | raw_or_unknown | — | — | — |
| `ml:getVersionSnapshot` | `ml.getVersionSnapshot` | src/renderer/pages/page-ml-monitor.js:2005 | raw_or_unknown | — | — | — |
| `ml:handleDiscoveredFormula` | `ml.handleDiscoveredFormula` | src/renderer/pages/page-ml-monitor.js:1034 | ipc_result | — | — | — |
| `ml:health` | `ml.health` | src/renderer/app.js:1698<br>src/renderer/pages/page-dashboard.js:918<br>src/renderer/pages/page-ml-monitor.js:1285 | raw_or_unknown | — | — | — |
| `ml:pickExcelFile` | `ml.pickExcelFile` | src/renderer/pages/page-ml-monitor.js:1526 | raw_or_unknown | — | — | — |
| `ml:predict` | `ml.predict` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `ml:restart` | `ml.restart` | src/renderer/pages/page-ml-monitor.js:1262<br>src/renderer/pages/page-ml-monitor.js:1382 | raw_or_unknown | — | — | — |
| `ml:reverseInfer` | `ml.reverseInfer` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `ml:reverseInferCancel` | `ml.reverseInferCancel` | src/renderer/pages/page-ml-monitor.js:2297 | raw_or_unknown | — | — | — |
| `ml:reverseInferStatus` | `ml.reverseInferStatus` | src/renderer/pages/page-economics-center.js:618<br>src/renderer/pages/page-ml-monitor.js:2317<br>src/renderer/pages/page-ml-monitor.js:2347 | raw_or_unknown | — | — | — |
| `ml:reverseInferSubmit` | `ml.reverseInferSubmit` | src/renderer/pages/page-ml-monitor.js:2217 | raw_or_unknown | — | — | — |
| `ml:sampleClassStats` | `ml.sampleClassStats` | src/renderer/pages/page-dashboard.js:955<br>src/renderer/pages/page-ml-monitor.js:2052 | raw_or_unknown | — | — | — |
| `ml:setPythonPath` | `ml.setPythonPath` | src/renderer/pages/page-ml-monitor.js:1258<br>src/renderer/pages/page-settings.js:1168 | raw_or_unknown | — | — | — |
| `ml:setSchema` | `ml.setSchema` | src/renderer/pages/page-ml-monitor.js:1895<br>src/renderer/pages/page-ml-monitor.js:1916 | raw_or_unknown | — | — | — |
| `ml:stop` | `ml.stop` | src/renderer/pages/page-ml-monitor.js:1348 | raw_or_unknown | — | — | — |
| `ml:suggestSampling` | `ml.suggestSampling` | src/renderer/pages/page-ml-monitor.js:845 | ipc_result | — | — | — |
| `ml:trainFromArchived` | `ml.trainFromArchived` | src/renderer/pages/page-ml-monitor.js:1452 | raw_or_unknown | — | ✓ | consume(ml:trainFromArchived); high_risk_op(channel-as-op) |
| `ml:trainFromExcel` | `ml.trainFromExcel` | src/renderer/pages/page-ml-monitor.js:1604 | raw_or_unknown | — | — | — |
| `ml:trainingVersions` | `ml.trainingVersions` | src/renderer/pages/page-ml-monitor.js:1946 | raw_or_unknown | — | — | — |
| `ml:trainSentinelCheck` | `ml.trainSentinelCheck` | src/renderer/pages/page-ml-monitor.js:1481 | ipc_result | — | — | — |
| `ml:trainStatus` | `ml.trainStatus` | src/renderer/app.js:1837<br>src/renderer/pages/page-ml-monitor.js:736 | raw_or_unknown | — | — | — |
| `ml:updateBbn` | `ml.updateBbn` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `ml:validateExcel` | `ml.validateExcel` | src/renderer/pages/page-ml-monitor.js:1539 | raw_or_unknown | — | — | — |
| `ml:whatIfPoint` | `ml.whatIfPoint` | src/renderer/pages/page-ml-monitor.js:4062 | raw_or_unknown | — | — | — |
| `ml:whatIfSweep` | `ml.whatIfSweep` | src/renderer/pages/page-ml-monitor.js:4042 | raw_or_unknown | — | — | — |

### `moc`（6 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `moc:approve` | `moc.approve` | src/renderer/pages/page-safety-center.js:746 | ipc_result | — | — | — |
| `moc:assess` | `moc.assess` | src/renderer/pages/page-safety-center.js:725 | ipc_result | — | — | — |
| `moc:create` | `moc.create` | src/renderer/pages/page-safety-center.js:712 | ipc_result | — | — | — |
| `moc:get` | `moc.get` | src/renderer/pages/page-safety-center.js:491<br>src/renderer/pages/page-safety-center.js:673 | ipc_result | — | — | — |
| `moc:list` | `moc.list` | src/renderer/pages/page-safety-center.js:487 | ipc_result | — | — | — |
| `moc:reportHtml` | `moc.reportHtml` | src/renderer/pages/page-safety-center.js:756 | ipc_result | — | — | — |

### `model`（17 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `model:callExternalModel` | `model.callExternalModel` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | ✓ | consume(model:callExternalModel); high_risk_op(channel-as-op) |
| `model:deleteConfig` | `model.deleteConfig` | src/renderer/pages/page-settings.js:774 | ipc_result | — | — | — |
| `model:deleteProvider` | `model.deleteProvider` | src/renderer/pages/page-model-config.js:405 | ipc_result | — | — | — |
| `model:enqueue` | `model.enqueue` | src/renderer/pages/page-task-center.js:943 | ipc_result | — | ✓ | consume(model:enqueue); high_risk_op(channel-as-op) |
| `model:getActiveConfig` | `model.getActiveConfig` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `model:getConfig` | `model.getConfig` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `model:getProvider` | `model.getProvider` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `model:listArbitration` | `model.listArbitration` | src/renderer/pages/page-decision-center.js:265 | raw_or_unknown | — | — | — |
| `model:listConfigs` | `model.listConfigs` | src/renderer/pages/page-settings.js:661<br>src/renderer/pages/page-settings.js:733 | raw_or_unknown | — | — | — |
| `model:listProviders` | `model.listProviders` | src/renderer/app.js:1685<br>src/renderer/app.js:1711<br>src/renderer/pages/page-model-config.js:30<br>src/renderer/pages/page-model-config.js:343<br>src/renderer/pages/page-model-config.js:356<br>src/renderer/pages/page-model-config.js:395<br>…共 8 处 | raw_or_unknown | — | — | — |
| `model:queueStatus` | `model.queueStatus` | src/renderer/app.js:2934 | raw_or_unknown | — | — | — |
| `model:resetProviders` | `model.resetProviders` | src/renderer/pages/page-model-config.js:418 | ipc_result | — | — | — |
| `model:saveProvider` | `model.saveProvider` | src/renderer/pages/page-model-config.js:339<br>src/renderer/pages/page-model-config.js:354<br>src/renderer/pages/page-model-config.js:478 | ipc_result | — | — | — |
| `model:setConfig` | `model.setConfig` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `model:setDefaultProvider` | `model.setDefaultProvider` | src/renderer/pages/page-model-config.js:391 | ipc_result | — | ✓ | consume(model.activate); policy(model.activate) |
| `model:testConnection` | `model.testConnection` | src/renderer/pages/page-model-config.js:370 | raw_or_unknown | — | — | — |
| `model:upsertConfig` | `model.upsertConfig` | src/renderer/pages/page-settings.js:764 | ipc_result | — | — | — |

### `modelRegistry`（10 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `modelRegistry:activate` | `modelRegistry.activate` | src/renderer/pages/page-doe-center.js:900 | ipc_result | — | — | — |
| `modelRegistry:approve` | `modelRegistry.approve` | src/renderer/pages/page-doe-center.js:899 | ipc_result | — | — | — |
| `modelRegistry:generateCard` | `modelRegistry.generateCard` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `modelRegistry:getCard` | `modelRegistry.getCard` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `modelRegistry:list` | `modelRegistry.list` | src/renderer/pages/page-doe-center.js:765 | ipc_result | — | — | — |
| `modelRegistry:recordIndustrialValidation` | `modelRegistry.recordIndustrialValidation` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `modelRegistry:registerCandidate` | `modelRegistry.registerCandidate` | src/renderer/pages/page-doe-center.js:887 | ipc_result | — | — | — |
| `modelRegistry:releaseGate` | `modelRegistry.releaseGate` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `modelRegistry:rollback` | `modelRegistry.rollback` | src/renderer/pages/page-doe-center.js:901 | ipc_result | — | — | — |
| `modelRegistry:validate` | `modelRegistry.validate` | src/renderer/pages/page-doe-center.js:890 | ipc_result | — | — | — |

### `ocr`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `ocr:extractFromImage` | `ocr.extractFromImage` | src/renderer/pages/page-task-data-editor.js:4008 | ipc_result | — | — | — |
| `ocr:selectImage` | `ocr.selectImage` | src/renderer/pages/page-task-data-editor.js:4005 | ipc_result | — | — | — |

### `orchestrator`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `orchestrator:applyDecision` | `orchestrator.applyDecision` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `orchestrator:getStatus` | `orchestrator.getStatus` | src/renderer/app.js:2378<br>src/renderer/app.js:2570<br>src/renderer/pages/page-settings.js:984<br>src/renderer/pages/page-settings.js:1133 | ipc_result | — | — | — |
| `orchestrator:preview` | `orchestrator.preview` | src/renderer/pages/page-task-center.js:921 | ipc_result | — | — | — |

### `outbound`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `outbound:approve` | `outbound.approve` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `outbound:getPending` | `outbound.getPending` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `outbound:listAudits` | `outbound.listAudits` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `outbound:reject` | `outbound.reject` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `pack`（6 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `pack:export` | `pack.export` | src/renderer/pages/page-process-graph.js:3655 | ipc_result | — | — | — |
| `pack:exportDemoPack` | `pack.exportDemoPack` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `pack:import` | `pack.import` | src/renderer/pages/page-process-graph.js:3562 | ipc_result | — | ✓ | consume(pack.import); policy(pack.import) |
| `pack:importBundled` | `pack.importBundled` | src/renderer/pages/onboarding-wizard.js:159<br>src/renderer/pages/page-process-graph.js:3635 | ipc_result | — | ✓ | consume(pack.import); policy(pack.import) |
| `pack:listBundled` | `pack.listBundled` | src/renderer/pages/onboarding-wizard.js:50<br>src/renderer/pages/page-process-graph.js:3591 | ipc_result | — | — | — |
| `pack:selectAndPreview` | `pack.selectAndPreview` | src/renderer/pages/page-process-graph.js:3515 | ipc_result | — | — | — |

### `process`（40 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `process:checkFieldDesensitization` | `process.checkFieldDesensitization` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:clearTaskSection` | `process.clearTaskSection` | src/renderer/pages/page-task-data-editor.js:3245 | raw_or_unknown | — | — | — |
| `process:createCatalogMetric` | `process.createCatalogMetric` | src/renderer/pages/page-process-graph.js:4893 | raw_or_unknown | — | — | — |
| `process:createRawMaterialCatalog` | `process.createRawMaterialCatalog` | src/renderer/pages/page-process-graph.js:4810<br>src/renderer/pages/page-task-data-editor.js:3321 | raw_or_unknown | — | — | — |
| `process:deleteCatalogMetric` | `process.deleteCatalogMetric` | src/renderer/pages/page-process-graph.js:4904 | raw_or_unknown | — | — | — |
| `process:deleteDeviceArea` | `process.deleteDeviceArea` | src/renderer/pages/page-task-data-editor.js:3225 | raw_or_unknown | — | — | — |
| `process:deleteEvent` | `process.deleteEvent` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:deleteLagConfig` | `process.deleteLagConfig` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:deleteProductResultValue` | `process.deleteProductResultValue` | src/renderer/pages/page-task-data-editor.js:2968 | raw_or_unknown | — | — | — |
| `process:deleteRawMaterial` | `process.deleteRawMaterial` | src/renderer/pages/page-task-data-editor.js:3198 | raw_or_unknown | — | — | — |
| `process:deleteRawMaterialCatalog` | `process.deleteRawMaterialCatalog` | src/renderer/pages/page-process-graph.js:4823<br>src/renderer/pages/page-task-data-editor.js:3347 | raw_or_unknown | — | — | — |
| `process:deleteRawMaterialMetricValue` | `process.deleteRawMaterialMetricValue` | src/renderer/pages/page-task-data-editor.js:3208 | raw_or_unknown | — | — | — |
| `process:getHistoricalParamStats` | `process.getHistoricalParamStats` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:importSubgraph` | `process.importSubgraph` | src/renderer/pages/page-task-data-editor.js:2297 | raw_or_unknown | — | — | — |
| `process:listCatalogMetrics` | `process.listCatalogMetrics` | src/renderer/pages/page-process-graph.js:4853<br>src/renderer/pages/page-process-graph.js:4896<br>src/renderer/pages/page-process-graph.js:4906<br>src/renderer/pages/page-task-data-editor.js:3167 | raw_or_unknown | — | — | — |
| `process:listDataQualityFlags` | `process.listDataQualityFlags` | src/renderer/pages/page-task-data-editor.js:2503 | raw_or_unknown | — | — | — |
| `process:listEvents` | `process.listEvents` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:listFieldTemplates` | `process.listFieldTemplates` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:listLagConfigs` | `process.listLagConfigs` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:listRawMaterialCatalog` | `process.listRawMaterialCatalog` | src/renderer/pages/page-process-graph.js:4730<br>src/renderer/pages/page-task-data-editor.js:3106<br>src/renderer/pages/page-task-data-editor.js:3258<br>src/renderer/pages/page-task-data-editor.js:3323<br>src/renderer/pages/page-task-data-editor.js:3331<br>src/renderer/pages/page-task-data-editor.js:3349 | raw_or_unknown | — | — | — |
| `process:saveDataQualityFlag` | `process.saveDataQualityFlag` | src/renderer/pages/page-task-data-editor.js:2602 | raw_or_unknown | — | — | — |
| `process:saveDeviceAreas` | `process.saveDeviceAreas` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveEvent` | `process.saveEvent` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveLagConfig` | `process.saveLagConfig` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveMetricValues` | `process.saveMetricValues` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveProcessStages` | `process.saveProcessStages` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveProcessUnits` | `process.saveProcessUnits` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveProductResultValues` | `process.saveProductResultValues` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveRawMaterial` | `process.saveRawMaterial` | src/renderer/pages/page-task-data-editor.js:3158 | raw_or_unknown | — | — | — |
| `process:saveRawMaterialMetrics` | `process.saveRawMaterialMetrics` | src/renderer/pages/page-task-data-editor.js:3179 | raw_or_unknown | — | — | — |
| `process:saveStageResultValues` | `process.saveStageResultValues` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:saveTaskDataAtomic` | `process.saveTaskDataAtomic` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:updateCatalogMetric` | `process.updateCatalogMetric` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:updateLagConfig` | `process.updateLagConfig` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `process:updateMetricValue` | `process.updateMetricValue` | src/renderer/pages/page-task-data-editor.js:3370<br>src/renderer/pages/page-task-data-editor.js:3377<br>src/renderer/pages/page-task-data-editor.js:3401<br>src/renderer/pages/page-task-data-editor.js:3473 | raw_or_unknown | — | — | — |
| `process:updateProductMetricValue` | `process.updateProductMetricValue` | src/renderer/pages/page-task-data-editor.js:3815 | raw_or_unknown | — | — | — |
| `process:updateRawMaterialCatalog` | `process.updateRawMaterialCatalog` | src/renderer/pages/page-process-graph.js:4805<br>src/renderer/pages/page-task-data-editor.js:3330 | raw_or_unknown | — | — | — |
| `process:updateRawMaterialMetricValue` | `process.updateRawMaterialMetricValue` | src/renderer/pages/page-task-data-editor.js:3359<br>src/renderer/pages/page-task-data-editor.js:3361<br>src/renderer/pages/page-task-data-editor.js:3487 | raw_or_unknown | — | — | — |
| `process:updateStageResultValue` | `process.updateStageResultValue` | src/renderer/pages/page-task-data-editor.js:3806 | raw_or_unknown | — | — | — |
| `process:valueSanityCheck` | `process.valueSanityCheck` | src/renderer/pages/page-task-data-editor.js:3914 | raw_or_unknown | — | — | — |

### `prompt`（17 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `prompt:activateVersion` | `prompt.activateVersion` | src/renderer/pages/page-prompt-center.js:196 | ipc_result | — | ✓ | consume(prompt.activate); policy(prompt.activate) |
| `prompt:canDeleteVersion` | `prompt.canDeleteVersion` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:createVersion` | `prompt.createVersion` | src/renderer/pages/page-prompt-center.js:392 | raw_or_unknown | — | — | — |
| `prompt:deleteVersion` | `prompt.deleteVersion` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:getActiveTemplate` | `prompt.getActiveTemplate` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:getProcessDomainBlock` | `prompt.getProcessDomainBlock` | src/renderer/pages/page-prompt-center.js:409 | ipc_result | — | — | — |
| `prompt:getTemplateDetail` | `prompt.getTemplateDetail` | src/renderer/pages/page-prompt-center.js:38<br>src/renderer/pages/page-prompt-center.js:95 | raw_or_unknown | — | — | — |
| `prompt:getUsageByTask` | `prompt.getUsageByTask` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:getVersionDetail` | `prompt.getVersionDetail` | src/renderer/pages/page-prompt-center.js:204<br>src/renderer/pages/page-prompt-center.js:250<br>src/renderer/pages/page-prompt-center.js:251<br>src/renderer/pages/page-prompt-center.js:347 | raw_or_unknown | — | — | — |
| `prompt:getVersionWinRates` | `prompt.getVersionWinRates` | src/renderer/pages/page-prompt-center.js:101 | raw_or_unknown | — | — | — |
| `prompt:isSeedVersion` | `prompt.isSeedVersion` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:listTemplates` | `prompt.listTemplates` | src/renderer/app.js:1640<br>src/renderer/pages/page-prompt-center.js:8<br>src/renderer/pages/page-settings.js:1371 | raw_or_unknown | — | — | — |
| `prompt:listVersions` | `prompt.listVersions` | src/renderer/pages/page-prompt-center.js:40<br>src/renderer/pages/page-prompt-center.js:97 | raw_or_unknown | — | — | — |
| `prompt:renderPreview` | `prompt.renderPreview` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:renderTemplate` | `prompt.renderTemplate` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `prompt:rollbackVersion` | `prompt.rollbackVersion` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | ✓ | consume(prompt.activate); policy(prompt.activate) |
| `prompt:setProcessDomainBlock` | `prompt.setProcessDomainBlock` | src/renderer/pages/page-prompt-center.js:486 | ipc_result | — | — | — |

### `prop`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `prop:deleteCorrelation` | `prop.deleteCorrelation` | src/renderer/pages/page-process-graph.js:6314 | ipc_result | — | — | — |
| `prop:listCorrelations` | `prop.listCorrelations` | src/renderer/pages/page-process-graph.js:6045 | ipc_result | — | — | — |
| `prop:lookup` | `prop.lookup` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `prop:upsertCorrelation` | `prop.upsertCorrelation` | src/renderer/pages/page-process-graph.js:6252<br>src/renderer/pages/page-process-graph.js:6293 | ipc_result | — | — | — |

### `rag`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `rag:distillRule` | `rag.distillRule` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `rag:rebuild` | `rag.rebuild` | src/renderer/pages/page-ml-monitor.js:3736 | ipc_result | — | — | — |
| `rag:retrieve` | `rag.retrieve` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `rag:status` | `rag.status` | src/renderer/pages/page-ml-monitor.js:3669 | ipc_result | — | — | — |

### `recommendation`（6 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `recommendation:decide` | `recommendation.decide` | src/renderer/pages/page-decision-center.js:847 | raw_or_unknown | — | — | — |
| `recommendation:decideBatch` | `recommendation.decideBatch` | src/renderer/pages/page-decision-center.js:923 | ipc_result | — | — | — |
| `recommendation:getDetail` | `recommendation.getDetail` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `recommendation:getFeedbacks` | `recommendation.getFeedbacks` | src/renderer/pages/page-task-center.js:1875 | raw_or_unknown | — | — | — |
| `recommendation:listByTask` | `recommendation.listByTask` | src/renderer/pages/page-decision-center.js:227<br>src/renderer/pages/page-task-center.js:1874 | raw_or_unknown | — | — | — |
| `recommendation:saveFeedback` | `recommendation.saveFeedback` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |

### `report`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `report:exportDoc` | `report.exportDoc` / `report.exportDocRegistered` | src/renderer/pages/audit-compliance.js:100<br>src/renderer/pages/page-scaleup-center.js:1046<br>src/renderer/pages/page-task-center.js:1943<br>src/renderer/pages/page-case-review.js:348<br>src/renderer/pages/page-safety-center.js:457<br>src/renderer/pages/page-safety-center.js:760 | raw_or_unknown | — | — | — |
| `report:exportPdf` | `report.exportPdf` / `report.exportPdfRegistered` | src/renderer/pages/audit-compliance.js:100<br>src/renderer/pages/page-scaleup-center.js:1045<br>src/renderer/pages/page-task-center.js:1925 | raw_or_unknown | — | — | — |

### `routing`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `routing:getConfig` | `routing.getConfig` | src/renderer/pages/page-settings.js:986<br>src/renderer/pages/page-task-center.js:1035 | ipc_result | — | — | — |
| `routing:getModeStatus` | `routing.getModeStatus` | src/renderer/pages/page-context-view.js:105 | ipc_result | — | — | — |
| `routing:setConfig` | `routing.setConfig` | src/renderer/app.js:2557 | ipc_result | — | ✓ | consume(setting.setMultiple) |

### `rule`（24 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `rule:confirmDraftRule` | `rule.confirmDraftRule` | src/renderer/pages/page-rules-center.js:524 | ipc_result | — | ✓ | consume(rule:confirmDraftRule); high_risk_op(channel-as-op) |
| `rule:countDraftRules` | `rule.countDraftRules` | src/renderer/pages/page-dashboard.js:939<br>src/renderer/pages/page-rules-center.js:86 | ipc_result | — | — | — |
| `rule:createCaseReviewFromTask` | `rule.createCaseReviewFromTask` | src/renderer/pages/page-case-review.js:501 | raw_or_unknown | — | — | — |
| `rule:createConstraintRule` | `rule.createConstraintRule` | src/renderer/pages/page-rules-center.js:399 | raw_or_unknown | — | — | — |
| `rule:createExpertExperience` | `rule.createExpertExperience` | src/renderer/pages/page-experience-center.js:259 | raw_or_unknown | — | — | — |
| `rule:deleteCaseReview` | `rule.deleteCaseReview` | src/renderer/pages/page-case-review.js:650 | raw_or_unknown | — | — | — |
| `rule:deleteConstraintRule` | `rule.deleteConstraintRule` | src/renderer/pages/page-rules-center.js:510 | ipc_result | — | ✓ | consume(rule:deleteConstraintRule); high_risk_op(channel-as-op) |
| `rule:deleteExpertExperience` | `rule.deleteExpertExperience` | src/renderer/pages/page-experience-center.js:341 | ipc_result | — | ✓ | consume(rule:deleteExpertExperience); high_risk_op(channel-as-op) |
| `rule:deleteExpressionRule` | `rule.deleteExpressionRule` | src/renderer/pages/page-rules-center.js:706 | ipc_result | — | ✓ | consume(rule:deleteExpressionRule); high_risk_op(channel-as-op) |
| `rule:exportConstraintRules` | `rule.exportConstraintRules` | src/renderer/pages/page-rules-center.js:546 | raw_or_unknown | — | — | — |
| `rule:getCaseReviewDetail` | `rule.getCaseReviewDetail` | src/renderer/pages/page-case-review.js:510 | raw_or_unknown | — | — | — |
| `rule:getConstraintRuleDetail` | `rule.getConstraintRuleDetail` | src/renderer/pages/page-rules-center.js:410<br>src/renderer/pages/page-rules-center.js:432 | raw_or_unknown | — | — | — |
| `rule:getExpertExperienceDetail` | `rule.getExpertExperienceDetail` | src/renderer/pages/page-experience-center.js:303 | raw_or_unknown | — | — | — |
| `rule:ignoreDraftRule` | `rule.ignoreDraftRule` | src/renderer/pages/page-rules-center.js:536 | ipc_result | — | — | — |
| `rule:importConstraintRules` | `rule.importConstraintRules` | src/renderer/pages/page-rules-center.js:557 | raw_or_unknown | — | — | — |
| `rule:listCaseReviews` | `rule.listCaseReviews` | src/renderer/pages/page-case-review.js:168<br>src/renderer/pages/page-case-review.js:447 | raw_or_unknown | — | — | — |
| `rule:listConstraintRules` | `rule.listConstraintRules` | src/renderer/pages/command-palette.js:107<br>src/renderer/pages/page-dashboard.js:967<br>src/renderer/pages/page-rules-center.js:85<br>src/renderer/pages/page-rules-center.js:257 | raw_or_unknown | — | — | — |
| `rule:listExpertExperiences` | `rule.listExpertExperiences` | src/renderer/pages/page-experience-center.js:30 | raw_or_unknown | — | — | — |
| `rule:listExpressionRules` | `rule.listExpressionRules` | src/renderer/pages/page-rules-center.js:600 | ipc_result | — | — | — |
| `rule:markCaseAsGoldenTask` | `rule.markCaseAsGoldenTask` | src/renderer/pages/page-case-review.js:613 | raw_or_unknown | — | — | — |
| `rule:saveExpressionRule` | `rule.saveExpressionRule` | src/renderer/pages/page-rules-center.js:694<br>src/renderer/pages/page-rules-center.js:1075 | ipc_result | — | ✓ | consume(rule.expression.edit); policy(rule.expression.edit) |
| `rule:updateCaseReview` | `rule.updateCaseReview` | src/renderer/pages/page-case-review.js:624<br>src/renderer/pages/page-case-review.js:637 | raw_or_unknown | — | — | — |
| `rule:updateConstraintRule` | `rule.updateConstraintRule` | src/renderer/pages/page-rules-center.js:486<br>src/renderer/pages/page-rules-center.js:498 | raw_or_unknown | — | — | — |
| `rule:updateExpertExperience` | `rule.updateExpertExperience` | src/renderer/pages/page-experience-center.js:328 | raw_or_unknown | — | — | — |

### `rulecheck`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `rule:checkMLOutput` | `rulecheck.checkMLOutput` | src/renderer/pages/page-decision-center.js:304 | raw_or_unknown | — | — | — |
| `rule:checkRestored` | `rulecheck.checkRestored` | src/renderer/pages/page-decision-center.js:310 | raw_or_unknown | — | — | — |

### `sandbox`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `sandbox:enter` | `sandbox.enter` | src/renderer/pages/page-settings.js:335 | ipc_result | — | — | — |
| `sandbox:exit` | `sandbox.exit` | src/renderer/pages/page-settings.js:354 | ipc_result | — | ✓ | consume(sandbox.wipe) |
| `sandbox:getStatus` | `sandbox.getStatus` | src/renderer/app.js:1907<br>src/renderer/pages/page-context-view.js:106<br>src/renderer/pages/page-settings.js:270<br>src/renderer/pages/page-training-center.js:208 | ipc_result | — | — | — |

### `scaleup`（26 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `mechanism:delete` | `scaleup.mechanismDelete` | src/renderer/pages/page-scaleup-center.js:2331 | ipc_result | — | — | — |
| `mechanism:list` | `scaleup.mechanismList` | src/renderer/pages/page-scaleup-center.js:2011 | ipc_result | — | — | — |
| `mechanism:resetBuiltins` | `scaleup.mechanismResetBuiltins` | src/renderer/pages/page-scaleup-center.js:2342 | ipc_result | — | — | — |
| `mechanism:save` | `scaleup.mechanismSave` | src/renderer/pages/page-scaleup-center.js:2298<br>src/renderer/pages/page-scaleup-center.js:2320 | ipc_result | — | — | — |
| `scaleup:archiveProject` | `scaleup.archiveProject` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `scaleup:assessEcon` | `scaleup.assessEcon` | src/renderer/pages/page-scaleup-center.js:1826 | ipc_result | — | — | — |
| `scaleup:assessRisk` | `scaleup.assessRisk` | src/renderer/pages/page-scaleup-center.js:1542 | ipc_result | — | — | — |
| `scaleup:completeProject` | `scaleup.completeProject` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `scaleup:createProject` | `scaleup.createProject` | src/renderer/pages/page-scaleup-center.js:1698 | ipc_result | ✓ | ✓ | policy(scaleup.edit); executePolicy |
| `scaleup:deleteProject` | `scaleup.deleteProject` | src/renderer/pages/page-scaleup-center.js:1873 | ipc_result | — | — | — |
| `scaleup:diffTopology` | `scaleup.diffTopology` | src/renderer/pages/page-scaleup-center.js:1223 | ipc_result | — | — | — |
| `scaleup:exportFeasibilityReport` | `scaleup.exportFeasibilityReport` | src/renderer/pages/page-scaleup-center.js:1040 | ipc_result | — | — | — |
| `scaleup:familySummary` | `scaleup.familySummary` | src/renderer/pages/page-dashboard.js:740<br>src/renderer/pages/page-scaleup-center.js:908 | ipc_result | — | — | — |
| `scaleup:getActualCandidates` | `scaleup.getActualCandidates` | src/renderer/pages/page-scaleup-center.js:969 | ipc_result | — | — | — |
| `scaleup:getLevelCurrentValues` | `scaleup.getLevelCurrentValues` | src/renderer/pages/page-scaleup-center.js:549 | ipc_result | — | — | — |
| `scaleup:getProject` | `scaleup.getProject` | src/renderer/pages/page-scaleup-center.js:133<br>src/renderer/pages/scaleup-api.js:7 | ipc_result | — | — | — |
| `scaleup:globalSensitivity` | `scaleup.globalSensitivity` | src/renderer/pages/page-scaleup-center.js:1548 | ipc_result | — | — | — |
| `scaleup:listBasisTasks` | `scaleup.listBasisTasks` | src/renderer/pages/page-scaleup-center.js:581 | ipc_result | — | — | — |
| `scaleup:listFamilyTags` | `scaleup.listFamilyTags` | src/renderer/pages/page-scaleup-center.js:909 | ipc_result | — | — | — |
| `scaleup:listProjects` | `scaleup.listProjects` | src/renderer/pages/page-scaleup-center.js:130<br>src/renderer/pages/scaleup-api.js:6 | ipc_result | — | — | — |
| `scaleup:listRuns` | `scaleup.listRuns` | src/renderer/pages/page-scaleup-center.js:660<br>src/renderer/pages/page-scaleup-center.js:1257<br>src/renderer/pages/page-scaleup-center.js:1581<br>src/renderer/pages/scaleup-api.js:8 | ipc_result | — | — | — |
| `scaleup:projectSummary` | `scaleup.projectSummary` | src/renderer/pages/page-scaleup-center.js:186<br>src/renderer/pages/page-scaleup-center.js:412<br>src/renderer/pages/page-scaleup-center.js:661<br>src/renderer/pages/page-scaleup-center.js:1258<br>src/renderer/pages/page-scaleup-center.js:1583 | ipc_result | — | — | — |
| `scaleup:recordActuals` | `scaleup.recordActuals` | src/renderer/pages/page-scaleup-center.js:1010 | ipc_result | — | — | — |
| `scaleup:run` | `scaleup.run` | src/renderer/pages/page-scaleup-center.js:1792 | ipc_result | ✓ | ✓ | policy(scaleup.edit); executePolicy |
| `scaleup:setFamilyTag` | `scaleup.setFamilyTag` | src/renderer/pages/page-scaleup-center.js:893 | ipc_result | — | — | — |
| `scaleup:upsertLevel` | `scaleup.upsertLevel` | src/renderer/pages/page-scaleup-center.js:1757 | ipc_result | ✓ | ✓ | policy(scaleup.edit); executePolicy |

### `setting`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `setting:clearDatabase` | `setting.clearDatabase` | src/renderer/pages/page-settings.js:1533 | ipc_result | — | ✓ | consume(setting.clearDatabase) |
| `setting:get` | `setting.get` | src/renderer/app.js:2623<br>src/renderer/app.js:2662<br>src/renderer/app.js:2806<br>src/renderer/app.js:2825<br>src/renderer/pages/page-audit-center.js:2231<br>src/renderer/pages/page-decision-center.js:2012<br>…共 15 处 | raw_or_unknown | — | — | — |
| `setting:getAll` | `setting.getAll` | src/renderer/app.js:1607<br>src/renderer/app.js:2336<br>src/renderer/pages/page-audit-center.js:225<br>src/renderer/pages/page-audit-center.js:240<br>src/renderer/pages/page-backup.js:14<br>src/renderer/pages/page-data-gateway.js:748<br>…共 7 处 | raw_or_unknown | — | — | — |
| `setting:getSuperDevPasswordStatus` | `setting.getSuperDevPasswordStatus` | src/renderer/pages/page-settings.js:1428 | raw_or_unknown | — | — | — |
| `setting:selectDirectory` | `setting.selectDirectory` | src/renderer/pages/page-backup.js:512<br>src/renderer/pages/page-backup.js:661 | raw_or_unknown | — | — | — |
| `setting:set` | `setting.set` | src/renderer/app.js:2603<br>src/renderer/app.js:2609<br>src/renderer/app.js:2617<br>src/renderer/app.js:2761<br>src/renderer/app.js:2795<br>src/renderer/app.js:2818<br>…共 20 处 | raw_or_unknown | — | — | — |
| `setting:setMultiple` | `setting.setMultiple` | src/renderer/pages/page-data-gateway.js:804 | raw_or_unknown | — | ✓ | consume(setting.setMultiple); policy(setting.setMultiple) |
| `setting:setSuperDevPassword` | `setting.setSuperDevPassword` | src/renderer/pages/page-settings.js:1491 | ipc_result | — | ✓ | consume(setting.setSuperDevPassword) |

### `sop`（7 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `sop:createRevision` | `sop.createRevision` | src/renderer/pages/page-case-review.js:366 | ipc_result | — | — | — |
| `sop:generate` | `sop.generate` | src/renderer/pages/page-case-review.js:339 | ipc_result | — | — | — |
| `sop:get` | `sop.get` | src/renderer/pages/page-case-review.js:397 | ipc_result | — | — | — |
| `sop:issue` | `sop.issue` | src/renderer/pages/page-case-review.js:356 | ipc_result | — | — | — |
| `sop:list` | `sop.list` | src/renderer/pages/page-case-review.js:320 | ipc_result | — | — | — |
| `sop:reportHtml` | `sop.reportHtml` | src/renderer/pages/page-case-review.js:346 | ipc_result | — | — | — |
| `sop:update` | `sop.update` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |

### `task`（18 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `task:archive` | — | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `task:clone` | `task.clone` | src/renderer/pages/page-task-center.js:684 | raw_or_unknown | — | — | — |
| `task:create` | `task.create` | src/renderer/pages/page-task-center.js:398 | raw_or_unknown | — | — | — |
| `task:delete` | `task.delete` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | ✓ | consume(task:delete); high_risk_op(channel-as-op) |
| `task:deleteWithCascade` | `task.deleteWithCascade` | src/renderer/pages/page-task-center.js:797 | raw_or_unknown | — | ✓ | consume(task:deleteWithCascade); high_risk_op(channel-as-op) |
| `task:getByCode` | `task.getByCode` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `task:getById` | `task.getById` | src/renderer/pages/page-decision-center.js:228<br>src/renderer/pages/page-decision-center.js:894<br>src/renderer/pages/page-task-center.js:696<br>src/renderer/pages/page-task-center.js:1666<br>src/renderer/pages/page-task-center.js:1871 | raw_or_unknown | — | — | — |
| `task:getDetail` | `task.getDetail` | src/renderer/pages/page-ml-monitor.js:3908<br>src/renderer/pages/page-task-center.js:433<br>src/renderer/pages/page-task-center.js:1873<br>src/renderer/pages/page-task-data-editor.js:396<br>src/renderer/pages/page-task-data-editor.js:468<br>src/renderer/pages/page-task-data-editor.js:492<br>…共 11 处 | raw_or_unknown | — | — | — |
| `task:list` | `task.list` | src/renderer/app.js:1513<br>src/renderer/pages/command-palette.js:92<br>src/renderer/pages/onboarding-wizard.js:30<br>src/renderer/pages/page-audit-center.js:235<br>src/renderer/pages/page-case-review.js:161<br>src/renderer/pages/page-case-review.js:441<br>…共 20 处 | raw_or_unknown | — | — | — |
| `task:listArchived` | `task.listArchived` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `task:listSoftArchived` | `task.listSoftArchived` | src/renderer/pages/page-recycle-bin.js:34 | raw_or_unknown | — | — | — |
| `task:receiveOfflineResult` | `task.receiveOfflineResult` | src/renderer/pages/page-task-center.js:1834 | raw_or_unknown | — | — | — |
| `task:restoreArchived` | `task.restoreArchived` | src/renderer/pages/page-task-center.js:831 | raw_or_unknown | — | — | — |
| `task:saveLocalNotes` | `task.saveLocalNotes` | src/renderer/pages/page-task-data-editor.js:1955 | ipc_result | — | — | — |
| `task:setUnread` | `task.setUnread` | src/renderer/pages/page-decision-center.js:223<br>src/renderer/pages/page-decision-center.js:1168<br>src/renderer/pages/page-task-center.js:428<br>src/renderer/pages/page-task-center.js:1867 | raw_or_unknown | — | — | — |
| `task:softArchive` | `task.softArchive` | src/renderer/pages/page-task-center.js:739 | raw_or_unknown | — | — | — |
| `task:transition` | `task.transition` | src/renderer/pages/page-decision-center.js:897<br>src/renderer/pages/page-task-center.js:698<br>src/renderer/pages/page-task-center.js:952<br>src/renderer/pages/page-task-center.js:1305<br>src/renderer/pages/page-task-center.js:1472<br>src/renderer/pages/page-task-center.js:1507<br>…共 10 处 | raw_or_unknown | — | — | — |
| `task:update` | `task.update` | src/renderer/pages/page-task-center.js:1332<br>src/renderer/pages/page-task-data-editor.js:435<br>src/renderer/pages/page-task-data-editor.js:457 | raw_or_unknown | — | — | — |

### `template`（2 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `template:exportTaskData` | `template.exportTaskData` | src/renderer/pages/page-task-data-editor.js:3847 | raw_or_unknown | — | — | — |
| `template:importTaskData` | `template.importTaskData` | src/renderer/pages/page-task-data-editor.js:3880 | raw_or_unknown | — | — | — |

### `trace`（8 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `trace:addEdge` | `trace.addEdge` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `trace:appendEvent` | `trace.appendEvent` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `trace:deleteEdge` | `trace.deleteEdge` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `trace:down` | `trace.down` | src/renderer/pages/page-case-review.js:303 | ipc_result | — | — | — |
| `trace:impact` | `trace.impact` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `trace:listEvents` | `trace.listEvents` | —（无渲染端消费，见「三、未消费入口」） | ipc_result | — | — | — |
| `trace:seedAll` | `trace.seedAll` | src/renderer/pages/page-case-review.js:313 | ipc_result | — | — | — |
| `trace:up` | `trace.up` | src/renderer/pages/page-case-review.js:303 | ipc_result | — | — | — |

### `training`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `training:action` | `training.action` | src/renderer/pages/page-training-center.js:277 | ipc_result | — | — | — |
| `training:finish` | `training.finish` | src/renderer/pages/page-training-center.js:287 | ipc_result | — | — | — |
| `training:listSessions` | `training.listSessions` | src/renderer/pages/page-training-center.js:219 | ipc_result | — | — | — |
| `training:start` | `training.start` | src/renderer/pages/page-training-center.js:241<br>src/renderer/pages/page-training-center.js:254 | ipc_result | — | — | — |

### `unit`（4 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `unit:add` | `unit.add` | src/renderer/pages/page-process-graph.js:6121 | ipc_result | — | ✓ | policy(graph.edit) |
| `unit:delete` | `unit.delete` | src/renderer/pages/page-process-graph.js:6131 | ipc_result | — | ✓ | policy(graph.edit) |
| `unit:listAll` | `unit.listAll` | src/renderer/pages/page-process-graph.js:6054 | ipc_result | — | — | — |
| `unit:listForSelect` | `unit.listForSelect` | src/renderer/app.js:2457 | ipc_result | — | — | — |

### `update`（6 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `update:apply` | `update.apply` | src/renderer/pages/page-settings.js:910 | raw_or_unknown | — | — | — |
| `update:getDisplayVersion` | `update.getDisplayVersion` | src/renderer/app.js:2117<br>src/renderer/pages/page-settings.js:838 | raw_or_unknown | — | — | — |
| `update:getVersion` | `update.getVersion` | —（无渲染端消费，见「三、未消费入口」） | raw_or_unknown | — | — | — |
| `update:listHistory` | `update.listHistory` | src/renderer/pages/page-settings.js:943 | raw_or_unknown | — | — | — |
| `update:rollback` | `update.rollback` | src/renderer/pages/page-settings.js:927 | raw_or_unknown | — | — | — |
| `update:verify` | `update.verify` | src/renderer/pages/page-settings.js:893 | raw_or_unknown | — | — | — |

### `window`（3 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `window:close` | `window.close` | src/renderer/pages/index-actions.js:28 | raw_or_unknown | — | — | — |
| `window:maximize` | `window.maximize` | src/renderer/pages/index-actions.js:27 | raw_or_unknown | — | — | — |
| `window:minimize` | `window.minimize` | src/renderer/pages/index-actions.js:26 | raw_or_unknown | — | — | — |

### `workflow`（1 条）

| channel | preload 方法 | 渲染端消费方 | 返回轨 | schema | Token | 证据 |
|---|---|---|---|---|---|---|
| `workflow:submitExecutionFeedback` | `workflow.submitExecutionFeedback` | src/renderer/pages/page-decision-center.js:1304 | ipc_result | — | — | — |

## 三、101 个「preload 暴露但渲染端不消费」入口（评审专用，仅事实标注，不作删除结论）

来自 `ipc-contract-check.js` 的 `EXPOSED_API_WITHOUT_RENDERER` 警告（report-only，不影响 `ipc:contract` PASS）。
下表按域列出，并在仓库内 `scripts/ test/ docs/ src/main/ src/services/ ml/`（排除 preload.ts 与 handler 注册文件自身）搜索该 channel 字面量的其他引用，作为「谁在用」的事实线索。
**分类仅描述"在哪类文件中找到引用"，不代表可删除评估；"未发现仓库内其他引用"也不意味着应删除**（可能是预留接口/规划中功能/仅供未来 CDP 网关或外部集成调用），需人工逐条核实。

- 未消费入口总数：**101**（与 `ipc:contract` 活口径一致：101）
- 域分布：
  - `process`：18 条
  - `prompt`：8 条
  - `desensitization`：5 条
  - `graph`：5 条
  - `model`：5 条
  - `trace`：5 条
  - `modelRegistry`：4 条
  - `outbound`：4 条
  - `audit`：3 条
  - `cdp`：3 条
  - `ml`：3 条
  - `task`：3 条
  - `backup`：2 条
  - `econ`：2 条
  - `experiment`：2 条
  - `fewShot`：2 条
  - `integrity`：2 条
  - `rag`：2 条
  - `recommendation`：2 条
  - `scaleup`：2 条
  - `auth`：1 条
  - `cycle`：1 条
  - `diag`：1 条
  - `dict`：1 条
  - `dpo`：1 条
  - `event`：1 条
  - `field`：1 条
  - `finetune`：1 条
  - `goldenBatch`：1 条
  - `labReport`：1 条
  - `local`：1 条
  - `localReport`：1 条
  - `manifest`：1 条
  - `orchestrator`：1 条
  - `pack`：1 条
  - `prop`：1 条
  - `report`：1 条
  - `sop`：1 条
  - `update`：1 条

| 域 | API | channel | 分类 | 仓库内其他引用 |
|---|---|---|---|---|
| `audit` | `audit.getActiveTemplateForTaskType` | `audit:getActiveTemplateForTaskType` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `audit` | `audit.listTaskFieldMappings` | `audit:listTaskFieldMappings` | 测试引用 | test/v57-s2a-audit-access.js:82 |
| `audit` | `audit.updateStrategyTemplate` | `audit:updateStrategyTemplate` | 测试引用 | test/run-tests.js:8590 |
| `auth` | `auth.hasPassword` | `auth:hasUsers` | 脚本/工具引用 | scripts/ipc-contract-check.js:40<br>src/main/ipc-auth-gate.ts:28 |
| `backup` | `backup.create` | `backup:create` | 测试引用 | test/v57-w6-integrity-repair.js:49<br>src/main/ipc-auth-gate.ts:41 |
| `backup` | `backup.verify` | `backup:verify` | 测试引用 | test/v57-t3-fault-injection.js:121<br>src/main/ipc-auth-gate.ts:41 |
| `cdp` | `cdp.import` | `cdp:import` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `cdp` | `cdp.listExports` | `cdp:listExports` | 测试引用 | test/v57-s2a-model-access.js:105 |
| `cdp` | `cdp.verify` | `cdp:verify` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `cycle` | `cycle.update` | `cycle:update` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `desensitization` | `desensitization.getMappings` | `desensitization:getMappings` | 测试引用 | test/v57-s2a-audit-access.js:86 |
| `desensitization` | `desensitization.pipelineRestore` | `desensitization:pipelineRestore` | 测试引用 | test/v57-s2a-audit-access.js:87 |
| `desensitization` | `desensitization.preview` | `desensitization:preview` | 测试引用 | test/v57-s2a-audit-access.js:84 |
| `desensitization` | `desensitization.process` | `desensitization:process` | 测试引用 | test/v57-s2a-audit-access.js:85 |
| `desensitization` | `desensitization.restore` | `desensitization:restore` | 测试引用 | test/v57-s2a-audit-access.js:86<br>src/main/ipc-capabilities.ts:101 |
| `diag` | `diag.sessions` | `diag:sessions` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `dict` | `dict.getField` | `dict:getField` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `dpo` | `dpo.listPairs` | `dpo:listPairs` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `econ` | `econ.listLegacyFieldLinks` | `econ:listLegacyFieldLinks` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `econ` | `econ.marginalImpactDistribution` | `econ:marginalImpactDistribution` | 测试引用 | test/v57-s2d1-econ-access.js:107 |
| `event` | `event.update` | `event:update` | 测试引用 | test/v57-s2d2-events-trace-access.js:137 |
| `experiment` | `experiment.assign` | `experiment:assign` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `experiment` | `experiment.listFeedbackCandidates` | `experiment:listFeedbackCandidates` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `fewShot` | `fewShot.retrieve` | `fewShot:retrieve` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `fewShot` | `fewShot.validate` | `fewShot:validate` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `field` | `field.listRestoreAuditLogs` | `field:listRestoreAuditLogs` | 测试引用 | test/v57-s2a-audit-access.js:88<br>test/v57-s4-audit-disclosure.js:81 |
| `finetune` | `finetune.getProviderInfo` | `finetune:getProviderInfo` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `goldenBatch` | `goldenBatch.isGolden` | `goldenBatch:isGolden` | 测试引用 | test/v57-s2d1-golden-graph-access.js:86 |
| `graph` | `graph.batchUpdatePositions` | `graph:batchUpdatePositions` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `graph` | `graph.extractSubgraph` | `graph:extractSubgraph` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `graph` | `graph.getEdge` | `graph:getEdge` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `graph` | `graph.getNode` | `graph:getNode` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `graph` | `graph.getSubgraph` | `graph:getSubgraph` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `integrity` | `integrity.refreshRepairMode` | `integrity:refreshRepairMode` | 测试引用 | test/v57-w6-integrity-repair.js:73<br>src/main/ipc-auth-gate.ts:43 |
| `integrity` | `integrity.scanOrphans` | `integrity:scanOrphans` | 测试引用 | test/v57-w1-w2-ipc-contract.js:41<br>src/main/ipc-auth-gate.ts:43 |
| `labReport` | `labReport.parseFile` | `labReport:parseFile` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `local` | `local.clearHealthCache` | `local:clearHealthCache` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `localReport` | `localReport.generate` | `localReport:generate` | 测试引用 | test/v57-s2b-phase8-access.js:68 |
| `manifest` | `manifest.compare` | `manifest:compare` | 测试引用 | test/v57-s2c-manifest-access.js:87 |
| `ml` | `ml.predict` | `ml:predict` | 测试引用 | test/v57-s2b-ml-access.js:106 |
| `ml` | `ml.reverseInfer` | `ml:reverseInfer` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `ml` | `ml.updateBbn` | `ml:updateBbn` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `model` | `model.callExternalModel` | `model:callExternalModel` | 测试引用 | test/run-tests.js:8647<br>test/v57-s2a-model-access.js:90<br>test/v57-t3-fault-injection.js:83<br>src/main/ipc-capabilities.ts:99 |
| `model` | `model.getActiveConfig` | `model:getActiveConfig` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `model` | `model.getConfig` | `model:getConfig` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `model` | `model.getProvider` | `model:getProvider` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `model` | `model.setConfig` | `model:setConfig` | 测试引用 | test/run-tests.js:8642 |
| `modelRegistry` | `modelRegistry.generateCard` | `modelRegistry:generateCard` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `modelRegistry` | `modelRegistry.getCard` | `modelRegistry:getCard` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `modelRegistry` | `modelRegistry.recordIndustrialValidation` | `modelRegistry:recordIndustrialValidation` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `modelRegistry` | `modelRegistry.releaseGate` | `modelRegistry:releaseGate` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `orchestrator` | `orchestrator.applyDecision` | `orchestrator:applyDecision` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `outbound` | `outbound.approve` | `outbound:approve` | 测试引用 | test/run-tests.js:8628<br>test/v57-s2b-phase8-access.js:67<br>docs/deprecated/PHASE8_DESIGN.md:494 |
| `outbound` | `outbound.getPending` | `outbound:getPending` | 测试引用 | test/v57-s2b-phase8-access.js:67<br>docs/deprecated/PHASE8_DESIGN.md:493 |
| `outbound` | `outbound.listAudits` | `outbound:listAudits` | 测试引用 | test/v57-s2b-phase8-access.js:67<br>docs/deprecated/PHASE8_DESIGN.md:496 |
| `outbound` | `outbound.reject` | `outbound:reject` | 测试引用 | test/run-tests.js:8628<br>test/v57-s2b-phase8-access.js:67<br>docs/deprecated/PHASE8_DESIGN.md:495 |
| `pack` | `pack.exportDemoPack` | `pack:exportDemoPack` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.checkFieldDesensitization` | `process:checkFieldDesensitization` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.deleteEvent` | `process:deleteEvent` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.deleteLagConfig` | `process:deleteLagConfig` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.getHistoricalParamStats` | `process:getHistoricalParamStats` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.listEvents` | `process:listEvents` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.listFieldTemplates` | `process:listFieldTemplates` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.listLagConfigs` | `process:listLagConfigs` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.saveDeviceAreas` | `process:saveDeviceAreas` | 文档引用 | docs/V5.8/问题清单与改进建议-源码分析版.md:314 |
| `process` | `process.saveEvent` | `process:saveEvent` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.saveLagConfig` | `process:saveLagConfig` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.saveMetricValues` | `process:saveMetricValues` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.saveProcessStages` | `process:saveProcessStages` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.saveProcessUnits` | `process:saveProcessUnits` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.saveProductResultValues` | `process:saveProductResultValues` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.saveStageResultValues` | `process:saveStageResultValues` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.saveTaskDataAtomic` | `process:saveTaskDataAtomic` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.updateCatalogMetric` | `process:updateCatalogMetric` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `process` | `process.updateLagConfig` | `process:updateLagConfig` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `prompt` | `prompt.canDeleteVersion` | `prompt:canDeleteVersion` | 测试引用 | test/run-tests.js:8558 |
| `prompt` | `prompt.deleteVersion` | `prompt:deleteVersion` | 测试引用 | test/run-tests.js:8558 |
| `prompt` | `prompt.getActiveTemplate` | `prompt:getActiveTemplate` | 测试引用 | test/run-tests.js:8557 |
| `prompt` | `prompt.getUsageByTask` | `prompt:getUsageByTask` | 测试引用 | test/run-tests.js:8557<br>test/v57-s2b-prompt-access.js:65 |
| `prompt` | `prompt.isSeedVersion` | `prompt:isSeedVersion` | 测试引用 | test/run-tests.js:8558 |
| `prompt` | `prompt.renderPreview` | `prompt:renderPreview` | 测试引用 | test/run-tests.js:8557 |
| `prompt` | `prompt.renderTemplate` | `prompt:renderTemplate` | 测试引用 | test/run-tests.js:8557<br>test/v57-s2b-prompt-access.js:66 |
| `prompt` | `prompt.rollbackVersion` | `prompt:rollbackVersion` | 测试引用 | test/run-tests.js:8556<br>src/main/ipc-capabilities.ts:37 |
| `prop` | `prop.lookup` | `prop:lookup` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `rag` | `rag.distillRule` | `rag:distillRule` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `rag` | `rag.retrieve` | `rag:retrieve` | 文档引用 | docs/deprecated/PHASE8_DESIGN.md:505 |
| `recommendation` | `recommendation.getDetail` | `recommendation:getDetail` | 测试引用 | test/v57-s2a-rule-access.js:93 |
| `recommendation` | `recommendation.saveFeedback` | `recommendation:saveFeedback` | 测试引用 | test/v57-s2a-rule-access.js:96 |
| `report` | `report.exportPdfRegistered` | `report:exportPdf` | 测试引用 | scripts/ipc-contract-check.js:28<br>test/run-tests.js:8762<br>test/v57-s2c-system-access.js:170 |
| `scaleup` | `scaleup.archiveProject` | `scaleup:archiveProject` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `scaleup` | `scaleup.completeProject` | `scaleup:completeProject` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `sop` | `sop.update` | `sop:update` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `task` | `task.delete` | `task:delete` | 主进程内部调用（非 window.api 路径） | src/main/ipc-capabilities.ts:96<br>src/main/ipc-capability-guard.ts:10 |
| `task` | `task.getByCode` | `task:getByCode` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `task` | `task.listArchived` | `task:listArchived` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `trace` | `trace.addEdge` | `trace:addEdge` | 测试引用 | test/v57-s2d2-events-trace-access.js:162 |
| `trace` | `trace.appendEvent` | `trace:appendEvent` | 测试引用 | test/v57-s2d2-events-trace-access.js:165 |
| `trace` | `trace.deleteEdge` | `trace:deleteEdge` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `trace` | `trace.impact` | `trace:impact` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
| `trace` | `trace.listEvents` | `trace:listEvents` | 测试引用 | test/v57-s2d2-events-trace-access.js:148 |
| `update` | `update.getVersion` | `update:getVersion` | 未发现仓库内其他引用（需人工核实是否为预留/规划中接口） | — |
