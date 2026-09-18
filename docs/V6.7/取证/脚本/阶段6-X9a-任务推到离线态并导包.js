/**
 * 阶段 6 · X9 前置：把一个任务推到「等待离线结果」并为它导出 .cdp
 *
 * 为什么必须是这个任务自己的包：`task:receiveOfflineResult` 会把回包里的
 * `input_manifest_sha256` 和**本任务**已登记的导出记录逐条比对（`exportHashes`），
 * 拿别的任务的包顶会红在 `SOURCE_HASH_MISMATCH`。
 *
 * 为什么不是走完全生命周期的 AT-20260918-BC9482AD：它已 `archived`，
 * 而导入离线结果硬要求 `task_status='awaiting_offline_result'`。
 *
 * 这里复刻的是 `page-task-center.js` 的 `executeSubmitTask()` 在「只勾离线导出」
 * 时的原样顺序：requestCapability → cdp.export → transition(awaiting_offline_result)。
 * 状态迁移全部走产品自己的状态机（analysis_failed → ready_for_review →
 * awaiting_offline_result 都在 `TaskStateMachine.transitions` 表内），没有强写库。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段6-X9a-任务推到离线态并导包.js
 */
const fs = require('fs');
const path = require('path');
const lib = require('../真机取证引导库');

const ROOT = path.resolve(__dirname, '../../../..');
const OUTDIR = path.join(ROOT, 'docs/V6.7/取证/运行产物');
const PKGDIR = path.join(OUTDIR, '导出包');
const OUT = path.join(OUTDIR, 'x9a-offline-ready.json');
const EXITFILE = path.join(OUTDIR, 'x9a.exit');

const TASK_ID = Number(process.env.TARGET_TASK_ID || 5);   // AT-20260918-960F733B

const report = { generated_at: new Date().toISOString(), task_id: TASK_ID, checks: {}, page_errors: [] };
let failed = 0;
const check = (name, ok, detail) => { report.checks[name] = { pass: !!ok, detail }; if (!ok) failed++; };
const writeExit = (code) => {
  fs.mkdirSync(OUTDIR, { recursive: true });
  report.failed_checks = failed; report.exit_code = code;
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(EXITFILE, String(code), 'utf8');
};

async function main() {
  fs.mkdirSync(PKGDIR, { recursive: true });
  const pageErrors = [];
  const { app, win } = await lib.boot(pageErrors);
  try {
    await lib.waitOverlaysGone(win);
    const operator = await win.evaluate(() => window.currentOperatorName || '李工');

    const before = await win.evaluate(async (id) => {
      const r = await window.api.task.getById(id); return r && r.data ? r.data : r;
    }, TASK_ID);
    report.task_before = { task_code: before.task_code, task_status: before.task_status };

    // ── 按状态机合法路径推到「等待离线结果」 ───────────────────────────
    const hops = [];
    const want = ['ready_for_review', 'awaiting_offline_result'];
    for (const to of want) {
      const cur = await win.evaluate(async (id) => {
        const r = await window.api.task.getById(id); return (r && r.data ? r.data : r).task_status;
      }, TASK_ID);
      if (cur === to) { hops.push({ to, skipped: '已在该状态' }); continue; }
      const res = await win.evaluate(async (arg) => {
        try { return await window.api.task.transition(arg.id, arg.to, arg.op); }
        catch (e) { return { threw: String(e && e.message || e) }; }
      }, { id: TASK_ID, to, op: operator });
      hops.push({ from: cur, to, result: res });
    }
    report.transitions = hops;

    const mid = await win.evaluate(async (id) => {
      const r = await window.api.task.getById(id); return r && r.data ? r.data : r;
    }, TASK_ID);
    check('任务已处于等待离线结果', mid.task_status === 'awaiting_offline_result',
      { task_status: mid.task_status, hops });

    // ── 为它导出自己的 .cdp（真 IPC，只打桩保存对话框的落点） ──────────
    const target = path.join(PKGDIR, mid.task_code + '.cdp');
    if (fs.existsSync(target)) fs.unlinkSync(target);
    await app.evaluate(({ dialog }, p) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
      dialog.showSaveDialogSync = () => p;
    }, target);

    const granted = await win.evaluate(async () => {
      const r = await window.api.auth.requestCapability('CogniG2026', 'cdp:export');
      return r && r.data ? r.data.token : null;
    });
    check('Capability 令牌签发成功', !!granted, { token_len: granted ? granted.length : 0 });

    const exported = await win.evaluate(async (arg) => {
      try {
        return await window.api.cdp.export(arg.id, '', {
          includeStrategyJson: true, includeMetrics: true,
          includeStageResults: true, includeProductResults: true,
        }, arg.token);
      } catch (e) { return { threw: String(e && e.message || e) }; }
    }, { id: TASK_ID, token: granted });
    check('导出返回 ok', !!(exported && exported.ok), exported);
    check('产出 .cdp 文件', fs.existsSync(target) && fs.statSync(target).size > 36,
      { path: target, bytes: fs.existsSync(target) ? fs.statSync(target).size : 0 });
    report.exported = { path: target, file_hash: exported && exported.fileHash, task_code: mid.task_code };

    report.page_errors = pageErrors;
  } catch (e) {
    check('脚本整体', false, { error: String((e && e.stack) || e) });
  } finally {
    writeExit(failed === 0 ? 0 : 1);
    try { await app.close(); } catch (_) {}
    console.log(JSON.stringify(report, null, 2));
    lib.finish(failed === 0 ? 0 : 1);
  }
}
main();
