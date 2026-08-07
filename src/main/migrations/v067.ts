/**
 * 迁移 v67：V6.1 M10：analysis_tasks 标准证据时间窗（evidence_window_start/end/source）
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireIndex } from './helpers';

function migrateV67TaskEvidenceWindow(db: Database.Database): void {
  const cols = new Set(
    (db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(c => c.name)
  );
  const addCol = (name: string, ddl: string): void => {
    if (!cols.has(name)) db.exec(`ALTER TABLE analysis_tasks ADD COLUMN ${ddl}`);
  };
  addCol('evidence_window_start', 'evidence_window_start TEXT');
  addCol('evidence_window_end', 'evidence_window_end TEXT');
  addCol('evidence_window_source', 'evidence_window_source TEXT');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_analysis_tasks_evidence_window
             ON analysis_tasks(evidence_window_start, evidence_window_end)`);

  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

  // ① 稳态窗任务。只回填三列仍全空的任务，重迁时不覆盖服务层已写入的更精确的窗。
  if (tableExists('steady_state_windows')) {
    db.exec(`
      UPDATE analysis_tasks SET
        evidence_window_start = (SELECT MIN(w.win_start) FROM steady_state_windows w WHERE w.task_id = analysis_tasks.id),
        evidence_window_end   = (SELECT MAX(w.win_end)   FROM steady_state_windows w WHERE w.task_id = analysis_tasks.id),
        evidence_window_source = 'steady_window'
      WHERE evidence_window_start IS NULL
        AND EXISTS (SELECT 1 FROM steady_state_windows w
                     WHERE w.task_id = analysis_tasks.id
                       AND w.win_start IS NOT NULL AND w.win_end IS NOT NULL)
    `);
  }

  // ② 生产批次任务。production_batch_id 由 v47 补出；最小 v1/v2 夹具升级链上
  //    batch_process_windows / production_batches 由 v47 同包建出，此处必然存在，
  //    但仍按既有成例显式判在，缺表即跳过该分支而不是整包炸掉。
  {
    const nowCols = new Set(
      (db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(c => c.name)
    );
    if (nowCols.has('production_batch_id') && tableExists('batch_process_windows') && tableExists('production_batches')) {
      db.exec(`
        UPDATE analysis_tasks SET
          evidence_window_start = (
            SELECT w.window_start FROM batch_process_windows w
              JOIN production_batches b ON b.id = w.batch_id
             WHERE w.batch_id = analysis_tasks.production_batch_id AND w.process_code = b.process_code
             ORDER BY w.confidence DESC, w.window_end DESC, w.id DESC LIMIT 1),
          evidence_window_end = (
            SELECT w.window_end FROM batch_process_windows w
              JOIN production_batches b ON b.id = w.batch_id
             WHERE w.batch_id = analysis_tasks.production_batch_id AND w.process_code = b.process_code
             ORDER BY w.confidence DESC, w.window_end DESC, w.id DESC LIMIT 1),
          evidence_window_source = 'batch_process_window'
        WHERE evidence_window_start IS NULL
          AND production_batch_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM batch_process_windows w
              JOIN production_batches b ON b.id = w.batch_id
             WHERE w.batch_id = analysis_tasks.production_batch_id AND w.process_code = b.process_code)
      `);
    }
  }

  verifyV67TaskEvidenceWindow(db);
}

function verifyV67TaskEvidenceWindow(db: Database.Database): void {
  const context = '[v67]';
  const cols = new Set(
    (db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(c => c.name)
  );
  for (const name of ['evidence_window_start', 'evidence_window_end', 'evidence_window_source']) {
    if (!cols.has(name)) throw new MigrationError(`${context} analysis_tasks 缺列 ${name}`);
  }
  requireIndex(db, context, 'analysis_tasks', 'idx_analysis_tasks_evidence_window');
  // 回填不变式：起止必须同时有或同时无，且 source 只能取两个已定义值。
  // 半个窗比没有窗更危险——消费方会拿它当完整区间去查事件。
  const broken = db.prepare(`
    SELECT COUNT(*) AS n FROM analysis_tasks
     WHERE (evidence_window_start IS NULL) <> (evidence_window_end IS NULL)
        OR (evidence_window_start IS NOT NULL AND evidence_window_start > evidence_window_end)
        OR (evidence_window_source IS NOT NULL
            AND evidence_window_source NOT IN ('steady_window','batch_process_window'))
  `).get() as { n: number };
  if (broken.n > 0) {
    throw new MigrationError(`${context} 证据窗回填不一致（半窗/倒挂/未知来源）共 ${broken.n} 条`);
  }
}

/**
 * v67 是纯加列 + 加索引包，反向即摘掉三列与索引。
 *
 * DROP COLUMN 可行的前提已逐条核实：三列均为裸列（无 FK 引用）、不在任何索引以外的
 * 表达式里、不参与任何触发器或生成列；唯一引用它们的 idx_analysis_tasks_evidence_window
 * 在 DROP COLUMN 之前先摘掉（SQLite 拒绝删「被索引引用的列」）。
 * 三列全为可空且无默认值，摘除后 v66 及以下的代码路径完全无感。
 */
export const V67_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_analysis_tasks_evidence_window;
  ALTER TABLE analysis_tasks DROP COLUMN evidence_window_start;
  ALTER TABLE analysis_tasks DROP COLUMN evidence_window_end;
  ALTER TABLE analysis_tasks DROP COLUMN evidence_window_source;
`;

export const migration: VersionedMigration = {
  version: 67,
  label: 'V6.1 M10：analysis_tasks 标准证据时间窗（evidence_window_start/end/source）',
  statements: [],
  run: migrateV67TaskEvidenceWindow,
};
