/**
 * J60 复验 + 佐证器归因（同一次装机态启动里做完，省一次冷启动）
 *
 * ① **J60**：约束边界层（layer6）此前整层没进脱敏——真实测量值与真实安全区间原样出境，
 *    **直连与离线都一样**。修法是让 layer6 复用各层已写入 task_field_mappings 的映射
 *    （`desensitizeBoundValue`），取不到映射就剔除数值。这里重新导一次包，
 *    拿库里的真值逐个反查，并**同时**验证边界与字段值落在同一坐标系。
 *
 * ② **佐证器归因**：离线导入实测 33/33 条 `ml_delta` 全为 null。要判它是"佐证器坏了"
 *    还是"模型拒答"，只能直调 `predictEphemeral` 看它抛的是什么——
 *    错误对象自带的原因码是唯一证据（丢了它就只剩"服务不可用"这种糊涂结论）。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段6-佐证器归因与J60复验.js
 */
const fs = require('fs');
const path = require('path');
const lib = require('../真机取证引导库');

const ROOT = path.resolve(__dirname, '../../../..');
const OUTDIR = path.join(ROOT, 'docs/V6.7/取证/运行产物');
const PKGDIR = path.join(OUTDIR, '导出包');
const OUT = path.join(OUTDIR, 'j60-verifier-diagnosis.json');
const EXITFILE = path.join(OUTDIR, 'j60-verifier.exit');
const TASK_ID = Number(process.env.TARGET_TASK_ID || 5);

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
  const pageErrors = [];
  const { app, win } = await lib.boot(pageErrors);
  try {
    await lib.waitOverlaysGone(win);

    // ── ② 佐证器归因：直调 predictEphemeral，把它抛的东西原样记下来 ──────────
    const mlReady = await win.evaluate(async () => {
      const deadline = Date.now() + 180000;
      let last = null;
      while (Date.now() < deadline) {
        try {
          const r = await window.api.ml.health();
          last = r && r.data ? r.data : r;
          if (last && (last.healthy === true || last.status === 'healthy')) return { ready: true, last };
        } catch (e) { last = { error: String(e && e.message || e) }; }
        await new Promise(res => setTimeout(res, 3000));
      }
      return { ready: false, last };
    });
    check('ML 侧车就绪', !!(mlReady && mlReady.ready), mlReady);

    // ⚠ app.evaluate 的代码是 eval 出来的，作用域里**没有 require**（引导库坑 ⑩ 的近亲）。
    //   主进程里拿得到的是 process.mainModule.require。
    const diag = await app.evaluate(async ({ app: electronApp }, taskId) => {
      const req = process.mainModule.require.bind(process.mainModule);
      const path2 = req('path');
      const root = path2.dirname(electronApp.getAppPath());
      const load = (rel) => req(path2.join(electronApp.getAppPath(), rel));
      try {
        const { mlBridgeService } = load('dist/services/ml-bridge-service');
        const { processRepository } = load('dist/repositories/process-repository');
        const { taskContextBuilder } = load('dist/services/task-context-builder');
        const detail = processRepository.getTaskDetail(taskId);
        if (!detail) return { stage: 'task_detail', error: '任务详情取不到' };
        const ctx = taskContextBuilder.build(detail);
        try {
          const out = await mlBridgeService.predictEphemeral({ task_id: taskId, context_json: ctx });
          return { stage: 'ok', ood: out.ood_status, has_prediction: !!out.prediction_json };
        } catch (e) {
          // 错误对象自带的字段就是归因证据，别只取 message
          const err = e || {};
          return {
            stage: 'predictEphemeral_threw',
            message: String(err.message || err),
            name: err.name || null,
            reason_code: err.reasonCode || err.reason_code || null,
            abstain_reason: err.abstainReason || err.abstain_reason || null,
            input_coverage: err.inputCoverage || err.input_coverage || null,
            keys: Object.keys(err),
          };
        }
      } catch (e) { return { stage: 'setup_threw', error: String((e && e.stack) || e), root }; }
    }, TASK_ID);
    report.verifier_diagnosis = diag;
    check('佐证器复算的真实结局已取到（不是"服务不可用"这种糊涂结论）',
      !!(diag && diag.stage && diag.stage !== 'setup_threw'), diag);

    // ── ① J60 复验：重新导包，拿库里真值反查 ────────────────────────────────
    const task = await win.evaluate(async (id) => {
      const r = await window.api.task.getById(id); return r && r.data ? r.data : r;
    }, TASK_ID);
    const target = path.join(PKGDIR, task.task_code + '-j60.cdp');
    if (fs.existsSync(target)) fs.unlinkSync(target);
    await app.evaluate(({ dialog }, p) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
    }, target);
    const token = await win.evaluate(async () => {
      const r = await window.api.auth.requestCapability('CogniG2026', 'cdp:export');
      return r && r.data ? r.data.token : null;
    });
    const exported = await win.evaluate(async (arg) => {
      try {
        return await window.api.cdp.export(arg.id, '', {
          includeStrategyJson: true, includeMetrics: true,
          includeStageResults: true, includeProductResults: true,
        }, arg.token);
      } catch (e) { return { threw: String(e && e.message || e) }; }
    }, { id: TASK_ID, token });
    check('导出成功', !!(exported && exported.ok), exported);
    if (!exported || !exported.ok) throw new Error('导出失败，J60 判据无从谈起');

    const payload = JSON.parse(fs.readFileSync(target).subarray(36).toString('utf-8'));
    const flat = JSON.stringify(payload);
    const userMsg = (payload.request?.messages || []).find(m => m.role === 'user')?.content || '';
    const layer6 = (() => {
      const m = userMsg.match(/"layer6_constraint_boundary":\s*\[[\s\S]*?\n\s{4}\]/);
      return m ? m[0] : null;
    })();
    report.layer6_excerpt = layer6 ? layer6.slice(0, 900) : null;

    const dbPath = lib.snapshotDb(path.join(OUTDIR, 'db-快照-j60'));
    const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
    const db = new Database(dbPath, { readonly: true });
    const measured = db.prepare(
      'SELECT field_code, actual_value AS v FROM task_process_metric_values WHERE task_id=? AND actual_value IS NOT NULL'
    ).all(TASK_ID).map(r => ({ field_code: r.field_code, value: String(r.v) }));
    if (measured.length === 0) throw new Error('候选集为空：判据会恒真，拒绝出结论');
    const leaked = measured.filter(m => m.value.length >= 6 && flat.includes(m.value));
    check('J60·真实测量值不再出现在外发内容中',
      leaked.length === 0, { candidates: measured.length, leaked_count: leaked.length, leaked: leaked.slice(0, 6) });

    // 正向对照：layer6 里必须仍有数值（否则"整层删掉"也能让上面那条绿）
    const layer6HasNumbers = layer6 ? /"actual_value":\s*-?\d/.test(layer6) : false;
    check('J60·正向对照：约束边界仍带数值（不是把整层删了）',
      layer6HasNumbers, { has_numeric_actual_value: layer6HasNumbers, excerpt: (layer6 || '').slice(0, 200) });

    // 同坐标系：layer6 的 actual_value 必须能在 layer3 的脱敏值里找到同一个数
    const l3Values = [...userMsg.matchAll(/"actual_value":\s*(-?\d+(?:\.\d+)?)/g)].map(m => m[1]);
    const l6Values = layer6 ? [...layer6.matchAll(/"actual_value":\s*(-?\d+(?:\.\d+)?)/g)].map(m => m[1]) : [];
    const sharedCoord = l6Values.length > 0 && l6Values.every(v => l3Values.filter(x => x === v).length >= 2);
    check('J60·约束边界与字段值同坐标系（每个边界值在别处也出现过）',
      sharedCoord, { layer6_values: l6Values.slice(0, 8), layer6_count: l6Values.length, all_count: l3Values.length });

    db.close();
    report.page_errors = pageErrors;
  } catch (e) {
    check('脚本整体', false, { error: String((e && e.stack) || e) });
  } finally {
    writeExit(failed === 0 ? 0 : 1);
    try { await app.close(); } catch (_) {}
    console.log(JSON.stringify(report.checks, null, 2));
    lib.finish(failed === 0 ? 0 : 1);
  }
}
main();
