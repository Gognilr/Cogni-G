/**
 * 迁移 v100：J82 · 开发态合成演示证据快照的受控清除边界。
 *
 * v2 生产证据快照默认不可删除（C1）。V6.5 seed-factory 也会在
 * DEVELOPMENT/DEMO 库里生成带完整 v2 合同的演示快照；这类行不是客户生产证据，
 * 但若沿用全局删除阻断，demo.clear 会在快照处失败，连带任务与 historian 也无法回收。
 *
 * 例外只由三项事实合取打开：
 *   ① 行明确标成 SYNTHETIC_DEMO；
 *   ② 行有演示 pack_id（没有血缘落款的行仍按 C1 保护）；
 *   ③ 当前库的 active runtime mode 是 DEMO/DEVELOPMENT（生产库永远不放行）。
 * 其它所有 v2 行继续命中 C1_SNAPSHOT_IMMUTABLE。
 */
import Database from 'better-sqlite3';
import { VersionedMigration, MigrationError } from './types';

const TRIGGER = 'trg_production_evidence_v2_delete_immutable';

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function installTrigger(db: Database.Database): void {
  if (!tableExists(db, 'production_evidence_snapshots')) return;
  db.exec(`DROP TRIGGER IF EXISTS ${TRIGGER}`);
  db.exec(`CREATE TRIGGER ${TRIGGER}
    BEFORE DELETE ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2
      AND NOT (
        COALESCE(OLD.data_origin,'')='SYNTHETIC_DEMO'
        AND OLD.pack_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM system_runtime_profiles p
          WHERE p.is_active=1 AND p.mode IN ('DEMO','DEVELOPMENT')
        )
      )
    BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_IMMUTABLE'); END`);
}

function verify(db: Database.Database): void {
  if (!tableExists(db, 'production_evidence_snapshots')) return;
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(TRIGGER) as { sql?: string } | undefined;
  const sql = String(row?.sql || '');
  if (!sql || !/SYNTHETIC_DEMO/.test(sql) || !/system_runtime_profiles/.test(sql)
    || !/C1_SNAPSHOT_IMMUTABLE/.test(sql)) {
    throw new MigrationError('[v100] v2 删除触发器未落到开发态 synthetic 受控边界');
  }
}

/** 供迁移可靠性夹具调用。 */
export function migrateV100ForTest(db: Database.Database): void {
  installTrigger(db);
  verify(db);
}

/** 回滚到 v99 的全量 C1 删除阻断语义。 */
export const V100_REVERSE_SQL = `
  DROP TRIGGER IF EXISTS ${TRIGGER};
  CREATE TRIGGER ${TRIGGER}
    BEFORE DELETE ON production_evidence_snapshots
    WHEN OLD.snapshot_contract_version=2
    BEGIN SELECT RAISE(ABORT, 'C1_SNAPSHOT_IMMUTABLE'); END;
`;

export const migration: VersionedMigration = {
  version: 100,
  label: 'V6.7 J82：开发态合成证据快照受控清除边界',
  statements: [],
  run: (db) => {
    db.transaction(() => {
      installTrigger(db);
      verify(db);
    })();
  },
};

