/**
 * V6.2 G2 · 工业语义规范 v1（`IndustrialFieldSemanticV1`）
 *
 * 本模块只定义**术语、枚举和纯判定**，不访问数据库、不做 I/O，供主进程服务、
 * 迁移校验和测试共用。存储侧由 `field_dictionary` 扩列 + `field_semantic_revisions`
 * 追加式历史表承载（迁移 v70），服务侧由 `industrial-semantic-service.ts` 承载。
 *
 * 规范全文与现有表的兼容映射见 `docs/V6.2/SPEC-工业语义规范v1.md`。
 *
 * 设计红线（PLAN §4.1 硬规则，不得弱化）：
 *   1. `field_code` 仍是全局唯一主键；`semantic_id` 是**另一个**不随现场别名变化的身份，
 *      两者不互相替代——改别名不换 semantic_id，换工艺则是另一个 semantic_id。
 *   2. 未识别 `quantity_kind` 或 `canonical_unit` 的字段可以显示，但不得参加衡算、机理或优化。
 *   3. `AMBIGUOUS` / `REVOKED` 映射不得由 LLM 或 renderer 猜测补齐。
 *   4. 语义修订只能追加，不能原地改写；每次修订必须留下可追溯的 revision。
 */

// ── 1. 资产层级 ────────────────────────────────────────────────────────────
/** 资产层级自顶向下；上级缺失时不得凭空补齐，只能标 UNKNOWN 并阻断相关聚合。 */
export const ASSET_LEVELS = ['SITE', 'PLANT', 'UNIT', 'EQUIPMENT', 'PORT', 'MEASUREMENT_POINT'] as const;
export type AssetLevel = typeof ASSET_LEVELS[number];

// ── 2. 量类（quantity kind）────────────────────────────────────────────────
/**
 * 量类决定可比性与可加性：**只有同 quantity_kind 且同 canonical_unit 的值可以相加或求均值**。
 * 这条是 I1 消灭"跨字段均值"和 I2 消灭"跨量纲求和"的机器判据。
 */
export const QUANTITY_KINDS = [
  'TEMPERATURE', 'PRESSURE', 'MASS_FLOW', 'MOLAR_FLOW', 'VOLUME_FLOW', 'MASS', 'VOLUME',
  'LEVEL', 'COMPOSITION', 'DENSITY', 'VISCOSITY', 'ENERGY', 'POWER', 'DURATION',
  'RATIO', 'COUNT', 'CURRENCY', 'DIMENSIONLESS', 'UNKNOWN',
] as const;
export type QuantityKind = typeof QUANTITY_KINDS[number];

/** 可参与守恒式（进出相消）的量类。其余量类进入衡算一律阻断。 */
export const CONSERVABLE_QUANTITY_KINDS: readonly QuantityKind[] = [
  'MASS_FLOW', 'MOLAR_FLOW', 'VOLUME_FLOW', 'MASS', 'VOLUME', 'ENERGY', 'POWER',
];

// ── 3. 值语义 ──────────────────────────────────────────────────────────────
/**
 * 值语义决定时间聚合方式：INSTANT 可取瞬时均值，RATE 需按时长加权，
 * TOTAL 是累积量**不可再求和**，LAB_RESULT 带取样/完成两个时刻，
 * STATE/SETPOINT 是离散意图值，任何情况下都不参与数值衡算。
 */
export const VALUE_SEMANTICS = ['INSTANT', 'RATE', 'TOTAL', 'LAB_RESULT', 'STATE', 'SETPOINT'] as const;
export type ValueSemantics = typeof VALUE_SEMANTICS[number];

/** 允许做算术聚合（均值/求和）的值语义。STATE/SETPOINT 恒不允许。 */
export const AGGREGATABLE_VALUE_SEMANTICS: readonly ValueSemantics[] = ['INSTANT', 'RATE', 'LAB_RESULT'];

