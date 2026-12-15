'use strict';

// A restored suggestion can outlive the dictionary ownership it was checked against.
// Run with Electron; the task, both processes and all observations are synthetic.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { app } = require('electron');
const { buildWorld, dist } = require('./helpers/s4-deduction-world');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w41-owner-'));
app.setPath('userData', dir);
const watchdog = setTimeout(() => { console.error('W41 owner timeout'); app.exit(1); }, 60000);
app.whenReady().then(() => {
  let database, rc = 1;
  try {
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'owner.db'));
    const { db, baseTask, FROM, TO } = buildWorld();
    const task = baseTask.id;
    const { admitRestoredCandidates: admit, assertWritableNow } =
      require(dist('services', 'outbound', 'restored-recommendation-admission'));
    db.prepare('UPDATE constraint_rules SET enabled=0').run();
    db.prepare('UPDATE expression_rules SET enabled=0').run();
    const { id: stage } = db.prepare('SELECT id FROM task_process_stages WHERE task_id=?').get(task);
    db.prepare(`INSERT INTO task_stage_result_values
      (task_id,task_process_stage_id,result_code,result_name,current_value_number) VALUES(?,?,?,?,5)`)
      .run(task, stage, 'owner_stage', '中间量');
    const unlisted = { field_code: 'owner_stage' };
    assert.equal(admit(task, [unlisted]).ok, true, 'task-local key with no dictionary row is not foreign');
    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,process_code,field_category,unit)
      VALUES ('owner_stage','中间量',?,'quality','%')`).run(FROM);
    db.prepare(`INSERT INTO task_field_mappings
      (task_id,target_field_category,original_field_code,original_field_name,desensitized_value,strategy_type)
      VALUES (?,'process_metric','s42f_temp','合成参数','OWNER_ALIAS','FIELD_ALIAS')`).run(task);
    const setOwner = db.prepare('UPDATE field_dictionary SET process_code=? WHERE field_code=?');
    const kept = { field_code: 's42f_lonely' };
    const graph = { action_target_type: 'metric', action_target_code: 's42f_temp', action_direction: 'hold' };
    const nested = { suggestion_five_part: { action: { action_target_type: 'metric', action_target_code: 'OWNER_ALIAS' } } };
    const cases = [
      ['s42f_temp', graph], ['s42f_temp', nested], ['s42f_feed', { field_code: 's42f_feed' }],
      ['s42f_prod', { target_field_code: 's42f_prod', suggested_range_min: 80, suggested_range_max: 81 }],
      ['owner_stage', unlisted],
    ];
    for (const [code, proposal] of cases) {
      assert.equal(admit(task, [proposal]).ok, true, code + ': own unbounded field is admissible');
      assert.equal(setOwner.run(TO, code).changes, 1);
      assert.deepEqual(admit(task, [proposal]), { ok: false, reason: 'SECOND_RULE_HARD_REJECTED' }, code);
      assert.throws(() => assertWritableNow(task, [proposal]), /SECOND_RULE_HARD_REJECTED/);
      const log = db.prepare("SELECT passed, determinate, violations_json FROM rule_check_logs WHERE task_id=? AND check_stage='second' ORDER BY id DESC LIMIT 1").get(task);
      assert.equal(log.passed, 0);
      assert.equal(log.determinate, 1);
      assert.ok(JSON.parse(log.violations_json).some(v => v.field_code === code && v.violation_level === 'HARD_VIOLATION' && v.range_end === 'field'));
      if (proposal === graph) {
        assert.deepEqual(admit(task, [proposal, kept]).candidates, [kept], 'only rechecked same-process survivor allowed');
        assert.throws(() => assertWritableNow(task, [proposal, kept]), /SECOND_RULE_CHANGED_BEFORE_COMMIT/);
      }
      setOwner.run(null, code);
      assert.equal(admit(task, [proposal]).ok, true, code + ': explicitly shared field remains usable');
      setOwner.run(FROM, code);
    }
    assert.equal(db.prepare('SELECT count(*) n FROM recommendations WHERE task_id=?').get(task).n, 0);
    console.log('W41_OWNER_OK', JSON.stringify({ ownerCases: cases.length, schema: db.pragma('user_version', { simple: true }) }));
    rc = 0;
  } catch (e) { console.error(e.stack || e); }
  finally {
    if (database) database.closeDatabase();
    clearTimeout(watchdog);
    app.exit(rc);
  }
}).catch(e => { console.error(e); app.exit(1); });
