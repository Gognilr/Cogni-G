/**
 * 迁移 v85：V6.4 B3 —— 批次谱系种类枚举收口
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出。登记项由 `./registry.ts` 汇总，本模块不自行注册。
 *
 * 背景（问题 6 的根因）：`batch_genealogy.parent_kind/child_kind` 建表时是裸 TEXT，没有任何
 * 约束；而 `batch-trace-service.normalizeKind()` 只认 `material / production / product`。
 * 演示种子（`db-seeds-demo.ts`）却按 `raw / batch` 写入，两套词汇长期并存且互不知情：
 * 种子明明落了两条边，界面上选「生产批次」+ 黄金批次码追溯却永远是空——因为遍历用的
 * kind 与库里存的 kind 根本对不上。这不是显示问题，是枚举没有唯一事实源。
 *
 * 本迁移做两件事，缺一不可：
 *   ① 把存量的 `raw → material`、`batch → production` 归一（不是丢弃，是改写）；
 *   ② 建表重建法补上 CHECK 约束，让「写入非法 kind」从此在**数据库层**被拒绝，
 *      而不是只靠 service 层那一道可绕过的 normalizeKind（IPC 之外还有种子、行业包、
 *      迁移脚本等多个写入口，只守 service 等于没守）。
 *
 * 遇到既不在旧词汇也不在新词汇里的 kind 时**整包回滚并报错**：静默丢弃血缘行比迁移失败
 * 危险得多，宁可让人看见问题（本项目此刻无生产数据，代价只是重跑）。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const CONTEXT = '[v85]';

/** 旧词汇 → 收口后的唯一词汇。 */
const KIND_ALIASES: Record<string, string> = { raw: 'material', batch: 'production' };
const LEGAL_KINDS = ['material', 'production', 'product'];

