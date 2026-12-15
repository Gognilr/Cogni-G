import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { canonicalJson, contentSha256 } from '../shared/contracts/canonical-hash';
import type { DecisionCandidateEnvelope } from '../shared/contracts/candidate-admission';
import type { CandidateIndependentPrediction } from '../shared/contracts/candidate-admission';
import { mlBridgeService } from './ml-bridge-service';
import { taskContextBuilder } from './task-context-builder';
import { processRepository } from '../repositories/process-repository';
import type { GovernanceDuty, GovernanceScope } from './governance-service';
import { constraintCompilerService } from './constraint-compiler-service';
import { CandidateAdmissionService, type CandidatePredictionResolver } from './candidate-admission-service';
import { robustOptimizationService } from './robust-optimization-service';
import { stressScenarioService } from './stress-scenario-service';
import { safetyShieldService } from './safety-shield-service';
import { DecisionProofService } from './decision-proof-service';

type DB = Database.Database;
export type PipelineStatus = 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'SUPERSEDED';
export type PipelineStep = 'O1_CONSTRAINTS' | 'O2_ADMISSION' | 'O3_ROBUST' | 'O4_STRESS' | 'O5_SHIELD' | 'C6_RECEIPT';

export interface PipelineActor { userId: number; name: string; role: 'admin' | 'operator' }
export interface PipelineAuthorization { grant_id: string; duty: GovernanceDuty; scope: GovernanceScope }
export interface DecisionPipelineInput {
  manifest_id: number;
  idempotency_key: string;
  intent: { goal: string; preferred_strategy?: 'CONSERVATIVE' | 'BALANCED' | 'AGGRESSIVE' | null };
  candidates: DecisionCandidateEnvelope[];
  objective_senses: Record<string, 'maximize' | 'minimize'>;
  supersedes_run_id?: string | null;
}

export interface PipelineStepReceipt {
  step: PipelineStep;
  status: 'PASSED' | 'REJECTED';
  output_sha256: string;
  output: Record<string, unknown>;
  created_at: string;
}

export interface DecisionPipelineState {
  run_id: string;
  manifest_id: number;
  idempotency_key: string;
  request_sha256: string;
  version_sha256: string;
  status: PipelineStatus;
  failure_code: string | null;
  supersedes_run_id: string | null;
  superseded_by_run_id: string | null;
  steps: PipelineStepReceipt[];
  receipt_id: string | null;
}

interface PipelineAuditDetail {
  run_id: string;
  manifest_id: number;
  idempotency_key: string;
  request_sha256: string;
  version_sha256: string;
  state: PipelineStatus;
  failure_code?: string | null;
  supersedes_run_id?: string | null;
  superseded_by_run_id?: string | null;
  request?: DecisionPipelineInput;
  step_receipt?: PipelineStepReceipt;
  receipt_id?: string | null;
}

export class DecisionPipelineError extends Error {
  constructor(public readonly code: string, message: string, public readonly runId: string | null = null) {
    super(`${code}: ${message}`);
    this.name = 'DecisionPipelineError';
  }
}

const PIPELINE_TARGET = 'decision_pipeline_run';
const PIPELINE_ACTIONS = ['DECISION_PIPELINE_STARTED', 'DECISION_PIPELINE_STEP_RECORDED', 'DECISION_PIPELINE_COMPLETED', 'DECISION_PIPELINE_FAILED', 'DECISION_PIPELINE_CANCELLED', 'DECISION_PIPELINE_SUPERSEDED'];
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/;

function text(value: unknown, label: string, max = 512): string {
  const result = typeof value === 'string' ? value.trim() : '';
  if (!result || result.length > max) throw new DecisionPipelineError('INVALID_PARAM', `${label} 不能为空且不得超过 ${max} 字符`);
  return result;
}

function parseDetail(raw: string | null): PipelineAuditDetail | null {
  try { return raw ? JSON.parse(raw) as PipelineAuditDetail : null; } catch { return null; }
}

function yieldToMainLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

function applyCandidateOverrides(value: unknown, overrides: Record<string, number>): unknown {
  if (Array.isArray(value)) return value.map(item => applyCandidateOverrides(item, overrides));
  if (!value || typeof value !== 'object') return value;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) out[key] = applyCandidateOverrides(item, overrides);
  const next = typeof source.field_code === 'string' ? overrides[source.field_code] : undefined;
  if (typeof next === 'number' && Number.isFinite(next)) {
    for (const key of ['actual_value', 'current_value', 'value_number', 'value']) {
      if (Object.prototype.hasOwnProperty.call(out, key) && typeof out[key] === 'number') out[key] = next;
    }
  }
  return out;
}

