# IPC / ML 接口参考（自动生成）

> 由 `scripts/ipc-reference-gen.js` 从源码生成，**请勿手改**；`npm run ipc:reference` 刷新。
> 用于本地接口治理与交接，不表示对外开放公网 API。

- 生成时间：2026-07-16T07:38:25.759Z
- 命名空间：70　preload 方法：605　handler：602　ML 端点：30

## 一、IPC 通道（window.api）

`return_mode`：`ipc_result`=IpcResult<T> 契约；`raw_or_unknown`=裸值/未识别；`no_handler`=preload 有暴露但未找到对应 handler（多为后端专用或报告专用，见 ipc:contract）。

### `app.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `app.relaunch` | `app:relaunch` | — | ipc_result |

### `attention.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `attention.getOutstanding` | `attention:getOutstanding` | — | ipc_result |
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
| `audit.getActiveTemplateForTaskType` | `audit:getActiveTemplateForTaskType` | `taskType` | raw_or_unknown |
| `audit.getDpBudget` | `audit:getDpBudget` | — | raw_or_unknown |
| `audit.getExternalCallAuditDetail` | `audit:getExternalCallAuditDetail` | `auditId` | raw_or_unknown |
| `audit.listAuditLogs` | `audit:listAuditLogs` | `params?` | raw_or_unknown |
| `audit.listAuditLogsByTask` | `audit:listAuditLogsByTask` | `taskId` | raw_or_unknown |
| `audit.listDecisionSnapshots` | `audit:listDecisionSnapshots` | `taskId` | raw_or_unknown |
| `audit.listDesensitizationRules` | `audit:listDesensitizationRules` | — | raw_or_unknown |
| `audit.listExternalCallAudits` | `audit:listExternalCallAudits` | `params` | raw_or_unknown |
| `audit.listStrategyTemplates` | `audit:listStrategyTemplates` | — | raw_or_unknown |
| `audit.listTaskFieldMappings` | `audit:listTaskFieldMappings` | `taskId` | raw_or_unknown |
| `audit.listTemplateActivations` | `audit:listTemplateActivations` | — | raw_or_unknown |
| `audit.resetDpBudgetToday` | `audit:resetDpBudgetToday` | — | ipc_result |
| `audit.setDpBudgetLimit` | `audit:setDpBudgetLimit` | `newLimit` | ipc_result |
| `audit.updateDesensitizationRule` | `audit:updateDesensitizationRule` | `id`, `data` | ipc_result |
| `audit.updateStrategyTemplate` | `audit:updateStrategyTemplate` | `id`, `data` | ipc_result |
| `audit.upsertRuleForField` | `audit:upsertRuleForField` | `category`, `fieldCode`, `strategyType`, `allowExternalSend`, `configJson?` | ipc_result |
| `audit.verifyChain` | `audit:verifyChain` | — | ipc_result |

### `auth.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `auth.changeOwnPassword` | `auth:changeOwnPassword` | `oldPwd`, `newPwd` | ipc_result |
| `auth.createInitialAdmin` | `auth:createInitialAdmin` | `p` | ipc_result |
| `auth.createUser` | `auth:createUser` | `p` | ipc_result |
| `auth.getCurrentUser` | `auth:getCurrentUser` | — | ipc_result |
| `auth.hasPassword` | `auth:hasUsers` | — | raw_or_unknown |
| `auth.hasUsers` | `auth:hasUsers` | — | raw_or_unknown |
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
| `backup.create` | `backup:create` | `password`, `operatorName` | raw_or_unknown |
| `backup.createWithStored` | `backup:createWithStored` | `operatorName` | ipc_result |
| `backup.getArchiveStatus` | `backup:getArchiveStatus` | — | raw_or_unknown |
| `backup.hasPassword` | `backup:hasPassword` | — | raw_or_unknown |
| `backup.listHistory` | `backup:listHistory` | — | raw_or_unknown |
| `backup.restore` | `backup:restore` | `password`, `operatorName`, `capabilityToken` | ipc_result |
| `backup.setPassword` | `backup:setPassword` | `password` | ipc_result |
| `backup.verify` | `backup:verify` | `filePath` | raw_or_unknown |

### `blueprint.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `blueprint.commitDxfImport` | `blueprint:commitDxfImport` | `payload` | ipc_result |
| `blueprint.parseDxf` | `blueprint:parseDxf` | `filePath` | ipc_result |
| `blueprint.pickDxfFile` | `blueprint:pickDxfFile` | — | ipc_result |

### `cdp.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `cdp.export` | `cdp:export` | `taskId`, `dir`, `options`, `capabilityToken` | raw_or_unknown |
| `cdp.import` | `cdp:import` | `filePath` | raw_or_unknown |
| `cdp.listExports` | `cdp:listExports` | `taskId` | raw_or_unknown |
| `cdp.pickResultFile` | `cdp:pickResultFile` | — | raw_or_unknown |
| `cdp.verify` | `cdp:verify` | `filePath` | raw_or_unknown |

### `collab.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `collab.commitImport` | `collab:commitImport` | `filePath`, `resolutions?`, `token?` | ipc_result |
| `collab.export` | `collab:export` | `opts`, `token?` | ipc_result |
| `collab.log` | `collab:log` | — | ipc_result |
| `collab.parse` | `collab:parse` | `filePath?`, `passphrase?` | ipc_result |
| `collab.preview` | `collab:preview` | `filePath` | ipc_result |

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
| `cycle.update` | `cycle:update` | `cycleId`, `params`, `token?` | ipc_result |

