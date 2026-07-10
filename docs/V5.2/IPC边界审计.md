# IPC边界审计 · 2026-07-10

> 由 `node scripts/ipc-audit.js` 生成。写操作为通道名 + SQL/DB 调用的启发式识别，结论用于边界治理排序，不替代逐 handler 安全评审。

## 总览

- IPC 文件：37 个，handler：528 个。
- 写操作候选：213 个；其中 capability token 覆盖 70 个，admin gate 覆盖 46 个，license gate 覆盖 29 个，auth gate 覆盖 34 个。
- 调用 Service 的 handler：256 个；直接调用 Repository 的 handler：248 个；含 SQL 字面量的 handler：62 个。
- 写操作候选中未见 admin/capability/license 硬门的 handler：127 个；写操作候选且直接调用 Repository 的 handler：123 个。

## Handler 分布

| 文件 | 行数 | handler | 写候选 | cap | admin | auth | license | Service handler | Repo handler | SQL handler |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| src/main/ipc/audit.ts | 630 | 49 | 18 | 2 | 18 | 0 | 0 | 13 | 40 | 2 |
| src/main/ipc/graph.ts | 875 | 47 | 22 | 1 | 1 | 0 | 3 | 6 | 30 | 12 |
| src/main/ipc/ml.ts | 1677 | 46 | 10 | 1 | 1 | 4 | 3 | 31 | 14 | 13 |
| src/main/ipc/process.ts | 565 | 40 | 31 | 0 | 0 | 0 | 0 | 1 | 40 | 2 |
| src/main/ipc/econ.ts | 898 | 35 | 14 | 16 | 0 | 0 | 0 | 21 | 0 | 14 |
| src/main/ipc/phase8.ts | 663 | 34 | 9 | 0 | 0 | 16 | 0 | 16 | 22 | 0 |
| src/main/ipc/rule.ts | 343 | 32 | 16 | 3 | 0 | 0 | 0 | 9 | 25 | 1 |
| src/main/ipc/historian.ts | 446 | 31 | 11 | 0 | 0 | 0 | 0 | 27 | 5 | 1 |
| src/main/ipc/system.ts | 540 | 25 | 10 | 3 | 0 | 11 | 0 | 13 | 11 | 1 |
| src/main/ipc/model.ts | 258 | 22 | 8 | 3 | 7 | 3 | 2 | 15 | 8 | 0 |
| src/main/ipc/auth.ts | 273 | 21 | 7 | 0 | 7 | 0 | 0 | 4 | 11 | 0 |
| src/main/ipc/prompt.ts | 100 | 18 | 4 | 0 | 1 | 0 | 0 | 18 | 0 | 0 |
| src/main/ipc/task.ts | 266 | 17 | 9 | 2 | 0 | 0 | 0 | 2 | 17 | 0 |
| src/main/ipc/scaleup.ts | 264 | 13 | 4 | 6 | 0 | 0 | 13 | 13 | 0 | 0 |
| src/main/ipc/cycles.ts | 208 | 9 | 4 | 0 | 0 | 0 | 0 | 1 | 8 | 1 |
| src/main/ipc/lab-report.ts | 166 | 8 | 3 | 4 | 0 | 0 | 0 | 7 | 0 | 0 |
| src/main/ipc/doe.ts | 100 | 6 | 2 | 3 | 0 | 0 | 6 | 6 | 0 | 0 |
| src/main/ipc/hazop.ts | 79 | 6 | 3 | 3 | 0 | 0 | 0 | 6 | 0 | 0 |
| src/main/ipc/industry-pack.ts | 317 | 6 | 2 | 2 | 6 | 0 | 2 | 6 | 4 | 1 |
| src/main/ipc/moc.ts | 92 | 6 | 2 | 3 | 1 | 0 | 0 | 6 | 0 | 0 |
| src/main/ipc/sop.ts | 54 | 6 | 3 | 3 | 1 | 0 | 0 | 6 | 0 | 0 |
| src/main/ipc/trace.ts | 52 | 6 | 3 | 3 | 1 | 0 | 0 | 6 | 0 | 0 |
| src/main/ipc/collab.ts | 132 | 5 | 1 | 2 | 2 | 0 | 0 | 5 | 2 | 0 |
| src/main/ipc/dashboard.ts | 339 | 4 | 1 | 0 | 0 | 0 | 0 | 2 | 1 | 4 |
| src/main/ipc/events.ts | 140 | 4 | 3 | 3 | 0 | 0 | 0 | 0 | 4 | 2 |
| src/main/ipc/golden-batch.ts | 63 | 4 | 2 | 0 | 0 | 0 | 0 | 0 | 4 | 1 |
| src/main/ipc/property.ts | 112 | 4 | 2 | 2 | 0 | 0 | 0 | 4 | 0 | 0 |
| src/main/ipc/training.ts | 65 | 4 | 2 | 0 | 0 | 0 | 0 | 4 | 0 | 0 |
| src/main/ipc/unit.ts | 181 | 4 | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 4 |
| src/main/ipc/demo.ts | 45 | 3 | 1 | 0 | 0 | 0 | 0 | 3 | 0 | 0 |
| src/main/ipc/diag.ts | 28 | 3 | 1 | 0 | 0 | 0 | 0 | 3 | 0 | 0 |
| src/main/ipc/economics.ts | 98 | 3 | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 3 |
| src/main/ipc/sandbox.ts | 69 | 3 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| src/main/ipc/health.ts | 352 | 2 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| src/main/ipc/llm-extract.ts | 76 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | 0 |
| src/main/ipc/ocr.ts | 87 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | 0 |

