'use strict';
/**
 * build-needle-coke-demo-pack.js — O6 针状焦演示工艺包生成器
 *
 * 把「出厂已 seed 的 needle_coke 工艺 + G4/G5 演示经济/放大种子」经 exportDemoPack 导出为
 * resources/industry-packs/needle-coke-demo.cgpack（含 D2 economics/scaleup 段，结构性排除价格）。
 *
 * 运行：先 `npm run build`，再 `npx electron scripts/build-needle-coke-demo-pack.js`。
 * 在临时 userData 里全新初始化一个库（触发完整 seed 链），导出后落盘、退出。
 */
const { app } = require('electron');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { generatedPackOutputDir, hardenPackPayload } = require('./lib/pack-hardening');
const { applyConstraintBindings } = require('./lib/constraint-bindings');

const R = path.join(__dirname, '..');
const outDir = generatedPackOutputDir(process.argv.slice(2), path.join(R, 'resources', 'industry-packs'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gzt_demo_pack_'));
app.setPath('userData', tmp);

app.whenReady().then(() => {
  const dbMod = require(path.join(R, 'dist/main/database'));
  const { exportDemoPack, serializePack } = require(path.join(R, 'dist/services/industry-pack-service'));
  try {
    const pack = exportDemoPack(dbMod.initDatabase(path.join(tmp, 'gen.db')));
    pack.manifest.version = '1.0.1';
    // V6.7 J16：演示包同样预设稳态判定关键字段。它由种子库导出，而种子库里
    // is_steady_key 全为 0，装配后走到「稳态与对齐」必然卡住（与 18 个预制包同病）。
    const { applySteadyStateKeys } = require(path.join(R, 'scripts/lib/steady-state-keys'));
    const steadyKeys = applySteadyStateKeys(pack.payload, pack.manifest.process_code);
    console.log('[demo-pack] steady_keys=%d %s', steadyKeys.length, steadyKeys.join(','));
    const boundCount = bindDemoEconomicsFields(pack.payload);
    console.log('[demo-pack] economics_bindings=%d', boundCount);
    applyConstraintBindings('needle-coke-demo.cgpack', pack.payload);
    hardenPackPayload('needle-coke-demo', pack.payload, pack.manifest.process_code);
    const text = serializePack(pack);
    fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, 'needle-coke-demo.cgpack');
    fs.writeFileSync(outFile, text, 'utf-8');

    const p = pack.payload;
    const econ = p.economics || {};
    console.log('[demo-pack] written', outFile);
    console.log('[demo-pack] nodes=%d edges=%d dict=%d rules=%d limits=%d',
      (p.graph_nodes || []).length, (p.graph_edges || []).length, (p.field_dictionary || []).length,
      (p.constraint_rules || []).length, (p.industrial_limits || []).length);
    console.log('[demo-pack] econ.items=%d carbon=%d links=%d scaleup.levels=%d',
      (econ.items || []).length, (econ.carbon_factors || []).length, (econ.field_links || []).length,
      (p.scaleup_template && p.scaleup_template.levels || []).length);
    console.log('[demo-pack] PRICE_LEAK=%s', /econ_price|price_book|unit_price/.test(text));

    return 0;
  } finally {
    dbMod.closeDatabase();
  }
}).then((code) => {
  fs.rmSync(tmp, { recursive: true, force: true });
  app.exit(code);
}).catch((error) => {
  console.error('[demo-pack]', error);
  app.exit(1);
});

/**
 * V6.7 J13/J16：把演示包的经济核算字段绑到图谱节点上。
 *
 * 与 18 个预制包同病：原料用量 / 产品产出量 / 公用工程消耗这三类字段在字典里有、
 * 却没有任何 `node_metrics` 绑定 ⇒ 映射版本发布时报 SOURCE_MAPPING_FIELD_UNBOUND ⇒
 * 对应位号的数据永远导不进来。18 个包由 `build-industry-packs.js` 的生成规则统一修好，
 * 演示包是从**种子库**导出的、不走那条路径，故在这里按同一原则补上。
 *
 * 绑定依据与 18 个包一致：进料量绑进料口、产出量绑产品出口、公用工程绑装置级边界节点。
 * 公用工程节点为新增——装置级消耗不属于任何单台设备，而做物料/能耗平衡本就需要装置边界；
 * 它必须连一条 energy 边，因为本仓库所有预制包都没有孤立节点（图谱连通是既有约定）。
 */
function bindDemoEconomicsFields(payload) {
  const nodes = payload.graph_nodes || (payload.graph_nodes = []);
  const edges = payload.graph_edges || (payload.graph_edges = []);
  const metrics = payload.node_metrics || (payload.node_metrics = []);
  const byCode = new Map(nodes.map((n) => [n.node_code, n]));
  const bound = new Set(metrics.map((m) => m.field_code));

  // 装置级公用工程接入节点（若尚不存在）
  if (!byCode.has('U-01')) {
    const xs = nodes.map((n) => n.x).filter((v) => typeof v === 'number');
    const ys = nodes.map((n) => n.y).filter((v) => typeof v === 'number');
    const utility = {
      node_id: 'nc-u01', node_type: 'utility', display_name: '公用工程接入口',
      x: xs.length ? Math.min(...xs) : 80,
      y: ys.length ? Math.max(...ys) + 140 : 620,
      z: 0, unit: null, node_code: 'U-01',
      parent_area_code: nodes[0] ? nodes[0].parent_area_code : null,
      parent_stage_code: null, equipment_class: null,
      process_code: nodes[0] ? nodes[0].process_code : null,
      is_active: 1,
    };
    nodes.push(utility);
    byCode.set('U-01', utility);
    const target = nodes.find((n) => n.node_type === 'furnace')
      || nodes.find((n) => n.node_type === 'reactor')
      || nodes.find((n) => ['source', 'sink', 'sample', 'utility'].indexOf(n.node_type) === -1);
    if (!target) throw new Error('[demo-pack] 找不到公用工程能量流的终点设备节点');
    edges.push({
      edge_id: 'nce-u01-' + target.node_id, from_node: utility.node_id, to_node: target.node_id,
      edge_type: 'energy', medium: '装置公用工程总入（电力/蒸汽）', is_feedback_loop: 0,
    });
  }

  // 字段 → 节点：逐条依据条目名与进出口节点名的一一对应
  const MAP = {
    rm_fcc_slurry_feed_qty: 'F-01',        // 油浆进料量 → FCC油浆进料口
    rm_fuel_gas_consumption_qty: 'F-02',   // 燃料气消耗量 → 燃料气接入口
    prod_needle_coke_output_qty: 'S-01',   // 针状焦产量 → 针状焦成品出口
    prod_light_hc_output_qty: 'S-02',      // 轻烃产量 → 焦化轻烃产品出口
    util_grid_electricity_qty: 'U-01',     // 外购电用量 → 装置级公用工程接入
    util_steam_consumption_qty: 'U-01',    // 外购蒸汽消耗量 → 同上
  };
  let added = 0;
  for (const [fieldCode, nodeCode] of Object.entries(MAP)) {
    if (bound.has(fieldCode)) continue;
    const node = byCode.get(nodeCode);
    if (!node) throw new Error(`[demo-pack] 绑定目标节点不存在：${nodeCode}`);
    metrics.push({
      node_id: node.node_id, field_code: fieldCode,
      sort_order: metrics.filter((m) => m.node_id === node.node_id).length + 1,
      is_external_send: 1,
    });
    bound.add(fieldCode);
    added += 1;
  }
  return added;
}