### `dashboard.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `dashboard.getCapabilityProgress` | `dashboard:getCapabilityProgress` | — | ipc_result |
| `dashboard.sceneSummary` | `dashboard:sceneSummary` | — | ipc_result |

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
| `desensitization.getMappings` | `desensitization:getMappings` | `taskId` | raw_or_unknown |
| `desensitization.pipelineProcess` | `desensitization:pipelineProcess` | `taskId` | raw_or_unknown |
| `desensitization.pipelineRestore` | `desensitization:pipelineRestore` | `taskId`, `modelResult` | raw_or_unknown |
| `desensitization.preview` | `desensitization:preview` | `taskId` | raw_or_unknown |
| `desensitization.previewFull` | `desensitization:previewFull` | `taskId` | raw_or_unknown |
| `desensitization.process` | `desensitization:process` | `taskId`, `operatorName`, `externalCallId?` | raw_or_unknown |
| `desensitization.restore` | `desensitization:restore` | `taskId`, `desensitizedResult`, `operatorName`, `capabilityToken` | raw_or_unknown |

### `diag.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `diag.alignmentSuggestions` | `diag:alignmentSuggestions` | — | ipc_result |
| `diag.run` | `diag:run` | `symptoms` | ipc_result |
| `diag.sessions` | `diag:sessions` | — | ipc_result |
| `diag.symptoms` | `diag:symptoms` | — | ipc_result |

### `dict.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `dict.deleteField` | `dict:deleteField` | `fieldCode`, `token?` | ipc_result |
| `dict.getField` | `dict:getField` | `fieldCode` | ipc_result |
| `dict.listFields` | `dict:listFields` | `category?`, `processCode?` | ipc_result |
| `dict.upsertField` | `dict:upsertField` | `params`, `token?` | ipc_result |

### `doe.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `doe.cancelRun` | `doe:cancelRun` | `runId`, `note`, `token?` | ipc_result |
| `doe.completeCampaign` | `doe:completeCampaign` | `campaignId`, `note?`, `token?` | ipc_result |
| `doe.configureFactors` | `doe:configureFactors` | `campaignId`, `factors`, `token?` | ipc_result |
| `doe.convergence` | `doe:convergence` | `campaignId` | ipc_result |
| `doe.createCampaign` | `doe:createCampaign` | `params`, `token?` | ipc_result |
| `doe.getCampaign` | `doe:getCampaign` | `id` | ipc_result |
| `doe.listCampaigns` | `doe:listCampaigns` | — | ipc_result |
| `doe.recordResult` | `doe:recordResult` | `runId`, `result`, `note?`, `token?` | ipc_result |
| `doe.reopenCampaign` | `doe:reopenCampaign` | `campaignId`, `note?`, `token?` | ipc_result |
| `doe.suggestNext` | `doe:suggestNext` | `campaignId`, `acq?`, `topK?`, `token?` | ipc_result |

### `dpo.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `dpo.judgeAndStore` | `dpo:judgeAndStore` | `input`, `operator` | ipc_result |
| `dpo.listPairs` | `dpo:listPairs` | `taskType?`, `limit?` | ipc_result |

### `econ.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `econ.activateBook` | `econ:activateBook` | `bookId`, `token?` | ipc_result |
| `econ.calcTask` | `econ:calcTask` | `taskId`, `bookId?` | ipc_result |
| `econ.carbonTask` | `econ:carbonTask` | `taskId`, `bookId?` | ipc_result |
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
| `econ.goldenEconRows` | `econ:goldenEconRows` | `bookId?` | ipc_result |
| `econ.listAlternatives` | `econ:listAlternatives` | `itemCode?` | ipc_result |
| `econ.listBooks` | `econ:listBooks` | — | ipc_result |
| `econ.listCarbonFactors` | `econ:listCarbonFactors` | — | ipc_result |
| `econ.listFieldLinks` | `econ:listFieldLinks` | — | ipc_result |
| `econ.listItems` | `econ:listItems` | `itemType?` | ipc_result |
| `econ.listLegacyFieldLinks` | `econ:listLegacyFieldLinks` | — | ipc_result |
| `econ.listPrices` | `econ:listPrices` | `bookId` | ipc_result |
| `econ.listSnapshots` | `econ:listSnapshots` | `taskId`, `limit?` | ipc_result |
| `econ.marginalImpact` | `econ:marginalImpact` | `recommendationId` | ipc_result |
| `econ.marginalImpactDistribution` | `econ:marginalImpactDistribution` | `recommendationId`, `opts?` | ipc_result |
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
| `event.update` | `event:update` | `eventId`, `params`, `token?` | ipc_result |

### `experiment.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `experiment.addAttachment` | `experiment:addAttachment` | `experimentId`, `params`, `token?` | ipc_result |
| `experiment.addMeasurement` | `experiment:addMeasurement` | `experimentId`, `params`, `token?` | ipc_result |
| `experiment.addSample` | `experiment:addSample` | `experimentId`, `params`, `token?` | ipc_result |
| `experiment.assign` | `experiment:assign` | `experimentId`, `userId`, `userName`, `token?` | ipc_result |
| `experiment.create` | `experiment:create` | `params`, `token?` | ipc_result |
| `experiment.createFeedbackCandidate` | `experiment:createFeedbackCandidate` | `experimentId`, `candidateType`, `reason`, `token?` | ipc_result |
| `experiment.createTrainingJob` | `experiment:createTrainingJob` | `stagingItemId`, `token?` | ipc_result |
| `experiment.decideFeedbackCandidate` | `experiment:decideFeedbackCandidate` | `candidateId`, `decision`, `note?`, `token?` | ipc_result |
| `experiment.get` | `experiment:get` | `id` | ipc_result |
| `experiment.list` | `experiment:list` | — | ipc_result |
| `experiment.listFeedbackCandidates` | `experiment:listFeedbackCandidates` | `experimentId` | ipc_result |
| `experiment.recordAcceptanceResult` | `experiment:recordAcceptanceResult` | `experimentId`, `result`, `deviations`, `token?` | ipc_result |
| `experiment.recordSampleEvent` | `experiment:recordSampleEvent` | `experimentId`, `input`, `token?` | ipc_result |
| `experiment.reviewMeasurement` | `experiment:reviewMeasurement` | `experimentId`, `measurementId`, `note?`, `token?` | ipc_result |
| `experiment.setControlledProtocol` | `experiment:setControlledProtocol` | `experimentId`, `input`, `token?` | ipc_result |
| `experiment.stageTrainingCandidate` | `experiment:stageTrainingCandidate` | `candidateId`, `token?` | ipc_result |
| `experiment.startTrainingJob` | `experiment:startTrainingJob` | `jobId`, `config`, `token` | ipc_result |
| `experiment.syncTrainingJob` | `experiment:syncTrainingJob` | `jobId`, `token?` | ipc_result |
| `experiment.trainingState` | `experiment:trainingState` | `experimentId` | ipc_result |
| `experiment.transition` | `experiment:transition` | `experimentId`, `toStatus`, `note?`, `token?` | ipc_result |
| `experiment.validateTrainingJob` | `experiment:validateTrainingJob` | `jobId`, `token?` | ipc_result |

