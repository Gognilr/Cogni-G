'use strict';

/**
 * V6.8 S4-2b（R24 / S4 方案 §3.1、§6.1 outbound-two-process 行）：放大推演的出境只认目标级一个工艺。
 *
 * 出境词汇表只有目标级；起始级的字段码 / 名、基准任务名、起始级工艺码、项目名、结构名称、位号别名**永远不出境**，
 * 全部进本地标识清单兜底（自由文本里混进去会被替换、最终泄漏扫描认得）；`scaleup_context` 块只出比值与仿射变换后的值。
 *
 * 正向：
 *   ① 本地标识清单带出起始级全部标识（种类 scaleup_source，优先级最低、与目标级撞名归目标级），普通任务清单一字不变；
 *   ② 任务摘要 / 专家备注 / 关联式名称里混进起始级字段名、基准任务名、项目名、起始级工艺码、位号别名 → 被替换，扫描零命中；
 *   ③ 出境块 scaleup_context：只含白名单键；放大倍数只出比值；没有 basis_key、没有绝对放大依据；
 *   ④ 先验数值经目标级字段的线性映射变换（与 task_field_mappings 里的 a·x+b+ε 逐值相等），区间两端有序；
 *   ⑤ 线上全链（callExternalModel → 预览 → HTTP 桩）：真正发出去的正文里起始级标识零出现、基准值与放大依据原值零出现、
 *      C2 预览无覆盖缺口（可发送），scaleup_context 在正文里。
 * 仍须挡住：
 *   ⑥ 未映射的起始级字段（值与字段码）不出境；
 *   ⑦ 取不到干净线性映射的先验条目整条剔除，绝不回退原值；污染的出境块（basis_key / 绝对放大依据 / 起始级字段码）被白名单重建丢掉；
 *   ⑧ 最终扫描：正文里恢复任一起始级标识 → 阻断并指出；基准任务原始数值 / 绝对放大依据混进正文 → 策略覆盖检查出问题项；
 *   ⑨ 放大任务的 envelope 把 scaleup_context 当受保护键（不会在预算裁剪里被丢）。
 * 变异反例见 docs/V6.8/取证/运行产物/S4-2b-*。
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
// Match complete numeric tokens. A random affine result such as -27.4912 is
// not the source value 7.4; substring matching made this gate nondeterministic.
const hasNumericToken = (text, form) => new RegExp('(?<![0-9.])' + form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![0-9.])').test(text);
assert.ok(hasNumericToken('"value":7.4,','7.4'),'S4_RAW_NUMERIC_TOKEN_DETECTED');
assert.ok(hasNumericToken('"value":88.2125}','88.2125'),'S4_FULL_RAW_NUMERIC_TOKEN_DETECTED');
assert.ok(!hasNumericToken('"value":-27.4912,','7.4'),'S4_AFFINE_VALUE_SUBSTRING_IS_NOT_RAW_TOKEN');
assert.ok(!hasNumericToken('"value":188.254,','88.2'),'S4_LARGER_AFFINE_VALUE_IS_NOT_RAW_TOKEN');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s4-2p-'));
  const originals = [];
  const replace = (object, key, value) => { originals.push([object, key, object[key]]); object[key] = value; };
  let database;
  try {
    app.setPath('userData', dir);
    database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 's4-2p.db'));
    require(dist('services', 'seed-data')).initializeSeedData();
    const w = buildWorld();
    const { db, ids } = w;
    const projection = require(dist('services', 'outbound', 'outbound-identity-projection'));
    const { taskContextBuilder } = require(dist('services', 'task-context-builder'));
    const { processRepository } = require(dist('repositories', 'process-repository'));
    const { desensitizationPipeline } = require(dist('services', 'desensitization-pipeline'));
    const coverage = require(dist('services', 'outbound', 'outbound-policy-coverage'));
    const envelope = require(dist('services', 'outbound', 'context-envelope'));
    const { taskRepository } = require(dist('repositories', 'task-repository'));

    const created = w.create();
    const taskId = created.task_id;
    const ratio = w.BASIS.to / w.BASIS.from;
    const buildContext = () => taskContextBuilder.build(processRepository.getTaskDetail(taskId));
    const setPrior = prior => db.prepare('UPDATE scaleup_deduction_tasks SET ml_prior_status=?, ml_prior_json=? WHERE task_id=?')
      .run(prior ? prior.status : null, prior ? JSON.stringify(prior) : null, taskId);
    const priorOf = (predictions, extra = {}) => ({
      schema: 'scaleup-ml-prior.v1', status: 'available', reason_code: null, development_reference: false,
      disclosure: '本次无本厂历史数据支撑', computed_at: new Date().toISOString(), ood_status: 'in_dist', extrapolated: true,
      predictions, mechanism: null, ...extra,
    });
    const mappings = () => projection.listOutboundIdentityMappings(taskId);

    // ═══ ① 本地标识清单 ═══════════════════════════════════════════════════════════════
    await test('① 本地标识清单带出起始级全部标识（种类 scaleup_source）；目标级标识与种类不变', () => {
      const byValue = new Map(mappings().map(m => [m.local_value.toLowerCase(), m]));
      for (const id of ids.all) {
        const hit = byValue.get(id.normalize('NFKC').toLowerCase());
        assert.ok(hit, `清单里缺起始级标识「${id}」`);
        assert.strictEqual(hit.kind, 'scaleup_source', `「${id}」应登记为 scaleup_source（实际 ${hit.kind}）`);
        assert.ok(/^SRCLEVEL_[0-9A-F]{20}$/.test(hit.outbound_value), `「${id}」的出境代号形态：${hit.outbound_value}`);
        assert.ok(hit.label.startsWith('起始级') || hit.label.includes('放大项目'), `标签应带起始级前缀：${hit.label}`);
      }
      const target = byValue.get('s42t_temp');
      assert.ok(target && target.kind === 'field_code', '目标级字段码仍是 field_code');
      // 起始级与目标级撞名的标识（两级图谱都用区域码 A1 / 工段码 S1）按既有优先级归目标级——不改变原有行为
      assert.strictEqual(byValue.get('a1').kind, 'area_code', '撞名的区域码归目标级');
      assert.strictEqual(byValue.get('s1').kind, 'stage_code', '撞名的工段码归目标级');
    });

    await test('① 普通任务的清单一字不变：基准任务自己的清单里没有 scaleup_source，也看不到放大项目名', () => {
      const own = projection.listOutboundIdentityMappings(w.baseTask.id);
      assert.strictEqual(own.filter(m => m.kind === 'scaleup_source').length, 0);
      assert.ok(!own.some(m => m.local_value === ids.projectName), '普通任务清单里不应出现放大项目名');
    });

    // ═══ ② 自由文本里的起始级标识 ═══════════════════════════════════════════════════════
    await test('② 任务摘要 / 专家备注 / 关联式名称里混进起始级标识 → 全部被替换，最终扫描零命中', () => {
      const poison = {
        target_summary: `参考 ${ids.baseTaskName} 的 ${ids.fromFieldNames[0]} 与 ${ids.fromFieldCodes[1]}（工艺 ${ids.fromProcess}）`,
        expert_note: `${ids.projectName} 里 ${ids.fromAlias} 偏高，见 ${ids.fromArea[1]} / ${ids.fromUnit[1]}`,
        mechanism_verdicts: [{ name: `${ids.fromFieldNames[2]} 守恒关联式（${ids.fromMaterial[1]}）`, passed: true }],
      };
      assert.ok(projection.scanOutboundIdentityLeaks(taskId, poison).length >= 8, '投影前扫描应命中这些起始级标识');
      const projected = projection.projectOutboundIdentityPayload(taskId, poison);
      const text = JSON.stringify(projected);
      for (const id of ids.all) assert.ok(!text.toLowerCase().includes(id.toLowerCase()), `投影后仍含起始级标识「${id}」`);
      assert.deepStrictEqual(projection.scanOutboundIdentityLeaks(taskId, projected), [], '投影后最终扫描零命中');
      assert.ok(text.includes('SRCLEVEL_') || text.includes('TASK_') || text.includes('F_'), '被替换成了代号');
    });

    // ═══ ③ 出境块 ═══════════════════════════════════════════════════════════════════════
    await test('③ scaleup_context（脱敏前）：只含约定键；放大倍数是比值；无 basis_key / 绝对放大依据 / 起始级标识', () => {
      const ctx = buildContext();
      const block = ctx.scaleup_context;
      assert.ok(block, '放大推演任务必须带 scaleup_context');
      assert.deepStrictEqual(Object.keys(block).sort(), ['basis_note', 'ml_prior', 'purpose', 'scale', 'similarity', 'unmapped_count'].sort());
      assert.ok(Math.abs(block.scale.scale_ratio - ratio) < 1e-4, `放大倍数是比值：${block.scale.scale_ratio} vs ${ratio}`);
      assert.strictEqual(block.unmapped_count, 1, '只有 s42f_lonely 没有对应关系');
      assert.ok(/不是目标装置当前读数/.test(block.basis_note) && /下限与上限/.test(block.purpose));
      const text = JSON.stringify(block);
      assert.ok(!/basis_key|volume_m3|throughput|reactor_volume/.test(text), '不得带 basis_key 或规模基准键名');
      for (const n of [w.BASIS.from, w.BASIS.to]) for (const f of decimalForms(n)) assert.ok(!text.includes(f), `绝对放大依据「${f}」不得出现`);
      for (const id of ids.all) assert.ok(!text.toLowerCase().includes(id.toLowerCase()), `出境块里不应有起始级标识「${id}」`);
      for (const entry of block.similarity) assert.deepStrictEqual(Object.keys(entry).sort(), ['conserved', 'dimension_key', 'judged', 'ratio']);
      assert.strictEqual(block.ml_prior.status, 'unavailable', '没有先验记录时按无本厂历史数据支撑');
      assert.ok(block.ml_prior.note.includes('本次无本厂历史数据支撑'));
    });

    await test('③ 脱敏后的 scaleup_context：同样只含白名单键，比值原样，污染键（basis_key / 绝对放大依据 / 起始级字段码）被白名单重建丢掉', () => {
      const ctx = buildContext();
      ctx.scaleup_context.scale.scale_basis = { volume_m3: w.BASIS.from };
      ctx.scaleup_context.scale.absolute_to = w.BASIS.to;
      ctx.scaleup_context.basis_key = 'volume_m3';
      ctx.scaleup_context.from_field_codes = ids.fromFieldCodes;
      ctx.scaleup_context.similarity = [{ dimension_key: 'volume', ratio: 37, conserved: false, judged: false, basis_key: 'volume_m3', from_value: w.BASIS.from, to_value: w.BASIS.to }];
      const out = desensitizationPipeline.desensitize(taskId, ctx).scaleup_context;
      assert.deepStrictEqual(Object.keys(out).sort(), ['basis_note', 'ml_prior', 'purpose', 'scale', 'similarity', 'unmapped_count'].sort(), '污染键必须被丢弃');
      assert.deepStrictEqual(Object.keys(out.scale).sort(), ['extrapolation_exceeded', 'extrapolation_limit_ratio', 'scale_ratio']);
      assert.deepStrictEqual(Object.keys(out.similarity[0]).sort(), ['conserved', 'dimension_key', 'judged', 'ratio']);
      const text = JSON.stringify(out);
      assert.ok(!/basis_key|volume_m3|from_value|to_value|scale_basis|absolute_to/.test(text));
      for (const id of ids.all) assert.ok(!text.toLowerCase().includes(id.toLowerCase()));
    });

    // ═══ ④ 先验数值 ═════════════════════════════════════════════════════════════════════
    await test('④ 先验数值按目标级字段的线性映射变换（逐值等于 a·x+b+ε），区间两端有序，原值零出现', () => {
      const raw = { s42f_prod: { mean: 64.3125, ci_low: 51.0625, ci_high: 77.5625 }, s42f_temp: { mean: 233.4375, ci_low: 201.0625, ci_high: 265.8125 } };
      setPrior(priorOf(raw, { extrapolated: true }));
      const ctx = buildContext();
      const entriesRaw = ctx.scaleup_context.ml_prior.entries;
      assert.deepStrictEqual(entriesRaw.map(e => e.field_code), ['s42t_prod', 's42t_temp'], '起始级目标字段经冻结映射换成目标级字段');
      const out = desensitizationPipeline.desensitize(taskId, ctx).scaleup_context.ml_prior;
      assert.strictEqual(out.status, 'available');
      assert.strictEqual(out.entries.length, 2);
      for (const [toCode, fromCode] of [['s42t_prod', 's42f_prod'], ['s42t_temp', 's42f_temp']]) {
        const entry = out.entries.find(e => e.field_code === toCode);
        const map = db.prepare("SELECT strategy_type, strategy_params_json FROM task_field_mappings WHERE task_id=? AND original_field_code=? AND strategy_type<>'FIELD_ALIAS' ORDER BY id DESC LIMIT 1").get(taskId, toCode);
        assert.ok(['P2_AFFINE', 'STAT_PERTURB'].includes(map.strategy_type), '本夹具里字段走仿射或（无目标值的产品层）统计扰动平移：' + map.strategy_type);
        const p = JSON.parse(map.strategy_params_json);
        const f = map.strategy_type === 'P2_AFFINE'
          ? (x => Math.round((p.a * x + p.b + (p.epsilon || 0)) * 1e6) / 1e6)
          : (x => Math.round((x + p.noise) * 1e6) / 1e6);
        assert.strictEqual(entry.predicted_value, f(raw[fromCode].mean), `${toCode} 点值应是仿射变换后的值`);
        assert.strictEqual(entry.ci_low, Math.min(f(raw[fromCode].ci_low), f(raw[fromCode].ci_high)));
        assert.strictEqual(entry.ci_high, Math.max(f(raw[fromCode].ci_low), f(raw[fromCode].ci_high)));
        assert.ok(entry.ci_low <= entry.predicted_value && entry.predicted_value <= entry.ci_high);
      }
      const text = JSON.stringify(out);
      for (const v of [64.3125, 51.0625, 77.5625, 233.4375, 201.0625, 265.8125]) for (const f of decimalForms(v)) assert.ok(!text.includes(f), `先验原值「${f}」不得出现在出境块`);
      assert.strictEqual(out.extrapolated, true);
    });

    // ═══ ⑥⑦ 仍须挡住 ═══════════════════════════════════════════════════════════════════
    await test('⑥ 未映射的起始级字段不出境：值行与出境块里都没有 s42f_lonely 的字段码、名称和值', () => {
      const ctx = buildContext();
      const text = JSON.stringify(ctx.layer2_raw_material) + JSON.stringify(ctx.layer3_process_dynamic) + JSON.stringify(ctx.layer4_intermediate) + JSON.stringify(ctx.layer5_product_quality) + JSON.stringify(ctx.scaleup_context);
      for (const needle of ['s42f_lonely', 'ZQ起始独有量', '7.4375']) assert.ok(!text.includes(needle), `未映射字段「${needle}」不得出现`);
      const rows = db.prepare('SELECT field_code FROM task_process_metric_values WHERE task_id=?').all(taskId).map(r => r.field_code);
      assert.deepStrictEqual(rows, ['s42t_temp']);
    });

    await test('⑦ 取不到干净线性映射的先验条目整条剔除（C 类屏蔽字段），绝不回退原值；其余条目照常', () => {
      setPrior(priorOf({ s42f_prod: { mean: 64.3125, ci_low: 51.0625, ci_high: 77.5625 }, s42f_temp: { mean: 233.4375, ci_low: 201.0625, ci_high: 265.8125 } }));
      db.prepare("UPDATE field_classification SET classification='C', restore_whitelist=0, external_send_allowed=0 WHERE field_code='s42t_prod'").run();
      try {
        const out = desensitizationPipeline.desensitize(taskId, buildContext()).scaleup_context.ml_prior;
        assert.deepStrictEqual(out.entries.map(e => e.field_code), ['s42t_temp'], 'C 类字段的先验条目必须整条剔除');
        assert.strictEqual(out.dropped_entry_count, 1);
        assert.ok(!JSON.stringify(out).includes('64.3125'));
      } finally {
        db.prepare("UPDATE field_classification SET classification='A', restore_whitelist=1, external_send_allowed=1 WHERE field_code='s42t_prod'").run();
      }
      // 全部取不到映射 → 先验整块换成「不可用」说明
      setPrior(priorOf({ s42f_prod: { mean: 64.3125, ci_low: 51.0625, ci_high: 77.5625 } }));
      db.prepare("UPDATE field_classification SET classification='C', restore_whitelist=0, external_send_allowed=0 WHERE field_code='s42t_prod'").run();
      try {
        const out = desensitizationPipeline.desensitize(taskId, buildContext()).scaleup_context.ml_prior;
        assert.strictEqual(out.status, 'unavailable');
        assert.ok(!out.entries && !JSON.stringify(out).includes('64.3125'));
      } finally {
        db.prepare("UPDATE field_classification SET classification='A', restore_whitelist=1, external_send_allowed=1 WHERE field_code='s42t_prod'").run();
      }
      setPrior(null);
    });

    await test('⑧ 最终扫描：正文里恢复任一起始级标识 → 阻断并指出；基准原始数值 / 绝对放大依据混进正文 → 策略覆盖检查出问题项', () => {
      for (const id of ids.all) {
        const body = JSON.stringify({ messages: [{ role: 'user', content: `这里混进了 ${id} 的字样` }] });
        const hits = projection.scanOutboundIdentityLeaks(taskId, body);
        assert.ok(hits.some(h => h.value.toLowerCase() === id.toLowerCase()), `最终扫描应命中「${id}」`);
        assert.throws(() => projection.assertNoOutboundIdentityLeaks(taskId, body, 'direct'),
          e => e instanceof projection.OutboundIdentityProjectionError && e.message.includes(id), `阻断信息应指出「${id}」`);
      }
      const issues = body => coverage.inspectOutboundPolicyCoverage(taskId, JSON.stringify({ body }));
      assert.deepStrictEqual(issues('干净正文，只有 36.5 与代号'), []);
      for (const v of [w.BASE_VALUES.s42f_lonely, w.BASE_VALUES.s42f_temp]) {
        const found = issues(`当前值 ${v}`);
        assert.ok(found.some(i => /原始数值/.test(i.reason)), `基准任务原值 ${v} 混进正文必须被抓到（含没进任务的未映射字段）`);
      }
      for (const n of [w.BASIS.from, w.BASIS.to]) {
        const found = issues(`容积 ${n}`);
        assert.ok(found.some(i => i.field_code === '(放大依据)'), `绝对放大依据 ${n} 混进正文必须被抓到`);
      }
    });

    await test('⑨ envelope：scaleup_context 是受保护键（预算裁剪的各级都保留）；C5 优先级高于一切低优先级块', () => {
      assert.ok(envelope.PROTECTED_KEYS.includes('scaleup_context'));
      const pkg = { task_summary: { a: 1 }, scaleup_context: { purpose: 'p' }, layer1_static: [{ field_code: 'x', is_external_send: 0 }], layer3_process_dynamic: [] };
      assert.deepStrictEqual(envelope.extractCoreOnlyDeep(pkg).scaleup_context, { purpose: 'p' });
      assert.deepStrictEqual(envelope.extractExternalOnlyDeep(pkg).payload.scaleup_context, { purpose: 'p' });
      const c5 = fs.readFileSync(path.join(root, 'src/services/outbound/c5-outbound-gate.ts'), 'utf8');
      assert.match(c5, /scaleup_context: 97/);
      assert.ok(!/LOW_PRIORITY_TOP_LEVEL_KEYS = \[[^\]]*scaleup_context/.test(c5), '预算裁剪的低优先级清单里不能有 scaleup_context');
    });

    // ═══ ⑤ 线上全链：真正发出去的正文 ════════════════════════════════════════════════════
    await test('⑤ 线上全链：callExternalModel → C2 预览（无覆盖缺口）→ HTTP 桩；发出的正文里起始级标识零出现、基准值与放大依据原值零出现', async () => {
      const svc = require(dist('services', 'external-model-call-service')).externalModelCallService;
      const modelConfig = require(dist('services', 'model-config-service')).modelConfigService;
      const ml = require(dist('services', 'ml-bridge-service')).mlBridgeService;
      const transport = require(dist('services', 'outbound', 'http-transport'));
      const outboundPreview = require(dist('main', 'outbound-preview-approval'));
      const llmGateway = require(dist('services', 'llm-gateway'));
      replace(ml, 'isModelLoadedForProcess', async () => false);
      replace(ml, 'predict', async () => { throw new Error('两工艺出境门不应调用 ML predict'); });
      replace(ml, 'predictEphemeral', async () => { throw new Error('没有已上岗模型时不应调用 ML'); });
      replace(llmGateway, 'buildStructuredPrompt', () => ({ graphMode: false, systemPrompt: '', userPrompt: '' }));
      const cloud = modelConfig.saveProvider({
        id: 's42-cloud', name: 'S42 Cloud', provider_type: 'cloud', vendor: 'custom',
        endpoint_url: 'https://example.invalid/v1/chat/completions', api_key: 'synthetic-test-key', model_name: 'stub', enabled: true, timeout_ms: 1000,
      });
      svc.setConfig(modelConfig.buildProviderCallConfig(cloud));
      db.prepare('UPDATE analysis_tasks SET outbound_permission=1 WHERE id=?').run(taskId);
      const previews = [];
      outboundPreview.setOutboundPreviewWindowProvider(() => ({
        isDestroyed: () => false, isMinimized: () => false, show: () => {}, focus: () => {},
        webContents: {
          isDestroyed: () => false,
          send: (channel, request) => {
            if (channel !== 'model:outboundPreviewRequired') return;
            previews.push(request);
            outboundPreview.resolveOutboundPreviewApproval(request.preview_id, request.task_id, request.can_send ? request.request_sha256 : null);
          },
        },
      }));
      const bodies = [];
      replace(transport, 'executeHttpAttempt', async (_url, _headers, body) => {
        bodies.push(body);
        return { ok: true, httpStatus: 200, responseText: '{}', thrownError: null, isTimeout: false, isRetryable: false };
      });
      try {
        await svc.callExternalModel(taskId, 'S42 操作员', { forceProviderId: 's42-cloud', suppressFinalTransition: true });
      } finally { outboundPreview.setOutboundPreviewWindowProvider(null); }
      assert.ok(previews.length >= 1, '云端请求必须先过 C2 预览');
      for (const p of previews) assert.deepStrictEqual(p.coverage_issues, [], '放大推演任务的出境无策略覆盖缺口：' + JSON.stringify(p.coverage_issues));
      assert.ok(previews.every(p => p.can_send === true), '预览应为可发送');
      assert.strictEqual(bodies.length, 1, '应恰好发出一次 HTTP 请求');
      const body = bodies[0];
      if (process.env.S4_DEBUG) { const at = body.lastIndexOf('scaleup_context'); console.log(body.slice(Math.max(0, at - 200), at + 1800)); }
      const lower = body.toLowerCase();
      for (const id of ids.all) assert.ok(!lower.includes(id.toLowerCase()), `发出的正文里不应有起始级标识「${id}」`);
      for (const v of Object.values(w.BASE_VALUES)) for (const f of decimalForms(v)) assert.ok(!hasNumericToken(body,f), `基准值原值「${f}」不得出现在正文`);
      for (const n of [w.BASIS.from, w.BASIS.to]) for (const f of decimalForms(n)) assert.ok(!hasNumericToken(body,f), `绝对放大依据「${f}」不得出现在正文`);
      assert.deepStrictEqual(projection.scanOutboundIdentityLeaks(taskId, body), []);
      assert.deepStrictEqual(coverage.inspectOutboundPolicyCoverage(taskId, body), []);
      assert.ok(body.includes('scaleup_context'), '出境块在正文里');
      assert.ok(body.includes('不是目标装置当前读数'), '「基准值不是目标装置当前读数」的说明在正文里');
      assert.ok(!/basis_key/.test(body));
      assert.ok(/F_[A-F0-9]{20}/.test(body), '目标级字段以代号出境');
    });

    await test('⑤ 离线包导出（CDP）与直连同源：导出文件里同样带 scaleup_context、起始级标识与原值零出现', async () => {
      const { cdpExportService } = require(dist('services', 'cdp-export-service'));
      require('./helpers/outbound-preview-fixture').installOutboundPreviewFixture(require(dist('main', 'outbound-preview-approval')));
      const file = path.join(dir, 'two-process.cdp');
      await cdpExportService.exportTaskToPath(taskId, file, {}, 'S42 操作员');
      const text = fs.readFileSync(file).toString('utf8');
      assert.ok(text.includes('scaleup_context') && text.includes('不是目标装置当前读数'), '离线包里有出境块');
      const lower = text.toLowerCase();
      for (const id of ids.all) assert.ok(!lower.includes(id.toLowerCase()), `离线包里不应有起始级标识「${id}」`);
      for (const v of Object.values(w.BASE_VALUES)) for (const f of decimalForms(v).filter(x => x.length >= 6)) assert.ok(!text.includes(f), `离线包里基准值原值「${f}」不得出现`);
      for (const n of [w.BASIS.from, w.BASIS.to]) for (const f of decimalForms(n).filter(x => x.length >= 6)) assert.ok(!text.includes(f), `离线包里绝对放大依据「${f}」不得出现`);
    });

    void taskRepository;
  } finally {
    originals.splice(0).reverse().forEach(([object, key, value]) => { try { object[key] = value; } catch (_) {} });
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\nV6.8 S4-2b 放大推演出境（两个工艺）：${passed} 通过，${failed} 失败`);
  app.exit(failed === 0 && passed > 0 ? 0 : 1);
}

app.whenReady().then(main).catch(error => { console.error(error); app.exit(1); });
