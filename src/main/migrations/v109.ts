/**
 * V6.8 S3-2（R22 / R28）· S3-b：数据引擎的系统身份与门槛预注册底座。
 *
 *   · users.account_kind（human / system）与唯一的系统账号行「系统·数据引擎」——模型链每一步都要求真实 users 行
 *     （注册 / 验证 / 批准 / 激活 / 资格评估），所以放真实账号，而不是在各服务里造 userId=0 旁路；
 *   · ml_engine_threshold_registrations：训练**前**按工艺 × 能力预注册的门槛（追加式，只能被取代，不能改、不能删）；
 *   · ml_engine_runs：每次引擎运行一行（单飞：同工艺同时只能有一条 RUNNING）；
 *   · ml_engine_state：每工艺一行的当前状态，供只读引擎卡。
 *
 * ⚠ 偏离方案 §2.1：方案写 `role='system'`，但 v58 给 users.role 加了 CHECK(role IN ('admin','operator'))，
 * 改约束要重建被大量外键引用的 users 表（RENAME 重解析整份 schema 的风险）。系统账号因此用 `role='operator'`
 * + `account_kind='system'`：它本来就**不是 admin**，R16 的单机隐式职责（role==='admin'）天然不覆盖它，
 * 判据另有 governance-service 里的显式拒绝兜底。
 *
 * ⚠ 系统账号的固定 id：users 是 AUTOINCREMENT，新库若让它占 id=1，第一位真人管理员就是 2，且按 id=1 写夹具的
 * 既有测试会撞主键。用固定的大 id 则 SQLite 会把下一个自增推到它之后（实测），因此 id 取 900000001 只是让
 * 存量与新装的**第一位真人账号**之后的 id 不连续——这是已知的、无业务含义的代价。常量与
 * `src/main/data-engine-identity.ts` 的 DATA_ENGINE_USER_ID 由门逐字对照。
 *
 * 迁移不依赖可选旧列 / 可选旧表：users 表不存在（M4 裁剪夹具）时跳过账号部分，仍建三张引擎表。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

export const V109_SYSTEM_USER_ID = 900000001;
export const V109_SYSTEM_USERNAME = 'system.data-engine';
const SYSTEM_DISPLAY_NAME = '系统·数据引擎';
/** 不是任何 Argon2 编码串，argon2Verify 对它只会抛错；登录入口在校验密码前就先拒绝系统账号。 */
const UNLOGINABLE_PLACEHOLDER = '!SYSTEM-ACCOUNT-NOT-LOGINABLE';

const USER_TRIGGERS = [
  'trg_users_account_kind_insert',
  'trg_users_system_account_single',
  'trg_users_account_kind_immutable',
  'trg_users_system_account_frozen',
];
const REGISTRATION_TRIGGERS = [
  'trg_ml_engine_threshold_registrations_no_delete',
  'trg_ml_engine_threshold_registrations_frozen',
];
const TABLES = ['ml_engine_threshold_registrations', 'ml_engine_runs', 'ml_engine_state'];
const INDEXES = [
  'ux_ml_engine_threshold_registrations_active',
  'idx_ml_engine_threshold_registrations_process',
  'ux_ml_engine_runs_running',
  'idx_ml_engine_runs_process',
];

