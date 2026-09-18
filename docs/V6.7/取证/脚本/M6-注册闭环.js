/**
 * M6 收口取证 · **全程走界面**把训练收据注册进 ml_model_registry。
 *
 * 判据只有一个：`ml_model_registry` 真的落行，并且这一行是**从界面点出来的**——
 * 不是脚本直接调服务层。中途每一步都记原话（toast）与库侧事实，缺一步就红。
 *
 * 顺序：设置页 → 用户管理 → 业务职责授权（MODEL_VALIDATION + CREATE + 模型训练员）
 *      → 模型治理页 → 训练收据（注册入口）→ 注册为候选模型 → 查库。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm6-close.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [], steps: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const step = (name, data) => { rec.steps.push({ name, at: new Date().toISOString(), ...data }); save(); };

/** 主进程侧读库：取事实，不取脚本自己算出来的结论。 */
const dbFacts = app => app.evaluate(async () => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  return {
    grants: db.prepare(`SELECT id,user_id,business_duty,action,resource_type,resource_id,process_code
      FROM governance_acl_grants WHERE revoked_at IS NULL`).all(),
    registry: db.prepare(`SELECT id,model_version,process_code,training_run_evidence_id,status,created_by_name,created_at
      FROM ml_model_registry ORDER BY id DESC`).all(),
    registryCount: db.prepare('SELECT COUNT(*) n FROM ml_model_registry').get().n,
    validatedRuns: db.prepare(`SELECT id,training_run_id,process_code FROM model_training_runs
      WHERE status='validated' ORDER BY id DESC LIMIT 5`).all(),
    registerAudit: db.prepare(`SELECT action_code,action_target_type,action_target_id,operator_name,created_at
      FROM audit_logs WHERE action_code IN ('ML_MODEL_REGISTERED','GOVERNANCE_ACCESS_GRANTED')
      ORDER BY id DESC LIMIT 5`).all(),
  };
});

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await lib.captureToasts(win);

    rec.before = await dbFacts(app);
    // 选一份**既没注册过、也还没授过权**的收据：这样授权与注册两步都是真的走了一遍，
    // 而不是踩在上一轮的结果上（上一轮留下的授权会让"授权成功"这步变成恒真）。
    // 用哪份收据不由脚本自己判断——问产品：它的收据清单里 registrable 的那份才有按钮。
    // （其余几份是 J35/J36 之前的老收据，注册闸会如实报「指标形状」「验证收据哈希」等原因。）
    const readReceipts = () => app.evaluate(() => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p2 = req('path');
      return req(p2.join(ap, 'dist', 'services', 'model-registry-service'))
        .modelRegistryService.listTrainingReceipts(undefined, 20);
    });
    try { rec.receipts = await readReceipts(); }
    catch (e) {
      rec.receiptsRetry = String((e && e.message) || e).split(String.fromCharCode(10))[0];
      await new Promise(r => setTimeout(r, 3000));
      rec.receipts = await readReceipts();
    }
    const registrable = rec.receipts.find(r => r.registrable);
    const run = registrable
      ? { id: registrable.id, training_run_id: registrable.training_run_id, process_code: registrable.process_code }
      : null;
    if (!run) {
      throw new Error('产品的收据清单里没有一份 registrable 的训练收据：'
        + JSON.stringify(rec.receipts.map(r => ({ id: r.id, registered: r.registered_model_id, blocked: r.blocked_reason }))));
    }
    const resourceId = 'training:' + run.id;
    step('库前态', { registryCount: rec.before.registryCount, run, resourceId });

    // ── ① 设置页 → 用户管理 → 业务职责授权 ────────────────────────────────
    await lib.gotoSettings(win);
    await lib.settingsTab(win, '用户管理');
    await win.waitForSelector('#settingsTabContent table tbody tr', { timeout: 30000 });
    rec.userRowButtons = await win.evaluate(() => Array.from(document.querySelectorAll('#settingsTabContent table tbody tr'))
      .map(tr => ({
        name: (tr.querySelector('td') || {}).innerText || '',
        buttons: Array.from(tr.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')),
      })));
    step('用户列表按钮', { rows: rec.userRowButtons });

    await win.click('[data-action="settings.manageDuties"]');
    await win.waitForSelector('#dutyGrantResourceType', { timeout: 20000 });

    // 上一轮跑完会留下同一条授权。留着它，"授权成功"这一步就变成了恒真——
    // 先用界面上的「回收」把它撤掉（回收本身也是产品路径，一并走一遍）。
    const staleGrant = rec.before.grants.find(g => g.resource_type === 'MODEL_VALIDATION'
      && g.action === 'CREATE' && g.resource_id === resourceId);
    if (staleGrant) {
      await win.click(`[data-action="settings.revokeDuty"][data-action-args^='["${staleGrant.id}"']`);
      await win.waitForTimeout(2000);
      const afterRevoke = await dbFacts(app);
      step('回收旧授权', { toasts: await lib.readToasts(win),
        仍在生效: afterRevoke.grants.some(g => g.resource_id === resourceId && g.action === 'CREATE') });
      await win.waitForSelector('#dutyGrantResourceType', { timeout: 20000 });
    }
    await win.selectOption('#dutyGrantResourceType', 'MODEL_VALIDATION');
    await win.waitForTimeout(400);
    await win.fill('#dutyGrantResourceId', resourceId);
    await win.selectOption('#dutyGrantDuty', 'MODEL_TRAINER');
    await win.selectOption('#dutyGrantAction', 'CREATE');
    await win.click('[data-action="settings.doGrantDuty"]');
    await win.waitForTimeout(2500);
    const afterGrant = await dbFacts(app);
    step('授权后', { toasts: await lib.readToasts(win), grants: afterGrant.grants });
    const granted = afterGrant.grants.find(g => g.resource_type === 'MODEL_VALIDATION'
      && g.action === 'CREATE' && g.resource_id === resourceId);
    if (!granted) throw new Error('界面点完「授予业务职责」后，governance_acl_grants 里没有这条授权');

    // ── ② 模型治理页 → 训练收据 → 注册为候选模型 ─────────────────────────
    // 关弹层：先记现场（弹层里有两个「关闭」，右上角那个会被 <dialog> 里的 label 挡住点击），
    // 找不到页脚按钮就用 closeModal() 兜底——关弹层不是判据，别让它把取证卡死。
    rec.modalAfterGrant = await win.evaluate(() => {
      const m = document.getElementById('globalModal');
      return { exists: !!m, open: !!(m && m.open),
        actions: m ? Array.from(m.querySelectorAll('[data-action]')).map(b => b.getAttribute('data-action')) : [] };
    });
    step('授权后弹层', rec.modalAfterGrant);
    try {
      await win.locator('[data-action="settings.closeModal"]').last().click({ timeout: 5000 });
    } catch (e) {
      rec.closeFallback = String((e && e.message) || e).split(String.fromCharCode(10))[0];
      await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); });
    }
    await win.waitForTimeout(600);
    await lib.gotoPage(win, 'page-ml-monitor');
    // 模型治理是 ML 页的一个 Tab，默认停在「服务状态」（app.js: mlMonitorTab='status'），
    // 界面上的名字是「模型门」——按可见文案找会扑空，按 action 参数点最稳。
    await win.click(`[data-action="ml.switchTab"][data-action-args='["governance"]']`);
    await win.waitForSelector('#mlGovernanceList', { timeout: 30000 });
    rec.receiptsPanel = await win.evaluate(() => (document.getElementById('mlGovernanceList') || {}).innerText || '');
    step('训练收据区', { text: rec.receiptsPanel.slice(0, 1200) });
    await win.waitForSelector('[data-action="ml.registerCandidate"]', { timeout: 30000 });

    await win.click(`[data-action="ml.registerCandidate"][data-action-args='[${run.id}]']`);
    await win.waitForTimeout(3000);
    rec.after = await dbFacts(app);
    step('注册后', { toasts: await lib.readToasts(win), registry: rec.after.registry, audit: rec.after.registerAudit });

    const registered = rec.after.registry.find(r => r.training_run_evidence_id === run.id);
    rec.conclusion = {
      注册表行数_前: rec.before.registryCount,
      注册表行数_后: rec.after.registryCount,
      落行: !!registered,
      行: registered || null,
    };
    if (!registered) throw new Error('界面点完「注册为候选模型」后，ml_model_registry 仍然没有这一行');
    save();
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
