import { contentSha256 } from './canonical-hash';

/** V6.2 O6：受控现场试点的最小、可复核证据契约。 */
export const CONTROLLED_PILOT_CONTRACT = 'controlled_pilot.v1' as const;

export type ControlledPilotDataOrigin = 'REAL_PRODUCTION' | 'SYNTHETIC' | 'MIXED';
export type ControlledPilotStatus = 'SIGNED' | 'REVIEW_REQUIRED' | 'NO_FIELD_CONCLUSION' | 'SHADOW_ONLY' | 'BLOCKED';
export type ControlledPilotClaimStatus = 'FIELD_EVIDENCE_READY' | 'REPORT_ONLY' | 'NO_FIELD_CONCLUSION';
export type ControlledPilotMetricCategory = 'QUALITY' | 'ENERGY' | 'BENEFIT';

export interface ControlledPilotMetricObservation {
  metric_code: string;
  baseline_value: number;
  advice_value: number;
  unit: string;
  source_ref: string;
}

export interface ControlledPilotConstraintObservation {
  status: 'PASS' | 'CONDITIONAL' | 'BLOCKED';
  violation_count: number;
  source_ref: string;
}

export interface ControlledPilotAdoptionObservation {
  decision: 'ACCEPTED' | 'REJECTED' | 'OVERRIDDEN' | 'NOT_APPLICABLE';
  rollback_performed: boolean;
  source_ref: string;
}

export interface ControlledPilotManualBurdenObservation {
  completion_minutes: number;
  help_requests: number;
  manual_steps: number;
  source_ref: string;
}

export interface ControlledPilotComparison {
  comparison_id: string;
  process_code: string;
  user_id: string;
  baseline_batch_id: string;
  advice_batch_id?: string;
  advice_run_id: string;
  evidence_snapshot_id: string;
  recommendation_id: string;
  quality: ControlledPilotMetricObservation[];
  energy: ControlledPilotMetricObservation[];
  benefit: ControlledPilotMetricObservation[];
  constraints: ControlledPilotConstraintObservation;
  adoption: ControlledPilotAdoptionObservation;
  manual_burden: ControlledPilotManualBurdenObservation;
}

export interface ControlledPilotSignoff {
  user_id: string;
  role: 'PROJECT_OWNER' | 'PROCESS_OWNER';
  signed_at: string;
  evidence_ref: string;
}

export interface ControlledPilotInput {
  contract?: typeof CONTROLLED_PILOT_CONTRACT;
  pilot_id: string;
  process_code: string;
  data_origin: ControlledPilotDataOrigin;
  low_risk_scope: boolean;
  shadow_only?: boolean;
  direct_control_writes?: boolean;
  rollback_tested: boolean;
  selected_user_ids: string[];
  source_refs: {
    evidence_snapshot_ids: string[];
    recommendation_ids: string[];
    feedback_ids: string[];
  };
  comparisons: ControlledPilotComparison[];
  signoffs?: ControlledPilotSignoff[];
}

export interface ControlledPilotMetricAggregate {
  category: ControlledPilotMetricCategory;
  metric_code: string;
  unit: string;
  observation_count: number;
  baseline_mean: number;
  advice_mean: number;
  delta_mean: number;
  source_refs: string[];
}

export interface ControlledPilotResult {
  contract: typeof CONTROLLED_PILOT_CONTRACT;
  pilot_id: string;
  process_code: string;
  data_origin: ControlledPilotDataOrigin;
  status: ControlledPilotStatus;
  claim_status: ControlledPilotClaimStatus;
  claim_block_reasons: string[];
  selected_user_ids: string[];
  selected_batch_ids: string[];
  comparison_count: number;
  metric_aggregates: ControlledPilotMetricAggregate[];
  constraint_summary: {
    pass_count: number;
    conditional_count: number;
    blocked_count: number;
    violation_count: number;
  };
  adoption_summary: {
    offered_count: number;
    accepted_count: number;
    rejected_count: number;
    overridden_count: number;
    not_applicable_count: number;
    rollback_count: number;
  };
  manual_burden_summary: {
    mean_completion_minutes: number;
    mean_help_requests: number;
    mean_manual_steps: number;
  };
  source_refs: ControlledPilotInput['source_refs'];
  signoff_user_ids: string[];
  content_sha256: string;
}

export function controlledPilotSha256(value: Omit<ControlledPilotResult, 'content_sha256'>): string {
  return contentSha256(value);
}
