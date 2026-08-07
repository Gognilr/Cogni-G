/**
 * v43 非核心模块退役涉及的表清单与清行/导出工具。
 *
 * 与 v43 迁移本身分开：迁移只跑一次，而这些工具被 `scripts/db-retire-noncore.js` 与
 * 运维路径长期调用，放在版本模块里会让"一次性迁移"和"长期工具"混成一团。
 */
import Database from 'better-sqlite3';

/**
 * v43 退役删表序（严格子→父）。DROP TABLE 会自动删除各表专属索引/触发器，无需显式 DROP INDEX。
 * 删除序中 doe_* 先于 experiment_records（experiment_records 有指向 doe_* 的外键），
 * 因预检保证 experiment_records 为 0 行，先删父不触发外键违例（隐式 DELETE 无子行）。
 */
export const V43_RETIRE_TABLES: readonly string[] = [
  'doe_campaign_constraints', 'doe_campaign_factors', 'doe_runs', 'doe_campaigns',
  'experiment_training_jobs', 'training_staging_items', 'experiment_sample_events',
  'experiment_feedback_candidates', 'experiment_attachments', 'experiment_measurements',
  'experiment_samples', 'experiment_assignments', 'experiment_records',
  'hazop_rows', 'hazop_studies', 'moc_requests',
];

/**
 * V6.0 · 存量库升级前置工具（`scripts/db-retire-noncore.js` 与其测试段共用）。
 *
 * v43 采「非空即中止」防静默删数据（Q4 评审结论）；代价是**存量库**（V6.0 前已积累
 * DOE/HAZOP/MOC/实验数据的开发库或现场部署库）启动即撞 v43 预检、迁移整包回滚、应用拒启。
 * 本组函数提供唯一被批准的逃生路径：操作员**显式**运行 CLI → 先把退役表整表导出成 JSON 存档 →
 * 清空这些表的行 → 重启应用，v43 预检见空表即放行。裁定 1（开发环境数据=合成/演示）下清空安全；
 * 现场部署由 JSON 存档兜底，绝不"静默"（自动迁移期删=静默，此处操作员手动跑=显式）。
 * 三函数一律复用 V43_RETIRE_TABLES 单一清单（裁定 5），不在别处再列退役表名。
 * 只清行、不删表——删表仍由 v43 迁移在下一次启动时完成（保持删表序与外键收尾断言的唯一权威）。
 */
export function _v43TableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

export function _v43RowCount(db: Database.Database, name: string): number {
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n);
}

/** 列出仍存在且非空的退役表及其行数（空库 / 已迁移库返回空数组）。 */
export function collectRetiredNonCoreRows(
  db: Database.Database,
): Array<{ table: string; rows: number }> {
  const out: Array<{ table: string; rows: number }> = [];
  for (const tbl of V43_RETIRE_TABLES) {
    if (!_v43TableExists(db, tbl)) continue;
    const n = _v43RowCount(db, tbl);
    if (n > 0) out.push({ table: tbl, rows: n });
  }
  return out;
}

/** 导出所有非空退役表的全部行（键=表名），供 CLI 落 JSON 存档。 */
export function dumpRetiredNonCoreRows(db: Database.Database): Record<string, unknown[]> {
  const dump: Record<string, unknown[]> = {};
  for (const { table } of collectRetiredNonCoreRows(db)) {
    dump[table] = db.prepare(`SELECT * FROM "${table}"`).all();
  }
  return dump;
}

/**
 * 清空退役表行（不删表）。退役表之间既有 DOE 内部子→父依赖，也有
 * experiment_records → doe_* 的跨组反向依赖，无法靠 V43_RETIRE_TABLES 的单一静态顺序
 * 同时满足所有即时外键检查。事务内开启 defer_foreign_keys，把约束校验推迟到所有退役行
 * 都清空后的提交点；若仍有保留表引用退役行，提交仍会失败并整体回滚。返回被删总行数。
 */
export function purgeRetiredNonCoreRows(db: Database.Database): number {
  let total = 0;
  const tx = db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    for (const tbl of V43_RETIRE_TABLES) {
      if (!_v43TableExists(db, tbl)) continue;
      const n = _v43RowCount(db, tbl);
      if (n > 0) {
        db.exec(`DELETE FROM "${tbl}"`);
        total += n;
      }
    }
  });
  tx();
  return total;
}
