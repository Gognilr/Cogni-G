/**
 * V6.7 阶段 11 · B 类未取证项补证：**G7 字段字典 / G8 单位量纲 / L9b 错误密钥负例**。
 *
 * 三条共用一次装机态启动（同一个库状态）：前两条只读，L9b 只建一个探针 provider。
 * D4e 另有独立脚本（阶段11-D4e-线性换算生效.js）——它要走来源档案治理链，步骤完全不同。
 *
 * ## 入口路径先核实再写判据
 * G7 / G8 **没有独立 page id**（`index.html` 的 `data-page` 里没有它们）——上一轮据此记为
 * "未取证"。实际入口是**工艺图谱页 → 「字典管理」抽屉**，两条各是其中一个 Tab：
 *   · G7 = `pg.dictSwitchTab('field')` → `#pgDictPanel_field`
 *   · G8 = `pg.dictSwitchTab('unit')`  → `#pgDictPanel_unit`
 * 一律按 `data-action` 定位，不按文案（同一段文案既可能是 Tab 又可能是动作按钮）。
 *
 * ## L9b：判据落在**用户可见那一层**
 * 登记里的前提（"`model-config-service` 只 log.error 不抛错"）说的是**加解密**路径；
 * 错误密钥走的是 `diagnoseConnection`。所以本脚本不去证那个前提，而是直接问：
 * **密钥错时，用户在界面上看到的那句话，说没说清是密钥/授权问题。**
 * 为了拿到一个确定的 401（而不是断网/DNS 失败），脚本在本机起一个只会返回
 * `401 + Incorrect API key provided` 的假端点——被判据的是**应用怎么呈现 401**，
 * 不是远端怎么产生 401。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段11-B类补证-G7G8-L9b-D4e.js
 * 产物：docs/V6.7/取证/运行产物/stage11-bclass.json（不入库）
 */
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');
const { _electron } = require('playwright');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const DATA_DIR = path.join(process.env.APPDATA, '工智策');
const MAIN_DB = path.join(DATA_DIR, 'chemical-decision.db');
const ADMIN = { username: 'admin', password: 'CogniG2026' };
const FAKE_PORT = 18401;

