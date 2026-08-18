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

function runR7R10UiGate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r7-r10-ui.js', artifactDir, evidenceDir);
}

/**
 * R14：R12/R13 门原先没有 npm script、也没有被任何链引用——一个谁都不会跑的门。
 * 它和 R7~R10 一样需要外部交付目录，所以同样挂在 R6 下：生成交付工件就顺带验证
 * 经营价格覆盖与驳回沉淀，不另立一个孤儿入口。
 */
function runR12R13Gate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r12-r13.js', artifactDir, evidenceDir);
}

/** R15/R16：交付库生成后验证真实语料目标域和生成日时间边界。 */
function runR15R16Gate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r15-r16.js', artifactDir, evidenceDir);
}

/** R18/R19：规则中心当前证据与建议方向多样性。 */
function runR18R19Gate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r18-r19.js', artifactDir, evidenceDir);
}

/** R20：同一 Electron 会话内新增真实驳回后，规则 IPC 必须刷新当前证据。 */
function runR20EvidenceLivenessGate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r18-r19.js', artifactDir, evidenceDir, 'liveness');
}

/** R21：规则中心详情弹窗必须把证据数字、目标和方向渲染成人话。 */
function runR21EvidencePanelGate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r18-r19.js', artifactDir, evidenceDir, 'panel');
}

/** R23：C1 权威事实与 N1 七维的真实 v2 发布链及安全缺限值反例。 */
function runR23EvidenceChainGate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r23-evidence-chain.js', artifactDir, evidenceDir, 'green');
}

/** R22：任务/决策/批次原料的角色与组织维度必须真实多样化。 */
function runR22OrgDiversityGate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r22-org-diversity.js', artifactDir, evidenceDir, 'green');
}

/** R25：工作流日志必须与所属建议使用同一业务决策时刻。 */
function runR25WorkflowBusinessTimeGate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r25-workflow-business-time.js', artifactDir, evidenceDir, 'green');
}

/** R24：H1 三列质量评分必须有分布，并由正式批次预检返回真实阻断。 */
function runR24QualityVarianceGate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r24-quality-variance.js', artifactDir, evidenceDir, 'green');
}

/** R27：建议的单位/建议范围/执行值必须跟着目标字段走，不得沿用硬编码温度值。 */
function runR27UnitCoherenceGate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r27-unit-coherence.js', artifactDir, evidenceDir, 'green');
}

/** R30：四处「机制建好了但从未被行使过」必须在交付语料上真的被行使过一次。 */
function runR30MechanismHasDataGate(artifactDir, evidenceDir) {
  return runSpawnedGate('v65-r30-mechanism-has-data.js', artifactDir, evidenceDir, 'green');
}

/** R26：对同一交付目录的主库/归档库执行只读退化扫描。 */
function runR26DegeneracyScanGate(dbPath, evidenceDir) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(evidenceDir, { recursive: true });
    const nodeExecutable = process.env.npm_node_execpath || (process.platform === 'win32' ? 'node.exe' : 'node');
    const child = spawn(nodeExecutable, [
      path.join(root, 'scripts', 'v65-degeneracy-scan.js'),
      '--db-path', dbPath,
      '--archive-db-path', path.join(path.dirname(dbPath), 'chemical-decision-archive.db'),
      // R30：交付扫描下"豁免未命中"同样判红——僵尸豁免会让收口条件名存实亡。
      '--strict-exemptions',
    ], {
      cwd: root,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)));
    child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk)));
    child.once('error', reject);
    child.once('close', code => {
      const out = Buffer.concat(stdout).toString('utf8');
      const err = Buffer.concat(stderr).toString('utf8');
      const lines = out.trim().split(/\r?\n/).filter(Boolean);
      let result = null;
      try { result = lines.length ? JSON.parse(lines[lines.length - 1]) : null; } catch (_) { /* assertion below reports raw output */ }
      if (result) fs.writeFileSync(path.join(evidenceDir, 'v65-degeneracy-scan.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
      resolve({ code, stdout: out, stderr: err, result });
    });
  });
}

