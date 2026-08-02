import { contentSha256 } from './canonical-hash';

/** V6.2 O1：所有优化/What-if候选共享的约束编译结果。 */
export const CONSTRAINT_SET_CONTRACT = 'constraint_set.v2' as const;
export const CONSTRAINT_COMPILER_VERSION = 'v6.2-o1.1' as const;

export const CONSTRAINT_OPERATIONS = [
  'INSPECT',
  'WHAT_IF',
  'REVERSE',
  'GPBO',
  'STRATEGY_POINT',
] as const;
export type ConstraintOperation = typeof CONSTRAINT_OPERATIONS[number];

export const CONSTRAINT_KINDS = [
  'INDUSTRIAL_LIMIT',
  'FIELD_SAFE_RANGE',
  'EQUIPMENT_WORKSPACE',
  'INTERLOCK',
  'MV_WHITELIST',
  'STEP_LIMIT',
  'SLOPE_LIMIT',
  'CUMULATIVE_LIMIT',
  'UNIT_DIMENSION',
  'MASS_BALANCE',
  'ENERGY_BALANCE',
  'MECHANISM_DOMAIN',
  'CYCLE_MODE',
  'MONOTONICITY',
  'EXPRESSION_RULE',
  'OOD_EVIDENCE',
] as const;
export type ConstraintKind = typeof CONSTRAINT_KINDS[number];

export type ConstraintStatus = 'READY' | 'BLOCKED';
export type ConstraintSetStatus = 'READY' | 'DEGRADED' | 'BLOCKED';
export type ConstraintOperator = 'between' | 'min' | 'max' | 'delta_abs_max' | 'slope_abs_max' | 'expression' | 'membership' | 'monotonic';

export interface ConstraintSource {
  source_type: string;
  source_id: string;
  source_revision: string | null;
}

export interface ConstraintScope {
  process_code: string;
  field_codes: string[];
  node_id: string | null;
  cycle_id: number | null;
}

export interface CompiledConstraint {
  constraint_id: string;
  kind: ConstraintKind;
  hard: boolean;
  status: ConstraintStatus;
  scope: ConstraintScope;
  source: ConstraintSource;
  operator: ConstraintOperator;
  lower: number | null;
  upper: number | null;
  unit: string | null;
  dimension: string | null;
  expression: unknown | null;
  metadata: Record<string, string | number | boolean | null>;
  reason: string | null;
}

export interface ConstraintBound {
  field_code: string;
  lower: number;
  upper: number;
  unit: string | null;
  source_constraint_ids: string[];
}

export interface ConstraintSetAdapters {
  what_if: {
    bounds: Record<string, [number, number]>;
    limits: Array<{ field_code: string; min: number; max: number; unit: string | null }>;
  };
  reverse_inference: {
    feature_bounds: Record<string, [number, number]>;
    mv_whitelist: string[];
  };
  gpbo: {
    bounds: Record<string, [number, number]>;
    max_step_change: Record<string, number>;
    mechanism_constraints: Array<{ constraint_id: string; expr: unknown | null; hard: boolean; fields: string[] }>;
  };
  strategy_point: {
    mv_whitelist: string[];
    bounds: Record<string, [number, number]>;
    physical_constraints: Array<{ constraint_id: string; kind: ConstraintKind; fields: string[]; hard: boolean }>;
  };
}

export interface ConstraintSet {
  contract: typeof CONSTRAINT_SET_CONTRACT;
  compiler_version: typeof CONSTRAINT_COMPILER_VERSION;
  process_code: string;
  operation: ConstraintOperation;
  task_id: number | null;
  snapshot_ref: string | null;
  status: ConstraintSetStatus;
  constraints: CompiledConstraint[];
  mv_whitelist: string[];
  current_values: Record<string, number>;
  failure_codes: string[];
  warning_codes: string[];
  adapters: ConstraintSetAdapters;
  content_sha256: string;
}

/** 约束集的哈希不包含自身哈希字段，确保排序/重建可复现。 */
export function constraintSetSha256(value: Omit<ConstraintSet, 'content_sha256'>): string {
  return contentSha256(value);
}

export function withConstraintSetHash(value: Omit<ConstraintSet, 'content_sha256'>): ConstraintSet {
  return { ...value, content_sha256: constraintSetSha256(value) };
}
