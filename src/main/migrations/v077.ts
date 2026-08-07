/**
 * 迁移 v77：V6.2 C6：携证据决策收据与不可变替代链
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireIndex } from './helpers';

/**
 * v77 · V6.2 C6 携证据决策收据。
 *
 * 收据正文只引用既有 manifest/production evidence snapshot；历史正文和哈希
 * 不可更新或删除，人工决策变化通过新行 + supersede 指针完成。
 */
function migrateV77DecisionProof(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS decision_proof_receipts (
    receipt_id                TEXT PRIMARY KEY,
    manifest_id               INTEGER NOT NULL,
    evidence_snapshot_id     TEXT NOT NULL,
    task_id                  INTEGER NOT NULL,
    process_code             TEXT NOT NULL,
    proof_status             TEXT NOT NULL CHECK(proof_status IN ('QUALIFIED','CONDITIONAL','EXPERIMENTAL','BLOCKED')),
    human_decision_status    TEXT NOT NULL CHECK(human_decision_status IN ('PENDING','ACCEPTED','PARTIALLY_ACCEPTED','REJECTED','NOT_APPLICABLE')),
    supersedes_receipt_id    TEXT,
    superseded_by_receipt_id TEXT,
    receipt_json             TEXT NOT NULL,
    receipt_sha256           TEXT NOT NULL,
    created_by_user_id       INTEGER,
    created_by_name          TEXT NOT NULL,
    created_at               TEXT NOT NULL,
    FOREIGN KEY(manifest_id) REFERENCES decision_run_manifests(id),
    FOREIGN KEY(evidence_snapshot_id) REFERENCES production_evidence_snapshots(id),
    FOREIGN KEY(task_id) REFERENCES analysis_tasks(id),
    FOREIGN KEY(supersedes_receipt_id) REFERENCES decision_proof_receipts(receipt_id)
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_decision_proof_manifest ON decision_proof_receipts(manifest_id, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_decision_proof_task ON decision_proof_receipts(task_id, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_decision_proof_snapshot ON decision_proof_receipts(evidence_snapshot_id)');
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_decision_proof_insert_contract
    BEFORE INSERT ON decision_proof_receipts
    WHEN trim(NEW.receipt_id)='' OR trim(NEW.evidence_snapshot_id)='' OR trim(NEW.process_code)=''
      OR trim(NEW.receipt_json)='' OR trim(NEW.created_by_name)=''
      OR length(NEW.receipt_sha256)<>64
      OR (NEW.supersedes_receipt_id=NEW.receipt_id)
      OR (NEW.supersedes_receipt_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM decision_proof_receipts predecessor
        WHERE predecessor.receipt_id=NEW.supersedes_receipt_id
          AND predecessor.manifest_id=NEW.manifest_id
          AND predecessor.superseded_by_receipt_id IS NULL
      ))
    BEGIN SELECT RAISE(ABORT, 'C6_DECISION_RECEIPT_CONTRACT_REQUIRED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_decision_proof_immutable_update
    BEFORE UPDATE ON decision_proof_receipts
    WHEN NEW.receipt_id<>OLD.receipt_id
      OR NEW.manifest_id<>OLD.manifest_id
      OR NEW.evidence_snapshot_id<>OLD.evidence_snapshot_id
      OR NEW.task_id<>OLD.task_id
      OR NEW.process_code<>OLD.process_code
      OR NEW.proof_status<>OLD.proof_status
      OR NEW.human_decision_status<>OLD.human_decision_status
      OR NEW.supersedes_receipt_id IS NOT OLD.supersedes_receipt_id
      OR NEW.receipt_json<>OLD.receipt_json
      OR NEW.receipt_sha256<>OLD.receipt_sha256
      OR NEW.created_by_user_id IS NOT OLD.created_by_user_id
      OR NEW.created_by_name<>OLD.created_by_name
      OR NEW.created_at<>OLD.created_at
      OR OLD.superseded_by_receipt_id IS NOT NULL
      OR NEW.superseded_by_receipt_id IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM decision_proof_receipts successor
        WHERE successor.receipt_id=NEW.superseded_by_receipt_id
          AND successor.manifest_id=OLD.manifest_id
          AND successor.supersedes_receipt_id=OLD.receipt_id
      )
    BEGIN SELECT RAISE(ABORT, 'C6_DECISION_RECEIPT_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_decision_proof_immutable_delete
    BEFORE DELETE ON decision_proof_receipts
    BEGIN SELECT RAISE(ABORT, 'C6_DECISION_RECEIPT_IMMUTABLE'); END`);
  verifyV77DecisionProof(db);
}

export function verifyV77DecisionProof(db: Database.Database): void {
  const context = '[v77]';
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_proof_receipts'").get();
  if (!table) throw new MigrationError(`${context} decision_proof_receipts 缺失`);
  for (const index of ['idx_decision_proof_manifest', 'idx_decision_proof_task', 'idx_decision_proof_snapshot']) {
    requireIndex(db, context, 'decision_proof_receipts', index);
  }
  for (const trigger of ['trg_decision_proof_insert_contract', 'trg_decision_proof_immutable_update', 'trg_decision_proof_immutable_delete']) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) {
      throw new MigrationError(`${context} 缺少触发器 ${trigger}`);
    }
  }
  const invalid = db.prepare(`SELECT COUNT(*) AS n FROM decision_proof_receipts
    WHERE trim(receipt_id)='' OR trim(evidence_snapshot_id)='' OR trim(process_code)=''
       OR length(receipt_sha256)<>64 OR trim(receipt_json)='' OR trim(created_by_name)=''`).get() as { n: number };
  if (invalid.n > 0) throw new MigrationError(`${context} 存在不完整决策收据`);
}

/** 供 C6 专项验证 fresh / reverse / re-forward。 */
export function migrateV77ForTest(db: Database.Database): void {
  migrateV77DecisionProof(db);
}

export const V77_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_decision_proof_insert_contract;
  DROP TRIGGER IF EXISTS trg_decision_proof_immutable_update;
  DROP TRIGGER IF EXISTS trg_decision_proof_immutable_delete;
  DROP INDEX IF EXISTS idx_decision_proof_snapshot;
  DROP INDEX IF EXISTS idx_decision_proof_task;
  DROP INDEX IF EXISTS idx_decision_proof_manifest;
  DROP TABLE IF EXISTS decision_proof_receipts;
`;

export const migration: VersionedMigration = {
  version: 77,
  label: 'V6.2 C6：携证据决策收据与不可变替代链',
  statements: [],
  run: migrateV77DecisionProof,
};
