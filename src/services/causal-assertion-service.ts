import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { getDatabase } from '../main/database';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import {
  CAUSAL_ASSERTION_CONTRACT,
  CAUSAL_CLAIM_LEVELS,
  CAUSAL_EFFECT_DIRECTIONS,
  CAUSAL_EVIDENCE_FAMILIES,
  CAUSAL_REVIEW_STATUSES,
  type CausalAssertionInput,
  type CausalAssertionRevision,
  type CausalAssertionStatus,
  type CausalAssetScope,
  type CausalClaimLevel,
  type CausalEffect,
  type CausalEffectDirection,
  type CausalEvidenceFamily,
  type CausalReview,
  type CausalReviewStatus,
} from '../shared/contracts/causal-assertion';

interface CausalAssertionRow {
  revision_id: string;
  assertion_key: string;
  revision: number;
  process_code: string;
  asset_scope_json: string;
  parent_ref: string;
  child_ref: string;
  evidence_family: CausalEvidenceFamily;
  claim_level: CausalClaimLevel;
  lag_seconds: number | null;
  condition_codes_json: string;
  effect_json: string;
  data_hash: string;
  code_hash: string;
  confounders_json: string;
  negative_controls_json: string;
  review_json: string;
  supersedes_revision_id: string | null;
  status: CausalAssertionStatus;
  degradation_code: string | null;
  assertion_json: string;
  assertion_sha256: string;
  created_by: string;
  created_at: string;
}

const HASH64 = /^(?:sha256:)?[0-9a-f]{64}$/i;
const MAX_TEXT = 512;
const MAX_ARRAY_ITEMS = 256;

export class CausalAssertionServiceError extends Error {
  readonly errorCode: string;

  constructor(errorCode: string, message: string) {
    super(`${errorCode}: ${message}`);
    this.name = 'CausalAssertionServiceError';
    this.errorCode = errorCode;
  }
}

function text(value: unknown, label: string, required = true): string | null {
  const result = typeof value === 'string' ? value.trim() : '';
  if (required && !result) throw new CausalAssertionServiceError('INVALID_PARAM', `${label} 不能为空`);
  if (result.length > MAX_TEXT) throw new CausalAssertionServiceError('INVALID_PARAM', `${label} 超过 ${MAX_TEXT} 字符`);
  return result || null;
}

function enumValue<T extends string>(value: unknown, values: readonly T[], label: string): T {
  const result = text(value, label)!.toUpperCase() as T;
  if (!(values as readonly string[]).includes(result)) {
    throw new CausalAssertionServiceError('INVALID_PARAM', `${label} 取值不受支持：${result}`);
  }
  return result;
}

function list(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new CausalAssertionServiceError('INVALID_PARAM', `${label} 必须是数组`);
  if (value.length > MAX_ARRAY_ITEMS) throw new CausalAssertionServiceError('INVALID_PARAM', `${label} 项数超限`);
  const result = value.map((item, index) => text(item, `${label}[${index}]`)!).sort();
  if (new Set(result).size !== result.length) {
    throw new CausalAssertionServiceError('INVALID_PARAM', `${label} 不得包含重复项`);
  }
  return result;
}

function finite(value: unknown, label: string, nullable = false): number | null {
  if (value == null && nullable) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new CausalAssertionServiceError('INVALID_PARAM', `${label} 必须是有限数值`);
  }
  return value;
}

function hash(value: unknown, label: string): string {
  const result = text(value, label)!.toLowerCase();
  if (!HASH64.test(result)) {
    throw new CausalAssertionServiceError('INVALID_HASH', `${label} 必须是 64 位 sha256 摘要`);
  }
  return result.startsWith('sha256:') ? result.slice('sha256:'.length) : result;
}

function jsonObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CausalAssertionServiceError('INVALID_PARAM', `${label} 必须是 JSON 对象`);
  }
  return value as Record<string, unknown>;
}

