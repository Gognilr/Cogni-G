/**
 * M6+ 晋级链闭环 · 全程走界面，两个真人。
 *
 * 判据：训练收据 #10（发起人李工，J39 之后产出）一路走到 `ml_model_registry.status='active'`，
 * 且每一步的操作人都落库、审计成链——**注册 / 验证 / 批准 / 激活四步不是同一个人**：
 *   · 李工（admin）：训练发起人 + 注册人；
 *   · 张工（第二个 admin，本脚本在产品里建出来）：验证 + 批准 + 激活。
 *
 * 为什么必须有第二个人：职责分离规则要求验证/批准/激活者 ≠ 训练者（J39 修好身份之后，
 * 这条判据比的才是真人）。单 admin 现场凑不齐两个人，这正是本轮要在装机态回答的问题。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

// 用哪份收据不由脚本写死：问产品的收据清单，取它说**可注册**的那一份
// （注册闸要的工件清单只有侧车知道；侧车过时时收据会缺指标，清单会如实报出来）。
let TRAINING_RUN_ID = null;
const SECOND = { username: 'zhanggong', display: '张工', password: 'CogniG2026Val' };
const OUT = path.resolve(__dirname, '..', '运行产物', 'm6-promotion.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [], steps: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const step = (name, data) => { rec.steps.push({ name, at: new Date().toISOString(), ...data }); save(); };

const readDb = app => app.evaluate(async () => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
  return {
    users: db.prepare('SELECT id,username,display_name,role,is_active FROM users ORDER BY id').all(),
    registry: db.prepare('SELECT id,training_run_evidence_id,status,created_by_name,validated_by_name,'
      + 'approved_by_name,activated_by_name FROM ml_model_registry ORDER BY id DESC LIMIT 4').all(),
    grants: db.prepare('SELECT user_id,business_duty,action,resource_type,resource_id FROM governance_acl_grants'
      + ' WHERE revoked_at IS NULL ORDER BY granted_at DESC LIMIT 8').all(),
    audit: db.prepare("SELECT action_code,operator_name,action_target_id FROM audit_logs"
      + " WHERE action_code LIKE 'ML_MODEL_%' ORDER BY id DESC LIMIT 6").all(),
  };
});

async function dbFacts(app) {
  let last;
  for (let i = 0; i < 4; i += 1) {
    try { return await readDb(app); }
    catch (e) { last = e; await new Promise(r => setTimeout(r, 3000)); }
  }
  throw last;
}

/** 二次验证弹层：出现就输密码（密码是**当前登录用户**的）。 */
async function passCapability(win, password) {
  const input = await win.$('#capabilityPasswordInput');
  if (!input) return 'not_required';
  await win.fill('#capabilityPasswordInput', password);
  await win.click('[data-action="app.capabilitySubmit"]');
  await win.waitForTimeout(2000);
  return 'submitted';
}

/** 关掉当前弹层（弹层里有两个「关闭」，右上角那个会被内容挡住点击）。 */
async function closeModal(win) {
  try { await win.locator('[data-action="settings.closeModal"]').last().click({ timeout: 4000 }); }
  catch (e) { await win.evaluate(() => { if (typeof window.closeModal === 'function') window.closeModal(); }); }
  await win.waitForTimeout(800);
}

/** 打开某人的「业务职责授权」弹层（J38 之后每一行都有这个入口）。 */
async function openDuties(win, displayName) {
  await lib.settingsTab(win, '用户管理');
  await win.waitForSelector('#settingsTabContent table tbody tr', { timeout: 30000 });
  const rowIndex = await win.evaluate((name) => {
    const rows = Array.from(document.querySelectorAll('#settingsTabContent table tbody tr'));
    return rows.findIndex(tr => (tr.querySelector('td') || {}).innerText.includes(name));
  }, displayName);
  if (rowIndex < 0) throw new Error('用户列表里没有 ' + displayName);
  await win.locator('#settingsTabContent table tbody tr').nth(rowIndex)
    .locator('[data-action="settings.manageDuties"]').click();
  await win.waitForSelector('#dutyGrantResourceType', { timeout: 20000 });
}

