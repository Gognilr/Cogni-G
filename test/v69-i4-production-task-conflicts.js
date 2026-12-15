'use strict';

/** I4 R42: a real production-batch task freezes window conflicts in its published v2 evidence. */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');
const electronRuntime = Boolean(process.versions.electron);
const app = electronRuntime ? require('electron').app : null;

const root = path.resolve(__dirname, '..');
const scratchRoot = require('./helpers/qa-scratch')('E:/CogniG-scratch/v69-i4-production-conflicts');
fs.mkdirSync(scratchRoot, { recursive: true });
const runDir = process.env.I4_PRODUCTION_CONFLICT_RUN_DIR || null;
const checks = [];
let activeDb = null;
const check = (name, fn) => {
  try { fn(); checks.push({ name, ok: true }); console.log(`PASS ${name}`); }
  catch (error) { checks.push({ name, ok: false, error: error.stack || String(error) }); console.error(`FAIL ${name}: ${error.stack || error}`); }
};

const PROCESS = 'fcc';
const FIELD = 'fcc_feed_preheat_temp';
const AT = '2026-10-16T12:00:00';
const WINDOW_START = '2026-10-16T11:00:00';
const WINDOW_END = '2026-10-16T13:00:00';
const BATCH_ID = 'i4-production-conflict-batch';
const WINDOW_ID = 'i4-production-conflict-window';
const LOT_ID = 'i4-production-conflict-lot';

function installMutation() {
  const mutation = process.env.I4_PRODUCTION_CONFLICT_MUTATION;
  const patches = {
    capture: ['production-batch-task-service.js', 'for (const conflict of point.openConflicts) {', 'for (const conflict of []) {'],
    serialization: ['production-batch-task-service.js', 'consumer_refs: { historian_conflicts: historianConflicts },', 'consumer_refs: {},'],
    summary: ['task-file-evidence-snapshot-service.js', 'if (productionTable) {', 'if (false) {'],
    affected: ['source-mapping-affected-tasks.js', 'const hasProductionSnapshots = Boolean(', 'const hasProductionSnapshots = false; // test mutation'],
  };
  if (!mutation) return;
  const selected = patches[mutation];
  assert.ok(selected, `未知的 I4_PRODUCTION_CONFLICT_MUTATION: ${mutation}`);
  const [suffix, needle, replacement] = selected;
  const originalLoader = Module._extensions['.js'];
  Module._extensions['.js'] = function compileWithMutation(module, file) {
    if (file.endsWith(path.join('dist', 'services', suffix))) {
      let source = fs.readFileSync(file, 'utf8');
      assert.ok(source.includes(needle), `mutation ${mutation} 找不到预期代码锚点`);
      source = source.replace(needle, replacement);
      return module._compile(source, file);
    }
    return originalLoader(module, file);
  };
}

function sha(value) { return crypto.createHash('sha256').update(value).digest('hex'); }