// ── 4. 测点角色 ────────────────────────────────────────────────────────────
/**
 * 仪表角色（PV/SP/OP/MODE）与决策角色（MV/CV/QV/DV/STATE）是**两个维度**：
 * 同一回路的 PV 可以在决策上是 CV，OP 可以是 MV。现有 `field_dictionary.variable_role`
 * 只有决策角色一维（见 `VARIABLE_ROLE_ENUM`），v1 把仪表角色拆为独立列。
 */
export const INSTRUMENT_ROLES = ['PV', 'SP', 'OP', 'MODE', 'NONE'] as const;
export type InstrumentRole = typeof INSTRUMENT_ROLES[number];

export const DECISION_ROLES = ['MV', 'CV', 'QV', 'DV', 'STATE', 'DERIVED', 'UNKNOWN'] as const;
export type DecisionRole = typeof DECISION_ROLES[number];

/** 只有 MV 可被优化器操纵；CV/QV 是被优化的结果，DV 是不可控扰动。 */
export const MANIPULABLE_DECISION_ROLES: readonly DecisionRole[] = ['MV'];

// ── 5. 介质与相态 ──────────────────────────────────────────────────────────
export const PHASES = ['GAS', 'LIQUID', 'SOLID', 'MULTIPHASE', 'UNKNOWN'] as const;
export type Phase = typeof PHASES[number];

// ── 6. 单位基准 ────────────────────────────────────────────────────────────
/**
 * 基准是衡算能否闭合的前提。三对基准任一未声明，涉及该字段的守恒式必须阻断：
 *   - 质量基 vs 摩尔基：缺分子量时不可互换（TC62-BAL「kg/h + kmol/h 且无分子量 → 阻断」）；
 *   - 干基 vs 湿基：缺含水率时不可互换；
 *   - 实际状态 vs 标准状态：气体体积流量缺标准状态温压时不可比较
 *     （TC62-BAL「Nm³/h + 实际 m³/h 缺标准状态 → 阻断」）。
 */
export const MASS_OR_MOLAR = ['MASS', 'MOLAR'] as const;
export const DRY_OR_WET = ['DRY', 'WET'] as const;
export const ACTUAL_OR_STANDARD = ['ACTUAL', 'STANDARD'] as const;

export interface MeasurementBasis {
  mass_or_molar?: typeof MASS_OR_MOLAR[number] | null;
  dry_or_wet?: typeof DRY_OR_WET[number] | null;
  actual_or_standard?: typeof ACTUAL_OR_STANDARD[number] | null;
  /** 标准状态参比温度（°C）；`actual_or_standard='STANDARD'` 时必填。 */
  reference_temperature_c?: number | null;
  /** 标准状态参比压力（kPa 绝压）；`actual_or_standard='STANDARD'` 时必填。 */
  reference_pressure_kpa?: number | null;
}

// ── 7. 映射状态机 ──────────────────────────────────────────────────────────
/**
 * `DRAFT → APPROVED` 是唯一的启用路径；`AMBIGUOUS` 表示自动映射命中多候选或
 * 置信度不足，`REVOKED` 表示已撤销。后两者**不得**由 LLM 或 renderer 猜测补齐，
 * 必须进入 `historian_mapping_exceptions` 例外队列由人处理（TC62-SEM 第 3 条反例）。
 */
export const MAPPING_STATUSES = ['DRAFT', 'APPROVED', 'AMBIGUOUS', 'REVOKED'] as const;
export type MappingStatus = typeof MAPPING_STATUSES[number];

/** 自动映射置信度低于此值即降级为 AMBIGUOUS，不允许静默采用。 */
export const MAPPING_CONFIDENCE_FLOOR = 0.8;

// ── 8. 控制关系 ────────────────────────────────────────────────────────────
export const CONTROL_RELATIONS = ['CASCADE_PRIMARY', 'CASCADE_SECONDARY', 'RATIO', 'FEEDFORWARD', 'SPLIT_RANGE', 'OVERRIDE', 'NONE'] as const;
export type ControlRelation = typeof CONTROL_RELATIONS[number];

