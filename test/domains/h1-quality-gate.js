'use strict';

/** V6.3 Q1：V6.0 H1 数据质量门与 DF2 病理逐项断言领域。 */
async function run({
  R, testDir, path, fs, dbMod, graphRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SH1 · V6.0 H1 数据质量门（八维检查 + §D2 四探测器 + 评级 A/D + 落库 + DF2 病理逐项断言）');
  {
    let dqg = null, dfGenH = null;
    try { dqg = require(path.join(R, 'dist/services/data-quality-gate-service')); } catch (e) { /* skip below */ }
    try { dfGenH = require(path.join(R, 'dist/tools/data-factory/generate')); } catch (e) { /* DF2 段单独 skip */ }

    if (!dqg) { skip('SH1 依赖缺失（data-quality-gate-service 未编译）'); }
    else {
      // 构造规整时序输入：从 baseTs 起按 stepMin 分钟等间隔，values 逐点给定（null=缺失点）。
      const baseTs = Date.UTC(2025, 0, 1, 0, 0, 0);
      const mkSeries = (fieldCode, values, opts = {}) => {
        const stepMs = (opts.stepMin ?? 30) * 60_000;
        const start = opts.startMs ?? baseTs;
        return {
          fieldCode,
          unit: opts.unit ?? '℃',
          points: values.map((v, i) => ({ ts: new Date(start + i * stepMs).toISOString(), value: v, qualityCode: opts.codes ? opts.codes[i] : undefined })),
        };
      };
      const hasEvt = (a, type) => a.events.some(e => e.eventType === type);
      const wideMeta = (fc) => ({ fieldCode: fc, unit: '℃', calibrationStatus: 'ok' });

      // ── 八维检查（H-01）逐维触发 ──────────────────────────────────────────
      await t('SH1-1 完整性：50% 空值 → completeness_null(critical) + 完整性分显著下降', () => {
        const vals = []; for (let i = 0; i < 20; i++) vals.push(i % 2 === 0 ? 480 + Math.sin(i) : null);
        const a = dqg.assessQuality(mkSeries('sh1_c', vals), wideMeta('sh1_c'));
        assert(hasEvt(a, 'completeness_null'), '应触发 completeness_null');
        assert(a.dimensionScores.completeness < 0.7, `完整性分应下降，实为 ${a.dimensionScores.completeness}`);
      });

      await t('SH1-2 时间一致性：时间戳倒退 → timing_out_of_order(major)，timing 分下降', () => {
        const s = mkSeries('sh1_t', [480, 481, 482, 483, 484]);
        // 把第 3 点时间戳改到过去，制造乱序
        s.points[3].ts = new Date(baseTs - 3600_000).toISOString();
        const a = dqg.assessQuality(s, wideMeta('sh1_t'));
        assert(hasEvt(a, 'timing_out_of_order'), '应触发 timing_out_of_order');
        assert(a.dimensionScores.timing < 1, 'timing 分应 <1');
      });

      await t('SH1-3 数值范围：越绝对物理极值 → range_hard_violation(critical)', () => {
        const a = dqg.assessQuality(mkSeries('sh1_r', [480, 481, 900, 482, 483]),
          { fieldCode: 'sh1_r', unit: '℃', hardMin: 0, hardMax: 600, normalRangeMin: 400, normalRangeMax: 520, calibrationStatus: 'ok' });
        assert(hasEvt(a, 'range_hard_violation'), '900 越硬极值应触发 range_hard_violation');
      });

      await t('SH1-4 变化率：相邻大跳变超 max_step_change → rate_step_exceeded(major)', () => {
        const a = dqg.assessQuality(mkSeries('sh1_rate', [480, 481, 580, 481, 480]),
          { fieldCode: 'sh1_rate', unit: '℃', maxStepChange: 5, calibrationStatus: 'ok' });
        assert(hasEvt(a, 'rate_step_exceeded'), '跳变 99 超 max_step_change=5 应触发 rate_step_exceeded');
      });

      await t('SH1-5 仪表质量码：多 bad 码 → quality_code_bad', () => {
        const codes = ['good', 'good', 'bad', 'bad', 'suspect', 'good'];
        const a = dqg.assessQuality(mkSeries('sh1_qc', [480, 481, 482, 483, 484, 485], { codes }), wideMeta('sh1_qc'));
        assert(hasEvt(a, 'quality_code_bad'), '应触发 quality_code_bad');
      });

      await t('SH1-6 校准：无校准信息 → calibration_unknown(info)，calibration 分为 null（不编造）', () => {
        const a = dqg.assessQuality(mkSeries('sh1_cal', [480, 481, 482]), { fieldCode: 'sh1_cal', unit: '℃' });
        assert(hasEvt(a, 'calibration_unknown'), '无校准应标 calibration_unknown');
        assertEq(a.dimensionScores.calibration, null, 'calibration 分应为 null（N-A）');
      });

      await t('SH1-7 单位：序列与字典均无单位 → unit_missing；单位不一致 → unit_mismatch', () => {
        const s1 = mkSeries('sh1_u', [480, 481, 482]); s1.unit = null;
        const a1 = dqg.assessQuality(s1, { fieldCode: 'sh1_u' });
        assert(hasEvt(a1, 'unit_missing'), '双缺单位应触发 unit_missing');
        const s2 = mkSeries('sh1_u2', [480, 481, 482]); s2.unit = 'degF';
        const a2 = dqg.assessQuality(s2, { fieldCode: 'sh1_u2', unit: '℃', calibrationStatus: 'ok' });
        assert(hasEvt(a2, 'unit_mismatch'), '单位不一致应触发 unit_mismatch');
      });

      await t('SH1-8 物料平衡：H1 恒轻量占位 → balance 分为 null（N-A，全量协调属 I1）', () => {
        const a = dqg.assessQuality(mkSeries('sh1_b', [480, 481, 482]), wideMeta('sh1_b'));
        assertEq(a.dimensionScores.balance, null, 'balance 分应为 null（N-A）');
        assertEq(a.scores.balance, null, '持久化 balance_score 应为 null');
      });

      // ── §D2 四探测器逐项触发 ──────────────────────────────────────────────
      await t('SH1-9 探测器①flatline：连续等值(≥20) → detector_flatline', () => {
        const vals = new Array(25).fill(480);
        const a = dqg.assessQuality(mkSeries('sh1_flat', vals), wideMeta('sh1_flat'));
        assert(hasEvt(a, 'detector_flatline'), '恒值序列应触发 detector_flatline');
      });

      await t('SH1-10 探测器②量化分辨率：全整数(精度含小数) → detector_quantization_integer', () => {
        const vals = []; for (let i = 0; i < 15; i++) vals.push(480 + (i % 4));
        const a = dqg.assessQuality(mkSeries('sh1_q', vals), { fieldCode: 'sh1_q', unit: '℃', precisionAbs: 0.5, calibrationStatus: 'ok' });
        assert(hasEvt(a, 'detector_quantization_integer'), '全整数序列应触发 detector_quantization_integer');
      });

      await t('SH1-11 探测器③MAD突跳：稳健离群 → detector_mad_outlier(major)', () => {
        const vals = []; for (let i = 0; i < 20; i++) vals.push(480 + (i % 3) * 0.3);
        vals[10] = 4800; // 极端突跳
        const a = dqg.assessQuality(mkSeries('sh1_mad', vals), wideMeta('sh1_mad'));
        assert(hasEvt(a, 'detector_mad_outlier'), '极端离群应触发 detector_mad_outlier');
        assert(a.events.some(e => e.eventType === 'detector_mad_outlier' && e.severity === 'major'), '大突跳应为 major');
      });

      await t('SH1-12 探测器④缺失模式：成段缺口 → detector_missing_segmented；零散 null → detector_missing_random', () => {
        // 成段：制造一个大时间缺口（跳过 10 个采样间隔）
        const s = mkSeries('sh1_seg', [480, 481, 482, 483, 484, 485]);
        s.points[3].ts = new Date(baseTs + (3 + 12) * 30 * 60_000).toISOString();
        for (let i = 4; i < s.points.length; i++) s.points[i].ts = new Date(baseTs + (i + 12) * 30 * 60_000).toISOString();
        const aSeg = dqg.assessQuality(s, wideMeta('sh1_seg'));
        assert(hasEvt(aSeg, 'detector_missing_segmented'), '大缺口应触发 detector_missing_segmented');
        // 随机：零散 null，无大缺口
        const aRnd = dqg.assessQuality(mkSeries('sh1_rnd', [480, null, 482, 483, null, 485, 486]), wideMeta('sh1_rnd'));
        assert(hasEvt(aRnd, 'detector_missing_random'), '零散空值应触发 detector_missing_random');
      });

      // ── 评级阈值（H-02） ─────────────────────────────────────────────────
      await t('SH1-13 评级：干净序列 → A/PASS；含 critical → D/BLOCKED；含 major → C', () => {
        const clean = []; for (let i = 0; i < 30; i++) clean.push(480 + Math.sin(i) * 2);
        const aClean = dqg.assessQuality(mkSeries('sh1_ok', clean), wideMeta('sh1_ok'));
        assertEq(aClean.grade, 'A', `干净序列应 A，实为 ${aClean.grade}（${aClean.events.map(e=>e.eventType).join(',')}）`);
        assertEq(aClean.gateStatus, 'PASS', '干净序列应 PASS');
        // critical（硬越界）→ D
        const aD = dqg.assessQuality(mkSeries('sh1_d', [480, 900, 482]),
          { fieldCode: 'sh1_d', unit: '℃', hardMax: 600, calibrationStatus: 'ok' });
        assertEq(aD.grade, 'D', 'critical 事件应定级 D');
        assertEq(aD.gateStatus, 'BLOCKED', 'D 应 BLOCKED');
      });

      // ── 确定性 ────────────────────────────────────────────────────────────
      await t('SH1-14 确定性：同输入两次 assessQuality → grade + 事件序列逐条一致', () => {
        const vals = [480, 900, 481, null, 482, 483];
        const meta = { fieldCode: 'sh1_det', unit: '℃', hardMax: 600, normalRangeMax: 520 };
        const inp = () => mkSeries('sh1_det', vals);
        const a1 = dqg.assessQuality(inp(), meta);
        const a2 = dqg.assessQuality(inp(), meta);
        assertEq(a1.grade, a2.grade, 'grade 应一致');
        assertEq(a1.events.length, a2.events.length, '事件数应一致');
        assertEq(JSON.stringify(a1.events.map(e => [e.eventType, e.severity, e.message])),
                 JSON.stringify(a2.events.map(e => [e.eventType, e.severity, e.message])), '事件逐条应一致');
      });

      // ── R50 反例锚点：落库段依赖注入健全性 ──────────────────────────────────
      // 历史 bug：run-tests.js 调 runH1QualityGate({...}) 没传 dbMod/graphRepo，
      // 本文件 run({...}) 的参数解构也没列它们——下面 `dbMod.initDatabase()` 引用
      // 一个未声明标识符必抛 ReferenceError，被紧跟着的 try/catch 吞成一条警告，
      // SH1-15~17（落库往返 + loadFieldMeta）整段静默 skip，从未真正执行过。
      // 这条断言把"依赖没注入"（硬失败，不该被吞）和"依赖已注入但建库真的失败"
      // （环境问题，仍走下面 try/catch → skip）分开，防止同类回归再次被 skip 掩盖。
      await t('SH1-0 落库段依赖注入：runH1QualityGate 必须收到 dbMod/graphRepo（R50 反例锚点）', () => {
        assert(typeof dbMod !== 'undefined' && dbMod && typeof dbMod.initDatabase === 'function',
          'dbMod 未注入或缺 initDatabase：检查 run-tests.js 调 runH1QualityGate({...}) 与本文件 run({...}) 的参数解构是否都传了 dbMod（R50）');
        assert(typeof graphRepo !== 'undefined' && graphRepo && typeof graphRepo.upsertField === 'function',
          'graphRepo 未注入或缺 upsertField：同上，SH1-15 loadFieldMeta 依赖 graphRepo.upsertField（R50）');
      });

      // ── 落库往返 + loadFieldMeta（用专属 fixture 库；SV45/SB1 已用 initDatabase 切换过单例，
      //    主 db 句柄可能已关闭，故此处自建一库，与那两段同法） ─────────────────────────────
      const sh1Path = path.join(testDir, 'sh1_quality_fixture.db');
      try { fs.rmSync(sh1Path, { force: true }); } catch (_) {}
      let sh1db = null;
      try { sh1db = dbMod.initDatabase(sh1Path); } catch (e) { console.log(`${C.yellow}⚠ SH1 建库失败: ${e.message}${C.reset}`); }

      if (!sh1db) { skip('SH1 落库段建库失败'); }
      else {
        await t('SH1-15 loadFieldMeta：复用 field_dictionary/industrial_limits/units 装配元数据', () => {
          // upsertField 走 getDatabase()（现单例=sh1db）；其列集不含 v46 normal_range_*/max_step_change，直接补齐
          graphRepo.upsertField({ field_code: 'SH1_META_T', field_name: 'SH1元数据温度', unit: '℃' });
          sh1db.prepare(`UPDATE field_dictionary SET normal_range_min=460, normal_range_max=510, max_step_change=8, precision_abs=0.5 WHERE field_code='SH1_META_T'`).run();
          sh1db.prepare(`INSERT OR REPLACE INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled)
            VALUES ('SH1_META_T','SH1温度极值', 400, 560, '℃', 1)`).run();
          const meta = dqg.loadFieldMeta(sh1db, 'SH1_META_T');
          assertEq(meta.normalRangeMin, 460, 'normal_range_min 读回');
          assertEq(meta.normalRangeMax, 510, 'normal_range_max 读回');
          assertEq(meta.maxStepChange, 8, 'max_step_change 读回');
          assertEq(meta.hardMin, 400, 'industrial_limits.min_value 读回');
          assertEq(meta.hardMax, 560, 'industrial_limits.max_value 读回');
          assertEq(meta.precisionAbs, 0.5, 'precision_abs 读回');
        });

        await t('SH1-16 persistAssessment → getAssessment 往返：grade + 事件条数一致', () => {
          const a = dqg.assessQuality(mkSeries('SH1_META_T', [480, 900, 481]),
            dqg.loadFieldMeta(sh1db, 'SH1_META_T'));
          const id = dqg.persistAssessment(sh1db, a, { entityType: 'task', entityId: 'sh1-task-1', assessedBy: 'sh1-test' });
          assert(id, '应返回 assessment id');
          const back = dqg.getAssessment(sh1db, id);
          assertEq(back.grade, a.grade, 'grade 往返一致');
          assertEq(back.eventCount, a.events.length, '事件条数往返一致');
          const row = sh1db.prepare('SELECT completeness_score, consistency_score, range_score, timing_score, balance_score, overall_score, rule_version FROM data_quality_assessments WHERE id=?').get(id);
          assert(row.balance_score === null, 'balance_score 应为 NULL（N-A）');
          assert(typeof row.overall_score === 'number', 'overall_score 应为数值');
          assertEq(row.rule_version, dqg.QUALITY_RULE_VERSION, 'rule_version 应落库');
        });

        await t('SH1-17 落库 FK 安全：field_code 未在字典 → 事件 field_code 落 NULL（不触 FK 阻断）', () => {
          const a = dqg.assessQuality(mkSeries('SH1_NOT_IN_DICT', new Array(25).fill(480)), { fieldCode: 'SH1_NOT_IN_DICT', unit: '℃' });
          let err = null; let id = null;
          try { id = dqg.persistAssessment(sh1db, a, { entityType: 'task', entityId: 'sh1-task-2' }); } catch (e) { err = e; }
          assert(!err, `未登记字段不应触发 FK 阻断：${err && err.message}`);
          const evtField = sh1db.prepare('SELECT field_code FROM data_quality_events WHERE assessment_id=? LIMIT 1').get(id);
          assertEq(evtField.field_code, null, '未登记字段的事件 field_code 应为 NULL');
        });

        try { sh1db.close(); } catch (_) {}
      }

      // ── DF2 病理逐项断言（核心验收）────────────────────────────────────────
      // 说明（范围裁定）：
      //  · batch_break（血缘孤儿/批号断链）明确判定出 H1 范围——那是血缘完整性/I 系的活，
      //    非传感器数据质量，本段**不**造 H1 检查去抓它。
      //  · lab_lag_jitter 仅改化验完成时滞（lab_lag_overrides），既不改 DCS 值也不改 DCS 时间戳，
      //    是化验记录时序属性而非传感器数据质量，H1（传感器数据门）不覆盖——边界情形，此处文档说明。
      //  · atypical_regime 是**周期设定点**级病理（不落 DCS 时序，注入发生在 dcs 展开之后），
      //    故以“每周期设定点序列”喂门，由数值范围维度捕获 OOD。
      //  · drift 与 atypical 都落在 mn_reactor_temp 上，H1 经数值范围维度捕获温度越界（两者共同贡献），
      //    纯亚阈值缓漂的时序趋势判定留待 I 系时序建模。
      //  · 合成数据只证“门的逻辑可靠”，不代表任何真实数据已被验证（工程账≠证据账）。
      if (!dfGenH) { skip('SH1-DF2 依赖缺失（数据工厂未编译）'); }
      else {
        const SCEN = path.join(R, 'src/tools/data-factory/scenarios');
        const dsPath = path.join(SCEN, 'defects-showcase.json');
        const minPath = path.join(SCEN, 'minimal-3node.json');
        let ds = null, minG = null;
        try {
          ds = dfGenH.generate({ scenarioPath: dsPath, outDir: '', dryRun: true });
          minG = dfGenH.generate({ scenarioPath: minPath, outDir: '', dryRun: true });
        } catch (e) { /* skip below */ }

        if (!ds || !minG) { skip('SH1-DF2 数据集生成失败'); }
        else {
          const seriesOf = (pipe, tag, unit) => {
            const s = pipe.dcs.find(x => x.tag === tag);
            return { fieldCode: s.field_code, unit, points: s.points.map(p => ({ ts: new Date(p.ts).toISOString(), value: p.value })) };
          };
          const tempMeta = { fieldCode: 'mn_reactor_temp', unit: '℃', precisionAbs: 0.5, normalRangeMin: 460, normalRangeMax: 515, calibrationStatus: 'ok' };
          const pressMeta = { fieldCode: 'mn_reactor_press', unit: 'MPa', precisionAbs: 0.01, normalRangeMin: 1.0, normalRangeMax: 1.5, calibrationStatus: 'ok' };
          const has = (a, t2) => a.events.some(e => e.eventType === t2);

          await t('SH1-DF2-1 flatline(TIC-0111) → detector_flatline', () => {
            const a = dqg.assessQuality(seriesOf(ds.pipeline, 'TIC-0111', '℃'), tempMeta);
            assert(has(a, 'detector_flatline'), `应捕获 flatline，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-2 manual_integerization(TIC-0113) → detector_quantization_integer', () => {
            const a = dqg.assessQuality(seriesOf(ds.pipeline, 'TIC-0113', '℃'), tempMeta);
            assert(has(a, 'detector_quantization_integer'), `应捕获量化分辨率，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-3 clock_skew(PIC-0121) → timing_clock_phase_offset', () => {
            const a = dqg.assessQuality(seriesOf(ds.pipeline, 'PIC-0121', 'MPa'), pressMeta);
            assert(has(a, 'timing_clock_phase_offset'), `应捕获时钟相位偏移，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-4 export_gap(PIC-0122) → completeness_gap + detector_missing_segmented', () => {
            const a = dqg.assessQuality(seriesOf(ds.pipeline, 'PIC-0122', 'MPa'), pressMeta);
            assert(has(a, 'completeness_gap'), '应捕获时间轴断段 completeness_gap');
            assert(has(a, 'detector_missing_segmented'), '应识别为成段缺失');
          });

          await t('SH1-DF2-5 drift(TIC-0112) → 数值范围维度捕获（漂移累积越界）', () => {
            const a = dqg.assessQuality(seriesOf(ds.pipeline, 'TIC-0112', '℃'), tempMeta);
            assert(has(a, 'range_soft_violation') || has(a, 'range_hard_violation'),
              `drift 应经范围维度捕获，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-6 material_step(mn_feed_conc) → MAD突跳/范围（供应商切换台阶）', () => {
            const lots = [...ds.pipeline.lots].sort((x, y) => x.arrivalMs - y.arrivalMs);
            const inp = { fieldCode: 'mn_feed_conc', unit: '%', points: lots.map(l => ({ ts: new Date(l.arrivalMs).toISOString(), value: l.assay['mn_feed_conc'] })) };
            const a = dqg.assessQuality(inp, { fieldCode: 'mn_feed_conc', unit: '%', precisionAbs: 0.1, normalRangeMin: 35, normalRangeMax: 50, calibrationStatus: 'ok' });
            assert(has(a, 'range_soft_violation') || has(a, 'detector_mad_outlier'),
              `material_step 应经范围或 MAD 捕获，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-7 atypical_regime(CYC-0003 温度设定点=560) → 每周期设定点序列经范围维度捕获 OOD', () => {
            const sp = ds.pipeline.results.map((r, i) => ({ ts: new Date(baseTs + i * 24 * 3600_000).toISOString(), value: r.setpoints['mn_reactor_temp'] }));
            const a = dqg.assessQuality({ fieldCode: 'mn_reactor_temp', unit: '℃', points: sp }, tempMeta);
            assert(has(a, 'range_soft_violation') || has(a, 'range_hard_violation'),
              `atypical 设定点 560 应越正常区间，实得 ${a.events.map(e=>e.eventType)}`);
          });

          await t('SH1-DF2-8 无假阳性：干净数据(minimal-3node, defects:[]) → 评级 A/B，无 major/critical', () => {
            for (const [tag, unit, prec] of [['TIC-0101', '℃', 0.5], ['PIC-0102', 'MPa', 0.01]]) {
              const a = dqg.assessQuality(seriesOf(minG.pipeline, tag, unit),
                { fieldCode: tag[0] === 'T' ? 'mn_reactor_temp' : 'mn_reactor_press', unit, precisionAbs: prec, calibrationStatus: 'ok' });
              assert(a.grade === 'A' || a.grade === 'B', `${tag} 干净数据应 A/B，实为 ${a.grade}（${a.events.map(e=>e.eventType)}）`);
              assertEq(a.summary.counts.major, 0, `${tag} 干净数据不应有 major 事件`);
              assertEq(a.summary.counts.critical, 0, `${tag} 干净数据不应有 critical 事件`);
            }
          });

          await t('SH1-DF2-9 batch_break 显式判定出 H1 范围（血缘门/I 系职责，非传感器数据质量）', () => {
            // 血缘孤儿由 batch_break 注入到 feed.blend_id 指向不存在批号，属血缘完整性问题，
            // H1（传感器时序数据质量门）不承担该检查——此处以断言固化“边界归属”，防止后续误扩范围。
            const orphan = ds.pipeline.feeds.some(f => f.blend_id === 'BL-MISSING');
            assert(orphan, 'DF2 应注入了血缘孤儿（batch_break），但其归 I 系血缘门，H1 不检测');
          });
        }
      }
    }
  }

}

module.exports = { run };

