/**
 * V6.2 I6：事件—周期—设备健康证据契约。
 *
 * 设备健康不是运行天数的别名。所有可用于健康判断的慢变量、严重工况暴露、
 * 状态切换、检修质量和性能衰减均必须保留来源与不确定性；缺证据只能降级。
 */
import { contentSha256 } from './canonical-hash';

export const EQUIPMENT_HEALTH_CONTRACT = 'equipment_health.v1' as const;

export const EVENT_CONFIRMATION_STATUSES = [
  'UNCONFIRMED',
  'CONFIRMED',
  'REJECTED',
] as const;
export type EventConfirmationStatus = (typeof EVENT_CONFIRMATION_STATUSES)[number];

export const ROOT_CAUSE_STATUSES = [
  'UNKNOWN',
  'SUSPECTED',
  'CONFIRMED',
  'RULED_OUT',
] as const;
export type RootCauseStatus = (typeof ROOT_CAUSE_STATUSES)[number];

export const MAINTENANCE_QUALITY_STATUSES = [
  'UNKNOWN',
  'ACCEPTED',
  'DEGRADED',
  'FAILED',
] as const;
export type MaintenanceQualityStatus = (typeof MAINTENANCE_QUALITY_STATUSES)[number];

export type HealthAssessmentStatus = 'READY' | 'PARTIAL' | 'BLOCKED';

export interface ProcessEventHealthEvidence {
  event_id: number;
  task_id: number | null;
  process_code: string | null;
  production_batch_id: string | null;
  event_type: string;
  severity: string;
  started_at: string;
  ended_at: string | null;
  source: string;
  confirmation_status: EventConfirmationStatus;
  trigger_variable: string | null;
  human_action: string | null;
  recovery_action: string | null;
  root_cause_status: RootCauseStatus;
  impact_scope: Record<string, unknown>;
  affected_node_ids: string[];
  feedback_ids: number[];
  description: string | null;
}

export interface EquipmentHealthEvidenceInput {
  evidence_id?: string;
  node_id: string;
  cycle_id?: number | null;
  process_code?: string | null;
  observed_at: string;
  cumulative_throughput?: number | null;
  throughput_unit?: string | null;
  severe_exposure?: Record<string, number>;
  startup_count?: number;
  switch_count?: number;
  regeneration_count?: number;
  maintenance_quality?: MaintenanceQualityStatus;
  performance_decay?: Record<string, unknown>;
  uncertainty?: Record<string, unknown>;
  source: string;
  source_record_id?: string | null;
  created_by?: string | null;
}

export interface EquipmentHealthEvidence extends Required<
  Pick<EquipmentHealthEvidenceInput,
    'node_id' | 'observed_at' | 'source'
  >
> {
  evidence_id: string;
  cycle_id: number | null;
  process_code: string | null;
  cumulative_throughput: number | null;
  throughput_unit: string | null;
  severe_exposure: Record<string, number>;
  startup_count: number;
  switch_count: number;
  regeneration_count: number;
  maintenance_quality: MaintenanceQualityStatus;
  performance_decay: Record<string, unknown>;
  uncertainty: Record<string, unknown>;
  source_record_id: string | null;
  created_by: string | null;
  evidence_sha256: string;
  created_at: string;
}

export interface EquipmentHealthAssessment {
  contract: typeof EQUIPMENT_HEALTH_CONTRACT;
  node_id: string;
  process_code: string | null;
  cycle_id: number | null;
  as_of: string;
  status: HealthAssessmentStatus;
  reasons: string[];
  run_length_days: number | null;
  cumulative_throughput: {
    value: number;
    unit: string | null;
    evidence_id: string | null;
  } | null;
  severe_exposure: {
    recorded: Record<string, number>;
    critical_event_count: number;
    critical_exposure_hours: number;
  };
  transitions: {
    recorded: {
      startup_count: number;
      switch_count: number;
      regeneration_count: number;
      evidence_id: string | null;
    };
    event_derived: {
      startup_count: number;
      switch_count: number;
      regeneration_count: number;
    };
  };
  maintenance_quality: {
    status: MaintenanceQualityStatus;
    evidence_id: string | null;
  };
  performance_decay: Record<string, unknown>;
  uncertainty: Record<string, unknown>;
  event_evidence: ProcessEventHealthEvidence[];
  evidence_ids: string[];
  assessment_sha256: string;
}

/** 只覆盖可重放的健康证据事实，不把生成时刻放进摘要。 */
export function equipmentHealthEvidenceSha256(
  input: Omit<EquipmentHealthEvidence, 'evidence_sha256' | 'created_at'>,
): string {
  return contentSha256({
    contract: EQUIPMENT_HEALTH_CONTRACT,
    ...input,
  });
}

/** 只覆盖 assessment 的事实字段，便于相同 as_of 的重放校验。 */
export function equipmentHealthAssessmentSha256(
  assessment: Omit<EquipmentHealthAssessment, 'assessment_sha256'>,
): string {
  return contentSha256(assessment);
}
