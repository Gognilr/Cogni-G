# IPC边界审计 · 2026-09-29

> 由 `node scripts/ipc-audit.js` 生成。写操作为通道名 + SQL/DB 调用的启发式识别，结论用于边界治理排序，不替代逐 handler 安全评审。

## 总览

- IPC 文件：70 个，handler：737 个。
- 写操作候选：265 个；其中 capability token 覆盖 105 个，admin gate 覆盖 84 个，license gate 覆盖 39 个，auth gate 覆盖 99 个。
- 调用 Service 的 handler：454 个；直接调用 Repository 的 handler：258 个；含 SQL 字面量的 handler：85 个。
- 写操作候选中未见 admin/capability/license 硬门的 handler：151 个；写操作候选且直接调用 Repository 的 handler：125 个。

## Handler 分布

| 文件 | 行数 | handler | 写候选 | cap | admin | auth | license | Service handler | Repo handler | SQL handler |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| src/main/ipc/audit.ts | 804 | 50 | 18 | 5 | 18 | 0 | 0 | 16 | 40 | 9 |
| src/main/ipc/econ.ts | 1121 | 47 | 18 | 22 | 1 | 0 | 0 | 33 | 0 | 16 |
| src/main/ipc/graph.ts | 1089 | 42 | 12 | 1 | 2 | 2 | 3 | 23 | 26 | 1 |
| src/main/ipc/process.ts | 605 | 40 | 30 | 0 | 0 | 0 | 0 | 3 | 38 | 2 |
| src/main/ipc/rule.ts | 767 | 40 | 19 | 1 | 4 | 1 | 0 | 22 | 22 | 3 |
| src/main/ipc/ml.ts | 1924 | 38 | 6 | 1 | 1 | 5 | 3 | 26 | 15 | 13 |
| src/main/ipc/scaleup.ts | 651 | 33 | 13 | 11 | 0 | 5 | 29 | 33 | 0 | 1 |
| src/main/ipc/phase8.ts | 672 | 32 | 7 | 1 | 1 | 14 | 0 | 16 | 20 | 0 |
| src/main/ipc/historian.ts | 567 | 30 | 11 | 0 | 0 | 0 | 0 | 28 | 5 | 2 |
| src/main/ipc/model.ts | 359 | 25 | 8 | 4 | 8 | 6 | 2 | 16 | 11 | 0 |
| src/main/ipc/auth.ts | 568 | 22 | 7 | 0 | 7 | 0 | 0 | 4 | 13 | 0 |
| src/main/ipc/task.ts | 781 | 22 | 11 | 2 | 0 | 1 | 0 | 6 | 18 | 2 |
| src/main/ipc/prompt.ts | 125 | 18 | 4 | 2 | 1 | 3 | 0 | 18 | 0 | 0 |
| src/main/ipc/system.ts | 734 | 18 | 7 | 6 | 4 | 8 | 0 | 12 | 7 | 2 |
| src/main/ipc/settings-control.ts | 183 | 17 | 9 | 0 | 0 | 9 | 0 | 17 | 0 | 0 |
| src/main/ipc/graph-catalog.ts | 230 | 15 | 10 | 0 | 0 | 0 | 0 | 0 | 3 | 12 |
| src/main/ipc/cycles.ts | 265 | 11 | 5 | 0 | 0 | 0 | 0 | 2 | 10 | 1 |
| src/main/ipc/model-registry.ts | 114 | 11 | 4 | 0 | 0 | 0 | 0 | 11 | 0 | 0 |
| src/main/ipc/source-profile.ts | 341 | 11 | 5 | 7 | 3 | 2 | 0 | 2 | 1 | 0 |
| src/main/ipc/ml-training.ts | 247 | 10 | 4 | 0 | 0 | 0 | 0 | 9 | 0 | 2 |
| src/main/ipc/mapping-exception.ts | 226 | 9 | 3 | 0 | 1 | 5 | 0 | 0 | 0 | 0 |
| src/main/ipc/trace.ts | 103 | 9 | 3 | 4 | 1 | 0 | 0 | 9 | 0 | 1 |
| src/main/ipc/lab-report.ts | 195 | 8 | 3 | 4 | 0 | 0 | 0 | 7 | 2 | 0 |
| src/main/ipc/access-scope.ts | 315 | 7 | 2 | 0 | 7 | 0 | 0 | 3 | 4 | 1 |
| src/main/ipc/model-qualification.ts | 142 | 7 | 0 | 2 | 0 | 0 | 0 | 7 | 0 | 0 |
| src/main/ipc/provenance.ts | 194 | 7 | 3 | 3 | 0 | 7 | 0 | 7 | 0 | 0 |
| src/main/ipc/sop.ts | 80 | 7 | 4 | 4 | 1 | 0 | 0 | 7 | 0 | 0 |
| src/main/ipc/batch-lineage.ts | 163 | 6 | 2 | 0 | 0 | 0 | 0 | 6 | 3 | 1 |
| src/main/ipc/data-quality.ts | 199 | 6 | 1 | 2 | 2 | 4 | 0 | 6 | 1 | 0 |
| src/main/ipc/industry-pack.ts | 318 | 6 | 2 | 2 | 4 | 2 | 2 | 6 | 4 | 1 |
| src/main/ipc/measurement.ts | 210 | 6 | 1 | 2 | 4 | 0 | 0 | 6 | 1 | 1 |
| src/main/ipc/pipeline.ts | 193 | 6 | 1 | 0 | 0 | 6 | 0 | 6 | 0 | 1 |
| src/main/ipc/prediction-observation.ts | 55 | 6 | 2 | 0 | 1 | 3 | 0 | 6 | 0 | 0 |
| src/main/ipc/reconciliation.ts | 147 | 6 | 3 | 2 | 0 | 0 | 0 | 6 | 0 | 0 |
| src/main/ipc/batch-assembly.ts | 199 | 5 | 3 | 0 | 0 | 0 | 0 | 5 | 0 | 0 |
| src/main/ipc/collab.ts | 132 | 5 | 1 | 2 | 2 | 0 | 0 | 5 | 2 | 0 |
| src/main/ipc/dashboard.ts | 333 | 5 | 1 | 0 | 0 | 0 | 0 | 3 | 0 | 3 |
| src/main/ipc/mapping-revision.ts | 180 | 5 | 0 | 0 | 4 | 0 | 0 | 0 | 0 | 0 |
| src/main/ipc/data-location.ts | 178 | 4 | 1 | 0 | 3 | 1 | 0 | 0 | 0 | 0 |
| src/main/ipc/diag.ts | 34 | 4 | 1 | 0 | 0 | 0 | 0 | 4 | 0 | 0 |
| src/main/ipc/events.ts | 143 | 4 | 3 | 3 | 0 | 0 | 0 | 0 | 4 | 0 |
| src/main/ipc/golden-batch.ts | 79 | 4 | 2 | 0 | 0 | 0 | 0 | 0 | 4 | 2 |
| src/main/ipc/handover-templates.ts | 134 | 4 | 1 | 1 | 0 | 4 | 0 | 4 | 0 | 0 |
| src/main/ipc/integrity.ts | 24 | 4 | 0 | 0 | 0 | 0 | 0 | 4 | 0 | 0 |
| src/main/ipc/lims-import.ts | 96 | 4 | 1 | 0 | 0 | 0 | 0 | 3 | 1 | 0 |
| src/main/ipc/model-champion.ts | 85 | 4 | 0 | 0 | 0 | 0 | 0 | 4 | 0 | 0 |
| src/main/ipc/plant-calendar.ts | 43 | 4 | 1 | 0 | 0 | 0 | 0 | 4 | 1 | 0 |
| src/main/ipc/production-evidence-gate.ts | 90 | 4 | 0 | 1 | 0 | 3 | 0 | 4 | 0 | 0 |
| src/main/ipc/property.ts | 112 | 4 | 2 | 2 | 0 | 0 | 0 | 4 | 0 | 0 |
| src/main/ipc/training.ts | 134 | 4 | 2 | 0 | 0 | 0 | 0 | 4 | 0 | 1 |
| src/main/ipc/unit.ts | 181 | 4 | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 4 |
| src/main/ipc/demo.ts | 50 | 3 | 1 | 0 | 0 | 0 | 0 | 3 | 0 | 0 |
| src/main/ipc/economics.ts | 121 | 3 | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 3 |
| src/main/ipc/recommendation-effectiveness.ts | 15 | 3 | 1 | 0 | 0 | 3 | 0 | 3 | 0 | 0 |
| src/main/ipc/runtime.ts | 73 | 3 | 0 | 1 | 2 | 0 | 0 | 3 | 0 | 0 |
| src/main/ipc/sandbox.ts | 71 | 3 | 0 | 1 | 2 | 0 | 0 | 0 | 0 | 0 |
| src/main/ipc/batch-alignment.ts | 32 | 2 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 0 |
| src/main/ipc/causal-benefit-attribution.ts | 31 | 2 | 0 | 1 | 0 | 2 | 0 | 2 | 0 | 0 |
| src/main/ipc/config-change-set.ts | 31 | 2 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 0 |
| src/main/ipc/health.ts | 352 | 2 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| src/main/ipc/mes-erp.ts | 26 | 2 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 |
| src/main/ipc/ml-discovery.ts | 48 | 2 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 0 |
| src/main/ipc/ml-readiness.ts | 46 | 2 | 0 | 0 | 0 | 2 | 0 | 2 | 0 | 0 |
| src/main/ipc/model-validation.ts | 56 | 2 | 1 | 1 | 0 | 0 | 0 | 2 | 0 | 0 |
| src/main/ipc/ocr.ts | 116 | 2 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | 0 |
| src/main/ipc/run-manifest.ts | 36 | 2 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 0 |
| src/main/ipc/graph-readiness.ts | 32 | 1 | 0 | 0 | 0 | 1 | 0 | 1 | 0 | 0 |
| src/main/ipc/llm-extract.ts | 75 | 1 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | 0 |

