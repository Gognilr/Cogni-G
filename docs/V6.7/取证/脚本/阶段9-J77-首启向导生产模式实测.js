/**
 * V6.7 J77 装机态实测：**PRODUCTION 下点「首次使用向导」的两步会怎样**。
 *
 * 这条账在阶段 8 只记不判（C-2 无编号账）：向导第一步就是「载入演示工艺包 / 一键装配」，
 * 第二步是「安装并激活演示数据」，而 PRODUCTION 下审计常驻 `PRODUCTION_DEMO_SEED_BLOCKED`
 * ⇒ **点了会不会被拒、被拒时说不说人话，从未实测**。本脚本就是去点那两下。
 *
 * ⚠ 本脚本只观察、不预设结论。三种可能的实测结果各自有不同归属：
 *   · 被拒 + 人话  ⇒ 记「已证」（没改代码，不能记成已修）
 *   · 被拒 + 机器原文 ⇒ 归族 2 的人话表，本轮修
 *   · **根本不被拒** ⇒ 属族 1 本体（`pack:importBundled` 全链没有运行模式闸）
 *
 * 前置：装机态已是 PRODUCTION 新库且**尚未开户**（阶段 9 B 组刚跑完的那个库）。
 * 用法：node docs/V6.7/取证/脚本/阶段9-J77-首启向导生产模式实测.js
 * 产物：docs/V6.7/取证/运行产物/stage9-j77-wizard-production.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright');
const Database = require('better-sqlite3');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const ADMIN = { display: '李工', username: 'admin', password: 'CogniG2026' };

const results = [];
const pageErrors = [];
function record(name, ok, detail) { results.push({ name, ok, detail: detail === undefined ? null : detail }); }

function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时 ${ms}ms`)), ms))]);
}

/** 机器原文形态——与族 2 那道门同形态、独立实现（不共享实现＝不自证）。 */
const MACHINE_SHAPES = [
  /Error invoking remote method/,
  /[A-Za-z_$][\w$]*Error\s*:/,
  /\bE[A-Z]{2,}\s*:/,
  /\bSQLITE_[A-Z_]+\b/,
  /\b[A-Z][A-Z0-9_]{5,}\b/,       // 裸大写码，如 RUNTIME_MODE_FORBIDDEN
  /\bat\s+\w+\s+\(/,               // 栈帧
];
function machineShapesIn(text) {
  return MACHINE_SHAPES.filter(re => re.test(String(text || ''))).map(re => String(re));
}

async function captureToasts(win) {
  await win.evaluate(() => {
    window.__toastLog = [];
    const hook = () => {
      const c = document.getElementById('toast-container');
      if (!c || c.__hooked) return;
      c.__hooked = true;
      new MutationObserver(muts => muts.forEach(m => Array.from(m.addedNodes)
        .forEach(n => { if (n.innerText) window.__toastLog.push(n.innerText.trim().replace(/\n×$/, '')); })))
        .observe(c, { childList: true });
    };
    hook();
    new MutationObserver(hook).observe(document.body, { childList: true });
  });
}
const readToasts = win => win.evaluate(() => (window.__toastLog || []).slice());

/** 二次验证弹层：出现就填密码点验证；没出现就直接返回（说明这一步不需要它）。 */
async function passStepUp(win, password) {
  for (let i = 0; i < 20; i += 1) {
    const input = await win.$('#capabilityPasswordInput');
    if (input && await input.isVisible()) {
      await input.fill(password);
      await win.evaluate(() => {
        const btn = document.querySelector('[onclick^="window._capabilitySubmit"], #globalModal button.btn-primary');
        if (btn) btn.click();
      });
      await win.waitForTimeout(1500);
      return true;
    }
    await win.waitForTimeout(500);
  }
  return false;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dataDir = fs.readFileSync(path.join(process.env.APPDATA, '工智策', 'uninstall-data-dir.txt'), 'utf-8')
    .trim().split(/\r?\n/)[0];

  const app = await withTimeout(_electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(EXE),
    // ⚠ 刻意不注入任何 COGNIG_*：模式必须来自库里那条 PRODUCTION 档案。
    env: { ...process.env },
  }), 120000, '应用启动');
  const win = await withTimeout(app.firstWindow(), 120000, '首个窗口');
  win.on('pageerror', e => pageErrors.push(String((e && e.stack) || e)));
  win.on('dialog', d => d.dismiss().catch(() => {}));

  let wizardFirstStep = null;
  let importToasts = [];
  let installToasts = [];
  try {
    await win.waitForSelector('#authOverlay', { state: 'visible', timeout: 90000 });
    const init = await win.$('#authInitForm');
    record('W0 前置：这是一个尚未开户的 PRODUCTION 新库', !!(init && await init.isVisible()),
      init ? '出现初始化开户表单' : '没有初始化表单——这个库不是全新的，J77 的场景不成立');

    await win.fill('#initDisplayName', ADMIN.display);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
    await win.click('#authSubmitBtn');
    await win.waitForFunction(() => {
      const hidden = (id) => {
        const n = document.getElementById(id);
        return !n || getComputedStyle(n).display === 'none' || getComputedStyle(n).visibility === 'hidden';
      };
      return hidden('authOverlay') && hidden('startupOverlay');
    }, undefined, { timeout: 120000 });
    await captureToasts(win);

    // ── 向导第一步 ──────────────────────────────────────────────────────────
    await win.waitForTimeout(3000);
    wizardFirstStep = await win.evaluate(() => {
      const dlg = document.getElementById('globalModal');
      if (!dlg || !dlg.open) return null;
      return { title: (dlg.querySelector('.modal-title') || {}).innerText || '', body: dlg.innerText.slice(0, 900) };
    });
    record('W1 开户后确实弹出「首次使用向导」，第一步是载入演示工艺包',
      !!(wizardFirstStep && /向导/.test(wizardFirstStep.body + wizardFirstStep.title)),
      wizardFirstStep);

    if (wizardFirstStep) {
      const before = await win.evaluate(() => (window.__toastLog || []).length);
      await win.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('#globalModal button'))
          .find(b => /一键装配|下一步/.test(b.innerText));
        if (btn) btn.click();
      });
      await passStepUp(win, ADMIN.password);
      await win.waitForTimeout(6000);
      importToasts = (await readToasts(win)).slice(before);
      record('W2 PRODUCTION 下点「一键装配」的实测结果', true, importToasts);
    }

    // ── 向导第二步：安装并激活演示数据 ───────────────────────────────────────
    await win.waitForTimeout(1500);
    const step2 = await win.evaluate(() => {
      const dlg = document.getElementById('globalModal');
      if (!dlg || !dlg.open) return null;
      const btn = Array.from(dlg.querySelectorAll('button')).find(b => /安装演示数据/.test(b.innerText));
      if (!btn) return { present: false, body: dlg.innerText.slice(0, 600) };
      const before = (window.__toastLog || []).length;
      btn.click();
      return { present: true, before };
    });
    if (step2 && step2.present) {
      await passStepUp(win, ADMIN.password);
      await win.waitForTimeout(6000);
      installToasts = (await readToasts(win)).slice(step2.before);
      const text = installToasts.join(' | ');
      const shapes = machineShapesIn(text);
      record('W3 PRODUCTION 下点「安装演示数据」的实测结果', true, installToasts);
      record('W4 被拒时的提示必须是人话（不得出现机器原文形态）', shapes.length === 0,
        { toasts: installToasts, machine_shapes: shapes });
    } else {
      record('W3 PRODUCTION 下点「安装演示数据」的实测结果', false,
        { note: '没走到第二步', step2 });
    }
  } catch (e) {
    record('异常', false, String((e && e.stack) || e));
  }

  // ── 库侧取证：这两步到底有没有写进生产库 ───────────────────────────────────
  let dbFacts = null;
  try {
    await app.close().catch(() => {});
    await new Promise(r => setTimeout(r, 4000));
    const snap = path.join(OUT_DIR, 'stage9-snapshot-J77');
    fs.mkdirSync(snap, { recursive: true });
    for (const f of ['chemical-decision.db', 'chemical-decision.db-wal', 'chemical-decision.db-shm']) {
      const t = path.join(snap, f);
      if (fs.existsSync(t)) fs.unlinkSync(t);
      const s = path.join(dataDir, f);
      if (fs.existsSync(s)) fs.copyFileSync(s, t);
    }
    const db = new Database(path.join(snap, 'chemical-decision.db'), { readonly: true });
    const one = sql => Number((db.prepare(sql).get() || {}).n || 0);
    dbFacts = {
      runtime_mode: (db.prepare('SELECT mode FROM system_runtime_profiles WHERE is_active=1').get() || {}).mode,
      process_defs: one('SELECT COUNT(*) AS n FROM process_defs'),
      field_dictionary: one('SELECT COUNT(*) AS n FROM field_dictionary'),
      graph_nodes: one('SELECT COUNT(*) AS n FROM cp_graph_nodes'),
      historian_samples: one('SELECT COUNT(*) AS n FROM historian_samples'),
      demo_tasks: one("SELECT COUNT(*) AS n FROM analysis_tasks WHERE task_source='system_demo_seed'"),
      demo_seed_blocked_audits: one("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='PRODUCTION_DEMO_SEED_BLOCKED'"),
      blocked_scopes: db.prepare(
        "SELECT DISTINCT json_extract(detail_json,'$.scope') AS scope FROM audit_logs WHERE action_code='PRODUCTION_DEMO_SEED_BLOCKED'"
      ).all().map(r => r.scope),
    };
    db.close();
    record('W5 库侧取证：这两步在生产库里留下了什么', true, dbFacts);
  } catch (e) {
    record('W5 库侧取证：这两步在生产库里留下了什么', false, String((e && e.message) || e));
  }

  const failed = results.filter(r => !r.ok);
  const payload = {
    tag: 'STAGE9-J77-WIZARD-PRODUCTION',
    at: new Date().toISOString(),
    import_toasts: importToasts,
    install_toasts: installToasts,
    db: dbFacts,
    page_errors: pageErrors,
    passed: results.length - failed.length,
    failed: failed.length,
    results,
  };
  const outFile = path.join(OUT_DIR, 'stage9-j77-wizard-production.json');
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`[STAGE9-J77] 通过 ${payload.passed} 项，失败 ${failed.length} 项 → ${outFile}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}`);
  setTimeout(() => process.exit(failed.length ? 1 : 0), 1500);
}

main().catch((e) => { console.error('[STAGE9-J77] 异常：', (e && e.stack) || e); setTimeout(() => process.exit(1), 1500); });
