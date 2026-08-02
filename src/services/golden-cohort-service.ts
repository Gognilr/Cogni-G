import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import {
  GOLDEN_COHORT_CONTRACT,
  GOLDEN_COHORT_DIMENSIONS,
  GOLDEN_COHORT_MIN_MEMBERS,
  goldenCohortReferenceSha256,
  type GoldenCohortContext,
  type GoldenCohortDimension,
  type GoldenCohortEnvelopeStatus,
  type GoldenCohortFieldEnvelope,
  type GoldenCohortMember,
  type GoldenCohortReason,
  type GoldenCohortReference,
  type GoldenCohortResolveResult,
  type GoldenCohortSelection,
} from '../shared/contracts/golden-cohort';

type JsonRecord = Record<string, unknown>;

interface SnapshotRow {
  snapshot_id: string;
  task_id: number;
  batch_id: string;
  process_code: string;
  task_process_code: string | null;
  task_batch_id: string | null;
  snapshot_contract_version: number;
  snapshot_status: string;
  derivation_source: string;
  snapshot_sha256: string | null;
  evidence_json: string;
  evidence_window_start: string | null;
  evidence_window_end: string | null;
  task_code: string;
  task_status: string;
  feedback_status: string | null;
  production_batch_id: string | null;
  runtime_mode: string | null;
  batch_no: string;
  batch_process_code: string;
  batch_status: string;
  product_code: string | null;
  batch_quality_grade: string | null;
  batch_start_time: string | null;
  batch_end_time: string | null;
}

interface ParsedSnapshot {
  row: SnapshotRow;
  content: JsonRecord;
}

interface NumericFact {
  value: number;
  unit: string | null;
}

interface FactSet {
  values: Map<string, NumericFact>;
  duplicateFields: Set<string>;
}

interface CandidateRow {
  id: number;
  task_id: number;
  production_batch_id: string | null;
  label: string | null;
  pinned_at: string;
}

export class GoldenCohortError extends Error {
  readonly errorCode: string;

