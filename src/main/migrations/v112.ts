/**
 * V6.8 H18：约束规则增加结构化绑定（禁调 / 聚合量上下限 / 偏差限）。
 *
 * 此前 constraint_rules 只有自由文本触发表达式和一对上下界，禁调类 / 工段负荷类 / 偏差类规则编译器与第二道规则
 * 都只能如实标「不可编译」。这里给规则表加两列：
 *   · binding_form TEXT：'forbidden' | 'aggregate' | 'deviation'；NULL = 旧的纯文本规则（保持原样，仍计未判定，不会被当成通过）；
 *   · binding_json TEXT：该形态的结构化内容（字段集合 / 合计方式 / 上下限 / 偏差上限 / 单位），由
 *     src/services/constraint-rule-binding.ts 的 parseBinding 校验——编译器与第二道规则共用同一解释。
 *
 * ⚠ 用触发器而不是列 CHECK：带 CHECK 的列 SQLite 无法 DROP COLUMN（反向脚本会失败），与 v108 / v110 同样的取舍。
 * 库层兜三件事：两列同有同无；形态在三种之内且内容是合法 JSON；全局元规则（作用域 global）不得带结构化绑定。
 * 字段是否存在、数值是否合理由服务端 parseBinding 与治理服务校验，库层不重复。
 * 迁移不依赖可选旧表：constraint_rules 不存在（M4 裁剪夹具）时整体跳过，仍可重复执行。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'constraint_rules';
const TRIGGERS = ['trg_constraint_rules_binding_insert', 'trg_constraint_rules_binding_update'];

function hasTable(db: Database.Database): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(TABLE);
}

function columnNames(db: Database.Database): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
}

function guard(name: string, event: 'INSERT' | 'UPDATE'): string {
  return `CREATE TRIGGER IF NOT EXISTS ${name}
    BEFORE ${event} ON ${TABLE}
    WHEN (NEW.binding_form IS NULL) <> (NEW.binding_json IS NULL)
      OR (NEW.binding_form IS NOT NULL AND (
        NEW.binding_form NOT IN ('forbidden','aggregate','deviation')
        OR typeof(NEW.binding_json) <> 'text' OR json_valid(NEW.binding_json) = 0
        OR NEW.target_scope_type = 'global'))
    BEGIN SELECT RAISE(ABORT, 'CONSTRAINT_RULE_BINDING_INVALID'); END`;
}

function install(db: Database.Database): void {
  if (!hasTable(db)) return;
  const columns = columnNames(db);
  if (!columns.has('binding_form')) db.exec(`ALTER TABLE ${TABLE} ADD COLUMN binding_form TEXT`);
  if (!columns.has('binding_json')) db.exec(`ALTER TABLE ${TABLE} ADD COLUMN binding_json TEXT`);
  db.exec(guard(TRIGGERS[0], 'INSERT'));
  db.exec(guard(TRIGGERS[1], 'UPDATE'));
}

function verify(db: Database.Database): void {
  if (!hasTable(db)) return;
  const columns = columnNames(db);
  for (const name of ['binding_form', 'binding_json']) {
    if (!columns.has(name)) throw new MigrationError(`[v112] ${TABLE} 缺少列 ${name}`);
  }
  for (const name of TRIGGERS) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name) as { sql?: string } | undefined;
    if (!row?.sql || !/CONSTRAINT_RULE_BINDING_INVALID/.test(row.sql)) throw new MigrationError(`[v112] 结构化绑定校验触发器 ${name} 缺失`);
  }
}

export function migrateV112ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

/** 回到 v111：先摘触发器，再删两列（SQLite ≥ 3.35 支持 DROP COLUMN；列上不能有索引 / CHECK）。 */
export const V112_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS ${TRIGGERS[0]};
  DROP TRIGGER IF EXISTS ${TRIGGERS[1]};
  ALTER TABLE ${TABLE} DROP COLUMN binding_json;
  ALTER TABLE ${TABLE} DROP COLUMN binding_form;
`;

export const migration: VersionedMigration = {
  version: 112,
  label: 'V6.8 H18：约束规则增加结构化绑定（禁调 / 聚合量上下限 / 偏差限）',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
