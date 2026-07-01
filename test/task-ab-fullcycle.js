'use strict';
/**
 * Task A + B 完整业务闭环测试
 * Task A: 针状焦原料优选分析 → 真实 DeepSeek V4 Pro 调用 → 全决策链路
 * Task B: 针状焦达标分析 → CDP 导出（供网关程序离线使用）
 */
const { app } = require('electron');
const os = require('os'), path = require('path');
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.whenReady().then(async () => {
  const R = path.join(__dirname, '..');
  const ok   = m => process.stdout.write('  \x1b[32m✓\x1b[0m ' + m + '\n');
  const ko   = (m,e) => process.stdout.write('  \x1b[31m✗\x1b[0m ' + m + (e ? '\n     \x1b[33m↳ ' + String(e).slice(0,200) + '\x1b[0m' : '') + '\n');
  const info = m => process.stdout.write('  \x1b[36mℹ\x1b[0m ' + m + '\n');
  const head = m => process.stdout.write('\n\x1b[1m── ' + m + ' ──\x1b[0m\n');

  const dbMod = require(path.join(R, 'dist/main/database'));
  dbMod.initDatabase();
  const db = dbMod.getDatabase();
  const { initializeSeedData } = require(path.join(R, 'dist/services/seed-data'));
  initializeSeedData();

  const { taskRepository: taskRepo }           = require(path.join(R, 'dist/repositories/task-repository'));
  const { processRepository: processRepo }     = require(path.join(R, 'dist/repositories/process-repository'));
  const { recommendationRepository: recRepo }  = require(path.join(R, 'dist/repositories/recommendation-repository'));
  const { settingsRepository: sr }             = require(path.join(R, 'dist/repositories/settings-repository'));
  const { taskStateMachine: sm }               = require(path.join(R, 'dist/services/task-state-machine'));
  const { externalModelCallService }           = require(path.join(R, 'dist/services/external-model-call-service'));
  const { cdpExportService }                   = require(path.join(R, 'dist/services/cdp-export-service'));

  const operatorName = sr.get('operator_name') || '测试专家';
  info('操作员: ' + operatorName + '，模型配置已从 app_settings 读取');

  // ═══════════════════════════════════════════════════════════════
  // Task A — 针状焦原料优选分析（触发真实 DeepSeek 调用）
  // ═══════════════════════════════════════════════════════════════
  head('Task A — 针状焦原料优选分析（current_optimization，在线 LLM 全链路）');

  let tidA;
  try {
    // 1. 创建任务
    const ta = taskRepo.createTask({
      task_name: '针状焦A批次原料优选分析（测试闭环）',
      task_type: 'current_optimization',
      task_source: 'manual',
      confidentiality_level: 'normal',
      creator_name: operatorName,
      target_summary: '两炉三塔工艺下，A批次FCC油浆（硫1.1%/氮0.42%）原料品质偏差导致CTE偏高，寻找操作调整建议使CTE降至2.5以下',
    });
    tidA = ta.id;
    // outbound_permission=1：允许外发给外部模型（创建后默认为0，需显式授权）
    db.prepare('UPDATE analysis_tasks SET outbound_permission=1 WHERE id=?').run(tidA);
    ok('任务创建: ID=' + tidA + ', 状态=' + ta.task_status + '，外发权限已授权');

    // 2a. 原料条件（状态机验证必须存在）
    const rawA = processRepo.saveTaskRawMaterial(tidA, {
      material_type_code: 'FCC_OIL_A', material_type_name: 'A批次FCC油浆（高硫批次）',
      material_batch_code: 'BATCH-A-2026-05', supplier_code: 'SUP-001',
      source_note: '炼厂自产FCC催化裂化油浆', is_replaceable: true,
      procurement_constraint: '可切换至低硫批次', raw_note: '本批次硫含量偏高，需关注CTE影响',
    });
    processRepo.saveTaskRawMaterialMetrics(tidA, rawA.id, [
      { field_code:'density_20',    field_name:'20℃密度',value_number:1.01,  value_text:null, unit:'g/cm³', is_external_send:true, expert_comment:null },
      { field_code:'sulfur_content', field_name:'硫含量', value_number:1.10,  value_text:null, unit:'wt%',   is_external_send:true, expert_comment:'本批次偏高，是CTE偏差主因' },
      { field_code:'nitrogen_content',field_name:'氮含量',value_number:0.42,  value_text:null, unit:'wt%',   is_external_send:true, expert_comment:'氮含量偏高' },
      { field_code:'carbon_residue', field_name:'康氏残炭',value_number:7.8,  value_text:null, unit:'wt%',   is_external_send:true, expert_comment:null },
    ]);

    // 2. 构建两炉三塔工艺建模层级
    processRepo.saveTaskDeviceAreas(tidA, [
      { area_code:'PREP', area_name:'原料预处理区',  area_index:0, constraint_summary:'油浆澄清脱固', expert_note:null },
      { area_code:'COKE', area_name:'延迟焦化区',    area_index:1, constraint_summary:'两炉三塔延迟焦化，焦炭塔交替充焦', expert_note:null },
      { area_code:'FRAC', area_name:'分馏系统',      area_index:2, constraint_summary:'焦化油气分馏，蜡油循环回流', expert_note:null },
      { area_code:'CALC', area_name:'煅烧处理区',    area_index:3, constraint_summary:'回转窑高温煅烧', expert_note:null },
    ]);
    let det = processRepo.getTaskDetail(tidA);
    const aMap = Object.fromEntries(det.device_areas.map(a => [a.area_code, a.id]));

    // PREP：原料调合罐 T-102
    processRepo.saveTaskProcessStages(tidA, aMap.PREP, [
      { stage_code:'PURIFY', stage_name:'原料净化阶段', stage_index:0, stage_goal:'脱固处理', stage_constraint:null, stage_note:null },
    ]);
    det = processRepo.getTaskDetail(tidA);
    const prepStageId = det.process_stages.find(s => s.stage_code === 'PURIFY').id;
    processRepo.saveTaskProcessUnits(tidA, prepStageId, [
      { unit_code:'T-102', unit_name:'原料调合罐', unit_type:'tank', unit_index:0, is_key_unit:true, constraint_summary:'关键原料特性监测点' },
    ]);
    det = processRepo.getTaskDetail(tidA);
    const t102Id = det.process_units.find(u => u.unit_code === 'T-102').id;
    // 6 个原料性质（A批次：高硫高氮）
    processRepo.saveTaskProcessMetricValues(tidA, prepStageId, t102Id, [
      { field_code:'density_20',   field_name:'20℃密度',   setpoint_value:null, actual_value:1.01,  average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'g/cm³', is_external_send:true, expert_comment:null },
      { field_code:'sulfur_content',field_name:'硫含量',    setpoint_value:null, actual_value:1.10,  average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'wt%',   is_external_send:true, expert_comment:'本批次偏高' },
      { field_code:'nitrogen_content',field_name:'氮含量',  setpoint_value:null, actual_value:0.42,  average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'wt%',   is_external_send:true, expert_comment:'氮含量偏高' },
      { field_code:'carbon_residue',  field_name:'康氏残炭',setpoint_value:null, actual_value:7.8,   average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'wt%',   is_external_send:true, expert_comment:null },
      { field_code:'metal_ni',     field_name:'镍含量',     setpoint_value:null, actual_value:12.5,  average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'ppm',   is_external_send:false, expert_comment:null },
      { field_code:'metal_v',      field_name:'钒含量',     setpoint_value:null, actual_value:18.3,  average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'ppm',   is_external_send:false, expert_comment:null },
    ]);
    // 补 CPK（硫/氮偏高 → CPK 偏低）
    det = processRepo.getTaskDetail(tidA);
    const metrics102 = det.process_metric_values.filter(m => m.task_process_unit_id === t102Id);
    for (const pm of metrics102) {
      const cpk = pm.field_code === 'sulfur_content' ? 0.78 : pm.field_code === 'nitrogen_content' ? 0.85 : 1.25;
      processRepo.updateTaskProcessMetricValue(pm.id, {
        cpk, current_value: pm.actual_value,
        value_t_minus_1: pm.actual_value ? pm.actual_value * 0.97 : null,
        value_t_minus_2: pm.actual_value ? pm.actual_value * 0.95 : null,
      });
    }

    // COKE：两炉三塔
    processRepo.saveTaskProcessStages(tidA, aMap.COKE, [
      { stage_code:'HEAT',   stage_name:'焦化加热阶段', stage_index:0, stage_goal:'加热至500℃', stage_constraint:'炉温490-510℃', stage_note:null },
      { stage_code:'COKING', stage_name:'焦化反应阶段', stage_index:1, stage_goal:'中间相发育', stage_constraint:'塔压0.08-0.18MPa', stage_note:null },
    ]);
    det = processRepo.getTaskDetail(tidA);
    const heatSid = det.process_stages.find(s => s.stage_code === 'HEAT').id;
    const cokeSid = det.process_stages.find(s => s.stage_code === 'COKING').id;
    processRepo.saveTaskProcessUnits(tidA, heatSid, [
      { unit_code:'H-101', unit_name:'一号加热炉', unit_type:'heat-exchanger', unit_index:0, is_key_unit:true, constraint_summary:'490-510℃' },
      { unit_code:'H-102', unit_name:'二号加热炉', unit_type:'heat-exchanger', unit_index:1, is_key_unit:true, constraint_summary:'490-510℃' },
    ]);
    processRepo.saveTaskProcessUnits(tidA, cokeSid, [
      { unit_code:'DC-101', unit_name:'一号焦炭塔', unit_type:'reactor', unit_index:0, is_key_unit:true, constraint_summary:'压力0.08-0.18MPa' },
      { unit_code:'DC-102', unit_name:'二号焦炭塔', unit_type:'reactor', unit_index:1, is_key_unit:true, constraint_summary:'压力0.08-0.18MPa' },
      { unit_code:'DC-103', unit_name:'三号焦炭塔', unit_type:'reactor', unit_index:2, is_key_unit:true, constraint_summary:'压力0.08-0.18MPa' },
    ]);
    det = processRepo.getTaskDetail(tidA);
    const h101Id = det.process_units.find(u => u.unit_code === 'H-101').id;
    const h102Id = det.process_units.find(u => u.unit_code === 'H-102').id;
    const dc101Id = det.process_units.find(u => u.unit_code === 'DC-101').id;
    const dc102Id = det.process_units.find(u => u.unit_code === 'DC-102').id;
    const dc103Id = det.process_units.find(u => u.unit_code === 'DC-103').id;
    processRepo.saveTaskProcessMetricValues(tidA, heatSid, h101Id, [{ field_code:'h101_outlet_temp', field_name:'一号炉出口温度', setpoint_value:500, actual_value:498, average_value:null, max_value:502, min_value:495, fluctuation_value:2, unit:'℃', is_external_send:true, expert_comment:null }]);
    processRepo.saveTaskProcessMetricValues(tidA, heatSid, h102Id, [{ field_code:'h102_outlet_temp', field_name:'二号炉出口温度', setpoint_value:500, actual_value:501, average_value:null, max_value:504, min_value:498, fluctuation_value:2, unit:'℃', is_external_send:true, expert_comment:null }]);
    processRepo.saveTaskProcessMetricValues(tidA, cokeSid, dc101Id, [{ field_code:'dc101_top_pressure', field_name:'一号塔顶压力', setpoint_value:0.12, actual_value:0.115, average_value:null, max_value:0.13, min_value:0.10, fluctuation_value:null, unit:'MPa', is_external_send:true, expert_comment:null }]);
    processRepo.saveTaskProcessMetricValues(tidA, cokeSid, dc102Id, [{ field_code:'dc102_top_pressure', field_name:'二号塔顶压力', setpoint_value:0.12, actual_value:0.118, average_value:null, max_value:0.13, min_value:0.11, fluctuation_value:null, unit:'MPa', is_external_send:true, expert_comment:null }]);
    processRepo.saveTaskProcessMetricValues(tidA, cokeSid, dc103Id, [{ field_code:'dc103_top_pressure', field_name:'三号塔顶压力', setpoint_value:0.12, actual_value:0.120, average_value:null, max_value:0.13, min_value:0.11, fluctuation_value:null, unit:'MPa', is_external_send:true, expert_comment:null }]);

    // FRAC：分馏塔
    processRepo.saveTaskProcessStages(tidA, aMap.FRAC, [{ stage_code:'FRAC1', stage_name:'产品分离阶段', stage_index:0, stage_goal:'分馏控制循环比', stage_constraint:'循环比0.2-0.7', stage_note:null }]);
    det = processRepo.getTaskDetail(tidA);
    const fracSid = det.process_stages.find(s => s.stage_code === 'FRAC1').id;
    processRepo.saveTaskProcessUnits(tidA, fracSid, [{ unit_code:'C-101', unit_name:'焦化分馏塔', unit_type:'unit', unit_index:0, is_key_unit:true, constraint_summary:'塔顶温度110-145℃' }]);
    det = processRepo.getTaskDetail(tidA);
    const c101Id = det.process_units.find(u => u.unit_code === 'C-101').id;
    processRepo.saveTaskProcessMetricValues(tidA, fracSid, c101Id, [
      { field_code:'c101_top_temp', field_name:'分馏塔顶温度', setpoint_value:125, actual_value:128, average_value:null, max_value:132, min_value:124, fluctuation_value:null, unit:'℃', is_external_send:true, expert_comment:null },
      { field_code:'recycle_ratio', field_name:'循环比',        setpoint_value:0.40, actual_value:0.38, average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:null, is_external_send:true, expert_comment:null },
    ]);

    // CALC：回转窑
    processRepo.saveTaskProcessStages(tidA, aMap.CALC, [{ stage_code:'CALC1', stage_name:'产品煅烧阶段', stage_index:0, stage_goal:'煅烧石墨化', stage_constraint:'1250-1350℃', stage_note:null }]);
    det = processRepo.getTaskDetail(tidA);
    const calcSid = det.process_stages.find(s => s.stage_code === 'CALC1').id;
    processRepo.saveTaskProcessUnits(tidA, calcSid, [{ unit_code:'K-201', unit_name:'回转窑', unit_type:'reactor', unit_index:0, is_key_unit:true, constraint_summary:'≤1400℃' }]);
    det = processRepo.getTaskDetail(tidA);
    const k201Id = det.process_units.find(u => u.unit_code === 'K-201').id;
    processRepo.saveTaskProcessMetricValues(tidA, calcSid, k201Id, [{ field_code:'calcination_temp', field_name:'煅烧温度', setpoint_value:1300, actual_value:1285, average_value:null, max_value:1310, min_value:1275, fluctuation_value:null, unit:'℃', is_external_send:true, expert_comment:'可适当提高' }]);

    // 中间检测 + 产品质量
    processRepo.saveTaskStageResultValues(tidA, cokeSid, [
      { result_code:'VM',    result_name:'生焦挥发分', current_value_number:9.2,  current_value_text:null, target_value_number:10,   target_value_text:null, deviation_value:null, conclusion_flag:'pass', unit:'%',     sample_process_state:'steady', sample_time_minutes:120 },
      { result_code:'YIELD', result_name:'焦炭产率',   current_value_number:28.5, current_value_text:null, target_value_number:30,   target_value_text:null, deviation_value:null, conclusion_flag:'pass', unit:'%',     sample_process_state:'steady', sample_time_minutes:120 },
    ]);
    processRepo.saveTaskProductResultValues(tidA, [
      { field_code:'true_density',           field_name:'真密度',         current_value_number:2.101, target_value_number:2.13, actual_value_number:2.101, current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:'合格', conclusion_flag:null, unit:'g/cm³' },
      { field_code:'CTE_value',              field_name:'热膨胀系数',     current_value_number:3.82,  target_value_number:2.5,  actual_value_number:3.82,  current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:'待改善', conclusion_flag:null, unit:'×10⁻⁶/℃' },
      { field_code:'sulfur_content_product', field_name:'产品硫含量',     current_value_number:0.68,  target_value_number:0.5,  actual_value_number:0.68,  current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:'待改善', conclusion_flag:null, unit:'wt%' },
      { field_code:'ash_content',            field_name:'灰分',           current_value_number:0.18,  target_value_number:0.2,  actual_value_number:0.18,  current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:'合格', conclusion_flag:null, unit:'wt%' },
    ]);
    // 数据质量标记（传感器有一个异常）
    processRepo.saveDataQualityFlag(tidA, { field_code:'sulfur_content', quality_type:'sensor_anomaly', quality_note:'硫分仪标定漂移', affected_duration_minutes:45 });
    // 工况事件（中途炉管结焦）
    processRepo.saveProcessEvent(tidA, { event_type:'炉管结焦', event_description:'一号炉炉管出现轻微结焦迹象，临时降量5%处理', relative_time_minutes:180, duration_minutes:40, severity:'medium', is_external_send:true });
    // 时滞配置
    processRepo.saveLagConfig({ quality_field_code:'CTE_value', process_field_code:'sulfur_content', lag_minutes_min:120, lag_minutes_max:360, aggregation:'mean', note:'硫含量对CTE的影响存在1.5-6小时时滞', enabled:true });
    ok('工艺建模完成：4 区域 / 5 阶段 / 9 设备单元 / 14 工艺参数 / 4 产品质量');

    // 3. 状态推进：draft → ready_for_review
    sm.transition(tidA, 'ready_for_review', operatorName);
    ok('状态: ready_for_review');

    // 4. 触发 LLM 分析（真实 DeepSeek 调用）
    // 必须先 setConfig，IPC 层的 model:callExternalModel handler 也是这样做的
    const { modelConfigService } = require(path.join(R, 'dist/services/model-config-service'));
    const activeConfig = modelConfigService.getActiveProviderConfig();
    if (!activeConfig || !activeConfig.endpoint_url) { ko('模型配置无法读取'); return; }
    externalModelCallService.setConfig(activeConfig);
    info('正在调用 DeepSeek V4 Pro 进行针状焦工艺分析…（预计 15-60 秒）');
    info('端点: ' + activeConfig.endpoint_url + ' | 模型: ' + activeConfig.model_type);
    const startTs = Date.now();
    const callResult = await externalModelCallService.callExternalModel(tidA, operatorName);
    const elapsed = ((Date.now() - startTs) / 1000).toFixed(1);

    if (callResult.call_status === 'success' || callResult.call_status === 'SUCCESS') {
      ok('LLM 调用成功：' + elapsed + 's，审计ID=' + callResult.audit_id);
      // 检查脱敏/还原
      const mappings = db.prepare('SELECT COUNT(*) c FROM task_field_mappings WHERE task_id=?').get(tidA).c;
      info('脱敏字段映射: ' + mappings + ' 条（含 HMAC 伪名/仿射/Buckingham π）');
      // 检查推荐
      const recs = recRepo.listRecommendationsByTask(tidA);
      ok('生成建议: ' + recs.length + ' 条（状态均为 pending）');
      recs.forEach((r, i) => info('  [' + (i+1) + '] P' + r.priority_level + ' | ' + r.action_target_name + ' | ' + r.action_direction + ' | 置信度:' + r.confidence_level));

      // 5. 状态推进：result_generated → awaiting_expert_decision
      const curStatus = db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(tidA);
      info('当前状态: ' + curStatus.task_status);
      if (curStatus.task_status !== 'awaiting_expert_decision') {
        sm.transition(tidA, 'awaiting_expert_decision', operatorName);
      }
      ok('状态: awaiting_expert_decision');

      // 6. 专家决策：采纳前两条，驳回第三条（含结构化标签）
      if (recs.length >= 1) {
        recRepo.decideRecommendation(recs[0].id, {
          expert_decision_status: 'accepted',
          final_execution_value: null,
          expert_feedback_note: '同意，切换低硫原料批次是可行的优先选项',
        });
        ok('采纳建议[1]: ' + recs[0].action_target_name);
      }
      if (recs.length >= 2) {
        recRepo.decideRecommendation(recs[1].id, {
          expert_decision_status: 'partially_accepted',
          final_execution_value: null,
          expert_feedback_note: '部分采纳，提高煅烧温度方向正确但幅度需谨慎，建议先小幅试验',
        });
        ok('部分采纳建议[2]: ' + recs[1].action_target_name);
      }
      if (recs.length >= 3) {
        recRepo.decideRecommendation(recs[2].id, {
          expert_decision_status: 'rejected',
          rejection_tags_json: JSON.stringify(['material.quality', 'scheduling.conflict']),
          expert_feedback_note: '本批次原料已到货无法退换，时间窗口不足以切换批次',
        });
        ok('驳回建议[3]: ' + recs[2].action_target_name + '（标签: material.quality, scheduling.conflict）');
      }
      // 剩余建议全部采纳
      for (let i = 3; i < recs.length; i++) {
        try { recRepo.decideRecommendation(recs[i].id, { expert_decision_status:'accepted' }); } catch(_) {}
      }

      // 7. 状态推进到 awaiting_feedback
      sm.transition(tidA, 'decision_finalized', operatorName);
      sm.transition(tidA, 'awaiting_feedback', operatorName);
      ok('状态: awaiting_feedback');

      // 8. 填写执行反馈
      recRepo.saveExecutionFeedback({
        task_id: tidA,
        recommendation_id: recs[0]?.id || null,
        feedback_status: 'completed',
        actual_execution_note: '已向采购申请切换低硫FCC油浆（硫含量≤0.5%）',
        actual_result_summary: '下批次原料到货后将验证CTE改善效果',
        deviation_reason: '本批次部分建议因原料库存限制未能完全执行',
        feedback_user: operatorName,
      });
      ok('执行反馈已填写');

      // 9. 完成评审
      sm.transition(tidA, 'feedback_completed', operatorName);
      sm.transition(tidA, 'reviewing', operatorName);
      sm.transition(tidA, 'review_completed', operatorName);
      ok('状态: review_completed');

      // 10. 归档（写 feature_context）
      const archiveResult = taskRepo.archiveTask(tidA, operatorName);
      ok('归档完成: ' + JSON.stringify(archiveResult));
      const archiveRow = db.prepare('SELECT snapshot_json FROM analysis_tasks_archive WHERE original_task_id=?').get(tidA);
      if (archiveRow) {
        const snap = JSON.parse(archiveRow.snapshot_json);
        ok('归档快照含 feature_context: ' + !!snap.feature_context);
        if (snap.feature_context) info('特征列: ' + Object.keys(snap.feature_context.features || {}).join(', '));
      }

      // 11. 还原审计记录
      const restoreAudit = db.prepare('SELECT COUNT(*) c FROM restore_audit_logs WHERE task_id=?').get(tidA).c;
      info('还原审计记录: ' + restoreAudit + ' 条');

    } else {
      ko('LLM 调用失败', JSON.stringify(callResult).slice(0, 300));
    }
  } catch(e) { ko('Task A 异常', e.message + '\n' + (e.stack||'').slice(0,500)); }

  // ═══════════════════════════════════════════════════════════════
  // Task B — CDP 导出（供网关程序离线使用）
  // ═══════════════════════════════════════════════════════════════
  head('Task B — 针状焦达标分析（target_achievement，CDP 导出→网关离线）');
  let tidB;
  try {
    const tb = taskRepo.createTask({
      task_name: '针状焦B批次产品达标分析（CDP离线测试）',
      task_type: 'target_achievement',
      task_source: 'manual',
      confidentiality_level: 'normal',
      creator_name: operatorName,
      target_summary: 'B批次新原料（低硫0.28%/低氮0.09%）验证优质原料能否使真密度≥2.13、CTE≤2.0',
    });
    tidB = tb.id;
    db.prepare('UPDATE analysis_tasks SET outbound_permission=1 WHERE id=?').run(tidB);
    ok('Task B 创建: ID=' + tidB + '，外发权限已授权');

    // 原料条件（状态机验证必须存在）
    const rawB = processRepo.saveTaskRawMaterial(tidB, {
      material_type_code: 'FCC_OIL_B', material_type_name: 'B批次精制FCC油浆',
      material_batch_code: 'BATCH-B-2026-05', supplier_code: 'SUP-001',
      source_note: '炼厂自产FCC催化裂化油浆，精制脱固处理', is_replaceable: false,
      procurement_constraint: null, raw_note: '低硫优质原料批次',
    });
    // 原料理化性质
    processRepo.saveTaskRawMaterialMetrics(tidB, rawB.id, [
      { field_code:'density_20',    field_name:'20℃密度', value_number:1.06,  value_text:null, unit:'g/cm³', is_external_send:true, expert_comment:null },
      { field_code:'sulfur_content', field_name:'硫含量',  value_number:0.28,  value_text:null, unit:'wt%',   is_external_send:true, expert_comment:'低硫优质' },
      { field_code:'nitrogen_content',field_name:'氮含量', value_number:0.09,  value_text:null, unit:'wt%',   is_external_send:true, expert_comment:null },
      { field_code:'carbon_residue', field_name:'康氏残炭',value_number:4.2,   value_text:null, unit:'wt%',   is_external_send:true, expert_comment:null },
    ]);
    ok('Task B 原料条件已录入（B批次低硫FCC油浆）');

    // 简化工艺建模（同 Task A 结构，B批次低硫优质原料）
    processRepo.saveTaskDeviceAreas(tidB, [
      { area_code:'PREP', area_name:'原料预处理区', area_index:0, constraint_summary:null, expert_note:null },
      { area_code:'COKE', area_name:'延迟焦化区',   area_index:1, constraint_summary:'两炉三塔', expert_note:null },
    ]);
    let detB = processRepo.getTaskDetail(tidB);
    const aBMap = Object.fromEntries(detB.device_areas.map(a => [a.area_code, a.id]));
    processRepo.saveTaskProcessStages(tidB, aBMap.PREP, [{ stage_code:'FEED', stage_name:'原料配制', stage_index:0, stage_goal:'B批次低硫原料配制', stage_constraint:null, stage_note:null }]);
    detB = processRepo.getTaskDetail(tidB);
    const feedSid = detB.process_stages.find(s => s.stage_code === 'FEED').id;
    processRepo.saveTaskProcessUnits(tidB, feedSid, [{ unit_code:'T-102', unit_name:'原料调合罐', unit_type:'tank', unit_index:0, is_key_unit:true, constraint_summary:null }]);
    detB = processRepo.getTaskDetail(tidB);
    const bT102Id = detB.process_units.find(u => u.unit_code === 'T-102').id;
    // B批次：优质低硫低氮原料
    processRepo.saveTaskProcessMetricValues(tidB, feedSid, bT102Id, [
      { field_code:'density_20',    field_name:'20℃密度', setpoint_value:null, actual_value:1.06,  average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'g/cm³', is_external_send:true, expert_comment:null },
      { field_code:'sulfur_content', field_name:'硫含量',  setpoint_value:null, actual_value:0.28,  average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'wt%',   is_external_send:true, expert_comment:'本批次低硫优质原料' },
      { field_code:'nitrogen_content',field_name:'氮含量', setpoint_value:null, actual_value:0.09,  average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'wt%',   is_external_send:true, expert_comment:null },
      { field_code:'carbon_residue', field_name:'康氏残炭',setpoint_value:null, actual_value:4.2,   average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'wt%',   is_external_send:true, expert_comment:null },
    ]);

    // 焦化操作参数
    processRepo.saveTaskProcessStages(tidB, aBMap.COKE, [
      { stage_code:'COKING', stage_name:'焦化反应阶段', stage_index:0, stage_goal:'高炉温促进中间相', stage_constraint:'塔压0.08-0.18MPa', stage_note:null },
    ]);
    detB = processRepo.getTaskDetail(tidB);
    const bCokeSid = detB.process_stages.find(s => s.stage_code === 'COKING').id;
    processRepo.saveTaskProcessUnits(tidB, bCokeSid, [
      { unit_code:'H-101', unit_name:'一号加热炉', unit_type:'heat-exchanger', unit_index:0, is_key_unit:true, constraint_summary:'490-510℃' },
    ]);
    detB = processRepo.getTaskDetail(tidB);
    const bH101Id = detB.process_units.find(u => u.unit_code === 'H-101').id;
    processRepo.saveTaskProcessMetricValues(tidB, bCokeSid, bH101Id, [
      { field_code:'h101_outlet_temp', field_name:'一号炉出口温度', setpoint_value:505, actual_value:507, average_value:null, max_value:510, min_value:504, fluctuation_value:null, unit:'℃', is_external_send:true, expert_comment:'高炉温促进中间相' },
      { field_code:'calcination_temp', field_name:'煅烧温度',        setpoint_value:1320, actual_value:1335, average_value:null, max_value:1340, min_value:1325, fluctuation_value:null, unit:'℃', is_external_send:true, expert_comment:'高煅烧温度' },
    ]);

    // 产品质量目标
    processRepo.saveTaskProductResultValues(tidB, [
      { field_code:'true_density', field_name:'真密度',     current_value_number:null, target_value_number:2.13, actual_value_number:null, current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:null, conclusion_flag:null, unit:'g/cm³' },
      { field_code:'CTE_value',    field_name:'热膨胀系数', current_value_number:null, target_value_number:2.0,  actual_value_number:null, current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:null, conclusion_flag:null, unit:'×10⁻⁶/℃' },
    ]);

    sm.transition(tidB, 'ready_for_review', operatorName);
    ok('Task B 状态: ready_for_review');

    // CDP 导出
    const exportDir = require('os').tmpdir();
    const exportResult = cdpExportService.exportTaskToPath(tidB, require('path').join(exportDir, 'task_b_needle_coke.cdp'), {});
    ok('CDP 导出成功: ' + exportResult.filePath);
    info('文件哈希: ' + exportResult.fileHash);
    info('文件大小: ' + (require('fs').statSync(exportResult.filePath).size / 1024).toFixed(1) + ' KB');
    info('→ 请用网关程序（CdpGateway）打开此 .cdp 文件进行离线分析:');
    info('  路径: ' + exportResult.filePath);

    // 推进到等待离线结果状态
    sm.transition(tidB, 'awaiting_offline_result', operatorName);
    ok('Task B 状态: awaiting_offline_result（等待网关程序导入结果）');

  } catch(e) { ko('Task B 异常', e.message); }

  // ═══════════════════════════════════════════════════════════════
  // 专家经验 + 验证摘要
  // ═══════════════════════════════════════════════════════════════
  head('专家经验注入 + 最终验证');
  try {
    const { ruleRepository } = require(path.join(R, 'dist/repositories/rule-repository'));
    // 添加 2 条针状焦专家经验
    const expA = {
      experience_code: 'NK_EXP_001', experience_title: '高硫原料应对策略',
      experience_type: 'process_optimization', applicable_goal_type: 'quality_target',
      applicable_area_code: 'COKE', applicable_stage_code: null, applicable_unit_code: null,
      trigger_condition: '原料硫含量 > 0.8wt%', recommended_action: '提高煅烧温度至1320℃以上，延长停留时间；同时适当降低循环比至0.3以下以减少循环硫富集',
      forbidden_action: '禁止仅调整炉温而不处理原料硫问题，会导致CTE持续偏高',
      success_signal: 'CTE降至3.0以下，产品硫含量降至0.6wt%以下',
      risk_signal: 'CTE > 4.0 或产品硫 > 1.0 时需立即切换原料批次',
      experience_body: '基于历史批次数据：高硫原料（>0.8%）在常规操作下CTE通常在3.5-4.5之间，需通过提高煅烧温度和控制循环比来改善。建议优先考虑切换低硫原料批次，如无法切换则按上述措施操作。',
      owner_expert_name: operatorName,
    };
    const expB = {
      experience_code: 'NK_EXP_002', experience_title: '煅烧温度与真密度关系',
      experience_type: 'process_optimization', applicable_goal_type: 'quality_target',
      applicable_area_code: 'CALC', applicable_stage_code: null, applicable_unit_code: null,
      trigger_condition: '真密度 < 2.10 g/cm³',
      recommended_action: '每提高煅烧温度10℃，真密度约改善0.003-0.005 g/cm³；建议分步提温，每次增加不超过15℃，观察2个班次后再调整',
      forbidden_action: '禁止一次性提温超过30℃，可能导致设备应力损伤',
      success_signal: '真密度稳定在2.12以上连续3批次',
      risk_signal: '煅烧温度超过1380℃需停炉检查耐火材料',
      experience_body: '针状焦煅烧工段操作经验：真密度不达标时优先检查煅烧温度是否足够，再考虑延长停留时间。低硫优质原料配合1300-1340℃煅烧通常可达到真密度2.13以上。',
      owner_expert_name: operatorName,
    };
    // 检查 expert_experiences 表列名
    const expCols = db.prepare("PRAGMA table_info(expert_experiences)").all().map(c => c.name);
    if (expCols.includes('experience_code')) {
      db.prepare("DELETE FROM expert_experiences WHERE experience_code IN ('NK_EXP_001','NK_EXP_002')").run();
      const insertExp = db.prepare('INSERT INTO expert_experiences (' + expCols.filter(c=>c!=='id').join(',') + ') VALUES (' + expCols.filter(c=>c!=='id').map(()=>'?').join(',') + ')');
      for (const exp of [expA, expB]) {
        const vals = expCols.filter(c=>c!=='id').map(c => exp[c] !== undefined ? exp[c] : (c==='enabled'?1:null));
        try { insertExp.run(...vals); } catch(e2) { info('专家经验插入: ' + e2.message); }
      }
      ok('插入 2 条针状焦专家经验（高硫应对/煅烧温度关系）');
    }
  } catch(e) { info('专家经验: ' + e.message); }

  // 最终状态汇总
  process.stdout.write('\n\x1b[1m═ 最终状态汇总 ═\x1b[0m\n');
  const finalA = tidA ? db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(tidA) : null;
  const finalB = tidB ? db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(tidB) : null;
  info('Task A (ID=' + tidA + '): ' + (finalA?.task_status || '?'));
  info('Task B (ID=' + tidB + '): ' + (finalB?.task_status || '?'));
  const cdpPath = require('path').join(require('os').tmpdir(), 'task_b_needle_coke.cdp');
  info('CDP 文件路径（Task B 网关测试用）: ' + cdpPath);

  db.close();
  process.exit(0);
});
