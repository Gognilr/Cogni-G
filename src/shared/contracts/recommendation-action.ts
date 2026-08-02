/** V6.2 I7：建议动作包契约。 */
import { contentSha256 } from './canonical-hash';

export const ACTION_PACKAGE_CONTRACT = 'decision_action_package.v1' as const;

export const ACTION_DIRECTIONS = [
  'increase',
  'decrease',
  'hold',
  'replace',
  'optimize_combination',
] as const;
export type ActionPackageDirection = (typeof ACTION_DIRECTIONS)[number];

export interface ActionPackageStep {
  step_no: number;
  target_value: number | null;
  delta: number | null;
  max_rate: number | null;
  duration_minutes: number | null;
}

export interface ActionPackageCondition {
  code: string;
  description: string;
  field_code?: string | null;
  operator?: string | null;
  threshold?: number | null;
  unit?: string | null;
}

export interface ActionPackageOwner {
  user_id: number | null;
  name: string;
  role: string | null;
}

export interface ActionPackageApprovalEvidence {
  decision_id: string;
  evidence_snapshot_id: string | null;
  proof_receipt_id: string | null;
}

export interface RecommendationActionPackage {
  contract: typeof ACTION_PACKAGE_CONTRACT;
  recommendation_id: number;
  task_id: number;
  process_code: string | null;
  variable: {
    field_code: string;
    current_value: number;
    target_value: number | null;
    target_min: number | null;
    target_max: number | null;
    unit: string;
    direction: ActionPackageDirection;
  };
  step_limit: number | null;
  max_rate: number | null;
  steps: ActionPackageStep[];
  observation: {
    duration_minutes: number;
    monitor_field_codes: string[];
  };
  stop_conditions: ActionPackageCondition[];
  rollback_conditions: ActionPackageCondition[];
  prerequisites: {
    interlocks: string[];
    permits: string[];
  };
  owner: ActionPackageOwner;
  approval_evidence: ActionPackageApprovalEvidence;
}

export interface RecommendationActionPackageRecord extends RecommendationActionPackage {
  action_package_sha256: string;
}

export function recommendationActionPackageSha256(value: RecommendationActionPackage): string {
  return contentSha256(value);
}
