/**
 * V6.5 R43：生产证据快照阻断首因只读投影。
 *
 * `evidence_json` 仍是完整证据载荷；本包只追加两列，方便 SQL/列表直接看到首因，
 * 不改变快照内容哈希。v1 的 reasons 在顶层，v2 的 reasons 在
 * consumer_refs.evidence_gate 下，回填必须同时覆盖两种契约形状。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { projectBlockedReasonFromEvidenceJsonV2 } from '../../shared/contracts/production-evidence-snapshot-v2';

const TABLE = 'production_evidence_snapshots';

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function columns(db: Database.Database): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${TABLE})`).all() as Array<{ name: string }>)
    .map(row => row.name));
}

function migrateV94BlockedReasonProjection(db: Database.Database): void {
  // 迁移可靠性夹具会从早期 fixture 逐包前进；若某个可选老夹具尚未建生产快照表，
  // 本包没有可投影对象，必须跳过而不是引用不存在的表。
  if (!tableExists(db, TABLE)) return;
  const before = columns(db);
  if (!before.has('evidence_json')) return;

  if (!before.has('blocked_reason_code')) {
    db.exec(`ALTER TABLE ${TABLE} ADD COLUMN blocked_reason_code TEXT`);
  }
  if (!before.has('blocked_dims')) {
    db.exec(`ALTER TABLE ${TABLE} ADD COLUMN blocked_dims TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_production_evidence_blocked_reason
    ON ${TABLE}(blocked_reason_code, snapshot_contract_version)`);

  // 先用 SQLite JSON1 明确钉住双路径 COALESCE；随后用共享解析器生成完整维度数组，
  // 解析器对坏 JSON fail-safe 留 NULL，不把迁移变成可选载荷的硬依赖。
  db.exec(`UPDATE ${TABLE}
    SET blocked_reason_code = COALESCE(
      json_extract(evidence_json, '$.reasons[0].code'),
      json_extract(evidence_json, '$.consumer_refs.evidence_gate.reasons[0].code')
    )
    WHERE blocked_reason_code IS NULL
      AND json_valid(evidence_json)
      AND COALESCE(
        json_extract(evidence_json, '$.reasons[0].code'),
        json_extract(evidence_json, '$.consumer_refs.evidence_gate.reasons[0].code')
      ) IS NOT NULL`);

  const rows = db.prepare(`SELECT id, evidence_json FROM ${TABLE}
    WHERE blocked_reason_code IS NOT NULL OR blocked_dims IS NOT NULL`)
    .all() as Array<{ id: string; evidence_json: string }>;
  const update = db.prepare(`UPDATE ${TABLE}
    SET blocked_reason_code=?, blocked_dims=? WHERE id=?`);
  for (const row of rows) {
    const projection = projectBlockedReasonFromEvidenceJsonV2(row.evidence_json);
    update.run(projection.blocked_reason_code, projection.blocked_dims, row.id);
  }

  const after = columns(db);
  for (const column of ['blocked_reason_code', 'blocked_dims']) {
    if (!after.has(column)) throw new MigrationError(`[v94] ${TABLE}.${column} 未落地`);
  }
}

/** 供 R43 专项验证 v1/v2 两种 JSON 形状的回填。 */
export function migrateV94ForTest(db: Database.Database): void {
  migrateV94BlockedReasonProjection(db);
}

export const V94_REVERSE_SQL = `
  DROP INDEX IF EXISTS idx_production_evidence_blocked_reason;
  ALTER TABLE production_evidence_snapshots DROP COLUMN blocked_dims;
  ALTER TABLE production_evidence_snapshots DROP COLUMN blocked_reason_code;
`;

export const migration: VersionedMigration = {
  version: 94,
  label: 'V6.5 R43：生产证据快照阻断首因与维度只读投影',
  statements: [],
  run: migrateV94BlockedReasonProjection,
};