## Capability / Token op

| op | 出现次数 |
| --- | ---: |
| econ.edit | 21 |
| historian.import | 12 |
| scaleup.edit | 11 |
| graph.edit | 10 |
| sop.edit | 4 |
| trace.edit | 4 |
| event.edit | 3 |
| industrialLimits.edit | 3 |
| provenance.edit | 3 |
| collab.import | 2 |
| model.qualification.assess | 2 |
| pack.import | 2 |
| prompt.activate | 2 |
| audit:deleteDesensitizationRule | 1 |
| backup:create | 1 |
| backup:createWithStored | 1 |
| backup:restore | 1 |
| backup:setPassword | 1 |
| causal.attribution.run | 1 |
| cdp:export | 1 |
| data.quality.event.resolve | 1 |
| desensitization:restore | 1 |
| econ.formula.approve | 1 |
| graph.reset | 1 |
| ml:trainFromArchived | 1 |
| model:callExternalModel | 1 |
| model:enqueue | 1 |
| model.activate | 1 |
| model.validation.record | 1 |
| production.evidence.snapshot | 1 |
| rule.expression.edit | 1 |
| runtime.switchMode | 1 |
| sandbox.wipe | 1 |
| setting.clearDatabase | 1 |
| setting.setMultiple | 1 |
| setting.setSuperDevPassword | 1 |
| task:delete | 1 |
| task:deleteWithCascade | 1 |
| training.admission.approve | 1 |

## Service / Repository 直连