## Capability / Token op

| op | 出现次数 |
| --- | ---: |
| econ.edit | 16 |
| graph.edit | 6 |
| scaleup.edit | 6 |
| historian.import | 4 |
| doe.edit | 3 |
| event.edit | 3 |
| hazop.edit | 3 |
| moc.edit | 3 |
| sop.edit | 3 |
| trace.edit | 3 |
| collab.import | 2 |
| pack.import | 2 |
| audit:deleteDesensitizationRule | 1 |
| backup:restore | 1 |
| cdp:export | 1 |
| desensitization:restore | 1 |
| graph.reset | 1 |
| ml:trainFromArchived | 1 |
| model:callExternalModel | 1 |
| model:enqueue | 1 |
| rule:confirmDraftRule | 1 |
| rule:deleteConstraintRule | 1 |
| rule:deleteExpertExperience | 1 |
| sandbox.wipe | 1 |
| setting.clearDatabase | 1 |
| setting.setSuperDevPassword | 1 |
| task:delete | 1 |
| task:deleteWithCascade | 1 |

## Service / Repository 直连

| 文件 | handler | Service import | Repository import |
| --- | ---: | --- | --- |
| src/main/ipc/audit.ts | 49 | ../../services/audit-pdf-service (auditPdfService)<br>../../services/desensitization-service (desensitizationService)<br>../../services/desensitization-pipeline (desensitizationPipeline)<br>../../services/prompt-rendering-service (promptRenderingService)<br>../../services/v2-protocol-adapter (V2SchemaValidationError, v2ProtocolAdapter)<br>../../services/compliance-report-service (complianceReportService)<br>../../services/task-context-builder (taskContextBuilder)<br>../../services/task-context-builder (taskContextBuilder) | ../../repositories/audit-repository (auditRepository)<br>../../repositories/task-repository (taskRepository)<br>../../repositories/process-repository (processRepository)<br>../../repositories/prompt-template-repository (promptTemplateRepository)<br>../../repositories/settings-repository (settingsRepository)<br>../../repositories/industrial-limits-repository (industrialLimitsRepository)<br>../../repositories/audit-repository (ar)<br>../../repositories/settings-repository (sr) |
| src/main/ipc/auth.ts | 21 | ../../services/license-service (licenseService) | ../../repositories/settings-repository (settingsRepository)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/user-repository (userRepository) |
| src/main/ipc/collab.ts | 5 | ../../services/collab-pack-service (CollabError, collabPackService, type CgxKind, type ImportResolutions) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/cycles.ts | 9 | ../../services/equipment-health (CYCLE_TYPES)<br>../../services/historian-import-service (historianImportService) | ../../repositories/cycle-repository (cycleRepository)<br>../../repositories/graph-repository (graphRepository)<br>../../repositories/audit-repository (auditRepository) |
| src/main/ipc/dashboard.ts | 4 | ../../services/ml-bridge-service (mlBridgeService)<br>../../services/doe-service (doeService) | ../../repositories/distillation-corpus-repository (distillationCorpusRepository) |
| src/main/ipc/demo.ts | 3 | ../../services/demo-data-service (demoDataService) |  |
| src/main/ipc/diag.ts | 3 | ../../services/diagnosis-service (diagnosisService) |  |
| src/main/ipc/doe.ts | 6 | ../../services/license-service (licenseService)<br>../../services/doe-service (doeService) |  |
| src/main/ipc/econ.ts | 35 | ../../services/economic-calc-service (economicCalcService)<br>../../services/econ-optimizer-service (EconOptimizeOptions, econOptimizerService)<br>../../services/whatif-service (whatIfService)<br>../../services/material-substitution-service (materialSubstitutionService)<br>../../services/carbon-accounting-service (carbonAccountingService)<br>../../services/equipment-loss-service (equipmentLossService)<br>../../services/field-economics-derivation-service (fieldEconomicsDerivationService) |  |
| src/main/ipc/events.ts | 4 |  | ../../repositories/event-repository (eventRepository) |
| src/main/ipc/golden-batch.ts | 4 |  | ../../repositories/golden-batch-repository (goldenBatchRepository) |
| src/main/ipc/graph.ts | 47 | ../../services/license-service (_ls)<br>../../services/license-service (_ls)<br>../../services/license-service (_ls)<br>../../services/dxf-parser (parseDxf)<br>../../services/graph-rag-service (graphRagService)<br>../../services/graph-rag-service (graphRagService)<br>../../services/license-service (ls)<br>../../services/archive-maintenance-service (ams)<br>../../services/graph-rag-service (graphRagService) | ../../repositories/graph-repository (graphRepository)<br>../../repositories/graph-repository (AddEdgeParams, AddNodeParams, UpdateEdgeParams, UpdateNodeParams, UpsertEquipmentClassParams)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/settings-repository (sr)<br>../../repositories/settings-repository (sr)<br>../../repositories/audit-repository (ar) |
| src/main/ipc/hazop.ts | 6 | ../../services/hazop-service (hazopService) |  |
| src/main/ipc/health.ts | 2 |  | ../../repositories/settings-repository (settingsRepository) |
| src/main/ipc/historian.ts | 31 | ../../services/historian-import-service (historianImportService)<br>../../services/historian-import-service (ImportOptions, SteadyWindowOptions) | ../../repositories/task-repository (taskRepository)<br>../../repositories/audit-repository (auditRepository) |
| src/main/ipc/industry-pack.ts | 6 | ../../services/license-service (licenseService)<br>../../services/industry-pack-service (cloneWithProcessPrefix, exportDemoPack, exportPack, importPack, parsePackFile, processExists, serializePack, type ConflictStrategy, type IndustryPack, type PackPayload) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/lab-report.ts | 8 | ../../services/lab-report-service (labReportService)<br>../../services/lab-report-service (LabAnchorConfig, LabFieldMapping) |  |
| src/main/ipc/llm-extract.ts | 1 | ../../services/llm-extract-service (extractFromText) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/ml.ts | 46 | ../../services/ml-bridge-service (mlBridgeService)<br>../../services/license-service (licenseService)<br>../bootstrap (getMlBundlePath, getMlRunMode, getMlStatus, resetMlRestartCount, resolvePythonExe, setMlBuildInProgress, setMlUserStopped, startMlService, stopMlService)<br>../../services/task-context-builder (taskContextBuilder)<br>../../services/bias-correction-service (biasCorrectionService) | ../../repositories/task-repository (taskRepository)<br>../../repositories/cycle-repository (cycleRepository)<br>../../repositories/recommendation-repository (recommendationRepository)<br>../../repositories/process-repository (processRepository)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/settings-repository (settingsRepository)<br>../../repositories/local-knowledge-repository (localKnowledgeRepository) |
| src/main/ipc/moc.ts | 6 | ../../services/moc-service (mocService) |  |
| src/main/ipc/model.ts | 22 | ../../services/external-model-call-service (externalModelCallService)<br>../../services/model-config-service (modelConfigService)<br>../../services/cdp-export-service (cdpExportService)<br>../../services/license-service (licenseService) | ../../repositories/task-repository (taskRepository)<br>../../repositories/settings-repository (settingsRepository)<br>../../repositories/audit-repository (auditRepository) |
| src/main/ipc/ocr.ts | 1 | ../../services/ml-bridge-service (mlBridgeService)<br>../../services/ocr-match-service (matchOcrBlocks) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/phase8.ts | 34 | ../../services/ai-orchestrator-service (aiOrchestratorService)<br>../../services/ai-orchestrator-service (aiOrchestratorService)<br>../../services/ai-orchestrator-service (aiOrchestratorService)<br>../../services/local-report-service (localReportService)<br>../../services/model-config-service (modelConfigService)<br>../../services/dpo-judge-service (dpoJudgeService)<br>../../services/dpo-judge-service (dpoJudgeService)<br>../../services/ai-orchestrator-service (aiOrchestratorService)<br>../../services/model-config-service (mcs)<br>../../services/ai-orchestrator-service (orch)<br>../../services/rule-distillation-service (ruleDistillationService)<br>../../services/rule-distillation-service (ruleDistillationService)<br>../../services/rule-distillation-service (ruleDistillationService)<br>../../services/rule-distillation-service (ruleDistillationService)<br>../../services/few-shot-bank-service (fewShotBankService)<br>../../services/few-shot-bank-service (fewShotBankService)<br>../../services/local-model-health-service (localModelHealthService)<br>../../services/local-model-health-service (localModelHealthService) | ../../repositories/routing-policy-repository (routingPolicyRepository)<br>../../repositories/local-knowledge-repository (localKnowledgeRepository)<br>../../repositories/outbound-security-repository (outboundSecurityRepository)<br>../../repositories/distillation-corpus-repository (distillationCorpusRepository)<br>../../repositories/ai-inference-lineage-repository (aiInferenceLineageRepository)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/local-knowledge-repository (CreateLocalDocParams, LocalDocType)<br>../../repositories/distillation-corpus-repository (CorpusFilter)<br>../../repositories/process-repository (pr)<br>../../repositories/task-repository (tr)<br>../../repositories/routing-policy-repository (rpr) |
| src/main/ipc/process.ts | 40 | ../../services/prop-correlation-service (propLookupFromCorrelationsOnly)<br>../../services/ml-bridge-service (mlBridgeService) | ../../repositories/process-repository (processRepository)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/settings-repository (settingsRepository)<br>../../repositories/graph-repository (graphRepository) |
| src/main/ipc/prompt.ts | 18 | ../../services/prompt-management-service (promptManagementService) |  |
| src/main/ipc/property.ts | 4 | ../../services/prop-correlation-service (UpsertCorrelationParams, deleteCorrelation, listCorrelations, propLookupFromCorrelationsOnly, upsertCorrelation)<br>../../services/ml-bridge-service (mlBridgeService) |  |
| src/main/ipc/rule.ts | 32 | ../../services/ml-bridge-service (mlBridgeService)<br>../../services/rule-engine-service (ruleEngineService)<br>../../services/closed-loop-service (closedLoopService)<br>../../services/bias-correction-service (biasCorrectionService) | ../../repositories/rule-repository (ruleRepository)<br>../../repositories/recommendation-repository (recommendationRepository)<br>../../repositories/audit-repository (auditRepository) |
| src/main/ipc/scaleup.ts | 13 | ../../services/license-service (licenseService)<br>../../services/scaleup-service (scaleupService) |  |
| src/main/ipc/sop.ts | 6 | ../../services/sop-service (sopService) |  |
| src/main/ipc/system.ts | 25 | ../../services/backup-service (backupService)<br>../../services/archive-maintenance-service (archiveMaintenanceService)<br>../../services/offline-update-service (offlineUpdateService)<br>../../services/ml-bridge-service (mlBridgeService) | ../../repositories/settings-repository (settingsRepository)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/task-repository (taskRepository)<br>../../repositories/process-repository (processRepository)<br>../../repositories/graph-repository (graphRepository) |
| src/main/ipc/task.ts | 17 | ../../services/task-state-machine (taskStateMachine) | ../../repositories/task-repository (taskRepository)<br>../../repositories/cycle-repository (cycleRepository)<br>../../repositories/process-repository (processRepository)<br>../../repositories/recommendation-repository (recommendationRepository)<br>../../repositories/audit-repository (auditRepository) |
| src/main/ipc/trace.ts | 6 | ../../services/batch-trace-service (batchTraceService) |  |
| src/main/ipc/training.ts | 4 | ../../services/training-service (trainingService) |  |

