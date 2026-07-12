'use strict';
/** V5.5 W5 独立回归：放大项目完成前置条件、归档审计与归档后推演阻断。运行：npx electron test/v55-w5-scaleup-lifecycle.js */
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
function assert(condition, message) { if (!condition) throw new Error(message); }

app.whenReady().then(async () => {
  const root = path.join(__dirname, '..');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gongzhice-v55-scaleup-life-'));
  try {
    const database = require(path.join(root, 'dist/main/database'));
    const { scaleupService } = require(path.join(root, 'dist/services/scaleup-service'));
    database.initDatabase(path.join(temp, 'gongzhice.db'));
    const db = database.getDatabase();
    const project = scaleupService.createProject({ name: 'W5 生命周期项目' });
    const actor = { userId: 1001, name: 'W5 负责人', role: 'admin' };
    let noRuns = false;
    try { scaleupService.completeProject(project.id, actor); } catch (err) { noRuns = err && err.code === 'RUNS_MISSING'; }
    assert(noRuns, '无推演记录项目不得完成');
    const run = db.prepare(`INSERT INTO scaleup_runs (project_id, from_level, to_level, predict_json)
      VALUES (?, 'lab', 'pilot', '{"target":{"mean":1,"ci_low":0,"ci_high":2}}')`).run(project.id);
    let missingActual = false;
    try { scaleupService.completeProject(project.id, actor); } catch (err) { missingActual = err && err.code === 'ACTUALS_INCOMPLETE'; }
    assert(missingActual, '未回录实测的 run 不得完成');
    db.prepare("UPDATE scaleup_runs SET actual_json = '{\"target\":1}' WHERE id = ?").run(run.lastInsertRowid);
    let missingRisk = false;
    try { scaleupService.completeProject(project.id, actor); } catch (err) { missingRisk = err && err.code === 'RISK_INCOMPLETE'; }
    assert(missingRisk, '未评估风险的 run 不得完成');
    db.prepare("UPDATE scaleup_runs SET risk_json = '{\"verdict\":\"pass\"}' WHERE id = ?").run(run.lastInsertRowid);
    const completed = scaleupService.completeProject(project.id, actor);
    assert(completed.status === 'completed' && completed.completed_by_user_id === 1001, '完成责任快照缺失');
    const archived = scaleupService.archiveProject(project.id, actor);
    assert(archived.status === 'archived' && archived.archived_by_user_id === 1001, '归档责任快照缺失');
    const workflow = db.prepare(`SELECT action, actor_user_id FROM workflow_action_logs
      WHERE entity_type='scaleup_project' AND entity_id=? ORDER BY id`).all(project.id);
    assert(workflow.length === 2 && workflow[0].action === 'complete' && workflow[1].action === 'archive', '项目状态变更必须全量审计');
    const blocked = await scaleupService.runScaleup(project.id, 'lab', 'pilot', {});
    assert(blocked.ok === false && String(blocked.error).includes('archived'), '归档项目必须阻断新推演');
    console.log('V5.5 W5 放大项目生命周期：通过');
  } finally {
    try { require(path.join(root, 'dist/main/database')).closeDatabase(); } catch (_) {}
    fs.rmSync(temp, { recursive: true, force: true });
    app.quit();
  }
}).catch((err) => { console.error(err); app.exitCode = 1; app.quit(); });
