'use strict';
// Task B 后续决策→反馈→归档 闭环
const { app } = require('electron');
const os = require('os'), path = require('path');
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(async () => {
  const R = path.join(__dirname, '..');
  const ok   = m => process.stdout.write('  \x1b[32m✓\x1b[0m ' + m + '\n');
  const info = m => process.stdout.write('  \x1b[36mℹ\x1b[0m ' + m + '\n');
  const ko   = (m,e) => process.stdout.write('  \x1b[31m✗\x1b[0m ' + m + (e?'\n     \x1b[33m↳ '+String(e).slice(0,180)+'\x1b[0m':'')+'\n');
  const head = m => process.stdout.write('\n\x1b[1m── ' + m + ' ──\x1b[0m\n');

  const dbMod = require(path.join(R, 'dist/main/database'));
  dbMod.initDatabase();
  const db = dbMod.getDatabase();
  const { initializeSeedData } = require(path.join(R, 'dist/services/seed-data'));
  initializeSeedData();

  const { taskRepository: taskRepo }          = require(path.join(R, 'dist/repositories/task-repository'));
  const { recommendationRepository: recRepo } = require(path.join(R, 'dist/repositories/recommendation-repository'));
  const { settingsRepository: sr }            = require(path.join(R, 'dist/repositories/settings-repository'));
  const { taskStateMachine: sm }              = require(path.join(R, 'dist/services/task-state-machine'));
  const operatorName = sr.get('operator_name') || '测试专家';

  head('Task B 当前状态核查');

  // 找 Task B（最近创建的 target_achievement 任务）
  const taskB = db.prepare(
    "SELECT * FROM analysis_tasks WHERE task_name LIKE '%针状焦B批次%' ORDER BY id DESC LIMIT 1"
  ).get();
  if (!taskB) { ko('找不到 Task B'); process.exit(1); }
  info('Task B: ID=' + taskB.id + ', 状态=' + taskB.task_status);

  const recs = recRepo.listRecommendationsByTask(taskB.id);
  info('已导入建议: ' + recs.length + ' 条');
  recs.forEach((r, i) => {
    info('  [' + (i+1) + '] P' + r.priority_level + ' | ' + (r.action_target_name||'?') +
         ' | ' + r.action_direction + ' | 置信度:' + r.confidence_level +
         ' | 状态:' + r.expert_decision_status);
  });

  if (taskB.task_status === 'awaiting_expert_decision') {
    head('Task B 专家决策（B批次低硫优质原料）');

    // 采纳所有建议（B批次优质原料，建议应全部可接受）
    let adopted = 0, rejected = 0;
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i];
      if (r.expert_decision_status !== 'pending') continue;
      try {
        if (i < recs.length - 1) {
          // 前面的建议全部采纳
          recRepo.decideRecommendation(r.id, {
            expert_decision_status: 'accepted',
            expert_feedback_note: 'B批次低硫优质原料，建议方向正确，同意执行',
          });
          ok('采纳建议[' + (i+1) + ']: ' + (r.action_target_name || r.recommendation_type));
          adopted++;
        } else {
          // 最后一条驳回（模拟多样化决策，增加结构化驳回数）
          recRepo.decideRecommendation(r.id, {
            expert_decision_status: 'rejected',
            rejection_tags_json: JSON.stringify(['other.experience']),
            expert_feedback_note: 'B批次原料品质已达优等，此项调整幅度偏保守，暂不执行',
          });
          ok('驳回建议[' + (i+1) + ']: ' + (r.action_target_name || r.recommendation_type) + '（other.experience）');
          rejected++;
        }
      } catch(e) { ko('决策失败[' + (i+1) + ']', e.message); }
    }
    info('决策汇总：采纳 ' + adopted + ' 条，驳回 ' + rejected + ' 条');

    head('Task B 状态推进');
    try { sm.transition(taskB.id, 'decision_finalized', operatorName); ok('decision_finalized'); } catch(e) { ko('decision_finalized', e.message); }
    try { sm.transition(taskB.id, 'awaiting_feedback', operatorName); ok('awaiting_feedback'); } catch(e) { ko('awaiting_feedback', e.message); }

    // 执行反馈
    recRepo.saveExecutionFeedback({
      task_id: taskB.id,
      recommendation_id: recs[0]?.id || null,
      feedback_status: 'completed',
      actual_execution_note: 'B批次低硫FCC油浆已按建议调整煅烧温度至1330℃，提高循环比至0.42',
      actual_result_summary: '初步检测真密度达到2.128 g/cm³，CTE测定为1.98×10⁻⁶/℃，均达到目标值',
      deviation_reason: '各项建议均已落实，无明显偏差',
      feedback_user: operatorName,
    });
    ok('执行反馈已填写（真密度2.128，CTE 1.98，均达标）');

    try { sm.transition(taskB.id, 'feedback_completed', operatorName); ok('feedback_completed'); } catch(e) { ko('feedback_completed', e.message); }
    try { sm.transition(taskB.id, 'reviewing', operatorName); ok('reviewing'); } catch(e) { ko('reviewing', e.message); }
    try { sm.transition(taskB.id, 'review_completed', operatorName); ok('review_completed'); } catch(e) { ko('review_completed', e.message); }

    // 归档
    const ar = taskRepo.archiveTask(taskB.id, operatorName);
    ar.success ? ok('Task B 归档完成') : ko('归档失败', ar.error);

    // 验证 feature_context
    const archRow = db.prepare('SELECT snapshot_json FROM analysis_tasks_archive WHERE original_task_id=?').get(taskB.id);
    if (archRow) {
      const snap = JSON.parse(archRow.snapshot_json);
      ok('归档快照含 feature_context: ' + !!snap.feature_context);
    }
  } else if (taskB.task_status === 'archived') {
    info('Task B 已归档，流程已完成');
  } else {
    info('Task B 当前状态 [' + taskB.task_status + '] 需手动处理或已完成');
  }

  // ── 整体统计 ─────────────────────────────────────────────────────────────────
  head('整体业务数据统计');
  const stats = {
    total_tasks:    db.prepare("SELECT COUNT(*) c FROM analysis_tasks").get().c,
    archived:       db.prepare("SELECT COUNT(*) c FROM analysis_tasks WHERE task_status='archived'").get().c,
    struct_reject:  db.prepare("SELECT COUNT(*) c FROM recommendations WHERE rejection_tags_json IS NOT NULL AND rejection_tags_json!='' AND rejection_tags_json!='[]'").get().c,
    total_recs:     db.prepare("SELECT COUNT(*) c FROM recommendations").get().c,
    expert_exp:     db.prepare("SELECT COUNT(*) c FROM expert_experiences WHERE enabled=1").get().c,
    dag_unlocked:   null,
    graph_nodes:    db.prepare("SELECT COUNT(*) c FROM cp_graph_nodes WHERE is_active=1").get().c,
    restore_audits: db.prepare("SELECT COUNT(*) c FROM restore_audit_logs").get().c,
    ext_call_audits:db.prepare("SELECT COUNT(*) c FROM external_call_audits").get().c,
  };
  stats.dag_unlocked = stats.struct_reject >= 200 ? '✅ 已解锁(' + stats.struct_reject + ')' : '❌ 未解锁(' + stats.struct_reject + '/200)';
  Object.entries(stats).forEach(([k,v]) => info(k + ': ' + v));

  // ── 最终状态 ─────────────────────────────────────────────────────────────────
  head('Task A & B 最终状态');
  const taskA = db.prepare("SELECT id,task_status,task_name FROM analysis_tasks WHERE task_name LIKE '%针状焦A批次%' ORDER BY id DESC LIMIT 1").get();
  const taskBfinal = db.prepare("SELECT id,task_status,task_name FROM analysis_tasks WHERE task_name LIKE '%针状焦B批次%' ORDER BY id DESC LIMIT 1").get();
  if (taskA) info('Task A (ID=' + taskA.id + '): ' + taskA.task_status + ' — ' + taskA.task_name);
  if (taskBfinal) info('Task B (ID=' + taskBfinal.id + '): ' + taskBfinal.task_status + ' — ' + taskBfinal.task_name);

  process.stdout.write('\n');
  db.close();
  process.exit(0);
});