function parseIndependentPrediction(raw: Record<string, unknown>, envelope: DecisionCandidateEnvelope): CandidateIndependentPrediction | null {
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(String(raw.prediction_json || '{}')) as Record<string, unknown>; } catch { return null; }
  const source = (parsed.predictions ?? parsed) as unknown;
  const rows: Record<string, unknown> = {};
  if (Array.isArray(source)) {
    for (const item of source) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const code = typeof row.field_code === 'string' ? row.field_code : typeof row.field_name === 'string' ? row.field_name : '';
      if (code) rows[code] = row;
    }
  } else if (source && typeof source === 'object') Object.assign(rows, source);
  const predicted_outcomes: CandidateIndependentPrediction['predicted_outcomes'] = {};
  for (const [code, expected] of Object.entries(envelope.predicted_outcomes)) {
    const row = rows[code];
    const object = row && typeof row === 'object' ? row as Record<string, unknown> : {};
    const point = typeof object.predicted_value === 'number' ? object.predicted_value : typeof object.value === 'number' ? object.value : typeof object.point === 'number' ? object.point : null;
    if (point == null || !Number.isFinite(point)) continue;
    predicted_outcomes[code] = { point, unit: expected.unit,
      ...(typeof object.lower === 'number' ? { lower: object.lower } : {}),
      ...(typeof object.upper === 'number' ? { upper: object.upper } : {}) };
  }
  const rawOod = String(raw.ood_status || 'unknown').toLowerCase();
  const ood: CandidateIndependentPrediction['ood'] = rawOod === 'in_dist' ? 'IN_DOMAIN' : rawOod === 'near_boundary' ? 'NEAR_BOUNDARY' : rawOod === 'out_of_dist' ? 'OUT_OF_DOMAIN' : 'UNKNOWN';
  const intervalAvailable = Object.keys(envelope.predicted_outcomes).length > 0 && Object.keys(envelope.predicted_outcomes).every(code => predicted_outcomes[code]?.lower !== undefined && predicted_outcomes[code]?.upper !== undefined);
  return { predicted_outcomes, ood, interval_available: intervalAvailable, interval_reason: intervalAvailable ? null : 'ML_OUTPUT_INTERVAL_MISSING', cvar_status: 'UNAVAILABLE' };
}

export class DecisionPipelineOrchestrator {
  constructor(private readonly database?: DB, private readonly predictionResolver?: CandidatePredictionResolver) {}
  private db(): DB { return this.database ?? getDatabase(); }

  private manifestFacts(manifestId: number): { task_id: number; process_code: string; evidence_snapshot_id: string; model_version: string; rule_check: 'PASS' | 'FAIL'; mechanism_check: 'PASS' | 'FAIL'; version_sha256: string } {
    const row = this.db().prepare(`SELECT m.id,m.task_id,m.evidence_snapshot_id,m.input_snapshot_sha256,m.model_version,
      m.model_pool_sha256,m.graph_sha256,m.rule_set_sha256,m.unit_set_sha256,m.algorithm_version,
      m.manifest_sha256,m.compiler_artifact_uid,t.process_code,s.snapshot_status,s.snapshot_sha256,
      s.rule_status,s.evidence_json
      FROM decision_run_manifests m
      LEFT JOIN analysis_tasks t ON t.id=m.task_id
      LEFT JOIN production_evidence_snapshots s ON s.id=m.evidence_snapshot_id
      WHERE m.id=?`).get(manifestId) as Record<string, unknown> | undefined;
    if (!row) throw new DecisionPipelineError('MANIFEST_NOT_FOUND', `运行清单 ${manifestId} 不存在`);
    if (row.algorithm_version === 'decision-local-four.v1') throw new DecisionPipelineError('READ_ONLY_MANIFEST', '本机对照仅供参考');
    if (!Number.isSafeInteger(row.task_id) || !row.process_code || !row.evidence_snapshot_id) {
      throw new DecisionPipelineError('MANIFEST_SCOPE_INCOMPLETE', '运行清单缺少 task/process/evidence 作用域');
    }
    if (row.snapshot_status !== 'VALID') throw new DecisionPipelineError('PRODUCTION_EVIDENCE_INVALID', '生产证据快照不是 VALID');
    let evidence: Record<string, unknown> = {};
    try { evidence = JSON.parse(String(row.evidence_json || '{}')) as Record<string, unknown>; } catch { evidence = {}; }
    const dimensions = evidence.dims && typeof evidence.dims === 'object' ? evidence.dims as Record<string, unknown> : {};
    const ruleCheck = String(row.rule_status || '').toLowerCase() === 'corroborated' ? 'PASS' : 'FAIL';
    const mechanismCheck = dimensions.physicsCheckPassed === true ? 'PASS' : 'FAIL';
    const versionBody = {
      manifest_id: row.id, task_id: row.task_id, process_code: row.process_code,
      evidence_snapshot_id: row.evidence_snapshot_id, snapshot_sha256: row.snapshot_sha256,
      input_snapshot_sha256: row.input_snapshot_sha256, model_version: row.model_version,
      model_pool_sha256: row.model_pool_sha256, graph_sha256: row.graph_sha256,
      rule_set_sha256: row.rule_set_sha256, unit_set_sha256: row.unit_set_sha256,
      algorithm_version: row.algorithm_version, manifest_sha256: row.manifest_sha256,
      compiler_artifact_uid: row.compiler_artifact_uid,
      rule_status: row.rule_status, evidence_json: row.evidence_json,
    };
    return { task_id: Number(row.task_id), process_code: String(row.process_code), evidence_snapshot_id: String(row.evidence_snapshot_id), model_version: String(row.model_version || ''), rule_check: ruleCheck, mechanism_check: mechanismCheck, version_sha256: contentSha256(versionBody) };
  }

