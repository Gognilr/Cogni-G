/**
 * V6.2 H1 · 局部机理片段规范。
 *
 * 这是声明式契约，不是数字孪生：片段必须声明输入、状态、方程、参数、
 * 适用域、误差边界和降级动作；未批准、越域、缺参数或非有限数值永远不能
 * 静默变成“机理输出”。运行时求解由 mechanism-fragment-service 负责，
 * 该文件只冻结可哈希的字段与七类设备模板。
 */

export const MECHANISM_FRAGMENT_CONTRACT = 'mechanism_fragment.v1' as const;
export const MECHANISM_SCHEMA_CONTRACT = 'mechanism_schema.v1' as const;

export const MECHANISM_EQUIPMENT_CLASSES = [
  'MIXER',
  'HEAT_EXCHANGER',
  'TANK',
  'PUMP_COMPRESSOR',
  'REACTOR',
  'DISTILLATION_SEPARATION',
  'PERIODIC_EQUIPMENT',
] as const;
export type MechanismEquipmentClass = (typeof MECHANISM_EQUIPMENT_CLASSES)[number];

export const MECHANISM_FRAGMENT_STATUSES = [
  'SPEC_ONLY',
  'DRAFT',
  'SUBMITTED',
  'APPROVED',
  'SUPERSEDED',
  'REVOKED',
] as const;
export type MechanismFragmentStatus = (typeof MECHANISM_FRAGMENT_STATUSES)[number];

export const MECHANISM_FAILURE_CODES = [
  'UNAPPROVED_REVISION',
  'MISSING_INPUT',
  'MISSING_PARAMETER',
  'UNIT_MISMATCH',
  'DIMENSION_MISMATCH',
  'OUT_OF_DOMAIN',
  'PARAMETER_OUT_OF_VALIDITY',
  'NAN_INPUT',
  'NAN_OUTPUT',
  'EQUATION_INVALID',
] as const;
export type MechanismFailureCode = (typeof MECHANISM_FAILURE_CODES)[number];

export const MECHANISM_DEGRADATION_ACTIONS = [
  'BLOCK',
  'BASELINE_ONLY',
  'OBSERVE_ONLY',
] as const;
export type MechanismDegradationAction = (typeof MECHANISM_DEGRADATION_ACTIONS)[number];

export const MECHANISM_FIELD_ROLES = ['INPUT', 'STATE', 'OUTPUT', 'CONTROL'] as const;
export type MechanismFieldRole = (typeof MECHANISM_FIELD_ROLES)[number];

export const MECHANISM_PHASES = ['SOLID', 'LIQUID', 'GAS', 'MULTIPHASE', 'UNKNOWN'] as const;
export type MechanismPhase = (typeof MECHANISM_PHASES)[number];

export type MechanismExpressionBinaryOp =
  | '+' | '-' | '*' | '/' | '>' | '>=' | '<' | '<=' | '==' | '!=' | 'and' | 'or';
export type MechanismExpressionFunction = 'pow' | 'exp' | 'ln' | 'sqrt' | 'abs' | 'min' | 'max';
export type MechanismExpressionAst =
  | { t: 'field'; code: string }
  | { t: 'const'; v: number }
  | { t: 'bin'; op: MechanismExpressionBinaryOp; l: MechanismExpressionAst; r: MechanismExpressionAst }
  | { t: 'fn'; name: MechanismExpressionFunction; args: MechanismExpressionAst[] }
  | { t: 'not'; x: MechanismExpressionAst };

export interface MechanismFieldRef {
  field_code: string;
  role: MechanismFieldRole;
  unit: string;
  dimension: string;
  required: boolean;
  description: string;
}

export interface MechanismEquation {
  equation_code: string;
  equation_kind: 'CONSERVATION' | 'CONSTITUTIVE' | 'STATE_TRANSITION' | 'EMPIRICAL';
  expression: string;
  /** 运行时可选的受限 AST；纯规范模板可只提供人读方程，禁止动态执行字符串。 */
  expression_ast: MechanismExpressionAst | null;
  output_field_code: string;
  input_field_codes: string[];
  parameter_codes: string[];
  output_unit: string;
  output_dimension: string;
}

export type MechanismParameterSourceKind =
  | 'LITERATURE'
  | 'MEASURED'
  | 'CALIBRATED'
  | 'CONFIGURED'
  | 'ENGINEERING_ESTIMATE';

export interface MechanismParameterSource {
  kind: MechanismParameterSourceKind;
  reference: string;
  citation: string | null;
}