function normalizeScope(value: unknown): CausalAssetScope {
  const source = jsonObject(value, 'asset_scope');
  return {
    site_codes: list(source.site_codes, 'asset_scope.site_codes'),
    unit_codes: list(source.unit_codes, 'asset_scope.unit_codes'),
    equipment_ids: list(source.equipment_ids, 'asset_scope.equipment_ids'),
    node_ids: list(source.node_ids, 'asset_scope.node_ids'),
    field_codes: list(source.field_codes, 'asset_scope.field_codes'),
  };
}

function normalizeEffect(value: unknown): CausalEffect {
  const source = jsonObject(value, 'effect');
  const direction = enumValue(source.direction, CAUSAL_EFFECT_DIRECTIONS, 'effect.direction');
  const estimate = finite(source.estimate, 'effect.estimate', true);
  const unit = text(source.unit, 'effect.unit', false);
  const semantics = text(source.semantics, 'effect.semantics')!;
  const rawInterval = source.interval;
  let interval: CausalEffect['interval'] = null;
  if (rawInterval != null) {
    const intervalObject = jsonObject(rawInterval, 'effect.interval');
    const low = finite(intervalObject.low, 'effect.interval.low', true);
    const high = finite(intervalObject.high, 'effect.interval.high', true);
    if (low == null && high == null) throw new CausalAssertionServiceError('INVALID_PARAM', 'effect.interval 不能全为空');
    if (low != null && high != null && low > high) {
      throw new CausalAssertionServiceError('INVALID_PARAM', 'effect.interval.low 不能大于 high');
    }
    interval = { low, high };
  }
  if (estimate != null && !unit) throw new CausalAssertionServiceError('UNIT_REQUIRED', 'effect.estimate 存在时必须提供 effect.unit');
  return { direction, estimate, unit, interval, semantics };
}

function normalizeReview(value: unknown): CausalReview {
  const source = jsonObject(value, 'review');
  const status = enumValue(source.status, CAUSAL_REVIEW_STATUSES, 'review.status');
  const reviewer = text(source.reviewer, 'review.reviewer', false);
  const reviewedAt = text(source.reviewed_at, 'review.reviewed_at', false);
  const note = text(source.note, 'review.note', false);
  if (reviewedAt && !Number.isFinite(Date.parse(reviewedAt))) {
    throw new CausalAssertionServiceError('INVALID_PARAM', 'review.reviewed_at 不是合法时间');
  }
  if (status === 'PENDING' && (reviewer || reviewedAt)) {
    throw new CausalAssertionServiceError('INVALID_REVIEW', 'PENDING 复核不得带 reviewer 或 reviewed_at');
  }
  if (status !== 'PENDING' && (!reviewer || !reviewedAt)) {
    throw new CausalAssertionServiceError('REVIEW_REQUIRED', '非 PENDING 复核必须带 reviewer 和 reviewed_at');
  }
  return { status, reviewer, reviewed_at: reviewedAt, note };
}

function parseJson<T>(value: string, label: string): T {
  try { return JSON.parse(value) as T; } catch { throw new CausalAssertionServiceError('CORRUPT_RECORD', `${label} 不是合法 JSON`); }
}

function latestRows(rows: CausalAssertionRow[]): CausalAssertionRow[] {
  const latest = new Map<string, CausalAssertionRow>();
  for (const row of rows) {
    const current = latest.get(row.assertion_key);
    if (!current || row.revision > current.revision) latest.set(row.assertion_key, row);
  }
  return [...latest.values()];
}

function revisionFromRow(row: CausalAssertionRow): CausalAssertionRevision {
  const body = parseJson<Record<string, unknown>>(row.assertion_json, 'assertion_json');
  return {
    contract: CAUSAL_ASSERTION_CONTRACT,
    assertion_key: row.assertion_key,
    process_code: row.process_code,
    asset_scope: parseJson<CausalAssetScope>(row.asset_scope_json, 'asset_scope_json'),
    parent_ref: row.parent_ref,
    child_ref: row.child_ref,
    evidence_family: row.evidence_family,
    claim_level: row.claim_level,
    lag_seconds: row.lag_seconds,
    condition_codes: parseJson<string[]>(row.condition_codes_json, 'condition_codes_json'),
    effect: parseJson<CausalEffect>(row.effect_json, 'effect_json'),
    data_hash: row.data_hash,
    code_hash: row.code_hash,
    confounders: parseJson<string[]>(row.confounders_json, 'confounders_json'),
    negative_controls: parseJson<string[]>(row.negative_controls_json, 'negative_controls_json'),
    review: parseJson<CausalReview>(row.review_json, 'review_json'),
    supersedes_revision_id: row.supersedes_revision_id,
    created_by: row.created_by,
    revision_id: row.revision_id,
    revision: row.revision,
    status: row.status,
    degradation_code: row.degradation_code,
    conflict_codes: Array.isArray(body.conflict_codes) ? body.conflict_codes.filter((v): v is string => typeof v === 'string') : [],
    assertion_sha256: row.assertion_sha256,
    created_at: row.created_at,
  };
}

