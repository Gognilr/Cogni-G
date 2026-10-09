'use strict';
/**
 * 界面按钮普查引擎（V6.8 Z1）：从 v68-z1-pg-button-census.js 抽出，供各页面普查共用（工艺组态 / 模型治理 …）。
 *
 * 在真实 Electron 窗口里按「状态」收集可见的 <前缀>.* 控件逐个触发；触发后新出现的控件（弹层或原地展开）再下钻；
 * 每次触发后断言：无未捕获错误、无未处理的 Promise 拒绝、无「未注册 action」、无把内部错误漏给用户的提示、
 * 关闭弹层后不留遮罩。每个控件触发前都从状态起点重放父路径，保证它面对的是干净的前置状态。
 *
 * 页面特有的清理（如 DXF 预览条、管理菜单）经 beforeRestore 注入；状态构造留在各页面普查里。
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..', '..');
const LEAK_RE = /undefined|\bnull\b|NaN|\[object Object\]|is not a function|Cannot read|is not defined|未知错误/;
/** 破坏性：同一快照里排在最后触发。 */
const DEFAULT_DESTRUCTIVE_RE = /delete|Delete|remove|Remove|unbind|Unbind|endCycle|retire|Reset|Cancel/;
const isDestructive = name => DEFAULT_DESTRUCTIVE_RE.test(name);
/** 提交类按钮：触发前先把同一表单里的空输入填上测试值 */
const DEFAULT_SUBMIT_RE = /[sS]ave|[sS]ubmit|[aA]dd[A-Z]|[cC]onfirm|doStart|doConnect|[cC]reate[A-Z]|doAdd/;

/** 源码里渲染处出现过的 <prefix>.* action（gwAction('x.y') / gwAction.on('evt','x.y')）。 */
function declaredActions(prefix, sources) {
  const names = new Set();
  const esc = prefix.replace(/\./g, '\\.');
  const re = new RegExp(`gwAction(?:\\.on\\(\\s*'[a-z]+'\\s*,\\s*|\\(\\s*)'(${esc}[A-Za-z0-9_]+)'`, 'g');
  for (const rel of sources) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const m of src.matchAll(re)) names.add(m[1]);
  }
  return names;
}

/**
 * 启动被测应用：临时 userData、GZT_SMOKE、文件对话框桩（pickOpenFile(opts, fixtures) 返回路径或 null，只能用参数不能用闭包）、
 * 可选许可证门放行。
 */
async function launchCensusApp({ label, pickOpenFile, fixtures = {}, stubLicense = true, env = {} }) {
  const os = require('os');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), `cognig-${label}-`));
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
    cwd: ROOT,
    env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData, ...env },
  });
  const probe = await attachCrashProbe(app, label);
  const pickSource = pickOpenFile ? pickOpenFile.toString() : '() => null';
  await app.evaluate(({ dialog }, { src, fx }) => {
    // eslint-disable-next-line no-new-func
    const pick = new Function('return (' + src + ')')();
    dialog.showOpenDialog = async (a, b) => { const f = pick(b || a, fx); return f ? { canceled: false, filePaths: [f] } : { canceled: true, filePaths: [] }; };
    dialog.showSaveDialog = async () => ({ canceled: true, filePath: undefined });
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  }, { src: pickSource, fx: fixtures });
  if (stubLicense) {
    // 硬许可证门桩成放行（签名私钥不进仓库，许可证门本身由 v67-j5 / FEAT01 守护）
    const stubbed = await app.evaluate((_electronModule, distDir) => {
      const ls = process.mainModule.require(distDir + '/services/license-service').licenseService;
      ls.requireFeature = () => {};
      return typeof ls.requireFeature === 'function';
    }, path.join(ROOT, 'dist').replace(/\\/g, '/'));
    if (!stubbed) throw new Error('许可证门未能桩成放行');
  }
  return { app, userData, probe };
}

/**
 * H11：渲染进程 / 子进程退出原因采集。偶发 `Target crashed` 此前只有 Playwright 的一句话，没有退出原因与当时的内存。
 * 主进程侧登记 render-process-gone / child-process-gone（reason、exitCode），测试进程侧每 15 秒取一次进程内存快照
 * （含 GPU 进程）并保留最近 6 条；崩溃时一并打印。`assertNoRendererGone` 让「进程异常退出」不可能被吞成通过。
 */
