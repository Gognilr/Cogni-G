import fs from 'fs';
import Database from 'better-sqlite3';

export type ExistingDatabaseRuntimeMode = 'DEMO' | 'DEVELOPMENT' | 'PRODUCTION';

export interface ExistingDatabaseRuntimeModeProbe {
  exists: boolean;
  mode: ExistingDatabaseRuntimeMode | null;
  error: string | null;
}

const MODES = new Set<ExistingDatabaseRuntimeMode>(['DEMO', 'DEVELOPMENT', 'PRODUCTION']);

/**
 * 在正式数据库初始化之前，只读探测已有主库自己的运行模式。
 *
 * 随包语料替换发生在 initDatabase() 之前，不能借用全局数据库连接；但已有库中的
 * system_runtime_profiles 才是“这是不是生产库”的权威事实。探针只读、立即关闭，
 * 不执行迁移，也不把无法识别的库猜成任何模式。
 */
export function probeExistingDatabaseRuntimeMode(dbPath: string): ExistingDatabaseRuntimeModeProbe {
  if (!fs.existsSync(dbPath)) return { exists: false, mode: null, error: null };

  let probe: Database.Database | null = null;
  try {
    probe = new Database(dbPath, { readonly: true, fileMustExist: true });
    probe.pragma('query_only = ON');
    const hasProfiles = probe.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='system_runtime_profiles'"
    ).get();
    if (!hasProfiles) return { exists: true, mode: null, error: null };

    const row = probe.prepare(
      'SELECT mode FROM system_runtime_profiles WHERE is_active = 1 ORDER BY id DESC LIMIT 1'
    ).get() as { mode?: unknown } | undefined;
    const raw = typeof row?.mode === 'string' ? row.mode.trim().toUpperCase() : '';
    return {
      exists: true,
      mode: MODES.has(raw as ExistingDatabaseRuntimeMode) ? raw as ExistingDatabaseRuntimeMode : null,
      error: null,
    };
  } catch (error) {
    return {
      exists: true,
      mode: null,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    try { probe?.close(); } catch { /* 只读探针关闭失败不覆盖原诊断 */ }
  }
}
