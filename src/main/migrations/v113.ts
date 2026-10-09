/**
 * V6.8 H14：待确认经验草稿台账 experience_drafts。
 *
 * 执行反馈提交时由本地规则生成的经验候选此前只活在「沉淀为专家经验」卡的内存里，点「跳过」即丢，驾驶舱无从计数。
 * 本表把候选持久化：状态 待确认(pending) / 已确认(confirmed) / 已忽略(ignored)，带来源任务、生成依据与生成时间。
 *   · (source_task_id, experience_code) 唯一 ⇒ 同一来源重复生成不产生第二行（幂等），已确认 / 已忽略的行也不会被"复活"；
 *   · source_task_id NOT NULL 引用 analysis_tasks ⇒ 任务级联删除时本行跟着走（由 task-cascade-policy 从 schema 现算）；
 *   · 状态与极性用触发器校验而不是列 CHECK（与 v108 / v110 / v112 同样的取舍：带 CHECK 的表反向脚本照样能整表删除，但新增状态时不必重建表）；
 *   · 确认后 expert_experience_id 指向经验库里生成的那一行（经验库行不加外键：经验被删不应连坐草稿台账）。
 * 不依赖可选旧表；可重复执行。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'experience_drafts';
const INDEXES = ['idx_experience_drafts_status', 'idx_experience_drafts_task'];
const TRIGGERS = ['trg_experience_drafts_state_insert', 'trg_experience_drafts_state_update'];
const REQUIRED_COLUMNS = [
  'id', 'source_task_id', 'experience_code', 'polarity', 'draft_json', 'basis_text', 'status',
  'generated_at', 'decided_at', 'decided_by', 'expert_experience_id',
];

function guard(name: string, event: 'INSERT' | 'UPDATE'): string {
  return `CREATE TRIGGER IF NOT EXISTS ${name}
    BEFORE ${event} ON ${TABLE}
    WHEN NEW.status NOT IN ('pending','confirmed','ignored')
      OR NEW.polarity NOT IN ('positive','negative')
      OR json_valid(NEW.draft_json) = 0
    BEGIN SELECT RAISE(ABORT, 'EXPERIENCE_DRAFT_STATE_INVALID'); END`;
}

function install(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_task_id INTEGER NOT NULL REFERENCES analysis_tasks(id),
    experience_code TEXT NOT NULL CHECK(length(trim(experience_code))>0),
    polarity TEXT NOT NULL,
    draft_json TEXT NOT NULL,
    basis_text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    generated_at TEXT NOT NULL,
    decided_at TEXT,
    decided_by TEXT,
    expert_experience_id INTEGER,
    UNIQUE(source_task_id, experience_code)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEXES[0]} ON ${TABLE}(status, generated_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEXES[1]} ON ${TABLE}(source_task_id)`);
  db.exec(guard(TRIGGERS[0], 'INSERT'));
  db.exec(guard(TRIGGERS[1], 'UPDATE'));
}

function verify(db: Database.Database): void {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(TABLE);
  if (!exists) throw new MigrationError(`[v113] 经验草稿台账 ${TABLE} 缺失`);
  const columns = new Set((db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
  for (const name of REQUIRED_COLUMNS) {
    if (!columns.has(name)) throw new MigrationError(`[v113] ${TABLE} 缺少列 ${name}`);
  }
  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${TABLE})`).all() as Array<{ table: string; from: string }>;
  if (!foreignKeys.some(row => row.table === 'analysis_tasks' && row.from === 'source_task_id')) {
    throw new MigrationError(`[v113] ${TABLE}.source_task_id 必须引用 analysis_tasks`);
  }
  const indexes = new Set((db.prepare(`PRAGMA index_list(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
  for (const name of INDEXES) {
    if (!indexes.has(name)) throw new MigrationError(`[v113] ${TABLE} 缺少索引 ${name}`);
  }
  for (const name of TRIGGERS) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name) as { sql?: string } | undefined;
    if (!row?.sql || !/EXPERIENCE_DRAFT_STATE_INVALID/.test(row.sql)) throw new MigrationError(`[v113] 状态校验触发器 ${name} 缺失`);
  }
}

export function migrateV113ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

/** 回到 v112：先摘触发器与索引再删表（草稿台账无外部引用；已有草稿行随表一起丢，调用方应先确认）。 */
export const V113_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS ${TRIGGERS[0]};
  DROP TRIGGER IF EXISTS ${TRIGGERS[1]};
  DROP INDEX IF EXISTS ${INDEXES[0]};
  DROP INDEX IF EXISTS ${INDEXES[1]};
  DROP TABLE IF EXISTS ${TABLE};
`;

export const migration: VersionedMigration = {
  version: 113,
  label: 'V6.8 H14：待确认经验草稿台账 experience_drafts',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
