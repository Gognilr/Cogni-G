/**
 * V7.0 W3-4 共用底座：后台增强证据台账 task_analysis_enrichments。
 *
 * taskContextBuilder.build() 是同步函数，反推 / 灵敏度 / 样本盲区 / 物料衡算都要异步调侧车，
 * 只能「先算好、落库、构建时只读」：四个异步入口（预览、cdp:export、在线直连、model:enqueue）
 * 在 build() 之前 await analysisEnrichmentService.ensure()，build() 只同步读本表的 READY 行。
 *   · (task_id, kind, input_sha256) 唯一 ⇒ 同一份任务输入同一类证据只算一次，预览与发送读同一行；
 *   · status 只允许 READY / SKIPPED / FAILED（列 CHECK：本表是新表，反向脚本整表删除，不需要重建）；
 *   · payload_json 是本地原始结果，**不出境**；出境前由 outbound/context-projection 的注册投影函数逐块投影；
 *   · task_id NOT NULL 引用 analysis_tasks ⇒ 任务级联删除时本行随之删除（级联策略从 schema 现算）。
 * 不依赖可选旧表；可重复执行。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'task_analysis_enrichments';
const INDEX = 'idx_task_analysis_enrichments_task';
const REQUIRED_COLUMNS = [
  'id', 'task_id', 'kind', 'input_sha256', 'model_version_id', 'status', 'reason_code', 'payload_json', 'computed_at',
];

function install(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES analysis_tasks(id),
    kind TEXT NOT NULL CHECK(length(trim(kind)) > 0),
    input_sha256 TEXT NOT NULL CHECK(length(input_sha256) = 64 AND input_sha256 NOT GLOB '*[^0-9a-f]*'),
    model_version_id TEXT,
    status TEXT NOT NULL CHECK(status IN ('READY', 'SKIPPED', 'FAILED')),
    reason_code TEXT,
    payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json)),
    computed_at TEXT NOT NULL,
    CHECK(status <> 'READY' OR payload_json IS NOT NULL),
    CHECK(status = 'READY' OR reason_code IS NOT NULL),
    UNIQUE(task_id, kind, input_sha256)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEX} ON ${TABLE}(task_id, kind)`);
}

export function verifyV122AnalysisEnrichments(db: Database.Database): void {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(TABLE);
  if (!exists) throw new MigrationError(`[v122] 后台增强证据台账 ${TABLE} 缺失`);
  const columns = new Set((db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
  for (const name of REQUIRED_COLUMNS) {
    if (!columns.has(name)) throw new MigrationError(`[v122] ${TABLE} 缺少列 ${name}`);
  }
  const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${TABLE})`).all() as Array<{ table: string; from: string }>;
  if (!foreignKeys.some(row => row.table === 'analysis_tasks' && row.from === 'task_id')) {
    throw new MigrationError(`[v122] ${TABLE}.task_id 必须引用 analysis_tasks`);
  }
  const unique = (db.prepare(`PRAGMA index_list(${TABLE})`).all() as Array<{ name: string; unique: number }>)
    .filter(row => row.unique === 1)
    .map(row => (db.prepare(`PRAGMA index_info(${JSON.stringify(row.name)})`).all() as Array<{ name: string }>).map(c => c.name).join(','));
  if (!unique.includes('task_id,kind,input_sha256')) {
    throw new MigrationError(`[v122] ${TABLE} 缺少 (task_id, kind, input_sha256) 唯一约束`);
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(INDEX)) {
    throw new MigrationError(`[v122] ${TABLE} 缺少索引 ${INDEX}`);
  }
  const sql = String((db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(TABLE) as { sql?: string } | undefined)?.sql || '');
  if (!/'READY'\s*,\s*'SKIPPED'\s*,\s*'FAILED'/.test(sql)) {
    throw new MigrationError(`[v122] ${TABLE}.status 缺少 READY/SKIPPED/FAILED 取值约束`);
  }
}

export function migrateV122ForTest(db: Database.Database): void {
  install(db);
  verifyV122AnalysisEnrichments(db);
}

export const migration: VersionedMigration = {
  version: 122,
  label: 'V7.0 W3-4：后台增强证据台账（先算好、落库、构建时只读）',
  statements: [],
  run: db => {
    install(db);
    verifyV122AnalysisEnrichments(db);
  },
};

/** 回到 v121：先摘索引再删表（本表无外部引用；已有证据行随表一起丢，可由 ensure() 重算）。 */
export const V122_REVERSE_SQL = `DROP INDEX IF EXISTS ${INDEX}; DROP TABLE IF EXISTS ${TABLE};`;