## 写操作候选但未见硬门

> 硬门仅统计 admin/capability/license；auth/角色过滤未计入本列。该表是 I3 的优先复核入口，并不等同于漏洞。

| 文件 | channel | auth | role | Repo | Service |
| --- | --- | --- | --- | --- | --- |
| src/main/ipc/audit.ts:264 | desensitization:confirmOutboundFields |  |  |  | desensitizationService |
| src/main/ipc/auth.ts:68 | auth:createInitialAdmin |  |  | settingsRepository, userRepository |  |
| src/main/ipc/cycles.ts:91 | cycle:start |  |  | auditRepository, cycleRepository, graphRepository |  |
| src/main/ipc/cycles.ts:140 | cycle:update |  |  | cycleRepository |  |
| src/main/ipc/cycles.ts:157 | cycle:delete |  |  | auditRepository, cycleRepository |  |
| src/main/ipc/cycles.ts:181 | cycle:resetHealthBaseline |  |  | auditRepository, graphRepository |  |
| src/main/ipc/dashboard.ts:314 | attention:setAck |  | Y |  |  |
| src/main/ipc/demo.ts:38 | demo:clear |  |  |  | demoDataService |
| src/main/ipc/diag.ts:15 | diag:run |  |  |  | diagnosisService |
| src/main/ipc/econ.ts:604 | econ:whatif |  |  |  | whatIfService |
| src/main/ipc/golden-batch.ts:33 | goldenBatch:pin |  |  | goldenBatchRepository |  |
| src/main/ipc/golden-batch.ts:54 | goldenBatch:unpin |  |  | goldenBatchRepository |  |
| src/main/ipc/graph.ts:40 | graph:addNode |  |  | auditRepository, graphRepository |  |
| src/main/ipc/graph.ts:73 | graph:updateNode |  |  | graphRepository |  |
| src/main/ipc/graph.ts:91 | graph:deleteNode |  |  | auditRepository, graphRepository |  |
| src/main/ipc/graph.ts:116 | graph:addEdge |  |  | auditRepository, graphRepository |  |
| src/main/ipc/graph.ts:169 | graph:updateEdge |  |  | graphRepository |  |
| src/main/ipc/graph.ts:201 | graph:deleteEdge |  |  | auditRepository, graphRepository |  |
| src/main/ipc/graph.ts:262 | graph:upsertAreaDef |  |  |  |  |
| src/main/ipc/graph.ts:280 | graph:deleteAreaDef |  |  |  |  |
| src/main/ipc/graph.ts:301 | graph:upsertStageDef |  |  |  |  |
| src/main/ipc/graph.ts:319 | graph:deleteStageDef |  |  |  |  |
| src/main/ipc/graph.ts:342 | graph:upsertProductDef |  |  |  |  |
| src/main/ipc/graph.ts:363 | graph:deleteProductDef |  |  |  |  |
| src/main/ipc/graph.ts:385 | graph:upsertProductMetric |  |  |  |  |
| src/main/ipc/graph.ts:404 | graph:deleteProductMetric |  |  |  |  |
| src/main/ipc/graph.ts:504 | blueprint:commitDxfImport |  |  | auditRepository, graphRepository |  |
| src/main/ipc/graph.ts:721 | dict:upsertField |  |  | graphRepository |  |
| src/main/ipc/graph.ts:756 | dict:deleteField |  |  | graphRepository |  |
| src/main/ipc/graph.ts:781 | graph:bindMetric |  |  | graphRepository |  |
| src/main/ipc/graph.ts:807 | graph:unbindMetric |  |  | graphRepository |  |
| src/main/ipc/graph.ts:849 | graph:upsertEquipmentClass |  |  | graphRepository |  |
| src/main/ipc/graph.ts:863 | graph:deleteEquipmentClass |  |  | graphRepository |  |
| src/main/ipc/health.ts:330 | health:runCheck |  |  |  |  |
| src/main/ipc/historian.ts:69 | historian:importFile |  |  | auditRepository | historianImportService |
| src/main/ipc/historian.ts:142 | historian:deleteBatch |  |  | auditRepository | historianImportService |
| src/main/ipc/historian.ts:180 | historian:upsertMapping |  |  |  | historianImportService |
| src/main/ipc/historian.ts:193 | historian:deleteMapping |  |  |  | historianImportService |
| src/main/ipc/historian.ts:206 | historian:importMappingsCsv |  |  |  | historianImportService |
| src/main/ipc/historian.ts:245 | historian:saveMappingTemplate |  |  |  | historianImportService |
| src/main/ipc/historian.ts:255 | historian:deleteMappingTemplate |  |  |  | historianImportService |
| src/main/ipc/historian.ts:291 | historian:confirmWindows |  | Y | auditRepository | historianImportService |
| src/main/ipc/historian.ts:314 | historian:rejectWindow |  |  |  | historianImportService |
| src/main/ipc/historian.ts:371 | historian:createViolationTask |  | Y | taskRepository |  |
| src/main/ipc/historian.ts:408 | historian:commitLabelPairing |  |  | auditRepository | historianImportService |
| src/main/ipc/lab-report.ts:100 | labReport:applyAndPreview |  |  |  | labReportService |
| src/main/ipc/ml.ts:345 | ml:updateBbn |  |  |  | mlBridgeService |
| src/main/ipc/ml.ts:390 | ml:trainSentinelCheck |  |  |  |  |
| src/main/ipc/ml.ts:630 | ml:trainFromExcel |  |  |  | mlBridgeService |
| src/main/ipc/ml.ts:655 | ml:stop |  |  |  | setMlUserStopped, stopMlService |
| src/main/ipc/ml.ts:757 | ml:clearData |  |  |  | mlBridgeService |
| src/main/ipc/ml.ts:761 | ml:trainStatus |  |  |  | mlBridgeService |
| src/main/ipc/ml.ts:765 | ml:setSchema |  |  |  | mlBridgeService |
| src/main/ipc/ml.ts:1667 | ml:clearBiasState |  |  |  | biasCorrectionService |
| src/main/ipc/model.ts:196 | cdp:import | Y |  |  | cdpExportService |
| src/main/ipc/phase8.ts:43 | routing:setConfig | Y |  | auditRepository, routingPolicyRepository |  |
| src/main/ipc/phase8.ts:97 | outbound:approve | Y |  | auditRepository, outboundSecurityRepository |  |
| src/main/ipc/phase8.ts:121 | outbound:reject | Y |  | auditRepository, outboundSecurityRepository |  |
| src/main/ipc/phase8.ts:223 | corpus:updatePreference | Y |  | auditRepository, distillationCorpusRepository |  |
| src/main/ipc/phase8.ts:287 | knowledge:addDoc | Y |  | auditRepository, localKnowledgeRepository |  |
| src/main/ipc/phase8.ts:308 | knowledge:deleteDoc | Y |  | auditRepository, localKnowledgeRepository |  |
| src/main/ipc/phase8.ts:423 | orchestrator:applyDecision | Y |  | auditRepository | aiOrchestratorService |
| src/main/ipc/phase8.ts:453 | localReport:generate | Y |  |  | localReportService, modelConfigService |
| src/main/ipc/phase8.ts:650 | local:clearHealthCache |  |  |  | localModelHealthService |
| src/main/ipc/process.ts:22 | process:saveRawMaterial |  |  | processRepository |  |
| src/main/ipc/process.ts:27 | process:saveRawMaterialMetrics |  |  | processRepository |  |
| src/main/ipc/process.ts:33 | process:saveDeviceAreas |  |  | processRepository |  |
| src/main/ipc/process.ts:39 | process:saveProcessStages |  |  | processRepository |  |
| src/main/ipc/process.ts:45 | process:saveProcessUnits |  |  | processRepository |  |
| src/main/ipc/process.ts:51 | process:saveMetricValues |  |  | processRepository |  |
| src/main/ipc/process.ts:61 | process:saveStageResultValues |  |  | processRepository |  |
| src/main/ipc/process.ts:67 | process:saveProductResultValues |  |  | processRepository |  |
| src/main/ipc/process.ts:74 | process:saveTaskDataAtomic |  |  | processRepository |  |
| src/main/ipc/process.ts:124 | process:saveEvent |  |  | processRepository |  |
| src/main/ipc/process.ts:134 | process:deleteEvent |  |  | processRepository |  |
| src/main/ipc/process.ts:140 | process:saveDataQualityFlag |  |  | processRepository |  |
| src/main/ipc/process.ts:154 | process:saveLagConfig |  |  | processRepository |  |
| src/main/ipc/process.ts:158 | process:updateLagConfig |  |  | processRepository |  |
| src/main/ipc/process.ts:163 | process:deleteLagConfig |  |  | processRepository |  |
| src/main/ipc/process.ts:173 | process:deleteRawMaterialMetricValue |  |  | processRepository |  |

