/**
 * 迁移 v86：V6.4 X2 —— 图谱节点位号唯一约束（含 NULL 工艺分支）+ 清理完全重复的失活行。
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出。登记项由 `./registry.ts` 汇总，本模块不自行注册。
 *
 * 根因：`cp_graph_nodes` 从来没有 `(process_code, node_code)` 的唯一约束，某条写入路径
 * 因此重复插入过完全相同的行（实机 4 行：`反应器 R-01` ×2、`进料口-3 F-03` ×2，
 * `process_code` 均为 NULL）。
 *
 * ⚠ SQLite 的 NULL 语义是本迁移的关键：普通 `UNIQUE(process_code, node_code)` 在
 * `process_code IS NULL` 时**根本不生效**（NULL 互不相等），加了约束这 4 行照样能再进来——
 * 那就等于没修。故用表达式索引 `COALESCE(process_code, '<无工艺>')` 把 NULL 归一为哨兵值
 * 参与唯一性判定。
 *
 * ⚠ 约束的键是**整行身份**（工艺 + 位号 + 节点类型 + 显示名），不是仅 (工艺, 位号)。
 * 登记的缺陷形态是"**完全重复行**"（`反应器 R-01` ×2、`进料口-3 F-03` ×2，同名同类型同位号），
 * 而仅按 (工艺, 位号) 唯一会打掉一条既有且**有意**的写入路径：内置针状焦拓扑重播时，
 * 节点先以 `process_code = NULL` 插入、随后才回填 `needle_coke`（见 `resetBuiltinGraphTopology`），
 * 插入那一刻全部落在同一个"无工艺"桶里；S53 用例正是断言这条路径必须走得通。
 * 收窄到整行身份既堵住了登记的重复行，又不去禁止"两个确实不同的节点碰巧共用一个位号字符串"。
 *
 * ⚠ 约束**只作用于活跃行**（`is_active = 1`）。位号在装置内唯一说的是"同时只能有一个活的
 * R-101"，而不是"这个位号历史上只能出现一次"：删掉 R-101 之后重建同名节点是正常运维动作，
 * 把失活行也纳入唯一性会把这条正常路径堵死。被登记的那 4 行本身是失活行，它们的问题是
 * **完全重复**（同工艺同位号同名同类型），不是"失活行不该重名"——所以下面单独清理，
 * 而不是靠扩大约束范围去连坐。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { makeLogger } from '../logger';

const log = makeLogger('Migration');
const CONTEXT = '[v86]';
/** NULL 工艺的哨兵值。取一个真实 process_code 不可能取到的字面量。 */
export const NODE_UNIQUE_NULL_SENTINEL = '<无工艺>';
export const NODE_UNIQUE_INDEX_NAME = 'idx_cp_graph_nodes_process_code_unique';

