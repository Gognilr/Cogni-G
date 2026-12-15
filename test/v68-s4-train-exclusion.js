'use strict';

/**
 * V6.8 S4-2a（S4 方案 §3.6、§6.1 train-exclusion 行）：放大推演任务不得进入训练 / 数据池 / 统计基线 / 相似案例 / 案例沉淀 / 蒸馏语料 / 预测台账回填。
 *
 * 放大任务（task_type='scale_up_deduction'）里的数值是「起始规模基准值贴着目标级字段名」，不是目标装置的真实观测。
 * 本门对 S4-2a 普查出的每一个「跨任务取样」查询点，各放一对**孪生任务**（同工艺、同状态、同数值、同证据，只有任务类型不同）：
 *   · 放大任务一行都不得出现；
 *   · 普通任务必须照常出现（防过度排除——只排放大任务，不能顺手把普通任务也排没了）。
 * 夹具故意让放大任务「满足一切入池条件」（已完成 / 已归档 / 已绑批次 / A 类反馈 / 有值有标签），所以排除只能来自任务类型判据本身。
 * 少数内联在 IPC 处理函数里的查询，直接从源码取出实际发布的 SQL 文本在夹具库上执行（同一份文本，不另写副本）。
 * 每个点的变异反例见 docs/V6.8/取证/运行产物/S4-2a-*：删掉那一处排除 → 对应用例转红。
 *
 * 普查结论为「结构上不可达」的点（数据引擎按稳态窗取样，不读 analysis_tasks）另设结构用例，并断言放大任务从不挂稳态窗 / 配对行。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const dist = (...parts) => path.join(root, 'dist', ...parts);
const src = rel => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

/** 取出源码里 marker 之后第一个模板字符串（反引号）里的 SQL；${NAME} 按 subs 替换。 */
function sqlAfter(rel, marker, subs = {}) {
  const text = src(rel);
  const at = text.indexOf(marker);
  assert.ok(at >= 0, `${rel} 里找不到标记：${marker}`);
  const open = text.indexOf('`', at);
  const close = text.indexOf('`', open + 1);
  let sql = text.slice(open + 1, close);
  for (const [key, value] of Object.entries(subs)) sql = sql.split('${' + key + '}').join(String(value));
  assert.ok(!/\$\{/.test(sql), `${rel} 的查询里还有未替换的插值：${sql.match(/\$\{[^}]*\}/)}`);
  return sql;
}

/** 取出源码里「包含 marker 的那个模板字符串」整段 SQL（marker 在 SQL 文本内部时用）。 */
function sqlAround(rel, marker, subs = {}) {
  const text = src(rel);
  const at = text.indexOf(marker);
  assert.ok(at >= 0, rel + " 里找不到标记：" + marker);
  const open = text.lastIndexOf('`', at);
  const close = text.indexOf('`', at);
  let sql = text.slice(open + 1, close);
  for (const [key, value] of Object.entries(subs)) sql = sql.split('${' + key + '}').join(String(value));
  assert.ok(!/\$\{/.test(sql), '查询里还有未替换的插值');
  return sql;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s4-excl-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    const dbPath = path.join(dir, 's4x.db');
    database.initDatabase(dbPath);
    const db = database.getDatabase();
    const { taskRepository } = require(dist('repositories', 'task-repository'));
    const { processRepository } = require(dist('repositories', 'process-repository'));
    const { TaskLayerPlacement } = require(dist('services', 'task-layer-placement'));

    const adminId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role,is_active)
      VALUES ('s4x-admin','S4X 管理员','x','admin',1)`).run().lastInsertRowid);
    const DED = 'scale_up_deduction';
    let seq = 0;
    const PROC = 's4xproc';
    db.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'S4X 夹具工艺', 1)").run(PROC);
    db.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES ('s4xproc2', 'S4X 夹具工艺2', 1)").run();

    /** 直接建任务行（绕过 createTask 的放大任务授权——本门测的是「查询」，不是「创建」）。 */
    const mkTask = (type, over = {}) => {
      seq += 1;
      const row = {
        task_code: `S4X-${seq}-${type === DED ? 'D' : 'N'}`, task_name: `S4X-${seq}`, task_type: type, creator_name: 'S4X', creator_user_id: adminId,
        target_summary: 'S4X 摘要', process_code: PROC, task_status: 'feedback_completed', is_archived: 0, production_batch_id: null, ...over,
      };
      const cols = Object.keys(row);
      const id = Number(db.prepare(`INSERT INTO analysis_tasks (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map(c => row[c])).lastInsertRowid);
      return id;
    };
    const putProc = (taskId, code, value, extra = {}) => {
      const parents = new TaskLayerPlacement(db, taskId).processParents(null);
      db.prepare(`INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,is_external_send,sampled_at)
        VALUES (?,?,?,?,?,?,1,?)`).run(taskId, parents.stageId, parents.unitId, code, code, value, extra.sampled_at ?? null);
    };
    const putProduct = (taskId, code, value) => db.prepare('INSERT INTO task_product_result_values (task_id,field_code,field_name,actual_value_number) VALUES (?,?,?,?)').run(taskId, code, code, value);
    const putFeedback = (taskId, over = {}) => Number(db.prepare(`INSERT INTO execution_feedbacks (task_id,feedback_user,sample_class,sample_weight,actual_values_json,feedback_time)
      VALUES (?,?,?,?,?,?)`).run(taskId, 'S4X', over.sample_class ?? null, over.sample_weight ?? null, over.actual_values_json ?? null, over.feedback_time ?? '2026-09-01 08:00:00').lastInsertRowid);
    let recSeq = 0;
    const putRec = (taskId, code, direction, status, extra = {}) => Number(db.prepare(`INSERT INTO recommendations
      (task_id,recommendation_code,recommendation_type,goal_type,goal_text,action_target_type,action_target_code,action_target_name,action_direction,expert_decision_status,rejection_tags_json,created_at)
      VALUES (?,?,'parameter','quality_target','目标','process_metric',?,?,?,?,?,?)`)
      .run(taskId, `REC-S4X-${++recSeq}`, code, code, direction, status, extra.tags ?? null, extra.created_at ?? '2026-09-02 08:00:00').lastInsertRowid);
    /** 一对孪生：同工艺、同状态、同值、同特征与标签。 */
    const twins = (over = {}, fill = () => {}) => {
      const n = mkTask('current_optimization', over);
      const d = mkTask(DED, over);
      for (const id of [n, d]) { putProc(id, 'px_t', 100 + 0); putProduct(id, 'px_y', 50); fill(id); }
      return { n, d };
    };
    const ids = rows => rows.map(r => Number(r.id ?? r.task_id ?? r.original_task_id));

    // ═══ 训练候选 / 数据池 ══════════════════════════════════════════════════════════════
    await test('[T01] 训练候选：listTrainableLiveTasks（反馈完成 / 复盘完成的活跃任务）不含放大任务，普通孪生照常在内', () => {
      const t = twins({ task_status: 'feedback_completed' });
      const t2 = twins({ task_status: 'review_completed' });
      const listed = ids(taskRepository.listTrainableLiveTasks());
      for (const pair of [t, t2]) {
        assert.ok(listed.includes(pair.n), '普通任务必须在训练候选里');
        assert.ok(!listed.includes(pair.d), '放大任务不得在训练候选里');
      }
    });

    await test('[T02] 训练特征与归档快照：buildFeatureContextForTask 对放大任务返回 null；archiveTask 不为放大任务落特征上下文，普通孪生照常落', () => {
      const t = twins({ task_status: 'review_completed' });
      assert.ok(taskRepository.buildFeatureContextForTask(t.n), '普通任务应有特征上下文');
      assert.strictEqual(taskRepository.buildFeatureContextForTask(t.d), null, '放大任务不得产出特征上下文');
      assert.strictEqual(taskRepository.archiveTask(t.n, 's4x').success, true);
      assert.strictEqual(taskRepository.archiveTask(t.d, 's4x').success, true, '放大任务仍可结案归档（只是不进训练）');
      const snap = id => JSON.parse(db.prepare('SELECT snapshot_json FROM analysis_tasks_archive WHERE original_task_id=?').get(id).snapshot_json);
      assert.ok(snap(t.n).feature_context && Object.keys(snap(t.n).feature_context.features).length > 0, '普通任务归档快照带特征');
      assert.strictEqual(snap(t.d).feature_context, null, '放大任务归档快照不带特征');
    });

    // S4-2a：在第一处样本装配出口截住，不发起配置、训练或正式准入。
    async function probeTrainingPool(archived) {
      const pc = 's4xproc2';
      const label = 's4x_pool_target';
      db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code,field_name,field_category,process_code) VALUES (?,?,'product',?)").run(label, label, pc);
      const batch=archived?'S4X-ARCHIVE':'S4X-LIVE';
      db.prepare(`INSERT INTO production_batches(id,process_code,batch_type,batch_no,status,data_quality_grade,
        created_by_user_id,created_at,updated_at,data_origin)
        VALUES (?,?,'process',?,'confirmed','B',?,datetime('now'),datetime('now'),'IMPORTED')`).run(batch,pc,batch,adminId);
      const pair = twins({ task_status: archived ? 'archived' : 'feedback_completed', process_code: pc,
        production_batch_id:batch,feedback_status:'completed',data_origin:'IMPORTED',data_quality_grade:'B' },
        id => putProduct(id, label, 50));
      const {addSyntheticFeedback}=require('./helpers/w53-reviewed-task');
      const {contentSha256}=require(dist('shared','contracts','canonical-hash'));
      const {readTaskFeedback}=require(dist('services','task-feedback-evidence'));
      const {auditRepository}=require(dist('repositories','audit-repository'));
      for(const id of [pair.n,pair.d]){
        const recId=putRec(id,'px_t','increase','accepted');
        assert.strictEqual(readTaskFeedback(db,id,pc),null,'状态标记不能代替定稿和反馈凭据');
        addSyntheticFeedback(db,{id,recId,actorId:adminId,process:pc,batch,quality:{[label]:50},
          sha:contentSha256,audit:event=>auditRepository.writeAuditLog(event,db)});
      }
      assert.ok(readTaskFeedback(db,pair.n,pc));
      assert.strictEqual(readTaskFeedback(db,pair.d,pc),null,'同样完整的回执仍须排除放大推演');
      const config = require(dist('services', 'ml-training-config'));
      const trainer = require(dist('services', 'archive-training-service'));
      const saved = { live: taskRepository.listTrainableLiveTasks, archived: taskRepository.listArchivedTasks,
        build: taskRepository.buildFeatureContextForTask, prepare: config.prepareTrainingConfig };
      // 模拟候选层与特征层均漏拦：放大任务也收到普通孪生的完整同工艺特征。
      const fc = taskRepository.buildFeatureContextForTask(pair.n);
      assert.strictEqual(fc.process_code, pc);
      assert.strictEqual(fc.features.px_t, 100);
      assert.strictEqual(fc.labels[label], 50);
      const sentinel = 'S4X_STOP_BEFORE_CONFIG';
      const calls = [];
      try {
        config.prepareTrainingConfig = (_db, process, samples) => {
          calls.push({ process, samples });
          throw new Error(sentinel);
        };
        for (const legacy of archived ? [false, true] : [false]) {
          const rebuilt = [];
          taskRepository.buildFeatureContextForTask = id => { rebuilt.push(id); return fc; };
          for (const id of [pair.d, pair.n]) {
            const task = taskRepository.getTaskById(id);
            const context = legacy ? { features: {px_t: 999}, labels: {[label]: 999} } : fc;
            taskRepository.listTrainableLiveTasks = () => archived ? [] : [task];
            taskRepository.listArchivedTasks = () => archived ? {total:1, tasks:[{
              original_task_id:id, task_type:task.task_type, process_code:pc,
              snapshot_json:JSON.stringify({feature_context:context}),
            }]} : {total:0,tasks:[]};
            calls.length = 0;
            const result = await trainer.trainFromArchivedTasks({ purpose:'RESEARCH', actor:{name:'S4X'} });
            assert.strictEqual(result.ok, false);
            if (id === pair.d) {
              assert.strictEqual(calls.length, 0, '放大任务不得进入训练装配');
              assert.match(String(result.error), /未找到含特征的训练数据/);
            } else {
              assert.strictEqual(result.error, sentinel, '普通任务应到达训练配置前置');
              assert.strictEqual(calls.length, 1);
              assert.strictEqual(calls[0].process, pc);
              assert.strictEqual(calls[0].samples[0]._sample_class,'B');
              assert.strictEqual(calls[0].samples[0]._label_verification_status,'UNVERIFIED');
              assert.deepStrictEqual(calls[0].samples.map(s => [s._task_id, s._process_code, s.px_t, s[label],
                s._task_feature_contract_version]), [[pair.n, pc, 100, 50, fc.contract_version]]);
            }
          }
          // 归档/实时两路对普通样本都在装配与配置前复核当前事实，不复核已拒绝的放大任务。
          assert.deepStrictEqual(rebuilt, (archived && !legacy ? [] : [pair.d,pair.n]).concat(pair.n,pair.n));
        }
      } finally {
        taskRepository.listTrainableLiveTasks = saved.live;
        taskRepository.listArchivedTasks = saved.archived;
        taskRepository.buildFeatureContextForTask = saved.build;
        config.prepareTrainingConfig = saved.prepare;
      }
    }

    await test('[T03] 实时任务：放大孪生不能进入训练装配，普通任务特征与标签照常入池', () => probeTrainingPool(false));
    await test('[T03b] 归档来源：完整契约直接读取、旧快照重算；两路都排除放大任务，保留普通任务', () => probeTrainingPool(true));

    await test('[T04] 相似案例：findSimilarArchivedTasks 不把放大任务当案例（放大任务自己也检索不到同类放大任务）；普通任务照常检索', () => {
      const proc = 's4xcbr';
      db.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'S4X CBR', 1)").run(proc);
      const nQuery = mkTask('current_optimization', { task_status: 'draft', process_code: proc });
      const nCase = mkTask('current_optimization', { task_status: 'archived', process_code: proc });
      const dQuery = mkTask(DED, { task_status: 'draft', process_code: proc });
      const dCase = mkTask(DED, { task_status: 'archived', process_code: proc });
      for (const id of [nQuery, nCase, dQuery, dCase]) putProc(id, 'px_cbr', 10);
      const hits = id => taskRepository.findSimilarArchivedTasks(id, 5).map(r => r.task_id);
      assert.deepStrictEqual(hits(nQuery), [nCase], '普通任务检索到普通案例');
      assert.deepStrictEqual(hits(dQuery), [], '放大任务检索不到任何案例（含同类放大任务）');
      assert.ok(!hits(nQuery).includes(dCase));
    });

    // ═══ 统计基线 / 数据池 ═══════════════════════════════════════════════════════════════
    await test('[T05] 历史基线：getHistoricalParamStats / getFieldHistoricalPercentiles / valueSanityCheck 都不吃放大任务的值；普通任务的值照常计入', () => {
      // 已归档任务的均值 / 标准差
      for (const v of [10, 12, 14]) putProc(mkTask('current_optimization', { task_status: 'archived' }), 'px_stat', v);
      for (let i = 0; i < 4; i++) putProc(mkTask(DED, { task_status: 'archived' }), 'px_stat', 1000);
      const stats = processRepository.getHistoricalParamStats('px_stat');
      assert.strictEqual(stats.count, 3, '只有三个普通任务的值');
      assert.strictEqual(stats.max, 14);
      assert.ok(Math.abs(stats.mean - 12) < 1e-9);
      // 分位数：≥10 条普通任务值才出结果
      for (let v = 1; v <= 10; v++) putProc(mkTask('current_optimization', { task_status: 'draft' }), 'px_pct', v);
      for (let i = 0; i < 10; i++) putProc(mkTask(DED, { task_status: 'draft' }), 'px_pct', 1000);
      const pct = processRepository.getFieldHistoricalPercentiles('px_pct');
      assert.strictEqual(pct.n, 10, '分位数样本数只算普通任务');
      assert.ok(pct.p90 <= 10, `放大任务的 1000 不得抬高分位数（p90=${pct.p90}）`);
      // MAD 罕见值拦截：普通值聚在 100 附近，25 个放大任务值落在 150——排除后 150 是罕见值，混入后会变成「正常」
      for (let i = 0; i < 20; i++) putProc(mkTask('current_optimization', { task_status: 'draft' }), 'px_san', 99 + (i % 3));
      for (let i = 0; i < 25; i++) putProc(mkTask(DED, { task_status: 'draft' }), 'px_san', 150);
      const sanity = processRepository.valueSanityCheck('px_san', 150);
      assert.strictEqual(sanity.level, 'rare', `放大任务的值不得把罕见值洗成正常（实际 ${sanity.level}）`);
    });

    await test('[T06] 历史基线只读 worker：historicalParamStats 与主线程口径一致，不吃放大任务', async () => {
      const { DbReadWorkerService, resolveWorkerDatabasePath } = require(dist('main', 'db-read-worker-service'));
      const service = new DbReadWorkerService();
      try {
        const stats = await service.getHistoricalParamStats(resolveWorkerDatabasePath(db), 'px_stat');
        assert.strictEqual(stats.count, 3);
        assert.strictEqual(stats.max, 14);
      } finally { await service.close(); }
    });

    await test('[T07] ml:dagAnalysis 的特征样本（已归档任务的过程值）不含放大任务', () => {
      const proc = 's4xdag';
      db.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'S4X DAG', 1)").run(proc);
      const pair = twins({ task_status: 'archived', process_code: proc });
      const rows = db.prepare(sqlAfter('src/main/ipc/ml.ts', 'const featureRows = db.prepare(')).all();
      const got = new Set(rows.map(r => r.task_id));
      assert.ok(got.has(pair.n), '普通任务的特征行照常在');
      assert.ok(!got.has(pair.d), '放大任务不得进 DAG 特征样本');
    });

    await test('[T08] ml:suggestSampling 的「当前值」不取放大任务的值（它们是放大基准，不是装置当前读数）', () => {
      const proc = 's4xsamp';
      db.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'S4X 采样', 1)").run(proc);
      const n = mkTask('current_optimization', { task_status: 'draft', process_code: proc });
      const d = mkTask(DED, { task_status: 'draft', process_code: proc });
      putProc(n, 'px_cur', 111, { sampled_at: '2026-09-01 08:00:00' });
      putProc(d, 'px_cur', 999, { sampled_at: '2026-09-02 08:00:00' });   // 放大任务的更新、更「新鲜」
      const other = mkTask('current_optimization', { task_status: 'draft', process_code: proc });
      putProc(other, 'px_cur', 222, { sampled_at: '2026-09-03 08:00:00' });
      const query = db.prepare(sqlAfter('src/main/ipc/ml.ts', 'const latestRows = db.prepare('));
      const values = id => query.all(proc, id).filter(r => r.field_code === 'px_cur').map(r => r.actual_value);
      assert.deepStrictEqual(values(n), [111], '指定普通任务的实测值不被同工艺更新值覆盖');
      assert.deepStrictEqual(values(other), [222], '切换任务只取该任务的值');
      assert.deepStrictEqual(values(d), [], '显式指定放大任务也不得作为当前工况');
    });

    await test('[T09] 预测—实绩看板与 TrustScore 校准报告：放大任务的预测 / 反馈不计入；普通孪生照常计入', () => {
      const pair = twins({ task_status: 'feedback_completed' });
      for (const id of [pair.n, pair.d]) {
        db.prepare("INSERT INTO ml_prediction_results (task_id,prediction_json,model_version) VALUES (?,'{\"predictions\":[]}','s4x')").run(id);
        putFeedback(id, { actual_values_json: '{"px_y":50}', feedback_time: '2026-09-03 08:00:00' });
      }
      const trust = db.prepare(sqlAfter('src/main/ipc/ml.ts', "ipcMain.handle('ml:getTrustScoreCalibrationReport'")).all();
      const trustIds = new Set(trust.map(r => r.task_id));
      assert.ok(trustIds.has(pair.n) && !trustIds.has(pair.d), 'TrustScore 校准：普通在、放大不在');
      const perf = db.prepare(sqlAfter('src/main/ipc/ml.ts', "ipcMain.handle('ml:getPerformanceReport'")).all();
      const perfIds = new Set(perf.map(r => r.task_id));
      assert.ok(perfIds.has(pair.n) && !perfIds.has(pair.d), '预测—实绩看板：普通在、放大不在');
    });

    await test('[T10] 训练哨兵与 DAG 证据：放大任务的归档行 / 驳回标签不计入', () => {
      const derived = require(dist('services', 'derived-metric-service'));
      const proc = 's4xdm';
      db.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'S4X 派生', 1)").run(proc);
      const before = derived.deriveTrainingSentinelReport(db).totalTasks;
      const pair = twins({ task_status: 'review_completed', process_code: proc });
      taskRepository.archiveTask(pair.n, 's4x'); taskRepository.archiveTask(pair.d, 's4x');
      assert.strictEqual(derived.deriveTrainingSentinelReport(db).totalTasks, before + 1, '哨兵只多出普通任务那一行');
      const dagBefore = derived.deriveDagEvidenceSummary(db, proc).raw_event_count;
      putRec(pair.n, 'px_dag', 'increase', 'rejected', { tags: '["x1"]' });
      putRec(pair.d, 'px_dag', 'increase', 'rejected', { tags: '["x2"]' });
      assert.strictEqual(derived.deriveDagEvidenceSummary(db, proc).raw_event_count, dagBefore + 1, 'DAG 驳回证据只多出普通任务那一条');
    });

    // ═══ 案例沉淀 / 驳回沉淀 / 样本分层 ═══════════════════════════════════════════════════
    await test('[T11] 驳回沉淀：aggregateRejectionPatterns / getRejectionEvidence 不统计放大任务的建议；普通任务照常统计', () => {
      const { recommendationRepository } = require(dist('repositories', 'recommendation-repository'));
      const n = mkTask('current_optimization'); const d = mkTask(DED);
      for (let i = 0; i < 3; i++) { putRec(n, 'px_rej_n', 'increase', 'rejected'); putRec(d, 'px_rej_d', 'decrease', 'rejected'); }
      const patterns = recommendationRepository.aggregateRejectionPatterns(50).map(p => p.action_target_code);
      assert.ok(patterns.includes('px_rej_n'), '普通任务的高驳回模式照常出现');
      assert.ok(!patterns.includes('px_rej_d'), '放大任务的驳回不得沉淀成模式 / 草稿规则');
      assert.strictEqual(recommendationRepository.getRejectionEvidence('px_rej_d', 'decrease'), null);
      assert.strictEqual(recommendationRepository.getRejectionEvidence('px_rej_n', 'increase').total_count, 3);
    });

    await test('[T12] 反馈样本分层：updateTaskFeedbackSampleClass 对放大任务写 NULL（不产生 A/B/C），普通任务照常分层', () => {
      const { recommendationRepository } = require(dist('repositories', 'recommendation-repository'));
      const n = mkTask('current_optimization'); const d = mkTask(DED);
      putFeedback(n); putFeedback(d);
      recommendationRepository.updateTaskFeedbackSampleClass(n, 'A', 1.0);
      recommendationRepository.updateTaskFeedbackSampleClass(d, 'A', 1.0);
      const cls = id => db.prepare('SELECT sample_class AS c, sample_weight AS w FROM execution_feedbacks WHERE task_id=?').get(id);
      assert.deepStrictEqual(cls(n), { c: 'A', w: 1.0 });
      assert.deepStrictEqual(cls(d), { c: null, w: null }, '放大任务的反馈不得带样本分层');
    });

    await test('[T13] 案例沉淀：createCaseReviewFromTask 与语料案例沉淀都跳过放大任务；普通任务照常', () => {
      const { ruleRepository } = require(dist('repositories', 'rule-repository'));
      const { caseAutoSedimentationService } = require(dist('services', 'case-auto-sedimentation-service'));
      const n = mkTask('current_optimization'); const d = mkTask(DED);
      assert.strictEqual(ruleRepository.createCaseReviewFromTask(n), null, '无建议不能自动变成成功案例');
      putRec(n, 's4x_case', 'increase', 'partially_accepted');
      putRec(d, 's4x_case', 'increase', 'partially_accepted');
      assert.strictEqual(ruleRepository.createCaseReviewFromTask(n)?.case_type, 'deviation', '普通任务只记录决策偏差');
      assert.strictEqual(ruleRepository.createCaseReviewFromTask(d), null, '放大任务不生成案例复盘');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM case_reviews WHERE linked_task_id=?').get(d).c, 0);
      const sedD = caseAutoSedimentationService.sediment(d, null);
      assert.deepStrictEqual({ created: sedD.created, reason: sedD.reason }, { created: false, reason: '放大推演任务不沉淀案例' });
      const sedN = caseAutoSedimentationService.sediment(n, null);
      assert.notStrictEqual(sedN.reason, '放大推演任务不沉淀案例', '普通任务走的是证据判定，不是被类型挡掉');
    });

    await test('[T14] 蒸馏语料：create 拒绝放大任务；读取口径（SFT / DPO / few-shot / 列表）排除放大任务的旁路行；普通任务的行照常', () => {
      const { distillationCorpusRepository: corpus } = require(dist('repositories', 'distillation-corpus-repository'));
      const n = mkTask('current_optimization'); const d = mkTask(DED);
      const { qualify } = require('./fixtures/q163-corpus');
      qualify(db, n); qualify(db, d);
      assert.throws(() => corpus.create({ task_id: d, usable_for_sft: true, desensitized_prompt: 'p' }), e => e.errorCode === 'SCALEUP_DEDUCTION_CORPUS_FORBIDDEN');
      assert.ok(corpus.create({ task_id: n, usable_for_sft: true, desensitized_prompt: 'p' }), '普通任务照常写语料');
      const raw = (id, tag) => db.prepare(`INSERT INTO distillation_corpus
        (corpus_uuid,task_id,usable_for_rag,usable_for_fewshot,usable_for_sft,usable_for_dpo,validated,system_prompt,desensitized_prompt,cloud_response_full,
         candidate_a,candidate_b,preferred_label,feature_vector_json,fewshot_question,fewshot_answer,task_type,call_stage,created_at)
        VALUES (?,?,1,1,1,1,1,'s','P-'||?,'R-'||?,'a','b','a','[1]','q','a','current_optimization','single',datetime('now'))`).run(`s4x-${tag}`, id, tag, tag);
      raw(n, 'norm'); raw(d, 'ded');   // 旁路写入（演示种子那样的直插），模拟读取口径要兜住的行
      assert.ok(corpus.exportSFT().some(r => r.corpus_uuid === 's4x-norm') && !corpus.exportSFT().some(r => r.corpus_uuid === 's4x-ded'), 'SFT 导出');
      assert.ok(corpus.exportDPO().some(r => r.corpus_uuid === 's4x-norm') && !corpus.exportDPO().some(r => r.corpus_uuid === 's4x-ded'), 'DPO 导出');
      assert.ok(corpus.listFewShotWithVectors().some(r => r.corpus_uuid === 's4x-norm') && !corpus.listFewShotWithVectors().some(r => r.corpus_uuid === 's4x-ded'), 'few-shot');
      const listed = corpus.list({ usable_for_sft: true, limit: 500 }).entries.map(e => e.corpus_uuid);
      assert.ok(listed.includes('s4x-norm') && !listed.includes('s4x-ded'), '列表');
    });

    await test('[T15] 预测台账：登记 / 回填 / 影子都拒绝放大任务；普通任务照常走各自判定', () => {
      const { predictionObservationService: ledger } = require(dist('services', 'prediction-observation-service'));
      const n = mkTask('current_optimization'); const d = mkTask(DED);
      const input = id => ({ task_id: id, prediction_json: '{"predictions":[{"field_code":"px_y","predicted_value":1.5}]}', computed_at: '2026-09-04T08:00:00.000Z' });
      assert.strictEqual(ledger.autoRegisterTaskPrediction(input(d), 'S4X').blocked_reason, 'SCALEUP_DEDUCTION_TASK');
      assert.notStrictEqual(ledger.autoRegisterTaskPrediction(input(n), 'S4X').blocked_reason, 'SCALEUP_DEDUCTION_TASK', '普通任务是被「没有生效模型」挡的，不是被类型挡的');
      const back = id => ledger.backfillActualFromTask({ task_id: id, field_code: 'px_y', actual_value: 2.0, actual_unit: null, observed_at: '2026-09-05T08:00:00.000Z' }, 'S4X');
      assert.strictEqual(back(d).reason, 'SCALEUP_DEDUCTION_TASK');
      assert.strictEqual(back(n).reason, 'NO_OPEN_OBSERVATION');
      // 需要模型行的两个入口：recordPrediction / recordShadowPrediction（外键关一下，只为插一行最小的模型注册）
      db.pragma('foreign_keys = OFF');
      const modelId = Number(db.prepare(`INSERT INTO ml_model_registry (model_version,process_code,training_run_evidence_id,training_run_id,dataset_sha256,evidence_sha256,
        training_metrics_json,validation_json,artifact_paths_json,status,created_by_name) VALUES ('s4x-v1',?,9001,'s4x-run','d','e','{}','{}','{}','candidate','S4X')`).run(PROC).lastInsertRowid);
      db.pragma('foreign_keys = ON');
      db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code,field_name,unit,data_type,field_category,process_code) VALUES ('px_y','px_y','%','number','quality',?)").run(PROC);
      assert.throws(() => ledger.recordPrediction({ model_registry_id: modelId, task_id: d, target_field_code: 'px_y', predicted_value: 1 }, 'S4X'), /放大推演任务不进预测台账/);
      assert.ok(ledger.recordPrediction({ model_registry_id: modelId, task_id: n, target_field_code: 'px_y', predicted_value: 1 }, 'S4X'), '普通任务照常登记');
      assert.throws(() => ledger.recordShadowPrediction({ model_registry_id: modelId, task_id: d, target_field_code: 'px_y', predicted_value: 1 }, 'S4X'), /放大推演任务不进预测台账/);
      assert.ok(ledger.recordShadowPrediction({ model_registry_id: modelId, task_id: n, target_field_code: 'px_y', predicted_value: 1 }, 'S4X'), '普通任务影子预测照常登记');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM prediction_observations WHERE task_id=?').get(d).c, 0, '放大任务在台账里零行');
    });

    await test('[T16] 黄金批次：放大任务不能钦定；普通任务照常', () => {
      const { goldenBatchRepository } = require(dist('repositories', 'golden-batch-repository'));
      const n = mkTask('current_optimization'); const d = mkTask(DED);
      assert.ok(goldenBatchRepository.pin(n, 'S4X 黄金'));
      assert.throws(() => goldenBatchRepository.pin(d, 'S4X 放大'), /放大推演任务不能钦定为黄金批次/);
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM golden_batches WHERE task_id=?').get(d).c, 0);
    });

    // ═══ 内联查询：按发布的 SQL 文本在夹具库上执行 ═══════════════════════════════════════════
    await test('[T17] SOP 运行包络（A 类反馈批次值）：取不到放大任务的值', () => {
      const proc = 's4xsop';
      db.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'S4X SOP', 1)").run(proc);
      const n = mkTask('current_optimization', { process_code: proc, production_batch_id: 'B-S4X-N' });
      const d = mkTask(DED, { process_code: proc, production_batch_id: 'B-S4X-D' });
      const other = mkTask('current_optimization', { process_code: 's4xproc2', production_batch_id: 'B-S4X-OTHER' });
      for (const [id, value] of [[n,11],[d,99],[other,77]]) {
        putProc(id, 'px_sop', value);
        db.prepare("UPDATE task_process_metric_values SET unit='℃' WHERE task_id=? AND field_code='px_sop'").run(id);
        putFeedback(id, { sample_class: 'A' });
      }
      const query = db.prepare(sqlAround('src/services/sop-service.ts', 'WITH ranked_a_events AS ('));
      const values = (pc, unit) => query.all(pc, 'px_sop', unit, 'px_sop', unit, 'px_sop', unit).map(r => r.v);
      assert.deepStrictEqual(values(proc, '℃'), [11], '运行包络只含本工艺普通任务的批次值，不取放大任务 99');
      assert.deepStrictEqual(values('s4xproc2', '℃'), [77], '另一工艺的测点独立取值');
      assert.deepStrictEqual(values(proc, 'MPa'), [], '单位不匹配不混入包络');
    });

    await test('[T18] 建议证据里的案例复盘：不引用放大任务的案例；普通任务的案例照常引用', () => {
      const n = mkTask('current_optimization', { created_at: '2026-09-01 00:00:00' }); const d = mkTask(DED, { created_at: '2026-09-01 00:00:00' });
      putRec(n, 'px_case', 'increase', 'accepted'); putRec(d, 'px_case', 'increase', 'accepted');
      for (const [id, code] of [[n, 'CASE-S4X-N'], [d, 'CASE-S4X-D']]) {
        db.prepare("INSERT INTO case_reviews (linked_task_id,case_code,case_name,case_type,result_summary) VALUES (?,?,?,'success','s')").run(id, code, code);
      }
      const sql = sqlAround('src/services/recommendation-evidence-service.ts', 'SELECT c.case_code, c.case_name, c.case_type, c.deviation_summary', { MAX_CASES: 20 });
      const rows = db.prepare(sql).all('2026-12-31 00:00:00', 'px_case');
      assert.deepStrictEqual(rows.map(r => r.case_code), ['CASE-S4X-N'], '只引用普通任务的案例');
    });

    await test('[T19] ML 就绪度的两处任务取样（已关闭任务的批次 / A 类反馈批次）：放大任务不计', () => {
      const proc = 's4xrd';
      db.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'S4X 就绪', 1)").run(proc);
      const now = '2026-09-01 00:00:00';
      for (const id of ['B-RD-N', 'B-RD-D']) {
        db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,data_quality_grade,created_at,updated_at)
          VALUES (?,?,'production',?,'confirmed','A',?,?)`).run(id, proc, id, now, now);
      }
      const n = mkTask('current_optimization', { process_code: proc, production_batch_id: 'B-RD-N', task_status: 'review_completed' });
      const d = mkTask(DED, { process_code: proc, production_batch_id: 'B-RD-D', task_status: 'review_completed' });
      putFeedback(n, { sample_class: 'A' }); putFeedback(d, { sample_class: 'A' });
      const closed = db.prepare(sqlAfter('src/services/ml-readiness-service.ts', 'const taskRows = db.prepare(')).all(proc);
      assert.deepStrictEqual(closed.map(r => r.production_batch_id), ['B-RD-N'], '已关闭任务的批次');
      const aClass = db.prepare(sqlAfter('src/services/ml-readiness-service.ts', "capabilityDefinition.metric === 'a_class_feedback_facts'")).all(proc);
      assert.deepStrictEqual(aClass.map(r => r.batch_id), ['B-RD-N'], 'A 类反馈批次');
    });

    await test('[T20] 诊断向导的相似案例关键词检索 / 字段经济推导的扰动基线：都不取放大任务', () => {
      const n = mkTask('current_optimization', { task_name: 'S4X诊断关键词甲', task_status: 'archived', process_code: 's4xecon' });
      const d = mkTask(DED, { task_name: 'S4X诊断关键词乙', task_status: 'archived', process_code: 's4xecon' });
      const kw = db.prepare(sqlAfter('src/services/diagnosis-service.ts', 'rows = db.prepare(')).all('%S4X诊断关键词%', '%S4X诊断关键词%');
      assert.deepStrictEqual(kw.map(r => r.id), [n], '诊断相似案例');
      const base = db.prepare(sqlAfter('src/services/field-economics-derivation-service.ts', 'const taskRow = db.prepare(')).get('s4xecon');
      assert.strictEqual(base.id, n, '字段经济推导取最近归档任务作基线，不得取放大任务（放大任务的 id 更大）');
      assert.ok(d > n);
    });

    await test('[T21] 协作包导出（案例 / 黄金批次）：不带出放大任务', () => {
      const n = mkTask('current_optimization'); const d = mkTask(DED);
      db.prepare("INSERT INTO case_reviews (linked_task_id,case_code,case_name,case_type,result_summary) VALUES (?,'CASE-PK-N','n','success','s')").run(n);
      db.prepare("INSERT INTO case_reviews (linked_task_id,case_code,case_name,case_type,result_summary) VALUES (?,'CASE-PK-D','d','success','s')").run(d);
      db.prepare('INSERT INTO golden_batches (task_id,label,is_active) VALUES (?,?,1)').run(n, 'pk');
      db.prepare('INSERT INTO golden_batches (task_id,label,is_active) VALUES (?,?,1)').run(d, 'pk');   // 旁路直插：模拟 pin 之外的写入
      const cases = db.prepare(sqlAfter('src/services/collab-pack-service.ts', 'payload.cases = db.prepare(')).all().map(r => r.case_code);
      assert.ok(cases.includes('CASE-PK-N') && !cases.includes('CASE-PK-D'), '协作包案例');
      const golden = db.prepare(sqlAfter('src/services/collab-pack-service.ts', 'payload.golden = db.prepare(')).all().map(r => r.task_code);
      const nCode = db.prepare('SELECT task_code FROM analysis_tasks WHERE id=?').get(n).task_code;
      const dCode = db.prepare('SELECT task_code FROM analysis_tasks WHERE id=?').get(d).task_code;
      assert.ok(golden.includes(nCode) && !golden.includes(dCode), '协作包黄金批次');
    });

    await test('[T22] 批次事后对齐（文件来源任务）：放大任务不参与对齐候选与窗读取', () => {
      const proc = 's4xal';
      db.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'S4X 对齐', 1)").run(proc);
      const n = mkTask('current_optimization', { process_code: proc, task_status: 'draft', evidence_status: 'file_source' });
      const d = mkTask(DED, { process_code: proc, task_status: 'draft', evidence_status: 'file_source' });
      const addWin = id => Number(db.prepare(`INSERT INTO steady_state_windows (win_start,win_end,stats_json,status,task_id,process_code)
        VALUES ('2026-09-01 10:00:00','2026-09-01 12:00:00','{}','confirmed',?,?)`).run(id, proc).lastInsertRowid);
      const wn = addWin(n); const wd = addWin(d);
      const picked = db.prepare(sqlAfter('src/services/task-batch-alignment-service.ts', 'const rows = database.prepare(`SELECT s.window_id,s.task_id'))
        .all(proc, '2026-09-01 00:00:00', '2026-09-02 00:00:00');
      assert.deepStrictEqual(picked.map(r => r.task_id), [n]);
      const read = sqlAfter('src/services/task-batch-alignment-service.ts', 'return db.prepare(`SELECT t.id AS task_id,t.task_code');
      assert.ok(db.prepare(read).get(wn, n), '普通任务的窗口读得到');
      assert.strictEqual(db.prepare(read).get(wd, d), undefined, '放大任务的窗口读不到');
    });

    await test('[T23] 配对因果收益的未处理对照池：放大任务不进（静态扫描——该路径还要完整经济运行证据，夹具成本过高，且经济模块默认下线）', () => {
      const text = src('src/services/causal-benefit-attribution-service.ts');
      const controls = text.slice(text.indexOf('const controls = db.prepare('));
      assert.match(controls.slice(0, controls.indexOf('.all(')), /t\.task_type <> 'scale_up_deduction'/);
    });

    await test('[T24] 放大任务发不出权威证据快照（S4-2a 复核移交②，源头硬拒）：createV2 / snapshot 都抛 SCALEUP_DEDUCTION_NO_EVIDENCE_SNAPSHOT 且不写快照表；普通任务不被这道守卫误伤', () => {
      const gate = require(dist('services', 'production-evidence-gate-service')).productionEvidenceGateService;
      const n = mkTask('current_optimization', { process_code: 's4xsnap', production_batch_id: 'B-SNAP-N' });
      const d = mkTask(DED, { process_code: 's4xsnap', production_batch_id: 'B-SNAP-D' });   // 即使旁路给它挂了批次，也不得发快照
      const countSnaps = () => db.prepare('SELECT COUNT(*) AS c FROM production_evidence_snapshots').get().c;
      const before = countSnaps();
      const codeOf = run => { try { run(); return null; } catch (e) { return e && e.errorCode ? e.errorCode : String(e && e.message || e); } };
      const actor = { actor_user_id: 1, actor_name: 'S4X', actor_role: 'admin' };
      assert.strictEqual(codeOf(() => gate.snapshot({ task_id: d, batch_id: 'B-SNAP-D', ...actor })), 'SCALEUP_DEDUCTION_NO_EVIDENCE_SNAPSHOT', 'snapshot 对放大任务');
      assert.strictEqual(codeOf(() => gate.createV2({
        task_id: d, batch_id: 'B-SNAP-D', evidence_window: { start: '2026-09-01T00:00:00Z', end: '2026-09-01T02:00:00Z', timezone: 'UTC' },
        artifact_uids: { graph: 'g', field_semantics: 's', units: 'u', constraints: 'c' }, ...actor,
      })), 'SCALEUP_DEDUCTION_NO_EVIDENCE_SNAPSHOT', 'createV2 对放大任务');
      assert.strictEqual(countSnaps(), before, '被拒后快照表一行不增');
      // 普通任务走原有拒绝原因（批次不存在 / 权限等），不是放大任务的守卫
      const normalSnapshot = codeOf(() => gate.snapshot({ task_id: n, batch_id: 'B-SNAP-N', ...actor }));
      assert.notStrictEqual(normalSnapshot, 'SCALEUP_DEDUCTION_NO_EVIDENCE_SNAPSHOT', '普通任务不应被放大任务的守卫拦');
      const normalV2 = codeOf(() => gate.createV2({
        task_id: n, batch_id: 'B-SNAP-N', evidence_window: { start: '2026-09-01T00:00:00Z', end: '2026-09-01T02:00:00Z', timezone: 'UTC' },
        artifact_uids: { graph: 'g', field_semantics: 's', units: 'u', constraints: 'c' }, ...actor,
      }));
      assert.notStrictEqual(normalV2, 'SCALEUP_DEDUCTION_NO_EVIDENCE_SNAPSHOT');
      // 守卫判据用共享的单一来源，且按快照取样的读取方（训练准入 / 候选准入 / 决策凭证 / 治理）因此永远看不到由放大任务产生的快照
      const gateSrc = src('src/services/production-evidence-gate-service.ts');
      assert.match(gateSrc, /isScaleupDeductionTask\(db, Number\(input\.task_id\)\)/);
      assert.match(gateSrc, /isScaleupDeductionTask\(db, taskId\)/);
    });

    // ═══ 结构：数据引擎按稳态窗取样，不读 analysis_tasks ═══════════════════════════════════════
    await test('[S01] 数据引擎样本配对 / 编排器按稳态窗取样、不读 analysis_tasks；放大任务从不挂稳态窗 / 配对行；窗口特征契约哈希不写', () => {
      for (const rel of ['src/services/ml-engine-sample-service.ts', 'src/services/ml-engine-orchestrator.ts']) {
        assert.ok(!/analysis_tasks/.test(src(rel)), `${rel} 不应直接按任务取样`);
      }
      const dedTasks = db.prepare("SELECT id FROM analysis_tasks WHERE task_type='scale_up_deduction'").all().map(r => r.id);
      assert.ok(dedTasks.length > 0);
      const marks = dedTasks.map(() => '?').join(',');
      // 夹具里 [T22] 故意给放大任务插过一个稳态窗用来测对齐查询；除它之外放大任务不得挂窗，此处只核对「配对行」与特征契约哈希
      const cols = db.prepare('PRAGMA table_info(analysis_tasks)').all().map(r => r.name);
      if (cols.includes('window_feature_schema_hash')) {
        assert.strictEqual(db.prepare(`SELECT COUNT(*) AS c FROM analysis_tasks WHERE id IN (${marks}) AND window_feature_schema_hash IS NOT NULL`).get(...dedTasks).c, 0);
      }
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='label_pairings'").get()) {
        const pairCols = db.prepare('PRAGMA table_info(label_pairings)').all().map(r => r.name);
        if (pairCols.includes('task_id')) {
          assert.strictEqual(db.prepare(`SELECT COUNT(*) AS c FROM label_pairings WHERE task_id IN (${marks})`).get(...dedTasks).c, 0);
        }
      }
    });
  } finally {
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\nV6.8 S4-2a 放大推演任务不进训练 / 语料 / 案例 / 台账：${passed} 通过，${failed} 失败`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
