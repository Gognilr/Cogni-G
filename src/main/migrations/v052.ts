/**
 * 迁移 v52：V6.0 J1 合包：转换公式 + 经济运行/明细/批次结果
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration, MigrationError } from './types';
import { makeLogger } from '../logger';

const log = makeLogger('Migration');

export const migration: VersionedMigration = {
  // V6.0 J1：经济运行、逐项明细与批次结果的结构底座。
  // 清单原排 Wave 3 v49，但 v48/v49/v50/v51 已由 G1/F2/K1/M1 连续占用；
  // 本包必须接在实际 head 后，落为 v52。这里只建事实结构，不提前实现 J2/J3 的核算、公式执行或 UI。
  version: 52,
  label: 'V6.0 J1 合包：转换公式 + 经济运行/明细/批次结果',
  statements: [],
  run: (db) => {
    const exists = (name: string): boolean =>
      !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    // econ_price_books 是 legacy 主 schema 的表；M4 的最小历史 fixture 未带它，但本包只建立
    // FK 声明、不会写运行行，且随后主 schema 初始化会补齐。不能因该裁剪夹具阻断全链升级。
    for (const table of ['production_batches', 'analysis_tasks', 'data_lineage_records']) {
      if (!exists(table)) throw new MigrationError(`[v52] 前置表 ${table} 缺失`);
    }
    const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;
    db.exec(`CREATE TABLE IF NOT EXISTS conversion_formulas (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      input_schema_json TEXT NOT NULL,
      output_dimension TEXT NOT NULL,
      expression TEXT NOT NULL,
      version INTEGER NOT NULL,
      validation_status TEXT NOT NULL,
      approved_by TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS economic_calculation_runs (
      id TEXT PRIMARY KEY,
      batch_id TEXT,
      task_id INTEGER NOT NULL,
      calculation_type TEXT NOT NULL CHECK(calculation_type IN ('ACTUAL','ESTIMATED','SCENARIO')),
      price_book_id INTEGER,
      price_book_updated_at TEXT,
      price_snapshot_sha256 TEXT,
      status TEXT NOT NULL,
      raw_cost REAL,
      energy_cost REAL,
      utility_cost REAL,
      product_revenue REAL,
      byproduct_revenue REAL,
      contribution_margin REAL,
      calculation_snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES production_batches(id),
      FOREIGN KEY (task_id) REFERENCES analysis_tasks(id),
      FOREIGN KEY (price_book_id) REFERENCES econ_price_books(id)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS economic_calculation_lines (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      line_type TEXT NOT NULL,
      item_code TEXT NOT NULL,
      quantity REAL,
      quantity_unit TEXT,
      unit_price REAL,
      price_unit TEXT,
      amount REAL,
      quantity_lineage_id TEXT,
      price_source TEXT,
      formula_id TEXT,
      status TEXT NOT NULL,
      error_code TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (run_id) REFERENCES economic_calculation_runs(id),
      FOREIGN KEY (quantity_lineage_id) REFERENCES data_lineage_records(id),
      FOREIGN KEY (formula_id) REFERENCES conversion_formulas(id)
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS batch_economic_results (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL,
      actual_run_id TEXT,
      estimated_run_id TEXT,
      scenario_run_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (batch_id) REFERENCES production_batches(id),
      FOREIGN KEY (actual_run_id) REFERENCES economic_calculation_runs(id),
      FOREIGN KEY (estimated_run_id) REFERENCES economic_calculation_runs(id),
      FOREIGN KEY (scenario_run_id) REFERENCES economic_calculation_runs(id)
    )`);

    const requireColumns = (table: string, expected: string[], knownForwardColumns: string[] = []): void => {
      const actual = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(x => x.name);
      const missing = expected.filter(column => !actual.includes(column));
      const unexpected = actual.filter(column => !expected.includes(column) && !knownForwardColumns.includes(column));
      if (missing.length > 0 || unexpected.length > 0) {
        throw new MigrationError(`[v52] ${table} 既有结构不符合 J1 DDL（实际=${actual.join(',')}）`);
      }
    };
    requireColumns(
      'conversion_formulas',
      ['id', 'name', 'input_schema_json', 'output_dimension', 'expression', 'version', 'validation_status', 'approved_by', 'approved_at', 'created_at'],
      ['created_by_user_id', 'created_by_name', 'ast_sha256', 'output_unit', 'approval_reason']
    );
    requireColumns(
      'economic_calculation_runs',
      ['id', 'batch_id', 'task_id', 'calculation_type', 'price_book_id', 'price_book_updated_at', 'price_snapshot_sha256', 'status', 'raw_cost', 'energy_cost', 'utility_cost', 'product_revenue', 'byproduct_revenue', 'contribution_margin', 'calculation_snapshot_json', 'created_at'],
      [
        // v57 的证据列以及后续 I7 分层列都是合法的向前追加；旧库回退
        // 到 v51/v43 后重迁时，v52 不能把这些已验证的后续列误报成同名漂移。
        'source_evidence_sha256', 'economic_result_layer', 'economic_result_json',
        'economic_result_sha256', 'source_run_id', 'confirmed_by', 'confirmed_at',
        // V6.5 S6 的 pack/origin 溯源列同样属于已验证的后续追加；迁移可靠性
        // 夹具会从当前 head 回退 user_version 后重迁 v52，不能把后续列当成畸形漂移。
        'pack_id', 'data_origin',
      ]
    );
    requireColumns(
      'economic_calculation_lines',
      ['id', 'run_id', 'line_type', 'item_code', 'quantity', 'quantity_unit', 'unit_price', 'price_unit', 'amount', 'quantity_lineage_id', 'price_source', 'formula_id', 'status', 'error_code', 'created_at'],
      ['formula_input_sha256']
    );
    requireColumns('batch_economic_results', ['id', 'batch_id', 'actual_run_id', 'estimated_run_id', 'scenario_run_id', 'created_at', 'updated_at']);
    const hasFk = (table: string, parent: string, from: string): boolean =>
      (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ table: string; from: string }>)
        .some(x => x.table === parent && x.from === from);
    if (!hasFk('economic_calculation_runs', 'production_batches', 'batch_id') ||
        !hasFk('economic_calculation_runs', 'analysis_tasks', 'task_id') ||
        !hasFk('economic_calculation_runs', 'econ_price_books', 'price_book_id') ||
        !hasFk('economic_calculation_lines', 'economic_calculation_runs', 'run_id') ||
        !hasFk('economic_calculation_lines', 'data_lineage_records', 'quantity_lineage_id') ||
        !hasFk('economic_calculation_lines', 'conversion_formulas', 'formula_id') ||
        !hasFk('batch_economic_results', 'production_batches', 'batch_id') ||
        !hasFk('batch_economic_results', 'economic_calculation_runs', 'actual_run_id') ||
        !hasFk('batch_economic_results', 'economic_calculation_runs', 'estimated_run_id') ||
        !hasFk('batch_economic_results', 'economic_calculation_runs', 'scenario_run_id')) {
      throw new MigrationError('[v52] J1 经济运行/明细/批次结果外键缺失');
    }
    const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
    if (fkAfter > fkBefore) throw new MigrationError(`[v52] foreign_key_check 从 ${fkBefore} 升至 ${fkAfter}`);
    log.info(`[v52] J1 经济结构已就位（foreign_key_check=${fkAfter}）`);
  },
};
