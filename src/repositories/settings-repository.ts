import { getDatabase } from '../main/database';

export class SettingsRepository {
  get(key: string): string | null {
    const db = getDatabase();
    const row = db.prepare('SELECT setting_value FROM app_settings WHERE setting_key = ?').get(key) as { setting_value: string } | undefined;
    return row ? row.setting_value : null;
  }

  getMultiple(keys: string[]): Record<string, string> {
    const db = getDatabase();
    const placeholders = keys.map(() => '?').join(',');
    const rows = db.prepare(`SELECT setting_key, setting_value FROM app_settings WHERE setting_key IN (${placeholders})`).all(...keys) as { setting_key: string; setting_value: string }[];
    const result: Record<string, string> = {};
    for (const row of rows) {
      result[row.setting_key] = row.setting_value;
    }
    return result;
  }

  getAll(): Record<string, string> {
    const db = getDatabase();
    const rows = db.prepare('SELECT setting_key, setting_value FROM app_settings ORDER BY setting_key').all() as { setting_key: string; setting_value: string }[];
    const result: Record<string, string> = {};
    for (const row of rows) {
      result[row.setting_key] = row.setting_value;
    }
    return result;
  }

  delete(key: string): void {
    const db = getDatabase();
    db.prepare('DELETE FROM app_settings WHERE setting_key = ?').run(key);
  }

  set(key: string, value: string): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(setting_key) DO UPDATE SET setting_value = ?, updated_at = ?
    `).run(key, value, now, value, now);
  }

  setMultiple(settings: Record<string, string>): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    const upsert = db.prepare(`
      INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(setting_key) DO UPDATE SET setting_value = ?, updated_at = ?
    `);
    const tx = db.transaction(() => {
      for (const [key, value] of Object.entries(settings)) {
        upsert.run(key, value, now, value, now);
      }
    });
    tx();
  }

  listModelConfigs(): Array<{ id: number; model_name: string; model_code: string; provider: string; endpoint_url: string; is_enabled: number; priority: number; timeout_seconds: number; max_tokens: number }> {
    const db = getDatabase();
    return db.prepare('SELECT id, model_name, model_code, provider, endpoint_url, is_enabled, priority, timeout_seconds, max_tokens FROM model_configs ORDER BY priority').all() as Array<{ id: number; model_name: string; model_code: string; provider: string; endpoint_url: string; is_enabled: number; priority: number; timeout_seconds: number; max_tokens: number }>;
  }

  getEnabledModelConfigs(): Array<{ id: number; model_name: string; model_code: string; provider: string; endpoint_url: string; api_key_encrypted: string | null; timeout_seconds: number; max_tokens: number }> {
    const db = getDatabase();
    const rows = db.prepare('SELECT id, model_name, model_code, provider, endpoint_url, api_key_encrypted, timeout_seconds, max_tokens FROM model_configs WHERE is_enabled = 1 ORDER BY priority').all() as Array<{ id: number; model_name: string; model_code: string; provider: string; endpoint_url: string; api_key_encrypted: string | null; timeout_seconds: number; max_tokens: number }>;
    // 严重问题1.3：返回时解密 API Key（透明对调用方）
    return rows.map(r => ({
      ...r,
      api_key_encrypted: this.decryptApiKey(r.api_key_encrypted),
    }));
  }

  upsertModelConfig(config: { model_name: string; model_code: string; provider: string; endpoint_url: string; api_key: string; priority: number; timeout_seconds: number; max_tokens: number }): void {
    const db = getDatabase();
    // 严重问题1.3：保存前使用 Electron safeStorage 加密 API Key
    const encryptedApiKey = this.encryptApiKey(config.api_key);
    db.prepare(`
      INSERT INTO model_configs (model_name, model_code, provider, endpoint_url, api_key_encrypted, priority, timeout_seconds, max_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(model_code) DO UPDATE SET model_name=excluded.model_name, provider=excluded.provider, endpoint_url=excluded.endpoint_url,
        api_key_encrypted=excluded.api_key_encrypted, priority=excluded.priority, timeout_seconds=excluded.timeout_seconds, max_tokens=excluded.max_tokens
    `).run(config.model_name, config.model_code, config.provider, config.endpoint_url, encryptedApiKey, config.priority, config.timeout_seconds, config.max_tokens);
  }

  /**
   * 严重问题1.3：用 Electron safeStorage 加密 API Key
   * safeStorage 在 macOS 用 Keychain，Windows 用 DPAPI，Linux 用 libsecret
   * 加密结果以 'enc:' 为前缀的 base64 字符串存储，便于识别新旧格式
   */
  private encryptApiKey(plain: string): string {
    if (!plain) return '';
    try {
      // 延迟引入避免单元测试时缺失electron环境
      const { safeStorage } = require('electron');
      if (safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable()) {
        const encrypted = safeStorage.encryptString(plain);
        return 'enc:' + encrypted.toString('base64');
      }
    } catch (e) {
      // safeStorage 不可用时降级到明文（仅开发/测试环境）
      console.warn('[settings-repository] safeStorage unavailable, storing API key in plain text:', (e as Error).message);
    }
    return plain;
  }

  private decryptApiKey(stored: string | null): string | null {
    if (!stored) return stored;
    if (!stored.startsWith('enc:')) {
      // 兼容旧的明文 key
      return stored;
    }
    try {
      const { safeStorage } = require('electron');
      const buf = Buffer.from(stored.substring(4), 'base64');
      return safeStorage.decryptString(buf);
    } catch (e) {
      console.error('[settings-repository] decrypt API key failed:', (e as Error).message);
      return null;
    }
  }

  /** 提供给 DesensitizationPipeline.loadSensitiveTerms() 使用 */
  getSetting(key: string): string | null {
    const db = getDatabase();
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  deleteModelConfig(id: number): void {
    const db = getDatabase();
    db.prepare('DELETE FROM model_configs WHERE id = ?').run(id);
  }

  saveUpdateLog(log: { from_version: string; to_version: string; update_file_path?: string; update_hash?: string; operator_name?: string }): { id: number } {
    const db = getDatabase();
    // 安全修复：只保存文件名，去除绝对路径（防止路径泄露操作员环境信息）
    const safeFilePath = log.update_file_path
      ? require('path').basename(log.update_file_path)
      : null;
    const result = db.prepare(`
      INSERT INTO app_update_logs (from_version, to_version, update_file_path, update_hash, operator_name)
      VALUES (?, ?, ?, ?, ?)
    `).run(log.from_version, log.to_version, safeFilePath, log.update_hash ?? null, log.operator_name ?? null);
    return { id: Number(result.lastInsertRowid) };
  }

  listUpdateLogs(): Array<{ id: number; from_version: string; to_version: string; update_file_path: string | null; status: string; updated_at: string; operator_name: string | null }> {
    const db = getDatabase();
    return db.prepare('SELECT id, from_version, to_version, update_file_path, status, updated_at, operator_name FROM app_update_logs ORDER BY updated_at DESC').all() as Array<{ id: number; from_version: string; to_version: string; update_file_path: string | null; status: string; updated_at: string; operator_name: string | null }>;
  }

  updateLogStatus(id: number, status: string, errorMessage?: string): void {
    const db = getDatabase();
    if (errorMessage) {
      db.prepare('UPDATE app_update_logs SET status = ?, error_message = ?, updated_at = datetime("now") WHERE id = ?').run(status, errorMessage, id);
    } else {
      db.prepare('UPDATE app_update_logs SET status = ?, updated_at = datetime("now") WHERE id = ?').run(status, id);
    }
  }
}

export const settingsRepository = new SettingsRepository();