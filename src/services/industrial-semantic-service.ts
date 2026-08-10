/**
 * V6.2 G2 · 工业字段语义服务（`IndustrialFieldSemanticV1` 的读写与消费门）
 *
 * 职责边界（PLAN §8.2）：
 *   负责 —— 字段身份、单位、基准、角色、批准 revision、消费门判定；
 *   不负责 —— **自动猜测现场语义**。识别不出就留 UNKNOWN 并阻断下游，
 *   绝不因为"看起来像温度"就填 TEMPERATURE。猜错的代价是让不该进衡算的字段进衡算。
 *
 * 存储：`field_dictionary` 扩列承载当前事实，`field_semantic_revisions` 追加式承载历史。
 * 本服务是这两者的唯一写入口——语义修订必须留痕，所以不提供裸 UPDATE。
 *
 * 安全：本服务不注册 IPC。G2 只交付服务端能力与契约；面向界面的绑定与例外处理入口
 * 属 I3 范围，届时按共同契约补管理员鉴权、Capability Token 与 strict schema。
 */
import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getDatabase } from '../main/database';
import {
  type IndustrialFieldSemanticV1,
  type MappingStatus,
  type SemanticGateResult,
  QUANTITY_KINDS, VALUE_SEMANTICS, INSTRUMENT_ROLES, DECISION_ROLES, PHASES,
  MAPPING_STATUSES, CONTROL_RELATIONS, MASS_OR_MOLAR, DRY_OR_WET, ACTUAL_OR_STANDARD, MEASUREMENT_STATUSES,
  canEnterMassBalance, canAggregateTogether, canEnterModelInput, canBeManipulated,
} from '../shared/types/industrial-semantics';

/** 语义可修订的字段子集。`field_code` 与 `semantic_id` 刻意不在其中——身份不可改。 */
export type SemanticPatch = Partial<Omit<IndustrialFieldSemanticV1, 'field_code' | 'semantic_id' | 'semantic_revision'>>;

export class SemanticContractError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'SemanticContractError';
  }
}

const enumGuard = <T extends string>(allowed: readonly T[], value: unknown, column: string): T => {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new SemanticContractError('SEM_INVALID_ENUM', `${column} 非法取值：${String(value)}`);
  }
  return value as T;
};

export class IndustrialSemanticService {
  /**
   * 读取单个字段的完整语义。字段不存在返回 undefined，不抛异常也不造默认值。
   * `database` 仅供**启动期种子**使用——那时全局连接可能还没交接完成，必须能显式传入。
   */
  get(fieldCode: string, database?: Database.Database): IndustrialFieldSemanticV1 | undefined {
    const row = (database ?? getDatabase()).prepare(`SELECT
        field_code, semantic_id, process_code, asset_id, source_profile_id, source_tag,
        quantity_kind, canonical_unit, value_semantics, instrument_role, decision_role,
        medium, phase, basis_mass_or_molar, basis_dry_or_wet, basis_actual_or_standard,
        basis_ref_temperature_c, basis_ref_pressure_kpa, sampling_period_s,
        expected_lag_min_s, expected_lag_max_s, control_relation,
        installation_position, instrument_range_min, instrument_range_max,
        calibration_valid_from, calibration_valid_until, measurement_status,
        mapping_status, mapping_confidence, semantic_revision
      FROM field_dictionary WHERE field_code = ?`).get(fieldCode) as Record<string, unknown> | undefined;
    return row ? this.rowToSemantic(row) : undefined;
  }

