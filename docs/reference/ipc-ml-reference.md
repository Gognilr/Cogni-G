# IPC / ML 接口参考（自动生成）

> 由 `scripts/ipc-reference-gen.js` 从源码生成，**请勿手改**；`npm run ipc:reference` 刷新。
> 用于本地接口治理与交接，不表示对外开放公网 API。

- 生成时间：2026-09-24T07:35:07.205Z
- 命名空间：89　preload 方法：617　handler：751　ML 端点：33

## 一、IPC 通道（window.api）

`return_mode`：`ipc_result`=IpcResult<T> 契约；`raw_or_unknown`=裸值/未识别；`no_handler`=preload 有暴露但未找到对应 handler（多为后端专用或报告专用，见 ipc:contract）。

### `accessScope.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `accessScope.grant` | `accessScope:grant` | `p` | ipc_result |
| `accessScope.listDictionary` | `accessScope:listDictionary` | — | ipc_result |
| `accessScope.listForUser` | `accessScope:listForUser` | `userId` | ipc_result |
| `accessScope.revoke` | `accessScope:revoke` | `scopeId` | ipc_result |

### `app.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `app.getDisplayVersion` | `app:getDisplayVersion` | — | ipc_result |
| `app.relaunch` | `app:relaunch` | — | ipc_result |

### `attention.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `attention.bulkAck` | `attention:bulkAck` | `params?` | ipc_result |
| `attention.getOutstanding` | `attention:getOutstanding` | `params?` | ipc_result |
| `attention.setAck` | `attention:setAck` | `params` | ipc_result |

### `audit.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `audit.activateTemplateForTaskType` | `audit:activateTemplateForTaskType` | `taskType`, `templateId`, `operator` | raw_or_unknown |
| `audit.complianceReportHtml` | `audit:complianceReportHtml` | `stats`, `lang?` | ipc_result |
| `audit.complianceStats` | `audit:complianceStats` | `fromIso`, `toIso` | ipc_result |
| `audit.computeKAnonymity` | `audit:computeKAnonymity` | `taskId` | raw_or_unknown |
| `audit.computeReidentificationRisk` | `audit:computeReidentificationRisk` | `taskId` | raw_or_unknown |
| `audit.createDesensitizationRule` | `audit:createDesensitizationRule` | `data` | ipc_result |
| `audit.createStrategyTemplate` | `audit:createStrategyTemplate` | `data` | ipc_result |
| `audit.deactivateTemplateForTaskType` | `audit:deactivateTemplateForTaskType` | `taskType`, `operator` | raw_or_unknown |
| `audit.deleteDesensitizationRule` | `audit:deleteDesensitizationRule` | `id`, `capabilityToken?` | ipc_result |
| `audit.exportPdf` | `audit:exportPdf` | `taskId`, `outputDir?`, `operatorName?`, `language?` | raw_or_unknown |
| `audit.getDpBudget` | `audit:getDpBudget` | — | raw_or_unknown |
| `audit.getExternalCallAuditDetail` | `audit:getExternalCallAuditDetail` | `auditId` | raw_or_unknown |
| `audit.listAuditLogs` | `audit:listAuditLogs` | `params?` | raw_or_unknown |
| `audit.listAuditLogsByTask` | `audit:listAuditLogsByTask` | `taskId` | raw_or_unknown |
| `audit.listDecisionSnapshots` | `audit:listDecisionSnapshots` | `taskId` | raw_or_unknown |
| `audit.listDesensitizationRules` | `audit:listDesensitizationRules` | — | raw_or_unknown |
| `audit.listExternalCallAudits` | `audit:listExternalCallAudits` | `params` | raw_or_unknown |
| `audit.listStrategyTemplates` | `audit:listStrategyTemplates` | — | raw_or_unknown |
| `audit.listTemplateActivations` | `audit:listTemplateActivations` | — | raw_or_unknown |
| `audit.resetDpBudgetToday` | `audit:resetDpBudgetToday` | — | ipc_result |
| `audit.setDpBudgetLimit` | `audit:setDpBudgetLimit` | `newLimit` | ipc_result |
| `audit.updateDesensitizationRule` | `audit:updateDesensitizationRule` | `id`, `data` | ipc_result |
| `audit.upsertRuleForField` | `audit:upsertRuleForField` | `category`, `fieldCode`, `strategyType`, `allowExternalSend`, `configJson?` | ipc_result |
| `audit.verifyChain` | `audit:verifyChain` | — | ipc_result |

### `auth.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `auth.changeOwnPassword` | `auth:changeOwnPassword` | `oldPwd`, `newPwd` | ipc_result |
| `auth.createInitialAdmin` | `auth:createInitialAdmin` | `p` | ipc_result |
| `auth.createUser` | `auth:createUser` | `p` | ipc_result |
| `auth.getCurrentUser` | `auth:getCurrentUser` | — | ipc_result |
| `auth.hasUsers` | `auth:hasUsers` | — | raw_or_unknown |
| `auth.isStepUpRequired` | `auth:isStepUpRequired` | `op` | ipc_result |
| `auth.listUsers` | `auth:listUsers` | — | ipc_result |
| `auth.lock` | `auth:lock` | — | raw_or_unknown |
| `auth.login` | `auth:login` | `username`, `password` | ipc_result |
| `auth.requestCapability` | `auth:requestCapability` | `password`, `op` | ipc_result |
| `auth.resetPassword` | `auth:resetPassword` | `id`, `newPwd` | ipc_result |
| `auth.setUserActive` | `auth:setUserActive` | `id`, `active` | ipc_result |
| `auth.updateUser` | `auth:updateUser` | `id`, `data` | ipc_result |
| `auth.verifyPassword` | `auth:verifyPassword` | `password` | raw_or_unknown |

### `backup.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `backup.createWithStored` | `backup:createWithStored` | `capabilityToken` | ipc_result |
| `backup.getArchiveStatus` | `backup:getArchiveStatus` | — | raw_or_unknown |
| `backup.hasPassword` | `backup:hasPassword` | — | raw_or_unknown |
| `backup.listHistory` | `backup:listHistory` | — | raw_or_unknown |
| `backup.restore` | `backup:restore` | `password`, `capabilityToken` | ipc_result |
| `backup.setPassword` | `backup:setPassword` | `password`, `capabilityToken` | ipc_result |

### `batchAlignment.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `batchAlignment.listTaskReviews` | `batchAlignment:listTaskReviews` | `input?` | ipc_result |
| `batchAlignment.suggest` | `batchAlignment:suggest` | `input` | ipc_result |

### `batchAssembly.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `batchAssembly.confirm` | `batchAssembly:confirm` | `input`, `token` | ipc_result |
| `batchAssembly.createDraft` | `batchAssembly:createDraft` | `input`, `token` | ipc_result |
| `batchAssembly.listCandidates` | `batchAssembly:listCandidates` | `batchId` | ipc_result |
| `batchAssembly.preflightConfirm` | `batchAssembly:preflightConfirm` | `batchId` | ipc_result |
| `batchAssembly.updateDraft` | `batchAssembly:updateDraft` | `input`, `token` | ipc_result |

### `batchLineage.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `batchLineage.card` | `batchLineage:card` | `batchId` | ipc_result |
| `batchLineage.list` | `batchLineage:list` | `processCode?` | ipc_result |
| `batchLineage.listAssignableUsers` | `batchLineage:listAssignableUsers` | `batchId` | ipc_result |
| `batchLineage.resolveQualityEvents` | `batchLineage:resolveQualityEvents` | `batchId`, `eventIds`, `note`, `token` | ipc_result |

### `blueprint.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `blueprint.cancelDxfImport` | `blueprint:cancelDxfImport` | `input` | ipc_result |
| `blueprint.commitDxfImport` | `blueprint:commitDxfImport` | `payload`, `capabilityToken?` | ipc_result |
| `blueprint.parseDxf` | `blueprint:parseDxf` | `input`, `capabilityToken?` | ipc_result |
| `blueprint.pickDxfFile` | `blueprint:pickDxfFile` | `input`, `capabilityToken?` | ipc_result |

### `cdp.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `cdp.export` | `cdp:export` | `taskId`, `dir`, `options`, `capabilityToken` | raw_or_unknown |
| `cdp.pickResultFile` | `cdp:pickResultFile` | — | raw_or_unknown |