### `fewShot.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `fewShot.retrieve` | `fewShot:retrieve` | `taskType`, `topK?` | ipc_result |
| `fewShot.validate` | `fewShot:validate` | `corpusUuid`, `operator` | ipc_result |

### `field.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `field.batchSet` | `field:batchSet` | `items` | ipc_result |
| `field.deleteClassification` | `field:deleteClassification` | `fieldCode` | ipc_result |
| `field.exportSafetyTemplate` | `field:exportSafetyTemplate` | — | ipc_result |
| `field.getByCode` | `field:getByCode` | `fieldCode` | raw_or_unknown |
| `field.importSafetyCsv` | `field:importSafetyCsv` | — | ipc_result |
| `field.listAll` | `field:listAll` | — | raw_or_unknown |
| `field.listRestoreAuditLogs` | `field:listRestoreAuditLogs` | `taskId` | raw_or_unknown |
| `field.markEconomicConfidential` | `field:markEconomicConfidential` | — | ipc_result |
| `field.setClassification` | `field:setClassification` | `params` | ipc_result |
| `field.toggleClassificationEnabled` | `field:toggleClassificationEnabled` | `fieldCode`, `enabled` | ipc_result |

### `finetune.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `finetune.getProviderInfo` | `finetune:getProviderInfo` | `providerId` | ipc_result |
| `finetune.verifyHotswap` | `finetune:verifyHotswap` | `providerId` | ipc_result |

### `goldenBatch.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `goldenBatch.isGolden` | `goldenBatch:isGolden` | `taskId` | ipc_result |
| `goldenBatch.list` | `goldenBatch:list` | — | ipc_result |
| `goldenBatch.pin` | `goldenBatch:pin` | `taskId`, `label?` | ipc_result |
| `goldenBatch.unpin` | `goldenBatch:unpin` | `id` | ipc_result |

### `graph.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `graph.addEdge` | `graph:addEdge` | `params`, `token?` | ipc_result |
| `graph.addNode` | `graph:addNode` | `params`, `token?` | ipc_result |
| `graph.batchUpdatePositions` | `graph:batchUpdatePositions` | `updates`, `token?` | ipc_result |
| `graph.bindMetric` | `graph:bindMetric` | `params`, `token?` | ipc_result |
| `graph.deleteAreaDef` | `graph:deleteAreaDef` | `areaCode`, `token?` | ipc_result |
| `graph.deleteEdge` | `graph:deleteEdge` | `edgeId`, `token?` | ipc_result |
| `graph.deleteEquipmentClass` | `graph:deleteEquipmentClass` | `classCode`, `token?` | ipc_result |
| `graph.deleteNode` | `graph:deleteNode` | `nodeId`, `token?` | ipc_result |
| `graph.deleteProductDef` | `graph:deleteProductDef` | `productCode`, `token?` | ipc_result |
| `graph.deleteProductMetric` | `graph:deleteProductMetric` | `id`, `token?` | ipc_result |
| `graph.deleteStageDef` | `graph:deleteStageDef` | `stageCode`, `token?` | ipc_result |
| `graph.extractSubgraph` | `graph:extractSubgraph` | `anchorNodeId`, `upDepth?`, `downDepth?` | ipc_result |
| `graph.getEdge` | `graph:getEdge` | `edgeId` | ipc_result |
| `graph.getNode` | `graph:getNode` | `nodeId` | ipc_result |
| `graph.getRetirementStatus` | `graph:getRetirementStatus` | — | ipc_result |
| `graph.getStats` | `graph:getStats` | — | ipc_result |
| `graph.getSubgraph` | `graph:getSubgraph` | `anchorNodeId`, `upDepth?`, `downDepth?` | ipc_result |
| `graph.list` | `graph:listAll` | — | ipc_result |
| `graph.listAll` | `graph:listAll` | `processCode?` | ipc_result |
| `graph.listAllBoundMetrics` | `graph:listAllBoundMetrics` | — | ipc_result |
| `graph.listAreaDefs` | `graph:listAreaDefs` | — | ipc_result |
| `graph.listEdges` | `graph:listEdges` | — | ipc_result |
| `graph.listEquipmentClasses` | `graph:listEquipmentClasses` | — | ipc_result |
| `graph.listNodeMetrics` | `graph:listNodeMetrics` | `nodeId` | ipc_result |
| `graph.listNodes` | `graph:listNodes` | — | ipc_result |
| `graph.listProcesses` | `graph:listProcesses` | — | ipc_result |
| `graph.listProductDefs` | `graph:listProductDefs` | `productType?` | ipc_result |
| `graph.listProductMetrics` | `graph:listProductMetrics` | `productId` | ipc_result |
| `graph.listStageDefs` | `graph:listStageDefs` | `areaCode?` | ipc_result |
| `graph.resetToBuiltin` | `graph:resetToBuiltin` | `token?` | ipc_result |
| `graph.retireOldTables` | `graph:retireOldTables` | `token?` | ipc_result |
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

