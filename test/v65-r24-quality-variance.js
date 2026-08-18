/**
 * V6.5 R24：质量评分必须有真实分布，并且质量差的批次必须被正式准入门拦下。
 *
 * 运行方式：
 *   electron --no-sandbox test/v65-r24-quality-variance.js --artifact-dir <旧交付目录> --mode red
 *   electron --no-sandbox test/v65-r24-quality-variance.js --artifact-dir <新交付目录> --mode green --evidence-dir <证据目录>
 *
 * 评分读取只读交付库；green 的准入反例在交付库临时副本中调用正式批次预检服务。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const electronModule = require('electron');
const electronApp = typeof electronModule === 'string' ? null : electronModule.app;
const SYNTHETIC_SOURCE = 'V65_SYNTHETIC_DEMO';

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredPath(name) {
  const value = arg(name);
  if (!value || value.startsWith('--')) throw new Error(`缺少 ${name} 参数`);
  return path.resolve(value);
}

function loadArtifact(artifactDir) {
  const dbPath = path.join(artifactDir, 'chemical-decision.db');
  assert.ok(fs.existsSync(dbPath), `交付数据库不存在：${dbPath}`);
  const manifestPath = path.join(artifactDir, 'v65-field-artifact-manifest.json');
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    : { generated_at: new Date().toISOString(), source: 'isolated-seed-database' };
  return { dbPath, manifest };
}

function openDatabase(dbPath) {
  const Database = require('better-sqlite3');
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  db.pragma('query_only=ON');
  return db;
}

function collectFacts(db) {
  const actualScores = db.prepare(`
    SELECT COUNT(*) AS assessment_count,
           COUNT(DISTINCT completeness_score) AS completeness_numeric_distinct,
           COUNT(DISTINCT range_score) AS range_numeric_distinct,
           COUNT(DISTINCT timing_score) AS timing_numeric_distinct,
           COUNT(DISTINCT CASE WHEN completeness_score IS NULL THEN '__NULL__' ELSE printf('%.8f', completeness_score) END) AS completeness_distinct,
           COUNT(DISTINCT CASE WHEN range_score IS NULL THEN '__NULL__' ELSE printf('%.8f', range_score) END) AS range_distinct,
           COUNT(DISTINCT CASE WHEN timing_score IS NULL THEN '__NULL__' ELSE printf('%.8f', timing_score) END) AS timing_distinct,
           MIN(completeness_score) AS completeness_min,
           MAX(completeness_score) AS completeness_max,
           MIN(range_score) AS range_min,
           MAX(range_score) AS range_max,
           MIN(timing_score) AS timing_min,
           MAX(timing_score) AS timing_max
      FROM data_quality_assessments
  `).get();
  const gradeDistribution = db.prepare(`
    SELECT grade, gate_status, COUNT(*) AS count
      FROM data_quality_assessments
     GROUP BY grade, gate_status
     ORDER BY grade, gate_status
  `).all();
  const blockedBatch = db.prepare(`
    SELECT a.entity_id AS batch_id, b.batch_no, a.grade, a.gate_status,
           COUNT(e.id) AS blocking_event_count
      FROM data_quality_assessments a
      JOIN production_batches b ON b.id = a.batch_id AND b.source_system = ?
      LEFT JOIN data_quality_events e ON e.assessment_id = a.id
     WHERE a.entity_type = 'production_batch'
       AND a.grade = 'D'
       AND a.gate_status = 'BLOCKED'
     GROUP BY a.id, a.entity_id, b.batch_no, a.grade, a.gate_status
     ORDER BY a.assessed_at, a.id
     LIMIT 1
  `).get(SYNTHETIC_SOURCE) || null;
  return {
    scores: {
      assessment_count: Number(actualScores.assessment_count || 0),
      completeness_numeric_distinct: Number(actualScores.completeness_numeric_distinct || 0),
      range_numeric_distinct: Number(actualScores.range_numeric_distinct || 0),
      timing_numeric_distinct: Number(actualScores.timing_numeric_distinct || 0),
      completeness_distinct: Number(actualScores.completeness_distinct || 0),
      range_distinct: Number(actualScores.range_distinct || 0),
      timing_distinct: Number(actualScores.timing_distinct || 0),
      completeness_min: actualScores.completeness_min,
      completeness_max: actualScores.completeness_max,
      range_min: actualScores.range_min,
      range_max: actualScores.range_max,
      timing_min: actualScores.timing_min,
      timing_max: actualScores.timing_max,
    },
    grade_distribution: gradeDistribution,
    blocked_batch: blockedBatch,
  };
}

function writeReceipt(evidenceDir, receipt) {
  if (!evidenceDir) return;
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(
    path.join(evidenceDir, 'v65-r24-quality-variance.json'),
    `${JSON.stringify(receipt, null, 2)}\n`,
    'utf8',
  );
}

function copyDeliveryToTemp(dbPath) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r24-quality-'));
  const target = path.join(workDir, 'chemical-decision.db');
  fs.copyFileSync(dbPath, target);
  for (const suffix of ['-wal', '-shm']) {
    const sourceSidecar = `${dbPath}${suffix}`;
    if (fs.existsSync(sourceSidecar)) fs.copyFileSync(sourceSidecar, `${target}${suffix}`);
  }
  return { workDir, dbPath: target };
}

async function runGreenServiceCounterexample(sourceDbPath, blockedBatch) {
  assert.ok(electronApp, 'R24 绿态反例必须由 Electron 运行以调用批次预检服务');
  const { workDir, dbPath } = copyDeliveryToTemp(sourceDbPath);
  const database = require(path.join(ROOT, 'dist', 'main', 'database'));
  try {
    electronApp.setPath('userData', workDir);
    database.initDatabase(dbPath);
    const { batchAssemblyService } = require(path.join(ROOT, 'dist', 'services', 'batch-assembly-service'));
    const result = batchAssemblyService.preflightConfirm(String(blockedBatch.batch_id));
    assert.strictEqual(result.ok, false, `D 级批次预检不应放行：${JSON.stringify(result)}`);
    const qualityException = result.missing.find(item => item.field === 'quality_exceptions');
    assert.ok(qualityException, `质量预检缺少 quality_exceptions 阻断码：${JSON.stringify(result)}`);
    assert.ok(/D|阻断级质量例外|BLOCKED/.test(String(qualityException.reason)),
      `质量预检阻断原因未指向 D/BLOCKED：${JSON.stringify(qualityException)}`);
    return {
      batch_id: blockedBatch.batch_id,
      batch_no: blockedBatch.batch_no,
      preflight_ok: result.ok,
      missing: result.missing,
      quality_exception: qualityException,
      source: 'dist-batch-assembly-service-preflight-on-isolated-copy',
    };
  } finally {
    try { database.closeDatabase(); } catch (_) { /* best effort */ }
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
}

