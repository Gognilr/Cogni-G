import { verifiedCaptureSql } from '../shared/contracts/evidence-rule-scope';
import { ENGINE_ADMITTED_DATA_ORIGINS } from './ml-engine-contract';
import { isActionableRole } from './pinned-production-evidence';
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { auditRepository } from '../repositories/audit-repository';
import { governanceService } from './governance-service';
import { isScaleupDeductionTask } from '../shared/scaleup-deduction-exclusion';
import {
  PRODUCTION_EVIDENCE_SNAPSHOT_CONTRACT,
  productionEvidenceSnapshotSha256,
  type EvidenceWindowV2,
  type ProductionEvidenceSnapshotContentV2,
  type SnapshotArtifactAnchorV2,
  type SnapshotEventV2,
  type SnapshotFactV2,
  type SnapshotModelRefV2,
  type SnapshotReconciliationRefV2,
  projectBlockedReasonsV2,
} from '../shared/contracts/production-evidence-snapshot-v2';
import {
  artifactVersionService,
  computeConstraintSetContent,
  computeFieldSemanticSetContent,
  computeGraphRevisionContent,
  computeUnitSetContent,
} from './artifact-version-service';
import { ARTIFACT_KIND_SPECS, GLOBAL_SCOPE_KEY, artifactUid, type ArtifactKind } from '../shared/contracts/artifact-version';
import { canonicalJson, canonicalize, contentSha256 } from '../shared/contracts/canonical-hash';
import { WINDOW_AGGREGATE_ENTITY_TYPE } from './window-aggregate-lineage-service';

/**
 * N1：生产证据门（正式证据门）。
 *
 * 联判七维证据 → 四态（Qualified/Conditional/Experimental/Blocked），纯确定性、无 LLM。
 * 设计源 = docs/V6.0/N1_证据门联判规格.md。三条源码裁定：
 *   0-1 快照表（v50）只有 6 个维度投影列，无 mv_status——MV 维只落 evidence_json，勿加列。
 *   0-2 OOD 只认 L1 大写三级枚举；入口把 legacy 小写归一化后再判定/落库。
 *   0-3 资格越界枚举 SUSPENDED/RETIRED（人工吊销/退役）一律短路 Blocked（等同无资格）。
 *
 * 工程账 / 证据账纪律（CLAUDE.md #15/#16）：
 *   - model_status=VALIDATED（engineering_complete=1 且 evidence_complete=0）永远落 Experimental，
 *     即使其余六维全绿——这是制度性「证据账待完成」，文案只可说「生产证据未完成」，绝不可说「模型已验证」。
 *   - model_status=NOT_USED 表示本次未引用历史模型：不作为模型未通过而阻断，但强制 Conditional 封顶。
 *   - 经济维永远不触发 Blocked，仅在 Qualified↔Conditional 之间调级（Rule #15）。
 */

export const EVIDENCE_GATE_VERSION = 'N1-v2';

export type EvidenceStatus = 'QUALIFIED' | 'CONDITIONAL' | 'EXPERIMENTAL' | 'BLOCKED';

export type DataGrade = 'A' | 'B' | 'C' | 'D';
export type ModelStatus = 'DEVELOPMENT' | 'VALIDATED' | 'QUALIFIED' | 'SUSPENDED' | 'RETIRED' | 'NOT_USED';
export type OodStatus = 'IN_DOMAIN' | 'NEAR_BOUNDARY' | 'OUT_OF_DOMAIN';
export type RuleVerdict = 'corroborated' | 'magnitude_doubt' | 'contradicted' | 'unverifiable';
export type SafetyStatus = 'WITHIN' | 'EXCEEDED' | 'NO_LIMIT_DEFINED';
export type MvStatus = 'MV_ACTIONABLE' | 'NON_MV' | 'NOT_APPLICABLE';
export type EvidenceGateScope = 'BATCH_INPUT' | 'RECOMMENDATION';
export type EconomicStatus = 'ACTUAL_COMPLETE' | 'ESTIMATED' | 'SCENARIO' | 'DECLARED_MISSING';

/** 归一化后的七维事实（evaluate 的纯输入）。null = 缺证。 */
export interface SevenDims {
  /** ① 数据等级；null = 无评估（fail-closed 视同 D）。 */
  dataGrade: DataGrade | null;
  /** ② 模型资格；NOT_USED = 本次未引用历史模型；null = 状态缺失/不可识别（fail-closed）。 */
  modelStatus: ModelStatus | null;
  /** ③ OOD；null = ML 离线 / unknown（缺证，不给绿章）。 */
  ood: OodStatus | null;
  /** ④ 规则复核裁决；缺复核 = unverifiable。 */
  ruleVerdict: RuleVerdict;
  /** ④ 规则引擎硬拦标志（block_reason 非空）。 */
  ruleBlocked: boolean;
  /** ④ 物理校核；null = 未校核（不作硬拦）。 */
  physicsCheckPassed: boolean | null;
  /** ⑤ 安全边界。 */
  safety: SafetyStatus;
  /** ⑥ 可操纵性。 */
  mv: MvStatus;
  /** ⑦ 经济状态；缺核算归一为 DECLARED_MISSING（永不阻断）。 */
  economic: EconomicStatus;
  /** E3：分层贝叶斯对照模型与主模型显著分歧（若该证据在包内）。 */
  hierarchicalDivergence: boolean;
  /** MODEL 维缺证清单（K2 missing_evidence），透传作 Blocked fix。 */
  missingEvidence?: string[];
}

export interface BlockedReason {
  dim: 'DATA' | 'MODEL' | 'OOD' | 'RULE' | 'SAFETY' | 'MV';
  /** 稳定机读码。 */
  code: string;
  /** 人语（调用端负责 t() 翻译展示）。 */
  message: string;
  /** 修复建议；MODEL 维透传 K2 missing_evidence[]。 */
  fix: string | string[];
}

export interface EvidenceVerdict {
  status: EvidenceStatus;
  /** Blocked 全量首因清单（≥1）。 */
  reasons: BlockedReason[];
  /** Conditional 降级项。 */
  conditions: string[];
  /** Experimental 触发项。 */
  experimental: string[];
}

function mk(dim: BlockedReason['dim'], code: string, message: string, fix: string | string[]): BlockedReason {
  return { dim, code, message, fix };
}

/**
 * 四态联判纯函数：无副作用、无 I/O、可脱离 DB 单测。
 * 优先级：Blocked > Experimental > Conditional > Qualified。
 */
export function evaluate(dims: SevenDims, scope: EvidenceGateScope = 'RECOMMENDATION'): EvidenceVerdict {
  const reasons: BlockedReason[] = [];

  // —— Blocked 短路（fail-closed；全部收集以便清单化，但状态一旦 Blocked 即定）——
  if (dims.dataGrade === 'D' || dims.dataGrade == null)
    reasons.push(mk('DATA', 'DATA_GRADE_D', '数据等级 D 或缺评估，任何结论无锚', '补采/清洗使该批数据达 C 级以上'));
  if (!(dims.modelStatus === 'VALIDATED' || dims.modelStatus === 'QUALIFIED' || dims.modelStatus === 'NOT_USED'))
    reasons.push(mk('MODEL', 'MODEL_NOT_VALIDATED', '模型工程验证未完成或已吊销/退役',
      dims.missingEvidence && dims.missingEvidence.length > 0 ? dims.missingEvidence : '完成六门工程验证后重新评估模型资格'));
  if (dims.ood === 'OUT_OF_DOMAIN')
    reasons.push(mk('OOD', 'OOD_OUT', '当前工况超应用域，模型不背书', '线下 DOE/小试扩域后重训，或专家复核'));
  if (dims.ruleVerdict === 'contradicted' || dims.ruleBlocked || dims.physicsCheckPassed === false)
    reasons.push(mk('RULE', 'RULE_CONTRADICTED', '建议与机理/硬规则冲突', '复核规则或放弃该动作'));
  if (dims.safety === 'EXCEEDED')
    reasons.push(mk('SAFETY', 'SAFETY_EXCEEDED', '越绝对极值或越 max_step_change', '缩小步长至安全区间内'));
  if (scope !== 'BATCH_INPUT' && dims.mv !== 'MV_ACTIONABLE')
    reasons.push(mk('MV', 'TARGET_NOT_MV', '建议目标非可操纵变量', '改为对 MV 变量给建议'));
  if (reasons.length > 0) return { status: 'BLOCKED', reasons, conditions: [], experimental: [] };

  // —— Experimental（证据账未完成 / 域边缘 / 对照分歧）——
  const experimental: string[] = [];
  if (dims.modelStatus === 'VALIDATED') experimental.push('MODEL_EVIDENCE_INCOMPLETE');
  if (dims.ood === 'NEAR_BOUNDARY') experimental.push('OOD_NEAR_BOUNDARY');
  if (dims.hierarchicalDivergence) experimental.push('CONTROL_MODEL_DIVERGENCE');
  if (experimental.length > 0) return { status: 'EXPERIMENTAL', reasons: [], conditions: [], experimental };

  // —— Conditional 降级 ——
  const conditions: string[] = [];
  // 没有历史模型引用时不作模型背书；即使其它维度全绿，也只能带条件进入专家决策。
  if (dims.modelStatus === 'NOT_USED') conditions.push('MODEL_NOT_USED');
  if (dims.dataGrade === 'C') conditions.push('DATA_GRADE_C');
  if (dims.ruleVerdict === 'magnitude_doubt' || dims.ruleVerdict === 'unverifiable')
    conditions.push('RULE_' + dims.ruleVerdict.toUpperCase());
  if (dims.economic !== 'ACTUAL_COMPLETE') conditions.push('ECON_' + dims.economic);
  if (dims.safety === 'NO_LIMIT_DEFINED') conditions.push('SAFETY_LIMIT_UNDEFINED');
  // OOD 缺证（ML 离线/unknown）不给绿章：Qualified 明确要求 IN_DOMAIN（§2.4），故 null 落 Conditional。
  if (dims.ood == null) conditions.push('OOD_UNKNOWN');
  if (conditions.length > 0) return { status: 'CONDITIONAL', reasons: [], conditions, experimental: [] };

  // —— 全绿 ——
  return { status: 'QUALIFIED', reasons: [], conditions: [], experimental: [] };
}

// ————————————————————————————————— 归一化适配层 —————————————————————————————————
// 把各源服务原始返回归一到 SevenDims（§0-2 OOD 大小写、§0-3 资格越界、安全三态）。

/** 源服务原始七维输入（宽松容错，字段可缺）。 */
export interface RawSevenDims {
  dataGrade?: string | null;
  modelStatus?: string | null;
  /** 接受 L1 大写或 legacy 小写 in_dist/near_boundary/out_of_dist/unknown。 */
  ood?: string | null;
  ruleVerdict?: string | null;
  ruleBlocked?: boolean;
  physicsCheckPassed?: boolean | null;
  safety?: string | null;
  mv?: string | null;
  economic?: string | null;
  hierarchicalDivergence?: boolean;
  missingEvidence?: string[];
}

function normDataGrade(raw?: string | null): DataGrade | null {
  const v = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return v === 'A' || v === 'B' || v === 'C' || v === 'D' ? v : null;
}

function normModelStatus(raw?: string | null): ModelStatus | null {
  const v = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return v === 'DEVELOPMENT' || v === 'VALIDATED' || v === 'QUALIFIED' || v === 'SUSPENDED' || v === 'RETIRED' || v === 'NOT_USED'
    ? v as ModelStatus : null;
}

/** §0-2：L1 大写枚举 + legacy 小写 → 大写；unknown/缺 → null（缺证）。 */
function normOod(raw?: string | null): OodStatus | null {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (v === 'in_domain' || v === 'in_dist') return 'IN_DOMAIN';
  if (v === 'near_boundary') return 'NEAR_BOUNDARY';
  if (v === 'out_of_domain' || v === 'out_of_dist') return 'OUT_OF_DOMAIN';
  return null; // unknown / 空 / 未识别 = 缺证
}

function normRuleVerdict(raw?: string | null): RuleVerdict {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return v === 'corroborated' || v === 'magnitude_doubt' || v === 'contradicted' ? v as RuleVerdict : 'unverifiable';
}

function normSafety(raw?: string | null): SafetyStatus {
  const v = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (v === 'EXCEEDED') return 'EXCEEDED';
  if (v === 'WITHIN') return 'WITHIN';
  return 'NO_LIMIT_DEFINED'; // 目标字段无极值定义 = 安全证据缺（§2 注，不当 EXCEEDED）
}

function normMv(raw?: string | null): MvStatus {
  const v = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return v === 'MV_ACTIONABLE' ? 'MV_ACTIONABLE' : 'NON_MV'; // 角色未标 = NON_MV（保守）
}

function normEconomic(raw?: string | null): EconomicStatus {
  const v = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return v === 'ACTUAL_COMPLETE' || v === 'ESTIMATED' || v === 'SCENARIO'
    ? v as EconomicStatus : 'DECLARED_MISSING'; // 无核算 = 经济证据缺（永不阻断）
}

export function normalizeDims(raw: RawSevenDims): SevenDims {
  return {
    dataGrade: normDataGrade(raw.dataGrade),
    modelStatus: normModelStatus(raw.modelStatus),
    ood: normOod(raw.ood),
    ruleVerdict: normRuleVerdict(raw.ruleVerdict),
    ruleBlocked: raw.ruleBlocked === true,
    physicsCheckPassed: typeof raw.physicsCheckPassed === 'boolean' ? raw.physicsCheckPassed : null,
    safety: normSafety(raw.safety),
    mv: normMv(raw.mv),
    economic: normEconomic(raw.economic),
    hierarchicalDivergence: raw.hierarchicalDivergence === true,
    missingEvidence: Array.isArray(raw.missingEvidence) ? raw.missingEvidence.filter(x => typeof x === 'string') : undefined,
  };
}

