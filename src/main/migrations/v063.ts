/**
 * 迁移 v63：V6.1 R3：统一实体作用域授权与生产批次责任人模型
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireExactColumns, requireForeignKeys, requireIndex } from './helpers';

const V63_SCOPE_COLUMNS = [
  'scope_id', 'user_id', 'plant_code', 'unit_code', 'process_code',
  'granted_by_user_id', 'created_at',
] as const;

function verifyV63ProductionBatchAccess(db: Database.Database): void {
  requireExactColumns(db, '[v63]', 'user_access_scopes', [...V63_SCOPE_COLUMNS]);
  requireForeignKeys(db, '[v63]', 'user_access_scopes', [
    { parent: 'users', from: 'user_id' },
    { parent: 'users', from: 'granted_by_user_id' },
  ]);
  for (const [table, required] of [
    ['production_batches', ['plant_code', 'unit_code', 'created_by_user_id']],
    ['analysis_tasks', ['responsible_user_id', 'executor_user_id']],
  ] as const) {
    const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .map(column => column.name);
    for (const name of required) {
      if (!columns.includes(name)) throw new MigrationError(`[v63] ${table} 缺少 ${name}`);
    }
  }
  for (const [table, index] of [
    ['user_access_scopes', 'ux_user_access_scopes_normalized'],
    ['user_access_scopes', 'idx_user_access_scopes_lookup'],
    ['production_batches', 'idx_production_batches_scope'],
    ['analysis_tasks', 'idx_analysis_tasks_responsibility'],
    ['analysis_tasks', 'idx_analysis_tasks_executor'],
  ] as const) requireIndex(db, '[v63]', table, index);

  const scopeSql = String((db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='user_access_scopes'",
  ).get() as { sql?: string } | undefined)?.sql || '');
  if (!/plant_code\s+IS\s+NOT\s+NULL[\s\S]*unit_code\s+IS\s+NOT\s+NULL[\s\S]*process_code\s+IS\s+NOT\s+NULL/i.test(scopeSql)) {
    throw new MigrationError('[v63] user_access_scopes 缺少非空作用域 CHECK');
  }
  const usersTableExists = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get(),
  );
  // M4 的 clean-v1 / missing-index-v2 是刻意裁剪到最小结构的迁移夹具，不含 users，
  // 但 SQLite 仍允许保留指向未来父表的 FK DDL。真实应用库始终有 users；只有父表实际
  // 存在时才执行孤儿扫描，避免把“夹具未建父表”误判成授权事实损坏。
  if (usersTableExists) {
    const invalidUsers = Number((db.prepare(`SELECT COUNT(*) AS n FROM user_access_scopes s
      LEFT JOIN users u ON u.id=s.user_id
      LEFT JOIN users g ON g.id=s.granted_by_user_id
      WHERE u.id IS NULL OR g.id IS NULL`).get() as { n: number }).n);
    if (invalidUsers > 0) throw new MigrationError(`[v63] user_access_scopes 存在 ${invalidUsers} 条孤儿授权`);
  }
}

function migrateV63ProductionBatchAccess(db: Database.Database): void {
  for (const [table, forbidden] of [
    ['production_batches', ['plant_code', 'unit_code', 'created_by_user_id']],
    ['analysis_tasks', ['responsible_user_id', 'executor_user_id']],
  ] as const) {
    const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .map(column => column.name);
    const overlap = forbidden.filter(name => columns.includes(name));
    if (overlap.length > 0 && overlap.length < forbidden.length) {
      throw new MigrationError(`[v63] ${table} 出现未登记的部分迁移列：${overlap.join(',')}`);
    }
  }
  let scopeTableExists = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_access_scopes'").get(),
  );
  if (scopeTableExists) {
    // 老迁移专项会把 user_version 人工回拨后重跑后续链。若父表曾被旧包重建，
    // SQLite 可能把空授权表的 FK 改写到临时旧表名。仅在零授权事实时允许重建
    // 为正式 DDL；已有事实时 loud fail，不能靠重建掩盖授权关系风险。
    requireExactColumns(db, '[v63 preflight]', 'user_access_scopes', [...V63_SCOPE_COLUMNS]);
    const scopeForeignKeys = (
      db.prepare('PRAGMA foreign_key_list(user_access_scopes)').all()
    ) as Array<{ table: string; from: string }>;
    const hasFormalForeignKeys = [
      { table: 'users', from: 'user_id' },
      { table: 'users', from: 'granted_by_user_id' },
    ].every(expected => scopeForeignKeys.some(actual =>
      actual.table === expected.table && actual.from === expected.from));
    if (!hasFormalForeignKeys) {
      const factCount = Number((db.prepare(
        'SELECT COUNT(*) AS n FROM user_access_scopes',
      ).get() as { n: number }).n);
      if (factCount > 0) {
        throw new MigrationError('[v63] user_access_scopes 已有授权事实但外键契约漂移，拒绝自动重建');
      }
      db.exec('DROP TABLE user_access_scopes');
      scopeTableExists = false;
    }
  }
  if (!scopeTableExists) {
    db.exec(`
      CREATE TABLE user_access_scopes (
        scope_id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        plant_code TEXT,
        unit_code TEXT,
        process_code TEXT,
        granted_by_user_id INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        CHECK(plant_code IS NOT NULL OR unit_code IS NOT NULL OR process_code IS NOT NULL),
        FOREIGN KEY(user_id) REFERENCES users(id),
        FOREIGN KEY(granted_by_user_id) REFERENCES users(id)
      );
    `);
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_user_access_scopes_normalized
      ON user_access_scopes(
        user_id,
        COALESCE(plant_code,''),
        COALESCE(unit_code,''),
        COALESCE(process_code,'')
      );
    CREATE INDEX IF NOT EXISTS idx_user_access_scopes_lookup
      ON user_access_scopes(user_id, process_code, unit_code, plant_code);
  `);
  const addColumnIfAbsent = (table: string, column: string, type: string) => {
    const exists = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .some(row => row.name === column);
    if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  };
  addColumnIfAbsent('production_batches', 'plant_code', 'TEXT');
  addColumnIfAbsent('production_batches', 'unit_code', 'TEXT');
  addColumnIfAbsent('production_batches', 'created_by_user_id', 'INTEGER');
  addColumnIfAbsent('analysis_tasks', 'responsible_user_id', 'INTEGER');
  addColumnIfAbsent('analysis_tasks', 'executor_user_id', 'INTEGER');

  const productionColumns = new Set(
    (db.prepare('PRAGMA table_info(production_batches)').all() as Array<{ name: string }>).map(row => row.name),
  );
  const taskColumns = new Set(
    (db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(row => row.name),
  );
  const productionOrder = productionColumns.has('created_at') ? 'created_at DESC' : 'id DESC';
  const taskOrder = taskColumns.has('updated_at') ? 'updated_at DESC' : 'id DESC';
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_production_batches_scope
      ON production_batches(process_code, unit_code, plant_code, status, ${productionOrder});
    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_responsibility
      ON analysis_tasks(responsible_user_id, task_status, ${taskOrder});
    CREATE INDEX IF NOT EXISTS idx_analysis_tasks_executor
      ON analysis_tasks(executor_user_id, task_status, ${taskOrder});
  `);
  verifyV63ProductionBatchAccess(db);
}

/**
 * v63 反向演练仅允许尚未产生授权、批次作用域、责任人或字符串批次报告事实的库回退。
 * 任一事实存在即 loud fail，避免把访问边界静默降级为 v62 的全局可见/调用者所有。
 */
