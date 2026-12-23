/**
 * 数据库迁移**运行器**。
 *
 * 迁移内容本身已按版本拆到 `src/main/migrations/vNNN.ts`（O-7 后续整改）：本文件此前是
 * 8600 行的单文件，既是登记表又是全部 DDL 又是运行器，任何可维护性度量都只能对它按总量
 * 冻结，而按总量冻结一个追加式登记表就等于冻结此后所有迁移。
 *
 * 拆分后的职责边界：
 *   - `migrations/vNNN.ts`   一个版本一个模块，含该版本的 DDL、条件逻辑、校验器与反向 SQL；
 *   - `migrations/registry.ts` 唯一汇总入口，加载时断言版本连续递增；
 *   - `migrations/types.ts`   跨版本共享的类型与 MigrationError；
 *   - `migrations/helpers.ts` 被两个及以上版本用到的结构校验助手；
 *   - 本文件                     版本推进、失败回滚、迁移后校验与基线收尾。
 *
 * 公开 API 保持不变：既有的 `migrateVNNForTest` / `VNN_REVERSE_SQL` 等符号继续从这里导出，
 * 调用方（测试、运维脚本）无需改动 import 路径。
 */
import Database from 'better-sqlite3';
import { makeLogger } from './logger';
import { VersionedMigration, LEGACY_BASELINE_VERSION, MigrationError } from './migrations/types';
import { VERSIONED_MIGRATIONS } from './migrations/registry';
import { verifyV118ExperienceScope } from './migrations/v118';
import { verifyV119CompactHistorian } from './migrations/v119';
import { verifyV121CompletionEvidence } from './migrations/v121';
import { verifyV123MappingChange } from './migrations/v123';
import { verifyV125EvidenceDefinitionGate } from './migrations/v125';
export { V125_REVERSE_SQL } from './migrations/v125';
import { verifyV126ActualCapture } from './migrations/v126';
export { V126_REVERSE_SQL } from './migrations/v126';
import { verifyV127EvidenceDefinitions } from './migrations/v127';
export { V127_REVERSE_SQL } from './migrations/v127';
import { verifyV128LabEvidence } from './migrations/v128';
export { V128_REVERSE_SQL } from './migrations/v128';
import { verifyV129TaskReference } from './migrations/v129';
export { V129_REVERSE_SQL } from './migrations/v129';
import { verifyV130LabSnapshots } from './migrations/v130';
export { V130_REVERSE_SQL } from './migrations/v130';
import { verifyV131MorrisRuns } from './migrations/v131';
export { V131_REVERSE_SQL } from './migrations/v131';
import { verifyV132SmartDropTables } from './migrations/v132';
export { V132_REVERSE_SQL } from './migrations/v132';
import { verifyV124MlTrainingConfigs } from './migrations/v124';
export { V123_REVERSE_SQL,installMappingChangeProposals,verifyV123MappingChange } from './migrations/v123';
import { verifyV122AnalysisEnrichments } from './migrations/v122';
import { runLegacyBaseline, seedLegacyTemplateData, isLegacySchemaDatabase } from './migrations/legacy-baseline';
import { verifyV53Schema } from './migrations/v053';
import { verifyV54Schema } from './migrations/v054';
import { verifyBatchEconomicResultSchema } from './migrations/v055';
import { verifyConfigChangeOwnershipSchema } from './migrations/v056';
import { verifyV59SourceProfiles } from './migrations/v059';
import { verifyV75MeasurementSemantics } from './migrations/v075';
import { verifyV76SteadyAlignment } from './migrations/v076';
import { verifyV77DecisionProof } from './migrations/v077';
import { PENDING_UNIQUE_INDEX_SETTING } from './migrations/settings';

const log = makeLogger('Migration');

export { MigrationError } from './migrations/types';
export {
  V43_RETIRE_TABLES,
  collectRetiredNonCoreRows,
  dumpRetiredNonCoreRows,
  purgeRetiredNonCoreRows,
} from './migrations/retired-noncore';

