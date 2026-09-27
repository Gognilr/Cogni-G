'use strict';

/**
 * V6.4 B1 · TC64-MODEL-DEFAULT：默认模型设置链路的真实 IPC 反例门。
 *
 * 背景——负责人报的现象是「更改默认模型后提示已设置为默认，原先默认的模型不改变」。
 * 实机审计里连续三条 `capability_rejected {"op":"model.activate"}` 给出了确切原因，
 * 而它是**两个独立缺陷叠加**的结果：
 *   ①`src/main/preload.ts` 的 `model.setDefaultProvider` 桥接**没有 capabilityToken 形参**，
 *     handler 侧的 `consumeCapabilityOrErr` 拿到的永远是 undefined → 该通道 100% 被拒；
 *   ②渲染层用 `ok === false` 判失败，而失败时拿到的是 `IpcResult` **对象**
 *     （`{ok:false,errorCode,…}`），对象永远不等于 `false` → 必定落进成功分支。
 * 单修任何一个都不够：只修 ① 会让用户在真失败时仍看到「已设为默认」；
 * 只修 ② 会把假成功换成"每次都报错"。
 *
 * 本门必须从**真实 IPC** 发起（渲染进程 → preload → handler → service），
 * 夹具直接调 service 或直接写 `app_settings` 一律不算（V6.3 S4~S6 的教训）。
 *
 * 用法：node test/v64-b1-model-default.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const ADMIN = { displayName: 'B1 门管理员', username: 'b1admin', password: 'B1Gate@12345' };

const checks = [];
function check(name, fn) {
  try { fn(); checks.push({ name, ok: true }); }
  catch (error) { checks.push({ name, ok: false, error: String(error && error.message || error) }); }
}

async function main() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v64-b1-'));
  let app;
  try {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${userData}`, '.'],
      cwd: ROOT,
      env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
    });
    const win = await app.firstWindow();
    const pageErrors = [];
    win.on('pageerror', error => pageErrors.push(String(error && error.message || error)));

    await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 40000 });
    await win.fill('#initDisplayName', ADMIN.displayName);
    await win.fill('#initUsername', ADMIN.username);
    await win.fill('#initPassword', ADMIN.password);
    await win.fill('#initPasswordConfirm', ADMIN.password);
    await win.click('#authSubmitBtn');
    await win.waitForFunction(() => {
      const hidden = (id) => { const node = document.getElementById(id); return !node || getComputedStyle(node).display === 'none' || getComputedStyle(node).visibility === 'hidden'; };
      return hidden('authOverlay') && hidden('startupOverlay');
      // waitForFunction(fn, arg, options)：options 放第 2 位会被当作 arg，超时回落默认 30s。
    }, undefined, { timeout: 40000 });

    // ── 取一个当前不是默认的 provider 作为目标 ──────────────────────────────
    const target = await win.evaluate(async () => {
      const providers = await window.api.model.listProviders();
      const before = providers.find(p => p.is_default) || null;
      // V6.8 Z1：「设为默认」即激活——只有可用的 provider（本地，或已配 Key 的云端）才能设默认，
      // 且设完必须处于启用状态。正例取一个未启用的本地预设（逼出「顺带启用」这条路径），
      // 反例取一个未配 Key 的云端预设。
      const candidate = providers.find(p => !p.is_default && p.provider_type === 'local' && !p.enabled)
        || providers.find(p => !p.is_default && p.provider_type === 'local') || null;
      const unusable = providers.find(p => !p.is_default && p.provider_type === 'cloud' && !p.enabled && !p.api_key_configured) || null;
      return {
        beforeDefaultId: before ? before.id : null,
        candidateId: candidate ? candidate.id : null,
        candidateEnabledBefore: candidate ? !!candidate.enabled : null,
        unusableId: unusable ? unusable.id : null,
        total: providers.length,
      };
    });
    assert(target.candidateId, '预设 provider 中必须存在一个非默认项才能验证切换');

    // ── 反例①：不带 capability token 调用，必须被拒且默认模型不得变化 ────────
    const noToken = await win.evaluate(async (id) => {
      const res = await window.api.model.setDefaultProvider(id);
      const providers = await window.api.model.listProviders();
      return {
        res,
        resIsStrictFalse: res === false,
        resDotOkIsFalse: !!(res && typeof res === 'object' && res.ok === false),
        defaultIdAfter: (providers.find(p => p.is_default) || {}).id || null,
      };
    }, target.candidateId);

    check('不带 token 调用 setDefaultProvider 必须返回失败', () => {
      assert.strictEqual(noToken.resDotOkIsFalse, true, `期望 IpcResult 失败对象，实得 ${JSON.stringify(noToken.res)}`);
      assert.strictEqual(noToken.res.errorCode, 'CAPABILITY_REQUIRED', `期望 CAPABILITY_REQUIRED，实得 ${noToken.res.errorCode}`);
    });
    check('被拒时默认模型不得发生变化', () => {
      assert.strictEqual(noToken.defaultIdAfter, target.beforeDefaultId,
        `默认模型在被拒后仍被改动：${target.beforeDefaultId} → ${noToken.defaultIdAfter}`);
    });
    // 这一条锁住的正是"假成功"的成因本身：旧判据 `x === false` 对失败对象恒为 false。
    // 只要该断言成立，任何回退到 `=== false` 判据的改动都会重新产生假成功。
    check('失败对象不等于 false —— 旧判据 `x === false` 必然误判为成功', () => {
      assert.strictEqual(noToken.resIsStrictFalse, false);
    });

    // ── 反例②：渲染层在该失败响应下不得出现「已设为默认」 ─────────────────
    const toastText = await win.evaluate(async (id) => {
      const seen = [];
      const originalToast = window.showToast;
      // 拦截 toast 只为取证文案，不改变调用路径：window.setDefaultProvider 仍走
      // 真实的 requestCapabilityToken → IPC。此处让二次验证弹窗被用户"取消"，
      // 覆盖"用户放弃验证"这条路径必须既不提示成功、也不误报失败。
      window.showToast = (msg, level) => { seen.push({ msg: String(msg), level: String(level || '') }); };
      const originalRequest = window.requestCapabilityToken;
      window.requestCapabilityToken = async () => null;
      try { await window.setDefaultProvider(id); }
      finally { window.showToast = originalToast; window.requestCapabilityToken = originalRequest; }
      return seen;
    }, target.candidateId);
    check('用户取消二次验证时不得提示「已设为默认」', () => {
      const claimed = toastText.filter(x => x.msg.includes('已设为默认'));
      assert.strictEqual(claimed.length, 0, `不应出现成功提示，实得 ${JSON.stringify(toastText)}`);
    });

    // ── 正例：走完二次验证后新旧 provider 的 is_default 正确翻转 ─────────────
    const withToken = await win.evaluate(async ({ id, password }) => {
      const capability = await window.api.auth.requestCapability(password, 'model.activate');
      const token = capability && capability.ok && capability.data ? capability.data.token : null;
      if (!token) return { token: null, capability };
      const res = await window.api.model.setDefaultProvider(id, token);
      const providers = await window.api.model.listProviders();
      return {
        token: '(已获取)',
        res,
        defaultIdAfter: (providers.find(p => p.is_default) || {}).id || null,
        defaultCount: providers.filter(p => p.is_default).length,
        newDefaultEnabled: !!(providers.find(p => p.id === id) || {}).enabled,
      };
    }, { id: target.candidateId, password: ADMIN.password });

    check('二次验证可取得 model.activate token', () => {
      assert(withToken.token, `未取得 token：${JSON.stringify(withToken.capability)}`);
    });
    check('带 token 调用必须成功', () => {
      assert(withToken.res && withToken.res.ok === true, `期望 ipcOk，实得 ${JSON.stringify(withToken.res)}`);
    });
    check('新 provider 成为默认', () => {
      assert.strictEqual(withToken.defaultIdAfter, target.candidateId);
    });
    check('旧默认被摘掉，全局只剩一个默认', () => {
      assert.strictEqual(withToken.defaultCount, 1, `默认 provider 数量应为 1，实得 ${withToken.defaultCount}`);
    });
    check('夹具逼出了「设默认前未启用」的路径', () => {
      assert.strictEqual(target.candidateEnabledBefore, false, '候选 provider 设默认前已是启用状态，下一条断言恒真');
    });
    check('设为默认的 provider 同时处于启用状态（不留「默认却未启用」）', () => {
      assert.strictEqual(withToken.newDefaultEnabled, true, '设默认后 provider 仍未启用，选模型时会报「暂无已启用的大模型」');
    });

    // ── 反例③：未配 Key 的云端 provider 不能被设为默认，默认不得变化 ─────────
    const unusable = await win.evaluate(async ({ id, password }) => {
      const capability = await window.api.auth.requestCapability(password, 'model.activate');
      const token = capability && capability.ok && capability.data ? capability.data.token : null;
      if (!token) return { token: null, capability };
      const res = await window.api.model.setDefaultProvider(id, token);
      const providers = await window.api.model.listProviders();
      return {
        token: '(已获取)',
        res,
        defaultIdAfter: (providers.find(p => p.is_default) || {}).id || null,
        targetEnabled: !!(providers.find(p => p.id === id) || {}).enabled,
      };
    }, { id: target.unusableId, password: ADMIN.password });
    check('未配 Key 的云端 provider 设默认被拒（PROVIDER_NOT_ACTIVATABLE）', () => {
      assert(target.unusableId, '预设中必须存在一个未配 Key 的云端 provider');
      assert(unusable.res && unusable.res.ok === false, `期望失败对象，实得 ${JSON.stringify(unusable.res)}`);
      assert.strictEqual(unusable.res.errorCode, 'PROVIDER_NOT_ACTIVATABLE');
    });
    check('被拒后默认仍是上一步设定的 provider，且目标未被启用', () => {
      assert.strictEqual(unusable.defaultIdAfter, target.candidateId);
      assert.strictEqual(unusable.targetEnabled, false);
    });

    // ── 审计：成功路径必须留痕（策略表早已声明该动作码，此前从未写过）────────
    const audit = await app.evaluate(({ app: electronApp }) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const nodePath = req('path');
      const db = req(nodePath.join(electronApp.getAppPath(), 'dist', 'main', 'database')).getDatabase();
      return {
        activated: db.prepare("SELECT detail_json FROM audit_logs WHERE action_code='MODEL_PROVIDER_ACTIVATED' ORDER BY id DESC LIMIT 1").get() || null,
        rejected: db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action_code='capability_rejected' AND detail_json LIKE '%model.activate%'").get(),
      };
    });
    check('成功切换写入 MODEL_PROVIDER_ACTIVATED 审计', () => {
      assert(audit.activated, '未找到 MODEL_PROVIDER_ACTIVATED 审计行');
      assert(String(audit.activated.detail_json).includes(target.candidateId),
        `审计未记录目标 provider：${audit.activated.detail_json}`);
    });
    check('被拒调用写入 capability_rejected 审计', () => {
      assert(audit.rejected && audit.rejected.n >= 1, '未找到 model.activate 的 capability_rejected 审计行');
    });

    check('页面无未捕获错误', () => {
      assert.deepStrictEqual(pageErrors, [], `pageErrors=${JSON.stringify(pageErrors)}`);
    });
  } finally {
    if (app) { try { await app.close(); } catch (_) { /* ignore */ } }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }

  const failed = checks.filter(c => !c.ok);
  for (const c of checks) console.log(`${c.ok ? '  ✓' : '  ✗'} ${c.name}${c.ok ? '' : ` —— ${c.error}`}`);
  console.log(`[TC64-MODEL-DEFAULT] ${checks.length - failed.length}/${checks.length} 通过`);
  // 退出码必须硬落：本文件 require('electron')，只设 process.exitCode 会被 app.quit()
  // 吞掉，断言失败仍 exit 0（2026-07-18 实测，scripts/test-exit-code-census.js 规则 A）。
  if (failed.length) { process.exitCode = 1; process.exit(1); }
}

main().catch(error => { console.error(error); process.exitCode = 1; process.exit(1); });