### `collab.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `collab.commitImport` | `collab:commitImport` | `filePath`, `resolutions?`, `token?` | ipc_result |
| `collab.export` | `collab:export` | `opts`, `token?` | ipc_result |
| `collab.log` | `collab:log` | — | ipc_result |
| `collab.parse` | `collab:parse` | `filePath?`, `passphrase?` | ipc_result |
| `collab.preview` | `collab:preview` | `filePath` | ipc_result |

### `configChangeSet.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `configChangeSet.addItem` | `configChangeSet:addItem` | `input` | ipc_result |
| `configChangeSet.apply` | `configChangeSet:apply` | `id`, `capabilityToken` | ipc_result |
| `configChangeSet.approve` | `configChangeSet:approve` | `id`, `capabilityToken`, `note?` | ipc_result |
| `configChangeSet.cancel` | `configChangeSet:cancel` | `id` | ipc_result |
| `configChangeSet.cloneAsDraft` | `configChangeSet:cloneAsDraft` | `id` | ipc_result |
| `configChangeSet.createDraft` | `configChangeSet:createDraft` | `title` | ipc_result |
| `configChangeSet.get` | `configChangeSet:get` | `id` | ipc_result |
| `configChangeSet.list` | `configChangeSet:list` | `status?` | ipc_result |
| `configChangeSet.previewImpact` | `configChangeSet:previewImpact` | `id` | ipc_result |
| `configChangeSet.reject` | `configChangeSet:reject` | `id`, `capabilityToken`, `note?` | ipc_result |
| `configChangeSet.removeItem` | `configChangeSet:removeItem` | `changeSetId`, `itemId` | ipc_result |
| `configChangeSet.submit` | `configChangeSet:submit` | `id`, `capabilityToken` | ipc_result |

### `context.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `context.build` | `context:build` | `taskId` | raw_or_unknown |

### `corpus.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `corpus.exportDPO` | `corpus:exportDPO` | `minScore?` | ipc_result |
| `corpus.exportSFT` | `corpus:exportSFT` | `minScore?` | ipc_result |
| `corpus.flywheelStats` | `corpus:flywheelStats` | — | ipc_result |
| `corpus.getStats` | `corpus:getStats` | — | ipc_result |
| `corpus.list` | `corpus:list` | `filter` | ipc_result |
| `corpus.recalcQualityScores` | `corpus:recalcQualityScores` | — | ipc_result |
| `corpus.updatePreference` | `corpus:updatePreference` | `corpusUuid`, `label`, `reason?` | ipc_result |
| `corpus.validate` | `corpus:validate` | `corpusUuid`, `operator` | ipc_result |

### `cycle.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `cycle.delete` | `cycle:delete` | `cycleId`, `token?` | ipc_result |
| `cycle.end` | `cycle:end` | `cycleId`, `endedAt?`, `token?` | ipc_result |
| `cycle.getContext` | `cycle:getContext` | `cycleId`, `cyclePhaseHours?` | ipc_result |
| `cycle.list` | `cycle:list` | `nodeId` | ipc_result |
| `cycle.listInProgress` | `cycle:listInProgress` | — | ipc_result |
| `cycle.listTypes` | `cycle:listTypes` | — | ipc_result |
| `cycle.resetHealthBaseline` | `cycle:resetHealthBaseline` | `params`, `token?` | ipc_result |
| `cycle.start` | `cycle:start` | `params`, `token?` | ipc_result |

### `dashboard.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `dashboard.getCapabilityProgress` | `dashboard:getCapabilityProgress` | `processCode?` | ipc_result |
| `dashboard.sceneSummary` | `dashboard:sceneSummary` | — | ipc_result |

### `dataLocation.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `dataLocation.browse` | `dataLocation:browse` | — | ipc_result |
| `dataLocation.change` | `dataLocation:change` | `params`, `token?` | ipc_result |
| `dataLocation.getStatus` | `dataLocation:getStatus` | — | ipc_result |
| `dataLocation.resetToDefault` | `dataLocation:resetToDefault` | `token?` | ipc_result |

### `dataQuality.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `dataQuality.admission` | `dataQuality:admission` | `params` | ipc_result |
| `dataQuality.approveTraining` | `dataQuality:approveTraining` | `candidateId`, `note`, `token?` | ipc_result |
| `dataQuality.candidates` | `dataQuality:candidates` | `opts?` | ipc_result |
| `dataQuality.dashboard` | `dataQuality:dashboard` | `opts?` | ipc_result |
| `dataQuality.listEvents` | `dataQuality:listEvents` | `opts?` | ipc_result |
| `dataQuality.resolveEvents` | `dataQuality:resolveEvents` | `eventIds`, `note`, `token?` | ipc_result |

### `decisionPipeline.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `decisionPipeline.cancel` | `decisionPipeline:cancel` | `runId` | ipc_result |
| `decisionPipeline.get` | `decisionPipeline:get` | `runId` | ipc_result |
| `decisionPipeline.options` | `decisionPipeline:options` | `taskId` | ipc_result |
| `decisionPipeline.retry` | `decisionPipeline:retry` | `runId`, `idempotencyKey` | ipc_result |
| `decisionPipeline.start` | `decisionPipeline:start` | `input` | ipc_result |

### `demo.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `demo.clear` | `demo:clear` | `token?` | ipc_result |
| `demo.install` | `demo:install` | `token?` | ipc_result |
| `demo.status` | `demo:status` | — | ipc_result |

### `desensitization.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `desensitization.confirmOutboundFields` | `desensitization:confirmOutboundFields` | `taskId`, `confirmations` | raw_or_unknown |
| `desensitization.pipelineProcess` | `desensitization:pipelineProcess` | `taskId` | raw_or_unknown |
| `desensitization.previewFull` | `desensitization:previewFull` | `taskId` | raw_or_unknown |

### `diag.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `diag.alignmentSuggestions` | `diag:alignmentSuggestions` | — | ipc_result |
| `diag.run` | `diag:run` | `symptoms` | ipc_result |
| `diag.symptoms` | `diag:symptoms` | — | ipc_result |

### `dict.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `dict.deleteField` | `dict:deleteField` | `fieldCode`, `token?` | ipc_result |
| `dict.listFields` | `dict:listFields` | `category?`, `processCode?` | ipc_result |
| `dict.upsertField` | `dict:upsertField` | `params`, `token?` | ipc_result |

### `dpo.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `dpo.judgeAndStore` | `dpo:judgeAndStore` | `input`, `operator` | ipc_result |

### `econ.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `econ.activateBook` | `econ:activateBook` | `bookId`, `token?` | ipc_result |
| `econ.breakEvenPurchasePrice` | `econ:breakEvenPurchasePrice` | `input` | ipc_result |
| `econ.calcTask` | `econ:calcTask` | `taskId`, `bookId?` | ipc_result |
| `econ.carbonTask` | `econ:carbonTask` | `taskId`, `bookId?` | ipc_result |
| `econ.createBatchRun` | `econ:createBatchRun` | `input`, `token?` | ipc_result |
| `econ.deleteAlternative` | `econ:deleteAlternative` | `alternativeId`, `token?` | ipc_result |
| `econ.deleteBook` | `econ:deleteBook` | `bookId`, `token?` | ipc_result |
| `econ.deleteCarbonFactor` | `econ:deleteCarbonFactor` | `energyType`, `token?` | ipc_result |
| `econ.deleteFieldLink` | `econ:deleteFieldLink` | `fieldCode`, `token?` | ipc_result |
| `econ.deleteItem` | `econ:deleteItem` | `itemCode`, `token?` | ipc_result |
| `econ.deletePrice` | `econ:deletePrice` | `bookId`, `itemCode`, `token?` | ipc_result |
| `econ.deriveCoefficients` | `econ:deriveCoefficients` | `params`, `token?` | ipc_result |
| `econ.energyByArea` | `econ:energyByArea` | `taskId`, `bookId?` | ipc_result |
| `econ.equipmentLoss` | `econ:equipmentLoss` | `taskId` | ipc_result |
| `econ.equipmentLossNode` | `econ:equipmentLossNode` | `taskId`, `nodeId` | ipc_result |
| `econ.evaluateAlternative` | `econ:evaluateAlternative` | `taskId`, `alternativeId`, `bookId?` | ipc_result |
| `econ.getBatchRunTrace` | `econ:getBatchRunTrace` | `runId` | ipc_result |
| `econ.goldenEconRows` | `econ:goldenEconRows` | `bookId?` | ipc_result |
| `econ.listAlternatives` | `econ:listAlternatives` | `itemCode?` | ipc_result |
| `econ.listBatchRuns` | `econ:listBatchRuns` | `taskId` | ipc_result |
| `econ.listBooks` | `econ:listBooks` | — | ipc_result |
| `econ.listCarbonFactors` | `econ:listCarbonFactors` | — | ipc_result |
| `econ.listFieldLinks` | `econ:listFieldLinks` | — | ipc_result |
| `econ.listItems` | `econ:listItems` | `itemType?` | ipc_result |
| `econ.listPrices` | `econ:listPrices` | `bookId` | ipc_result |
| `econ.listSnapshots` | `econ:listSnapshots` | `taskId`, `limit?` | ipc_result |
| `econ.marginalImpact` | `econ:marginalImpact` | `recommendationId` | ipc_result |
| `econ.optimizeSubmit` | `econ:optimizeSubmit` | `params` | ipc_result |
| `econ.quickSetup` | `econ:quickSetup` | `params`, `token?` | ipc_result |
| `econ.replayWhatif` | `econ:replayWhatif` | `sourceManifestId`, `token?` | ipc_result |
| `econ.saveWhatif` | `econ:saveWhatif` | `params`, `token?` | ipc_result |
| `econ.snapshot` | `econ:snapshot` | `taskId`, `bookId?`, `token?` | ipc_result |
| `econ.upsertAlternative` | `econ:upsertAlternative` | `params`, `token?` | ipc_result |
| `econ.upsertBook` | `econ:upsertBook` | `params`, `token?` | ipc_result |
| `econ.upsertCarbonFactor` | `econ:upsertCarbonFactor` | `params`, `token?` | ipc_result |
| `econ.upsertFieldLink` | `econ:upsertFieldLink` | `params`, `token?` | ipc_result |
| `econ.upsertItem` | `econ:upsertItem` | `params`, `token?` | ipc_result |
| `econ.upsertPrice` | `econ:upsertPrice` | `params`, `token?` | ipc_result |
| `econ.whatif` | `econ:whatif` | `params` | ipc_result |
| `econ.whatifFields` | `econ:whatifFields` | `taskId` | ipc_result |