function runParent() {
  const runDir = fs.mkdtempSync(path.join(scratchRoot, 'run-'));
  const relative = path.relative(path.resolve(scratchRoot), path.resolve(runDir));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('I4 scratch run directory escaped its root');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logPath = path.join(scratchRoot, `production-conflicts-${stamp}.log`);
  const exitPath = path.join(scratchRoot, `production-conflicts-${stamp}.exit`);
  const electronPath = path.join(root, 'node_modules/electron/dist/electron.exe');
  const env = { ...process.env };
  delete env.NODE_ENV;
  delete env.ELECTRON_RUN_AS_NODE;
  env.I4_PRODUCTION_CONFLICT_RUN_DIR = runDir;
  env.TEMP = runDir;
  env.TMP = runDir;
  const child = spawnSync(electronPath, [__filename], { cwd: root, env, encoding: 'utf8', timeout: 120_000,
    maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  const output = `${child.stdout || ''}${child.stderr || ''}${child.error ? `\nSPAWN_ERROR ${child.error.stack || child.error}` : ''}`;
  fs.writeFileSync(logPath, output, 'utf8');
  const exitCode = Number.isInteger(child.status) ? child.status : 1;
  fs.writeFileSync(exitPath, `${exitCode}\n`, 'utf8');
  fs.rmSync(runDir, { recursive: true, force: true });
  console.log(output.trimEnd());
  console.log(`LOG=${logPath}`);
  console.log(`EXIT_FILE=${exitPath}`);
  console.log(`EXIT=${exitCode}`);
  process.exit(exitCode);
}

async function main() {
  if (!runDir) throw new Error('I4_PRODUCTION_CONFLICT_RUN_DIR must be supplied by the Node parent runner');
  app.setPath('userData', path.join(runDir, 'userData'));
  installMutation();
  const database = require(path.join(root, 'dist/main/database'));
  const db = database.initDatabase(path.join(runDir, 'i4-production-conflicts.db'));
  activeDb = db;
  const packService = require(path.join(root, 'dist/services/industry-pack-service'));
  const pack = packService.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
  packService.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });

  const receiptService = require(path.join(root, 'dist/services/import-receipt-service'));
  const raw = require(path.join(root, 'dist/services/historian-raw-layer'));
  const createReceipt = (label, value) => {
    const fileName = `i4-production-${label}.csv`;
    const fileSha = sha(`i4-production-${label}-${value}`);
    const batchId = receiptService.writeImportReceipt({ fileName, fileSha256: fileSha, rowCount: 1,
      timeFrom: AT, timeTo: AT, status: 'imported', importedBy: 'I4 管理员', processCode: PROCESS,
      sourceDeclaredBy: 'I4 管理员', sourceDeclaredAt: new Date().toISOString() }, db);
    const tag = `TI-I4-PRODUCTION-${label.toUpperCase()}.PV`;
    raw.writeRawColumn(db, batchId, { tag, columnIndex: 1, declaredUnit: '℃' }, [{ sampledAt: AT, value }]);
    const lineage = receiptService.recordAggregateFileLineage({ batchId, fileName, fileSha256: fileSha,
      sourceSystem: 'DCS_FILE_EXPORT', declaredBy: 'I4 管理员', declaredAt: new Date().toISOString(), qualityCode: 'GOOD',
      qualityGrade: 'B', fields: [{ fieldCode: FIELD, tag, firstTimestamp: AT }] }, db);
    assert.equal(lineage.records, 1, `I4_TEST_RECEIPT_LINEAGE_${label}: ${JSON.stringify(lineage.skipped)}`);
    db.prepare(`INSERT INTO historian_receipt_bindings
      (batch_id,profile_id,profile_version,mapping_revision,reason,job_id,actor_name,created_at)
      VALUES (?,NULL,NULL,1,'IMPORT',NULL,?,?)`).run(batchId, 'I4 管理员', new Date().toISOString());
    const derived = db.transaction(() => raw.deriveReceiptFields(db, batchId, {
      byTag: new Map([[tag, { field_code: FIELD, scale: 1, offset: 0 }]]), ignored: new Set(),
    }, new Set([FIELD])))();
    assert.equal(derived.created + derived.reused + derived.conflicts, 1, `I4_TEST_CANONICAL_DERIVATION_${label}: ${JSON.stringify(derived)}`);
    return batchId;
  };

  const canonicalReceipt = createReceipt('canonical', 512.5);
  const conflictOnlyReceipt = createReceipt('conflict-only', 620.25);
  const reader = require(path.join(root, 'dist/services/authorized-historian-reader')).createProcessHistorianReader;
  const point = reader(db, { processCode: PROCESS, purpose: 'task' })
    .readProcessWindow({ start: WINDOW_START, end: WINDOW_END, pageSize: 50 }).points.find(item => item.fieldCode === FIELD);
  assert.ok(point, 'I4_PRODUCTION_TASK_FIXTURE_HAS_CANONICAL_READING');
  assert.equal(point.openConflicts.length, 1, 'I4_PRODUCTION_TASK_FIXTURE_HAS_OPEN_CONFLICT');
  assert.deepEqual([point.openConflicts[0].existingReceiptId, point.openConflicts[0].incomingReceiptId],
    [canonicalReceipt, conflictOnlyReceipt]);
  assert.deepEqual(point.sources.map(source => source.receiptId), [canonicalReceipt],
    'conflict-only receipt must not back the canonical value');

  db.prepare(`INSERT INTO users (id,username,display_name,password_hash,role,is_active)
    VALUES (910,'i4-production-admin','I4 管理员','x','admin',1)`).run();
  db.prepare(`INSERT INTO production_batches
    (id,process_code,batch_type,batch_no,start_time,end_time,status,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(BATCH_ID, PROCESS, 'production', 'I4-PC-001', WINDOW_START, WINDOW_END, 'draft', WINDOW_START, WINDOW_START);
  db.prepare(`INSERT INTO batch_process_windows
    (id,batch_id,process_code,window_start,window_end,window_type,confidence,alignment_method,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(WINDOW_ID, BATCH_ID, PROCESS, WINDOW_START, WINDOW_END, 'steady', 0.9, 'manual', WINDOW_START);
  db.prepare('INSERT INTO material_lots (id,material_code,material_name,created_at) VALUES (?,?,?,?)')
    .run(LOT_ID, LOT_ID, 'I4 原料', WINDOW_START);
  db.prepare(`INSERT INTO batch_material_links (batch_id,material_lot_id,relation_type,created_at) VALUES (?,?,?,?)`)
    .run(BATCH_ID, LOT_ID, 'feed', WINDOW_START);
  db.prepare(`INSERT INTO data_quality_assessments (id,entity_type,entity_id,batch_id,grade,gate_status,assessed_at)
    VALUES (?,?,?,?,?,?,?)`).run(`i4-assess-${BATCH_ID}`, 'batch', BATCH_ID, BATCH_ID, 'A', 'PASS', WINDOW_START);
  const batchAssembly = require(path.join(root, 'dist/services/batch-assembly-service')).batchAssemblyService;
  batchAssembly.confirmBatch({ batchId: BATCH_ID, processWindowId: WINDOW_ID, materialLotIds: [LOT_ID],
    labLineageIds: [], productBatchId: null, confidence: 0.9, note: 'I4 production conflict' }, 'I4 管理员');
  const governance = require(path.join(root, 'dist/services/governance-service')).governanceService;
  governance.grantAccess({ userId: 910, name: 'I4 管理员', role: 'admin' }, 910, 'PROCESS_ENGINEER', {
    action: 'EXECUTE', resource_type: 'PRODUCTION_BATCH', resource_id: BATCH_ID,
    scope: governance.resolveResourceScope('PRODUCTION_BATCH', BATCH_ID),
  });

  const { productionBatchTaskService } = require(path.join(root, 'dist/services/production-batch-task-service'));
  const created = productionBatchTaskService.create({ batch_id: BATCH_ID, creator_name: 'I4 管理员', creator_user_id: 910,
    creator_role: 'admin', responsible_user_id: 910, executor_user_id: 910 });
  const snapshot = db.prepare(`SELECT id,evidence_json,snapshot_sha256,snapshot_status,snapshot_contract_version,artifact_uid
    FROM production_evidence_snapshots WHERE task_id=?`).get(created.task_id);
  assert.ok(snapshot && snapshot.snapshot_contract_version === 2 && snapshot.snapshot_status === 'VALID',
    'I4_PRODUCTION_TASK_PUBLISHED_REAL_V2_SNAPSHOT');
  const originalHash = snapshot.snapshot_sha256;
  const content = JSON.parse(snapshot.evidence_json);
  const service = require(path.join(root, 'dist/services/task-file-evidence-snapshot-service'));
  const affected = require(path.join(root, 'dist/services/source-mapping-affected-tasks'));

  check('I4_PRODUCTION_TASK_CONFLICT_SNAPSHOT_FREEZES_BOTH_RECEIPTS', () => {
    const frozen = content.consumer_refs?.historian_conflicts;
    assert.equal(frozen?.kind, 'historian_task_conflicts.v1');
    assert.equal(frozen.conflicts.length, 1);
    assert.deepEqual(frozen.conflicts[0], { field_code: FIELD, sampled_at: AT,
      existing_receipt_id: canonicalReceipt, existing_value: 512.5,
      incoming_receipt_id: conflictOnlyReceipt, incoming_value: 620.25 });
    assert.deepEqual(frozen.source_receipts.map(row => row.receipt_id), [canonicalReceipt, conflictOnlyReceipt]);
    assert.ok(frozen.source_receipts.every(row => /^[a-f0-9]{64}$/.test(row.file_sha256) && row.file_name));
    assert.deepEqual(frozen.source_receipts[0].roles, ['CANONICAL_BACKING']);
    assert.deepEqual(frozen.source_receipts[1].roles, ['CONFLICT_ONLY']);
  });
  check('I4_PRODUCTION_TASK_SUMMARY_READS_PUBLISHED_CONFLICT', () => {
    const summary = service.taskFileConflictSummary(db, created.task_id);
    assert.equal(summary.count, 1);
    assert.equal(summary.details[0].field_name, 'VGO 原料预热温度');
    assert.equal(summary.details[0].existing_file_name, 'i4-production-canonical.csv');
    assert.equal(summary.details[0].incoming_file_name, 'i4-production-conflict-only.csv');
  });
  check('I4_PRODUCTION_TASK_MAPPING_AFFECTS_CANONICAL_AND_CONFLICT_ONLY_RECEIPTS', () => {
    for (const receiptId of [canonicalReceipt, conflictOnlyReceipt]) {
      assert.ok(affected.readAffectedTasks(db, [receiptId]).some(row => row.task_id === created.task_id && row.batch_id === receiptId),
        `receipt #${receiptId} must identify the production task as affected`);
    }
  });
  const { ipcMain } = require('electron');
  const ipcContext = require(path.join(root, 'dist/main/ipc-context'));
  const previousHandle = ipcMain.handle;
  const handlers = new Map();
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
  try { require(path.join(root, 'dist/main/ipc/task')).registerTaskHandlers(ipcContext.createIpcContext()); }
  finally { ipcMain.handle = previousHandle; }
  ipcContext.setCurrentUser({ id: 910, username: 'i4-production-admin', display_name: 'I4 管理员', role: 'admin' });
  const taskDetail = await handlers.get('task:getDetail')({}, created.task_id);
  check('I4_PRODUCTION_TASK_DETAIL_BANNER_RECEIVES_FROZEN_SUMMARY', () => {
    assert.equal(taskDetail.file_conflicts.count, 1);
    assert.equal(taskDetail.file_conflicts.details[0].existing_file_name, 'i4-production-canonical.csv');
    assert.equal(taskDetail.file_conflicts.details[0].incoming_file_name, 'i4-production-conflict-only.csv');
  });
  check('I4_PRODUCTION_TASK_CONFLICT_EVIDENCE_DOES_NOT_CHANGE_CANONICAL_SOURCES', () => {
    assert.deepEqual(created.source_import_batches, [canonicalReceipt]);
    assert.equal(db.prepare('SELECT snapshot_sha256 FROM production_evidence_snapshots WHERE id=?').get(snapshot.id).snapshot_sha256, originalHash);
    assert.equal(JSON.stringify(JSON.parse(db.prepare('SELECT evidence_json FROM production_evidence_snapshots WHERE id=?').get(snapshot.id).evidence_json)),
      JSON.stringify(content));
  });
  check('I4_PRODUCTION_TASK_CONFLICT_SUMMARY_SURVIVES_STALE_AND_REVOKED_METADATA', () => {
    const artifactVersionService = require(path.join(root, 'dist/services/artifact-version-service')).artifactVersionService;
    artifactVersionService.propagate({ rootUid: snapshot.artifact_uid, targetStatus: 'STALE',
      reason: 'I4 test lifecycle probe', actor: 'I4 test', trigger: 'MANUAL' }, db);
    assert.equal(db.prepare('SELECT snapshot_status FROM production_evidence_snapshots WHERE id=?').get(snapshot.id).snapshot_status, 'STALE');
    assert.equal(service.taskFileConflictSummary(db, created.task_id).count, 1,
      'STALE lifecycle metadata must not erase a hash-valid frozen conflict');
    artifactVersionService.propagate({ rootUid: snapshot.artifact_uid, targetStatus: 'REVOKED',
      reason: 'I4 test lifecycle probe', actor: 'I4 test', trigger: 'MANUAL' }, db);
    assert.equal(db.prepare('SELECT snapshot_status FROM production_evidence_snapshots WHERE id=?').get(snapshot.id).snapshot_status, 'REVOKED');
    assert.equal(service.taskFileConflictSummary(db, created.task_id).count, 1,
      'REVOKED lifecycle metadata must preserve historical snapshot conflict evidence under task read scope');
    assert.equal(db.prepare('SELECT snapshot_sha256 FROM production_evidence_snapshots WHERE id=?').get(snapshot.id).snapshot_sha256, originalHash,
      'lifecycle changes cannot rewrite hash-bound content');
  });

  console.log(`I4_PRODUCTION_TASK_CONFLICTS ${checks.filter(check => check.ok).length}/${checks.length}`);
  db.close(); activeDb = null;
  app.exit(checks.every(check => check.ok) ? 0 : 1);
}

if (electronRuntime) {
  app.whenReady().then(main).catch(error => {
    console.error(error.stack || error);
    try { activeDb?.close(); } catch { /* close best-effort after failed fixture */ }
    app.exit(1);
  });
} else runParent();
