/**
 * V6.5 R34：建议侧留存"提出时刻的权威当前值"。
 *
 * 背景（R30 续做实测撞上）：`recommendationActionService.build()` 生成动作包时会现查
 * 服务端权威当前值并校验 `action_direction` 与目标值的相对位置（见该文件
 * `DIRECTION_CONFLICT` 判据），但这次现查只发生在"生成动作包"这一步——建议刚被
 * 提出、专家还没做任何决策时，`action_direction` 是否与提出那一刻的当前值自洽，
 * 从未被校验过，也没有留痕。R27 只证到了单位与量程，没有证到方向。
 *
 * 本迁移只加三列，不做建表重建、不做 RENAME、不做 DROP COLUMN：
 *   - current_value_at_proposal：提出建议那一刻解析到的服务端权威当前值；
 *   - current_value_unit_at_proposal：该值的单位（随来源表一起取，不假定与
 *     recommendations.unit 相同——历史上正是两者被混用导致 R27 那批单位错误）；
 *   - current_value_source_table_at_proposal：值取自哪张任务事实表，供复算与审计。
 *
 * 存量 900 条建议留空（NULL）。本项目处于开发阶段、库里全是种子数据，不做回填、
 * 不做双写兼容过渡——旧建议的方向自洽性本来就复算不了，留空即是诚实状态，不能
 * 编一个假当前值填进去冒充"当时就留痕了"。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const NEW_COLUMNS: Array<{ column: string; ddl: string }> = [
  { column: 'current_value_at_proposal', ddl: 'current_value_at_proposal REAL' },
  { column: 'current_value_unit_at_proposal', ddl: 'current_value_unit_at_proposal TEXT' },
  { column: 'current_value_source_table_at_proposal', ddl: 'current_value_source_table_at_proposal TEXT' },
];

function tableExists(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function columns(db: Database.Database, table: string): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name));
}

function migrateV93RecommendationCurrentValue(db: Database.Database): void {
  // `recommendations` 由 fresh-DB 基线 schema（db-schema.ts）建立，不是后期迁移追加的
  // 表——早于 legacy 基线之后的所有版本化迁移都能安全引用它（v79 已是同一前提的先例）。
  if (!tableExists(db, 'recommendations')) {
    throw new MigrationError('[v93] 前置表 recommendations 缺失');
  }
  const existing = columns(db, 'recommendations');
  for (const { column, ddl } of NEW_COLUMNS) {
    if (!existing.has(column)) db.exec(`ALTER TABLE recommendations ADD COLUMN ${ddl}`);
  }

  const after = columns(db, 'recommendations');
  for (const { column } of NEW_COLUMNS) {
    if (!after.has(column)) throw new MigrationError(`[v93] recommendations.${column} 未落地`);
  }
}

/** 供 R34 专项验证 fresh / reverse / re-forward。 */
export function migrateV93ForTest(db: Database.Database): void {
  migrateV93RecommendationCurrentValue(db);
}

/**
 * 仅供迁移可靠性夹具使用：摘掉 v93 新增的三列，验证 v93 可重建。
 * 不是生产降级路径。
 */
export const V93_REVERSE_SQL = `
  ALTER TABLE recommendations DROP COLUMN current_value_source_table_at_proposal;
  ALTER TABLE recommendations DROP COLUMN current_value_unit_at_proposal;
  ALTER TABLE recommendations DROP COLUMN current_value_at_proposal;
`;

export const migration: VersionedMigration = {
  version: 93,
  label: 'V6.5 R34：建议侧留存提出时刻的权威当前值，供方向自洽校验与复算',
  statements: [],
  run: migrateV93RecommendationCurrentValue,
};
