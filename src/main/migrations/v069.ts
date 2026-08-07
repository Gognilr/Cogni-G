/**
 * 迁移 v69：V6.1 R5：生产批次纠错语义（作废/被取代四列）与批次交付报告实体
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

/**
 * v68 是纯加表 + 纯加列包：反向即摘表摘列。
 * 两列均为裸列（无 FK、无索引、无生成列引用），DROP COLUMN 安全；
 * 摘列后存量快照/任务行不受损，只是回到「契约建立前」的溯源空白态。
 */
/**
 * V6.1 R5 · v69：生产批次纠错语义与交付报告实体。
 *
 * 业务规则裁定（本轮定的，写在这里是因为它是数据模型的前提）：
 * **已确认批次不可原地改，也不可硬删**。它是证据锚——任务、训练候选、质量评估、
 * 经济结果和血缘全都指向它。改它等于把已经发生的结论悄悄换掉；删它等于让下游
 * 全部变成孤儿。纠错只有两条合法路径：
 *   · `void`（作废）——仅当**尚无任何下游消费**时可用。有消费方就必须点名拒绝，
 *     不许"作废了但下游还引用着"。
 *   · `supersede`（被取代）——建一个更正后的后继批次指向前身，旧批次转 `superseded`。
 *     历史证据继续指向旧批次（历史保持为真），新工作必须用后继批次。
 *
 * 四列均为裸列（无 FK、无生成列），DROP COLUMN 反向安全；`superseded_by_batch_id`
 * 刻意**不加外键**——加了之后反向摘列会被 SQLite 拒绝，而它的引用完整性由服务层
 * 在同一事务内校验（后继批次必须存在且同工艺）。
 */
function migrateV69BatchLifecycle(db: Database.Database): void {
  const cols = new Set(
    (db.prepare('PRAGMA table_info(production_batches)').all() as Array<{ name: string }>).map(c => c.name)
  );
  const addCol = (name: string, ddl: string): void => {
    if (!cols.has(name)) db.exec(`ALTER TABLE production_batches ADD COLUMN ${ddl}`);
  };
  addCol('voided_at', 'voided_at TEXT');
  addCol('voided_by', 'voided_by TEXT');
  addCol('void_reason', 'void_reason TEXT');
  addCol('superseded_by_batch_id', 'superseded_by_batch_id TEXT');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_lifecycle
             ON production_batches(status, voided_at)`);

  // 批次交付报告：字符串 ID、内容哈希、生成者与生成时刻。报告是**快照**，
  // 生成之后不随批次变化——否则"当时交付了什么"无从对质。
  db.exec(`
    CREATE TABLE IF NOT EXISTS batch_delivery_reports (
      report_id        TEXT PRIMARY KEY,
      batch_id         TEXT NOT NULL,
      process_code     TEXT NOT NULL,
      report_json      TEXT NOT NULL CHECK(json_valid(report_json) AND json_type(report_json)='object'),
      report_sha256    TEXT NOT NULL CHECK(length(report_sha256)=64),
      generated_by     TEXT NOT NULL,
      generated_at     TEXT NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES production_batches(id)
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_delivery_reports_scope
             ON batch_delivery_reports(batch_id, generated_at)`);
  verifyV69BatchLifecycle(db);
}

function verifyV69BatchLifecycle(db: Database.Database): void {
  const context = '[v69]';
  const cols = new Set(
    (db.prepare('PRAGMA table_info(production_batches)').all() as Array<{ name: string }>).map(c => c.name)
  );
  for (const c of ['voided_at', 'voided_by', 'void_reason', 'superseded_by_batch_id']) {
    if (!cols.has(c)) throw new MigrationError(`${context} production_batches 缺列 ${c}`);
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='batch_delivery_reports'").get()) {
    throw new MigrationError(`${context} 批次交付报告表缺失`);
  }
  // 不变式：作废三列同生共死；被取代必须有后继；后继不得指向自身。
  const bad = db.prepare(`SELECT COUNT(*) AS n FROM production_batches
     WHERE ((voided_at IS NULL) <> (voided_by IS NULL))
        OR ((voided_at IS NULL) <> (void_reason IS NULL))
        OR (status='superseded' AND superseded_by_batch_id IS NULL)
        OR (superseded_by_batch_id = id)`).get() as { n: number };
  if (bad.n > 0) throw new MigrationError(`${context} 存在 ${bad.n} 行批次生命周期字段自相矛盾`);
}

/** v69 反向：先摘索引再摘列（SQLite 拒绝摘掉被索引引用的列），最后摘报告表。 */
export const V69_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_batch_lifecycle;
  DROP INDEX IF EXISTS idx_batch_delivery_reports_scope;
  DROP TABLE IF EXISTS batch_delivery_reports;
  ALTER TABLE production_batches DROP COLUMN voided_at;
  ALTER TABLE production_batches DROP COLUMN voided_by;
  ALTER TABLE production_batches DROP COLUMN void_reason;
  ALTER TABLE production_batches DROP COLUMN superseded_by_batch_id;
`;

export const migration: VersionedMigration = {
  version: 69,
  label: 'V6.1 R5：生产批次纠错语义（作废/被取代四列）与批次交付报告实体',
  statements: [],
  run: migrateV69BatchLifecycle,
};
