/**
 * 迁移 v80：V6.2 H4：时态因果机理断言与追加式证据修订
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

/**
 * v80 · V6.2 H4 时态因果—机理断言与证据修订。
 *
 * 新表只追加 revision，不改写旧 causal_edges。旧边仍由消费者降级为
 * CAUSAL_HYPOTHESIS；经过显式数据/代码 hash、lag、混杂、负对照和复核协议的
 * 新断言才可能进入 CAUSAL_VALIDATED。
 */
function migrateV80CausalAssertionRevisions(db: Database.Database): void {
  const context = '[v80]';
  db.exec([
    "CREATE TABLE IF NOT EXISTS causal_assertion_revisions (",
    "  revision_id TEXT PRIMARY KEY,",
    "  assertion_key TEXT NOT NULL,",
    "  revision INTEGER NOT NULL CHECK(revision > 0),",
    "  process_code TEXT NOT NULL,",
    "  asset_scope_json TEXT NOT NULL CHECK(json_valid(asset_scope_json) AND json_type(asset_scope_json)='object'),",
    "  parent_ref TEXT NOT NULL,",
    "  child_ref TEXT NOT NULL,",
    "  evidence_family TEXT NOT NULL CHECK(evidence_family IN ('MECHANISM','OPERATIONAL_EVENT','DAG_BBN','STATISTICAL_ASSOCIATION','MODEL_ATTRIBUTION','CAUSAL_HYPOTHESIS','CAUSAL_VALIDATED')),",
    "  claim_level TEXT NOT NULL CHECK(claim_level IN ('OBSERVED','RELATED','INFERRED','VALIDATED')),",
    "  lag_seconds REAL CHECK(lag_seconds IS NULL OR lag_seconds >= 0),",
    "  condition_codes_json TEXT NOT NULL CHECK(json_valid(condition_codes_json) AND json_type(condition_codes_json)='array'),",
    "  effect_json TEXT NOT NULL CHECK(json_valid(effect_json) AND json_type(effect_json)='object'),",
    "  data_hash TEXT NOT NULL,",
    "  code_hash TEXT NOT NULL,",
    "  confounders_json TEXT NOT NULL CHECK(json_valid(confounders_json) AND json_type(confounders_json)='array'),",
    "  negative_controls_json TEXT NOT NULL CHECK(json_valid(negative_controls_json) AND json_type(negative_controls_json)='array'),",
    "  review_json TEXT NOT NULL CHECK(json_valid(review_json) AND json_type(review_json)='object'),",
    "  supersedes_revision_id TEXT,",
    "  status TEXT NOT NULL CHECK(status IN ('RECORDED','DEGRADED','VALIDATED')),",
    "  degradation_code TEXT,",
    "  assertion_json TEXT NOT NULL CHECK(json_valid(assertion_json) AND json_type(assertion_json)='object'),",
    "  assertion_sha256 TEXT NOT NULL UNIQUE,",
    "  created_by TEXT NOT NULL,",
    "  created_at TEXT NOT NULL DEFAULT (datetime('now')),",
    "  UNIQUE(assertion_key, revision),",
    "  FOREIGN KEY(supersedes_revision_id) REFERENCES causal_assertion_revisions(revision_id)",
    ");",
    "CREATE INDEX IF NOT EXISTS idx_causal_assertion_latest ON causal_assertion_revisions(assertion_key, revision DESC);",
    "CREATE INDEX IF NOT EXISTS idx_causal_assertion_scope ON causal_assertion_revisions(process_code, parent_ref, child_ref, created_at DESC);",
    "CREATE INDEX IF NOT EXISTS idx_causal_assertion_family ON causal_assertion_revisions(evidence_family, claim_level, status);",
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_causal_assertion_supersedes ON causal_assertion_revisions(supersedes_revision_id) WHERE supersedes_revision_id IS NOT NULL;",
    "CREATE TRIGGER IF NOT EXISTS trg_causal_assertion_revision_immutable_update",
    "BEFORE UPDATE ON causal_assertion_revisions BEGIN SELECT RAISE(ABORT, 'CAUSAL_ASSERTION_REVISION_IMMUTABLE'); END;",
    "CREATE TRIGGER IF NOT EXISTS trg_causal_assertion_revision_immutable_delete",
    "BEFORE DELETE ON causal_assertion_revisions BEGIN SELECT RAISE(ABORT, 'CAUSAL_ASSERTION_REVISION_IMMUTABLE'); END;",
    "CREATE TRIGGER IF NOT EXISTS trg_causal_assertion_revision_chain",
    "BEFORE INSERT ON causal_assertion_revisions",
    "WHEN (NEW.revision = 1 AND NEW.supersedes_revision_id IS NOT NULL)",
    "  OR (NEW.revision > 1 AND (NEW.supersedes_revision_id IS NULL OR NOT EXISTS (",
    "    SELECT 1 FROM causal_assertion_revisions previous",
    "    WHERE previous.revision_id=NEW.supersedes_revision_id",
    "      AND previous.assertion_key=NEW.assertion_key",
    "      AND previous.revision=NEW.revision-1",
    "  )))",
    "BEGIN SELECT RAISE(ABORT, 'CAUSAL_ASSERTION_REVISION_CHAIN_INVALID'); END;",
  ].join('\n'));

  const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='causal_assertion_revisions'").get() as { ok?: number } | undefined;
  if (!table?.ok) throw new MigrationError(`${context} causal_assertion_revisions 未建立`);
  const triggerNames = [
    'trg_causal_assertion_revision_immutable_update',
    'trg_causal_assertion_revision_immutable_delete',
    'trg_causal_assertion_revision_chain',
  ];
  for (const trigger of triggerNames) {
    const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger) as { ok?: number } | undefined;
    if (!row?.ok) throw new MigrationError(`${context} 缺少触发器 ${trigger}`);
  }
}

/** 供 H4 专项验证 fresh / reverse / re-forward。 */
export function migrateV80ForTest(db: Database.Database): void {
  migrateV80CausalAssertionRevisions(db);
}

export const migration: VersionedMigration = {
  version: 80,
  label: 'V6.2 H4：时态因果机理断言与追加式证据修订',
  statements: [],
  run: migrateV80CausalAssertionRevisions,
};