// ── 9. 事件、周期、批次、状态 ──────────────────────────────────────────────
/** 事件族。污染类事件与稳态窗重叠时判稳必须失败（I4 消费）。 */
export const EVENT_FAMILIES = ['STARTUP', 'SHUTDOWN', 'FEED_SWITCH', 'GRADE_CHANGE', 'TRAIN_SWITCH', 'INSTRUMENT_FAULT', 'MAINTENANCE', 'UPSET', 'NORMAL'] as const;
export type EventFamily = typeof EVENT_FAMILIES[number];

/** 会污染稳态判定与训练样本的事件族。 */
export const CONTAMINATING_EVENT_FAMILIES: readonly EventFamily[] = [
  'STARTUP', 'SHUTDOWN', 'FEED_SWITCH', 'GRADE_CHANGE', 'TRAIN_SWITCH', 'INSTRUMENT_FAULT', 'MAINTENANCE', 'UPSET',
];

export const CYCLE_PHASES = ['FRESH', 'STEADY', 'AGING', 'END_OF_RUN', 'REGENERATION', 'UNKNOWN'] as const;
export type CyclePhase = typeof CYCLE_PHASES[number];

// ── 10. 证据等级 ───────────────────────────────────────────────────────────
/**
 * 证据等级按**可对质程度**排序，不是按精度。MEASURED 是有血缘的实测，
 * RECONCILED 经过已批准协调模型，DERIVED 由已审批公式算出，
 * MANUAL 是人工核验录入，ABSENT 是缺失——缺失绝不允许静默取零或取默认值。
 */
export const EVIDENCE_GRADES = ['MEASURED', 'RECONCILED', 'DERIVED', 'MANUAL', 'ABSENT'] as const;
export type EvidenceGrade = typeof EVIDENCE_GRADES[number];

/** §6.3 消费顺序：有效主测点 → 已批准替代 → 经验证计算值 → 人工核验值 → 缺失。 */
export const EVIDENCE_CONSUMPTION_ORDER: readonly EvidenceGrade[] = ['MEASURED', 'RECONCILED', 'DERIVED', 'MANUAL', 'ABSENT'];

// ── 11. 测点运行状态（I3）──────────────────────────────────────────────────
/**
 * 测点静态状态。`UNKNOWN` 是 fail-closed 的初始值：未经过工艺/仪表人员确认的
 * 字段不能因为“看起来像测点”而进入绑定或消费。
 */
export const MEASUREMENT_STATUSES = ['ACTIVE', 'MAINTENANCE', 'OUT_OF_SERVICE', 'UNKNOWN'] as const;
export type MeasurementStatus = typeof MEASUREMENT_STATUSES[number];

// ── 契约本体 ───────────────────────────────────────────────────────────────
export interface IndustrialFieldSemanticV1 {
  field_code: string;
  /** 不随现场别名变化的不可变身份。别名往返后必须仍是同一个值。 */
  semantic_id: string;
  process_code: string | null;
  asset_id?: string | null;
  source_profile_id?: string | null;
  source_tag?: string | null;
  quantity_kind: QuantityKind;
  canonical_unit: string | null;
  value_semantics: ValueSemantics;
  instrument_role: InstrumentRole;
  decision_role: DecisionRole;
  medium?: string | null;
  phase: Phase;
  basis: MeasurementBasis;
  sampling_period_s?: number | null;
  expected_lag_s?: { min: number; max: number } | null;
  control_relation: ControlRelation;
  /** I3：仪表安装位置/端口；不得由 renderer 或 LLM 猜测。 */
  installation_position?: string | null;
  /** I3：仪表量程下界/上界；消费期对实测值做范围门。 */
  instrument_range_min?: number | null;
  instrument_range_max?: number | null;
  /** I3：标定有效期（ISO-8601）；两端都声明后才可通过绑定门。 */
  calibration_valid_from?: string | null;
  calibration_valid_until?: string | null;
  /** I3：测点当前运行状态。 */
  measurement_status?: MeasurementStatus;
  mapping_status: MappingStatus;
  mapping_confidence: number;
  semantic_revision: number;
}

