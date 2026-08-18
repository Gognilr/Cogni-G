/**
 * TC65-EVIDENCE-CHAIN-REAL：R23 C1 权威事实 → N1 七维 → v2 发布链。
 *
 * 运行：
 *   node test/v65-r23-evidence-chain.js --artifact-dir <旧交付目录> --mode red
 *   electron --no-sandbox test/v65-r23-evidence-chain.js --artifact-dir <新交付目录> --mode green --evidence-dir <证据目录>
 *
 * red 只读旧交付库，证明历史底账只有 BLOCKED 且没有窗/发布时间；green 读取新交付库，
 * 检查真实 v2 行的窗、任务/批次、模型、规则、安全、经济与 canonical evidence_gate，
 * 再把交付库复制到临时副本，禁用一条工业限值后重新调用 productionEvidenceGateService，
 * 证明安全缺限值仍落 NO_LIMIT_DEFINED，不触碰交付库或当前活动库。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const electronModule = require('electron');
const electronApp = typeof electronModule === 'string' ? null : electronModule.app;

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredPath(name) {
  const value = arg(name);
  if (!value || value.startsWith('--')) throw new Error(`缺少 ${name} 参数`);
  return path.resolve(value);
}

function openSqlite(dbPath) {
  const Database = require('better-sqlite3');
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  db.pragma('query_only=ON');
  return db;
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

function writeReceipt(evidenceDir, receipt) {
  if (!evidenceDir) return;
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(path.join(evidenceDir, 'v65-r23-evidence-chain.json'), JSON.stringify(receipt, null, 2), 'utf8');
}

function copyDeliveryToTemp(dbPath) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r23-counterexample-'));
  const target = path.join(workDir, 'chemical-decision.db');
  fs.copyFileSync(dbPath, target);
  for (const suffix of ['-wal', '-shm']) {
    const sourceSidecar = `${dbPath}${suffix}`;
    if (fs.existsSync(sourceSidecar)) fs.copyFileSync(sourceSidecar, `${target}${suffix}`);
  }
  return { workDir, dbPath: target };
}

function parseGate(row) {
  let content;
  try { content = JSON.parse(row.evidence_json); } catch (error) {
    throw new Error(`v2 快照 ${row.id} evidence_json 不可解析：${error.message}`);
  }
  const gate = content && content.consumer_refs && content.consumer_refs.evidence_gate;
  assert.ok(gate && gate.derivation_source === 'SERVER_DB_FACTS', `v2 快照 ${row.id} 缺少服务端 evidence_gate`);
  return { content, gate };
}

function runRed(artifactDir, evidenceDir) {
  const { dbPath, manifest } = loadArtifact(artifactDir);
  const db = openSqlite(dbPath);
  try {
    const rows = db.prepare(`SELECT id,snapshot_contract_version,evidence_status,evidence_window_start,
        evidence_window_end,published_at FROM production_evidence_snapshots ORDER BY created_at,id`).all();
    assert.ok(rows.length > 0, 'R23 红态基线必须有历史快照行');
    assert.ok(rows.every(row => Number(row.snapshot_contract_version || 1) === 1),
      `红态基线不应已经含 v2 行：${JSON.stringify(rows.slice(0, 3))}`);
    assert.ok(rows.every(row => row.evidence_status === 'BLOCKED'),
      `红态基线应全为 BLOCKED：${JSON.stringify(rows.slice(0, 3))}`);
    assert.strictEqual(rows.filter(row => row.evidence_window_start || row.evidence_window_end).length, 0);
    assert.strictEqual(rows.filter(row => row.published_at).length, 0);
    const receipt = {
      gate: 'TC65-EVIDENCE-CHAIN-REAL', result: 'RED',
      generated_at: manifest.generated_at,
      legacy_snapshot_count: rows.length,
      blocked_count: rows.length,
      evidence_window_count: 0,
      published_count: 0,
      source: 'readonly-delivery-sql',
    };
    writeReceipt(evidenceDir, receipt);
    console.log(JSON.stringify(receipt));
  } finally {
    db.close();
  }
}

async function runCounterexample(sourceDbPath, original, gate) {
  assert.ok(electronApp, 'green 反例必须由 Electron 运行以调用主进程服务');
  const { workDir, dbPath } = copyDeliveryToTemp(sourceDbPath);
  const database = require(path.join(ROOT, 'dist', 'main', 'database'));
  let counterDb;
  try {
    electronApp.setPath('userData', workDir);
    database.initDatabase(dbPath);
    counterDb = database.getDatabase();
    const safetyRow = (gate.safety.rows || []).find(row => row.limit && row.limit.param_code);
    assert.ok(safetyRow, '成功快照必须含至少一条可移除的工业限值证据');
    const paramCode = safetyRow.limit.param_code;
    const disabled = counterDb.prepare('UPDATE industrial_limits SET enabled=0 WHERE param_code=?').run(paramCode);
    assert.strictEqual(disabled.changes, 1, `反例未能禁用工业限值 ${paramCode}`);

    const task = counterDb.prepare(`SELECT id,production_batch_id,process_code,creator_user_id,creator_name,
        evidence_window_start,evidence_window_end FROM analysis_tasks WHERE id=?`).get(original.task_id);
    assert.ok(task, `反例任务不存在：${original.task_id}`);
    const publisher = counterDb.prepare("SELECT id,display_name FROM users WHERE role='admin' AND is_active=1 ORDER BY id LIMIT 1").get();
    assert.ok(publisher && Number(publisher.id) > 0, '反例缺少可审计管理员发布者');
    const actorId = Number(publisher.id);
    const actorName = String(publisher.display_name || 'R23 counterexample');
    const { artifactVersionService } = require(path.join(ROOT, 'dist', 'services', 'artifact-version-service'));
    const { productionEvidenceGateService } = require(path.join(ROOT, 'dist', 'services', 'production-evidence-gate-service'));
    const anchors = artifactVersionService.ensureCurrentAnchors(task.process_code, actorName, counterDb);
    const modelIds = (original.content.model_refs || []).map(model => Number(model.model_registry_id)).filter(id => id > 0);
    const result = productionEvidenceGateService.createV2({
      task_id: Number(task.id), batch_id: String(task.production_batch_id),
      evidence_window: { start: task.evidence_window_start, end: task.evidence_window_end, timezone: original.content.evidence_window.timezone },
      artifact_uids: { graph: anchors.graph, field_semantics: anchors.semantics, units: anchors.units, constraints: anchors.constraints },
      model_registry_ids: modelIds,
      consumer_refs: { target_field_code: gate.mv.target_field_code, counterexample: 'R23-SAFETY-LIMIT-REMOVED', removed_param_code: paramCode },
      supersedes_snapshot_id: String(original.id),
      actor_user_id: actorId, actor_name: actorName, actor_role: 'admin',
    });
    assert.ok(result.persisted, `移除安全限值后的服务调用未持久化：${JSON.stringify(result)}`);
    const row = counterDb.prepare(`SELECT id,evidence_status,safety_status,evidence_json FROM production_evidence_snapshots WHERE id=?`).get(result.id);
    assert.ok(row, '反例结果不可读');
    assert.strictEqual(row.safety_status, 'NO_LIMIT_DEFINED', `安全缺限值未 fail-closed：${JSON.stringify(row)}`);
    const parsed = parseGate(row);
    assert.strictEqual(parsed.gate.safety.status, 'NO_LIMIT_DEFINED');
    return { snapshot_id: row.id, removed_param_code: paramCode, evidence_status: row.evidence_status, safety_status: row.safety_status };
  } finally {
    try { database.closeDatabase(); } catch (_) { /* best effort */ }
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
  }
}

