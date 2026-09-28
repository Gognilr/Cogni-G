import crypto from 'crypto';
import Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import {
  ECONOMIC_RESULT_KINDS,
  ECONOMIC_RESULT_LAYERS,
  ECONOMIC_RESULT_CONTRACT,
  economicResultSha256,
  type EconomicResultInput,
  type EconomicResultLayer,
  type EconomicResultRecord,
} from '../shared/contracts/economic-result';
import { canonicalJson, semanticSha256Hex } from '../shared/contracts/canonical-hash';
import { auditRepository } from '../repositories/audit-repository';

export class EconomicResultError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'EconomicResultError';
  }
}

interface TaskRow { id: number; process_code: string | null; production_batch_id: string | null; }
interface EconomicRunRow {
  id: string;
  task_id: number;
  batch_id: string | null;
  economic_result_layer: EconomicResultLayer;
  economic_result_json: string;
  economic_result_sha256: string | null;
  confirmed_at: string | null;
  created_at: string;
}

function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new EconomicResultError('INVALID_RESULT', `${label} 必须是有限数值`);
  return value;
}

function text(value: unknown, label: string, required = true): string | null {
  const normalized = String(value ?? '').trim();
  if (!normalized && required) throw new EconomicResultError('INVALID_RESULT', `${label} 不能为空`);
  return normalized || null;
}

function numericMap(value: unknown, label: string): Record<string, number> {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new EconomicResultError('INVALID_RESULT', `${label} 必须是对象`);
  const out: Record<string, number> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const name = key.trim();
    if (!name) throw new EconomicResultError('INVALID_RESULT', `${label} 含空键`);
    out[name] = finite((value as Record<string, unknown>)[key], `${label}.${name}`);
  }
  return out;
}

