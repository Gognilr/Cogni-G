'use strict';

/**
 * V6.3 Q1：数据工厂机理层测试域（SDF1）。
 */
async function runDataFactoryMechanism({
  R, testDir, path, fs, dbMod, graphRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SDF1 数据工厂·机理层（V6.0 DF1：确定性/守恒闭合/任意组态/AST白盒/黑盒导入）');
  {
    let dfGen = null;
    try { dfGen = require(path.join(R, 'dist/tools/data-factory/generate')); } catch (e) { /* 未编译则下方 skip */ }
    const SCEN_DIR = path.join(R, 'src/tools/data-factory/scenarios');
    const needlePath = path.join(SCEN_DIR, 'needle-coke.json');
    const minimalPath = path.join(SCEN_DIR, 'minimal-3node.json');

    if (!dfGen || !fs.existsSync(needlePath)) { skip('数据工厂未编译或场景缺失（dist/tools/data-factory）'); }
    else {
      const dfOutA = path.join(testDir, 'df_a');
      const dfOutB = path.join(testDir, 'df_b');
      let needleA = null;

      await t('SDF1-1 needle-coke 一键生成全套输出（manifest/ledger/dcs/handover×10/lab/price）', () => {
        needleA = dfGen.generate({ scenarioPath: needlePath, outDir: dfOutA });
        const root = needleA.outPath;
        assert(fs.existsSync(path.join(root, 'manifest.json')), '缺 manifest.json');
        assert(fs.existsSync(path.join(root, 'truth/ledger.json')), '缺 truth/ledger.json');
        assert(fs.existsSync(path.join(root, 'dcs/DCS历史数据.csv')), '缺 DCS CSV');
        for (let i = 1; i <= 10; i++) {
          const found = fs.readdirSync(path.join(root, 'handover')).some(f => f.startsWith(String(i).padStart(2, '0') + '_'));
          assert(found, `缺交接模板 ${i}`);
        }
        assert(fs.existsSync(path.join(root, 'price/10_价格表.xlsx')), '缺价格表');
        assertGt(needleA.pipeline.cycles.length, 0, '应产生生产周期');
      });

      await t('SDF1-2 确定性铁律：同 seed 重跑两次 manifest 逐字节一致', () => {
        dfGen.generate({ scenarioPath: needlePath, outDir: dfOutB });
        const a = fs.readFileSync(path.join(dfOutA, 'needle-coke/manifest.json'));
        const b = fs.readFileSync(path.join(dfOutB, 'needle-coke/manifest.json'));
        assert(a.equals(b), 'manifest.json 两次生成不一致（违反确定性）');
        const la = fs.readFileSync(path.join(dfOutA, 'needle-coke/truth/ledger.json'));
        const lb = fs.readFileSync(path.join(dfOutB, 'needle-coke/truth/ledger.json'));
        assert(la.equals(lb), 'ledger.json 两次生成不一致');
      });

      await t('SDF1-3 守恒层闭合：单周期残差 < 1e-9（噪声前）+ 全局进出料相等', () => {
        const mb = needleA.ledger.mass_balance;
        assert(mb.max_abs_cycle_residual < 1e-9, `单周期最大残差 ${mb.max_abs_cycle_residual} 应 < 1e-9`);
        assert(Math.abs(mb.total_feed_t - mb.total_output_t) < 1e-6, '全局进料应等于产出');
        // 每周期收率之和≈1（守恒层）
        for (const c of needleA.ledger.cycles) {
          const ySum = c.streams.reduce((s, st) => s + st.yield_fraction, 0);
          assert(Math.abs(ySum - 1) < 1e-6, `周期 ${c.cycle_id} 收率和 ${ySum} 应≈1`);
        }
      });

      await t('SDF1-4 极简三节点场景（源→转化→汇，5 字段）也全套跑通——证明未写死拓扑', () => {
        const min = dfGen.generate({ scenarioPath: minimalPath, outDir: path.join(testDir, 'df_min') });
        assertGt(min.ledger.cycle_count, 0, '极简场景应产周期');
        assert(min.ledger.mass_balance.max_abs_cycle_residual < 1e-9, '极简场景守恒应闭合');
        // 拓扑确由极简场景驱动（字段/流股与针状焦完全不同）
        const prodStream = min.ledger.cycles[0].streams.find(s => s.is_product);
        assertNotNull(prodStream, '极简场景应有产品流');
        assert('mn_prod_purity' in prodStream.qualities, '极简场景质量字段应为 mn_prod_purity（非针状焦字段）');
        assert(min.topology.fields.has('mn_feed_conc'), '极简拓扑应含内联字段 mn_feed_conc');
      });

      await t('SDF1-5 AST 白名单复用：工厂源码无 eval/new Function/自写 parser', () => {
        const dir = path.join(R, 'src/tools/data-factory');
        const files = [];
        const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.ts')) files.push(p); } };
        walk(dir);
        for (const f of files) {
          const src = fs.readFileSync(f, 'utf8');
          assert(!/\beval\s*\(/.test(src), `${path.basename(f)} 含 eval(`);
          assert(!/new\s+Function\s*\(/.test(src), `${path.basename(f)} 含 new Function`);
        }
        // 求值必须复用 expression-ast 受限求值器
        const pipe = fs.readFileSync(path.join(dir, 'pipeline.ts'), 'utf8');
        assert(/from '\.\.\/\.\.\/services\/expression-ast'/.test(pipe), 'pipeline 必须 import 复用 expression-ast');
        assert(/evaluateExprNumeric/.test(pipe), 'pipeline 必须用 evaluateExprNumeric 求值机理式');
      });

      await t('SDF1-6 TruthLedger 血缘对应树完整：采购批→掺混批→进料批→周期→产品批', () => {
        const lg = needleA.ledger;
        assertGt(lg.lineage.lots.length, 0, '应有采购批');
        assertGt(lg.lineage.blends.length, 0, '应有掺混批');
        assertEq(lg.lineage.feeds.length, lg.cycle_count, '进料批数应等于周期数');
        const blendIds = new Set(lg.lineage.blends.map(b => b.blend_id));
        const lotIds = new Set(lg.lineage.lots.map(l => l.lot_id));
        for (const b of lg.lineage.blends) for (const lid of b.component_lot_ids) assert(lotIds.has(lid), `掺混组分 ${lid} 应可溯到采购批`);
        for (const f of lg.lineage.feeds) assert(blendIds.has(f.blend_id), `进料批 ${f.feed_id} 应可溯到掺混批`);
        // 产品批号存在且质量真值有限
        const prod = lg.cycles[0].streams.find(s => s.is_product);
        assertNotNull(prod.product_batch_id, '产品流应有批号');
        for (const k of Object.keys(prod.qualities)) assert(Number.isFinite(prod.qualities[k]), `质量真值 ${k} 应有限`);
      });

      await t('SDF1-7 黑盒正门喂入：生成的 DCS CSV 从历史导入网关导入，映射覆盖率 100%', async () => {
        let histSvcDf = null;
        try { ({ historianImportService: histSvcDf } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* skip below */ }
        if (!histSvcDf || !graphRepo) { skip('historian-import-service 缺失，跳过黑盒导入'); return; }
        const ddb = dbMod.getDatabase();
        const tagMap = {
          'TIC-1101': 'h101_outlet_temp', 'TIC-2201': 'calcination_temp',
          'PIC-1301': 'dc101_top_pressure', 'TIC-1401': 'c101_top_temp',
        };
        for (const [tag, fc] of Object.entries(tagMap)) {
          const exists = ddb.prepare('SELECT 1 FROM field_dictionary WHERE field_code=?').get(fc);
          if (!exists) graphRepo.upsertField({ field_code: fc, field_name: fc, unit: '', field_category: 'process' });
          histSvcDf.upsertMapping({ tag_name: tag, field_code: fc });
        }
        const csvPath = path.join(dfOutA, 'needle-coke/dcs/DCS历史数据.csv');
        const rep = await histSvcDf.importFile({ filePath: csvPath, layout: 'wide', operatorName: '数据工厂黑盒' });
        assertEq(rep.unmappedTags.length, 0, `全部位号应已映射（未映射：${JSON.stringify(rep.unmappedTags)}）`);
        assertEq(rep.badRows, 0, '不应有坏行');
        assertGt(rep.insertedSamples, 1000, '应入库大量样本点');
        assert(Math.abs(rep.qualityBreakdown.mappingCoverage - 1) < 1e-9, `映射覆盖率应为 100%，实际 ${rep.qualityBreakdown.mappingCoverage}`);
      });

      await t('SDF1-8 缺陷规格校验：合法 defects 通过、非法 defects 被拒（DF2 已放开空数组护栏）', () => {
        const { scenario } = dfGen.loadScenario(minimalPath);
        // 合法：一条完整的 flatline 规格应通过 validateScenario（不再因 defects 非空而阻断）
        const legal = { ...scenario, defects: [{ type: 'flatline', target: { tag: 'TIC-0101' }, window: { from_day: 0, to_day: 1 } }] };
        let legalOk = true;
        try { dfGen.validateScenario(legal); } catch (e) { legalOk = false; }
        assert(legalOk, '合法 defects 规格不应被阻断');
        // 非法①：未知 type
        let threwUnknown = false;
        try { dfGen.validateScenario({ ...scenario, defects: [{ type: 'no_such_defect' }] }); } catch (e) { threwUnknown = /未知缺陷类型/.test(e.message); }
        assert(threwUnknown, '未知缺陷类型应被拒');
        // 非法②：flatline 缺 target.tag
        let threwMissing = false;
        try { dfGen.validateScenario({ ...scenario, defects: [{ type: 'flatline' }] }); } catch (e) { threwMissing = /需 target\.tag/.test(e.message); }
        assert(threwMissing, 'flatline 缺 target.tag 应被拒');
      });
    }
  }

  // ══ SDF2 数据工厂·缺陷注入层（V6.0 DF2）═════════════════════════════════════
}

module.exports = { run: runDataFactoryMechanism };