async function main() {
  const mode = arg('--mode') || 'green';
  const artifactDir = requiredPath('--artifact-dir');
  const evidenceDir = arg('--evidence-dir') ? path.resolve(arg('--evidence-dir')) : undefined;
  const { dbPath, manifest } = loadArtifact(artifactDir);
  const db = openDatabase(dbPath);
  let facts;
  try {
    facts = collectFacts(db);
    if (mode === 'red') {
      assert.strictEqual(facts.scores.completeness_distinct, 1,
        `红态完整率不应已有分布：${JSON.stringify(facts.scores)}`);
      assert.strictEqual(facts.scores.range_numeric_distinct, 1,
        `红态范围分不应已有分布：${JSON.stringify(facts.scores)}`);
      assert.strictEqual(facts.scores.timing_distinct, 1,
        `红态时间分不应已有分布：${JSON.stringify(facts.scores)}`);
      assert.strictEqual(facts.blocked_batch, null, `红态不应已有 D 级批次阻断夹具：${JSON.stringify(facts.blocked_batch)}`);
      const receipt = {
        gate: 'TC65-QUALITY-VARIANCE', result: 'RED',
        generated_at: manifest.generated_at, facts, source: 'readonly-delivery-sql',
      };
      writeReceipt(evidenceDir, receipt);
      console.log(JSON.stringify(receipt));
      return;
    }
    assert.strictEqual(mode, 'green', `R24 mode 不支持：${mode}`);
    assert.ok(facts.scores.assessment_count > 0, 'R24 绿态缺少质量评估');
    assert.ok(facts.scores.completeness_numeric_distinct >= 2,
      `完整率没有真实数值分布：${JSON.stringify(facts.scores)}`);
    assert.ok(facts.scores.range_numeric_distinct >= 2,
      `范围分没有真实数值分布：${JSON.stringify(facts.scores)}`);
    assert.ok(facts.scores.timing_numeric_distinct >= 2,
      `时间分没有真实数值分布：${JSON.stringify(facts.scores)}`);
    assert.ok(facts.blocked_batch, 'R24 绿态缺少由质量评估实际产生的 D 级批次');
  } finally {
    db.close();
  }

  assert.ok(electronApp, 'R24 green 模式请使用 electron --no-sandbox 运行');
  await electronApp.whenReady();
  const preflight = await runGreenServiceCounterexample(dbPath, facts.blocked_batch);
  const receipt = {
    gate: 'TC65-QUALITY-VARIANCE', result: 'GREEN',
    generated_at: manifest.generated_at, facts, preflight,
    source: 'readonly-isolated-seed-sql + batch-assembly-service-preflight',
  };
  writeReceipt(evidenceDir, receipt);
  console.log(JSON.stringify(receipt));
}

main().then(() => {
  if (electronApp) electronApp.exit(0);
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  if (electronApp) electronApp.exit(1);
  else process.exitCode = 1;
});