// ————————————————————————————————— 快照持久化 —————————————————————————————————

export interface EvidenceSnapshotInput {
  task_id: number;
  recommendation_id?: number | null;
  batch_id?: string | null;
  dims: RawSevenDims;
  /** 各源服务证据引用摘要，原样落 evidence_json.refs（K2 gate_results、H1 assessmentId、L1 ood_score、J2 breakdown 摘要等）。 */
  refs?: Record<string, unknown>;
  actor_user_id: number;
  actor_name: string;
  actor_role: 'admin' | 'operator';
}

export interface EvidenceSnapshotResult extends EvidenceVerdict {
  id: string;
  task_id: number;
  recommendation_id: number | null;
  batch_id: string | null;
  data_grade: DataGrade | null;
  model_status: ModelStatus | null;
  ood_status: OodStatus | null;
  rule_status: RuleVerdict;
  safety_status: SafetyStatus;
  economic_status: EconomicStatus;
  created_at: string;
}

// ───────────────────────────── C1 · v2 输入、BLOCKED 与权威事实收集 ─────────────────────────────

export interface ExplicitSnapshotArtifactUidsV2 {
  graph: string;
  field_semantics: string;
  units: string;
  constraints: string;
}

export interface CreateEvidenceSnapshotV2Input {
  task_id: number;
  batch_id: string;
  recommendation_id?: number | null;
  /** 必须显式给出；服务只接受与 task 上冻结窗口等值的窗口，不猜“最近”或批次全窗。 */
  evidence_window?: EvidenceWindowV2 | null;
  /** 四个 uid 必须由调用方显式钉定；服务绝不 resolveCurrent/按最新版本猜测。 */
  artifact_uids?: ExplicitSnapshotArtifactUidsV2 | null;
  model_registry_ids?: number[];
  reconciliation_run_ids?: string[];
  consumer_refs?: Record<string, unknown>;
  supersedes_snapshot_id?: string | null;
  actor_user_id: number;
  actor_name: string;
  actor_role: 'admin' | 'operator';
}

export interface EvidenceSnapshotBlockedReasonV2 {
  code:
    | 'C1_TASK_NOT_FOUND'
    | 'C1_BATCH_NOT_FOUND'
    | 'C1_BATCH_NOT_CONFIRMED'
    | 'C1_TASK_BATCH_MISMATCH'
    | 'C1_PROCESS_MISMATCH'
    | 'C1_WINDOW_REQUIRED'
    | 'C1_WINDOW_INVALID'
    | 'C1_WINDOW_MISMATCH'
    | 'C1_BATCH_WINDOW_MISSING'
    | 'C1_WINDOW_OUTSIDE_BATCH'
    | 'C1_SCHEMA_INCOMPLETE'
    | 'C1_FACTS_MISSING'
    | 'C1_FACT_AMBIGUOUS'
    | 'C1_FACT_INVALID'
    | 'C1_LINEAGE_MISSING'
    | 'C1_LINEAGE_AMBIGUOUS'
    | 'C1_LINEAGE_UNVERIFIED'
    | 'C1_LINEAGE_OUTSIDE_WINDOW'
    | 'C1_LINEAGE_BATCH_MISMATCH'
    | 'C1_LINEAGE_VALUE_MISMATCH'
    | 'C1_LINEAGE_UNIT_MISMATCH'
    | 'C1_LINEAGE_TIME_MISMATCH'
    | 'C1_LINEAGE_PROCESS_MISMATCH'
    | 'C1_ANCHOR_REQUIRED'
    | 'C1_ANCHOR_NOT_FOUND'
    | 'C1_ANCHOR_KIND_MISMATCH'
    | 'C1_ANCHOR_SCOPE_MISMATCH'
    | 'C1_ANCHOR_NOT_ACTIVE'
    | 'C1_ANCHOR_CONTENT_MISMATCH'
    | 'C1_REFERENCE_INVALID'
    | 'C1_MODEL_REFERENCE_INVALID'
    | 'C1_RECONCILIATION_REFERENCE_INVALID'
    | 'C1_CYCLE_REFERENCE_INVALID'
    | 'C1_SUPERSEDES_REQUIRED'
    | 'C1_SUPERSEDES_INVALID'
    | 'C1_IDEMPOTENCY_CONFLICT';
  message: string;
  field_code?: string;
  source?: string;
}

export interface EvidenceSnapshotBuildRejectedV2 {
  status: 'REJECTED';
  persisted: false;
  reasons: EvidenceSnapshotBlockedReasonV2[];
}

export interface EvidenceSnapshotBuildPersistedV2 {
  status: 'VALID' | 'STALE' | 'REVOKED';
  persisted: true;
  id: string;
  artifact_uid: string;
  snapshot_sha256: string;
  supersedes_snapshot_id: string | null;
  superseded_by_snapshot_id: string | null;
  created_at: string;
}

export type CreateEvidenceSnapshotV2Result = EvidenceSnapshotBuildRejectedV2 | EvidenceSnapshotBuildPersistedV2;

export interface AuthoritativeSnapshotFactsV2 {
  task_id: number;
  batch_id: string;
  process_code: string;
  evidence_window: EvidenceWindowV2;
  batch_data_quality_grade: string | null;
  facts: SnapshotFactV2[];
  lineage_ids: string[];
}

export type AuthoritativeSnapshotFactsResultV2 =
  | { ok: true; value: AuthoritativeSnapshotFactsV2 }
  | { ok: false; status: 'BLOCKED'; reasons: EvidenceSnapshotBlockedReasonV2[] };

interface TaskFactCandidateV2 {
  field_code: string;
  value: number | string;
  unit: string | null;
  observed_at: string | null;
  source_kind: string;
  source_row_id: number;
}

interface LineageCandidateV2 {
  id: string;
  /** V6.4 O64-1：派生聚合血缘用 (entity_type, entity_id) 显式声明它属于哪条任务事实。 */
  entity_type: string;
  entity_id: string;
  field_code: string | null;
  current_value_json: string | null;
  unit: string | null;
  timestamp: string | null;
  quality_code: string | null;
  quality_grade: string;
  verification_status: string;
  value_kind: string;
  batch_id: string | null;
  field_process_code: string | null;
}

/** 任务事实 + 命中的血缘行 → 快照事实。取值口径只有这一处实现。 */
function factFromLineage(candidate: TaskFactCandidateV2, row: LineageCandidateV2): SnapshotFactV2 {
  return {
    field_code: candidate.field_code,
    value: primitiveLineageValue(row.current_value_json) as number | string | boolean | null,
    unit: row.unit?.trim() || null,
    observed_at: row.timestamp,
    effective_at: candidate.observed_at,
    quality_code: row.quality_code,
    quality_grade: row.quality_grade,
    verification_status: row.verification_status,
    lineage_id: row.id,
  };
}

function blockedReason(
  code: EvidenceSnapshotBlockedReasonV2['code'],
  message: string,
  detail: Pick<EvidenceSnapshotBlockedReasonV2, 'field_code' | 'source'> = {},
): EvidenceSnapshotBlockedReasonV2 {
  return { code, message, ...detail };
}

function hasColumns(db: Database.Database, table: string, required: readonly string[]): boolean {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  if (!exists) return false;
  const actual = new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name),
  );
  return required.every(column => actual.has(column));
}

function instant(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function validTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value.trim() }).format(0); return true; }
  catch { return false; }
}

/**
 * V6.7 J47：单位口径归一。
 *
 * 「没有单位」在工业字段里是一个**确定的口径**（无量纲：RON、十六烷指数、剂油比、回炼比…），
 * 不是"单位证不出来"。首轮把两侧任一为空都判成不可证，于是任何含无量纲字段的工艺都建不出
 * 带权威证据快照的任务。这里把空/缺省归一到同一个哨兵值，两侧仍必须相等——
 * `℃` 对无量纲照旧判不一致，**不是放宽校验**。
 */
function canonicalUnit(raw: string | null | undefined): string | null {
  // 不用哨兵字符串：任何哨兵都可能与真实单位撞车。null 就代表无量纲，null === null 天然成立。
  return (typeof raw === 'string' && raw.trim()) ? raw.trim() : null;
}

function primitiveLineageValue(raw: string | null): number | string | boolean | null | undefined {
  if (raw == null) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return undefined; }
  if (parsed === null || typeof parsed === 'string' || typeof parsed === 'boolean') return parsed;
  if (typeof parsed === 'number' && Number.isFinite(parsed)) return Object.is(parsed, -0) ? 0 : parsed;
  return undefined;
}

function valuesEqual(left: number | string, right: number | string | boolean | null): boolean {
  if (typeof left === 'number' && typeof right === 'number') return Object.is(left, right) || left === right;
  return typeof left === 'string' && typeof right === 'string' && left === right;
}

function sameInstant(left: string, right: string): boolean {
  const a = instant(left); const b = instant(right);
  return a !== null && b !== null && a === b;
}

function readTaskFactCandidates(db: Database.Database, taskId: number): TaskFactCandidateV2[] {
  const rows = db.prepare(`SELECT field_code,value_number,value_text,unit,observed_at,source_kind,source_row_id
    FROM (
      SELECT field_code,actual_value AS value_number,NULL AS value_text,unit,sampled_at AS observed_at,
        'PROCESS' AS source_kind,id AS source_row_id
      FROM task_process_metric_values WHERE task_id=? AND actual_value IS NOT NULL
      UNION ALL
      SELECT field_code,value_number,value_text,unit,sampled_at AS observed_at,
        'RAW_MATERIAL' AS source_kind,id AS source_row_id
      FROM task_raw_material_metric_values WHERE task_id=? AND (value_number IS NOT NULL OR value_text IS NOT NULL)
      UNION ALL
      SELECT field_code,actual_value_number AS value_number,actual_value_text AS value_text,unit,sampled_at AS observed_at,
        'PRODUCT_RESULT' AS source_kind,id AS source_row_id
      FROM task_product_result_values WHERE task_id=? AND (actual_value_number IS NOT NULL OR actual_value_text IS NOT NULL)
      UNION ALL
      SELECT result_code AS field_code,current_value_number AS value_number,current_value_text AS value_text,unit,NULL AS observed_at,
        'STAGE_RESULT' AS source_kind,id AS source_row_id
      FROM task_stage_result_values WHERE task_id=? AND (current_value_number IS NOT NULL OR current_value_text IS NOT NULL)
    ) ORDER BY field_code,source_kind,source_row_id`).all(taskId, taskId, taskId, taskId) as Array<{
      field_code: string; value_number: unknown; value_text: unknown; unit: string | null;
      observed_at: string | null; source_kind: string; source_row_id: number;
    }>;
  return rows.flatMap(row => {
    const fieldCode = typeof row.field_code === 'string' ? row.field_code.trim() : '';
    const numberValue = typeof row.value_number === 'number' && Number.isFinite(row.value_number)
      ? (Object.is(row.value_number, -0) ? 0 : row.value_number) : null;
    const textValue = typeof row.value_text === 'string' ? row.value_text : null;
    if (!fieldCode || (numberValue === null && textValue === null)) return [];
    return [{
      field_code: fieldCode,
      value: numberValue === null ? textValue as string : numberValue,
      unit: typeof row.unit === 'string' && row.unit.trim() ? row.unit.trim() : null,
      observed_at: typeof row.observed_at === 'string' && row.observed_at.trim() ? row.observed_at.trim() : null,
      source_kind: row.source_kind,
      source_row_id: Number(row.source_row_id),
    }];
  });
}

/**
 * C1 权威事实收集器：只接受 task 上已冻结的窗口、已确认且同工艺的 production batch，
 * 并把 task 值逐字段精确匹配到 `data_usage_links(task)` 指向的 lineage 行。
 * 无直接 FK 时绝不以“最新一条”代替；零匹配或多匹配均返回结构化 BLOCKED。
 */
