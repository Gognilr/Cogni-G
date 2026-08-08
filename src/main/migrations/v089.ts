/**
 * 迁移 v89：V6.4 Q1-B —— 放大推演的级别间字段映射表。
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出。登记项由 `./registry.ts` 汇总，本模块不自行注册。
 *
 * 背景：`field_code` 全局唯一 + 跨工艺撞码命名空间化，导致两个装置的"同一参数"必然是两个
 * 不同的 `field_code`。而 `runScaleup` 全程在 `from` 级的 field_code 空间内计算，`to` 级工艺
 * 完全不参与——跨装置绑定时**不报错、结果看着正常、`to` 级压根没参与计算**。要让 `to` 级
 * 口径能被表达出来，先得有一张显式的映射表。
 *
 * ⚠ 本表的核心纪律是**禁止静默自动绑定**：
 *   · `SUGGESTED` = 系统按 `field_dictionary` 的量类/基准/角色算出来的**建议**，
 *     它只是候选，**绝不参与任何计算**；
 *   · `CONFIRMED` = 人看过并确认，只有它才允许进入推演口径换算；
 *   · `REJECTED` = 人看过并否掉，用于抑制下次重复建议（否掉的建议再冒出来是骚扰）。
 * 把建议直接当映射用，就等于系统替用户断言"这两个装置的这两个参数是同一个量"——
 * 而这正是本项要根治的那种"不报错但语义不对"。
 *
 * `UNIQUE(from_process_code, to_process_code, from_field_code)`：同一对级别下，
 * 一个 `from` 字段最多映到一个 `to` 字段。多对一是允许的（多个 from 映到同一 to），
 * 一对多不允许——那会让"这个值该换算成哪个"没有唯一答案。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const CONTEXT = '[v89]';
export const SCALEUP_FIELD_MAPPING_TABLE = 'scaleup_field_mappings';

function migrateV89ScaleupFieldMappings(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${SCALEUP_FIELD_MAPPING_TABLE} (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    from_process_code    TEXT NOT NULL,
    to_process_code      TEXT NOT NULL,
    from_field_code      TEXT NOT NULL,
    to_field_code        TEXT NOT NULL,
    mapping_status       TEXT NOT NULL DEFAULT 'SUGGESTED'
                           CHECK (mapping_status IN ('SUGGESTED','CONFIRMED','REJECTED')),
    suggested_by         TEXT NOT NULL DEFAULT 'semantic_auto'
                           CHECK (suggested_by IN ('semantic_auto','manual')),
    suggestion_reason    TEXT,
    quantity_kind        TEXT,
    unit_conversion_note TEXT,
    confirmed_by_user_id INTEGER,
    confirmed_by_name    TEXT,
    confirmed_at         TEXT,
    created_at           TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at           TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(from_process_code, to_process_code, from_field_code),
    CHECK (from_process_code <> to_process_code),
    CHECK (mapping_status <> 'CONFIRMED'
           OR (confirmed_by_user_id IS NOT NULL AND confirmed_at IS NOT NULL))
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_scaleup_field_map_levels
    ON ${SCALEUP_FIELD_MAPPING_TABLE}(from_process_code, to_process_code, mapping_status)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_scaleup_field_map_to_field
    ON ${SCALEUP_FIELD_MAPPING_TABLE}(to_field_code)`);

  const created = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?")
    .get(SCALEUP_FIELD_MAPPING_TABLE) as { sql: string } | undefined;
  if (!created) throw new MigrationError(`${CONTEXT} ${SCALEUP_FIELD_MAPPING_TABLE} 建立失败`);
  // 反向保障：确认态必须带确认人和确认时刻。没有这条，"人工确认"可以被一条
  // `UPDATE … SET mapping_status='CONFIRMED'` 伪造出来，禁止静默自动绑定的纪律就落空了。
  if (!/mapping_status <> 'CONFIRMED'/.test(created.sql)) {
    throw new MigrationError(`${CONTEXT} 确认态必须带确认人/确认时刻的约束缺失`);
  }
}

export const migration: VersionedMigration = {
  version: 89,
  label: 'V6.4 Q1-B：放大推演级别间字段映射表（建议与确认分离，禁止静默自动绑定）',
  statements: [],
  run: migrateV89ScaleupFieldMappings,
};

/** 测试专用：直接在给定库上执行本迁移体。 */
export function migrateV89ForTest(db: Database.Database): void {
  migrateV89ScaleupFieldMappings(db);
}

export const V89_REVERSE_SQL: string[] = [
  'DROP INDEX IF EXISTS idx_scaleup_field_map_to_field',
  'DROP INDEX IF EXISTS idx_scaleup_field_map_levels',
  `DROP TABLE IF EXISTS ${SCALEUP_FIELD_MAPPING_TABLE}`,
];