### `economics.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `economics.delete` | `economics:delete` | `fieldCode`, `token?` | ipc_result |
| `economics.list` | `economics:list` | — | ipc_result |
| `economics.upsert` | `economics:upsert` | `params`, `token?` | ipc_result |

### `event.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `event.create` | `event:create` | `params`, `token?` | ipc_result |
| `event.delete` | `event:delete` | `eventId`, `token?` | ipc_result |
| `event.list` | `event:list` | `params` | ipc_result |

### `field.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `field.batchSet` | `field:batchSet` | `items` | ipc_result |
| `field.deleteClassification` | `field:deleteClassification` | `fieldCode` | ipc_result |
| `field.exportSafetyTemplate` | `field:exportSafetyTemplate` | — | ipc_result |
| `field.getByCode` | `field:getByCode` | `fieldCode` | raw_or_unknown |
| `field.importSafetyCsv` | `field:importSafetyCsv` | — | ipc_result |
| `field.listAll` | `field:listAll` | — | raw_or_unknown |
| `field.markEconomicConfidential` | `field:markEconomicConfidential` | — | ipc_result |
| `field.setClassification` | `field:setClassification` | `params` | ipc_result |
| `field.toggleClassificationEnabled` | `field:toggleClassificationEnabled` | `fieldCode`, `enabled` | ipc_result |

### `fieldMapping.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `fieldMapping.publishRevision` | `fieldMapping:publishRevision` | `input`, `capabilityToken` | ipc_result |

### `finetune.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `finetune.verifyHotswap` | `finetune:verifyHotswap` | `providerId` | ipc_result |

### `goldenBatch.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `goldenBatch.list` | `goldenBatch:list` | — | ipc_result |
| `goldenBatch.pin` | `goldenBatch:pin` | `taskId`, `label?` | ipc_result |
| `goldenBatch.unpin` | `goldenBatch:unpin` | `id` | ipc_result |

### `governance.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `governance.grantDuty` | `governance:grantDuty` | `p` | ipc_result |
| `governance.listDuties` | `governance:listDuties` | `userId` | ipc_result |
| `governance.revokeDuty` | `governance:revokeDuty` | `p` | ipc_result |

### `graph.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `graph.addEdge` | `graph:addEdge` | `params`, `token?` | ipc_result |
| `graph.addNode` | `graph:addNode` | `params`, `token?` | ipc_result |
| `graph.bindMetric` | `graph:bindMetric` | `params`, `token?` | ipc_result |
| `graph.createTaskFromSubgraph` | `graph:createTaskFromSubgraph` | `input` | ipc_result |
| `graph.deleteAreaDef` | `graph:deleteAreaDef` | `areaCode`, `token?` | ipc_result |
| `graph.deleteEdge` | `graph:deleteEdge` | `edgeId`, `token?` | ipc_result |
| `graph.deleteEquipmentClass` | `graph:deleteEquipmentClass` | `classCode`, `token?` | ipc_result |
| `graph.deleteNode` | `graph:deleteNode` | `nodeId`, `token?` | ipc_result |
| `graph.deleteProductDef` | `graph:deleteProductDef` | `productCode`, `token?` | ipc_result |
| `graph.deleteProductMetric` | `graph:deleteProductMetric` | `id`, `token?` | ipc_result |
| `graph.deleteStageDef` | `graph:deleteStageDef` | `stageCode`, `token?` | ipc_result |
| `graph.getDataOverlay` | `graph:getDataOverlay` | `input` | ipc_result |
| `graph.getReadiness` | `graphReadiness:get` | `processCode` | ipc_result |
| `graph.getReplayTimeline` | `graph:getReplayTimeline` | `input` | ipc_result |
| `graph.getRetirementStatus` | `graph:getRetirementStatus` | — | ipc_result |
| `graph.getStats` | `graph:getStats` | — | ipc_result |
| `graph.list` | `graph:listAll` | — | ipc_result |
| `graph.listAll` | `graph:listAll` | `processCode?` | ipc_result |
| `graph.listAllBoundMetrics` | `graph:listAllBoundMetrics` | — | ipc_result |
| `graph.listAreaDefs` | `graph:listAreaDefs` | — | ipc_result |
| `graph.listDataOverlayCandidates` | `graph:listDataOverlayCandidates` | `input?` | ipc_result |
| `graph.listEdges` | `graph:listEdges` | — | ipc_result |
| `graph.listEquipmentClasses` | `graph:listEquipmentClasses` | — | ipc_result |
| `graph.listNodeMetrics` | `graph:listNodeMetrics` | `nodeId` | ipc_result |
| `graph.listNodes` | `graph:listNodes` | — | ipc_result |
| `graph.listProcesses` | `graph:listProcesses` | — | ipc_result |
| `graph.listProductDefs` | `graph:listProductDefs` | `productType?` | ipc_result |
| `graph.listProductMetrics` | `graph:listProductMetrics` | `productId` | ipc_result |
| `graph.listStageDefs` | `graph:listStageDefs` | `areaCode?` | ipc_result |
| `graph.previewTaskGeneration` | `graph:previewTaskGeneration` | `input` | ipc_result |
| `graph.previewVersionMoc` | `graph:previewVersionMoc` | `input` | ipc_result |
| `graph.resetToBuiltin` | `graph:resetToBuiltin` | `token?` | ipc_result |
| `graph.retireOldTables` | `graph:retireOldTables` | `token?` | ipc_result |
| `graph.rootCausePath` | `graph:rootCausePath` | `input` | ipc_result |
| `graph.unbindMetric` | `graph:unbindMetric` | `nodeId`, `fieldCode`, `token?` | ipc_result |
| `graph.updateEdge` | `graph:updateEdge` | `edgeId`, `params`, `token?` | ipc_result |
| `graph.updateNode` | `graph:updateNode` | `nodeId`, `params`, `token?` | ipc_result |
| `graph.upsertAreaDef` | `graph:upsertAreaDef` | `params`, `token?` | ipc_result |
| `graph.upsertEquipmentClass` | `graph:upsertEquipmentClass` | `params`, `token?` | ipc_result |
| `graph.upsertProductDef` | `graph:upsertProductDef` | `params`, `token?` | ipc_result |
| `graph.upsertProductMetric` | `graph:upsertProductMetric` | `params`, `token?` | ipc_result |
| `graph.upsertStageDef` | `graph:upsertStageDef` | `params`, `token?` | ipc_result |
| `graph.validatePhysics` | `graph:validatePhysics` | — | ipc_result |
| `graph.validateTaskBalance` | `graph:validateTaskBalance` | `taskId`, `writeFlags?` | ipc_result |

