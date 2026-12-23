'use strict';
/**
 * Batch 2（P1）单测：ML 双轨物理隔离 + 探索轨 EXPLORATORY_ONLY 门卫 + 生产上岗 5 步阶梯 + 就地补填 r。
 */
const assert = require('assert');
const { execFileSync } = require('child_process');
const path = require('path');
const Database = require('better-sqlite3');

const {
  EXPLORATORY_QUALIFICATION,
  assertExploratoryQualification,
  getExploratoryOverview,
  runExploratoryWhatIf,
  findSimilarExploratoryBatches,
  saveRepeatabilityR,
} = require('../../dist/services/exploratory-ml-service');

function runPythonIsolationTest() {
  const pyCode = [
    'import tempfile, json',
    'from pathlib import Path',
    'import sys',
    `sys.path.insert(0, ${JSON.stringify(path.resolve(__dirname, '../../ml'))})`,
    'from engines import exploratory as ex',
    'with tempfile.TemporaryDirectory() as td:',
    '    root = Path(td) / "models_exploratory"',
    '    rows = [',
    '        {"temp": 180, "pressure": 1.2, "yield": 90.0},',
    '        {"temp": 185, "pressure": 1.3, "yield": 92.5},',
    '        {"temp": 190, "pressure": 1.4, "yield": 94.8},',
    '        {"temp": 195, "pressure": 1.5, "yield": 96.5},',
    '    ]',
    '    tr = ex.train_exploratory("PROC_TEST", rows, ["temp", "pressure"], "yield", base_dir=root)',
    '    assert tr["ok"] is True',
    '    assert tr["qualification"] == "EXPLORATORY_ONLY"',
    '    assert tr["production_eligible"] is False',
    '    assert "models_exploratory" in tr["model_path"]',
    '    # 拒绝路径穿越',
    '    bad = False',
    '    try:',
    '        ex.resolve_exploratory_dir("../models", base_dir=root)',
    '    except ValueError:',
    '        bad = True',
    '    assert bad, "must reject path traversal"',
    '    # 拒绝与生产目录重叠',
    '    bad2 = False',
    '    try:',
    '        ex.resolve_exploratory_dir("PROC_TEST", base_dir=ex.DEFAULT_PRODUCTION_ROOT)',
    '    except ValueError:',
    '        bad2 = True',
    '    assert bad2, "must reject overlap with production models dir"',
    '    wi = ex.whatif_simulate("PROC_TEST", {"temp": 188, "pressure": 1.35}, target_value=95.0, base_dir=root)',
    '    assert wi["ok"] is True and wi["qualification"] == "EXPLORATORY_ONLY"',
    '    assert wi["reverse_hint"] is not None',
    '    sim = ex.find_similar_batches("PROC_TEST", {"temp": 185, "pressure": 1.3}, top_k=2, base_dir=root)',
    '    assert sim["ok"] is True and len(sim["matches"]) == 2',
    '    print("PY_ISOLATION_OK")',
  ].join('\n');
  const out = execFileSync('python', ['-c', pyCode], { encoding: 'utf8' });
  assert.ok(out.includes('PY_ISOLATION_OK'), `Python test failed: ${out}`);
}

function runNodeIsolationTest() {
  // 1. 强门卫：拒绝 productionEligible=true 或篡改 qualification
  assert.throws(() => assertExploratoryQualification({ productionEligible: true }), /EXPLORATORY_CANNOT_PROMOTE_TO_PRODUCTION/);
  assert.throws(() => assertExploratoryQualification({ production_eligible: true }), /EXPLORATORY_CANNOT_PROMOTE_TO_PRODUCTION/);
  assert.throws(() => assertExploratoryQualification({ qualification: 'PRODUCTION_READY' }), /EXPLORATORY_QUALIFICATION_VIOLATION/);

  // 2. 构建内存 DB，灌入自由历史汇总表样本
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE summary_table_imports (
      id TEXT PRIMARY KEY,
      process_code TEXT
    );
    CREATE TABLE summary_table_import_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT NOT NULL,
      inputs_json TEXT NOT NULL,
      outcomes_json TEXT NOT NULL
    );
    INSERT INTO summary_table_imports (id, process_code) VALUES ('STB-1', 'PROC-A');
  `);
  const insert = db.prepare('INSERT INTO summary_table_import_rows (batch_id, inputs_json, outcomes_json) VALUES (?, ?, ?)');
  for (let i = 0; i < 12; i++) {
    const temp = 175 + i * 2;
    const pressure = 1.1 + i * 0.05;
    const y = 88 + i * 0.7;
    insert.run('STB-1', JSON.stringify({ '温度': temp, '压力': pressure }), JSON.stringify({ '收率': Number(y.toFixed(2)) }));
  }

  // 3. 概览 + 5 步上岗阶梯（补 r 前第 3 步为 pending）
  const before = getExploratoryOverview('PROC-A', { db });
  assert.strictEqual(before.qualification, EXPLORATORY_QUALIFICATION);
  assert.strictEqual(before.productionEligible, false);
  assert.strictEqual(before.sampleCount, 12);
  assert.strictEqual(before.promotionLadder.length, 5);
  assert.strictEqual(before.promotionLadder.find(s => s.key === 'samples').status, 'done');
  assert.strictEqual(before.promotionLadder.find(s => s.key === 'exploratory_fit').status, 'done');
  assert.strictEqual(before.promotionLadder.find(s => s.key === 'repeatability_r').status, 'pending');
  assert.strictEqual(before.promotionLadder.find(s => s.key === 'human_approval').status, 'blocked');

  // 4. 就地补填重复性限 r → 第 3 步立即变 done
  const savedR = saveRepeatabilityR({ processCode: 'PROC-A', fieldCode: '收率', rValue: 0.45, unit: '%', note: '化验室提供' }, { username: 'eng1' }, { db });
  assert.strictEqual(savedR.rValue, 0.45);
  const after = getExploratoryOverview('PROC-A', { db });
  assert.strictEqual(after.promotionLadder.find(s => s.key === 'repeatability_r').status, 'done');
  assert.strictEqual(after.promotionLadder.find(s => s.key === 'human_approval').status, 'blocked', '补填 r 后仍必须人工审批上岗');

  // 5. What-if 与反推 & 相似批次
  const wi = runExploratoryWhatIf('PROC-A', { '温度': 185, '压力': 1.35 }, 95, { db });
  assert.strictEqual(wi.qualification, EXPLORATORY_QUALIFICATION);
  assert.ok(typeof wi.predicted === 'number' && Number.isFinite(wi.predicted));
  assert.ok(wi.reverseHint && Number.isFinite(wi.reverseHint.suggested));

  const sim = findSimilarExploratoryBatches('PROC-A', { '温度': 185, '压力': 1.35 }, 3, { db });
  assert.strictEqual(sim.qualification, EXPLORATORY_QUALIFICATION);
  assert.strictEqual(sim.matches.length, 3);
  assert.ok(sim.matches[0].similarity >= sim.matches[1].similarity);

  db.close();
}

runPythonIsolationTest();
runNodeIsolationTest();
console.log('PASS: p1-dual-track-ml-isolation (Python + Node isolation verified)');