// 各版本对外可见的测试入口与反向 SQL——拆分前它们是同文件里的 export，
// 这里逐条再导出以保证调用方的 import 路径不变。
export { V58_REVERSE_SQL } from './migrations/v058';
export { V59_REVERSE_SQL } from './migrations/v059';
export { V60_REVERSE_SQL } from './migrations/v060';
export { V61_REVERSE_SQL } from './migrations/v061';
export { V62_REVERSE_SQL } from './migrations/v062';
export { V63_REVERSE_SQL } from './migrations/v063';
export { V64_REVERSE_SQL } from './migrations/v064';
export { V65_REVERSE_SQL } from './migrations/v065';
export { V66_REVERSE_SQL } from './migrations/v066';
export { V67_REVERSE_SQL } from './migrations/v067';
export { V68_REVERSE_SQL } from './migrations/v068';
export { V69_REVERSE_SQL } from './migrations/v069';
export { migrateV70ForTest, V70_REVERSE_SQL } from './migrations/v070';
export { migrateV71ForTest, V71_REVERSE_SQL } from './migrations/v071';
export { migrateV72ForTest, V72_REVERSE_SQL } from './migrations/v072';
export { migrateV73ForTest, V73_REVERSE_SQL } from './migrations/v073';
export { migrateV74ForTest, V74_REVERSE_SQL } from './migrations/v074';
export { migrateV75ForTest, V75_REVERSE_SQL } from './migrations/v075';
export { migrateV76ForTest, V76_REVERSE_SQL } from './migrations/v076';
export { migrateV77ForTest, V77_REVERSE_SQL } from './migrations/v077';
export { migrateV78ForTest, V78_REVERSE_SQL } from './migrations/v078';
export { migrateV79ForTest, V79_REVERSE_SQL } from './migrations/v079';
export { migrateV80ForTest } from './migrations/v080';
export { migrateV81ForTest, V81_REVERSE_SQL } from './migrations/v081';
export { migrateV82ForTest, V82_REVERSE_SQL } from './migrations/v082';
export { migrateV83ForTest, V83_REVERSE_SQL } from './migrations/v083';
export { migrateV84ForTest, V84_REVERSE_SQL } from './migrations/v084';
export { migrateV85ForTest, V85_REVERSE_SQL } from './migrations/v085';
export { migrateV86ForTest, V86_REVERSE_SQL, NODE_UNIQUE_INDEX_NAME, NODE_UNIQUE_NULL_SENTINEL } from './migrations/v086';
export { migrateV87ForTest, V87_REVERSE_SQL } from './migrations/v087';
export { migrateV88ForTest, V88_REVERSE_SQL, FIELD_SEMANTIC_ENUM_TRIGGERS } from './migrations/v088';
export { migrateV89ForTest, V89_REVERSE_SQL, SCALEUP_FIELD_MAPPING_TABLE } from './migrations/v089';
export { migrateV90ForTest, V90_REVERSE_SQL } from './migrations/v090';
export { V91_REVERSE_SQL } from './migrations/v091';
export { V92_REVERSE_SQL } from './migrations/v092';
export { migrateV93ForTest, V93_REVERSE_SQL } from './migrations/v093';
export { migrateV94ForTest, V94_REVERSE_SQL } from './migrations/v094';
export { migrateV95ForTest, V95_REVERSE_SQL } from './migrations/v095';
export { V96_REVERSE_SQL } from './migrations/v096';
export { V97_REVERSE_SQL } from './migrations/v097';
export { V98_REVERSE_SQL } from './migrations/v098';
export { V99_REVERSE_SQL } from './migrations/v099';
export { migrateV100ForTest, V100_REVERSE_SQL } from './migrations/v100';
export { migrateV101ForTest, V101_REVERSE_SQL } from './migrations/v101';
export { migrateV102ForTest, V102_REVERSE_SQL } from './migrations/v102';
export { migrateV103ForTest, V103_REVERSE_SQL } from './migrations/v103';
export { migrateV104ForTest, V104_REVERSE_SQL } from './migrations/v104';
export { migrateV105ForTest, V105_REVERSE_SQL } from './migrations/v105';
export { migrateV106ForTest, V106_REVERSE_SQL } from './migrations/v106';
export { migrateV107ForTest, V107_REVERSE_SQL } from './migrations/v107';
export { migrateV108ForTest, V108_REVERSE_SQL } from './migrations/v108';
export { migrateV109ForTest, V109_REVERSE_SQL } from './migrations/v109';
export { migrateV110ForTest, V110_REVERSE_SQL } from './migrations/v110';
export { migrateV111ForTest, V111_REVERSE_SQL } from './migrations/v111';
export { migrateV112ForTest, V112_REVERSE_SQL } from './migrations/v112';
export { migrateV113ForTest, V113_REVERSE_SQL } from './migrations/v113';
export { migrateV114ForTest, V114_REVERSE_SQL } from './migrations/v114';
export { migrateV115ForTest, V115_REVERSE_SQL } from './migrations/v115';
export { migrateV116ForTest, V116_REVERSE_SQL } from './migrations/v116';
export { migrateV117ObservationContributions as migrateV117ForTest, reverseV117ForTest } from './migrations/v117';
export { migrateV119CompactHistorian as migrateV119ForTest, verifyV119CompactHistorian, reverseV119ForTest } from './migrations/v119';
export { migrateV118ExperienceScope as migrateV118ForTest, verifyV118ExperienceScope, reverseV118ForTest } from './migrations/v118';

