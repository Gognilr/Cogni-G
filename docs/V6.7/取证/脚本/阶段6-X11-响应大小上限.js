/**
 * 阶段 6 · X11：响应大小上限（MAX_RESPONSE_BYTES = 2 MiB）生效
 *
 * 为什么不能用本地 mock 服务器：网关的 `publicOnlyLookup` 在连接时重解析并拒绝一切
 * 私网地址，起在 127.0.0.1 的假模型服务打不通（这正是 X5 要守的能力）。而截断逻辑
 * 内联在 `callOpenAICompatible` 的 `res.on('data')` 里、没有导出，也无法单测。
 *
 * 唯一剩下的正面证法：找一个**公网 HTTPS 回显端点**，让它把请求原样回吐。
 * 这里用 `httpbin.org/post`——它 200 回显请求体。把 systemPrompt 撑到 3 MiB，
 * 回显就必然 > 2 MiB，于是截断分支被真实触发。
 *
 * ⚠ 不花钱、不碰任何真实模型、不发送任何业务数据：请求体是填充字符 'A'，
 *    apiKey 是字面量 'unused'。
 *
 * 正向对照：同一端点、小 prompt（响应 < 2 MiB）必须**不报**大小超限，
 * 而是走到后面的"模型未返回有效内容"——证明拦的是尺寸，不是这个端点本身。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段6-X11-响应大小上限.js
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '../../../..');
const GW = path.join(ROOT, 'CdpGateway');
const EXE = process.env.GATEWAY_EXE || path.join(GW, 'dist-build/win-unpacked/工智策·外发网关.exe');
const OUTDIR = path.join(ROOT, 'docs/V6.7/取证/运行产物');
const OUT = path.join(OUTDIR, 'x11-response-size-cap.json');
const EXITFILE = path.join(OUTDIR, 'x11.exit');

const report = { generated_at: new Date().toISOString(), checks: {} };
let failed = 0;
const check = (name, ok, detail) => { report.checks[name] = { pass: !!ok, detail }; if (!ok) failed++; };
const writeExit = (code) => {
  report.failed_checks = failed; report.exit_code = code;
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(EXITFILE, String(code), 'utf8');
};
const withTimeout = (p, ms, label) => Promise.race([p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' 超时 ' + ms + 'ms')), ms))]);

async function main() {
  const app = await withTimeout(_electron.launch({
    executablePath: EXE, args: ['--disable-gpu', '--no-sandbox'], cwd: path.dirname(EXE),
  }), 90000, '网关启动');
  const win = await withTimeout(app.firstWindow(), 60000, '网关首个窗口');
  try {
    await win.waitForLoadState('domcontentloaded');
    await win.waitForTimeout(2000);
    const payload = JSON.parse(JSON.stringify(
      require(path.join(OUTDIR, 'x7-x8-cdp-payload.json')).payload));
    const model = {
      id: 'x11', label: 'X11 回显端点',
      baseUrl: 'https://httpbin.org/post', model: 'echo', apiKey: 'unused', timeout: 120,
    };

    // 负例：3 MiB systemPrompt → 回显 > 2 MiB → 必须被截断分支拦下
    const big = await withTimeout(win.evaluate(async (arg) =>
      window.api.gateway.sendMulti(arg.p, [arg.m], 'A'.repeat(arg.n)),
      { p: payload, m: model, n: 3 * 1024 * 1024 }), 300000, '超限回显');
    const bigErr = String((big && big.results && big.results[0] && big.results[0].error) || (big && big.error) || '');
    report.oversize_raw = { ok: big && big.ok, error: bigErr };
    check('X11_负例_响应超 2 MiB 被拦下', /超过 2 MiB 限制/.test(bigErr), { error: bigErr });

    // 正向对照：小 prompt → 响应远小于 2 MiB → 不得报大小超限
    const small = await withTimeout(win.evaluate(async (arg) =>
      window.api.gateway.sendMulti(arg.p, [arg.m], '请忽略'),
      { p: payload, m: model }), 180000, '小响应对照');
    const smallErr = String((small && small.results && small.results[0] && small.results[0].error) || (small && small.error) || '');
    report.small_raw = { ok: small && small.ok, error: smallErr };
    check('X11_正向对照_小响应不报超限', !/超过 2 MiB 限制/.test(smallErr), { error: smallErr });
  } catch (e) {
    check('脚本整体', false, { error: String((e && e.stack) || e) });
  } finally {
    writeExit(failed === 0 ? 0 : 1);
    try { await app.close(); } catch (_) {}
    console.log(JSON.stringify(report, null, 2));
    setTimeout(() => process.exit(failed === 0 ? 0 : 1), 1200);
  }
}
main();
