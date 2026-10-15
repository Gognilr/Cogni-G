'use strict';

// DEF-4：真实导出 → 网关原路径（仅 provider 桩）→ 真实 IPC 导入；不改 CDP/回包字段。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, ipcMain } = require('electron');
const root = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync('E:/CogniG-scratch/def4-20261010-');
app.setPath('userData', dir);
app.whenReady().then(async () => {
  let database;
  const oldHandle = ipcMain.handle;
  let failed = 0;
  try {
    database = require('../dist/main/database');
    database.initDatabase(path.join(dir, 'isolated.db'));
    const db = database.getDatabase();
    const context = require('../dist/main/ipc-context');
    const repo = require('../dist/repositories/task-repository').taskRepository;
    const cdp = require('../dist/services/cdp-export-service').cdpExportService;
    const gateway = require('../CdpGateway/dist/main/cdp-core');
    const config = require('../dist/services/model-config-service').modelConfigService;
    const graphs = require('../dist/repositories/graph-repository').graphRepository;
    db.prepare(`INSERT INTO prompt_templates(template_code,template_name,task_type,is_default,active_version_no,enabled)
      VALUES('DEF4_TPL','合成回归模板','target_achievement',1,'1',1)`).run();
    db.prepare(`INSERT INTO prompt_template_versions(template_code,version_no,role_prompt,task_prompt,data_prompt,reasoning_prompt,output_prompt,created_by)
      VALUES('DEF4_TPL','1','合成分析','合成稳定目标','{{context}}','仅用合成输入','返回 JSON','test')`).run();
    const userId = Number(db.prepare(`INSERT INTO users(username,display_name,password_hash,role)
      VALUES('def4-test','离线回归','x','admin')`).run().lastInsertRowid);
    context.setCurrentUser({ id: userId, username: 'def4-test', display_name: '离线回归', role: 'admin' });
    config.saveProvider({ id: 'def4-stub', name: '离线合成桩', provider_type: 'cloud', vendor: 'custom',
      endpoint_url: 'https://example.invalid/v1/chat/completions', model_name: 'stub', enabled: true });
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    require('../dist/main/ipc/task').registerTaskHandlers(context.createIpcContext());
    ipcMain.handle = oldHandle;
    const receive = handlers.get('task:receiveOfflineResult');
    for (const graphMode of [0, 1]) {
      try {
        const processCode = `def4_process_${graphMode}`;
        const fieldCode = `def4_temperature_${graphMode}`;
        db.prepare('INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)')
          .run(processCode, `合成离线工艺${graphMode}`);
        db.prepare(`INSERT INTO field_dictionary(field_code,field_name,data_type,field_category,process_code,safe_range_min,safe_range_max)
          VALUES(?,?,'number','process',?,0,1000)`).run(fieldCode, '合成温度', processCode);
        db.prepare(`INSERT INTO field_classification(field_code,classification,external_send_allowed) VALUES(?,'B',1)`).run(fieldCode);
        const task = repo.createTask({ task_name: `合成离线测试${graphMode}`, task_type: 'target_achievement',
          task_source: 'manual', confidentiality_level: 'normal', creator_name: '离线回归', creator_user_id: userId,
          target_summary: '合成温度保持稳定' });
        db.prepare(`UPDATE analysis_tasks SET process_code=?,task_status='awaiting_offline_result' WHERE id=?`).run(processCode, task.id);
        const area = Number(db.prepare(`INSERT INTO task_device_areas(task_id,area_code,area_name,area_index) VALUES(?,'A','合成区域',1)`).run(task.id).lastInsertRowid);
        const stage = Number(db.prepare(`INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index)
          VALUES(?,?,'S','合成工段',1)`).run(task.id, area).lastInsertRowid);
        const unit = Number(db.prepare(`INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)
          VALUES(?,?,'U','合成设备','reactor',1)`).run(task.id, stage).lastInsertRowid);
        db.prepare(`INSERT INTO task_process_metric_values(task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,is_external_send,unit)
          VALUES(?,?,?,?,'合成温度',300,1,'C')`).run(task.id, stage, unit, fieldCode);
        if (graphMode) graphs.addNode({ displayName: '合成反应器', nodeType: 'reactor', nodeCode: 'DEF4-R',
          parentAreaCode: 'A', parentStageCode: 'S', processCode });
        const exported = await cdp.exportTaskToPath(task.id, path.join(dir, `graph-${graphMode}.cdp`), {}, '离线回归');
        const pkg = gateway.parseCdpFile(exported.filePath);
        assert.strictEqual(Number(pkg.request.graph_mode), graphMode, '导出实际图谱模式须匹配夹具');
        assert.notStrictEqual(pkg.task.process_code, processCode, '真实工艺编码不得出境');
        const fieldAlias = pkg.allowed_action_targets[0].field_code;
        const response = { schema_version: 'v2', request_id: 'synthetic', result_summary: '保持',
          recommendations: [{ recommendation_code: 'synthetic-rec', priority_level: 'medium', confidence_level: 'low',
            suggestion_five_part: { goal: { goal_type: 'target_achievement', goal_text: '合成稳定目标' },
              action: { action_target_type: 'process_metric', action_target_code: fieldAlias, action_target_name: '合成温度', action_direction: 'hold' },
              magnitude: { suggested_range_min: 300, suggested_range_max: 300, unit: 'C' },
              constraints_and_risks: { constraint_notes: [], risk_notes: [], risk_level: 'low' },
              evidence: { rules: [], experiences: [], cases: [], model_reasoning_summary: '仅合成回归' } } }],
          predicted_results: [], risk_analysis: { overall_risk_level: 'low', risk_items: [] },
          explanations: { key_factors: [], sensitivity_analysis: '', model_reasoning_summary: '合成回归' } };
        if (graphMode) {
          const system = pkg.request.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
          response.target_node = system.match(/Node_[A-F0-9]{8}/)[0];
          response.target_metric = system.match(/F_\d{4}\b/)[0];
          response.action_type = 'HOLD';
          response.reasoning_chain = '合成拓扑回归：保持温度，沿图谱检查影响路径，不宣称现场效果';
        }
        const { result } = await gateway.runGatewayPipeline({ cdpPayload: pkg, modelName: 'Stub', modelVersion: 'synthetic-v1',
          provider: async () => ({ text: JSON.stringify(response), finishReason: 'stop', usage: { total_tokens: 0 } }) });
        const wrongProcess = await receive({}, task.id, JSON.stringify({ ...result, process_code: 'PROC_FORGED' }), 'forged');
        assert.strictEqual(wrongProcess.errorCode, 'PROCESS_MISMATCH', '伪造工艺别名必须拒收');
        const wrongSource = await receive({}, task.id, JSON.stringify({ ...result, input_manifest_sha256: 'f'.repeat(64) }), 'forged');
        assert.strictEqual(wrongSource.errorCode, 'SOURCE_HASH_MISMATCH', '其它来源指纹必须拒收');
        assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM recommendations WHERE task_id=?').get(task.id).n, 0);
        const accepted = await receive({}, task.id, JSON.stringify(result), '不可采信的客户端名字');
        assert.strictEqual(accepted.ok, true, `DEF4-G${graphMode}: ${JSON.stringify(accepted)}`);
        assert.strictEqual(repo.getTaskById(task.id).task_status, 'awaiting_expert_decision');
        const saved = db.prepare('SELECT action_target_code FROM recommendations WHERE task_id=?').all(task.id);
        assert.ok(saved.length > 0);
        assert.strictEqual(saved[0].action_target_code, fieldCode, '回包字段须在本机真实还原');
        assert.notStrictEqual(db.prepare('SELECT c5_context_json FROM cdp_export_contexts WHERE task_id=?').get(task.id).c5_context_json, '{}');
        console.log(`PASS DEF4-G${graphMode} 真实往返并进入专家决策`);
      } catch (error) { failed++; console.error(error.stack || error); }
    }
  } finally {
    ipcMain.handle = oldHandle;
    if (database) database.closeDatabase();
    console.log('ISOLATED_RECEIPT_DIR=' + dir);
  }
  app.exit(failed ? 1 : 0);
}).catch(error => { console.error(error); app.exit(1); });