> 仅展示前 80 条，完整清单见 `docs/V5.2/metrics/ipc-audit-2026-07-10.json`。

## 写操作候选且直接调用 Repository

> 这些 handler 最容易形成“IPC 承载业务/持久化细节”的胖边界。优先判断是否只是薄读写转发；若包含组合逻辑、跨表事务、领域规则，应下沉到 service/read-model。

| 文件 | channel | Repository | token op | 硬门 |
| --- | --- | --- | --- | --- |
| src/main/ipc/audit.ts:81 | audit:createDesensitizationRule | auditRepository |  | admin |
| src/main/ipc/audit.ts:94 | audit:updateDesensitizationRule | auditRepository |  | admin |
| src/main/ipc/audit.ts:101 | audit:deleteDesensitizationRule | auditRepository | audit:deleteDesensitizationRule | cap |
| src/main/ipc/audit.ts:111 | audit:upsertRuleForField | auditRepository |  | admin |
| src/main/ipc/audit.ts:121 | audit:createStrategyTemplate | auditRepository |  | admin |
| src/main/ipc/audit.ts:126 | audit:updateStrategyTemplate | auditRepository |  | admin |
| src/main/ipc/audit.ts:136 | audit:activateTemplateForTaskType | auditRepository |  | admin |
| src/main/ipc/audit.ts:187 | audit:setDpBudgetLimit | settingsRepository |  | admin |
| src/main/ipc/audit.ts:195 | audit:resetDpBudgetToday | settingsRepository |  | admin |
| src/main/ipc/audit.ts:273 | desensitization:restore | auditRepository | desensitization:restore | cap |
| src/main/ipc/audit.ts:331 | field:setClassification | auditRepository |  | admin |
| src/main/ipc/audit.ts:363 | field:markEconomicConfidential | auditRepository |  | admin |
| src/main/ipc/audit.ts:380 | field:deleteClassification | auditRepository |  | admin |
| src/main/ipc/audit.ts:479 | field:importSafetyCsv | auditRepository, industrialLimitsRepository |  | admin |
| src/main/ipc/audit.ts:555 | industrialLimits:upsert | auditRepository, industrialLimitsRepository |  | admin |
| src/main/ipc/audit.ts:591 | industrialLimits:delete | auditRepository, industrialLimitsRepository |  | admin |
| src/main/ipc/audit.ts:611 | industrialLimits:setEnabled | auditRepository, industrialLimitsRepository |  | admin |
| src/main/ipc/auth.ts:68 | auth:createInitialAdmin | settingsRepository, userRepository |  |  |
| src/main/ipc/auth.ts:138 | auth:createUser | userRepository |  | admin |
| src/main/ipc/auth.ts:148 | auth:updateUser | userRepository |  | admin |
| src/main/ipc/auth.ts:160 | auth:resetPassword | userRepository |  | admin |
| src/main/ipc/auth.ts:169 | auth:setUserActive | userRepository |  | admin |
| src/main/ipc/collab.ts:105 | collab:commitImport | auditRepository | collab.import | admin, cap |
| src/main/ipc/cycles.ts:91 | cycle:start | auditRepository, cycleRepository, graphRepository |  |  |
| src/main/ipc/cycles.ts:140 | cycle:update | cycleRepository |  |  |
| src/main/ipc/cycles.ts:157 | cycle:delete | auditRepository, cycleRepository |  |  |
| src/main/ipc/cycles.ts:181 | cycle:resetHealthBaseline | auditRepository, graphRepository |  |  |
| src/main/ipc/events.ts:49 | event:create | eventRepository | event.edit | cap |
| src/main/ipc/events.ts:80 | event:update | eventRepository | event.edit | cap |
| src/main/ipc/events.ts:112 | event:delete | eventRepository | event.edit | cap |
| src/main/ipc/golden-batch.ts:33 | goldenBatch:pin | goldenBatchRepository |  |  |
| src/main/ipc/golden-batch.ts:54 | goldenBatch:unpin | goldenBatchRepository |  |  |
| src/main/ipc/graph.ts:40 | graph:addNode | auditRepository, graphRepository |  |  |
| src/main/ipc/graph.ts:73 | graph:updateNode | graphRepository |  |  |
| src/main/ipc/graph.ts:91 | graph:deleteNode | auditRepository, graphRepository |  |  |
| src/main/ipc/graph.ts:116 | graph:addEdge | auditRepository, graphRepository |  |  |
| src/main/ipc/graph.ts:169 | graph:updateEdge | graphRepository |  |  |
| src/main/ipc/graph.ts:201 | graph:deleteEdge | auditRepository, graphRepository |  |  |
| src/main/ipc/graph.ts:504 | blueprint:commitDxfImport | auditRepository, graphRepository |  |  |
| src/main/ipc/graph.ts:675 | graph:resetToBuiltin | auditRepository | graph.reset | admin, cap |
| src/main/ipc/graph.ts:721 | dict:upsertField | graphRepository |  |  |
| src/main/ipc/graph.ts:756 | dict:deleteField | graphRepository |  |  |
| src/main/ipc/graph.ts:781 | graph:bindMetric | graphRepository |  |  |
| src/main/ipc/graph.ts:807 | graph:unbindMetric | graphRepository |  |  |
| src/main/ipc/graph.ts:849 | graph:upsertEquipmentClass | graphRepository |  |  |
| src/main/ipc/graph.ts:863 | graph:deleteEquipmentClass | graphRepository |  |  |
| src/main/ipc/historian.ts:69 | historian:importFile | auditRepository |  |  |
| src/main/ipc/historian.ts:142 | historian:deleteBatch | auditRepository |  |  |
| src/main/ipc/historian.ts:291 | historian:confirmWindows | auditRepository |  |  |
| src/main/ipc/historian.ts:371 | historian:createViolationTask | taskRepository |  |  |
| src/main/ipc/historian.ts:408 | historian:commitLabelPairing | auditRepository |  |  |
| src/main/ipc/industry-pack.ts:201 | pack:import | auditRepository | pack.import | admin, cap, license |
| src/main/ipc/industry-pack.ts:271 | pack:importBundled | auditRepository | pack.import | admin, cap, license |
| src/main/ipc/ml.ts:426 | ml:trainFromArchived | auditRepository, cycleRepository, recommendationRepository, taskRepository | ml:trainFromArchived | cap, license |
| src/main/ipc/ml.ts:1100 | ml:setPythonPath | settingsRepository |  | admin |
| src/main/ipc/model.ts:136 | model:upsertConfig | settingsRepository |  | admin |
| src/main/ipc/model.ts:142 | model:deleteConfig | settingsRepository |  | admin |
| src/main/ipc/phase8.ts:43 | routing:setConfig | auditRepository, routingPolicyRepository |  |  |
| src/main/ipc/phase8.ts:97 | outbound:approve | auditRepository, outboundSecurityRepository |  |  |
| src/main/ipc/phase8.ts:121 | outbound:reject | auditRepository, outboundSecurityRepository |  |  |
| src/main/ipc/phase8.ts:223 | corpus:updatePreference | auditRepository, distillationCorpusRepository |  |  |
| src/main/ipc/phase8.ts:287 | knowledge:addDoc | auditRepository, localKnowledgeRepository |  |  |
| src/main/ipc/phase8.ts:308 | knowledge:deleteDoc | auditRepository, localKnowledgeRepository |  |  |
| src/main/ipc/phase8.ts:423 | orchestrator:applyDecision | auditRepository |  |  |
| src/main/ipc/process.ts:22 | process:saveRawMaterial | processRepository |  |  |
| src/main/ipc/process.ts:27 | process:saveRawMaterialMetrics | processRepository |  |  |
| src/main/ipc/process.ts:33 | process:saveDeviceAreas | processRepository |  |  |
| src/main/ipc/process.ts:39 | process:saveProcessStages | processRepository |  |  |
| src/main/ipc/process.ts:45 | process:saveProcessUnits | processRepository |  |  |
| src/main/ipc/process.ts:51 | process:saveMetricValues | processRepository |  |  |
| src/main/ipc/process.ts:61 | process:saveStageResultValues | processRepository |  |  |
| src/main/ipc/process.ts:67 | process:saveProductResultValues | processRepository |  |  |
| src/main/ipc/process.ts:74 | process:saveTaskDataAtomic | processRepository |  |  |
| src/main/ipc/process.ts:124 | process:saveEvent | processRepository |  |  |
| src/main/ipc/process.ts:134 | process:deleteEvent | processRepository |  |  |
| src/main/ipc/process.ts:140 | process:saveDataQualityFlag | processRepository |  |  |
| src/main/ipc/process.ts:154 | process:saveLagConfig | processRepository |  |  |
| src/main/ipc/process.ts:158 | process:updateLagConfig | processRepository |  |  |
| src/main/ipc/process.ts:163 | process:deleteLagConfig | processRepository |  |  |
| src/main/ipc/process.ts:173 | process:deleteRawMaterialMetricValue | processRepository |  |  |

