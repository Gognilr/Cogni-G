/**
 * V6.2 W2：生产批次时间轴与回放。
 *
 * 回放的身份、工艺范围、证据窗和静态图谱全部来自同一 C1 snapshot 的
 * CanonicalContextIR/UI_REPLAY 投影。historian 原始点只在主进程内读取并分桶，
 * renderer 只能拿到聚合桶；事件、质量、化验、协调和黄金参照不按“最新”猜测。
 */
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import {
  GRAPH_REPLAY_CONTRACT,
  GRAPH_REPLAY_PROFILE,
  type GraphReplayBucket,
  type GraphReplayDiagnostic,
  type GraphReplayEvent,
  type GraphReplayGoldenLane,
  type GraphReplayGoldenPoint,
  type GraphReplayInput,
  type GraphReplayLabPoint,
  type GraphReplayMetricSeries,
  type GraphReplayQualityFlag,
  type GraphReplayReconciliationPoint,
  type GraphReplayStatus,
  type GraphReplayTimeline,
} from '../shared/contracts/graph-replay';
import { contextCompilerService } from './context-compiler-service';
import { FILE_EVIDENCE_KIND, FILE_EVIDENCE_LABEL, isFileEvidenceRef, loadFileEvidenceAuthority } from './file-evidence-snapshot-ref';
import { goldenCohortMemberSnapshotIds, goldenCohortService } from './golden-cohort-service';
import { createProcessHistorianReader } from './authorized-historian-reader';
import { wallTimeToEpochSeconds } from './historian-field-read-service';

type JsonRecord = Record<string, unknown>;

interface SnapshotAuthorityRow {
  snapshot_id: string;
  task_id: number;
  batch_id: string;
  process_code: string;
  task_process_code: string;
  task_batch_id: string;
  batch_no: string;
  batch_process_code: string;
  batch_status: string;
  snapshot_contract_version: number;
  snapshot_status: string;
  snapshot_sha256: string | null;
  evidence_window_start: string | null;
  evidence_window_end: string | null;
  evidence_timezone: string | null;
  derivation_source: string;
  evidence_json: string;
}

interface HistorianRow {
  field_code: string;
  sampled_at: string;
  value: number;
}

interface FieldMeta {
  field_code: string;
  field_name: string;
  role: string | null;
  unit: string | null;
  value_semantics: string | null;
}

interface ReconciliationRow {
  id: string;
  model_id: string;
  batch_id: string;
  residuals_json: string | null;
  adjusted_values_json: string | null;
  status: string;
  created_at: string;
  window_start: string | null;
  window_end: string | null;
  process_code: string;
}

export class GraphReplayError extends Error {
  readonly errorCode: string;

