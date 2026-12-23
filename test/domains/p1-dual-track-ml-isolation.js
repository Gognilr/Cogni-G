'use strict';
/**
 * Batch 2（P1）单测（对齐 v132 真实 DDL Schema）：
 * ML 双轨物理隔离（含 ML_MODEL_DIR 环境变量派生隔离）+ 探索轨 EXPLORATORY_ONLY 门卫
 * + 生产上岗 5 步阶梯 + 就地补填 r 同步回写 field_dictionary.repeatability_r。
 */
const assert = require('assert');
const { execFileSync } = require('child_process');
const path = require('path');
const Database = require('better-sqlite3');

const {
  EXPLORATORY_QUALIFICATION,
  assertExploratoryQualification,
  getExploratoryOverview,
  getExploratoryOverviewAsync,
  runExploratoryWhatIf,
  runExploratoryWhatIfAsync,
  findSimilarExploratoryBatches,
  findSimilarExploratoryBatchesAsync,
  saveRepeatabilityR,
} = require('../../dist/services/exploratory-ml-service');
const { upSmartDropAndCdprTables } = require('../../dist/main/migrations/v132');

function runPythonIsolationTest() {
  const pyCode = [
    'import os, tempfile, json',
    'from pathlib import Path',
    'import sys',
    `sys.path.insert(0, ${JSON.stringify(path.resolve(__dirname, '../../ml'))})`,
    'from engines import exploratory as ex',
    'with tempfile.TemporaryDirectory() as td:',
    '    prod_dir = (Path(td) / "userData" / "ml_models").resolve()',
    '    prod_dir.mkdir(parents=True, exist_ok=True)',
    '    os.environ["ML_MODEL_DIR"] = str(prod_dir)',
    '    os.environ.pop("ML_EXPLORATORY_DIR", None)',
    '    derived = ex.resolve_exploratory_dir("PROC_PACKAGED")',
    '    assert derived.parent.name == "models_exploratory", f"unexpected derived dir: {derived}"',
    '    assert derived.parent.parent == prod_dir.parent, "must sit alongside userData ml_models"',
    '    assert prod_dir not in derived.parents and derived != prod_dir',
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
    '    # 拒绝与生产目录重叠（默认生产目录与环境变量生产目录均拒绝）',
    '    for forbidden in (ex.DEFAULT_PRODUCTION_ROOT, prod_dir):',
    '        bad2 = False',
    '        try:',
    '            ex.resolve_exploratory_dir("PROC_TEST", base_dir=forbidden)',
    '        except ValueError:',
    '            bad2 = True',
    '        assert bad2, f"must reject overlap with production models dir: {forbidden}"',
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

function createRealSchemaDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE field_dictionary (
      field_code TEXT PRIMARY KEY,
      field_name TEXT NOT NULL,
      unit TEXT,
      process_code TEXT,
      repeatability_r REAL,
      repeatability_note TEXT,
      updated_at TEXT
    );
    CREATE TABLE constraint_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_code TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE industrial_limits (
      param_code TEXT PRIMARY KEY,
      param_name TEXT NOT NULL,
      min_value REAL NOT NULL,
      max_value REAL NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action_code TEXT NOT NULL,
      action_target_type TEXT NOT NULL,
      action_target_id INTEGER NOT NULL DEFAULT 0,
      action_target_uuid TEXT,
      operator_name TEXT NOT NULL,
      detail_json TEXT
    );
    INSERT INTO field_dictionary (field_code, field_name, unit, process_code, repeatability_r)
    VALUES ('收率', '收率', '%', 'PROC-A', NULL);
    INSERT INTO constraint_rules (rule_code, enabled) VALUES ('CR-01', 1);
    INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, enabled)
    VALUES ('TEMP_01', '温度', 100, 260, 1);
  `);
  upSmartDropAndCdprTables(db);
  return db;
}

function runNodeIsolationTest() {
  // 1. 强门卫：拒绝 productionEligible=true 或篡改 qualification
  assert.throws(() => assertExploratoryQualification({ productionEligible: true }), /EXPLORATORY_CANNOT_PROMOTE_TO_PRODUCTION/);
  assert.throws(() => assertExploratoryQualification({ production_eligible: true }), /EXPLORATORY_CANNOT_PROMOTE_TO_PRODUCTION/);
  assert.throws(() => assertExploratoryQualification({ qualification: 'PRODUCTION_READY' }), /EXPLORATORY_QUALIFICATION_VIOLATION/);

  // 2. 构建对齐真实 Schema 的内存 DB，灌入自由历史汇总表样本
  const db = createRealSchemaDb();
  db.prepare(`
    INSERT INTO summary_table_imports (
      id, file_name, process_code, input_columns_json, outcome_columns_json, ignored_columns_json, warnings_json, created_at
    ) VALUES ('STB-1', 'hist.csv', 'PROC-A', '[]', '[]', '[]', '[]', '2026-12-23T00:00:00.000Z')
  `).run();
  const insert = db.prepare('INSERT INTO summary_table_import_rows (batch_id, row_index, inputs_json, outcomes_json) VALUES (?, ?, ?, ?)');
  for (let i = 0; i < 12; i++) {
    const temp = 175 + i * 2;
    const pressure = 1.1 + i * 0.05;
    const y = 88 + i * 0.7;
    insert.run('STB-1', i + 1, JSON.stringify({ '温度': temp, '压力': pressure }), JSON.stringify({ '收率': Number(y.toFixed(2)) }));
  }

  // 3. 概览 + 5 步上岗阶梯（补 r 前第 3 步为 pending，第 4 步基于真实 enabled=1 为 done）
  const before = getExploratoryOverview('PROC-A', { db });
  assert.strictEqual(before.qualification, EXPLORATORY_QUALIFICATION);
  assert.strictEqual(before.productionEligible, false);
  assert.strictEqual(before.sampleCount, 12);
  assert.strictEqual(before.promotionLadder.length, 5);
  assert.strictEqual(before.promotionLadder.find(s => s.key === 'samples').status, 'done');
  assert.strictEqual(before.promotionLadder.find(s => s.key === 'exploratory_fit').status, 'done');
  assert.strictEqual(before.promotionLadder.find(s => s.key === 'repeatability_r').status, 'pending');
  assert.strictEqual(before.promotionLadder.find(s => s.key === 'safety_rules').status, 'done', '应识别真实的 constraint_rules/industrial_limits enabled=1');
  assert.strictEqual(before.promotionLadder.find(s => s.key === 'human_approval').status, 'blocked');

  // 4. 就地补填重复性限 r → 直写权威表 field_dictionary.repeatability_r 并记录审计，第 3 步变 done
  const savedR = saveRepeatabilityR({ processCode: 'PROC-A', fieldCode: '收率', rValue: 0.45, unit: '%', note: '化验室提供' }, { username: 'eng1' }, { db });
  assert.strictEqual(savedR.rValue, 0.45);
  const dictRow = db.prepare('SELECT repeatability_r, repeatability_note FROM field_dictionary WHERE field_code = ?').get('收率');
  assert.strictEqual(dictRow.repeatability_r, 0.45, '必须同步回写权威列 field_dictionary.repeatability_r');
  assert.strictEqual(dictRow.repeatability_note, '化验室提供');
  const auditRow = db.prepare("SELECT operator_name FROM audit_logs WHERE action_code = 'REPEATABILITY_R_SAVED'").get();
  assert.strictEqual(auditRow.operator_name, 'eng1');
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

async function runSidecarBridgeTest() {
  const db = createRealSchemaDb();
  db.prepare(`
    INSERT INTO summary_table_imports (
      id, file_name, process_code, input_columns_json, outcome_columns_json, ignored_columns_json, warnings_json, created_at
    ) VALUES ('STB-2', 'hist2.csv', 'PROC-PY', '[]', '[]', '[]', '[]', '2026-12-23T00:00:00.000Z')
  `).run();
  const insert = db.prepare('INSERT INTO summary_table_import_rows (batch_id, row_index, inputs_json, outcomes_json) VALUES (?, ?, ?, ?)');
  for (let i = 0; i < 6; i++) {
    insert.run('STB-2', i + 1, JSON.stringify({ temp: 180 + i * 3, press: 1.2 + i * 0.05 }), JSON.stringify({ yield: 90 + i * 1.1 }));
  }

  const calls = [];
  let trained = false;
  const fakeSidecar = async (endpoint, payload) => {
    calls.push(endpoint);
    if (endpoint === 'status') {
      return { ok: true, trained, sample_count: trained ? 6 : 0, track: 'exploratory', qualification: 'EXPLORATORY_ONLY', production_eligible: false };
    }
    if (endpoint === 'train') {
      trained = true;
      return { ok: true, sample_count: payload.rows.length, r2: 0.98, track: 'exploratory', qualification: 'EXPLORATORY_ONLY', production_eligible: false };
    }
    if (endpoint === 'shap') {
      return {
        ok: true,
        target_name: 'yield',
        sample_count: 6,
        r2: 0.98,
        shap_ranking: [{ feature: 'temp', importance: 0.7, direction: 'positive', coef: 0.35, mean: 187.5, min: 180, max: 195 }],
        track: 'exploratory',
        qualification: 'EXPLORATORY_ONLY',
        production_eligible: false,
      };
    }
    if (endpoint === 'whatif') {
      return {
        ok: true,
        target_name: 'yield',
        predicted: 93.4,
        contributions: [{ feature: 'temp', value: 189, baseline: 187.5, effect: 0.525 }],
        reverse_hint: { feature: 'temp', current: 189, suggested: 192, clamped_to_history: false, target_value: 94.5 },
        track: 'exploratory',
        qualification: 'EXPLORATORY_ONLY',
        production_eligible: false,
      };
    }
    if (endpoint === 'similar') {
      return {
        ok: true,
        target_name: 'yield',
        matches: [{ rank: 1, sample_index: 3, distance: 0.12, similarity: 0.8929, outcome: 92.2, inputs: { temp: 186, press: 1.3 } }],
        track: 'exploratory',
        qualification: 'EXPLORATORY_ONLY',
        production_eligible: false,
      };
    }
    throw new Error('unexpected endpoint: ' + endpoint);
  };

  // 1. 正常打通 Python 侧车链路
  const ov = await getExploratoryOverviewAsync('PROC-PY', { db, sidecarCall: fakeSidecar });
  assert.strictEqual(ov.source, 'python_sidecar');
  assert.strictEqual(ov.qualification, EXPLORATORY_QUALIFICATION);
  assert.strictEqual(ov.productionEligible, false);
  assert.ok(calls.includes('train') && calls.includes('shap'));

  const wi = await runExploratoryWhatIfAsync('PROC-PY', { temp: 189, press: 1.35 }, 94.5, { db, sidecarCall: fakeSidecar });
  assert.strictEqual(wi.source, 'python_sidecar');
  assert.strictEqual(wi.predicted, 93.4);
  assert.strictEqual(wi.reverseHint.suggested, 192);

  const sim = await findSimilarExploratoryBatchesAsync('PROC-PY', { temp: 186, press: 1.3 }, 3, { db, sidecarCall: fakeSidecar });
  assert.strictEqual(sim.source, 'python_sidecar');
  assert.strictEqual(sim.matches.length, 1);

  // 2. 侧车离线自动降级 local_ts_fallback
  const offlineCaller = async () => { throw new Error('ECONNREFUSED'); };
  const fb = await getExploratoryOverviewAsync('PROC-PY', { db, sidecarCall: offlineCaller });
  assert.strictEqual(fb.source, 'local_ts_fallback');
  assert.strictEqual(fb.qualification, EXPLORATORY_QUALIFICATION);

  // 3. 侧车返回篡改的 production_eligible=true 必须硬拒绝，不得静默降级
  const tamperedCaller = async () => ({ ok: true, trained: true, sample_count: 6, qualification: 'EXPLORATORY_ONLY', production_eligible: true });
  await assert.rejects(
    () => getExploratoryOverviewAsync('PROC-PY', { db, sidecarCall: tamperedCaller }),
    /EXPLORATORY_CANNOT_PROMOTE_TO_PRODUCTION/,
  );

  db.close();
}

(async () => {
  runPythonIsolationTest();
  runNodeIsolationTest();
  await runSidecarBridgeTest();
  console.log('PASS: p1-dual-track-ml-isolation (Python ML_MODEL_DIR + Real Schema + Sidecar Bridge verified)');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
