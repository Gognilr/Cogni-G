/**
 * 迁移 v47：V6.0 F1 合包：批次最小集 4 表 + analysis_tasks 4 列 + 归宿列 + 协调 2 表 + 工厂日历
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { makeLogger } from '../logger';

const log = makeLogger('Migration');

/**
 * v47 ⚑ 欠账清偿：给 `data_lineage_records.batch_id` 补回 → `production_batches(id)` 外键。
 *
 * SQLite 无 `ALTER TABLE ADD CONSTRAINT`，只能建表重建法（12 步法的事务内变体）：
 *   零孤儿预检 → 建新表（新 DDL 含 FK）→ 逐列 INSERT SELECT（保 id、保全部列值）→
 *   DROP 旧表 → RENAME 新表 → 重建索引 → 行数/FK 双核对。
 *
 * 几处必须成立的前提（已逐条核实）：
 *  · 无任何表以 FK 引用 data_lineage_records（data_transformations / data_usage_links 均为裸列），
 *    故 foreign_keys=ON 下 DROP 旧表不会触发子表违例，也无需关 PRAGMA（PRAGMA 在事务内为 no-op）。
 *  · 该表无触发器；两条既有索引（entity / import_batch）在重建后显式补回，并按 §17 加 batch/source 两条。
 *  · 零孤儿预检采「非空即中止」（成例 v43）：production_batches 此刻必为空表，任何非空 batch_id
 *    都是孤儿；与其静默 NULL 掉用户数据，不如整包回滚 + 明确报错（迁移失败不推进 user_version）。
 */
