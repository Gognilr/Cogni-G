'use strict';

/**
 * V6.8 S4-2c（S4 方案 §6.2 收口门）· 放大推演端到端：无模型一组 + 有已上岗模型一组。
 *
 * 夹具：隔离库、两工艺（起始级 / 目标级）已确认映射、基准任务含数值；出站传输桩沿用
 * test/v63-s6-outbound-gate.js / v68-s4-outbound-two-process.js 的写法（替换 http-transport.executeHttpAttempt，
 * C2 预览窗口用桩自动批准）；模型回包由桩按「真正发出去的出境代号」现编，经真实的解析 → 还原 → 第二道规则 → 落库。
 *
 * 无模型一组（A）：建任务 → 开始分析 → C2 预览（无覆盖缺口、可发送）→ 桩返回区间建议 → 还原 → 第二道规则 → 建议落库；
 *   零 ML 调用（predict / predictEphemeral 都不得出现）；披露「本次无本厂历史数据支撑」（出境块与报告都带）；
 *   越界建议被拦（下端越界上端合法 / 两端越界 / 点值），不落库；旧项目与旧推演记录照常可读；
 *   中试实测经既有执行反馈回录，「报告与实测」逐条给出命中 / 偏离。
 * 有已上岗模型一组（B）：先验出现——只预测基准任务、不写 ml_prediction_results、不改建议；报告里先验证据有条目。
 * 变异反例见 docs/V6.8/取证/运行产物/S4-2c-*。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { buildWorld, dist } = require('./helpers/s4-deduction-world');

let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s4-e2e-'));
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  const restoreAll = () => originals.splice(0).reverse().forEach(([object, key, value]) => { try { object[key] = value; } catch (_) {} });
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's4-e2e.db'));
    require(dist('services', 'seed-data')).initializeSeedData();
    const w = buildWorld();
    const { db, ids } = w;
    const svc = require(dist('services', 'external-model-call-service')).externalModelCallService;
    const modelConfig = require(dist('services', 'model-config-service')).modelConfigService;
    const transport = require(dist('services', 'outbound', 'http-transport'));
    const outboundPreview = require(dist('main', 'outbound-preview-approval'));
    const llmGateway = require(dist('services', 'llm-gateway'));
    const ml = require(dist('services', 'ml-bridge-service')).mlBridgeService;
    const runtime = require(dist('services', 'runtime-mode-service'));
    const eligibility = require(dist('services', 'ml-model-eligibility'));
    const projection = require(dist('services', 'outbound', 'outbound-identity-projection'));
    const reportModule = require(dist('services', 'scaleup-deduction-report'));
    const { scaleupService } = require(dist('services', 'scaleup-service'));
    const { scaleupDeductionService } = w;

    const calls = { predict: 0, ephemeral: [] };
    const PRED = [
      { field_code: 's42f_prod', predicted_value: 64.3125, q10: 55.0625, q90: 72.0625 },
      { field_code: 's42f_temp', predicted_value: 233.4375, q10: 225.1875, q90: 241.5625 },
    ];
    const mlOut = () => ({
      prediction_json: JSON.stringify({ predictions: PRED }), shap_json: '[]', anomaly_flags_json: null,
      model_version: 'e2e', confidence_score: 0.9, ood_status: 'in_dist',
    });
    const stubMl = ({ loaded }) => {
      replace(ml, 'predict', async () => { calls.predict++; throw new Error('放大推演端到端不得调用 predict'); });
      replace(ml, 'isModelLoadedForProcess', async pc => loaded(pc));
      replace(ml, 'predictEphemeral', async ctx => { calls.ephemeral.push(ctx); return mlOut(); });
    };
    const mode = ({ production, eligible }) => {
      restoreAll();
      replace(runtime, 'isProductionMode', () => production);
      // 「有已上岗模型」= 只有起始级工艺有；目标级工艺（放大任务自己的 process_code）没有——这才是放大推演的真实处境
      replace(eligibility, 'resolveActiveQualifiedModel', pc => (eligible && pc === w.FROM)
        ? { eligible: true, model: { id: 7, process_code: w.FROM, status: 'active' } }
        : { eligible: false, reasonCode: 'ML_NO_QUALIFIED_MODEL' });
      replace(llmGateway, 'buildStructuredPrompt', () => ({ graphMode: false, systemPrompt: '', userPrompt: '' }));
      calls.predict = 0; calls.ephemeral = [];
    };

    const cloud = modelConfig.saveProvider({
      id: 's42e-cloud', name: 'S42E Cloud', provider_type: 'cloud', vendor: 'custom',
      endpoint_url: 'https://example.invalid/v1/chat/completions', api_key: 'synthetic-test-key', model_name: 'stub', enabled: true, timeout_ms: 1000,
    });

    // 桩回包：按「真正发出去的出境代号」与该任务已写下的仿射映射，把真实空间的区间换成模型会给出的脱敏空间区间
    const respond = (taskId, ranges) => {
      const mappings = projection.listOutboundIdentityMappings(taskId);
      const aliasOf = code => (mappings.find(m => m.local_value === code) || {}).outbound_value;
      const affine = code => {
        const row = db.prepare("SELECT strategy_params_json AS p FROM task_field_mappings WHERE task_id=? AND original_field_code=? AND strategy_type='P2_AFFINE' ORDER BY id DESC LIMIT 1").get(taskId, code);
        assert.ok(row, `任务 ${taskId} 没有 ${code} 的仿射映射`);
        const p = JSON.parse(row.p);
        return x => p.a * x + p.b + (Number(p.epsilon) || 0);
      };
      const recs = ranges.map(([code, lo, hi], index) => {
        const alias = aliasOf(code);
        assert.ok(alias, `出境清单里没有 ${code} 的代号`);
        const map = affine(code);
        const a = map(lo);
        const b = map(hi);
        return {
          recommendation_code: `E2E-${taskId}-${index}`, priority_level: 'medium', confidence_level: 'medium',
          suggestion_five_part: {
            goal: { goal_type: 'target_achievement', goal_text: '在目标装置上验证放大后的参数范围' },
            action: { action_target_type: 'process_metric', action_target_code: alias, action_target_name: alias, action_direction: 'adjust' },
            magnitude: { suggested_range_min: Math.min(a, b), suggested_range_max: Math.max(a, b), unit: '℃' },
            constraints_and_risks: { risk_level: 'medium', constraint_notes: ['需中试验证'], risk_notes: ['放大后传热变差'] },
            evidence: { rules: [], experiences: [], cases: [], model_reasoning_summary: '按放大基准与目标装置安全区间推演' },
          },
        };
      });
      return JSON.stringify({
        schema_version: 'v2', request_id: `e2e-${taskId}`, result_summary: '放大推演建议', recommendations: recs,
        predicted_results: [], risk_analysis: { overall_risk_level: 'medium', risk_items: [] },
        explanations: { key_factors: [], sensitivity_analysis: '', model_reasoning_summary: '' },
      });
    };

    const analyze = async (taskId, ranges) => {
      db.prepare('UPDATE analysis_tasks SET outbound_permission=1 WHERE id=?').run(taskId);
      svc.setConfig(modelConfig.buildProviderCallConfig(cloud));
      const previews = [];
      const bodies = [];
      outboundPreview.setOutboundPreviewWindowProvider(() => ({
        isDestroyed: () => false, isMinimized: () => false, show: () => {}, focus: () => {},
        webContents: { isDestroyed: () => false, send: (channel, request) => {
          if (channel !== 'model:outboundPreviewRequired') return;
          previews.push(request);
          outboundPreview.resolveOutboundPreviewApproval(request.preview_id, request.task_id, request.can_send ? request.request_sha256 : null);
        } },
      }));
      replace(transport, 'executeHttpAttempt', async (_u, _h, body) => {
        bodies.push(body);
        return { ok: true, httpStatus: 200, responseText: respond(taskId, ranges), thrownError: null, isTimeout: false, isRetryable: false };
      });
      let result;
      try { result = await svc.callExternalModel(taskId, 'S42E 操作员', { forceProviderId: 's42e-cloud', suppressFinalTransition: true }); }
      finally { outboundPreview.setOutboundPreviewWindowProvider(null); }
      return { result, previews, bodies };
    };
    const recsOf = taskId => db.prepare('SELECT * FROM recommendations WHERE task_id=? ORDER BY id').all(taskId);
    const predRows = () => db.prepare('SELECT COUNT(*) AS n FROM ml_prediction_results').get().n;

    // 旧项目与旧推演记录（先于一切放大推演任务存在）
    const legacyProject = scaleupService.createProject({ name: 'E2E 旧项目', description: '旧推演留存' });
    db.prepare(`INSERT INTO scaleup_levels (project_id,level,process_code,scale_basis_json) VALUES (?,?,?,?)`)
      .run(legacyProject.id, 'lab', w.FROM, JSON.stringify({ volume_m3: 1 }));
    const runsAtStart = () => db.prepare('SELECT COUNT(*) AS n FROM scaleup_runs').get().n;
    const legacyRun = Number(db.prepare(`INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood, operating_point_json)
      VALUES (?, 'lab', 'prod', 10, '{}', 0, '{}')`).run(legacyProject.id).lastInsertRowid);
    const runsBaseline = runsAtStart();

    // ══════════════════ A. 无已上岗模型 ══════════════════
    const A = {};
    await test('A1 建任务：就绪判定通过 → 建出 scale_up_deduction 任务（process_code=目标级），草稿；不能从普通通道手工创建', () => {
      mode({ production: false, eligible: false }); stubMl({ loaded: () => false });
      const ready = scaleupDeductionService.assess(w.input);
      assert.strictEqual(ready.ready, true, JSON.stringify(ready.blocks));
      const created = w.create();
      A.taskId = created.task_id;
      const row = db.prepare('SELECT task_type, process_code, task_status FROM analysis_tasks WHERE id=?').get(A.taskId);
      assert.deepStrictEqual(row, { task_type: 'scale_up_deduction', process_code: w.TO, task_status: 'draft' });
      const { taskRepository } = require(dist('repositories', 'task-repository'));
      assert.throws(() => taskRepository.createTask({ task_name: '手工放大', task_type: 'scale_up_deduction', task_source: 'manual_create', confidentiality_level: 'normal', target_summary: 'x', creator_name: 'x' }));
    });

    await test('A2 开始分析：C2 预览无覆盖缺口且可发送；发出的正文只有目标级代号，起始级标识 / 基准原值零出现；披露「本次无本厂历史数据支撑」；零 ML 调用', async () => {
      mode({ production: false, eligible: false }); stubMl({ loaded: () => false });
      const before = predRows();
      const out = await analyze(A.taskId, [['s42t_temp', 150, 250]]);
      A.out = out;
      assert.ok(out.previews.length >= 1, '云端请求必须先过 C2 预览');
      for (const p of out.previews) assert.deepStrictEqual(p.coverage_issues, [], '覆盖缺口：' + JSON.stringify(p.coverage_issues));
      assert.ok(out.previews.every(p => p.can_send === true));
      assert.strictEqual(out.bodies.length, 1, '恰好发出一次请求：' + JSON.stringify(out.result && out.result.error_message));
      const lower = out.bodies[0].toLowerCase();
      for (const id of ids.all) assert.ok(!lower.includes(id.toLowerCase()), `发出的正文里不应有起始级标识「${id}」`);
      for (const v of Object.values(w.BASE_VALUES)) assert.ok(!out.bodies[0].includes(String(v)), `基准值原值 ${v} 不得出现`);
      assert.ok(/F_[A-F0-9]{20}/.test(out.bodies[0]), '目标级字段以代号出境');
      assert.ok(out.bodies[0].includes('本次无本厂历史数据支撑'), '出境块披露无本厂历史数据支撑');
      assert.strictEqual(calls.predict, 0, '零 ML predict');
      assert.strictEqual(calls.ephemeral.length, 0, '没有已上岗模型：零临时预测');
      assert.strictEqual(predRows(), before, 'ml_prediction_results 一行不增');
    });

    await test('A3 桩返回区间建议 → 还原到目标级真实字段与真实量纲 → 第二道规则通过 → 建议落库（区间两端有序、在安全区间 [100,300] 内）', () => {
      assert.strictEqual(A.out.result.success, true, '区间建议通过第二道规则，分析成功');
      const recs = recsOf(A.taskId);
      assert.strictEqual(recs.length, 1, '应落库一条建议；结果：' + JSON.stringify(A.out.result && { ok: A.out.result.success, msg: A.out.result.error_message }));
      const r = recs[0];
      assert.strictEqual(r.action_target_code, 's42t_temp', '建议还原到目标级真实字段码，不是出境代号');
      assert.ok(Math.abs(r.suggested_range_min - 150) < 0.01 && Math.abs(r.suggested_range_max - 250) < 0.01, `区间应还原为 [150, 250]：[${r.suggested_range_min}, ${r.suggested_range_max}]`);
      assert.ok(r.suggested_range_min < r.suggested_range_max);
      assert.ok(r.suggested_range_min >= 100 && r.suggested_range_max <= 300, '两端都在目标装置安全区间内');
      assert.strictEqual(db.prepare('SELECT ml_prior_status AS s FROM scaleup_deduction_tasks WHERE task_id=?').get(A.taskId).s, 'unavailable', '先验：无已上岗模型');
    });

    await test('A4 越界建议被拦：下端越界上端合法 / 两端越界 / 点值——一条都不落库', async () => {
      const cases = [['下端越界上端合法', [['s42t_temp', 60, 250]]], ['两端越界', [['s42t_temp', 20, 40]]], ['点值', [['s42t_temp', 200, 200]]]];
      for (const [label, ranges] of cases) {
        mode({ production: false, eligible: false }); stubMl({ loaded: () => false });
        // 每个反例各用一个新的放大推演任务（基准值指纹不同 → 不复用旧任务）
        db.prepare("UPDATE task_process_metric_values SET actual_value=? WHERE task_id=? AND field_code='s42f_temp'").run(181.375 + cases.findIndex(c => c[0] === label) + 1, w.baseTask.id);
        const id = w.create().task_id;
        assert.notStrictEqual(id, A.taskId, `${label}：应是新任务`);
        const got = await analyze(id, ranges);
        assert.strictEqual(got.result.success, false, `${label}：越界 / 点值建议不得形成成功的分析结果`);
        if (label !== '点值') {
          assert.ok(db.prepare("SELECT 1 FROM audit_logs WHERE action_target_id=? AND action_code='CRITICAL_RECOVERY_OVERFLOW' LIMIT 1").get(id), `${label}：越界要留下目标装置安全区间的越界审计`);
        }
        assert.deepStrictEqual(recsOf(id).filter(r => r.action_target_code === 's42t_temp'), [], `${label}：越界 / 点值建议不得落库`);
      }
    });

    await test('A5 旧项目与旧推演记录照常可读（不被放大推演任务改动 / 混入）', () => {
      assert.ok(scaleupService.listProjects().some(p => p.id === legacyProject.id && p.name === 'E2E 旧项目'));
      assert.strictEqual(scaleupService.getProject(legacyProject.id).name, 'E2E 旧项目');
      const runs = scaleupService.listRuns(legacyProject.id);
      assert.deepStrictEqual(runs.map(r => r.id), [legacyRun]);
      assert.strictEqual(runsAtStart(), runsBaseline, '放大推演任务不写 scaleup_runs');
      assert.ok(scaleupDeductionService.listByProject(w.projectId).length >= 1);
      assert.deepStrictEqual(scaleupDeductionService.listByProject(legacyProject.id), []);
    });

    await test('A6 报告与实测（无模型）：建议区间 + 披露「本次无本厂历史数据支撑」；中试实测经既有执行反馈回录后逐条命中 / 偏离', () => {
      let rep = reportModule.getDeductionReport(A.taskId);
      assert.strictEqual(rep.rows.length, 1);
      assert.strictEqual(rep.rows[0].verdict, 'no_actual');
      assert.strictEqual(rep.prior.status, 'unavailable');
      assert.ok(rep.disclosures.some(d => d.includes('本次无本厂历史数据支撑')));
      assert.ok(rep.disclosures.some(d => d.includes('超出可靠外推范围')), '倍数 37 倍，带外推披露');
      assert.deepStrictEqual(rep.counts, { total: 1, hit: 0, miss: 0, pending: 1 });
      // 走真实的执行反馈工作流：键 = 建议条目的目标级字段码
      const { executionFeedbackWorkflowService: workflow } = require(dist('services', 'execution-feedback-workflow-service'));
      const recId = recsOf(A.taskId)[0].id;
      db.prepare("UPDATE analysis_tasks SET task_status='decision_finalized' WHERE id=?").run(A.taskId);
      db.prepare("UPDATE recommendations SET expert_decision_status='accepted' WHERE id=?").run(recId);
      workflow.submit({
        task_id: A.taskId, recommendation_id: recId, actual_execution_note: '按建议在中试装置执行', actual_result_summary: '中试温度 210',
        actual_values_json: JSON.stringify({ s42t_temp: 210 }), expected_task_status: 'decision_finalized',
      }, { userId: w.adminId, name: 'S42 管理员' });
      rep = reportModule.getDeductionReport(A.taskId);
      assert.strictEqual(rep.rows[0].actual_value, 210);
      assert.strictEqual(rep.rows[0].verdict, 'hit');
      assert.deepStrictEqual(rep.counts, { total: 1, hit: 1, miss: 0, pending: 0 });
      assert.ok(rep.feedback && rep.feedback.summary.includes('210'));
      // 偏离判定（纯函数，覆盖两侧与边界）
      assert.deepStrictEqual(reportModule.judgeVerdict(150, 250, 320), { verdict: 'above', deviation: 70 });
      assert.deepStrictEqual(reportModule.judgeVerdict(150, 250, 100), { verdict: 'below', deviation: 50 });
      assert.deepStrictEqual(reportModule.judgeVerdict(150, 250, 250), { verdict: 'hit', deviation: 0 });
      assert.strictEqual(reportModule.judgeVerdict(250, 150, 200).verdict, 'hit', '区间两端颠倒也按有序处理');
      assert.strictEqual(reportModule.judgeVerdict(null, 250, 200).verdict, 'hit', 'Q021 单边上限之内');
      assert.strictEqual(reportModule.judgeVerdict(null, 250, 300).verdict, 'above', 'Q021 单边上限以外');
      assert.strictEqual(reportModule.judgeVerdict(null, null, 200).verdict, 'no_range', 'Q021 两端都缺不能判命中');
      // 导出：报告 HTML 含区间与对比，不含任何字段编码 / 绝对放大依据
      const doc = reportModule.buildDeductionReport(A.taskId);
      assert.ok(doc.html.includes('命中区间') && doc.html.includes('本次无本厂历史数据支撑'));
      assert.ok(!/s42t_temp|s42f_|12\.3456|456\.789/.test(doc.html), '报告里不得有字段编码或绝对放大依据');
      // 放大任务的实测不进偏置校正（训练排除）
      const bias = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'bias-correction-service.ts'), 'utf8');
      assert.match(bias, /task_type = 'scale_up_deduction'/);
    });

    // ══════════════════ B. 有已上岗模型 ══════════════════
    await test('B1 有已上岗模型：先验出现——只预测基准任务（任务号 = 基准任务）、不走 predict、不写 ml_prediction_results；建议仍落库、先验不改建议', async () => {
      mode({ production: true, eligible: true }); stubMl({ loaded: () => true });
      db.prepare("UPDATE task_process_metric_values SET actual_value=? WHERE task_id=? AND field_code='s42f_temp'").run(190.5, w.baseTask.id);
      const taskId = w.create().task_id;
      A.priorTask = taskId;
      const before = predRows();
      const out = await analyze(taskId, [['s42t_temp', 160, 240]]);
      assert.strictEqual(out.bodies.length, 1, '请求发出：' + JSON.stringify(out.result && out.result.error_message));
      assert.strictEqual(calls.ephemeral.length, 1, '恰好一次临时预测');
      assert.strictEqual(calls.ephemeral[0].task_id, w.baseTask.id, '预测的任务号是基准任务');
      assert.strictEqual(calls.predict, 0);
      assert.strictEqual(predRows(), before, '先验不写 ml_prediction_results');
      const row = db.prepare('SELECT ml_prior_status AS s FROM scaleup_deduction_tasks WHERE task_id=?').get(taskId);
      assert.strictEqual(row.s, 'available');
      assert.ok(!out.bodies[0].includes('64.3125') && !out.bodies[0].includes('233.4375'), '先验原值不出境');
      assert.ok(/predicted_value/.test(out.bodies[0]), '出境块带变换后的先验');
      const recs = recsOf(taskId);
      assert.strictEqual(recs.length, 1);
      assert.ok(Math.abs(recs[0].suggested_range_min - 160) < 0.01 && Math.abs(recs[0].suggested_range_max - 240) < 0.01, '建议区间不受先验改写');
    });

    await test('B2 报告里先验证据有条目：目标级字段人名 + 预测均值 + 放宽区间；L2/L3 单独一格（不含字段编码）；无先验任务仍是披露句', () => {
      const rep = reportModule.getDeductionReport(A.priorTask);
      assert.strictEqual(rep.prior.status, 'available');
      assert.ok(rep.prior.entries.length >= 1);
      for (const e of rep.prior.entries) {
        assert.ok(e.field_name && !/^s42/.test(e.field_name), '用字段人名：' + e.field_name);
        assert.ok(e.ci_low <= e.mean && e.mean <= e.ci_high, '放宽区间包住均值');
      }
      const html = reportModule.buildDeductionReport(A.priorTask).html;
      assert.ok(html.includes('模型先验') && html.includes('预测均值'));
      assert.strictEqual(reportModule.getDeductionReport(A.taskId).prior.status, 'unavailable');
      // 项目级列表：新的在前，两个任务都在
      const list = reportModule.listDeductionReports(w.projectId);
      assert.ok(list.length >= 2 && list.some(r => r.task_id === A.priorTask) && list.some(r => r.task_id === A.taskId));
    });
  } finally {
    restoreAll();
    try { require(dist('main', 'outbound-preview-approval')).setOutboundPreviewWindowProvider(null); } catch (_) {}
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\nV6.8 S4-2c 放大推演端到端（无模型 / 有已上岗模型）：${passed} 通过，${failed} 失败`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