async function attachCrashProbe(app, label) {
  await app.evaluate(({ app: eApp }) => {
    if (global.__cgGone) return;
    global.__cgGone = [];
    eApp.on('render-process-gone', (_e, wc, d) => {
      let url = ''; try { url = wc.getURL(); } catch (e) { /* 窗口已销毁 */ }
      global.__cgGone.push({ kind: 'render', reason: d.reason, exitCode: d.exitCode, url, at: Date.now() });
    });
    eApp.on('child-process-gone', (_e, d) => {
      global.__cgGone.push({ kind: 'child', type: d.type, name: d.name || '', reason: d.reason, exitCode: d.exitCode, at: Date.now() });
    });
  });
  const samples = [];
  const pageCrashes = [];
  let stopped = false;
  const sample = async () => {
    try {
      const snap = await Promise.race([
        app.evaluate(({ app: eApp }) => ({
          metrics: eApp.getAppMetrics().map(m => ({ type: m.type, pid: m.pid, workingSetMB: Math.round(m.memory.workingSetSize / 1024), privateMB: Math.round((m.memory.privateBytes || 0) / 1024) })),
          freeMB: Math.round(process.getSystemMemoryInfo().free / 1024),
          totalMB: Math.round(process.getSystemMemoryInfo().total / 1024),
        })),
        new Promise((_, rej) => setTimeout(() => rej(new Error('sample timeout')), 4000)),
      ]);
      snap.at = new Date().toISOString();
      samples.push(snap); if (samples.length > 6) samples.shift();
    } catch (e) { /* 进程已退出或正在关闭：采不到不影响门 */ }
  };
  const timer = setInterval(() => { if (!stopped) sample(); }, 15000);
  if (timer.unref) timer.unref();
  const gone = async () => {
    try {
      return await Promise.race([
        app.evaluate(() => (global.__cgGone || []).slice()),
        new Promise((_, rej) => setTimeout(() => rej(new Error('gone timeout')), 4000)),
      ]);
    } catch (e) { return [{ kind: 'main', reason: 'unreachable', exitCode: null, detail: String(e && e.message || e) }]; }
  };
  const probe = {
    label, samples, pageCrashes, gone, sample,
    attachPage(win) { win.on('crash', () => pageCrashes.push({ at: new Date().toISOString() })); },
    stop() { stopped = true; clearInterval(timer); },
    /** 人读的崩溃报告：每个退出事件的 reason / exitCode + 最近内存快照 */
    async format() {
      const g = await gone();
      await sample();
      return formatCrashReport(label, g, pageCrashes, samples);
    },
  };
  return probe;
}

function formatCrashReport(label, goneList, pageCrashes, samples) {
  const lines = [`[H11 崩溃采集 ${label}] 进程退出事件 ${goneList.length} 条，页面 crash 事件 ${(pageCrashes || []).length} 次`];
  for (const g of goneList) {
    lines.push(g.kind === 'render'
      ? `  渲染进程退出：reason=${g.reason} exitCode=${g.exitCode} url=${g.url || '-'}`
      : g.kind === 'child'
        ? `  子进程退出：type=${g.type}${g.name ? '(' + g.name + ')' : ''} reason=${g.reason} exitCode=${g.exitCode}`
        : `  主进程不可达：${g.detail || g.reason}`);
  }
  for (const s of (samples || []).slice(-3)) {
    const procs = s.metrics.map(m => `${m.type}#${m.pid}=${m.workingSetMB}MB`).join(' ');
    lines.push(`  内存快照 ${s.at}：系统空闲 ${s.freeMB}/${s.totalMB} MB；${procs}`);
  }
  return lines.join('\n');
}

/** 有任何异常的进程退出（reason 非 clean-exit）即抛错，错误信息带 reason / exitCode。 */
async function assertNoRendererGone(probe) {
  const g = (await probe.gone()).filter(x => x.reason !== 'clean-exit');
  if (g.length || probe.pageCrashes.length) {
    throw new Error('被测应用有进程异常退出（不得吞成通过）：\n' + await probe.format());
  }
}

/**
 * R4 全屏后「没有重新适应」的归因：把 800ms 处的失败与其后的复测序列、rAF 延迟、窗口 / 画布尺寸放在一起判。
 * series：[{ delayMs, fit, zoom }]；env：{ rafMs, visible, focused, innerW, innerH, wrapW, wrapH }。
 */