function hasTable(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function userColumns(db: Database.Database): Set<string> {
  return new Set((db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>).map(row => row.name));
}

function installUsers(db: Database.Database): void {
  if (!hasTable(db, 'users')) return;
  if (!userColumns(db).has('account_kind')) {
    db.exec("ALTER TABLE users ADD COLUMN account_kind TEXT NOT NULL DEFAULT 'human'");
  }
  const existing = db.prepare('SELECT id, account_kind FROM users WHERE username=?').get(V109_SYSTEM_USERNAME) as
    { id: number; account_kind: string } | undefined;
  if (existing && existing.account_kind !== 'system') {
    throw new MigrationError(`[v109] 用户名 ${V109_SYSTEM_USERNAME} 已被真人账号占用（id=${existing.id}），拒绝改写；请先改名后重试`);
  }
  if (!existing) {
    if (db.prepare('SELECT 1 FROM users WHERE id=?').get(V109_SYSTEM_USER_ID)) {
      throw new MigrationError(`[v109] users.id=${V109_SYSTEM_USER_ID} 已被占用，无法写入系统账号`);
    }
    db.prepare(`INSERT INTO users (id, username, display_name, password_hash, role, is_active, account_kind)
      VALUES (?, ?, ?, ?, 'operator', 1, 'system')`)
      .run(V109_SYSTEM_USER_ID, V109_SYSTEM_USERNAME, SYSTEM_DISPLAY_NAME, UNLOGINABLE_PLACEHOLDER);
  }
  // 触发器在系统账号行写入**之后**再建，免得自己拦住自己（IF NOT EXISTS 保证幂等重跑）。
  db.exec(`CREATE TRIGGER IF NOT EXISTS ${USER_TRIGGERS[0]}
    BEFORE INSERT ON users WHEN NEW.account_kind NOT IN ('human','system')
    BEGIN SELECT RAISE(ABORT, 'USER_ACCOUNT_KIND_INVALID'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS ${USER_TRIGGERS[1]}
    BEFORE INSERT ON users WHEN NEW.account_kind='system'
    BEGIN SELECT RAISE(ABORT, 'SYSTEM_ACCOUNT_SINGLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS ${USER_TRIGGERS[2]}
    BEFORE UPDATE OF account_kind ON users WHEN NEW.account_kind IS NOT OLD.account_kind
    BEGIN SELECT RAISE(ABORT, 'USER_ACCOUNT_KIND_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS ${USER_TRIGGERS[3]}
    BEFORE UPDATE ON users WHEN OLD.account_kind='system' AND (
      NEW.username IS NOT OLD.username OR NEW.display_name IS NOT OLD.display_name
      OR NEW.password_hash IS NOT OLD.password_hash OR NEW.role IS NOT OLD.role OR NEW.is_active IS NOT OLD.is_active)
    BEGIN SELECT RAISE(ABORT, 'SYSTEM_ACCOUNT_IMMUTABLE'); END`);
}

function installEngineTables(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ml_engine_threshold_registrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    process_code TEXT NOT NULL CHECK(length(trim(process_code))>0),
    capability TEXT NOT NULL CHECK(length(trim(capability))>0),
    config_json TEXT NOT NULL CHECK(length(config_json)>2),
    config_sha256 TEXT NOT NULL CHECK(length(config_sha256)=64 AND lower(config_sha256) NOT GLOB '*[^0-9a-f]*'),
    registered_at TEXT NOT NULL,
    registered_by_user_id INTEGER NOT NULL CHECK(registered_by_user_id>0),
    source TEXT NOT NULL CHECK(source IN ('R10_DEFAULT','ADMIN_OVERRIDE')),
    superseded_at TEXT,
    superseded_reason TEXT
  )`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${INDEXES[0]}
    ON ml_engine_threshold_registrations(process_code, capability) WHERE superseded_at IS NULL`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEXES[1]}
    ON ml_engine_threshold_registrations(process_code, capability, registered_at)`);
  // 追加式：预注册的意义就是「事后改不了」。唯一允许的变更是把有效行标为已被取代（superseded_at 由空变非空，一次）。
  db.exec(`CREATE TRIGGER IF NOT EXISTS ${REGISTRATION_TRIGGERS[0]}
    BEFORE DELETE ON ml_engine_threshold_registrations
    BEGIN SELECT RAISE(ABORT, 'ML_ENGINE_THRESHOLD_REGISTRATION_APPEND_ONLY'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS ${REGISTRATION_TRIGGERS[1]}
    BEFORE UPDATE ON ml_engine_threshold_registrations WHEN
      OLD.superseded_at IS NOT NULL
      OR NEW.process_code IS NOT OLD.process_code OR NEW.capability IS NOT OLD.capability
      OR NEW.config_json IS NOT OLD.config_json OR NEW.config_sha256 IS NOT OLD.config_sha256
      OR NEW.registered_at IS NOT OLD.registered_at OR NEW.registered_by_user_id IS NOT OLD.registered_by_user_id
      OR NEW.source IS NOT OLD.source
    BEGIN SELECT RAISE(ABORT, 'ML_ENGINE_THRESHOLD_REGISTRATION_APPEND_ONLY'); END`);

  db.exec(`CREATE TABLE IF NOT EXISTS ml_engine_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    process_code TEXT NOT NULL CHECK(length(trim(process_code))>0),
    trigger_source TEXT NOT NULL,
    stage TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('RUNNING','SUCCEEDED','FAILED','INTERRUPTED','SKIPPED')),
    reason_code TEXT,
    reason_text TEXT,
    candidate_id INTEGER,
    training_run_id INTEGER,
    model_registry_id INTEGER,
    started_at TEXT NOT NULL,
    finished_at TEXT
  )`);
  // 单飞：同一工艺同一时刻只能有一行 RUNNING（进程内锁之外的第二道防重入）。
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${INDEXES[2]}
    ON ml_engine_runs(process_code) WHERE status='RUNNING'`);
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEXES[3]} ON ml_engine_runs(process_code, started_at DESC)`);

  db.exec(`CREATE TABLE IF NOT EXISTS ml_engine_state (
    process_code TEXT PRIMARY KEY CHECK(length(trim(process_code))>0),
    state TEXT NOT NULL CHECK(state IN ('ACCUMULATING','SHADOW','QUALIFIED','FAILED','RETIRED')),
    progress_current INTEGER,
    progress_required INTEGER,
    reason_text TEXT,
    last_run_id INTEGER,
    updated_at TEXT NOT NULL
  )`);
}

function install(db: Database.Database): void {
  installUsers(db);
  installEngineTables(db);
}

function verify(db: Database.Database): void {
  for (const table of TABLES) {
    if (!hasTable(db, table)) throw new MigrationError(`[v109] 缺少表 ${table}`);
  }
  const triggerSql = (name: string): string => String((db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?")
    .get(name) as { sql?: string } | undefined)?.sql || '');
  for (const name of REGISTRATION_TRIGGERS) {
    if (!/ML_ENGINE_THRESHOLD_REGISTRATION_APPEND_ONLY/.test(triggerSql(name))) throw new MigrationError(`[v109] 预注册追加式触发器 ${name} 缺失`);
  }
  const indexes = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>).map(row => row.name));
  for (const name of INDEXES) {
    if (!indexes.has(name)) throw new MigrationError(`[v109] 缺少索引 ${name}`);
  }
  if (!hasTable(db, 'users')) return;
  if (!userColumns(db).has('account_kind')) throw new MigrationError('[v109] users 缺少列 account_kind');
  for (const name of USER_TRIGGERS) {
    if (!triggerSql(name)) throw new MigrationError(`[v109] 系统账号保护触发器 ${name} 缺失`);
  }
  const system = db.prepare('SELECT id, role, is_active, account_kind FROM users WHERE username=?').get(V109_SYSTEM_USERNAME) as
    { id: number; role: string; is_active: number; account_kind: string } | undefined;
  if (!system || system.account_kind !== 'system' || system.role === 'admin') {
    throw new MigrationError('[v109] 系统账号行缺失或身份不对（必须 account_kind=system 且不是 admin）');
  }
  const systemCount = Number((db.prepare("SELECT COUNT(*) AS n FROM users WHERE account_kind='system'").get() as { n: number }).n);
  if (systemCount !== 1) throw new MigrationError(`[v109] 系统账号应恰有 1 个，实际 ${systemCount}`);
}

export function migrateV109ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

/**
 * 回到 v108。系统账号行删除前检查无引用：被预注册 / 引擎运行 / 治理授权 / 审计之外的任何外键引用时拒绝反向
 * （反向脚本是 SQL 文本，这里用「先删三张引擎表、再删账号行」的顺序，账号行若仍被外键引用则 DELETE 由外键拦下）。
 */
export const V109_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS ${USER_TRIGGERS[0]};
  DROP TRIGGER IF EXISTS ${USER_TRIGGERS[1]};
  DROP TRIGGER IF EXISTS ${USER_TRIGGERS[2]};
  DROP TRIGGER IF EXISTS ${USER_TRIGGERS[3]};
  DROP TRIGGER IF EXISTS ${REGISTRATION_TRIGGERS[0]};
  DROP TRIGGER IF EXISTS ${REGISTRATION_TRIGGERS[1]};
  DROP INDEX IF EXISTS ${INDEXES[0]};
  DROP INDEX IF EXISTS ${INDEXES[1]};
  DROP INDEX IF EXISTS ${INDEXES[2]};
  DROP INDEX IF EXISTS ${INDEXES[3]};
  DROP TABLE IF EXISTS ml_engine_state;
  DROP TABLE IF EXISTS ml_engine_runs;
  DROP TABLE IF EXISTS ml_engine_threshold_registrations;
  DELETE FROM users WHERE username='${V109_SYSTEM_USERNAME}' AND account_kind='system';
  ALTER TABLE users DROP COLUMN account_kind;
`;

export const migration: VersionedMigration = {
  version: 109,
  label: 'V6.8 S3-2（S3-b）：数据引擎系统账号、门槛预注册表、引擎运行与状态表',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