export function collectAuthoritativeSnapshotFactsV2(
  db: Database.Database,
  input: Pick<CreateEvidenceSnapshotV2Input, 'task_id' | 'batch_id' | 'evidence_window'>,
): AuthoritativeSnapshotFactsResultV2 {
  const reasons: EvidenceSnapshotBlockedReasonV2[] = [];
  const required: Array<[string, string[]]> = [
    ['analysis_tasks', ['id','production_batch_id','process_code','evidence_window_start','evidence_window_end']],
    ['production_batches', ['id','process_code','status','start_time','end_time','data_quality_grade']],
    ['task_process_metric_values', ['id','task_id','field_code','actual_value','unit','sampled_at']],
    ['task_raw_material_metric_values', ['id','task_id','field_code','value_number','value_text','unit','sampled_at']],
    ['task_product_result_values', ['id','task_id','field_code','actual_value_number','actual_value_text','unit','sampled_at']],
    ['task_stage_result_values', ['id','task_id','result_code','current_value_number','current_value_text','unit']],
    ['data_lineage_records', ['id','field_code','current_value_json','unit','timestamp','quality_code','quality_grade','verification_status','value_kind','batch_id']],
    ['data_usage_links', ['lineage_id','consumer_type','consumer_id']],
    ['field_dictionary', ['field_code','process_code']],
  ];
  const missing = required.filter(([table, columns]) => !hasColumns(db, table, columns)).map(([table]) => table);
  if (missing.length > 0) {
    return { ok: false, status: 'BLOCKED', reasons: [blockedReason(
      'C1_SCHEMA_INCOMPLETE', `权威快照所需表或列不完整：${missing.join(', ')}`,
    )] };
  }

  const task = db.prepare(`SELECT task.id,task.production_batch_id,task.process_code,
      task.evidence_window_start,task.evidence_window_end,
      batch.id AS batch_id,batch.process_code AS batch_process_code,batch.status AS batch_status,
      batch.start_time AS batch_start_time,batch.end_time AS batch_end_time,
      batch.data_quality_grade
    FROM analysis_tasks task LEFT JOIN production_batches batch ON batch.id=?
    WHERE task.id=?`).get(input.batch_id, input.task_id) as {
      id: number; production_batch_id: string | null; process_code: string | null;
      evidence_window_start: string | null; evidence_window_end: string | null;
      batch_id: string | null; batch_process_code: string | null; batch_status: string | null;
      batch_start_time: string | null; batch_end_time: string | null; data_quality_grade: string | null;
    } | undefined;
  if (!task) return { ok: false, status: 'BLOCKED', reasons: [blockedReason('C1_TASK_NOT_FOUND', '分析任务不存在')] };
  if (!task.batch_id) reasons.push(blockedReason('C1_BATCH_NOT_FOUND', '生产批次不存在'));
  if (task.batch_id && String(task.batch_status || '').toLowerCase() !== 'confirmed') {
    reasons.push(blockedReason('C1_BATCH_NOT_CONFIRMED', '生产批次不是 confirmed，禁止发布权威快照'));
  }
  if (task.production_batch_id !== input.batch_id) {
    reasons.push(blockedReason('C1_TASK_BATCH_MISMATCH', '任务绑定批次与显式批次不一致'));
  }
  const processCode = typeof task.process_code === 'string' ? task.process_code.trim() : '';
  if (!processCode || processCode !== task.batch_process_code) {
    reasons.push(blockedReason('C1_PROCESS_MISMATCH', '任务与生产批次工艺不一致'));
  }

  const window = input.evidence_window;
  if (!window || !validTimezone(window.timezone)) {
    reasons.push(blockedReason('C1_WINDOW_REQUIRED', '必须显式提供合法时区的证据窗'));
  }
  const startMs = window ? instant(window.start) : null;
  const endMs = window ? instant(window.end) : null;
  if (window && (startMs === null || endMs === null || startMs >= endMs)) {
    reasons.push(blockedReason('C1_WINDOW_INVALID', '证据窗起止必须是有效时间且 start < end'));
  }
  if (!task.evidence_window_start || !task.evidence_window_end) {
    reasons.push(blockedReason('C1_WINDOW_REQUIRED', '任务没有冻结的权威证据窗'));
  } else if (window && (!sameInstant(window.start, task.evidence_window_start)
    || !sameInstant(window.end, task.evidence_window_end))) {
    reasons.push(blockedReason('C1_WINDOW_MISMATCH', '显式证据窗与任务冻结窗口不一致'));
  }
  const batchStart = instant(task.batch_start_time); const batchEnd = instant(task.batch_end_time);
  if (task.batch_id && (batchStart === null || batchEnd === null)) {
    reasons.push(blockedReason('C1_BATCH_WINDOW_MISSING', '生产批次缺少完整起止时间，无法证明证据窗归属'));
  } else if (startMs !== null && endMs !== null && batchStart !== null && batchEnd !== null
    && (startMs < batchStart || endMs > batchEnd)) {
    reasons.push(blockedReason('C1_WINDOW_OUTSIDE_BATCH', '证据窗超出生产批次时间边界'));
  }
  if (reasons.length > 0 || !window) return { ok: false, status: 'BLOCKED', reasons };

  let taskFacts: TaskFactCandidateV2[];
  try { taskFacts = readTaskFactCandidates(db, input.task_id); }
  catch {
    return { ok: false, status: 'BLOCKED', reasons: [blockedReason('C1_SCHEMA_INCOMPLETE', '任务事实表结构无法读取')] };
  }
  if (taskFacts.length === 0) {
    return { ok: false, status: 'BLOCKED', reasons: [blockedReason('C1_FACTS_MISSING', '任务没有可冻结的事实值')] };
  }
  const fieldCounts = new Map<string, number>();
  for (const fact of taskFacts) fieldCounts.set(fact.field_code, (fieldCounts.get(fact.field_code) ?? 0) + 1);
  for (const [fieldCode, count] of fieldCounts) {
    if (count > 1) reasons.push(blockedReason(
      'C1_FACT_AMBIGUOUS', `字段 ${fieldCode} 在任务值表出现 ${count} 次，缺少逐行血缘 FK，拒绝猜测主值`,
      { field_code: fieldCode },
    ));
  }
  if (reasons.length > 0) return { ok: false, status: 'BLOCKED', reasons };

  const lineage = db.prepare(`SELECT DISTINCT l.id,l.entity_type,l.entity_id,l.field_code,l.current_value_json,l.unit,l.timestamp,
      l.quality_code,l.quality_grade,l.verification_status,l.value_kind,l.batch_id,
      dictionary.process_code AS field_process_code
    FROM data_usage_links usage
    JOIN data_lineage_records l ON l.id=usage.lineage_id
    LEFT JOIN field_dictionary dictionary ON dictionary.field_code=l.field_code
    WHERE usage.consumer_type='task' AND usage.consumer_id=?
    ORDER BY l.field_code,l.timestamp,l.id`).all(String(input.task_id)) as LineageCandidateV2[];
  const facts: SnapshotFactV2[] = [];
  for (const candidate of taskFacts) {
    const sameField = lineage.filter(row => row.field_code === candidate.field_code);
    if (sameField.length === 0) {
      reasons.push(blockedReason('C1_LINEAGE_MISSING', `字段 ${candidate.field_code} 没有 task usage 血缘`,
        { field_code: candidate.field_code, source: `${candidate.source_kind}:${candidate.source_row_id}` }));
      continue;
    }
    // V6.7 J47：逐条算出**这条血缘卡在哪一关**，再按"走得最远的那条"报原因。
    //
    // 首轮是先 filter 出 valid，失败时再用 `sameField.some(...)` 把所有可能原因一股脑报出来。
    // 后果在真机上很贵：4 个无量纲字段真正卡在单位判据上，报出来的却是
    // `C1_LINEAGE_BATCH_MISMATCH` / `C1_LINEAGE_UNVERIFIED`——那两条确实成立
    //（上游回执行本来就不带批次、也没人逐条核验过），但它们不是真因，照着修永远修不好。
    const FAIL_STAGES: EvidenceSnapshotBlockedReasonV2['code'][] = [
      'C1_LINEAGE_BATCH_MISMATCH', 'C1_LINEAGE_PROCESS_MISMATCH', 'C1_LINEAGE_UNVERIFIED',
      'C1_LINEAGE_OUTSIDE_WINDOW', 'C1_LINEAGE_VALUE_MISMATCH', 'C1_LINEAGE_UNIT_MISMATCH',
      'C1_LINEAGE_TIME_MISMATCH',
    ];
    const diagnose = (row: LineageCandidateV2): EvidenceSnapshotBlockedReasonV2['code'] | null => {
      if (row.batch_id !== input.batch_id) return 'C1_LINEAGE_BATCH_MISMATCH';
      if (row.field_process_code !== processCode) return 'C1_LINEAGE_PROCESS_MISMATCH';
      if (!['VERIFIED', 'APPROVED'].includes(row.verification_status)
        || !['A', 'B', 'C'].includes(row.quality_grade)
        || !['OBSERVED', 'CALCULATED'].includes(row.value_kind)) return 'C1_LINEAGE_UNVERIFIED';
      const timestamp = instant(row.timestamp);
      if (timestamp === null || timestamp < (startMs as number) || timestamp > (endMs as number)) {
        return 'C1_LINEAGE_OUTSIDE_WINDOW';
      }
      const value = primitiveLineageValue(row.current_value_json);
      if (value === undefined || !valuesEqual(candidate.value, value)) return 'C1_LINEAGE_VALUE_MISMATCH';
      // 单位口径：**「没有单位」是一个确定的口径（无量纲），不是"证不出来"**。
      // 首轮写法要求两侧单位都非空，于是 RON、十六烷指数、剂油比、回炼比这类无量纲字段
      // 永远取不到有效血缘 ⇒ 只要工艺里有一个无量纲字段，「由已确认批次建任务」100% 失败。
      // 归一化后两侧仍必须**相等**：℃ 对无量纲照旧判不一致，不是放宽校验。
      if (canonicalUnit(candidate.unit) !== canonicalUnit(row.unit)) return 'C1_LINEAGE_UNIT_MISMATCH';
      if (candidate.observed_at && !sameInstant(candidate.observed_at, row.timestamp as string)) {
        return 'C1_LINEAGE_TIME_MISMATCH';
      }
      return null;
    };
    const valid = sameField.filter(row => diagnose(row) === null);
    if (valid.length === 0) {
      // 报"走得最远的那条"卡在哪一关：那才是这个字段真正要解决的问题。
      let worst = -1;
      let code: EvidenceSnapshotBlockedReasonV2['code'] = 'C1_FACT_INVALID';
      for (const row of sameField) {
        const failure = diagnose(row);
        if (!failure) continue;
        const stage = FAIL_STAGES.indexOf(failure);
        if (stage > worst) { worst = stage; code = failure; }
      }
      reasons.push(blockedReason(code,
        `字段 ${candidate.field_code} 的血缘无法同时证明值、单位、时间窗、批次与工艺`,
        { field_code: candidate.field_code, source: `${candidate.source_kind}:${candidate.source_row_id}` }));
      continue;
    }
    // V6.4 O64-1：窗口聚合事实带**显式声明**——派生血缘的 entity_id 就是
    // 「任务 + 值表来源 + 字段」这把此前缺失的逐行 FK。命中唯一一条声明行时按声明取，
    // 这不是"猜最新一条"，而是读取写入方自己留下的绑定；未声明时行为一字未变。
    const declared = valid.filter(row => row.entity_type === WINDOW_AGGREGATE_ENTITY_TYPE
      && row.entity_id === `${input.task_id}:${candidate.source_kind}:${candidate.field_code}`);
    if (declared.length === 1) {
      facts.push(factFromLineage(candidate, declared[0]));
      continue;
    }
    if (valid.length > 1) {
      reasons.push(blockedReason('C1_LINEAGE_AMBIGUOUS',
        `字段 ${candidate.field_code} 有 ${valid.length} 条等价血缘，缺少逐行 FK，拒绝猜测`,
        { field_code: candidate.field_code, source: `${candidate.source_kind}:${candidate.source_row_id}` }));
      continue;
    }
    facts.push(factFromLineage(candidate, valid[0]));
  }
  if (reasons.length > 0) return { ok: false, status: 'BLOCKED', reasons };
  facts.sort((a, b) => a.field_code.localeCompare(b.field_code) || a.lineage_id.localeCompare(b.lineage_id));
  return {
    ok: true,
    value: {
      task_id: input.task_id,
      batch_id: input.batch_id,
      process_code: processCode,
      evidence_window: { start: window.start, end: window.end, timezone: window.timezone.trim() },
      batch_data_quality_grade: task.data_quality_grade,
      facts,
      lineage_ids: facts.map(fact => fact.lineage_id).sort(),
    },
  };
}

export interface ValidatedSnapshotAnchorsV2 {
  graph: SnapshotArtifactAnchorV2;
  field_semantics: SnapshotArtifactAnchorV2;
  units: SnapshotArtifactAnchorV2;
  constraints: SnapshotArtifactAnchorV2;
}

export type ExplicitAnchorValidationResultV2 =
  | { ok: true; anchors: ValidatedSnapshotAnchorsV2 }
  | { ok: false; status: 'BLOCKED'; reasons: EvidenceSnapshotBlockedReasonV2[] };

interface ArtifactAnchorRowV2 {
  artifact_uid: string;
  kind: ArtifactKind;
  scope_key: string;
  content_sha256: string;
  content_json: string | null;
  status: string;
}

/**
 * 精确校验调用方显式钉定的四个 G3 根锚。这里刻意没有 resolveCurrent/ORDER BY latest：
 * uid 是输入，服务只读该行，并把其摘要与当前活库事实重算结果逐一比对。
 */