/** 在已打开的职责弹层里授一条权限（每次授完弹层会整体重渲染，所以逐条重新定位）。 */
async function grantDuty(win, { duty, action, resourceId }) {
  await win.waitForSelector('#dutyGrantResourceType', { timeout: 20000 });
  await win.selectOption('#dutyGrantResourceType', 'MODEL_VALIDATION');
  await win.waitForTimeout(400);
  await win.fill('#dutyGrantResourceId', resourceId);
  await win.selectOption('#dutyGrantDuty', duty);
  await win.selectOption('#dutyGrantAction', action);
  await win.click('[data-action="settings.doGrantDuty"]');
  await win.waitForTimeout(2500);
}

/** 退出登录并以另一个账号登录（走产品自己的锁屏/登录，不绕过认证）。 */
async function switchUser(win, username, password) {
  await win.click('#userBarTrigger');
  await win.waitForTimeout(800);
  await win.click('[data-action="app.logout"]');
  await win.waitForSelector('#authUsername', { state: 'visible', timeout: 30000 });
  await win.fill('#authUsername', username);
  await win.fill('#authPassword', password);
  await win.click('#authSubmitBtn');
  await win.waitForFunction(() => {
    const a = document.getElementById('authOverlay');
    return !a || getComputedStyle(a).display === 'none' || a.style.display === 'none';
  }, null, { timeout: 60000 });
  await lib.waitOverlaysGone(win);
}

