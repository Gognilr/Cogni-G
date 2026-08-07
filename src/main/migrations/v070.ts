/**
 * 迁移 v70：V6.2 G2：工业字段语义 v1（不可变 semantic_id、量类/基准/角色/映射状态）与追加式语义修订表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

/**
 * v70：V6.2 G2 工业字段语义 v1。
 *
 * 设计要点：
 *   ① `semantic_id` 是**一次性分配、永不重算**的身份。刻意不由 `field_code` 派生——
 *      派生身份会在 field_code 重命名或加命名空间前缀时一起变，那就不是不可变身份了。
 *      存量行用 `randomblob(16)` 一次性分配，重迁时因已有值而不覆盖（幂等）。
 *   ② 兼容映射只做**无损**回填：`variable_role` → `decision_role` 按已存在的枚举逐值对应，
 *      `phase_hint` → `phase` 同理。不猜 `quantity_kind`/`canonical_unit`——猜错会让不该
 *      进衡算的字段进衡算，比留 UNKNOWN 危险得多，故一律留 UNKNOWN 由人显式声明。
 *   ③ `lag_minutes`（P0-D3 化验标签时滞）**不**自动回填到 `expected_lag_min/max_s`：
 *      前者是标签相对工艺数据的配对偏移，后者是物料停留时滞区间，语义不同。
 *   ④ `field_semantic_revisions` 是追加式历史；无 UPDATE/DELETE 路径由服务层保证。
 */