  private assertAuthoritativeModels(candidates: DecisionCandidateEnvelope[], manifest: ReturnType<DecisionPipelineOrchestrator['manifestFacts']>): void {
    const ids = [...new Set(candidates.map(candidate => candidate.model_registry_id))];
    for (const id of ids) {
      if (!Number.isSafeInteger(id) || id <= 0) throw new DecisionPipelineError('MODEL_REGISTRY_ID_INVALID', '候选 model_registry_id 必须是正整数');
      const row = this.db().prepare(`SELECT id,model_version,process_code,status FROM ml_model_registry WHERE id=?`).get(id) as Record<string, unknown> | undefined;
      if (!row) throw new DecisionPipelineError('MODEL_REGISTRY_NOT_FOUND', `候选引用的模型注册记录 ${id} 不存在`);
      if (row.process_code !== manifest.process_code) throw new DecisionPipelineError('MODEL_REGISTRY_SCOPE_MISMATCH', `模型 ${id} 不属于 manifest 工艺 ${manifest.process_code}`);
      if (row.model_version !== manifest.model_version) throw new DecisionPipelineError('MODEL_REGISTRY_VERSION_MISMATCH', `模型 ${id} 与 manifest 模型版本不一致`);
      if (row.status !== 'active' && row.status !== 'approved') throw new DecisionPipelineError('MODEL_REGISTRY_NOT_AUTHORITATIVE', `模型 ${id} 不是 active/approved 权威版本`);
    }
  }

  /**
   * V6.3 O-4：流水线状态一律读 `decision_pipeline_run_events`（v83 追加式台账），
   * 不再读 `audit_logs`。
   *
   * 原因是硬事实而非洁癖：`archive-maintenance-service.archiveOldAuditLogs()` 会把
   * 90 天前的审计行搬进 archive.db 并从主库删除，而编排器只读主库。继续读审计表意味着
   * 归档一发生，同一 manifest + 幂等键就会被判为全新请求——`SUPERSEDE_REQUIRED` 保护
   * 与历史 run 读取一起失效。审计行照旧写、照旧可归档，状态另存一份不参与归档的台账。
   */
  private rows(runId?: string, manifestId?: number): Array<{ action_code: string; detail_json: string | null; created_at: string }> {
    if (manifestId !== undefined) {
      // v83: idx_pipeline_run_events_manifest(manifest_id,action_code,id).
      return this.db().prepare(`SELECT action_code,detail_json,created_at FROM decision_pipeline_run_events
        WHERE manifest_id=? AND action_code='DECISION_PIPELINE_STARTED' ORDER BY id ASC`).all(manifestId) as
        Array<{ action_code: string; detail_json: string | null; created_at: string }>;
    }
    const params: unknown[] = [...PIPELINE_ACTIONS];
    let where = `action_code IN (${PIPELINE_ACTIONS.map(() => '?').join(',')})`;
    if (runId) { where += ' AND run_id=?'; params.push(runId); }
    return this.db().prepare(`SELECT action_code,detail_json,created_at FROM decision_pipeline_run_events WHERE ${where} ORDER BY id ASC`).all(...params) as Array<{ action_code: string; detail_json: string | null; created_at: string }>;
  }

  get(runId: unknown): DecisionPipelineState | null {
    const id = text(runId, 'run_id', 128);
    const rows = this.rows(id);
    if (rows.length === 0) return null;
    const details = rows.map(row => ({ ...row, detail: parseDetail(row.detail_json) })).filter(row => row.detail?.run_id === id);
    const start = details.find(row => row.action_code === 'DECISION_PIPELINE_STARTED')?.detail;
    if (!start) throw new DecisionPipelineError('PIPELINE_AUDIT_CORRUPTED', `流水线 ${id} 缺少起始收据`, id);
    const steps = details.flatMap(row => row.detail?.step_receipt ? [row.detail.step_receipt] : []);
    let status: PipelineStatus = 'RUNNING';
    let failureCode: string | null = null;
    let receiptId: string | null = null;
    let supersededBy: string | null = null;
    for (const row of details) {
      if (!row.detail) continue;
      status = row.detail.state;
      failureCode = row.detail.failure_code ?? failureCode;
      receiptId = row.detail.receipt_id ?? receiptId;
      supersededBy = row.detail.superseded_by_run_id ?? supersededBy;
    }
    return {
      run_id: id, manifest_id: start.manifest_id, idempotency_key: start.idempotency_key,
      request_sha256: start.request_sha256, version_sha256: start.version_sha256,
      status, failure_code: failureCode, supersedes_run_id: start.supersedes_run_id ?? null,
      superseded_by_run_id: supersededBy, steps, receipt_id: receiptId,
    };
  }

  private findByIdempotency(manifestId: number, key: string): DecisionPipelineState | null {
    for (const row of this.rows(undefined, manifestId)) {
      const detail = parseDetail(row.detail_json);
      if (row.action_code === 'DECISION_PIPELINE_STARTED' && detail?.manifest_id === manifestId && detail.idempotency_key === key) return this.get(detail.run_id);
    }
    return null;
  }

