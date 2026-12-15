import { DATA_ENGINE_USER_ID, DATA_ENGINE_DISPLAY_NAME, currentDataEngineActor } from '../main/data-engine-identity';
import { securityProfileForAuthorization } from '../main/ipc-capabilities';
import { graphBalanceRuntime } from './graph-balance-runtime';
import { deriveCurrentGraphBalance } from './graph-balance-inputs';
import { graphBalanceFacts, type GraphDefinition } from './graph-balance-facts';
import type { EnrichmentResult } from './analysis-enrichment-service';
import crypto from 'crypto';
import Database from 'better-sqlite3';
import { semanticHashRef } from '../shared/contracts/canonical-hash';
import { getDatabase } from '../main/database';
import { mlBridgeService, type ReconciliationEngineResult } from './ml-bridge-service';
import { industrialQuantityService } from './industrial-quantity-service';
import { industrialSemanticService } from './industrial-semantic-service';
import { auditRepository } from '../repositories/audit-repository';
import { GovernanceError, governanceService } from './governance-service';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import {
  RECONCILIATION_CONTRACT_VERSION,
  RECONCILIATION_DIAGNOSTIC_CODES,
  classifyReconciliationEngine,
  streamRoleSign,
  validateReconciliationV2Definition,
  type ReconciliationClassification,
  type ReconciliationV2Definition,
  type ReconciliationV2Term,
} from '../shared/contracts/reconciliation-v2';
import { DimensionError, dimensionKey, makeQuantity, parseDimensionKey, type Quantity } from './industrial-quantity';

type TermInput = string | ({ field_code?: string; fieldCode?: string; coefficient?: number } & Partial<Omit<ReconciliationV2Term, 'field_code' | 'coefficient'>>);
type Term = { fieldCode: string; coefficient: number };

export interface ReconciliationModelInput {
  process_code: string;
  name: string;
  input_definition: TermInput[];
  output_definition: TermInput[];
  inventory_definition?: TermInput[] | null;
  loss_definition?: TermInput[] | null;
  tolerance?: number | null;
  status?: 'draft' | 'active' | 'inactive';
  contract_version?: 1 | 2;
  balance_kind?: 'MATERIAL' | 'ENERGY';
  system_boundary?: string;
  target_basis?: 'MASS' | 'MOLAR' | 'VOLUME' | 'ENERGY';
  target_dry_or_wet?: 'DRY' | 'WET' | 'NOT_APPLICABLE';
  target_actual_or_standard?: 'ACTUAL' | 'STANDARD' | 'NOT_APPLICABLE';
  reference_temperature_c?: number | null;
  reference_pressure_kpa?: number | null;
  applicable_modes?: string[];
  applicable_cycle_phases?: string[];
  valid_from?: string | null;
  valid_until?: string | null;
}

export interface ReconciliationRunInput {
  model_id: string;
  batch_id: string;
  values: Record<string, {
    value: number | null;
    unit: string;
    source: 'BATCH_FACT' | 'FILE_IMPORT' | 'MANUAL_VERIFIED';
    source_record_id: string;
    observed_at?: string | null;
    window_start?: string | null;
    window_end?: string | null;
  } | undefined>;
  window_start?: string;
  window_end?: string;
  operating_mode?: string;
  cycle_phase?: string;
}

export interface ReconciliationDiagnostic {
  code: string;
  field_code?: string;
  stream_code?: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ReconciliationActor {
  userId: number;
  name: string;
  role: 'admin' | 'operator';
}

export type ReconciliationRunResult = ReconciliationEngineResult & {
  run_id?: string;
  classification: ReconciliationClassification;
  formal: boolean;
  raw_balance_error?: number;
  reconciled_balance_error?: number;
  excluded_missing_precision?: string[];
  labels: string[];
  diagnostics: ReconciliationDiagnostic[];
  model_version?: number;
  model_definition_sha256?: string;
};

/** I2 训练前物料平衡门的可审计结论。仅 `eligible_for_a=true` 的绑定批次可保留 A 类资格。 */
export interface BatchTrainingEligibility {
  eligible_for_a: boolean;
  code: 'NOT_BATCH_BOUND' | 'BATCH_NOT_FOUND' | 'PROCESS_MISMATCH' | 'NOT_CONFIGURED' | 'GRAPH_ADVISORY_ONLY' | 'PASSED' | 'NOT_CHECKED' | 'OVER_LIMIT';
  batch_id: string | null;
  process_code: string;
  model_ids: string[];
  blocking_run_ids: string[];
  reason: string;
}

function now(): string { return new Date().toISOString(); }
const GRAPH_SERIES = 'r49:graph:';
// Approval is for execution-time use of a revalidated current geometry, not the historical batch clock.
// The next daily sweep (or the next request) must re-attest; a changed topology retires it earlier.
const GRAPH_APPROVAL_MS = 24 * 60 * 60 * 1000;
const graphApprovalCurrent = (row: { valid_from?: string | null; valid_until?: string | null }, clock=Date.now()) => {
  const from=finiteDate(row.valid_from), until=finiteDate(row.valid_until);
  return from!=null && until!=null && from<=clock && clock<until;
};
const graphSeries = (pc: string) => GRAPH_SERIES + contentSha256(pc);
const graphDefinitionV2 = (geometry: GraphDefinition) => ({ contract_version: 2, source: 'SYSTEM_GRAPH', ...geometry });
function matrixRank(matrix: number[][], tolerance = 1e-10): number {
  const a = matrix.map(row => row.slice()); let rank = 0;
  const rows = a.length; const cols = a[0]?.length ?? 0;
  for (let col = 0; col < cols && rank < rows; col++) {
    let pivot = rank;
    for (let r = rank + 1; r < rows; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) <= tolerance) continue;
    [a[rank], a[pivot]] = [a[pivot], a[rank]];
    const divisor = a[rank][col]; for (let j = col; j < cols; j++) a[rank][j] /= divisor;
    for (let r = 0; r < rows; r++) if (r !== rank) { const factor = a[r][col]; for (let j = col; j < cols; j++) a[r][j] -= factor * a[rank][j]; }
    rank++;
  }
  return rank;
}
function parseJson(raw: string | null): unknown { try { return raw ? JSON.parse(raw) : []; } catch { throw new Error('协调模型定义 JSON 损坏'); } }
function parseTerms(value: unknown, sign: number, seen: Set<string>): Term[] {
  if (!Array.isArray(value)) throw new Error('协调模型字段定义必须为数组');
  return value.map((entry) => {
    const raw = typeof entry === 'string' ? entry : (entry && typeof entry === 'object' ? ((entry as Record<string, unknown>).field_code ?? (entry as Record<string, unknown>).fieldCode) : null);
    const code = typeof raw === 'string' ? raw.trim() : '';
    if (!code) throw new Error('协调模型存在空 field_code');
    if (seen.has(code)) throw new Error(`协调模型字段重复：${code}`);
    seen.add(code);
    const given = entry && typeof entry === 'object' ? Number((entry as Record<string, unknown>).coefficient ?? 1) : 1;
    if (!Number.isFinite(given) || given === 0) throw new Error(`协调模型字段 ${code} 的系数无效`);
    return { fieldCode: code, coefficient: sign * given };
  });
}

function finiteDate(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizedStrings(value: string[] | undefined): string[] {
  return Array.isArray(value)
    ? Array.from(new Set(value.map(item => String(item).trim()).filter(Boolean))).sort()
    : [];
}

function v2Term(entry: TermInput): ReconciliationV2Term {
  if (!entry || typeof entry !== 'object') {
    return { field_code: typeof entry === 'string' ? entry.trim() : '', stream_code: '', boundary_role: 'INTERNAL_RECYCLE', direction: 'INTERNAL' };
  }
  const object = entry as Record<string, unknown>;
  return {
    field_code: String(object.field_code ?? object.fieldCode ?? '').trim(),
    stream_code: String(object.stream_code ?? '').trim(),
    boundary_role: object.boundary_role as ReconciliationV2Term['boundary_role'],
    direction: object.direction as ReconciliationV2Term['direction'],
    coefficient: object.coefficient == null ? 1 : Number(object.coefficient),
    density_field_code: object.density_field_code == null ? null : String(object.density_field_code).trim(),
    composition_field_code: object.composition_field_code == null ? null : String(object.composition_field_code).trim(),
    composition_role: object.composition_role == null ? null : object.composition_role as ReconciliationV2Term['composition_role'],
  };
}

function buildV2Definition(input: ReconciliationModelInput): ReconciliationV2Definition {
  return {
    contract_version: RECONCILIATION_CONTRACT_VERSION,
    balance_kind: input.balance_kind ?? 'MATERIAL',
    system_boundary: String(input.system_boundary ?? '').trim(),
    target_basis: input.target_basis ?? (input.balance_kind === 'ENERGY' ? 'ENERGY' : 'MASS'),
    target_dry_or_wet: input.target_dry_or_wet ?? (input.balance_kind === 'ENERGY' ? 'NOT_APPLICABLE' : 'WET'),
    target_actual_or_standard: input.target_actual_or_standard ?? 'NOT_APPLICABLE',
    reference_temperature_c: input.reference_temperature_c ?? null,
    reference_pressure_kpa: input.reference_pressure_kpa ?? null,
    applicable_modes: normalizedStrings(input.applicable_modes),
    applicable_cycle_phases: normalizedStrings(input.applicable_cycle_phases),
    terms: [
      ...input.input_definition,
      ...input.output_definition,
      ...(input.inventory_definition ?? []),
      ...(input.loss_definition ?? []),
    ].map(v2Term),
  };
}

function parseV2Definition(raw: unknown): ReconciliationV2Definition | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as ReconciliationV2Definition;
    return parsed && parsed.contract_version === 2 ? parsed : null;
  } catch {
    return null;
  }
}

interface ReconciliationModelRow extends Record<string, unknown> {
  id: string;
  process_code: string;
  name: string;
  version: number;
  input_definition_json: string;
  output_definition_json: string;
  inventory_definition_json: string | null;
  loss_definition_json: string | null;
  tolerance: number | null;
  status: string;
  approved_by: string | null;
  approved_at: string | null;
  contract_version?: number;
  balance_kind?: string;
  system_boundary?: string | null;
  definition_v2_json?: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
  definition_sha256?: string | null;
  requested_by?: string | null;
  requested_by_user_id?: number | null;
  approved_by_user_id?: number | null;
  approval_note?: string | null;
  model_series_id?: string | null;
  supersedes_model_id?: string | null;
}

interface NormalizedV2Term {
  definition: ReconciliationV2Term;
  coefficient: number;
  value: number;
  sigma: number;
  measured: boolean;
  rawValue: number | null;
  normalizedUnit: string;
}