function classifyRefit(series, env, threshold = 0.85) {
  const ok = x => x.fit >= threshold || (x.zoom != null && x.zoom >= 1.49);
  if (!env || !(env.wrapW > 0) || !(env.wrapH > 0) || env.wrapW > env.innerW + 2 || env.wrapH > env.innerH + 2) {
    return '视口：画布容器尺寸为 0 或超出窗口（全屏铺满本身未完成）';
  }
  const recovered = (series || []).find(ok);
  if (recovered) {
    return `时序：${recovered.delayMs}ms 后才适应完成（rAF 两帧耗时 ${env.rafMs}ms，页面${env.visible ? '可见' : '不可见'}、${env.focused ? '有' : '无'}焦点）——重新适应晚于断言时点，属资源 / 调度压力`;
  }
  return `未恢复：直到最后一次复测仍不满足（rAF 两帧耗时 ${env.rafMs}ms）——不是时序，是适应逻辑或缩放封顶`;
}

/**
 * @param {object} o
 * @param {import('playwright').Page} o.win
 * @param {string} o.prefix           action 前缀，如 'pg.' / 'ml.'
 * @param {string} o.pageId           所属页面容器 id（恢复基态时确保在该页）
 * @param {string} o.adminPassword    二次验证框自动通过用的测试管理员密码
 * @param {Set<string>} [o.dispatchers]  派发型 action：同名不同参数是不同功能，按「名+参数+子动作」去重
 * @param {RegExp} [o.subAttrRe]      子动作属性名（如 /^data-pg-[a-z-]*action$/）
 * @param {Set<string>} [o.highRisk]  高危：普查中只记录路径，结束后由调用方单独触发
 * @param {Set<string>} [o.noDrill]   触发后不下钻（换状态类控件）
 * @param {Set<string>} [o.skip]      永不触发（会在本机产生副作用的控件，如起停 ML 进程）；须在调用方 NOT_REACHED 记账
 * @param {number} [o.maxDepth]
 * @param {boolean} [o.verbose]
 * @param {() => Promise<void>} [o.beforeRestore]  页面特有的残留清理
 * @param {RegExp} [o.submitRe]       提交类按钮（触发前自动填空输入），缺省沿用工艺组态普查口径
 * @param {RegExp} [o.destructiveRe]  破坏性按钮（同一快照里排最后）
 * @param {boolean} [o.answerConfirm] 公共确认框（app.executeConfirm）也代为确认，让动作走到真实请求（缺省不确认）
 */
