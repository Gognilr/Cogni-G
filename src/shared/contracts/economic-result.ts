/**
 * V6.2 I7：经济结果分层契约。
 *
 * 三层结果不是同一个“收益”字段的不同文案：估计、生产实绩和财务确认
 * 必须保留各自的证据来源与确认责任，缺证据时不得升格。
 */
import { contentSha256 } from './canonical-hash';

export const ECONOMIC_RESULT_CONTRACT = 'economic_result_layer.v1' as const;

export const ECONOMIC_RESULT_LAYERS = [
  'OPPORTUNITY_ESTIMATE',
  'PRODUCTION_ACTUAL',
  'FINANCE_CONFIRMED',
] as const;
export type EconomicResultLayer = (typeof ECONOMIC_RESULT_LAYERS)[number];

export const ECONOMIC_RESULT_KINDS = [
  'LOSS',
  'BENEFIT',
  'MARGIN',
] as const;
export type EconomicResultKind = (typeof ECONOMIC_RESULT_KINDS)[number];

export interface EconomicResultInput {
  task_id: number;
  layer: EconomicResultLayer;
  kind: EconomicResultKind;
  value: number;
  currency: string;
  components?: Record<string, number>;
  production_batch_id?: string | null;
  source_run_id?: string | null;
  evidence_snapshot_id?: string | null;
  basis: Record<string, unknown>;
  confirmed_by?: string | null;
  confirmation_evidence?: Record<string, unknown> | null;
}

export interface EconomicResultRecord extends EconomicResultInput {
  contract: typeof ECONOMIC_RESULT_CONTRACT;
  run_id: string;
  economic_result_json: string;
  economic_result_sha256: string;
  confirmed_at: string | null;
  created_at: string;
}

export function economicResultSha256(value: Omit<EconomicResultRecord, 'economic_result_sha256' | 'economic_result_json' | 'created_at'> & { confirmed_at?: string | null }): string {
  return contentSha256({
    contract: ECONOMIC_RESULT_CONTRACT,
    run_id: value.run_id,
    task_id: value.task_id,
    layer: value.layer,
    kind: value.kind,
    value: value.value,
    currency: value.currency,
    components: value.components || {},
    production_batch_id: value.production_batch_id || null,
    source_run_id: value.source_run_id || null,
    evidence_snapshot_id: value.evidence_snapshot_id || null,
    basis: value.basis,
    confirmed_by: value.confirmed_by || null,
    confirmed_at: value.confirmed_at || null,
  });
}
