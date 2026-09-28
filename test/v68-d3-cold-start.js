'use strict';

/** V6.8 D3: disclose real paired factory data, frozen D1 thresholds and production eligibility. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const root = path.resolve(__dirname, '..');
let exitCode = 1;

app.whenReady().then(() => {
  const Sqlite = require('better-sqlite3');
  const db = new Sqlite(':memory:');
  const eligibility = require(path.join(root, 'dist', 'services', 'ml-model-eligibility'));
  const { MlReadinessService, deriveMlColdStartState } = require(path.join(root, 'dist', 'services', 'ml-readiness-service'));
  const originalResolve = eligibility.resolveProductionEligibleModel;
  const service = new MlReadinessService();

  try {
    db.exec(`
      CREATE TABLE ml_pool_samples (
        sample_id TEXT PRIMARY KEY, process_code TEXT, production_batch_id TEXT, window_id TEXT,
        label_identity TEXT, lineage_status TEXT, data_origin TEXT
      );
      CREATE TABLE production_batches (
        id TEXT PRIMARY KEY, process_code TEXT, status TEXT, data_quality_grade TEXT
      );
      CREATE TABLE ml_model_registry (id INTEGER PRIMARY KEY, process_code TEXT, status TEXT);
      CREATE TABLE ml_readiness_configuration (
        id INTEGER PRIMARY KEY, process_code TEXT, model_registry_id INTEGER, capability TEXT,
        active INTEGER, thresholds_json TEXT, created_at TEXT
      );
    `);
    eligibility.resolveProductionEligibleModel = () => ({ eligible: false, reasonCode: 'ML_NO_QUALIFIED_MODEL' });

    const empty = service.getProductionColdStartStatus('D3_PC', db);
    assert.strictEqual(empty.state, 'zero_data');
    assert.strictEqual(empty.paired_sample_count, 0);
    assert.strictEqual(empty.paired_batch_count, 0);
    assert.strictEqual(empty.thresholds_frozen, false);
    assert.strictEqual(empty.minimum_sample_count, null, '缺阈值时不造默认数');

    db.prepare("INSERT INTO production_batches VALUES ('B1','D3_PC','confirmed','A')").run();
    db.prepare("INSERT INTO production_batches VALUES ('B2','D3_PC','confirmed','C')").run();
    db.prepare("INSERT INTO ml_model_registry VALUES (9,'D3_PC','active')").run();
    db.prepare(`INSERT INTO ml_readiness_configuration
      (process_code,model_registry_id,capability,active,thresholds_json,created_at)
      VALUES ('D3_PC',9,'model_qualification',1,'{"min_effective_samples":12,"min_independent_batches":4,"min_interval_coverage":0.91}','2026-09-24')`).run();

    const insert = db.prepare(`INSERT INTO ml_pool_samples
      (sample_id,process_code,production_batch_id,window_id,label_identity,lineage_status,data_origin)
      VALUES (?,?,?,?,?,?,?)`);
    insert.run('pair-real', 'D3_PC', 'B1', 'W1', 'LAB-1:YIELD:2026-09-01', 'active', 'IMPORTED');
    insert.run('pair-synthetic', 'D3_PC', 'B1', 'W2', 'LAB-2:YIELD:2026-09-02', 'active', 'SYNTHETIC_DEMO');
    insert.run('pair-mixed', 'D3_PC', 'B1', 'W3', 'LAB-3:YIELD:2026-09-03', 'active', 'MIXED');
    insert.run('pair-legacy', 'D3_PC', 'B1', 'W4', 'LAB-4:YIELD:2026-09-04', 'active', 'LEGACY_EXISTING');
    insert.run('no-label', 'D3_PC', 'B1', 'W5', null, 'active', 'IMPORTED');
    insert.run('stale', 'D3_PC', 'B1', 'W6', 'LAB-6:YIELD:2026-09-06', 'stale', 'IMPORTED');
    insert.run('bad-grade', 'D3_PC', 'B2', 'W7', 'LAB-7:YIELD:2026-09-07', 'active', 'IMPORTED');

    const accumulating = service.getProductionColdStartStatus('D3_PC', db);
    assert.strictEqual(accumulating.state, 'accumulating');
    assert.strictEqual(accumulating.paired_sample_count, 1, '只计有效、真实来源、带稳态窗和化验标签、绑定 A/B 确认批次的样本');
    assert.strictEqual(accumulating.paired_batch_count, 1);
    assert.strictEqual(accumulating.minimum_sample_count, 12);
    assert.strictEqual(accumulating.minimum_batch_count, 4);
    assert.strictEqual(accumulating.minimum_interval_coverage, 0.91);
    assert.strictEqual(accumulating.thresholds_frozen, true);

    assert.strictEqual(deriveMlColdStartState(3, true, null), 'onboarded');
    assert.strictEqual(deriveMlColdStartState(3, false, 'ML_MODEL_ELIGIBILITY_UNAVAILABLE'), 'unavailable');

    const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'ml-readiness.ts'), 'utf8');
    const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const renderer = [path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js')].concat(fs.readdirSync(path.join(root, 'src', 'renderer', 'pages', 'ml-monitor')).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(root, 'src', 'renderer', 'pages', 'ml-monitor', f))).map((p) => fs.readFileSync(p, 'utf8')).join('\n') /* Z1 ㊿：门槛表单已搬到 ml-monitor/readiness-thresholds.js */;
    assert(ipc.includes("mlReadiness:coldStartStatus") && ipc.includes('ctx.requireAuth()')
      && ipc.includes('assertProcessScope(ctx.currentUser(), parsed.data.process_code)'));
    assert(preload.includes("ipcRenderer.invoke('mlReadiness:coldStartStatus'"));
    for (const key of ['zero_data', 'accumulating', 'onboarded', '在此之前，分析依据是规则和工艺知识。', 'thresholds_frozen']) {
      assert(renderer.includes(key), `renderer cold-start disclosure is missing ${key}`);
    }
    exitCode = 0;
    console.log('v68-d3-cold-start: zero-data, accumulating and onboarded disclosure passed');
  } finally {
    eligibility.resolveProductionEligibleModel = originalResolve;
    db.close();
    app.exit(exitCode);
  }
}).catch(error => { console.error(error); app.exit(1); });