function migrateV70IndustrialSemantics(db: Database.Database): void {
  const cols = new Set(
    (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).map(c => c.name)
  );
  const addCol = (name: string, ddl: string): void => {
    if (!cols.has(name)) db.exec(`ALTER TABLE field_dictionary ADD COLUMN ${ddl}`);
  };
  addCol('semantic_id', 'semantic_id TEXT');
  addCol('quantity_kind', "quantity_kind TEXT NOT NULL DEFAULT 'UNKNOWN'");
  addCol('canonical_unit', 'canonical_unit TEXT');
  addCol('value_semantics', "value_semantics TEXT NOT NULL DEFAULT 'INSTANT'");
  addCol('instrument_role', "instrument_role TEXT NOT NULL DEFAULT 'NONE'");
  addCol('decision_role', "decision_role TEXT NOT NULL DEFAULT 'UNKNOWN'");
  addCol('medium', 'medium TEXT');
  addCol('phase', "phase TEXT NOT NULL DEFAULT 'UNKNOWN'");
  addCol('basis_mass_or_molar', 'basis_mass_or_molar TEXT');
  addCol('basis_dry_or_wet', 'basis_dry_or_wet TEXT');
  addCol('basis_actual_or_standard', 'basis_actual_or_standard TEXT');
  addCol('basis_ref_temperature_c', 'basis_ref_temperature_c REAL');
  addCol('basis_ref_pressure_kpa', 'basis_ref_pressure_kpa REAL');
  addCol('sampling_period_s', 'sampling_period_s INTEGER');
  addCol('expected_lag_min_s', 'expected_lag_min_s INTEGER');
  addCol('expected_lag_max_s', 'expected_lag_max_s INTEGER');
  addCol('control_relation', "control_relation TEXT NOT NULL DEFAULT 'NONE'");
  addCol('mapping_status', "mapping_status TEXT NOT NULL DEFAULT 'DRAFT'");
  addCol('mapping_confidence', 'mapping_confidence REAL NOT NULL DEFAULT 0');
  addCol('semantic_revision', 'semantic_revision INTEGER NOT NULL DEFAULT 1');
  addCol('source_profile_id', 'source_profile_id TEXT');
  addCol('source_tag', 'source_tag TEXT');
  addCol('asset_id', 'asset_id TEXT');

  // ① 一次性分配不可变身份（已有值的行不动，保证重迁幂等）
  db.exec("UPDATE field_dictionary SET semantic_id = lower(hex(randomblob(16))) WHERE semantic_id IS NULL");

  // ①-b 身份分配与不可变性由**触发器**保证，不靠调用点自觉。
  //     field_dictionary 现有四条写入路径（graph-repository.upsertField、database.ts 种子、
  //     collab-pack-service、industry-pack-service），逐个去改既侵入又必然漏掉未来新增的路径；
  //     而"不可变身份"一旦漏一次就不再是身份。故下沉到数据库层。
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_field_dict_assign_semantic_id
    AFTER INSERT ON field_dictionary
    WHEN NEW.semantic_id IS NULL
    BEGIN
      UPDATE field_dictionary SET semantic_id = lower(hex(randomblob(16)))
        WHERE field_code = NEW.field_code;
    END
  `);
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_field_dict_semantic_id_immutable
    BEFORE UPDATE OF semantic_id ON field_dictionary
    WHEN OLD.semantic_id IS NOT NULL AND NEW.semantic_id IS NOT OLD.semantic_id
    BEGIN
      SELECT RAISE(ABORT, 'semantic_id 不可变：字段语义身份一经分配不得改写');
    END
  `);

  // ② 无损兼容回填：仅对已有明确取值的旧列做逐值对应，其余留默认。
  //    ⚠ 源列必须先探再用。`variable_role` 与 `phase_hint` 都是后期追加列，
  //    **实测**在 `M4 clean-v1-to-current`（v1 fixture 整链升至 LATEST）的路径上，
  //    执行到本包时 `phase_hint` 并不存在，直接 UPDATE 会以
  //    `no such column: phase_hint` 整包回滚——即兼容映射反过来炸掉迁移本身。
  //    源列不存在时本就无可回填，跳过即可，不得让可选的回填变成必需的依赖。
  if (cols.has('variable_role')) {
    db.exec(`UPDATE field_dictionary SET decision_role = variable_role
               WHERE decision_role = 'UNKNOWN' AND variable_role IN ('MV','CV','QV','DV')`);
    db.exec(`UPDATE field_dictionary SET decision_role = 'DERIVED'
               WHERE decision_role = 'UNKNOWN' AND variable_role = 'DERIVED'`);
  }
  if (cols.has('phase_hint')) {
    db.exec(`UPDATE field_dictionary SET phase = 'LIQUID' WHERE phase = 'UNKNOWN' AND lower(phase_hint) = 'liquid'`);
    db.exec(`UPDATE field_dictionary SET phase = 'GAS'    WHERE phase = 'UNKNOWN' AND lower(phase_hint) IN ('vapor','gas')`);
  }

  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ux_field_dict_semantic_id ON field_dictionary(semantic_id) WHERE semantic_id IS NOT NULL');
  // 索引只建在本包自己新增的列上。`process_code` 同样是后期追加列，把它写进索引
  // 会让本包在缺该列的历史库上整包回滚（与上面 phase_hint 同型）。按工艺过滤走既有
  // 的 idx_field_process 即可，不必在此复合。
  db.exec('CREATE INDEX IF NOT EXISTS idx_field_dict_mapping_status ON field_dictionary(mapping_status)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_field_dict_source_scope ON field_dictionary(source_profile_id, source_tag)');

  // ③ 追加式语义修订历史。semantic_json 存整份 IndustrialFieldSemanticV1，
  //    semantic_sha256 供 G3 的失效传播按内容哈希定位受影响快照。
  db.exec(`
    CREATE TABLE IF NOT EXISTS field_semantic_revisions (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      semantic_id     TEXT NOT NULL,
      field_code      TEXT NOT NULL,
      revision        INTEGER NOT NULL CHECK(revision>=1),
      semantic_json   TEXT NOT NULL CHECK(json_valid(semantic_json) AND json_type(semantic_json)='object'),
      semantic_sha256 TEXT NOT NULL CHECK(length(semantic_sha256)=64),
      change_reason   TEXT NOT NULL,
      changed_by      TEXT NOT NULL,
      changed_at      TEXT NOT NULL,
      UNIQUE(semantic_id, revision),
      FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code)
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_field_semantic_revisions_field ON field_semantic_revisions(field_code, revision DESC)');

  verifyV70IndustrialSemantics(db);
}

function verifyV70IndustrialSemantics(db: Database.Database): void {
  const context = '[v70]';
  const cols = new Set(
    (db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).map(c => c.name)
  );
  for (const c of [
    'semantic_id', 'quantity_kind', 'canonical_unit', 'value_semantics', 'instrument_role', 'decision_role',
    'medium', 'phase', 'basis_mass_or_molar', 'basis_dry_or_wet', 'basis_actual_or_standard',
    'basis_ref_temperature_c', 'basis_ref_pressure_kpa', 'sampling_period_s', 'expected_lag_min_s',
    'expected_lag_max_s', 'control_relation', 'mapping_status', 'mapping_confidence', 'semantic_revision',
    'source_profile_id', 'source_tag', 'asset_id',
  ]) {
    if (!cols.has(c)) throw new MigrationError(`${context} field_dictionary 缺列 ${c}`);
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='field_semantic_revisions'").get()) {
    throw new MigrationError(`${context} 语义修订表缺失`);
  }
  for (const trigger of ['trg_field_dict_assign_semantic_id', 'trg_field_dict_semantic_id_immutable']) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) {
      throw new MigrationError(`${context} 身份触发器缺失：${trigger}`);
    }
  }
  // 不变式 1：每个字段都必须有不可变身份，且身份全局唯一。
  const noIdentity = db.prepare('SELECT COUNT(*) AS n FROM field_dictionary WHERE semantic_id IS NULL').get() as { n: number };
  if (noIdentity.n > 0) throw new MigrationError(`${context} 存在 ${noIdentity.n} 个字段未分配 semantic_id`);
  const dupIdentity = db.prepare(`SELECT COUNT(*) AS n FROM (
    SELECT semantic_id FROM field_dictionary GROUP BY semantic_id HAVING COUNT(*) > 1)`).get() as { n: number };
  if (dupIdentity.n > 0) throw new MigrationError(`${context} 存在 ${dupIdentity.n} 个重复 semantic_id`);
  // 不变式 2：枚举列不得出现规范外取值（回填错误会在此 loud 失败，不静默带病运行）。
  const badEnum = db.prepare(`SELECT COUNT(*) AS n FROM field_dictionary WHERE
       quantity_kind NOT IN ('TEMPERATURE','PRESSURE','MASS_FLOW','MOLAR_FLOW','VOLUME_FLOW','MASS','VOLUME','LEVEL','COMPOSITION','DENSITY','VISCOSITY','ENERGY','POWER','DURATION','RATIO','COUNT','CURRENCY','DIMENSIONLESS','UNKNOWN')
    OR value_semantics NOT IN ('INSTANT','RATE','TOTAL','LAB_RESULT','STATE','SETPOINT')
    OR instrument_role NOT IN ('PV','SP','OP','MODE','NONE')
    OR decision_role   NOT IN ('MV','CV','QV','DV','STATE','DERIVED','UNKNOWN')
    OR phase           NOT IN ('GAS','LIQUID','SOLID','MULTIPHASE','UNKNOWN')
    OR mapping_status  NOT IN ('DRAFT','APPROVED','AMBIGUOUS','REVOKED')
    OR control_relation NOT IN ('CASCADE_PRIMARY','CASCADE_SECONDARY','RATIO','FEEDFORWARD','SPLIT_RANGE','OVERRIDE','NONE')`).get() as { n: number };
  if (badEnum.n > 0) throw new MigrationError(`${context} 存在 ${badEnum.n} 行语义枚举取值越界`);
  // 不变式 3：声明为标准状态却缺参比温压 → 该字段进衡算必然算错，迁移期就拦。
  const badStandard = db.prepare(`SELECT COUNT(*) AS n FROM field_dictionary
     WHERE basis_actual_or_standard = 'STANDARD'
       AND (basis_ref_temperature_c IS NULL OR basis_ref_pressure_kpa IS NULL)`).get() as { n: number };
  if (badStandard.n > 0) throw new MigrationError(`${context} 存在 ${badStandard.n} 行声明标准状态但缺参比温压`);
  // 不变式 4：置信度必须是 0~1 的有限数。
  const badConfidence = db.prepare(`SELECT COUNT(*) AS n FROM field_dictionary
     WHERE mapping_confidence < 0 OR mapping_confidence > 1 OR semantic_revision < 1`).get() as { n: number };
  if (badConfidence.n > 0) throw new MigrationError(`${context} 存在 ${badConfidence.n} 行映射置信度或修订号越界`);
}

/**
 * 供 TC62-SEM-027 直接在最小结构库上执行 v70 的测试入口。
 *
 * 存在理由：v70 的自足性（不依赖 `variable_role`/`phase_hint`/`process_code` 等可选旧列）
 * 是本包踩过的真实坑，必须由专项用例直接断言，而不是等主回归的整链演练间接暴露。
 * 不用于生产路径——生产迁移一律走 `finalizeMigrationBaseline`。
 */
export function migrateV70ForTest(db: Database.Database): void {
  migrateV70IndustrialSemantics(db);
}

/** v70 反向：先摘触发器与索引再摘列（两者都引用 semantic_id 列），最后摘修订表。 */
export const V70_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_field_dict_assign_semantic_id;
  DROP TRIGGER IF EXISTS trg_field_dict_semantic_id_immutable;
  DROP INDEX IF EXISTS ux_field_dict_semantic_id;
  DROP INDEX IF EXISTS idx_field_dict_mapping_status;
  DROP INDEX IF EXISTS idx_field_dict_source_scope;
  DROP INDEX IF EXISTS idx_field_semantic_revisions_field;
  DROP TABLE IF EXISTS field_semantic_revisions;
  ALTER TABLE field_dictionary DROP COLUMN semantic_id;
  ALTER TABLE field_dictionary DROP COLUMN quantity_kind;
  ALTER TABLE field_dictionary DROP COLUMN canonical_unit;
  ALTER TABLE field_dictionary DROP COLUMN value_semantics;
  ALTER TABLE field_dictionary DROP COLUMN instrument_role;
  ALTER TABLE field_dictionary DROP COLUMN decision_role;
  ALTER TABLE field_dictionary DROP COLUMN medium;
  ALTER TABLE field_dictionary DROP COLUMN phase;
  ALTER TABLE field_dictionary DROP COLUMN basis_mass_or_molar;
  ALTER TABLE field_dictionary DROP COLUMN basis_dry_or_wet;
  ALTER TABLE field_dictionary DROP COLUMN basis_actual_or_standard;
  ALTER TABLE field_dictionary DROP COLUMN basis_ref_temperature_c;
  ALTER TABLE field_dictionary DROP COLUMN basis_ref_pressure_kpa;
  ALTER TABLE field_dictionary DROP COLUMN sampling_period_s;
  ALTER TABLE field_dictionary DROP COLUMN expected_lag_min_s;
  ALTER TABLE field_dictionary DROP COLUMN expected_lag_max_s;
  ALTER TABLE field_dictionary DROP COLUMN control_relation;
  ALTER TABLE field_dictionary DROP COLUMN mapping_status;
  ALTER TABLE field_dictionary DROP COLUMN mapping_confidence;
  ALTER TABLE field_dictionary DROP COLUMN semantic_revision;
  ALTER TABLE field_dictionary DROP COLUMN source_profile_id;
  ALTER TABLE field_dictionary DROP COLUMN source_tag;
  ALTER TABLE field_dictionary DROP COLUMN asset_id;
`;

export const migration: VersionedMigration = {
  version: 70,
  label: 'V6.2 G2：工业字段语义 v1（不可变 semantic_id、量类/基准/角色/映射状态）与追加式语义修订表',
  statements: [],
  run: migrateV70IndustrialSemantics,
};