### `handoverTemplate.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `handoverTemplate.commitFacts` | `handoverTemplate:commitFacts` | `input`, `capabilityToken` | ipc_result |
| `handoverTemplate.exportAll` | `handoverTemplate:exportAll` | — | ipc_result |
| `handoverTemplate.previewFacts` | `handoverTemplate:previewFacts` | `input` | ipc_result |
| `handoverTemplate.recognize` | `handoverTemplate:recognize` | `filePath` | ipc_result |

### `health.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `health.fix` | `health:fix` | `id` | ipc_result |
| `health.runCheck` | `health:runCheck` | — | ipc_result |

### `historian.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `historian.commitLabelPairing` | `historian:commitLabelPairing` | `token?`, `selected?` | ipc_result |
| `historian.computeHeaderSig` | `historian:computeHeaderSig` | `headers` | ipc_result |
| `historian.confirmWindows` | `historian:confirmWindows` | `windowIds`, `mode`, `extra?`, `token?` | ipc_result |
| `historian.createViolationTask` | `historian:createViolationTask` | `params` | ipc_result |
| `historian.deleteBatch` | `historian:deleteBatch` | `batchId`, `token?` | ipc_result |
| `historian.deleteMapping` | `historian:deleteMapping` | `id`, `token?` | ipc_result |
| `historian.deleteMappingTemplate` | `historian:deleteMappingTemplate` | `templateId`, `token?` | ipc_result |
| `historian.detectWindows` | `historian:detectWindows` | `batchId`, `opts?`, `token?`, `processScope?` | ipc_result |
| `historian.estimateResidence` | `historian:estimateResidence` | `fieldCode`, `processCode?` | ipc_result |
| `historian.findSimilarEpisodes` | `historian:findSimilarEpisodes` | `fieldCode`, `tFrom`, `tTo`, `topK?` | ipc_result |
| `historian.getBatchDetail` | `historian:getBatchDetail` | `batchId` | ipc_result |
| `historian.importFile` | `historian:importFile` | `opts`, `token?` | ipc_result |
| `historian.importMappingsCsv` | `historian:importMappingsCsv` | `filePath`, `token?` | ipc_result |
| `historian.listBatches` | `historian:listBatches` | — | ipc_result |
| `historian.listMappings` | `historian:listMappings` | — | ipc_result |
| `historian.listMappingTemplates` | `historian:listMappingTemplates` | — | ipc_result |
| `historian.listSampleFields` | `historian:listSampleFields` | — | ipc_result |
| `historian.listUnmappedTags` | `historian:listUnmappedTags` | — | ipc_result |
| `historian.listWindows` | `historian:listWindows` | `batchId?`, `status?`, `processCode?` | ipc_result |
| `historian.matchTemplate` | `historian:matchTemplate` | `headerSig`, `processCode?` | ipc_result |
| `historian.pickFile` | `historian:pickFile` | — | ipc_result |
| `historian.pickMappingCsv` | `historian:pickMappingCsv` | — | ipc_result |
| `historian.previewFile` | `historian:previewFile` | `filePath`, `opts?` | ipc_result |
| `historian.previewLabelPairing` | `historian:previewLabelPairing` | — | ipc_result |
| `historian.querySamples` | `historian:querySamples` | `fieldCode`, `fromIso?`, `toIso?`, `limit?` | ipc_result |
| `historian.rejectWindow` | `historian:rejectWindow` | `windowId`, `token?` | ipc_result |
| `historian.replayViolations` | `historian:replayViolations` | `opts?` | ipc_result |
| `historian.reprocessUnmapped` | `historian:reprocessUnmapped` | `batchId`, `token?` | ipc_result |
| `historian.saveMappingTemplate` | `historian:saveMappingTemplate` | `params`, `token?` | ipc_result |
| `historian.upsertMapping` | `historian:upsertMapping` | `params`, `token?` | ipc_result |

### `industrialLimits.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `industrialLimits.delete` | `industrialLimits:delete` | `paramCode`, `capabilityToken?` | ipc_result |
| `industrialLimits.list` | `industrialLimits:list` | — | raw_or_unknown |
| `industrialLimits.setEnabled` | `industrialLimits:setEnabled` | `paramCode`, `enabled`, `capabilityToken?` | ipc_result |
| `industrialLimits.upsert` | `industrialLimits:upsert` | `params`, `capabilityToken?` | ipc_result |

### `integrity.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `integrity.getRepairMode` | `integrity:getRepairMode` | — | ipc_result |
| `integrity.orphanReport` | `integrity:orphanReport` | `maxRows?` | ipc_result |

### `knowledge.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `knowledge.addDoc` | `knowledge:addDoc` | `params` | ipc_result |
| `knowledge.deleteDoc` | `knowledge:deleteDoc` | `docUuid`, `operator` | ipc_result |
| `knowledge.listDocs` | `knowledge:listDocs` | `docType?` | ipc_result |

### `labReport.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `labReport.applyAndPreview` | `labReport:applyAndPreview` | `filePath`, `mapping`, `anchor?` | ipc_result |
| `labReport.deleteTemplate` | `labReport:deleteTemplate` | `templateId`, `token?` | ipc_result |
| `labReport.listTemplates` | `labReport:listTemplates` | — | ipc_result |
| `labReport.pickFile` | `labReport:pickFile` | — | ipc_result |
| `labReport.upsertTemplate` | `labReport:upsertTemplate` | `params`, `token?` | ipc_result |
| `labReport.writeToHistorian` | `labReport:writeToHistorian` | `filePath`, `templateId`, `dataContract`, `token?` | ipc_result |
| `labReport.writeToTask` | `labReport:writeToTask` | `taskId`, `filePath`, `templateId`, `dataContract`, `token?` | ipc_result |

### `license.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `license.getMachineFingerprint` | `auth:getMachineFingerprint` | — | raw_or_unknown |
| `license.getStatus` | `auth:getLicenseStatus` | — | raw_or_unknown |
| `license.import` | `auth:importLicense` | `licenseJson` | ipc_result |
| `license.revoke` | `auth:revokeLicense` | — | ipc_result |

### `limsImport.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `limsImport.importFile` | `limsImport:importFile` | `input`, `token?` | ipc_result |
| `limsImport.listForAlignment` | `limsImport:listForAlignment` | `input?` | ipc_result |
| `limsImport.pickFile` | `limsImport:pickFile` | `input?` | ipc_result |
| `limsImport.preview` | `limsImport:preview` | `input` | ipc_result |

### `lineage.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `lineage.getByTask` | `lineage:getByTask` | `taskId` | ipc_result |
| `lineage.getModeStats` | `lineage:getModeStats` | — | ipc_result |

### `llmExtract.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `llmExtract.fromText` | `llmExtract:fromText` | `text`, `taskId`, `allowCloud?` | ipc_result |

### `local.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `local.ping` | `local:ping` | `providerId`, `endpointUrl` | ipc_result |

### `loop.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `loop.completeReview` | `loop:completeReview` | `taskId`, `operatorName` | raw_or_unknown |
| `loop.convertDraftToExperience` | `loop:convertDraftToExperience` | `draft`, `ownerName` | raw_or_unknown |
| `loop.generateDeviationSummary` | `loop:generateDeviationSummary` | `taskId` | raw_or_unknown |
| `loop.generateExperienceDrafts` | `loop:generateExperienceDrafts` | `taskId` | raw_or_unknown |

### `mappingException.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `mappingException.approveRule` | `mappingException:approveRule` | `input`, `capabilityToken` | ipc_result |
| `mappingException.assign` | `mappingException:assign` | `input`, `capabilityToken` | ipc_result |
| `mappingException.finish` | `mappingException:finish` | `input`, `capabilityToken` | ipc_result |
| `mappingException.get` | `mappingException:get` | `input` | ipc_result |
| `mappingException.list` | `mappingException:list` | `input?` | ipc_result |
| `mappingException.materializeReceipt` | `mappingException:materializeReceipt` | `input` | ipc_result |
| `mappingException.previewRuleImpact` | `mappingException:previewRuleImpact` | `input` | ipc_result |
| `mappingException.proposeRule` | `mappingException:proposeRule` | `input` | ipc_result |
| `mappingException.submit` | `mappingException:submit` | `input` | ipc_result |

