'use strict';

/** S70/S74/S71/S72/S73/S75 经济账套、核算、脱敏与建议影响领域测试。 */
async function run(ctx) {
  const { R, path, crypto, dbMod, taskRepo, auditRepo, recommendRepo, graphRepo, promptRepo, section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr } = ctx;

  section('S70 V4.0 A3 经济账套（激活互斥 / 引用阻断 / 级联删 / upsert 幂等 / JOIN）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!zdb) {
      for (let _i = 0; _i < 5; _i++) skip('S70 依赖缺失');
    } else {
      let bookA = null, bookB = null;

      await t('S70-1 条目/账套 upsert 幂等（ON CONFLICT 更新不重复插）', () => {
        const insItem = zdb.prepare(`INSERT INTO econ_items (item_code, item_type, name, default_unit, updated_at)
          VALUES (?,?,?,?,datetime('now'))
          ON CONFLICT(item_code) DO UPDATE SET item_type=excluded.item_type, name=excluded.name,
            default_unit=excluded.default_unit, updated_at=excluded.updated_at`);
        insItem.run('s70_raw', 'raw', 'S70原料', 't');
        insItem.run('s70_raw', 'raw', 'S70原料改名', 't');   // 二次 = 更新
        const rows = zdb.prepare("SELECT * FROM econ_items WHERE item_code='s70_raw'").all();
        assertEq(rows.length, 1, 'upsert 不应重复插入');
        assertEq(rows[0].name, 'S70原料改名', 'upsert 应更新名称');
      });

      await t('S70-2 账套激活全局互斥（全表置0 → 目标置1）', () => {
        bookA = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S70账套A','CNY',0)").run().lastInsertRowid;
        bookB = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S70账套B','CNY',0)").run().lastInsertRowid;
        const activate = (id) => {
          const tx = zdb.transaction(() => {
            zdb.prepare('UPDATE econ_price_books SET is_active=0 WHERE is_active=1').run();
            zdb.prepare("UPDATE econ_price_books SET is_active=1 WHERE id=?").run(id);
          });
          tx();
        };
        activate(bookA);
        activate(bookB);   // 切换到 B，A 应自动归 0
        const actIds = zdb.prepare('SELECT id FROM econ_price_books WHERE is_active=1').all().map(r => r.id);
        assertEq(actIds.length, 1, '至多一个激活账套');
        assertEq(actIds[0], Number(bookB), '最后激活的应为 B');
      });

      await t('S70-3 条目被价格/绑定引用 → 阻断删除（IN_USE 语义）', () => {
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(bookA, 's70_raw', 3000, 't');
        const priceRef = zdb.prepare('SELECT COUNT(*) AS n FROM econ_prices WHERE item_code=?').get('s70_raw').n;
        const linkRef = zdb.prepare('SELECT COUNT(*) AS n FROM econ_field_links WHERE item_code=?').get('s70_raw').n;
        assert(priceRef > 0 || linkRef > 0, '存在引用时应判定为 IN_USE（handler 据此阻断删除）');
      });

      await t('S70-4 删除账套级联删其价格明细（单事务）', () => {
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(bookB, 's70_raw', 3100, 't');
        const before = zdb.prepare('SELECT COUNT(*) AS n FROM econ_prices WHERE book_id=?').get(bookB).n;
        assertGt(before, 0, '删除前 B 账套应有价格');
        const tx = zdb.transaction(() => {
          zdb.prepare('DELETE FROM econ_prices WHERE book_id=?').run(bookB);
          zdb.prepare('DELETE FROM econ_price_books WHERE id=?').run(bookB);
        });
        tx();
        assertEq(zdb.prepare('SELECT COUNT(*) AS n FROM econ_prices WHERE book_id=?').get(bookB).n, 0, '价格应被级联删除');
        assertNotNull(zdb.prepare('SELECT id FROM econ_price_books WHERE id=?').get(bookA) || null, 'A 账套不应受影响');
      });

      await t('S70-5 价格明细 JOIN 条目取名/类型 + 字段绑定 upsert(field_code) 幂等', () => {
        const priceRows = zdb.prepare(`SELECT ep.item_code, ep.unit_price, COALESCE(NULLIF(ep.unit,''), ei.default_unit) AS unit,
            ei.name AS item_name, ei.item_type
          FROM econ_prices ep LEFT JOIN econ_items ei ON ei.item_code=ep.item_code WHERE ep.book_id=?`).all(bookA);
        const r = priceRows.find(x => x.item_code === 's70_raw');
        assertNotNull(r, '应能 JOIN 到价格行');
        assertEq(r.item_name, 'S70原料改名', 'JOIN 应取到条目名');
        assertEq(r.item_type, 'raw', 'JOIN 应取到条目类型');
        const insLink = zdb.prepare(`INSERT INTO econ_field_links (field_code, item_code, link_role, updated_at)
          VALUES (?,?,?,datetime('now'))
          ON CONFLICT(field_code) DO UPDATE SET item_code=excluded.item_code, link_role=excluded.link_role, updated_at=excluded.updated_at`);
        insLink.run('s70_raw_qty', 's70_raw', 'consume');
        insLink.run('s70_raw_qty', 's70_raw', 'output');   // 幂等更新 role
        const links = zdb.prepare("SELECT * FROM econ_field_links WHERE field_code='s70_raw_qty'").all();
        assertEq(links.length, 1, '绑定 upsert 不应重复');
        assertEq(links[0].link_role, 'output', '绑定 upsert 应更新 role');
      });
    }
  }

  // ══ S74 V4.0 C2 价值优化任务类型 ══════════════════════════════════════════
  // 零 schema：task_type 增 profit_max/energy_min/cost_min → 任务可建 / 提示词按类型命中 /
  // 策略脱敏模板激活白名单随 TaskType 枚举自动接纳（VALID_ACTIVATION_TASK_TYPES）。
  section('S74 V4.0 C2 价值优化任务类型（三类可建 / 提示词命中 / 激活白名单接纳）');
  {
    const ECON_TYPES = ['profit_max', 'energy_min', 'cost_min'];
    if (!taskRepo || !promptRepo || !auditRepo) {
      for (let _i = 0; _i < 3; _i++) skip('S74 依赖缺失');
    } else {
      await t('S74-1 三类经济任务可创建且 task_type 正确落库', () => {
        for (const tt of ECON_TYPES) {
          const tk = taskRepo.createTask({ task_name: 'S74-' + tt, task_type: tt, task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'econ opt' });
          assertNotNull(tk && tk.id, tt + ' 任务应创建');
          const got = taskRepo.getTaskById(tk.id);
          assertEq(got.task_type, tt, 'task_type 应原样落库（自由 TEXT）');
        }
      });

      await t('S74-2 提示词按 task_type 命中三类经济领域 seed 模板', () => {
        // 测试环境默认不跑 initializeSeedData（S17 内置模板 0 个）；此处显式载入验证 C2 三条 seed。
        try { require(path.join(R, 'dist/services/seed-data')).initializeSeedData(); } catch (e) { /* 幂等，忽略 */ }
        for (const tt of ECON_TYPES) {
          const tpls = promptRepo.listPromptTemplates({ task_type: tt });
          assertArr(tpls, 1, tt + ' 应有至少一条提示词模板');
          assert(tpls.some(x => x.template_code === tt), tt + ' 应命中同名 seed 模板');
        }
      });

      await t('S74-3 策略模板激活白名单接纳经济类型、拒绝非法类型', () => {
        // 建真实脱敏策略模板供 FK（strategy_template_activations.template_id → desensitization_strategy_templates.id）
        const tpl = auditRepo.createStrategyTemplate({
          template_code: 'S74_TPL', template_name: 'S74脱敏模板', scenario_type: 'general',
          description: 'C2 白名单测试', enabled: true, rule_ids: [],
        });
        assertNotNull(tpl && tpl.id, '应建出策略模板');
        // 合法：经济类型通过白名单并 UPSERT 成功
        auditRepo.activateTemplateForTaskType('profit_max', tpl.id, 'S74');
        assertEq(auditRepo.getActiveTemplateIdForTaskType('profit_max'), tpl.id, 'profit_max 激活应生效');
        auditRepo.deactivateTemplateForTaskType('profit_max');
        // 非法：越界 task_type 阻断式报错（不静默落库）
        let threw = false;
        try { auditRepo.activateTemplateForTaskType('bogus_type_x', tpl.id, 'S74'); }
        catch (e) { threw = /非法任务类型/.test(String(e.message)); }
        assert(threw, '非法 task_type 应抛白名单错误');
      });
    }
  }

  // ══ S71 V4.0 A2 经济核算底座 ══════════════════════════════════════════════
  // economic-calc-service：计价四表 / 三表三正确列取值 / 单位对齐 / 分装置聚合 / 缺价降级。
  section('S71 V4.0 A2 经济核算底座（calcForTask / energyByArea / 缺价与换算降级）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalc71 = null;
    try { ({ economicCalcService: econCalc71 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    if (!zdb || !econCalc71 || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 5; _i++) skip('S71 依赖缺失');
    } else {
      let tid71 = null, book71 = null;

      await t('S71-1 计价四表就绪 + 账套/条目/价格/字段绑定种子', () => {
        for (const tb of ['econ_items', 'econ_price_books', 'econ_prices', 'econ_field_links']) {
          assertNotNull(zdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tb), `表 ${tb} 应存在`);
        }
        const insItem = zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)');
        insItem.run('s71_raw', 'raw', 'S71原料', 't');
        insItem.run('s71_prod', 'product', 'S71产品', 't');
        insItem.run('s71_elec', 'energy', 'S71电力', 'kWh');
        book71 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S71账套','CNY',1)").run().lastInsertRowid;
        const insPrice = zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)');
        insPrice.run(book71, 's71_raw', 3000, 't');
        insPrice.run(book71, 's71_prod', 8000, 't');
        insPrice.run(book71, 's71_elec', 0.6, 'kWh');
        const insLink = zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)');
        insLink.run('s71_raw_qty', 's71_raw', 'consume');
        insLink.run('s71_prod_qty', 's71_prod', 'output');
        insLink.run('s71_elec_kwh', 's71_elec', 'consume');
        graphRepo.upsertField({ field_code: 's71_raw_qty', field_name: 'S71原料量', field_category: 'raw_material', unit: 't' });
        graphRepo.upsertField({ field_code: 's71_prod_qty', field_name: 'S71产量', field_category: 'product', unit: 't' });
        graphRepo.upsertField({ field_code: 's71_elec_kwh', field_name: 'S71电耗', field_category: 'process', unit: 'kWh' });
      });

      await t('S71-2 calcForTask：三表三列取值 + 三分量与毛利正确', () => {
        const tk = taskRepo.createTask({ task_name: 'S71核算', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'econ' });
        tid71 = tk.id;
        // 原料 2t（value_number）/ 产品 1.5t（actual_value_number）/ 电耗 1000kWh（actual_value 四层链）
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tid71, 's71_rm', 'S71原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tid71, rm.lastInsertRowid, 's71_raw_qty', 'S71原料量', 2);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tid71, 's71_prod_qty', 'S71产量', 1.5);
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tid71, 'S71A', 'S71装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tid71, da.lastInsertRowid, 'S71S', 'S71工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tid71, sg.lastInsertRowid, 'S71U', 'S71单元', 'reactor', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tid71, sg.lastInsertRowid, un.lastInsertRowid, 's71_elec_kwh', 'S71电耗', 1000);
        const res = econCalc71.calcForTask(tid71);
        assertEq(res.raw_cost, 6000, '原料成本 2t×3000');
        assertEq(res.energy_cost, 600, '能耗成本 1000kWh×0.6');
        assertEq(res.product_revenue, 12000, '产品收入 1.5t×8000');
        assertEq(res.gross_margin, 5400, '毛利 = 收入−原料−能耗');
        assertEq(res.book_id, Number(book71), '应命中激活账套');
      });

      await t('S71-3 energyByArea：能耗行带 node/area 归属并按装置区聚合', () => {
        const n = graphRepo.addNode({ displayName: 'S71电表', nodeType: 'unit', nodeCode: 'E-101', parentAreaCode: 'S71区', x: 0, y: 0 });
        zdb.prepare('INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code) VALUES (?,?)').run(n.node_id, 's71_elec_kwh');
        const calc = econCalc71.calcForTask(tid71);
        const eline = calc.energy_lines.find(l => l.field_code === 's71_elec_kwh');
        assertNotNull(eline, '应有电耗分项行');
        assertEq(eline.node_code, 'E-101', '能耗行应带 node_code');
        assertEq(eline.area_code, 'S71区', '能耗行应带 area_code');
        const byArea = econCalc71.energyByArea(tid71);
        const row = byArea.find(r => r.area_code === 'S71区');
        assertNotNull(row, '应有 S71区 聚合行');
        assertEq(row.cost, 600, '装置区能耗小计');
      });

      await t('S71-4 缺价降级：无价条目 cost=0 + warning，不抛错', () => {
        zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s71_steam','energy','S71蒸汽','t')").run();
        zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES ('s71_steam_qty','s71_steam','consume')").run();
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tid71, 's71_steam_qty', 'S71蒸汽量', 3);
        const res = econCalc71.calcForTask(tid71);
        const sline = res.energy_lines.find(l => l.field_code === 's71_steam_qty');
        assertNotNull(sline, '缺价行仍应出现在分项中');
        assertEq(sline.cost, 0, '缺价行成本按 0');
        assert(res.warnings.some(w => w.indexOf('s71_steam') >= 0), '应有缺价 warning');
        assertEq(res.gross_margin, 5400, '缺价行不影响其余分量');
      });

      await t('S71-5 单位对齐：字段 kg × 计价 CNY/t 经 unit_conversions 折算', () => {
        zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s71_raw2','raw','S71辅料','t')").run();
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book71, 's71_raw2', 1000, 't');
        zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES ('s71_raw2_kg','s71_raw2','consume')").run();
        graphRepo.upsertField({ field_code: 's71_raw2_kg', field_name: 'S71辅料量', field_category: 'raw_material', unit: 'kg' });
        const rm2 = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tid71, 's71_rm2', 'S71辅料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tid71, rm2.lastInsertRowid, 's71_raw2_kg', 'S71辅料量', 500);
        const res = econCalc71.calcForTask(tid71);
        const line = res.raw_lines.find(l => l.field_code === 's71_raw2_kg');
        assertNotNull(line, '应有辅料分项行');
        assert(Math.abs(line.cost - 500) < 1e-6, `500kg=0.5t×1000 应=500，实 ${line.cost}`);
        assertEq(res.raw_cost, 6500, '原料成本合计 6000+500');
      });
    }
  }

  // ══ S72 V4.0 A1 经济核算总览（快照 / sha256 / 回看）═════════════════════════
  // A1 在 A2 calcForTask 上锁定一次本地经济核算结果，写 econ_calc_snapshots。
  // sha256 覆盖 breakdown_json，价格/成本/利润只留本地库，不进入外发链路。
  section('S72 V4.0 A1 经济核算总览（snapshot 落库 / SHA256 / listSnapshots）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalc72 = null;
    try { ({ economicCalcService: econCalc72 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    if (!zdb || !econCalc72 || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 3; _i++) skip('S72 依赖缺失');
    } else {
      let tid72 = null, book72 = null;

      await t('S72-1 econ_calc_snapshots 表与索引存在', () => {
        assertNotNull(zdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='econ_calc_snapshots'").get(), 'econ_calc_snapshots 表应存在');
        assertNotNull(zdb.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_econ_snap_task'").get(), 'idx_econ_snap_task 索引应存在');
      });

      await t('S72-2 snapshot：落库列值与 calcForTask 一致，sha256 覆盖 breakdown_json', () => {
        const insItem = zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)');
        insItem.run('s72_raw', 'raw', 'S72原料', 't');
        insItem.run('s72_prod', 'product', 'S72产品', 't');
        insItem.run('s72_elec', 'energy', 'S72电力', 'kWh');
        book72 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S72账套','CNY',0)").run().lastInsertRowid;
        const insPrice = zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)');
        insPrice.run(book72, 's72_raw', 2000, 't');
        insPrice.run(book72, 's72_prod', 7000, 't');
        insPrice.run(book72, 's72_elec', 0.5, 'kWh');
        const insLink = zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)');
        insLink.run('s72_raw_qty', 's72_raw', 'consume');
        insLink.run('s72_prod_qty', 's72_prod', 'output');
        insLink.run('s72_elec_kwh', 's72_elec', 'consume');
        graphRepo.upsertField({ field_code: 's72_raw_qty', field_name: 'S72原料量', field_category: 'raw_material', unit: 't' });
        graphRepo.upsertField({ field_code: 's72_prod_qty', field_name: 'S72产量', field_category: 'product', unit: 't' });
        graphRepo.upsertField({ field_code: 's72_elec_kwh', field_name: 'S72电耗', field_category: 'process', unit: 'kWh' });

        const tk = taskRepo.createTask({ task_name: 'S72核算总览', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'snapshot' });
        tid72 = tk.id;
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tid72, 's72_rm', 'S72原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tid72, rm.lastInsertRowid, 's72_raw_qty', 'S72原料量', 3);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tid72, 's72_prod_qty', 'S72产量', 2);
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tid72, 'S72A', 'S72装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tid72, da.lastInsertRowid, 'S72S', 'S72工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tid72, sg.lastInsertRowid, 'S72U', 'S72单元', 'reactor', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tid72, sg.lastInsertRowid, un.lastInsertRowid, 's72_elec_kwh', 'S72电耗', 400);

        const calc = econCalc72.calcForTask(tid72, Number(book72));
        assertEq(calc.raw_cost, 6000, '原料成本 3t×2000');
        assertEq(calc.energy_cost, 200, '电耗成本 400kWh×0.5');
        assertEq(calc.product_revenue, 14000, '产品收入 2t×7000');
        assertEq(calc.gross_margin, 7800, '毛利');
        const ref = econCalc72.snapshot(tid72, Number(book72));
        assertGt(ref.id, 0, 'snapshot 返回 id');
        const row = zdb.prepare('SELECT * FROM econ_calc_snapshots WHERE id=?').get(ref.id);
        assertNotNull(row, '快照应落库');
        assertEq(row.task_id, tid72, 'task_id 正确');
        assertEq(row.book_id, Number(book72), 'book_id 正确');
        assertEq(row.raw_cost, calc.raw_cost, 'raw_cost 一致');
        assertEq(row.energy_cost, calc.energy_cost, 'energy_cost 一致');
        assertEq(row.product_revenue, calc.product_revenue, 'product_revenue 一致');
        assertEq(row.gross_margin, calc.gross_margin, 'gross_margin 一致');
        // O-6 收口：封签改走 semanticHashRef（域分隔 + 版本标记），载荷仍是落库的
        // breakdown_json 字节本身。用同一入口独立复算，不照抄实现表达式。
        const { semanticHashRef: semHash72 } = require(path.join(R, 'dist/shared/contracts/canonical-hash'));
        const expectedHash = semHash72('econ.calc-snapshot', row.breakdown_json);
        assertEq(row.sha256, expectedHash, 'sha256 应覆盖 breakdown_json');
        assertEq(ref.sha256, expectedHash, '返回 sha256 与落库一致');
      });

      await t('S72-3 listSnapshots：按任务回看且新快照排前', () => {
        const second = econCalc72.snapshot(tid72, Number(book72));
        const rows = econCalc72.listSnapshots(tid72, 5);
        assert(rows.length >= 2, '应至少回看两条快照');
        assertEq(rows[0].id, second.id, '最新快照应排在最前');
        assert(rows.every(r => r.task_id === tid72), 'listSnapshots 只返回当前任务快照');
      });
    }
  }

  // ══ S73 V4.0 C1 经济脱敏（定级 / P0 屏蔽 / 金丝雀扩种）══════════════════════
  section('S73 V4.0 C1 经济脱敏（C 类定级 / P0 屏蔽 / 金丝雀扩种）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let pl73 = null, canary73 = null;
    try { ({ desensitizationPipeline: pl73 } = require(path.join(R, 'dist/services/desensitization-pipeline'))); } catch (_) { /* skip */ }
    try { canary73 = require(path.join(R, 'dist/services/outbound-canary-service')); } catch (_) { /* skip */ }
    if (!zdb || !pl73 || !canary73) {
      for (let _i = 0; _i < 3; _i++) skip('S73 desensitizationPipeline / outbound-canary-service 不可用');
    } else {
      const stamp73 = Date.now();
      const econField73 = 'S73_ECON_' + stamp73;
      const linkField73 = 'S73_LINK_' + stamp73;
      const normalField73 = 'S73_NORMAL_' + stamp73;
      const activePrice73 = 730001.23;
      const inactivePrice73 = 730002.34;
      const latestMargin73 = 730003.45;
      const oldMargin73 = 730004.56;
      let task73;

      await t('S73-1 一键经济字段定级：field_economics/econ_field_links → C 类 + enabled=1，禁用被阻断', () => {
        const insDict73 = zdb.prepare(`
          INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at)
          VALUES (?, ?, ?, ?, datetime('now'))
        `);
        insDict73.run(econField73, '经济系数字段', 'process', 'CNY/t');
        insDict73.run(linkField73, '价格绑定字段', 'raw_material', 'kg');
        insDict73.run(normalField73, '普通字段', 'process', 'kg');
        zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, 'per_unit_change', ?, 'CNY')").run(econField73, 730000.12);
        zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, 'raw', ?, 'kg')").run('s73_raw', 'S73原料');
        zdb.prepare("INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, 's73_raw', 'consume')").run(linkField73);
        zdb.prepare(`
          INSERT INTO field_classification
            (field_code, field_category, classification, restore_whitelist, external_send_allowed, notes, updated_at, enabled)
          VALUES (?, 'process', 'B', 0, 1, 'pre-disabled', datetime('now'), 0)
          ON CONFLICT(field_code) DO UPDATE SET classification='B', external_send_allowed=1, enabled=0
        `).run(econField73);

        const marked = auditRepo.markEconomicFieldsConfidential();
        assert(marked.field_codes.includes(econField73), 'field_economics 字段应被标记');
        assert(marked.field_codes.includes(linkField73), 'econ_field_links 字段应被标记');
        const econCls = auditRepo.getFieldClassification(econField73);
        const linkCls = auditRepo.getFieldClassification(linkField73);
        assertEq(econCls.classification, 'C', '经济系数字段应为 C 类');
        assertEq(econCls.external_send_allowed, 0, '经济系数字段应禁止外发');
        assertEq(econCls.enabled, 1, '经济系数字段必须保持 enabled=1');
        assertEq(linkCls.classification, 'C', '价格绑定字段应为 C 类');
        assertEq(linkCls.enabled, 1, '价格绑定字段必须保持 enabled=1');
        const listRow = auditRepo.listFieldClassifications().find(r => r.field_code === econField73);
        assert(listRow && listRow.is_economic_secret === 1, '列表应带 is_economic_secret 标识');
        let blocked = false;
        try { auditRepo.setFieldClassificationEnabled(econField73, false); } catch (e) { blocked = /经济机密字段/.test(String(e.message || e)); }
        assert(blocked, '禁用经济机密字段应被服务端阻断');
      });

      await t('S73-2 经济 C 类字段进入任务包 → P0_BLOCK，原值不出现在脱敏输出', () => {
        const tr = taskRepo.createTask({ task_name: 'S73经济脱敏', task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal', target_summary: 't', creator_name: 'S73' });
        task73 = tr.id;
        const pkg = { layer3_process_dynamic: [{ area_code: 'A', stages: [{ stage_code: 'S', units: [{ unit_code: 'U', metrics: [
          { field_code: econField73, field_name: '经济机密', actual_value: 731234.56, setpoint_value: 731235.56, average_value: 731236.56, max_value: 731237.56, min_value: 731238.56, is_external_send: 1 },
          { field_code: normalField73, field_name: '普通字段', actual_value: 12.34, is_external_send: 1 },
        ]}]}]}]};
        const out = pl73.desensitize(task73, pkg, {});
        const txt = JSON.stringify(out);
        assert(!txt.includes('731234.56'), '经济字段原值不应出现在脱敏输出');
        const m = out.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        assertEq(m.actual_value, '[已屏蔽-核心机密]', '经济字段 actual_value 应 P0 屏蔽');
        const row = zdb.prepare("SELECT strategy_type FROM task_field_mappings WHERE task_id=? AND original_field_code=? ORDER BY id DESC LIMIT 1").get(task73, econField73);
        assertNotNull(row); assertEq(row.strategy_type, 'P0_BLOCK', '映射应记录 P0_BLOCK');
      });

      await t('S73-3 金丝雀扩种：激活账套价格 + 最近5条快照分量命中，非激活/旧快照不命中', () => {
        const bookActive = Number(zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S73 active', 'CNY', 1)").run().lastInsertRowid);
        const bookInactive = Number(zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S73 inactive', 'CNY', 0)").run().lastInsertRowid);
        zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s73_price_active', 'raw', 'S73活跃价格', 'kg')").run();
        zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s73_price_inactive', 'raw', 'S73非活跃价格', 'kg')").run();
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookActive, 's73_price_active', activePrice73, 'kg');
        zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(bookInactive, 's73_price_inactive', inactivePrice73, 'kg');

        for (let i = 0; i < 6; i++) {
          zdb.prepare(`
            INSERT INTO econ_calc_snapshots
              (task_id, book_id, raw_cost, energy_cost, product_revenue, gross_margin, breakdown_json, sha256, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now', ?))
          `).run(
            task73, bookActive,
            1000 + i, 2000 + i, 3000 + i,
            i === 0 ? oldMargin73 : (latestMargin73 + i),
            '{}', 's73hash' + i, '-' + (6 - i) + ' minutes'
          );
        }

        const inv = canary73.buildInventory(task73);
        const activeHit = canary73.scanOutboundText('active price ' + activePrice73, inv);
        assert(!activeHit.clean && activeHit.hits.some(h => h.field_code === 'econ_price:s73_price_active'), '激活账套价格应命中金丝雀');
        const inactiveHit = canary73.scanOutboundText('inactive price ' + inactivePrice73, inv);
        assert(inactiveHit.clean, '非激活账套价格不应播种');
        const latestHit = canary73.scanOutboundText('latest margin ' + (latestMargin73 + 5), inv);
        assert(!latestHit.clean && latestHit.hits.some(h => String(h.field_code).indexOf('gross_margin') !== -1), '最近快照毛利应命中');
        const oldHit = canary73.scanOutboundText('old margin ' + oldMargin73, inv);
        assert(oldHit.clean, '超过最近5条的旧快照分量不应播种');
      });
    }
  }

  // ══ S75 V4.0 C3 AI 建议经济影响评估 ═══════════════════════════════════════
  section('S75 V4.0 C3 AI 建议经济影响评估（边际收益 / 成本变化 / 风险等级）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalc75 = null;
    try { ({ economicCalcService: econCalc75 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    if (!zdb || !econCalc75 || !taskRepo || !recommendRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S75 依赖缺失');
    } else {
      const stamp75 = Date.now();
      const field75 = 'S75_YIELD_' + stamp75;
      const noCoeff75 = 'S75_NOCOEFF_' + stamp75;

      function mkS75Task(name, fieldCode, actualValue) {
        const tk = taskRepo.createTask({ task_name: name, task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S75', target_summary: 'econ impact' });
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'S75A', 'S75装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S75S', 'S75工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'S75U', 'S75单元', 'reactor', 0);
        zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, field_category, unit, updated_at) VALUES (?,?,?,?,datetime(\'now\'))').run(fieldCode, fieldCode, 'process', 'pct');
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, fieldCode, fieldCode, actualValue);
        return tk.id;
      }

      await t('S75-1 建议幅度 × 字段经济系数 → 预计收益/成本变化，低风险通过', () => {
        const tid = mkS75Task('S75边际收益', field75, 10);
        zdb.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency) VALUES (?, 'per_unit_change', ?, 'CNY')").run(field75, 25);
        recommendRepo.saveRecommendations(tid, [{
          recommendation_code: 'S75-R1', recommendation_type: 'process_adjustment', goal_type: 'efficiency_target',
          goal_text: '提升收率', action_target_type: 'metric', action_target_code: field75, action_target_name: 'S75收率',
          action_direction: 'increase', suggested_range_min: 12, suggested_range_max: 14, unit: 'pct',
          priority_level: 'high', risk_level: 'low', model_reasoning_summary: 'S75', confidence_level: 'high',
          physics_check_passed: 1
        }]);
        const rec = recommendRepo.listRecommendationsByTask(tid).find(r => r.recommendation_code === 'S75-R1');
        assertNotNull(rec, '建议应已保存');
        const impact = econCalc75.marginalImpact(rec.id);
        assertEq(impact.deltaProfit, 75, '中点 13 - 当前 10 = 3；3×25=75');
        assertEq(impact.deltaCost, -75, '成本变化与收益变化反向');
        assertEq(impact.riskLevel, 'low', '物理校验通过且 low 风险 → low');
        assertEq(impact.fieldImpacts[0].delta, 3, '字段 delta 正确');
      });

      await t('S75-2 未配置经济系数 → 影响待量化，不伪造收益', () => {
        const tid = mkS75Task('S75待标注', noCoeff75, 50);
        recommendRepo.saveRecommendations(tid, [{
          recommendation_code: 'S75-R2', recommendation_type: 'process_adjustment', goal_type: 'cost_target',
          goal_text: '降低消耗', action_target_type: 'metric', action_target_code: noCoeff75, action_target_name: 'S75未配字段',
          action_direction: 'decrease', suggested_range_min: 45, suggested_range_max: 45, unit: 'pct',
          priority_level: 'medium', risk_level: 'medium', model_reasoning_summary: 'S75', confidence_level: 'medium'
        }]);
        const rec = recommendRepo.listRecommendationsByTask(tid).find(r => r.recommendation_code === 'S75-R2');
        assertNotNull(rec, '建议应已保存');
        const impact = econCalc75.marginalImpact(rec.id);
        assertEq(impact.deltaProfit, null, '缺系数时不返回伪收益');
        assertEq(impact.deltaCost, null, '缺系数时不返回伪成本');
        assert(impact.basis.some(x => x.indexOf('未配置经济系数') >= 0), 'basis 应指出缺少经济系数');
        assertEq(impact.riskLevel, 'mid', 'medium/未知物理校验 → mid');
      });
    }
  }

}

module.exports = { run };

