const { app } = require('electron');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'm2-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist/main/database'));
    database.initDatabase(path.join(dir, 'm2.db'));
    const db = database.getDatabase();
    const now = new Date().toISOString();
    const taskId = Number(db.prepare(`
      INSERT INTO analysis_tasks(
        task_code, task_name, task_type, task_status, creator_name,
        target_summary, process_code, created_at, updated_at
      ) VALUES('M2', 'M2', 'current_optimization', 'feedback_completed', 't', 't', 'M2P', ?, ?)
    `).run(now, now).lastInsertRowid);
    db.prepare(`
      INSERT INTO task_product_result_values(task_id, field_code, field_name, actual_value_number, unit)
      VALUES(?, 'm2_y', 'y', 10, 't')
    `).run(taskId);

    const insertRecommendation = db.prepare(`
      INSERT INTO recommendations(
        task_id, recommendation_code, recommendation_type, goal_type, goal_text,
        action_target_type, action_target_code, action_target_name, action_direction,
        suggested_range_min, suggested_range_max, priority_level, risk_level,
        confidence_level, expert_decision_status, final_execution_value, created_at, updated_at
      ) VALUES(?, ?, 'x', 'x', 'x', 'metric', 'm2_y', 'Y', 'increase', ?, ?, 1, 'low', 'high', ?, ?, ?, ?)
    `);
    const acceptedId = Number(insertRecommendation.run(
      taskId, 'M2R-A', 14, 16, 'accepted', 15, now, now
    ).lastInsertRowid);
    const rejectedId = Number(insertRecommendation.run(
      taskId, 'M2R-R', 11, 13, 'rejected', null, now, now
    ).lastInsertRowid);
    const partialId = Number(insertRecommendation.run(
      taskId, 'M2R-P', 12, 14, 'partially_accepted', 12, now, now
    ).lastInsertRowid);

    const service = require(path.join(root, 'dist/services/recommendation-effectiveness-service'))
      .recommendationEffectivenessService;

    let row = service.upsert({ recommendation_id: acceptedId, executed_value: 15 }, 'M2');
    assert.deepStrictEqual(JSON.parse(row.missing_json), ['Observed']);
    assert.strictEqual(db.prepare('SELECT count(*) n FROM model_training_candidates').get().n, 0);

    row = service.upsert({
      recommendation_id: acceptedId,
      executed_value: 15,
      observed_value: 13,
      side_effects: ['foam']
    }, 'M2');
    assert.strictEqual(row.realization_rate, 0.6);
    assert.strictEqual(JSON.parse(row.side_effects_json)[0], 'foam');
    assert.strictEqual(db.prepare('SELECT count(*) n FROM model_training_candidates').get().n, 1);

    const rejected = service.upsert({
      recommendation_id: rejectedId,
      executed_value: 12,
      observed_value: 11
    }, 'M2');
    assert.ok(JSON.parse(rejected.missing_json).includes('Approved'));
    assert.strictEqual(rejected.training_candidate_id, null);

    const partial = service.upsert({
      recommendation_id: partialId,
      executed_value: 12,
      observed_value: 12
    }, 'M2');
    assert.deepStrictEqual(JSON.parse(partial.missing_json), []);
    assert.ok(partial.training_candidate_id > 0);
    assert.strictEqual(db.prepare('SELECT count(*) n FROM model_training_candidates').get().n, 2);

    service.upsert({
      recommendation_id: acceptedId,
      executed_value: 15,
      observed_value: 13,
      side_effects: ['foam']
    }, 'M2');
    assert.strictEqual(db.prepare('SELECT count(*) n FROM model_training_candidates').get().n, 2);

    const rows = service.list(taskId);
    assert.strictEqual(rows.length, 3);
    assert.deepStrictEqual(
      rows.map(item => item.recommendation_id).sort((a, b) => a - b),
      [acceptedId, rejectedId, partialId].sort((a, b) => a - b)
    );

    const feedbackPage = fs.readFileSync(
      path.join(root, 'src/renderer/pages/page-feedback-center.js'),
      'utf8'
    );
    assert.ok(feedbackPage.includes('renderRecommendationEffectivenessCards'));
    assert.ok(feedbackPage.includes("'fb.saveEffectiveness'"));
    assert.ok(!feedbackPage.includes('recommendation_id: recs[0].id'));
    assert.ok(!feedbackPage.includes('toNumber(window.prompt'));

    console.log('V6 M2 multi-recommendation effectiveness passed');
  } finally {
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