  constructor(errorCode: string, message: string) {
    super(message);
    this.name = 'GoldenCohortError';
    this.errorCode = errorCode;
  }
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function record(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null;
}

function parseJson(value: string | null | undefined): JsonRecord | null {
  if (!value) return null;
  try { return record(JSON.parse(value)); } catch { return null; }
}

function numberValue(value: unknown): number | null {
  if (finite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function normalized(value: unknown): string | null {
  const raw = text(value);
  return raw ? raw.toLocaleLowerCase() : null;
}

function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function contentOf(parsed: ParsedSnapshot): JsonRecord {
  return parsed.content;
}

function consumerRefs(content: JsonRecord): JsonRecord {
  return record(content.consumer_refs) ?? {};
}

function goldenMatchContext(content: JsonRecord): JsonRecord {
  const refs = consumerRefs(content);
  return record(refs.golden_match_context) ?? record(refs.match_context) ?? {};
}

function readString(raw: JsonRecord, key: string): string | null {
  return text(raw[key]);
}

function readNumber(raw: JsonRecord, key: string): number | null {
  return numberValue(raw[key]);
}

function dimensionsEqual(left: GoldenCohortContext, right: GoldenCohortContext): boolean {
  return left.process_code === right.process_code
    && GOLDEN_COHORT_DIMENSIONS.every(key => normalized(left[key]) === normalized(right[key]));
}

function contextProjection(context: GoldenCohortContext): Omit<GoldenCohortContext, 'sources'> {
  return {
    process_code: context.process_code,
    product_code: context.product_code,
    recipe_code: context.recipe_code,
    feed_family: context.feed_family,
    load_band: context.load_band,
    season: context.season,
    utility_regime: context.utility_regime,
    catalyst_age_band: context.catalyst_age_band,
    equipment_age_band: context.equipment_age_band,
    cycle_phase: context.cycle_phase,
    active_train: context.active_train,
    operating_mode: context.operating_mode,
    load_value: context.load_value,
    cycle_phase_hours: context.cycle_phase_hours,
  };
}

function contextsEquivalent(left: GoldenCohortContext, right: GoldenCohortContext): boolean {
  const a = contextProjection(left);
  const b = contextProjection(right);
  return JSON.stringify(a) === JSON.stringify(b);
}

function quantile(sorted: number[], fraction: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

function emptyEnvelope(fieldCode: string, units: string[], status: GoldenCohortEnvelopeStatus): GoldenCohortFieldEnvelope {
  return {
    field_code: fieldCode,
    unit: units[0] ?? null,
    status,
    n: 0,
    min: null,
    p10: null,
    p25: null,
    median: null,
    p75: null,
    p90: null,
    max: null,
    iqr: null,
    incomparable_units: [...new Set(units)].sort(),
  };
}

export function goldenCohortMemberSnapshotIds(value: unknown): string[] {
  const ref = record(value);
  if (!ref || ref.contract !== GOLDEN_COHORT_CONTRACT || !Array.isArray(ref.members)) return [];
  return [...new Set(ref.members.map(item => text(record(item)?.snapshot_id)).filter((id): id is string => !!id))];
}

export class GoldenCohortService {
  constructor(private readonly defaultDb?: Database.Database) {}

  private db(database?: Database.Database): Database.Database {
    return database ?? this.defaultDb ?? getDatabase();
  }

  private loadSnapshot(snapshotId: string, database?: Database.Database): ParsedSnapshot {
    const id = text(snapshotId);
    if (!id) throw new GoldenCohortError('GOLDEN_SNAPSHOT_ID_REQUIRED', '黄金参照快照 ID 不能为空');
    const db = this.db(database);
    const row = db.prepare(`SELECT
        snapshot.id AS snapshot_id,
        snapshot.task_id,
        snapshot.batch_id,
        snapshot.process_code,
        snapshot.snapshot_contract_version,
        snapshot.snapshot_status,
        snapshot.derivation_source,
        snapshot.snapshot_sha256,
        snapshot.evidence_json,
        snapshot.evidence_window_start,
        snapshot.evidence_window_end,
        task.process_code AS task_process_code,
        task.production_batch_id AS task_batch_id,
        task.task_code,
        task.task_status,
        task.feedback_status,
        task.production_batch_id,
        task.runtime_mode,
        batch.batch_no,
        batch.process_code AS batch_process_code,
        batch.status AS batch_status,
        batch.product_code,
        batch.data_quality_grade AS batch_quality_grade,
        batch.start_time AS batch_start_time,
        batch.end_time AS batch_end_time
      FROM production_evidence_snapshots snapshot
      JOIN analysis_tasks task ON task.id=snapshot.task_id
      JOIN production_batches batch ON batch.id=snapshot.batch_id
      WHERE snapshot.id=?`).get(id) as SnapshotRow | undefined;
    if (!row) throw new GoldenCohortError('GOLDEN_SOURCE_SNAPSHOT_NOT_FOUND', `黄金参照快照 ${id} 不存在`);
    let content: JsonRecord;
    try {
      const parsed = JSON.parse(row.evidence_json) as unknown;
      content = record(parsed) ?? {};
    } catch {
      throw new GoldenCohortError('GOLDEN_SNAPSHOT_CONTENT_INVALID', `快照 ${id} 的 evidence_json 不可解析`);
    }
    return { row, content };
  }

  private assertUsableSnapshot(parsed: ParsedSnapshot, source = false): void {
    const row = parsed.row;
    if (Number(row.snapshot_contract_version) !== 2) {
      throw new GoldenCohortError('GOLDEN_SNAPSHOT_CONTRACT_UNSUPPORTED', `快照 ${row.snapshot_id} 不是 C1 v2`);
    }
    if (row.snapshot_status !== 'VALID') {
      throw new GoldenCohortError('GOLDEN_SNAPSHOT_NOT_VALID', `快照 ${row.snapshot_id} 当前状态不是 VALID`);
    }
    if (row.derivation_source !== 'SERVER_DB_FACTS') {
      throw new GoldenCohortError('GOLDEN_SNAPSHOT_NOT_AUTHORITATIVE', `快照 ${row.snapshot_id} 不是服务端权威事实`);
    }
    if (row.batch_status !== 'confirmed') {
      throw new GoldenCohortError('GOLDEN_BATCH_NOT_CONFIRMED', `批次 ${row.batch_id} 未确认`);
    }
    if (!row.process_code || row.process_code !== row.batch_process_code
      || !row.task_process_code || row.task_process_code !== row.process_code
      || row.task_batch_id !== row.batch_id || row.production_batch_id !== row.batch_id) {
      throw new GoldenCohortError('GOLDEN_SCOPE_MISMATCH', `快照 ${row.snapshot_id} 的任务、批次和工艺作用域不一致`);
    }
    if (parsed.content.contract !== GOLDEN_COHORT_CONTRACT && parsed.content.contract !== 'production_evidence_snapshot.v2') {
      if (source) throw new GoldenCohortError('GOLDEN_SNAPSHOT_CONTENT_CONTRACT_INVALID', `快照 ${row.snapshot_id} 内容契约非法`);
    }
  }

  private uniqueWindowType(row: SnapshotRow, database?: Database.Database): string | null {
    const db = this.db(database);
    const starts = row.evidence_window_start;
    const ends = row.evidence_window_end;
    if (!starts || !ends) return null;
    const rows = db.prepare(`SELECT DISTINCT window_type
      FROM batch_process_windows
      WHERE batch_id=? AND process_code=? AND window_end>=? AND window_start<=? AND trim(window_type)<>''`)
      .all(row.batch_id, row.process_code, starts, ends) as Array<{ window_type: string }>;
    const types = [...new Set(rows.map(item => text(item.window_type)).filter((value): value is string => !!value))];
    return types.length === 1 ? types[0] : null;
  }

  private materialFamily(row: SnapshotRow, database?: Database.Database): string | null {
    const db = this.db(database);
    const rows = db.prepare(`SELECT DISTINCT lot.material_code
      FROM batch_material_links link JOIN material_lots lot ON lot.id=link.material_lot_id
      WHERE link.batch_id=? AND trim(lot.material_code)<>'' ORDER BY lot.material_code`).all(row.batch_id) as Array<{ material_code: string }>;
    const values = rows.map(item => text(item.material_code)).filter((value): value is string => !!value);
    return values.length > 0 ? values.join('|') : null;
  }

  private resolveContext(parsed: ParsedSnapshot, database?: Database.Database): GoldenCohortContext {
    const { row, content } = parsed;
    const raw = goldenMatchContext(content);
    const cycle = record(content.cycle_context) ?? {};
    const sources: Partial<Record<GoldenCohortDimension, string>> = {};
    const pick = (key: GoldenCohortDimension, fallback: string | null, fallbackSource: string): string | null => {
      const explicit = readString(raw, key);
      if (explicit) { sources[key] = 'SNAPSHOT_CONSUMER_REF'; return explicit; }
      if (fallback) sources[key] = fallbackSource;
      return fallback;
    };
    const product = pick('product_code', text(row.product_code), 'PRODUCTION_BATCH');
    const feedFamily = pick('feed_family', this.materialFamily(row, database), 'BATCH_MATERIAL_CODES');
    const loadBand = pick('load_band', this.uniqueWindowType(row, database), 'BATCH_PROCESS_WINDOW_TYPE');
    const cyclePhase = pick('cycle_phase', readString(cycle, 'cycle_phase') ?? readString(cycle, 'cycle_type'), 'CYCLE_CONTEXT');
    const cycleHours = readNumber(raw, 'cycle_phase_hours') ?? readNumber(cycle, 'cycle_phase_hours');
    if (cycleHours != null && !sources.cycle_phase) sources.cycle_phase = 'CYCLE_CONTEXT';
    return {
      process_code: row.process_code,
      product_code: product,
      recipe_code: pick('recipe_code', null, 'NONE'),
      feed_family: feedFamily,
      load_band: loadBand,
      season: pick('season', null, 'NONE'),
      utility_regime: pick('utility_regime', null, 'NONE'),
      catalyst_age_band: pick('catalyst_age_band', null, 'NONE'),
      equipment_age_band: pick('equipment_age_band', null, 'NONE'),
      cycle_phase: cyclePhase,
      active_train: pick('active_train', null, 'NONE'),
      operating_mode: pick('operating_mode', null, 'NONE'),
      load_value: readNumber(raw, 'load_value'),
      cycle_phase_hours: cycleHours,
      sources,
    };
  }

  private missingTargetReasons(context: GoldenCohortContext): GoldenCohortReason[] {
    return GOLDEN_COHORT_DIMENSIONS.filter(key => !text(context[key])).map(key => ({
      code: 'TARGET_CONDITION_MISSING', dimension: key,
      detail: `目标快照缺少黄金匹配维度 ${key}，不建立默认 cohort`,
    }));
  }

  private candidateAdmission(parsed: ParsedSnapshot, database?: Database.Database): GoldenCohortReason[] {
    const db = this.db(database);
    const row = parsed.row;
    const reasons: GoldenCohortReason[] = [];
    const pin = db.prepare(`SELECT 1 FROM golden_batches
      WHERE task_id=? AND production_batch_id=? AND is_active=1`).get(row.task_id, row.batch_id);
    if (!pin) reasons.push({ code: 'GOLDEN_NOT_ACTIVE_PIN', candidate_snapshot_id: row.snapshot_id, candidate_batch_id: row.batch_id, detail: '候选任务没有与生产批次一致的 active golden_batches 钉定' });

    const facts = this.factSet(parsed.content);
    if (facts.values.size === 0) reasons.push({ code: 'GOLDEN_FACTS_MISSING', candidate_snapshot_id: row.snapshot_id, candidate_batch_id: row.batch_id, detail: '候选快照没有可用数值事实' });
    if (facts.duplicateFields.size > 0) reasons.push({ code: 'GOLDEN_FACTS_AMBIGUOUS', candidate_snapshot_id: row.snapshot_id, candidate_batch_id: row.batch_id, detail: `候选快照字段重复：${[...facts.duplicateFields].sort().join(',')}` });

    const dataQuality = record(parsed.content.data_quality) ?? {};
    const grade = text(dataQuality.batch_grade) ?? row.batch_quality_grade;
    if (!grade || !['A', 'B'].includes(grade.toUpperCase())) {
      reasons.push({ code: 'GOLDEN_DATA_QUALITY_INSUFFICIENT', candidate_snapshot_id: row.snapshot_id, candidate_batch_id: row.batch_id, detail: '数据质量等级必须为 A/B' });
    }
    const factQuality = Array.isArray(dataQuality.fact_quality) ? dataQuality.fact_quality : [];
    if (factQuality.some(item => {
      const value = record(item);
      return value && (!['A', 'B'].includes(String(value.quality_grade || '').toUpperCase())
        || !['VERIFIED', 'CONFIRMED', 'ACCEPTED'].includes(String(value.verification_status || '').toUpperCase()));
    })) {
      reasons.push({ code: 'GOLDEN_FACT_QUALITY_UNVERIFIED', candidate_snapshot_id: row.snapshot_id, candidate_batch_id: row.batch_id, detail: '关键事实存在未验证或低质量项' });
    }

    const productCount = Number((db.prepare(`SELECT COUNT(*) AS n FROM task_product_result_values
      WHERE task_id=? AND COALESCE(actual_value_number,current_value_number) IS NOT NULL`).get(row.task_id) as { n: number }).n);
    if (productCount <= 0) reasons.push({ code: 'GOLDEN_PRODUCT_RESULT_MISSING', candidate_snapshot_id: row.snapshot_id, candidate_batch_id: row.batch_id, detail: '没有已回写的产品质量实绩' });
    if (!['feedback_completed', 'review_completed', 'archived'].includes(row.task_status)
      || !['completed', 'approved', 'closed'].includes(String(row.feedback_status || '').toLowerCase())) {
      reasons.push({ code: 'GOLDEN_FEEDBACK_INCOMPLETE', candidate_snapshot_id: row.snapshot_id, candidate_batch_id: row.batch_id, detail: '执行反馈未完成或任务尚未复核完成' });
    }

    const admission = record(consumerRefs(parsed.content).golden_admission);
    const requiredAdmission: Array<[string, string[], string]> = [
      ['data_quality_status', ['PASS', 'PASSED', 'QUALIFIED'], '数据质量准入'],
      ['balance_status', ['PASS', 'PASSED', 'QUALIFIED'], '衡算准入'],
      ['safety_status', ['PASS', 'PASSED', 'QUALIFIED'], '安全准入'],
      ['economic_status', ['EXPLAINABLE', 'PASS', 'PASSED', 'QUALIFIED', 'CONFIRMED'], '经济口径'],
      ['anomaly_status', ['CLOSED', 'NONE', 'PASS', 'PASSED'], '异常关闭状态'],
      ['authenticity_status', ['VERIFIED', 'CONFIRMED', 'PASS'], '真实性标记'],
    ];
    if (!admission) {
      reasons.push({ code: 'GOLDEN_ADMISSION_METADATA_MISSING', candidate_snapshot_id: row.snapshot_id, candidate_batch_id: row.batch_id, detail: '缺少 balance/safety/economic/异常/真实性准入记录' });
    } else {
      for (const [key, allowed, label] of requiredAdmission) {
        const value = text(admission[key]);
        if (!value || !allowed.includes(value.toUpperCase())) {
          reasons.push({ code: `GOLDEN_${key.toUpperCase()}_BLOCKED`, candidate_snapshot_id: row.snapshot_id, candidate_batch_id: row.batch_id, detail: `${label}未达到可解释准入：${value || 'MISSING'}` });
        }
      }
      const unresolved = numberValue(admission.unresolved_anomaly_count);
      const closed = admission.anomalies_closed === true || ['CLOSED', 'NONE'].includes(String(admission.anomaly_status || '').toUpperCase());
      if ((unresolved != null && unresolved > 0) || !closed) {
        reasons.push({ code: 'GOLDEN_UNCLOSED_ANOMALY', candidate_snapshot_id: row.snapshot_id, candidate_batch_id: row.batch_id, detail: '存在未关闭异常或缺少关闭证据' });
      }
    }
    return reasons;
  }

  private factSet(content: JsonRecord): FactSet {
    const values = new Map<string, NumericFact>();
    const duplicateFields = new Set<string>();
    const facts = Array.isArray(content.facts) ? content.facts : [];
    for (const item of facts) {
      const value = record(item);
      const fieldCode = text(value?.field_code);
      const number = numberValue(value?.value);
      if (!fieldCode || number == null) continue;
      if (values.has(fieldCode)) { duplicateFields.add(fieldCode); continue; }
      values.set(fieldCode, { value: number, unit: text(value?.unit) });
    }
    return { values, duplicateFields };
  }

  private compareContext(target: GoldenCohortContext, candidate: GoldenCohortContext, snapshotId: string, batchId: string): GoldenCohortReason[] {
    const reasons: GoldenCohortReason[] = [];
    for (const key of GOLDEN_COHORT_DIMENSIONS) {
      if (!text(target[key])) {
        reasons.push({ code: 'TARGET_CONDITION_MISSING', dimension: key, candidate_snapshot_id: snapshotId, candidate_batch_id: batchId, detail: `目标缺少 ${key}` });
      } else if (!text(candidate[key])) {
        reasons.push({ code: 'CANDIDATE_CONDITION_MISSING', dimension: key, candidate_snapshot_id: snapshotId, candidate_batch_id: batchId, detail: `候选缺少 ${key}` });
      } else if (normalized(target[key]) !== normalized(candidate[key])) {
        reasons.push({ code: 'CONDITION_MISMATCH', dimension: key, candidate_snapshot_id: snapshotId, candidate_batch_id: batchId, detail: `${key} 与目标不一致` });
      }
    }
    return reasons;
  }

  private distance(target: GoldenCohortContext, candidate: GoldenCohortContext): number {
    let value = 0;
    if (target.load_value != null && candidate.load_value != null) value += Math.abs(target.load_value - candidate.load_value) / Math.max(1, Math.abs(target.load_value));
    if (target.cycle_phase_hours != null && candidate.cycle_phase_hours != null) value += Math.abs(target.cycle_phase_hours - candidate.cycle_phase_hours) / 24;
    return round(value);
  }

  private validHeadSnapshots(candidate: CandidateRow, processCode: string, database?: Database.Database): ParsedSnapshot[] {
    const db = this.db(database);
    const rows = db.prepare(`SELECT id FROM production_evidence_snapshots
      WHERE snapshot_contract_version=2 AND snapshot_status='VALID' AND superseded_by_snapshot_id IS NULL
        AND process_code=? AND task_id=? AND batch_id=? ORDER BY id`).all(processCode, candidate.task_id, candidate.production_batch_id) as Array<{ id: string }>;
    return rows.map(row => this.loadSnapshot(row.id, db));
  }

  private buildEnvelopes(members: ParsedSnapshot[]): GoldenCohortFieldEnvelope[] {
    const byField = new Map<string, Array<{ value: number; unit: string | null }>>();
    for (const member of members) {
      for (const [fieldCode, fact] of this.factSet(member.content).values) {
        const list = byField.get(fieldCode) ?? [];
        list.push(fact);
        byField.set(fieldCode, list);
      }
    }
    const result: GoldenCohortFieldEnvelope[] = [];
    for (const fieldCode of [...byField.keys()].sort()) {
      const values = byField.get(fieldCode) ?? [];
      const units = [...new Set(values.map(item => item.unit || ''))];
      if (units.length > 1) {
        result.push(emptyEnvelope(fieldCode, units.filter(Boolean), 'INCOMPARABLE_UNIT'));
        continue;
      }
      const sorted = values.map(item => item.value).filter(Number.isFinite).sort((a, b) => a - b);
      const p25 = quantile(sorted, 0.25);
      const p75 = quantile(sorted, 0.75);
      result.push({
        field_code: fieldCode,
        unit: units[0] || null,
        status: sorted.length >= GOLDEN_COHORT_MIN_MEMBERS ? 'AVAILABLE' : 'INSUFFICIENT_SAMPLE',
        n: sorted.length,
        min: sorted[0] ?? null,
        p10: quantile(sorted, 0.10),
        p25,
        median: quantile(sorted, 0.50),
        p75,
        p90: quantile(sorted, 0.90),
        max: sorted[sorted.length - 1] ?? null,
        iqr: p25 != null && p75 != null ? p75 - p25 : null,
        incomparable_units: [],
      });
    }
    return result;
  }

  private selection(input: {
    source: ParsedSnapshot;
    targetContext: GoldenCohortContext;
    members: GoldenCohortMember[];
    memberParsed: ParsedSnapshot[];
    reasons: GoldenCohortReason[];
  }): GoldenCohortSelection {
    const sortedMembers = [...input.members].sort((a, b) => a.condition_distance - b.condition_distance || a.snapshot_id.localeCompare(b.snapshot_id));
    const seed: Omit<GoldenCohortReference, 'selection_sha256'> = {
      contract: GOLDEN_COHORT_CONTRACT,
      source_task_id: input.source.row.task_id,
      source_batch_id: input.source.row.batch_id,
      process_code: input.source.row.process_code,
      target_context: input.targetContext,
      members: sortedMembers,
    };
    const hash = sortedMembers.length > 0 ? goldenCohortReferenceSha256(seed) : null;
    const reference = hash ? { ...seed, selection_sha256: hash } : null;
    const status = sortedMembers.length === 0 ? (input.reasons.length > 0 ? 'BLOCKED' : 'EMPTY')
      : sortedMembers.length < GOLDEN_COHORT_MIN_MEMBERS ? 'PARTIAL' : 'READY';
    return {
      contract: GOLDEN_COHORT_CONTRACT,
      status,
      source_snapshot_id: input.source.row.snapshot_id,
      source_task_id: input.source.row.task_id,
      source_batch_id: input.source.row.batch_id,
      process_code: input.source.row.process_code,
      target_context: input.targetContext,
      members: sortedMembers,
      envelopes: this.buildEnvelopes(input.memberParsed),
      exclusion_reasons: input.reasons,
      sample_batch_count: new Set(sortedMembers.map(item => item.batch_id)).size,
      reference,
      selection_sha256: hash,
    };
  }

  buildForSnapshot(snapshotId: string, database?: Database.Database): GoldenCohortSelection {
    const db = this.db(database);
    const source = this.loadSnapshot(snapshotId, db);
    this.assertUsableSnapshot(source, true);
    const targetContext = this.resolveContext(source, db);
    const targetReasons = this.missingTargetReasons(targetContext);
    if (targetReasons.length > 0) return this.selection({ source, targetContext, members: [], memberParsed: [], reasons: targetReasons });

    const candidates = db.prepare(`SELECT gb.id,gb.task_id,gb.production_batch_id,gb.label,gb.pinned_at
      FROM golden_batches gb JOIN analysis_tasks task ON task.id=gb.task_id
      WHERE gb.is_active=1 AND gb.production_batch_id IS NOT NULL AND task.process_code=?
      ORDER BY gb.id`).all(source.row.process_code) as CandidateRow[];
    const reasons: GoldenCohortReason[] = [];
    const members: GoldenCohortMember[] = [];
    const memberParsed: ParsedSnapshot[] = [];
    const seenBatches = new Set<string>();
    for (const candidate of candidates) {
      let snapshots: ParsedSnapshot[] = [];
      try { snapshots = this.validHeadSnapshots(candidate, source.row.process_code, db); }
      catch (error) {
        reasons.push({ code: 'GOLDEN_EVIDENCE_LOOKUP_FAILED', candidate_batch_id: candidate.production_batch_id ?? undefined, detail: (error as Error).message });
        continue;
      }
      if (snapshots.length === 0) {
        reasons.push({ code: 'GOLDEN_EVIDENCE_MISSING', candidate_batch_id: candidate.production_batch_id ?? undefined, detail: 'active 黄金任务没有唯一有效的 C1 v2 快照' });
        continue;
      }
      if (snapshots.length !== 1) {
        reasons.push({ code: 'GOLDEN_EVIDENCE_AMBIGUOUS', candidate_batch_id: candidate.production_batch_id ?? undefined, detail: 'active 黄金任务存在多个有效快照链头，拒绝按最新猜测' });
        continue;
      }
      const parsed = snapshots[0];
      try { this.assertUsableSnapshot(parsed); }
      catch (error) { reasons.push({ code: (error as GoldenCohortError).errorCode || 'GOLDEN_SNAPSHOT_INVALID', candidate_snapshot_id: parsed.row.snapshot_id, candidate_batch_id: parsed.row.batch_id, detail: (error as Error).message }); continue; }
      const admission = this.candidateAdmission(parsed, db);
      if (admission.length > 0) { reasons.push(...admission); continue; }
      const context = this.resolveContext(parsed, db);
      const mismatches = this.compareContext(targetContext, context, parsed.row.snapshot_id, parsed.row.batch_id);
      if (mismatches.length > 0) { reasons.push(...mismatches); continue; }
      if (seenBatches.has(parsed.row.batch_id)) {
        reasons.push({ code: 'GOLDEN_BATCH_REFERENCE_AMBIGUOUS', candidate_snapshot_id: parsed.row.snapshot_id, candidate_batch_id: parsed.row.batch_id, detail: '同一生产批次存在多个黄金任务，不能重复计入 cohort' });
        continue;
      }
      seenBatches.add(parsed.row.batch_id);
      members.push({
        snapshot_id: parsed.row.snapshot_id,
        task_id: parsed.row.task_id,
        batch_id: parsed.row.batch_id,
        batch_no: parsed.row.batch_no,
        condition_distance: this.distance(targetContext, context),
        matched_dimensions: [...GOLDEN_COHORT_DIMENSIONS],
      });
      memberParsed.push(parsed);
    }
    return this.selection({ source, targetContext, members, memberParsed, reasons });
  }

  resolveReference(sourceSnapshotId: string, rawReference: unknown, database?: Database.Database): GoldenCohortResolveResult {
    const db = this.db(database);
    let source: ParsedSnapshot;
    try {
      source = this.loadSnapshot(sourceSnapshotId, db);
      this.assertUsableSnapshot(source, true);
    } catch (error) {
      const e = error as GoldenCohortError;
      return { ok: false, status: 'BLOCKED', code: e.errorCode || 'GOLDEN_SOURCE_INVALID', message: e.message };
    }
    const ref = record(rawReference);
    if (!ref || ref.contract !== GOLDEN_COHORT_CONTRACT || !Array.isArray(ref.members)) {
      return { ok: false, status: 'BLOCKED', code: 'GOLDEN_COHORT_REFERENCE_INVALID', message: 'golden_cohort 引用契约或 members 非法' };
    }
    const rawTarget = record(ref.target_context);
    if (!rawTarget) return { ok: false, status: 'BLOCKED', code: 'GOLDEN_COHORT_TARGET_INVALID', message: 'golden_cohort.target_context 缺失' };
    const targetContext = this.resolveContext(source, db);
    const referenceTarget = rawTarget as unknown as GoldenCohortContext;
    if (!contextsEquivalent(targetContext, referenceTarget)
      || Number(ref.source_task_id) !== source.row.task_id
      || String(ref.source_batch_id) !== source.row.batch_id
      || String(ref.process_code) !== source.row.process_code) {
      return { ok: false, status: 'BLOCKED', code: 'GOLDEN_COHORT_SOURCE_MISMATCH', message: 'cohort 引用与当前 C1 快照的任务/批次/工艺/条件不一致' };
    }
    const members = ref.members.map(item => record(item)).filter((item): item is JsonRecord => !!item);
    if (members.length !== ref.members.length || members.length === 0) {
      return { ok: false, status: 'EMPTY', code: 'GOLDEN_COHORT_MEMBERS_EMPTY', message: 'cohort 没有可重放成员' };
    }
    const parsedMembers: ParsedSnapshot[] = [];
    const typedMembers: GoldenCohortMember[] = [];
    const seenBatches = new Set<string>();
    for (const rawMember of members) {
      const memberId = text(rawMember.snapshot_id);
      if (!memberId || seenBatches.has(String(rawMember.batch_id || ''))) {
        return { ok: false, status: 'BLOCKED', code: 'GOLDEN_COHORT_MEMBER_INVALID', message: 'cohort 成员 ID/批次重复或缺失' };
      }
      let parsed: ParsedSnapshot;
      try { parsed = this.loadSnapshot(memberId, db); this.assertUsableSnapshot(parsed); }
      catch (error) { const e = error as GoldenCohortError; return { ok: false, status: 'BLOCKED', code: e.errorCode || 'GOLDEN_MEMBER_INVALID', message: e.message }; }
      if (parsed.row.task_id === source.row.task_id || parsed.row.batch_id === source.row.batch_id || parsed.row.process_code !== source.row.process_code) {
        return { ok: false, status: 'BLOCKED', code: 'GOLDEN_COHORT_SAME_ORIGIN_OR_PROCESS', message: `cohort 成员 ${memberId} 与当前来源同源或跨工艺` };
      }
      if (String(rawMember.batch_id) !== parsed.row.batch_id || Number(rawMember.task_id) !== parsed.row.task_id) {
        return { ok: false, status: 'BLOCKED', code: 'GOLDEN_COHORT_MEMBER_IDENTITY_MISMATCH', message: `cohort 成员 ${memberId} 身份字段不一致` };
      }
      const admission = this.candidateAdmission(parsed, db);
      if (admission.length > 0) return { ok: false, status: 'BLOCKED', code: admission[0].code, message: admission[0].detail };
      const context = this.resolveContext(parsed, db);
      const mismatch = this.compareContext(targetContext, context, memberId, parsed.row.batch_id);
      if (mismatch.length > 0) return { ok: false, status: 'BLOCKED', code: mismatch[0].code, message: mismatch[0].detail };
      seenBatches.add(parsed.row.batch_id);
      typedMembers.push({
        snapshot_id: memberId,
        task_id: parsed.row.task_id,
        batch_id: parsed.row.batch_id,
        batch_no: parsed.row.batch_no,
        condition_distance: numberValue(rawMember.condition_distance) ?? this.distance(targetContext, context),
        matched_dimensions: [...GOLDEN_COHORT_DIMENSIONS],
      });
      parsedMembers.push(parsed);
    }
    const seed: Omit<GoldenCohortReference, 'selection_sha256'> = {
      contract: GOLDEN_COHORT_CONTRACT,
      source_task_id: source.row.task_id,
      source_batch_id: source.row.batch_id,
      process_code: source.row.process_code,
      target_context: referenceTarget,
      members: typedMembers,
    };
    const expectedHash = goldenCohortReferenceSha256(seed);
    if (text(ref.selection_sha256) !== expectedHash) {
      return { ok: false, status: 'BLOCKED', code: 'GOLDEN_COHORT_HASH_MISMATCH', message: 'cohort selection_sha256 与成员/条件事实不一致' };
    }
    const reference: GoldenCohortReference = { ...seed, selection_sha256: expectedHash };
    const selection = this.selection({ source, targetContext, members: typedMembers, memberParsed: parsedMembers, reasons: [] });
    return { ok: true, selection: { ...selection, reference, selection_sha256: expectedHash } };
  }
}

export const goldenCohortService = new GoldenCohortService();

