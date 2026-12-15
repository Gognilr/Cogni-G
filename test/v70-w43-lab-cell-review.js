'use strict';
// ELECTRON_RUN_AS_NODE=1 <electron> test/v70-w43-lab-cell-review.js
// 只替代 Electron 外壳。全新临时 SQLite、真实会话/实体授权、写服务和审计。
// 使用构造的原始文件回执和已登记的预测样本，不训练、不注册、不激活模型。
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict'), Module = require('node:module');
const { createHash, randomUUID } = require('node:crypto');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-cell-review-'));
const previous = Module._load, channels = new Map();
const shell = { app: { getPath: () => dir, getAppPath: () => path.resolve(__dirname, '..'), isPackaged: false },
  ipcMain: { handle: (name, fn) => channels.set(name, fn) } };
Module._load = function (name, ...args) { return name === 'electron' ? shell : previous.call(this, name, ...args); };
const sha = v => createHash('sha256').update(v).digest('hex');
let database, passed = 0;
const pass = text => console.log('PASS', ++passed, text);
try {
  database = require('../dist/main/database');
  const db = database.initDatabase(path.join(dir, 'synthetic.db'));
  const version = db.pragma('user_version', { simple: true });
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const run = (sql, ...args) => Number(db.prepare(sql).run(...args).lastInsertRowid);
  const count = table => one('SELECT count(*) AS n FROM ' + table).n;
  const schema = require('../dist/main/migrations/lab-cell-reviews');
  const grants = require('../dist/main/migrations/lab-verifier-grants');
  assert.equal(version, 131);
  grants.verifyLabVerifierGrants(db);
  schema.verifyLabCellReviews(db);
  const snapshot = require('../dist/main/migrations/lab-receipt-snapshots');
  snapshot.verifyLabReceiptSnapshots(db);
  db.exec(snapshot.LAB_RECEIPT_SNAPSHOTS_REVERSE_SQL);
  if (one("SELECT 1 FROM sqlite_master WHERE name='lab_cell_reviews'")) schema.downLabCellReviews(db);
  db.exec('CREATE INDEX idx_lab_cell_task ON users(username)');
  assert.throws(() => schema.upLabCellReviews(db));
  assert(!one("SELECT 1 FROM sqlite_master WHERE name='lab_cell_review_sources'"));
  db.exec('DROP INDEX idx_lab_cell_task');
  schema.upLabCellReviews(db); schema.verifyLabCellReviews(db);
  db.exec('DROP TRIGGER trg_lab_review_no_revival');
  assert.throws(() => schema.verifyLabCellReviews(db));
  schema.downLabCellReviews(db); schema.upLabCellReviews(db);
  snapshot.upLabReceiptSnapshots(db);
  assert.equal(count('lab_cell_review_sources'), 0);
  assert.equal(db.pragma('user_version', { simple: true }), version);
  pass('升级中途冲突回滚、同名结构校验、逆向及重装，旧记录零补证');
  const context = require('../dist/main/ipc-context');
  const pc = 'Lab_A', batch = 'ab-2', batchNo = 'batch-02', field = 'lab_synthetic_x', unit = 'kg';
  const now = new Date().toISOString();
  const mkUser = (name, role = 'operator') => run(`INSERT INTO users (username,display_name,password_hash,role)
    VALUES (?,'同名','fixture',?)`, name, role);
  const issuer = mkUser('issuer', 'admin'), verifier = mkUser('verifier', 'admin');
  const source = mkUser('source'), writer = mkUser('writer'), other = mkUser('other', 'admin');
  const login = id => context.setCurrentUser(one('SELECT id,username,display_name,role FROM users WHERE id=?', id));
  run('INSERT INTO process_defs(process_code,process_name,created_at) VALUES(?,?,?)', pc, pc, now);
  const grant = userId => {
    const id = randomUUID();
    run(`INSERT INTO lab_verifier_grants(grant_id,user_id,process_code,process_created_at,granted_by,granted_at)
      VALUES(?,?,?,?,?,?)`, id, userId, pc, now, issuer, now);
    return id;
  };
  run('INSERT INTO field_dictionary(field_code,field_name,unit,process_code) VALUES (?,?,?,?)', field, '测试值', unit, pc);
  run(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,created_by_user_id,created_at,updated_at,data_origin)
    VALUES (?,?,'process',?,'confirmed',?,?,?,'IMPORTED')`, batch, pc, batchNo, source, now, now);
  const runId = run(`INSERT INTO model_training_runs(process_code,source_type,training_run_id,dataset_snapshot_json,
    dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_name)
    VALUES (?,'IMPORTED_MODEL','fixture','{}',?,'{}','{}','{}','validated','fixture')`, pc, sha('fixture'));
  const model = run(`INSERT INTO ml_model_registry(model_version,process_code,training_run_evidence_id,training_run_id,dataset_sha256,
    evidence_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_name)
    VALUES ('synthetic-only',?,?,'fixture',?,?,'{}','{}','{}','candidate','fixture')`, pc, runId, sha('fixture'), sha('evidence'));
  const window = { start: '2024-05-01T10:00:00', end: '2024-05-01T11:00:00' };
  const task = () => run(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_status,creator_name,creator_user_id,
    target_summary,production_batch_id,process_code,data_origin,evidence_window_start,evidence_window_end,evidence_window_source)
    VALUES (?,'合成任务','current_optimization','draft','同名',?,'测试',?,?,'IMPORTED',?,?,'file_import_range')`,
    randomUUID(), source, batch, pc, window.start, window.end);
  const predict = (taskId, time = '2024-05-01T01:00:00.000Z') => {
    const id = randomUUID();
    run(`INSERT INTO prediction_observations(id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,created_at,purpose,data_origin)
      VALUES (?,?,?,?,?,1,?,'SHADOW','IMPORTED')`, id, model, taskId, batch, field, time);
    return id;
  };
  const { writeImportReceipt } = require('../dist/services/import-receipt-service');
  const { ingestObservations } = require('../dist/services/observation-ingestion-service');
  const { recordOrigin } = require('../dist/services/data-provenance-service');
  const { historianReadingKey } = require('../dist/services/historian-reading-identity');
  const { resolveLabEvidenceInstant } = require('../dist/services/lab-evidence-instant');
  const { writeLabValuesToTask, selectLabValues } = require('../dist/services/lims-lab-handoff');
  // This test-only adapter exercises the old cell services. It is never registered in the product.
  const { z } = require('zod');
  const { ipcMain } = shell;
  const { parseIpcInput } = require('../dist/main/ipc-policy');
  const { ipcErr, ipcOk } = require('../dist/main/ipc-result');
  const { listLabCellReviews, verifyLabCellReview } = require('../dist/services/lab-cell-review-service');
  const taskSchema = z.object({ taskId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict();
  const verifySchema = taskSchema.extend({ ticket: z.string().regex(/^[0-9a-f]{64}$/) });

  /** 仅当前任务。不给渲染层可枚举的血缘/模型/观测 ID，不收身份、回执、时点或实际值。 */
  function registerLabCellReviewHandlers(ctx) {
    ipcMain.handle('labCellReview:list', (_event, raw) => {
      const input = parseIpcInput(taskSchema, raw);
      if (!input.ok) return input.result;
      try {
        ctx.requireAuth();
        ctx.assertEntityAccess('task', input.data.taskId, 'read');
        return ipcOk(listLabCellReviews(input.data.taskId));
      } catch {
        return ipcErr('ENTITY_ACCESS_DENIED', '该任务当前不可核验');
      }
    });
    ipcMain.handle('labCellReview:verify', (_event, raw) => {
      const input = parseIpcInput(verifySchema, raw);
      if (!input.ok) return input.result;
      try {
        ctx.requireAuth();
        ctx.assertEntityAccess('task', input.data.taskId, 'read');
        return ipcOk(verifyLabCellReview(input.data.taskId, input.data.ticket));
      } catch {
        return ipcErr('STATE_CONFLICT', '未能核验，请刷新任务并确认权限和原始记录');
      }
    });
  }
  registerLabCellReviewHandlers(context.createIpcContext());
  const invoke = (name, payload) => channels.get('labCellReview:' + name)({}, payload);
  let minute = 10;
  function receipt({ missing = false, proof = {}, lot = batchNo } = {}) {
    const sample = '2024-05-01T10:' + minute++ + ':00';
    const readingKey = historianReadingKey(field, sample);
    const fileName = 'private-sample.xlsx', fileSha256 = sha(sample);
    const id = writeImportReceipt({ fileName, fileSha256, rowCount: 1, timeFrom: sample, timeTo: sample,
      status: 'imported', importedBy: '同名', processCode: pc, sourceDeclaredBy: '同名', sourceDeclaredAt: now }, db);
    run("INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at) VALUES(?,NULL,'IMPORT',?)", id, now);
    assert.equal(ingestObservations(db, id, [{ fieldCode: field, sampledAt: sample, value: 0 }]).created, 1);
    const { ok, ...time } = resolveLabEvidenceInstant(sample, 'Asia/Shanghai');
    assert(ok);
    const meta = { sampledAt: sample, sourceRow: 2, unit, batchNo: lot, value: 0, sampleNo: 's1' };
    if (!missing) meta.labEvidenceV1 = { ...time, sourceUserId: source, processCode: pc, importBatchId: id,
      fileSha256, sourceRow: 2, fieldCode: field, readingKey, wallSampledAt: sample, ...proof };
    const lineage = recordOrigin({ dataClass: 'LAB_RESULT', entityType: 'historian_field_reading', entityId: readingKey,
      fieldCode: field, valueKind: 'OBSERVED', acquisitionSource: 'FILE', verificationStatus: 'UNVERIFIED', qualityGrade: 'B',
      sourceSystem: 'LIMS_FILE_EXPORT', sourceRecordId: 's1', sourceFileSha256: fileSha256, sourceLocator: fileName + '#2',
      importBatchId: id, sourceDeclaredBy: '同名', sourceDeclaredAt: now, timestamp: sample, value: 0,
      originalValue: meta, unit }, db);
    return { info: { batch_id: id, file_name: fileName, file_sha256: fileSha256 }, upstreamId: lineage.id, readingKey, sample };
  }
  function capture(opts) {
    const taskId = task(), observationId = predict(taskId, opts?.predictionTime);
    const { info, upstreamId } = receipt(opts);
    const selection = selectLabValues(db, info.batch_id, pc, window);
    assert.equal(selection.picks.length, 1);
    db.transaction(() => {
      const result = writeLabValuesToTask(db, { taskId, processCode: pc, receipt: info, selection, actor: { user_id: writer, name: '同名' } });
      assert.deepEqual(result.ledger.filled, [field]);
      run(`INSERT INTO task_import_handoff_links(id,idempotency_key,batch_id,task_id,mode,source_kind,process_code,analysis_purpose,
        request_sha256,actor_user_id,actor_name,created_at) VALUES (?,?,?,?,'attach','HISTORIAN_TIMESERIES',?,'fixture',?,?,?,?)`,
        randomUUID(), randomUUID(), info.batch_id, taskId, pc, sha('request'), writer, '同名', now);
    })();
    return { taskId, observationId, upstreamId, receiptId: info.batch_id };
  }
  const list = taskId => invoke('list', { taskId }).data;
  const verify = (taskId, ticket) => invoke('verify', { taskId, ticket });
  login(verifier);
  const first = capture(), tid = first.taskId;
  assert.deepEqual(list(tid), [], '管理员未授权');
  let grantId = grant(verifier); grant(other); grant(source); grant(writer);
  const eligible = list(tid);
  assert.equal(eligible.length, 1);
  const item = eligible[0];
  assert.deepEqual(Object.keys(item).sort(), ['fieldCode','observedAt','source','ticket','unit','value']);
  assert.equal(item.value, 0); assert.equal(item.unit, unit); assert.equal(item.observedAt, '2024-05-01T02:10:00.000Z');
  assert.match(item.ticket, /^[0-9a-f]{64}$/);
  assert.equal(invoke('verify', { taskId: tid, ticket: item.ticket, verifier: other }).ok, false);
  assert.equal(invoke('list', { taskId: tid, processCode: pc }).ok, false);
  assert.equal(verify(task(), item.ticket).ok, false);
  login(source); assert.equal(verify(tid, item.ticket).ok, false);
  login(writer); assert.equal(verify(tid, item.ticket).ok, false);
  login(other); assert.equal(verify(tid, item.ticket).ok, false);
  login(verifier);
  assert.equal(verify(tid, item.ticket).ok, false, '重新登录后旧票失效');
  run('UPDATE lab_verifier_grants SET revoked_by=?,revoked_at=? WHERE grant_id=?', issuer, now, grantId);
  assert.equal(verify(tid, item.ticket).ok, false);
  grantId = grant(verifier);
  assert.equal(verify(tid, item.ticket).ok, false);
  pass('真实同名不同数字身份、无权管理员、自核、换人、伪造参数、错任务、撤权再授旧票拒绝');
  const ticket = list(tid)[0].ticket;
  const fault = () => db.exec(`CREATE TEMP TRIGGER fail_review BEFORE INSERT ON audit_logs
    WHEN NEW.action_code='LAB_CELL_REVIEW_VERIFIED' BEGIN SELECT RAISE(ABORT,'fault'); END`);
  fault();
  assert.equal(verify(tid, ticket).ok, false); assert.equal(count('lab_cell_reviews'), 0);
  db.exec('DROP TRIGGER temp.fail_review');
  assert.deepEqual(verify(tid, ticket).data, { verified: true });
  assert.equal(count('lab_cell_reviews'), 1);
  assert.equal(verify(tid, ticket).ok, false);
  const review = one('SELECT * FROM lab_cell_reviews');
  assert.equal(review.observation_id, first.observationId); assert.equal(review.grant_id, grantId);
  assert.equal(review.verifier_user_id, verifier);
  assert.equal(one('SELECT verification_status AS s FROM data_lineage_records WHERE id=?', review.lineage_id).s, 'UNVERIFIED');
  assert.equal(one("SELECT count(*) AS n FROM audit_logs WHERE action_code='LAB_CELL_REVIEW_VERIFIED' AND entry_hash IS NOT NULL").n, 1);
  pass('真实原写服务、同格零值、独立证书、审计失败同回滚、重复拒绝、资格未动');
  for (const options of [{ missing: true }, { proof: { sourceUserId: '1' } }, { proof: { offsetMinutes: 540 } },
    { proof: { fileSha256: sha('other') } }, { lot: 'other' }, { predictionTime: '2024-05-01T11:00:00+08:00' }]) {
    assert.deepEqual(list(capture(options).taskId), []);
  }
  pass('旧证、文本身份、时区矛盾、文件错配、批号错配、预测在采样后均不可核');
  for (const edit of [
    x => run('UPDATE task_product_result_values SET actual_value_number=1 WHERE task_id=?', x.taskId),
    x => run("UPDATE task_product_result_values SET unit='g' WHERE task_id=?", x.taskId),
    x => run('UPDATE data_lineage_records SET version=version+1 WHERE id=?', x.upstreamId),
    x => run("UPDATE historian_import_batches SET file_sha256=? WHERE batch_id=?", sha('changed'), x.receiptId),
    x => run("UPDATE prediction_observations SET actual_value=1 WHERE id=?", x.observationId),
    x => run("UPDATE analysis_tasks SET task_status='decision_finalized' WHERE id=?", x.taskId),
    x => run("UPDATE ml_model_registry SET status='approved' WHERE id=?", model),
  ]) {
    const current = capture(), oldTicket = list(current.taskId)[0].ticket;
    edit(current); assert.equal(verify(current.taskId, oldTicket).ok, false);
    if (one('SELECT status FROM ml_model_registry WHERE id=?', model).status !== 'candidate') {
      run("UPDATE ml_model_registry SET status='candidate' WHERE id=?", model);
    }
  }
  const changed = capture(), oldTicket = list(changed.taskId)[0].ticket;
  for (const val of [7,0]) run('UPDATE task_product_result_values SET actual_value_number=? WHERE task_id=?', val, changed.taskId);
  assert.equal(verify(changed.taskId, oldTicket).ok, false); assert.deepEqual(list(changed.taskId), []);
  assert.throws(() => run('UPDATE lab_cell_review_sources SET invalidated=0 WHERE task_id=?', changed.taskId));
  pass('原格、单位、血缘版本、回执、观测、决策、上岗门及 ABA 不复活');
  // 普通化验只留真实主进程申报身份。旧归一化与回执本身不足以证明可信批次/原时点。
  const direct = task(), filePath = path.join(dir, 'fixture.xlsx');
  fs.writeFileSync(filePath, 'isolated sample');
  run('INSERT INTO task_product_result_values (task_id,field_code,field_name,unit) VALUES (?,?,?,?)', direct,field,field,unit);
  require('../dist/services/lab-report-service').labReportService.writeToTask(direct,
    [{ field_code: field, value: 0, cell: 'A1' }], '2024-05-01T10:10:00',
    { sourceSystem:'lab_report', sourceRecord:'fixture', sourceTimezone:'Asia/Shanghai', qualityCode:'good', unitsConfirmed:true },
    '同名', { filePath, actorUserId: writer });
  assert.deepEqual(one('SELECT source_user_id,invalidated FROM lab_cell_review_sources WHERE task_id=?', direct),
    { source_user_id: writer, invalidated:1 });
  assert.deepEqual(list(direct), []);
  pass('普通化验保留数字出处，旧时间证据不补升');

  // 专用通道在此只隔离原回执解析器。严窗口/原文件审核/映射/令牌由真实解析器联合测试证明。
  const resolver = require('../dist/services/lab-receipt-verification-service');
  const originalResolve = resolver.resolveRegisteredLabReceipt;
  const { recordDedicatedLabCellReview: record } = require('../dist/services/lab-cell-review-service');
  const chosen = task(), selected = receipt(), oid = predict(chosen);
  const ref = { taskId:chosen, observationId:oid, receiptId:selected.info.batch_id, fieldCode:field,
    readingKey:selected.readingKey, upstreamId:selected.upstreamId };
  const fact = { ...ref, batchId:batch, processCode:pc, batchNo, sourceUserId:source, sourceRow:2, unit, value:0,
    observedAt:resolveLabEvidenceInstant(selected.sample,'Asia/Shanghai').observedAt, userId:verifier, grantId };
  const lookup = () => one('SELECT * FROM prediction_observations WHERE id=?', oid);
  const initial = lookup();
  // 该夹具只替代解析器返回的登记事实；真实映射、时区与时窗走 lab-receipt-proof.js 联验。
  fact.alignment = {
    format:2, window:{source:'file_import_range',status:'batch_confirmed',...window,steadyId:1,linkId:'steady-link:1',
      origin:'IMPORTED',effectiveStartWallSecond:Date.UTC(2024,4,1,10)/1000,effectiveEndWallSecond:Date.UTC(2024,4,1,11)/1000},
    time:{raw:selected.sample,zone:'Asia/Shanghai',basis:'DECLARED_ZONE',offsetMinutes:480,utc:fact.observedAt,
      wall:selected.sample,wallOffsetSeconds:28800},
    lag:{basis:'FIELD_DICTIONARY',lo:0,hi:0,rules:[],metadataVersion:1},
    mapping:{profileId:'fixture',profileVersion:1,revision:1,plan:sha('plan'),snapshot:sha('snapshot'),binding:1},
    prediction:{id:oid,createdAt:initial.created_at,purpose:initial.purpose,modelId:model,
      modelVersion:'synthetic-only',modelEvidence:sha('evidence')},
    lineageVersion:one('SELECT version FROM data_lineage_records WHERE id=?',selected.upstreamId).version,
    inputHash:sha('fixture-inputs'),
  };
  const taskBefore = one('SELECT * FROM analysis_tasks WHERE id=?', chosen);
  const initialCerts = count('lab_cell_reviews'), initialSources = count('lab_cell_review_sources');
  const write = (p = ref) => db.transaction(() => record(db, p)).immediate();
  assert.throws(() => record(db, ref));
  for (const bad of [{ upstreamId:randomUUID() }, { observationId:randomUUID() }, { processCode:'other' },
    { sourceUserId:verifier }, { batchId:'other' }, { value:7 }, { unit:'g' }, { sourceRow:3 },
    { grantId:randomUUID() }, { observedAt:'2024-05-01T00:00:00.000Z' }]) {
    resolver.resolveRegisteredLabReceipt = () => ({ ...fact, ...bad });
    assert.throws(() => write());
  }
  resolver.resolveRegisteredLabReceipt = () => { throw Error('window closed'); };
  assert.throws(() => write());
  resolver.resolveRegisteredLabReceipt = () => fact;
  fault();
  db.transaction(() => { assert.throws(() => record(db, ref)); })();
  db.exec('DROP TRIGGER temp.fail_review');
  assert.equal(count('lab_cell_reviews'), initialCerts);
  assert.equal(count('lab_cell_review_sources'), initialSources);
  assert.equal(count('lab_measured_cells'), 0);
  assert.deepEqual(lookup(), initial);
  assert.deepEqual(write(), { verified:true });
  assert.deepEqual(lookup(), initial);
  assert.deepEqual(one('SELECT * FROM analysis_tasks WHERE id=?', chosen), taskBefore);
  assert.equal(one('SELECT count(*) n FROM task_product_result_values WHERE task_id=?', chosen).n, 0);
  assert.equal(count('lab_cell_reviews'), initialCerts + 1);
  assert.equal(count('lab_measured_cells'), 1);
  const saved = one('SELECT * FROM lab_measured_cells WHERE observation_id=?', oid);
  assert.equal(saved.source_user_id, source); assert.equal(saved.recorded_by_user_id, verifier);
  assert.equal(saved.actual_value, 0); assert.equal(saved.upstream_id, selected.upstreamId);
  assert.throws(() => write());
  const also = task(), second = { ...ref, taskId:also, observationId:predict(also) };
  resolver.resolveRegisteredLabReceipt = () => ({ ...fact, ...second });
  assert.throws(() => write(second));
  assert.equal(count('lab_measured_cells'), 1);
  assert.equal(count('lab_cell_reviews'), initialCerts + 1);
  assert.throws(() => run('UPDATE lab_measured_cells SET actual_value=1 WHERE id=?', saved.id));
  resolver.resolveRegisteredLabReceipt = originalResolve;
  pass('专用写事务（解析器隔离）错配拒绝、同回执行不可跨任务重用、原申报者与核验人分离、审计故障全回滚、原输入和观测不变');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  console.log('PASS total', passed, 'baseline', version, 'Electron', process.versions.electron);
} finally {
  database?.closeDatabase();
  Module._load = previous;
  fs.rmSync(dir, { recursive: true, force: true });
}
