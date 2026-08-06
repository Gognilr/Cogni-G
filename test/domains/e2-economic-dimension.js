'use strict';

/** V6.3 Q1：V6.0 E2 经济量纲门与删归零领域。 */
async function run({
  R, testDir, path, fs, dbMod, taskRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SE2 · V6.0 E2 经济量纲门 + 删归零（t×元/t 放行 · 跨量纲阻断 · ECON_CALC_BLOCKED）');
  {
    let econE2 = null, iqsE2 = null;
    try { ({ economicCalcService: econE2 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (_) {}
    try { iqsE2 = require(path.join(R, 'dist/services/industrial-quantity-service')); } catch (_) {}

    const se2Path = path.join(testDir, 'se2_econ_dimension_fixture.db');
    try { fs.rmSync(se2Path, { force: true }); } catch (_) {}
    let se2db = null;
    if (econE2 && iqsE2 && taskRepo) {
      // economicCalcService 内部走 getDatabase()，必须把全局库切到本段夹具库
      try { se2db = dbMod.initDatabase(se2Path); }
      catch (e) { console.log(`${C.yellow}⚠ SE2 建库失败: ${e.message}${C.reset}`); }
    }

    if (!se2db) { skip('SE2 依赖缺失（dist 未编译 / 建库失败）'); }
    else {
      const svcE2 = iqsE2.industrialQuantityService;
      svcE2.clearCache();

      // ── 字段字典（直写以控制 standard_field_type）──────────────────────────
      const mkF2 = (code, name, unit, type) => {
        se2db.prepare(
          `INSERT OR REPLACE INTO field_dictionary (field_code, field_name, unit, data_type, standard_field_type)
           VALUES (?, ?, ?, 'number', ?)`
        ).run(code, name, unit, type);
      };
      mkF2('se2_raw_qty',  'SE2原料量',   't',   null);              // 量纲由单位族推断（mass→M1）
      mkF2('se2_prod_qty', 'SE2产量',     't',   null);
      mkF2('se2_np_qty',   'SE2无价物料量', 't',  null);
      mkF2('se2_temp',     'SE2出口温度', '℃',  'temperature');      // TC-SEM-001：℃ × 元/kWh
      mkF2('se2_vol',      'SE2溶剂体积', 'm³',  'solvent_volume');   // 体积 × 元/t（跨量纲）
      svcE2.clearCache();

      // ── 账套 / 条目 / 价格 / 绑定 ──────────────────────────────────────────
      const insItem2 = se2db.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?,?,?,?)');
      insItem2.run('se2_raw', 'raw', 'SE2原料', 't');
      insItem2.run('se2_prod', 'product', 'SE2产品', 't');
      insItem2.run('se2_elec', 'energy', 'SE2电力', 'kWh');
      insItem2.run('se2_solvent', 'raw', 'SE2溶剂', 't');
      insItem2.run('se2_noprice', 'raw', 'SE2未配价物料', 't');
      const bookE2 = se2db.prepare("INSERT INTO econ_price_books (name, currency, is_active) VALUES ('SE2账套','CNY',1)").run().lastInsertRowid;
      const insPrice2 = se2db.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?,?,?,?)');
      insPrice2.run(bookE2, 'se2_raw', 3000, 't');
      insPrice2.run(bookE2, 'se2_prod', 8000, 't');
      insPrice2.run(bookE2, 'se2_elec', 0.6, 'kWh');
      insPrice2.run(bookE2, 'se2_solvent', 500, 't');
      // se2_noprice 故意不配价 → 历史「按 0 计」路径
      const insLink2 = se2db.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?,?,?)');
      insLink2.run('se2_raw_qty', 'se2_raw', 'consume');
      insLink2.run('se2_prod_qty', 'se2_prod', 'output');

      const mkTask2 = (name) => taskRepo.createTask({
        task_name: name, task_type: 'current_optimization', task_source: 'manual',
        confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'E2 量纲门',
      }).id;
      const putVal2 = (tid, code, label, v) => se2db.prepare(
        'INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)'
      ).run(tid, code, label, v);

      const tidOk = mkTask2('SE2合法核算');
      putVal2(tidOk, 'se2_raw_qty', 'SE2原料量', 2);
      putVal2(tidOk, 'se2_prod_qty', 'SE2产量', 1.5);

      await t('SE2-1 合法组合放行：t × 元/t → CUR1，数值与量纲都对（mass 族已可解析）', () => {
        assertEq(svcE2.dimensionOfUnit('t', se2db), 'M1', 't 应解析为质量量纲 M1');
        assertEq(svcE2.dimensionOfUnit('kg', se2db), 'M1', 'kg 应与 t 同量纲');
        assertEq(svcE2.dimensionOfUnit('m3', se2db), 'L3', 'm³ 应解析为体积量纲 L3');
        assertEq(svcE2.dimensionOfUnit('%', se2db), 'DIMLESS', 'v73 ratio 单位应解析为 DIMLESS');
        const res = econE2.calcForTask(tidOk, Number(bookE2));
        assertEq(res.raw_cost, 6000, '2t × 3000 元/t = 6000');
        assertEq(res.product_revenue, 12000, '1.5t × 8000 元/t = 12000');
        assertEq(res.gross_margin, 6000, '毛利 = 12000 − 6000');
        assertEq(res.status, 'complete', '合法组合不得被量纲门误伤');
        assertEq(res.calc_state, 'complete', 'calc_state 应与 status 同为 complete');
        assertEq((res.blocked_lines || []).length, 0, '合法组合不得产生阻断行');
        for (const l of res.raw_lines.concat(res.product_lines)) {
          assert(!l.blocked, `合法行不得带 blocked 标记：${l.field_code}`);
        }
      });

      await t('SE2-2 跨量纲组合阻断：体积(m³) × 元/t 不成立 → ECON_CALC_BLOCKED 且原因是人话', () => {
        insLink2.run('se2_vol', 'se2_solvent', 'consume');
        const tid = mkTask2('SE2跨量纲');
        putVal2(tid, 'se2_vol', 'SE2溶剂体积', 10);
        const res = econE2.calcForTask(tid, Number(bookE2));
        assertEq(res.calc_state, 'ECON_CALC_BLOCKED', '跨量纲组合必须落显式阻断态');
        const b = (res.blocked_lines || []).find(x => x.field_code === 'se2_vol');
        assertNotNull(b, '应有 se2_vol 的阻断行');
        assertEq(b.status, 'ECON_CALC_BLOCKED', '阻断行 status 恒为 ECON_CALC_BLOCKED');
        assertEq(b.reason_code, 'DIMENSION_MISMATCH', `量纲门应判 DIMENSION_MISMATCH，实为 ${b.reason_code}`);
        assertEq(b.qty_dim, 'L3', '数量量纲应为体积 L3');
        assertEq(b.price_dim, 'M1', '单价分母量纲应为质量 M1');
        assert(b.product_dim && b.product_dim !== 'CUR1', `乘积量纲不应为货币，实为 ${b.product_dim}`);
        // 人话中文：原因/建议非空、含中文、不把量纲编码糊到用户脸上
        assert(/[一-龥]/.test(b.reason) && b.reason.length > 8, '阻断原因必须是中文人话');
        assert(/[一-龥]/.test(b.suggested_action) && b.suggested_action.length > 8, '必须给出中文修复建议');
        assert(b.reason.indexOf('CUR1') < 0 && b.reason.indexOf('L3') < 0, '人话原因不得暴露量纲编码');
        assertEq(b.field_label, 'SE2溶剂体积', '阻断行必须显中文字段名（规则 #14①）');
        const line = res.raw_lines.find(l => l.field_code === 'se2_vol');
        assertNotNull(line, '被阻断行仍在分项中（契约冻结），但必须带 blocked 标记');
        assertEq(line.blocked, true, '被阻断行必须带 blocked=true，禁止把 0 当真实金额');
        assertEq(line.cost, 0, '被阻断行不得贡献金额');
      });

      await t('SE2-3 TC-SEM-001：温度(℃) × 元/kWh 阻断，不得按 0 元继续', () => {
        insLink2.run('se2_temp', 'se2_elec', 'consume');
        const tid = mkTask2('SE2温度计价');
        putVal2(tid, 'se2_temp', 'SE2出口温度', 430);
        const res = econE2.calcForTask(tid, Number(bookE2));
        assertEq(res.calc_state, 'ECON_CALC_BLOCKED', '温度直接计价必须阻断');
        const b = (res.blocked_lines || []).find(x => x.field_code === 'se2_temp');
        assertNotNull(b, '应有温度字段的阻断行');
        assertEq(b.reason_code, 'NON_QUANTITY_FIELD', '温度指标不是数量字段');
        assert(b.reason.indexOf('温度指标') >= 0, `原因应点明它是温度指标，实为 ${b.reason}`);
        assert(/[一-龥]/.test(b.suggested_action), '必须给出中文修复建议');
        const line = res.energy_lines.find(l => l.field_code === 'se2_temp');
        assertNotNull(line, '温度行仍在分项中但必须标 blocked');
        assertEq(line.blocked, true, '温度行必须带 blocked 标记');
        assertEq(line.cost, 0, '温度行金额不成立');
      });

      await t('SE2-4 原「缺价按 0 计」路径 → 现产出 ECON_CALC_BLOCKED + 缺失字段/修复建议清单', () => {
        insLink2.run('se2_np_qty', 'se2_noprice', 'consume');
        const tid = mkTask2('SE2缺价');
        putVal2(tid, 'se2_raw_qty', 'SE2原料量', 2);
        putVal2(tid, 'se2_np_qty', 'SE2无价物料量', 3);
        const res = econE2.calcForTask(tid, Number(bookE2));
        assertEq(res.calc_state, 'ECON_CALC_BLOCKED', '缺价不再静默按 0，必须显式阻断');
        const b = (res.blocked_lines || []).find(x => x.field_code === 'se2_np_qty');
        assertNotNull(b, '缺价行必须出现在阻断清单里');
        assertEq(b.reason_code, 'MISSING_PRICE', `缺价应判 MISSING_PRICE，实为 ${b.reason_code}`);
        assert(b.reason.indexOf('SE2未配价物料') >= 0, '原因须点名是哪个条目缺价');
        assert(b.suggested_action.indexOf('价格') >= 0, '修复建议须指向补价格');
        assertEq(b.qty, 3, '阻断行须带上算不出来的那个数量');
        assertEq(res.raw_cost, 6000, '其余合法行不受影响（缺价行贡献 0 而非臆造）');
        const line = res.raw_lines.find(l => l.field_code === 'se2_np_qty');
        assertEq(line.blocked, true, '缺价行必须带 blocked 标记');
        assertEq(line.blocked_reason_code, 'MISSING_PRICE', '行上应带阻断分类码');
      });

      await t('SE2-5 收紧不放宽：阻断只降级不升级，正式快照门未被放宽', () => {
        // ① 有阻断 ⇒ status 必为 draft_incomplete（绝不可能是 complete）
        const tidBad = mkTask2('SE2收紧证明');
        putVal2(tidBad, 'se2_vol', 'SE2溶剂体积', 10);
        const bad = econE2.calcForTask(tidBad, Number(bookE2));
        assertEq(bad.calc_state, 'ECON_CALC_BLOCKED', '前置：该任务应被阻断');
        assertEq(bad.status, 'draft_incomplete', '阻断结果的 status 必须是 draft_incomplete');
        assert(bad.missing_inputs.length > 0, '阻断必须同步登记 missing_inputs（status 由此降级）');
        // ② 正式快照门仍然拦截（阻断态不得签封）
        let snapErr = null;
        try { econE2.snapshot(tidBad, Number(bookE2)); } catch (e) { snapErr = e; }
        assertNotNull(snapErr, '阻断态不得生成正式毛利快照');
        // ③ 原来能出正式结果的用例，不因 E2 变成阻断（complete 不减不增）
        const ok = econE2.calcForTask(tidOk, Number(bookE2));
        assertEq(ok.status, 'complete', 'E2 不得把原本 complete 的核算打成草稿');
        const snap = econE2.snapshot(tidOk, Number(bookE2));
        assertNotNull(snap && snap.sha256, '合法核算仍可签封正式快照');
        // ④ What-if 与正式路径同一把尺：覆盖温度字段同样阻断，且 status 语义不变
        const wi = econE2.calcWithOverrides(tidOk, { se2_temp: 430 }, Number(bookE2));
        assertEq(wi.calc_state, 'ECON_CALC_BLOCKED', 'What-if 不得比正式路径宽松');
        assertEq(wi.status, 'draft_incomplete', 'What-if 的 status 语义保持二态不变');
      });

      await t('SE2-6 clearCache 钩子在位：字段字典写路径失效量纲缓存', () => {
        const gsrc = fs.readFileSync(path.join(R, 'src/main/ipc/graph.ts'), 'utf8');
        assert(/industrialQuantityService/.test(gsrc), 'graph.ts 必须引入 E1 量纲服务');
        const upsertSeg = gsrc.slice(gsrc.indexOf("ipcMain.handle('dict:upsertField'"), gsrc.indexOf("ipcMain.handle('dict:getField'"));
        assert(upsertSeg.length > 0 && /industrialQuantityService\.clearCache\(\)/.test(upsertSeg),
          'dict:upsertField 写成功后必须调用 industrialQuantityService.clearCache()');
        const delSeg = gsrc.slice(gsrc.indexOf("ipcMain.handle('dict:deleteField'"));
        assert(/industrialQuantityService\.clearCache\(\)/.test(delSeg.slice(0, 800)),
          'dict:deleteField 同样须失效量纲缓存');
        // 运行期：改单位后 clearCache 必须让新量纲生效（否则量纲门读到陈旧缓存）
        se2db.prepare("UPDATE field_dictionary SET unit='m³', standard_field_type='solvent_volume' WHERE field_code='se2_raw_qty'").run();
        svcE2.clearCache();
        assertEq(svcE2.dimensionOfField('se2_raw_qty', se2db), 'L3', 'clearCache 后应读到改后的量纲');
        se2db.prepare("UPDATE field_dictionary SET unit='t', standard_field_type=NULL WHERE field_code='se2_raw_qty'").run();
        svcE2.clearCache();
        assertEq(svcE2.dimensionOfField('se2_raw_qty', se2db), null, '还原后应回到未登记标准类型');
      });

      await t('SE2-7 量纲门只消费 E1 内核（不另造量纲代数/单位族表）', () => {
        const esrc = fs.readFileSync(path.join(R, 'src/services/economic-calc-service.ts'), 'utf8');
        assert(/from '\.\/industrial-quantity'/.test(esrc), '必须复用 E1 纯函数区（mul/div/assertDim）');
        assert(/from '\.\/industrial-quantity-service'/.test(esrc), '必须复用 E1 服务层（dimensionOfField/dimensionOfUnit）');
        assert(/assertDim\(/.test(esrc) && /qMul\(/.test(esrc), '量纲门必须经 mul + assertDim 判定，而非字符串比对');
        assert(!/dimensionKey\s*\(/.test(esrc), '不得在经济服务内自造量纲指数代数');
        assert(!/CREATE TABLE/i.test(esrc), '不得为经济量纲另建平行表');
        // 规则 #15：经济能力只到边际/最小科目，绝不做企业成本会计
        assert(!/(摊销|折旧|库存计价|财务对账|多币种账务)/.test(esrc), '不得引入企业成本会计概念（规则 #15）');
      });

      try { se2db.close(); } catch (_) {}
    }
  }

}

module.exports = { run };

