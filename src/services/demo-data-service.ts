import { getDatabase } from '../main/database';
import { DEMO_PROCESS_CODE, seedNeedleCokeEconomicDemo, seedNeedleCokeOperationalDemo } from '../main/db-seeds-demo';
import { DECLARED_TASK_COLUMNS } from '../repositories/task-cascade-policy';
import { assertDemoSeedAllowed } from './runtime-mode-service';
import { isEconomicsEnabled } from '../shared/economics-flag';
import { removeReceiptContribution } from './historian-raw-layer';
import { createProcessHistorianReader } from './authorized-historian-reader';

const DEMO_PACK_ID = 'builtin-needle-coke-demo';

/**
 * V6.7 J77：`needleCokeSummary()` 里**只有演示业务数据产生**的那几项。
 *
 * 被刻意排除在外的是 `econ_items` / `field_links`：导入演示**工艺包**也会写它们
 * （同一个 `pack_id`），拿它们判「演示数据装没装」会把一次工艺包导入误报成
 * 「演示数据已安装并激活」。清除判据仍看**完整** summary（少清一项都不算清干净），
 * 只有「装没装」这个问题按业务数据判。
 */
const DEMO_BUSINESS_SUMMARY_KEYS = [
  'historian_batches', 'historian_samples', 'steady_state_windows',
  'price_books', 'demo_tasks', 'scaleup_projects', 'sop_documents',
  'knowledge_docs', 'corpus_entries',
  'synthetic_tasks', 'synthetic_historian_batches', 'synthetic_historian_samples',
  'synthetic_steady_state_windows', 'synthetic_evidence_snapshots',
] as const;
const V65_SYNTHETIC_PACK_ID = 'v65-needle-coke-3y';
const V65_SYNTHETIC_MARKER = 'V65_SYNTHETIC_DEMO';
/** V6.7 H2：种子工厂写进「谁做的」列的人读名（与 seed-factory 的 DEMO_ACTOR 同值）。 */
const V65_SYNTHETIC_DISPLAY_ACTOR = '演示种子账号';
const V65_SYNTHETIC_ORIGIN = 'SYNTHETIC_DEMO';
const DEMO_BOOK_NAME = '针状焦演示账套（虚构）';
const DEMO_GOLDEN_TASK_CODE = 'DEMO-NC-GOLDEN-001';
const S1_FEEDBACK_TASK_SUMMARY_PATTERN = 'SYNTHETIC_DEMO：针状焦工艺反馈样本 %';

export interface DemoDataInstallResult {
  pack_id: string;
  installed_at: string;
  summary: Record<string, number>;
}

export interface DemoDataClearResult {
  pack_id: string;
  cleared_at: string;
  removed: Record<string, number>;
  /** 清除后复核统计：全 0 表示演示数据已彻底移除 */
  summary: Record<string, number>;
}

export interface DemoDataStatus {
  /**
   * 演示**业务数据**是否已安装。
   *
   * ⚠ V6.7 J77 实测更正：这个字段此前是「演示包相关的任意一行 > 0」，
   * 而**导入演示工艺包**（`pack:importBundled`，正当功能）也会写同一个 `pack_id` 的
   * 6 条 `econ_items` + 6 条 `econ_field_links` ⇒ `installed` 立刻为真。
   * 后果在装机态实测到了：首启向导据此判定「演示数据已安装」，**直接跳过第二步**、
   * 两步都打 ✓、并写着「演示工艺与数据已准备好」——而黄金批次任务、放大档案、SOP、
   * 知识库、演示样本**一条都没有**，在 PRODUCTION 下也根本装不了。
   * 所以口径必须是「只有演示业务数据算数」，工艺包资产不算。
   */
  installed: boolean;
  /** The process scope supported by the currently built-in demo data installer. */
  supported_process_code: string;
  book_id: number | null;
  book_active: boolean;
  summary: Record<string, number>;
  installed_detail_count: number;
}

export class DemoDataService {
  installNeedleCokeDemoData(): DemoDataInstallResult {
    // V6.0 A1（A-01①）：生产模式禁止载入演示数据——手动"一键载入"与启动自动种子同一道门。
    assertDemoSeedAllowed('demo:install');
    const db = getDatabase();
    // E2/T2-1：经济模块已下线（默认关），条件生成——关闭态不装经济演示数据
    if (isEconomicsEnabled()) seedNeedleCokeEconomicDemo(db);
    seedNeedleCokeOperationalDemo(db);
    return {
      pack_id: DEMO_PACK_ID,
      installed_at: new Date().toISOString(),
      summary: this.needleCokeSummary(),
    };
  }

  /**
   * 演示**业务数据**是否已安装——供 UI 决定「载入 / 清除」按钮态。
   *
   * 见 `DemoDataStatus.installed` 的说明：口径只看演示业务数据，
   * 不看工艺包导入顺带写下的经济条目/绑定（那是工艺包资产，不是演示业务数据）。
   */
  isInstalled(): boolean {
    const summary = this.needleCokeSummary();
    return DEMO_BUSINESS_SUMMARY_KEYS.some(key => Number(summary[key] || 0) > 0);
  }