### `hazop.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `hazop.createRevision` | `hazop:createRevision` | `id`, `token?` | ipc_result |
| `hazop.deleteStudy` | `hazop:deleteStudy` | `id`, `token?` | ipc_result |
| `hazop.generate` | `hazop:generate` | `params`, `token?` | ipc_result |
| `hazop.getStudy` | `hazop:getStudy` | `id` | ipc_result |
| `hazop.listStudies` | `hazop:listStudies` | — | ipc_result |
| `hazop.reportHtml` | `hazop:reportHtml` | `id`, `lang?` | ipc_result |
| `hazop.transitionStudy` | `hazop:transitionStudy` | `params`, `token?` | ipc_result |
| `hazop.updateRow` | `hazop:updateRow` | `params`, `token?` | ipc_result |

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
| `historian.estimateResidence` | `historian:estimateResidence` | `fieldCode` | ipc_result |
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
| `historian.previewFile` | `historian:previewFile` | `filePath` | ipc_result |
| `historian.previewLabelPairing` | `historian:previewLabelPairing` | — | ipc_result |
| `historian.querySamples` | `historian:querySamples` | `fieldCode`, `fromIso?`, `toIso?`, `limit?` | ipc_result |
| `historian.queryTemporal` | `historian:queryTemporal` | `fieldCodes`, `t0`, `intervalMins` | ipc_result |
| `historian.rejectWindow` | `historian:rejectWindow` | `windowId`, `token?` | ipc_result |
| `historian.replayViolations` | `historian:replayViolations` | `opts?` | ipc_result |
| `historian.reprocessUnmapped` | `historian:reprocessUnmapped` | `batchId`, `token?` | ipc_result |
| `historian.saveMappingTemplate` | `historian:saveMappingTemplate` | `params`, `token?` | ipc_result |
| `historian.upsertMapping` | `historian:upsertMapping` | `params`, `token?` | ipc_result |

### `industrialLimits.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `industrialLimits.delete` | `industrialLimits:delete` | `paramCode` | ipc_result |
| `industrialLimits.list` | `industrialLimits:list` | — | raw_or_unknown |
| `industrialLimits.setEnabled` | `industrialLimits:setEnabled` | `paramCode`, `enabled` | ipc_result |
| `industrialLimits.upsert` | `industrialLimits:upsert` | `params` | ipc_result |

### `integrity.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `integrity.getRepairMode` | `integrity:getRepairMode` | — | ipc_result |
| `integrity.orphanReport` | `integrity:orphanReport` | `maxRows?` | ipc_result |
| `integrity.refreshRepairMode` | `integrity:refreshRepairMode` | `maxRows?` | ipc_result |
| `integrity.scanOrphans` | `integrity:scanOrphans` | `maxRows?` | ipc_result |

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
| `labReport.parseFile` | `labReport:parseFile` | `filePath` | ipc_result |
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
| `local.clearHealthCache` | `local:clearHealthCache` | `providerId?` | ipc_result |
| `local.ping` | `local:ping` | `providerId`, `endpointUrl` | ipc_result |

### `localReport.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `localReport.generate` | `localReport:generate` | `input` | ipc_result |

### `loop.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `loop.completeReview` | `loop:completeReview` | `taskId`, `operatorName` | raw_or_unknown |
| `loop.convertDraftToExperience` | `loop:convertDraftToExperience` | `draft`, `ownerName` | raw_or_unknown |
| `loop.generateDeviationSummary` | `loop:generateDeviationSummary` | `taskId` | raw_or_unknown |
| `loop.generateExperienceDrafts` | `loop:generateExperienceDrafts` | `taskId` | raw_or_unknown |

### `manifest.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `manifest.compare` | `manifest:compare` | `manifestId`, `current` | ipc_result |
| `manifest.get` | `manifest:get` | `entityType`, `entityId` | ipc_result |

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
| `ml.pickExcelFile` | `ml:pickExcelFile` | — | raw_or_unknown |
| `ml.predict` | `ml:predict` | `taskId`, `contextJson` | raw_or_unknown |
| `ml.restart` | `ml:restart` | — | raw_or_unknown |
| `ml.reverseInfer` | `ml:reverseInfer` | `payload` | raw_or_unknown |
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
| `ml.updateBbn` | `ml:updateBbn` | `parent`, `child`, `rejectionType`, `fieldCode?` | ipc_result |
| `ml.validateExcel` | `ml:validateExcel` | `filePath` | raw_or_unknown |
| `ml.whatIfPoint` | `ml:whatIfPoint` | `taskId`, `overrideValues` | raw_or_unknown |
| `ml.whatIfSweep` | `ml:whatIfSweep` | `taskId`, `sweepFieldCode` | raw_or_unknown |

### `moc.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `moc.approve` | `moc:approve` | `id`, `verdict`, `note?`, `token?` | ipc_result |
| `moc.assess` | `moc:assess` | `id`, `token?` | ipc_result |
| `moc.create` | `moc:create` | `params`, `token?` | ipc_result |
| `moc.get` | `moc:get` | `id` | ipc_result |
| `moc.list` | `moc:list` | — | ipc_result |
| `moc.reportHtml` | `moc:reportHtml` | `id`, `lang?` | ipc_result |

