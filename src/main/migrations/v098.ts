/**
 * 迁移 v98：V6.7 J53 · 给**中间产物值表**补来源与采样时刻两列。
 *
 * 为什么必须有：化验回录 `writeToTask` 依次试三张任务值表（原料 / 过程 / 产品），
 * 三张都有 `data_source` + `sampled_at`，写进去的值带着来源与采样时刻。
 * 但首客 FCC 的 11 个模型目标里，**油浆灰分与油浆密度落在中间产物层**
 * （`cp_graph_product_defs.PROD-FCC-SLURRY` 的 `product_type='intermediate'`，
 * 于是它的指标进的是 `task_stage_result_values.result_code`，不是产品表的 `field_code`）。
 *
 * 实测后果（2026-09-18，装机态 `AT-20260918-BC9482AD`）：
 * 产品值表只有 9 行，这两个目标一行都没有 ⇒ 化验值**无处可落** ⇒ 它们的预测台账
 * 永远回不上实绩 ⇒ M8 冻结门槛要求 11 个目标**每个**都有 ≥30 条已核验标签，
 * QUALIFIED 因此永远不亮。这不是"少两个字段"，是**证据链在两个目标上整条断开**。
 *
 * 只加两列、可空、不回填：存量行确实是在没有来源列的口径下落的表，留 NULL 是事实。
 * 列名与另外三张表一致（`data_source` / `sampled_at`），避免同一语义四张表三个名字。
 *
 * 老库缺表时整段跳过（不在此补建业务表）；列已存在则幂等跳过。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'task_stage_result_values';
const COLUMNS: Array<[string, string]> = [
  ['data_source', 'TEXT'],
  ['sampled_at', 'TEXT'],
];

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function columnExists(db: Database.Database, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some(row => row.name === column);
}

function addProvenanceColumns(db: Database.Database): void {
  if (tableExists(db, TABLE)) {
    for (const [name, type] of COLUMNS) {
      if (columnExists(db, TABLE, name)) continue;
      db.exec(`ALTER TABLE ${TABLE} ADD COLUMN ${name} ${type}`);
    }
  }
  verifyV98(db);
}

function verifyV98(db: Database.Database): void {
  // 表不存在是允许的（老库/裁剪库）；表在就必须两列都有——只有一列会让化验写入
  // 要么丢来源、要么丢采样时刻，而两者都是证据层必须留下的东西。
  //
  // ⚠ 这里**刻意不复用 COLUMNS**：校验若读的是驱动 ALTER 的同一张清单，
  //   从清单里删掉一列时校验也跟着少验一列 ⇒ 断言恒真，漏列永远查不出来。
  //   本迁移要保证的就是"这两列都在"，那就把这两列的名字写死在校验里。
  if (!tableExists(db, TABLE)) return;
  for (const name of ['data_source', 'sampled_at']) {
    if (!columnExists(db, TABLE, name)) {
      throw new MigrationError(`[v98] ${TABLE} 缺 ${name} 列：中间产物层的化验回录无处记来源，证据链在这一层断开`);
    }
  }
}

/**
 * 回滚脚本：把 v98 加的两列摘掉，供迁移可靠性钻（SM2 场景1/1b）造"待升级"存量库。
 *
 * ⚠ 两条 DROP COLUMN 都必须真的执行到：**只摘一列**会让 check 里另一列照样在，
 * 场景1 于是判成"已经是最新"，整个钻变成恒真。
 */
export const V98_REVERSE_SQL = `
  ALTER TABLE task_stage_result_values DROP COLUMN data_source;
  ALTER TABLE task_stage_result_values DROP COLUMN sampled_at;
`;

export const migration: VersionedMigration = {
  version: 98,
  label: 'V6.7 J53：中间产物值表补来源与采样时刻列（化验回录在这一层无处记来源，两个模型目标的证据链断开）',
  statements: [],
  run: addProvenanceColumns,
};
