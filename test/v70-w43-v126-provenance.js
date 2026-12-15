'use strict';
// Isolated migration fixture. Full v124 -> v125 -> v126 and fresh boot are separate integration gates.
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {migration,verifyV126ActualCapture,V126_REVERSE_SQL}=require('../dist/main/migrations/v126');
const db=new DatabaseSync(':memory:');
const cols=()=>db.prepare('PRAGMA table_info(prediction_observations)').all().map(row=>row.name);
try {
  db.exec('CREATE TABLE prediction_observations(id TEXT PRIMARY KEY,actual_value REAL);');
  db.prepare('INSERT INTO prediction_observations VALUES(?,?)').run('legacy',42);
  db.exec('BEGIN');migration.run(db);db.exec('ROLLBACK');assert.ok(!cols().includes('actual_capture_method'));
  migration.run(db);verifyV126ActualCapture(db);migration.run(db);
  assert.deepEqual(Array.from(db.prepare('SELECT id,actual_value,actual_capture_method FROM prediction_observations').iterate(),r=>[r.id,r.actual_value,r.actual_capture_method]),[['legacy',42,'UNKNOWN']]);
  assert.throws(()=>db.prepare("UPDATE prediction_observations SET actual_capture_method='GUESSED' WHERE id='legacy'").run(),/CHECK/);
  const put=db.prepare('INSERT INTO prediction_observations VALUES(?,?,?)');put.run('manual',18,'MANUAL_NOTE');put.run('task',19,'TASK_MEASUREMENT');
  db.exec(V126_REVERSE_SQL);assert.ok(!cols().includes('actual_capture_method'));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prediction_observations').get().n,3);
  assert.equal(db.prepare("SELECT actual_value FROM prediction_observations WHERE id='legacy'").get().actual_value,42);
  db.exec("ALTER TABLE prediction_observations ADD COLUMN actual_capture_method TEXT NOT NULL DEFAULT 'UNKNOWN'");
  assert.throws(()=>migration.run(db),/V126_PREDICTION_ACTUAL_CAPTURE_SCHEMA_INCOMPLETE/,'partial prior install without CHECK must fail closed');
  console.log('v126 isolated: rollback, upgrade, idempotency, UNKNOWN history, three source states, check, reverse preserve rows passed');
} finally { db.close(); }
