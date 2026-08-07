/**
 * 迁移 v19：V5.3 E1 规则引擎 2.0 表达式约束规则表（跨字段关系 AST）
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration } from './types';

export const migration: VersionedMigration = {
  version: 19,
  label: 'V5.3 E1 规则引擎 2.0 表达式约束规则表（跨字段关系 AST）',
  statements: [
    // 规则引擎 2.0：跨字段关系约束（A>B、A-B≥Δ、条件联锁）。既有 constraint_rules 是
    // 单字段/单量程 + rule_code/trigger_expression/bounds 形态，与 AST 表达式语义不同形，
    // 故新建独立表（最小侵入，既有单字段区间规则行为零变化）。
    //   expr_json  = 受限布尔 AST（JSON.parse + 递归结构/类型校验，无任何动态执行）
    //   process_code NULL = 全局规则（对所有任务生效）；非空 = 仅该工艺任务生效
    //   severity   hard = 违规翻 passed=false；soft = 仅告警不翻
    `CREATE TABLE IF NOT EXISTS expression_rules (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT NOT NULL,
      process_code TEXT,
      expr_json    TEXT NOT NULL,
      severity     TEXT NOT NULL DEFAULT 'hard',
      enabled      INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_expression_rules_scope ON expression_rules(process_code, enabled)`,
  ],
};
