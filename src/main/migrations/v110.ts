/**
 * V6.8 S3-2（R22 / R28）· S3-c：影子台账——预测—实绩台账区分「分析」与「影子」两种用途。
 *
 *   · prediction_observations.purpose  TEXT NOT NULL DEFAULT 'ANALYSIS'：
 *       'ANALYSIS' = 任务分析实际用到的预测（J53 自动登记；现有全部行与现有 coverage() 口径都是它）；
 *       'SHADOW'   = 数据引擎对候选模型做的影子预测——只记台账，不写 ml_prediction_results、不进分析上下文、不进外发包。
 *   · prediction_observations.ood_flag INTEGER：影子预测当时检测器是否判「超出应用域」（0/1；分析行为空）。
 *       影子期的 OOD 率就是这一列的比例，是「OOD 取检测器结果」的落点，不另造表。
 *
 * ⚠ 用触发器而不是列 CHECK：带 CHECK 的列 SQLite 无法 DROP COLUMN（反向脚本会失败），与 v108 同样的取舍。
 * 迁移不依赖可选旧表：prediction_observations 不存在（M4 裁剪夹具）时整体跳过，仍可重复执行。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TABLE = 'prediction_observations';
const TRIGGERS = ['trg_prediction_observations_purpose_insert', 'trg_prediction_observations_purpose_update'];
const INDEX = 'idx_prediction_observations_purpose';

function hasTable(db: Database.Database): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(TABLE);
}

function columnNames(db: Database.Database): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>).map(row => row.name));
}

function guard(name: string, event: 'INSERT' | 'UPDATE'): string {
  return `CREATE TRIGGER IF NOT EXISTS ${name}
    BEFORE ${event} ON ${TABLE}
    WHEN NEW.purpose IS NULL OR NEW.purpose NOT IN ('ANALYSIS','SHADOW')
      OR (NEW.ood_flag IS NOT NULL AND NEW.ood_flag NOT IN (0,1))
    BEGIN SELECT RAISE(ABORT, 'PREDICTION_OBSERVATION_PURPOSE_INVALID'); END`;
}

function install(db: Database.Database): void {
  if (!hasTable(db)) return;
  const columns = columnNames(db);
  if (!columns.has('purpose')) db.exec(`ALTER TABLE ${TABLE} ADD COLUMN purpose TEXT NOT NULL DEFAULT 'ANALYSIS'`);
  if (!columns.has('ood_flag')) db.exec(`ALTER TABLE ${TABLE} ADD COLUMN ood_flag INTEGER`);
  db.exec(guard(TRIGGERS[0], 'INSERT'));
  db.exec(guard(TRIGGERS[1], 'UPDATE'));
  db.exec(`CREATE INDEX IF NOT EXISTS ${INDEX} ON ${TABLE}(model_registry_id, purpose, target_field_code)`);
}

function verify(db: Database.Database): void {
  if (!hasTable(db)) return;
  const columns = columnNames(db);
  for (const name of ['purpose', 'ood_flag']) {
    if (!columns.has(name)) throw new MigrationError(`[v110] ${TABLE} 缺少列 ${name}`);
  }
  for (const name of TRIGGERS) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name) as { sql?: string } | undefined;
    if (!row?.sql || !/PREDICTION_OBSERVATION_PURPOSE_INVALID/.test(row.sql)) throw new MigrationError(`[v110] 用途校验触发器 ${name} 缺失`);
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name=?").get(INDEX)) throw new MigrationError(`[v110] 缺少索引 ${INDEX}`);
  const bad = db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE purpose NOT IN ('ANALYSIS','SHADOW')`).get() as { n: number };
  if (Number(bad.n) !== 0) throw new MigrationError(`[v110] ${TABLE} 存在非法用途取值 ${bad.n} 行`);
}

export function migrateV110ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

/** 回到 v109：先摘触发器与索引，再删两列（SQLite ≥ 3.35 支持 DROP COLUMN；列上不能有索引 / CHECK）。 */
export const V110_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS ${TRIGGERS[0]};
  DROP TRIGGER IF EXISTS ${TRIGGERS[1]};
  DROP INDEX IF EXISTS ${INDEX};
  ALTER TABLE ${TABLE} DROP COLUMN ood_flag;
  ALTER TABLE ${TABLE} DROP COLUMN purpose;
`;

export const migration: VersionedMigration = {
  version: 110,
  label: 'V6.8 S3-2（S3-c）：预测台账增加用途（分析 / 影子）与影子 OOD 标记',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
