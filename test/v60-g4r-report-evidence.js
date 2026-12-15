'use strict';

/* G4r：证据页只陈述本机已登记事实；导出文件按字节 SHA-256 可回查，篡改必须失配。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

// 04-M：只替换临时测试库的 SELECT 输入，不触碰真实快照、文件或登记。
function checkGateSummary(db, service) {
  const prepare = db.prepare;
  const old = Object.getOwnPropertyDescriptor(db, 'prepare');
  const current = {status:'VALID', version:2, proc:'P', batch:'A', rec:null, successor:null,
    invalid:null, published:'2026-01-03T00:00:00Z'};
  let row, sqls;
  function run(override, state, locale='zh') {
    row = { ...current, ...override };
    sqls = [];
    const result = service.buildTaskAppendix(7, locale);
    assert.ok(!sqls.some(q => /task_file_evidence_snapshots|evidence_json/i.test(q)));
    assert.strictEqual(sqls.filter(q => /production_evidence_snapshots/.test(q)).length, 1);
    assert.strictEqual(result.evidence.evidence_gate?.snapshot_state, state);
    assert.ok(!JSON.stringify(result.evidence).includes('QUALIFIED'));
    assert.match(result.html, locale === 'en' ? /not verified/i : /未核实/);
    assert.match(result.html, locale === 'en' ? /Direct file hashes not verified/ : /未核实直接关联的文件哈希/);
    assert.ok(!result.html.includes('QUALIFIED'));
    return result;
  }
  try {
    db.prepare = function(q) {
      sqls.push(q);
      if (/FROM analysis_tasks/.test(q)) return prepare.call(db,
        "WITH analysis_tasks(id,task_code,process_code,production_batch_id) AS (VALUES(7,'DEMO','P','A')) " + q);
      if (!/FROM production_evidence_snapshots/.test(q)) throw Error('Optional data unavailable');
      if (row.missing) throw Error('Legacy schema');
      // 上一行即使为 VALID 也不能用来替换当前行。
      const fields = [row.grade ?? 'A',row.status,row.version,row.proc,row.batch,row.rec,row.successor,row.invalid,row.published,row.reason ?? null];
      const statement = prepare.call(db, `WITH production_evidence_snapshots(
        rowid,id,task_id,created_at,evidence_status,data_grade,model_status,ood_status,rule_status,safety_status,economic_status,
        snapshot_status,snapshot_contract_version,process_code,batch_id,recommendation_id,superseded_by_snapshot_id,invalidated_at,published_at,invalidation_reason)
        AS (VALUES (1,'old',7,'2026-01-01','QUALIFIED','A','ok','ok','ok','ok','ok','VALID',2,'P','A',NULL,NULL,NULL,'2026-01-01',NULL),
                   (2,'new',7,'2026-01-03','QUALIFIED',?,'ok','ok','ok','ok','ok',?,?,?,?,?,?,?,?,?)) ` + q);
      return { get: (...params) => statement.get(...fields, ...params) };
    };
    const meta = run({}, 'VALID_UNVERIFIED');
    assert.match(meta.evidence.evidence_gate.projection_sha256, /^[a-f0-9]{64}$/);
    assert.notEqual(meta.evidence_sha256,run({grade:'C'},'VALID_UNVERIFIED').evidence_sha256);
    assert.equal(run({batch:'B'},'UNKNOWN').evidence.evidence_gate.projection_sha256, null);
    const stale = run({status:'STALE'}, 'STALE');
    const revoked = run({status:'REVOKED'}, 'REVOKED', 'en');
    assert.match(stale.html, /已失效/);
    assert.match(revoked.html, /revoked/i);
    assert.strictEqual(new Set([meta,stale,revoked].map(r=>r.evidence_sha256)).size,3);
    assert.strictEqual(stale.evidence_sha256,run({status:'STALE'},'STALE','en').evidence_sha256);
    run({successor:'other'},'SUPERSEDED');
    for (const bad of [{version:1},{batch:'B'},{proc:'Q'},{rec:13},{published:null},
        {invalid:'2026-01-04'}, {reason:'invalidated'}, {status:'other'}, {missing:true}]) run(bad,'UNKNOWN');
  } finally {
    if (old) Object.defineProperty(db, 'prepare', old);
    else delete db.prepare;
  }
}

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-g4r-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'g4r.db'));
    const db = database.getDatabase(); const now = '2026-07-27T00:00:00.000Z';
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks (task_code,task_name,task_type,task_status,creator_name,target_summary,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('G4R-TASK', 'report evidence', 'current_optimization', 'review_completed', 'G4r', 'evidence', now, now).lastInsertRowid);
    db.prepare(`INSERT INTO historian_import_batches (file_name,file_sha256,row_count,status,imported_by,source_declared_by,source_declared_at)
      VALUES (?,?,?,?,?,?,?)`).run('source.csv', 'a'.repeat(64), 1, 'imported', 'G4r', 'G4r', now);
    const batchId = Number(db.prepare('SELECT batch_id FROM historian_import_batches ORDER BY batch_id DESC LIMIT 1').get().batch_id);
    db.prepare(`INSERT INTO data_lineage_records (id,entity_type,entity_id,field_code,value_kind,acquisition_source,verification_status,quality_grade,source_system,source_file_sha256,source_locator,import_batch_id,source_declared_by,source_declared_at,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('g4r-lineage', 'task', String(taskId), null, 'OBSERVED', 'FILE', 'VERIFIED', 'A', 'historian_export', 'a'.repeat(64), 'row:2', batchId, 'G4r', now, now);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM data_lineage_records WHERE entity_type=? AND entity_id=?').get('task', String(taskId)).n, 1, '夹具必须写入任务级来源血缘');
    db.prepare(`INSERT INTO decision_run_manifests (entity_type,entity_id,task_id,input_snapshot_sha256,model_version,settings_json,manifest_sha256,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('offline_import', taskId, taskId, 'b'.repeat(64), 'g4r-model', JSON.stringify({ config_version: 7 }), 'c'.repeat(64), now);
    const manifestId = Number(db.prepare('SELECT id FROM decision_run_manifests ORDER BY id DESC LIMIT 1').get().id);
    db.prepare(`INSERT INTO decision_run_snapshots (manifest_id,schema_version,payload_json,payload_sha256,encryption_mode) VALUES (?,?,?,?,?)`)
      .run(manifestId, 1, '{}', 'd'.repeat(64), 'none');
    const { reportEvidenceService } = require(path.join(root, 'dist', 'services', 'report-evidence-service'));
    const page = reportEvidenceService.buildTaskAppendix(taskId, 'zh');
    assert.match(page.html, /报告证据页/); assert.match(page.html, new RegExp('a'.repeat(64)));
    assert.match(page.html, /配置版本/); assert.match(page.html, /g4r-model/);
    assert.match(page.evidence_sha256, /^[a-f0-9]{64}$/);
    checkGateSummary(db, reportEvidenceService);
    const { reportRegistryService } = require(path.join(root, 'dist', 'services', 'report-registry-service'));
    const id = reportRegistryService.register('<p>G4r</p>', 'pdf', { name: 'G4r' }, { entity_type: 'task', entity_id: taskId, report_type: 'formal_task_analysis' });
    const bytes = Buffer.from('registered-pdf-bytes'); const sha = reportRegistryService.recordArtifact(id, bytes);
    assert.strictEqual(reportRegistryService.verifyArtifact(bytes).registered, true, '原文件字节哈希必须可回查');
    assert.strictEqual(reportRegistryService.verifyArtifact(Buffer.from('tampered')).registered, false, '篡改后的文件字节必须失配');
    assert.match(sha, /^[a-f0-9]{64}$/);
    const systemSource = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'system.ts'), 'utf8');
    const evidenceSource = fs.readFileSync(path.join(root, 'src', 'services', 'report-evidence-service.ts'), 'utf8');
    assert(systemSource.includes('resolveReportEntity(matched.entity_type, matched.entity_id)'), '验证匹配报告后必须执行实体授权');
    assert(evidenceSource.includes('function optionalGet(') && evidenceSource.includes('function optionalAll('), '缺失可选证据表时报告必须降级为未知');
    console.log('V6.0 G4r report evidence regression passed');
  } finally { try { database && database.closeDatabase(); } catch (_) {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} app.quit(); }
}).catch(error => { console.error(error); app.exit(1); });
