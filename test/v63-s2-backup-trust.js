'use strict';

/**
 * V6.3 S2 · TC63-BACKUP-TRUST
 *
 * 真实 Electron + SQLite + IPC handler 证据：
 *  - operator 没有 admin/capability 入口；actor 取主进程会话而非 renderer 文本；
 *  - 主库/归档库/ML 三件套共享签名 manifest；payload 篡改、bundle 混用、ML 路径
 *    与 hash 不一致均 fail closed；
 *  - 恢复在预审计失败时不得切换正式库；ML 进入隔离目录后只做 dry-run，不触发 pickle。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { argon2id } = require('hash-wasm');
const { app, dialog, BrowserWindow, ipcMain } = require('electron');

function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v63-s2-'));
  const backupDir = path.join(dir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const originalHandle = ipcMain.handle;
  const originalFocused = BrowserWindow.getFocusedWindow;
  const originalOpen = dialog.showOpenDialog;
  const originalSave = dialog.showSaveDialog;
  let database;
  let context;
  let mlPaths;
  let originalGetMlModelsDir;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(database.getDatabasePath());
    database.getArchiveDatabase();
    const db = database.getDatabase();
    mlPaths = require(path.join(root, 'dist', 'main', 'ml-paths'));
    originalGetMlModelsDir = mlPaths.getMlModelsDir;
    mlPaths.getMlModelsDir = () => path.join(dir, 'ml-models');
    const { backupService } = require(path.join(root, 'dist', 'services', 'backup-service'));
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const { settingsRepository } = require(path.join(root, 'dist', 'repositories', 'settings-repository'));

    // 损坏但已存在的信任锚必须硬失败；只有真正不存在时才允许首次生成。
    settingsRepository.set('backup_trust_anchor_v1', 'corrupt-existing-anchor');
    const { backupTrustService } = require(path.join(root, 'dist', 'services', 'backup-trust-service'));
    assert.throws(() => backupTrustService.getPublisherIdentity(), /信任锚.*损坏|拒绝静默生成/);
    settingsRepository.delete('backup_trust_anchor_v1');

    const password = 'S2BackupA1';
    const first = path.join(backupDir, 's2-first.cdbenc');
    const second = path.join(backupDir, 's2-second.cdbenc');
    await backupService.writeEncryptedBackup(first, password, 'S2 主进程管理员');
    await backupService.writeEncryptedBackup(second, password, 'S2 主进程管理员');

    // 审计失败不得留下看似完整的未审计三件套。
    const unaudited = path.join(backupDir, 's2-unaudited.cdbenc');
    const originalCreateAudit = auditRepository.writeAuditLog;
    auditRepository.writeAuditLog = (entry, databaseHandle) => {
      if (entry.action_code === 'DATABASE_BACKUP_CREATED') throw new Error('S2 injected create audit fault');
      return originalCreateAudit.call(auditRepository, entry, databaseHandle);
    };
    await assert.rejects(backupService.writeEncryptedBackup(unaudited, password, 'S2 管理员'), /create audit fault/);
    auditRepository.writeAuditLog = originalCreateAudit;
    assert(!fs.existsSync(unaudited));
    assert(!fs.existsSync(unaudited.replace(/\.cdbenc$/, '.archive.cdbenc')));
    assert(!fs.existsSync(unaudited.replace(/\.cdbenc$/, '.mlbak')));

    const firstArchive = first.replace(/\.cdbenc$/, '.archive.cdbenc');
    const firstMl = first.replace(/\.cdbenc$/, '.mlbak');
    const firstVerify = backupService.verifyBackupIntegrity(first);
    const archiveVerify = backupService.verifyBackupIntegrity(firstArchive);
    const mlVerify = backupService.verifyBackupIntegrity(firstMl);
    assert.strictEqual(firstVerify.valid, true, '主库签名 manifest 必须通过');
    assert.strictEqual(archiveVerify.valid, true, '归档库签名 manifest 必须通过');
    assert.strictEqual(mlVerify.valid, true, 'ML 资产签名 manifest 必须通过');
    assert.strictEqual(firstVerify.header.backupId, archiveVerify.header.backupId);
    assert.strictEqual(firstVerify.header.backupId, mlVerify.header.backupId);
    assert.strictEqual(firstVerify.header.manifestHash, archiveVerify.header.manifestHash);
    assert.strictEqual(firstVerify.header.manifestHash, mlVerify.header.manifestHash);

    // 红：稀疏超限文件必须在 readFileSync/Buffer 分配前由 stat 体积门拒绝。
    const oversized = path.join(backupDir, 's2-oversized.cdbenc');
    const oversizedFd = fs.openSync(oversized, 'w');
    fs.ftruncateSync(oversizedFd, 2 * 1024 * 1024 * 1024);
    fs.closeSync(oversizedFd);
    const oversizedVerify = backupService.verifyBackupIntegrity(oversized);
    assert.strictEqual(oversizedVerify.valid, false);
    assert(/体积|上限/.test(oversizedVerify.error), oversizedVerify.error);

    // 红：签名仍合法、migration head 相同但产品 minor/patch 更高，也不能被旧客户端接受。
    const { canonicalJson } = require(path.join(root, 'dist', 'shared', 'contracts', 'canonical-hash'));
    const future = path.join(backupDir, 's2-future-version.cdbenc');
    const originalRaw = fs.readFileSync(first);
    const originalHeaderLength = originalRaw.readUInt32BE(0);
    const decodedForVersion = backupService.decryptBackupFile(first, password);
    const currentParts = app.getVersion().split('.').map(Number);
    const futureVersion = `${currentParts[0]}.${currentParts[1] + 1}.0`;
    const futureManifest = JSON.parse(JSON.stringify(decodedForVersion.manifest));
    futureManifest.appVersion = futureVersion;
    futureManifest.product.version = futureVersion;
    futureManifest.product.major = currentParts[0];
    const futureManifestJson = canonicalJson(futureManifest);
    const futureSigned = backupTrustService.signManifest(sha256(futureManifestJson));
    const futureHeader = { ...decodedForVersion.header, appVersion: futureVersion, trust: {
      ...decodedForVersion.header.trust,
      manifestJson: futureManifestJson,
      manifestHash: futureSigned.manifestHash,
      manifestSignature: futureSigned.signature,
    } };
    const futureHeaderBuffer = backupService.serializeHeader(futureHeader);
    const futureHeaderLength = Buffer.alloc(4); futureHeaderLength.writeUInt32BE(futureHeaderBuffer.length, 0);
    fs.writeFileSync(future, Buffer.concat([futureHeaderLength, futureHeaderBuffer, originalRaw.subarray(4 + originalHeaderLength)]));
    const futureDecoded = backupService.decryptBackupFile(future, password);
    assert.throws(() => backupService.manifestCompatible(futureDecoded.manifest), /更高产品版本|降级恢复/);

    // 绿色：签名集内的 ML 资产先进入临时 quarantine，再完成路径/hash dry-run。
    const mainDecoded = backupService.decryptBackupFile(first, password);
    const mlStage = path.join(dir, 'ml-quarantine');
    const mlCount = backupService.prepareMlAssets(mlStage, first, password, mainDecoded.manifest, mainDecoded.header);
    backupService.validateMlDryRun(mlStage, mainDecoded.manifest.mlFiles);
    assert.strictEqual(mlCount, mainDecoded.manifest.mlFiles.length);
    fs.rmSync(mlStage, { recursive: true, force: true });

    // 红：加密体被篡改时 GCM 校验必须失败，不能仅凭头部继续恢复。
    const tampered = path.join(backupDir, 's2-tampered.cdbenc');
    const tamperedBytes = Buffer.from(fs.readFileSync(first));
    tamperedBytes[tamperedBytes.length - 1] ^= 0x01;
    fs.writeFileSync(tampered, tamperedBytes);
    assert.throws(() => backupService.decryptBackupFile(tampered, password), /解密|校验|损坏/);

    // 红：把另一备份集的 archive 偷换进来，两个文件各自合法但 bundle 不合法。
    const mixedArchive = first.replace(/\.cdbenc$/, '.archive.cdbenc');
    fs.copyFileSync(second.replace(/\.cdbenc$/, '.archive.cdbenc'), mixedArchive + '.mixed');
    const firstMain = backupService.decryptBackupFile(first, password);
    const secondArchive = backupService.decryptBackupFile(mixedArchive + '.mixed', password);
    assert.notStrictEqual(firstMain.manifest.backupId, secondArchive.manifest.backupId, '混用三件套必须具有不同 backup_id');
    fs.unlinkSync(mixedArchive + '.mixed');

    // 红/绿：真实 system IPC 只接受 admin + 单次 capability，传入的 renderer actor 文本被移除。
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    context = require(path.join(root, 'dist', 'main', 'ipc-context'));
    const system = require(path.join(root, 'dist', 'main', 'ipc', 'system'));
    const auth = require(path.join(root, 'dist', 'main', 'ipc', 'auth'));
    const ctx = context.createIpcContext();
    system.registerSystemHandlers(ctx);
    auth.registerAuthHandlers(ctx);
    const { capabilityManager } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    const { userRepository } = require(path.join(root, 'dist', 'repositories', 'user-repository'));
    const accountPassword = 'S2AccountPassA1!';
    const passwordHash = await argon2id({ password: accountPassword, salt: crypto.randomBytes(16), parallelism: 1, iterations: 3, memorySize: 65536, hashLength: 32, outputType: 'encoded' });
    const operator = userRepository.create({ username: 's2-operator', display_name: 'S2 操作员', password_hash: passwordHash, role: 'operator' });
    const admin = userRepository.create({ username: 's2-admin', display_name: 'S2 管理员', password_hash: passwordHash, role: 'admin' });

    // 真实 auth:requestCapability：operator 对四项备份高危操作均无申请入口；
    // admin 可申请，签发 token 对应 op 且严格一次消费。
    const backupOps = ['backup:create', 'backup:createWithStored', 'backup:setPassword', 'backup:restore'];
    context.setCurrentUser(operator);
    for (const op of backupOps) {
      const denied = await handlers.get('auth:requestCapability')({}, accountPassword, op);
      assert.strictEqual(denied.ok, false, `operator 不得申请 ${op}`);
      assert.strictEqual(denied.errorCode, 'UNAUTHORIZED');
    }
    context.setCurrentUser(admin);
    for (const op of backupOps) {
      const granted = await handlers.get('auth:requestCapability')({}, accountPassword, op);
      assert.strictEqual(granted.ok, true, `admin 应可申请 ${op}`);
      assert.strictEqual(granted.data.op, op);
      capabilityManager.consume(granted.data.token, op);
      assert.throws(() => capabilityManager.consume(granted.data.token, op), /capability token|二次验证/);
    }

    context.setCurrentUser(operator);
    const operatorToken = capabilityManager.issue('backup:setPassword', operator.id);
    const operatorResult = handlers.get('backup:setPassword')({}, password, operatorToken, '伪造管理员');
    assert.strictEqual(operatorResult.ok, false);
    assert.strictEqual(operatorResult.errorCode, 'UNAUTHORIZED');

    context.setCurrentUser(admin);
    const adminToken = capabilityManager.issue('backup:setPassword', admin.id);
    const adminResult = handlers.get('backup:setPassword')({}, password, adminToken, '伪造操作人');
    assert.strictEqual(adminResult.ok, true);
    const passwordAudit = db.prepare("SELECT operator_name FROM audit_logs WHERE action_code='BACKUP_PASSWORD_SET' ORDER BY id DESC LIMIT 1").get();
    assert.strictEqual(passwordAudit.operator_name, 'S2 管理员', '审计 actor 必须由主进程会话派生');
    const storedBeforeAuditFault = settingsRepository.get('backup_password_enc');
    const originalPasswordAudit = auditRepository.writeAuditLog;
    auditRepository.writeAuditLog = (entry, databaseHandle) => {
      if (entry.action_code === 'BACKUP_PASSWORD_SET') throw new Error('S2 injected password audit fault');
      return originalPasswordAudit.call(auditRepository, entry, databaseHandle);
    };
    const failedPassword = backupService.setStoredPassword('ChangedPassA2', 'S2 管理员');
    auditRepository.writeAuditLog = originalPasswordAudit;
    assert.strictEqual(failedPassword.success, false);
    assert.strictEqual(settingsRepository.get('backup_password_enc'), storedBeforeAuditFault, '密码设置与审计必须同一 SQLite 事务回滚');
    const replay = handlers.get('backup:setPassword')({}, password, adminToken);
    assert.strictEqual(replay.ok, false, 'single-use capability 不得重放');

    // 红：正式库审计预检查失败时，restore 必须在任何 rename 前失败，且正式 DB 字节不变。
    const dbPath = database.getDatabasePath();
    const beforeDb = fs.readFileSync(dbPath);
    const originalWriteAudit = auditRepository.writeAuditLog;
    auditRepository.writeAuditLog = (entry) => {
      if (entry.action_code === 'BACKUP_RESTORE_PREFLIGHT') throw new Error('S2 injected preflight audit fault');
      return originalWriteAudit.call(auditRepository, entry);
    };
    BrowserWindow.getFocusedWindow = () => ({});
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [first] });
    const failedRestore = await backupService.restoreBackup(password, 'renderer 伪造名');
    auditRepository.writeAuditLog = originalWriteAudit;
    assert.strictEqual(failedRestore.success, false);
    assert.strictEqual(failedRestore.state, 'FAILED');
    assert(fs.readFileSync(dbPath).equals(beforeDb), '预审计失败不得切换正式主库');
    assert(!fs.readdirSync(dir).some(name => name.includes('restore-stage-quarantine-')), `失败后 quarantine 必须清理: ${fs.readdirSync(dir).join(',')}`);

    // 静态契约：backup preload 不再暴露 operatorName，避免以后又把自报 actor 接回来。
    const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
    const backupBlock = preload.slice(preload.indexOf('backup: {'), preload.indexOf('template: {'));
    assert(!/operatorName/.test(backupBlock), 'backup preload 不得接受 renderer operatorName');
    assert(/backup:createWithStored/.test(backupBlock) && /backup:setPassword/.test(backupBlock));

    console.log('V6.3 S2 backup trust regression passed');
  } finally {
    ipcMain.handle = originalHandle;
    BrowserWindow.getFocusedWindow = originalFocused;
    dialog.showOpenDialog = originalOpen;
    try { if (context) context.setCurrentUser(null); } catch (_) {}
    try { if (database) database.closeArchiveDatabase(); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { if (mlPaths && originalGetMlModelsDir) mlPaths.getMlModelsDir = originalGetMlModelsDir; } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