function migrateV85GenealogyKindEnum(db: Database.Database): void {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='batch_genealogy'").get();
  if (!exists) throw new MigrationError(`${CONTEXT} batch_genealogy 不存在，schema 与预期不符`);

  // 幂等：已带 CHECK 的库（回退 user_version 重迁）直接跳过。
  const ddl = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='batch_genealogy'").get() as { sql: string }).sql;
  if (/CHECK/i.test(ddl)) return;

  const known = new Set([...LEGAL_KINDS, ...Object.keys(KIND_ALIASES)]);
  const stray = db.prepare(`
    SELECT DISTINCT kind FROM (
      SELECT parent_kind AS kind FROM batch_genealogy
      UNION SELECT child_kind AS kind FROM batch_genealogy
    )
  `).all() as Array<{ kind: string }>;
  const unknown = stray.map(r => r.kind).filter(k => !known.has(k));
  if (unknown.length) {
    throw new MigrationError(
      `${CONTEXT} batch_genealogy 存在无法归一的批次种类：${unknown.join('、')}。`
      + `合法值只有 ${LEGAL_KINDS.join(' / ')}（旧别名 raw/batch 会被自动归一）。`
      + '这些行若照原样重建会被 CHECK 拒绝，若剔除则等于静默丢血缘，故整包中止——请先人工判定这些边的真实种类。',
    );
  }

  const nBefore = (db.prepare('SELECT COUNT(*) AS n FROM batch_genealogy').get() as { n: number }).n;
  // 归一后可能出现重复边（两条别名不同、归一后完全相同）。这里先算出去重后的期望行数，
  // 重建用 INSERT OR IGNORE 吸收冲突，最后按期望值核对——不能拿 nBefore 直接比，否则
  // 合法的去重会被误判成数据丢失。
  const normalizeExpr = (column: string): string =>
    `CASE ${column} ${Object.entries(KIND_ALIASES).map(([from, to]) => `WHEN '${from}' THEN '${to}'`).join(' ')} ELSE ${column} END`;
  const pk = normalizeExpr('parent_kind');
  const ck = normalizeExpr('child_kind');
  const nExpected = (db.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT DISTINCT ${pk} AS p, parent_code, ${ck} AS c, child_code FROM batch_genealogy
    )
  `).get() as { n: number }).n;

  db.exec(`CREATE TABLE _v85_batch_genealogy_new (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_kind  TEXT NOT NULL CHECK (parent_kind IN ('material','production','product')),
    parent_code  TEXT NOT NULL,
    child_kind   TEXT NOT NULL CHECK (child_kind IN ('material','production','product')),
    child_code   TEXT NOT NULL,
    task_id      INTEGER,
    source       TEXT NOT NULL DEFAULT 'auto',
    note         TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(parent_kind, parent_code, child_kind, child_code)
  )`);

  db.exec(`
    INSERT OR IGNORE INTO _v85_batch_genealogy_new
      (id, parent_kind, parent_code, child_kind, child_code, task_id, source, note, created_at)
    SELECT id, ${pk}, parent_code, ${ck}, child_code, task_id, source, note, created_at
      FROM batch_genealogy ORDER BY id
  `);

  db.exec('DROP TABLE batch_genealogy');
  // ⚠ `ALTER TABLE … RENAME` 会让 SQLite **重新解析整个 schema**（为了改写引用），于是任何
  // 一处早已损坏的触发器都会在这里炸出来，报错内容与本迁移毫无关系。老库升级链
  // （M4 的 v1 fixture）里 trg_production_evidence_v2_insert_contract 就引用了该库不存在的
  // analysis_tasks 列——那是既有的历史不一致，本包既没有制造它也无权顺手改它，
  // 但绝不能因此被它卡死。legacy_alter_table 让 RENAME 只改表名、不重解析引用，
  // 正是 SQLite 官方 12 步建表重建法所要求的做法。用完立刻关回去，不留全局副作用。
  db.pragma('legacy_alter_table = ON');
  try {
    db.exec('ALTER TABLE _v85_batch_genealogy_new RENAME TO batch_genealogy');
  } finally {
    db.pragma('legacy_alter_table = OFF');
  }
  // 索引随旧表一并消失，此处按 v9 原样补回。
  db.exec('CREATE INDEX IF NOT EXISTS idx_genealogy_parent ON batch_genealogy(parent_kind, parent_code)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_genealogy_child ON batch_genealogy(child_kind, child_code)');

  const nAfter = (db.prepare('SELECT COUNT(*) AS n FROM batch_genealogy').get() as { n: number }).n;
  if (nAfter !== nExpected) {
    throw new MigrationError(
      `${CONTEXT} batch_genealogy 重建后行数 ${nAfter} ≠ 归一去重后的期望值 ${nExpected}（重建前 ${nBefore}）`,
    );
  }
  const leftover = (db.prepare(
    `SELECT COUNT(*) AS n FROM batch_genealogy WHERE parent_kind NOT IN ('material','production','product')
        OR child_kind NOT IN ('material','production','product')`,
  ).get() as { n: number }).n;
  if (leftover > 0) throw new MigrationError(`${CONTEXT} 归一后仍有 ${leftover} 行批次种类非法`);
}

export const migration: VersionedMigration = {
  version: 85,
  label: 'V6.4 B3：批次谱系种类枚举收口（raw/batch 归一 + CHECK 约束）',
  statements: [],
  run: migrateV85GenealogyKindEnum,
};

/** 测试专用：直接在给定库上执行本迁移体。 */
export function migrateV85ForTest(db: Database.Database): void {
  migrateV85GenealogyKindEnum(db);
}

/**
 * 回滚脚本：去掉 CHECK 需再次建表重建（SQLite 无 DROP CONSTRAINT），故这里是一段建表重建。
 *
 * ⚠ 只回滚**约束**，不回滚**归一**：raw/batch 归一后原值已不可区分，回不去也不该回去。
 * 迁移可靠性门（SM2 场景1）用它把「本包产物」摘掉再重迁，验证产物确实由本包重新建出。
 */
export const V85_REVERSE_SQL = `
  CREATE TABLE _v85rev_batch_genealogy (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_kind  TEXT NOT NULL,
    parent_code  TEXT NOT NULL,
    child_kind   TEXT NOT NULL,
    child_code   TEXT NOT NULL,
    task_id      INTEGER,
    source       TEXT NOT NULL DEFAULT 'auto',
    note         TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(parent_kind, parent_code, child_kind, child_code)
  );
  INSERT INTO _v85rev_batch_genealogy
    (id, parent_kind, parent_code, child_kind, child_code, task_id, source, note, created_at)
    SELECT id, parent_kind, parent_code, child_kind, child_code, task_id, source, note, created_at
      FROM batch_genealogy;
  DROP TABLE batch_genealogy;
  ALTER TABLE _v85rev_batch_genealogy RENAME TO batch_genealogy;
  CREATE INDEX IF NOT EXISTS idx_genealogy_parent ON batch_genealogy(parent_kind, parent_code);
  CREATE INDEX IF NOT EXISTS idx_genealogy_child ON batch_genealogy(child_kind, child_code);
`;
