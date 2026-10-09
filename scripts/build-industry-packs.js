'use strict';
/**
 * build-industry-packs.js — 预制工艺包生成器（阶段 C 样板批 #2/#3 + 批量）
 *
 * 职责：把本文件内定义的工艺包 payload（区域/工段/设备/字段字典/分级/极值/约束/
 * 原料/产品/拓扑节点边测点）经 serializePack 序列化为带 sha256 的 .cgpack 文件，
 * 落盘到 resources/industry-packs/，随应用 extraResources 分发，用户在「系统设置 ·
 * 行业包」一键导入即出完整图谱。
 *
 * ⚠ 本脚本是预制包的“单一事实来源”。新增/修改工艺包 = 在 PACKS 数组追加/编辑 payload，
 *   然后 `node scripts/build-industry-packs.js` 重新生成 .cgpack。
 *
 * ⚠ 数据性质：这些是“规范化模板”，工艺数值/区间/拓扑为合理预设，落地后由现场专家按真实
 *   产线调整。field_code 一律带工艺前缀（fcc_/ec_…）保证跨工艺全局唯一（计划 D1）。
 *
 * 运行前需先 `npm run build`（依赖 dist/services/industry-pack-service 的 serializePack）。
 */
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..');
const { serializePack } = require(path.join(R, 'dist/services/industry-pack-service'));
const OUT_DIR = path.join(R, 'resources/industry-packs');
// V6.7 J16：稳态判定关键字段的选取规则与演示包生成器共用同一实现，避免两处分家。
const { applySteadyStateKeys } = require('./lib/steady-state-keys');
const { applyFccLabMethods } = require('./lib/fcc-lab-methods');
const { applyConstraintBindings } = require('./lib/constraint-bindings');

// 约束规则数组 → 对象映射（与 BUILTIN 包同构）
function rules(rows) {
  return rows.map((r) => ({
    rule_code: r[0], rule_name: r[1], rule_type: r[2], target_scope_type: r[3],
    target_scope_code: r[4], trigger_expression: r[5], lower_bound: r[6], upper_bound: r[7],
    priority_level: r[8], hit_action: r[9], rule_description: r[10],
  }));
}

// 由字段字典自动派生字段分级：process→A（可逆脱敏），其余→B（可脱敏外发）。
// 保证每个字段都有分级条目（覆盖完整）。需要 C 类（强制屏蔽）的字段在各包内单独覆盖。
function clsFromDict(dict, overrideC) {
  const cSet = new Set(overrideC || []);
  return dict.map((f) => ({
    field_code: f.field_code,
    field_category: f.field_category,
    classification: cSet.has(f.field_code) ? 'C' : (f.field_category === 'process' ? 'A' : 'B'),
    notes: cSet.has(f.field_code) ? '核心机密——强制屏蔽，绝不外发'
      : (f.field_category === 'process' ? '工艺操作参数——可逆脱敏' : '检验/质量指标——可脱敏外发'),
  }));
}

// 字段字典行简写：[code, name, unit, category, stdType, sens, min, max, desc]
function fd(rows) {
  return rows.map((r) => ({
    field_code: r[0], field_name: r[1], unit: r[2], field_category: r[3], standard_field_type: r[4],
    sensitivity_level: r[5], safe_range_min: r[6], safe_range_max: r[7], description: r[8],
  }));
}
// 节点行简写：[id, type, name, x, y, unit, code, area, stage, equip]
function nd(proc, rows) {
  return rows.map((r) => ({ node_id: r[0], node_type: r[1], display_name: r[2], x: r[3], y: r[4], z: 0, unit: r[5], node_code: r[6], parent_area_code: r[7], parent_stage_code: r[8], equipment_class: r[9] || null, process_code: proc }));
}
// 边行简写：[id, from, to, type, medium, feedback?]
function ed(rows) {
  return rows.map((r) => ({ edge_id: r[0], from_node: r[1], to_node: r[2], edge_type: r[3], medium: r[4], is_feedback_loop: r[5] || 0 }));
}
// 测点绑定行简写：[node, field, sort, externalSend]
function nm(rows) {
  return rows.map((r) => ({ node_id: r[0], field_code: r[1], sort_order: r[2], is_external_send: r[3] }));
}

function codeSlug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/**
 * I2：为既有预制工艺包补“可录入但不含价格”的经济/推演开箱骨架。
 *
 * 原始模板只有品质、工况与约束字段，缺少可用于本地经济核算的原料/产品量和公用工程量。
 * 这里新增的是字段定义与字段绑定（没有任何数值、价格或产率），让用户导包后只需填写
 * 运行期实际量和五个价格即可起算；正式账套仍由本厂本地维护。
 */
function applyBootstrapEconomicsAndScaleup(pack) {
  const p = pack.payload;
  const pc = pack.manifest.process_code;
  const dict = p.field_dictionary || (p.field_dictionary = []);
  // 预制包的 field_code 前缀不总等于 process_code（例如 air_separation 使用 asu_），
  // 必须沿用包内既有前缀，满足全局唯一与 S52-2 前缀隔离契约。
  const prefix = ((dict[0] && dict[0].field_code.match(/^([a-z0-9]+)_/)) || [null, pc])[1];
  const classifications = p.field_classification || (p.field_classification = []);
  const existingFields = new Set(dict.map((f) => f.field_code));
  const existingItems = new Set((p.economics && p.economics.items || []).map((i) => i.item_code));
  const items = [];
  const links = [];

  // ── V6.7 J13：派生字段必须同时绑到图谱节点上 ──────────────────────────
  //
  // 本函数派生三类经济核算字段（原料用量 / 产品产出量 / 三项公用工程能耗），
  // 原先只写 field_dictionary 与 economics，**从不写 node_metrics**。
  // 而映射版本发布要求目标字段必须绑在当前工艺图谱上
  // （source-profile-service 的 SOURCE_MAPPING_FIELD_UNBOUND），
  // 于是这些字段**永远无法用于治理映射**——对应位号的数据一行都导不进来。
  // 19 个随包工艺包里 18 个中招，合计 143 个字段，全是物料流量与能耗计量，
  // 也就是物料平衡与能耗核算的全部输入。首客验收真机实测撞到（J13）。
  //
  // 这不是 18 个包各自的内容疏漏，是这一处生成器缺陷。
  const nodes = p.graph_nodes || (p.graph_nodes = []);
  const edges = p.graph_edges || (p.graph_edges = []);
  const metrics = p.node_metrics || (p.node_metrics = []);
  const nodeByCode = new Map(nodes.map((n) => [n.node_code, n]));
  const boundFields = new Set(metrics.map((m) => m.field_code));
  const nextSort = (nodeId) => metrics.filter((m) => m.node_id === nodeId).length + 1;

  /** 把字段绑到 node_code 指定的节点上。节点不存在即抛错——绝不静默跳过。 */
  const bindToNode = (nodeCode, fieldCode, label, externalSend) => {
    const node = nodeByCode.get(nodeCode);
    if (!node) {
      throw new Error(`[${pc}] ${label} 声明的 graph_node_code=${nodeCode} 在图谱节点里不存在`);
    }
    if (boundFields.has(fieldCode)) return;
    metrics.push({
      node_id: node.node_id, field_code: fieldCode,
      sort_order: nextSort(node.node_id), is_external_send: externalSend,
    });
    boundFields.add(fieldCode);
  };

  /** 缺 graph_node_code 直接抛错：这个关联只有包作者知道，不能靠顺序或名称去猜。 */
  const requireNodeCode = (entry, label) => {
    const code = entry.graph_node_code;
    if (!code) throw new Error(`[${pc}] ${label} 缺少 graph_node_code 声明`);
    return code;
  };

  const addField = (field, classification) => {
    if (existingFields.has(field.field_code)) return;
    dict.push(field);
    classifications.push({
      field_code: field.field_code,
      field_category: field.field_category,
      classification,
      notes: '行业包开箱核算字段——仅定义口径与单位，实际值由本厂运行期录入',
    });
    existingFields.add(field.field_code);
  };
  const addItem = (item, fieldCode, linkRole) => {
    if (!existingItems.has(item.item_code)) {
      items.push(item);
      existingItems.add(item.item_code);
    }
    links.push({ field_code: fieldCode, item_code: item.item_code, link_role: linkRole });
  };

  for (const raw of p.raw_material_catalog || []) {
    const suffix = codeSlug(raw.material_code || raw.material_name);
    const fieldCode = `${prefix}_raw_${suffix}_amount`;
    const unit = raw.default_unit || 't';
    addField({
      field_code: fieldCode, field_name: `${raw.material_name}用量`, unit,
      data_type: 'number', field_category: 'raw_material', standard_field_type: null,
      sensitivity_level: 'medium', safe_range_min: null, safe_range_max: null,
      description: '经济核算基础量；仅记录本核算周期实际投入量，不代表行业默认产率或配方。',
    }, 'B');
    raw.metrics = raw.metrics || [];
    if (!raw.metrics.some((m) => m.field_code === fieldCode)) {
      raw.metrics.unshift({ field_code: fieldCode, field_name: `${raw.material_name}用量`, unit, sort_order: 0, description: '经济核算基础量' });
    }
    addItem({
      item_code: `${pc}__raw_${suffix}`, item_type: 'raw', name: raw.material_name,
      default_unit: unit, note: '行业包仅定义条目和单位；价格由本厂快速/正式账套维护。',
    }, fieldCode, 'consume');
    // J13：投入量计在该原料的进料口（或其实际消耗设备）上。
    bindToNode(requireNodeCode(raw, `原料 ${raw.material_code}`), fieldCode, `原料 ${raw.material_code}`, 1);
  }

  for (const product of p.product_defs || []) {
    const suffix = codeSlug(product.product_code || product.product_name);
    const fieldCode = `${prefix}_product_${suffix}_amount`;
    const unit = product.default_unit || 't';
    addField({
      field_code: fieldCode, field_name: `${product.product_name}产出量`, unit,
      data_type: 'number', field_category: 'product', standard_field_type: null,
      sensitivity_level: 'medium', safe_range_min: null, safe_range_max: null,
      description: '经济核算基础量；仅记录本核算周期实际产出量，不代表行业默认产率。',
    }, 'B');
    product.metrics = product.metrics || [];
    if (!product.metrics.some((m) => m.field_code === fieldCode)) {
      product.metrics.unshift({ field_code: fieldCode, field_name: `${product.product_name}产出量`, unit, sort_order: 0 });
    }
    addItem({
      item_code: `${pc}__product_${suffix}`, item_type: 'product', name: product.product_name,
      default_unit: unit, note: '行业包仅定义条目和单位；价格由本厂快速/正式账套维护。',
    }, fieldCode, 'output');
    // J13：产出量计在该产品的出口（或其实际采出设备）上。
    bindToNode(requireNodeCode(product, `产品 ${product.product_code}`), fieldCode, `产品 ${product.product_code}`, 1);
  }

  // ── J13：装置级公用工程接入节点 ──────────────────────────────────────
  //
  // 电力/蒸汽/燃料气是**装置级**消耗量，不属于任何单台设备——把它们绑到某台设备上
  // 是语义错误（等于声称全装置的蒸汽都是在提升管上计量的）。正解是给装置一个
  // 边界节点：做物料与能耗平衡本来就必须有装置边界。
  //
  // 边不能省：19 个预制包**没有任何孤立节点**，图谱连通是已确立的约定。
  // 终点默认取主反应/加热设备（公用工程主要供给它），包可用 `utility_edge_to` 覆盖。
  // 注意这条边只表达"公用工程进入本装置"，能耗字段绑的是 U-01 本身而不是终点设备，
  // 所以终点选择不会把根因指到错误设备上。
  const utilityNodeId = `${pc}-u01`;
  if (!nodeByCode.has(`U-01`)) {
    const xs = nodes.map((n) => n.x).filter((v) => typeof v === `number`);
    const ys = nodes.map((n) => n.y).filter((v) => typeof v === `number`);
    const utilityNode = {
      node_id: utilityNodeId, node_type: 'utility', display_name: '公用工程接入口',
      x: xs.length ? Math.min(...xs) : 80,
      y: ys.length ? Math.max(...ys) + 140 : 620,
      z: 0, unit: null, node_code: 'U-01',
      parent_area_code: nodes[0] ? nodes[0].parent_area_code : null,
      parent_stage_code: null, equipment_class: null, process_code: pc,
    };
    nodes.push(utilityNode);
    nodeByCode.set(`U-01`, utilityNode);
    const target = p.utility_edge_to
      ? nodeByCode.get(p.utility_edge_to)
      : (nodes.find((n) => n.node_type === 'reactor')
        || nodes.find((n) => n.node_type === 'furnace')
        || nodes.find((n) => n.node_type === 'tower')
        || nodes.find((n) => n.node_type === 'fractionator')
        || nodes.find((n) => ['source', 'sink', 'sample', 'utility'].indexOf(n.node_type) === -1));
    if (!target) throw new Error(`[${pc}] 找不到公用工程能量流的终点设备节点`);
    edges.push({
      edge_id: `${pc}e-u01-${target.node_id}`, from_node: utilityNodeId, to_node: target.node_id,
      edge_type: 'energy', medium: '装置公用工程总入（电力/蒸汽/燃料气）', is_feedback_loop: 0,
    });
  }

  for (const utility of [
    ['electricity', '电力消耗', 'kWh'],
    ['steam', '蒸汽消耗', 't'],
    ['fuel_gas', '燃料气消耗', 'Nm3'],
  ]) {
    const [kind, label, unit] = utility;
    const fieldCode = `${prefix}_energy_${kind}_amount`;
    addField({
      field_code: fieldCode, field_name: label, unit,
      data_type: 'number', field_category: 'process', standard_field_type: null,
      sensitivity_level: 'medium', safe_range_min: null, safe_range_max: null,
      description: '经济核算基础量；未使用的公用工程保持为空，不填零以免掩盖数据缺口。',
    }, 'A');
    addItem({
      item_code: `${pc}__energy_${kind}`, item_type: 'energy', name: label,
      default_unit: unit, note: '行业包仅定义公用工程口径；价格由本厂快速/正式账套维护。',
    }, fieldCode, 'consume');
    bindToNode('U-01', fieldCode, `公用工程 ${kind}`, 1);
  }

  const prior = p.economics || {};
  p.economics = {
    items: [...(prior.items || []), ...items],
    field_links: [...(prior.field_links || []), ...links],
    // 公开参考因子只提供口径，不含任何企业排放、成本或价格数据；同名平台种子优先。
    carbon_factors: prior.carbon_factors || [
      { energy_type: 'electricity', factor_kgco2_per_unit: 0.5366, unit: 'kWh', source: '国标公开参考；正式核算按本厂地区/交易边界维护' },
      { energy_type: 'steam', factor_kgco2_per_unit: 303.6, unit: 't', source: '国标公开参考；正式核算按本厂热源边界维护' },
      { energy_type: 'fuel_gas', factor_kgco2_per_unit: 2.184, unit: 'Nm3', source: '国标公开参考；正式核算按本厂燃料组成维护' },
    ],
  };

  const suggested = dict
    .filter((f) => f.field_category === 'process' && !f.field_code.includes('__energy_'))
    .sort((a, b) => (a.sensitivity_level === 'high' ? -1 : 0) - (b.sensitivity_level === 'high' ? -1 : 0))
    .slice(0, 6)
    .map((f) => f.field_code);
  p.scaleup_template = {
    levels: [
      { level: 'lab', scale_basis_json: null },
      { level: 'pilot', scale_basis_json: null },
      { level: 'prod', scale_basis_json: null },
    ],
    suggested_fields: suggested,
  };
  pack.manifest.version = '1.1.0';
}

// ════════════════════════════════════════════════════════════════════════════
// 包 1：催化裂化 FCC（前缀 fcc_）
// ════════════════════════════════════════════════════════════════════════════
const FCC_PACK = {
  manifest: {
    pack_id: 'builtin-fcc', pack_name: '催化裂化 FCC 标准装置（预制模板）',
    industry: 'fcc_catalytic_cracking', version: '1.0.0',
    created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'fcc',
  },
  payload: {
    // 仅声明本工艺净新增的全局设备类目（furnace/fractionator/drum_vessel/pump/heat_exchanger
    // 已由内置针状焦包提供，全局共享，此处不重复定义）。
    equipment_classes: [
      { class_code: 'riser_reactor', class_name: '提升管反应器', icon: '🚀', sort_order: 80,
        attr_template: [
          { key: 'riser_height_m', label: '提升管高度', unit: 'm', type: 'number', required: true },
          { key: 'design_rot_c', label: '设计反应温度', unit: '°C', type: 'number', required: true },
          { key: 'cat_to_oil_design', label: '设计剂油比', unit: '', type: 'number', required: false },
        ],
        ports: ['feed', 'cat_in', 'reaction_out'] },
      { class_code: 'regenerator', class_name: '再生器', icon: '♻️', sort_order: 81,
        attr_template: [
          { key: 'dense_temp_c', label: '密相设计温度', unit: '°C', type: 'number', required: true },
          { key: 'air_rate_nm3h', label: '主风量', unit: 'Nm³/h', type: 'number', required: false },
        ],
        ports: ['spent_cat_in', 'air_in', 'regen_cat_out', 'flue_gas'] },
      { class_code: 'absorber_tower', class_name: '吸收/稳定塔', icon: '🗼', sort_order: 82,
        attr_template: [
          { key: 'tray_count', label: '理论板数', unit: '块', type: 'number', required: false },
          { key: 'operating_pressure', label: '操作压力', unit: 'MPa', type: 'number', required: true },
        ],
        ports: ['feed', 'overhead', 'bottoms', 'reflux'] },
    ],
    area_defs: [
      { area_code: 'FCC-RXN',  area_name: '反应-再生区', area_segment: 1, sort_order: 1 },
      { area_code: 'FCC-FRAC', area_name: '主分馏区',   area_segment: 2, sort_order: 2 },
      { area_code: 'FCC-ABS',  area_name: '吸收稳定区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'FCC-RXN-RISER', stage_name: '提升管反应', area_code: 'FCC-RXN',  sort_order: 1 },
      { stage_code: 'FCC-RXN-REGEN', stage_name: '催化剂再生', area_code: 'FCC-RXN',  sort_order: 2 },
      { stage_code: 'FCC-FRAC-MAIN', stage_name: '主分馏',     area_code: 'FCC-FRAC', sort_order: 1 },
      { stage_code: 'FCC-ABS-STAB',  stage_name: '吸收稳定',   area_code: 'FCC-ABS',  sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-FCC-VGO', graph_node_code: 'F-01', material_name: '减压蜡油 VGO', material_category: '液体原料', default_unit: 't',
        description: '减压蜡油（含部分掺炼渣油），FCC 主原料（对应图谱 F-01 → E-101）', sort_order: 1,
        metrics: [
          { field_code: 'fcc_rm_vgo_density',  field_name: 'VGO 20℃密度', unit: 'g/cm³', sort_order: 1, description: 'VGO 原料20℃密度，反映族组成与可裂化性' },
          { field_code: 'fcc_rm_vgo_ccr',      field_name: 'VGO 残炭值',  unit: '%',     sort_order: 2, description: '康氏残炭值，关联再生器烧焦负荷' },
          { field_code: 'fcc_rm_vgo_sulfur',   field_name: 'VGO 硫含量',  unit: '%',     sort_order: 3, description: '原料硫含量，影响产品硫分与烟气SOx' },
          { field_code: 'fcc_rm_vgo_metal',    field_name: 'VGO 重金属(Ni+V)', unit: 'μg/g', sort_order: 4, description: '镍钒等重金属含量，毒化催化剂活性' },
        ] },
      { material_code: 'RM-FCC-AIR', graph_node_code: 'F-02', material_name: '再生主风', material_category: '公用工程', default_unit: 'Nm³',
        description: '再生器烧焦用主风（对应图谱 F-02 → RG-101）', sort_order: 2,
        metrics: [
          { field_code: 'fcc_rm_air_o2', field_name: '主风氧含量', unit: '%', sort_order: 1, description: '主风氧含量，决定烧焦强度' },
        ] },
    ],
    product_defs: [
      { product_code: 'PROD-FCC-GASOLINE', graph_node_code: 'S-01', product_name: '催化汽油', product_type: 'product', default_unit: 't',
        description: '主分馏+吸收稳定后的催化汽油产品（对应图谱 T-201 → S-01）', sort_order: 1,
        metrics: [
          { field_code: 'fcc_prod_gasoline_ron',    field_name: '研究法辛烷值 RON', unit: '', sort_order: 1 },
          { field_code: 'fcc_prod_gasoline_sulfur', field_name: '汽油硫含量', unit: 'μg/g', sort_order: 2 },
        ] },
      { product_code: 'PROD-FCC-LCO', graph_node_code: 'S-02', product_name: '轻循环油 LCO', product_type: 'product', default_unit: 't',
        description: '轻循环油（柴油调合组分）（对应图谱 C-101 侧线 → S-02）', sort_order: 2,
        metrics: [
          { field_code: 'fcc_prod_lco_density', field_name: 'LCO 密度', unit: 'g/cm³', sort_order: 1 },
          { field_code: 'fcc_prod_lco_cetane',  field_name: 'LCO 十六烷指数', unit: '', sort_order: 2 },
        ] },
      { product_code: 'PROD-FCC-LPG', graph_node_code: 'S-03', product_name: '液化气 LPG', product_type: 'product', default_unit: 't',
        description: '吸收稳定塔顶液化气产品（对应图谱 T-201 → S-03）', sort_order: 3,
        metrics: [
          { field_code: 'fcc_prod_lpg_c3c4', field_name: '液化气 C3+C4 含量', unit: '%', sort_order: 1 },
        ] },
      { product_code: 'PROD-FCC-SLURRY', graph_node_code: 'S-04', product_name: '油浆', product_type: 'intermediate', default_unit: 't',
        description: '主分馏塔底油浆（外甩或回炼，对应图谱 C-101 塔底 → SP-01）', sort_order: 4,
        metrics: [
          { field_code: 'fcc_prod_slurry_density', field_name: '油浆密度', unit: 'g/cm³', sort_order: 1 },
          { field_code: 'fcc_prod_slurry_ash',     field_name: '油浆灰分', unit: '%', sort_order: 2 },
        ] },
    ],
    field_dictionary: [
      // 工艺测点
      { field_code: 'fcc_feed_preheat_temp', field_name: 'VGO 原料预热温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'medium', safe_range_min: 200, safe_range_max: 280, description: '原料换热器（E-101）出口预热温度，影响提升管进料雾化' },
      { field_code: 'fcc_riser_outlet_temp', field_name: '提升管出口温度 ROT', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'high', safe_range_min: 500, safe_range_max: 540, description: '提升管反应器（R-101）出口温度（ROT），是裂化深度的核心控制参数' },
      { field_code: 'fcc_rxn_temp', field_name: '反应温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'high', safe_range_min: 490, safe_range_max: 530, description: '反应区温度，与 ROT 联动控制产品分布' },
      { field_code: 'fcc_cat_to_oil', field_name: '剂油比', unit: '', field_category: 'process', standard_field_type: null, sensitivity_level: 'medium', safe_range_min: 5, safe_range_max: 9, description: '催化剂循环量与进料量之比，影响转化率与焦炭产率' },
      { field_code: 'fcc_regen_dense_temp', field_name: '再生器密相温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'high', safe_range_min: 680, safe_range_max: 720, description: '再生器（RG-101）密相床层温度，决定催化剂烧焦再生程度' },
      { field_code: 'fcc_main_frac_top_temp', field_name: '主分馏塔顶温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'medium', safe_range_min: 90, safe_range_max: 130, description: '主分馏塔（C-101）塔顶温度，控制汽油干点' },
      { field_code: 'fcc_stab_pressure', field_name: '稳定塔操作压力', unit: 'MPa', field_category: 'process', standard_field_type: 'pressure', sensitivity_level: 'medium', safe_range_min: 0.8, safe_range_max: 1.4, description: '吸收稳定塔（T-201）操作压力，影响液化气回收率' },
      { field_code: 'fcc_recycle_ratio', field_name: '油浆回炼比', unit: '', field_category: 'process', standard_field_type: null, sensitivity_level: 'low', safe_range_min: 0, safe_range_max: 0.3, description: '油浆回炼量与新鲜进料之比' },
      // 原料检验
      { field_code: 'fcc_rm_vgo_density', field_name: 'VGO 20℃密度', unit: 'g/cm³', field_category: 'raw_material', standard_field_type: 'density', sensitivity_level: 'medium', safe_range_min: 0.88, safe_range_max: 0.95, description: 'VGO 原料20℃密度检验值' },
      { field_code: 'fcc_rm_vgo_ccr', field_name: 'VGO 残炭值', unit: '%', field_category: 'raw_material', standard_field_type: 'concentration', sensitivity_level: 'medium', safe_range_min: 0, safe_range_max: 6, description: 'VGO 康氏残炭值，关联再生烧焦负荷' },
      { field_code: 'fcc_rm_vgo_sulfur', field_name: 'VGO 硫含量', unit: '%', field_category: 'raw_material', standard_field_type: 'concentration', sensitivity_level: 'high', safe_range_min: 0, safe_range_max: 2, description: 'VGO 硫含量，影响产品硫分与烟气SOx' },
      { field_code: 'fcc_rm_vgo_metal', field_name: 'VGO 重金属(Ni+V)', unit: 'μg/g', field_category: 'raw_material', standard_field_type: 'concentration', sensitivity_level: 'medium', safe_range_min: 0, safe_range_max: 30, description: '镍钒含量，毒化催化剂活性' },
      { field_code: 'fcc_rm_air_o2', field_name: '再生主风氧含量', unit: '%', field_category: 'raw_material', standard_field_type: 'concentration', sensitivity_level: 'low', safe_range_min: 18, safe_range_max: 23, description: '再生主风氧含量' },
      // 产品 / 中间产物
      { field_code: 'fcc_prod_gasoline_ron', field_name: '催化汽油 RON', unit: '', field_category: 'product', standard_field_type: null, sensitivity_level: 'high', safe_range_min: 88, safe_range_max: 95, description: '催化汽油研究法辛烷值，核心产品质量指标' },
      { field_code: 'fcc_prod_gasoline_sulfur', field_name: '催化汽油硫含量', unit: 'μg/g', field_category: 'product', standard_field_type: 'concentration', sensitivity_level: 'high', safe_range_min: 0, safe_range_max: 50, description: '催化汽油硫含量，国VI排放约束' },
      { field_code: 'fcc_prod_lco_density', field_name: 'LCO 密度', unit: 'g/cm³', field_category: 'product', standard_field_type: 'density', sensitivity_level: 'medium', safe_range_min: 0.90, safe_range_max: 0.96, description: '轻循环油密度' },
      { field_code: 'fcc_prod_lco_cetane', field_name: 'LCO 十六烷指数', unit: '', field_category: 'product', standard_field_type: null, sensitivity_level: 'medium', safe_range_min: 18, safe_range_max: 30, description: '轻循环油十六烷指数' },
      { field_code: 'fcc_prod_lpg_c3c4', field_name: '液化气 C3+C4 含量', unit: '%', field_category: 'product', standard_field_type: 'concentration', sensitivity_level: 'medium', safe_range_min: 90, safe_range_max: 99, description: '液化气中 C3+C4 组分含量' },
      { field_code: 'fcc_prod_slurry_density', field_name: '油浆密度', unit: 'g/cm³', field_category: 'intermediate', standard_field_type: 'density', sensitivity_level: 'low', safe_range_min: 1.0, safe_range_max: 1.15, description: '主分馏塔底油浆密度' },
      { field_code: 'fcc_prod_slurry_ash', field_name: '油浆灰分', unit: '%', field_category: 'intermediate', standard_field_type: 'concentration', sensitivity_level: 'low', safe_range_min: 0, safe_range_max: 0.3, description: '油浆灰分（催化剂细粉含量）' },
    ],
    field_classification: [
      ['fcc_feed_preheat_temp','process','A'], ['fcc_riser_outlet_temp','process','A'], ['fcc_rxn_temp','process','A'],
      ['fcc_cat_to_oil','process','A'], ['fcc_regen_dense_temp','process','A'], ['fcc_main_frac_top_temp','process','A'],
      ['fcc_stab_pressure','process','A'], ['fcc_recycle_ratio','process','A'],
      ['fcc_rm_vgo_density','raw_material','B'], ['fcc_rm_vgo_ccr','raw_material','B'], ['fcc_rm_vgo_sulfur','raw_material','B'],
      ['fcc_rm_vgo_metal','raw_material','B'], ['fcc_rm_air_o2','raw_material','B'],
      ['fcc_prod_gasoline_ron','product','B'], ['fcc_prod_gasoline_sulfur','product','B'], ['fcc_prod_lco_density','product','B'],
      ['fcc_prod_lco_cetane','product','B'], ['fcc_prod_lpg_c3c4','product','B'],
      ['fcc_prod_slurry_density','intermediate','B'], ['fcc_prod_slurry_ash','intermediate','B'],
    ].map((c) => ({ field_code: c[0], field_category: c[1], classification: c[2], notes: c[1] === 'process' ? '工艺操作参数——可逆脱敏' : '检验/质量指标——可脱敏外发' })),
    industrial_limits: [
      { param_code: 'fcc_feed_preheat_temp', param_name: 'VGO 原料预热温度', min_value: 100, max_value: 350, unit: '℃' },
      { param_code: 'fcc_riser_outlet_temp', param_name: '提升管出口温度 ROT', min_value: 400, max_value: 570, unit: '℃' },
      { param_code: 'fcc_rxn_temp', param_name: '反应温度', min_value: 400, max_value: 560, unit: '℃' },
      { param_code: 'fcc_regen_dense_temp', param_name: '再生器密相温度', min_value: 600, max_value: 760, unit: '℃' },
      { param_code: 'fcc_main_frac_top_temp', param_name: '主分馏塔顶温度', min_value: 60, max_value: 180, unit: '℃' },
      { param_code: 'fcc_stab_pressure', param_name: '稳定塔操作压力', min_value: 0.4, max_value: 2.0, unit: 'MPa' },
      { param_code: 'fcc_cat_to_oil', param_name: '剂油比', min_value: 2, max_value: 14, unit: '' },
      { param_code: 'fcc_recycle_ratio', param_name: '油浆回炼比', min_value: 0, max_value: 1, unit: '' },
    ],
    constraint_rules: rules([
      ['FCC-RULE-ROT', '提升管出口温度安全边界', 'safety_boundary', 'metric', 'fcc_riser_outlet_temp', 'fcc_riser_outlet_temp < 500 OR fcc_riser_outlet_temp > 540', 500, 540, 'high', 'block', '提升管出口温度（ROT）是裂化深度核心控制参数，越限将导致产品分布剧烈偏离并危及反应-再生热平衡，命中后阻断'],
      ['FCC-RULE-REGEN-TEMP', '再生器密相温度安全边界', 'safety_boundary', 'metric', 'fcc_regen_dense_temp', 'fcc_regen_dense_temp < 680 OR fcc_regen_dense_temp > 720', 680, 720, 'high', 'block', '再生器密相温度过高会导致催化剂水热失活/烧坏，过低则再生不彻底，须严格控制在安全边界内'],
      ['FCC-RULE-STAB-PRESSURE', '吸收稳定塔操作压力安全边界', 'safety_boundary', 'metric', 'fcc_stab_pressure', 'fcc_stab_pressure < 0.8 OR fcc_stab_pressure > 1.4', 0.8, 1.4, 'high', 'block', '吸收稳定系统压力关联液化气回收率与系统安全，超出设计安全边界须阻断并人工复核'],
      ['FCC-RULE-CAT-OIL', '剂油比限值', 'parameter_limit', 'metric', 'fcc_cat_to_oil', 'fcc_cat_to_oil < 5 OR fcc_cat_to_oil > 9', 5, 9, 'medium', 'warn', '剂油比影响转化率与焦炭产率，超出常规范围提示复核操作'],
      ['FCC-RULE-FEED-PREHEAT', 'VGO 原料预热温度限值', 'parameter_limit', 'metric', 'fcc_feed_preheat_temp', 'fcc_feed_preheat_temp < 200 OR fcc_feed_preheat_temp > 280', 200, 280, 'medium', 'warn', '原料换热器出口预热温度影响提升管进料雾化效果，过低雾化差、过高易结焦，偏离工艺窗口提示复核'],
      ['FCC-RULE-RXN-TEMP', '反应温度限值', 'parameter_limit', 'metric', 'fcc_rxn_temp', 'fcc_rxn_temp < 490 OR fcc_rxn_temp > 530', 490, 530, 'medium', 'warn', '反应区温度与 ROT 联动控制产品分布，越限将导致汽油/柴油/液化气收率结构偏移'],
      ['FCC-RULE-FRAC-TOP-TEMP', '主分馏塔顶温度限值', 'parameter_limit', 'metric', 'fcc_main_frac_top_temp', 'fcc_main_frac_top_temp < 90 OR fcc_main_frac_top_temp > 130', 90, 130, 'medium', 'warn', '主分馏塔顶温度控制汽油干点，过高汽油变重、过低汽油收率下降，偏离窗口提示调整回流'],
      ['FCC-RULE-RECYCLE-RATIO', '油浆回炼比限值', 'parameter_limit', 'metric', 'fcc_recycle_ratio', 'fcc_recycle_ratio < 0 OR fcc_recycle_ratio > 0.3', 0, 0.3, 'low', 'notify', '油浆回炼比影响重油转化与生焦量，超出常规区间提示复核回炼策略与再生热平衡'],
      ['FCC-RULE-AIR-O2', '再生主风氧含量限值', 'parameter_limit', 'metric', 'fcc_rm_air_o2', 'fcc_rm_air_o2 < 18 OR fcc_rm_air_o2 > 23', 18, 23, 'medium', 'warn', '再生主风氧含量决定烧焦强度，过低再生不彻底、过高易超温，偏离提示复核风量与配风'],
      ['FCC-RULE-GASOLINE-SULFUR', '催化汽油硫含量排放约束', 'emission_constraint', 'metric', 'fcc_prod_gasoline_sulfur', 'fcc_prod_gasoline_sulfur > 50', null, 50, 'high', 'warn', '催化汽油硫含量须满足国VI（≤10~50 μg/g）排放约束，超标须后续精制处理'],
      ['FCC-RULE-GASOLINE-RON', '催化汽油辛烷值下限', 'parameter_limit', 'metric', 'fcc_prod_gasoline_ron', 'fcc_prod_gasoline_ron < 88', 88, null, 'medium', 'warn', '催化汽油研究法辛烷值是核心产品质量指标，低于 88 提示提高反应深度或复核催化剂活性'],
      ['FCC-RULE-LCO-CETANE', 'LCO 十六烷指数下限', 'parameter_limit', 'metric', 'fcc_prod_lco_cetane', 'fcc_prod_lco_cetane < 18', 18, null, 'low', 'notify', '轻循环油十六烷指数偏低影响其作为柴油调合组分的价值，提示复核切割与反应深度'],
      ['FCC-RULE-LPG-C3C4', '液化气 C3+C4 收率约束', 'parameter_limit', 'metric', 'fcc_prod_lpg_c3c4', 'fcc_prod_lpg_c3c4 < 90', 90, null, 'low', 'notify', '液化气 C3+C4 组分含量偏低提示吸收稳定系统操作（压力/温度/吸收剂量）需优化'],
      ['FCC-RULE-VGO-CCR', 'VGO 残炭值约束', 'raw_material_constraint', 'metric', 'fcc_rm_vgo_ccr', 'fcc_rm_vgo_ccr > 6', null, 6, 'medium', 'notify', 'VGO 康氏残炭值过高直接加重再生器烧焦负荷与生焦量，须关注掺渣比例与采购批次'],
      ['FCC-RULE-VGO-SULFUR', 'VGO 硫含量约束', 'raw_material_constraint', 'metric', 'fcc_rm_vgo_sulfur', 'fcc_rm_vgo_sulfur > 2', null, 2, 'medium', 'notify', 'VGO 硫含量过高传导至产品硫分并增加再生烟气 SOx 排放，须关注原料硫与脱硫负荷'],
      ['FCC-RULE-VGO-METAL', 'VGO 重金属约束', 'raw_material_constraint', 'metric', 'fcc_rm_vgo_metal', 'fcc_rm_vgo_metal > 30', null, 30, 'medium', 'notify', '原料重金属（Ni+V）过高会毒化催化剂活性，须关注采购批次或增加新鲜催化剂补充'],
      ['FCC-RULE-SLURRY-ASH', '油浆灰分约束', 'parameter_limit', 'metric', 'fcc_prod_slurry_ash', 'fcc_prod_slurry_ash > 0.3', null, 0.3, 'low', 'notify', '主分馏塔底油浆灰分（催化剂细粉）过高提示三旋/油浆系统跑剂，须关注催化剂损耗与外甩油浆品质'],
      ['FCC-RULE-REGEN-LOAD', '催化剂再生工段烧焦负荷约束', 'equipment_load', 'stage', 'FCC-RXN-REGEN', '再生器烧焦负荷不超过设计取热/烧焦能力上限', null, 110, 'medium', 'warn', '催化剂再生工段（FCC-RXN-REGEN）烧焦放热须与取热能力匹配，焦炭产率偏高导致烧焦负荷超额将引发再生器超温'],
      ['FCC-RULE-FORBIDDEN-ROT-STEP', '禁止提升管出口温度单次大幅调整', 'forbidden_adjustment', 'unit', 'R-101', '禁止在无安全确认流程下单次调整提升管出口温度设定值超过 ±10℃', -10, 10, 'high', 'block', 'ROT 单次大幅阶跃会引发反应-再生热平衡剧烈波动与产品质量突变，任何超过 ±10℃ 的单次调整须先走安全确认流程'],
    ]),
    cycle_types: [
      { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 },
      { code: 'regen', label: '再生', applies_to_class: 'regenerator', sort_order: 2 },
    ],
    prompt_domain_block:
      '【行业领域背景】本装置为催化裂化（FCC）生产线（VGO进料预热 → 提升管催化裂化反应 → 沉降汽提 → 催化剂再生烧焦 → 主分馏 → 吸收稳定）。' +
      '核心是反应-再生系统的热平衡与剂油比控制；关键操作参数包括提升管出口温度(ROT)、再生器密相温度、剂油比、主分馏塔顶温度、稳定塔压力等。' +
      '主要产品为催化汽油、液化气、轻循环油(LCO)、油浆。请结合催化裂化反应机理（碳正离子裂化）与反应-再生热平衡给出分析与建议。',
    graph_nodes: [
      ['fcc-f01',  'source',        'VGO 原料进料口',    80,  200, 't/h',   'F-01',  'FCC-RXN',  'FCC-RXN-RISER', null],
      ['fcc-e01',  'heat-exchanger','原料换热器',         240, 200, '℃',     'E-101', 'FCC-RXN',  'FCC-RXN-RISER', 'heat_exchanger'],
      ['fcc-r101', 'reactor',       '提升管反应器',       420, 140, '℃',     'R-101', 'FCC-RXN',  'FCC-RXN-RISER', 'riser_reactor'],
      ['fcc-f02',  'source',        '再生主风入口',       240, 420, 'Nm³/h', 'F-02',  'FCC-RXN',  'FCC-RXN-REGEN', null],
      ['fcc-rg101','reactor',       '再生器',             420, 380, '℃',     'RG-101','FCC-RXN',  'FCC-RXN-REGEN', 'regenerator'],
      ['fcc-c101', 'fractionator',  '主分馏塔',           640, 160, '℃',     'C-101', 'FCC-FRAC', 'FCC-FRAC-MAIN', 'fractionator'],
      ['fcc-sp01', 'sample',        '油浆采样点',         640, 400, null,    'SP-01', 'FCC-FRAC', 'FCC-FRAC-MAIN', null],
      ['fcc-s02',  'sink',          'LCO 产品出口',       860, 300, 't/h',   'S-02',  'FCC-FRAC', 'FCC-FRAC-MAIN', null],
      ['fcc-t201', 'tower',         '吸收稳定塔',         860, 120, 'MPa',   'T-201', 'FCC-ABS',  'FCC-ABS-STAB',  'absorber_tower'],
      ['fcc-s01',  'sink',          '催化汽油出口',       1060,80,  't/h',   'S-01',  'FCC-ABS',  'FCC-ABS-STAB',  null],
      ['fcc-s03',  'sink',          '液化气出口',         1060,200, 't/h',   'S-03',  'FCC-ABS',  'FCC-ABS-STAB',  null],
      ['fcc-s04',  'sink',          '油浆出口',           860,  480, 't/h',   'S-04',  'FCC-FRAC', 'FCC-FRAC-MAIN', null],
    ].map((n) => ({ node_id: n[0], node_type: n[1], display_name: n[2], x: n[3], y: n[4], z: 0, unit: n[5], node_code: n[6], parent_area_code: n[7], parent_stage_code: n[8], equipment_class: n[9], process_code: 'fcc' })),
    graph_edges: [
      ['fcce-f01-e01',   'fcc-f01',  'fcc-e01',  'material', 'VGO 原料'],
      ['fcce-e01-r101',  'fcc-e01',  'fcc-r101', 'material', '预热 VGO'],
      ['fcce-f02-rg101', 'fcc-f02',  'fcc-rg101','material', '再生主风'],
      ['fcce-r101-rg101','fcc-r101', 'fcc-rg101','material', '待生催化剂'],
      ['fcce-rg101-r101','fcc-rg101','fcc-r101', 'material', '再生催化剂'],
      ['fcce-r101-c101', 'fcc-r101', 'fcc-c101', 'material', '反应油气'],
      ['fcce-c101-t201', 'fcc-c101', 'fcc-t201', 'material', '粗汽油+富气'],
      ['fcce-c101-s02',  'fcc-c101', 'fcc-s02',  'material', '轻循环油 LCO'],
      ['fcce-c101-sp01', 'fcc-c101', 'fcc-sp01', 'material', '塔底油浆采样'],
      ['fcce-sp01-s04',  'fcc-sp01', 'fcc-s04',  'material', '外甩油浆'],
      ['fcce-sp01-r101', 'fcc-sp01', 'fcc-r101', 'material', '油浆回炼', 1],
      ['fcce-t201-s01',  'fcc-t201', 'fcc-s01',  'material', '稳定催化汽油'],
      ['fcce-t201-s03',  'fcc-t201', 'fcc-s03',  'material', '液化气'],
    ].map((e) => ({ edge_id: e[0], from_node: e[1], to_node: e[2], edge_type: e[3], medium: e[4], is_feedback_loop: e[5] || 0 })),
    node_metrics: [
      ['fcc-f01', 'fcc_rm_vgo_density', 1, 1], ['fcc-f01', 'fcc_rm_vgo_ccr', 2, 1], ['fcc-f01', 'fcc_rm_vgo_sulfur', 3, 1], ['fcc-f01', 'fcc_rm_vgo_metal', 4, 1],
      ['fcc-e01', 'fcc_feed_preheat_temp', 1, 1],
      ['fcc-r101', 'fcc_riser_outlet_temp', 1, 1], ['fcc-r101', 'fcc_rxn_temp', 2, 1], ['fcc-r101', 'fcc_cat_to_oil', 3, 1],
      ['fcc-f02', 'fcc_rm_air_o2', 1, 1],
      ['fcc-rg101', 'fcc_regen_dense_temp', 1, 1],
      ['fcc-c101', 'fcc_main_frac_top_temp', 1, 1],
      ['fcc-t201', 'fcc_stab_pressure', 1, 1],
      ['fcc-sp01', 'fcc_prod_slurry_density', 1, 1], ['fcc-sp01', 'fcc_prod_slurry_ash', 2, 1], ['fcc-sp01', 'fcc_recycle_ratio', 3, 1],
      ['fcc-s01', 'fcc_prod_gasoline_ron', 1, 1], ['fcc-s01', 'fcc_prod_gasoline_sulfur', 2, 1],
      ['fcc-s02', 'fcc_prod_lco_density', 1, 1], ['fcc-s02', 'fcc_prod_lco_cetane', 2, 1],
      ['fcc-s03', 'fcc_prod_lpg_c3c4', 1, 1],
    ].map((m) => ({ node_id: m[0], field_code: m[1], sort_order: m[2], is_external_send: m[3] })),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 2：乙烯裂解 Ethylene Cracking（前缀 ec_）
// ════════════════════════════════════════════════════════════════════════════
const EC_PACK = {
  manifest: {
    pack_id: 'builtin-ethylene', pack_name: '乙烯裂解标准装置（预制模板）',
    industry: 'ethylene_cracking', version: '1.0.0',
    created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'ethylene',
  },
  payload: {
    equipment_classes: [
      { class_code: 'cracking_furnace', class_name: '裂解炉', icon: '🔥', sort_order: 90,
        attr_template: [
          { key: 'design_cot_c', label: '设计出口温度 COT', unit: '°C', type: 'number', required: true },
          { key: 'coil_count', label: '炉管组数', unit: '组', type: 'number', required: false },
          { key: 'design_steam_ratio', label: '设计汽烃比', unit: '', type: 'number', required: false },
        ],
        ports: ['feed', 'steam_in', 'cracked_gas_out', 'flue_gas'] },
      { class_code: 'quench_tower', class_name: '急冷塔', icon: '💧', sort_order: 91,
        attr_template: [
          { key: 'diameter_m', label: '塔径', unit: 'm', type: 'number', required: true },
          { key: 'quench_medium', label: '急冷介质', unit: '', type: 'text', required: false },
        ],
        ports: ['gas_in', 'gas_out', 'oil_out', 'water_out'] },
      { class_code: 'gas_compressor', class_name: '裂解气压缩机', icon: '🌀', sort_order: 92,
        attr_template: [
          { key: 'stage_count', label: '压缩级数', unit: '级', type: 'number', required: true },
          { key: 'discharge_pressure', label: '出口压力', unit: 'MPa', type: 'number', required: true },
        ],
        ports: ['suction', 'discharge'] },
      { class_code: 'splitter_column', class_name: '精馏塔（分离）', icon: '🧊', sort_order: 93,
        attr_template: [
          { key: 'tray_count', label: '理论板数', unit: '块', type: 'number', required: false },
          { key: 'operating_temp', label: '操作温度', unit: '°C', type: 'number', required: false },
        ],
        ports: ['feed', 'overhead', 'bottoms', 'reflux'] },
    ],
    area_defs: [
      { area_code: 'EC-FURN',   area_name: '裂解炉区',     area_segment: 1, sort_order: 1 },
      { area_code: 'EC-QUENCH', area_name: '急冷区',       area_segment: 2, sort_order: 2 },
      { area_code: 'EC-COMP',   area_name: '压缩区',       area_segment: 3, sort_order: 3 },
      { area_code: 'EC-SEP',    area_name: '分离精馏区',   area_segment: 4, sort_order: 4 },
    ],
    stage_defs: [
      { stage_code: 'EC-FURN-CRACK', stage_name: '裂解反应',   area_code: 'EC-FURN',   sort_order: 1 },
      { stage_code: 'EC-QUENCH-OIL', stage_name: '油急冷',     area_code: 'EC-QUENCH', sort_order: 1 },
      { stage_code: 'EC-COMP-GAS',   stage_name: '裂解气压缩', area_code: 'EC-COMP',   sort_order: 1 },
      { stage_code: 'EC-SEP-COLD',   stage_name: '深冷分离',   area_code: 'EC-SEP',    sort_order: 1 },
      { stage_code: 'EC-SEP-C2',     stage_name: '乙烯精馏',   area_code: 'EC-SEP',    sort_order: 2 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-EC-NAPHTHA', graph_node_code: 'F-01', material_name: '石脑油', material_category: '液体原料', default_unit: 't',
        description: '裂解原料石脑油（对应图谱 F-01 → H-101）', sort_order: 1,
        metrics: [
          { field_code: 'ec_rm_naphtha_density',  field_name: '石脑油密度', unit: 'g/cm³', sort_order: 1, description: '石脑油原料密度' },
          { field_code: 'ec_rm_naphtha_pona_p',   field_name: '石脑油正构烷烃含量', unit: '%', sort_order: 2, description: '正构烷烃(P)含量，影响乙烯收率' },
          { field_code: 'ec_rm_naphtha_final_bp', field_name: '石脑油终馏点', unit: '℃', sort_order: 3, description: '终馏点，影响裂解结焦倾向' },
        ] },
      { material_code: 'RM-EC-STEAM', graph_node_code: 'F-02', material_name: '稀释蒸汽', material_category: '公用工程', default_unit: 't',
        description: '裂解炉稀释蒸汽（对应图谱 F-02 → H-101）', sort_order: 2,
        metrics: [
          { field_code: 'ec_rm_steam_temp', field_name: '稀释蒸汽温度', unit: '℃', sort_order: 1, description: '稀释蒸汽过热温度' },
        ] },
    ],
    product_defs: [
      { product_code: 'PROD-EC-ETHYLENE', graph_node_code: 'S-01', product_name: '乙烯', product_type: 'product', default_unit: 't',
        description: '乙烯精馏塔顶聚合级乙烯产品（对应图谱 C-301 → S-01）', sort_order: 1,
        metrics: [
          { field_code: 'ec_prod_ethylene_purity', field_name: '乙烯纯度', unit: '%', sort_order: 1 },
        ] },
      { product_code: 'PROD-EC-PROPYLENE', graph_node_code: 'S-02', product_name: '丙烯', product_type: 'product', default_unit: 't',
        description: '丙烯精馏塔顶聚合级丙烯产品（对应图谱 C-302 → S-02）', sort_order: 2,
        metrics: [
          { field_code: 'ec_prod_propylene_purity', field_name: '丙烯纯度', unit: '%', sort_order: 1 },
        ] },
      { product_code: 'PROD-EC-PYGAS', graph_node_code: 'S-03', product_name: '裂解汽油', product_type: 'intermediate', default_unit: 't',
        description: '急冷塔底裂解汽油（对应图谱 Q-101 → SP-01）', sort_order: 3,
        metrics: [
          { field_code: 'ec_prod_pygas_density', field_name: '裂解汽油密度', unit: 'g/cm³', sort_order: 1 },
        ] },
    ],
    field_dictionary: [
      // 工艺测点
      { field_code: 'ec_col_outlet_temp', field_name: '裂解炉出口温度 COT', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'critical', safe_range_min: 820, safe_range_max: 870, description: '裂解炉（H-101）出口温度（COT），决定裂解深度与乙烯/丙烯比，核心控制参数' },
      { field_code: 'ec_steam_ratio', field_name: '汽烃比', unit: '', field_category: 'process', standard_field_type: null, sensitivity_level: 'high', safe_range_min: 0.4, safe_range_max: 0.8, description: '稀释蒸汽与原料烃质量比，抑制结焦并提高烯烃收率' },
      { field_code: 'ec_residence_time', field_name: '炉管停留时间', unit: 's', field_category: 'process', standard_field_type: null, sensitivity_level: 'medium', safe_range_min: 0.1, safe_range_max: 0.5, description: '裂解炉管内停留时间，短停留有利于乙烯收率' },
      { field_code: 'ec_quench_oil_temp', field_name: '急冷油温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'medium', safe_range_min: 160, safe_range_max: 200, description: '油急冷塔（Q-101）急冷油温度，控制裂解气快速降温终止反应' },
      { field_code: 'ec_comp_discharge_press', field_name: '裂解气压缩机出口压力', unit: 'MPa', field_category: 'process', standard_field_type: 'pressure', sensitivity_level: 'high', safe_range_min: 3.0, safe_range_max: 4.0, description: '裂解气压缩机（K-201）出口压力，为深冷分离提供压力条件' },
      { field_code: 'ec_demethanizer_temp', field_name: '脱甲烷塔温度', unit: '℃', field_category: 'process', standard_field_type: 'temperature', sensitivity_level: 'high', safe_range_min: -100, safe_range_max: -90, description: '脱甲烷塔（C-201）操作温度，深冷分离甲烷/氢气' },
      { field_code: 'ec_c2_splitter_reflux', field_name: '乙烯精馏塔回流比', unit: '', field_category: 'process', standard_field_type: null, sensitivity_level: 'medium', safe_range_min: 3, safe_range_max: 6, description: '乙烯精馏塔（C-301）回流比，决定乙烯产品纯度' },
      // 原料检验
      { field_code: 'ec_rm_naphtha_density', field_name: '石脑油密度', unit: 'g/cm³', field_category: 'raw_material', standard_field_type: 'density', sensitivity_level: 'medium', safe_range_min: 0.65, safe_range_max: 0.75, description: '石脑油原料密度检验值' },
      { field_code: 'ec_rm_naphtha_pona_p', field_name: '石脑油正构烷烃含量', unit: '%', field_category: 'raw_material', standard_field_type: 'concentration', sensitivity_level: 'high', safe_range_min: 30, safe_range_max: 80, description: '正构烷烃(P)含量，影响乙烯收率' },
      { field_code: 'ec_rm_naphtha_final_bp', field_name: '石脑油终馏点', unit: '℃', field_category: 'raw_material', standard_field_type: 'temperature', sensitivity_level: 'medium', safe_range_min: 150, safe_range_max: 200, description: '终馏点，影响裂解结焦倾向' },
      { field_code: 'ec_rm_steam_temp', field_name: '稀释蒸汽温度', unit: '℃', field_category: 'raw_material', standard_field_type: 'temperature', sensitivity_level: 'low', safe_range_min: 180, safe_range_max: 220, description: '稀释蒸汽过热温度' },
      // 产品 / 中间产物
      { field_code: 'ec_prod_ethylene_purity', field_name: '乙烯纯度', unit: '%', field_category: 'product', standard_field_type: 'concentration', sensitivity_level: 'high', safe_range_min: 99.9, safe_range_max: 99.99, description: '聚合级乙烯纯度，核心产品质量指标' },
      { field_code: 'ec_prod_propylene_purity', field_name: '丙烯纯度', unit: '%', field_category: 'product', standard_field_type: 'concentration', sensitivity_level: 'high', safe_range_min: 99.5, safe_range_max: 99.8, description: '聚合级丙烯纯度' },
      { field_code: 'ec_prod_pygas_density', field_name: '裂解汽油密度', unit: 'g/cm³', field_category: 'intermediate', standard_field_type: 'density', sensitivity_level: 'low', safe_range_min: 0.78, safe_range_max: 0.88, description: '急冷塔底裂解汽油密度' },
    ],
    field_classification: [
      ['ec_col_outlet_temp','process','A'], ['ec_steam_ratio','process','A'], ['ec_residence_time','process','A'],
      ['ec_quench_oil_temp','process','A'], ['ec_comp_discharge_press','process','A'], ['ec_demethanizer_temp','process','A'],
      ['ec_c2_splitter_reflux','process','A'],
      ['ec_rm_naphtha_density','raw_material','B'], ['ec_rm_naphtha_pona_p','raw_material','B'], ['ec_rm_naphtha_final_bp','raw_material','B'],
      ['ec_rm_steam_temp','raw_material','B'],
      ['ec_prod_ethylene_purity','product','B'], ['ec_prod_propylene_purity','product','B'], ['ec_prod_pygas_density','intermediate','B'],
    ].map((c) => ({ field_code: c[0], field_category: c[1], classification: c[2], notes: c[1] === 'process' ? '工艺操作参数——可逆脱敏' : '检验/质量指标——可脱敏外发' })),
    industrial_limits: [
      { param_code: 'ec_col_outlet_temp', param_name: '裂解炉出口温度 COT', min_value: 700, max_value: 900, unit: '℃' },
      { param_code: 'ec_steam_ratio', param_name: '汽烃比', min_value: 0.2, max_value: 1.2, unit: '' },
      { param_code: 'ec_quench_oil_temp', param_name: '急冷油温度', min_value: 120, max_value: 240, unit: '℃' },
      { param_code: 'ec_comp_discharge_press', param_name: '裂解气压缩机出口压力', min_value: 2.0, max_value: 4.5, unit: 'MPa' },
      { param_code: 'ec_demethanizer_temp', param_name: '脱甲烷塔温度', min_value: -120, max_value: -70, unit: '℃' },
      { param_code: 'ec_residence_time', param_name: '炉管停留时间', min_value: 0.05, max_value: 1.0, unit: 's' },
      { param_code: 'ec_c2_splitter_reflux', param_name: '乙烯精馏塔回流比', min_value: 1, max_value: 10, unit: '' },
      { param_code: 'ec_rm_steam_temp', param_name: '稀释蒸汽温度', min_value: 150, max_value: 250, unit: '℃' },
    ],
    constraint_rules: rules([
      ['EC-RULE-COT', '裂解炉出口温度安全边界', 'safety_boundary', 'metric', 'ec_col_outlet_temp', 'ec_col_outlet_temp < 820 OR ec_col_outlet_temp > 870', 820, 870, 'high', 'block', '裂解炉出口温度（COT）是裂解深度核心参数，过高加剧结焦/缩短炉管寿命，过低降低烯烃收率，越限阻断'],
      ['EC-RULE-DEMETH-TEMP', '脱甲烷塔温度安全边界', 'safety_boundary', 'metric', 'ec_demethanizer_temp', 'ec_demethanizer_temp < -100 OR ec_demethanizer_temp > -90', -100, -90, 'high', 'block', '脱甲烷塔深冷分离温度偏离将导致甲烷/氢气与乙烯分离恶化、乙烯损失或带甲烷，越限阻断并复核冷箱'],
      ['EC-RULE-STEAM-RATIO', '汽烃比下限约束', 'parameter_limit', 'metric', 'ec_steam_ratio', 'ec_steam_ratio < 0.4', 0.4, null, 'high', 'warn', '汽烃比过低将显著加剧炉管结焦，须维持在设计下限以上'],
      ['EC-RULE-RESIDENCE', '炉管停留时间限值', 'parameter_limit', 'metric', 'ec_residence_time', 'ec_residence_time < 0.1 OR ec_residence_time > 0.5', 0.1, 0.5, 'medium', 'warn', '炉管停留时间过长二次反应加剧、乙烯收率下降并结焦，过短则裂解不足，须维持在设计窗口'],
      ['EC-RULE-QUENCH-TEMP', '急冷油温度限值', 'parameter_limit', 'metric', 'ec_quench_oil_temp', 'ec_quench_oil_temp < 160 OR ec_quench_oil_temp > 200', 160, 200, 'medium', 'warn', '油急冷温度控制裂解气快速终止反应，过高二次反应继续、过低急冷油黏度上升，偏离窗口提示复核'],
      ['EC-RULE-COMP-PRESS', '裂解气压缩机出口压力限值', 'parameter_limit', 'metric', 'ec_comp_discharge_press', 'ec_comp_discharge_press < 3.0 OR ec_comp_discharge_press > 4.0', 3.0, 4.0, 'medium', 'warn', '压缩机出口压力为深冷分离提供压力条件，超出范围影响分离效率与能耗'],
      ['EC-RULE-C2-REFLUX', '乙烯精馏塔回流比限值', 'parameter_limit', 'metric', 'ec_c2_splitter_reflux', 'ec_c2_splitter_reflux < 3 OR ec_c2_splitter_reflux > 6', 3, 6, 'medium', 'warn', '乙烯精馏塔回流比决定产品纯度与能耗，过低纯度不达标、过高能耗激增，偏离窗口提示优化'],
      ['EC-RULE-STEAM-TEMP', '稀释蒸汽温度限值', 'parameter_limit', 'metric', 'ec_rm_steam_temp', 'ec_rm_steam_temp < 180 OR ec_rm_steam_temp > 220', 180, 220, 'low', 'notify', '稀释蒸汽过热温度偏离影响炉管入口工况与汽烃混合，提示复核蒸汽系统'],
      ['EC-RULE-ETHYLENE-PURITY', '乙烯纯度下限约束', 'parameter_limit', 'metric', 'ec_prod_ethylene_purity', 'ec_prod_ethylene_purity < 99.9', 99.9, null, 'high', 'warn', '聚合级乙烯纯度须 ≥99.9%，低于此值无法满足下游聚合装置要求'],
      ['EC-RULE-PROPYLENE-PURITY', '丙烯纯度下限约束', 'parameter_limit', 'metric', 'ec_prod_propylene_purity', 'ec_prod_propylene_purity < 99.5', 99.5, null, 'high', 'warn', '聚合级丙烯纯度须 ≥99.5%，低于此值无法满足下游聚丙烯装置要求'],
      ['EC-RULE-PYGAS-DENSITY', '裂解汽油密度约束', 'parameter_limit', 'metric', 'ec_prod_pygas_density', 'ec_prod_pygas_density < 0.78 OR ec_prod_pygas_density > 0.88', 0.78, 0.88, 'low', 'notify', '急冷塔底裂解汽油密度反映裂解深度与重组分含量，偏离常规区间提示复核裂解工况'],
      ['EC-RULE-NAPHTHA-PONA', '石脑油正构烷烃含量约束', 'raw_material_constraint', 'metric', 'ec_rm_naphtha_pona_p', 'ec_rm_naphtha_pona_p < 30', 30, null, 'medium', 'notify', '石脑油正构烷烃(P)含量决定乙烯收率上限，偏低将显著降低乙烯产率，须关注原料结构'],
      ['EC-RULE-NAPHTHA-FBP', '石脑油终馏点约束', 'raw_material_constraint', 'metric', 'ec_rm_naphtha_final_bp', 'ec_rm_naphtha_final_bp > 200', null, 200, 'medium', 'notify', '石脑油终馏点过高重组分增多，裂解结焦倾向上升、缩短运行周期，须关注原料切割'],
      ['EC-RULE-FURN-LOAD', '裂解炉处理负荷约束', 'equipment_load', 'stage', 'EC-FURN-CRACK', '裂解炉进料负荷不超过设计能力上限', null, 110, 'medium', 'warn', '裂解反应工段（EC-FURN-CRACK）进料超载将导致 COT 难以维持、停留时间偏移与结焦加速'],
      ['EC-RULE-FUEL-ENERGY', '裂解炉区燃料消耗约束', 'energy_constraint', 'area', 'EC-FURN', '裂解炉燃料消耗不超过装置能耗定额上限', null, null, 'medium', 'notify', '裂解炉区（EC-FURN）是主要燃料消耗单元，超定额消耗提示能源管理人员关注炉效与结焦状况'],
      ['EC-RULE-FORBIDDEN-COT-STEP', '禁止裂解炉出口温度单次大幅调整', 'forbidden_adjustment', 'unit', 'H-101', '禁止在无安全确认流程下单次调整裂解炉出口温度设定值超过 ±15℃', -15, 15, 'high', 'block', 'COT 单次大幅阶跃会引发炉管热应力骤变与产品分布剧烈波动，超过 ±15℃ 的单次调整须先走安全确认流程'],
    ]),
    cycle_types: [
      { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 },
      { code: 'decoking', label: '清焦', applies_to_class: 'cracking_furnace', sort_order: 2 },
    ],
    prompt_domain_block:
      '【行业领域背景】本装置为乙烯裂解生产线（石脑油+稀释蒸汽 → 裂解炉高温裂解 → 油/水急冷 → 裂解气压缩 → 深冷分离 → 乙烯/丙烯精馏）。' +
      '核心是裂解炉出口温度(COT)、汽烃比与停留时间对裂解深度与烯烃收率的影响，以及深冷分离的精馏纯度控制。' +
      '主要产品为聚合级乙烯、丙烯，副产裂解汽油。请结合自由基裂解机理与急冷-压缩-深冷分离流程给出分析与建议。',
    graph_nodes: [
      ['ec-f01',  'source',         '石脑油进料口',     80,  180, 't/h',  'F-01',  'EC-FURN',   'EC-FURN-CRACK', null],
      ['ec-f02',  'source',         '稀释蒸汽入口',     80,  360, 't/h',  'F-02',  'EC-FURN',   'EC-FURN-CRACK', null],
      ['ec-h101', 'furnace',        '裂解炉',           300, 260, '℃',    'H-101', 'EC-FURN',   'EC-FURN-CRACK', 'cracking_furnace'],
      ['ec-q101', 'tower',          '油急冷塔',         520, 200, '℃',    'Q-101', 'EC-QUENCH', 'EC-QUENCH-OIL', 'quench_tower'],
      ['ec-sp01', 'sample',         '裂解汽油采样点',   520, 420, null,   'SP-01', 'EC-QUENCH', 'EC-QUENCH-OIL', null],
      ['ec-k201', 'unit',           '裂解气压缩机',     740, 200, 'MPa',  'K-201', 'EC-COMP',   'EC-COMP-GAS',   'gas_compressor'],
      ['ec-c201', 'fractionator',   '脱甲烷塔',         940, 120, '℃',    'C-201', 'EC-SEP',    'EC-SEP-COLD',   'splitter_column'],
      ['ec-c301', 'fractionator',   '乙烯精馏塔',       1140,80,  '',     'C-301', 'EC-SEP',    'EC-SEP-C2',     'splitter_column'],
      ['ec-c302', 'fractionator',   '丙烯精馏塔',       1140,240, '',     'C-302', 'EC-SEP',    'EC-SEP-C2',     'splitter_column'],
      ['ec-s01',  'sink',           '乙烯产品出口',     1340,80,  't/h',  'S-01',  'EC-SEP',    'EC-SEP-C2',     null],
      ['ec-s02',  'sink',           '丙烯产品出口',     1340,240, 't/h',  'S-02',  'EC-SEP',    'EC-SEP-C2',     null],
      ['ec-s03',  'sink',           '裂解汽油出口',     740,  420, 't/h',  'S-03',  'EC-QUENCH', 'EC-QUENCH-OIL', null],
    ].map((n) => ({ node_id: n[0], node_type: n[1], display_name: n[2], x: n[3], y: n[4], z: 0, unit: n[5], node_code: n[6], parent_area_code: n[7], parent_stage_code: n[8], equipment_class: n[9], process_code: 'ethylene' })),
    graph_edges: [
      ['ece-f01-h101', 'ec-f01',  'ec-h101', 'material', '石脑油原料'],
      ['ece-f02-h101', 'ec-f02',  'ec-h101', 'energy',   '稀释蒸汽'],
      ['ece-h101-q101','ec-h101', 'ec-q101', 'material', '裂解气（约840℃）'],
      ['ece-q101-k201','ec-q101', 'ec-k201', 'material', '急冷后裂解气'],
      ['ece-q101-sp01','ec-q101', 'ec-sp01', 'material', '塔底裂解汽油采样'],
      ['ece-sp01-s03', 'ec-sp01', 'ec-s03',  'material', '裂解汽油'],
      ['ece-k201-c201','ec-k201', 'ec-c201', 'material', '加压裂解气'],
      ['ece-c201-c301','ec-c201', 'ec-c301', 'material', 'C2 馏分'],
      ['ece-c201-c302','ec-c201', 'ec-c302', 'material', 'C3 馏分'],
      ['ece-c301-s01', 'ec-c301', 'ec-s01',  'material', '聚合级乙烯'],
      ['ece-c302-s02', 'ec-c302', 'ec-s02',  'material', '聚合级丙烯'],
    ].map((e) => ({ edge_id: e[0], from_node: e[1], to_node: e[2], edge_type: e[3], medium: e[4], is_feedback_loop: e[5] || 0 })),
    node_metrics: [
      ['ec-f01', 'ec_rm_naphtha_density', 1, 1], ['ec-f01', 'ec_rm_naphtha_pona_p', 2, 1], ['ec-f01', 'ec_rm_naphtha_final_bp', 3, 1],
      ['ec-f02', 'ec_rm_steam_temp', 1, 1],
      ['ec-h101', 'ec_col_outlet_temp', 1, 1], ['ec-h101', 'ec_steam_ratio', 2, 1], ['ec-h101', 'ec_residence_time', 3, 1],
      ['ec-q101', 'ec_quench_oil_temp', 1, 1],
      ['ec-sp01', 'ec_prod_pygas_density', 1, 1],
      ['ec-k201', 'ec_comp_discharge_press', 1, 1],
      ['ec-c201', 'ec_demethanizer_temp', 1, 1],
      ['ec-c301', 'ec_c2_splitter_reflux', 1, 1], ['ec-c301', 'ec_prod_ethylene_purity', 2, 1],
      ['ec-s01', 'ec_prod_ethylene_purity', 1, 1],
      ['ec-s02', 'ec_prod_propylene_purity', 1, 1],
    ].map((m) => ({ node_id: m[0], field_code: m[1], sort_order: m[2], is_external_send: m[3] })),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 3：催化重整 Catalytic Reforming（前缀 crf_）
// ════════════════════════════════════════════════════════════════════════════
const CRF_DICT = fd([
  ['crf_reactor_inlet_temp', '重整反应器入口温度', '℃', 'process', 'temperature', 'high', 490, 530, '重整反应器入口温度，决定芳构化深度与辛烷值'],
  ['crf_reactor_pressure', '重整反应压力', 'MPa', 'process', 'pressure', 'high', 0.3, 1.5, '重整反应系统压力，低压有利于芳烃生成'],
  ['crf_h2_oil_ratio', '氢油比', '', 'process', null, 'medium', 3, 8, '循环氢与进料摩尔比，抑制结焦'],
  ['crf_recycle_h2_purity', '循环氢纯度', '%', 'process', 'concentration', 'medium', 80, 92, '循环氢气纯度，影响反应与催化剂寿命'],
  ['crf_space_velocity', '体积空速', 'h⁻¹', 'process', null, 'medium', 1, 3, '进料体积空速，影响转化率'],
  ['crf_stab_top_temp', '稳定塔顶温度', '℃', 'process', 'temperature', 'medium', 60, 120, '稳定塔顶温度，控制重整生成油蒸气压'],
  ['crf_delta_t_rxn', '反应器温降', '℃', 'process', 'temperature', 'medium', 30, 80, '各段反应器进出口温降，反映吸热反应深度'],
  ['crf_ccr_regen_temp', 'CCR 再生器温度', '℃', 'process', 'temperature', 'high', 480, 540, '连续催化剂再生器烧焦温度'],
  ['crf_chloride_ppm', '再生氯化度', 'μg/g', 'process', 'concentration', 'medium', 0.5, 2.0, '再生催化剂氯含量，维持酸性功能'],
  ['crf_rm_naphtha_density', '石脑油密度', 'g/cm³', 'raw_material', 'density', 'medium', 0.70, 0.78, '重整原料石脑油密度'],
  ['crf_rm_naphtha_sulfur', '石脑油硫含量', 'μg/g', 'raw_material', 'concentration', 'high', 0, 0.5, '原料硫含量，须深度脱硫保护催化剂'],
  ['crf_rm_naphtha_arene_potential', '石脑油芳烃潜含量', '%', 'raw_material', 'concentration', 'medium', 30, 60, '芳烃潜含量，决定重整辛烷值上限'],
  ['crf_rm_naphtha_nitrogen', '石脑油氮含量', 'μg/g', 'raw_material', 'concentration', 'high', 0, 1, '原料氮含量，须低于 1ppm 保护催化剂'],
  ['crf_rm_naphtha_ibp', '石脑油初馏点', '℃', 'raw_material', 'temperature', 'low', 60, 90, '石脑油初馏点，影响轻组分含量'],
  ['crf_rm_naphtha_fbp', '石脑油终馏点', '℃', 'raw_material', 'temperature', 'medium', 140, 190, '石脑油终馏点，过高则重芳烃/结焦风险增大'],
  ['crf_prod_reformate_ron', '重整生成油辛烷值', '', 'product', null, 'high', 90, 102, '重整生成油研究法辛烷值，核心产品指标'],
  ['crf_prod_reformate_arene', '重整生成油芳烃含量', '%', 'product', 'concentration', 'high', 50, 75, '重整生成油芳烃含量'],
  ['crf_prod_h2_purity', '副产氢气纯度', '%', 'product', 'concentration', 'medium', 80, 95, '重整副产氢气纯度，供下游加氢装置'],
  ['crf_prod_benzene_precursor', '苯前驱体含量', '%', 'product', 'concentration', 'medium', 5, 15, '重整生成油中苯/苯前驱体含量（影响下游芳烃抽提收率）'],
  ['crf_prod_lpg_c3c4', '重整液化气 C3+C4', '%', 'intermediate', 'concentration', 'low', 5, 15, '重整副产液化气中 C3+C4 含量'],
]);
const CRF_PACK = {
  manifest: { pack_id: 'builtin-reforming', pack_name: '催化重整标准装置（预制模板）', industry: 'catalytic_reforming', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'reforming' },
  payload: {
    equipment_classes: [
      { class_code: 'ccr_regenerator', class_name: 'CCR 连续再生器', icon: '♻️', sort_order: 83,
        attr_template: [
          { key: 'catalyst_circulation_kgh', label: '催化剂循环量', unit: 'kg/h', type: 'number', required: true },
          { key: 'regen_zones', label: '再生段数', unit: '段', type: 'number', required: false },
        ],
        ports: ['spent_cat_in', 'regen_cat_out', 'chloride_in', 'flue_gas'] },
      { class_code: 'radial_reactor', class_name: '径向反应器', icon: '🧲', sort_order: 84,
        attr_template: [
          { key: 'catalyst_volume_m3', label: '催化剂装填量', unit: 'm³', type: 'number', required: true },
          { key: 'reactor_stages', label: '反应器段数', unit: '段', type: 'number', required: false },
        ],
        ports: ['feed', 'product_out', 'cat_in', 'cat_out'] },
    ],
    area_defs: [
      { area_code: 'CRF-PRE', area_name: '预处理区', area_segment: 1, sort_order: 1 },
      { area_code: 'CRF-RXN', area_name: '重整反应区', area_segment: 2, sort_order: 2 },
      { area_code: 'CRF-SEP', area_name: '分离区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'CRF-PRE-HDS', stage_name: '原料预加氢', area_code: 'CRF-PRE', sort_order: 1 },
      { stage_code: 'CRF-RXN-REACT', stage_name: '重整反应', area_code: 'CRF-RXN', sort_order: 1 },
      { stage_code: 'CRF-SEP-STAB', stage_name: '稳定分离', area_code: 'CRF-SEP', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-CRF-NAPHTHA', graph_node_code: 'F-01', material_name: '石脑油', material_category: '液体原料', default_unit: 't', description: '重整原料石脑油（深度脱硫后）', sort_order: 1,
        metrics: [
          { field_code: 'crf_rm_naphtha_density', field_name: '石脑油密度', unit: 'g/cm³', sort_order: 1 },
          { field_code: 'crf_rm_naphtha_sulfur', field_name: '石脑油硫含量', unit: 'μg/g', sort_order: 2 },
          { field_code: 'crf_rm_naphtha_arene_potential', field_name: '芳烃潜含量', unit: '%', sort_order: 3 },
        ] },
    ],
    product_defs: [
      { product_code: 'PROD-CRF-REFORMATE', graph_node_code: 'S-01', product_name: '重整生成油', product_type: 'product', default_unit: 't', description: '高辛烷值重整生成油', sort_order: 1,
        metrics: [
          { field_code: 'crf_prod_reformate_ron', field_name: '辛烷值', unit: '', sort_order: 1 },
          { field_code: 'crf_prod_reformate_arene', field_name: '芳烃含量', unit: '%', sort_order: 2 },
        ] },
      { product_code: 'PROD-CRF-H2', graph_node_code: 'S-02', product_name: '副产氢气', product_type: 'product', default_unit: 'Nm³', description: '重整副产氢气', sort_order: 2,
        metrics: [ { field_code: 'crf_prod_h2_purity', field_name: '氢气纯度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-CRF-LPG', graph_node_code: 'S-03', product_name: '重整液化气', product_type: 'intermediate', default_unit: 't', description: '重整副产液化气', sort_order: 3,
        metrics: [ { field_code: 'crf_prod_lpg_c3c4', field_name: 'C3+C4', unit: '%', sort_order: 1 } ] },
    ],
    field_dictionary: CRF_DICT,
    field_classification: clsFromDict(CRF_DICT),
    industrial_limits: [
      { param_code: 'crf_reactor_inlet_temp', param_name: '重整反应器入口温度', min_value: 400, max_value: 560, unit: '℃' },
      { param_code: 'crf_reactor_pressure', param_name: '重整反应压力', min_value: 0.1, max_value: 2.5, unit: 'MPa' },
      { param_code: 'crf_recycle_h2_purity', param_name: '循环氢纯度', min_value: 60, max_value: 100, unit: '%' },
      { param_code: 'crf_h2_oil_ratio', param_name: '氢油比', min_value: 1, max_value: 12, unit: '' },
      { param_code: 'crf_ccr_regen_temp', param_name: 'CCR 再生器温度', min_value: 420, max_value: 580, unit: '℃' },
      { param_code: 'crf_rm_naphtha_sulfur', param_name: '石脑油硫含量', min_value: 0, max_value: 2, unit: 'μg/g' },
      { param_code: 'crf_space_velocity', param_name: '体积空速', min_value: 0.5, max_value: 5, unit: 'h⁻¹' },
      { param_code: 'crf_chloride_ppm', param_name: '再生氯化度', min_value: 0, max_value: 5, unit: 'μg/g' },
      { param_code: 'crf_stab_top_temp', param_name: '稳定塔顶温度', min_value: 40, max_value: 160, unit: '℃' },
    ],
    constraint_rules: rules([
      ['CRF-RULE-INLET-TEMP', '重整反应器入口温度安全边界', 'safety_boundary', 'metric', 'crf_reactor_inlet_temp', 'crf_reactor_inlet_temp < 490 OR crf_reactor_inlet_temp > 530', 490, 530, 'high', 'block', '重整反应器入口温度过高加剧裂化与积碳、缩短催化剂寿命，越限阻断'],
      ['CRF-RULE-PRESSURE', '重整反应压力安全边界', 'safety_boundary', 'metric', 'crf_reactor_pressure', 'crf_reactor_pressure < 0.3 OR crf_reactor_pressure > 1.5', 0.3, 1.5, 'high', 'block', '重整反应系统压力低压有利于芳烃生成但过低影响氢分压与结焦，过高降低芳构化选择性，越出安全边界阻断'],
      ['CRF-RULE-CCR-TEMP', 'CCR 再生器温度安全边界', 'safety_boundary', 'metric', 'crf_ccr_regen_temp', 'crf_ccr_regen_temp < 480 OR crf_ccr_regen_temp > 540', 480, 540, 'high', 'block', '连续催化剂再生器烧焦温度过高会烧损催化剂、过低再生不彻底，须严格控制在安全边界内'],
      ['CRF-RULE-H2-OIL', '氢油比下限约束', 'parameter_limit', 'metric', 'crf_h2_oil_ratio', 'crf_h2_oil_ratio < 3', 3, null, 'high', 'warn', '氢油比过低显著加剧催化剂结焦，须维持设计下限以上'],
      ['CRF-RULE-RECYCLE-H2', '循环氢纯度下限约束', 'parameter_limit', 'metric', 'crf_recycle_h2_purity', 'crf_recycle_h2_purity < 80', 80, null, 'medium', 'warn', '循环氢纯度偏低降低氢分压、加剧结焦并影响反应选择性，提示复核氢气提浓与排放'],
      ['CRF-RULE-SPACE-VEL', '体积空速限值', 'parameter_limit', 'metric', 'crf_space_velocity', 'crf_space_velocity < 1 OR crf_space_velocity > 3', 1, 3, 'medium', 'warn', '进料体积空速过高转化率不足、过低副反应加剧，偏离设计窗口提示复核进料量与催化剂装填'],
      ['CRF-RULE-DELTA-T', '反应器温降限值', 'parameter_limit', 'metric', 'crf_delta_t_rxn', 'crf_delta_t_rxn < 30 OR crf_delta_t_rxn > 80', 30, 80, 'low', 'notify', '各段反应器进出口温降反映吸热反应深度，偏离常规区间提示催化剂活性变化或配温不当'],
      ['CRF-RULE-CHLORIDE', '再生氯化度限值', 'parameter_limit', 'metric', 'crf_chloride_ppm', 'crf_chloride_ppm < 0.5 OR crf_chloride_ppm > 2.0', 0.5, 2.0, 'medium', 'warn', '再生催化剂氯含量维持酸性功能，过低酸性不足、过高腐蚀风险与设备结垢，偏离提示复核注氯'],
      ['CRF-RULE-STAB-TOP', '稳定塔顶温度限值', 'parameter_limit', 'metric', 'crf_stab_top_temp', 'crf_stab_top_temp < 60 OR crf_stab_top_temp > 120', 60, 120, 'medium', 'warn', '稳定塔顶温度控制重整生成油蒸气压，偏离窗口将影响产品蒸气压合格与轻烃回收'],
      ['CRF-RULE-NAPHTHA-S', '原料硫含量约束', 'raw_material_constraint', 'metric', 'crf_rm_naphtha_sulfur', 'crf_rm_naphtha_sulfur > 0.5', null, 0.5, 'high', 'warn', '原料硫超标会快速毒化重整催化剂，须确保预加氢深度脱硫'],
      ['CRF-RULE-NAPHTHA-N', '原料氮含量约束', 'raw_material_constraint', 'metric', 'crf_rm_naphtha_nitrogen', 'crf_rm_naphtha_nitrogen > 1', null, 1, 'high', 'warn', '氮含量超标毒化重整催化剂酸性中心'],
      ['CRF-RULE-NAPHTHA-FBP', '原料终馏点约束', 'raw_material_constraint', 'metric', 'crf_rm_naphtha_fbp', 'crf_rm_naphtha_fbp > 190', null, 190, 'medium', 'notify', '石脑油终馏点过高重芳烃增多，结焦风险增大、缩短运行周期，须关注原料切割'],
      ['CRF-RULE-NAPHTHA-ARENE', '原料芳烃潜含量下限约束', 'raw_material_constraint', 'metric', 'crf_rm_naphtha_arene_potential', 'crf_rm_naphtha_arene_potential < 30', 30, null, 'low', 'notify', '石脑油芳烃潜含量决定重整辛烷值上限，偏低提示原料适应性差、需提高苛刻度'],
      ['CRF-RULE-RON', '重整生成油辛烷值下限约束', 'parameter_limit', 'metric', 'crf_prod_reformate_ron', 'crf_prod_reformate_ron < 90', 90, null, 'medium', 'warn', '辛烷值低于设计目标意味苛刻度不足或催化剂活性下降'],
      ['CRF-RULE-REFORMATE-ARENE', '重整生成油芳烃含量约束', 'parameter_limit', 'metric', 'crf_prod_reformate_arene', 'crf_prod_reformate_arene < 50 OR crf_prod_reformate_arene > 75', 50, 75, 'low', 'notify', '重整生成油芳烃含量偏离常规区间提示苛刻度或原料结构异常，关联下游芳烃抽提收率'],
      ['CRF-RULE-H2-PURITY', '副产氢气纯度下限约束', 'parameter_limit', 'metric', 'crf_prod_h2_purity', 'crf_prod_h2_purity < 80', 80, null, 'low', 'notify', '副产氢气纯度偏低影响下游加氢装置氢耗与氢分压，提示复核重整反应深度与氢气回收'],
      ['CRF-RULE-RXN-LOAD', '重整反应工段处理负荷约束', 'equipment_load', 'stage', 'CRF-RXN-REACT', '重整反应工段进料负荷不超过设计能力上限', null, 110, 'medium', 'warn', '重整反应工段（CRF-RXN-REACT）超载将导致空速偏高、转化率下降与加热炉负荷紧张'],
      ['CRF-RULE-FORBIDDEN-INLET-STEP', '禁止反应器入口温度单次大幅调整', 'forbidden_adjustment', 'unit', 'R-101', '禁止在无安全确认流程下单次调整重整反应器入口温度设定值超过 ±8℃', -8, 8, 'high', 'block', '入口温度单次大幅阶跃会引发反应剧烈波动与积碳速率突变，超过 ±8℃ 的单次调整须先走安全确认流程'],
    ]),
    cycle_types: [ { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 }, { code: 'regen', label: '催化剂再生', applies_to_class: null, sort_order: 2 } ],
    prompt_domain_block: '【行业领域背景】本装置为催化重整生产线（石脑油预加氢脱硫 → 多段重整反应（加热炉+反应器串联）→ 稳定分离）。核心是反应器入口温度、氢油比、循环氢纯度对芳构化深度与辛烷值的影响；主要产品为高辛烷值重整生成油与副产氢气。请结合重整反应机理（脱氢环化/异构化/加氢裂化）给出分析与建议。',
    graph_nodes: nd('reforming', [
      ['crf-f01', 'source', '石脑油进料口', 80, 200, 't/h', 'F-01', 'CRF-PRE', 'CRF-PRE-HDS', null],
      ['crf-r001', 'reactor', '预加氢反应器', 260, 200, '℃', 'R-001', 'CRF-PRE', 'CRF-PRE-HDS', null],
      ['crf-h101', 'furnace', '重整进料加热炉', 440, 200, '℃', 'H-101', 'CRF-RXN', 'CRF-RXN-REACT', 'furnace'],
      ['crf-r101', 'reactor', '一段重整反应器', 620, 120, 'MPa', 'R-101', 'CRF-RXN', 'CRF-RXN-REACT', 'radial_reactor'],
      ['crf-r102', 'reactor', '二段重整反应器', 620, 280, '', 'R-102', 'CRF-RXN', 'CRF-RXN-REACT', 'radial_reactor'],
      ['crf-r103', 'reactor', '三段重整反应器', 800, 200, '', 'R-103', 'CRF-RXN', 'CRF-RXN-REACT', 'radial_reactor'],
      ['crf-rg01', 'reactor', 'CCR 催化剂再生器', 800, 400, '℃', 'RG-01', 'CRF-RXN', 'CRF-RXN-REACT', 'ccr_regenerator'],
      ['crf-v101', 'tank', '高压分离器', 960, 140, '', 'V-101', 'CRF-SEP', 'CRF-SEP-STAB', 'drum_vessel'],
      ['crf-c101', 'fractionator', '稳定塔', 1120, 200, '℃', 'C-101', 'CRF-SEP', 'CRF-SEP-STAB', 'fractionator'],
      ['crf-s01', 'sink', '重整生成油出口', 1320, 140, 't/h', 'S-01', 'CRF-SEP', 'CRF-SEP-STAB', null],
      ['crf-s02', 'sink', '副产氢气出口', 960, 380, 'Nm³/h', 'S-02', 'CRF-SEP', 'CRF-SEP-STAB', null],
      ['crf-s03', 'sink', '液化气出口', 1320, 320, 't/h', 'S-03', 'CRF-SEP', 'CRF-SEP-STAB', null],
    ]),
    graph_edges: ed([
      ['crfe-f01-r001', 'crf-f01', 'crf-r001', 'material', '石脑油原料'],
      ['crfe-r001-h101', 'crf-r001', 'crf-h101', 'material', '精制石脑油'],
      ['crfe-h101-r101', 'crf-h101', 'crf-r101', 'material', '重整进料'],
      ['crfe-r101-r102', 'crf-r101', 'crf-r102', 'material', '一段重整产物'],
      ['crfe-r102-r103', 'crf-r102', 'crf-r103', 'material', '二段重整产物'],
      ['crfe-r103-v101', 'crf-r103', 'crf-v101', 'material', '重整产物'],
      ['crfe-v101-c101', 'crf-v101', 'crf-c101', 'material', '液相产物'],
      ['crfe-v101-s02', 'crf-v101', 'crf-s02', 'material', '富氢气体'],
      ['crfe-s02-h101', 'crf-s02', 'crf-h101', 'energy', '循环氢', 1],
      ['crfe-c101-s01', 'crf-c101', 'crf-s01', 'material', '重整生成油'],
      ['crfe-c101-s03', 'crf-c101', 'crf-s03', 'material', '液化气'],
      ['crfe-r103-rg01', 'crf-r103', 'crf-rg01', 'material', '待生催化剂'],
      ['crfe-rg01-r101', 'crf-rg01', 'crf-r101', 'material', '再生催化剂', 1],
    ]),
    node_metrics: nm([
      ['crf-f01', 'crf_rm_naphtha_density', 1, 1], ['crf-f01', 'crf_rm_naphtha_sulfur', 2, 1], ['crf-f01', 'crf_rm_naphtha_arene_potential', 3, 1], ['crf-f01', 'crf_rm_naphtha_nitrogen', 4, 1], ['crf-f01', 'crf_rm_naphtha_ibp', 5, 1], ['crf-f01', 'crf_rm_naphtha_fbp', 6, 1],
      ['crf-h101', 'crf_reactor_inlet_temp', 1, 1], ['crf-h101', 'crf_h2_oil_ratio', 2, 1],
      ['crf-r101', 'crf_reactor_pressure', 1, 1], ['crf-r101', 'crf_recycle_h2_purity', 2, 1], ['crf-r101', 'crf_delta_t_rxn', 3, 1],
      ['crf-r102', 'crf_space_velocity', 1, 1],
      ['crf-rg01', 'crf_ccr_regen_temp', 1, 1], ['crf-rg01', 'crf_chloride_ppm', 2, 1],
      ['crf-c101', 'crf_stab_top_temp', 1, 1],
      ['crf-s01', 'crf_prod_reformate_ron', 1, 1], ['crf-s01', 'crf_prod_reformate_arene', 2, 1], ['crf-s01', 'crf_prod_benzene_precursor', 3, 1],
      ['crf-s02', 'crf_prod_h2_purity', 1, 1],
      ['crf-s03', 'crf_prod_lpg_c3c4', 1, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 4：芳烃抽提 Aromatics Extraction（前缀 arx_）
// ════════════════════════════════════════════════════════════════════════════
const ARX_DICT = fd([
  ['arx_extract_temp', '抽提温度', '℃', 'process', 'temperature', 'high', 60, 130, '液液抽提操作温度，影响选择性与收率'],
  ['arx_solvent_ratio', '溶剂比', '', 'process', null, 'high', 2, 5, '溶剂与进料质量比，影响抽提效果'],
  ['arx_extractor_pressure', '抽提塔压力', 'MPa', 'process', 'pressure', 'medium', 0.3, 0.8, '抽提塔操作压力'],
  ['arx_benzene_col_top_temp', '苯塔顶温度', '℃', 'process', 'temperature', 'medium', 78, 95, '苯精馏塔顶温度，控制苯纯度'],
  ['arx_solvent_water', '溶剂含水', '%', 'process', 'concentration', 'medium', 0, 8, '环丁砜溶剂含水量，影响选择性'],
  ['arx_toluene_col_top_temp', '甲苯塔顶温度', '℃', 'process', 'temperature', 'medium', 108, 115, '甲苯精馏塔顶温度'],
  ['arx_stripper_bottom_temp', '汽提塔底温度', '℃', 'process', 'temperature', 'medium', 160, 190, '溶剂汽提塔底温度，回收溶剂'],
  ['arx_extract_yield', '芳烃抽出率', '%', 'process', 'concentration', 'high', 95, 99.5, '芳烃从原料中抽出的回收率'],
  ['arx_solvent_loss', '溶剂损耗', 'kg/t产品', 'process', null, 'medium', 0.5, 3, '溶剂单位消耗量'],
  ['arx_rm_feed_arene', '进料芳烃含量', '%', 'raw_material', 'concentration', 'medium', 50, 75, '重整生成油原料芳烃含量'],
  ['arx_rm_solvent_purity', '抽提溶剂纯度', '%', 'raw_material', 'concentration', 'medium', 95, 99.9, '环丁砜溶剂纯度'],
  ['arx_rm_feed_nonarene', '进料非芳烃含量', '%', 'raw_material', 'concentration', 'medium', 25, 50, '非芳烃（烷烃+环烷烃）含量'],
  ['arx_rm_feed_c9plus', '进料 C9+ 重芳烃', '%', 'raw_material', 'concentration', 'low', 0, 5, '重芳烃含量，过高影响精馏负荷'],
  ['arx_prod_benzene_purity', '苯纯度', '%', 'product', 'concentration', 'high', 99.5, 99.95, '苯产品纯度，核心质量指标'],
  ['arx_prod_toluene_purity', '甲苯纯度', '%', 'product', 'concentration', 'high', 99.0, 99.9, '甲苯产品纯度'],
  ['arx_prod_mx_purity', '混合二甲苯纯度', '%', 'product', 'concentration', 'medium', 95, 99, '混合二甲苯（MX）纯度'],
  ['arx_prod_raffinate_arene', '抽余油芳烃残留', '%', 'intermediate', 'concentration', 'medium', 0, 3, '抽余油中残留芳烃含量'],
  ['arx_prod_heavy_arene', '重芳烃副产', '%', 'intermediate', 'concentration', 'low', 0, 5, '重芳烃（C9+）副产比例'],
]);
const ARX_PACK = {
  manifest: { pack_id: 'builtin-aromatics', pack_name: '芳烃抽提标准装置（预制模板）', industry: 'aromatics_extraction', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'aromatics' },
  payload: {
    equipment_classes: [
      { class_code: 'rotating_disc_extractor', class_name: '转盘萃取塔', icon: '🔄', sort_order: 85,
        attr_template: [
          { key: 'disc_speed_rpm', label: '转盘转速', unit: 'rpm', type: 'number', required: true },
          { key: 'theoretical_stages', label: '理论级数', unit: '级', type: 'number', required: false },
        ],
        ports: ['heavy_feed', 'light_feed', 'extract', 'raffinate'] },
      { class_code: 'solvent_regenerator', class_name: '溶剂再生塔', icon: '♻️', sort_order: 86,
        attr_template: [
          { key: 'heat_duty_kw', label: '加热负荷', unit: 'kW', type: 'number', required: true },
        ],
        ports: ['rich_solvent_in', 'lean_solvent_out', 'aromatics_vapor'] },
    ],
    area_defs: [
      { area_code: 'ARX-EXT', area_name: '抽提区', area_segment: 1, sort_order: 1 },
      { area_code: 'ARX-REC', area_name: '溶剂回收区', area_segment: 2, sort_order: 2 },
      { area_code: 'ARX-DIST', area_name: '芳烃精馏区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'ARX-EXT-EXTRACT', stage_name: '液液抽提', area_code: 'ARX-EXT', sort_order: 1 },
      { stage_code: 'ARX-REC-STRIP', stage_name: '溶剂汽提回收', area_code: 'ARX-REC', sort_order: 1 },
      { stage_code: 'ARX-DIST-BTX', stage_name: 'BTX 精馏', area_code: 'ARX-DIST', sort_order: 1 },
      { stage_code: 'ARX-DIST-MX', stage_name: '二甲苯分离', area_code: 'ARX-DIST', sort_order: 2 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-ARX-FEED', graph_node_code: 'F-01', material_name: '重整生成油', material_category: '液体原料', default_unit: 't', description: '芳烃抽提原料（重整生成油）', sort_order: 1,
        metrics: [ { field_code: 'arx_rm_feed_arene', field_name: '芳烃含量', unit: '%', sort_order: 1 } ] },
      { material_code: 'RM-ARX-SOLVENT', graph_node_code: 'F-02', material_name: '环丁砜溶剂', material_category: '公用工程', default_unit: 't', description: '芳烃抽提溶剂', sort_order: 2,
        metrics: [ { field_code: 'arx_rm_solvent_purity', field_name: '溶剂纯度', unit: '%', sort_order: 1 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-ARX-BENZENE', graph_node_code: 'S-01', product_name: '苯', product_type: 'product', default_unit: 't', description: '苯产品', sort_order: 1,
        metrics: [ { field_code: 'arx_prod_benzene_purity', field_name: '苯纯度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-ARX-TOLUENE', graph_node_code: 'S-02', product_name: '甲苯', product_type: 'product', default_unit: 't', description: '甲苯产品', sort_order: 2,
        metrics: [ { field_code: 'arx_prod_toluene_purity', field_name: '甲苯纯度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-ARX-RAFFINATE', graph_node_code: 'S-03', product_name: '抽余油', product_type: 'intermediate', default_unit: 't', description: '抽余非芳烃组分', sort_order: 3,
        metrics: [ { field_code: 'arx_prod_raffinate_arene', field_name: '芳烃残留', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-ARX-MX', graph_node_code: 'S-04', product_name: '混合二甲苯', product_type: 'product', default_unit: 't', description: '混合二甲苯（含 PX/OX/MX）', sort_order: 4,
        metrics: [ { field_code: 'arx_prod_mx_purity', field_name: 'MX 纯度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-ARX-HEAVY', graph_node_code: 'C-103', product_name: '重芳烃', product_type: 'intermediate', default_unit: 't', description: 'C9+ 重芳烃副产', sort_order: 5,
        metrics: [ { field_code: 'arx_prod_heavy_arene', field_name: '重芳烃', unit: '%', sort_order: 1 } ] },
    ],
    field_dictionary: ARX_DICT,
    field_classification: clsFromDict(ARX_DICT),
    industrial_limits: [
      { param_code: 'arx_extract_temp', param_name: '抽提温度', min_value: 40, max_value: 160, unit: '℃' },
      { param_code: 'arx_solvent_ratio', param_name: '溶剂比', min_value: 1, max_value: 8, unit: '' },
      { param_code: 'arx_benzene_col_top_temp', param_name: '苯塔顶温度', min_value: 70, max_value: 100, unit: '℃' },
      { param_code: 'arx_toluene_col_top_temp', param_name: '甲苯塔顶温度', min_value: 100, max_value: 120, unit: '℃' },
      { param_code: 'arx_stripper_bottom_temp', param_name: '汽提塔底温度', min_value: 140, max_value: 210, unit: '℃' },
      { param_code: 'arx_extractor_pressure', param_name: '抽提塔压力', min_value: 0.1, max_value: 1.0, unit: 'MPa' },
      { param_code: 'arx_extract_yield', param_name: '芳烃抽出率', min_value: 80, max_value: 100, unit: '%' },
      { param_code: 'arx_solvent_water', param_name: '溶剂含水', min_value: 0, max_value: 15, unit: '%' },
      { param_code: 'arx_solvent_loss', param_name: '溶剂损耗', min_value: 0, max_value: 10, unit: 'kg/t产品' },
    ],
    constraint_rules: rules([
      ['ARX-RULE-EXTRACT-TEMP', '抽提温度安全边界', 'safety_boundary', 'metric', 'arx_extract_temp', 'arx_extract_temp < 60 OR arx_extract_temp > 130', 60, 130, 'high', 'block', '液液抽提操作温度过高溶剂选择性下降、过低相分离恶化，越出安全边界阻断并复核'],
      ['ARX-RULE-SOLVENT-RATIO', '溶剂比下限约束', 'parameter_limit', 'metric', 'arx_solvent_ratio', 'arx_solvent_ratio < 2', 2, null, 'high', 'warn', '溶剂比过低将显著降低芳烃抽提收率与纯度'],
      ['ARX-RULE-EXTRACTOR-PRESS', '抽提塔压力限值', 'parameter_limit', 'metric', 'arx_extractor_pressure', 'arx_extractor_pressure < 0.3 OR arx_extractor_pressure > 0.8', 0.3, 0.8, 'medium', 'warn', '抽提塔操作压力偏离窗口影响相分散与液泛裕度，提示复核操作'],
      ['ARX-RULE-BENZENE-TOP', '苯塔顶温度限值', 'parameter_limit', 'metric', 'arx_benzene_col_top_temp', 'arx_benzene_col_top_temp < 78 OR arx_benzene_col_top_temp > 95', 78, 95, 'medium', 'warn', '苯精馏塔顶温度控制苯纯度，偏离窗口将导致苯纯度下降或回收率降低'],
      ['ARX-RULE-TOLUENE-TOP', '甲苯塔顶温度限值', 'parameter_limit', 'metric', 'arx_toluene_col_top_temp', 'arx_toluene_col_top_temp < 108 OR arx_toluene_col_top_temp > 115', 108, 115, 'medium', 'warn', '甲苯精馏塔顶温度控制甲苯纯度与切割，偏离窗口提示复核回流与进料组成'],
      ['ARX-RULE-STRIPPER-BOTTOM', '溶剂汽提塔底温度限值', 'parameter_limit', 'metric', 'arx_stripper_bottom_temp', 'arx_stripper_bottom_temp < 160 OR arx_stripper_bottom_temp > 190', 160, 190, 'medium', 'warn', '溶剂汽提塔底温度过低溶剂回收不彻底、过高溶剂热降解，须维持在工艺窗口内'],
      ['ARX-RULE-BENZENE-PURITY', '苯纯度下限约束', 'parameter_limit', 'metric', 'arx_prod_benzene_purity', 'arx_prod_benzene_purity < 99.5', 99.5, null, 'high', 'warn', '苯产品纯度须 ≥99.5%（石化级），低于此值不达标'],
      ['ARX-RULE-TOLUENE-PURITY', '甲苯纯度下限约束', 'parameter_limit', 'metric', 'arx_prod_toluene_purity', 'arx_prod_toluene_purity < 99.0', 99.0, null, 'medium', 'warn', '甲苯产品纯度须 ≥99.0%，低于此值提示精馏切割或进料组成异常'],
      ['ARX-RULE-MX-PURITY', '混合二甲苯纯度下限约束', 'parameter_limit', 'metric', 'arx_prod_mx_purity', 'arx_prod_mx_purity < 95', 95, null, 'low', 'notify', '混合二甲苯纯度偏低影响下游二甲苯分离（PX/OX）收率，提示复核二甲苯塔操作'],
      ['ARX-RULE-EXTRACT-YIELD', '芳烃抽出率下限', 'parameter_limit', 'metric', 'arx_extract_yield', 'arx_extract_yield < 95', 95, null, 'medium', 'warn', '抽出率低于 95% 意味芳烃损失到抽余油中'],
      ['ARX-RULE-RAFFINATE', '抽余油芳烃残留上限', 'parameter_limit', 'metric', 'arx_prod_raffinate_arene', 'arx_prod_raffinate_arene > 3', null, 3, 'medium', 'warn', '抽余油芳烃残留过高说明抽提不充分'],
      ['ARX-RULE-SOLVENT-WATER', '溶剂含水上限', 'parameter_limit', 'metric', 'arx_solvent_water', 'arx_solvent_water > 8', null, 8, 'medium', 'notify', '溶剂含水过高降低选择性且增大能耗'],
      ['ARX-RULE-SOLVENT-LOSS', '溶剂损耗上限约束', 'parameter_limit', 'metric', 'arx_solvent_loss', 'arx_solvent_loss > 3', null, 3, 'low', 'notify', '溶剂单位消耗过高提示溶剂再生/回收系统泄漏或热降解，关注运行成本'],
      ['ARX-RULE-SOLVENT-PURITY', '抽提溶剂纯度下限约束', 'raw_material_constraint', 'metric', 'arx_rm_solvent_purity', 'arx_rm_solvent_purity < 95', 95, null, 'medium', 'notify', '环丁砜溶剂纯度偏低降低选择性与抽提效率，须关注溶剂再生质量'],
      ['ARX-RULE-FEED-C9', '进料 C9+ 重芳烃上限约束', 'raw_material_constraint', 'metric', 'arx_rm_feed_c9plus', 'arx_rm_feed_c9plus > 5', null, 5, 'low', 'notify', '原料 C9+ 重芳烃过高增加精馏负荷并影响产品切割，须关注上游重整切割'],
      ['ARX-RULE-EXT-LOAD', '抽提工段处理负荷约束', 'equipment_load', 'stage', 'ARX-EXT-EXTRACT', '抽提塔进料负荷不超过设计能力上限', null, 110, 'medium', 'warn', '液液抽提工段（ARX-EXT-EXTRACT）超载将逼近液泛、降低传质效率与抽出率'],
      ['ARX-RULE-SOLVENT-ENERGY', '溶剂回收区能耗约束', 'energy_constraint', 'area', 'ARX-REC', '溶剂回收区蒸汽消耗不超过装置能耗定额上限', null, null, 'medium', 'notify', '溶剂回收区（ARX-REC）汽提再生是主要蒸汽消耗单元，超定额提示能源管理人员关注'],
    ]),
    cycle_types: [ { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 } ],
    prompt_domain_block: '【行业领域背景】本装置为芳烃抽提生产线（重整生成油 → 环丁砜溶剂液液抽提 → 溶剂汽提回收 → BTX 精馏（苯塔/甲苯塔））。核心是抽提温度、溶剂比、溶剂含水对芳烃选择性与产品纯度的影响；主要产品为苯、甲苯，副产抽余油。请结合液液萃取与精密精馏机理给出分析与建议。',
    graph_nodes: nd('aromatics', [
      ['arx-f01', 'source', '重整生成油进料口', 80, 220, 't/h', 'F-01', 'ARX-EXT', 'ARX-EXT-EXTRACT', null],
      ['arx-f02', 'source', '环丁砜溶剂入口', 80, 400, 't/h', 'F-02', 'ARX-EXT', 'ARX-EXT-EXTRACT', null],
      ['arx-t101', 'tower', '抽提塔', 280, 220, '℃', 'T-101', 'ARX-EXT', 'ARX-EXT-EXTRACT', 'rotating_disc_extractor'],
      ['arx-t102', 'tower', '溶剂汽提塔', 480, 220, '℃', 'T-102', 'ARX-REC', 'ARX-REC-STRIP', 'solvent_regenerator'],
      ['arx-e101', 'heat-exchanger', '溶剂冷却器', 480, 400, '℃', 'E-101', 'ARX-REC', 'ARX-REC-STRIP', 'heat_exchanger'],
      ['arx-c101', 'fractionator', '苯塔', 700, 120, '℃', 'C-101', 'ARX-DIST', 'ARX-DIST-BTX', 'fractionator'],
      ['arx-c102', 'fractionator', '甲苯塔', 700, 320, '℃', 'C-102', 'ARX-DIST', 'ARX-DIST-BTX', 'fractionator'],
      ['arx-c103', 'fractionator', '二甲苯塔', 900, 320, '℃', 'C-103', 'ARX-DIST', 'ARX-DIST-MX', 'fractionator'],
      ['arx-s01', 'sink', '苯出口', 900, 80, 't/h', 'S-01', 'ARX-DIST', 'ARX-DIST-BTX', null],
      ['arx-s02', 'sink', '甲苯出口', 1100, 200, 't/h', 'S-02', 'ARX-DIST', 'ARX-DIST-BTX', null],
      ['arx-s03', 'sink', '抽余油出口', 280, 420, 't/h', 'S-03', 'ARX-EXT', 'ARX-EXT-EXTRACT', null],
      ['arx-s04', 'sink', '混合二甲苯出口', 1100, 360, 't/h', 'S-04', 'ARX-DIST', 'ARX-DIST-MX', null],
    ]),
    graph_edges: ed([
      ['arxe-f01-t101', 'arx-f01', 'arx-t101', 'material', '重整生成油'],
      ['arxe-f02-t101', 'arx-f02', 'arx-t101', 'material', '贫溶剂'],
      ['arxe-t101-t102', 'arx-t101', 'arx-t102', 'material', '富溶剂抽出液'],
      ['arxe-t101-s03', 'arx-t101', 'arx-s03', 'material', '抽余油'],
      ['arxe-t102-c101', 'arx-t102', 'arx-c101', 'material', '回收混合芳烃'],
      ['arxe-t102-e101', 'arx-t102', 'arx-e101', 'material', '热贫溶剂'],
      ['arxe-e101-t101', 'arx-e101', 'arx-t101', 'material', '冷贫溶剂循环', 1],
      ['arxe-c101-s01', 'arx-c101', 'arx-s01', 'material', '苯'],
      ['arxe-c101-c102', 'arx-c101', 'arx-c102', 'material', '塔底 T+ 馏分'],
      ['arxe-c102-s02', 'arx-c102', 'arx-s02', 'material', '甲苯'],
      ['arxe-c102-c103', 'arx-c102', 'arx-c103', 'material', '塔底 X+ 馏分'],
      ['arxe-c103-s04', 'arx-c103', 'arx-s04', 'material', '混合二甲苯'],
    ]),
    node_metrics: nm([
      ['arx-f01', 'arx_rm_feed_arene', 1, 1], ['arx-f01', 'arx_rm_feed_nonarene', 2, 1], ['arx-f01', 'arx_rm_feed_c9plus', 3, 1],
      ['arx-f02', 'arx_rm_solvent_purity', 1, 1],
      ['arx-t101', 'arx_extract_temp', 1, 1], ['arx-t101', 'arx_solvent_ratio', 2, 1], ['arx-t101', 'arx_extractor_pressure', 3, 1], ['arx-t101', 'arx_extract_yield', 4, 1],
      ['arx-t102', 'arx_solvent_water', 1, 1], ['arx-t102', 'arx_stripper_bottom_temp', 2, 1], ['arx-t102', 'arx_solvent_loss', 3, 1],
      ['arx-c101', 'arx_benzene_col_top_temp', 1, 1],
      ['arx-c102', 'arx_toluene_col_top_temp', 1, 1],
      ['arx-s01', 'arx_prod_benzene_purity', 1, 1],
      ['arx-s02', 'arx_prod_toluene_purity', 1, 1],
      ['arx-s03', 'arx_prod_raffinate_arene', 1, 1],
      ['arx-s04', 'arx_prod_mx_purity', 1, 1], ['arx-s04', 'arx_prod_heavy_arene', 2, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 5：加氢裂化 Hydrocracking（前缀 hc_）
// ════════════════════════════════════════════════════════════════════════════
const HC_DICT = fd([
  ['hc_reactor_temp', '反应器床层温度', '℃', 'process', 'temperature', 'high', 360, 420, '加氢裂化反应器床层温度，控制转化率'],
  ['hc_reactor_pressure', '反应系统压力', 'MPa', 'process', 'pressure', 'high', 12, 18, '加氢裂化高压反应系统压力'],
  ['hc_h2_partial_press', '氢分压', 'MPa', 'process', 'pressure', 'high', 10, 16, '反应器氢分压，影响脱硫脱氮与饱和深度'],
  ['hc_lhsv', '体积空速', 'h⁻¹', 'process', null, 'medium', 0.5, 2, '液时体积空速，影响转化深度'],
  ['hc_conversion', '单程转化率', '%', 'process', 'concentration', 'high', 60, 90, '加氢裂化单程转化率'],
  ['hc_h2_oil_ratio', '氢油比', 'Nm³/m³', 'process', null, 'medium', 600, 1500, '氢油体积比，维持氢分压与抑制结焦'],
  ['hc_delta_t_bed', '催化剂床层温升', '℃', 'process', 'temperature', 'high', 5, 40, '各段催化剂床层温升，监控放热反应'],
  ['hc_recycle_h2_purity', '循环氢纯度', '%', 'process', 'concentration', 'medium', 80, 95, '循环氢纯度，影响氢分压'],
  ['hc_fractionator_top_temp', '分馏塔顶温度', '℃', 'process', 'temperature', 'medium', 100, 160, '产品分馏塔顶温度'],
  ['hc_rm_vgo_density', 'VGO 密度', 'g/cm³', 'raw_material', 'density', 'medium', 0.88, 0.93, '加氢裂化原料 VGO 密度'],
  ['hc_rm_vgo_sulfur', 'VGO 硫含量', '%', 'raw_material', 'concentration', 'high', 0, 3, 'VGO 硫含量'],
  ['hc_rm_vgo_nitrogen', 'VGO 氮含量', 'μg/g', 'raw_material', 'concentration', 'high', 0, 2000, 'VGO 氮含量，强抑制裂化催化剂活性'],
  ['hc_rm_vgo_ccr', 'VGO 残炭值', '%', 'raw_material', 'concentration', 'medium', 0, 0.5, '康氏残炭，过高加速催化剂失活'],
  ['hc_rm_vgo_ibp', 'VGO 初馏点', '℃', 'raw_material', 'temperature', 'low', 300, 380, 'VGO 初馏点'],
  ['hc_rm_vgo_fbp', 'VGO 终馏点', '℃', 'raw_material', 'temperature', 'medium', 500, 570, 'VGO 终馏点'],
  ['hc_prod_jet_smoke', '航煤烟点', 'mm', 'product', null, 'high', 20, 30, '航空煤油烟点，核心质量指标'],
  ['hc_prod_jet_freeze', '航煤冰点', '℃', 'product', 'temperature', 'high', -60, -47, '航空煤油冰点'],
  ['hc_prod_diesel_cetane', '柴油十六烷值', '', 'product', null, 'high', 50, 65, '柴油十六烷值'],
  ['hc_prod_diesel_sulfur', '柴油硫含量', 'μg/g', 'product', 'concentration', 'high', 0, 10, '柴油硫含量（国VI）'],
  ['hc_prod_naphtha_density', '石脑油密度', 'g/cm³', 'intermediate', 'density', 'low', 0.68, 0.74, '加氢裂化石脑油密度'],
]);
const HC_PACK = {
  manifest: { pack_id: 'builtin-hydrocracking', pack_name: '加氢裂化标准装置（预制模板）', industry: 'hydrocracking', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'hydrocracking' },
  payload: {
    equipment_classes: [
      { class_code: 'trickle_bed_reactor', class_name: '滴流床反应器', icon: '🧪', sort_order: 87,
        attr_template: [
          { key: 'catalyst_volume_m3', label: '催化剂装填量', unit: 'm³', type: 'number', required: true },
          { key: 'beds_count', label: '催化剂床层数', unit: '层', type: 'number', required: false },
        ],
        ports: ['feed', 'quench_h2', 'product_out'] },
      { class_code: 'high_pressure_separator', class_name: '高压分离器', icon: '⚡', sort_order: 88,
        attr_template: [
          { key: 'design_pressure_mpa', label: '设计压力', unit: 'MPa', type: 'number', required: true },
        ],
        ports: ['mixed_in', 'vapor_out', 'liquid_out'] },
    ],
    area_defs: [
      { area_code: 'HC-RXN', area_name: '反应区', area_segment: 1, sort_order: 1 },
      { area_code: 'HC-SEP', area_name: '分离区', area_segment: 2, sort_order: 2 },
      { area_code: 'HC-FRAC', area_name: '分馏区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'HC-RXN-HDT', stage_name: '加氢精制', area_code: 'HC-RXN', sort_order: 1 },
      { stage_code: 'HC-RXN-HCK', stage_name: '加氢裂化', area_code: 'HC-RXN', sort_order: 2 },
      { stage_code: 'HC-SEP-HPS', stage_name: '高压分离', area_code: 'HC-SEP', sort_order: 1 },
      { stage_code: 'HC-FRAC-PROD', stage_name: '产品分馏', area_code: 'HC-FRAC', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-HC-VGO', graph_node_code: 'F-01', material_name: '减压蜡油 VGO', material_category: '液体原料', default_unit: 't', description: '加氢裂化原料', sort_order: 1,
        metrics: [
          { field_code: 'hc_rm_vgo_density', field_name: 'VGO 密度', unit: 'g/cm³', sort_order: 1 },
          { field_code: 'hc_rm_vgo_sulfur', field_name: 'VGO 硫含量', unit: '%', sort_order: 2 },
          { field_code: 'hc_rm_vgo_nitrogen', field_name: 'VGO 氮含量', unit: 'μg/g', sort_order: 3 },
        ] },
      { material_code: 'RM-HC-H2', graph_node_code: 'F-02', material_name: '新氢', material_category: '公用工程', default_unit: 'Nm³', description: '加氢裂化新氢', sort_order: 2, metrics: [] },
    ],
    product_defs: [
      { product_code: 'PROD-HC-JET', graph_node_code: 'S-01', product_name: '航空煤油', product_type: 'product', default_unit: 't', description: '航空煤油', sort_order: 1,
        metrics: [ { field_code: 'hc_prod_jet_smoke', field_name: '烟点', unit: 'mm', sort_order: 1 }, { field_code: 'hc_prod_jet_freeze', field_name: '冰点', unit: '℃', sort_order: 2 } ] },
      { product_code: 'PROD-HC-DIESEL', graph_node_code: 'S-02', product_name: '柴油', product_type: 'product', default_unit: 't', description: '清洁柴油', sort_order: 2,
        metrics: [ { field_code: 'hc_prod_diesel_cetane', field_name: '十六烷值', unit: '', sort_order: 1 }, { field_code: 'hc_prod_diesel_sulfur', field_name: '硫含量', unit: 'μg/g', sort_order: 2 } ] },
      { product_code: 'PROD-HC-NAPHTHA', graph_node_code: 'S-03', product_name: '加氢石脑油', product_type: 'intermediate', default_unit: 't', description: '重整原料石脑油', sort_order: 3,
        metrics: [ { field_code: 'hc_prod_naphtha_density', field_name: '密度', unit: 'g/cm³', sort_order: 1 } ] },
    ],
    field_dictionary: HC_DICT,
    field_classification: clsFromDict(HC_DICT),
    industrial_limits: [
      { param_code: 'hc_reactor_temp', param_name: '反应器床层温度', min_value: 300, max_value: 440, unit: '℃' },
      { param_code: 'hc_reactor_pressure', param_name: '反应系统压力', min_value: 8, max_value: 20, unit: 'MPa' },
      { param_code: 'hc_h2_partial_press', param_name: '氢分压', min_value: 8, max_value: 18, unit: 'MPa' },
      { param_code: 'hc_h2_oil_ratio', param_name: '氢油比', min_value: 400, max_value: 2000, unit: 'Nm³/m³' },
      { param_code: 'hc_delta_t_bed', param_name: '催化剂床层温升', min_value: 0, max_value: 60, unit: '℃' },
      { param_code: 'hc_rm_vgo_nitrogen', param_name: 'VGO 氮含量', min_value: 0, max_value: 3000, unit: 'μg/g' },
      { param_code: 'hc_lhsv', param_name: '体积空速', min_value: 0.2, max_value: 3, unit: 'h⁻¹' },
      { param_code: 'hc_conversion', param_name: '单程转化率', min_value: 40, max_value: 95, unit: '%' },
      { param_code: 'hc_recycle_h2_purity', param_name: '循环氢纯度', min_value: 60, max_value: 100, unit: '%' },
      { param_code: 'hc_fractionator_top_temp', param_name: '分馏塔顶温度', min_value: 80, max_value: 200, unit: '℃' },
    ],
    constraint_rules: rules([
      ['HC-RULE-REACTOR-TEMP', '反应器床层温度安全边界', 'safety_boundary', 'metric', 'hc_reactor_temp', 'hc_reactor_temp < 360 OR hc_reactor_temp > 420', 360, 420, 'high', 'block', '加氢裂化为强放热反应，床层温度越限易引发温度飞升（temperature runaway），越限阻断'],
      ['HC-RULE-REACTOR-PRESS', '反应系统压力安全边界', 'safety_boundary', 'metric', 'hc_reactor_pressure', 'hc_reactor_pressure < 12 OR hc_reactor_pressure > 18', 12, 18, 'high', 'block', '加氢裂化高压反应系统压力关联氢分压与设备承压安全，越出设计安全边界须阻断并人工复核'],
      ['HC-RULE-DELTA-T', '催化剂床层温升安全约束', 'safety_boundary', 'metric', 'hc_delta_t_bed', 'hc_delta_t_bed > 40', null, 40, 'high', 'block', '床层温升过大存在温度飞升风险，须立即急冷氢注入'],
      ['HC-RULE-H2-PARTIAL', '氢分压下限约束', 'parameter_limit', 'metric', 'hc_h2_partial_press', 'hc_h2_partial_press < 10', 10, null, 'high', 'warn', '氢分压过低将加剧结焦并降低脱硫脱氮深度'],
      ['HC-RULE-LHSV', '体积空速限值', 'parameter_limit', 'metric', 'hc_lhsv', 'hc_lhsv < 0.5 OR hc_lhsv > 2', 0.5, 2, 'medium', 'warn', '液时体积空速过高转化率不足、过低过度裂化与床层温升加剧，偏离窗口提示复核进料量'],
      ['HC-RULE-CONVERSION', '单程转化率限值', 'parameter_limit', 'metric', 'hc_conversion', 'hc_conversion < 60 OR hc_conversion > 90', 60, 90, 'medium', 'warn', '单程转化率过低产品收率不足、过高加剧轻质化与气体产率，偏离窗口提示调整反应苛刻度'],
      ['HC-RULE-H2-OIL', '氢油比下限约束', 'parameter_limit', 'metric', 'hc_h2_oil_ratio', 'hc_h2_oil_ratio < 600', 600, null, 'medium', 'warn', '氢油比过低降低氢分压、加剧结焦与催化剂失活，须维持设计下限以上'],
      ['HC-RULE-RECYCLE-H2', '循环氢纯度下限约束', 'parameter_limit', 'metric', 'hc_recycle_h2_purity', 'hc_recycle_h2_purity < 80', 80, null, 'medium', 'warn', '循环氢纯度偏低降低氢分压，提示复核氢气提浓与排放（高压排放气）'],
      ['HC-RULE-FRAC-TOP', '产品分馏塔顶温度限值', 'parameter_limit', 'metric', 'hc_fractionator_top_temp', 'hc_fractionator_top_temp < 100 OR hc_fractionator_top_temp > 160', 100, 160, 'medium', 'warn', '产品分馏塔顶温度控制石脑油/航煤切割，偏离窗口将影响产品初馏点与收率分布'],
      ['HC-RULE-JET-SMOKE', '航煤烟点下限', 'parameter_limit', 'metric', 'hc_prod_jet_smoke', 'hc_prod_jet_smoke < 20', 20, null, 'high', 'warn', '航煤烟点低于标准下限，品质不合格'],
      ['HC-RULE-JET-FREEZE', '航煤冰点上限', 'parameter_limit', 'metric', 'hc_prod_jet_freeze', 'hc_prod_jet_freeze > -47', null, -47, 'high', 'warn', '航空煤油冰点须 ≤ -47℃，偏高（不够冷）不合格，提示复核切割点与反应深度'],
      ['HC-RULE-DIESEL-CETANE', '柴油十六烷值下限约束', 'parameter_limit', 'metric', 'hc_prod_diesel_cetane', 'hc_prod_diesel_cetane < 50', 50, null, 'medium', 'warn', '柴油十六烷值低于 50 不满足清洁柴油标准，提示提高加氢饱和深度'],
      ['HC-RULE-DIESEL-SULFUR', '柴油硫含量排放约束', 'emission_constraint', 'metric', 'hc_prod_diesel_sulfur', 'hc_prod_diesel_sulfur > 10', null, 10, 'high', 'warn', '柴油硫含量须满足国VI（≤10 μg/g）'],
      ['HC-RULE-VGO-NITROGEN', 'VGO 氮含量约束', 'raw_material_constraint', 'metric', 'hc_rm_vgo_nitrogen', 'hc_rm_vgo_nitrogen > 2000', null, 2000, 'high', 'notify', 'VGO 氮含量强抑制裂化催化剂酸性中心，过高须提高精制段苛刻度或关注原料结构'],
      ['HC-RULE-VGO-SULFUR', 'VGO 硫含量约束', 'raw_material_constraint', 'metric', 'hc_rm_vgo_sulfur', 'hc_rm_vgo_sulfur > 3', null, 3, 'medium', 'notify', 'VGO 硫含量过高增加精制段氢耗与脱硫负荷，须关注原料硫与氢气供应'],
      ['HC-RULE-VGO-CCR', 'VGO 残炭值约束', 'raw_material_constraint', 'metric', 'hc_rm_vgo_ccr', 'hc_rm_vgo_ccr > 0.5', null, 0.5, 'medium', 'notify', 'VGO 康氏残炭过高加速催化剂结焦失活，须关注掺渣比例与原料品质'],
      ['HC-RULE-RXN-LOAD', '加氢裂化工段处理负荷约束', 'equipment_load', 'stage', 'HC-RXN-HCK', '加氢裂化反应工段进料负荷不超过设计能力上限', null, 110, 'medium', 'warn', '加氢裂化工段（HC-RXN-HCK）超载将逼近床层温升上限与氢气供应瓶颈，须复核取热与急冷裕度'],
      ['HC-RULE-FORBIDDEN-TEMP-STEP', '禁止反应器床层温度单次大幅调整', 'forbidden_adjustment', 'unit', 'R-101', '禁止在无安全确认流程下单次提高反应器床层温度设定值超过 +5℃', -5, 5, 'high', 'block', '加氢裂化强放热，床层温度单次大幅提温极易触发温度飞升，任何超过 ±5℃ 的单次调整须先走安全确认流程'],
    ]),
    cycle_types: [ { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 } ],
    prompt_domain_block: '【行业领域背景】本装置为加氢裂化生产线（VGO+氢气 → 加氢精制反应器（脱硫脱氮）→ 加氢裂化反应器 → 高压分离 → 产品分馏（石脑油/航煤/柴油））。核心是反应器床层温度、氢分压、空速对转化率与产品质量的影响，以及强放热反应的温升控制；主要产品为航空煤油、清洁柴油。请结合加氢精制与加氢裂化反应机理给出分析与建议，特别关注温度飞升风险。',
    graph_nodes: nd('hydrocracking', [
      ['hc-f01', 'source', 'VGO 原料进料口', 80, 180, 't/h', 'F-01', 'HC-RXN', 'HC-RXN-HDT', null],
      ['hc-f02', 'source', '新氢入口', 80, 360, 'Nm³/h', 'F-02', 'HC-RXN', 'HC-RXN-HDT', null],
      ['hc-h101', 'furnace', '反应进料加热炉', 280, 260, '℃', 'H-101', 'HC-RXN', 'HC-RXN-HDT', 'furnace'],
      ['hc-r101', 'reactor', '加氢精制反应器', 480, 180, '℃', 'R-101', 'HC-RXN', 'HC-RXN-HDT', 'trickle_bed_reactor'],
      ['hc-r102', 'reactor', '加氢裂化反应器', 480, 360, '℃', 'R-102', 'HC-RXN', 'HC-RXN-HCK', 'trickle_bed_reactor'],
      ['hc-v101', 'tank', '高压分离器', 680, 180, 'MPa', 'V-101', 'HC-SEP', 'HC-SEP-HPS', 'high_pressure_separator'],
      ['hc-v102', 'tank', '低压分离器', 680, 360, '', 'V-102', 'HC-SEP', 'HC-SEP-HPS', 'drum_vessel'],
      ['hc-c101', 'fractionator', '产品分馏塔', 880, 260, '℃', 'C-101', 'HC-FRAC', 'HC-FRAC-PROD', 'fractionator'],
      ['hc-s01', 'sink', '航空煤油出口', 1080, 140, 't/h', 'S-01', 'HC-FRAC', 'HC-FRAC-PROD', null],
      ['hc-s02', 'sink', '柴油出口', 1080, 280, 't/h', 'S-02', 'HC-FRAC', 'HC-FRAC-PROD', null],
      ['hc-s03', 'sink', '石脑油出口', 1080, 420, 't/h', 'S-03', 'HC-FRAC', 'HC-FRAC-PROD', null],
      ['hc-s04', 'sink', '尾油出口', 880, 440, 't/h', 'S-04', 'HC-FRAC', 'HC-FRAC-PROD', null],
    ]),
    graph_edges: ed([
      ['hce-f01-h101', 'hc-f01', 'hc-h101', 'material', 'VGO 原料'],
      ['hce-f02-h101', 'hc-f02', 'hc-h101', 'material', '新氢'],
      ['hce-h101-r101', 'hc-h101', 'hc-r101', 'material', '混合进料'],
      ['hce-r101-r102', 'hc-r101', 'hc-r102', 'material', '精制油'],
      ['hce-r102-v101', 'hc-r102', 'hc-v101', 'material', '反应产物'],
      ['hce-v101-v102', 'hc-v101', 'hc-v102', 'material', '低压闪蒸'],
      ['hce-v101-h101', 'hc-v101', 'hc-h101', 'energy', '循环氢', 1],
      ['hce-v102-c101', 'hc-v102', 'hc-c101', 'material', '液相产物'],
      ['hce-c101-s01', 'hc-c101', 'hc-s01', 'material', '航空煤油'],
      ['hce-c101-s02', 'hc-c101', 'hc-s02', 'material', '柴油'],
      ['hce-c101-s03', 'hc-c101', 'hc-s03', 'material', '石脑油'],
      ['hce-c101-s04', 'hc-c101', 'hc-s04', 'material', '尾油'],
    ]),
    node_metrics: nm([
      ['hc-f01', 'hc_rm_vgo_density', 1, 1], ['hc-f01', 'hc_rm_vgo_sulfur', 2, 1], ['hc-f01', 'hc_rm_vgo_nitrogen', 3, 1], ['hc-f01', 'hc_rm_vgo_ccr', 4, 1], ['hc-f01', 'hc_rm_vgo_ibp', 5, 1], ['hc-f01', 'hc_rm_vgo_fbp', 6, 1],
      ['hc-h101', 'hc_h2_oil_ratio', 1, 1],
      ['hc-r101', 'hc_reactor_temp', 1, 1], ['hc-r101', 'hc_h2_partial_press', 2, 1], ['hc-r101', 'hc_delta_t_bed', 3, 1],
      ['hc-r102', 'hc_reactor_pressure', 1, 1], ['hc-r102', 'hc_lhsv', 2, 1], ['hc-r102', 'hc_conversion', 3, 1],
      ['hc-v101', 'hc_recycle_h2_purity', 1, 1],
      ['hc-c101', 'hc_fractionator_top_temp', 1, 1],
      ['hc-s01', 'hc_prod_jet_smoke', 1, 1], ['hc-s01', 'hc_prod_jet_freeze', 2, 1],
      ['hc-s02', 'hc_prod_diesel_cetane', 1, 1], ['hc-s02', 'hc_prod_diesel_sulfur', 2, 1],
      ['hc-s03', 'hc_prod_naphtha_density', 1, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 6：烷基化 Alkylation（前缀 alk_）
// ════════════════════════════════════════════════════════════════════════════
const ALK_DICT = fd([
  ['alk_reactor_temp', '烷基化反应温度', '℃', 'process', 'temperature', 'high', 4, 15, '硫酸法烷基化反应温度，低温抑制副反应'],
  ['alk_acid_strength', '酸浓度', '%', 'process', 'concentration', 'high', 88, 95, '循环硫酸浓度，决定烷基化油质量'],
  ['alk_iso_olefin_ratio', '烷烯比', '', 'process', null, 'high', 8, 15, '异丁烷与烯烃比，高比抑制聚合副反应'],
  ['alk_reactor_pressure', '反应器压力', 'MPa', 'process', 'pressure', 'medium', 0.3, 0.6, '反应器操作压力，维持液相'],
  ['alk_contact_time', '接触时间', 'min', 'process', null, 'medium', 10, 30, '酸烃接触时间'],
  ['alk_acid_consumption', '酸耗', 'kg/t产品', 'process', null, 'medium', 50, 120, '硫酸单位消耗量，影响运行成本'],
  ['alk_emulsion_quality', '酸烃乳化度', '', 'process', null, 'medium', 0, 1, '乳化分散质量评分（0 差 ~ 1 好）'],
  ['alk_deiso_top_temp', '脱异丁烷塔顶温度', '℃', 'process', 'temperature', 'medium', 45, 65, '脱异丁烷塔顶温度'],
  ['alk_deiso_reflux_ratio', '脱异丁烷塔回流比', '', 'process', null, 'low', 1, 5, '脱异丁烷塔回流比'],
  ['alk_chiller_duty', '制冷负荷', 'kW', 'process', null, 'low', 500, 5000, '反应器制冷系统总负荷'],
  ['alk_rm_ic4_purity', '异丁烷纯度', '%', 'raw_material', 'concentration', 'medium', 90, 99, '异丁烷原料纯度'],
  ['alk_rm_olefin_content', '混合C4烯烃含量', '%', 'raw_material', 'concentration', 'medium', 40, 70, '混合 C4 中烯烃含量'],
  ['alk_rm_acid_strength', '新鲜硫酸浓度', '%', 'raw_material', 'concentration', 'high', 98, 99.5, '补充新鲜硫酸浓度'],
  ['alk_rm_olefin_c3', 'C3 烯烃含量', '%', 'raw_material', 'concentration', 'low', 0, 20, '混合 C4 中丙烯含量'],
  ['alk_rm_diolefin', '二烯烃含量', '%', 'raw_material', 'concentration', 'medium', 0, 2, '二烯烃含量（增加酸耗，须预处理）'],
  ['alk_prod_alkylate_ron', '烷基化油辛烷值', '', 'product', null, 'high', 92, 98, '烷基化油辛烷值（RON），核心质量指标'],
  ['alk_prod_alkylate_rvp', '烷基化油蒸气压', 'kPa', 'product', 'pressure', 'medium', 30, 60, '烷基化油雷德蒸气压'],
  ['alk_prod_alkylate_density', '烷基化油密度', 'g/cm³', 'product', 'density', 'low', 0.69, 0.72, '烷基化油密度'],
  ['alk_prod_spent_acid', '废酸浓度', '%', 'intermediate', 'concentration', 'medium', 85, 90, '排出废酸浓度（送再生装置）'],
  ['alk_prod_nc4_residual', '正丁烷残留', '%', 'intermediate', 'concentration', 'low', 0, 5, '烷基化油中正丁烷残留'],
]);
const ALK_PACK = {
  manifest: { pack_id: 'builtin-alkylation', pack_name: '烷基化标准装置（预制模板）', industry: 'alkylation', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'alkylation' },
  payload: {
    equipment_classes: [
      { class_code: 'contactor_reactor', class_name: '接触式反应器', icon: '🌀', sort_order: 89,
        attr_template: [
          { key: 'mixing_speed_rpm', label: '搅拌速度', unit: 'rpm', type: 'number', required: true },
          { key: 'contact_zones', label: '接触段数', unit: '段', type: 'number', required: false },
        ],
        ports: ['hydrocarbon_in', 'acid_in', 'emulsion_out', 'coolant'] },
      { class_code: 'acid_settler', class_name: '酸沉降罐', icon: '⚗️', sort_order: 90,
        attr_template: [
          { key: 'settling_time_min', label: '沉降时间', unit: 'min', type: 'number', required: true },
        ],
        ports: ['emulsion_in', 'acid_out', 'hydrocarbon_out'] },
    ],
    area_defs: [
      { area_code: 'ALK-RXN', area_name: '反应区', area_segment: 1, sort_order: 1 },
      { area_code: 'ALK-SEP', area_name: '酸烃分离区', area_segment: 2, sort_order: 2 },
      { area_code: 'ALK-FRAC', area_name: '分馏区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'ALK-RXN-ALKY', stage_name: '烷基化反应', area_code: 'ALK-RXN', sort_order: 1 },
      { stage_code: 'ALK-SEP-SETTLE', stage_name: '酸沉降分离', area_code: 'ALK-SEP', sort_order: 1 },
      { stage_code: 'ALK-SEP-WASH', stage_name: '碱洗中和', area_code: 'ALK-SEP', sort_order: 2 },
      { stage_code: 'ALK-FRAC-PROD', stage_name: '产品分馏', area_code: 'ALK-FRAC', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-ALK-IC4', graph_node_code: 'F-01', material_name: '异丁烷', material_category: '液体原料', default_unit: 't', description: '烷基化原料异丁烷', sort_order: 1,
        metrics: [ { field_code: 'alk_rm_ic4_purity', field_name: '异丁烷纯度', unit: '%', sort_order: 1 } ] },
      { material_code: 'RM-ALK-OLEFIN', graph_node_code: 'F-02', material_name: '混合 C4 烯烃', material_category: '液体原料', default_unit: 't', description: '烷基化烯烃原料', sort_order: 2,
        metrics: [ { field_code: 'alk_rm_olefin_content', field_name: '烯烃含量', unit: '%', sort_order: 1 } ] },
      { material_code: 'RM-ALK-ACID', graph_node_code: 'F-03', material_name: '硫酸', material_category: '公用工程', default_unit: 't', description: '烷基化催化剂硫酸', sort_order: 3,
        metrics: [ { field_code: 'alk_rm_acid_strength', field_name: '硫酸浓度', unit: '%', sort_order: 1 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-ALK-ALKYLATE', graph_node_code: 'S-01', product_name: '烷基化油', product_type: 'product', default_unit: 't', description: '高辛烷值清洁汽油调合组分', sort_order: 1,
        metrics: [ { field_code: 'alk_prod_alkylate_ron', field_name: '辛烷值', unit: '', sort_order: 1 }, { field_code: 'alk_prod_alkylate_rvp', field_name: '蒸气压', unit: 'kPa', sort_order: 2 } ] },
    ],
    field_dictionary: ALK_DICT,
    field_classification: clsFromDict(ALK_DICT),
    industrial_limits: [
      { param_code: 'alk_reactor_temp', param_name: '烷基化反应温度', min_value: -5, max_value: 25, unit: '℃' },
      { param_code: 'alk_acid_strength', param_name: '酸浓度', min_value: 85, max_value: 99, unit: '%' },
      { param_code: 'alk_iso_olefin_ratio', param_name: '烷烯比', min_value: 5, max_value: 25, unit: '' },
      { param_code: 'alk_contact_time', param_name: '接触时间', min_value: 5, max_value: 60, unit: 'min' },
      { param_code: 'alk_rm_diolefin', param_name: '二烯烃含量', min_value: 0, max_value: 5, unit: '%' },
      { param_code: 'alk_reactor_pressure', param_name: '反应器压力', min_value: 0.2, max_value: 1.0, unit: 'MPa' },
      { param_code: 'alk_acid_consumption', param_name: '酸耗', min_value: 0, max_value: 200, unit: 'kg/t产品' },
      { param_code: 'alk_deiso_top_temp', param_name: '脱异丁烷塔顶温度', min_value: 30, max_value: 90, unit: '℃' },
      { param_code: 'alk_rm_olefin_c3', param_name: 'C3 烯烃含量', min_value: 0, max_value: 40, unit: '%' },
    ],
    constraint_rules: rules([
      ['ALK-RULE-ACID-STRENGTH', '酸浓度安全边界', 'safety_boundary', 'metric', 'alk_acid_strength', 'alk_acid_strength < 88 OR alk_acid_strength > 95', 88, 95, 'high', 'block', '硫酸浓度过低会导致烃类聚合、酸耗剧增甚至酸油乳化（runaway acid consumption），过高增加腐蚀，越限阻断'],
      ['ALK-RULE-REACTOR-TEMP-SAFE', '烷基化反应温度安全边界', 'safety_boundary', 'metric', 'alk_reactor_temp', 'alk_reactor_temp < 4 OR alk_reactor_temp > 15', 4, 15, 'high', 'block', '硫酸法烷基化须低温操作，过高加剧副反应/酸耗、过低酸相黏度上升传质恶化，越出安全边界阻断'],
      ['ALK-RULE-ISO-OLEFIN', '烷烯比下限约束', 'parameter_limit', 'metric', 'alk_iso_olefin_ratio', 'alk_iso_olefin_ratio < 8', 8, null, 'high', 'warn', '烷烯比过低加剧烯烃聚合副反应，降低烷基化油辛烷值'],
      ['ALK-RULE-REACTOR-TEMP', '反应温度上限约束', 'parameter_limit', 'metric', 'alk_reactor_temp', 'alk_reactor_temp > 15', null, 15, 'medium', 'warn', '反应温度过高加剧副反应与酸耗，须维持低温操作'],
      ['ALK-RULE-CONTACT-TIME', '酸烃接触时间限值', 'parameter_limit', 'metric', 'alk_contact_time', 'alk_contact_time < 10 OR alk_contact_time > 30', 10, 30, 'medium', 'warn', '酸烃接触时间过短反应不充分、过长副反应与酸耗增加，偏离窗口提示复核搅拌与停留'],
      ['ALK-RULE-REACTOR-PRESS', '反应器压力限值', 'parameter_limit', 'metric', 'alk_reactor_pressure', 'alk_reactor_pressure < 0.3 OR alk_reactor_pressure > 0.6', 0.3, 0.6, 'medium', 'warn', '反应器压力须维持反应物系液相，偏低可能气化、偏高增加能耗，偏离窗口提示复核'],
      ['ALK-RULE-ACID-CONSUMPTION', '酸耗上限约束', 'parameter_limit', 'metric', 'alk_acid_consumption', 'alk_acid_consumption > 120', null, 120, 'medium', 'notify', '硫酸单位消耗过高直接抬升运行成本，提示复核原料二烯烃/丙烯含量、反应温度与酸浓度'],
      ['ALK-RULE-EMULSION', '酸烃乳化度下限约束', 'parameter_limit', 'metric', 'alk_emulsion_quality', 'alk_emulsion_quality < 0.5', 0.5, null, 'low', 'notify', '酸烃乳化分散质量偏低传质效率下降、烷基化油质量变差，提示复核搅拌强度与酸烃比'],
      ['ALK-RULE-DEISO-TOP', '脱异丁烷塔顶温度限值', 'parameter_limit', 'metric', 'alk_deiso_top_temp', 'alk_deiso_top_temp < 45 OR alk_deiso_top_temp > 65', 45, 65, 'medium', 'warn', '脱异丁烷塔顶温度控制异丁烷回收与循环，偏离窗口影响烷烯比维持与产品轻组分'],
      ['ALK-RULE-DIOLEFIN', '二烯烃上限约束', 'raw_material_constraint', 'metric', 'alk_rm_diolefin', 'alk_rm_diolefin > 2', null, 2, 'medium', 'warn', '二烯烃含量过高大幅增加酸耗，须预选择加氢脱除'],
      ['ALK-RULE-IC4-PURITY', '异丁烷纯度下限约束', 'raw_material_constraint', 'metric', 'alk_rm_ic4_purity', 'alk_rm_ic4_purity < 90', 90, null, 'low', 'notify', '异丁烷原料纯度偏低稀释反应物、降低烷烯比有效值，提示复核上游分离'],
      ['ALK-RULE-OLEFIN-C3', 'C3 烯烃含量上限约束', 'raw_material_constraint', 'metric', 'alk_rm_olefin_c3', 'alk_rm_olefin_c3 > 20', null, 20, 'low', 'notify', '混合 C4 中丙烯含量过高增加酸耗并降低产品辛烷值，提示复核上游分离'],
      ['ALK-RULE-FRESH-ACID', '新鲜硫酸浓度下限约束', 'raw_material_constraint', 'metric', 'alk_rm_acid_strength', 'alk_rm_acid_strength < 98', 98, null, 'medium', 'notify', '补充新鲜硫酸浓度偏低拉低循环酸浓度，提示复核酸供应质量'],
      ['ALK-RULE-RON', '烷基化油辛烷值下限', 'parameter_limit', 'metric', 'alk_prod_alkylate_ron', 'alk_prod_alkylate_ron < 92', 92, null, 'high', 'warn', '辛烷值低于设计目标说明工况需调整'],
      ['ALK-RULE-RVP', '烷基化油蒸气压上限约束', 'parameter_limit', 'metric', 'alk_prod_alkylate_rvp', 'alk_prod_alkylate_rvp > 60', null, 60, 'low', 'notify', '烷基化油雷德蒸气压过高影响汽油调合蒸发性指标，提示复核脱异丁烷塔操作'],
      ['ALK-RULE-SPENT-ACID', '废酸浓度下限约束', 'parameter_limit', 'metric', 'alk_prod_spent_acid', 'alk_prod_spent_acid < 85', 85, null, 'low', 'notify', '排出废酸浓度过低意味酸已失活、催化效率下降，提示及时换酸并送再生装置'],
      ['ALK-RULE-RXN-LOAD', '烷基化反应工段处理负荷约束', 'equipment_load', 'stage', 'ALK-RXN-ALKY', '烷基化反应工段进料负荷不超过设计能力上限', null, 110, 'medium', 'warn', '烷基化反应工段（ALK-RXN-ALKY）超载将缩短酸烃接触时间、加剧酸耗与产品质量波动'],
      ['ALK-RULE-CHILLER-ENERGY', '反应区制冷能耗约束', 'energy_constraint', 'area', 'ALK-RXN', '反应区制冷负荷不超过制冷系统能力上限', null, null, 'medium', 'notify', '反应区（ALK-RXN）低温操作依赖制冷系统，制冷负荷超额提示能源管理人员关注压缩机与换热'],
    ]),
    cycle_types: [ { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 } ],
    prompt_domain_block: '【行业领域背景】本装置为硫酸法烷基化生产线（异丁烷+混合C4烯烃 → 低温烷基化反应 → 酸烃沉降分离 → 中和 → 脱异丁烷分馏）。核心是反应温度、酸浓度、烷烯比对烷基化油辛烷值与酸耗的影响；主要产品为高辛烷值烷基化油（清洁汽油调合组分）。请结合烷基化反应机理（碳正离子）与酸耗控制给出分析与建议。',
    graph_nodes: nd('alkylation', [
      ['alk-f01', 'source', '异丁烷进料口', 80, 160, 't/h', 'F-01', 'ALK-RXN', 'ALK-RXN-ALKY', null],
      ['alk-f02', 'source', '混合C4烯烃进料口', 80, 340, 't/h', 'F-02', 'ALK-RXN', 'ALK-RXN-ALKY', null],
      ['alk-f03', 'source', '新鲜硫酸入口', 80, 500, 't', 'F-03', 'ALK-RXN', 'ALK-RXN-ALKY', null],
      ['alk-r101', 'reactor', '烷基化反应器', 320, 250, '℃', 'R-101', 'ALK-RXN', 'ALK-RXN-ALKY', 'contactor_reactor'],
      ['alk-v101', 'tank', '酸沉降罐', 540, 250, '', 'V-101', 'ALK-SEP', 'ALK-SEP-SETTLE', 'acid_settler'],
      ['alk-w101', 'unit', '碱洗罐', 540, 420, '', 'W-101', 'ALK-SEP', 'ALK-SEP-WASH', null],
      ['alk-c101', 'fractionator', '脱异丁烷塔', 760, 200, '℃', 'C-101', 'ALK-FRAC', 'ALK-FRAC-PROD', 'fractionator'],
      ['alk-c102', 'fractionator', '脱丁烷塔', 760, 380, '℃', 'C-102', 'ALK-FRAC', 'ALK-FRAC-PROD', 'fractionator'],
      ['alk-s01', 'sink', '烷基化油出口', 980, 200, 't/h', 'S-01', 'ALK-FRAC', 'ALK-FRAC-PROD', null],
      ['alk-s02', 'sink', '废酸出口', 540, 100, 't', 'S-02', 'ALK-SEP', 'ALK-SEP-SETTLE', null],
      ['alk-s03', 'sink', '正丁烷出口', 980, 380, 't/h', 'S-03', 'ALK-FRAC', 'ALK-FRAC-PROD', null],
    ]),
    graph_edges: ed([
      ['alke-f01-r101', 'alk-f01', 'alk-r101', 'material', '异丁烷'],
      ['alke-f02-r101', 'alk-f02', 'alk-r101', 'material', '混合C4烯烃'],
      ['alke-f03-r101', 'alk-f03', 'alk-r101', 'material', '新鲜硫酸'],
      ['alke-r101-v101', 'alk-r101', 'alk-v101', 'material', '酸烃乳化液'],
      ['alke-v101-r101', 'alk-v101', 'alk-r101', 'material', '循环硫酸', 1],
      ['alke-v101-s02', 'alk-v101', 'alk-s02', 'material', '废酸'],
      ['alke-v101-w101', 'alk-v101', 'alk-w101', 'material', '酸性烃相'],
      ['alke-w101-c101', 'alk-w101', 'alk-c101', 'material', '中和后烃相'],
      ['alke-c101-r101', 'alk-c101', 'alk-r101', 'material', '循环异丁烷', 1],
      ['alke-c101-c102', 'alk-c101', 'alk-c102', 'material', '塔底产物'],
      ['alke-c102-s01', 'alk-c102', 'alk-s01', 'material', '烷基化油'],
      ['alke-c102-s03', 'alk-c102', 'alk-s03', 'material', '正丁烷'],
    ]),
    node_metrics: nm([
      ['alk-f01', 'alk_rm_ic4_purity', 1, 1],
      ['alk-f02', 'alk_rm_olefin_content', 1, 1], ['alk-f02', 'alk_rm_olefin_c3', 2, 1], ['alk-f02', 'alk_rm_diolefin', 3, 1],
      ['alk-f03', 'alk_rm_acid_strength', 1, 1],
      ['alk-r101', 'alk_reactor_temp', 1, 1], ['alk-r101', 'alk_iso_olefin_ratio', 2, 1], ['alk-r101', 'alk_reactor_pressure', 3, 1], ['alk-r101', 'alk_contact_time', 4, 1], ['alk-r101', 'alk_emulsion_quality', 5, 1],
      ['alk-v101', 'alk_acid_strength', 1, 1], ['alk-v101', 'alk_acid_consumption', 2, 1],
      ['alk-c101', 'alk_deiso_top_temp', 1, 1], ['alk-c101', 'alk_deiso_reflux_ratio', 2, 1],
      ['alk-s01', 'alk_prod_alkylate_ron', 1, 1], ['alk-s01', 'alk_prod_alkylate_rvp', 2, 1], ['alk-s01', 'alk_prod_alkylate_density', 3, 1],
      ['alk-s02', 'alk_prod_spent_acid', 1, 1],
      ['alk-s03', 'alk_prod_nc4_residual', 1, 1],
      ['alk-r101', 'alk_chiller_duty', 6, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 7：合成氨 Ammonia Synthesis（前缀 nh3_）
// ════════════════════════════════════════════════════════════════════════════
const NH3_DICT = fd([
  ['nh3_synth_temp', '氨合成塔温度', '℃', 'process', 'temperature', 'high', 400, 500, '氨合成塔催化床层温度，平衡转化率与催化剂寿命'],
  ['nh3_synth_pressure', '氨合成压力', 'MPa', 'process', 'pressure', 'high', 15, 30, '氨合成系统高压，高压有利于平衡正向'],
  ['nh3_h2_n2_ratio', '氢氮比', '', 'process', null, 'high', 2.8, 3.2, '合成气氢氮摩尔比，理论值 3:1'],
  ['nh3_space_velocity', '空速', 'h⁻¹', 'process', null, 'medium', 8000, 20000, '合成塔空速'],
  ['nh3_recycle_inert', '循环气惰性气含量', '%', 'process', 'concentration', 'medium', 0, 15, '循环气中甲烷/氩等惰性气含量，过高需放空'],
  ['nh3_converter_outlet_nh3', '合成塔出口氨浓度', '%', 'process', 'concentration', 'medium', 12, 20, '合成塔出口气氨含量'],
  ['nh3_ammonia_net', '氨净值', '%', 'process', 'concentration', 'high', 10, 18, '单程氨净值（出口-入口氨浓度差），核心效率指标'],
  ['nh3_cat_bed_temp_spread', '各段催化剂床层温差', '℃', 'process', 'temperature', 'medium', 20, 80, '段间温差反映催化剂活性分布'],
  ['nh3_compressor_power', '压缩机功率', 'kW', 'process', null, 'low', 2000, 20000, '合成气压缩机功率消耗'],
  ['nh3_condenser_temp', '氨冷凝温度', '℃', 'process', 'temperature', 'medium', -20, -5, '氨冷凝器出口温度'],
  ['nh3_purge_rate', '弛放气量', 'Nm³/h', 'process', null, 'medium', 100, 2000, '弛放气放空量（排惰性气）'],
  ['nh3_rm_syngas_h2', '合成气氢含量', '%', 'raw_material', 'concentration', 'high', 70, 76, '精制合成气氢含量'],
  ['nh3_rm_syngas_ch4', '合成气甲烷残留', '%', 'raw_material', 'concentration', 'medium', 0, 2, '合成气甲烷残留（惰性）'],
  ['nh3_rm_syngas_co', '合成气 CO 残留', 'μg/g', 'raw_material', 'concentration', 'high', 0, 10, '甲烷化后合成气 CO 残留（毒化催化剂）'],
  ['nh3_rm_syngas_h2o', '合成气水含量', 'μg/g', 'raw_material', 'concentration', 'medium', 0, 5, '合成气脱水后水分残留'],
  ['nh3_prod_liquid_purity', '液氨纯度', '%', 'product', 'concentration', 'high', 99.5, 99.9, '产品液氨纯度，核心质量指标'],
  ['nh3_prod_liquid_water', '液氨含水', 'μg/g', 'product', 'concentration', 'medium', 0, 500, '液氨中水分含量'],
  ['nh3_prod_liquid_oil', '液氨含油', 'μg/g', 'product', 'concentration', 'medium', 0, 5, '液氨中油含量'],
  ['nh3_prod_purge_h2', '弛放气氢含量', '%', 'intermediate', 'concentration', 'low', 40, 65, '弛放气中残余氢含量（可回收）'],
  ['nh3_prod_purge_ar', '弛放气氩含量', '%', 'intermediate', 'concentration', 'low', 5, 15, '弛放气中氩含量'],
]);
const NH3_PACK = {
  manifest: { pack_id: 'builtin-ammonia', pack_name: '合成氨标准装置（预制模板）', industry: 'ammonia_synthesis', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'ammonia' },
  payload: {
    equipment_classes: [
      { class_code: 'ammonia_converter', class_name: '氨合成塔', icon: '🏗️', sort_order: 91,
        attr_template: [
          { key: 'catalyst_volume_m3', label: '催化剂装填量', unit: 'm³', type: 'number', required: true },
          { key: 'beds_count', label: '催化床层数', unit: '层', type: 'number', required: false },
        ],
        ports: ['syngas_in', 'product_out', 'quench_gas'] },
      { class_code: 'syngas_compressor', class_name: '合成气压缩机', icon: '⚙️', sort_order: 92,
        attr_template: [
          { key: 'rated_power_kw', label: '额定功率', unit: 'kW', type: 'number', required: true },
          { key: 'stages', label: '压缩段数', unit: '段', type: 'number', required: false },
        ],
        ports: ['gas_in', 'gas_out'] },
    ],
    area_defs: [
      { area_code: 'NH3-SYN', area_name: '合成气制备区', area_segment: 1, sort_order: 1 },
      { area_code: 'NH3-RXN', area_name: '氨合成区', area_segment: 2, sort_order: 2 },
      { area_code: 'NH3-SEP', area_name: '冷凝分离区', area_segment: 3, sort_order: 3 },
      { area_code: 'NH3-PURGE', area_name: '弛放气回收区', area_segment: 4, sort_order: 4 },
    ],
    stage_defs: [
      { stage_code: 'NH3-SYN-COMP', stage_name: '合成气压缩', area_code: 'NH3-SYN', sort_order: 1 },
      { stage_code: 'NH3-RXN-CONV', stage_name: '氨合成', area_code: 'NH3-RXN', sort_order: 1 },
      { stage_code: 'NH3-SEP-COND', stage_name: '氨冷凝分离', area_code: 'NH3-SEP', sort_order: 1 },
      { stage_code: 'NH3-PURGE-REC', stage_name: '弛放气回收', area_code: 'NH3-PURGE', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-NH3-SYNGAS', graph_node_code: 'F-01', material_name: '精制合成气', material_category: '气体原料', default_unit: 'Nm³', description: '氢氮合成气（脱碳甲烷化后）', sort_order: 1,
        metrics: [ { field_code: 'nh3_rm_syngas_h2', field_name: '氢含量', unit: '%', sort_order: 1 }, { field_code: 'nh3_rm_syngas_ch4', field_name: '甲烷残留', unit: '%', sort_order: 2 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-NH3-LIQUID', graph_node_code: 'S-01', product_name: '液氨', product_type: 'product', default_unit: 't', description: '产品液氨', sort_order: 1,
        metrics: [ { field_code: 'nh3_prod_liquid_purity', field_name: '液氨纯度', unit: '%', sort_order: 1 }, { field_code: 'nh3_prod_liquid_water', field_name: '含水', unit: 'μg/g', sort_order: 2 }, { field_code: 'nh3_prod_liquid_oil', field_name: '含油', unit: 'μg/g', sort_order: 3 } ] },
      { product_code: 'PROD-NH3-PURGE', graph_node_code: 'S-02', product_name: '弛放气', product_type: 'intermediate', default_unit: 'Nm³', description: '排出弛放气（含 H2/Ar 可回收）', sort_order: 2,
        metrics: [ { field_code: 'nh3_prod_purge_h2', field_name: 'H2 含量', unit: '%', sort_order: 1 }, { field_code: 'nh3_prod_purge_ar', field_name: 'Ar 含量', unit: '%', sort_order: 2 } ] },
    ],
    field_dictionary: NH3_DICT,
    field_classification: clsFromDict(NH3_DICT),
    industrial_limits: [
      { param_code: 'nh3_synth_temp', param_name: '氨合成塔温度', min_value: 350, max_value: 550, unit: '℃' },
      { param_code: 'nh3_synth_pressure', param_name: '氨合成压力', min_value: 10, max_value: 35, unit: 'MPa' },
      { param_code: 'nh3_h2_n2_ratio', param_name: '氢氮比', min_value: 2.5, max_value: 3.5, unit: '' },
      { param_code: 'nh3_recycle_inert', param_name: '循环气惰性气含量', min_value: 0, max_value: 20, unit: '%' },
      { param_code: 'nh3_condenser_temp', param_name: '氨冷凝温度', min_value: -35, max_value: 0, unit: '℃' },
      { param_code: 'nh3_rm_syngas_co', param_name: '合成气 CO 残留', min_value: 0, max_value: 20, unit: 'μg/g' },
      { param_code: 'nh3_ammonia_net', param_name: '氨净值', min_value: 5, max_value: 25, unit: '%' },
      { param_code: 'nh3_space_velocity', param_name: '空速', min_value: 5000, max_value: 25000, unit: 'h⁻¹' },
      { param_code: 'nh3_cat_bed_temp_spread', param_name: '各段催化剂床层温差', min_value: 0, max_value: 120, unit: '℃' },
      { param_code: 'nh3_rm_syngas_h2o', param_name: '合成气水含量', min_value: 0, max_value: 10, unit: 'μg/g' },
    ],
    constraint_rules: rules([
      ['NH3-RULE-SYNTH-TEMP', '氨合成塔温度安全边界', 'safety_boundary', 'metric', 'nh3_synth_temp', 'nh3_synth_temp < 400 OR nh3_synth_temp > 500', 400, 500, 'high', 'block', '氨合成塔温度过高会烧结催化剂、过低则反应熄火（活性不足），越限阻断'],
      ['NH3-RULE-SYNTH-PRESS', '氨合成压力安全边界', 'safety_boundary', 'metric', 'nh3_synth_pressure', 'nh3_synth_pressure < 15 OR nh3_synth_pressure > 30', 15, 30, 'high', 'block', '氨合成系统高压关联平衡转化率与设备承压安全，越出设计安全边界须阻断并人工复核'],
      ['NH3-RULE-H2N2', '氢氮比偏离约束', 'parameter_limit', 'metric', 'nh3_h2_n2_ratio', 'nh3_h2_n2_ratio < 2.8 OR nh3_h2_n2_ratio > 3.2', 2.8, 3.2, 'high', 'warn', '氢氮比偏离 3:1 化学计量比将降低氨净值与转化率'],
      ['NH3-RULE-SPACE-VEL', '合成塔空速限值', 'parameter_limit', 'metric', 'nh3_space_velocity', 'nh3_space_velocity < 8000 OR nh3_space_velocity > 20000', 8000, 20000, 'medium', 'warn', '空速过高单程转化率不足、过低产能受限并影响床层温度分布，偏离窗口提示复核循环量'],
      ['NH3-RULE-OUTLET-NH3', '合成塔出口氨浓度限值', 'parameter_limit', 'metric', 'nh3_converter_outlet_nh3', 'nh3_converter_outlet_nh3 < 12 OR nh3_converter_outlet_nh3 > 20', 12, 20, 'low', 'notify', '合成塔出口氨浓度反映单程转化效果，偏离常规区间提示催化剂活性或工况变化'],
      ['NH3-RULE-BED-SPREAD', '催化剂床层温差限值', 'parameter_limit', 'metric', 'nh3_cat_bed_temp_spread', 'nh3_cat_bed_temp_spread < 20 OR nh3_cat_bed_temp_spread > 80', 20, 80, 'medium', 'warn', '段间温差反映催化剂活性分布与配气，偏离窗口提示复核冷激配比与催化剂状态'],
      ['NH3-RULE-COND-TEMP', '氨冷凝温度限值', 'parameter_limit', 'metric', 'nh3_condenser_temp', 'nh3_condenser_temp < -20 OR nh3_condenser_temp > -5', -20, -5, 'medium', 'warn', '氨冷凝温度过高氨分离不彻底、过低增加制冷能耗，偏离窗口提示复核制冷系统'],
      ['NH3-RULE-INERT', '循环气惰性气上限约束', 'parameter_limit', 'metric', 'nh3_recycle_inert', 'nh3_recycle_inert > 15', null, 15, 'medium', 'notify', '循环气惰性气积累过高降低有效分压，须及时放空'],
      ['NH3-RULE-PURGE-RATE', '弛放气量约束', 'parameter_limit', 'metric', 'nh3_purge_rate', 'nh3_purge_rate > 2000', null, 2000, 'low', 'notify', '弛放气放空量过大意味氢气损失增加，提示复核惰性气积累与弛放气回收（氢回收膜/PSA）'],
      ['NH3-RULE-CO-POISON', '合成气 CO 残留约束', 'raw_material_constraint', 'metric', 'nh3_rm_syngas_co', 'nh3_rm_syngas_co > 10', null, 10, 'high', 'warn', 'CO 残留会毒化铁触媒催化剂，须确保甲烷化充分'],
      ['NH3-RULE-SYNGAS-CH4', '合成气甲烷残留约束', 'raw_material_constraint', 'metric', 'nh3_rm_syngas_ch4', 'nh3_rm_syngas_ch4 > 2', null, 2, 'medium', 'notify', '合成气甲烷残留为惰性气，过高加剧循环气惰性积累与弛放损失，须关注甲烷化与净化'],
      ['NH3-RULE-SYNGAS-H2O', '合成气水含量约束', 'raw_material_constraint', 'metric', 'nh3_rm_syngas_h2o', 'nh3_rm_syngas_h2o > 5', null, 5, 'high', 'notify', '合成气水分（含 CO2）是铁触媒的暂时性毒物，过高降低活性，须确保脱水/脱碳充分'],
      ['NH3-RULE-NET-VALUE', '氨净值下限', 'parameter_limit', 'metric', 'nh3_ammonia_net', 'nh3_ammonia_net < 10', 10, null, 'medium', 'warn', '氨净值低于 10% 意味催化剂活性严重下降或工况失调'],
      ['NH3-RULE-LIQUID-PURITY', '液氨纯度下限约束', 'parameter_limit', 'metric', 'nh3_prod_liquid_purity', 'nh3_prod_liquid_purity < 99.5', 99.5, null, 'high', 'warn', '产品液氨纯度须 ≥99.5%，低于此值提示冷凝分离不彻底或带油带水，影响下游使用'],
      ['NH3-RULE-RXN-LOAD', '氨合成工段处理负荷约束', 'equipment_load', 'stage', 'NH3-RXN-CONV', '氨合成工段循环气负荷不超过设计能力上限', null, 110, 'medium', 'warn', '氨合成工段（NH3-RXN-CONV）超载将抬高空速、降低单程氨净值并加大压缩机负荷'],
      ['NH3-RULE-COMP-ENERGY', '合成气压缩区能耗约束', 'energy_constraint', 'area', 'NH3-SYN', '合成气压缩功率不超过压缩机能力上限', null, null, 'medium', 'notify', '合成气压缩区（NH3-SYN）是装置主要电耗/汽耗单元，压缩功率超额提示能源管理人员关注'],
      ['NH3-RULE-FORBIDDEN-TEMP-STEP', '禁止合成塔温度单次大幅调整', 'forbidden_adjustment', 'unit', 'R-101', '禁止在无安全确认流程下单次调整氨合成塔温度设定值超过 ±10℃', -10, 10, 'high', 'block', '合成塔温度单次大幅阶跃会引发热点漂移与催化剂热应力，超过 ±10℃ 的单次调整须先走安全确认流程'],
    ]),
    cycle_types: [ { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 } ],
    prompt_domain_block: '【行业领域背景】本装置为合成氨生产线（精制合成气压缩 → 氨合成塔（铁触媒高温高压）→ 氨冷凝分离 → 循环未反应气）。核心是合成塔温度、压力、氢氮比、惰性气含量对氨净值的影响；产品为液氨。请结合 Haber-Bosch 平衡（高压低温有利、动力学需高温折中）给出分析与建议。',
    graph_nodes: nd('ammonia', [
      ['nh3-f01', 'source', '合成气进料口', 80, 240, 'Nm³/h', 'F-01', 'NH3-SYN', 'NH3-SYN-COMP', null],
      ['nh3-k101', 'unit', '合成气压缩机', 280, 240, 'MPa', 'K-101', 'NH3-SYN', 'NH3-SYN-COMP', 'syngas_compressor'],
      ['nh3-e100', 'heat-exchanger', '进料-出口换热器', 420, 160, '℃', 'E-100', 'NH3-RXN', 'NH3-RXN-CONV', 'heat_exchanger'],
      ['nh3-r101', 'reactor', '氨合成塔', 580, 160, '℃', 'R-101', 'NH3-RXN', 'NH3-RXN-CONV', 'ammonia_converter'],
      ['nh3-e101', 'heat-exchanger', '废热锅炉', 740, 160, '℃', 'E-101', 'NH3-SEP', 'NH3-SEP-COND', 'heat_exchanger'],
      ['nh3-e102', 'heat-exchanger', '氨冷凝器', 900, 160, '℃', 'E-102', 'NH3-SEP', 'NH3-SEP-COND', 'heat_exchanger'],
      ['nh3-v101', 'tank', '氨分离器', 1060, 160, '', 'V-101', 'NH3-SEP', 'NH3-SEP-COND', 'drum_vessel'],
      ['nh3-s01', 'sink', '液氨出口', 1060, 360, 't/h', 'S-01', 'NH3-SEP', 'NH3-SEP-COND', null],
      ['nh3-v102', 'tank', '弛放气分离罐', 1060, 40, '', 'V-102', 'NH3-PURGE', 'NH3-PURGE-REC', 'drum_vessel'],
      ['nh3-s02', 'sink', '弛放气出口', 1220, 40, 'Nm³/h', 'S-02', 'NH3-PURGE', 'NH3-PURGE-REC', null],
    ]),
    graph_edges: ed([
      ['nh3e-f01-k101', 'nh3-f01', 'nh3-k101', 'material', '合成气'],
      ['nh3e-k101-e100', 'nh3-k101', 'nh3-e100', 'material', '高压合成气'],
      ['nh3e-e100-r101', 'nh3-e100', 'nh3-r101', 'material', '预热合成气'],
      ['nh3e-r101-e100', 'nh3-r101', 'nh3-e100', 'energy', '热反应气换热', 1],
      ['nh3e-r101-e101', 'nh3-r101', 'nh3-e101', 'material', '含氨反应气'],
      ['nh3e-e101-e102', 'nh3-e101', 'nh3-e102', 'material', '冷却反应气'],
      ['nh3e-e102-v101', 'nh3-e102', 'nh3-v101', 'material', '气液混合物'],
      ['nh3e-v101-s01', 'nh3-v101', 'nh3-s01', 'material', '液氨'],
      ['nh3e-v101-k101', 'nh3-v101', 'nh3-k101', 'material', '循环未反应气', 1],
      ['nh3e-v101-v102', 'nh3-v101', 'nh3-v102', 'material', '弛放气'],
      ['nh3e-v102-s02', 'nh3-v102', 'nh3-s02', 'material', '弛放气排出'],
    ]),
    node_metrics: nm([
      ['nh3-f01', 'nh3_rm_syngas_h2', 1, 1], ['nh3-f01', 'nh3_rm_syngas_ch4', 2, 1], ['nh3-f01', 'nh3_rm_syngas_co', 3, 1], ['nh3-f01', 'nh3_rm_syngas_h2o', 4, 1],
      ['nh3-k101', 'nh3_synth_pressure', 1, 1], ['nh3-k101', 'nh3_h2_n2_ratio', 2, 1], ['nh3-k101', 'nh3_compressor_power', 3, 1],
      ['nh3-r101', 'nh3_synth_temp', 1, 1], ['nh3-r101', 'nh3_space_velocity', 2, 1], ['nh3-r101', 'nh3_converter_outlet_nh3', 3, 1], ['nh3-r101', 'nh3_ammonia_net', 4, 1], ['nh3-r101', 'nh3_cat_bed_temp_spread', 5, 1],
      ['nh3-e102', 'nh3_condenser_temp', 1, 1],
      ['nh3-v101', 'nh3_recycle_inert', 1, 1],
      ['nh3-v102', 'nh3_purge_rate', 1, 1],
      ['nh3-s01', 'nh3_prod_liquid_purity', 1, 1], ['nh3-s01', 'nh3_prod_liquid_water', 2, 1], ['nh3-s01', 'nh3_prod_liquid_oil', 3, 1],
      ['nh3-s02', 'nh3_prod_purge_h2', 1, 1], ['nh3-s02', 'nh3_prod_purge_ar', 2, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 8：甲醇制烯烃 MTO（前缀 mto_）
// ════════════════════════════════════════════════════════════════════════════
const MTO_DICT = fd([
  ['mto_reactor_temp', 'MTO 反应温度', '℃', 'process', 'temperature', 'high', 450, 500, 'MTO 流化床反应温度，影响烯烃选择性'],
  ['mto_reactor_pressure', '反应压力', 'MPa', 'process', 'pressure', 'medium', 0.1, 0.3, '反应器操作压力，低压有利烯烃生成'],
  ['mto_methanol_conversion', '甲醇转化率', '%', 'process', 'concentration', 'high', 99, 100, '甲醇单程转化率'],
  ['mto_p_e_ratio', '丙烯乙烯比', '', 'process', null, 'medium', 0.8, 1.3, '丙烯/乙烯产率比，可调产品分布'],
  ['mto_regen_temp', '再生器温度', '℃', 'process', 'temperature', 'high', 600, 700, '催化剂再生烧焦温度'],
  ['mto_coke_rate', '催化剂积碳速率', '%/h', 'process', null, 'medium', 0.5, 3, '催化剂积碳速率，决定循环速率'],
  ['mto_cat_circ_rate', '催化剂循环量', 't/h', 'process', null, 'medium', 50, 500, '反应器-再生器催化剂循环量'],
  ['mto_quench_temp', '急冷塔出口温度', '℃', 'process', 'temperature', 'medium', 30, 60, '急冷塔出口气体温度'],
  ['mto_c2_selectivity', '乙烯选择性', '%', 'process', 'concentration', 'high', 35, 50, 'C2= 选择性（干基）'],
  ['mto_c3_selectivity', '丙烯选择性', '%', 'process', 'concentration', 'high', 35, 50, 'C3= 选择性（干基）'],
  ['mto_c4plus_yield', 'C4+ 副产收率', '%', 'process', 'concentration', 'low', 5, 20, 'C4+ 副产收率'],
  ['mto_rm_methanol_purity', '甲醇纯度', '%', 'raw_material', 'concentration', 'medium', 99, 99.9, '原料甲醇纯度'],
  ['mto_rm_methanol_water', '甲醇含水', '%', 'raw_material', 'concentration', 'low', 0, 5, '原料甲醇含水量'],
  ['mto_rm_methanol_dmether', '原料二甲醚含量', '%', 'raw_material', 'concentration', 'low', 0, 5, '原料中二甲醚（MTO 可接受的中间体）'],
  ['mto_prod_ethylene_purity', '乙烯纯度', '%', 'product', 'concentration', 'high', 99.5, 99.95, '聚合级乙烯纯度'],
  ['mto_prod_propylene_purity', '丙烯纯度', '%', 'product', 'concentration', 'high', 99.5, 99.8, '聚合级丙烯纯度'],
  ['mto_prod_c4_olefin', 'C4 烯烃含量', '%', 'intermediate', 'concentration', 'low', 30, 70, 'C4+ 馏分中烯烃含量'],
  ['mto_prod_mixed_c4', '混合 C4 产量', 't/h', 'intermediate', null, 'low', 0, 50, '混合 C4 副产产量'],
]);
const MTO_PACK = {
  manifest: { pack_id: 'builtin-mto', pack_name: '甲醇制烯烃 MTO 标准装置（预制模板）', industry: 'methanol_to_olefins', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'mto' },
  payload: {
    equipment_classes: [
      { class_code: 'mto_fluidized_bed', class_name: 'MTO 流化床反应器', icon: '🌋', sort_order: 93,
        attr_template: [
          { key: 'catalyst_inventory_t', label: '催化剂藏量', unit: 't', type: 'number', required: true },
          { key: 'bed_height_m', label: '流化床高度', unit: 'm', type: 'number', required: false },
        ],
        ports: ['methanol_in', 'product_gas_out', 'spent_cat', 'regen_cat'] },
      { class_code: 'mto_regenerator', class_name: 'MTO 再生器', icon: '🔥', sort_order: 94,
        attr_template: [
          { key: 'coke_burn_capacity_kgh', label: '烧焦能力', unit: 'kg/h', type: 'number', required: true },
        ],
        ports: ['spent_cat_in', 'regen_cat_out', 'flue_gas'] },
    ],
    area_defs: [
      { area_code: 'MTO-RXN', area_name: '反应-再生区', area_segment: 1, sort_order: 1 },
      { area_code: 'MTO-QUENCH', area_name: '急冷洗涤区', area_segment: 2, sort_order: 2 },
      { area_code: 'MTO-SEP', area_name: '分离精馏区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'MTO-RXN-REACT', stage_name: 'MTO 反应', area_code: 'MTO-RXN', sort_order: 1 },
      { stage_code: 'MTO-RXN-REGEN', stage_name: '催化剂再生', area_code: 'MTO-RXN', sort_order: 2 },
      { stage_code: 'MTO-QUENCH-COOL', stage_name: '急冷洗涤', area_code: 'MTO-QUENCH', sort_order: 1 },
      { stage_code: 'MTO-SEP-FRAC', stage_name: '烯烃分离', area_code: 'MTO-SEP', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-MTO-METHANOL', graph_node_code: 'F-01', material_name: '甲醇', material_category: '液体原料', default_unit: 't', description: 'MTO 原料甲醇', sort_order: 1,
        metrics: [ { field_code: 'mto_rm_methanol_purity', field_name: '甲醇纯度', unit: '%', sort_order: 1 }, { field_code: 'mto_rm_methanol_water', field_name: '含水', unit: '%', sort_order: 2 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-MTO-ETHYLENE', graph_node_code: 'S-01', product_name: '乙烯', product_type: 'product', default_unit: 't', description: '聚合级乙烯', sort_order: 1,
        metrics: [ { field_code: 'mto_prod_ethylene_purity', field_name: '乙烯纯度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-MTO-PROPYLENE', graph_node_code: 'S-02', product_name: '丙烯', product_type: 'product', default_unit: 't', description: '聚合级丙烯', sort_order: 2,
        metrics: [ { field_code: 'mto_prod_propylene_purity', field_name: '丙烯纯度', unit: '%', sort_order: 1 } ] },
    ],
    field_dictionary: MTO_DICT,
    field_classification: clsFromDict(MTO_DICT),
    industrial_limits: [
      { param_code: 'mto_reactor_temp', param_name: 'MTO 反应温度', min_value: 400, max_value: 550, unit: '℃' },
      { param_code: 'mto_regen_temp', param_name: '再生器温度', min_value: 550, max_value: 750, unit: '℃' },
      { param_code: 'mto_reactor_pressure', param_name: '反应压力', min_value: 0.05, max_value: 0.5, unit: 'MPa' },
      { param_code: 'mto_coke_rate', param_name: '催化剂积碳速率', min_value: 0, max_value: 5, unit: '%/h' },
      { param_code: 'mto_c2_selectivity', param_name: '乙烯选择性', min_value: 20, max_value: 60, unit: '%' },
      { param_code: 'mto_c3_selectivity', param_name: '丙烯选择性', min_value: 20, max_value: 60, unit: '%' },
      { param_code: 'mto_p_e_ratio', param_name: '丙烯乙烯比', min_value: 0.5, max_value: 2, unit: '' },
      { param_code: 'mto_cat_circ_rate', param_name: '催化剂循环量', min_value: 0, max_value: 800, unit: 't/h' },
      { param_code: 'mto_quench_temp', param_name: '急冷塔出口温度', min_value: 20, max_value: 80, unit: '℃' },
      { param_code: 'mto_methanol_conversion', param_name: '甲醇转化率', min_value: 95, max_value: 100, unit: '%' },
    ],
    constraint_rules: rules([
      ['MTO-RULE-REACTOR-TEMP', 'MTO 反应温度安全边界', 'safety_boundary', 'metric', 'mto_reactor_temp', 'mto_reactor_temp < 450 OR mto_reactor_temp > 500', 450, 500, 'high', 'block', 'MTO 反应温度过高加剧深度反应（积碳/低值副产），过低降低甲醇转化率，越限阻断'],
      ['MTO-RULE-REGEN-TEMP', '再生器温度安全边界', 'safety_boundary', 'metric', 'mto_regen_temp', 'mto_regen_temp < 600 OR mto_regen_temp > 700', 600, 700, 'high', 'block', '再生温度过低烧焦不充分、过高破坏 SAPO-34 晶体结构'],
      ['MTO-RULE-REACTOR-PRESS', '反应压力限值', 'parameter_limit', 'metric', 'mto_reactor_pressure', 'mto_reactor_pressure < 0.1 OR mto_reactor_pressure > 0.3', 0.1, 0.3, 'medium', 'warn', '反应器低压有利烯烃生成，压力过高降低烯烃选择性、过低影响处理量与流化，偏离窗口提示复核'],
      ['MTO-RULE-CONVERSION', '甲醇转化率下限约束', 'parameter_limit', 'metric', 'mto_methanol_conversion', 'mto_methanol_conversion < 99', 99, null, 'medium', 'warn', '甲醇转化率偏低意味催化剂活性下降，须关注再生'],
      ['MTO-RULE-C2-SELECTIVITY', '乙烯选择性下限', 'parameter_limit', 'metric', 'mto_c2_selectivity', 'mto_c2_selectivity < 35', 35, null, 'medium', 'warn', '乙烯选择性低说明催化剂老化或工况偏移'],
      ['MTO-RULE-C3-SELECTIVITY', '丙烯选择性下限', 'parameter_limit', 'metric', 'mto_c3_selectivity', 'mto_c3_selectivity < 35', 35, null, 'medium', 'warn', '丙烯选择性偏低说明催化剂老化或反应温度/压力偏移，提示复核工况'],
      ['MTO-RULE-P-E-RATIO', '丙烯乙烯比限值', 'parameter_limit', 'metric', 'mto_p_e_ratio', 'mto_p_e_ratio < 0.8 OR mto_p_e_ratio > 1.3', 0.8, 1.3, 'low', 'notify', '丙烯/乙烯产率比可调产品分布，偏离目标区间提示按市场需求复核反应苛刻度'],
      ['MTO-RULE-COKE-RATE', '积碳速率上限', 'parameter_limit', 'metric', 'mto_coke_rate', 'mto_coke_rate > 3', null, 3, 'medium', 'warn', '积碳速率过高需加快循环或检查原料杂质'],
      ['MTO-RULE-CAT-CIRC', '催化剂循环量限值', 'parameter_limit', 'metric', 'mto_cat_circ_rate', 'mto_cat_circ_rate < 50 OR mto_cat_circ_rate > 500', 50, 500, 'low', 'notify', '反应-再生催化剂循环量须与积碳速率匹配，偏离窗口提示复核藏量与再生强度'],
      ['MTO-RULE-QUENCH-TEMP', '急冷塔出口温度限值', 'parameter_limit', 'metric', 'mto_quench_temp', 'mto_quench_temp < 30 OR mto_quench_temp > 60', 30, 60, 'medium', 'warn', '急冷塔出口气体温度过高带水带重组分进入压缩、过低能耗增加，偏离窗口提示复核急冷水循环'],
      ['MTO-RULE-ETHYLENE-PURITY', '乙烯纯度下限约束', 'parameter_limit', 'metric', 'mto_prod_ethylene_purity', 'mto_prod_ethylene_purity < 99.5', 99.5, null, 'high', 'warn', '聚合级乙烯纯度须 ≥99.5%，低于此值无法满足下游聚合要求'],
      ['MTO-RULE-PROPYLENE-PURITY', '丙烯纯度下限约束', 'parameter_limit', 'metric', 'mto_prod_propylene_purity', 'mto_prod_propylene_purity < 99.5', 99.5, null, 'high', 'warn', '聚合级丙烯纯度须 ≥99.5%，低于此值无法满足下游聚丙烯要求'],
      ['MTO-RULE-METHANOL-PURITY', '甲醇纯度下限约束', 'raw_material_constraint', 'metric', 'mto_rm_methanol_purity', 'mto_rm_methanol_purity < 99', 99, null, 'low', 'notify', '原料甲醇纯度偏低稀释进料并可能带入杂质，提示复核上游甲醇质量'],
      ['MTO-RULE-METHANOL-WATER', '甲醇含水上限约束', 'raw_material_constraint', 'metric', 'mto_rm_methanol_water', 'mto_rm_methanol_water > 5', null, 5, 'low', 'notify', '原料甲醇含水过高增加汽化与急冷负荷（MTO 本身产水），提示复核甲醇规格'],
      ['MTO-RULE-RXN-LOAD', 'MTO 反应工段处理负荷约束', 'equipment_load', 'stage', 'MTO-RXN-REACT', 'MTO 反应工段甲醇进料负荷不超过设计能力上限', null, 110, 'medium', 'warn', 'MTO 反应工段（MTO-RXN-REACT）超载将缩短停留时间、降低甲醇转化率并加快积碳'],
      ['MTO-RULE-REGEN-LOAD', '催化剂再生烧焦负荷约束', 'equipment_load', 'stage', 'MTO-RXN-REGEN', '再生器烧焦负荷不超过设计能力上限', null, 110, 'medium', 'warn', '催化剂再生工段（MTO-RXN-REGEN）烧焦负荷须与积碳速率匹配，超额将导致再生不彻底或超温'],
      ['MTO-RULE-FORBIDDEN-TEMP-STEP', '禁止反应温度单次大幅调整', 'forbidden_adjustment', 'unit', 'R-101', '禁止在无安全确认流程下单次调整 MTO 反应温度设定值超过 ±10℃', -10, 10, 'high', 'block', 'MTO 反应温度单次大幅阶跃会引发选择性与积碳速率突变及反应-再生热失衡，超过 ±10℃ 须先走安全确认流程'],
    ]),
    cycle_types: [ { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 }, { code: 'regen', label: '催化剂再生', applies_to_class: null, sort_order: 2 } ],
    prompt_domain_block: '【行业领域背景】本装置为甲醇制烯烃 MTO 生产线（甲醇 → 流化床 MTO 反应器（SAPO-34 分子筛）⇄ 催化剂再生器 → 急冷 → 烯烃分离精馏）。核心是反应温度、压力对乙烯/丙烯选择性与甲醇转化率的影响，以及反应-再生连续循环；主要产品为聚合级乙烯、丙烯。请结合甲醇制烯烃反应机理给出分析与建议。',
    graph_nodes: nd('mto', [
      ['mto-f01', 'source', '甲醇进料口', 80, 240, 't/h', 'F-01', 'MTO-RXN', 'MTO-RXN-REACT', null],
      ['mto-r101', 'reactor', 'MTO 反应器', 300, 160, '℃', 'R-101', 'MTO-RXN', 'MTO-RXN-REACT', 'mto_fluidized_bed'],
      ['mto-rg101', 'reactor', '催化剂再生器', 300, 380, '℃', 'RG-101', 'MTO-RXN', 'MTO-RXN-REGEN', 'mto_regenerator'],
      ['mto-q101', 'tower', '急冷塔', 500, 160, '℃', 'Q-101', 'MTO-QUENCH', 'MTO-QUENCH-COOL', null],
      ['mto-k101', 'unit', '裂解气压缩机', 500, 320, '', 'K-101', 'MTO-SEP', 'MTO-SEP-FRAC', null],
      ['mto-c101', 'fractionator', '脱甲烷塔', 680, 100, '', 'C-100', 'MTO-SEP', 'MTO-SEP-FRAC', 'fractionator'],
      ['mto-c102', 'fractionator', '乙烯精馏塔', 860, 100, '', 'C-101', 'MTO-SEP', 'MTO-SEP-FRAC', 'fractionator'],
      ['mto-c103', 'fractionator', '丙烯精馏塔', 860, 300, '', 'C-102', 'MTO-SEP', 'MTO-SEP-FRAC', 'fractionator'],
      ['mto-s01', 'sink', '乙烯出口', 1060, 100, 't/h', 'S-01', 'MTO-SEP', 'MTO-SEP-FRAC', null],
      ['mto-s02', 'sink', '丙烯出口', 1060, 300, 't/h', 'S-02', 'MTO-SEP', 'MTO-SEP-FRAC', null],
      ['mto-s03', 'sink', '混合 C4 出口', 860, 460, 't/h', 'S-03', 'MTO-SEP', 'MTO-SEP-FRAC', null],
    ]),
    graph_edges: ed([
      ['mtoe-f01-r101', 'mto-f01', 'mto-r101', 'material', '甲醇'],
      ['mtoe-r101-rg101', 'mto-r101', 'mto-rg101', 'material', '待生催化剂'],
      ['mtoe-rg101-r101', 'mto-rg101', 'mto-r101', 'material', '再生催化剂', 1],
      ['mtoe-r101-q101', 'mto-r101', 'mto-q101', 'material', '反应产物气'],
      ['mtoe-q101-k101', 'mto-q101', 'mto-k101', 'material', '冷却裂解气'],
      ['mtoe-k101-c101', 'mto-k101', 'mto-c101', 'material', '压缩裂解气'],
      ['mtoe-c101-c102', 'mto-c101', 'mto-c102', 'material', 'C2 馏分'],
      ['mtoe-c101-c103', 'mto-c101', 'mto-c103', 'material', 'C3+ 馏分'],
      ['mtoe-c102-s01', 'mto-c102', 'mto-s01', 'material', '乙烯'],
      ['mtoe-c103-s02', 'mto-c103', 'mto-s02', 'material', '丙烯'],
      ['mtoe-c103-s03', 'mto-c103', 'mto-s03', 'material', '混合 C4'],
    ]),
    node_metrics: nm([
      ['mto-f01', 'mto_rm_methanol_purity', 1, 1], ['mto-f01', 'mto_rm_methanol_water', 2, 1], ['mto-f01', 'mto_rm_methanol_dmether', 3, 1],
      ['mto-r101', 'mto_reactor_temp', 1, 1], ['mto-r101', 'mto_reactor_pressure', 2, 1], ['mto-r101', 'mto_methanol_conversion', 3, 1], ['mto-r101', 'mto_p_e_ratio', 4, 1], ['mto-r101', 'mto_coke_rate', 5, 1], ['mto-r101', 'mto_cat_circ_rate', 6, 1], ['mto-r101', 'mto_c2_selectivity', 7, 1], ['mto-r101', 'mto_c3_selectivity', 8, 1], ['mto-r101', 'mto_c4plus_yield', 9, 1],
      ['mto-rg101', 'mto_regen_temp', 1, 1],
      ['mto-q101', 'mto_quench_temp', 1, 1],
      ['mto-s01', 'mto_prod_ethylene_purity', 1, 1],
      ['mto-s02', 'mto_prod_propylene_purity', 1, 1],
      ['mto-s03', 'mto_prod_c4_olefin', 1, 1], ['mto-s03', 'mto_prod_mixed_c4', 2, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 9：煤气化 Coal Gasification（前缀 cg_）
// ════════════════════════════════════════════════════════════════════════════
const CG_DICT = fd([
  ['cg_gasifier_temp', '气化炉温度', '℃', 'process', 'temperature', 'critical', 1200, 1500, '气化炉操作温度，决定碳转化率与灰渣熔融状态'],
  ['cg_gasifier_pressure', '气化压力', 'MPa', 'process', 'pressure', 'high', 3, 8, '气化炉操作压力'],
  ['cg_o2_coal_ratio', '氧煤比', '', 'process', null, 'high', 0.5, 0.9, '氧气与煤质量比，控制气化温度与组成'],
  ['cg_steam_coal_ratio', '汽煤比', '', 'process', null, 'medium', 0.1, 0.5, '蒸汽与煤比，调节 H2/CO 比'],
  ['cg_syngas_co_h2', '合成气 CO/H2 比', '', 'process', null, 'medium', 0.8, 2.0, '合成气 CO 与 H2 摩尔比'],
  ['cg_carbon_conversion', '碳转化率', '%', 'process', 'concentration', 'high', 95, 99.5, '煤碳转化率'],
  ['cg_cold_gas_efficiency', '冷煤气效率', '%', 'process', null, 'high', 70, 85, '冷煤气效率（合成气化学能/煤化学能）'],
  ['cg_quench_water_ph', '激冷水 pH', '', 'process', null, 'medium', 6, 9, '激冷水酸碱度（监控腐蚀）'],
  ['cg_shift_co_conv', 'CO 变换转化率', '%', 'process', 'concentration', 'medium', 80, 98, 'CO 变换反应转化率'],
  ['cg_shift_outlet_temp', 'CO 变换出口温度', '℃', 'process', 'temperature', 'medium', 200, 400, 'CO 变换反应器出口温度'],
  ['cg_rm_coal_ash', '煤灰分', '%', 'raw_material', 'concentration', 'medium', 5, 25, '原料煤灰分'],
  ['cg_rm_coal_calorific', '煤发热量', 'MJ/kg', 'raw_material', null, 'medium', 18, 30, '原料煤低位发热量'],
  ['cg_rm_coal_moisture', '煤水分', '%', 'raw_material', 'concentration', 'medium', 5, 30, '原料煤水分含量'],
  ['cg_rm_coal_volatile', '煤挥发分', '%', 'raw_material', 'concentration', 'medium', 20, 40, '原料煤挥发分'],
  ['cg_rm_coal_slurry_conc', '水煤浆浓度', '%', 'raw_material', 'concentration', 'medium', 58, 68, '水煤浆固体浓度（湿法）'],
  ['cg_rm_o2_purity', '氧气纯度', '%', 'raw_material', 'concentration', 'medium', 95, 99.6, '气化用氧气纯度'],
  ['cg_prod_syngas_co', '合成气 CO 含量', '%', 'product', 'concentration', 'medium', 30, 60, '合成气 CO 含量'],
  ['cg_prod_syngas_h2', '合成气 H2 含量', '%', 'product', 'concentration', 'medium', 25, 45, '合成气 H2 含量'],
  ['cg_prod_syngas_co2', '合成气 CO2 含量', '%', 'product', 'concentration', 'low', 5, 20, '合成气 CO2 含量'],
  ['cg_prod_slag_carbon', '灰渣残碳', '%', 'intermediate', 'concentration', 'low', 0, 5, '气化灰渣残碳含量'],
]);
const CG_PACK = {
  manifest: { pack_id: 'builtin-coal-gasification', pack_name: '煤气化标准装置（预制模板）', industry: 'coal_gasification', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'coal_gasification' },
  payload: {
    equipment_classes: [
      { class_code: 'entrained_flow_gasifier', class_name: '气流床气化炉', icon: '🔥', sort_order: 95,
        attr_template: [
          { key: 'design_capacity_tpd', label: '设计处理量', unit: 't/d', type: 'number', required: true },
          { key: 'burner_type', label: '烧嘴类型', unit: '', type: 'string', required: false },
        ],
        ports: ['coal_in', 'oxygen_in', 'steam_in', 'syngas_out', 'slag_out'] },
      { class_code: 'shift_converter', class_name: 'CO 变换反应器', icon: '🔄', sort_order: 96,
        attr_template: [
          { key: 'catalyst_volume_m3', label: '催化剂装填量', unit: 'm³', type: 'number', required: true },
        ],
        ports: ['syngas_in', 'shifted_gas_out'] },
    ],
    area_defs: [
      { area_code: 'CG-GASIFY', area_name: '气化区', area_segment: 1, sort_order: 1 },
      { area_code: 'CG-COOL', area_name: '激冷洗涤区', area_segment: 2, sort_order: 2 },
      { area_code: 'CG-SHIFT', area_name: '变换区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'CG-GASIFY-REACT', stage_name: '气化反应', area_code: 'CG-GASIFY', sort_order: 1 },
      { stage_code: 'CG-COOL-QUENCH', stage_name: '激冷除渣洗涤', area_code: 'CG-COOL', sort_order: 1 },
      { stage_code: 'CG-SHIFT-CO', stage_name: 'CO 变换', area_code: 'CG-SHIFT', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-CG-COAL', graph_node_code: 'F-01', material_name: '原料煤', material_category: '固体原料', default_unit: 't', description: '气化原料煤（水煤浆/干煤粉）', sort_order: 1,
        metrics: [ { field_code: 'cg_rm_coal_ash', field_name: '灰分', unit: '%', sort_order: 1 }, { field_code: 'cg_rm_coal_calorific', field_name: '发热量', unit: 'MJ/kg', sort_order: 2 } ] },
      { material_code: 'RM-CG-O2', graph_node_code: 'F-02', material_name: '氧气', material_category: '气体原料', default_unit: 'Nm³', description: '空分氧气', sort_order: 2,
        metrics: [ { field_code: 'cg_rm_o2_purity', field_name: '氧气纯度', unit: '%', sort_order: 1 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-CG-SYNGAS', graph_node_code: 'S-01', product_name: '合成气', product_type: 'product', default_unit: 'Nm³', description: 'CO+H2 合成气', sort_order: 1,
        metrics: [ { field_code: 'cg_prod_syngas_co', field_name: 'CO 含量', unit: '%', sort_order: 1 }, { field_code: 'cg_prod_syngas_h2', field_name: 'H2 含量', unit: '%', sort_order: 2 } ] },
      { product_code: 'PROD-CG-SLAG', graph_node_code: 'S-02', product_name: '灰渣', product_type: 'intermediate', default_unit: 't', description: '气化灰渣', sort_order: 2,
        metrics: [ { field_code: 'cg_prod_slag_carbon', field_name: '残碳', unit: '%', sort_order: 1 } ] },
    ],
    field_dictionary: CG_DICT,
    field_classification: clsFromDict(CG_DICT),
    industrial_limits: [
      { param_code: 'cg_gasifier_temp', param_name: '气化炉温度', min_value: 1000, max_value: 1600, unit: '℃' },
      { param_code: 'cg_gasifier_pressure', param_name: '气化压力', min_value: 2, max_value: 10, unit: 'MPa' },
      { param_code: 'cg_o2_coal_ratio', param_name: '氧煤比', min_value: 0.4, max_value: 1.0, unit: '' },
      { param_code: 'cg_steam_coal_ratio', param_name: '汽煤比', min_value: 0, max_value: 0.8, unit: '' },
      { param_code: 'cg_rm_coal_slurry_conc', param_name: '水煤浆浓度', min_value: 50, max_value: 72, unit: '%' },
      { param_code: 'cg_cold_gas_efficiency', param_name: '冷煤气效率', min_value: 60, max_value: 90, unit: '%' },
      { param_code: 'cg_carbon_conversion', param_name: '碳转化率', min_value: 90, max_value: 100, unit: '%' },
      { param_code: 'cg_shift_outlet_temp', param_name: 'CO 变换出口温度', min_value: 150, max_value: 450, unit: '℃' },
      { param_code: 'cg_quench_water_ph', param_name: '激冷水 pH', min_value: 4, max_value: 11, unit: '' },
      { param_code: 'cg_syngas_co_h2', param_name: '合成气 CO/H2 比', min_value: 0.5, max_value: 3, unit: '' },
    ],
    constraint_rules: rules([
      ['CG-RULE-GASIFIER-TEMP', '气化炉温度安全边界', 'safety_boundary', 'metric', 'cg_gasifier_temp', 'cg_gasifier_temp < 1200 OR cg_gasifier_temp > 1500', 1200, 1500, 'high', 'block', '气化炉温度低于灰熔点会堵渣、过高烧蚀耐火砖，须严格控制在液态排渣窗口内，越限阻断'],
      ['CG-RULE-GASIFIER-PRESS', '气化压力安全边界', 'safety_boundary', 'metric', 'cg_gasifier_pressure', 'cg_gasifier_pressure < 3 OR cg_gasifier_pressure > 8', 3, 8, 'high', 'block', '气化炉操作压力关联处理量与设备承压安全，越出设计安全边界须阻断并人工复核'],
      ['CG-RULE-O2-COAL', '氧煤比安全约束', 'safety_boundary', 'metric', 'cg_o2_coal_ratio', 'cg_o2_coal_ratio < 0.5 OR cg_o2_coal_ratio > 0.9', 0.5, 0.9, 'high', 'warn', '氧煤比过高超温烧蚀烧嘴/炉膛、过低碳转化率不足，须精确配比'],
      ['CG-RULE-STEAM-COAL', '汽煤比限值', 'parameter_limit', 'metric', 'cg_steam_coal_ratio', 'cg_steam_coal_ratio < 0.1 OR cg_steam_coal_ratio > 0.5', 0.1, 0.5, 'medium', 'warn', '汽煤比调节 H2/CO 比与炉温，过高降低炉温与冷煤气效率、过低 H2 不足，偏离窗口提示复核'],
      ['CG-RULE-CARBON-CONV', '碳转化率下限约束', 'parameter_limit', 'metric', 'cg_carbon_conversion', 'cg_carbon_conversion < 95', 95, null, 'medium', 'notify', '碳转化率偏低意味气化效率下降、灰渣残碳升高'],
      ['CG-RULE-COLD-GAS-EFF', '冷煤气效率下限', 'parameter_limit', 'metric', 'cg_cold_gas_efficiency', 'cg_cold_gas_efficiency < 70', 70, null, 'medium', 'warn', '冷煤气效率过低说明气化不充分或热损失过大'],
      ['CG-RULE-SHIFT-CONV', 'CO 变换转化率下限约束', 'parameter_limit', 'metric', 'cg_shift_co_conv', 'cg_shift_co_conv < 80', 80, null, 'medium', 'warn', 'CO 变换转化率偏低影响下游 H2/CO 比与制氢/合成需求，提示复核变换催化剂与汽气比'],
      ['CG-RULE-SHIFT-TEMP', 'CO 变换出口温度限值', 'parameter_limit', 'metric', 'cg_shift_outlet_temp', 'cg_shift_outlet_temp < 200 OR cg_shift_outlet_temp > 400', 200, 400, 'medium', 'warn', 'CO 变换为放热反应，出口温度过高催化剂热失活、过低活性不足，须维持在催化剂活性温区'],
      ['CG-RULE-QUENCH-PH', '激冷水 pH 约束', 'parameter_limit', 'metric', 'cg_quench_water_ph', 'cg_quench_water_ph < 6 OR cg_quench_water_ph > 9', 6, 9, 'medium', 'warn', '激冷/黑水系统 pH 偏离中性区将加剧设备腐蚀或结垢，提示复核加碱与水质处理'],
      ['CG-RULE-CO-H2-RATIO', '合成气 CO/H2 比限值', 'parameter_limit', 'metric', 'cg_syngas_co_h2', 'cg_syngas_co_h2 < 0.8 OR cg_syngas_co_h2 > 2.0', 0.8, 2.0, 'low', 'notify', '合成气 CO/H2 比须匹配下游（甲醇/合成氨/制氢）需求，偏离目标区间提示调整汽煤比与变换深度'],
      ['CG-RULE-SLAG-CARBON', '灰渣残碳上限约束', 'parameter_limit', 'metric', 'cg_prod_slag_carbon', 'cg_prod_slag_carbon > 5', null, 5, 'low', 'notify', '气化灰渣残碳过高直接反映碳转化不充分、气化损失增加，提示复核炉温与停留时间'],
      ['CG-RULE-COAL-ASH', '煤灰分约束', 'raw_material_constraint', 'metric', 'cg_rm_coal_ash', 'cg_rm_coal_ash > 25', null, 25, 'medium', 'notify', '原料煤灰分过高增加排渣负荷与热损失、降低冷煤气效率，须关注配煤与灰熔点'],
      ['CG-RULE-COAL-MOISTURE', '煤水分约束', 'raw_material_constraint', 'metric', 'cg_rm_coal_moisture', 'cg_rm_coal_moisture > 30', null, 30, 'low', 'notify', '原料煤水分过高（干煤粉法）增加无效蒸发能耗、降低气化温度，须关注煤质与干燥'],
      ['CG-RULE-O2-PURITY', '氧气纯度下限约束', 'raw_material_constraint', 'metric', 'cg_rm_o2_purity', 'cg_rm_o2_purity < 95', 95, null, 'medium', 'notify', '气化用氧气纯度偏低带入惰性氮气、稀释合成气并增加压缩负荷，须关注空分供氧质量'],
      ['CG-RULE-GASIFY-LOAD', '气化工段处理负荷约束', 'equipment_load', 'stage', 'CG-GASIFY-REACT', '气化炉投煤量不超过设计处理能力上限', null, 110, 'medium', 'warn', '气化工段（CG-GASIFY-REACT）超负荷将缩短停留时间、降低碳转化率并加剧烧嘴/炉膛热负荷'],
      ['CG-RULE-FORBIDDEN-O2-STEP', '禁止氧煤比单次大幅调整', 'forbidden_adjustment', 'unit', 'R-101', '禁止在无安全确认流程下单次调整氧煤比超过 ±0.05', -0.05, 0.05, 'high', 'block', '氧煤比单次大幅阶跃会引发炉温骤变、超温烧蚀或熄火风险，任何超过 ±0.05 的单次调整须先走安全确认流程'],
    ]),
    cycle_types: [ { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 } ],
    prompt_domain_block: '【行业领域背景】本装置为煤气化生产线（煤+氧气+蒸汽 → 气化炉（高温部分氧化）→ 激冷除渣洗涤 → CO 变换 → 合成气）。核心是气化炉温度、氧煤比、汽煤比对碳转化率与合成气 H2/CO 比的影响，须维持液态排渣窗口；主要产品为合成气（供下游甲醇/合成氨/制氢）。请结合煤气化部分氧化反应机理给出分析与建议。',
    graph_nodes: nd('coal_gasification', [
      ['cg-f01', 'source', '原料煤进料口', 80, 180, 't/h', 'F-01', 'CG-GASIFY', 'CG-GASIFY-REACT', null],
      ['cg-f02', 'source', '氧气入口', 80, 360, 'Nm³/h', 'F-02', 'CG-GASIFY', 'CG-GASIFY-REACT', null],
      ['cg-f03', 'source', '蒸汽入口', 80, 460, 't/h', 'F-03', 'CG-GASIFY', 'CG-GASIFY-REACT', null],
      ['cg-r101', 'reactor', '气化炉', 320, 260, '℃', 'R-101', 'CG-GASIFY', 'CG-GASIFY-REACT', 'entrained_flow_gasifier'],
      ['cg-q101', 'tower', '激冷洗涤塔', 540, 200, '℃', 'Q-101', 'CG-COOL', 'CG-COOL-QUENCH', null],
      ['cg-v101', 'tank', '黑水闪蒸罐', 540, 400, '', 'V-101', 'CG-COOL', 'CG-COOL-QUENCH', 'drum_vessel'],
      ['cg-r102', 'reactor', 'CO 变换反应器', 760, 200, '℃', 'R-102', 'CG-SHIFT', 'CG-SHIFT-CO', 'shift_converter'],
      ['cg-sp01', 'sample', '合成气采样点', 960, 300, null, 'SP-01', 'CG-SHIFT', 'CG-SHIFT-CO', null],
      ['cg-s01', 'sink', '合成气出口', 960, 200, 'Nm³/h', 'S-01', 'CG-SHIFT', 'CG-SHIFT-CO', null],
      ['cg-s02', 'sink', '灰渣出口', 320, 440, 't/h', 'S-02', 'CG-COOL', 'CG-COOL-QUENCH', null],
      ['cg-s03', 'sink', '灰水出口', 540, 500, 't/h', 'S-03', 'CG-COOL', 'CG-COOL-QUENCH', null],
    ]),
    graph_edges: ed([
      ['cge-f01-r101', 'cg-f01', 'cg-r101', 'material', '原料煤（水煤浆）'],
      ['cge-f02-r101', 'cg-f02', 'cg-r101', 'material', '氧气'],
      ['cge-f03-r101', 'cg-f03', 'cg-r101', 'material', '工艺蒸汽'],
      ['cge-r101-q101', 'cg-r101', 'cg-q101', 'material', '粗合成气+熔渣'],
      ['cge-q101-v101', 'cg-q101', 'cg-v101', 'material', '黑水'],
      ['cge-q101-r102', 'cg-q101', 'cg-r102', 'material', '洗涤后合成气'],
      ['cge-q101-s02', 'cg-q101', 'cg-s02', 'material', '粗灰渣'],
      ['cge-v101-s03', 'cg-v101', 'cg-s03', 'material', '灰水'],
      ['cge-r102-sp01', 'cg-r102', 'cg-sp01', 'material', '变换气采样'],
      ['cge-sp01-s01', 'cg-sp01', 'cg-s01', 'material', '合成气'],
    ]),
    node_metrics: nm([
      ['cg-f01', 'cg_rm_coal_ash', 1, 1], ['cg-f01', 'cg_rm_coal_calorific', 2, 1], ['cg-f01', 'cg_rm_coal_moisture', 3, 1], ['cg-f01', 'cg_rm_coal_volatile', 4, 1], ['cg-f01', 'cg_rm_coal_slurry_conc', 5, 1],
      ['cg-f02', 'cg_rm_o2_purity', 1, 1],
      ['cg-r101', 'cg_gasifier_temp', 1, 1], ['cg-r101', 'cg_gasifier_pressure', 2, 1], ['cg-r101', 'cg_o2_coal_ratio', 3, 1], ['cg-r101', 'cg_steam_coal_ratio', 4, 1], ['cg-r101', 'cg_carbon_conversion', 5, 1], ['cg-r101', 'cg_cold_gas_efficiency', 6, 1],
      ['cg-q101', 'cg_quench_water_ph', 1, 1],
      ['cg-r102', 'cg_syngas_co_h2', 1, 1], ['cg-r102', 'cg_shift_co_conv', 2, 1], ['cg-r102', 'cg_shift_outlet_temp', 3, 1],
      ['cg-s01', 'cg_prod_syngas_co', 1, 1], ['cg-s01', 'cg_prod_syngas_h2', 2, 1], ['cg-s01', 'cg_prod_syngas_co2', 3, 1],
      ['cg-s02', 'cg_prod_slag_carbon', 1, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 10：PTA 氧化 PTA Oxidation（前缀 pta_）
// ════════════════════════════════════════════════════════════════════════════
const PTA_DICT = fd([
  ['pta_oxi_temp', '氧化反应温度', '℃', 'process', 'temperature', 'high', 180, 210, 'PX 液相氧化反应温度，影响转化率与燃烧损失'],
  ['pta_oxi_pressure', '氧化反应压力', 'MPa', 'process', 'pressure', 'high', 1.0, 2.0, '氧化反应器压力，维持液相与供氧'],
  ['pta_o2_content', '尾气氧含量', '%', 'process', 'concentration', 'critical', 0, 8, '反应器尾气氧含量，须控制在爆炸下限以下'],
  ['pta_residence_time', '反应停留时间', 'min', 'process', null, 'medium', 30, 90, '氧化反应停留时间'],
  ['pta_solvent_ratio', '溶剂比', '', 'process', null, 'medium', 2, 5, '醋酸溶剂与 PX 质量比'],
  ['pta_hyd_temp', '加氢精制温度', '℃', 'process', 'temperature', 'high', 260, 290, 'CTA 加氢精制温度'],
  ['pta_hyd_pressure', '加氢精制压力', 'MPa', 'process', 'pressure', 'high', 5, 9, '加氢精制反应压力'],
  ['pta_catalyst_co_mn', 'Co/Mn 催化剂摩尔比', '', 'process', null, 'medium', 0.3, 0.6, '钴锰催化剂摩尔比，影响选择性'],
  ['pta_hbr_ratio', 'HBr/Co 比', '', 'process', null, 'medium', 1, 3, '溴化氢助催化剂与钴比，引发自由基链'],
  ['pta_crystal_temp', '结晶温度', '℃', 'process', 'temperature', 'medium', 80, 150, 'CTA 结晶析出温度'],
  ['pta_px_conversion', 'PX 转化率', '%', 'process', 'concentration', 'high', 95, 99.5, '对二甲苯转化率'],
  ['pta_rm_px_purity', 'PX 纯度', '%', 'raw_material', 'concentration', 'high', 99, 99.9, '对二甲苯原料纯度'],
  ['pta_rm_hac_purity', '醋酸纯度', '%', 'raw_material', 'concentration', 'medium', 95, 99.5, '醋酸溶剂纯度'],
  ['pta_rm_px_eth_content', 'PX 中乙苯杂质', '%', 'raw_material', 'concentration', 'medium', 0, 0.5, 'PX 中乙苯杂质含量'],
  ['pta_rm_air_flow', '压缩空气流量', 'Nm³/h', 'raw_material', null, 'low', 1000, 50000, '供氧用压缩空气流量'],
  ['pta_prod_4cba', 'PTA 4-CBA 含量', 'μg/g', 'product', 'concentration', 'high', 0, 25, '4-羧基苯甲醛杂质含量，核心质量指标（越低越好）'],
  ['pta_prod_purity', 'PTA 纯度', '%', 'product', 'concentration', 'high', 99.95, 99.99, '精对苯二甲酸纯度'],
  ['pta_prod_b_value', 'PTA b* 色值', '', 'product', null, 'medium', 0, 2, 'PTA 色值 b*（Hunter 色度），越低越好'],
  ['pta_prod_hac_loss', '醋酸燃烧损失', 'kg/t', 'intermediate', null, 'medium', 20, 50, '每吨 PTA 的醋酸燃烧损失'],
  ['pta_prod_cta_yield', 'CTA 收率', '%', 'intermediate', 'concentration', 'medium', 95, 98, '粗对苯二甲酸（CTA）氧化收率'],
]);
const PTA_PACK = {
  manifest: { pack_id: 'builtin-pta', pack_name: 'PTA 氧化标准装置（预制模板）', industry: 'pta_oxidation', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'pta' },
  payload: {
    equipment_classes: [
      { class_code: 'oxidation_reactor', class_name: '氧化反应器', icon: '⚗️', sort_order: 97,
        attr_template: [
          { key: 'volume_m3', label: '反应器容积', unit: 'm³', type: 'number', required: true },
          { key: 'agitator_power_kw', label: '搅拌功率', unit: 'kW', type: 'number', required: false },
        ],
        ports: ['px_in', 'air_in', 'catalyst_in', 'slurry_out', 'off_gas'] },
      { class_code: 'rotary_filter', class_name: '旋转真空过滤机', icon: '🔄', sort_order: 98,
        attr_template: [
          { key: 'filter_area_m2', label: '过滤面积', unit: 'm²', type: 'number', required: true },
        ],
        ports: ['slurry_in', 'cake_out', 'filtrate_out'] },
    ],
    area_defs: [
      { area_code: 'PTA-OXI', area_name: '氧化区', area_segment: 1, sort_order: 1 },
      { area_code: 'PTA-CRYS', area_name: '结晶分离区', area_segment: 2, sort_order: 2 },
      { area_code: 'PTA-PURE', area_name: '精制区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'PTA-OXI-REACT', stage_name: '液相氧化', area_code: 'PTA-OXI', sort_order: 1 },
      { stage_code: 'PTA-CRYS-SEP', stage_name: '结晶过滤干燥', area_code: 'PTA-CRYS', sort_order: 1 },
      { stage_code: 'PTA-PURE-HYD', stage_name: '加氢精制', area_code: 'PTA-PURE', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-PTA-PX', graph_node_code: 'F-01', material_name: '对二甲苯 PX', material_category: '液体原料', default_unit: 't', description: 'PTA 氧化原料对二甲苯', sort_order: 1,
        metrics: [ { field_code: 'pta_rm_px_purity', field_name: 'PX 纯度', unit: '%', sort_order: 1 } ] },
      { material_code: 'RM-PTA-HAC', graph_node_code: 'F-03', material_name: '醋酸', material_category: '公用工程', default_unit: 't', description: '氧化反应溶剂醋酸', sort_order: 2,
        metrics: [ { field_code: 'pta_rm_hac_purity', field_name: '醋酸纯度', unit: '%', sort_order: 1 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-PTA-PTA', graph_node_code: 'S-01', product_name: '精对苯二甲酸 PTA', product_type: 'product', default_unit: 't', description: '聚酯级 PTA 成品', sort_order: 1,
        metrics: [ { field_code: 'pta_prod_4cba', field_name: '4-CBA 含量', unit: 'μg/g', sort_order: 1 }, { field_code: 'pta_prod_purity', field_name: 'PTA 纯度', unit: '%', sort_order: 2 } ] },
    ],
    field_dictionary: PTA_DICT,
    field_classification: clsFromDict(PTA_DICT),
    industrial_limits: [
      { param_code: 'pta_oxi_temp', param_name: '氧化反应温度', min_value: 150, max_value: 230, unit: '℃' },
      { param_code: 'pta_oxi_pressure', param_name: '氧化反应压力', min_value: 0.5, max_value: 2.5, unit: 'MPa' },
      { param_code: 'pta_o2_content', param_name: '尾气氧含量', min_value: 0, max_value: 12, unit: '%' },
      { param_code: 'pta_hyd_temp', param_name: '加氢精制温度', min_value: 240, max_value: 310, unit: '℃' },
      { param_code: 'pta_hyd_pressure', param_name: '加氢精制压力', min_value: 4, max_value: 12, unit: 'MPa' },
      { param_code: 'pta_px_conversion', param_name: 'PX 转化率', min_value: 90, max_value: 100, unit: '%' },
      { param_code: 'pta_residence_time', param_name: '反应停留时间', min_value: 15, max_value: 120, unit: 'min' },
      { param_code: 'pta_solvent_ratio', param_name: '溶剂比', min_value: 1, max_value: 8, unit: '' },
      { param_code: 'pta_prod_4cba', param_name: 'PTA 4-CBA 含量', min_value: 0, max_value: 100, unit: 'μg/g' },
      { param_code: 'pta_crystal_temp', param_name: '结晶温度', min_value: 60, max_value: 180, unit: '℃' },
    ],
    constraint_rules: rules([
      ['PTA-RULE-O2-CONTENT', '尾气氧含量爆炸边界', 'safety_boundary', 'metric', 'pta_o2_content', 'pta_o2_content > 8', null, 8, 'high', 'block', '反应器尾气氧含量超过安全限（接近爆炸下限）将引发燃爆风险，命中立即阻断并联锁处理'],
      ['PTA-RULE-OXI-PRESS', '氧化反应压力安全边界', 'safety_boundary', 'metric', 'pta_oxi_pressure', 'pta_oxi_pressure < 1.0 OR pta_oxi_pressure > 2.0', 1.0, 2.0, 'high', 'block', '氧化反应器压力须维持液相与供氧，越出设计安全边界影响反应与设备承压安全，须阻断并人工复核'],
      ['PTA-RULE-HYD-PRESS', '加氢精制压力安全边界', 'safety_boundary', 'metric', 'pta_hyd_pressure', 'pta_hyd_pressure < 5 OR pta_hyd_pressure > 9', 5, 9, 'high', 'block', '加氢精制高压系统压力关联氢分压与设备承压安全，越出设计安全边界须阻断并人工复核'],
      ['PTA-RULE-OXI-TEMP', '氧化反应温度边界', 'parameter_limit', 'metric', 'pta_oxi_temp', 'pta_oxi_temp < 180 OR pta_oxi_temp > 210', 180, 210, 'high', 'warn', '氧化温度过高加剧醋酸燃烧损失，过低则 4-CBA 杂质升高'],
      ['PTA-RULE-RESIDENCE', '氧化反应停留时间限值', 'parameter_limit', 'metric', 'pta_residence_time', 'pta_residence_time < 30 OR pta_residence_time > 90', 30, 90, 'medium', 'warn', '氧化停留时间过短转化不充分（4-CBA 升高）、过长加剧醋酸燃烧损失，偏离窗口提示复核'],
      ['PTA-RULE-SOLVENT-RATIO', '醋酸溶剂比限值', 'parameter_limit', 'metric', 'pta_solvent_ratio', 'pta_solvent_ratio < 2 OR pta_solvent_ratio > 5', 2, 5, 'medium', 'warn', '醋酸溶剂比过低浆料黏稠传质差、过高增加溶剂回收与燃烧损失，偏离窗口提示复核'],
      ['PTA-RULE-CO-MN', 'Co/Mn 催化剂摩尔比限值', 'parameter_limit', 'metric', 'pta_catalyst_co_mn', 'pta_catalyst_co_mn < 0.3 OR pta_catalyst_co_mn > 0.6', 0.3, 0.6, 'low', 'notify', '钴锰催化剂摩尔比影响氧化选择性与 4-CBA 生成，偏离窗口提示复核催化剂配比'],
      ['PTA-RULE-HBR', 'HBr/Co 比限值', 'parameter_limit', 'metric', 'pta_hbr_ratio', 'pta_hbr_ratio < 1 OR pta_hbr_ratio > 3', 1, 3, 'medium', 'notify', '溴化氢助催化剂比过低引发不足、过高加剧设备溴腐蚀，偏离窗口提示复核注溴与材质监控'],
      ['PTA-RULE-4CBA', '4-CBA 杂质上限约束', 'parameter_limit', 'metric', 'pta_prod_4cba', 'pta_prod_4cba > 25', null, 25, 'high', 'warn', '4-CBA 杂质超标影响聚酯聚合，须加强加氢精制'],
      ['PTA-RULE-HYD-TEMP', '加氢精制温度约束', 'parameter_limit', 'metric', 'pta_hyd_temp', 'pta_hyd_temp < 260 OR pta_hyd_temp > 290', 260, 290, 'high', 'warn', '加氢温度过高导致过还原、色值升高，过低 4-CBA 去除不充分'],
      ['PTA-RULE-PURITY', 'PTA 纯度下限约束', 'parameter_limit', 'metric', 'pta_prod_purity', 'pta_prod_purity < 99.95', 99.95, null, 'high', 'warn', '聚酯级 PTA 纯度须 ≥99.95%，低于此值影响下游聚酯聚合，提示复核精制深度'],
      ['PTA-RULE-B-VALUE', 'PTA b* 色值上限约束', 'parameter_limit', 'metric', 'pta_prod_b_value', 'pta_prod_b_value > 2', null, 2, 'medium', 'notify', 'PTA 色值 b* 偏高（偏黄）影响聚酯外观，提示复核加氢精制深度与金属离子控制'],
      ['PTA-RULE-HAC-LOSS', '醋酸燃烧损失上限约束', 'parameter_limit', 'metric', 'pta_prod_hac_loss', 'pta_prod_hac_loss > 50', null, 50, 'low', 'notify', '醋酸燃烧损失过高直接抬升单耗与成本，提示复核氧化温度与停留时间'],
      ['PTA-RULE-PX-PURITY', 'PX 纯度下限约束', 'raw_material_constraint', 'metric', 'pta_rm_px_purity', 'pta_rm_px_purity < 99', 99, null, 'medium', 'notify', '对二甲苯原料纯度偏低带入杂质、增加 4-CBA 与副产，须关注上游芳烃分离质量'],
      ['PTA-RULE-PX-ETH', 'PX 中乙苯杂质上限约束', 'raw_material_constraint', 'metric', 'pta_rm_px_eth_content', 'pta_rm_px_eth_content > 0.5', null, 0.5, 'low', 'notify', 'PX 中乙苯杂质氧化生成苯甲酸等副产，影响产品质量，须关注上游 PX 规格'],
      ['PTA-RULE-OXI-LOAD', '液相氧化工段处理负荷约束', 'equipment_load', 'stage', 'PTA-OXI-REACT', '氧化工段 PX 进料负荷不超过设计能力上限', null, 110, 'medium', 'warn', '液相氧化工段（PTA-OXI-REACT）超载将缩短停留时间、升高 4-CBA 并加大尾气氧含量控制难度'],
    ]),
    cycle_types: [ { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 } ],
    prompt_domain_block: '【行业领域背景】本装置为 PTA 氧化生产线（对二甲苯 PX + 空气 + 醋酸溶剂 → 液相氧化反应器（钴锰溴催化）→ 结晶过滤干燥 → 加氢精制脱 4-CBA）。核心是氧化温度、压力、尾气氧含量（爆炸安全）对转化率与 4-CBA 杂质的影响；产品为聚酯级精对苯二甲酸。请结合 PX 液相氧化机理与尾气氧含量安全控制给出分析与建议。',
    graph_nodes: nd('pta', [
      ['pta-f01', 'source', 'PX 进料口', 80, 180, 't/h', 'F-01', 'PTA-OXI', 'PTA-OXI-REACT', null],
      ['pta-f02', 'source', '压缩空气入口', 80, 360, 'Nm³/h', 'F-02', 'PTA-OXI', 'PTA-OXI-REACT', null],
      ['pta-f03', 'source', '醋酸/催化剂入口', 80, 480, 't/h', 'F-03', 'PTA-OXI', 'PTA-OXI-REACT', null],
      ['pta-r101', 'reactor', '氧化反应器', 320, 260, '℃', 'R-101', 'PTA-OXI', 'PTA-OXI-REACT', 'oxidation_reactor'],
      ['pta-v101', 'tank', '结晶器', 540, 200, '℃', 'V-101', 'PTA-CRYS', 'PTA-CRYS-SEP', 'drum_vessel'],
      ['pta-v102', 'unit', '旋转过滤机', 740, 200, '', 'V-102', 'PTA-CRYS', 'PTA-CRYS-SEP', 'rotary_filter'],
      ['pta-d101', 'unit', '干燥机', 740, 380, '', 'D-101', 'PTA-CRYS', 'PTA-CRYS-SEP', null],
      ['pta-r102', 'reactor', '加氢精制反应器', 940, 200, '℃', 'R-102', 'PTA-PURE', 'PTA-PURE-HYD', null],
      ['pta-v103', 'unit', '精制结晶过滤', 1120, 200, '', 'V-103', 'PTA-PURE', 'PTA-PURE-HYD', 'rotary_filter'],
      ['pta-s01', 'sink', 'PTA 成品出口', 1320, 200, 't/h', 'S-01', 'PTA-PURE', 'PTA-PURE-HYD', null],
      ['pta-s02', 'sink', '尾气排放口', 320, 80, 'Nm³/h', 'S-02', 'PTA-OXI', 'PTA-OXI-REACT', null],
    ]),
    graph_edges: ed([
      ['ptae-f01-r101', 'pta-f01', 'pta-r101', 'material', '对二甲苯'],
      ['ptae-f02-r101', 'pta-f02', 'pta-r101', 'material', '压缩空气'],
      ['ptae-f03-r101', 'pta-f03', 'pta-r101', 'material', '醋酸+催化剂'],
      ['ptae-r101-s02', 'pta-r101', 'pta-s02', 'material', '反应尾气'],
      ['ptae-r101-v101', 'pta-r101', 'pta-v101', 'material', '氧化浆料'],
      ['ptae-v101-v102', 'pta-v101', 'pta-v102', 'material', 'CTA 结晶浆'],
      ['ptae-v102-d101', 'pta-v102', 'pta-d101', 'material', 'CTA 滤饼'],
      ['ptae-d101-r102', 'pta-d101', 'pta-r102', 'material', '干燥 CTA'],
      ['ptae-r102-v103', 'pta-r102', 'pta-v103', 'material', '精制 PTA 浆料'],
      ['ptae-v103-s01', 'pta-v103', 'pta-s01', 'material', 'PTA 成品'],
    ]),
    node_metrics: nm([
      ['pta-f01', 'pta_rm_px_purity', 1, 1], ['pta-f01', 'pta_rm_px_eth_content', 2, 1],
      ['pta-f02', 'pta_rm_air_flow', 1, 1],
      ['pta-f03', 'pta_rm_hac_purity', 1, 1], ['pta-f03', 'pta_catalyst_co_mn', 2, 1], ['pta-f03', 'pta_hbr_ratio', 3, 1],
      ['pta-r101', 'pta_oxi_temp', 1, 1], ['pta-r101', 'pta_oxi_pressure', 2, 1], ['pta-r101', 'pta_residence_time', 3, 1], ['pta-r101', 'pta_solvent_ratio', 4, 1], ['pta-r101', 'pta_px_conversion', 5, 1],
      ['pta-s02', 'pta_o2_content', 1, 1],
      ['pta-v101', 'pta_crystal_temp', 1, 1], ['pta-v101', 'pta_prod_cta_yield', 2, 1],
      ['pta-r102', 'pta_hyd_temp', 1, 1], ['pta-r102', 'pta_hyd_pressure', 2, 1],
      ['pta-s01', 'pta_prod_4cba', 1, 1], ['pta-s01', 'pta_prod_purity', 2, 1], ['pta-s01', 'pta_prod_b_value', 3, 1],
      ['pta-d101', 'pta_prod_hac_loss', 1, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 11：锂电三元前驱体共沉淀 Li-Battery Precursor（前缀 lbp_）
// ════════════════════════════════════════════════════════════════════════════
const LBP_DICT = fd([
  ['lbp_coprecip_temp', '共沉淀反应温度', '℃', 'process', 'temperature', 'high', 45, 60, '共沉淀反应釜温度，影响前驱体形貌与粒度分布'],
  ['lbp_coprecip_ph', '共沉淀 pH', '', 'process', null, 'critical', 10.5, 12.0, '反应 pH 值，决定氢氧化物沉淀选择性与球形度'],
  ['lbp_stir_speed', '搅拌转速', 'rpm', 'process', null, 'high', 400, 1200, '反应釜搅拌转速，影响成核与生长的竞争平衡'],
  ['lbp_ammonia_conc', '氨水络合浓度', 'mol/L', 'process', 'concentration', 'high', 0.3, 1.0, '络合剂氨水浓度，调控颗粒生长速率与球形度'],
  ['lbp_residence_time', '反应停留时间', 'h', 'process', null, 'medium', 8, 24, '浆料在反应釜内平均停留时间，影响粒度'],
  ['lbp_wash_water_temp', '洗涤水温度', '℃', 'process', 'temperature', 'low', 50, 80, '洗涤水温度，影响残余碱/硫酸根去除效率'],
  ['lbp_calcination_temp', '煅烧温度', '℃', 'process', 'temperature', 'high', 400, 550, '干燥后煅烧温度（若需要），去除结晶水'],
  ['lbp_feed_flow_ratio', '进料金属盐流量比', '', 'process', null, 'high', 0.95, 1.05, 'Ni:Co:Mn 金属盐溶液摩尔流量配比精度（相对设定值）'],
  ['lbp_rm_nimn_conc', '镍锰钴混合盐浓度', 'mol/L', 'raw_material', 'concentration', 'high', 1.5, 2.5, '镍锰钴硫酸盐混合溶液总金属离子浓度'],
  ['lbp_rm_naoh_conc', '氢氧化钠浓度', 'mol/L', 'raw_material', 'concentration', 'medium', 4, 10, '沉淀剂 NaOH 浓度'],
  ['lbp_rm_nh3_conc', '氨水浓度', '%', 'raw_material', 'concentration', 'medium', 10, 28, '络合剂氨水质量浓度'],
  ['lbp_rm_salt_impurity', '金属盐杂质Ca+Mg', 'μg/g', 'raw_material', 'concentration', 'high', 0, 20, '原料中钙镁等杂质含量，影响电化学性能'],
  ['lbp_prod_d50', '前驱体中位粒径 D50', 'μm', 'product', null, 'high', 3, 15, '前驱体中位粒径，核心质量指标'],
  ['lbp_prod_tap_density', '前驱体振实密度', 'g/cm³', 'product', 'density', 'high', 1.6, 2.2, '振实密度，反映球形度与压实性'],
  ['lbp_prod_span', '粒度分布宽度 Span', '', 'product', null, 'medium', 0.8, 1.4, '(D90-D10)/D50，窄分布利于电池一致性'],
  ['lbp_prod_sulfate', '前驱体硫酸根残余', 'μg/g', 'product', 'concentration', 'medium', 0, 2000, '洗涤后 SO4²⁻ 残余，过高影响烧结与电化学'],
  ['lbp_prod_na_residual', '前驱体钠残留', 'μg/g', 'product', 'concentration', 'medium', 0, 500, '洗涤后 Na⁺ 残留，过高导致产气与容量损失'],
  ['lbp_prod_bet', '前驱体 BET 比表面积', 'm²/g', 'product', null, 'medium', 5, 30, 'BET 比表面积，影响后续固相锂化反应性'],
  ['lbp_prod_ni_ratio', '前驱体 Ni/(Ni+Co+Mn) 摩尔比', '', 'product', 'concentration', 'critical', 0.78, 0.82, '镍含量控制精度（以 NCM811 为例）'],
]);
const LBP_PACK = {
  manifest: { pack_id: 'builtin-li-precursor', pack_name: '锂电三元前驱体共沉淀标准装置（预制模板）', industry: 'li_battery_precursor', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'li_precursor' },
  payload: {
    equipment_classes: [
      { class_code: 'coprecip_reactor', class_name: '共沉淀反应釜', icon: '⚗️', sort_order: 100,
        attr_template: [
          { key: 'volume_l', label: '反应釜容积', unit: 'L', type: 'number', required: true },
          { key: 'impeller_type', label: '搅拌桨型式', unit: '', type: 'text', required: false },
          { key: 'jacket_heating', label: '夹套加热方式', unit: '', type: 'text', required: false },
        ],
        ports: ['salt_in', 'naoh_in', 'nh3_in', 'slurry_out', 'overflow'] },
      { class_code: 'aging_tank', class_name: '陈化罐', icon: '🪣', sort_order: 101,
        attr_template: [
          { key: 'volume_l', label: '容积', unit: 'L', type: 'number', required: true },
          { key: 'stir_rpm_range', label: '搅拌转速范围', unit: 'rpm', type: 'text', required: false },
        ],
        ports: ['slurry_in', 'slurry_out'] },
      { class_code: 'filter_press', class_name: '板框/离心过滤机', icon: '🔲', sort_order: 102,
        attr_template: [
          { key: 'filter_area_m2', label: '过滤面积', unit: 'm²', type: 'number', required: true },
          { key: 'filter_type', label: '过滤方式', unit: '', type: 'text', required: false },
        ],
        ports: ['slurry_in', 'filtrate_out', 'cake_out'] },
    ],
    area_defs: [
      { area_code: 'LBP-PREP', area_name: '配液区', area_segment: 1, sort_order: 1 },
      { area_code: 'LBP-RXN', area_name: '共沉淀反应区', area_segment: 2, sort_order: 2 },
      { area_code: 'LBP-WASH', area_name: '洗涤过滤干燥区', area_segment: 3, sort_order: 3 },
      { area_code: 'LBP-POST', area_name: '后处理区', area_segment: 4, sort_order: 4 },
    ],
    stage_defs: [
      { stage_code: 'LBP-PREP-MIX', stage_name: '金属盐配液', area_code: 'LBP-PREP', sort_order: 1 },
      { stage_code: 'LBP-RXN-COPRECIP', stage_name: '共沉淀反应', area_code: 'LBP-RXN', sort_order: 1 },
      { stage_code: 'LBP-RXN-AGING', stage_name: '陈化', area_code: 'LBP-RXN', sort_order: 2 },
      { stage_code: 'LBP-WASH-FILTER', stage_name: '洗涤过滤', area_code: 'LBP-WASH', sort_order: 1 },
      { stage_code: 'LBP-WASH-DRY', stage_name: '干燥', area_code: 'LBP-WASH', sort_order: 2 },
      { stage_code: 'LBP-POST-SCREEN', stage_name: '筛分分级', area_code: 'LBP-POST', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-LBP-SALT', graph_node_code: 'F-01', material_name: '镍钴锰混合硫酸盐溶液', material_category: '液体原料', default_unit: 'm³', description: '三元前驱体共沉淀金属盐原料（按 NCM 比例配制）', sort_order: 1,
        metrics: [
          { field_code: 'lbp_rm_nimn_conc', field_name: '总金属离子浓度', unit: 'mol/L', sort_order: 1 },
          { field_code: 'lbp_rm_salt_impurity', field_name: 'Ca+Mg 杂质', unit: 'μg/g', sort_order: 2 },
        ] },
      { material_code: 'RM-LBP-NAOH', graph_node_code: 'F-02', material_name: '氢氧化钠溶液', material_category: '液体原料', default_unit: 'm³', description: '沉淀剂', sort_order: 2,
        metrics: [ { field_code: 'lbp_rm_naoh_conc', field_name: 'NaOH 浓度', unit: 'mol/L', sort_order: 1 } ] },
      { material_code: 'RM-LBP-NH3', graph_node_code: 'F-03', material_name: '氨水', material_category: '液体原料', default_unit: 'm³', description: '络合剂', sort_order: 3,
        metrics: [ { field_code: 'lbp_rm_nh3_conc', field_name: '氨水浓度', unit: '%', sort_order: 1 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-LBP-PRECURSOR', graph_node_code: 'S-01', product_name: 'NCM 三元前驱体', product_type: 'product', default_unit: 'kg', description: '三元前驱体 Ni(OH)₂·Co(OH)₂·Mn(OH)₂ 成品', sort_order: 1,
        metrics: [
          { field_code: 'lbp_prod_d50', field_name: 'D50 中位粒径', unit: 'μm', sort_order: 1 },
          { field_code: 'lbp_prod_tap_density', field_name: '振实密度', unit: 'g/cm³', sort_order: 2 },
          { field_code: 'lbp_prod_ni_ratio', field_name: 'Ni 摩尔比', unit: '', sort_order: 3 },
        ] },
      { product_code: 'PROD-LBP-FILTRATE', graph_node_code: 'S-02', product_name: '母液/洗涤液', product_type: 'intermediate', default_unit: 'm³', description: '含钠硫酸盐的母液（回收或处理）', sort_order: 2,
        metrics: [
          { field_code: 'lbp_prod_sulfate', field_name: 'SO₄²⁻ 含量', unit: 'μg/g', sort_order: 1 },
          { field_code: 'lbp_prod_na_residual', field_name: 'Na⁺ 残留', unit: 'μg/g', sort_order: 2 },
        ] },
    ],
    field_dictionary: LBP_DICT,
    field_classification: clsFromDict(LBP_DICT, ['lbp_coprecip_ph', 'lbp_prod_ni_ratio']),
    industrial_limits: [
      { param_code: 'lbp_coprecip_temp', param_name: '共沉淀反应温度', min_value: 30, max_value: 75, unit: '℃' },
      { param_code: 'lbp_coprecip_ph', param_name: '共沉淀 pH', min_value: 9.0, max_value: 13.0, unit: '' },
      { param_code: 'lbp_stir_speed', param_name: '搅拌转速', min_value: 200, max_value: 1500, unit: 'rpm' },
      { param_code: 'lbp_ammonia_conc', param_name: '氨水络合浓度', min_value: 0.1, max_value: 1.5, unit: 'mol/L' },
      { param_code: 'lbp_calcination_temp', param_name: '煅烧温度', min_value: 300, max_value: 700, unit: '℃' },
      { param_code: 'lbp_prod_d50', param_name: '前驱体 D50', min_value: 1, max_value: 20, unit: 'μm' },
      { param_code: 'lbp_residence_time', param_name: '反应停留时间', min_value: 4, max_value: 48, unit: 'h' },
      { param_code: 'lbp_feed_flow_ratio', param_name: '进料金属盐流量比', min_value: 0.9, max_value: 1.1, unit: '' },
      { param_code: 'lbp_prod_tap_density', param_name: '前驱体振实密度', min_value: 1.0, max_value: 2.5, unit: 'g/cm³' },
      { param_code: 'lbp_prod_na_residual', param_name: '前驱体钠残留', min_value: 0, max_value: 2000, unit: 'μg/g' },
    ],
    constraint_rules: rules([
      ['LBP-RULE-PH', '共沉淀 pH 安全边界', 'safety_boundary', 'metric', 'lbp_coprecip_ph', 'lbp_coprecip_ph < 10.5 OR lbp_coprecip_ph > 12.0', 10.5, 12.0, 'high', 'block', 'pH 偏低导致金属离子沉淀不完全（Mn 优先溶解），偏高导致氢氧化物溶解（锰两性），越限阻断'],
      ['LBP-RULE-TEMP', '共沉淀温度安全边界', 'safety_boundary', 'metric', 'lbp_coprecip_temp', 'lbp_coprecip_temp < 45 OR lbp_coprecip_temp > 60', 45, 60, 'high', 'block', '温度过低成核过快致颗粒偏细/无球形，过高氨挥发严重/pH 失控，越限阻断'],
      ['LBP-RULE-FEED-RATIO', '金属盐流量配比精度安全约束', 'safety_boundary', 'metric', 'lbp_feed_flow_ratio', 'lbp_feed_flow_ratio < 0.95 OR lbp_feed_flow_ratio > 1.05', 0.95, 1.05, 'high', 'block', 'Ni:Co:Mn 金属盐流量配比偏差直接决定前驱体 Ni 摩尔比，偏离设定值将批量劣化正极电化学性能，越限阻断'],
      ['LBP-RULE-STIR-SPEED', '搅拌转速限值', 'parameter_limit', 'metric', 'lbp_stir_speed', 'lbp_stir_speed < 400 OR lbp_stir_speed > 1200', 400, 1200, 'medium', 'warn', '搅拌转速影响成核与生长竞争，过低球形度差/团聚、过高颗粒破碎，偏离窗口提示复核'],
      ['LBP-RULE-AMMONIA', '氨水络合浓度限值', 'parameter_limit', 'metric', 'lbp_ammonia_conc', 'lbp_ammonia_conc < 0.3 OR lbp_ammonia_conc > 1.0', 0.3, 1.0, 'medium', 'warn', '氨络合浓度调控颗粒生长速率与球形度，过低难成球、过高溶解损失金属，偏离窗口提示复核'],
      ['LBP-RULE-RESIDENCE', '反应停留时间限值', 'parameter_limit', 'metric', 'lbp_residence_time', 'lbp_residence_time < 8 OR lbp_residence_time > 24', 8, 24, 'low', 'notify', '浆料停留时间影响粒度长大，偏离窗口将使 D50/振实密度漂移，提示复核进料量与釜容'],
      ['LBP-RULE-CALCINATION', '煅烧温度限值', 'parameter_limit', 'metric', 'lbp_calcination_temp', 'lbp_calcination_temp < 400 OR lbp_calcination_temp > 550', 400, 550, 'medium', 'warn', '干燥后煅烧温度过低结晶水脱除不彻底、过高前驱体提前分解团聚，偏离窗口提示复核'],
      ['LBP-RULE-NI-RATIO', 'Ni 摩尔比精度约束', 'parameter_limit', 'metric', 'lbp_prod_ni_ratio', 'lbp_prod_ni_ratio < 0.78 OR lbp_prod_ni_ratio > 0.82', 0.78, 0.82, 'high', 'warn', 'NCM811 Ni 比偏离设计范围将影响电化学容量与循环稳定性'],
      ['LBP-RULE-D50', '前驱体粒径约束', 'parameter_limit', 'metric', 'lbp_prod_d50', 'lbp_prod_d50 < 3 OR lbp_prod_d50 > 15', 3, 15, 'medium', 'warn', 'D50 过小压实密度低，过大均匀性差，须在客户规格窗口内'],
      ['LBP-RULE-TAP-DENSITY', '前驱体振实密度下限约束', 'parameter_limit', 'metric', 'lbp_prod_tap_density', 'lbp_prod_tap_density < 1.6', 1.6, null, 'medium', 'warn', '振实密度偏低反映球形度/压实性差，影响正极极片压实与能量密度，提示复核球形控制'],
      ['LBP-RULE-SPAN', '粒度分布宽度上限约束', 'parameter_limit', 'metric', 'lbp_prod_span', 'lbp_prod_span > 1.4', null, 1.4, 'low', 'notify', '粒度分布 Span 偏大降低电池一致性，提示复核成核-生长控制与分级'],
      ['LBP-RULE-SULFATE', '硫酸根残余上限', 'parameter_limit', 'metric', 'lbp_prod_sulfate', 'lbp_prod_sulfate > 2000', null, 2000, 'medium', 'notify', '硫酸根残余过高影响后续固相烧结与电池性能'],
      ['LBP-RULE-NA-RESIDUAL', '钠残留上限约束', 'parameter_limit', 'metric', 'lbp_prod_na_residual', 'lbp_prod_na_residual > 500', null, 500, 'medium', 'notify', '钠残留过高导致后续锂化产气与容量损失，提示加强洗涤（提高洗涤水温/水量）'],
      ['LBP-RULE-IMPURITY', '原料杂质约束', 'raw_material_constraint', 'metric', 'lbp_rm_salt_impurity', 'lbp_rm_salt_impurity > 20', null, 20, 'high', 'warn', '原料 Ca+Mg 杂质超标将沉入产品，劣化电化学循环寿命'],
      ['LBP-RULE-NIMN-CONC', '混合金属盐浓度限值', 'raw_material_constraint', 'metric', 'lbp_rm_nimn_conc', 'lbp_rm_nimn_conc < 1.5 OR lbp_rm_nimn_conc > 2.5', 1.5, 2.5, 'low', 'notify', '镍钴锰混合盐总金属离子浓度偏离设计将影响成核过饱和度与产能，提示复核配液'],
      ['LBP-RULE-RXN-LOAD', '共沉淀反应工段处理负荷约束', 'equipment_load', 'stage', 'LBP-RXN-COPRECIP', '共沉淀反应釜进料负荷不超过设计能力上限', null, 110, 'medium', 'warn', '共沉淀反应工段（LBP-RXN-COPRECIP）超载将缩短停留时间、扰动 pH/氨平衡并劣化粒度控制'],
      ['LBP-RULE-WASH-LOAD', '洗涤过滤工段处理负荷约束', 'equipment_load', 'stage', 'LBP-WASH-FILTER', '洗涤过滤工段浆料负荷不超过设计能力上限', null, 110, 'low', 'notify', '洗涤过滤工段（LBP-WASH-FILTER）超载将降低洗涤充分性，导致硫酸根/钠残留升高'],
    ]),
    cycle_types: [
      { code: 'batch', label: '批次', applies_to_class: 'coprecip_reactor', sort_order: 1 },
      { code: 'campaign', label: '连续运行周期', applies_to_class: null, sort_order: 2 },
    ],
    prompt_domain_block:
      '【行业领域背景】本装置为锂电三元前驱体（NCM）共沉淀生产线（金属盐配液 → 连续共沉淀反应（NaOH沉淀+NH₃络合）→ 陈化 → 洗涤过滤 → 干燥/煅烧 → 筛分分级）。' +
      '核心是反应釜 pH、温度、氨水浓度、搅拌转速对前驱体球形度、粒度分布（D50/Span）和振实密度的影响；Ni/Co/Mn 摩尔比精度直接决定正极材料电化学性能。' +
      '主要产品为球形 Ni(OH)₂·Co(OH)₂·Mn(OH)₂ 前驱体（后续与 LiOH 固相烧结为 NCM 正极材料）。请结合共沉淀成核-生长竞争机理与氨络合调控给出分析与建议。',
    graph_nodes: nd('li_precursor', [
      ['lbp-f01', 'source',    '金属盐溶液配液槽',    80,  140, 'm³/h',  'F-01',  'LBP-PREP', 'LBP-PREP-MIX',      null],
      ['lbp-f02', 'source',    'NaOH 溶液入口',       80,  280, 'm³/h',  'F-02',  'LBP-RXN',  'LBP-RXN-COPRECIP',  null],
      ['lbp-f03', 'source',    '氨水入口',             80,  420, 'm³/h',  'F-03',  'LBP-RXN',  'LBP-RXN-COPRECIP',  null],
      ['lbp-r101','reactor',   '共沉淀反应釜',         340, 280, '',      'R-101', 'LBP-RXN',  'LBP-RXN-COPRECIP',  'coprecip_reactor'],
      ['lbp-v101','tank',      '陈化罐',               540, 280, 'h',     'V-101', 'LBP-RXN',  'LBP-RXN-AGING',     'aging_tank'],
      ['lbp-fp01','unit',      '洗涤过滤机',           740, 200, '',      'FP-01', 'LBP-WASH', 'LBP-WASH-FILTER',   'filter_press'],
      ['lbp-d101','furnace',   '干燥窑',               940, 200, '℃',     'D-101', 'LBP-WASH', 'LBP-WASH-DRY',      null],
      ['lbp-sc01','unit',      '气流分级机',           1140, 200, 'μm',    'SC-01', 'LBP-POST', 'LBP-POST-SCREEN',   null],
      ['lbp-sp01','sample',    '前驱体采样点',         1140, 380, null,    'SP-01', 'LBP-POST', 'LBP-POST-SCREEN',   null],
      ['lbp-s01', 'sink',      '前驱体成品出口',       1340, 200, 'kg/h',  'S-01',  'LBP-POST', 'LBP-POST-SCREEN',   null],
      ['lbp-s02', 'sink',      '母液出口',             740, 420, 'm³/h',  'S-02',  'LBP-WASH', 'LBP-WASH-FILTER',   null],
    ]),
    graph_edges: ed([
      ['lbpe-f01-r101', 'lbp-f01',  'lbp-r101', 'material', '金属盐溶液'],
      ['lbpe-f02-r101', 'lbp-f02',  'lbp-r101', 'material', 'NaOH 沉淀剂'],
      ['lbpe-f03-r101', 'lbp-f03',  'lbp-r101', 'material', '氨水络合剂'],
      ['lbpe-r101-v101','lbp-r101', 'lbp-v101', 'material', '反应浆料'],
      ['lbpe-v101-fp01','lbp-v101', 'lbp-fp01', 'material', '陈化浆料'],
      ['lbpe-fp01-d101','lbp-fp01', 'lbp-d101', 'material', '洗涤滤饼'],
      ['lbpe-fp01-s02', 'lbp-fp01', 'lbp-s02',  'material', '母液/洗涤液'],
      ['lbpe-d101-sc01','lbp-d101', 'lbp-sc01', 'material', '干燥物料'],
      ['lbpe-sc01-sp01','lbp-sc01', 'lbp-sp01', 'material', '前驱体采样'],
      ['lbpe-sp01-s01', 'lbp-sp01', 'lbp-s01',  'material', '前驱体成品'],
      ['lbpe-v101-r101','lbp-v101', 'lbp-r101', 'material', '溢流母液回用', 1],
    ]),
    node_metrics: nm([
      ['lbp-f01', 'lbp_rm_nimn_conc', 1, 1], ['lbp-f01', 'lbp_rm_salt_impurity', 2, 1],
      ['lbp-f02', 'lbp_rm_naoh_conc', 1, 1],
      ['lbp-f03', 'lbp_rm_nh3_conc', 1, 1],
      ['lbp-r101', 'lbp_coprecip_temp', 1, 1], ['lbp-r101', 'lbp_coprecip_ph', 2, 1], ['lbp-r101', 'lbp_stir_speed', 3, 1], ['lbp-r101', 'lbp_ammonia_conc', 4, 1], ['lbp-r101', 'lbp_feed_flow_ratio', 5, 1],
      ['lbp-v101', 'lbp_residence_time', 1, 1],
      ['lbp-fp01', 'lbp_wash_water_temp', 1, 1],
      ['lbp-d101', 'lbp_calcination_temp', 1, 1],
      ['lbp-sp01', 'lbp_prod_d50', 1, 1], ['lbp-sp01', 'lbp_prod_tap_density', 2, 1], ['lbp-sp01', 'lbp_prod_span', 3, 1], ['lbp-sp01', 'lbp_prod_bet', 4, 1],
      ['lbp-s01', 'lbp_prod_ni_ratio', 1, 1],
      ['lbp-s02', 'lbp_prod_sulfate', 1, 1], ['lbp-s02', 'lbp_prod_na_residual', 2, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 12：氯碱工艺 Chlor-Alkali（前缀 ca_）
// ════════════════════════════════════════════════════════════════════════════
const CA_DICT = fd([
  ['ca_cell_voltage', '电解槽电压', 'V', 'process', null, 'high', 3.0, 3.6, '离子膜电解槽单槽电压，影响能耗与产能'],
  ['ca_current_density', '电流密度', 'kA/m²', 'process', null, 'high', 4, 7, '电解槽电流密度，决定产量与能效'],
  ['ca_brine_conc', '进槽盐水浓度', 'g/L', 'process', 'concentration', 'high', 300, 315, '电解进料精盐水浓度'],
  ['ca_cell_temp', '电解槽温度', '℃', 'process', 'temperature', 'medium', 80, 90, '电解槽操作温度'],
  ['ca_anolyte_ph', '阳极液 pH', '', 'process', null, 'medium', 2, 4, '阳极液 pH，维持氯气纯度'],
  ['ca_catholyte_naoh', '阴极液 NaOH 浓度', '%', 'process', 'concentration', 'high', 30, 35, '阴极室出口碱液浓度'],
  ['ca_evap_naoh', '蒸发烧碱浓度', '%', 'process', 'concentration', 'high', 48, 50, '蒸发器出口液碱浓度（50%烧碱产品）'],
  ['ca_cl2_drying_moisture', '氯气含水', 'μg/g', 'process', 'concentration', 'medium', 0, 50, '干燥后氯气含水量'],
  ['ca_rm_nacl_purity', '精盐纯度', '%', 'raw_material', 'concentration', 'medium', 99, 99.9, '精制食盐纯度'],
  ['ca_rm_brine_ca_mg', '盐水 Ca+Mg', 'μg/g', 'raw_material', 'concentration', 'high', 0, 20, '盐水中钙镁总含量，超标损伤离子膜'],
  ['ca_rm_power_dc', '直流电耗', 'kWh/tNaOH', 'raw_material', null, 'medium', 2000, 2400, '吨碱直流电耗'],
  ['ca_prod_naoh_purity', '液碱纯度', '%', 'product', 'concentration', 'high', 30, 50, '液碱（32%或50%）产品纯度'],
  ['ca_prod_cl2_purity', '氯气纯度', '%', 'product', 'concentration', 'high', 97, 99.5, '氯气纯度'],
  ['ca_prod_h2_purity', '副产氢气纯度', '%', 'product', 'concentration', 'medium', 99, 99.9, '副产氢气纯度'],
  ['ca_prod_hcl_conc', '盐酸浓度', '%', 'product', 'concentration', 'medium', 30, 36, '合成盐酸浓度'],
]);
const CA_PACK = {
  manifest: { pack_id: 'builtin-chlor-alkali', pack_name: '氯碱工艺标准装置（预制模板）', industry: 'chlor_alkali', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'chlor_alkali' },
  payload: {
    equipment_classes: [
      { class_code: 'membrane_cell', class_name: '离子膜电解槽', icon: '⚡', sort_order: 110,
        attr_template: [
          { key: 'membrane_area_m2', label: '单元膜面积', unit: 'm²', type: 'number', required: true },
          { key: 'cell_count', label: '电解槽数', unit: '个', type: 'number', required: true },
          { key: 'membrane_vendor', label: '膜材质/供应商', unit: '', type: 'text', required: false },
        ],
        ports: ['brine_in', 'water_in', 'cl2_out', 'h2_out', 'naoh_out', 'depleted_brine_out'] },
      { class_code: 'evaporator', class_name: '蒸发器', icon: '♨️', sort_order: 111,
        attr_template: [
          { key: 'effect_count', label: '效数', unit: '效', type: 'number', required: true },
          { key: 'capacity_tph', label: '蒸发量', unit: 't/h', type: 'number', required: false },
        ],
        ports: ['feed', 'steam_in', 'concentrate_out', 'condensate_out'] },
      { class_code: 'cl2_compressor', class_name: '氯气压缩机', icon: '🌀', sort_order: 112,
        attr_template: [
          { key: 'discharge_pressure_mpa', label: '出口压力', unit: 'MPa', type: 'number', required: true },
        ],
        ports: ['suction', 'discharge'] },
    ],
    area_defs: [
      { area_code: 'CA-BRINE', area_name: '盐水精制区', area_segment: 1, sort_order: 1 },
      { area_code: 'CA-CELL', area_name: '电解区', area_segment: 2, sort_order: 2 },
      { area_code: 'CA-NAOH', area_name: '碱液蒸发区', area_segment: 3, sort_order: 3 },
      { area_code: 'CA-CL2', area_name: '氯气处理区', area_segment: 4, sort_order: 4 },
    ],
    stage_defs: [
      { stage_code: 'CA-BRINE-PURIFY', stage_name: '盐水精制', area_code: 'CA-BRINE', sort_order: 1 },
      { stage_code: 'CA-CELL-ELECTRO', stage_name: '离子膜电解', area_code: 'CA-CELL', sort_order: 1 },
      { stage_code: 'CA-NAOH-EVAP', stage_name: '碱液蒸发浓缩', area_code: 'CA-NAOH', sort_order: 1 },
      { stage_code: 'CA-CL2-DRY', stage_name: '氯气干燥压缩', area_code: 'CA-CL2', sort_order: 1 },
      { stage_code: 'CA-CL2-HCL', stage_name: '盐酸合成', area_code: 'CA-CL2', sort_order: 2 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-CA-SALT', graph_node_code: 'F-01', material_name: '精制食盐', material_category: '固体原料', default_unit: 't', description: '电解用精制 NaCl（卤水/矿盐）', sort_order: 1,
        metrics: [
          { field_code: 'ca_rm_nacl_purity', field_name: '纯度', unit: '%', sort_order: 1 },
          { field_code: 'ca_rm_brine_ca_mg', field_name: 'Ca+Mg', unit: 'μg/g', sort_order: 2 },
        ] },
      { material_code: 'RM-CA-POWER', graph_node_code: 'E-101', material_name: '直流电', material_category: '公用工程', default_unit: 'kWh', description: '电解直流电能', sort_order: 2,
        metrics: [ { field_code: 'ca_rm_power_dc', field_name: '直流电耗', unit: 'kWh/tNaOH', sort_order: 1 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-CA-NAOH', graph_node_code: 'S-01', product_name: '液碱（32%/50%）', product_type: 'product', default_unit: 't', description: '烧碱产品', sort_order: 1,
        metrics: [ { field_code: 'ca_prod_naoh_purity', field_name: '液碱浓度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-CA-CL2', graph_node_code: 'S-02', product_name: '液氯/氯气', product_type: 'product', default_unit: 't', description: '氯气产品', sort_order: 2,
        metrics: [ { field_code: 'ca_prod_cl2_purity', field_name: '氯气纯度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-CA-HCL', graph_node_code: 'S-03', product_name: '盐酸', product_type: 'product', default_unit: 't', description: '合成盐酸', sort_order: 3,
        metrics: [ { field_code: 'ca_prod_hcl_conc', field_name: '盐酸浓度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-CA-H2', graph_node_code: 'S-04', product_name: '副产氢气', product_type: 'product', default_unit: 'Nm³', description: '电解副产氢气', sort_order: 4,
        metrics: [ { field_code: 'ca_prod_h2_purity', field_name: '氢气纯度', unit: '%', sort_order: 1 } ] },
    ],
    field_dictionary: CA_DICT,
    field_classification: clsFromDict(CA_DICT),
    industrial_limits: [
      { param_code: 'ca_cell_voltage', param_name: '电解槽电压', min_value: 2.5, max_value: 4.5, unit: 'V' },
      { param_code: 'ca_current_density', param_name: '电流密度', min_value: 2, max_value: 8, unit: 'kA/m²' },
      { param_code: 'ca_brine_conc', param_name: '进槽盐水浓度', min_value: 280, max_value: 330, unit: 'g/L' },
      { param_code: 'ca_cell_temp', param_name: '电解槽温度', min_value: 70, max_value: 95, unit: '℃' },
      { param_code: 'ca_rm_brine_ca_mg', param_name: '盐水 Ca+Mg', min_value: 0, max_value: 50, unit: 'μg/g' },
      { param_code: 'ca_prod_cl2_purity', param_name: '氯气纯度', min_value: 90, max_value: 100, unit: '%' },
      { param_code: 'ca_anolyte_ph', param_name: '阳极液 pH', min_value: 1, max_value: 6, unit: '' },
      { param_code: 'ca_catholyte_naoh', param_name: '阴极液 NaOH 浓度', min_value: 28, max_value: 36, unit: '%' },
      { param_code: 'ca_evap_naoh', param_name: '蒸发烧碱浓度', min_value: 45, max_value: 52, unit: '%' },
      { param_code: 'ca_rm_power_dc', param_name: '直流电耗', min_value: 1800, max_value: 2600, unit: 'kWh/tNaOH' },
    ],
    constraint_rules: rules([
      ['CA-RULE-BRINE-CAMG', '盐水 Ca+Mg 离子膜保护约束', 'raw_material_constraint', 'metric', 'ca_rm_brine_ca_mg', 'ca_rm_brine_ca_mg > 20', null, 20, 'high', 'block', '盐水 Ca+Mg 超标将沉积在离子膜表面导致膜损伤（百万元级损失），命中阻断电解进料'],
      ['CA-RULE-CELL-VOLTAGE', '电解槽电压安全边界', 'safety_boundary', 'metric', 'ca_cell_voltage', 'ca_cell_voltage < 3.0 OR ca_cell_voltage > 3.6', 3.0, 3.6, 'high', 'block', '电压过高膜过热损伤/能耗飙升，过低产量不足/膜反扩散，越限阻断'],
      ['CA-RULE-CURRENT-DENSITY-SAFE', '电流密度安全边界', 'safety_boundary', 'metric', 'ca_current_density', 'ca_current_density < 4 OR ca_current_density > 7', 4, 7, 'high', 'block', '电流密度过高膜局部过热与机械损伤、过低产能严重不足且电流效率低，越出安全边界须阻断并复核'],
      ['CA-RULE-CATHOLYTE', '阴极液 NaOH 浓度约束', 'parameter_limit', 'metric', 'ca_catholyte_naoh', 'ca_catholyte_naoh < 30 OR ca_catholyte_naoh > 35', 30, 35, 'high', 'warn', '阴极液碱浓度偏离范围导致膜反扩散增加/碱质量下降'],
      ['CA-RULE-BRINE-CONC', '进槽盐水浓度限值', 'parameter_limit', 'metric', 'ca_brine_conc', 'ca_brine_conc < 300 OR ca_brine_conc > 315', 300, 315, 'medium', 'warn', '进槽盐水浓度偏低降低电流效率与产量、偏高析盐堵塞，偏离窗口提示复核盐水精制'],
      ['CA-RULE-CELL-TEMP', '电解槽温度限值', 'parameter_limit', 'metric', 'ca_cell_temp', 'ca_cell_temp < 80 OR ca_cell_temp > 90', 80, 90, 'medium', 'warn', '电解槽温度过高加速膜老化、过低槽电压升高能耗增加，偏离窗口提示复核温控'],
      ['CA-RULE-ANOLYTE-PH', '阳极液 pH 限值', 'parameter_limit', 'metric', 'ca_anolyte_ph', 'ca_anolyte_ph < 2 OR ca_anolyte_ph > 4', 2, 4, 'medium', 'warn', '阳极液 pH 偏离会降低氯气纯度（含氧上升）并影响膜性能，偏离窗口提示复核加酸'],
      ['CA-RULE-CL2-MOISTURE', '氯气含水约束', 'parameter_limit', 'metric', 'ca_cl2_drying_moisture', 'ca_cl2_drying_moisture > 50', null, 50, 'medium', 'warn', '氯气含水过高加剧下游设备（湿氯腐蚀极强）腐蚀，须确保干燥充分'],
      ['CA-RULE-CURRENT', '电流密度上限约束', 'parameter_limit', 'metric', 'ca_current_density', 'ca_current_density > 7', null, 7, 'medium', 'warn', '电流密度过高缩短膜寿命并增加单位能耗'],
      ['CA-RULE-EVAP-NAOH', '蒸发烧碱浓度限值', 'parameter_limit', 'metric', 'ca_evap_naoh', 'ca_evap_naoh < 48 OR ca_evap_naoh > 50', 48, 50, 'low', 'notify', '蒸发器出口 50% 烧碱浓度偏离影响产品规格与析碱风险，提示复核蒸发器效数与蒸汽'],
      ['CA-RULE-CL2-PURITY', '氯气纯度下限约束', 'parameter_limit', 'metric', 'ca_prod_cl2_purity', 'ca_prod_cl2_purity < 97', 97, null, 'high', 'warn', '氯气纯度偏低（含氧/氢上升）影响下游使用且氢氯混合存在爆炸风险，须复核阳极液 pH 与系统密封'],
      ['CA-RULE-H2-PURITY', '副产氢气纯度下限约束', 'parameter_limit', 'metric', 'ca_prod_h2_purity', 'ca_prod_h2_purity < 99', 99, null, 'medium', 'notify', '副产氢气纯度偏低提示阴极系统串气或含氧，影响氢气利用并关注安全，须复核系统'],
      ['CA-RULE-HCL-CONC', '合成盐酸浓度限值', 'parameter_limit', 'metric', 'ca_prod_hcl_conc', 'ca_prod_hcl_conc < 30 OR ca_prod_hcl_conc > 36', 30, 36, 'low', 'notify', '合成盐酸浓度偏离常规区间提示氯氢配比或吸收操作异常'],
      ['CA-RULE-NACL-PURITY', '精盐纯度下限约束', 'raw_material_constraint', 'metric', 'ca_rm_nacl_purity', 'ca_rm_nacl_purity < 99', 99, null, 'low', 'notify', '精制食盐纯度偏低带入杂质增加盐水精制负荷与膜污染风险，须关注原盐质量'],
      ['CA-RULE-POWER-DC', '吨碱直流电耗上限约束', 'parameter_limit', 'metric', 'ca_rm_power_dc', 'ca_rm_power_dc > 2400', null, 2400, 'medium', 'notify', '吨碱直流电耗偏高直接抬升成本（电费占氯碱成本主导），提示复核槽电压、电流效率与膜状态'],
      ['CA-RULE-CELL-LOAD', '离子膜电解工段负荷约束', 'equipment_load', 'stage', 'CA-CELL-ELECTRO', '电解工段电流负荷不超过设计能力上限', null, 110, 'medium', 'warn', '离子膜电解工段（CA-CELL-ELECTRO）超负荷将抬高电流密度、加速膜损伤与槽温上升'],
      ['CA-RULE-CELL-ENERGY', '电解区电耗约束', 'energy_constraint', 'area', 'CA-CELL', '电解区直流电耗不超过装置能耗定额上限', null, null, 'medium', 'notify', '电解区（CA-CELL）是氯碱装置主导电耗单元，电耗超定额提示能源管理人员关注电流效率与膜性能'],
    ]),
    cycle_types: [
      { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 },
      { code: 'membrane_change', label: '换膜', applies_to_class: 'membrane_cell', sort_order: 2 },
    ],
    prompt_domain_block:
      '【行业领域背景】本装置为离子膜法氯碱生产线（精制盐水 → 离子膜电解槽（阳极产 Cl₂/阴极产 NaOH+H₂）→ 氯气干燥压缩/液化 → 碱液蒸发浓缩 → 盐酸合成）。' +
      '核心是电解槽电压、电流密度、盐水纯度（Ca+Mg 保膜）与阴极液碱浓度对能耗与膜寿命的影响。' +
      '主要产品为液碱（32%/50%）、氯气/液氯、副产氢气、合成盐酸。请结合离子膜电解电化学原理与盐水精制要求给出分析与建议。',
    graph_nodes: nd('chlor_alkali', [
      ['ca-f01',  'source',          '原盐进料口',       80,  180, 't/h',   'F-01',   'CA-BRINE', 'CA-BRINE-PURIFY',  null],
      ['ca-t101', 'tower',           '盐水精制槽',       280, 180, 'g/L',   'T-101',  'CA-BRINE', 'CA-BRINE-PURIFY',  null],
      ['ca-e101', 'reactor',         '离子膜电解槽',     500, 180, 'V',     'E-101',  'CA-CELL',  'CA-CELL-ELECTRO',  'membrane_cell'],
      ['ca-c101', 'tower',           '氯气干燥塔',       720, 100, '',      'C-101',  'CA-CL2',   'CA-CL2-DRY',       null],
      ['ca-k101', 'unit',            '氯气压缩机',       920, 100, 'MPa',   'K-101',  'CA-CL2',   'CA-CL2-DRY',       'cl2_compressor'],
      ['ca-r101', 'reactor',         '盐酸合成炉',       920, 280, '℃',     'R-101',  'CA-CL2',   'CA-CL2-HCL',       null],
      ['ca-ev01', 'heat-exchanger',  '碱液蒸发器',       720, 360, '%',     'EV-01',  'CA-NAOH',  'CA-NAOH-EVAP',     'evaporator'],
      ['ca-s01',  'sink',            '液碱出口',         920, 360, 't/h',   'S-01',   'CA-NAOH',  'CA-NAOH-EVAP',     null],
      ['ca-s02',  'sink',            '氯气/液氯出口',    1120,100, 't/h',   'S-02',   'CA-CL2',   'CA-CL2-DRY',       null],
      ['ca-s03',  'sink',            '盐酸出口',         1120,280, 't/h',   'S-03',   'CA-CL2',   'CA-CL2-HCL',       null],
      ['ca-s04',  'sink',            '氢气出口',         500, 380, 'Nm³/h', 'S-04',   'CA-CELL',  'CA-CELL-ELECTRO',  null],
      ['ca-sp01', 'sample',          '淡盐水回用口',     280, 380, '',      'SP-01',  'CA-BRINE', 'CA-BRINE-PURIFY',  null],
    ]),
    graph_edges: ed([
      ['cae-f01-t101',  'ca-f01',  'ca-t101', 'material', '原盐'],
      ['cae-t101-e101', 'ca-t101', 'ca-e101', 'material', '精盐水'],
      ['cae-e101-c101', 'ca-e101', 'ca-c101', 'material', '湿氯气'],
      ['cae-e101-ev01', 'ca-e101', 'ca-ev01', 'material', '稀碱液（32%）'],
      ['cae-e101-s04',  'ca-e101', 'ca-s04',  'material', '副产氢气'],
      ['cae-e101-sp01', 'ca-e101', 'ca-sp01', 'material', '淡盐水'],
      ['cae-sp01-t101', 'ca-sp01', 'ca-t101', 'material', '淡盐水回用', 1],
      ['cae-c101-k101', 'ca-c101', 'ca-k101', 'material', '干燥氯气'],
      ['cae-k101-s02',  'ca-k101', 'ca-s02',  'material', '压缩氯气/液氯'],
      ['cae-k101-r101', 'ca-k101', 'ca-r101', 'material', '氯气→合成'],
      ['cae-s04-r101',  'ca-s04',  'ca-r101', 'material', '氢气→合成'],
      ['cae-r101-s03',  'ca-r101', 'ca-s03',  'material', '合成盐酸'],
      ['cae-ev01-s01',  'ca-ev01', 'ca-s01',  'material', '50%液碱'],
    ]),
    node_metrics: nm([
      ['ca-f01', 'ca_rm_nacl_purity', 1, 1],
      ['ca-t101', 'ca_brine_conc', 1, 1], ['ca-t101', 'ca_rm_brine_ca_mg', 2, 1],
      ['ca-e101', 'ca_cell_voltage', 1, 1], ['ca-e101', 'ca_current_density', 2, 1], ['ca-e101', 'ca_cell_temp', 3, 1], ['ca-e101', 'ca_anolyte_ph', 4, 1], ['ca-e101', 'ca_catholyte_naoh', 5, 1],
      ['ca-c101', 'ca_cl2_drying_moisture', 1, 1],
      ['ca-ev01', 'ca_evap_naoh', 1, 1], ['ca-ev01', 'ca_rm_power_dc', 2, 1],
      ['ca-s01', 'ca_prod_naoh_purity', 1, 1],
      ['ca-s02', 'ca_prod_cl2_purity', 1, 1],
      ['ca-s03', 'ca_prod_hcl_conc', 1, 1],
      ['ca-s04', 'ca_prod_h2_purity', 1, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 13：高分子聚合牌号切换 PE/PP Polyolefin（前缀 poly_）
// ════════════════════════════════════════════════════════════════════════════
const POLY_DICT = fd([
  ['poly_reactor_temp', '聚合反应温度', '℃', 'process', 'temperature', 'high', 70, 110, '环管/气相反应器温度，影响分子量分布'],
  ['poly_reactor_pressure', '聚合反应压力', 'MPa', 'process', 'pressure', 'high', 2.5, 4.5, '反应系统压力，维持液相/气相条件'],
  ['poly_h2_c2_ratio', '氢气/乙烯比', '', 'process', null, 'critical', 0.001, 0.05, '氢调剂比，精密控制熔融指数（MI）'],
  ['poly_ethylene_conc', '乙烯浓度', 'mol%', 'process', 'concentration', 'high', 30, 60, '反应器内乙烯单体浓度'],
  ['poly_comonomer_ratio', '共单体比', '', 'process', null, 'medium', 0, 0.15, '共单体(1-丁烯/1-己烯)与乙烯比，调密度'],
  ['poly_catalyst_activity', '催化剂活性', 'gPE/gCat', 'process', null, 'medium', 5000, 30000, '催化剂单位产率，反映催化剂性能'],
  ['poly_residence_time', '反应停留时间', 'h', 'process', null, 'medium', 1, 3, '反应器平均停留时间'],
  ['poly_degassing_temp', '脱气温度', '℃', 'process', 'temperature', 'low', 80, 110, '粉料脱气仓温度，去除残余单体'],
  ['poly_rm_ethylene_purity', '乙烯纯度', '%', 'raw_material', 'concentration', 'high', 99.9, 99.99, '聚合级乙烯纯度'],
  ['poly_rm_catalyst_type', '催化剂牌号(Ziegler-Natta/Cr/metallocene)', '', 'raw_material', null, 'high', 0, 0, '催化剂类型编码'],
  ['poly_rm_comonomer_purity', '共单体纯度', '%', 'raw_material', 'concentration', 'medium', 99, 99.9, '1-丁烯/1-己烯纯度'],
  ['poly_prod_mi', '熔融指数 MI', 'g/10min', 'product', null, 'critical', 0.01, 50, '熔融指数（190℃/2.16kg），核心产品指标'],
  ['poly_prod_density', '产品密度', 'g/cm³', 'product', 'density', 'high', 0.918, 0.965, '聚乙烯密度，区分 LLDPE/HDPE'],
  ['poly_prod_ash', '灰分', 'μg/g', 'product', 'concentration', 'medium', 0, 200, '聚烯烃灰分（催化剂残余）'],
  ['poly_prod_yellowness', '黄度指数', '', 'product', null, 'medium', -5, 5, '产品色泽/黄度指数'],
]);
const POLY_PACK = {
  manifest: { pack_id: 'builtin-polyolefin', pack_name: '高分子聚合牌号切换 PE/PP 标准装置（预制模板）', industry: 'polyolefin_grade', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'polyolefin' },
  payload: {
    equipment_classes: [
      { class_code: 'loop_reactor', class_name: '环管反应器', icon: '🔄', sort_order: 120,
        attr_template: [
          { key: 'volume_m3', label: '反应器容积', unit: 'm³', type: 'number', required: true },
          { key: 'loop_diameter_m', label: '环管直径', unit: 'm', type: 'number', required: false },
          { key: 'pump_capacity', label: '循环泵能力', unit: 'm³/h', type: 'number', required: false },
        ],
        ports: ['monomer_in', 'catalyst_in', 'h2_in', 'slurry_out'] },
      { class_code: 'fluidized_bed_reactor', class_name: '气相流化床反应器', icon: '🌬️', sort_order: 121,
        attr_template: [
          { key: 'bed_diameter_m', label: '床径', unit: 'm', type: 'number', required: true },
          { key: 'bed_height_m', label: '床高', unit: 'm', type: 'number', required: false },
        ],
        ports: ['gas_in', 'catalyst_in', 'powder_out', 'gas_recycle'] },
    ],
    area_defs: [
      { area_code: 'POLY-CAT', area_name: '催化剂配制区', area_segment: 1, sort_order: 1 },
      { area_code: 'POLY-RXN', area_name: '聚合反应区', area_segment: 2, sort_order: 2 },
      { area_code: 'POLY-POST', area_name: '后处理造粒区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'POLY-CAT-PREP', stage_name: '催化剂配制', area_code: 'POLY-CAT', sort_order: 1 },
      { stage_code: 'POLY-RXN-LOOP', stage_name: '环管/气相聚合', area_code: 'POLY-RXN', sort_order: 1 },
      { stage_code: 'POLY-RXN-DEGAS', stage_name: '脱气', area_code: 'POLY-RXN', sort_order: 2 },
      { stage_code: 'POLY-POST-PELLET', stage_name: '挤出造粒', area_code: 'POLY-POST', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-POLY-C2', graph_node_code: 'F-01', material_name: '聚合级乙烯', material_category: '气体原料', default_unit: 't', description: '聚合单体乙烯', sort_order: 1,
        metrics: [ { field_code: 'poly_rm_ethylene_purity', field_name: '乙烯纯度', unit: '%', sort_order: 1 } ] },
      { material_code: 'RM-POLY-COMON', graph_node_code: 'F-02', material_name: '共单体(1-丁烯/1-己烯)', material_category: '液体原料', default_unit: 't', description: '密度调节共聚单体', sort_order: 2,
        metrics: [ { field_code: 'poly_rm_comonomer_purity', field_name: '共单体纯度', unit: '%', sort_order: 1 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-POLY-PE', graph_node_code: 'S-01', product_name: '聚乙烯粒料', product_type: 'product', default_unit: 't', description: 'LLDPE/HDPE 粒料产品', sort_order: 1,
        metrics: [
          { field_code: 'poly_prod_mi', field_name: '熔融指数', unit: 'g/10min', sort_order: 1 },
          { field_code: 'poly_prod_density', field_name: '密度', unit: 'g/cm³', sort_order: 2 },
          { field_code: 'poly_prod_ash', field_name: '灰分', unit: 'μg/g', sort_order: 3 },
        ] },
    ],
    field_dictionary: POLY_DICT,
    field_classification: clsFromDict(POLY_DICT, ['poly_h2_c2_ratio', 'poly_prod_mi']),
    industrial_limits: [
      { param_code: 'poly_reactor_temp', param_name: '聚合反应温度', min_value: 50, max_value: 130, unit: '℃' },
      { param_code: 'poly_reactor_pressure', param_name: '聚合反应压力', min_value: 1.5, max_value: 5.0, unit: 'MPa' },
      { param_code: 'poly_h2_c2_ratio', param_name: '氢气/乙烯比', min_value: 0, max_value: 0.1, unit: '' },
      { param_code: 'poly_prod_mi', param_name: '熔融指数', min_value: 0.001, max_value: 100, unit: 'g/10min' },
      { param_code: 'poly_prod_density', param_name: '产品密度', min_value: 0.910, max_value: 0.970, unit: 'g/cm³' },
      { param_code: 'poly_catalyst_activity', param_name: '催化剂活性', min_value: 2000, max_value: 50000, unit: 'gPE/gCat' },
      { param_code: 'poly_ethylene_conc', param_name: '乙烯浓度', min_value: 20, max_value: 70, unit: 'mol%' },
      { param_code: 'poly_comonomer_ratio', param_name: '共单体比', min_value: 0, max_value: 0.2, unit: '' },
      { param_code: 'poly_residence_time', param_name: '反应停留时间', min_value: 0.5, max_value: 5, unit: 'h' },
      { param_code: 'poly_degassing_temp', param_name: '脱气温度', min_value: 60, max_value: 120, unit: '℃' },
    ],
    constraint_rules: rules([
      ['POLY-RULE-TEMP', '聚合反应温度安全边界', 'safety_boundary', 'metric', 'poly_reactor_temp', 'poly_reactor_temp < 70 OR poly_reactor_temp > 110', 70, 110, 'high', 'block', '温度过高引发热失控/聚合物结块/黏壁，过低催化剂活性不足，越限阻断'],
      ['POLY-RULE-PRESSURE', '聚合反应压力安全边界', 'safety_boundary', 'metric', 'poly_reactor_pressure', 'poly_reactor_pressure < 2.5 OR poly_reactor_pressure > 4.5', 2.5, 4.5, 'high', 'block', '聚合反应系统压力维持液相/气相条件与设备承压安全，越出设计安全边界须阻断并人工复核'],
      ['POLY-RULE-H2-C2', '氢烯比牌号窗口约束', 'parameter_limit', 'metric', 'poly_h2_c2_ratio', 'poly_h2_c2_ratio > 0.05', null, 0.05, 'high', 'warn', '氢烯比过高 MI 飙升偏离牌号规格，须精密控制'],
      ['POLY-RULE-ETHYLENE-CONC', '乙烯浓度限值', 'parameter_limit', 'metric', 'poly_ethylene_conc', 'poly_ethylene_conc < 30 OR poly_ethylene_conc > 60', 30, 60, 'medium', 'warn', '反应器内乙烯单体浓度影响聚合速率与分子量，偏离窗口提示复核进料与循环'],
      ['POLY-RULE-COMONOMER-RATIO', '共单体比限值', 'parameter_limit', 'metric', 'poly_comonomer_ratio', 'poly_comonomer_ratio > 0.15', null, 0.15, 'low', 'notify', '共单体(1-丁烯/1-己烯)比调控产品密度，偏离目标将使密度漂移，提示按牌号复核配比'],
      ['POLY-RULE-CAT-ACTIVITY', '催化剂活性下限约束', 'parameter_limit', 'metric', 'poly_catalyst_activity', 'poly_catalyst_activity < 5000', 5000, null, 'medium', 'notify', '催化剂单位产率偏低意味催化剂中毒/失活或工况不当，抬升催化剂单耗与灰分'],
      ['POLY-RULE-RESIDENCE', '反应停留时间限值', 'parameter_limit', 'metric', 'poly_residence_time', 'poly_residence_time < 1 OR poly_residence_time > 3', 1, 3, 'low', 'notify', '反应停留时间偏离影响转化率与分子量分布，提示复核进料量与反应器藏量'],
      ['POLY-RULE-DEGAS-TEMP', '脱气温度限值', 'parameter_limit', 'metric', 'poly_degassing_temp', 'poly_degassing_temp < 80 OR poly_degassing_temp > 110', 80, 110, 'medium', 'warn', '脱气仓温度过低残余单体脱除不彻底（VOC/安全），过高粉料黏结，须维持在工艺窗口'],
      ['POLY-RULE-MI', '熔融指数牌号约束', 'parameter_limit', 'metric', 'poly_prod_mi', 'poly_prod_mi < 0.01 OR poly_prod_mi > 50', 0.01, 50, 'high', 'warn', 'MI 偏离牌号窗口意味产品降等/废料'],
      ['POLY-RULE-DENSITY', '产品密度约束', 'parameter_limit', 'metric', 'poly_prod_density', 'poly_prod_density < 0.918 OR poly_prod_density > 0.965', 0.918, 0.965, 'medium', 'warn', '密度偏离目标牌号窗口，须调节共单体比'],
      ['POLY-RULE-ASH', '产品灰分上限约束', 'parameter_limit', 'metric', 'poly_prod_ash', 'poly_prod_ash > 200', null, 200, 'medium', 'notify', '聚烯烃灰分（催化剂残余）过高影响产品电气/光学性能，提示复核催化剂活性与单耗'],
      ['POLY-RULE-YELLOWNESS', '产品黄度指数约束', 'parameter_limit', 'metric', 'poly_prod_yellowness', 'poly_prod_yellowness < -5 OR poly_prod_yellowness > 5', -5, 5, 'low', 'notify', '产品黄度指数偏离区间影响外观，提示复核添加剂体系与挤出热历史'],
      ['POLY-RULE-ETHYLENE', '乙烯纯度约束', 'raw_material_constraint', 'metric', 'poly_rm_ethylene_purity', 'poly_rm_ethylene_purity < 99.9', 99.9, null, 'high', 'warn', '乙烯杂质（CO/O2/硫）会毒化催化剂、降低活性与产品质量，须确保聚合级纯度'],
      ['POLY-RULE-COMONOMER-PURITY', '共单体纯度下限约束', 'raw_material_constraint', 'metric', 'poly_rm_comonomer_purity', 'poly_rm_comonomer_purity < 99', 99, null, 'low', 'notify', '共单体纯度偏低带入杂质影响催化剂与密度控制，须关注共单体精制'],
      ['POLY-RULE-RXN-LOAD', '聚合反应工段处理负荷约束', 'equipment_load', 'stage', 'POLY-RXN-LOOP', '聚合反应工段单体进料负荷不超过设计能力上限', null, 110, 'medium', 'warn', '聚合反应工段（POLY-RXN-LOOP）超载将抬高撤热难度与黏壁/结块风险，缩短停留并扰动牌号控制'],
      ['POLY-RULE-FORBIDDEN-H2-STEP', '禁止氢烯比单次大幅调整', 'forbidden_adjustment', 'metric', 'poly_h2_c2_ratio', '禁止在非牌号切换流程下单次调整氢气/乙烯比超过 ±0.005', -0.005, 0.005, 'high', 'block', '氢烯比精密控制熔融指数，单次大幅阶跃将使整批 MI 失控、产生大量降等料，须走牌号切换流程'],
    ]),
    cycle_types: [
      { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 },
      { code: 'grade_change', label: '牌号切换', applies_to_class: null, sort_order: 2 },
    ],
    prompt_domain_block:
      '【行业领域背景】本装置为聚烯烃（PE/PP）牌号切换生产线（催化剂配制 → 环管/气相流化床聚合反应 → 脱气脱单体 → 挤出造粒）。' +
      '核心是反应温度、氢烯比（H₂/C₂ 控 MI）、共单体比（控密度）对产品牌号规格的精密控制，以及牌号切换期间的过渡料最小化。' +
      '主要产品为各牌号 LLDPE/HDPE 粒料。请结合 Ziegler-Natta/茂金属催化聚合机理与牌号切换策略给出分析与建议。',
    graph_nodes: nd('polyolefin', [
      ['poly-f01', 'source',    '乙烯进料口',       80,  180, 't/h',   'F-01',  'POLY-RXN',  'POLY-RXN-LOOP',    null],
      ['poly-f02', 'source',    '共单体进料口',      80,  340, 't/h',   'F-02',  'POLY-RXN',  'POLY-RXN-LOOP',    null],
      ['poly-f03', 'source',    '催化剂入口',        80,  500, 'kg/h',  'F-03',  'POLY-CAT',  'POLY-CAT-PREP',    null],
      ['poly-r101','reactor',   '环管反应器',        340, 260, '℃',     'R-101', 'POLY-RXN',  'POLY-RXN-LOOP',    'loop_reactor'],
      ['poly-r102','reactor',   '气相流化床反应器',   560, 260, '℃',     'R-102', 'POLY-RXN',  'POLY-RXN-LOOP',    'fluidized_bed_reactor'],
      ['poly-v101','tank',      '脱气仓',            760, 260, '℃',     'V-101', 'POLY-RXN',  'POLY-RXN-DEGAS',   'drum_vessel'],
      ['poly-ex01','unit',      '挤出造粒机',        960, 260, '',       'EX-01', 'POLY-POST', 'POLY-POST-PELLET', null],
      ['poly-sp01','sample',    '粒料采样点',        960, 440, null,     'SP-01', 'POLY-POST', 'POLY-POST-PELLET', null],
      ['poly-s01', 'sink',      '粒料成品出口',      1160,260, 't/h',   'S-01',  'POLY-POST', 'POLY-POST-PELLET', null],
      ['poly-s02', 'sink',      '回收单体出口',      760, 440, '',       'S-02',  'POLY-RXN',  'POLY-RXN-DEGAS',   null],
    ]),
    graph_edges: ed([
      ['polye-f01-r101', 'poly-f01',  'poly-r101', 'material', '乙烯'],
      ['polye-f02-r101', 'poly-f02',  'poly-r101', 'material', '共单体'],
      ['polye-f03-r101', 'poly-f03',  'poly-r101', 'material', '催化剂'],
      ['polye-r101-r102','poly-r101', 'poly-r102', 'material', '淤浆/粉料'],
      ['polye-r102-v101','poly-r102', 'poly-v101', 'material', '聚合粉料'],
      ['polye-v101-ex01','poly-v101', 'poly-ex01', 'material', '脱气粉料'],
      ['polye-v101-s02', 'poly-v101', 'poly-s02',  'material', '回收单体'],
      ['polye-s02-r101', 'poly-s02',  'poly-r101', 'material', '回收乙烯', 1],
      ['polye-ex01-sp01','poly-ex01', 'poly-sp01', 'material', '粒料采样'],
      ['polye-sp01-s01', 'poly-sp01', 'poly-s01',  'material', '成品粒料'],
    ]),
    node_metrics: nm([
      ['poly-f01', 'poly_rm_ethylene_purity', 1, 1],
      ['poly-f02', 'poly_rm_comonomer_purity', 1, 1],
      // V6.7 J13：催化剂牌号是催化剂入口上的属性，此前未绑任何节点 ⇒ 无法用于治理映射。
      ['poly-f03', 'poly_rm_catalyst_type', 1, 0],
      ['poly-r101', 'poly_reactor_temp', 1, 1], ['poly-r101', 'poly_reactor_pressure', 2, 1], ['poly-r101', 'poly_h2_c2_ratio', 3, 1], ['poly-r101', 'poly_ethylene_conc', 4, 1], ['poly-r101', 'poly_comonomer_ratio', 5, 1],
      ['poly-r102', 'poly_catalyst_activity', 1, 1], ['poly-r102', 'poly_residence_time', 2, 1],
      ['poly-v101', 'poly_degassing_temp', 1, 1],
      ['poly-sp01', 'poly_prod_mi', 1, 1], ['poly-sp01', 'poly_prod_density', 2, 1], ['poly-sp01', 'poly_prod_ash', 3, 1], ['poly-sp01', 'poly_prod_yellowness', 4, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 14：硫磺回收 SRU（前缀 sru_）
// ════════════════════════════════════════════════════════════════════════════
const SRU_DICT = fd([
  ['sru_furnace_temp', '酸性气燃烧炉温度', '℃', 'process', 'temperature', 'high', 1000, 1300, 'Claus 燃烧炉温度，须足够高以分解烃类与 NH₃'],
  ['sru_h2s_so2_ratio', 'H₂S/SO₂ 比', '', 'process', null, 'critical', 1.8, 2.2, 'Claus 尾气 H₂S/SO₂ 摩尔比，理论值 2:1'],
  ['sru_converter1_temp', '一级转化器入口温度', '℃', 'process', 'temperature', 'high', 220, 260, '一级催化转化器入口温度'],
  ['sru_converter2_temp', '二级转化器入口温度', '℃', 'process', 'temperature', 'medium', 190, 230, '二级催化转化器入口温度'],
  ['sru_overall_recovery', '总硫回收率', '%', 'process', 'concentration', 'high', 99, 99.9, '含尾气处理的总硫回收率'],
  ['sru_tail_gas_so2', '尾气 SO₂ 排放', 'mg/Nm³', 'process', 'concentration', 'critical', 0, 400, '尾气 SO₂ 排放浓度（排放限值）'],
  ['sru_rm_acid_gas_h2s', '酸性气 H₂S 含量', '%', 'raw_material', 'concentration', 'high', 40, 95, '酸性气 H₂S 含量'],
  ['sru_rm_acid_gas_co2', '酸性气 CO₂ 含量', '%', 'raw_material', 'concentration', 'medium', 5, 50, '酸性气 CO₂ 含量'],
  ['sru_prod_sulfur_purity', '液态硫纯度', '%', 'product', 'concentration', 'medium', 99.5, 99.99, '液态硫产品纯度'],
  ['sru_prod_sulfur_color', '硫磺颜色等级', '', 'product', null, 'low', 0, 3, '硫磺颜色等级（0=亮黄 3=暗色）'],
]);
const SRU_PACK = {
  manifest: { pack_id: 'builtin-sulfur-recovery', pack_name: '硫磺回收 SRU 标准装置（预制模板）', industry: 'sulfur_recovery', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'sulfur_recovery' },
  payload: {
    equipment_classes: [
      { class_code: 'claus_furnace', class_name: 'Claus 燃烧炉', icon: '🔥', sort_order: 130,
        attr_template: [
          { key: 'design_temp_c', label: '设计温度', unit: '°C', type: 'number', required: true },
          { key: 'acid_gas_capacity', label: '酸性气处理量', unit: 'Nm³/h', type: 'number', required: true },
        ],
        ports: ['acid_gas_in', 'air_in', 'process_gas_out'] },
      { class_code: 'sulfur_condenser', class_name: '硫冷凝器', icon: '💧', sort_order: 131,
        attr_template: [
          { key: 'cooling_medium', label: '冷却介质', unit: '', type: 'text', required: false },
          { key: 'tube_area_m2', label: '换热面积', unit: 'm²', type: 'number', required: false },
        ],
        ports: ['gas_in', 'gas_out', 'liquid_sulfur_out'] },
    ],
    area_defs: [
      { area_code: 'SRU-THERM', area_name: '热反应区', area_segment: 1, sort_order: 1 },
      { area_code: 'SRU-CAT', area_name: '催化转化区', area_segment: 2, sort_order: 2 },
      { area_code: 'SRU-TAIL', area_name: '尾气处理区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'SRU-THERM-BURN', stage_name: '酸性气燃烧', area_code: 'SRU-THERM', sort_order: 1 },
      { stage_code: 'SRU-CAT-CONV', stage_name: 'Claus 催化转化', area_code: 'SRU-CAT', sort_order: 1 },
      { stage_code: 'SRU-TAIL-TREAT', stage_name: '尾气加氢还原', area_code: 'SRU-TAIL', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-SRU-ACID-GAS', graph_node_code: 'F-01', material_name: '酸性气', material_category: '气体原料', default_unit: 'Nm³', description: '含 H₂S 酸性气（来自脱硫/加氢装置）', sort_order: 1,
        metrics: [
          { field_code: 'sru_rm_acid_gas_h2s', field_name: 'H₂S 含量', unit: '%', sort_order: 1 },
          { field_code: 'sru_rm_acid_gas_co2', field_name: 'CO₂ 含量', unit: '%', sort_order: 2 },
        ] },
    ],
    product_defs: [
      { product_code: 'PROD-SRU-SULFUR', graph_node_code: 'S-01', product_name: '液态硫/硫磺', product_type: 'product', default_unit: 't', description: '液态硫产品', sort_order: 1,
        metrics: [
          { field_code: 'sru_prod_sulfur_purity', field_name: '硫纯度', unit: '%', sort_order: 1 },
          { field_code: 'sru_prod_sulfur_color', field_name: '颜色等级', unit: '', sort_order: 2 },
        ] },
    ],
    field_dictionary: SRU_DICT,
    field_classification: clsFromDict(SRU_DICT, ['sru_tail_gas_so2']),
    industrial_limits: [
      { param_code: 'sru_furnace_temp', param_name: 'Claus 燃烧炉温度', min_value: 900, max_value: 1450, unit: '℃' },
      { param_code: 'sru_h2s_so2_ratio', param_name: 'H₂S/SO₂ 比', min_value: 1.5, max_value: 2.5, unit: '' },
      { param_code: 'sru_tail_gas_so2', param_name: '尾气 SO₂ 排放', min_value: 0, max_value: 800, unit: 'mg/Nm³' },
      { param_code: 'sru_converter1_temp', param_name: '一级转化器入口温度', min_value: 200, max_value: 300, unit: '℃' },
      { param_code: 'sru_overall_recovery', param_name: '总硫回收率', min_value: 95, max_value: 100, unit: '%' },
      { param_code: 'sru_rm_acid_gas_h2s', param_name: '酸性气 H₂S 含量', min_value: 10, max_value: 100, unit: '%' },
      { param_code: 'sru_converter2_temp', param_name: '二级转化器入口温度', min_value: 170, max_value: 250, unit: '℃' },
      { param_code: 'sru_prod_sulfur_purity', param_name: '液态硫纯度', min_value: 98, max_value: 100, unit: '%' },
    ],
    constraint_rules: rules([
      ['SRU-RULE-H2S-SO2', 'H₂S/SO₂ 比安全边界', 'safety_boundary', 'metric', 'sru_h2s_so2_ratio', 'sru_h2s_so2_ratio < 1.8 OR sru_h2s_so2_ratio > 2.2', 1.8, 2.2, 'high', 'block', 'H₂S/SO₂ 偏离 2:1 导致硫回收率骤降且尾气超标排放/催化剂硫酸盐化，越限阻断'],
      ['SRU-RULE-FURNACE-TEMP', '燃烧炉温度安全边界', 'safety_boundary', 'metric', 'sru_furnace_temp', 'sru_furnace_temp < 1000 OR sru_furnace_temp > 1300', 1000, 1300, 'high', 'block', '温度过低烃类/NH₃ 分解不完全致催化剂中毒，过高耐火衬里损伤，越限阻断'],
      ['SRU-RULE-EMISSION', '尾气 SO₂ 排放约束', 'emission_constraint', 'metric', 'sru_tail_gas_so2', 'sru_tail_gas_so2 > 400', null, 400, 'high', 'block', '尾气 SO₂ 排放超标违法，须立即调整空气配比或检查催化剂'],
      ['SRU-RULE-EMISSION-WARN', '尾气 SO₂ 排放预警', 'emission_constraint', 'metric', 'sru_tail_gas_so2', 'sru_tail_gas_so2 > 300', null, 300, 'medium', 'warn', '尾气 SO₂ 接近排放限值（早期预警），提示提前调整空气配比/复核 H₂S/SO₂ 比，避免触发硬性超标'],
      ['SRU-RULE-RECOVERY', '硫回收率下限约束', 'parameter_limit', 'metric', 'sru_overall_recovery', 'sru_overall_recovery < 99', 99, null, 'medium', 'warn', '硫回收率偏低意味尾气排放压力增大'],
      ['SRU-RULE-CONV1-TEMP', '一级转化器温度约束', 'parameter_limit', 'metric', 'sru_converter1_temp', 'sru_converter1_temp < 220 OR sru_converter1_temp > 260', 220, 260, 'medium', 'warn', '入口温度偏低硫蒸气凝结堵床，偏高平衡不利'],
      ['SRU-RULE-CONV2-TEMP', '二级转化器温度约束', 'parameter_limit', 'metric', 'sru_converter2_temp', 'sru_converter2_temp < 190 OR sru_converter2_temp > 230', 190, 230, 'medium', 'warn', '二级转化器入口温度偏低硫露点堵床、偏高平衡转化率下降，须维持在硫露点以上且利于平衡的窗口'],
      ['SRU-RULE-SULFUR-PURITY', '液态硫纯度下限约束', 'parameter_limit', 'metric', 'sru_prod_sulfur_purity', 'sru_prod_sulfur_purity < 99.5', 99.5, null, 'low', 'notify', '液态硫纯度偏低（含碳/灰）影响硫磺等级与销售，提示复核燃烧炉烃类分解与脱气'],
      ['SRU-RULE-SULFUR-COLOR', '硫磺颜色等级上限约束', 'parameter_limit', 'metric', 'sru_prod_sulfur_color', 'sru_prod_sulfur_color > 2', null, 2, 'low', 'notify', '硫磺颜色等级偏暗（含碳/H₂S）影响产品外观等级，提示复核脱气与燃烧完全性'],
      ['SRU-RULE-ACID-H2S', '酸性气 H₂S 含量下限约束', 'raw_material_constraint', 'metric', 'sru_rm_acid_gas_h2s', 'sru_rm_acid_gas_h2s < 40', 40, null, 'medium', 'notify', '酸性气 H₂S 含量偏低（贫酸气）难以维持稳定 Claus 火焰，须关注上游脱硫与可能的分流/富集'],
      ['SRU-RULE-ACID-CO2', '酸性气 CO₂ 含量上限约束', 'raw_material_constraint', 'metric', 'sru_rm_acid_gas_co2', 'sru_rm_acid_gas_co2 > 50', null, 50, 'low', 'notify', '酸性气 CO₂ 含量过高稀释 H₂S、降低火焰温度并增大装置负荷，须关注上游脱碳/脱硫选择性'],
      ['SRU-RULE-THERM-LOAD', '热反应工段处理负荷约束', 'equipment_load', 'stage', 'SRU-THERM-BURN', '酸性气燃烧工段处理量不超过燃烧炉设计能力上限', null, 110, 'medium', 'warn', '热反应工段（SRU-THERM-BURN）超负荷将缩短停留时间、降低烃类/氨分解完全性并扰动配风'],
      ['SRU-RULE-CAT-LOAD', 'Claus 催化转化工段负荷约束', 'equipment_load', 'stage', 'SRU-CAT-CONV', '催化转化工段处理负荷不超过设计能力上限', null, 110, 'low', 'notify', 'Claus 催化转化工段（SRU-CAT-CONV）超负荷将降低转化率，抬升尾气 SO₂ 排放'],
      ['SRU-RULE-THERM-ENERGY', '热反应区能量回收约束', 'energy_constraint', 'area', 'SRU-THERM', '燃烧炉余热回收（产汽）不低于设计能效下限', null, null, 'low', 'notify', '热反应区（SRU-THERM）燃烧炉余热锅炉产汽是装置能效关键，产汽异常提示能源管理人员关注'],
      ['SRU-RULE-FORBIDDEN-RATIO-STEP', '禁止配风导致 H₂S/SO₂ 比单次大幅调整', 'forbidden_adjustment', 'metric', 'sru_h2s_so2_ratio', '禁止在无安全确认流程下经配风单次调整 H₂S/SO₂ 比超过 ±0.2', -0.2, 0.2, 'high', 'block', 'H₂S/SO₂ 比经配风精密控制，单次大幅阶跃将引发硫回收率骤降与尾气 SO₂ 超标，须先走安全确认流程'],
    ]),
    cycle_types: [ { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 } ],
    prompt_domain_block:
      '【行业领域背景】本装置为 Claus 硫磺回收生产线（酸性气+空气 → 燃烧炉热反应 → 多级硫冷凝器+催化转化器 → 尾气加氢还原+急冷吸收）。' +
      '核心是 H₂S/SO₂ 比（2:1 化学计量）、燃烧炉温度、催化转化器温度对硫回收率与尾气排放的影响。' +
      '主要产品为液态硫/硫磺块。请结合 Claus 反应平衡（2H₂S+SO₂→3S+2H₂O）与尾气处理工艺给出分析与建议。',
    graph_nodes: nd('sulfur_recovery', [
      ['sru-f01', 'source',         '酸性气入口',       80,  200, 'Nm³/h', 'F-01',  'SRU-THERM', 'SRU-THERM-BURN', null],
      ['sru-f02', 'source',         '空气入口',         80,  380, 'Nm³/h', 'F-02',  'SRU-THERM', 'SRU-THERM-BURN', null],
      ['sru-h101','furnace',        'Claus 燃烧炉',     300, 280, '℃',     'H-101', 'SRU-THERM', 'SRU-THERM-BURN', 'claus_furnace'],
      ['sru-e101','heat-exchanger', '一级硫冷凝器',     500, 200, '℃',     'E-101', 'SRU-CAT',   'SRU-CAT-CONV',   'sulfur_condenser'],
      ['sru-r101','reactor',        '一级转化器',       700, 200, '℃',     'R-101', 'SRU-CAT',   'SRU-CAT-CONV',   null],
      ['sru-e102','heat-exchanger', '二级硫冷凝器',     900, 200, '℃',     'E-102', 'SRU-CAT',   'SRU-CAT-CONV',   'sulfur_condenser'],
      ['sru-r102','reactor',        '二级转化器',       1100,200, '℃',     'R-102', 'SRU-CAT',   'SRU-CAT-CONV',   null],
      ['sru-r103','reactor',        '尾气加氢反应器',   1300,200, '℃',     'R-103', 'SRU-TAIL',  'SRU-TAIL-TREAT', null],
      ['sru-t101','tower',          '急冷吸收塔',       1300,400, '',       'T-101', 'SRU-TAIL',  'SRU-TAIL-TREAT', null],
      ['sru-s01', 'sink',           '液态硫出口',       700, 420, 't/h',   'S-01',  'SRU-CAT',   'SRU-CAT-CONV',   null],
      ['sru-s02', 'sink',           '净化尾气出口',     1500,200, 'Nm³/h', 'S-02',  'SRU-TAIL',  'SRU-TAIL-TREAT', null],
    ]),
    graph_edges: ed([
      ['srue-f01-h101', 'sru-f01',  'sru-h101', 'material', '酸性气'],
      ['srue-f02-h101', 'sru-f02',  'sru-h101', 'material', '燃烧空气'],
      ['srue-h101-e101','sru-h101', 'sru-e101', 'material', '热反应气'],
      ['srue-e101-r101','sru-e101', 'sru-r101', 'material', '一级再热气'],
      ['srue-r101-e102','sru-r101', 'sru-e102', 'material', '一级反应气'],
      ['srue-e102-r102','sru-e102', 'sru-r102', 'material', '二级再热气'],
      ['srue-r102-r103','sru-r102', 'sru-r103', 'material', 'Claus 尾气'],
      ['srue-r103-t101','sru-r103', 'sru-t101', 'material', '加氢尾气'],
      ['srue-t101-s02', 'sru-t101', 'sru-s02',  'material', '净化尾气'],
      ['srue-e101-s01', 'sru-e101', 'sru-s01',  'material', '液态硫（一级）'],
      ['srue-e102-s01', 'sru-e102', 'sru-s01',  'material', '液态硫（二级）'],
    ]),
    node_metrics: nm([
      ['sru-f01', 'sru_rm_acid_gas_h2s', 1, 1], ['sru-f01', 'sru_rm_acid_gas_co2', 2, 1],
      ['sru-h101', 'sru_furnace_temp', 1, 1], ['sru-h101', 'sru_h2s_so2_ratio', 2, 1],
      ['sru-r101', 'sru_converter1_temp', 1, 1],
      ['sru-r102', 'sru_converter2_temp', 1, 1],
      ['sru-t101', 'sru_tail_gas_so2', 1, 1], ['sru-t101', 'sru_overall_recovery', 2, 1],
      ['sru-s01', 'sru_prod_sulfur_purity', 1, 1], ['sru-s01', 'sru_prod_sulfur_color', 2, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 15：有机硅单体合成 Silicone Monomer（前缀 si_）
// ════════════════════════════════════════════════════════════════════════════
const SI_DICT = fd([
  ['si_reactor_temp', '流化床反应温度', '℃', 'process', 'temperature', 'high', 260, 310, '直接法流化床反应温度（Rochow 反应）'],
  ['si_reactor_pressure', '反应器压力', 'MPa', 'process', 'pressure', 'medium', 0.1, 0.4, '流化床操作压力'],
  ['si_mcs_selectivity', '二甲基二氯硅烷选择性', '%', 'process', 'concentration', 'critical', 80, 92, 'M2 选择性，核心指标（越高越好）'],
  ['si_si_conversion', '硅粉转化率', '%', 'process', 'concentration', 'high', 30, 60, '硅粉单程转化率'],
  ['si_cu_catalyst_content', '铜催化剂含量', '%', 'process', 'concentration', 'high', 2, 8, '硅粉中铜催化剂质量含量'],
  ['si_gas_velocity', '气体表观速度', 'm/s', 'process', null, 'medium', 0.05, 0.2, '流化床表观气速，控制流化质量'],
  ['si_distill_top_temp', '精馏塔顶温度', '℃', 'process', 'temperature', 'medium', 68, 72, 'M2 精馏塔顶温度（M2 沸点70.3℃）'],
  ['si_rm_si_purity', '硅粉纯度', '%', 'raw_material', 'concentration', 'high', 98, 99.5, '工业硅粉纯度（Fe/Al/Ca 杂质影响选择性）'],
  ['si_rm_mecl_purity', '氯甲烷纯度', '%', 'raw_material', 'concentration', 'medium', 99, 99.9, '氯甲烷原料纯度'],
  ['si_rm_si_particle_size', '硅粉粒径', 'μm', 'raw_material', null, 'medium', 40, 200, '硅粉粒度分布中位径'],
  ['si_prod_m2_purity', 'M2（二甲基二氯硅烷）纯度', '%', 'product', 'concentration', 'high', 99, 99.9, 'M2 产品纯度'],
  ['si_prod_m1_content', 'M1（甲基三氯硅烷）含量', '%', 'intermediate', 'concentration', 'medium', 3, 10, 'M1 副产物含量'],
  ['si_prod_m3_content', 'M3（三甲基氯硅烷）含量', '%', 'intermediate', 'concentration', 'low', 1, 5, 'M3 副产物含量'],
]);
const SI_PACK = {
  manifest: { pack_id: 'builtin-silicone-monomer', pack_name: '有机硅单体合成标准装置（预制模板）', industry: 'silicone_monomer', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'silicone_monomer' },
  payload: {
    equipment_classes: [
      { class_code: 'rochow_reactor', class_name: '直接法流化床反应器', icon: '⚗️', sort_order: 140,
        attr_template: [
          { key: 'bed_diameter_m', label: '床径', unit: 'm', type: 'number', required: true },
          { key: 'bed_height_m', label: '床高', unit: 'm', type: 'number', required: false },
          { key: 'si_charge_t', label: '硅粉装量', unit: 't', type: 'number', required: true },
        ],
        ports: ['mecl_in', 'si_charge', 'crude_monomer_out', 'dust_out'] },
      { class_code: 'monomer_distillation', class_name: '单体精馏塔', icon: '🧪', sort_order: 141,
        attr_template: [
          { key: 'tray_count', label: '理论板数', unit: '块', type: 'number', required: false },
          { key: 'column_diameter_m', label: '塔径', unit: 'm', type: 'number', required: false },
        ],
        ports: ['feed', 'overhead', 'bottoms', 'reflux'] },
    ],
    area_defs: [
      { area_code: 'SI-RXN', area_name: '合成反应区', area_segment: 1, sort_order: 1 },
      { area_code: 'SI-SEP', area_name: '粗单体分离区', area_segment: 2, sort_order: 2 },
      { area_code: 'SI-DIST', area_name: '单体精馏区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'SI-RXN-ROCHOW', stage_name: '直接法合成', area_code: 'SI-RXN', sort_order: 1 },
      { stage_code: 'SI-SEP-CRUDE', stage_name: '粗单体冷凝分离', area_code: 'SI-SEP', sort_order: 1 },
      { stage_code: 'SI-DIST-M2', stage_name: 'M2 精馏', area_code: 'SI-DIST', sort_order: 1 },
      { stage_code: 'SI-DIST-M1', stage_name: 'M1 分馏', area_code: 'SI-DIST', sort_order: 2 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-SI-POWDER', graph_node_code: 'F-01', material_name: '工业硅粉', material_category: '固体原料', default_unit: 't', description: '直接法硅粉原料（含铜催化剂）', sort_order: 1,
        metrics: [
          { field_code: 'si_rm_si_purity', field_name: '硅粉纯度', unit: '%', sort_order: 1 },
          { field_code: 'si_rm_si_particle_size', field_name: '粒径', unit: 'μm', sort_order: 2 },
        ] },
      { material_code: 'RM-SI-MECL', graph_node_code: 'F-02', material_name: '氯甲烷', material_category: '气体原料', default_unit: 't', description: '直接法反应气氯甲烷', sort_order: 2,
        metrics: [ { field_code: 'si_rm_mecl_purity', field_name: '纯度', unit: '%', sort_order: 1 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-SI-M2', graph_node_code: 'S-01', product_name: '二甲基二氯硅烷 M2', product_type: 'product', default_unit: 't', description: '有机硅核心单体', sort_order: 1,
        metrics: [ { field_code: 'si_prod_m2_purity', field_name: 'M2 纯度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-SI-M1', graph_node_code: 'S-02', product_name: '甲基三氯硅烷 M1', product_type: 'intermediate', default_unit: 't', description: 'M1 副产物（偶联剂/气相白炭黑原料）', sort_order: 2,
        metrics: [ { field_code: 'si_prod_m1_content', field_name: 'M1 含量', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-SI-M3', graph_node_code: 'C-101', product_name: '三甲基氯硅烷 M3', product_type: 'intermediate', default_unit: 't', description: 'M3 副产物（封端剂）', sort_order: 3,
        metrics: [ { field_code: 'si_prod_m3_content', field_name: 'M3 含量', unit: '%', sort_order: 1 } ] },
    ],
    field_dictionary: SI_DICT,
    field_classification: clsFromDict(SI_DICT, ['si_mcs_selectivity']),
    industrial_limits: [
      { param_code: 'si_reactor_temp', param_name: '流化床反应温度', min_value: 230, max_value: 350, unit: '℃' },
      { param_code: 'si_mcs_selectivity', param_name: 'M2 选择性', min_value: 60, max_value: 98, unit: '%' },
      { param_code: 'si_cu_catalyst_content', param_name: '铜催化剂含量', min_value: 1, max_value: 12, unit: '%' },
      { param_code: 'si_rm_si_purity', param_name: '硅粉纯度', min_value: 95, max_value: 100, unit: '%' },
      { param_code: 'si_distill_top_temp', param_name: '精馏塔顶温度', min_value: 60, max_value: 80, unit: '℃' },
      { param_code: 'si_gas_velocity', param_name: '气体表观速度', min_value: 0.02, max_value: 0.3, unit: 'm/s' },
      { param_code: 'si_si_conversion', param_name: '硅粉转化率', min_value: 20, max_value: 70, unit: '%' },
      { param_code: 'si_prod_m2_purity', param_name: 'M2 纯度', min_value: 98, max_value: 100, unit: '%' },
      { param_code: 'si_rm_mecl_purity', param_name: '氯甲烷纯度', min_value: 98, max_value: 100, unit: '%' },
    ],
    constraint_rules: rules([
      ['SI-RULE-TEMP', '流化床反应温度安全边界', 'safety_boundary', 'metric', 'si_reactor_temp', 'si_reactor_temp < 260 OR si_reactor_temp > 310', 260, 310, 'high', 'block', '温度过低反应速率不足/诱导期过长，过高烧结结块/M2 选择性骤降，越限阻断'],
      ['SI-RULE-PRESSURE', '流化床反应器压力限值', 'parameter_limit', 'metric', 'si_reactor_pressure', 'si_reactor_pressure < 0.1 OR si_reactor_pressure > 0.4', 0.1, 0.4, 'medium', 'warn', '流化床操作压力偏离窗口影响流化质量与停留时间，偏离提示复核进气与床层'],
      ['SI-RULE-SELECTIVITY', 'M2 选择性下限约束', 'parameter_limit', 'metric', 'si_mcs_selectivity', 'si_mcs_selectivity < 80', 80, null, 'high', 'warn', 'M2 选择性低于 80% 意味催化剂活性衰退或原料杂质影响，须检查铜含量与硅粉质量'],
      ['SI-RULE-SI-CONVERSION', '硅粉转化率下限约束', 'parameter_limit', 'metric', 'si_si_conversion', 'si_si_conversion < 30', 30, null, 'medium', 'notify', '硅粉单程转化率偏低意味催化体系活性下降或流化不佳，抬升硅耗与排渣，提示复核'],
      ['SI-RULE-CU-CONTENT', '铜催化剂含量约束', 'parameter_limit', 'metric', 'si_cu_catalyst_content', 'si_cu_catalyst_content < 2 OR si_cu_catalyst_content > 8', 2, 8, 'medium', 'warn', '铜含量过低活性不足，过高成本浪费且可能促进非目标反应'],
      ['SI-RULE-GAS-VELOCITY', '气速约束', 'parameter_limit', 'metric', 'si_gas_velocity', 'si_gas_velocity < 0.05 OR si_gas_velocity > 0.2', 0.05, 0.2, 'medium', 'warn', '气速过低不流化，过高带出粉末/短路'],
      ['SI-RULE-DISTILL-TOP', 'M2 精馏塔顶温度限值', 'parameter_limit', 'metric', 'si_distill_top_temp', 'si_distill_top_temp < 68 OR si_distill_top_temp > 72', 68, 72, 'medium', 'warn', 'M2 沸点 70.3℃，精馏塔顶温度偏离将影响 M2 与邻近组分切割纯度，提示复核回流'],
      ['SI-RULE-M2-PURITY', 'M2 产品纯度下限约束', 'parameter_limit', 'metric', 'si_prod_m2_purity', 'si_prod_m2_purity < 99', 99, null, 'high', 'warn', 'M2（二甲基二氯硅烷）产品纯度须 ≥99%，低于此值影响下游硅氧烷水解聚合，提示复核精馏'],
      ['SI-RULE-M1-CONTENT', 'M1 副产含量上限约束', 'parameter_limit', 'metric', 'si_prod_m1_content', 'si_prod_m1_content > 10', null, 10, 'low', 'notify', 'M1（甲基三氯硅烷）副产含量偏高反映选择性下降，提示复核催化体系与反应温度'],
      ['SI-RULE-SI-PURITY', '硅粉纯度约束', 'raw_material_constraint', 'metric', 'si_rm_si_purity', 'si_rm_si_purity < 98', 98, null, 'high', 'warn', '硅粉 Fe/Al/Ca 杂质降低 M2 选择性'],
      ['SI-RULE-MECL-PURITY', '氯甲烷纯度下限约束', 'raw_material_constraint', 'metric', 'si_rm_mecl_purity', 'si_rm_mecl_purity < 99', 99, null, 'low', 'notify', '氯甲烷原料纯度偏低带入杂质影响反应与产品质量，须关注氯甲烷回收精制'],
      ['SI-RULE-SI-PARTICLE', '硅粉粒径范围约束', 'raw_material_constraint', 'metric', 'si_rm_si_particle_size', 'si_rm_si_particle_size < 40 OR si_rm_si_particle_size > 200', 40, 200, 'low', 'notify', '硅粉粒度过细带出/扬尘、过粗反应面积不足，偏离窗口提示复核磨粉粒度分布'],
      ['SI-RULE-RXN-LOAD', '直接法合成工段处理负荷约束', 'equipment_load', 'stage', 'SI-RXN-ROCHOW', '合成反应工段氯甲烷进气负荷不超过流化床设计能力上限', null, 110, 'medium', 'warn', '直接法合成工段（SI-RXN-ROCHOW）超负荷将破坏流化质量、降低选择性并加剧粉末带出'],
      ['SI-RULE-DIST-LOAD', 'M2 精馏工段处理负荷约束', 'equipment_load', 'stage', 'SI-DIST-M2', 'M2 精馏工段进料负荷不超过设计能力上限', null, 110, 'low', 'notify', 'M2 精馏工段（SI-DIST-M2）超负荷将降低切割精度、拉低 M2 纯度'],
      ['SI-RULE-FORBIDDEN-TEMP-STEP', '禁止流化床反应温度单次大幅调整', 'forbidden_adjustment', 'metric', 'si_reactor_temp', '禁止在无安全确认流程下单次调整流化床反应温度设定值超过 ±5℃', -5, 5, 'high', 'block', '反应温度对 M2 选择性极敏感且过高易烧结结块，单次大幅阶跃风险高，超过 ±5℃ 须先走安全确认流程'],
    ]),
    cycle_types: [
      { code: 'batch', label: '反应批次', applies_to_class: 'rochow_reactor', sort_order: 1 },
      { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 2 },
    ],
    prompt_domain_block:
      '【行业领域背景】本装置为有机硅单体直接法合成生产线（硅粉+氯甲烷 → Cu催化流化床Rochow反应 → 粗单体冷凝 → M2/M1/M3/高沸物精馏分离）。' +
      '核心是反应温度、铜催化剂含量、气速对 M2（二甲基二氯硅烷）选择性的影响；M2 是有机硅产业链核心单体。' +
      '请结合 Rochow 直接法反应机理（Si+2CH₃Cl→(CH₃)₂SiCl₂）与催化剂活性调控给出分析与建议。',
    graph_nodes: nd('silicone_monomer', [
      ['si-f01',  'source',         '硅粉料仓',         80,  180, 't/h',   'F-01',  'SI-RXN',  'SI-RXN-ROCHOW',  null],
      ['si-f02',  'source',         '氯甲烷入口',       80,  380, 't/h',   'F-02',  'SI-RXN',  'SI-RXN-ROCHOW',  null],
      ['si-r101', 'reactor',        '流化床反应器',      320, 280, '℃',     'R-101', 'SI-RXN',  'SI-RXN-ROCHOW',  'rochow_reactor'],
      ['si-e101', 'heat-exchanger', '粗单体冷凝器',      540, 200, '℃',     'E-101', 'SI-SEP',  'SI-SEP-CRUDE',   'heat_exchanger'],
      ['si-v101', 'tank',           '粗单体贮槽',        540, 380, '',       'V-101', 'SI-SEP',  'SI-SEP-CRUDE',   'drum_vessel'],
      ['si-c101', 'fractionator',   'M1 分馏塔',         760, 120, '℃',     'C-101', 'SI-DIST', 'SI-DIST-M1',     'monomer_distillation'],
      ['si-c102', 'fractionator',   'M2 精馏塔',         760, 320, '℃',     'C-102', 'SI-DIST', 'SI-DIST-M2',     'monomer_distillation'],
      ['si-s01',  'sink',           'M2 产品出口',       960, 320, 't/h',   'S-01',  'SI-DIST', 'SI-DIST-M2',     null],
      ['si-s02',  'sink',           'M1 出口',           960, 120, 't/h',   'S-02',  'SI-DIST', 'SI-DIST-M1',     null],
      ['si-s03',  'sink',           '高沸物/残渣出口',   540, 500, 't/h',   'S-03',  'SI-SEP',  'SI-SEP-CRUDE',   null],
    ]),
    graph_edges: ed([
      ['sie-f01-r101',  'si-f01',  'si-r101', 'material', '硅粉+催化剂'],
      ['sie-f02-r101',  'si-f02',  'si-r101', 'material', '氯甲烷'],
      ['sie-r101-e101', 'si-r101', 'si-e101', 'material', '粗单体气'],
      ['sie-e101-v101', 'si-e101', 'si-v101', 'material', '冷凝粗单体'],
      ['sie-v101-c101', 'si-v101', 'si-c101', 'material', '粗单体液'],
      ['sie-c101-c102', 'si-c101', 'si-c102', 'material', 'M2+重组分'],
      ['sie-c101-s02',  'si-c101', 'si-s02',  'material', 'M1 轻组分'],
      ['sie-c102-s01',  'si-c102', 'si-s01',  'material', 'M2 产品'],
      ['sie-v101-s03',  'si-v101', 'si-s03',  'material', '高沸物残渣'],
      ['sie-e101-r101', 'si-e101', 'si-r101', 'material', '未冷凝氯甲烷回用', 1],
    ]),
    node_metrics: nm([
      ['si-f01', 'si_rm_si_purity', 1, 1], ['si-f01', 'si_rm_si_particle_size', 2, 1],
      ['si-f02', 'si_rm_mecl_purity', 1, 1],
      ['si-r101', 'si_reactor_temp', 1, 1], ['si-r101', 'si_reactor_pressure', 2, 1], ['si-r101', 'si_cu_catalyst_content', 3, 1], ['si-r101', 'si_gas_velocity', 4, 1], ['si-r101', 'si_si_conversion', 5, 1], ['si-r101', 'si_mcs_selectivity', 6, 1],
      ['si-c102', 'si_distill_top_temp', 1, 1],
      ['si-s01', 'si_prod_m2_purity', 1, 1],
      ['si-s02', 'si_prod_m1_content', 1, 1],
      ['si-s03', 'si_prod_m3_content', 1, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 16：苯乙烯/丁二烯抽提 Styrene-Butadiene（前缀 sbx_）
// ════════════════════════════════════════════════════════════════════════════
const SBX_DICT = fd([
  ['sbx_eb_dehydro_temp', 'EB 脱氢反应温度', '℃', 'process', 'temperature', 'high', 580, 640, '乙苯脱氢反应器温度，决定苯乙烯转化率'],
  ['sbx_eb_dehydro_pressure', '脱氢反应压力', 'kPa', 'process', 'pressure', 'medium', -50, 50, '脱氢反应器表压（微负/常压操作）'],
  ['sbx_steam_eb_ratio', '水/乙苯摩尔比', '', 'process', null, 'high', 6, 12, '稀释蒸汽与乙苯摩尔比，降低分压提高转化率'],
  ['sbx_eb_conversion', '乙苯单程转化率', '%', 'process', 'concentration', 'high', 60, 75, '乙苯脱氢单程转化率'],
  ['sbx_sm_selectivity', '苯乙烯选择性', '%', 'process', 'concentration', 'high', 92, 97, '苯乙烯选择性（相对乙苯转化量）'],
  ['sbx_sm_distill_vac', '精馏真空度', 'kPa(a)', 'process', 'pressure', 'medium', 3, 10, '苯乙烯精馏塔真空操作压力（防聚合）'],
  ['sbx_inhibitor_dose', '阻聚剂加注量', 'μg/g', 'process', 'concentration', 'medium', 5, 50, 'TBC/DNP 阻聚剂投加量'],
  ['sbx_rm_eb_purity', '乙苯纯度', '%', 'raw_material', 'concentration', 'high', 99, 99.9, '乙苯原料纯度'],
  ['sbx_rm_bd_c4_content', 'C4 馏分丁二烯含量', '%', 'raw_material', 'concentration', 'high', 40, 60, '裂解 C4 中丁二烯含量（抽提进料）'],
  ['sbx_prod_sm_purity', '苯乙烯纯度', '%', 'product', 'concentration', 'high', 99.5, 99.9, '苯乙烯单体纯度'],
  ['sbx_prod_bd_purity', '丁二烯纯度', '%', 'product', 'concentration', 'high', 99, 99.7, '丁二烯产品纯度'],
  ['sbx_prod_toluene_byprod', '副产甲苯', '%', 'intermediate', 'concentration', 'low', 0, 5, '脱氢副产甲苯含量'],
]);
const SBX_PACK = {
  manifest: { pack_id: 'builtin-styrene-butadiene', pack_name: '苯乙烯/丁二烯抽提标准装置（预制模板）', industry: 'styrene_butadiene', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'styrene_butadiene' },
  payload: {
    equipment_classes: [
      { class_code: 'dehydrogenation_reactor', class_name: '脱氢反应器', icon: '🔬', sort_order: 150,
        attr_template: [
          { key: 'catalyst_volume_m3', label: '催化剂装填量', unit: 'm³', type: 'number', required: true },
          { key: 'catalyst_type', label: '催化剂类型', unit: '', type: 'text', required: false },
        ],
        ports: ['feed', 'steam_in', 'product_out'] },
      { class_code: 'extractive_distillation', class_name: '萃取精馏塔（丁二烯抽提）', icon: '🔮', sort_order: 151,
        attr_template: [
          { key: 'solvent_type', label: '萃取溶剂', unit: '', type: 'text', required: false },
          { key: 'tray_count', label: '理论板数', unit: '块', type: 'number', required: false },
        ],
        ports: ['c4_feed', 'solvent_in', 'bd_overhead', 'raffinate_out', 'solvent_recycle'] },
    ],
    area_defs: [
      { area_code: 'SBX-EB', area_name: '乙苯脱氢区', area_segment: 1, sort_order: 1 },
      { area_code: 'SBX-SM', area_name: '苯乙烯精馏区', area_segment: 2, sort_order: 2 },
      { area_code: 'SBX-BD', area_name: '丁二烯抽提区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'SBX-EB-DEHYDRO', stage_name: '乙苯脱氢', area_code: 'SBX-EB', sort_order: 1 },
      { stage_code: 'SBX-SM-DIST', stage_name: '苯乙烯精馏', area_code: 'SBX-SM', sort_order: 1 },
      { stage_code: 'SBX-BD-EXTRACT', stage_name: '丁二烯萃取精馏', area_code: 'SBX-BD', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-SBX-EB', graph_node_code: 'F-01', material_name: '乙苯', material_category: '液体原料', default_unit: 't', description: '苯乙烯原料乙苯（苯烷基化产物）', sort_order: 1,
        metrics: [ { field_code: 'sbx_rm_eb_purity', field_name: '乙苯纯度', unit: '%', sort_order: 1 } ] },
      { material_code: 'RM-SBX-C4', graph_node_code: 'F-02', material_name: '裂解 C4 馏分', material_category: '液体原料', default_unit: 't', description: '含丁二烯的裂解 C4', sort_order: 2,
        metrics: [ { field_code: 'sbx_rm_bd_c4_content', field_name: '丁二烯含量', unit: '%', sort_order: 1 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-SBX-SM', graph_node_code: 'S-01', product_name: '苯乙烯单体 SM', product_type: 'product', default_unit: 't', description: '聚合级苯乙烯', sort_order: 1,
        metrics: [ { field_code: 'sbx_prod_sm_purity', field_name: '纯度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-SBX-BD', graph_node_code: 'S-02', product_name: '丁二烯 BD', product_type: 'product', default_unit: 't', description: '聚合级丁二烯', sort_order: 2,
        metrics: [ { field_code: 'sbx_prod_bd_purity', field_name: '纯度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-SBX-TOL', graph_node_code: 'S-03', product_name: '副产甲苯', product_type: 'intermediate', default_unit: 't', description: '脱氢副产甲苯', sort_order: 3,
        metrics: [ { field_code: 'sbx_prod_toluene_byprod', field_name: '甲苯含量', unit: '%', sort_order: 1 } ] },
    ],
    field_dictionary: SBX_DICT,
    field_classification: clsFromDict(SBX_DICT),
    industrial_limits: [
      { param_code: 'sbx_eb_dehydro_temp', param_name: 'EB 脱氢反应温度', min_value: 550, max_value: 680, unit: '℃' },
      { param_code: 'sbx_eb_conversion', param_name: '乙苯转化率', min_value: 40, max_value: 85, unit: '%' },
      { param_code: 'sbx_sm_selectivity', param_name: '苯乙烯选择性', min_value: 85, max_value: 99, unit: '%' },
      { param_code: 'sbx_sm_distill_vac', param_name: '精馏真空度', min_value: 1, max_value: 15, unit: 'kPa(a)' },
      { param_code: 'sbx_prod_sm_purity', param_name: '苯乙烯纯度', min_value: 99, max_value: 100, unit: '%' },
      { param_code: 'sbx_prod_bd_purity', param_name: '丁二烯纯度', min_value: 98, max_value: 100, unit: '%' },
      { param_code: 'sbx_steam_eb_ratio', param_name: '水/乙苯摩尔比', min_value: 4, max_value: 15, unit: '' },
      { param_code: 'sbx_inhibitor_dose', param_name: '阻聚剂加注量', min_value: 0, max_value: 100, unit: 'μg/g' },
      { param_code: 'sbx_eb_dehydro_pressure', param_name: '脱氢反应压力', min_value: -80, max_value: 80, unit: 'kPa' },
    ],
    constraint_rules: rules([
      ['SBX-RULE-DEHYDRO-TEMP', 'EB 脱氢反应温度安全边界', 'safety_boundary', 'metric', 'sbx_eb_dehydro_temp', 'sbx_eb_dehydro_temp < 580 OR sbx_eb_dehydro_temp > 640', 580, 640, 'high', 'block', '脱氢温度过高催化剂烧结/深度裂化生焦，过低转化率不足，越限阻断'],
      ['SBX-RULE-DISTILL-VAC', '苯乙烯精馏真空度安全边界', 'safety_boundary', 'metric', 'sbx_sm_distill_vac', 'sbx_sm_distill_vac < 3 OR sbx_sm_distill_vac > 10', 3, 10, 'high', 'block', '苯乙烯须真空精馏以降低塔温防自聚，真空度破坏（压力升高）将使塔温上升触发苯乙烯爆聚堵塔，越限阻断'],
      ['SBX-RULE-STEAM-RATIO', '水/乙苯比下限约束', 'parameter_limit', 'metric', 'sbx_steam_eb_ratio', 'sbx_steam_eb_ratio < 6', 6, null, 'high', 'warn', '蒸汽比过低加剧结焦和催化剂失活'],
      ['SBX-RULE-EB-CONVERSION', '乙苯单程转化率范围约束', 'parameter_limit', 'metric', 'sbx_eb_conversion', 'sbx_eb_conversion < 60 OR sbx_eb_conversion > 75', 60, 75, 'medium', 'warn', '乙苯转化率过低产能不足、过高选择性下降并加剧副反应，须维持在工艺窗口内'],
      ['SBX-RULE-SM-SELECTIVITY', '苯乙烯选择性下限约束', 'parameter_limit', 'metric', 'sbx_sm_selectivity', 'sbx_sm_selectivity < 92', 92, null, 'medium', 'warn', '苯乙烯选择性偏低意味催化剂老化或温度过高致深度裂化，抬升副产甲苯/苯，提示复核'],
      ['SBX-RULE-INHIBITOR', '阻聚剂用量下限约束', 'parameter_limit', 'metric', 'sbx_inhibitor_dose', 'sbx_inhibitor_dose < 5', 5, null, 'medium', 'warn', '阻聚剂投加不足有苯乙烯/丁二烯自聚堵塔与安全风险，须维持在下限以上'],
      ['SBX-RULE-INHIBITOR-HIGH', '阻聚剂过量约束', 'parameter_limit', 'metric', 'sbx_inhibitor_dose', 'sbx_inhibitor_dose > 50', null, 50, 'low', 'notify', '阻聚剂投加过量抬升成本并影响产品色度，提示复核投加量与塔温'],
      ['SBX-RULE-SM-PURITY', '苯乙烯纯度下限约束', 'parameter_limit', 'metric', 'sbx_prod_sm_purity', 'sbx_prod_sm_purity < 99.5', 99.5, null, 'high', 'warn', '苯乙烯纯度须 ≥99.5%（聚合级），低于此值影响下游 PS/ABS/SBR 聚合'],
      ['SBX-RULE-BD-PURITY', '丁二烯纯度约束', 'parameter_limit', 'metric', 'sbx_prod_bd_purity', 'sbx_prod_bd_purity < 99', 99, null, 'high', 'warn', '丁二烯纯度须 ≥99%（聚合级）'],
      ['SBX-RULE-TOLUENE', '副产甲苯含量上限约束', 'parameter_limit', 'metric', 'sbx_prod_toluene_byprod', 'sbx_prod_toluene_byprod > 5', null, 5, 'low', 'notify', '脱氢副产甲苯含量偏高反映深度裂化加剧（温度过高/选择性下降），提示复核反应温度'],
      ['SBX-RULE-EB-PURITY', '乙苯纯度下限约束', 'raw_material_constraint', 'metric', 'sbx_rm_eb_purity', 'sbx_rm_eb_purity < 99', 99, null, 'low', 'notify', '乙苯原料纯度偏低带入杂质影响脱氢选择性与苯乙烯纯度，须关注上游烷基化质量'],
      ['SBX-RULE-BD-C4', 'C4 馏分丁二烯含量下限约束', 'raw_material_constraint', 'metric', 'sbx_rm_bd_c4_content', 'sbx_rm_bd_c4_content < 40', 40, null, 'low', 'notify', '裂解 C4 中丁二烯含量偏低降低抽提收率与经济性，须关注上游裂解 C4 来源'],
      ['SBX-RULE-EB-LOAD', '乙苯脱氢工段处理负荷约束', 'equipment_load', 'stage', 'SBX-EB-DEHYDRO', '乙苯脱氢工段进料负荷不超过设计能力上限', null, 110, 'medium', 'warn', '乙苯脱氢工段（SBX-EB-DEHYDRO）超负荷将缩短停留时间、降低转化率并加大蒸汽消耗'],
      ['SBX-RULE-EB-ENERGY', '乙苯脱氢区蒸汽能耗约束', 'energy_constraint', 'area', 'SBX-EB', '脱氢区稀释蒸汽与过热蒸汽消耗不超过装置能耗定额上限', null, null, 'medium', 'notify', '乙苯脱氢区（SBX-EB）高水/烃比导致蒸汽消耗大，超定额提示能源管理人员关注蒸汽系统与热回收'],
      ['SBX-RULE-FORBIDDEN-TEMP-STEP', '禁止脱氢反应温度单次大幅调整', 'forbidden_adjustment', 'metric', 'sbx_eb_dehydro_temp', '禁止在无安全确认流程下单次调整 EB 脱氢反应温度设定值超过 ±10℃', -10, 10, 'high', 'block', '脱氢温度单次大幅阶跃会引发催化剂热应力与选择性/生焦速率突变，超过 ±10℃ 须先走安全确认流程'],
    ]),
    cycle_types: [
      { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 1 },
      { code: 'regen', label: '催化剂再生', applies_to_class: 'dehydrogenation_reactor', sort_order: 2 },
    ],
    prompt_domain_block:
      '【行业领域背景】本装置为苯乙烯/丁二烯联合生产线。苯乙烯段：乙苯+过热蒸汽 → 脱氢反应器（Fe-K-Cr催化）→ 冷凝分离 → 真空精馏（苯乙烯/乙苯/甲苯）。' +
      '丁二烯段：裂解C4 → NMP/DMF萃取精馏 → 脱溶剂 → 聚合级丁二烯。核心是脱氢温度/蒸汽比对转化率-选择性的权衡，以及苯乙烯精馏防聚合控制。' +
      '主要产品为聚合级苯乙烯单体与丁二烯。请结合乙苯脱氢平衡与萃取精馏机理给出分析与建议。',
    graph_nodes: nd('styrene_butadiene', [
      ['sbx-f01', 'source',         '乙苯进料口',       80,  160, 't/h',  'F-01',  'SBX-EB', 'SBX-EB-DEHYDRO',   null],
      ['sbx-f02', 'source',         '裂解C4进料口',      80,  400, 't/h',  'F-02',  'SBX-BD', 'SBX-BD-EXTRACT',   null],
      ['sbx-r101','reactor',        'EB 脱氢反应器',     320, 160, '℃',    'R-101', 'SBX-EB', 'SBX-EB-DEHYDRO',   'dehydrogenation_reactor'],
      ['sbx-e101','heat-exchanger', '脱氢产物冷凝器',    520, 160, '℃',    'E-101', 'SBX-EB', 'SBX-EB-DEHYDRO',   'heat_exchanger'],
      ['sbx-c101','fractionator',   '苯乙烯精馏塔',      720, 100, 'kPa',  'C-101', 'SBX-SM', 'SBX-SM-DIST',      'fractionator'],
      ['sbx-c102','fractionator',   '乙苯回收塔',        720, 260, '℃',    'C-102', 'SBX-SM', 'SBX-SM-DIST',      'fractionator'],
      ['sbx-t201','tower',          '丁二烯萃取精馏塔',   320, 400, '',     'T-201', 'SBX-BD', 'SBX-BD-EXTRACT',   'extractive_distillation'],
      ['sbx-c201','fractionator',   '丁二烯脱溶塔',      520, 400, '℃',    'C-201', 'SBX-BD', 'SBX-BD-EXTRACT',   'fractionator'],
      ['sbx-s01', 'sink',           '苯乙烯产品出口',    920, 100, 't/h',  'S-01',  'SBX-SM', 'SBX-SM-DIST',      null],
      ['sbx-s02', 'sink',           '丁二烯产品出口',    720, 400, 't/h',  'S-02',  'SBX-BD', 'SBX-BD-EXTRACT',   null],
      ['sbx-s03', 'sink',           '甲苯/重组分出口',   920, 260, 't/h',  'S-03',  'SBX-SM', 'SBX-SM-DIST',      null],
    ]),
    graph_edges: ed([
      ['sbxe-f01-r101',  'sbx-f01',  'sbx-r101', 'material', '乙苯+蒸汽'],
      ['sbxe-r101-e101', 'sbx-r101', 'sbx-e101', 'material', '脱氢产物'],
      ['sbxe-e101-c101', 'sbx-e101', 'sbx-c101', 'material', '冷凝液'],
      ['sbxe-c101-s01',  'sbx-c101', 'sbx-s01',  'material', '苯乙烯'],
      ['sbxe-c101-c102', 'sbx-c101', 'sbx-c102', 'material', '乙苯+甲苯'],
      ['sbxe-c102-r101', 'sbx-c102', 'sbx-r101', 'material', '回收乙苯', 1],
      ['sbxe-c102-s03',  'sbx-c102', 'sbx-s03',  'material', '甲苯/重组分'],
      ['sbxe-f02-t201',  'sbx-f02',  'sbx-t201', 'material', '裂解C4'],
      ['sbxe-t201-c201', 'sbx-t201', 'sbx-c201', 'material', '粗丁二烯+溶剂'],
      ['sbxe-c201-s02',  'sbx-c201', 'sbx-s02',  'material', '丁二烯'],
      ['sbxe-c201-t201', 'sbx-c201', 'sbx-t201', 'material', '贫溶剂回用', 1],
    ]),
    node_metrics: nm([
      ['sbx-f01', 'sbx_rm_eb_purity', 1, 1],
      ['sbx-f02', 'sbx_rm_bd_c4_content', 1, 1],
      ['sbx-r101', 'sbx_eb_dehydro_temp', 1, 1], ['sbx-r101', 'sbx_eb_dehydro_pressure', 2, 1], ['sbx-r101', 'sbx_steam_eb_ratio', 3, 1], ['sbx-r101', 'sbx_eb_conversion', 4, 1], ['sbx-r101', 'sbx_sm_selectivity', 5, 1],
      ['sbx-c101', 'sbx_sm_distill_vac', 1, 1], ['sbx-c101', 'sbx_inhibitor_dose', 2, 1],
      ['sbx-s01', 'sbx_prod_sm_purity', 1, 1],
      ['sbx-s02', 'sbx_prod_bd_purity', 1, 1],
      ['sbx-s03', 'sbx_prod_toluene_byprod', 1, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 17：大型工业发酵 Fermentation（前缀 ferm_）
// ════════════════════════════════════════════════════════════════════════════
const FERM_DICT = fd([
  ['ferm_temp', '发酵温度', '℃', 'process', 'temperature', 'high', 28, 37, '发酵罐培养温度，菌种最适生长温度窗口'],
  ['ferm_ph', '发酵 pH', '', 'process', null, 'high', 5.5, 7.5, '发酵液 pH，影响菌种代谢与产物稳定性'],
  ['ferm_do', '溶解氧 DO', '%', 'process', 'concentration', 'critical', 20, 60, '溶解氧饱和度，好氧发酵核心控制参数'],
  ['ferm_agitation', '搅拌功率', 'W/m³', 'process', null, 'medium', 500, 5000, '搅拌功率密度，影响氧传质与菌体分散'],
  ['ferm_aeration', '通气量', 'vvm', 'process', null, 'medium', 0.3, 2.0, '体积通气比（体积空气/体积培养液/分钟）'],
  ['ferm_feed_rate', '补料速率', 'g/L/h', 'process', null, 'high', 0, 15, '碳源补料速率（Fed-batch），防止底物抑制'],
  ['ferm_pressure', '罐压', 'MPa', 'process', 'pressure', 'low', 0.03, 0.1, '发酵罐正压（维持无菌环境）'],
  ['ferm_rm_glucose_conc', '补料糖浓度', 'g/L', 'raw_material', 'concentration', 'medium', 400, 700, '补料葡萄糖/糖蜜浓度'],
  ['ferm_rm_nitrogen_source', '氮源浓度', 'g/L', 'raw_material', 'concentration', 'medium', 5, 30, '硫酸铵/酵母粉等氮源浓度'],
  ['ferm_rm_sterility', '培养基灭菌 F₀', 'min', 'raw_material', null, 'high', 15, 30, '灭菌效果（121℃等效时间 F₀）'],
  ['ferm_prod_titer', '产物效价', 'g/L', 'product', 'concentration', 'critical', 0.5, 200, '产物浓度/效价，核心产出指标'],
  ['ferm_prod_purity', '产品纯度', '%', 'product', 'concentration', 'high', 95, 99.9, '精制后产品纯度'],
  ['ferm_prod_cell_density', '菌体密度 OD', '', 'intermediate', null, 'medium', 10, 200, '发酵终点菌体光密度 OD600'],
  ['ferm_prod_yield', '转化率', 'g/g', 'product', null, 'medium', 0.1, 0.5, '产物/底物质量转化率'],
]);
const FERM_PACK = {
  manifest: { pack_id: 'builtin-fermentation', pack_name: '大型工业发酵标准装置（预制模板）', industry: 'industrial_fermentation', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'fermentation' },
  payload: {
    equipment_classes: [
      { class_code: 'bioreactor', class_name: '发酵罐/生物反应器', icon: '🦠', sort_order: 160,
        attr_template: [
          { key: 'volume_m3', label: '有效容积', unit: 'm³', type: 'number', required: true },
          { key: 'impeller_type', label: '搅拌桨型式', unit: '', type: 'text', required: false },
          { key: 'sterilization_method', label: '灭菌方式', unit: '', type: 'text', required: false },
        ],
        ports: ['media_in', 'air_in', 'seed_in', 'feed_in', 'broth_out', 'exhaust_out'] },
      { class_code: 'centrifuge', class_name: '离心分离机', icon: '🌀', sort_order: 161,
        attr_template: [
          { key: 'capacity_m3h', label: '处理量', unit: 'm³/h', type: 'number', required: true },
          { key: 'separation_factor', label: '分离因素', unit: '', type: 'number', required: false },
        ],
        ports: ['broth_in', 'solids_out', 'supernatant_out'] },
    ],
    area_defs: [
      { area_code: 'FERM-PREP', area_name: '培养基制备区', area_segment: 1, sort_order: 1 },
      { area_code: 'FERM-RXN', area_name: '发酵区', area_segment: 2, sort_order: 2 },
      { area_code: 'FERM-DSP', area_name: '下游纯化区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'FERM-PREP-MEDIA', stage_name: '配料灭菌', area_code: 'FERM-PREP', sort_order: 1 },
      { stage_code: 'FERM-RXN-SEED', stage_name: '种子培养', area_code: 'FERM-RXN', sort_order: 1 },
      { stage_code: 'FERM-RXN-PROD', stage_name: '生产发酵', area_code: 'FERM-RXN', sort_order: 2 },
      { stage_code: 'FERM-DSP-HARVEST', stage_name: '收获分离', area_code: 'FERM-DSP', sort_order: 1 },
      { stage_code: 'FERM-DSP-PURIFY', stage_name: '提取纯化', area_code: 'FERM-DSP', sort_order: 2 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-FERM-CARBON', graph_node_code: 'F-01', material_name: '碳源（葡萄糖/糖蜜）', material_category: '液体原料', default_unit: 't', description: '发酵碳源', sort_order: 1,
        metrics: [ { field_code: 'ferm_rm_glucose_conc', field_name: '补料糖浓度', unit: 'g/L', sort_order: 1 } ] },
      { material_code: 'RM-FERM-NITROGEN', graph_node_code: 'F-01', material_name: '氮源（硫酸铵/酵母粉）', material_category: '固体原料', default_unit: 'kg', description: '发酵氮源', sort_order: 2,
        metrics: [ { field_code: 'ferm_rm_nitrogen_source', field_name: '氮源浓度', unit: 'g/L', sort_order: 1 } ] },
    ],
    product_defs: [
      { product_code: 'PROD-FERM-PRODUCT', graph_node_code: 'S-01', product_name: '发酵产品（氨基酸/有机酸/酶制剂/抗生素）', product_type: 'product', default_unit: 't', description: '目标发酵产品', sort_order: 1,
        metrics: [
          { field_code: 'ferm_prod_titer', field_name: '效价', unit: 'g/L', sort_order: 1 },
          { field_code: 'ferm_prod_purity', field_name: '纯度', unit: '%', sort_order: 2 },
          { field_code: 'ferm_prod_yield', field_name: '转化率', unit: 'g/g', sort_order: 3 },
        ] },
      { product_code: 'PROD-FERM-BIOMASS', graph_node_code: 'S-02', product_name: '菌体', product_type: 'intermediate', default_unit: 'kg', description: '菌体/废菌体（饲料/肥料）', sort_order: 2,
        metrics: [ { field_code: 'ferm_prod_cell_density', field_name: '菌体密度 OD', unit: '', sort_order: 1 } ] },
    ],
    field_dictionary: FERM_DICT,
    field_classification: clsFromDict(FERM_DICT, ['ferm_prod_titer']),
    industrial_limits: [
      { param_code: 'ferm_temp', param_name: '发酵温度', min_value: 20, max_value: 45, unit: '℃' },
      { param_code: 'ferm_ph', param_name: '发酵 pH', min_value: 4, max_value: 9, unit: '' },
      { param_code: 'ferm_do', param_name: '溶解氧 DO', min_value: 0, max_value: 100, unit: '%' },
      { param_code: 'ferm_pressure', param_name: '罐压', min_value: 0, max_value: 0.2, unit: 'MPa' },
      { param_code: 'ferm_agitation', param_name: '搅拌功率', min_value: 100, max_value: 8000, unit: 'W/m³' },
      { param_code: 'ferm_rm_sterility', param_name: '灭菌 F₀', min_value: 10, max_value: 60, unit: 'min' },
      { param_code: 'ferm_aeration', param_name: '通气量', min_value: 0.1, max_value: 3, unit: 'vvm' },
      { param_code: 'ferm_feed_rate', param_name: '补料速率', min_value: 0, max_value: 30, unit: 'g/L/h' },
      { param_code: 'ferm_prod_purity', param_name: '产品纯度', min_value: 90, max_value: 100, unit: '%' },
      { param_code: 'ferm_rm_glucose_conc', param_name: '补料糖浓度', min_value: 300, max_value: 800, unit: 'g/L' },
    ],
    constraint_rules: rules([
      ['FERM-RULE-TEMP', '发酵温度安全边界', 'safety_boundary', 'metric', 'ferm_temp', 'ferm_temp < 28 OR ferm_temp > 37', 28, 37, 'high', 'block', '温度偏离菌种最适窗口导致代谢异常/杂菌污染风险/产物降解，越限阻断'],
      ['FERM-RULE-DO', '溶解氧下限约束', 'parameter_limit', 'metric', 'ferm_do', 'ferm_do < 20', 20, null, 'high', 'block', '好氧发酵 DO 过低导致菌种氧饥饿/代谢途径切换/产物质量下降，越限阻断'],
      ['FERM-RULE-PRESSURE', '发酵罐压安全边界', 'safety_boundary', 'metric', 'ferm_pressure', 'ferm_pressure < 0.03 OR ferm_pressure > 0.1', 0.03, 0.1, 'high', 'block', '发酵罐须维持正压以保无菌环境，罐压过低易倒吸染菌、过高超罐体设计，越出安全边界阻断'],
      ['FERM-RULE-PH', '发酵 pH 约束', 'parameter_limit', 'metric', 'ferm_ph', 'ferm_ph < 5.5 OR ferm_ph > 7.5', 5.5, 7.5, 'high', 'warn', 'pH 偏离最适值影响酶活性与细胞膜完整性'],
      ['FERM-RULE-AGITATION', '搅拌功率限值', 'parameter_limit', 'metric', 'ferm_agitation', 'ferm_agitation < 500 OR ferm_agitation > 5000', 500, 5000, 'medium', 'warn', '搅拌功率密度影响氧传质与剪切，过低供氧不足、过高剪切损伤菌体，偏离窗口提示复核'],
      ['FERM-RULE-AERATION', '通气量限值', 'parameter_limit', 'metric', 'ferm_aeration', 'ferm_aeration < 0.3 OR ferm_aeration > 2.0', 0.3, 2.0, 'medium', 'warn', '体积通气比影响供氧与泡沫，过低 DO 难维持、过高夹带与逃液，偏离窗口提示复核'],
      ['FERM-RULE-FEED-RATE', '补料速率上限约束', 'parameter_limit', 'metric', 'ferm_feed_rate', 'ferm_feed_rate > 15', null, 15, 'medium', 'notify', '补料过快导致底物抑制/代谢溢流（乙酸积累）'],
      ['FERM-RULE-YIELD', '产物转化率下限约束', 'parameter_limit', 'metric', 'ferm_prod_yield', 'ferm_prod_yield < 0.1', 0.1, null, 'medium', 'notify', '产物/底物转化率偏低意味碳源大量用于菌体增殖或溢流代谢，抬升单耗，提示复核补料策略'],
      ['FERM-RULE-PURITY', '产品纯度下限约束', 'parameter_limit', 'metric', 'ferm_prod_purity', 'ferm_prod_purity < 95', 95, null, 'high', 'warn', '精制后产品纯度偏低不达标，提示复核下游提取纯化（离心/膜/层析/结晶）操作'],
      ['FERM-RULE-STERILITY', '灭菌 F₀ 下限约束', 'raw_material_constraint', 'metric', 'ferm_rm_sterility', 'ferm_rm_sterility < 15', 15, null, 'high', 'warn', '灭菌不彻底引发染菌（倒罐），F₀ 须 ≥15min'],
      ['FERM-RULE-GLUCOSE-CONC', '补料糖浓度限值', 'raw_material_constraint', 'metric', 'ferm_rm_glucose_conc', 'ferm_rm_glucose_conc < 400 OR ferm_rm_glucose_conc > 700', 400, 700, 'low', 'notify', '补料糖浓度偏离将影响补料体积与底物控制精度，提示复核配料'],
      ['FERM-RULE-NITROGEN', '氮源浓度限值', 'raw_material_constraint', 'metric', 'ferm_rm_nitrogen_source', 'ferm_rm_nitrogen_source < 5 OR ferm_rm_nitrogen_source > 30', 5, 30, 'low', 'notify', '氮源浓度影响菌体生长与产物合成的碳氮平衡，偏离窗口提示复核培养基配方'],
      ['FERM-RULE-CELL-DENSITY', '菌体密度下限约束', 'parameter_limit', 'metric', 'ferm_prod_cell_density', 'ferm_prod_cell_density < 10', 10, null, 'low', 'notify', '发酵终点菌体密度（OD）偏低意味生长不足或染菌，提示复核种子质量与培养条件'],
      ['FERM-RULE-PROD-LOAD', '生产发酵工段处理负荷约束', 'equipment_load', 'stage', 'FERM-RXN-PROD', '生产发酵工段投料/通气负荷不超过发酵罐设计能力上限', null, 110, 'medium', 'warn', '生产发酵工段（FERM-RXN-PROD）超负荷将使供氧/撤热不足、DO 难维持并加剧泡沫'],
      ['FERM-RULE-AERATION-ENERGY', '发酵区通气搅拌能耗约束', 'energy_constraint', 'area', 'FERM-RXN', '发酵区空压/搅拌电耗不超过装置能耗定额上限', null, null, 'medium', 'notify', '发酵区（FERM-RXN）通气与搅拌是主要电耗单元，超定额提示能源管理人员关注供氧效率'],
      ['FERM-RULE-FORBIDDEN-TEMP-STEP', '禁止发酵温度单次大幅调整', 'forbidden_adjustment', 'metric', 'ferm_temp', '禁止在无工艺确认下单次调整发酵温度设定值超过 ±2℃', -2, 2, 'high', 'block', '发酵温度对菌种代谢极敏感，单次大幅阶跃会冲击菌群活性与产物合成，超过 ±2℃ 须先走工艺确认流程'],
    ]),
    cycle_types: [
      { code: 'batch', label: '发酵批次', applies_to_class: 'bioreactor', sort_order: 1 },
      { code: 'campaign', label: '运行周期', applies_to_class: null, sort_order: 2 },
    ],
    prompt_domain_block:
      '【行业领域背景】本装置为大型工业发酵生产线（培养基配料灭菌 → 种子罐逐级放大 → 生产发酵罐（Fed-batch补料）→ 离心/膜分离收获 → 提取/层析/结晶纯化）。' +
      '核心是发酵温度、pH、溶解氧(DO)、补料策略对菌种代谢与产物效价的影响。' +
      '主要产品因菌种而异（氨基酸/有机酸/酶/抗生素）。请结合微生物代谢工程与补料分批策略给出分析与建议。',
    graph_nodes: nd('fermentation', [
      ['ferm-f01', 'source',         '培养基配料罐',    80,  200, 'm³',    'F-01',  'FERM-PREP', 'FERM-PREP-MEDIA',   null],
      ['ferm-f02', 'source',         '补料罐',          80,  400, 'g/L/h', 'F-02',  'FERM-RXN',  'FERM-RXN-PROD',     null],
      ['ferm-st01','furnace',        '灭菌器',          280, 200, '℃',     'ST-01', 'FERM-PREP', 'FERM-PREP-MEDIA',   null],
      ['ferm-r001','reactor',        '种子罐',          480, 120, '',       'R-001', 'FERM-RXN',  'FERM-RXN-SEED',     'bioreactor'],
      ['ferm-r101','reactor',        '生产发酵罐',      680, 260, '',       'R-101', 'FERM-RXN',  'FERM-RXN-PROD',     'bioreactor'],
      ['ferm-v101','unit',           '离心机',          900, 200, '',       'V-101', 'FERM-DSP',  'FERM-DSP-HARVEST',  'centrifuge'],
      ['ferm-c101','tower',          '提取/层析柱',      1100,200, '',       'C-101', 'FERM-DSP',  'FERM-DSP-PURIFY',   null],
      ['ferm-sp01','sample',         '成品采样点',       1100,400, null,     'SP-01', 'FERM-DSP',  'FERM-DSP-PURIFY',   null],
      ['ferm-s01', 'sink',           '产品出口',        1300,200, 'kg/h',  'S-01',  'FERM-DSP',  'FERM-DSP-PURIFY',   null],
      ['ferm-s02', 'sink',           '废菌体出口',      900, 400, 'kg/h',  'S-02',  'FERM-DSP',  'FERM-DSP-HARVEST',  null],
    ]),
    graph_edges: ed([
      ['ferme-f01-st01', 'ferm-f01',  'ferm-st01', 'material', '培养基'],
      ['ferme-st01-r001','ferm-st01', 'ferm-r001', 'material', '灭菌培养基'],
      ['ferme-r001-r101','ferm-r001', 'ferm-r101', 'material', '种子液'],
      ['ferme-f02-r101', 'ferm-f02',  'ferm-r101', 'material', '补料'],
      ['ferme-r101-v101','ferm-r101', 'ferm-v101', 'material', '发酵液'],
      ['ferme-v101-c101','ferm-v101', 'ferm-c101', 'material', '上清液/菌体'],
      ['ferme-v101-s02', 'ferm-v101', 'ferm-s02',  'material', '废菌体'],
      ['ferme-c101-sp01','ferm-c101', 'ferm-sp01', 'material', '纯化产品采样'],
      ['ferme-sp01-s01', 'ferm-sp01', 'ferm-s01',  'material', '精制产品'],
    ]),
    node_metrics: nm([
      ['ferm-f01', 'ferm_rm_glucose_conc', 1, 1], ['ferm-f01', 'ferm_rm_nitrogen_source', 2, 1],
      ['ferm-st01', 'ferm_rm_sterility', 1, 1],
      ['ferm-r101', 'ferm_temp', 1, 1], ['ferm-r101', 'ferm_ph', 2, 1], ['ferm-r101', 'ferm_do', 3, 1], ['ferm-r101', 'ferm_agitation', 4, 1], ['ferm-r101', 'ferm_aeration', 5, 1], ['ferm-r101', 'ferm_feed_rate', 6, 1], ['ferm-r101', 'ferm_pressure', 7, 1],
      ['ferm-v101', 'ferm_prod_cell_density', 1, 1],
      ['ferm-sp01', 'ferm_prod_titer', 1, 1], ['ferm-sp01', 'ferm_prod_yield', 2, 1],
      ['ferm-s01', 'ferm_prod_purity', 1, 1],
    ]),
  },
};

// ════════════════════════════════════════════════════════════════════════════
// 包 18：空分装置 ASU Air Separation Unit（前缀 asu_）
// ════════════════════════════════════════════════════════════════════════════
const ASU_DICT = fd([
  ['asu_mac_discharge_press', '主空压机出口压力', 'MPa', 'process', 'pressure', 'high', 0.5, 0.7, '主空压机出口压力'],
  ['asu_mac_outlet_temp', '主空压机出口温度', '℃', 'process', 'temperature', 'medium', 30, 50, '主空压机出口温度'],
  ['asu_ms_inlet_temp', '分子筛吸附温度', '℃', 'process', 'temperature', 'medium', 5, 25, '分子筛纯化器进气温度'],
  ['asu_ms_co2_outlet', '分子筛出口 CO₂', 'μg/g', 'process', 'concentration', 'high', 0, 1, '分子筛出口 CO₂ 残余（须＜1ppm 防冻堵）'],
  ['asu_main_he_cold_end_dt', '主换热器冷端温差', '℃', 'process', 'temperature', 'high', 1, 5, '主换热器冷端温差（ΔT），决定冷量利用效率'],
  ['asu_upper_col_pressure', '上塔操作压力', 'MPa', 'process', 'pressure', 'high', 0.12, 0.16, '上塔（低压塔）操作压力'],
  ['asu_lower_col_pressure', '下塔操作压力', 'MPa', 'process', 'pressure', 'high', 0.5, 0.6, '下塔（高压塔）操作压力'],
  ['asu_liquid_level_main_cond', '主冷凝蒸发器液位', '%', 'process', null, 'critical', 40, 70, '主冷液位，过低致空侧碳氢浓缩有爆炸风险'],
  ['asu_expander_efficiency', '膨胀机效率', '%', 'process', null, 'medium', 78, 90, '透平膨胀机等熵效率'],
  ['asu_rm_air_temp', '大气温度', '℃', 'raw_material', 'temperature', 'low', -30, 45, '进气大气温度'],
  ['asu_rm_air_humidity', '大气相对湿度', '%', 'raw_material', 'concentration', 'low', 10, 100, '大气相对湿度'],
  ['asu_prod_o2_purity', '氧气纯度', '%', 'product', 'concentration', 'high', 99.5, 99.8, '产品氧气纯度'],
  ['asu_prod_n2_purity', '氮气纯度', '%', 'product', 'concentration', 'high', 99.99, 99.999, '产品氮气纯度'],
  ['asu_prod_ar_purity', '氩气纯度', '%', 'product', 'concentration', 'high', 99.99, 99.999, '产品氩气纯度'],
  ['asu_prod_o2_flow', '氧气产量', 'Nm³/h', 'product', null, 'medium', 5000, 80000, '氧气产量（装置规模）'],
  ['asu_specific_power', '比能耗', 'kWh/Nm³O₂', 'process', null, 'medium', 0.35, 0.50, '吨氧比电耗，核心能效指标'],
]);
const ASU_PACK = {
  manifest: { pack_id: 'builtin-air-separation', pack_name: '空分装置 ASU 标准装置（预制模板）', industry: 'air_separation', version: '1.0.0', created_by: 'CogniGraph 预制', schema_version: 1, process_code: 'air_separation' },
  payload: {
    equipment_classes: [
      { class_code: 'main_air_compressor', class_name: '主空压机', icon: '🌀', sort_order: 170,
        attr_template: [
          { key: 'design_flow_nm3h', label: '设计流量', unit: 'Nm³/h', type: 'number', required: true },
          { key: 'stage_count', label: '级数', unit: '级', type: 'number', required: false },
        ],
        ports: ['air_in', 'compressed_air_out'] },
      { class_code: 'cold_box', class_name: '冷箱（精馏塔系统）', icon: '❄️', sort_order: 171,
        attr_template: [
          { key: 'upper_col_trays', label: '上塔理论板数', unit: '块', type: 'number', required: false },
          { key: 'lower_col_trays', label: '下塔理论板数', unit: '块', type: 'number', required: false },
        ],
        ports: ['process_air_in', 'go2_out', 'gn2_out', 'gar_out', 'waste_n2_out'] },
    ],
    area_defs: [
      { area_code: 'ASU-COMP', area_name: '压缩净化区', area_segment: 1, sort_order: 1 },
      { area_code: 'ASU-COLD', area_name: '冷箱精馏区', area_segment: 2, sort_order: 2 },
      { area_code: 'ASU-PROD', area_name: '产品储存输送区', area_segment: 3, sort_order: 3 },
    ],
    stage_defs: [
      { stage_code: 'ASU-COMP-MAC', stage_name: '空气压缩', area_code: 'ASU-COMP', sort_order: 1 },
      { stage_code: 'ASU-COMP-MS', stage_name: '分子筛纯化', area_code: 'ASU-COMP', sort_order: 2 },
      { stage_code: 'ASU-COLD-DIST', stage_name: '低温精馏', area_code: 'ASU-COLD', sort_order: 1 },
      { stage_code: 'ASU-PROD-STORE', stage_name: '产品储配', area_code: 'ASU-PROD', sort_order: 1 },
    ],
    raw_material_catalog: [
      { material_code: 'RM-ASU-AIR', graph_node_code: 'F-01', material_name: '大气', material_category: '气体原料', default_unit: 'Nm³', description: '环境空气', sort_order: 1,
        metrics: [
          { field_code: 'asu_rm_air_temp', field_name: '大气温度', unit: '℃', sort_order: 1 },
          { field_code: 'asu_rm_air_humidity', field_name: '相对湿度', unit: '%', sort_order: 2 },
        ] },
    ],
    product_defs: [
      { product_code: 'PROD-ASU-O2', graph_node_code: 'S-01', product_name: '氧气', product_type: 'product', default_unit: 'Nm³', description: '产品氧气', sort_order: 1,
        metrics: [ { field_code: 'asu_prod_o2_purity', field_name: '氧气纯度', unit: '%', sort_order: 1 }, { field_code: 'asu_prod_o2_flow', field_name: '产量', unit: 'Nm³/h', sort_order: 2 } ] },
      { product_code: 'PROD-ASU-N2', graph_node_code: 'S-02', product_name: '氮气', product_type: 'product', default_unit: 'Nm³', description: '产品氮气', sort_order: 2,
        metrics: [ { field_code: 'asu_prod_n2_purity', field_name: '氮气纯度', unit: '%', sort_order: 1 } ] },
      { product_code: 'PROD-ASU-AR', graph_node_code: 'S-03', product_name: '氩气', product_type: 'product', default_unit: 'Nm³', description: '产品氩气', sort_order: 3,
        metrics: [ { field_code: 'asu_prod_ar_purity', field_name: '氩气纯度', unit: '%', sort_order: 1 } ] },
    ],
    field_dictionary: ASU_DICT,
    field_classification: clsFromDict(ASU_DICT, ['asu_liquid_level_main_cond']),
    industrial_limits: [
      { param_code: 'asu_mac_discharge_press', param_name: '主空压机出口压力', min_value: 0.4, max_value: 0.9, unit: 'MPa' },
      { param_code: 'asu_ms_co2_outlet', param_name: '分子筛出口 CO₂', min_value: 0, max_value: 5, unit: 'μg/g' },
      { param_code: 'asu_main_he_cold_end_dt', param_name: '主换热器冷端温差', min_value: 0.5, max_value: 8, unit: '℃' },
      { param_code: 'asu_upper_col_pressure', param_name: '上塔操作压力', min_value: 0.10, max_value: 0.20, unit: 'MPa' },
      { param_code: 'asu_liquid_level_main_cond', param_name: '主冷凝蒸发器液位', min_value: 30, max_value: 80, unit: '%' },
      { param_code: 'asu_specific_power', param_name: '比能耗', min_value: 0.30, max_value: 0.60, unit: 'kWh/Nm³O₂' },
      { param_code: 'asu_lower_col_pressure', param_name: '下塔操作压力', min_value: 0.4, max_value: 0.7, unit: 'MPa' },
      { param_code: 'asu_mac_outlet_temp', param_name: '主空压机出口温度', min_value: 20, max_value: 60, unit: '℃' },
      { param_code: 'asu_ms_inlet_temp', param_name: '分子筛吸附温度', min_value: 0, max_value: 35, unit: '℃' },
      { param_code: 'asu_expander_efficiency', param_name: '膨胀机效率', min_value: 60, max_value: 95, unit: '%' },
    ],
    constraint_rules: rules([
      ['ASU-RULE-MAIN-COND-LEVEL', '主冷液位安全边界', 'safety_boundary', 'metric', 'asu_liquid_level_main_cond', 'asu_liquid_level_main_cond < 40 OR asu_liquid_level_main_cond > 70', 40, 70, 'high', 'block', '主冷液位过低导致空侧碳氢浓缩有爆炸风险（历史重大事故根因），过高液氧溢出，越限立即阻断'],
      ['ASU-RULE-MS-CO2', '分子筛出口 CO₂ 约束', 'safety_boundary', 'metric', 'asu_ms_co2_outlet', 'asu_ms_co2_outlet > 1', null, 1, 'high', 'block', 'CO₂ 残余超标在冷箱结冰堵塞换热器/分馏塔，引发重大安全事故，越限阻断'],
      ['ASU-RULE-MAC-PRESS', '主空压机出口压力安全边界', 'safety_boundary', 'metric', 'asu_mac_discharge_press', 'asu_mac_discharge_press < 0.5 OR asu_mac_discharge_press > 0.7', 0.5, 0.7, 'high', 'block', '主空压机出口压力关联精馏塔工况与设备承压安全，越出设计安全边界须阻断并人工复核'],
      ['ASU-RULE-LOWER-COL-PRESS', '下塔操作压力安全边界', 'safety_boundary', 'metric', 'asu_lower_col_pressure', 'asu_lower_col_pressure < 0.5 OR asu_lower_col_pressure > 0.6', 0.5, 0.6, 'high', 'block', '下塔（高压塔）压力决定全塔工况与主冷温差，越出安全边界将扰动精馏分离与主冷安全，须阻断'],
      ['ASU-RULE-UPPER-COL-PRESS', '上塔操作压力限值', 'parameter_limit', 'metric', 'asu_upper_col_pressure', 'asu_upper_col_pressure < 0.12 OR asu_upper_col_pressure > 0.16', 0.12, 0.16, 'medium', 'warn', '上塔（低压塔）压力影响氧氮分离精度与产品纯度，偏离窗口提示复核塔工况'],
      ['ASU-RULE-MAC-OUTLET-TEMP', '主空压机出口温度限值', 'parameter_limit', 'metric', 'asu_mac_outlet_temp', 'asu_mac_outlet_temp < 30 OR asu_mac_outlet_temp > 50', 30, 50, 'medium', 'warn', '主空压机出口温度偏高增加预冷/分子筛负荷，偏离窗口提示复核级间冷却'],
      ['ASU-RULE-MS-INLET-TEMP', '分子筛吸附温度限值', 'parameter_limit', 'metric', 'asu_ms_inlet_temp', 'asu_ms_inlet_temp < 5 OR asu_ms_inlet_temp > 25', 5, 25, 'medium', 'warn', '分子筛进气温度过高降低 CO₂/H₂O 吸附容量、缩短再生周期，偏离窗口提示复核预冷'],
      ['ASU-RULE-COLD-END-DT', '主换热器冷端温差约束', 'parameter_limit', 'metric', 'asu_main_he_cold_end_dt', 'asu_main_he_cold_end_dt > 5', null, 5, 'medium', 'warn', '冷端温差过大意味冷量损失增加、比能耗上升'],
      ['ASU-RULE-EXPANDER-EFF', '膨胀机效率下限约束', 'parameter_limit', 'metric', 'asu_expander_efficiency', 'asu_expander_efficiency < 78', 78, null, 'low', 'notify', '透平膨胀机等熵效率偏低意味制冷量不足、需补充冷量，抬升比能耗，提示检修膨胀机'],
      ['ASU-RULE-O2-PURITY', '氧气纯度约束', 'parameter_limit', 'metric', 'asu_prod_o2_purity', 'asu_prod_o2_purity < 99.5', 99.5, null, 'high', 'warn', '氧气纯度不达标影响下游用户（气化/焊接/医用）'],
      ['ASU-RULE-N2-PURITY', '氮气纯度下限约束', 'parameter_limit', 'metric', 'asu_prod_n2_purity', 'asu_prod_n2_purity < 99.99', 99.99, null, 'high', 'warn', '氮气纯度不达标（含氧偏高）影响下游保护气/化工用户，提示复核上塔回流与抽口'],
      ['ASU-RULE-AR-PURITY', '氩气纯度下限约束', 'parameter_limit', 'metric', 'asu_prod_ar_purity', 'asu_prod_ar_purity < 99.99', 99.99, null, 'medium', 'notify', '氩气纯度不达标影响高端用户（电子/焊接），提示复核粗氩/精氩塔操作'],
      ['ASU-RULE-SPECIFIC-POWER', '比能耗上限约束', 'parameter_limit', 'metric', 'asu_specific_power', 'asu_specific_power > 0.50', null, 0.50, 'medium', 'notify', '比能耗超出设计值意味系统效率下降，须检查膨胀机/换热器性能'],
      ['ASU-RULE-AIR-HUMIDITY', '大气相对湿度约束', 'raw_material_constraint', 'metric', 'asu_rm_air_humidity', 'asu_rm_air_humidity > 90', null, 90, 'low', 'notify', '大气相对湿度过高增加预冷与分子筛除水负荷、缩短再生周期，提示关注季节性工况调整'],
      ['ASU-RULE-COMP-LOAD', '空气压缩工段处理负荷约束', 'equipment_load', 'stage', 'ASU-COMP-MAC', '空气压缩工段进气负荷不超过主空压机设计能力上限', null, 110, 'medium', 'warn', '空气压缩工段（ASU-COMP-MAC）超负荷将抬高出口温度/压力并扰动下游精馏工况'],
      ['ASU-RULE-COMP-ENERGY', '压缩区电耗约束', 'energy_constraint', 'area', 'ASU-COMP', '压缩区电耗不超过装置能耗定额上限', null, null, 'medium', 'notify', '压缩区（ASU-COMP）主空压机是空分装置主导电耗单元，电耗超定额提示能源管理人员关注'],
      ['ASU-RULE-FORBIDDEN-LOWER-COL-STEP', '禁止下塔压力单次大幅调整', 'forbidden_adjustment', 'metric', 'asu_lower_col_pressure', '禁止在无安全确认流程下单次调整下塔操作压力超过 ±0.05MPa', -0.05, 0.05, 'high', 'block', '下塔压力单次大幅阶跃会扰动全塔物料/热平衡与主冷温差，影响主冷安全，超过 ±0.05MPa 须先走安全确认流程'],
    ]),
    cycle_types: [ { code: 'campaign', label: '连续运行周期', applies_to_class: null, sort_order: 1 } ],
    prompt_domain_block:
      '【行业领域背景】本装置为空分（ASU）生产线（大气→过滤→主空压机压缩→预冷→分子筛纯化（除 CO₂/H₂O）→主换热器深冷→双塔低温精馏→产品气/液出装置）。' +
      '核心是精馏塔上下塔压力/回流比、主冷液位安全（防碳氢浓缩爆炸）、分子筛再生周期与主换热器冷端温差对能效的影响。' +
      '主要产品为氧气、氮气、氩气。请结合空气低温精馏原理与主冷安全控制给出分析与建议。',
    graph_nodes: nd('air_separation', [
      ['asu-f01',  'source',         '大气进气口',       80,  240, 'Nm³/h', 'F-01',  'ASU-COMP', 'ASU-COMP-MAC',   null],
      ['asu-k101', 'unit',           '主空压机',         280, 240, 'MPa',   'K-101', 'ASU-COMP', 'ASU-COMP-MAC',   'main_air_compressor'],
      ['asu-ms01', 'tower',          '分子筛纯化器',     480, 240, '',       'MS-01', 'ASU-COMP', 'ASU-COMP-MS',    null],
      ['asu-he01', 'heat-exchanger', '主换热器',         680, 180, '℃',     'HE-01', 'ASU-COLD', 'ASU-COLD-DIST',  'heat_exchanger'],
      ['asu-ex01', 'unit',           '透平膨胀机',       680, 380, '',       'EX-01', 'ASU-COLD', 'ASU-COLD-DIST',  null],
      ['asu-cb01', 'fractionator',   '精馏冷箱（双塔）', 900, 240, 'MPa',   'CB-01', 'ASU-COLD', 'ASU-COLD-DIST',  'cold_box'],
      ['asu-s01',  'sink',           '氧气出口',        1120, 120, 'Nm³/h', 'S-01',  'ASU-PROD', 'ASU-PROD-STORE', null],
      ['asu-s02',  'sink',           '氮气出口',        1120, 240, 'Nm³/h', 'S-02',  'ASU-PROD', 'ASU-PROD-STORE', null],
      ['asu-s03',  'sink',           '氩气出口',        1120, 360, 'Nm³/h', 'S-03',  'ASU-PROD', 'ASU-PROD-STORE', null],
      ['asu-s04',  'sink',           '废氮排放口',       900, 440, 'Nm³/h', 'S-04',  'ASU-COLD', 'ASU-COLD-DIST',  null],
    ]),
    graph_edges: ed([
      ['asue-f01-k101',  'asu-f01',  'asu-k101', 'material', '大气'],
      ['asue-k101-ms01', 'asu-k101', 'asu-ms01', 'material', '压缩空气'],
      ['asue-ms01-he01', 'asu-ms01', 'asu-he01', 'material', '净化空气'],
      ['asue-he01-ex01', 'asu-he01', 'asu-ex01', 'material', '部分高压空气→膨胀制冷'],
      ['asue-he01-cb01', 'asu-he01', 'asu-cb01', 'material', '冷空气入塔'],
      ['asue-ex01-cb01', 'asu-ex01', 'asu-cb01', 'energy',   '膨胀冷量'],
      ['asue-cb01-s01',  'asu-cb01', 'asu-s01',  'material', '产品氧气'],
      ['asue-cb01-s02',  'asu-cb01', 'asu-s02',  'material', '产品氮气'],
      ['asue-cb01-s03',  'asu-cb01', 'asu-s03',  'material', '产品氩气'],
      ['asue-cb01-s04',  'asu-cb01', 'asu-s04',  'material', '废氮'],
      ['asue-cb01-he01', 'asu-cb01', 'asu-he01', 'energy',   '返流冷量回收', 1],
    ]),
    node_metrics: nm([
      ['asu-f01', 'asu_rm_air_temp', 1, 1], ['asu-f01', 'asu_rm_air_humidity', 2, 1],
      ['asu-k101', 'asu_mac_discharge_press', 1, 1], ['asu-k101', 'asu_mac_outlet_temp', 2, 1], ['asu-k101', 'asu_specific_power', 3, 1],
      ['asu-ms01', 'asu_ms_inlet_temp', 1, 1], ['asu-ms01', 'asu_ms_co2_outlet', 2, 1],
      ['asu-he01', 'asu_main_he_cold_end_dt', 1, 1],
      ['asu-ex01', 'asu_expander_efficiency', 1, 1],
      ['asu-cb01', 'asu_upper_col_pressure', 1, 1], ['asu-cb01', 'asu_lower_col_pressure', 2, 1], ['asu-cb01', 'asu_liquid_level_main_cond', 3, 1],
      ['asu-s01', 'asu_prod_o2_purity', 1, 1], ['asu-s01', 'asu_prod_o2_flow', 2, 1],
      ['asu-s02', 'asu_prod_n2_purity', 1, 1],
      ['asu-s03', 'asu_prod_ar_purity', 1, 1],
    ]),
  },
};

// ── 注：node_metrics.field_code 全局唯一——同一 field_code 只能绑定到一个节点。
//    上方 ec-c301 与 ec-s01 都想展示乙烯纯度，但 ec_prod_ethylene_purity 只能绑定一次。
//    去重保护：每个 field_code 仅保留首次出现的绑定，避免导入时 UNIQUE/唯一性冲突。
function dedupeMetricsByField(pack) {
  const seen = new Set();
  pack.payload.node_metrics = pack.payload.node_metrics.filter((m) => {
    if (seen.has(m.field_code)) return false;
    seen.add(m.field_code);
    return true;
  });
}

/**
 * D2：为每个预制工艺包补一条 `expression_rules` 跨字段比较示例。
 *
 * 这 18 个包（针状焦内置工艺不在此列，其专属 3~5 条示例见 industry-pack-service.ts 的
 * BUILTIN_NEEDLE_COKE_PACK）没有专属工艺机理复核，不适合像针状焦那样手写"真实可用"的
 * 因果判据；这里按各包自带 field_dictionary 的 `safe_range_min/max` 取跨度最大的一对
 * process 类字段，生成"高位字段 > 低位字段"的跨字段比较示例——数值上一定与两个字段各自
 * 声明的安全区间自洽，`severity='soft'` + `enabled=0`，仅作为"这里能配置表达式约束"的
 * 样板，不代表已核实的工艺因果关系，用户仍需按本厂实际机理复核后再启用。
 */
function applyDemoExpressionRule(pack) {
  const dict = (pack.payload.field_dictionary || [])
    .filter((f) => f.field_category === 'process' && typeof f.safe_range_min === 'number' && typeof f.safe_range_max === 'number');
  if (dict.length < 2) return; // 没有两个可用字段就不杜撰
  const sorted = dict.slice().sort((a, b) => a.safe_range_min - b.safe_range_min);
  const low = sorted[0];
  const high = sorted[sorted.length - 1];
  if (low.field_code === high.field_code) return;
  pack.payload.expression_rules = [{
    name: `演示·${high.field_name}应高于${low.field_name}`,
    process_code: pack.manifest.process_code,
    severity: 'soft',
    enabled: 0,
    expr_json: { t: 'bin', op: '>', l: { t: 'field', code: high.field_code }, r: { t: 'field', code: low.field_code } },
  }];
}

function assertBootstrapTemplate(pack) {
  const p = pack.payload;
  const econ = p.economics || {};
  const pc = pack.manifest.process_code;
  if (!(econ.items || []).length || !(econ.field_links || []).length) {
    throw new Error(`${pc} 缺少经济条目或字段绑定`);
  }
  if (!((econ.carbon_factors || []).length >= 3)) {
    throw new Error(`${pc} 缺少公开碳因子口径`);
  }
  const levels = p.scaleup_template && p.scaleup_template.levels || [];
  if (!['lab', 'pilot', 'prod'].every((level) => levels.some((row) => row.level === level))) {
    throw new Error(`${pc} 缺少 lab/pilot/prod 放大模板`);
  }
  const text = JSON.stringify(p);
  if (/unit_price|econ_price_books|econ_prices/.test(text)) {
    throw new Error(`${pc} 行业包不得包含价格账套或单价`);
  }
}

const PACKS = [
  { file: 'fcc.cgpack', pack: FCC_PACK },
  { file: 'ethylene-cracking.cgpack', pack: EC_PACK },
  { file: 'catalytic-reforming.cgpack', pack: CRF_PACK },
  { file: 'aromatics-extraction.cgpack', pack: ARX_PACK },
  { file: 'hydrocracking.cgpack', pack: HC_PACK },
  { file: 'alkylation.cgpack', pack: ALK_PACK },
  { file: 'ammonia-synthesis.cgpack', pack: NH3_PACK },
  { file: 'methanol-to-olefins.cgpack', pack: MTO_PACK },
  { file: 'coal-gasification.cgpack', pack: CG_PACK },
  { file: 'pta-oxidation.cgpack', pack: PTA_PACK },
  { file: 'li-battery-precursor.cgpack', pack: LBP_PACK },
  { file: 'chlor-alkali.cgpack', pack: CA_PACK },
  { file: 'polyolefin-grade.cgpack', pack: POLY_PACK },
  { file: 'sulfur-recovery.cgpack', pack: SRU_PACK },
  { file: 'silicone-monomer.cgpack', pack: SI_PACK },
  { file: 'styrene-butadiene.cgpack', pack: SBX_PACK },
  { file: 'fermentation.cgpack', pack: FERM_PACK },
  { file: 'air-separation.cgpack', pack: ASU_PACK },
];

function main() {
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const { file, pack } of PACKS) {
    applyBootstrapEconomicsAndScaleup(pack);
    applySteadyStateKeys(pack.payload, pack.manifest.process_code);
    if (pack.manifest.process_code === 'fcc') applyFccLabMethods(pack.payload);   // V6.8 S3-1：化验方法与重复性参考值
    dedupeMetricsByField(pack);
    applyDemoExpressionRule(pack);
    applyConstraintBindings(file, pack.payload);   // V6.8 H18：禁调类约束规则的结构化绑定
    assertBootstrapTemplate(pack);
    const text = serializePack(pack);
    const dest = path.join(OUT_DIR, file);
    fs.writeFileSync(dest, text, 'utf-8');
    const p = pack.payload;
    console.log(`✓ ${file}  [${pack.manifest.process_code}]  ` +
      `节点${(p.graph_nodes||[]).length} 边${(p.graph_edges||[]).length} 测点${(p.node_metrics||[]).length} ` +
      `字段${(p.field_dictionary||[]).length} 经济条目${(p.economics.items||[]).length} 约束${(p.constraint_rules||[]).length} ` +
      `表达式${(p.expression_rules||[]).length}`);
  }
  console.log(`\n已生成 ${PACKS.length} 个预制工艺包 → ${OUT_DIR}`);
}

main();
