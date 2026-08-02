/**
 * V6.2 C6：携证据决策收据契约。
 *
 * 收据不是新的事实快照：它只引用既有 production_evidence_snapshots、
 * decision_run_manifests 和审计链，并把一次最终判断所依据的版本、裁剪、
 * 约束、不确定性、候选处理和人工决策冻结为可复演的 JSON。
 */

import { contentSha256 } from './canonical-hash';

export const DECISION_RECEIPT_CONTRACT = 'decision_receipt.v1' as const;
export const DECISION_RECEIPT_SCHEMA_VERSION = 1 as const;

export type DecisionProofStatus = 'QUALIFIED' | 'CONDITIONAL' | 'EXPERIMENTAL' | 'BLOCKED';
export type HumanDecisionStatus = 'PENDING' | 'ACCEPTED' | 'PARTIALLY_ACCEPTED' | 'REJECTED' | 'NOT_APPLICABLE';

export interface DecisionReceiptInputSections {
  /** manifest 的输入快照与生产证据快照身份。 */
  evidence: {
    snapshot_sha256: string;
    artifact_uid: string | null;
    evidence_status: string;
    evidence_window: {
      start: string | null;
      end: string | null;
      timezone: string | null;
    };
  };
  /** 输入、图谱、规则、单位、模型、算法和编译器版本。 */
  versions: {
    input_snapshot_sha256: string;
    graph_sha256: string;
    rule_set_sha256: string;
    unit_set_sha256: string;
    model_version: string | null;
    model_pool_sha256: string | null;
    algorithm_version: string;
    manifest_sha256: string;
    compiler_artifact_uid: string | null;
    compiler_context_hash: string | null;
  };
}

export interface DecisionReceiptBody {
  contract: typeof DECISION_RECEIPT_CONTRACT;
  schema_version: typeof DECISION_RECEIPT_SCHEMA_VERSION;
  schema_sha256: string;
  receipt_id: string;
  manifest_id: number;
  evidence_snapshot_id: string;
  task_id: number;
  process_code: string;
  proof_status: DecisionProofStatus;
  input: DecisionReceiptInputSections;
  compiler: Record<string, unknown>;
  trimming: Record<string, unknown>;
  constraints: Record<string, unknown>;
  uncertainty: Record<string, unknown>;
  candidates: {
    considered_count: number;
    rejected: unknown[];
  };
  human_decision: {
    status: HumanDecisionStatus;
    actor_user_id: number | null;
    actor_name: string;
    decided_at: string | null;
    note: string | null;
  };
  supersedes_receipt_id: string | null;
}

/** C6 契约自身的内容哈希，供门禁和收据复演共同引用。 */
export const DECISION_RECEIPT_SCHEMA_SHA256 = contentSha256({
  contract: DECISION_RECEIPT_CONTRACT,
  schema_version: DECISION_RECEIPT_SCHEMA_VERSION,
  required_sections: [
    'input.evidence', 'input.versions', 'compiler', 'trimming', 'constraints',
    'uncertainty', 'candidates.rejected', 'human_decision',
  ],
});
