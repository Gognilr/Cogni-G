'use strict';

/** S86 设备健康经济损失、S88 行业包模板红线与 S87 沙盘培训领域测试。 */
async function run(ctx) {
  const { R, path, dbMod, taskRepo, graphRepo, section, t, skip, assert, assertEq, assertGt, assertNotNull } = ctx;

  section('S86 V4.0 C5 设备健康经济损失诊断（退化代理量 / 缺数据降级）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let lossSvc86 = null;
    try { ({ equipmentLossService: lossSvc86 } = require(path.join(R, 'dist/services/equipment-loss-service'))); } catch (e) { /* skip */ }
    if (!zdb || !lossSvc86 || !taskRepo || !graphRepo) {
      for (let _i = 0; _i < 2; _i++) skip('S86 C5 依赖缺失');
    } else {
      const stamp86 = Date.now();
      const fEnergy86 = 's86_energy_' + stamp86;
      const fNoBase86 = 's86_nobase_' + stamp86;
      const tk86 = taskRepo.createTask({ task_name: 'S86设备损失任务', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S86', target_summary: 'equipment loss' });
      const da86 = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk86.id, 'S86A', 'S86装置区', 0);
      const sg86 = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk86.id, da86.lastInsertRowid, 'S86S', 'S86工段', 0);
      const un86 = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk86.id, sg86.lastInsertRowid, 'S86U', 'S86换热器', 'heat-exchanger', 0);
      const node86 = graphRepo.addNode({ displayName: 'S86换热器', nodeType: 'unit', nodeCode: 'E-S86', x: 0, y: 0 });
      const nodeNoBase86 = graphRepo.addNode({ displayName: 'S86无基线设备', nodeType: 'unit', nodeCode: 'E-S86-NB', x: 10, y: 10 });

      zdb.prepare('UPDATE econ_price_books SET is_active = 0').run();
      const book86 = zdb.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('S86账套','CNY',1)").run().lastInsertRowid;
      zdb.prepare("INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES ('s86_power','energy','S86电力','kWh')").run();
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(book86, 's86_power', 0.5, 'kWh');
      zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit, safe_range_min, safe_range_max) VALUES (?,?,?,?,?,?)')
        .run(fEnergy86, 'S86电耗率', 'power', 'kWh/h', null, null);
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(fEnergy86, 's86_power', 'consume');
      zdb.prepare('INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code) VALUES (?,?)').run(node86.node_id, fEnergy86);
      zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, setpoint_value, unit) VALUES (?,?,?,?,?,?,?,?)')
        .run(tk86.id, sg86.lastInsertRowid, un86.lastInsertRowid, fEnergy86, 'S86电耗率', 130, 100, 'kWh/h');

      zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit) VALUES (?,?,?,?)')
        .run(fNoBase86, 'S86无基线电耗', 'power', 'kWh/h');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(fNoBase86, 's86_power', 'consume');
      zdb.prepare('INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code) VALUES (?,?)').run(nodeNoBase86.node_id, fNoBase86);
      zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)')
        .run(tk86.id, sg86.lastInsertRowid, un86.lastInsertRowid, fNoBase86, 'S86无基线电耗', 130, 'kWh/h');

      await t('S86-1 estimateForNode：能耗高于基线折算每日损失', () => {
        const res = lossSvc86.estimateForNode(tk86.id, node86.node_id);
        assertEq(res.node_code, 'E-S86', '应返回节点位号');
        assertGt(res.dailyLossCny, 0, '能耗上升应形成每日经济损失');
        assertEq(res.dailyLossCny, 360, '损失=30kWh/h×0.5CNY/kWh×24h');
        assert(res.basis.some(b => /能耗增量/.test(b)), 'basis 应记录折算依据');
        assertEq(res.confidence, null, '无 ML 可信度时 confidence=null');
      });

      await t('S86-2 estimateForTask：缺基线节点返回 null 不崩', () => {
        const rows = lossSvc86.estimateForTask(tk86.id);
        const nb = rows.find(r => r.node_code === 'E-S86-NB');
        assertNotNull(nb, '应包含缺基线节点');
        assertEq(nb.dailyLossCny, null, '缺基线不臆测损失');
        assert(nb.basis.some(b => /缺少设定值|数据不足/.test(b)), '应说明数据不足原因');
      });
    }
  }

  // ══ S88 V4.0 D2 行业包经济段（导出剔价 / 导入落库打 pack_id / 老包兼容）═══
  section('S88 V4.0 D2 行业包经济/放大模板段（红线：价格绝不入包）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let packSvc88 = null;
    try { packSvc88 = require(path.join(R, 'dist/services/industry-pack-service')); } catch (e) { /* skip */ }
    if (!zdb || !packSvc88) {
      for (let _i = 0; _i < 3; _i++) skip('S88 依赖缺失');
    } else {
      const stamp88 = Date.now();
      const pc88 = 'S88_PC_' + stamp88;
      const fD = 's88_field_' + stamp88;
      const iD = 's88_item_' + stamp88;
      const eD = 's88_energy_' + stamp88;
      const SECRET_PRICE = 987654.321;
      const SECRET_BOOK = 'S88SECRETBOOK_' + stamp88;
      zdb.prepare('INSERT OR REPLACE INTO process_defs (process_code, process_name) VALUES (?, ?)').run(pc88, 'S88行业包工艺');
      zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code) VALUES (?,?,?)').run(fD, 'S88字段', pc88);
      zdb.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)').run(iD, 'raw', 'S88原料', 't');
      zdb.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)').run(fD, iD, 'consume');
      zdb.prepare('INSERT OR REPLACE INTO econ_carbon_factors (energy_type, factor_kgco2_per_unit, unit, source) VALUES (?,?,?,?)').run(eD, 0.581, 'kWh', 'S88电网');
      // 价格账套（C 级机密，必须绝不出现在导出包内）
      const bookId88 = zdb.prepare('INSERT INTO econ_price_books (name, currency, is_active) VALUES (?, ?, 0)').run(SECRET_BOOK, 'CNY').lastInsertRowid;
      zdb.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)').run(bookId88, iD, SECRET_PRICE, 't');
      // 放大模板来源
      const proj88 = zdb.prepare("INSERT INTO scaleup_projects (name) VALUES ('S88放大')").run().lastInsertRowid;
      zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)').run(proj88, 'lab', pc88, JSON.stringify({ volume_m3: 1 }));
      zdb.prepare('INSERT INTO scaleup_levels (project_id, level, process_code, scale_basis_json) VALUES (?,?,?,?)').run(proj88, 'prod', pc88, JSON.stringify({ volume_m3: 10 }));

      await t('S88-1 exportPack：经济/放大模板段落包，价格账套绝不入包', () => {
        const pack = packSvc88.exportPack(zdb, { pack_name: 'S88导出' }, { processCode: pc88 });
        const econ = pack.payload.economics;
        assertNotNull(econ, 'payload 应含 economics 段');
        assert((econ.items || []).some(i => i.item_code === iD), 'economics.items 应含经济条目');
        assert((econ.field_links || []).some(l => l.field_code === fD && l.item_code === iD), 'economics.field_links 应含字段绑定');
        assert((econ.carbon_factors || []).some(c => c.energy_type === eD), 'economics.carbon_factors 应含碳因子');
        const st = pack.payload.scaleup_template;
        assertNotNull(st, 'payload 应含 scaleup_template 段');
        assert((st.levels || []).length >= 2, 'scaleup_template 应含 lab/prod 规模基准');
        // 红线：序列化后绝不含价格值 / 账套名 / 价格字段名
        const text = packSvc88.serializePack(pack);
        assert(text.indexOf(String(SECRET_PRICE)) === -1, '导出包绝不含价格数值');
        assert(text.indexOf('987654') === -1, '导出包绝不含价格数值片段');
        assert(text.indexOf(SECRET_BOOK) === -1, '导出包绝不含价格账套名');
        assert(text.indexOf('unit_price') === -1, '导出包绝不含 unit_price 字段');
        // 往返 sha256 校验
        const parsed = packSvc88.parsePackFile(text);
        assert((parsed.payload.economics.items || []).some(i => i.item_code === iD), '往返后 economics 应保留');
      });

      await t('S88-2 importPack：经济段落库打 pack_id，恶意注入价格被忽略', () => {
        const iX = 's88imp_item_' + stamp88;
        const eX = 's88imp_energy_' + stamp88;
        const fX = 's88imp_field_' + stamp88;
        const pack = {
          manifest: { pack_id: 's88pack_' + stamp88, pack_name: 'S88导入', industry: 'x', version: '1.1', created_by: 't', schema_version: 1 },
          payload: {
            economics: {
              items: [{ item_code: iX, item_type: 'raw', name: 'S88导入原料', default_unit: 't' }],
              carbon_factors: [{ energy_type: eX, factor_kgco2_per_unit: 0.5, unit: 'kWh', source: 't' }],
              field_links: [{ field_code: fX, item_code: iX, link_role: 'consume' }],
              // 恶意注入价格（PackEconomics 无此段，importPack 只读 items/carbon_factors/field_links）
              prices: [{ book_id: 999, item_code: iX, unit_price: 55555 }],
              price_books: [{ name: 'INJECTED', currency: 'CNY' }]
            },
            // 顶层恶意注入价格账套（同样应被忽略）
            econ_prices: [{ book_id: 999, item_code: iX, unit_price: 55555 }]
          }
        };
        const priceBefore = zdb.prepare('SELECT COUNT(*) AS n FROM econ_prices').get().n;
        const bookBefore = zdb.prepare('SELECT COUNT(*) AS n FROM econ_price_books').get().n;
        const r = packSvc88.importPack(zdb, pack, { strategy: 'skip', packId: 's88pack_' + stamp88 });
        assert(r.ok, 'importPack 应成功：' + (r.error || ''));
        assertEq((r.sections.econ_items || {}).inserted, 1, '经济条目应插入 1');
        assertEq((r.sections.carbon_factors || {}).inserted, 1, '碳因子应插入 1');
        assertEq((r.sections.econ_field_links || {}).inserted, 1, '字段绑定应插入 1');
        const itRow = zdb.prepare('SELECT pack_id FROM econ_items WHERE item_code=?').get(iX);
        assertEq(itRow.pack_id, 's88pack_' + stamp88, '经济条目应打 pack_id 溯源');
        // 红线：价格账套零变化（注入被忽略）
        assertEq(zdb.prepare('SELECT COUNT(*) AS n FROM econ_prices').get().n, priceBefore, 'econ_prices 不受注入影响');
        assertEq(zdb.prepare('SELECT COUNT(*) AS n FROM econ_price_books').get().n, bookBefore, 'econ_price_books 不受注入影响');
      });

      await t('S88-3 老 v1.0 包仍可导入；放大模板按工艺隔离且不再覆盖全局设置', () => {
        // 老包：仅字段字典，无 economics/scaleup_template —— 向后兼容不崩
        const oldPack = {
          manifest: { pack_id: 's88old_' + stamp88, pack_name: 'S88老包', industry: 'x', version: '1.0', created_by: 't', schema_version: 1, process_code: 's88oldpc_' + stamp88 },
          payload: { field_dictionary: [{ field_code: 's88old_f_' + stamp88, field_name: '老字段', unit: null, field_category: null, standard_field_type: null, sensitivity_level: 'medium', safe_range_min: null, safe_range_max: null, description: null }] }
        };
        const r1 = packSvc88.importPack(zdb, oldPack, { strategy: 'skip', packId: 's88old_' + stamp88 });
        assert(r1.ok, '老包应可导入：' + (r1.error || ''));
        assert(r1.sections.econ_items === undefined, '老包无经济段');
        // I1：两个工艺模板必须各自持久化，后导入不得覆盖先导入模板或全局旧键。
        const pcTpl1 = 's88tplpc1_' + stamp88;
        const pcTpl2 = 's88tplpc2_' + stamp88;
        const legacyBefore = zdb.prepare("SELECT setting_value FROM app_settings WHERE setting_key='pack_scaleup_template'").get();
        const tplPack = {
          manifest: { pack_id: 's88tpl_' + stamp88, pack_name: 'S88模板', industry: 'x', version: '1.1', created_by: 't', schema_version: 1, process_code: pcTpl1 },
          payload: { scaleup_template: { levels: [{ level: 'lab', scale_basis_json: '{"volume_m3":1}' }], suggested_fields: ['f1'] } }
        };
        const r2 = packSvc88.importPack(zdb, tplPack, { strategy: 'skip', packId: 's88tpl_' + stamp88 });
        assert(r2.ok, '模板包应可导入：' + (r2.error || ''));
        assertEq((r2.sections.scaleup_template || {}).inserted, 1, 'scaleup_template 应写入');
        const tplPack2 = {
          manifest: { pack_id: 's88tpl2_' + stamp88, pack_name: 'S88模板二', industry: 'x', version: '1.1', created_by: 't', schema_version: 1, process_code: pcTpl2 },
          payload: { scaleup_template: { levels: [{ level: 'prod', scale_basis_json: '{"volume_m3":99}' }], suggested_fields: ['f2'] } }
        };
        const r3 = packSvc88.importPack(zdb, tplPack2, { strategy: 'skip', packId: 's88tpl2_' + stamp88 });
        assert(r3.ok, '第二个模板包应可导入：' + (r3.error || ''));
        const rows = zdb.prepare('SELECT process_code, pack_id, template_json FROM process_pack_scaleup_templates WHERE process_code IN (?,?) ORDER BY process_code').all(pcTpl1, pcTpl2);
        assertEq(rows.length, 2, '两个工艺应各有一条隔离模板');
        assert(rows[0].template_json.indexOf('volume_m3') !== -1 && rows[1].template_json.indexOf('volume_m3') !== -1, '模板内容应持久化');
        const out1 = packSvc88.exportPack(zdb, { pack_id: 's88tpl_' + stamp88 }, { processCode: pcTpl1 });
        const out2 = packSvc88.exportPack(zdb, { pack_id: 's88tpl2_' + stamp88 }, { processCode: pcTpl2 });
        assert((out1.payload.scaleup_template.levels || [])[0].level === 'lab', '导出工艺一只能拿到自身模板');
        assert((out2.payload.scaleup_template.levels || [])[0].level === 'prod', '导出工艺二只能拿到自身模板');
        const legacyAfter = zdb.prepare("SELECT setting_value FROM app_settings WHERE setting_key='pack_scaleup_template'").get();
        assertEq(legacyAfter ? legacyAfter.setting_value : null, legacyBefore ? legacyBefore.setting_value : null, '新导入不得覆盖旧全局模板键');
      });
    }
  }

  // ══ S87 V4.0 D1 沙盘培训（沙箱门禁 / 会话 / 动作 / 评分） ═══════════════
  section('S87 V4.0 D1 沙盘培训（沙箱门禁 / 会话 / 动作 / 评分）');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let trainingSvc87 = null;
    let trainingGuard87 = null;
    try { ({ trainingService: trainingSvc87 } = require(path.join(R, 'dist/services/training-service'))); } catch (e) { /* skip */ }
    try { ({ trainingSandboxGuardForTest: trainingGuard87 } = require(path.join(R, 'dist/main/ipc/training'))); } catch (e) { /* skip */ }
    if (!zdb || !trainingSvc87 || !trainingGuard87 || !taskRepo) {
      for (let _i = 0; _i < 4; _i++) skip('S87 依赖缺失');
    } else {
      const stamp87 = Date.now();
      const fc87 = 's87_temp_' + stamp87;
      const tk87 = taskRepo.createTask({ task_name: 'S87沙盘培训任务', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S87', target_summary: 'training' });
      const da87 = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk87.id, 'S87A', 'S87装置区', 0);
      const sg87 = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk87.id, da87.lastInsertRowid, 'S87S', 'S87工段', 0);
      const un87 = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk87.id, sg87.lastInsertRowid, 'S87U', 'S87单元', 'unit', 0);
      zdb.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit, safe_range_min, safe_range_max) VALUES (?,?,?,?,?,?)')
        .run(fc87, 'S87温度', 'temperature', 'C', 50, 120);
      zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, unit) VALUES (?,?,?,?,?,?,?)')
        .run(tk87.id, sg87.lastInsertRowid, un87.lastInsertRowid, fc87, 'S87温度', 80, 'C');

      await t('S87-1 training_sessions 表存在（v6 迁移）', () => {
        const row = zdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='training_sessions'").get();
        assertNotNull(row, 'training_sessions 表应存在');
      });

      let session87 = null;
      await t('S87-2 startSession：生成沙盘会话和可调工况', () => {
        session87 = trainingSvc87.startSession({ taskId: tk87.id, trainee: 'operator-a' });
        assert(session87.sessionId > 0, '应返回 sessionId');
        assertEq(session87.scenario.task_id, tk87.id, 'scenario 应绑定任务');
        assert(session87.scenario.adjustable_fields.some(f => f.fieldCode === fc87), '应包含可调整字段');
      });

      await t('S87-3 applyAction→finishSession：记录动作并生成评分报告', async () => {
        const action = await trainingSvc87.applyAction(session87.sessionId, { [fc87]: 90 });
        assertEq(action.action.overrides[fc87], 90, '动作应记录 override');
        assert(Array.isArray(action.action.result.ruleConsequences), '动作必须持久化真实规则后果，供设备/工艺后果复盘');
        const done = trainingSvc87.finishSession(session87.sessionId);
        assert(done.score.total >= 0 && done.score.total <= 100, '总分应在 0-100');
        assertEq(done.report.action_count, 1, '报告应记录动作数');
        const row = zdb.prepare('SELECT actions_json, score_json, report_json FROM training_sessions WHERE id=?').get(session87.sessionId);
        assert(JSON.parse(row.actions_json).length === 1, 'actions_json 应落库');
        assertNotNull(JSON.parse(row.score_json), 'score_json 应落库');
        assertNotNull(JSON.parse(row.report_json), 'report_json 应落库');
      });

      await t('S87-4 非沙箱 training:* 门禁返回 SANDBOX_ONLY', () => {
        const g = trainingGuard87();
        assert(g && g.ok === false, '当前测试环境非沙箱，应拒绝');
        assertEq(g.errorCode, 'SANDBOX_ONLY', '错误码应为 SANDBOX_ONLY');
      });
    }
  }

}

module.exports = { run };

