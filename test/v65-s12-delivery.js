'use strict';

// TC65-DELIVERY: verify the encrypted main/archive/ML bundle and clean-target restore.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow, dialog } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

// E2：经济模块默认关闭后 seed-factory 不再生成经济价格账套/核算快照（见方案 §5 T2-1）；
// 本门的三年语料规模会触发 R23 v2 证据发布，其查询硬依赖 economic_calculation_runs，
// 与「经济模块是否下线」这个 UI/IPC 层开关无关，故显式打开生成态。
process.env.COGNIG_ECONOMICS = '1';

const root = path.join(__dirname, '..');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-s12-'));
app.setPath('userData', tempDir);

function readinessDigest(rows) {
  return rows.map(row => ({
    capability: row.capability,
    runnable: row.runnable,
    production_ready: row.production_ready,
    effective_sample_count: row.effective_sample_count,
    independent_batch_count: row.independent_batch_count,
    time_span_days: row.time_span_days,
    raw_material_domain_count: row.raw_material_domain_count,
    operating_domain_count: row.operating_domain_count,
    quality_blockers: row.quality_blockers,
    evidence_snapshot_id: row.evidence_snapshot_id,
  }));
}

async function main() {
  app.commandLine.appendSwitch('js-flags', '--expose-gc');
  await app.whenReady();
  const mlStub = await startV65MlContractStub();
  const database = require(path.join(root, 'dist', 'main', 'database'));
  const mlPaths = require(path.join(root, 'dist', 'main', 'ml-paths'));
  const originalMlDir = mlPaths.getMlModelsDir;
  const isolatedMlDir = path.join(tempDir, 'ml', 'models');
  mlPaths.getMlModelsDir = () => isolatedMlDir;
  const { seedFactoryService } = require(path.join(root, 'dist', 'tools', 'seed-factory', 'service'));
  const { archiveMaintenanceService } = require(path.join(root, 'dist', 'services', 'archive-maintenance-service'));
  const { mlReadinessService } = require(path.join(root, 'dist', 'services', 'ml-readiness-service'));
  const { backupService } = require(path.join(root, 'dist', 'services', 'backup-service'));

  const dbPath = path.join(tempDir, 'chemical-decision.db');
  const archivePath = path.join(tempDir, 'archive.db');
  const backupDir = path.join(tempDir, 'backups');
  const mainBackup = path.join(backupDir, 'v65-full.cdbenc');
  const archiveBackup = path.join(backupDir, 'v65-full.archive.cdbenc');
  const mlBackup = path.join(backupDir, 'v65-full.mlbak');
  fs.mkdirSync(backupDir, { recursive: true });
  process.env.COGNIG_SEED_FACTORY_AUDIT_TIMELINE = '1';
  database.initDatabase(dbPath);
  try {
    await seedFactoryService.generate({ scenario: 'needle-coke', spanDays: 1095, seed: 76543210, dryRun: false });
    const db = database.getDatabase();
    const archiveDb = database.getArchiveDatabase();
    const model = db.prepare('SELECT id FROM ml_model_registry WHERE process_code=? AND pack_id=? ORDER BY id LIMIT 1')
      .get('needle_coke', 'v65-needle-coke-3y');
    assert.ok(model, 'S12 源库必须有 V6.5 模型登记');
    const sourceReadiness = readinessDigest(mlReadinessService.getAll('needle_coke', model.id, db));
    assert.strictEqual(sourceReadiness.length, 8, 'S12 源库必须返回八项 readiness');
    const archiveMaintenance = archiveMaintenanceService.archiveOldAuditLogs();
    assert.ok(archiveMaintenance.archived > 0, 'S12 打包前必须先把历史审计送入归档库');
    assert.ok(Number(archiveDb.prepare('SELECT COUNT(*) AS n FROM archived_audit_logs').get().n) > 0, '归档库不得为空');

    // S12 约束：开发仓库的 ml/models 不作为发布输入；打包态只读隔离 userData/ml/models，且打包前必须为空。
    fs.mkdirSync(isolatedMlDir, { recursive: true });
    assert.strictEqual(fs.readdirSync(isolatedMlDir).length, 0, '打包前 ml/models 必须清理');
    await backupService.writeEncryptedBackup(mainBackup, 'V65DeliveryA1!', 'V65 S12 gate');
    assert.ok(fs.existsSync(mainBackup) && fs.existsSync(archiveBackup) && fs.existsSync(mlBackup), '三件套必须全部产出');
    const mainVerify = backupService.verifyBackupIntegrity(mainBackup);
    const archiveVerify = backupService.verifyBackupIntegrity(archiveBackup);
    const mlVerify = backupService.verifyBackupIntegrity(mlBackup);
    assert.strictEqual(mainVerify.valid, true, '主库 .cdbenc 必须通过完整性/签名校验');
    assert.strictEqual(archiveVerify.valid, true, '归档库 .archive.cdbenc 必须通过完整性/签名校验');
    assert.strictEqual(mlVerify.valid, true, 'ML .mlbak 必须通过完整性/签名校验');
    assert.strictEqual(mainVerify.header.backupId, archiveVerify.header.backupId);
    assert.strictEqual(mainVerify.header.backupId, mlVerify.header.backupId);

    // 红：缺少任一成员时，恢复必须 fail-closed 且不能切换现有目标库。
    fs.renameSync(mlBackup, `${mlBackup}.missing`);
    const originalFocused = BrowserWindow.getFocusedWindow;
    const originalOpen = dialog.showOpenDialog;
    BrowserWindow.getFocusedWindow = () => ({});
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [mainBackup] });
    const missingMl = await backupService.restoreBackup('V65DeliveryA1!', 'V65 S12 gate');
    assert.strictEqual(missingMl.success, false, '缺少 .mlbak 必须拒绝恢复');
    assert.match(missingMl.error || '', /ML|mlbak|资产/, '缺失成员错误必须指出 ML 资产');
    fs.renameSync(`${mlBackup}.missing`, mlBackup);

    // 清空目标 userData 后恢复三件套；restoreBackup 会在交换前完成 quarantine 校验。
    database.closeArchiveDatabase();
    database.closeDatabase();
    fs.rmSync(dbPath, { force: true });
    fs.rmSync(`${dbPath}-wal`, { force: true });
    fs.rmSync(`${dbPath}-shm`, { force: true });
    fs.rmSync(archivePath, { force: true });
    fs.rmSync(isolatedMlDir, { recursive: true, force: true });
    database.initDatabase(dbPath);
    const restored = await backupService.restoreBackup('V65DeliveryA1!', 'V65 S12 gate');
    BrowserWindow.getFocusedWindow = originalFocused;
    dialog.showOpenDialog = originalOpen;
    assert.strictEqual(restored.success, true, `干净目标恢复失败: ${restored.error || ''}`);
    assert.strictEqual(restored.state, 'COMMITTED');
    const restoredDb = database.getDatabase();
    const restoredModel = restoredDb.prepare('SELECT id FROM ml_model_registry WHERE process_code=? AND pack_id=? ORDER BY id LIMIT 1')
      .get('needle_coke', 'v65-needle-coke-3y');
    assert.ok(restoredModel, '恢复后模型登记必须存在');
    const restoredReadiness = readinessDigest(mlReadinessService.getAll('needle_coke', restoredModel.id, restoredDb));
    assert.deepStrictEqual(restoredReadiness, sourceReadiness, '恢复前后八项 readiness 服务返回值必须一致');
    assert.ok(fs.existsSync(isolatedMlDir), '恢复后 ML 目录必须存在（即使清空打包）');

    console.log(JSON.stringify({
      gate: 'TC65-DELIVERY',
      artifacts: { main: mainVerify.valid, archive: archiveVerify.valid, ml: mlVerify.valid, sameBackupId: true },
      missingMemberRejected: !missingMl.success,
      archivedBeforeBackup: archiveMaintenance.archived,
      readinessCapabilities: restoredReadiness.length,
      restore: { success: restored.success, state: restored.state, mlModelsCleanAtPack: true },
      result: 'GREEN',
    }));
  } finally {
    try { mlPaths.getMlModelsDir = originalMlDir; } catch (_) {}
    database.closeArchiveDatabase();
    database.closeDatabase();
    await mlStub.close();
    app.quit();
  }
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
