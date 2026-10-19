'use strict';

/** I4 handoff acceptance: canonical window reading set must include every in-scope source receipt. */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app, ipcMain } = require('electron');

const root = path.resolve(__dirname, '..');
const scratchRoot = 'E:/CogniG-scratch/v69-i4-window-handoff';
fs.mkdirSync(scratchRoot, { recursive: true });
const runDir = process.env.I4_GATE_RUN_DIR || fs.mkdtempSync(path.join(scratchRoot, 'run-'));
let passed = 0;
let failed = 0;
const check = (name, run) => {
  try { run(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name}: ${error.stack || error}`); }
};

app.setPath('userData', path.join(runDir, 'userData'));
app.whenReady().then(async () => {
  const database = require(path.join(root, 'dist/main/database'));
  let oldHandle = ipcMain.handle;
  try {
    const db = database.initDatabase(path.join(runDir, 'i4-window.db'));
    const packService = require(path.join(root, 'dist/services/industry-pack-service'));
    const pack = packService.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packService.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });

    const processCode = 'fcc';
    const sameField = 'fcc_feed_preheat_temp';
    const secondField = 'fcc_stab_pressure';
    const t1 = '2026-10-16T12:00:00';
    const t2 = '2026-10-16T12:10:00';
    const actorId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES ('i4-window-operator','I4 窗口操作员','x','operator',1)`).run().lastInsertRowid);
    db.prepare(`INSERT INTO user_access_scopes (user_id,plant_code,unit_code,process_code,granted_by_user_id,created_at)
      VALUES (?,NULL,NULL,?,?,?)`).run(actorId, processCode, actorId, new Date().toISOString());

    const receiptService = require(path.join(root, 'dist/services/import-receipt-service'));
    const raw = require(path.join(root, 'dist/services/historian-raw-layer'));
    const hash = value => crypto.createHash('sha256').update(value).digest('hex');
    const importer = require(path.join(root,'dist/services/historian-import-service')).historianImportService;
    importer.upsertMapping({tag_name:'TI-I4-OVERLAP.PV',field_code:sameField});
    const importCsv = async (name,body) => {
      const filePath=path.join(runDir,name);fs.writeFileSync(filePath,'time,tag,value\n'+body.join('\n')+'\n');
      return {filePath,report:await importer.importFile({filePath,layout:'long',processCode,operatorName:'I4 窗口操作员'})};
    };
    const fileA = await importCsv('overlap-a.csv',[
      '2026-10-15T00:00:00,TI-I4-OVERLAP.PV,100','2026-10-15T00:10:00,TI-I4-OVERLAP.PV,110',
    ]);
    const fileB = await importCsv('overlap-b.csv',[
      '2026-10-15T00:10:00,TI-I4-OVERLAP.PV,110','2026-10-15T00:20:00,TI-I4-OVERLAP.PV,120',
    ]).catch(error=>assert.fail(`I4_REAL_OVERLAPPING_FILES_IMPORT_WITHOUT_DUPLICATE_READING: ${error.errorCode || error.message}`));
    const createHistorianReader = require(path.join(root, 'dist/services/authorized-historian-reader')).createProcessHistorianReader;
    let historianReader = createHistorianReader(db, { processCode, purpose: 'display' });
    check('I4_REAL_OVERLAPPING_FILES_IMPORT_WITHOUT_DUPLICATE_READING',()=>{
      assert.ok(fileA.report.batchId!==fileB.report.batchId);
      const overlapPoints = historianReader.readProcessWindow({ start:'2026-10-15T00:00:00', end:'2026-10-15T00:20:00', pageSize:100 }).points
        .filter(point => point.fieldCode === sameField);
      assert.equal(overlapPoints.length,3);
      assert.equal(fileB.report.duplicateSamples,1);
      const sharedPoint = historianReader.readProcessWindow({ start:'2026-10-15T00:10:00', end:'2026-10-15T00:10:00', pageSize:100 }).points
        .find(point => point.fieldCode === sameField);
      assert.deepEqual(sharedPoint.sources.map(source => source.receiptId).sort((a,b)=>a-b),
        [fileA.report.batchId,fileB.report.batchId].sort((a,b)=>a-b));
    });
    let duplicateRejected=false;
    try { await importer.importFile({filePath:fileA.filePath,layout:'long',processCode,operatorName:'I4 窗口操作员'}); }
    catch(error){duplicateRejected=error.name==='DuplicateImportError' && error.batchId===fileA.report.batchId;}
    check('I4_IDENTICAL_FILE_SHA_STILL_REJECTED',()=>assert.equal(duplicateRejected,true));
    function createReceipt(label, series) {
      const fileName = `i4-window-${label}.csv`;
      const fileSha = hash(`I4-window-${label}`);
      const times = series.flatMap(item => item.rows.map(row => row.sampledAt)).sort();
      const batchId = receiptService.writeImportReceipt({
        fileName, fileSha256: fileSha, rowCount: series.reduce((n, item) => n + item.rows.length, 0),
        timeFrom: times[0], timeTo: times[times.length - 1], status: 'imported', importedBy: 'I4 窗口操作员',
        processCode, sourceDeclaredBy: 'I4 窗口操作员', sourceDeclaredAt: new Date().toISOString(),
      }, db);
      const fields = [];
      const byTag = new Map();
      for (let i = 0; i < series.length; i++) {
        const item = series[i];
        raw.writeRawColumn(db, batchId, { tag: item.tag, columnIndex: i + 1 }, item.rows);
        byTag.set(item.tag, { field_code: item.field, scale: 1, offset: 0 });
        fields.push({ fieldCode: item.field, tag: item.tag, firstTimestamp: item.rows[0].sampledAt });
      }
      const lineage = receiptService.recordAggregateFileLineage({
        batchId, fileName, fileSha256: fileSha, sourceSystem: 'DCS_FILE_EXPORT',
        declaredBy: 'I4 窗口操作员', declaredAt: new Date().toISOString(), qualityCode: 'GOOD', qualityGrade: 'B', fields,
      }, db);
      assert.equal(lineage.records, fields.length, `receipt ${label} aggregate lineage must be valid: ${JSON.stringify(lineage.skipped)}`);
      db.prepare(`INSERT INTO historian_receipt_bindings
        (batch_id,profile_id,profile_version,mapping_revision,reason,job_id,actor_name,created_at)
        VALUES (?,NULL,NULL,1,'IMPORT',NULL,?,?)`).run(batchId, 'I4 窗口操作员', new Date().toISOString());
      const binding = { byTag, ignored: new Set() };
      db.transaction(() => raw.deriveReceiptFields(db, batchId, binding, new Set(fields.map(field => field.fieldCode))))();
      return batchId;
    }

    const receiptA = createReceipt('A', [
      { tag: 'I4-A-F', field: sameField, rows: [{ sampledAt: t1, value: 100 }, { sampledAt: t2, value: 10 }] },
    ]);
    const receiptB = createReceipt('B', [
      { tag: 'I4-B-F', field: sameField, rows: [{ sampledAt: t1, value: 100 }, { sampledAt: t2, value: 20 }] },
      { tag: 'I4-B-G', field: secondField, rows: [{ sampledAt: t1, value: 200 }] },
    ]);
    const receiptC = createReceipt('C', [
      { tag: 'I4-C-F', field: sameField, rows: [{ sampledAt: t2, value: 30 }] },
    ]);
    historianReader = createHistorianReader(db, { processCode, purpose: 'display' });
    assert.ok(receiptA < receiptB, 'fixture has deterministic receipt order');
    assert.deepEqual(historianReader.readProcessWindow({ start:t1, end:t1, pageSize:100 }).points
      .find(point => point.fieldCode === sameField).sources.map(source => source.receiptId).sort((a,b)=>a-b), [receiptA, receiptB],
      'fixture equal-value reading must have both canonical sources');
    assert.equal(db.prepare(`SELECT COUNT(*) n FROM historian_observation_conflicts
      WHERE field_code=? AND sampled_at=? AND status='OPEN' AND existing_batch=? AND incoming_batch=?
        AND existing_value=10 AND incoming_value=20`).get(sameField, t2, receiptA, receiptB).n, 1,
      'fixture must contain the unresolved two-receipt disagreement');

    const context = require(path.join(root, 'dist/main/ipc-context'));
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    require(path.join(root, 'dist/main/ipc/task')).registerTaskHandlers(context.createIpcContext());
    ipcMain.handle = oldHandle;
    oldHandle = null;
    context.setCurrentUser({ id: actorId, username: 'i4-window-operator', display_name: 'I4 窗口操作员', role: 'operator' });
    const input = { batch_id: receiptA, process_code: processCode, mode: 'create',
      analysis_purpose: '核对跨回执同窗读数', window_mode: 'whole_file' };
    const taskCountBefore = db.prepare('SELECT COUNT(*) n FROM analysis_tasks').get().n;
    const missingPreview = await handlers.get('task:handoffImportedReceipt')({}, input);
    check('I4_HANDOFF_REQUIRES_SERVER_PREVIEW', () => {
      assert.equal(missingPreview.ok, false);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM analysis_tasks').get().n, taskCountBefore,
        'no task may be left behind without a current server preview');
    });
    const preview = await handlers.get('task:previewImportWindow')({}, { batch_id: receiptA, process_code: processCode, window_mode: 'whole_file' });
    assert.equal(preview.ok, true, `authorized preview must pass: ${JSON.stringify(preview)}`);
    if (preview.data?.prepared_sha256) input.expected_prepared_sha256 = preview.data.prepared_sha256;
    const stale = await handlers.get('task:handoffImportedReceipt')({}, {...input, expected_prepared_sha256:'0'.repeat(64)});
    check('I4_STALE_PREVIEW_ATOMIC_REJECTION', () => {
      assert.equal(stale.ok, false);
      assert.match(JSON.stringify(stale), /I4_PREVIEW_STALE|数据已变化/);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM analysis_tasks').get().n, taskCountBefore);
    });
    const submitted = await handlers.get('task:handoffImportedReceipt')({}, input);
    assert.equal(submitted.ok, true, `authorized existing handoff entry must pass: ${JSON.stringify(submitted)}`);
    const { task_id: taskId } = submitted.data;

    const taskFields = db.prepare(`SELECT field_code FROM task_process_metric_values WHERE task_id=?
      UNION SELECT field_code FROM task_raw_material_metric_values WHERE task_id=?
      UNION SELECT field_code FROM task_product_result_values WHERE task_id=?
      UNION SELECT result_code AS field_code FROM task_stage_result_values WHERE task_id=?`).all(taskId, taskId, taskId, taskId)
      .map(row => row.field_code);
    check('I4_WINDOW_HANDOFF_INCLUDES_SECOND_RECEIPT_ONLY_FIELD', () => {
      assert.ok(taskFields.includes(secondField), `entry receipt #${receiptA} handoff omitted in-scope field ${secondField} from receipt #${receiptB}`);
    });

    const snapshotRow = db.prepare('SELECT payload_json FROM task_file_evidence_snapshots WHERE task_id=?').get(taskId);
    assert.ok(snapshotRow, 'authorized handoff must publish a task file evidence snapshot');
    const payload = JSON.parse(snapshotRow.payload_json);
    check('I4_WINDOW_SNAPSHOT_FREEZES_SOURCES_AND_OPEN_CONFLICT', () => {
      assert.ok(Array.isArray(payload.source_receipts), 'snapshot v2 must expose source_receipts');
      assert.deepEqual(payload.source_receipts.map(row => row.receipt_id).sort((a, b) => a - b), [receiptA, receiptB, receiptC],
        'snapshot must freeze both in-scope receipts, including same-value backing source');
      assert.ok(Array.isArray(payload.conflicts), 'snapshot must expose conflict facts');
      assert.ok(payload.conflicts.some(row => row.field_code === sameField && row.sampled_at === t2 &&
        row.existing_receipt_id === receiptA && row.incoming_receipt_id === receiptB &&
        row.existing_value === 10 && row.incoming_value === 20), 'snapshot must freeze both values and receipt identities for the OPEN conflict');
      assert.match(payload.reading_set_sha256, /^[a-f0-9]{64}$/i, 'snapshot must bind the canonical read set');
      assert.equal(payload.source_receipts.find(row=>row.receipt_id===receiptC).role,'CONFLICT_ONLY');
      assert.equal(payload.source_receipts.find(row=>row.receipt_id===receiptC).reading_count,0,
        'a conflict-only receipt is evidence of disagreement and must never back the adopted value');
    });
    check('I4_FIELD_LINEAGE_USES_EVERY_ADOPTED_SOURCE', () => {
      const provenance = require(path.join(root,'dist/services/data-provenance-service'));
      const rootsFor = field => provenance.traceBack(payload.facts.find(fact=>fact.field_code===field).lineage_id,undefined,db).roots;
      assert.deepEqual([...new Set(rootsFor(sameField).map(row=>Number(row.importBatchId)))].sort((a,b)=>a-b),[receiptA,receiptB]);
      assert.deepEqual([...new Set(rootsFor(secondField).map(row=>Number(row.importBatchId)))],[receiptB],
        'the entry receipt must not be invented as a source for a field supplied only by another receipt');
    });
    check('I4_FROZEN_CONFLICT_SUMMARY', () => {
      const summary = require(path.join(root,'dist/services/task-file-evidence-snapshot-service')).taskFileConflictSummary(db,taskId);
      assert.equal(summary.count,1);
      assert.equal(summary.details[0].existing_file_name,'i4-window-A.csv');
      assert.equal(summary.details[0].incoming_file_name,'i4-window-B.csv');
    });
    check('I4_SNAPSHOT_REJECTS_FORGED_PROOF_AND_ROLLS_BACK', () => {
      const prepare = require(path.join(root,'dist/services/task-import-field-window')).prepareTaskImportFieldWindow;
      const publish = require(path.join(root,'dist/services/task-file-evidence-snapshot-service')).publishTaskFileEvidenceSnapshot;
      const prepared = prepare(db,{receiptId:receiptA,processCode,mode:'whole_file',actorUserId:actorId});
      const originalTask = db.prepare('SELECT task_name FROM analysis_tasks WHERE id=?').get(taskId);
      const snapshotCount = db.prepare('SELECT COUNT(*) n FROM task_file_evidence_snapshots').get().n;
      for (const corrupt of [
        proof=>{proof.source_receipts[0].receipt_id=999999;},
        proof=>{proof.source_receipts[0].receipt_sha256='0'.repeat(64);},
        proof=>{proof.source_receipts[0].process_code='another_process';},
        proof=>{proof.selection.start=t2;},
      ]) {
        const forged=JSON.parse(JSON.stringify(prepared));corrupt(forged);
        assert.throws(()=>db.transaction(()=>{
          db.prepare('UPDATE analysis_tasks SET task_name=? WHERE id=?').run('must rollback',taskId);
          publish(db,{task_id:taskId,process_code:processCode,source_kind:'HISTORIAN_FILE_WINDOW',import_batch_id:receiptA,
            source_file_name:payload.source.file_name,source_file_sha256:payload.source.file_sha256,evidence_window:payload.evidence_window,
            facts:payload.facts,field_window:forged,actor_user_id:actorId,actor_name:'I4 窗口操作员',declared_at:new Date().toISOString()});
        })(),error=>error.errorCode==='I4_PREPARED_PROOF_INVALID');
        assert.deepEqual(db.prepare('SELECT task_name FROM analysis_tasks WHERE id=?').get(taskId),originalTask);
        assert.equal(db.prepare('SELECT COUNT(*) n FROM task_file_evidence_snapshots').get().n,snapshotCount);
      }
    });
    const snapshotBefore = db.prepare('SELECT payload_json,snapshot_sha256 FROM task_file_evidence_snapshots WHERE task_id=?').get(taskId);
    db.prepare(`INSERT INTO historian_receipt_bindings (batch_id,profile_id,profile_version,mapping_revision,reason,job_id,actor_name,created_at)
      VALUES (?,NULL,NULL,2,'IMPORT',NULL,?,?)`).run(receiptB,'I4 更正操作者',new Date().toISOString());
    const changed = await handlers.get('task:handoffImportedReceipt')({}, {...input,analysis_purpose:'更正后核对'});
    check('I4_SECOND_SOURCE_BINDING_INVALIDATES_PREVIEW', () => {
      assert.equal(changed.ok,false,'a change in any supporting receipt invalidates the original preview');
      assert.deepEqual(db.prepare('SELECT payload_json,snapshot_sha256 FROM task_file_evidence_snapshots WHERE task_id=?').get(taskId),snapshotBefore,
        'a failed reimport must never rewrite an existing frozen snapshot');
    });
    check('I4_SECOND_SOURCE_AFFECTED_TASK_DISCOVERY', () => {
      const affected=require(path.join(root,'dist/services/source-mapping-affected-tasks'));
      assert.ok(affected.readAffectedTasks(db,[receiptB]).some(row=>Number(row.id??row.task_id)===taskId),
        'mapping corrections on a non-entry supporting receipt must discover the consuming task');
    });
    console.log(`I4_WINDOW_FIXTURE receipt_ids=${receiptA},${receiptB} preview=${preview.ok} task=${taskId}`);
    context.setCurrentUser(null);
  } catch (error) {
    failed++;
    console.error(`FAIL I4_WINDOW_FIXTURE_SETUP_OR_HANDOFF: ${error.stack || error}`);
  } finally {
    try { if (oldHandle) ipcMain.handle = oldHandle; } catch { failed++; }
    try { require(path.join(root,'dist/services/ml-engine-orchestrator')).mlEngineOrchestrator.stop(); } catch { /* may not have loaded */ }
    await new Promise(resolve=>setImmediate(resolve));
    await new Promise(resolve=>setImmediate(resolve));
    try { require(path.join(root, 'dist/main/database')).closeDatabase(); } catch { /* database may not have initialized */ }
    // Electron keeps Chromium files open until process exit. The parent runner removes this directory afterwards.
    try { if (!process.env.I4_GATE_RUN_DIR) fs.rmSync(runDir, { recursive: true, force: true, maxRetries:5, retryDelay:100 }); }
    catch (error) { failed++; console.error(`FAIL I4_WINDOW_SCRATCH_CLEANUP: ${error.stack || error}`); }
  }
  console.log(`[V69-I4-WINDOW-HANDOFF] ${passed} passed / ${failed} failed`);
  app.exit(failed ? 1 : 0);
}).catch(error => { console.error(error.stack || error); app.exit(1); });
