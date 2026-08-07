/**
 * 迁移 v54：V6.0 C3a 配对相似批次因果收益归因
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireExactColumns, requireForeignKeys, requireIndex } from './helpers';
import { verifyV53Schema } from './v053';

export function verifyV54Schema(db: Database.Database): void {
  const context = '[v54]';
  requireExactColumns(db, context, 'causal_attribution_reports', [
    'id', 'task_id', 'recommendation_id', 'treated_batch_id', 'control_batch_id',
    'actual_benefit', 'balance_json', 'evidence_json', 'evidence_sha256', 'status', 'created_at',
  ]);
  requireForeignKeys(db, context, 'causal_attribution_reports', [
    { parent: 'analysis_tasks', from: 'task_id' },
    { parent: 'recommendations', from: 'recommendation_id' },
    { parent: 'production_batches', from: 'treated_batch_id' },
    { parent: 'production_batches', from: 'control_batch_id' },
  ]);
  requireIndex(db, context, 'causal_attribution_reports', 'idx_causal_attribution_task');
  const ddl = (db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='causal_attribution_reports'"
  ).get() as { sql?: string } | undefined)?.sql ?? '';
  const compact = ddl.replace(/\s+/g, '').toUpperCase();
  if (!compact.includes("CHECK(STATUSIN('AVAILABLE','UNAVAILABLE'))")) {
    throw new MigrationError(`${context} causal_attribution_reports.status CHECK 约束缺失`);
  }
}

export const migration: VersionedMigration = {
  version: 54,
  label: 'V6.0 C3a 配对相似批次因果收益归因',
  statements: [],
  run: (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS causal_attribution_reports (
      id TEXT PRIMARY KEY,
      task_id INTEGER NOT NULL,
      recommendation_id INTEGER NOT NULL,
      treated_batch_id TEXT NOT NULL,
      control_batch_id TEXT NOT NULL,
      actual_benefit REAL NOT NULL,
      balance_json TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      evidence_sha256 TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK(status IN ('AVAILABLE','UNAVAILABLE')),
      created_at TEXT NOT NULL,
      FOREIGN KEY(task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY(recommendation_id) REFERENCES recommendations(id),
      FOREIGN KEY(treated_batch_id) REFERENCES production_batches(id),
      FOREIGN KEY(control_batch_id) REFERENCES production_batches(id)
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_causal_attribution_task
      ON causal_attribution_reports(task_id, created_at DESC)`);
    verifyV53Schema(db);
    verifyV54Schema(db);
  },
};
