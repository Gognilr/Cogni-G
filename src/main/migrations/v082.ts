/**
 * 迁移 v82：V6.2 O2：统一候选信封与准入追加式明细账
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';
import { requireExactColumns, requireForeignKeys } from './helpers';

/**
 * v82 · V6.2 O2 统一候选信封与准入追加式明细账。
 *
 * 每个候选保存完整信封、固定顺序检查、状态与稳定拒绝码；正文和哈希不可改删，
 * 相同 manifest+candidate 的同一信封可幂等重放，换信封复用 candidate_id 必须失败。
 */
function migrateV82CandidateAdmission(db: Database.Database): void {
  const context = '[v82]';
  db.exec(`CREATE TABLE IF NOT EXISTS decision_candidate_admissions (
    admission_id          TEXT PRIMARY KEY,
    manifest_id           INTEGER NOT NULL,
    candidate_id          TEXT NOT NULL,
    process_code          TEXT NOT NULL,
    snapshot_id           TEXT NOT NULL,
    source                TEXT NOT NULL CHECK(source IN ('WHAT_IF','REVERSE','GPBO','DE_STRATEGY')),
    envelope_sha256       TEXT NOT NULL,
    constraint_set_sha256 TEXT NOT NULL,
    status                TEXT NOT NULL CHECK(status IN ('ACCEPTED','CONDITIONAL','REJECTED')),
    reason_codes_json     TEXT NOT NULL CHECK(json_valid(reason_codes_json) AND json_type(reason_codes_json)='array'),
    checks_json           TEXT NOT NULL CHECK(json_valid(checks_json) AND json_type(checks_json)='array'),
    envelope_json         TEXT NOT NULL CHECK(json_valid(envelope_json) AND json_type(envelope_json)='object'),
    decision_json         TEXT NOT NULL CHECK(json_valid(decision_json) AND json_type(decision_json)='object'),
    decision_sha256       TEXT NOT NULL,
    created_by_user_id    INTEGER,
    created_by_name       TEXT NOT NULL,
    created_at            TEXT NOT NULL,
    FOREIGN KEY(manifest_id) REFERENCES decision_run_manifests(id),
    FOREIGN KEY(snapshot_id) REFERENCES production_evidence_snapshots(id),
    UNIQUE(manifest_id, candidate_id, envelope_sha256)
  )`);
  const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='decision_candidate_admissions'").get() as { ok?: number } | undefined;
  if (!table?.ok) throw new MigrationError(`${context} decision_candidate_admissions 未建立`);
  // 先校验同名存量表，再建索引/触发器；否则畸形表会以“缺列”低层错误
  // 中断，无法给出明确的 schema drift 诊断，也可能留下部分 DDL。
  requireExactColumns(db, context, 'decision_candidate_admissions', [
    'admission_id', 'manifest_id', 'candidate_id', 'process_code', 'snapshot_id', 'source',
    'envelope_sha256', 'constraint_set_sha256', 'status', 'reason_codes_json', 'checks_json',
    'envelope_json', 'decision_json', 'decision_sha256', 'created_by_user_id', 'created_by_name', 'created_at',
  ]);
  db.exec('CREATE INDEX IF NOT EXISTS idx_candidate_admission_manifest ON decision_candidate_admissions(manifest_id, created_at, candidate_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_candidate_admission_snapshot ON decision_candidate_admissions(snapshot_id, process_code, status)');
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_candidate_admission_insert_contract
    BEFORE INSERT ON decision_candidate_admissions
    WHEN trim(NEW.admission_id)='' OR trim(NEW.candidate_id)='' OR trim(NEW.process_code)=''
      OR trim(NEW.snapshot_id)='' OR length(NEW.envelope_sha256)<>64
      OR length(NEW.constraint_set_sha256)<>64 OR length(NEW.decision_sha256)<>64
      OR trim(NEW.envelope_json)='' OR trim(NEW.decision_json)='' OR trim(NEW.created_by_name)=''
    BEGIN SELECT RAISE(ABORT, 'O2_CANDIDATE_ADMISSION_CONTRACT_REQUIRED'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_candidate_admission_immutable_update
    BEFORE UPDATE ON decision_candidate_admissions
    BEGIN SELECT RAISE(ABORT, 'O2_CANDIDATE_ADMISSION_IMMUTABLE'); END`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_candidate_admission_immutable_delete
    BEFORE DELETE ON decision_candidate_admissions
    BEGIN SELECT RAISE(ABORT, 'O2_CANDIDATE_ADMISSION_IMMUTABLE'); END`);
  requireForeignKeys(db, context, 'decision_candidate_admissions', [
    { parent: 'decision_run_manifests', from: 'manifest_id' },
    { parent: 'production_evidence_snapshots', from: 'snapshot_id' },
  ]);
  for (const index of ['idx_candidate_admission_manifest', 'idx_candidate_admission_snapshot']) {
    if (!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='index' AND name=?").get(index)) throw new MigrationError(`${context} 缺少索引 ${index}`);
  }
  for (const trigger of ['trg_candidate_admission_insert_contract', 'trg_candidate_admission_immutable_update', 'trg_candidate_admission_immutable_delete']) {
    if (!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='trigger' AND name=?").get(trigger)) throw new MigrationError(`${context} 缺少触发器 ${trigger}`);
  }
}

/** 供 O2 专项验证 fresh / reverse / re-forward。 */
export function migrateV82ForTest(db: Database.Database): void {
  migrateV82CandidateAdmission(db);
}

export const V82_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS trg_candidate_admission_insert_contract;
  DROP TRIGGER IF EXISTS trg_candidate_admission_immutable_update;
  DROP TRIGGER IF EXISTS trg_candidate_admission_immutable_delete;
  DROP INDEX IF EXISTS idx_candidate_admission_manifest;
  DROP INDEX IF EXISTS idx_candidate_admission_snapshot;
  DROP TABLE IF EXISTS decision_candidate_admissions;
`;

export const migration: VersionedMigration = {
  version: 82,
  label: 'V6.2 O2：统一候选信封与准入追加式明细账',
  statements: [],
  run: migrateV82CandidateAdmission,
};
