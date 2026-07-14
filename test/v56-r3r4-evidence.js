'use strict';
/** V5.6 R3/R4：报告证据账本与 append-only 批次事件定向回归。 */
const { app } = require('electron');
const fs = require('fs'); const os = require('os'); const path = require('path');
function assert(ok, msg) { if (!ok) throw new Error(msg); }
app.whenReady().then(() => {
  const root = path.join(__dirname, '..'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gongzhice-v56-r3r4-'));
  try {
    const dbMod = require(path.join(root, 'dist/main/database'));
    const { reportRegistryService } = require(path.join(root, 'dist/services/report-registry-service'));
    const { batchLineageEventService } = require(path.join(root, 'dist/services/batch-lineage-event-service'));
    dbMod.initDatabase(path.join(dir, 'gongzhice.db')); const db = dbMod.getDatabase();
    const task = db.prepare("INSERT INTO analysis_tasks (task_code,task_name,task_type,task_source,confidentiality_level,target_summary,creator_name,task_status,created_at,updated_at) VALUES ('R3R4-T','R3R4 测试','analysis','manual','internal','x','tester','draft',datetime('now'),datetime('now'))").run();
    const taskId = Number(task.lastInsertRowid);
    const reportId = reportRegistryService.register('<h1>安全报告</h1>', 'pdf', { userId: 1001, name: '测试专家' }, { entity_type: 'analysis_task', entity_id: taskId, report_type: 'evidence_test' });
    const report = db.prepare('SELECT * FROM report_registry WHERE id=?').get(reportId);
    assert(report.entity_type === 'analysis_task' && /^[a-f0-9]{64}$/.test(report.content_sha256), '报告注册缺少实体或内容 hash');
    const event = batchLineageEventService.append({ event_type: 'split', task_id: taskId, payload: { source_batch: 'P-1', outputs: ['P-1A', 'P-1B'], reason: '分样' } }, { userId: 1001, name: '测试专家' });
    assert(event.event_type === 'split' && /^[a-f0-9]{64}$/.test(event.payload_sha256), '谱系事件未形成可校验追加事实');
    const count = batchLineageEventService.list(taskId).length;
    assert(count === 1, '谱系事件查询结果不正确');
    console.log('V5.6 R3/R4 报告注册与批次谱系事件：通过');
  } finally { try { require(path.join(root, 'dist/main/database')).closeDatabase(); } catch (_) {} fs.rmSync(dir, { recursive: true, force: true }); app.quit(); }
}).catch(e => { console.error(e); app.exitCode = 1; app.quit(); });