### `model.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `model.callExternalModel` | `model:callExternalModel` | `taskId`, `operatorName`, `capabilityToken` | ipc_result |
| `model.deleteConfig` | `model:deleteConfig` | `id` | ipc_result |
| `model.deleteProvider` | `model:deleteProvider` | `id` | ipc_result |
| `model.enqueue` | `model:enqueue` | `taskId`, `operatorName`, `capabilityToken`, `providerIds?` | ipc_result |
| `model.getActiveConfig` | `model:getActiveConfig` | — | raw_or_unknown |
| `model.getConfig` | `model:getConfig` | — | raw_or_unknown |
| `model.getProvider` | `model:getProvider` | `id` | raw_or_unknown |
| `model.listArbitration` | `model:listArbitration` | `taskId` | raw_or_unknown |
| `model.listConfigs` | `model:listConfigs` | — | raw_or_unknown |
| `model.listProviders` | `model:listProviders` | — | raw_or_unknown |
| `model.queueStatus` | `model:queueStatus` | — | raw_or_unknown |
| `model.resetProviders` | `model:resetProviders` | — | ipc_result |
| `model.saveProvider` | `model:saveProvider` | `config` | ipc_result |
| `model.setConfig` | `model:setConfig` | `config` | ipc_result |
| `model.setDefaultProvider` | `model:setDefaultProvider` | `id` | ipc_result |
| `model.testConnection` | `model:testConnection` | `id` | raw_or_unknown |
| `model.upsertConfig` | `model:upsertConfig` | `config` | ipc_result |

### `modelRegistry.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `modelRegistry.activate` | `modelRegistry:activate` | `modelId`, `note`, `token` | ipc_result |
| `modelRegistry.approve` | `modelRegistry:approve` | `modelId`, `note`, `token` | ipc_result |
| `modelRegistry.generateCard` | `modelRegistry:generateCard` | `modelId` | ipc_result |
| `modelRegistry.getCard` | `modelRegistry:getCard` | `modelId` | ipc_result |
| `modelRegistry.list` | `modelRegistry:list` | `processCode?` | ipc_result |
| `modelRegistry.recordIndustrialValidation` | `modelRegistry:recordIndustrialValidation` | `modelId`, `record`, `token` | ipc_result |
| `modelRegistry.registerCandidate` | `modelRegistry:registerCandidate` | `trainingJobId` | ipc_result |
| `modelRegistry.releaseGate` | `modelRegistry:releaseGate` | `modelId` | ipc_result |
| `modelRegistry.rollback` | `modelRegistry:rollback` | `modelId`, `reason`, `token` | ipc_result |
| `modelRegistry.validate` | `modelRegistry:validate` | `modelId` | ipc_result |

### `ocr.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `ocr.extractFromImage` | `ocr:extractFromImage` | `imagePath` | ipc_result |
| `ocr.selectImage` | `ocr:selectImage` | — | ipc_result |

### `orchestrator.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `orchestrator.applyDecision` | `orchestrator:applyDecision` | `decision`, `operator` | ipc_result |
| `orchestrator.getStatus` | `orchestrator:getStatus` | — | ipc_result |
| `orchestrator.preview` | `orchestrator:preview` | `taskId`, `interactive?` | ipc_result |

### `outbound.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `outbound.approve` | `outbound:approve` | `approvalUuid`, `operator`, `note?` | ipc_result |
| `outbound.getPending` | `outbound:getPending` | `approvalUuid` | ipc_result |
| `outbound.listAudits` | `outbound:listAudits` | `taskId` | ipc_result |
| `outbound.reject` | `outbound:reject` | `approvalUuid`, `operator`, `note?` | ipc_result |

### `pack.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `pack.export` | `pack:export` | `manifest?` | ipc_result |
| `pack.exportDemoPack` | `pack:exportDemoPack` | — | ipc_result |
| `pack.import` | `pack:import` | `text`, `options?`, `token?` | ipc_result |
| `pack.importBundled` | `pack:importBundled` | `fileName`, `options?`, `token?` | ipc_result |
| `pack.listBundled` | `pack:listBundled` | — | ipc_result |
| `pack.selectAndPreview` | `pack:selectAndPreview` | — | ipc_result |

