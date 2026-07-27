'use strict';

/* G4r：证据页只陈述本机已登记事实；导出文件按字节 SHA-256 可回查，篡改必须失配。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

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
