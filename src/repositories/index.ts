export { taskRepository } from './task-repository';
export { processRepository } from './process-repository';
export { auditRepository } from './audit-repository';
export { recommendationRepository } from './recommendation-repository';
export { ruleRepository } from './rule-repository';
export { promptTemplateRepository } from './prompt-template-repository';
export { settingsRepository } from './settings-repository';
export { desensFpeMapRepository } from './desens-uuid-map-repository';
export { industrialLimitsRepository } from './industrial-limits-repository';
// Phase 5.1 CogniGraph
export { graphRepository } from './graph-repository';
export type { GraphNode, GraphEdge, Subgraph, NodeType, EdgeType } from './graph-repository';

// Phase 8 Stage 0：全局契约层 5 个新 Repository
export { routingPolicyRepository } from './routing-policy-repository';
export type { RoutingConfig } from './routing-policy-repository';

export { localKnowledgeRepository } from './local-knowledge-repository';
export type { LocalKnowledgeDoc, CreateLocalDocParams, LocalDocType } from './local-knowledge-repository';

export { outboundSecurityRepository } from './outbound-security-repository';
export type { OutboundApproval, CreateApprovalParams, OutboundFieldSummary, DesensFieldEntry, ApprovalStatus } from './outbound-security-repository';

export { distillationCorpusRepository } from './distillation-corpus-repository';
export type { CorpusEntry, CreateCorpusParams, CorpusFilter, SFTExportRow, DPOExportRow } from './distillation-corpus-repository';

export { aiInferenceLineageRepository } from './ai-inference-lineage-repository';
export type { LineageEntry, CreateLineageParams, BrainRecord } from './ai-inference-lineage-repository';