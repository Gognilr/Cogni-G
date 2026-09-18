/**
 * 阶段 6 · X9（网关调云端模型，真 API）+ X12（结果回包）
 *
 * ⚠ 本脚本会**真的花钱**：对已配置的 DeepSeek 端点发起一次真实业务调用。
 *    密钥全程留在网关主进程：脚本只在渲染层把 `config.getModels()` 的结果原样
 *    转交给 `gateway.send`，不取出、不打印、不写进产物。产物里只记 key 的
 *    密文长度与前缀。
 *
 * 链路全部走产品自己的入口：
 *   cdp:openFile（打桩的只是文件选择对话框的落点）→ 一次性 token
 *   → cdp:loadSelectedFile（X8 的产品路径复核）
 *   → gateway:send（真调用）
 *   → cdp:exportResult（X12 回包，同样只打桩保存对话框落点）
 *
 * 用法：node docs/V6.7/取证/脚本/阶段6-X9X12-网关真调用与回包.js
 */
const fs = require('fs');
const path = require('path');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '../../../..');
const GW = path.join(ROOT, 'CdpGateway');
const EXE = process.env.GATEWAY_EXE || path.join(GW, 'dist-build/win-unpacked/工智策·外发网关.exe');
const OUTDIR = path.join(ROOT, 'docs/V6.7/取证/运行产物');
const CDP = process.env.CDP_FILE || path.join(OUTDIR, '导出包/AT-20260918-960F733B.cdp');
const RESULT = path.join(OUTDIR, '导出包/AT-20260918-960F733B_gateway_result.cdpr');
const OUT = path.join(OUTDIR, 'x9-x12-gateway-call.json');
const EXITFILE = path.join(OUTDIR, 'x9-x12.exit');

const report = { generated_at: new Date().toISOString(), cdp_file: CDP, checks: {}, progress: [] };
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

    // 配置形态（不取密钥本身）
    const cfgShape = await win.evaluate(async () => {
      const ms = await window.api.config.getModels();
      return ms.map(m => ({ label: m.label, baseUrl: m.baseUrl, model: m.model, timeout: m.timeout,
        key_present: !!m.apiKey, key_len: String(m.apiKey || '').length }));
    });
    report.model_config_shape = cfgShape;
    check('网关已配置可用模型', cfgShape.length > 0 && cfgShape[0].key_present, cfgShape);

    // ── 走产品入口装载 .cdp ────────────────────────────────────────────
    await app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
      dialog.showOpenDialogSync = () => [p];
    }, CDP);
    const picked = await win.evaluate(async () => window.api.cdp.openFile());
    check('X8_产品路径_文件选择签发一次性 token', !!(picked && picked.ok && picked.token),
      { ok: picked && picked.ok, fileName: picked && picked.fileName, token_len: picked && picked.token ? picked.token.length : 0 });

    const loaded = await win.evaluate(async (t) => window.api.cdp.loadSelectedFile(t), picked.token);
    check('X8_产品路径_解析出任务内容',
      !!(loaded && loaded.ok && loaded.payload && loaded.payload.task && loaded.payload.task.task_code),
      { ok: loaded && loaded.ok, task: loaded && loaded.payload && loaded.payload.task,
        error: loaded && loaded.error });

    // token 一次性：同一 token 再消费必须失败
    const replay = await win.evaluate(async (t) => window.api.cdp.loadSelectedFile(t), picked.token);
    check('X8_负例_文件 token 不可重放', !!(replay && replay.ok === false), replay);

    // ── X9：真调用 ────────────────────────────────────────────────────
    await win.evaluate(() => {
      window.__progress = [];
      window.api.gateway.onProgress(m => window.__progress.push(m));
    });
    const started = Date.now();
    const sent = await withTimeout(win.evaluate(async (p) => {
      const cfg = (await window.api.config.getModels())[0];   // 密钥不出渲染层作用域
      return window.api.gateway.send(p, cfg);
    }, loaded.payload), 960000, '网关真调用');
    const elapsed = Math.round((Date.now() - started) / 1000);
    report.elapsed_seconds = elapsed;
    report.progress = await win.evaluate(() => window.__progress || []);
    report.raw_response_chars = sent && sent.rawResponse ? sent.rawResponse.length : 0;

    check('X9_网关真调用成功', !!(sent && sent.ok), { ok: sent && sent.ok, error: sent && sent.error, elapsed_seconds: elapsed });
    if (sent && sent.ok) {
      const r = sent.result;
      report.result_envelope = {
        schema_version: r.schema_version, source: r.source, task_code: r.task_code,
        process_code: r.process_code, model_name: r.model_name, model_version: r.model_version,
        generated_at: r.generated_at, input_manifest_sha256: r.input_manifest_sha256,
        raw_completion_chars: String(r.raw_completion || '').length,
      };
      check('X9_回包信封符合主程序导入契约',
        r.schema_version === 2 && r.source === 'offline_gateway' && !!r.model_name &&
        !!r.process_code && String(r.input_manifest_sha256 || '').length >= 16,
        report.result_envelope);
      check('X9_带回模型原文（解析留给主程序）', typeof r.raw_completion === 'string' && r.raw_completion.length > 0,
        { chars: String(r.raw_completion || '').length, finish_reason: r.finish_reason, usage: r.usage });
      check('X9_网关未自行解析出建议', !('recommendations' in r), { keys: Object.keys(r) });
      report.raw_completion_head = String(r.raw_completion || '').slice(0, 400);

      // ── X12：结果回包落盘 ───────────────────────────────────────────
      if (fs.existsSync(RESULT)) fs.unlinkSync(RESULT);
      await app.evaluate(({ dialog }, p) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
        dialog.showSaveDialogSync = () => p;
      }, RESULT);
      const saved = await win.evaluate(async (res) => window.api.cdp.exportResult(res), r);
      check('X12_回包文件产出', !!(saved && saved.ok) && fs.existsSync(RESULT) && fs.statSync(RESULT).size > 0,
        { ok: saved && saved.ok, path: RESULT, bytes: fs.existsSync(RESULT) ? fs.statSync(RESULT).size : 0 });
      report.result_file = RESULT;
    }
  } catch (e) {
    check('脚本整体', false, { error: String((e && e.stack) || e) });
  } finally {
    writeExit(failed === 0 ? 0 : 1);
    try { await app.close(); } catch (_) {}
    console.log(JSON.stringify({ checks: report.checks, elapsed: report.elapsed_seconds, envelope: report.result_envelope }, null, 2));
    setTimeout(() => process.exit(failed === 0 ? 0 : 1), 1200);
  }
}
main();
