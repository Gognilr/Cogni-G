import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { app } from 'electron';
import { MAIN_DB_FILE_NAME, ARCHIVE_DB_FILE_NAME, SNAPSHOT_DIR_NAME } from './user-data-layout';
import { importBuiltinNeedleCokePack, BUILTIN_NEEDLE_COKE_PACK, BUILTIN_PACK_ID } from '../services/industry-pack-service';
// 平台级基准数据 seed（自本文件抽出，2026-07-01）：import 供内部 createAllTables 调用，
// 同时 re-export 保持 `import { seedX } from './database'` 的既有外部调用点不变。
import {
  seedSubstanceSafetyProps, seedUnitConversions, seedUnits,
  seedSubstanceMolarMass, seedFieldTypeDimensions,
  seedBuiltinCarbonFactors, seedBuiltinCycleTypeDefs,
} from './db-seeds-platform';
import { seedBuiltinMechanismCorrelations } from './db-seeds-mechanism';
import {
  migrateOldTables, finalizeMigrationBaseline,
  MigrationError, LATEST_MIGRATION_VERSION, getMigrationPlan,
} from './db-migrations';
import { bindEvidenceDefinitionFunctions } from './migrations/v125';
import { createCoreSchema } from './db-schema';
import { seedNeedleCokeEconomicDemo, seedNeedleCokeOperationalDemo } from './db-seeds-demo';
import { seedNeedleCokeFieldSemantics } from './db-seeds-semantics';
// V6.0 A1 运行模式：此处刻意只用两个纯读/幂等函数（ensureRuntimeProfile / isDemoSeedAllowed），
// 二者都接受显式 Database 句柄，故不依赖本模块的 getDatabase() 单例（循环 import 在 CJS 下
// 按调用期解析，安全）。
import { ensureRuntimeProfile, isDemoSeedAllowed } from '../services/runtime-mode-service';
import { makeLogger } from './logger';

const log = makeLogger('DB');
export {
  seedSubstanceSafetyProps, seedUnitConversions, seedUnits,
  seedSubstanceMolarMass, seedFieldTypeDimensions,
  seedBuiltinCarbonFactors, seedBuiltinCycleTypeDefs,
};

let db: Database.Database;
/** P2-T10 冷热分离：归档库第二连接（lazy 初始化）*/
let archiveDb: Database.Database | null = null;

export function getDatabasePath(): string {
  const userDataPath = app.getPath('userData');
  return path.join(userDataPath, MAIN_DB_FILE_NAME);
}

/** P2-T10 冷热分离：获取归档库路径（与主库同目录）*/
export function getArchiveDatabasePath(): string {
  const userDataPath = app.getPath('userData');
  return path.join(userDataPath, ARCHIVE_DB_FILE_NAME);
}

/**
 * P2-T10 冷热分离：获取归档数据库连接（lazy 初始化）。
 * 归档库只存储 90 天前的冷数据，不开启 foreign_keys 约束。
 * 表结构：archived_audit_logs（与主库 audit_logs 相同 + archived_at 时间戳）。
 */