### `process.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `process.checkFieldDesensitization` | `process:checkFieldDesensitization` | `params` | raw_or_unknown |
| `process.clearTaskSection` | `process:clearTaskSection` | `taskId`, `section` | raw_or_unknown |
| `process.createCatalogMetric` | `process:createCatalogMetric` | `data` | raw_or_unknown |
| `process.createRawMaterialCatalog` | `process:createRawMaterialCatalog` | `data` | raw_or_unknown |
| `process.deleteCatalogMetric` | `process:deleteCatalogMetric` | `id` | raw_or_unknown |
| `process.deleteDeviceArea` | `process:deleteDeviceArea` | `id` | raw_or_unknown |
| `process.deleteEvent` | `process:deleteEvent` | `id` | raw_or_unknown |
| `process.deleteLagConfig` | `process:deleteLagConfig` | `id` | raw_or_unknown |
| `process.deleteProductResultValue` | `process:deleteProductResultValue` | `id` | raw_or_unknown |
| `process.deleteRawMaterial` | `process:deleteRawMaterial` | `id` | raw_or_unknown |
| `process.deleteRawMaterialCatalog` | `process:deleteRawMaterialCatalog` | `id` | raw_or_unknown |
| `process.deleteRawMaterialMetricValue` | `process:deleteRawMaterialMetricValue` | `id` | raw_or_unknown |
| `process.getHistoricalParamStats` | `process:getHistoricalParamStats` | `fieldCode` | raw_or_unknown |
| `process.importSubgraph` | `process:importSubgraph` | `taskId`, `nodeIds` | raw_or_unknown |
| `process.listCatalogMetrics` | `process:listCatalogMetrics` | `catalogId` | raw_or_unknown |
| `process.listDataQualityFlags` | `process:listDataQualityFlags` | `taskId` | raw_or_unknown |
| `process.listEvents` | `process:listEvents` | `taskId` | raw_or_unknown |
| `process.listFieldTemplates` | `process:listFieldTemplates` | — | raw_or_unknown |
| `process.listLagConfigs` | `process:listLagConfigs` | — | raw_or_unknown |
| `process.listRawMaterialCatalog` | `process:listRawMaterialCatalog` | `onlyActive?` | raw_or_unknown |
| `process.saveDataQualityFlag` | `process:saveDataQualityFlag` | `taskId`, `flag` | raw_or_unknown |
| `process.saveDeviceAreas` | `process:saveDeviceAreas` | `taskId`, `areas` | raw_or_unknown |
| `process.saveEvent` | `process:saveEvent` | `taskId`, `event` | raw_or_unknown |
| `process.saveLagConfig` | `process:saveLagConfig` | `config` | raw_or_unknown |
| `process.saveMetricValues` | `process:saveMetricValues` | `taskId`, `stageId`, `unitId`, `metrics` | raw_or_unknown |
| `process.saveProcessStages` | `process:saveProcessStages` | `taskId`, `deviceAreaId`, `stages` | raw_or_unknown |
| `process.saveProcessUnits` | `process:saveProcessUnits` | `taskId`, `stageId`, `units` | raw_or_unknown |
| `process.saveProductResultValues` | `process:saveProductResultValues` | `taskId`, `products` | raw_or_unknown |
| `process.saveRawMaterial` | `process:saveRawMaterial` | `taskId`, `material` | raw_or_unknown |
| `process.saveRawMaterialMetrics` | `process:saveRawMaterialMetrics` | `taskId`, `rawMaterialId`, `metrics` | raw_or_unknown |
| `process.saveStageResultValues` | `process:saveStageResultValues` | `taskId`, `stageId`, `results` | raw_or_unknown |
| `process.saveTaskDataAtomic` | `process:saveTaskDataAtomic` | `taskId`, `payload` | raw_or_unknown |
| `process.updateCatalogMetric` | `process:updateCatalogMetric` | `id`, `data` | raw_or_unknown |
| `process.updateLagConfig` | `process:updateLagConfig` | `id`, `data` | raw_or_unknown |
| `process.updateMetricValue` | `process:updateMetricValue` | `id`, `data` | raw_or_unknown |
| `process.updateProductMetricValue` | `process:updateProductMetricValue` | `id`, `data` | raw_or_unknown |
| `process.updateRawMaterialCatalog` | `process:updateRawMaterialCatalog` | `id`, `data` | raw_or_unknown |
| `process.updateRawMaterialMetricValue` | `process:updateRawMaterialMetricValue` | `id`, `data` | raw_or_unknown |
| `process.updateStageResultValue` | `process:updateStageResultValue` | `id`, `data` | raw_or_unknown |
| `process.valueSanityCheck` | `process:valueSanityCheck` | `params` | raw_or_unknown |

### `prompt.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `prompt.activateVersion` | `prompt:activateVersion` | `templateCode`, `versionNo` | ipc_result |
| `prompt.canDeleteVersion` | `prompt:canDeleteVersion` | `templateCode`, `versionNo` | raw_or_unknown |
| `prompt.createVersion` | `prompt:createVersion` | `data` | raw_or_unknown |
| `prompt.deleteVersion` | `prompt:deleteVersion` | `templateCode`, `versionNo` | raw_or_unknown |
| `prompt.getActiveTemplate` | `prompt:getActiveTemplate` | `taskType`, `modelType?` | raw_or_unknown |
| `prompt.getProcessDomainBlock` | `prompt:getProcessDomainBlock` | — | ipc_result |
| `prompt.getTemplateDetail` | `prompt:getTemplateDetail` | `templateCode` | raw_or_unknown |
| `prompt.getUsageByTask` | `prompt:getUsageByTask` | `taskId` | raw_or_unknown |
| `prompt.getVersionDetail` | `prompt:getVersionDetail` | `templateCode`, `versionNo` | raw_or_unknown |
| `prompt.getVersionWinRates` | `prompt:getVersionWinRates` | `templateCode` | raw_or_unknown |
| `prompt.isSeedVersion` | `prompt:isSeedVersion` | `templateCode`, `versionNo` | raw_or_unknown |
| `prompt.listTemplates` | `prompt:listTemplates` | `params?` | raw_or_unknown |
| `prompt.listVersions` | `prompt:listVersions` | `templateCode` | raw_or_unknown |
| `prompt.renderPreview` | `prompt:renderPreview` | `templateCode`, `versionNo`, `taskType` | raw_or_unknown |
| `prompt.renderTemplate` | `prompt:renderTemplate` | `templateCode`, `versionNo`, `taskId`, `modelType?` | raw_or_unknown |
| `prompt.rollbackVersion` | `prompt:rollbackVersion` | `templateCode`, `targetVersionNo` | ipc_result |
| `prompt.setProcessDomainBlock` | `prompt:setProcessDomainBlock` | `processCode`, `text` | ipc_result |

### `prop.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `prop.deleteCorrelation` | `prop:deleteCorrelation` | `id`, `token?` | ipc_result |
| `prop.listCorrelations` | `prop:listCorrelations` | — | ipc_result |
| `prop.lookup` | `prop:lookup` | `fluid`, `T_C`, `P_MPa` | ipc_result |
| `prop.upsertCorrelation` | `prop:upsertCorrelation` | `params`, `token?` | ipc_result |

### `rag.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `rag.distillRule` | `rag:distillRule` | `corpusUuid`, `ruleText`, `category?` | ipc_result |
| `rag.rebuild` | `rag:rebuild` | — | ipc_result |
| `rag.retrieve` | `rag:retrieve` | `query`, `topK?` | ipc_result |
| `rag.status` | `rag:status` | — | ipc_result |

### `recommendation.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `recommendation.decide` | `recommendation:decide` | `params` | raw_or_unknown |
| `recommendation.decideBatch` | `recommendation:decideBatch` | `params` | ipc_result |
| `recommendation.getDetail` | `recommendation:getDetail` | `recommendationId` | raw_or_unknown |
| `recommendation.getFeedbacks` | `recommendation:getFeedbacks` | `taskId` | raw_or_unknown |
| `recommendation.listByTask` | `recommendation:listByTask` | `taskId` | raw_or_unknown |
| `recommendation.saveFeedback` | `recommendation:saveFeedback` | `params` | raw_or_unknown |

