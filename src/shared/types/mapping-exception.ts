import type { MappingExceptionType } from './mapping-revision';

export type MappingExceptionSourceKind = 'BACKFILL' | 'DCS' | 'LIMS';
export type MappingExceptionStatus =
  | 'OPEN'
  | 'ASSIGNED'
  | 'PENDING_APPROVAL'
  | 'RESOLVED'
  | 'REJECTED';

export interface MappingExceptionCandidate {
  field_code: string;
  field_name: string;
  field_unit: string | null;
  field_process_code: string | null;
  recommended_reason: string;
  conflict_reasons: string[];
}

export interface ProposedMappingRule {
  raw_tag: string;
  field_code: string;
  scale_factor: number;
  offset_value: number;
  source_unit: string | null;
  target_unit: string | null;
}

export interface MappingExceptionView {
  exception_id: string;
  import_batch_id: number | null;
  source_kind: MappingExceptionSourceKind;
  profile_id: string | null;
  profile_version: number | null;
  process_code: string | null;
  exception_type: MappingExceptionType;
  conflict_kind: string;
  raw_tag: string;
  field_code: string | null;
  sampled_at: string | null;
  candidate_value: number | null;
  source_unit: string | null;
  target_unit: string | null;
  candidates: MappingExceptionCandidate[];
  proposed_rule: ProposedMappingRule | null;
  status: MappingExceptionStatus;
  assigned_to_user_id: number | null;
  assigned_to_name: string | null;
  resolution_note: string | null;
  published_mapping_revision: number | null;
  row_revision: number;
  created_by_user_id: number;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  evidence_sha256: string;
}

export interface MappingExceptionAuditEvent {
  actionCode:
    | 'MAPPING_EXCEPTION_MATERIALIZED'
    | 'MAPPING_EXCEPTION_SUBMITTED'
    | 'MAPPING_EXCEPTION_ASSIGNED'
    | 'MAPPING_EXCEPTION_RULE_PROPOSED'
    | 'MAPPING_EXCEPTION_RULE_APPROVED'
    | 'MAPPING_EXCEPTION_RESOLVED'
    | 'MAPPING_EXCEPTION_REJECTED';
  targetType: 'mapping_exception';
  targetId: string;
  actor: { userId: number; operatorName: string };
  detail: Record<string, unknown>;
}

export interface MappingExceptionAuditSink {
  write(event: MappingExceptionAuditEvent): void;
}