  private requestFromRun(runId: string): DecisionPipelineInput {
    for (const row of this.rows(runId)) {
      const detail = parseDetail(row.detail_json);
      if (row.action_code === 'DECISION_PIPELINE_STARTED' && detail?.request) return detail.request;
    }
    throw new DecisionPipelineError('PIPELINE_REPLAY_UNAVAILABLE', '起始收据缺少可重放请求', runId);
  }

  /**
   * 审计行与运行台账**同一事务**写入。两者必须同生共死：只写台账会让审计链缺一环，
   * 只写审计会让状态在归档后消失，任一半写都会把 O-4 的缺陷换个形式留下。
   */
  private write(action: string, detail: PipelineAuditDetail, actor: PipelineActor): void {
    const body = canonicalJson(detail);
    const db = this.db();
    try {
      db.transaction(() => {
        auditRepository.writeAuditLog({
          action_code: action,
          action_target_type: PIPELINE_TARGET,
          action_target_id: detail.manifest_id,
          action_target_uuid: detail.run_id,
          operator_name: actor.name,
          detail_json: body,
        }, db);
        db.prepare(`INSERT INTO decision_pipeline_run_events
          (run_id, manifest_id, action_code, detail_json, operator_name, created_at)
          VALUES (?,?,?,?,?,?)`).run(
          detail.run_id, detail.manifest_id, action, body, actor.name, new Date().toISOString(),
        );
      })();
    } catch (error) {
      throw new DecisionPipelineError('PIPELINE_AUDIT_WRITE_FAILED', `${action} 审计落账失败：${(error as Error).message}`, detail.run_id);
    }
  }

  private normalize(input: DecisionPipelineInput): DecisionPipelineInput {
    if (!Number.isSafeInteger(input?.manifest_id) || input.manifest_id <= 0) throw new DecisionPipelineError('INVALID_PARAM', 'manifest_id 必须是正整数');
    const key = text(input.idempotency_key, 'idempotency_key', 128);
    if (!ID.test(key)) throw new DecisionPipelineError('INVALID_PARAM', 'idempotency_key 格式不合法');
    const goal = text(input.intent?.goal, 'intent.goal', 1000);
    if (!Array.isArray(input.candidates) || input.candidates.length === 0 || input.candidates.length > 100) throw new DecisionPipelineError('CANDIDATES_INVALID', '候选数量必须在 1–100 之间');
    const senses = Object.fromEntries(Object.entries(input.objective_senses || {}).filter(([key, value]) => key.trim() && (value === 'maximize' || value === 'minimize')).sort(([a], [b]) => a.localeCompare(b)));
    if (Object.keys(senses).length === 0) throw new DecisionPipelineError('OBJECTIVES_REQUIRED', '至少需要一个目标方向');
    return { manifest_id: input.manifest_id, idempotency_key: key, intent: { goal, preferred_strategy: input.intent.preferred_strategy ?? null }, candidates: input.candidates, objective_senses: senses, supersedes_run_id: input.supersedes_run_id ?? null };
  }

  private async recordStep(run: DecisionPipelineState, step: PipelineStep, output: Record<string, unknown>, actor: PipelineActor): Promise<DecisionPipelineState> {
    const receipt: PipelineStepReceipt = { step, status: 'PASSED', output_sha256: contentSha256(output), output, created_at: new Date().toISOString() };
    this.write('DECISION_PIPELINE_STEP_RECORDED', {
      run_id: run.run_id, manifest_id: run.manifest_id, idempotency_key: run.idempotency_key,
      request_sha256: run.request_sha256, version_sha256: run.version_sha256, state: 'RUNNING', step_receipt: receipt,
    }, actor);
    await yieldToMainLoop();
    const current = this.get(run.run_id);
    if (!current) throw new DecisionPipelineError('PIPELINE_AUDIT_CORRUPTED', '步骤落账后流水线不可读', run.run_id);
    if (current.status === 'CANCELLED') throw new DecisionPipelineError('PIPELINE_CANCELLED', '流水线已取消', run.run_id);
    return current;
  }

