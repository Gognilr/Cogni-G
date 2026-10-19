'use strict';

// 非实现者复核补门。可复制到 test/ 外，以仓库为 cwd、清除 NODE_ENV 后执行同一入口。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = process.cwd();
const req = require('module').createRequire(path.join(root, 'package.json'));
const { app } = req('electron');
const filter = process.argv.find(arg => arg.startsWith('--case='))?.slice(7);
let passed = 0, failed = 0;
async function test(name, fn) {
  if (filter && !name.includes(filter)) return;
  try { await fn(); passed++; console.log(`PASS ${name}`); }
  catch (error) { failed++; console.error(`FAIL ${name} :: ${error.stack || error}`); }
}
const scratch = process.env.COGNIG_SCRATCH_DIR || 'E:/CogniG-scratch';
fs.mkdirSync(scratch, { recursive: true });
const dir = fs.mkdtempSync(path.join(scratch, 'v69-independent-'));
app.setPath('userData', path.join(dir, 'userData'));
app.whenReady().then(async () => {
  const database = req(root + '/dist/main/database');
  let exitCode = 1;
  try {
    const dbPath = path.join(dir, 'review.db');
    const db = database.initDatabase(dbPath);
    const raw = req(root + '/dist/services/historian-raw-layer');
    const rebind = req(root + '/dist/services/historian-rebind-service');
    const { ingestObservations } = req(root + '/dist/services/observation-ingestion-service');
    const { wallTimeToEpochSeconds, epochSecondsToWallTime } = req(root + '/dist/services/historian-field-read-service');
    const packSvc = req(root + '/dist/services/industry-pack-service');
    const pack = packSvc.parsePackFile(fs.readFileSync(root + '/resources/industry-packs/fcc.cgpack', 'utf8'));
    packSvc.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const { MappingRevisionRepository } = req(root + '/dist/repositories/mapping-revision-repository');
    const { SourceProfileService } = req(root + '/dist/services/source-profile-service');
    const { MappingRevisionService } = req(root + '/dist/services/mapping-revision-service');
    const { TagListService } = req(root + '/dist/services/tag-list-service');
    const { OperatorMappingConfirmationService } = req(root + '/dist/services/operator-mapping-confirmation-service');
    const { AutomaticMappingDecisionService, computeAutomaticMappingHeaderFingerprint } = req(root + '/dist/services/automatic-mapping-decision-service');
    const { SourceMappingRevocationService } = req(root + '/dist/services/source-mapping-revocation-service');
    const sink = { write() {} }, repo = new MappingRevisionRepository(db);
    const profiles = new SourceProfileService(db, sink, repo), revisions = new MappingRevisionService(repo, sink);
    const tags = new TagListService(db, profiles, revisions);
    const confirmation = new OperatorMappingConfirmationService(db, profiles, revisions);
    const uid = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('independent','独立复核','x','admin')").run().lastInsertRowid);
    const actor = { userId: uid, operatorName: '独立复核' };
    const batch = (name, origin = 'TEST_SEED') => Number(db.prepare(`INSERT INTO historian_import_batches(file_name,file_sha256,data_origin,process_code,status)
      VALUES(?,?,?,'fcc','imported')`)
      .run(name, crypto.createHash('sha256').update(name).digest('hex'), origin).lastInsertRowid);
    const t = '2026-06-01T00:00:00', field = 'fcc_feed_preheat_temp';
    const factKey = (fieldCode, sampledAt) => ({ field_id: db.prepare('SELECT field_id FROM historian_field_keys WHERE field_code=?').get(fieldCode).field_id,
      sampled_second: wallTimeToEpochSeconds(sampledAt) });
    const compactRows = () => db.prepare(`SELECT o.field_id,o.sampled_second,f.field_code,o.value,s.batch_id,b.data_origin
      FROM historian_observations o JOIN historian_field_keys f USING(field_id)
      JOIN historian_observation_sources s USING(field_id,sampled_second)
      JOIN historian_import_batches b ON b.batch_id=s.batch_id
      ORDER BY f.field_code,o.sampled_second,s.batch_id`).all().map(row => ({ ...row, sampled_at: epochSecondsToWallTime(row.sampled_second) }));
    const receiptFieldCount = (batchId, fieldCode) => db.prepare(`SELECT COUNT(*) AS n FROM historian_observation_contributions c
      JOIN historian_field_keys f USING(field_id) WHERE c.batch_id=? AND f.field_code=?`).get(batchId, fieldCode).n;
    const a = batch('overlap-a'), b = batch('overlap-b', 'SYNTHETIC_DEMO'), c = batch('overlap-conflict');
    raw.writeRawColumn(db, a, { tag: 'TI-1', columnIndex: 1 }, [{ sampledAt: t, value: 200 }]);
    db.transaction(() => {
      ingestObservations(db, a, [{ fieldCode: field, sampledAt: t, value: 200 }]);
      ingestObservations(db, b, [{ fieldCode: field, sampledAt: t, value: 200 }]);
      ingestObservations(db, c, [{ fieldCode: field, sampledAt: t, value: 201 }]);
      raw.deriveReceiptFields(db, a, { byTag: new Map([['TI-1', { field_code: 'fcc_rxn_temp', scale: 1, offset: 0 }]]), ignored: new Set() }, new Set([field, 'fcc_rxn_temp']));
    })();
    await test('OVERLAP_REMAINING_SOURCE', () => {
      const key = factKey(field, t);
      const fact = db.prepare('SELECT value FROM historian_observations WHERE field_id=? AND sampled_second=?').get(key.field_id,key.sampled_second);
      assert.deepStrictEqual(fact, { value: 200 });
      assert.deepStrictEqual(db.prepare('SELECT batch_id FROM historian_observation_sources WHERE field_id=? AND sampled_second=?').all(key.field_id,key.sampled_second), [{ batch_id: b }]);
    });
    await test('OVERLAP_PROVENANCE', () => assert.strictEqual(db.prepare('SELECT data_origin FROM historian_import_batches WHERE batch_id=?').get(b).data_origin,
      'SYNTHETIC_DEMO', '投影换到剩余回执后来源属性必须随之更新'));
    await test('OVERLAP_CONFLICT_REJUDGED_TO_REMAINING_SOURCE', () => assert.deepStrictEqual(db.prepare('SELECT existing_batch,incoming_batch,incoming_value FROM historian_observation_conflicts WHERE field_code=?').get(field),
      { existing_batch: b, incoming_batch: c, incoming_value: 201 }, 'G11重判应记录当前仍有效的规范来源，不得把回执编号摘成NULL'));

    const write = (name, content) => { const p = path.join(dir, name); fs.writeFileSync(p, content); return p; };
    const publishTags = file => tags.publish({ file_path: file, process_code: 'fcc', choices: [] }, actor);
    await publishTags(write('tags.csv', '位号,字段编码,单位\nTI-X,fcc_rxn_temp,℃\nPI-X,fcc_stab_pressure,kPa\n'));
    await test('TAG_LIST_MIXED_BLOCK_ATOMIC', async () => {
      const before = tags.currentProfile('fcc').current_mapping_revision;
      const file = write('mixed.csv', '位号,字段编码,单位\nTI-OK,fcc_rxn_temp,℃\nTI-BAD,fcc_feed_preheat_temp,MPa\n');
      await assert.rejects(() => publishTags(file), /量纲不一致/, '有量纲阻断项时不得发布有效行并替换整版点表');
      assert.strictEqual(tags.currentProfile('fcc').current_mapping_revision, before, '阻断后版本不变');
    });
    await test('TAG_LIST_CHOSEN_CONFLICT', async () => {
      // 先从真实相近描述取得候选，选完才出现的同位号冲突不能被发布前去重掩盖。
      const name = db.prepare("SELECT field_name FROM field_dictionary WHERE field_code='fcc_feed_preheat_temp'").get().field_name;
      const file = write('choice-clash.csv', `位号,描述,字段编码,单位\nTT-DUP,,fcc_rxn_temp,℃\nTT-DUP,${name}参数,,℃\n`);
      const preview = await tags.preview(file, 'fcc');
      const pending = preview.rows.find(row => row.status === 'NEEDS_CHOICE');
      assert.ok(pending && pending.candidates.some(item => item.field_code === field), '夹具必须在人工选择后才形成冲突');
      const before = tags.currentProfile('fcc').current_mapping_revision;
      await assert.rejects(() => tags.publish({ file_path: file, process_code: 'fcc', choices: [{ row: pending.row, field_code: field }] }, actor), /对应参数或单位换算不同/);
      assert.strictEqual(tags.currentProfile('fcc').current_mapping_revision, before);
    });

    const headers = ['time', 'TT-TEMPLATE', 'PI-BASE'];
    const fingerprint = computeAutomaticMappingHeaderFingerprint(headers);
    const draft = profiles.saveDraft({ idempotency_key: 'review.profile', profile: {
      source_system_code: 'REVIEW_TEMPLATE', source_system_name: '模板复核报表', plant_code: null, unit_code: null, process_code: 'fcc',
      file_name_regex: '^review-.*\\.csv$', sheet_name: null, adapter_kind: 'csv', layout: 'wide', header_row: 1, unit_row: null,
      header_fingerprint_sha256: fingerprint, default_timezone: 'Asia/Shanghai', quality_code_convention: {}, unit_convention: {}, applicable_scope: '独立复核夹具',
    } }, actor);
    let profile = profiles.publish({ idempotency_key: 'review.profile.publish', profile_id: draft.profile_id, version: draft.version, expected_revision: draft.revision }, actor);
    const pressure = { raw_tag: 'PI-BASE', field_code: 'fcc_stab_pressure', scale_factor: 1, offset_value: 0, source_unit: 'MPa', target_unit: 'MPa', legacy_mapping_id: null, authority_rank: 1000, substitution_order: 0 };
    const publishMappings = (mappings, base, key) => {
      const impact = revisions.previewRevisionImpact({ profile_id: profile.profile_id, profile_version: profile.version, expected_mapping_revision: base, proposed_mappings: mappings });
      const result = profiles.publishMappingRevision({ idempotency_key: key, profile_id: profile.profile_id, profile_version: profile.version, process_code: 'fcc', expected_mapping_revision: base,
        mappings, governance: { change_summary: '独立复核更正对应', approval_reason: '验证版本号与影响预览在撤销后仍保持一致', expected_impact_scope_sha256: impact.impact_scope_sha256 } }, actor);
      assert.strictEqual(result.mapping_revision, impact.impact_scope.proposed_mapping_revision);
      return result.mapping_revision;
    };
    const rev1 = publishMappings([pressure], 0, 'review.map.1');
    const template = { template_id: 'review-template', template_version: 1, status: 'approved', profile_id: profile.profile_id, profile_version: profile.version,
      process_code: 'fcc', header_fingerprint_sha256: fingerprint, mappings: [{ source_header: 'TT-TEMPLATE', field_code: field, scale_factor: 1, offset_value: 0, source_unit: '℃', target_unit: '℃' }] };
    const decisions = new AutomaticMappingDecisionService(db, { resolve: () => template });
    const previewInput = { file_name: 'review-data.csv', process_code: 'fcc', adapter_kind: 'csv', layout: 'wide', header_row: 1, headers,
      columns: [{ raw_tag: 'TT-TEMPLATE', source_unit: '℃', sample_values: [222] }, { raw_tag: 'PI-BASE', source_unit: 'MPa', sample_values: [0.2] }] };
    const frozen = decisions.buildPlan(previewInput, { operatorConfirmation: true });
    assert.strictEqual(frozen.decisions[0].method, 'APPROVED_TEMPLATE_EXACT', '夹具必须真实命中受控模板');
    const ids = [batch('template-1'), batch('template-2')];
    for (const [index, id] of ids.entries()) {
      raw.writeRawColumn(db, id, { tag: 'TT-TEMPLATE', columnIndex: 1 }, [{ sampledAt: `2026-07-0${index + 1}T00:00:00`, value: 222 }]);
      raw.writeRawColumn(db, id, { tag: 'PI-BASE', columnIndex: 2 }, [{ sampledAt: `2026-07-0${index + 1}T00:00:00`, value: 0.2 }]);
      db.prepare(`INSERT INTO historian_import_mapping_receipts(batch_id,idempotency_key,request_sha256,mapping_scope,profile_id,profile_version,mapping_revision,mapping_plan_json,mapping_plan_sha256,auto_apply_count,needs_confirmation_count,blocked_count,operator_name,frozen_at)
        VALUES(?,?,?,'SCOPED',?,?,?,?,?,2,0,0,?,?)`).run(id, 'receipt-' + id, '0'.repeat(64), profile.profile_id, profile.version, rev1, JSON.stringify(frozen), '0'.repeat(64), actor.operatorName, new Date().toISOString());
      db.prepare(`INSERT INTO historian_receipt_bindings(batch_id,profile_id,profile_version,mapping_revision,reason,created_at) VALUES(?,?,?,?,'IMPORT',?)`).run(id, profile.profile_id, profile.version, rev1, new Date().toISOString());
      db.transaction(() => raw.deriveReceiptFields(db, id, raw.bindingFromFrozenPlan(frozen)))();
    }
    const change = choice => confirmation.changeColumnMapping({ batch_id: ids[0], choice }, (column, pc) => decisions.changeCandidates(column, pc), actor);
    await test('ADMIN_PUBLISH_ENQUEUES', () => {
      db.exec('SAVEPOINT admin_path');
      try {
        const before = db.prepare('SELECT COUNT(*) n FROM historian_rebind_jobs').get().n;
        publishMappings([{ ...pressure, scale_factor: 2 }], rev1, 'review.admin.direct');
        assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM historian_rebind_jobs').get().n, before + 1,
          '管理员直接发布映射版本也必须同事务排重算作业');
      } finally { db.exec('ROLLBACK TO admin_path; RELEASE admin_path'); }
    });
    await test('TEMPLATE_EXPLICIT_IGNORE', () => {
      const result = change({ raw_tag: 'TT-TEMPLATE', skip: true });
      assert.ok(result.mapping_revision > rev1, '仅改变模板列选择也必须发布新版本');
      const job = rebind.runRebindJob(db, result.rebind_job_id);
      assert.strictEqual(job.status, 'DONE', JSON.stringify(job));
      for (const id of ids) {
        assert.strictEqual(rebind.receiptBindingNow(db, id).binding.byTag.has('TT-TEMPLATE'), false, '新版本明确不导入必须覆盖冻结模板');
        assert.strictEqual(receiptFieldCount(id, field), 0);
      }
      assert.strictEqual(decisions.buildPlan(previewInput, { operatorConfirmation: true }).decisions[0].disposition, 'IGNORED', '下一份文件不得重新套模板');
    });
    await test('TEMPLATE_DEFER_AND_REMAP', () => {
      const result = change({ raw_tag: 'TT-TEMPLATE', defer: true });
      assert.strictEqual(rebind.runRebindJob(db, result.rebind_job_id).status, 'DONE');
      for (const id of ids) assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM historian_unmapped_rows WHERE batch_id=? AND tag_name='TT-TEMPLATE'").get(id).n, 1, '以后再说必须恢复原值暂存');
      const next = decisions.buildPlan(previewInput, { operatorConfirmation: true }).decisions[0];
      assert.strictEqual(next.disposition, 'NEEDS_CONFIRMATION');
      assert.strictEqual(next.applied_mapping, null);
      const candidate = decisions.changeCandidates({ raw_tag: 'TT-TEMPLATE', source_unit: null, sample_values: [222] }, 'fcc');
      const index = candidate.candidates.findIndex(item => item.field_code === 'fcc_riser_outlet_temp');
      const unit = candidate.candidates[index].unit_options.find(item => /^(℃|c)$/i.test(item.unit_code)).unit_code;
      const mapped = change({ raw_tag: 'TT-TEMPLATE', candidate_index: index, source_unit: unit, unit_action: 'DIRECT' });
      assert.strictEqual(rebind.runRebindJob(db, mapped.rebind_job_id).status, 'DONE');
      assert.strictEqual(decisions.buildPlan(previewInput, { operatorConfirmation: true }).decisions[0].applied_mapping.field_code, 'fcc_riser_outlet_temp');
      assert.strictEqual(ids.reduce((sum, id) => sum + receiptFieldCount(id, 'fcc_riser_outlet_temp'), 0), 2);
    });
    await test('JOB_FAILURE_ATOMIC_AND_REOPEN', () => {
      const result = change({ raw_tag: 'TT-TEMPLATE', skip: true });
      db.exec(`CREATE TRIGGER review_fail BEFORE INSERT ON historian_receipt_bindings WHEN NEW.batch_id=${ids[1]} AND NEW.reason='REBIND' BEGIN SELECT RAISE(ABORT,'review-injected-failure'); END`);
      const failedJob = rebind.runRebindJob(db, result.rebind_job_id);
      assert.strictEqual(failedJob.status, 'FAILED');
      assert.match(failedJob.error, /review-injected-failure/);
      assert.deepStrictEqual(failedJob.progress.done, [ids[0]], '已完成回执的进度必须提交');
      assert.strictEqual(receiptFieldCount(ids[1], 'fcc_riser_outlet_temp'), 1, '失败回执的值必须完整回滚');
      db.exec('DROP TRIGGER review_fail');
      assert.strictEqual(rebind.runRebindJob(db, result.rebind_job_id).status, 'FAILED', '重复执行失败作业不能伪报完成');
      const retry = rebind.enqueueRebindJob(db, { profileId: profile.profile_id, profileVersion: profile.version, fromRevision: rev1, toRevision: result.mapping_revision, reason: 'CHANGE', actorName: actor.operatorName });
      const Sqlite = req('better-sqlite3');
      const execution = new Sqlite(dbPath);
      const partial = rebind.runRebindJob(execution, retry, { maxReceipts: 1 });
      assert.strictEqual(partial.status, 'RUNNING');
      // 真正释放并重新打开执行连接；db 仅作为独立观察者，不用于后续执行。
      execution.close();
      const reopened = new Sqlite(dbPath);
      try {
        assert.strictEqual(rebind.runRebindJob(reopened, retry).status, 'DONE');
        const before = compactRows().map(({batch_id,field_code,sampled_at,value})=>({batch_id,field_code,sampled_at,value}));
        rebind.runRebindJob(reopened, retry);
        assert.deepStrictEqual(compactRows().map(({batch_id,field_code,sampled_at,value})=>({batch_id,field_code,sampled_at,value})), before);
      } finally { reopened.close(); }
    });
    await test('REVISION_AFTER_REVOKE', () => {
      const current = db.prepare('SELECT current_mapping_revision r FROM source_profiles WHERE profile_id=? AND version=?').get(profile.profile_id, profile.version).r;
      new SourceMappingRevocationService(db, sink).revoke({ profile_id: profile.profile_id, profile_version: profile.version, mapping_revision: current, reason: '独立复核撤销' }, actor);
      const fallback = db.prepare('SELECT current_mapping_revision r FROM source_profiles WHERE profile_id=? AND version=?').get(profile.profile_id, profile.version).r;
      const next = publishMappings([{ ...pressure, scale_factor: 2 }], fallback, 'review.after.revoke');
      assert.ok(next > current, '发布与影响预览均须越过已停用最大版本');
    });
    await test('SCHEDULER_ERROR_REPORT', async () => {
      let seen = null;
      rebind.scheduleRebindJobs(() => { throw new Error('review-injected-db-unavailable'); }, error => { seen = error.message; });
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(seen, 'review-injected-db-unavailable');
    });
    exitCode = failed ? 1 : 0;
  } catch (error) { console.error(error); }
  finally {
    console.log(`[V69-INDEPENDENT-REVIEW] ${passed}/${passed + failed} passed`);
    try { database.closeDatabase(); } catch { /* 失败初始化可能没有连接 */ }
    try {
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) { console.error('临时目录清理失败', error); exitCode = 1; }
    app.exit(exitCode);
  }
});
