export * from './task';
export * from './process';
export * from './recommendation';
export * from './rule';
export * from './audit';
export * from './prompt';
// T3 IpcResult<T> 统一返回格式（re-export from main/ipc-result）
export type { IpcResult, IpcErrorCode } from '../../main/ipc-result';
// Phase 8 Stage 0：GD-1 统一 AI 结果契约
export type {
  BrainType, ProviderKind, DesensState, EnvelopeStatus, OodStatus,
  EscalationReason, RoutingPolicy, OrchestratorDecision, AIResultEnvelope,
} from './ai-envelope';
export { wrapAsEnvelope } from './ai-envelope';
// Batch 1（P0）：自由历史汇总表与无大模型本地 6 章报告
export * from './summary-table';
export * from './local-engine-report';