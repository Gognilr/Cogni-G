/**
 * 迁移 v48：V6.0 G1：historian_import_batches 补 source_declared_by/source_declared_at + 存量回填
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration, MigrationError } from './types';
import { makeLogger } from '../logger';

const log = makeLogger('Migration');

export const migration: VersionedMigration = {
  // V6.0 G1（Wave 2 · 文件适配器统一）：`historian_import_batches` 补来源声明两列。
  //
  // 为什么必须落在回执表上：G1 已把「来源声明人/声明时间」列为一切离线导入的准入条件
  // （缺声明人即阻断，见 import-receipt-service.normalizeSourceDeclaration）。在此之前
  // 声明值只持久化在 `data_lineage_records` 的同名列上（C1 口径），回执侧校验通过却无处
  // 落库——批次列表看不到"谁为这份文件的出处负责"，而回执才是文件与库内数据之间的凭证。
  //
  // 两段动作：
  //  ① 加列（TEXT 可空；存量行不臆造声明人——"未知"占位比空值更有害）。
  //  ② 存量回填：同批次的聚合级血缘行里已经有声明，把它**搬**进回执列（同一事实换个位置，
  //     不是编造）。同一批次出现互相矛盾的声明人 → 阻断整包并点名批次：回执只能有一个
  //     声明人，矛盾必须人工裁定后再升级（成例=v47 零孤儿预检，宁可整包回滚也不静默取一个）。
  version: 48,
  label: 'V6.0 G1：historian_import_batches 补 source_declared_by/source_declared_at + 存量回填',
  statements: [],
  run: (db) => {
    const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
    const tableExists = (name: string): boolean =>
      !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

    // ⚠ 血的教训（F1）：`PRAGMA table_info(不存在的表)` 返回空数组而非报错——ALTER 前
    // 必须先查 sqlite_master 确认宿主表在（老 fixture 升级链里很多表还没建出来）。
    if (!tableExists('historian_import_batches')) {
      log.info('[v48] 宿主表 historian_import_batches 缺席，跳过来源声明两列（老库升级路径，待建表后由重开补齐）');
    } else {
      // ① 加列（逐列查 table_info 后再加：存量库回退 user_version 重迁时不撞 duplicate column，
      //    成例 v46 的 field_dictionary 9 列）
      const cols = new Set(
        (db.prepare('PRAGMA table_info(historian_import_batches)').all() as Array<{ name: string }>).map(c => c.name)
      );
      if (!cols.has('source_declared_by')) db.exec('ALTER TABLE historian_import_batches ADD COLUMN source_declared_by TEXT');
      if (!cols.has('source_declared_at')) db.exec('ALTER TABLE historian_import_batches ADD COLUMN source_declared_at TEXT');

      // ② 存量回填（仅当血缘表已建出；无血缘表的库没有声明可搬，留空即可）
      if (tableExists('data_lineage_records')) {
        const conflicts = db.prepare(`
          SELECT import_batch_id AS bid, COUNT(DISTINCT source_declared_by) AS n
            FROM data_lineage_records
           WHERE import_batch_id IS NOT NULL AND source_declared_by IS NOT NULL
           GROUP BY import_batch_id
          HAVING n > 1
        `).all() as Array<{ bid: number; n: number }>;
        if (conflicts.length > 0) {
          const sample = conflicts.slice(0, 5).map(c => `#${c.bid}(${c.n} 人)`).join('、');
          throw new MigrationError(
            `[v48] ${conflicts.length} 个导入批次的血缘记录存在互相矛盾的来源声明人（${sample}），` +
            '回执只能记一个声明人，自动取一个等于替人做主，已中止。请先在血缘记录中统一该批次的声明人后重启。'
          );
        }
        db.exec(`
          UPDATE historian_import_batches
             SET source_declared_by = (
                   SELECT l.source_declared_by FROM data_lineage_records l
                    WHERE l.import_batch_id = historian_import_batches.batch_id
                      AND l.source_declared_by IS NOT NULL LIMIT 1),
                 source_declared_at = (
                   SELECT MIN(l.source_declared_at) FROM data_lineage_records l
                    WHERE l.import_batch_id = historian_import_batches.batch_id
                      AND l.source_declared_by IS NOT NULL)
           WHERE source_declared_by IS NULL
             AND EXISTS (SELECT 1 FROM data_lineage_records l
                          WHERE l.import_batch_id = historian_import_batches.batch_id
                            AND l.source_declared_by IS NOT NULL)
        `);
      }

      // 收尾断言
      const after = (db.prepare('PRAGMA table_info(historian_import_batches)').all() as Array<{ name: string }>).map(c => c.name);
      for (const col of ['source_declared_by', 'source_declared_at']) {
        if (!after.includes(col)) throw new MigrationError(`[v48] 列 historian_import_batches.${col} 未建立`);
      }
      if (tableExists('data_lineage_records')) {
        const leftover = (db.prepare(`
          SELECT COUNT(*) AS n FROM historian_import_batches b
           WHERE b.source_declared_by IS NULL
             AND EXISTS (SELECT 1 FROM data_lineage_records l
                          WHERE l.import_batch_id = b.batch_id AND l.source_declared_by IS NOT NULL)
        `).get() as { n: number }).n;
        if (leftover > 0) throw new MigrationError(`[v48] 仍有 ${leftover} 个批次的血缘声明未回填到回执`);
      }
    }

    const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
    if (fkAfter > fkBefore) {
      throw new MigrationError(`[v48] 加列后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
    }
    log.info(`[v48] 导入回执来源声明两列就位（foreign_key_check=${fkAfter}）`);
  },
};
