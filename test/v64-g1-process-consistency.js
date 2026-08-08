'use strict';
/**
 * TC64-PROC-DUP① —— V6.4 G1：孤儿工艺数据清理 + 工艺一致性门
 *
 * 根因（docs/V6.4/解决方案.md §4②三/四，本次开工已用真实库复核）：实机存在 7 个
 * `process_code='alkylation'` 的活跃图谱节点（node_id 前缀 `alk-*`），但 `process_defs`
 * 里从未有 `alkylation` 这一行、`cp_graph_area_defs` 也没有它引用的
 * `ALK-RXN`/`ALK-FRAC`/`ALK-SEP` 三个区域。它在工艺下拉里选不到（下拉只读
 * `process_defs`），只在「全部工艺」时冒出来并叠在内置针状焦上。
 *
 * 本门在①处**必须先红后绿**：先按实机结构重放这 7 个孤儿节点（不是编造，是照抄实机
 * node_id/node_code/parent_area_code 复核结果），断言一致性检查在清理前判定为红；
 * 再跑修复入口，断言转绿；最后补反例——清理完成后再插入一个新孤儿节点，必须仍被检测
 * 判定为非法（本项目选择的是"启动期自检"路线，不是外键：新孤儿在下一次
 * `cleanupOrphanProcessGraphData` 运行时会被检测到并处置，不是在 INSERT 语句本身处被
 * 数据库拒绝——这一点在 list.md"外键或启动期自检，二选一"里明确允许，任务报告已注明）。
 *
 * 运行：electron --no-sandbox test/v64-g1-process-consistency.js
 */
const assert = require('assert');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const database = require(path.join(root, 'dist', 'main', 'database'));
const seeds = require(path.join(root, 'dist', 'main', 'db-seeds-demo'));

const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

