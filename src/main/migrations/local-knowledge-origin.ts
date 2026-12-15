import type Database from 'better-sqlite3';
import type { VersionedMigration } from './types';

// Q164：只保存最近一次主动选中的独立副本。没有把旧审计、知识文档或向量
// 提升为模型授权的迁移路径。三个来源任一删除时销毁副本，绝不降级为共享文档。
const ddl = {
  task_knowledge_notes: `CREATE TABLE task_knowledge_notes (
    task_id INTEGER NOT NULL PRIMARY KEY REFERENCES analysis_tasks(id) ON DELETE CASCADE CHECK(task_id>0),
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE CHECK(user_id>0),
    audit_id INTEGER NOT NULL UNIQUE REFERENCES audit_logs(id) ON DELETE CASCADE CHECK(audit_id>0),
    revision TEXT NOT NULL UNIQUE CHECK(length(revision)=36),
    note_type TEXT NOT NULL CHECK(note_type IN ('sop','incident_review','maintenance_log','other')),
    note_text TEXT NOT NULL CHECK(length(note_text) BETWEEN 1 AND 20000)
  )`,
  idx_task_knowledge_user: 'CREATE INDEX idx_task_knowledge_user ON task_knowledge_notes(user_id)',
  trg_task_knowledge_immutable: `CREATE TRIGGER trg_task_knowledge_immutable
    BEFORE UPDATE ON task_knowledge_notes BEGIN SELECT RAISE(ABORT,'TASK_REFERENCE_IMMUTABLE'); END`,
  // 新笔记是唯一当前版本，包括旧三参写入、明确不选和附属授权失败的笔记。
  trg_task_knowledge_replace: `CREATE TRIGGER trg_task_knowledge_replace
    AFTER INSERT ON audit_logs
    WHEN NEW.action_code='LOCAL_TASK_NOTES_SAVED' AND NEW.action_target_type='analysis_task'
    BEGIN DELETE FROM task_knowledge_notes WHERE task_id=NEW.action_target_id; END`,
  trg_task_knowledge_account: `CREATE TRIGGER trg_task_knowledge_account
    AFTER UPDATE OF username,role,is_active,account_kind,created_at ON users
    WHEN OLD.username IS NOT NEW.username OR OLD.role IS NOT NEW.role OR OLD.is_active IS NOT NEW.is_active
      OR OLD.account_kind IS NOT NEW.account_kind OR OLD.created_at IS NOT NEW.created_at
    BEGIN DELETE FROM task_knowledge_notes WHERE user_id=OLD.id; END`,
  // 撤权、完成或归档后即使还原字段，也不复活过去的引用。
  trg_task_knowledge_retire: `CREATE TRIGGER trg_task_knowledge_retire
    AFTER UPDATE OF process_code,task_type,creator_user_id,responsible_user_id,executor_user_id,is_archived,task_status,analysis_completed_at ON analysis_tasks
    WHEN OLD.process_code IS NOT NEW.process_code OR OLD.task_type IS NOT NEW.task_type
      OR OLD.creator_user_id IS NOT NEW.creator_user_id OR OLD.responsible_user_id IS NOT NEW.responsible_user_id
      OR OLD.executor_user_id IS NOT NEW.executor_user_id OR NEW.is_archived IS NOT 0
      OR NEW.task_status='archived' OR NEW.analysis_completed_at IS NOT NULL
    BEGIN DELETE FROM task_knowledge_notes WHERE task_id=OLD.id; END`,
};

export function verifyLocalKnowledgeOrigin(db: Database.Database): void {
  const get = db.prepare('SELECT sql FROM main.sqlite_master WHERE name=?');
  for (const [name, sql] of Object.entries(ddl)) {
    const row = get.get(name) as {sql: string} | undefined;
    if (row?.sql !== sql) throw new Error('TASK_REFERENCE_SCHEMA_MISMATCH:' + name);
  }
  if (db.pragma('foreign_key_check(task_knowledge_notes)', { simple: true }) !== undefined) {
    throw new Error('TASK_REFERENCE_ORPHAN');
  }
}

export const localKnowledgeOrigin: Omit<VersionedMigration, 'version'> = {
  label: 'V7.0 Q164：仅本任务本机引用，独立授权与来源回执',
  statements: [],
  run(db) {
    db.transaction(() => {
      for (const sql of Object.values(ddl)) db.exec(sql);
      verifyLocalKnowledgeOrigin(db);
    })();
  },
};

export const LOCAL_KNOWLEDGE_ORIGIN_REVERSE_SQL = Object.entries(ddl).reverse()
  .map(([name, sql]) => 'DROP ' + sql.split(' ')[1] + ' IF EXISTS main.' + name + ';').join('\n');
