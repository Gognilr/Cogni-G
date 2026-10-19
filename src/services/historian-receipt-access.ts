import type Database from 'better-sqlite3';
import type { CurrentUser } from '../main/ipc-context';
import { EntityAccessError } from '../shared/entity-access-error';

/** Scope policy shared by IPC access service and explicit-connection readers. */
export function hasHistorianProcessScope(db: Database.Database, userId: number, processCode: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM users u JOIN user_access_scopes s ON s.user_id=u.id
    WHERE u.id=? AND u.is_active=1 AND (s.process_code=? OR
      (s.plant_code IS NULL AND s.unit_code IS NULL AND s.process_code IS NULL)) LIMIT 1`).get(userId, processCode));
}

export function assertHistorianProcessScope(db: Database.Database, actor: CurrentUser, processCode: string | null | undefined): void {
  if (actor.role === 'admin') return;
  const normalized = typeof processCode === 'string' ? processCode.trim() : '';
  if (!normalized || !hasHistorianProcessScope(db, actor.id, normalized)) {
    throw new EntityAccessError('ENTITY_ACCESS_DENIED', '当前账号未获得该工艺范围的访问授权');
  }
}

export function assertHistorianImportBatch(db: Database.Database, actor: CurrentUser, batchId: number): void {
  const row = db.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(batchId) as {process_code: string | null} | undefined;
  if (!row) throw new EntityAccessError('ENTITY_NOT_FOUND', '文件导入回执不存在');
  assertHistorianProcessScope(db, actor, row.process_code);
}