/** 进模型门（模型治理 Tab）。 */
async function gotoGovernance(win) {
  await lib.gotoPage(win, 'page-ml-monitor');
  await win.click(`[data-action="ml.switchTab"][data-action-args='["governance"]']`);
  await win.waitForSelector('#mlGovernanceList', { timeout: 30000 });
  await win.waitForTimeout(1500);
}

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await lib.captureToasts(win);
    rec.before = await dbFacts(app);
    rec.receipts = await app.evaluate(() => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p2 = req('path');
      return req(p2.join(ap, 'dist', 'services', 'model-registry-service'))
        .modelRegistryService.listTrainingReceipts(undefined, 20);
    });
    const named = r => r.created_by_name && r.created_by_name !== '系统';
    const pick = rec.receipts.find(r => r.registrable && named(r))
      || rec.receipts.find(r => r.registered_model_id && named(r));
    if (!pick) {
      throw new Error('没有「有具名发起人且可注册」的收据：'
        + JSON.stringify(rec.receipts.map(r => ({ id: r.id, by: r.created_by_name,
          reg: r.registered_model_id, blocked: r.blocked_reason }))));
    }
    TRAINING_RUN_ID = pick.id;
    step('库前态', { users: rec.before.users, registry: rec.before.registry, 选中收据: pick });

    // ── ① 建第二个账号（管理员，晋级三步都要 admin 身份）─────────────────────
    await lib.gotoSettings(win);
    await lib.settingsTab(win, '用户管理');
    const hasSecond = rec.before.users.some(u => u.username === SECOND.username);
    if (!hasSecond) {
      await win.click('[data-action="settings.createUser"]');
      await win.waitForSelector('#newUserDisplayName', { timeout: 20000 });
      await win.fill('#newUserDisplayName', SECOND.display);
      await win.fill('#newUserUsername', SECOND.username);
      await win.selectOption('#newUserRole', 'admin');
      await win.fill('#newUserPassword', SECOND.password);
      await win.click('[data-action="settings.doCreateUser"]');
      await win.waitForTimeout(2500);
    }
    const afterCreate = await dbFacts(app);
    const second = afterCreate.users.find(u => u.username === SECOND.username);
    if (!second) throw new Error('第二个账号没建出来：' + JSON.stringify(afterCreate.users));
    step('①建第二个账号', { 新建: !hasSecond, 账号: second, toasts: await lib.readToasts(win) });

    // ── ② 李工授自己「注册候选」的权限（CREATE 不受职责分离限制）──────────────
    await openDuties(win, '李工');
    await grantDuty(win, { duty: 'MODEL_TRAINER', action: 'CREATE', resourceId: 'training:' + TRAINING_RUN_ID });
    step('②授注册权限', { toasts: await lib.readToasts(win) });
    await closeModal(win);

    // ── ③ 李工注册 #10 为候选模型 ────────────────────────────────────────────
    await gotoGovernance(win);
    const registerSel = `[data-action="ml.registerCandidate"][data-action-args='[${TRAINING_RUN_ID}]']`;
    const registerBtn = await win.$(registerSel);
    if (registerBtn) { await registerBtn.click(); await win.waitForTimeout(3500); }
    const afterRegister = await dbFacts(app);
    const model = afterRegister.registry.find(r => r.training_run_evidence_id === TRAINING_RUN_ID);
    if (!model) throw new Error('#' + TRAINING_RUN_ID + ' 没有注册成候选：' + JSON.stringify(afterRegister.registry));
    rec.modelId = model.id;
    step('③注册候选', { model, toasts: await lib.readToasts(win) });

    // ── ④ 李工给张工授验证 / 批准 / 激活三条权限 ─────────────────────────────
    // 三条都挂在**注册表行 id** 上（注册后模型已存在；注册前那条挂的是 training:<收据 id>）。
    await lib.gotoSettings(win);
    await openDuties(win, SECOND.display);
    for (const g of [
      { duty: 'MODEL_VALIDATOR', action: 'VALIDATE' },
      { duty: 'MODEL_VALIDATOR', action: 'APPROVE' },
      { duty: 'MODEL_ACTIVATOR', action: 'ACTIVATE' },
    ]) {
      await grantDuty(win, { ...g, resourceId: String(rec.modelId) });
    }
    const afterGrants = await dbFacts(app);
    step('④授张工三条', { grants: afterGrants.grants.filter(x => x.user_id === second.id), toasts: await lib.readToasts(win) });
    await closeModal(win);

    // ── ⑤ 换张工登录，走验证 → 批准 → 激活 ──────────────────────────────────
    await switchUser(win, SECOND.username, SECOND.password);
    await lib.captureToasts(win);
    await gotoGovernance(win);

    await win.click(`[data-action="ml.registryValidate"][data-action-args='[${rec.modelId}]']`);
    await win.waitForTimeout(3000);
    const afterValidate = await dbFacts(app);
    step('⑤技术验证', { registry: afterValidate.registry.filter(r => r.id === rec.modelId), toasts: await lib.readToasts(win) });

    await gotoGovernance(win);
    await win.click(`[data-action="ml.registryApprove"][data-action-args='[${rec.modelId}]']`);
    await win.waitForSelector('#promptModalInput', { timeout: 20000 });
    await win.fill('#promptModalInput', 'J39 后首个具名训练收据，证据齐全，同意进入发布候选');
    await win.click('[data-action="app.executePrompt"]');
    await win.waitForTimeout(2000);
    rec.approveCapability = await passCapability(win, SECOND.password);
    await win.waitForTimeout(3000);
    const afterApprove = await dbFacts(app);
    step('⑥人工批准', { registry: afterApprove.registry.filter(r => r.id === rec.modelId), toasts: await lib.readToasts(win) });

    await gotoGovernance(win);
    await win.click(`[data-action="ml.registryActivate"][data-action-args='[${rec.modelId}]']`);
    await win.waitForSelector('#promptModalInput', { timeout: 20000 });
    await win.fill('#promptModalInput', 'J39 装机复验：激活为 fcc 工艺正式模型');
    await win.click('[data-action="app.executePrompt"]');
    await win.waitForTimeout(2000);
    rec.activateCapability = await passCapability(win, SECOND.password);
    await win.waitForTimeout(3000);
    rec.after = await dbFacts(app);
    step('⑦激活', { registry: rec.after.registry.filter(r => r.id === rec.modelId), audit: rec.after.audit, toasts: await lib.readToasts(win) });

    const finalRow = rec.after.registry.find(r => r.id === rec.modelId);
    rec.conclusion = {
      模型: finalRow || null,
      最终状态: finalRow ? finalRow.status : null,
      四步操作人: finalRow ? {
        注册: finalRow.created_by_name, 验证: finalRow.validated_by_name,
        批准: finalRow.approved_by_name, 激活: finalRow.activated_by_name,
      } : null,
      审计: rec.after.audit,
    };
    save();
    if (!finalRow || finalRow.status !== 'active') {
      throw new Error('晋级链没走完，最终状态=' + (finalRow ? finalRow.status : '无'));
    }
    if (finalRow.validated_by_name === finalRow.created_by_name) {
      throw new Error('验证人与注册人同一个人，职责分离没生效');
    }
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
