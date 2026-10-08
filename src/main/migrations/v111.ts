/**
 * V6.8 S4-2a（R24 / S4 方案 §4 S4-m1）：放大推演任务的「放大档案」表 scaleup_deduction_tasks。
 *
 * 放大推演变成一类普通分析任务（task_type='scale_up_deduction'），任务本身仍在 analysis_tasks；
 * 本表只存「这个任务是怎么来的」——起止级别、起止工艺、基准任务、放大倍数、冻结的字段映射快照。
 *   · 放大倍数 scale_ratio 必须是有限的正数（缺放大依据不按 1 计，建任务前就拒绝；库层再兜一道 CHECK）；
 *   · scale_basis_json 是绝对放大依据（容积 / 处理量），只存本地、永不出境（S4-2b 的出境门会断言）；
 *   · mapping_snapshot_json + mapping_snapshot_sha256 冻结建任务时已确认的映射集合，之后映射再变动不影响已建任务；
 *   · task_id 是主键并引用 analysis_tasks（NOT NULL ⇒ 任务级联删除时本行跟着走，由 task-cascade-policy 从 schema 现算）；
 *   · base_task_id 故意不加外键：基准任务被删不应连坐放大任务，这一列只是来源快照。
 *
 * 不改 task_type / task_source / scaleup_runs（旧表一字不动）。不依赖可选旧表：
 * project_id 的外键父表 scaleup_projects 在 M4 裁剪夹具里可能不存在——SQLite 允许引用不存在的父表，
 * 只要没人在开外键的情况下往里写，所以这里不判表存在；迁移可重复执行。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'scaleup_deduction_tasks';
const INDEXES = ['idx_scaleup_deduction_tasks_project', 'idx_scaleup_deduction_tasks_base'];
const REQUIRED_COLUMNS = [
  'task_id', 'project_id', 'from_level', 'to_level', 'from_process_code', 'to_process_code', 'base_task_id',
  'scale_ratio', 'extrapolation_exceeded', 'scale_basis_json', 'mapping_snapshot_json', 'mapping_snapshot_sha256',
  'unmapped_count', 'ml_prior_status', 'ml_prior_json', 'created_by_user_id', 'created_at',
];

function install(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    task_id INTEGER PRIMARY KEY NOT NULL REFERENCES analysis_tasks(id),   -- 显式 NOT NULL：级联删除计划器按「列是否 NOT NULL」决定删行还是置 NULL，rowid 别名列的 notnull 标记默认是 0
    project_id INTEGER NOT NULL REFERENCES scaleup_projects(id),
    from_level TEXT NOT NULL CHECK(from_level IN ('lab','pilot','prod')),
    to_level TEXT NOT NULL CHECK(to_level IN ('lab','pilot','prod')),
    from_process_code TEXT NOT NULL CHECK(length(trim(from_process_code))>0),
    to_process_code TEXT NOT NULL CHECK(length(trim(to_process_code))>0),
    base_task_id INTEGER NOT NULL CHECK(base_task_id>0),
    scale_ratio REAL NOT NULL CHECK(scale_ratio>0 AND scale_ratio<1e300),
    extrapolation_exceeded INTEGER NOT NULL DEFAULT 0 CHECK(extrapolation_exceeded IN (0,1)),
    scale_basis_json TEXT NOT NULL,
    mapping_snapshot_json TEXT NOT NULL,
    mapping_snapshot_sha256 TEXT NOT NULL CHECK(length(mapping_snapshot_sha256)=64),
    unmapped_count INTEGER NOT NULL DEFAULT 0 CHECK(unmapped_count>=0),
    ml_prior_status TEXT,
    ml_prior_json TEXT,
    created_by_user_id INTEGER NOT NULL CHECK(created_by_user_id>0),
    created_at TEXT NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEXES[0]} ON ${TABLE}(project_id, created_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEXES[1]} ON ${TABLE}(base_task_id)`);
}

function verify(db: Database.Database): void {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(TABLE);
  if (!exists) throw new MigrationError(`[v111] 放大推演档案表 ${TABLE} 缺失`);
  const columns = new Set((db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
  for (const name of REQUIRED_COLUMNS) {
    if (!columns.has(name)) throw new MigrationError(`[v111] ${TABLE} 缺少列 ${name}`);
  }
  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${TABLE})`).all() as Array<{ table: string; from: string }>;
  if (!foreignKeys.some(row => row.table === 'analysis_tasks' && row.from === 'task_id')) {
    throw new MigrationError(`[v111] ${TABLE}.task_id 必须引用 analysis_tasks`);
  }
  if (foreignKeys.some(row => row.from === 'base_task_id')) {
    throw new MigrationError(`[v111] ${TABLE}.base_task_id 不得加外键（基准任务被删不应连坐放大任务）`);
  }
  const indexes = new Set((db.prepare(`PRAGMA index_list(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
  for (const name of INDEXES) {
    if (!indexes.has(name)) throw new MigrationError(`[v111] ${TABLE} 缺少索引 ${name}`);
  }
}

export function migrateV111ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

/** 回到 v110：先摘索引再删表（无外部引用；已有放大任务行时这些行随表一起丢，调用方应先确认）。 */
export const V111_REVERSE_SQL = `
  DROP INDEX IF EXISTS ${INDEXES[0]};
  DROP INDEX IF EXISTS ${INDEXES[1]};
  DROP TABLE IF EXISTS ${TABLE};
`;

export const migration: VersionedMigration = {
  version: 111,
  label: 'V6.8 S4-2a：放大推演任务档案表 scaleup_deduction_tasks',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
