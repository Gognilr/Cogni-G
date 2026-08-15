'use strict';

/**
 * TC65-FIELD-ARTIFACT：把 seed-factory CLI 的 --db-path 真实结果保存在明确的
 * 交付目录，再用同一目录的归档库/ML 侧车产出三件套，并在独立 restore-check
 * 目录中走一次真实 restoreBackup。该门不使用当前用户目录，也不清理既有目录。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app, BrowserWindow, dialog } = require('electron');
const { startV65MlContractStub } = require('./helpers/v65-ml-contract-stub');

const root = path.join(__dirname, '..');

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredPath(name) {
  const value = arg(name);
  if (!value || value.startsWith('--')) throw new Error(`缺少 ${name} 参数`);
  return path.resolve(value);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function count(db, sql, ...params) {
  return Number((db.prepare(sql).get(...params) || {}).n || 0);
}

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

function runSeedFactoryCli(dbPath, stdoutPath, stderrPath) {
  return new Promise((resolve, reject) => {
    const cliPath = path.join(root, 'dist', 'tools', 'seed-factory', 'cli.js');
    const child = spawn(process.execPath, [
      '--no-sandbox', cliPath,
      '--scenario', 'needle-coke',
      '--span-days', '1095',
      '--seed', '76543210',
      '--db-path', dbPath,
    ], {
      cwd: root,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)));
    child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk)));
    child.once('error', reject);
    child.once('close', code => {
      const out = Buffer.concat(stdout);
      const err = Buffer.concat(stderr);
      fs.writeFileSync(stdoutPath, out);
      fs.writeFileSync(stderrPath, err);
      resolve({ code, stdout: out.toString('utf8'), stderr: err.toString('utf8') });
    });
  });
}

async function main() {
  const dbPath = requiredPath('--db-path');
  const artifactDir = path.dirname(dbPath);
  const backupDir = arg('--backup-dir') ? path.resolve(arg('--backup-dir')) : path.join(artifactDir, 'backups');
  const mainBackup = path.join(backupDir, 'v65-field.cdbenc');
  const archiveBackup = path.join(backupDir, 'v65-field.archive.cdbenc');
  const mlBackup = path.join(backupDir, 'v65-field.mlbak');
  const restoreDir = path.join(artifactDir, 'restore-check');
  const manifestPath = path.join(artifactDir, 'v65-field-artifact-manifest.json');
  const stdoutPath = path.join(artifactDir, 'seed-cli.stdout.log');
  const stderrPath = path.join(artifactDir, 'seed-cli.stderr.log');
  const password = process.env.V65_R6_BACKUP_PASSWORD || 'V65FieldDeliveryA1!';

  for (const existing of [dbPath, mainBackup, archiveBackup, mlBackup, manifestPath, restoreDir]) {
    if (fs.existsSync(existing)) throw new Error(`R6 拒绝覆盖既有交付路径：${existing}`);
  }
  fs.mkdirSync(artifactDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  app.setPath('userData', artifactDir);
  const artifactMlDir = path.join(artifactDir, 'ml', 'models');
  const bundledMlDir = path.join(root, 'ml', 'models');
  if (fs.existsSync(bundledMlDir)) fs.cpSync(bundledMlDir, artifactMlDir, { recursive: true });
  process.env.ML_MODEL_DIR = artifactMlDir;

  let mlStub;
  let database;
  let backupService;
  let originalFocused;
  let originalOpen;
  try {
    mlStub = await startV65MlContractStub();
    const cli = await runSeedFactoryCli(dbPath, stdoutPath, stderrPath);
    assert.strictEqual(cli.code, 0, `--db-path seed-factory 失败：${cli.stderr.slice(-4000)}`);
    assert.match(cli.stdout, /TC65-SEED-ENTRY/);

    await app.whenReady();
    database = require(path.join(root, 'dist', 'main', 'database'));
    const { archiveMaintenanceService } = require(path.join(root, 'dist', 'services', 'archive-maintenance-service'));
    const { mlReadinessService } = require(path.join(root, 'dist', 'services', 'ml-readiness-service'));
    backupService = require(path.join(root, 'dist', 'services', 'backup-service')).backupService;
    database.initDatabase(dbPath);
    const db = database.getDatabase();
    const model = db.prepare('SELECT id FROM ml_model_registry WHERE process_code=? AND pack_id=? ORDER BY id LIMIT 1')
      .get('needle_coke', 'v65-needle-coke-3y');
    assert.ok(model && model.id > 0, 'R6 交付库缺少 V6.5 模型登记');
    const sourceReadiness = readinessDigest(mlReadinessService.getAll('needle_coke', model.id, db));
    assert.strictEqual(sourceReadiness.length, 8, 'R6 源库必须返回八项 readiness');
    assert.ok(sourceReadiness.every(row => row.runnable), `R6 源库存在不可运行能力：${JSON.stringify(sourceReadiness)}`);
    assert.ok(sourceReadiness.every(row => row.operating_domain_count >= 3), 'R6 源库准入工况域不足 3 类');
    const sourceDag = sourceReadiness.find(row => row.capability === 'dag');
    const sourceTrust = sourceReadiness.find(row => row.capability === 'trust_score');
    assert.ok(sourceDag && sourceDag.time_span_days >= 1000);
    assert.ok(sourceDag && !sourceDag.quality_blockers.some(blocker => blocker.code === 'TIME_SPAN_INSUFFICIENT'));
    assert.ok(sourceTrust && sourceTrust.effective_sample_count >= 800);

    const archived = archiveMaintenanceService.archiveOldAuditLogs();
    assert.ok(archived.archived > 0, 'R6 打包前必须有跨年审计进入归档库');
    await backupService.writeEncryptedBackup(mainBackup, password, 'V65 R6 field artifact');
    for (const filePath of [mainBackup, archiveBackup, mlBackup]) assert.ok(fs.existsSync(filePath), `三件套缺少 ${filePath}`);
    const integrity = [mainBackup, archiveBackup, mlBackup].map(filePath => ({
      filePath,
      sha256: sha256File(filePath),
      bytes: fs.statSync(filePath).size,
      verify: backupService.verifyBackupIntegrity(filePath),
    }));
    assert.ok(integrity.every(item => item.verify.valid), `三件套完整性失败：${JSON.stringify(integrity)}`);
    const backupIds = integrity.map(item => item.verify.header && item.verify.header.backupId);
    assert.ok(backupIds.every(id => id && id === backupIds[0]), `三件套 backupId 不一致：${JSON.stringify(backupIds)}`);

    const sourceCounts = {
      user_version: Number(db.pragma('user_version', { simple: true })),
      quick_check: db.pragma('quick_check', { simple: true }),
      historian_samples: count(db, 'SELECT COUNT(*) AS n FROM historian_samples WHERE pack_id=?', 'v65-needle-coke-3y'),
      production_batches: count(db, 'SELECT COUNT(*) AS n FROM production_batches WHERE pack_id=?', 'v65-needle-coke-3y'),
      steady_state_windows: count(db, 'SELECT COUNT(*) AS n FROM steady_state_windows WHERE pack_id=?', 'v65-needle-coke-3y'),
      economic_prices: count(db, 'SELECT COUNT(*) AS n FROM econ_prices WHERE pack_id=?', 'v65-needle-coke-3y'),
    };
    assert.strictEqual(sourceCounts.user_version, 91);
    assert.strictEqual(sourceCounts.quick_check, 'ok');
    assert.ok(sourceCounts.historian_samples >= 200000 && sourceCounts.production_batches >= 2000
      && sourceCounts.steady_state_windows >= 2000 && sourceCounts.economic_prices >= 30);

    database.closeDatabase();
    app.setPath('userData', restoreDir);
    process.env.ML_MODEL_DIR = path.join(restoreDir, 'ml', 'models');
    // manifest 签名由源 userData 的 trust anchor 绑定；独立恢复目标必须携带
    // 同一信任锚才能验证这套备份，而不是用新目录的随机锚冒充同一发布上下文。
    const sourceTrustAnchor = path.join(artifactDir, 'backup-trust-anchor.v1.enc');
    const restoreTrustAnchor = path.join(restoreDir, 'backup-trust-anchor.v1.enc');
    assert.ok(fs.existsSync(sourceTrustAnchor), `源交付目录缺少 trust anchor：${sourceTrustAnchor}`);
    fs.mkdirSync(restoreDir, { recursive: true });
    fs.copyFileSync(sourceTrustAnchor, restoreTrustAnchor);
    database.initDatabase(path.join(restoreDir, 'chemical-decision.db'));
    originalFocused = BrowserWindow.getFocusedWindow;
    originalOpen = dialog.showOpenDialog;
    BrowserWindow.getFocusedWindow = () => ({});
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [mainBackup] });
    const restored = await backupService.restoreBackup(password, 'V65 R6 field artifact restore-check');
    assert.strictEqual(restored.success, true, `R6 恢复失败：${restored.error || ''}`);
    assert.strictEqual(restored.state, 'COMMITTED');
    const restoredDb = database.getDatabase();
    const restoredModel = restoredDb.prepare('SELECT id FROM ml_model_registry WHERE process_code=? AND pack_id=? ORDER BY id LIMIT 1')
      .get('needle_coke', 'v65-needle-coke-3y');
    assert.ok(restoredModel, 'R6 恢复库缺少模型登记');
    const restoredReadiness = readinessDigest(mlReadinessService.getAll('needle_coke', restoredModel.id, restoredDb));
    assert.deepStrictEqual(restoredReadiness, sourceReadiness, 'R6 恢复前后 readiness 返回不一致');
    assert.ok(fs.existsSync(path.join(restoreDir, 'ml', 'models')), 'R6 恢复后 ML 目录缺失');

    const artifactManifest = {
      gate: 'TC65-FIELD-ARTIFACT',
      generated_at: new Date().toISOString(),
      db_path: dbPath,
      backup_paths: { main: mainBackup, archive: archiveBackup, ml: mlBackup },
      restore_check_dir: restoreDir,
      cli: { command: `electron --no-sandbox dist/tools/seed-factory/cli.js --scenario needle-coke --span-days 1095 --seed 76543210 --db-path ${dbPath}`, exit_code: cli.code },
      source_counts: sourceCounts,
      source_readiness: sourceReadiness,
      backup_id: backupIds[0],
      assets: integrity.map(item => ({ path: item.filePath, bytes: item.bytes, sha256: item.sha256, valid: item.verify.valid })),
      restore: { success: restored.success, state: restored.state, readiness_equal: true },
      data_origin: 'SYNTHETIC_DEMO',
      conclusion: 'NO_FIELD_CONCLUSION',
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(artifactManifest, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify(artifactManifest));
  } finally {
    if (originalFocused) BrowserWindow.getFocusedWindow = originalFocused;
    if (originalOpen) dialog.showOpenDialog = originalOpen;
    try { if (database) database.closeDatabase(); } catch (_) { /* best effort */ }
    try { if (mlStub) await mlStub.close(); } catch (_) { /* best effort */ }
  }
}

main().then(() => app.exit(0)).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  try { app.exit(1); } catch (_) { process.exit(1); }
});
