/**
 * 迁移 v57：V6.0 外部审查 B5：经济事实来源、公式审批与追溯证据
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

function migrateV57EconomicEvidence(db: Database.Database): void {
  const addColumnIfMissing = (table: string, column: string, definition: string): void => {
    const columns = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name)
    );
    if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };

  addColumnIfMissing('conversion_formulas', 'created_by_user_id', 'INTEGER');
  addColumnIfMissing('conversion_formulas', 'created_by_name', 'TEXT');
  addColumnIfMissing('conversion_formulas', 'ast_sha256', 'TEXT');
  addColumnIfMissing('conversion_formulas', 'output_unit', 'TEXT');
  addColumnIfMissing('conversion_formulas', 'approval_reason', 'TEXT');
  addColumnIfMissing('econ_field_links', 'formula_id', 'TEXT');
  addColumnIfMissing('economic_calculation_lines', 'formula_input_sha256', 'TEXT');
  addColumnIfMissing('economic_calculation_runs', 'source_evidence_sha256', 'TEXT');

  const required: Array<[string, string[]]> = [
    ['conversion_formulas', ['created_by_user_id', 'created_by_name', 'ast_sha256', 'output_unit', 'approval_reason']],
    ['econ_field_links', ['formula_id']],
    ['economic_calculation_lines', ['formula_input_sha256']],
    ['economic_calculation_runs', ['source_evidence_sha256']],
  ];
  for (const [table, expected] of required) {
    const columns = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name)
    );
    const missing = expected.filter(column => !columns.has(column));
    if (missing.length > 0) {
      throw new MigrationError(`[v57] ${table} 经济证据列缺失：${missing.join('、')}`);
    }
  }
}

export const migration: VersionedMigration = {
  version: 57,
  label: 'V6.0 外部审查 B5：经济事实来源、公式审批与追溯证据',
  statements: [],
  run: migrateV57EconomicEvidence,
};
