'use strict';
/**
 * V6.8 H11 · 普查门的渲染进程崩溃采集（TC68-H11）
 *
 * 背景：test:v68-z1-pg-button-census 在完整 verify 中偶发 `page.evaluate: Target crashed`，单跑通过，
 * 此前日志里没有渲染进程的退出原因。本门守住「采集本身」：
 *   ① 崩溃注入：真实 Electron 里强杀渲染进程（forcefullyCrashRenderer），探针必须采到 render-process-gone 的
 *      reason / exitCode，页面 crash 事件也被记录，assertNoRendererGone 必须抛错且错误里带 reason 与 exitCode——
 *      即普查门此时会红并打印原因，不会被吞成通过；
 *   ② 健康对照：没有崩溃时 assertNoRendererGone 不抛、进程内存快照含渲染进程与 GPU 进程信息；
 *   ③ R4「全屏后没有重新适应」的归因判据（视口 / 时序 / 未恢复）按三种形态各给一例；
 *   ④ 接线：pg 普查真的引用了探针与归因，且 R4 仍复用原阈值及有界完成等待。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { launchCensusApp, assertNoRendererGone, classifyRefit, formatCrashReport } = require('./helpers/ui-action-census');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
const ok = (cond, msg) => { assert(cond, msg); pass++; console.log('  ✓ ' + msg); };

async function main() {
  // ③ 归因判据
  const env = { rafMs: 30, visible: true, focused: true, innerW: 1280, innerH: 800, wrapW: 1280, wrapH: 800 };
  ok(/^视口/.test(classifyRefit([{ delayMs: 800, fit: 0.3, zoom: 1 }], { ...env, wrapW: 0 })), '③ 画布容器尺寸为 0 → 归因视口');
  ok(/^视口/.test(classifyRefit([{ delayMs: 800, fit: 0.3, zoom: 1 }], { ...env, wrapH: 2000 })), '③ 画布容器超出窗口 → 归因视口');
  const late = classifyRefit([{ delayMs: 800, fit: 0.63, zoom: 1 }, { delayMs: 1300, fit: 0.9, zoom: 1 }], { ...env, rafMs: 900 });
  ok(/^时序：1300ms/.test(late) && late.includes('900ms'), '③ 晚些时候恢复 → 归因时序，并带出 rAF 耗时');
  ok(/^未恢复/.test(classifyRefit([{ delayMs: 800, fit: 0.63, zoom: 1 }, { delayMs: 4300, fit: 0.63, zoom: 1 }], env)), '③ 始终不恢复 → 归因适应逻辑，不当作时序');
  ok(/^时序/.test(classifyRefit([{ delayMs: 800, fit: 0.2, zoom: 1 }, { delayMs: 2300, fit: 0.2, zoom: 1.5 }], env)), '③ 缩放被封顶（zoom≥1.49）也算已适应');

  // ④ 接线：不得放宽阈值
  const census = fs.readFileSync(path.join(ROOT, 'test/v68-z1-pg-button-census.js'), 'utf8');
  ok(/probe\.attachPage\(win\)/.test(census) && /await assertNoRendererGone\(probe\)/.test(census), '④ 普查接了页面 crash 采集与结尾的进程退出断言');
  ok(/catch \(e\) \{[\s\S]{0,200}probe\.format\(\)[\s\S]{0,120}throw e;/.test(census), '④ 普查异常路径打印退出原因后重新抛出（不吞）');
  const refit = require('./helpers/pg-fullscreen-refit');
  ok(refit.EXISTING_FIT_THRESHOLD === 0.85 && refit.ZOOM_CAP_THRESHOLD === 1.49, '④ R4 适应阈值仍是 0.85 / 1.49');
  ok(refit.DEFAULT_TIMEOUT_MS === 5000 && /await waitForPgFullscreenRefit\(win\)/.test(census) && /const full = refit.state/.test(census), '④ R4 经共享 helper 有界等待真实适应完成');
  ok(/if \(!refit.ready\)/.test(census) && /refit.elapsedMs/.test(census) && /full && full.wrapW/.test(census), '④ R4 超时仍失败并带最终时刻与视口诊断');

  // ① 崩溃注入 + ② 健康对照
  const { app, userData, probe } = await launchCensusApp({ label: 'v68-h11-probe', stubLicense: false });
  try {
    const win = await app.firstWindow();
    probe.attachPage(win);
    await win.waitForLoadState('domcontentloaded');
    await win.waitForTimeout(1500);

    await assertNoRendererGone(probe);
    ok(true, '② 健康对照：未崩溃时 assertNoRendererGone 不抛');
    await probe.sample();
    const snap = probe.samples[probe.samples.length - 1];
    ok(snap && snap.metrics.some(m => m.type === 'Tab') && snap.metrics.some(m => m.type === 'GPU') && snap.freeMB > 0, '② 内存快照含渲染进程(Tab)与 GPU 进程及系统空闲内存');

    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer(); });
    let gone = [];
    for (let i = 0; i < 50 && !gone.length; i++) { await new Promise(r => setTimeout(r, 200)); gone = await probe.gone(); }
    const g = gone.find(x => x.kind === 'render');
    ok(!!g, '① 注入崩溃后采到 render-process-gone');
    ok(typeof g.reason === 'string' && g.reason !== '' && g.reason !== 'clean-exit', `① 退出原因有值且非 clean-exit（reason=${g.reason}）`);
    ok(typeof g.exitCode === 'number', `① 采到 exitCode（${g.exitCode}）`);
    for (let i = 0; i < 25 && !probe.pageCrashes.length; i++) await new Promise(r => setTimeout(r, 200));
    ok(probe.pageCrashes.length >= 1, '① Playwright 页面 crash 事件也被记录');

    let thrown = null;
    try { await assertNoRendererGone(probe); } catch (e) { thrown = e; }
    ok(thrown && thrown.message.includes('reason=' + g.reason) && thrown.message.includes('exitCode=' + g.exitCode), '① 崩溃后 assertNoRendererGone 抛错，信息带 reason 与 exitCode（普查门会红并打印原因）');
    const text = formatCrashReport('t', [{ kind: 'child', type: 'GPU', reason: 'crashed', exitCode: 9 }], [], []);
    ok(/子进程退出：type=GPU reason=crashed exitCode=9/.test(text), '① 子进程（GPU）退出同样格式化出 reason / exitCode');
  } finally {
    probe.stop();
    try { await app.close(); } catch (e) { /* 渲染进程已被强杀，关闭可能报错 */ }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  console.log(`[TC68-H11] 通过（${pass} 条）`);
}

main().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