  async start(input: DecisionPipelineInput, actor: PipelineActor, authorization: PipelineAuthorization, sessionGuard?: () => void): Promise<DecisionPipelineState> {
    const request = this.normalize(input);
    const manifest = this.manifestFacts(request.manifest_id);
    this.assertAuthoritativeModels(request.candidates, manifest);
    const requestSha = contentSha256({ ...request, supersedes_run_id: request.supersedes_run_id ?? null });
    const prior = this.findByIdempotency(request.manifest_id, request.idempotency_key);
    if (prior) {
      if (prior.request_sha256 !== requestSha) throw new DecisionPipelineError('IDEMPOTENCY_CONFLICT', '同一幂等键绑定了不同请求', prior.run_id);
      if (prior.version_sha256 !== manifest.version_sha256) throw new DecisionPipelineError('STALE_VERSION_REPLAY', '运行清单或证据版本已变化，必须显式 supersede', prior.run_id);
      if (prior.status === 'COMPLETED') return prior;
      if (prior.status !== 'RUNNING') throw new DecisionPipelineError('PIPELINE_RETRY_REQUIRED', `${prior.status} 流水线必须使用 retry`, prior.run_id);
      return this.execute(request, prior, actor, authorization, manifest, sessionGuard);
    }
    const active = this.latestForManifest(request.manifest_id);
    if (active && active.status !== 'FAILED' && active.status !== 'CANCELLED' && request.supersedes_run_id !== active.run_id) {
      throw new DecisionPipelineError('SUPERSEDE_REQUIRED', 'manifest 已有流水线，必须显式提供 supersedes_run_id', active.run_id);
    }
    if (request.supersedes_run_id) {
      const target = this.get(request.supersedes_run_id);
      if (!target || target.manifest_id !== request.manifest_id || target.superseded_by_run_id) throw new DecisionPipelineError('SUPERSEDE_TARGET_INVALID', 'supersede 目标不是同一 manifest 的活动流水线');
    }
    const runId = `dpr-${contentSha256({ manifest_id: request.manifest_id, idempotency_key: request.idempotency_key }).slice(0, 32)}`;
    this.write('DECISION_PIPELINE_STARTED', {
      run_id: runId, manifest_id: request.manifest_id, idempotency_key: request.idempotency_key,
      request_sha256: requestSha, version_sha256: manifest.version_sha256, state: 'RUNNING',
      supersedes_run_id: request.supersedes_run_id ?? null, request,
    }, actor);
    if (request.supersedes_run_id) {
      this.write('DECISION_PIPELINE_SUPERSEDED', {
        run_id: request.supersedes_run_id, manifest_id: request.manifest_id, idempotency_key: request.idempotency_key,
        request_sha256: requestSha, version_sha256: manifest.version_sha256, state: 'SUPERSEDED', superseded_by_run_id: runId,
      }, actor);
    }
    const state = this.get(runId) as DecisionPipelineState;
    return this.execute(request, state, actor, authorization, manifest, sessionGuard);
  }

  private latestForManifest(manifestId: number): DecisionPipelineState | null {
    const starts = this.rows(undefined, manifestId).map(row => parseDetail(row.detail_json)).filter((detail): detail is PipelineAuditDetail => !!detail && detail.manifest_id === manifestId && !!detail.run_id);
    const ids = [...new Set(starts.map(item => item.run_id))];
    return ids.length ? this.get(ids[ids.length - 1]) : null;
  }

  /**
   * R2 页面恢复用的只读快照：主进程按 manifest 返回最近一次流水线状态。
   *
   * 页面不能自行拼接 run_id，也不能直接读取 audit_logs；由编排器复用同一套
   * 审计重放逻辑，才能把 RUNNING/FAILED/CANCELLED 状态安全地交给受权任务页。
   */
  getLatestForManifest(manifestId: number): DecisionPipelineState | null {
    if (!Number.isSafeInteger(manifestId) || manifestId <= 0) return null;
    return this.latestForManifest(manifestId);
  }

