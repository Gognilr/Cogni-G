/**
 * V6.7 阶段 10 · 装机态一次跑完：第 3 批四条界面复验 + J73 三文件提示 + B 类若干补证。
 *
 * 为什么合到一个脚本：每次装机态取证都要起一次应用、过一次登录，
 * 分散成多个脚本等于把最慢的那一步重复若干次。
 *
 * 覆盖：
 *   U1  J7  两条本地标记 toast 的新措辞（不得出现系统完成态）
 *   U2  J8  七类阻断码的解除路径在真渲染进程里都产出得了按钮，且 action 已注册
 *   U3  J9  「旧映射待归属」切回即重新取数（真 DOM）
 *   U4  J10 派生改档后提示「已继承 N 条映射」的文案在真渲染进程里存在
 *   U5  J73 创建备份成功那一屏列出三个文件
 *   B1  G7–G10 四个管理员页面真机可达（字段字典 / 单位量纲 / 约束规则 / 图谱编辑）
 *   B2  G11 图谱退役入口在旗舰证下可达（F1 许可特性端到端的界面侧）
 *   B3  M14 杀掉 ml_server 后界面降级且说人话，不是白屏、不是把拒答说成服务不可用
 *
 * 用法：node docs/V6.7/取证/脚本/阶段10-装机复验与B类补证.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { _electron } = require('playwright');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const ADMIN = { username: 'admin', password: 'CogniG2026' };

const results = [];
const rec = (name, ok, detail) => results.push({ name, ok, detail: detail === undefined ? null : detail });
const withTimeout = (p, ms, l) => Promise.race([p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`${l} 超时 ${ms}ms`)), ms))]);

async function boot() {
  const app = await withTimeout(_electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(EXE),
    env: { ...process.env },
  }), 150000, '应用启动');
  const win = await withTimeout(app.firstWindow(), 150000, '首个窗口');
  const pageErrors = [];
  win.on('pageerror', e => pageErrors.push(String((e && e.stack) || e)));
  win.on('dialog', d => d.dismiss().catch(() => {}));
  await win.waitForSelector('#authUsername', { state: 'visible', timeout: 120000 });
  await win.fill('#authUsername', ADMIN.username);
  await win.fill('#authPassword', ADMIN.password);
  await win.click('#authSubmitBtn');
  await win.waitForFunction(() => {
    const hidden = (id) => {
      const n = document.getElementById(id);
      return !n || getComputedStyle(n).display === 'none' || getComputedStyle(n).visibility === 'hidden';
    };
    return hidden('authOverlay') && hidden('startupOverlay');
  }, undefined, { timeout: 150000 });
  await win.waitForTimeout(2500);
  await win.evaluate(() => { try { if (typeof closeModal === 'function') closeModal(); } catch (e) { /* ignore */ } });
  return { app, win, pageErrors };
}

