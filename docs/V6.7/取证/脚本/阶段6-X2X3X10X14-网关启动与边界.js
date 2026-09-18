/**
 * 阶段 6 · X2（构建与启动）/ X3（配置加密）/ X10（并行上限）/ X14（统一出网审计）
 *
 * 全程**不花钱**：X10 的正向对照用不存在的域名（DNS 先失败），不会打到任何真实模型。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段6-X2X3X10X14-网关启动与边界.js
 * 产物：运行产物/x2-x3-x10-x14-gateway.json
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '../../../..');
const GW = path.join(ROOT, 'CdpGateway');
const EXE = process.env.GATEWAY_EXE || path.join(GW, 'dist-build/win-unpacked/工智策·外发网关.exe');
const OUTDIR = path.join(ROOT, 'docs/V6.7/取证/运行产物');
const OUT = path.join(OUTDIR, 'x2-x3-x10-x14-gateway.json');
const EXITFILE = path.join(OUTDIR, 'x2-x3-x10-x14.exit');

const report = { generated_at: new Date().toISOString(), gateway_exe: EXE, checks: {}, page_errors: [] };
let failed = 0;
const check = (name, ok, detail) => { report.checks[name] = { pass: !!ok, detail }; if (!ok) failed++; };
const writeExit = (code) => {
  fs.mkdirSync(OUTDIR, { recursive: true });
  report.failed_checks = failed; report.exit_code = code;
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(EXITFILE, String(code), 'utf8');
};

const withTimeout = (p, ms, label) => Promise.race([p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' 超时 ' + ms + 'ms')), ms))]);

async function main() {
  check('X2_安装包产物存在', fs.existsSync(EXE), { exe: EXE, bytes: fs.existsSync(EXE) ? fs.statSync(EXE).size : 0 });
  if (!fs.existsSync(EXE)) { writeExit(1); return; }

  const pageErrors = [];
  const app = await withTimeout(_electron.launch({
    executablePath: EXE, args: ['--disable-gpu', '--no-sandbox'], cwd: path.dirname(EXE),
  }), 90000, '网关启动');
  const win = await withTimeout(app.firstWindow(), 60000, '网关首个窗口');
  win.on('pageerror', e => pageErrors.push(String((e && e.stack) || e)));

  try {
    // ── X2：界面可用 ────────────────────────────────────────────────────
    await win.waitForLoadState('domcontentloaded');
    await win.waitForTimeout(2500);
    const ui = await win.evaluate(() => ({
      title: document.title,
      buttons: Array.from(document.querySelectorAll('button')).map(b => (b.innerText || '').trim()).filter(Boolean).slice(0, 20),
      has_api_bridge: typeof window.api === 'object' && !!window.api.gateway,
      body_text_len: document.body.innerText.trim().length,
    }));
    report.ui = ui;
    check('X2_窗口起来且界面有可操作按钮', ui.body_text_len > 20 && ui.buttons.length > 0, ui);
    check('X2_preload 桥可用', ui.has_api_bridge, { has_api_bridge: ui.has_api_bridge });

    const userData = await app.evaluate(({ app: a }) => a.getPath('userData'));
    report.user_data = userData;
    const CONFIG_FILE = path.join(userData, 'gateway-config.json');
    const beforeFiles = fs.existsSync(userData) ? fs.readdirSync(userData) : [];

    // ── X3：API Key 经 safeStorage 加密落盘 ─────────────────────────────
    const SENTINEL = 'sk-x3-sentinel-' + Date.now();     // 取证用假密钥，不是真密钥
    const saved = await win.evaluate(async (key) => window.api.config.saveModels([
      { id: 'x3probe', label: 'X3 取证占位', baseUrl: 'https://api.deepseek.com/chat/completions', model: 'deepseek-chat', apiKey: key, timeout: 15 },
    ]), SENTINEL);
    check('X3_配置保存返回 ok', !!(saved && saved.ok), saved);

    const rawCfg = fs.existsSync(CONFIG_FILE) ? fs.readFileSync(CONFIG_FILE, 'utf8') : '';
    check('X3_落盘文件不含明文密钥', rawCfg.length > 0 && !rawCfg.includes(SENTINEL),
      { config_file: CONFIG_FILE, bytes: rawCfg.length });
    let parsedCfg = null; try { parsedCfg = JSON.parse(rawCfg); } catch (_) {}
    const storedKey = parsedCfg && Array.isArray(parsedCfg.models) && parsedCfg.models[0] ? String(parsedCfg.models[0].apiKey || '') : '';
    check('X3_落盘密钥带 ENC: 前缀（safeStorage 密文）', storedKey.startsWith('ENC:'),
      { prefix: storedKey.slice(0, 4), cipher_len: storedKey.length });
    const roundTrip = await win.evaluate(async () => (await window.api.config.getModels())[0]);
    check('X3_读回后能解密回原值', !!roundTrip && roundTrip.apiKey === SENTINEL,
      { matched: !!roundTrip && roundTrip.apiKey === SENTINEL, key_len: roundTrip ? String(roundTrip.apiKey || '').length : 0 });

    // X3 负例：旧明文配置必须被拒用（直接把明文写进配置文件再读回）
    const plainCfg = { models: [{ id: 'x3plain', label: '明文旧配置', baseUrl: 'https://api.deepseek.com/chat/completions', model: 'deepseek-chat', apiKey: SENTINEL, timeout: 15 }] };
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(plainCfg, null, 2), 'utf8');
    const plainRead = await win.evaluate(async () => (await window.api.config.getModels())[0]);
    check('X3_负例_旧明文配置被拒用', !!plainRead && plainRead.apiKey === '',
      { returned_key_len: plainRead ? String(plainRead.apiKey || '').length : null, id: plainRead && plainRead.id });

    // ── X10：并行模型数上限 ─────────────────────────────────────────────
    // ⚠ 必须用**对齐后**的新格式包：旧包没有 request.messages，网关现在会当场拒收，
    //   那样 X10 的上限判据就永远走不到了（看起来像"拦住了"，其实是根本没进去）。
    const newPkgPath = path.join(OUTDIR, '导出包/AT-20260918-960F733B-j60.cdp');
    const payload = (() => {
      const buf = fs.readFileSync(newPkgPath);
      const p2 = JSON.parse(buf.subarray(36).toString('utf-8'));
      p2.__input_manifest_sha256 = buf.subarray(4, 36).toString('hex');
      return p2;
    })();
    const dummy = n => Array.from({ length: n }, (_, i) => ({
      id: 'dummy' + i, label: '占位模型' + i,
      baseUrl: 'https://x10-nonexistent-' + i + '.invalid/v1/chat/completions',
      model: 'noop', apiKey: 'unused', timeout: 5,
    }));
    const over = await win.evaluate(async (arg) => window.api.gateway.sendMulti(arg.p, arg.models, ''), { p: payload, models: dummy(11) });
    check('X10_负例_11 个模型被上限拒绝',
      !!over && over.ok === false && /最多同时发送 10 个模型/.test(String(over.error || '')), over);

    // 正向对照：10 个必须不被这道上限拦（各自因域名不存在而失败，证明拦的是"数量"不是"一切"）
    const atLimit = await withTimeout(win.evaluate(async (arg) =>
      window.api.gateway.sendMulti(arg.p, arg.models, ''), { p: payload, models: dummy(10) }), 180000, '10 模型对照');
    const limitMsgHit = JSON.stringify(atLimit).includes('最多同时发送');
    report.x10_at_limit = atLimit;
    check('X10_正向对照_10 个未被上限拦下', !limitMsgHit,
      { limit_message_present: limitMsgHit, ok: atLimit && atLimit.ok });

    // ── X14：统一出网审计 ───────────────────────────────────────────────
    // 上面刚发生 10 次外发尝试（全部有明确的目标地址与失败原因）。
    // 若网关有"统一出网审计"，此刻必须能在某处查到这 10 条记录。
    const afterFiles = fs.existsSync(userData) ? fs.readdirSync(userData) : [];
    const newFiles = afterFiles.filter(f => !beforeFiles.includes(f));
    const auditUi = await win.evaluate(() => {
      const text = document.body.innerText;
      return {
        has_history_entry: /审计|历史记录|调用记录|日志/.test(text),
        matched: (text.match(/审计|历史记录|调用记录|日志/g) || []).slice(0, 10),
      };
    });
    report.x14_runtime = { new_files_after_10_calls: newFiles, ui: auditUi, user_data_files: afterFiles };
    check('X14_10 次外发之后落出了台账文件',
      newFiles.some(f => /audit/i.test(f)) || afterFiles.some(f => /outbound-audit/i.test(f)),
      { new_files: newFiles });

    // 台账内容：每次调用一行，形态字段齐；**且绝不含密钥与消息正文**
    const auditPath = path.join(userData, 'outbound-audit.jsonl');
    const auditRows = fs.existsSync(auditPath)
      ? fs.readFileSync(auditPath, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
      : [];
    report.x14_audit_rows = auditRows.slice(-12);
    check('X14_每一次外发各记一行（10 个模型 → ≥10 行）', auditRows.length >= 10,
      { rows: auditRows.length });
    check('X14_台账记得出目标、模型与失败原因',
      auditRows.length > 0 && auditRows.every(r => r.target && (r.model || r.label) && (r.ok === true || r.error)),
      { sample: auditRows[auditRows.length - 1] || null });
    const auditText = fs.existsSync(auditPath) ? fs.readFileSync(auditPath, 'utf8') : '';
    // 负例式核对：台账里不许出现密钥，也不许出现外发消息正文
    const userMsgSample = String((payload.request && payload.request.messages || []).map(m => m.content).join('').slice(0, 60) || '');
    check('X14_台账不含密钥与消息正文（只记形态）',
      auditText.length > 0 && !auditText.includes(SENTINEL) && !auditText.includes('unused')
      && (userMsgSample.length < 20 || !auditText.includes(userMsgSample)),
      { bytes: auditText.length, has_sentinel: auditText.includes(SENTINEL) });

    check('X14_界面有台账入口', auditUi.has_history_entry || (await win.evaluate(() => !!document.querySelector('[data-tab="audit"]'))),
      { ui: auditUi });

    report.page_errors = pageErrors;
    check('X2_无渲染层异常', pageErrors.length === 0, { count: pageErrors.length, first: pageErrors[0] });
  } catch (e) {
    check('脚本整体', false, { error: String((e && e.stack) || e) });
  } finally {
    writeExit(failed === 0 ? 0 : 1);
    try { await app.close(); } catch (_) {}
    console.log(JSON.stringify(report.checks, null, 2));
    setTimeout(() => process.exit(failed === 0 ? 0 : 1), 1200);
  }
}
main();