function objectValue(value: unknown, label: string, required = true): Record<string, unknown> {
  if (value == null && !required) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new EconomicResultError('INVALID_RESULT', `${label} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

function parseResult(row: EconomicRunRow): EconomicResultRecord {
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(row.economic_result_json) as Record<string, unknown>; } catch {
    throw new EconomicResultError('RESULT_CORRUPTED', '经济结果正文不是合法 JSON');
  }
  if (payload.contract !== ECONOMIC_RESULT_CONTRACT || payload.run_id !== row.id) {
    throw new EconomicResultError('RESULT_CORRUPTED', '经济结果契约或运行 ID 不一致');
  }
  const record = payload as unknown as EconomicResultRecord;
  if (!row.economic_result_sha256 || economicResultSha256(record) !== row.economic_result_sha256) {
    throw new EconomicResultError('RESULT_TAMPERED', '经济结果正文与哈希不一致');
  }
  return record;
}

export class EconomicResultService {
  constructor(private readonly database?: Database.Database) {}

  private db(): Database.Database { return this.database ?? getDatabase(); }

  record(input: EconomicResultInput, actorName: string): EconomicResultRecord {
    const db = this.db();
    if (!Number.isInteger(input.task_id) || input.task_id <= 0) throw new EconomicResultError('INVALID_PARAM', 'task_id 不合法');
    if (!(ECONOMIC_RESULT_LAYERS as readonly string[]).includes(input.layer)) throw new EconomicResultError('INVALID_RESULT', '经济结果层级不合法');
    if (!(ECONOMIC_RESULT_KINDS as readonly string[]).includes(input.kind)) throw new EconomicResultError('INVALID_RESULT', '经济结果类型不合法');
    const task = db.prepare('SELECT id,process_code,production_batch_id FROM analysis_tasks WHERE id=?').get(input.task_id) as TaskRow | undefined;
    if (!task) throw new EconomicResultError('NOT_FOUND', '任务不存在');
    const currency = text(input.currency, 'currency')!;
    if (!/^[A-Z][A-Z0-9_-]{0,15}$/.test(currency)) throw new EconomicResultError('INVALID_RESULT', 'currency 必须是大写货币代码');
    const value = finite(input.value, 'value');
    const components = numericMap(input.components, 'components');
    const basis = objectValue(input.basis, 'basis');
    const batchId = text(input.production_batch_id ?? task.production_batch_id, 'production_batch_id', false);
    const sourceRunId = text(input.source_run_id, 'source_run_id', false);
    const evidenceSnapshotId = text(input.evidence_snapshot_id, 'evidence_snapshot_id', false);
    const confirmedBy = text(input.confirmed_by, 'confirmed_by', false);
    let sourceRun: { id: string; task_id: number; economic_result_layer: string; batch_id: string | null } | undefined;
    if (sourceRunId) {
      sourceRun = db.prepare('SELECT id,task_id,economic_result_layer,batch_id FROM economic_calculation_runs WHERE id=?').get(sourceRunId) as typeof sourceRun;
      if (!sourceRun) throw new EconomicResultError('SOURCE_RUN_NOT_FOUND', '来源经济运行不存在');
      if (sourceRun.task_id !== input.task_id) throw new EconomicResultError('SCOPE_MISMATCH', '来源经济运行与任务不一致');
    }
    if (input.layer === 'PRODUCTION_ACTUAL' || input.layer === 'FINANCE_CONFIRMED') {
      if (!batchId) throw new EconomicResultError('BATCH_REQUIRED', '生产实绩/财务确认必须绑定生产批次');
      const batch = db.prepare('SELECT process_code,status FROM production_batches WHERE id=?').get(batchId) as { process_code: string; status: string } | undefined;
      if (!batch || String(batch.status).toLowerCase() !== 'confirmed') throw new EconomicResultError('BATCH_NOT_CONFIRMED', '生产实绩/财务确认只接受 confirmed 批次');
      if (!task.process_code || batch.process_code !== task.process_code) throw new EconomicResultError('SCOPE_MISMATCH', '生产批次与任务工艺不一致');
      if (input.layer === 'PRODUCTION_ACTUAL' && !evidenceSnapshotId && !sourceRunId) {
        throw new EconomicResultError('EVIDENCE_REQUIRED', '生产实绩必须引用 evidence snapshot 或来源运行');
      }
    }
    const confirmationEvidence = objectValue(input.confirmation_evidence, 'confirmation_evidence', false);
    if (input.layer === 'FINANCE_CONFIRMED') {
      if (!sourceRun || sourceRun.economic_result_layer !== 'PRODUCTION_ACTUAL') {
        throw new EconomicResultError('SOURCE_LAYER_MISMATCH', '财务确认必须引用 PRODUCTION_ACTUAL 运行');
      }
      if (!confirmedBy || Object.keys(confirmationEvidence).length === 0) {
        throw new EconomicResultError('CONFIRMATION_EVIDENCE_REQUIRED', '财务确认必须记录确认人和确认依据');
      }
    }
    if (input.layer === 'OPPORTUNITY_ESTIMATE' && sourceRun && sourceRun.economic_result_layer === 'FINANCE_CONFIRMED') {
      throw new EconomicResultError('SOURCE_LAYER_MISMATCH', '机会估计不得从财务确认结果倒推');
    }
    const confirmedAt = input.layer === 'FINANCE_CONFIRMED' ? new Date().toISOString() : null;
    const runIdSeed = {
      task_id: input.task_id, layer: input.layer, kind: input.kind, value, currency, components,
      batch_id: batchId, source_run_id: sourceRunId, evidence_snapshot_id: evidenceSnapshotId,
      basis, confirmed_by: confirmedBy, confirmed_at: confirmedAt,
    };
    const resultHash = economicResultSha256({
      contract: ECONOMIC_RESULT_CONTRACT,
      run_id: 'pending',
      task_id: input.task_id,
      layer: input.layer,
      kind: input.kind,
      value,
      currency,
      components,
      production_batch_id: batchId,
      source_run_id: sourceRunId,
      evidence_snapshot_id: evidenceSnapshotId,
      basis,
      confirmed_by: confirmedBy,
      confirmed_at: confirmedAt,
    });
    // 裸摘要并截断到 32 位：这是主键的固定形状 `i7-<32hex>`，不是防篡改摘要——
    // 完整性由 `economic_result_sha256` 单独承担，此处截断只影响碰撞概率，不削弱任何校验。
    const runId = `i7-${semanticSha256Hex('econ.result-run-id', { ...runIdSeed, resultHash }).slice(0, 32)}`;
    const same = db.prepare('SELECT * FROM economic_calculation_runs WHERE id=?').get(runId) as EconomicRunRow | undefined;
    if (same) return parseResult(same);
    const body: EconomicResultRecord = {
      contract: ECONOMIC_RESULT_CONTRACT,
      run_id: runId,
      task_id: input.task_id,
      layer: input.layer,
      kind: input.kind,
      value,
      currency,
      components,
      production_batch_id: batchId,
      source_run_id: sourceRunId,
      evidence_snapshot_id: evidenceSnapshotId,
      basis,
      confirmed_by: confirmedBy,
      confirmation_evidence: Object.keys(confirmationEvidence).length ? confirmationEvidence : null,
      confirmed_at: confirmedAt,
      economic_result_json: '',
      economic_result_sha256: '',
      created_at: new Date().toISOString(),
    };
    body.economic_result_sha256 = economicResultSha256(body);
    body.economic_result_json = canonicalJson(body);
    const snapshot = canonicalJson({ contract: ECONOMIC_RESULT_CONTRACT, layer: input.layer, result: body, source_run_id: sourceRunId });
    const componentsValue = (name: string): number | null => components[name] == null ? null : components[name];
    db.prepare(`INSERT INTO economic_calculation_runs
      (id,batch_id,task_id,calculation_type,status,raw_cost,energy_cost,product_revenue,byproduct_revenue,contribution_margin,
       calculation_snapshot_json,created_at,source_evidence_sha256,economic_result_layer,economic_result_json,economic_result_sha256,
       source_run_id,confirmed_by,confirmed_at)
      VALUES (?,?,?, ?, 'COMPLETE', ?,?,?,?, ?, ?,?,?,?,?,?,?,?,?)`).run(
      runId, batchId, input.task_id, input.layer === 'OPPORTUNITY_ESTIMATE' ? 'ESTIMATED' : 'ACTUAL',
      componentsValue('raw_cost'), componentsValue('energy_cost'), componentsValue('product_revenue'),
      componentsValue('byproduct_revenue'), value, snapshot, body.created_at, body.economic_result_sha256,
      input.layer, body.economic_result_json, body.economic_result_sha256, sourceRunId, confirmedBy, confirmedAt,
    );
    if (!this.database) {
      auditRepository.writeAuditLog({
        action_code: 'ECONOMIC_RESULT_LAYER_RECORDED',
        action_target_type: 'economic_calculation_run',
        action_target_uuid: runId,
        operator_name: actorName,
        detail_json: JSON.stringify({ task_id: input.task_id, layer: input.layer, result_sha256: body.economic_result_sha256 }),
      });
    }
    return body;
  }

  get(runId: string): EconomicResultRecord | null {
    const row = this.db().prepare('SELECT * FROM economic_calculation_runs WHERE id=?').get(runId) as EconomicRunRow | undefined;
    return row ? parseResult(row) : null;
  }

  listForTask(taskId: number): EconomicResultRecord[] {
    return (this.db().prepare(`SELECT * FROM economic_calculation_runs
      WHERE task_id=? AND economic_result_json<>'{}' ORDER BY created_at ASC,rowid ASC`).all(taskId) as EconomicRunRow[]).map(parseResult);
  }
}

export const economicResultService = new EconomicResultService();
