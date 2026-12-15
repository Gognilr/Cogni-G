'use strict';

/**
 * V6.3 Q1：备份真实性与发布凭据治理领域（SMF4/F5/SMF6）。
 */
async function runBackupReleaseGovernance({ R, path, fs, section, t, skip, assert, assertEq }) {
  section('SMF4/F5 备份更新真实性与工程契约 (V5.2 F4/F5)');
  {
    const backupSrc = fs.readFileSync(path.join(R, 'src/services/backup-service.ts'), 'utf8');
    const preloadSrc = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf8');
    const systemSrc = fs.readFileSync(path.join(R, 'src/main/ipc/system.ts'), 'utf8');
    const settingsPageSrc = fs.readFileSync(path.join(R, 'src/renderer/pages/page-settings.js'), 'utf8');
    const appSrc = fs.readFileSync(path.join(R, 'src/renderer/app.js'), 'utf8');
    const authIpcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/auth.ts'), 'utf8');
    const phase8Src = fs.readFileSync(path.join(R, 'src/main/ipc/phase8.ts'), 'utf8');
    const startBat = fs.readFileSync(path.join(R, 'start.bat'), 'utf8');
    const pkg = JSON.parse(fs.readFileSync(path.join(R, 'package.json'), 'utf8'));

    await t('F4-1 备份头写入真实应用版本，并配对备份/恢复归档库', () => {
      assert(backupSrc.includes('function getAppVersion()'), '备份应从应用读取版本');
      assert(!backupSrc.includes("appVersion: '1.0.0'"), '不得写死 1.0.0');
      assert(backupSrc.includes('snapshotArchiveDatabase'), '应快照归档库');
      assert(backupSrc.includes(".archive.cdbenc"), '归档库应生成配对加密备份');
      assert(backupSrc.includes("'.archive.cdbenc'"), '恢复时应处理归档库配对文件');
    });
    await t('V5.6-F6 恢复必须在三类资产全部 staging 校验后经持久化 bundle 状态机统一交换/回滚', () => {
      const journalCore = backupSrc.slice(
        backupSrc.indexOf('private restoreJournalPath()'),
        backupSrc.indexOf('private manifestFromHeader('),
      );
      const restoreFlow = backupSrc.slice(
        backupSrc.indexOf('async restoreBackup('),
        backupSrc.indexOf('/** 在数据库打开前按外置 bundle journal'),
      );
      const restartRecovery = backupSrc.slice(
        backupSrc.indexOf('recoverInterruptedRestores(): void'),
        backupSrc.indexOf('/** 在 sibling（.cdbenc 路径）旁边创建'),
      );
      assert(backupSrc.includes('decryptBackupFile'), '恢复必须先完成解密与 checksum 校验');
      assert(backupSrc.includes('validateStagedSqlite'), '主库和归档库必须在 staging 期执行 SQLite 完整性检查');
      assert(backupSrc.includes('prepareMlAssets'), 'ML 资产必须先解析到 staging，不能恢复后静默补做');
      ['mainStage', 'archiveStage', 'mlStage'].forEach(name => assert(restoreFlow.includes(name), `恢复必须建立 ${name} quarantine`));
      assert(backupSrc.includes('restore-stage-quarantine-') && backupSrc.includes('restore-rollback-'), '恢复必须有三资产 staging 与 rollback set');
      assert(journalCore.includes("'.cognig-bundle-restore-journal.v1.json'"), '恢复状态必须写入待替换数据库之外的固定 bundle journal');
      assert(backupSrc.includes("schema: 'cognig.bundle-restore-journal.v1'"), 'bundle journal 必须有版本化 schema');
      assert(journalCore.includes('fs.fsyncSync(fd)') && journalCore.includes('fs.renameSync(temporary, target)'), 'journal 状态转换必须 fsync 后原子替换');
      assert(journalCore.includes("journal.phase = 'ROLLING_BACK'") && restartRecovery.includes('this.rollbackRestoreJournal(journal)'), '非提交状态必须走整组 rollback 状态机');
      assert(restartRecovery.indexOf("journal.phase === 'COMMITTED'") < restartRecovery.indexOf('this.rollbackRestoreJournal(journal)'), '启动时只有显式 COMMITTED 可清理，其余状态必须整组回滚');
      const restoredAudit = restoreFlow.indexOf('AuditActionCode.DATABASE_BACKUP_RESTORED');
      const committed = restoreFlow.indexOf("journal.phase = 'COMMITTED'");
      const cleanup = restoreFlow.indexOf('this.cleanupCommittedRestore(journal)');
      assert(restoredAudit >= 0 && restoredAudit < committed && committed < cleanup, '正式恢复审计完成后才可持久化 COMMITTED，再清理 rollback/journal');
      assert(journalCore.includes("journal.phase = 'ROLLBACK_FAILED'") && journalCore.includes('journal.lastError = failure.message')
        && journalCore.indexOf("journal.phase = 'ROLLBACK_FAILED'") < journalCore.indexOf('throw failure'), '回滚失败必须持久化 ROLLBACK_FAILED/错误后抛出并保留重试证据');
      ['main', 'archive', 'ml_assets'].forEach(key => assert(journalCore.includes(`${key}:`), `bundle journal 必须记录 ${key} 资产状态`));
      ['PREPARED', 'ORIGINAL_MOVE_INTENT', 'ORIGINAL_MOVED', 'STAGE_MOVE_INTENT', 'SWAPPED', 'ROLLBACK_MOVE_INTENT', 'ROLLED_BACK'].forEach(state => {
        assert(backupSrc.includes(`'${state}'`), `恢复状态机必须保留 ${state} 状态`);
      });
      assert(backupSrc.includes('assets: Record<RestoreAssetKey, RestoreAssetStatus>'), 'IPC 返回必须包含各资产状态');
      assert(!backupSrc.includes('archive restore skipped'), '归档恢复失败不得降级为仅告警');
      assert(!backupSrc.includes('try { this.restoreMlAssetsBackup'), 'ML 恢复失败不得静默忽略');
    });
    await t('U1 自动更新正式退役：无 update handler/preload，保留人工签名安装说明', () => {
      assert(!fs.existsSync(path.join(R, 'src/services/offline-update-service.ts')), '自动更新服务文件必须退役');
      ['update:getVersion', 'update:getDisplayVersion', 'update:verify', 'update:apply', 'update:rollback', 'update:listHistory']
        .forEach(channel => {
          assert(!systemSrc.includes(channel), `主进程不得注册已退役通道: ${channel}`);
          assert(!preloadSrc.includes(channel), `preload 不得暴露已退役通道: ${channel}`);
        });
      assert(systemSrc.includes("ipcMain.handle('app:getDisplayVersion'"), '版本展示必须迁移到 app 命名空间');
      assert(preloadSrc.includes("ipcRenderer.invoke('app:getDisplayVersion')") && preloadSrc.includes('result?.ok ? result.data'), 'preload 只保留版本展示能力并解包 IpcResult');
      assert(!/\n\s*update:\s*\{/.test(preloadSrc), 'preload 不得保留 update 命名空间');
      assert(!settingsPageSrc.includes('window.api.update'), '设置页不得调用退役 update API');
      assert(settingsPageSrc.includes('自动更新已正式退役'), '设置页必须明确自动更新已退役');
      assert(settingsPageSrc.includes('批准的 Windows 签名安装包'), '设置页必须保留人工签名安装流程');
      assert(settingsPageSrc.includes('应用不提供自动回滚'), '设置页必须明确回退由部署人员执行');
      assert(appSrc.includes('window.api.app.getDisplayVersion'), '状态栏版本展示必须使用 app API');
      assertEq(pkg.dependencies['adm-zip'], '0.6.1', 'zip 解压依赖必须精确锁定已审计版本');
    });
    await t('F5-1 preload 与 IPC 不再保留已知悬空/废弃通道', () => {
      assert(!preloadSrc.includes('cdp:hasExportLog'), 'preload 不得调用无 handler 的 cdp:hasExportLog');
      ['auth:hasPassword', 'auth:setPassword', 'auth:changePassword'].forEach(channel => assert(!authIpcSrc.includes(channel), '废弃 auth handler 应移除: ' + channel));
      assert(!phase8Src.includes('corpus:exportInfo'), '未暴露且无调用方的 corpus 别名应移除');
    });
    await t('F5-2 开发启动脚本不再全量终止其他 Electron 应用', () => {
      assert(!/taskkill\s+\/im\s+electron\.exe/i.test(startBat), 'start.bat 不得全量 taskkill electron.exe');
      assert(startBat.includes('不会终止其他 Electron 应用'), '脚本应明确安全行为');
    });
  }

  // ══ SMF6 发布凭据与根目录治理 ════════════════════════════════════════════════
  section('SMF6 发布凭据治理 (V5.2 F6-1)');
  {
    const autoConfig = JSON.parse(fs.readFileSync(path.join(R, 'resources/auto-config.json'), 'utf8'));
    const bootstrapSrc = fs.readFileSync(path.join(R, 'src/main/bootstrap.ts'), 'utf8');
    const secretScanSrc = fs.readFileSync(path.join(R, 'scripts/secret-scan.js'), 'utf8');
    const pkg = JSON.parse(fs.readFileSync(path.join(R, 'package.json'), 'utf8'));

    await t('F6-1 发布自动配置不得嵌入许可证或云端 API Key', () => {
      assert(autoConfig.license === undefined, 'auto-config 不得包含许可证载荷');
      assert(Array.isArray(autoConfig.model_providers), 'auto-config 的模型预设必须为数组');
      autoConfig.model_providers.forEach((provider, index) => {
        assert(!provider.api_key || String(provider.api_key).trim() === '', `模型预设 ${index} 不得携带 API Key`);
      });
      assert(bootstrapSrc.includes('发布包不得携带许可证或云端 API Key'), '启动逻辑应明确禁止随包凭据');
    });
    await t('F6-2 发布凭据扫描必须接入 verify', () => {
      assert(secretScanSrc.includes("config.license !== undefined"), '扫描应阻止许可证载荷');
      assert(secretScanSrc.includes("provider.api_key.trim() !== ''"), '扫描应阻止非空 API Key');
      assert(`${pkg.scripts.verify || ''} ${pkg.scripts['verify:body'] || ''}`.includes('scripts/secret-scan.js'), 'verify 调用链必须执行发布凭据扫描');
    });
  }
}

module.exports = { run: runBackupReleaseGovernance };