> 仅展示前 80 条，完整清单见 `docs/V5.2/metrics/ipc-audit-2026-07-10.json`。

## IPC 分层纪律

1. IPC handler 只保留四类职责：参数解析与类型规整、认证/管理员/license/capability 硬门、调用单一 service/read-model、把异常映射为 `ipcOk/ipcErr`。
2. 新增或改动写 IPC 时，先判断是否影响业务状态、模型训练、外发、导入、清库、许可证、图谱/字典/经济系数等高风险资源；命中则必须注册或复用 `ipc-capabilities.ts` 的 op，并在 handler 内消费/验证 token。
3. IPC 不承载跨表事务、字段派生、规则决策、报告/上下文组装、许可证业务解释；这些逻辑下沉到 `src/services/**` 或专门 read-model。
4. Repository 直连在 IPC 中只允许作为过渡性薄查询或极小 CRUD；一旦 handler 同时出现参数分支、SQL 字面量、多 repository 调用、循环处理、状态机推进，应列入 I2/B3 后续拆分。
5. UI 显隐、按钮禁用、前端 token 缓存不是安全边界；硬边界必须在 IPC/service 侧可复核。
6. 审计脚本输出是启发式排序。对 `writeWithoutHardGate` 里的批量导入、生成、删除、清空、训练、恢复类通道，I3 需要逐项确认是否已有等价 admin/auth/role/license 约束或补 capability。

## 后续建议

- I2 首刀建议从 `src/main/ipc/prompt.ts` 入手：handler 18 个、Repo handler 0 个、范围比 audit.ts 小，适合先沉淀 IPC→service 的改造模板。
- `src/main/ipc/audit.ts` handler 49 个，是后续收益更高的第二刀；建议先拆删除/restore 这类写路径，再拆只读列表聚合。
- 当前第一条写 + Repo 直连候选是 `src/main/ipc/audit.ts:81` / `audit:createDesensitizationRule`，可作为人工校验脚本误判率的样本。
- 完整机器可读明细：`docs/V5.2/metrics/ipc-audit-2026-07-10.json`。
