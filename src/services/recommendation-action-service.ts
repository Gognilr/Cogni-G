import Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import {
  ACTION_DIRECTIONS,
  recommendationActionPackageSha256,
  type ActionPackageCondition,
  type ActionPackageDirection,
  type ActionPackageStep,
  type RecommendationActionPackage,
  type RecommendationActionPackageRecord,
} from '../shared/contracts/recommendation-action';
import { auditRepository } from '../repositories/audit-repository';

export class RecommendationActionError extends Error {
  constructor(public readonly errorCode: string, message: string) {
    super(message);
    this.name = 'RecommendationActionError';
  }
}

export interface BuildRecommendationActionInput {
  recommendation_id: number;
  target_value?: number | null;
  target_min?: number | null;
  target_max?: number | null;
  unit?: string | null;
  direction?: ActionPackageDirection;
  step_limit?: number | null;
  max_rate?: number | null;
  steps: Array<Partial<ActionPackageStep>>;
  observation: { duration_minutes: number; monitor_field_codes: string[] };
  stop_conditions: ActionPackageCondition[];
  rollback_conditions: ActionPackageCondition[];
  prerequisites: { interlocks: string[]; permits: string[] };
  owner: { user_id?: number | null; name: string; role?: string | null };
  approval_evidence: {
    decision_id: string;
    evidence_snapshot_id?: string | null;
    proof_receipt_id?: string | null;
  };
}

interface RecommendationRow {
  id: number;
  task_id: number;
  action_target_type: string;
  action_target_code: string;
  action_target_name: string;
  action_direction: string;
  suggested_range_min: number | null;
  suggested_range_max: number | null;
  unit: string | null;
  expert_decision_status: string;
  action_package_json: string | null;
  action_package_sha256: string | null;
  process_code: string | null;
}

export interface CurrentValue {
  value: number;
  unit: string | null;
  /** 权威当前值取自的任务事实表，供 R34 建议侧留痕/复算引用（不新造第二套取值口径）。 */
  sourceTable: string;
}

function finite(value: unknown, label: string, nullable = false): number | null {
  if (value == null && nullable) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RecommendationActionError('INVALID_ACTION_PACKAGE', `${label} 必须是有限数值`);
  }
  return value;
}

function text(value: unknown, label: string, required = true): string | null {
  const normalized = String(value ?? '').trim();
  if (!normalized && required) throw new RecommendationActionError('INVALID_ACTION_PACKAGE', `${label} 不能为空`);
  return normalized || null;
}

function list(value: unknown, label: string, min = 0): string[] {
  if (!Array.isArray(value)) throw new RecommendationActionError('INVALID_ACTION_PACKAGE', `${label} 必须是数组`);
  const result = value.map(item => String(item ?? '').trim()).filter(Boolean);
  if (result.length < min) throw new RecommendationActionError('INVALID_ACTION_PACKAGE', `${label} 至少需要 ${min} 项`);
  return [...new Set(result)];
}

function conditions(value: unknown, label: string): ActionPackageCondition[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new RecommendationActionError('INVALID_ACTION_PACKAGE', `${label} 至少需要一条可审计条件`);
  }
  return value.map((raw, index) => {
    const item = raw as Record<string, unknown>;
    const code = text(item.code, `${label}[${index}].code`)!;
    const description = text(item.description, `${label}[${index}].description`)!;
    const fieldCode = text(item.field_code, `${label}[${index}].field_code`, false);
    const operator = text(item.operator, `${label}[${index}].operator`, false);
    const threshold = finite(item.threshold, `${label}[${index}].threshold`, true);
    const unit = text(item.unit, `${label}[${index}].unit`, false);
    return { code, description, field_code: fieldCode, operator, threshold, unit };
  });
}