export interface MechanismParameter {
  parameter_code: string;
  unit: string;
  dimension: string;
  required: boolean;
  default_value: number | null;
  source: MechanismParameterSource;
  valid_from: string | null;
  valid_to: string | null;
  uncertainty_abs: number | null;
  uncertainty_rel: number | null;
}

export interface MechanismDomainCondition {
  field_code: string;
  unit: string;
  min: number | null;
  max: number | null;
  inclusive_min: boolean;
  inclusive_max: boolean;
}

export interface MechanismApplicabilityDomain {
  equipment_class: MechanismEquipmentClass;
  media: string[];
  phases: MechanismPhase[];
  conditions: MechanismDomainCondition[];
  notes: string;
}

export interface MechanismFailurePolicy {
  failure_code: MechanismFailureCode;
  action: MechanismDegradationAction;
  audit_code: string;
  operator_message: string;
}

export interface MechanismApproval {
  submitted_by: string | null;
  reviewed_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  decision_note: string | null;
}

export interface MechanismFragment {
  contract: typeof MECHANISM_FRAGMENT_CONTRACT;
  fragment_id: string;
  name: string;
  equipment_class: MechanismEquipmentClass;
  revision: number;
  formula_revision: string;
  approval_status: MechanismFragmentStatus;
  approval: MechanismApproval;
  valid_from: string | null;
  valid_to: string | null;
  supersedes_fragment_id: string | null;
  inputs: MechanismFieldRef[];
  controls: MechanismFieldRef[];
  states: MechanismFieldRef[];
  outputs: MechanismFieldRef[];
  equations: MechanismEquation[];
  parameters: MechanismParameter[];
  applicability: MechanismApplicabilityDomain;
  degradation: MechanismFailurePolicy[];
  provenance: {
    author: string;
    source_references: string[];
    code_hash: string | null;
  };
}

export interface MechanismSchemaContent {
  contract: typeof MECHANISM_SCHEMA_CONTRACT;
  schema_version: 'v1';
  scope: 'GLOBAL';
  fragment_contract: typeof MECHANISM_FRAGMENT_CONTRACT;
  equipment_classes: MechanismEquipmentClass[];
  failure_codes: MechanismFailureCode[];
  fragments: MechanismFragment[];
  policy: {
    unapproved_is_not_production: true;
    nan_is_not_zero: true;
    residual_is_not_mechanism: true;
    out_of_domain_requires_degradation: true;
  };
}

const field = (
  field_code: string,
  role: MechanismFieldRole,
  unit: string,
  dimension: string,
  description: string,
  required = true,
): MechanismFieldRef => ({ field_code, role, unit, dimension, required, description });

const equation = (
  equation_code: string,
  equation_kind: MechanismEquation['equation_kind'],
  expression: string,
  output_field_code: string,
  input_field_codes: string[],
  parameter_codes: string[],
  output_unit: string,
  output_dimension: string,
): MechanismEquation => ({
  equation_code, equation_kind, expression, expression_ast: null,
  output_field_code, input_field_codes, parameter_codes, output_unit, output_dimension,
});

const parameter = (
  parameter_code: string,
  unit: string,
  dimension: string,
  source: MechanismParameterSourceKind,
  reference: string,
  description: string,
): MechanismParameter => ({
  parameter_code, unit, dimension, required: true, default_value: null,
  source: { kind: source, reference, citation: description },
  valid_from: null, valid_to: null, uncertainty_abs: null, uncertainty_rel: null,
});

const domain = (
  equipment_class: MechanismEquipmentClass,
  media: string[],
  phases: MechanismPhase[],
  conditions: MechanismDomainCondition[],
  notes: string,
): MechanismApplicabilityDomain => ({ equipment_class, media, phases, conditions, notes });

