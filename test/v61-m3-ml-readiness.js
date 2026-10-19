'use strict';

/* V6.1 M3: process-scoped, batch-independent ML readiness aggregation. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-m3-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'm3.db'));
    const db = database.getDatabase();
    const { mlReadinessService, evaluateMlReadiness } = require(path.join(root, 'dist', 'services', 'ml-readiness-service'));
    const { productionBatchAccessService } = require(
      path.join(root, 'dist', 'services', 'production-batch-access-service'),
    );
    db.pragma('foreign_keys = OFF');

    const insertBatch = db.prepare(`INSERT INTO production_batches
      (id,process_code,batch_type,batch_no,start_time,end_time,status,data_quality_grade,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    const insertWindow = db.prepare(`INSERT INTO batch_process_windows
      (id,batch_id,process_code,window_start,window_end,window_type,steady_state_window_id,created_at)
      VALUES (?,?,?,?,?,?,?,?)`);
    const insertSteadyWindow = db.prepare(`INSERT INTO steady_state_windows
      (window_id,batch_id,win_start,win_end,stats_json,status,process_code)
      VALUES (?,?,?,?,?,'confirmed',?)`);
    const insertLineage = db.prepare(`INSERT INTO data_lineage_records
      (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,batch_id,created_at)
      VALUES (?,?,?,?,?,'INTERNAL',?,?,?,?)`);
    const insertLot = db.prepare(`INSERT INTO material_lots
      (id,material_code,material_name,created_at) VALUES (?,?,?,?)`);
    const insertLink = db.prepare(`INSERT INTO batch_material_links
      (batch_id,material_lot_id,relation_type,created_at) VALUES (?,?,'input',?)`);
    const base = Date.parse('2026-07-01T00:00:00.000Z');
    for (let index = 0; index < 5; index += 1) {
      const batchId = `M3-A-${index + 1}`;
      const start = new Date(base + index * 86_400_000).toISOString();
      const end = new Date(base + index * 86_400_000 + 3_600_000).toISOString();
      insertBatch.run(batchId, 'M3-PC-A', 'process', batchId, start, end, 'confirmed', 'A', start, start);
      insertSteadyWindow.run(index + 1, null, start, end, '{}', 'M3-PC-A');
      insertWindow.run(`M3-W-${index + 1}`, batchId, 'M3-PC-A', start, end, index % 2 ? 'high_load' : 'normal', index + 1, start);
      insertLineage.run(`M3-L-${index + 1}`, 'lab_sample_result', `sample-${index + 1}`, 'quality_target',
        'OBSERVED', 'VERIFIED', 'A', batchId, start);
      insertLot.run(`M3-M-${index + 1}`, index % 2 ? 'RM-B' : 'RM-A', `Raw ${index + 1}`, start);
      insertLink.run(batchId, `M3-M-${index + 1}`, start);
    }
    // 同一生产批次的额外窗口可以增加有效窗口数，但不能增加独立批次数。
    insertSteadyWindow.run(99, null, '2026-07-01T02:00:00.000Z', '2026-07-01T03:00:00.000Z', '{}', 'M3-PC-A');
    insertWindow.run('M3-W-DUP', 'M3-A-1', 'M3-PC-A',
      '2026-07-01T02:00:00.000Z', '2026-07-01T03:00:00.000Z', 'normal', 99, '2026-07-01T03:00:00.000Z');
    // 另一工艺的数据必须完全隔离。
    insertBatch.run('M3-B-1', 'M3-PC-B', 'process', 'M3-B-1',
      '2026-07-01T00:00:00.000Z', '2026-07-01T01:00:00.000Z', 'confirmed', 'A',
      '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z');
    insertSteadyWindow.run(200, null, '2026-07-01T00:00:00.000Z', '2026-07-01T01:00:00.000Z', '{}', 'M3-PC-B');
    insertWindow.run('M3-W-B', 'M3-B-1', 'M3-PC-B',
      '2026-07-01T00:00:00.000Z', '2026-07-01T01:00:00.000Z', 'foreign', 200,
      '2026-07-01T00:00:00.000Z');

    const result = mlReadinessService.get({ process_code: 'M3-PC-A', capability: 'ml_train' }, db);
    assert.strictEqual(result.process_code, 'M3-PC-A', 'TC61-MLREADY-001: result must be process-scoped');
    assert.strictEqual(result.effective_sample_count, 6, 'TC61-MLREADY-002: effective windows are deduplicated by evidence identity');
    assert.strictEqual(result.independent_batch_count, 5, 'TC61-MLREADY-003: same-batch duplicate windows must not inflate independent batches');
    assert.deepStrictEqual(result.verified_labels_by_target, { quality_target: 5 },
      'TC61-MLREADY-004: verified labels must be counted by target and independent batch');
    assert.strictEqual(result.raw_material_domain_count, 2, 'TC61-MLREADY-005: raw-material domain coverage must be derived');
    assert.strictEqual(result.operating_domain_count, 2, 'TC61-MLREADY-005: operating domain coverage must be derived');
    assert(result.time_span_days >= 4, 'TC61-MLREADY-005: time coverage must be derived from evidence timestamps');
    assert.strictEqual(result.runnable, true, 'TC61-MLREADY-006: M1 runnable threshold must be reused');
    assert.strictEqual(result.production_ready, false, 'TC61-MLREADY-006: runnable must not imply production readiness');
    // V6.7 J63 曾在这里分出过 `PRODUCTION_THRESHOLD_ENTRY_UNAVAILABLE`——当时 8 项里
    // 只有 model_qualification 有冻结入口，把另外 7 项报成"管理员还没配"会把用户指向
    // 一个不存在的按钮。**J69 已给 8 项全部接上入口**，那条分型随之成为死码并已删除：
    // 现在"缺门槛"只有一种含义——还没冻。判据因此回到原样（它本来就是对的）。
    assert(result.quality_blockers.some(item => item.code === 'PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'),
      'TC61-MLREADY-006: 缺冻结门槛必须 fail-closed 到 PRODUCTION_THRESHOLD_CONFIGURATION_MISSING，实际='
      + JSON.stringify(result.quality_blockers));
    assert.match(result.evidence_snapshot_id || '', /^m3:[a-f0-9]{64}$/, 'TC61-MLREADY-006: evidence snapshot must be deterministic and reviewable');
    assert(result.next_actions.some(item => item.code === 'CONFIGURE_PRODUCTION_THRESHOLD'));

    const gathered = {
      metric_count: 6,
      evidence_rows: Array.from({ length: 5 }, (_, index) => ({
        batch_id: `M3-A-${index + 1}`,
        evidence_key: `w:${index + 1}`,
        evidence_at: new Date(base + index * 86_400_000).toISOString(),
      })),
      verified_labels_by_target: { quality_target: 5 },
      raw_material_domain_count: 2,
      operating_domain_count: 2,
      blocker_counts: new Map(),
      observed_ood_rate: 0.05,
      evidence_facts: { fixture: 'production-ready' },
    };
    const thresholds = {
      version: 'fixture-v1', process_code: 'M3-PC-A', capability: 'ml_train',
      model_registry_id: null, model_schema_version: 'schema-v1',
      min_effective_samples: 5, min_independent_batches: 5, min_time_span_days: 4,
      min_raw_material_domains: 2, min_operating_domains: 2,
      min_verified_labels_per_target: 5, target_fields: ['quality_target'], max_ood_rate: 0.1,
    };
    const ready = evaluateMlReadiness({ process_code: 'M3-PC-A', capability: 'ml_train' }, gathered, thresholds);
    assert.strictEqual(ready.production_ready, true, 'TC61-MLREADY-007: all configured dimensions and OOD gate should unlock production readiness');
    const oodBlocked = evaluateMlReadiness({ process_code: 'M3-PC-A', capability: 'ml_train' },
      { ...gathered, observed_ood_rate: 0.2 }, thresholds);
    assert.strictEqual(oodBlocked.production_ready, false, 'TC61-MLREADY-007: OOD excess must fail closed');
    assert(oodBlocked.quality_blockers.some(item => item.code === 'OOD_RATE_EXCEEDED'));

    const now = '2026-07-30T00:00:00.000Z';
    const addUser = (username, role) => Number(db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at)
      VALUES (?,?,?, ?,1,?)`).run(username, username, 'test-only-hash', role, now).lastInsertRowid);
    const adminId = addUser('m3-admin', 'admin');
    const explicitOperatorId = addUser('m3-explicit', 'operator');
    const plantOnlyOperatorId = addUser('m3-plant-only', 'operator');
    db.prepare(`INSERT INTO user_access_scopes
      (user_id,process_code,granted_by_user_id,created_at) VALUES (?,?,?,?)`)
      .run(explicitOperatorId, 'M3-PC-A', adminId, now);
    db.prepare(`INSERT INTO user_access_scopes
      (user_id,plant_code,granted_by_user_id,created_at) VALUES (?,?,?,?)`)
      .run(plantOnlyOperatorId, 'M3-PLANT', adminId, now);
    const explicitOperator = {
      id: explicitOperatorId, username: 'm3-explicit', display_name: 'm3-explicit', role: 'operator',
    };
    const plantOnlyOperator = {
      id: plantOnlyOperatorId, username: 'm3-plant-only', display_name: 'm3-plant-only', role: 'operator',
    };
    productionBatchAccessService.assertProcessScope(explicitOperator, 'M3-PC-A');
    assert.throws(
      () => productionBatchAccessService.assertProcessScope(explicitOperator, 'M3-PC-B'),
      error => error && error.errorCode === 'ENTITY_ACCESS_DENIED',
      'TC61-MLREADY-008: readiness queries must fail closed outside explicit process scope',
    );
    assert.throws(
      () => productionBatchAccessService.assertProcessScope(plantOnlyOperator, 'M3-PC-A'),
      error => error && error.errorCode === 'ENTITY_ACCESS_DENIED',
      'TC61-MLREADY-008: a plant-only scope cannot authorize a process-only receipt or readiness aggregate',
    );

    const monitor = [path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js')].concat(fs.readdirSync(path.join(root, 'src', 'renderer', 'pages', 'ml-monitor')).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(root, 'src', 'renderer', 'pages', 'ml-monitor', f))).map((p) => fs.readFileSync(p, 'utf8')).join('\n') /* Z1 ㊿：门槛表单已搬到 ml-monitor/readiness-thresholds.js */;
    const dashboard = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-dashboard.js'), 'utf8');
    const readinessIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'ml-readiness.ts'), 'utf8');
    for (const field of ['effective_sample_count', 'independent_batch_count', 'next_actions', 'quality_blockers']) {
      assert(monitor.includes(field), `ML monitor must render ${field}`);
    }
    assert(dashboard.includes('quality_blockers') && dashboard.includes('next_actions'));
    assert(readinessIpc.includes('parseIpcInput(MlReadinessInput, raw)')
      && readinessIpc.includes('productionBatchAccessService.assertProcessScope'),
    'TC61-MLREADY-008: IPC must use schema validation and the shared fail-closed process guard');
    console.log('V6.1 M3 ML readiness checks passed');
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
