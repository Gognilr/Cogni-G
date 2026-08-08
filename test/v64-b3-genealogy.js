'use strict';
/**
 * TC64-GENEALOGY —— V6.4 B3：批次谱系种类枚举收口 + 批次选择器
 *
 * 本门守的是「能力」，不是某一处实现：
 *   ① 非法批次种类必须在**数据库层**被拒（不是只靠 service 的 normalizeKind——种子、行业包、
 *      迁移脚本都能绕过 service 直接写库，只守 service 等于没守）；
 *   ② 演示种子重建后，选「生产批次」+ NC-GOLDEN-BATCH-20260704 向上必须追到
 *      RM-DEMO-FCC-20260704、向下必须追到 PROD-DEMO-NC-20260704；
 *   ③ 存量的旧词汇 raw/batch 必须被**归一**（改写），不是被丢弃；
 *   ④ 批次码候选可列出，且未成边的批次也在候选里（否则新库选择器恒空）。
 *
 * 修复前必然失败：②（种子写 raw/batch，遍历用 material/production，永远追不到）、
 * ①（无 CHECK，什么字符串都能写进去）。
 */
const assert = require('assert');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const database = require(path.join(root, 'dist', 'main', 'database'));
const { batchTraceService } = require(path.join(root, 'dist', 'services', 'batch-trace-service'));

const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

function collect(node, out) {
  if (!node) return out;
  out.push(`${node.kind}:${node.code}`);
  (node.children || []).forEach(c => collect(c, out));
  return out;
}

