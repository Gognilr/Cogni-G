'use strict';
/** V5.5 R4 独立回归：人工复核实验→候选→人工确认，黄金 pin 与校准仅标记。运行：npx electron test/v55-r4-experiment-feedback.js */
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
function assert(condition, message) { if (!condition) throw new Error(message); }

app.whenReady().then(() => {
  const root = path.join(__dirname, '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gongzhice-v55-r4-'));
  try {
    const database = require(path.join(root, 'dist/main/database'));
    const { experimentService } = require(path.join(root, 'dist/services/experiment-service'));
    const { taskRepository } = require(path.join(root, 'dist/repositories/task-repository'));
    database.initDatabase(path.join(temp, 'gongzhice.db'));
    const db = database.getDatabase();
    const actor = { userId: 1101, name: 'R4 审核员', role: 'admin' };
    const task = taskRepository.createTask({ task_name: 'R4 候选关联任务', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'R4', target_summary: 'feedback' });
    db.prepare("INSERT INTO field_dictionary (field_code, field_name) VALUES ('v55_r4_metric', 'R4 指标')").run();
    const makeCompleted = (title) => {
      const exp = experimentService.create({ title, process_code: 'v55_r4_pc', linked_task_id: task.id }, actor);
      experimentService.transition(exp.id, 'in_progress', actor);
      const measurement = experimentService.addMeasurement(exp.id, { field_code: 'v55_r4_metric', value_number: 98.2, unit: '%' }, actor);
      experimentService.reviewMeasurement(exp.id, measurement.id, actor, '人工复核通过');
      return experimentService.transition(exp.id, 'completed', actor);
    };
    const exp = makeCompleted('R4 黄金与校准候选');
    const golden = experimentService.createFeedbackCandidate(exp.id, 'golden_batch_candidate', '重复性及质量指标均通过复核', actor);
    assert(golden.status === 'pending', '生成候选不得自动 pin');
    assert(db.prepare('SELECT 1 FROM golden_batches WHERE task_id=?').get(task.id) == null, 'pending 黄金候选不得产生黄金批次');
    const goldenConfirmed = experimentService.decideFeedbackCandidate(golden.id, 'confirmed', '批准黄金批次', actor);
    assert(goldenConfirmed.golden_batch_id != null && goldenConfirmed.status === 'confirmed', '确认黄金候选应保存 golden_batch_id');
    assert(db.prepare('SELECT is_active FROM golden_batches WHERE task_id=?').get(task.id).is_active === 1, '确认黄金候选才可调用 pin');
    const calibration = experimentService.createFeedbackCandidate(exp.id, 'model_calibration_candidate', '可作为校准样本，等待训练选择', actor);
    const calibrationConfirmed = experimentService.decideFeedbackCandidate(calibration.id, 'confirmed', '仅标记训练可用', actor);
    assert(calibrationConfirmed.training_eligible === 1 && calibrationConfirmed.golden_batch_id == null, '校准确认只能标记训练可用，不得 pin');
    const rejectedExp = makeCompleted('R4 拒绝候选');
    const rejected = experimentService.createFeedbackCandidate(rejectedExp.id, 'model_calibration_candidate', '待审核样本', actor);
    const rejectedResult = experimentService.decideFeedbackCandidate(rejected.id, 'rejected', '批次混样风险，拒绝入池', actor);
    assert(rejectedResult.status === 'rejected' && String(rejectedResult.decision_note).includes('混样'), '拒绝必须保留原因');
    const log = db.prepare("SELECT action FROM workflow_action_logs WHERE entity_type='experiment_feedback_candidate' AND entity_id=?").all(golden.id);
    assert(log.some((row) => row.action === 'confirmed'), '候选确认必须工作流留痕');
    console.log('V5.5 R4 实验回流候选：通过');
  } finally {
    try { require(path.join(root, 'dist/main/database')).closeDatabase(); } catch (_) {}
    fs.rmSync(temp, { recursive: true, force: true });
    app.quit();
  }
}).catch((err) => { console.error(err); app.exitCode = 1; app.quit(); });