  /** 首启向导所需的只读安装态：演示账套主键、激活态及全部明细行计数。 */
  getStatus(): DemoDataStatus {
    const db = getDatabase();
    const summary = this.needleCokeSummary();
    const book = db.prepare(
      'SELECT id, is_active FROM econ_price_books WHERE name = ? ORDER BY id LIMIT 1'
    ).get(DEMO_BOOK_NAME) as { id: number; is_active: number } | undefined;
    return {
      installed: DEMO_BUSINESS_SUMMARY_KEYS.some(key => Number(summary[key] || 0) > 0),
      supported_process_code: DEMO_PROCESS_CODE,
      book_id: book ? book.id : null,
      book_active: !!book && book.is_active === 1,
      summary,
      installed_detail_count: Object.values(summary).reduce((sum, n) => sum + n, 0),
    };
  }

  /**
   * O2：一键清除针状焦演示数据（高危、破坏性，走 admin + demo.manage token）。
   * 严格按 db-seeds-demo 的写入标记逆向删除，两个边界各自原子、幂等（重复清除 = 0 变更）。
   * V6.7 J82：先清 V6.5 合成包，再清内置演示数据；合成包失败时不得留下半清的内置演示态。
   * 仅删演示种子标记行，绝不触碰用户自建的账套/价格/字段系数（价格账套按演示名、
   * 字段经济系数按演示 note 前缀、条目/绑定按 pack_id 精确匹配）。
   */
  clearNeedleCokeDemoData(): DemoDataClearResult {
    const db = getDatabase();
    const removed: Record<string, number> = {};
    const del = (key: string, sql: string, ...params: unknown[]): void => {
      try { removed[key] = (removed[key] || 0) + Number(db.prepare(sql).run(...params).changes || 0); }
      catch { removed[key] = removed[key] || 0; /* 表缺失（老库）→ 记 0 不阻断 */ }
    };
    const hasCol = (table: string, col: string): boolean => {
      try { return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(c => c.name === col); }
      catch { return false; }
    };

    /**
     * V6.7 J2：按包清除 DCS 侧演示行，子表处置**从 schema 现算**。
     *
     * 顺序是被外键决定的、不是被人排的：先清稳态窗的子表，再清稳态窗；
     * 然后按外键清导入回执的子表，最后清批次；不依赖任何观测主键形态。
     * SQLite 变量上限 32766，故 id 列表分块（演示包只有个位数批次，但判据不该建立在"够小"上）。
     */
    const clearPackScopedHistorian = (packId: string): void => {
      const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;
      const collectIds = (table: string, column: string): unknown[] => {
        if (!hasCol(table, 'pack_id') || !hasCol(table, column)) return [];
        return (db.prepare(`SELECT ${ident(column)} AS value FROM ${ident(table)} WHERE pack_id = ?`)
          .all(packId) as Array<{ value: unknown }>)
          .map(r => r.value).filter(v => v !== null && v !== undefined);
      };
      const deleteChildrenOf = (parentTable: string, parentColumn: string, ids: readonly unknown[]): void => {
        if (ids.length === 0) return;
        const tables = db.prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
        ).all() as Array<{ name: string }>;
        for (const { name: childTable } of tables) {
          let foreignKeys: Array<{ table: string; from: string; to: string }>;
          try {
            foreignKeys = db.prepare(`PRAGMA foreign_key_list(${ident(childTable)})`).all() as typeof foreignKeys;
          } catch { continue; }
          for (const fk of foreignKeys) {
            if (fk.table !== parentTable || fk.to !== parentColumn) continue;
            for (let offset = 0; offset < ids.length; offset += 900) {
              const chunk = ids.slice(offset, offset + 900);
              del(childTable, `DELETE FROM ${ident(childTable)} WHERE ${ident(fk.from)} IN (${chunk.map(() => '?').join(',')})`, ...chunk);
            }
          }
        }
      };

      const windowIds = collectIds('steady_state_windows', 'window_id');
      deleteChildrenOf('steady_state_windows', 'window_id', windowIds);
      if (hasCol('steady_state_windows', 'pack_id')) {
        del('steady_state_windows', 'DELETE FROM steady_state_windows WHERE pack_id = ?', packId);
      }

      const batchIds = collectIds('historian_import_batches', 'batch_id');
      // 先按有效贡献重判，动态外键清理只能负责回收，不能决定剩余来源的规范值。
      for (const batchId of batchIds) removeReceiptContribution(db, Number(batchId));
      deleteChildrenOf('historian_import_batches', 'batch_id', batchIds);
      if (hasCol('historian_import_batches', 'pack_id')) {
        del('historian_import_batches', 'DELETE FROM historian_import_batches WHERE pack_id = ?', packId);
      }
    };

