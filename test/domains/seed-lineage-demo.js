'use strict';

/** S101/S102/S103/S104/S105/S107/S109/S110 预制种子、谱系、知识、签名与演示载入领域测试。 */
async function run(ctx) {
  const { R, path, fs, testDir, db, dbMod, taskRepo, recommendRepo, processRepo, section, t, skip, assert, assertEq, assertNotNull } = ctx;

  section('S101 V5.0 整改 G2/G3 平台预制数据（碳因子 / 周期类型）');
  {
    await t('S101-1 builtin 碳排因子随初始化补齐且带 pack_id', () => {
      const rows = db.prepare(`
        SELECT energy_type, factor_kgco2_per_unit, unit, source, pack_id
        FROM econ_carbon_factors
        WHERE pack_id = 'builtin'
        ORDER BY energy_type
      `).all();
      const byType = new Map(rows.map(r => [r.energy_type, r]));
      assert(byType.has('electricity'), '应内置 electricity 碳因子');
      assert(byType.has('natural_gas'), '应内置 natural_gas 碳因子');
      assert(byType.has('steam'), '应内置 steam 碳因子');
      assertEq(byType.get('electricity').factor_kgco2_per_unit, 0.5366);
      assertEq(byType.get('electricity').unit, 'kWh');
      assertEq(byType.get('electricity').source, '国标缺省');
    });

    await t('S101-2 builtin 周期类型随初始化补齐且为通用激活枚举', () => {
      const rows = db.prepare(`
        SELECT code, label, is_builtin, is_active, pack_id
        FROM cycle_type_defs
        WHERE pack_id = 'builtin'
        ORDER BY sort_order, code
      `).all();
      const byCode = new Map(rows.map(r => [r.code, r]));
      assert(byCode.has('startup'), '应内置开车周期');
      assert(byCode.has('shutdown'), '应内置停车周期');
      assert(byCode.has('regeneration'), '应内置再生周期');
      assert(byCode.has('switch_over'), '应内置切换周期');
      assertEq(byCode.get('startup').is_builtin, 1);
      assertEq(byCode.get('startup').is_active, 1);
    });

    await t('S101-3 种子函数可重入且不覆盖用户编辑', () => {
      const beforeCarbon = db.prepare('SELECT COUNT(*) AS n FROM econ_carbon_factors').get().n;
      const beforeCycles = db.prepare('SELECT COUNT(*) AS n FROM cycle_type_defs').get().n;
      db.prepare(`
        UPDATE econ_carbon_factors
        SET factor_kgco2_per_unit = 0.1234, source = '用户自定义'
        WHERE energy_type = 'electricity'
      `).run();
      dbMod.seedBuiltinCarbonFactors(db);
      dbMod.seedBuiltinCycleTypeDefs(db);
      const afterCarbon = db.prepare('SELECT COUNT(*) AS n FROM econ_carbon_factors').get().n;
      const afterCycles = db.prepare('SELECT COUNT(*) AS n FROM cycle_type_defs').get().n;
      const edited = db.prepare('SELECT factor_kgco2_per_unit, source FROM econ_carbon_factors WHERE energy_type = ?').get('electricity');
      assertEq(afterCarbon, beforeCarbon);
      assertEq(afterCycles, beforeCycles);
      assertEq(edited.factor_kgco2_per_unit, 0.1234);
      assertEq(edited.source, '用户自定义');
    });
  }

  section('S102 V5.0 整改 G4 经济演示账套种子');
  {
    await t('S102-1 演示经济条目 / 账套 / 价格 / 字段绑定 / 边际系数随初始化补齐', () => {
      const items = db.prepare("SELECT item_code, item_type, pack_id FROM econ_items WHERE pack_id='builtin-needle-coke-demo'").all();
      const itemCodes = new Set(items.map(r => r.item_code));
      assert(itemCodes.has('demo_fcc_slurry'), '应有演示 FCC 油浆条目');
      assert(itemCodes.has('demo_needle_coke'), '应有演示针状焦产品条目');
      assert(itemCodes.has('demo_grid_electricity'), '应有演示外购电条目');

      const book = db.prepare("SELECT id, is_active, note FROM econ_price_books WHERE name='针状焦演示账套（虚构）'").get();
      assertNotNull(book, '应有虚构演示账套');
      assertEq(book.is_active, 0, '演示账套默认不抢占激活账套');
      assert(String(book.note || '').indexOf('虚构') >= 0, '账套备注应声明虚构价格');

      const price = db.prepare('SELECT unit_price, unit FROM econ_prices WHERE book_id=? AND item_code=?').get(book.id, 'demo_needle_coke');
      assertNotNull(price, '演示账套应有针状焦价格');
      assertEq(price.unit_price, 11800);
      assertEq(price.unit, 't');

      // V6.5 R40（2026-08-19 交付）把演示经济链从"拿质量强度量当数量计价"改成六条真实数量
      // 字段。本段原先断言的是**修复前**的行为（真密度 g/cm³ 绑成 demo_needle_coke 的产出量），
      // 那条绑定已随 R40 从演示种子里删除，断言自 2026-08-20 起一直红着。
      // 按"冻结缺陷的断言修好后要就地升级成守住修复"处理：改成守 R40 的两条判据，
      // 而不是把它删掉——删掉等于新行为没人看守。
      const qtyLink = db.prepare("SELECT item_code, link_role, pack_id, measurement_role, pricing_eligibility"
        + " FROM econ_field_links WHERE field_code='prod_needle_coke_output_qty'").get();
      assertNotNull(qtyLink, '成品产出必须绑在**数量**字段上（R40：针状焦产量 t）');
      assertEq(qtyLink.item_code, 'demo_needle_coke');
      assertEq(qtyLink.link_role, 'output');
      assertEq(qtyLink.pack_id, 'builtin-needle-coke-demo');
      assertEq(qtyLink.measurement_role, 'quantity');
      assertEq(qtyLink.pricing_eligibility, 'direct');

      // 质量强度量（真密度 g/cm³、CTE 10⁻⁶/℃、硫 %、晶粒 nm）不是可计量的数量，
      // 绑成经济条目会让 ACTUAL 核算拿"2.13 g/cm³"当产量去乘单价。R40 的修复就是拆掉它们。
      const qualityLinked = db.prepare("SELECT field_code FROM econ_field_links WHERE field_code IN"
        + " ('prod_needle_coke_true_density','prod_needle_coke_cte','prod_needle_coke_sulfur','prod_needle_coke_crystallite_size')").all();
      assertEq(qualityLinked.length, 0,
        '质量强度量不得绑成经济数量字段（R40）：' + qualityLinked.map(r => r.field_code).join(','));

      const coeff = db.prepare("SELECT value, currency FROM field_economics WHERE field_code='prod_needle_coke_cte'").get();
      assertNotNull(coeff, '应有既有质量字段边际系数');
      assertEq(coeff.currency, 'CNY');
      assert(coeff.value < 0, 'CTE 升高应为负向经济影响');
    });

    await t('S102-2 行业包导出仍不含演示价格/账套', () => {
      const packSvc102 = require(path.join(R, 'dist/services/industry-pack-service'));
      const pack = packSvc102.exportPack(db, { pack_name: 'S102导出' }, { processCode: 'needle_coke' });
      const text = packSvc102.serializePack(pack);
      assert(text.indexOf('针状焦演示账套（虚构）') === -1, '导出包不得含演示账套名');
      assert(text.indexOf('11800') === -1, '导出包不得含演示价格数值');
      assert(text.indexOf('unit_price') === -1, '导出包不得含 unit_price 字段');
      assert(pack.payload.economics && Array.isArray(pack.payload.economics.items), '导出包仍可含经济条目');
      assert((pack.payload.economics.items || []).some(i => i.item_code === 'demo_needle_coke'), '经济条目可入包');
      assert(!pack.payload.economics.price_books, 'payload 不应有 price_books 段');
      assert(!pack.payload.economics.prices, 'payload 不应有 prices 段');
    });

    await t('S102-3 种子可重入且不覆盖用户编辑价格', () => {
      const demoSeed = require(path.join(R, 'dist/main/db-seeds-demo'));
      const book = db.prepare("SELECT id FROM econ_price_books WHERE name='针状焦演示账套（虚构）'").get();
      db.prepare('UPDATE econ_prices SET unit_price=? WHERE book_id=? AND item_code=?').run(9999, book.id, 'demo_needle_coke');
      const beforePrices = db.prepare('SELECT COUNT(*) AS n FROM econ_prices WHERE book_id=?').get(book.id).n;
      demoSeed.seedNeedleCokeEconomicDemo(db);
      const afterPrices = db.prepare('SELECT COUNT(*) AS n FROM econ_prices WHERE book_id=?').get(book.id).n;
      const edited = db.prepare('SELECT unit_price FROM econ_prices WHERE book_id=? AND item_code=?').get(book.id, 'demo_needle_coke');
      assertEq(afterPrices, beforePrices);
      assertEq(edited.unit_price, 9999);
    });
  }

  section('S103 V5.0 整改 G5 针状焦演示业务数据种子');
  {
    await t('S103-1 放大中心演示项目含三级档案与运行点', () => {
      const project = db.prepare("SELECT id, status FROM scaleup_projects WHERE name='针状焦三级放大演示项目'").get();
      assertNotNull(project, '应有放大演示项目');
      assertEq(project.status, 'active');
      const levels = db.prepare('SELECT level, process_code FROM scaleup_levels WHERE project_id=? ORDER BY level').all(project.id);
      assertEq(levels.length, 3, '应有 lab/pilot/prod 三级档案');
      assert(levels.every(l => l.process_code === 'needle_coke'), '三级档案应归属针状焦工艺');
      const run = db.prepare("SELECT predict_json, risk_json, econ_json, ood FROM scaleup_runs WHERE project_id=? AND from_level='pilot' AND to_level='prod'").get(project.id);
      assertNotNull(run, '应有 pilot→prod 演示运行点');
      assertEq(run.ood, 0);
      assert(String(run.predict_json || '').indexOf('ci_low') >= 0, '运行点预测应含 CI');
      assert(String(run.risk_json || '').indexOf('yellow') >= 0, '运行点应含风险演示结果');
      assert(String(run.econ_json || '').indexOf('gross_margin_delta_cny') >= 0, '运行点应含经济性演示结果');
    });

    // V6.0 Q3：DOE/HAZOP/MOC 四中心退役，专属演示种子已移除（TC-SAFE-003）；Q5 清账删除失效断言。

    await t('S103-3 黄金批次 / SOP / 谱系演示数据闭合', () => {
      const task = db.prepare("SELECT id, process_code, linked_batch_code FROM analysis_tasks WHERE task_code='DEMO-NC-GOLDEN-001'").get();
      assertNotNull(task, '应有黄金批次演示任务');
      assertEq(task.process_code, 'needle_coke');
      assertEq(task.linked_batch_code, 'NC-GOLDEN-BATCH-20260704');
      const gb = db.prepare('SELECT id, label, is_active FROM golden_batches WHERE task_id=?').get(task.id);
      assertNotNull(gb, '演示任务应被钉为黄金批次');
      assertEq(gb.is_active, 1);
      const sop = db.prepare("SELECT status, content_json FROM sop_documents WHERE title='针状焦黄金批次演示 SOP'").get();
      assertNotNull(sop, '应有黄金批次演示 SOP');
      assertEq(sop.status, 'draft');
      assert(String(sop.content_json || '').indexOf('DEMO-NC-GOLDEN-001') >= 0, 'SOP 应绑定演示黄金批次');
      const edges = db.prepare("SELECT COUNT(*) AS n FROM batch_genealogy WHERE source='demo_seed' AND task_id=?").get(task.id).n;
      assert(edges >= 2, '演示黄金批次应有上下游谱系边');
    });

    await t('S103-4 G5 种子可重入且不重复追加演示行', () => {
      const demoSeed = require(path.join(R, 'dist/main/db-seeds-demo'));
      // V6.0 Q4：DOE/HAZOP/MOC 专属表随 v43 退役删除，演示种子（Q3 起）已不再写这些表，
      // 故此处只校验保留域（放大/SOP/谱系）的可重入性，doe_runs/hazop_rows/moc_requests 计数已移除。
      const before = {
        scaleProjects: db.prepare("SELECT COUNT(*) AS n FROM scaleup_projects WHERE name='针状焦三级放大演示项目'").get().n,
        scaleRuns: db.prepare("SELECT COUNT(*) AS n FROM scaleup_runs WHERE project_id=(SELECT id FROM scaleup_projects WHERE name='针状焦三级放大演示项目' LIMIT 1)").get().n,
        sopRows: db.prepare("SELECT COUNT(*) AS n FROM sop_documents WHERE title='针状焦黄金批次演示 SOP'").get().n,
        genealogyRows: db.prepare("SELECT COUNT(*) AS n FROM batch_genealogy WHERE source='demo_seed'").get().n,
      };
      demoSeed.seedNeedleCokeOperationalDemo(db);
      const after = {
        scaleProjects: db.prepare("SELECT COUNT(*) AS n FROM scaleup_projects WHERE name='针状焦三级放大演示项目'").get().n,
        scaleRuns: db.prepare("SELECT COUNT(*) AS n FROM scaleup_runs WHERE project_id=(SELECT id FROM scaleup_projects WHERE name='针状焦三级放大演示项目' LIMIT 1)").get().n,
        sopRows: db.prepare("SELECT COUNT(*) AS n FROM sop_documents WHERE title='针状焦黄金批次演示 SOP'").get().n,
        genealogyRows: db.prepare("SELECT COUNT(*) AS n FROM batch_genealogy WHERE source='demo_seed'").get().n,
      };
      assertEq(after.scaleProjects, before.scaleProjects);
      assertEq(after.scaleRuns, before.scaleRuns);
      assertEq(after.sopRows, before.sopRows);
      assertEq(after.genealogyRows, before.genealogyRows);
    });
  }

  section('S104 V5.0 整改 G1 批次谱系自动挂接');
  {
    let traceSvc104, histSvc104;
    try { ({ batchTraceService: traceSvc104 } = require(path.join(R, 'dist/services/batch-trace-service'))); } catch (e) {}
    try { ({ historianImportService: histSvc104 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) {}
    if (!traceSvc104 || !taskRepo || !processRepo || !db) {
      for (let _i = 0; _i < 3; _i++) skip('S104 依赖缺失');
    } else {
      await t('S104-1 任务已有生产批次时，保存原料批次自动建 material→production 边', () => {
        const task = taskRepo.createTask({ task_name:'S104自动谱系A', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S104', target_summary:'trace auto A' });
        taskRepo.updateTask(task.id, { linked_batch_code: 'S104_PROD_A' });
        processRepo.saveTaskRawMaterial(task.id, {
          material_type_code: 'S104_RM',
          material_type_name: 'S104 原料',
          material_batch_code: 'S104_MAT_A',
          supplier_code: null,
          source_note: null,
          is_replaceable: true,
          procurement_constraint: null,
          raw_note: null,
        });
        const edge = db.prepare(`
          SELECT task_id, source FROM batch_genealogy
          WHERE parent_kind='material' AND parent_code='S104_MAT_A'
            AND child_kind='production' AND child_code='S104_PROD_A'
        `).get();
        assertNotNull(edge, '应自动生成原料→生产批次边');
        assertEq(edge.task_id, task.id);
        assertEq(edge.source, 'auto');
        processRepo.saveTaskRawMaterial(task.id, {
          material_type_code: 'S104_RM_DUP',
          material_type_name: 'S104 原料重复批',
          material_batch_code: 'S104_MAT_A',
          supplier_code: null,
          source_note: null,
          is_replaceable: true,
          procurement_constraint: null,
          raw_note: null,
        });
        const n = db.prepare("SELECT COUNT(*) AS n FROM batch_genealogy WHERE parent_code='S104_MAT_A' AND child_code='S104_PROD_A'").get().n;
        assertEq(n, 1, '重复保存同批次不应重复建边');
      });

      await t('S104-2 任务后补生产批次时，已有原料批次自动补齐谱系', () => {
        const task = taskRepo.createTask({ task_name:'S104自动谱系B', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S104', target_summary:'trace auto B' });
        processRepo.saveTaskRawMaterial(task.id, {
          material_type_code: 'S104_RM_B',
          material_type_name: 'S104 原料 B',
          material_batch_code: 'S104_MAT_B',
          supplier_code: null,
          source_note: null,
          is_replaceable: true,
          procurement_constraint: null,
          raw_note: null,
        });
        assertEq(db.prepare("SELECT COUNT(*) AS n FROM batch_genealogy WHERE parent_code='S104_MAT_B'").get().n, 0, '生产批次未落定前不应臆造边');
        taskRepo.updateTask(task.id, { linked_batch_code: 'S104_PROD_B' });
        const edge = db.prepare(`
          SELECT task_id, source FROM batch_genealogy
          WHERE parent_kind='material' AND parent_code='S104_MAT_B'
            AND child_kind='production' AND child_code='S104_PROD_B'
        `).get();
        assertNotNull(edge, '后补生产批次应自动补边');
        assertEq(edge.task_id, task.id);
      });

      if (!histSvc104) {
        skip('historianImportService 依赖缺失');
      } else {
        await t('S104-3 historian 稳态窗生成任务时自动落批次码并补谱系', async () => {
          db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code, field_name, field_category, standard_field_type, unit, process_code) VALUES ('s104_hist_raw', 'S104 历史原料指标', 'raw_material', 'density', 'g/cm3', 'S104_PC')").run();
          db.prepare("INSERT OR IGNORE INTO cp_graph_nodes (node_id, node_type, display_name, node_code, process_code, parent_area_code, parent_stage_code, is_active) VALUES ('S104_SRC_NODE', 'source', 'S104 历史原料源', 'S104-RM-SRC', 'S104_PC', 'S104_AREA', 'S104_STAGE', 1)").run();
          db.prepare("INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code, sort_order, is_external_send) VALUES ('S104_SRC_NODE', 's104_hist_raw', 1, 0)").run();
          const batchId = db.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count, status, process_code) VALUES ('s104.csv', 's104-' || hex(randomblob(6)), 10, 'imported', 'S104_PC')").run().lastInsertRowid;
          const winId = db.prepare(`
            INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status, process_code)
            VALUES (?, '2026-07-04T00:00:00', '2026-07-04T02:00:00', ?, 'candidate', 'S104_PC')
          `).run(batchId, JSON.stringify({ s104_hist_raw: { mean: 1.05, std: 0.01, slope: 0, n: 10 } })).lastInsertRowid;
          const res = await histSvc104.confirmWindows([Number(winId)], 'task', { operatorName: 'S104' });
          assertEq(res.confirmed, 1);
          assert(Array.isArray(res.taskIds) && res.taskIds.length === 1, '应生成一个任务');
          const taskId = res.taskIds[0];
          const task = db.prepare('SELECT linked_batch_code, process_code FROM analysis_tasks WHERE id=?').get(taskId);
          assertEq(task.process_code, 'S104_PC');
          assertEq(task.linked_batch_code, `HIST-B${batchId}-W${winId}`);
          const mat = db.prepare('SELECT material_batch_code FROM task_raw_materials WHERE task_id=?').get(taskId);
          assertEq(mat.material_batch_code, `HIST-B${batchId}-RAW`);
          const edge = db.prepare(`
            SELECT task_id, source FROM batch_genealogy
            WHERE parent_kind='material' AND parent_code=?
              AND child_kind='production' AND child_code=?
          `).get(`HIST-B${batchId}-RAW`, `HIST-B${batchId}-W${winId}`);
          assertNotNull(edge, 'historian 任务应自动补批次谱系边');
          assertEq(edge.task_id, taskId);
          assertEq(edge.source, 'auto');
        });
      }
    }
  }

  section('S105 V5.0 整改 G7 本地知识库与反哺语料演示种子');
  {
    if (!db) {
      skip('S105 依赖缺失');
    } else {
      await t('S105-1 演示知识库文档与反哺语料随 demo seed 安装', () => {
        const docs = db.prepare("SELECT COUNT(*) AS n FROM local_knowledge_docs WHERE title LIKE '针状焦演示%'").get().n;
        assert(docs >= 3, '应有针状焦演示知识库文档');
        const corpus = db.prepare("SELECT COUNT(*) AS n FROM distillation_corpus WHERE corpus_uuid LIKE 'demo-corpus-needle-coke-%' AND validated=1").get().n;
        assert(corpus >= 2, '应有已验证演示反哺语料');
      });
      await t('S105-2 G7 种子可重入且不重复追加', () => {
        const demoSeed = require(path.join(R, 'dist/main/db-seeds-demo'));
        const before = {
          docs: db.prepare("SELECT COUNT(*) AS n FROM local_knowledge_docs WHERE title LIKE '针状焦演示%'").get().n,
          corpus: db.prepare("SELECT COUNT(*) AS n FROM distillation_corpus WHERE corpus_uuid LIKE 'demo-corpus-needle-coke-%'").get().n,
        };
        demoSeed.seedNeedleCokeOperationalDemo(db);
        const after = {
          docs: db.prepare("SELECT COUNT(*) AS n FROM local_knowledge_docs WHERE title LIKE '针状焦演示%'").get().n,
          corpus: db.prepare("SELECT COUNT(*) AS n FROM distillation_corpus WHERE corpus_uuid LIKE 'demo-corpus-needle-coke-%'").get().n,
        };
        assertEq(after.docs, before.docs);
        assertEq(after.corpus, before.corpus);
      });
    }
  }

  section('S107 V5.0 整改 G10/G11 放大 π 相似与 SOP 包络带');
  {
    let scaleSvc107, sopSvc107;
    try { ({ scaleupService: scaleSvc107 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) {}
    try { ({ sopService: sopSvc107 } = require(path.join(R, 'dist/services/sop-service'))); } catch (e) {}
    if (!scaleSvc107 || !sopSvc107 || !taskRepo || !recommendRepo || !db) {
      for (let _i = 0; _i < 2; _i++) skip('S107 依赖缺失');
    } else {
      await t('S107-1 scaleupService.assessPiSimilarity 有量纲基准仅展示比率，不参与守恒判定（U1 修正）', () => {
        db.prepare("INSERT OR IGNORE INTO field_type_dimensions (standard_field_type, m_exp, l_exp, t_exp, theta_exp, dimensionless, pack_id) VALUES ('volume', 0, 3, 0, 0, 0, 'builtin')").run();
        db.prepare("INSERT OR IGNORE INTO process_defs (process_code, process_name) VALUES ('S107_PC', 'S107 工艺')").run();
        const project = scaleSvc107.createProject({ name:'S107 π 项目' });
        scaleSvc107.upsertLevel({ project_id: project.id, level:'lab', process_code:'S107_PC', scale_basis:{ volume_m3: 10 } });
        scaleSvc107.upsertLevel({ project_id: project.id, level:'prod', process_code:'S107_PC', scale_basis:{ volume_m3: 10.5 } });
        const report = scaleSvc107.assessPiSimilarity(project.id, 'lab', 'prod', 0.1);
        // volume 是有量纲物理量（L³），只展示放大比率，不参与 π 守恒判定；无其他无量纲基准可判 → insufficient
        assertEq(report.conclusion, 'insufficient');
        const volEntry = report.entries.find(e => e.basis_key === 'volume_m3');
        assertNotNull(volEntry, 'volume_m3 应仍作为展示条目返回');
        assertEq(volEntry.judged, false);
        assertEq(volEntry.conserved, false);
        assertEq(report.conserved_count, 0);
        assertEq(report.violated_count, 0);
        assert(report.warnings.some(w => w.includes('不参与 π 守恒判定')), '应提示有量纲基准不参与守恒判定');
      });

      await t('S107-2 SOP 从同工艺 A 类反馈样本写入 P10-P90 操作包络带', () => {
        db.prepare("INSERT OR IGNORE INTO process_defs (process_code, process_name) VALUES ('S107_SOP_PC', 'S107 SOP 工艺')").run();
        db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code, field_name, field_category, standard_field_type, unit, process_code) VALUES ('s107_temp', 'S107 SOP 温度', 'process', 'temperature', '℃', 'S107_SOP_PC')").run();
        const values = [100, 110, 120, 130, 140];
        const insertMetric = (taskId, value, suffix) => {
          const areaId = db.prepare("INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?, ?, 'S107 区', 1)").run(taskId, 'S107_AREA_' + suffix).lastInsertRowid;
          const stageId = db.prepare("INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?, ?, ?, 'S107 段', 1)").run(taskId, areaId, 'S107_STAGE_' + suffix).lastInsertRowid;
          const unitId = db.prepare("INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?, ?, ?, 'S107 单元', 'unit', 1)").run(taskId, stageId, 'S107_UNIT_' + suffix).lastInsertRowid;
          db.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit, data_source) VALUES (?, ?, ?, 's107_temp', 'S107 SOP 温度', ?, '℃', 'test')").run(taskId, stageId, unitId, value);
        };
        const taskIds = [];
        for (let i = 0; i < values.length; i++) {
          const productionBatchId = 'S107-PB-' + i;
          db.prepare(`INSERT OR IGNORE INTO production_batches
            (id,process_code,batch_type,batch_no,status,created_at,updated_at)
            VALUES (?,'S107_SOP_PC','production',?,'confirmed',datetime('now'),datetime('now'))`)
            .run(productionBatchId, productionBatchId);
          const task = taskRepo.createTask({ task_name:'S107 A样本' + i, task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S107', target_summary:'sop envelope' });
          db.prepare("UPDATE analysis_tasks SET process_code='S107_SOP_PC',production_batch_id=? WHERE id=?").run(productionBatchId, task.id);
          insertMetric(task.id, values[i], 'A' + i);
          recommendRepo.saveExecutionFeedback({ task_id: task.id, recommendation_id: null, feedback_status:'completed', actual_execution_note:'ok', actual_result_summary:'ok', feedback_user:'S107', feedback_time:new Date().toISOString() });
          recommendRepo.updateTaskFeedbackSampleClass(task.id, 'A', 1.0);
          taskIds.push(task.id);
        }
        const golden = taskRepo.createTask({ task_name:'S107 黄金', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'S107', target_summary:'golden' });
        db.prepare("UPDATE analysis_tasks SET process_code='S107_SOP_PC' WHERE id=?").run(golden.id);
        insertMetric(golden.id, 125, 'GOLDEN');
        db.prepare("INSERT OR IGNORE INTO golden_batches (task_id, label, is_active) VALUES (?, 'S107 黄金', 1)").run(golden.id);
        const res = sopSvc107.generateFromGolden(golden.id);
        const row = db.prepare('SELECT content_json FROM sop_documents WHERE id=?').get(res.sopId);
        const content = JSON.parse(row.content_json);
        const param = content.sections[0].param_rows.find(p => p.field_code === 's107_temp');
        assertNotNull(param.operation_envelope, '应写入 operation_envelope');
        assertEq(param.operation_envelope.sample_count, 5);
        assert(param.operation_envelope.p10 > 100 && param.operation_envelope.p90 < 140, 'P10/P90 应来自 A 类样本分位数');
      });
    }
  }

  section('S109 V5.0 整改 G13 协作包 Ed25519 机器签名');
  {
    let collabSvc109;
    try { ({ collabPackService: collabSvc109 } = require(path.join(R, 'dist/services/collab-pack-service'))); } catch (e) {}
    if (!collabSvc109 || !db) {
      for (let _i = 0; _i < 2; _i++) skip('S109 依赖缺失');
    } else {
      const pack109 = path.join(testDir, 's109.cgxpack');
      await t('S109-1 exportPack 自动附加 Ed25519 公钥签名并可验源', () => {
        db.prepare("INSERT OR IGNORE INTO field_dictionary (field_code, field_name, data_type, field_category) VALUES ('s109_field', 'S109 字段', 'number', 'process')").run();
        const res = collabSvc109.exportPack({ kinds:['dictionary'], machineLabel:'S109机', outPath: pack109 });
        assertNotNull(res.sha256, '应返回 sha256');
        const parsed = collabSvc109.parsePack(pack109);
        assertEq(parsed.signatureVerified, true);
        assert(parsed.machineKeyFingerprint && parsed.machineKeyFingerprint.length >= 8, '应返回机器公钥指纹');
      });
      await t('S109-2 篡改签名会被验源阻断为 false', () => {
        const obj = JSON.parse(fs.readFileSync(pack109, 'utf-8'));
        const sigBuf = Buffer.from(obj.signature, 'base64');
        sigBuf[0] = sigBuf[0] ^ 0xff;
        obj.signature = sigBuf.toString('base64');
        const tampered = path.join(testDir, 's109_bad_sig.cgxpack');
        fs.writeFileSync(tampered, JSON.stringify(obj, null, 2), 'utf-8');
        const parsed = collabSvc109.parsePack(tampered);
        assertEq(parsed.signatureVerified, false);
      });
    }
  }

  section('S110 V5.0 整改 G6 演示数据载入服务数据构造层');
  {
    let demoSvc110;
    try { ({ demoDataService: demoSvc110 } = require(path.join(R, 'dist/services/demo-data-service'))); } catch (e) {}
    if (!demoSvc110 || !db) {
      skip('S110 依赖缺失');
    } else {
      await t('S110-1 installNeedleCokeDemoData 幂等安装并返回统计', () => {
        const before = demoSvc110.needleCokeSummary();
        const res = demoSvc110.installNeedleCokeDemoData();
        const after = demoSvc110.needleCokeSummary();
        assertEq(res.pack_id, 'builtin-needle-coke-demo');
        assert(after.econ_items >= 6, '应有演示经济条目');
        assert(after.knowledge_docs >= 3, '应有演示知识库文档');
        const res2 = demoSvc110.installNeedleCokeDemoData();
        assertEq(res2.summary.econ_items, after.econ_items);
        assertEq(res2.summary.knowledge_docs, after.knowledge_docs);
        assert(after.demo_tasks >= before.demo_tasks, '安装不应减少演示任务');
      });
    }
  }


}

module.exports = { run };

