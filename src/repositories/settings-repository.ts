import { getDatabase } from '../main/database';
import { decryptLocalSecret, encryptLocalSecret } from '../services/local-secret-protection';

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
    // 统一秘密值边界：OS keystore 不可用时仍使用 AES-GCM envelope，绝不写裸 key。
    const encryptedApiKey = this.encryptApiKey(config.api_key);
    db.prepare(`
      INSERT INTO model_configs (model_name, model_code, provider, endpoint_url, api_key_encrypted, priority, timeout_seconds, max_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(model_code) DO UPDATE SET model_name=excluded.model_name, provider=excluded.provider, endpoint_url=excluded.endpoint_url,
        api_key_encrypted=excluded.api_key_encrypted, priority=excluded.priority, timeout_seconds=excluded.timeout_seconds, max_tokens=excluded.max_tokens
    `).run(config.model_name, config.model_code, config.provider, config.endpoint_url, encryptedApiKey, config.priority, config.timeout_seconds, config.max_tokens);
  }

  private encryptApiKey(plain: string): string {
    if (!plain) return '';
    try {
      return encryptLocalSecret(plain, 'model-config-api-key').value;
    } catch (e) {
      // 拒绝保存，不能以明文弥补加密失败。
      throw new Error(`API Key 本机加密失败，已拒绝保存: ${(e as Error).message}`);
    }
  }

  private decryptApiKey(stored: string | null): string | null {
    if (!stored) return stored;
    try {
      if (stored.startsWith('enc:') || stored.startsWith('aes:v1:')) {
        return decryptLocalSecret(stored, 'model-config-api-key');
      }
      // 向后兼容历史无前缀明文；下一次保存会自动迁移，绝不产生新的明文记录。
      return stored;
    } catch (e) {
      console.error('[settings-repository] decrypt API key failed:', (e as Error).message);
      return null;
    }
  }

  /** 提供给 DesensitizationPipeline.loadSensitiveTerms() 使用 */
  getSetting(key: string): string | null {
    return this.get(key);
  }

  deleteModelConfig(id: number): void {
    const db = getDatabase();
    db.prepare('DELETE FROM model_configs WHERE id = ?').run(id);
  }

}

export const settingsRepository = new SettingsRepository();