### `mappingRevision.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `mappingRevision.backfillSelectedReceipts` | `mappingRevision:backfillSelectedReceipts` | `input`, `capabilityToken` | ipc_result |
| `mappingRevision.getSnapshot` | `mappingRevision:getSnapshot` | `input` | ipc_result |
| `mappingRevision.listHistory` | `mappingRevision:listHistory` | `input` | ipc_result |
| `mappingRevision.listReceiptsByScope` | `mappingRevision:listReceiptsByScope` | `scope`, `limit?` | ipc_result |
| `mappingRevision.previewImpact` | `mappingRevision:previewImpact` | `input` | ipc_result |

### `measurement.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `measurement.bind` | `measurement:bind` | `input`, `token?` | ipc_result |
| `measurement.evaluateBinding` | `measurement:evaluateBinding` | `input` | ipc_result |
| `measurement.get` | `measurement:get` | `input` | ipc_result |
| `measurement.listExceptions` | `measurement:listExceptions` | `input?` | ipc_result |
| `measurement.revise` | `measurement:revise` | `input`, `token?` | ipc_result |
| `measurement.select` | `measurement:select` | `input` | ipc_result |

### `mesErp.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `mesErp.pickFile` | `mesErp:pickFile` | — | ipc_result |
| `mesErp.previewFile` | `mesErp:previewFile` | `filePath`, `exportKind` | ipc_result |

### `ml.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `ml.autoDetectPython` | `ml:autoDetectPython` | — | raw_or_unknown |
| `ml.browsePythonPath` | `ml:browsePythonPath` | — | raw_or_unknown |
| `ml.buildExe` | `ml:buildExe` | — | raw_or_unknown |
| `ml.clearBiasState` | `ml:clearBiasState` | — | raw_or_unknown |
| `ml.clearData` | `ml:clearData` | `processCode?` | raw_or_unknown |
| `ml.clusterInfo` | `ml:clusterInfo` | `processCode?` | raw_or_unknown |
| `ml.computeGainMatrix` | `ml:computeGainMatrix` | `taskId` | raw_or_unknown |
| `ml.dagAnalysis` | `ml:dagAnalysis` | — | ipc_result |
| `ml.dagStatus` | `ml:dagStatus` | — | ipc_result |
| `ml.discoverCorrelations` | `ml:discoverCorrelations` | `target`, `inputs` | ipc_result |
| `ml.driftStatus` | `ml:driftStatus` | `context`, `processCode?` | raw_or_unknown |
| `ml.exportExperimentPlanCsv` | `ml:exportExperimentPlanCsv` | `input` | ipc_result |
| `ml.exportTemplate` | `ml:exportTemplate` | `processCode?` | raw_or_unknown |
| `ml.findSimilarArchived` | `ml:findSimilarArchived` | `taskId`, `topN?` | ipc_result |
| `ml.getBiasState` | `ml:getBiasState` | — | raw_or_unknown |
| `ml.getBundleStatus` | `ml:getBundleStatus` | — | raw_or_unknown |
| `ml.getCausalEdges` | `ml:getCausalEdges` | — | ipc_result |
| `ml.getFeatureLineage` | `ml:getFeatureLineage` | — | raw_or_unknown |
| `ml.getPerformanceReport` | `ml:getPerformanceReport` | — | raw_or_unknown |
| `ml.getPrediction` | `ml:getPrediction` | `taskId` | raw_or_unknown |
| `ml.getPythonPath` | `ml:getPythonPath` | — | raw_or_unknown |
| `ml.getStatus` | `ml:getStatus` | — | raw_or_unknown |
| `ml.getTrustScoreCalibrationReport` | `ml:getTrustScoreCalibrationReport` | — | raw_or_unknown |
| `ml.getVersionSnapshot` | `ml:getVersionSnapshot` | `versionId`, `processCode?` | raw_or_unknown |
| `ml.handleDiscoveredFormula` | `ml:handleDiscoveredFormula` | `action`, `payload` | ipc_result |
| `ml.health` | `ml:health` | — | raw_or_unknown |
| `ml.modelCardEvidence` | `ml:modelCardEvidence` | `processCode?` | ipc_result |
| `ml.pickExcelFile` | `ml:pickExcelFile` | — | raw_or_unknown |
| `ml.productionColdStartStatus` | `mlReadiness:coldStartStatus` | `process_code` | ipc_result |
| `ml.readinessGet` | `mlReadiness:get` | `params` | ipc_result |
| `ml.restart` | `ml:restart` | — | raw_or_unknown |
| `ml.reverseInferCancel` | `ml:reverseInferCancel` | `processCode?` | raw_or_unknown |
| `ml.reverseInferStatus` | `ml:reverseInferStatus` | `processCode?` | raw_or_unknown |
| `ml.reverseInferSubmit` | `ml:reverseInferSubmit` | `payload` | raw_or_unknown |
| `ml.sampleClassStats` | `ml:sampleClassStats` | — | raw_or_unknown |
| `ml.setPythonPath` | `ml:setPythonPath` | `p` | raw_or_unknown |
| `ml.setSchema` | `ml:setSchema` | `featureCols`, `labelCols`, `modelType?`, `baselines?`, `chainedTargets?`, `processCode?`, `validation?` | raw_or_unknown |
| `ml.stop` | `ml:stop` | — | raw_or_unknown |
| `ml.suggestSampling` | `ml:suggestSampling` | `opts?` | ipc_result |
| `ml.trainFromArchived` | `ml:trainFromArchived` | `capabilityToken`, `excludeTaskIds?` | raw_or_unknown |
| `ml.trainFromExcel` | `ml:trainFromExcel` | `filePath` | raw_or_unknown |
| `ml.trainingVersions` | `ml:trainingVersions` | `processCode?` | raw_or_unknown |
| `ml.trainSentinelCheck` | `ml:trainSentinelCheck` | — | ipc_result |
| `ml.trainStatus` | `ml:trainStatus` | `processCode?` | raw_or_unknown |
| `ml.validateExcel` | `ml:validateExcel` | `filePath` | raw_or_unknown |
| `ml.whatIfPoint` | `ml:whatIfPoint` | `taskId`, `overrideValues` | raw_or_unknown |
| `ml.whatIfSweep` | `ml:whatIfSweep` | `taskId`, `sweepFieldCode` | raw_or_unknown |

### `model.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `model.deleteConfig` | `model:deleteConfig` | `id` | ipc_result |
| `model.deleteProvider` | `model:deleteProvider` | `id` | ipc_result |
| `model.diagnoseConnection` | `model:diagnoseConnection` | `id` | ipc_result |
| `model.enqueue` | `model:enqueue` | `taskId`, `operatorName`, `capabilityToken`, `providerIds?` | ipc_result |
| `model.listArbitration` | `model:listArbitration` | `taskId` | raw_or_unknown |
| `model.listConfigs` | `model:listConfigs` | — | raw_or_unknown |
| `model.listProviders` | `model:listProviders` | — | raw_or_unknown |
| `model.queueStatus` | `model:queueStatus` | — | raw_or_unknown |
| `model.resetProviders` | `model:resetProviders` | — | ipc_result |
| `model.resolveOutboundPreview` | `model:resolveOutboundPreview` | `previewId`, `approvedHash` | ipc_result |
| `model.saveProvider` | `model:saveProvider` | `config` | ipc_result |
| `model.setDefaultProvider` | `model:setDefaultProvider` | `id`, `capabilityToken?` | ipc_result |
| `model.testConnection` | `model:testConnection` | `id` | raw_or_unknown |
| `model.upsertConfig` | `model:upsertConfig` | `config` | ipc_result |

### `modelQualification.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `modelQualification.activeThresholds` | `modelQualification:activeThresholds` | `modelId`, `capability?` | ipc_result |
| `modelQualification.assess` | `modelQualification:assess` | `input` | ipc_result |
| `modelQualification.declaredTargets` | `modelQualification:declaredTargets` | `modelId` | ipc_result |
| `modelQualification.freezeThresholds` | `modelQualification:freezeThresholds` | `input` | ipc_result |
| `modelQualification.listLatest` | `modelQualification:listLatest` | `modelIds` | ipc_result |
| `modelQualification.readinessProgress` | `modelQualification:readinessProgress` | `modelId` | ipc_result |

### `modelRegistry.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `modelRegistry.activate` | `modelRegistry:activate` | `modelId`, `note`, `token` | ipc_result |
| `modelRegistry.approve` | `modelRegistry:approve` | `modelId`, `note`, `token` | ipc_result |
| `modelRegistry.generateCard` | `modelRegistry:generateCard` | `modelId` | ipc_result |
| `modelRegistry.list` | `modelRegistry:list` | `processCode?` | ipc_result |
| `modelRegistry.listTrainingReceipts` | `modelRegistry:listTrainingReceipts` | `input?` | ipc_result |
| `modelRegistry.registerCandidate` | `modelRegistry:registerCandidate` | `trainingRunEvidenceId` | ipc_result |
| `modelRegistry.validate` | `modelRegistry:validate` | `modelId` | ipc_result |