    const tx = db.transaction(() => {
      // 反哺语料 / 本地知识库演示文档
      del('corpus_entries', "DELETE FROM distillation_corpus WHERE corpus_uuid LIKE 'demo-corpus-needle-coke-%'");
      del('knowledge_docs', "DELETE FROM local_knowledge_docs WHERE title LIKE '针状焦演示%'");

      // Q3（V6.0 退役）：DOE/HAZOP/MOC 演示数据已随四中心退役移除清理逻辑（表将在 Q4/v43 删除）。

      // 放大演示项目（先删运行点/档案）
      del('scaleup_runs', "DELETE FROM scaleup_runs WHERE project_id IN (SELECT id FROM scaleup_projects WHERE name = '针状焦三级放大演示项目')");
      del('scaleup_levels', "DELETE FROM scaleup_levels WHERE project_id IN (SELECT id FROM scaleup_projects WHERE name = '针状焦三级放大演示项目')");
      del('scaleup_projects', "DELETE FROM scaleup_projects WHERE name = '针状焦三级放大演示项目'");

      // SOP / 谱系 / 黄金批次演示行
      del('sop_documents', "DELETE FROM sop_documents WHERE title = '针状焦黄金批次演示 SOP'");
      del('batch_genealogy', "DELETE FROM batch_genealogy WHERE source = 'demo_seed'");

      // 演示黄金批次任务 + 其全部子表（按 task_code 锚定 taskId）
      const demoTask = db.prepare('SELECT id FROM analysis_tasks WHERE task_code = ?').get(DEMO_GOLDEN_TASK_CODE) as { id: number } | undefined;
      if (demoTask) {
        const tid = demoTask.id;
        del('golden_batches', 'DELETE FROM golden_batches WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_product_result_values WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_raw_material_metric_values WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_raw_materials WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_process_metric_values WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_process_units WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_process_stages WHERE task_id = ?', tid);
        del('task_values', 'DELETE FROM task_device_areas WHERE task_id = ?', tid);
        del('demo_tasks', 'DELETE FROM analysis_tasks WHERE id = ?', tid);
      }

      // V6.5 S1：闭环分类演示任务也属于同一演示包，清理时按固定前缀逆向删除其拥有的子表。
      const s1Tasks = db.prepare(
        "SELECT id FROM analysis_tasks WHERE task_source='system_demo_seed' AND target_summary LIKE ?",
      ).all(S1_FEEDBACK_TASK_SUMMARY_PATTERN) as Array<{ id: number }>;
      for (const { id: tid } of s1Tasks) {
        del('s1_feedbacks', 'DELETE FROM execution_feedbacks WHERE task_id = ?', tid);
        del('s1_recommendations', 'DELETE FROM recommendations WHERE task_id = ?', tid);
        del('s1_case_reviews', 'DELETE FROM case_reviews WHERE linked_task_id = ?', tid);
        del('s1_tasks', 'DELETE FROM analysis_tasks WHERE id = ?', tid);
      }

      // 经济演示地基：字段系数（按演示 note 前缀）、绑定/条目（按 pack_id）、价格账套（按演示名）
      del('field_economics', "DELETE FROM field_economics WHERE note LIKE '演示边际系数%'");
      if (hasCol('econ_field_links', 'pack_id')) {
        del('field_links', 'DELETE FROM econ_field_links WHERE pack_id = ?', DEMO_PACK_ID);
      } else {
        del('field_links', "DELETE FROM econ_field_links WHERE item_code LIKE 'demo_%'");
      }
      const demoBook = db.prepare('SELECT id FROM econ_price_books WHERE name = ? ORDER BY id').all(DEMO_BOOK_NAME) as Array<{ id: number }>;
      for (const b of demoBook) del('prices', 'DELETE FROM econ_prices WHERE book_id = ?', b.id);
      del('price_books', 'DELETE FROM econ_price_books WHERE name = ?', DEMO_BOOK_NAME);
      if (hasCol('econ_items', 'pack_id')) {
        del('econ_items', 'DELETE FROM econ_items WHERE pack_id = ?', DEMO_PACK_ID);
      } else {
        del('econ_items', "DELETE FROM econ_items WHERE item_code LIKE 'demo_%'");
      }
      // R40：经济演示数量字段也是同一 pack 的资产。任务事实和经济绑定已在上面删除；
      // 这里再按 pack_id 清除字段字典。旧库没有 pack_id 时只退回到六个明确字段码，
      // 不按 process_code 扩大删除面。
      // R40 字段若已走 D3 语义入口，会在 field_semantic_revisions 留一条审计行；
      // 该表以 field_code 外键引用字典，必须先清掉同一批演示字段的历史，再删字典行。
      if (hasCol('field_semantic_revisions', 'field_code')) {
        del('field_semantic_revisions', `DELETE FROM field_semantic_revisions WHERE field_code IN
          ('rm_fcc_slurry_feed_qty','rm_fuel_gas_consumption_qty','util_grid_electricity_qty',
           'util_steam_consumption_qty','prod_needle_coke_output_qty','prod_light_hc_output_qty')`);
      }
      // ── V6.7 J2：内置演示语料的 DCS 侧（导入批次 / 样本 / 稳态窗）──────────────
      // 这一段此前**完全不在清除范围内**：函数体里 `historian` 出现 0 次，而另一条按
      // `pack_id=?` 清 historian 的路径（clearSyntheticSeedData）对它同样无效，因为
      // 这些行的 `pack_id` 全是 NULL。两条路都不通 = 出厂演示数据永久留在库里。
      // 现在写入端已按 `BUILTIN_DEMO_PACK_ID` 打标（见 seed-data.ts），这里按同一口径清。
      //
      // ⚠ 子表不手写清单——**关系的事实源是 schema**。手写级联清单必然漂移
      // （J76 已经在 analysis_tasks 上踩过一次：硬编码 36 项漏了 9 张）。
      clearPackScopedHistorian(DEMO_PACK_ID);

      if (hasCol('field_dictionary', 'pack_id')) {
        del('field_dictionary', 'DELETE FROM field_dictionary WHERE pack_id = ?', DEMO_PACK_ID);
      } else {
        del('field_dictionary', `DELETE FROM field_dictionary WHERE field_code IN
          ('rm_fcc_slurry_feed_qty','rm_fuel_gas_consumption_qty','util_grid_electricity_qty',
           'util_steam_consumption_qty','prod_needle_coke_output_qty','prod_light_hc_output_qty')`);
      }
    });
    const synthetic = this.clearSyntheticSeedData();
    for (const [table, count] of Object.entries(synthetic.removed)) {
      removed[table] = (removed[table] || 0) + count;
    }
    // 合成包完成后再提交内置演示清理，避免 J82 这类高危清除在第二段失败时先留下半清状态。
    tx();

