'use strict';

/*
 * V6.7 J13 · 随包工艺包图谱绑定完备性门（TC67-J13-PACK-GRAPH-BINDING）
 *
 * ── 抓的是什么 ───────────────────────────────────────────────────────────
 * 映射版本发布要求目标字段必须绑在当前工艺图谱上
 * （`source-profile-service` 的 `SOURCE_MAPPING_FIELD_UNBOUND`）。
 * 因此**一个没绑到任何节点的字段，等于永远导不进数据**——界面上它在字段字典里好端端地列着，
 * 位号也能映射到它，直到发布映射版本的那一刻才报错。
 *
 * 首客验收真机实测发现：随包 FCC 包登记 29 个字段却只绑了 20 个。全面普查后确认
 * **19 个包里 18 个中招，合计 143 个字段**，且全部集中在物料流量与能耗计量上——
 * 也就是物料平衡、收率与能耗核算的全部输入。
 *
 * 根因不是 18 个包各自的内容疏漏，而是生成器 `applyBootstrapEconomicsAndScaleup()`
 * 自动派生这三类经济核算字段（原料用量 / 产品产出量 / 三项公用工程能耗）时，
 * 只写 `field_dictionary` 与 `economics`，**从不写 `node_metrics`**。
 *
 * ── 本门守的是"整类"而不是"那一个" ───────────────────────────────────────
 * 逐个包去数是守不住的：下次新增一个包、或给某个包加一种原料，缺陷就会原样复发。
 * 所以断言写成**对全部 `.cgpack` 逐个成立**，且带空集防线（包数少于 15 即判夹具失效）。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const packDir = path.join(root, 'resources', 'industry-packs');

let passed = 0;
function ok() { passed += 1; }

const files = fs.readdirSync(packDir).filter(name => name.endsWith('.cgpack'));
assert(files.length >= 15,
  `J13 夹具：只找到 ${files.length} 个预制包，远少于预期——解析大概率已失效，此时断言全部恒真`);

const packs = files.map(name => ({
  name: name.replace('.cgpack', ''),
  payload: JSON.parse(fs.readFileSync(path.join(packDir, name), 'utf8')).payload,
}));

// J13-1 每个包的 field_dictionary 字段必须全部绑到至少一个图谱节点上。
{
  const offenders = [];
  let checkedFields = 0;
  for (const pack of packs) {
    const bound = new Set((pack.payload.node_metrics || []).map(m => m.field_code));
    const fields = (pack.payload.field_dictionary || []).map(f => f.field_code);
    checkedFields += fields.length;
    const unbound = fields.filter(code => !bound.has(code));
    if (unbound.length) {
      offenders.push(`${pack.name}: ${unbound.length} 个（${unbound.slice(0, 6).join('、')}${unbound.length > 6 ? ' …' : ''}）`);
    }
  }
  assert(checkedFields >= 300, `J13-1：只检查了 ${checkedFields} 个字段，夹具大概率已失效`);
  assert.strictEqual(offenders.length, 0,
    'J13-1：以下包存在未绑图谱节点的字段——这些字段的数据永远导不进来，'
    + `且要到发布映射版本那一刻才会报错：\n  ${offenders.join('\n  ')}`);
  ok();
}

// J13-2 node_metrics 引用的 node_id / field_code 必须都真实存在（防"绑到空气上"）。
{
  const offenders = [];
  for (const pack of packs) {
    const nodeIds = new Set((pack.payload.graph_nodes || []).map(n => n.node_id));
    const fieldCodes = new Set((pack.payload.field_dictionary || []).map(f => f.field_code));
    for (const m of pack.payload.node_metrics || []) {
      if (!nodeIds.has(m.node_id)) offenders.push(`${pack.name}: 测点指向不存在的节点 ${m.node_id}`);
      if (!fieldCodes.has(m.field_code)) offenders.push(`${pack.name}: 测点指向不存在的字段 ${m.field_code}`);
    }
  }
  assert.strictEqual(offenders.length, 0, `J13-2：\n  ${offenders.join('\n  ')}`);
  ok();
}

// J13-3 原料/产品条目必须显式声明 graph_node_code，且该节点存在。
//       不接受"按顺序对应"——FCC 的出口顺序就是 S-02 排在 S-01 前面，顺序法当场就错。
{
  const offenders = [];
  let declared = 0;
  for (const pack of packs) {
    const codes = new Set((pack.payload.graph_nodes || []).map(n => n.node_code));
    const entries = [
      ...(pack.payload.raw_material_catalog || []).map(r => ({ id: r.material_code, code: r.graph_node_code, kind: '原料' })),
      ...(pack.payload.product_defs || []).map(r => ({ id: r.product_code, code: r.graph_node_code, kind: '产品' })),
    ];
    for (const entry of entries) {
      // 演示包不走经济派生路径，没有 graph_node_code 也不会产生未绑字段（由 J13-1 兜底）。
      if (!entry.code) continue;
      declared += 1;
      if (!codes.has(entry.code)) {
        offenders.push(`${pack.name}: ${entry.kind} ${entry.id} 声明的 ${entry.code} 在图谱里不存在`);
      }
    }
  }
  assert(declared >= 60, `J13-3：只有 ${declared} 条原料/产品声明了 graph_node_code，夹具或注入大概率已失效`);
  assert.strictEqual(offenders.length, 0, `J13-3：\n  ${offenders.join('\n  ')}`);
  ok();
}

// J13-4 图谱必须连通：不得有孤立节点。
//       这是本仓库既有的约定（修复前 19 个包零孤立节点），新增公用工程节点不得破坏它。
{
  const offenders = [];
  for (const pack of packs) {
    const linked = new Set();
    for (const e of pack.payload.graph_edges || []) { linked.add(e.from_node); linked.add(e.to_node); }
    const isolated = (pack.payload.graph_nodes || []).filter(n => !linked.has(n.node_id));
    if (isolated.length) {
      offenders.push(`${pack.name}: ${isolated.map(n => n.node_code || n.node_id).join('、')}`);
    }
  }
  assert.strictEqual(offenders.length, 0,
    `J13-4：以下包出现孤立节点（图谱上飘着、无法参与物料/能量追溯）：\n  ${offenders.join('\n  ')}`);
  ok();
}

// J13-5 三项公用工程能耗必须绑在**装置级**节点上，不得挂到某台具体设备。
//       挂到设备上等于声称全装置的蒸汽都在那台设备上计量——语义错误且会误导根因分析。
{
  const offenders = [];
  let checked = 0;
  for (const pack of packs) {
    const nodeById = new Map((pack.payload.graph_nodes || []).map(n => [n.node_id, n]));
    const energyFields = (pack.payload.field_dictionary || [])
      .map(f => f.field_code)
      .filter(code => /_energy_(electricity|steam|fuel_gas)_amount$/.test(code));
    if (!energyFields.length) continue;
    for (const code of energyFields) {
      const metric = (pack.payload.node_metrics || []).find(m => m.field_code === code);
      assert(metric, `J13-5：${pack.name} 的 ${code} 未绑定`);
      const node = nodeById.get(metric.node_id);
      checked += 1;
      if (!node || node.node_type !== 'utility') {
        offenders.push(`${pack.name}: ${code} 绑在 ${node ? node.node_code + '(' + node.node_type + ')' : '未知节点'} 上`);
      }
    }
  }
  assert(checked >= 45, `J13-5：只检查了 ${checked} 个能耗字段（预期 18 包 × 3），夹具大概率已失效`);
  assert.strictEqual(offenders.length, 0, `J13-5：\n  ${offenders.join('\n  ')}`);
  ok();
}

// J13-6 新引入的 utility 节点类型必须在渲染层三张表里登记齐全。
//       漏登记不会崩，但界面会把裸英文类型码上屏——与 J4「功能标签把机器键上屏」同型。
{
  const typesSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'pg-node-types.js'), 'utf8');
  const usedTypes = new Set();
  for (const pack of packs) {
    for (const node of pack.payload.graph_nodes || []) usedTypes.add(node.node_type);
  }
  assert(usedTypes.size >= 8, `J13-6：只解析出 ${usedTypes.size} 种节点类型，夹具大概率已失效`);
  const tableOf = (name) => {
    const m = typesSource.match(new RegExp('var ' + name + ' = \\{([\\s\\S]*?)\\n\\};'));
    assert(m, `J13-6 夹具：未找到 ${name}`);
    return new Set((m[1].match(/'([a-z-]+)'\s*:/g) || []).map(x => x.replace(/['\s:]/g, '')));
  };
  const shapes = tableOf('_PG_NODE_SHAPES');
  const labels = tableOf('_PG_NODE_TYPE_LABELS');
  const colors = tableOf('_PG_NODE_TYPE_COLORS');
  const offenders = [];
  for (const type of usedTypes) {
    // 形状与颜色有 'unit' 兜底，缺了只是长得一般；**中文名没有兜底**，缺了直接上屏英文码。
    if (!labels.has(type)) offenders.push(`${type} 缺中文名（会把裸类型码显示给用户）`);
    if (!shapes.has(type) && !colors.has(type)) offenders.push(`${type} 形状与颜色都未登记`);
  }
  assert.strictEqual(offenders.length, 0, `J13-6：\n  ${offenders.join('\n  ')}`);
  ok();
}

const totalFields = packs.reduce((n, p) => n + (p.payload.field_dictionary || []).length, 0);
console.log(`TC67-J13 通过：${passed}/6（${packs.length} 个预制包 / ${totalFields} 个字段逐个核对）`);