function migrateV86NodeCodeUnique(db: Database.Database): void {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cp_graph_nodes'").get();
  if (!table) {
    // 老库升级链里该表由 legacy-baseline 建；停在更早版本的 fixture 可能还没有它。
    // 纯加索引的包，缺表即无事可做，跳过（成例 v47/v84）。
    return;
  }
  const columns = new Set((db.prepare("SELECT name FROM pragma_table_info('cp_graph_nodes')")
    .all() as Array<{ name: string }>).map(c => c.name));
  // 本包是**纯加索引**：任何一个索引所需的列没到位，就没有可建之物。老库升级链（M4 的
  // v1/v2 fixture）里 `node_code` / `process_code` / `is_active` 由 legacy-baseline 后段
  // ALTER 补出，停在更早版本的历史库确实还没有它们。缺列即跳过，而不是把整条 v1→LATEST
  // 升级链卡死在这里（成例 v47/v84）——fail-closed 该守的是"该建没建成"，不是"本就无事可做"。
  for (const needed of ['node_id', 'node_code', 'process_code', 'is_active']) {
    if (!columns.has(needed)) {
      log.info(`${CONTEXT} cp_graph_nodes 缺列 ${needed}（老库升级路径），跳过位号唯一索引`);
      return;
    }
  }

  // ① 只有无边、无周期引用的重复失活行才可清理。v78 补表的旧库没有实体外键，
  //    不能指望 DELETE 失败来保护周期；同名设备也不能代替原节点承接历史记录。
  const hasCycles = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='operation_cycles' COLLATE NOCASE"
  ).get();
  const protectCycles = hasCycles
    ? 'AND NOT EXISTS (SELECT 1 FROM operation_cycles c WHERE c.node_id = n.node_id)'
    : '';
  const duplicates = db.prepare(`
    SELECT n.node_id
      FROM cp_graph_nodes n
      JOIN (
        SELECT COALESCE(process_code, ?) AS pc, node_code, node_type, display_name,
               MIN(node_id) AS keep_id, COUNT(*) AS n
          FROM cp_graph_nodes
         WHERE is_active = 0 AND node_code IS NOT NULL AND TRIM(node_code) <> ''
         GROUP BY COALESCE(process_code, ?), node_code, node_type, display_name
        HAVING COUNT(*) > 1
      ) d
        ON COALESCE(n.process_code, ?) = d.pc AND n.node_code = d.node_code
       AND n.node_type = d.node_type AND n.display_name = d.display_name
     WHERE n.is_active = 0 AND n.node_id <> d.keep_id
       AND NOT EXISTS (SELECT 1 FROM cp_graph_edges e WHERE e.from_node = n.node_id OR e.to_node = n.node_id)
       ${protectCycles}
  `).all(NODE_UNIQUE_NULL_SENTINEL, NODE_UNIQUE_NULL_SENTINEL, NODE_UNIQUE_NULL_SENTINEL) as Array<{ node_id: string }>;
  if (duplicates.length) {
    const del = db.prepare('DELETE FROM cp_graph_nodes WHERE node_id = ?');
    for (const row of duplicates) del.run(row.node_id);
    log.info(`${CONTEXT} 已清理 ${duplicates.length} 个完全重复且无边或周期引用的失活节点`);
  }

  // ② 建唯一索引前先确认活跃行没有冲突。有冲突就响亮失败——静默把冲突行改掉
  //    等于替用户决定"哪一个 R-101 才是真的"，那不是迁移该做的判断。
  const conflicts = db.prepare(`
    SELECT COALESCE(process_code, ?) AS pc, node_code, COUNT(*) AS n
      FROM cp_graph_nodes
     WHERE is_active = 1 AND node_code IS NOT NULL AND TRIM(node_code) <> ''
     GROUP BY COALESCE(process_code, ?), node_code, node_type, display_name
    HAVING COUNT(*) > 1
  `).all(NODE_UNIQUE_NULL_SENTINEL, NODE_UNIQUE_NULL_SENTINEL) as Array<{ pc: string; node_code: string; n: number }>;
  if (conflicts.length) {
    throw new MigrationError(
      `${CONTEXT} 活跃图谱节点存在重复位号，无法建立唯一约束：`
      + conflicts.map(c => `${c.pc}/${c.node_code}×${c.n}`).join('、')
      + '。请先在工艺组态里把重复位号改名或停用其中一个，再重启。',
    );
  }

  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${NODE_UNIQUE_INDEX_NAME}
    ON cp_graph_nodes (COALESCE(process_code, '${NODE_UNIQUE_NULL_SENTINEL}'), node_code, node_type, display_name)
    WHERE is_active = 1 AND node_code IS NOT NULL AND TRIM(node_code) <> ''`);

  const created = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type='index' AND name=?"
  ).get(NODE_UNIQUE_INDEX_NAME);
  if (!created) throw new MigrationError(`${CONTEXT} ${NODE_UNIQUE_INDEX_NAME} 建立失败`);
}

export const migration: VersionedMigration = {
  version: 86,
  label: 'V6.4 X2：图谱节点位号唯一约束（NULL 工艺归一为哨兵值）+ 清理完全重复的失活行',
  statements: [],
  run: migrateV86NodeCodeUnique,
};

/** 测试专用：直接在给定库上执行本迁移体。 */
export function migrateV86ForTest(db: Database.Database): void {
  migrateV86NodeCodeUnique(db);
}

export const V86_REVERSE_SQL: string[] = [`DROP INDEX IF EXISTS ${NODE_UNIQUE_INDEX_NAME}`];
