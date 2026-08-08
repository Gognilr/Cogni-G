/**
 * 迁移 v88：V6.4 D3 —— 字段语义枚举的**运行时**强制。
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出。登记项由 `./registry.ts` 汇总，本模块不自行注册。
 *
 * 缺陷是 D3 的门抓出来的：v70 建了语义身份层，但那些枚举**只在迁移后的不变式检查里被验证**，
 * `field_dictionary` 的 DDL 上没有任何 CHECK。于是运行时随便一条 UPDATE 就能把
 * `quantity_kind` 写成 `'TEMPRATURE'`，当场无声成功，直到**下一次启动跑迁移校验**才 loud
 * 失败——那时用户已经带着脏语义跑了不知道多久，而且失败点离成因十万八千里。
 *
 * 为什么用触发器而不是 CHECK：SQLite 不支持 `ALTER TABLE ADD CONSTRAINT`，加 CHECK 只能
 * 建表重建。`field_dictionary` 是被十几张表引用的核心字典表，重建要承担外键连带、
 * `ALTER … RENAME` 触发的整库 schema 重解析（v85 刚在这上面栽过）等一堆风险，
 * 而收益与触发器等价——**两者都让越界值写不进去**。这里选风险小的那个。
 *
 * 枚举取值与 v70 的不变式检查同源；此处不重新发明一套，改哪边都必须两边一起改，
 * 故在下方注释里显式点名 v070，避免日后单边漂移。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const CONTEXT = '[v88]';

/** 与 `v070.ts` 的迁移后不变式检查同源。改这里必须同步改 v070，否则两处判据会漂移。 */
const ENUMS: Record<string, readonly string[]> = {
  quantity_kind: ['TEMPERATURE', 'PRESSURE', 'MASS_FLOW', 'MOLAR_FLOW', 'VOLUME_FLOW', 'MASS', 'VOLUME',
    'LEVEL', 'COMPOSITION', 'DENSITY', 'VISCOSITY', 'ENERGY', 'POWER', 'DURATION',
    'RATIO', 'COUNT', 'CURRENCY', 'DIMENSIONLESS', 'UNKNOWN'],
  value_semantics: ['INSTANT', 'RATE', 'TOTAL', 'LAB_RESULT', 'STATE', 'SETPOINT'],
  instrument_role: ['PV', 'SP', 'OP', 'MODE', 'NONE'],
  decision_role: ['MV', 'CV', 'QV', 'DV', 'STATE', 'DERIVED', 'UNKNOWN'],
  phase: ['GAS', 'LIQUID', 'SOLID', 'MULTIPHASE', 'UNKNOWN'],
  mapping_status: ['DRAFT', 'APPROVED', 'AMBIGUOUS', 'REVOKED'],
};

export const FIELD_SEMANTIC_ENUM_TRIGGERS = [
  'trg_field_dictionary_semantic_enum_insert',
  'trg_field_dictionary_semantic_enum_update',
];

function quoted(values: readonly string[]): string {
  return values.map(v => `'${v}'`).join(',');
}

function migrateV88FieldSemanticEnumGuard(db: Database.Database): void {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='field_dictionary'").get();
  if (!table) return;
  const columns = new Set((db.prepare("SELECT name FROM pragma_table_info('field_dictionary')")
    .all() as Array<{ name: string }>).map(c => c.name));
  // 语义层尚未就位（老库还没迁到 v70）时无事可做——守一个不存在的列没有意义。
  const guarded = Object.keys(ENUMS).filter(col => columns.has(col));
  if (guarded.length === 0) return;

  // NULL 一律放行：这些列本就允许"尚未标注"，把 NULL 也拦下会让任何新增字段都插不进来。
  const condition = guarded
    .map(col => `(NEW.${col} IS NOT NULL AND NEW.${col} NOT IN (${quoted(ENUMS[col])}))`)
    .join(' OR ');
  const message = `字段语义枚举取值越界（允许值见迁移 v88 / v70）`;

  for (const trigger of FIELD_SEMANTIC_ENUM_TRIGGERS) db.exec(`DROP TRIGGER IF EXISTS ${trigger}`);
  db.exec(`CREATE TRIGGER ${FIELD_SEMANTIC_ENUM_TRIGGERS[0]}
    BEFORE INSERT ON field_dictionary
    WHEN ${condition}
    BEGIN SELECT RAISE(ABORT, '${message}'); END`);
  db.exec(`CREATE TRIGGER ${FIELD_SEMANTIC_ENUM_TRIGGERS[1]}
    BEFORE UPDATE ON field_dictionary
    WHEN ${condition}
    BEGIN SELECT RAISE(ABORT, '${message}'); END`);

  for (const trigger of FIELD_SEMANTIC_ENUM_TRIGGERS) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) {
      throw new MigrationError(`${CONTEXT} 语义枚举守卫触发器 ${trigger} 建立失败`);
    }
  }
}

export const migration: VersionedMigration = {
  version: 88,
  label: 'V6.4 D3：field_dictionary 语义枚举运行时守卫（越界值写不进去，不再等到下次迁移才发现）',
  statements: [],
  run: migrateV88FieldSemanticEnumGuard,
};

/** 测试专用：直接在给定库上执行本迁移体。 */
export function migrateV88ForTest(db: Database.Database): void {
  migrateV88FieldSemanticEnumGuard(db);
}

export const V88_REVERSE_SQL: string[] = FIELD_SEMANTIC_ENUM_TRIGGERS.map(t => `DROP TRIGGER IF EXISTS ${t}`);
