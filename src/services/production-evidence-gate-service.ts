import { randomUUID } from 'crypto';
import { getDatabase } from '../main/database';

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
 *   - 经济维永远不触发 Blocked，仅在 Qualified↔Conditional 之间调级（Rule #15）。
 */

export const EVIDENCE_GATE_VERSION = 'N1-v1';

export type EvidenceStatus = 'QUALIFIED' | 'CONDITIONAL' | 'EXPERIMENTAL' | 'BLOCKED';

export type DataGrade = 'A' | 'B' | 'C' | 'D';
export type ModelStatus = 'DEVELOPMENT' | 'VALIDATED' | 'QUALIFIED' | 'SUSPENDED' | 'RETIRED';
export type OodStatus = 'IN_DOMAIN' | 'NEAR_BOUNDARY' | 'OUT_OF_DOMAIN';
export type RuleVerdict = 'corroborated' | 'magnitude_doubt' | 'contradicted' | 'unverifiable';
export type SafetyStatus = 'WITHIN' | 'EXCEEDED' | 'NO_LIMIT_DEFINED';
export type MvStatus = 'MV_ACTIONABLE' | 'NON_MV';
export type EconomicStatus = 'ACTUAL_COMPLETE' | 'ESTIMATED' | 'SCENARIO' | 'DECLARED_MISSING';

/** 归一化后的七维事实（evaluate 的纯输入）。null = 缺证。 */
export interface SevenDims {
  /** ① 数据等级；null = 无评估（fail-closed 视同 D）。 */
  dataGrade: DataGrade | null;
  /** ② 模型资格；null = 无资格记录（视同 DEVELOPMENT）。 */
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
export function evaluate(dims: SevenDims): EvidenceVerdict {
  const reasons: BlockedReason[] = [];

  // —— Blocked 短路（fail-closed；全部收集以便清单化，但状态一旦 Blocked 即定）——
  if (dims.dataGrade === 'D' || dims.dataGrade == null)
    reasons.push(mk('DATA', 'DATA_GRADE_D', '数据等级 D 或缺评估，任何结论无锚', '补采/清洗使该批数据达 C 级以上'));
  if (!(dims.modelStatus === 'VALIDATED' || dims.modelStatus === 'QUALIFIED'))
    reasons.push(mk('MODEL', 'MODEL_NOT_VALIDATED', '模型工程验证未完成或已吊销/退役',
      dims.missingEvidence && dims.missingEvidence.length > 0 ? dims.missingEvidence : '完成六门工程验证后重新评估模型资格'));
  if (dims.ood === 'OUT_OF_DOMAIN')
    reasons.push(mk('OOD', 'OOD_OUT', '当前工况超应用域，模型不背书', '线下 DOE/小试扩域后重训，或专家复核'));
  if (dims.ruleVerdict === 'contradicted' || dims.ruleBlocked || dims.physicsCheckPassed === false)
    reasons.push(mk('RULE', 'RULE_CONTRADICTED', '建议与机理/硬规则冲突', '复核规则或放弃该动作'));
  if (dims.safety === 'EXCEEDED')
    reasons.push(mk('SAFETY', 'SAFETY_EXCEEDED', '越绝对极值或越 max_step_change', '缩小步长至安全区间内'));
  if (dims.mv !== 'MV_ACTIONABLE')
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
  return v === 'DEVELOPMENT' || v === 'VALIDATED' || v === 'QUALIFIED' || v === 'SUSPENDED' || v === 'RETIRED'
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

  /** 归一化 → evaluate → 落 production_evidence_snapshots（不改 DDL）。 */
  snapshot(input: EvidenceSnapshotInput): EvidenceSnapshotResult {
    const taskId = positiveInt(input.task_id, 'task_id');
    const recommendationId = input.recommendation_id == null ? null : positiveInt(input.recommendation_id, 'recommendation_id');
    const batchId = typeof input.batch_id === 'string' && input.batch_id.trim() ? input.batch_id.trim() : null;

    const dims = normalizeDims(input.dims);
    const verdict = evaluate(dims);
    const id = randomUUID();
    const now = new Date().toISOString();

    const evidenceJson = {
      gate_version: EVIDENCE_GATE_VERSION,
      status: verdict.status,
      // 七维全量事实源（含无专列的 MV 维）——读取端以此为准，六列仅供索引/聚合。
      dims,
      reasons: verdict.reasons,
      conditions: verdict.conditions,
      experimental: verdict.experimental,
      refs: input.refs && typeof input.refs === 'object' ? input.refs : {},
    };

    const db = getDatabase();
    db.transaction(() => {
      const task = db.prepare(
        'SELECT id, production_batch_id FROM analysis_tasks WHERE id=?'
      ).get(taskId) as { id: number; production_batch_id: string | null } | undefined;
      if (!task) throw new Error('分析任务不存在');
      if (recommendationId != null) {
        const recommendation = db.prepare(
          'SELECT task_id FROM recommendations WHERE id=?'
        ).get(recommendationId) as { task_id: number } | undefined;
        if (!recommendation) throw new Error('建议不存在');
        if (Number(recommendation.task_id) !== taskId) throw new Error('建议必须属于快照任务');
      }
      if (batchId != null && task.production_batch_id !== batchId) {
        throw new Error('批次必须等于任务绑定的生产批次');
      }
      db.prepare(`INSERT INTO production_evidence_snapshots
        (id, task_id, recommendation_id, batch_id, evidence_status, data_grade, model_status, ood_status,
         rule_status, safety_status, economic_status, evidence_json, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, taskId, recommendationId, batchId, verdict.status,
        dims.dataGrade, dims.modelStatus, dims.ood, // §0-2：ood 列存大写 L1 枚举（或 null）
        dims.ruleVerdict, dims.safety, dims.economic,
        JSON.stringify(evidenceJson), now,
      );
    })();

    return {
      ...verdict,
      id,
      task_id: taskId,
      recommendation_id: recommendationId,
      batch_id: batchId,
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
    return db.prepare('SELECT id, task_id, recommendation_id, batch_id, evidence_status, data_grade, model_status, ood_status, rule_status, safety_status, economic_status, created_at FROM production_evidence_snapshots WHERE task_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(id, cap) as Array<Record<string, unknown>>;
  }
}

export const productionEvidenceGateService = new ProductionEvidenceGateService();
