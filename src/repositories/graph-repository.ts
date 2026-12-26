/**
 * graph-repository.ts
 * CogniGraph 工艺图谱节点与边的数据访问层（Phase 5.1）
 *
 * 核心特性：
 *   - 双轨并行：与现有六层 JSON 数据表共存，旧表不删除
 *   - 软删除：is_active=0 标记删除，保留历史记录用于审计
 *   - WITH RECURSIVE BFS：getSubgraph() 用 SQLite CTE 实现双向广度优先遍历
 *     供 Phase 5.4 GraphRAG 提取异常工况子图注入 LLM Prompt
 *
 * 架构决议来源：2026-05-28《工智策·CogniGraph 架构重构决议与 Phase 5 演进令》
 * 白皮书来源：工智策工艺图谱与立体拓扑重构架构白皮书.md
 */
import { invalidatedRepeatabilityNote } from '../services/repeatability-unit-change';
import { setFieldRepeatability } from '../services/lab-repeatability-service';
import { getDatabase } from '../main/database';
import { v4 as uuidv4 } from 'uuid';
import { assertNoCanonicalFieldHistory, deleteEmptyFieldHistoryKey } from './field-history-repository';
export { FieldHasHistoricalReadingsError } from './field-history-repository';

// ─── 类型定义 ────────────────────────────────────────────────────────────────

export type NodeType =
  | 'reactor'        // 反应器
  | 'tank'           // 储罐
  | 'heat-exchanger' // 换热器
  | 'pump'           // 泵
  | 'valve'          // 阀门
  | 'sensor'         // 传感器/仪表
  | 'unit'           // 通用操作单元（默认）
  // CogniGraph Builder P0：物料口节点类型（区分业务数据路由到六层包的哪一层）
  | 'source'         // 进料口 → layer2_raw_material
  | 'sink'           // 产品口 → layer5_product_quality
  | 'sample';        // 中间采样点 → layer4_intermediate

export type EdgeType =
  | 'material'  // 物料流（实线箭头）
  | 'energy'    // 能量流（虚线）
  | 'signal';   // 信号流（点线）

export interface GraphNode {
  node_id: string;
  node_type: NodeType;
  display_name: string;
  /** Phase 8-T1：物理位号（如 R-101、T-201），供 P&ID 标注和脱敏网关换皮 */
  node_code: string | null;
  /** Phase 8-T1：区域归属软属性（如 '反应区'），用于 UI 过滤分组 */
  parent_area_code: string | null;
  /** P0：工段归属软属性，保留工艺相态层级供 layer3 拓扑分组（CogniGraph Phase 3） */
  parent_stage_code: string | null;
  x: number;
  y: number;
  z: number;
  physical_constraints_json: string | null;
  unit: string | null;
  linked_field_code: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
  /** P0-A3：上次烧焦/检修完成时刻（运行时长 = now − 此值），周期设备使用 */
  health_baseline_at?: string | null;
  /** P0-A3：累计处理量（吨，可选人工维护） */
  cumulative_throughput?: number | null;
  /** P0-A1：设备类目代码，→ equipment_class_defs.class_code，NULL=未分类 */
  equipment_class?: string | null;
  /** P0-A1：设备类属性实例值 JSON {key: value} */
  class_attrs_json?: string | null;
  /** 阶段 A：所属工艺标识 → process_defs.process_code，NULL=未分类 */
  process_code?: string | null;
}