function runSpawnedGate(fileName, artifactDir, evidenceDir, mode = 'green') {
  return new Promise((resolve, reject) => {
    const gatePath = path.join(root, 'test', fileName);
    const child = spawn(process.execPath, [
      '--no-sandbox', gatePath,
      '--artifact-dir', artifactDir,
      '--mode', mode,
      '--evidence-dir', evidenceDir,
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
      const out = Buffer.concat(stdout).toString('utf8');
      const err = Buffer.concat(stderr).toString('utf8');
      const lines = out.trim().split(/\r?\n/).filter(Boolean);
      let result = null;
      try { result = lines.length ? JSON.parse(lines[lines.length - 1]) : null; } catch (_) { /* assertion below reports raw output */ }
      resolve({ code, stdout: out, stderr: err, result });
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
    const { LATEST_MIGRATION_VERSION } = require(path.join(root, 'dist', 'main', 'db-migrations'));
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
    const degeneracyEvidenceDir = path.join(artifactDir, 'r26-degeneracy-evidence');
    const degeneracyGate = await runR26DegeneracyScanGate(dbPath, degeneracyEvidenceDir);
    assert.strictEqual(degeneracyGate.code, 0,
      `R26 退化面扫描失败：${degeneracyGate.stderr.slice(-4000)}${degeneracyGate.stdout.slice(-4000)}`);
    assert.ok(degeneracyGate.result && degeneracyGate.result.gate === 'TC65-DEGENERACY-SCAN'
      && degeneracyGate.result.result === 'GREEN',
    `R26 收据缺失或仍有未豁免退化项：${degeneracyGate.stdout.slice(-4000)}`);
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
    assert.strictEqual(sourceCounts.user_version, LATEST_MIGRATION_VERSION);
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

    const uiEvidenceDir = path.join(artifactDir, 'r7-r10-evidence');
    const uiGate = await runR7R10UiGate(artifactDir, uiEvidenceDir);
    assert.strictEqual(uiGate.code, 0,
      `R7~R10 真实产品入口门失败：${uiGate.stderr.slice(-4000)}${uiGate.stdout.slice(-4000)}`);
    assert.ok(uiGate.result && uiGate.result.gate === 'TC65-R7-R10-UI',
      `R7~R10 UI 收据缺失：${uiGate.stdout.slice(-4000)}`);

    const econEvidenceDir = path.join(artifactDir, 'r12-r13-evidence');
    const econGate = await runR12R13Gate(artifactDir, econEvidenceDir);
    assert.strictEqual(econGate.code, 0,
      `R12~R13 门失败：${econGate.stderr.slice(-4000)}${econGate.stdout.slice(-4000)}`);
    assert.ok(econGate.result && econGate.result.gate === 'TC65-R12-R13',
      `R12~R13 收据缺失：${econGate.stdout.slice(-4000)}`);

    // R15/R16 的生成日边界必须从交付 manifest 读取，而完整 manifest 还要
    // 等所有子门结束后才能写入；先落一个最小临时头，末尾再用完整收据覆盖。
    // 这样子门读取的是同一生成日，不会退回用文件 mtime 或当前时间猜边界。
    const artifactGeneratedAt = new Date().toISOString();
    fs.writeFileSync(manifestPath, `${JSON.stringify({
      gate: 'TC65-FIELD-ARTIFACT-PROVISIONAL',
      generated_at: artifactGeneratedAt,
      db_path: dbPath,
      data_origin: 'SYNTHETIC_DEMO',
      conclusion: 'NO_FIELD_CONCLUSION',
    }, null, 2)}\n`, 'utf8');

    const corpusTimeEvidenceDir = path.join(artifactDir, 'r15-r16-evidence');
    const corpusTimeGate = await runR15R16Gate(artifactDir, corpusTimeEvidenceDir);
    assert.strictEqual(corpusTimeGate.code, 0,
      `R15~R16 门失败：${corpusTimeGate.stderr.slice(-4000)}${corpusTimeGate.stdout.slice(-4000)}`);
    assert.ok(corpusTimeGate.result && corpusTimeGate.result.gate === 'TC65-R15-R16',
      `R15~R16 收据缺失：${corpusTimeGate.stdout.slice(-4000)}`);

    const draftEvidenceDir = path.join(artifactDir, 'r18-r19-evidence');
    const draftEvidenceGate = await runR18R19Gate(artifactDir, draftEvidenceDir);
    assert.strictEqual(draftEvidenceGate.code, 0,
      `R18~R19 门失败：${draftEvidenceGate.stderr.slice(-4000)}${draftEvidenceGate.stdout.slice(-4000)}`);
    assert.ok(draftEvidenceGate.result && draftEvidenceGate.result.gate === 'TC65-R18-R19',
      `R18~R19 收据缺失：${draftEvidenceGate.stdout.slice(-4000)}`);

    const livenessEvidenceDir = path.join(artifactDir, 'r20-evidence');
    const livenessGate = await runR20EvidenceLivenessGate(artifactDir, livenessEvidenceDir);
    assert.strictEqual(livenessGate.code, 0,
      `R20 实时性门失败：${livenessGate.stderr.slice(-4000)}${livenessGate.stdout.slice(-4000)}`);
    assert.ok(livenessGate.result && livenessGate.result.gate === 'TC65-EVIDENCE-LIVENESS',
      `R20 收据缺失：${livenessGate.stdout.slice(-4000)}`);

    const panelEvidenceDir = path.join(artifactDir, 'r21-evidence');
    const panelGate = await runR21EvidencePanelGate(artifactDir, panelEvidenceDir);
    assert.strictEqual(panelGate.code, 0,
      `R21 证据面板门失败：${panelGate.stderr.slice(-4000)}${panelGate.stdout.slice(-4000)}`);
    assert.ok(panelGate.result && panelGate.result.gate === 'TC65-EVIDENCE-PANEL',
      `R21 收据缺失：${panelGate.stdout.slice(-4000)}`);

    const evidenceChainDir = path.join(artifactDir, 'r23-evidence');
    const evidenceChainGate = await runR23EvidenceChainGate(artifactDir, evidenceChainDir);
    assert.strictEqual(evidenceChainGate.code, 0,
      `R23 证据链门失败：${evidenceChainGate.stderr.slice(-4000)}${evidenceChainGate.stdout.slice(-4000)}`);
    assert.ok(evidenceChainGate.result && evidenceChainGate.result.gate === 'TC65-EVIDENCE-CHAIN-REAL',
      `R23 收据缺失：${evidenceChainGate.stdout.slice(-4000)}`);

    const orgDiversityEvidenceDir = path.join(artifactDir, 'r22-evidence');
    const orgDiversityGate = await runR22OrgDiversityGate(artifactDir, orgDiversityEvidenceDir);
    assert.strictEqual(orgDiversityGate.code, 0,
      `R22 组织多样性门失败：${orgDiversityGate.stderr.slice(-4000)}${orgDiversityGate.stdout.slice(-4000)}`);
    assert.ok(orgDiversityGate.result && orgDiversityGate.result.gate === 'TC65-ORG-DIVERSITY',
      `R22 收据缺失：${orgDiversityGate.stdout.slice(-4000)}`);

    const workflowBusinessTimeEvidenceDir = path.join(artifactDir, 'r25-evidence');
    const workflowBusinessTimeGate = await runR25WorkflowBusinessTimeGate(artifactDir, workflowBusinessTimeEvidenceDir);
    assert.strictEqual(workflowBusinessTimeGate.code, 0,
      `R25 工作流业务时间门失败：${workflowBusinessTimeGate.stderr.slice(-4000)}${workflowBusinessTimeGate.stdout.slice(-4000)}`);
    assert.ok(workflowBusinessTimeGate.result && workflowBusinessTimeGate.result.gate === 'TC65-WORKFLOW-BUSINESS-TIME',
      `R25 收据缺失：${workflowBusinessTimeGate.stdout.slice(-4000)}`);

    const qualityVarianceEvidenceDir = path.join(artifactDir, 'r24-evidence');
    const qualityVarianceGate = await runR24QualityVarianceGate(artifactDir, qualityVarianceEvidenceDir);
    assert.strictEqual(qualityVarianceGate.code, 0,
      `R24 质量分布门失败：${qualityVarianceGate.stderr.slice(-4000)}${qualityVarianceGate.stdout.slice(-4000)}`);
    assert.ok(qualityVarianceGate.result && qualityVarianceGate.result.gate === 'TC65-QUALITY-VARIANCE',
      `R24 收据缺失：${qualityVarianceGate.stdout.slice(-4000)}`);

    const unitCoherenceEvidenceDir = path.join(artifactDir, 'r27-evidence');
    const unitCoherenceGate = await runR27UnitCoherenceGate(artifactDir, unitCoherenceEvidenceDir);
    assert.strictEqual(unitCoherenceGate.code, 0,
      `R27 建议单位一致性门失败：${unitCoherenceGate.stderr.slice(-4000)}${unitCoherenceGate.stdout.slice(-4000)}`);
    assert.ok(unitCoherenceGate.result && unitCoherenceGate.result.gate === 'TC65-RECOMMENDATION-UNIT-COHERENCE',
      `R27 收据缺失：${unitCoherenceGate.stdout.slice(-4000)}`);

    const mechanismEvidenceDir = path.join(artifactDir, 'r30-evidence');
    const mechanismGate = await runR30MechanismHasDataGate(artifactDir, mechanismEvidenceDir);
    assert.strictEqual(mechanismGate.code, 0,
      `R30 机制有数据门失败：${mechanismGate.stderr.slice(-4000)}${mechanismGate.stdout.slice(-4000)}`);
    assert.ok(mechanismGate.result && mechanismGate.result.gate === 'TC65-MECHANISM-HAS-DATA',
      `R30 收据缺失：${mechanismGate.stdout.slice(-4000)}`);

    const artifactManifest = {
      gate: 'TC65-FIELD-ARTIFACT',
      generated_at: artifactGeneratedAt,
      db_path: dbPath,
      backup_paths: { main: mainBackup, archive: archiveBackup, ml: mlBackup },
      restore_check_dir: restoreDir,
      cli: { command: `electron --no-sandbox dist/tools/seed-factory/cli.js --scenario needle-coke --span-days 1095 --seed 76543210 --db-path ${dbPath}`, exit_code: cli.code },
      source_counts: sourceCounts,
      source_readiness: sourceReadiness,
      demo_credentials: {
        username: 'v65_seed_admin',
        password: 'V65SeedAdmin@2026!',
        data_origin: 'SYNTHETIC_DEMO',
        scope: '仅限本交付副本的演示登录；不得作为现场或生产凭据',
      },
      backup_id: backupIds[0],
      assets: integrity.map(item => ({ path: item.filePath, bytes: item.bytes, sha256: item.sha256, valid: item.verify.valid })),
      restore: { success: restored.success, state: restored.state, readiness_equal: true },
      ui_gate: {
        gate: 'TC65-R7-R10-UI',
        exit_code: uiGate.code,
        receipt_path: path.join(uiEvidenceDir, 'v65-r7-r10-ui.json'),
        screenshot_path: path.join(uiEvidenceDir, 'dashboard-final.png'),
        result: uiGate.result,
      },
      econ_sediment_gate: {
        gate: 'TC65-R12-R13',
        exit_code: econGate.code,
        receipt_path: path.join(econEvidenceDir, 'v65-r12-r13.json'),
        result: econGate.result,
      },
      corpus_time_gate: {
        gate: 'TC65-R15-R16',
        exit_code: corpusTimeGate.code,
        receipt_path: path.join(corpusTimeEvidenceDir, 'v65-r15-r16.json'),
        result: corpusTimeGate.result,
      },
      draft_evidence_direction_gate: {
        gate: 'TC65-R18-R19',
        exit_code: draftEvidenceGate.code,
        receipt_path: path.join(draftEvidenceDir, 'v65-r18-r19.json'),
        result: draftEvidenceGate.result,
      },
      evidence_liveness_gate: {
        gate: 'TC65-EVIDENCE-LIVENESS',
        exit_code: livenessGate.code,
        receipt_path: path.join(livenessEvidenceDir, 'v65-evidence-liveness.json'),
        result: livenessGate.result,
      },
      evidence_panel_gate: {
        gate: 'TC65-EVIDENCE-PANEL',
        exit_code: panelGate.code,
        receipt_path: path.join(panelEvidenceDir, 'v65-evidence-panel.json'),
        result: panelGate.result,
      },
      evidence_chain_gate: {
        gate: 'TC65-EVIDENCE-CHAIN-REAL',
        exit_code: evidenceChainGate.code,
        receipt_path: path.join(evidenceChainDir, 'v65-r23-evidence-chain.json'),
        result: evidenceChainGate.result,
      },
      org_diversity_gate: {
        gate: 'TC65-ORG-DIVERSITY',
        exit_code: orgDiversityGate.code,
        receipt_path: path.join(orgDiversityEvidenceDir, 'v65-r22-org-diversity.json'),
        result: orgDiversityGate.result,
      },
      workflow_business_time_gate: {
        gate: 'TC65-WORKFLOW-BUSINESS-TIME',
        exit_code: workflowBusinessTimeGate.code,
        receipt_path: path.join(workflowBusinessTimeEvidenceDir, 'v65-r25-workflow-business-time.json'),
        result: workflowBusinessTimeGate.result,
      },
      quality_variance_gate: {
        gate: 'TC65-QUALITY-VARIANCE',
        exit_code: qualityVarianceGate.code,
        receipt_path: path.join(qualityVarianceEvidenceDir, 'v65-r24-quality-variance.json'),
        result: qualityVarianceGate.result,
      },
      unit_coherence_gate: {
        gate: 'TC65-RECOMMENDATION-UNIT-COHERENCE',
        exit_code: unitCoherenceGate.code,
        receipt_path: path.join(unitCoherenceEvidenceDir, 'v65-r27-unit-coherence.json'),
        result: unitCoherenceGate.result,
      },
      degeneracy_scan_gate: {
        gate: 'TC65-DEGENERACY-SCAN',
        exit_code: degeneracyGate.code,
        receipt_path: path.join(degeneracyEvidenceDir, 'v65-degeneracy-scan.json'),
        result: degeneracyGate.result,
      },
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