### `report.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `report.exportDoc` | `report:exportDoc` | `html`, `taskCode`, `lang?` | raw_or_unknown |
| `report.exportDocRegistered` | `report:exportDoc` | `html`, `taskCode`, `registration`, `lang?` | raw_or_unknown |
| `report.exportPdf` | `report:exportPdf` | `html`, `taskCode`, `lang?` | raw_or_unknown |
| `report.exportPdfRegistered` | `report:exportPdf` | `html`, `taskCode`, `registration`, `lang?` | raw_or_unknown |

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
| `rule.createConstraintRule` | `rule:createConstraintRule` | `data`, `capabilityToken?` | raw_or_unknown |
| `rule.createExpertExperience` | `rule:createExpertExperience` | `data`, `capabilityToken?` | raw_or_unknown |
| `rule.deleteCaseReview` | `rule:deleteCaseReview` | `caseId`, `capabilityToken?` | raw_or_unknown |
| `rule.deleteConstraintRule` | `rule:deleteConstraintRule` | `ruleId`, `capabilityToken?` | ipc_result |
| `rule.deleteExpertExperience` | `rule:deleteExpertExperience` | `expId`, `capabilityToken?` | ipc_result |
| `rule.deleteExpressionRule` | `rule:deleteExpressionRule` | `ruleId`, `capabilityToken?` | ipc_result |
| `rule.exportConstraintRules` | `rule:exportConstraintRules` | — | raw_or_unknown |
| `rule.getCaseReviewDetail` | `rule:getCaseReviewDetail` | `caseId` | raw_or_unknown |
| `rule.getConstraintRuleDetail` | `rule:getConstraintRuleDetail` | `ruleId` | raw_or_unknown |
| `rule.getExpertExperienceDetail` | `rule:getExpertExperienceDetail` | `expId` | raw_or_unknown |
| `rule.ignoreDraftRule` | `rule:ignoreDraftRule` | `ruleId` | ipc_result |
| `rule.importConstraintRules` | `rule:importConstraintRules` | — | raw_or_unknown |
| `rule.listCaseReviews` | `rule:listCaseReviews` | `params?` | raw_or_unknown |
| `rule.listConstraintRules` | `rule:listConstraintRules` | `params?` | raw_or_unknown |
| `rule.listExpertExperiences` | `rule:listExpertExperiences` | `params?` | raw_or_unknown |
| `rule.listExpressionRules` | `rule:listExpressionRules` | `processCode?` | ipc_result |
| `rule.markCaseAsGoldenTask` | `rule:markCaseAsGoldenTask` | `caseId` | raw_or_unknown |
| `rule.saveExpressionRule` | `rule:saveExpressionRule` | `input` | ipc_result |
| `rule.updateCaseReview` | `rule:updateCaseReview` | `caseId`, `data`, `capabilityToken?` | raw_or_unknown |
| `rule.updateConstraintRule` | `rule:updateConstraintRule` | `ruleId`, `data`, `capabilityToken?` | raw_or_unknown |
| `rule.updateExpertExperience` | `rule:updateExpertExperience` | `expId`, `data`, `capabilityToken?` | raw_or_unknown |

### `rulecheck.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `rulecheck.checkMLOutput` | `rule:checkMLOutput` | `taskId`, `mlPrediction` | raw_or_unknown |
| `rulecheck.checkRestored` | `rule:checkRestored` | `taskId`, `restoredResult` | raw_or_unknown |

### `sandbox.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `sandbox.enter` | `sandbox:enter` | `params` | ipc_result |
| `sandbox.exit` | `sandbox:exit` | `params`, `token?` | ipc_result |
| `sandbox.getStatus` | `sandbox:getStatus` | — | ipc_result |

### `scaleup.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `scaleup.archiveProject` | `scaleup:archiveProject` | `projectId`, `token?` | ipc_result |
| `scaleup.assessEcon` | `scaleup:assessEcon` | `params`, `token?` | ipc_result |
| `scaleup.assessRisk` | `scaleup:assessRisk` | `params`, `token?` | ipc_result |
| `scaleup.completeProject` | `scaleup:completeProject` | `projectId`, `token?` | ipc_result |
| `scaleup.createProject` | `scaleup:createProject` | `params`, `token?` | ipc_result |
| `scaleup.deleteProject` | `scaleup:deleteProject` | `projectId`, `token?` | ipc_result |
| `scaleup.diffTopology` | `scaleup:diffTopology` | `projectId`, `levelA`, `levelB` | ipc_result |
| `scaleup.exportFeasibilityReport` | `scaleup:exportFeasibilityReport` | `runId` | ipc_result |
| `scaleup.familySummary` | `scaleup:familySummary` | `projectId?` | ipc_result |
| `scaleup.getActualCandidates` | `scaleup:getActualCandidates` | `runId`, `taskId?` | ipc_result |
| `scaleup.getLevelCurrentValues` | `scaleup:getLevelCurrentValues` | `projectId`, `fromLevel`, `taskId?` | ipc_result |
| `scaleup.getProject` | `scaleup:getProject` | `projectId` | ipc_result |
| `scaleup.globalSensitivity` | `scaleup:globalSensitivity` | `params` | ipc_result |
| `scaleup.listBasisTasks` | `scaleup:listBasisTasks` | `projectId`, `fromLevel` | ipc_result |
| `scaleup.listFamilyTags` | `scaleup:listFamilyTags` | `projectId?` | ipc_result |
| `scaleup.listProjects` | `scaleup:listProjects` | — | ipc_result |
| `scaleup.listRuns` | `scaleup:listRuns` | `projectId` | ipc_result |
| `scaleup.mechanismDelete` | `mechanism:delete` | `id`, `token?` | ipc_result |
| `scaleup.mechanismList` | `mechanism:list` | `processCode?` | ipc_result |
| `scaleup.mechanismResetBuiltins` | `mechanism:resetBuiltins` | `token?` | ipc_result |
| `scaleup.mechanismSave` | `mechanism:save` | `params`, `token?` | ipc_result |
| `scaleup.projectSummary` | `scaleup:projectSummary` | `projectId` | ipc_result |
| `scaleup.recordActuals` | `scaleup:recordActuals` | `params`, `token?` | ipc_result |
| `scaleup.run` | `scaleup:run` | `params`, `token?` | ipc_result |
| `scaleup.setFamilyTag` | `scaleup:setFamilyTag` | `runId`, `tag`, `token?` | ipc_result |
| `scaleup.upsertLevel` | `scaleup:upsertLevel` | `params`, `token?` | ipc_result |