  private rowToSemantic(row: Record<string, unknown>): IndustrialFieldSemanticV1 {
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const lagMin = num(row.expected_lag_min_s);
    const lagMax = num(row.expected_lag_max_s);
    return {
      field_code: String(row.field_code),
      semantic_id: String(row.semantic_id),
      process_code: (row.process_code as string) ?? null,
      asset_id: (row.asset_id as string) ?? null,
      source_profile_id: (row.source_profile_id as string) ?? null,
      source_tag: (row.source_tag as string) ?? null,
      quantity_kind: row.quantity_kind as IndustrialFieldSemanticV1['quantity_kind'],
      canonical_unit: (row.canonical_unit as string) ?? null,
      value_semantics: row.value_semantics as IndustrialFieldSemanticV1['value_semantics'],
      instrument_role: row.instrument_role as IndustrialFieldSemanticV1['instrument_role'],
      decision_role: row.decision_role as IndustrialFieldSemanticV1['decision_role'],
      medium: (row.medium as string) ?? null,
      phase: row.phase as IndustrialFieldSemanticV1['phase'],
      basis: {
        mass_or_molar: (row.basis_mass_or_molar as 'MASS' | 'MOLAR') ?? null,
        dry_or_wet: (row.basis_dry_or_wet as 'DRY' | 'WET') ?? null,
        actual_or_standard: (row.basis_actual_or_standard as 'ACTUAL' | 'STANDARD') ?? null,
        reference_temperature_c: num(row.basis_ref_temperature_c),
        reference_pressure_kpa: num(row.basis_ref_pressure_kpa),
      },
      sampling_period_s: num(row.sampling_period_s),
      expected_lag_s: lagMin != null && lagMax != null ? { min: lagMin, max: lagMax } : null,
      control_relation: row.control_relation as IndustrialFieldSemanticV1['control_relation'],
      installation_position: (row.installation_position as string) ?? null,
      instrument_range_min: num(row.instrument_range_min),
      instrument_range_max: num(row.instrument_range_max),
      calibration_valid_from: (row.calibration_valid_from as string) ?? null,
      calibration_valid_until: (row.calibration_valid_until as string) ?? null,
      measurement_status: row.measurement_status as IndustrialFieldSemanticV1['measurement_status'],
      mapping_status: row.mapping_status as MappingStatus,
      mapping_confidence: num(row.mapping_confidence) ?? 0,
      semantic_revision: num(row.semantic_revision) ?? 1,
    };
  }

  /**
   * 按来源档案 + 工艺解析现场位号到字段语义。
   *
   * 隔离纪律（TC62-SEM 第 2 条反例）：两个来源档案可以有同名 `raw_tag`，
   * 不同工艺也可以有同名 `raw_tag`。解析必须同时限定 profile 与 process，
   * 任一维度缺失就返回 undefined，**不做跨作用域回退**——回退等于把别人的测点当自己的。
   */
  resolveBySourceTag(profileId: string, processCode: string, rawTag: string): IndustrialFieldSemanticV1 | undefined {
    if (!profileId || !processCode || !rawTag) return undefined;
    const normalized = rawTag.trim().toUpperCase();
    const row = getDatabase().prepare(`
      SELECT m.field_code FROM source_profile_mappings m
        JOIN source_profiles p
          ON p.profile_id = m.profile_id AND p.version = m.profile_version
         AND p.status = 'approved' AND p.current_mapping_revision = m.mapping_revision
      WHERE m.profile_id = ? AND m.process_code = ? AND m.raw_tag_normalized = ?
    `).get(profileId, processCode, normalized) as { field_code: string } | undefined;
    return row ? this.get(row.field_code) : undefined;
  }