const results = [];
function check(name, fn) {
  return Promise.resolve().then(fn).then(
    (detail) => { results.push({ name, ok: true, detail: detail === undefined ? null : detail }); },
    (e) => { results.push({ name, ok: false, detail: String((e && e.message) || e) }); }
  );
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function sleep(ms) { spawnSync(process.execPath, ['-e', `setTimeout(()=>{}, ${ms})`], { timeout: ms + 5000 }); }
function killApp() { spawnSync('taskkill', ['/IM', 'CogniG.exe', '/T', '/F'], { stdio: 'ignore' }); sleep(1500); }

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  killApp();

  // 假端点：只会回 401。被判据的是应用怎么呈现它。
  const fake = http.createServer((req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Incorrect API key provided: sk-wrong***', type: 'invalid_request_error', code: 'invalid_api_key' } }));
  });
  await new Promise((resolve) => fake.listen(FAKE_PORT, '127.0.0.1', resolve));

  const app = await _electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(EXE),
    // 装机目录是带随包语料的功能测试包；不给逃生阀会把本机库整体换成语料库（B7 的设计行为）。
    env: { ...process.env, COGNIG_KEEP_EXISTING_DB: '1' },
  });
  const win = await app.firstWindow();
  const pageErrors = [];
  win.on('pageerror', (e) => pageErrors.push(String(e && e.message)));

  await check('S0 登录并关掉首次使用向导（它会拦住整个界面）', async () => {
    await win.waitForSelector('#authOverlay', { state: 'visible', timeout: 120000 });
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
    }, undefined, { timeout: 150000 });
    await win.waitForTimeout(2500);
    await win.evaluate(() => { try { if (typeof closeModal === 'function') closeModal(); } catch (e) { /* ignore */ } });
    return { logged_in: true };
  });

  // ── G7 / G8：字典管理抽屉 ────────────────────────────────────────────────
  let dictOpened = false;
  await check('G7a 入口可达：工艺图谱 → 字典管理抽屉（按 data-action，不按文案）', async () => {
    await win.evaluate(() => { try { switchPage('page-process-graph'); } catch (e) { /* 懒加载页 */ } });
    await win.waitForTimeout(7000);
    const opened = await win.evaluate(() => {
      const btn = document.querySelector('[data-action="pg.toggleDictDrawer"]');
      if (!btn) return { found: false };
      btn.click();
      return { found: true };
    });
    assert(opened.found, '找不到「字典管理」入口（data-action=pg.toggleDictDrawer）');
    await win.waitForTimeout(2500);
    dictOpened = true;
    return opened;
  });

  let fieldPanel = null;
  await check('G7b 字段字典 Tab 真的渲染出字段（含 field_code 与单位），不是空壳', async () => {
    assert(dictOpened, '前置 G7a 未成立');
    await win.evaluate(() => { window._pgDictSwitchTab('field'); });
    await win.waitForTimeout(3500);
    fieldPanel = await win.evaluate(() => {
      const p = document.getElementById('pgDictPanel_field');
      if (!p) return null;
      return { visible: getComputedStyle(p).display !== 'none', text: (p.innerText || '').slice(0, 4000), len: (p.innerText || '').length };
    });
    assert(fieldPanel, '找不到 #pgDictPanel_field');
    assert(fieldPanel.visible, '字段面板不可见');
    const db = new Database(MAIN_DB, { readonly: true });
    const rows = db.prepare('SELECT field_code, field_name, unit FROM field_dictionary').all();
    db.close();
    // 判据落在"库里有的，屏幕上也看得见"，而不是"面板非空"。
    const sample = rows.slice(0, 5);
    const missing = sample.filter(r => fieldPanel.text.indexOf(r.field_name) < 0).map(r => r.field_name);
    assert(missing.length === 0, `这些字段在库里有、面板上看不到：${missing.join('、')}`);
    const withUnit = rows.filter(r => r.unit && String(r.unit).trim());
    assert(withUnit.length > 0, '字段字典里一个带单位的字段都没有');
    const unitShown = withUnit.slice(0, 3).filter(r => fieldPanel.text.indexOf(r.unit) >= 0);
    assert(unitShown.length > 0, '面板上看不到任何单位');
    return { db_fields: rows.length, with_unit: withUnit.length, panel_chars: fieldPanel.len };
  });

  let unitPanel = null;
  await check('G8 单位 Tab：平台级单位/换算种子在界面上看得见', async () => {
    assert(dictOpened, '前置 G7a 未成立');
    await win.evaluate(() => { window._pgDictSwitchTab('unit'); });
    await win.waitForTimeout(3500);
    unitPanel = await win.evaluate(() => {
      const p = document.getElementById('pgDictPanel_unit');
      if (!p) return null;
      return { visible: getComputedStyle(p).display !== 'none', text: (p.innerText || '').slice(0, 4000), len: (p.innerText || '').length };
    });
    assert(unitPanel, '找不到 #pgDictPanel_unit');
    assert(unitPanel.visible, '单位面板不可见');
    const db = new Database(MAIN_DB, { readonly: true });
    const units = db.prepare('SELECT * FROM units').all();
    const conv = db.prepare('SELECT COUNT(*) AS n FROM unit_conversions').get().n;
    const dims = db.prepare('SELECT COUNT(*) AS n FROM field_type_dimensions').get().n;
    db.close();
    assert(units.length > 0 && conv > 0 && dims > 0,
      `平台级种子不全：units=${units.length} conversions=${conv} dimensions=${dims}`);
    const codes = units.map(u => u.unit_code || u.code || u.symbol).filter(Boolean).slice(0, 8);
    const seen = codes.filter(c => unitPanel.text.indexOf(String(c)) >= 0);
    assert(seen.length > 0, `库里 ${units.length} 个单位，面板上一个都没看到（前 8 个：${codes.join('、')}）`);
    return { units: units.length, conversions: conv, dimensions: dims, seen_on_screen: seen.length, panel_chars: unitPanel.len };
  });

  // ── L9b：错误密钥的**用户可见**呈现 ──────────────────────────────────────
  let l9b = null;
  await check('L9b 错误密钥：服务层拿到 401 后，用户在界面上看到的那句话', async () => {
    l9b = await win.evaluate(async (port) => {
      const out = {};
      const saved = await window.api.model.saveProvider({
        id: 'provider_l9b_probe',
        name: 'L9b 错误密钥探针',
        provider_type: 'cloud',
        vendor: 'openai',
        endpoint_url: `http://127.0.0.1:${port}/v1/chat/completions`,
        api_key: 'sk-definitely-wrong-key',
        model_name: 'gpt-4o-mini',
        enabled: true,
        timeout_ms: 15000,
      });
      out.saved = !!saved;
      // ① 服务层返回体（证据侧）
      const raw = await window.api.model.diagnoseConnection('provider_l9b_probe');
      out.service = raw && raw.data ? raw.data : raw;
      // ② 用户可见侧：走页面自己的那条渲染路径
      window.__l9bToasts = [];
      const origToast = window.showToast;
      window.showToast = function (msg, type) { window.__l9bToasts.push({ msg: String(msg), type: type || '' }); return origToast.apply(this, arguments); };
      if (!document.getElementById('mpDetailTestResult')) {
        const holder = document.createElement('div');
        holder.id = 'mpDetailTestResult';
        holder.style.display = 'none';
        document.body.appendChild(holder);
      }
      if (typeof window.diagnoseProviderFromDetail === 'function') {
        await window.diagnoseProviderFromDetail('provider_l9b_probe');
      }
      window.showToast = origToast;
      const el = document.getElementById('mpDetailTestResult');
      out.ui_inline = el ? (el.innerText || el.textContent || '') : '';
      out.ui_toasts = window.__l9bToasts;
      return out;
    }, FAKE_PORT);
    assert(l9b && l9b.service, '拿不到诊断返回');
    // 这一条**只记事实，不预设结论**：服务层说清了没有、界面说清了没有，分开记。
    const svcMsg = String(l9b.service.message || '');
    const uiText = String(l9b.ui_inline || '') + ' | ' + (l9b.ui_toasts || []).map(x => x.msg).join(' | ');
    l9b.service_names_401 = /401|密钥|key|授权|授权失败/i.test(svcMsg);
    l9b.ui_names_401 = /401|密钥|key|授权/i.test(uiText);
    l9b.ui_text = uiText;
    assert(l9b.service.success === false, `假 401 端点却诊断成功了：${JSON.stringify(l9b.service)}`);
    assert(uiText.trim().length > 0, '界面一个字都没说——那才是真正的"静默"');
    // 首次实测（修复前）：服务层给的是「真实负载诊断失败（HTTP 401）：…」，
    // 界面显示的却是「请求失败；当前 15s，建议不少于 90s」——真因被丢掉、还把人引向调超时。
    // 已修（page-model-config.js 的失败分支按 diag.timeoutStage 分流），这两条守住修复：
    assert(l9b.ui_names_401,
      `界面没说出真因，只给了别的口径：${uiText} —— 服务层原文是「${svcMsg}」`);
    assert(!/建议不少于/.test(uiText),
      `不是超时却给了超时建议，用户会去调超时而不是查密钥：${uiText}`);
    return {
      service_message: svcMsg,
      service_names_401: l9b.service_names_401,
      ui_text: uiText,
      ui_names_401: l9b.ui_names_401,
    };
  });

  await app.close().catch(() => {});
  killApp();
  await new Promise((resolve) => fake.close(resolve));

  await check('S9 全程零 pageerror', () => {
    assert(pageErrors.length === 0, `渲染层报错：${pageErrors.join(' | ')}`);
    return { page_errors: 0 };
  });

  const failed = results.filter(r => !r.ok);
  const payload = {
    tag: 'STAGE11-BCLASS-G7-G8-L9B',
    at: new Date().toISOString(),
    l9b,
    passed: results.length - failed.length,
    failed: failed.length,
    results,
  };
  const outFile = path.join(OUT_DIR, 'stage11-bclass.json');
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`[STAGE11-BCLASS] 通过 ${payload.passed} 项，失败 ${failed.length} 项 → ${outFile}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : '：' + r.detail}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('[STAGE11-BCLASS] 异常：', (e && e.stack) || e); killApp(); process.exit(1); });