### `setting.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `setting.clearDatabase` | `setting:clearDatabase` | `p` | ipc_result |
| `setting.get` | `setting:get` | `key` | raw_or_unknown |
| `setting.getAll` | `setting:getAll` | — | raw_or_unknown |
| `setting.getSuperDevPasswordStatus` | `setting:getSuperDevPasswordStatus` | — | raw_or_unknown |
| `setting.selectDirectory` | `setting:selectDirectory` | — | raw_or_unknown |
| `setting.set` | `setting:set` | `key`, `value` | raw_or_unknown |
| `setting.setMultiple` | `setting:setMultiple` | `settings` | raw_or_unknown |
| `setting.setSuperDevPassword` | `setting:setSuperDevPassword` | `p` | ipc_result |

### `sop.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `sop.createRevision` | `sop:createRevision` | `id`, `token?` | ipc_result |
| `sop.generate` | `sop:generate` | `goldenTaskId`, `token?` | ipc_result |
| `sop.get` | `sop:get` | `id` | ipc_result |
| `sop.issue` | `sop:issue` | `id`, `token?` | ipc_result |
| `sop.list` | `sop:list` | `processCode?` | ipc_result |
| `sop.reportHtml` | `sop:reportHtml` | `id`, `lang?` | ipc_result |
| `sop.update` | `sop:update` | `params`, `token?` | ipc_result |

### `task.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `task.clone` | `task:clone` | `taskId`, `creatorName` | raw_or_unknown |
| `task.create` | `task:create` | `params` | raw_or_unknown |
| `task.delete` | `task:delete` | `taskId`, `capabilityToken` | raw_or_unknown |
| `task.deleteWithCascade` | `task:deleteWithCascade` | `taskId`, `capabilityToken` | raw_or_unknown |
| `task.getByCode` | `task:getByCode` | `taskCode` | raw_or_unknown |
| `task.getById` | `task:getById` | `taskId` | raw_or_unknown |
| `task.getDetail` | `task:getDetail` | `taskId` | raw_or_unknown |
| `task.list` | `task:list` | `params` | raw_or_unknown |
| `task.listArchived` | `task:listArchived` | `params?` | raw_or_unknown |
| `task.listSoftArchived` | `task:listSoftArchived` | `params?` | raw_or_unknown |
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
| `trace.addEdge` | `trace:addEdge` | `params`, `token?` | ipc_result |
| `trace.appendEvent` | `trace:appendEvent` | `params`, `token?` | ipc_result |
| `trace.deleteEdge` | `trace:deleteEdge` | `id`, `token?` | ipc_result |
| `trace.down` | `trace:down` | `kind`, `code` | ipc_result |
| `trace.impact` | `trace:impact` | `kind`, `code` | ipc_result |
| `trace.listEvents` | `trace:listEvents` | `taskId?` | ipc_result |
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

### `update.*`

| API | 通道 | 参数 | 返回契约 |
|---|---|---|---|
| `update.apply` | `update:apply` | `filePath`, `operatorName?` | raw_or_unknown |
| `update.getDisplayVersion` | `update:getDisplayVersion` | — | raw_or_unknown |
| `update.getVersion` | `update:getVersion` | — | raw_or_unknown |
| `update.listHistory` | `update:listHistory` | — | raw_or_unknown |
| `update.rollback` | `update:rollback` | `targetVersion?` | raw_or_unknown |
| `update.verify` | `update:verify` | `filePath` | raw_or_unknown |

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
| `/clear_data` | ml/server.py:493 |
| `/cluster_info` | ml/server.py:499 |
| `/dag_analysis` | ml/server.py:511 |
| `/discover_correlations` | ml/server.py:470 |
| `/drift_status` | ml/server.py:474 |
| `/export_template` | ml/server.py:430 |
| `/get_version_snapshot` | ml/server.py:482 |
| `/health` | ml/server.py:360 |
| `/ocr_extract` | ml/server.py:414 |
| `/parse_historian_xlsx` | ml/server.py:400 |
| `/parse_lab_xlsx` | ml/server.py:409 |
| `/predict` | ml/server.py:357 |
| `/prop_lookup` | ml/server.py:420 |
| `/rag/embed` | ml/server.py:561 |
| `/rag/rebuild` | ml/server.py:582 |
| `/rag/retrieve` | ml/server.py:571 |
| `/rag/status` | ml/server.py:615 |
| `/reverse_infer` | ml/server.py:451 |
| `/reverse_infer_cancel` | ml/server.py:462 |
| `/reverse_infer_status` | ml/server.py:458 |
| `/reverse_infer_submit` | ml/server.py:454 |
| `/set_schema` | ml/server.py:434 |
| `/similar_episodes` | ml/server.py:425 |
| `/suggest_sampling` | ml/server.py:466 |
| `/train` | ml/server.py:385 |
| `/train_from_excel` | ml/server.py:390 |
| `/train_status` | ml/server.py:496 |
| `/training_versions` | ml/server.py:479 |
| `/update_bbn` | ml/server.py:527 |
| `/validate_excel` | ml/server.py:395 |
