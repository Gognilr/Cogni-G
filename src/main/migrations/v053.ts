/**
 * 迁移 v53：V6.0 M2 建议兑现五值与副作用证据
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration } from './types';
import { requireExactColumns, requireForeignKeys, requireIndex } from './helpers';

export function verifyV53Schema(db: Database.Database): void {
  const context = '[v53]';
  requireExactColumns(db, context, 'recommendation_effectiveness', [
    'recommendation_id', 'task_id', 'before_value', 'recommended_value', 'approved_value',
    'executed_value', 'observed_value', 'expected_benefit', 'observed_benefit',
    'realization_rate', 'side_effects_json', 'training_candidate_id', 'missing_json', 'updated_at',
  ]);
  requireForeignKeys(db, context, 'recommendation_effectiveness', [
    { parent: 'recommendations', from: 'recommendation_id' },
    { parent: 'analysis_tasks', from: 'task_id' },
    { parent: 'model_training_candidates', from: 'training_candidate_id' },
  ]);
  requireIndex(db, context, 'recommendation_effectiveness', 'idx_recommendation_effectiveness_task');
}

export const migration: VersionedMigration = {
  version: 53,
  label: 'V6.0 M2 建议兑现五值与副作用证据',
  statements: [],
  run: (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS recommendation_effectiveness (
      recommendation_id INTEGER PRIMARY KEY,
      task_id INTEGER NOT NULL,
      before_value REAL,
      recommended_value REAL,
      approved_value REAL,
      executed_value REAL,
      observed_value REAL,
      expected_benefit REAL,
      observed_benefit REAL,
      realization_rate REAL,
      side_effects_json TEXT NOT NULL DEFAULT '[]',
      training_candidate_id INTEGER,
      missing_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL,
      FOREIGN KEY(recommendation_id) REFERENCES recommendations(id),
      FOREIGN KEY(task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY(training_candidate_id) REFERENCES model_training_candidates(id)
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_recommendation_effectiveness_task
      ON recommendation_effectiveness(task_id, updated_at DESC)`);
    verifyV53Schema(db);
  },
};