  constructor(errorCode: string, message: string) {
    super(message);
    this.name = 'GraphReplayError';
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

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function parseInstant(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** File snapshots keep historian wall-clock boundaries without a zone suffix. */
function parseFileEvidenceTime(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)) {
    try { return wallTimeToEpochSeconds(value) * 1000; } catch { return null; }
  }
  return parseInstant(value);
}

function iso(value: number): string {
  return new Date(value).toISOString();
}

function inWindow(value: unknown, start: number, end: number): boolean {
  const instant = parseInstant(value);
  return instant !== null && instant >= start && instant <= end;
}

function overlaps(startValue: unknown, endValue: unknown, start: number, end: number): boolean {
  const eventStart = parseInstant(startValue);
  const eventEnd = parseInstant(endValue) ?? eventStart;
  return eventStart !== null && eventEnd !== null && eventEnd >= start && eventStart <= end;
}

function hasTable(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function hasColumn(db: Database.Database, table: string, name: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(row => row.name === name);
}

function jsonStringArray(value: unknown): string[] {
  return [...new Set(array(value)
    .map(item => typeof item === 'string' ? item.trim() : '')
    .filter(Boolean))];
}

function numericArray(value: unknown): Array<number | null> {
  return array(value).map(item => finite(item) ? item : null);
}

function labelsArray(value: unknown): string[] {
  return array(value).map(item => typeof item === 'string' ? item.trim() : '');
}

function readRefs(content: JsonRecord): JsonRecord {
  const direct = record(content.refs);
  const consumer = record(content.consumer_refs);
  return { ...(direct ?? {}), ...(consumer ?? {}) };
}

function readReconciliationIds(content: JsonRecord): string[] {
  const ids = new Set<string>();
  for (const item of array(content.reconciliation_refs)) {
    const row = record(item);
    const id = text(row?.run_id);
    if (id) ids.add(id);
  }
  const refs = readRefs(content);
  for (const key of ['reconciliation_run_ids', 'reconciliation_run_id']) {
    const raw = refs[key];
    if (Array.isArray(raw)) jsonStringArray(raw).forEach(id => ids.add(id));
    else {
      const id = text(raw);
      if (id) ids.add(id);
    }
  }
  return [...ids].sort();
}

function readGoldenSnapshotId(content: JsonRecord): string | null {
  const refs = readRefs(content);
  return text(refs.golden_evidence_snapshot_id)
    ?? text(record(refs.golden_reference)?.snapshot_id)
    ?? text(record(content.golden_reference)?.snapshot_id);
}

function readGoldenCohort(content: JsonRecord): unknown {
  return readRefs(content).golden_cohort;
}

function boundedBucketCount(value: unknown): number {
  if (!Number.isSafeInteger(value)) return 120;
  return Math.max(8, Math.min(300, value as number));
}

function loadAuthority(db: Database.Database, snapshotId: string): SnapshotAuthorityRow {
  const id = typeof snapshotId === 'string' ? snapshotId.trim() : '';
  if (!id) throw new GraphReplayError('SNAPSHOT_ID_REQUIRED', '必须选择权威生产证据快照');
  const row = db.prepare(`SELECT
      snapshot.id AS snapshot_id,
      snapshot.task_id,
      snapshot.batch_id,
      snapshot.process_code,
      snapshot.snapshot_contract_version,
      snapshot.snapshot_status,
      snapshot.snapshot_sha256,
      snapshot.evidence_window_start,
      snapshot.evidence_window_end,
      snapshot.evidence_timezone,
      snapshot.derivation_source,
      snapshot.evidence_json,
      task.process_code AS task_process_code,
      task.production_batch_id AS task_batch_id,
      batch.batch_no,
      batch.process_code AS batch_process_code,
      batch.status AS batch_status
    FROM production_evidence_snapshots snapshot
    JOIN analysis_tasks task ON task.id=snapshot.task_id
    JOIN production_batches batch ON batch.id=snapshot.batch_id
    WHERE snapshot.id=?`).get(id) as SnapshotAuthorityRow | undefined;
  if (!row) throw new GraphReplayError('EVIDENCE_SNAPSHOT_NOT_FOUND', '生产证据快照不存在');
  if (Number(row.snapshot_contract_version) !== 2) {
    throw new GraphReplayError('EVIDENCE_SNAPSHOT_CONTRACT_UNSUPPORTED', '时间轴回放只接受 C1 v2 权威快照');
  }
  if (row.snapshot_status !== 'VALID') {
    throw new GraphReplayError('EVIDENCE_SNAPSHOT_NOT_REPLAYABLE', `证据快照状态 ${row.snapshot_status} 不允许回放`);
  }
  if (row.derivation_source !== 'SERVER_DB_FACTS') {
    throw new GraphReplayError('EVIDENCE_SNAPSHOT_NOT_AUTHORITATIVE', '证据快照不是服务端权威事实推导');
  }
  if (String(row.batch_status).toLowerCase() !== 'confirmed') {
    throw new GraphReplayError('PRODUCTION_BATCH_NOT_CONFIRMED', '生产批次未确认或已失效');
  }
  if (!row.batch_id || row.task_batch_id !== row.batch_id || row.task_process_code !== row.batch_process_code
    || row.process_code !== row.batch_process_code) {
    throw new GraphReplayError('SNAPSHOT_SCOPE_MISMATCH', '快照、任务、批次与工艺作用域不一致');
  }
  if (parseInstant(row.evidence_window_start) === null || parseInstant(row.evidence_window_end) === null
    || parseInstant(row.evidence_window_start)! >= parseInstant(row.evidence_window_end)!) {
    throw new GraphReplayError('EVIDENCE_WINDOW_INVALID', '权威证据窗缺失或边界无效');
  }
  if (!text(row.evidence_timezone)) {
    throw new GraphReplayError('EVIDENCE_TIMEZONE_INVALID', '权威证据窗缺少时区');
  }
  return row;
}

function selectedWindow(
  authority: SnapshotAuthorityRow,
  input: GraphReplayInput,
): { evidenceStart: number; evidenceEnd: number; start: number; end: number } {
  const evidenceStart = parseInstant(authority.evidence_window_start)!;
  const evidenceEnd = parseInstant(authority.evidence_window_end)!;
  const hasStart = input.windowStart != null;
  const hasEnd = input.windowEnd != null;
  if (hasStart !== hasEnd) {
    throw new GraphReplayError('REPLAY_WINDOW_BOUNDS_REQUIRED', '回放视口必须同时提供开始和结束时间');
  }
  const start = hasStart ? parseInstant(input.windowStart) : evidenceStart;
  const end = hasEnd ? parseInstant(input.windowEnd) : evidenceEnd;
  if (start === null || end === null || start >= end) {
    throw new GraphReplayError('REPLAY_WINDOW_INVALID', '回放视口时间边界无效');
  }
  if (start < evidenceStart || end > evidenceEnd) {
    throw new GraphReplayError('REPLAY_WINDOW_OUTSIDE_EVIDENCE', '回放视口不得超出权威证据窗');
  }
  return { evidenceStart, evidenceEnd, start, end };
}

function buildFieldMeta(compiled: ReturnType<typeof contextCompilerService.compile>): FieldMeta[] {
  const semantics = new Map(compiled.ir.semantics.fields.map(field => [field.field_code, field]));
  const order = new Map<string, number>();
  for (const binding of compiled.ir.graph_revision.field_bindings) {
    if (!order.has(binding.field_code)) order.set(binding.field_code, binding.sort_order);
  }
  const codes = new Set<string>([
    ...compiled.ir.graph_revision.field_bindings.map(binding => binding.field_code),
    ...compiled.ir.facts.map(fact => fact.field_code),
  ]);
  return [...codes].sort((left, right) => (order.get(left) ?? Number.MAX_SAFE_INTEGER) - (order.get(right) ?? Number.MAX_SAFE_INTEGER) || left.localeCompare(right))
    .map(fieldCode => {
      const field = semantics.get(fieldCode);
      return {
        field_code: fieldCode,
        field_name: fieldCode,
        role: field?.decision_role ?? null,
        unit: field?.canonical_unit ?? null,
        value_semantics: field?.value_semantics ?? null,
      };
    });
}

function bucketRange(start: number, end: number, count: number, index: number): { start: string; end: string } {
  const span = end - start;
  const from = start + span * index / count;
  const to = index === count - 1 ? end : start + span * (index + 1) / count;
  return { start: iso(from), end: iso(to) };
}

function aggregateField(
  rows: HistorianRow[],
  start: number,
  end: number,
  bucketCount: number,
): GraphReplayBucket[] {
  const buckets = new Map<number, { values: number[]; first: HistorianRow; last: HistorianRow; firstAt: number; lastAt: number }>();
  const span = end - start;
  for (const row of rows) {
    let at: number;
    try { at = wallTimeToEpochSeconds(row.sampled_at) * 1000; } catch { continue; }
    if (at < start || at > end || !finite(row.value)) continue;
    const index = Math.min(bucketCount - 1, Math.max(0, Math.floor((at - start) / span * bucketCount)));
    const current = buckets.get(index);
    if (!current) buckets.set(index, { values: [row.value], first: row, last: row, firstAt: at, lastAt: at });
    else {
      current.values.push(row.value);
      if (at < current.firstAt) { current.first = row; current.firstAt = at; }
      if (at >= current.lastAt) { current.last = row; current.lastAt = at; }
    }
  }
  return [...buckets.entries()].sort(([left], [right]) => left - right).map(([index, bucket]) => {
    const values = bucket.values;
    const first = bucket.first.value;
    const last = bucket.last.value;
    const { firstAt, lastAt } = bucket;
    const delta = last - first;
    const elapsedMinutes = Math.max(0, (lastAt - firstAt) / 60000);
    const range = bucketRange(start, end, bucketCount, index);
    return {
      index,
      start: range.start,
      end: range.end,
      first_at: bucket.first.sampled_at,
      last_at: bucket.last.sampled_at,
      min: Math.min(...values),
      max: Math.max(...values),
      first,
      last,
      delta,
      rate_per_minute: elapsedMinutes > 0 ? delta / elapsedMinutes : null,
      n: values.length,
    };
  });
}

function readCanonicalHistorianRows(
  db: Database.Database,
  processCode: string,
  fieldCodes: readonly string[],
  start: string,
  end: string,
  limit: number,
): { rows: HistorianRow[]; truncated: boolean } {
  // Graph replay is a user-facing display path. It may show explicitly registered
  // synthetic demo origins, while task/training purposes remain production-only.
  const reader = createProcessHistorianReader(db, { processCode, purpose: 'display' });
  const rows: HistorianRow[] = [];
  for (const fieldCode of fieldCodes) {
    let cursor: string | undefined;
    do {
      const pageSize = Math.min(1000, Math.max(1, limit - rows.length));
      const page = reader.readFieldSeries({ fieldCode, start, end, pageSize, cursor });
      for (const point of page.points) rows.push({ field_code: point.fieldCode, sampled_at: point.sampledAt, value: point.value });
      if (rows.length >= limit) return { rows, truncated: page.hasMore || fieldCodes.indexOf(fieldCode) < fieldCodes.length - 1 };
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }
  return { rows, truncated: false };
}

function snapshotFactBuckets(
  facts: Array<{ field_code: string; value: unknown; unit: string | null; observed_at: string | null }>,
  start: number,
  end: number,
  bucketCount: number,
): Map<string, GraphReplayBucket[]> {
  const out = new Map<string, GraphReplayBucket[]>();
  for (const fact of facts) {
    if (!finite(fact.value) || (fact.observed_at && !inWindow(fact.observed_at, start, end))) continue;
    const at = fact.observed_at && parseInstant(fact.observed_at) !== null ? parseInstant(fact.observed_at)! : end;
    const index = Math.min(bucketCount - 1, Math.max(0, Math.floor((at - start) / (end - start) * bucketCount)));
    const range = bucketRange(start, end, bucketCount, index);
    out.set(fact.field_code, [{
      index,
      start: range.start,
      end: range.end,
      first_at: fact.observed_at,
      last_at: fact.observed_at,
      min: fact.value,
      max: fact.value,
      first: fact.value,
      last: fact.value,
      delta: 0,
      rate_per_minute: null,
      n: 1,
    }]);
  }
  return out;
}

function eventLane(
  events: Array<{ event_id: string; type: string; start: string; end: string | null; severity: string; source: string }>,
  start: number,
  end: number,
): GraphReplayEvent[] {
  return events.filter(event => overlaps(event.start, event.end, start, end)).map(event => ({
    event_id: event.event_id,
    event_type: event.type,
    severity: event.severity,
    started_at: event.start,
    ended_at: event.end,
    affected_node_ids: [],
    description: null,
    source: event.source,
    task_id: null,
  }));
}

function reconciliationLane(
  db: Database.Database,
  authority: SnapshotAuthorityRow,
  content: JsonRecord,
  start: number,
  end: number,
  diagnostics: GraphReplayDiagnostic[],
): GraphReplayReconciliationPoint[] {
  const ids = readReconciliationIds(content);
  if (ids.length === 0) {
    diagnostics.push({ code: 'RECONCILIATION_NOT_REFERENCED', message: '快照没有显式引用协调运行，未猜测最新运行' });
    return [];
  }
  if (!hasTable(db, 'reconciliation_runs') || !hasTable(db, 'reconciliation_models')) {
    diagnostics.push({ code: 'RECONCILIATION_SCHEMA_MISSING', message: '协调运行或模型表不存在，回放仅保留其他证据 lane' });
    return [];
  }
  const hasWindowStart = hasColumn(db, 'reconciliation_runs', 'window_start');
  const hasWindowEnd = hasColumn(db, 'reconciliation_runs', 'window_end');
  const query = db.prepare(`SELECT run.id,run.model_id,run.batch_id,run.residuals_json,run.adjusted_values_json,
      run.status,run.created_at,${hasWindowStart ? 'run.window_start' : 'NULL'} AS window_start,
      ${hasWindowEnd ? 'run.window_end' : 'NULL'} AS window_end,model.process_code
    FROM reconciliation_runs run JOIN reconciliation_models model ON model.id=run.model_id
    WHERE run.id=?`);
  const out: GraphReplayReconciliationPoint[] = [];
  for (const id of ids) {
    const row = query.get(id) as ReconciliationRow | undefined;
    if (!row || row.batch_id !== authority.batch_id || row.process_code !== authority.process_code) {
      diagnostics.push({ code: 'RECONCILIATION_REFERENCE_INVALID', message: `协调运行 ${id} 不属于当前批次/工艺，已忽略` });
      continue;
    }
    const atValue = row.window_end ?? row.created_at;
    if (!inWindow(atValue, start, end)) continue;
    const residuals = parseJson(row.residuals_json);
    const adjusted = parseJson(row.adjusted_values_json);
    const residualLabels = labelsArray(residuals?.labels);
    const adjustmentLabels = labelsArray(adjusted?.labels);
    const formalResiduals = numericArray(residuals?.residuals ?? residuals?.u_hat);
    const zScores = numericArray(residuals?.z_scores);
    const adjustments = numericArray(adjusted?.adjustments);
    if ((formalResiduals.length > 0 || zScores.length > 0) && residualLabels.length === 0) {
      diagnostics.push({ code: 'RECONCILIATION_RESIDUAL_LABELS_MISSING', message: `协调运行 ${id} 缺正式残差 labels，未猜数组下标` });
    }
    if (adjustments.length > 0 && adjustmentLabels.length === 0) {
      diagnostics.push({ code: 'RECONCILIATION_ADJUSTMENT_LABELS_MISSING', message: `协调运行 ${id} 缺调整量 labels，未猜数组下标` });
    }
    const fields = new Set([...residualLabels, ...adjustmentLabels].filter(Boolean));
    for (const fieldCode of fields) {
      const ri = residualLabels.indexOf(fieldCode);
      const ai = adjustmentLabels.indexOf(fieldCode);
      const residual = ri >= 0 ? formalResiduals[ri] ?? null : null;
      const z = ri >= 0 ? zScores[ri] ?? null : null;
      const adjustment = ai >= 0 ? adjustments[ai] ?? null : null;
      out.push({
        run_id: row.id,
        field_code: fieldCode,
        at: atValue,
        adjustment,
        residual,
        residual_zscore: z,
        status: adjustment != null && (residual != null || z != null) ? row.status || 'AVAILABLE' : 'PARTIAL_VALUE_UNAVAILABLE',
        source: 'RECONCILIATION_RUN',
      });
    }
  }
  return out;
}

function taskValues(db: Database.Database, taskId: number, fields: Set<string>): Map<string, { value: number; unit: string | null }> {
  const out = new Map<string, { value: number; unit: string | null }>();
  const put = (fieldCode: unknown, value: unknown, unit: unknown): void => {
    if (typeof fieldCode !== 'string' || !fields.has(fieldCode) || !finite(value)) return;
    if (!out.has(fieldCode)) out.set(fieldCode, { value, unit: text(unit) });
  };
  if (hasTable(db, 'task_process_metric_values')) {
    const rows = db.prepare('SELECT field_code,actual_value AS value,unit FROM task_process_metric_values WHERE task_id=? AND actual_value IS NOT NULL ORDER BY id').all(taskId) as Array<Record<string, unknown>>;
    rows.forEach(row => put(row.field_code, row.value, row.unit));
  }
  if (hasTable(db, 'task_raw_material_metric_values')) {
    const rows = db.prepare('SELECT field_code,value_number AS value,unit FROM task_raw_material_metric_values WHERE task_id=? AND value_number IS NOT NULL ORDER BY id').all(taskId) as Array<Record<string, unknown>>;
    rows.forEach(row => put(row.field_code, row.value, row.unit));
  }
  if (hasTable(db, 'task_product_result_values')) {
    const rows = db.prepare('SELECT field_code,COALESCE(actual_value_number,current_value_number) AS value,unit FROM task_product_result_values WHERE task_id=? AND COALESCE(actual_value_number,current_value_number) IS NOT NULL ORDER BY id').all(taskId) as Array<Record<string, unknown>>;
    rows.forEach(row => put(row.field_code, row.value, row.unit));
  }
  return out;
}

function goldenLane(
  db: Database.Database,
  authority: SnapshotAuthorityRow,
  content: JsonRecord,
  fields: FieldMeta[],
  currentValues: Map<string, { value: number; unit: string | null }>,
  diagnostics: GraphReplayDiagnostic[],
): GraphReplayGoldenLane {
  const cohortRef = readGoldenCohort(content);
  if (cohortRef !== undefined) {
    const resolved = goldenCohortService.resolveReference(authority.snapshot_id, cohortRef, db);
    if (!resolved.ok) {
      diagnostics.push({ code: resolved.code, message: resolved.message });
      return { status: 'INVALID_REFERENCE', snapshot_id: null, batch_id: null, batch_no: null, points: [] };
    }
    const envelopeByField = new Map(resolved.selection.envelopes.map(envelope => [envelope.field_code, envelope]));
    const points: GraphReplayGoldenPoint[] = [];
    for (const field of fields) {
      const envelope = envelopeByField.get(field.field_code);
      const current = currentValues.get(field.field_code);
      const usable = envelope?.status === 'AVAILABLE' && envelope.median != null;
      const comparable = usable && current && (!envelope?.unit || !current.unit || envelope.unit === current.unit);
      if (usable && current && !comparable) diagnostics.push({ code: 'GOLDEN_UNIT_MISMATCH', message: `字段 ${field.field_code} 与 cohort 包络单位不一致，未计算黄金差值` });
      points.push({
        field_code: field.field_code,
        value: usable ? envelope!.median : null,
        unit: envelope?.unit ?? field.unit,
        at: authority.evidence_window_end,
        delta: comparable ? current!.value - envelope!.median! : null,
        standardized_deviation: comparable && envelope!.iqr != null && envelope!.iqr > 0
          ? (current!.value - envelope!.median!) / envelope!.iqr : null,
      });
    }
    return {
      status: 'COHORT_AVAILABLE', snapshot_id: null, batch_id: null, batch_no: null, points,
      sample_batch_count: resolved.selection.sample_batch_count,
      selection_sha256: resolved.selection.selection_sha256,
    };
  }
  const snapshotId = readGoldenSnapshotId(content);
  if (!snapshotId) {
    diagnostics.push({ code: 'GOLDEN_NOT_REFERENCED', message: '快照没有显式黄金参照，未猜测最新黄金任务' });
    return { status: 'NOT_REFERENCED', snapshot_id: null, batch_id: null, batch_no: null, points: [] };
  }
  if (snapshotId === authority.snapshot_id) {
    diagnostics.push({ code: 'GOLDEN_SAME_ORIGIN', message: '黄金参照与当前快照同源，已阻断' });
    return { status: 'BLOCKED_SAME_ORIGIN', snapshot_id: snapshotId, batch_id: authority.batch_id, batch_no: authority.batch_no, points: [] };
  }
  let golden: SnapshotAuthorityRow;
  try { golden = loadAuthority(db, snapshotId); }
  catch {
    diagnostics.push({ code: 'GOLDEN_REFERENCE_INVALID', message: `黄金快照 ${snapshotId} 不可回放` });
    return { status: 'INVALID_REFERENCE', snapshot_id: snapshotId, batch_id: null, batch_no: null, points: [] };
  }
  if (golden.process_code !== authority.process_code) {
    diagnostics.push({ code: 'GOLDEN_PROCESS_MISMATCH', message: '黄金参照工艺不一致，已阻断比较' });
    return { status: 'PROCESS_MISMATCH', snapshot_id: golden.snapshot_id, batch_id: golden.batch_id, batch_no: golden.batch_no, points: [] };
  }
  if (golden.batch_id === authority.batch_id || golden.task_id === authority.task_id) {
    diagnostics.push({ code: 'GOLDEN_SAME_ORIGIN', message: '黄金参照批次或任务与当前来源相同，已阻断' });
    return { status: 'BLOCKED_SAME_ORIGIN', snapshot_id: golden.snapshot_id, batch_id: golden.batch_id, batch_no: golden.batch_no, points: [] };
  }
  if (!hasTable(db, 'golden_batches') || !db.prepare(`SELECT 1 FROM golden_batches
      WHERE task_id=? AND is_active=1 AND (production_batch_id IS NULL OR production_batch_id=?)`)
    .get(golden.task_id, golden.batch_id)) {
    diagnostics.push({ code: 'GOLDEN_NOT_PINNED', message: '黄金快照对应任务没有有效的 active golden_batches 钉定' });
    return { status: 'INVALID_REFERENCE', snapshot_id: golden.snapshot_id, batch_id: golden.batch_id, batch_no: golden.batch_no, points: [] };
  }
  const fieldSet = new Set(fields.map(field => field.field_code));
  const values = taskValues(db, golden.task_id, fieldSet);
  const points: GraphReplayGoldenPoint[] = [];
  for (const field of fields) {
    const value = values.get(field.field_code);
    const current = currentValues.get(field.field_code);
    const comparable = value && current && (!value.unit || !current.unit || value.unit === current.unit);
    if (value && current && !comparable) diagnostics.push({ code: 'GOLDEN_UNIT_MISMATCH', message: `字段 ${field.field_code} 单位不一致，未计算黄金差值` });
    points.push({
      field_code: field.field_code,
      value: value?.value ?? null,
      unit: value?.unit ?? field.unit,
      at: golden.evidence_window_end,
      delta: comparable ? current.value - value.value : null,
      standardized_deviation: null,
    });
  }
  return { status: 'AVAILABLE', snapshot_id: golden.snapshot_id, batch_id: golden.batch_id, batch_no: golden.batch_no, points };
}

function labLane(
  db: Database.Database,
  taskId: number,
  evidenceStart: number,
  selectedStart: number,
  selectedEnd: number,
): GraphReplayLabPoint[] {
  const out: GraphReplayLabPoint[] = [];
  if (hasTable(db, 'task_product_result_values')) {
    const rows = db.prepare(`SELECT field_code,field_name,
        COALESCE(actual_value_number,current_value_number) AS value,
        COALESCE(actual_value_text,current_value_text) AS text_value,
        unit,sampled_at,grade_result,conclusion_flag
      FROM task_product_result_values WHERE task_id=? ORDER BY id`).all(taskId) as Array<Record<string, unknown>>;
    for (const row of rows) {
      if (row.sampled_at != null && !inWindow(row.sampled_at, selectedStart, selectedEnd)) continue;
      out.push({
        field_code: String(row.field_code || ''), field_name: String(row.field_name || row.field_code || ''),
        value: finite(row.value) ? row.value : null, text_value: text(row.text_value), unit: text(row.unit),
        at: text(row.sampled_at), relative_sample_time_minutes: null, grade: text(row.grade_result),
        conclusion: text(row.conclusion_flag), source: 'TASK_PRODUCT_RESULT',
      });
    }
  }
  if (hasTable(db, 'task_stage_result_values')) {
    const rows = db.prepare(`SELECT result_code,result_name,
        COALESCE(current_value_number,target_value_number) AS value,
        COALESCE(current_value_text,target_value_text) AS text_value,
        unit,sample_time_minutes,conclusion_flag
      FROM task_stage_result_values WHERE task_id=? ORDER BY id`).all(taskId) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const relative = finite(row.sample_time_minutes) ? row.sample_time_minutes : null;
      const at = relative == null ? null : iso(evidenceStart + relative * 60000);
      if (at && !inWindow(at, selectedStart, selectedEnd)) continue;
      out.push({
        field_code: String(row.result_code || ''), field_name: String(row.result_name || row.result_code || ''),
        value: finite(row.value) ? row.value : null, text_value: text(row.text_value), unit: text(row.unit),
        at, relative_sample_time_minutes: relative, grade: null, conclusion: text(row.conclusion_flag),
        source: 'TASK_STAGE_RESULT',
      });
    }
  }
  return out.filter(point => point.field_code);
}

function qualityLane(db: Database.Database, taskId: number): GraphReplayQualityFlag[] {
  if (!hasTable(db, 'task_data_quality_flags')) return [];
  const rows = db.prepare(`SELECT field_code,quality_type,quality_note,affected_duration_minutes
    FROM task_data_quality_flags WHERE task_id=? ORDER BY field_code,id`).all(taskId) as Array<Record<string, unknown>>;
  return rows.map(row => ({
    field_code: String(row.field_code || ''), quality_type: String(row.quality_type || ''),
    quality_note: text(row.quality_note), affected_duration_minutes: finite(row.affected_duration_minutes) ? row.affected_duration_minutes : null,
    source: 'TASK_DATA_QUALITY_FLAGS' as const,
  })).filter(row => row.field_code && row.quality_type);
}

export class GraphReplayService {
  /** IPC 在投影前调用：只返回当前快照及显式黄金来源的批次根，供实体 ACL 使用。 */
  resolveAccessBatchIds(snapshotId: string, database?: Database.Database): string[] {
    const db = database ?? getDatabase();
    if (isFileEvidenceRef(snapshotId)) return [];
    const authority = loadAuthority(db, snapshotId);
    const ids = [authority.batch_id];
    const content = parseJson(authority.evidence_json);
    const goldenSnapshotId = content ? readGoldenSnapshotId(content) : null;
    if (goldenSnapshotId) {
      const row = db.prepare('SELECT batch_id FROM production_evidence_snapshots WHERE id=?').get(goldenSnapshotId) as { batch_id?: string } | undefined;
      if (row?.batch_id) ids.push(row.batch_id);
    }
    const cohortRef = content ? readGoldenCohort(content) : undefined;
    for (const memberSnapshotId of goldenCohortMemberSnapshotIds(cohortRef)) {
      const row = db.prepare('SELECT batch_id FROM production_evidence_snapshots WHERE id=?').get(memberSnapshotId) as { batch_id?: string } | undefined;
      if (row?.batch_id) ids.push(row.batch_id);
    }
    return [...new Set(ids)];
  }

  /** Z1 ㊹：文件来源证据按所属任务过访问控制（无批次根）；权威快照返回空数组。 */
  resolveAccessTaskIds(snapshotId: string, database?: Database.Database): number[] {
    if (!isFileEvidenceRef(snapshotId)) return [];
    const db = database ?? getDatabase();
    try { return [loadFileEvidenceAuthority(db, snapshotId).task_id]; } catch (error) {
      throw new GraphReplayError(String((error as { errorCode?: string }).errorCode || 'FILE_EVIDENCE_INVALID'), (error as Error).message);
    }
  }

  /**
   * Z1 ㊹：文件来源证据的时间轴回放。没有 C1 v2 权威快照可编译，故不经 C2：
   * 字段取该工艺图谱的测点绑定，曲线按证据窗从本机 historian 分桶聚合，质量 / 化验两条轨道照取任务数据；
   * 事件、物料平衡校正、黄金批次对照依赖生产批次，一律「不适用」并在诊断中如实声明（状态因此为 PARTIAL）。
   * 时间口径与权威分支一致（本机解析）；只在 historian SQL 边界用无时区本地串，与采样时刻同口径。
   */
  private replayFileEvidence(db: Database.Database, input: GraphReplayInput): GraphReplayTimeline {
    let auth: ReturnType<typeof loadFileEvidenceAuthority>;
    try { auth = loadFileEvidenceAuthority(db, input.snapshotId); } catch (error) {
      throw new GraphReplayError(String((error as { errorCode?: string }).errorCode || 'FILE_EVIDENCE_INVALID'), (error as Error).message);
    }
    const evidenceStart = parseFileEvidenceTime(auth.evidence_window_start);
    const evidenceEnd = parseFileEvidenceTime(auth.evidence_window_end);
    if (evidenceStart === null || evidenceEnd === null || evidenceStart >= evidenceEnd) {
      throw new GraphReplayError('EVIDENCE_WINDOW_INVALID', '文件来源证据的时间窗缺失或只有单一时刻，无法回放（从历史库回填时请使用大于 0 的采样间隔，使窗覆盖多个时刻）');
    }
    const hasStart = input.windowStart != null;
    const hasEnd = input.windowEnd != null;
    if (hasStart !== hasEnd) throw new GraphReplayError('REPLAY_WINDOW_BOUNDS_REQUIRED', '回放视口必须同时提供开始和结束时间');
    const start = hasStart ? parseFileEvidenceTime(input.windowStart) : evidenceStart;
    const end = hasEnd ? parseFileEvidenceTime(input.windowEnd) : evidenceEnd;
    if (start === null || end === null || start >= end) throw new GraphReplayError('REPLAY_WINDOW_INVALID', '回放视口时间边界无效');
    if (start < evidenceStart || end > evidenceEnd) throw new GraphReplayError('REPLAY_WINDOW_OUTSIDE_EVIDENCE', '回放视口超出证据时间窗');
    const localNaive = (ms: number): string => {
      const d = new Date(ms);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
    };
    const bucketCount = boundedBucketCount(input.bucketCount);
    const diagnostics: GraphReplayDiagnostic[] = [{
      code: 'FILE_EVIDENCE_NOT_AUTHORITATIVE',
      message: FILE_EVIDENCE_LABEL + '：事件、物料平衡校正与黄金批次对照依赖生产批次，本次回放不适用',
    }];
    const tzRow = hasTable(db, 'plant_calendars')
      ? db.prepare("SELECT timezone FROM plant_calendars WHERE process_code=? AND timezone IS NOT NULL AND TRIM(timezone)<>'' ORDER BY status='active' DESC, updated_at DESC LIMIT 1").get(auth.process_code) as { timezone?: string } | undefined
      : undefined;
    const timezone = text(tzRow?.timezone) || 'UTC';
    if (!tzRow?.timezone) diagnostics.push({ code: 'EVIDENCE_TIMEZONE_FALLBACK_UTC', message: '该工艺未配置工厂日历时区，时间窗时区按 UTC 声明' });

    if (input.anchorNodeId) {
      const anchor = db.prepare('SELECT 1 FROM cp_graph_nodes WHERE node_id=? AND process_code=? AND is_active=1').get(input.anchorNodeId, auth.process_code);
      if (!anchor) throw new GraphReplayError('C2_ANCHOR_NODE_NOT_FOUND', `锚节点不在该工艺图谱中：${input.anchorNodeId}`);
    }
    const fieldRows = db.prepare(`SELECT metric.field_code, MIN(metric.sort_order) AS sort_order,
        field.field_name, field.decision_role, field.canonical_unit, field.unit, field.value_semantics
      FROM cp_graph_node_metrics metric
      JOIN cp_graph_nodes node ON node.node_id=metric.node_id AND node.is_active=1 AND node.process_code=?
      LEFT JOIN field_dictionary field ON field.field_code=metric.field_code
      WHERE metric.field_code IS NOT NULL AND TRIM(metric.field_code)<>''
      GROUP BY metric.field_code
      ORDER BY MIN(metric.sort_order), metric.field_code`).all(auth.process_code) as Array<Record<string, unknown>>;
    const fields: FieldMeta[] = fieldRows.map(row => ({
      field_code: String(row.field_code),
      field_name: text(row.field_name) || String(row.field_code),
      role: text(row.decision_role),
      unit: text(row.canonical_unit) || text(row.unit),
      value_semantics: text(row.value_semantics),
    }));
    const fieldLimit = 300;
    const selectedFields = fields.slice(0, fieldLimit);
    if (fields.length > fieldLimit) diagnostics.push({ code: 'METRIC_FIELD_BUDGET', message: `字段超过回放上限，已保留前 ${fieldLimit} 个图谱绑定字段`, count: fields.length - fieldLimit });
    const canonicalRead = selectedFields.length > 0
      ? readCanonicalHistorianRows(db, auth.process_code, selectedFields.map(field => field.field_code), localNaive(start), localNaive(end), 100000)
      : { rows: [], truncated: false };
    const historianRows = canonicalRead.rows;
    if (canonicalRead.truncated) diagnostics.push({ code: 'HISTORIAN_AGGREGATE_TRUNCATED', message: '本机 historian 聚合读取达到安全上限，结果标记为部分' });
    const rowsByField = new Map<string, HistorianRow[]>();
    for (const row of historianRows) {
      const list = rowsByField.get(row.field_code) ?? [];
      list.push(row);
      rowsByField.set(row.field_code, list);
    }
    const metrics: GraphReplayMetricSeries[] = [];
    for (const field of selectedFields) {
      const rows = rowsByField.get(field.field_code) ?? [];
      if (rows.length === 0) continue;
      metrics.push({ ...field, source: 'LOCAL_HISTORIAN_AGGREGATE', buckets: aggregateField(rows, start, end, bucketCount) });
    }
    if (metrics.length === 0) diagnostics.push({ code: 'METRIC_TIMELINE_EMPTY', message: '证据窗内本机历史库没有该工艺图谱绑定字段的样本' });
    const quality = qualityLane(db, auth.task_id);
    const lab = labLane(db, auth.task_id, evidenceStart, start, end);
    const golden: GraphReplayGoldenLane = { status: 'NOT_APPLICABLE_FILE_EVIDENCE', snapshot_id: null, batch_id: null, batch_no: null, points: [] };
    const fieldHash = contentSha256({ profile: GRAPH_REPLAY_PROFILE, fields: selectedFields.map(field => field.field_code) });
    const base = {
      contract: GRAPH_REPLAY_CONTRACT,
      status: 'PARTIAL' as GraphReplayStatus,
      evidence_kind: FILE_EVIDENCE_KIND,
      evidence_label: FILE_EVIDENCE_LABEL,
      authority: {
        snapshot_id: auth.snapshot_ref,
        task_id: auth.task_id,
        batch_id: null,
        batch_no: null,
        process_code: auth.process_code,
        snapshot_status: auth.evidence_status,
        snapshot_sha256: null,
      },
      window: {
        evidence: { start: iso(evidenceStart), end: iso(evidenceEnd), timezone, source: 'EVIDENCE_SNAPSHOT' as const },
        selected: { start: iso(start), end: iso(end), timezone, source: hasStart ? 'VIEWPORT' as const : 'EVIDENCE_SNAPSHOT' as const },
        bucket_count: bucketCount,
      },
      // 没有 C2 编译：投影只声明纳入了哪些图谱绑定字段；预算按字段上限声明，其余维度不适用记 0
      projection: {
        profile: GRAPH_REPLAY_PROFILE,
        canonical_hash: fieldHash,
        included_count: selectedFields.length,
        excluded_count: Math.max(0, fields.length - selectedFields.length),
        budget: { max_nodes: 0, max_edges: 0, max_fields: fieldLimit, max_facts: 0, max_events: 0, max_bytes: 0, max_tokens: 0 },
      },
      lanes: { metrics, events: [] as GraphReplayEvent[], quality, lab, reconciliation: [] as GraphReplayReconciliationPoint[], golden },
      diagnostics,
      raw_points_externalized: false as const,
    };
    return { ...base, canonical_hash: contentSha256(base) };
  }

  replay(input: GraphReplayInput, database?: Database.Database): GraphReplayTimeline {
    const db = database ?? getDatabase();
    if (isFileEvidenceRef(input.snapshotId)) return this.replayFileEvidence(db, input);
    const authority = loadAuthority(db, input.snapshotId);
    const window = selectedWindow(authority, input);
    const bucketCount = boundedBucketCount(input.bucketCount);
    let compiled: ReturnType<typeof contextCompilerService.compile>;
    try {
      compiled = contextCompilerService.compile({
        snapshotId: authority.snapshot_id,
        processCode: authority.process_code,
        batchId: authority.batch_id,
        profiles: [GRAPH_REPLAY_PROFILE],
        anchorNodeId: input.anchorNodeId ?? null,
      }, db);
    } catch (error) {
      const code = String((error as { code?: unknown }).code || 'C2_REPLAY_PROJECTION_FAILED');
      throw new GraphReplayError(code, (error as Error).message);
    }
    if (input.anchorNodeId && !compiled.ir.graph_revision.nodes.some(node => node.node_id === input.anchorNodeId)) {
      throw new GraphReplayError('C2_ANCHOR_NODE_NOT_FOUND', `锚节点不在快照图谱中：${input.anchorNodeId}`);
    }
    const content = parseJson(authority.evidence_json);
    if (!content) throw new GraphReplayError('EVIDENCE_JSON_INVALID', '权威快照 evidence_json 不可解析');
    const diagnostics: GraphReplayDiagnostic[] = [];
    const fields = buildFieldMeta(compiled);
    const fieldLimit = 300;
    const selectedFields = fields.slice(0, fieldLimit);
    if (fields.length > fieldLimit) diagnostics.push({ code: 'METRIC_FIELD_BUDGET', message: `字段超过回放上限，已保留前 ${fieldLimit} 个快照绑定字段`, count: fields.length - fieldLimit });
    const fieldSet = new Set(selectedFields.map(field => field.field_code));
    const localNaive = (ms: number): string => {
      const d = new Date(ms);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
    };
    const canonicalRead = selectedFields.length > 0
      ? readCanonicalHistorianRows(db, authority.process_code, selectedFields.map(field => field.field_code), localNaive(window.start), localNaive(window.end), 100000)
      : { rows: [], truncated: false };
    const historianRows = canonicalRead.rows;
    if (canonicalRead.truncated) diagnostics.push({ code: 'HISTORIAN_AGGREGATE_TRUNCATED', message: '本机 historian 聚合读取达到安全上限，结果标记为部分', count: historianRows.length });
    const rowsByField = new Map<string, HistorianRow[]>();
    for (const row of historianRows) {
      const list = rowsByField.get(row.field_code) ?? [];
      list.push(row);
      rowsByField.set(row.field_code, list);
    }
    const factBuckets = snapshotFactBuckets(compiled.ir.facts.map(fact => ({ field_code: fact.field_code, value: fact.value, unit: fact.unit, observed_at: fact.observed_at })), window.start, window.end, bucketCount);
    const metrics: GraphReplayMetricSeries[] = [];
    for (const field of selectedFields) {
      const rows = rowsByField.get(field.field_code) ?? [];
      const buckets = rows.length > 0 ? aggregateField(rows, window.start, window.end, bucketCount) : factBuckets.get(field.field_code) ?? [];
      if (buckets.length === 0) continue;
      metrics.push({ ...field, source: rows.length > 0 ? 'LOCAL_HISTORIAN_AGGREGATE' : 'SNAPSHOT_FACT', buckets });
    }
    if (metrics.length === 0) diagnostics.push({ code: 'METRIC_TIMELINE_EMPTY', message: '证据窗内没有可聚合的关键字段点，仅保留快照/事件等 lane' });
    const events = eventLane(compiled.ir.events, window.start, window.end);
    const quality = qualityLane(db, authority.task_id);
    const currentValues = taskValues(db, authority.task_id, fieldSet);
    const lab = labLane(db, authority.task_id, window.evidenceStart, window.start, window.end);
    const reconciliation = reconciliationLane(db, authority, content, window.start, window.end, diagnostics);
    const golden = goldenLane(db, authority, content, selectedFields, currentValues, diagnostics);
    const projection = compiled.projections[GRAPH_REPLAY_PROFILE];
    if (!projection) throw new GraphReplayError('UI_REPLAY_PROJECTION_MISSING', 'C2 未生成 UI_REPLAY 投影');
    const status: GraphReplayStatus = diagnostics.length === 0 ? 'READY' : 'PARTIAL';
    const base = {
      contract: GRAPH_REPLAY_CONTRACT,
      status,
      authority: {
        snapshot_id: authority.snapshot_id,
        task_id: authority.task_id,
        batch_id: authority.batch_id,
        batch_no: authority.batch_no,
        process_code: authority.process_code,
        snapshot_status: authority.snapshot_status,
        snapshot_sha256: authority.snapshot_sha256,
      },
      window: {
        evidence: { start: authority.evidence_window_start!, end: authority.evidence_window_end!, timezone: authority.evidence_timezone!, source: 'EVIDENCE_SNAPSHOT' as const },
        selected: { start: iso(window.start), end: iso(window.end), timezone: authority.evidence_timezone!, source: input.windowStart ? 'VIEWPORT' as const : 'EVIDENCE_SNAPSHOT' as const },
        bucket_count: bucketCount,
      },
      projection: { profile: GRAPH_REPLAY_PROFILE, canonical_hash: projection.canonical_hash, included_count: projection.included.length, excluded_count: projection.excluded.length, budget: projection.budget },
      lanes: { metrics, events, quality, lab, reconciliation, golden },
      diagnostics,
      raw_points_externalized: false as const,
    };
    return { ...base, canonical_hash: contentSha256(base) };
  }
}

export const graphReplayService = new GraphReplayService();
