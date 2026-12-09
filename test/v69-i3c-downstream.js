'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { app } = require('electron');
const i3cG8Mutation = process.env.I3C_G8_REPOSITORY_MUTATION;
if (i3cG8Mutation) {
  const Module = require('module');
  const loadJavaScript = Module._extensions['.js'];
  const targets = {
    grouping_still_excludes_fresh_data: ['import-data-group-service.js', "purpose: 'receipt'", "purpose: 'grouping'"],
    training_reader_does_not_restore_fresh_window: ['historian-field-read-compact-adapter.js', "fresh.status='confirmed'", "fresh.status='__mutated_no_fresh_window__'"],
  };
  const mutation = targets[i3cG8Mutation];
  assert.ok(mutation, `I3C_G8_UNKNOWN_REPOSITORY_MUTATION:${i3cG8Mutation}`);
  Module._extensions['.js'] = (loaded, filename) => {
    if (path.basename(filename) !== mutation[0]) return loadJavaScript(loaded, filename);
    const source = fs.readFileSync(filename, 'utf8');
    const count = source.split(mutation[1]).length - 1;
    assert.strictEqual(count, 1, `I3C_G8_MUTATION_ANCHOR_COUNT:${i3cG8Mutation}:${count}`);
    loaded._compile(source.replace(mutation[1], mutation[2]), filename);
    console.log(`IN_MEMORY_MUTATION ${i3cG8Mutation} ${mutation[0]}`);
  };
}
const root = path.resolve(__dirname, '..');
const scratch = 'E:/CogniG-scratch'; fs.mkdirSync(scratch, { recursive: true });
const dir = fs.mkdtempSync(path.join(scratch, 'v69-i3c-'));
app.setPath('userData', path.join(dir, 'userData'));
app.whenReady().then(async () => {
  let passed = 0, failed = 0, exitCode = 1;
  const test = async (name, fn) => { try { await fn(); passed++; console.log('PASS ' + name); } catch (error) { failed++; console.error('FAIL ' + name, error); } };
  const database = require('../dist/main/database');
  try {
    const db = database.initDatabase(path.join(dir, 'i3c.db'));
    const packSvc = require('../dist/services/industry-pack-service');
    const pack = packSvc.parsePackFile(fs.readFileSync(path.join(root, 'resources/industry-packs/fcc.cgpack'), 'utf8'));
    packSvc.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const uid = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('i3c','更正复核','x','admin')").run().lastInsertRowid);
    const actor = { userId: uid, operatorName: '更正复核' }, sink = { write() {} };
    const { MappingRevisionRepository } = require('../dist/repositories/mapping-revision-repository');
    const { SourceProfileService } = require('../dist/services/source-profile-service');
    const { MappingRevisionService } = require('../dist/services/mapping-revision-service');
    const { OperatorMappingConfirmationService } = require('../dist/services/operator-mapping-confirmation-service');
    const { AutomaticMappingDecisionService, computeAutomaticMappingHeaderFingerprint } = require('../dist/services/automatic-mapping-decision-service');
    const repo = new MappingRevisionRepository(db), profiles = new SourceProfileService(db, sink, repo), revisions = new MappingRevisionService(repo, sink);
    const headers = ['time', 'TI-1', 'PI-1'];
    const draft = profiles.saveDraft({ idempotency_key: 'i3c.profile', profile: {
      source_system_code: 'I3C_REPORT', source_system_name: '更正复核报表', plant_code: null, unit_code: null, process_code: 'fcc', file_name_regex: '^i3c.*\\.csv$',
      sheet_name: null, adapter_kind: 'csv', layout: 'wide', header_row: 1, unit_row: null, header_fingerprint_sha256: computeAutomaticMappingHeaderFingerprint(headers),
      default_timezone: 'Asia/Shanghai', quality_code_convention: {}, unit_convention: {}, applicable_scope: '专项夹具',
    } }, actor);
    const profile = profiles.publish({ idempotency_key: 'i3c.approve', profile_id: draft.profile_id, version: draft.version, expected_revision: draft.revision }, actor);
    const mappings = [['TI-1', 'fcc_feed_preheat_temp', '℃'], ['PI-1', 'fcc_stab_pressure', 'MPa']].map(([raw_tag, field_code, unit]) =>
      ({ raw_tag, field_code, scale_factor: 1, offset_value: 0, source_unit: unit, target_unit: unit, legacy_mapping_id: null, authority_rank: 1000, substitution_order: 0 }));
    const impact = revisions.previewRevisionImpact({ profile_id: profile.profile_id, profile_version: profile.version, expected_mapping_revision: 0, proposed_mappings: mappings });
    const revision = profiles.publishMappingRevision({ idempotency_key: 'i3c.mapping', profile_id: profile.profile_id, profile_version: profile.version, process_code: 'fcc', expected_mapping_revision: 0, mappings,
      governance: { change_summary: '复核初始对应', approval_reason: '为更正下游门建立真实正式映射', expected_impact_scope_sha256: impact.impact_scope_sha256 } }, actor);
    const decisions = new AutomaticMappingDecisionService(db);
    const plan = decisions.buildPlan({ file_name: 'i3c.csv', process_code: 'fcc', adapter_kind: 'csv', layout: 'wide', header_row: 1, headers,
      columns: mappings.map(m => ({ raw_tag: m.raw_tag, source_unit: m.source_unit, sample_values: [200] })) }, { operatorConfirmation: true });
    const receiptSvc = require('../dist/services/import-receipt-service');
    const batchId = receiptSvc.writeImportReceipt({ fileName: 'i3c.csv', fileSha256: 'a'.repeat(64), rowCount: 6, timeFrom: '2026-06-01T00:00:00', timeTo: '2026-06-01T05:00:00',
      status: 'imported', importedBy: actor.operatorName, processCode: 'fcc', sourceDeclaredBy: actor.operatorName, sourceDeclaredAt: new Date().toISOString(), dataOrigin: 'IMPORTED' }, db);
    db.prepare("UPDATE historian_import_batches SET data_origin='IMPORTED' WHERE batch_id=?").run(batchId);
    const raw = require('../dist/services/historian-raw-layer'), rebind = require('../dist/services/historian-rebind-service');
    for (const [index, mapping] of mappings.entries()) raw.writeRawColumn(db, batchId, { tag: mapping.raw_tag, columnIndex: index + 1 }, Array.from({ length: 6 }, (_, hour) => ({ sampledAt: `2026-06-01T0${hour}:00:00`, value: index ? 0.2 : 200 + hour })));
    db.prepare(`INSERT INTO historian_import_mapping_receipts(batch_id,idempotency_key,request_sha256,mapping_scope,profile_id,profile_version,mapping_revision,mapping_plan_json,mapping_plan_sha256,auto_apply_count,needs_confirmation_count,blocked_count,operator_name,frozen_at)
      VALUES(?,?,?,'SCOPED',?,?,?,?,?,2,0,0,?,?)`).run(batchId, 'i3c.receipt', '0'.repeat(64), profile.profile_id, profile.version, revision.mapping_revision, JSON.stringify(plan), '0'.repeat(64), actor.operatorName, new Date().toISOString());
    db.prepare("INSERT INTO historian_receipt_bindings(batch_id,profile_id,profile_version,mapping_revision,reason,created_at) VALUES(?,?,?,?,'IMPORT',?)").run(batchId, profile.profile_id, profile.version, revision.mapping_revision, new Date().toISOString());
    db.transaction(() => raw.deriveReceiptFields(db, batchId, raw.bindingFromFrozenPlan(plan)))();
    receiptSvc.recordAggregateFileLineage({ batchId, fileName: 'i3c.csv', fileSha256: 'a'.repeat(64), sourceSystem: 'DCS_FILE_EXPORT', declaredBy: actor.operatorName, declaredAt: new Date().toISOString(), qualityCode: 'GOOD', qualityGrade: 'B',
      fields: mappings.map(m => ({ fieldCode: m.field_code, tag: m.raw_tag, firstTimestamp: '2026-06-01T00:00:00' })) }, db);
    const handoff = require('../dist/services/task-import-handoff-service').taskImportHandoffService;
    const created = handoff.handoff({ batch_id: batchId, process_code: 'fcc', mode: 'create', analysis_purpose: '更正前分析', actor: { user_id: uid, name: actor.operatorName } });
    db.prepare("UPDATE analysis_tasks SET task_status='decision_finalized' WHERE id=?").run(created.task_id);
    const taskHash = () => crypto.createHash('sha256').update(JSON.stringify({
      snapshots: db.prepare('SELECT * FROM task_file_evidence_snapshots WHERE task_id=? ORDER BY id').all(created.task_id),
      values: db.prepare('SELECT * FROM task_process_metric_values WHERE task_id=? ORDER BY id').all(created.task_id),
    })).digest('hex');
    const beforeHash = taskHash();
    const modelRun = Number(db.prepare(`INSERT INTO model_training_runs(process_code,source_type,training_run_id,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,created_by_name)
      VALUES('fcc','LOCAL_TRAINING','i3c-existing-run',?,?,'{}','{}','{}',?)`).run(JSON.stringify({ facts: { import_receipt_ids: [batchId] } }), 'c'.repeat(64), actor.operatorName).lastInsertRowid);
    const modelId = Number(db.prepare(`INSERT INTO ml_model_registry(model_version,process_code,training_run_evidence_id,training_run_id,dataset_sha256,evidence_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_name)
      VALUES('i3c-existing-model','fcc',?,'i3c-existing-run',?,?,'{}','{}','{}','active',?)`).run(modelRun, 'c'.repeat(64), 'd'.repeat(64), actor.operatorName).lastInsertRowid);
    const modelBefore = JSON.stringify(db.prepare('SELECT * FROM ml_model_registry WHERE id=?').get(modelId));
    const windowStats = JSON.stringify({ fcc_feed_preheat_temp: { mean: 202.5, std: 1, n: 6, r_steady: true }, __meta: { method: require('../dist/services/steady-state-detector').STEADY_METHOD_ID, alignment_status: 'READY', missing_required_fields: [] } });
    const windowId = Number(db.prepare("INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,process_code,data_origin) VALUES(?,?,?,?,'confirmed','fcc','IMPORTED')")
      .run(batchId, '2026-06-01T00:00:00', '2026-06-01T05:00:00', windowStats).lastInsertRowid);
    const groupService = require('../dist/services/import-data-group-service');
    const oldWindow = db.prepare('SELECT * FROM steady_state_windows WHERE window_id=?').get(windowId);
    assert.ok(groupService.resolveImportDataGroup(db, oldWindow), '夹具旧确认窗在更正前必须可分组');
    const historian = require('../dist/services/historian-import-service').historianImportService;
    const labelField = 'fcc_prod_gasoline_ron', labelTime = '2026-06-01T03:00:00';
    const labelBatchId = receiptSvc.writeImportReceipt({ fileName: 'i3c-lab.csv', fileSha256: 'b'.repeat(64), rowCount: 1, timeFrom: labelTime, timeTo: labelTime, status: 'imported', importedBy: actor.operatorName, processCode: 'fcc', sourceDeclaredBy: actor.operatorName, sourceDeclaredAt: new Date().toISOString() }, db);
    db.prepare("UPDATE historian_import_batches SET data_origin='IMPORTED' WHERE batch_id=?").run(labelBatchId);
    require('../dist/services/observation-ingestion-service').ingestObservations(db, labelBatchId, [{ fieldCode: labelField, sampledAt: labelTime, value: 92 }]);
    raw.writeRawColumn(db, labelBatchId, { tag: 'RON', columnIndex: 2 }, [{ sampledAt: labelTime, value: 92 }]);
    const labelLineage = receiptSvc.recordAggregateFileLineage({ batchId: labelBatchId, fileName: 'i3c-lab.csv', fileSha256: 'b'.repeat(64),
      sourceSystem: 'LAB_FILE_EXPORT', declaredBy: actor.operatorName, declaredAt: new Date().toISOString(), qualityCode: 'GOOD', qualityGrade: 'B',
      fields: [{ fieldCode: labelField, tag: 'RON', firstTimestamp: labelTime }] }, db);
    assert.strictEqual(labelLineage.records, 1, '标签回执的RON原值必须有匹配字段与真实文件血缘');
    const crossTimeStart = '2026-06-02T00:00:00', crossTimeEnd = '2026-06-02T05:00:00', crossLabelTime = '2026-06-02T03:00:00';
    const crossBatchId = receiptSvc.writeImportReceipt({ fileName: 'i3c-cross-window.csv', fileSha256: 'e'.repeat(64), rowCount: 6,
      timeFrom: crossTimeStart, timeTo: crossTimeEnd, status: 'imported', importedBy: actor.operatorName, processCode: 'fcc',
      sourceDeclaredBy: actor.operatorName, sourceDeclaredAt: new Date().toISOString(), dataOrigin: 'IMPORTED' }, db);
    require('../dist/services/observation-ingestion-service').ingestObservations(db, crossBatchId, Array.from({ length: 6 }, (_, hour) => ({
      fieldCode: 'fcc_feed_preheat_temp', sampledAt: `2026-06-02T0${hour}:00:00`, value: 300 + hour,
    })));
    db.prepare(`INSERT INTO historian_import_mapping_receipts(batch_id,idempotency_key,request_sha256,mapping_scope,profile_id,profile_version,mapping_revision,mapping_plan_json,mapping_plan_sha256,auto_apply_count,needs_confirmation_count,blocked_count,operator_user_id,operator_name,frozen_at)
      VALUES(?,?,?,'SCOPED',?,?,?,?,?,2,0,0,?,?,?)`).run(crossBatchId, 'i3c.cross.receipt', 'e'.repeat(64), profile.profile_id, profile.version, revision.mapping_revision,
      JSON.stringify(plan), 'e'.repeat(64), uid, actor.operatorName, new Date().toISOString());
    db.prepare("INSERT INTO historian_receipt_bindings(batch_id,profile_id,profile_version,mapping_revision,reason,created_at) VALUES(?,?,?,?,'IMPORT',?)")
      .run(crossBatchId, profile.profile_id, profile.version, revision.mapping_revision, new Date().toISOString());
    const crossWindowStats = JSON.stringify({ fcc_feed_preheat_temp: { mean: 302.5, std: 1, n: 6, r_steady: true },
      __meta: { method: require('../dist/services/steady-state-detector').STEADY_METHOD_ID, alignment_status: 'READY', missing_required_fields: [] } });
    const crossWindowId = Number(db.prepare("INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,process_code,data_origin) VALUES(?,?,?,?,'confirmed','fcc','IMPORTED')")
      .run(crossBatchId, crossTimeStart, crossTimeEnd, crossWindowStats).lastInsertRowid);
    let crossWindow = db.prepare('SELECT * FROM steady_state_windows WHERE window_id=?').get(crossWindowId);
    const crossGroup = groupService.resolveImportDataGroup(db, crossWindow);
    assert.ok(crossGroup, '跨回执标签夹具的目标确认窗更正前必须可分组');
    const crossGroupedStats = JSON.parse(crossWindow.stats_json); crossGroupedStats.__import_data_group = crossGroup;
    crossWindow.stats_json = JSON.stringify(crossGroupedStats);
    db.prepare('UPDATE steady_state_windows SET stats_json=? WHERE window_id=?').run(crossWindow.stats_json, crossWindowId);
    raw.writeRawColumn(db, labelBatchId, { tag: 'TI-1', columnIndex: 1 }, [{ sampledAt: crossLabelTime, value: 300 }]);
    db.prepare(`INSERT INTO historian_import_mapping_receipts(batch_id,idempotency_key,request_sha256,mapping_scope,profile_id,profile_version,mapping_revision,mapping_plan_json,mapping_plan_sha256,auto_apply_count,needs_confirmation_count,blocked_count,operator_user_id,operator_name,frozen_at)
      VALUES(?,?,?,'SCOPED',?,?,?,?,?,2,0,0,?,?,?)`).run(labelBatchId, 'i3c.lab.receipt', 'f'.repeat(64), profile.profile_id, profile.version, revision.mapping_revision,
      JSON.stringify(plan), 'f'.repeat(64), uid, actor.operatorName, new Date().toISOString());
    db.prepare("INSERT INTO historian_receipt_bindings(batch_id,profile_id,profile_version,mapping_revision,reason,created_at) VALUES(?,?,?,?,'IMPORT',?)")
      .run(labelBatchId, profile.profile_id, profile.version, revision.mapping_revision, new Date().toISOString());
    require('../dist/services/observation-ingestion-service').ingestObservations(db, labelBatchId, [{ fieldCode: labelField, sampledAt: crossLabelTime, value: 95 }]);
    const groupedStats = JSON.parse(oldWindow.stats_json); groupedStats.__import_data_group = groupService.resolveImportDataGroup(db, oldWindow);
    oldWindow.stats_json = JSON.stringify(groupedStats);
    db.prepare('UPDATE steady_state_windows SET stats_json=? WHERE window_id=?').run(oldWindow.stats_json, windowId);
    const beforePairs = await historian.pairLabelsWithFeatures({ allowImportReceiptGroups: true, restrictLabelFields: [labelField] });
    assert.ok(beforePairs.paired.some(row => row.window_id === windowId), '夹具更正前必须确有可配对化验值：' + JSON.stringify(beforePairs));
    assert.ok(beforePairs.paired.some(row => row.window_id === crossWindowId), '跨回执标签目标窗更正前必须确有可配对值：' + JSON.stringify(beforePairs));
    const schemaHash = require('../dist/shared/ml/window-feature-schema').WINDOW_FEATURE_SCHEMA_CURRENT_HASH;
    db.prepare('INSERT INTO label_pairings(label_field_code,label_sampled_at,window_id,window_feature_schema_hash,data_origin) VALUES(?,?,?,?,?)').run(labelField, labelTime, windowId, schemaHash, 'IMPORTED');
    db.prepare('INSERT INTO label_pairings(label_field_code,label_sampled_at,window_id,window_feature_schema_hash,data_origin) VALUES(?,?,?,?,?)').run(labelField, crossLabelTime, crossWindowId, schemaHash, 'IMPORTED');
    const confirmation = new OperatorMappingConfirmationService(db, profiles, revisions);
    const trainingReader = require('../dist/services/authorized-historian-reader').createProcessHistorianReader(db, { processCode: 'fcc', purpose: 'training' });
    const trainingPointCount = () => {
      const page = trainingReader.readProcessWindow({ start: oldWindow.win_start, end: oldWindow.win_end, pageSize: 500 });
      assert.strictEqual(page.hasMore, false, '小型I3窗口训练读数应完整落在一个有界页');
      return page.points.length;
    };
    const trainingPointsBeforeCorrection = trainingPointCount();
    let trainingPointsWhileCorrected = -1;
    assert.ok(trainingPointsBeforeCorrection > 0, '更正前训练读口应看见当前时序事实');
    const choiceDecision = decisions.changeCandidates({ raw_tag: 'TI-1', source_unit: null, sample_values: [200] }, 'fcc');
    const index = choiceDecision.candidates.findIndex(c => c.field_code === 'fcc_riser_outlet_temp');
    const unit = choiceDecision.candidates[index].unit_options.find(u => /^(℃|c)$/i.test(u.unit_code)).unit_code;
    const changed = confirmation.changeColumnMapping({ batch_id: batchId, choice: { raw_tag: 'TI-1', candidate_index: index, source_unit: unit, unit_action: 'DIRECT' } }, (column, pc) => decisions.changeCandidates(column, pc), actor);
    await test('PENDING_REBIND_EXCLUDES_OLD_EVIDENCE', () => {
      const queued = rebind.getRebindJob(db, changed.rebind_job_id);
      assert.strictEqual(queued.status, 'QUEUED', '映射发布应先持久排队');
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_corrected_windows WHERE window_id=? AND job_id=?').get(windowId, changed.rebind_job_id).n, 1,
        '发布入队事务应立即标注旧确认窗');
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM task_binding_corrections WHERE task_id=? AND batch_id=? AND job_id=?').get(created.task_id, batchId, changed.rebind_job_id).n, 1,
        '发布入队事务应立即标注旧任务');
      assert.strictEqual(groupService.resolveImportDataGroup(db, oldWindow), null, 'QUEUED 状态旧窗不得作为导入数据组');
      const admission = require('../dist/services/training-admission-service').evaluateTrainingAdmission(db,
        { purpose: 'RESEARCH', entities: [{ entityType: 'steady_window', entityId: String(windowId) }] });
      assert.strictEqual(admission.allowed, false, 'QUEUED 状态旧窗不得进入研究训练');
      assert.strictEqual(taskHash(), beforeHash, '排除标注不能改旧任务值或证据快照');
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_corrected_windows WHERE window_id=? AND job_id=?').get(crossWindowId, changed.rebind_job_id).n, 1,
        '标签来源回执更正时应立即标注其配对到的另一回执旧窗');
      assert.strictEqual(groupService.resolveImportDataGroup(db, crossWindow), null, '跨回执标签关联的 QUEUED 窗不得作为导入数据组');
      trainingPointsWhileCorrected = trainingPointCount();
      assert.ok(trainingPointsWhileCorrected < trainingPointsBeforeCorrection, '旧窗覆盖的原回执训练点必须排除');
      const currentPoints = trainingReader.readProcessWindow({ start: oldWindow.win_start, end: oldWindow.win_end, pageSize: 500 }).points;
      assert.ok(currentPoints.length > 0 && currentPoints.every(point => point.sources.every(source => source.receiptId !== batchId)),
        '同窗保留的训练点只能由未被更正的回执支撑');
      console.log(`PASS TRAINING_READER_COUNT_BEFORE_AFTER_CORRECTION ${trainingPointsBeforeCorrection}->${trainingPointsWhileCorrected}`);
      const crossAdmission = require('../dist/services/training-admission-service').evaluateTrainingAdmission(db,
        { purpose: 'RESEARCH', entities: [{ entityType: 'steady_window', entityId: String(crossWindowId) }] });
      assert.strictEqual(crossAdmission.allowed, false, '跨回执标签关联的 QUEUED 窗不得进入研究训练');
    });
    await test('RUNNING_REBIND_STILL_EXCLUDES_OLD_EVIDENCE', () => {
      const runningJob = rebind.runRebindJob(db, changed.rebind_job_id, { maxReceipts: 0 });
      assert.strictEqual(runningJob.status, 'RUNNING', '作业进入 RUNNING');
      assert.strictEqual(groupService.resolveImportDataGroup(db, oldWindow), null, 'RUNNING 状态旧窗不得作为导入数据组');
      const admission = require('../dist/services/training-admission-service').evaluateTrainingAdmission(db,
        { purpose: 'RESEARCH', entities: [{ entityType: 'steady_window', entityId: String(windowId) }] });
      assert.strictEqual(admission.allowed, false, 'RUNNING 状态旧窗不得进入研究训练');
      assert.strictEqual(taskHash(), beforeHash, 'RUNNING 排除标注不能改旧任务证据');
    });
    await test('FAILED_REBIND_ROLLBACK_RETAINS_EXCLUSION', () => {
      const failureTrigger = `probe_fail_rebind_${changed.rebind_job_id.replace(/-/g, '')}`;
      db.exec(`CREATE TRIGGER ${failureTrigger} BEFORE INSERT ON historian_receipt_bindings
        WHEN NEW.job_id='${changed.rebind_job_id}' BEGIN SELECT RAISE(ABORT,'probe_rebind_failure_after_annotation'); END`);
      const failedRebind = rebind.runRebindJob(db, changed.rebind_job_id);
      db.exec(`DROP TRIGGER ${failureTrigger}`);
      assert.strictEqual(failedRebind.status, 'FAILED', '注入故障使回执重算事务失败');
      assert.strictEqual(groupService.resolveImportDataGroup(db, oldWindow), null, '重算失败回滚后旧窗仍须排除');
      assert.strictEqual(groupService.resolveImportDataGroup(db, crossWindow), null, '重算失败回滚后跨回执标签窗仍须排除');
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_corrected_windows WHERE window_id=? AND job_id=?').get(windowId, changed.rebind_job_id).n, 1,
        '失败事务不能回滚先于作业的更正标注');
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_corrected_windows WHERE window_id=? AND job_id=?').get(crossWindowId, changed.rebind_job_id).n, 1,
        '失败事务不能回滚先于作业的跨回执标签标注');
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM task_binding_corrections WHERE task_id=? AND batch_id=? AND job_id=?').get(created.task_id, batchId, changed.rebind_job_id).n, 1,
        '失败事务不能回滚先于作业的任务标注');
      assert.strictEqual(taskHash(), beforeHash, '重算失败及提前标注均不能改旧任务证据');
    });
    const retryJobId = rebind.enqueueRebindJob(db, { profileId: profile.profile_id, profileVersion: profile.version,
      fromRevision: revision.mapping_revision, toRevision: changed.mapping_revision, reason: 'CHANGE', actorName: actor.operatorName });
    assert.ok(retryJobId, '失败重算应可重新排队');
    assert.strictEqual(rebind.runRebindJob(db, retryJobId).status, 'DONE', '重新排队后应完成正式重算');
    await test('TASK_CORRECTIONS_MARKED', () => {
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM task_binding_corrections WHERE task_id=? AND batch_id=? AND job_id=?').get(created.task_id, batchId, changed.rebind_job_id).n, 1, '受影响已决策任务必须标注');
      const detail = require('../dist/services/binding-correction-service').rebindJobDetails(db, changed.rebind_job_id);
      assert.ok(detail.affected_tasks.some(row => row.id === created.task_id), '作业必须列出受影响任务');
      assert.ok(detail.affected_models.some(row => row.id === modelId), '作业必须列出使用过回执的模型');
      assert.strictEqual(JSON.stringify(db.prepare('SELECT * FROM ml_model_registry WHERE id=?').get(modelId)), modelBefore, '已训练模型保持原样');
    });
    await test('DECIDED_TASK_IMMUTABLE', () => assert.strictEqual(taskHash(), beforeHash, '更正不能改写已决策任务值或证据快照'));
    await test('CORRECTED_WINDOW_ADMISSION', () => {
      const admission = require('../dist/services/training-admission-service').evaluateTrainingAdmission(db, { purpose: 'RESEARCH', entities: [{ entityType: 'steady_window', entityId: String(windowId) }] });
      assert.strictEqual(admission.allowed, false, '已确认旧窗须从训练准入排除，研究用途也不能绕过');
    });
    await test('CORRECTED_GROUP_AND_PAIR_EXCLUDED', async () => {
      assert.strictEqual(groupService.resolveImportDataGroup(db, oldWindow), null, '旧确认窗不得继续用作导入数据分组');
      const after = await historian.pairLabelsWithFeatures({ allowImportReceiptGroups: true, restrictLabelFields: [labelField] });
      assert.strictEqual(after.already_paired, 0, '旧窗的配对不能继续冒充当前已配对');
      assert.ok(!after.paired.some(row => row.window_id === windowId), '旧窗不得继续参与标签配对');
    });
    await test('REANALYSIS_NEW_TASK_AND_IDEMPOTENCE', () => {
      const correction = db.prepare('SELECT id FROM task_binding_corrections WHERE task_id=? ORDER BY id DESC LIMIT 1').get(created.task_id);
      const svc = require('../dist/services/binding-correction-service');
      const waiting = rebind.enqueueRebindJob(db, { profileId: profile.profile_id, profileVersion: profile.version, fromRevision: revision.mapping_revision, toRevision: changed.mapping_revision, reason: 'CHANGE', actorName: actor.operatorName });
      assert.throws(() => svc.reanalyseBindingCorrection(db, correction.id, { user_id: uid, name: actor.operatorName }), /尚未更新完成/, '新作业未完成时不能用混合状态建任务');
      assert.strictEqual(rebind.runRebindJob(db, waiting).status, 'DONE');
      const result = svc.reanalyseBindingCorrection(db, correction.id, { user_id: uid, name: actor.operatorName });
      assert.notStrictEqual(result.task_id, created.task_id, '必须新建任务，不能回放原任务');
      assert.strictEqual(svc.reanalyseBindingCorrection(db, correction.id, { user_id: uid, name: actor.operatorName }).task_id, result.task_id, '重复点击必须幂等');
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM task_process_metric_values WHERE task_id=? AND field_code=?').get(result.task_id, 'fcc_feed_preheat_temp').n, 0);
      assert.strictEqual(db.prepare('SELECT AVG(actual_value) value FROM task_process_metric_values WHERE task_id=? AND field_code=?').get(result.task_id, 'fcc_riser_outlet_temp').value, 202.5);
      const snap = JSON.parse(db.prepare('SELECT payload_json FROM task_file_evidence_snapshots WHERE task_id=?').get(result.task_id).payload_json);
      assert.strictEqual(snap.corrected_binding.mapping_revision, changed.mapping_revision, '新证据须记录当前更正对应');
      assert.strictEqual(taskHash(), beforeHash, '重新分析仍不能改写原任务值或证据');
    });
    let reconfirmedWindowId = 0;
    let trainingPointsAfterReconfirmation = -1;
    await test('ENGINE_RECONFIRM_NEW_DATA', async () => {
      const stats = JSON.parse(windowStats); stats.fcc_riser_outlet_temp = stats.fcc_feed_preheat_temp; delete stats.fcc_feed_preheat_temp;
      const nextId = Number(db.prepare("INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,process_code,data_origin) VALUES(?,?,?,?,'candidate','fcc','IMPORTED')")
        .run(batchId, oldWindow.win_start, oldWindow.win_end, JSON.stringify(stats)).lastInsertRowid);
      reconfirmedWindowId = nextId;
      const engine = require('../dist/services/ml-engine-sample-service');
      const classification = engine.classifyCandidateWindows('fcc', { allowImportReceiptGroups: true });
      assert.ok(classification.eligible.includes(nextId), '旧更正窗不能造成新数据永远重叠阻断：' + JSON.stringify(classification));
      const confirmed = await engine.confirmEligibleWindows([nextId], { name: actor.operatorName, userId: uid }, '更正后重检确认', { allowImportReceiptGroups: true });
      assert.strictEqual(confirmed.confirmed, 1, JSON.stringify(confirmed));
      const next = db.prepare('SELECT * FROM steady_state_windows WHERE window_id=?').get(nextId);
      assert.ok(groupService.resolveImportDataGroup(db, next), '按新数据重新确认后允许新窗分组');
      trainingPointsAfterReconfirmation = trainingPointCount();
      const after = await historian.pairLabelsWithFeatures({ allowImportReceiptGroups: true, restrictLabelFields: [labelField] });
      assert.ok(after.paired.some(row => row.window_id === nextId), '新确认窗可以重新配对');
      assert.ok(!after.paired.some(row => row.window_id === windowId));
    });
    await test('G8_RECONFIRMED_WINDOW_RESTORES_TRAINING_POINTS', () => {
      assert.ok(reconfirmedWindowId > 0, '必须先成功确认新的当前窗');
      assert.ok(trainingPointsAfterReconfirmation > trainingPointsWhileCorrected,
        `新确认窗必须恢复训练读口：更正期间=${trainingPointsWhileCorrected}，新确认后=${trainingPointsAfterReconfirmation}`);
      assert.ok(db.prepare('SELECT 1 FROM historian_corrected_windows WHERE window_id=?').get(windowId), '旧确认窗更正标记必须继续保留');
      assert.strictEqual(taskHash(), beforeHash, '新确认窗恢复当前读数不能改写原已决任务值或证据快照');
      console.log(`PASS G8_RECONFIRMED_WINDOW_RESTORES_TRAINING_POINTS ${trainingPointsBeforeCorrection}->${trainingPointsWhileCorrected}->${trainingPointsAfterReconfirmation}`);
    });
    await test('IPC_CAPABILITY_PROCESS_SCOPE_AND_RETIRED_ENTRY', async () => {
      const { ipcMain } = require('electron'), oldHandle = ipcMain.handle, handlers = new Map();
      const context = require('../dist/main/ipc-context');
      context.setCurrentUser({ id: uid, username: 'i3c', display_name: actor.operatorName, role: 'admin' });
      try {
        ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
        require('../dist/main/ipc/source-profile').registerSourceProfileHandlers(context.createIpcContext());
        require('../dist/main/ipc/historian').registerHistorianHandlers(context.createIpcContext());
      } finally { ipcMain.handle = oldHandle; }
      assert.strictEqual(handlers.has('historian:reprocessUnmapped'), false, '重跑映射 IPC 必须撤除');
      const changeHandler = handlers.get('sourceProfile:changeColumnMapping');
      const noToken = await changeHandler({}, { batch_id: batchId, choice: { raw_tag: 'TI-1', skip: true } });
      assert.strictEqual(noToken.ok, false, '改对应必须校验能力令牌');
      const forged = await changeHandler({}, { batch_id: batchId, choice: { raw_tag: 'TI-1', skip: true, field_code: 'forged' } });
      assert.strictEqual(forged.ok, false, '渲染层不能提交伪造字段或公式');
      const operatorId = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('i3c-noscope','无工艺范围','x','operator')").run().lastInsertRowid);
      context.setCurrentUser({ id: operatorId, username: 'i3c-noscope', display_name: '无工艺范围', role: 'operator' });
      assert.strictEqual((await handlers.get('sourceProfile:receiptColumnCandidates')({}, { batch_id: batchId, raw_tag: 'TI-1' })).ok, false, '候选读取必须校验工艺范围');
      db.prepare('INSERT INTO user_access_scopes(user_id,process_code,granted_by_user_id,created_at) VALUES(?,?,?,?)').run(operatorId, 'fcc', uid, new Date().toISOString());
      const candidates = await handlers.get('sourceProfile:receiptColumnCandidates')({}, { batch_id: batchId, raw_tag: 'TI-1' });
      assert.strictEqual(candidates.ok, true, '有范围的操作员可读取服务端候选');
      assert.ok(candidates.data.decision.candidates.some(c => c.field_code === 'fcc_rxn_temp'));
      const token = require('../dist/main/ipc-capabilities').capabilityManager.issue('historian.import', operatorId);
      const draft={entry:'RECEIPT',batch_id:batchId,expected_mapping_revision:candidates.data.current_mapping_revision,choice:{raw_tag:'PI-1',defer:true}};
      assert.strictEqual((await changeHandler({},draft,token)).ok,false,'有导入令牌也不能走旧入口');
      const impact=await handlers.get('mappingChange:preview')({},{draft});assert.ok(impact.ok,JSON.stringify(impact));
      const proposal=await handlers.get('mappingChange:propose')({},{draft,preview_hash:impact.data.preview_hash,request_id:require('crypto').randomUUID(),reason:'专项更正'});assert.ok(proposal.ok,JSON.stringify(proposal));assert.equal(proposal.data.status,'PENDING');
      const approval=require('../dist/main/ipc-capabilities').capabilityManager.issue('mapping.change.approve',operatorId);
      const allowed=await handlers.get('mappingChange:decide')({},{proposal_id:proposal.data.proposal_id,preview_hash:impact.data.preview_hash,reason:'本人确认',decision:'APPROVE'},approval);
      assert.ok(allowed.ok,JSON.stringify(allowed));assert.equal(allowed.data.status,'APPROVED');
      assert.strictEqual(rebind.runRebindJob(db, allowed.data.rebind_job_id).status, 'DONE');
      context.setCurrentUser({ id: uid, username: 'i3c', display_name: actor.operatorName, role: 'admin' });
    });
    exitCode = failed ? 1 : 0;
  } catch (error) { console.error(error); }
  finally {
    console.log(`[V69-I3C-DOWNSTREAM] ${passed}/${passed + failed} passed`);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    try { database.closeDatabase(); } catch { }
    try { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (error) { console.error(error); exitCode = 1; }
    app.exit(exitCode);
  }
});