export interface GraphEdge {
  edge_id: string;
  from_node: string;
  to_node: string;
  edge_type: EdgeType;
  /** Phase 8-T1：管线介质名称（如 高压氢气、循环水），供 YAML Prompt 和脱敏洗稿 */
  medium: string | null;
  /** Phase 8-T1：额定操作压力（MPa） */
  design_pressure: number | null;
  /** Phase 8-T1：额定操作温度（°C） */
  design_temperature: number | null;
  flow_quantity: number | null;
  flow_unit: string | null;
  design_params_json: string | null;
  is_feedback_loop: number;
  /** P0-A2：源节点端口（枚举来自 equipment_class_defs.ports_json） */
  from_port: string | null;
  /** P0-A2：目标节点端口 */
  to_port: string | null;
  /** P0-D4：边绑定的流量字段（任务中该字段 actual_value=本边实际流量，衡算校正用） */
  linked_flow_field_code: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

/** BFS 子图结果，包含锚节点上游 upDepth 层 + 下游 downDepth 层的全部节点和边 */
export interface Subgraph {
  anchor_node_id: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface AddNodeParams {
  nodeType?: NodeType;
  displayName: string;
  /** Phase 8-T1：物理位号，如 R-101 */
  nodeCode?: string | null;
  /** Phase 8-T1：区域归属软属性 */
  parentAreaCode?: string | null;
  /** P0：工段归属软属性，保留工艺相态层级供 layer3 拓扑分组 */
  parentStageCode?: string | null;
  x?: number;
  y?: number;
  z?: number;
  physicalConstraintsJson?: string | null;
  unit?: string | null;
  linkedFieldCode?: string | null;
  /** P0-A1：设备类目代码 */
  equipmentClass?: string | null;
  /** P0-A1：设备类属性实例值 JSON 字符串 */
  classAttrsJson?: string | null;
  /** 阶段 A：所属工艺标识 */
  processCode?: string | null;
}

export interface UpdateNodeParams {
  nodeType?: NodeType;
  displayName?: string;
  /** Phase 8-T1：物理位号 */
  nodeCode?: string | null;
  /** Phase 8-T1：区域归属 */
  parentAreaCode?: string | null;
  /** P0：工段归属 */
  parentStageCode?: string | null;
  x?: number;
  y?: number;
  z?: number;
  physicalConstraintsJson?: string | null;
  unit?: string | null;
  linkedFieldCode?: string | null;
  /** P0-A1：设备类目代码 */
  equipmentClass?: string | null;
  /** P0-A1：设备类属性实例值 JSON 字符串 */
  classAttrsJson?: string | null;
  /** 阶段 A：所属工艺标识 */
  processCode?: string | null;
}

// ── P0-A1：设备类目定义 ──────────────────────────────────────────────────────

export interface EquipmentClassDef {
  class_code: string;
  class_name: string;
  icon: string | null;
  attr_template_json: string;
  ports_json: string | null;
  sort_order: number;
  is_builtin: number;
  is_active: number;
}

export interface UpsertEquipmentClassParams {
  class_code: string;
  class_name: string;
  icon?: string | null;
  attr_template_json?: string;
  ports_json?: string | null;
  sort_order?: number;
}

// ── P0：字段字典类型 ─────────────────────────────────────────────────────────

export interface FieldDictionaryEntry {
  field_code: string;
  field_name: string;
  unit: string | null;
  data_type: string;
  field_category: string | null;          // raw_material/process/intermediate/product
  standard_field_type: string | null;
  sensitivity_level: string;
  masking_required: number;
  safe_range_min: number | null;
  safe_range_max: number | null;
  constraint_type: string;
  description: string | null;
  /** P0-B1：1=参与稳态窗判定的关键字段 */
  is_steady_key: number;
  /** P0-D3：标签字段相对工艺数据的时滞（分钟，产品/中间产物配置；工艺/原料恒 0） */
  lag_minutes: number;
  /** P0-C：绝对精度（仪表精度/化验方法再现性），如 0.5(°C) */
  precision_abs: number | null;
  /** P0-C：检测标准号，如 GB/T 8929 */
  test_method: string | null;
  /** V6.8 S3-1：化验方法重复性 r（与字段同单位；NULL=未提供，数据引擎据此 fail-closed） */
  repeatability_r?: number | null;
  /** V6.8 S3-1：重复性说明（方法、适用范围、来源，如「参考值，未经化验室确认」） */
  repeatability_note?: string | null;
  /** P0-C：别名 JSON 数组，如 '["TIC-1101","顶温"]' */
  aliases_json: string | null;
  /** P6-2：单调约束 JSON '{target_field_code: 1|-1}'（该特征对各目标的单调方向，0/缺失=不约束） */
  monotonic_json: string | null;
  /** G6：关联流体名（CoolProp 标准名，如 'Water'/'Propane'） */
  fluid: string | null;
  /** G6：已知相态（'liquid'|'vapor'|null），录入时相态校验依据 */
  phase_hint: string | null;
  /** G6：1=派生字段（由 compute_expr 计算，不直接录入） */
  is_computed: number;
  /** G6：派生表达式，如 'Tsat(Water,{P_field_code})-{T_field_code}' */
  compute_expr: string | null;
  /** V6.0 D1：工业变量类型（见 VARIABLE_TYPE_ENUM） */
  variable_type: string | null;
  /** V6.0 D1：变量角色（见 VARIABLE_ROLE_ENUM） */
  variable_role: string | null;
  /** V6.0 D1：1=可操纵变量 */
  is_manipulable: number;
  /** V6.0 D1：1=允许作为 ML 输入特征（默认 1） */
  can_ml_input: number;
  /** V6.0 D1：1=允许作为经济核算输入（默认 0） */
  can_econ_input: number;
  /** V6.0 D1：正常操作范围下界 */
  normal_range_min: number | null;
  /** V6.0 D1：正常操作范围上界 */
  normal_range_max: number | null;
  /** V6.0 D1：单步最大允许变化量 */
  max_step_change: number | null;
  /** V6.0 D1：语义元数据版本号（每次语义列变更 +1，供下游缓存失效判断） */
  metadata_version: number;
  created_at: string;
  updated_at: string;
}

export interface UpsertFieldParams {
  field_code: string;
  field_name: string;
  unit?: string | null;
  data_type?: string;
  field_category?: string | null;
  standard_field_type?: string | null;
  sensitivity_level?: string;
  masking_required?: number;
  safe_range_min?: number | null;
  safe_range_max?: number | null;
  constraint_type?: string;
  description?: string | null;
  /** P0-B1：1=参与稳态窗判定的关键字段（历史数据导入网关） */
  is_steady_key?: number;
  /** P0-D3：标签字段时滞（分钟，隔离更新，不传不清零） */
  lag_minutes?: number;
  /** P0-C：绝对精度 */
  precision_abs?: number | null;
  /** P0-C：检测标准号，如 GB/T 8929 */
  test_method?: string | null;
  /** V6.8 S3-1：化验方法重复性 r（隔离更新，不传不清零；只接受有限正数或 null） */
  repeatability_r?: number | null;
  /** V6.8 S3-1：重复性说明（隔离更新，不传不清零） */
  repeatability_note?: string | null;
  /** P0-C：别名 JSON 数组字符串，如 '["TIC-1101"]' */
  aliases_json?: string | null;
  /** P6-2：单调约束 JSON 字符串，如 '{"true_density":1,"CTE_value":-1}'（隔离更新，不传不清零） */
  monotonic_json?: string | null;
  /** G6：关联流体名（隔离更新，不传不清零） */
  fluid?: string | null;
  /** G6：已知相态（'liquid'|'vapor'|null，隔离更新） */
  phase_hint?: string | null;
  /** G6：1=派生字段（隔离更新，不传不清零） */
  is_computed?: number;
  /** G6：派生表达式（隔离更新，不传不清零） */
  compute_expr?: string | null;
  /** #38-A：字段所属工艺（→ process_defs.process_code，NULL=未分类；隔离更新，不传不清零） */
  process_code?: string | null;
  /** V6.0 D1：工业变量类型（Quantity/Flow/Property/State/Quality/Energy/Price/Economic/Derived，隔离更新） */
  variable_type?: string | null;
  /** V6.0 D1：变量角色（MV/CV/DV/SV/QV/MVL/EV/DERIVED，隔离更新；MV 是 Wave 4 优化门前提） */
  variable_role?: string | null;
  /** V6.0 D1：1=可操纵变量（人工/控制系统可主动改变，隔离更新） */
  is_manipulable?: number;
  /** V6.0 D1：1=允许作为 ML 模型输入特征（隔离更新，默认 1） */
  can_ml_input?: number;
  /** V6.0 D1：1=允许作为经济核算输入（隔离更新，默认 0） */
  can_econ_input?: number;
  /** V6.0 D1：正常操作范围下界（区别于 safe_range_min 的硬安全边界，隔离更新） */
  normal_range_min?: number | null;
  /** V6.0 D1：正常操作范围上界（隔离更新） */
  normal_range_max?: number | null;
  /** V6.0 D1：单步最大允许变化量（供约束优化 max_step_change 裁剪，隔离更新） */
  max_step_change?: number | null;
  /** Q-088：已有历史读数的字段改单位须显式确认（不是列，不落库） */
  confirm_unit_change?: boolean;
}

/** B1-1：字典宽表批量原子保存入参。 */
export interface BatchUpsertFieldItem {
  field_code: string;
  field_name: string;
  process_code?: string | null;
  unit?: string | null;
  safe_range_min?: number | null;
  safe_range_max?: number | null;
  repeatability_r?: number | null;
  test_method?: string | null;
  description?: string | null;
}

export interface BatchUpsertFieldsParams {
  process_code?: string | null;
  items: BatchUpsertFieldItem[];
}

export interface BatchUpsertRename {
  rawCode: string;
  savedCode: string;
  processCode: string;
  existingProcessCode: string;
}

export interface BatchUpsertFieldsResult {
  savedCount: number;
  savedFieldCodes: string[];
  renamedCodes: BatchUpsertRename[];
  invalidatedSnapshots: number;
  invalidationReasons: string[];
}

/**
 * Q-088：字段字典区间校验（产品入口 dict:upsertField 调用）。
 * - 安全区间要么两端都填、要么都不填（约束编译器对单边区间一律判 FIELD_SAFE_RANGE_INVALID 并阻断），且下界必须小于上界；
 * - 正常区间若两端都填须下界不大于上界，且落在安全区间之内；
 * - 单步最大变化量必须是非负有限数，且不超过安全区间宽度；
 * - 约束类型只能是 hard / soft。
 * 返回人话错误串；通过返回 null。未出现在 params 里的列不校验（隔离更新语义）。
 */
export function validateFieldDictionaryRanges(params: UpsertFieldParams): string | null {
  const num = (v: unknown): number | null | 'bad' => {
    if (v === undefined || v === null || v === '') return null;
    const n = typeof v === 'number' ? v : Number.NaN;
    return Number.isFinite(n) ? n : 'bad';
  };
  const sMin = num(params.safe_range_min), sMax = num(params.safe_range_max);
  const nMin = num(params.normal_range_min), nMax = num(params.normal_range_max);
  const step = num(params.max_step_change);
  if ([sMin, sMax, nMin, nMax, step].includes('bad')) return '区间和步长必须是有限数字';
  if ((sMin === null) !== (sMax === null)) return '安全区间须同时填写下界和上界，或者都留空（只填一端会让该字段在流水线里被判为配置无效）';
  if (sMin !== null && sMax !== null && !((sMin as number) < (sMax as number))) return '安全下界必须小于安全上界';
  if ((nMin === null) !== (nMax === null)) return '正常区间须同时填写下界和上界，或者都留空';
  if (nMin !== null && nMax !== null) {
    if ((nMin as number) > (nMax as number)) return '正常区间下界不能大于上界';
    if (sMin !== null && sMax !== null && ((nMin as number) < (sMin as number) || (nMax as number) > (sMax as number))) return '正常区间必须落在安全区间之内';
  }
  if (step !== null) {
    if ((step as number) < 0) return '单步最大变化量不能为负数';
    if (sMin !== null && sMax !== null && (step as number) > (sMax as number) - (sMin as number)) return '单步最大变化量不能超过安全区间的宽度';
  }
  if (params.constraint_type !== undefined && params.constraint_type !== null && !['hard', 'soft'].includes(params.constraint_type)) {
    return '约束类型只能是「拦截（hard）」或「仅提示（soft）」';
  }
  return null;
}

/** V6.0 D1：variable_type 建议枚举（§4.1），非法值直接阻断（不仅警告）。 */
export const VARIABLE_TYPE_ENUM = [
  'Quantity', 'Flow', 'Property', 'State', 'Quality', 'Energy', 'Price', 'Economic', 'Derived',
] as const;

/** V6.0 D1：variable_role 建议枚举（§4.1）。 */
export const VARIABLE_ROLE_ENUM = [
  'MV', 'CV', 'DV', 'SV', 'QV', 'MVL', 'EV', 'DERIVED',
] as const;

// ── P0：节点-测点绑定类型 ────────────────────────────────────────────────────

export interface GraphNodeMetric {
  id: number;
  node_id: string;
  field_code: string;
  // 以下字段由 JOIN field_dictionary 补全
  field_name: string;
  unit: string | null;
  data_type: string;
  standard_field_type: string | null;
  sensitivity_level: string;
  safe_range_min: number | null;
  safe_range_max: number | null;
  sort_order: number;
  is_external_send: number;
  /** P0-C：上次标定/校验日期（ISO，可空） */
  calibration_date: string | null;
  created_at: string;
  // V6.0 D1：变量语义只读摘要——全部从 field_dictionary JOIN 读出，节点绑定表本身不存一份
  // （全局裁定 5：不建平行真相源），此处只是展示，无对应写路径。
  /** D1：工业变量类型（只读摘要） */
  variable_type: string | null;
  /** D1：变量角色（只读摘要） */
  variable_role: string | null;
  /** D1：1=可操纵变量（只读摘要） */
  is_manipulable: number;
  /** D1：1=允许作为 ML 输入特征（只读摘要） */
  can_ml_input: number;
  /** D1：1=允许作为经济核算输入（只读摘要） */
  can_econ_input: number;
  /** D1：正常操作范围下界（只读摘要） */
  normal_range_min: number | null;
  /** D1：正常操作范围上界（只读摘要） */
  normal_range_max: number | null;
  /** D1：单步最大允许变化量（只读摘要） */
  max_step_change: number | null;
  // V6.2 I3：测点契约只读摘要（事实仍在 field_dictionary）
  process_code: string | null;
  semantic_id: string | null;
  quantity_kind: string;
  canonical_unit: string | null;
  value_semantics: string;
  instrument_role: string;
  decision_role: string;
  sampling_period_s: number | null;
  installation_position: string | null;
  instrument_range_min: number | null;
  instrument_range_max: number | null;
  calibration_valid_from: string | null;
  calibration_valid_until: string | null;
  measurement_status: string;
  mapping_status: string;
  mapping_confidence: number;
}

export interface BindMetricParams {
  node_id: string;
  field_code: string;
  sort_order?: number;
  is_external_send?: number;
  /** P0-C：上次标定/校验日期（ISO，可空） */
  calibration_date?: string | null;
}

export interface BatchPositionUpdate {
  node_id: string;
  x: number;
  y: number;
}

export interface AddEdgeParams {
  fromNode: string;
  toNode: string;
  edgeType?: EdgeType;
  /** Phase 8-T1：管线介质名称 */
  medium?: string | null;
  /** Phase 8-T1：额定压力 MPa */
  designPressure?: number | null;
  /** Phase 8-T1：额定温度 °C */
  designTemperature?: number | null;
  flowQuantity?: number | null;
  flowUnit?: string | null;
  designParamsJson?: string | null;
  isFeedbackLoop?: boolean;
  /** P0-A2：源节点端口 */
  fromPort?: string | null;
  /** P0-A2：目标节点端口 */
  toPort?: string | null;
  /** P0-D4：边绑定的流量字段 field_code */
  linkedFlowFieldCode?: string | null;
}

/** V6.1 X2：DXF 候选节点。tempId 仅用于本次提交内解析，不写入数据库。 */
export interface DxfCommitNodeParams extends AddNodeParams {
  tempId: string;
}

/** V6.1 X2：DXF 候选边。端点只能引用同一 payload 中的节点 tempId。 */
export interface DxfCommitEdgeParams extends Omit<AddEdgeParams, 'fromNode' | 'toNode'> {
  fromTempId: string;
  toTempId: string;
}

export interface DxfBatchCommitResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  tempIdToNodeId: Record<string, string>;
  auditId?: number;
}

/**
 * 在 DXF 业务写入尚未提交时执行的同步回调。
 * 回调抛错会让节点、边和回调中的同库写入全部回滚。
 */
export type DxfTransactionalAuditWriter = (result: DxfBatchCommitResult) => number | void;

export interface UpdateEdgeParams {
  edgeType?: EdgeType;
  /** Phase 8-T1：管线介质名称 */
  medium?: string | null;
  /** Phase 8-T1：额定压力 MPa */
  designPressure?: number | null;
  /** Phase 8-T1：额定温度 °C */
  designTemperature?: number | null;
  flowQuantity?: number | null;
  flowUnit?: string | null;
  designParamsJson?: string | null;
  isFeedbackLoop?: boolean;
  /** P0-A2：源节点端口 */
  fromPort?: string | null;
  /** P0-A2：目标节点端口 */
  toPort?: string | null;
  /** P0-D4：边绑定的流量字段 field_code */
  linkedFlowFieldCode?: string | null;
}

// ─── Repository ──────────────────────────────────────────────────────────────

export class GraphRepository {

  // ── 节点 CRUD ─────────────────────────────────────────────────────────────