### `modelValidation.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `modelValidation.list` | `modelValidation:list` | `model_registry_id` | ipc_result |
| `modelValidation.record` | `modelValidation:record` | `input` | ipc_result |

### `ocr.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `ocr.extractFromImage` | `ocr:extractFromImage` | `imagePath` | ipc_result |
| `ocr.selectImage` | `ocr:selectImage` | — | ipc_result |

### `orchestrator.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `orchestrator.getStatus` | `orchestrator:getStatus` | — | ipc_result |
| `orchestrator.preview` | `orchestrator:preview` | `taskId`, `interactive?` | ipc_result |

### `outbound.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `outbound.approve` | `outbound:approve` | `approvalUuid`, `operator`, `note?` | ipc_result |
| `outbound.getPending` | `outbound:getPending` | `approvalUuid` | ipc_result |
| `outbound.listAudits` | `outbound:listAudits` | `taskId` | ipc_result |
| `outbound.listPending` | `outbound:listPending` | — | ipc_result |
| `outbound.reject` | `outbound:reject` | `approvalUuid`, `operator`, `note?` | ipc_result |

### `pack.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `pack.export` | `pack:export` | `manifest?` | ipc_result |
| `pack.import` | `pack:import` | `text`, `options?`, `token?` | ipc_result |
| `pack.importBundled` | `pack:importBundled` | `fileName`, `options?`, `token?` | ipc_result |
| `pack.listBundled` | `pack:listBundled` | — | ipc_result |
| `pack.selectAndPreview` | `pack:selectAndPreview` | — | ipc_result |

### `pipeline.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `pipeline.getState` | `pipeline:getState` | `batchId` | ipc_result |

### `plantCalendar.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `plantCalendar.list` | `plantCalendar:list` | `processCode?` | ipc_result |
| `plantCalendar.upsert` | `plantCalendar:upsert` | `id`, `input`, `token?` | ipc_result |

### `predictionObservation.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `predictionObservation.coverage` | `predictionObservation:coverage` | `model_registry_id`, `target_field_code?` | ipc_result |
| `predictionObservation.listByModel` | `predictionObservation:listByModel` | `model_registry_id`, `limit?` | ipc_result |
| `predictionObservation.recordActual` | `predictionObservation:recordActual` | `input` | ipc_result |
| `predictionObservation.recordPrediction` | `predictionObservation:recordPrediction` | `input` | ipc_result |
| `predictionObservation.summaryForTask` | `predictionObservation:summaryForTask` | `task_id` | ipc_result |

### `process.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `process.backfillFromHistorian` | `process:backfillFromHistorian` | `input` | ipc_result |
| `process.clearTaskSection` | `process:clearTaskSection` | `taskId`, `section` | raw_or_unknown |
| `process.createCatalogMetric` | `process:createCatalogMetric` | `data` | raw_or_unknown |
| `process.createRawMaterialCatalog` | `process:createRawMaterialCatalog` | `data` | raw_or_unknown |
| `process.deleteCatalogMetric` | `process:deleteCatalogMetric` | `id` | raw_or_unknown |
| `process.deleteDeviceArea` | `process:deleteDeviceArea` | `id` | raw_or_unknown |
| `process.deleteProductResultValue` | `process:deleteProductResultValue` | `id` | raw_or_unknown |
| `process.deleteRawMaterial` | `process:deleteRawMaterial` | `id` | raw_or_unknown |
| `process.deleteRawMaterialCatalog` | `process:deleteRawMaterialCatalog` | `id` | raw_or_unknown |
| `process.deleteRawMaterialMetricValue` | `process:deleteRawMaterialMetricValue` | `id` | raw_or_unknown |
| `process.importSubgraph` | `process:importSubgraph` | `taskId`, `nodeIds` | raw_or_unknown |
| `process.listCatalogMetrics` | `process:listCatalogMetrics` | `catalogId` | raw_or_unknown |
| `process.listDataQualityFlags` | `process:listDataQualityFlags` | `taskId` | raw_or_unknown |
| `process.listRawMaterialCatalog` | `process:listRawMaterialCatalog` | `onlyActive?` | raw_or_unknown |
| `process.saveDataQualityFlag` | `process:saveDataQualityFlag` | `taskId`, `flag` | raw_or_unknown |
| `process.saveRawMaterial` | `process:saveRawMaterial` | `taskId`, `material` | raw_or_unknown |
| `process.saveRawMaterialMetrics` | `process:saveRawMaterialMetrics` | `taskId`, `rawMaterialId`, `metrics` | raw_or_unknown |
| `process.updateMetricValue` | `process:updateMetricValue` | `id`, `data` | raw_or_unknown |
| `process.updateProductMetricValue` | `process:updateProductMetricValue` | `id`, `data` | raw_or_unknown |
| `process.updateRawMaterialCatalog` | `process:updateRawMaterialCatalog` | `id`, `data` | raw_or_unknown |
| `process.updateRawMaterialMetricValue` | `process:updateRawMaterialMetricValue` | `id`, `data` | raw_or_unknown |
| `process.updateStageResultValue` | `process:updateStageResultValue` | `id`, `data` | raw_or_unknown |
| `process.valueSanityCheck` | `process:valueSanityCheck` | `params` | raw_or_unknown |

### `productionEvidence.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `productionEvidence.get` | `productionEvidence:get` | `id` | ipc_result |
| `productionEvidence.listByTask` | `productionEvidence:listByTask` | `task_id`, `limit?` | ipc_result |

### `prompt.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `prompt.activateVersion` | `prompt:activateVersion` | `templateCode`, `versionNo`, `capabilityToken?` | ipc_result |
| `prompt.createVersion` | `prompt:createVersion` | `data` | ipc_result |
| `prompt.getProcessDomainBlock` | `prompt:getProcessDomainBlock` | — | ipc_result |
| `prompt.getTemplateDetail` | `prompt:getTemplateDetail` | `templateCode` | raw_or_unknown |
| `prompt.getVersionDetail` | `prompt:getVersionDetail` | `templateCode`, `versionNo` | raw_or_unknown |
| `prompt.getVersionWinRates` | `prompt:getVersionWinRates` | `templateCode` | raw_or_unknown |
| `prompt.listTemplates` | `prompt:listTemplates` | `params?` | raw_or_unknown |
| `prompt.listVersions` | `prompt:listVersions` | `templateCode` | raw_or_unknown |
| `prompt.setProcessDomainBlock` | `prompt:setProcessDomainBlock` | `processCode`, `text` | ipc_result |

### `prop.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `prop.deleteCorrelation` | `prop:deleteCorrelation` | `id`, `token?` | ipc_result |
| `prop.listCorrelations` | `prop:listCorrelations` | — | ipc_result |
| `prop.upsertCorrelation` | `prop:upsertCorrelation` | `params`, `token?` | ipc_result |

### `provenance.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `provenance.ofEntity` | `provenance:ofEntity` | `entityType`, `entityId` | ipc_result |
| `provenance.traceBack` | `provenance:traceBack` | `lineageId`, `maxDepth?` | ipc_result |
| `provenance.traceForward` | `provenance:traceForward` | `lineageId`, `maxDepth?` | ipc_result |

### `rag.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `rag.rebuild` | `rag:rebuild` | — | ipc_result |
| `rag.status` | `rag:status` | — | ipc_result |

### `recommendation.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `recommendation.decide` | `recommendation:decide` | `params` | raw_or_unknown |
| `recommendation.decideBatch` | `recommendation:decideBatch` | `params` | ipc_result |
| `recommendation.getFeedbacks` | `recommendation:getFeedbacks` | `taskId` | raw_or_unknown |
| `recommendation.listByTask` | `recommendation:listByTask` | `taskId` | raw_or_unknown |

### `recommendationEffectiveness.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `recommendationEffectiveness.list` | `recommendationEffectiveness:list` | `task_id` | ipc_result |
| `recommendationEffectiveness.prefillImported` | `recommendationEffectiveness:prefillImported` | `task_id` | ipc_result |
| `recommendationEffectiveness.upsert` | `recommendationEffectiveness:upsert` | `input` | ipc_result |

