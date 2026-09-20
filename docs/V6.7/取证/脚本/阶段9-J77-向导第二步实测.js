/**
 * V6.7 J77 续测：PRODUCTION 下向导**第二步**「安装并激活演示数据」的实测结果。
 *
 * 第一轮（阶段9-J77-首启向导生产模式实测.js）已测到第一步：**根本不被拒**，
 * toast 是「演示工艺包已装配」，库里真的多了 1 个工艺定义 / 36 个字段 / 19 个图谱节点。
 * 第二步当时没走到（装配成功后向导跳步，按钮文案变了）。这一份专测第二步。
 *
 * 向导可以手动重开（`window.onboardingOpen()`），所以不必再清装一遍；
 * 库仍是那个 PRODUCTION 装机库。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段9-J77-向导第二步实测.js
 * 产物：docs/V6.7/取证/运行产物/stage9-j77-wizard-step2.json
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const ADMIN = { username: 'admin', password: 'CogniG2026' };

const MACHINE_SHAPES = [
  /Error invoking remote method/,
  /[A-Za-z_$][\w$]*Error\s*:/,
  /\bE[A-Z]{2,}\s*:/,
  /\bSQLITE_[A-Z_]+\b/,
  /\b[A-Z][A-Z0-9_]{5,}\b/,
  /\bat\s+\w+\s+\(/,
];

function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} 超时 ${ms}ms`)), ms))]);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const out = { tag: 'STAGE9-J77-STEP2', at: new Date().toISOString(), steps: [] };
  const app = await withTimeout(_electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(EXE),
    env: { ...process.env }, // 不注入任何 COGNIG_*
  }), 120000, '应用启动');
  const win = await withTimeout(app.firstWindow(), 120000, '首个窗口');
  win.on('dialog', d => d.dismiss().catch(() => {}));

  await win.waitForSelector('#authUsername', { state: 'visible', timeout: 90000 });
  await win.fill('#authUsername', ADMIN.username);
  await win.fill('#authPassword', ADMIN.password);
  await win.click('#authSubmitBtn');
  await win.waitForFunction(() => {
    const hidden = (id) => {
      const n = document.getElementById(id);
      return !n || getComputedStyle(n).display === 'none' || getComputedStyle(n).visibility === 'hidden';
    };
    return hidden('authOverlay') && hidden('startupOverlay');
  }, undefined, { timeout: 120000 });

  await win.evaluate(() => {
    window.__toastLog = [];
    const c = document.getElementById('toast-container');
    if (c) {
      new MutationObserver(ms => ms.forEach(m => Array.from(m.addedNodes)
        .forEach(n => { if (n.innerText) window.__toastLog.push(n.innerText.trim().replace(/\n×$/, '')); })))
        .observe(c, { childList: true });
    }
  });

  await win.evaluate(() => window.onboardingOpen());
  await win.waitForTimeout(3000);

  // 走到第二步：第一步的工艺包已装配过，按钮是「下一步」。
  for (let i = 0; i < 6; i += 1) {
    const state = await win.evaluate(() => {
      const dlg = document.getElementById('globalModal');
      if (!dlg || !dlg.open) return null;
      const btns = Array.from(dlg.querySelectorAll('button')).map(b => b.innerText.trim());
      return { btns, body: dlg.innerText.slice(0, 500) };
    });
    out.steps.push(state);
    if (state && state.btns.some(b => /安装演示数据/.test(b))) break;
    await win.evaluate(() => {
      const dlg = document.getElementById('globalModal');
      const btn = Array.from(dlg.querySelectorAll('button')).find(b => /下一步/.test(b.innerText));
      if (btn) btn.click();
    });
    await win.waitForTimeout(2000);
  }

  const before = await win.evaluate(() => (window.__toastLog || []).length);
  const clicked = await win.evaluate(() => {
    const dlg = document.getElementById('globalModal');
    const btn = dlg && Array.from(dlg.querySelectorAll('button')).find(b => /安装演示数据/.test(b.innerText));
    if (!btn) return false;
    btn.click();
    return true;
  });
  out.clicked_install = clicked;

  // 二次验证
  for (let i = 0; i < 20 && clicked; i += 1) {
    const input = await win.$('#capabilityPasswordInput');
    if (input && await input.isVisible()) {
      await input.fill(ADMIN.password);
      await win.evaluate(() => {
        const btn = document.querySelector('#globalModal button.btn-primary, [onclick^="window._capabilitySubmit"]');
        if (btn) btn.click();
      });
      break;
    }
    await win.waitForTimeout(500);
  }
  await win.waitForTimeout(8000);

  const toasts = (await win.evaluate(() => (window.__toastLog || []).slice())).slice(before);
  out.install_toasts = toasts;
  const text = toasts.join(' | ');
  out.machine_shapes = MACHINE_SHAPES.filter(re => re.test(text)).map(String);
  out.rejected = /禁止|不允许|生产模式|无法/.test(text);
  out.human_readable = out.machine_shapes.length === 0 && text.trim().length > 0;

  fs.writeFileSync(path.join(OUT_DIR, 'stage9-j77-wizard-step2.json'), JSON.stringify(out, null, 2), 'utf-8');
  console.log('[STAGE9-J77-STEP2] toasts =', JSON.stringify(toasts));
  console.log('[STAGE9-J77-STEP2] rejected =', out.rejected, ' machine_shapes =', out.machine_shapes.length);
  await app.close().catch(() => {});
  setTimeout(() => process.exit(clicked ? 0 : 1), 1500);
}

main().catch((e) => { console.error('[STAGE9-J77-STEP2] 异常：', (e && e.stack) || e); setTimeout(() => process.exit(1), 1500); });