    return {
      pack_id: DEMO_PACK_ID,
      cleared_at: new Date().toISOString(),
      removed,
      summary: this.needleCokeSummary(),
    };
  }

  /**
   * V6.5 S6: 按演示包边界清理 seed-factory 生成的数据。
   *
   * canonical observation 表受 v66 exact-schema 保护，不能追加 pack_id；这两张表
   * 通过 historian_import_batches 的回执关系清理。其余 V6.5 产物必须走统一
   * pack_id/data_origin 标记，子表先删、父表后删，避免留下可继续被能力门消费的孤儿。
   */
  clearSyntheticSeedData(packId: string = V65_SYNTHETIC_PACK_ID): DemoDataClearResult {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(packId)) throw new Error('演示包 pack_id 不合法');
    const db = getDatabase();
    const removed: Record<string, number> = {};
    const tableExists = (table: string): boolean => !!db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?"
    ).get(table);
    const columns = (table: string): Set<string> => tableExists(table)
      ? new Set((db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all() as Array<{ name: string }>).map(row => row.name))
      : new Set<string>();
    const has = (table: string, column: string): boolean => columns(table).has(column);
    const ident = (table: string): string => `"${table.replace(/"/g, '""')}"`;
    const addRemoved = (table: string, count: number): void => {
      if (count > 0) removed[table] = (removed[table] || 0) + count;
    };
    const deleteWhere = (table: string, where: string, ...params: unknown[]): void => {
      if (!tableExists(table)) return;
      addRemoved(table, Number(db.prepare(`DELETE FROM ${ident(table)} WHERE ${where}`).run(...params).changes || 0));
    };
    /**
     * 单条 SQL 能绑定的参数上限。两条硬约束（2026-08-16 在本仓库实测）：
     *   ① SQLite 编译常量 `SQLITE_MAX_VARIABLE_NUMBER` = 32766，超一个即 `too many SQL variables`；
     *   ② `stmt.run(...values)` 的实参展开在 V8 上于 12.5 万~15 万之间抛
     *      `RangeError: Maximum call stack size exceeded`。
     * 交付规模的演示包有 216312 条 historian_observations，两条线全撞——「一键清除演示数据」
     * 在任何真实规模的库上从来没有跑通过。因此所有 id 列表一律分块，不假设"够小"。
     * 取 900 而不是贴着 32766：老 SQLite 构建的默认上限是 999，留余量比压榨批大小重要。
     */
    const ID_CHUNK = 900;
    const chunked = <T>(values: readonly T[]): T[][] => {
      const out: T[][] = [];
      for (let offset = 0; offset < values.length; offset += ID_CHUNK) {
        out.push(values.slice(offset, offset + ID_CHUNK));
      }
      return out;
    };
    const deleteIn = (table: string, column: string, values: readonly unknown[], extraWhere?: string): void => {
      if (!tableExists(table) || values.length === 0 || !has(table, column)) return;
      for (const chunk of chunked(values)) {
        const placeholders = chunk.map(() => '?').join(',');
        const where = `${ident(column)} IN (${placeholders})${extraWhere ? ` AND ${extraWhere}` : ''}`;
        deleteWhere(table, where, ...chunk);
      }
    };
    /** 分块版 `SELECT DISTINCT col WHERE match IN (...)`，与 deleteIn 受同一组上限约束。 */
    const selectIn = (table: string, column: string, matchColumn: string, values: readonly unknown[]): unknown[] => {
      if (!tableExists(table) || values.length === 0 || !has(table, column) || !has(table, matchColumn)) return [];
      const seen = new Set<unknown>();
      for (const chunk of chunked(values)) {
        const rows = db.prepare(`SELECT DISTINCT ${ident(column)} AS value FROM ${ident(table)}
          WHERE ${ident(matchColumn)} IN (${chunk.map(() => '?').join(',')})`).all(...chunk) as Array<{ value: unknown }>;
        for (const row of rows) if (row.value !== null && row.value !== undefined) seen.add(row.value);
      }
      return [...seen];
    };
    const deleteForeignKeyChildren = (parentTable: string, parentColumn: string, values: readonly unknown[]): void => {
      if (!tableExists(parentTable) || values.length === 0) return;
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>;
      for (const { name: childTable } of tables) {
        const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${ident(childTable)})`).all() as Array<{ table: string; from: string; to: string }>;
        for (const foreignKey of foreignKeys) {
          if (foreignKey.table === parentTable && foreignKey.to === parentColumn) {
            deleteIn(childTable, foreignKey.from, values);
          }
        }
      }
    };
    const collect = (table: string, column: string, ...args: unknown[]): unknown[] => {
      const where = typeof args[0] === 'string' ? String(args.shift()) : 'pack_id=?';
      const params = args;
      if (!tableExists(table) || !has(table, column)) return [];
      const rows = db.prepare(`SELECT ${ident(column)} AS value FROM ${ident(table)} WHERE ${where}`).all(...params) as Array<{ value: unknown }>;
      return rows.map(row => row.value).filter(value => value !== null && value !== undefined);
    };
    const marked = (table: string): boolean => has(table, 'pack_id');
    const deleteMarked = (table: string): void => {
      if (marked(table)) deleteWhere(table, 'pack_id=?', packId);
    };

    /**
     * J82：任务子表不能只按 pack_id 删除。
     *
     * seed-factory 早期版本给任务结果值等表漏写了 pack_id；这些行仍然有明确的
     * analysis_tasks 外键血缘，若只删标记行就会在删除任务时撞 FK，或在关闭 FK 的
     * 诊断副本里留下孤儿。这里按当前 schema 扫描直接指向 analysis_tasks 的外键，
     * 在已知显式子表清理之后补删合成任务的残余引用；正式任务删除路径仍由 J76
     * 的 task-cascade-policy 负责，不改变客户数据的 C1 语义。
     */
    const clearSyntheticTaskReferences = (taskIds: readonly unknown[]): void => {
      if (taskIds.length === 0 || !tableExists('analysis_tasks')) return;
      const tables = db.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
      ).all() as Array<{ name: string }>;
      // 任何带 BEFORE DELETE + RAISE(ABORT) 的表都属于不可篡改边界；合成任务若
      // 意外挂上未标记的正式证据，应让清除失败并保留证据，而不是在通用补删里绕过它。
      const protectedDeleteTables = new Set(
        (db.prepare("SELECT DISTINCT tbl_name AS name, sql FROM sqlite_master WHERE type='trigger' AND sql IS NOT NULL")
          .all() as Array<{ name: string; sql: string }>)
          .filter(row => /BEFORE\s+DELETE\s+ON/i.test(row.sql) && /RAISE\s*\(\s*ABORT/i.test(row.sql))
          .map(row => row.name),
      );
      const covered = new Set<string>();
      for (const { name: childTable } of tables) {
        if (protectedDeleteTables.has(childTable)) continue;
        let foreignKeys: Array<{ table: string; from: string; to: string | null }>;
        try {
          foreignKeys = db.prepare(`PRAGMA foreign_key_list(${ident(childTable)})`).all() as typeof foreignKeys;
        } catch { continue; }
        for (const fk of foreignKeys) {
          if (fk.table !== 'analysis_tasks' || (fk.to !== 'id' && fk.to !== null)) continue;
          const key = `${childTable}.${fk.from}`;
          if (covered.has(key)) continue;
          covered.add(key);
          // 合成任务及其直接事实均属于演示包删除范围；即使历史行缺 pack_id，
          // 任务外键仍是足够精确的血缘边界。
          deleteIn(childTable, fk.from, taskIds);
        }
      }
      // 没有声明 FK 的历史任务列沿用 J76 的明确处置语义。
      for (const entry of DECLARED_TASK_COLUMNS) {
        if (!tableExists(entry.table) || !has(entry.table, entry.column)) continue;
        if (protectedDeleteTables.has(entry.table)) continue;
        if (covered.has(`${entry.table}.${entry.column}`)) continue;
        if (entry.action === 'delete') {
          deleteIn(entry.table, entry.column, taskIds);
        } else {
          for (const chunk of chunked(taskIds)) {
            const placeholders = chunk.map(() => '?').join(',');
            const result = db.prepare(
              `UPDATE ${ident(entry.table)} SET ${ident(entry.column)}=NULL WHERE ${ident(entry.column)} IN (${placeholders})`,
            ).run(...chunk);
            addRemoved(`${entry.table}:detached`, Number(result.changes || 0));
          }
        }
      }
      // R13/R14 历史库曾有直接 task_id 但无 FK 的驳回来源；其归属是合成任务事实，
      // 在任务本身删除前先摘掉，避免老库开启 foreign_keys 后出现隐藏阻断。
      deleteIn('constraint_rule_rejection_sources', 'task_id', taskIds);
    };

    const tx = db.transaction(() => {
      const importBatchIds = collect('historian_import_batches', 'batch_id', 'pack_id=?', packId);
      const windowIds = collect('steady_state_windows', 'window_id', 'pack_id=?', packId);
      const batchIds = collect('production_batches', 'id', 'pack_id=?', packId);
      const taskIds = collect('analysis_tasks', 'id', 'pack_id=?', packId);
      const lineageIds = collect('data_lineage_records', 'id', 'pack_id=?', packId);
      const runIds = collect('economic_calculation_runs', 'id', 'pack_id=?', packId);
      const modelIds = collect('ml_model_registry', 'id', 'pack_id=?', packId);
      const candidateIds = collect('model_training_candidates', 'id', 'pack_id=?', packId);
      const trainingRunIds = collect('model_training_runs', 'id', 'pack_id=?', packId);
      const trainingSnapshotIds = collect('ml_training_snapshots', 'snapshot_id', 'pack_id=?', packId);
      const cycleIds = collect('operation_cycles', 'cycle_id', 'pack_id=?', packId);
      const rawMaterialIds = collect('task_raw_materials', 'id', 'pack_id=?', packId);
      const bookIds = collect('econ_price_books', 'id', 'pack_id=?', packId);
      const itemCodes = collect('econ_items', 'item_code', 'pack_id=?', packId);
      const historianMappingIds = collect('historian_tag_mappings', 'id', 'pack_id=?', packId);
      // V6.7 H2：`created_by_name` 是人读的「创建人」列，种子工厂已由内部标记改写成
      // 「演示种子账号」（见 src/tools/seed-factory/service.ts 的 DEMO_ACTOR）。这里两种都收，
      // 既能清掉历史行，也能清掉新种子写的行——**清理条件只放宽不收窄**，漏清比误清更糟。
      const syntheticProfileIds = collect('source_profiles', 'profile_id',
        '(applicable_scope=? OR created_by_name=? OR created_by_name=?)',
        'V6.5 SYNTHETIC_DEMO', V65_SYNTHETIC_MARKER, V65_SYNTHETIC_DISPLAY_ACTOR);
      // 沉淀草稿（R13/R14）的血缘挂在关联表上，规则表本身没有 pack_id。必须在删除演示建议
      // **之前**记下"引用了演示建议的草稿"，删完就再也查不到这层关系了。
      const packRecommendationIds = [...new Set<unknown>([
        ...collect('recommendations', 'id', 'pack_id=?', packId),
        ...selectIn('recommendations', 'id', 'task_id', taskIds),
      ])];
      const draftRuleIdsTouchingPack = selectIn(
        'constraint_rule_rejection_sources', 'rule_id', 'recommendation_id', packRecommendationIds,
      );

      // 经济运行与证据/闭环子表。
      deleteIn('economic_calculation_lines', 'run_id', runIds);
      deleteIn('batch_economic_results', 'batch_id', batchIds);
      deleteIn('batch_economic_results', 'actual_run_id', runIds);
      deleteIn('batch_economic_results', 'estimated_run_id', runIds);
      deleteIn('batch_economic_results', 'scenario_run_id', runIds);
      deleteMarked('econ_calc_snapshots');
      deleteMarked('economic_calculation_runs');
      deleteMarked('production_evidence_snapshots');

      deleteMarked('execution_feedbacks');
      deleteMarked('recommendations');
      deleteMarked('task_field_mappings');
      // 六层任务事实（区 → 工段 → 装置 → 过程值）：这四张表**没有 pack_id 列**，也**没有
      // ON DELETE CASCADE**（实测四条外键全是 `NO ACTION`），此前从未出现在清理清单里。
      // 之所以一直没暴露，是因为合成语料以前不给已标记任务建层级——层级行只属于内置演示
      // 任务（未标记），删已标记任务碰不到它们。R41 让 `fillTaskFromWindowStats()` 为 35 个
      // 证据候选补齐事实后，已标记任务也有了层级行（实测 task_device_areas 106→372），
      // `deleteMarked('analysis_tasks')` 当场 `FOREIGN KEY constraint failed`。
      // 删除顺序必须是子→父：过程值引用装置与工段，装置引用工段，工段引用区。
      // 这四张正是 `historian-import-service.fillTaskFromWindowStats()` 会写的全部表，
      // 不多删也不少删（`task_stage_result_values` 等由各自入口写，不在这条路径上）。
      deleteIn('task_process_metric_values', 'task_id', taskIds);
      deleteIn('task_process_units', 'task_id', taskIds);
      deleteIn('task_process_stages', 'task_id', taskIds);
      deleteIn('task_device_areas', 'task_id', taskIds);
      deleteIn('case_reviews', 'linked_task_id', taskIds);
      deleteIn('golden_batches', 'task_id', taskIds);
      deleteIn('task_raw_material_metric_values', 'task_raw_material_id', rawMaterialIds);
      deleteMarked('task_raw_material_metric_values');
      // J82：历史 seed-factory 行可能没有 pack_id，但 task_id 仍精确落在本包任务上。
      deleteIn('task_product_result_values', 'task_id', taskIds);
      deleteMarked('task_product_result_values');
      deleteMarked('task_raw_materials');

      deleteMarked('prediction_observations');
      deleteMarked('ml_prediction_results');
      deleteMarked('pred_bias_state');
      deleteMarked('ml_lineage_consumptions');
      deleteIn('ml_lineage_consumptions', 'snapshot_id', trainingSnapshotIds);
      deleteMarked('ml_pool_samples');
      deleteMarked('ml_training_snapshots');
      deleteMarked('model_qualifications');
      deleteMarked('model_validation_runs');
      deleteIn('ml_model_cards', 'model_registry_id', modelIds);
      deleteIn('model_deployment_history', 'model_registry_id', modelIds);
      deleteMarked('ml_model_registry');
      deleteIn('model_training_runs', 'id', trainingRunIds);
      deleteIn('model_training_runs', 'candidate_id', candidateIds);
      deleteMarked('model_training_candidates');

      clearSyntheticTaskReferences(taskIds);

      // analysis_tasks 的其余子表已先处理，随后才允许删除任务本身。
      deleteMarked('analysis_tasks');
      deleteIn('execution_feedbacks', 'task_id', taskIds);
      deleteIn('recommendations', 'task_id', taskIds);

      // canonical observation 通过 import receipt 反向清理；若仍被其他回执引用则保留。
      // 已裁决冲突是不可改写的历史证据；仅由共享贡献重判维护当前 OPEN 队列。
      for (const batchId of importBatchIds) removeReceiptContribution(db, Number(batchId));
      deleteIn('historian_observation_sources', 'batch_id', importBatchIds);
      deleteIn('batch_process_windows', 'steady_state_window_id', windowIds);
      deleteIn('label_pairings', 'window_id', windowIds);
      deleteIn('historian_import_mapping_receipts', 'batch_id', importBatchIds);
      deleteIn('historian_mapping_exceptions', 'import_batch_id', importBatchIds);
      deleteForeignKeyChildren('steady_state_windows', 'window_id', windowIds);
      deleteMarked('steady_state_windows');
      deleteForeignKeyChildren('historian_import_batches', 'batch_id', importBatchIds);
      deleteMarked('historian_import_batches');

      deleteMarked('data_lineage_records');
      deleteIn('data_lineage_records', 'id', lineageIds);
      deleteMarked('batch_process_windows');
      deleteIn('batch_process_windows', 'batch_id', batchIds);
      deleteMarked('batch_material_links');
      deleteIn('batch_material_links', 'batch_id', batchIds);
      deleteMarked('material_lots');
      deleteForeignKeyChildren('production_batches', 'id', batchIds);
      deleteMarked('production_batches');

      deleteMarked('cp_cluster_labels');
      deleteMarked('causal_edges');
      deleteMarked('feature_lineage');
      deleteMarked('expert_experiences');
      deleteMarked('distillation_corpus');
      deleteMarked('cycle_features');
      deleteMarked('operation_cycles');
      deleteMarked('quality_lag_configs');
      deleteMarked('label_pairings');
      // source-profile 治理表没有统一 pack_id，但 S6 生成器用唯一作用域/创建者标记；先拆子表再允许删除旧 exact 映射。
      deleteIn('historian_mapping_exceptions', 'profile_id', syntheticProfileIds);
      deleteIn('source_mapping_revision_governance', 'profile_id', syntheticProfileIds);
      deleteIn('source_profile_operations', 'profile_id', syntheticProfileIds);
      deleteIn('source_profile_mappings', 'profile_id', syntheticProfileIds);
      deleteIn('source_profile_mappings', 'legacy_mapping_id', historianMappingIds);
      deleteIn('source_profile_mapping_revisions', 'profile_id', syntheticProfileIds);
      deleteIn('source_profiles', 'profile_id', syntheticProfileIds);
      deleteForeignKeyChildren('historian_tag_mappings', 'id', historianMappingIds);
      deleteMarked('historian_tag_mappings');

      // 价格与经济字典是演示包边界的一部分；batch_economic_results 不加标记列，已按批次/运行反向删除。
      deleteMarked('econ_prices');
      deleteIn('econ_field_links', 'item_code', itemCodes);
      deleteMarked('econ_field_links');
      deleteMarked('econ_items');
      deleteMarked('econ_price_books');
      deleteMarked('field_dictionary');
      deleteMarked('ml_readiness_configuration');
      // V6.5 R28：演示包为产品质量四项补了工业限值（否则证据快照的安全维恒被短路成
      // NO_LIMIT_DEFINED）。这些限值带 pack_id，必须跟着演示包一起清掉，否则清除后
      // 用户库里会留下四条来路不明的安全限值——S6 的 pack_id 残留探针已证实。
      deleteMarked('industrial_limits');

      // 驳回沉淀草稿（V6.5 R13/R14）：constraint_rules 没有 pack_id，也没有 data_origin，
      // 之前完全不在清除边界内——演示建议删光后，草稿规则会永久留在规则中心当残渣，
      // 而 S6 的 pack_id / data_origin 残留探针结构上看不见它。
      // ① 先摘掉建议已不存在的来源行：正常路径由 FK ON DELETE CASCADE 做掉（含
      //    clearNeedleCokeDemoData 前一段删掉的内置演示建议），老库未开 FK 时这里兜底；
      // ② 再删掉「曾引用演示建议、且现在一条来源都不剩」的自动草稿。判据与
      //    ruleRepository.liveDraftRuleIds() 同源：没有来源的草稿就是死草稿。
      //    混合来源的草稿仍有真实驳回撑着，来源行不空 → 不删。
      if (tableExists('constraint_rule_rejection_sources') && tableExists('recommendations')) {
        deleteWhere('constraint_rule_rejection_sources', 'recommendation_id NOT IN (SELECT id FROM recommendations)');
      }
      deleteIn('constraint_rules', 'id', draftRuleIdsTouchingPack,
        `source='auto_from_rejection' AND NOT EXISTS (
           SELECT 1 FROM constraint_rule_rejection_sources s WHERE s.rule_id = "constraint_rules".id)`);

      // seed-factory 只创建这四个隔离账号；删除其授权即可，保留账号本身不影响生产数据外键。
      if (tableExists('users')) {
        const userIds = (db.prepare(`SELECT id FROM users WHERE username IN
          ('v65_model_validator','v65_process_engineer','v65_operator','v65_quality_reviewer')`).all() as Array<{ id: number }>).map(row => row.id);
        deleteIn('governance_acl_grants', 'user_id', userIds);
        deleteIn('user_access_scopes', 'user_id', userIds);
      }
    });
    tx();

    return {
      pack_id: packId,
      cleared_at: new Date().toISOString(),
      removed,
      summary: this.needleCokeSummary(),
    };
  }

  private countCanonicalHistorianFacts(packId: string, dataOrigin?: string): number {
    const db = getDatabase();
    const receipts = db.prepare(`SELECT b.batch_id,b.process_code,b.time_from,b.time_to
      FROM historian_import_batches b JOIN process_defs p ON p.process_code=b.process_code
      WHERE b.pack_id=?${dataOrigin ? ' AND b.data_origin=?' : ''}
      ORDER BY b.process_code,b.batch_id`).all(...(dataOrigin ? [packId, dataOrigin] : [packId])) as Array<{
        batch_id: number; process_code: string | null; time_from: string | null; time_to: string | null;
      }>;
    const counted = new Set<string>();
    for (const receipt of receipts) {
      if (!receipt.process_code) continue;
      const reader = createProcessHistorianReader(db, { processCode: receipt.process_code, purpose: 'display' });
      let cursor: string | undefined;
      do {
        const page = reader.readReceiptContribution({
          batchId: Number(receipt.batch_id), start: receipt.time_from || undefined,
          end: receipt.time_to || undefined, pageSize: 1000, cursor,
        });
        for (const point of page.points) {
          if (!point.sources.some(source => source.receiptId === Number(receipt.batch_id))) continue;
          counted.add(`${receipt.process_code}\u0000${point.fieldCode}\u0000${point.sampledAt}`);
        }
        if (page.hasMore && !page.nextCursor) throw new Error('HISTORIAN_SUMMARY_CURSOR_MISSING');
        cursor = page.nextCursor || undefined;
        if (!page.hasMore) break;
      } while (cursor);
    }
    return counted.size;
  }

  needleCokeSummary(): Record<string, number> {
    const db = getDatabase();
    const count = (sql: string, ...params: unknown[]): number => {
      try { return Number((db.prepare(sql).get(...params) as { n: number }).n || 0); }
      catch { return 0; }
    };
    return {
      // 兼容 renderer 的统计属性名；数量来自 display 读口，并按目标回执来源去重。
      historian_batches: count('SELECT COUNT(*) AS n FROM historian_import_batches WHERE pack_id = ?', DEMO_PACK_ID),
      historian_samples: this.countCanonicalHistorianFacts(DEMO_PACK_ID),
      steady_state_windows: count('SELECT COUNT(*) AS n FROM steady_state_windows WHERE pack_id = ?', DEMO_PACK_ID),
      econ_items: count("SELECT COUNT(*) AS n FROM econ_items WHERE pack_id='builtin-needle-coke-demo'"),
      field_links: count("SELECT COUNT(*) AS n FROM econ_field_links WHERE pack_id='builtin-needle-coke-demo'"),
      price_books: count("SELECT COUNT(*) AS n FROM econ_price_books WHERE name='针状焦演示账套（虚构）'"),
      demo_tasks: count("SELECT COUNT(*) AS n FROM analysis_tasks WHERE task_source='system_demo_seed'"),
      scaleup_projects: count("SELECT COUNT(*) AS n FROM scaleup_projects WHERE name='针状焦三级放大演示项目'"),
      sop_documents: count("SELECT COUNT(*) AS n FROM sop_documents WHERE title='针状焦黄金批次演示 SOP'"),
      knowledge_docs: count("SELECT COUNT(*) AS n FROM local_knowledge_docs WHERE title LIKE '针状焦演示%'"),
      corpus_entries: count("SELECT COUNT(*) AS n FROM distillation_corpus WHERE corpus_uuid LIKE 'demo-corpus-needle-coke-%'"),
      // V6.7 J82：V6.5 合成包与内置演示共用同一状态口径；pack_id/data_origin
      // 双标记缺一不可，避免把客户导入的同名工艺包误报成演示数据。
      synthetic_tasks: count(
        'SELECT COUNT(*) AS n FROM analysis_tasks WHERE pack_id=? AND data_origin=?',
        V65_SYNTHETIC_PACK_ID, V65_SYNTHETIC_ORIGIN,
      ),
      synthetic_historian_batches: count(
        'SELECT COUNT(*) AS n FROM historian_import_batches WHERE pack_id=? AND data_origin=?',
        V65_SYNTHETIC_PACK_ID, V65_SYNTHETIC_ORIGIN,
      ),
      synthetic_historian_samples: this.countCanonicalHistorianFacts(V65_SYNTHETIC_PACK_ID, V65_SYNTHETIC_ORIGIN),
      synthetic_steady_state_windows: count(
        'SELECT COUNT(*) AS n FROM steady_state_windows WHERE pack_id=? AND data_origin=?',
        V65_SYNTHETIC_PACK_ID, V65_SYNTHETIC_ORIGIN,
      ),
      synthetic_evidence_snapshots: count(
        'SELECT COUNT(*) AS n FROM production_evidence_snapshots WHERE pack_id=? AND data_origin=?',
        V65_SYNTHETIC_PACK_ID, V65_SYNTHETIC_ORIGIN,
      ),
    };
  }
}

export const demoDataService = new DemoDataService();
