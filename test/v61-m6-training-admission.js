'use strict';

/* V6.1 M6 · 统一正式训练准入专项（TC61-MLADMIT-001～010）。
 *
 * 被测缺陷（本轮读源码实测确认，非文档转述）：
 *   - 四条训练入口里只有反馈闭环会建 `model_training_candidates`；任务归档训练
 *     （ipc/ml.ts trainFromArchived）、Excel 训练、稳态窗入池、化验配对四条中的后三条
 *     直接调 ML——不冻结数据集、不过 evaluateCandidateAdmission、不写收据。
 *   - `model_training_runs` 在运行期**全仓无人写入**（只有 v42 迁移回填过），
 *     而 model-registry-service 拿它当"训练证据"发模型资格：于是"有训练证据"
 *     这件事在任何新训练上都不成立。
 *
 * 判别力设计（吸取 M7/Q1 教训）：
 *   - 002/004/007 分别锁住准入门、原子消费、失败释放三条核心，任一改坏必红。
 *   - 009/010 走**真实服务入口**（confirmWindows('ml_pool') / pairLabelsWithFeatures），
 *     并用捕获桩证明"准入不过时 ML 一次都没被调用"——闸门在 ML 之前，不是之后补记。
 *   - 质量评估行由夹具直接写入：等级是准入判定的**输入**（真值表），
 *     H1 如何算出等级不属本专项范围。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v61-m6-'));
  let database;
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'm6.db'));
    const db = database.getDatabase();

    const svc = require(path.join(root, 'dist', 'services', 'formal-training-run-service'));
    const { recordTrainingSnapshot } = require(path.join(root, 'dist', 'services', 'ml-lineage-invalidation-service'));
    const histSvc = require(path.join(root, 'dist', 'services', 'historian-import-service')).historianImportService;
    const graphRepo = require(path.join(root, 'dist', 'repositories', 'graph-repository')).graphRepository;
    const mlBridge = require(path.join(root, 'dist', 'services', 'ml-bridge-service')).mlBridgeService;
    const seedCanonicalHistorian = require('./helpers/canonical-historian-fixture');

    // V6.7 J39：真实入口要带一个**具名发起人**，收据必须记住他。
    const j39OperatorId = Number(db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role) VALUES ('m6-operator','M6测试','x','admin')",
    ).run().lastInsertRowid);

    const nowIso = new Date().toISOString();
    let assessSeq = 0;
    /** 写一条质量评估（等级是准入判定的输入真值）。 */
    const setGrade = (fieldCode, grade) => {
      db.prepare(`INSERT INTO data_quality_assessments
        (id, entity_type, entity_id, grade, overall_score, gate_status, rule_version, assessed_at, assessed_by)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(
        `m6-assess-${++assessSeq}`, 'field_series', fieldCode, grade, 0.9,
        grade === 'D' ? 'blocked' : 'passed', 'H1-v1',
        new Date(Date.now() + assessSeq * 1000).toISOString(), 'M6测试');
    };

    db.prepare("INSERT INTO process_defs(process_code, process_name) VALUES ('M6-PC','M6 准入工艺')").run();
    for (const [code, name, cat] of [['M6_TEMP', 'M6温度', 'process'], ['M6_PRES', 'M6压力', 'process'], ['M6_SOFT', 'M6软化点', 'product']]) {
      graphRepo.upsertField({ field_code: code, field_name: name, unit: 'u', field_category: cat });
    }
    db.prepare("UPDATE field_dictionary SET process_code='M6-PC' WHERE field_code LIKE 'M6\\_%' ESCAPE '\\'").run();

    const freezeInput = (ref, entities, facts) => ({
      processCode: 'M6-PC', sourceKind: 'task_archive', sourceReference: ref,
      entities, facts, createdBy: 'M6测试',
    });

    // ── TC61-MLADMIT-001：冻结候选——规范化快照、哈希、复用不重复建版 ─────────
    let candA;
    {
      const entities = [{ entityType: 'field_series', entityId: 'M6_TEMP' }];
      candA = svc.freezeTrainingCandidate(db, freezeInput('task_archive:1,2', entities, { sample_count: 2 }));
      assert.ok(candA.candidateId > 0, '001: 必须建出候选');
      assert.strictEqual(candA.reused, false, '001: 首次冻结不是复用');
      assert.strictEqual(candA.status, 'ready', '001: 新候选必须是 ready');
      assert.strictEqual(candA.datasetSha256, svc.datasetSha256(candA.snapshotJson), '001: 哈希必须由快照算出');
      // 同一数据集再冻结 → 复用同一行，不重复建版（UNIQUE(process_code, dataset_sha256)）。
      const again = svc.freezeTrainingCandidate(db, freezeInput('task_archive:1,2', entities, { sample_count: 2 }));
      assert.strictEqual(again.candidateId, candA.candidateId, '001: 同数据集必须复用既有候选');
      assert.strictEqual(again.reused, true, '001: 复用标记必须如实');
      const n = db.prepare('SELECT COUNT(*) c FROM model_training_candidates').get().c;
      assert.strictEqual(n, 1, '001: 复用不得多建一行');
      // 键序不同但内容相同 → 同一哈希（规范化生效）。
      assert.strictEqual(
        svc.canonicalizeDatasetSnapshot({ b: 1, a: { d: 2, c: 3 } }),
        svc.canonicalizeDatasetSnapshot({ a: { c: 3, d: 2 }, b: 1 }),
        '001: 规范化必须消除键序差异');
      const audit = db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action_code='TRAINING_CANDIDATE_FROZEN'").get().c;
      assert.strictEqual(audit, 1, '001: 冻结必须留痕一次（复用不重复留痕）');
      // 实体归约：派生列还原基字段；标量键与**字典里不存在的键**一律丢弃。
      // 后者是实测踩过的坑——训练样本混着 regime_index 这类分层元数据，
      // 落成幻影测点后等级恒为未评估，会把所有正式训练永久挡死。
      const reduced = svc.assessableEntitiesForFeatureKeys(db,
        ['M6_TEMP', 'M6_TEMP__std', 'M6_PRES__rate', 'dq_flag_count', 'regime_index', '_sample_weight', 'NOT_IN_DICT']);
      assert.deepStrictEqual(reduced.map(e => e.entityId), ['M6_PRES', 'M6_TEMP'],
        '001: 只有字典里真实存在的基字段才是可评估实体（派生列还原、标量/元数据/未登记键丢弃）');
      console.log('TC61-MLADMIT-001 通过：候选冻结/哈希/复用/留痕/实体归约');
    }

    // ── TC61-MLADMIT-002：未评估数据不得正式训练（核心闸门） ─────────────────
    {
      let thrown = null;
      try { svc.startTrainingRun(db, { candidateId: candA.candidateId, purpose: 'FORMAL', actorName: 'M6测试' }); }
      catch (e) { thrown = e; }
      assert.ok(thrown, '002: 未评估数据的正式训练必须被阻断');
      assert.strictEqual(thrown.code, 'TRAINING_ADMISSION_BLOCKED', `002: 必须是准入阻断（实际 ${thrown.code}）`);
      assert.strictEqual(thrown.grade, 'UNASSESSED', '002: 等级必须如实为未评估，不猜 A 也不猜 D');
      const cand = db.prepare('SELECT status FROM model_training_candidates WHERE id=?').get(candA.candidateId);
      assert.strictEqual(cand.status, 'ready', '002: 阻断不得消费候选');
      const runs = db.prepare('SELECT COUNT(*) c FROM model_training_runs').get().c;
      assert.strictEqual(runs, 0, '002: 阻断不得留下训练收据');
      const blockedAudit = db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action_code='TRAINING_RUN_BLOCKED'").get().c;
      assert.strictEqual(blockedAudit, 1, '002: 阻断本身必须可审计（否则"谁试过拿脏数据训练"无据可查）');
      console.log('TC61-MLADMIT-002 通过：未评估 → 正式训练阻断、不消费、无收据、有阻断审计');
    }

    // ── TC61-MLADMIT-003：A 级放行 → 消费 + 收据 + 同一 training_run_id ──────
    let runA;
    {
      setGrade('M6_TEMP', 'A');
      runA = svc.startTrainingRun(db, { candidateId: candA.candidateId, purpose: 'FORMAL', actorName: 'M6测试', actorUserId: 7 });
      assert.strictEqual(runA.admission.grade, 'A', '003: 等级必须取自评估记录');
      assert.strictEqual(runA.candidateConsumed, true, '003: 正式训练必须消费候选');
      const cand = db.prepare('SELECT status FROM model_training_candidates WHERE id=?').get(candA.candidateId);
      assert.strictEqual(cand.status, 'consumed', '003: 候选必须落 consumed');
      const run = db.prepare('SELECT * FROM model_training_runs WHERE id=?').get(runA.runId);
      assert.ok(run, '003: 必须写出训练收据');
      assert.strictEqual(run.training_run_id, runA.trainingRunId, '003: 收据必须带贯穿全链的 run ID');
      assert.strictEqual(run.status, 'candidate', '003: 刚开跑的收据不得直接是 validated');
      assert.strictEqual(run.dataset_sha256, candA.datasetSha256, '003: 收据必须钉住数据集哈希');
      assert.strictEqual(JSON.parse(run.training_config_json).purpose, 'FORMAL', '003: 收据必须记录训练性质');
      const started = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='TRAINING_RUN_STARTED'").all();
      assert.strictEqual(started.length, 1, '003: 开跑必须留痕');
      assert.strictEqual(JSON.parse(started[0].detail_json).training_run_id, runA.trainingRunId, '003: 审计必须带同一 run ID');
      console.log('TC61-MLADMIT-003 通过：A 级放行、候选消费、收据与审计同一 run ID');
    }

    // ── TC61-MLADMIT-004：原子消费——重复点击只可能成功一次 ──────────────────
    {
      let thrown = null;
      try { svc.startTrainingRun(db, { candidateId: candA.candidateId, purpose: 'FORMAL', actorName: 'M6测试' }); }
      catch (e) { thrown = e; }
      assert.ok(thrown, '004: 已消费候选不得再次开跑');
      assert.strictEqual(thrown.decision, 'CANDIDATE_NOT_READY', `004: 必须以状态前置拒绝（实际 ${thrown.decision}）`);
      const runs = db.prepare('SELECT COUNT(*) c FROM model_training_runs').get().c;
      assert.strictEqual(runs, 1, '004: 重复开跑不得多出收据（原子消费的意义）');
      console.log('TC61-MLADMIT-004 通过：候选原子消费，重复提交只成功一次');
    }

    // ── TC61-MLADMIT-004b（Z1 D1 装机实测）：上一次正式训练结束后允许有意重训 ─────────
    // 同一数据集训练成功一次后即永久不可再训 ⇒ 收据因缺陷注册不了时，修好也只能换数据。
    // 现在：已消费 + 有 validated 运行 + 无进行中运行 ⇒ 可再开跑一次，审计标 retrain；进行中时仍拒。
    {
      const first = db.prepare('SELECT id FROM model_training_runs WHERE candidate_id=? ORDER BY id').get(candA.candidateId);
      svc.finishTrainingRun(db, { runId: first.id, ok: true, actorName: 'M6测试' });
      const again = svc.startTrainingRun(db, { candidateId: candA.candidateId, purpose: 'FORMAL', actorName: 'M6测试' });
      assert.ok(again && again.runId !== first.id, '004b: 上次已成功结束的候选必须允许重训');
      const audit = db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='TRAINING_RUN_STARTED' ORDER BY id DESC LIMIT 1").get();
      assert.strictEqual(JSON.parse(audit.detail_json).retrain_of_consumed_candidate, true, '004b: 重训必须在审计里标明');
      let thrown = null;
      try { svc.startTrainingRun(db, { candidateId: candA.candidateId, purpose: 'FORMAL', actorName: 'M6测试' }); }
      catch (e) { thrown = e; }
      assert.ok(thrown && thrown.decision === 'CANDIDATE_NOT_READY', '004b: 重训进行中时重复点击仍只成功一次');
      svc.finishTrainingRun(db, { runId: again.runId, ok: true, actorName: 'M6测试' });
      console.log('TC61-MLADMIT-004b 通过：训练结束后可有意重训（审计标明），进行中仍防重复');
    }

    // ── TC61-MLADMIT-005：B/C/D 真值表与专家批准 ─────────────────────────────
    {
      const mk = (fc, grade, ref) => {
        graphRepo.upsertField({ field_code: fc, field_name: fc, unit: 'u', field_category: 'process' });
        db.prepare('UPDATE field_dictionary SET process_code=? WHERE field_code=?').run('M6-PC', fc);
        setGrade(fc, grade);
        return svc.freezeTrainingCandidate(db, freezeInput(ref, [{ entityType: 'field_series', entityId: fc }], { sample_count: 1 }));
      };
      const expectBlocked = (cand, decision, msg) => {
        let thrown = null;
        try { svc.startTrainingRun(db, { candidateId: cand.candidateId, purpose: 'FORMAL', actorName: 'M6测试' }); }
        catch (e) { thrown = e; }
        assert.ok(thrown && thrown.code === 'TRAINING_ADMISSION_BLOCKED', msg);
        assert.strictEqual(thrown.decision, decision, `${msg}（决策应为 ${decision}，实际 ${thrown && thrown.decision}）`);
      };
      expectBlocked(mk('M6_D1', 'D', 'ref:D'), 'BLOCKED', '005: D 级必须全禁');
      expectBlocked(mk('M6_C1', 'C', 'ref:C'), 'RESEARCH_ONLY', '005: C 级禁止正式训练');
      const candB = mk('M6_B1', 'B', 'ref:B');
      expectBlocked(candB, 'PENDING_APPROVAL', '005: 未批准的 B 级禁止正式训练');
      // 专家批准后放行（批准走既有 H2 通道，M6 不另造审批表）。
      const admission = require(path.join(root, 'dist', 'services', 'training-admission-service'));
      admission.approveTrainingCandidateWithAudit(db, {
        candidateId: candB.candidateId, approvedBy: 'M6专家', note: 'B 级数据经复核可用于正式训练',
      });
      const runB = svc.startTrainingRun(db, { candidateId: candB.candidateId, purpose: 'FORMAL', actorName: 'M6测试' });
      assert.strictEqual(runB.admission.decision, 'ALLOWED', '005: 批准后的 B 级必须放行');
      // C 级可走研发训练（不是全禁，且不消费候选）。
      const candC2 = mk('M6_C2', 'C', 'ref:C2');
      const runC = svc.startTrainingRun(db, { candidateId: candC2.candidateId, purpose: 'RESEARCH', actorName: 'M6测试' });
      assert.strictEqual(runC.candidateConsumed, false, '005: 研发训练不消费候选（同一数据集可反复试跑）');
      console.log('TC61-MLADMIT-005 通过：A/B/C/D/未评估真值表与专家批准闭合');
    }

    // ── TC61-MLADMIT-006：数据集哈希漂移必须阻断 ─────────────────────────────
    {
      const cand = svc.freezeTrainingCandidate(db, freezeInput('ref:drift',
        [{ entityType: 'field_series', entityId: 'M6_TEMP' }], { sample_count: 99 }));
      // 原地篡改已定版快照（真实场景 = 有人手改库或迁移写错），哈希不再自洽。
      db.prepare('UPDATE model_training_candidates SET dataset_snapshot_json=? WHERE id=?')
        .run('{"tampered":true}', cand.candidateId);
      let thrown = null;
      try { svc.startTrainingRun(db, { candidateId: cand.candidateId, purpose: 'FORMAL', actorName: 'M6测试' }); }
      catch (e) { thrown = e; }
      assert.ok(thrown && thrown.code === 'TRAINING_ADMISSION_BLOCKED', '006: 哈希漂移必须阻断');
      assert.match(thrown.message, /哈希漂移/, '006: 阻断原因必须点名哈希漂移');
      const cand2 = db.prepare('SELECT status FROM model_training_candidates WHERE id=?').get(cand.candidateId);
      assert.strictEqual(cand2.status, 'ready', '006: 漂移阻断不得消费候选');
      console.log('TC61-MLADMIT-006 通过：快照定版后被改动即阻断');
    }

    // ── TC61-MLADMIT-007：写回结果——成功晋级、失败必须释放候选 ──────────────
    {
      const fin = svc.finishTrainingRun(db, { runId: runA.runId, ok: true, actorName: 'M6测试', metrics: { r2: 0.9 } });
      assert.strictEqual(fin.status, 'validated', '007: 正式训练成功必须落 validated（模型注册的前置证据）');
      const run = db.prepare('SELECT status, finished_at, training_metrics_json FROM model_training_runs WHERE id=?').get(runA.runId);
      assert.strictEqual(run.status, 'validated');
      assert.ok(run.finished_at, '007: 必须记录结束时间');
      assert.strictEqual(JSON.parse(run.training_metrics_json).r2, 0.9, '007: 指标必须落收据');

      // 失败路径：候选必须回到 ready，否则该数据集因 UNIQUE 约束永久不可重训。
      const cand = svc.freezeTrainingCandidate(db, freezeInput('ref:retry',
        [{ entityType: 'field_series', entityId: 'M6_TEMP' }], { sample_count: 5 }));
      const run2 = svc.startTrainingRun(db, { candidateId: cand.candidateId, purpose: 'FORMAL', actorName: 'M6测试' });
      const fin2 = svc.finishTrainingRun(db, { runId: run2.runId, ok: false, actorName: 'M6测试', failureReason: 'ML 服务离线' });
      assert.strictEqual(fin2.status, 'failed', '007: 失败必须落 failed');
      assert.strictEqual(fin2.candidateReleased, true, '007: 失败必须释放候选');
      const after = db.prepare('SELECT status FROM model_training_candidates WHERE id=?').get(cand.candidateId);
      assert.strictEqual(after.status, 'ready',
        '007: 候选必须回到 ready——同数据集重新冻结只会拿回这一行，停在 consumed 等于永久不可重训');
      // 重训必须真的能跑起来（不是只看状态字段）。
      const retry = svc.startTrainingRun(db, { candidateId: cand.candidateId, purpose: 'FORMAL', actorName: 'M6测试' });
      assert.ok(retry.runId !== run2.runId, '007: 释放后必须能真正重训');
      svc.finishTrainingRun(db, { runId: retry.runId, ok: true, actorName: 'M6测试' });
      console.log('TC61-MLADMIT-007 通过：成功晋级 validated、失败释放候选且可真正重训');
    }

    // ── TC61-MLADMIT-008：研发训练隔离——永不产出可晋级收据 ──────────────────
    {
      const cand = svc.freezeTrainingCandidate(db, freezeInput('ref:research',
        [{ entityType: 'field_series', entityId: 'M6_TEMP' }], { sample_count: 3 }));
      const run = svc.startTrainingRun(db, { candidateId: cand.candidateId, purpose: 'RESEARCH', actorName: 'M6测试' });
      const fin = svc.finishTrainingRun(db, { runId: run.runId, ok: true, actorName: 'M6测试' });
      assert.strictEqual(fin.status, 'candidate',
        '008: 研发训练即便成功也不得落 validated，否则可被 model-registry 当成正式训练证据晋级');
      const row = db.prepare('SELECT status FROM model_training_runs WHERE id=?').get(run.runId);
      assert.strictEqual(row.status, 'candidate');
      const stillReady = db.prepare('SELECT status FROM model_training_candidates WHERE id=?').get(cand.candidateId);
      assert.strictEqual(stillReady.status, 'ready', '008: 研发训练不消费候选');
      // 与 model-registry 的前置条件对齐：validated 收据数只应包含正式训练那几条。
      const validated = db.prepare("SELECT COUNT(*) c FROM model_training_runs WHERE status='validated'").get().c;
      const research = db.prepare("SELECT COUNT(*) c FROM model_training_runs WHERE json_extract(training_config_json,'$.purpose')='RESEARCH' AND status='validated'").get().c;
      assert.strictEqual(research, 0, '008: 任何研发收据都不得出现在 validated 集合里');
      assert.ok(validated >= 2, '008: 正式训练收据应已存在（对照基数）');
      console.log('TC61-MLADMIT-008 通过：研发训练隔离，永不进入可晋级集合');
    }

    // ── TC61-MLADMIT-009：真实入口 confirmWindows('ml_pool') 必须先过闸门 ────
    {
      const DAY = 86400000, nowMs = Date.now();
      const ln = (ms) => { const d = new Date(ms); const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
      const stats = JSON.stringify({ M6_TEMP: { mean: 500, std: 1, slope: 0, n: 30 }, M6_SOFT: { mean: 78, std: 0.5, slope: 0, n: 30 } });
      db.prepare(`INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status, process_code, data_origin)
        VALUES (NULL,?,?,?, 'candidate','M6-PC','IMPORTED')`).run(ln(nowMs - 5 * DAY), ln(nowMs - 5 * DAY + 3600000), stats);
      const winId = db.prepare('SELECT window_id FROM steady_state_windows ORDER BY window_id DESC LIMIT 1').get().window_id;

      // M6_SOFT 尚无质量评估 → 该数据集等级"未评估" → 正式训练必须被挡在 ML 之前。
      let mlCalls = 0;
      const schemaCalls = [];
      const orig = mlBridge.trainFromSamples;
      const origTransport = mlBridge.callMLService;
      mlBridge.callMLService = async (endpoint, body, ...args) => {
        if (endpoint === '/set_schema') {
          schemaCalls.push(body);
          return {ok:true,process_code:body.process_code,config_revision:body.config_revision};
        }
        return origTransport.call(mlBridge,endpoint,body,...args);
      };
      mlBridge.trainFromSamples = async (s, pc, runId) => { mlCalls++; return { ok: true, total: s.length, _runId: runId }; };
      let thrown = null;
      try { await histSvc.confirmWindows([winId], 'ml_pool', { operatorName: 'M6测试' }); }
      catch (e) { thrown = e; }
      assert.ok(thrown, '009: 未评估数据经真实入口也必须被阻断');
      assert.strictEqual(mlCalls, 0,
        '009: 闸门必须在 ML 之前——被阻断时 ML 一次都不能被调用（否则是"先训练后补记"）');
      assert.deepStrictEqual(schemaCalls, [], '009: 未准入不得给侧车发布配置');
      assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM ml_training_configs WHERE process_code='M6-PC'").get().n, 0,
        '009: 未准入的数据不能先占用持久配置');
      const winStatus = db.prepare('SELECT status FROM steady_state_windows WHERE window_id=?').get(winId).status;
      assert.strictEqual(winStatus, 'candidate', '009: 阻断不得把窗落成 confirmed');

      // 补齐评估后放行，并证明 training_run_id 真的传给了 ML。
      setGrade('M6_SOFT', 'A');
      let passedRunId = null;
      let actualContract;
      mlBridge.trainFromSamples = async (s, pc, runId, _replace, _hash, contract) => {
        mlCalls++; passedRunId = runId; actualContract = contract; return { ok: true, total: s.length };
      };
      // V6.7 J28：`/train` 返回 ok 只代表**入池**成功，收据写的是训练的**真实结果**。
      // 本用例测的是"闸门在前 + run ID 贯穿"，不是 Python 训练本身，所以训练结果也要做替身；
      // 不替身的话这里断言的其实是"没有侧车时收据也该写 validated"——那正是 J28 修掉的假话。
      const origOutcome = mlBridge.awaitTrainingOutcome;
      mlBridge.awaitTrainingOutcome = async () => ({
        trained: true, timedOut: false, status: 'idle', message: '',
        metrics: {}, modelLoaded: true, sampleCount: 1,
      });
      try {
        const res = await histSvc.confirmWindows([winId], 'ml_pool',
          // V6.7 J39：IPC 层注入的正是这两个字段（operatorName + operatorUserId）。
          { operatorName: 'M6测试', operatorUserId: j39OperatorId });
        assert.strictEqual(res.confirmed, 1, '009: 准入通过后必须正常确认');
      } finally { mlBridge.trainFromSamples = orig; mlBridge.awaitTrainingOutcome = origOutcome; mlBridge.callMLService = origTransport; }
      assert.strictEqual(schemaCalls.length, 1);
      assert.strictEqual(actualContract.revision, schemaCalls[0].config_revision);
      assert.strictEqual(actualContract.validationOverride.mode, 'time_rolling');
      assert.strictEqual(schemaCalls[0].validation_mode, 'group_batch');
      assert.strictEqual(mlCalls, 1, '009: 放行后 ML 恰好被调用一次');
      assert.ok(passedRunId && /^run-/.test(passedRunId), `009: 必须把 training_run_id 传给 ML（实际 ${passedRunId}）`);
      const receipt = db.prepare('SELECT status, process_code FROM model_training_runs WHERE training_run_id=?').get(passedRunId);
      assert.ok(receipt, '009: 该 run ID 必须有对应收据');
      assert.strictEqual(receipt.status, 'validated',
        '009: 训练真的成功时收据必须收口为已完成（J28：写的是训练结果，不是入池结果）');
      assert.strictEqual(receipt.process_code, 'M6-PC', '009: 收据必须落在真实工艺上');
      // V6.7 J39：**发起人必须落进收据**。此前这里恒为 NULL + 「系统」，于是模型晋级的
      // 职责分离判据（训练者 ≠ 验证者）拿不到训练者，只能回退到注册人头上——判据对的不是真人。
      const who009 = db.prepare('SELECT created_by_user_id, created_by_name FROM model_training_runs WHERE training_run_id=?').get(passedRunId);
      assert.strictEqual(who009.created_by_user_id, j39OperatorId,
        `009: 收据必须记住发起人（实际 ${who009.created_by_user_id}）——晋级的职责分离判据比的就是他`);
      assert.strictEqual(who009.created_by_name, 'M6测试', '009: 发起人姓名同样要如实落库');
      console.log('TC61-MLADMIT-009 通过：稳态窗入池真实入口先过闸门，run ID 贯穿 ML 与收据，发起人进收据');
    }

    // ── TC61-MLADMIT-010：真实入口 pairLabelsWithFeatures(commit) 同样过闸门 ──
    {
      const before = db.prepare('SELECT COUNT(*) c FROM model_training_runs').get().c;
      const win = db.prepare("SELECT window_id, win_start FROM steady_state_windows WHERE status='confirmed' ORDER BY window_id DESC LIMIT 1").get();
      // 配对要求该窗恰好锚定一个真实生产批次（M2 纪律：零批次/多批次都不得入池）。
      db.prepare(`INSERT INTO production_batches (id,batch_no,process_code,batch_type,status,created_at,updated_at)
        VALUES ('M6-PB1','M6-B-001','M6-PC','process','confirmed',?,?)`).run(nowIso, nowIso);
      db.prepare(`INSERT INTO batch_process_windows
        (id,batch_id,process_code,window_start,window_end,window_type,steady_state_window_id,confidence,alignment_method,created_at)
        VALUES ('M6-W-1','M6-PB1','M6-PC',?,?,'steady',?,0.9,'manual',?)`)
        .run(win.win_start, win.win_start.slice(0, 11) + '23:59:59', win.window_id, nowIso);
      const impId = db.prepare(`INSERT INTO historian_import_batches (file_name, file_sha256, imported_at, status, row_count, imported_by, data_origin, process_code)
        VALUES ('m6-lab.csv',?,?, 'processed',1,'M6测试','IMPORTED','M6-PC')`).run('c'.repeat(64), nowIso).lastInsertRowid;
      // 化验时刻 = 窗起点 + 30 分钟，且**与 win_start 用同一分隔符**——窗匹配是字符串比较，
      // 'T'(0x54) > ' '(0x20)，混用分隔符会让窗内样本被判到窗外（M10 已实测过这一类错筛）。
      // ⚠ 必须真的做时间加法：早先写成"把分钟位硬置为 30"，当挂钟分钟 > 30 时
      // labelAt 会落在窗起点之前 → 配对为 0，形成只在一天中某些时段红的时间依赖假失败。
      const labelAt = (() => {
        const [d, t] = win.win_start.split('T');
        const [Y, M, D] = d.split('-').map(Number);
        const [h, mi, s] = t.split(':').map(Number);
        const dt = new Date(Y, M - 1, D, h, mi, s);
        dt.setMinutes(dt.getMinutes() + 30);
        const p = (n) => String(n).padStart(2, '0');
        return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}T${p(dt.getHours())}:${p(dt.getMinutes())}:${p(dt.getSeconds())}`;
      })();
      // V6.7 J30：配对样本的特征取自**时滞时段内的真实过程点**，不再取 stats_json 的整窗统计。
      // 窗只有统计、底下没有过程点，是产品永远产不出来的状态（窗本来就是从过程点检测出来的），
      // 那样样本里只剩标签列，角色判不出特征 ⇒ 收据的特征声明为空（J34 的断言会红）。
      // 因此补上窗内真实过程点，覆盖 t_feat 前后。
      const winFeatureReadings = [];
      {
        const [d0, t0] = win.win_start.split('T');
        const [Y0, M0, D0] = d0.split('-').map(Number);
        const [h0, mi0, s0] = t0.split(':').map(Number);
        const p2 = (n) => String(n).padStart(2, '0');
        for (const [offMin, v] of [[0, 499.4], [15, 499.8], [30, 500.2], [45, 500.6], [60, 501.0]]) {
          const dt = new Date(Y0, M0 - 1, D0, h0, mi0, s0);
          dt.setMinutes(dt.getMinutes() + offMin);
          const ts = `${dt.getFullYear()}-${p2(dt.getMonth() + 1)}-${p2(dt.getDate())}T${p2(dt.getHours())}:${p2(dt.getMinutes())}:${p2(dt.getSeconds())}`;
          winFeatureReadings.push({ sampledAt: ts, value: v });
        }
      }
      seedCanonicalHistorian(db, { batchId: Number(impId), processCode: 'M6-PC', fieldCode: 'M6_TEMP', readings: winFeatureReadings });
      seedCanonicalHistorian(db, { batchId: Number(impId), processCode: 'M6-PC', fieldCode: 'M6_SOFT',
        readings: [{ sampledAt: labelAt, value: 78.5 }] });
      // 模拟 J86 的存量错误：同一条配对已有当前特征契约，但来源列仍是旧默认值。
      // 修复后的入口必须按底层窗/标签来源把它识别为 stale 并覆盖为 IMPORTED，
      // 不能因为“已配对”而永久跳过。
      const { WINDOW_FEATURE_SCHEMA_CURRENT_HASH } = require(path.join(root, 'dist', 'shared', 'ml', 'window-feature-schema'));
      db.prepare(`INSERT INTO label_pairings
        (label_field_code,label_sampled_at,window_id,window_feature_schema_hash,data_origin)
        VALUES (?,?,?,?, 'LEGACY_EXISTING')`).run('M6_SOFT', labelAt, win.window_id, WINDOW_FEATURE_SCHEMA_CURRENT_HASH);

      let passedRunId = null;
      const orig = mlBridge.trainFromSamples;
      const origTransport = mlBridge.callMLService;
      let configuredSchema, actualContract;
      mlBridge.callMLService = async (endpoint, body, ...args) => {
        if (endpoint === '/set_schema') {
          configuredSchema = body;
          return {ok:true,process_code:body.process_code,config_revision:body.config_revision};
        }
        return origTransport.call(mlBridge,endpoint,body,...args);
      };
      mlBridge.trainFromSamples = async (s, pc, runId, _replace, _hash, contract) => {
        passedRunId = runId; actualContract = contract; return { ok: true, total: s.length };
      };
      // V6.7 J28：收据写训练的真实结果，因此训练结果同样要替身（本用例测的是候选/收据/来源可追溯）。
      const origOutcome = mlBridge.awaitTrainingOutcome;
      mlBridge.awaitTrainingOutcome = async () => ({
        trained: true, timedOut: false, status: 'idle', message: '',
        metrics: { M6_SOFT: { r2: 0.62, mae: 0.3, skill_score: 0.41 } },
        modelLoaded: true, sampleCount: 1,
      });
      // V6.7 J36：训练产物清单只有侧车知道。不替身它，`registrableMetrics` 的
      // "摆形状"分支在本门里永远不执行，正向断言就成了恒真。
      const origVer = mlBridge.trainingVersionFor;
      // Q209: this double bypasses the bridge, so supply the same pinned shape, not a mutable history row.
      mlBridge.trainingVersionFor = async (rid, pc) => ({
        version_id: 7, training_run_id: rid, sample_count: 1, target_count: 1,
        process_code: pc, validation_mode: 'random_kfold',
        model_generation: { contract_version: 2, process_code: pc, generation_id: rid,
          schema_revision: configuredSchema.config_revision, schema_hash: 'f'.repeat(64) },
        metrics: { M6_SOFT: { r2: 0.62, mae: 0.3, skill_score: 0.41, validation_mode: 'random_kfold' } },
        interval_calibration: { M6_SOFT: { calibrated: false, status: 'unavailable', split_mode: 'random_kfold',
          empirical_coverage: null, calibration_n: 0, evaluation_n: 0 } },
        artifacts: {
          snapshot_path: 'C:/ml/version_snapshots/7.json',
          model_meta: 'C:/ml/model_meta.json',
          scaler: 'C:/ml/feature_scaler.pkl',
          models: ['C:/ml/xgb_model_M6_SOFT.pkl'],
        },
      });
      let res;
      // V6.7 J39：IPC 层从 currentUser 注入 actor；服务层必须把它写进收据。
      try { res = await histSvc.pairLabelsWithFeatures({ commit: true, actor: { userId: j39OperatorId, name: 'M6测试' } }); }
      finally { mlBridge.trainFromSamples = orig; mlBridge.awaitTrainingOutcome = origOutcome;
        mlBridge.trainingVersionFor = origVer; mlBridge.callMLService = origTransport; }
      assert.strictEqual(actualContract.revision, configuredSchema.config_revision);
      assert.strictEqual(actualContract.validationOverride, undefined);
      assert.strictEqual(res.committed, 1, '010: 一条化验值必须配成一条样本');
      assert.ok(passedRunId && /^run-/.test(passedRunId), '010: 配对入池必须带 training_run_id');
      const after = db.prepare('SELECT COUNT(*) c FROM model_training_runs').get().c;
      assert.strictEqual(after, before + 1, '010: 配对入池必须新增恰好一条收据');
      const receipt = db.prepare('SELECT status, candidate_id, data_origin FROM model_training_runs WHERE training_run_id=?').get(passedRunId);
      assert.strictEqual(receipt.status, 'validated',
        '010: 训练真的成功时必须写回收据（J28：收据写训练结果，不是入池结果）');
      assert.strictEqual(receipt.data_origin, 'IMPORTED',
        '010/J86: 配对训练运行必须继承导入样本来源，不得回落 LEGACY_EXISTING');
      const cand = db.prepare('SELECT status, source_reference, data_origin FROM model_training_candidates WHERE id=?').get(receipt.candidate_id);
      assert.strictEqual(cand.status, 'consumed', '010: 正式训练必须消费候选');
      assert.match(cand.source_reference, /^label_pairing:/, '010: 候选必须记录真实来源');
      assert.strictEqual(cand.data_origin, 'IMPORTED',
        '010/J86: 训练候选必须继承导入样本来源，不得回落 LEGACY_EXISTING');
      const pairingOrigin = db.prepare(
        'SELECT data_origin FROM label_pairings WHERE label_field_code=? AND label_sampled_at=?'
      ).get('M6_SOFT', labelAt);
      assert.strictEqual(pairingOrigin.data_origin, 'IMPORTED',
        '010/J86: label_pairings 必须明确记录导入来源');
      const who010 = db.prepare('SELECT created_by_user_id, created_by_name FROM model_training_runs WHERE training_run_id=?').get(passedRunId);
      assert.strictEqual(who010.created_by_user_id, j39OperatorId,
        `010: 配对入池的收据同样必须记住发起人（实际 ${who010.created_by_user_id}）`);
      assert.strictEqual(who010.created_by_name, 'M6测试', '010: 发起人姓名同样要如实落库');
      // V6.7 J34：收据必须自带**本次训练的特征列与目标列**。
      // 注册闸第一步就查它（`训练配置未声明特征/目标字段，注册已阻断`），而数据接入的
      // 两条入池路径原先只写 entry/purpose/admission_*，于是走这条链训出来的模型
      // **永远注册不了**——M6 在真实客户环境不可达（装机态实测确认）。
      const cfg = JSON.parse(db.prepare('SELECT training_config_json c FROM model_training_runs WHERE training_run_id=?').get(passedRunId).c || '{}');
      assert.ok(Array.isArray(cfg.feature_field_codes) && cfg.feature_field_codes.length > 0,
        '010/J34: 收据必须声明特征列，否则模型永远过不了注册闸第一步');
      assert.ok(Array.isArray(cfg.target_field_codes) && cfg.target_field_codes.length > 0,
        '010/J34: 收据必须声明目标列');
      // 与 J29 送给侧车的那份必须同源：收据说一套、侧车训另一套，等于证据对不上模型。
      assert.strictEqual(cfg.config_revision, configuredSchema.config_revision);
      assert.deepStrictEqual(cfg.feature_field_codes,configuredSchema.feature_cols);
      assert.deepStrictEqual(cfg.target_field_codes,configuredSchema.label_cols);
      assert.ok(cfg.target_field_codes.every(t => !cfg.feature_field_codes.includes(t)),
        '010/J34: 目标列不得同时出现在特征列里（角色判定只有 splitTrainingSchemaColumns 一个入口）');
      // V6.7 J35：注册闸要求 `validation_json.passed === true` 且其 dataset_sha256 与收据一致
      // （即"验过，而且验的就是这一份数据"）。这个形状此前在 src/ 下**一次都没产出过**：
      // 数据接入链写 {}、归档训练写 { mode }，只有测试夹具手工造过它 ⇒ 注册门一直绿，
      // 而三条真实训练入口没有一条注册得成功。门必须钉在**产品自己产出**这件事上。
      const vrow = db.prepare('SELECT validation_json, dataset_sha256 FROM model_training_runs WHERE training_run_id=?').get(passedRunId);
      const vjson = JSON.parse(vrow.validation_json || '{}');
      assert.strictEqual(vjson.passed, true,
        '010/J35: 产品必须自己产出数据集验证收据，否则模型注册第一关就断');
      assert.strictEqual(vjson.dataset_sha256, vrow.dataset_sha256,
        '010/J35: 验证收据的哈希必须等于收据上的哈希——注册闸比的就是这两个值相等');
      assert.ok(String(vjson.basis || '').trim(),
        '010/J35: passed 必须带依据（过了训练准入闸），不能是一句空口签字');
      // V6.7 J36：训练产物清单必须从侧车取回并摆成注册闸要的形状。
      // 注册读 `metrics.status[目标]` 与 `metrics.version`（版本号 + 工件绝对路径），
      // 而产品三条入口写的都是**平铺** metrics ⇒ 永远断在「训练收据缺少可验证的目标指标」。
      // 本用例的 ML 是替身、拿不到真实工件，所以这里守的是**证据不齐时不得伪造**：
      // 宁可保持平铺让注册闸如实报缺，也不能拿半份证据摆出一个像样的 status/version。
      const mrow = db.prepare('SELECT training_metrics_json, artifact_paths_json FROM model_training_runs WHERE training_run_id=?').get(passedRunId);
      const mjson = JSON.parse(mrow.training_metrics_json || '{}');
      assert.ok(mjson.version, '010/J36: 工件清单齐备时必须摆出 version，否则注册永远拿不到证据');
      assert.deepStrictEqual(Object.keys(mjson.status || {}), ['M6_SOFT'],
        '010/J36: status 必须逐目标摆放，且只收真正带指标的目标');
      if (mjson.version) {
        assert.ok(mjson.status && typeof mjson.status === 'object',
          '010/J36: 摆了 version 就必须同时有逐目标的 status——半份证据比没有更危险');
        assert.strictEqual(mjson.version.training_run_id, passedRunId,
          '010/J36: 版本收据必须绑本次 training_run_id，不得指向别次训练的工件');
        const ap = JSON.parse(mrow.artifact_paths_json || 'null');
        assert.ok(ap && ap.snapshot_path && ap.artifact_paths,
          '010/J36: 摆了 version 就必须同时落制品路径');
        // 注册闸要的是**可验证**的制品：model_meta/scaler 绝对路径 + 非空 models 数组。
        // 只验"字段在"会放过半份证据（实测：models 为空数组照样通过），那是恒真断言。
        assert.ok(ap.artifact_paths.model_meta && ap.artifact_paths.scaler,
          '010/J36: 制品收据必须带 model_meta 与 scaler 路径');
        assert.ok(Array.isArray(ap.artifact_paths.models) && ap.artifact_paths.models.length > 0,
          '010/J36: 模型制品路径不得为空——空数组过不了注册闸的 assertArtifacts，摆出来只是半份证据');
      } else {
        assert.ok(!mjson.status,
          '010/J36: 没有版本/工件证据时不得单独摆出 status，那会让注册闸拿半份证据判通过');
      }
      // J86：来源不能只停在 candidate/run/pairing，训练快照、池样本和消费关系也必须
      // 显式继承同一来源；否则下游从 SQLite 重建训练池时会重新看到默认 LEGACY_EXISTING。
      const recorded = recordTrainingSnapshot({
        processCode: 'M6-PC',
        dataOrigin: 'IMPORTED',
        samples: [{
          M6_TEMP: 500.2,
          M6_SOFT: 78.5,
          _production_batch_id: 'M6-PB1',
          _steady_state_window_id: 'M6-W-1',
          _source_import_receipt_ids: [Number(impId)],
          _label_identity: `M6-PB1:M6_SOFT:${labelAt}`,
          _data_origin: 'IMPORTED',
        }],
        featureFieldCodes: ['M6_TEMP'],
        targetFieldCodes: ['M6_SOFT'],
        qualityRuleVersion: 'M6-J86',
        codeVersion: 'm6-j86-test',
        modelSchemaVersion: 'features:M6_TEMP|targets:M6_SOFT',
        createdByName: 'M6测试',
      });
      assert.strictEqual(
        db.prepare('SELECT data_origin FROM ml_training_snapshots WHERE snapshot_id=?').get(recorded.snapshot_id).data_origin,
        'IMPORTED',
        '010/J86: 训练快照必须继承导入来源',
      );
      assert.strictEqual(
        db.prepare('SELECT data_origin FROM ml_pool_samples WHERE snapshot_id=?').get(recorded.snapshot_id).data_origin,
        'IMPORTED',
        '010/J86: 训练池样本必须继承导入来源',
      );
      const lineageOrigins = db.prepare(
        'SELECT DISTINCT data_origin FROM ml_lineage_consumptions WHERE snapshot_id=? ORDER BY data_origin',
      ).all(recorded.snapshot_id);
      assert.deepStrictEqual(lineageOrigins.map(row => row.data_origin), ['IMPORTED'],
        '010/J86: 训练血缘消费关系必须继承导入来源');
      console.log('TC61-MLADMIT-010 通过：化验配对真实入口过闸门，候选/收据/来源可追溯');
    }

    console.log('\nV6.1 M6 专项全部通过（TC61-MLADMIT-001～010）');
    process.exitCode = 0;
  } catch (err) {
    console.error('V6.1 M6 专项失败:', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    try { if (database) database.closeDatabase(); } catch { /* 忽略 */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    app.exit(process.exitCode);
  }
});
