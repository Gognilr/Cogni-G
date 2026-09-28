/**
 * V6.8 Z1 · R14（2026-09-29 负责人裁定）：正式衡算模型按 R13 放开本人复核。
 *
 * v073 建的两道契约触发器（trg_reconciliation_v2_active_contract / _update_contract）除了批准人、批准时刻、
 * 定义哈希、有效期等必填项之外，还写死了 `requested_by_user_id = approved_by_user_id` 即拒绝——
 * 单人装机时正式衡算模型因此永远无法生效，只改服务层会被库层照样挡下。
 * 本迁移按原定义重建两道触发器，**只去掉「发起人 = 批准人」这一条**，其余契约原样保留；
 * 是否本人复核由服务层写进审计 detail 的 review_independence。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const NAMES = ['trg_reconciliation_v2_active_contract', 'trg_reconciliation_v2_update_contract'];

function contractTrigger(name: string, event: 'INSERT' | 'UPDATE', allowSelfReview: boolean): string {
  return `CREATE TRIGGER IF NOT EXISTS ${name}
    BEFORE ${event} ON reconciliation_models
    WHEN NEW.contract_version=2 AND NEW.status='active' AND (
      NEW.approved_by IS NULL OR length(trim(NEW.approved_by))=0 OR NEW.approved_at IS NULL
      OR NEW.requested_by_user_id IS NULL OR NEW.approved_by_user_id IS NULL${allowSelfReview ? '' : `
      OR NEW.requested_by_user_id=NEW.approved_by_user_id`}
      OR NEW.system_boundary IS NULL OR length(trim(NEW.system_boundary))=0
      OR NEW.definition_v2_json IS NULL OR NEW.definition_sha256 IS NULL
      OR length(NEW.definition_sha256)<>64 OR NEW.valid_from IS NULL OR NEW.valid_until IS NULL
      OR julianday(NEW.valid_from) IS NULL OR julianday(NEW.valid_until) IS NULL
      OR julianday(NEW.valid_from)>=julianday(NEW.valid_until)
    ) BEGIN SELECT RAISE(ABORT, 'BAL_V2_APPROVAL_CONTRACT_REQUIRED'); END`;
}

function install(db: Database.Database): void {
  for (const name of NAMES) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
  db.exec(contractTrigger(NAMES[0], 'INSERT', true));
  db.exec(contractTrigger(NAMES[1], 'UPDATE', true));
}

function verify(db: Database.Database): void {
  for (const name of NAMES) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name) as { sql?: string } | undefined;
    if (!row?.sql) throw new MigrationError(`[v107] 正式衡算契约触发器 ${name} 缺失`);
    if (/requested_by_user_id\s*=\s*NEW\.approved_by_user_id/.test(row.sql)) {
      throw new MigrationError(`[v107] 触发器 ${name} 仍禁止发起人本人批准，R14 单人衡算生效会被库层挡下`);
    }
    if (!/BAL_V2_APPROVAL_CONTRACT_REQUIRED/.test(row.sql)) throw new MigrationError(`[v107] 触发器 ${name} 丢失了批准契约`);
  }
}

export function migrateV107ForTest(db: Database.Database): void {
  install(db);
  verify(db);
}

/** 回到 v106：按 v073 原定义（含发起人≠批准人）重建两道触发器。 */
export const V107_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS ${NAMES[0]};
  DROP TRIGGER IF EXISTS ${NAMES[1]};
  ${contractTrigger(NAMES[0], 'INSERT', false)};
  ${contractTrigger(NAMES[1], 'UPDATE', false)};
`;

export const migration: VersionedMigration = {
  version: 107,
  label: 'V6.8 Z1 R14：正式衡算模型不设第二审批人（契约触发器去掉发起人≠批准人）',
  statements: [],
  run: db => db.transaction(() => {
    install(db);
    verify(db);
  })(),
};
