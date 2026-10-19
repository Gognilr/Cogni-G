import type Database from 'better-sqlite3';
import { RuntimeModeViolationError } from '../shared/runtime-mode-error';

/** Read permission requires a persisted mode; this never initializes profiles or writes seed audit events. */
export function assertDemoSeedAllowed(_scope: string, db: Database.Database): void {
  const mode = (db.prepare('SELECT mode FROM system_runtime_profiles WHERE is_active=1 LIMIT 1').get() as {mode: string} | undefined)?.mode;
  if (mode !== 'DEMO' && mode !== 'DEVELOPMENT') {
    throw new RuntimeModeViolationError('PRODUCTION', 'A-01①', '当前运行模式不允许读取演示数据；请在演示或开发模式使用演示包');
  }
}
