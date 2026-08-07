/**
 * 迁移 v46：V6.0 V45 合包：field_dictionary 9 列 + 血缘 3 表 + 质量 2 表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration, MigrationError } from './types';
import { makeLogger } from '../logger';

const log = makeLogger('Migration');

export const migration: VersionedMigration = {
  // V6.0 V45 合包（Wave 1 前置）：field_dictionary 9 列扩展 + 数据血缘 3 表 + 数据质量 2 表。
  // 规格源 = DB 改造清单 §4.1（字段字典扩展）/ §6（数据血缘）/ §7（数据质量）。纯新增，
  // 零对既有表数据破坏。historian_import_batches 是 legacy 基线已冻结的表
  // （db-migrations.ts:2655，对所有库先建），v46 跑时它必然存在，其 FK 无需担心。
  // production_batches 则要到 Wave 2 才建——协调裁定（2026-07-24）：SQLite 在
  // foreign_keys=ON 下，父表压根不存在时会拒绝子表任何 INSERT（即便被引用列传 NULL
  // 也不豁免），若原样保留该 FK 会导致 Wave 1 的 C1/H1 写不进 data_lineage_records /
  // data_quality_events，故 v46 暂不建 batch_id→production_batches 这两处 FK
  // （batch_id 列本身保留，降级为普通可空列）。
  // 欠账已于 v47（Wave 2 · F1）清偿：data_lineage_records.batch_id 由建表重建法补回真 FK；
  // data_quality_events.batch_id 经取舍改 app 层约束（H1 已把该列用作自由文本批次标识），
  // 理由与后续升级路径见 v47 包内 ⑥ 段注释。
  version: 46,
  label: 'V6.0 V45 合包：field_dictionary 9 列 + 血缘 3 表 + 质量 2 表',
  // DDL 放在 run 内（成例见 v44/v45）而非 statements：框架契约是「run 在 statements
  // **之后**执行」，若把 DDL 留在 statements，run 里的 fkBefore 实测于 DDL 之后 →
  // 前后 fk_check 断言恒真空转。
  statements: [],
  run: (db) => {
    const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;

    // ① field_dictionary 加 9 列（§4.1）
    // ALTER TABLE ADD COLUMN 无 IF NOT EXISTS 语法——存量库场景（如 SQ4/SA1 测试模式：
    // 先整链迁到 LATEST 再回退 user_version 但不回退 schema、重迁）会撞
    // "duplicate column name"，逐列查 table_info 后再加，成例见 v14 一带（rule_check_logs/audit_logs）。
    {
      const fdCols = new Set(
        (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).map(c => c.name)
      );
      const addCol = (name: string, ddl: string) => {
        if (!fdCols.has(name)) db.exec(`ALTER TABLE field_dictionary ADD COLUMN ${ddl}`);
      };
      addCol('variable_type', 'variable_type TEXT');
      addCol('variable_role', 'variable_role TEXT');
      addCol('is_manipulable', 'is_manipulable INTEGER NOT NULL DEFAULT 0');
      addCol('can_ml_input', 'can_ml_input INTEGER NOT NULL DEFAULT 1');
      addCol('can_econ_input', 'can_econ_input INTEGER NOT NULL DEFAULT 0');
      addCol('normal_range_min', 'normal_range_min REAL');
      addCol('normal_range_max', 'normal_range_max REAL');
      addCol('max_step_change', 'max_step_change REAL');
      addCol('metadata_version', 'metadata_version INTEGER NOT NULL DEFAULT 1');
    }

    // ② 数据血缘 3 表（§6）
    db.exec(`CREATE TABLE IF NOT EXISTS data_lineage_records (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      field_code TEXT,
      value_kind TEXT NOT NULL CHECK(value_kind IN ('OBSERVED','CALCULATED','PREDICTED','SIMULATED','RECOMMENDED','ASSUMED')),
      acquisition_source TEXT NOT NULL CHECK(acquisition_source IN ('FILE','MANUAL','INTERNAL')),
      verification_status TEXT NOT NULL CHECK(verification_status IN ('UNVERIFIED','VERIFIED','APPROVED')),
      quality_grade TEXT NOT NULL CHECK(quality_grade IN ('A','B','C','BLOCKED')),
      source_system TEXT,
      source_tag TEXT,
      source_record_id TEXT,
      source_file_sha256 TEXT,
      source_locator TEXT,
      import_batch_id INTEGER,
      source_declared_by TEXT,
      source_declared_at TEXT,
      verified_by TEXT,
      verified_at TEXT,
      verification_note TEXT,
      original_value_json TEXT,
      current_value_json TEXT,
      unit TEXT,
      timestamp TEXT,
      quality_code TEXT,
      batch_id TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code),
      FOREIGN KEY (import_batch_id) REFERENCES historian_import_batches(batch_id),
      CHECK (
        acquisition_source <> 'FILE'
        OR (source_system IS NOT NULL AND source_file_sha256 IS NOT NULL
            AND source_locator IS NOT NULL AND import_batch_id IS NOT NULL
            AND source_declared_by IS NOT NULL AND source_declared_at IS NOT NULL)
      ),
      CHECK (
        acquisition_source <> 'MANUAL'
        OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND verification_note IS NOT NULL)
      )
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_data_lineage_entity ON data_lineage_records(entity_type, entity_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_data_lineage_import_batch ON data_lineage_records(import_batch_id)`);

    db.exec(`CREATE TABLE IF NOT EXISTS data_transformations (
      id TEXT PRIMARY KEY,
      input_lineage_id TEXT NOT NULL,
      output_lineage_id TEXT NOT NULL,
      transformation_type TEXT NOT NULL,
      formula_id TEXT,
      parameters_json TEXT,
      performed_by TEXT,
      performed_at TEXT NOT NULL
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS data_usage_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lineage_id TEXT NOT NULL,
      consumer_type TEXT NOT NULL,
      consumer_id TEXT NOT NULL,
      purpose TEXT,
      created_at TEXT NOT NULL
    )`);

    // ③ 数据质量 2 表（§7）
    db.exec(`CREATE TABLE IF NOT EXISTS data_quality_assessments (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      batch_id TEXT,
      grade TEXT NOT NULL,
      completeness_score REAL,
      consistency_score REAL,
      range_score REAL,
      timing_score REAL,
      balance_score REAL,
      overall_score REAL,
      gate_status TEXT NOT NULL,
      rule_version TEXT,
      assessed_at TEXT NOT NULL,
      assessed_by TEXT
    )`);

    db.exec(`CREATE TABLE IF NOT EXISTS data_quality_events (
      id TEXT PRIMARY KEY,
      assessment_id TEXT,
      batch_id TEXT,
      field_code TEXT,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      message TEXT NOT NULL,
      raw_value_json TEXT,
      resolved INTEGER NOT NULL DEFAULT 0,
      resolved_by TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (assessment_id) REFERENCES data_quality_assessments(id),
      FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code)
    )`);

    const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
    if (fkAfter > fkBefore) {
      throw new MigrationError(`[v46] 建表后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
    }

    const expectedTables = [
      'data_lineage_records',
      'data_transformations',
      'data_usage_links',
      'data_quality_assessments',
      'data_quality_events',
    ];
    for (const tbl of expectedTables) {
      const ok = db.prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?"
      ).get(tbl);
      if (!ok) throw new MigrationError(`[v46] 表 ${tbl} 未建立`);
    }
    const cols = (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>)
      .map(c => c.name);
    if (!cols.includes('metadata_version')) {
      throw new MigrationError('[v46] field_dictionary.metadata_version 列未建立（9 列扩展未生效）');
    }
    log.info(`[v46] field_dictionary 9 列 + 血缘 3 表 + 质量 2 表就位（foreign_key_check=${fkAfter}）`);
  },
};
