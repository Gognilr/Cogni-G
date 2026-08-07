/**
 * 迁移 v75：V6.2 I3：测点安装/量程/标定状态与来源权威/替代顺序
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireIndex } from './helpers';

/**
 * v75 · V6.2 I3 测点语义与计量状态。
 *
 * 继续沿用 G2 的 field_dictionary / field_semantic_revisions 作为测点静态事实，
 * 沿用 V6.1 B6 的 source_profile_mappings 作为来源策略事实：authority_rank 越小
 * 越权威，substitution_order=0 表示主来源，正数表示已批准替代。所有存量值均以
 * UNKNOWN/空值或保守默认进入，迁移不猜安装位置、量程、标定有效期和来源优先级。
 */
function migrateV75MeasurementSemantics(db: Database.Database): void {
  const tableExists = (table: string): boolean => !!db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?"
  ).get(table);
  const columns = (table: string): Set<string> => new Set(
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name)
  );
  const addColumn = (table: string, known: Set<string>, name: string, ddl: string): void => {
    if (!known.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    known.add(name);
  };

  if (!tableExists('field_dictionary')) throw new MigrationError('[v75] field_dictionary 缺失');
  const fieldColumns = columns('field_dictionary');
  addColumn('field_dictionary', fieldColumns, 'installation_position', 'installation_position TEXT');
  addColumn('field_dictionary', fieldColumns, 'instrument_range_min', 'instrument_range_min REAL');
  addColumn('field_dictionary', fieldColumns, 'instrument_range_max', 'instrument_range_max REAL');
  addColumn('field_dictionary', fieldColumns, 'calibration_valid_from', 'calibration_valid_from TEXT');
  addColumn('field_dictionary', fieldColumns, 'calibration_valid_until', 'calibration_valid_until TEXT');
  addColumn('field_dictionary', fieldColumns, 'measurement_status', "measurement_status TEXT NOT NULL DEFAULT 'UNKNOWN'");
  db.exec('CREATE INDEX IF NOT EXISTS idx_field_dict_measurement_status ON field_dictionary(measurement_status)');

  if (!tableExists('source_profile_mappings')) throw new MigrationError('[v75] source_profile_mappings 缺失');
  const mappingColumns = columns('source_profile_mappings');
  addColumn('source_profile_mappings', mappingColumns, 'authority_rank', 'authority_rank INTEGER NOT NULL DEFAULT 1000');
  addColumn('source_profile_mappings', mappingColumns, 'substitution_order', 'substitution_order INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_source_mappings_measurement_priority
    ON source_profile_mappings(process_code, field_code, substitution_order, authority_rank, mapping_revision DESC)`);

  verifyV75MeasurementSemantics(db);
}

export function verifyV75MeasurementSemantics(db: Database.Database): void {
  const context = '[v75]';
  const fieldColumns = new Set(
    (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).map(row => row.name)
  );
  for (const column of [
    'installation_position', 'instrument_range_min', 'instrument_range_max',
    'calibration_valid_from', 'calibration_valid_until', 'measurement_status',
  ]) {
    if (!fieldColumns.has(column)) throw new MigrationError(`${context} field_dictionary 缺列 ${column}`);
  }
  const mappingColumns = new Set(
    (db.prepare('PRAGMA table_info(source_profile_mappings)').all() as Array<{ name: string }>).map(row => row.name)
  );
  for (const column of ['authority_rank', 'substitution_order']) {
    if (!mappingColumns.has(column)) throw new MigrationError(`${context} source_profile_mappings 缺列 ${column}`);
  }
  requireIndex(db, context, 'field_dictionary', 'idx_field_dict_measurement_status');
  requireIndex(db, context, 'source_profile_mappings', 'idx_source_mappings_measurement_priority');
  const invalidStatus = db.prepare(`SELECT COUNT(*) AS n FROM field_dictionary
    WHERE measurement_status NOT IN ('ACTIVE','MAINTENANCE','OUT_OF_SERVICE','UNKNOWN')`).get() as { n: number };
  if (invalidStatus.n > 0) throw new MigrationError(`${context} measurement_status 取值越界`);
  const invalidPolicy = db.prepare(`SELECT COUNT(*) AS n FROM source_profile_mappings
    WHERE authority_rank < 0 OR substitution_order < 0`).get() as { n: number };
  if (invalidPolicy.n > 0) throw new MigrationError(`${context} 来源权威/替代顺序不得为负数`);
}

/** 供 I3 专项直接验证最小结构、自足迁移与反向重迁。 */
export function migrateV75ForTest(db: Database.Database): void {
  migrateV75MeasurementSemantics(db);
}

export const V75_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_source_mappings_measurement_priority;
  DROP INDEX IF EXISTS idx_field_dict_measurement_status;
  ALTER TABLE source_profile_mappings DROP COLUMN substitution_order;
  ALTER TABLE source_profile_mappings DROP COLUMN authority_rank;
  ALTER TABLE field_dictionary DROP COLUMN measurement_status;
  ALTER TABLE field_dictionary DROP COLUMN calibration_valid_until;
  ALTER TABLE field_dictionary DROP COLUMN calibration_valid_from;
  ALTER TABLE field_dictionary DROP COLUMN instrument_range_max;
  ALTER TABLE field_dictionary DROP COLUMN instrument_range_min;
  ALTER TABLE field_dictionary DROP COLUMN installation_position;
`;

export const migration: VersionedMigration = {
  version: 75,
  label: 'V6.2 I3：测点安装/量程/标定状态与来源权威/替代顺序',
  statements: [],
  run: migrateV75MeasurementSemantics,
};