function createCensusEngine(o) {
  const { win, prefix, pageId, adminPassword } = o;
  const dispatchers = o.dispatchers || new Set();
  const subAttrRe = o.subAttrRe || /^$/;
  const highRisk = o.highRisk || new Set();
  const noDrill = o.noDrill || new Set();
  const skip = o.skip || new Set();
  const answerConfirm = !!o.answerConfirm;
  const maxDepth = o.maxDepth == null ? 3 : o.maxDepth;
  const submitRe = o.submitRe || DEFAULT_SUBMIT_RE;
  const destructiveRe = o.destructiveRe || DEFAULT_DESTRUCTIVE_RE;
  const verbose = !!o.verbose;
  const failures = [];
  const clicked = new Map();
  const pageErrors = [];
  const consoleErrors = [];
  win.on('pageerror', e => pageErrors.push(String(e && e.message || e)));
  win.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });

  /** 记录：未处理的 Promise 拒绝、用户可见提示（登录后调用一次） */
  const instrument = async () => win.evaluate(() => {
    if (window.__pgc) return;
    window.__pgc = { rejections: [], toasts: [] };
    window.addEventListener('unhandledrejection', ev => {
      const r = ev.reason; window.__pgc.rejections.push(String(r && (r.stack || r.message) || r));
    });
    const orig = window.showToast;
    window.showToast = function (msg, type) { window.__pgc.toasts.push({ msg: String(msg), type: String(type || '') }); return orig.apply(this, arguments); };
  });

  const cleanModals = async () => {
    await win.evaluate(() => {
      try { if (typeof window.closeModal === 'function') window.closeModal(); } catch (e) { /* ignore */ }
      try { if (typeof window.closeDrawer === 'function') window.closeDrawer(); } catch (e) { /* ignore */ }
      document.querySelectorAll('dialog').forEach(d => { try { d.close && d.close(); } catch (e) { /* */ } try { d.remove(); } catch (e) { /* */ } });
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      // 右键菜单 / 管理菜单等浮层靠「下一次点击文档」收起：点一下空白，顺带消耗残留的一次性监听
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await win.waitForTimeout(150);
  };

  const fillCapability = async () => {
    const has = await win.evaluate(() => !!document.getElementById('capabilityPasswordInput'));
    if (!has) return false;
    await win.fill('#capabilityPasswordInput', adminPassword);
    await win.evaluate(() => document.getElementById('capabilitySubmitBtn').click());
    await win.waitForTimeout(600);
    return true;
  };

  const snapshotControls = async (scope) => win.evaluate(({ scopeSel, pfx, subSrc }) => {
    const subRe = new RegExp(subSrc);
    const roots = scopeSel ? Array.from(document.querySelectorAll(scopeSel)) : [document];
    const visible = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const out = [];
    const seen = new Set();
    roots.forEach(root => Array.from(root.querySelectorAll('[data-action^="' + pfx + '"]')).filter(visible).forEach(el => {
      if (seen.has(el)) return; seen.add(el);
      el.setAttribute('data-pgc-id', Math.random().toString(36).slice(2, 12));
      out.push({ id: el.getAttribute('data-pgc-id'), name: el.getAttribute('data-action'), args: el.getAttribute('data-action-args') || '', sub: Array.from(el.attributes).filter(a => subRe.test(a.name)).map(a => a.value).join('/'), event: el.getAttribute('data-action-event') || 'click', disabled: !!el.disabled, text: (el.textContent || el.value || '').trim().slice(0, 30) });
    }));
    return out;
  }, { scopeSel: scope || null, pfx: prefix, subSrc: subAttrRe.source });

  const modalOpen = async () => win.evaluate(() => {
    const vis = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
    return Array.from(document.querySelectorAll('#globalModal, .modal-overlay, dialog[open], .gw-drawer-overlay, .drawer-overlay')).some(vis);
  });

  const drain = async () => win.evaluate(() => ({ rejections: window.__pgc.rejections.splice(0), toasts: window.__pgc.toasts.splice(0) }));

  const fire = async (ctl) => win.evaluate(({ c, submitSrc }) => {
    const el = document.querySelector('[data-pgc-id="' + c.id + '"]');
    if (!el) return 'gone';
    // 提交类按钮：先把同一表单容器里的空输入填上测试值，走到真实写入的成功路径（只测校验提示没有意义）
    if (new RegExp(submitSrc).test(c.name)) {
      const vis = n => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      // 表单范围＝离按钮最近的、内含空输入框的祖先（一屏有多组同构的新增行，不能按类名取大容器）
      const emptyInputs = n => Array.from(n.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=password]), textarea')).some(i => vis(i) && !i.readOnly && !i.disabled && !String(i.value || '').trim());
      let box = el.parentElement;
      for (let up = 0; box && up < 8 && !emptyInputs(box); up++) box = box.parentElement;
      window.__pgcSeq = (window.__pgcSeq || 0) + 1;
      const seq = window.__pgcSeq;
      if (box) {
        box.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea').forEach(inp => {
          if (!vis(inp) || inp.readOnly || inp.disabled || String(inp.value || '').trim()) return;
          if (inp.type === 'number') inp.value = '1';
          else if (inp.type === 'password') return;
          else if (/code|Code|CODE/.test(inp.id + ' ' + (inp.name || ''))) inp.value = 'PGC' + seq;
          else inp.value = '普查' + seq;
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        });
        box.querySelectorAll('select').forEach(sel => {
          if (!vis(sel) || sel.disabled || sel.value) return;
          const opt = Array.from(sel.options).find(op => op.value && !op.disabled);
          if (opt) { sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true })); }
        });
      }
    }
    if (c.event === 'click') { el.click(); return 'ok'; }
    if (c.event === 'change') {
      if (el.tagName === 'SELECT' && el.options.length) {
        const next = Array.from(el.options).findIndex((op, i) => i !== el.selectedIndex && !op.disabled);
        if (next >= 0) el.selectedIndex = next;
      } else if (el.type === 'checkbox' || el.type === 'radio') { el.checked = !el.checked; }
      else { el.value = el.value || '1'; }
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return 'ok';
    }
    if (c.event === 'input') { el.value = 'a'; el.dispatchEvent(new Event('input', { bubbles: true })); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); return 'ok'; }
    el.dispatchEvent(new Event(c.event, { bubbles: true }));
    return 'ok';
  }, { c: ctl, submitSrc: submitRe.source });

  const seenKeys = new Set();
  const keyOf = c => dispatchers.has(c.name) ? c.name + '|' + c.args + '|' + c.sub : c.name;
  const highRiskPaths = new Map();   // name -> { stateName, enter, pathKeys }

  // 公共输入框（重命名 / 目标输入等，app.* 按钮）：填测试文本并确认，让动作走完
  const answerPrompt = async () => win.evaluate(() => {
    const inp = document.getElementById('promptModalInput');
    const ok = document.querySelector('[data-action="app.executePrompt"]');
    if (!inp || !ok || !inp.getBoundingClientRect().width) return false;
    inp.value = '普查输入'; ok.click(); return true;
  });
  const checkAfter = async (label, beforeErrCount, beforeConsole) => {
    await win.waitForTimeout(350);
    for (let i = 0; i < 4 && await fillCapability(); i++) { /* 连续的二次验证 */ }
    if (await answerPrompt()) { await win.waitForTimeout(600); for (let i = 0; i < 3 && await fillCapability(); i++) { /* */ } }
    if (answerConfirm && await win.evaluate(() => { const ok = Array.from(document.querySelectorAll('[data-action="app.executeConfirm"]')).find(b => b.getBoundingClientRect().width > 0); if (ok) { ok.click(); return true; } return false; })) {
      await win.waitForTimeout(800); for (let i = 0; i < 3 && await fillCapability(); i++) { /* */ }
    }
    const d = await drain();
    const newPageErr = pageErrors.slice(beforeErrCount);
    const newConsole = consoleErrors.slice(beforeConsole).filter(t => /\[gwAction\]/.test(t));
    if (newPageErr.length) failures.push(`${label}：未捕获错误 ${newPageErr.join(' | ')}`);
    if (d.rejections.length) failures.push(`${label}：未处理的 Promise 拒绝 ${d.rejections.map(r => r.split('\n')[0]).join(' | ')}`);
    if (newConsole.length) failures.push(`${label}：${newConsole.join(' | ')}`);
    for (const tst of d.toasts) if (LEAK_RE.test(tst.msg)) failures.push(`${label}：提示把内部错误漏给了用户「${tst.msg.slice(0, 120)}」`);
    if (verbose) console.log('   ·', label, d.toasts.map(t => `[${t.type}]${t.msg.slice(0, 60)}`).join(' '));
    return d.toasts;
  };

  const restoreBase = async (enter) => {
    await cleanModals();
    if (o.beforeRestore) await o.beforeRestore();
    const onPage = await win.evaluate((id) => { const p = document.getElementById(id); return !!p && p.classList.contains('active'); }, pageId);
    if (!onPage) {
      await win.evaluate((id) => window.switchPage(id), pageId);
      await win.waitForTimeout(800);
    }
    if (await modalOpen()) {
      await cleanModals();
      if (await modalOpen()) failures.push('恢复基态后仍有关不掉的遮罩/弹层');
    }
    if (enter) await enter();
  };

  /** 回到状态并按路径依次触发父控件；任一父控件找不到即返回 false。 */
  const replay = async (enter, pathKeys) => {
    await restoreBase(enter);
    for (const k of pathKeys) {
      const snap = await snapshotControls(null);
      const c = snap.find(x => keyOf(x) === k && !x.disabled) || snap.find(x => keyOf(x) === k);
      if (!c) return false;
      await drain();
      await fire(c);
      await win.waitForTimeout(450);
      for (let i = 0; i < 3 && await fillCapability(); i++) { /* */ }
    }
    await drain();
    return true;
  };

  // 上次触发只得到警告/错误提示（前置条件不满足）的控件，允许在后续状态各重试一次
  const retryable = new Set();
  const crawlLevel = async (stateName, enter, scope, pathKeys, parentBefore, triedHere) => {
    if (!(await replay(enter, pathKeys))) return;
    let candidates = await snapshotControls(pathKeys.length ? null : scope);
    if (parentBefore) candidates = candidates.filter(c => !parentBefore.has(keyOf(c)));
    for (const c of candidates) {
      if (highRisk.has(c.name) && !highRiskPaths.has(c.name)) highRiskPaths.set(c.name, { stateName, enter, pathKeys });
    }
    candidates = candidates.filter(c => !highRisk.has(c.name) && !skip.has(c.name));
    candidates.sort((a, b) => Number(destructiveRe.test(a.name)) - Number(destructiveRe.test(b.name)));
    for (const c of candidates) {
      const key = keyOf(c);
      if (triedHere.has(key)) continue;
      if (seenKeys.has(key) && !retryable.has(key)) continue;
      triedHere.add(key);
      seenKeys.add(key);
      if (!(await replay(enter, pathKeys))) break;
      const pre = await snapshotControls(null);
      const preKeys = new Set(pre.map(keyOf));
      // 同键多实例（如翻页的「‹」「›」共用 name）：优先取可点的那个，否则第 0 页禁用的「‹」会把「›」一起挡掉
      const fresh = pre.find(x => keyOf(x) === key && !x.disabled) || pre.find(x => keyOf(x) === key);
      if (!fresh) { seenKeys.delete(key); continue; }
      // 禁用态的按钮点了什么都不发生——不算覆盖，也不占去重位，留给前置条件满足的后续状态
      if (fresh.disabled) { seenKeys.delete(key); triedHere.delete(key); continue; }
      const label = `[${stateName}${pathKeys.length ? ' → ' + pathKeys.join(' → ') : ''}] ${c.name}${c.args ? ' ' + c.args.slice(0, 40) : ''}「${c.text}」`;
      const e0 = pageErrors.length, c0 = consoleErrors.length;
      if ((await fire(fresh)) !== 'ok') { seenKeys.delete(key); continue; }
      clicked.set(c.name, (clicked.get(c.name) || 0) + 1);
      const toasts = await checkAfter(label, e0, c0);
      if (toasts.some(t => t.type === 'warning' || t.type === 'error' || /^请先/.test(t.msg || ''))) retryable.add(key); else retryable.delete(key);
      if (pathKeys.length < maxDepth && !noDrill.has(c.name)) {
        const post = await snapshotControls(null);
        const appeared = post.some(x => !preKeys.has(keyOf(x)) && (!seenKeys.has(keyOf(x)) || highRisk.has(x.name)));
        if (appeared) await crawlLevel(stateName, enter, scope, pathKeys.concat([key]), preKeys, triedHere);
      }
    }
  };
  const crawl = (stateName, enter, scope) => crawlLevel(stateName, enter, scope, [], null, new Set());

  const clickIfVisible = async (action) => {
    await win.evaluate((a) => {
      const el = Array.from(document.querySelectorAll('[data-action="' + a + '"]')).find(e => e.getBoundingClientRect().width > 0);
      if (el) el.click();
    }, action);
    await win.waitForTimeout(450);
  };

  /** 高危操作：普查末尾按记录的路径单独触发 */
  const runHighRisk = async () => {
    for (const name of highRisk) {
      const found = highRiskPaths.get(name);
      if (!found) continue;
      if (!(await replay(found.enter, found.pathKeys))) { failures.push(`[高危] ${name}：记录的路径无法重放`); continue; }
      const ctl = (await snapshotControls(null)).find(c => c.name === name);
      if (!ctl) { failures.push(`[高危] ${name}：重放后控件不在`); continue; }
      const e0 = pageErrors.length, c0 = consoleErrors.length;
      await fire(ctl);
      clicked.set(name, (clicked.get(name) || 0) + 1);
      await checkAfter(`[高危·${found.stateName}] ${name}`, e0, c0);
    }
  };

  /** 覆盖率：声明的 action 必须全被触发或在 notReached 里写明原因；排除表不得过期 */
  const coverage = (declared, notReached, tag) => {
    const notClicked = [...declared].filter(n => !clicked.has(n) && !notReached[n]).sort();
    const staleExclusions = Object.keys(notReached).filter(n => clicked.has(n) || !declared.has(n));
    console.log(`\n[${tag}] 声明 ${declared.size} · 触发 ${[...declared].filter(n => clicked.has(n)).length} · 排除 ${Object.keys(notReached).length} · 未覆盖 ${notClicked.length}`);
    if (notClicked.length) failures.push(`以下 ${prefix}* 未被触发，且不在 NOT_REACHED：\n     ${notClicked.join('\n     ')}`);
    if (staleExclusions.length) failures.push(`NOT_REACHED 里这些条目已过期（已被触发或已不存在），请删除：${staleExclusions.join(', ')}`);
  };

  return {
    failures, clicked, pageErrors, consoleErrors, seenKeys, highRiskPaths,
    instrument, cleanModals, fillCapability, snapshotControls, modalOpen, drain, fire, keyOf,
    answerPrompt, checkAfter, restoreBase, replay, crawl, clickIfVisible, runHighRisk, coverage,
  };
}

module.exports = { ROOT, LEAK_RE, isDestructive, DEFAULT_SUBMIT_RE, DEFAULT_DESTRUCTIVE_RE, declaredActions, launchCensusApp, createCensusEngine, attachCrashProbe, formatCrashReport, assertNoRendererGone, classifyRefit };