export function validateExplicitAnchorsV2(
  db: Database.Database,
  processCodeRaw: string,
  explicit: ExplicitSnapshotArtifactUidsV2 | null | undefined,
): ExplicitAnchorValidationResultV2 {
  const processCode = typeof processCodeRaw === 'string' ? processCodeRaw.trim() : '';
  if (!processCode || !explicit) {
    return { ok: false, status: 'BLOCKED', reasons: [blockedReason(
      'C1_ANCHOR_REQUIRED', '必须显式提供 GRAPH_REVISION、FIELD_SEMANTIC_SET、UNIT_SET、CONSTRAINT_SET 四个工件 uid',
    )] };
  }
  const definitions: Array<{
    inputKey: keyof ExplicitSnapshotArtifactUidsV2;
    outputKey: keyof ValidatedSnapshotAnchorsV2;
    kind: ArtifactKind;
    scope: string;
    liveContent: () => Record<string, unknown>;
  }> = [
    { inputKey: 'graph', outputKey: 'graph', kind: 'GRAPH_REVISION', scope: processCode,
      liveContent: () => computeGraphRevisionContent(db, processCode) },
    { inputKey: 'field_semantics', outputKey: 'field_semantics', kind: 'FIELD_SEMANTIC_SET', scope: processCode,
      liveContent: () => computeFieldSemanticSetContent(db, processCode) },
    { inputKey: 'units', outputKey: 'units', kind: 'UNIT_SET', scope: GLOBAL_SCOPE_KEY,
      liveContent: () => computeUnitSetContent(db) },
    { inputKey: 'constraints', outputKey: 'constraints', kind: 'CONSTRAINT_SET', scope: processCode,
      liveContent: () => computeConstraintSetContent(db, processCode) },
  ];
  const reasons: EvidenceSnapshotBlockedReasonV2[] = [];
  const anchors = {} as ValidatedSnapshotAnchorsV2;
  for (const definition of definitions) {
    const uid = typeof explicit[definition.inputKey] === 'string' ? explicit[definition.inputKey].trim() : '';
    if (!uid) {
      reasons.push(blockedReason('C1_ANCHOR_REQUIRED', `${definition.kind} artifact_uid 不能为空`, { source: definition.kind }));
      continue;
    }
    const row = db.prepare(`SELECT artifact_uid,kind,scope_key,content_sha256,content_json,status
      FROM artifact_versions WHERE artifact_uid=?`).get(uid) as ArtifactAnchorRowV2 | undefined;
    if (!row) {
      reasons.push(blockedReason('C1_ANCHOR_NOT_FOUND', `${definition.kind} 显式工件不存在`, { source: uid }));
      continue;
    }
    if (row.kind !== definition.kind) {
      reasons.push(blockedReason('C1_ANCHOR_KIND_MISMATCH',
        `工件 ${uid} 种类为 ${row.kind}，期望 ${definition.kind}`, { source: uid }));
      continue;
    }
    if (row.scope_key !== definition.scope) {
      reasons.push(blockedReason('C1_ANCHOR_SCOPE_MISMATCH',
        `${ARTIFACT_KIND_SPECS[definition.kind].label} 作用域 ${row.scope_key} 与快照工艺 ${definition.scope} 不一致`,
        { source: uid }));
      continue;
    }
    if (row.status !== 'ACTIVE') {
      reasons.push(blockedReason('C1_ANCHOR_NOT_ACTIVE', `工件 ${uid} 当前为 ${row.status}，只能使用 ACTIVE 根锚`, { source: uid }));
      continue;
    }
    if (!/^[0-9a-f]{64}$/.test(row.content_sha256)) {
      reasons.push(blockedReason('C1_ANCHOR_CONTENT_MISMATCH', `工件 ${uid} 的摘要形态非法`, { source: uid }));
      continue;
    }
    if (row.content_json !== null) {
      try {
        if (contentSha256(JSON.parse(row.content_json)) !== row.content_sha256) {
          reasons.push(blockedReason('C1_ANCHOR_CONTENT_MISMATCH', `工件 ${uid} 的登记内容与摘要不一致`, { source: uid }));
          continue;
        }
      } catch {
        reasons.push(blockedReason('C1_ANCHOR_CONTENT_MISMATCH', `工件 ${uid} 的登记内容不可复算`, { source: uid }));
        continue;
      }
    }
    let liveSha: string;
    try { liveSha = contentSha256(definition.liveContent()); }
    catch {
      reasons.push(blockedReason('C1_SCHEMA_INCOMPLETE', `${definition.kind} 无法从当前权威表重算`, { source: uid }));
      continue;
    }
    if (liveSha !== row.content_sha256) {
      reasons.push(blockedReason('C1_ANCHOR_CONTENT_MISMATCH',
        `工件 ${uid} 与当前活库 ${definition.kind} 内容不一致，拒绝把旧锚作为新快照依据`, { source: uid }));
      continue;
    }
    anchors[definition.outputKey] = { artifact_uid: uid, sha256: row.content_sha256 };
  }
  return reasons.length > 0 ? { ok: false, status: 'BLOCKED', reasons } : { ok: true, anchors };
}

export interface ValidatedSnapshotModelRefV2 extends SnapshotModelRefV2 {
  qualification_id: string;
  qualification_evidence_sha256: string;
  qualification_engineering_complete: boolean;
  qualification_evidence_complete: boolean;
  task_evidence_ids: string[];
  task_evidence_sha256: string;
}

export interface ValidatedSnapshotReconciliationRefV2 extends SnapshotReconciliationRefV2 {
  run_status: string;
  model_status: string;
}

export interface ValidatedSnapshotReferencesV2 {
  recommendation_id: number | null;
  events: SnapshotEventV2[];
  cycle_context: Record<string, unknown> | null;
  data_quality: Record<string, unknown>;
  model_refs: ValidatedSnapshotModelRefV2[];
  reconciliation_refs: ValidatedSnapshotReconciliationRefV2[];
  consumer_refs: Record<string, unknown>;
}

export type ValidatedSnapshotReferencesResultV2 =
  | { ok: true; refs: ValidatedSnapshotReferencesV2 }
  | { ok: false; status: 'BLOCKED'; reasons: EvidenceSnapshotBlockedReasonV2[] };

export interface SnapshotEvidenceDerivationV2 {
  dims: SevenDims;
  verdict: EvidenceVerdict;
  /** 七维每一维的服务端证据行；该对象会随 canonical snapshot 一起冻结。 */
  trace: Record<string, unknown>;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** 对已校验的引用做规范深复制：只排序对象键；数组顺序可能承载时间/序列语义，必须保留。 */
function stableSnapshotValue(value: unknown): unknown {
  const normalized = canonicalize(value);
  const visit = (item: unknown): unknown => {
    if (Array.isArray(item)) {
      return item.map(visit);
    }
    if (item && typeof item === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(item as Record<string, unknown>).sort()) {
        out[key] = visit((item as Record<string, unknown>)[key]);
      }
      return out;
    }
    return item;
  };
  return visit(normalized);
}

function jsonSafeConsumerRefs(value: unknown): Record<string, unknown> {
  if (value == null) return {};
  const ancestors = new Set<object>();
  const visit = (item: unknown, path: string): void => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) throw new Error(`${path} 含非有限数值`);
      return;
    }
    if (typeof item !== 'object') throw new Error(`${path} 不是 JSON-safe 值`);
    if (ancestors.has(item as object)) throw new Error(`${path} 含循环引用`);
    ancestors.add(item as object);
    if (Array.isArray(item)) {
      for (let i = 0; i < item.length; i += 1) {
        if (!Object.prototype.hasOwnProperty.call(item, i)) throw new Error(`${path}[${i}] 是稀疏洞`);
        visit(item[i], `${path}[${i}]`);
      }
    } else {
      const proto = Object.getPrototypeOf(item);
      if (proto !== Object.prototype && proto !== null) throw new Error(`${path} 不是 plain object`);
      for (const key of Object.keys(item as Record<string, unknown>)) {
        if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
          throw new Error(`${path}.${key} 是危险键`);
        }
        if ((item as Record<string, unknown>)[key] === undefined) throw new Error(`${path}.${key} 为 undefined`);
        visit((item as Record<string, unknown>)[key], `${path}.${key}`);
      }
    }
    ancestors.delete(item as object);
  };
  const proto = typeof value === 'object' ? Object.getPrototypeOf(value) : null;
  if (typeof value !== 'object' || Array.isArray(value) || (proto !== Object.prototype && proto !== null)) {
    throw new Error('consumer_refs 必须是 plain object');
  }
  visit(value, 'consumer_refs');
  return stableSnapshotValue(value) as Record<string, unknown>;
}

function parsedJsonEvidence(raw: unknown, label: string): unknown {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string') throw new Error(`${label} 不是 JSON 文本`);
  try { return stableSnapshotValue(JSON.parse(raw)); }
  catch { throw new Error(`${label} 无法规范解析`); }
}

function jsonRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? raw as Record<string, unknown> : {};
}

function finiteNumber(raw: unknown): number | null {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null;
  const value = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(value) ? value : null;
}

/**
 * N1 v2 的服务端事实派生器。
 *
 * v2 的 C1 收集器只负责证明「哪些事实属于这个 task/batch/window」；这里再把
 * 同一批已证明事实接到 N1 七维裁定。不能把 renderer 的 dims 作为输入，也不能把
 * “有一行配置”当成安全/模型/OOD 已通过。每一维都同时返回可回看的 DB 证据行，供
 * production_evidence_snapshots.evidence_json.consumer_refs.evidence_gate 冻结。
 */
