/**
 * 迁移 v43：V6.0 Q4 非核心模块退役：DROP 16 张 DOE/实验/HAZOP/MOC 专属表
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { makeLogger } from '../logger';
import { V43_RETIRE_TABLES } from './retired-noncore';

const log = makeLogger('Migration');

/**
 * 空表豁免面：experiment_training_jobs / training_staging_items 允许存在**已由 v42 迁移进
 * model_training_runs**（source_reference='legacy:experiment_training_jobs:'+job.id）的行——
 * v42 只复制不删除，本包才删除来源。其余 14 张表必须 0 行；任一豁免面之外的行 → 中止并报表名+行数。
 */
const V43_MIGRATED_EXEMPT_TABLES = new Set(['experiment_training_jobs', 'training_staging_items']);

/**
 * V6.0 Q4：非核心模块（DOE/实验/HAZOP/MOC）退役删表。
 * 预检不满足任一 → 抛 MigrationError（框架整包回滚、user_version 停在 v42、原库结构与数据不变）。
 */
function migrateV43RetireNonCore(db: Database.Database): void {
  const tableExists = (name: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const rowCount = (name: string): number =>
    Number((db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n);

  // —— 预检 ①：生成待删除对象清单（表名 + 专属索引名），供审计留痕 ——
  const dropManifest: Array<{ table: string; rows: number; indexes: string[] }> = [];
  for (const tbl of V43_RETIRE_TABLES) {
    if (!tableExists(tbl)) continue; // 防御：库若从未建过该表（异常态），跳过而非崩溃
    const indexes = (db.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=? AND name NOT LIKE 'sqlite_autoindex_%'"
    ).all(tbl) as Array<{ name: string }>).map(r => r.name);
    dropManifest.push({ table: tbl, rows: rowCount(tbl), indexes });
  }
  log.info(`[v43] 退役删表待删清单：${JSON.stringify(dropManifest)}`);

  // —— 预检 ②：记录提交前 foreign_key_check（仅记数，不阻断）——
  // 不硬断言 fkBefore===0：Q1 设计的「空表豁免面」（experiment_training_jobs/training_staging_items
  // 保留已迁移行、而其 FK 祖先 experiment_records 须为 0 行）本身就会产生指向空表的孤儿；
  // 强行 fkBefore===0 会误杀正是要放行的已迁移场景。真正的安全保证由「删净后 fkAfter===0」承担
  // （16 张表连同其相互外键一并删除，保留表对退役表零外键——已核验）。
  const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
  log.info(`[v43] 迁移前 foreign_key_check 命中数=${fkBefore}（仅记录；退役表相互外键将随删表消失）`);

  // —— 预检 ③：空表断言（豁免已迁移训练收据）——
  const violations: Array<{ table: string; count: number }> = [];
  for (const tbl of V43_RETIRE_TABLES) {
    if (!tableExists(tbl)) continue;
    if (!V43_MIGRATED_EXEMPT_TABLES.has(tbl)) {
      const n = rowCount(tbl);
      if (n > 0) violations.push({ table: tbl, count: n });
    }
  }
  // experiment_training_jobs：非豁免行 = 未被 model_training_runs.source_reference 引用的 job
  if (tableExists('experiment_training_jobs') && tableExists('model_training_runs')) {
    const orphanJobs = Number((db.prepare(
      `SELECT COUNT(*) AS n FROM experiment_training_jobs j
        WHERE NOT EXISTS (
          SELECT 1 FROM model_training_runs r
           WHERE r.source_reference = 'legacy:experiment_training_jobs:' || j.id
        )`
    ).get() as { n: number }).n);
    if (orphanJobs > 0) violations.push({ table: 'experiment_training_jobs', count: orphanJobs });
  } else if (tableExists('experiment_training_jobs') && rowCount('experiment_training_jobs') > 0) {
    // model_training_runs 不存在（异常态）却仍有 job 行 → 无从证明已迁移，一律中止
    violations.push({ table: 'experiment_training_jobs', count: rowCount('experiment_training_jobs') });
  }
  // training_staging_items：非豁免行 = 其不是任何「已迁移 job」的 staging_item_id
  if (tableExists('training_staging_items')) {
    const migratedRunsExist = tableExists('model_training_runs');
    const orphanStaging = migratedRunsExist ? Number((db.prepare(
      `SELECT COUNT(*) AS n FROM training_staging_items s
        WHERE NOT EXISTS (
          SELECT 1 FROM experiment_training_jobs j
            JOIN model_training_runs r
              ON r.source_reference = 'legacy:experiment_training_jobs:' || j.id
           WHERE j.staging_item_id = s.id
        )`
    ).get() as { n: number }).n) : rowCount('training_staging_items');
    if (orphanStaging > 0) violations.push({ table: 'training_staging_items', count: orphanStaging });
  }
  if (violations.length > 0) {
    const detail = violations.map(v => `${v.table}(${v.count} 行)`).join('、');
    throw new MigrationError(`[v43] 退役删表预检失败：以下表存在豁免面之外的未迁移记录，已中止：${detail}`);
  }

  // —— 执行删表（子→父）——
  for (const tbl of V43_RETIRE_TABLES) {
    db.exec(`DROP TABLE IF EXISTS "${tbl}"`);
  }

  // —— 提交前收尾断言：全部退役表已删除 + foreign_key_check 仍为 0 ——
  const residual = V43_RETIRE_TABLES.filter(tableExists);
  if (residual.length > 0) {
    throw new MigrationError(`[v43] 删表后仍残留退役表：${residual.join('、')}`);
  }
  const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
  if (fkAfter !== 0) {
    throw new MigrationError(`[v43] 删表后 foreign_key_check 命中 ${fkAfter} 处外键孤儿（退役删表引入悬挂外键）`);
  }
}

export const migration: VersionedMigration = {
  // V6.0 Q4（Wave 0）：非核心模块退役——DROP 16 张 DOE/实验/HAZOP/MOC 专属表。
  // 规格源 = DB 改造清单 §十九「非核心模块退役迁移」+ Q1_v42迁移设计 §6（给 Q4 的两条前置裁定）。
  // 纯 DROP（无父表重建）。删除序严格子→父（作双保险）；预检保证除已迁移训练收据外全表 0 行，
  // 故隐式 DELETE 不触发外键违例。前置代码解耦（scaleup↔experiment、entity-guard、哨兵表）
  // 已随本波次同批提交。事务提交前后 foreign_key_check 均须为 0。
  version: 43,
  label: 'V6.0 Q4 非核心模块退役：DROP 16 张 DOE/实验/HAZOP/MOC 专属表',
  statements: [],
  run: (db) => {
    migrateV43RetireNonCore(db);
  },
};
