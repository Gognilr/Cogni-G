'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, ipcMain } = require('electron');
const { dist } = require('./helpers/s4-deduction-world');

let failed = 0;
let scratch;
let dbModule;
let oldHandle;
app.whenReady().then(async () => {
  scratch = fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-luna-g2-g5-'));
  try {
    app.setPath('userData', scratch);
    dbModule = require(dist('main', 'database'));
    dbModule.initDatabase(path.join(scratch, 'g2-g5.db'));
    const db = dbModule.getDatabase();
    require(dist('services', 'seed-data')).initializeSeedData();

    // G2：走正式 detectSteadyWindows；命中的拒绝窗必须保留，且不得重建为 candidate。
    const processCode = 'G2_SERVICE_CONTRACT';
    db.prepare('INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?,?,1)')
      .run(processCode, 'G2 动态服务夹具');
    db.prepare(`INSERT INTO field_dictionary
      (field_code,field_name,unit,canonical_unit,data_type,field_category,process_code,is_steady_key,is_steady_required)
      VALUES ('g2_service_temp','G2温度','℃','degC','number','process',?,1,0)`).run(processCode);
    const importedAt = new Date().toISOString();
    db.prepare(`INSERT INTO historian_import_batches (file_name,file_sha256,imported_at,row_count,time_from,time_to)
      VALUES ('g2-service.csv','g2-service-contract-sha',?,121,'2026-02-01T00:00:00','2026-02-01T10:00:00')`).run(importedAt);
    const batchId = Number(db.prepare('SELECT batch_id FROM historian_import_batches WHERE file_sha256=?').get('g2-service-contract-sha').batch_id);
    const t0 = new Date(2026, 1, 1, 0, 0, 0).getTime();
    const readings = [];
    for (let i = 0; i <= 120; i++) {
      const d = new Date(t0 + i * 5 * 60_000);
      const stamp = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}T${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
      const hours = i * 5 / 60;
      let value;
      if (hours <= 4) value = 100 + 0.1 * Math.sin(i);
      else if (hours <= 6) value = 100 + (hours - 4) * 100;
      else value = 300 + 0.1 * Math.sin(i);
      readings.push({ sampledAt: stamp, value });
    }
    require('./helpers/canonical-historian-fixture')(db, {
      batchId,
      processCode,
      fieldCode: 'g2_service_temp',
      readings,
    });
    const windowStart = '2026-02-01T00:00:00';
    const windowEnd = '2026-02-01T04:00:00';
    db.prepare(`INSERT INTO steady_state_windows (batch_id,win_start,win_end,stats_json,status,process_code)
      VALUES (?,?,?,'{}','rejected',?)`).run(batchId, windowStart, windowEnd, processCode);
    const detection = require(dist('services', 'historian-import-service')).historianImportService
      .detectSteadyWindows(batchId, { windowHours: 2, stepMinutes: 30 }, processCode);
    assert.strictEqual(db.prepare(`SELECT COUNT(*) n FROM steady_state_windows
      WHERE batch_id=? AND win_start=? AND win_end=? AND process_code=? AND status='rejected'`)
      .get(batchId, windowStart, windowEnd, processCode).n, 1,
      'G2_REJECTED_WINDOW_STABLE_AFTER_DETECTION: the exact rejected decision remains stored');
    assert.strictEqual(db.prepare(`SELECT COUNT(*) n FROM steady_state_windows
      WHERE batch_id=? AND win_start=? AND win_end=? AND process_code=? AND status='candidate'`)
      .get(batchId, windowStart, windowEnd, processCode).n, 0,
      'G2_REJECTED_WINDOW_NOT_RECREATED: running detector must not recreate rejected key as candidate');
    assert.ok(detection.windows.some(w => w.win_start !== windowStart || w.win_end !== windowEnd),
      'G2_DETECTOR_CONTINUES_OTHER_WINDOWS: rejecting one exact interval must not stop independent valid windows');
    console.log('PASS G2_REJECTED_WINDOW_NOT_RECREATED');

    // G3：真实 repository 按两个不同工艺的显式 area 定义隔离手工经验；不触及空范围裁定。
    const repo = require(dist('repositories', 'rule-repository')).ruleRepository;
    const areaA = 'G3_AREA_A';
    const areaB = 'G3_AREA_B';
    for (const [pc, area] of [[processCode, areaA], ['G3_OTHER_PROCESS', areaB]]) {
      db.prepare('INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?,?,1)')
        .run(pc, `G3 ${pc}`);
      db.prepare(`INSERT INTO cp_graph_area_defs (area_code,area_name,area_segment,sort_order,process_code)
        VALUES (?, ?, 'G3', 1, ?)`).run(area, area, pc);
      repo.createExpertExperience({ experience_code: `${area}-EXP`, experience_title: `${area}经验`,
        experience_type: 'parameter_control', applicable_area_code: area,
        applicability_scope: 'PROCESS', applicable_process_code: pc,
        recommended_action: '合成动作', experience_body: '合成经验内容', owner_expert_name: 'G3合成专家', enabled: true });
    }
    const listedA = repo.listExpertExperiences({ enabled: true, process_code: processCode });
    assert.ok(listedA.some(row => row.experience_code === `${areaA}-EXP`),
      'G3_EXPLICIT_AREA_EXPERIENCE_VISIBLE_IN_OWN_PROCESS: explicitly scoped experience should be returned for its process');
    assert.ok(!listedA.some(row => row.experience_code === `${areaB}-EXP`),
      'G3_EXPLICIT_AREA_EXPERIENCE_ISOLATED: explicit area from another process must not leak');
    console.log('PASS G3_EXPLICIT_AREA_EXPERIENCE_ISOLATED');

    // G4：真实配置写入/设默认路径与在线共用可用性判定保持同口径，不访问 provider。
    const modelConfig = require(dist('services', 'model-config-service'));
    const configService = modelConfig.modelConfigService;
    const usable = modelConfig.isProviderOnlineUsable;
    const addProvider = (id, type, key) => configService.saveProvider({ id, name: id,
      provider_type: type, vendor: 'custom', endpoint_url: type === 'local' ? 'http://localhost:1234/v1/chat/completions' : 'https://example.invalid/v1/chat/completions',
      api_key: key, model_name: 'synthetic-model', enabled: false, is_default: false });
    const missing = addProvider('g4-empty-key', 'cloud', '');
    const short = addProvider('g4-short-key', 'cloud', '1234');
    const valid = addProvider('g4-valid-key', 'cloud', 'synthetic-g4-key');
    const local = addProvider('g4-local', 'local', '');
    assert.strictEqual(usable(missing), false);
    assert.strictEqual(usable(short), false);
    assert.strictEqual(usable(valid), true);
    assert.strictEqual(usable(local), true);
    assert.strictEqual(configService.setDefaultProvider(missing.id), false,
      'G4_UNUSABLE_CLOUD_CANNOT_BECOME_DEFAULT: empty-key cloud provider must be rejected');
    assert.strictEqual(configService.setDefaultProvider(short.id), false,
      'G4_UNUSABLE_CLOUD_CANNOT_BECOME_DEFAULT: short-key cloud provider must be rejected');
    assert.strictEqual(configService.setDefaultProvider(valid.id), true,
      'G4_USABLE_CLOUD_CAN_BECOME_DEFAULT: synthetic usable provider can be activated');
    assert.strictEqual(configService.getProvider(valid.id).enabled, true);
    assert.strictEqual(configService.getDefaultProvider().id, valid.id);
    assert.strictEqual(configService.setDefaultProvider(local.id), true,
      'G4_LOCAL_PROVIDER_USABLE_WITHOUT_KEY: local provider remains usable without cloud credentials');
    assert.strictEqual(configService.getDefaultProvider().id, local.id);
    console.log('PASS G4_PROVIDER_CONFIG_AND_ONLINE_USABILITY_PARITY');

    // G5：实际 dashboard mlEngine:status IPC handler 返回的覆盖批次与全部已确认批次分别计数。
    const now = new Date().toISOString();
    for (const id of ['G5_CONFIRMED_1', 'G5_CONFIRMED_2']) {
      db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,data_quality_grade,created_at,updated_at)
        VALUES (?, 'G5_PROCESS', 'process', ?, 'confirmed', 'A', ?, ?)`).run(id, id, now, now);
    }
    // 有效配对样本只关联第一批，第二批仅计入全部已确认批次。
    db.prepare(`INSERT INTO ml_training_snapshots
      (snapshot_id,process_code,snapshot_json,snapshot_sha256,production_batch_ids_json,import_receipt_ids_json,window_ids_json,label_ids_json,quality_rule_version,code_version,model_schema_version,created_by_name,created_at)
      VALUES ('G5_SNAPSHOT','G5_PROCESS','{}',?, '["G5_CONFIRMED_1"]','[]','["G5_WINDOW_1"]','["G5_LABEL_1"]','g5-quality','g5-code','g5-schema','G5 fixture',?)`)
      .run('5'.repeat(64), now);
    db.prepare(`INSERT INTO ml_pool_samples
      (sample_id,snapshot_id,process_code,production_batch_id,window_id,label_identity,sample_json,sample_sha256,lineage_status,created_at,data_origin)
      VALUES ('G5_SAMPLE_1','G5_SNAPSHOT','G5_PROCESS','G5_CONFIRMED_1','G5_WINDOW_1','G5_LABEL_1','{}',?,'active',?,'REAL_PRODUCTION')`)
      .run('6'.repeat(64), now);
    const ipcContext = require(dist('main', 'ipc-context'));
    const batchAccess = require(dist('services', 'production-batch-access-service')).productionBatchAccessService;
    ipcContext.setCurrentUser({ id: 1, username: 'g5-admin', display_name: 'G5 Admin', role: 'admin' });
    const originalAssertScope = batchAccess.assertProcessScope;
    batchAccess.assertProcessScope = () => {};
    const handlers = new Map();
    oldHandle = ipcMain.handle;
    ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); };
    require(dist('main', 'ipc', 'ml-readiness')).registerMlReadinessHandlers(ipcContext.createIpcContext());
    const response = await handlers.get('mlEngine:status')({}, { process_code: 'G5_PROCESS' });
    ipcMain.handle = oldHandle;
    batchAccess.assertProcessScope = originalAssertScope;
    assert.strictEqual(response.ok, true, 'G5 dashboard IPC should return success for authorized synthetic process');
    assert.strictEqual(response.data.paired_batch_count, 1,
      'G5_PAIRED_COVERAGE_COUNTS_ELIGIBLE_BATCHES: exactly one batch has paired training evidence');
    assert.strictEqual(response.data.confirmed_production_batch_count, 2,
      'G5_CONFIRMED_BATCH_COUNT_REMAINS_SEPARATE: both batches are confirmed');
    assert.notStrictEqual(response.data.paired_batch_count, response.data.confirmed_production_batch_count,
      'G5 paired coverage and total confirmed batches must remain distinct measures');
    console.log('PASS G5_DASHBOARD_IPC_PAIRED_COVERAGE_DISTINCT');
  } catch (error) {
    failed++;
    console.error(error.stack || error);
  } finally {
    if (oldHandle) ipcMain.handle = oldHandle;
    try { if (dbModule) dbModule.closeDatabase(); } catch {}
    console.log(JSON.stringify({ failed, scratch }));
    app.exit(failed ? 1 : 0);
  }
});
