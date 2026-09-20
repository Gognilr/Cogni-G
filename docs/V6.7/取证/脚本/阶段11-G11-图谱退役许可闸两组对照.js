/**
 * V6.7 阶段 11 · **G11 图谱退役**（B 类未取证项，F1 许可特性的端到端点）。
 *
 * ## 为什么必须两组对照
 *
 * 只用旗舰证跑通，证明不了 `graph.ts:1007` 那道 `requireFeature('graph.retire')` 在守什么——
 * 它被整段删掉，旗舰证那组照样绿。所以本脚本跑两遍，**同一台机、同一个库状态、同一条调用路径**，
 * 只差库里装的那张证：
 *   · `--cert=flagship`：12 键旗舰证 ⇒ 必须真的退役成功，且留下审计；
 *   · `--cert=missing` ：**只少 `graph.retire` 一个键**的同一张证（同私钥重签，其余字段逐字相同，
 *     见 `阶段11-G11缺键证签发.js`）⇒ 必须被拒，错误码必须**恰好**是 `FEATURE_NOT_LICENSED`，
 *     且用户看到的是人话、不含裸机器键。
 *
 * ## 「被拒的那一下是许可闸拦的」怎么证
 *
 * `graph:retireOldTables` 前面还有两道闸（`graph.ts:997-1019`）：
 *   ① `requireGraphEdit` = `cognigraph.edit` 许可 + `graph.edit` capability token；
 *   ② 退役条件门：节点数 ≥ 10 且 `graph_rag_call_count` ≥ 5。
 * 所以"报错了"本身什么都不说明。两条证据合起来才成立：
 *   · **错误码指名闸位**：`FEATURE_NOT_LICENSED` ≠ `CAPABILITY_REQUIRED` ≠ `RETIREMENT_CONDITION_FAILED`；
 *   · **同一状态下的 A 组成功**：证明另外两道闸此刻确实是开的。
 *
 * ⚠ **执行顺序固定：先 missing 后 flagship。** 退役不可逆（归档快照 + 写
 *   `GRAPH_MODE_ACTIVATED`），A 组一旦成功状态就变了，B 组再跑就不是同一个起点。
 *
 * ## 取证前置（两组完全相同，因此在对照里互相抵消）
 *   · `graph_rag_call_count` 由取证脚本置为 5：它**不是被判据的对象**，只是把另外那道
 *     条件闸打开，好让许可闸成为唯一变量。产品里它由 `graphRagService.buildProcessGraphContext()`
 *     自增，需要真跑 5 次带模型的分析，与本判据无关。
 *   · 启动带 `COGNIG_KEEP_EXISTING_DB=1`：装机目录是**带随包语料的功能测试包**，
 *     不给这个逃生阀的话 R65 会把本机库整体换成语料库（那是 B7 的设计行为，不是缺陷）。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段11-G11-图谱退役许可闸两组对照.js --cert=missing|flagship
 * 产物：docs/V6.7/取证/运行产物/stage11-g11-<cert>.json（不入库）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const DATA_DIR = path.join(process.env.APPDATA, '工智策');
const MAIN_DB = path.join(DATA_DIR, 'chemical-decision.db');
const ADMIN = { username: 'admin', password: 'CogniG2026' };
const CERTS = {
  flagship: path.join(ROOT, 'scripts', '.keys', 'license_flagship_1789211988705.json'),
  missing: path.join(ROOT, 'scripts', '.keys', 'license_flagship_missing_graph_retire.json'),
};

const certArg = (process.argv.find(a => a.startsWith('--cert=')) || '').split('=')[1] || '';
if (!CERTS[certArg]) { console.error('用法：--cert=missing|flagship'); process.exit(2); }
const expectLicensed = certArg === 'flagship';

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

  // ── ⓪ 前置：装证 + 把条件闸打开（两组完全一样）────────────────────────────
  let prep = null;
  await check('P0 前置：装入本组的证，并把退役条件闸打开（两组相同，故在对照里抵消）', () => {
    assert(fs.existsSync(MAIN_DB), `找不到主库 ${MAIN_DB}`);
    const cert = fs.readFileSync(CERTS[certArg], 'utf-8');
    const payload = JSON.parse(Buffer.from(JSON.parse(cert).payload, 'base64').toString('utf-8'));
    const db = new Database(MAIN_DB);
    db.prepare("INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES ('license_file', ?, datetime('now')) "
      + 'ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=excluded.updated_at').run(cert);
    db.prepare("INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES ('graph_rag_call_count', '5', datetime('now')) "
      + 'ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=excluded.updated_at').run();
    const nodes = db.prepare('SELECT COUNT(*) AS n FROM cp_graph_nodes').get().n;
    const auditBefore = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='GRAPH_MODE_ACTIVATED'").get().n;
    db.close();
    assert(nodes >= 10, `图谱节点 ${nodes} < 10，条件闸本来就过不去，许可闸不会成为唯一变量`);
    prep = {
      cert: CERTS[certArg],
      features: payload.features.length,
      has_graph_retire: payload.features.includes('graph.retire'),
      nodes,
      audit_before: auditBefore,
    };
    assert(prep.has_graph_retire === expectLicensed,
      `装错证了：has_graph_retire=${prep.has_graph_retire}，本组期望 ${expectLicensed}`);
    return prep;
  });

  const app = await _electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(EXE),
    // ⚠ 只给 KEEP_EXISTING_DB 这一个（理由见文件头）。不注入 RUNTIME_MODE：
    //    库已存在，首启第一屏本来就不会出现。
    env: { ...process.env, COGNIG_KEEP_EXISTING_DB: '1' },
  });
  const win = await app.firstWindow();
  const pageErrors = [];
  win.on('pageerror', (e) => pageErrors.push(String(e && e.message)));

  await check('S1 登录（张工/李工都在库里；退役是管理员动作，用 admin）', async () => {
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
    // 首次使用向导会拦住整个界面
    await win.evaluate(() => { try { if (typeof closeModal === 'function') closeModal(); } catch (e) { /* ignore */ } });
    return { logged_in: true };
  });

  let licenseState = null;
  await check('S2 运行时读到的证就是本组这张（不是上一组残留的）', async () => {
    licenseState = await win.evaluate(async () => {
      const r = await window.api.license.getStatus();
      return r && r.data ? r.data : r;
    });
    const feats = (licenseState && (licenseState.features || (licenseState.license && licenseState.license.features))) || [];
    assert(feats.length === prep.features,
      `运行时读到 ${feats.length} 个功能键，装进去的那张证有 ${prep.features} 个——不是同一张证`);
    assert(feats.includes('graph.retire') === expectLicensed,
      `运行时的 graph.retire 授权状态是 ${feats.includes('graph.retire')}，本组期望 ${expectLicensed}`);
    return { tier: licenseState && licenseState.tier, features: feats.length, has_graph_retire: feats.includes('graph.retire') };
  });

  let status = null;
  await check('S3 另外两道闸此刻是开的：退役条件全部满足（否则被拒说明不了是许可闸）', async () => {
    status = await win.evaluate(async () => {
      const r = await window.api.graph.getRetirementStatus();
      return r && r.data ? r.data : r;
    });
    assert(status && status.conditions, `拿不到退役状态：${JSON.stringify(status)}`);
    assert(status.conditions.nodes_ok === true, `节点条件未满足：${JSON.stringify(status)}`);
    assert(status.conditions.calls_ok === true, `调用次数条件未满足：${JSON.stringify(status)}`);
    return status;
  });

  // ── 走产品自己的那条路：工艺图谱页 → 退役 → 二次确认 → 二次验证密码 ───────
  let toastText = '';
  let ipcResult = null;
  await check('S4 走产品路径执行退役（页面函数 → 确认框 → 二次验证），并读下用户看到的那句话', async () => {
    await win.evaluate(() => { try { switchPage('page-process-graph'); } catch (e) { /* 懒加载页 */ } });
    await win.waitForTimeout(6000);
    // 退役确认链：pgRetireOldTables → showConfirmModal → _pgRetireOldTablesConfirmed
    // → _pgRequestEditToken（密码框）→ window.api.graph.retireOldTables
    await win.evaluate(() => { window.__g11Toasts = []; });
    await win.evaluate(() => {
      const orig = window.showToast;
      window.showToast = function (msg, type) { window.__g11Toasts.push({ msg: String(msg), type: type || '' }); return orig.apply(this, arguments); };
    });
    await win.evaluate(() => { window.pgRetireOldTables(); });
    await win.waitForTimeout(1200);
    // 确认框的按钮是「确认」不是「确定」；一律按 data-action 定位，不按文案。
    const confirmed = await win.evaluate(() => {
      const btn = document.querySelector('[data-action="app.executeConfirm"]');
      if (btn) { btn.click(); return true; }
      return false;
    });
    assert(confirmed, '找不到确认框的确认按钮（data-action）');
    await win.waitForTimeout(1500);
    // 二次验证密码框（可能因安全档位免密而不出现）
    const hasPwd = await win.evaluate(() => !!document.getElementById('capabilityPasswordInput'));
    if (hasPwd) {
      await win.fill('#capabilityPasswordInput', ADMIN.password);
      await win.evaluate(() => {
        const btn = document.getElementById('capabilitySubmitBtn');
        if (btn) btn.click();
      });
    }
    await win.waitForTimeout(8000);
    const toasts = await win.evaluate(() => window.__g11Toasts || []);
    toastText = toasts.map(x => x.msg).join(' | ');
    return { step_up_prompted: hasPwd, toasts };
  });

  await check('S5 直接问 IPC 要一次结果（错误码是"哪道闸拦的"的唯一指名证据）', async () => {
    ipcResult = await win.evaluate(async (pw) => {
      let token = null;
      try {
        const g = await window.api.auth.requestCapability(pw, 'graph.edit');
        token = g && g.data ? g.data.token : null;
      } catch (e) { /* 下面按无 token 报 */ }
      const r = await window.api.graph.retireOldTables(token);
      return r;
    }, ADMIN.password);
    assert(ipcResult, 'IPC 没有返回');
    return ipcResult;
  });

  await check(expectLicensed
    ? 'S6 旗舰证组：必须真的退役成功（它是 B 组那条拒绝的对照，缺了它 B 组不成立）'
    : 'S6 缺键证组：必须被拒，且错误码**恰好**是 FEATURE_NOT_LICENSED', () => {
    if (expectLicensed) {
      assert(ipcResult.ok === true, `旗舰证下仍失败：${JSON.stringify(ipcResult)}`);
      assert(ipcResult.data && typeof ipcResult.data.total_tasks === 'number',
        `返回体不含归档结果：${JSON.stringify(ipcResult)}`);
      return ipcResult.data;
    }
    assert(ipcResult.ok === false, `缺 graph.retire 键却放行了：${JSON.stringify(ipcResult)}`);
    const code = ipcResult.errorCode || ipcResult.messageCode || '';
    assert(code === 'FEATURE_NOT_LICENSED',
      `错误码是 ${code}，不是 FEATURE_NOT_LICENSED —— 拦住它的是别的闸（CAPABILITY_REQUIRED / `
      + 'RETIREMENT_CONDITION_FAILED 都会让这条结论作废）');
    assert(/graph\.retire/.test(String(ipcResult.errorMsg || ipcResult.error || '')),
      `错误消息没指名是哪个功能键：${JSON.stringify(ipcResult)}`);
    return { code, message: ipcResult.errorMsg || ipcResult.error };
  });

  await check(expectLicensed
    ? 'S7 旗舰证组：必须留下 GRAPH_MODE_ACTIVATED 审计（不可逆动作要有台账）'
    : 'S7 缺键证组：用户看到的那句话必须是人话，且不得把裸机器键甩给用户', () => {
    if (!expectLicensed) {
      assert(toastText, '整个流程一条 toast 都没有——用户不会知道发生了什么');
      assert(/许可|授权|Flagship|旗舰/.test(toastText), `提示没说清是授权问题：${toastText}`);
      assert(!/FEATURE_NOT_LICENSED/.test(toastText), `把机器码甩给用户了：${toastText}`);
      return { toast: toastText };
    }
    return { toast: toastText };
  });

  await app.close().catch(() => {});
  killApp();

  let auditAfter = null;
  await check(expectLicensed
    ? 'S8 旗舰证组：审计行真的落库了（读库，不读返回体）'
    : 'S8 缺键证组：库里不得留下退役痕迹（被拒就该什么都没发生）', () => {
    const db = new Database(MAIN_DB, { readonly: true });
    auditAfter = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='GRAPH_MODE_ACTIVATED'").get().n;
    db.close();
    if (expectLicensed) {
      assert(auditAfter > prep.audit_before,
        `审计没增加（前 ${prep.audit_before} 后 ${auditAfter}）`);
    } else {
      assert(auditAfter === prep.audit_before,
        `被拒却多了退役审计（前 ${prep.audit_before} 后 ${auditAfter}）`);
    }
    return { before: prep.audit_before, after: auditAfter };
  });

  await check('S9 全程零 pageerror', () => {
    assert(pageErrors.length === 0, `渲染层报错：${pageErrors.join(' | ')}`);
    return { page_errors: 0 };
  });

  const failed = results.filter(r => !r.ok);
  const payload = {
    tag: 'STAGE11-G11-GRAPH-RETIRE-LICENSE',
    cert: certArg,
    at: new Date().toISOString(),
    prep,
    license_state: licenseState,
    retirement_status: status,
    ipc_result: ipcResult,
    toast: toastText,
    audit_after: auditAfter,
    passed: results.length - failed.length,
    failed: failed.length,
    results,
  };
  const outFile = path.join(OUT_DIR, `stage11-g11-${certArg}.json`);
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`[STAGE11-G11/${certArg}] 通过 ${payload.passed} 项，失败 ${failed.length} 项 → ${outFile}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : '：' + r.detail}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('[STAGE11-G11] 异常：', (e && e.stack) || e); killApp(); process.exit(1); });
