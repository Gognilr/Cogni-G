'use strict';

// Component fixtures publish mappings without receipts. Install the real queue schema
// rather than teaching product code to silently ignore a missing migration.
module.exports = function installRebindQueueFixture(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS historian_import_batches(batch_id INTEGER PRIMARY KEY,process_code TEXT);
    CREATE TABLE IF NOT EXISTS analysis_tasks(id INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS historian_import_mapping_receipts(batch_id INTEGER PRIMARY KEY,profile_id TEXT,profile_version INTEGER);`);
  require('../../dist/main/migrations/v114').migrateV114ForTest(db);
};
