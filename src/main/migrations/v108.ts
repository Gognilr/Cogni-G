/**
 * V6.8 S3-1（R21 / R28）：字段字典增加化验方法重复性。
 *
 * 数据引擎的工程精度门要拿「模型误差」对比「这项化验本身的重复性 r」。R21 定为由工艺包按标准方法预置、
 * 化验室确认后冻结，现场可在字典管理里改。已有的 `precision_abs` 是**显示有效位数**（契约 §一.9），
 * 语义不同，不复用。
 *
 *   · repeatability_r    REAL：重复性限 r，与字段同单位；NULL = 未提供（引擎据此 fail-closed：该目标不能上岗）；
 *   · repeatability_note TEXT：方法与适用范围、来源（如「参考值，未经化验室确认」）。
 *
 * SQLite 的 ADD COLUMN 不能带引用该列的 CHECK，故用两道触发器在库层挡住非正数 / 非有限值。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TRIGGERS = ['trg_field_dictionary_repeatability_insert', 'trg_field_dictionary_repeatability_update'];

function columnNames(db: Database.Database): Set<string> {
  return new Set((db.prepare('PRAGMA table_info(field_dictionary)').all() as Array<{ name: string }>).map(row => row.name));
}

function guardTrigger(name: string, event: 'INSERT' | 'UPDATE'): string {
  return `CREATE TRIGGER IF NOT EXISTS ${name}
    BEFORE ${event} ON field_dictionary
    WHEN NEW.repeatability_r IS NOT NULL AND (
      typeof(NEW.repeatability_r) NOT IN ('real','integer') OR NEW.repeatability_r <= 0 OR NEW.repeatability_r > 1e12
    ) BEGIN SELECT RAISE(ABORT, 'FIELD_REPEATABILITY_INVALID'); END`;
}

function install(db: Database.Database): void {
  const columns = columnNames(db);
  if (!columns.has('repeatability_r')) db.exec('ALTER TABLE field_dictionary ADD COLUMN repeatability_r REAL');
  if (!columns.has('repeatability_note')) db.exec('ALTER TABLE field_dictionary ADD COLUMN repeatability_note TEXT');
  db.exec(guardTrigger(TRIGGERS[0], 'INSERT'));
  db.exec(guardTrigger(TRIGGERS[1], 'UPDATE'));
}

function verify(db: Database.Database): void {
  const columns = columnNames(db);
  for (const name of ['repeatability_r', 'repeatability_note']) {
    if (!columns.has(name)) throw new MigrationError(`[v108] field_dictionary 缺少列 ${name}`);
  }
  for (const name of TRIGGERS) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name) as { sql?: string } | undefined;
    if (!row?.sql || !/FIELD_REPEATABILITY_INVALID/.test(row.sql)) throw new MigrationError(`[v108] 重复性校验触发器 ${name} 缺失`);
  }
}

export function migrateV108ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

/** 回到 v107：删触发器与两列（SQLite ≥ 3.35 支持 DROP COLUMN）。 */
export const V108_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS ${TRIGGERS[0]};
  DROP TRIGGER IF EXISTS ${TRIGGERS[1]};
  ALTER TABLE field_dictionary DROP COLUMN repeatability_note;
  ALTER TABLE field_dictionary DROP COLUMN repeatability_r;
`;

export const migration: VersionedMigration = {
  version: 108,
  label: 'V6.8 S3-1：字段字典增加化验方法重复性 r 与说明（工程精度门的容差来源）',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
