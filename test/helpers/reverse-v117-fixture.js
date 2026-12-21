'use strict';

/** Only for isolated historical-schema drill copies, never a product upgrade/backfill. */
module.exports = function reverseV117Fixture(db, migrations) {
  const hasCol = (tbl, col) => db.prepare(`PRAGMA table_info(${tbl})`).all().some(c => c.name === col);
  const hasTbl = (tbl) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
  const v7Reverse = [
    [() => hasTbl('scaleup_morris_runs'), migrations.V131_REVERSE_SQL],
    [() => hasTbl('lab_receipt_snapshots'), migrations.V130_REVERSE_SQL],
    [() => hasTbl('task_knowledge_notes'), migrations.V129_REVERSE_SQL],
    [() => hasTbl('lab_verifier_grants'), migrations.V128_REVERSE_SQL],
    [() => true, migrations.V127_REVERSE_SQL],
    [() => hasCol('prediction_observations', 'actual_capture_method'), migrations.V126_REVERSE_SQL],
    [() => true, migrations.V125_REVERSE_SQL],
    [() => hasTbl('mapping_change_proposals'), migrations.V123_REVERSE_SQL],
  ];
  for (const [pred, sql] of v7Reverse) {
    if (sql && pred()) db.exec(sql);
  }
  if(db.prepare("SELECT 1 FROM sqlite_master WHERE name='historian_field_keys'").get()) {
    const n=db.prepare('SELECT COUNT(*) n FROM historian_observations').get().n;
    if(n) require('node:assert/strict').throws(()=>migrations.reverseV119ForTest(db),/拒绝/);
    db.exec('DELETE FROM historian_observation_sources;DELETE FROM historian_observation_contributions;DELETE FROM historian_observations');
    migrations.reverseV119ForTest(db);
  }
  if (db.prepare('PRAGMA table_info(expert_experiences)').all().some(c => c.name === 'applicability_scope')) {
    const scoped = db.prepare('SELECT COUNT(*) n FROM expert_experiences WHERE applicability_scope IS NOT NULL OR applicable_process_code IS NOT NULL').get().n;
    if (scoped) require('node:assert/strict').throws(() => migrations.reverseV118ForTest(db), /refusing data loss/);
    // This helper operates only on synthetic historical-schema drill copies.
    db.exec('UPDATE expert_experiences SET applicability_scope=NULL, applicable_process_code=NULL');
    migrations.reverseV118ForTest(db);
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_observation_contributions'").get()) return;
  // These tests deliberately reconstruct old schemas from synthetic latest-schema copies.
  // First prove the real reverse refuses to discard candidate facts, then explicitly
  // clear only this fixture's candidate dimension before exercising the protected reverse.
  const n = db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions').get().n;
  if (n) require('node:assert/strict').throws(() => migrations.reverseV117ForTest(db), /refusing data loss/);
  db.prepare('DELETE FROM historian_observation_contributions').run();
  migrations.reverseV117ForTest(db);
};