/**
 * 注册表最新版本（= 全新库建成 / 存量库升级完成后应达到的 user_version）。
 * 供升级前快照（M2）判断「是否有待迁移包」与迁移后版本终检（M3）复用。
 */
export const LATEST_MIGRATION_VERSION: number =
  VERSIONED_MIGRATIONS.length > 0
    ? VERSIONED_MIGRATIONS[VERSIONED_MIGRATIONS.length - 1].version
    : LEGACY_BASELINE_VERSION;

/**
 * dry-run 预览（审计 D-1 最小实现）：给定当前 user_version，返回将要应用的迁移包（**不执行**）。
 * 升级前快照与后续 M4 演练脚本复用，避免「要知道会跑哪些包只能真跑一遍」。
 */
export function getMigrationPlan(currentVersion: number): Array<{ version: number; label: string }> {
  return VERSIONED_MIGRATIONS
    .filter(m => m.version > currentVersion)
    .map(m => ({ version: m.version, label: m.label }));
}

/**
 * 迁移后哨兵表（存在性检查）：核心表 + 各波次代表性迁移表，缺一即视为结构漂移。
 * ⚠ 不含 idx_node_metrics_field 唯一索引——它在存量脏库上会被 v3 优雅降级跳过（合法），不能当硬指标。
 */
const POST_MIGRATION_SENTINEL_TABLES = [
  'analysis_tasks', 'recommendations', 'field_classification', 'app_settings', 'audit_logs',
  'cp_graph_nodes', 'cp_graph_node_metrics', 'decision_snapshots',
  'model_champion_decisions',
  // V6.0 Q4（v43 退役）：moc_requests / doe_campaigns / experiment_records 三张哨兵随退役删表一并摘除
  // （删了表却仍列为必备表会令 verifyPostMigration 硬停）。
  'workflow_action_logs', 'decision_run_manifests', // v23：工作流/复现底座
  'whatif_runs',
  'model_training_runs', // v42：训练解耦通用训练证据表
  'system_runtime_profiles', // v44：运行模式档案（PRODUCTION 证据门的开关所在）
  'batch_economic_results', 'recommendation_effectiveness', 'causal_attribution_reports',
];

// 已知历史兼容面：早期 decision_snapshots 未强制任务父行，现装机可能留有孤儿。
// 只有这里显式列出的旧表可降级为告警；V6 正式事实表及其余表一律 fail-closed。
const NON_BLOCKING_LEGACY_FK_TABLES = new Set(['decision_snapshots']);

/**
 * Q-238：v78 为缺表旧库补出的周期表没有外键，foreign_key_check 无法看见孤儿；
 * v120 的 IF NOT EXISTS 也不能纠正同名错列索引。只读核验，不猜测节点、不清数据。
 */
