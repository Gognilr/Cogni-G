/**
 * 迁移 v90：V6.4 Q1-A/B/C′ —— `scaleup_runs` 补跨装置口径披露列。
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出。登记项由 `./registry.ts` 汇总，本模块不自行注册。
 *
 * 背景：`runScaleup` 全程在 `from` 级 field_code 空间内计算，`to` 级工艺只提供规模基准。
 * 跨装置绑定时既不报错、结果也看着正常——**静默误导**。Q1-A 要求把"未做字段映射 /
 * `to` 级未参与计算"如实标注并**纳入结果内容哈希**，Q1-B 要求同时给出两级字段口径，
 * Q1-C′ 要求给出落在 `to` 级边界外的可实现性判定。这三样都是**每次推演的结果的一部分**，
 * 因此存成 `scaleup_runs` 的一等列，而不是塞进 `run_snapshot_json` 里让人去翻。
 *
 * 两列的分工：
 *   · `cross_scope_json` —— 披露正文（作用域、映射口径逐字段、可实现性判定）；
 *   · `cross_scope_hash` —— 该正文的语义哈希引用（`semanticHashRef`）。**分列存放是有意的**：
 *     摘要与正文同处一个 JSON 字符串时，改正文的人顺手改摘要不需要多写一行代码；
 *     分列之后"改了正文却没改摘要"会被校验直接抓住，这正是完成门 ① 的反例。
 *
 * 历史行不回填：开发阶段库内全是种子数据，且给历史 run 补一个"事后算出来的披露"就是
 * 伪造当时的结论。两列为空即表示"该次推演在本能力落地之前执行"，读方须如实显示。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const CONTEXT = '[v90]';

function migrateV90ScaleupCrossScope(db: Database.Database): void {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scaleup_runs'").get();
  if (!table) return;   // 该表由 legacy-baseline 建出；更早的 fixture 还没有它，纯加列包无事可做

  const columns = new Set((db.prepare("SELECT name FROM pragma_table_info('scaleup_runs')")
    .all() as Array<{ name: string }>).map(c => c.name));
  if (!columns.has('cross_scope_json')) db.exec('ALTER TABLE scaleup_runs ADD COLUMN cross_scope_json TEXT');
  if (!columns.has('cross_scope_hash')) db.exec('ALTER TABLE scaleup_runs ADD COLUMN cross_scope_hash TEXT');

  const after = new Set((db.prepare("SELECT name FROM pragma_table_info('scaleup_runs')")
    .all() as Array<{ name: string }>).map(c => c.name));
  for (const needed of ['cross_scope_json', 'cross_scope_hash']) {
    if (!after.has(needed)) throw new MigrationError(`${CONTEXT} scaleup_runs.${needed} 补列失败`);
  }
  // 反向保障：加列包写错表名时最容易出现的静默后果是把别的表改了而本表原列不见了。
  for (const kept of ['id', 'project_id', 'predict_json', 'run_snapshot_json']) {
    if (columns.has(kept) && !after.has(kept)) {
      throw new MigrationError(`${CONTEXT} scaleup_runs 原有列 ${kept} 在补列后消失`);
    }
  }
}

export const migration: VersionedMigration = {
  version: 90,
  label: 'V6.4 Q1：scaleup_runs 补跨装置口径披露列（正文与内容哈希分列存放）',
  statements: [],
  run: migrateV90ScaleupCrossScope,
};

/** 测试专用：直接在给定库上执行本迁移体。 */
export function migrateV90ForTest(db: Database.Database): void {
  migrateV90ScaleupCrossScope(db);
}

export const V90_REVERSE_SQL: string[] = [
  'ALTER TABLE scaleup_runs DROP COLUMN cross_scope_hash',
  'ALTER TABLE scaleup_runs DROP COLUMN cross_scope_json',
];