### `report.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `report.exportDoc` | `report:exportDoc` | `html`, `taskCode`, `lang?` | raw_or_unknown |
| `report.exportDocRegistered` | `report:exportDoc` | `html`, `taskCode`, `registration`, `lang?` | raw_or_unknown |
| `report.exportPdf` | `report:exportPdf` | `html`, `taskCode`, `lang?` | raw_or_unknown |
| `report.exportPdfRegistered` | `report:exportPdf` | `html`, `taskCode`, `registration`, `lang?` | raw_or_unknown |
| `report.pickAndVerify` | `report:pickAndVerify` | `lang?` | ipc_result |

### `routing.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `routing.getConfig` | `routing:getConfig` | — | ipc_result |
| `routing.getModeStatus` | `routing:getModeStatus` | — | ipc_result |
| `routing.setConfig` | `routing:setConfig` | `patch`, `capabilityToken` | ipc_result |

### `rule.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `rule.confirmDraftRule` | `rule:confirmDraftRule` | `ruleId`, `capabilityToken?` | ipc_result |
| `rule.countDraftRules` | `rule:countDraftRules` | — | ipc_result |
| `rule.createCaseReviewFromTask` | `rule:createCaseReviewFromTask` | `taskId` | raw_or_unknown |
| `rule.createConstraintRule` | `rule:createConstraintRule` | `data`, `capabilityToken?` | ipc_result |
| `rule.createExpertExperience` | `rule:createExpertExperience` | `data`, `capabilityToken?` | raw_or_unknown |
| `rule.deleteCaseReview` | `rule:deleteCaseReview` | `caseId`, `capabilityToken?` | raw_or_unknown |
| `rule.deleteConstraintRule` | `rule:deleteConstraintRule` | `ruleId`, `capabilityToken?` | ipc_result |
| `rule.deleteExpertExperience` | `rule:deleteExpertExperience` | `expId`, `capabilityToken?` | ipc_result |
| `rule.deleteExpressionRule` | `rule:deleteExpressionRule` | `ruleId`, `capabilityToken?` | ipc_result |
| `rule.exportConstraintRules` | `rule:exportConstraintRules` | — | raw_or_unknown |
| `rule.getCaseReviewDetail` | `rule:getCaseReviewDetail` | `caseId` | raw_or_unknown |
| `rule.getConstraintRuleDetail` | `rule:getConstraintRuleDetail` | `ruleId` | raw_or_unknown |
| `rule.getExpertExperienceDetail` | `rule:getExpertExperienceDetail` | `expId` | raw_or_unknown |
| `rule.ignoreDraftRule` | `rule:ignoreDraftRule` | `ruleId`, `capabilityToken?` | ipc_result |
| `rule.importConstraintRules` | `rule:importConstraintRules` | `previewId`, `capabilityToken?` | ipc_result |
| `rule.listCaseReviews` | `rule:listCaseReviews` | `params?` | raw_or_unknown |
| `rule.listConstraintRules` | `rule:listConstraintRules` | `params?` | raw_or_unknown |
| `rule.listExpertExperiences` | `rule:listExpertExperiences` | `params?` | raw_or_unknown |
| `rule.listExpressionRules` | `rule:listExpressionRules` | `processCode?` | ipc_result |
| `rule.markCaseAsGoldenTask` | `rule:markCaseAsGoldenTask` | `caseId`, `capabilityToken?` | ipc_result |
| `rule.previewConstraintRulesImport` | `rule:previewConstraintRulesImport` | — | ipc_result |
| `rule.saveExpressionRule` | `rule:saveExpressionRule` | `input`, `capabilityToken?` | ipc_result |
| `rule.updateCaseReview` | `rule:updateCaseReview` | `caseId`, `data`, `capabilityToken?` | raw_or_unknown |
| `rule.updateConstraintRule` | `rule:updateConstraintRule` | `ruleId`, `data`, `capabilityToken?` | ipc_result |
| `rule.updateExpertExperience` | `rule:updateExpertExperience` | `expId`, `data`, `capabilityToken?` | raw_or_unknown |

### `rulecheck.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `rulecheck.checkMLOutput` | `rule:checkMLOutput` | `taskId`, `mlPrediction` | raw_or_unknown |
| `rulecheck.checkRestored` | `rule:checkRestored` | `taskId`, `restoredResult` | raw_or_unknown |

### `runtime.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `runtime.getMode` | `runtime:getMode` | — | ipc_result |

### `sandbox.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `sandbox.enter` | `sandbox:enter` | `params` | ipc_result |
| `sandbox.exit` | `sandbox:exit` | `params`, `token?` | ipc_result |
| `sandbox.getStatus` | `sandbox:getStatus` | — | ipc_result |

### `scaleup.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `scaleup.assessEcon` | `scaleup:assessEcon` | `params`, `token?` | ipc_result |
| `scaleup.assessRisk` | `scaleup:assessRisk` | `params`, `token?` | ipc_result |
| `scaleup.confirmFieldMapping` | `scaleup:confirmFieldMapping` | `params`, `token?` | ipc_result |
| `scaleup.createProject` | `scaleup:createProject` | `params`, `token?` | ipc_result |
| `scaleup.crossScope` | `scaleup:crossScope` | `runId` | ipc_result |
| `scaleup.deleteProject` | `scaleup:deleteProject` | `projectId`, `token?` | ipc_result |
| `scaleup.diffTopology` | `scaleup:diffTopology` | `projectId`, `levelA`, `levelB` | ipc_result |
| `scaleup.exportFeasibilityReport` | `scaleup:exportFeasibilityReport` | `runId` | ipc_result |
| `scaleup.familySummary` | `scaleup:familySummary` | `projectId?` | ipc_result |
| `scaleup.getActualCandidates` | `scaleup:getActualCandidates` | `runId`, `taskId?` | ipc_result |
| `scaleup.getDeletionDisposition` | `scaleup:getDeletionDisposition` | `projectId` | ipc_result |
| `scaleup.getLevelCurrentValues` | `scaleup:getLevelCurrentValues` | `projectId`, `fromLevel`, `taskId?` | ipc_result |
| `scaleup.getProject` | `scaleup:getProject` | `projectId` | ipc_result |
| `scaleup.globalSensitivity` | `scaleup:globalSensitivity` | `params` | ipc_result |
| `scaleup.listBasisTasks` | `scaleup:listBasisTasks` | `projectId`, `fromLevel` | ipc_result |
| `scaleup.listFamilyTags` | `scaleup:listFamilyTags` | `projectId?` | ipc_result |
| `scaleup.listFieldMappings` | `scaleup:listFieldMappings` | `params` | ipc_result |
| `scaleup.listProjects` | `scaleup:listProjects` | — | ipc_result |
| `scaleup.listRuns` | `scaleup:listRuns` | `projectId` | ipc_result |
| `scaleup.mechanismDelete` | `mechanism:delete` | `id`, `token?` | ipc_result |
| `scaleup.mechanismList` | `mechanism:list` | `processCode?` | ipc_result |
| `scaleup.mechanismResetBuiltins` | `mechanism:resetBuiltins` | `token?` | ipc_result |
| `scaleup.mechanismSave` | `mechanism:save` | `params`, `token?` | ipc_result |
| `scaleup.projectSummary` | `scaleup:projectSummary` | `projectId` | ipc_result |
| `scaleup.recordActuals` | `scaleup:recordActuals` | `params`, `token?` | ipc_result |
| `scaleup.rejectFieldMapping` | `scaleup:rejectFieldMapping` | `params`, `token?` | ipc_result |
| `scaleup.run` | `scaleup:run` | `params`, `token?` | ipc_result |
| `scaleup.setFamilyTag` | `scaleup:setFamilyTag` | `runId`, `tag`, `token?` | ipc_result |
| `scaleup.setFieldMapping` | `scaleup:setFieldMapping` | `params`, `token?` | ipc_result |
| `scaleup.suggestFieldMappings` | `scaleup:suggestFieldMappings` | `params`, `token?` | ipc_result |
| `scaleup.upsertLevel` | `scaleup:upsertLevel` | `params`, `token?` | ipc_result |

### `setting.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `setting.clearDatabase` | `setting:clearDatabase` | `p` | ipc_result |
| `setting.getSuperDevPasswordStatus` | `setting:getSuperDevPasswordStatus` | — | raw_or_unknown |
| `setting.selectDirectory` | `setting:selectDirectory` | — | raw_or_unknown |
| `setting.setSuperDevPassword` | `setting:setSuperDevPassword` | `p` | ipc_result |