function verifyCycleStorage(db: Database.Database, version: number): void {
  const cycleTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='operation_cycles' COLLATE NOCASE").get();
  if (!cycleTable) {
    if (version < 120) return; // 旧库仍走原有 v78 补表 / v120 失败回滚路径
    throw new MigrationError('[Q238_CYCLE_TABLE] 缺少 operation_cycles 表，请复核升级前备份。');
  }

  const index = db.prepare("SELECT * FROM pragma_index_list('operation_cycles') WHERE name='idx_op_cycles_node' COLLATE NOCASE")
    .get() as { unique: number; partial: number } | undefined;
  const keys = db.prepare("PRAGMA index_info(idx_op_cycles_node)").all() as { name: string | null }[];
  if ((index || keys.length || version >= 120) &&
      (!index || index.unique || index.partial || keys.length !== 2 ||
       keys[0].name?.toLowerCase() !== 'node_id' || keys[1].name?.toLowerCase() !== 'started_at')) {
    throw new MigrationError('[Q238_CYCLE_INDEX] 周期索引 idx_op_cycles_node 缺失或结构异常，应为普通索引 (node_id, started_at)，请复核升级前备份。');
  }

  // 当前版本的标准外键已有下方 foreign_key_check 兜底，不重复扫描整张周期表。
  if (version === LATEST_MIGRATION_VERSION) {
    const refs = db.pragma('foreign_key_list(operation_cycles)') as { table: string; from: string; to: string }[];
    if (refs.length === 1 && refs[0].table === 'cp_graph_nodes' &&
        refs[0].from === 'node_id' && refs[0].to === 'node_id') return;
  }

  // 空表无孤儿，最早的空库仍可由后续迁移补齐结构。
  if (!db.prepare('SELECT 1 FROM operation_cycles LIMIT 1').get()) return;
  let orphan: unknown;
  try {
    orphan = db.prepare(`SELECT 1 FROM operation_cycles c
      WHERE NOT EXISTS (SELECT 1 FROM cp_graph_nodes n WHERE n.node_id = c.node_id)
      LIMIT 1`).get();
  } catch (error) {
    throw new MigrationError('[Q238_CYCLE_PARENT] 无法核验周期与设备节点的关联，请核对原库结构。', error);
  }
  if (orphan) {
    throw new MigrationError('[Q238_CYCLE_ORPHAN] 存在找不到设备节点的运行周期，已中止启动。请核对原库与升级前备份，不会自动删除或改绑。');
  }
}

/**
 * M3 迁移后校验（审计 V-1/V-2/V-3）：所有迁移应用完毕后运行。
 * - **版本终检**：user_version 应 == LATEST（< 视为迁移未完成→硬停；> 视为降级→仅告警不阻断）。
 * - **哨兵表存在性**（总是跑，廉价）：缺失 → 硬停。
 * - **结构完整性**：V6 最新事实表结构与 `foreign_key_check` 每次启动都校验；
 *   `integrity_check` 仅在本次确有迁移应用时运行。
 * - 外键孤儿默认硬停；仅 `NON_BLOCKING_LEGACY_FK_TABLES` 中具名历史表可告警放行。
 * 任何硬停都抛 `MigrationError`，复用 M2 的 `initDatabase` 硬停链路（不落 fallback 空库、原库不动）。
 */
