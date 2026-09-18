/**
 * 迁移 v99：V6.7 J58 · 离线外发的**别名反查表**落本机。
 *
 * 背景：阶段 6 验收把「主程序导出 .cdp → 网关调模型 → 回包导入」整条路走了一遍，
 * 结论是这条路**结构性走不通**——导出包是另一条手写的路，不脱敏、不过出境门、
 * 也不用产品自己的提示词。负责人定的产品意图是：
 * **网关只是物理隔离的搬运通道，结果应当与直连一致。**
 *
 * 对齐之后导出包会带上与直连同一套内容，其中**图拓扑感知脱敏**那一路会把节点、
 * 介质、字段全部换成别名（`Node_8F2A1B3C` / `F_0001`）。直连时反查表活在内存里，
 * 一次调用内用完即弃；离线路径中间隔着一次人工搬运，回包可能几小时后才回来，
 * 因此必须把反查表**存在本机**。
 *
 * ⚠ 这张表是**解密钥匙**：出境的只有别名，钥匙留家。任何"把它一起打进 .cdp
 * 方便网关还原"的想法都是在拆掉物理隔离本身的意义。
 *
 * 身份用 `input_manifest_sha256`（导出包正文的 SHA-256），与回包里带回来的
 * 那枚指纹同源——回包认领哪份钥匙，靠的就是它，不靠时间顺序猜。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'cdp_export_contexts';

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function columnExists(db: Database.Database, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some(row => row.name === column);
}

function createExportContextTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cdp_export_contexts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      input_manifest_sha256 TEXT NOT NULL UNIQUE,
      graph_mode INTEGER NOT NULL DEFAULT 0,
      alias_map_json TEXT,
      c5_context_json TEXT,
      exported_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_cdp_export_contexts_task ON cdp_export_contexts(task_id)`);
  verifyV99(db);
}

function verifyV99(db: Database.Database): void {
  if (!tableExists(db, TABLE)) {
    throw new MigrationError(`[v99] ${TABLE} 未建出：离线回包将无法还原图谱别名`);
  }
  // ⚠ 刻意把列名写死，不复用建表 DDL 里的清单——校验若读同一份来源，
  //   删一列校验也跟着少验一列，断言恒真（见 v98 同款说明与 list.md 坑 ㊲）。
  //   这四列各自守一件事，缺哪一列都会让回包还原失败或错认钥匙：
  //   task_id（还原给谁）/ input_manifest_sha256（认领哪份钥匙）/
  //   graph_mode（这份包需不需要还原）/ alias_map_json（图谱别名钥匙）/
  //   c5_context_json（导出时登记过的证据引用白名单——回包里的引用要拿它核对，
  //   不存下来，导入侧就只能放宽校验，C5 响应证据门在离线路径上等于没有）。
  for (const name of ['task_id', 'input_manifest_sha256', 'graph_mode', 'alias_map_json', 'c5_context_json']) {
    if (!columnExists(db, TABLE, name)) {
      throw new MigrationError(`[v99] ${TABLE} 缺 ${name} 列：离线回包的别名还原链在这一列上断开`);
    }
  }
  const idx = db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_cdp_export_contexts_task'").get();
  if (!idx) throw new MigrationError('[v99] 缺 idx_cdp_export_contexts_task 索引');
}

/**
 * 回滚脚本：整表摘掉，供迁移可靠性钻造"待升级"存量库。
 * 索引随表一起消失，不必单独 DROP。
 */
export const V99_REVERSE_SQL = `
  DROP TABLE IF EXISTS cdp_export_contexts;
`;

export const migration: VersionedMigration = {
  version: 99,
  label: 'V6.7 J58：离线外发别名反查表落本机（出境的只有别名，解密钥匙留家）',
  statements: [],
  run: createExportContextTable,
};
