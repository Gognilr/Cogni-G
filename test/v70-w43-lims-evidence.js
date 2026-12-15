/** Node 24 only. Synthetic files and in-memory SQLite. No live Electron, production database or model jobs. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const ts = require('typescript');
const { DatabaseSync } = require('node:sqlite');
const { z } = require('zod');
const root = path.join(__dirname, '..', 'src');
const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'lims-evidence-'));
const file = path.join(tmp, 'synthetic.csv');
const db = new DatabaseSync(':memory:');
const modules = { path, crypto, fs, zod: { z } };
function load(name) {
  const source = fs.readFileSync(path.join(root, name + '.ts'), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true,
  } }).outputText;
  const out = {};
  vm.compileFunction(js, ['exports', 'require'], { filename: name })(out, id => {
    const key = id.startsWith('.') ? path.posix.join(path.posix.dirname(name), id) : id;
    if (!Object.hasOwn(modules, key)) throw new Error('Unexpected dependency: ' + key);
    return modules[key];
  });
  return (modules[name] = out);
}
const handlers = {};
let session = new AbortController().signal;
let actor = 71, seq = 0, nudges = 0, failFreeze = false;
const event = { sender: { id: 1, isDestroyed: () => false } };
const profile = 'PROCESS_A';
const call = (name, input, sender = event, token = 'synthetic') => handlers['limsImport:' + name](sender, input, token);
const text = (stamp, extra = '') => 'sample_no,sampled_at,tested_at,status,method,item,value' +
  (extra ? ',sample_time' : '') + '\nS' + (++seq) + ',' + stamp + ',2026-10-02 08:00:00,approved,M,F,0' + extra + '\n';
const base = { file_path: file, process_code: profile };
const count = () => db.prepare('SELECT COUNT(*) n FROM historian_import_batches').get().n;
const latest = () => db.prepare('SELECT l.*,b.file_sha256,b.process_code FROM data_lineage_records l ' +
  'JOIN historian_import_batches b ON b.batch_id=l.import_batch_id ORDER BY l.rowid DESC LIMIT 1').get();
const metadata = row => JSON.parse(row.original_value_json).originalValue;
const bind = (pv, zone) => ({ ...base, expected_file_sha256: pv.fileSha256, preview_nonce: pv.previewNonce,
  ...(zone ? { source_timezone: zone } : {}) });
async function preview(stamp, extra) {
  fs.writeFileSync(file, text(stamp, extra));
  const r = await call('previewOperator', base);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.data.automaticMapping.status, 'READY');
  return r.data;
}
let checks = 0;
function pass(name) { console.log('PASS', ++checks, name); }
async function denied(input, code, sender, token) {
  const before = count(), jobs = nudges;
  const r = await call('importOperator', input, sender, token);
  assert.equal(r.errorCode, code, JSON.stringify(r));
  assert.equal(count(), before);
  assert.equal(nudges, jobs);
}
function init() {
  db.exec([
    'CREATE TABLE field_dictionary(field_code,process_code)',
    "INSERT INTO field_dictionary VALUES('FIELD','PROCESS_A')",
    'CREATE TABLE historian_field_keys(field_id,field_code)',
    'CREATE TABLE historian_observations(field_id,sampled_second)',
    'CREATE TABLE historian_import_batches(batch_id INTEGER PRIMARY KEY,file_name,file_sha256 UNIQUE,row_count,' +
      'time_from,time_to,status,imported_by,process_code,template_id,template_name,source_declared_by,source_declared_at,data_origin)',
    'CREATE TABLE historian_receipt_bindings(batch_id,profile_id,profile_version,mapping_revision,reason,actor_name,created_at)',
    'CREATE TABLE data_lineage_records(id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,' +
      'quality_grade,source_system,source_tag,source_record_id,source_file_sha256,source_locator,import_batch_id,' +
      'source_declared_by,source_declared_at,verified_by,verified_at,verification_note,original_value_json,current_value_json,' +
      'unit,timestamp,quality_code,batch_id,version,created_at)',
  ].join(';'));
  db.transaction = fn => () => {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  load('services/file-adapters/types');
  load('services/file-adapters/shared');
  load('services/file-adapters/read-recipe');
  const csv = new (load('services/file-adapters/csv-adapter').CsvFileAdapter)();
  const json = new (load('services/file-adapters/json-adapter').JsonFileAdapter)();
  modules['services/file-adapters/index'] = { resolveAdapter: p => p.endsWith('.json') ? json : csv };
  modules['services/handover-template-service'] = { retainedHandoverExampleRow: () => -1 };
  const adapter = load('services/file-adapters/lims-adapter');
  modules['services/file-adapters'] = { ...adapter, ...modules['services/file-adapters/shared'] };
  modules['main/database'] = { getDatabase: () => db };
  modules['services/ml-lineage-invalidation-service'] = {};
  modules['services/authorized-historian-reader'] = {};
  load('services/industrial-data-point');
  load('services/data-provenance-service');
  load('services/import-receipt-service');
  load('services/historian-field-read-service');
  load('services/historian-reading-identity');
  load('services/lab-evidence-instant');
  Object.assign(modules, {
    'services/observation-ingestion-service': { ingestObservations: () => ({ created: 1 }) },
    'services/automatic-mapping-decision-service': {
      computeAutomaticMappingHeaderFingerprint: () => 'synthetic',
      AutomaticMappingDecisionService: class {
        buildPlan() { return {
          summary: { blocked: 0, needs_confirmation: 0, auto_apply: 1, ignored: 0, total: 1 },
          decisions: [{ disposition: 'AUTO_APPLY', raw_tag: 'F',
            applied_mapping: { field_code: 'FIELD', scale_factor: 1, offset_value: 0 } }],
        }; }
      },
    },
    'services/source-profile-service': { SourceProfileService: class { matchPreview() { return { outcome: 'NO_MATCH' }; } } },
    'services/duplicate-import-preview': { duplicateImportPreview: () => null },
    'repositories/mapping-revision-repository': { MappingRevisionRepository: class {} },
    'repositories/audit-repository': { auditRepository: { writeAuditLog() {} } },
    'services/mapping-revision-service': { MappingRevisionService: class {
      freezeImportReceipt(arg, op) {
        if (failFreeze) throw new Error('rollback');
        assert.equal(op.userId, actor);
      }
    } },
    'services/operator-mapping-confirmation-service': {
      OperatorMappingConfirmationError: class extends Error {},
      ConfirmOperatorMappingsSchema: z.object({ file_path: z.string(), process_code: z.string(), choices: z.array(z.object({})) }),
      OperatorMappingConfirmationService: class { confirm() { return { mapping_revision: 1 }; } },
    },
  });
  load('services/lims-import-service');
  load('services/lims-operator-import-service');
  Object.assign(modules, {
    electron: { ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
      dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [file] }) } },
    'services/ml-engine-orchestrator': { mlEngineOrchestrator: { nudge: () => { nudges++; } } },
    'services/production-batch-access-service': { productionBatchAccessService: { assertProcessScope() {} } },
    'main/ipc-context': { getSessionEndSignal: () => session },
    'main/ipc-capabilities': { capabilityManager: { verify: token => { assert.equal(token, 'synthetic'); } } },
    'main/ipc-result': { ipcOk: data => ({ ok: true, data }), ipcErr: (errorCode, msg) => ({ ok: false, errorCode, msg }) },
    'main/ipc-policy': { parseIpcInput(schema, input) {
      const parsed = schema.safeParse(input);
      return parsed.success ? { ok: true, data: parsed.data } : { ok: false, result: { errorCode: 'INVALID' } };
    } },
    'main/rebind-scheduler': { kickRebindJobs() {} },
    'main/selected-file-access': {
      assertSelectedFileAccess: (_, p) => p, grantSelectedFile() {}, isFileSessionCurrent: s => s === session,
    },
  });
  load('main/ipc/lims-import').registerLimsImportHandlers({
    requireAuth() {}, currentUser: () => ({ id: actor }), actor: () => ({ userId: actor, name: 'synthetic' }),
  });
}
async function testImport() {
  const wall = '2026-10-01 08:30:00';
  const utc = '2026-10-01T00:30:00.000Z';
  const offset = '2026-10-01T08:30:00.126+08:00';
  for (const [stamp, zone, basis, expected, minutes] of [
    [wall, 'Asia/Shanghai', 'DECLARED_ZONE', utc, 480],
    [wall, 'Asia/Tokyo', 'DECLARED_ZONE', '2026-09-30T23:30:00.000Z', 540],
    [wall, 'UTC', 'DECLARED_ZONE', '2026-10-01T08:30:00.000Z', 0],
    [utc, undefined, 'OFFSET', utc, 0],
    [offset, undefined, 'OFFSET', '2026-10-01T00:30:00.126Z', 480],
    [offset, 'Asia/Shanghai', 'OFFSET_AND_ZONE', '2026-10-01T00:30:00.126Z', 480],
  ]) {
    const pv = await preview(stamp);
    const r = await call('importOperator', bind(pv, zone));
    assert.ok(r.ok, JSON.stringify(r));
    const row = latest(), raw = metadata(row);
    assert.equal(row.entity_id, JSON.stringify(['historian_field_reading.v1', 'FIELD', row.timestamp]));
    assert.equal(row.timestamp, raw.sampledAt);
    assert.equal(row.file_sha256, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
    assert.equal(row.file_sha256, row.source_file_sha256);
    assert.equal(row.import_batch_id, r.data.batchId);
    assert.equal(row.process_code, profile);
    assert.equal(row.current_value_json, '0');
    assert.deepEqual(raw.labEvidenceV1, {
      sourceUserId: actor, processCode: profile, importBatchId: r.data.batchId, fileSha256: pv.fileSha256,
      sourceRow: 2, fieldCode: 'FIELD', readingKey: row.entity_id, rawSampledAt: stamp, sourceTimezone: zone ?? null,
      observedAt: expected, offsetMinutes: minutes, basis, wallSampledAt: row.timestamp,
    });
    pass(basis + ' ' + stamp + ' ' + (zone || ''));
  }
  for (const [name, stamp, zone, extra] of [
    ['no zone', wall], ['offset conflict', offset, 'Asia/Tokyo'],
    ['duplicate time aliases', wall, 'UTC', ',2026-10-01 01:02:03'],
    ['wrong field process', wall, 'UTC'], ['legacy request', utc],
    ['DST overlap', '1991-09-15 01:30:00', 'Asia/Shanghai'],
    ['DST gap', '1991-04-14 02:30:00', 'Asia/Shanghai'],
  ]) {
    if (name === 'wrong field process') db.exec("UPDATE field_dictionary SET process_code='OTHER'");
    const pv = await preview(stamp, extra);
    const r = await call('importOperator', name === 'legacy request' ? base : bind(pv, zone));
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(metadata(latest()).labEvidenceV1, undefined);
    db.exec("UPDATE field_dictionary SET process_code='PROCESS_A'");
    pass('ordinary only: ' + name);
  }
  const old = latest();
  await denied(bind((await call('previewOperator', base)).data, 'UTC'), 'LIMS_FILE_ALREADY_IMPORTED');
  assert.deepEqual(latest(), old);
  pass('duplicate receipt cannot be upgraded');
  const adapter = modules['services/file-adapters'].limsFileAdapter;
  const parsed = await adapter.parseLocalFile(file);
  const mapped = () => adapter.mapFields(parsed, new Map([['F', { field_code: 'FIELD' }]])).records[0];
  parsed.kind = 'excel';
  assert.equal(mapped().rawSampledAt, undefined);
  parsed.rows[1][1] = offset;
  assert.equal(mapped().rawSampledAt, offset);
  parsed.kind = 'csv';
  parsed.encodingLossy = true;
  assert.equal(mapped().rawSampledAt, undefined);
  const json = path.join(tmp, 'sample.json');
  fs.writeFileSync(json, JSON.stringify(parsed.rows));
  const fromJson = await adapter.parseLocalFile(json);
  assert.equal(adapter.mapFields(fromJson, new Map([['F', { field_code: 'FIELD' }]])).records[0].rawSampledAt, offset);
  pass('Excel cell provenance boundary (synthetic rows), lossy decoding and real JSON adapter');
  const stale = 'LIMS_PREVIEW_EXPIRED';
  let good = bind(await preview(wall), 'UTC');
  for (const payload of [{ ...base, source_timezone: 'UTC' }, { ...good, preview_nonce: undefined },
    { ...good, expected_file_sha256: undefined }, { ...good, expected_file_sha256: '0'.repeat(64) },
    { ...good, process_code: 'OTHER' }, { ...good, file_path: file + '.csv' }]) await denied(payload, stale);
  await denied(good, stale, { sender: { id: 2 } });
  await denied({ ...good, sourceUserId: actor + 1 }, 'INVALID');
  await denied({ ...good, source_timezone: 'GMT+8' }, 'INVALID');
  await denied(good, 'LIMS_IMPORT_FAILED', event, 'wrong');
  actor++;
  await denied(good, stale);
  actor--;
  session = new AbortController().signal;
  await denied(good, stale);
  pass('reject missing binding, wrong SHA/process/path/window, forged user, bad zone/token, actor or session switch');
  good = bind(await preview(wall), 'UTC');
  await call('pickFile');
  await denied(good, stale);
  good = bind((await call('previewOperator', base)).data, 'UTC');
  const newer = bind((await call('previewOperator', base)).data, 'UTC');
  assert.notEqual(good.preview_nonce, newer.preview_nonce);
  await denied(good, stale);
  const late = call('previewOperator', base);
  const current = call('previewOperator', base);
  assert.equal((await late).errorCode, stale);
  assert.ok((await current).ok);
  pass('reselect same file, same SHA, old nonce and delayed preview');
  good = bind(await preview(wall), 'UTC');
  const confirmation = await call('confirmOperatorMappings', { ...base, choices: [{}] });
  assert.ok(confirmation.ok, JSON.stringify(confirmation));
  await denied(good, stale);
  const refreshed = bind(confirmation.data.preview, 'UTC');
  assert.notEqual(refreshed.preview_nonce, good.preview_nonce);
  assert.ok((await call('importOperator', refreshed)).ok);
  assert.equal(metadata(latest()).labEvidenceV1.sourceTimezone, 'UTC');
  pass('mapping confirmation renews binding and invalidates previous preview');
  good = bind(await preview(wall), 'UTC');
  fs.writeFileSync(file, text(offset));
  await denied(good, 'LIMS_FILE_CHANGED');
  good = bind(await preview(wall), 'UTC');
  const read = adapter.parseLocalFile.bind(adapter);
  let reads = 0;
  adapter.parseLocalFile = async p => {
    const result = await read(p);
    if (++reads === 3) fs.writeFileSync(file, text(offset));
    return result;
  };
  await denied(good, 'LIMS_FILE_CHANGED');
  assert.equal(reads, 3);
  adapter.parseLocalFile = read;
  pass('file changed after confirmation or during final parse');
  good = bind(await preview(wall), 'UTC');
  const inFlight = denied(good, stale);
  session = new AbortController().signal;
  await inFlight;
  good = bind(await preview(wall), 'UTC');
  const pending = denied(good, stale);
  await call('pickFile');
  await pending;
  pass('mid-import same-user new session and reselect');
  good = bind(await preview(wall), 'UTC');
  const both = await Promise.all([call('importOperator', good), call('importOperator', good)]);
  assert.ok(both[0].ok);
  assert.equal(both[1].errorCode, stale);
  await denied(good, stale);
  pass('single claim and replay refused');
  good = bind(await preview(wall), 'UTC');
  const prior = latest();
  failFreeze = true;
  await denied(good, 'LIMS_IMPORT_FAILED');
  failFreeze = false;
  assert.deepEqual(latest(), prior);
  pass('failed mapping freeze rolls back receipt and lineage');
}
async function testPanel() {
  const actions = {}, inputs = [], container = {};
  const gwAction = Object.assign(name => name, { on: (_, name) => name });
  const limsImport = {
    pickFile: () => call('pickFile'),
    previewOperator: input => call('previewOperator', input),
    importOperator: (input, token) => { inputs.push(input); return call('importOperator', input, event, token); },
  };
  const sandbox = {
    currentUserInfo: { id: actor },
    window: { api: { limsImport, graph: { listProcesses: async () => ({ ok: true, data: [] }) } } },
    t: key => key, escapeHtml: String, gwAction, icon: () => '', gwEmpty: () => '',
    gwRegisterActions: map => Object.assign(actions, map),
    gwSelect: opts => opts.id + '=' + opts.value + ';' + opts.options.map(o => o.label).join('|'),
    document: { getElementById: () => null }, showToast() {}, gwApiErr: (_, msg) => msg,
    requestCapabilityToken: async () => 'synthetic',
  };
  const script = fs.readFileSync(path.join(root, 'renderer/pages/data-gateway/operator-import-panel.js'), 'utf8');
  vm.runInNewContext(script, sandbox);
  const api = sandbox.window.GwOperatorImport;
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const wall = '2026-10-01 08:30:00';
  const pick = async () => {
    fs.writeFileSync(file, text(wall));
    await api.pickFile('lims');
    assert.match(container.innerHTML, /opLimsTimezone=;未声明/);
  };
  const set = value => actions['op.setLimsTimezone']({ value });
  const confirm = async () => { actions['op.confirmLimsImport'](); await tick(); };
  await api.render(container, { processCode: profile });
  await pick();
  actions['op.setTimezone']({ value: 'Asia/Tokyo' });
  await confirm();
  assert.equal(inputs.length, 1);
  assert.ok(!('source_timezone' in inputs[0]));
  assert.equal(metadata(latest()).labEvidenceV1, undefined);
  assert.match(container.innerHTML, /导入完成/);
  pass('panel never inherits default or timeseries zone');
  await pick();
  set('Asia/Tokyo');
  await confirm();
  assert.equal(inputs[1].source_timezone, 'Asia/Tokyo');
  assert.equal(inputs[1].expected_file_sha256, latest().file_sha256);
  assert.equal(metadata(latest()).labEvidenceV1.sourceTimezone, 'Asia/Tokyo');
  assert.equal(metadata(latest()).labEvidenceV1.sourceUserId, actor);
  pass('panel to handler and SQLite lineage');
  await pick();
  set('Asia/Shanghai');
  await pick();
  await confirm();
  assert.ok(!('source_timezone' in inputs[2]));
  pass('reselect clears declaration');
  let resume;
  sandbox.requestCapabilityToken = () => new Promise(resolve => { resume = resolve; });
  await pick();
  set('UTC');
  actions['op.confirmLimsImport']();
  actions['op.setProcess']({ value: 'OTHER' });
  actions['op.setProcess']({ value: profile });
  await pick();
  resume('synthetic');
  await tick();
  assert.equal(inputs.length, 3);
  pass('panel rejects late token after process ABA');
  actions['op.confirmLimsImport']();
  sandbox.currentUserInfo = { id: actor };
  resume('synthetic');
  await tick();
  assert.equal(inputs.length, 3);
  await api.render(container, { processCode: profile });
  assert.doesNotMatch(container.innerHTML, /opLimsTimezone/);
  pass('panel rejects late token after user replacement');
  const originalPreview = limsImport.previewOperator;
  limsImport.previewOperator = input => new Promise(resolve => { resume = () => resolve(originalPreview(input)); });
  const outstanding = api.pickFile('lims');
  await tick();
  actions['op.setProcess']({ value: 'OTHER' });
  resume();
  await outstanding;
  assert.doesNotMatch(container.innerHTML, /opLimsTimezone/);
  pass('panel rejects late preview');
}
(async () => {
  try {
    init();
    await testImport();
    await testPanel();
    assert.equal(nudges, count());
    console.log('PASS groups=' + checks + ', synthetic receipts=' + count() + ', nudge stubs=' + nudges + ', real jobs=0');
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
