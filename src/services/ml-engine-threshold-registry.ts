/**
 * V6.8 S3-2（R22 / R28）· S3-b：数据引擎的门槛预注册（训练**前**冻结）。
 *
 * 缺陷背景：`mlReadinessConfigService.freeze` 是按已注册模型、训练**之后**冻结的——对人工路径够用
 * （冻结人是已认证的人，且写审计），但数据引擎自己训练、自己定门槛、自己评估，若门槛可以训练之后再定，
 * 「预声明」就成了事后补写。所以引擎路径要求：
 *   1. 训练前，按「工艺 × 能力」往 `ml_engine_threshold_registrations` 追加一行预注册（R10 默认值 +
 *      化验方法重复性 r 作为工程精度门的容差）；表是追加式的（触发器挡改 / 删，只允许标记「已被取代」）；
 *   2. 训练后系统身份调 `freeze`，服务端要求：存在一行 `registered_at` 早于训练收据 `created_at` 的预注册，
 *      且冻结内容与该行逐项一致（freeze 里的 `assertSystemFreezeMatchesPreRegistration`）。
 * 字典里改了重复性 → 预注册行被取代并重写，只对之后的训练生效；已在跑的候选按训练当时有效的那一行评估。
 *
 * ⚠ 容差只通过 lab-repeatability-service 的公开函数 `toleranceForTargets` 取（缺 r 的目标 fail-closed，
 *   不进目标集、不给默认值）。本服务不直接读 field_dictionary 的重复性列。
 * ⚠ 写入必须在数据引擎执行上下文内（`currentDataEngineActor()` 抛错即拒绝）。
 */
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import { currentDataEngineActor } from '../main/data-engine-identity';
import { contentSha256 } from '../shared/contracts/canonical-hash';
import { auditRepository } from '../repositories/audit-repository';
import { GovernanceError } from './governance-service';
import { toleranceForTargets, type ToleranceMissing } from './lab-repeatability-service';
import { productionDimensionsOf, runnableMinimumOf, type CapabilityKey } from './capability-gate-contract';

/** R10（负责人 2026-09-29）：数据引擎默认门槛。 */
export const R10_DEFAULT_THRESHOLDS = Object.freeze({
  min_interval_coverage: 0.75,
  min_verified_labels_per_target: 30,
  min_independent_batches: 6,
  min_time_span_days: 30,
  min_raw_material_domains: 2,
  min_operating_domains: 2,
  max_ood_rate: 0.10,
});

export type RegistrationSource = 'R10_DEFAULT' | 'ADMIN_OVERRIDE';

/** 预注册行里的门槛内容——键与 `ReadinessThresholdInput`（不含 reason）一一对应。 */
export interface RegisteredThresholds {
  min_effective_samples: number;
  min_independent_batches: number;
  min_time_span_days: number;
  min_raw_material_domains: number;
  min_operating_domains: number;
  min_verified_labels_per_target?: number;
  max_ood_rate?: number;
  min_interval_coverage?: number;
  target_fields?: string[];
  engineering_tolerance_by_target?: Record<string, number>;
}

export interface ThresholdRegistration {
  id: number;
  process_code: string;
  capability: string;
  config: RegisteredThresholds;
  config_sha256: string;
  registered_at: string;
  registered_by_user_id: number;
  source: RegistrationSource;
  superseded_at: string | null;
}

export interface BuiltThresholds {
  config: RegisteredThresholds | null;
  /** 没有化验方法重复性、因此不进目标集的目标（引擎卡据此写「还差什么」）。 */
  missing: ToleranceMissing[];
  /** 容差是「参考值，未经化验室确认」的目标。 */
  unconfirmed: string[];
  /** config 为空时的人话原因。 */
  blocked_reason: string | null;
}

export interface RegisterResult extends BuiltThresholds {
  /** 本次是否新追加了一行（false = 内容未变，沿用现有有效行；或根本没有可注册的目标）。 */
  appended: boolean;
  registration: ThresholdRegistration | null;
}

const NUMERIC_KEYS: ReadonlyArray<keyof RegisteredThresholds> = [
  'min_effective_samples', 'min_independent_batches', 'min_time_span_days', 'min_raw_material_domains',
  'min_operating_domains', 'min_verified_labels_per_target', 'max_ood_rate', 'min_interval_coverage',
];

