'use strict';

/**
 * V6.8 F2（负责人 2026-09-29 裁定「按建议」）：统计扰动与调整建议的还原。
 *
 * 缺陷（2026-09-29 云端复审推导）：
 *   · 工艺参数（layer3）走统计扰动时，六个量各自独立加噪、噪声按 |值|×10%（502.9 ℃ → 尺度约 25 ℃），
 *     记账的是另一次抽样（noise_sample）；模型给出的建议区间落在扰动坐标里，还原时没有 STAT_PERTURB 分支，
 *     原样当真值展示——专家看到「升 15 ℃」，模型本意是「升 3–5 ℃」。
 *   · 原料/结果/产品层的统计扰动虽然记了实际 noise，还原同样不扣。
 *
 * 本门锁定：
 *   ① 工艺参数命中统计扰动规则 → 回落可精确还原的默认仿射，并记 p1_refused；
 *   ② 工艺参数无量纲化缺基准 → 不再降级为统计扰动，同样回落仿射；
 *   ③ 回落后的工艺参数建议值按仿射还原到真实坐标（真实当前值 + 模型给出的调整量）；
 *   ④ 产品层统计扰动：出境值 = 原值 + 已记账 noise；V2 建议区间扣回 noise；
 *   ⑤ 扁平建议：recommended_value 扣回 noise，adjustment_amount 原样即真实调整量；
 *   ⑥ 旧版只记 noise_sample 的行不拿另一次抽样去扣（保持不还原，不制造第二种错误）；
 *   ⑦ 界面：预览下拉对工艺参数置灰 P1；策略说明不再把 P1 推荐给工艺参数，也不再称「固定随机种子」。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const root = path.resolve(__dirname, '..');
const fixture = `f2p_${Date.now()}`;
let failed = 0;
let total = 0;
function test(name, run) {
  total++;
  try { run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const near = (actual, expected, tol, msg) => assert(Math.abs(Number(actual) - expected) <= tol, `${msg}：期望 ${expected}，实得 ${actual}`);

app.whenReady().then(() => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-f2p-'));
  try {
    app.setPath('userData', userData);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(userData, 'f2p.db'));
    const db = database.getDatabase();

    const processCode = `${fixture}_process`;
    db.prepare(`INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'F2 fixture', 1)`).run(processCode);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_source,task_status,confidentiality_level,creator_name,process_code,target_summary)
      VALUES (?, ?, 'current_optimization','manual','draft','normal','F2 fixture',?,'F2 fixture')`)
      .run(`${fixture}_task`, `${fixture} task`, processCode).lastInsertRowid);
    const area = db.prepare(`INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,0)`)
      .run(taskId, 'F2A', 'F2区').lastInsertRowid;
    const stage = db.prepare(`INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,0)`)
      .run(taskId, area, 'F2S', 'F2段').lastInsertRowid;
    const unit = db.prepare(`INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,'reactor',0)`)
      .run(taskId, stage, 'F2U', 'F2单元').lastInsertRowid;

    const metricP1 = `${fixture}_rxn_temp`;      // 显式统计扰动规则
    const metricDimless = `${fixture}_cat_oil`;  // 无量纲化规则、无任何基准
    const productP1 = `${fixture}_gasoline_ron`; // 无目标无基准 → 产品层默认统计扰动
    const legacyCode = `${fixture}_legacy`;      // 旧版只记 noise_sample
    const ORIG = { metricP1: 502.9137, metricDimless: 5.4913, productP1: 88.43217 };

    const insertMetric = db.prepare(`INSERT INTO task_process_metric_values
      (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit, is_external_send)
      VALUES (?,?,?,?,?,?,?,1)`);
    insertMetric.run(taskId, stage, unit, metricP1, '反应温度', ORIG.metricP1, '℃');
    insertMetric.run(taskId, stage, unit, metricDimless, '剂油比', ORIG.metricDimless, '');
    db.prepare(`INSERT INTO task_product_result_values (task_id, field_code, field_name, current_value_number, actual_value_number, unit)
      VALUES (?,?,?,?,?,'')`).run(taskId, productP1, '催化汽油 RON', ORIG.productP1, ORIG.productP1);
    for (const [code, category] of [[metricP1, 'process_metric'], [metricDimless, 'process_metric'], [productP1, 'product'], [legacyCode, 'product']]) {
      db.prepare(`INSERT INTO field_classification
        (field_code,field_category,classification,restore_whitelist,external_send_allowed,enabled)
        VALUES (?,?,'A',1,1,1)`).run(code, category);
    }
    const insertRule = db.prepare(`INSERT INTO desensitization_rules (rule_code, target_field_code, target_field_category, strategy_type,
      allow_external_send, enabled, created_at, updated_at) VALUES (?, ?, 'process', ?, 1, 1, datetime('now'), datetime('now'))`);
    insertRule.run(`${fixture}-p1`, metricP1, 'statistical_perturbation');
    insertRule.run(`${fixture}-dimless`, metricDimless, 'dimensionless');

    const { processRepository } = require(path.join(root, 'dist', 'repositories', 'process-repository'));
    const { taskContextBuilder } = require(path.join(root, 'dist', 'services', 'task-context-builder'));
    const { desensitizationPipeline } = require(path.join(root, 'dist', 'services', 'desensitization-pipeline'));
    const { auditRepository } = require(path.join(root, 'dist', 'repositories', 'audit-repository'));

    desensitizationPipeline.desensitize(taskId, taskContextBuilder.build(processRepository.getTaskDetail(taskId)));
    const restoreJson = (payload) => desensitizationPipeline.restore(taskId, payload).restored_json;
    const mappingOf = (code) => db.prepare(`SELECT strategy_type, desensitized_value, strategy_params_json FROM task_field_mappings
      WHERE task_id=? AND original_field_code=? AND strategy_type != 'FIELD_ALIAS' ORDER BY id DESC LIMIT 1`).get(taskId, code);

    test('① 工艺参数命中统计扰动规则 → 回落仿射并记 p1_refused', () => {
      const row = mappingOf(metricP1);
      assert(row, '夹具前提：该字段应有映射');
      assert.strictEqual(row.strategy_type, 'P2_AFFINE', `仍走了 ${row.strategy_type}`);
      assert.strictEqual(JSON.parse(row.strategy_params_json).p1_refused, 'rule_statistical_perturbation');
      const perturbRows = db.prepare(`SELECT COUNT(*) AS n FROM task_field_mappings WHERE task_id=? AND original_field_code=? AND strategy_type='STAT_PERTURB'`)
        .get(taskId, metricP1).n;
      assert.strictEqual(perturbRows, 0, '工艺参数仍写出了统计扰动映射');
    });

    test('② 工艺参数无量纲化缺基准 → 不降级统计扰动，回落仿射', () => {
      const row = mappingOf(metricDimless);
      assert.strictEqual(row.strategy_type, 'P2_AFFINE', `仍走了 ${row.strategy_type}`);
      assert.strictEqual(JSON.parse(row.strategy_params_json).p1_refused, 'dimensionless_no_ref');
    });

    test('③ 回落后的工艺参数建议区间还原到真实坐标（真实当前值 + 调整量）', () => {
      const p = JSON.parse(mappingOf(metricP1).strategy_params_json);
      const toSent = (x) => p.a * x + p.b + p.epsilon;
      const restored = restoreJson({ recommendations: [{ suggestion_five_part: {
        action: { action_target_code: metricP1, action_target_name: 'x', action_direction: 'increase' },
        magnitude: { suggested_range_min: toSent(ORIG.metricP1 + 3), suggested_range_max: toSent(ORIG.metricP1 + 5), unit: '℃' },
      } }] });
      const mag = restored.recommendations[0].suggestion_five_part.magnitude;
      near(mag.suggested_range_min, ORIG.metricP1 + 3, 1e-3, '下限');
      near(mag.suggested_range_max, ORIG.metricP1 + 5, 1e-3, '上限');
    });

    const productRow = mappingOf(productP1);
    const productParams = JSON.parse(productRow.strategy_params_json || '{}');
    const sentProduct = Number(productRow.desensitized_value);

    test('④ 产品层统计扰动：出境值 = 原值 + 已记账 noise', () => {
      assert.strictEqual(productRow.strategy_type, 'STAT_PERTURB', '夹具前提：无目标无基准产品走统计扰动');
      assert.strictEqual(typeof productParams.noise, 'number', '未记账实际施加的 noise');
      near(sentProduct, ORIG.productP1 + productParams.noise, 2e-4, '出境值与记账 noise 不一致');
    });

    test('④ V2 建议区间扣回 noise，回到真实坐标', () => {
      const restored = restoreJson({ recommendations: [{ suggestion_five_part: {
        action: { action_target_code: productP1, action_target_name: 'x', action_direction: 'increase' },
        magnitude: { suggested_range_min: sentProduct + 0.5, suggested_range_max: sentProduct + 1.2, unit: '' },
      } }] });
      const mag = restored.recommendations[0].suggestion_five_part.magnitude;
      near(mag.suggested_range_min, ORIG.productP1 + 0.5, 1e-3, '下限未扣回 noise');
      near(mag.suggested_range_max, ORIG.productP1 + 1.2, 1e-3, '上限未扣回 noise');
    });

    test('⑤ 扁平建议：推荐值扣回 noise，调整量原样即真实调整量', () => {
      const restored = restoreJson({ quality_predictions: [
        { field_code: productP1, recommended_value: sentProduct + 0.8, adjustment_amount: 0.8 },
      ] });
      const item = restored.quality_predictions[0];
      near(item.recommended_value_restored, ORIG.productP1 + 0.8, 1e-3, '推荐值未扣回 noise');
      assert.strictEqual(item.adjustment_amount_restored, 0.8);
    });

    test('⑥ 旧版只记 noise_sample 的行不拿另一次抽样去扣', () => {
      auditRepository.createTaskFieldMapping({
        task_id: taskId, external_call_id: null, target_field_category: 'product', original_field_code: legacyCode,
        original_field_name: '旧行', original_value: '', desensitized_value: '100', strategy_type: 'STAT_PERTURB',
        strategy_params_json: JSON.stringify({ noise_sample: 7.5, epsilon_budget: 2.0 }),
      });
      const restored = restoreJson({ quality_predictions: [
        { field_code: legacyCode, recommended_value: 101 },
      ] });
      assert.strictEqual(restored.quality_predictions[0].recommended_value_restored, undefined, '用 noise_sample 做了还原');
    });

    test('⑦ 界面：工艺参数 P1 置灰；策略说明不再推荐给工艺参数、不再称固定随机种子（源码锁定）', () => {
      const src = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-center.js'), 'utf8');
      assert(/f\.category === 'metric'[\s\S]{0,120}<option value="P1" disabled>/.test(src), '工艺参数的 P1 选项未置灰');
      assert(!src.includes('温度、流量、压力、浓度等连续型工艺参数'), '策略说明仍把 P1 推荐给工艺参数');
      assert(!src.includes('使用固定随机种子以便查看效果'), '仍保留「固定随机种子」陈旧说明');
    });
  } catch (error) {
    failed++;
    console.error('  ✗ 夹具执行失败\n    ' + (error && error.stack || error));
  } finally {
    try { require(path.join(root, 'dist', 'main', 'database')).closeDatabase?.(); } catch { /* ignore */ }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`[V68-F2-PERTURB-RESTORE] ${total - failed}/${total} 通过`);
    process.exit(failed ? 1 : 0);
  }
});