| 文件 | handler | Service import | Repository import |
| --- | ---: | --- | --- |
| src/main/ipc/access-scope.ts | 7 | ../../services/governance-service (GOVERNANCE_ACTIONS, GOVERNANCE_DUTIES, GOVERNED_RESOURCE_TYPES, governanceService) | ../../repositories/user-repository (userRepository)<br>../../repositories/graph-repository (graphRepository)<br>../../repositories/access-scope-repository (AccessScopeAlreadyExistsError, accessScopeRepository) |
| src/main/ipc/audit.ts | 50 | ../../services/audit-pdf-service (auditPdfService)<br>../../services/desensitization-service (desensitizationService)<br>../../services/desensitization-pipeline (desensitizationPipeline)<br>../db-read-worker-service (dbReadWorkerService, resolveWorkerDatabasePath)<br>../../services/prompt-rendering-service (promptRenderingService)<br>../../services/v2-protocol-adapter (V2SchemaValidationError, v2ProtocolAdapter)<br>../../services/compliance-report-service (complianceReportService)<br>../../services/configuration-change-set-service (ConfigurationDomain, configurationChangeSetService)<br>../../services/task-context-builder (taskContextBuilder)<br>../../services/task-context-builder (taskContextBuilder) | ../../repositories/audit-repository (auditRepository)<br>../../repositories/task-repository (taskRepository)<br>../../repositories/process-repository (processRepository)<br>../../repositories/prompt-template-repository (promptTemplateRepository)<br>../../repositories/settings-repository (settingsRepository)<br>../../repositories/industrial-limits-repository (industrialLimitsRepository)<br>../../repositories/audit-repository (ar)<br>../../repositories/settings-repository (sr) |
| src/main/ipc/auth.ts | 22 | ../../services/license-service (licenseService) | ../../repositories/settings-repository (settingsRepository)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/user-repository (userRepository) |
| src/main/ipc/batch-alignment.ts | 2 | ../../services/batch-alignment-service (batchAlignmentService)<br>../../services/task-batch-alignment-service (taskBatchAlignmentService) |  |
| src/main/ipc/batch-assembly.ts | 5 | ../../services/batch-assembly-service (BatchAssemblyBlockedError, BatchAssemblyError, batchAssemblyService)<br>../../services/production-batch-access-service (productionBatchAccessService) |  |
| src/main/ipc/batch-lineage.ts | 6 | ../../services/batch-lineage-service (batchLineageService)<br>../../services/production-batch-access-service (productionBatchAccessService) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/causal-benefit-attribution.ts | 2 | ../../services/causal-benefit-attribution-service (causalBenefitAttributionService) |  |
| src/main/ipc/collab.ts | 5 | ../../services/collab-pack-service (CollabError, collabPackService, type CgxKind, type ImportResolutions) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/config-change-set.ts | 2 | ../../services/configuration-change-set-service (configurationChangeSetService) |  |
| src/main/ipc/cycles.ts | 11 | ../../services/equipment-health (CYCLE_TYPES)<br>../../services/equipment-health-service (equipmentHealthService)<br>../../services/historian-import-service (historianImportService) | ../../repositories/cycle-repository (cycleRepository)<br>../../repositories/graph-repository (graphRepository)<br>../../repositories/audit-repository (auditRepository) |
| src/main/ipc/dashboard.ts | 5 | ../../services/ml-bridge-service (mlBridgeService)<br>../../services/attention-query-service (bulkAckAttention, queryAttentionOutstanding)<br>../../services/capability-gate-contract (CapabilityGateProgress, evaluateCapabilityGates)<br>../../services/ml-readiness-service (mlReadinessService)<br>../../services/production-batch-access-service (productionBatchAccessService) |  |
| src/main/ipc/data-location.ts | 4 | ../bootstrap (stopMlService) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/data-quality.ts | 6 | ../../services/training-admission-service (approveTrainingCandidateWithAudit, evaluateCandidateAdmission, evaluateTrainingAdmission, getQualityDashboard, listTrainingCandidates)<br>../../services/data-quality-event-service (listQualityEvents, resolveQualityEvents) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/demo.ts | 3 | ../../services/demo-data-service (demoDataService) |  |
| src/main/ipc/diag.ts | 4 | ../../services/diagnosis-service (diagnosisService) |  |
| src/main/ipc/econ.ts | 47 | ../../services/economic-calc-service (economicCalcService)<br>../../services/econ-optimizer-service (EconOptimizeOptions, econOptimizerService)<br>../../services/whatif-service (whatIfService)<br>../../services/material-substitution-service (materialSubstitutionService)<br>../../services/carbon-accounting-service (carbonAccountingService)<br>../../services/equipment-loss-service (equipmentLossService)<br>../../services/field-economics-derivation-service (fieldEconomicsDerivationService)<br>../../services/batch-economic-accounting-service (EconomicCalculationType, batchEconomicAccountingService)<br>../../services/economic-traceability-service (economicTraceabilityService)<br>../../services/economic-result-service (EconomicResultError, economicResultService)<br>../../services/break-even-purchase-price-service (breakEvenPurchasePriceService) |  |
| src/main/ipc/economics.ts | 3 | ../../services/configuration-change-set-service (configurationChangeSetService) |  |
| src/main/ipc/events.ts | 4 |  | ../../repositories/event-repository (eventRepository) |
| src/main/ipc/golden-batch.ts | 4 |  | ../../repositories/golden-batch-repository (goldenBatchRepository) |
| src/main/ipc/graph-catalog.ts | 15 |  | ../../repositories/graph-repository (graphRepository)<br>../../repositories/graph-repository (UpsertEquipmentClassParams) |
| src/main/ipc/graph-readiness.ts | 1 | ../../services/production-batch-access-service (productionBatchAccessService)<br>../../services/graph-readiness-service (graphReadinessService) |  |
| src/main/ipc/graph.ts | 42 | ../../services/industrial-quantity-service (industrialQuantityService)<br>../../services/dxf-import-commit-service (DxfImportCommitError, dxfImportCommitPayloadSchema, dxfImportCommitService, fingerprintDxfCommitPayload)<br>../../services/dxf-import-handle-service (DxfImportHandleError, dxfImportHandleService)<br>../../services/production-batch-access-service (productionBatchAccessService)<br>../../services/measurement-state-service (measurementStateService)<br>../../services/constraint-compiler-service (constraintCompilerService)<br>../../services/graph-data-overlay-service (graphDataOverlayService)<br>../../services/graph-replay-service (graphReplayService)<br>../../services/artifact-version-service (artifactVersionService, computeGraphRevisionContent)<br>../../services/graph-version-moc-service (graphVersionMocService)<br>../../services/license-service (_ls)<br>../../services/license-service (_ls)<br>../../services/license-service (licenseService)<br>../dxf-parse-worker-service (DxfParseError, dxfParseWorkerService)<br>../../services/graph-rag-service (graphRagService)<br>../../services/graph-rag-service (graphRagService)<br>../../services/graph-data-overlay-service (graphDataOverlayService)<br>../../services/graph-data-overlay-service (graphDataOverlayService)<br>../../services/root-cause-evidence-path-service (rootCauseEvidencePathService)<br>../../services/causal-assertion-service (causalAssertionService)<br>../../services/causal-assertion-service (causalAssertionService)<br>../../services/causal-assertion-service (causalAssertionService)<br>../../services/graph-replay-service (graphReplayService)<br>../../services/license-service (ls)<br>../../services/archive-maintenance-service (ams)<br>../../services/graph-rag-service (graphRagService) | ../../repositories/graph-repository (graphRepository)<br>../../repositories/graph-repository (AddEdgeParams, AddNodeParams, UpdateEdgeParams, UpdateNodeParams)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/settings-repository (sr)<br>../../repositories/settings-repository (sr)<br>../../repositories/audit-repository (ar) |
| src/main/ipc/handover-templates.ts | 4 | ../../services/handover-template-service (handoverTemplateService)<br>../../services/handover-batch-ingestion-service (HandoverBatchIngestionError, HandoverBatchIngestionService)<br>../../services/production-batch-access-service (productionBatchAccessService) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/health.ts | 2 |  | ../../repositories/settings-repository (settingsRepository) |
| src/main/ipc/historian.ts | 30 | ../../services/historian-import-service (DuplicateImportError, historianImportService)<br>../../services/historian-import-service (ImportOptions, SteadyWindowOptions)<br>../../services/file-adapters (supportedExtensions)<br>../../services/production-batch-access-service (productionBatchAccessService) | ../../repositories/task-repository (taskRepository)<br>../../repositories/audit-repository (auditRepository) |
| src/main/ipc/industry-pack.ts | 6 | ../../services/license-service (licenseService)<br>../../services/industry-pack-service (cloneWithProcessPrefix, exportDemoPack, exportPack, importPack, parsePackFile, processExists, serializePack, type ConflictStrategy, type IndustryPack, type PackPayload) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/integrity.ts | 4 | ../../services/referential-integrity-service (referentialIntegrityService) |  |
| src/main/ipc/lab-report.ts | 8 | ../../services/lab-report-service (labReportService)<br>../../services/lab-report-service (LabAnchorConfig, LabFieldMapping)<br>../../services/industrial-data-contract-service (IndustrialDataContractInput) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/lims-import.ts | 4 | ../../services/lims-import-service (limsImportService) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/llm-extract.ts | 1 | ../../services/llm-extract-service (LLM_EXTRACT_LOCAL_MODEL_REQUIRED_MESSAGE, extractFromText) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/mapping-exception.ts | 9 | ../../services/mapping-exception-service (ApproveExceptionRuleSchema, AssignMappingExceptionSchema, FinishMappingExceptionSchema, MappingExceptionGetSchema, MappingExceptionListSchema, MappingExceptionService, MappingExceptionServiceError, MaterializeReceiptExceptionsSchema, PreviewExceptionRuleImpactSchema, ProposeMappingRuleSchema, SubmitMappingExceptionSchema, type MappingExceptionActor)<br>../../services/source-profile-service (SourceProfileError, SourceProfileService, type SourceProfileAuditEvent) | ../../repositories/audit-repository (auditRepository)<br>../../repositories/mapping-exception-repository (MappingExceptionRepository, MappingExceptionRepositoryError)<br>../../repositories/mapping-revision-repository (MappingRevisionRepository, MappingRevisionRepositoryError) |
| src/main/ipc/mapping-revision.ts | 5 | ../../services/mapping-revision-service (BackfillSelectedReceiptsSchema, GetMappingRevisionSnapshotSchema, ListMappingRevisionHistorySchema, MappingRevisionService, MappingRevisionServiceError, PreviewMappingRevisionImpactSchema) | ../../repositories/audit-repository (auditRepository)<br>../../repositories/mapping-revision-repository (MappingRevisionRepository) |
| src/main/ipc/measurement.ts | 6 | ../../services/industrial-semantic-service (SemanticContractError, industrialSemanticService)<br>../../services/measurement-state-service (measurementStateService) | ../../repositories/graph-repository (graphRepository) |
| src/main/ipc/mes-erp.ts | 2 | ../../services/file-adapters (mesErpFileAdapter, type MesErpExportKind) |  |
| src/main/ipc/ml-discovery.ts | 2 | ../../services/ml-bridge-service (mlBridgeService) |  |
| src/main/ipc/ml-readiness.ts | 2 | ../../services/capability-gate-contract (CAPABILITY_GATE_DEFINITIONS, CapabilityKey)<br>../../services/ml-readiness-service (mlReadinessService)<br>../../services/production-batch-access-service (productionBatchAccessService) |  |
| src/main/ipc/ml-training.ts | 10 | ../../services/ml-bridge-service (mlBridgeService)<br>../../services/formal-training-run-service (finishTrainingRun, isTrainingAdmissionBlocked, openGatedTrainingRun)<br>../../services/bundled-model-provenance (applyFactoryModelDisclosure, assessFactoryModel) |  |
| src/main/ipc/ml.ts | 38 | ../../services/formal-training-run-service (assessableEntitiesForFeatureKeys, datasetValidationReceipt, finishTrainingRun, importReceiptIdsForTask, isTrainingAdmissionBlocked, mergeTrainingDataOrigins, openGatedTrainingRun, registrableMetrics)<br>../../services/ml-validation-policy (effectiveValidationForSamples, sampleTimeForTask)<br>../../services/ml-bridge-service (mlBridgeService)<br>../../services/license-service (licenseService)<br>../bootstrap (getMlBundlePath, getMlRunMode, getMlStatus, resetMlRestartCount, resolvePythonExe, setMlBuildInProgress, setMlUserStopped, startMlService, stopMlService)<br>../../services/task-context-builder (taskContextBuilder)<br>../../services/bias-correction-service (biasCorrectionService)<br>../../services/trust-score-calibration-service (buildTrustScoreCalibrationReport)<br>../../services/derived-metric-service (deriveDagEvidenceSummary, deriveTrainingSentinelReport)<br>../../services/reconciliation-service (reconciliationService)<br>../../services/mechanism-correlation-service (mechanismCorrelationService)<br>../../services/constraint-compiler-service (constraintCompilerService)<br>../../services/candidate-admission-service (candidateAdmissionService)<br>../../services/governance-service (governanceService)<br>../../services/ml-lineage-invalidation-service (rebuildMlPoolFromSqlite, recordTrainingSnapshot)<br>../../services/whatif-predict-service (applyNestedOverrides) | ../../repositories/task-repository (taskRepository)<br>../../repositories/cycle-repository (cycleRepository)<br>../../repositories/recommendation-repository (recommendationRepository)<br>../../repositories/process-repository (processRepository)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/settings-repository (settingsRepository)<br>../../repositories/local-knowledge-repository (localKnowledgeRepository) |
| src/main/ipc/model-champion.ts | 4 | ../../services/champion-challenger-service (championChallengerService) |  |
| src/main/ipc/model-qualification.ts | 7 | ../../services/model-qualification-service (modelQualificationService)<br>../../services/ml-readiness-config-service (mlReadinessConfigService)<br>../../services/capability-gate-contract (CAPABILITY_GATE_DEFINITIONS, type CapabilityKey) |  |
| src/main/ipc/model-registry.ts | 11 | ../../services/model-registry-service (modelRegistryService)<br>../../services/model-card-service (modelCardService) |  |
| src/main/ipc/model-validation.ts | 2 | ../../services/champion-challenger-service (championChallengerService) |  |
| src/main/ipc/model.ts | 25 | ../../services/external-model-call-service (externalModelCallService)<br>../../services/model-config-service (modelConfigService)<br>../../services/cdp-export-service (cdpExportService)<br>../../services/license-service (licenseService) | ../../repositories/task-repository (taskRepository)<br>../../repositories/settings-repository (settingsRepository)<br>../../repositories/audit-repository (auditRepository) |
| src/main/ipc/ocr.ts | 2 | ../../services/ml-bridge-service (mlBridgeService)<br>../../services/ocr-match-service (matchOcrBlocks) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/phase8.ts | 32 | ../../services/local-report-service (LocalReportInput)<br>../../services/dpo-judge-service (DPOJudgeInput)<br>../../services/ai-orchestrator-service (aiOrchestratorService)<br>../../services/ai-orchestrator-service (aiOrchestratorService)<br>../../services/ai-orchestrator-service (aiOrchestratorService)<br>../../services/local-report-service (localReportService)<br>../../services/model-config-service (modelConfigService)<br>../../services/dpo-judge-service (dpoJudgeService)<br>../../services/dpo-judge-service (dpoJudgeService)<br>../../services/ai-orchestrator-service (aiOrchestratorService)<br>../../services/model-config-service (mcs)<br>../../services/ai-orchestrator-service (orch)<br>../../services/rule-distillation-service (ruleDistillationService)<br>../../services/rule-distillation-service (ruleDistillationService)<br>../../services/rule-distillation-service (ruleDistillationService)<br>../../services/rule-distillation-service (ruleDistillationService)<br>../../services/few-shot-bank-service (fewShotBankService)<br>../../services/few-shot-bank-service (fewShotBankService)<br>../../services/local-model-health-service (localModelHealthService)<br>../../services/local-model-health-service (localModelHealthService) | ../../repositories/routing-policy-repository (routingPolicyRepository)<br>../../repositories/local-knowledge-repository (localKnowledgeRepository)<br>../../repositories/distillation-corpus-repository (distillationCorpusRepository, normalizeCorpusQualityWeights)<br>../../repositories/settings-repository (settingsRepository)<br>../../repositories/ai-inference-lineage-repository (aiInferenceLineageRepository)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/local-knowledge-repository (CreateLocalDocParams, LocalDocType)<br>../../repositories/distillation-corpus-repository (CorpusFilter)<br>../../repositories/process-repository (pr)<br>../../repositories/task-repository (tr)<br>../../repositories/routing-policy-repository (rpr) |
| src/main/ipc/pipeline.ts | 6 | ../../services/pipeline-state-service (PipelineStateError, pipelineStateService)<br>../../services/production-batch-access-service (productionBatchAccessService)<br>../../services/decision-pipeline-orchestrator (DecisionPipelineError, decisionPipelineOrchestrator)<br>../../services/governance-service (governanceService) |  |
| src/main/ipc/plant-calendar.ts | 4 | ../../services/plant-calendar-service (plantCalendarService, type PlantCalendarInput) | ../../repositories/audit-repository (auditRepository) |
| src/main/ipc/prediction-observation.ts | 6 | ../../services/prediction-observation-service (predictionObservationService) |  |
| src/main/ipc/process.ts | 40 | ../db-read-worker-service (dbReadWorkerService, resolveWorkerDatabasePath)<br>../../services/prop-correlation-service (propLookupFromCorrelationsOnly)<br>../../services/ml-bridge-service (mlBridgeService)<br>../../services/task-value-evidence-service (updateTaskValueWithManualLineage)<br>../../services/task-historian-backfill-service (backfillTaskFromHistorian) | ../../repositories/process-repository (processRepository)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/settings-repository (settingsRepository)<br>../../repositories/graph-repository (graphRepository) |
| src/main/ipc/production-evidence-gate.ts | 4 | ../../services/production-evidence-gate-service (productionEvidenceGateService) |  |
| src/main/ipc/prompt.ts | 18 | ../../services/prompt-management-service (promptManagementService) |  |
| src/main/ipc/property.ts | 4 | ../../services/prop-correlation-service (UpsertCorrelationParams, deleteCorrelation, listCorrelations, propLookupFromCorrelationsOnly, upsertCorrelation)<br>../../services/ml-bridge-service (mlBridgeService) |  |
| src/main/ipc/provenance.ts | 7 | ../../services/data-provenance-service (CONSUMER_TYPES, LINEAGE_DATA_CLASSES, getLineageRecord, listLineageByEntity, recordConsumption, recordOrigin, recordTransformation, traceBack, traceForward, type RecordOriginInput)<br>../../services/industrial-data-point (ACQUISITION_SOURCES, QUALITY_GRADES, VALUE_KINDS, VERIFICATION_STATUSES) |  |
| src/main/ipc/recommendation-effectiveness.ts | 3 | ../../services/recommendation-effectiveness-service (recommendationEffectivenessService) |  |
| src/main/ipc/reconciliation.ts | 6 | ../../services/reconciliation-service (reconciliationService)<br>../../services/production-batch-access-service (productionBatchAccessService) |  |
| src/main/ipc/rule.ts | 40 | ../../services/task-value-evidence-service (inputQualityGradeByField)<br>../../services/ml-bridge-service (mlBridgeService)<br>../../services/rule-engine-service (ruleEngineService)<br>../../services/expression-rule-service (expressionRuleService)<br>../../services/closed-loop-service (closedLoopService)<br>../../services/execution-feedback-workflow-service (FeedbackWorkflowError, executionFeedbackWorkflowService)<br>../../services/recommendation-decision-workflow-service (DecisionWorkflowError, recommendationDecisionWorkflowService)<br>../../services/recommendation-action-service (RecommendationActionError, recommendationActionService)<br>../../services/configuration-change-set-service (configurationChangeSetService)<br>../../services/constraint-rule-governance-service (ConstraintRuleMutationSchema, ConstraintRulePatchSchema, RuleGovernanceError, constraintRuleGovernanceService)<br>../../services/safe-xlsx-ingestion-service (safeXlsxIngestionService, xlsxRowsToRecords) | ../../repositories/rule-repository (ruleRepository)<br>../../repositories/recommendation-repository (recommendationRepository)<br>../../repositories/audit-repository (auditRepository) |
| src/main/ipc/run-manifest.ts | 2 | ../../services/run-manifest-service (ManifestEntityType, runManifestService) |  |
| src/main/ipc/runtime.ts | 3 | ../../services/runtime-mode-service (RUNTIME_MODES, getActiveMode, listRuntimeProfiles, switchMode) |  |
| src/main/ipc/scaleup.ts | 33 | ../../services/license-service (licenseService)<br>../../services/scaleup-service (scaleupService)<br>../../services/scaleup-field-mapping-service (scaleupFieldMappingService)<br>../../services/mechanism-correlation-service (mechanismCorrelationService) |  |
| src/main/ipc/settings-control.ts | 17 | ../../services/settings-control-service (settingsControlService)<br>../../services/protected-settings-secret-service (protectedSettingsSecretService, type ProtectedSettingSecretName) |  |
| src/main/ipc/sop.ts | 7 | ../../services/sop-service (sopService) |  |
| src/main/ipc/source-profile.ts | 11 | ../../services/source-profile-service (GovernedPublishSourceMappingRevisionSchema, ResolveExactMappingsSchema, SaveSourceProfileDraftSchema, SourceProfileError, SourceProfileListSchema, SourceProfileRefSchema, SourceProfileService, type SourceProfileActor, type SourceProfileAuditEvent)<br>../../services/historian-import-service (historianImportService)<br>../../services/operator-mapping-confirmation-service (ConfirmOperatorMappingsSchema, OperatorMappingConfirmationError, OperatorMappingConfirmationService)<br>../../services/mapping-revision-service (MappingRevisionService, MappingRevisionServiceError)<br>../../services/production-batch-access-service (productionBatchAccessService)<br>../../services/source-mapping-revocation-service (ListMappingRevocationsSchema, RevokeMappingRevisionSchema, SourceMappingRevocationError, SourceMappingRevocationService, type SourceMappingRevocationAuditEvent) | ../../repositories/audit-repository (auditRepository)<br>../../repositories/mapping-revision-repository (MappingRevisionRepository, MappingRevisionRepositoryError) |
| src/main/ipc/system.ts | 18 | ../../services/backup-service (backupService)<br>../../services/archive-maintenance-service (archiveMaintenanceService)<br>../../services/report-registry-service (ReportRegistration, reportRegistryService)<br>../../services/report-evidence-service (reportEvidenceService)<br>../../services/safe-xlsx-ingestion-service (safeXlsxIngestionService)<br>../../services/task-file-import-service (importTaskTemplateFile)<br>../../services/ml-bridge-service (mlBridgeService) | ../../repositories/settings-repository (settingsRepository)<br>../../repositories/audit-repository (auditRepository)<br>../../repositories/task-repository (taskRepository)<br>../../repositories/process-repository (processRepository)<br>../../repositories/graph-repository (graphRepository) |
| src/main/ipc/task.ts | 22 | ../../services/task-state-machine (taskStateMachine)<br>../../services/rule-engine-service (ruleEngineService)<br>../../services/task-context-builder (taskContextBuilder)<br>../../services/run-manifest-service (runManifestService)<br>../../services/workflow-service (stableContentSha256, workflowService)<br>../../services/production-batch-task-service (productionBatchTaskService)<br>../../services/production-batch-access-service (productionBatchAccessService)<br>../../services/task-import-handoff-service (taskImportHandoffService)<br>../../services/runtime-mode-service (isProductionMode)<br>../../services/outbound/outbound-completion-processor (processOutboundCompletion)<br>../../services/decryption-engine (createDecryptionEngine)<br>../../services/obfuscation-engine (ObfuscationContext) | ../../repositories/task-repository (taskRepository)<br>../../repositories/cycle-repository (cycleRepository)<br>../../repositories/process-repository (processRepository)<br>../../repositories/recommendation-repository (recommendationRepository)<br>../../repositories/audit-repository (auditRepository) |
| src/main/ipc/trace.ts | 9 | ../../services/batch-trace-service (batchTraceService)<br>../../services/batch-lineage-event-service (BatchLineageEventInput, batchLineageEventService) |  |
| src/main/ipc/training.ts | 4 | ../../services/training-service (trainingService) |  |

