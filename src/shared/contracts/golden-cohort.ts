import { contentSha256 } from './canonical-hash';

/** V6.2 I5：条件匹配黄金批次族的可重放契约。 */
export const GOLDEN_COHORT_CONTRACT = 'golden_cohort.v1' as const;
export const GOLDEN_COHORT_MIN_MEMBERS = 2;

export const GOLDEN_COHORT_DIMENSIONS = [
  'product_code',
  'recipe_code',
  'feed_family',
  'load_band',
  'season',
  'utility_regime',
  'catalyst_age_band',
  'equipment_age_band',
  'cycle_phase',
  'active_train',
  'operating_mode',
] as const;

export type GoldenCohortDimension = typeof GOLDEN_COHORT_DIMENSIONS[number];
export type GoldenCohortStatus = 'READY' | 'PARTIAL' | 'EMPTY' | 'BLOCKED';

export interface GoldenCohortContext {
  process_code: string;
  product_code: string | null;
  recipe_code: string | null;
  feed_family: string | null;
  load_band: string | null;
  season: string | null;
  utility_regime: string | null;
  catalyst_age_band: string | null;
  equipment_age_band: string | null;
  cycle_phase: string | null;
  active_train: string | null;
  operating_mode: string | null;
  load_value: number | null;
  cycle_phase_hours: number | null;
  sources: Partial<Record<GoldenCohortDimension, string>>;
}

export interface GoldenCohortReason {
  code: string;
  dimension?: GoldenCohortDimension;
  candidate_snapshot_id?: string;
  candidate_batch_id?: string;
  detail: string;
}

export interface GoldenCohortMember {
  snapshot_id: string;
  task_id: number;
  batch_id: string;
  batch_no: string;
  condition_distance: number;
  matched_dimensions: GoldenCohortDimension[];
}

export type GoldenCohortEnvelopeStatus = 'AVAILABLE' | 'INSUFFICIENT_SAMPLE' | 'INCOMPARABLE_UNIT';

export interface GoldenCohortFieldEnvelope {
  field_code: string;
  unit: string | null;
  status: GoldenCohortEnvelopeStatus;
  n: number;
  min: number | null;
  p10: number | null;
  p25: number | null;
  median: number | null;
  p75: number | null;
  p90: number | null;
  max: number | null;
  iqr: number | null;
  incomparable_units: string[];
}

export interface GoldenCohortReference {
  contract: typeof GOLDEN_COHORT_CONTRACT;
  source_task_id: number;
  source_batch_id: string;
  process_code: string;
  target_context: GoldenCohortContext;
  members: GoldenCohortMember[];
  selection_sha256: string;
}

export interface GoldenCohortSelection {
  contract: typeof GOLDEN_COHORT_CONTRACT;
  status: GoldenCohortStatus;
  source_snapshot_id: string;
  source_task_id: number;
  source_batch_id: string;
  process_code: string;
  target_context: GoldenCohortContext;
  members: GoldenCohortMember[];
  envelopes: GoldenCohortFieldEnvelope[];
  exclusion_reasons: GoldenCohortReason[];
  sample_batch_count: number;
  reference: GoldenCohortReference | null;
  selection_sha256: string | null;
}

export interface GoldenCohortResolveFailure {
  ok: false;
  status: 'BLOCKED' | 'EMPTY';
  code: string;
  message: string;
}

export interface GoldenCohortResolveSuccess {
  ok: true;
  selection: GoldenCohortSelection;
}

export type GoldenCohortResolveResult = GoldenCohortResolveFailure | GoldenCohortResolveSuccess;

/** 哈希只覆盖可重放选择事实，不覆盖 selection_sha256 自身。 */
export function goldenCohortReferenceSha256(input: Omit<GoldenCohortReference, 'selection_sha256'>): string {
  return contentSha256({
    contract: GOLDEN_COHORT_CONTRACT,
    source_task_id: input.source_task_id,
    source_batch_id: input.source_batch_id,
    process_code: input.process_code,
    target_context: input.target_context,
    members: [...input.members].sort((a, b) => a.snapshot_id.localeCompare(b.snapshot_id)),
  });
}