  private async execute(request: DecisionPipelineInput, initial: DecisionPipelineState, actor: PipelineActor, authorization: PipelineAuthorization, manifest: ReturnType<DecisionPipelineOrchestrator['manifestFacts']>, sessionGuard?: () => void): Promise<DecisionPipelineState> {
    let state = initial;
    const outputs = new Map(state.steps.map(step => [step.step, step.output]));
    const ensureSession = () => {
      sessionGuard?.();
      const persisted = this.get(state.run_id);
      if (persisted?.status === 'CANCELLED') throw new DecisionPipelineError('PIPELINE_CANCELLED', '流水线已取消', state.run_id);
      if (persisted?.status === 'SUPERSEDED') throw new DecisionPipelineError('PIPELINE_SUPERSEDED', '流水线已被替代', state.run_id);
      if (this.manifestFacts(request.manifest_id).version_sha256 !== state.version_sha256) throw new DecisionPipelineError('STALE_VERSION_DURING_RUN', '运行期间版本事实发生变化', state.run_id);
    };
    try {
      ensureSession();
      let o1 = outputs.get('O1_CONSTRAINTS');
      if (!o1) {
        const requiredFields = [...new Set(request.candidates.flatMap(candidate => candidate.variables.map(variable => variable.field_code)))];
        const set = constraintCompilerService.compileForProcess(manifest.process_code, { operation: request.candidates.some(c => c.source === 'DE_STRATEGY') ? 'STRATEGY_POINT' : 'GPBO', taskId: manifest.task_id, snapshotRef: manifest.evidence_snapshot_id, requiredFields }, this.db());
        if (set.status === 'BLOCKED') throw new DecisionPipelineError('O1_CONSTRAINTS_BLOCKED', set.failure_codes.join(','), state.run_id);
        o1 = set as unknown as Record<string, unknown>;
        state = await this.recordStep(state, 'O1_CONSTRAINTS', o1, actor); outputs.set('O1_CONSTRAINTS', o1);
      }
      ensureSession();
      let o2 = outputs.get('O2_ADMISSION');
      if (!o2) {
        const set = o1 as unknown as ReturnType<typeof constraintCompilerService.compileForProcess>;
        const authoritative = request.candidates.map(candidate => ({ ...candidate, snapshot_id: manifest.evidence_snapshot_id, process_code: manifest.process_code, constraint_set_sha256: set.content_sha256 }));
        // predictEphemeral 属于潜在长耗时 ML 调用，明确在任何 SQLite transaction 之外完成；
        // CandidateAdmissionService 仅在全部预测返回后才开启候选+审计的短事务。
        const taskDetail = processRepository.getTaskDetail(manifest.task_id);
        let baseContext: Record<string, unknown> | null = null;
        try { if (taskDetail) baseContext = taskContextBuilder.build(taskDetail) as unknown as Record<string, unknown>; } catch { baseContext = null; }
        const service = new CandidateAdmissionService(this.db());
        const resolver = this.predictionResolver ?? (async (envelope: DecisionCandidateEnvelope) => {
          if (!baseContext) return null;
          const context = applyCandidateOverrides(JSON.parse(JSON.stringify(baseContext)), Object.fromEntries(envelope.variables.map(variable => [variable.field_code, variable.to_value])));
          const output = await mlBridgeService.predictEphemeral({ task_id: manifest.task_id, context_json: context as Record<string, unknown> });
          return parseIndependentPrediction(output as unknown as Record<string, unknown>, envelope);
        });
        const predictions: Record<string, CandidateIndependentPrediction | null> = {};
        for (const envelope of authoritative) {
          try { predictions[envelope.candidate_id] = await resolver(envelope); } catch { predictions[envelope.candidate_id] = null; }
        }
        ensureSession();
        const admitted = service.admitBatch({ manifest_id: request.manifest_id, actor: { user_id: actor.userId, name: actor.name }, governance: authorization, candidates: authoritative.map(envelope => ({ envelope, constraint_set: set, objective_senses: request.objective_senses, independent_prediction: predictions[envelope.candidate_id] })) }, this.db());
        o2 = { ...admitted, independent_predictions: predictions } as unknown as Record<string, unknown>;
        state = await this.recordStep(state, 'O2_ADMISSION', o2, actor); outputs.set('O2_ADMISSION', o2);
        if (!admitted.feasible) throw new DecisionPipelineError('O2_NO_FEASIBLE_CANDIDATE', admitted.no_feasible_reason_codes.join(','), state.run_id);
      }
      ensureSession();
      let o3 = outputs.get('O3_ROBUST');
      if (!o3) {
        const admission = o2 as unknown as { decisions: Array<{ candidate_id: string; status: 'ACCEPTED' | 'CONDITIONAL' | 'REJECTED' }>; independent_predictions: Record<string, CandidateIndependentPrediction | null> };
        const byId = new Map(admission.decisions.map(item => [item.candidate_id, item.status]));
        const robust = robustOptimizationService.filter({ candidates: request.candidates.map(envelope => {
          const prediction = admission.independent_predictions[envelope.candidate_id];
          const outcomes = prediction?.predicted_outcomes ?? {};
          return { envelope, admission_status: byId.get(envelope.candidate_id), objective_values: Object.fromEntries(Object.entries(outcomes).map(([key, value]) => [key, value.point])), objective_intervals: Object.fromEntries(Object.entries(outcomes).filter(([, value]) => value.lower != null && value.upper != null).map(([key, value]) => [key, { lower: value.lower as number, upper: value.upper as number, unit: value.unit }])), uncertainty_score: prediction?.ood === 'IN_DOMAIN' ? 0 : prediction?.ood === 'NEAR_BOUNDARY' ? 0.5 : 1, cvar: prediction?.cvar ?? null, cvar_status: prediction?.cvar_status ?? 'UNAVAILABLE' };
        }), objective_senses: request.objective_senses });
        o3 = robust as unknown as Record<string, unknown>;
        state = await this.recordStep(state, 'O3_ROBUST', o3, actor); outputs.set('O3_ROBUST', o3);
        if (!robust.feasible) throw new DecisionPipelineError('O3_NO_ROBUST_CANDIDATE', robust.rejected.flatMap(item => item.reason_codes).join(','), state.run_id);
      }
      ensureSession();
      let o4 = outputs.get('O4_STRESS');
      if (!o4) {
        const robust = o3 as unknown as ReturnType<typeof robustOptimizationService.filter>;
        const scenarios = stressScenarioService.buildScenarioMatrix();
        const admissionOutput = o2 as unknown as { decisions: Array<{ candidate_id: string; status: string }>; independent_predictions: Record<string, CandidateIndependentPrediction | null> };
        const admissionById = new Map(admissionOutput.decisions.map(item => [item.candidate_id, item.status]));
        const stressBase = stressScenarioService.analyze({ scenarios, objective_senses: request.objective_senses, max_violation_probability: 0, candidates: robust.strategy_points.map(point => {
          // O2 已使用同一权威 O1 集逐候选求值并落账；O4 只消费该准入事实，
          // 不以 renderer 自报 gate 替代它。精确扰动模型暂由 predicted interval 承载。
          const admitted = admissionById.get(point.candidate_id) !== 'REJECTED';
          const authoritativeOod = admissionOutput.independent_predictions[point.candidate_id]?.ood;
          return { candidate_id: point.candidate_id, strategy_label: point.label, admission_status: admitted ? 'ACCEPTED' : 'REJECTED', evaluations: scenarios.map(scenario => ({ candidate_id: point.candidate_id, scenario_id: scenario.scenario_id, objective_values: point.worst_case_objectives, constraint_margins: { [(o1 as { content_sha256: string }).content_sha256]: admitted ? 1 : -1 }, model_mismatch_score: authoritativeOod === 'IN_DOMAIN' ? 0 : 1, status: 'EVALUATED' as const, reason_codes: ['CONSERVATIVE_O3_INTERVAL_REUSE', 'INDEPENDENT_STRESS_EXECUTOR_UNAVAILABLE'] })) };
        }) });
        // 当前仓库没有把抽象压力因子映射到工艺字段并逐场景调用 ML 的统一执行器。
        // 因此这里明确记录为 O3 区间的保守复用，绝不声称是独立 ML 重算。
        const { content_sha256: _stressBaseSha256, ...stressBody } = stressBase;
        const stressWithProvenance = { ...stressBody, evaluation_mode: 'CONSERVATIVE_O3_INTERVAL_REUSE', independent_ml_recalculation: false, evidence_source: 'O3_ROBUST_WORST_CASE', warnings: [...stressBase.warnings, 'INDEPENDENT_STRESS_EXECUTOR_UNAVAILABLE'] };
        const stress = { ...stressWithProvenance, content_sha256: contentSha256(stressWithProvenance) };
        o4 = stress as unknown as Record<string, unknown>;
        state = await this.recordStep(state, 'O4_STRESS', o4, actor); outputs.set('O4_STRESS', o4);
        if (stress.abandoned_candidate_ids.length === stress.candidate_count) throw new DecisionPipelineError('O4_ALL_CANDIDATES_ABANDONED', stress.abandoned_candidate_ids.join(','), state.run_id);
      }
      ensureSession();
      let o5 = outputs.get('O5_SHIELD');
      if (!o5) {
        const robust = o3 as unknown as ReturnType<typeof robustOptimizationService.filter>;
        const stress = o4 as unknown as ReturnType<typeof stressScenarioService.analyze>;
        const preferred = request.intent.preferred_strategy;
        const point = (preferred ? robust.strategy_points.find(item => item.label === preferred) : null) ?? robust.strategy_points[0];
        if (!point) throw new DecisionPipelineError('O5_CANDIDATE_MISSING', '没有可进入安全盾的策略点', state.run_id);
        const envelope = request.candidates.find(candidate => candidate.candidate_id === point.candidate_id) as DecisionCandidateEnvelope;
        const envelopeSha = contentSha256(envelope);
        // 当前仓库没有独立的影子执行器：下面这些"观测值"（completed / 零写通道 / 零写次数）
        // 是编排器按"本流水线全程只读、且不存在任何控制写通道"这一结构事实做出的静态断言，
        // 不是某个执行器真实跑完一轮后回报的测量结果。零写次数本身是可信的——O5 只决定
        // 显示/复核等级，链路里根本没有 DCS/MES/PLC 写入口；但"跑完过一次影子运行"并非事实。
        // 因此与 O4 同一纪律：结论照常给出，来源如实标注，并写进最终内容哈希，
        // 绝不让 C6 收据把静态断言冒充成独立影子执行证据。
        const shadow = safetyShieldService.runShadow({ candidate_id: point.candidate_id, envelope_sha256: envelopeSha, evidence_origin: 'MAIN_PROCESS', read_only: true, completed: true, result_sha256: contentSha256({ run_id: state.run_id, candidate_id: point.candidate_id, o3: robust.content_sha256, o4: stress.content_sha256 }), attempted_write_channels: [], recommendation_write_count: 0, control_write_count: 0 });
        const admissionOutput = o2 as unknown as { decisions: Array<{ candidate_id: string; status: 'ACCEPTED' | 'CONDITIONAL' | 'REJECTED' }>; independent_predictions: Record<string, CandidateIndependentPrediction | null> };
        const admission = admissionOutput.decisions.find(item => item.candidate_id === point.candidate_id);
        const authoritativePrediction = admissionOutput.independent_predictions[point.candidate_id];
        const stressResult = stress.candidate_results.find(item => item.candidate_id === point.candidate_id);
        const shield = safetyShieldService.evaluate({ candidate_id: point.candidate_id, envelope_sha256: envelopeSha, evidence_origin: 'MAIN_PROCESS', shadow, candidate_admission: admission?.status ?? 'REJECTED', robust_strategy: point.condition_codes.length ? 'CONDITIONAL' : 'ROBUST', stress_test: stressResult?.status ?? 'ABANDONED', rule_check: { status: manifest.rule_check, evidence_ref: (o1 as { content_sha256?: string }).content_sha256 ?? null }, mechanism_check: { status: manifest.mechanism_check, evidence_ref: manifest.evidence_snapshot_id }, permission: { status: 'PASS', evidence_ref: authorization.grant_id, scope_match: true, capability_verified: true }, uncertainty_mode: authoritativePrediction?.ood === 'IN_DOMAIN' ? 'PREDICT' : authoritativePrediction?.ood === 'NEAR_BOUNDARY' ? 'DEGRADED' : 'ABSTAIN', human_approval: { status: 'PENDING', author_user_id: actor.userId, approver_user_id: null, decision_id: null, proof_receipt_id: null }, action_package: null });
        const { content_sha256: _shieldBaseSha256, ...shieldBody } = shield;
        const shieldWithProvenance = {
          ...shieldBody,
          shadow_evidence_mode: 'ORCHESTRATOR_STATIC_ASSERTION',
          independent_shadow_execution: false,
          shadow_evidence_source: 'NO_CONTROL_WRITE_CHANNEL_STRUCTURAL_FACT',
          shadow_evidence_warnings: ['INDEPENDENT_SHADOW_EXECUTOR_UNAVAILABLE'],
        };
        o5 = { ...shieldWithProvenance, content_sha256: contentSha256(shieldWithProvenance) } as unknown as Record<string, unknown>;
        state = await this.recordStep(state, 'O5_SHIELD', o5, actor); outputs.set('O5_SHIELD', o5);
        if (shield.status === 'BLOCKED') throw new DecisionPipelineError('O5_SAFETY_BLOCKED', shield.reason_codes.join(','), state.run_id);
      }
      ensureSession();
      if (!outputs.get('C6_RECEIPT')) {
        const predecessorReceiptId = request.supersedes_run_id
          ? (this.db().prepare('SELECT receipt_id FROM decision_proof_receipts WHERE manifest_id=? AND superseded_by_receipt_id IS NULL ORDER BY created_at DESC,receipt_id DESC LIMIT 1').get(request.manifest_id) as { receipt_id: string } | undefined)?.receipt_id ?? null
          : null;
        const proof = new DecisionProofService(this.db()).seal({ manifest_id: request.manifest_id, compiler: o1 as Record<string, unknown>, trimming: { pipeline: 'NO_RENDERER_FACTS_ACCEPTED' }, constraints: { o1, o5 }, uncertainty: { o2, o3, o4 }, candidates: { considered_count: request.candidates.length, rejected: [o2, o3, o4] }, human_decision: { status: 'PENDING' }, supersedes_receipt_id: predecessorReceiptId, actor: { userId: actor.userId, name: actor.name } });
        const c6 = proof as unknown as Record<string, unknown>;
        state = await this.recordStep(state, 'C6_RECEIPT', c6, actor); outputs.set('C6_RECEIPT', c6);
      }
      const receiptId = String((outputs.get('C6_RECEIPT') as Record<string, unknown>).receipt_id || '');
      this.write('DECISION_PIPELINE_COMPLETED', { run_id: state.run_id, manifest_id: state.manifest_id, idempotency_key: state.idempotency_key, request_sha256: state.request_sha256, version_sha256: state.version_sha256, state: 'COMPLETED', receipt_id: receiptId }, actor);
      return this.get(state.run_id) as DecisionPipelineState;
    } catch (error) {
      const value = error as { code?: string; message?: string; runId?: string | null };
      if (value.code === 'PIPELINE_CANCELLED') return this.get(state.run_id) as DecisionPipelineState;
      const current = this.get(state.run_id);
      if (current?.status === 'RUNNING') {
        try { this.write('DECISION_PIPELINE_FAILED', { run_id: state.run_id, manifest_id: state.manifest_id, idempotency_key: state.idempotency_key, request_sha256: state.request_sha256, version_sha256: state.version_sha256, state: 'FAILED', failure_code: value.code || 'PIPELINE_STEP_FAILED' }, actor); } catch { /* 原始错误优先；审计故障不得被二次写失败覆盖。 */ }
      }
      throw new DecisionPipelineError(value.code || 'PIPELINE_STEP_FAILED', value.message || '决策流水线失败', state.run_id);
    }
  }