export function deriveSnapshotEvidenceV2(
  db: Database.Database,
  authoritative: AuthoritativeSnapshotFactsV2,
  refs: ValidatedSnapshotReferencesV2,
): SnapshotEvidenceDerivationV2 {
  const operationalFacts = authoritative.facts
    .filter(fact => typeof fact.value === 'number' && Number.isFinite(fact.value))
    .filter(fact => {
      if (!hasColumns(db, 'field_dictionary', ['field_code', 'variable_role'])) return true;
      const meta = db.prepare('SELECT variable_role FROM field_dictionary WHERE field_code=? AND process_code=?')
        .get(fact.field_code, authoritative.process_code) as { variable_role: string | null } | undefined;
      return meta?.variable_role !== 'DERIVED';
    });

  const safetyRows: Array<Record<string, unknown>> = [];
  let safety: SafetyStatus = 'WITHIN';
  if (!hasColumns(db, 'industrial_limits', ['param_code', 'min_value', 'max_value', 'enabled'])) {
    safety = 'NO_LIMIT_DEFINED';
  } else {
    for (const fact of operationalFacts) {
      const value = finiteNumber(fact.value);
      const limit = db.prepare(`SELECT param_code,param_name,min_value,max_value,unit,enabled
        FROM industrial_limits WHERE param_code=? AND enabled=1`).get(fact.field_code) as {
          param_code: string; param_name: string; min_value: number; max_value: number; unit: string | null; enabled: number;
        } | undefined;
      const lower = finiteNumber(limit?.min_value);
      const upper = finiteNumber(limit?.max_value);
      const comparable = !!limit && canonicalUnit(fact.unit) === canonicalUnit(limit.unit)
        && (lower !== null || upper !== null) && !(lower !== null && upper !== null && lower > upper);
      const status: SafetyStatus = !comparable || value === null ? 'NO_LIMIT_DEFINED'
        : ((lower !== null && value < lower) || (upper !== null && value > upper)) ? 'EXCEEDED' : 'WITHIN';
      safetyRows.push({ field_code: fact.field_code, value, unit: fact.unit, status, limit: limit ?? null });
      // EXCEEDED > 缺证 > WITHIN，不取决于 SQL 或字段的遍历顺序。
      if (status === 'EXCEEDED' || (status === 'NO_LIMIT_DEFINED' && safety !== 'EXCEEDED')) safety = status;
    }
    if (operationalFacts.length === 0) safety = 'NO_LIMIT_DEFINED';
  }

  const ruleRows: Array<Record<string, unknown>> = [];
  let ruleVerdict: RuleVerdict = 'unverifiable';
  let ruleBlocked = false;
  let physicsCheckPassed: boolean | null = null;
  if (hasColumns(db, 'constraint_rules', [
    'rule_code', 'target_scope_type', 'target_scope_code', 'lower_bound', 'upper_bound', 'hit_action', 'enabled',
  ])) {
    for (const fact of operationalFacts) {
      const value = finiteNumber(fact.value);
      if (value === null) continue;
      const rules = db.prepare(`SELECT rule_code,rule_name,target_scope_type,target_scope_code,lower_bound,
          upper_bound,hit_action,enabled,trigger_expression
        FROM constraint_rules
        WHERE enabled=1 AND target_scope_type='metric' AND target_scope_code=?
        ORDER BY priority_level DESC,rule_code`).all(fact.field_code) as Array<{
          rule_code: string; rule_name: string; target_scope_type: string; target_scope_code: string;
          lower_bound: number | null; upper_bound: number | null; hit_action: string; enabled: number;
          trigger_expression: string;
        }>;
      for (const rule of rules) {
        const lowerOk = rule.lower_bound == null || value >= rule.lower_bound;
        const upperOk = rule.upper_bound == null || value <= rule.upper_bound;
        const pass = lowerOk && upperOk;
        ruleRows.push({ rule_code: rule.rule_code, rule_name: rule.rule_name, target_scope_type: rule.target_scope_type,
          target_scope_code: rule.target_scope_code, value, lower_bound: rule.lower_bound, upper_bound: rule.upper_bound,
          hit_action: rule.hit_action, enabled: rule.enabled, trigger_expression: rule.trigger_expression, pass });
        if (!pass && String(rule.hit_action).toLowerCase() === 'block') ruleBlocked = true;
      }
    }
    if (ruleRows.length > 0) {
      const failed = ruleRows.filter(row => row.pass !== true);
      ruleVerdict = ruleBlocked ? 'contradicted' : failed.length > 0 ? 'magnitude_doubt' : 'corroborated';
      physicsCheckPassed = !ruleBlocked;
    }
  }

  const modelRows: Array<Record<string, unknown>> = [];
  let modelStatus: ModelStatus | null = null;
  let ood: OodStatus | null = null;
  const oodRows: Array<Record<string, unknown>> = [];
  if (refs.model_refs.length === 1
    && hasColumns(db, 'model_qualifications', ['id', 'model_registry_id', 'qualification_status', 'ood_metrics_json'])
    && hasColumns(db, 'ml_readiness_configuration', ['process_code', 'model_registry_id', 'capability', 'thresholds_json', 'active'])) {
    const model = refs.model_refs[0];
    modelStatus = normModelStatus(model.qualification_status);
    const qualification = db.prepare(`SELECT id,model_registry_id,qualification_status,ood_metrics_json
      FROM model_qualifications WHERE id=? AND model_registry_id=?`).get(model.qualification_id, model.model_registry_id) as {
        id: string; model_registry_id: number; qualification_status: string; ood_metrics_json: string | null;
      } | undefined;
    const config = db.prepare(`SELECT thresholds_json FROM ml_readiness_configuration
      WHERE process_code=? AND model_registry_id=? AND capability='model_qualification' AND active=1
      ORDER BY created_at DESC,id DESC LIMIT 1`).get(authoritative.process_code, model.model_registry_id) as {
        thresholds_json: string;
      } | undefined;
    const metrics = qualification ? jsonRecord(parsedJsonEvidence(qualification.ood_metrics_json, 'ood_metrics_json')) : {};
    const thresholds = config ? jsonRecord(parsedJsonEvidence(config.thresholds_json, 'ood_thresholds_json')) : {};
    const observedRate = finiteNumber(metrics.observed_ood_rate ?? metrics.ood_rate);
    const maxRate = finiteNumber(thresholds.max_ood_rate);
    const valid = observedRate !== null && observedRate >= 0 && observedRate <= 1 && maxRate !== null && maxRate >= 0 && maxRate <= 1;
    const status: OodStatus | null = !valid ? null
      : observedRate > maxRate ? 'OUT_OF_DOMAIN'
        : observedRate > maxRate * 0.8 ? 'NEAR_BOUNDARY' : 'IN_DOMAIN';
    ood = status;
    const row = { model_registry_id: model.model_registry_id, qualification_id: model.qualification_id,
      qualification_status: qualification?.qualification_status ?? null, observed_ood_rate: observedRate,
      max_ood_rate: maxRate, status, source: 'model_qualifications.ood_metrics_json + ml_readiness_configuration' };
    modelRows.push(row); oodRows.push(row);
  }
  if (refs.model_refs.length === 0) modelStatus = 'NOT_USED';
  // 多个模型引用没有可判定的单一模型维，保持 null 并 fail-closed。

  const scope: EvidenceGateScope = refs.recommendation_id == null ? 'BATCH_INPUT' : 'RECOMMENDATION';
  const recommendation = scope === 'RECOMMENDATION'
    ? db.prepare('SELECT action_target_code FROM recommendations WHERE id=? AND task_id=?')
      .get(refs.recommendation_id, authoritative.task_id) as { action_target_code: string | null } | undefined : undefined;
  const targetFieldCode = recommendation?.action_target_code?.trim() || '';
  let mv: MvStatus = scope === 'BATCH_INPUT' ? 'NOT_APPLICABLE' : 'NON_MV';
  let mvTrace: Record<string, unknown> = { target_field_code: targetFieldCode || null, status: mv,
    recommendation_id: refs.recommendation_id, source: 'recommendations + field_dictionary' };
  if (targetFieldCode && hasColumns(db, 'field_dictionary', ['field_code', 'variable_role', 'is_manipulable'])) {
    const target = db.prepare(`SELECT field_code,variable_role,is_manipulable,can_ml_input,normal_range_min,
        normal_range_max,max_step_change
      FROM field_dictionary WHERE field_code=? AND process_code=?`).get(targetFieldCode, authoritative.process_code) as {
        field_code: string; variable_role: string | null; is_manipulable: number; can_ml_input: number;
        normal_range_min: number | null; normal_range_max: number | null; max_step_change: number | null;
      } | undefined;
    const fact = authoritative.facts.find(item => item.field_code === targetFieldCode);
    const actionable = !!target && isActionableRole(target.variable_role,target.is_manipulable)
      && !!fact && typeof fact.value === 'number' && Number.isFinite(fact.value);
    mv = actionable ? 'MV_ACTIONABLE' : 'NON_MV';
    mvTrace = { target_field_code: targetFieldCode, status: mv, field: target ?? null,
      fact_present: !!fact, source: 'field_dictionary + authoritative_facts' };
  }

  let economic: EconomicStatus = 'DECLARED_MISSING';
  let economicTrace: Record<string, unknown> = { status: economic, source: 'batch_economic_results + economic_calculation_runs + econ_calc_snapshots' };
  if (hasColumns(db, 'batch_economic_results', ['batch_id', 'actual_run_id'])
    && hasColumns(db, 'economic_calculation_runs', ['id', 'batch_id', 'task_id', 'calculation_type', 'status', 'economic_result_layer'])
    && hasColumns(db, 'econ_calc_snapshots', ['id', 'task_id'])) {
    const run = db.prepare(`SELECT run.id,run.batch_id,run.task_id,run.calculation_type,run.status,run.economic_result_layer,
        snapshot.id AS snapshot_id
      FROM batch_economic_results result
      JOIN economic_calculation_runs run ON run.id=result.actual_run_id
      LEFT JOIN econ_calc_snapshots snapshot ON snapshot.task_id=run.task_id
      WHERE result.batch_id=? AND run.task_id=? AND run.calculation_type='ACTUAL'
      ORDER BY run.created_at DESC,run.id DESC LIMIT 1`).get(authoritative.batch_id, authoritative.task_id) as {
        id: string; batch_id: string; task_id: number; calculation_type: string; status: string;
        economic_result_layer: string | null; snapshot_id: number | null;
      } | undefined;
    if (run && String(run.status).toUpperCase() === 'COMPLETE' && run.economic_result_layer === 'PRODUCTION_ACTUAL' && run.snapshot_id != null) {
      economic = 'ACTUAL_COMPLETE';
    } else if (run && String(run.status).toUpperCase() === 'COMPLETE') {
      economic = 'ESTIMATED';
    }
    economicTrace = { status: economic, source: 'batch_economic_results + economic_calculation_runs + econ_calc_snapshots', run: run ?? null };
  }

  const dims = normalizeDims({
    dataGrade: authoritative.batch_data_quality_grade,
    modelStatus,
    ood,
    ruleVerdict,
    ruleBlocked,
    physicsCheckPassed,
    safety,
    mv,
    economic,
    hierarchicalDivergence: false,
    missingEvidence: refs.model_refs.length === 0 ? ['没有与 task/batch/window 精确关联的模型资格引用'] : undefined,
  });
  if (scope === 'BATCH_INPUT') dims.mv = 'NOT_APPLICABLE';
  const verdict = evaluate(dims, scope);
  return {
    dims,
    verdict,
    trace: stableSnapshotValue({
      gate_version: EVIDENCE_GATE_VERSION, scope, recommendation_id: refs.recommendation_id, derivation_source: 'SERVER_DB_FACTS', status: verdict.status,
      reasons: verdict.reasons, conditions: verdict.conditions, experimental: verdict.experimental,
      data: { batch_id: authoritative.batch_id, task_id: authoritative.task_id, grade: dims.dataGrade },
      model: { status: dims.modelStatus, refs: modelRows,
        message: dims.modelStatus === 'NOT_USED' ? '本次无本厂历史数据支撑' : null },
      ood: { status: dims.ood, refs: oodRows },
      rules: { status: dims.ruleVerdict, blocked: dims.ruleBlocked, physics_check_passed: dims.physicsCheckPassed, rows: ruleRows },
      safety: { status: dims.safety, rows: safetyRows },
      mv: mvTrace,
      economic: economicTrace,
    }) as Record<string, unknown>,
  };
}

/**
 * 精确收集快照的非 facts 引用。所有显式 id 均逐条查库；多 revision 场景不做 latest 选择。
 * 空事件/周期/模型/衡算是合法的明确空值，但显式引用一旦给出就必须完整可证。
 */
const OBSERVATION_LOOKBACK_DAYS = 90;
// SQLite parses its own UTC "YYYY-MM-DD HH:MM:SS" timestamps. Never let the OS timezone
// reinterpret them in JS. Discovery and proof must use the exact same predicate.
const OBSERVATION_FILTER = `task_id=? AND batch_id=? AND purpose='ANALYSIS'
  AND actual_capture_method='TASK_MEASUREMENT' AND data_origin IN (${ENGINE_ADMITTED_DATA_ORIGINS.map(()=>'?').join(',')})
  AND predicted_value IS NOT NULL AND observed_at IS NOT NULL AND actual_value IS NOT NULL
  AND julianday(created_at)<=julianday(observed_at)
  AND julianday(observed_at) BETWEEN julianday(?) AND julianday(?)
  AND julianday(created_at)<=julianday(?) AND ${verifiedCaptureSql('snapshot')}`;
const PROVENANCE_COLUMNS = ['actual_capture_method','data_origin'];
function observationScope(taskId:number,batchId:string,asOf:number): (number|string)[] {
  const end = new Date(asOf).toISOString();
  return [taskId,batchId,...ENGINE_ADMITTED_DATA_ORIGINS,new Date(asOf-OBSERVATION_LOOKBACK_DAYS*86400000).toISOString(),end,end,end];
}
export function listSnapshotPredictionObservations(db:Database.Database,modelId:number,taskId:number,batchId:string,asOf:number) {
  if (!hasColumns(db,'prediction_observations',PROVENANCE_COLUMNS)) throw new Error('C1_MODEL_PROVENANCE_SCHEMA_REQUIRED');
  return db.prepare(`SELECT id,target_field_code,predicted_value,predicted_lower,predicted_upper,actual_value,actual_unit,
    actual_lineage_id,observed_at,created_at,actual_capture_method,data_origin FROM prediction_observations o WHERE model_registry_id=? AND ${OBSERVATION_FILTER}
    ORDER BY id`).all(modelId,...observationScope(taskId,batchId,asOf)) as Array<Record<string,unknown>>;
}

