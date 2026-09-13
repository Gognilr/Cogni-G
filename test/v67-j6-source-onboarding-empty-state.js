'use strict';
/**
 * TC67-J6-SOURCE-ONBOARDING-WIZARD · 空态下「登记新来源」向导必须可达（真机）
 *
 * ── 这道门守的是什么 ───────────────────────────────────────────────────────
 * 守的**能力**是：「一条来源档案都没有时，仍然能把第一条建出来」。
 * 不是守某个函数怎么写——所以断言落在"点完按钮后向导表单在不在 DOM 里"，
 * 而不是"某行代码长什么样"。
 *
 * ── 为什么必须真机 ─────────────────────────────────────────────────────────
 * V6.7 J6 的现场表现是：按钮点了**完全没反应**——action 正常触发、无 pageerror、
 * 无 console.error、`_paint()` 也工作正常（同模块的 `src.switchSection` 能切）。
 * 静态读码三次都推断错了方向（先猜 `_wizardHtml()` 抛错、再猜 `_container` stale），
 * 真因只有真机点一次才暴露：`_profilesSectionHtml()` 在 `if (!_profiles.length)`
 * 分支**提前 return 空态**，`_wizardOpen` 根本不被检查。
 *
 * ── 为什么带语料的库永远测不出来 ───────────────────────────────────────────
 * 该向导的唯一用途就是创建**第一条**来源档案；一旦库里有了任意一条，按钮立刻正常。
 * 也就是说它**恰恰只在唯一需要它的时刻失效**。随包演示语料里来源档案早已存在，
 * 这条路径从未被正面走过——本门因此必须从**空库**起。
 *
 * 影响面（当年的现场后果）：PRODUCTION 下导入 DCS 时序文件时，位号会因
 * 「没有命中已审批来源档案」被整批阻断，而解除阻断的正规前置就是登记来源档案。
 * 按钮不工作 ⇒ 新客户永远导不进第一份数据。
 */

const { _electron } = require('playwright');
const os = require('os');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const ADMIN = { displayName: 'J6门管理员', username: 'j6gate', password: 'J6@gate12345' };

const C = { reset: '\x1b[0m', bold: '\x1b[1m', green: '\x1b[32m', red: '\x1b[31m', gray: '\x1b[90m' };
const failures = [];
let checks = 0;
function ok(msg) { checks++; console.log(`  ${C.green}✓${C.reset} ${C.gray}${msg}${C.reset}`); }
function bad(msg) { checks++; failures.push(msg); console.log(`  ${C.red}✗ ${msg}${C.reset}`); }
function assert(cond, msg) { cond ? ok(msg) : bad(msg); }

