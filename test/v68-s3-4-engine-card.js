'use strict';

/**
 * V6.8 S3-4（R18）· 驾驶舱「本厂数据引擎」只读卡；模型治理撤出导航；单机档隐藏业务职责授权。
 *
 * 夹具说明：状态源走**真实**隔离库（ml_engine_state / ml_engine_runs / ml_model_registry 由真实仓储与最小 SQL 写入，
 * 注册表行绕过训练收据外键——本门只守「状态 → 卡片」，训练收据的真实性由 S3-2 数据引擎门守），
 * 卡片渲染走真实的 page-dashboard.js（vm 夹具），设置页走真实的 page-settings.js。
 *
 *   ① 状态源五态判定：未开始 / 训练中 / 影子期 / 已上岗 / 退回（另：积累中 / 未通过）；在跑一条 RUNNING 即「训练中」；
 *      有在岗模型即「已上岗」，另有候选在影子期要单独标出
 *   ② 卡片文案与状态源一致：进度、样本与批次数、在岗版本、上一轮结果、原因都按状态源的值出，不另算
 *   ③ 卡片无按钮、无内部码：不露原因码 / 窗口号 / 字段编码；未知原因码不回显、改说「已记入审计日志」；引擎自己写的 reason_text 不上卡片
 *   ④ 状态源只读：只有一条 mlEngine:status 通道、带工艺范围校验；preload 只暴露读
 *   ⑤ 模型治理导航不可达：侧栏没有入口；站内其余跳转（训练提示条、驾驶舱能力详情）不再指向它（S5-1：指标条与风险行已随首页收拢撤出）
 *   ⑥ 后端仍可用：IPC / preload / 服务 / 页面容器与渲染入口原样保留（只撤导航，不删后端）
 *   ⑦ 驾驶舱集成：_loadDashboard 真的把引擎卡渲染进首屏
 *   ⑧ 单机档隐藏业务职责授权（用户列表按钮 + 生产范围弹层里的指引），受控档仍显示；档位读不到按受控档（显示）
 *   ⑨ 档位通道：只读、走 fail-closed 的 securityProfileForAuthorization
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const dist = (...p) => path.join(root, 'dist', ...p);
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
let failed = 0; let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const plain = (v) => JSON.parse(JSON.stringify(v));

/** 卡片里绝不能出现的内部标识：大写下划线编码、窗口号 / 任务号 #123、字段 / 工艺编码常见形态。 */
const INTERNAL_ID = /[A-Z]{2,}_[A-Z0-9_]{2,}|#\d+|process_code|field_code|window_id|\bfcc_[a-z_]+\b/;

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s3-4-'));
  try {
    app.setPath('userData', dir);
    const database = require(dist('main', 'database'));
    database.initDatabase(path.join(dir, 'engine-card.db'));
    const db = database.getDatabase();
    db.pragma('foreign_keys = OFF');   // 注册表夹具行不挂训练收据（见文件头）
    const { mlEngineRunRepository: repo } = require(dist('repositories', 'ml-engine-run-repository'));
    const { mlEngineStatusService: status } = require(dist('services', 'ml-engine-status-service'));

    // ── 渲染层夹具：真实 page-dashboard.js ────────────────────────────────────
    const dashBody = { innerHTML: '' };
    const dashApi = { graph: { listProcesses: async () => ({ ok: true, data: [] }) }, ml: { engineStatus: async () => ({ ok: false }) } };
    const dash = loadRenderer(['src/renderer/pages/page-dashboard.js'], {
      switchPage: () => {},
      document: { getElementById: (id) => (id === 'dashBody' ? dashBody : null) },
      window: { api: dashApi },
    });
    const model = (st) => plain(dash.window.dashEngineCardModel(plain(st)));
    const cardHtml = (entries) => dash.context._engineCard(plain(entries));
    const text = (m) => [m.headline, ...m.lines].join(' | ');

    // ── 状态源夹具 ───────────────────────────────────────────────────────────
    let seq = 0;
    const enabledOpts = { engineEnabled: true, securityProfile: 'single_user' };
    const insertModel = (pc, st, { activatedAt = null, version = null } = {}) => {
      seq += 1;
      db.prepare(`INSERT INTO ml_model_registry (model_version, process_code, training_run_evidence_id, training_run_id, dataset_sha256, evidence_sha256,
        training_metrics_json, validation_json, artifact_paths_json, status, created_by_name, activated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(version || `v-${pc}-${seq}`, pc, 100000 + seq, `run-${pc}-${seq}`, 'a'.repeat(64), `${seq}`.padStart(64, 'e'),
        '{}', '{}', '{}', st, '系统·数据引擎', activatedAt);
    };
    const finishedRun = (pc, status_, { code = null, text_ = null } = {}) => {
      const id = repo.startRun({ process_code: pc, trigger_source: 'gate', stage: 'COLD_START' });
      repo.finishRun(id, { status: status_, stage: 'DONE', reason_code: code, reason_text: text_ });
      return id;
    };

    // ① 状态源五态 ───────────────────────────────────────────────────────────
    await test('① 未开始：无状态行、无运行、无在岗模型；环境不跑引擎时同样是未开始但带 engine_enabled=false', () => {
      const s = plain(status.getStatus('gate_none', enabledOpts));
      assert.strictEqual(s.phase, 'NOT_STARTED');
      assert.strictEqual(s.running, false); assert.strictEqual(s.active_model, null); assert.strictEqual(s.progress, null); assert.strictEqual(s.last_run, null);
      assert.strictEqual(s.engine_enabled, true);
      assert.strictEqual(plain(status.getStatus('gate_none', { engineEnabled: false, securityProfile: 'single_user' })).engine_enabled, false);
    });

    await test('① 积累中：状态行 ACCUMULATING 12/30 → phase ACCUMULATING，进度原样带出；上一轮结果取最近一条已结束运行', () => {
      const pc = 'gate_acc';
      const runId = finishedRun(pc, 'SUCCEEDED', { code: 'ACCUMULATING', text_: '数据积累中：已有 12 条' });
      repo.upsertState({ process_code: pc, state: 'ACCUMULATING', progress_current: 12, progress_required: 30, reason_text: '数据积累中：已有 12 条', last_run_id: runId });
      const s = plain(status.getStatus(pc, enabledOpts));
      assert.strictEqual(s.phase, 'ACCUMULATING');
      assert.deepStrictEqual(s.progress, { current: 12, required: 30 });
      assert.strictEqual(s.last_run.status, 'SUCCEEDED');
      assert.strictEqual(s.reason_code, 'ACCUMULATING');
    });

    await test('① 训练中：该工艺有一条 RUNNING 运行 → phase TRAINING（压过状态行），结束后回到状态行的阶段', () => {
      const pc = 'gate_run';
      repo.upsertState({ process_code: pc, state: 'ACCUMULATING', progress_current: 5, progress_required: 30 });
      const id = repo.startRun({ process_code: pc, trigger_source: 'gate', stage: 'TRAIN' });
      let s = plain(status.getStatus(pc, enabledOpts));
      assert.strictEqual(s.phase, 'TRAINING'); assert.strictEqual(s.running, true);
      repo.finishRun(id, { status: 'SUCCEEDED', stage: 'DONE', reason_code: 'ACCUMULATING' });
      s = plain(status.getStatus(pc, enabledOpts));
      assert.strictEqual(s.phase, 'ACCUMULATING'); assert.strictEqual(s.running, false);
    });

    await test('① 影子期：状态行 SHADOW 4/10 且尚无在岗模型 → phase SHADOW', () => {
      const pc = 'gate_shadow';
      const runId = finishedRun(pc, 'SUCCEEDED', { code: 'SHADOW_ACCUMULATING' });
      repo.upsertState({ process_code: pc, state: 'SHADOW', progress_current: 4, progress_required: 10, reason_text: '影子期观测不足', last_run_id: runId });
      insertModel(pc, 'candidate');
      const s = plain(status.getStatus(pc, enabledOpts));
      assert.strictEqual(s.phase, 'SHADOW'); assert.deepStrictEqual(s.progress, { current: 4, required: 10 });
      assert.strictEqual(s.active_model, null); assert.strictEqual(s.candidate_in_shadow, false, '没有在岗模型时不标「新版本在影子期」');
    });

    await test('① 已上岗：注册表有 active 模型 → phase QUALIFIED 并带版本与生效时间；另有候选在影子期要标出', () => {
      const pc = 'gate_active';
      const runId = finishedRun(pc, 'SUCCEEDED', { code: 'ACTIVATED' });
      repo.upsertState({ process_code: pc, state: 'QUALIFIED', last_run_id: runId });
      insertModel(pc, 'active', { activatedAt: '2026-10-05T08:30:00.000Z', version: 'fcc-20261005-a1' });
      let s = plain(status.getStatus(pc, enabledOpts));
      assert.strictEqual(s.phase, 'QUALIFIED');
      assert.deepStrictEqual(s.active_model, { model_version: 'fcc-20261005-a1', activated_at: '2026-10-05T08:30:00.000Z' });
      assert.strictEqual(s.candidate_in_shadow, false);
      insertModel(pc, 'candidate');
      s = plain(status.getStatus(pc, enabledOpts));
      assert.strictEqual(s.phase, 'QUALIFIED'); assert.strictEqual(s.candidate_in_shadow, true);
    });

    await test('① 退回：状态行 RETIRED 且已无在岗模型 → phase RETIRED；状态行写着 QUALIFIED 但在岗模型已不在 → 不虚报已上岗', () => {
      const pc = 'gate_retired';
      const runId = finishedRun(pc, 'SUCCEEDED', { code: 'COVERAGE_BELOW_THRESHOLD', text_: '区间覆盖率 60% 低于门槛' });
      repo.upsertState({ process_code: pc, state: 'RETIRED', reason_text: '区间覆盖率 60% 低于门槛', last_run_id: runId });
      assert.strictEqual(plain(status.getStatus(pc, enabledOpts)).phase, 'RETIRED');
      const stale = 'gate_stale_qualified';
      repo.upsertState({ process_code: stale, state: 'QUALIFIED' });
      assert.strictEqual(plain(status.getStatus(stale, enabledOpts)).phase, 'NOT_STARTED', '没有在岗模型就不能显示「已上岗」');
    });

    await test('① 未通过：状态行 FAILED → phase FAILED，原因码取自最近运行', () => {
      const pc = 'gate_failed';
      const runId = (() => { const id = repo.startRun({ process_code: pc, trigger_source: 'gate', stage: 'PREREGISTER' }); repo.finishRun(id, { status: 'FAILED', stage: 'PREREGISTER', reason_code: 'ML_ENGINE_NO_REPEATABILITY', reason_text: '未提供化验方法重复性（还差：fcc_ron、fcc_sulfur）' }); return id; })();
      repo.upsertState({ process_code: pc, state: 'FAILED', reason_text: '未提供化验方法重复性（还差：fcc_ron、fcc_sulfur）', last_run_id: runId });
      const s = plain(status.getStatus(pc, enabledOpts));
      assert.strictEqual(s.phase, 'FAILED'); assert.strictEqual(s.reason_code, 'ML_ENGINE_NO_REPEATABILITY'); assert.strictEqual(s.last_run.status, 'FAILED');
    });

    await test('① 状态源不外带引擎自己的原文（reason_text 带窗口号 / 字段编码，属审计口径）', () => {
      const s = plain(status.getStatus('gate_failed', enabledOpts));
      assert.ok(!('reason_text' in s) && !JSON.stringify(s).includes('fcc_ron'), '状态源 DTO 不得带 reason_text');
    });

    // ② 卡片文案与状态源一致 ─────────────────────────────────────────────────
    await test('06-H Q140：七态关停、未知和受控档不许承诺自动运行；保留账上数值', () => {
      for (const phase of ['NOT_STARTED','ACCUMULATING','FAILED','RETIRED','TRAINING','SHADOW','QUALIFIED']) {
        for (const flags of [
          { security_profile: 'single_user', engine_enabled: false },
          { security_profile: 'single_user' },
          { security_profile: 'controlled', engine_enabled: true },
          { engine_enabled: true },
        ]) {
          const data = { ...flags, phase, candidate_in_shadow: true, reason_code: 'ENGINE_UNEXPECTED_ERROR',
            paired_label_record_count: 0, progress: { current: 0, required: 30 }, last_run: { status: 'INTERRUPTED' } };
          const m = model(data);
          const html = cardHtml([{ process_code: 'pc', process_name: '甲', data }]);
          const label = flags.security_profile !== 'single_user' ? '受控档不自动训练'
            : flags.engine_enabled === false ? '数据引擎不会自动运行' : '数据引擎运行状态未确认';
          assert.ok(html.includes(label) && text(m).includes(label), html);
          assert.ok(!/会自动开始|会自动重新训练|会自动重试|会自动重来|自动替换|自动训练、验证并上岗|正在引用本厂模型|引擎正在整理|正在用真实任务/.test(html), html);
          assert.ok(html.includes('已配对标签记录 0 条'), html);
          if (phase === 'ACCUMULATING' || phase === 'SHADOW') assert.ok(html.includes('0 / 30'), html);
        }
      }
      console.log('PASS Q140 DASHBOARD DISCLOSURE');
    });

    await test('② 未开始：引擎会跑 → 「导入数据后自动开始」；环境不跑引擎 → 另一句，两句不同', () => {
      const on = model(status.getStatus('gate_none', enabledOpts));
      const off = model(status.getStatus('gate_none', { engineEnabled: false, securityProfile: 'single_user' }));
      assert.strictEqual(on.headline, '未开始');
      assert.ok(on.lines.some(l => /导入历史数据和化验结果后，引擎会自动开始/.test(l)), text(on));
      assert.ok(off.lines.some(l => /数据引擎不会自动运行/.test(l)), text(off));
      assert.notStrictEqual(text(on), text(off));
    });

    await test('② 积累中：进度「已有 12 / 30 条」「已配对样本 N 条」来自状态源', () => {
      const s = plain(status.getStatus('gate_acc', enabledOpts));
      const m = model({ ...s, paired_sample_count: 12, paired_batch_count: 3 });
      assert.strictEqual(m.headline, '积累数据中');
      assert.ok(m.lines.some(l => l.includes('已有 12 / 30 条可配对样本')), text(m));
      assert.ok(m.lines.some(l => l.includes('生产合格训练样本 12 条')), text(m));
      assert.ok(m.lines.some(l => l.includes('已确认生产批次 0 个')), '没有生产批次时不得把夹具中覆盖批次数冒充总数');
      assert.ok(m.lines.some(l => /^上一轮：正常完成/.test(l)), text(m));
      const other = model({ ...s, progress: { current: 29, required: 30 } });
      assert.ok(other.lines.some(l => l.includes('已有 29 / 30 条')), '数字必须跟状态源走，不是写死');
    });

    await test('② 训练中：只说在训练、无需操作；不叠加「上一轮」', () => {
      repo.startRun({ process_code: 'gate_running', trigger_source: 'gate', stage: 'TRAIN' });   // 保持 RUNNING，七态卡片扫描里也用它
      const m = model(status.getStatus('gate_running', enabledOpts));
      assert.strictEqual(m.headline, '训练中');
      assert.ok(m.lines.some(l => /正在整理本厂样本并训练/.test(l)), text(m));
      assert.ok(!m.lines.some(l => /^上一轮/.test(l)), text(m));
    });

    await test('② 影子期：「已验证 4 / 10 条」＋还差什么（比对观测不够）', () => {
      const m = model(status.getStatus('gate_shadow', enabledOpts));
      assert.strictEqual(m.headline, '影子期验证中');
      assert.ok(m.lines.some(l => l.includes('已验证 4 / 10 条')), text(m));
      assert.ok(m.lines.some(l => l.includes('还差：真实任务的比对观测还不够')), text(m));
      assert.ok(m.lines.some(l => /不影响正式分析/.test(l)), text(m));
    });

    await test('② 已上岗：说明在用哪个版本、几号起生效；有新候选在影子期要说；已上岗不再写「已配对样本」', () => {
      const s = plain(status.getStatus('gate_active', enabledOpts));
      const m = model({ ...s, paired_sample_count: 99, paired_batch_count: 9 });
      assert.strictEqual(m.headline, '已上岗'); assert.strictEqual(m.tagClass, 'tag-success');
      assert.ok(m.lines.some(l => l.includes('fcc-20261005-a1') && l.includes('2026-10-05 08:30 起生效')), text(m));
      assert.ok(m.lines.some(l => /新版本模型正在影子期验证/.test(l)), text(m));
      assert.ok(!m.lines.some(l => /已配对样本/.test(l)), text(m));
      const noCandidate = model({ ...s, candidate_in_shadow: false });
      assert.ok(!noCandidate.lines.some(l => /新版本模型/.test(l)), text(noCandidate));
    });

    await test('② 退回：说明已自动退回、分析回到「本次无本厂历史数据支撑」、会自动重训，原因译成人话', () => {
      const m = model(status.getStatus('gate_retired', enabledOpts));
      assert.strictEqual(m.headline, '已退回'); assert.strictEqual(m.tagClass, 'tag-danger');
      assert.ok(m.lines.some(l => /已自动退回/.test(l) && /本次无本厂历史数据支撑/.test(l) && /自动重新训练/.test(l)), text(m));
      assert.ok(m.lines.some(l => l.includes('原因：预测区间的实际覆盖率低于门槛')), text(m));
    });

    await test('② 未通过：说明没有上岗＋原因译成人话（化验室没给重复性）', () => {
      const m = model(status.getStatus('gate_failed', enabledOpts));
      assert.strictEqual(m.headline, '上一轮未通过'); assert.strictEqual(m.tagClass, 'tag-danger');
      assert.ok(m.lines.some(l => l.includes('原因：化验室还没给出该工艺目标指标的重复性')), text(m));
      assert.ok(m.lines.some(l => /^上一轮：未完成/.test(l)), text(m));
    });

    // ③ 无按钮、无内部码 ─────────────────────────────────────────────────────
    const ALL = ['gate_none', 'gate_acc', 'gate_running', 'gate_shadow', 'gate_active', 'gate_retired', 'gate_failed'];
    await test('③ 七种状态的卡片：无按钮 / 无 data-act / 无输入控件，不露任何内部标识', () => {
      const entries = ALL.map(pc => ({ process_code: pc, process_name: '催化裂化装置', data: plain(status.getStatus(pc, enabledOpts)) }));
      const html = cardHtml(entries);
      assert.ok(html.includes('id="dashEngineCard"'));
      assert.ok(!/<button|<input|<a\s|data-act=|onclick|href=/i.test(html), '引擎卡不提供写入动作');
      assert.strictEqual((html.match(/<select/g)||[]).length,1,'多工艺只有一个只读展示选择器');
      assert.match(html,/data-on-change="dash\.selectEngineProcess"/);
      const visible = html.replace(/<[^>]+>/g, ' ');
      assert.ok(!INTERNAL_ID.test(visible), `卡片露出了内部标识：${(visible.match(INTERNAL_ID) || [])[0]}`);
      assert.ok(html.includes('催化裂化装置'), '工艺用中文名，不用编码');
    });

    await test('③ 未知原因码不回显（只说「已记入审计日志」）；引擎原文里的窗口号 / 字段编码不上卡片', () => {
      const s = plain(status.getStatus('gate_failed', enabledOpts));
      const m = model({ ...s, reason_code: 'ML_ENGINE_SOMETHING_NEW', reason_text: '稳态窗 #4412 歧义：fcc_ron 缺失' });
      assert.ok(m.lines.some(l => l.includes('原因已记入审计日志')), text(m));
      assert.ok(!INTERNAL_ID.test(text(m)) && !/4412|fcc_ron/.test(text(m)), text(m));
      const html = cardHtml([{ process_code: 'x', process_name: '<img src=x onerror=alert(1)>', data: s }]);
      assert.ok(!html.includes('<img') && html.includes('&lt;img'), '工艺名进 HTML 前必须转义');
    });

    await test('③ 原因码映射表覆盖编排器写得出的全部失败 / 退回原因（新增原因码而卡片不会说人话 → 红）', () => {
      const src = read('src', 'services', 'ml-engine-orchestrator.ts');
      const emitted = new Set([...src.matchAll(/(?:StageFailure\([^,]+,\s*|(?<![A-Za-z_])code\s*=\s*|(?<![A-Za-z_])code:\s*)'([A-Z][A-Z0-9_]+)'/g)].map(m => m[1]));
      const plainOnes = new Set(['ACCUMULATING', 'SHADOW_STARTED', 'ACTIVATED', 'ENGINE_DISABLED', 'ML_ENGINE_RUN_BUSY', 'ML_ENGINE_AUTO_RETIRED_ALERT', 'ML_MODEL_VERSIONS_PRUNED']);
      assert.ok(emitted.size >= 12, `没扫到编排器的原因码：${[...emitted]}`);
      const unmapped = [];
      for (const code of emitted) {
        if (plainOnes.has(code)) continue;
        const m = model({ phase: 'FAILED', reason_code: code, engine_enabled: true });
        if (!m.lines.some(l => l.startsWith('原因：') && !l.includes('审计'))) unmapped.push(code);
      }
      assert.deepStrictEqual(unmapped, [], `这些原因码卡片没有人话：${unmapped.join('、')}`);
    });

    // ④ 状态源只读 ───────────────────────────────────────────────────────────
    await test('④ 只有一条 mlEngine:status 通道（读），带登录与工艺范围校验；preload 只暴露 engineStatus', () => {
      const ipcDir = path.join(root, 'src', 'main', 'ipc');
      const channels = [];
      for (const f of fs.readdirSync(ipcDir).filter(n => n.endsWith('.ts'))) {
        for (const m of fs.readFileSync(path.join(ipcDir, f), 'utf8').matchAll(/ipcMain\.handle\('(mlEngine:[A-Za-z]+)'/g)) channels.push(m[1]);
      }
      assert.deepStrictEqual(channels, ['mlEngine:status'], `mlEngine:* 通道只能有一条读通道，实际 ${channels}`);
      const src = read('src', 'main', 'ipc', 'ml-readiness.ts');
      const handler = src.slice(src.indexOf("ipcMain.handle('mlEngine:status'"));
      assert.ok(/ctx\.requireAuth\(\)/.test(handler) && /assertProcessScope\(/.test(handler), '必须校验登录与工艺范围');
      assert.ok(/securityProfile: securityProfileForAuthorization\(\)/.test(handler), '状态通道必须带 fail-closed 的安全档位');
      assert.ok(/mlEngineStatusService\.getStatus\(/.test(handler) && !/trigger|nudge|runOnce|retire|activate|train/i.test(handler.replace(/mlEngineStatusService/g, '')), '状态通道不得触发任何写动作');
      const preload = read('src', 'main', 'preload.ts');
      assert.deepStrictEqual([...preload.matchAll(/ipcRenderer\.invoke\('(mlEngine:[A-Za-z]+)'/g)].map(m => m[1]), ['mlEngine:status']);
      const svc = read('src', 'services', 'ml-engine-status-service.ts');
      assert.ok(!/\b(INSERT|UPDATE|DELETE)\b/i.test(svc.replace(/\/\*[\s\S]*?\*\//g, '')), '状态服务不得写库');
    });

    // ⑤ 模型治理导航不可达 ───────────────────────────────────────────────────
    await test('⑤ index.html：模型治理 nav-item 保留，挂 data-profile-gate="controlled" 且默认隐藏（不再是无条件入口）', () => {
      const html = read('src', 'renderer', 'index.html');
      const m = html.match(/<div class="nav-item"[^>]*data-page="page-ml-monitor"[^>]*>/);
      assert.ok(m, '受控档要用的模型治理 nav-item 必须保留');
      assert.ok(/data-profile-gate="controlled"/.test(m[0]) && /style="display:none"/.test(m[0]), m[0]);
      assert.ok(/id="page-ml-monitor"/.test(html), '页面容器暂留');
    });

    // 真实 app.js 的角色 / 档位显隐代码（切片）+ 档位拉取（_refreshLicenseStatus）在 vm 里跑
    const appSrc = read('src', 'renderer', 'app.js').replace(/\r\n/g, '\n');
    const sliceFrom = (startMarker, endMarker) => {
      const i = appSrc.indexOf(startMarker); const j = appSrc.indexOf(endMarker, i);
      assert.ok(i > 0 && j > i, '切片锚点缺失：' + startMarker);
      return appSrc.slice(i, j + endMarker.length);
    };
    const navCode = sliceFrom('var OPERATOR_VISIBLE_PAGES = [', 'window.applyRoleVisibility = applyRoleVisibility;')
      + '\n' + sliceFrom('async function _refreshLicenseStatus() {', '\n}\n');
    const navRun = async ({ role = 'admin', profileResponse }) => {
      const mk = (page, gate) => {
        const attrs = { 'data-page': page, ...(gate ? { 'data-profile-gate': gate } : {}) };
        return { hidden: false, style: { display: '' }, getAttribute: (k) => (k in attrs ? attrs[k] : null), setAttribute: () => {} };
      };
      const items = [mk('page-dashboard'), mk('page-audit-center'), mk('page-ml-monitor', 'controlled')];
      const sec = { style: { display: '' }, querySelectorAll: () => items };
      const doc = { querySelectorAll: (sel) => (sel === '.nav-item' ? items : sel === '.nav-section' ? [sec] : []), getElementById: () => null };
      const win = { api: {
        license: { getStatus: async () => null },
        settingsControl: { getSecurityProfile: typeof profileResponse === 'function' ? profileResponse : async () => profileResponse },
      } };
      const vm = require('vm');
      const ctx = vm.createContext({ window: win, document: doc, currentUserInfo: { role }, applyModuleVisibility() {}, applyFeatureVisibility() {}, currentPage: null, PAGE_FEATURE_KEYS: {}, switchPage() {} });
      vm.runInContext(navCode, ctx);
      await vm.runInContext('_refreshLicenseStatus()', ctx);
      return { visible: !items[2].hidden && items[2].style.display !== 'none', dashVisible: !items[0].hidden, profile: win.__securityProfile };
    };
    await test('⑤ 单机档：侧栏没有模型治理入口（其余入口照常）', async () => {
      const r = await navRun({ profileResponse: { ok: true, data: { profile: 'single_user' } } });
      assert.strictEqual(r.visible, false); assert.strictEqual(r.dashVisible, true); assert.strictEqual(r.profile, 'single_user');
    });
    await test('⑤ 受控档：侧栏有模型治理入口且可达（管理员可见、nav-item 未隐藏）；操作员仍被角色闸挡住', async () => {
      const r = await navRun({ profileResponse: { ok: true, data: { profile: 'controlled' } } });
      assert.strictEqual(r.visible, true); assert.strictEqual(r.profile, 'controlled');
      const op = await navRun({ role: 'operator', profileResponse: { ok: true, data: { profile: 'controlled' } } });
      assert.strictEqual(op.visible, false, '档位放行不能越过角色闸');
    });
    await test('⑤ 档位读不到（抛错 / ok:false / 空数据 / 未知值 / null）→ 按受控档显示（fail-closed）', async () => {
      for (const resp of [async () => { throw new Error('boom'); }, { ok: false }, { ok: true, data: {} }, { ok: true, data: { profile: 'weird' } }, null]) {
        const r = await navRun({ profileResponse: resp });
        assert.strictEqual(r.visible, true, '读不到档位必须显示入口：' + (typeof resp === 'function' ? 'throw' : JSON.stringify(resp)));
        assert.strictEqual(r.profile, null);
      }
    });

    await test('⑤ 站内其余跳转不再指向模型治理：渲染层只剩 app.js 的标题 / 渲染分发三处，其余文件零引用', () => {
      const rendererDir = path.join(root, 'src', 'renderer');
      const stripComments = (src, isHtml) => (isHtml
        ? src.replace(/<!--[\s\S]*?-->/g, '')
        : src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1'));
      const hits = [];
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) { if (e.name === 'locales' || e.name === 'assets' || e.name === 'ml-monitor') continue; walk(p); continue; }
          if (!/\.(js|html)$/.test(e.name) || e.name === 'page-ml-monitor.js') continue;
          const rel = path.relative(rendererDir, p).replace(/\\/g, '/');
          stripComments(fs.readFileSync(p, 'utf8'), e.name.endsWith('.html')).split(/\r?\n/)
            .forEach((l) => { if (/page-ml-monitor/.test(l)) hits.push(rel + ':' + l.trim()); });
        }
      };
      walk(rendererDir);
      // 允许项逐条列出：页面容器与脚本标签、app.js 的标题 / 副标题 / 渲染分发、驾驶舱能力详情里「不向它发跳转」的守卫本身
      const allowed = [
        (h) => h === 'index.html:<div id="page-ml-monitor" class="page">',
        (h) => h === 'index.html:<script src="pages/page-ml-monitor.js"></script>',
        (h) => /^index\.html:<div class="nav-item" data-page="page-ml-monitor" data-profile-gate="controlled" role="link" tabindex="0" style="display:none">$/.test(h),
        (h) => h === "app.js:switchPage('page-ml-monitor');",
        (h) => h === "pages/page-dashboard.js:'dash.openModelGovernance': function () { switchPage('page-ml-monitor'); },",
        (h) => /^app\.js:'page-ml-monitor':\s+'[^']*',?$/.test(h),
        (h) => h === "app.js:case 'page-ml-monitor': renderMLMonitor(); break;",
        (h) => /^pages\/page-dashboard\.js:: \(!productionReady && .*!== 'page-ml-monitor' \|\| window\.__securityProfile !== 'single_user'\)\s*$/.test(h),
      ];
      const others = hits.filter(h => !allowed.some(ok => ok(h)));
      assert.deepStrictEqual(others, [], `这些位置仍可跳到模型治理：\n  ${others.join('\n  ')}`);
      assert.strictEqual(hits.filter(h => h.startsWith('app.js:')).length, 4, 'app.js 应只剩 pageTitles / pageSubtitles / 渲染分发 / 受控档训练提示条跳转四处');
    });

    await test('⑤ 驾驶舱：AI 引擎健康度指标条与风险行已随 S5-1 收拢撤出（更不会指向模型治理）；能力详情不向模型治理发跳转按钮', () => {
      const api = { ml: {}, graph: {} };
      const d = loadRenderer(['src/renderer/pages/page-dashboard.js'], { switchPage: () => {}, window: { api, __securityProfile: 'single_user' } });
      assert.strictEqual(typeof d.context._kpiStrip, 'undefined', 'S5-1：指标条（含 AI 引擎健康度）已撤出');
      assert.strictEqual(typeof d.context._riskCard, 'undefined', 'S5-1：风险行（含新颖度告警）已并入待办块，旧函数不留');
      const cap = d.context._capabilityCard({ mlAvailable: true, items: [{
        key: 'model_qualification', label: '模型资格', current: 1, threshold: 10, runnable: false, production_ready: false,
        quality_blockers: [], next_actions: [{ page: 'page-ml-monitor', label: '补齐证据' }], gotoPage: 'page-ml-monitor',
      }] });
      assert.ok(!/page-ml-monitor/.test(cap) && !/补齐证据/.test(cap), '能力详情不得向模型治理发跳转按钮');
      const elsewhere = d.context._capabilityCard({ mlAvailable: true, items: [{
        key: 'x', label: '别处', current: 1, threshold: 10, runnable: false, production_ready: false,
        quality_blockers: [], next_actions: [{ page: 'page-process-graph', label: '补齐证据' }], gotoPage: 'page-process-graph',
      }] });
      assert.ok(/page-process-graph/.test(elsewhere), '指向别的页面的按钮不受影响（反向：守卫不能一刀切）');
      const dc = loadRenderer(['src/renderer/pages/page-dashboard.js'], { switchPage: () => {}, window: { api, __securityProfile: 'controlled' } });
      const capC = dc.context._capabilityCard({ mlAvailable: true, items: [{ key: 'model_qualification', label: '模型资格', current: 1, threshold: 10, runnable: false, production_ready: false, quality_blockers: [], next_actions: [{ page: 'page-ml-monitor', label: '补齐证据' }], gotoPage: 'page-ml-monitor' }] });
      assert.ok(/补齐证据/.test(capC) && /page-ml-monitor/.test(capC), '受控档有入口，能力详情的跳转按钮照给');
    });

    await test('③ 受控档引擎卡：说明「不自动训练、人工治理」＋有且只有一个「打开模型治理」按钮；单机档卡零按钮；档位缺省按受控档', () => {
      const ctrl = plain(status.getStatus('gate_none', { engineEnabled: false, securityProfile: 'controlled' }));
      assert.strictEqual(ctrl.security_profile, 'controlled');
      const m = model(ctrl);
      assert.ok(m.lines.some(l => l.includes('受控档不自动训练，模型由管理员在「模型治理」里人工治理')), text(m));
      assert.ok(!m.lines.some(l => /数据引擎不会自动运行/.test(l)), text(m));
      const html = cardHtml([{ process_code: 'a', process_name: '甲', data: ctrl }, { process_code: 'b', process_name: '乙', data: plain(status.getStatus('gate_active', { engineEnabled: false, securityProfile: 'controlled' })) }]);
      assert.strictEqual((html.match(/<button/g) || []).length, 1, '受控档整张卡只有一个按钮');
      assert.ok(/<button[^>]*data-act="dash\.openModelGovernance"/.test(html) && html.includes('打开模型治理'));
      assert.ok(!/<input|<a\s|href=/i.test(html));
      assert.strictEqual((html.match(/<select/g)||[]).length,1,'受控档多工艺同样仅允许展示选择');
      const activeCtrl = model(plain(status.getStatus('gate_active', { engineEnabled: false, securityProfile: 'controlled' })));
      assert.ok(activeCtrl.lines.some(l => /受控档不自动训练/.test(l)), '受控档已上岗的卡也要说明人工治理');
      const single = cardHtml([{ process_code: 'a', process_name: '甲', data: plain(status.getStatus('gate_none', enabledOpts)) }]);
      assert.ok(!/<button|data-act/.test(single), '单机档卡无按钮');
      assert.strictEqual(plain(status.getStatus('gate_none', { engineEnabled: false })).security_profile, 'controlled', '未传档位按受控档');
      assert.strictEqual(model({ phase: 'NOT_STARTED' }).controlled, true, '卡片拿不到档位字段时按受控档');
      const act = dash.actions['dash.openModelGovernance'];
      assert.strictEqual(typeof act, 'function', '按钮的委托动作必须注册');
    });

    // ⑥ 后端仍可用 ───────────────────────────────────────────────────────────
    await test('⑥ 只撤导航不删后端：模型治理的 IPC / preload / 服务 / 渲染入口全部还在，且服务可调用', () => {
      const ipc = ['mlReadiness:get', 'mlReadiness:coldStartStatus'];
      const ipcAll = fs.readdirSync(path.join(root, 'src', 'main', 'ipc')).filter(n => n.endsWith('.ts')).map(n => read('src', 'main', 'ipc', n)).join('\n');
      for (const ch of [...ipc, 'ml:trainFromArchived', 'modelRegistry:list']) assert.ok(ipcAll.includes(`'${ch}'`), `IPC ${ch} 被删了`);
      const preload = read('src', 'main', 'preload.ts');
      for (const m of ['readinessGet', 'productionColdStartStatus', 'trainFromArchived', 'modelRegistry:']) assert.ok(preload.includes(m), `preload 缺 ${m}`);
      const monitor = read('src', 'renderer', 'pages', 'page-ml-monitor.js');
      assert.ok(/function renderMLMonitor/.test(monitor), '模型治理页渲染入口暂留');
      assert.ok(/case 'page-ml-monitor': renderMLMonitor\(\)/.test(read('src', 'renderer', 'app.js')), '渲染分发暂留');
      const { modelRegistryService } = require(dist('services', 'model-registry-service'));
      const { mlReadinessService } = require(dist('services', 'ml-readiness-service'));
      assert.ok(Array.isArray(modelRegistryService.list('gate_active')), '模型登记服务仍可用');
      assert.strictEqual(mlReadinessService.getProductionColdStartStatus('gate_active').state !== undefined, true, '冷启动状态服务仍可用');
    });

    // ⑦ 驾驶舱集成 ───────────────────────────────────────────────────────────
    await test('⑦ 驾驶舱首屏：_loadDashboard 把引擎卡渲染进网格（工艺中文名＋状态）；读不到状态则整张卡不出现', async () => {
      const calls = [];
      const body = { innerHTML: '' };
      const api = new Proxy({
        graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: 'gate_active', process_name: '催化裂化' }] }) },
        ml: { engineStatus: async (pc) => { calls.push(pc); return { ok: true, data: plain(status.getStatus(pc, enabledOpts)) }; } },
        dashboard: { sceneSummary: async () => ({ ok: false }) },
      }, { get: (t, k) => (k in t ? t[k] : new Proxy({}, { get: () => async () => ({ ok: false }) })) });
      const d = loadRenderer(['src/renderer/pages/page-dashboard.js'], {
        switchPage: () => {}, isOperatorRole: () => true,
        document: { getElementById: (id) => (id === 'dashBody' ? body : null), querySelector: () => null, querySelectorAll: () => [] },
        window: { api },
      });
      await d.context._loadDashboard();
      assert.deepStrictEqual(calls, ['gate_active'], '每个工艺读一次状态源');
      assert.ok(body.innerHTML.includes('id="dashEngineCard"') && body.innerHTML.includes('催化裂化') && body.innerHTML.includes('已上岗'), body.innerHTML.slice(0, 300));
      // 版面（S5-1 升级）：S3-4 当时为避免多一个并列子项把引擎卡挤进 1fr 行，把它和图谱一行合装进 #dashTopLines 止血；
      // 现在网格不再有按子项数写死的行模板，引擎卡就是并列的一块，须带块身份标记、且不得再套 dashTopLines。
      assert.ok(/class="gw-card dash-block dash-block--engine" id="dashEngineCard" data-dash-block="engine"/.test(body.innerHTML), '引擎卡应是带块身份标记的并列块');
      assert.ok(!body.innerHTML.includes('dashTopLines'), '止血用的 dashTopLines 容器应已撤掉');
      const emptyBody = { innerHTML: '' };
      const api2 = new Proxy({ graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: 'p', process_name: 'P' }] }) }, ml: { engineStatus: async () => ({ ok: false }) } },
        { get: (t, k) => (k in t ? t[k] : new Proxy({}, { get: () => async () => ({ ok: false }) })) });
      const d2 = loadRenderer(['src/renderer/pages/page-dashboard.js'], {
        switchPage: () => {}, isOperatorRole: () => true,
        document: { getElementById: (id) => (id === 'dashBody' ? emptyBody : null), querySelector: () => null, querySelectorAll: () => [] },
        window: { api: api2 },
      });
      await d2.context._loadDashboard();
      assert.ok(emptyBody.innerHTML.includes('dashEngineCard') && emptyBody.innerHTML.includes('暂无法读取'), '读不到状态仍显示工艺和未知状态');
      assert.ok(!emptyBody.innerHTML.includes('生产合格训练样本 0 条'), '未知状态不伪装成零');
    });

    // ⑧ 单机档隐藏职责授权 ───────────────────────────────────────────────────
    const users = [{ id: 1, display_name: '张工', username: 'zhang', role: 'admin', is_active: 1, last_login_at: '' },
      { id: 2, display_name: '李操作', username: 'li', role: 'operator', is_active: 1, last_login_at: '' }];
    const mountSettings = async (profileResponse) => {
      const tab = { innerHTML: '' };
      const api = {
        auth: { listUsers: async () => ({ ok: true, data: users }) },
        settingsControl: { getSecurityProfile: typeof profileResponse === 'function' ? profileResponse : async () => profileResponse },
        accessScope: { listForUser: async () => ({ ok: true, data: [] }), listDictionary: async () => ({ ok: true, data: { plants: [], units: [], processes: [] } }) },
      };
      const s = loadRenderer(['src/renderer/pages/page-settings.js'], {
        window: { api }, currentUserInfo: { id: 1 },
        document: { getElementById: () => null, addEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [] },
        gwField: (o) => `<div>${o.label}${o.control}</div>`, gwSelect: () => '<select></select>',
      });
      await s.context.renderUserManagementTab(tab);
      const scopeBody = await s.context._renderScopeModalBody(2, '李操作');
      return { html: tab.innerHTML, scopeBody };
    };
    await test('⑧ 单机档：用户列表没有「业务职责授权」按钮、生产范围弹层里没有指向它的指引；其余按钮不受影响', async () => {
      const { html, scopeBody } = await mountSettings({ ok: true, data: { profile: 'single_user' } });
      assert.ok(!html.includes('settings.manageDuties') && !html.includes('业务职责授权'), '单机档不得出现职责授权入口');
      assert.ok(!scopeBody.includes('业务职责授权'), '范围弹层里的职责指引也要隐藏');
      assert.ok(html.includes('修改密码') && html.includes('生产范围授权'), '其余按钮照常');
    });
    await test('⑧ 受控档：每一行仍有「业务职责授权」入口，范围弹层里的指引仍在', async () => {
      const { html, scopeBody } = await mountSettings({ ok: true, data: { profile: 'controlled' } });
      assert.strictEqual((html.match(/settings\.manageDuties/g) || []).length, 2, '管理员与操作员两行都要有入口');
      assert.ok(scopeBody.includes('业务职责授权'));
    });
    await test('⑧ 档位读不到 / 通道报错 / 返回异常 → 按受控档显示（fail-closed，与服务端职责授权同口径）', async () => {
      for (const resp of [async () => { throw new Error('boom'); }, { ok: false, errorMsg: 'x' }, { ok: true, data: {} }, null]) {
        const { html } = await mountSettings(resp);
        assert.ok(html.includes('settings.manageDuties'), `读不到档位时必须显示入口：${typeof resp === 'function' ? 'throw' : JSON.stringify(resp)}`);
      }
    });

    // ⑨ 档位通道 ─────────────────────────────────────────────────────────────
    await test('⑨ settingsControl:getSecurityProfile：只读、要求登录、用 fail-closed 的 securityProfileForAuthorization；preload 暴露', () => {
      const src = read('src', 'main', 'ipc', 'settings-control.ts');
      const handler = src.slice(src.indexOf("'settingsControl:getSecurityProfile'"), src.indexOf("'settingsControl:getPreference'"));
      assert.ok(/ctx\.requireAuth\(\)/.test(handler) && /securityProfileForAuthorization\(\)/.test(handler), handler);
      assert.ok(!/currentSecurityProfile\(/.test(handler), '不得用「读不到按单机」的 currentSecurityProfile');
      assert.ok(!/setting|\.set\(|INSERT|UPDATE/i.test(handler.replace(/settingsControl/g, '')), '只读通道不得写设置');
      assert.ok(/getSecurityProfile: \(\) => ipcRenderer\.invoke\('settingsControl:getSecurityProfile'\)/.test(read('src', 'main', 'preload.ts')));
    });

    console.log(`v68-s3-4-engine-card: ${total - failed} 通过，${failed} 失败`);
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
