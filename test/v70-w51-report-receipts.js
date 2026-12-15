'use strict';
// Q208: never dial a provider. Exercise real service methods with a scripted response and two in-memory SQLite handles.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript');
const Database = require('better-sqlite3');

function read(relative, imports) {
  const source = fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');
  const result = ts.transpileModule(source, { fileName: relative, reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  assert.deepEqual(result.diagnostics, []);
  const exports = {};
  new Function('require', 'exports', result.outputText)(key => {
    assert(Object.hasOwn(imports, key), 'Unexpected import: ' + key);
    return imports[key];
  }, exports);
  return exports;
}

async function run() {
  let status, body, aborted, complete, calls = 0;
  const transport = { request(options, receive) {
    assert.equal(options.hostname, 'fixture.invalid');
    calls++;
    const req = new EventEmitter();
    req.write = () => {};
    req.end = () => {
      const res = Object.assign(new EventEmitter(), { statusCode: status, resume() {}, complete });
      receive(res);
      if (aborted) res.emit('aborted');
      res.emit('data', Buffer.from(body));
      res.emit('end');
    };
    return req;
  } };
  const { localReportService } = read('src/services/local-report-service.ts', {
    http: transport, https: transport, url: require('node:url'),
    '../repositories/audit-repository': { auditRepository: { listDecisionSnapshotsByTask: () => [] } },
    '../repositories/recommendation-repository': { recommendationRepository: {
      listRecommendationsByTask: () => [{ completion_truncated: 1 }] } },
  });
  function generate(code, payload, options = {}) {
    status = code; body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    aborted = options.aborted; complete = options.complete ?? true;
    return localReportService.generate({ task_id: 1, cloud_analysis_text: 'BASE', local_context_pack: null,
      language: options.language }, 'http://fixture.invalid', 'synthetic');
  }
  const good = { choices: [{ message: { content: '  GOOD  ' }, finish_reason: 'stop' }] };
  const bad = [
    [500, { error: 'PRIVATE_SENTINEL' }], [404, good], [302, good], [undefined, good],
    [204, good], [205, good], [206, good], [200, 'bad json'], [200, { error: 'PRIVATE_SENTINEL', ...good }],
    [200, { response: 'PRIVATE_SENTINEL' }], [200, { choices: [] }],
    [200, { choices: [{ message: { content: '  ' } }] }], [200, { choices: [{ message: { content: {} } }] }],
    [200, { choices: [{ message: { content: 'PRIVATE_SENTINEL' }, finish_reason: 'length' }] }],
    [200, good, { aborted: true }], [200, good, { complete: false, language: 'en' }],
  ];
  for (const args of bad) {
    const r = await generate(...args);
    assert.equal(r.success, false, 'bad status/body accepted: ' + args[0]);
    assert.equal(r.source, 'local_fallback');
    assert.match(r.enhanced_report, /BASE$/);
    assert(r.completion_warning);
    assert(!JSON.stringify(r).includes('PRIVATE_SENTINEL'));
  }
  for (const code of [200, 201]) {
    const r = await generate(code, good);
    assert.equal(r.source, 'local_enhanced');
    assert.equal(r.success, true);
    assert.equal(r.enhanced_report, 'GOOD');
    assert(r.completion_warning);
  }
  assert.equal(calls, bad.length + 2);
  console.log('PASS Q208 SCRIPTED RESPONSE FALLBACK: ' + bad.length + ' invalid, 2 accepted');

  const db = new Database(':memory:'), archive = new Database(':memory:');
  try {
    db.exec('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,action_code TEXT,created_at TEXT);' +
      'CREATE TABLE field_classification(classification TEXT, external_send_allowed INTEGER)');
    archive.exec('CREATE TABLE archived_audit_logs(id INTEGER PRIMARY KEY,action_code TEXT,created_at TEXT)');
    const add = db.prepare('INSERT INTO audit_logs VALUES(?,?,?)');
    const older = archive.prepare('INSERT INTO archived_audit_logs VALUES(?,?,?)');
    const codes = ['LAB_REPORT_WRITE_TASK','HANDOVER_FACTS_IMPORTED','SOURCE_MAPPING_REVISION_PUBLISHED',
      'execution_feedback_submitted','OFFLINE_CDP_EXPORTED','capability_auto_granted'];
    codes.forEach((code, i) => (i < 2 ? older : add).run(i + 1, code, '2026-12-10'));
    older.run(3, codes[2], '2026-12-10');
    add.run(7, 'unrelated', '2026-12-10');
    add.run(8, codes[0], '2026-12-01');
    add.run(9, 'capabilityX_not_a_capability_action', '2026-12-10');
    const handles = { getDatabase: () => db, getArchiveDatabase: () => archive };
    const repo = read('src/repositories/audit-repository.ts', {
      '../main/database': handles, '../shared/enums': { TaskType: {} },
    });
    const { complianceReportService: service } = read('src/services/compliance-report-service.ts', {
      '../main/database': handles, '../repositories/audit-repository': repo,
    });
    const stats = () => service.stats('2026-12-09', '2026-12-11');
    const inactive = stats();
    assert.equal(inactive.highRiskOps.total, codes.length);
    for (const key of codes) assert.equal(inactive.highRiskOps.byOp[key], 1);
    assert.equal(inactive.canary.detections, null);
    assert.match(service.buildReportHtml(inactive), /未启用（不适用）/);
    assert.match(service.buildReportHtml(inactive, 'en'), /Inactive \(not applicable\)/);
    db.exec("INSERT INTO field_classification VALUES('C',0)");
    const active = stats();
    assert.equal(active.canary.seedCount, 1);
    assert.equal(active.canary.detections, null);
    assert.match(service.buildReportHtml(active), /无检出统计/);
    assert.match(service.buildReportHtml(active, 'en'), /No detection statistics/);
    console.log('PASS Q208 SQLITE MAIN ARCHIVE OVERLAP AND CANARY EN ZH');
  } finally { db.close(); archive.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