## 写操作候选但未见硬门

> 硬门仅统计 admin/capability/license；auth/角色过滤未计入本列。该表是 I3 的优先复核入口，并不等同于漏洞。

| 文件 | channel | auth | role | Repo | Service |
| --- | --- | --- | --- | --- | --- |
| src/main/ipc/audit.ts:347 | desensitization:confirmOutboundFields |  |  |  | desensitizationService |
| src/main/ipc/auth.ts:121 | auth:createInitialAdmin |  |  | settingsRepository, userRepository |  |
| src/main/ipc/batch-assembly.ts:111 | batchAssembly:createDraft |  | Y |  | batchAssemblyService, productionBatchAccessService |
| src/main/ipc/batch-assembly.ts:128 | batchAssembly:updateDraft |  | Y |  | batchAssemblyService, productionBatchAccessService |
| src/main/ipc/batch-assembly.ts:162 | batchAssembly:confirm |  | Y |  | batchAssemblyService, productionBatchAccessService |
| src/main/ipc/batch-lineage.ts:50 | batchLineage:confirm |  | Y | auditRepository | batchLineageService, productionBatchAccessService |
| src/main/ipc/batch-lineage.ts:92 | batchLineage:bindQualityEvents |  | Y | auditRepository | batchLineageService, productionBatchAccessService |
| src/main/ipc/cycles.ts:127 | cycle:start |  |  | auditRepository, cycleRepository, graphRepository |  |
| src/main/ipc/cycles.ts:176 | cycle:update |  |  | cycleRepository |  |
| src/main/ipc/cycles.ts:193 | cycle:delete |  |  | auditRepository, cycleRepository |  |
| src/main/ipc/cycles.ts:217 | cycle:resetHealthBaseline |  |  | auditRepository, graphRepository |  |
| src/main/ipc/cycles.ts:245 | cycle:recordHealthEvidence |  |  | auditRepository | equipmentHealthService |
| src/main/ipc/dashboard.ts:301 | attention:setAck |  | Y |  |  |
| src/main/ipc/demo.ts:43 | demo:clear |  |  |  | demoDataService |
| src/main/ipc/diag.ts:15 | diag:run |  |  |  | diagnosisService |
| src/main/ipc/econ.ts:674 | econ:whatif |  |  |  | whatIfService |
| src/main/ipc/golden-batch.ts:45 | goldenBatch:pin |  |  | goldenBatchRepository |  |
| src/main/ipc/golden-batch.ts:68 | goldenBatch:unpin |  |  | goldenBatchRepository |  |
| src/main/ipc/graph-catalog.ts:36 | graph:upsertAreaDef |  |  |  |  |
| src/main/ipc/graph-catalog.ts:54 | graph:deleteAreaDef |  |  |  |  |
| src/main/ipc/graph-catalog.ts:75 | graph:upsertStageDef |  |  |  |  |
| src/main/ipc/graph-catalog.ts:93 | graph:deleteStageDef |  |  |  |  |
| src/main/ipc/graph-catalog.ts:119 | graph:upsertProductDef |  |  |  |  |
| src/main/ipc/graph-catalog.ts:140 | graph:deleteProductDef |  |  |  |  |
| src/main/ipc/graph-catalog.ts:162 | graph:upsertProductMetric |  |  |  |  |
| src/main/ipc/graph-catalog.ts:181 | graph:deleteProductMetric |  |  |  |  |
| src/main/ipc/graph-catalog.ts:204 | graph:upsertEquipmentClass |  |  | graphRepository |  |
| src/main/ipc/graph-catalog.ts:218 | graph:deleteEquipmentClass |  |  | graphRepository |  |
| src/main/ipc/graph.ts:90 | graph:addNode |  |  | auditRepository, graphRepository |  |
| src/main/ipc/graph.ts:123 | graph:updateNode |  |  | graphRepository |  |
| src/main/ipc/graph.ts:141 | graph:deleteNode |  |  | auditRepository, graphRepository |  |
| src/main/ipc/graph.ts:166 | graph:addEdge |  |  | auditRepository, graphRepository |  |
| src/main/ipc/graph.ts:219 | graph:updateEdge |  |  | graphRepository |  |
| src/main/ipc/graph.ts:251 | graph:deleteEdge |  |  | auditRepository, graphRepository |  |
| src/main/ipc/graph.ts:506 | blueprint:commitDxfImport |  |  |  | dxfImportCommitService, dxfImportHandleService, fingerprintDxfCommitPayload |
| src/main/ipc/graph.ts:957 | dict:upsertField |  |  | graphRepository | industrialQuantityService |
| src/main/ipc/graph.ts:995 | dict:deleteField |  |  | graphRepository | industrialQuantityService |
| src/main/ipc/graph.ts:1030 | graph:bindMetric |  |  | graphRepository |  |
| src/main/ipc/graph.ts:1056 | graph:unbindMetric |  |  | graphRepository |  |
| src/main/ipc/health.ts:330 | health:runCheck |  |  |  |  |
| src/main/ipc/historian.ts:122 | historian:importFile |  | Y | auditRepository | historianImportService, productionBatchAccessService |
| src/main/ipc/historian.ts:234 | historian:deleteBatch |  |  | auditRepository | historianImportService |
| src/main/ipc/historian.ts:274 | historian:upsertMapping |  |  |  | historianImportService |
| src/main/ipc/historian.ts:289 | historian:deleteMapping |  |  |  | historianImportService |
| src/main/ipc/historian.ts:304 | historian:importMappingsCsv |  |  |  | historianImportService |
| src/main/ipc/historian.ts:345 | historian:saveMappingTemplate |  |  |  | historianImportService |
| src/main/ipc/historian.ts:357 | historian:deleteMappingTemplate |  |  |  | historianImportService |
| src/main/ipc/historian.ts:401 | historian:confirmWindows |  | Y | auditRepository | historianImportService, productionBatchAccessService |
| src/main/ipc/historian.ts:432 | historian:rejectWindow |  | Y |  | historianImportService, productionBatchAccessService |
| src/main/ipc/historian.ts:482 | historian:createViolationTask |  | Y | taskRepository |  |
| src/main/ipc/historian.ts:519 | historian:commitLabelPairing |  | Y | auditRepository | historianImportService |
| src/main/ipc/lab-report.ts:101 | labReport:applyAndPreview |  |  |  | labReportService |
| src/main/ipc/lims-import.ts:64 | limsImport:importFile |  |  | auditRepository | limsImportService |
| src/main/ipc/mapping-exception.ts:148 | mappingException:submit | Y |  |  |  |
| src/main/ipc/mapping-exception.ts:196 | mappingException:approveRule |  |  |  |  |
| src/main/ipc/mapping-exception.ts:211 | mappingException:finish |  |  |  |  |
| src/main/ipc/ml-training.ts:102 | ml:trainFromExcel |  |  |  | finishTrainingRun, isTrainingAdmissionBlocked, mlBridgeService, openGatedTrainingRun |
| src/main/ipc/ml-training.ts:200 | ml:clearData |  |  |  | mlBridgeService |
| src/main/ipc/ml-training.ts:207 | ml:trainStatus |  |  |  | applyFactoryModelDisclosure, assessFactoryModel, mlBridgeService |
| src/main/ipc/ml-training.ts:218 | ml:setSchema |  |  |  | mlBridgeService |
| src/main/ipc/ml.ts:431 | ml:updateBbn |  |  |  | mlBridgeService |
| src/main/ipc/ml.ts:478 | ml:trainSentinelCheck |  |  |  | deriveTrainingSentinelReport |
| src/main/ipc/ml.ts:923 | ml:stop |  |  |  | setMlUserStopped, stopMlService |
| src/main/ipc/ml.ts:1914 | ml:clearBiasState |  |  |  | biasCorrectionService |
| src/main/ipc/model-registry.ts:65 | modelRegistry:approve |  |  |  | modelRegistryService |
| src/main/ipc/model-registry.ts:72 | modelRegistry:activate |  |  |  | modelRegistryService |
| src/main/ipc/model-registry.ts:88 | modelRegistry:generateCard |  |  |  | modelCardService |
| src/main/ipc/model-registry.ts:100 | modelRegistry:recordIndustrialValidation |  |  |  | modelCardService |
| src/main/ipc/model.ts:296 | cdp:import | Y |  |  | cdpExportService |
| src/main/ipc/phase8.ts:198 | corpus:updatePreference | Y |  | auditRepository, distillationCorpusRepository |  |
| src/main/ipc/phase8.ts:285 | knowledge:addDoc | Y |  | auditRepository, localKnowledgeRepository |  |
| src/main/ipc/phase8.ts:306 | knowledge:deleteDoc | Y |  | auditRepository, localKnowledgeRepository |  |
| src/main/ipc/phase8.ts:422 | orchestrator:applyDecision | Y |  | auditRepository | aiOrchestratorService |
| src/main/ipc/phase8.ts:453 | localReport:generate | Y |  |  | localReportService, modelConfigService |
| src/main/ipc/phase8.ts:659 | local:clearHealthCache |  |  |  | localModelHealthService |
| src/main/ipc/pipeline.ts:117 | decisionPipeline:start | Y |  |  | decisionPipelineOrchestrator, governanceService |
| src/main/ipc/plant-calendar.ts:33 | plantCalendar:upsert |  |  | auditRepository | plantCalendarService |
| src/main/ipc/prediction-observation.ts:22 | predictionObservation:recordPrediction |  |  |  | predictionObservationService |
| src/main/ipc/prediction-observation.ts:29 | predictionObservation:recordActual | Y |  |  | predictionObservationService |
| src/main/ipc/process.ts:61 | process:saveRawMaterial |  |  | processRepository |  |