export function getArchiveDatabase(): Database.Database {
  if (archiveDb) return archiveDb;
  const archivePath = getArchiveDatabasePath();
  const dir = path.dirname(archivePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  archiveDb = new Database(archivePath);
  archiveDb.pragma('journal_mode = WAL');
  archiveDb.pragma('cache_size = -16000');   // G1: 16 MB 缓存（归档库读多写少）
  // 审计归档必须先持久化归档副本，再删除另一数据库里的主库行。
  archiveDb.pragma('synchronous = FULL');
  archiveDb.exec(`
    CREATE TABLE IF NOT EXISTS archived_audit_logs (
      id INTEGER PRIMARY KEY,
      action_code TEXT NOT NULL,
      action_target_type TEXT NOT NULL,
      action_target_id INTEGER NOT NULL,
      action_target_uuid TEXT,
      operator_name TEXT NOT NULL,
      detail_json TEXT,
      created_at TEXT NOT NULL,
      prev_hash TEXT,
      entry_hash TEXT,
      archived_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_arch_audit_action ON archived_audit_logs(action_code);
    CREATE INDEX IF NOT EXISTS idx_arch_audit_created ON archived_audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_arch_audit_archived ON archived_audit_logs(archived_at);
    CREATE TABLE IF NOT EXISTS audit_archive_anchors (
      archive_first_id INTEGER NOT NULL,
      archive_last_id INTEGER PRIMARY KEY,
      archive_last_hash TEXT
    );

    -- Phase 5.5：六层 JSON 上下文快照归档表
    CREATE TABLE IF NOT EXISTS archived_context_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      task_code TEXT NOT NULL,
      task_name TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      archived_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_arch_ctx_task_id ON archived_context_snapshots(task_id);
    CREATE INDEX IF NOT EXISTS idx_arch_ctx_archived ON archived_context_snapshots(archived_at);
  `);
  // 兼容旧 archive.db：不得伪造旧链，空字段会由联合校验标识为 legacy_unverifiable。
  for (const [column, ddl] of [['action_target_uuid', 'TEXT'], ['prev_hash', 'TEXT'], ['entry_hash', 'TEXT']] as const) {
    const exists = archiveDb.prepare("SELECT 1 FROM pragma_table_info('archived_audit_logs') WHERE name=?").get(column);
    if (!exists) archiveDb.exec(`ALTER TABLE archived_audit_logs ADD COLUMN ${column} ${ddl}`);
  }
  return archiveDb;
}

/** P2-T10 冷热分离：关闭归档库连接（由 closeDatabase 调用）*/
export function closeArchiveDatabase(): void {
  if (archiveDb) {
    try { archiveDb.close(); } catch { /* ignore */ }
    archiveDb = null;
  }
}

// ── 启动完整性自检 + 滚动快照 + 自动回滚 ───────────────────────────────────────
// 防「强杀/掉电导致 WAL 写入途中损坏 → 一次故障全量丢失」。开主库前：①若库健康，VACUUM INTO
// 产出一份干净单文件快照（轮转保留最近 N 份）；②若 quick_check 发现损坏，自动回滚到最近健康
// 快照（损坏库改名封存、绝不直接删）。自包含、无需密码/UI；快照目录 = 主库同级 db-snapshots/。
const DB_SNAPSHOT_KEEP = 5;
/**
 * A1-F 同轮（2026-08-10）：升级前快照的独立保留上限。
 *
 * 原行为是**永不清理**，且这是刻意的——V5.2 B-1 验收明写"独立于滚动池、不被 5 份轮转
 * 清理"。但那条验收要的是「每次破坏性迁移之前必须有一份备份」，不是「永久保留全部历史
 * 备份」。实测一台开发机在一个月内攒了 11 份共 97 MB 且仍在涨，现场机器上这是无上限的
 * 磁盘增长。这里给它一个**独立于滚动池的、更宽的**上限，验收意图不变。
 *
 * 取 3 而不是 5：回滚到 5 次升级之前的状态在实践中没有价值——那要连带丢掉这期间写入的
 * 全部数据。真正有用的只有"最近这次升级搞坏了，退回去"，3 份是给"短时间内连跑两次升级"
 * 留的余量。
 *
 * **代价（如实登记）**：此后无法回滚任意久远的某次迁移。若到 v90 才发现 v57 那包写错，
 * `v41→v57` 的快照已被轮掉。需要那种可追溯性的场合，应当另做外部归档，而不是靠这个池子
 * 无限堆积。
 */
export const PRE_UPGRADE_SNAPSHOT_KEEP = 3;
function _dbSnapshotDir(dbPath: string): string {
  return path.join(path.dirname(dbPath), SNAPSHOT_DIR_NAME);
}
/**
 * 按前缀列出快照，新→旧。两个池子靠前缀严格互斥：滚动池是 `snapshot-`，升级前池是
 * `pre-upgrade-`，后者不以前者开头，所以滚动轮转永远碰不到升级前快照（V5.2 B-1 的隔离
 * 要求由这里保证，不是靠调用方自觉）。
 */
function _listSnapshotsByPrefix(dir: string, prefix: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.startsWith(prefix) && f.endsWith('.db'))
    .map(f => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .map(x => path.join(dir, x.f));
}
function _listSnapshots(dir: string): string[] {
  return _listSnapshotsByPrefix(dir, 'snapshot-');
}
function _takeRollingSnapshot(dbPath: string): void {
  try {
    const dir = _dbSnapshotDir(dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const tmp = path.join(dir, `snapshot-${ts}.db`);
    const src = new Database(dbPath, { fileMustExist: true });
    try {
      // VACUUM INTO 产出干净一致的单文件快照（自动合并 WAL，无需单独 checkpoint）
      src.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    } finally {
      src.close();
    }
    // 轮转：仅保留最新 N 份
    for (const old of _listSnapshots(dir).slice(DB_SNAPSHOT_KEEP)) {
      try { fs.unlinkSync(old); } catch { /* ignore */ }
    }
    log.info(`[DB-Guard] 已生成健康快照 ${path.basename(tmp)}（保留最近 ${DB_SNAPSHOT_KEEP} 份）`);
  } catch (e) {
    log.warn(`[DB-Guard] 生成快照失败（不阻断启动）: ${(e as Error).message}`);
  }
}
function _restoreFromSnapshot(dbPath: string): void {
  const snaps = _listSnapshots(_dbSnapshotDir(dbPath));
  const newest = snaps.length ? snaps[0] : null;
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  // 不论能否恢复，先把损坏库改名封存（绝不直接删，留作人工深度抓救兜底）
  try {
    fs.renameSync(dbPath, `${dbPath}.corrupt-${ts}`);
    for (const ext of ['-wal', '-shm']) {
      try { if (fs.existsSync(dbPath + ext)) fs.unlinkSync(dbPath + ext); } catch { /* ignore */ }
    }
  } catch (e) {
    log.error(`[DB-Guard] 损坏库改名封存失败: ${(e as Error).message}`);
  }
  if (newest && fs.existsSync(newest)) {
    try {
      fs.copyFileSync(newest, dbPath);
      log.warn(`[DB-Guard] ⚠ 检测到主库损坏，已自动回滚到最近健康快照 ${path.basename(newest)}；损坏库封存为 *.corrupt-${ts}`);
    } catch (e) {
      throw new MigrationError(`[DB-Guard] 从健康快照恢复失败，业务启动已阻断: ${(e as Error).message}`, e);
    }
  } else {
    throw new MigrationError(`[DB-Guard] 主库损坏且无健康快照；原库已封存为 *.corrupt-${ts}，请从备份恢复或使用只读诊断，业务启动已阻断`);
  }
}
/** 开主库前调用：健康→快照；损坏→回滚；无健康快照必须 fail-closed。 */
function guardDatabaseHealth(dbPath: string): void {
  try {
    if (!fs.existsSync(dbPath)) return; // 全新安装，无库可检
    let healthy = false;
    try {
      const probe = new Database(dbPath, { fileMustExist: true });
      try {
        healthy = (probe.pragma('quick_check', { simple: true }) as unknown as string) === 'ok';
      } finally {
        probe.close();
      }
    } catch {
      healthy = false; // 连打开/自检都抛 → 视为损坏
    }
    if (healthy) _takeRollingSnapshot(dbPath);
    else _restoreFromSnapshot(dbPath);
  } catch (e) {
    if (e instanceof MigrationError) throw e;
    throw new MigrationError(`[DB-Guard] 主库健康检查失败，拒绝以未知状态启动：${(e as Error).message}`, e);
  }
}

/**
 * V5.2 M2（审计 B-1）：存量库升级前专属快照。
 * 仅当库已完成基线（user_version≥1）且注册表有更高版本待应用时触发，在迁移执行**前**落一份
 * 带 `from→to` 版本标签、**独立于滚动池**的快照（文件名前缀 `pre-upgrade-`，而滚动清理只匹配
 * `snapshot-` 前缀）。
 * A1-F 同轮修正：原为**永不清理**，实测一个月攒 97 MB 且仍在涨；改为按 `PRE_UPGRADE_SNAPSHOT_KEEP`
 * 自成一池轮转（仍不受 `DB_SNAPSHOT_KEEP` 影响）。取舍见该常量注释。
 * 失败**不吞错**（审计 R-2/M2 验收：保留现场日志与备份路径）——抛 MigrationError 让启动硬停、
 * 拒绝在"无升级前备份"的情况下执行破坏性迁移，原库保持不动。
 */
function _takePreUpgradeSnapshot(
  database: Database.Database, dbPath: string, fromVersion: number, toVersion: number,
): void {
  const dir = _dbSnapshotDir(dbPath);
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(dir, `pre-upgrade-v${fromVersion}-to-v${toVersion}-${ts}.db`);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    // VACUUM INTO 产出一致单文件快照（自动合并 WAL）；用已开连接即可。
    database.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    const plan = getMigrationPlan(fromVersion).map(p => `v${p.version}`).join(',');
    log.info(
      `[DB Migration] 升级前快照已生成：${path.basename(target)}`
      + `（v${fromVersion}→v${toVersion}，待应用 ${plan}；不参与 ${DB_SNAPSHOT_KEEP} 份滚动池，`
      + `按自身上限保留最近 ${PRE_UPGRADE_SNAPSHOT_KEEP} 份）`
    );
    // 轮转必须在新快照**落盘成功之后**：先删后建一旦建失败，就成了"备份比原来还少"，
    // 而本函数的整个存在意义就是"迁移前一定有备份"。
    // 清理失败只记日志、不抛：它是磁盘卫生，不是安全属性；生成失败才必须硬停（见下方 catch）。
    try {
      const stale = _listSnapshotsByPrefix(dir, 'pre-upgrade-').slice(PRE_UPGRADE_SNAPSHOT_KEEP);
      for (const old of stale) fs.unlinkSync(old);
      if (stale.length > 0) {
        log.info(`[DB Migration] 升级前快照轮转：已清理 ${stale.length} 份超出上限的旧快照`);
      }
    } catch (e) {
      log.warn(`[DB Migration] 升级前快照轮转失败（不阻断迁移）：${(e as Error).message}`);
    }
  } catch (e) {
    const msg =
      `[DB Migration] 升级前快照生成失败，拒绝在无备份下执行 v${fromVersion}→v${toVersion} 迁移。`
      + `目标路径=${target}；原因=${(e as Error).message}`;
    log.error(msg);
    throw new MigrationError(msg, e);
  }
}

export function initDatabase(dbPath?: string): Database.Database {
  return initializeDatabase(dbPath || getDatabasePath(), false);
}

/** 全新随包语料专用入口：不替安装用户选择运行模式，不改写任何已有库。 */
export function createSeedDeliveryDatabase(dbPath: string): Database.Database {
  if (!path.isAbsolute(dbPath)) throw new Error('SEED_DELIVERY_TARGET_MUST_BE_ABSOLUTE');
  if ([dbPath, `${dbPath}-wal`, `${dbPath}-shm`].some(p => fs.existsSync(p))) {
    throw new Error('SEED_DELIVERY_TARGET_EXISTS');
  }
  return initializeDatabase(dbPath, true);
}

function initializeDatabase(resolvedPath: string, seedDelivery: boolean): Database.Database {
  try {
    const dir = path.dirname(resolvedPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    guardDatabaseHealth(resolvedPath); // 开库前：自检 + 滚动快照 / 自动回滚
    db = new Database(resolvedPath);
    bindEvidenceDefinitionFunctions(db);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('cache_size = -64000');   // G1: 64 MB 页面缓存，减少磁盘 I/O
    db.pragma('synchronous = NORMAL');  // G1: 兼顾持久性与性能（WAL 模式下足够安全）
    // 并发防护：ML 子进程训练读特征与主进程写库可能撞锁；busy_timeout 让写方等待而非
    // 立刻抛 SQLITE_BUSY（WAL 下写串行）。5s 足够覆盖单次事务，超时才报错。
    db.pragma('busy_timeout = 5000');
    // M2：存量库（v1+）在版本化迁移执行前落带版本标签的升级前快照；全新库 / 无待迁移包时跳过。
    const preVersion = db.pragma('user_version', { simple: true }) as number;
    if (preVersion >= 1 && LATEST_MIGRATION_VERSION > preVersion) {
      _takePreUpgradeSnapshot(db, resolvedPath, preVersion, LATEST_MIGRATION_VERSION);
    }
    createAllTables(db, seedDelivery);
    return db;
  } catch (err) {
    // R-1 修复：迁移失败必须硬停并**保留原库**，绝不掉进 fallback 空库（会孤儿化真实数据、静默掩盖故障）。
    if (err instanceof MigrationError) {
      log.error(`[DB] 数据库迁移失败，已中止启动（原库保持不动，未创建 fallback 空库）：${err.message}`);
      try { if (db) db.close(); } catch { /* ignore */ }
      throw err;
    }
    log.error(`Failed to init database at ${resolvedPath}; fail-closed，未创建替代业务库: ${err}`);
    throw err;
  }
}

export function getDatabase(): Database.Database {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return db;
}

export function closeDatabase(): void {
  closeArchiveDatabase(); // P2-T10: 同时关闭归档库
  if (db) {
    db.close();
  }
}

function createAllTables(database: Database.Database, seedDelivery = false): void {
  migrateOldTables(database);

  createCoreSchema(database);

  // W1-1 基线第二遍 + user_version stamp + v2+ 版本化迁移：
  // 必须在主 schema CREATE 之后、种子/回填之前——种子与回填依赖基线 ALTER 补出的列。
  finalizeMigrationBaseline(database);

  // V6.5 seed-factory only: place synthetic historical audit rows before the
  // runtime bootstrap audit so archive-maintenance can move a valid chain prefix.
  // The flag is set by the isolated seed-factory CLI/gate, never by production startup.
  if (process.env.COGNIG_SEED_FACTORY_AUDIT_TIMELINE === '1') {
    const auditCount = (database.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number }).n;
    if (auditCount === 0) {
      const eventKinds = ['INGEST', 'QUALITY_REVIEW', 'LINEAGE_CHECK', 'OPERATOR_REVIEW'] as const;
      // V6.7 J65：合成历史审计也走唯一入口，行落地即封链——不再留 entry_hash IS NULL 的行。
      for (let month = 0; month < 36; month += 1) {
        const monthStart = Date.UTC(2023, 4 + month, 1);
        for (const [eventIndex, eventKind] of eventKinds.entries()) {
          appendChainedAuditRow(database, {
            action_code: `V65_SYNTHETIC_DEMO_HISTORICAL_AUDIT_${eventKind}`,
            action_target_type: 'system',
            action_target_id: month * eventKinds.length + eventIndex + 1,
            operator_name: 'V65_SYNTHETIC_DEMO',
            detail_json: JSON.stringify({ pack_id: 'v65-needle-coke-3y', data_origin: 'SYNTHETIC_DEMO', month, event_kind: eventKind }),
            created_at: new Date(monthStart + eventIndex * 7 * 86400000).toISOString(),
          });
        }
      }
    }
  }

  // ── V6.0 A1：运行模式档案就位（须在迁移之后、任何种子之前）────────────────────
  // 新库按 COGNIG_RUNTIME_MODE 环境变量或默认 DEVELOPMENT 落一条 active 档案；
  // PRODUCTION 下写「生产初始化」审计（TC-RUNTIME-001）并整段跳过下方演示种子。
  const _runtimeMode = seedDelivery ? null : ensureRuntimeProfile(database);
  const _demoSeedAllowed = isDemoSeedAllowed('bootstrap:builtin_needle_coke_demo', database);
  if (_demoSeedAllowed) {
    seedBuiltinNeedleCokeDemo(database);
  } else {
    log.info(`[DB] 运行模式=${_runtimeMode}：内置针状焦演示种子（行业包/图谱/工艺定义/演示价格/演示批次）已全部跳过`);
  }

  // 通用元规则（global 作用域，跟具体工厂/图谱/参数无关，非行业包内容）：平台级始终幂等补齐
  seedUniversalConstraintRules(database);

  // 2.7：内置常用纯物质 Antoine 蒸气压关联式（CoolProp 不可用时的回退源），平台级幂等补齐
  seedBuiltinPropCorrelations(database);

  // 物性关联式扩充：密度 rho / 比热 cp（polynomial）+ 粘度 mu（Vogel），CoolProp 回退源，幂等补齐
  seedBuiltinPropProperties(database);

  // 平台级通用 P&ID 设备类目（reactor/compressor/separator/各类阀…）：逐条 class_code 幂等补缺。
  // 须在 importBuiltinNeedleCokePack 之后调用——全新库由包先插 8 个专用类目、本函数再补通用类目；
  // 存量库行业包整段跳过（onlyIfEmpty），由本函数把缺的通用类目补进去（根治「加了没变化」）。
  seedBuiltinEquipmentClasses(database);

  // 平台安全网·阶段一：内置物质燃爆/毒性安全属性（装置无关恒真物性），平台级无条件幂等补齐
  seedSubstanceSafetyProps(database);

  // 平台安全网·阶段三：单位换算因子 + 物质分子量基础表（支撑 G7 unit_convert / 摩尔基准），幂等补齐
  seedUnitConversions(database);
  seedSubstanceMolarMass(database);
  seedUnits(database); // 方案B：录入单位主表（依赖 unit_conversions 已种子以判定 convertible/dimension）

  // 平台安全网·量纲注册表：standard_field_type → M/L/T/Θ（支撑 Buckingham π 量纲齐性），幂等补齐
  seedFieldTypeDimensions(database);

  // 平台缺省参考数据：碳排因子 + 通用周期类型，均按 builtin 幂等补缺，不覆盖用户/行业包数据
  seedBuiltinCarbonFactors(database);
  seedBuiltinCycleTypeDefs(database);
  seedBuiltinMechanismCorrelations(database);

  // P0-#2 任务归属键迁移：按 display_name 唯一匹配回填 creator_user_id（须在 users 与
  // analysis_tasks(_archive) 均已建表后调用，故置于 createAllTables 末尾）。
  backfillTaskCreatorUserId(database);

  // H2 审计哈希链：回填**存量老库**里未封链的尾段（新库走到这里应当一条都没有）。
  // V6.7 J65：所有写入方都已改走 appendChainedAuditRow（落地即封链），本调用因此退化为
  // 纯粹的老库兼容路径。它不再是"必须放最后否则断链"的关键步骤——那个依赖顺序的设计
  // 本身就是断链的根因（漏一次调用 = 一行 NULL 卡在链中间 = 后续写入从创世锚分叉）。
  // 现在即使它一次都不跑，新写入也不会断链；夹层老库它会如实拒绝回填，不重写历史。
  backfillAuditChain(database);
}

/**
 * V6.0 A1：内置针状焦「演示地基」整组种子（行业包 + 图谱拓扑 + 工艺定义 + 演示价格 + 演示批次）。
 *
 * 这些数据描述的是虚构的演示装置与虚构价格，**不是平台级恒真知识**（单位换算/分子量/量纲/
 * 燃爆物性/通用规则/通用设备类目等仍在 createAllTables 主干无条件补齐）。
 * PRODUCTION 模式下整组跳过（A-01① + TC-RUNTIME-001：生产库中不得出现来源为 demo 的正式生产批次）。
 */
function seedBuiltinNeedleCokeDemo(database: Database.Database): void {
  // ── G0 行业包机制：首次安装导入「内置针状焦行业包」───────────────────────────
  // 原 seedProcessDictionaryData / seedConstraintRulesData / seedFieldGovernanceData /
  // seedEquipmentClassDefs 四个种子函数的【数据】已全部迁入 industry-pack-service.ts 的
  // BUILTIN_NEEDLE_COKE_PACK（单一事实来源）。此处按「仅空表插入」语义一次性导入——
  // 覆盖：区域/工段/字段字典/字段分级/产品/原料/约束规则/物理极值/设备类目/周期类型/
  // 领域提示词。各表非空则整段跳过（已播种库 / 用户删过的行不会复活，与原 seed 语义一致）。
  importBuiltinNeedleCokePack(database);

  // 内置针状焦包「后补」约束规则：importBuiltinNeedleCokePack 是 skip+onlyIfEmpty，
  // 约束表非空（已播种的存量库）即整段跳过，故 1.0.0 之后新增的针状焦专属规则不会进存量库。
  // 此处按 rule_code 幂等补写（仅当针状焦包仍在库时），让存量库与新装库规则集一致。
  backfillNeedleCokeConstraintRules(database);

  // 演示图谱拓扑（节点/边，实例数据非行业知识，不进行业包）：仅空库 + 锚点齐备时回填
  seedDemoGraphTopology(database);

  // 针状焦 T-101 沉降罐 / V-101 压缩稳定补测点（字段/分级/极值/节点绑定），存量库幂等补齐。
  // 须在 seedDemoGraphTopology 之后调用，确保 nc-t101/nc-v101 节点已存在再绑测点。
  backfillNeedleCokeNodeEnrichment(database);

  // 阶段 A：工艺定义种子 + nc-*/builtin 行 process_code 回填（须在 importBuiltinNeedleCokePack
  // 与 seedDemoGraphTopology 之后调用，确保区域/工段/字典/节点已存在再回填）
  seedProcessDefs(database);

  // L3 针状焦经济演示地基：虚构价格账套 + 条目/绑定/边际系数。只补缺，不覆盖用户数据。
  // 先建演示数量字段，再做 D3 语义回填；这样 R40 新增的六条数量字段也能获得
  // 与其物理含义相符的 MASS/VOLUME/ENERGY 语义，而不是落成未登记的 UNKNOWN。
  seedNeedleCokeEconomicDemo(database);

  // D3：字段语义身份回填（须在 importBuiltinNeedleCokePack 与演示字段种子之后——字段字典
  // 行由行业包/演示经济种子建出，这里只给已存在的行补语义，不新建字段）。只写仍未标注的行，
  // 绝不覆盖用户已标注的语义。
  seedNeedleCokeFieldSemantics(database);

  // L3 针状焦业务演示地基：放大/黄金批次/谱系小样本。
  seedNeedleCokeOperationalDemo(database);
}

/**
 * 2.7：内置常用纯物质 Antoine 蒸气压关联式（property_correlations，pack_id='builtin'）。
 *
 * 约定与 prop-correlation-service.evaluateAntoine 一致：log10(P_mmHg) = A − B/(C + T_C)，
 * T 单位 ℃，求值后转 MPa；T_min/T_max 写进 params_json（求值器从 params 读取上下限）。
 * 用途：CoolProp（ML /prop_lookup）不可用时的回退源——相态合理性校验 Tsat / compute_expr 派生字段 / G7 prop_lookup 工具。
 * 幂等：按 (fluid, output_property='psat', pack_id='builtin') 去重，已存在跳过；用户自建/删除互不影响。
 */
function seedBuiltinPropCorrelations(database: Database.Database): void {
  try {
    // 系数取自标准物性手册（Antoine，mmHg / ℃，log10 形式）。
    const rows: Array<{ name: string; fluid: string; A: number; B: number; C: number; tmin: number; tmax: number }> = [
      { name: '水蒸气压 Antoine',        fluid: 'Water',         A: 8.07131, B: 1730.63,  C: 233.426, tmin: 1,    tmax: 100 },
      { name: '甲醇蒸气压 Antoine',      fluid: 'Methanol',      A: 8.07246, B: 1574.99,  C: 238.86,  tmin: -16,  tmax: 91  },
      { name: '乙醇蒸气压 Antoine',      fluid: 'Ethanol',       A: 8.20417, B: 1642.89,  C: 230.30,  tmin: -57,  tmax: 80  },
      { name: '丙酮蒸气压 Antoine',      fluid: 'Acetone',       A: 7.11714, B: 1210.595, C: 229.664, tmin: -13,  tmax: 55  },
      { name: '苯蒸气压 Antoine',        fluid: 'Benzene',       A: 6.90565, B: 1211.033, C: 220.79,  tmin: 8,    tmax: 103 },
      { name: '甲苯蒸气压 Antoine',      fluid: 'Toluene',       A: 6.95464, B: 1344.80,  C: 219.48,  tmin: 6,    tmax: 137 },
      { name: '邻二甲苯蒸气压 Antoine',  fluid: 'o-Xylene',      A: 6.99891, B: 1474.679, C: 213.686, tmin: 32,   tmax: 172 },
      { name: '正戊烷蒸气压 Antoine',    fluid: 'n-Pentane',     A: 6.85296, B: 1064.84,  C: 233.01,  tmin: -50,  tmax: 58  },
      { name: '正己烷蒸气压 Antoine',    fluid: 'n-Hexane',      A: 6.87601, B: 1171.17,  C: 224.41,  tmin: -25,  tmax: 92  },
      { name: '正庚烷蒸气压 Antoine',    fluid: 'n-Heptane',     A: 6.89385, B: 1264.37,  C: 216.64,  tmin: -2,   tmax: 124 },
      { name: '正辛烷蒸气压 Antoine',    fluid: 'n-Octane',      A: 6.91874, B: 1351.99,  C: 209.15,  tmin: 19,   tmax: 152 },
      { name: '环己烷蒸气压 Antoine',    fluid: 'Cyclohexane',   A: 6.84130, B: 1201.53,  C: 222.65,  tmin: 20,   tmax: 81  },
      { name: '正丁烷蒸气压 Antoine',    fluid: 'n-Butane',      A: 6.80896, B: 935.86,   C: 238.73,  tmin: -78,  tmax: 19  },
      { name: '异丁烷蒸气压 Antoine',    fluid: 'IsoButane',     A: 6.74808, B: 882.80,   C: 240.00,  tmin: -86,  tmax: 7   },
      { name: '丙烷蒸气压 Antoine',      fluid: 'Propane',       A: 6.80398, B: 803.81,   C: 246.99,  tmin: -130, tmax: 5   },
      { name: '氨蒸气压 Antoine',        fluid: 'Ammonia',       A: 7.36050, B: 926.132,  C: 240.17,  tmin: -83,  tmax: 60  },
      { name: '乙酸蒸气压 Antoine',      fluid: 'AceticAcid',    A: 7.38782, B: 1533.313, C: 222.309, tmin: 17,   tmax: 157 },
      { name: '乙二醇蒸气压 Antoine',    fluid: 'EthyleneGlycol',A: 8.09080, B: 2088.90,  C: 203.50,  tmin: 50,   tmax: 200 },
      { name: '氯苯蒸气压 Antoine',      fluid: 'Chlorobenzene', A: 6.97808, B: 1431.05,  C: 217.55,  tmin: 62,   tmax: 132 },
      { name: '苯胺蒸气压 Antoine',      fluid: 'Aniline',       A: 7.32010, B: 1731.515, C: 206.049, tmin: 102,  tmax: 185 },
      { name: '苯酚蒸气压 Antoine',      fluid: 'Phenol',        A: 7.13300, B: 1516.072, C: 174.569, tmin: 107,  tmax: 182 },
    ];
    const exists = database.prepare(
      `SELECT 1 FROM property_correlations WHERE lower(fluid)=lower(?) AND output_property='psat' AND pack_id='builtin' LIMIT 1`
    );
    const ins = database.prepare(
      `INSERT INTO property_correlations (name, formula_type, params_json, valid_range_json, fluid, output_property, unit, pack_id, enabled)
       VALUES (?, 'antoine', ?, ?, ?, 'psat', 'MPa', 'builtin', 1)`
    );
    const tx = database.transaction((list: typeof rows) => {
      for (const r of list) {
        if (exists.get(r.fluid)) continue;
        const params = JSON.stringify({ A: r.A, B: r.B, C: r.C, T_min: r.tmin, T_max: r.tmax });
        const range = JSON.stringify({ T_min_C: r.tmin, T_max_C: r.tmax });
        ins.run(r.name, params, range, r.fluid);
      }
    });
    tx(rows);

    // 水高温段 Antoine（99–374℃，标准第二套常数）：扩宽水的有效温域到临界点附近。
    // 主套(1–100℃)已由上方插入；本行按 name 幂等（fluid 级去重会跳过同 fluid 第二行，故单独守卫）。
    // lookupFromCorrelations 已支持多区间逐条评估，超出主套区间时自动落到本高温段。
    const HT_NAME = '水蒸气压 Antoine(高温段)';
    const htExists = database.prepare(`SELECT 1 FROM property_correlations WHERE name=? LIMIT 1`).get(HT_NAME);
    if (!htExists) {
      const htParams = JSON.stringify({ A: 8.14019, B: 1810.94, C: 244.485, T_min: 99, T_max: 374 });
      const htRange = JSON.stringify({ T_min_C: 99, T_max_C: 374 });
      ins.run(HT_NAME, htParams, htRange, 'Water');
    }
  } catch { /* 种子失败不阻断启动 */ }
}

/**
 * 平台级通用 P&ID 设备类目（equipment_class_defs，pack_id='builtin'）。
 *
 * 背景：设备类目原仅由内置针状焦包提供 8 个延迟焦化专用类目，且包导入是 onlyIfEmpty 语义——
 * 存量库表非空即整段跳过，导致 1.0.0 之后新增的类目无法进存量库（用户反馈「加了没变化」）。
 * 此处改为平台级【逐条 class_code 幂等补缺】：每次启动补齐通用化工设备类目，存量库重启即生效。
 * 与 importBuiltinNeedleCokePack 的 8 个专用类目互补（class_code 不重复，重复即跳过不覆盖）。
 * class_code 用下划线形式，与 pidSymbolFor 归一匹配 → 画布自动渲染对应 P&ID 符号缩略图。
 * icon 留 NULL：前端按 class_code 渲染真实符号缩略图，不写 emoji（与 no-emoji 设计一致）。
 * 幂等：class_code 已存在即跳过（绝不覆盖用户 / 行业包对同码类目的修改）。
 */
function seedBuiltinEquipmentClasses(database: Database.Database): void {
  try {
    type Attr = { key: string; label: string; unit?: string; type: string; required: boolean };
    type EC = { code: string; name: string; attrs: Attr[]; ports: string[]; sort: number };
    const N = (key: string, label: string, unit: string, required = false): Attr => ({ key, label, unit, type: 'number', required });
    const Tx = (key: string, label: string, required = false): Attr => ({ key, label, type: 'text', required });
    // sort_order 从 100 起，排在针状焦专用类目（10–70）与 other(99) 之后
    const list: EC[] = [
      { code: 'reactor', name: '反应器（通用）', sort: 110, ports: ['feed', 'product', 'vent', 'jacket_in', 'jacket_out'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('design_pressure', '设计压力', 'MPa', true), N('design_temp_c', '设计温度', '°C', true), N('residence_time_min', '停留时间', 'min')] },
      { code: 'fixed_bed', name: '固定床反应器', sort: 112, ports: ['feed', 'product'],
        attrs: [N('bed_volume_m3', '床层体积', 'm³', true), Tx('catalyst_type', '催化剂类型'), N('design_temp_c', '设计温度', '°C', true), N('design_pressure', '设计压力', 'MPa', true)] },
      { code: 'fluidized_bed', name: '流化床反应器', sort: 114, ports: ['feed', 'gas_in', 'product', 'flue_gas'],
        attrs: [N('bed_diameter_m', '床径', 'm', true), N('gas_velocity_ms', '气速', 'm/s', true), N('design_temp_c', '设计温度', '°C', true)] },
      { code: 'tubular_reactor', name: '管式反应器', sort: 116, ports: ['inlet', 'outlet'],
        attrs: [N('tube_length_m', '管长', 'm', true), N('tube_count', '管数', '根'), N('design_pressure', '设计压力', 'MPa', true)] },
      { code: 'packed_column', name: '填料塔 / 吸收塔', sort: 120, ports: ['feed', 'top_vapor', 'bottoms', 'solvent_in'],
        attrs: [N('diameter_m', '塔径', 'm', true), N('packing_height_m', '填料高度', 'm', true), N('design_pressure', '设计压力', 'MPa')] },
      { code: 'separator', name: '分离器 / 闪蒸罐', sort: 130, ports: ['feed', 'gas_out', 'liquid_out'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('design_pressure', '设计压力', 'MPa', true), N('design_temp_c', '设计温度', '°C')] },
      { code: 'cyclone', name: '旋风分离器', sort: 132, ports: ['inlet', 'gas_out', 'solids_out'],
        attrs: [N('gas_flow_nm3h', '处理气量', 'Nm³/h', true), N('cut_size_um', '切割粒径', 'µm')] },
      { code: 'centrifuge', name: '离心机', sort: 134, ports: ['feed', 'light_phase', 'heavy_phase'],
        attrs: [N('capacity_m3h', '处理量', 'm³/h', true), N('speed_rpm', '转速', 'rpm', true)] },
      { code: 'filter', name: '过滤器', sort: 136, ports: ['inlet', 'filtrate_out'],
        attrs: [N('filter_area_m2', '过滤面积', 'm²', true), N('design_pressure', '设计压力', 'MPa')] },
      { code: 'compressor', name: '压缩机', sort: 140, ports: ['suction', 'discharge'],
        attrs: [N('flow_nm3h', '设计流量', 'Nm³/h', true), N('discharge_pressure', '排气压力', 'MPa', true), N('power_kw', '轴功率', 'kW')] },
      { code: 'turbine', name: '透平 / 膨胀机', sort: 142, ports: ['inlet', 'outlet'],
        attrs: [N('power_kw', '功率', 'kW', true), N('inlet_pressure', '进口压力', 'MPa', true)] },
      { code: 'cooling_tower', name: '冷却塔', sort: 150, ports: ['hot_water_in', 'cold_water_out', 'air_in'],
        attrs: [N('circulation_m3h', '循环水量', 'm³/h', true), N('approach_c', '逼近温差', '°C')] },
      { code: 'mixer', name: '混合器 / 搅拌罐', sort: 152, ports: ['inlet_a', 'inlet_b', 'outlet'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('power_kw', '搅拌功率', 'kW')] },
      { code: 'crystallizer', name: '结晶器', sort: 154, ports: ['feed', 'product', 'vent'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('design_temp_c', '设计温度', '°C', true)] },
      { code: 'dryer', name: '干燥器', sort: 156, ports: ['wet_feed', 'dry_product', 'exhaust'],
        attrs: [N('evaporation_kgh', '蒸发量', 'kg/h', true), N('design_temp_c', '设计温度', '°C')] },
      { code: 'storage_tank', name: '储罐 / 储槽', sort: 160, ports: ['inlet', 'outlet', 'vent'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('design_pressure', '设计压力', 'MPa'), N('design_temp_c', '设计温度', '°C')] },
      { code: 'sphere', name: '球罐', sort: 162, ports: ['inlet', 'outlet', 'vent'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('design_pressure', '设计压力', 'MPa', true)] },
      { code: 'silo', name: '料仓 / 料斗', sort: 164, ports: ['feed', 'discharge'],
        attrs: [N('volume_m3', '容积', 'm³', true), N('max_level_pct', '最大料位', '%')] },
      { code: 'conveyor', name: '输送机', sort: 166, ports: ['feed', 'discharge'],
        attrs: [N('capacity_th', '输送能力', 't/h', true), N('length_m', '长度', 'm')] },
      { code: 'control_valve', name: '调节阀', sort: 170, ports: ['inlet', 'outlet'],
        attrs: [N('cv_value', '流通系数 Cv', '', true), N('design_pressure', '设计压力', 'MPa')] },
      { code: 'relief_valve', name: '安全阀 / 泄压阀', sort: 172, ports: ['inlet', 'outlet'],
        attrs: [N('set_pressure', '整定压力', 'MPa', true), N('orifice_area_mm2', '喉部面积', 'mm²')] },
      { code: 'flare', name: '火炬 / 烟囱', sort: 180, ports: ['inlet'],
        attrs: [N('max_flow_kgh', '最大排放量', 'kg/h', true), N('height_m', '高度', 'm')] },
      { code: 'sensor', name: '仪表 / 传感器', sort: 190, ports: ['process'],
        attrs: [Tx('measure_type', '测量类型'), N('range_low', '量程下限', ''), N('range_high', '量程上限', '')] },
    ];
    const exists = database.prepare('SELECT 1 FROM equipment_class_defs WHERE class_code = ?');
    const ins = database.prepare(
      `INSERT INTO equipment_class_defs (class_code, class_name, icon, attr_template_json, ports_json, sort_order, is_builtin, is_active, pack_id)
       VALUES (?, ?, NULL, ?, ?, ?, 1, 1, 'builtin')`
    );
    const tx = database.transaction((rows: EC[]) => {
      for (const e of rows) {
        if (exists.get(e.code)) continue;
        ins.run(e.code, e.name, JSON.stringify(e.attrs), JSON.stringify(e.ports), e.sort);
      }
    });
    tx(list);
  } catch { /* 种子失败不阻断启动 */ }
}

/**
 * 平台级内置物性关联式·密度/比热/粘度（property_correlations，pack_id='builtin'）。
 *
 * 补齐 seedBuiltinPropCorrelations（仅蒸气压 psat）之外的常用物性，作为 CoolProp 不可用时的
 * 回退源（propLookupFromCorrelationsOnly 已扩展返回 rho/mu/cp）：
 *   - 密度 rho(T) [kg/m³]：polynomial（常压液相，coeffs 升幂；25℃ 标准值 + 热膨胀系数构造）
 *   - 比热 cp(T)  [kJ/(kg·K)]：polynomial（常压液相，弱温度依赖）
 *   - 粘度 mu(T)  [mPa·s]：vogel（ln μ = A + B/(C+T)；粘度近指数衰减，多项式会发散故用 Vogel）
 * ⚠ 工程近似：系数均按常压液相在标注温域（params.x_min/x_max 或 T_min/T_max）内有效，
 *   超域求值器返回 null（区间守卫，安全不外推）；精确值仍优先走 CoolProp。
 * 幂等：按 (fluid, output_property, pack_id='builtin') 去重，已存在或用户自建同物性即跳过。
 */
function seedBuiltinPropProperties(database: Database.Database): void {
  try {
    type Row = { name: string; fluid: string; out: 'rho' | 'cp' | 'mu'; ftype: 'polynomial' | 'vogel'; unit: string; params: object; tmin: number; tmax: number };
    // polynomial 行：params 含 coeffs + x_min/x_max（求值器按 x=温度做区间守卫）
    const P = (name: string, fluid: string, out: 'rho' | 'cp', unit: string, coeffs: number[], tmin: number, tmax: number): Row =>
      ({ name, fluid, out, ftype: 'polynomial', unit, params: { coeffs, x_min: tmin, x_max: tmax }, tmin, tmax });
    // vogel 行：params 含 A/B/C + T_min/T_max
    const V = (name: string, fluid: string, A: number, B: number, C: number, tmin: number, tmax: number): Row =>
      ({ name, fluid, out: 'mu', ftype: 'vogel', unit: 'mPa·s', params: { A, B, C, T_min: tmin, T_max: tmax }, tmin, tmax });
    const rows: Row[] = [
      // ── 密度 ρ(T) [kg/m³] ───────────────────────────────────────────────────
      P('水 液相密度', 'Water', 'rho', 'kg/m³', [1000.2, -0.0507, -0.00345], 0, 90),
      P('甲醇 液相密度', 'Methanol', 'rho', 'kg/m³', [809.5, -0.92], 0, 60),
      P('乙醇 液相密度', 'Ethanol', 'rho', 'kg/m³', [806.2, -0.84], 0, 70),
      P('丙酮 液相密度', 'Acetone', 'rho', 'kg/m³', [812.0, -1.10], 0, 55),
      P('苯 液相密度', 'Benzene', 'rho', 'kg/m³', [900.0, -1.06], 8, 80),
      P('甲苯 液相密度', 'Toluene', 'rho', 'kg/m³', [885.3, -0.92], 0, 110),
      P('正己烷 液相密度', 'n-Hexane', 'rho', 'kg/m³', [679.6, -0.99], 0, 60),
      P('正庚烷 液相密度', 'n-Heptane', 'rho', 'kg/m³', [702.0, -0.90], 0, 95),
      P('乙二醇 液相密度', 'EthyleneGlycol', 'rho', 'kg/m³', [1125.1, -0.62], 10, 100),
      // ── 比热 cp(T) [kJ/(kg·K)] ──────────────────────────────────────────────
      P('水 液相比热', 'Water', 'cp', 'kJ/(kg·K)', [4.18], 0, 100),
      P('甲醇 液相比热', 'Methanol', 'cp', 'kJ/(kg·K)', [2.46, 0.0028], 0, 60),
      P('乙醇 液相比热', 'Ethanol', 'cp', 'kJ/(kg·K)', [2.357, 0.0033], 0, 70),
      P('丙酮 液相比热', 'Acetone', 'cp', 'kJ/(kg·K)', [2.088, 0.0029], 0, 55),
      P('苯 液相比热', 'Benzene', 'cp', 'kJ/(kg·K)', [1.681, 0.0024], 8, 80),
      P('甲苯 液相比热', 'Toluene', 'cp', 'kJ/(kg·K)', [1.649, 0.0024], 0, 110),
      P('正己烷 液相比热', 'n-Hexane', 'cp', 'kJ/(kg·K)', [2.168, 0.0037], 0, 60),
      P('正庚烷 液相比热', 'n-Heptane', 'cp', 'kJ/(kg·K)', [2.150, 0.0036], 0, 95),
      P('乙二醇 液相比热', 'EthyleneGlycol', 'cp', 'kJ/(kg·K)', [2.305, 0.0042], 10, 100),
      // ── 粘度 μ(T) [mPa·s]（Vogel，逐条校验过实测值） ──────────────────────────
      V('水 液相粘度(Vogel)', 'Water', -3.7188, 578.919, 137.546, 0, 100),
      V('乙醇 液相粘度(Vogel)', 'Ethanol', -6.789, 2467, 333.9, 0, 70),
      V('乙二醇 液相粘度(Vogel)', 'EthyleneGlycol', -3.457, 917.4, 121.1, 0, 100),
    ];
    const exists = database.prepare(
      `SELECT 1 FROM property_correlations WHERE lower(fluid)=lower(?) AND lower(output_property)=lower(?) AND pack_id='builtin' LIMIT 1`
    );
    const ins = database.prepare(
      `INSERT INTO property_correlations (name, formula_type, params_json, valid_range_json, fluid, output_property, unit, pack_id, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'builtin', 1)`
    );
    const tx = database.transaction((list: Row[]) => {
      for (const r of list) {
        if (exists.get(r.fluid, r.out)) continue;
        const range = JSON.stringify({ T_min_C: r.tmin, T_max_C: r.tmax });
        ins.run(r.name, r.ftype, JSON.stringify(r.params), range, r.fluid, r.out, r.unit);
      }
    });
    tx(rows);
  } catch { /* 种子失败不阻断启动 */ }
}

// ── 平台级基准数据 seed 已抽出至 ./db-seeds-platform（2026-07-01）───────────────
// seedSubstanceSafetyProps / seedUnitConversions / seedUnits / seedSubstanceMolarMass /
// seedFieldTypeDimensions（+ 私有 normUnitCode）整簇为自包含函数（只吃 database 参数），
// 已移出以缩减本文件体积。经本文件顶部 import + re-export 保持既有 import 路径与内部调用点不变。

/**
 * P0-#2：把任务归属键从 creator_name(=display_name) 回填为稳定主键 creator_user_id。
 *
 * 策略（与立项文档 §4.2 一致）：仅当 creator_name 在 users.display_name 中**唯一**匹配
 * 时回填；多义（同名多人）或无匹配（如历史 'system' / 污染数据）一律保持 NULL。
 * NULL 语义 = 无主任务 = 仅 admin 可见（assertTaskAccess 对 operator fail-closed）。
 * 仅更新 creator_user_id IS NULL 的行，幂等可重跑；后续若补建了匹配用户会在下次启动
 * 自动晚绑定。写一条审计 OWNERSHIP_BACKFILL_DONE 供追溯（仅在本次有实际回填时）。
 */
export function backfillTaskCreatorUserId(database: Database.Database): void {
  try {
    const cols = database.prepare(`PRAGMA table_info(analysis_tasks)`).all() as Array<{ name: string }>;
    if (!cols.some(c => c.name === 'creator_user_id')) return; // 列尚不存在（极早期库），跳过

    const backfillOne = (table: string): number => {
      const res = database.prepare(`
        UPDATE ${table}
        SET creator_user_id = (
          SELECT u.id FROM users u WHERE u.display_name = ${table}.creator_name
        )
        WHERE creator_user_id IS NULL
          AND (SELECT COUNT(*) FROM users u2 WHERE u2.display_name = ${table}.creator_name) = 1
      `).run();
      return res.changes;
    };

    const n1 = backfillOne('analysis_tasks');
    const n2 = backfillOne('analysis_tasks_archive');

    if (n1 + n2 > 0) {
      // 统计仍无主（NULL）的任务数，便于追溯
      const nullMain = (database.prepare(
        `SELECT COUNT(*) AS n FROM analysis_tasks WHERE creator_user_id IS NULL`
      ).get() as { n: number }).n;
      try {
        // V6.7 J65：改走唯一入口，**落地即封链**。
        // 旧写法是"先以 NULL entry_hash 落行、随后就地 backfillAuditChain 续接"——那个模式本身
        // 就是断链的温床：只要某个调用点后面漏了那一次回填，这行就以 NULL 留在链中间，
        // 随后任何写入读到 NULL 都会从创世锚重新分叉。现在没有"先留 NULL"这一步了。
        appendChainedAuditRow(database, {
          action_code: 'OWNERSHIP_BACKFILL_DONE',
          action_target_type: 'system',
          operator_name: '系统',
          detail_json: JSON.stringify({ backfilled_tasks: n1, backfilled_archive: n2, remaining_unowned_tasks: nullMain }),
        });
      } catch { /* 审计表结构异常不阻断启动 */ }
      log.info(`[DB] P0-#2 归属回填：tasks=${n1} archive=${n2}，仍无主 tasks=${nullMain}`);
    }
  } catch (e) {
    // 回填失败不阻断启动（归属判定对 NULL 已 fail-closed，安全）
    log.warn(`[DB] backfillTaskCreatorUserId 失败（不阻断启动）: ${(e as Error).message}`);
  }
}

// ── 字典管理种子数据：按当前真实工艺图谱（针状焦延迟焦化装置）回填 ──────────
// 注意：必须在 createAllTables 完成全部建表（含 raw_material_catalog / cp_graph_nodes /
// cp_graph_edges）之后调用，否则全新数据库上 migrateOldTables 先于建表执行会触发
// "no such table" 致命错误（这些表不在 SQL_MIGRATIONS 的 CREATE TABLE IF NOT EXISTS 列表中）。
/**
 * 演示图谱拓扑种子（节点/边）——实例数据，非行业知识，不进行业包。
 *
 * G0 行业包机制：原 seedProcessDictionaryData / seedConstraintRulesData /
 * seedFieldGovernanceData / seedEquipmentClassDefs 四个种子函数承载的区域/工段/原料/
 * 产品/字段字典/字段分级/约束规则/物理极值/设备类目等【行业知识】已全部迁入
 * industry-pack-service.ts 的 BUILTIN_NEEDLE_COKE_PACK（单一事实来源），由
 * importBuiltinNeedleCokePack 在首次安装时按"仅空表插入"语义导入。
 * 本函数仅保留演示装置的图谱节点/边回填（锚点节点齐备且 seed-* 节点不存在时执行）。
 */
const BUILTIN_NEEDLE_COKE_NODE_IDS = [
  'nc-f01', 'nc-t101', 'nc-t102', 'nc-f02',
  'nc-h101', 'nc-h102', 'nc-dc101', 'nc-dc102', 'nc-dc103', 'nc-sp02',
  'nc-c101', 'nc-t103', 'nc-v101', 'nc-sp01', 'nc-s02',
  'nc-k201', 'nc-t201', 'nc-s01',
] as const;

function seedDemoGraphTopology(database: Database.Database, force = false): void {
  // #10：内置针状焦延迟焦化装置「完整真实工艺图谱」种子（节点 + 边 + 测点绑定）。
  //
  // 设计纲领（对齐 BUILTIN_NEEDLE_COKE_PACK 的 area_defs / stage_defs / equipment_classes / field_dictionary）：
  //   原料预处理区(PREP) → 延迟焦化区(COKE) → 分馏稳定区(FRAC) → 煅烧成型区(CALC)
  //   每个节点都落实 区域(parent_area_code) / 工段(parent_stage_code) / 设备类目(equipment_class) /
  //   物理位号(node_code)，并把字段字典里的工艺/原料/产品测点经 cp_graph_node_metrics 绑定到对应节点。
  //
  // 幂等与安全：
  //   - 仅当图谱**完全为空**时播种（存量库已有用户自建拓扑则整段跳过，绝不覆盖/删除用户数据）；
  //   - 节点 id 用确定性 'nc-xxx' 前缀（INSERT OR IGNORE，可重入）；
  //   - cp_graph_node_metrics.field_code 全局唯一：下表每个 field_code 只绑定到唯一节点（不冲突）；
  //   - 全程 try/catch + 单事务，播种失败不阻断启动（与原 seed 语义一致）。
  try {
    // force=true（#1 按工艺范围重置）：内置针状焦范围已清空但其它工艺包仍在 → 图谱非空，
    // 仍须强制补播 nc-* 拓扑（nc-* 为确定性 id + INSERT OR IGNORE，只补回针状焦、不碰他工艺）。
    if (!force) {
      const existing = (database.prepare(`SELECT COUNT(*) AS n FROM cp_graph_nodes`).get() as any).n;
      if (existing > 0) return; // 正常启动：非空图谱跳过，保护用户既有拓扑
    }

    // [node_id, node_type, display_name, x, y, unit, node_code, area, stage, equipment_class]
    const nodeSeeds: [string, string, string, number, number, string | null, string, string, string, string | null][] = [
      // ── 原料预处理区 PREP ──
      ['nc-f01',   'source',       'FCC油浆进料口',     80,  200, 't/h',    'F-01',  'PREP', 'PREP-SETTLE', null],
      ['nc-t101',  'tank',         '澄清沉降罐',         260, 200, null,     'T-101', 'PREP', 'PREP-SETTLE', 'drum_vessel'],
      ['nc-t102',  'tank',         '原料调合罐',         440, 200, 'g/cm³',  'T-102', 'PREP', 'PREP-BLEND',  'drum_vessel'],
      ['nc-f02',   'source',       '燃料气接入口',       260, 440, 'Nm³/h',  'F-02',  'COKE', 'COKE-HEAT',   null],
      // ── 延迟焦化区 COKE ──
      ['nc-h101',  'furnace',      '一号加热炉',         620, 120, '℃',      'H-101', 'COKE', 'COKE-HEAT',   'furnace'],
      ['nc-h102',  'furnace',      '二号加热炉',         620, 320, '℃',      'H-102', 'COKE', 'COKE-HEAT',   'furnace'],
      ['nc-dc101', 'coke-drum',    '一号焦炭塔',         820, 60,  'MPa',    'DC-101','COKE', 'COKE-REACT',  'coke_drum'],
      ['nc-dc102', 'coke-drum',    '二号焦炭塔',         820, 220, 'MPa',    'DC-102','COKE', 'COKE-REACT',  'coke_drum'],
      ['nc-dc103', 'coke-drum',    '三号焦炭塔',         820, 380, 'MPa',    'DC-103','COKE', 'COKE-REACT',  'coke_drum'],
      ['nc-sp02',  'sample',       '生针状焦采样点',     820, 520, null,     'SP-02', 'COKE', 'COKE-REACT',  null],
      // ── 分馏稳定区 FRAC ──
      ['nc-c101',  'fractionator', '焦化分馏塔',         1040,160, '℃',      'C-101', 'FRAC', 'FRAC-SEP',    'fractionator'],
      ['nc-t103',  'tank',         '循环油缓冲罐',       1040,380, null,     'T-103', 'FRAC', 'FRAC-SEP',    'drum_vessel'],
      ['nc-v101',  'unit',         '气体压缩稳定单元',   1240,120, null,     'V-101', 'FRAC', 'FRAC-COMP',   'other'],
      ['nc-sp01',  'sample',       '循环油采样点',       1240,380, null,     'SP-01', 'FRAC', 'FRAC-SEP',    null],
      ['nc-s02',   'sink',         '焦化轻烃产品出口',   1440,120, 't/h',    'S-02',  'FRAC', 'FRAC-COMP',   null],
      // ── 煅烧成型区 CALC ──
      ['nc-k201',  'furnace',      '回转窑煅烧炉',       1040,560, '℃',      'K-201', 'CALC', 'CALC-KILN',   'calciner'],
      ['nc-t201',  'tank',         '针状焦冷却输送仓',   1240,560, 'g/cm³',  'T-201', 'CALC', 'CALC-COOL',   'drum_vessel'],
      ['nc-s01',   'sink',         '针状焦成品出口',     1440,560, 't/h',    'S-01',  'CALC', 'CALC-COOL',   null],
    ];

    // [node_id, field_code, sort_order, is_external_send]
    // is_external_send=0 仅用于 C 类商业机密产品规格（真密度/晶粒尺寸/CTE，绝不外发）。
    const metricSeeds: [string, string, number, number][] = [
      ['nc-f01', 'rm_fcc_slurry_density_20', 1, 1],
      ['nc-f01', 'rm_fcc_slurry_sulfur',     2, 1],
      ['nc-f01', 'rm_fcc_slurry_ccr',        3, 1],
      ['nc-f01', 'rm_fcc_slurry_ash',        4, 1],
      ['nc-f02', 'rm_fuel_gas_heat_value',   1, 1],
      ['nc-f02', 'rm_fuel_gas_h2s',          2, 1],
      ['nc-t101','t101_interface_level',     1, 1],
      ['nc-t101','t101_settling_temp',       2, 1],
      ['nc-t102','density_20',               1, 1],
      ['nc-v101','v101_discharge_press',     1, 1],
      ['nc-v101','v101_interstage_temp',     2, 1],
      ['nc-h101','h101_outlet_temp',         1, 1],
      ['nc-h102','h102_outlet_temp',         1, 1],
      ['nc-dc101','dc101_top_pressure',      1, 1],
      ['nc-dc102','dc102_top_pressure',      1, 1],
      ['nc-dc103','dc103_top_pressure',      1, 1],
      ['nc-sp02','prod_green_coke_volatile', 1, 1],
      ['nc-sp02','prod_green_coke_moisture', 2, 1],
      ['nc-c101','c101_top_temp',            1, 1],
      ['nc-t103','recycle_ratio',            1, 1],
      ['nc-sp01','prod_circ_oil_density_20', 1, 1],
      ['nc-sp01','prod_circ_oil_ccr',        2, 1],
      ['nc-s02', 'prod_light_hc_density_20', 1, 1],
      ['nc-s02', 'prod_light_hc_distillation',2,1],
      ['nc-k201','calcination_temp',         1, 1],
      ['nc-t201','true_density',             1, 1],
      ['nc-s01', 'prod_needle_coke_true_density',    1, 0], // C 类·强制屏蔽
      ['nc-s01', 'prod_needle_coke_crystallite_size',2, 0], // C 类·强制屏蔽
      ['nc-s01', 'prod_needle_coke_cte',             3, 0], // C 类·强制屏蔽
      ['nc-s01', 'prod_needle_coke_sulfur',          4, 1], // B 类·可脱敏外发
    ];

    // [edge_id, from, to, edge_type, medium, is_feedback_loop]
    const edgeSeeds: [string, string, string, string, string, number][] = [
      ['nce-f01-t101',  'nc-f01',  'nc-t101', 'material', 'FCC油浆（催化裂化油浆）原料', 0],
      ['nce-t101-t102', 'nc-t101', 'nc-t102', 'material', '澄清脱固后油浆',             0],
      ['nce-t102-h101', 'nc-t102', 'nc-h101', 'material', '调合原料油',                 0],
      ['nce-t102-h102', 'nc-t102', 'nc-h102', 'material', '调合原料油',                 0],
      ['nce-f02-h101',  'nc-f02',  'nc-h101', 'energy',   '燃料气',                     0],
      ['nce-f02-h102',  'nc-f02',  'nc-h102', 'energy',   '燃料气',                     0],
      ['nce-h101-dc101','nc-h101', 'nc-dc101','material', '高温重油（约495℃）',         0],
      ['nce-h102-dc102','nc-h102', 'nc-dc102','material', '高温重油（约495℃）',         0],
      ['nce-h102-dc103','nc-h102', 'nc-dc103','material', '高温重油（约495℃）',         0],
      ['nce-dc101-c101','nc-dc101','nc-c101', 'material', '焦化油气',                   0],
      ['nce-dc102-c101','nc-dc102','nc-c101', 'material', '焦化油气',                   0],
      ['nce-dc103-c101','nc-dc103','nc-c101', 'material', '焦化油气',                   0],
      ['nce-dc101-k201','nc-dc101','nc-k201', 'material', '生针状焦',                   0],
      ['nce-dc102-k201','nc-dc102','nc-k201', 'material', '生针状焦',                   0],
      ['nce-dc103-k201','nc-dc103','nc-k201', 'material', '生针状焦',                   0],
      ['nce-dc103-sp02','nc-dc103','nc-sp02', 'material', '生针状焦采样',               0],
      ['nce-c101-t103', 'nc-c101', 'nc-t103', 'material', '塔底循环油（蜡油）',         0],
      ['nce-t103-h101', 'nc-t103', 'nc-h101', 'material', '循环油回炼',                 1], // 反馈回路
      ['nce-t103-sp01', 'nc-t103', 'nc-sp01', 'material', '循环油采样',                 0],
      ['nce-c101-v101', 'nc-c101', 'nc-v101', 'material', '塔顶油气',                   0],
      ['nce-v101-s02',  'nc-v101', 'nc-s02',  'material', '焦化轻烃产品',               0],
      ['nce-k201-t201', 'nc-k201', 'nc-t201', 'material', '煅烧针状焦',                 0],
      ['nce-t201-s01',  'nc-t201', 'nc-s01',  'material', '成品针状焦',                 0],
    ];

    const nodeInsert = database.prepare(`
      INSERT OR IGNORE INTO cp_graph_nodes
        (node_id, node_type, display_name, x, y, z, unit, node_code, parent_area_code, parent_stage_code, equipment_class, is_active)
      VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 1)
    `);
    const metricInsert = database.prepare(`
      INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code, sort_order, is_external_send)
      VALUES (?, ?, ?, ?)
    `);
    const edgeInsert = database.prepare(`
      INSERT OR IGNORE INTO cp_graph_edges (edge_id, from_node, to_node, edge_type, medium, is_feedback_loop, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `);

    const seedTxn = database.transaction(() => {
      for (const [id, type, name, x, y, unit, code, area, stage, eqClass] of nodeSeeds) {
        nodeInsert.run(id, type, name, x, y, unit, code, area, stage, eqClass);
      }
      for (const [nid, fc, so, ext] of metricSeeds) metricInsert.run(nid, fc, so, ext);
      for (const [eid, from, to, type, medium, fb] of edgeSeeds) edgeInsert.run(eid, from, to, type, medium, fb);
    });
    seedTxn();
  } catch { /* 种子失败不阻断启动 */ }
}

/**
 * 阶段 A：工艺定义种子（process_defs）+ 存量数据 process_code 回填。
 *
 * - INSERT OR IGNORE 内置针状焦工艺定义（process_code='needle_coke'）。
 * - 回填 nc-* 节点 + builtin-needle-coke 的区域/工段/字段字典行。
 * - 幂等：所有 UPDATE 仅更新 process_code IS NULL 的行，重入安全。
 * - try/catch：失败不阻断启动。
 */
function seedProcessDefs(database: Database.Database): void {
  try {
    database.prepare(`
      INSERT OR IGNORE INTO process_defs
        (process_code, process_name, industry, is_builtin, pack_id, sort_order)
      VALUES ('needle_coke', '针状焦延迟焦化', 'needle_coke_delayed_coking', 1, 'builtin-needle-coke', 0)
    `).run();

    const placeholders = BUILTIN_NEEDLE_COKE_NODE_IDS.map(() => '?').join(',');
    database.prepare(
      `UPDATE cp_graph_nodes SET process_code = 'needle_coke'
       WHERE node_id IN (${placeholders}) AND process_code IS NULL`
    ).run(...BUILTIN_NEEDLE_COKE_NODE_IDS);
    database.prepare(
      "UPDATE cp_graph_area_defs SET process_code = 'needle_coke' WHERE pack_id = 'builtin-needle-coke' AND process_code IS NULL"
    ).run();
    database.prepare(
      "UPDATE cp_graph_stage_defs SET process_code = 'needle_coke' WHERE pack_id = 'builtin-needle-coke' AND process_code IS NULL"
    ).run();
    database.prepare(
      "UPDATE field_dictionary SET process_code = 'needle_coke' WHERE pack_id = 'builtin-needle-coke' AND process_code IS NULL"
    ).run();

    // B4 迁移：旧版把领域提示词块存全局键 app_settings['pack_prompt_domain_block']，
    // 现按工艺隔离改存 process_defs.prompt_domain_block。对升级库做一次性搬迁：
    // 仅当 needle_coke 行的 prompt_domain_block 仍为空且全局键存在时，把值搬进本工艺行。
    // 幂等：搬迁后 needle_coke 行非空 → 后续启动不再覆盖；全局键保留但已无人读取（废弃）。
    try {
      const needRow = database.prepare(
        "SELECT prompt_domain_block FROM process_defs WHERE process_code = 'needle_coke'"
      ).get() as { prompt_domain_block: string | null } | undefined;
      if (needRow && (needRow.prompt_domain_block == null || needRow.prompt_domain_block === '')) {
        const legacy = database.prepare(
          "SELECT setting_value FROM app_settings WHERE setting_key = 'pack_prompt_domain_block'"
        ).get() as { setting_value: string | null } | undefined;
        if (legacy && legacy.setting_value && legacy.setting_value.trim()) {
          database.prepare(
            "UPDATE process_defs SET prompt_domain_block = ?, updated_at = datetime('now') WHERE process_code = 'needle_coke'"
          ).run(legacy.setting_value);
        }
      }
    } catch { /* 全局键/列缺失时静默（新库无需搬迁） */ }
  } catch (e) {
    log.warn(`[DB] seedProcessDefs 失败（不阻断启动）: ${(e as Error).message}`);
  }
}

/**
 * #10 配套：管理员「重置为内置工艺图谱」。
 *
 * 清空当前图谱（节点 / 边 / 测点绑定 / 周期实体）并解除任务对已删周期的关联，
 * 随后调用 seedDemoGraphTopology 重新播种内置针状焦完整拓扑。
 *
 * 破坏性、不可撤销——IPC 层须 requireAdmin + Capability Token 二次确认后才可调用。
 * 删除期间临时关闭 foreign_keys（PRAGMA 在事务内为 no-op，故置于事务外），
 * 避免按 FK 顺序逐表删除的繁琐与误删风险；删除完毕恢复 ON 再播种。
 */
export function resetBuiltinGraphTopology(database: Database.Database): { nodeCount: number; edgeCount: number } {
  database.pragma('foreign_keys = OFF');
  try {
    const txn = database.transaction(() => {
      // 仅清除已归属 needle_coke 的节点，以及升级前尚未回填 process_code 的确定性内置节点。
      // 未分类(NULL)不是“内置”的同义词：本厂自建/历史遗留节点必须保留。
      const placeholders = BUILTIN_NEEDLE_COKE_NODE_IDS.map(() => '?').join(',');
      const SCOPE = `(process_code = 'needle_coke' OR (process_code IS NULL AND node_id IN (${placeholders})))`;
      const inScope = `node_id IN (SELECT node_id FROM cp_graph_nodes WHERE ${SCOPE})`;
      // 测点绑定（按待删节点）
      database.prepare(`DELETE FROM cp_graph_node_metrics WHERE ${inScope}`).run(...BUILTIN_NEEDLE_COKE_NODE_IDS);
      // 边（任一端落在待删节点；跨工艺边本不应存在，仍按 FK 安全清理）
      database.prepare(
        `DELETE FROM cp_graph_edges WHERE from_node IN (SELECT node_id FROM cp_graph_nodes WHERE ${SCOPE}) OR to_node IN (SELECT node_id FROM cp_graph_nodes WHERE ${SCOPE})`
      ).run(...BUILTIN_NEEDLE_COKE_NODE_IDS, ...BUILTIN_NEEDLE_COKE_NODE_IDS);
      // 周期实体绑定在待删节点上 → 随范围一并清除（含其特征），并解除任务对这些周期的关联
      const cyclesInScope = `cycle_id IN (SELECT cycle_id FROM operation_cycles WHERE ${inScope})`;
      try { database.prepare(`DELETE FROM cycle_features WHERE ${cyclesInScope}`).run(...BUILTIN_NEEDLE_COKE_NODE_IDS); } catch { /* 表可能不存在，忽略 */ }
      try { database.prepare(`UPDATE analysis_tasks SET cycle_id = NULL, cycle_phase_hours = NULL WHERE ${cyclesInScope}`).run(...BUILTIN_NEEDLE_COKE_NODE_IDS); } catch { /* 列可能不存在，忽略 */ }
      database.prepare(`DELETE FROM operation_cycles WHERE ${inScope}`).run(...BUILTIN_NEEDLE_COKE_NODE_IDS);
      // 节点本体（范围内）
      database.prepare(`DELETE FROM cp_graph_nodes WHERE ${SCOPE}`).run(...BUILTIN_NEEDLE_COKE_NODE_IDS);
    });
    txn();
  } finally {
    database.pragma('foreign_keys = ON');
  }
  seedDemoGraphTopology(database, true); // force：针状焦范围已清空但他工艺包仍在 → 强制补播内置针状焦完整拓扑
  // 阶段 A：重新播种的 nc-* 节点 process_code 为 NULL，须立即回填 needle_coke，
  // 否则「按工艺过滤」下针状焦图谱为空，须等下次启动 seedProcessDefs 才生效。
  try {
    const placeholders = BUILTIN_NEEDLE_COKE_NODE_IDS.map(() => '?').join(',');
    database.prepare(
      `UPDATE cp_graph_nodes SET process_code = 'needle_coke'
       WHERE node_id IN (${placeholders}) AND process_code IS NULL`
    ).run(...BUILTIN_NEEDLE_COKE_NODE_IDS);
  } catch { /* process_code 列缺失（旧库）时静默 */ }
  const nodeCount = (database.prepare('SELECT COUNT(*) AS n FROM cp_graph_nodes').get() as { n: number }).n;
  const edgeCount = (database.prepare('SELECT COUNT(*) AS n FROM cp_graph_edges').get() as { n: number }).n;
  return { nodeCount, edgeCount };
}

/**
 * 通用元规则种子（global 作用域）——跟具体工厂/图谱/工艺参数无关，新装即存在。
 *
 * 与 seedConstraintRulesData（绑定演示装置具体测点的示例规则，仅空表插入）不同：
 * 本函数对每条规则用 `INSERT OR IGNORE`（按唯一 rule_code 去重）**无条件幂等执行**，
 * 因此新库、已有库（即便已存在 13 条演示规则）都会被补齐这套通用元规则。
 *
 * 设计原则：只用「相对量 / 百分比 / 守恒律 / 时序连续性」，绝不绑定具体 field_code，
 * 故放到任何装置都成立。引擎评估按 rule_code 分派（见 rule-engine-service
 * evaluateGlobalConstraints / checkRestoredRecommendations），阈值取自 upper_bound。
 * target_scope_code 统一用 '*'（表示作用于全部）。
 */
/**
 * 内置针状焦包「后补」约束规则——存量库幂等补齐。
 *
 * 背景：importBuiltinNeedleCokePack 采用 skip + onlyIfEmpty 语义，约束表一旦非空（任何
 * 已播种过的库）就整段跳过。因此在 BUILTIN_NEEDLE_COKE_PACK 1.0.0 首版之后追加的针状焦
 * 专属规则，新装库能拿到，存量库却永远拿不到。本函数按唯一 rule_code `INSERT OR IGNORE`
 * 把这批后补规则补进存量库，与新装库对齐。
 *
 * 防复活护栏：仅当库中仍存在针状焦包的首版信标规则（RULE-SAFETY-CALC-TEMP）时才补写——
 * 若用户已删除针状焦包或仅导入了其他工艺包，则不向其「复活」针状焦专属规则（与 onlyIfEmpty
 * 的设计意图一致）。规则数据从 BUILTIN_NEEDLE_COKE_PACK（单一事实来源）按 rule_code 过滤派生，
 * 避免与 industry-pack-service.ts 的定义漂移。
 */
const NEEDLE_COKE_BACKFILL_RULE_CODES = new Set([
  'RULE-SAFETY-DC102-PRESSURE',
  'RULE-SAFETY-DC103-PRESSURE',
  'RULE-LIMIT-DENSITY-20',
  'RULE-LIMIT-RECYCLE-RATIO',
  'RULE-RAWMAT-FCC-ASH',
  'RULE-LIMIT-GREEN-COKE-VOLATILE',
  'RULE-LIMIT-NEEDLE-COKE-SULFUR',
  // T-101 沉降罐 / V-101 压缩稳定补测点配套规则（丰实空节点）
  'RULE-LIMIT-T101-INTERFACE',
  'RULE-LIMIT-T101-SETTLE-TEMP',
  'RULE-SAFETY-V101-DISCHARGE',
  'RULE-LIMIT-V101-INTERSTAGE',
]);

export function backfillNeedleCokeConstraintRules(database: Database.Database): void {
  try {
    // 信标：首版 13 条中的安全规则仍在 → 针状焦包确在库，补写才合法
    const anchor = database.prepare(
      "SELECT 1 FROM constraint_rules WHERE rule_code = 'RULE-SAFETY-CALC-TEMP' LIMIT 1"
    ).get();
    if (!anchor) return;

    const rules = (BUILTIN_NEEDLE_COKE_PACK.payload.constraint_rules || [])
      .filter((r) => NEEDLE_COKE_BACKFILL_RULE_CODES.has(r.rule_code));
    if (!rules.length) return;

    const insert = database.prepare(`
      INSERT OR IGNORE INTO constraint_rules
        (rule_code, rule_name, rule_type, target_scope_type, target_scope_code,
         trigger_expression, lower_bound, upper_bound, priority_level, hit_action, rule_description, pack_id, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const r of rules) {
      insert.run(
        r.rule_code, r.rule_name, r.rule_type, r.target_scope_type, r.target_scope_code,
        r.trigger_expression, r.lower_bound ?? null, r.upper_bound ?? null,
        r.priority_level || 'medium', r.hit_action || 'warn', r.rule_description ?? null,
        BUILTIN_PACK_ID,
      );
    }
  } catch { /* 列缺失（极旧库）等异常静默，不阻断启动 */ }
}

// T-101 沉降罐 / V-101 压缩稳定「补测点」：让原本空节点也落实指标。
// importBuiltinNeedleCokePack 是 skip+onlyIfEmpty，seedDemoGraphTopology 图谱非空即整段跳过，
// 故 1.0.0 之后为这两个节点新增的字段/分级/极值/测点绑定不会进存量库。此处按 field_code/param_code
// 幂等补写（仅当针状焦包仍在库、对应节点仍存在时），让存量库与新装库一致。
const NEEDLE_COKE_ENRICH_FIELD_CODES = new Set([
  't101_interface_level', 't101_settling_temp', 'v101_discharge_press', 'v101_interstage_temp',
]);
// 新增字段→节点的测点绑定（pack 不含 node_metrics，故此映射在此维护）
const NEEDLE_COKE_ENRICH_METRICS: [string, string, number, number][] = [
  ['nc-t101', 't101_interface_level', 1, 1],
  ['nc-t101', 't101_settling_temp',   2, 1],
  ['nc-v101', 'v101_discharge_press', 1, 1],
  ['nc-v101', 'v101_interstage_temp', 2, 1],
];
export function backfillNeedleCokeNodeEnrichment(database: Database.Database): void {
  try {
    // 信标：针状焦包确在库（沿用约束规则 backfill 同款锚点）才补写
    const anchor = database.prepare(
      "SELECT 1 FROM constraint_rules WHERE rule_code = 'RULE-SAFETY-CALC-TEMP' LIMIT 1"
    ).get();
    if (!anchor) return;

    const payload = BUILTIN_NEEDLE_COKE_PACK.payload;
    // ① 字段字典
    const dictRows = (payload.field_dictionary || []).filter((f) => NEEDLE_COKE_ENRICH_FIELD_CODES.has(f.field_code));
    const dictIns = database.prepare(`INSERT OR IGNORE INTO field_dictionary
      (field_name, unit, data_type, field_category, standard_field_type, sensitivity_level, masking_required,
       safe_range_min, safe_range_max, constraint_type, description, pack_id, process_code, field_code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'needle_coke', ?)`);
    for (const f of dictRows) {
      dictIns.run(
        f.field_name, f.unit ?? null, 'number', f.field_category ?? null,
        f.standard_field_type ?? null, f.sensitivity_level || 'medium', 0,
        f.safe_range_min ?? null, f.safe_range_max ?? null, 'soft', f.description ?? null,
        BUILTIN_PACK_ID, f.field_code,
      );
    }
    // ② 字段分级（restore/send 由 classification 派生，与 importPack 同口径）
    const clsRows = (payload.field_classification || []).filter((c) => NEEDLE_COKE_ENRICH_FIELD_CODES.has(c.field_code));
    const clsIns = database.prepare(`INSERT OR IGNORE INTO field_classification
      (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, pack_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    for (const c of clsRows) {
      const [restore, send] = c.classification === 'A' ? [1, 1] : c.classification === 'C' ? [0, 0] : [0, 1];
      clsIns.run(c.field_code, c.field_category, c.classification, restore, send, c.notes ?? null, BUILTIN_PACK_ID);
    }
    // ③ 物理极值
    const limRows = (payload.industrial_limits || []).filter((il) => NEEDLE_COKE_ENRICH_FIELD_CODES.has(il.param_code));
    const limIns = database.prepare(`INSERT OR IGNORE INTO industrial_limits
      (param_code, param_name, min_value, max_value, unit, pack_id) VALUES (?, ?, ?, ?, ?, ?)`);
    for (const il of limRows) {
      limIns.run(il.param_code, il.param_name, il.min_value, il.max_value, il.unit ?? null, BUILTIN_PACK_ID);
    }
    // ④ 节点-测点绑定（仅当节点存在；INSERT OR IGNORE 幂等）
    const metricIns = database.prepare(`INSERT OR IGNORE INTO cp_graph_node_metrics
      (node_id, field_code, sort_order, is_external_send) VALUES (?, ?, ?, ?)`);
    for (const [nodeId, fieldCode, sort, ext] of NEEDLE_COKE_ENRICH_METRICS) {
      const nodeExists = database.prepare('SELECT 1 FROM cp_graph_nodes WHERE node_id = ?').get(nodeId);
      if (nodeExists) metricIns.run(nodeId, fieldCode, sort, ext);
    }
  } catch { /* 列缺失（极旧库）等异常静默，不阻断启动 */ }
}

function seedUniversalConstraintRules(database: Database.Database): void {
  const insert = database.prepare(`
    INSERT OR IGNORE INTO constraint_rules
      (rule_code, rule_name, rule_type, target_scope_type, target_scope_code,
       trigger_expression, lower_bound, upper_bound, priority_level, hit_action, rule_description, enabled)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);

  type GSeed = [string, string, string, string, number | null, number | null, string, string, string];
  // [rule_code, rule_name, rule_type, trigger_expression, lower_bound, upper_bound(=阈值), priority, hit_action, description]
  const seeds: GSeed[] = [
    ['GLOBAL-STEP-CHANGE', '单次调整幅度约束', 'forbidden_adjustment',
      '任一参数单次设定值调整幅度 > 其量程(安全区间跨度)的 20% 须经安全确认',
      null, 20, 'high', 'block',
      '通用安全网：建议值相对当前值的调整幅度超过该参数量程(safe_range 上下界之差)的 20% 时阻断，防止大阶跃引发工艺/设备风险。用占量程百分比判定，与具体参数无关。'],
    ['GLOBAL-SP-DEVIATION', '设定值-实际值偏差约束', 'deviation_control',
      '实际值偏离设定值 > 量程的 15% 提示控制回路异常',
      null, 15, 'medium', 'warn',
      '通用安全网：实际值与设定值之差超过该参数量程的 15% 时预警，提示控制回路可能异常。纯相对量，与具体参数无关。'],
    ['GLOBAL-SUSTAINED-VIOLATION', '持续越限升级约束', 'sustained_violation',
      '某参数在 T-2/T-1/T₀ 连续 3 个时间点均超出其安全区间 → 由预警升级为阻断',
      null, 3, 'high', 'block',
      '通用安全网：参数在最近连续 3 个时间点(T-2/T-1/T₀)都超出其自身 safe_range 时升级为阻断。结合时序与各字段自带区间，与具体参数无关。'],
    ['GLOBAL-MASS-BALANCE', '物料平衡闭合约束', 'mass_balance',
      '任一节点进出物料流量偏差 > ±5% 视为质量不守恒',
      null, 5, 'medium', 'warn',
      '通用安全网：按图谱边 flow_quantity 对每个节点核算进出物料流量，偏差超过 ±5% 时预警(质量守恒)。与具体介质无关。'],
    ['GLOBAL-PHYSICAL-SANITY', '物理合理性约束', 'physical_sanity',
      '百分比类指标须 0–100；浓度/密度/流量/绝对压力须非负',
      null, null, 'high', 'block',
      '通用安全网：按字段单位做物理合理性兜底——百分比(%)类指标必须落在 0–100，浓度/密度/流量/绝对压力类不得为负。与具体参数无关。'],
    ['GLOBAL-FLAMMABILITY-MARGIN', '燃爆裕度约束', 'flammability_margin',
      '可燃介质环境下氧含量接近其爆炸区间(LEL/UEL) 或落入区间时预警；可燃介质温度≥自燃点时预警',
      null, 20, 'high', 'warn',
      '平台安全网：按图谱边介质(medium)归一匹配燃爆属性库——若任务含氧含量类指标且其值落入该可燃介质 [LEL, UEL] 体积%区间或距边界 < 20%(可配)即预警；无氧含量数据时以"可燃介质 + 温度≥自燃点"兜底。按物质危险性自动生效，与具体装置无关。'],
    ['GLOBAL-ENERGY-BALANCE', '能量平衡闭合约束', 'energy_balance',
      '任一节点进出能量流偏差 > ±5% 视为能量不守恒',
      null, 5, 'medium', 'warn',
      '通用安全网：按图谱能量边(edge_type=energy 的 flow_quantity)对每个节点核算进出能量流，偏差超过 ±5% 时预警(能量守恒)，与物料平衡对称。能量流数据稀疏时静默跳过，与具体介质无关。'],
    ['GLOBAL-RATE-SPIKE', '变化率突变约束', 'rate_spike',
      '任一参数相邻时间点变化幅度 > 其量程的 30% 视为突变',
      null, 30, 'medium', 'warn',
      '通用安全网：复用时序导数，对每个参数计算相邻时间点(T₀ vs T-1)变化幅度占量程(safe_range 跨度)百分比，超过 30% 时预警，是 GLOBAL-STEP-CHANGE(建议侧)在真实运行数据侧的补充。时序不全时静默跳过，与具体参数无关。'],
  ];

  for (const s of seeds) {
    insert.run(s[0], s[1], s[2], 'global', '*', s[3], s[4], s[5], s[6], s[7], s[8]);
  }
}

// ── H2 审计哈希链：回填存量行 ───────────────────────────────────────────────
// 对 entry_hash IS NULL 的行（含全新库无任何行的情况）按 id 顺序建链；
// 已有 entry_hash 的行跳过（防止重复启动重算导致链断裂）。
// 创世锚 = SHA256('GENESIS_COGNI_G_AUDIT_CHAIN_V1')，任何安装实例共享同一常量。
export const AUDIT_CHAIN_GENESIS = crypto.createHash('sha256')
  .update('GENESIS_COGNI_G_AUDIT_CHAIN_V1')
  .digest('hex');

export function computeAuditEntryHash(
  prevHash: string,
  id: number,
  action_code: string,
  action_target_type: string,
  action_target_id: number,
  action_target_uuid: string | null,
  operator_name: string,
  detail_json: string | null,
  created_at: string,
): string {
  const canonical = [
    prevHash,
    String(id),
    action_code,
    action_target_type,
    String(action_target_id),
    action_target_uuid ?? '',
    operator_name,
    detail_json ?? '',
    created_at,
  ].join('|');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export interface AuditChainBackfillResult {
  filled: number;
  /** 拒绝回填的原因；未拒绝时为 null。`INTERLEAVED_FILLED_ROWS` = 未封链行夹在已封链行中间。 */
  refused: 'INTERLEAVED_FILLED_ROWS' | null;
  first_unfilled_id: number | null;
}

/**
 * V6.7 J65：回填未封链的审计行。
 *
 * ⚠ 旧实现有两处致命错，本机审计链就是被它们打断的（1236 条只校验通过 2 条）：
 *
 * ① **前驱取的是全局 `MAX(id)` 的已封链行**，而不是"第一条未填行**之前**的那条"。
 *    只要有一条未封链行被夹在中间（旁路写入留下的），下一次回填就会把它挂到
 *    **id 比它大得多的未来某行**的 entry_hash 上——链从此永久不可验，而且表面看起来
 *    prev_hash/entry_hash 都填好了，肉眼分辨不出。本机 id=3 的 prev 指向 `f3b63d51…`
 *    正是这么来的。
 * ② **不区分"尾段"与"夹层"**。补尾段是安全的（它之后没有任何行，不会使既有行失效）；
 *    补夹层则必然改写该行的 entry_hash，使**它后面所有行**的 prev_hash 全部对不上——
 *    那等于重写历史，与 `getArchiveVerificationReport` 立的规矩（绝不重写或伪造历史哈希）直接冲突。
 *
 * 新实现：只补**连续尾段**；发现夹层一律拒绝并如实返回原因，由 `verifyChain` 继续如实报断。
 * 存量已断的库不做"修复"——开发阶段出新包重装即自愈，抢救历史哈希只会制造假可信。
 */
export function backfillAuditChain(database: Database.Database): AuditChainBackfillResult {
  const firstUnfilled = (database.prepare(
    'SELECT MIN(id) AS id FROM audit_logs WHERE entry_hash IS NULL'
  ).get() as { id: number | null }).id;
  if (firstUnfilled == null) return { filled: 0, refused: null, first_unfilled_id: null };

  // 夹层检测：未填行之后还有已封链行 ⇒ 补它就得重写后面，拒绝。
  const filledAfter = (database.prepare(
    'SELECT COUNT(*) AS n FROM audit_logs WHERE entry_hash IS NOT NULL AND id > ?'
  ).get(firstUnfilled) as { n: number }).n;
  if (filledAfter > 0) {
    log.warn(`[DB] 审计链回填已拒绝：id=${firstUnfilled} 起的未封链行被夹在已封链行中间`
      + `（其后仍有 ${filledAfter} 条已封链行）。补它等于重写历史，链保持如实断裂。`);
    return { filled: 0, refused: 'INTERLEAVED_FILLED_ROWS', first_unfilled_id: firstUnfilled };
  }

  const rows = database.prepare(
    'SELECT id, action_code, action_target_type, action_target_id, action_target_uuid, operator_name, detail_json, created_at'
    + ' FROM audit_logs WHERE id >= ? ORDER BY id ASC'
  ).all(firstUnfilled) as Array<{
    id: number; action_code: string; action_target_type: string;
    action_target_id: number; action_target_uuid: string | null;
    operator_name: string; detail_json: string | null; created_at: string;
  }>;

  // 前驱只能是**第一条未填行之前**的最后一条已封链行；没有则从创世锚开始。
  const prevRow = database.prepare(
    'SELECT entry_hash FROM audit_logs WHERE entry_hash IS NOT NULL AND id < ? ORDER BY id DESC LIMIT 1'
  ).get(firstUnfilled) as { entry_hash: string } | undefined;
  let prevHash = prevRow?.entry_hash ?? latestAuditArchiveAnchor(database)?.archive_last_hash ?? AUDIT_CHAIN_GENESIS;

  const update = database.prepare(
    'UPDATE audit_logs SET prev_hash = ?, entry_hash = ? WHERE id = ?'
  );
  const backfill = database.transaction(() => {
    for (const row of rows) {
      const h = computeAuditEntryHash(
        prevHash, row.id, row.action_code, row.action_target_type,
        row.action_target_id, row.action_target_uuid,
        row.operator_name, row.detail_json, row.created_at,
      );
      update.run(prevHash, h, row.id);
      prevHash = h;
    }
  });
  backfill();
  return { filled: rows.length, refused: null, first_unfilled_id: firstUnfilled };
}

export interface ChainedAuditRowInput {
  action_code: string;
  action_target_type: string;
  action_target_id?: number;
  action_target_uuid?: string | null;
  operator_name: string;
  detail_json?: string | null;
  /** 省略取当前时刻；仅合成历史审计（seed-factory）会显式传。 */
  created_at?: string;
}

/**
 * V6.7 J65：**全仓库唯一**一处往 `audit_logs` 写行并维持哈希链的实现。
 *
 * 为什么必须唯一：修复前有四处绕过 `auditRepository.writeAuditLog` 直接 `INSERT INTO audit_logs`
 * （启动模式审计、演示种子阻断审计、归属回填审计、来源缺失阻断审计），它们不写链字段，
 * 留下 `entry_hash IS NULL` 的行；而 `writeAuditLog` 读到链尾是 NULL 时会
 * **静默回落创世锚**（`lastRow?.entry_hash ?? GENESIS`）⇒ 链当场分叉。
 * 本机 `PRODUCTION_DEMO_SEED_BLOCKED` 每次 PRODUCTION 启动写两条，于是断了几百次。
 *
 * 本函数把"读链尾 → 补安全尾段 → 计算 → 写回"收在一处，调用方只管给业务字段。
 * ⚠ 链尾补不动（夹层历史库）时**不装作正常**：落一条 warn 说明会再分叉一次，
 * 由 `verifyChain` 继续如实报断——不静默、也不 brick 业务。
 */
export function appendChainedAuditRow(
  database: Database.Database,
  input: ChainedAuditRowInput,
): { id: number; entry_hash: string; prev_hash: string } {
  const now = input.created_at || new Date().toISOString();
  const targetId = input.action_target_id ?? 0;
  const targetUuid = input.action_target_uuid ?? null;
  const detailJson = input.detail_json ?? null;
  const tailStmt = database.prepare('SELECT id, entry_hash FROM audit_logs ORDER BY id DESC LIMIT 1');

  const write = database.transaction(() => {
    let tail = tailStmt.get() as { id: number; entry_hash: string | null } | undefined;
    if (tail && tail.entry_hash === null) {
      // 尾段未封链（历史旁路写入留下的）：补尾段是安全的——它之后没有任何行。
      backfillAuditChain(database);
      tail = tailStmt.get() as { id: number; entry_hash: string | null } | undefined;
      if (tail && tail.entry_hash === null) {
        log.warn('[DB] 审计链尾仍未封链（夹层历史库），本次写入将从创世锚重新起链；'
          + '链已断裂的事实由 verifyChain 如实报出，此处不静默也不阻断业务。');
      }
    }
    const prevHash = tail?.entry_hash ?? latestAuditArchiveAnchor(database)?.archive_last_hash ?? AUDIT_CHAIN_GENESIS;
    const ins = database.prepare(`
      INSERT INTO audit_logs
        (action_code, action_target_type, action_target_id, action_target_uuid,
         operator_name, detail_json, created_at, prev_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(input.action_code, input.action_target_type, targetId, targetUuid,
      input.operator_name, detailJson, now, prevHash);
    const newId = Number(ins.lastInsertRowid);
    const entryHash = computeAuditEntryHash(
      prevHash, newId, input.action_code, input.action_target_type,
      targetId, targetUuid, input.operator_name, detailJson, now,
    );
    database.prepare('UPDATE audit_logs SET entry_hash = ? WHERE id = ?').run(entryHash, newId);
    return { id: newId, entry_hash: entryHash, prev_hash: prevHash };
  });
  return write();
}
export function latestAuditArchiveAnchor(database: Database.Database): { archive_last_id: number; archive_last_hash: string | null } | undefined {
  if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='audit_archive_anchors'").get()) return;
  return database.prepare('SELECT archive_last_id, archive_last_hash FROM audit_archive_anchors ORDER BY archive_last_id DESC LIMIT 1')
    .get() as { archive_last_id: number; archive_last_hash: string | null } | undefined;
}
