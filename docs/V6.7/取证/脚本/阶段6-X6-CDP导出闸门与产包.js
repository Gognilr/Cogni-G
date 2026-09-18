/**
 * 阶段 6 · X6：主程序导出 .cdp
 *
 * 判据：需 `offline.cdp` 证 + Capability Token；产出文件。
 *
 * 取证方式说明（重要，别当成"绕过"）：
 *   `cdp:export` 的最后一步是原生 showSaveDialog，Playwright 驱不了。
 *   这里**只打桩保存对话框的路径选择**（引导库坑 ⑤ 的同款手法），
 *   IPC 上游的 sender 校验 / 导出授权 / requireAuth / **许可证 offline.cdp** /
 *   **Capability 一次性令牌** / 令牌桶限流 全部真实执行。
 *   闸门本身另有两条正面负例（空令牌、伪造令牌），不靠"没出问题"推断。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段6-X6-CDP导出闸门与产包.js
 * 产物：运行产物/x6-cdp-export.json + 运行产物/导出包/<task_code>.cdp
 */
const fs = require('fs');
const path = require('path');
const lib = require('../真机取证引导库');

const ROOT = path.resolve(__dirname, '../../../..');
const OUTDIR = path.join(ROOT, 'docs/V6.7/取证/运行产物');
const PKGDIR = path.join(OUTDIR, '导出包');
const OUT = path.join(OUTDIR, 'x6-cdp-export.json');
const EXITFILE = path.join(OUTDIR, 'x6-cdp-export.exit');

const TASK_ID = Number(process.env.TARGET_TASK_ID || 2);   // AT-20260918-BC9482AD（走完全生命周期）

const report = { generated_at: new Date().toISOString(), task_id: TASK_ID, checks: {}, page_errors: [] };
let failed = 0;
const check = (name, ok, detail) => { report.checks[name] = { pass: !!ok, detail }; if (!ok) failed++; };

function writeExit(code) {
  fs.mkdirSync(OUTDIR, { recursive: true });
  report.failed_checks = failed;
  report.exit_code = code;
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(EXITFILE, String(code), 'utf8');
}

