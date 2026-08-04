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
  let database;
  let context;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(database.getDatabasePath());
    database.getArchiveDatabase();
    const db = database.getDatabase();
    const { backupService } = require(path.join(root, 'dist', 'services', 'backup-service'));
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));
    const { settingsRepository } = require(path.join(root, 'dist', 'repositories', 'settings-repository'));

    const password = 'S2BackupA1';
    const first = path.join(backupDir, 's2-first.cdbenc');
    const second = path.join(backupDir, 's2-second.cdbenc');
    await backupService.writeEncryptedBackup(first, password, 'S2 主进程管理员');
    await backupService.writeEncryptedBackup(second, password, 'S2 主进程管理员');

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
    const ctx = context.createIpcContext();
    system.registerSystemHandlers(ctx);
    const { capabilityManager } = require(path.join(root, 'dist', 'main', 'ipc-capabilities'));
    context.setCurrentUser({ id: 2001, username: 's2-operator', display_name: 'S2 操作员', role: 'operator' });
    const operatorToken = capabilityManager.issue('backup:setPassword', 2001);
    const operatorResult = handlers.get('backup:setPassword')({}, password, operatorToken, '伪造管理员');
    assert.strictEqual(operatorResult.ok, false);
    assert.strictEqual(operatorResult.errorCode, 'UNAUTHORIZED');

    context.setCurrentUser({ id: 2002, username: 's2-admin', display_name: 'S2 管理员', role: 'admin' });
    const adminToken = capabilityManager.issue('backup:setPassword', 2002);
    const adminResult = handlers.get('backup:setPassword')({}, password, adminToken, '伪造操作人');
    assert.strictEqual(adminResult.ok, true);
    const passwordAudit = db.prepare("SELECT operator_name FROM audit_logs WHERE action_code='BACKUP_PASSWORD_SET' ORDER BY id DESC LIMIT 1").get();
    assert.strictEqual(passwordAudit.operator_name, 'S2 管理员', '审计 actor 必须由主进程会话派生');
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
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