// ── 消费门（纯判定） ───────────────────────────────────────────────────────

/** 消费门拒绝原因码。稳定错误码，进审计与 UI，不得随意改写。 */
export const SEMANTIC_GATE_CODES = {
  UNKNOWN_QUANTITY_KIND: 'SEM_UNKNOWN_QUANTITY_KIND',
  MISSING_CANONICAL_UNIT: 'SEM_MISSING_CANONICAL_UNIT',
  MAPPING_NOT_APPROVED: 'SEM_MAPPING_NOT_APPROVED',
  MAPPING_AMBIGUOUS: 'SEM_MAPPING_AMBIGUOUS',
  MAPPING_REVOKED: 'SEM_MAPPING_REVOKED',
  LOW_CONFIDENCE: 'SEM_LOW_CONFIDENCE',
  NOT_CONSERVABLE: 'SEM_NOT_CONSERVABLE',
  NOT_AGGREGATABLE: 'SEM_NOT_AGGREGATABLE',
  MISSING_BASIS: 'SEM_MISSING_BASIS',
  MISSING_STANDARD_STATE: 'SEM_MISSING_STANDARD_STATE',
  NOT_MANIPULABLE: 'SEM_NOT_MANIPULABLE',
} as const;
export type SemanticGateCode = typeof SEMANTIC_GATE_CODES[keyof typeof SEMANTIC_GATE_CODES];

export interface SemanticGateResult {
  allowed: boolean;
  /** 全部未通过项，不做短路——用户需要一次看全该字段缺什么。 */
  reasons: SemanticGateCode[];
}

const deny = (...reasons: SemanticGateCode[]): SemanticGateResult => ({ allowed: false, reasons });
const allow = (): SemanticGateResult => ({ allowed: true, reasons: [] });

/** 映射身份是否可信。任何消费门都先过这一关。 */
function mappingReasons(semantic: IndustrialFieldSemanticV1): SemanticGateCode[] {
  const reasons: SemanticGateCode[] = [];
  if (semantic.mapping_status === 'REVOKED') reasons.push(SEMANTIC_GATE_CODES.MAPPING_REVOKED);
  else if (semantic.mapping_status === 'AMBIGUOUS') reasons.push(SEMANTIC_GATE_CODES.MAPPING_AMBIGUOUS);
  else if (semantic.mapping_status !== 'APPROVED') reasons.push(SEMANTIC_GATE_CODES.MAPPING_NOT_APPROVED);
  if (!(semantic.mapping_confidence >= MAPPING_CONFIDENCE_FLOOR)) reasons.push(SEMANTIC_GATE_CODES.LOW_CONFIDENCE);
  return reasons;
}

/** 量类与规范单位是否已识别。PLAN §4.1 硬规则 2 的机器判据。 */
function identityReasons(semantic: IndustrialFieldSemanticV1): SemanticGateCode[] {
  const reasons: SemanticGateCode[] = [];
  if (semantic.quantity_kind === 'UNKNOWN') reasons.push(SEMANTIC_GATE_CODES.UNKNOWN_QUANTITY_KIND);
  if (!semantic.canonical_unit) reasons.push(SEMANTIC_GATE_CODES.MISSING_CANONICAL_UNIT);
  return reasons;
}

/**
 * 能否进入物料/能量衡算。
 *
 * 除身份与映射外，还要求量类可守恒、基准齐备：气体体积流量声明为标准状态时
 * 必须同时给出参比温压，否则 `Nm³/h` 与实际 `m³/h` 无从比较。
 */