async function main() {
  fs.mkdirSync(PKGDIR, { recursive: true });
  const pageErrors = [];
  const { app, win } = await lib.boot(pageErrors);
  try {
    await lib.waitOverlaysGone(win);

    // 任务身份（从产品自己的 IPC 读，不从库里猜）
    const task = await win.evaluate(async (id) => {
      const r = await window.api.task.getById(id);
      return r && r.data ? r.data : r;
    }, TASK_ID).catch(e => ({ error: String(e) }));
    report.task = task && { task_code: task.task_code, task_status: task.task_status, process_code: task.process_code };

    // ── 闸门负例 1：空 Capability 令牌 ────────────────────────────────
    const noToken = await win.evaluate(async (id) => {
      try { return await window.api.cdp.export(id, '', { includeStrategyJson: true, includeMetrics: true, includeStageResults: true, includeProductResults: true }, ''); }
      catch (e) { return { threw: String(e && e.message || e) }; }
    }, TASK_ID);
    check('闸门_空令牌被拒', !!noToken && noToken.ok !== true, noToken);

    // ── 闸门负例 2：伪造令牌 ─────────────────────────────────────────
    const fakeToken = await win.evaluate(async (id) => {
      try { return await window.api.cdp.export(id, '', { includeStrategyJson: true }, 'forged-' + 'a'.repeat(40)); }
      catch (e) { return { threw: String(e && e.message || e) }; }
    }, TASK_ID);
    check('闸门_伪造令牌被拒', !!fakeToken && fakeToken.ok !== true, fakeToken);

    // ── 许可证：offline.cdp 在不在当前证里（读产品自己的许可证状态） ──
    const lic = await win.evaluate(async () => {
      try { const r = await window.api.license.getStatus(); return r && r.data ? r.data : r; }
      catch (e) { return { error: String(e && e.message || e) }; }
    });
    const feats = (lic && (lic.features || (lic.payload && lic.payload.features))) || [];
    report.license = { tier: lic && lic.tier, features: feats, expires_at: lic && lic.expires_at };
    check('许可证含 offline.cdp', Array.isArray(feats) && feats.includes('offline.cdp'), { features: feats });

    // ── 真令牌（走后端真实签发，与界面弹框换来的完全一样） ───────────
    const granted = await win.evaluate(async () => {
      const r = await window.api.auth.requestCapability('CogniG2026', 'cdp:export');
      return r && r.data ? { ok: r.ok, token: r.data.token } : { ok: false, raw: r };
    });
    check('Capability 令牌签发成功', !!(granted && granted.token), { ok: granted && granted.ok, token_len: granted && granted.token ? granted.token.length : 0 });
    if (!granted || !granted.token) throw new Error('拿不到 Capability 令牌，后续导出无法进行');

    // ── 打桩保存对话框的落点，然后走真实 IPC 导出 ────────────────────
    const code = (report.task && report.task.task_code) || ('task_' + TASK_ID);
    const target = path.join(PKGDIR, code + '.cdp');
    if (fs.existsSync(target)) fs.unlinkSync(target);
    await app.evaluate(({ dialog }, p) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
      dialog.showSaveDialogSync = () => p;
    }, target);

    const exported = await win.evaluate(async ({ id, token }) => {
      try { return await window.api.cdp.export(id, '', { includeStrategyJson: true, includeMetrics: true, includeStageResults: true, includeProductResults: true }, token); }
      catch (e) { return { threw: String(e && e.message || e) }; }
    }, { id: TASK_ID, token: granted.token });
    check('导出返回 ok', !!(exported && exported.ok), exported);

    const exists = fs.existsSync(target);
    const size = exists ? fs.statSync(target).size : 0;
    check('产出 .cdp 文件', exists && size > 36, { path: target, bytes: size });
    if (exists) {
      const buf = fs.readFileSync(target);
      check('文件以 CDP1 魔数开头', buf.subarray(0, 4).toString('ascii') === 'CDP1', { head: buf.subarray(0, 4).toString('ascii') });
      report.exported_file = { path: target, bytes: size, file_hash: exported && exported.fileHash };
    }

    // ── 同一枚令牌不可重放（一次性消费） ─────────────────────────────
    const replay = await win.evaluate(async ({ id, token }) => {
      try { return await window.api.cdp.export(id, '', { includeStrategyJson: true }, token); }
      catch (e) { return { threw: String(e && e.message || e) }; }
    }, { id: TASK_ID, token: granted.token });
    check('令牌不可重放', !!replay && replay.ok !== true, replay);

    // ── 数据侧 + 审计侧 ──────────────────────────────────────────────
    // ⚠ `cdp:listExports` / `cdp:import` / `cdp:verify` 三个 handler **没有 preload 桥**
    //   （preload 的 cdp 段只有 export / pickResultFile）——渲染层调不到，只能读库。
    report.unbridged_cdp_ipc = ['cdp:listExports', 'cdp:import', 'cdp:verify'];
    await app.evaluate(async ({ app: electronApp }) => {
      // 让主进程把 WAL 落盘，随后的库快照才看得到本次写入
      return electronApp.getPath('userData');
    });
    await win.waitForTimeout(1500);
    const dbPath = lib.snapshotDb(path.join(OUTDIR, 'db-快照-x6'));
    const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
    const db = new Database(dbPath, { readonly: true });
    const logs = db.prepare('SELECT id, task_id, export_file_path, export_hash, import_status, exported_at FROM task_export_logs WHERE task_id=? ORDER BY id DESC LIMIT 5').all(TASK_ID);
    report.export_logs = logs;
    check('导出台账落行', logs.length > 0 && !!logs[0].export_file_path, { count: logs.length, latest: logs[0] });
    const audit = db.prepare("SELECT action_code, action_target_type, action_target_id, operator_name, created_at FROM audit_logs WHERE action_target_type='analysis_task' AND action_target_id=? ORDER BY id DESC LIMIT 12").all(TASK_ID);
    report.recent_audit = audit;
    db.close();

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
