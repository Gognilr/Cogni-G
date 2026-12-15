'use strict';

/* V5.7 S5：真实 Electron + SQLite 路径验证本地秘密值不得退化为 plain/Base64。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, safeStorage } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dist = (...parts) => path.join(root, 'dist', ...parts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v57-s5-'));
  const original = {
    available: safeStorage.isEncryptionAvailable,
    encrypt: safeStorage.encryptString,
    decrypt: safeStorage.decryptString,
  };
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's5.db'));
    const db = database.getDatabase();
    const { backupService } = require(dist('services', 'backup-service'));
    const { settingsRepository } = require(dist('repositories', 'settings-repository'));
    const { runManifestService } = require(dist('services', 'run-manifest-service'));
    const settingKey = 'backup_password_enc';
    const password = 'SafePass1';
    assert.strictEqual(backupService.hasStoredPassword(), false);

    // safeStorage 正常时仍走 OS keystore 格式。
    safeStorage.isEncryptionAvailable = () => true;
    safeStorage.encryptString = value => Buffer.from(`safe:${value}`, 'utf8');
    safeStorage.decryptString = value => {
      const decoded = Buffer.from(value).toString('utf8');
      if (!decoded.startsWith('safe:')) throw new Error('unexpected safeStorage payload');
      return decoded.slice(5);
    };
    assert.deepStrictEqual(backupService.setStoredPassword(password), { success: true });
    assert(settingsRepository.get(settingKey).startsWith('enc:'), 'safeStorage 可用时必须写 enc:');
    assert.strictEqual(backupService.hasStoredPassword(), true);
    assert.strictEqual(backupService.getStoredPassword(), password);

    // safeStorage 不可用时必须走认证 AES-GCM envelope，绝不能新写 plain: / Base64。
    safeStorage.isEncryptionAvailable = () => false;
    assert.deepStrictEqual(backupService.setStoredPassword(password), { success: true });
    const aesValue = settingsRepository.get(settingKey);
    assert(aesValue.startsWith('aes:v1:'), 'safeStorage 不可用时必须写 aes:v1:');
    assert.strictEqual(backupService.hasStoredPassword(), true);
    assert(!aesValue.startsWith('plain:'), '禁止新写 plain:');
    assert.notStrictEqual(aesValue, `plain:${Buffer.from(password).toString('base64')}`);
    assert.strictEqual(backupService.getStoredPassword(), password);

    // 旧 model_configs 的实际 IPC 落库仓储同样不得在降级时写 API key 明文。
    settingsRepository.upsertModelConfig({
      model_name: 'S5', model_code: 's5-local-protection', provider: 'local', endpoint_url: 'http://127.0.0.1',
      api_key: 'model-secret-s5', priority: 1, timeout_seconds: 10, max_tokens: 100,
    });
    const modelRow = db.prepare("SELECT id, api_key_encrypted FROM model_configs WHERE model_code='s5-local-protection'").get();
    assert(modelRow.api_key_encrypted.startsWith('aes:v1:'), '模型 API key 在降级环境必须使用 AES-GCM');
    assert(!modelRow.api_key_encrypted.includes('model-secret-s5'), '模型 API key 不得明文落库');
    assert.strictEqual(settingsRepository.getEnabledModelConfigs().find(x => x.id === modelRow.id)?.api_key_encrypted, 'model-secret-s5', 'API key 仅在受控服务读取时解封');

    // 恢复映射原始值也必须经过同一退化边界，不得因 safeStorage 缺失落原文。
    const { desensitizationPipeline } = require(dist('services', 'desensitization-pipeline'));
    const mapped = desensitizationPipeline.encryptFieldValue('mapping-secret-s5');
    assert(mapped.startsWith('aes:v1:'), '恢复映射在降级环境必须使用 AES-GCM');
    assert(!mapped.includes('mapping-secret-s5'), '恢复映射不得写原文');
    assert.strictEqual(desensitizationPipeline.decryptFieldValue(mapped), 'mapping-secret-s5');

    // 历史 plain: 仅允许受控的一次迁移；迁移后 DB 中不得留下该格式，且必须留最小审计。
    settingsRepository.set(settingKey, `plain:${Buffer.from(password).toString('base64')}`);
    assert.strictEqual(backupService.hasStoredPassword(), true);
    assert.ok(settingsRepository.get(settingKey).startsWith('plain:'), '状态查询不得迁移旧口令');
    assert.strictEqual(backupService.getStoredPassword(), password, '历史 plain: 应仅在成功迁移后可读');
    const migrated = settingsRepository.get(settingKey);
    assert(migrated.startsWith('aes:v1:'), '历史 plain: 必须迁移为 AES-GCM');
    const migrationAudit = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='BACKUP_PASSWORD_LEGACY_MIGRATED' ORDER BY id DESC LIMIT 1").get();
    assert(migrationAudit, '历史 plain: 迁移必须写最小审计');
    assert(!migrationAudit.detail_json.includes(password), '迁移审计不得记录密码原文');

    // 无法解密的密文不得降级为明文或被自动备份继续使用。
    settingsRepository.set(settingKey, 'aes:v1:not-valid-ciphertext');
    assert.strictEqual(backupService.hasStoredPassword(), false, '损坏密文不可显示为已设置');
    assert.strictEqual(backupService.getStoredPassword(), null, '损坏密文必须阻断读取');
    assert.strictEqual(settingsRepository.get(settingKey), 'aes:v1:not-valid-ciphertext', '失败不得改写为 plain:');
    safeStorage.isEncryptionAvailable = () => true;
    safeStorage.encryptString = () => { throw new Error('keystore failure'); };
    safeStorage.decryptString = () => { throw new Error('keystore failure'); };
    settingsRepository.set(settingKey, `enc:${Buffer.from('safe:' + password).toString('base64')}`);
    assert.strictEqual(backupService.getStoredPassword(), null, '已有 enc: 在 keystore 故障时必须阻断，不能用 Base64 回退');
    assert.strictEqual(backupService.hasStoredPassword(), false, '不可解密的已有密文不能显示为可用');

    // 现有运行快照的 C 类值在 safeStorage 不可用时也应保持 AES-GCM，不把原值写入 SQLite。
    safeStorage.isEncryptionAvailable = () => false;
    const code = `S5_SECRET_${Date.now()}`;
    db.prepare("INSERT INTO field_classification (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, updated_at, enabled) VALUES (?, 'process', 'C', 0, 0, 's5', datetime('now'), 1)").run(code);
    const manifestId = runManifestService.createOn(db, {
      entityType: 'whatif_snapshot', entityId: 570501,
      inputSnapshot: { field_code: code, actual_value: 91.23, api_key: 'credential-s5' },
    });
    const snapshot = db.prepare('SELECT payload_json, encryption_mode FROM decision_run_snapshots WHERE manifest_id=?').get(manifestId);
    assert(snapshot.encryption_mode.includes('aes-gcm'), 'C 类快照在降级环境必须使用 AES-GCM');
    assert(!snapshot.payload_json.includes('91.23') && !snapshot.payload_json.includes('credential-s5'), 'C 类值/凭据不得明文写入快照');

    console.log('V5.7 S5 local protection regression passed');
  } finally {
    safeStorage.isEncryptionAvailable = original.available;
    safeStorage.encryptString = original.encrypt;
    safeStorage.decryptString = original.decrypt;
    try { database && database.closeDatabase(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
}).then(() => app.quit()).catch(error => {
  console.error(error);
  // ⚠ 必须用 app.exit(1)：Electron 下 app.quit() 会吞掉 process.exitCode，
  // 断言失败也会以 exit 0 收场，导致本测试段在 verify 链中形同虚设（2026-07-18 实测确认）。
  app.exit(1);
});
