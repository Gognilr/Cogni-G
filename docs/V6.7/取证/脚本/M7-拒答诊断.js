/**
 * 诊断（不是判据）：ML 侧车为什么对本任务拒答（`H5 自适应不确定性拒答：证据不足`）。
 *
 * 做法：主进程里把 `MlBridgeService.prototype` 上的两个断言临时换成空函数，
 * 再调 `predictEphemeral`（**不落库**）拿回侧车的原始输出，看 decision / reason_codes /
 * source / 应用域证据到底是什么。诊断完把原函数装回去。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-abstain-diagnosis.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app; const win = booted.win;
    await win.waitForTimeout(5000);

    rec.diagnosis = await app.evaluate(async () => {
      const req = process.mainModule.require.bind(process.mainModule);
      const ap = req('electron').app.getAppPath();
      const p = req('path');
      const db = req(p.join(ap, 'dist', 'main', 'database')).getDatabase();
      const bridgeMod = req(p.join(ap, 'dist', 'services', 'ml-bridge-service'));
      const bridge = bridgeMod.mlBridgeService;
      const proto = Object.getPrototypeOf(bridge);

      const task = db.prepare('SELECT id,process_code FROM analysis_tasks ORDER BY id DESC LIMIT 1').get();
      const contextRow = db.prepare('SELECT COUNT(*) n FROM task_process_metric_values WHERE task_id=?').get(task.id);

      const savedAbstain = proto.assertPredictionNotAbstained;
      const savedBlocked = proto.assertFeatureContractNotBlocked;
      proto.assertPredictionNotAbstained = function () {};
      proto.assertFeatureContractNotBlocked = function () {};
      // 侧车冷启动要几十秒，别把"还没起来"当成"拒答"。
      let healthy = false;
      for (let i = 0; i < 30 && !healthy; i += 1) {
        try { healthy = await bridge.isHealthy(); } catch (e) { healthy = false; }
        if (!healthy) await new Promise(r => setTimeout(r, 3000));
      }
      // 直接问侧车：fcc 这束引擎到底有没有加载到模型。
      let healthFcc = null; let healthDefault = null; let healthErr = null;
      try {
        healthFcc = await bridge.callMLService('/health', { process_code: 'fcc' });
        healthDefault = await bridge.callMLService('/health', {});
      } catch (e) { healthErr = String((e && e.message) || e); }

      // J48：先按工艺等那束引擎热起来，否则拿到的是公式回退，看不到真正的拒答理由。
      let warmError = null;
      try { await bridge.awaitProcessEngineReady(task.process_code, 180000); }
      catch (e) { warmError = String((e && e.message) || e); }
      // 用**产品自己那条链用的同一个上下文包**，否则 missing_features 全是夹具造成的假象。
      let contextPackage = {};
      let contextError = null;
      try {
        const processRepo = req(p.join(ap, 'dist', 'repositories', 'process-repository'));
        const builder = req(p.join(ap, 'dist', 'services', 'task-context-builder'));
        const detail = processRepo.processRepository.getTaskDetail(task.id);
        contextPackage = builder.taskContextBuilder.build(detail);
      } catch (e) { contextError = String((e && e.message) || e); }

      let output = null; let error = null;
      try {
        output = await bridge.predictEphemeral({ task_id: task.id, context_json: contextPackage });
      } catch (e) { error = String((e && e.message) || e); }
      proto.assertPredictionNotAbstained = savedAbstain;
      proto.assertFeatureContractNotBlocked = savedBlocked;

      let parsed = null;
      try { parsed = JSON.parse((output && output.prediction_json) || 'null'); } catch (e) { parsed = { parseError: String(e) }; }
      return {
        task,
        侧车健康: healthy,
        warmError,
        contextError,
        上下文键: contextPackage ? Object.keys(contextPackage) : null,
        healthErr,
        fcc健康: healthFcc,
        默认工艺健康: healthDefault && { capabilities: healthDefault.capabilities, model_dir: healthDefault.model_dir },
        任务过程值行数: contextRow && contextRow.n,
        error,
        model_version: output && output.model_version,
        abstained: output && output.abstained,
        uncertainty_decision: output && output.uncertainty_decision,
        顶层键: output ? Object.keys(output) : null,
        prediction_keys: parsed ? Object.keys(parsed) : null,
        source: parsed && parsed.source,
        no_model_note: parsed && parsed.no_model_note,
        abstain_reasons: parsed && parsed.abstain_reasons,
        supplement_evidence: parsed && parsed.supplement_evidence,
        uncertainty: parsed && parsed.uncertainty,
        ood_status: parsed && parsed.ood_status,
        applicability_domain: parsed && parsed.applicability_domain,
        input_coverage: parsed && parsed.input_coverage,
        feature_alignment: parsed && parsed.feature_alignment,
        预测条数: parsed && Array.isArray(parsed.predictions) ? parsed.predictions.length : null,
        首条预测: parsed && Array.isArray(parsed.predictions) ? parsed.predictions[0] : null,
      };
    });
    save();
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