export const V63_REVERSE_SQL = `
  CREATE TEMP TABLE _v63_reverse_guard (id INTEGER);
  CREATE TEMP TRIGGER _v63_reverse_guard_check BEFORE INSERT ON _v63_reverse_guard
  WHEN EXISTS (SELECT 1 FROM user_access_scopes)
    OR EXISTS (
      SELECT 1 FROM production_batches
      WHERE plant_code IS NOT NULL OR unit_code IS NOT NULL OR created_by_user_id IS NOT NULL
    )
    OR EXISTS (
      SELECT 1 FROM analysis_tasks
      WHERE responsible_user_id IS NOT NULL OR executor_user_id IS NOT NULL
    )
    OR EXISTS (
      SELECT 1 FROM report_registry WHERE entity_type='production_batch'
    )
  BEGIN
    SELECT RAISE(ABORT, 'v63 reverse blocked: production batch access facts exist');
  END;
  INSERT INTO _v63_reverse_guard(id) VALUES (1);
  DROP TRIGGER _v63_reverse_guard_check;
  DROP TABLE _v63_reverse_guard;

  DROP INDEX IF EXISTS idx_analysis_tasks_executor;
  DROP INDEX IF EXISTS idx_analysis_tasks_responsibility;
  DROP INDEX IF EXISTS idx_production_batches_scope;
  DROP INDEX IF EXISTS idx_user_access_scopes_lookup;
  DROP INDEX IF EXISTS ux_user_access_scopes_normalized;
  DROP TABLE user_access_scopes;
  ALTER TABLE analysis_tasks DROP COLUMN executor_user_id;
  ALTER TABLE analysis_tasks DROP COLUMN responsible_user_id;
  ALTER TABLE production_batches DROP COLUMN created_by_user_id;
  ALTER TABLE production_batches DROP COLUMN unit_code;
  ALTER TABLE production_batches DROP COLUMN plant_code;
`;

export const migration: VersionedMigration = {
  version: 63,
  label: 'V6.1 R3：统一实体作用域授权与生产批次责任人模型',
  statements: [],
  run: migrateV63ProductionBatchAccess,
};
