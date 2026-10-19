'use strict';

/**
 * V6.8 S3-3（R22 / R28）：训练样本自动配对。
 *   ① 唯一且置信的稳态窗 → 系统身份确认入池（confirmWindows('ml_pool')，B 级走系统自动准入）；
 *   ② 两窗时间重叠 / 窗落在两个候选批次 → 不确认、不入池、不生成待办（窗仍是 candidate），只在原因里说清楚；
 *   ③ 来源不是本厂真实来源 / R 统计未判稳 / 没有包含它的批次 → 同样不确认（且不算歧义）；
 *   ④ B4 批次对齐歧义：不再写 PENDING_REVIEW 待办、不自动选最近一个；审计 TASK_BATCH_ALIGNMENT_AMBIGUOUS；
 *      样本不入训练；已有 PENDING_REVIEW 行保留只读；后来对齐成功即解除排除；「无候选」不算歧义；
 *   ⑤ 稳态确认、配对提交与化验模板管理的前端写入口移除；化验报告预览中的受控写入入口保留。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const dist = (...p) => path.join(root, 'dist', ...p);
let failed = 0; let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s3-3-'));
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's3-3.db'));
    const db = database.getDatabase();
    const sample = require(dist('services', 'ml-engine-sample-service'));
    const align = require(dist('services', 'task-batch-alignment-service'));
    const alignment = align.taskBatchAlignmentService;
    const { historianImportService } = require(dist('services', 'historian-import-service'));
    const identity = require(dist('main', 'data-engine-identity'));
    const now = new Date().toISOString();
    let seq = 0;
    const pcode = (s) => `s33_${s}_${++seq}`;
    const addProcess = (code) => db.prepare('INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES(?,?,1)').run(code, code);
    const addBatch = (id, pc, start, end, status = 'confirmed') => {
      db.prepare("INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,created_at,updated_at) VALUES(?,?,'production',?,?,?,?)").run(id, pc, `NO-${id}`, status, now, now);
      db.prepare("INSERT INTO batch_process_windows(id,batch_id,process_code,window_start,window_end,window_type,confidence,alignment_method,created_at) VALUES(?,?,?,?,?,'production_cycle',1,'S33_TEST',?)").run(`cycle:${id}`, id, pc, start, end, now);
    };
    const STEADY = JSON.stringify({ s33_f: { mean: 1, std: 0.01, slope: 0, n: 30, r_stat: 0.5, r_steady: true } });
    const UNSTEADY = JSON.stringify({ s33_f: { mean: 1, std: 0.01, slope: 0, n: 30, r_stat: 2.5, r_steady: false } });
    const addWindow = (pc, start, end, { origin = 'IMPORTED', stats = STEADY, status = 'candidate' } = {}) => Number(db.prepare(
      'INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,process_code,data_origin) VALUES(NULL,?,?,?,?,?,?)')
      .run(start, end, stats, status, pc, origin).lastInsertRowid);
    const codeOf = (cls, id) => [...cls.ambiguous, ...cls.rejected].find(v => v.window_id === id)?.code;
    const todo = (pc) => db.prepare("SELECT COUNT(*) AS n FROM task_batch_alignment_reviews WHERE status='PENDING_REVIEW' AND process_code=?").get(pc).n;

    // ── ①② 稳态窗分类与确认 ───────────────────────────────────────────────
    await test('① 唯一且置信的窗 → eligible；confirmEligibleWindows 以系统身份走 confirmWindows(ml_pool) 并带系统自动准入', async () => {
      const pc = pcode('unique'); addProcess(pc);
      addBatch(`${pc}-b`, pc, '2026-03-01T00:00:00.000Z', '2026-03-02T00:00:00.000Z');
      const id = addWindow(pc, '2026-03-01T05:00:00.000Z', '2026-03-01T08:00:00.000Z');
      const cls = sample.classifyCandidateWindows(pc);
      assert.deepStrictEqual(cls.eligible, [id]);
      assert.deepStrictEqual(cls.ambiguous, []);
      const calls = [];
      const original = historianImportService.confirmWindows;
      historianImportService.confirmWindows = async (ids, mode, extra) => { calls.push({ ids, mode, extra }); db.prepare("UPDATE steady_state_windows SET status='confirmed' WHERE window_id=?").run(ids[0]); return { confirmed: ids.length }; };
      try {
        const res = await sample.confirmEligibleWindows(cls.eligible, { name: identity.DATA_ENGINE_DISPLAY_NAME, userId: identity.DATA_ENGINE_USER_ID }, 'R22 系统自动准入（B 级）');
        assert.strictEqual(res.confirmed, 1);
      } finally { historianImportService.confirmWindows = original; }
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].mode, 'ml_pool');
      assert.strictEqual(calls[0].extra.operatorUserId, identity.DATA_ENGINE_USER_ID);
      assert.ok(/R22/.test(calls[0].extra.trainingApproval.note));
      assert.strictEqual(db.prepare('SELECT status FROM steady_state_windows WHERE window_id=?').get(id).status, 'confirmed');
    });

    await test('② 两窗时间重叠 → 两个都是歧义：不确认、状态不变、不生成待办', async () => {
      const pc = pcode('overlap'); addProcess(pc);
      addBatch(`${pc}-b`, pc, '2026-04-01T00:00:00.000Z', '2026-04-02T00:00:00.000Z');
      const a = addWindow(pc, '2026-04-01T05:00:00.000Z', '2026-04-01T08:00:00.000Z');
      const b = addWindow(pc, '2026-04-01T07:00:00.000Z', '2026-04-01T10:00:00.000Z');
      const cls = sample.classifyCandidateWindows(pc);
      assert.deepStrictEqual(cls.eligible, [], '重叠的窗不得被当成唯一');
      assert.deepStrictEqual(cls.ambiguous.map(v => v.window_id).sort(), [a, b].sort());
      assert.ok(cls.ambiguous.every(v => v.code === 'WINDOWS_OVERLAP' && /重叠/.test(v.detail)));
      const res = await sample.confirmEligibleWindows(cls.eligible, { name: 'x', userId: identity.DATA_ENGINE_USER_ID }, 'n');
      assert.strictEqual(res.confirmed, 0, '没有 eligible 就一个都不确认');
      assert.deepStrictEqual(db.prepare('SELECT status FROM steady_state_windows WHERE process_code=?').all(pc).map(r => r.status), ['candidate', 'candidate']);
      assert.strictEqual(todo(pc), 0, '歧义不得生成数据工程待办');
    });

    await test('② 窗落在两个候选批次内 → 歧义（不自动选最近一个），不确认', () => {
      const pc = pcode('twobatch'); addProcess(pc);
      addBatch(`${pc}-a`, pc, '2026-05-01T00:00:00.000Z', '2026-05-02T00:00:00.000Z');
      addBatch(`${pc}-b`, pc, '2026-05-01T00:00:00.000Z', '2026-05-03T00:00:00.000Z');
      const id = addWindow(pc, '2026-05-01T05:00:00.000Z', '2026-05-01T08:00:00.000Z');
      const cls = sample.classifyCandidateWindows(pc);
      assert.deepStrictEqual(cls.eligible, []);
      assert.strictEqual(codeOf(cls, id), 'AMBIGUOUS_BATCH');
      assert.ok(cls.ambiguous[0].detail.includes(`${pc}-a`) && cls.ambiguous[0].detail.includes(`${pc}-b`), '候选批次要摆给人看');
      assert.strictEqual(db.prepare('SELECT status FROM steady_state_windows WHERE window_id=?').get(id).status, 'candidate');
      assert.strictEqual(todo(pc), 0);
    });

    await test('③ 来源非本厂真实 / 未判稳 / 无包含批次 → 不确认，且不算歧义', () => {
      const pc = pcode('reject'); addProcess(pc);
      addBatch(`${pc}-b`, pc, '2026-06-01T00:00:00.000Z', '2026-06-02T00:00:00.000Z');
      const synthetic = addWindow(pc, '2026-06-01T01:00:00.000Z', '2026-06-01T02:00:00.000Z', { origin: 'SYNTHETIC_DEMO' });
      const legacy = addWindow(pc, '2026-06-01T03:00:00.000Z', '2026-06-01T04:00:00.000Z', { origin: 'LEGACY_EXISTING' });
      const unsteady = addWindow(pc, '2026-06-01T05:00:00.000Z', '2026-06-01T06:00:00.000Z', { stats: UNSTEADY });
      const nobatch = addWindow(pc, '2026-07-10T05:00:00.000Z', '2026-07-10T06:00:00.000Z');
      const cls = sample.classifyCandidateWindows(pc);
      assert.deepStrictEqual(cls.eligible, []);
      assert.deepStrictEqual(cls.ambiguous, []);
      assert.strictEqual(codeOf(cls, synthetic), 'ORIGIN_NOT_ADMITTED');
      assert.strictEqual(codeOf(cls, legacy), 'ORIGIN_NOT_ADMITTED', '来源不明也不收（白名单而非黑名单）');
      assert.strictEqual(codeOf(cls, unsteady), 'NOT_STEADY');
      assert.strictEqual(codeOf(cls, nobatch), 'NO_CONTAINING_BATCH');
    });

    // ── ④ B4 批次对齐歧义 ────────────────────────────────────────────────
    const addTaskWindow = (pc, start, end) => {
      const task = db.prepare(`INSERT INTO analysis_tasks(task_code,task_name,task_type,task_source,creator_name,confidentiality_level,target_summary,process_code,evidence_status)
        VALUES(?,?, 'current_optimization','manual_create','S33','normal','文件来源测试任务；尚未关联确认生产批次',?,'file_source')`)
        .run(`AT-S33-${++seq}`, `S33 ${seq}`, pc);
      const window = db.prepare(`INSERT INTO steady_state_windows(batch_id,win_start,win_end,stats_json,status,task_id,process_code,data_origin)
        VALUES(NULL,?,?,?,'confirmed',?,?,'IMPORTED')`).run(start, end, STEADY, Number(task.lastInsertRowid), pc);
      return { taskId: Number(task.lastInsertRowid), windowId: Number(window.lastInsertRowid) };
    };

    await test('④ B4 歧义：status=AMBIGUOUS、候选全摆出来不自选、审计 TASK_BATCH_ALIGNMENT_AMBIGUOUS、不进待办、样本不入训练', () => {
      const pc = pcode('b4'); addProcess(pc);
      addBatch(`${pc}-a`, pc, '2026-08-01T00:00:00.000Z', '2026-08-02T00:00:00.000Z');
      addBatch(`${pc}-b`, pc, '2026-08-01T00:00:00.000Z', '2026-08-03T00:00:00.000Z');
      const t = addTaskWindow(pc, '2026-08-01T05:00:00.000Z', '2026-08-01T08:00:00.000Z');
      const res = alignment.alignFileTask(t.taskId, t.windowId, 'S33 测试');
      assert.strictEqual(res.status, 'AMBIGUOUS');
      assert.deepStrictEqual(res.candidate_batch_ids, [`${pc}-a`, `${pc}-b`], '不得静默选最近一个批次');
      assert.strictEqual(res.production_batch_id, null);
      assert.strictEqual(db.prepare('SELECT production_batch_id, evidence_status FROM analysis_tasks WHERE id=?').get(t.taskId).production_batch_id, null);
      assert.strictEqual(alignment.listPending(pc).length, 0, '歧义不再进数据工程待办');
      assert.strictEqual(todo(pc), 0);
      assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='TASK_BATCH_ALIGNMENT_AMBIGUOUS' AND action_target_id=?").get(t.taskId).n, 1);
      assert.strictEqual(align.isTaskExcludedFromTrainingByBatchAmbiguity(db, t.taskId), true, '样本不入训练');
      const archive = fs.readFileSync(path.join(root, 'src', 'services', 'archive-training-service.ts'), 'utf8');
      assert.ok(/isTaskExcludedFromTrainingByBatchAmbiguity\(getDatabase\(\), taskId\)\) return null/.test(archive), '归档训练装配样本前必须判这条排除');
    });

    await test('④ 「无候选」不是歧义（样本仍可作无批次样本）；后来对齐成功即解除排除；旧 PENDING_REVIEW 行保留只读且仍排除', () => {
      const pc = pcode('b4b'); addProcess(pc);
      const none = addTaskWindow(pc, '2026-09-01T05:00:00.000Z', '2026-09-01T08:00:00.000Z');
      assert.strictEqual(alignment.alignFileTask(none.taskId, none.windowId).status, 'NO_MATCH');
      assert.strictEqual(align.isTaskExcludedFromTrainingByBatchAmbiguity(db, none.taskId), false, '无候选不排除');

      // 先歧义（两个候选）→ 排除；再让其中一个不再是候选（改成未确认）→ 重新对齐成功 → 解除
      addBatch(`${pc}-a`, pc, '2026-10-01T00:00:00.000Z', '2026-10-02T00:00:00.000Z');
      addBatch(`${pc}-b`, pc, '2026-10-01T00:00:00.000Z', '2026-10-03T00:00:00.000Z');
      const t = addTaskWindow(pc, '2026-10-01T05:00:00.000Z', '2026-10-01T08:00:00.000Z');
      assert.strictEqual(alignment.alignFileTask(t.taskId, t.windowId).status, 'AMBIGUOUS');
      assert.strictEqual(align.isTaskExcludedFromTrainingByBatchAmbiguity(db, t.taskId), true);
      db.prepare("UPDATE production_batches SET status='draft' WHERE id=?").run(`${pc}-b`);
      assert.strictEqual(alignment.alignFileTask(t.taskId, t.windowId).status, 'LINKED');
      assert.strictEqual(align.isTaskExcludedFromTrainingByBatchAmbiguity(db, t.taskId), false, '对齐成功后不再排除');

      // 旧行：手工造一条 PENDING_REVIEW，再次对齐仍歧义 → 行不被改写
      const old = addTaskWindow(pc, '2026-10-01T09:00:00.000Z', '2026-10-01T10:00:00.000Z');
      db.prepare("UPDATE production_batches SET status='confirmed' WHERE id=?").run(`${pc}-b`);
      db.prepare(`INSERT INTO task_batch_alignment_reviews(review_id,task_id,window_id,process_code,status,production_batch_id,candidate_batch_ids_json,alignment_method,confidence_basis,reason_code,created_at,updated_at)
        VALUES('legacy-${pc}',?,?,?,'PENDING_REVIEW',NULL,'[]','OLD','OLD','MULTIPLE_CONFIRMED_CONTAINING_BATCHES',?,?)`).run(old.taskId, old.windowId, pc, now, now);
      assert.strictEqual(alignment.alignFileTask(old.taskId, old.windowId).status, 'AMBIGUOUS');
      const row = db.prepare('SELECT status, alignment_method FROM task_batch_alignment_reviews WHERE task_id=?').get(old.taskId);
      assert.deepStrictEqual({ ...row }, { status: 'PENDING_REVIEW', alignment_method: 'OLD' }, '已有 PENDING_REVIEW 行保留只读（不迁移、不改写）');
      assert.strictEqual(align.isTaskExcludedFromTrainingByBatchAmbiguity(db, old.taskId), true);
    });

    // ── ⑤ 前端入口收口 ───────────────────────────────────────────────────
    await test('⑤ 收起稳态/配对/模板管理写入口，保留受控化验预览写入且服务端校验权限', () => {
      const src = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js'), 'utf8');
      const rendered = (action) => src.split('\n').filter(l => l.includes("gwAction('" + action) && /<button/.test(l));
      for (const action of ['dg.confirmSelected', 'dg.rejectSelected', 'dg.pairCommit', 'dg.labOpenPresetMenu', 'dg.labOpenCreateModal',
        'dg.labOpenEditModal', 'dg.labDeleteTemplate']) {
        assert.deepStrictEqual(rendered(action), [], `${action} 的按钮不得再渲染`);
      }
      assert.ok(rendered('dg.pairPreview').length === 1 && rendered('dg.labPickAndApply').length === 1, '预览类入口保留（只读）');
      assert.strictEqual(rendered('dg.labDoWriteHistorian').length, 1, '化验报告解析预览保留受控历史写入入口');
      assert.strictEqual(rendered('dg.labDoWriteTaskModal').length, 1, '化验报告解析预览保留受控任务写入入口');
      const lab = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'lab-report.ts'), 'utf8');
      assert.ok(lab.includes("capabilityManager.verify(capabilityToken || '', 'historian.import'") && lab.includes('const guard = requireImportToken(params.capabilityToken)') && lab.includes('productionBatchAccessService.assertProcessScope(ctx.currentUser(), params.process_code)'), '历史写入仍由服务端能力令牌和工艺范围守卫');
      const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'historian.ts'), 'utf8');
      assert.ok(ipc.includes("'historian:confirmWindows'") && ipc.includes("'historian:commitLabelPairing'"), 'IPC 通道本批保留（R28-Q5，S5 统一清理）');
    });

    console.log(`v68-s3-3-auto-pairing: ${total - failed} 通过，${failed} 失败`);
    if (failed) process.exitCode = 1;
  } catch (error) {
    console.error(error && error.stack || error);
    process.exitCode = 1;
  } finally {
    try { require(dist('main', 'database')).closeDatabase(); } catch { /* 清理阶段忽略 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    app.exit(process.exitCode || 0);
  }
});
