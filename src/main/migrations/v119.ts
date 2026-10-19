import type Database from 'better-sqlite3';
import { MigrationError, type VersionedMigration } from './types';
import { wallTimeToEpochSeconds } from '../../services/historian-field-read-service';

/** R44: change physical keys only. Never derive missing facts from projection or raw files. */
export function migrateV119CompactHistorian(db: Database.Database): void {
  db.transaction(() => {
    const invalidProjection = db.prepare(`SELECT s.field_code,s.sampled_at FROM historian_samples s
      WHERE NOT EXISTS (SELECT 1 FROM historian_observations o
        JOIN historian_observation_sources os ON os.observation_id=o.observation_id
        WHERE o.field_code=s.field_code AND o.sampled_at=s.sampled_at AND o.value=s.value AND os.batch_id=s.batch_id)
      LIMIT 1`).get();
    if (invalidProjection) throw new MigrationError('[v119] 投影存在无法由规范观测和真实来源证明的读数，拒绝退表');
    const missingProof = db.prepare(`SELECT o.field_code,o.sampled_at FROM historian_observations o
      WHERE NOT EXISTS (SELECT 1 FROM historian_observation_contributions c WHERE c.observation_id=o.observation_id)
        OR NOT EXISTS (SELECT 1 FROM historian_observation_sources s
          JOIN historian_observation_contributions c ON c.observation_id=s.observation_id AND c.batch_id=s.batch_id AND c.candidate_value=o.value
          WHERE s.observation_id=o.observation_id)
        OR EXISTS (SELECT 1 FROM historian_observation_sources s WHERE s.observation_id=o.observation_id
          AND NOT EXISTS (SELECT 1 FROM historian_observation_contributions c
            WHERE c.observation_id=s.observation_id AND c.batch_id=s.batch_id AND c.candidate_value=o.value))
      LIMIT 1`).get();
    if (missingProof) throw new MigrationError('[v119] 规范观测缺少完整贡献或采用来源证明，拒绝补造事实');
    const unknownField = db.prepare(`SELECT o.field_code FROM historian_observations o
      LEFT JOIN field_dictionary f ON f.field_code=o.field_code WHERE f.field_code IS NULL LIMIT 1`).get();
    if (unknownField) throw new MigrationError('[v119] 规范观测字段未登记，无法建立整数键');
    const counts = Object.fromEntries(['historian_observations','historian_observation_sources','historian_observation_contributions']
      .map(table => [table,(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as {n:number}).n]));
    // The only codec is strict UTC arithmetic over wall-clock components. It rejects normalization and subsecond loss.
    db.function('cognig_wall_second_v119', { deterministic: true }, (value: unknown) => wallTimeToEpochSeconds(String(value)));
    db.exec(`
      CREATE TEMP TABLE cg_v119_observations AS
        SELECT observation_id,field_code,cognig_wall_second_v119(sampled_at) AS sampled_second,value FROM historian_observations;
      CREATE TEMP TABLE cg_v119_sources AS SELECT observation_id,batch_id FROM historian_observation_sources;
      CREATE TEMP TABLE cg_v119_contributions AS SELECT observation_id,batch_id,candidate_value FROM historian_observation_contributions;
      DROP TABLE historian_observation_sources;
      DROP TABLE historian_observation_contributions;
      DROP TABLE historian_observations;
      DROP TABLE historian_samples;
      CREATE TABLE historian_field_keys (
        field_id INTEGER PRIMARY KEY,
        field_code TEXT NOT NULL UNIQUE,
        FOREIGN KEY(field_code) REFERENCES field_dictionary(field_code)
      );
      INSERT INTO historian_field_keys(field_code) SELECT DISTINCT field_code FROM cg_v119_observations ORDER BY field_code;
      CREATE TABLE historian_observations (
        field_id INTEGER NOT NULL,
        sampled_second INTEGER NOT NULL CHECK(typeof(sampled_second)='integer'),
        value REAL NOT NULL,
        PRIMARY KEY(field_id,sampled_second),
        FOREIGN KEY(field_id) REFERENCES historian_field_keys(field_id)
      ) WITHOUT ROWID;
      CREATE INDEX idx_obs_second ON historian_observations(sampled_second);
      CREATE TABLE historian_observation_sources (
        field_id INTEGER NOT NULL,
        sampled_second INTEGER NOT NULL,
        batch_id INTEGER NOT NULL,
        PRIMARY KEY(field_id,sampled_second,batch_id),
        FOREIGN KEY(field_id,sampled_second) REFERENCES historian_observations(field_id,sampled_second),
        FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
      ) WITHOUT ROWID;
      CREATE INDEX idx_obs_src_batch ON historian_observation_sources(batch_id);
      CREATE TABLE historian_observation_contributions (
        field_id INTEGER NOT NULL,
        sampled_second INTEGER NOT NULL,
        batch_id INTEGER NOT NULL,
        candidate_value REAL NOT NULL,
        PRIMARY KEY(field_id,sampled_second,batch_id,candidate_value),
        FOREIGN KEY(field_id,sampled_second) REFERENCES historian_observations(field_id,sampled_second),
        FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id)
      ) WITHOUT ROWID;
      CREATE INDEX idx_obs_contrib_batch ON historian_observation_contributions(batch_id);
      INSERT INTO historian_observations(field_id,sampled_second,value)
        SELECT f.field_id,o.sampled_second,o.value FROM cg_v119_observations o JOIN historian_field_keys f USING(field_code);
      INSERT INTO historian_observation_sources(field_id,sampled_second,batch_id)
        SELECT f.field_id,o.sampled_second,s.batch_id FROM cg_v119_sources s
          JOIN cg_v119_observations o USING(observation_id) JOIN historian_field_keys f USING(field_code);
      INSERT INTO historian_observation_contributions(field_id,sampled_second,batch_id,candidate_value)
        SELECT f.field_id,o.sampled_second,c.batch_id,c.candidate_value FROM cg_v119_contributions c
          JOIN cg_v119_observations o USING(observation_id) JOIN historian_field_keys f USING(field_code);
      DROP TABLE cg_v119_sources;
      DROP TABLE cg_v119_contributions;
      DROP TABLE cg_v119_observations;
    `);
    for (const [table,before] of Object.entries(counts)) {
      if ((db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as {n:number}).n !== before)
        throw new MigrationError(`[v119] ${table} 事实数量不守恒`);
    }
    verifyV119CompactHistorian(db);
  })();
}