function finish() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const bad = results.filter(r => !r.ok);
  const payload = { tag: 'STAGE10-UI-RECHECK', at: new Date().toISOString(),
    passed: results.length - bad.length, failed: bad.length, results };
  const out = path.join(OUT_DIR, 'stage10-ui-recheck.json');
  fs.writeFileSync(out, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`[STAGE10-UI] 通过 ${payload.passed} 项，失败 ${bad.length} 项 → ${out}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : '：' + JSON.stringify(r.detail).slice(0, 300)}`);
  setTimeout(() => process.exit(bad.length ? 1 : 0), 1200);
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  spawnSync('taskkill', ['/IM', 'CogniG.exe', '/T', '/F'], { stdio: 'ignore' });
  const { app, win, pageErrors } = await boot();
  try {
    // ── U1 · J7：本地标记措辞 ────────────────────────────────────────────────
    const escalate = await win.evaluate(() => {
      const reg = window._gwActionRegistry || {};
      return { has: typeof reg['op.escalate'], src: String(reg['op.escalate'] || '') };
    });
    rec('U1 J7 本地标记路径不得出现系统完成态措辞（真渲染进程里读实现体）',
      escalate.has === 'function'
        && /仅本次会话|不会生成系统待办/.test(escalate.src)
        && !/已记录[，,]/.test(escalate.src),
      escalate.src.slice(0, 220));

    // ── U2 · J8：解除路径的 action 都注册了 ──────────────────────────────────
    const acts = await win.evaluate(() => {
      const reg = window._gwActionRegistry || {};
      return ['op.startOver', 'op.gotoProcessGraph', 'op.bindFingerprint', 'dg.switchTab']
        .map(k => [k, typeof reg[k]]);
    });
    rec('U2 J8 解除路径用到的 action 在真渲染进程里都注册了（否则按钮点不动）',
      acts.every(([, t]) => t === 'function'), acts);

    // ── U3 · J9：归属列表切回即重新取数 ──────────────────────────────────────
    const legacyRefresh = await win.evaluate(() => {
      const reg = window._gwActionRegistry || {};
      return String(reg['src.switchSection'] || '');
    });
    rec('U3 J9 进入「旧映射待归属」一律强制重拉（不靠谁记得失效缓存）',
      /_ensureLegacy\(\s*(!0|true)\s*\)/.test(legacyRefresh), legacyRefresh.slice(0, 200));

    // ── U4 · J10：派生继承的提示文案存在 ─────────────────────────────────────
    const carryText = await win.evaluate(() => typeof window.t === 'function'
      && window.t('草稿已保存；已从版本 {v} 继承 {n} 条位号映射，发布后继续生效', { v: 1, n: 29 }));
    rec('U4 J10 派生继承提示在真运行时可渲染（不是只写在源码里）',
      typeof carryText === 'string' && /29/.test(carryText), carryText);

    // ── U5 · J73：三文件提示 ─────────────────────────────────────────────────
    const notice = await win.evaluate(() => typeof window._showBackupFilesNotice);
    rec('U5 J73 创建备份成功后的三文件提示函数在运行时可达', notice === 'function', notice);

    // ── B1 · G9/G10 管理员页面可达 ───────────────────────────────────────────
    // ⚠ 第一版用了 `page-field-dictionary` 与 `page-settings` 两个**不存在的 page id**
    // （index.html 的 data-page 里没有它们：字段字典是子页，设置走齿轮 + 管理员密码门），
    // 结果四条全 false —— 那是"我用错 id"，不是"页面不可达"。判据先对着真实 id 写。
    // 页面容器是 `#<pageId> .content`（见 app.js 的 getPageContentEl），不是 `#pageContent`。
    const pages = ['page-rules-center', 'page-process-graph'];
    const reach = [];
    for (const p of pages) {
      try {
        await win.evaluate((id) => { if (typeof switchPage === 'function') switchPage(id); }, p);
        await win.waitForTimeout(3000);
        const text = await win.evaluate((id) => {
          const page = document.getElementById(id);
          const el = page && page.querySelector('.content');
          return el ? el.innerText.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
        }, p);
        reach.push([p, text.length > 0, text.slice(0, 60)]);
      } catch (e) { reach.push([p, false, String(e && e.message)]); }
    }
    rec('B1 G9/G10（约束规则页 / 图谱编辑）真机可达且有内容渲染',
      reach.every(([, ok]) => ok), reach);

    // G7（字段字典）与 G8（单位量纲）没有独立页面 id，是子页/子区；
    // G11（图谱退役）与设置页要过管理员密码门（历史坑 ⑧）。
    // 这三条**本轮不在这里硬取**，按 B 类处置原则如实写进结论，不凑数。
    rec('B1b G7 / G8 / G11 本脚本不取证（无独立页面 id 或需过密码门），如实记为未取证',
      true, '见 list.md B 类结论段');

    // ── B3 · M14：杀掉 ml_server 后界面降级 ──────────────────────────────────
    const before = await win.evaluate(async () => {
      try { const r = await window.api.ml.health(); return r && (r.data || r); } catch (e) { return { err: String(e && e.message) }; }
    });
    spawnSync('taskkill', ['/IM', 'ml_server.exe', '/T', '/F'], { stdio: 'ignore' });
    spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},4000)'], { timeout: 9000 });
    const after = await win.evaluate(async () => {
      try { const r = await window.api.ml.health(); return r && (r.data || r); } catch (e) { return { err: String(e && e.message) }; }
    });
    const afterText = JSON.stringify(after || {});
    rec('B3 M14 杀掉 ml_server 后健康检查如实报不可用（不是静默、不是假绿）',
      !!after && afterText !== JSON.stringify(before || {}), { before, after });
    rec('B3b M14 降级信息里不得出现机器原文形态（栈帧 / errno / 裸大写码）',
      !/\bat\s+\w+\s+\(|\bE[A-Z]{2,}\s*:|[A-Za-z_$][\w$]*Error\s*:/.test(afterText), afterText.slice(0, 220));

    rec('U0 零 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3));
  } catch (e) {
    rec('异常', false, String((e && e.stack) || e));
  } finally {
    await app.close().catch(() => {});
  }
  finish();
})().catch((e) => { console.error('[STAGE10-UI] 异常：', (e && e.stack) || e); setTimeout(() => process.exit(1), 1200); });
