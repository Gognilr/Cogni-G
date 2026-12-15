'use strict';

// DEF-4：真实导出 → 网关原路径（仅 provider 桩）→ 真实 IPC 导入；不改 CDP/回包字段。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, ipcMain } = require('electron');
const root = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync(path.resolve(require('os').tmpdir(), 'cogni-def4-'));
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
    const { installOutboundPreviewFixture } = require('./helpers/outbound-preview-fixture');
    let approveExport = true;
    const previews = installOutboundPreviewFixture(require('../dist/main/outbound-preview-approval'),
      request => approveExport && request.can_send ? request.request_sha256 : null);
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
        db.prepare(`INSERT INTO field_classification(field_code,classification,external_send_allowed,restore_whitelist) VALUES(?,'A',1,1)`).run(fieldCode);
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
        const materialName = `合成原料${graphMode}甲`;
        db.prepare(`INSERT INTO task_raw_materials(task_id,material_type_code,material_type_name) VALUES(?,?,?)`)
          .run(task.id, `RAW-DEF4-${graphMode}`, materialName);
        db.prepare('UPDATE analysis_tasks SET target_summary=? WHERE id=?').run(`保持稳定并核对${materialName}`, task.id);
        if (graphMode) graphs.addNode({ displayName: '合成反应器', nodeType: 'reactor', nodeCode: 'DEF4-R',
          parentAreaCode: 'A', parentStageCode: 'S', processCode });
        const filePath = path.join(dir, `graph-${graphMode}.cdp`);
        const mappings = db.prepare('SELECT * FROM task_field_mappings WHERE task_id=? ORDER BY id');
        const beforeDraft = mappings.all(task.id);
        // C1：单点不能判定持续越限；拒绝不得产生映射、授权或文件。
        await assert.rejects(cdp.previewTaskOutbound(task.id, '离线回归'), /GLOBAL_RULE_INDETERMINATE.*持续越限/);
        assert.deepStrictEqual(mappings.all(task.id), beforeDraft);
        assert.equal(repo.getTaskById(task.id).outbound_permission, false);
        assert.ok(!fs.existsSync(filePath));
        db.prepare(`UPDATE task_process_metric_values SET current_value=300,value_t_minus_1=301,value_t_minus_2=300
          WHERE task_id=? AND field_code=?`).run(task.id, fieldCode);
        const draft = await cdp.previewTaskOutbound(task.id, '离线回归');
        assert.ok(draft?.prompt_text.includes(fieldCode) === false, '脱敏草稿不含原始字段码');
        assert.deepStrictEqual(mappings.all(task.id), beforeDraft, '草稿不得替换实际出境映射');
        assert.equal(repo.getTaskById(task.id).outbound_permission, false);
        if (!graphMode) {
          await assert.rejects(cdp.exportTaskToPath(task.id, filePath, {}, '离线回归'), /OUTBOUND_PERMISSION_REQUIRED/);
          approveExport = false;
          await assert.rejects(cdp.exportTaskToPath(task.id, filePath, {}, '离线回归', true), /OUTBOUND_PREVIEW_NOT_CONFIRMED/);
          assert.equal(repo.getTaskById(task.id).outbound_permission, false);
          assert.ok(!fs.existsSync(filePath), '取消确认必须保持零文件');
          approveExport = true;
          await assert.rejects(cdp.exportTaskToPath(task.id, path.join(dir, 'missing-directory', 'failed.cdp'), {}, '离线回归', true), /ENOENT/);
          assert.equal(repo.getTaskById(task.id).outbound_permission, false, '写盘失败必须回滚授权');
        }
        const exported = await cdp.exportTaskToPath(task.id, filePath, {}, '离线回归', true);
        assert.equal(repo.getTaskById(task.id).outbound_permission, true, '完整确认且落盘后才能登记授权');
        const preview = previews.at(-1);
        assert.strictEqual(preview.task_id, task.id);
        assert.strictEqual(fs.readFileSync(exported.filePath).subarray(36).toString('utf8'), preview.outbound_body);
        const pkg = gateway.parseCdpFile(exported.filePath);
        assert.strictEqual(Number(pkg.request.graph_mode), graphMode, '导出实际图谱模式须匹配夹具');
        assert.notStrictEqual(pkg.task.process_code, processCode, '真实工艺编码不得出境');
        const fieldAlias = pkg.allowed_action_targets[0].field_code;
        const contextByHash = db.prepare('SELECT c5_context_json FROM cdp_export_contexts WHERE task_id=? AND input_manifest_sha256=?');
        const readSnapshot = hash => JSON.parse(contextByHash.get(task.id, hash).c5_context_json).restoration_snapshot;
        const originalSnapshot = readSnapshot(pkg.__input_manifest_sha256);
        const materialAlias = originalSnapshot.identities.find(row => row.canonical === materialName)?.alias;
        assert.match(materialAlias, /^物料_[A-F0-9]{20}$/);
        assert.ok(!preview.outbound_body.includes(materialName) && !preview.outbound_body.includes('restoration_snapshot'));
        const mapping = originalSnapshot.fieldMappings.find(row => row.original_field_code === fieldCode && row.strategy_type === 'P2_AFFINE');
        assert.ok(mapping, '必须有真实仿射映射来测试旧回包还原');
        const { a, b, epsilon } = JSON.parse(mapping.strategy_params_json);
        const toOutbound = real => a * real + b + epsilon;
        db.prepare('UPDATE task_raw_materials SET material_type_name=? WHERE task_id=?').run('合成原料乙', task.id);
        db.prepare('UPDATE analysis_tasks SET target_summary=? WHERE id=?').run('保持稳定并核对合成原料乙', task.id);
        const newer = await cdp.exportTaskToPath(task.id, path.join(dir, `graph-${graphMode}-new.cdp`), {}, '离线回归', true);
        const newerPackage = gateway.parseCdpFile(newer.filePath);
        const newerSnapshot = readSnapshot(newerPackage.__input_manifest_sha256);
        assert.ok(!newerSnapshot.identities.some(row => row.alias === materialAlias), '新包词表必须与旧包不同');
        assert.notStrictEqual(newerSnapshot.fieldMappings.find(row => row.original_field_code === fieldCode && row.strategy_type === 'P2_AFFINE')?.strategy_params_json,
          mapping.strategy_params_json, '新包必须确实使用了另一份变换参数');
        const response = { schema_version: 'v2', request_id: 'synthetic', result_summary: '保持',
          recommendations: [{ recommendation_code: 'synthetic-rec', priority_level: 'medium', confidence_level: 'low',
            suggestion_five_part: { goal: { goal_type: 'target_achievement', goal_text: `保持稳定并核对${materialAlias}` },
              action: { action_target_type: 'process_metric', action_target_code: fieldAlias, action_target_name: '合成温度', action_direction: 'hold' },
              magnitude: { suggested_range_min: toOutbound(295), suggested_range_max: toOutbound(305), unit: 'C' },
              constraints_and_risks: { constraint_notes: [], risk_notes: [], risk_level: 'low' },
              evidence: { rules: [], experiences: [], cases: [], model_reasoning_summary: '仅合成回归' } } }],
          predicted_results: [], risk_analysis: { overall_risk_level: 'low', risk_items: [] },
          explanations: { key_factors: [], sensitivity_analysis: '', model_reasoning_summary: '合成回归' } };
        if (graphMode) {
          const system = pkg.request.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
          response.target_node = system.match(/Node_[A-F0-9]{8}/)[0];
          response.target_metric = system.match(/F_\d{4}\b/)[0];
          response.action_type = 'HOLD';
          response.reasoning_chain = `合成拓扑回归：核对${materialAlias}，沿图谱检查影响路径，不宣称现场效果`;
        }
        const { result } = await gateway.runGatewayPipeline({ cdpPayload: pkg, modelName: 'Stub', modelVersion: 'synthetic-v1',
          provider: async () => ({ text: JSON.stringify(response), finishReason: 'length', usage: { total_tokens: 0 } }) });
        const wrongProcess = await receive({}, task.id, JSON.stringify({ ...result, process_code: 'PROC_FORGED' }), 'forged');
        assert.strictEqual(wrongProcess.errorCode, 'PROCESS_MISMATCH', '伪造工艺别名必须拒收');
        const wrongSource = await receive({}, task.id, JSON.stringify({ ...result, input_manifest_sha256: 'f'.repeat(64) }), 'forged');
        assert.strictEqual(wrongSource.errorCode, 'SOURCE_HASH_MISMATCH', '其它来源指纹必须拒收');
        if (graphMode) {
          // 混有完整 V2 建议也不得用它兜底无法还原的严格图谱节点。
          const raw = JSON.parse(result.raw_completion);
          assert.deepStrictEqual(raw, response);
          const unknown = raw.target_node === 'Node_AAAAAAAA' ? 'Node_BBBBBBBB' : 'Node_AAAAAAAA';
          const bad = await receive({}, task.id, JSON.stringify({ ...result,
            raw_completion: JSON.stringify({ ...raw, target_node: unknown }) }), 'forged');
          assert.strictEqual(bad.errorCode, 'GRAPH_RESTORATION_FAILED', '未知图谱节点必须拒收');
        }
        const savedContext = contextByHash.get(task.id, pkg.__input_manifest_sha256).c5_context_json;
        const { restoration_snapshot, ...withoutSnapshot } = JSON.parse(savedContext);
        const updateContext = db.prepare('UPDATE cdp_export_contexts SET c5_context_json=? WHERE task_id=? AND input_manifest_sha256=?');
        updateContext.run(JSON.stringify(withoutSnapshot), task.id, pkg.__input_manifest_sha256);
        const missingSnapshot = await receive({}, task.id, JSON.stringify(result), 'without-snapshot');
        assert.strictEqual(missingSnapshot.errorCode, 'OFFLINE_EXPORT_CONTEXT_INVALID', '已标记的新包缺快照必须拒收');
        updateContext.run(savedContext, task.id, pkg.__input_manifest_sha256);
        assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM recommendations WHERE task_id=?').get(task.id).n, 0);
        const accepted = await receive({}, task.id, JSON.stringify(result), '不可采信的客户端名字');
        assert.strictEqual(accepted.ok, true, `DEF4-G${graphMode}: ${JSON.stringify(accepted)}`);
        assert.strictEqual(repo.getTaskById(task.id).task_status, 'awaiting_expert_decision');
        const saved = db.prepare(`SELECT action_target_code, action_target_name, action_direction, goal_text,
          model_reasoning_summary, suggested_range_min, suggested_range_max, completion_truncated, priority_level,
          physics_check_passed FROM recommendations WHERE task_id=?`).all(task.id);
        // Q220：严格图谱已处理时，不能再把混入的 V2 数值建议叠加入库。
        assert.strictEqual(saved.length, 1, '每个夹具只能保存一条建议');
        const [rec] = saved;
        assert.strictEqual(rec.action_target_code, fieldCode, '回包字段须在本机真实还原');
        assert.strictEqual(rec.completion_truncated, 1);
        const snapshots = db.prepare('SELECT completion_json FROM decision_snapshots WHERE task_id=?').all(task.id);
        assert.strictEqual(snapshots.length, 1, '独立任务仅应生成本次截断快照');
        const completion = JSON.parse(snapshots[0].completion_json);
        assert.strictEqual(completion.truncated, true);
        assert.strictEqual(completion.salvaged_count, saved.length);
        assert.strictEqual(completion.files.length, 1);
        const [file] = completion.files;
        assert.strictEqual(file.input_manifest_sha256, pkg.__input_manifest_sha256);
        assert.strictEqual(file.finish_reason, 'length');
        assert.strictEqual(file.payload_sha256, require('crypto').createHash('sha256').update(JSON.stringify(result)).digest('hex'));
        if (!graphMode) {
          assert.ok(rec.goal_text.includes(materialName), '旧包须按原盐、原词表还原');
          assert.strictEqual(rec.suggested_range_min, 295);
          assert.strictEqual(rec.suggested_range_max, 305);
          const { localReportService } = require('../dist/services/local-report-service');
          const originalCall = localReportService._callLocalLLM;
          try {
            localReportService._callLocalLLM = async (_url, _model, _system, prompt) => {
              assert.match(prompt, /模型输出截断/);
              return '{}';
            };
            const report = await localReportService.generate({ task_id: task.id,
              cloud_analysis_text: '合成分析', local_context_pack: null }, 'http://127.0.0.1', 'synthetic');
            assert.equal(report.enhanced_report, '{}');
            assert.match(report.completion_warning, /模型输出截断/);
          } finally { localReportService._callLocalLLM = originalCall; }
        } else {
          // 图谱目标摘要来自当前任务；旧物料的别名在原回包的推理文本中还原。
          assert.strictEqual(rec.action_target_name, 'DEF4-R（合成反应器）');
          assert.strictEqual(rec.action_direction, 'hold');
          assert.ok(rec.model_reasoning_summary.includes(materialName), '图谱推理须按旧包词表还原');
          assert.strictEqual(rec.suggested_range_min, null);
          assert.strictEqual(rec.suggested_range_max, null);
          assert.strictEqual(rec.priority_level, 'high');
          assert.strictEqual(rec.physics_check_passed, 1);
        }
        assert.strictEqual(contextByHash.get(task.id, pkg.__input_manifest_sha256).c5_context_json, savedContext);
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