  /**
   * 新增节点，自动生成 UUID node_id。
   * @returns 已写入的节点完整记录
   */
  addNode(params: AddNodeParams): GraphNode {
    const db = getDatabase();
    const nodeId = uuidv4();
    db.prepare(`
      INSERT INTO cp_graph_nodes
        (node_id, node_type, display_name, node_code, parent_area_code, parent_stage_code,
         x, y, z, physical_constraints_json, unit, linked_field_code,
         equipment_class, class_attrs_json, process_code,
         is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'), datetime('now'))
    `).run(
      nodeId,
      params.nodeType ?? 'unit',
      params.displayName,
      params.nodeCode ?? null,
      params.parentAreaCode ?? null,
      params.parentStageCode ?? null,
      params.x ?? 0,
      params.y ?? 0,
      params.z ?? 0,
      params.physicalConstraintsJson ?? null,
      params.unit ?? null,
      params.linkedFieldCode ?? null,
      params.equipmentClass ?? null,
      params.classAttrsJson ?? null,
      params.processCode ?? null,
    );
    return this.getNode(nodeId) as GraphNode;
  }

  /**
   * 按 node_id 查询单个节点（含已软删除的记录）。
   */
  getNode(nodeId: string): GraphNode | null {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM cp_graph_nodes WHERE node_id = ?'
    ).get(nodeId) as GraphNode | null;
  }

  /**
   * 更新节点字段（仅活跃节点可更新）。
   * 只更新 params 中非 undefined 的字段，其余保持不变。
   * @returns 是否成功更新（找不到或已软删除时返回 false）
   */
  updateNode(nodeId: string, params: UpdateNodeParams): boolean {
    const db = getDatabase();
    const sets: string[] = ["updated_at = datetime('now')"];
    const vals: unknown[] = [];

    if (params.nodeType !== undefined)                { sets.push('node_type = ?');                vals.push(params.nodeType); }
    if (params.displayName !== undefined)             { sets.push('display_name = ?');             vals.push(params.displayName); }
    if (params.nodeCode !== undefined)                { sets.push('node_code = ?');                vals.push(params.nodeCode); }
    if (params.parentAreaCode !== undefined)          { sets.push('parent_area_code = ?');         vals.push(params.parentAreaCode); }
    if (params.parentStageCode !== undefined)         { sets.push('parent_stage_code = ?');        vals.push(params.parentStageCode); }
    if (params.x !== undefined)                       { sets.push('x = ?');                        vals.push(params.x); }
    if (params.y !== undefined)                       { sets.push('y = ?');                        vals.push(params.y); }
    if (params.z !== undefined)                       { sets.push('z = ?');                        vals.push(params.z); }
    if (params.physicalConstraintsJson !== undefined) { sets.push('physical_constraints_json = ?'); vals.push(params.physicalConstraintsJson); }
    if (params.unit !== undefined)                    { sets.push('unit = ?');                     vals.push(params.unit); }
    if (params.linkedFieldCode !== undefined)         { sets.push('linked_field_code = ?');        vals.push(params.linkedFieldCode); }
    if (params.equipmentClass !== undefined)          { sets.push('equipment_class = ?');           vals.push(params.equipmentClass); }
    if (params.classAttrsJson !== undefined)          { sets.push('class_attrs_json = ?');          vals.push(params.classAttrsJson); }
    if (params.processCode !== undefined)             { sets.push('process_code = ?');              vals.push(params.processCode); }

    vals.push(nodeId);
    const result = db.prepare(
      `UPDATE cp_graph_nodes SET ${sets.join(', ')} WHERE node_id = ? AND is_active = 1`
    ).run(...vals as Parameters<typeof db.prepare>);
    return result.changes > 0;
  }

  /**
   * 软删除节点（is_active → 0）。关联的边不会被级联软删除，
   * 但 getSubgraph / listAllEdges 均过滤 is_active=1，故不影响正常查询。
   */
  softDeleteNode(nodeId: string): boolean {
    const db = getDatabase();
    // Q-147：同事务清掉该节点的测点绑定，否则字段会永远显示「已被其他节点占用」且无处解绑
    return db.transaction(() => {
      const result = db.prepare(
        "UPDATE cp_graph_nodes SET is_active = 0, updated_at = datetime('now') WHERE node_id = ?"
      ).run(nodeId);
      if (result.changes > 0) {
        db.prepare('DELETE FROM cp_graph_node_metrics WHERE node_id = ?').run(nodeId);
      }
      return result.changes > 0;
    })();
  }

  /**
   * 列出活跃节点（is_active=1），按创建时间升序。
   * @param processCode 可选工艺过滤，不传时返回全量节点。
   */
  listAllNodes(processCode?: string): GraphNode[] {
    const db = getDatabase();
    if (processCode) {
      return db.prepare(
        'SELECT * FROM cp_graph_nodes WHERE is_active = 1 AND process_code = ? ORDER BY created_at ASC'
      ).all(processCode) as GraphNode[];
    }
    return db.prepare(
      'SELECT * FROM cp_graph_nodes WHERE is_active = 1 ORDER BY created_at ASC'
    ).all() as GraphNode[];
  }

  /**
   * 阶段 A：列出所有已注册工艺定义（process_defs 表），按 sort_order 升序。
   */
  listProcesses(): Array<{ process_code: string; process_name: string; industry: string | null; sort_order: number }> {
    const db = getDatabase();
    try {
      return db.prepare(
        'SELECT process_code, process_name, industry, sort_order FROM process_defs ORDER BY sort_order ASC, process_name ASC'
      ).all() as Array<{ process_code: string; process_name: string; industry: string | null; sort_order: number }>;
    } catch {
      return [];
    }
  }

  /**
   * P0-A2：查询节点所属类目的可用端口列表。
   * 节点无类目或类目无 ports_json 时返回 null（表示不限制端口）。
   */
  getNodePorts(nodeId: string): string[] | null {
    const db = getDatabase();
    const row = db.prepare(`
      SELECT ecd.ports_json
      FROM cp_graph_nodes n
      JOIN equipment_class_defs ecd ON ecd.class_code = n.equipment_class
      WHERE n.node_id = ? AND n.is_active = 1 AND ecd.is_active = 1
    `).get(nodeId) as { ports_json: string | null } | undefined;
    if (!row?.ports_json) return null;
    try {
      const ports = JSON.parse(row.ports_json);
      return Array.isArray(ports) ? (ports as string[]) : null;
    } catch { return null; }
  }

  // ── 边 CRUD ───────────────────────────────────────────────────────────────

  /**
   * 新增边，自动生成 UUID edge_id。
   * @throws 若 from_node 或 to_node 在 cp_graph_nodes 中不存在（外键约束）
   */
  addEdge(params: AddEdgeParams): GraphEdge {
    const db = getDatabase();
    const edgeId = uuidv4();
    db.prepare(`
      INSERT INTO cp_graph_edges
        (edge_id, from_node, to_node, edge_type,
         medium, design_pressure, design_temperature,
         flow_quantity, flow_unit, design_params_json,
         is_feedback_loop, from_port, to_port, linked_flow_field_code,
         is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'), datetime('now'))
    `).run(
      edgeId,
      params.fromNode,
      params.toNode,
      params.edgeType ?? 'material',
      params.medium ?? null,
      params.designPressure ?? null,
      params.designTemperature ?? null,
      params.flowQuantity ?? null,
      params.flowUnit ?? null,
      params.designParamsJson ?? null,
      params.isFeedbackLoop ? 1 : 0,
      params.fromPort ?? null,
      params.toPort ?? null,
      params.linkedFlowFieldCode ?? null,
    );
    return this.getEdge(edgeId) as GraphEdge;
  }

