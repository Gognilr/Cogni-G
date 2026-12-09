'use strict';

/** S76/S77/S85/S78/S79 What-if、原料替代、黄金批次经济增强、寻优与碳排领域测试。 */
async function run(ctx) {
  const { R, path, dbMod, taskRepo, graphRepo, mlBridge, section, t, skip, assert, assertEq, assertNotNull } = ctx;

  // Test-only: use the same persisted process revision as maintained application callers.
  // This does not enable any retired economic user interface.
  async function trainFixture(zdb, processCode, featureCols, labelCols, samples) {
    const { saveTrainingConfig } = require(path.join(R, 'dist/services/ml-training-config'));
    const { WINDOW_FEATURE_SCHEMA_CURRENT_HASH } = require(path.join(R, 'dist/shared/ml/window-feature-schema'));
    const cfg = saveTrainingConfig(zdb, processCode, {
      featureCols, labelCols, validation: { mode: 'random_kfold', folds: 5 },
    }, { name: 'S76/S78 synthetic regression' });
    const run = await mlBridge.trainConfiguredSamples(cfg, samples, require('node:crypto').randomUUID(), false, WINDOW_FEATURE_SCHEMA_CURRENT_HASH);
    assert(run.result && run.result.ok === true, 'Synthetic process training must accept the persisted revision');
  }

  section('S76 V4.0 A4 What-if 利润推演（虚拟覆盖 / 系数降级 / ML 嵌套覆盖）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let whatIf76 = null, econCalc76 = null;
    try { ({ whatIfService: whatIf76 } = require(path.join(R, 'dist/services/whatif-service'))); } catch (e) { /* skip */ }
    try { ({ economicCalcService: econCalc76 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    if (!zdb || !whatIf76 || !econCalc76 || !taskRepo) {
      for (let _i = 0; _i < 4; _i++) skip('S76 依赖缺失');
    } else {
      const stamp76 = Date.now();
      const book76 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S76账套','CNY',1)").run().lastInsertRowid;
      zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s76_prod','product','S76产品','t')").run();
      zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s76_energy','energy','S76电力','kWh')").run();
      zdb.prepare("INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, 's76_prod', 100, 't')").run(book76);
      zdb.prepare("INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, 's76_energy', 0.5, 'kWh')").run(book76);
      zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES ('s76_y','s76_prod','output')").run();
      zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES ('s76_energy_kwh','s76_energy','consume')").run();
      zdb.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, safe_range_min, safe_range_max, updated_at) VALUES ('s76_x1','S76温度','process','C',0,20,datetime('now'))").run();
      zdb.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, safe_range_min, safe_range_max, updated_at) VALUES ('s76_x2','S76停留时间','process','min',0,5,datetime('now'))").run();
      zdb.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at) VALUES ('s76_y','S76产量','product','t',datetime('now'))").run();
      zdb.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at) VALUES ('s76_energy_kwh','S76电耗','process','kWh',datetime('now'))").run();
      zdb.prepare("INSERT OR REPLACE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES ('s76_x1','S76温度',0,20,'C',1)").run();
      zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES ('s76_x1','per_unit_change',40,'CNY')").run();

      function mkS76Task(name, processCode) {
        const tk = taskRepo.createTask({ task_name: name, task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S76', target_summary: 'whatif' });
        if (processCode) zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(processCode, tk.id);
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'S76A', 'S76装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S76S', 'S76工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'S76U', 'S76单元', 'reactor', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 's76_x1', 'S76温度', 5, 'C');
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 's76_x2', 'S76停留时间', 4, 'min');
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 's76_energy_kwh', 'S76电耗', 100, 'kWh');
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, 's76_y', 'S76产量', 10, 't');
        return tk.id;
      }

      await t('S76-1 calcWithOverrides：虚拟覆盖重算经济值且不写回任务值', () => {
        const tid = mkS76Task('S76虚拟核算', null);
        const base = econCalc76.calcForTask(tid, Number(book76));
        assertEq(base.product_revenue, 1000, 'base 产品收入 10t*100');
        assertEq(base.energy_cost, 50, 'base 电耗 100kWh*0.5');
        const next = econCalc76.calcWithOverrides(tid, { s76_y: 12, s76_energy_kwh: 80 }, Number(book76));
        assertEq(next.product_revenue, 1200, '虚拟产品收入 12t*100');
        assertEq(next.energy_cost, 40, '虚拟电耗 80kWh*0.5');
        assertEq(next.gross_margin - base.gross_margin, 210, '利润差 = +200 收入 +10 能耗节约');
        const row = zdb.prepare("SELECT actual_value FROM task_process_metric_values WHERE task_id=? AND field_code='s76_energy_kwh'").get(tid);
        assertEq(row.actual_value, 100, '任务实测值不得被 What-if 写回');
      });

      await t('S76-2 无 process_code：不调 ML，按 field_economics 系数估算利润差', async () => {
        const tid = mkS76Task('S76系数降级', null);
        const res = await whatIf76.run({ taskId: tid, overrides: { s76_x1: 8 }, bookId: Number(book76) });
        assertEq(res.deltaProfit, 120, '(8-5)*40 = 120');
        assertEq(Object.keys(res.predicted).length, 0, '无工艺模型时不应伪造预测目标');
        assert(res.warnings.some(w => /无工艺模型/.test(w)), '应提示系数估算降级');
      });

      await t('S76-3 whatifFields：滑杆范围优先取 industrial_limits', () => {
        const tid = mkS76Task('S76字段范围', null);
        const fields = whatIf76.listAdjustableFields(tid);
        const f = fields.find(x => x.fieldCode === 's76_x1');
        assertNotNull(f, '应返回可调工艺字段');
        assertEq(f.minValue, 0, 'min 取 industrial_limits');
        assertEq(f.maxValue, 20, 'max 取 industrial_limits');
        assertEq(f.rangeSource, 'industrial_limits', 'rangeSource 标记');
      });

      const mlOnline76 = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
      if (!mlBridge || !mlOnline76) {
        skip('ml_server 离线，跳过 S76 What-if ML 端到端');
      } else {
        const PC = 'S76_PC_' + stamp76;
        const sleep76 = ms => new Promise(r => setTimeout(r, ms));
        await mlBridge.clearMLData(PC).catch(() => {});
        const samples76 = [];
        // H5 的区间证据要求校准折与评估折各有足够 OOF 样本，应用域也需要可审计的
        // 多变量联合分布。旧夹具只有 50 条一维完全确定直线，严格在线模式会正确拒答。
        // 这里完整覆盖 x1(0..19) x x2(0..5) 联合网格并加入极小确定性观测噪声；
        // What-if 工况 (8,4) 是训练集中真实出现的域内点，而不是绕过 OOD 门。
        for (let i = 0; i < 120; i++) {
          const x1 = i % 20;
          const x2 = Math.floor(i / 20) % 6;
          samples76.push({ s76_x1: x1, s76_x2: x2, s76_y: 2 * x1 + 0.2 * x2 + ((i % 7) - 3) * 0.03 });
        }
        await trainFixture(zdb, PC, ['s76_x1', 's76_x2'], ['s76_y'], samples76);
        {
          const t0 = Date.now();
          while (Date.now() - t0 < 60000) {
            const st = await mlBridge.getTrainStatus(PC);
            if (st && st.status !== 'training' && st.model_loaded) break;
            await sleep76(1000);
          }
        }

        await t('S76-4 ML 在线：嵌套 layer3 覆盖 + predictEphemeral 产出经济差量', async () => {
          const tid = mkS76Task('S76ML推演', PC);
          const res = await whatIf76.run({ taskId: tid, overrides: { s76_x1: 8 }, bookId: Number(book76) });
          assert(typeof res.predicted.s76_y === 'number' && isFinite(res.predicted.s76_y), `应返回 s76_y 预测，warnings=${JSON.stringify(res.warnings)}`);
          assert(res.predicted.s76_y > 12, `覆盖 s76_x1=8 后预测应明显高于基线，实际 ${res.predicted.s76_y}`);
          assert(res.deltaProfit > 100, `预测产量进入经济核算后应带来正利润差，实际 ${res.deltaProfit}`);
          const saved = zdb.prepare('SELECT COUNT(*) AS n FROM ml_prediction_results WHERE task_id=?').get(tid);
          assertEq(saved.n, 0, 'predictEphemeral 不应落库覆盖任务基线预测');
        });
        await mlBridge.clearMLData(PC).catch(() => {});
      }
    }
  }

  // ══ S77 V4.0 A5 原料替代经济评估（候选 CRUD / 单价替换 / 品质惩罚）══════
  section('S77 V4.0 A5 原料替代经济评估（候选 CRUD / 单价替换 / 品质惩罚）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let material77 = null;
    try { ({ materialSubstitutionService: material77 } = require(path.join(R, 'dist/services/material-substitution-service'))); } catch (e) { /* skip */ }
    if (!zdb || !material77 || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S77 依赖缺失');
    } else {
      const stamp77 = Date.now();
      const rawItem77 = 's77_raw_' + stamp77;
      const prodItem77 = 's77_prod_' + stamp77;
      const rawField77 = 's77_raw_qty_' + stamp77;
      const prodField77 = 's77_prod_qty_' + stamp77;
      const qualityField77 = 's77_quality_' + stamp77;
      const book77 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S77账套','CNY',1)").run().lastInsertRowid;
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(rawItem77, 'raw', 'S77原料', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(prodItem77, 'product', 'S77产品', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(book77, rawItem77, 100, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(book77, prodItem77, 200, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(rawField77, rawItem77, 'consume');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(prodField77, prodItem77, 'output');
      graphRepo.upsertField({ field_code: rawField77, field_name: 'S77原料量', field_category: 'raw_material', unit: 't' });
      graphRepo.upsertField({ field_code: prodField77, field_name: 'S77产量', field_category: 'product', unit: 't' });
      graphRepo.upsertField({ field_code: qualityField77, field_name: 'S77品质代理', field_category: 'process', unit: 'score' });
      zdb.prepare('INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, ?, ?, ?)').run(qualityField77, 'per_unit_change', 20, 'CNY');

      function mkS77Task() {
        const tk = taskRepo.createTask({ task_name: 'S77原料替代', task_type: 'cost_min', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S77', target_summary: 'material substitution' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, rawItem77, 'S77原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit) VALUES (?,?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, rawField77, 'S77原料量', 10, 't');
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, prodField77, 'S77产量', 10, 't');
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'S77A', 'S77装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S77S', 'S77工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'S77U', 'S77单元', 'reactor', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, qualityField77, 'S77品质代理', 10, 'score');
        return tk.id;
      }

      let altId77 = null;
      await t('S77-1 候选原料 CRUD：只允许 raw 条目，品质 JSON 归一化', () => {
        altId77 = material77.upsertAlternative({
          item_code: rawItem77,
          alt_name: 'S77低价低质候选',
          unit_price: 95,
          quality_json: JSON.stringify({ [qualityField77]: 5, ignored_text: 'bad' }),
          note: 'S77',
        }).id;
        const rows = material77.listAlternatives(rawItem77);
        const row = rows.find(x => x.id === altId77);
        assertNotNull(row, '应能读回候选原料');
        assertEq(row.quality_fields_count, 1, '非数值品质字段应被过滤');
        let rejected = false;
        try {
          material77.upsertAlternative({ item_code: prodItem77, alt_name: '错误候选', unit_price: 1, quality_json: null });
        } catch (_e) {
          rejected = true;
        }
        assert(rejected, '非 raw 条目不得作为原料替代对象');
      });

      await t('S77-2 evaluate：候选单价降低但品质惩罚后毛利符号正确', async () => {
        const tid = mkS77Task();
        const res = await material77.evaluate(tid, altId77, Number(book77));
        assertEq(res.base.raw_cost, 1000, '基线原料成本 10t*100');
        assertEq(res.base.product_revenue, 2000, '基线产品收入 10t*200');
        assertEq(res.base.gross_margin, 1000, '基线毛利 2000-1000');
        assertEq(res.alt.raw_cost, 950, '候选单价替换后原料成本 10t*95');
        assertEq(res.deltaMargin, -50, '低价节约 50 但品质惩罚 -100 → 毛利 -50');
        assertEq(res.verdict, 'worse', '综合差量为负应判定更差');
        assertEq(res.predictedQualityDelta[qualityField77], -5, '品质覆盖变化应保留');
      });
    }
  }

  // ══ S85 V4.0 C4 黄金批次经济增强（动态经济列 / 切账套变值）═══════════════
  section('S85 V4.0 C4 黄金批次经济增强（动态经济列 / 切账套变值）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalc85 = null, gbRepo85 = null;
    try { ({ economicCalcService: econCalc85 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    try { ({ goldenBatchRepository: gbRepo85 } = require(path.join(R, 'dist/repositories/golden-batch-repository'))); } catch (e) { /* skip */ }
    if (!zdb || !econCalc85 || !gbRepo85 || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S85 依赖缺失');
    } else {
      const stamp85 = Date.now();
      const rawItem85 = 's85_raw_' + stamp85;
      const prodItem85 = 's85_prod_' + stamp85;
      const rawField85 = 's85_raw_qty_' + stamp85;
      const prodField85 = 's85_prod_qty_' + stamp85;
      const bookA85 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S85账套A','CNY',1)").run().lastInsertRowid;
      const bookB85 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S85账套B','CNY',0)").run().lastInsertRowid;
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(rawItem85, 'raw', 'S85原料', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(prodItem85, 'product', 'S85产品', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookA85, rawItem85, 20, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookA85, prodItem85, 50, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookB85, rawItem85, 30, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookB85, prodItem85, 60, 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(rawField85, rawItem85, 'consume');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(prodField85, prodItem85, 'output');
      graphRepo.upsertField({ field_code: rawField85, field_name: 'S85原料量', field_category: 'raw_material', unit: 't' });
      graphRepo.upsertField({ field_code: prodField85, field_name: 'S85产量', field_category: 'product', unit: 't' });

      function mkS85Task(name, rawQty, prodQty) {
        const tk = taskRepo.createTask({ task_name: name, task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S85', target_summary: 'golden econ' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, rawItem85, 'S85原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit) VALUES (?,?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, rawField85, 'S85原料量', rawQty, 't');
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, prodField85, 'S85产量', prodQty, 't');
        return tk;
      }

      const good85 = mkS85Task('S85高毛利黄金批次', 5, 10);
      const low85 = mkS85Task('S85低毛利黄金批次', 8, 10);
      gbRepo85.pin(good85.id, 'S85优');
      gbRepo85.pin(low85.id, 'S85低');

      await t('S85-1 goldenEconRows：附加毛利、单位成本、经济评分', () => {
        const rows = econCalc85.goldenEconRows(Number(bookA85));
        const good = rows.find(x => x.task_id === good85.id);
        const low = rows.find(x => x.task_id === low85.id);
        assertNotNull(good, '应返回高毛利黄金批次');
        assertNotNull(low, '应返回低毛利黄金批次');
        assertEq(good.gross_margin, 400, '高毛利：收入 500 - 原料 100');
        assertEq(good.unit_raw_cost, 10, '单位原料成本 100/10');
        assertEq(good.unit_energy_cost, 0, '无能耗绑定时单位能耗为 0');
        assert(good.economic_score > low.economic_score, '单位毛利更高的批次经济评分应更高');
      });

      await t('S85-2 切换账套：经济值按需重算，不写 golden_batches 冗余列', () => {
        const rowsB = econCalc85.goldenEconRows(Number(bookB85));
        const good = rowsB.find(x => x.task_id === good85.id);
        assertNotNull(good, '应返回切账套后的黄金批次');
        assertEq(good.book_id, Number(bookB85), '返回所选账套 id');
        assertEq(good.gross_margin, 450, '账套B：收入 600 - 原料 150');
        assertEq(good.unit_raw_cost, 15, '账套B 单位原料成本 150/10');
        const cols = zdb.prepare("PRAGMA table_info('golden_batches')").all().map(x => x.name);
        assert(!cols.includes('gross_margin') && !cols.includes('economic_score'), 'golden_batches 不应新增冗余经济列');
      });

      await t('S85-3 草稿经济输入：黄金批次不得参与评分或正式经济比较', () => {
        const missingItem = 's85_missing_item_' + Date.now();
        const missingField = 's85_missing_field_' + Date.now();
        const requiredField = 's85_required_field_' + Date.now();
        zdb.prepare('INSERT INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(missingItem, 'raw', 'S85缺价原料', 't');
        zdb.prepare('INSERT INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(missingField, missingItem, 'consume');
        zdb.prepare('INSERT INTO econ_field_links (field_code, item_code, link_role, required_for_formal_calc) VALUES (?, ?, ?, 1)').run(requiredField, rawItem85, 'consume');
        graphRepo.upsertField({ field_code: missingField, field_name: 'S85缺价原料量', field_category: 'raw_material', unit: 't' });
        graphRepo.upsertField({ field_code: requiredField, field_name: 'S85正式必填原料量', field_category: 'raw_material', unit: 't' });
        const tk = taskRepo.createTask({ task_name: 'S85草稿黄金批次', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S85', target_summary: 'draft golden econ' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, missingItem, 'S85缺价原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number, unit) VALUES (?,?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, missingField, 'S85缺价原料量', 3, 't');
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number, unit) VALUES (?,?,?,?,?)').run(tk.id, prodField85, 'S85产量', 10, 't');
        gbRepo85.pin(tk.id, 'S85草稿');
        const draft = econCalc85.goldenEconRows(Number(bookA85)).find(x => x.task_id === tk.id);
        assertNotNull(draft, '应返回草稿黄金批次');
        assertEq(draft.calc_status, 'draft_incomplete', '缺价必须保留草稿状态');
        assertEq(draft.formal_eligible, false, '草稿不得作为正式经济结果');
        assertEq(draft.economic_score, null, '草稿不得参与经济评分');
        assertEq(draft.unit_raw_cost, null, '草稿不得输出可比较单位成本');
        assert(draft.warnings.some(w => w.indexOf('不参与经济评分') >= 0), '应明确说明排除原因');
        assert(draft.warnings.some(w => w.indexOf('正式核算必填数量') >= 0), '已标记必填而未录入的数量必须进入缺口');
        zdb.prepare('DELETE FROM econ_field_links WHERE field_code = ?').run(requiredField);
      });
    }
  }

  // ══ S78 V4.0 A6/A7 经济寻优 ══════════════════════════════════════════════
  // econ-optimizer payload 组装（离线）+ /reverse_infer objective_kind=economic（ML 在线）。
  section('S78 V4.0 A6/A7 经济寻优（economic 目标函数 / Pareto / payload 组装）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econOpt78 = null;
    try { ({ econOptimizerService: econOpt78 } = require(path.join(R, 'dist/services/econ-optimizer-service'))); } catch (e) { /* skip */ }
    const mlOnline78 = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
    if (!zdb || !econOpt78 || !mlBridge) {
      for (let _i = 0; _i < 3; _i++) skip('S78 依赖缺失');
    } else {
      const insFe = zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, 'per_unit_change', ?, 'CNY')");

      await t('S78-1 payload 组装：空工艺阻断 / profit 全系数 / cost 只取负系数并转 minimize', () => {
        const r0 = econOpt78.buildEconomicPayload('', { targetMetric: 'profit' });
        assert(!r0.ok, 'process_code 为空应阻断（P1-01）');
        insFe.run('s78_y', 5);     // 目标收益 5 CNY/单位
        insFe.run('s78_x1', 3);    // 特征收益
        insFe.run('s78_x2', -1);   // 特征成本
        const r1 = econOpt78.buildEconomicPayload('S78_PC', { targetMetric: 'profit', constraints: { s78_x1: [0, 10] }, numPareto: 3 });
        assert(r1.ok, 'profit payload 应组装成功');
        assertEq(r1.payload.process_code, 'S78_PC', '必带 process_code');
        assertEq(r1.payload.objective_kind, 'economic', 'objective_kind=economic');
        assertEq(r1.payload.econ_sense, 'maximize', 'profit 默认 maximize');
        assertEq(r1.payload.econ_coeffs.s78_y, 5, '目标系数原样');
        assertEq(r1.payload.econ_coeffs.s78_x2, -1, '成本系数保留符号');
        assertEq(r1.payload.num_pareto_solutions, 3, 'Pareto 方案数');
        const r2 = econOpt78.buildEconomicPayload('S78_PC', { targetMetric: 'cost' });
        assert(r2.ok, 'cost payload 应组装成功');
        assertEq(r2.payload.econ_sense, 'minimize', 'cost 强制 minimize');
        assertEq(r2.payload.econ_coeffs.s78_x2, 1, 'cost 模式取 |负系数|');
        assert(!('s78_y' in r2.payload.econ_coeffs), 'cost 模式不应含收益系数');
      });

      if (!mlOnline78) {
        for (let _i = 0; _i < 2; _i++) skip('ml_server 离线，跳过 S78 economic 端到端');
      } else {
        const sleep78 = ms => new Promise(r => setTimeout(r, ms));
        // ⚠ 在线段用带时间戳的隔离码（clear_data() 不删 version_snapshots/，固定码会改写已提交文件）。
        //   上面 S78-1 的离线 payload 组装仍用字面量 'S78_PC'——它只读 field_economics 组包，
        //   不落任何模型目录，无需隔离。
        const PC = 'S78_PC_' + Date.now();
        await mlBridge.clearMLData(PC).catch(() => {});
        const addField = zdb.prepare("INSERT OR IGNORE INTO field_dictionary (field_code,field_name,field_category,process_code,updated_at) VALUES (?,?,?,?,datetime('now'))");
        for (const [code, role] of [['s78_x1','process'],['s78_x2','process'],['s78_y','product']]) addField.run(code,code,role,PC);
        const samples78 = [];
        for (let i = 0; i < 40; i++) samples78.push({ s78_x1: i % 10, s78_x2: i % 5, s78_y: 2 * (i % 10) + (i % 5) });
        await trainFixture(zdb, PC, ['s78_x1', 's78_x2'], ['s78_y'], samples78);
        {
          const t0 = Date.now();
          while (Date.now() - t0 < 60000) {
            const st = await mlBridge.getTrainStatus(PC);
            if (st && st.status !== 'training' && st.model_loaded) break;
            await sleep78(1000);
          }
        }

        await t('S78-2 economic 单方案：解守界、直系数方向正确、返回预期经济价值', async () => {
          const built = econOpt78.buildEconomicPayload(PC, { targetMetric: 'profit', constraints: { s78_x1: [0, 10], s78_x2: [0, 5] } });
          assert(built.ok, built.error || 'payload 组装失败');
          const res = await mlBridge.reverseInfer(Object.assign({}, built.payload, { feature_bounds: built.payload.constraints, method: 'minimize' }));
          assert(res.ok, `economic 反算应成功：${res.error || ''}`);
          assertEq(res.objective_kind, 'economic', '返回应标注 objective_kind');
          assert(typeof res.econ_value_at_optimum === 'number' && isFinite(res.econ_value_at_optimum), '应返回最优点经济价值');
          const rec1 = (res.feature_recommendations || []).find(r => r.feature === 's78_x1');
          assertNotNull(rec1, '应有 s78_x1 推荐');
          assert(rec1.recommended_value >= -1e-6 && rec1.recommended_value <= 10 + 1e-6, '解应在 bounds 内');
          assert(rec1.recommended_value > 8, `maximize 利润应把正收益特征推向上界，实 ${rec1.recommended_value}`);
        });

        await t('S78-3 economic Pareto：返回多组差异化方案且均带经济价值', async () => {
          const built = econOpt78.buildEconomicPayload(PC, { targetMetric: 'profit', constraints: { s78_x1: [0, 10], s78_x2: [0, 5] }, numPareto: 3 });
          const res = await mlBridge.reverseInfer(Object.assign({}, built.payload, { feature_bounds: built.payload.constraints, method: 'minimize' }));
          assert(res.ok, `Pareto economic 反算应成功：${res.error || ''}`);
          assert(Array.isArray(res.pareto_solutions) && res.pareto_solutions.length >= 2, `应返回 ≥2 组方案，实 ${(res.pareto_solutions || []).length}`);
          for (const sol of res.pareto_solutions) {
            assert(typeof sol.econ_value_at_optimum === 'number', `${sol.solution_type} 方案应带经济价值`);
            for (const r of sol.feature_recommendations) {
              assert(r.recommended_value >= r.bound_min - 1e-6 && r.recommended_value <= r.bound_max + 1e-6, `${sol.solution_type}/${r.feature} 应守界`);
            }
          }
        });

        await mlBridge.clearMLData(PC).catch(() => {});
      }
    }
  }

  // ══ S79 V4.0 A8 碳排与绿色工厂核算 ════════════════════════════════════════
  section('S79 V4.0 A8 碳排核算（能耗因子折算 / 缺因子 warning / 因子更新）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let carbonSvc79 = null;
    try { ({ carbonAccountingService: carbonSvc79 } = require(path.join(R, 'dist/services/carbon-accounting-service'))); } catch (e) { /* skip */ }
    if (!zdb || !carbonSvc79 || !taskRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S79 依赖缺失');
    } else {
      const stamp79 = Date.now();
      const elecItem79 = 's79_power_' + stamp79;
      const gasItem79 = 's79_gas_' + stamp79;
      const elecField79 = 's79_power_kwh_' + stamp79;
      const gasField79 = 's79_gas_nm3_' + stamp79;
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(elecItem79, 'energy', 'S79电力', 'kWh');
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(gasItem79, 'energy', 'S79燃气', 'Nm3');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(elecField79, elecItem79, 'consume');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(gasField79, gasItem79, 'consume');
      const tk79 = taskRepo.createTask({ task_name: 'S79碳排任务', task_type: 'energy_min', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S79', target_summary: 'carbon' });
      const da79 = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk79.id, 'S79A', 'S79装置区', 0);
      const sg79 = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk79.id, da79.lastInsertRowid, 'S79S', 'S79工段', 0);
      const un79 = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk79.id, sg79.lastInsertRowid, 'S79U', 'S79单元', 'unit', 0);
      const ins79 = zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)');
      ins79.run(tk79.id, sg79.lastInsertRowid, un79.lastInsertRowid, elecField79, 'S79用电量', 100, 'kWh');
      ins79.run(tk79.id, sg79.lastInsertRowid, un79.lastInsertRowid, gasField79, 'S79燃气量', 20, 'Nm3');

      await t('S79-1 carbonForTask：能耗量 × 因子 = 碳排，缺因子 warning', () => {
        carbonSvc79.upsertFactor({ energy_type: elecItem79, factor_kgco2_per_unit: 0.5, unit: 'kWh', source: 'S79电网因子' });
        const res = carbonSvc79.carbonForTask(tk79.id);
        assertEq(res.totalKgCo2, 50, '100 kWh * 0.5 = 50 kgCO2e');
        assertEq(res.totalTonCo2, 0.05, '50 kg = 0.05 t');
        const elec = res.lines.find(x => x.energy_type === elecItem79);
        assertNotNull(elec, '应有电力碳排行');
        assertEq(elec.kgCo2, 50, '电力行碳排正确');
        assert(res.warnings.some(w => w.indexOf(gasItem79) >= 0 && /未配置碳排因子/.test(w)), '燃气未配因子应提示 warning');
      });

      await t('S79-2 upsertFactor：更新因子后按需重算，不写任务值', () => {
        carbonSvc79.upsertFactor({ energy_type: elecItem79, factor_kgco2_per_unit: 0.6, unit: 'kWh', source: 'S79更新因子' });
        const res = carbonSvc79.carbonForTask(tk79.id);
        assertEq(res.totalKgCo2, 60, '更新因子后总碳排应重算为 60 kgCO2e');
        const currentValue = zdb.prepare('SELECT actual_value FROM task_process_metric_values WHERE task_id=? AND field_code=?').get(tk79.id, elecField79).actual_value;
        assertEq(currentValue, 100, '碳排核算不得写回任务能耗值');
      });
    }
  }

}

module.exports = { run };

