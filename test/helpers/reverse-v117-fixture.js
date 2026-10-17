'use strict';

/** Only for isolated historical-schema drill copies, never a product upgrade/backfill. */
module.exports = function reverseV117Fixture(db, migrations) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_observation_contributions'").get()) return;
  // These tests deliberately reconstruct old schemas from synthetic latest-schema copies.
  // First prove the real reverse refuses to discard candidate facts, then explicitly
  // clear only this fixture's candidate dimension before exercising the protected reverse.
  const n = db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions').get().n;
  if (n) require('node:assert/strict').throws(() => migrations.reverseV117ForTest(db), /refusing data loss/);
  db.prepare('DELETE FROM historian_observation_contributions').run();
  migrations.reverseV117ForTest(db);
};