export class CausalAssertionService {
  constructor(private readonly database?: Database.Database) {}

  private db(): Database.Database { return this.database ?? getDatabase(); }

  private normalize(input: CausalAssertionInput): CausalAssertionInput {
    if (!input || typeof input !== 'object') throw new CausalAssertionServiceError('INVALID_PARAM', '断言输入必须是对象');
    return {
      assertion_key: text(input.assertion_key, 'assertion_key')!,
      process_code: text(input.process_code, 'process_code')!,
      asset_scope: normalizeScope(input.asset_scope),
      parent_ref: text(input.parent_ref, 'parent_ref')!,
      child_ref: text(input.child_ref, 'child_ref')!,
      evidence_family: enumValue(input.evidence_family, CAUSAL_EVIDENCE_FAMILIES, 'evidence_family'),
      claim_level: enumValue(input.claim_level, CAUSAL_CLAIM_LEVELS, 'claim_level'),
      lag_seconds: finite(input.lag_seconds, 'lag_seconds', true),
      condition_codes: list(input.condition_codes, 'condition_codes'),
      effect: normalizeEffect(input.effect),
      data_hash: hash(input.data_hash, 'data_hash'),
      code_hash: hash(input.code_hash, 'code_hash'),
      confounders: list(input.confounders, 'confounders'),
      negative_controls: list(input.negative_controls, 'negative_controls'),
      review: normalizeReview(input.review),
      supersedes_revision_id: input.supersedes_revision_id == null ? null : text(input.supersedes_revision_id, 'supersedes_revision_id'),
      created_by: text(input.created_by, 'created_by')!,
    };
  }

  private validationProtocolComplete(input: CausalAssertionInput): boolean {
    return input.evidence_family === 'CAUSAL_VALIDATED'
      && input.claim_level === 'VALIDATED'
      && input.lag_seconds != null
      && input.confounders.length > 0
      && input.negative_controls.length > 0
      && input.review.status === 'APPROVED';
  }

