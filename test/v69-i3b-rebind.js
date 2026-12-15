'use strict';

/**
 * V6.9 I3b · 改对应 / 撤销 / 重算作业的验收门（R32、R34、G7）。
 *
 *   ① 改一列对应后，该来源档案下全部回执的字段数据与「按新对应重新导入同一批文件」逐条一致；
 *   ② 旧字段上这些回执的贡献清干净，另一个来源档案的回执（同一旧字段）数据一字不变；
 *   ③ 撤销当前版本：档案退回上一有效版本、字段数据回到改之前，同格式文件仍可预览并导入（G7）；
 *   ④ 作业中途被结束（只推进一个回执），续跑后结果与一次跑完一致；
 *   ⑤ 此前「以后再说」的列在同格式新文件上确认后，历史回执里的原值自动补进字段数据。
 *
 * 回退任一修复（撤销不退指针 / 版本号复用 / 重算不清旧字段）⇒ 对应那条转红。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { failed += 1; console.error(`  ✗ ${name}\n    ${error && error.stack || error}`); }
}

const A_COLUMNS = ['TI-1001', 'PI-2001', 'XX-0001', 'YY-0001'];
const B_COLUMNS = ['TT-7001', 'TT-7002'];
const CHOICE = {
  'TI-1001': { field: 'fcc_feed_preheat_temp', unit: '℃' },
  'PI-2001': { field: 'fcc_stab_pressure', unit: 'kPa' },          // 按已登记换算 kPa → MPa
  'XX-0001': { skip: true },
  'YY-0001': { defer: true },
  'TT-7001': { field: 'fcc_feed_preheat_temp', unit: '℃' },        // 另一档案的另一位号对应同一旧字段
  'TT-7002': { field: 'fcc_rxn_temp', unit: '℃' },
};
const NEW_FIELD = 'fcc_riser_outlet_temp';
const LATE_FIELD = 'fcc_cat_to_oil';                                // 无量纲

function lines(columns, dayOffset, rows, prefix = '') {
  const out = prefix ? [prefix] : [];
  out.push(['time', ...columns].join(','));
  for (let i = 0; i < rows; i++) {
    const t = new Date(Date.UTC(2026, 5, 1 + dayOffset) + i * 600_000).toISOString().slice(0, 19).replace('T', ' ');
    const cells = columns.map((_, k) => Math.round((200 + k * 300 + i * 0.37 + (k === 3 ? -1094 : 0)) * 1000) / 1000);
    out.push([t, ...cells].join(','));
  }
  return out.join('\n') + '\n';
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v69-i3b-'));
  app.setPath('userData', dir);
  const oldHandle = ipcMain.handle;
  let exitCode = 1;
  try {
    const database = require('../dist/main/database');
    const db = database.initDatabase(path.join(dir, 'i3b.db'));
    const { epochSecondsToWallTime } = require('../dist/services/historian-field-read-service');
    const packSvc = require('../dist/services/industry-pack-service');
    const pack = packSvc.parsePackFile(fs.readFileSync(path.join(root, 'resources', 'industry-packs', 'fcc.cgpack'), 'utf8'));
    packSvc.importPack(db, { manifest: pack.manifest, payload: pack.payload }, { strategy: 'skip', packId: pack.manifest.pack_id });
    const pc = 'fcc';
    const context = require('../dist/main/ipc-context');
    const uid = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('v69i3b','合成管理员','x','admin')").run().lastInsertRowid);
    context.setCurrentUser({ id: uid, username: 'v69i3b', display_name: '合成管理员', role: 'admin' });
    db.prepare('INSERT OR IGNORE INTO user_access_scopes(user_id,process_code,granted_by_user_id,created_at) VALUES(?,?,?,?)').run(uid, pc, uid, new Date().toISOString());
    const handlers = new Map();
    ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
    require('../dist/main/ipc/historian').registerHistorianHandlers(context.createIpcContext());
    require('../dist/main/ipc/source-profile').registerSourceProfileHandlers(context.createIpcContext());
    ipcMain.handle = oldHandle;
    const token = require('../dist/main/ipc-capabilities').capabilityManager.issue('historian.import', uid);
    const rebind = require('../dist/services/historian-rebind-service');
    const contract = { sourceSystem: 'historian_export', sourceRecord: 'synthetic-fixture', sourceTimezone: 'Asia/Shanghai', qualityCode: 'good', unitsConfirmed: true };
    const actor = { userId: uid, operatorName: '合成管理员' };

    // 与 IPC 同样的装配：改对应服务（I3c 才接 IPC / 界面）
    const { MappingRevisionRepository } = require('../dist/repositories/mapping-revision-repository');
    const { SourceProfileService } = require('../dist/services/source-profile-service');
    const { MappingRevisionService } = require('../dist/services/mapping-revision-service');
    const { OperatorMappingConfirmationService } = require('../dist/services/operator-mapping-confirmation-service');
    const { AutomaticMappingDecisionService } = require('../dist/services/automatic-mapping-decision-service');
    const sink = { write() {} };
    const repo = new MappingRevisionRepository(db);
    const confirmation = new OperatorMappingConfirmationService(db, new SourceProfileService(db, sink, repo), new MappingRevisionService(repo, sink));
    const decisions = new AutomaticMappingDecisionService(db);
    const changeColumn = (batchId, choice) => confirmation.changeColumnMapping(
      { batch_id: batchId, choice }, (column, processCode) => decisions.changeCandidates(column, processCode), actor,
    );
    const choiceFor = (decision, spec) => {
      if (spec.skip) return { raw_tag: decision.raw_tag, skip: true };
      if (spec.defer) return { raw_tag: decision.raw_tag, defer: true };
      const index = decision.candidates.findIndex(x => x.field_code === spec.field);
      assert.ok(index >= 0, `${decision.raw_tag} 候选里没有 ${spec.field}`);
      const cand = decision.candidates[index];
      if (!spec.unit) return { raw_tag: decision.raw_tag, candidate_index: index };
      const norm = u => String(u || '').toLowerCase().replace('℃', 'c');
      const option = (cand.unit_options || []).find(o => norm(o.unit_code) === norm(spec.unit));
      assert.ok(option, `${spec.field} 没有单位 ${spec.unit}`);
      return { raw_tag: decision.raw_tag, candidate_index: index, source_unit: option.unit_code, unit_action: norm(spec.unit) === norm(cand.field_unit) ? 'DIRECT' : 'CONVERT' };
    };

    const preview = async file => {
      const r = await handlers.get('historian:previewFile')({}, file, { automaticMapping: { processCode: pc, operatorConfirmation: true } });
      assert.strictEqual(r.ok, true, JSON.stringify(r).slice(0, 600));
      return r.data;
    };
    const writeFile = (name, content) => { const file = path.join(dir, name); fs.writeFileSync(file, content); return file; };
    const importFile = async (name, content, choices = CHOICE) => {
      const file = writeFile(name, content);
      let pv = await preview(file);
      const plan = pv.automaticMapping.plan;
      assert.ok(plan, `预览没有计划：${pv.automaticMapping.status} ${pv.automaticMapping.blockReason || ''}`);
      const pending = plan.decisions.filter(d => d.disposition === 'NEEDS_CONFIRMATION');
      if (pending.some(d => !choices[d.raw_tag] || !choices[d.raw_tag].defer)) {
        const confirmed = await handlers.get('sourceProfile:confirmOperatorMappings')({}, {
          file_path: file, process_code: pc, default_timezone: 'Asia/Shanghai', choices: pending.map(d => choiceFor(d, choices[d.raw_tag])),
        }, token);
        assert.strictEqual(confirmed.ok, true, JSON.stringify(confirmed));
        pv = await preview(file);
      }
      const imported = await handlers.get('historian:importFile')({}, { filePath: file, layout: 'wide', processCode: pc, mappingPlan: pv.automaticMapping.plan, dataContract: contract }, token);
      assert.strictEqual(imported.ok, true, JSON.stringify(imported).slice(0, 600));
      return imported.data.batchId;
    };
    const deleteBatch = async batchId => {
      const r = await handlers.get('historian:deleteBatch')({}, batchId, token);
      assert.strictEqual(r.ok, true, JSON.stringify(r));
    };

    // 字段数据快照：回执按文件名标识（重导后 batch_id 会变）
    const snapshot = () => {
      const nameOf = new Map(db.prepare('SELECT batch_id, file_name FROM historian_import_batches').all().map(r => [r.batch_id, r.file_name]));
      const compactRows = db.prepare(`SELECT o.field_id,o.sampled_second,f.field_code,o.value,s.batch_id
        FROM historian_observations o JOIN historian_field_keys f USING(field_id)
        JOIN historian_observation_sources s USING(field_id,sampled_second)
        ORDER BY f.field_code,o.sampled_second,s.batch_id`).all();
      const samples = new Map();
      for (const row of compactRows) {
        const key = `${row.field_id}\0${row.sampled_second}`;
        if (!samples.has(key)) samples.set(key, row); // legacy comparison row uses the first canonical source
      }
      return {
        samples: [...samples.values()].map(r => [nameOf.get(r.batch_id), r.field_code, epochSecondsToWallTime(r.sampled_second), r.value]),
        observations: compactRows.map(r => [r.field_code, epochSecondsToWallTime(r.sampled_second), r.value, nameOf.get(r.batch_id)])
          .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))),
        unmapped: db.prepare('SELECT batch_id, tag_name, sampled_at, value FROM historian_unmapped_rows').all()
          .map(r => [nameOf.get(r.batch_id), r.tag_name, r.sampled_at, r.value]).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))),
      };
    };
    const only = (snap, predicate) => ({
      samples: snap.samples.filter(predicate), observations: snap.observations.filter(predicate), unmapped: snap.unmapped.filter(predicate),
    });
    const fromFile = names => row => names.includes(row[0]) || names.includes(row[3]);
    const profileOf = batchId => db.prepare('SELECT profile_id, profile_version FROM historian_import_mapping_receipts WHERE batch_id=?').get(batchId);
    const currentRevision = p => db.prepare('SELECT current_mapping_revision AS r FROM source_profiles WHERE profile_id=? AND version=?').get(p.profile_id, p.profile_version).r;

    // 档案 A（.csv）两份回执；档案 B（.txt）一份回执，TT-7001 与 A 的 TI-1001 同属旧字段，时间段不重叠
    const aFiles = { 'a1.csv': lines(A_COLUMNS, 0, 24), 'a2.csv': lines(A_COLUMNS, 3, 30) };
    const aIds = [];
    for (const [name, content] of Object.entries(aFiles)) aIds.push(await importFile(name, content));
    const bId = await importFile('b1.txt', lines(B_COLUMNS, 20, 20));
    rebind.runPendingRebindJobs(db);
    const profileA = profileOf(aIds[0]);
    assert.notStrictEqual(profileOf(bId).profile_id, profileA.profile_id, '夹具前提：A、B 必须是两个来源档案');
    const original = snapshot();
    const originalRevision = currentRevision(profileA);
    assert.ok(original.observations.some(r => r[0] === 'fcc_feed_preheat_temp' && r[3] === 'a1.csv'), '夹具前提：A 的 TI-1001 已进旧字段');
    assert.ok(original.observations.some(r => r[0] === 'fcc_feed_preheat_temp' && r[3] === 'b1.txt'), '夹具前提：B 的 TT-7001 已进旧字段');

    let changedSnapshot = null;
    await test('① 改一列对应后，全部回执字段数据与「按新对应重新导入同一批文件」逐条一致', async () => {
      const result = changeColumn(aIds[0], choiceFor(decisions.changeCandidates({ raw_tag: 'TI-1001', source_unit: null, sample_values: [210] }, pc), { field: NEW_FIELD, unit: '℃' }));
      assert.ok(result.rebind_job_id, '改对应必须排重算作业');
      assert.ok(result.mapping_revision > originalRevision, '改对应发布新版本');
      const job = rebind.runRebindJob(db, result.rebind_job_id);
      assert.strictEqual(job.status, 'DONE', JSON.stringify(job));
      assert.deepStrictEqual(job.result.fields, ['fcc_feed_preheat_temp', NEW_FIELD].sort(), '只重算新旧两个字段');
      assert.strictEqual(job.result.receipts_rebound, 2, JSON.stringify(job.result));
      changedSnapshot = snapshot();
      const ledger = db.prepare("SELECT reason, mapping_revision FROM historian_receipt_bindings WHERE batch_id=? ORDER BY id DESC LIMIT 1").get(aIds[1]);
      assert.deepStrictEqual(ledger, { reason: 'REBIND', mapping_revision: result.mapping_revision });

      // 对照：删掉 A 的回执，按新对应重新导入同一批文件
      for (const id of aIds) await deleteBatch(id);
      const reimported = [];
      for (const [name, content] of Object.entries(aFiles)) reimported.push(await importFile(name, content));
      rebind.runPendingRebindJobs(db);
      const reference = snapshot();
      assert.deepStrictEqual(changedSnapshot.samples, reference.samples, '投影与重新导入不一致');
      assert.deepStrictEqual(changedSnapshot.observations, reference.observations, '规范观测与来源与重新导入不一致');
      assert.deepStrictEqual(changedSnapshot.unmapped, reference.unmapped, '未映射暂存与重新导入不一致');
      aIds.splice(0, aIds.length, ...reimported);
    });

    await test('② 旧字段上 A 的贡献清干净，B 的回执数据一字不变', () => {
      const now = snapshot();
      assert.strictEqual(now.observations.filter(r => r[0] === 'fcc_feed_preheat_temp' && r[3] !== 'b1.txt').length, 0, '旧字段上还留着 A 的来源');
      assert.strictEqual(now.samples.filter(r => r[1] === 'fcc_feed_preheat_temp' && r[0] !== 'b1.txt').length, 0, '旧字段投影还指向 A');
      assert.ok(now.observations.filter(r => r[0] === NEW_FIELD && r[3] === 'a1.csv').length === 24, '新字段应有 a1 的 24 个读数');
      assert.deepStrictEqual(only(now, fromFile(['b1.txt'])), only(original, fromFile(['b1.txt'])), 'B 的回执数据变了');
    });

    await test('③ 撤销当前版本：退回上一有效版本、数据回到改之前，同格式文件仍可导入（G7）', async () => {
      const revoked = currentRevision(profileA);
      const r = await handlers.get('sourceProfile:revokeMappingRevision')({}, {
        profile_id: profileA.profile_id, profile_version: profileA.profile_version, mapping_revision: revoked, reason: '验收门：改错了，撤回',
      }, token);
      assert.strictEqual(r.ok, true, JSON.stringify(r));
      rebind.runPendingRebindJobs(db);
      assert.strictEqual(currentRevision(profileA), originalRevision, '档案指针应退回改之前的已批准版本');
      const now = snapshot();
      assert.deepStrictEqual(now, original, '撤销后字段数据应回到改对应之前');
      const pv = await preview(writeFile('a3.csv', lines(A_COLUMNS, 9, 12)));
      assert.notStrictEqual(pv.automaticMapping.status, 'BLOCKED', `撤销后同格式文件被阻断：${pv.automaticMapping.blockReason}`);
      const id = await importFile('a3.csv', lines(A_COLUMNS, 9, 12));
      assert.ok(id > 0);
      await deleteBatch(id);
      // 撤销后再改：新版本号不能复用被撤销的号
      const again = changeColumn(aIds[0], choiceFor(decisions.changeCandidates({ raw_tag: 'TI-1001', source_unit: null, sample_values: [210] }, pc), { field: NEW_FIELD, unit: '℃' }));
      assert.ok(again.mapping_revision > revoked, `新版本号 ${again.mapping_revision} 复用了被撤销的 ${revoked}`);
      // 留给 ④：此作业不在这里跑
      global.__i3bResumeJob = again.rebind_job_id;
    });

    await test('④ 作业中途结束后续跑，结果与一次跑完一致', () => {
      const jobId = global.__i3bResumeJob;
      assert.ok(jobId, '③ 未留下作业');
      const partial = rebind.runRebindJob(db, jobId, { maxReceipts: 1 });
      assert.strictEqual(partial.status, 'RUNNING', '只推进一个回执后作业应停在进行中');
      assert.strictEqual(partial.progress.done.length, 1);
      assert.deepStrictEqual(partial.progress.qualityPending, partial.progress.done, '完成的回执与待重评标记一并提交');
      const mid = snapshot();
      assert.notDeepStrictEqual(mid, changedSnapshot, '夹具前提：中途状态应与跑完不同');
      // 「重启」：按启动续跑口径跑完未完成作业
      const resumed = rebind.runPendingRebindJobs(db);
      assert.deepStrictEqual(resumed.map(j => j.status), ['DONE']);
      assert.deepStrictEqual(snapshot(), changedSnapshot, '续跑结果与一次跑完不一致');
      const unsaved = partial.progress.done[0];
      const errors = [];
      rebind.runPendingRebindQualityAssessments(db, batchId => {
        if (batchId === unsaved) throw new Error('模拟质量复评中途失败');
      }, error => errors.push(error.message));
      assert.ok(errors.some(message => message.includes('模拟质量复评中途失败')));
      assert.deepStrictEqual(rebind.getRebindJob(db, jobId).progress.qualityPending, [unsaved]);
      const retried = [];
      rebind.runPendingRebindQualityAssessments(db, batchId => retried.push(batchId));
      assert.ok(retried.includes(unsaved));
      assert.deepStrictEqual(rebind.getRebindJob(db, jobId).progress.qualityPending, []);
      const again = rebind.runRebindJob(db, jobId);
      assert.strictEqual(again.status, 'DONE', '已完成作业重复执行不得改变状态');
      assert.deepStrictEqual(snapshot(), changedSnapshot);
    });

    await test('⑤ 「以后再说」的列在新文件上确认后，历史回执原值自动补进字段数据', async () => {
      assert.ok(snapshot().unmapped.some(r => r[1] === 'YY-0001' && r[0] === 'a1.csv'), '夹具前提：YY-0001 原值在未映射暂存');
      const late = { ...CHOICE, 'TI-1001': { field: NEW_FIELD, unit: '℃' }, 'YY-0001': { field: LATE_FIELD } };
      const id = await importFile('a4.csv', lines(A_COLUMNS, 12, 10), late);
      // 确认 IPC 排了作业并已在后台开跑（kickRebindJobs）；这里把可能没跑完的收尾
      const jobs = db.prepare("SELECT job_id FROM historian_rebind_jobs WHERE reason='LATE_BIND'").all();
      assert.strictEqual(jobs.length, 1, '确认新列应排一个补齐作业');
      rebind.runPendingRebindJobs(db);
      const now = snapshot();
      assert.strictEqual(now.unmapped.filter(r => r[1] === 'YY-0001').length, 0, 'YY-0001 不应再留在未映射暂存');
      assert.strictEqual(now.observations.filter(r => r[0] === LATE_FIELD && r[3] === 'a1.csv').length, 24, 'a1 的 YY-0001 原值应补进字段');
      assert.strictEqual(now.observations.filter(r => r[0] === LATE_FIELD && r[3] === 'a2.csv').length, 30, 'a2 的 YY-0001 原值应补进字段');
      assert.ok(id > 0);
      assert.strictEqual(rebind.getRebindJob(db, jobs[0].job_id).status, 'DONE');
    });

    exitCode = failed ? 1 : 0;
  } catch (error) {
    console.error(error);
    exitCode = 1;
  } finally {
    ipcMain.handle = oldHandle;
    console.log(`[V69-I3B-REBIND] ${passed}/${passed + failed} 通过`);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    app.exit(exitCode);
  }
});
