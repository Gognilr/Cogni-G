'use strict';

// tsc 后执行 node test/v70-legacy-readers-contract.js。仅替换 Electron 的传输、路径和系统对话框。
// 旧入口的主进程直测，不是页面可达性证据，也不启用导入、发布或审批。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const author = { id: 41, role: 'operator', username: 'reader41', display_name: '合成提交人' };
const admin = { id: 42, role: 'admin', username: 'review42', display_name: '合成复核人' };

function seed(db) {
  const { MappingExceptionRepository } = require('../dist/repositories/mapping-exception-repository');
  const repo = new MappingExceptionRepository(db);
  const profile_id = 'da9da598-faf0-41f3-9568-24d9c386dc90';
  const now = '2026-01-01T00:00:00.000Z';
  db.exec("INSERT INTO process_defs(process_code,process_name) VALUES ('READER','合成工艺')");
  db.exec("INSERT INTO field_dictionary(field_code,field_name,unit,process_code) VALUES ('reader_t','温度','c','READER')");
  db.prepare(`INSERT INTO source_profiles (
    profile_id,version,revision,source_system_code,source_system_name,process_code,
    file_name_regex,adapter_kind,layout,header_row,header_fingerprint_sha256,
    default_timezone,status,current_mapping_revision,created_by_user_id,created_by_name,
    approved_by_user_id,approved_by_name,approved_at,created_at,updated_at
  ) VALUES (?,1,1,'READER','合成来源','READER','^reader[.]csv$','csv','wide',1,?,
    'UTC','approved',0,?,?,?,?,?,?,?)`).run(profile_id, 'a'.repeat(64),
    author.id, author.display_name, admin.id, admin.display_name, now, now, now);
  const row = repo.insert({
    fingerprint_sha256: 'b'.repeat(64), import_batch_id: null, source_kind: 'LIMS',
    profile_id, profile_version: 1, process_code: 'READER', exception_type: 'UNMAPPED_TAG',
    conflict_kind: 'NO_MAPPING', raw_tag: 'Reader.T', raw_tag_normalized: 'READER.T',
    field_code: null, sampled_at: now, candidate_value: 0, source_unit: 'c', target_unit: null,
    candidates: [], evidence: { reason: '合成未映射位号' },
    actor: { userId: author.id, operatorName: author.display_name }, created_at: now,
  }).view;
  return repo.proposeRule({
    exception_id: row.exception_id, expected_row_revision: row.row_revision,
    proposed_rule: { raw_tag: row.raw_tag, field_code: 'reader_t', scale_factor: 1,
      offset_value: 0, source_unit: 'c', target_unit: 'c' },
    resolution_note: '待审批', updated_at: now,
  });
}

function denied(result, code, message) {
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, code);
  assert.equal(Object.hasOwn(result, 'data'), false);
  if (message) assert.match(result.errorMsg, message);
}

