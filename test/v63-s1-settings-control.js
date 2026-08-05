'use strict';

/** V6.3 S1 · TC63-SETTINGS：真实 Electron/SQLite/IPC 的设置分区、秘密迁移与轮换反例。 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain, safeStorage } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v63-s1-'));
  const originalHandle = ipcMain.handle;
  const originalAvailable = safeStorage.isEncryptionAvailable;
  const originalEncrypt = safeStorage.encryptString;
  const originalDecrypt = safeStorage.decryptString;
  let database;
  let context;
  let passed = 0;
  const check = (condition, message) => { assert(condition, message); passed += 1; };
  try {
    app.setPath('userData', dir);
    // 测试仍验证受保护 envelope/用途隔离；固定 stub 避免开发 Electron 的 DPAPI 身份漂移。
    safeStorage.isEncryptionAvailable = () => true;
    safeStorage.encryptString = value => Buffer.from(`s1-safe:${value}`, 'utf8');
    safeStorage.decryptString = value => {
      const raw = value.toString('utf8');
      if (!raw.startsWith('s1-safe:')) throw new Error('invalid s1 safeStorage payload');
      return raw.slice('s1-safe:'.length);
    };

    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 's1.db'));
    const db = database.getDatabase();
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const originalAudit = auditRepository.writeAuditLog;
    const now = '2026-08-05T00:00:00.000Z';
    const addUser = (username, role) => Number(db.prepare(`INSERT INTO users
      (username,display_name,password_hash,role,is_active,created_at) VALUES (?,?,?,?,1,?)`)
      .run(username, username, 'test-only-hash', role, now).lastInsertRowid);
    const adminId = addUser('s1-admin', 'admin');
    const operatorId = addUser('s1-operator', 'operator');
    const setRaw = (key, value) => db.prepare(`INSERT INTO app_settings(setting_key,setting_value,updated_at) VALUES(?,?,?)
      ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value,updated_at=excluded.updated_at`).run(key, value, now);
    const getRaw = key => db.prepare('SELECT setting_value FROM app_settings WHERE setting_key=?').get(key)?.setting_value ?? null;

    const pair = crypto.generateKeyPairSync('ed25519');
    const legacyPrivate = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const legacyPublic = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const legacyCollab = JSON.stringify({ privateKeyPem: legacyPrivate, publicKeyPem: legacyPublic });
    const legacyHmac = crypto.randomBytes(32);
    setRaw('collab_machine_signing_key_v1', legacyCollab);
    setRaw('desens_hmac_key', legacyHmac.toString('base64'));
    setRaw('super_dev_password_hash', 'argon2-secret-material');
    setRaw('backup_password_encrypted', 'enc:backup-secret-material');
    setRaw('theme', 'dark');

    const handlers = new Map();
    ipcMain.handle = (channel, handler) => {
      assert(!handlers.has(channel), `重复 handler: ${channel}`);
      handlers.set(channel, handler);
    };
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const ctx = context.createIpcContext();
    require(path.join(root, 'dist', 'main', 'ipc', 'settings-control')).registerSettingsControlHandlers(ctx);
    const invoke = async (channel, input) => {
      const handler = handlers.get(channel);
      assert(handler, `未注册 handler: ${channel}`);
      return handler({}, input);
    };
    const admin = { id: adminId, username: 's1-admin', display_name: 'S1 管理员', role: 'admin' };
    const operator = { id: operatorId, username: 's1-operator', display_name: 'S1 操作员', role: 'operator' };
    const { capabilityManager } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    const issue = () => capabilityManager.issue('settings.control.admin');

    context.setCurrentUser(operator);
    const publicList = await invoke('settingsControl:listPreferences', undefined);
    check(publicList.ok && publicList.data.theme === 'dark', '公开偏好必须可读');
    check(!('collab_machine_signing_key_v1' in publicList.data) && !('desens_hmac_key' in publicList.data)
      && !('super_dev_password_hash' in publicList.data) && !('backup_password_encrypted' in publicList.data),
      'renderer 公开偏好列表不得包含任何秘密材料');

    const secretRead = await invoke('settingsControl:getPreference', { key: 'desens_hmac_key' });
    check(!secretRead.ok && secretRead.errorCode === 'INVALID_PARAM', 'operator 通过单键读取秘密必须拒绝');
    const unknownWrite = await invoke('settingsControl:setPreference', { key: 'unknown_setting_key', value: 'x' });
    check(!unknownWrite.ok && getRaw('unknown_setting_key') === null, '未知键不得写入');

    const batchBypass = await invoke('settingsControl:setPreferences', { values: { theme: 'light', dp_budget_daily_limit: '9999' } });
    check(!batchBypass.ok && getRaw('theme') === 'dark' && getRaw('dp_budget_daily_limit') === null,
      '单键等价批量绕过必须整批回滚');
    const crossUserState = await invoke('settingsControl:setPreference', { key: `ui_state:${adminId}:page-settings`, value: '{}' });
    check(!crossUserState.ok, 'renderer 不得写入其他用户的页面状态');

    // operator 即使拿到该操作 token，也不能调用具名管理员策略 IPC。
    const operatorToken = issue();
    const operatorDp = await invoke('settingsControl:setDpBudgetLimit', { limit: 100, capabilityToken: operatorToken });
    check(!operatorDp.ok && operatorDp.errorCode === 'UNAUTHORIZED' && getRaw('dp_budget_daily_limit') === null,
      'DP 预算策略必须 admin + capability');

    context.setCurrentUser(admin);
    const noToken = await invoke('settingsControl:setBackupPolicy', { enabled: true, retention_count: 7, path: '', capabilityToken: 'missing' });
    check(!noToken.ok && getRaw('auto_backup_hours') === null, '具名系统策略没有有效 capability 时不得落库');

    // 迁移审计故障：legacy 必须保留，protected 记录不得残留，随后可原样重放。
    auditRepository.writeAuditLog = () => { throw new Error('injected migration audit failure'); };
    let token = issue();
    const migrateFault = await invoke('settingsControl:migrateSecrets', { capabilityToken: token });
    check(!migrateFault.ok && getRaw('collab_machine_signing_key_v1') === legacyCollab
      && getRaw('desens_hmac_key') === legacyHmac.toString('base64')
      && getRaw('protected_secret.v1.collab_machine_signing_key_v1') === null
      && getRaw('protected_secret.v1.desens_hmac_key') === null,
      '秘密迁移审计失败不得留下部分状态');
    auditRepository.writeAuditLog = originalAudit;

    token = issue();
    const migrated = await invoke('settingsControl:migrateSecrets', { capabilityToken: token });
    check(migrated.ok && migrated.data.active_versions.collab_machine_signing_key_v1 === 1
      && migrated.data.active_versions.desens_hmac_key === 1, 'legacy 秘密必须迁入版本 1');
    check(getRaw('collab_machine_signing_key_v1') === null && getRaw('desens_hmac_key') === null,
      '迁移成功后必须删除明文 legacy 副本');
    check(getRaw('protected_secret.v1.collab_machine_signing_key_v1').includes('enc:')
      && !getRaw('protected_secret.v1.collab_machine_signing_key_v1').includes('PRIVATE KEY'),
      '受保护记录只能保存密文 envelope，不能包含私钥原文');

    const { protectedSettingsSecretService } = require(path.join(root, 'dist', 'services', 'protected-settings-secret-service'));
    const payload = Buffer.from('s1-old-signature');
    const oldSignature = crypto.sign(null, payload, legacyPrivate);
    const oldPseudo = 'P_' + crypto.createHmac('sha256', legacyHmac).update('F_S1:legacy').digest().subarray(0, 6).toString('hex').toUpperCase();

    token = issue();
    const rotated = await invoke('settingsControl:rotateSecrets', {
      names: ['collab_machine_signing_key_v1', 'desens_hmac_key'], capabilityToken: token,
    });
    check(rotated.ok && rotated.data.active_versions.collab_machine_signing_key_v1 === 2
      && rotated.data.active_versions.desens_hmac_key === 2, '两类密钥必须原子轮换到版本 2');
    check(protectedSettingsSecretService.verifyCollabMachineSignature(payload, oldSignature).version === 1,
      '轮换后旧 Ed25519 签名仍须由保留的 v1 公钥验证');
    check(protectedSettingsSecretService.verifyHmacPseudonym('F_S1', 'legacy', oldPseudo).version === 1,
      '轮换后旧 HMAC 伪名仍须由保留的 v1 密钥验证');

    // 轮换审计失败不推进 active_version，也不能追加幽灵版本。
    const beforeFault = getRaw('protected_secret.v1.desens_hmac_key');
    auditRepository.writeAuditLog = () => { throw new Error('injected rotation audit failure'); };
    token = issue();
    const rotateFault = await invoke('settingsControl:rotateSecrets', { names: ['desens_hmac_key'], capabilityToken: token });
    check(!rotateFault.ok && getRaw('protected_secret.v1.desens_hmac_key') === beforeFault,
      '密钥轮换审计失败必须无状态残留');
    auditRepository.writeAuditLog = originalAudit;

    // 模拟“新 envelope 已在、legacy 删除前中断”：重放只清理冗余 legacy，不改 active version。
    setRaw('desens_hmac_key', legacyHmac.toString('base64'));
    token = issue();
    const replay = await invoke('settingsControl:migrateSecrets', { capabilityToken: token });
    check(replay.ok && replay.data.active_versions.desens_hmac_key === 2 && getRaw('desens_hmac_key') === null,
      '迁移中断必须可重放且不回退 active key version');

    // DP/备份策略审计故障同事务回滚；actor 只能取主进程会话。
    setRaw('dp_budget_daily_limit', '100');
    auditRepository.writeAuditLog = () => { throw new Error('injected policy audit failure'); };
    token = issue();
    const dpFault = await invoke('settingsControl:setDpBudgetLimit', { limit: 9999, capabilityToken: token });
    check(!dpFault.ok && getRaw('dp_budget_daily_limit') === '100', 'DP 预算审计失败不得残留超范围策略');
    auditRepository.writeAuditLog = originalAudit;

    token = issue();
    const dpOk = await invoke('settingsControl:setDpBudgetLimit', { limit: 250, capabilityToken: token });
    check(dpOk.ok && getRaw('dp_budget_daily_limit') === '250', 'DP 预算必须通过具名管理员 IPC 更新');
    const audit = db.prepare("SELECT operator_name FROM audit_logs WHERE action_code='DP_BUDGET_LIMIT_UPDATED' ORDER BY id DESC LIMIT 1").get();
    check(audit && audit.operator_name === 'S1 管理员', '审计 actor 必须来自主进程会话，renderer 无伪造参数');

    const postList = await invoke('settingsControl:listPreferences', undefined);
    check(postList.ok && Object.keys(postList.data).every(key => !key.startsWith('protected_secret.')),
      '轮换后 renderer 仍不得获得 protected envelope');

    console.log(`TC63-SETTINGS: ${passed} assertions passed`);
  } catch (error) {
    console.error(error && error.stack ? error.stack : error);
    // Electron 下 app.quit() 会吞掉 process.exitCode；失败路径必须显式传出非零码。
    app.exit(1);
  } finally {
    ipcMain.handle = originalHandle;
    safeStorage.isEncryptionAvailable = originalAvailable;
    safeStorage.encryptString = originalEncrypt;
    safeStorage.decryptString = originalDecrypt;
    try { if (database) database.closeDatabase(); } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    app.quit();
  }
});
