/**
 * 迁移 v55：V6.0 外部审查 B1：批次经济结果引用/账型一致性与最新事实表结构收口
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireExactColumns, requireForeignKeys } from './helpers';
import { verifyV53Schema } from './v053';
import { verifyV54Schema } from './v054';

const BATCH_ECONOMIC_RESULT_TRIGGER_NAMES = [
  'trg_batch_economic_results_run_type_insert',
  'trg_batch_economic_results_run_type_update',
] as const;

export function verifyBatchEconomicResultSchema(db: Database.Database, context = '[v55]'): void {
  requireExactColumns(db, context, 'batch_economic_results', [
    'id', 'batch_id', 'actual_run_id', 'estimated_run_id', 'scenario_run_id', 'created_at', 'updated_at',
  ]);
  requireForeignKeys(db, context, 'batch_economic_results', [
    { parent: 'production_batches', from: 'batch_id' },
    { parent: 'economic_calculation_runs', from: 'actual_run_id' },
    { parent: 'economic_calculation_runs', from: 'estimated_run_id' },
    { parent: 'economic_calculation_runs', from: 'scenario_run_id' },
  ]);
  const triggers = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='batch_economic_results'"
  ).all() as Array<{ name: string }>;
  for (const name of BATCH_ECONOMIC_RESULT_TRIGGER_NAMES) {
    if (!triggers.some(row => row.name === name)) {
      throw new MigrationError(`${context} batch_economic_results 账型触发器 ${name} 缺失`);
    }
  }
}

function migrateV55BatchEconomicIntegrity(db: Database.Database): void {
  verifyV53Schema(db);
  verifyV54Schema(db);
  requireExactColumns(db, '[v55]', 'batch_economic_results', [
    'id', 'batch_id', 'actual_run_id', 'estimated_run_id', 'scenario_run_id', 'created_at', 'updated_at',
  ]);

  const invalid = db.prepare(`
    SELECT ber.id,
      CASE
        WHEN pb.id IS NULL THEN 'batch_id'
        WHEN ber.actual_run_id IS NOT NULL
          AND (ar.id IS NULL OR ar.batch_id <> ber.batch_id OR ar.calculation_type <> 'ACTUAL') THEN 'actual_run_id'
        WHEN ber.estimated_run_id IS NOT NULL
          AND (er.id IS NULL OR er.batch_id <> ber.batch_id OR er.calculation_type <> 'ESTIMATED') THEN 'estimated_run_id'
        WHEN ber.scenario_run_id IS NOT NULL
          AND (sr.id IS NULL OR sr.batch_id <> ber.batch_id OR sr.calculation_type <> 'SCENARIO') THEN 'scenario_run_id'
      END AS bad_field
    FROM batch_economic_results ber
    LEFT JOIN production_batches pb ON pb.id = ber.batch_id
    LEFT JOIN economic_calculation_runs ar ON ar.id = ber.actual_run_id
    LEFT JOIN economic_calculation_runs er ON er.id = ber.estimated_run_id
    LEFT JOIN economic_calculation_runs sr ON sr.id = ber.scenario_run_id
    WHERE pb.id IS NULL
       OR (ber.actual_run_id IS NOT NULL
         AND (ar.id IS NULL OR ar.batch_id <> ber.batch_id OR ar.calculation_type <> 'ACTUAL'))
       OR (ber.estimated_run_id IS NOT NULL
         AND (er.id IS NULL OR er.batch_id <> ber.batch_id OR er.calculation_type <> 'ESTIMATED'))
       OR (ber.scenario_run_id IS NOT NULL
         AND (sr.id IS NULL OR sr.batch_id <> ber.batch_id OR sr.calculation_type <> 'SCENARIO'))
    LIMIT 20
  `).all() as Array<{ id: string; bad_field: string }>;
  if (invalid.length > 0) {
    throw new MigrationError(
      `[v55] batch_economic_results 存在孤儿或串账，迁移已阻断：`
      + invalid.map(row => `${row.id}.${row.bad_field}`).join('、')
    );
  }

  const currentFks = db.prepare('PRAGMA foreign_key_list(batch_economic_results)').all() as Array<{
    table: string; from: string;
  }>;
  const requiredFks = [
    { table: 'production_batches', from: 'batch_id' },
    { table: 'economic_calculation_runs', from: 'actual_run_id' },
    { table: 'economic_calculation_runs', from: 'estimated_run_id' },
    { table: 'economic_calculation_runs', from: 'scenario_run_id' },
  ];
  const needsRebuild = requiredFks.some(
    expected => !currentFks.some(row => row.table === expected.table && row.from === expected.from)
  );

  if (needsRebuild) {
    db.exec(`CREATE TABLE batch_economic_results__v55 (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      actual_run_id TEXT,
      estimated_run_id TEXT,
      scenario_run_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES production_batches(id),
      FOREIGN KEY (actual_run_id) REFERENCES economic_calculation_runs(id),
      FOREIGN KEY (estimated_run_id) REFERENCES economic_calculation_runs(id),
      FOREIGN KEY (scenario_run_id) REFERENCES economic_calculation_runs(id)
    )`);
    db.exec(`INSERT INTO batch_economic_results__v55
      (id,batch_id,actual_run_id,estimated_run_id,scenario_run_id,created_at,updated_at)
      SELECT id,batch_id,actual_run_id,estimated_run_id,scenario_run_id,created_at,updated_at
      FROM batch_economic_results`);
    db.exec('DROP TABLE batch_economic_results');
    db.exec('ALTER TABLE batch_economic_results__v55 RENAME TO batch_economic_results');
  }

  const mismatchPredicate = `
    (NEW.actual_run_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM economic_calculation_runs r
      WHERE r.id=NEW.actual_run_id AND r.batch_id=NEW.batch_id AND r.calculation_type='ACTUAL'
    ))
    OR (NEW.estimated_run_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM economic_calculation_runs r
      WHERE r.id=NEW.estimated_run_id AND r.batch_id=NEW.batch_id AND r.calculation_type='ESTIMATED'
    ))
    OR (NEW.scenario_run_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM economic_calculation_runs r
      WHERE r.id=NEW.scenario_run_id AND r.batch_id=NEW.batch_id AND r.calculation_type='SCENARIO'
    ))`;
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_batch_economic_results_run_type_insert
    BEFORE INSERT ON batch_economic_results
    FOR EACH ROW WHEN ${mismatchPredicate}
    BEGIN
      SELECT RAISE(ABORT, 'batch_economic_results run/batch/type mismatch');
    END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_batch_economic_results_run_type_update
    BEFORE UPDATE OF batch_id,actual_run_id,estimated_run_id,scenario_run_id ON batch_economic_results
    FOR EACH ROW WHEN ${mismatchPredicate}
    BEGIN
      SELECT RAISE(ABORT, 'batch_economic_results run/batch/type mismatch');
    END`);
  verifyBatchEconomicResultSchema(db);
}

export const migration: VersionedMigration = {
  version: 55,
  label: 'V6.0 外部审查 B1：批次经济结果引用/账型一致性与最新事实表结构收口',
  statements: [],
  run: migrateV55BatchEconomicIntegrity,
};