const degradation = (): MechanismFailurePolicy[] => [
  { failure_code: 'UNAPPROVED_REVISION', action: 'BLOCK', audit_code: 'MECH_UNAPPROVED', operator_message: '机理修订未批准，不得作为生产基线。' },
  { failure_code: 'MISSING_INPUT', action: 'BLOCK', audit_code: 'MECH_INPUT_MISSING', operator_message: '机理输入缺失，拒绝静默补零。' },
  { failure_code: 'MISSING_PARAMETER', action: 'BLOCK', audit_code: 'MECH_PARAMETER_MISSING', operator_message: '机理参数缺失，拒绝使用默认零值。' },
  { failure_code: 'UNIT_MISMATCH', action: 'BLOCK', audit_code: 'MECH_UNIT_MISMATCH', operator_message: '机理输入单位不匹配，先完成单位归一。' },
  { failure_code: 'DIMENSION_MISMATCH', action: 'BLOCK', audit_code: 'MECH_DIMENSION_MISMATCH', operator_message: '机理方程量纲不一致，拒绝求解。' },
  { failure_code: 'OUT_OF_DOMAIN', action: 'BASELINE_ONLY', audit_code: 'MECH_OUT_OF_DOMAIN', operator_message: '工况越过机理适用域，只能回退到已批准基线。' },
  { failure_code: 'PARAMETER_OUT_OF_VALIDITY', action: 'BASELINE_ONLY', audit_code: 'MECH_PARAMETER_STALE', operator_message: '机理参数不在有效期内，只能回退到已批准基线。' },
  { failure_code: 'NAN_INPUT', action: 'BLOCK', audit_code: 'MECH_INPUT_NONFINITE', operator_message: '机理输入不是有限数值，拒绝把 NaN 当作零。' },
  { failure_code: 'NAN_OUTPUT', action: 'BLOCK', audit_code: 'MECH_OUTPUT_NONFINITE', operator_message: '机理输出不是有限数值，拒绝发布。' },
  { failure_code: 'EQUATION_INVALID', action: 'BLOCK', audit_code: 'MECH_EQUATION_INVALID', operator_message: '机理方程未通过受限 AST 校验，拒绝动态执行。' },
];

const approvedSpec = (fragment_id: string, name: string, equipment_class: MechanismEquipmentClass, inputs: MechanismFieldRef[], states: MechanismFieldRef[], outputs: MechanismFieldRef[], equations: MechanismEquation[], parameters: MechanismParameter[], applicability: MechanismApplicabilityDomain): MechanismFragment => ({
  contract: MECHANISM_FRAGMENT_CONTRACT,
  fragment_id, name, equipment_class, revision: 1, formula_revision: 'spec-v1',
  approval_status: 'SPEC_ONLY',
  approval: { submitted_by: null, reviewed_by: null, approved_by: null, approved_at: null, decision_note: 'H1 只冻结规范模板；未声明生产批准。' },
  valid_from: null, valid_to: null, supersedes_fragment_id: null,
  inputs: inputs.filter(ref => ref.role === 'INPUT'),
  controls: inputs.filter(ref => ref.role === 'CONTROL'),
  states, outputs, equations, parameters, applicability, degradation: degradation(),
  provenance: { author: 'V6.2-H1', source_references: ['PLAN-图谱中心工业决策图与可信优化.md §7.3'], code_hash: null },
});

/**
 * 七类模板是规范覆盖面，不是现场已经批准的生产方程。每一项都明确了
 * 物料/能量/状态边界；现场参数和公式必须形成新 revision，并经过四眼审批。
 */