async function runGreen(artifactDir, evidenceDir) {
  const { dbPath, manifest } = loadArtifact(artifactDir);
  const db = openSqlite(dbPath);
  let counterexample;
  try {
    const v2Rows = db.prepare(`SELECT id,task_id,batch_id,process_code,evidence_status,snapshot_status,
        evidence_window_start,evidence_window_end,evidence_timezone,published_at,evidence_json
      FROM production_evidence_snapshots WHERE snapshot_contract_version=2 AND pack_id=? ORDER BY created_at,id`).all('v65-needle-coke-3y');
    assert.ok(v2Rows.length > 0, 'R23 绿态没有 v2 快照');
    const successful = v2Rows.filter(row => row.evidence_status !== 'BLOCKED');
    assert.ok(successful.length > 0, `R23 v2 快照全部 BLOCKED：${JSON.stringify(v2Rows.slice(0, 2))}`);
    for (const row of successful) {
      assert.strictEqual(row.snapshot_status, 'VALID');
      assert.ok(row.evidence_window_start && row.evidence_window_end && row.published_at);
      const task = db.prepare('SELECT production_batch_id FROM analysis_tasks WHERE id=?').get(row.task_id);
      const batch = db.prepare('SELECT id,status,process_code FROM production_batches WHERE id=?').get(row.batch_id);
      assert.ok(task && task.production_batch_id === row.batch_id, `快照 ${row.id} task/batch 未精确绑定`);
      assert.ok(batch && batch.status === 'confirmed' && batch.process_code === row.process_code, `快照 ${row.id} 批次不是 confirmed/同工艺`);
      const { gate } = parseGate(row);
      assert.strictEqual(gate.status, row.evidence_status);
      assert.strictEqual(gate.derivation_source, 'SERVER_DB_FACTS');
      assert.ok(Array.isArray(gate.rules.rows) && gate.rules.rows.length > 0, `快照 ${row.id} 没有具体活动规则证据`);
      assert.ok(Array.isArray(gate.safety.rows) && gate.safety.rows.length > 0, `快照 ${row.id} 没有工业限值证据`);
      assert.ok(gate.mv && gate.mv.target_field_code, `快照 ${row.id} 没有 MV 目标证据`);
      assert.ok(gate.economic && ['ACTUAL_COMPLETE', 'ESTIMATED', 'SCENARIO'].includes(gate.economic.status), `快照 ${row.id} 没有经济核算证据`);
    }
    const originalRow = successful.find(row => {
      const parsed = parseGate(row);
      return (parsed.gate.safety.rows || []).some(item => item.limit && item.limit.param_code)
        && parsed.content.model_refs && parsed.content.model_refs.length > 0;
    });
    assert.ok(originalRow, 'R23 绿态缺少可用于安全限值反例的成功快照');
    const original = { ...originalRow, ...parseGate(originalRow) };
    counterexample = await runCounterexample(dbPath, original, original.gate);
    const receipt = {
      gate: 'TC65-EVIDENCE-CHAIN-REAL', result: 'GREEN',
      generated_at: manifest.generated_at,
      legacy_blocked_count: Number(db.prepare("SELECT COUNT(*) AS n FROM production_evidence_snapshots WHERE snapshot_contract_version=1 AND evidence_status='BLOCKED'").get().n),
      v2_snapshot_count: v2Rows.length,
      v2_success_count: successful.length,
      status_counts: db.prepare(`SELECT evidence_status,COUNT(*) AS n FROM production_evidence_snapshots
        WHERE snapshot_contract_version=2 AND pack_id=? GROUP BY evidence_status ORDER BY evidence_status`).all('v65-needle-coke-3y'),
      counterexample,
      source: 'readonly-delivery-sql + temp-copy-service-counterexample',
    };
    writeReceipt(evidenceDir, receipt);
    console.log(JSON.stringify(receipt));
  } finally {
    db.close();
  }
}

async function main() {
  const mode = arg('--mode') || 'green';
  const artifactDir = requiredPath('--artifact-dir');
  const evidenceDir = arg('--evidence-dir') ? path.resolve(arg('--evidence-dir')) : undefined;
  if (mode === 'red') return runRed(artifactDir, evidenceDir);
  if (mode !== 'green') throw new Error(`R23 mode 不支持：${mode}`);
  if (!electronApp) throw new Error('green 模式请使用 electron --no-sandbox 运行');
  await electronApp.whenReady();
  return runGreen(artifactDir, evidenceDir);
}

main().then(() => {
  // Electron 的 app 生命周期不会因脚本 Promise 完成自动退出；显式退出，避免
  // 聚焦门在收据打印后留下后台进程并让后续门误读状态。
  if (electronApp) electronApp.exit(0);
}).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  if (electronApp) electronApp.exit(1);
  else process.exitCode = 1;
});
