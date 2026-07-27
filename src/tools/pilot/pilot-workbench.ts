/**
 * V6.0 P1 离线试点工装。
 *
 * 这是仓内/现场隔离机 CLI 的纯文件状态机，不连接任何网络或工业系统。
 * 结果文件永远不会在 prepare/import 阶段进入工作区；只有预测冻结后，
 * unlock 才接受用户另行选择的结果文件。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type {
  AuditEntry, BatchLedgerEntry, FrozenPredictionArtifact, PilotBatchPlan, PilotInputArtifact,
  PilotPlan, PilotWorkspaceState, ReadinessGate, ResultArtifact,
} from './model';

const SHA_RE = /^[a-f0-9]{64}$/;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FORBIDDEN_INPUT_KEYS = new Set([
  'actual_value', 'actual_targets', 'final_result', 'observed_value', 'product_result',
  'result_value', 'target_value', 'y_true',
]);

function fail(message: string): never { throw new Error(message); }
function assertObject(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) fail(`${label}必须是对象`);
}
function assertOnlyKeys(value: Record<string, unknown>, allowed: string[], label: string): void {
  const unexpected = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unexpected.length) fail(`${label}含未声明字段：${unexpected.join(', ')}`);
}
function text(value: unknown, label: string, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(`${label}不能为空或过长`);
  return value.trim();
}
function safeId(value: unknown, label: string): string {
  const out = text(value, label, 128);
  if (!SAFE_ID_RE.test(out)) fail(`${label}只能含字母、数字、点、下划线或连字符，且不能以标点开头`);
  return out;
}
function iso(value: unknown, label: string): string {
  const out = text(value, label, 64);
  if (!Number.isFinite(Date.parse(out))) fail(`${label}必须是有效 ISO 时间`);
  return out;
}
function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${label}必须是有限数值`);
  return value;
}
function positiveInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) fail(`${label}必须是正整数`);
  return value;
}
function stringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0) fail(`${label}必须是非空数组`);
  const items = value.map((item, index) => text(item, `${label}[${index}]`, 256));
  if (new Set(items).size !== items.length) fail(`${label}不允许重复`);
  return items;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((key) => `${JSON.stringify(key)}:${canonical(obj[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
export function sha256(value: Buffer | string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}
function hashJson(value: unknown): string { return sha256(canonical(value)); }
function readJson(filePath: string): unknown {
  let raw: string;
  try { raw = fs.readFileSync(filePath, 'utf8'); } catch (error) {
    fail(`无法读取文件 ${filePath}：${error instanceof Error ? error.message : String(error)}`);
  }
  try { return JSON.parse(raw); } catch (error) {
    fail(`JSON 格式损坏 ${filePath}：${error instanceof Error ? error.message : String(error)}`);
  }
}
function writeJsonAtomic(filePath: string, value: unknown): void {
  const temp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  fs.renameSync(temp, filePath);
}
function copyExclusive(source: string, destination: string): void {
  if (path.resolve(source) === path.resolve(destination)) fail('源文件与工作区目标文件不能相同');
  fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
}
function scanForbiddenKeys(value: unknown, cursor = '$'): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanForbiddenKeys(item, `${cursor}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_INPUT_KEYS.has(key.toLowerCase())) fail(`输入工件疑似含提前泄漏结果字段：${cursor}.${key}`);
    scanForbiddenKeys(child, `${cursor}.${key}`);
  }
}

function parseGate(raw: unknown): ReadinessGate {
  assertObject(raw, 'readiness_gate');
  return {
    process_code: text(raw.process_code, 'readiness_gate.process_code', 128),
    declared_material_scope: stringArray(raw.declared_material_scope, 'readiness_gate.declared_material_scope'),
    declared_operating_regimes: stringArray(raw.declared_operating_regimes, 'readiness_gate.declared_operating_regimes'),
    time_out_definition: text(raw.time_out_definition, 'readiness_gate.time_out_definition', 512),
    required_target_fields: stringArray(raw.required_target_fields, 'readiness_gate.required_target_fields'),
    expected_ood_boundary: text(raw.expected_ood_boundary, 'readiness_gate.expected_ood_boundary', 512),
    planned_min_independent_batches: positiveInteger(raw.planned_min_independent_batches, 'readiness_gate.planned_min_independent_batches'),
    planned_min_calendar_days: positiveInteger(raw.planned_min_calendar_days, 'readiness_gate.planned_min_calendar_days'),
  };
}
export function parsePlan(raw: unknown): PilotPlan {
  assertObject(raw, 'plan');
  if (raw.schema_version !== 1) fail('plan.schema_version必须为1');
  if (raw.mode !== 'HISTORICAL_BLIND' && raw.mode !== 'OFFLINE_SHADOW') fail('plan.mode非法');
  if (!Array.isArray(raw.batches) || raw.batches.length === 0) fail('plan.batches必须为非空数组');
  const seen = new Set<string>();
  let previous = Number.NEGATIVE_INFINITY;
  const batches: PilotBatchPlan[] = raw.batches.map((item, index) => {
    assertObject(item, `plan.batches[${index}]`);
    const batchId = safeId(item.batch_id, `plan.batches[${index}].batch_id`);
    if (seen.has(batchId)) fail(`批次重复：${batchId}`);
    seen.add(batchId);
    const productionAt = iso(item.production_at, `plan.batches[${index}].production_at`);
    const timestamp = Date.parse(productionAt);
    if (timestamp <= previous) fail('批次必须按production_at严格递增，时间相同也不允许');
    previous = timestamp;
    const expected = item.expected_input_sha256 == null ? undefined : text(item.expected_input_sha256, 'expected_input_sha256', 64).toLowerCase();
    if (expected && !SHA_RE.test(expected)) fail(`批次 ${batchId} 的expected_input_sha256非法`);
    return {
      batch_id: batchId,
      production_at: productionAt,
      material_scope: text(item.material_scope, 'material_scope', 128),
      operating_regime: text(item.operating_regime, 'operating_regime', 128),
      is_time_out: item.is_time_out === true,
      expected_input_sha256: expected,
    };
  });
  const readinessGate = parseGate(raw.readiness_gate);
  for (const batch of batches) {
    if (!readinessGate.declared_material_scope.includes(batch.material_scope)) fail(`批次${batch.batch_id}的material_scope未在冻结门声明`);
    if (!readinessGate.declared_operating_regimes.includes(batch.operating_regime)) fail(`批次${batch.batch_id}的operating_regime未在冻结门声明`);
  }
  return {
    schema_version: 1,
    pilot_id: safeId(raw.pilot_id, 'plan.pilot_id'),
    mode: raw.mode,
    frozen_at: iso(raw.frozen_at, 'plan.frozen_at'),
    frozen_by: text(raw.frozen_by, 'plan.frozen_by', 128),
    readiness_gate: readinessGate,
    batches,
  };
}

function parseInput(raw: unknown, batchId: string): PilotInputArtifact {
  assertObject(raw, 'input');
  scanForbiddenKeys(raw);
  assertOnlyKeys(raw, ['schema_version', 'batch_id', 'imported_at', 'source_receipts', 'feature_snapshot_sha256', 'data_quality_status'], 'input');
  if (raw.schema_version !== 1 || raw.batch_id !== batchId) fail('输入工件schema_version或batch_id不匹配');
  if (!Array.isArray(raw.source_receipts) || raw.source_receipts.length === 0) fail('输入工件必须含至少一个source_receipt');
  const receipts = raw.source_receipts.map((item, index) => {
    assertObject(item, `source_receipts[${index}]`);
    assertOnlyKeys(item, ['receipt_id', 'source_file_sha256', 'source_declared_by'], `source_receipts[${index}]`);
    const digest = text(item.source_file_sha256, 'source_file_sha256', 64).toLowerCase();
    if (!SHA_RE.test(digest)) fail('source_file_sha256非法');
    return {
      receipt_id: text(item.receipt_id, 'receipt_id', 128),
      source_file_sha256: digest,
      source_declared_by: text(item.source_declared_by, 'source_declared_by', 128),
    };
  });
  const snapshot = text(raw.feature_snapshot_sha256, 'feature_snapshot_sha256', 64).toLowerCase();
  if (!SHA_RE.test(snapshot)) fail('feature_snapshot_sha256非法');
  if (!['A', 'B', 'C', 'D'].includes(String(raw.data_quality_status))) fail('data_quality_status非法');
  return {
    schema_version: 1, batch_id: batchId, imported_at: iso(raw.imported_at, 'imported_at'),
    source_receipts: receipts, feature_snapshot_sha256: snapshot,
    data_quality_status: raw.data_quality_status as PilotInputArtifact['data_quality_status'],
  };
}

function parsePrediction(raw: unknown, batchId: string, gate: ReadinessGate): FrozenPredictionArtifact {
  assertObject(raw, 'prediction');
  assertOnlyKeys(raw, ['schema_version', 'batch_id', 'predicted_at', 'model_registry_id', 'model_version', 'data_passed', 'ood_status', 'evidence_gate_status', 'blocked_reasons', 'targets', 'recommendations'], 'prediction');
  if (raw.schema_version !== 1 || raw.batch_id !== batchId) fail('预测工件schema_version或batch_id不匹配');
  const statuses = ['Qualified', 'Conditional', 'Experimental', 'Blocked'];
  const ood = ['IN', 'NEAR', 'OUT', 'UNKNOWN'];
  if (!statuses.includes(String(raw.evidence_gate_status))) fail('evidence_gate_status非法');
  if (!ood.includes(String(raw.ood_status))) fail('ood_status非法');
  if (typeof raw.data_passed !== 'boolean') fail('data_passed必须为布尔值');
  const blocked = Array.isArray(raw.blocked_reasons) ? raw.blocked_reasons.map((v, i) => text(v, `blocked_reasons[${i}]`, 512)) : fail('blocked_reasons必须为数组');
  if (raw.evidence_gate_status === 'Blocked' && blocked.length === 0) fail('Blocked预测必须给出blocked_reasons');
  if (raw.evidence_gate_status !== 'Blocked' && blocked.length > 0) fail('非Blocked预测不得携带blocked_reasons');
  if (!Array.isArray(raw.targets) || raw.targets.length === 0) fail('预测必须含targets');
  const targets = raw.targets.map((item, index) => {
    assertObject(item, `targets[${index}]`);
    assertOnlyKeys(item, ['field_code', 'predicted_value', 'predicted_lower', 'predicted_upper'], `targets[${index}]`);
    const lower = item.predicted_lower == null ? undefined : finite(item.predicted_lower, 'predicted_lower');
    const upper = item.predicted_upper == null ? undefined : finite(item.predicted_upper, 'predicted_upper');
    if ((lower == null) !== (upper == null)) fail('预测区间上下界必须同时提供');
    if (lower != null && upper != null && lower > upper) fail('预测区间下界不能大于上界');
    return {
      field_code: text(item.field_code, 'field_code', 128),
      predicted_value: finite(item.predicted_value, 'predicted_value'),
      ...(lower == null ? {} : { predicted_lower: lower, predicted_upper: upper }),
    };
  });
  const fields = targets.map((target) => target.field_code);
  if (new Set(fields).size !== fields.length) fail('预测targets字段重复');
  const missing = gate.required_target_fields.filter((field) => !fields.includes(field));
  if (missing.length) fail(`预测缺少冻结门要求目标：${missing.join(', ')}`);
  const recommendations = Array.isArray(raw.recommendations) ? raw.recommendations.map((item, index) => {
    assertObject(item, `recommendations[${index}]`);
    assertOnlyKeys(item, ['field_code', 'recommended_value'], `recommendations[${index}]`);
    return { field_code: text(item.field_code, 'field_code', 128), recommended_value: finite(item.recommended_value, 'recommended_value') };
  }) : fail('recommendations必须为数组');
  if (raw.ood_status === 'OUT' && raw.evidence_gate_status !== 'Blocked') fail('OOD OUT必须对应Blocked证据门');
  if (raw.evidence_gate_status === 'Blocked' && recommendations.length > 0) fail('Blocked预测不得携带候选建议');
  return {
    schema_version: 1, batch_id: batchId, predicted_at: iso(raw.predicted_at, 'predicted_at'),
    model_registry_id: positiveInteger(raw.model_registry_id, 'model_registry_id'),
    model_version: text(raw.model_version, 'model_version', 128),
    data_passed: raw.data_passed, ood_status: raw.ood_status as FrozenPredictionArtifact['ood_status'],
    evidence_gate_status: raw.evidence_gate_status as FrozenPredictionArtifact['evidence_gate_status'],
    blocked_reasons: blocked, targets, recommendations,
  };
}

function parseResult(raw: unknown, batchId: string, gate: ReadinessGate): ResultArtifact {
  assertObject(raw, 'result');
  assertOnlyKeys(raw, ['schema_version', 'batch_id', 'observed_at', 'source_file_sha256', 'source_declared_by', 'targets'], 'result');
  if (raw.schema_version !== 1 || raw.batch_id !== batchId) fail('结果工件schema_version或batch_id不匹配');
  if (!Array.isArray(raw.targets) || raw.targets.length === 0) fail('结果工件必须含targets');
  const targets = raw.targets.map((item, index) => {
    assertObject(item, `targets[${index}]`);
    assertOnlyKeys(item, ['field_code', 'actual_value', 'unit', 'lineage_id'], `targets[${index}]`);
    return {
      field_code: text(item.field_code, 'field_code', 128),
      actual_value: finite(item.actual_value, 'actual_value'),
      ...(item.unit == null ? {} : { unit: text(item.unit, 'unit', 64) }),
      lineage_id: text(item.lineage_id, 'lineage_id', 128),
    };
  });
  const fields = targets.map((target) => target.field_code);
  if (new Set(fields).size !== fields.length) fail('结果targets字段重复');
  const missing = gate.required_target_fields.filter((field) => !fields.includes(field));
  if (missing.length) fail(`结果缺少冻结门要求目标：${missing.join(', ')}`);
  const sourceHash = text(raw.source_file_sha256, 'source_file_sha256', 64).toLowerCase();
  if (!SHA_RE.test(sourceHash)) fail('结果source_file_sha256非法');
  return {
    schema_version: 1, batch_id: batchId, observed_at: iso(raw.observed_at, 'observed_at'),
    source_file_sha256: sourceHash, source_declared_by: text(raw.source_declared_by, 'source_declared_by', 128), targets,
  };
}

function appendAudit(state: PilotWorkspaceState, action: string, batchId: string | null, artifactHash: string | null): void {
  const previous = state.audit.length ? state.audit[state.audit.length - 1].entry_hash : 'GENESIS';
  const body = { seq: state.audit.length + 1, at: new Date().toISOString(), action, batch_id: batchId, artifact_sha256: artifactHash, previous_hash: previous };
  state.audit.push({ ...body, entry_hash: hashJson(body) });
}
function verifyAudit(audit: AuditEntry[]): void {
  let previous = 'GENESIS';
  audit.forEach((entry, index) => {
    if (entry.seq !== index + 1 || entry.previous_hash !== previous) fail('审计链顺序或前向哈希损坏');
    const { entry_hash: ignored, ...body } = entry;
    void ignored;
    if (hashJson(body) !== entry.entry_hash) fail(`审计链第${entry.seq}条哈希不一致`);
    previous = entry.entry_hash;
  });
}

export interface ComparisonTarget {
  field_code: string; predicted_value: number; actual_value: number; error: number;
  absolute_error: number; absolute_percentage_error: number | null; interval_covered: boolean | null;
}
export interface BatchComparison {
  schema_version: 1; batch_id: string; prediction_sha256: string; result_sha256: string;
  compared_at: string; targets: ComparisonTarget[];
}

export class PilotWorkbench {
  constructor(private readonly workspace: string) {}
  private file(name: string): string { return path.join(this.workspace, name); }
  private batchDir(batchId: string): string { return this.file(path.join('batches', batchId)); }
  private load(): { plan: PilotPlan; state: PilotWorkspaceState } {
    const plan = parsePlan(readJson(this.file('plan.json')));
    const stateRaw = readJson(this.file('state.json'));
    assertObject(stateRaw, 'state');
    const state = stateRaw as unknown as PilotWorkspaceState;
    if (state.schema_version !== 1 || state.pilot_id !== plan.pilot_id || state.mode !== plan.mode) fail('工作区状态与冻结方案不一致');
    if (state.plan_sha256 !== hashJson(plan)) fail('冻结方案已被修改，工作区拒绝继续');
    if (!Array.isArray(state.audit) || !Array.isArray(state.batches)) fail('工作区状态损坏');
    verifyAudit(state.audit);
    const planAnchors = state.audit.filter((entry) => entry.action === 'PLAN_FROZEN' && entry.batch_id == null && entry.artifact_sha256 === state.plan_sha256);
    if (planAnchors.length !== 1) fail('冻结方案缺少唯一审计锚');
    if (state.batches.length !== plan.batches.length) fail('工作区批次数与冻结方案不一致');
    const reportArtifacts: Array<[string, string | null | undefined, string]> = [
      ['reports/pilot-report.json', state.report_json_sha256, 'REPORT_JSON_GENERATED'],
      ['reports/pilot-report.md', state.report_markdown_sha256, 'REPORT_MARKDOWN_GENERATED'],
    ];
    for (const [name, expected, action] of reportArtifacts) {
      const reportPath = this.file(name);
      if (expected == null) {
        if (fs.existsSync(reportPath)) fail(`发现未登记报告工件：${name}`);
        continue;
      }
      if (!SHA_RE.test(expected)) fail(`报告工件哈希非法：${name}`);
      if (!fs.existsSync(reportPath) || sha256(fs.readFileSync(reportPath)) !== expected) fail(`报告工件哈希不一致：${name}`);
      if (!state.audit.some((entry) => entry.action === action && entry.artifact_sha256 === expected)) fail(`报告工件缺少审计锚：${name}`);
    }
    state.batches.forEach((row, index) => {
      const planned = plan.batches[index];
      if (row.batch_id !== planned.batch_id || row.production_at !== planned.production_at) fail('工作区批次身份或时间与冻结方案不一致');
      const hashes = [row.input_sha256, row.prediction_sha256, row.result_sha256, row.comparison_sha256];
      for (const digest of hashes) if (digest != null && !SHA_RE.test(digest)) fail(`批次${row.batch_id}状态哈希非法`);
      const present = hashes.map((digest) => digest != null);
      const validState =
        (row.state === 'PLANNED' && present.every((value) => !value))
        || (row.state === 'IMPORTED' && present[0] && !present[1] && !present[2] && !present[3])
        || (row.state === 'PREDICTION_FROZEN' && present[0] && present[1] && !present[2] && !present[3])
        || (row.state === 'RESULT_UNLOCKED' && present.every(Boolean));
      if (!validState) fail(`批次${row.batch_id}状态与工件登记不一致`);
      const actions = state.audit.filter((entry) => entry.batch_id === row.batch_id);
      const inputActions = actions.filter((entry) => entry.action === 'BATCH_INPUT_IMPORTED');
      const predictionActions = actions.filter((entry) => entry.action === 'PREDICTION_FROZEN');
      const resultActions = actions.filter((entry) => entry.action === 'RESULT_UNLOCKED_AND_COMPARED');
      const comparisonActions = actions.filter((entry) => entry.action === 'COMPARISON_GENERATED');
      if (inputActions.length !== (row.input_sha256 ? 1 : 0)
        || predictionActions.length !== (row.prediction_sha256 ? 1 : 0)
        || resultActions.length !== (row.result_sha256 ? 1 : 0)
        || comparisonActions.length !== (row.comparison_sha256 ? 1 : 0)) {
        fail(`批次${row.batch_id}状态与审计动作数量不一致`);
      }
      if (row.input_sha256 && !actions.some((entry) => entry.action === 'BATCH_INPUT_IMPORTED' && entry.artifact_sha256 === row.input_sha256)) fail(`批次${row.batch_id}输入缺审计锚`);
      if (row.prediction_sha256 && !actions.some((entry) => entry.action === 'PREDICTION_FROZEN' && entry.artifact_sha256 === row.prediction_sha256)) fail(`批次${row.batch_id}预测缺审计锚`);
      if (row.result_sha256 && !actions.some((entry) => entry.action === 'RESULT_UNLOCKED_AND_COMPARED' && entry.artifact_sha256 === row.result_sha256)) fail(`批次${row.batch_id}结果缺审计锚`);
      if (row.comparison_sha256 && !actions.some((entry) => entry.action === 'COMPARISON_GENERATED' && entry.artifact_sha256 === row.comparison_sha256)) fail(`批次${row.batch_id}比对缺审计锚`);
      this.verifyArtifacts(row);
    });
    return { plan, state };
  }
  private verifyArtifacts(row: BatchLedgerEntry): void {
    const checks: Array<[string, string | null]> = [
      ['input.json', row.input_sha256], ['prediction.json', row.prediction_sha256],
      ['result.json', row.result_sha256], ['comparison.json', row.comparison_sha256],
    ];
    for (const [name, expected] of checks) {
      const filePath = path.join(this.batchDir(row.batch_id), name);
      if (expected == null) {
        if (fs.existsSync(filePath)) fail(`发现未登记工件，疑似提前泄漏或旁路写入：${row.batch_id}/${name}`);
      } else {
        if (!fs.existsSync(filePath)) fail(`已登记工件缺失：${row.batch_id}/${name}`);
        if (sha256(fs.readFileSync(filePath)) !== expected) fail(`工件哈希不一致：${row.batch_id}/${name}`);
      }
    }
  }
  private save(state: PilotWorkspaceState): void { writeJsonAtomic(this.file('state.json.new'), state); fs.renameSync(this.file('state.json.new'), this.file('state.json')); }
  private find(plan: PilotPlan, state: PilotWorkspaceState, batchId: string): { planBatch: PilotBatchPlan; row: BatchLedgerEntry; index: number } {
    const index = plan.batches.findIndex((batch) => batch.batch_id === batchId);
    if (index < 0) fail(`批次不在冻结方案中：${batchId}`);
    return { planBatch: plan.batches[index], row: state.batches[index], index };
  }
  private assertSequential(state: PilotWorkspaceState, index: number): void {
    if (state.mode !== 'OFFLINE_SHADOW') return;
    for (let i = 0; i < index; i++) {
      if (state.batches[i].state !== 'RESULT_UNLOCKED') fail(`Offline Shadow必须逐批完成，前序批次${state.batches[i].batch_id}尚未解锁比对`);
    }
    for (let i = index + 1; i < state.batches.length; i++) {
      if (state.batches[i].state !== 'PLANNED') fail('Offline Shadow检测到后序批次越序写入');
    }
  }

  static prepare(planPath: string, workspace: string): PilotWorkbench {
    const plan = parsePlan(readJson(planPath));
    if (fs.existsSync(workspace)) fail(`工作区已存在，禁止覆盖：${workspace}`);
    fs.mkdirSync(path.join(workspace, 'batches'), { recursive: true });
    for (const batch of plan.batches) fs.mkdirSync(path.join(workspace, 'batches', batch.batch_id));
    const state: PilotWorkspaceState = {
      schema_version: 1, pilot_id: plan.pilot_id, mode: plan.mode, plan_sha256: hashJson(plan),
      created_at: new Date().toISOString(),
      report_json_sha256: null,
      report_markdown_sha256: null,
      batches: plan.batches.map((batch) => ({
        batch_id: batch.batch_id, production_at: batch.production_at, state: 'PLANNED',
        input_sha256: null, prediction_sha256: null, result_sha256: null, comparison_sha256: null,
      })),
      audit: [],
    };
    appendAudit(state, 'PLAN_FROZEN', null, state.plan_sha256);
    writeJsonAtomic(path.join(workspace, 'plan.json'), plan);
    writeJsonAtomic(path.join(workspace, 'state.json'), state);
    return new PilotWorkbench(workspace);
  }

  importBatch(batchId: string, inputPath: string): void {
    const { plan, state } = this.load();
    const { planBatch, row, index } = this.find(plan, state, batchId);
    this.assertSequential(state, index);
    if (row.state !== 'PLANNED') fail(`批次${batchId}当前状态${row.state}，禁止重复导入`);
    const raw = readJson(inputPath);
    parseInput(raw, batchId);
    const digest = sha256(fs.readFileSync(inputPath));
    if (planBatch.expected_input_sha256 && digest !== planBatch.expected_input_sha256) fail(`批次${batchId}输入文件SHA-256与冻结方案不一致`);
    copyExclusive(inputPath, path.join(this.batchDir(batchId), 'input.json'));
    row.input_sha256 = digest; row.state = 'IMPORTED';
    appendAudit(state, 'BATCH_INPUT_IMPORTED', batchId, digest);
    this.save(state);
  }

  freezePrediction(batchId: string, predictionPath: string): void {
    const { plan, state } = this.load();
    const { row, index } = this.find(plan, state, batchId);
    this.assertSequential(state, index);
    if (row.state !== 'IMPORTED') fail(`批次${batchId}必须先主动导入且尚未冻结预测`);
    const prediction = parsePrediction(readJson(predictionPath), batchId, plan.readiness_gate);
    const input = parseInput(readJson(path.join(this.batchDir(batchId), 'input.json')), batchId);
    if (Date.parse(prediction.predicted_at) < Date.parse(input.imported_at)) fail('predicted_at不能早于输入imported_at');
    const digest = sha256(fs.readFileSync(predictionPath));
    copyExclusive(predictionPath, path.join(this.batchDir(batchId), 'prediction.json'));
    row.prediction_sha256 = digest; row.state = 'PREDICTION_FROZEN';
    appendAudit(state, 'PREDICTION_FROZEN', batchId, digest);
    this.save(state);
  }

  unlockResult(batchId: string, resultPath: string): BatchComparison {
    const { plan, state } = this.load();
    const { row, index } = this.find(plan, state, batchId);
    this.assertSequential(state, index);
    if (row.state !== 'PREDICTION_FROZEN') fail(`批次${batchId}只有冻结预测后才能解锁结果`);
    const predictionPath = path.join(this.batchDir(batchId), 'prediction.json');
    if (path.resolve(resultPath) === path.resolve(predictionPath)) fail('结果文件必须是独立文件，不能复用预测工件');
    const result = parseResult(readJson(resultPath), batchId, plan.readiness_gate);
    const prediction = parsePrediction(readJson(predictionPath), batchId, plan.readiness_gate);
    if (Date.parse(result.observed_at) <= Date.parse(prediction.predicted_at)) fail('结果observed_at必须晚于冻结预测predicted_at');
    const resultDigest = sha256(fs.readFileSync(resultPath));
    const predictionDigest = sha256(fs.readFileSync(predictionPath));
    const actualByField = new Map(result.targets.map((target) => [target.field_code, target]));
    const comparison: BatchComparison = {
      schema_version: 1, batch_id: batchId, prediction_sha256: predictionDigest, result_sha256: resultDigest,
      compared_at: new Date().toISOString(),
      targets: prediction.targets.map((target) => {
        const actual = actualByField.get(target.field_code);
        if (!actual) fail(`结果缺少预测目标${target.field_code}`);
        const error = actual.actual_value - target.predicted_value;
        return {
          field_code: target.field_code, predicted_value: target.predicted_value, actual_value: actual.actual_value,
          error, absolute_error: Math.abs(error),
          absolute_percentage_error: actual.actual_value === 0 ? null : Math.abs(error / actual.actual_value) * 100,
          interval_covered: target.predicted_lower == null || target.predicted_upper == null
            ? null : actual.actual_value >= target.predicted_lower && actual.actual_value <= target.predicted_upper,
        };
      }),
    };
    copyExclusive(resultPath, path.join(this.batchDir(batchId), 'result.json'));
    writeJsonAtomic(path.join(this.batchDir(batchId), 'comparison.json'), comparison);
    row.result_sha256 = resultDigest;
    row.comparison_sha256 = sha256(fs.readFileSync(path.join(this.batchDir(batchId), 'comparison.json')));
    row.state = 'RESULT_UNLOCKED';
    appendAudit(state, 'RESULT_UNLOCKED_AND_COMPARED', batchId, resultDigest);
    appendAudit(state, 'COMPARISON_GENERATED', batchId, row.comparison_sha256);
    this.save(state);
    this.writeReport();
    return comparison;
  }

  writeReport(): { jsonPath: string; markdownPath: string } {
    const { plan, state } = this.load();
    const completed = state.batches.filter((row) => row.state === 'RESULT_UNLOCKED');
    const comparisons: BatchComparison[] = completed.map((row) => readJson(path.join(this.batchDir(row.batch_id), 'comparison.json')) as BatchComparison);
    const predictions: FrozenPredictionArtifact[] = completed.map((row) => parsePrediction(readJson(path.join(this.batchDir(row.batch_id), 'prediction.json')), row.batch_id, plan.readiness_gate));
    const allTargets = comparisons.flatMap((comparison) => comparison.targets);
    const mae = allTargets.length ? allTargets.reduce((sum, item) => sum + item.absolute_error, 0) / allTargets.length : null;
    const rmse = allTargets.length ? Math.sqrt(allTargets.reduce((sum, item) => sum + item.error * item.error, 0) / allTargets.length) : null;
    const ape = allTargets.filter((item) => item.absolute_percentage_error != null);
    const intervals = allTargets.filter((item) => item.interval_covered != null);
    const spanDays = completed.length < 2 ? 0 : (Date.parse(completed[completed.length - 1].production_at) - Date.parse(completed[0].production_at)) / 86_400_000;
    const coveredMaterials = new Set(completed.map((row) => plan.batches.find((batch) => batch.batch_id === row.batch_id)!.material_scope));
    const coveredRegimes = new Set(completed.map((row) => plan.batches.find((batch) => batch.batch_id === row.batch_id)!.operating_regime));
    const hasTimeOut = completed.some((row) => plan.batches.find((batch) => batch.batch_id === row.batch_id)!.is_time_out);
    const missingCoverage: string[] = [];
    for (const material of plan.readiness_gate.declared_material_scope) if (!coveredMaterials.has(material)) missingCoverage.push(`原料范围:${material}`);
    for (const regime of plan.readiness_gate.declared_operating_regimes) if (!coveredRegimes.has(regime)) missingCoverage.push(`工况:${regime}`);
    if (!hasTimeOut) missingCoverage.push('时间外区间');
    if (completed.length < plan.readiness_gate.planned_min_independent_batches) missingCoverage.push(`独立批次不足:${completed.length}/${plan.readiness_gate.planned_min_independent_batches}`);
    if (spanDays < plan.readiness_gate.planned_min_calendar_days) missingCoverage.push(`日历跨度不足:${spanDays}/${plan.readiness_gate.planned_min_calendar_days}`);
    const blockedReasons = new Map<string, number>();
    predictions.flatMap((prediction) => prediction.blocked_reasons).forEach((reason) => blockedReasons.set(reason, (blockedReasons.get(reason) ?? 0) + 1));
    const recommendationSteps: number[] = [];
    const previous = new Map<string, number>();
    for (const prediction of predictions) {
      for (const recommendation of prediction.recommendations) {
        const prior = previous.get(recommendation.field_code);
        if (prior != null) recommendationSteps.push(Math.abs(recommendation.recommended_value - prior));
        previous.set(recommendation.field_code, recommendation.recommended_value);
      }
    }
    const evidenceComplete = completed.length === plan.batches.length && missingCoverage.length === 0;
    const report = {
      schema_version: 1,
      report_kind: plan.mode === 'HISTORICAL_BLIND' ? 'HISTORICAL_BLIND_REPORT' : 'OFFLINE_SHADOW_REPORT',
      pilot_id: plan.pilot_id,
      generated_at: new Date().toISOString(),
      plan_sha256: state.plan_sha256,
      audit_head_hash: state.audit[state.audit.length - 1].entry_hash,
      engineering_status: 'TOOLING_READY',
      evidence_status: evidenceComplete ? 'PLAN_COVERAGE_COMPLETE_REQUIRES_INDEPENDENT_REVIEW' : 'EVIDENCE_INCOMPLETE',
      truthful_disclaimer: '本报告仅汇总已导入并完成盲测的工件；不证明真实试点、模型资格、收益兑现或外部试点已经完成。',
      progress: { planned_batches: state.batches.length, imported_batches: state.batches.filter((row) => row.state !== 'PLANNED').length, completed_batches: completed.length, calendar_span_days: spanDays },
      metrics: {
        data_pass_rate: predictions.length ? predictions.filter((item) => item.data_passed).length / predictions.length : null,
        ood_rate: predictions.length ? predictions.filter((item) => item.ood_status === 'OUT').length / predictions.length : null,
        mae, rmse,
        mape: ape.length ? ape.reduce((sum, item) => sum + item.absolute_percentage_error!, 0) / ape.length : null,
        interval_coverage: intervals.length ? intervals.filter((item) => item.interval_covered).length / intervals.length : null,
        recommendation_mean_absolute_step: recommendationSteps.length ? recommendationSteps.reduce((sum, value) => sum + value, 0) / recommendationSteps.length : null,
        blocked_reasons: Object.fromEntries([...blockedReasons.entries()].sort((a, b) => b[1] - a[1])),
      },
      readiness_coverage: {
        missing: missingCoverage,
        note: '30批与3个月仅为规划参考；覆盖齐全也不自动构成通过结论，仍需独立评审。',
      },
      batches: state.batches,
    };
    const reportDir = this.file('reports');
    fs.mkdirSync(reportDir, { recursive: true });
    const jsonPath = path.join(reportDir, 'pilot-report.json');
    const markdownPath = path.join(reportDir, 'pilot-report.md');
    writeJsonAtomic(`${jsonPath}.new`, report);
    fs.renameSync(`${jsonPath}.new`, jsonPath);
    const format = (value: number | null): string => value == null ? '不可计算' : String(Math.round(value * 1_000_000) / 1_000_000);
    const md = [
      `# ${report.report_kind === 'HISTORICAL_BLIND_REPORT' ? '历史盲测' : 'Offline Shadow'} 自动报告`,
      '', `- 试点标识：${plan.pilot_id}`, `- 冻结方案 SHA-256：\`${state.plan_sha256}\``,
      `- 审计链头：\`${report.audit_head_hash}\``, `- 工程账：${report.engineering_status}`,
      `- 证据账：${report.evidence_status}`, '', `> ${report.truthful_disclaimer}`, '',
      '## 进度与统计', '',
      `- 计划/已主动导入/已解锁比对：${report.progress.planned_batches}/${report.progress.imported_batches}/${report.progress.completed_batches}`,
      `- 日历跨度：${format(spanDays)} 天`, `- 数据通过率：${format(report.metrics.data_pass_rate)}`,
      `- OOD 率：${format(report.metrics.ood_rate)}`, `- MAE：${format(mae)}`, `- RMSE：${format(rmse)}`,
      `- MAPE：${format(report.metrics.mape)}`, `- 预测区间覆盖率：${format(report.metrics.interval_coverage)}`,
      `- 建议平均绝对步长：${format(report.metrics.recommendation_mean_absolute_step)}`, '',
      '## Blocked 原因', '',
      ...(Object.keys(report.metrics.blocked_reasons).length ? Object.entries(report.metrics.blocked_reasons).map(([reason, count]) => `- ${reason}：${count}`) : ['- 无已完成批次的 Blocked 原因']),
      '', '## Data Readiness Gate 缺项', '',
      ...(missingCoverage.length ? missingCoverage.map((item) => `- ${item}`) : ['- 冻结方案声明的覆盖项已齐；仍须独立评审，不自动通过。']),
      '', `> ${report.readiness_coverage.note}`, '',
      '## 逐批工件 SHA-256', '',
      ...state.batches.flatMap((row) => [
        `### ${row.batch_id}`,
        `- 输入：${row.input_sha256 ? `\`${row.input_sha256}\`` : '未生成'}`,
        `- 预测：${row.prediction_sha256 ? `\`${row.prediction_sha256}\`` : '未生成'}`,
        `- 结果：${row.result_sha256 ? `\`${row.result_sha256}\`` : '未生成'}`,
        `- 比对：${row.comparison_sha256 ? `\`${row.comparison_sha256}\`` : '未生成'}`,
      ]),
      '',
    ].join('\n');
    fs.writeFileSync(`${markdownPath}.new`, md, { encoding: 'utf8', flag: 'w' });
    fs.renameSync(`${markdownPath}.new`, markdownPath);
    state.report_json_sha256 = sha256(fs.readFileSync(jsonPath));
    state.report_markdown_sha256 = sha256(fs.readFileSync(markdownPath));
    appendAudit(state, 'REPORT_JSON_GENERATED', null, state.report_json_sha256);
    appendAudit(state, 'REPORT_MARKDOWN_GENERATED', null, state.report_markdown_sha256);
    this.save(state);
    return { jsonPath, markdownPath };
  }

  verify(): void { this.load(); }
}