export function collectValidatedSnapshotReferencesV2(
  db: Database.Database,
  input: CreateEvidenceSnapshotV2Input,
  authoritative: AuthoritativeSnapshotFactsV2,
): ValidatedSnapshotReferencesResultV2 {
  const reasons: EvidenceSnapshotBlockedReasonV2[] = [];
  const startMs = instant(authoritative.evidence_window.start) as number;
  const endMs = instant(authoritative.evidence_window.end) as number;

  // 观察可在批次结束后回填；窗口以服务端冻结时刻为上界，而不是允许调用方选“截至日期”。
  // 只对与此任务/批次精确绑定的 ANALYSIS 观测生效。动态时钟不写入内容 hash。
  const asOf = Date.now();
  let recommendationId: number | null = null;
  if (input.recommendation_id != null) {
    if (!Number.isSafeInteger(input.recommendation_id) || Number(input.recommendation_id) <= 0) {
      reasons.push(blockedReason('C1_REFERENCE_INVALID', 'recommendation_id 必须是正整数'));
    } else {
      const row = db.prepare('SELECT task_id FROM recommendations WHERE id=?').get(input.recommendation_id) as { task_id: number } | undefined;
      if (!row || Number(row.task_id) !== authoritative.task_id) {
        reasons.push(blockedReason('C1_REFERENCE_INVALID', '建议不存在或不属于快照任务', { source: String(input.recommendation_id) }));
      } else recommendationId = Number(input.recommendation_id);
    }
  }

  const events: SnapshotEventV2[] = [];
  if (!hasColumns(db, 'process_events', ['event_id','task_id','event_type','severity','started_at','ended_at','source'])) {
    reasons.push(blockedReason('C1_SCHEMA_INCOMPLETE', 'process_events 表不足以冻结事件证据'));
  } else {
    const rows = db.prepare(`SELECT event_id,event_type,severity,started_at,ended_at,source
      FROM process_events WHERE task_id=? ORDER BY started_at,event_id`).all(authoritative.task_id) as Array<{
        event_id: number; event_type: string; severity: string; started_at: string; ended_at: string | null; source: string;
      }>;
    for (const row of rows) {
      const eventStart = instant(row.started_at); const eventEnd = row.ended_at == null ? null : instant(row.ended_at);
      if (eventStart === null || (row.ended_at != null && (eventEnd === null || eventEnd < eventStart))) {
        reasons.push(blockedReason('C1_REFERENCE_INVALID', '任务事件时间无效，无法判断是否属于证据窗', { source: String(row.event_id) }));
        continue;
      }
      if (eventStart <= endMs && (eventEnd == null || eventEnd >= startMs)) {
        events.push({ event_id: String(row.event_id), type: String(row.event_type), start: row.started_at,
          end: row.ended_at, severity: String(row.severity), source: String(row.source) });
      }
    }
    events.sort((a, b) => compareText(a.start, b.start) || compareText(a.event_id, b.event_id));
  }

  let cycleContext: Record<string, unknown> | null = null;
  if (!hasColumns(db, 'analysis_tasks', ['id','cycle_id','cycle_phase_hours'])) {
    reasons.push(blockedReason('C1_SCHEMA_INCOMPLETE', 'analysis_tasks 缺周期关联列'));
  } else {
    const taskCycle = db.prepare('SELECT cycle_id,cycle_phase_hours FROM analysis_tasks WHERE id=?')
      .get(authoritative.task_id) as { cycle_id: number | null; cycle_phase_hours: number | null } | undefined;
    if (!taskCycle) {
      reasons.push(blockedReason('C1_TASK_NOT_FOUND', '分析任务不存在'));
    } else if (taskCycle.cycle_id != null) {
      if (!hasColumns(db, 'operation_cycles', ['cycle_id','node_id','cycle_type','cycle_no','started_at','ended_at'])
        || !hasColumns(db, 'cp_graph_nodes', ['node_id','process_code'])
        || !hasColumns(db, 'cycle_features', ['cycle_id','field_code','features_json','computed_at'])) {
        reasons.push(blockedReason('C1_SCHEMA_INCOMPLETE', '周期上下文表不足，无法冻结 task.cycle_id'));
      } else {
        const cycle = db.prepare(`SELECT cycle.cycle_id,cycle.node_id,cycle.cycle_type,cycle.cycle_no,
            cycle.started_at,cycle.ended_at,node.process_code
          FROM operation_cycles cycle JOIN cp_graph_nodes node ON node.node_id=cycle.node_id
          WHERE cycle.cycle_id=?`).get(taskCycle.cycle_id) as {
            cycle_id: number; node_id: string; cycle_type: string; cycle_no: number | null;
            started_at: string; ended_at: string | null; process_code: string | null;
          } | undefined;
        const cycleStart = instant(cycle?.started_at); const cycleEnd = cycle?.ended_at == null ? null : instant(cycle.ended_at);
        if (!cycle || cycle.process_code !== authoritative.process_code || cycleStart === null
          || (cycle.ended_at != null && (cycleEnd === null || cycleEnd < cycleStart))
          || cycleStart > endMs || (cycleEnd != null && cycleEnd < startMs)) {
          reasons.push(blockedReason('C1_CYCLE_REFERENCE_INVALID',
            'task.cycle_id 不存在、跨工艺、时间无效或与证据窗不相交', { source: String(taskCycle.cycle_id) }));
        } else {
          const featureRows = db.prepare(`SELECT field_code,features_json,computed_at
            FROM cycle_features WHERE cycle_id=? ORDER BY field_code`).all(taskCycle.cycle_id) as Array<{
              field_code: string; features_json: string; computed_at: string;
            }>;
          const features: Array<Record<string, unknown>> = [];
          for (const feature of featureRows) {
            try {
              features.push({ field_code: feature.field_code,
                features: parsedJsonEvidence(feature.features_json, `cycle_features:${feature.field_code}`),
                computed_at: feature.computed_at });
            } catch (error) {
              reasons.push(blockedReason('C1_CYCLE_REFERENCE_INVALID', (error as Error).message,
                { field_code: feature.field_code, source: String(taskCycle.cycle_id) }));
            }
          }
          cycleContext = {
            cycle_id: cycle.cycle_id, node_id: cycle.node_id, cycle_type: cycle.cycle_type,
            cycle_no: cycle.cycle_no, started_at: cycle.started_at, ended_at: cycle.ended_at,
            cycle_phase_hours: taskCycle.cycle_phase_hours, features,
          };
        }
      }
    }
  }

  const assessmentRows: Array<Record<string, unknown>> = [];
  if (!hasColumns(db, 'data_quality_assessments', [
    'id','entity_type','entity_id','batch_id','grade','completeness_score','consistency_score',
    'range_score','timing_score','balance_score','overall_score','gate_status','rule_version','assessed_at','assessed_by',
  ])) {
    reasons.push(blockedReason('C1_SCHEMA_INCOMPLETE', 'data_quality_assessments 表不足以冻结质量证据'));
  } else {
    const rows = db.prepare(`SELECT id,entity_type,entity_id,batch_id,grade,completeness_score,
        consistency_score,range_score,timing_score,balance_score,overall_score,gate_status,
        rule_version,assessed_at,assessed_by
      FROM data_quality_assessments WHERE batch_id=? ORDER BY assessed_at,id`)
      .all(authoritative.batch_id) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const assessedAt = instant(row.assessed_at);
      if (assessedAt === null) {
        reasons.push(blockedReason('C1_REFERENCE_INVALID', '批次质量评估时间无效', { source: String(row.id) }));
      } else if (assessedAt >= startMs && assessedAt <= endMs) assessmentRows.push({ ...row });
    }
  }
  assessmentRows.sort((a, b) => compareText(String(a.assessed_at), String(b.assessed_at))
    || compareText(String(a.id), String(b.id)));
  const factQuality = authoritative.facts.map(fact => ({ field_code: fact.field_code, lineage_id: fact.lineage_id,
    quality_grade: fact.quality_grade, quality_code: fact.quality_code, verification_status: fact.verification_status }))
    .sort((a, b) => compareText(a.field_code, b.field_code) || compareText(a.lineage_id, b.lineage_id));
  const dataQuality: Record<string, unknown> = {
    batch_grade: authoritative.batch_data_quality_grade,
    assessments: assessmentRows,
    fact_quality: factQuality,
  };

  // 调用方显式给 [] 表示“本快照不引用模型”；只有完全省略该字段时，才按
  // task+batch+evidence_window 精确发现预测观测对应的模型。这里不做 latest 选择，
  // 所有命中的 registry 都继续走下方资格/工程证据/观测窗口逐条校验。
  const rawModelIds = input.model_registry_ids;
  const modelIds: number[] = [];
  if (rawModelIds === undefined) {
    if (!hasColumns(db,'prediction_observations',PROVENANCE_COLUMNS)) {
      reasons.push(blockedReason('C1_SCHEMA_INCOMPLETE','缺少 v126 实绩采集来源，不能为模型作证'));
    } else if (hasColumns(db, 'prediction_observations', ['model_registry_id', 'task_id', 'batch_id', 'observed_at', 'created_at', 'purpose','actual_value','predicted_value'])) {
      const discovered = db.prepare(`SELECT DISTINCT model_registry_id FROM prediction_observations o
        WHERE ${OBSERVATION_FILTER} ORDER BY model_registry_id`).all(...observationScope(authoritative.task_id,authoritative.batch_id,asOf)) as Array<{ model_registry_id:number }>;
      modelIds.push(...discovered.map(row => Number(row.model_registry_id)));
    }
  } else if (!Array.isArray(rawModelIds) || rawModelIds.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    reasons.push(blockedReason('C1_MODEL_REFERENCE_INVALID', 'model_registry_ids 必须是正整数数组'));
  } else modelIds.push(...[...new Set(rawModelIds)].sort((a, b) => a - b));
  const modelRefs: ValidatedSnapshotModelRefV2[] = [];
  if (modelIds.length > 0) {
    const modelSchema = hasColumns(db, 'ml_model_registry', [
      'id','model_version','process_code','dataset_sha256','evidence_sha256','status',
    ]) && hasColumns(db, 'model_qualifications', [
      'id','model_registry_id','qualification_status','engineering_complete','evidence_complete',
      'training_batch_count','validation_batch_count','training_time_start','training_time_end',
      'validation_time_start','validation_time_end','raw_material_domain_json','operating_domain_json',
      'engineering_tolerance_json','validation_metrics_json','ood_metrics_json','shadow_metrics_json',
      'qualified_by','qualified_at','created_at','updated_at',
    ]) && hasColumns(db, 'prediction_observations', [
      'id','model_registry_id','task_id','batch_id','target_field_code','predicted_value','predicted_lower',
      'predicted_upper','actual_value','actual_unit','actual_lineage_id','observed_at','created_at','purpose',...PROVENANCE_COLUMNS,
    ]);
    if (!modelSchema) reasons.push(blockedReason('C1_SCHEMA_INCOMPLETE', '模型引用所需表或列不完整'));
    else for (const modelId of modelIds) {
      const registry = db.prepare(`SELECT id,model_version,process_code,dataset_sha256,evidence_sha256,status
        FROM ml_model_registry WHERE id=?`).get(modelId) as {
          id: number; model_version: string; process_code: string; dataset_sha256: string; evidence_sha256: string; status: string;
        } | undefined;
      if (!registry || registry.process_code !== authoritative.process_code
        || !['approved','active'].includes(registry.status)
        || !/^[0-9a-f]{64}$/.test(registry.dataset_sha256) || !/^[0-9a-f]{64}$/.test(registry.evidence_sha256)) {
        reasons.push(blockedReason('C1_MODEL_REFERENCE_INVALID',
          '模型不存在、跨工艺、未批准/激活或训练证据哈希非法', { source: String(modelId) }));
        continue;
      }
      const qualifications = db.prepare('SELECT * FROM model_qualifications WHERE model_registry_id=?')
        .all(modelId) as Array<Record<string, unknown>>;
      if (qualifications.length !== 1) {
        reasons.push(blockedReason('C1_MODEL_REFERENCE_INVALID',
          `模型 ${modelId} 的资格行数量为 ${qualifications.length}，必须恰好为 1，拒绝按 latest 猜测`, { source: String(modelId) }));
        continue;
      }
      const qualification = qualifications[0];
      if (!['VALIDATED','QUALIFIED'].includes(String(qualification.qualification_status))
        || Number(qualification.engineering_complete) !== 1) {
        reasons.push(blockedReason('C1_MODEL_REFERENCE_INVALID', '模型资格状态不足以作为生产证据引用', { source: String(modelId) }));
        continue;
      }
      let qualificationEvidence: Record<string, unknown>;
      try {
        qualificationEvidence = {
          id: String(qualification.id), qualification_status: String(qualification.qualification_status),
          engineering_complete: Number(qualification.engineering_complete), evidence_complete: Number(qualification.evidence_complete),
          training_batch_count: qualification.training_batch_count ?? null,
          validation_batch_count: qualification.validation_batch_count ?? null,
          training_time_start: qualification.training_time_start ?? null, training_time_end: qualification.training_time_end ?? null,
          validation_time_start: qualification.validation_time_start ?? null, validation_time_end: qualification.validation_time_end ?? null,
          raw_material_domain: parsedJsonEvidence(qualification.raw_material_domain_json, 'raw_material_domain_json'),
          operating_domain: parsedJsonEvidence(qualification.operating_domain_json, 'operating_domain_json'),
          engineering_tolerance: parsedJsonEvidence(qualification.engineering_tolerance_json, 'engineering_tolerance_json'),
          validation_metrics: parsedJsonEvidence(qualification.validation_metrics_json, 'validation_metrics_json'),
          ood_metrics: parsedJsonEvidence(qualification.ood_metrics_json, 'ood_metrics_json'),
          shadow_metrics: parsedJsonEvidence(qualification.shadow_metrics_json, 'shadow_metrics_json'),
          qualified_by: qualification.qualified_by ?? null, qualified_at: qualification.qualified_at ?? null,
          created_at: qualification.created_at, updated_at: qualification.updated_at,
        };
      } catch (error) {
        reasons.push(blockedReason('C1_MODEL_REFERENCE_INVALID', (error as Error).message, { source: String(modelId) }));
        continue;
      }
      const observations = listSnapshotPredictionObservations(db,modelId,authoritative.task_id,authoritative.batch_id,asOf);
      if (observations.length === 0) {
        reasons.push(blockedReason('C1_MODEL_REFERENCE_INVALID',
          '模型没有与该 task/batch/evidence window 精确关联的预测证据', { source: String(modelId) }));
        continue;
      }
      observations.sort((a, b) => compareText(String(a.id), String(b.id)));
      modelRefs.push({
        model_registry_id: modelId, model_version: registry.model_version,
        dataset_sha256: registry.dataset_sha256, evidence_sha256: registry.evidence_sha256,
        registry_status: registry.status, qualification_status: String(qualification.qualification_status),
        qualification_id: String(qualification.id), qualification_evidence_sha256: contentSha256(qualificationEvidence),
        qualification_engineering_complete: true,
        qualification_evidence_complete: Number(qualification.evidence_complete) === 1,
        task_evidence_ids: observations.map(row => String(row.id)), task_evidence_sha256: contentSha256(observations),
      });
    }
  }

  const rawRunIds = input.reconciliation_run_ids ?? [];
  const runIds: string[] = [];
  if (!Array.isArray(rawRunIds) || rawRunIds.some(id => typeof id !== 'string' || !id.trim())) {
    reasons.push(blockedReason('C1_RECONCILIATION_REFERENCE_INVALID', 'reconciliation_run_ids 必须是非空字符串数组'));
  } else runIds.push(...[...new Set(rawRunIds.map(id => id.trim()))].sort(compareText));
  const reconciliationRefs: ValidatedSnapshotReconciliationRefV2[] = [];
  if (runIds.length > 0) {
    const reconciliationSchema = hasColumns(db, 'reconciliation_runs', [
      'id','model_id','batch_id','status','classification','model_version','model_definition_sha256','window_start','window_end',
    ]) && hasColumns(db, 'reconciliation_models', [
      'id','process_code','version','contract_version','definition_sha256','status',
    ]);
    if (!reconciliationSchema) reasons.push(blockedReason('C1_SCHEMA_INCOMPLETE', '衡算引用所需表或列不完整'));
    else for (const runId of runIds) {
      const row = db.prepare(`SELECT run.id AS run_id,run.model_id,run.batch_id,run.status AS run_status,
          run.classification,run.model_version,run.model_definition_sha256,run.window_start,run.window_end,
          model.process_code,model.version AS current_model_version,model.contract_version,
          model.definition_sha256 AS current_definition_sha256,model.status AS model_status
        FROM reconciliation_runs run JOIN reconciliation_models model ON model.id=run.model_id
        WHERE run.id=?`).get(runId) as {
          run_id: string; model_id: string; batch_id: string; run_status: string; classification: string | null;
          model_version: number | null; model_definition_sha256: string | null; window_start: string | null; window_end: string | null;
          process_code: string; current_model_version: number; contract_version: number;
          current_definition_sha256: string | null; model_status: string;
        } | undefined;
      const runStart = instant(row?.window_start); const runEnd = instant(row?.window_end);
      if (!row || row.batch_id !== authoritative.batch_id || row.process_code !== authoritative.process_code
        || row.contract_version !== 2 || !['active','inactive'].includes(row.model_status)
        || !row.run_status || row.model_version !== row.current_model_version
        || !row.model_definition_sha256 || !/^[0-9a-f]{64}$/.test(row.model_definition_sha256)
        || row.model_definition_sha256 !== row.current_definition_sha256
        || runStart === null || runEnd === null || runStart >= runEnd || runStart < startMs || runEnd > endMs) {
        reasons.push(blockedReason('C1_RECONCILIATION_REFERENCE_INVALID',
          '衡算 run 不存在、跨批次/工艺、模型/哈希/状态不一致或窗口不属于证据窗', { source: runId }));
        continue;
      }
      reconciliationRefs.push({
        run_id: row.run_id, model_id: row.model_id, model_version: row.model_version,
        model_definition_sha256: row.model_definition_sha256, classification: row.classification,
        window_start: row.window_start, window_end: row.window_end,
        run_status: row.run_status, model_status: row.model_status,
      });
    }
  }

  let consumerRefs: Record<string, unknown> = {};
  try { consumerRefs = jsonSafeConsumerRefs(input.consumer_refs ?? {}); }
  catch (error) {
    reasons.push(blockedReason('C1_REFERENCE_INVALID', (error as Error).message, { source: 'consumer_refs' }));
  }

  if (reasons.length > 0) return { ok: false, status: 'BLOCKED', reasons };
  modelRefs.sort((a, b) => a.model_registry_id - b.model_registry_id);
  reconciliationRefs.sort((a, b) => compareText(a.run_id, b.run_id));
  return { ok: true, refs: {
    recommendation_id: recommendationId,
    events,
    cycle_context: cycleContext,
    data_quality: stableSnapshotValue(dataQuality) as Record<string, unknown>,
    model_refs: modelRefs,
    reconciliation_refs: reconciliationRefs,
    consumer_refs: consumerRefs,
  } };
}

