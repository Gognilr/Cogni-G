/** 仅主进程本地结果；所有出境字段须另外经过受控投影。 */
import type { EnrichmentKind } from '../analysis-enrichment-kinds';
import type { RegisteredModelVersion } from '../model-registry-service';
export type Kind = Exclude<EnrichmentKind, 'material_balance'>;
export const KINDS: readonly Kind[] = ['reverse_range', 'local_gain', 'sampling_gap', 'root_cause', 'similar_batches'];
export const isWeighted = (kind: Kind) => kind === 'reverse_range' || kind === 'local_gain' || kind === 'sampling_gap';
export const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export type Numbers = Record<string, number>;
export interface Pin {
  registry: number;
  version: string;
  run: string;
  evidence: string;
  activated: string;
  approval: string;
}
export function pin(m: RegisteredModelVersion | null, pc: string): Pin | null {
  const proof = (m as (RegisteredModelVersion & { qualificationReceipt?: string })|null)?.qualificationReceipt;
  if (typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof)) return null;
  return m && m.status === 'active' && m.process_code === pc && Number.isSafeInteger(m.id) && m.id > 0
    && !!m.model_version && !!m.activated_at && /^[a-f0-9]{64}$/i.test(m.evidence_sha256)
    && typeof m.training_run_id === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$/.test(m.training_run_id)
    ? { registry:m.id, version:m.model_version, run:m.training_run_id, evidence:m.evidence_sha256, activated:m.activated_at, approval:proof } : null;
}
export interface Range { field: string; low: number; high: number }
export interface Gain { cluster?:{id:number;count:number}; field: string; target: string; elasticity: number; direction: 'POSITIVE'|'NEGATIVE'; level:'LOW'|'MEDIUM'|'HIGH' }
export interface Gap { field: string; band:'LOW'|'HIGH' }
export interface Link { field:string; symptom:string; weak:boolean }
export interface Similar { count: number }
export type Finding = Range|Gain|Gap|Link|Similar;
export interface Receipt {
  contract: 'background_analysis.v1';
  kind: Kind;
  task: number;
  process: string;
  input: string;
  model: Pin|null;
  rows: Finding[];
}

export function validFinding(kind: Kind, row: unknown): row is Finding {
  if (!record(row)) return false;
  if (kind === 'similar_batches') return finite(row.count) && Number.isInteger(row.count) && row.count >= 1 && row.count <= 5;
  if (typeof row.field !== 'string' || !row.field.trim()) return false;
  switch (kind) {
    case 'reverse_range': return finite(row.low) && finite(row.high) && row.low <= row.high;
    case 'local_gain': {
      if (typeof row.target !== 'string' || !row.target.trim() || !finite(row.elasticity) || row.elasticity === 0) return false;
      // 无量纲相对跨度：一倍及以上、十分之一及以上、不到十分之一。仅作描述，不充当质量门。
      if(row.cluster!==undefined&&(!record(row.cluster)||!finite(row.cluster.id)||!Number.isSafeInteger(row.cluster.id)
          ||!finite(row.cluster.count)||!Number.isSafeInteger(row.cluster.count)||row.cluster.id<0||row.cluster.id>=row.cluster.count)) return false;
      const grade = gainLevel(row.elasticity);
      return row.direction === (row.elasticity > 0 ? 'POSITIVE' : 'NEGATIVE') && row.level === grade;
    }
    case 'sampling_gap': return row.band === 'HIGH' || row.band === 'LOW';
    case 'root_cause': return typeof row.symptom === 'string' && !!row.symptom.trim() && typeof row.weak === 'boolean';
  }
}
export function gainLevel(value:number): Gain['level'] {
  return Math.abs(value) >= 1 ? 'HIGH' : Math.abs(value) >= 0.1 ? 'MEDIUM' : 'LOW';
}
export function validReceipt(value: unknown, kind: Kind): value is Receipt {
  return record(value) && value.contract === 'background_analysis.v1' && value.kind === kind
    && typeof value.process === 'string' && !!value.process.trim() && Number.isSafeInteger(value.task) && (value.task as number) > 0
    && typeof value.input === 'string' && /^[a-f0-9]{64}$/.test(value.input)
    && (isWeighted(kind) ? record(value.model) && typeof value.model.approval==='string'
        && /^[a-f0-9]{64}$/.test(value.model.approval) && typeof value.model.run==='string' && !!value.model.run
      : value.model===null)
    && Array.isArray(value.rows) && value.rows.length > 0 && value.rows.length <= 64
    && value.rows.every(row => validFinding(kind,row));
}