function migrateV47AddLineageBatchFk(db: Database.Database): void {
  // 前置父表齐备才重建：老 fixture 升级链（M4 的 v1/v2 库）里 data_lineage_records 的既有
  // 外键父表尚未建出，foreign_keys=ON 下往子表插数据会直接 "no such table" 整包炸掉。
  // 缺前置时跳过重建（该库此刻也没有批次数据可关联），待宿主表齐备后由后续包补。
  const tableExists = (name: string): boolean =>
    !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name);
  for (const parent of ['data_lineage_records', 'historian_import_batches', 'field_dictionary', 'production_batches']) {
    if (!tableExists(parent)) {
      log.info(`[v47] 前置表 ${parent} 缺席，跳过 data_lineage_records.batch_id 外键重建（老库升级路径）`);
      return;
    }
  }

  const already = (db.prepare('PRAGMA foreign_key_list(data_lineage_records)').all() as Array<{
    table: string; from: string;
  }>).some(f => f.table === 'production_batches' && f.from === 'batch_id');
  if (already) return; // 幂等：存量库回退 user_version 重迁时不重复重建

  const orphan = (db.prepare(
    `SELECT COUNT(*) AS n FROM data_lineage_records
      WHERE batch_id IS NOT NULL
        AND batch_id NOT IN (SELECT id FROM production_batches)`
  ).get() as { n: number }).n;
  if (orphan > 0) {
    throw new MigrationError(
      `[v47] data_lineage_records 存在 ${orphan} 行 batch_id 未指向 production_batches(id)，` +
      '补 FK 会静默丢弃该关联，已中止。请先把这些批次标识实体化进 production_batches（或清空该列）后重启。'
    );
  }

  const nBefore = (db.prepare('SELECT COUNT(*) AS n FROM data_lineage_records').get() as { n: number }).n;

  db.exec(`CREATE TABLE _v47_data_lineage_records_new (
    id TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    field_code TEXT,
    value_kind TEXT NOT NULL CHECK(value_kind IN ('OBSERVED','CALCULATED','PREDICTED','SIMULATED','RECOMMENDED','ASSUMED')),
    acquisition_source TEXT NOT NULL CHECK(acquisition_source IN ('FILE','MANUAL','INTERNAL')),
    verification_status TEXT NOT NULL CHECK(verification_status IN ('UNVERIFIED','VERIFIED','APPROVED')),
    quality_grade TEXT NOT NULL CHECK(quality_grade IN ('A','B','C','BLOCKED')),
    source_system TEXT,
    source_tag TEXT,
    source_record_id TEXT,
    source_file_sha256 TEXT,
    source_locator TEXT,
    import_batch_id INTEGER,
    source_declared_by TEXT,
    source_declared_at TEXT,
    verified_by TEXT,
    verified_at TEXT,
    verification_note TEXT,
    original_value_json TEXT,
    current_value_json TEXT,
    unit TEXT,
    timestamp TEXT,
    quality_code TEXT,
    batch_id TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    FOREIGN KEY (field_code) REFERENCES field_dictionary(field_code),
    FOREIGN KEY (import_batch_id) REFERENCES historian_import_batches(batch_id),
    FOREIGN KEY (batch_id) REFERENCES production_batches(id),
    CHECK (
      acquisition_source <> 'FILE'
      OR (source_system IS NOT NULL AND source_file_sha256 IS NOT NULL
          AND source_locator IS NOT NULL AND import_batch_id IS NOT NULL
          AND source_declared_by IS NOT NULL AND source_declared_at IS NOT NULL)
    ),
    CHECK (
      acquisition_source <> 'MANUAL'
      OR (verified_by IS NOT NULL AND verified_at IS NOT NULL AND verification_note IS NOT NULL)
    )
  )`);

  const COLS = [
    'id', 'entity_type', 'entity_id', 'field_code', 'value_kind', 'acquisition_source',
    'verification_status', 'quality_grade', 'source_system', 'source_tag', 'source_record_id',
    'source_file_sha256', 'source_locator', 'import_batch_id', 'source_declared_by',
    'source_declared_at', 'verified_by', 'verified_at', 'verification_note',
    'original_value_json', 'current_value_json', 'unit', 'timestamp', 'quality_code',
    'batch_id', 'version', 'created_at',
  ].join(', ');
  db.exec(`INSERT INTO _v47_data_lineage_records_new (${COLS}) SELECT ${COLS} FROM data_lineage_records`);

  db.exec('DROP TABLE data_lineage_records');
  db.exec('ALTER TABLE _v47_data_lineage_records_new RENAME TO data_lineage_records');

  // 索引随旧表一并消失，此处补回（前两条=v46 既有，后两条=DB 清单 §17 必建）
  db.exec(`CREATE INDEX IF NOT EXISTS idx_data_lineage_entity ON data_lineage_records(entity_type, entity_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_data_lineage_import_batch ON data_lineage_records(import_batch_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_lineage_batch ON data_lineage_records(batch_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_lineage_source ON data_lineage_records(source_system, source_record_id)`);

  const nAfter = (db.prepare('SELECT COUNT(*) AS n FROM data_lineage_records').get() as { n: number }).n;
  if (nAfter !== nBefore) {
    throw new MigrationError(`[v47] data_lineage_records 重建后行数 ${nAfter} ≠ 重建前 ${nBefore}`);
  }
}