  cancel(runId: unknown, actor: PipelineActor): DecisionPipelineState {
    const current = this.get(runId);
    if (!current) throw new DecisionPipelineError('PIPELINE_NOT_FOUND', '流水线不存在');
    if (current.status === 'CANCELLED') return current;
    if (current.status !== 'RUNNING') throw new DecisionPipelineError('PIPELINE_NOT_CANCELLABLE', `${current.status} 流水线不可取消`, current.run_id);
    this.write('DECISION_PIPELINE_CANCELLED', { run_id: current.run_id, manifest_id: current.manifest_id, idempotency_key: current.idempotency_key, request_sha256: current.request_sha256, version_sha256: current.version_sha256, state: 'CANCELLED', failure_code: 'CANCELLED_BY_USER' }, actor);
    return this.get(current.run_id) as DecisionPipelineState;
  }

  async retry(runId: unknown, idempotencyKey: unknown, actor: PipelineActor, authorization: PipelineAuthorization, sessionGuard?: () => void): Promise<DecisionPipelineState> {
    const current = this.get(runId);
    if (!current) throw new DecisionPipelineError('PIPELINE_NOT_FOUND', '流水线不存在');
    if (!['FAILED', 'CANCELLED'].includes(current.status)) throw new DecisionPipelineError('PIPELINE_NOT_RETRYABLE', `${current.status} 流水线不可重试`, current.run_id);
    const request = this.requestFromRun(current.run_id);
    return this.start({ ...request, idempotency_key: text(idempotencyKey, 'idempotency_key', 128), supersedes_run_id: current.run_id }, actor, authorization, sessionGuard);
  }
}

export const decisionPipelineOrchestrator = new DecisionPipelineOrchestrator();
