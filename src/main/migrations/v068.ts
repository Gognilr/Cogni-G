/**
 * 迁移 v68：V6.1 M9：稳态窗特征契约注册表与训练快照/任务特征 schema 哈希
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
/**
 * V6.7 J30：这里引用的必须是 **v1 的版本常量**，不是"当前版本"。
 * 原先写的是 WINDOW_FEATURE_SCHEMA_V1_VERSION（当前版本），契约升到 v2 之后，
 * v68 会在新库上登记出「version=winfeat.v2、definition/hash=v1」的错配行——
 * 历史迁移登记的就该是它当时的那一版，绝不能引用会随代码漂移的符号。
 * （这条是被 v96 的哈希守卫当场抓出来的：库内 v2 行带着 v1 的哈希。）
 */
import { WINDOW_FEATURE_SCHEMA_V1_VERSION, WINDOW_FEATURE_SCHEMA_V1_JSON, WINDOW_FEATURE_SCHEMA_V1_HASH } from '../../shared/ml/window-feature-schema';
import { VersionedMigration, MigrationError } from './types';

/**
 * V6.1 M9 · v68：稳态窗特征契约（window_feature_schema）注册与哈希溯源。
 *
 * 三件事：
 *  ① 注册表 `ml_window_feature_schemas`：版本化契约定义 + 规范化 JSON + sha256 哈希。
 *     种子行直接来自共享模块 src/shared/ml/window-feature-schema.ts（唯一事实来源），
 *     不在迁移里复制第二份定义——两份定义漂移正是本契约要消灭的问题。
 *  ② `ml_training_snapshots.window_feature_schema_hash`：训练快照记录本次特征契约哈希
 *     （存量快照为 NULL = 契约建立前的历史数据，如实留空，不回填假哈希）。
 *  ③ `analysis_tasks.window_feature_schema_hash`：稳态窗落表任务记录落表口径哈希
 *     （仅 fillTaskFromWindowStats 写入；手工任务为 NULL——它们不是窗统计任务，如实留空）。
 */
function migrateV68WindowFeatureSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ml_window_feature_schemas (
      version         TEXT PRIMARY KEY,
      definition_json TEXT NOT NULL CHECK(json_valid(definition_json) AND json_type(definition_json)='object'),
      schema_hash     TEXT NOT NULL UNIQUE,
      created_at      TEXT NOT NULL,
      deprecated_at   TEXT
    )
  `);
  const existing = db.prepare('SELECT schema_hash FROM ml_window_feature_schemas WHERE version = ?')
    .get(WINDOW_FEATURE_SCHEMA_V1_VERSION) as { schema_hash: string } | undefined;
  if (existing && existing.schema_hash !== WINDOW_FEATURE_SCHEMA_V1_HASH) {
    // 同版本号不同哈希 = 有人原地改了定义没升版本。这正是契约纪律禁止的事，loud fail。
    throw new MigrationError(
      `[v68] ${WINDOW_FEATURE_SCHEMA_V1_VERSION} 已登记但哈希漂移（库内=${existing.schema_hash}，` +
      `代码=${WINDOW_FEATURE_SCHEMA_V1_HASH}）：契约定义不得原地修改，请升版本号`
    );
  }
  if (!existing) {
    db.prepare('INSERT INTO ml_window_feature_schemas (version, definition_json, schema_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(WINDOW_FEATURE_SCHEMA_V1_VERSION, WINDOW_FEATURE_SCHEMA_V1_JSON, WINDOW_FEATURE_SCHEMA_V1_HASH, new Date().toISOString());
  }
  const addCol = (table: string, ddl: string): void => {
    const cols = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name)
    );
    if (!cols.has('window_feature_schema_hash')) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };
  addCol('ml_training_snapshots', 'window_feature_schema_hash TEXT');
  addCol('analysis_tasks', 'window_feature_schema_hash TEXT');
  verifyV68WindowFeatureSchema(db);
}

function verifyV68WindowFeatureSchema(db: Database.Database): void {
  const context = '[v68]';
  const row = db.prepare('SELECT schema_hash, definition_json FROM ml_window_feature_schemas WHERE version = ?')
    .get(WINDOW_FEATURE_SCHEMA_V1_VERSION) as { schema_hash: string; definition_json: string } | undefined;
  if (!row) throw new MigrationError(`${context} 契约种子行缺失（${WINDOW_FEATURE_SCHEMA_V1_VERSION}）`);
  if (row.schema_hash !== WINDOW_FEATURE_SCHEMA_V1_HASH) {
    throw new MigrationError(`${context} 契约种子行哈希与代码定义不一致`);
  }
  // 库内 definition_json 与代码规范化串逐字节一致——JSON 等价但字节不同的也不行：
  // Python 侧按字节串重算哈希，任何空白/键序差异都会导致跨端哈希漂移。
  if (row.definition_json !== WINDOW_FEATURE_SCHEMA_V1_JSON) {
    throw new MigrationError(`${context} 契约 definition_json 与代码规范化串不一致（字节级）`);
  }
  for (const table of ['ml_training_snapshots', 'analysis_tasks']) {
    const cols = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name)
    );
    if (!cols.has('window_feature_schema_hash')) {
      throw new MigrationError(`${context} ${table} 缺列 window_feature_schema_hash`);
    }
  }
}

export const V68_REVERSE_SQL = `
  DROP TABLE IF EXISTS ml_window_feature_schemas;
  ALTER TABLE ml_training_snapshots DROP COLUMN window_feature_schema_hash;
  ALTER TABLE analysis_tasks DROP COLUMN window_feature_schema_hash;
`;

export const migration: VersionedMigration = {
  version: 68,
  label: 'V6.1 M9：稳态窗特征契约注册表与训练快照/任务特征 schema 哈希',
  statements: [],
  run: migrateV68WindowFeatureSchema,
};