function withTimeout(promise, ms, label) {
  let timer;
  const to = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} 超时（${ms}ms）`)), ms); });
  return Promise.race([promise, to]).finally(() => clearTimeout(timer));
}

/**
 * 静态前置：空态分支必须把向导接上。
 * 真机断言是主判据，这条是"改坏了立刻知道"的快速信号，二者缺一不可——
 * 只有静态断言会被"换个写法绕过"，只有真机断言则定位慢。
 */
function staticCheck() {
  const src = fs.readFileSync(
    path.join(ROOT, 'src/renderer/pages/data-gateway/source-onboarding-studio.js'), 'utf8');
  const m = /if \(!_profiles\.length\) \{([\s\S]*?)\n    \}/.exec(src);
  assert(!!m, 'J6-1 能定位到 _profilesSectionHtml 的空态分支（定位不到说明结构变了，需重写本门）');
  if (m) {
    assert(/_wizardOpen/.test(m[1]) && /_wizardHtml\(\)/.test(m[1]),
      'J6-2 空态分支内必须渲染向导（含 _wizardOpen 与 _wizardHtml()）——否则"第一条档案"永远建不出来');
  }
}

(async () => {
  console.log(`${C.bold}TC67-J6-SOURCE-ONBOARDING-WIZARD · 空态下登记新来源向导可达${C.reset}`);
  staticCheck();

  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gzt-j6-gate-'));
  const pageErrors = [];
  let app = null;
  try {
    app = await withTimeout(_electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    }), 90000, 'Electron 启动');

    const win = await withTimeout(app.firstWindow(), 90000, '首个渲染窗口');
    win.on('pageerror', (e) => pageErrors.push(String((e && e.stack) || e)));
    win.on('dialog', (d) => { d.dismiss().catch(() => {}); });

    await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 90000 });
    await win.fill('#initDisplayName', ADMIN.displayName);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
    await win.click('#authSubmitBtn');
    await win.waitForFunction(() => {
      const hidden = (el) => !el || getComputedStyle(el).display === 'none' || el.style.display === 'none';
      return hidden(document.getElementById('authOverlay')) && hidden(document.getElementById('startupOverlay'));
    }, null, { timeout: 90000 });
    await win.waitForTimeout(1200);
    try { await win.click('button:has-text("跳过本向导")', { timeout: 3000 }); } catch { /* 未弹出即跳过 */ }

    await win.evaluate(() => window.switchPage('page-data-gateway'));
    await win.waitForTimeout(1800);
    try { await win.click('text=高级数据工具', { timeout: 6000 }); } catch { /* 已展开 */ }
    await win.waitForTimeout(1000);
    await win.click('text=数据源接入配置', { timeout: 10000 });
    await win.waitForTimeout(2200);

    // 前置：确认确实处于"零来源档案"的空态——这正是缺陷触发条件，
    // 若此处已有档案，本门测的就不是要守的那件事了。
    const emptyState = await win.evaluate(() => document.body.innerText.indexOf('尚未登记任何来源档案') >= 0);
    assert(emptyState, 'J6-3 前置：当前确实是零来源档案的空态（本缺陷只在此状态触发）');

    const btn = await win.$('[data-action="src.openWizardCreate"]');
    assert(!!btn, 'J6-4 空态下「登记新来源」按钮存在');

    const before = await win.evaluate(() => document.body.innerHTML.length);
    if (btn) await btn.click();
    await win.waitForTimeout(2000);

    const after = await win.evaluate(() => ({
      len: document.body.innerHTML.length,
      wizard: !!document.getElementById('srcSourceSystemCode'),
      saveBtn: !!document.querySelector('[data-action="src.saveDraft"]'),
    }));

    assert(after.wizard,
      `J6-5 点击后向导表单必须出现（#srcSourceSystemCode）——实测 ${after.wizard ? '出现' : '未出现'}，`
      + `innerHTML ${before} → ${after.len}`);
    assert(after.saveBtn, 'J6-6 向导的「保存草稿」动作按钮必须可达（光有输入框但没有提交入口等于死路）');
    assert(after.len !== before, 'J6-7 点击后 DOM 必须真实变化（长度不变＝渲染分支没走到，正是 J6 的原始现象）');
    assert(pageErrors.length === 0, `J6-8 全程无 pageerror（实测 ${pageErrors.length} 条）`);
  } catch (e) {
    bad(`执行异常：${(e && e.message) || e}`);
    pageErrors.forEach((p) => console.log(`  ${C.gray}pageerror: ${p}${C.reset}`));
  } finally {
    if (app) { try { await app.close(); } catch { /* 关闭失败不改变结论 */ } }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* 清理失败不改变结论 */ }
  }

  console.log('\n' + '='.repeat(72));
  if (failures.length) {
    console.log(`${C.red}${C.bold}TC67-J6-SOURCE-ONBOARDING-WIZARD 失败：${failures.length} / ${checks} 项${C.reset}`);
    failures.forEach((f, i) => console.log(`  ${C.red}${i + 1}. ${f}${C.reset}`));
    process.exit(1);
  }
  console.log(`${C.green}${C.bold}TC67-J6-SOURCE-ONBOARDING-WIZARD 通过：${checks} / ${checks} 项${C.reset}`);
  process.exit(0);
})();