### `settingsControl.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `settingsControl.getBackupPolicy` | `settingsControl:getBackupPolicy` | — | ipc_result |
| `settingsControl.getCanaryMode` | `settingsControl:getCanaryMode` | — | ipc_result |
| `settingsControl.getCorpusQualityWeights` | `settingsControl:getCorpusQualityWeights` | — | ipc_result |
| `settingsControl.getDagFusionEnabled` | `settingsControl:getDagFusionEnabled` | — | ipc_result |
| `settingsControl.getNodeCodeRule` | `settingsControl:getNodeCodeRule` | — | ipc_result |
| `settingsControl.getPreference` | `settingsControl:getPreference` | `key` | ipc_result |
| `settingsControl.listPreferences` | `settingsControl:listPreferences` | — | ipc_result |
| `settingsControl.setBackupPolicy` | `settingsControl:setBackupPolicy` | `p` | ipc_result |
| `settingsControl.setCanaryMode` | `settingsControl:setCanaryMode` | `mode`, `capabilityToken` | ipc_result |
| `settingsControl.setCorpusQualityWeights` | `settingsControl:setCorpusQualityWeights` | `value`, `capabilityToken` | ipc_result |
| `settingsControl.setDagFusionEnabled` | `settingsControl:setDagFusionEnabled` | `enabled`, `capabilityToken` | ipc_result |
| `settingsControl.setNodeCodeRule` | `settingsControl:setNodeCodeRule` | `value`, `capabilityToken` | ipc_result |
| `settingsControl.setPreference` | `settingsControl:setPreference` | `key`, `value` | ipc_result |
| `settingsControl.setPreferences` | `settingsControl:setPreferences` | `values` | ipc_result |

### `sop.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `sop.createRevision` | `sop:createRevision` | `id`, `token?` | ipc_result |
| `sop.generate` | `sop:generate` | `goldenTaskId`, `token?` | ipc_result |
| `sop.get` | `sop:get` | `id` | ipc_result |
| `sop.issue` | `sop:issue` | `id`, `token?` | ipc_result |
| `sop.list` | `sop:list` | `processCode?` | ipc_result |
| `sop.reportHtml` | `sop:reportHtml` | `id`, `lang?` | ipc_result |

### `sourceProfile.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `sourceProfile.bindHeaderFingerprint` | `sourceProfile:bindHeaderFingerprint` | `input`, `capabilityToken` | ipc_result |
| `sourceProfile.confirmOperatorMappings` | `sourceProfile:confirmOperatorMappings` | `input`, `capabilityToken` | ipc_result |
| `sourceProfile.disable` | `sourceProfile:disable` | `input`, `capabilityToken` | ipc_result |
| `sourceProfile.list` | `sourceProfile:list` | `filter?` | ipc_result |
| `sourceProfile.listLegacyExactMappings` | `sourceProfile:listLegacyExactMappings` | — | ipc_result |
| `sourceProfile.listMappingRevocations` | `sourceProfile:listMappingRevocations` | `input` | ipc_result |
| `sourceProfile.publish` | `sourceProfile:publish` | `input`, `capabilityToken` | ipc_result |
| `sourceProfile.revokeMappingRevision` | `sourceProfile:revokeMappingRevision` | `input`, `capabilityToken` | ipc_result |
| `sourceProfile.saveDraft` | `sourceProfile:saveDraft` | `input`, `capabilityToken` | ipc_result |

### `task.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `task.clone` | `task:clone` | `taskId`, `creatorName` | raw_or_unknown |
| `task.create` | `task:create` | `params` | ipc_result |
| `task.createFromProductionBatch` | `task:createFromProductionBatch` | `input` | ipc_result |
| `task.deleteWithCascade` | `task:deleteWithCascade` | `taskId`, `capabilityToken` | ipc_result |
| `task.getById` | `task:getById` | `taskId` | raw_or_unknown |
| `task.getDetail` | `task:getDetail` | `taskId` | raw_or_unknown |
| `task.handoffImportedReceipt` | `task:handoffImportedReceipt` | `input` | ipc_result |
| `task.list` | `task:list` | `params` | raw_or_unknown |
| `task.listSoftArchived` | `task:listSoftArchived` | `params?` | raw_or_unknown |
| `task.previewDeleteImpact` | `task:previewDeleteImpact` | `taskId` | ipc_result |
| `task.previewFromProductionBatch` | `task:previewFromProductionBatch` | `input` | ipc_result |
| `task.receiveOfflineResult` | `task:receiveOfflineResult` | `taskId`, `jsonTexts`, `operatorName` | raw_or_unknown |
| `task.restoreArchived` | `task:restoreArchived` | `taskId` | raw_or_unknown |
| `task.saveLocalNotes` | `task:saveLocalNotes` | `taskId`, `notes`, `noteType?` | ipc_result |
| `task.setUnread` | `task:setUnread` | `taskId`, `unread` | raw_or_unknown |
| `task.softArchive` | `task:softArchive` | `taskId` | raw_or_unknown |
| `task.transition` | `task:transition` | `taskId`, `toStatus`, `operatorName`, `options?` | raw_or_unknown |
| `task.update` | `task:update` | `taskId`, `updates` | raw_or_unknown |

### `template.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `template.exportTaskData` | `template:exportTaskData` | `taskId` | raw_or_unknown |
| `template.importTaskData` | `template:importTaskData` | `taskId` | raw_or_unknown |

### `trace.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `trace.down` | `trace:down` | `kind`, `code` | ipc_result |
| `trace.listCodes` | `trace:listBatchCodes` | `kind` | ipc_result |
| `trace.seedAll` | `trace:seedAll` | `token?` | ipc_result |
| `trace.up` | `trace:up` | `kind`, `code` | ipc_result |

### `training.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `training.action` | `training:action` | `sessionId`, `overrides`, `bookId?` | ipc_result |
| `training.finish` | `training:finish` | `sessionId` | ipc_result |
| `training.listSessions` | `training:listSessions` | `limit?` | ipc_result |
| `training.start` | `training:start` | `params` | ipc_result |

### `unit.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `unit.add` | `unit:add` | `params`, `token?` | ipc_result |
| `unit.delete` | `unit:delete` | `unitCode`, `token?` | ipc_result |
| `unit.listAll` | `unit:listAll` | — | ipc_result |
| `unit.listForSelect` | `unit:listForSelect` | — | ipc_result |

### `window.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `window.close` | `window:close` | — | raw_or_unknown |
| `window.maximize` | `window:maximize` | — | raw_or_unknown |
| `window.minimize` | `window:minimize` | — | raw_or_unknown |

### `workflow.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `workflow.submitExecutionFeedback` | `workflow:submitExecutionFeedback` | `params` | ipc_result |

## 二、ML HTTP 端点（ml/server.py）

| 端点 | 源码位置 |
|---|---|
| `/clear_data` | ml/server.py:576 |
| `/cluster_info` | ml/server.py:582 |
| `/dag_analysis` | ml/server.py:598 |
| `/discover_correlations` | ml/server.py:553 |
| `/drift_status` | ml/server.py:557 |
| `/export_template` | ml/server.py:512 |
| `/get_version_snapshot` | ml/server.py:565 |
| `/health` | ml/server.py:436 |
| `/model_card_evidence` | ml/server.py:594 |
| `/ocr_extract` | ml/server.py:493 |
| `/parse_historian_xlsx` | ml/server.py:479 |
| `/parse_lab_xlsx` | ml/server.py:488 |
| `/predict` | ml/server.py:427 |
| `/prop_lookup` | ml/server.py:499 |
| `/rag/embed` | ml/server.py:648 |
| `/rag/rebuild` | ml/server.py:669 |
| `/rag/retrieve` | ml/server.py:658 |
| `/rag/status` | ml/server.py:698 |
| `/reconcile` | ml/server.py:430 |
| `/reverse_infer` | ml/server.py:534 |
| `/reverse_infer_cancel` | ml/server.py:545 |
| `/reverse_infer_status` | ml/server.py:541 |
| `/reverse_infer_submit` | ml/server.py:537 |
| `/set_schema` | ml/server.py:516 |
| `/similar_batches` | ml/server.py:509 |
| `/similar_episodes` | ml/server.py:504 |
| `/suggest_sampling` | ml/server.py:549 |
| `/train` | ml/server.py:458 |
| `/train_from_excel` | ml/server.py:469 |
| `/train_status` | ml/server.py:579 |
| `/training_versions` | ml/server.py:562 |
| `/update_bbn` | ml/server.py:614 |
| `/validate_excel` | ml/server.py:474 |
