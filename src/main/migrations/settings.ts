/**
 * 迁移过程中写入 `app_settings` 的 advisory 标记。
 *
 * 单独成模块是为了打破环：v3 迁移在跳过唯一索引时要写标记，运行器的迁移后校验要读同一个标记。
 * 若把它留在运行器里，版本模块就得反向 import 运行器（运行器 → registry → vNNN → 运行器），
 * 而这个环恰好会让 `LATEST_MIGRATION_VERSION` 在初始化顺序里变成 undefined——是那种只在
 * 打包态或特定加载顺序下才炸的问题。标记的定义与读写因此归到双方都依赖的下游模块。
 */
import Database from 'better-sqlite3';

/** V-2（M3）：v3 全局唯一索引因历史脏数据被跳过时的持久化标记键（app_settings）。 */
export const PENDING_UNIQUE_INDEX_SETTING = 'migration_pending__unique_idx_node_metrics_field';

/**
 * 安全写迁移标记到 app_settings（advisory，不阻断迁移主体）。value=null 删除。
 * app_settings 若尚未建表（极早期）则静默跳过。
 */
export function _setMigrationSetting(db: Database.Database, key: string, value: string | null): void {
  try {
    const exists = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='app_settings'"
    ).get();
    if (!exists) return;
    if (value === null) {
      db.prepare('DELETE FROM app_settings WHERE setting_key = ?').run(key);
    } else {
      db.prepare(
        `INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at`
      ).run(key, value);
    }
  } catch { /* advisory：标记写失败不阻断迁移 */ }
}