  /**
   * 追加一次语义修订。
   *
   * 不可变量：`semantic_id` 永不变，`semantic_revision` 单调 +1，历史行只增不改。
   * 别名（`aliases_json`）不在本方法管辖范围内——改别名本就不该触发语义修订，
   * 这正是"别名往返 semantic_id 不变"（TC62-SEM 第 1 条反例）成立的原因。
   */
  revise(fieldCode: string, patch: SemanticPatch, changedBy: string, changeReason: string): IndustrialFieldSemanticV1 {
    if (!changedBy?.trim()) throw new SemanticContractError('SEM_NO_ACTOR', '语义修订必须记录操作者');
    if (!changeReason?.trim()) throw new SemanticContractError('SEM_NO_REASON', '语义修订必须记录原因');
    const db = getDatabase();
    const current = this.get(fieldCode);
    if (!current) throw new SemanticContractError('SEM_FIELD_NOT_FOUND', `字段不存在：${fieldCode}`);

    const next: IndustrialFieldSemanticV1 = {
      ...current,
      ...patch,
      basis: { ...current.basis, ...(patch.basis || {}) },
      field_code: current.field_code,
      semantic_id: current.semantic_id,
      semantic_revision: current.semantic_revision + 1,
    };
    this.assertValid(next);

    const json = this.canonicalJson(next);
    const sha256 = crypto.createHash('sha256').update(json).digest('hex');
    const now = new Date().toISOString();

    // 当前事实与修订历史必须同成同败（§四-10）：任一失败都不得留下"改了但没留痕"。
    db.transaction(() => {
      db.prepare(`UPDATE field_dictionary SET
          process_code = ?, asset_id = ?, source_profile_id = ?, source_tag = ?,
          quantity_kind = ?, canonical_unit = ?, value_semantics = ?, instrument_role = ?, decision_role = ?,
          medium = ?, phase = ?, basis_mass_or_molar = ?, basis_dry_or_wet = ?, basis_actual_or_standard = ?,
          basis_ref_temperature_c = ?, basis_ref_pressure_kpa = ?, sampling_period_s = ?,
          expected_lag_min_s = ?, expected_lag_max_s = ?, control_relation = ?,
          installation_position = ?, instrument_range_min = ?, instrument_range_max = ?,
          calibration_valid_from = ?, calibration_valid_until = ?, measurement_status = ?,
          mapping_status = ?, mapping_confidence = ?, semantic_revision = ?, updated_at = ?
        WHERE field_code = ?`).run(
        next.process_code, next.asset_id ?? null, next.source_profile_id ?? null, next.source_tag ?? null,
        next.quantity_kind, next.canonical_unit, next.value_semantics, next.instrument_role, next.decision_role,
        next.medium ?? null, next.phase, next.basis.mass_or_molar ?? null, next.basis.dry_or_wet ?? null,
        next.basis.actual_or_standard ?? null, next.basis.reference_temperature_c ?? null,
        next.basis.reference_pressure_kpa ?? null, next.sampling_period_s ?? null,
        next.expected_lag_s?.min ?? null, next.expected_lag_s?.max ?? null, next.control_relation,
        next.installation_position ?? null, next.instrument_range_min ?? null, next.instrument_range_max ?? null,
        next.calibration_valid_from ?? null, next.calibration_valid_until ?? null, next.measurement_status ?? 'UNKNOWN',
        next.mapping_status, next.mapping_confidence, next.semantic_revision, now, fieldCode
      );
      db.prepare(`INSERT INTO field_semantic_revisions
          (semantic_id, field_code, revision, semantic_json, semantic_sha256, change_reason, changed_by, changed_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(
        next.semantic_id, fieldCode, next.semantic_revision, json, sha256, changeReason.trim(), changedBy.trim(), now
      );
    })();

    return next;
  }

  /**
   * V6.4：把**内置种子写下的语义**登记为一次修订。
   *
   * 为什么必须有这一步：`semantic_revision` 与 `field_semantic_revisions` 是"谁在何时把这个
   * 字段标成什么"的唯一台账。D3 的种子直接 UPDATE 了 26 个字段的语义却没登记修订，台账里
   * 因此查不到这 26 次判断的来源——`TC62-SEM-019` 正是据此判红（它守的是"未经修订的字段
   * 必须仍是 UNKNOWN"，而这 26 行 revision 还停在 1）。
   *
   * 与 {@link revise} 共用同一份 `canonicalJson` 与同一套哈希：语义台账不允许有第二种算法。
   * 这里不做 patch、不改语义内容——语义已由种子写入，本方法只补台账并推进 revision。
   */
  recordSeedRevision(
    database: Database.Database,
    fieldCode: string,
    changedBy: string,
    changeReason: string,
  ): number {
    if (!changedBy?.trim()) throw new SemanticContractError('SEM_NO_ACTOR', '语义修订必须记录操作者');
    if (!changeReason?.trim()) throw new SemanticContractError('SEM_NO_REASON', '语义修订必须记录原因');
    const current = this.get(fieldCode, database);
    if (!current) throw new SemanticContractError('SEM_FIELD_NOT_FOUND', `字段不存在：${fieldCode}`);
    const next: IndustrialFieldSemanticV1 = { ...current, semantic_revision: current.semantic_revision + 1 };
    const json = this.canonicalJson(next);
    const sha256 = crypto.createHash('sha256').update(json).digest('hex');
    const now = new Date().toISOString();
    database.prepare('UPDATE field_dictionary SET semantic_revision = ?, updated_at = ? WHERE field_code = ?')
      .run(next.semantic_revision, now, fieldCode);
    database.prepare(`INSERT INTO field_semantic_revisions
        (semantic_id, field_code, revision, semantic_json, semantic_sha256, change_reason, changed_by, changed_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      next.semantic_id, fieldCode, next.semantic_revision, json, sha256, changeReason.trim(), changedBy.trim(), now,
    );
    return next.semantic_revision;
  }

  /** 读取某字段的全部语义修订（新→旧）。用于"revision 可追溯"的对质。 */
  history(fieldCode: string): Array<{ revision: number; semantic_sha256: string; change_reason: string; changed_by: string; changed_at: string }> {
    return getDatabase().prepare(`SELECT revision, semantic_sha256, change_reason, changed_by, changed_at
      FROM field_semantic_revisions WHERE field_code = ? ORDER BY revision DESC`).all(fieldCode) as Array<{
        revision: number; semantic_sha256: string; change_reason: string; changed_by: string; changed_at: string;
      }>;
  }

  /**
   * 规范化 JSON：键排序 + 基准展平，保证"同一语义 → 同一哈希"。
   * G3 的失效传播依赖这条性质，不能用 `JSON.stringify(obj)` 的插入序。
   */
  private canonicalJson(semantic: IndustrialFieldSemanticV1): string {
    const flat: Record<string, unknown> = {
      field_code: semantic.field_code,
      semantic_id: semantic.semantic_id,
      process_code: semantic.process_code,
      asset_id: semantic.asset_id ?? null,
      source_profile_id: semantic.source_profile_id ?? null,
      source_tag: semantic.source_tag ?? null,
      quantity_kind: semantic.quantity_kind,
      canonical_unit: semantic.canonical_unit,
      value_semantics: semantic.value_semantics,
      instrument_role: semantic.instrument_role,
      decision_role: semantic.decision_role,
      medium: semantic.medium ?? null,
      phase: semantic.phase,
      basis_mass_or_molar: semantic.basis.mass_or_molar ?? null,
      basis_dry_or_wet: semantic.basis.dry_or_wet ?? null,
      basis_actual_or_standard: semantic.basis.actual_or_standard ?? null,
      basis_ref_temperature_c: semantic.basis.reference_temperature_c ?? null,
      basis_ref_pressure_kpa: semantic.basis.reference_pressure_kpa ?? null,
      sampling_period_s: semantic.sampling_period_s ?? null,
      expected_lag_min_s: semantic.expected_lag_s?.min ?? null,
      expected_lag_max_s: semantic.expected_lag_s?.max ?? null,
      control_relation: semantic.control_relation,
      installation_position: semantic.installation_position ?? null,
      instrument_range_min: semantic.instrument_range_min ?? null,
      instrument_range_max: semantic.instrument_range_max ?? null,
      calibration_valid_from: semantic.calibration_valid_from ?? null,
      calibration_valid_until: semantic.calibration_valid_until ?? null,
      measurement_status: semantic.measurement_status ?? 'UNKNOWN',
      mapping_status: semantic.mapping_status,
      mapping_confidence: semantic.mapping_confidence,
      semantic_revision: semantic.semantic_revision,
    };
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(flat).sort()) sorted[key] = flat[key];
    return JSON.stringify(sorted);
  }

  /** 写入前的契约校验。枚举越界、置信度越界与标准状态缺参比一律阻断式报错。 */
  private assertValid(semantic: IndustrialFieldSemanticV1): void {
    enumGuard(QUANTITY_KINDS, semantic.quantity_kind, 'quantity_kind');
    enumGuard(VALUE_SEMANTICS, semantic.value_semantics, 'value_semantics');
    enumGuard(INSTRUMENT_ROLES, semantic.instrument_role, 'instrument_role');
    enumGuard(DECISION_ROLES, semantic.decision_role, 'decision_role');
    enumGuard(PHASES, semantic.phase, 'phase');
    enumGuard(MAPPING_STATUSES, semantic.mapping_status, 'mapping_status');
    enumGuard(CONTROL_RELATIONS, semantic.control_relation, 'control_relation');
    enumGuard(MEASUREMENT_STATUSES, semantic.measurement_status ?? 'UNKNOWN', 'measurement_status');
    if (semantic.basis.mass_or_molar) enumGuard(MASS_OR_MOLAR, semantic.basis.mass_or_molar, 'basis.mass_or_molar');
    if (semantic.basis.dry_or_wet) enumGuard(DRY_OR_WET, semantic.basis.dry_or_wet, 'basis.dry_or_wet');
    if (semantic.basis.actual_or_standard) enumGuard(ACTUAL_OR_STANDARD, semantic.basis.actual_or_standard, 'basis.actual_or_standard');

    if (!Number.isFinite(semantic.mapping_confidence) || semantic.mapping_confidence < 0 || semantic.mapping_confidence > 1) {
      throw new SemanticContractError('SEM_CONFIDENCE_RANGE', `mapping_confidence 必须是 0~1 的有限数，实际 ${semantic.mapping_confidence}`);
    }
    if (semantic.basis.actual_or_standard === 'STANDARD'
      && !(Number.isFinite(semantic.basis.reference_temperature_c) && Number.isFinite(semantic.basis.reference_pressure_kpa))) {
      throw new SemanticContractError('SEM_STANDARD_STATE_INCOMPLETE', '声明标准状态时必须同时给出参比温度与参比压力');
    }
    if (semantic.expected_lag_s && !(semantic.expected_lag_s.min <= semantic.expected_lag_s.max)) {
      throw new SemanticContractError('SEM_LAG_RANGE', 'expected_lag_s 的 min 不得大于 max');
    }
    const rangeMin = semantic.instrument_range_min;
    const rangeMax = semantic.instrument_range_max;
    if ((rangeMin != null || rangeMax != null)
      && (!(Number.isFinite(rangeMin) && Number.isFinite(rangeMax)) || (rangeMin as number) >= (rangeMax as number))) {
      throw new SemanticContractError('SEM_INSTRUMENT_RANGE', 'instrument_range_min/max 必须同时为有限数且下界小于上界');
    }
    const from = semantic.calibration_valid_from;
    const until = semantic.calibration_valid_until;
    if ((from != null || until != null)
      && (!(from && until) || !Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(until)))) {
      throw new SemanticContractError('SEM_CALIBRATION_DATE', '标定有效期必须同时提供可解析的 valid_from/valid_until');
    }
    if (from && until && Date.parse(from) > Date.parse(until)) {
      throw new SemanticContractError('SEM_CALIBRATION_RANGE', '标定有效期起始时间不得晚于截止时间');
    }
  }

  // ── 消费门（按 field_code 查库后委托给纯判定） ─────────────────────────
  /** 字段不存在时一律拒绝并给出稳定码，不当作"没有限制"放行。 */
  private gate(fieldCode: string, judge: (s: IndustrialFieldSemanticV1) => SemanticGateResult): SemanticGateResult {
    const semantic = this.get(fieldCode);
    if (!semantic) return { allowed: false, reasons: ['SEM_MAPPING_NOT_APPROVED'] };
    return judge(semantic);
  }

  massBalanceGate(fieldCode: string): SemanticGateResult { return this.gate(fieldCode, canEnterMassBalance); }
  modelInputGate(fieldCode: string): SemanticGateResult { return this.gate(fieldCode, canEnterModelInput); }
  manipulationGate(fieldCode: string): SemanticGateResult { return this.gate(fieldCode, canBeManipulated); }

  /** 两个字段能否被聚合到一起。任一不存在即拒绝。 */
  aggregationGate(fieldCodeA: string, fieldCodeB: string): SemanticGateResult {
    const a = this.get(fieldCodeA);
    const b = this.get(fieldCodeB);
    if (!a || !b) return { allowed: false, reasons: ['SEM_MAPPING_NOT_APPROVED'] };
    return canAggregateTogether(a, b);
  }

  /** 列出需要人工裁决的字段（AMBIGUOUS/REVOKED 或置信度不足），供 I3 的例外队列消费。 */
  listPendingSemanticExceptions(processCode?: string): Array<{ field_code: string; mapping_status: MappingStatus; mapping_confidence: number }> {
    const db = getDatabase();
    const sql = `SELECT field_code, mapping_status, mapping_confidence FROM field_dictionary
       WHERE (mapping_status IN ('AMBIGUOUS','REVOKED') OR mapping_confidence < 0.8)
         ${processCode ? 'AND process_code = ?' : ''}
       ORDER BY mapping_confidence ASC, field_code ASC`;
    const rows = processCode ? db.prepare(sql).all(processCode) : db.prepare(sql).all();
    return rows as Array<{ field_code: string; mapping_status: MappingStatus; mapping_confidence: number }>;
  }
}

export const industrialSemanticService = new IndustrialSemanticService();