export function verifyPostMigration(database: Database.Database, appliedAny: boolean): void {
  const version = database.pragma('user_version', { simple: true }) as number;
  if (version < LATEST_MIGRATION_VERSION) {
    throw new MigrationError(
      `[DB Migration Verify] 迁移未达最新版本：库在 v${version}，应为 v${LATEST_MIGRATION_VERSION}（迁移可能中断）`
    );
  }
  if (version > LATEST_MIGRATION_VERSION) {
    throw new MigrationError(
      `[DB Migration Verify] 库版本 v${version} 高于本程序已知最新 v${LATEST_MIGRATION_VERSION}`
      + `——当前程序过旧，已阻断写入以保护未知结构。`
    );
  }

  const missing = POST_MIGRATION_SENTINEL_TABLES.filter(tbl =>
    !database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tbl)
  );
  if (missing.length > 0) {
    throw new MigrationError(
      `[DB Migration Verify] 迁移后关键表缺失（结构漂移）：${missing.join('、')}`
    );
  }

  const fieldIndexes = database.prepare('PRAGMA index_list(cp_graph_node_metrics)').all() as Array<{
    name: string; unique: number;
  }>;
  const uniqueFieldIndex = fieldIndexes.some(
    row => row.name === 'idx_node_metrics_field' && Number(row.unique) === 1
  );
  const pendingUnique = database.prepare(
    'SELECT setting_value FROM app_settings WHERE setting_key = ?'
  ).get(PENDING_UNIQUE_INDEX_SETTING) as { setting_value: string } | undefined;
  if (!uniqueFieldIndex || pendingUnique?.setting_value) {
    throw new MigrationError(
      `[DB Migration Verify] field_code 全局唯一 DB 约束未成立`
      + (pendingUnique?.setting_value ? `（历史重复：${pendingUnique.setting_value}）` : '')
    );
  }

  verifyV53Schema(database);
  verifyV54Schema(database);
  verifyBatchEconomicResultSchema(database, '[DB Migration Verify]');
  verifyConfigChangeOwnershipSchema(database, '[DB Migration Verify]');
  verifyV59SourceProfiles(database);
  verifyV75MeasurementSemantics(database);
  verifyV76SteadyAlignment(database);
  verifyV77DecisionProof(database);
  verifyV118ExperienceScope(database);
  verifyV119CompactHistorian(database);
  verifyCycleStorage(database, version);
  verifyV121CompletionEvidence(database);
  verifyV122AnalysisEnrichments(database);
  verifyV123MappingChange(database);
  verifyV124MlTrainingConfigs(database);
  verifyV125EvidenceDefinitionGate(database);
  verifyV126ActualCapture(database);
  try {
    verifyV127EvidenceDefinitions(database);
    verifyV128LabEvidence(database);
    verifyV129TaskReference(database);
    verifyV130LabSnapshots(database);
    verifyV131MorrisRuns(database);
    verifyV132SmartDropTables(database);
  } catch (error) {
    throw new MigrationError('[DB Migration Verify] ' + (error as Error).message, error);
  }

  if (appliedAny) {
    const integrity = database.pragma('integrity_check', { simple: true }) as unknown as string;
    if (integrity !== 'ok') {
      throw new MigrationError(
        `[DB Migration Verify] 迁移后 integrity_check 未通过：${String(integrity).slice(0, 200)}`
      );
    }
  }

  try {
    const fk = database.pragma('foreign_key_check') as Array<{ table?: string; rowid?: number }>;
    const blocking = fk.filter(row => !row.table || !NON_BLOCKING_LEGACY_FK_TABLES.has(row.table));
    const tolerated = fk.filter(row => !!row.table && NON_BLOCKING_LEGACY_FK_TABLES.has(row.table));
    if (blocking.length > 0) {
      const details = blocking.slice(0, 12)
        .map(row => `${row.table ?? '<unknown>'}#${row.rowid ?? '?'}`).join('、');
      throw new MigrationError(
        `[DB Migration Verify] foreign_key_check 命中 ${blocking.length} 处非豁免孤儿：${details}`
      );
    }
    if (tolerated.length > 0) {
      const tables = Array.from(new Set(tolerated.map(v => v.table))).join('、');
      log.warn(
        `[DB Migration Verify] foreign_key_check 命中 ${tolerated.length} 处具名历史豁免孤儿（表：${tables}），`
        + `已按兼容白名单放行；建议后续数据清理。`
      );
    }
  } catch (e) {
    if (e instanceof MigrationError) throw e;
    throw new MigrationError(
      `[DB Migration Verify] foreign_key_check 执行失败：${(e as Error).message}`,
      e
    );
  }
}

/**
 * 基线第一遍（createAllTables 的第一步，主 schema CREATE 之前）：
 * 存量库在此补列/改造旧表。此时不 stamp——部分列只存在于基线数组的 ALTER 中
 * （主 CREATE 块没有），全新库须等主 CREATE 建完表后由第二遍
 * finalizeMigrationBaseline 补齐这些列，两遍都过了才 stamp v1。
 */
