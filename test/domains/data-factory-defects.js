'use strict';

/**
 * V6.3 Q1：数据工厂缺陷注入与真值账测试域（SDF2）。
 */
async function runDataFactoryDefects({
  R, testDir, path, fs, graphRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SDF2 数据工厂·缺陷注入层（V6.0 DF2：八类病理注入 + 真值账 + 确定性）');
  {
    let dfGen2 = null;
    try { dfGen2 = require(path.join(R, 'dist/tools/data-factory/generate')); } catch (e) { /* 未编译则 skip */ }
    const scenPath = path.join(R, 'src/tools/data-factory/scenarios/defects-showcase.json');

    if (!dfGen2 || !fs.existsSync(scenPath)) { skip('数据工厂未编译或 defects-showcase 场景缺失'); }
    else {
      const EPOCH = Date.UTC(2025, 0, 1, 0, 0, 0);
      const DAY = 86400000, MIN = 60000;
      const outA = path.join(testDir, 'df2_a');
      const outB = path.join(testDir, 'df2_b');
      const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
      let gen = null;
      const seriesByTag = (pl, tag) => pl.dcs.find((s) => s.tag === tag);

      await t('SDF2-1 showcase 场景生成成功（含 9 条 defects，全套输出齐全）', () => {
        gen = dfGen2.generate({ scenarioPath: scenPath, outDir: outA });
        assert(fs.existsSync(path.join(gen.outPath, 'manifest.json')), '缺 manifest.json');
        assert(fs.existsSync(path.join(gen.outPath, 'truth/ledger.json')), '缺 ledger.json');
        assertGt(gen.pipeline.cycles.length, 0, '应产生生产周期');
        // 守恒不被病理破坏（缺陷注入在质量层之外）
        assert(gen.ledger.mass_balance.max_abs_cycle_residual < 1e-9, '注入后守恒层仍应闭合');
      });

      await t('SDF2-2 flatline 卡死：窗内方差≈0（传感器卡死签名存在）', () => {
        const pts = seriesByTag(gen.pipeline, 'TIC-0111').points.filter((p) => p.ts >= EPOCH + 1 * DAY && p.ts < EPOCH + 2 * DAY);
        assertGt(pts.length, 10, 'flatline 窗内应有足量点');
        const vals = pts.map((p) => p.value);
        const m = mean(vals);
        const variance = mean(vals.map((v) => (v - m) ** 2));
        assert(variance < 1e-9, `flatline 窗内方差 ${variance} 应≈0`);
      });

      await t('SDF2-3 drift 漂移：窗内后半段均值显著高于前半段（单调偏移签名存在）', () => {
        const pts = seriesByTag(gen.pipeline, 'TIC-0112').points.filter((p) => p.ts >= EPOCH + 2 * DAY && p.ts < EPOCH + 4 * DAY);
        assertGt(pts.length, 10, 'drift 窗内应有足量点');
        const half = pts.length >> 1;
        const delta = mean(pts.slice(half).map((p) => p.value)) - mean(pts.slice(0, half).map((p) => p.value));
        assertGt(delta, 5, `drift 后半-前半均值差 ${delta} 应显著为正（单调漂移）`);
      });

      await t('SDF2-4 manual_integerization 整数化：目标位号整列全为整数', () => {
        const pts = seriesByTag(gen.pipeline, 'TIC-0113').points;
        assertGt(pts.length, 10, '整数化位号应有点');
        assert(pts.every((p) => Number.isInteger(p.value)), '整数化位号应全为整数');
      });

      await t('SDF2-5 clock_skew 时钟偏差：目标位号 ts 相对同轴位号整体平移 7min', () => {
        const skewed = seriesByTag(gen.pipeline, 'PIC-0121');
        const master = seriesByTag(gen.pipeline, 'TIC-0101');
        assertEq(skewed.points[0].ts - master.points[0].ts, 7 * MIN, '时钟偏差应为 +7min');
      });

      await t('SDF2-6 export_gap 导出断段：窗内时间戳缺失（0 点）', () => {
        const inWin = seriesByTag(gen.pipeline, 'PIC-0122').points.filter((p) => p.ts >= EPOCH + 2 * DAY && p.ts < EPOCH + 3 * DAY);
        assertEq(inWin.length, 0, '断段窗内应无数据点');
        // 断段外仍有点（未误删整条序列）
        assertGt(seriesByTag(gen.pipeline, 'PIC-0122').points.length, 10, '断段外应保留数据');
      });

      await t('SDF2-7 material_step 原料切换突变：台阶后 assay 均值突跳（供应商切换签名）', () => {
        const lots = gen.pipeline.lots;
        const pre = lots.slice(0, 3).map((l) => l.assay.mn_feed_conc);
        const post = lots.slice(3).map((l) => l.assay.mn_feed_conc);
        assertGt(post.length, 0, '应有台阶后批次');
        assertGt(mean(post) - mean(pre), 8, `台阶后-前均值差 ${mean(post) - mean(pre)} 应显著（delta=15）`);
      });

      await t('SDF2-8 atypical_regime 非典型工况：CYC-0003 设定点越界（OOD 签名）', () => {
        const c3 = gen.ledger.cycles.find((c) => c.cycle_id === 'CYC-0003');
        assertNotNull(c3, '应有 CYC-0003');
        assertEq(c3.setpoints.mn_reactor_temp, 560, 'OOD 设定点应为 560');
        assert(c3.setpoints.mn_reactor_temp > 510, '设定点应远超正常工况上限 510（越界）');
      });

      await t('SDF2-9 batch_break 批号断链：进料批指向不存在的掺混批（血缘孤儿）', () => {
        const fd5 = gen.pipeline.feeds.find((f) => f.feed_id === 'FD-0005');
        assertNotNull(fd5, '应有 FD-0005');
        const blendIds = new Set(gen.pipeline.blends.map((b) => b.blend_id));
        assert(!blendIds.has(fd5.blend_id), `孤儿进料批 blend_id ${fd5.blend_id} 不应可溯到任何掺混批`);
      });

      await t('SDF2-10 lab_lag_jitter 化验时滞抖动：per-batch 时滞覆盖存在且互异', () => {
        const ov = gen.pipeline.lab_lag_overrides;
        assertNotNull(ov, '应有 lab_lag_overrides');
        const vals = Object.values(ov);
        assertGt(vals.length, 1, '应覆盖多个产品批');
        assertGt(new Set(vals).size, 1, '时滞应抖动（非全部相等）');
      });

      await t('SDF2-11 真值账：ledger.injected_defects 含全部 9 条注入记录、覆盖 8 类病理', () => {
        const rec = gen.ledger.injected_defects;
        assertEq(rec.length, 9, 'injected_defects 应有 9 条');
        for (const r of rec) {
          assert(typeof r.type === 'string', '每条应有 type');
          assert(typeof r.expected_signature === 'string' && r.expected_signature.length > 0, '每条应有 expected_signature（给 H1 的已知真值锚点）');
        }
        const types = new Set(rec.map((r) => r.type));
        for (const ty of ['flatline', 'drift', 'lab_lag_jitter', 'batch_break', 'clock_skew', 'export_gap', 'manual_integerization', 'material_step', 'atypical_regime']) {
          assert(types.has(ty), `injected_defects 应含病理类型 ${ty}`);
        }
      });

      await t('SDF2-12 确定性铁律：含 defects 场景同 seed 重跑两次 manifest+ledger 逐字节一致', () => {
        dfGen2.generate({ scenarioPath: scenPath, outDir: outB });
        const ma = fs.readFileSync(path.join(outA, 'defects-showcase/manifest.json'));
        const mb = fs.readFileSync(path.join(outB, 'defects-showcase/manifest.json'));
        assert(ma.equals(mb), 'manifest.json 两次生成不一致（病理注入破坏了确定性）');
        const la = fs.readFileSync(path.join(outA, 'defects-showcase/truth/ledger.json'));
        const lb = fs.readFileSync(path.join(outB, 'defects-showcase/truth/ledger.json'));
        assert(la.equals(lb), 'ledger.json 两次生成不一致');
      });

      await t('SDF2-13 validateScenario 拒非法 defect 规格（未知 type / 缺必需参数）', () => {
        const { scenario } = dfGen2.loadScenario(scenPath);
        const base = { ...scenario };
        const rej = (defects, re) => {
          let msg = '';
          try { dfGen2.validateScenario({ ...base, defects }); } catch (e) { msg = e.message; }
          assert(re.test(msg), `应因 ${re} 被拒，实际：${msg || '(未抛错)'}`);
        };
        rej([{ type: 'bogus' }], /未知缺陷类型/);
        rej([{ type: 'drift', target: { tag: 'TIC-0112' } }], /slope_per_hour/); // 缺斜率
        rej([{ type: 'atypical_regime', target: { cycle_index: 3 }, params: { value: 560 } }], /field_code/); // 缺字段
        rej([{ type: 'material_step', target: { field_code: 'x' }, params: { delta: 1 } }], /after_lot_index|window/); // 缺台阶起点
        // validateDefectSpec 直接可用
        let direct = false;
        try { dfGen2.validateDefectSpec({ type: 'export_gap', target: { tag: 'X' } }); } catch (e) { direct = /export_gap 需 window/.test(e.message); }
        assert(direct, 'export_gap 无 window 应被 validateDefectSpec 拒');
      });
    }
  }

  // ══ SDF3 数据工厂·版本化（V6.0 DF3）══════════════════════════════════════════
}

module.exports = { run: runDataFactoryDefects };