export const migration: VersionedMigration = {
  // V6.0 F1（Wave 2 地基）：生产批次事实链最小集 + 既有对象归宿列 + 数据协调 2 表 + 工厂日历。
  // 规格源 = DB 改造清单 §5.1–5.4（批次最小集）/ §8（协调）/ §14（analysis_tasks 4 列）/ §17（索引），
  // 工厂日历 DDL 无独立章节，按跃迁书 §G2 + DF1 §3.3 calendar 配置形状落地（G2t 的存储底座）。
  //
  // ⚑ 必办欠账（2026-07-24 V45 裁定）：v46 建血缘/质量表时因父表 production_batches 未建，
  // 暂缓了 data_lineage_records.batch_id / data_quality_events.batch_id → production_batches(id)
  // 两条 FK。本包建完 production_batches 后处理，取舍见下方 ⑥ 段注释（一条建表重建法补回，
  // 一条明确改 app 层约束并说明理由，不静默跳过）。
  version: 47,
  label: 'V6.0 F1 合包：批次最小集 4 表 + analysis_tasks 4 列 + 归宿列 + 协调 2 表 + 工厂日历',
  // DDL 放在 run 内（成例见 v44/v45/v46）而非 statements：框架契约是「run 在 statements
  // **之后**执行」，若把 DDL 留在 statements，run 里的 fkBefore 实测于 DDL 之后 →
  // 全局裁定 2 要求的前后 foreign_key_check 会退化成恒真空转。
  statements: [],
  run: (db) => {
    const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;

    // ── ① 批次最小集 4 表（§5.1–5.4，逐列照抄清单 DDL）──────────────────────
    db.exec(`CREATE TABLE IF NOT EXISTS material_lots (
      id TEXT PRIMARY KEY,
      material_code TEXT NOT NULL,
      material_name TEXT NOT NULL,
      supplier_id TEXT,
      supplier_lot_no TEXT,
      received_at TEXT,
      quantity REAL,
      quantity_unit TEXT,
      storage_location TEXT,
      source_system TEXT,
      source_record_id TEXT,
      quality_grade TEXT,
      created_at TEXT NOT NULL
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_material_lots_code ON material_lots(material_code, received_at)`);

    db.exec(`CREATE TABLE IF NOT EXISTS production_batches (
      id TEXT PRIMARY KEY,
      process_code TEXT NOT NULL,
      batch_type TEXT NOT NULL,
      batch_no TEXT NOT NULL UNIQUE,
      parent_batch_id TEXT,
      start_time TEXT,
      end_time TEXT,
      status TEXT NOT NULL,
      product_code TEXT,
      source_system TEXT,
      source_record_id TEXT,
      data_quality_grade TEXT,
      locked_at TEXT,
      locked_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (parent_batch_id) REFERENCES production_batches(id)
    )`);
    // §17 必建索引
    db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_time ON production_batches(start_time, end_time)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_process ON production_batches(process_code)`);

    db.exec(`CREATE TABLE IF NOT EXISTS batch_material_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT NOT NULL,
      material_lot_id TEXT NOT NULL,
      relation_type TEXT NOT NULL,
      quantity REAL,
      unit TEXT,
      ratio REAL,
      source_type TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES production_batches(id),
      FOREIGN KEY (material_lot_id) REFERENCES material_lots(id)
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_material_links_batch ON batch_material_links(batch_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_material_links_lot ON batch_material_links(material_lot_id)`);

    // steady_state_window_id → steady_state_windows(window_id) / equipment_node_id → cp_graph_nodes(id)：
    // 两张父表均为 legacy 基线表（对所有库先建），本包版本在其后，父表必然存在。
    db.exec(`CREATE TABLE IF NOT EXISTS batch_process_windows (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      process_code TEXT NOT NULL,
      equipment_node_id TEXT,
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      window_type TEXT NOT NULL,
      steady_state_window_id INTEGER,
      confidence REAL,
      alignment_method TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES production_batches(id),
      -- cp_graph_nodes 主键是 node_id TEXT（不是 id），列类型随之为 TEXT
      FOREIGN KEY (equipment_node_id) REFERENCES cp_graph_nodes(node_id),
      FOREIGN KEY (steady_state_window_id) REFERENCES steady_state_windows(window_id)
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_process_windows_batch ON batch_process_windows(batch_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_process_windows_time ON batch_process_windows(window_start, window_end)`);

    // ── ② analysis_tasks 4 列（§14）───────────────────────────────────────────
    // ALTER TABLE ADD COLUMN 无 IF NOT EXISTS，逐列查 table_info 后再加（成例见 v46）。
    // 四列均按 §14 DDL 原样为裸列（不加 REFERENCES）：一是清单 DDL 即权威且未给 FK；
    // 二是 SQLite 的 ALTER TABLE DROP COLUMN 不允许删「被外键定义引用的列」，给 ALTER 加出来的
    // 列挂 FK 会让本包的反向脚本（SM2 串行纪律要求）只能靠重建 analysis_tasks 才能回退。
    // 「生产模式下 production_batch_id 必填」按 §14 属服务层规则（证据门），不是 DB 约束。
    {
      const atCols = new Set(
        (db.prepare('PRAGMA table_info(analysis_tasks)').all() as Array<{ name: string }>).map(c => c.name)
      );
      const addCol = (name: string, ddl: string) => {
        if (!atCols.has(name)) db.exec(`ALTER TABLE analysis_tasks ADD COLUMN ${ddl}`);
      };
      addCol('production_batch_id', 'production_batch_id TEXT');
      addCol('runtime_mode', 'runtime_mode TEXT');
      addCol('evidence_status', 'evidence_status TEXT');
      addCol('data_quality_grade', 'data_quality_grade TEXT');
      db.exec(`CREATE INDEX IF NOT EXISTS idx_analysis_tasks_prod_batch ON analysis_tasks(production_batch_id)`);
    }

    // ── ③ 既有对象归宿列（可行性报告风险 5 裁定：不废弃、不双写，只补关联）────────
    // 同 ② 的理由：ALTER 加出来的关联列取裸列 + 索引，关联完整性由 F4 服务层保证
    // （SQLite DROP COLUMN 不允许删被外键引用的列 → 挂 FK 会让反向脚本不可行）。
    {
      // ⚠ 归宿宿主表可能尚未存在：M4 的 v1/v2 老 fixture 升级链里，这两张表由建表 DDL 阶段
      // 创建，迁移阶段还看不到它们（PRAGMA table_info 对不存在的表返回空数组而非报错，
      // 直接 ALTER 会以 "no such table" 整包炸掉）。宿主表缺席时跳过即可——它随后由
      // db-schema 的 CREATE TABLE 建出（含本列），归宿关联对不存在的对象本就无意义。
      const tableExists = (name: string): boolean =>
        !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(name);

      if (tableExists('batch_lineage_events')) {
        const bleCols = new Set(
          (db.prepare('PRAGMA table_info(batch_lineage_events)').all() as Array<{ name: string }>).map(c => c.name)
        );
        if (!bleCols.has('batch_id')) {
          db.exec(`ALTER TABLE batch_lineage_events ADD COLUMN batch_id TEXT`);
        }
        db.exec(`CREATE INDEX IF NOT EXISTS idx_batch_lineage_events_batch ON batch_lineage_events(batch_id)`);
      }

      if (tableExists('golden_batches')) {
        const gbCols = new Set(
          (db.prepare('PRAGMA table_info(golden_batches)').all() as Array<{ name: string }>).map(c => c.name)
        );
        if (!gbCols.has('production_batch_id')) {
          db.exec(`ALTER TABLE golden_batches ADD COLUMN production_batch_id TEXT`);
        }
        db.exec(`CREATE INDEX IF NOT EXISTS idx_golden_batches_prod_batch ON golden_batches(production_batch_id)`);
      }
    }

    // ── ④ 数据协调 2 表（§8）────────────────────────────────────────────────
    // 清单 DDL 未给 FK（model_id/batch_id 为裸列），此处照抄不擅自加 FK：I1 协调引擎会
    // 对未实体化的批次（数据工厂/临时协调场景）落 run，加硬 FK 会与已定稿的数学规格冲突。
    // 关联完整性由 I1 服务层保证；此处只补检索索引。
    db.exec(`CREATE TABLE IF NOT EXISTS reconciliation_models (
      id TEXT PRIMARY KEY,
      process_code TEXT NOT NULL,
      name TEXT NOT NULL,
      version INTEGER NOT NULL,
      input_definition_json TEXT NOT NULL,
      output_definition_json TEXT NOT NULL,
      inventory_definition_json TEXT,
      loss_definition_json TEXT,
      tolerance REAL,
      status TEXT NOT NULL,
      approved_by TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_models_process ON reconciliation_models(process_code, status)`);

    db.exec(`CREATE TABLE IF NOT EXISTS reconciliation_runs (
      id TEXT PRIMARY KEY,
      model_id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      raw_balance_error REAL,
      reconciled_balance_error REAL,
      status TEXT NOT NULL,
      residuals_json TEXT,
      adjusted_values_json TEXT,
      created_at TEXT NOT NULL
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_runs_model ON reconciliation_runs(model_id, created_at)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_reconciliation_runs_batch ON reconciliation_runs(batch_id)`);

    // ── ⑤ 工厂日历（跃迁书 §G2「工厂时间语义一等公民」的存储底座，供 Wave 2 G2t）────
    // 一表一工艺一版本：生产日切日时刻 + 班次制度 + 检修窗 + 周期坐标基准。
    // shift_pattern_json / maintenance_windows_json 为结构化配置载体（G2t 的 UI 按 Rule 14
    // 做结构化行编辑，不得裸 JSON 面向业务用户）。
    db.exec(`CREATE TABLE IF NOT EXISTS plant_calendars (
      id TEXT PRIMARY KEY,
      process_code TEXT NOT NULL,
      name TEXT NOT NULL,
      production_day_start TEXT NOT NULL,
      timezone TEXT,
      shift_pattern_json TEXT,
      maintenance_windows_json TEXT,
      cycle_basis TEXT,
      effective_from TEXT,
      effective_to TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_plant_calendars_process ON plant_calendars(process_code, status)`);

    // ── ⑥ ⚑ v46 欠账：batch_id → production_batches(id) 两条 FK ────────────────
    //
    // (a) data_lineage_records.batch_id：**建表重建法真补 FK**。前置守卫=零孤儿预检
    //     （非空即中止，成例 v43），保数据/保 id/保既有索引与两条 CHECK。
    // (b) data_quality_events.batch_id：**明确改 app 层约束，不建 FK**。理由（工程取舍，
    //     不是遗忘）：Wave 1 已交付的 H1 质量门把该列当作**自由文本批次标识**（质量看板
    //     按它分组、含「未绑定批次」桶），现网/测试均存在 production_batches 中不存在的
    //     批次标识；强上 FK 会立刻阻断 H1 既有写入路径，且修正需要改 data-quality-gate-service
    //     （批次实体化属 F2/G4 范围）。故此处只补 §17 要求的检索索引，关联完整性由服务层
    //     保证；待 F2/G4 把批次实体化、H1 改写为引用 production_batches.id 之后，再由后续
    //     迁移包用同一套重建法升级为硬 FK。
    migrateV47AddLineageBatchFk(db);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_quality_batch ON data_quality_assessments(batch_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_quality_events_batch ON data_quality_events(batch_id)`);

    // ── 收尾断言 ──────────────────────────────────────────────────────────────
    const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
    if (fkAfter > fkBefore) {
      throw new MigrationError(`[v47] 建表后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
    }

    const expectedTables = [
      'material_lots',
      'production_batches',
      'batch_material_links',
      'batch_process_windows',
      'reconciliation_models',
      'reconciliation_runs',
      'plant_calendars',
    ];
    for (const tbl of expectedTables) {
      const ok = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
      if (!ok) throw new MigrationError(`[v47] 表 ${tbl} 未建立`);
    }
    const hasCol = (tbl: string, col: string): boolean =>
      (db.prepare(`PRAGMA table_info(${tbl})`).all() as Array<{ name: string }>).some(c => c.name === col);
    for (const [tbl, col] of [
      ['analysis_tasks', 'production_batch_id'],
      ['analysis_tasks', 'runtime_mode'],
      ['analysis_tasks', 'evidence_status'],
      ['analysis_tasks', 'data_quality_grade'],
    ] as Array<[string, string]>) {
      if (!hasCol(tbl, col)) throw new MigrationError(`[v47] 列 ${tbl}.${col} 未建立`);
    }
    // 归宿列只在宿主表存在时断言（老 fixture 升级链里宿主表尚未建出，见 ③ 的说明）
    for (const [tbl, col] of [
      ['batch_lineage_events', 'batch_id'],
      ['golden_batches', 'production_batch_id'],
    ] as Array<[string, string]>) {
      const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
      if (exists && !hasCol(tbl, col)) throw new MigrationError(`[v47] 列 ${tbl}.${col} 未建立`);
    }
    // 血缘 batch FK 只在前置父表齐备时断言（老库升级路径会跳过重建，见 migrateV47AddLineageBatchFk）
    const lineagePrereqOk = ['data_lineage_records', 'historian_import_batches', 'field_dictionary'].every(
      t => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)
    );
    const lineageFk = (db.prepare('PRAGMA foreign_key_list(data_lineage_records)').all() as Array<{
      table: string; from: string;
    }>).some(f => f.table === 'production_batches' && f.from === 'batch_id');
    if (lineagePrereqOk && !lineageFk) {
      throw new MigrationError('[v47] data_lineage_records.batch_id → production_batches(id) FK 未补回');
    }
    log.info(`[v47] 批次事实链地基就位：批次最小集 4 表 + 协调 2 表 + 工厂日历 + 血缘 batch FK（foreign_key_check=${fkAfter}）`);
  },
};