> 仅展示前 80 条，完整清单见 `docs/V5.2/metrics/ipc-audit-2026-09-29.json`。

## 写操作候选且直接调用 Repository

> 这些 handler 最容易形成“IPC 承载业务/持久化细节”的胖边界。优先判断是否只是薄读写转发；若包含组合逻辑、跨表事务、领域规则，应下沉到 service/read-model。

| 文件 | channel | Repository | token op | 硬门 |
| --- | --- | --- | --- | --- |
| src/main/ipc/access-scope.ts:193 | accessScope:revoke | accessScopeRepository |  | admin |
| src/main/ipc/audit.ts:130 | audit:createDesensitizationRule | auditRepository |  | admin |
| src/main/ipc/audit.ts:143 | audit:updateDesensitizationRule | auditRepository |  | admin |
| src/main/ipc/audit.ts:150 | audit:deleteDesensitizationRule | auditRepository | audit:deleteDesensitizationRule | cap |
| src/main/ipc/audit.ts:160 | audit:upsertRuleForField | auditRepository |  | admin |
| src/main/ipc/audit.ts:170 | audit:createStrategyTemplate | auditRepository |  | admin |
| src/main/ipc/audit.ts:175 | audit:updateStrategyTemplate | auditRepository |  | admin |
| src/main/ipc/audit.ts:185 | audit:activateTemplateForTaskType | auditRepository |  | admin |
| src/main/ipc/audit.ts:240 | audit:setDpBudgetLimit | settingsRepository |  | admin |
| src/main/ipc/audit.ts:248 | audit:resetDpBudgetToday | settingsRepository |  | admin |
| src/main/ipc/audit.ts:358 | desensitization:restore | auditRepository | desensitization:restore | cap |
| src/main/ipc/audit.ts:422 | field:setClassification | auditRepository |  | admin |
| src/main/ipc/audit.ts:475 | field:markEconomicConfidential | auditRepository |  | admin |
| src/main/ipc/audit.ts:495 | field:deleteClassification | auditRepository |  | admin |
| src/main/ipc/audit.ts:624 | field:importSafetyCsv | auditRepository, industrialLimitsRepository |  | admin |
| src/main/ipc/audit.ts:700 | industrialLimits:upsert | auditRepository, industrialLimitsRepository | industrialLimits.edit | admin, cap |
| src/main/ipc/audit.ts:736 | industrialLimits:delete | auditRepository, industrialLimitsRepository | industrialLimits.edit | admin, cap |
| src/main/ipc/audit.ts:770 | industrialLimits:setEnabled | auditRepository, industrialLimitsRepository | industrialLimits.edit | admin, cap |
| src/main/ipc/auth.ts:121 | auth:createInitialAdmin | settingsRepository, userRepository |  |  |
| src/main/ipc/auth.ts:251 | auth:createUser | userRepository |  | admin |
| src/main/ipc/auth.ts:290 | auth:updateUser | userRepository |  | admin |
| src/main/ipc/auth.ts:328 | auth:resetPassword | userRepository |  | admin |
| src/main/ipc/auth.ts:353 | auth:setUserActive | userRepository |  | admin |
| src/main/ipc/auth.ts:398 | auth:importLicense | auditRepository |  | admin |
| src/main/ipc/auth.ts:432 | auth:revokeLicense | auditRepository |  | admin |
| src/main/ipc/batch-lineage.ts:50 | batchLineage:confirm | auditRepository |  |  |
| src/main/ipc/batch-lineage.ts:92 | batchLineage:bindQualityEvents | auditRepository |  |  |
| src/main/ipc/collab.ts:105 | collab:commitImport | auditRepository | collab.import | admin, cap |
| src/main/ipc/cycles.ts:127 | cycle:start | auditRepository, cycleRepository, graphRepository |  |  |
| src/main/ipc/cycles.ts:176 | cycle:update | cycleRepository |  |  |
| src/main/ipc/cycles.ts:193 | cycle:delete | auditRepository, cycleRepository |  |  |
| src/main/ipc/cycles.ts:217 | cycle:resetHealthBaseline | auditRepository, graphRepository |  |  |
| src/main/ipc/cycles.ts:245 | cycle:recordHealthEvidence | auditRepository |  |  |
| src/main/ipc/events.ts:57 | event:create | eventRepository | event.edit | cap |
| src/main/ipc/events.ts:108 | event:update | eventRepository | event.edit | cap |
| src/main/ipc/events.ts:127 | event:delete | eventRepository | event.edit | cap |
| src/main/ipc/golden-batch.ts:45 | goldenBatch:pin | goldenBatchRepository |  |  |
| src/main/ipc/golden-batch.ts:68 | goldenBatch:unpin | goldenBatchRepository |  |  |
| src/main/ipc/graph-catalog.ts:204 | graph:upsertEquipmentClass | graphRepository |  |  |
| src/main/ipc/graph-catalog.ts:218 | graph:deleteEquipmentClass | graphRepository |  |  |
| src/main/ipc/graph.ts:90 | graph:addNode | auditRepository, graphRepository |  |  |
| src/main/ipc/graph.ts:123 | graph:updateNode | graphRepository |  |  |
| src/main/ipc/graph.ts:141 | graph:deleteNode | auditRepository, graphRepository |  |  |
| src/main/ipc/graph.ts:166 | graph:addEdge | auditRepository, graphRepository |  |  |
| src/main/ipc/graph.ts:219 | graph:updateEdge | graphRepository |  |  |
| src/main/ipc/graph.ts:251 | graph:deleteEdge | auditRepository, graphRepository |  |  |
| src/main/ipc/graph.ts:911 | graph:resetToBuiltin | auditRepository | graph.reset | admin, cap |
| src/main/ipc/graph.ts:957 | dict:upsertField | graphRepository |  |  |
| src/main/ipc/graph.ts:995 | dict:deleteField | graphRepository |  |  |
| src/main/ipc/graph.ts:1030 | graph:bindMetric | graphRepository |  |  |
| src/main/ipc/graph.ts:1056 | graph:unbindMetric | graphRepository |  |  |
| src/main/ipc/historian.ts:122 | historian:importFile | auditRepository |  |  |
| src/main/ipc/historian.ts:234 | historian:deleteBatch | auditRepository |  |  |
| src/main/ipc/historian.ts:401 | historian:confirmWindows | auditRepository |  |  |
| src/main/ipc/historian.ts:482 | historian:createViolationTask | taskRepository |  |  |
| src/main/ipc/historian.ts:519 | historian:commitLabelPairing | auditRepository |  |  |
| src/main/ipc/industry-pack.ts:202 | pack:import | auditRepository | pack.import | cap, license |
| src/main/ipc/industry-pack.ts:272 | pack:importBundled | auditRepository | pack.import | cap, license |
| src/main/ipc/lims-import.ts:64 | limsImport:importFile | auditRepository |  |  |
| src/main/ipc/measurement.ts:186 | measurement:bind | graphRepository | graph.edit | cap |
| src/main/ipc/ml.ts:489 | ml:trainFromArchived | auditRepository, cycleRepository, recommendationRepository, taskRepository | ml:trainFromArchived | cap, license |
| src/main/ipc/ml.ts:1392 | ml:setPythonPath | settingsRepository |  | admin |
| src/main/ipc/model.ts:184 | model:setDefaultProvider | auditRepository | model.activate | admin, cap |
| src/main/ipc/model.ts:233 | model:upsertConfig | settingsRepository |  | admin |
| src/main/ipc/model.ts:239 | model:deleteConfig | settingsRepository |  | admin |
| src/main/ipc/phase8.ts:52 | routing:setConfig | auditRepository, routingPolicyRepository | setting.setMultiple | admin, cap |
| src/main/ipc/phase8.ts:198 | corpus:updatePreference | auditRepository, distillationCorpusRepository |  |  |
| src/main/ipc/phase8.ts:285 | knowledge:addDoc | auditRepository, localKnowledgeRepository |  |  |
| src/main/ipc/phase8.ts:306 | knowledge:deleteDoc | auditRepository, localKnowledgeRepository |  |  |
| src/main/ipc/phase8.ts:422 | orchestrator:applyDecision | auditRepository |  |  |
| src/main/ipc/plant-calendar.ts:33 | plantCalendar:upsert | auditRepository |  |  |
| src/main/ipc/process.ts:61 | process:saveRawMaterial | processRepository |  |  |
| src/main/ipc/process.ts:66 | process:saveRawMaterialMetrics | processRepository |  |  |
| src/main/ipc/process.ts:72 | process:saveDeviceAreas | processRepository |  |  |
| src/main/ipc/process.ts:78 | process:saveProcessStages | processRepository |  |  |
| src/main/ipc/process.ts:84 | process:saveProcessUnits | processRepository |  |  |
| src/main/ipc/process.ts:90 | process:saveMetricValues | processRepository |  |  |
| src/main/ipc/process.ts:100 | process:saveStageResultValues | processRepository |  |  |
| src/main/ipc/process.ts:106 | process:saveProductResultValues | processRepository |  |  |
| src/main/ipc/process.ts:160 | process:saveEvent | processRepository |  |  |

