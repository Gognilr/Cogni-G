/**
 * 迁移 v45：V6.0 QW1 审计仅追加强制：audit_logs UPDATE/DELETE 触发器守卫
 *
 * 由 `src/main/db-migrations.ts` 按版本拆出（只搬运，未改动任何 SQL 或逻辑）。
 * 登记项由 `./registry.ts` 汇总，本模块不自行注册。确需依赖其他版本时（如 v55 复用 v53/v54
 * 的结构校验器），必须走对方**显式导出**的符号并以 import 出现在文件头——跨版本依赖要看得见。
 */
import { VersionedMigration, MigrationError } from './types';
import { makeLogger } from '../logger';

const log = makeLogger('Migration');

export const migration: VersionedMigration = {
  // V6.0 QW1（快赢·哈希链审计）：把「审计仅追加」从**约定**升级为 **DB 层强制**。
  //
  // 既有 H2 哈希链（prev_hash/entry_hash + audit-repository.verifyChain）不动、不重建、不新增第二套实现；
  // 本包只加两只 BEFORE 触发器封住会让 verifyChain 报断裂的**改/删**面：
  //
  //  ① trg_audit_logs_append_only_update：UPDATE 仅在 OLD.entry_hash IS NULL 时放行。
  //     豁免面（经逐条核实的三条合法写路径，均只动尚未封链的行）：
  //       · audit-repository.writeAuditLog：INSERT 后回填 entry_hash（哈希含 id，必须先插后算）
  //       · database.ts backfillAuditChain：回填存量行（WHERE entry_hash IS NULL）
  //       · db-migrations v41：legacy created_at 修补（WHERE created_at IS NULL，此类行必然尚未封链）
  //     已封链行的任何一列被改动 → 立即 ABORT（此前只能事后由 verifyChain 发现，且无法定位改动者）。
  //
  //  ② trg_audit_logs_append_only_delete：DELETE 仅在该行**已被归档锚点覆盖**时放行。
  //     豁免面 = archive-maintenance-service.archiveOldAuditLogs 的唯一合法删除路径：它在同一事务内
  //     先 INSERT audit_archive_anchors(archive_first_id, archive_last_id, …) 再 DELETE，故触发器在
  //     删除时能看到锚点（同事务可见性已实测）；其余任何删除（如「清除备份历史」曾经的挖行）一律 ABORT。
  //     锚点表由 v25 建立，本包版本号在其之后，依赖顺序由迁移阶梯保证。
  //
  // 说明：不加 INSERT 守卫——链是"先插后算哈希"结构，INSERT 时 entry_hash 必为 NULL，无法在 INSERT
  // 期判定合法性；未封链的孤儿行由启动期 backfillAuditChain 兜底补链。
  version: 45,
  label: 'V6.0 QW1 审计仅追加强制：audit_logs UPDATE/DELETE 触发器守卫',
  // DDL 放在 run 内（成例见 v3/v44）而非 statements：框架契约是「run 在 statements **之后**执行」，
  // 若把 DDL 留在 statements，run 里的 fkBefore 实测于 DDL 之后 → 前后 fk_check 断言恒真空转。
  statements: [],
  run: (db) => {
    const fkBefore = (db.pragma('foreign_key_check') as unknown[]).length;

    db.exec(`CREATE TRIGGER IF NOT EXISTS trg_audit_logs_append_only_update
      BEFORE UPDATE ON audit_logs
      FOR EACH ROW WHEN OLD.entry_hash IS NOT NULL
      BEGIN
        SELECT RAISE(ABORT, 'audit_logs 仅追加：已封链行（entry_hash 已生成）不可修改');
      END`);

    db.exec(`CREATE TRIGGER IF NOT EXISTS trg_audit_logs_append_only_delete
      BEFORE DELETE ON audit_logs
      FOR EACH ROW WHEN NOT EXISTS (
        SELECT 1 FROM audit_archive_anchors
         WHERE OLD.id BETWEEN archive_first_id AND archive_last_id
      )
      BEGIN
        SELECT RAISE(ABORT, 'audit_logs 仅追加：仅归档（已写 audit_archive_anchors 锚点）可删除审计行');
      END`);

    const fkAfter = (db.pragma('foreign_key_check') as unknown[]).length;
    if (fkAfter > fkBefore) {
      throw new MigrationError(`[v45] 建触发器后 foreign_key_check 由 ${fkBefore} 升至 ${fkAfter}，已中止`);
    }
    const names = (db.prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_audit_logs_append_only_%'"
    ).all() as Array<{ name: string }>).map(r => r.name);
    if (names.length !== 2) {
      throw new MigrationError(`[v45] 仅追加守卫触发器应为 2 只，实为 ${names.length}（${names.join(',')}）`);
    }
    log.info(`[v45] audit_logs 仅追加守卫就位（foreign_key_check=${fkAfter}）`);
  },
};
