export { taskStateMachine } from './task-state-machine';
export { desensitizationService } from './desensitization-service';
export { promptRenderingService } from './prompt-rendering-service';
export { promptManagementService } from './prompt-management-service';
export { goldenBatchComparisonService } from './golden-batch-comparison-service';
export { v2ProtocolAdapter } from './v2-protocol-adapter';
export { externalModelCallService } from './external-model-call-service';
export { closedLoopService } from './closed-loop-service';
export { taskContextBuilder } from './task-context-builder';
export { graphProjectionService, GraphProjectionService, GraphProjectionError, DEFAULT_CONTEXT_PROJECTION_BUDGET, normalizeContextProjectionBudget } from './graph-projection-service';
export { contextRetrievalService, ContextRetrievalService } from './context-retrieval-service';
export type { GraphRetrievalBudget, GraphRetrievalRequest, GraphRetrievalResult, RetrievalExcludedItem, RetrievalSelectionItem, ScopedGraph } from './context-retrieval-service';
export { contextCompilerService, ContextCompilerService } from './context-compiler-service';
export type { ContextCompilerInput } from './context-compiler-service';
export { temporalSummaryService, TemporalSummaryService, TemporalSummaryError } from './temporal-summary-service';
export {
  SteadyAlignmentService,
  STEADY_ALIGNMENT_CONTRACT,
  STEADY_ALIGNMENT_POLICY_VERSION,
  computeSteadyRequirementPolicySha256,
} from './steady-alignment-service';
export type {
  AlignmentIssue,
  AlignmentStatus,
  LabelAlignmentResult,
  LabelWindowCandidate,
  MultiRatePolicy,
  RequirementResolution,
  SteadyRequirementProfile,
  WindowAlignmentAssessment,
} from './steady-alignment-service';
export type {
  TemporalChangePoint,
  TemporalCycleContext,
  TemporalCycleSummary,
  TemporalDerivedValue,
  TemporalEvidenceWindow,
  TemporalFieldInput,
  TemporalFieldSummary,
  TemporalObservation,
  TemporalSummaryExcludedObservation,
  TemporalSummaryInput,
  TemporalSummaryResult,
  TemporalTimepoint,
} from '../shared/contracts/temporal-summary';
export {
  buildC5OutboundContext,
  validateC5FinalOutboundBody,
  validateC5StructuredResponse,
  countC5CanonicalGraphBlocks,
} from './outbound/c5-outbound-gate';
export type {
  C5EvidenceReference,
  C5OutboundContextInput,
  C5OutboundContextResult,
  C5OutboundBudgetReport,
  C5FinalBodyInput,
  C5FinalBodyResult,
  C5ResponseValidationResult,
} from './outbound/c5-outbound-gate';
export { decisionProofService, DecisionProofService, DecisionProofError } from './decision-proof-service';
export { graphReplayService, GraphReplayService, GraphReplayError } from './graph-replay-service';
export { goldenCohortService, GoldenCohortService, GoldenCohortError } from './golden-cohort-service';
export {
  GOLDEN_COHORT_CONTRACT,
  GOLDEN_COHORT_DIMENSIONS,
  GOLDEN_COHORT_MIN_MEMBERS,
  goldenCohortReferenceSha256,
} from '../shared/contracts/golden-cohort';
export type {
  GoldenCohortContext,
  GoldenCohortDimension,
  GoldenCohortEnvelopeStatus,
  GoldenCohortFieldEnvelope,
  GoldenCohortMember,
  GoldenCohortReason,
  GoldenCohortReference,
  GoldenCohortResolveFailure,
  GoldenCohortResolveResult,
  GoldenCohortResolveSuccess,
  GoldenCohortSelection,
  GoldenCohortStatus,
} from '../shared/contracts/golden-cohort';
export { goldenCohortMemberSnapshotIds } from './golden-cohort-service';
export { rootCauseEvidencePathService, RootCauseEvidencePathService, RootCauseEvidencePathError } from './root-cause-evidence-path-service';
export {
  ROOT_CAUSE_EVIDENCE_PATH_CONTRACT,
  ROOT_CAUSE_EVIDENCE_TYPES,
  ROOT_CAUSE_CLAIM_LEVELS,
  ROOT_CAUSE_STRENGTH_SEMANTICS,
  rootCauseEvidencePathSha256,
} from '../shared/contracts/root-cause-evidence';
export type {
  RootCauseEvidenceType,
  RootCauseClaimLevel,
  RootCauseStrengthSemantic,
  RootCauseEvidencePathResult,
  RootCauseEvidenceLink,
  RootCausePath,
  RootCauseEventEvidence,
  RootCauseRuleEvidence,
  RootCauseModelAttribution,
} from '../shared/contracts/root-cause-evidence';
export {
  equipmentHealthService,
  EquipmentHealthService,
  EquipmentHealthError,
} from './equipment-health-service';
export {
  EQUIPMENT_HEALTH_CONTRACT,
  EVENT_CONFIRMATION_STATUSES,
  ROOT_CAUSE_STATUSES,
  MAINTENANCE_QUALITY_STATUSES,
  equipmentHealthEvidenceSha256,
  equipmentHealthAssessmentSha256,
} from '../shared/contracts/equipment-health';
export type {
  EventConfirmationStatus,
  RootCauseStatus,
  MaintenanceQualityStatus,
  HealthAssessmentStatus,
  ProcessEventHealthEvidence,
  EquipmentHealthEvidenceInput,
  EquipmentHealthEvidence,
  EquipmentHealthAssessment,
} from '../shared/contracts/equipment-health';
export { recommendationActionService, RecommendationActionService, RecommendationActionError } from './recommendation-action-service';
export {
  ACTION_PACKAGE_CONTRACT,
  ACTION_DIRECTIONS,
  recommendationActionPackageSha256,
} from '../shared/contracts/recommendation-action';
export type {
  ActionPackageDirection,
  ActionPackageStep,
  ActionPackageCondition,
  ActionPackageOwner,
  ActionPackageApprovalEvidence,
  RecommendationActionPackage,
  RecommendationActionPackageRecord,
} from '../shared/contracts/recommendation-action';
// E2/T2-1：经济能力条件导出——开关关闭时该桶为空，不给经济服务留第二条可达路径
// （econ.ts 直接从 './economic-result-service' 导入，不走本桶；这里守的是本桶本身）
import { economicResultService as _economicResultService } from './economic-result-service';
import { isEconomicsEnabled } from '../shared/economics-flag';
export { EconomicResultService, EconomicResultError } from './economic-result-service';
export const economicResultService = isEconomicsEnabled() ? _economicResultService : undefined;
export {
  ECONOMIC_RESULT_CONTRACT,
  ECONOMIC_RESULT_LAYERS,
  ECONOMIC_RESULT_KINDS,
  economicResultSha256,
} from '../shared/contracts/economic-result';
export type {
  EconomicResultLayer,
  EconomicResultKind,
  EconomicResultInput,
  EconomicResultRecord,
} from '../shared/contracts/economic-result';
export { GRAPH_REPLAY_CONTRACT, GRAPH_REPLAY_PROFILE } from '../shared/contracts/graph-replay';
export type {
  GraphReplayBucket,
  GraphReplayDiagnostic,
  GraphReplayEvent,
  GraphReplayGoldenLane,
  GraphReplayGoldenPoint,
  GraphReplayInput,
  GraphReplayLabPoint,
  GraphReplayMetricSeries,
  GraphReplayQualityFlag,
  GraphReplayReconciliationPoint,
  GraphReplayStatus,
  GraphReplayTimeline,
} from '../shared/contracts/graph-replay';
export { DECISION_RECEIPT_CONTRACT, DECISION_RECEIPT_SCHEMA_SHA256, DECISION_RECEIPT_SCHEMA_VERSION } from '../shared/contracts/decision-proof';
export type {
  DecisionProofActor,
  DecisionProofHumanDecision,
  DecisionProofInput,
  DecisionProofReceipt,
  DecisionProofVerification,
} from './decision-proof-service';
export {
  graphReadinessService,
  GraphReadinessService,
  GraphReadinessError,
} from './graph-readiness-service';
export {
  GRAPH_READINESS_CONTRACT,
  GRAPH_READINESS_CHECK_KEYS,
  GRAPH_READINESS_BASE_CHECK_KEYS,
  GRAPH_READINESS_ADVANCED_MATURITY_CHECK_KEYS,
  GRAPH_READINESS_STATUSES,
  GRAPH_READINESS_LABELS,
  deriveReadinessOverallStatus,
  summarizeReadiness,
} from '../shared/contracts/graph-readiness';
export type {
  GraphReadinessCheck,
  GraphReadinessCheckKey,
  GraphReadinessReport,
  GraphReadinessRemediation,
  GraphReadinessStatus,
  GraphReadinessSummary,
} from '../shared/contracts/graph-readiness';
export type { GraphReadinessMeasurementPort } from './graph-readiness-service';
export { desensitizationPipeline } from './desensitization-pipeline';
export { ruleEngineService } from './rule-engine-service';
export { mlBridgeService } from './ml-bridge-service';
export { cdpExportService } from './cdp-export-service';
export { initializeSeedData } from './seed-data';
export { graphRagService } from './graph-rag-service';
export type { MassBalanceViolation, HydraulicHeadWarning, PhysicsValidationResult } from './graph-rag-service';
// Phase 8-T3
export { computeTemporalDerivatives, computeNormalizedDeviation, isValidTrendTag, trendTagToLabel } from './temporal-calculator';
export type { TrendTag, DivergenceStatus, TemporalDerivatives, NodeMetricTemporalState } from './temporal-calculator';
// Phase 9
export { ObfuscationContext, createObfuscationContext } from './obfuscation-engine';
export { buildStructuredPrompt, buildTemporalSnapshots } from './llm-gateway';
export type { LlmGatewayInput, LlmGatewayOutput, SubgraphContext, TemporalMetricSnapshot } from './llm-gateway';
export { DecryptionEngine, DecryptionError, ActionSchema, createDecryptionEngine } from './decryption-engine';
export type { ActionPayload, DecryptedAction } from './decryption-engine';
export {
  mechanismFragmentService,
  MechanismFragmentService,
  MechanismFragmentError,
} from './mechanism-fragment-service';
export {
  MECHANISM_FRAGMENT_CONTRACT,
  MECHANISM_SCHEMA_CONTRACT,
  MECHANISM_EQUIPMENT_CLASSES,
  MECHANISM_FAILURE_CODES,
  buildMechanismSchemaContent,
} from '../shared/contracts/mechanism-fragment';
export type {
  MechanismEquipmentClass,
  MechanismFailureCode,
  MechanismFragment,
  MechanismSchemaContent,
} from '../shared/contracts/mechanism-fragment';
export {
  hybridModelService,
  HybridModelService,
  HybridModelError,
} from './hybrid-model-service';
export {
  HYBRID_MODEL_CONTRACT,
  HYBRID_FAILURE_CODES,
} from '../shared/contracts/hybrid-model';
export type {
  HybridBaselineEvidence,
  HybridCompositionInput,
  HybridCompositionResult,
  HybridFailureCode,
  HybridResidualEvidence,
} from '../shared/contracts/hybrid-model';
export {
  causalAssertionService,
  CausalAssertionService,
  CausalAssertionServiceError,
} from './causal-assertion-service';
export {
  CAUSAL_ASSERTION_CONTRACT,
  CAUSAL_CLAIM_LEVELS,
  CAUSAL_EFFECT_DIRECTIONS,
  CAUSAL_EVIDENCE_FAMILIES,
  CAUSAL_REVIEW_STATUSES,
} from '../shared/contracts/causal-assertion';
export type {
  CausalAssertionInput,
  CausalAssertionRevision,
  CausalAssertionStatus,
  CausalAssetScope,
  CausalClaimLevel,
  CausalEffect,
  CausalEffectDirection,
  CausalEvidenceFamily,
  CausalReview,
  CausalReviewStatus,
} from '../shared/contracts/causal-assertion';
export {
  championChallengerService,
  ChampionChallengerService,
  ChampionChallengerError,
} from './champion-challenger-service';
export {
  CHAMPION_CHALLENGER_CONTRACT,
  CHAMPION_DECISIONS,
  CHAMPION_ACTIONS,
  DEFAULT_CHAMPION_CRITERIA,
  championCriteriaSha256,
  championAssessmentSha256,
} from '../shared/contracts/champion-challenger';
export type {
  ChampionDecision,
  ChampionAction,
  ChampionChallengerCriteria,
  ChampionGateResult,
  ChampionChallengerAssessment,
  ChampionDeploymentResult,
  ChampionRollbackSignal,
} from '../shared/contracts/champion-challenger';
export {
  constraintCompilerService,
  ConstraintCompilerService,
  ConstraintCompilerError,
  CONSTRAINT_KINDS,
} from './constraint-compiler-service';
export {
  CONSTRAINT_SET_CONTRACT,
  CONSTRAINT_COMPILER_VERSION,
  CONSTRAINT_OPERATIONS,
  constraintSetSha256,
  withConstraintSetHash,
} from '../shared/contracts/constraint-set';
export type {
  ConstraintOperation,
  ConstraintKind,
  ConstraintStatus,
  ConstraintSetStatus,
  ConstraintSource,
  ConstraintScope,
  CompiledConstraint,
  ConstraintBound,
  ConstraintSetAdapters,
  ConstraintSet,
} from '../shared/contracts/constraint-set';
export {
  candidateAdmissionService,
  CandidateAdmissionService,
  CandidateAdmissionError,
} from './candidate-admission-service';
export {
  DECISION_CANDIDATE_ENVELOPE_CONTRACT,
  CANDIDATE_ADMISSION_CONTRACT,
  CANDIDATE_SOURCES,
  CANDIDATE_OOD_STATUSES,
  CVAR_STATUSES,
  ADMISSION_STATUSES,
  ADMISSION_CHECK_STATUSES,
  ADMISSION_CHECK_ORDER,
  decisionCandidateEnvelopeSha256,
  candidateAdmissionSha256,
} from '../shared/contracts/candidate-admission';
export type {
  CandidateSource,
  CandidateOodStatus,
  CvarStatus,
  AdmissionStatus,
  AdmissionCheckStatus,
  AdmissionCheckCode,
  CandidateVariable,
  CandidatePredictedOutcome,
  CandidateIndependentPrediction,
  DecisionCandidateEnvelope,
  CandidateAdmissionCheck,
  CandidateAdmissionDecision,
} from '../shared/contracts/candidate-admission';
export type {
  CandidateProductionEvidence,
  CandidateAdmissionInput,
  CandidateAdmissionBatchInput,
  CandidateAdmissionBatchResult,
} from './candidate-admission-service';
export {
  robustOptimizationService,
  RobustOptimizationService,
  RobustOptimizationError,
} from './robust-optimization-service';
export {
  ROBUST_STRATEGY_CONTRACT,
  STRATEGY_LABELS,
  robustStrategySha256,
} from '../shared/contracts/robust-strategy';
export type {
  ObjectiveSense,
  RobustObjectiveInterval,
  RobustCandidateInput,
  RobustRejectedCandidate,
  StrategyLabel,
  StrategyPoint,
  RobustFilterResult,
} from '../shared/contracts/robust-strategy';
export {
  stressScenarioService,
  StressScenarioService,
  StressScenarioError,
} from './stress-scenario-service';
export {
  STRESS_SCENARIO_CONTRACT,
  STRESS_DIMENSIONS,
  STRESS_SCENARIO_KINDS,
  STRESS_RESULT_STATUSES,
  STRESS_PROBABILITY_BASES,
  stressScenarioSha256,
} from '../shared/contracts/stress-scenario';
export type {
  StressDimension,
  StressScenarioKind,
  StressResultStatus,
  StressProbabilityBasis,
  StressVector,
  StressScenario,
  StressScenarioEvaluation,
  StressCandidateInput,
  StressCandidateResult,
  StressAnalysisInput,
  StressAnalysisResult,
  StressMatrixOptions,
} from '../shared/contracts/stress-scenario';
export {
  safetyShieldService,
  SafetyShieldService,
  SafetyShieldError,
} from './safety-shield-service';
export {
  SAFETY_SHIELD_CONTRACT,
  SHIELD_STATUSES,
  SHIELD_GATE_STATUSES,
  SHIELD_GATE_CODES,
  shadowRunSha256,
  safetyShieldSha256,
} from '../shared/contracts/safety-shield';
export type {
  ShieldStatus,
  ShieldGateStatus,
  ShieldGateCode,
  ShadowRunInput,
  ShadowRunReceipt,
  ShieldGateEvidence,
  ShieldHumanApproval,
  ShieldActionPackage,
  SafetyShieldInput,
  ShieldGateResult,
  SafetyShieldDecision,
} from '../shared/contracts/safety-shield';
export {
  accuracyBenchmarkService,
  AccuracyBenchmarkService,
  AccuracyBenchmarkError,
  buildGroupedFolds,
  pairedBootstrapCi,
  runAccuracyBenchmark,
} from './accuracy-benchmark-service';
export type {
  AccuracyVerdict,
  BenchmarkComparison,
  BenchmarkOptions,
  BenchmarkPrediction,
  BenchmarkReport,
  BenchmarkSample,
  BenchmarkVariant,
  GroupedFold,
  VariantMetrics,
} from './accuracy-benchmark-service';
export {
  ACCURACY_BENCHMARK_CONTRACT,
  ACCURACY_SPLITS,
  accuracyBenchmarkSha256,
} from '../shared/contracts/accuracy-benchmark';
export type {
  AccuracySplit,
  AccuracyRecord,
  AccuracyBenchmarkInput,
  AccuracySplitMetrics,
  AccuracyBenchmarkResult,
} from '../shared/contracts/accuracy-benchmark';
export {
  graphTaskGenerationService,
  GraphTaskGenerationService,
  GraphTaskGenerationError,
} from './graph-task-generation-service';
export {
  GRAPH_TASK_GENERATION_CONTRACT,
  graphTaskGenerationSha256,
  buildGraphTaskGenerationPreview,
} from '../shared/contracts/graph-task-generation';
export type {
  GraphTaskGenerationStatus,
  GraphTaskGenerationClassification,
  GraphTaskGenerationBlockerCode,
  GraphTaskGenerationNodeInput,
  GraphTaskGenerationFieldInput,
  GraphTaskGenerationEvidenceInput,
  GraphTaskGenerationInput,
  GraphTaskGenerationBlocker,
  GraphTaskGenerationFunnel,
  GraphTaskGenerationQualityFunnel,
  GraphTaskGenerationField,
  GraphTaskGenerationPreview,
} from '../shared/contracts/graph-task-generation';
export {
  graphVersionMocService,
  GraphVersionMocService,
} from './graph-version-moc-service';
export {
  GRAPH_VERSION_MOC_CONTRACT,
  GRAPH_REVISION_CONTENT_CONTRACT,
  canonicalGraphRevisionContent,
  graphRevisionSha256,
  diffGraphVersions,
  evaluateGraphVersionMoc,
  buildGraphVersionSupersedeDecision,
  GraphVersionMocError,
} from '../shared/contracts/graph-version-moc';
export {
  controlledPilotService,
  ControlledPilotService,
  ControlledPilotError,
} from './controlled-pilot-service';
export {
  CONTROLLED_PILOT_CONTRACT,
  controlledPilotSha256,
} from '../shared/contracts/controlled-pilot';
export {
  safetyPolicyResearchGateService,
  SafetyPolicyResearchGateService,
  SafetyPolicyResearchGateError,
} from './safety-policy-research-gate-service';
export {
  SAFETY_POLICY_RESEARCH_GATE_CONTRACT,
  safetyPolicyResearchGateSha256,
} from '../shared/contracts/safety-policy-research-gate';
export {
  fieldAcceptanceService,
  FieldAcceptanceService,
  FieldAcceptanceError,
} from './field-acceptance-service';
export {
  FIELD_ACCEPTANCE_CONTRACT,
  fieldAcceptanceSha256,
} from '../shared/contracts/field-acceptance';
export type {
  FieldAcceptanceStatus,
  FieldAcceptanceClaimStatus,
  FieldProblemType,
  FieldAcceptanceCase,
  FieldAcceptanceSignoff,
  FieldAcceptanceTestStatus,
  FieldAcceptanceTestEvidence,
  FieldAcceptanceInput,
  FieldAcceptanceResult,
} from '../shared/contracts/field-acceptance';
export type {
  SafetyPolicyFamily,
  SafetyPolicyResearchDecision,
  SafetyResearchEnvironment,
  SafetyResearchBarrier,
  SafetyResearchExecutionBoundary,
  SafetyResearchReview,
  SafetyPolicyResearchGateInput,
  SafetyPolicyResearchGateResult,
} from '../shared/contracts/safety-policy-research-gate';
export type {
  ControlledPilotDataOrigin,
  ControlledPilotStatus,
  ControlledPilotClaimStatus,
  ControlledPilotMetricCategory,
  ControlledPilotMetricObservation,
  ControlledPilotConstraintObservation,
  ControlledPilotAdoptionObservation,
  ControlledPilotManualBurdenObservation,
  ControlledPilotComparison,
  ControlledPilotSignoff,
  ControlledPilotInput,
  ControlledPilotMetricAggregate,
  ControlledPilotResult,
} from '../shared/contracts/controlled-pilot';
export type {
  GraphMocPhase,
  GraphMocStatus,
  GraphMocGateState,
  ExternalMocStatus,
  GraphChangeStatus,
  GraphRevisionNode,
  GraphRevisionEdge,
  GraphRevisionFieldBinding,
  GraphRevisionDefinition,
  GraphRevisionVersion,
  GraphChange,
  GraphVersionDiff,
  GraphVersionMocReviewInput,
  GraphVersionMocBlocker,
  GraphVersionMocDecision,
  GraphVersionSupersedeDecision,
} from '../shared/contracts/graph-version-moc';
export {
  topologyTemporalChallengerService,
  TopologyTemporalChallengerService,
  TopologyTemporalChallengerError,
} from './topology-temporal-challenger-service';
export {
  TOPOLOGY_TEMPORAL_CHALLENGER_CONTRACT,
  H3_DECISIONS,
  DEFAULT_H3_RESOURCE_BUDGET,
  topologyGraphSha256,
  topologyFeatureSchemaSha256,
  topologySnapshotSha256,
} from '../shared/contracts/topology-temporal-challenger';

export {
  OperatorMappingConfirmationService,
  OperatorMappingConfirmationError,
  ConfirmOperatorMappingsSchema,
} from './operator-mapping-confirmation-service';
export {
  SourceMappingRevocationService,
  SourceMappingRevocationError,
  RevokeMappingRevisionSchema,
  ListMappingRevocationsSchema,
} from './source-mapping-revocation-service';
export type {
  H3Decision,
  H3GraphSource,
  H3ObservationQuality,
  H3GraphNode,
  H3GraphEdge,
  H3Observation,
  H3SnapshotRef,
  H3TopologyPath,
  H3Comparison,
  H3ExecutionBoundary,
  H3ResourceBudget,
  TopologyTemporalChallengerInput,
  H3GraphSummary,
  H3TemporalSummary,
  H3ComparisonMetrics,
  H3ResourceUsage,
  H3H6Handoff,
  TopologyTemporalChallengerResult,
} from '../shared/contracts/topology-temporal-challenger';