  append(rawInput: CausalAssertionInput): CausalAssertionRevision {
    const input = this.normalize(rawInput);
    const db = this.db();
    const append = db.transaction(() => {
      const latest = db.prepare(`
        SELECT * FROM causal_assertion_revisions
        WHERE assertion_key=? ORDER BY revision DESC LIMIT 1
      `).get(input.assertion_key) as CausalAssertionRow | undefined;
      if (latest && input.supersedes_revision_id !== latest.revision_id) {
        throw new CausalAssertionServiceError('REVISION_SUPERSEDES_REQUIRED', '新修订必须 supersede 当前最新修订');
      }
      if (!latest && input.supersedes_revision_id != null) {
        throw new CausalAssertionServiceError('REVISION_SUPERSEDES_NOT_FOUND', '首个修订不得 supersede 不存在的记录');
      }
      const revision = latest ? latest.revision + 1 : 1;
      const relationRows = db.prepare(`
        SELECT * FROM causal_assertion_revisions
        WHERE process_code=? AND parent_ref=? AND child_ref=?
      `).all(input.process_code, input.parent_ref, input.child_ref) as CausalAssertionRow[];
      const conflicts = latestRows(relationRows)
        .filter(row => row.assertion_key !== input.assertion_key)
        .filter(row => {
          const effect = parseJson<CausalEffect>(row.effect_json, 'effect_json');
          return effect.direction !== 'UNKNOWN'
            && input.effect.direction !== 'UNKNOWN'
            && effect.direction !== input.effect.direction;
        })
        .map(() => 'CONFLICTING_EFFECT_DIRECTION');
      const conflictCodes = [...new Set(conflicts)];
      const protocolComplete = this.validationProtocolComplete(input);
      const requestedValidated = input.claim_level === 'VALIDATED' || input.evidence_family === 'CAUSAL_VALIDATED';
      let status: CausalAssertionStatus = protocolComplete ? 'VALIDATED' : 'RECORDED';
      let degradationCode: string | null = null;
      if (requestedValidated && !protocolComplete) {
        status = 'DEGRADED';
        degradationCode = 'VALIDATION_PROTOCOL_INCOMPLETE';
      }
      if (conflictCodes.length > 0) {
        status = 'DEGRADED';
        degradationCode = 'CONFLICTING_ASSERTION';
      }
      const revisionId = randomUUID();
      const body = {
        contract: CAUSAL_ASSERTION_CONTRACT,
        ...input,
        supersedes_revision_id: input.supersedes_revision_id ?? null,
        revision_id: revisionId,
        revision,
        status,
        degradation_code: degradationCode,
        conflict_codes: conflictCodes,
      };
      const assertionSha256 = contentSha256(body);
      const createdAt = new Date().toISOString();
      db.prepare(`
        INSERT INTO causal_assertion_revisions(
          revision_id, assertion_key, revision, process_code, asset_scope_json,
          parent_ref, child_ref, evidence_family, claim_level, lag_seconds,
          condition_codes_json, effect_json, data_hash, code_hash,
          confounders_json, negative_controls_json, review_json,
          supersedes_revision_id, status, degradation_code, assertion_json,
          assertion_sha256, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        revisionId, input.assertion_key, revision, input.process_code, JSON.stringify(input.asset_scope),
        input.parent_ref, input.child_ref, input.evidence_family, input.claim_level, input.lag_seconds,
        JSON.stringify(input.condition_codes), JSON.stringify(input.effect), input.data_hash, input.code_hash,
        JSON.stringify(input.confounders), JSON.stringify(input.negative_controls), JSON.stringify(input.review),
        input.supersedes_revision_id ?? null, status, degradationCode, JSON.stringify(body),
        assertionSha256, input.created_by, createdAt,
      );
      const row = db.prepare('SELECT * FROM causal_assertion_revisions WHERE revision_id=?').get(revisionId) as CausalAssertionRow | undefined;
      if (!row) throw new CausalAssertionServiceError('WRITE_FAILED', '因果断言写入后无法读取');
      return revisionFromRow(row);
    });
    return append();
  }

  getLatest(assertionKey: string): CausalAssertionRevision | null {
    const key = text(assertionKey, 'assertion_key')!;
    const row = this.db().prepare(`
      SELECT * FROM causal_assertion_revisions WHERE assertion_key=? ORDER BY revision DESC LIMIT 1
    `).get(key) as CausalAssertionRow | undefined;
    return row ? revisionFromRow(row) : null;
  }

  history(assertionKey: string): CausalAssertionRevision[] {
    const key = text(assertionKey, 'assertion_key')!;
    const rows = this.db().prepare(`
      SELECT * FROM causal_assertion_revisions WHERE assertion_key=? ORDER BY revision ASC
    `).all(key) as CausalAssertionRow[];
    return rows.map(revisionFromRow);
  }

  list(processCode?: string | null): CausalAssertionRevision[] {
    const db = this.db();
    const rows = processCode == null || processCode === ''
      ? db.prepare('SELECT * FROM causal_assertion_revisions ORDER BY process_code, parent_ref, child_ref, revision DESC').all() as CausalAssertionRow[]
      : db.prepare('SELECT * FROM causal_assertion_revisions WHERE process_code=? ORDER BY parent_ref, child_ref, revision DESC').all(text(processCode, 'process_code')!) as CausalAssertionRow[];
    return latestRows(rows).sort((left, right) => left.assertion_key.localeCompare(right.assertion_key)).map(revisionFromRow);
  }
}

export const causalAssertionService = new CausalAssertionService();