/**
 * 只组装已经由 DB helper 校验过的事实/引用；不读取“最新”记录，也不生成 id/时间/状态。
 * 六个集合数组均在这里固定排序，从而调用方输入顺序不影响 canonical hash。
 */
export function buildCanonicalSnapshotContentV2(
  authoritative: AuthoritativeSnapshotFactsV2,
  anchors: ValidatedSnapshotAnchorsV2,
  refs: ValidatedSnapshotReferencesV2,
): ProductionEvidenceSnapshotContentV2 {
  const facts = authoritative.facts.map(fact => ({ ...fact }))
    .sort((a, b) => compareText(a.field_code, b.field_code) || compareText(a.lineage_id, b.lineage_id));
  const lineageIds = [...new Set(authoritative.lineage_ids)].sort(compareText);
  const events = refs.events.map(event => ({ ...event })).sort((a, b) =>
    compareText(a.start, b.start) || compareText(a.event_id, b.event_id));
  const modelRefs = refs.model_refs.map(model => ({ ...model })).sort((a, b) =>
    a.model_registry_id - b.model_registry_id || compareText(a.model_version, b.model_version));
  const reconciliationRefs = refs.reconciliation_refs.map(run => ({ ...run })).sort((a, b) =>
    compareText(a.run_id, b.run_id));
  return {
    contract: PRODUCTION_EVIDENCE_SNAPSHOT_CONTRACT,
    process_code: authoritative.process_code,
    production_batch_id: authoritative.batch_id,
    task_id: authoritative.task_id,
    recommendation_id: refs.recommendation_id,
    evidence_window: { ...authoritative.evidence_window },
    anchors: {
      graph: { ...anchors.graph },
      field_semantics: { ...anchors.field_semantics },
      units: { ...anchors.units },
      constraints: { ...anchors.constraints },
    },
    lineage_ids: lineageIds,
    facts,
    events,
    cycle_context: refs.cycle_context === null
      ? null : stableSnapshotValue(refs.cycle_context) as Record<string, unknown>,
    data_quality: stableSnapshotValue(refs.data_quality) as Record<string, unknown>,
    model_refs: modelRefs,
    reconciliation_refs: reconciliationRefs,
    consumer_refs: stableSnapshotValue(refs.consumer_refs) as Record<string, unknown>,
  };
}

/** v2 内容身份明确排除发布行身份、墙钟时间和生命周期；这些字段只能留在表列/审计。 */
export function hashCanonicalSnapshotContentV2(content: ProductionEvidenceSnapshotContentV2): string {
  const record = content as unknown as Record<string, unknown>;
  for (const forbidden of ['id','created_at','published_at','status','snapshot_status']) {
    if (Object.prototype.hasOwnProperty.call(record, forbidden)) {
      throw new Error(`C1_HASH_VOLATILE_FIELD:${forbidden}`);
    }
  }
  return productionEvidenceSnapshotSha256(content);
}

