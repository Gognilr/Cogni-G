'use strict';

/**
 * V6.8 S4-2b（R17 / R24 / S4 方案 §3.5、§6.1 ml-prior 行）：ML 只作放大推演的「可选先验证据」。
 *
 * 正向：
 *   ① 起始级工艺有已上岗模型 → 只预测**起始级基准工况**（predictEphemeral，任务号 = 基准任务），先验里的区间按
 *      ci_width = base_width × (1 + k·ln(放大倍数)) 放宽并带外推标记；落在出境块 ml_prior 的独立槽位，数值走目标级字段的线性映射；
 *   ② 研发 / 演示模式：用已加载的模型，但出境块与落库都标「研发/演示模型参考，未经本厂回测」，且不出现「已上岗 / 已验证」字样；
 *   ③ 每次外发前按**此刻**的上岗情况重算，不沿用旧结果。
 * 仍须挡住：
 *   ④ 没有已上岗模型 → 不调 ML（零调用），披露「本次无本厂历史数据支撑」；
 *   ⑤ 先验**不写** ml_prediction_results、不覆盖基准任务自己的基线预测；
 *   ⑥ 不拿大模型建议值喂模型复算（R4 / D4 保持关闭）：先验的工况点就是基准任务自己的数值，recommendation-verifier 零调用；
 *   ⑦ ML 离线 / 失败 / 先验 OOD → 先验缺省（failed / ood），分析**不被阻断**——线上全链照样发出；
 *   ⑧ 先验槽位独立：不碰 A1 主链的 ML 状态与第一道规则（刷新函数的返回值不参与 mlEvidenceStatus）。
 * 变异反例见 docs/V6.8/取证/运行产物/S4-2b-*；test:v68-d4-recommendation-reactivation 必须仍绿。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { buildWorld, dist, root } = require('./helpers/s4-deduction-world');

let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const decimalForms = v => [...new Set([String(v), v.toFixed(1), v.toFixed(2), v.toFixed(3), v.toFixed(4)])].filter(t => t.includes('.'));

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s4-prior-'));
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  const restoreAll = () => originals.splice(0).reverse().forEach(([object, key, value]) => { try { object[key] = value; } catch (_) {} });
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's4-prior.db'));
    require(dist('services', 'seed-data')).initializeSeedData();
    const w = buildWorld();
    const { db } = w;
    const ml = require(dist('services', 'ml-bridge-service')).mlBridgeService;
    const runtime = require(dist('services', 'runtime-mode-service'));
    const eligibility = require(dist('services', 'ml-model-eligibility'));
    const verifierModule = require(dist('services', 'recommendation-verifier'));
    const prior = require(dist('services', 'scaleup-deduction-outbound'));
    const { processRepository } = require(dist('repositories', 'process-repository'));
    const { mechanismCorrelationService } = require(dist('services', 'mechanism-correlation-service'));
    const { desensitizationPipeline } = require(dist('services', 'desensitization-pipeline'));
    const { taskContextBuilder } = require(dist('services', 'task-context-builder'));

    // 机理校核：关联式名称里带起始级字段名（出境时必须被替换）；ratio 判据，偏差上限 50%
    mechanismCorrelationService.save({
      name: 'ZQ起始釜温收率守恒关联', process_code: w.FROM, criterion_type: 'ratio', deviation_pct: 50, severity: 'soft',
      expr: { t: 'bin', op: '/', l: { t: 'field', code: 's42f_prod' }, r: { t: 'field', code: 's42f_temp' } },
    });
    const taskId = w.create().task_id;
    const baseId = w.baseTask.id;
    const ratio = Number(db.prepare('SELECT scale_ratio FROM scaleup_deduction_tasks WHERE task_id=?').get(taskId).scale_ratio);
    const amplify = 1 + 0.5 * Math.log(ratio);
    const storedPrior = () => {
      const row = db.prepare('SELECT ml_prior_status AS s, ml_prior_json AS j FROM scaleup_deduction_tasks WHERE task_id=?').get(taskId);
      return { status: row.s, json: row.j ? JSON.parse(row.j) : null };
    };
    const predRows = () => db.prepare('SELECT COUNT(*) AS n FROM ml_prediction_results').get().n;
    const ctxBlock = () => taskContextBuilder.build(processRepository.getTaskDetail(taskId)).scaleup_context.ml_prior;
    const PRED = [
      { field_code: 's42f_prod', predicted_value: 64.3125, q10: 55.0625, q90: 72.0625 },
      { field_code: 's42f_temp', predicted_value: 233.4375, q10: 225.1875, q90: 241.5625 },
    ];
    const mlOut = (extra = {}) => ({
      prediction_json: JSON.stringify({ predictions: PRED, ...extra }), shap_json: '[]', anomaly_flags_json: null,
      model_version: 'prior-test', confidence_score: 0.9, ood_status: 'in_dist', ...extra,
    });
    const calls = { predict: 0, ephemeral: [], loaded: 0, verifier: 0 };
    const stubMl = ({ loaded = true, ephemeral = async () => mlOut() } = {}) => {
      replace(ml, 'predict', async () => { calls.predict++; throw new Error('先验不得调用 predict（会落库）'); });
      replace(ml, 'isModelLoadedForProcess', async pc => { calls.loaded++; return typeof loaded === 'function' ? loaded(pc) : loaded; });
      replace(ml, 'predictEphemeral', async ctx => { calls.ephemeral.push(ctx); return ephemeral(ctx); });
    };
    replace(verifierModule.recommendationVerifier, 'verifyRecommendations', async () => { calls.verifier++; throw new Error('D4: verifier must stay disabled'); });
    const reset = () => { calls.predict = 0; calls.ephemeral = []; calls.loaded = 0; calls.verifier = 0; };
    const production = (on, eligible) => {
      restoreAll();
      replace(verifierModule.recommendationVerifier, 'verifyRecommendations', async () => { calls.verifier++; throw new Error('D4: verifier must stay disabled'); });
      replace(runtime, 'isProductionMode', () => on);
      if (eligible !== undefined) {
        replace(eligibility, 'resolveActiveQualifiedModel', () => eligible
          ? { eligible: true, model: { id: 7, process_code: w.FROM, status: 'active' } }
          : { eligible: false, reasonCode: 'ML_NO_QUALIFIED_MODEL' });
      }
    };

    // ═══ ④ 没有已上岗模型 ═════════════════════════════════════════════════════════════════
    await test('④ 生产模式、起始级没有已上岗模型 → 不调 ML（零调用），先验 unavailable，披露「本次无本厂历史数据支撑」，原因码只进 L3', async () => {
      production(true, false); stubMl(); reset();
      const before = predRows();
      const result = await prior.refreshScaleupMlPrior(taskId);
      assert.strictEqual(result.status, 'unavailable');
      assert.strictEqual(result.reason_code, 'ML_NO_QUALIFIED_MODEL');
      assert.strictEqual(calls.ephemeral.length, 0, '没有已上岗模型绝不能调 ML');
      assert.strictEqual(calls.predict, 0);
      assert.strictEqual(calls.loaded, 0, '生产模式按上岗资格判，不去探侧车');
      assert.strictEqual(predRows(), before);
      const stored = storedPrior();
      assert.strictEqual(stored.status, 'unavailable');
      assert.strictEqual(stored.json.disclosure, prior.ML_PRIOR_DISCLOSURE_NONE);
      const block = ctxBlock();
      assert.strictEqual(block.status, 'unavailable');
      assert.ok(block.note.includes('本次无本厂历史数据支撑'), '出境块（以及 L1/L2 披露）带这句话');
      assert.ok(!block.note.includes('ML_NO_QUALIFIED_MODEL'), '原因码不进 L1/L2 文案');
      assert.ok(!block.entries && !block.mechanism_verdicts);
    });

    await test('④ 研发模式、侧车没有加载起始级工艺的模型 → 同样不调预测', async () => {
      production(false); stubMl({ loaded: false }); reset();
      const result = await prior.refreshScaleupMlPrior(taskId);
      assert.strictEqual(result.status, 'unavailable');
      assert.strictEqual(result.reason_code, 'ML_DEVELOPMENT_MODEL_NOT_LOADED');
      assert.strictEqual(calls.ephemeral.length, 0);
      assert.strictEqual(calls.loaded, 1);
    });

    // ═══ ① 有已上岗模型 ═══════════════════════════════════════════════════════════════════
    await test('① 生产模式、起始级有已上岗模型 → 只预测起始级基准工况：任务号 = 基准任务、工况点不覆盖任何字段；区间按放大倍数放宽并带外推标记', async () => {
      production(true, true); stubMl(); reset();
      const result = await prior.refreshScaleupMlPrior(taskId);
      assert.strictEqual(result.status, 'available');
      assert.strictEqual(result.development_reference, false);
      assert.strictEqual(calls.ephemeral.length, 1, '恰好预测一次');
      assert.strictEqual(calls.ephemeral[0].task_id, baseId, '预测的任务号是基准任务，不是放大推演任务');
      assert.strictEqual(calls.predict, 0, '不得走会落库的 predict');
      // 上下文是基准任务自己的数值（起始级字段码），没有被任何工况点覆盖
      const sent = JSON.stringify(calls.ephemeral[0].context_json);
      assert.ok(sent.includes('s42f_temp') && sent.includes('181.375'), '送给本地 ML 的是基准任务的原始包');
      assert.ok(!sent.includes('s42t_temp'), '不含目标级字段');
      const widen = (mean, q10, q90) => {
        const width = Math.abs(q90 - q10) * amplify;
        return [Math.round((mean - width / 2) * 10000) / 10000, Math.round((mean + width / 2) * 10000) / 10000];
      };
      const p = storedPrior().json.predictions;
      for (const row of PRED) {
        const [lo, hi] = widen(row.predicted_value, row.q10, row.q90);
        assert.strictEqual(p[row.field_code].mean, row.predicted_value);
        assert.strictEqual(p[row.field_code].ci_low, lo, `${row.field_code} 区间下端按放大倍数放宽`);
        assert.strictEqual(p[row.field_code].ci_high, hi);
        assert.ok(p[row.field_code].ci_high - p[row.field_code].ci_low > (row.q90 - row.q10), '放宽后比原区间宽');
      }
      assert.strictEqual(storedPrior().json.extrapolated, true, `放大倍数 ${ratio} 超过可信外推上限，带外推标记`);
      assert.strictEqual(storedPrior().status, 'available');
      // 独立槽位：目标级字段的条目 + 机理校核结论（只有名称与是否通过）
      const block = ctxBlock();
      assert.strictEqual(block.status, 'available');
      assert.strictEqual(block.extrapolated, true);
      assert.deepStrictEqual(block.entries.map(e => e.field_code), ['s42t_prod', 's42t_temp']);
      assert.strictEqual(block.entries[0].predicted_value, 64.3125, '脱敏前仍是起始规模坐标下的原值，由 processScaleupContext 变换');
      assert.deepStrictEqual(block.mechanism_verdicts, [{ name: 'ZQ起始釜温收率守恒关联', passed: true }]);
      assert.ok(!block.development_reference);
    });

    await test('⑤⑥ 先验不写 ml_prediction_results、不覆盖基准任务自己的基线预测、不碰放大任务的预测；recommendation-verifier 零调用（D4）', async () => {
      db.prepare("INSERT INTO ml_prediction_results (task_id, prediction_json, shap_json, model_version) VALUES (?, ?, ?, ?)")
        .run(baseId, '{"baseline":true}', '[]', 'baseline-v1');
      const snapshot = () => JSON.stringify(db.prepare('SELECT * FROM ml_prediction_results ORDER BY id').all());
      const before = snapshot();
      production(true, true); stubMl(); reset();
      let saved = 0;
      replace(processRepository, 'saveMLPrediction', () => { saved++; });
      await prior.refreshScaleupMlPrior(taskId);
      await prior.refreshScaleupMlPrior(taskId);
      assert.strictEqual(snapshot(), before, 'ml_prediction_results 一行都不能变（含基准任务的基线预测）');
      assert.strictEqual(saved, 0, '不得调 saveMLPrediction');
      assert.strictEqual(calls.verifier, 0, '不得用任何建议值复算');
      const stripComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      const src = stripComments(fs.readFileSync(path.join(root, 'src/services/scaleup-deduction-outbound.ts'), 'utf8'));
      assert.doesNotMatch(src, /recommendation-verifier|recommendationVerifier|verifyRecommendations|saveMLPrediction|ml_prediction_results/, '先验模块里不应出现复算 / 落库调用');
      assert.doesNotMatch(src, /mlBridgeService\.predict\(/);
      const svc = fs.readFileSync(path.join(root, 'src/services/scaleup-service.ts'), 'utf8');
      const body = stripComments(svc.slice(svc.indexOf('async predictAtOperatingPoint('), svc.indexOf('mechanismVerdicts(')));
      assert.ok(body.includes('mlBridgeService.predictEphemeral(') && !/mlBridgeService\.predict\(|saveMLPrediction/.test(body), 'predictAtOperatingPoint 只走临时预测');
    });

    // ═══ ② 研发模式 ═══════════════════════════════════════════════════════════════════════
    await test('② 研发模式用已加载的模型：先验标「研发/演示模型参考，未经本厂回测」，不出现「已上岗 / 已验证」字样；生产模式不带这句', async () => {
      production(false); stubMl({ loaded: pc => pc === w.FROM }); reset();
      const result = await prior.refreshScaleupMlPrior(taskId);
      assert.strictEqual(result.status, 'available');
      assert.strictEqual(result.development_reference, true);
      assert.strictEqual(calls.ephemeral.length, 1);
      const block = ctxBlock();
      assert.strictEqual(block.development_reference, true);
      assert.ok(block.note.includes('研发/演示模型参考，未经本厂回测'), block.note);
      assert.ok(!/已上岗|已验证|已通过回测/.test(block.note), '研发参考不得出现已上岗 / 已验证字样');
      production(true, true); stubMl(); reset();
      await prior.refreshScaleupMlPrior(taskId);
      assert.ok(!ctxBlock().note.includes('研发/演示'), '生产模式的先验不带研发标记');
    });

    // ═══ ③ 每次外发前按此刻情况重算 ═════════════════════════════════════════════════════════
    await test('③ 先验不沿用旧结果：模型被下线后再刷新 → 回到 unavailable，旧预测值不再残留', async () => {
      production(true, true); stubMl(); reset();
      await prior.refreshScaleupMlPrior(taskId);
      assert.strictEqual(storedPrior().status, 'available');
      production(true, false); stubMl(); reset();
      await prior.refreshScaleupMlPrior(taskId);
      const s = storedPrior();
      assert.strictEqual(s.status, 'unavailable');
      assert.strictEqual(s.json.predictions, null);
      assert.ok(!JSON.stringify(ctxBlock()).includes('64.3125'));
    });

    // ═══ ⑦ 离线 / 失败 / OOD：缺省，不阻断 ═════════════════════════════════════════════════
    await test('⑦ ML 失败 / 公式回退 / ML 服务不可达 → failed；先验 OOD → ood（置不可用）；刷新函数都不抛出', async () => {
      production(true, true); stubMl({ ephemeral: async () => { throw new Error('ML 服务不可用（健康检查失败）'); } }); reset();
      let r = await prior.refreshScaleupMlPrior(taskId);
      assert.strictEqual(r.status, 'failed');
      assert.strictEqual(r.reason_code, 'ML_PRIOR_FAILED');
      assert.strictEqual(r.predictions, null);
      stubMl({ ephemeral: async () => mlOut({ source: 'formula' }) }); reset();
      r = await prior.refreshScaleupMlPrior(taskId);
      assert.strictEqual(r.status, 'failed', '公式回退不是可信的先验');
      production(false); stubMl({ loaded: async () => { throw new Error('connect ECONNREFUSED'); } }); reset();
      r = await prior.refreshScaleupMlPrior(taskId);
      assert.strictEqual(r.status, 'failed');
      assert.strictEqual(r.reason_code, 'ML_PRIOR_OFFLINE');
      production(true, true); stubMl({ ephemeral: async () => mlOut({ ood_status: 'out_of_dist' }) }); reset();
      r = await prior.refreshScaleupMlPrior(taskId);
      assert.strictEqual(r.status, 'ood');
      assert.strictEqual(r.predictions, null, 'OOD 的先验不带预测值');
      const block = ctxBlock();
      assert.strictEqual(block.status, 'ood');
      assert.ok(!block.entries);
    });

    await test('⑦ 线上全链：先验 failed / ood / unavailable 时分析照样发出（HTTP 桩收到恰好一次请求），先验不改变 A1 的 ML 状态', async () => {
      const svc = require(dist('services', 'external-model-call-service')).externalModelCallService;
      const modelConfig = require(dist('services', 'model-config-service')).modelConfigService;
      const transport = require(dist('services', 'outbound', 'http-transport'));
      const outboundPreview = require(dist('main', 'outbound-preview-approval'));
      const llmGateway = require(dist('services', 'llm-gateway'));
      const cloud = modelConfig.saveProvider({
        id: 's42p-cloud', name: 'S42P Cloud', provider_type: 'cloud', vendor: 'custom',
        endpoint_url: 'https://example.invalid/v1/chat/completions', api_key: 'synthetic-test-key', model_name: 'stub', enabled: true, timeout_ms: 1000,
      });
      db.prepare('UPDATE analysis_tasks SET outbound_permission=1 WHERE id=?').run(taskId);
      const run = async (label, ephemeral, loaded = pc => pc === w.FROM) => {
        production(false); stubMl({ loaded, ephemeral }); reset();
        replace(llmGateway, 'buildStructuredPrompt', () => ({ graphMode: false, systemPrompt: '', userPrompt: '' }));
        svc.setConfig(modelConfig.buildProviderCallConfig(cloud));
        const bodies = [];
        replace(transport, 'executeHttpAttempt', async (_u, _h, body) => { bodies.push(body); return { ok: true, httpStatus: 200, responseText: '{}', thrownError: null, isTimeout: false, isRetryable: false }; });
        outboundPreview.setOutboundPreviewWindowProvider(() => ({
          isDestroyed: () => false, isMinimized: () => false, show: () => {}, focus: () => {},
          webContents: { isDestroyed: () => false, send: (channel, request) => {
            if (channel === 'model:outboundPreviewRequired') outboundPreview.resolveOutboundPreviewApproval(request.preview_id, request.task_id, request.can_send ? request.request_sha256 : null);
          } },
        }));
        let result;
        try { result = await svc.callExternalModel(taskId, 'S42P', { forceProviderId: 's42p-cloud', suppressFinalTransition: true }); }
        finally { outboundPreview.setOutboundPreviewWindowProvider(null); }
        assert.strictEqual(bodies.length, 1, `${label}：先验缺省也必须照常发出请求（${result && result.error_message}）`);
        assert.ok(calls.ephemeral.every(c => c.task_id === baseId), `${label}：预测只能针对基准任务`);
        assert.strictEqual(calls.predict, 0);
        return { body: bodies[0], result };
      };
      let out = await run('ML 失败', async () => { throw new Error('ML 服务不可用'); });
      assert.ok(/模型先验暂不可用/.test(out.body) && !/\\"entries\\"/.test(out.body.slice(out.body.lastIndexOf('ml_prior'))), '失败：出境块只有说明');
      out = await run('先验 OOD', async () => mlOut({ ood_status: 'out_of_dist' }));
      assert.ok(/超出模型适用域/.test(out.body));
      out = await run('无已加载模型', async () => mlOut(), () => false);
      assert.ok(out.body.includes('本次无本厂历史数据支撑'));
      // 先验可用：出境正文里是变换后的值与研发标记；原始预测值零出现；机理关联式名称里的起始级字段名被替换
      out = await run('先验可用（研发参考）', async () => mlOut());
      const body = out.body;
      assert.ok(body.includes('研发/演示模型参考，未经本厂回测'));
      assert.ok(/predicted_value/.test(body) && /ci_low/.test(body) && /ci_high/.test(body));
      for (const v of [64.3125, 233.4375, 55.0625, 72.0625, 225.1875, 241.5625]) for (const f of decimalForms(v)) assert.ok(!body.includes(f), `先验原值「${f}」不得出现在正文；命中上下文：${body.slice(Math.max(0,body.indexOf(f)-45),body.indexOf(f)+f.length+45)}`);
      assert.ok(!body.includes('ZQ起始釜温'), '关联式名称里的起始级字段名必须被替换');
      assert.ok(/mechanism_verdicts/.test(body));
      assert.deepStrictEqual(require(dist('services', 'outbound', 'outbound-identity-projection')).scanOutboundIdentityLeaks(taskId, body), []);
      assert.deepStrictEqual(require(dist('services', 'outbound', 'outbound-policy-coverage')).inspectOutboundPolicyCoverage(taskId, body), []);
    });

    await test('⑧ 先验槽位独立：外发主链里刷新函数的返回值不参与 A1 的 mlEvidenceStatus / 第一道规则；放大任务的 A1 仍按目标级工艺判资格', () => {
      const src = fs.readFileSync(path.join(root, 'src/services/external-model-call-service.ts'), 'utf8');
      const at = src.indexOf('await refreshScaleupMlPrior(taskId)');
      assert.ok(at > 0, '外发主链里要有一次先验刷新');
      const line = src.slice(src.lastIndexOf('\n', at), src.indexOf('\n', at));
      assert.ok(!/mlEvidenceStatus|mlPrediction|firstRule/.test(line), '返回值不赋给任何 A1 变量：' + line.trim());
      assert.ok(/const _taskProcCode = \(typeof task\.process_code/.test(src) && src.indexOf('resolveActiveQualifiedModel(_taskProcCode)') > 0, 'A1 仍按任务（目标级）工艺判资格');
      const cdp = fs.readFileSync(path.join(root, 'src/services/cdp-export-service.ts'), 'utf8');
      assert.ok(cdp.includes('await refreshScaleupMlPrior(taskId)'), '离线导出与直连同口径刷新先验');
    });

    void desensitizationPipeline;
  } finally {
    restoreAll();
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\nV6.8 S4-2b 放大推演 ML 先验证据：${passed} 通过，${failed} 失败`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