interface V2EvidenceEntry {
  field_code: string;
  value: number | null;
  unit: string;
  source: string;
  source_record_id: string;
  observed_at: string | null;
  window_start: string | null;
  window_end: string | null;
  semantic_revision: number | null;
}

interface LoadedV2Field {
  semantic: NonNullable<ReturnType<typeof industrialSemanticService.get>>;
  evidence: NonNullable<ReconciliationRunInput['values'][string]>;
  precisionBaseAbs: number | null;
}

class BalanceNormalizationError extends Error {
  constructor(readonly code: string, message: string, readonly fieldCode?: string) {
    super(message);
    this.name = 'BalanceNormalizationError';
  }
}

function accumulatedQuantity(q: Quantity, durationMs: number): Quantity {
  const exp = parseDimensionKey(q.dim);
  if (!exp) throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE, `无法解析量纲 ${q.dim}`);
  const unit = q.baseUnit.trim().toLowerCase();
  let factor: number;
  let baseUnit: string;
  if (unit.endsWith('/h')) { factor = durationMs / 3_600_000; baseUnit = unit.slice(0, -2); }
  else if (unit.endsWith('/min')) { factor = durationMs / 60_000; baseUnit = unit.slice(0, -4); }
  else if (unit.endsWith('/s')) { factor = durationMs / 1000; baseUnit = unit.slice(0, -2); }
  else throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE, `速率单位 ${q.baseUnit} 缺少可识别时间分母`);
  return makeQuantity(q.value * factor, baseUnit, dimensionKey({ ...exp, t: exp.t + 1 }));
}

function reconciliationActor(input: ReconciliationActor | string | null | undefined): ReconciliationActor | null {
  if (typeof input === 'string') {
    const name = input.trim();
    return name ? { userId: 0, name, role: 'admin' } : null;
  }
  if (!input || !Number.isSafeInteger(input.userId) || input.userId <= 0 || !input.name?.trim()) return null;
  return { userId: input.userId, name: input.name.trim(), role: input.role };
}

export class ReconciliationService {
  private db(): Database.Database { return getDatabase(); }

  list(processCode?: string): Array<Record<string, unknown>> {
    const db = this.db();
    return processCode
      ? db.prepare('SELECT * FROM reconciliation_models WHERE process_code=? ORDER BY name, version DESC').all(processCode) as Array<Record<string, unknown>>
      : db.prepare('SELECT * FROM reconciliation_models ORDER BY process_code, name, version DESC').all() as Array<Record<string, unknown>>;
  }

  get(id: string): Record<string, unknown> | undefined {
    return this.db().prepare('SELECT * FROM reconciliation_models WHERE id=?').get(id) as Record<string, unknown> | undefined;
  }

  /**
   * I2：训练前只接受“全部已启用装置平衡均直接通过”的批次。
   * - 未绑定生产批次的历史/R&D 任务不伪装为已检查；保留既有训练语义。
   * - 有配置却未跑协调，或 FAILED / PASSED_AFTER_ELIMINATION，均不得作为 A 类样本。
   * - `tolerance` 是 I1 已定的 α（χ² 显著性水平），不另造平行的允许偏差口径。
   */
  assessBatchTrainingEligibility(processCode: string | null | undefined, batchId: string | null | undefined, taskId?: number): BatchTrainingEligibility {
    const code = typeof processCode === 'string' ? processCode.trim() : '';
    const batch = typeof batchId === 'string' ? batchId.trim() : '';
    if (!batch) return { eligible_for_a: true, code: 'NOT_BATCH_BOUND', batch_id: null, process_code: code, model_ids: [], blocking_run_ids: [], reason: '任务未绑定生产批次，不适用装置平衡门' };
    if (!code) return { eligible_for_a: false, code: 'NOT_CHECKED', batch_id: batch, process_code: '', model_ids: [], blocking_run_ids: [], reason: '绑定批次的任务缺少 process_code，无法执行装置平衡检查' };
    const db = this.db();
    const boundBatch = db.prepare('SELECT process_code FROM production_batches WHERE id=?').get(batch) as { process_code: string } | undefined;
    if (!boundBatch) {
      return { eligible_for_a: false, code: 'BATCH_NOT_FOUND', batch_id: batch, process_code: code, model_ids: [], blocking_run_ids: [], reason: '绑定的生产批次不存在' };
    }
    if (boundBatch.process_code !== code) {
      return { eligible_for_a: false, code: 'PROCESS_MISMATCH', batch_id: batch, process_code: code, model_ids: [], blocking_run_ids: [], reason: '批次所属工艺与任务 process_code 不一致' };
    }
    const models = db.prepare("SELECT id,version,contract_version,definition_sha256 FROM reconciliation_models WHERE process_code=? AND status='active' AND (model_series_id IS NULL OR model_series_id<>?) ORDER BY id").all(code, graphSeries(code)) as Array<{
      id: string;
      version: number;
      contract_version: number | null;
      definition_sha256: string | null;
    }>;
    const auto = db.prepare("SELECT id,definition_sha256 FROM reconciliation_models WHERE process_code=? AND model_series_id=? AND status='active'").get(code,graphSeries(code)) as {id:string;definition_sha256:string}|undefined;
    let graphPassed=false;
    if (auto && taskId) {
      const {analysisEnrichmentService}=require('./analysis-enrichment-service') as typeof import('./analysis-enrichment-service');
      const result=analysisEnrichmentService.getReadyEnrichments(taskId).find(r=>r.kind==='material_balance')?.payload as
        {contract?:string;precision_basis?:string;conclusion?:string;model_id?:string;run_id?:string;snapshot_hash?:string;model_definition_sha256?:string}|undefined;
      if(result?.contract==='graph_balance_result.v1' && result.precision_basis==='DECLARED' && result.model_id===auto.id
        && result.model_definition_sha256===auto.definition_sha256 && result.run_id && db.prepare(
          'SELECT 1 FROM reconciliation_runs WHERE id=? AND model_id=? AND batch_id=? AND model_definition_sha256=?'
        ).get(result.run_id,auto.id,batch,auto.definition_sha256)){
        if (result.conclusion==='INSTRUMENT_SUSPECT' || result.conclusion==='PROCESS_IMBALANCE') return {
          eligible_for_a:false,code:'OVER_LIMIT',batch_id:batch,process_code:code,model_ids:[auto.id],blocking_run_ids:[result.run_id],
          reason:'已确认证据窗的实测精度衡算未直接通过，该样本仅降低权重，不阻断入池',
        };
        graphPassed=result.conclusion==='PASSED';
      }
    }
    if (models.length===0) return {eligible_for_a:true,code:auto?(graphPassed?'PASSED':'GRAPH_ADVISORY_ONLY'):'NOT_CONFIGURED',
      batch_id:batch,process_code:code,model_ids:auto?[auto.id]:[],blocking_run_ids:[],
      reason:auto?(graphPassed?'当前任务冻结证据通过图谱衡算':'未取得可用于降级的实测精度结论，不改变样本等级'):'该装置尚无启用的平衡配置'};
    const latestRun = db.prepare(`SELECT id,status,residuals_json,classification,model_version,model_definition_sha256
      FROM reconciliation_runs WHERE model_id=? AND batch_id=? ORDER BY created_at DESC, id DESC LIMIT 1`);
    const blocking: string[] = [];
    for (const model of models) {
      const run = latestRun.get(model.id, batch) as {
        id: string;
        status: string;
        residuals_json: string | null;
        classification: string | null;
        model_version: number | null;
        model_definition_sha256: string | null;
      } | undefined;
      if (!run) { blocking.push(`missing:${model.id}`); continue; }
      if (Number(model.contract_version ?? 1) === 2) {
        const currentApprovedRevision = run.model_version === Number(model.version)
          && !!model.definition_sha256
          && run.model_definition_sha256 === model.definition_sha256;
        if (run.status !== 'PASSED' || run.classification !== 'PASSED' || !currentApprovedRevision) blocking.push(run.id);
        continue;
      }
      let eliminated = 0;
      try {
        const parsed = run.residuals_json ? JSON.parse(run.residuals_json) as { eliminated?: unknown } : null;
        eliminated = Array.isArray(parsed?.eliminated) ? parsed!.eliminated.length : 0;
      } catch { eliminated = 1; }
      if (run.status !== 'PASSED' || eliminated > 0) blocking.push(run.id);
    }
    if (blocking.length > 0) {
      const unchecked = blocking.some(id => id.startsWith('missing:'));
      return { eligible_for_a: false, code: unchecked ? 'NOT_CHECKED' : 'OVER_LIMIT', batch_id: batch, process_code: code, model_ids: models.map(m => m.id), blocking_run_ids: blocking,
        reason: unchecked ? '存在启用的装置平衡配置但批次尚未完成协调' : '批次物料平衡超限或依赖剔除测点后才通过，不得进入 A 级训练池' };
    }
    return { eligible_for_a: true, code: 'PASSED', batch_id: batch, process_code: code, model_ids: models.map(m => m.id), blocking_run_ids: [], reason: '全部启用的装置平衡配置均直接通过' };
  }