function data(result) {
  assert.equal(result.ok, true, result.errorMsg);
  return result.data;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-legacy-readers-'));
  const handlers = new Map(), choices = [];
  const electron = {
    app: { isPackaged: true, getPath: () => dir, getAppPath: () => path.resolve(__dirname, '..') },
    ipcMain: { handle(name, listener) {
      assert(!handlers.has(name), name);
      handlers.set(name, listener);
    } },
    dialog: { async showOpenDialog() {
      assert(choices.length, '不得在未授权状态唤起选择框');
      return choices.shift();
    } },
  };
  const load = Module._load;
  Module._load = function (id) { return id === 'electron' ? electron : load.apply(this, arguments); };
  let database, session;
  try {
    database = require('../dist/main/database');
    const db = database.createSeedDeliveryDatabase(path.join(dir, 'synthetic.db'));
    session = require('../dist/main/ipc-context');
    const ctx = session.createIpcContext();
    require('../dist/main/ipc-auth-gate').withAuthGate(() => {
      require('../dist/main/ipc/mapping-exception').registerMappingExceptionHandlers(ctx);
      require('../dist/main/ipc/mapping-revision').registerMappingRevisionHandlers(ctx);
      require('../dist/main/ipc/mes-erp').registerMesErpHandlers(ctx);
      require('../dist/main/ipc/lims-import').registerLimsImportHandlers(ctx);
    });
    const pending = seed(db);
    const get = { exception_id: pending.exception_id };
    const rule = { ...get, expected_row_revision: pending.row_revision };
    const revision = { profile_id: pending.profile_id, profile_version: 1,
      expected_mapping_revision: 0, proposed_mappings: [pending.proposed_rule] };
    const filePath = path.join(dir, 'lots.csv'), other = path.join(dir, 'lots.txt');
    const csv = 'lot_no,material_code,material_name,quantity,unit\nLOT01,M001,Sample,12.5,kg\n';
    for (const file of [filePath, other]) fs.writeFileSync(file, csv);
    const preview = { filePath, exportKind: 'material_lot' };
    const call = (channel, input, id = 71) => handlers.get(channel)({ sender: { id, isDestroyed: () => false } }, input);
    const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
    const before = changes();
    db.pragma('query_only = ON');

    session.setCurrentUser(null);
    denied(call('mappingException:get', get), 'UNAUTHORIZED');
    denied(call('mappingException:previewRuleImpact', rule), 'UNAUTHORIZED');
    denied(call('mappingRevision:previewImpact', revision), 'UNAUTHORIZED');
    denied(await call('mesErp:pickFile'), 'UNAUTHORIZED');
    denied(await call('mesErp:previewFile', preview), 'UNAUTHORIZED');
    console.log('PASS 5 个入口均经过真实登录闸；未登录不弹框');

    session.setCurrentUser(author);
    const detail = data(call('mappingException:get', get));
    assert.equal(detail.exception_id, get.exception_id);
    assert.equal(detail.created_by_user_id, author.id);
    assert.equal(detail.created_by_name, author.display_name);
    assert.equal(detail.candidate_value, 0);
    assert.equal(detail.status, 'PENDING_APPROVAL');
    denied(call('mappingException:get', { ...get, created_by_user_id: admin.id }), 'SCHEMA_VALIDATION_FAILED');
    denied(call('mappingException:get', { exception_id: '4dcce709-a379-4b7a-aa72-181888749809' }), 'MAPEXC_NOT_FOUND');
    denied(call('mappingException:previewRuleImpact', rule), 'MAPPING_EXCEPTION_PREVIEW_FAILED', /管理员/);
    denied(call('mappingRevision:previewImpact', revision), 'UNAUTHORIZED', /管理员/);
    console.log('PASS 例外详情、作者与零值保真，伪造字段和缺失记录拒绝，普通用户不可预览影响');

    session.setCurrentUser(admin);
    denied(call('mappingException:previewRuleImpact', { ...rule, expected_row_revision: 1 }), 'MAPEXC_REVISION_CONFLICT');
    denied(call('mappingRevision:previewImpact', { ...revision, proposed_mappings: [] }), 'SCHEMA_VALIDATION_FAILED');
    const single = data(call('mappingException:previewRuleImpact', rule));
    const full = data(call('mappingRevision:previewImpact', revision));
    assert.equal(single.mapping_count, 1);
    assert.deepEqual(full.impact_scope.changed_raw_tags, ['READER.T']);
    assert.equal(full.impact_scope.base_mapping_revision, 0);
    assert.equal(full.impact_scope.proposed_mapping_revision, 1);
    assert.deepEqual(single.impact_scope, full.impact_scope);
    assert.match(full.impact_scope_sha256, /^[0-9a-f]{64}$/);
    assert.equal(single.impact_scope_sha256, full.impact_scope_sha256);
    console.log('PASS 管理员两路影响范围与摘要一致，陈旧行版本及空映射拒绝');

    session.setCurrentUser(author);
    const noGrant = result => denied(result, 'PREVIEW_FAILED', /当前窗口选择|授权已过期/);
    noGrant(await call('mesErp:previewFile', preview));
    choices.push({ canceled: true, filePaths: [filePath] }, { canceled: false, filePaths: [] });
    assert.equal(data(await call('mesErp:pickFile')), null);
    assert.equal(data(await call('mesErp:pickFile')), null);
    noGrant(await call('mesErp:previewFile', preview));
    choices.push({ canceled: false, filePaths: [other] }, { canceled: false, filePaths: [filePath] });
    assert.equal(data(await call('mesErp:pickFile')), other);
    denied(await call('mesErp:previewFile', { ...preview, filePath: other }), 'PREVIEW_FAILED', /扩展名/);
    assert.equal(data(await call('mesErp:pickFile')), filePath);
    noGrant(await call('mesErp:previewFile', preview, 72));
    denied(await call('mesErp:previewFile', { ...preview, exportKind: 'invalid' }), 'SCHEMA_VALIDATION_FAILED');
    const mismatch = data(await call('mesErp:previewFile', { ...preview, exportKind: 'purchase_price' }));
    assert.equal(mismatch.validation.ok, false);
    assert.equal(mismatch.mapped, null);
    const result = data(await call('mesErp:previewFile', preview));
    assert.equal(result.validation.ok, true);
    assert.equal(result.mapped.records.length, 1);
    assert.equal(result.mapped.records[0].recordId, 'LOT01');
    assert.equal(result.quality.mappedReadings, 1);
    assert.equal(choices.length, 0);
    session.setCurrentUser(null);
    denied(await call('mesErp:previewFile', preview), 'UNAUTHORIZED');
    const labPath = path.join(dir, 'lab.csv');
    fs.writeFileSync(labPath, 'sample_no,batch_no,sampled_at,tested_at,review_status,method_no,item,value,unit\n' +
      'S1,B1,2026-01-01 10:00:00,2026-01-01 11:00:00,approved,M1,Temperature,12.5,c\n');
    const lab = { file_path: labPath, process_code: 'READER' };
    const nextAdmin = { ...admin, id: 43, username: 'review43', display_name: '合成第二人' };
    const selected = require('../dist/main/selected-file-access');
    assert.throws(() => selected.grantSelectedFile(10, filePath), /会话/);
    session.setCurrentUser(admin);
    const oldSession = session.getSessionEndSignal();
    selected.grantSelectedFile(10, filePath); // 保持既有后台两参调用契约
    const direct = () => selected.assertSelectedFileAccess(10, filePath, ['csv'], 1024);
    assert.equal(direct(), fs.realpathSync.native(filePath));
    session.setCurrentUser(nextAdmin);
    assert.throws(direct, /未由当前窗口选择/);
    assert.throws(() => selected.grantSelectedFile(10, filePath, oldSession), /会话/);
    assert.throws(direct, /未由当前窗口选择/);

    for (const [pick, read, args, chosen, failCode] of [
      ['mesErp:pickFile', 'mesErp:previewFile', preview, filePath, 'PREVIEW_FAILED'],
      ['limsImport:pickFile', 'limsImport:previewOperator', lab, labPath, 'LIMS_PREVIEW_FAILED'],
    ]) {
      const choose = async () => {
        choices.push({ canceled: false, filePaths: [chosen] });
        assert.equal(data(await call(pick)), chosen);
      };
      const fresh = async () => {
        const value = data(await call(read, args));
        if (args === lab) assert.equal(value.summary.recordCount, 1);
        else assert.equal(value.mapped.records[0].recordId, 'LOT01');
      };
      const unselected = async (id = 71) =>
        denied(await call(read, args, id), failCode, /当前窗口选择|授权已过期/);

      session.setCurrentUser(admin);
      await choose();
      await fresh();
      await unselected(72);
      session.setCurrentUser(nextAdmin);
      await unselected();
      await choose();
      session.setCurrentUser({ ...nextAdmin });
      await unselected();
      await choose();
      session.setIsAuthenticated(false);
      denied(await call(read, args), 'UNAUTHORIZED');
      session.setIsAuthenticated(true);
      await unselected();
      await choose();
      session.setCurrentUser(null);
      session.setCurrentUser(nextAdmin);
      await unselected();

      // 尚未关闭的旧会话选择框不能给新会话授权。
      let finish;
      choices.push(new Promise(resolve => { finish = resolve; }));
      const waiting = call(pick);
      session.setCurrentUser(admin);
      finish({ canceled: false, filePaths: [chosen] });
      denied(await waiting, 'UNAUTHORIZED');
      await unselected();
      let rejectOld;
      choices.push(new Promise((_, reject) => { rejectOld = reject; }));
      const staleDialog = call(pick);
      session.setCurrentUser({ ...admin });
      rejectOld(new Error(chosen));
      const stale = await staleDialog;
      denied(stale, 'UNAUTHORIZED');
      assert(!stale.errorMsg.includes(chosen));
      await unselected();
      await choose();
      // 调用在真实解析的 await 处挂起，换代后不得向新会话返回旧数据。
      const reading = call(read, args);
      session.setCurrentUser({ ...admin });
      denied(await reading, 'UNAUTHORIZED');
      await unselected();
      const now = Date.now;
      try {
        const start = now();
        Date.now = () => start;
        await choose();
        Date.now = () => start + 599999;
        await fresh();
        Date.now = () => start + 600000;
        await unselected();
      } finally { Date.now = now; }
      await choose();
      await fresh();
      console.log('PASS', read, '换人、同人重登、锁屏、登出、迟到选择与预览、异窗口、超时、重选');
    }
    assert.equal(choices.length, 0);
    assert.equal(fs.readFileSync(filePath, 'utf8'), csv);
    assert.equal(db.pragma('query_only', { simple: true }), 1);
    assert.equal(changes(), before);
    console.log('PASS 选择、取消、同窗口预览、异窗口拒绝、扩展/DTO/表头边界及登出拒绝；SQLite 写入增量 0');
  } finally {
    session?.setCurrentUser(null);
    database?.closeDatabase();
    await require('../dist/main/logger').closeLogStream();
    Module._load = load;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