  /**
   * 按 edge_id 查询单条边（含已软删除）。
   */
  getEdge(edgeId: string): GraphEdge | null {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM cp_graph_edges WHERE edge_id = ?'
    ).get(edgeId) as GraphEdge | null;
  }

  /**
   * 更新边字段（仅活跃边可更新）。
   */
  updateEdge(edgeId: string, params: UpdateEdgeParams): boolean {
    const db = getDatabase();
    const sets: string[] = ["updated_at = datetime('now')"];
    const vals: unknown[] = [];

    if (params.edgeType !== undefined)          { sets.push('edge_type = ?');          vals.push(params.edgeType); }
    if (params.medium !== undefined)            { sets.push('medium = ?');             vals.push(params.medium); }
    if (params.designPressure !== undefined)    { sets.push('design_pressure = ?');    vals.push(params.designPressure); }
    if (params.designTemperature !== undefined) { sets.push('design_temperature = ?'); vals.push(params.designTemperature); }
    if (params.flowQuantity !== undefined)      { sets.push('flow_quantity = ?');      vals.push(params.flowQuantity); }
    if (params.flowUnit !== undefined)          { sets.push('flow_unit = ?');          vals.push(params.flowUnit); }
    if (params.designParamsJson !== undefined)  { sets.push('design_params_json = ?'); vals.push(params.designParamsJson); }
    if (params.isFeedbackLoop !== undefined)    { sets.push('is_feedback_loop = ?');   vals.push(params.isFeedbackLoop ? 1 : 0); }
    if (params.fromPort !== undefined)          { sets.push('from_port = ?');          vals.push(params.fromPort); }
    if (params.toPort !== undefined)            { sets.push('to_port = ?');            vals.push(params.toPort); }
    if (params.linkedFlowFieldCode !== undefined) { sets.push('linked_flow_field_code = ?'); vals.push(params.linkedFlowFieldCode); }

    vals.push(edgeId);
    const result = db.prepare(
      `UPDATE cp_graph_edges SET ${sets.join(', ')} WHERE edge_id = ? AND is_active = 1`
    ).run(...vals as Parameters<typeof db.prepare>);
    return result.changes > 0;
  }

  /** Q-150：查同端点同方向同类型的活动边（建线查重 / 改类型查重）。 */
  findActiveEdge(fromNode: string, toNode: string, edgeType: string): GraphEdge | null {
    const db = getDatabase();
    return (db.prepare(
      'SELECT * FROM cp_graph_edges WHERE from_node = ? AND to_node = ? AND edge_type = ? AND is_active = 1 LIMIT 1'
    ).get(fromNode, toNode, edgeType) as GraphEdge | undefined) ?? null;
  }

  /**
   * 软删除边（is_active → 0）。
   */
  softDeleteEdge(edgeId: string): boolean {
    const db = getDatabase();
    const result = db.prepare(
      "UPDATE cp_graph_edges SET is_active = 0, updated_at = datetime('now') WHERE edge_id = ?"
    ).run(edgeId);
    return result.changes > 0;
  }

  /**
   * 列出全部活跃边（is_active=1），按创建时间升序。
   */
  listAllEdges(): GraphEdge[] {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM cp_graph_edges WHERE is_active = 1 ORDER BY created_at ASC'
    ).all() as GraphEdge[];
  }

  // ── 子图 BFS（WITH RECURSIVE CTE）──────────────────────────────────────────

  /**
   * 提取以 anchorNodeId 为中心的子图：
   *   - 向上游追溯 upDepth 层（逆边方向，找谁输入到 anchor）
   *   - 向下游延伸 downDepth 层（顺边方向，找 anchor 输出到哪）
   *
   * 使用 SQLite WITH RECURSIVE 双向 BFS，无需 Neo4j 等图数据库。
   * 适用于 Phase 5.4 GraphRAG：提取异常工况子图序列化为 YAML 注入 LLM。
   *
   * @param anchorNodeId  异常节点 ID（BFS 起点）
   * @param upDepth       上游追溯深度（默认 2，GraphRAG 推荐值）
   * @param downDepth     下游延伸深度（默认 1，GraphRAG 推荐值）
   * @returns             Subgraph（含所有子图节点 + 子图内部边）
   */
  getSubgraph(anchorNodeId: string, upDepth = 2, downDepth = 1): Subgraph {
    const db = getDatabase();

    // ── 阶段1：单次 CTE 收集子图节点 ID 集合 ────────────────────────────────
    //
    // 关键设计决策：
    //   1. UNION（非 UNION ALL）：SQLite WITH RECURSIVE + UNION 每轮自动对结果集去重，
    //      同一 node_id 只会被加入工作表一次，天然实现真 BFS 语义，
    //      在有回环边（is_feedback_loop=1）的图上不会无限循环，也不会指数级膨胀。
    //   2. 单次 CTE：原实现需跑两遍相同 CTE（一次取节点、一次取边），
    //      改为先取 node_id 集合，再用应用层 IN 子句查边，CTE 计算量减半。
    //   3. depth 上限：IPC 层已将 upDepth/downDepth 限制在 [0, 5]，此处作为双重保障。
    //
    // 参数顺序：anchorId, upDepth, anchorId, downDepth, anchorId
    const nodeIdRows = db.prepare(`
      WITH RECURSIVE
        upstream(node_id, depth) AS (
          SELECT e.from_node, 1
          FROM cp_graph_edges e
          WHERE e.to_node = ? AND e.is_active = 1
          UNION
          SELECT e.from_node, u.depth + 1
          FROM cp_graph_edges e
          JOIN upstream u ON e.to_node = u.node_id
          WHERE e.is_active = 1 AND u.depth < ?
        ),
        downstream(node_id, depth) AS (
          SELECT e.to_node, 1
          FROM cp_graph_edges e
          WHERE e.from_node = ? AND e.is_active = 1
          UNION
          SELECT e.to_node, d.depth + 1
          FROM cp_graph_edges e
          JOIN downstream d ON e.from_node = d.node_id
          WHERE e.is_active = 1 AND d.depth < ?
        ),
        all_node_ids(node_id) AS (
          SELECT ? AS node_id
          UNION SELECT node_id FROM upstream
          UNION SELECT node_id FROM downstream
        )
      SELECT node_id FROM all_node_ids
    `).all(anchorNodeId, upDepth, anchorNodeId, downDepth, anchorNodeId) as Array<{ node_id: string }>;

    if (nodeIdRows.length === 0) {
      return { anchor_node_id: anchorNodeId, nodes: [], edges: [] };
    }

    const nodeIdSet = nodeIdRows.map(r => r.node_id);

    // ── 阶段2：按 node_id 集合批量查节点（活跃节点） ─────────────────────────
    const placeholders = nodeIdSet.map(() => '?').join(',');
    const nodes = db.prepare(
      `SELECT * FROM cp_graph_nodes WHERE node_id IN (${placeholders}) AND is_active = 1`
    ).all(...nodeIdSet) as GraphNode[];

    // ── 阶段3：查子图内部边（两端均在集合内的活跃边） ────────────────────────
    // 双 IN 条件直接命中 idx_cp_graph_edges_from + idx_cp_graph_edges_to 复合索引，
    // 无需重跑 CTE，O(|E_sub|) 扫描。
    const edges = db.prepare(`
      SELECT * FROM cp_graph_edges
      WHERE from_node IN (${placeholders})
        AND to_node   IN (${placeholders})
        AND is_active = 1
    `).all(...nodeIdSet, ...nodeIdSet) as GraphEdge[];

    return { anchor_node_id: anchorNodeId, nodes, edges };
  }

  // ── Phase 10：DXF 批量导入 ──────────────────────────────────────────────────

  /**
   * 批量插入节点（用于 DXF 人工确认后一次性写库）。
   * 在单个事务中执行，全部成功或全部回滚。
   *
   * @param nodes 节点参数数组（不包含 node_id，由 addNode 内部生成 UUID）
   * @returns 成功写入的节点列表（含 node_id）
   */
  batchInsertNodes(nodes: AddNodeParams[]): GraphNode[] {
    const db = getDatabase();
    const inserted: GraphNode[] = [];
    const txn = db.transaction(() => {
      for (const params of nodes) {
        const node = this.addNode(params);
        inserted.push(node);
      }
    });
    txn();
    return inserted;
  }

  /**
   * 批量插入边（用于 DXF 人工确认后一次性写库）。
   * @param edges 边参数数组（fromNode/toNode 使用 batchInsertNodes 返回的 node_id）
   * @returns 成功写入的边列表
   */
  batchInsertEdges(edges: AddEdgeParams[]): GraphEdge[] {
    const db = getDatabase();
    const inserted: GraphEdge[] = [];
    const txn = db.transaction(() => {
      for (const params of edges) {
        // 仅插入两端节点均存在的边
        const fromExists = this.getNode(params.fromNode);
        const toExists   = this.getNode(params.toNode);
        if (fromExists && toExists) {
          const edge = this.addEdge(params);
          inserted.push(edge);
        }
      }
    });
    txn();
    return inserted;
  }

  /**
   * DXF 单事务原子提交：节点和边在同一 SQLite 事务中写入，任一失败整体回滚，
   * 防止节点已提交而边写入失败导致孤立节点的问题。V6.1 X2 的候选边只接收
   * tempId 引用并在事务内解析；writeAudit 同步回调也属于同一提交语义。
   *
   * @param nodeParams 节点参数数组；X2 调用携带唯一 tempId
   * @param edgeParams X2 候选边携带 fromTempId/toTempId；旧调用的真实 ID 形式暂兼容
   * @param writeAudit 事务内审计回调，抛错即整体回滚
   */
  batchCommitDxf(
    nodeParams: Array<AddNodeParams | DxfCommitNodeParams>,
    edgeParams: Array<AddEdgeParams | DxfCommitEdgeParams>,
    writeAudit?: DxfTransactionalAuditWriter,
  ): DxfBatchCommitResult {
    const db = getDatabase();
    return db.transaction((): DxfBatchCommitResult => {
      const insertedNodes: GraphNode[] = [];
      const insertedEdges: GraphEdge[] = [];
      const tempIdToNodeId: Record<string, string> = Object.create(null) as Record<string, string>;

      // 映射先做唯一性校验，避免重复 tempId 在插入一半后才被覆盖。
      const seenTempIds = new Set<string>();
      for (const p of nodeParams) {
        if (!('tempId' in p)) continue; // 旧调用兼容；X2 服务始终提供 tempId
        if (seenTempIds.has(p.tempId)) {
          throw new Error(`DXF 节点临时 ID 重复：${p.tempId}`);
        }
        seenTempIds.add(p.tempId);
      }

      for (const p of nodeParams) {
        const node = this.addNode(p);
        insertedNodes.push(node);
        if ('tempId' in p) {
          tempIdToNodeId[p.tempId] = node.node_id;
        }
      }

      for (const p of edgeParams) {
        let resolved: AddEdgeParams;
        if ('fromTempId' in p) {
          const fromNode = tempIdToNodeId[p.fromTempId];
          const toNode = tempIdToNodeId[p.toTempId];
          if (!fromNode || !toNode) {
            throw new Error(
              `DXF 边端点无法解析：${p.fromTempId} -> ${p.toTempId}`,
            );
          }
          const {
            fromTempId: _fromTempId,
            toTempId: _toTempId,
            ...edgeFields
          } = p;
          resolved = { ...edgeFields, fromNode, toNode };
        } else {
          resolved = p;
        }

        const fromExists = this.getNode(resolved.fromNode);
        const toExists = this.getNode(resolved.toNode);
        if (!fromExists || fromExists.is_active !== 1 || !toExists || toExists.is_active !== 1) {
          throw new Error(
            `DXF 边端点不存在或未启用：${resolved.fromNode} -> ${resolved.toNode}`,
          );
        }
        insertedEdges.push(this.addEdge(resolved));
      }

      const result: DxfBatchCommitResult = {
        nodes: insertedNodes,
        edges: insertedEdges,
        tempIdToNodeId,
      };
      const auditId = writeAudit?.(result);
      if (typeof auditId === 'number') result.auditId = auditId;
      return result;
    })();
  }

  // ── 统计信息 ────────────────────────────────────────────────────────────────

  /**
   * 返回图谱中活跃节点数和活跃边数（供 Phase 5.5 旧表退役条件检查）。
   */
  getStats(): { nodeCount: number; edgeCount: number } {
    const db = getDatabase();
    const nodeCount = (db.prepare(
      'SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE is_active = 1'
    ).get() as { n: number }).n;
    const edgeCount = (db.prepare(
      'SELECT COUNT(*) AS n FROM cp_graph_edges WHERE is_active = 1'
    ).get() as { n: number }).n;
    return { nodeCount, edgeCount };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // CogniGraph Builder Phase 0 — 字段字典 + 节点-测点绑定 + 批量坐标
  // ═══════════════════════════════════════════════════════════════════════════

  // ── 字段字典 CRUD ────────────────────────────────────────────────────────────

  /**
   * Upsert 字段字典条目。field_code 全局唯一（§3）。
   * 若 field_code 已存在则更新（除 field_code 本身外所有字段），否则插入。
   * 在 IPC 层对"rename field_code"场景额外做唯一性校验。
   */
  upsertField(params: UpsertFieldParams): FieldDictionaryEntry {
    const db = getDatabase();
    return db.transaction(() => this.upsertFieldAtomic(params))();
  }

  /**
   * B1-1：字典宽表批量原子保存 + 工艺作用域保护 + 生产证据快照精准失效。
   * - 新建字段显式写入目标 process_code；
   * - 跨工艺撞码保留原工艺字段并自动命名空间化为 `${process_code}__${raw}`；
   * - 旧全局字段（process_code IS NULL）绝不被批量保存劫持为某个具体工艺；
   * - 未指定目标工艺时不清空既有非空 process_code；
   * - 仅精准失效受本次实际变更字段与依赖工艺影响的 ACTIVE / VALID 生产证据快照，
   *   无法精确判定时保守失效并记录原因。
   */
  batchUpsertFields(params: BatchUpsertFieldsParams): BatchUpsertFieldsResult {
    const db = getDatabase();
    const batchProcessCode = typeof params.process_code === 'string' && params.process_code.trim()
      ? params.process_code.trim()
      : null;

    type ChangedEntry = {
      fieldCode: string;
      oldProcessCode: string | null;
      newProcessCode: string | null;
    };

    const normalizeVal = (v: unknown): unknown => (v === undefined ? null : v);
    const snapshotFieldCols = (row: Record<string, unknown> | undefined) => ({
      field_name: normalizeVal(row?.field_name),
      unit: normalizeVal(row?.unit),
      safe_range_min: normalizeVal(row?.safe_range_min),
      safe_range_max: normalizeVal(row?.safe_range_max),
      repeatability_r: normalizeVal(row?.repeatability_r),
      test_method: normalizeVal(row?.test_method),
      description: normalizeVal(row?.description),
      process_code: normalizeVal(row?.process_code),
    });
    const isFieldChanged = (
      before: Record<string, unknown> | undefined,
      after: Record<string, unknown>,
    ): boolean => {
      if (!before) return true;
      const b = snapshotFieldCols(before);
      const a = snapshotFieldCols(after);
      return (Object.keys(a) as Array<keyof typeof a>).some(k => !Object.is(b[k], a[k]));
    };

    return db.transaction((): BatchUpsertFieldsResult => {
      let savedCount = 0;
      const savedFieldCodes: string[] = [];
      const renamedCodes: BatchUpsertRename[] = [];
      const changedEntries: ChangedEntry[] = [];

      const selectField = db.prepare('SELECT * FROM field_dictionary WHERE field_code = ?');

      for (const item of params.items) {
        if (item.safe_range_min != null && item.safe_range_max != null && item.safe_range_min > item.safe_range_max) {
          throw new Error(`字段 ${item.field_code} 区间不合法：下限不能大于上限`);
        }
        const itemProcessCode = typeof item.process_code === 'string' && item.process_code.trim()
          ? item.process_code.trim()
          : null;
        if (itemProcessCode && batchProcessCode && itemProcessCode !== batchProcessCode) {
          throw new Error(`字段 ${item.field_code} 工艺归属（${itemProcessCode}）与当前目标工艺（${batchProcessCode}）不一致`);
        }
        const targetProcessCode = itemProcessCode ?? batchProcessCode;

        const existing = selectField.get(item.field_code) as Record<string, unknown> | undefined;
        const existingProcessCode = existing && typeof existing.process_code === 'string' && existing.process_code.trim()
          ? existing.process_code.trim()
          : null;

        // 确定实际写入的编码与变更前快照（跨工艺撞码时比较对象必须是命名空间行，避免误把原工艺纳入失效范围）。
        let intendedCode = item.field_code;
        let processCodeArg: string | null | undefined;
        if (!existing) {
          processCodeArg = targetProcessCode;
        } else if (existingProcessCode === null) {
          // 旧全局字段：保留 process_code 为 NULL，绝不被当前工艺劫持。
          processCodeArg = undefined;
        } else if (targetProcessCode === null) {
          // 未指定目标工艺：保留既有非空工艺归属，绝不清零。
          processCodeArg = undefined;
        } else if (targetProcessCode === existingProcessCode) {
          processCodeArg = targetProcessCode;
        } else {
          // 跨工艺撞码：交由 upsertFieldAtomic 自动命名空间化为 `${targetProcessCode}__${raw}`。
          intendedCode = `${targetProcessCode}__${item.field_code}`;
          processCodeArg = targetProcessCode;
        }

        const beforeRow = (intendedCode === item.field_code
          ? existing
          : selectField.get(intendedCode) as Record<string, unknown> | undefined);
        const beforeProcessCode = beforeRow && typeof beforeRow.process_code === 'string' && beforeRow.process_code.trim()
          ? beforeRow.process_code.trim()
          : null;

        const upsertInput: UpsertFieldParams = {
          field_code: item.field_code,
          field_name: item.field_name,
          unit: item.unit,
          safe_range_min: item.safe_range_min,
          safe_range_max: item.safe_range_max,
          repeatability_r: item.repeatability_r,
          test_method: item.test_method,
          description: item.description,
          ...(processCodeArg !== undefined ? { process_code: processCodeArg } : {}),
        };
        const saved = this.upsertFieldAtomic(upsertInput);
        savedFieldCodes.push(saved.field_code);
        savedCount++;

        if (saved.field_code !== item.field_code && targetProcessCode && existingProcessCode) {
          renamedCodes.push({
            rawCode: item.field_code,
            savedCode: saved.field_code,
            processCode: targetProcessCode,
            existingProcessCode,
          });
        }

        const afterRow = saved as unknown as Record<string, unknown>;
        if (isFieldChanged(beforeRow, afterRow)) {
          const afterProcessCode = typeof afterRow.process_code === 'string' && afterRow.process_code.trim()
            ? afterRow.process_code.trim()
            : null;
          changedEntries.push({
            fieldCode: saved.field_code,
            oldProcessCode: beforeRow ? beforeProcessCode : afterProcessCode,
            newProcessCode: afterProcessCode,
          });
        }
      }

      const invalidation = invalidateEvidenceSnapshotsForFieldBatch(db, changedEntries);
      return {
        savedCount,
        savedFieldCodes,
        renamedCodes,
        invalidatedSnapshots: invalidation.invalidatedSnapshots,
        invalidationReasons: invalidation.invalidationReasons,
      };
    })();
  }

  private upsertFieldAtomic(params: UpsertFieldParams): FieldDictionaryEntry {
    const db = getDatabase();
    const now = new Date().toISOString();
    // V6.0 D1：非法枚举阻断式报错（不允许仅警告，同 field_code 全局唯一性口径 §规则8）。
    if (params.variable_type != null && params.variable_type !== '' && !(VARIABLE_TYPE_ENUM as readonly string[]).includes(params.variable_type)) {
      throw new Error(`variable_type 非法枚举值：${params.variable_type}`);
    }
    if (params.variable_role != null && params.variable_role !== '' && !(VARIABLE_ROLE_ENUM as readonly string[]).includes(params.variable_role)) {
      throw new Error(`variable_role 非法枚举值：${params.variable_role}`);
    }
    // ── #38-A Layer 2（方案 B：命名空间前缀；field_code 仍全局唯一，规则 #8 不破）──────
    // 目标：允许两个工艺各有"同名"字段，又不打破 field_code 全局唯一这条全代码库铁律。
    // 做法：仅当 raw field_code 已被【另一具体工艺】占用时，把本次新建落为
    //   `${process_code}__${raw}` 命名空间码——杜绝 ON CONFLICT(field_code) 把另一工艺的
    //   字段静默劫持/改写（Layer 1 曾在此处把他工艺字段 process_code 覆盖成本工艺）。
    // 触发条件三者皆备：①本次写入带具体工艺；②该 raw code 已存在；③既有归属为不同的具体工艺。
    // 不触发的情形（保持既有行为，零回归）：
    //   · 同工艺再次 upsert（既有.process_code==本工艺，或本就是 `${pc}__` 前缀码）→ 原地更新，无双前缀；
    //   · 既有为未分类(process_code IS NULL，共享/本厂自建)→ 沿用 Layer 1「编辑即认领」语义；
    //   · 本次不带工艺（quick-create / 属性编辑 upsert）→ 不命名空间化。
    const owner = db.prepare('SELECT process_code FROM field_dictionary WHERE field_code = ?');
    const existing = owner.get(params.field_code) as { process_code: string | null } | undefined;
    if (params.process_code && existing?.process_code && existing.process_code !== params.process_code) {
      const scopedCode = `${params.process_code}__${params.field_code}`;
      const scoped = owner.get(scopedCode) as { process_code: string | null } | undefined;
      // 自动生成的编码不是显式编辑目标，不可认领同名共享字段或覆盖第三方工艺。
      if (scoped && scoped.process_code !== params.process_code) {
        throw new Error(`字段编码冲突：${scopedCode} 已被占用，请更换字段编码`);
      }
      params = { ...params, field_code: scopedCode };
    }
    // Q203：首个行镜像即最终归属，避免触发器将暂态 NULL 误判为全局共享。
    // 未传工艺时保留原值；显式 null 清空。发生命名空间切换时工艺必已显式指定。
    const processCode = params.process_code === undefined ? existing?.process_code ?? null : params.process_code;
    const invalidatedR = invalidatedRepeatabilityNote(db, params.field_code, params.unit ?? undefined);
    db.prepare(`
      INSERT INTO field_dictionary
        (field_code, field_name, unit, data_type, field_category, standard_field_type,
         sensitivity_level, masking_required, safe_range_min, safe_range_max,
         constraint_type, description, process_code, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(field_code) DO UPDATE SET
        process_code        = excluded.process_code,
        field_name          = excluded.field_name,
        unit                = COALESCE(excluded.unit,                field_dictionary.unit),
        field_category      = COALESCE(excluded.field_category,      field_dictionary.field_category),
        standard_field_type = COALESCE(excluded.standard_field_type, field_dictionary.standard_field_type),
        safe_range_min      = COALESCE(excluded.safe_range_min,       field_dictionary.safe_range_min),
        safe_range_max      = COALESCE(excluded.safe_range_max,       field_dictionary.safe_range_max),
        description         = COALESCE(excluded.description,          field_dictionary.description),
        updated_at          = excluded.updated_at
        -- 注：data_type / sensitivity_level / masking_required / constraint_type 这四列
        -- 在 INSERT VALUES 里带非空默认（'number'/'medium'/0/'soft'），若仍写进 DO UPDATE SET，
        -- 任何"不带该参数"的 upsert（统一字段编辑器/quick-create 等）都会把既有值静默重置成默认值
        -- （敏感度→medium 等，数据丢失）。故移出主语句，改为下方"显式传入才更新"的隔离写法，
        -- 与 is_steady_key / precision_abs / lag_minutes 等同口径。
    `).run(
      params.field_code,
      params.field_name,
      params.unit ?? null,
      params.data_type ?? 'number',
      params.field_category ?? null,
      params.standard_field_type ?? null,
      params.sensitivity_level ?? 'medium',
      params.masking_required ?? 0,
      params.safe_range_min ?? null,
      params.safe_range_max ?? null,
      params.constraint_type ?? 'soft',
      params.description ?? null,
      processCode,
      now, now,
    );
    // P0-B1：is_steady_key 不参与上方 upsert（避免"不带该参数的 upsert 把标记
    // 静默清零"——quick-create 等多处调用 upsertField 不知道此字段的存在）。
    // 仅在显式传入时单独更新。
    if (params.is_steady_key !== undefined) {
      db.prepare('UPDATE field_dictionary SET is_steady_key = ? WHERE field_code = ?')
        .run(params.is_steady_key ? 1 : 0, params.field_code);
    }
    // P0-C：计量元数据三列同样隔离更新，防止 quick-create 路径清零用户已填写的精度/方法。
    if (params.precision_abs !== undefined) {
      db.prepare('UPDATE field_dictionary SET precision_abs = ? WHERE field_code = ?')
        .run(params.precision_abs ?? null, params.field_code);
    }
    if (params.test_method !== undefined) {
      db.prepare('UPDATE field_dictionary SET test_method = ? WHERE field_code = ?')
        .run(params.test_method ?? null, params.field_code);
    }
    // V6.8 S3-1：化验方法重复性同样隔离更新（不传不清零；只接受有限正数或 null，非法值抛错）。
    if (invalidatedR !== null) {
      setFieldRepeatability(db, params.field_code, null, invalidatedR);
    } else if (params.repeatability_r !== undefined || params.repeatability_note !== undefined) {
      setFieldRepeatability(db, params.field_code, params.repeatability_r, params.repeatability_note);
    }
    if (params.aliases_json !== undefined) {
      db.prepare('UPDATE field_dictionary SET aliases_json = ? WHERE field_code = ?')
        .run(params.aliases_json ?? null, params.field_code);
    }
    // P6-2：单调约束同样隔离更新，防止不带该参数的 upsert 把已配置的单调方向清零。
    if (params.monotonic_json !== undefined) {
      db.prepare('UPDATE field_dictionary SET monotonic_json = ? WHERE field_code = ?')
        .run(params.monotonic_json ?? null, params.field_code);
    }
    // P0-D3：时滞隔离更新，防止 quick-create 路径清零用户已配置的时滞。
    if (params.lag_minutes !== undefined) {
      const lag = Math.max(0, Math.round(Number(params.lag_minutes) || 0));
      db.prepare('UPDATE field_dictionary SET lag_minutes = ? WHERE field_code = ?')
        .run(lag, params.field_code);
    }
    // G6：物性四列隔离更新，防止不带这些参数的 upsert（如 quick-create）清零已配置的物性信息。
    if (params.fluid !== undefined) {
      db.prepare('UPDATE field_dictionary SET fluid = ? WHERE field_code = ?')
        .run(params.fluid ?? null, params.field_code);
    }
    if (params.phase_hint !== undefined) {
      db.prepare('UPDATE field_dictionary SET phase_hint = ? WHERE field_code = ?')
        .run(params.phase_hint ?? null, params.field_code);
    }
    if (params.is_computed !== undefined) {
      db.prepare('UPDATE field_dictionary SET is_computed = ? WHERE field_code = ?')
        .run(params.is_computed ? 1 : 0, params.field_code);
    }
    if (params.compute_expr !== undefined) {
      db.prepare('UPDATE field_dictionary SET compute_expr = ? WHERE field_code = ?')
        .run(params.compute_expr ?? null, params.field_code);
    }
    // 这四列带非空默认（见上 ON CONFLICT 注释），编辑时只在"显式传入"才更新，防止静默重置成默认值。
    if (params.data_type !== undefined) {
      db.prepare('UPDATE field_dictionary SET data_type = ? WHERE field_code = ?')
        .run(params.data_type ?? 'number', params.field_code);
    }
    if (params.sensitivity_level !== undefined) {
      db.prepare('UPDATE field_dictionary SET sensitivity_level = ? WHERE field_code = ?')
        .run(params.sensitivity_level ?? 'medium', params.field_code);
    }
    if (params.masking_required !== undefined) {
      db.prepare('UPDATE field_dictionary SET masking_required = ? WHERE field_code = ?')
        .run(params.masking_required ? 1 : 0, params.field_code);
    }
    if (params.constraint_type !== undefined) {
      db.prepare('UPDATE field_dictionary SET constraint_type = ? WHERE field_code = ?')
        .run(params.constraint_type ?? 'soft', params.field_code);
    }
    // V6.0 D1：变量语义 8 列同样隔离更新（不传不清零，与上方各高级属性同语义）；
    // 任一列被显式传入即视为一次语义编辑，metadata_version + 1（供下游缓存/血缘判断新鲜度）。
    let _d1Touched = false;
    if (params.variable_type !== undefined) {
      db.prepare('UPDATE field_dictionary SET variable_type = ? WHERE field_code = ?')
        .run(params.variable_type || null, params.field_code);
      _d1Touched = true;
    }
    if (params.variable_role !== undefined) {
      db.prepare('UPDATE field_dictionary SET variable_role = ? WHERE field_code = ?')
        .run(params.variable_role || null, params.field_code);
      _d1Touched = true;
    }
    if (params.is_manipulable !== undefined) {
      db.prepare('UPDATE field_dictionary SET is_manipulable = ? WHERE field_code = ?')
        .run(params.is_manipulable ? 1 : 0, params.field_code);
      _d1Touched = true;
    }
    if (params.can_ml_input !== undefined) {
      db.prepare('UPDATE field_dictionary SET can_ml_input = ? WHERE field_code = ?')
        .run(params.can_ml_input ? 1 : 0, params.field_code);
      _d1Touched = true;
    }
    if (params.can_econ_input !== undefined) {
      db.prepare('UPDATE field_dictionary SET can_econ_input = ? WHERE field_code = ?')
        .run(params.can_econ_input ? 1 : 0, params.field_code);
      _d1Touched = true;
    }
    if (params.normal_range_min !== undefined) {
      db.prepare('UPDATE field_dictionary SET normal_range_min = ? WHERE field_code = ?')
        .run(params.normal_range_min ?? null, params.field_code);
      _d1Touched = true;
    }
    if (params.normal_range_max !== undefined) {
      db.prepare('UPDATE field_dictionary SET normal_range_max = ? WHERE field_code = ?')
        .run(params.normal_range_max ?? null, params.field_code);
      _d1Touched = true;
    }
    if (params.max_step_change !== undefined) {
      db.prepare('UPDATE field_dictionary SET max_step_change = ? WHERE field_code = ?')
        .run(params.max_step_change ?? null, params.field_code);
      _d1Touched = true;
    }
    if (_d1Touched) {
      db.prepare('UPDATE field_dictionary SET metadata_version = metadata_version + 1 WHERE field_code = ?')
        .run(params.field_code);
    }
    return db.prepare(
      'SELECT * FROM field_dictionary WHERE field_code = ?'
    ).get(params.field_code) as FieldDictionaryEntry;
  }

  /** 读取单个字段字典条目，不存在返回 null。 */
  getField(fieldCode: string): FieldDictionaryEntry | null {
    const db = getDatabase();
    return (db.prepare(
      'SELECT * FROM field_dictionary WHERE field_code = ?'
    ).get(fieldCode) as FieldDictionaryEntry | undefined) ?? null;
  }

  /** 列出全部字段字典条目（可按 field_category 过滤）。 */
  /**
   * 列出字段字典条目。
   * @param category   可选，按 field_category 过滤。
   * @param processCode #38-A：可选，按所属工艺过滤——返回该工艺字段 + 未分类字段
   *                    （process_code IS NULL，本厂自建/历史遗留），不传则返回全部。
   */
  listFields(category?: string, processCode?: string | null): FieldDictionaryEntry[] {
    const db = getDatabase();
    const where: string[] = [];
    const args: unknown[] = [];
    if (category) { where.push('field_category = ?'); args.push(category); }
    if (processCode) { where.push('(process_code = ? OR process_code IS NULL)'); args.push(processCode); }
    const sql = 'SELECT * FROM field_dictionary'
      + (where.length ? ' WHERE ' + where.join(' AND ') : '')
      + ' ORDER BY field_code';
    return db.prepare(sql).all(...args) as FieldDictionaryEntry[];
  }

  /** 删除字段字典条目（同时解绑所有节点的该字段）。 */
  /** Q-088：字段的规范历史读数条数（改单位前判断「是否已有历史」）。 */
  countFieldHistoryReadings(fieldCode: string): number {
    const db = getDatabase();
    try {
      return Number((db.prepare(`
        SELECT COUNT(*) AS n FROM historian_observations o
        JOIN historian_field_keys k ON k.field_id = o.field_id WHERE k.field_code = ?
      `).get(fieldCode) as { n: number } | undefined)?.n ?? 0);
    } catch { return 0; }
  }

  deleteField(fieldCode: string): boolean {
    const db = getDatabase();
    db.transaction(() => {
      assertNoCanonicalFieldHistory(db, fieldCode);
      db.prepare('DELETE FROM cp_graph_node_metrics WHERE field_code = ?').run(fieldCode);
      deleteEmptyFieldHistoryKey(db, fieldCode);
      db.prepare('DELETE FROM field_dictionary WHERE field_code = ?').run(fieldCode);
    })();
    return true;
  }

  // ── 节点-测点绑定 ────────────────────────────────────────────────────────────

  /**
   * 绑定字段到节点（upsert）。
   * field_code 必须已存在于 field_dictionary，否则抛错（外键约束）。
   */
  bindMetric(params: BindMetricParams): GraphNodeMetric {
    const db = getDatabase();
    const now = new Date().toISOString();
    // Q-146：覆盖写按「传了才改」处理——
    //   · calibration_date：undefined=保留旧值，null/空串=显式清空，字符串=设置；
    //   · sort_order / is_external_send：未传则保留旧值（旧写法把排序号悄悄改回 0、外发标记改回 1）。
    db.transaction(() => {
      const existing = db.prepare('SELECT id FROM cp_graph_node_metrics WHERE node_id = ? AND field_code = ?')
        .get(params.node_id, params.field_code);
      if (!existing) {
        db.prepare(`
          INSERT INTO cp_graph_node_metrics (node_id, field_code, sort_order, is_external_send, calibration_date, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(params.node_id, params.field_code, params.sort_order ?? 0, params.is_external_send ?? 1,
          params.calibration_date || null, now);
        return;
      }
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (params.sort_order !== undefined) { sets.push('sort_order = ?'); vals.push(params.sort_order); }
      if (params.is_external_send !== undefined) { sets.push('is_external_send = ?'); vals.push(params.is_external_send); }
      if (params.calibration_date !== undefined) { sets.push('calibration_date = ?'); vals.push(params.calibration_date || null); }
      if (sets.length === 0) return;
      vals.push(params.node_id, params.field_code);
      db.prepare(`UPDATE cp_graph_node_metrics SET ${sets.join(', ')} WHERE node_id = ? AND field_code = ?`)
        .run(...vals as Parameters<typeof db.prepare>);
    })();
    return this._getNodeMetricRow(params.node_id, params.field_code);
  }

  /** 解绑节点上的某个字段测点。 */
  unbindMetric(nodeId: string, fieldCode: string): boolean {
    const db = getDatabase();
    const result = db.prepare(
      'DELETE FROM cp_graph_node_metrics WHERE node_id = ? AND field_code = ?'
    ).run(nodeId, fieldCode);
    return result.changes > 0;
  }

  /** 读取节点上所有绑定测点（JOIN field_dictionary 返回完整元数据）。 */
  listNodeMetrics(nodeId: string): GraphNodeMetric[] {
    const db = getDatabase();
    return db.prepare(`
      SELECT
        m.id, m.node_id, m.field_code, m.sort_order, m.is_external_send, m.calibration_date, m.created_at,
        d.field_name, d.unit, d.data_type, d.standard_field_type,
        d.sensitivity_level, d.safe_range_min, d.safe_range_max,
        d.variable_type, d.variable_role, d.is_manipulable, d.can_ml_input, d.can_econ_input,
         d.normal_range_min, d.normal_range_max, d.max_step_change,
         d.process_code, d.semantic_id, d.quantity_kind, d.canonical_unit,
         d.value_semantics, d.instrument_role, d.decision_role, d.sampling_period_s,
         d.installation_position, d.instrument_range_min, d.instrument_range_max,
         d.calibration_valid_from, d.calibration_valid_until, d.measurement_status,
         d.mapping_status, d.mapping_confidence
      FROM cp_graph_node_metrics m
      JOIN field_dictionary d ON d.field_code = m.field_code
      WHERE m.node_id = ?
      ORDER BY m.sort_order, m.id
    `).all(nodeId) as GraphNodeMetric[];
  }

  /**
   * 列出全局所有已绑定的 (field_code → node_id)。
   * 用于绑定选择器筛除/标记"已被其他节点占用"的字段（field_code 全局唯一 §3）。
   */
  listAllBoundFieldCodes(): Array<{ field_code: string; node_id: string }> {
    const db = getDatabase();
    return db.prepare(
      'SELECT m.field_code, m.node_id FROM cp_graph_node_metrics m JOIN cp_graph_nodes n ON n.node_id = m.node_id WHERE n.is_active = 1'
    ).all() as Array<{ field_code: string; node_id: string }>;
  }

  /** 按 field_code 列出绑定了该字段的所有节点 ID（用于全局唯一性校验提示）。 */
  listNodesByField(fieldCode: string): string[] {
    const db = getDatabase();
    const rows = db.prepare(
      'SELECT m.node_id FROM cp_graph_node_metrics m JOIN cp_graph_nodes n ON n.node_id = m.node_id WHERE m.field_code = ? AND n.is_active = 1'
    ).all(fieldCode) as Array<{ node_id: string }>;
    return rows.map(r => r.node_id);
  }

  // ── P0-A1：设备类目 CRUD ──────────────────────────────────────────────────────

  /** 列出所有活跃设备类目定义（按 sort_order 升序） */
  listEquipmentClasses(): EquipmentClassDef[] {
    const db = getDatabase();
    return db.prepare(
      'SELECT * FROM equipment_class_defs WHERE is_active = 1 ORDER BY sort_order, class_code'
    ).all() as EquipmentClassDef[];
  }

  /**
   * 新增或更新设备类目定义（INSERT OR REPLACE）。
   * 内置类目（is_builtin=1）可更新 attr_template_json/icon/sort_order 等，
   * 但 is_builtin 本身不可通过此接口清零（由 IPC 层校验）。
   */
  upsertEquipmentClass(params: UpsertEquipmentClassParams): EquipmentClassDef {
    const db = getDatabase();
    // 保留 is_builtin（用 COALESCE 不覆盖已有值）
    db.prepare(`
      INSERT INTO equipment_class_defs
        (class_code, class_name, icon, attr_template_json, ports_json, sort_order, is_builtin, is_active)
      VALUES (?, ?, ?, ?, ?, ?, COALESCE((SELECT is_builtin FROM equipment_class_defs WHERE class_code=?), 0), 1)
      ON CONFLICT(class_code) DO UPDATE SET
        class_name         = excluded.class_name,
        icon               = excluded.icon,
        attr_template_json = excluded.attr_template_json,
        ports_json         = excluded.ports_json,
        sort_order         = excluded.sort_order,
        is_active          = 1
    `).run(
      params.class_code,
      params.class_name,
      params.icon ?? null,
      params.attr_template_json ?? '[]',
      params.ports_json ?? null,
      params.sort_order ?? 0,
      params.class_code,
    );
    return db.prepare(
      'SELECT * FROM equipment_class_defs WHERE class_code = ?'
    ).get(params.class_code) as EquipmentClassDef;
  }

  /**
   * 删除设备类目定义（软删除：is_active→0）。
   * 内置类目（is_builtin=1）禁止删除，阻断式报错。
   */
  deleteEquipmentClass(classCode: string): boolean {
    const db = getDatabase();
    const row = db.prepare(
      'SELECT is_builtin FROM equipment_class_defs WHERE class_code = ?'
    ).get(classCode) as { is_builtin: number } | undefined;
    if (!row) return false;
    if (row.is_builtin === 1) {
      throw new Error(`设备类目 "${classCode}" 是内置种子，禁止删除（可在字典管理中将其停用）`);
    }
    const result = db.prepare(
      'UPDATE equipment_class_defs SET is_active = 0 WHERE class_code = ?'
    ).run(classCode);
    return result.changes > 0;
  }

  private _getNodeMetricRow(nodeId: string, fieldCode: string): GraphNodeMetric {
    const db = getDatabase();
    return db.prepare(`
      SELECT
        m.id, m.node_id, m.field_code, m.sort_order, m.is_external_send, m.created_at,
        d.field_name, d.unit, d.data_type, d.standard_field_type,
        d.sensitivity_level, d.safe_range_min, d.safe_range_max,
        d.process_code, d.semantic_id, d.quantity_kind, d.canonical_unit,
        d.value_semantics, d.instrument_role, d.decision_role, d.sampling_period_s,
        d.installation_position, d.instrument_range_min, d.instrument_range_max,
        d.calibration_valid_from, d.calibration_valid_until, d.measurement_status,
        d.mapping_status, d.mapping_confidence
      FROM cp_graph_node_metrics m
      JOIN field_dictionary d ON d.field_code = m.field_code
      WHERE m.node_id = ? AND m.field_code = ?
    `).get(nodeId, fieldCode) as GraphNodeMetric;
  }

  // ── 批量坐标更新（事务，替代逐个 await）──────────────────────────────────────

  /**
   * 事务批量更新节点坐标。
   * 拖拽结束后一次性提交，不再 for...await 逐个 IPC（§B 性能改进）。
   */
  batchUpdatePositions(updates: BatchPositionUpdate[]): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    const stmt = db.prepare(
      'UPDATE cp_graph_nodes SET x = ?, y = ?, updated_at = ? WHERE node_id = ?'
    );
    db.transaction(() => {
      for (const u of updates) {
        stmt.run(u.x, u.y, now, u.node_id);
      }
    })();
  }

  /**
   * P0-A3：设置节点设备健康基准（上次烧焦/检修完成时刻）+ 可选累计处理量。
   * 用于"重置健康基准"操作（烧焦/检修完成后调用，运行时长 = now − health_baseline_at）。
   * cumulativeThroughput 传 undefined 时不动该列（仅更新基准时刻）。
   */
  setHealthBaseline(nodeId: string, healthBaselineAt: string | null, cumulativeThroughput?: number | null): boolean {
    const db = getDatabase();
    const sets: string[] = ["updated_at = datetime('now')", 'health_baseline_at = ?'];
    const vals: unknown[] = [healthBaselineAt];
    if (cumulativeThroughput !== undefined) { sets.push('cumulative_throughput = ?'); vals.push(cumulativeThroughput); }
    vals.push(nodeId);
    const result = db.prepare(
      `UPDATE cp_graph_nodes SET ${sets.join(', ')} WHERE node_id = ? AND is_active = 1`
    ).run(...vals as Parameters<typeof db.prepare>);
    return result.changes > 0;
  }
}

export const graphRepository = new GraphRepository();

interface ChangedDictEntry {
  fieldCode: string;
  oldProcessCode: string | null;
  newProcessCode: string | null;
}

function tableExistsInDb(db: ReturnType<typeof getDatabase>, name: string): boolean {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1").get(name));
  } catch {
    return false;
  }
}

function tableColumnsInDb(db: ReturnType<typeof getDatabase>, name: string): Set<string> {
  if (!tableExistsInDb(db, name)) return new Set();
  try {
    const rows = db.prepare(`PRAGMA table_info(${name})`).all() as Array<{ name: string }>;
    return new Set(rows.map(r => r.name));
  } catch {
    return new Set();
  }
}

function extractFieldCodesFromEvidenceJson(raw: unknown): Set<string> | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const codes = new Set<string>();
  const KEY_NAMES = new Set(['field_code', 'result_code', 'target_field_code', 'param_code']);
  const LIST_KEYS = new Set(['field_codes', 'fields', 'feature_codes', 'target_codes']);
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const el of node) visit(el);
      return;
    }
    const obj = node as Record<string, unknown>;
    for (const [k, v] of Object.entries(obj)) {
      if (KEY_NAMES.has(k) && typeof v === 'string' && v.trim()) {
        codes.add(v.trim());
      } else if (LIST_KEYS.has(k) && Array.isArray(v)) {
        for (const el of v) {
          if (typeof el === 'string' && el.trim()) codes.add(el.trim());
          else visit(el);
        }
      } else if (v && typeof v === 'object') {
        visit(v);
      }
    }
  };
  visit(parsed);
  return codes.size > 0 ? codes : null;
}

function formatFieldSummary(codes: Iterable<string>, limit = 5): string {
  const list = [...codes];
  if (list.length <= limit) return list.join('、');
  return `${list.slice(0, limit).join('、')} 等 ${list.length} 项`;
}

/**
 * B1-1：按本次实际变更的字段与依赖工艺精准失效 ACTIVE / VALID 生产证据快照。
 * - 无实质变更时不失效任何快照；
 * - 明确归属工艺的字段变更仅失效依赖该工艺或直接引用变更字段的快照，绝不误伤无关工艺；
 * - 涉及全局字段（process_code IS NULL）或无法精确判定依赖关系时，保守失效并写明原因。
 */
export function invalidateEvidenceSnapshotsForFieldBatch(
  db: ReturnType<typeof getDatabase>,
  changedEntries: ChangedDictEntry[],
): { invalidatedSnapshots: number; invalidationReasons: string[] } {
  if (!changedEntries.length) return { invalidatedSnapshots: 0, invalidationReasons: [] };
  const pesCols = tableColumnsInDb(db, 'production_evidence_snapshots');
  if (!pesCols.has('snapshot_status') || !pesCols.has('invalidated_at')) {
    return { invalidatedSnapshots: 0, invalidationReasons: [] };
  }

  const changedFieldCodes = new Set<string>();
  const changedGlobalFieldCodes = new Set<string>();
  const affectedProcessCodes = new Set<string>();
  for (const entry of changedEntries) {
    changedFieldCodes.add(entry.fieldCode);
    if (entry.oldProcessCode) affectedProcessCodes.add(entry.oldProcessCode);
    if (entry.newProcessCode) affectedProcessCodes.add(entry.newProcessCode);
    if (entry.oldProcessCode === null || entry.newProcessCode === null) {
      changedGlobalFieldCodes.add(entry.fieldCode);
    }
  }

  // 若变更字段已绑定到活跃图谱节点，将对应节点的工艺也纳入依赖范围。
  if (tableExistsInDb(db, 'cp_graph_node_metrics') && tableExistsInDb(db, 'cp_graph_nodes') && changedFieldCodes.size > 0) {
    const placeholders = [...changedFieldCodes].map(() => '?').join(',');
    try {
      const boundRows = db.prepare(`
        SELECT DISTINCT n.process_code
        FROM cp_graph_node_metrics m
        JOIN cp_graph_nodes n ON n.node_id = m.node_id
        WHERE n.is_active = 1
          AND n.process_code IS NOT NULL
          AND TRIM(n.process_code) <> ''
          AND m.field_code IN (${placeholders})
      `).all(...changedFieldCodes) as Array<{ process_code: string }>;
      for (const r of boundRows) affectedProcessCodes.add(r.process_code.trim());
    } catch {
      // 精简库缺列时忽略节点反查
    }
  }

  const hasId = pesCols.has('id');
  const keyCol = hasId ? 'id' : 'rowid';
  const selectCols = [keyCol + ' AS __row_key'];
  if (pesCols.has('task_id')) selectCols.push('task_id');
  if (pesCols.has('process_code')) selectCols.push('process_code');
  if (pesCols.has('evidence_json')) selectCols.push('evidence_json');
  if (pesCols.has('artifact_uid')) selectCols.push('artifact_uid');

  const activeRows = db.prepare(`
    SELECT ${selectCols.join(', ')}
    FROM production_evidence_snapshots
    WHERE snapshot_status IN ('ACTIVE', 'VALID')
  `).all() as Array<Record<string, unknown>>;

  if (!activeRows.length) return { invalidatedSnapshots: 0, invalidationReasons: [] };

  const taskCols = tableColumnsInDb(db, 'analysis_tasks');
  const readTaskProcess = (taskCols.has('id') && taskCols.has('process_code'))
    ? db.prepare('SELECT process_code FROM analysis_tasks WHERE id = ? LIMIT 1')
    : null;

  const hasDepGraph = tableExistsInDb(db, 'artifact_dependency_edges') && tableExistsInDb(db, 'artifact_versions');
  const readArtifactScopes = hasDepGraph
    ? db.prepare(`
        SELECT DISTINCT v.scope_key
        FROM artifact_dependency_edges e
        JOIN artifact_versions v ON v.artifact_uid = e.upstream_uid
        WHERE e.downstream_uid = ?
          AND v.kind IN ('FIELD_SEMANTIC_SET', 'CONSTRAINT_SET', 'GRAPH_REVISION')
          AND v.scope_key IS NOT NULL
          AND TRIM(v.scope_key) <> ''
      `)
    : null;

  const valueTableLookups: Array<{ table: string; col: string }> = [
    { table: 'task_process_metric_values', col: 'field_code' },
    { table: 'task_raw_material_metric_values', col: 'field_code' },
    { table: 'task_product_result_values', col: 'field_code' },
    { table: 'task_stage_result_values', col: 'result_code' },
  ].filter(spec => {
    const cols = tableColumnsInDb(db, spec.table);
    return cols.has('task_id') && cols.has(spec.col);
  });

  const taskFieldCache = new Map<number, Set<string> | null>();
  const readTaskReferencedFields = (taskId: number): Set<string> | null => {
    if (taskFieldCache.has(taskId)) return taskFieldCache.get(taskId) ?? null;
    if (!valueTableLookups.length) {
      taskFieldCache.set(taskId, null);
      return null;
    }
    const found = new Set<string>();
    for (const spec of valueTableLookups) {
      try {
        const rows = db.prepare(`SELECT DISTINCT ${spec.col} AS fc FROM ${spec.table} WHERE task_id = ? AND ${spec.col} IS NOT NULL`)
          .all(taskId) as Array<{ fc: string }>;
        for (const r of rows) {
          if (typeof r.fc === 'string' && r.fc.trim()) found.add(r.fc.trim());
        }
      } catch {
        // 单表查询异常继续
      }
    }
    const result = found.size > 0 ? found : null;
    taskFieldCache.set(taskId, result);
    return result;
  };

  const hasReasonCol = pesCols.has('invalidation_reason');
  const updateSql = hasReasonCol
    ? `UPDATE production_evidence_snapshots
       SET snapshot_status = 'STALE', invalidated_at = ?, invalidation_reason = ?
       WHERE ${keyCol} = ? AND snapshot_status IN ('ACTIVE', 'VALID')`
    : `UPDATE production_evidence_snapshots
       SET snapshot_status = 'STALE', invalidated_at = ?
       WHERE ${keyCol} = ? AND snapshot_status IN ('ACTIVE', 'VALID')`;
  const updateStmt = db.prepare(updateSql);

  const now = new Date().toISOString();
  const hasGlobalChange = changedGlobalFieldCodes.size > 0;
  let invalidatedSnapshots = 0;
  const reasonSet = new Set<string>();

  for (const snap of activeRows) {
    const scopeCodes = new Set<string>();
    if (typeof snap.process_code === 'string' && snap.process_code.trim()) {
      scopeCodes.add(snap.process_code.trim());
    }
    const taskId = typeof snap.task_id === 'number' && Number.isFinite(snap.task_id) ? snap.task_id : null;
    if (taskId !== null && readTaskProcess) {
      const taskRow = readTaskProcess.get(taskId) as { process_code?: string | null } | undefined;
      if (typeof taskRow?.process_code === 'string' && taskRow.process_code.trim()) {
        scopeCodes.add(taskRow.process_code.trim());
      }
    }
    if (typeof snap.artifact_uid === 'string' && snap.artifact_uid.trim() && readArtifactScopes) {
      try {
        const depRows = readArtifactScopes.all(snap.artifact_uid.trim()) as Array<{ scope_key: string }>;
        for (const r of depRows) scopeCodes.add(r.scope_key.trim());
      } catch {
        // 依赖表异常不阻断保存
      }
    }

    const evidenceFields = extractFieldCodesFromEvidenceJson(snap.evidence_json);
    const taskFields = taskId !== null ? readTaskReferencedFields(taskId) : null;
    let referencedFields: Set<string> | null = null;
    if (evidenceFields || taskFields) {
      referencedFields = new Set<string>();
      if (evidenceFields) for (const c of evidenceFields) referencedFields.add(c);
      if (taskFields) for (const c of taskFields) referencedFields.add(c);
    }

    let reason: string | null = null;
    if (hasGlobalChange) {
      if (referencedFields !== null) {
        const hitGlobal = [...changedGlobalFieldCodes].filter(c => referencedFields!.has(c));
        const hitAny = [...changedFieldCodes].filter(c => referencedFields!.has(c));
        if (hitGlobal.length > 0) {
          reason = `批量更新参数字典（依赖全局字段：${formatFieldSummary(hitGlobal)}）`;
        } else if (hitAny.length > 0) {
          reason = `批量更新参数字典（关联字段：${formatFieldSummary(hitAny)}）`;
        } else {
          const hitScopes = [...scopeCodes].filter(sc => affectedProcessCodes.has(sc));
          if (hitScopes.length > 0 && changedEntries.some(e => e.oldProcessCode !== null && e.newProcessCode !== null && (hitScopes.includes(e.oldProcessCode) || hitScopes.includes(e.newProcessCode)))) {
            const scopedFields = changedEntries
              .filter(e => (e.oldProcessCode && hitScopes.includes(e.oldProcessCode)) || (e.newProcessCode && hitScopes.includes(e.newProcessCode)))
              .map(e => e.fieldCode);
            reason = `批量更新参数字典（工艺 ${hitScopes.join('/')}：${formatFieldSummary(scopedFields)}）`;
          }
        }
      } else {
        reason = `批量更新参数字典：含全局字段（${formatFieldSummary(changedGlobalFieldCodes)}），无法精确判定快照字段依赖，保守失效`;
      }
    } else {
      const hitScopes = [...scopeCodes].filter(sc => affectedProcessCodes.has(sc));
      if (hitScopes.length > 0) {
        const scopedFields = changedEntries
          .filter(e => (e.oldProcessCode && hitScopes.includes(e.oldProcessCode)) || (e.newProcessCode && hitScopes.includes(e.newProcessCode)))
          .map(e => e.fieldCode);
        reason = `批量更新参数字典（工艺 ${hitScopes.join('/')}：${formatFieldSummary(scopedFields.length ? scopedFields : changedFieldCodes)}）`;
      } else if (referencedFields !== null) {
        const hitFields = [...changedFieldCodes].filter(c => referencedFields!.has(c));
        if (hitFields.length > 0) {
          reason = `批量更新参数字典（关联字段：${formatFieldSummary(hitFields)}）`;
        }
      } else if (scopeCodes.size === 0) {
        reason = `批量更新参数字典：无法精确判定快照所属工艺与字段依赖，保守失效（${formatFieldSummary(changedFieldCodes)}）`;
      }
    }

    if (!reason) continue;
    const info = hasReasonCol
      ? updateStmt.run(now, reason, snap.__row_key)
      : updateStmt.run(now, snap.__row_key);
    if (info.changes > 0) {
      invalidatedSnapshots += info.changes;
      reasonSet.add(reason);
    }
  }

  return { invalidatedSnapshots, invalidationReasons: [...reasonSet] };
}
