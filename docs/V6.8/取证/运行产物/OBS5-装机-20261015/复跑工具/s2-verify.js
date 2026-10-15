'use strict';
// OBS-5 装机态验证（独立用户目录，零真实网络）。用法：node s2-verify.js normal|sandbox
const L = require('./lib');
const fs = require('fs');
const MODE = process.argv[2] || 'normal';
const SANDBOX = MODE === 'sandbox';
const FAKE = 'obs5-fake-cloud', FAKE_B = 'obs5-fake-cloud-b';
const A = 2636, B = 2625; // A：锁定仅本地（沙箱轮不锁，锁来自沙箱）；B：对照
const out = { mode: MODE, checks: {}, page_errors: null };
const ok = (name, pass, detail) => { out.checks[name] = { pass: !!pass, ...detail }; console.log((pass ? 'PASS ' : 'FAIL ') + name + ' ' + JSON.stringify(detail).slice(0, 300)); };

(async () => {
  L.killApp();
  const { app, win, errors } = await L.launch();
  try {
    await L.login(win);
    // ── 夹具（只写本独立目录）──
    const setup = await L.main(app, `
      const db = dist('main','database').getDatabase();
      const cfg = dist('services','model-config-service').modelConfigService;
      for (const id of [arg.FAKE, arg.FAKE_B]) cfg.saveProvider({ id, name: '合成云端 ' + id, provider_type: 'cloud', vendor: 'custom',
        endpoint_url: 'https://example.invalid/v1/chat/completions', api_key: 'synthetic-test-key', model_name: 'stub', enabled: true, timeout_ms: 2000 });
      for (const p of cfg.listProviders()) if (p.provider_type === 'local' && p.enabled) cfg.saveProvider({ id: p.id, enabled: false });
      cfg.setDefaultProvider(arg.FAKE);
      db.prepare("UPDATE analysis_tasks SET outbound_permission=1, forced_routing_policy=? WHERE id=?").run(arg.SANDBOX ? null : 'local_only', arg.A);
      db.prepare("UPDATE analysis_tasks SET outbound_permission=1, forced_routing_policy=NULL WHERE id=?").run(arg.B);
      return { sandbox: dist('main','sandbox-mode').isSandboxActive(), userData: process.mainModule.require('electron').app.getPath('userData'),
        local_enabled: cfg.listProviders().filter(p => p.provider_type === 'local' && p.enabled).length,
        tasks: db.prepare("SELECT id, task_status, forced_routing_policy FROM analysis_tasks WHERE id IN (?, ?)").all(arg.A, arg.B) };`,
      { FAKE, FAKE_B, A, B, SANDBOX });
    out.setup = setup;
    const lic = fs.readFileSync('E:/GitHub/Cogni-G/scripts/.keys/license_flagship_1789934585464.json', 'utf8');
    out.license = await win.evaluate(async text => { const st = await window.api.license.getStatus(); const before = st && st.data;
      const has = before && Array.isArray(before.features) && before.features.includes('multi.model.dispatch');
      if (has) return { imported: false, already: true };
      const r = await window.api.license.import(text); return { imported: !!(r && r.ok), error: r && (r.errorMsg || r.errorCode) }; }, lic);
    console.log('LICENSE ' + JSON.stringify(out.license));
    ok('SETUP 沙箱状态与本轮一致', setup.sandbox === SANDBOX, { sandbox: setup.sandbox, userData: setup.userData });
    const counts = id => L.main(app, `const db = dist('main','database').getDatabase();
      return { calls: db.prepare('SELECT COUNT(*) n FROM external_call_audits WHERE task_id=?').get(arg).n,
        blocked: db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_target_id=? AND action_code='OUTBOUND_BLOCKED_LOCAL_ONLY'").get(arg).n,
        started: db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_target_id=? AND action_code='MODEL_CALL_STARTED'").get(arg).n,
        status: db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(arg).task_status };`, id);

    // ── U：发送方式界面 ──
    const chooser = async (taskId, name) => {
      await win.evaluate(id => window.chooseOutboundMethod(id), taskId);
      await win.waitForSelector('#globalModal input.provider-cb[value="' + FAKE + '"]', { timeout: 30000 });
      const r = await win.evaluate(fake => {
        const cb = document.querySelector('#globalModal input.provider-cb[value="' + fake + '"]');
        const row = cb.closest('label');
        return { disabled: cb.disabled, checked: cb.checked, rowText: row ? row.innerText : '', online: (document.getElementById('chkDoOnline') || {}).disabled };
      }, FAKE);
      await L.shot(win, MODE + '-' + name);
      await win.evaluate(() => window.closeModal && window.closeModal());
      return r;
    };
    const ua = await chooser(A, 'U1-锁定任务-发送方式');
    const reason = SANDBOX ? '沙箱模式仅限本地模型' : '本任务锁定为仅本地分析';
    ok('U1 锁定下云端模型不可选并写明原因', ua.disabled && !ua.checked && ua.rowText.includes(reason), ua);
    if (!SANDBOX) {
      const ub = await chooser(B, 'U2-未锁定任务-发送方式');
      ok('U2 对照：未锁定任务云端模型可选且默认选中', !ub.disabled && ub.checked, ub);
    }

    // ── I：入队 IPC ──
    const beforeI = await counts(A);
    const ipc = await win.evaluate(async ({ A, FAKE, pw }) => {
      const probe = await window.api.auth.isStepUpRequired('model:enqueue');
      const need = !(probe && probe.ok && probe.data && probe.data.required === false);
      const grant = await window.api.auth.requestCapability(need ? pw : '', 'model:enqueue');
      const token = grant && grant.data && grant.data.token;
      const r = await window.api.model.enqueue(A, '装机验证', token, [FAKE]);
      return { token_ok: !!token, ok: r && r.ok, errorCode: r && r.errorCode, msg: r && (r.errorMsg || r.error) };
    }, { A, FAKE, pw: L.DEMO.password });
    const afterI = await counts(A);
    ok('I1 入队选云端被拒且任务状态不变', ipc.token_ok && ipc.errorCode === 'ROUTING_LOCAL_ONLY' && afterI.status === beforeI.status && afterI.calls === beforeI.calls,
      { ipc, before: beforeI.status, after: afterI.status });

    // ── S：服务层三条落点 ──
    const call = (taskId, opts) => L.main(app, `const svc = dist('services','external-model-call-service').externalModelCallService;
      const r = await svc.callExternalModel(arg.id, '装机验证', arg.opts); return { success: r.success, error: r.error_message };`, { id: taskId, opts });
    for (const [name, opts] of [['S1 显式单选云端', { forceProviderId: FAKE, suppressFinalTransition: true }],
      ['S2 不指定模型（无本地模型退回默认云端）', { suppressFinalTransition: true }]]) {
      const before = await counts(A); const r = await call(A, opts); const after = await counts(A);
      ok(name + '：零外发记录并留拦截审计', !r.success && /ROUTING_LOCAL_ONLY/.test(r.error || '') && after.calls === before.calls && after.blocked === before.blocked + 1,
        { result: r, calls_delta: after.calls - before.calls, blocked_delta: after.blocked - before.blocked });
    }
    {
      const before = await counts(A);
      const r = await L.main(app, `const db = dist('main','database').getDatabase();
        const prev = db.prepare('SELECT task_status FROM analysis_tasks WHERE id=?').get(arg.id).task_status;
        db.prepare("UPDATE analysis_tasks SET task_status='calling_model' WHERE id=?").run(arg.id);
        const before = db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_target_id=? AND action_code='MULTI_MODEL_DISPATCH_STARTED'").get(arg.id).n;
        const svc = dist('services','external-model-call-service').externalModelCallService;
        const res = await svc.callMultiModel(arg.id, '装机验证', arg.ids);
        const started = db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action_target_id=? AND action_code='MULTI_MODEL_DISPATCH_STARTED'").get(arg.id).n - before;
        db.prepare('UPDATE analysis_tasks SET task_status=? WHERE id=?').run(prev, arg.id);
        return { success: res.success, error: res.error_message, dispatch_started: started };`, { id: A, ids: [FAKE, FAKE_B] });
      const after = await counts(A);
      ok('S3 多模型并行分发：进入分发且零外发记录', r.dispatch_started === 1 && !r.success && after.calls === before.calls && after.blocked === before.blocked + 2,
        { result: r, calls_delta: after.calls - before.calls, blocked_delta: after.blocked - before.blocked });
    }

    // ── P：对照——未锁定任务能走到外发预览，取消后零发送（仅普通轮；沙箱轮所有任务都被锁）──
    if (!SANDBOX) {
      const before = await counts(B);
      await L.main(app, `globalThis.__obs5Control = dist('services','external-model-call-service').externalModelCallService
        .callExternalModel(arg.id, '装机验证', { forceProviderId: arg.fake, suppressFinalTransition: true }).then(r => ({ success: r.success, error: r.error_message }));
        return true;`, { id: B, fake: FAKE });
      let previewSeen = false;
      try { await win.waitForSelector('#globalModal [data-outbound-preview-cancel]', { timeout: 120000 }); previewSeen = true; } catch { /* 记为未出现 */ }
      if (previewSeen) { await L.shot(win, MODE + '-P1-对照-外发预览'); await win.click('#globalModal [data-outbound-preview-cancel]'); }
      const r = await L.main(app, 'return await globalThis.__obs5Control;');
      const after = await counts(B);
      ok('P1 对照：未锁定任务越过锁走到外发预览，取消后未发送', previewSeen && after.blocked === before.blocked && !r.success,
        { previewSeen, result: r, blocked_delta: after.blocked - before.blocked, started_delta: after.started - before.started });
    }
    out.page_errors = errors;
  } finally {
    L.record('installed-' + MODE, out);
    await app.close().catch(() => {}); L.killApp();
  }
  const failed = Object.values(out.checks).filter(c => !c.pass).length;
  console.log(JSON.stringify({ mode: MODE, failed, page_errors: out.page_errors }));
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e && e.stack); L.killApp(); process.exit(2); });