function hasTable(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

/**
 * 服务端权威当前值解析——唯一实现。
 *
 * R34：此前只有 `build()` 生成动作包这一步会调用它；建议刚被提出、专家还没决策时，
 * `action_direction` 是否与这一刻的当前值自洽从未被校验/留痕过。`recommendationRepository`
 * 现在也复用这个函数（同一份取值口径），不得为此另写第二套按表回退的查询逻辑。
 */
export function resolveAuthoritativeCurrentValue(db: Database.Database, taskId: number, fieldCode: string): CurrentValue | null {
  const candidates: Array<{ table: string; sql: string }> = [
    { table: 'task_process_metric_values', sql: `SELECT COALESCE(actual_value,current_value) AS value, unit
      FROM task_process_metric_values WHERE task_id=? AND field_code=?
        AND COALESCE(actual_value,current_value) IS NOT NULL ORDER BY id DESC LIMIT 1` },
    { table: 'task_raw_material_metric_values', sql: `SELECT value_number AS value, unit
      FROM task_raw_material_metric_values WHERE task_id=? AND field_code=?
        AND value_number IS NOT NULL ORDER BY id DESC LIMIT 1` },
    { table: 'task_product_result_values', sql: `SELECT COALESCE(actual_value_number,current_value_number) AS value, unit
      FROM task_product_result_values WHERE task_id=? AND field_code=?
        AND COALESCE(actual_value_number,current_value_number) IS NOT NULL ORDER BY id DESC LIMIT 1` },
    { table: 'task_stage_result_values', sql: `SELECT current_value_number AS value, unit
      FROM task_stage_result_values WHERE task_id=? AND result_code=?
        AND current_value_number IS NOT NULL ORDER BY id DESC LIMIT 1` },
  ];
  for (const candidate of candidates) {
    if (!hasTable(db, candidate.table)) continue;
    const row = db.prepare(candidate.sql).get(taskId, fieldCode) as { value?: number | null; unit?: string | null } | undefined;
    if (row && typeof row.value === 'number' && Number.isFinite(row.value)) {
      return { value: row.value, unit: row.unit == null ? null : String(row.unit), sourceTable: candidate.table };
    }
  }
  return null;
}

function normalizedStep(raw: Partial<ActionPackageStep>, index: number): ActionPackageStep {
  const stepNo = finite(raw.step_no ?? index + 1, `steps[${index}].step_no`)!;
  if (!Number.isInteger(stepNo) || stepNo !== index + 1) {
    throw new RecommendationActionError('INVALID_ACTION_PACKAGE', '动作步骤必须从 1 连续编号');
  }
  const targetValue = finite(raw.target_value, `steps[${index}].target_value`, true);
  const delta = finite(raw.delta, `steps[${index}].delta`, true);
  const maxRate = finite(raw.max_rate, `steps[${index}].max_rate`, true);
  const duration = finite(raw.duration_minutes, `steps[${index}].duration_minutes`, true);
  if (targetValue == null && delta == null) {
    throw new RecommendationActionError('INVALID_ACTION_PACKAGE', `steps[${index}] 必须声明 target_value 或 delta`);
  }
  if (maxRate != null && maxRate <= 0) throw new RecommendationActionError('INVALID_ACTION_PACKAGE', '步骤最大变化速率必须大于 0');
  if (duration != null && duration <= 0) throw new RecommendationActionError('INVALID_ACTION_PACKAGE', '步骤持续时间必须大于 0');
  return { step_no: stepNo, target_value: targetValue, delta, max_rate: maxRate, duration_minutes: duration };
}

export class RecommendationActionService {
  constructor(private readonly database?: Database.Database) {}

  private db(): Database.Database { return this.database ?? getDatabase(); }

  build(input: BuildRecommendationActionInput, actorName: string): RecommendationActionPackageRecord {
    const db = this.db();
    if (!Number.isInteger(input.recommendation_id) || input.recommendation_id <= 0) {
      throw new RecommendationActionError('INVALID_PARAM', 'recommendation_id 不合法');
    }
    const rec = db.prepare(`SELECT r.*, t.process_code
      FROM recommendations r JOIN analysis_tasks t ON t.id=r.task_id WHERE r.id=?`)
      .get(input.recommendation_id) as RecommendationRow | undefined;
    if (!rec) throw new RecommendationActionError('NOT_FOUND', '建议不存在');
    if (rec.expert_decision_status !== 'pending') {
      throw new RecommendationActionError('ACTION_PACKAGE_LOCKED', '专家决策后动作包不可原地修改');
    }
    if (rec.action_target_type !== 'metric') {
      throw new RecommendationActionError('INVALID_ACTION_PACKAGE', '只有测点变量建议可以生成可执行动作包');
    }
    const fieldCode = text(rec.action_target_code, 'action_target_code')!;
    const fieldMeta = hasTable(db, 'field_dictionary')
      ? db.prepare('SELECT field_code,unit,variable_role,is_manipulable FROM field_dictionary WHERE field_code=?').get(fieldCode) as { field_code: string; unit: string | null; variable_role: string | null; is_manipulable: number | null } | undefined
      : undefined;
    if (hasTable(db, 'field_dictionary') && !fieldMeta) {
      throw new RecommendationActionError('FIELD_NOT_FOUND', `动作变量 ${fieldCode} 不在字段字典中`);
    }
    if (fieldMeta && fieldMeta.variable_role !== 'MV' && fieldMeta.is_manipulable !== 1) {
      throw new RecommendationActionError('NON_MANIPULABLE_VARIABLE', `变量 ${fieldCode} 不是可操纵 MV`);
    }
    const current = resolveAuthoritativeCurrentValue(db, rec.task_id, fieldCode);
    if (!current) throw new RecommendationActionError('CURRENT_VALUE_MISSING', '缺少服务端权威当前值，不能生成动作包');
    const unit = text(input.unit ?? rec.unit ?? fieldMeta?.unit, 'unit')!;
    if (fieldMeta?.unit && unit !== fieldMeta.unit) throw new RecommendationActionError('UNIT_MISMATCH', '动作单位与字段字典单位不一致');
    const direction = (input.direction ?? rec.action_direction) as ActionPackageDirection;
    if (!(ACTION_DIRECTIONS as readonly string[]).includes(direction)) {
      throw new RecommendationActionError('INVALID_ACTION_PACKAGE', `调整方向不合法：${direction}`);
    }
    const targetMin = finite(input.target_min ?? rec.suggested_range_min, 'target_min', true);
    const targetMax = finite(input.target_max ?? rec.suggested_range_max, 'target_max', true);
    const targetValue = finite(input.target_value, 'target_value', true)
      ?? (targetMin != null && targetMax != null ? (targetMin + targetMax) / 2 : targetMin ?? targetMax ?? (direction === 'hold' ? current.value : null));
    if (targetMin == null && targetMax == null && targetValue == null) {
      throw new RecommendationActionError('TARGET_MISSING', '动作包必须声明目标值或目标区间');
    }
    if (targetMin != null && targetMax != null && targetMin > targetMax) {
      throw new RecommendationActionError('INVALID_ACTION_PACKAGE', '目标区间下界不能大于上界');
    }
    if ((direction === 'increase' && targetValue != null && targetValue <= current.value)
      || (direction === 'decrease' && targetValue != null && targetValue >= current.value)
      || (direction === 'hold' && targetValue != null && targetValue !== current.value)) {
      throw new RecommendationActionError('DIRECTION_CONFLICT', '目标值与调整方向冲突');
    }
    const stepLimit = finite(input.step_limit, 'step_limit', true);
    const maxRate = finite(input.max_rate, 'max_rate', true);
    if (stepLimit != null && stepLimit <= 0) throw new RecommendationActionError('INVALID_ACTION_PACKAGE', '单步上限必须大于 0');
    if (maxRate != null && maxRate <= 0) throw new RecommendationActionError('INVALID_ACTION_PACKAGE', '最大变化速率必须大于 0');
    if (!Array.isArray(input.steps) || input.steps.length === 0 || input.steps.length > 64) {
      throw new RecommendationActionError('INVALID_ACTION_PACKAGE', '动作包必须包含 1–64 个分段步骤');
    }
    const steps = input.steps.map(normalizedStep);
    if (stepLimit != null && steps.some(step => step.delta != null && Math.abs(step.delta) > stepLimit)) {
      throw new RecommendationActionError('STEP_LIMIT_EXCEEDED', '分段步骤超过单步上限');
    }
    if (maxRate != null && steps.some(step => step.max_rate != null && step.max_rate > maxRate)) {
      throw new RecommendationActionError('RATE_LIMIT_EXCEEDED', '分段步骤超过最大变化速率');
    }
    const duration = finite(input.observation?.duration_minutes, 'observation.duration_minutes')!;
    if (duration <= 0 || duration > 30 * 24 * 60) throw new RecommendationActionError('INVALID_ACTION_PACKAGE', '观察期必须在 1 分钟至 30 天内');
    const monitors = list(input.observation?.monitor_field_codes, 'observation.monitor_field_codes', 1);
    const stop = conditions(input.stop_conditions, 'stop_conditions');
    const rollback = conditions(input.rollback_conditions, 'rollback_conditions');
    const interlocks = list(input.prerequisites?.interlocks, 'prerequisites.interlocks');
    const permits = list(input.prerequisites?.permits, 'prerequisites.permits');
    if (interlocks.length + permits.length === 0) throw new RecommendationActionError('PREREQUISITE_MISSING', '必须声明至少一项前置联锁或许可');
    const ownerName = text(input.owner?.name, 'owner.name')!;
    const ownerRole = text(input.owner?.role, 'owner.role', false);
    const userId = input.owner?.user_id == null ? null : finite(input.owner.user_id, 'owner.user_id')!;
    if (userId != null && (!Number.isInteger(userId) || userId <= 0)) throw new RecommendationActionError('INVALID_ACTION_PACKAGE', 'owner.user_id 不合法');
    const decisionId = text(input.approval_evidence?.decision_id, 'approval_evidence.decision_id')!;
    const snapshotId = text(input.approval_evidence?.evidence_snapshot_id, 'approval_evidence.evidence_snapshot_id', false);
    const proofId = text(input.approval_evidence?.proof_receipt_id, 'approval_evidence.proof_receipt_id', false);
    if (!snapshotId && !proofId) throw new RecommendationActionError('APPROVAL_EVIDENCE_MISSING', '必须引用 evidence snapshot 或 decision proof receipt');

    const actionPackage: RecommendationActionPackage = {
      contract: 'decision_action_package.v1',
      recommendation_id: rec.id,
      task_id: rec.task_id,
      process_code: rec.process_code,
      variable: {
        field_code: fieldCode,
        current_value: current.value,
        target_value: targetValue,
        target_min: targetMin,
        target_max: targetMax,
        unit,
        direction,
      },
      step_limit: stepLimit,
      max_rate: maxRate,
      steps,
      observation: { duration_minutes: duration, monitor_field_codes: monitors },
      stop_conditions: stop,
      rollback_conditions: rollback,
      prerequisites: { interlocks, permits },
      owner: { user_id: userId, name: ownerName, role: ownerRole },
      approval_evidence: { decision_id: decisionId, evidence_snapshot_id: snapshotId, proof_receipt_id: proofId },
    };
    const hash = recommendationActionPackageSha256(actionPackage);
    const now = new Date().toISOString();
    const write = db.prepare(`UPDATE recommendations
      SET action_package_json=?, action_package_sha256=?, updated_at=?
      WHERE id=? AND expert_decision_status='pending'`)
      .run(JSON.stringify(actionPackage), hash, now, rec.id);
    if (write.changes !== 1) throw new RecommendationActionError('STATE_CONFLICT', '建议状态已变化，动作包未写入');
    if (!this.database) {
      auditRepository.writeAuditLog({
        action_code: 'RECOMMENDATION_ACTION_PACKAGE_RECORDED',
        action_target_type: 'recommendation',
        action_target_id: rec.id,
        operator_name: actorName,
        detail_json: JSON.stringify({ task_id: rec.task_id, action_package_sha256: hash }),
      });
    }
    return { ...actionPackage, action_package_sha256: hash };
  }

  get(recommendationId: number): RecommendationActionPackageRecord | null {
    const row = this.db().prepare('SELECT action_package_json, action_package_sha256 FROM recommendations WHERE id=?')
      .get(recommendationId) as { action_package_json: string | null; action_package_sha256: string | null } | undefined;
    if (!row?.action_package_json || !row.action_package_sha256) return null;
    let parsed: RecommendationActionPackage;
    try { parsed = JSON.parse(row.action_package_json) as RecommendationActionPackage; } catch {
      throw new RecommendationActionError('ACTION_PACKAGE_CORRUPTED', '动作包正文不是合法 JSON');
    }
    if (recommendationActionPackageSha256(parsed) !== row.action_package_sha256) {
      throw new RecommendationActionError('ACTION_PACKAGE_TAMPERED', '动作包正文与哈希不一致');
    }
    return { ...parsed, action_package_sha256: row.action_package_sha256 };
  }
}

export const recommendationActionService = new RecommendationActionService();