async function main() {
  database.initDatabase(':memory:');
  const db = database.getDatabase();

  // ── ① 数据库层拒绝非法种类 ──────────────────────────────────────────────
  check('非法 parent_kind 被数据库拒绝', () => {
    assert.throws(() => {
      db.prepare(`INSERT INTO batch_genealogy (parent_kind, parent_code, child_kind, child_code, source)
                  VALUES ('raw', 'X1', 'production', 'X2', 'test')`).run();
    }, /CHECK/i, '旧别名 raw 必须被 CHECK 拒绝');
  });
  check('非法 child_kind 被数据库拒绝', () => {
    assert.throws(() => {
      db.prepare(`INSERT INTO batch_genealogy (parent_kind, parent_code, child_kind, child_code, source)
                  VALUES ('material', 'X1', 'batch', 'X2', 'test')`).run();
    }, /CHECK/i, '旧别名 batch 必须被 CHECK 拒绝');
  });
  check('臆造种类被数据库拒绝', () => {
    assert.throws(() => {
      db.prepare(`INSERT INTO batch_genealogy (parent_kind, parent_code, child_kind, child_code, source)
                  VALUES ('material', 'X1', 'whatever', 'X2', 'test')`).run();
    }, /CHECK/i);
  });
  check('合法三种类可写入', () => {
    const ins = db.prepare(`INSERT INTO batch_genealogy (parent_kind, parent_code, child_kind, child_code, source)
                            VALUES (?, ?, ?, ?, 'test')`);
    ins.run('material', 'TC-M1', 'production', 'TC-P1');
    ins.run('production', 'TC-P1', 'product', 'TC-Q1');
    const n = db.prepare("SELECT COUNT(*) AS n FROM batch_genealogy WHERE source='test'").get().n;
    assert.strictEqual(n, 2);
  });

  // ── ② 演示种子的黄金批次可双向追溯 ──────────────────────────────────────
  check('演示种子谱系边已按收口词汇落库', () => {
    const rows = db.prepare("SELECT parent_kind, parent_code, child_kind, child_code FROM batch_genealogy WHERE source='demo_seed' ORDER BY id").all();
    assert.ok(rows.length >= 2, `演示谱系边应至少 2 条，实际 ${rows.length}`);
    const kinds = new Set(rows.flatMap(r => [r.parent_kind, r.child_kind]));
    for (const k of kinds) {
      assert.ok(['material', 'production', 'product'].includes(k), `演示种子写入了收口外的种类：${k}`);
    }
  });
  check('黄金批次向上追溯到原料批次', () => {
    const seen = collect(batchTraceService.traceUp('production', 'NC-GOLDEN-BATCH-20260704'), []);
    assert.ok(seen.includes('material:RM-DEMO-FCC-20260704'),
      `向上追溯应含 material:RM-DEMO-FCC-20260704，实际：${seen.join(' , ')}`);
  });
  check('黄金批次向下追溯到产品批次', () => {
    const seen = collect(batchTraceService.traceDown('production', 'NC-GOLDEN-BATCH-20260704'), []);
    assert.ok(seen.includes('product:PROD-DEMO-NC-20260704'),
      `向下追溯应含 product:PROD-DEMO-NC-20260704，实际：${seen.join(' , ')}`);
  });
  check('原料批次向下可一路走到产品批次', () => {
    const seen = collect(batchTraceService.traceDown('material', 'RM-DEMO-FCC-20260704'), []);
    assert.ok(seen.includes('production:NC-GOLDEN-BATCH-20260704') && seen.includes('product:PROD-DEMO-NC-20260704'),
      `跨两跳追溯断链，实际：${seen.join(' , ')}`);
  });

  // ── ③ 迁移是归一而不是丢弃 ──────────────────────────────────────────────
  check('v85 把旧词汇归一而不是删行', () => {
    const Database = require('better-sqlite3');
    const legacy = new Database(':memory:');
    legacy.exec(`CREATE TABLE batch_genealogy (
      id INTEGER PRIMARY KEY AUTOINCREMENT, parent_kind TEXT NOT NULL, parent_code TEXT NOT NULL,
      child_kind TEXT NOT NULL, child_code TEXT NOT NULL, task_id INTEGER,
      source TEXT NOT NULL DEFAULT 'auto', note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(parent_kind, parent_code, child_kind, child_code))`);
    const ins = legacy.prepare(`INSERT INTO batch_genealogy (parent_kind, parent_code, child_kind, child_code, source) VALUES (?,?,?,?,'legacy')`);
    ins.run('raw', 'L-M1', 'batch', 'L-B1');
    ins.run('batch', 'L-B1', 'product', 'L-Q1');
    const { migrateV85ForTest } = require(path.join(root, 'dist', 'main', 'db-migrations'));
    migrateV85ForTest(legacy);
    const rows = legacy.prepare('SELECT parent_kind, parent_code, child_kind, child_code FROM batch_genealogy ORDER BY id').all();
    assert.strictEqual(rows.length, 2, '归一不得丢行');
    assert.deepStrictEqual(rows[0], { parent_kind: 'material', parent_code: 'L-M1', child_kind: 'production', child_code: 'L-B1' });
    assert.deepStrictEqual(rows[1], { parent_kind: 'production', parent_code: 'L-B1', child_kind: 'product', child_code: 'L-Q1' });
    legacy.close();
  });
  check('v85 遇到无法归一的种类整包报错而不是静默丢行', () => {
    const Database = require('better-sqlite3');
    const legacy = new Database(':memory:');
    legacy.exec(`CREATE TABLE batch_genealogy (
      id INTEGER PRIMARY KEY AUTOINCREMENT, parent_kind TEXT NOT NULL, parent_code TEXT NOT NULL,
      child_kind TEXT NOT NULL, child_code TEXT NOT NULL, task_id INTEGER,
      source TEXT NOT NULL DEFAULT 'auto', note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(parent_kind, parent_code, child_kind, child_code))`);
    legacy.prepare(`INSERT INTO batch_genealogy (parent_kind, parent_code, child_kind, child_code, source) VALUES ('mystery','M1','product','Q1','legacy')`).run();
    const { migrateV85ForTest } = require(path.join(root, 'dist', 'main', 'db-migrations'));
    assert.throws(() => migrateV85ForTest(legacy), /mystery/, '未知种类必须报错并整包回滚');
    assert.strictEqual(legacy.prepare('SELECT COUNT(*) AS n FROM batch_genealogy').get().n, 1, '报错后原行必须还在');
    legacy.close();
  });

  // ── ④ 批次选择器的候选来源 ──────────────────────────────────────────────
  check('生产批次候选含黄金批次且标注已成边', () => {
    const rows = batchTraceService.listBatchCodes('production');
    const hit = rows.find(r => r.code === 'NC-GOLDEN-BATCH-20260704');
    assert.ok(hit, `生产批次候选应含黄金批次，实际：${rows.map(r => r.code).join(',')}`);
    assert.ok(hit.edge_count > 0, '黄金批次已成边，edge_count 应 > 0');
  });
  check('原料批次候选含演示原料批次', () => {
    const rows = batchTraceService.listBatchCodes('material');
    assert.ok(rows.some(r => r.code === 'RM-DEMO-FCC-20260704'),
      `原料批次候选应含 RM-DEMO-FCC-20260704，实际：${rows.map(r => r.code).join(',')}`);
  });
  check('尚未成边的批次也进候选（edge_count=0）', () => {
    db.prepare(`INSERT INTO analysis_tasks (task_code, task_name, task_type, process_code, linked_batch_code, creator_name, target_summary, created_at)
                VALUES ('TC64-ORPHAN', 'B3 候选探针', '工艺优化', 'needle_coke', 'TC64-NOEDGE-BATCH', 'TC64', '候选探针', datetime('now'))`).run();
    const rows = batchTraceService.listBatchCodes('production');
    const hit = rows.find(r => r.code === 'TC64-NOEDGE-BATCH');
    assert.ok(hit, '未成边的生产批次也必须可选，否则新库里选择器恒空、回填按钮无从下手');
    assert.strictEqual(hit.edge_count, 0, '未成边的批次 edge_count 必须为 0，界面据此标注');
  });
  check('非法种类查询候选被拒绝', () => {
    assert.throws(() => batchTraceService.listBatchCodes('raw'), /material/);
  });

  // ── ⑤ 界面确实是「选择而不是手输」 ──────────────────────────────────────
  check('案例复盘页批次码为选择器而非文本框', () => {
    const fs = require('fs');
    const page = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-case-review.js'), 'utf8');
    assert.ok(!/<input id="caseTraceCode"/.test(page), '批次码不得再是手输文本框');
    assert.ok(/<select id="caseTraceCode"/.test(page), '批次码必须是选择器');
    assert.ok(/trace\.listCodes/.test(page), '选择器必须由后端候选驱动，不得前端臆造');
  });

  console.log(`\n通过 ${passed.length} 项：`);
  passed.forEach(n => console.log(`  ✓ ${n}`));
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 项：`);
    failed.forEach(n => console.log(`  ✗ ${n}`));
  }
  console.log(`\nTC64-GENEALOGY：${passed.length}/${passed.length + failed.length}`);
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main).catch(e => { console.error(e); app.exit(1); });