function finish(code) {
  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-PROC-DUP①：${passed.length}/${passed.length + failed.length}`);
  try { process.exitCode = code; } catch (_) {}
  try { app.exit(code); } catch (_) {}
  setTimeout(() => { try { process.exit(code); } catch (_) {} }, 300);
}

// 照抄实机复核结果（2026-08-07，chemical-decision.db）：7 个活跃 alkylation 孤儿节点。
const REAL_ALK_NODES = [
  ['alk-c101', 'C-101', '脱异丁烷塔', 'ALK-FRAC'],
  ['alk-f01', 'F-01', '异丁烷进料口', 'ALK-RXN'],
  ['alk-f02', 'F-02', '混合C4烯烃进料口', 'ALK-RXN'],
  ['alk-r101', 'R-101', '烷基化反应器', 'ALK-RXN'],
  ['alk-s01', 'S-01', '烷基化油出口', 'ALK-FRAC'],
  ['alk-sp01', 'SP-01', '烷基化油采样点', 'ALK-FRAC'],
  ['alk-v101', 'V-101', '酸沉降罐', 'ALK-SEP'],
];
const REAL_ALK_EDGES = [
  ['alke-f01-r101', 'alk-f01', 'alk-r101'],
  ['alke-f02-r101', 'alk-f02', 'alk-r101'],
  ['alke-r101-v101', 'alk-r101', 'alk-v101'],
  ['alke-v101-r101', 'alk-v101', 'alk-r101'],
  ['alke-v101-c101', 'alk-v101', 'alk-c101'],
  ['alke-c101-r101', 'alk-c101', 'alk-r101'],
  ['alke-c101-sp01', 'alk-c101', 'alk-sp01'],
  ['alke-sp01-s01', 'alk-sp01', 'alk-s01'],
];

function seedRealAlkylationOrphans(db) {
  const insertNode = db.prepare(`
    INSERT INTO cp_graph_nodes (node_id, node_type, display_name, x, y, node_code, parent_area_code, is_active, process_code, created_at)
    VALUES (?, 'unit', ?, 0, 0, ?, ?, 1, 'alkylation', '2026-06-17 00:38:22')
  `);
  for (const [nodeId, nodeCode, displayName, area] of REAL_ALK_NODES) {
    insertNode.run(nodeId, displayName, nodeCode, area);
  }
  const insertEdge = db.prepare(`
    INSERT INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, is_active) VALUES (?, ?, ?, 'material', 1)
  `);
  for (const [edgeId, from, to] of REAL_ALK_EDGES) {
    insertEdge.run(edgeId, from, to);
  }
}

async function main() {
  database.initDatabase(':memory:');
  const db = database.getDatabase();

  // ── 前置：新库（只种了 needle_coke）本身不应有孤儿 ──────────────────────
  check('前置：全新种子库无孤儿工艺节点', () => {
    assert.deepStrictEqual(seeds.findOrphanProcessGraphNodes(db), []);
  });
  check('前置：process_defs 确实没有 alkylation（复核实机结论）', () => {
    const row = db.prepare(`SELECT 1 FROM process_defs WHERE process_code = 'alkylation'`).get();
    assert.strictEqual(row, undefined, 'process_defs 不应有 alkylation');
  });

  // ── ① 先红：按实机结构重放 7 个孤儿节点 + 8 条边 ─────────────────────
  seedRealAlkylationOrphans(db);
  let orphansBefore = [];
  check('红：一致性检查判定 7 个活跃 alkylation 节点为孤儿', () => {
    orphansBefore = seeds.findOrphanProcessGraphNodes(db);
    assert.strictEqual(orphansBefore.length, 7, `实际 ${orphansBefore.length} 个`);
    assert.ok(orphansBefore.every(o => o.process_code === 'alkylation'));
    const ids = new Set(orphansBefore.map(o => o.node_id));
    for (const [nodeId] of REAL_ALK_NODES) assert.ok(ids.has(nodeId), `缺 ${nodeId}`);
  });
  check('红：孤儿节点此时仍在「全部工艺」活跃节点集合里（复现问题现象）', () => {
    const active = db.prepare(`SELECT node_id FROM cp_graph_nodes WHERE is_active=1 AND process_code='alkylation'`).all();
    assert.strictEqual(active.length, 7);
  });

  // ── ② 转绿：跑修复入口 ─────────────────────────────────────────────
  let fixResult;
  check('绿：cleanupOrphanProcessGraphData 软删 7 个节点 + 8 条边', () => {
    fixResult = seeds.cleanupOrphanProcessGraphData(db);
    assert.deepStrictEqual(fixResult.orphanProcessCodes, ['alkylation']);
    assert.strictEqual(fixResult.deactivatedNodeIds.length, 7);
    assert.strictEqual(fixResult.deactivatedEdgeIds.length, 8);
  });
  check('绿：一致性检查清理后判定为空', () => {
    assert.deepStrictEqual(seeds.findOrphanProcessGraphNodes(db), []);
  });
  check('绿：节点是软删除（行仍在，is_active=0），不是硬删（保留可审计痕迹）', () => {
    const rows = db.prepare(`SELECT node_id, is_active FROM cp_graph_nodes WHERE process_code='alkylation'`).all();
    assert.strictEqual(rows.length, 7, '行不应被物理删除');
    assert.ok(rows.every(r => r.is_active === 0));
  });
  check('绿：关联边同步软删除（is_active=0），不留悬挂活跃边', () => {
    const rows = db.prepare(`
      SELECT edge_id, is_active FROM cp_graph_edges WHERE edge_id IN (${REAL_ALK_EDGES.map(() => '?').join(',')})
    `).all(...REAL_ALK_EDGES.map(e => e[0]));
    assert.strictEqual(rows.length, 8);
    assert.ok(rows.every(r => r.is_active === 0));
  });
  check('「全部工艺」活跃节点集合里孤儿节点已消失', () => {
    const active = db.prepare(`SELECT node_id FROM cp_graph_nodes WHERE is_active=1 AND process_code='alkylation'`).all();
    assert.strictEqual(active.length, 0);
  });

  // ── ③ 幂等：再跑一次不应重复处置、不应报错 ──────────────────────────
  check('幂等：清理后再跑一次是空操作', () => {
    const second = seeds.cleanupOrphanProcessGraphData(db);
    assert.deepStrictEqual(second.orphanProcessCodes, []);
    assert.deepStrictEqual(second.deactivatedNodeIds, []);
  });

  // ── ④ 反例：清理完成后插入新孤儿节点，必须仍被检测判定为非法 ────────────
  // 本项目选择"启动期自检"（而非外键）：新孤儿不是在 INSERT 语句处被数据库拒绝，
  // 而是被 findOrphanProcessGraphNodes 判定为非法、被 cleanupOrphanProcessGraphData
  // 在下一次运行时处置——这条路径本身就是 list.md 允许的"二选一"之一。
  check('反例：插入无 process_defs 的活跃节点必须被检测判定为孤儿', () => {
    db.prepare(`
      INSERT INTO cp_graph_nodes (node_id, node_type, display_name, x, y, node_code, is_active, process_code)
      VALUES ('ghost-1', 'unit', '幽灵节点', 0, 0, 'GHOST-01', 1, 'ghost_process')
    `).run();
    const orphans = seeds.findOrphanProcessGraphNodes(db);
    assert.strictEqual(orphans.length, 1, `实际 ${orphans.length} 个`);
    assert.strictEqual(orphans[0].node_id, 'ghost-1');
  });
  check('反例：该新孤儿被下一次修复入口处置（is_active→0）', () => {
    const fix = seeds.cleanupOrphanProcessGraphData(db);
    assert.deepStrictEqual(fix.orphanProcessCodes, ['ghost_process']);
    const row = db.prepare(`SELECT is_active FROM cp_graph_nodes WHERE node_id='ghost-1'`).get();
    assert.strictEqual(row.is_active, 0);
    assert.deepStrictEqual(seeds.findOrphanProcessGraphNodes(db), []);
  });

  // ── ⑤ 修复入口已接进每次启动的种子链路（不需要额外调用点）──────────────
  check('修复入口已随 seedNeedleCokeOperationalDemo 接进每次 initDatabase 的种子链路', () => {
    const source = require('fs').readFileSync(path.join(root, 'src', 'main', 'db-seeds-demo.ts'), 'utf8');
    assert.match(source, /export function seedNeedleCokeOperationalDemo[\s\S]*?cleanupOrphanProcessGraphData\(database\)/,
      'cleanupOrphanProcessGraphData 必须在 seedNeedleCokeOperationalDemo 内被调用');
  });

  // ── ⑥ 一致性门脚本存在且结构符合约定（不重复实现检测 SQL）───────────────
  check('scripts/process-data-consistency-gate.js 存在且复用 findOrphanProcessGraphNodes（不重写检测 SQL）', () => {
    const fs = require('fs');
    const gatePath = path.join(root, 'scripts', 'process-data-consistency-gate.js');
    assert.ok(fs.existsSync(gatePath), '门脚本不存在');
    const src = fs.readFileSync(gatePath, 'utf8');
    assert.match(src, /findOrphanProcessGraphNodes/, '门脚本必须复用共享检测函数');
    assert.match(src, /process\.exit|app\.exit/, '门脚本必须显式定退出码（app.quit 会吞退出码）');
  });

  finish(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); finish(1); });