export function migrateOldTables(database: Database.Database): void {
  // 「是不是 v1 之前的老库」必须在任何建表之前判（migrateOldTables 是 createAllTables 的第一步），
  // 且只能按老 schema 的哨兵表正向识别——用"表数 > 0"反推会把**在 stamp v1 之前被打断的现代库**
  // 判成老库，对早已 DROP 的表执行 ALTER 后硬停，库永远不会自愈（2026-09-09 现场事故）。
  const isLegacyDb = isLegacySchemaDatabase(database);
  const tableCount = (database.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'"
  ).get() as { n: number }).n;

  const currentVersion = database.pragma('user_version', { simple: true }) as number;

  // 先在模板种子、核心建表和版本推进之前识别旧库异常。
  if (currentVersion >= LEGACY_BASELINE_VERSION && currentVersion <= LATEST_MIGRATION_VERSION) {
    verifyCycleStorage(database, currentVersion);
  }

  if (currentVersion < LEGACY_BASELINE_VERSION) {
    // 自愈路径要留痕：否则"上次起不来、这次自己好了"在日志里无迹可循。
    if (!isLegacyDb && tableCount > 0) {
      log.warn(
        `[DB Migration] 库已有 ${tableCount} 张表但 user_version=${currentVersion}（未 stamp v${LEGACY_BASELINE_VERSION}）`
        + '，且不含任何 v1 之前的老 schema 哨兵表 → 判定为**首次建库被中断的现代库**，'
        + '按全新库补齐 schema 并重新 stamp（缺表视为预期，不作为非幂等错误）。'
      );
    }
    database.transaction(() => {
      runLegacyBaseline(database, !isLegacyDb);
    })();
  }

  // 模板种子保持"每次启动、空表才插"语义（不随版本 stamp 跳过）
  seedLegacyTemplateData(database);
}

/**
 * 基线第二遍 + stamp + 版本化迁移（主 schema CREATE 之后调用）：
 * 补齐"目标表刚由主 CREATE 建出"的 ALTER 类语句（此遍 no such table 一律静默——
 * 缺表即真不在 schema 中，第一遍已对存量库告警过），随后 stamp v1；
 * v2+ 的 VERSIONED_MIGRATIONS 在完整 schema 上逐包执行。
 */
export function finalizeMigrationBaseline(database: Database.Database): void {
  let currentVersion = database.pragma('user_version', { simple: true }) as number;
  let appliedAny = false;

  if (currentVersion < LEGACY_BASELINE_VERSION) {
    try {
      database.transaction(() => {
        runLegacyBaseline(database, true);
        database.pragma(`user_version = ${LEGACY_BASELINE_VERSION}`);
      })();
    } catch (e) {
      // 基线 stamp 失败同样属迁移失败：包成 MigrationError，让启动层硬停、保留原库（R-1）。
      throw new MigrationError(
        `[DB Migration] legacy 基线 stamp v${LEGACY_BASELINE_VERSION} 失败，已回滚：${(e as Error).message}`,
        e
      );
    }
    currentVersion = LEGACY_BASELINE_VERSION;
    appliedAny = true;
  }

  for (const m of VERSIONED_MIGRATIONS) {
    if (m.version <= currentVersion) continue;
    if (m.version !== currentVersion + 1) {
      throw new MigrationError(
        `[DB Migration] 迁移版本不连续：库在 v${currentVersion}，下一包却是 v${m.version}（${m.label}）`
      );
    }
    // 每包独立事务：失败整包回滚、user_version 不前进。
    // R-1：任何失败都包成 MigrationError 上抛，阻止半迁移库继续运行、并让 initDatabase 硬停（不落 fallback 空库）。
    try {
      database.transaction(() => {
        for (const sql of m.statements) database.exec(sql);
        if (m.run) m.run(database);
        database.pragma(`user_version = ${m.version}`);
      })();
    } catch (e) {
      throw new MigrationError(
        `[DB Migration] 应用 v${m.version}（${m.label}）失败，已回滚该包、user_version 仍为 v${currentVersion}：${(e as Error).message}`,
        e
      );
    }
    currentVersion = m.version;
    appliedAny = true;
    log.info(`[DB Migration] 已应用 v${m.version}：${m.label}`);
  }

  // M3：迁移后校验（版本终检 + 哨兵表 + 结构完整性）。失败抛 MigrationError → initDatabase 硬停。
  verifyPostMigration(database, appliedAny);
}