> 仅展示前 80 条，完整清单见 `docs/V5.2/metrics/ipc-audit-2026-09-29.json`。

## IPC 分层纪律

1. IPC handler 只保留四类职责：参数解析与类型规整、认证/管理员/license/capability 硬门、调用单一 service/read-model、把异常映射为 `ipcOk/ipcErr`。
2. 新增或改动写 IPC 时，先判断是否影响业务状态、模型训练、外发、导入、清库、许可证、图谱/字典/经济系数等高风险资源；命中则必须注册或复用 `ipc-capabilities.ts` 的 op，并在 handler 内消费/验证 token。
3. IPC 不承载跨表事务、字段派生、规则决策、报告/上下文组装、许可证业务解释；这些逻辑下沉到 `src/services/**` 或专门 read-model。
4. Repository 直连在 IPC 中只允许作为过渡性薄查询或极小 CRUD；一旦 handler 同时出现参数分支、SQL 字面量、多 repository 调用、循环处理、状态机推进，应列入 I2/B3 后续拆分。
5. UI 显隐、按钮禁用、前端 token 缓存不是安全边界；硬边界必须在 IPC/service 侧可复核。
6. 审计脚本输出是启发式排序。对 `writeWithoutHardGate` 里的批量导入、生成、删除、清空、训练、恢复类通道，I3 需要逐项确认是否已有等价 admin/auth/role/license 约束或补 capability。

## 后续建议

- I2 首刀建议从 `src/main/ipc/prompt.ts` 入手：handler 18 个、Repo handler 0 个、范围比 audit.ts 小，适合先沉淀 IPC→service 的改造模板。
- `src/main/ipc/audit.ts` handler 50 个，是后续收益更高的第二刀；建议先拆删除/restore 这类写路径，再拆只读列表聚合。
- 当前第一条写 + Repo 直连候选是 `src/main/ipc/access-scope.ts:193` / `accessScope:revoke`，可作为人工校验脚本误判率的样本。
- 完整机器可读明细：`docs/V5.2/metrics/ipc-audit-2026-09-29.json`。
