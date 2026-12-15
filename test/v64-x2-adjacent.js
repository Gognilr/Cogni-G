'use strict';
/**
 * TC64-ADJACENT —— V6.4 X2：相邻缺陷
 *
 * ① 重复插入同一 `(process_code, node_code)` 必须被拒；**`process_code` 为 NULL 的路径同样被拒**
 *    —— SQLite 里 NULL 互不相等，普通 UNIQUE 在 NULL 列上根本不生效，不覆盖 NULL 分支的门
 *    等于没测；
 * ② 改变 `PRESET_PROVIDERS` 数组顺序后重新 `initPresets()`，已存在预设的 id 不变、不产生重复行。
 */
const assert = require('assert');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

async function main() {
  const database = require(path.join(root, 'dist', 'main', 'database'));
  database.initDatabase(':memory:');
  const db = database.getDatabase();

  const insertNode = (nodeId, processCode, nodeCode, isActive) =>
    db.prepare(`INSERT INTO cp_graph_nodes (node_id, node_type, display_name, process_code, node_code, is_active)
                VALUES (?, 'unit', ?, ?, ?, ?)`).run(nodeId, nodeCode, processCode, nodeCode, isActive);

  // ── ① 唯一约束 ──────────────────────────────────────────────────────────
  check('唯一索引已建立', () => {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_cp_graph_nodes_process_code_unique'").get();
    assert.ok(row, '缺少节点位号唯一索引');
    assert.ok(/COALESCE/i.test(row.sql),
      '必须用 COALESCE 把 NULL 工艺归一为哨兵值——否则 NULL 分支上唯一性不生效，等于没加约束');
  });

  check('同工艺同位号重复插入被拒', () => {
    insertNode('tc64-n1', 'needle_coke', 'R-101', 1);
    assert.throws(() => insertNode('tc64-n2', 'needle_coke', 'R-101', 1), /UNIQUE/i,
      '完全相同的行重复插入必须被拒');
  });

  check('process_code 为 NULL 的重复插入同样被拒（NULL 分支）', () => {
    insertNode('tc64-n3', null, 'F-03', 1);
    assert.throws(() => insertNode('tc64-n4', null, 'F-03', 1), /UNIQUE/i,
      'NULL 工艺下重复位号必须同样被拒；这一条不过就说明约束在 NULL 上是摆设');
  });

  check('同位号但确实是不同节点时不被误伤（约束守的是整行身份）', () => {
    // 收窄理由见 v086 头注：仅按 (工艺, 位号) 唯一会打掉"先以 NULL 工艺插入、随后回填"
    // 这条既有播种路径（S53 正是断言它必须走得通）。这里锁住"不同节点不被误杀"。
    db.prepare(`INSERT INTO cp_graph_nodes (node_id, node_type, display_name, process_code, node_code, is_active)
                VALUES ('tc64-n7', 'valve', '另一个 R-101（阀）', 'needle_coke', 'R-101', 1)`).run();
    const n = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE node_code='R-101' AND process_code='needle_coke' AND is_active=1").get().n;
    assert.strictEqual(n, 2, '同位号但类型/名称不同的两个节点应可共存');
  });

  check('不同工艺的同位号仍然合法（位号在装置内唯一，不是全局唯一）', () => {
    insertNode('tc64-n5', 'alkylation', 'R-101', 1);
    const n = db.prepare("SELECT COUNT(*) AS n FROM cp_graph_nodes WHERE node_code='R-101' AND process_code='alkylation' AND is_active=1").get().n;
    assert.strictEqual(n, 1, '跨工艺同位号是合法的，不能被误伤');
  });

  check('失活后同位号可重建（软删除不该把位号永久占死）', () => {
    db.prepare("UPDATE cp_graph_nodes SET is_active=0 WHERE node_id='tc64-n1'").run();
    insertNode('tc64-n6', 'needle_coke', 'R-101', 1);
    const live = db.prepare(`SELECT COUNT(*) AS n FROM cp_graph_nodes
      WHERE node_code='R-101' AND process_code='needle_coke' AND is_active=1
        AND node_type='unit' AND display_name='R-101'`).get().n;
    assert.strictEqual(live, 1, '同一身份同时只能有一个活的，但删掉之后必须能重建');
  });

  check('v86 遇到活跃重复位号必须响亮失败而不是替用户挑一个留下', () => {
    const Database = require('better-sqlite3');
    const legacy = new Database(':memory:');
    legacy.exec(`CREATE TABLE cp_graph_nodes (
      node_id TEXT PRIMARY KEY, node_type TEXT NOT NULL DEFAULT 'unit', display_name TEXT NOT NULL,
      process_code TEXT, node_code TEXT, is_active INTEGER NOT NULL DEFAULT 1)`);
    legacy.exec(`CREATE TABLE cp_graph_edges (edge_id TEXT PRIMARY KEY, from_node TEXT, to_node TEXT, is_active INTEGER DEFAULT 1)`);
    // 完全重复行（同工艺同位号同类型同名）——这正是登记的缺陷形态
    legacy.prepare(`INSERT INTO cp_graph_nodes VALUES ('a','unit','反应器 R-101','needle_coke','R-101',1)`).run();
    legacy.prepare(`INSERT INTO cp_graph_nodes VALUES ('b','unit','反应器 R-101','needle_coke','R-101',1)`).run();
    const { migrateV86ForTest } = require(path.join(root, 'dist', 'main', 'db-migrations'));
    assert.throws(() => migrateV86ForTest(legacy), /R-101/, '活跃重复位号必须报错并把冲突项报出来');
    assert.strictEqual(legacy.prepare('SELECT COUNT(*) AS n FROM cp_graph_nodes').get().n, 2, '报错后两行都必须还在');
    legacy.close();
  });

  check('v86 清理完全重复的失活行，但不动被边引用的行', () => {
    const Database = require('better-sqlite3');
    const legacy = new Database(':memory:');
    legacy.exec(`CREATE TABLE cp_graph_nodes (
      node_id TEXT PRIMARY KEY, node_type TEXT NOT NULL DEFAULT 'unit', display_name TEXT NOT NULL,
      process_code TEXT, node_code TEXT, is_active INTEGER NOT NULL DEFAULT 1)`);
    legacy.exec(`CREATE TABLE cp_graph_edges (edge_id TEXT PRIMARY KEY, from_node TEXT, to_node TEXT, is_active INTEGER DEFAULT 1)`);
    // 实机形态：process_code 为 NULL 的完全重复失活行
    legacy.prepare(`INSERT INTO cp_graph_nodes VALUES ('d1','unit','反应器 R-01',NULL,'R-01',0)`).run();
    legacy.prepare(`INSERT INTO cp_graph_nodes VALUES ('d2','unit','反应器 R-01',NULL,'R-01',0)`).run();
    // 第三行同样重复，但有边引用——不得删（宁可留脏也不断血缘）
    legacy.prepare(`INSERT INTO cp_graph_nodes VALUES ('d3','unit','反应器 R-01',NULL,'R-01',0)`).run();
    legacy.prepare(`INSERT INTO cp_graph_edges VALUES ('e1','d3','d1',1)`).run();
    const { migrateV86ForTest } = require(path.join(root, 'dist', 'main', 'db-migrations'));
    migrateV86ForTest(legacy);
    const left = legacy.prepare("SELECT node_id FROM cp_graph_nodes ORDER BY node_id").all().map(r => r.node_id);
    assert.ok(left.includes('d1'), '保留行必须还在');
    assert.ok(left.includes('d3'), '被边引用的重复行不得删除');
    assert.ok(!left.includes('d2'), '无引用的完全重复行应被清理');
    legacy.close();
  });

  check('v86 保留所有关联周期的失活节点，不改绑同名节点，兼容 v78 无外键库', () => {
    const Database = require('better-sqlite3');
    const { migrateV86ForTest } = require(path.join(root, 'dist', 'main', 'db-migrations'));
    for (const fk of ['', 'REFERENCES cp_graph_nodes(node_id)']) {
      const legacy = new Database(':memory:');
      try {
        legacy.exec(`CREATE TABLE cp_graph_nodes (node_id TEXT PRIMARY KEY, node_type TEXT,
            display_name TEXT, process_code TEXT, node_code TEXT, is_active INTEGER);
          CREATE TABLE cp_graph_edges (from_node TEXT, to_node TEXT);
          CREATE TABLE operation_cycles (node_id TEXT NOT NULL ${fk});
          INSERT INTO cp_graph_nodes VALUES ('a','unit','同名',NULL,'R-01',0),
            ('b','unit','同名',NULL,'R-01',0),('c','unit','同名',NULL,'R-01',0),
            ('d','unit','同名',NULL,'R-01',0);
          INSERT INTO operation_cycles VALUES ('b'),('c'),('c');`);
        const ids = table => legacy.prepare(`SELECT node_id FROM ${table} ORDER BY node_id`).pluck().all();
        migrateV86ForTest(legacy);
        assert.deepStrictEqual(ids('cp_graph_nodes'), ['a','b','c']);
        assert.deepStrictEqual(ids('operation_cycles'), ['b','c','c']);
      } finally {
        legacy.close();
      }
    }
  });

  // ── ② 预设 id 稳定性 ────────────────────────────────────────────────────
  check('预设 id 与数组下标无关：改变顺序后 id 不变', () => {
    const mod = require(path.join(root, 'dist', 'services', 'model-config-service'));
    const presets = mod.PRESET_PROVIDERS;
    assert.ok(Array.isArray(presets) && presets.length > 1, '需要至少两个预设才谈得上顺序');

    const svcModule = require(path.join(root, 'dist', 'services', 'model-config-service'));
    const Svc = svcModule.ModelConfigService;
    const idOf = (p) => {
      // 通过一次真实 initPresets 取 id，不复制实现——复制一份公式来比对等于自己跟自己比。
      const svc = new Svc();
      svc.providers = [];
      svc.initPresets();
      const hit = svc.providers.find(x => x.vendor === p.vendor && x.model_name === p.model_name);
      return hit && hit.id;
    };
    const first = presets[0];
    const before = idOf(first);
    assert.ok(before, '应能取到预设 id');
    assert.ok(!/_\d+$/.test(before), `预设 id 不得以下标结尾（实际 ${before}）——下标一变 id 就变`);

    // 真的把数组顺序颠倒过来再取一次
    const original = presets.slice();
    presets.reverse();
    try {
      const after = idOf(first);
      assert.strictEqual(after, before, `改变数组顺序后同一预设的 id 变了：${before} → ${after}`);
    } finally {
      presets.length = 0;
      presets.push(...original);
    }
  });

  check('预设 id 在同一 vendor 多模型时互不相同', () => {
    const { PRESET_PROVIDERS, ModelConfigService } = require(path.join(root, 'dist', 'services', 'model-config-service'));
    const svc = new ModelConfigService();
    svc.providers = [];
    svc.initPresets();
    const ids = svc.providers.map(p => p.id);
    assert.strictEqual(new Set(ids).size, ids.length,
      `预设 id 出现重复：${ids.filter((v, i) => ids.indexOf(v) !== i).join('、')}`);
    assert.strictEqual(ids.length, PRESET_PROVIDERS.length, '预设条数必须与 id 数一致');
  });

  check('存量的下标式 id 会被归一且重复行被合并而不是丢弃', () => {
    const { ModelConfigService } = require(path.join(root, 'dist', 'services', 'model-config-service'));
    const svc = new ModelConfigService();
    const { PRESET_PROVIDERS } = require(path.join(root, 'dist', 'services', 'model-config-service'));
    const p = PRESET_PROVIDERS[0];
    // 模拟实机：同一预设留下两套下标 id，其中一套配过 api_key
    svc.providers = [
      { ...p, id: `provider_${p.vendor}_0`, api_key: '', enabled: false, is_default: false, created_at: '2026-01-02', updated_at: '2026-01-02' },
      { ...p, id: `provider_${p.vendor}_1`, api_key: 'SECRET', enabled: true, is_default: false, created_at: '2026-01-01', updated_at: '2026-01-01' },
    ];
    const changed = svc.normalizePresetIds();
    assert.strictEqual(changed, true, '存在下标式 id 时必须报告发生了归一');
    assert.strictEqual(svc.providers.length, 1, `归一后应只剩一行，实际 ${svc.providers.length}`);
    const only = svc.providers[0];
    assert.ok(!/_\d+$/.test(only.id), '归一后 id 不得再是下标式');
    assert.strictEqual(only.api_key, 'SECRET', '合并必须保住已配置的 api_key，不能因为挑错行把用户配置丢了');
    assert.strictEqual(only.enabled, true, '合并必须保住启用状态');
    assert.strictEqual(only.created_at, '2026-01-01', '创建时间应取更早的那个');
  });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-ADJACENT：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); app.exit(1); });
