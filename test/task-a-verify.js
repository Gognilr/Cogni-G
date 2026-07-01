'use strict';
// Task A 验证还原链路（字段分级矩阵配置后）
const { app } = require('electron');
const os = require('os'), path = require('path');
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.whenReady().then(async () => {
  const R = path.join(__dirname, '..');
  const ok   = m => process.stdout.write('  \x1b[32m✓\x1b[0m ' + m + '\n');
  const ko   = (m,e) => process.stdout.write('  \x1b[31m✗\x1b[0m ' + m + (e?'\n     \x1b[33m↳ '+String(e).slice(0,200)+'\x1b[0m':'')+'\n');
  const info = m => process.stdout.write('  \x1b[36mℹ\x1b[0m ' + m + '\n');
  const head = m => process.stdout.write('\n\x1b[1m── ' + m + ' ──\x1b[0m\n');

  const dbMod = require(path.join(R, 'dist/main/database'));
  dbMod.initDatabase();
  const { initializeSeedData } = require(path.join(R, 'dist/services/seed-data'));
  initializeSeedData();
  const db = dbMod.getDatabase();

  const { taskRepository: taskRepo }          = require(path.join(R, 'dist/repositories/task-repository'));
  const { processRepository: processRepo }    = require(path.join(R, 'dist/repositories/process-repository'));
  const { recommendationRepository: recRepo } = require(path.join(R, 'dist/repositories/recommendation-repository'));
  const { settingsRepository: sr }            = require(path.join(R, 'dist/repositories/settings-repository'));
  const { taskStateMachine: sm }              = require(path.join(R, 'dist/services/task-state-machine'));
  const { externalModelCallService }          = require(path.join(R, 'dist/services/external-model-call-service'));
  const { modelConfigService }               = require(path.join(R, 'dist/services/model-config-service'));
  const operatorName = sr.get('operator_name') || '测试专家';

  head('字段分级矩阵验证（配置前对比）');
  const fcCount = db.prepare("SELECT classification, COUNT(*) c FROM field_classification GROUP BY classification").all();
  fcCount.forEach(r => info((r.classification==='A'?'A类':'B'===r.classification?'B类':'C类') + '：' + r.c + ' 个字段'));
  const cFields = db.prepare("SELECT field_code FROM field_classification WHERE classification='C'").all().map(r=>r.field_code);
  info('C类（不外发）：' + cFields.join(', '));

  head('创建 Task A-验证版（A批次针状焦，高硫工况）');
  const ta = taskRepo.createTask({
    task_name: '针状焦A批次还原链路验证（字段分级测试）',
    task_type: 'current_optimization', task_source: 'manual',
    confidentiality_level: 'normal', creator_name: operatorName,
    target_summary: '验证A/B/C字段分级配置：Ni/V不外发，炉温等A类建议值能正确还原为真实℃/MPa供专家执行',
  });
  const tid = ta.id;
  db.prepare('UPDATE analysis_tasks SET outbound_permission=1 WHERE id=?').run(tid);
  ok('任务 ID=' + tid + '，外发权限已授权');

  // 原料
  const raw = processRepo.saveTaskRawMaterial(tid, { material_type_code:'FCC_OIL_A', material_type_name:'A批次FCC油浆', material_batch_code:'BATCH-A-VER', supplier_code:'SUP-001', source_note:'验证批次', is_replaceable:true, procurement_constraint:null, raw_note:'硫含量偏高批次' });
  processRepo.saveTaskRawMaterialMetrics(tid, raw.id, [
    { field_code:'density_20',     field_name:'20℃密度',  value_number:1.01,  value_text:null, unit:'g/cm³', is_external_send:true,  expert_comment:null },
    { field_code:'sulfur_content', field_name:'硫含量',   value_number:1.10,  value_text:null, unit:'wt%',   is_external_send:true,  expert_comment:'偏高' },
    { field_code:'nitrogen_content',field_name:'氮含量',  value_number:0.42,  value_text:null, unit:'wt%',   is_external_send:true,  expert_comment:'偏高' },
    { field_code:'carbon_residue', field_name:'康氏残炭', value_number:7.8,   value_text:null, unit:'wt%',   is_external_send:true,  expert_comment:null },
    { field_code:'metal_ni',       field_name:'镍含量',   value_number:12.5,  value_text:null, unit:'ppm',   is_external_send:false, expert_comment:null },
    { field_code:'metal_v',        field_name:'钒含量',   value_number:18.3,  value_text:null, unit:'ppm',   is_external_send:false, expert_comment:null },
  ]);
  ok('原料录入（含 Ni/V 两个C类字段）');

  // 工艺建模（精简版，聚焦关键参数）
  processRepo.saveTaskDeviceAreas(tid, [
    { area_code:'COKE', area_name:'延迟焦化区', area_index:0, constraint_summary:'两炉三塔', expert_note:null },
  ]);
  let det = processRepo.getTaskDetail(tid);
  const areaId = det.device_areas[0].id;
  processRepo.saveTaskProcessStages(tid, areaId, [
    { stage_code:'HEAT',   stage_name:'焦化加热阶段', stage_index:0, stage_goal:'加热至500℃', stage_constraint:'490-510℃', stage_note:null },
    { stage_code:'COKING', stage_name:'焦化反应阶段', stage_index:1, stage_goal:'中间相发育', stage_constraint:'塔压0.08-0.18MPa', stage_note:null },
  ]);
  det = processRepo.getTaskDetail(tid);
  const heatSid = det.process_stages.find(s=>s.stage_code==='HEAT').id;
  const cokeSid = det.process_stages.find(s=>s.stage_code==='COKING').id;
  processRepo.saveTaskProcessUnits(tid, heatSid, [
    { unit_code:'H-101', unit_name:'一号加热炉', unit_type:'heat-exchanger', unit_index:0, is_key_unit:true, constraint_summary:'490-510℃' },
  ]);
  processRepo.saveTaskProcessUnits(tid, cokeSid, [
    { unit_code:'DC-101', unit_name:'一号焦炭塔', unit_type:'reactor', unit_index:0, is_key_unit:true, constraint_summary:'0.08-0.18MPa' },
  ]);
  det = processRepo.getTaskDetail(tid);
  const h101Id  = det.process_units.find(u=>u.unit_code==='H-101').id;
  const dc101Id = det.process_units.find(u=>u.unit_code==='DC-101').id;
  processRepo.saveTaskProcessMetricValues(tid, heatSid, h101Id, [
    { field_code:'h101_outlet_temp', field_name:'一号炉出口温度', setpoint_value:500, actual_value:498, average_value:497, max_value:503, min_value:494, fluctuation_value:2, unit:'℃', is_external_send:true, expert_comment:null },
  ]);
  processRepo.saveTaskProcessMetricValues(tid, cokeSid, dc101Id, [
    { field_code:'dc101_top_pressure', field_name:'一号塔顶压力', setpoint_value:0.12, actual_value:0.115, average_value:0.113, max_value:0.13, min_value:0.10, fluctuation_value:null, unit:'MPa', is_external_send:true, expert_comment:null },
    { field_code:'calcination_temp',   field_name:'煅烧温度',     setpoint_value:1300, actual_value:1285, average_value:1283, max_value:1310, min_value:1275, fluctuation_value:null, unit:'℃',  is_external_send:true, expert_comment:'可适当提高' },
  ]);
  // 更新CPK
  det = processRepo.getTaskDetail(tid);
  for (const pm of det.process_metric_values) {
    processRepo.updateTaskProcessMetricValue(pm.id, { cpk: pm.field_code==='calcination_temp'?0.82:1.20, current_value:pm.actual_value });
  }
  processRepo.saveTaskProductResultValues(tid, [
    { field_code:'true_density',   field_name:'真密度',     current_value_number:2.101, target_value_number:2.13, actual_value_number:2.101, current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:'合格',   conclusion_flag:null, unit:'g/cm³' },
    { field_code:'CTE_value',      field_name:'热膨胀系数', current_value_number:3.82,  target_value_number:2.5,  actual_value_number:3.82,  current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:'待改善', conclusion_flag:null, unit:'×10⁻⁶/℃' },
    { field_code:'sulfur_content_product', field_name:'产品硫含量', current_value_number:0.68, target_value_number:0.5, actual_value_number:0.68, current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:'待改善', conclusion_flag:null, unit:'wt%' },
  ]);
  ok('工艺建模完成（含炉温/塔压/煅烧温 A类字段，产品质量 A类）');

  sm.transition(tid, 'ready_for_review', operatorName);
  ok('状态: ready_for_review');

  head('DeepSeek V4 Pro 调用（预计 60-120 秒）');
  const activeConfig = modelConfigService.getActiveProviderConfig();
  if (!activeConfig?.endpoint_url) { ko('模型配置无法读取'); process.exit(1); }
  externalModelCallService.setConfig(activeConfig);
  info('端点: ' + activeConfig.endpoint_url + ' | 模型: ' + activeConfig.model_type);
  const t0 = Date.now();
  const result = await externalModelCallService.callExternalModel(tid, operatorName);
  const elapsed = ((Date.now()-t0)/1000).toFixed(1);

  if (result.call_status === 'success' || result.call_status === 'SUCCESS') {
    ok('LLM 调用成功（' + elapsed + 's）审计ID=' + result.audit_id);

    // 验证脱敏字段映射
    const mappings = db.prepare('SELECT strategy_type, COUNT(*) c FROM task_field_mappings WHERE task_id=? GROUP BY strategy_type').all(tid);
    info('脱敏字段映射：' + mappings.map(m=>m.strategy_type+'×'+m.c).join(', '));

    // 验证 C类字段：task_field_mappings 有记录是正常审计行为，不等于外发。
    // 真正要检查的是 external_call_audits 的 request_payload_preview 里没有 Ni/V。
    const extAudit = db.prepare("SELECT request_payload_preview FROM external_call_audits WHERE task_id=? ORDER BY id DESC LIMIT 1").get(tid);
    const preview = extAudit?.request_payload_preview || '';
    const leakTerms = ['镍含量','钒含量','metal_ni','metal_v'];
    const leaked = leakTerms.filter(t => preview.includes(t));
    leaked.length === 0
      ? ok('C类字段验证 ✅：实际外发 payload 中 Ni/V 完全未出现')
      : ko('C类字段泄漏：外发 payload 含 ' + leaked.join(','));

    // 还原审计记录
    const restoreLogs = db.prepare('SELECT field_code, restore_mode FROM restore_audit_logs WHERE task_id=?').all(tid);
    if (restoreLogs.length > 0) {
      ok('restore_audit_logs：' + restoreLogs.length + ' 条还原记录');
      restoreLogs.forEach(r => info('  ' + r.field_code + ' → ' + r.restore_mode));
    } else {
      info('restore_audit_logs：0 条（还原路径可能走了 LABEL_ONLY，取决于脱敏策略与分级的匹配）');
    }

    // 推荐建议
    const recs = recRepo.listRecommendationsByTask(tid);
    ok('生成建议：' + recs.length + ' 条');
    recs.forEach((r,i) => info('  [' + (i+1) + '] P' + r.priority_level + ' | ' + r.action_target_name + ' | ' + r.action_direction + ' | 置信:' + r.confidence_level));

    // 快速归档
    db.prepare("UPDATE analysis_tasks SET task_status='review_completed' WHERE id=?").run(tid);
    const ar = taskRepo.archiveTask(tid, operatorName);
    ok('归档：' + (ar.success ? '成功' : '失败 ' + ar.error));
  } else {
    ko('LLM 调用失败', JSON.stringify(result).slice(0,300));
  }

  head('最终统计');
  info('restore_audit_logs 总计：' + db.prepare("SELECT COUNT(*) c FROM restore_audit_logs").get().c + ' 条');
  info('外部调用审计：' + db.prepare("SELECT COUNT(*) c FROM external_call_audits").get().c + ' 条');
  info('字段分级配置：A=' +
    db.prepare("SELECT COUNT(*) c FROM field_classification WHERE classification='A'").get().c + ' B=' +
    db.prepare("SELECT COUNT(*) c FROM field_classification WHERE classification='B'").get().c + ' C=' +
    db.prepare("SELECT COUNT(*) c FROM field_classification WHERE classification='C'").get().c);

  db.close();
  process.exit(0);
});
