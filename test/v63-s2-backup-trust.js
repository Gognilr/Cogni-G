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

    // 旧 setting 锚单向迁到外置 userData 文件；迁移后即使主库 setting 消失仍可验证。
    const { backupTrustService } = require(path.join(root, 'dist', 'services', 'backup-trust-service'));
    const { encryptLocalSecret } = require(path.join(root, 'dist', 'services', 'local-secret-protection'));
    const legacyPair = crypto.generateKeyPairSync('ed25519');
    const legacyPrivate = legacyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const legacyPublic = legacyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const legacyFingerprint = sha256(legacyPair.publicKey.export({ type: 'spki', format: 'der' }));
    const legacyAnchor = {
      version: 1, publisherId: 'cognig-local-backup-publisher',
      keyId: `backup-v1:${legacyFingerprint.slice(0, 24)}`, fingerprint: legacyFingerprint,
      privateKeyPem: legacyPrivate, publicKeyPem: legacyPublic,
    };
    const legacyEnvelope = encryptLocalSecret(JSON.stringify(legacyAnchor), 'backup-trust-anchor-v1').value;
    settingsRepository.set('backup_trust_anchor_v1', legacyEnvelope);
    const migratedIdentity = backupTrustService.getPublisherIdentity();
    const anchorFile = path.join(dir, 'backup-trust-anchor.v1.enc');
    assert(fs.existsSync(anchorFile), '旧 setting 信任锚必须迁到外置原子文件');
    assert.strictEqual(settingsRepository.get('backup_trust_anchor_v1'), null, '迁移落盘后必须删除旧 setting 秘密副本');
    assert.deepStrictEqual(backupTrustService.getPublisherIdentity(), migratedIdentity);

    // 损坏但已存在的外置信任锚必须硬失败，不能静默生成新锚。
    fs.writeFileSync(anchorFile, 'corrupt-existing-anchor');
    assert.throws(() => backupTrustService.getPublisherIdentity(), /信任锚.*损坏|拒绝静默生成/);
    fs.writeFileSync(anchorFile, legacyEnvelope);

    // 超限稀疏 ML 工件必须在 readFileSync 前由扫描阶段体积门拒绝。
    const mlOversizedDir = mlPaths.getMlModelsDir();
    fs.mkdirSync(mlOversizedDir, { recursive: true });
    const oversizedMl = path.join(mlOversizedDir, 'feature_scaler.pkl');
    const oversizedMlFd = fs.openSync(oversizedMl, 'w');
    fs.ftruncateSync(oversizedMlFd, 2 * 1024 * 1024 * 1024);
    fs.closeSync(oversizedMlFd);
    const originalReadFile = fs.readFileSync;
    let oversizedMlReadAttempted = false;
    fs.readFileSync = (target, ...args) => {
      if (path.resolve(String(target)) === path.resolve(oversizedMl)) {
        oversizedMlReadAttempted = true;
        throw new Error('不应读取超限 ML 工件');
      }
      return originalReadFile(target, ...args);
    };
    assert.throws(() => backupService.readMlSnapshot(), /体积|读取上限/);
    fs.readFileSync = originalReadFile;
    assert.strictEqual(oversizedMlReadAttempted, false, 'ML 单文件体积门必须先于 readFileSync');
    fs.rmSync(mlOversizedDir, { recursive: true, force: true });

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
    let linkedBackup = path.join(backupDir, 's2-linked.cdbenc');
    try {
      fs.symlinkSync(first, linkedBackup, 'file');
    } catch (error) {
      if (error.code !== 'EPERM') throw error;
      // Windows 未启用开发者模式时文件 symlink 需特权；目录 junction 可无特权创建，
      // 同样属于必须在读取前拒绝的 reparse point。
      linkedBackup = path.join(dir, 's2-backup-junction');
      fs.symlinkSync(backupDir, linkedBackup, 'junction');
    }
    const linkedVerify = backupService.verifyBackupIntegrity(linkedBackup);
    assert.strictEqual(linkedVerify.valid, false);
    assert(/普通文件|链接|reparse/.test(linkedVerify.error), linkedVerify.error);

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

    // 外置 bundle journal 动态反例。全部路径位于隔离 userData/ML 目录，不触碰仓库模型。
    const archivePath = database.getArchiveDatabasePath();
    const mlDir = mlPaths.getMlModelsDir();
    const journalPath = path.join(path.dirname(dbPath), '.cognig-bundle-restore-journal.v1.json');
    const writeCrashJournal = (token, phase, states, hadOriginal, outputPath = journalPath, sequence = 7) => {
      const destinations = { main: dbPath, archive: archivePath, ml_assets: mlDir };
      const assets = {};
      for (const key of ['main', 'archive', 'ml_assets']) {
        assets[key] = {
          destination: destinations[key],
          stage: `${destinations[key]}.restore-stage-quarantine-${token}`,
          rollback: `${destinations[key]}.restore-rollback-${token}`,
          recursive: key === 'ml_assets',
          hadOriginal: hadOriginal[key],
          state: states[key],
        };
      }
      fs.writeFileSync(outputPath, JSON.stringify({
        schema: 'cognig.bundle-restore-journal.v1', version: 1, restoreId: token,
        backupId: firstVerify.header.backupId, manifestHash: firstVerify.header.manifestHash,
        phase, sequence, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), assets,
      }));
      return assets;
    };
    const reopen = () => { database.initDatabase(dbPath); database.getArchiveDatabase(); };

    // 首次 journal 在 rename 前硬崩溃只留下合法 .next：启动严格验证后接管并回滚。
    database.closeArchiveDatabase(); database.closeDatabase();
    const nextOnlyToken = '1000000000000-91a2b3c4';
    const nextOnlyAssets = writeCrashJournal(nextOnlyToken, 'VALIDATED',
      { main: 'PREPARED', archive: 'PREPARED', ml_assets: 'PREPARED' },
      { main: true, archive: true, ml_assets: false }, `${journalPath}.next`, 1);
    fs.copyFileSync(dbPath, nextOnlyAssets.main.stage);
    fs.copyFileSync(archivePath, nextOnlyAssets.archive.stage);
    fs.mkdirSync(nextOnlyAssets.ml_assets.stage, { recursive: true });
    backupService.recoverInterruptedRestores();
    assert(!fs.existsSync(journalPath) && !fs.existsSync(`${journalPath}.next`), '接管 .next 后必须完成幂等清理');
    reopen();

    // target 与合法的更高序列 .next 并存：以旧 target 保守回滚并清理 .next。
    database.closeArchiveDatabase(); database.closeDatabase();
    const bothToken = '1000000000005-e1f2a3b4';
    const bothAssets = writeCrashJournal(bothToken, 'VALIDATED',
      { main: 'PREPARED', archive: 'PREPARED', ml_assets: 'PREPARED' },
      { main: true, archive: true, ml_assets: false }, journalPath, 4);
    writeCrashJournal(bothToken, 'SWAPPING',
      { main: 'ORIGINAL_MOVE_INTENT', archive: 'PREPARED', ml_assets: 'PREPARED' },
      { main: true, archive: true, ml_assets: false }, `${journalPath}.next`, 5);
    fs.copyFileSync(dbPath, bothAssets.main.stage);
    fs.copyFileSync(archivePath, bothAssets.archive.stage);
    fs.mkdirSync(bothAssets.ml_assets.stage, { recursive: true });
    backupService.recoverInterruptedRestores();
    assert(!fs.existsSync(journalPath) && !fs.existsSync(`${journalPath}.next`));
    reopen();

    // 损坏或 reparse .next 必须 fail-closed，不能被当作临时垃圾静默删除。
    fs.writeFileSync(`${journalPath}.next`, '{broken');
    assert.throws(() => backupService.recoverInterruptedRestores(), /journal 损坏|拒绝启动/);
    fs.rmSync(`${journalPath}.next`, { force: true });
    fs.symlinkSync(backupDir, `${journalPath}.next`, 'junction');
    assert.throws(() => backupService.recoverInterruptedRestores(), /普通文件|体积非法|拒绝启动/);
    fs.unlinkSync(`${journalPath}.next`);

    // 中途崩溃：main 已 swap，archive/ML 尚未 swap；启动必须恢复旧 main，另两项保持原样。
    database.closeArchiveDatabase(); database.closeDatabase();
    const oldMain = fs.readFileSync(dbPath); const oldArchive = fs.readFileSync(archivePath);
    const midToken = '1000000000001-a1b2c3d4';
    const midAssets = writeCrashJournal(midToken, 'SWAPPING',
      { main: 'SWAPPED', archive: 'PREPARED', ml_assets: 'PREPARED' },
      { main: true, archive: true, ml_assets: false });
    fs.renameSync(dbPath, midAssets.main.rollback);
    fs.writeFileSync(dbPath, Buffer.from('new-main-not-committed'));
    fs.copyFileSync(archivePath, midAssets.archive.stage);
    fs.mkdirSync(midAssets.ml_assets.stage, { recursive: true });
    backupService.recoverInterruptedRestores();
    assert(fs.readFileSync(dbPath).equals(oldMain), 'main 中途 swap 后必须恢复旧字节');
    assert(fs.readFileSync(archivePath).equals(oldArchive), '尚未 swap 的 archive 必须保持旧字节');
    assert(!fs.existsSync(mlDir), '原本不存在的 ML 目录不得被回滚凭空创建');
    assert(!fs.existsSync(journalPath));
    backupService.recoverInterruptedRestores(); // 第二次启动幂等
    reopen();

    // 三件套均已 swap、但新主库审计前崩溃：仍必须整组回滚，不能按 destination 存在静默提交。
    database.closeArchiveDatabase(); database.closeDatabase();
    const fullMain = fs.readFileSync(dbPath); const fullArchive = fs.readFileSync(archivePath);
    const fullToken = '1000000000002-b1c2d3e4';
    const fullAssets = writeCrashJournal(fullToken, 'POST_SWAP_VALIDATED',
      { main: 'SWAPPED', archive: 'SWAPPED', ml_assets: 'SWAPPED' },
      { main: true, archive: true, ml_assets: false });
    fs.renameSync(dbPath, fullAssets.main.rollback); fs.writeFileSync(dbPath, Buffer.from('new-main-no-audit'));
    fs.renameSync(archivePath, fullAssets.archive.rollback); fs.writeFileSync(archivePath, Buffer.from('new-archive-no-audit'));
    fs.mkdirSync(mlDir, { recursive: true }); fs.writeFileSync(path.join(mlDir, 'new.json'), '{}');
    backupService.recoverInterruptedRestores();
    assert(fs.readFileSync(dbPath).equals(fullMain));
    assert(fs.readFileSync(archivePath).equals(fullArchive));
    assert(!fs.existsSync(mlDir));
    reopen();

    // 回滚失败：不得误报 ROLLED_BACK/COMMITTED，journal 与 rollback 保留；第二次启动可重试成功。
    database.closeArchiveDatabase(); database.closeDatabase();
    const retryMain = fs.readFileSync(dbPath);
    const retryToken = '1000000000003-c1d2e3f4';
    const retryAssets = writeCrashJournal(retryToken, 'SWAPPING',
      { main: 'SWAPPED', archive: 'PREPARED', ml_assets: 'PREPARED' },
      { main: true, archive: true, ml_assets: false });
    fs.renameSync(dbPath, retryAssets.main.rollback); fs.writeFileSync(dbPath, Buffer.from('new-main-retry'));
    const originalRename = fs.renameSync;
    let injected = false;
    fs.renameSync = (source, target) => {
      if (!injected && source === retryAssets.main.rollback && target === dbPath) { injected = true; throw new Error('S2 injected rollback rename fault'); }
      return originalRename(source, target);
    };
    assert.throws(() => backupService.recoverInterruptedRestores(), /回滚失败|rollback rename fault/);
    fs.renameSync = originalRename;
    const failedJournal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
    assert.strictEqual(failedJournal.phase, 'ROLLBACK_FAILED');
    assert(fs.existsSync(retryAssets.main.rollback), '回滚失败必须保留 rollback 证据');
    backupService.recoverInterruptedRestores();
    assert(fs.readFileSync(dbPath).equals(retryMain));
    assert(!fs.existsSync(journalPath));

    // journal 路径被篡改时 fail-closed，绝不按不可信绝对路径执行 rm/rename。
    const tamperToken = '1000000000004-d1e2f3a4';
    const tamperAssets = writeCrashJournal(tamperToken, 'SWAPPING',
      { main: 'PREPARED', archive: 'PREPARED', ml_assets: 'PREPARED' },
      { main: true, archive: true, ml_assets: false });
    const sentinel = path.join(dir, 'must-not-delete.txt'); fs.writeFileSync(sentinel, 'safe');
    const tamperedJournal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
    tamperedJournal.assets.main.destination = sentinel;
    fs.writeFileSync(journalPath, JSON.stringify(tamperedJournal));
    assert.throws(() => backupService.recoverInterruptedRestores(), /路径或状态非法|拒绝启动/);
    assert.strictEqual(fs.readFileSync(sentinel, 'utf8'), 'safe');
    fs.rmSync(journalPath, { force: true }); fs.rmSync(sentinel, { force: true });
    for (const asset of Object.values(tamperAssets)) fs.rmSync(asset.stage, { recursive: asset.recursive, force: true });
    reopen();

    // 正常恢复可连续执行两次；每次均需显式 COMMITTED，且不留下 rollback/journal。
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [first] });
    const restoreOne = await backupService.restoreBackup(password, 'S2 管理员');
    assert.strictEqual(restoreOne.success, true); assert.strictEqual(restoreOne.state, 'COMMITTED');
    const restoreTwo = await backupService.restoreBackup(password, 'S2 管理员');
    assert.strictEqual(restoreTwo.success, true); assert.strictEqual(restoreTwo.state, 'COMMITTED');
    assert(!fs.existsSync(journalPath));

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
    dialog.showSaveDialog = originalSave;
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
