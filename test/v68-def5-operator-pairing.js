'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, ipcMain } = require('electron');
app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(require('./helpers/qa-scratch')('E:/CogniG-scratch/def5-operator-20261010-'));
  app.setPath('userData', dir);
  const database = require('../dist/main/database');
  const oldHandle = ipcMain.handle;
  try {
    const db = database.initDatabase(path.join(dir, 'fixture.db'));
    const pc = 'def5_fixture';
    const context = require('../dist/main/ipc-context');
    const uid = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('def5','合成操作员','x','operator')").run().lastInsertRowid);
    context.setCurrentUser({ id: uid, username: 'def5', display_name: '合成操作员', role: 'operator' });
    db.prepare('INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)').run(pc, '合成配对工艺');
    db.prepare('INSERT INTO user_access_scopes(user_id,process_code,granted_by_user_id,created_at) VALUES(?,?,?,?)').run(uid, pc, uid, new Date().toISOString());
    for (const [code, category] of [['def5_temp', 'process'], ['def5_quality', 'product']]) {
      db.prepare(`INSERT INTO field_dictionary(field_code,field_name,unit,data_type,field_category,process_code,
        aliases_json,is_steady_key,is_steady_required,repeatability_r)
        VALUES(?,?, 'c','number',?,?,?, ?,?,?)`).run(code, code, category, pc, JSON.stringify([code]), category === 'process' ? 1 : 0, category === 'process' ? 1 : 0, category === 'product' ? 1 : null);
      db.prepare("INSERT INTO cp_graph_nodes(node_id,node_type,display_name,process_code,is_active) VALUES(?,'sensor',?,?,1)").run(code, code, pc);
      db.prepare('INSERT INTO cp_graph_node_metrics(node_id,field_code) VALUES(?,?)').run(code, code);
    }
    const file = path.join(dir, 'synthetic-operator.csv');
    const hourly = process.argv.includes('--hourly');
    const start = Date.parse('2026-01-01T00:00:00Z');
    fs.writeFileSync(file, 'time,def5_temp,def5_quality\n' + Array.from({ length: 18 }, (_, i) =>
      `${new Date(start + i * (hourly ? 3600000 : 600000)).toISOString().slice(0,19).replace('T',' ')},100,10`).join('\n') + '\n');
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    require('../dist/main/ipc/historian').registerHistorianHandlers(context.createIpcContext());
    require('../dist/main/ipc/source-profile').registerSourceProfileHandlers(context.createIpcContext());
    ipcMain.handle = oldHandle;
    const token = require('../dist/main/ipc-capabilities').capabilityManager.issue('historian.import', uid);
    const preview = await handlers.get('historian:previewFile')({}, file, { automaticMapping: { processCode: pc, operatorConfirmation: true } });
    assert.strictEqual(preview.ok, true, JSON.stringify(preview));
    const confirmed = await handlers.get('sourceProfile:confirmOperatorMappings')({}, { file_path: file, process_code: pc,
      default_timezone: 'Asia/Tokyo', choices: ['def5_temp', 'def5_quality'].map(raw_tag => ({ raw_tag, candidate_index: 0, source_unit: 'c', unit_action: 'DIRECT' })) }, token);
    assert.strictEqual(confirmed.ok, true, JSON.stringify(confirmed));
    const ready = await handlers.get('historian:previewFile')({}, file, { automaticMapping: { processCode: pc, operatorConfirmation: true } });
    const imported = await handlers.get('historian:importFile')({}, { filePath: file, layout: 'wide', processCode: pc,
      mappingPlan: ready.data.automaticMapping.plan, dataContract: { sourceSystem: 'historian_export', sourceRecord: 'synthetic-fixture',
        sourceTimezone: 'Asia/Tokyo', qualityCode: 'good', unitsConfirmed: true } }, token);
    assert.strictEqual(imported.ok, true, JSON.stringify(imported));
    const { MlEngineOrchestrator } = require('../dist/services/ml-engine-orchestrator');
    const engine = new MlEngineOrchestrator();
    engine.gateOverride = () => true; // 只在合成隔离门中排一次，仍走生产编排和来源门。
    const outcome = await engine.runOnce(pc, 'historian_import');
    const state = db.prepare('SELECT * FROM ml_engine_state WHERE process_code=?').get(pc);
    console.log('ENGINE_OUTCOME', JSON.stringify({ outcome, state }));
    if (!(state?.progress_current > 0)) {
      const service = require('../dist/services/historian-import-service').historianImportService;
      const manual = service.detectSteadyWindows(imported.data.batchId, undefined, pc);
      console.log('MANUAL_DIAGNOSIS', JSON.stringify({ windows: manual.windows.length,
        classification: require('../dist/services/ml-engine-sample-service').classifyCandidateWindows(pc) }));
    }
    assert.ok(state?.progress_current > 0, 'DEF5_OPERATOR_ONLY_PAIR_COUNT_MUST_GROW');
    const windows = db.prepare("SELECT * FROM steady_state_windows WHERE process_code=? AND status='confirmed'").all(pc);
    assert.ok(windows.length > 0, '自动检测与置信确认必须留下实际窗');
    for (const window of windows) {
      const stats = JSON.parse(window.stats_json);
      assert.strictEqual(stats.__import_data_group.kind, 'IMPORT_RECEIPT');
      assert.strictEqual(stats.__import_data_group.importReceiptId, imported.data.batchId);
      assert.ok(stats.__meta.window_hours >= (hourly ? 5 : 2), '扩窗必须记录实际窗长，不能下调最少点数');
    }
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM production_batches WHERE process_code=?').get(pc).n, 0,
      '导入回执数据分组不得冒充生产批次');
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM ml_model_registry WHERE process_code=?').get(pc).n, 0,
      '不足30条的合成夹具不得训练注册或上岗');
    const again = await engine.runOnce(pc, 'historian_import');
    assert.strictEqual(again.reason_code, 'ACCUMULATING');
    assert.strictEqual(db.prepare('SELECT progress_current FROM ml_engine_state WHERE process_code=?').get(pc).progress_current, state.progress_current,
      '重复运行不得重复计数或制造重叠窗');
    // 导入来源门独立生效：合成/测试/未知不能因有回执分组被准入。
    for (const origin of ['SYNTHETIC_DEMO', 'TEST', 'LEGACY_EXISTING']) {
      db.prepare("UPDATE steady_state_windows SET status='candidate',data_origin=? WHERE process_code=?").run(origin, pc);
      const classification = require('../dist/services/ml-engine-sample-service').classifyCandidateWindows(pc, { allowImportReceiptGroups: true });
      assert.deepStrictEqual(classification.eligible, []);
      assert.ok(classification.rejected.every(v => v.code === 'ORIGIN_NOT_ADMITTED'));
    }
    console.log('PASS DEF5：三步真实IPC导入后自动检测、唯一回执分组配对上涨，无生产批次与模型注册');
  } finally { ipcMain.handle = oldHandle; database.closeDatabase(); }
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
