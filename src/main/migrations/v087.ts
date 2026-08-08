/**
 * 迁移 v87：V6.4 D2 —— `expression_rules` 补 `source` 列。
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出。登记项由 `./registry.ts` 汇总，本模块不自行注册。
 *
 * 背景：D2 给表达式约束补了演示种子，需要一个来源标记把"随包发的示例"与"用户自己写的规则"
 * 区分开——否则用户想清空示例时只能靠名字猜，而清错了就是删掉自己的拦截规则。
 * `v019` 建表时没有这一列，此后任何迁移也没补过。
 *
 * 种子侧已按"探测式写入"实现（列不存在就不打标记，照常插入其余字段），所以这支迁移
 * 只是把标记能力打开，不需要回头改种子代码，也不会让老库在补列前后表现不一致到出错。
 *
 * 语义：`source` 为空/NULL = 用户自建；`'demo_seed'` = 随演示种子下发；
 * 行业包导入的条目由 `industry-pack-service` 自行决定取值。不加 CHECK——
 * 来源取值会随行业包机制演进，过早钉死会让下一次扩展被迫再开一支迁移。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const CONTEXT = '[v87]';

function migrateV87ExpressionRuleSource(db: Database.Database): void {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='expression_rules'").get();
  if (!table) return;   // 老库升级链里该表由 v19 建出；更早的 fixture 还没有它，纯加列包无事可做

  const columns = new Set((db.prepare("SELECT name FROM pragma_table_info('expression_rules')")
    .all() as Array<{ name: string }>).map(c => c.name));
  if (columns.has('source')) return;   // 幂等

  db.exec('ALTER TABLE expression_rules ADD COLUMN source TEXT');

  const after = new Set((db.prepare("SELECT name FROM pragma_table_info('expression_rules')")
    .all() as Array<{ name: string }>).map(c => c.name));
  if (!after.has('source')) throw new MigrationError(`${CONTEXT} expression_rules.source 补列失败`);
  // 反向保障：别把该表原有的列弄丢了（加列包写错表名时最容易出现的静默后果）。
  for (const kept of ['id', 'name', 'expr_json']) {
    if (columns.has(kept) && !after.has(kept)) {
      throw new MigrationError(`${CONTEXT} expression_rules 原有列 ${kept} 在补列后消失`);
    }
  }
}

export const migration: VersionedMigration = {
  version: 87,
  label: 'V6.4 D2：expression_rules 补 source 列（区分演示种子与用户自建规则）',
  statements: [],
  run: migrateV87ExpressionRuleSource,
};

/** 测试专用：直接在给定库上执行本迁移体。 */
export function migrateV87ForTest(db: Database.Database): void {
  migrateV87ExpressionRuleSource(db);
}

export const V87_REVERSE_SQL: string[] = ['ALTER TABLE expression_rules DROP COLUMN source'];