export function verifyV119CompactHistorian(db: Database.Database): void {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='historian_samples'").get())
    throw new MigrationError('[v119] 旧投影或兼容视图仍存在');
  const expected: Record<string,string[]> = {
    historian_observations:['field_id','sampled_second','value'],
    historian_observation_sources:['field_id','sampled_second','batch_id'],
    historian_observation_contributions:['field_id','sampled_second','batch_id','candidate_value'],
  };
  for (const [table,columns] of Object.entries(expected)) {
    const actual=(db.prepare(`PRAGMA table_info(${table})`).all() as Array<{name:string}>).map(row=>row.name);
    const ddl=db.prepare('SELECT sql FROM sqlite_master WHERE type=\'table\' AND name=?').get(table) as {sql:string}|undefined;
    if(actual.join(',')!==columns.join(',') || !/WITHOUT ROWID/i.test(ddl?.sql ?? ''))
      throw new MigrationError(`[v119] ${table} 整数聚簇结构不符`);
  }
  for(const index of ['idx_obs_field_time','idx_obs_src_obs'])
    if(db.prepare('SELECT 1 FROM sqlite_master WHERE type=\'index\' AND name=?').get(index))
      throw new MigrationError(`[v119] 重复索引 ${index} 未退役`);
  for(const table of ['historian_field_keys',...Object.keys(expected)])
    if(db.prepare(`PRAGMA foreign_key_check(${table})`).all().length)
      throw new MigrationError(`[v119] ${table} 外键完整性校验失败`);
}

/** No downgrade may discard physical facts or reinterpret a frozen legacy sample identifier. */
export function reverseV119ForTest(db: Database.Database): void {
  db.transaction(()=>{
    for(const table of ['historian_observations','historian_observation_sources','historian_observation_contributions'])
      if((db.prepare(`SELECT COUNT(*) n FROM ${table}`).get() as {n:number}).n)
        throw new MigrationError('[v119 reverse] 仍有字段事实，拒绝降级丢失数据');
    db.exec(`DROP TABLE historian_observation_sources; DROP TABLE historian_observation_contributions;
      DROP TABLE historian_observations; DROP TABLE historian_field_keys;
      CREATE TABLE historian_observations(observation_id INTEGER PRIMARY KEY AUTOINCREMENT,
        field_code TEXT NOT NULL,sampled_at TEXT NOT NULL,value REAL NOT NULL,created_at TEXT NOT NULL DEFAULT(datetime('now')),UNIQUE(field_code,sampled_at));
      CREATE INDEX idx_obs_field_time ON historian_observations(field_code,sampled_at);
      CREATE INDEX idx_obs_time ON historian_observations(sampled_at);
      CREATE TABLE historian_observation_sources(id INTEGER PRIMARY KEY AUTOINCREMENT,observation_id INTEGER NOT NULL,
        batch_id INTEGER NOT NULL,created_at TEXT NOT NULL DEFAULT(datetime('now')),UNIQUE(observation_id,batch_id),
        FOREIGN KEY(observation_id) REFERENCES historian_observations(observation_id),FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id));
      CREATE INDEX idx_obs_src_batch ON historian_observation_sources(batch_id);
      CREATE INDEX idx_obs_src_obs ON historian_observation_sources(observation_id);
      CREATE TABLE historian_observation_contributions(observation_id INTEGER NOT NULL,batch_id INTEGER NOT NULL,candidate_value REAL NOT NULL,
        PRIMARY KEY(observation_id,batch_id,candidate_value),FOREIGN KEY(observation_id) REFERENCES historian_observations(observation_id),
        FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id));
      CREATE INDEX idx_obs_contrib_batch ON historian_observation_contributions(batch_id);
      CREATE TABLE historian_samples(id INTEGER PRIMARY KEY AUTOINCREMENT,batch_id INTEGER NOT NULL,field_code TEXT NOT NULL,
        sampled_at TEXT NOT NULL,value REAL NOT NULL,data_origin TEXT NOT NULL DEFAULT 'LEGACY_EXISTING',pack_id TEXT,
        UNIQUE(field_code,sampled_at),FOREIGN KEY(batch_id) REFERENCES historian_import_batches(batch_id));
      CREATE INDEX idx_hist_field_time ON historian_samples(field_code,sampled_at);
      CREATE INDEX idx_hist_time ON historian_samples(sampled_at);
      CREATE INDEX idx_hist_batch_time ON historian_samples(batch_id,sampled_at);`);
  })();
}

export const migration: VersionedMigration = {
  version:119,label:'V6.9 G8：退役字段投影、整数键聚簇与冗余移除',statements:[],
  run:migrateV119CompactHistorian,
};