/** 把门槛内容规整成可比较的形态（去空值、目标集排序、容差按键排序），预注册与冻结两侧共用。 */
export function normalizeThresholds(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of NUMERIC_KEYS) {
    const value = raw[key];
    if (value !== undefined && value !== null) out[key] = Number(value);
  }
  if (Array.isArray(raw.target_fields)) out.target_fields = Array.from(new Set(raw.target_fields.map(String).map(x => x.trim()).filter(Boolean))).sort();
  const tol = raw.engineering_tolerance_by_target;
  if (tol && typeof tol === 'object' && !Array.isArray(tol)) {
    out.engineering_tolerance_by_target = Object.fromEntries(Object.entries(tol as Record<string, unknown>)
      .map(([key, value]) => [key, Number(value)] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }
  return out;
}

/** 容许 SQLite 默认的 `YYYY-MM-DD HH:MM:SS`（UTC，无 T / Z）与 ISO 两种时间文本。 */
export function toEpochMs(text: string | null | undefined): number {
  const raw = String(text ?? '').trim();
  if (!raw) return Number.NaN;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? `${raw.replace(' ', 'T')}Z` : raw;
  return Date.parse(iso);
}

function rowToRegistration(row: Record<string, unknown>): ThresholdRegistration {
  return {
    id: Number(row.id), process_code: String(row.process_code), capability: String(row.capability),
    config: JSON.parse(String(row.config_json)) as RegisteredThresholds, config_sha256: String(row.config_sha256),
    registered_at: String(row.registered_at), registered_by_user_id: Number(row.registered_by_user_id),
    source: row.source as RegistrationSource, superseded_at: (row.superseded_at as string | null) ?? null,
  };
}

/**
 * 按 R10 默认值 + 化验方法重复性组装某能力的预注册内容（只读，不写库）。
 * 逐目标判定的能力（`perTargetLabels`）：目标集 = 有有限正数重复性的候选目标；一个都没有 ⇒ config=null、写明原因。
 */
export function buildThresholdConfig(
  capability: CapabilityKey, candidateTargets: readonly string[], database?: Database.Database,
): BuiltThresholds {
  const dimensions = productionDimensionsOf(capability);
  const runnable = runnableMinimumOf(capability);
  if (!dimensions || runnable === null) throw new Error(`能力 ${capability} 不在能力门契约里，无法预注册门槛`);
  const config: RegisteredThresholds = {
    // 生产充分线不得低于算法可运行下限（freeze 同款规矩）；R10 没给这一项，取「可运行下限」与「每目标已核验标签」的较大者。
    min_effective_samples: Math.max(runnable, dimensions.perTargetLabels ? R10_DEFAULT_THRESHOLDS.min_verified_labels_per_target : 0),
    min_independent_batches: R10_DEFAULT_THRESHOLDS.min_independent_batches,
    min_time_span_days: R10_DEFAULT_THRESHOLDS.min_time_span_days,
    min_raw_material_domains: R10_DEFAULT_THRESHOLDS.min_raw_material_domains,
    min_operating_domains: R10_DEFAULT_THRESHOLDS.min_operating_domains,
  };
  let missing: ToleranceMissing[] = [];
  let unconfirmed: string[] = [];
  if (dimensions.perTargetLabels) {
    const got = toleranceForTargets(candidateTargets, database);
    missing = got.missing;
    unconfirmed = got.unconfirmed;
    const targets = Object.keys(got.tolerances).sort();
    if (targets.length === 0) {
      return { config: null, missing, unconfirmed, blocked_reason: '未提供化验方法重复性：没有任何目标能确定工程精度门的容差' };
    }
    config.min_verified_labels_per_target = R10_DEFAULT_THRESHOLDS.min_verified_labels_per_target;
    config.target_fields = targets;
    config.engineering_tolerance_by_target = Object.fromEntries(targets.map(code => [code, got.tolerances[code]]));
  }
  if (dimensions.oodRate) config.max_ood_rate = R10_DEFAULT_THRESHOLDS.max_ood_rate;
  if (capability === 'model_qualification') config.min_interval_coverage = R10_DEFAULT_THRESHOLDS.min_interval_coverage;
  return { config, missing, unconfirmed, blocked_reason: null };
}

export class MlEngineThresholdRegistry {
  activeRegistration(processCode: string, capability: CapabilityKey): ThresholdRegistration | null {
    const row = getDatabase().prepare(`SELECT * FROM ml_engine_threshold_registrations
      WHERE process_code=? AND capability=? AND superseded_at IS NULL`).get(processCode, capability) as Record<string, unknown> | undefined;
    return row ? rowToRegistration(row) : null;
  }

  listRegistrations(processCode: string, capability: CapabilityKey): ThresholdRegistration[] {
    return (getDatabase().prepare(`SELECT * FROM ml_engine_threshold_registrations
      WHERE process_code=? AND capability=? ORDER BY id`).all(processCode, capability) as Array<Record<string, unknown>>).map(rowToRegistration);
  }

  /**
   * 训练收据创建那一刻**已经生效**的预注册：登记时间早于收据时间的最新一行（含后来被取代的——
   * 已在跑的候选按训练当时的那一行评估，这正是「预注册」可机器验证的含义）。没有则为 null。
   */
  registrationInEffectAt(processCode: string, capability: CapabilityKey, trainedAt: string): ThresholdRegistration | null {
    const trained = toEpochMs(trainedAt);
    if (!Number.isFinite(trained)) return null;
    const rows = this.listRegistrations(processCode, capability).filter(row => toEpochMs(row.registered_at) < trained);
    return rows.length ? rows[rows.length - 1] : null;
  }

  /**
   * 在训练前预注册（必须在数据引擎执行上下文内）。内容与现有有效行相同 ⇒ 沿用（appended=false）；
   * 不同（字典里改了重复性等）⇒ 旧行标「已被取代」并追加新行，只对之后的训练生效；
   * 没有任何目标有容差 ⇒ 不写行，返回 config=null 与原因（fail-closed）。
   */
  register(processCode: string, capability: CapabilityKey, candidateTargets: readonly string[], database?: Database.Database): RegisterResult {
    const actor = currentDataEngineActor();
    const db = database ?? getDatabase();
    const built = buildThresholdConfig(capability, candidateTargets, db);
    if (!built.config) return { ...built, appended: false, registration: null };
    const config = normalizeThresholds(built.config as unknown as Record<string, unknown>);
    const sha = contentSha256(config);
    const active = this.activeRegistration(processCode, capability);
    if (active && active.config_sha256 === sha) return { ...built, appended: false, registration: active };
    const now = new Date().toISOString();
    const insert = db.transaction(() => {
      if (active) {
        db.prepare('UPDATE ml_engine_threshold_registrations SET superseded_at=?, superseded_reason=? WHERE id=? AND superseded_at IS NULL')
          .run(now, '门槛内容或化验方法重复性已变化，只对之后的训练生效', active.id);
      }
      const id = Number(db.prepare(`INSERT INTO ml_engine_threshold_registrations
        (process_code, capability, config_json, config_sha256, registered_at, registered_by_user_id, source)
        VALUES (?,?,?,?,?,?, 'R10_DEFAULT')`).run(processCode, capability, JSON.stringify(config), sha, now, actor.userId).lastInsertRowid);
      auditRepository.writeAuditLog({
        action_code: 'ML_ENGINE_THRESHOLDS_PREREGISTERED', action_target_type: 'ml_engine_threshold_registrations',
        action_target_id: id, operator_name: actor.name,
        detail_json: JSON.stringify({ process_code: processCode, capability, config_sha256: sha, superseded_id: active?.id ?? null, unconfirmed: built.unconfirmed }),
      });
      return id;
    });
    const id = insert();
    const created = this.listRegistrations(processCode, capability).find(row => row.id === id) ?? null;
    return { ...built, appended: true, registration: created };
  }

  /**
   * `freeze` 的系统路径检查：训练收据之前必须已有预注册，且冻结内容逐项取自该行。
   * 人工路径（研发 / 受控档）不调用本函数，行为不变。
   */
  assertSystemFreezeMatchesPreRegistration(
    processCode: string, capability: CapabilityKey, trainingCreatedAt: string, frozenInput: Record<string, unknown>,
  ): ThresholdRegistration {
    const inEffect = this.registrationInEffectAt(processCode, capability, trainingCreatedAt);
    if (!inEffect) {
      const any = this.listRegistrations(processCode, capability);
      if (any.length > 0) {
        throw new GovernanceError('ML_THRESHOLD_PREREGISTRATION_LATE',
          `门槛预注册（${any[0].registered_at}）晚于训练收据（${trainingCreatedAt}）：预声明必须发生在训练之前，已拒绝冻结`);
      }
      throw new GovernanceError('ML_THRESHOLD_PREREGISTRATION_MISSING', '该工艺没有训练前的门槛预注册，已拒绝冻结');
    }
    const { reason: _reason, ...rest } = frozenInput;
    if (contentSha256(normalizeThresholds(rest)) !== inEffect.config_sha256) {
      throw new GovernanceError('ML_THRESHOLD_NOT_AS_REGISTERED', '冻结的门槛与训练前预注册的内容不一致，已拒绝冻结');
    }
    return inEffect;
  }
}

export const mlEngineThresholdRegistry = new MlEngineThresholdRegistry();
