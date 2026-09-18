/**
 * 迁移 v97：V6.7 J49 · 给原料 / 产品 / 中间产物三张任务值表补**窗口标准差列**。
 *
 * 为什么必须有这一列：`winfeat.v2` 契约里每个窗统计字段都是一对
 * （`{field}` = 窗内均值、`{field}__std` = 窗内标准差），训练样本按这对列装配。
 * 而窗统计落任务的唯一路径 `fillTaskFromWindowStats` 只有**过程值表**
 * （`task_process_metric_values.fluctuation_value`）能放 std；
 * 原料（source 节点）、产品（sink 节点）、中间产物（sample 节点）三条落表分支
 * **表里根本没有可放的列**，于是这些字段的 `__std` 在预测侧永远缺席。
 *
 * 真机实测（2026-09-18，首客 FCC）：由已确认批次建的任务，模型 47 个特征列里
 * `input_coverage = 27/47`，缺的 20 列中 18 列正是这三层的 `__std`
 * （另 2 列是中间产物层的均值，因为运行时特征提取压根没读这一层）。
 * 后果不是"少两列"：`KEY_FEATURES_MISSING` + `FEATURE_ALIGNMENT_DEGRADED`
 * 会让自适应不确定性直接 ABSTAIN ⇒ **生产任务永远拿不到模型预测**。
 *
 * 本迁移只加列，不动任何既有数据：
 *  · 三张表各加一列 `fluctuation_value REAL`（可空）。存量行留 NULL 是**事实**——
 *    它们确实是在没有 std 的口径下落的表，不回填、不编造。
 *  · 列名与过程值表保持一致（`fluctuation_value`），避免同一语义在四张表里三个名字。
 *
 * 老库缺表时整段跳过（不在此补建业务表）；列已存在则幂等跳过。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

/** 三张要补列的任务值表；过程值表 v47 起就有该列，不在此列。 */
const TARGET_TABLES = [
  'task_raw_material_metric_values',
  'task_product_result_values',
  'task_stage_result_values',
] as const;

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function columnExists(db: Database.Database, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some(row => row.name === column);
}

function addWindowStdColumns(db: Database.Database): void {
  for (const table of TARGET_TABLES) {
    if (!tableExists(db, table)) continue;
    if (columnExists(db, table, 'fluctuation_value')) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN fluctuation_value REAL`);
  }
  verifyV97(db);
}

function verifyV97(db: Database.Database): void {
  for (const table of TARGET_TABLES) {
    // 表不存在是允许的（老库/裁剪库）；表在就必须有列，否则 J49 的落表分支会静默丢 std。
    if (!tableExists(db, table)) continue;
    if (!columnExists(db, table, 'fluctuation_value')) {
      throw new MigrationError(`[v97] ${table} 缺 fluctuation_value 列：窗口标准差无处可放，模型特征将恒缺一半`);
    }
  }
}

/**
 * 回滚脚本：把 v97 加的三列摘掉，供迁移可靠性钻（SM2 场景1/1b）造"待升级"存量库。
 *
 * ⚠ 三条 DROP COLUMN 都必须真的执行到：**只摘一列**会让 check 里另外两张表照样有列，
 * 场景1 于是判成"已经是最新"，整个钻变成恒真。
 * 老库可能三张表都不在，DROP 会抛——钻本身在 v47 之后的基线上跑，三表必在，
 * 这里不加 IF EXISTS（SQLite 也不支持），出错就该 loud fail。
 */
export const V97_REVERSE_SQL = `
  ALTER TABLE task_raw_material_metric_values DROP COLUMN fluctuation_value;
  ALTER TABLE task_product_result_values DROP COLUMN fluctuation_value;
  ALTER TABLE task_stage_result_values DROP COLUMN fluctuation_value;
`;

export const migration: VersionedMigration = {
  version: 97,
  label: 'V6.7 J49：原料/产品/中间产物三张任务值表补窗口标准差列（winfeat.v2 的 __std 无处可放）',
  statements: [],
  run: addWindowStdColumns,
};
