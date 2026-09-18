/**
 * M6 装机复验 · 「管理员能不能在产品里走完注册」的入口取证。
 *
 * 判据不是"表单里有没有那几个选项"（J37 的门守的是这个），而是**装机态下、
 * 用真实登录用户、从界面出发，能不能走到那个表单、并把模型注册进 ml_model_registry**。
 *
 * 逐项记录：用户列表每行给出了哪些按钮（业务职责授权的入口就挂在这些按钮里）、
 * 渲染层能不能调到注册 IPC、库里训练收据与注册表的实际行数。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm6-entry.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app;
    const win = booted.win;
    await lib.captureToasts(win);

    // ── ① 设置页 → 用户管理：业务职责授权的唯一入口就在这张表的按钮里 ──
    await lib.gotoSettings(win);
    rec.settingsNav = await win.evaluate(() => Array.from(document.querySelectorAll('.settings-nav-item')).map(n => n.innerText.trim()));
    await lib.settingsTab(win, '用户管理');
    await win.waitForSelector('#settingsTabContent table tbody tr', { timeout: 30000 });
    rec.userTab = await win.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#settingsTabContent table tbody tr'));
      return rows.map(tr => ({
        cells: Array.from(tr.querySelectorAll('td')).slice(0, 4).map(td => td.innerText.trim()),
        buttons: Array.from(tr.querySelectorAll('[data-action]')).map(b => ({
          text: b.innerText.trim(), action: b.getAttribute('data-action'),
        })),
      }));
    });
    rec.dutyGrantEntryCount = rec.userTab
      .reduce((n, r) => n + r.buttons.filter(b => b.action === 'settings.manageScopes').length, 0);
    rec.dutyGrantReachable = rec.dutyGrantEntryCount > 0;

    // ── ② 渲染层有没有注册候选这条路（preload 没桥出来的话，界面永远调不到）──
    rec.rendererRegistryApi = await win.evaluate(() => {
      const api = (window.api && window.api.modelRegistry) || {};
      return { keys: Object.keys(api), hasRegisterCandidate: typeof api.registerCandidate === 'function' };
    });

    // ── ③ 库侧事实：训练收据、注册表、业务授权 ──
    rec.db = await app.evaluate(async () => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      return {
        users: db.prepare('SELECT id,username,role,is_active FROM users').all(),
        validatedRuns: db.prepare("SELECT id,training_run_id,process_code FROM model_training_runs WHERE status='validated' ORDER BY id DESC LIMIT 3").all(),
        registryCount: db.prepare('SELECT COUNT(*) n FROM ml_model_registry').get(),
        liveGrants: db.prepare('SELECT business_duty,action,resource_type,resource_id FROM governance_acl_grants WHERE revoked_at IS NULL').all(),
      };
    });

    rec.toasts = await lib.readToasts(win);
    rec.conclusion = {
      业务职责授权入口可达: rec.dutyGrantReachable,
      渲染层可调注册: rec.rendererRegistryApi.hasRegisterCandidate,
      注册表行数: rec.db.registryCount.n,
    };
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