function positiveInt(value: unknown, label: string): number {
  const raw = String(value).trim();
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${label} 必须是正整数`);
  const n = parseInt(raw, 10);
  if (!Number.isSafeInteger(n)) throw new Error(`${label} 必须是安全整数`);
  return n;
}

/** N1 联判主服务：归一化 → evaluate → 落快照（六列索引投影 + evidence_json 七维全量事实源）。 */
export class ProductionEvidenceGateService {
  /** 纯判定（不落库），供预建议阶段或单测使用。 */
  assess(raw: RawSevenDims): EvidenceVerdict {
    return evaluate(normalizeDims(raw));
  }

  /** C1：权威生产证据快照 v2 的唯一发布入口。REJECTED 尝试不产生任何持久化副作用。 */
  createV2(input: CreateEvidenceSnapshotV2Input): CreateEvidenceSnapshotV2Result {
    const db = getDatabase();
    // V6.8 S4-2b（S4-2a 复核移交②）：放大推演任务的值是起始规模基准值，不是目标装置的生产事实——
    // 它不绑生产批次，结构上本来就发不出权威快照；这里在源头硬拒，使「按快照取样」的训练准入 / 候选准入 /
    // 决策凭证 / 治理各处永远看不到由放大任务产生的快照（唯一判据见 shared/scaleup-deduction-exclusion）。
    if (isScaleupDeductionTask(db, Number(input.task_id))) {
      throw Object.assign(new Error('放大推演任务的数值是起始规模的基准值，不是目标装置的生产事实，不能发布生产证据快照'), { errorCode: 'SCALEUP_DEDUCTION_NO_EVIDENCE_SNAPSHOT' });
    }
    const batchId = typeof input.batch_id === 'string' ? input.batch_id.trim() : '';
    const actorName = typeof input.actor_name === 'string' ? input.actor_name.trim() : '';
    // 权限先于任何事实读取/哈希/幂等探测，避免无权调用者借错误差异枚举快照。
    governanceService.assertResourceAccess(
      { userId: input.actor_user_id, name: actorName, role: input.actor_role },
      { action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: batchId },
    );

    type ExistingV2Row = {
      id: string; task_id: number; batch_id: string; process_code: string; snapshot_sha256: string;
      snapshot_status: string; artifact_uid: string | null; supersedes_snapshot_id: string | null;
      superseded_by_snapshot_id: string | null; evidence_json: string; created_at: string;
    };
    const requestedSupersedes = typeof input.supersedes_snapshot_id === 'string' && input.supersedes_snapshot_id.trim()
      ? input.supersedes_snapshot_id.trim() : null;
    let attemptedContent: ProductionEvidenceSnapshotContentV2 | null = null;
    let attemptedHash: string | null = null;
    let attemptedScope: string | null = null;

    const blocked = (reason: EvidenceSnapshotBlockedReasonV2): EvidenceSnapshotBuildRejectedV2 =>
      ({ status: 'REJECTED', persisted: false, reasons: [reason] });
    const readExisting = (
      row: ExistingV2Row,
      content: ProductionEvidenceSnapshotContentV2,
      hash: string,
      scope: string,
    ): CreateEvidenceSnapshotV2Result => {
      if (row.supersedes_snapshot_id !== requestedSupersedes) {
        return blocked(blockedReason('C1_IDEMPOTENCY_CONFLICT',
          '相同内容哈希已存在，但 supersedes_snapshot_id 与首次发布不一致', { source: row.id }));
      }
      let stored: ProductionEvidenceSnapshotContentV2;
      try { stored = JSON.parse(row.evidence_json) as ProductionEvidenceSnapshotContentV2; }
      catch {
        return blocked(blockedReason('C1_IDEMPOTENCY_CONFLICT', '既有快照 evidence_json 已损坏，拒绝幂等复用', { source: row.id }));
      }
      const expectedUid = artifactUid('EVIDENCE_SNAPSHOT', scope, hash);
      let contentMatches = false;
      try {
        contentMatches = hashCanonicalSnapshotContentV2(stored) === hash
          && canonicalJson(stored) === canonicalJson(content);
      } catch { contentMatches = false; }
      const artifact = row.artifact_uid ? artifactVersionService.get(row.artifact_uid, db) : null;
      if (!contentMatches || row.snapshot_sha256 !== hash || row.artifact_uid !== expectedUid
        || !artifact || artifact.kind !== 'EVIDENCE_SNAPSHOT' || artifact.scope_key !== scope
        || artifact.content_sha256 !== hash || artifact.business_ref !== `production_evidence_snapshots:${row.id}`) {
        return blocked(blockedReason('C1_IDEMPOTENCY_CONFLICT',
          '既有快照的 canonical 内容、摘要、业务身份或 EVIDENCE_SNAPSHOT 工件不自洽', { source: row.id }));
      }
      if (!['VALID','STALE','REVOKED'].includes(row.snapshot_status)) {
        return blocked(blockedReason('C1_IDEMPOTENCY_CONFLICT', '既有 v2 快照生命周期非法', { source: row.id }));
      }
      const lifecycleMatches = artifact.status === 'ACTIVE'
        ? row.snapshot_status === 'VALID'
        : artifact.status === 'STALE'
          ? row.snapshot_status === 'STALE'
          : artifact.status === 'REVOKED'
            ? row.snapshot_status === 'REVOKED'
            : artifact.status === 'SUPERSEDED'
              && row.superseded_by_snapshot_id != null
              && (row.snapshot_status === 'VALID' || row.snapshot_status === 'STALE');
      if (!lifecycleMatches) {
        return blocked(blockedReason('C1_IDEMPOTENCY_CONFLICT',
          '既有 v2 快照与 EVIDENCE_SNAPSHOT 工件生命周期不一致', { source: row.id }));
      }
      return {
        status: row.snapshot_status as EvidenceSnapshotBuildPersistedV2['status'], persisted: true,
        id: row.id, artifact_uid: expectedUid, snapshot_sha256: hash,
        supersedes_snapshot_id: row.supersedes_snapshot_id,
        superseded_by_snapshot_id: row.superseded_by_snapshot_id,
        created_at: row.created_at,
      };
    };

    const tx = db.transaction((): CreateEvidenceSnapshotV2Result => {
      const facts = collectAuthoritativeSnapshotFactsV2(db, input);
      if (!facts.ok) return { status: 'REJECTED', persisted: false, reasons: facts.reasons };
      const anchorResult = validateExplicitAnchorsV2(db, facts.value.process_code, input.artifact_uids);
      if (!anchorResult.ok) return { status: 'REJECTED', persisted: false, reasons: anchorResult.reasons };
      const referenceResult = collectValidatedSnapshotReferencesV2(db, input, facts.value);
      if (!referenceResult.ok) return { status: 'REJECTED', persisted: false, reasons: referenceResult.reasons };

      const derivation = deriveSnapshotEvidenceV2(db, facts.value, referenceResult.refs);
      const content = buildCanonicalSnapshotContentV2(facts.value, anchorResult.anchors, {
        ...referenceResult.refs,
        // N1 只能消费主进程从权威表派生出的结果；把证据行放入 canonical content，
        // 使读回、哈希与审计都能复核“为什么是这个七维状态”。
        consumer_refs: { ...referenceResult.refs.consumer_refs, evidence_gate: derivation.trace },
      });
      const snapshotSha = hashCanonicalSnapshotContentV2(content);
      const scope = `${facts.value.process_code}:batch:${facts.value.batch_id}:task:${facts.value.task_id}`
        + (referenceResult.refs.recommendation_id == null ? '' : `:recommendation:${referenceResult.refs.recommendation_id}`);
      attemptedContent = content; attemptedHash = snapshotSha; attemptedScope = scope;

      const existing = db.prepare(`SELECT id,task_id,batch_id,process_code,snapshot_sha256,snapshot_status,
          artifact_uid,supersedes_snapshot_id,superseded_by_snapshot_id,evidence_json,created_at
        FROM production_evidence_snapshots
        WHERE snapshot_contract_version=2 AND process_code=? AND snapshot_sha256=?`)
        .get(facts.value.process_code, snapshotSha) as ExistingV2Row | undefined;
      if (existing) return readExisting(existing, content, snapshotSha, scope);

      const prior = db.prepare(`SELECT id,task_id,batch_id,process_code,snapshot_sha256,snapshot_status,
          artifact_uid,supersedes_snapshot_id,superseded_by_snapshot_id,evidence_json,created_at
        FROM production_evidence_snapshots
        WHERE snapshot_contract_version=2 AND process_code=? AND task_id=? AND batch_id=? AND recommendation_id IS ?
        ORDER BY created_at,id`).all(facts.value.process_code, facts.value.task_id, facts.value.batch_id, referenceResult.refs.recommendation_id) as ExistingV2Row[];
      let predecessor: ExistingV2Row | null = null;
      if (prior.length > 0 && !requestedSupersedes) {
        return blocked(blockedReason('C1_SUPERSEDES_REQUIRED',
          '同 task+batch 已有不同内容的 v2 快照；新内容必须显式 supersedes 当前前任'));
      }
      if (requestedSupersedes) {
        predecessor = prior.find(row => row.id === requestedSupersedes) ?? null;
        const heads = prior.filter(row => row.superseded_by_snapshot_id == null);
        const predecessorArtifact = predecessor?.artifact_uid ? artifactVersionService.get(predecessor.artifact_uid, db) : null;
        if (!predecessor || predecessor.process_code !== facts.value.process_code
          || predecessor.task_id !== facts.value.task_id || predecessor.batch_id !== facts.value.batch_id
          || predecessor.snapshot_status === 'REVOKED' || predecessor.superseded_by_snapshot_id != null
          || heads.length !== 1 || heads[0].id !== predecessor.id
          || !predecessorArtifact || predecessorArtifact.kind !== 'EVIDENCE_SNAPSHOT'
          || predecessorArtifact.scope_key !== scope || predecessorArtifact.status === 'REVOKED') {
          return blocked(blockedReason('C1_SUPERSEDES_INVALID',
            '显式前任不存在、跨 process/task/batch、已撤销、已被替代或不是唯一当前链头',
            { source: requestedSupersedes }));
        }
      }
      if (prior.length === 0 && requestedSupersedes) {
        return blocked(blockedReason('C1_SUPERSEDES_INVALID', '首份 v2 快照不得声明不存在的前任', { source: requestedSupersedes }));
      }

      const id = randomUUID();
      const now = new Date().toISOString();
      const artifactUidValue = artifactVersionService.register({
        kind: 'EVIDENCE_SNAPSHOT', scopeKey: scope, content,
        businessRef: `production_evidence_snapshots:${id}`, createdBy: actorName,
        upstream: [
          anchorResult.anchors.graph.artifact_uid,
          anchorResult.anchors.field_semantics.artifact_uid,
          anchorResult.anchors.units.artifact_uid,
          anchorResult.anchors.constraints.artifact_uid,
        ],
        requireActiveUpstream: true,
      }, db);
      const expectedArtifactUid = artifactUid('EVIDENCE_SNAPSHOT', scope, snapshotSha);
      if (artifactUidValue !== expectedArtifactUid) throw new Error('C1_EVIDENCE_ARTIFACT_IDENTITY_MISMATCH');
      const dims = derivation.dims;
      const blockedProjection = projectBlockedReasonsV2(derivation.verdict.reasons);
      db.prepare(`INSERT INTO production_evidence_snapshots (
          id,task_id,recommendation_id,batch_id,evidence_status,data_grade,model_status,ood_status,
          rule_status,safety_status,economic_status,evidence_json,created_at,derivation_source,
          derived_model_registry_id,snapshot_contract_version,process_code,evidence_window_start,
          evidence_window_end,evidence_timezone,graph_snapshot_id,graph_artifact_uid,graph_sha256,
          semantic_artifact_uid,semantic_schema_sha256,unit_artifact_uid,unit_set_sha256,
          constraint_artifact_uid,constraint_set_sha256,snapshot_sha256,snapshot_status,
          blocked_reason_code,blocked_dims,artifact_uid,
          supersedes_snapshot_id,superseded_by_snapshot_id,published_at,invalidated_at,invalidation_reason
        ) VALUES (
          @id,@task_id,@recommendation_id,@batch_id,@evidence_status,@data_grade,@model_status,@ood_status,
          @rule_status,@safety_status,@economic_status,@evidence_json,@created_at,'SERVER_DB_FACTS',
          @derived_model_registry_id,2,@process_code,@window_start,@window_end,@timezone,NULL,
          @graph_uid,@graph_sha,@semantic_uid,@semantic_sha,@unit_uid,@unit_sha,@constraint_uid,
          @constraint_sha,@snapshot_sha,'VALID',@blocked_reason_code,@blocked_dims,@artifact_uid,
          @supersedes_id,NULL,@published_at,NULL,NULL
        )`).run({
          id, task_id: facts.value.task_id, recommendation_id: referenceResult.refs.recommendation_id,
          batch_id: facts.value.batch_id, evidence_status: derivation.verdict.status,
          data_grade: dims.dataGrade, model_status: dims.modelStatus, ood_status: dims.ood,
          rule_status: dims.ruleVerdict, safety_status: dims.safety, economic_status: dims.economic,
          evidence_json: canonicalJson(content), created_at: now,
          derived_model_registry_id: referenceResult.refs.model_refs.length === 1
            ? referenceResult.refs.model_refs[0].model_registry_id : null,
          process_code: facts.value.process_code, window_start: facts.value.evidence_window.start,
          window_end: facts.value.evidence_window.end, timezone: facts.value.evidence_window.timezone,
          graph_uid: anchorResult.anchors.graph.artifact_uid, graph_sha: anchorResult.anchors.graph.sha256,
          semantic_uid: anchorResult.anchors.field_semantics.artifact_uid,
          semantic_sha: anchorResult.anchors.field_semantics.sha256,
          unit_uid: anchorResult.anchors.units.artifact_uid, unit_sha: anchorResult.anchors.units.sha256,
          constraint_uid: anchorResult.anchors.constraints.artifact_uid,
          constraint_sha: anchorResult.anchors.constraints.sha256,
          snapshot_sha: snapshotSha, blocked_reason_code: blockedProjection.blocked_reason_code,
          blocked_dims: blockedProjection.blocked_dims, artifact_uid: artifactUidValue,
          supersedes_id: requestedSupersedes, published_at: now,
        });
      if (predecessor) {
        const linked = db.prepare(`UPDATE production_evidence_snapshots SET superseded_by_snapshot_id=?
          WHERE id=? AND superseded_by_snapshot_id IS NULL AND snapshot_status<>'REVOKED'`)
          .run(id, predecessor.id);
        if (linked.changes !== 1) throw new Error('C1_SUPERSEDE_CHAIN_RACE');
      }
      // INSTANCE scope 使用稳定 process+batch+task 串；因此替代只触及同一条快照链，且
      // SUPERSEDED 按 G3 契约不传播到下游。
      artifactVersionService.supersedeOlder('EVIDENCE_SNAPSHOT', scope, artifactUidValue, db);
      auditRepository.writeAuditLog({
        action_code: 'PRODUCTION_EVIDENCE_SNAPSHOT_V2_PUBLISHED',
        action_target_type: 'production_evidence_snapshot', action_target_uuid: id,
        operator_name: actorName,
        detail_json: canonicalJson({ task_id: facts.value.task_id, batch_id: facts.value.batch_id,
          process_code: facts.value.process_code, snapshot_sha256: snapshotSha,
          artifact_uid: artifactUidValue, supersedes_snapshot_id: requestedSupersedes,
          upstream_artifact_uids: [
            anchorResult.anchors.graph.artifact_uid, anchorResult.anchors.field_semantics.artifact_uid,
            anchorResult.anchors.units.artifact_uid, anchorResult.anchors.constraints.artifact_uid,
          ].sort(compareText) }),
      });
      return {
        status: 'VALID', persisted: true, id, artifact_uid: artifactUidValue,
        snapshot_sha256: snapshotSha, supersedes_snapshot_id: requestedSupersedes,
        superseded_by_snapshot_id: null, created_at: now,
      };
    });

    try { return tx(); }
    catch (error) {
      const code = String((error as { code?: unknown }).code ?? '');
      if (code.startsWith('SQLITE_CONSTRAINT') && attemptedContent && attemptedHash && attemptedScope) {
        const row = db.prepare(`SELECT id,task_id,batch_id,process_code,snapshot_sha256,snapshot_status,
            artifact_uid,supersedes_snapshot_id,superseded_by_snapshot_id,evidence_json,created_at
          FROM production_evidence_snapshots
          WHERE snapshot_contract_version=2 AND process_code=? AND snapshot_sha256=?`)
          .get((attemptedContent as ProductionEvidenceSnapshotContentV2).process_code, attemptedHash) as ExistingV2Row | undefined;
        if (row) return readExisting(row, attemptedContent, attemptedHash, attemptedScope);
      }
      throw error;
    }
  }

  /** 归一化 → evaluate → 落 production_evidence_snapshots（不改 DDL）。 */
  snapshot(input: EvidenceSnapshotInput): EvidenceSnapshotResult {
    const taskId = positiveInt(input.task_id, 'task_id');
    const recommendationId = input.recommendation_id == null ? null : positiveInt(input.recommendation_id, 'recommendation_id');
    const batchId = typeof input.batch_id === 'string' && input.batch_id.trim() ? input.batch_id.trim() : null;

    const db = getDatabase();
    const task = db.prepare(`SELECT task.id,task.production_batch_id,task.process_code,batch.data_quality_grade
      FROM analysis_tasks task LEFT JOIN production_batches batch ON batch.id=task.production_batch_id
      WHERE task.id=?`).get(taskId) as {
        id: number; production_batch_id: string | null; process_code: string | null; data_quality_grade: string | null;
      } | undefined;
    if (!task) throw new Error('分析任务不存在');
    if (isScaleupDeductionTask(db, taskId)) {
      throw Object.assign(new Error('放大推演任务的数值是起始规模的基准值，不是目标装置的生产事实，不能发布生产证据快照'), { errorCode: 'SCALEUP_DEDUCTION_NO_EVIDENCE_SNAPSHOT' });
    }
    if (recommendationId != null) {
      const recommendation = db.prepare('SELECT task_id FROM recommendations WHERE id=?').get(recommendationId) as { task_id: number } | undefined;
      if (!recommendation) throw new Error('建议不存在');
      if (Number(recommendation.task_id) !== taskId) throw new Error('建议必须属于快照任务');
    }
    if (batchId != null && task.production_batch_id !== batchId) throw new Error('批次必须等于任务绑定的生产批次');
    if (!task.production_batch_id) throw new Error('正式生产证据快照必须绑定生产批次');
    const resolvedBatchId = task.production_batch_id;
    governanceService.assertResourceAccess(
      { userId: input.actor_user_id, name: input.actor_name, role: input.actor_role },
      { action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: task.production_batch_id },
    );

    const selectedModelId = Number(input.refs?.model_registry_id);
    const authoritativeModel = Number.isSafeInteger(selectedModelId) && selectedModelId > 0
      ? db.prepare(`SELECT qualification.qualification_status,qualification.validation_metrics_json,registry.process_code
          FROM ml_model_registry registry LEFT JOIN model_qualifications qualification
            ON qualification.id=(SELECT q.id FROM model_qualifications q WHERE q.model_registry_id=registry.id
              ORDER BY q.updated_at DESC,q.rowid DESC LIMIT 1)
          WHERE registry.id=?`).get(selectedModelId) as {
            qualification_status: string | null; validation_metrics_json: string | null; process_code: string;
          } | undefined
      : undefined;
    const modelRefValue = input.refs?.model_registry_id;
    const hasModelReference = modelRefValue !== undefined && modelRefValue !== null && modelRefValue !== '';
    const modelStatus = !hasModelReference ? 'NOT_USED'
      : authoritativeModel && authoritativeModel.process_code === task.process_code
        ? normModelStatus(authoritativeModel.qualification_status) : null;
    let missingEvidence: string[] | undefined;
    try {
      const metrics = authoritativeModel?.validation_metrics_json ? JSON.parse(authoritativeModel.validation_metrics_json) as Record<string, { passed?: boolean }> : {};
      missingEvidence = Object.entries(metrics).filter(([, value]) => value?.passed !== true).map(([key]) => `${key} 门未通过或缺少服务端证据`);
    } catch { missingEvidence = ['模型资格证据不可解析']; }
    const dims = normalizeDims({
      dataGrade: task.data_quality_grade,
      modelStatus,
      // G4 只接管已有权威表。其余维度在 C1 快照 v2 落地前无可验证 DB 来源，必须缺证降级，
      // 不接受 renderer 的“全绿”自报。
      ood: null,
      ruleVerdict: 'unverifiable',
      ruleBlocked: false,
      physicsCheckPassed: null,
      safety: 'NO_LIMIT_DEFINED',
      mv: 'NON_MV',
      economic: 'DECLARED_MISSING',
      hierarchicalDivergence: false,
      missingEvidence: !hasModelReference ? ['本次没有引用历史模型资格记录'] : missingEvidence,
    });
    const verdict = evaluate(dims);
    const id = randomUUID();
    const now = new Date().toISOString();
    const evidenceJson = {
      gate_version: EVIDENCE_GATE_VERSION, status: verdict.status, dims,
      reasons: verdict.reasons, conditions: verdict.conditions, experimental: verdict.experimental,
      refs: input.refs && typeof input.refs === 'object' ? input.refs : {},
      derivation: { source: 'SERVER_DB_FACTS', batch_id: task.production_batch_id,
        model_registry_id: authoritativeModel ? selectedModelId : null },
    };

    db.transaction(() => {
      db.prepare(`INSERT INTO production_evidence_snapshots
        (id, task_id, recommendation_id, batch_id, evidence_status, data_grade, model_status, ood_status,
         rule_status, safety_status, economic_status, evidence_json, created_at,derivation_source,derived_model_registry_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, taskId, recommendationId, resolvedBatchId, verdict.status,
        dims.dataGrade, dims.modelStatus, dims.ood, // §0-2：ood 列存大写 L1 枚举（或 null）
        dims.ruleVerdict, dims.safety, dims.economic,
        JSON.stringify(evidenceJson), now, 'SERVER_DB_FACTS', authoritativeModel ? selectedModelId : null,
      );
      auditRepository.writeAuditLog({ action_code: 'PRODUCTION_EVIDENCE_SNAPSHOT_CREATED', action_target_type: 'production_evidence_snapshot',
        action_target_uuid: id, operator_name: input.actor_name,
        detail_json: JSON.stringify({ task_id: taskId, recommendation_id: recommendationId, status: verdict.status, derivation_source: 'SERVER_DB_FACTS' }) });
    })();

    return {
      ...verdict,
      id,
      task_id: taskId,
      recommendation_id: recommendationId,
      batch_id: resolvedBatchId,
      data_grade: dims.dataGrade,
      model_status: dims.modelStatus,
      ood_status: dims.ood,
      rule_status: dims.ruleVerdict,
      safety_status: dims.safety,
      economic_status: dims.economic,
      created_at: now,
    };
  }

  /** 读回单条快照（evidence_json 解析后返回）。 */
  get(id: string): Record<string, unknown> | null {
    const key = typeof id === 'string' ? id.trim() : '';
    if (!key) throw new Error('id 不能为空');
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM production_evidence_snapshots WHERE id=?').get(key) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      ...row,
      evidence: typeof row.evidence_json === 'string' ? JSON.parse(row.evidence_json) : null,
    };
  }

  /** 按任务列出快照（新到旧，索引 idx_production_evidence_task）。 */
  listByTask(taskId: number, limit = 50): Array<Record<string, unknown>> {
    const id = positiveInt(taskId, 'task_id');
    const cap = Number.isSafeInteger(limit) && limit > 0 && limit <= 500 ? limit : 50;
    const db = getDatabase();
    return db.prepare('SELECT id, task_id, recommendation_id, batch_id, evidence_status, data_grade, model_status, ood_status, rule_status, safety_status, economic_status, snapshot_contract_version, snapshot_status, snapshot_sha256, invalidated_at, invalidation_reason, created_at FROM production_evidence_snapshots WHERE task_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(id, cap) as Array<Record<string, unknown>>;
  }
}

export const productionEvidenceGateService = new ProductionEvidenceGateService();