  save(id: string | null, input: ReconciliationModelInput, actorInput?: ReconciliationActor | string): Record<string, unknown> {
    const db = this.db();
    const actor = reconciliationActor(actorInput);
    const processCode = input.process_code.trim();
    const name = input.name.trim();
    if (!processCode || !name) throw new Error('process_code 和 name 不能为空');
    const tolerance = input.tolerance == null ? null : Number(input.tolerance);
    if (tolerance != null && (!Number.isFinite(tolerance) || tolerance <= 0 || tolerance >= 1)) throw new Error('tolerance 必须是 0 到 1 之间的 alpha');
    const existing = id ? this.get(id) as ReconciliationModelRow | undefined : undefined;
    if (existing?.model_series_id?.startsWith(GRAPH_SERIES)) throw new GovernanceError('BAL_SYSTEM_MODEL_READ_ONLY','系统派生模型只接受重新派生，不能由人工编辑');
    if (id && !existing) throw new Error('协调模型不存在');
    const contractVersion = input.contract_version ?? Number(existing?.contract_version ?? 1);
    if (existing && Number(existing.contract_version ?? 1) !== contractVersion) {
      throw new Error('协调模型 contract_version 不可原地变更');
    }
    let definitionV2: ReconciliationV2Definition | null = null;
    let definitionSha256: string | null = null;
    let validFrom: string | null = null;
    let validUntil: string | null = null;
    if (contractVersion === 2) {
      definitionV2 = buildV2Definition(input);
      const issues = validateReconciliationV2Definition(definitionV2);
      if (issues.length > 0) throw new Error(`正式衡算模型契约无效：${issues.map(issue => `${issue.path} ${issue.message}`).join('；')}`);
      const fromMs = finiteDate(input.valid_from);
      const untilMs = finiteDate(input.valid_until);
      if (fromMs == null || untilMs == null || fromMs >= untilMs) throw new Error('正式衡算模型必须声明有效的 valid_from/valid_until，且起始早于截止');
      validFrom = new Date(fromMs).toISOString();
      validUntil = new Date(untilMs).toISOString();
      definitionSha256 = contentSha256(definitionV2);
    } else {
      const check = new Set<string>();
      // Legacy v1 remains readable/runnable, but it is not labelled as a formal v2 balance.
      parseTerms(input.input_definition, 1, check);
      parseTerms(input.output_definition, -1, check);
      parseTerms(input.inventory_definition ?? [], -1, check);
      parseTerms(input.loss_definition ?? [], -1, check);
    }
    if (contractVersion === 2 && (!actor || actor.userId <= 0)) {
      throw new GovernanceError('GOV_IDENTIFIED_ACTOR_REQUIRED', '正式衡算模型必须记录已认证发起人 user id');
    }
    if (contractVersion === 2 && input.status === 'active') {
      throw new GovernanceError('BAL_MODEL_INDEPENDENT_APPROVAL_REQUIRED', '正式衡算模型不能在保存时自建自批；请保存草稿后由独立批准人启用');
    }
    if (contractVersion === 2) {
      if (existing) {
        governanceService.assertResourceAccess(actor!, {
          action: 'EDIT', resource_type: 'RECONCILIATION_MODEL', resource_id: existing.id,
        });
        if (existing.process_code !== processCode) {
          throw new GovernanceError('GOV_RESOURCE_SCOPE_IMMUTABLE', '正式衡算系列的 process_code 不可跨作用域变更');
        }
        if (!['draft', 'active'].includes(existing.status)) {
          throw new GovernanceError('BAL_MODEL_APPROVED_REVISION_IMMUTABLE', '已停用正式衡算 revision 不可编辑，请从当前 active revision 发起改版');
        }
      } else {
        governanceService.assertAccess(actor!, {
          action: 'CREATE', resource_type: 'RECONCILIATION_MODEL', resource_id: '*', scope: { process_code: processCode },
        });
      }
    }
    const createsRevision = contractVersion === 2 && !!existing && existing.status === 'active';
    const savedId = createsRevision ? crypto.randomUUID() : (id || crypto.randomUUID());
    const modelSeriesId = contractVersion === 2
      ? String(existing?.model_series_id ?? existing?.id ?? savedId)
      : null;
    const supersedesModelId = contractVersion === 2
      ? (createsRevision ? existing!.id : existing?.supersedes_model_id ?? null)
      : null;
    const version = contractVersion === 2
      ? Number((db.prepare('SELECT MAX(version) AS version FROM reconciliation_models WHERE model_series_id=?')
        .get(modelSeriesId) as { version: number | null }).version ?? 0) + 1
      : existing ? Number(existing.version) + 1 : 1;
    const status = contractVersion === 2 ? 'draft' : (input.status ?? 'draft');
    const approvedName = contractVersion === 1 && status === 'active' ? actor?.name ?? null : null;
    const approvedAt = approvedName ? now() : null;
    const requesterName = contractVersion === 2 ? actor!.name : null;
    const requesterUserId = contractVersion === 2 ? actor!.userId : null;
    const args = [processCode, name, version, JSON.stringify(input.input_definition), JSON.stringify(input.output_definition),
      input.inventory_definition ? JSON.stringify(input.inventory_definition) : null, input.loss_definition ? JSON.stringify(input.loss_definition) : null,
      tolerance, status, approvedName, approvedAt, now(), contractVersion,
      definitionV2?.balance_kind ?? 'MATERIAL', definitionV2?.system_boundary ?? null,
      definitionV2 ? JSON.stringify(definitionV2) : null,
      definitionV2 ? JSON.stringify(definitionV2.applicable_modes) : null,
      definitionV2 ? JSON.stringify(definitionV2.applicable_cycle_phases) : null,
      validFrom, validUntil, definitionSha256, requesterName, requesterUserId, null, null,
      modelSeriesId, supersedesModelId, savedId];
    db.transaction(() => {
      if (existing && !createsRevision) {
        db.prepare(`UPDATE reconciliation_models SET process_code=?,name=?,version=?,input_definition_json=?,output_definition_json=?,inventory_definition_json=?,loss_definition_json=?,tolerance=?,status=?,approved_by=?,approved_at=?,created_at=?,contract_version=?,balance_kind=?,system_boundary=?,definition_v2_json=?,applicable_modes_json=?,applicable_cycle_phases_json=?,valid_from=?,valid_until=?,definition_sha256=?,requested_by=?,requested_by_user_id=?,approved_by_user_id=?,approval_note=?,model_series_id=?,supersedes_model_id=? WHERE id=?`).run(...args);
      } else {
        db.prepare(`INSERT INTO reconciliation_models (process_code,name,version,input_definition_json,output_definition_json,inventory_definition_json,loss_definition_json,tolerance,status,approved_by,approved_at,created_at,contract_version,balance_kind,system_boundary,definition_v2_json,applicable_modes_json,applicable_cycle_phases_json,valid_from,valid_until,definition_sha256,requested_by,requested_by_user_id,approved_by_user_id,approval_note,model_series_id,supersedes_model_id,id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...args);
      }
      auditRepository.writeAuditLog({
        action_code: contractVersion === 2 ? 'RECONCILIATION_MODEL_SUBMITTED' : 'RECONCILIATION_MODEL_SAVED',
        action_target_type: 'reconciliation_model',
        action_target_uuid: savedId,
        operator_name: actor?.name ?? '系统',
        detail_json: JSON.stringify({ process_code: processCode, version, status, contract_version: contractVersion,
          model_series_id: modelSeriesId, supersedes_model_id: supersedesModelId,
          definition_sha256: definitionSha256, definition: definitionV2 }),
      });
    })();
    return this.get(savedId)!;
  }

  approveModel(id: string, actorInput: ReconciliationActor, note?: string | null): Record<string, unknown> {
    const actor = reconciliationActor(actorInput);
    if (!actor || actor.userId <= 0) throw new GovernanceError('GOV_IDENTIFIED_ACTOR_REQUIRED', '批准正式衡算模型需要已认证用户');
    const db = this.db();
    const model = this.get(id) as ReconciliationModelRow | undefined;
    if (!model) throw new Error('协调模型不存在');
    if (Number(model.contract_version ?? 1) !== 2) throw new Error('独立批准流只适用于正式衡算 v2 模型');
    if (model.model_series_id?.startsWith(GRAPH_SERIES)) throw new GovernanceError('BAL_SYSTEM_MODEL_READ_ONLY','系统模型不接受人工批准');
    if (model.requested_by_user_id === actor.userId && securityProfileForAuthorization() !== 'single_user') throw new GovernanceError('BAL_MODEL_INDEPENDENT_APPROVAL_REQUIRED','受控档不能由发起人批准本人草案');
    if (model.status !== 'draft') throw new Error(`只有 draft 正式衡算模型可批准，当前 ${model.status}`);
    if (!model.requested_by_user_id) throw new GovernanceError('BAL_MODEL_REQUESTER_MISSING', '正式衡算模型缺少发起人 user id');
    // R14（2026-09-29 负责人裁定）：单机产品不设第二审批人——发起人本人可批准正式衡算模型；
    // 是否本人复核如实写进审计（review_independence），不让单人完成的批准看起来像经过了第二人。
    const reviewIndependence = Number(model.requested_by_user_id) === actor.userId ? 'SELF_REVIEW' : 'INDEPENDENT';
    governanceService.assertResourceAccess(
      { userId: actor.userId, name: actor.name, role: actor.role },
      { action: 'APPROVE', resource_type: 'RECONCILIATION_MODEL', resource_id: model.id },
    );
    const definition = parseV2Definition(model.definition_v2_json);
    if (!definition || validateReconciliationV2Definition(definition).length > 0
      || !model.definition_sha256 || contentSha256(definition) !== model.definition_sha256) {
      throw new Error('正式衡算模型定义或哈希无效，不能批准');
    }
    const validFrom = finiteDate(model.valid_from);
    const validUntil = finiteDate(model.valid_until);
    const approvalClock = Date.now();
    if (validFrom == null || validUntil == null || validFrom >= validUntil
      || approvalClock < validFrom || approvalClock >= validUntil) {
      throw new Error('正式衡算模型不在有效期内，不能批准');
    }
    const modelSeriesId = String(model.model_series_id ?? '').trim();
    if (!modelSeriesId) throw new Error('正式衡算模型缺少 model_series_id，不能批准');
    const active = db.prepare(`SELECT id FROM reconciliation_models
      WHERE contract_version=2 AND model_series_id=? AND status='active' AND id<>?`)
      .get(modelSeriesId, id) as { id: string } | undefined;
    if (model.supersedes_model_id) {
      if (!active || active.id !== model.supersedes_model_id) {
        throw new GovernanceError('BAL_MODEL_STALE_REVISION', '待批准 revision 不再承接当前 active revision');
      }
    } else if (active) {
      throw new GovernanceError('BAL_MODEL_STALE_REVISION', '新系列首版不能覆盖既有 active revision');
    }
    const at = now();
    db.transaction(() => {
      if (active) {
        const retired = db.prepare(`UPDATE reconciliation_models SET status='inactive'
          WHERE id=? AND status='active' AND model_series_id=?`).run(active.id, modelSeriesId);
        if (retired.changes !== 1) throw new Error('前序 active revision 状态已变化，请刷新后重试');
      }
      const updated = db.prepare(`UPDATE reconciliation_models
        SET status='active',approved_by=?,approved_by_user_id=?,approved_at=?,approval_note=?
        WHERE id=? AND status='draft'`).run(actor.name, actor.userId, at, note?.trim().slice(0, 512) || null, id);
      if (updated.changes !== 1) throw new Error('正式衡算模型状态已变化，请刷新后重试');
      auditRepository.writeAuditLog({
        action_code: 'RECONCILIATION_MODEL_APPROVED',
        action_target_type: 'reconciliation_model',
        action_target_uuid: id,
        operator_name: actor.name,
        detail_json: JSON.stringify({ requester_user_id: model.requested_by_user_id, approver_user_id: actor.userId,
          review_independence: reviewIndependence,
          model_series_id: modelSeriesId, supersedes_model_id: model.supersedes_model_id ?? null,
          model_version: model.version, model_definition_sha256: model.definition_sha256,
          definition, note: note?.trim().slice(0, 512) || null }),
      });
    })();
    return this.get(id)!;
  }

  async run(input: ReconciliationRunInput, actorInput?: ReconciliationActor): Promise<ReconciliationRunResult> {
    const model = this.get(input.model_id) as ReconciliationModelRow | undefined;
    if (!model) throw new Error('协调模型不存在');
    const actor = reconciliationActor(actorInput);
    if (model.model_series_id?.startsWith(GRAPH_SERIES)) throw new GovernanceError('BAL_SYSTEM_INPUT_REQUIRED','系统图谱衡算只读取已确认证据窗，不接受调用方提供的数值');
    if (Number(model.contract_version ?? 1) === 2) {
      if (!actor) throw new GovernanceError('GOV_IDENTIFIED_ACTOR_REQUIRED', '正式衡算运行必须记录已认证执行人');
      governanceService.assertResourceAccess(actor, {
        action: 'EXECUTE', resource_type: 'RECONCILIATION_MODEL', resource_id: model.id,
      });
      return this.runV2(input, model, actor);
    }
    return this.runLegacy(input, model, actor);
  }

  private async runLegacy(input: ReconciliationRunInput, model: ReconciliationModelRow, actor: ReconciliationActor | null): Promise<ReconciliationRunResult> {
    const db = this.db();
    if (model.status !== 'active') throw new Error('仅已启用的协调模型可执行');
    const batch = db.prepare('SELECT process_code FROM production_batches WHERE id=?').get(input.batch_id) as { process_code: string } | undefined;
    if (!batch) throw new Error('协调批次不存在');
    if (batch.process_code !== model.process_code) throw new Error('协调批次与模型工艺不匹配');
    const seen = new Set<string>();
    const terms = [
      ...parseTerms(parseJson(model.input_definition_json as string), 1, seen),
      ...parseTerms(parseJson(model.output_definition_json as string), -1, seen),
      ...parseTerms(parseJson(model.inventory_definition_json as string | null), -1, seen),
      ...parseTerms(parseJson(model.loss_definition_json as string | null), -1, seen),
    ];
    const dict = db.prepare('SELECT field_code, unit, standard_field_type, precision_abs FROM field_dictionary WHERE field_code=?');
    const y: number[] = [], rawValues: Array<number | null> = [], sigma: number[] = [], measured: boolean[] = [], excluded: string[] = [];
    const evidenceLedger: Array<{ field_code: string; value: number | null; unit: string; source: string; source_record_id: string }> = [];
    let expectedDimension: string | null = null;
    let expectedBaseUnit: string | null = null;
    for (const term of terms) {
      const evidence = input.values[term.fieldCode];
      if (!evidence) throw new Error(`协调字段 ${term.fieldCode} 缺少值及证据`);
      if (!evidence.unit.trim() || !evidence.source_record_id.trim()) throw new Error(`协调字段 ${term.fieldCode} 缺少单位或证据引用`);
      const field = dict.get(term.fieldCode) as { field_code: string; unit: string | null; standard_field_type: string | null; precision_abs: number | null } | undefined;
      if (!field) throw new Error(`协调字段 ${term.fieldCode} 不在字段字典`);
      const rawNumber = evidence.value;
      if (rawNumber != null && (typeof rawNumber !== 'number' || !Number.isFinite(rawNumber))) throw new Error(`协调字段 ${term.fieldCode} 的值必须为有限数或 null`);
      const basis = industrialQuantityService.fromField(term.fieldCode, rawNumber ?? 0, evidence.unit, db);
      if (expectedDimension == null) {
        expectedDimension = basis.dim;
        expectedBaseUnit = basis.baseUnit;
      } else if (basis.dim !== expectedDimension || basis.baseUnit !== expectedBaseUnit) {
        throw new Error(`协调模型含不同量纲或不同 base 单位：${term.fieldCode}`);
      }
      const precision = field.precision_abs == null ? null : Number(field.precision_abs);
      const normalizedPrecision = precision != null && Number.isFinite(precision) && precision > 0
        ? Math.abs(industrialQuantityService.fromField(term.fieldCode, (rawNumber ?? 0) + precision, evidence.unit, db).value - basis.value)
        : null;
      // Missing precision is explicitly an unmeasured variable, never a guessed sigma.
      const isMeasured = rawNumber != null && normalizedPrecision != null && normalizedPrecision > 0;
      if (rawNumber != null && !isMeasured) excluded.push(term.fieldCode);
      y.push(rawNumber == null ? 0 : basis.value);
      rawValues.push(rawNumber == null ? null : basis.value);
      sigma.push(isMeasured ? normalizedPrecision! / Math.sqrt(3) : 1);
      measured.push(isMeasured);
      evidenceLedger.push({ field_code: term.fieldCode, value: rawNumber, unit: evidence.unit, source: evidence.source, source_record_id: evidence.source_record_id });
    }
    const constraints = [terms.map(t => t.coefficient)];
    const unknownColumns = constraints.map(row => row.filter((_coefficient, i) => !measured[i]));
    const unknownCount = measured.filter(v => !v).length;
    const observable = matrixRank(unknownColumns) === unknownCount;
    const alpha = model.tolerance == null ? 0.05 : Number(model.tolerance);
    // I1 §3.5: reject before the engine when a missing-precision/unmeasured
    // variable cannot be independently solved by the balance configuration.
    const result: ReconciliationEngineResult = observable
      ? await mlBridgeService.reconcile({ constraints, c: [0], y, sigma, measured_mask: measured, alpha, labels: terms.map(t => t.fieldCode) })
      : { status: 'UNOBSERVABLE', reason: '未测变量不可观测：请补充独立计量或拆分平衡模型', eliminated: [] };
    const raw = rawValues.every(value => value != null) ? terms.reduce((sum, term, i) => sum + term.coefficient * y[i], 0) : null;
    const reconciled = result.x_hat ? terms.reduce((sum, term, i) => sum + term.coefficient * result.x_hat![i], 0) : null;
    const runId = crypto.randomUUID();
    const labels = terms.map(t => t.fieldCode);
    const classification = classifyReconciliationEngine(result.status, result.eliminated.length);
    // I1 overlay projects a field-local measurement residual. Keep its sign in the
    // measurement coordinate (y - x_hat); equation signs belong in a separate vector.
    const measurementResiduals = result.adjustments ?? null;
    const equationContributionResiduals = result.adjustments
      ? result.adjustments.map((adjustment, index) => adjustment == null ? null : adjustment * terms[index].coefficient)
      : null;
    db.transaction(() => {
      db.prepare(`INSERT INTO reconciliation_runs
        (id,model_id,batch_id,raw_balance_error,reconciled_balance_error,status,residuals_json,adjusted_values_json,created_at,
         classification,diagnostics_json,evidence_json,model_version,model_definition_sha256)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        runId, input.model_id, input.batch_id, raw, reconciled, result.status,
        JSON.stringify({ labels, residual_semantics: 'MEASUREMENT_MINUS_RECONCILED', residuals: measurementResiduals,
          equation_contribution_residuals: equationContributionResiduals, chi2: result.chi2 ?? null, z_scores: result.z_scores ?? null,
          eliminated: result.eliminated, u_hat: result.u_hat ?? null, excluded_missing_precision: excluded }),
        JSON.stringify({
          labels,
          raw_values: rawValues,
          normalized_engine_values: y,
          normalized_unit: expectedBaseUnit,
          reconciled_values: result.x_hat ?? null,
          adjustments: result.adjustments ?? null,
          model_version: model.version,
          evidence: evidenceLedger,
          evidence_hash: semanticHashRef('reconciliation.evidence-ledger', evidenceLedger),
        }), now(), classification, JSON.stringify([]), JSON.stringify(evidenceLedger), Number(model.version), null);
      auditRepository.writeAuditLog({
        action_code: 'RECONCILIATION_EXECUTED', action_target_type: 'reconciliation_run', action_target_uuid: runId,
        operator_name: actor?.name ?? '系统',
        detail_json: JSON.stringify({ model_id: input.model_id, batch_id: input.batch_id, status: result.status,
          classification, formal: false, model_version: model.version, eliminated_count: result.eliminated.length }),
      });
    })();
    return { ...result, classification, formal: false, labels, diagnostics: [], run_id: runId,
      raw_balance_error: raw ?? undefined, reconciled_balance_error: reconciled ?? undefined,
      excluded_missing_precision: excluded, model_version: Number(model.version) };
  }

  private async runV2(input: ReconciliationRunInput, model: ReconciliationModelRow, actor: ReconciliationActor): Promise<ReconciliationRunResult> {
    const db = this.db();
    const diagnostics: ReconciliationDiagnostic[] = [];
    const add = (code: string, message: string, details?: Record<string, unknown>, fieldCode?: string, streamCode?: string) => {
      diagnostics.push({ code, message, details, field_code: fieldCode, stream_code: streamCode });
    };
    const definition = parseV2Definition(model.definition_v2_json);
    if (!definition) {
      add(RECONCILIATION_DIAGNOSTIC_CODES.MODEL_CONTRACT_INVALID, '正式衡算模型 definition_v2_json 缺失或损坏');
      return this.persistV2Run(input, model, null, [], [], diagnostics, {
        status: 'FAILED', reason: '正式衡算模型契约无效', eliminated: [],
      }, 'DATA_ISSUE', null, null, actor);
    }
    for (const issue of validateReconciliationV2Definition(definition)) {
      add(issue.code, issue.message, { path: issue.path });
    }
    const expectedHash = contentSha256(definition);
    if (!model.definition_sha256 || model.definition_sha256 !== expectedHash) {
      add(RECONCILIATION_DIAGNOSTIC_CODES.MODEL_CONTRACT_INVALID, '模型定义哈希与已批准内容不一致');
    }
    if (model.status !== 'active' || !model.approved_by?.trim() || finiteDate(model.approved_at) == null
      || !model.requested_by_user_id || !model.approved_by_user_id
      || (model.requested_by_user_id === model.approved_by_user_id && securityProfileForAuthorization() !== 'single_user')) {
      add(RECONCILIATION_DIAGNOSTIC_CODES.MODEL_NOT_APPROVED, '正式模型须已启用、具有可追溯的批准记录，且符合当前档位的职责分离要求');
    }
    const clock = Date.now();
    const validFrom = finiteDate(model.valid_from);
    const validUntil = finiteDate(model.valid_until);
    if (validFrom == null || validUntil == null || validFrom >= validUntil) {
      add(RECONCILIATION_DIAGNOSTIC_CODES.MODEL_CONTRACT_INVALID, '模型有效期缺失或无效');
    } else {
      if (clock < validFrom) add(RECONCILIATION_DIAGNOSTIC_CODES.MODEL_NOT_YET_EFFECTIVE, '模型尚未进入批准有效期');
      if (clock >= validUntil) add(RECONCILIATION_DIAGNOSTIC_CODES.MODEL_EXPIRED, '模型批准有效期已过');
    }

    const batch = db.prepare('SELECT process_code,status,start_time,end_time FROM production_batches WHERE id=?').get(input.batch_id) as {
      process_code: string; status: string; start_time: string | null; end_time: string | null;
    } | undefined;
    if (!batch) add(RECONCILIATION_DIAGNOSTIC_CODES.BATCH_NOT_FOUND, '协调批次不存在');
    else {
      if (batch.process_code !== model.process_code) add(RECONCILIATION_DIAGNOSTIC_CODES.PROCESS_MISMATCH, '协调批次与模型工艺不匹配');
      if (batch.status !== 'confirmed') add(RECONCILIATION_DIAGNOSTIC_CODES.BATCH_NOT_CONFIRMED, '正式衡算只接受 confirmed 生产批次');
    }
    const windowStart = finiteDate(input.window_start);
    const windowEnd = finiteDate(input.window_end);
    if (windowStart == null || windowEnd == null || windowStart >= windowEnd) {
      add(RECONCILIATION_DIAGNOSTIC_CODES.WINDOW_INVALID, '正式衡算运行必须声明有效且递增的累计时间窗');
    } else if (batch) {
      const batchStart = finiteDate(batch.start_time);
      const batchEnd = finiteDate(batch.end_time);
      if ((batchStart != null && windowStart < batchStart) || (batchEnd != null && windowEnd > batchEnd)) {
        add(RECONCILIATION_DIAGNOSTIC_CODES.WINDOW_INVALID, '衡算时间窗超出生产批次边界');
      }
    }
    const operatingMode = String(input.operating_mode ?? '').trim();
    const cyclePhase = String(input.cycle_phase ?? '').trim();
    if (!operatingMode || !definition.applicable_modes.includes(operatingMode)) {
      add(RECONCILIATION_DIAGNOSTIC_CODES.MODE_MISMATCH, '运行模式缺失或不在模型适用域', { operating_mode: operatingMode || null });
    }
    if (!cyclePhase || !definition.applicable_cycle_phases.includes(cyclePhase)) {
      add(RECONCILIATION_DIAGNOSTIC_CODES.CYCLE_PHASE_MISMATCH, '周期相位缺失或不在模型适用域', { cycle_phase: cyclePhase || null });
    }

    const evidenceLedger: V2EvidenceEntry[] = [];
    for (const term of definition.terms) {
      if (streamRoleSign(term.boundary_role) === 0) {
        add(RECONCILIATION_DIAGNOSTIC_CODES.INTERNAL_RECYCLE_EXCLUDED, '内部回流已从系统总进出中排除',
          { severity: 'INFO' }, term.field_code, term.stream_code);
      }
    }
    if (diagnostics.some(item => item.details?.severity !== 'INFO')) {
      return this.persistV2Run(input, model, definition, [], evidenceLedger, diagnostics, {
        status: 'FAILED', reason: '正式衡算前置事实不完整', eliminated: [],
      }, 'DATA_ISSUE', null, null, actor);
    }

    const normalized: NormalizedV2Term[] = [];
    const durationMs = windowEnd! - windowStart!;
    for (const term of definition.terms) {
      if (streamRoleSign(term.boundary_role) === 0) {
        // Internal recycle is outside the overall system equation. Its runtime value is
        // optional; when supplied it remains auditable, but absence cannot block closure.
        if (input.values[term.field_code]) {
          this.captureV2Evidence(input, model, term.field_code, evidenceLedger, diagnostics, term.stream_code);
        }
        continue;
      }
      const item = this.normalizeV2Term(input, model, definition, term, durationMs, evidenceLedger, diagnostics);
      if (item) normalized.push(item);
    }
    if (diagnostics.some(item => item.details?.severity !== 'INFO') || normalized.length === 0) {
      return this.persistV2Run(input, model, definition, normalized, evidenceLedger, diagnostics, {
        status: 'FAILED', reason: '正式衡算数据或语义不完整', eliminated: [],
      }, 'DATA_ISSUE', null, null, actor);
    }

    const constraints = [normalized.map(item => item.coefficient)];
    const unknownCount = normalized.filter(item => !item.measured).length;
    const unknownColumns = constraints.map(row => row.filter((_coefficient, index) => !normalized[index].measured));
    const unknownRank = unknownCount === 0 ? 0 : matrixRank(unknownColumns);
    const redundancy = constraints.length - unknownRank;
    let engine: ReconciliationEngineResult;
    if (unknownRank !== unknownCount) {
      add(RECONCILIATION_DIAGNOSTIC_CODES.MATRIX_NOT_OBSERVABLE, '未测变量列秩不足，无法从独立守恒式求解');
      engine = { status: 'UNOBSERVABLE', reason: '未测变量不可观测', eliminated: [] };
    } else if (redundancy <= 0) {
      add(RECONCILIATION_DIAGNOSTIC_CODES.MATRIX_NO_REDUNDANCY, '方程仅能解算未知量，没有统计冗余度，不能给通过章');
      engine = { status: 'NO_REDUNDANCY', reason: '无统计冗余度', eliminated: [] };
    } else {
      engine = await mlBridgeService.reconcile({
        constraints,
        c: [0],
        y: normalized.map(item => item.value),
        sigma: normalized.map(item => item.sigma),
        measured_mask: normalized.map(item => item.measured),
        alpha: model.tolerance == null ? 0.05 : Number(model.tolerance),
        labels: normalized.map(item => item.definition.field_code),
      });
      if (engine.status === 'ILL_CONDITIONED') add(RECONCILIATION_DIAGNOSTIC_CODES.MATRIX_ILL_CONDITIONED, '衡算矩阵病态，不能给通过章');
    }
    const raw = normalized.every(item => item.rawValue != null)
      ? normalized.reduce((sum, item) => sum + item.coefficient * item.value, 0)
      : null;
    const reconciled = engine.x_hat
      ? normalized.reduce((sum, item, index) => sum + item.coefficient * engine.x_hat![index], 0)
      : null;
    return this.persistV2Run(input, model, definition, normalized, evidenceLedger, diagnostics, engine,
      classifyReconciliationEngine(engine.status, engine.eliminated.length), raw, reconciled, actor);
  }

  private captureV2Evidence(
    input: ReconciliationRunInput,
    model: ReconciliationModelRow,
    fieldCode: string,
    ledger: V2EvidenceEntry[],
    diagnostics: ReconciliationDiagnostic[],
    streamCode?: string,
  ): ReconciliationRunInput['values'][string] {
    const evidence = input.values[fieldCode];
    if (!evidence) {
      diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.MISSING_EVIDENCE, field_code: fieldCode, stream_code: streamCode,
        message: `字段 ${fieldCode} 缺少值及证据引用` });
      return undefined;
    }
    if (!evidence.unit?.trim() || !evidence.source_record_id?.trim()) {
      diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.MISSING_EVIDENCE, field_code: fieldCode, stream_code: streamCode,
        message: `字段 ${fieldCode} 缺少单位或证据引用` });
    }
    if (evidence.value != null && (typeof evidence.value !== 'number' || !Number.isFinite(evidence.value))) {
      diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.NON_FINITE_VALUE, field_code: fieldCode, stream_code: streamCode,
        message: `字段 ${fieldCode} 必须为有限数或 null` });
    }
    if (!evidence.window_start || !evidence.window_end) {
      diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.EVIDENCE_WINDOW_MISSING, field_code: fieldCode, stream_code: streamCode,
        message: `字段 ${fieldCode} 缺少证据累计窗口，不能仅凭 source_record_id 自报覆盖范围` });
    } else if (evidence.window_start !== input.window_start || evidence.window_end !== input.window_end) {
      diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.EVIDENCE_WINDOW_MISMATCH, field_code: fieldCode, stream_code: streamCode,
        message: `字段 ${fieldCode} 的证据窗口与衡算窗口不一致` });
    }
    if (evidence.observed_at) {
      const observedAt = finiteDate(evidence.observed_at);
      const windowStart = finiteDate(input.window_start);
      const windowEnd = finiteDate(input.window_end);
      if (observedAt == null || windowStart == null || windowEnd == null || observedAt < windowStart || observedAt > windowEnd) {
        diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.OBSERVATION_OUTSIDE_WINDOW, field_code: fieldCode, stream_code: streamCode,
          message: `字段 ${fieldCode} 的 observed_at 无效或不在衡算窗口内` });
      }
    }
    if (!ledger.some(item => item.field_code === fieldCode)) {
      const semantic = industrialSemanticService.get(fieldCode);
      ledger.push({
        field_code: fieldCode,
        // 非有限数已经形成阻断诊断；证据快照只存 JSON 可表示值，避免 canonical hash
        // 把 fail-closed 运行本身变成无法持久化的异常。
        value: typeof evidence.value === 'number' && Number.isFinite(evidence.value) ? evidence.value : null,
        unit: evidence.unit,
        source: evidence.source,
        source_record_id: evidence.source_record_id,
        observed_at: evidence.observed_at ?? null,
        window_start: evidence.window_start ?? null,
        window_end: evidence.window_end ?? null,
        semantic_revision: semantic?.semantic_revision ?? null,
      });
    }
    return evidence;
  }

  private loadV2Field(
    input: ReconciliationRunInput,
    model: ReconciliationModelRow,
    fieldCode: string,
    ledger: V2EvidenceEntry[],
    diagnostics: ReconciliationDiagnostic[],
    primary: boolean,
    streamCode?: string,
  ): LoadedV2Field | null {
    const evidence = this.captureV2Evidence(input, model, fieldCode, ledger, diagnostics, streamCode);
    const semantic = industrialSemanticService.get(fieldCode);
    if (!semantic) {
      diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.FIELD_NOT_FOUND, field_code: fieldCode, stream_code: streamCode,
        message: `字段 ${fieldCode} 不在字段语义字典` });
      return null;
    }
    if (semantic.process_code !== model.process_code) {
      diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.FIELD_PROCESS_MISMATCH, field_code: fieldCode, stream_code: streamCode,
        message: `字段 ${fieldCode} 不属于模型工艺 ${model.process_code}` });
    }
    const gate = primary
      ? industrialSemanticService.massBalanceGate(fieldCode)
      : industrialSemanticService.modelInputGate(fieldCode);
    if (!gate.allowed) {
      diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.SEMANTIC_GATE_BLOCKED, field_code: fieldCode, stream_code: streamCode,
        message: `字段 ${fieldCode} 未通过${primary ? '衡算' : '辅助证据'}语义门`, details: { reasons: gate.reasons } });
    }
    const field = this.db().prepare('SELECT precision_abs,unit FROM field_dictionary WHERE field_code=?').get(fieldCode) as {
      precision_abs: number | null; unit: string | null;
    } | undefined;
    const precision = field?.precision_abs == null ? null : Number(field.precision_abs);
    let precisionBaseAbs: number | null = null;
    if (Number.isFinite(precision) && Number(precision) > 0 && field?.unit?.trim()) {
      try {
        // precision_abs 的声明域固定为 field_dictionary.unit，而不是本次 evidence.unit。
        // 先在字典单位域求 base-unit delta，可同时正确处理比例与 offset 单位。
        const origin = industrialQuantityService.fromField(fieldCode, 0, field.unit, this.db());
        const shifted = industrialQuantityService.fromField(fieldCode, Number(precision), field.unit, this.db());
        const delta = Math.abs(shifted.value - origin.value);
        if (origin.dim === shifted.dim && origin.baseUnit === shifted.baseUnit && Number.isFinite(delta) && delta > 0) {
          precisionBaseAbs = delta;
        }
      } catch { /* 无法在批准字典单位域证明精度时，由调用点按未测量 fail-closed。 */ }
    }
    return evidence ? { semantic, evidence, precisionBaseAbs } : null;
  }

  private normalizeV2Term(
    input: ReconciliationRunInput,
    model: ReconciliationModelRow,
    definition: ReconciliationV2Definition,
    term: ReconciliationV2Term,
    durationMs: number,
    ledger: V2EvidenceEntry[],
    diagnostics: ReconciliationDiagnostic[],
  ): NormalizedV2Term | null {
    const loaded = this.loadV2Field(input, model, term.field_code, ledger, diagnostics, true, term.stream_code);
    if (!loaded) return null;
    const materialKinds = new Set(['MASS_FLOW', 'MOLAR_FLOW', 'VOLUME_FLOW', 'MASS', 'VOLUME']);
    const energyKinds = new Set(['ENERGY', 'POWER']);
    const allowedKinds = definition.balance_kind === 'MATERIAL' ? materialKinds : energyKinds;
    if (!allowedKinds.has(loaded.semantic.quantity_kind)) {
      diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE, field_code: term.field_code,
        stream_code: term.stream_code, message: `字段 ${term.field_code} 的量类 ${loaded.semantic.quantity_kind} 不能进入 ${definition.balance_kind} 衡算` });
      return null;
    }

    const density = term.density_field_code
      ? this.loadV2Field(input, model, term.density_field_code, ledger, diagnostics, false, term.stream_code)
      : null;
    const composition = term.composition_field_code
      ? this.loadV2Field(input, model, term.composition_field_code, ledger, diagnostics, false, term.stream_code)
      : null;
    let densityValue: number | null = null;
    let compositionValue: number | null = null;
    let densityPrecision: number | null = null;
    let compositionPrecision: number | null = null;
    try {
      if (density) {
        if (density.semantic.quantity_kind !== 'DENSITY' || density.evidence.value == null) {
          throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.DENSITY_MISSING, '密度字段缺值或量类不是 DENSITY', density.semantic.field_code);
        }
        const q = industrialQuantityService.fromField(density.semantic.field_code, density.evidence.value, density.evidence.unit, this.db());
        const exp = parseDimensionKey(q.dim);
        if (!exp || exp.m !== 1 || exp.l !== -3 || exp.t !== 0 || q.value <= 0) {
          throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.DENSITY_MISSING, '密度必须是有限正的质量/体积量值', density.semantic.field_code);
        }
        densityValue = q.value;
        densityPrecision = density.precisionBaseAbs;
      }
      if (composition) {
        if (!['COMPOSITION', 'RATIO', 'DIMENSIONLESS'].includes(composition.semantic.quantity_kind) || composition.evidence.value == null) {
          throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.COMPOSITION_MISSING, '组成字段缺值或量类不可作为分数', composition.semantic.field_code);
        }
        const q = industrialQuantityService.fromField(composition.semantic.field_code, composition.evidence.value, composition.evidence.unit, this.db());
        if (q.dim !== dimensionKey({}) || q.value < 0 || q.value > 1) {
          throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.COMPOSITION_MISSING, '组成必须归一为 0~1 的无量纲分数', composition.semantic.field_code);
        }
        compositionValue = q.value;
        compositionPrecision = composition.precisionBaseAbs;
      }

      let usedDensity = false;
      let usedComposition = false;
      const transform = (
        raw: number,
        currentDensity = densityValue,
        currentComposition = compositionValue,
        trackAuxiliaryUsage = false,
        primaryBaseDelta = 0,
      ): { value: number; unit: string } => {
        let q = industrialQuantityService.fromField(term.field_code, raw, loaded.evidence.unit, this.db());
        if (primaryBaseDelta !== 0) q = makeQuantity(q.value + primaryBaseDelta, q.baseUnit, q.dim);
        // canonical_unit 是批准事实；把它走同一换算入口，防止 payload 单位绕过规范单位族。
        const canonical = industrialQuantityService.fromField(term.field_code, 1, loaded.semantic.canonical_unit, this.db());
        if (canonical.dim !== q.dim || canonical.baseUnit !== q.baseUnit) {
          throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE, '证据单位与批准 canonical_unit 不同族', term.field_code);
        }

        if (['MASS_FLOW', 'MOLAR_FLOW', 'VOLUME_FLOW'].includes(loaded.semantic.quantity_kind)) {
          q = accumulatedQuantity(q, durationMs);
        } else if (loaded.semantic.quantity_kind === 'POWER') {
          if (q.baseUnit.toLowerCase() !== 'kw') {
            throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE, `功率未归一到 kW：${q.baseUnit}`, term.field_code);
          }
          q = makeQuantity(q.value * durationMs / 1000, 'kj', dimensionKey({ m: 1, l: 2, t: -2 }));
        }

        if (definition.balance_kind === 'ENERGY') {
          const exp = parseDimensionKey(q.dim);
          if (!exp || exp.m !== 1 || exp.l !== 2 || exp.t !== -2 || exp.theta !== 0 || exp.n !== 0) {
            throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE, '能量衡算只接受焓流/功率/热损失的能量量纲；温度不可相加', term.field_code);
          }
          return { value: q.value, unit: q.baseUnit };
        }

        const fieldBasis = loaded.semantic.basis.dry_or_wet ?? null;
        if (definition.target_dry_or_wet !== 'NOT_APPLICABLE') {
          if (!fieldBasis) {
            throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE, '物料字段未声明干基/湿基', term.field_code);
          }
          if (fieldBasis !== definition.target_dry_or_wet) {
            if (term.composition_role !== 'MOISTURE_FRACTION' || currentComposition == null || currentComposition >= 1) {
              throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.COMPOSITION_MISSING, '干湿基换算缺少已批准含水分数组成', term.field_code);
            }
            if (trackAuxiliaryUsage) usedComposition = true;
            const factor = fieldBasis === 'WET' ? (1 - currentComposition) : 1 / (1 - currentComposition);
            q = makeQuantity(q.value * factor, q.baseUnit, q.dim);
          }
        }
        if (term.composition_role === 'COMPONENT_FRACTION') {
          if (currentComposition == null) throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.COMPOSITION_MISSING, '组分衡算缺少已批准组成分数', term.field_code);
          if (trackAuxiliaryUsage) usedComposition = true;
          q = makeQuantity(q.value * currentComposition, q.baseUnit, q.dim);
        }

        let exp = parseDimensionKey(q.dim);
        if (!exp) throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE, `无法解析量纲 ${q.dim}`, term.field_code);
        const isMass = exp.m === 1 && exp.n === 0 && exp.l === 0 && exp.t === 0;
        const isMolar = exp.m === 0 && exp.n === 1 && exp.l === 0 && exp.t === 0;
        const isVolume = exp.m === 0 && exp.n === 0 && exp.l === 3 && exp.t === 0;

        if (isVolume) {
          // Q-011：静态体积 base 为升，统一折成立方米后再参与标准体积换算/乘密度
          q = industrialQuantityService.toCubicMeters(q, this.db());
          const volumeBasis = loaded.semantic.basis.actual_or_standard;
          if (!volumeBasis) throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.STANDARD_STATE_MISSING, '体积字段未声明实际/标准状态', term.field_code);
          if (definition.target_basis === 'VOLUME') {
            if (volumeBasis !== definition.target_actual_or_standard) {
              throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.ACTUAL_STATE_UNAVAILABLE, '实际体积与标准体积混用且无权威实际温压，已阻断', term.field_code);
            }
            if (volumeBasis === 'STANDARD') {
              const fromT = loaded.semantic.basis.reference_temperature_c;
              const fromP = loaded.semantic.basis.reference_pressure_kpa;
              if (!(Number.isFinite(fromT) && Number.isFinite(fromP))) {
                throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.STANDARD_STATE_MISSING, '标准体积字段缺批准参比温压', term.field_code);
              }
              q = makeQuantity(industrialQuantityService.convertStandardGasVolume(
                q.value, Number(fromT), Number(fromP), Number(definition.reference_temperature_c), Number(definition.reference_pressure_kpa),
              ), 'm3', q.dim);
            }
          } else {
            if (currentDensity == null) throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.DENSITY_MISSING, '体积基转质量/摩尔基缺少已批准密度字段', term.field_code);
            if (trackAuxiliaryUsage) usedDensity = true;
            q = makeQuantity(q.value * currentDensity, 'kg', dimensionKey({ m: 1 }));
            exp = parseDimensionKey(q.dim)!;
          }
        }

        if (definition.target_basis === 'MASS') {
          if (isMolar) {
            if (!loaded.semantic.medium?.trim()) throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.MOLAR_MASS_MISSING, '摩尔基转质量基缺少批准介质', term.field_code);
            q = industrialQuantityService.molarBridge(q, loaded.semantic.medium, this.db());
          } else if (!isMass && !(parseDimensionKey(q.dim)?.m === 1 && parseDimensionKey(q.dim)?.t === 0)) {
            throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE, '字段不能归一到质量基', term.field_code);
          }
          return { value: q.value, unit: 'kg' };
        }
        if (definition.target_basis === 'MOLAR') {
          const qExp = parseDimensionKey(q.dim)!;
          if (qExp.m === 1 && qExp.n === 0) {
            if (!loaded.semantic.medium?.trim()) throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.MOLAR_MASS_MISSING, '质量基转摩尔基缺少批准介质', term.field_code);
            q = industrialQuantityService.molarBridge(q, loaded.semantic.medium, this.db());
          } else if (!(qExp.m === 0 && qExp.n === 1)) {
            throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE, '字段不能归一到摩尔基', term.field_code);
          }
          return { value: q.value, unit: 'mol' };
        }
        if (definition.target_basis === 'VOLUME') {
          if (!isVolume) {
            if (currentDensity == null) throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.DENSITY_MISSING, '质量/摩尔基转体积基缺少已批准密度字段', term.field_code);
            if (isMolar) {
              if (!loaded.semantic.medium?.trim()) throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.MOLAR_MASS_MISSING, '摩尔基转体积基缺少批准介质', term.field_code);
              q = industrialQuantityService.molarBridge(q, loaded.semantic.medium, this.db());
            }
            if (trackAuxiliaryUsage) usedDensity = true;
            q = makeQuantity(q.value / currentDensity, 'm3', dimensionKey({ l: 3 }));
          }
          return { value: q.value, unit: 'm3' };
        }
        throw new BalanceNormalizationError(RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE, '未知目标基准', term.field_code);
      };

      const rawValue = loaded.evidence.value;
      const normalized = transform(rawValue ?? 0, densityValue, compositionValue, true);
      const precisionDeltas: number[] = [];
      let precisionComplete = rawValue != null;
      let primaryPrecisionAvailable = false;
      if (rawValue != null && loaded.precisionBaseAbs != null) {
        const shifted = transform(rawValue, densityValue, compositionValue, false, loaded.precisionBaseAbs);
        const delta = Math.abs(shifted.value - normalized.value);
        if (Number.isFinite(delta) && delta > 0) {
          precisionDeltas.push(delta);
          primaryPrecisionAvailable = true;
        }
      }
      if (rawValue != null && !primaryPrecisionAvailable) precisionComplete = false;

      if (rawValue != null && usedDensity) {
        let densityPrecisionAvailable = false;
        if (density && densityValue != null && densityPrecision != null) {
          const shifted = transform(rawValue, densityValue + densityPrecision, compositionValue);
          const delta = Math.abs(shifted.value - normalized.value);
          if (Number.isFinite(delta)) {
            densityPrecisionAvailable = true;
            if (delta > 0) precisionDeltas.push(delta);
          }
        }
        if (!densityPrecisionAvailable) {
          precisionComplete = false;
          if (density) {
            diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.PRECISION_MISSING, field_code: density.semantic.field_code,
              stream_code: term.stream_code, message: '密度辅助事实缺少可用计量精度，主测点按未测变量处理', details: { severity: 'INFO', auxiliary: true } });
          }
        }
      }

      if (rawValue != null && usedComposition) {
        let compositionDelta: number | null = null;
        if (composition && compositionValue != null && compositionPrecision != null) {
          const upper = compositionValue + compositionPrecision;
          const lower = compositionValue - compositionPrecision;
          const shiftedComposition = upper <= 1 && (term.composition_role !== 'MOISTURE_FRACTION' || upper < 1)
            ? upper
            : lower >= 0 ? lower : null;
          if (shiftedComposition != null) {
            const shifted = transform(rawValue, densityValue, shiftedComposition);
            const delta = Math.abs(shifted.value - normalized.value);
            if (Number.isFinite(delta)) compositionDelta = delta;
          }
        }
        if (compositionDelta == null) {
          precisionComplete = false;
          if (composition) {
            diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.PRECISION_MISSING, field_code: composition.semantic.field_code,
              stream_code: term.stream_code, message: '组成辅助事实缺少可用计量精度，主测点按未测变量处理', details: { severity: 'INFO', auxiliary: true } });
          }
        } else if (compositionDelta > 0) {
          precisionDeltas.push(compositionDelta);
        }
      }

      const normalizedPrecision = precisionDeltas.length > 0 ? Math.hypot(...precisionDeltas) : null;
      const measured = rawValue != null && precisionComplete && normalizedPrecision != null
        && Number.isFinite(normalizedPrecision) && normalizedPrecision > 0;
      if (rawValue != null && !primaryPrecisionAvailable) {
        diagnostics.push({ code: RECONCILIATION_DIAGNOSTIC_CODES.PRECISION_MISSING, field_code: term.field_code,
          stream_code: term.stream_code, message: '缺少可用计量精度，字段按未测变量处理', details: { severity: 'INFO' } });
      }
      return {
        definition: term,
        coefficient: streamRoleSign(term.boundary_role) * (term.coefficient ?? 1),
        value: normalized.value,
        sigma: measured ? normalizedPrecision! / Math.sqrt(3) : 1,
        measured,
        rawValue: rawValue == null ? null : normalized.value,
        normalizedUnit: normalized.unit,
      };
    } catch (error) {
      const code = error instanceof BalanceNormalizationError
        ? error.code
        : error instanceof DimensionError
          ? error.code
          : RECONCILIATION_DIAGNOSTIC_CODES.BASIS_INCOMPATIBLE;
      diagnostics.push({ code, field_code: error instanceof BalanceNormalizationError ? error.fieldCode ?? term.field_code : term.field_code,
        stream_code: term.stream_code, message: (error as Error).message });
      return null;
    }
  }

  private persistV2Run(
    input: ReconciliationRunInput,
    model: ReconciliationModelRow,
    definition: ReconciliationV2Definition | null,
    normalized: NormalizedV2Term[],
    evidenceLedger: V2EvidenceEntry[],
    diagnostics: ReconciliationDiagnostic[],
    engine: ReconciliationEngineResult,
    classification: ReconciliationClassification,
    rawBalanceError: number | null,
    reconciledBalanceError: number | null,
    actor: ReconciliationActor,
  ): ReconciliationRunResult {
    const runId = crypto.randomUUID();
    const labels = normalized.length > 0
      ? normalized.map(item => item.definition.field_code)
      : (definition?.terms ?? [])
        .filter(term => streamRoleSign(term.boundary_role) !== 0)
        .map(term => term.field_code);
    const normalizedUnits = Array.from(new Set(normalized.map(item => item.normalizedUnit)));
    const normalizedUnit = normalizedUnits.length === 1 ? normalizedUnits[0] : null;
    const equationContributionResiduals = engine.adjustments
      ? engine.adjustments.map((adjustment, index) => {
        if (adjustment == null) return null;
        const term = normalized[index];
        return term ? adjustment * term.coefficient : null;
      })
      : null;
    const evidenceSnapshot = {
      contract_version: RECONCILIATION_CONTRACT_VERSION,
      model_id: model.id,
      model_series_id: model.model_series_id ?? model.id,
      supersedes_model_id: model.supersedes_model_id ?? null,
      model_version: Number(model.version),
      model_definition_sha256: model.definition_sha256 ?? null,
      definition,
      system_boundary: definition?.system_boundary ?? model.system_boundary ?? null,
      balance_kind: definition?.balance_kind ?? model.balance_kind ?? null,
      window_start: input.window_start ?? null,
      window_end: input.window_end ?? null,
      operating_mode: input.operating_mode ?? null,
      cycle_phase: input.cycle_phase ?? null,
      terms: (definition?.terms ?? []).map(term => ({
        field_code: term.field_code,
        stream_code: term.stream_code,
        boundary_role: term.boundary_role,
        direction: term.direction,
        coefficient: term.coefficient ?? 1,
        included_in_equation: streamRoleSign(term.boundary_role) !== 0,
      })),
      evidence: evidenceLedger,
    };
    const evidenceHash = contentSha256(evidenceSnapshot);
    const residualPayload = {
      labels,
      residual_semantics: 'MEASUREMENT_MINUS_RECONCILED',
      residuals: engine.adjustments ?? null,
      equation_contribution_residuals: equationContributionResiduals,
      constraint_labels: [`${model.id}:overall`],
      constraint_residuals: rawBalanceError == null ? null : [rawBalanceError],
      chi2: engine.chi2 ?? null,
      z_scores: engine.z_scores ?? null,
      eliminated: engine.eliminated,
      u_hat: engine.u_hat ?? null,
      excluded_missing_precision: normalized.filter(item => !item.measured).map(item => item.definition.field_code),
    };
    const adjustedPayload = {
      contract_version: RECONCILIATION_CONTRACT_VERSION,
      labels,
      raw_values: normalized.map(item => item.rawValue),
      normalized_engine_values: normalized.map(item => item.value),
      normalized_unit: normalizedUnit,
      reconciled_values: engine.x_hat ?? null,
      adjustment_semantics: 'MEASUREMENT_MINUS_RECONCILED',
      adjustments: engine.adjustments ?? null,
      model_version: Number(model.version),
      model_definition_sha256: model.definition_sha256 ?? null,
      evidence_hash: evidenceHash,
    };
    const db = this.db();
    db.transaction(() => {
      db.prepare(`INSERT INTO reconciliation_runs
        (id,model_id,batch_id,raw_balance_error,reconciled_balance_error,status,residuals_json,adjusted_values_json,created_at,
         classification,diagnostics_json,evidence_json,model_version,model_definition_sha256,window_start,window_end,operating_mode,cycle_phase)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        runId, input.model_id, input.batch_id, rawBalanceError, reconciledBalanceError, engine.status,
        JSON.stringify(residualPayload), JSON.stringify(adjustedPayload), now(), classification,
        JSON.stringify(diagnostics), JSON.stringify({ ...evidenceSnapshot, evidence_hash: evidenceHash }),
        Number(model.version), model.definition_sha256 ?? null, input.window_start ?? null, input.window_end ?? null,
        input.operating_mode ?? null, input.cycle_phase ?? null,
      );
      auditRepository.writeAuditLog({
        action_code: 'RECONCILIATION_EXECUTED', action_target_type: 'reconciliation_run', action_target_uuid: runId,
        operator_name: actor.name,
        detail_json: JSON.stringify({ model_id: input.model_id, batch_id: input.batch_id, status: engine.status,
          classification, formal: true, model_version: model.version, model_definition_sha256: model.definition_sha256,
          model_series_id: model.model_series_id ?? model.id, supersedes_model_id: model.supersedes_model_id ?? null,
          definition, eliminated_count: engine.eliminated.length, evidence_hash: evidenceHash }),
      });
    })();
    return {
      ...engine,
      run_id: runId,
      classification,
      formal: true,
      raw_balance_error: rawBalanceError ?? undefined,
      reconciled_balance_error: reconciledBalanceError ?? undefined,
      excluded_missing_precision: normalized.filter(item => !item.measured).map(item => item.definition.field_code),
      labels,
      diagnostics,
      model_version: Number(model.version),
      model_definition_sha256: model.definition_sha256 ?? undefined,
    };
  }

  /** This operation accepts a process key, NEVER a model id or caller-supplied draft.
   * Derive and sign the graph inside the same synchronous SQLite transaction. */
  ensureSystemGraphModel(pc: string): string | null {
    const actor = currentDataEngineActor(); // genuine short-lived process capability
    if (graphBalanceRuntime() !== 'ENABLED') return null;
    const db = this.db(), series = graphSeries(pc);
    return db.transaction(() => {
      const account = db.prepare("SELECT 1 FROM users WHERE id=? AND account_kind='system' AND username='system.data-engine'").get(actor.userId);
      if (!account || actor.userId !== DATA_ENGINE_USER_ID) throw new Error('BAL_ENGINE_IDENTITY_REQUIRED');
      const prior = db.prepare("SELECT * FROM reconciliation_models WHERE model_series_id=? ORDER BY version DESC LIMIT 1").get(series) as ReconciliationModelRow|undefined;
      if (prior && (prior.process_code !== pc || prior.requested_by_user_id !== actor.userId || prior.approved_by_user_id !== actor.userId))
        throw new Error('BAL_AUTO_SERIES_PROVENANCE_MISMATCH');
      const topology = deriveCurrentGraphBalance(pc, db);
      const definition = topology.definition ? graphDefinitionV2(topology.definition) : null;
      const hash = definition && contentSha256(definition);
      if (hash && prior?.status === 'active' && graphApprovalCurrent(prior) && prior.definition_sha256 === hash
        && contentSha256(JSON.parse(prior.definition_v2_json || 'null')) === hash) return prior.id;
      if (prior?.status === 'active') {
        db.prepare("UPDATE reconciliation_models SET status='inactive' WHERE id=? AND status='active'").run(prior.id);
        auditRepository.writeAuditLog({ action_code:'RECONCILIATION_GRAPH_MODEL_RETIRED', action_target_type:'reconciliation_model',
          action_target_uuid:prior.id, operator_name:actor.name, detail_json:JSON.stringify({process_code:pc, old_hash:prior.definition_sha256, next_hash:hash}) });
      }
      if (!definition || !hash) return null;
      const id=crypto.randomUUID(), at=now(), version=Number(prior?.version || 0)+1;
      db.prepare(`INSERT INTO reconciliation_models
        (id,process_code,name,version,input_definition_json,output_definition_json,tolerance,status,approved_by,approved_at,created_at,
         contract_version,balance_kind,system_boundary,definition_v2_json,definition_sha256,requested_by,requested_by_user_id,
         approved_by_user_id,approval_note,model_series_id,supersedes_model_id,valid_from,valid_until)
        VALUES(?,?,?,?,'[]','[]',0.05,'active',?,?,?,2,'MATERIAL','GRAPH_INTERNAL_NODES',?,?,?,?,?,'R49_SYSTEM_DERIVED',?,?,?,?)`)
        .run(id,pc,'图谱自动物料衡算',version,actor.name,at,at,JSON.stringify(definition),hash,actor.name,actor.userId,actor.userId,series,prior?.id ?? null,at,new Date(Date.parse(at)+GRAPH_APPROVAL_MS).toISOString());
      auditRepository.writeAuditLog({ action_code:'RECONCILIATION_GRAPH_MODEL_APPROVED', action_target_type:'reconciliation_model', action_target_uuid:id,
        operator_name:actor.name, detail_json:JSON.stringify({process_code:pc,version,definition_sha256:hash,derivation:'SYSTEM_GRAPH',supersedes_model_id:prior?.id ?? null}) });
      return id;
    })();
  }

  /** A copy of a cached result is not a current model approval. Match the persisted
   * execution receipt, its task, and the exact active system revision. */
  currentGraphReceipt(taskId:number, value:unknown):boolean {
    if (!value || typeof value!=='object') return false;
    const p=value as Record<string,unknown>;
    if (p.contract!=='graph_balance_result.v1' || typeof p.receipt_hash!=='string' || typeof p.model_id!=='string'
      || typeof p.model_definition_sha256!=='string' || typeof p.run_id!=='string') return false;
    const row=this.db().prepare(`SELECT m.definition_v2_json,m.valid_from,m.valid_until,r.evidence_json FROM reconciliation_runs r
      JOIN reconciliation_models m ON m.id=r.model_id AND m.version=r.model_version AND m.definition_sha256=r.model_definition_sha256
      JOIN analysis_tasks t ON t.id=? AND t.process_code=m.process_code AND t.production_batch_id=r.batch_id
      WHERE r.id=? AND m.id=? AND m.definition_sha256=? AND m.status='active' AND m.requested_by_user_id=?
        AND m.approved_by_user_id=? AND m.approval_note='R49_SYSTEM_DERIVED'`)
      .get(taskId,p.run_id,p.model_id,p.model_definition_sha256,DATA_ENGINE_USER_ID,DATA_ENGINE_USER_ID) as {definition_v2_json:string;valid_from:string;valid_until:string;evidence_json:string}|undefined;
    if (!row || !graphApprovalCurrent(row) || contentSha256(JSON.parse(row.definition_v2_json))!==p.model_definition_sha256) return false;
    const receipt=JSON.parse(row.evidence_json);
    return receipt.task_id===taskId && receipt.receipt_hash===p.receipt_hash && receipt.conclusion===p.conclusion
      && receipt.precision_basis===p.precision_basis && receipt.imbalance_ratio_pct===p.imbalance_ratio_pct
      && contentSha256(receipt.suspect_fields)===contentSha256(p.suspect_fields);
  }

  /** Run v2 incidence equations in the local WLS sidecar, outside the system credential.
   * The result cannot outlive a revoked mode, graph, snapshot, measurement or timed-out request. */
  async runGraphV2(taskId:number, modelId:string, signal:AbortSignal):Promise<EnrichmentResult> {
    const skip = (reasonCode:string):EnrichmentResult=>({status:'SKIPPED',reasonCode});
    const input=graphBalanceFacts(taskId); if(!input.ok) return skip(input.reason);
    const f=input.value, db=this.db(), definitionHash=contentSha256(graphDefinitionV2(f.definition));
    const current=()=>{ const row=db.prepare(`SELECT version,valid_from,valid_until FROM reconciliation_models WHERE id=? AND process_code=? AND model_series_id=?
      AND status='active' AND contract_version=2 AND requested_by_user_id=? AND approved_by_user_id=? AND definition_sha256=?
      AND approval_note='R49_SYSTEM_DERIVED'`).get(modelId,f.processCode,graphSeries(f.processCode),DATA_ENGINE_USER_ID,DATA_ENGINE_USER_ID,definitionHash) as {version:number;valid_from:string;valid_until:string}|undefined;
      return row && graphApprovalCurrent(row) ? row : undefined; };
    const model=current(); if(!model || signal.aborted) return skip('AUTO_MODEL_CHANGED');
    const unknown=f.measured.filter(x=>!x).length, unmeasured=f.constraints.map(row=>row.filter((_,i)=>!f.measured[i]));
    const uRank=matrixRank(unmeasured), rank=matrixRank(f.constraints);
    let engine:ReconciliationEngineResult;
    if (rank!==f.constraints.length || uRank!==unknown) engine={status:'UNOBSERVABLE',eliminated:[]};
    else if (rank-uRank<=0) engine={status:'NO_REDUNDANCY',eliminated:[]};
    else {
      try {
        engine=await mlBridgeService.reconcile({ constraints:f.constraints,c:f.constraints.map(()=>0),y:f.y,sigma:f.sigma,
          measured_mask:f.measured,alpha:0.05,labels:f.labels });
      } catch { return {status:'FAILED',reasonCode:'LOCAL_SOLVER_UNAVAILABLE'}; }
    }
    if (signal.aborted || !current() || graphBalanceFacts(taskId).fingerprint!==input.fingerprint) return skip('INPUT_CHANGED');
    if (!engine || !['PASSED','PASSED_AFTER_ELIMINATION','FAILED','UNOBSERVABLE','NO_REDUNDANCY','ILL_CONDITIONED'].includes(engine.status)
      || !Array.isArray(engine.eliminated) || engine.eliminated.some(x=>!x || !f.labels.includes(x.label))
      || (engine.status==='PASSED_AFTER_ELIMINATION' && !engine.eliminated.length)) return skip('INVALID_LOCAL_RESULT');
    const conclusion=classifyReconciliationEngine(engine.status,engine.eliminated.length);
    const suspects=f.definition.variables.filter(v=>engine.eliminated.some(item=>item.label===v.term_id));
    const balances=f.constraints.map(row=>{
      if (row.some((a,i)=>a!==0 && !f.measured[i])) return null;
      const sum=row.reduce((x,a,i)=>x+a*f.y[i],0), total=row.reduce((x,a,i)=>x+Math.abs(a*f.y[i]),0);
      return total>0 ? Math.min(100,100*Math.abs(sum)/total) : null;
    });
    const percentage=balances.every((v):v is number=>v!=null) && balances.length && conclusion!=='NOT_OBSERVABLE' ? Math.max(...balances) : null;
    const payload={contract:'graph_balance_result.v1', conclusion, precision_basis:f.defaultPrecision?'DEFAULT_ADVISORY':'DECLARED',
      imbalance_ratio_pct:percentage, suspect_fields:suspects.map(v=>v.field_code).filter(Boolean),
      suspect_nodes:f.definition.equations.filter(eq=>eq.terms.some(t=>suspects.some(v=>v.term_id===t.term_id))).map(eq=>eq.node_id),
      receipt_hash:f.receiptHash, model_id:modelId, model_definition_sha256:definitionHash};
    const runId=crypto.randomUUID();
    db.transaction(()=>{
      db.prepare(`INSERT INTO reconciliation_runs(id,model_id,batch_id,status,residuals_json,adjusted_values_json,created_at,
        classification,diagnostics_json,evidence_json,model_version,model_definition_sha256,window_start,window_end,operating_mode,cycle_phase)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'GRAPH_STEADY_STATE','WINDOW')`)
        .run(runId,modelId,f.batchId,engine.status,JSON.stringify({constraint_labels:f.definition.equations.map(eq=>eq.node_id),
          raw_relative_imbalance_pct:balances,eliminated:engine.eliminated}),JSON.stringify({labels:f.labels,x_hat:engine.x_hat??null}),
          now(),conclusion,JSON.stringify(f.defaultPrecision?['DEFAULT_PRECISION_ADVISORY']:[]),JSON.stringify({...payload,task_id:taskId,snapshot_sha256:f.snapshotHash}),
          model.version,definitionHash,f.windowStart,f.windowEnd);
      auditRepository.writeAuditLog({action_code:'RECONCILIATION_EXECUTED',action_target_type:'reconciliation_run',action_target_uuid:runId,
        operator_name:DATA_ENGINE_DISPLAY_NAME,detail_json:JSON.stringify({task_id:taskId,model_id:modelId,input_sha256:f.receiptHash,precision_basis:payload.precision_basis})});
    })();
    return {status:'READY',payload:{...payload,run_id:runId},modelVersionId:modelId};
  }

  listRuns(modelId?: string, batchId?: string): Array<Record<string, unknown>> {
    const db = this.db();
    if (!batchId?.trim()) throw new Error('listRuns 必须指定 production batch 作用域');
    if (modelId?.trim()) {
      return db.prepare('SELECT * FROM reconciliation_runs WHERE model_id=? AND batch_id=? ORDER BY created_at DESC LIMIT 500')
        .all(modelId, batchId) as Array<Record<string, unknown>>;
    }
    return db.prepare('SELECT * FROM reconciliation_runs WHERE batch_id=? ORDER BY created_at DESC LIMIT 500')
      .all(batchId) as Array<Record<string, unknown>>;
  }
}

export const reconciliationService = new ReconciliationService();
