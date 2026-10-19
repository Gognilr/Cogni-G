import type Database from 'better-sqlite3';
import { type VersionedMigration, MigrationError } from './types';

/** G11 candidate facts. Deliberately no historic backfill. */
export function migrateV117ObservationContributions(db: Database.Database): void {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='historian_observation_contributions'").get()) {
    verifyV117ObservationContributions(db);
    return;
  }
  db.exec(`
    CREATE TABLE historian_observation_contributions (
      observation_id INTEGER NOT NULL,
      batch_id INTEGER NOT NULL,
      candidate_value REAL NOT NULL,
      PRIMARY KEY (observation_id,batch_id,candidate_value),
      FOREIGN KEY (observation_id) REFERENCES historian_observations(observation_id),
      FOREIGN KEY (batch_id) REFERENCES historian_import_batches(batch_id)
    );
    CREATE INDEX idx_obs_contrib_batch ON historian_observation_contributions(batch_id);
    CREATE TABLE historian_observation_conflicts_v116 AS SELECT * FROM historian_observation_conflicts;
    DROP TABLE historian_observation_conflicts;
    CREATE TABLE historian_observation_conflicts (
      conflict_id INTEGER PRIMARY KEY AUTOINCREMENT,
      field_code TEXT NOT NULL, sampled_at TEXT NOT NULL,
      existing_value REAL NOT NULL, incoming_value REAL NOT NULL,
      existing_batch INTEGER, incoming_batch INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','RESOLVED_KEEP','RESOLVED_REPLACE','REJECTED')),
      resolved_by TEXT, resolved_at TEXT, resolution_note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO historian_observation_conflicts
      (conflict_id,field_code,sampled_at,existing_value,incoming_value,existing_batch,incoming_batch,status,resolved_by,resolved_at,resolution_note,created_at)
    SELECT conflict_id,field_code,sampled_at,existing_value,incoming_value,existing_batch,incoming_batch,status,resolved_by,resolved_at,resolution_note,created_at
      FROM historian_observation_conflicts_v116;
    DROP TABLE historian_observation_conflicts_v116;
    CREATE INDEX idx_obs_conflict_key ON historian_observation_conflicts(field_code,sampled_at,status);
  `);
  verifyV117ObservationContributions(db);
}

export function verifyV117ObservationContributions(db: Database.Database): void {
  const cols=db.prepare('PRAGMA table_info(historian_observation_contributions)').all() as Array<{name:string;pk:number}>;
  if(cols.map(c=>c.name).join(',')!=='observation_id,batch_id,candidate_value' ||
     cols.filter(c=>c.pk>0).sort((a,b)=>a.pk-b.pk).map(c=>c.name).join(',')!=='observation_id,batch_id,candidate_value')
    throw new MigrationError('[v117] contribution columns/primary key mismatch');
  if((db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='index' AND name='idx_obs_contrib_batch'").get() as {n:number}).n!==1)
    throw new MigrationError('[v117] batch prefix index missing');
  if((db.prepare('PRAGMA foreign_key_list(historian_observation_conflicts)').all() as unknown[]).length!==0)
    throw new MigrationError('[v117] conflict audit rows must survive receipt deletion');
}

export function reverseV117ForTest(db: Database.Database): void {
  db.transaction(() => {
  const n=(db.prepare('SELECT COUNT(*) n FROM historian_observation_contributions').get() as {n:number}).n;
  if(n) throw new MigrationError('[v117 reverse] contribution facts exist; refusing data loss');
  const orphan=(db.prepare(`SELECT COUNT(*) n FROM historian_observation_conflicts c
    WHERE NOT EXISTS(SELECT 1 FROM historian_import_batches b WHERE b.batch_id=c.incoming_batch)
      OR (c.existing_batch IS NOT NULL AND NOT EXISTS(SELECT 1 FROM historian_import_batches b WHERE b.batch_id=c.existing_batch))`).get() as {n:number}).n;
  if(orphan) throw new MigrationError('[v117 reverse] conflict receipt ids cannot be restored to v116 foreign keys');
  db.exec(`DROP TABLE historian_observation_contributions;
    DROP INDEX IF EXISTS idx_obs_contrib_batch;
    ALTER TABLE historian_observation_conflicts RENAME TO historian_observation_conflicts_v117;
    CREATE TABLE historian_observation_conflicts (
      conflict_id INTEGER PRIMARY KEY AUTOINCREMENT, field_code TEXT NOT NULL, sampled_at TEXT NOT NULL,
      existing_value REAL NOT NULL, incoming_value REAL NOT NULL, existing_batch INTEGER,
      incoming_batch INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','RESOLVED_KEEP','RESOLVED_REPLACE','REJECTED')),
      resolved_by TEXT, resolved_at TEXT, resolution_note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(existing_batch) REFERENCES historian_import_batches(batch_id),
      FOREIGN KEY(incoming_batch) REFERENCES historian_import_batches(batch_id));
    INSERT INTO historian_observation_conflicts SELECT * FROM historian_observation_conflicts_v117;
    DROP TABLE historian_observation_conflicts_v117;
    CREATE INDEX idx_obs_conflict_key ON historian_observation_conflicts(field_code,sampled_at,status);`);
  })();
}

export const migration: VersionedMigration = {
  version: 117, label: 'V6.9 G11：有效观测贡献事实与可保留冲突审计', statements: [],
  run: db => db.transaction(() => migrateV117ObservationContributions(db))(),
};
