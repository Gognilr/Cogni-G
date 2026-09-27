'use strict';

/**
 * V6.8 Z1 装机实测回归：逐项脱敏预览必须与真实出境同一口径（R5）。
 *
 * 装机现场：提交时的预览列了 29 项「统计扰动（P1）」——那是一套独立的模拟算法
 * （无规则一律 3% 扰动、固定种子）；真实管线对原料/工艺指标默认走仿射变换+噪声，
 * 实际出境 17 项仿射值。另 12 项阶段结果/产品指标没有目标值，管线既不变换也不留
 * 映射，数值原样留在上下文里，发送前的策略覆盖检查因此整单阻断。
 *
 * 本门锁定三件事：
 *   ① 预览逐项取自本次真实管线运行（级别=管线实际策略，值=出境包里的值）；
 *   ② 无目标值的结果/产品按无量纲化（有基准）或 Laplace 扰动（无基准）覆盖，原值不出境；
 *   ③ 投影后的真实出境负载里这些字段的代号确实存在，且策略覆盖检查零问题。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const root = path.resolve(__dirname, '..');
const fixture = `z1p_${Date.now()}`;
let failed = 0;
let total = 0;
function test(name, run) {
  total++;
  try { run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

app.whenReady().then(() => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-z1p-'));
  try {
    app.setPath('userData', userData);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(userData, 'z1p.db'));
    const db = database.getDatabase();

    const processCode = `${fixture}_process`;
    db.prepare(`INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'Z1 parity fixture', 1)`).run(processCode);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_source,task_status,confidentiality_level,creator_name,process_code,target_summary)
      VALUES (?, ?, 'current_optimization','manual','draft','normal','Z1 fixture',?,'preview parity fixture')`)
      .run(`${fixture}_task`, `${fixture} task`, processCode).lastInsertRowid);
    const area = db.prepare(`INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,0)`)
      .run(taskId, 'Z1A', 'Z1区').lastInsertRowid;
    const stage = db.prepare(`INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,0)`)
      .run(taskId, area, 'Z1S', 'Z1段').lastInsertRowid;
    const unit = db.prepare(`INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,'reactor',0)`)
      .run(taskId, stage, 'Z1U', 'Z1单元').lastInsertRowid;

    // 取值刻意用不易撞车的小数，便于在出境包里逐字核对「原值是否残留」。
    // 产品表 actual_value_number 与 current_value_number 同值——与真实导入一致（装机实测 9 个产品原值经 actual_value 出境）。
    const metricCode = `${fixture}_rxn_temp`;
    const resultCode = `${fixture}_recycle_ratio`;   // 无目标、有极值 → 无量纲化
    const productNoRef = `${fixture}_gasoline_ron`;   // 无目标、无任何基准 → Laplace 扰动
    const productTarget = `${fixture}_gasoline_sulfur`; // 有目标 → 偏差率
    const productRef = `${fixture}_lco_density`;       // 无目标、有极值 → 无量纲化（产品层）
    const ORIG = { metric: 505.1237, result: 0.153719, noRef: 88.43217, target: 120.98731, ref: 0.934917 };

    db.prepare(`INSERT INTO task_process_metric_values
      (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit, is_external_send)
      VALUES (?,?,?,?,?,?,?,1)`).run(taskId, stage, unit, metricCode, '反应温度', ORIG.metric, '℃');
    db.prepare(`INSERT INTO task_stage_result_values
      (task_id, task_process_stage_id, result_code, result_name, current_value_number, unit)
      VALUES (?,?,?,?,?,'')`).run(taskId, stage, resultCode, '油浆回炼比', ORIG.result);
    db.prepare(`INSERT INTO task_product_result_values (task_id, field_code, field_name, current_value_number, actual_value_number, unit)
      VALUES (?,?,?,?,?,'')`).run(taskId, productNoRef, '催化汽油 RON', ORIG.noRef, ORIG.noRef);
    db.prepare(`INSERT INTO task_product_result_values (task_id, field_code, field_name, current_value_number, actual_value_number, target_value_number, unit)
      VALUES (?,?,?,?,?,100,'μg/g')`).run(taskId, productTarget, '催化汽油硫含量', ORIG.target, ORIG.target);
    db.prepare(`INSERT INTO task_product_result_values (task_id, field_code, field_name, current_value_number, actual_value_number, unit)
      VALUES (?,?,?,?,?,'g/cm³')`).run(taskId, productRef, 'LCO 密度', ORIG.ref, ORIG.ref);
    db.prepare(`INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES (?,?,0.9,0.96,'g/cm³',1)`)
      .run(productRef, 'LCO 密度');
    db.prepare(`INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES (?,?,0,0.3,'',1)`)
      .run(resultCode, '油浆回炼比');
    for (const [code, category, cls] of [
      [metricCode, 'process_metric', 'A'], [resultCode, 'stage_result', 'A'],
      [productNoRef, 'product', 'B'], [productTarget, 'product', 'B'], [productRef, 'product', 'B'],
    ]) {
      db.prepare(`INSERT INTO field_classification
        (field_code,field_category,classification,restore_whitelist,external_send_allowed,enabled)
        VALUES (?,?,?,0,1,1)`).run(code, category, cls);
    }

    const { processRepository } = require(path.join(root, 'dist', 'repositories', 'process-repository'));
    const { taskContextBuilder } = require(path.join(root, 'dist', 'services', 'task-context-builder'));
    const { desensitizationPipeline } = require(path.join(root, 'dist', 'services', 'desensitization-pipeline'));
    const { desensitizationService } = require(path.join(root, 'dist', 'services', 'desensitization-service'));
    const projection = require(path.join(root, 'dist', 'services', 'outbound', 'outbound-identity-projection'));
    const coverage = require(path.join(root, 'dist', 'services', 'outbound', 'outbound-policy-coverage'));

    const detail = processRepository.getTaskDetail(taskId);
    const desensitized = desensitizationPipeline.desensitize(taskId, taskContextBuilder.build(detail));
    const desJson = JSON.stringify(desensitized);
    const preview = desensitizationService.previewFromPipelineRun(taskId);
    const byCode = new Map(preview.fields.map(f => [f.field_code, f]));

    test('预览来源标注为真实管线，四个字段全部列出且零未覆盖', () => {
      assert.strictEqual(preview.source, 'pipeline');
      for (const code of [metricCode, resultCode, productNoRef, productTarget, productRef]) assert(byCode.has(code), `预览缺少 ${code}`);
      assert.strictEqual(preview.uncovered_count, 0, JSON.stringify(preview.fields.filter(f => f.level === 'UNCOVERED')));
    });

    test('预览级别等于管线实际策略：工艺指标=仿射、有目标产品=偏差率', () => {
      assert.strictEqual(byCode.get(metricCode).level, 'AFFINE');
      assert.strictEqual(byCode.get(metricCode).strategy_type, 'P2_AFFINE');
      assert.strictEqual(byCode.get(productTarget).level, 'DEVIATION');
      assert.strictEqual(byCode.get(productTarget).strategy_type, 'P1_DEVIATION');
    });

    test('无目标值的阶段结果（有极值基准）按无量纲化出境，原值不残留', () => {
      const f = byCode.get(resultCode);
      assert.strictEqual(f.strategy_type, 'DIMENSIONLESS');
      assert.strictEqual(f.level, 'DIMLESS');
      assert.strictEqual(Number(f.desensitized_value), Math.round((ORIG.result / 0.15) * 1e6) / 1e6);
      assert(!desJson.includes(String(ORIG.result)), '阶段结果原值仍在出境包里');
    });

    test('无目标值且无任何基准的产品指标降级为 Laplace 扰动，原值不残留', () => {
      const f = byCode.get(productNoRef);
      assert.strictEqual(f.strategy_type, 'STAT_PERTURB');
      assert.strictEqual(f.level, 'P1');
      assert(!desJson.includes(String(ORIG.noRef)), '产品指标原值仍在出境包里');
    });

    test('产品层无目标有基准：出境值是一次比值，不被残留清扫再除一次基准', () => {
      const f = byCode.get(productRef);
      assert.strictEqual(f.strategy_type, 'DIMENSIONLESS');
      const once = Math.round((ORIG.ref / 0.93) * 1e6) / 1e6;
      assert.strictEqual(Number(f.desensitized_value), once);
      const item = desensitized.layer5_product_quality.find(p => String(p.field_name || '').includes('_ratio')
        && p.current_value === once);
      assert(item, `产品层出境值不是一次比值 ${once}：${JSON.stringify(desensitized.layer5_product_quality)}`);
    });

    test('产品层扰动值原样出境，不被残留清扫替换为「已剔除」', () => {
      assert(!desJson.includes('[已剔除-无可用脱敏映射]'), '出境包里出现了被误剔除的已脱敏值');
    });

    test('预览展示的每个出境值都逐字出现在真实出境包里（不是另算的一套）', () => {
      for (const f of preview.fields) {
        assert(desJson.includes(String(f.desensitized_value)),
          `${f.field_code} 预览值 ${f.desensitized_value} 不在出境包里`);
      }
      assert(!desJson.includes(String(ORIG.metric)), '工艺指标原值仍在出境包里');
      assert(!desJson.includes(String(ORIG.target)), '有目标产品的原值仍在出境包里');
    });

    test('旧模拟预览与真实管线口径不同（证明 IPC 已不再用它）', () => {
      const legacy = desensitizationService.previewDesensitizedPayload(taskId);
      const legacyMetric = legacy.fields.find(f => f.field_code === metricCode);
      assert.strictEqual(legacyMetric.level, 'P1', '旧模拟器口径变了，本条对照需重审');
      const ipcSource = fs.readFileSync(path.join(root, 'dist', 'main', 'ipc', 'audit.js'), 'utf8');
      const previewFull = ipcSource.slice(ipcSource.indexOf("'desensitization:previewFull'"));
      const handlerBody = previewFull.slice(0, previewFull.indexOf('ipcMain.handle(', 10));
      assert(/previewFromPipelineRun\(/.test(handlerBody), 'previewFull 未使用真实管线预览');
      assert(!/previewDesensitizedPayload\(/.test(handlerBody), 'previewFull 仍在调用模拟预览');
    });

    test('投影后的真实出境负载含这些字段的代号，且策略覆盖检查零问题', () => {
      const outbound = projection.projectOutboundIdentityPayload(taskId, desensitized);
      const serialized = JSON.stringify(outbound);
      const aliases = db.prepare(`SELECT original_field_code, desensitized_value FROM task_field_mappings
        WHERE task_id=? AND strategy_type='FIELD_ALIAS'`).all(taskId);
      for (const code of [resultCode, productNoRef, productRef]) {
        const alias = aliases.find(a => a.original_field_code === code);
        assert(alias && serialized.includes(alias.desensitized_value), `${code} 的代号不在出境负载里（覆盖检查对它恒真）`);
      }
      assert.deepStrictEqual(coverage.inspectOutboundPolicyCoverage(taskId, outbound), []);
    });
  } catch (error) {
    failed++;
    console.error('  ✗ 夹具执行失败\n    ' + (error && error.stack || error));
  } finally {
    try { require(path.join(root, 'dist', 'main', 'database')).closeDatabase?.(); } catch { /* ignore */ }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`[V68-Z1-PREVIEW-PARITY] ${total - failed}/${total} 通过`);
    // 本文件 require('electron')：退出码必须硬落，否则 app.quit() 会吞掉失败。
    process.exit(failed ? 1 : 0);
  }
});
