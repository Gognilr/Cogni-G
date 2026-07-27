'use strict';
/* N2：MV 阻断、max_step_change 裁剪留痕，以及证据/管理层 UI 的防回潮断言。 */
const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { app } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-n2-')); let database;
  try {
    app.setPath('userData', dir); database = require(path.join(root, 'dist', 'main', 'database')); database.initDatabase(path.join(dir, 'n2.db'));
    const db = database.getDatabase(); const now = '2026-07-27T00:00:00.000Z';
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,task_status,creator_name,target_summary,created_at,updated_at) VALUES ('N2-T','N2','current_optimization','result_generated','N2','N2',?,?)`).run(now, now).lastInsertRowid);
    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,data_type,variable_role,is_manipulable,max_step_change) VALUES ('n2_mv','可操纵阀位','number','MV',1,5),('n2_mv_missing','缺基线阀位','number','MV',1,5),('n2_qv','质量指标','number','QV',0,5)`).run();
    const areaId = Number(db.prepare(`INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,?,?,?)`).run(taskId, 'N2A', 'N2装置区', 0).lastInsertRowid);
    const stageId = Number(db.prepare(`INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,?,?,?)`).run(taskId, areaId, 'N2S', 'N2工段', 0).lastInsertRowid);
    const unitId = Number(db.prepare(`INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,?,?,?,?)`).run(taskId, stageId, 'N2U', 'N2单元', 'valve', 0).lastInsertRowid);
    db.prepare(`INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,current_value,unit) VALUES (?,?,?,?,?,?,?,?)`).run(taskId, stageId, unitId, 'n2_mv', '可操纵阀位', 100, 100, '%');
    const { recommendationRepository } = require(path.join(root, 'dist', 'repositories', 'recommendation-repository'));
    const base = { recommendation_type:'process_adjustment', goal_type:'quality_target', goal_text:'N2', action_target_type:'process_metric', action_direction:'increase', priority_level:'medium', risk_level:'medium', confidence_level:'medium', expert_decision_status:'pending', optimizer_generated:true };
    recommendationRepository.saveRecommendations(taskId, [
      { ...base, recommendation_code:'N2-MV', action_target_code:'n2_mv', action_target_name:'可操纵阀位', suggested_range_min:80, suggested_range_max:120, unit:'%' },
      { ...base, recommendation_code:'N2-MISSING', action_target_code:'n2_mv_missing', action_target_name:'缺基线阀位', suggested_range_min:80, suggested_range_max:120, unit:'%' },
      { ...base, recommendation_code:'N2-QV', action_target_code:'n2_qv', action_target_name:'质量指标', suggested_range_min:1, suggested_range_max:2, unit:'%' },
    ]);
    const rows = db.prepare('SELECT recommendation_code,suggested_range_min,suggested_range_max FROM recommendations WHERE task_id=? ORDER BY id').all(taskId);
    assert.deepStrictEqual(rows, [{ recommendation_code:'N2-MV', suggested_range_min:95, suggested_range_max:105 }], '非 MV 必须过滤，越步长的两个端点必须裁剪');
    const audits = db.prepare("SELECT action_code,detail_json FROM audit_logs WHERE action_target_id=? ORDER BY id").all(taskId);
    assert(audits.some(x => x.action_code === 'RECOMMENDATION_NON_MV_FILTERED'), 'MV 过滤必须留审计');
    const clip = audits.find(x => x.action_code === 'RECOMMENDATION_MAX_STEP_CLIPPED');
    assert(clip && /max_step_change/.test(clip.detail_json) && /original_range/.test(clip.detail_json), '裁剪审计必须含步限与原始范围');
    assert(audits.some(x => x.action_code === 'RECOMMENDATION_MAX_STEP_BASELINE_MISSING'), '有步限但缺权威当前值必须 fail-closed 并留审计');
    const page = fs.readFileSync(path.join(root, 'src/renderer/pages/page-decision-center.js'), 'utf8');
    const ipc = fs.readFileSync(path.join(root, 'src/main/ipc/prediction-observation.ts'), 'utf8');
    const evidenceIpc = fs.readFileSync(path.join(root, 'src/main/ipc/production-evidence-gate.ts'), 'utf8');
    assert.match(page, /productionEvidence\.listByTask/); assert.match(page, /_buildN2Disclosure/); assert.match(page, /_isManagementEvidenceView/);
    assert.match(page, /管理层建议证据摘要/); assert.match(page, /toggleManagementSummary/); assert.match(page, /summaryForTask/); assert.match(page, /具体设定值仅向工艺操作角色展示/);
    assert.match(ipc, /predictionObservation:summaryForTask[\s\S]*ctx\.requireAuth\(\)[\s\S]*ctx\.assertEntityAccess\('task', parsed\.data\.task_id, 'read'\)/, '管理摘要 IPC 必须认证并按任务读取授权');
    assert.match(evidenceIpc, /productionEvidence:listByTask[\s\S]*ctx\.requireAuth\(\)[\s\S]*ctx\.assertEntityAccess\('task', parsed\.data\.task_id, 'read'\)/, '证据快照列表必须认证并按任务读取授权');
    console.log('V6.0 N2 recommendation evidence regression passed');
  } finally { try { database && database.closeDatabase(); } catch (_) {} try { fs.rmSync(dir, { recursive:true, force:true }); } catch (_) {} app.quit(); }
}).catch(e => { console.error(e); app.exit(1); });