export const MECHANISM_FRAGMENT_CATALOG: readonly MechanismFragment[] = [
  approvedSpec('mixer.v1', '混合器物料/能量片段', 'MIXER',
    [field('inlet_mass_flow', 'INPUT', 'kg/h', 'M/T', '入口质量流量'),
      field('inlet_temperature', 'INPUT', '°C', 'Θ', '入口温度')],
    [field('holdup_mass', 'STATE', 'kg', 'M', '设备内持料量')],
    [field('outlet_mass_flow', 'OUTPUT', 'kg/h', 'M/T', '出口质量流量'),
      field('outlet_temperature', 'OUTPUT', '°C', 'Θ', '出口温度')],
    [equation('mass_balance', 'CONSERVATION', 'Σ inlet_mass_flow - outlet_mass_flow = d(holdup_mass)/dt', 'outlet_mass_flow', ['inlet_mass_flow', 'holdup_mass'], [], 'kg/h', 'M/T'),
      equation('energy_balance', 'CONSERVATION', 'Σ(m·h) + Q = outlet(m·h) + accumulation', 'outlet_temperature', ['inlet_mass_flow', 'inlet_temperature', 'outlet_mass_flow'], ['heat_loss_coefficient'], '°C', 'Θ')],
    [parameter('heat_loss_coefficient', 'kW/K', 'M·L²/T³/Θ', 'MEASURED', '现场热损失标定', '混合器散热参数')],
    domain('MIXER', ['liquid', 'gas', 'slurry'], ['LIQUID', 'GAS', 'MULTIPHASE'], [
      { field_code: 'inlet_mass_flow', unit: 'kg/h', min: 0, max: null, inclusive_min: false, inclusive_max: true },
      { field_code: 'inlet_temperature', unit: '°C', min: -50, max: 400, inclusive_min: true, inclusive_max: true },
    ], '适用于混合均匀、入口组成口径一致且无未声明相变的设备。')),
  approvedSpec('heat-exchanger.v1', '换热器传热片段', 'HEAT_EXCHANGER',
    [field('process_inlet_temperature', 'INPUT', '°C', 'Θ', '工艺侧入口温度'),
      field('utility_inlet_temperature', 'INPUT', '°C', 'Θ', '公用工程侧入口温度'),
      field('process_mass_flow', 'INPUT', 'kg/h', 'M/T', '工艺侧质量流量')],
    [field('wall_temperature', 'STATE', '°C', 'Θ', '壁温')],
    [field('process_outlet_temperature', 'OUTPUT', '°C', 'Θ', '工艺侧出口温度'),
      field('heat_duty', 'OUTPUT', 'kW', 'M·L²/T³', '换热负荷')],
    [equation('ua_heat_transfer', 'CONSTITUTIVE', 'Q = U·A·ΔT_lm', 'heat_duty', ['process_inlet_temperature', 'utility_inlet_temperature', 'wall_temperature'], ['overall_u', 'heat_transfer_area'], 'kW', 'M·L²/T³'),
      equation('process_energy_balance', 'CONSERVATION', 'm·Cp·(Tout-Tin) = Q', 'process_outlet_temperature', ['process_mass_flow', 'process_inlet_temperature', 'heat_duty'], ['heat_capacity'], '°C', 'Θ')],
    [parameter('overall_u', 'W/m²/K', 'M/T³/Θ', 'CALIBRATED', '换热器性能标定', '总传热系数'),
      parameter('heat_transfer_area', 'm²', 'L²', 'CONFIGURED', '设备设计数据', '有效换热面积'),
      parameter('heat_capacity', 'kJ/kg/K', 'L²/T²/Θ', 'LITERATURE', '介质物性档案', '定压比热')],
    domain('HEAT_EXCHANGER', ['water', 'steam', 'hydrocarbon', 'brine'], ['LIQUID', 'GAS', 'MULTIPHASE'], [
      { field_code: 'process_inlet_temperature', unit: '°C', min: -80, max: 500, inclusive_min: true, inclusive_max: true },
      { field_code: 'process_mass_flow', unit: 'kg/h', min: 0, max: null, inclusive_min: false, inclusive_max: true },
    ], '适用于未发生未声明相变、结垢状态在标定覆盖内的换热设备。')),
  approvedSpec('tank.v1', '储罐库存/液位片段', 'TANK',
    [field('inlet_mass_flow', 'INPUT', 'kg/h', 'M/T', '入口质量流量'),
      field('outlet_mass_flow', 'INPUT', 'kg/h', 'M/T', '出口质量流量'),
      field('level', 'INPUT', '%', '1', '液位')],
    [field('inventory_mass', 'STATE', 'kg', 'M', '库存质量'),
      field('temperature', 'STATE', '°C', 'Θ', '罐内温度')],
    [field('inventory_rate', 'OUTPUT', 'kg/h', 'M/T', '库存变化率'),
      field('level_rate', 'OUTPUT', '%/h', '1/T', '液位变化率')],
    [equation('inventory_balance', 'CONSERVATION', 'd(inventory_mass)/dt = inlet_mass_flow - outlet_mass_flow', 'inventory_rate', ['inlet_mass_flow', 'outlet_mass_flow'], [], 'kg/h', 'M/T'),
      equation('level_inventory_relation', 'CONSTITUTIVE', 'inventory_mass = density·area·level', 'level_rate', ['inventory_mass', 'level'], ['density', 'tank_area'], '%/h', '1/T')],
    [parameter('density', 'kg/m³', 'M/L³', 'MEASURED', '介质密度/温度修正', '库存换算密度'),
      parameter('tank_area', 'm²', 'L²', 'CONFIGURED', '设备几何数据', '有效截面积')],
    domain('TANK', ['water', 'hydrocarbon', 'brine', 'slurry'], ['LIQUID', 'MULTIPHASE'], [
      { field_code: 'level', unit: '%', min: 0, max: 100, inclusive_min: true, inclusive_max: true },
      { field_code: 'temperature', unit: '°C', min: -80, max: 450, inclusive_min: true, inclusive_max: true },
    ], '适用于液位几何未变化、库存介质密度口径明确的储罐。')),
  approvedSpec('pump-compressor.v1', '泵/压缩机流体输送片段', 'PUMP_COMPRESSOR',
    [field('suction_pressure', 'INPUT', 'kPa', 'M/L/T²', '入口压力'),
      field('discharge_pressure', 'INPUT', 'kPa', 'M/L/T²', '出口压力'),
      field('flow_rate', 'INPUT', 'm³/h', 'L³/T', '体积流量'),
      field('speed', 'CONTROL', 'rpm', '1/T', '转速')],
    [field('shaft_power', 'STATE', 'kW', 'M·L²/T³', '轴功率')],
    [field('pressure_rise', 'OUTPUT', 'kPa', 'M/L/T²', '压升'),
      field('hydraulic_efficiency', 'OUTPUT', '1', '1', '水力效率')],
    [equation('pressure_rise', 'CONSTITUTIVE', 'ΔP = discharge_pressure - suction_pressure', 'pressure_rise', ['discharge_pressure', 'suction_pressure'], [], 'kPa', 'M/L/T²'),
      equation('power_balance', 'CONSERVATION', 'Pshaft·η = Q·ΔP', 'hydraulic_efficiency', ['flow_rate', 'pressure_rise', 'shaft_power'], [], '1', '1')],
    [parameter('mechanical_efficiency', '1', '1', 'CALIBRATED', '设备性能曲线', '机械效率')],
    domain('PUMP_COMPRESSOR', ['water', 'hydrocarbon', 'air', 'gas'], ['LIQUID', 'GAS'], [
      { field_code: 'flow_rate', unit: 'm³/h', min: 0, max: null, inclusive_min: false, inclusive_max: true },
      { field_code: 'speed', unit: 'rpm', min: 0, max: null, inclusive_min: false, inclusive_max: true },
    ], '适用于设备性能曲线、介质相态和防喘振/汽蚀边界均已声明的输送设备。')),
  approvedSpec('reactor.v1', '反应器转化/热效应片段', 'REACTOR',
    [field('feed_flow', 'INPUT', 'kg/h', 'M/T', '进料流量'),
      field('feed_temperature', 'INPUT', '°C', 'Θ', '进料温度'),
      field('feed_concentration', 'INPUT', 'kmol/m³', 'N/L³', '进料浓度')],
    [field('conversion', 'STATE', '1', '1', '转化率'),
      field('reactor_temperature', 'STATE', '°C', 'Θ', '反应温度')],
    [field('reaction_rate', 'OUTPUT', 'kmol/m³/h', 'N/L³/T', '反应速率'),
      field('heat_release', 'OUTPUT', 'kW', 'M·L²/T³', '反应热')],
    [equation('reaction_rate', 'CONSTITUTIVE', 'r = k(T)·C^n', 'reaction_rate', ['feed_concentration', 'reactor_temperature'], ['rate_constant', 'activation_energy', 'reaction_order'], 'kmol/m³/h', 'N/L³/T'),
      equation('conversion_balance', 'CONSERVATION', 'conversion = reacted / feed', 'conversion', ['feed_flow', 'feed_concentration'], ['stoichiometry'], '1', '1')],
    [parameter('rate_constant', '1/h', '1/T', 'CALIBRATED', '反应动力学回归', '速率常数'),
      parameter('activation_energy', 'J/mol', 'M·L²/T²/N', 'LITERATURE', '反应动力学文献', '活化能'),
      parameter('reaction_order', '1', '1', 'CALIBRATED', '反应动力学回归', '反应级数'),
      parameter('stoichiometry', '1', '1', 'CONFIGURED', '物料化学计量配置', '化学计量系数')],
    domain('REACTOR', ['hydrocarbon', 'water', 'gas', 'slurry'], ['LIQUID', 'GAS', 'MULTIPHASE'], [
      { field_code: 'feed_temperature', unit: '°C', min: -50, max: 800, inclusive_min: true, inclusive_max: true },
      { field_code: 'conversion', unit: '1', min: 0, max: 1, inclusive_min: true, inclusive_max: true },
    ], '适用于反应路径、动力学参数、相态和热效应边界经过工程审批的反应器。')),
  approvedSpec('distillation-separation.v1', '精馏/分离组分片段', 'DISTILLATION_SEPARATION',
    [field('feed_flow', 'INPUT', 'kg/h', 'M/T', '进料流量'),
      field('feed_composition', 'INPUT', '1', '1', '进料组分'),
      field('reflux_ratio', 'CONTROL', '1', '1', '回流比')],
    [field('tray_temperature', 'STATE', '°C', 'Θ', '塔板温度'),
      field('separation_efficiency', 'STATE', '1', '1', '分离效率')],
    [field('top_composition', 'OUTPUT', '1', '1', '塔顶组分'),
      field('bottom_composition', 'OUTPUT', '1', '1', '塔底组分')],
    [equation('component_balance', 'CONSERVATION', 'feed = top + bottom', 'top_composition', ['feed_flow', 'feed_composition'], ['recovery_fraction'], '1', '1'),
      equation('equilibrium_relation', 'CONSTITUTIVE', 'y = α·x / (1 + (α-1)·x)', 'top_composition', ['feed_composition', 'tray_temperature'], ['relative_volatility'], '1', '1')],
    [parameter('recovery_fraction', '1', '1', 'CALIBRATED', '分离回收率标定', '目标组分回收率'),
      parameter('relative_volatility', '1', '1', 'LITERATURE', '相平衡物性档案', '相对挥发度')],
    domain('DISTILLATION_SEPARATION', ['hydrocarbon', 'water', 'solvent'], ['LIQUID', 'GAS', 'MULTIPHASE'], [
      { field_code: 'feed_flow', unit: 'kg/h', min: 0, max: null, inclusive_min: false, inclusive_max: true },
      { field_code: 'reflux_ratio', unit: '1', min: 0, max: 100, inclusive_min: true, inclusive_max: true },
    ], '适用于组分定义、相平衡参数、塔内压强和回流边界均已冻结的分离设备。')),
  approvedSpec('periodic-equipment.v1', '周期设备相位/衰减片段', 'PERIODIC_EQUIPMENT',
    [field('cycle_phase', 'INPUT', '1', '1', '周期相位'),
      field('cycle_load', 'INPUT', '%', '1', '周期负荷'),
      field('cycle_elapsed', 'INPUT', 'h', 'T', '周期已运行时间')],
    [field('health_index', 'STATE', '1', '1', '健康/性能指数'),
      field('phase_state', 'STATE', '1', '1', '相位状态')],
    [field('phase_transition', 'OUTPUT', '1', '1', '相位转移'),
      field('degradation_rate', 'OUTPUT', '1/h', '1/T', '性能衰减速率')],
    [equation('phase_transition', 'STATE_TRANSITION', 'phase(t+Δt) = transition(phase(t), load, elapsed)', 'phase_transition', ['cycle_phase', 'cycle_load', 'cycle_elapsed'], ['cycle_duration'], '1', '1'),
      equation('health_decay', 'EMPIRICAL', 'd(health_index)/dt = -decay_rate·load', 'degradation_rate', ['cycle_load', 'health_index'], ['decay_rate'], '1/h', '1/T')],
    [parameter('cycle_duration', 'h', 'T', 'MEASURED', '周期运行记录', '周期持续时间'),
      parameter('decay_rate', '1/h', '1/T', 'CALIBRATED', '设备健康回归', '衰减速率')],
    domain('PERIODIC_EQUIPMENT', ['catalyst', 'adsorbent', 'regenerator', 'cyclic_unit'], ['LIQUID', 'GAS', 'MULTIPHASE'], [
      { field_code: 'cycle_phase', unit: '1', min: 0, max: 1, inclusive_min: true, inclusive_max: true },
      { field_code: 'cycle_load', unit: '%', min: 0, max: 100, inclusive_min: true, inclusive_max: true },
    ], '适用于启停、切换、再生或周期相位由事件事实明确记录的设备。')),
];

export function buildMechanismSchemaContent(): MechanismSchemaContent {
  return {
    contract: MECHANISM_SCHEMA_CONTRACT,
    schema_version: 'v1',
    scope: 'GLOBAL',
    fragment_contract: MECHANISM_FRAGMENT_CONTRACT,
    equipment_classes: [...MECHANISM_EQUIPMENT_CLASSES],
    failure_codes: [...MECHANISM_FAILURE_CODES],
    fragments: MECHANISM_FRAGMENT_CATALOG.map(fragment => JSON.parse(JSON.stringify(fragment)) as MechanismFragment),
    policy: {
      unapproved_is_not_production: true,
      nan_is_not_zero: true,
      residual_is_not_mechanism: true,
      out_of_domain_requires_degradation: true,
    },
  };
}