export function canEnterMassBalance(semantic: IndustrialFieldSemanticV1): SemanticGateResult {
  const reasons = [...identityReasons(semantic), ...mappingReasons(semantic)];
  if (!CONSERVABLE_QUANTITY_KINDS.includes(semantic.quantity_kind)) {
    reasons.push(SEMANTIC_GATE_CODES.NOT_CONSERVABLE);
  }
  const basis = semantic.basis || {};
  if (semantic.quantity_kind === 'MASS_FLOW' || semantic.quantity_kind === 'MOLAR_FLOW' || semantic.quantity_kind === 'MASS') {
    if (!basis.mass_or_molar) reasons.push(SEMANTIC_GATE_CODES.MISSING_BASIS);
  }
  if (semantic.quantity_kind === 'VOLUME_FLOW' || semantic.quantity_kind === 'VOLUME') {
    if (!basis.actual_or_standard) reasons.push(SEMANTIC_GATE_CODES.MISSING_BASIS);
    else if (basis.actual_or_standard === 'STANDARD'
      && !(Number.isFinite(basis.reference_temperature_c) && Number.isFinite(basis.reference_pressure_kpa))) {
      reasons.push(SEMANTIC_GATE_CODES.MISSING_STANDARD_STATE);
    }
  }
  return reasons.length ? deny(...reasons) : allow();
}

/**
 * 两个字段能否被算术聚合到一起（求和或求均值）。
 *
 * 这是 I1 消灭"跨字段节点均值"的判据：温度与压力量类不同，直接返回不可聚合。
 * 单字段自聚合传同一个语义两次即可。
 */
export function canAggregateTogether(
  a: IndustrialFieldSemanticV1,
  b: IndustrialFieldSemanticV1
): SemanticGateResult {
  const reasons = [...identityReasons(a), ...identityReasons(b), ...mappingReasons(a), ...mappingReasons(b)];
  if (!AGGREGATABLE_VALUE_SEMANTICS.includes(a.value_semantics) || !AGGREGATABLE_VALUE_SEMANTICS.includes(b.value_semantics)) {
    reasons.push(SEMANTIC_GATE_CODES.NOT_AGGREGATABLE);
  }
  if (a.quantity_kind !== b.quantity_kind || a.canonical_unit !== b.canonical_unit) {
    reasons.push(SEMANTIC_GATE_CODES.NOT_AGGREGATABLE);
  }
  return reasons.length ? deny(...Array.from(new Set(reasons))) : allow();
}

/** 能否作为模型输入特征。身份与映射齐备即可，量类不限（无量纲特征也合法）。 */
export function canEnterModelInput(semantic: IndustrialFieldSemanticV1): SemanticGateResult {
  const reasons = [...identityReasons(semantic), ...mappingReasons(semantic)];
  return reasons.length ? deny(...reasons) : allow();
}

/** 能否被优化器当作可操纵变量。只有 MV 且身份映射齐备。 */
export function canBeManipulated(semantic: IndustrialFieldSemanticV1): SemanticGateResult {
  const reasons = [...identityReasons(semantic), ...mappingReasons(semantic)];
  if (!MANIPULABLE_DECISION_ROLES.includes(semantic.decision_role)) {
    reasons.push(SEMANTIC_GATE_CODES.NOT_MANIPULABLE);
  }
  return reasons.length ? deny(...reasons) : allow();
}

/**
 * 由自动映射置信度与候选数派生映射状态。
 *
 * 多候选或置信度不足一律 `AMBIGUOUS`——它必须进例外队列由人裁决，
 * 不能因为"最高分那个看起来对"就静默采用（TC62-SEM 第 3 条反例）。
 */
export function deriveMappingStatus(confidence: number, candidateCount: number): MappingStatus {
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return 'AMBIGUOUS';
  if (candidateCount > 1) return 'AMBIGUOUS';
  if (candidateCount < 1) return 'AMBIGUOUS';
  if (confidence < MAPPING_CONFIDENCE_FLOOR) return 'AMBIGUOUS';
  return 'DRAFT';
}
