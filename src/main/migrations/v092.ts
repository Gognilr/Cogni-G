/**
 * V6.5 R14：驳回沉淀草稿的来源血缘迁出 `rule_description`。
 *
 * 背景（2026-08-15 复核实测）：R13 把来源主键写成
 * `[source_recommendations:910,911,912][source_tasks:2644]` 塞进 `constraint_rules.rule_description`，
 * 而该列是**用户可见且可编辑**的自由文本——规则中心把它渲染出来（详情面板），
 * 还放进编辑抽屉的 textarea 再原样存回。用户顺手把这段"乱码"删掉，草稿就从驾驶舱
 * 的待办计数里消失了；同时该组全部 rejected 主键都会进描述，`h101_outlet_temp` 一旦
 * 越过 60% 聚合门就是几百个逗号分隔的 id 直接糊在人话里。
 *
 * 本迁移建立正式关联表，并把既有草稿的标记一次性搬进去、从描述里摘干净。
 * 这不是"存量兼容过渡"，是昨天刚写下的数据的一次性格式迁移。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

function tableExists(db: Database.Database, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function createSourceTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS constraint_rule_rejection_sources (
      rule_id           INTEGER NOT NULL REFERENCES constraint_rules(id) ON DELETE CASCADE,
      recommendation_id INTEGER NOT NULL REFERENCES recommendations(id) ON DELETE CASCADE,
      task_id           INTEGER NOT NULL,
      created_at        TEXT    NOT NULL,
      PRIMARY KEY (rule_id, recommendation_id)
    );
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_crrs_rule ON constraint_rule_rejection_sources(rule_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_crrs_recommendation ON constraint_rule_rejection_sources(recommendation_id)');
}

const REC_TAG = /\s*\[source_recommendations:([0-9,]+)\]/;
const TASK_TAG = /\s*\[source_tasks:([0-9,]+)\]/;

function parseIds(raw: string | undefined): number[] {
  if (!raw) return [];
  return [...new Set(raw.split(',').map(item => Number(item)).filter(id => Number.isInteger(id) && id > 0))];
}

/**
 * 一次性搬迁：把描述里的来源标记转成关联行，再把标记从描述中摘除。
 *
 * 来源行的 task_id 以 `recommendations.task_id` 为准，不采信描述里那个聚合级的
 * task 列表——描述记的是整组的并集，逐条推荐的归属只有推荐表自己知道。
 * 推荐已不存在的标记直接丢弃：它本来就无法验证。
 */
function backfillFromDescription(db: Database.Database): void {
  if (!tableExists(db, 'constraint_rules') || !tableExists(db, 'recommendations')) return;
  const drafts = db.prepare(
    "SELECT id, rule_description FROM constraint_rules WHERE source='auto_from_rejection'",
  ).all() as Array<{ id: number; rule_description: string | null }>;
  const insert = db.prepare(`INSERT OR IGNORE INTO constraint_rule_rejection_sources
    (rule_id, recommendation_id, task_id, created_at) VALUES (?,?,?,?)`);
  const readRec = db.prepare('SELECT task_id FROM recommendations WHERE id=?');
  const rewrite = db.prepare('UPDATE constraint_rules SET rule_description=? WHERE id=?');
  const now = new Date().toISOString();
  for (const draft of drafts) {
    const description = String(draft.rule_description || '');
    const recMatch = REC_TAG.exec(description);
    if (!recMatch) continue;
    for (const recommendationId of parseIds(recMatch[1])) {
      const row = readRec.get(recommendationId) as { task_id: number } | undefined;
      if (!row) continue;
      insert.run(draft.id, recommendationId, row.task_id, now);
    }
    rewrite.run(description.replace(REC_TAG, '').replace(TASK_TAG, '').trimEnd(), draft.id);
  }
}

function assertV92(db: Database.Database): void {
  if (!tableExists(db, 'constraint_rule_rejection_sources')) {
    throw new MigrationError('[v92] constraint_rule_rejection_sources 未建立');
  }
  // ⚠ 老库升级链（v1/v2 夹具）跑到这里时 constraint_rules 由更靠后的迁移建，此刻并不存在。
  // 无守卫地查它会抛 `no such table` 并让**整包 v92 回滚**——这正是仓库既有教训
  // 「迁移不得依赖尚不存在的表/列」。本条断言只在该表已存在时才有意义。
  // （FK 声明本身不受影响：SQLite 允许 CREATE TABLE 引用尚不存在的父表，已实测确认。）
  if (!tableExists(db, 'constraint_rules')) return;
  const leftover = db.prepare(
    "SELECT COUNT(*) AS n FROM constraint_rules WHERE rule_description LIKE '%[source_recommendations:%'",
  ).get() as { n: number };
  if (leftover.n > 0) {
    throw new MigrationError(`[v92] 仍有 ${leftover.n} 条规则描述残留来源标记`);
  }
}

/**
 * 仅供迁移可靠性夹具使用：摘掉 v92 的结构产物，验证 v92 可重建。
 * 不是生产降级路径。注意描述里的标记在正向迁移时已被摘除，故回滚后再跑 v92
 * 只会重建空表——夹具校验的就是这张表本身，不是它的历史内容。
 */
export const V92_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_crrs_recommendation;
  DROP INDEX IF EXISTS idx_crrs_rule;
  DROP TABLE IF EXISTS constraint_rule_rejection_sources;
`;

export const migration: VersionedMigration = {
  version: 92,
  label: 'V6.5 R14：驳回沉淀草稿来源血缘迁出可编辑描述，改用关联表',
  statements: [],
  run: (db) => {
    db.transaction(() => {
      createSourceTable(db);
      backfillFromDescription(db);
      assertV92(db);
    })();
  },
};
