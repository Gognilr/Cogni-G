'use strict';

/** V6.3 Q1：V6.0 A3s 稳态检测升级领域。 */
async function run({
  R, path, fs, dbMod, graphRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SA3S · V6.0 A3s 稳态检测升级（Cao–Rhinehart R + PELT 工况分段 + stats_json 方法标识/向后兼容）');
  {
    let SSD = null, histA3 = null, dfPrng = null, dfPipe = null;
    try {
      SSD = require(path.join(R, 'dist/services/steady-state-detector'));
      histA3 = require(path.join(R, 'dist/services/historian-import-service'));
      dfPrng = require(path.join(R, 'dist/tools/data-factory/prng'));
      dfPipe = require(path.join(R, 'dist/tools/data-factory/pipeline'));
    } catch (e) { /* 下方 skip */ }

    if (!SSD || !histA3 || !dfPrng || !dfPipe || !graphRepo || !dbMod) { skip('SA3S 依赖缺失（steady-state-detector / historian-import-service / data-factory）'); }
    else {
      const histSvcA3 = histA3.historianImportService;
      const parseWindowStats = histA3.parseWindowStats;
      const { makeRng } = dfPrng;
      const { injectDefects } = dfPipe;
      // 合成信号一律走数据工厂的确定性 PRNG（禁 Math.random，同 seed ⇒ 同输出）
      const rootRng = makeRng(20260725);
      const gen = (n, f, rng, sd) => { const a = []; for (let i = 0; i < n; i++) a.push(f(i) + sd * rng.normal()); return a; };
      // 数据工厂病理注入：把一条纯合成序列包成最小 DCS 形态交给 injectDefects 就地变异
      const asDcs = (vals, tag) => ({ dcs: [{ field_code: tag, tag, points: vals.map((v, i) => ({ ts: i * 300000, value: v })) }] });
      const defectApply = (vals, spec) => {
        const pl = asDcs(vals, 'SA3S-TAG');
        injectDefects(pl, [Object.assign({ target: { tag: 'SA3S-TAG' } }, spec)], rootRng.derive('defect'), { epochMs: 0, scenario: null });
        return pl.dcs[0].points.map(p => p.value);
      };
      const readSrc = (rel) => fs.readFileSync(path.join(R, rel), 'utf8');
      const MIN_PTS_PER_WIN = 24; // 2h 窗 / 5min 采样：本系统典型窗长

      // ── ① 判据核心：合成信号的四类形态 ─────────────────────────────────
      await t('SA3S-1 明确稳态（白噪声窗 ×200）全判稳、0 误报，且判据无量纲（×1e3+7 结果逐位相同）', () => {
        let unsteady = 0;
        for (let k = 0; k < 200; k++) {
          const s = gen(MIN_PTS_PER_WIN, () => 100, rootRng.derive('ok' + k), 1);
          if (!SSD.isSteadySeries(s).steady) unsteady++;
        }
        assertEq(unsteady, 0, `白噪声稳态窗不应被判非稳（实际 ${unsteady}/200）——"一个候选窗都出不来"是本判据首要防线`);
        const base = gen(300, () => 100, makeRng(4242), 1);
        const scaled = base.map(v => v * 1000 + 7);
        const rb = SSD.isSteadySeries(base).r_norm, rs = SSD.isSteadySeries(scaled).r_norm;
        assert(Math.abs(rs - rb) / rb < 1e-9, `R 是方差比，仿射换算（×1000+7）下应仅差浮点末位：${rb} vs ${rs}`);
      });

      await t('SA3S-2 明确漂移（0.5σ/点 ×5 窗）全判非稳，R* 显著越过临界值 2.0', () => {
        for (let k = 0; k < 5; k++) {
          const r = rootRng.derive('dr' + k);
          const s = gen(MIN_PTS_PER_WIN, i => 100 + 0.5 * i, r, 1);
          const v = SSD.isSteadySeries(s);
          assertEq(v.steady, false, `漂移窗 #${k} 应判非稳（R*=${v.r_norm}）`);
          assert(v.r_norm > SSD.CR_R_CRITICAL, `漂移窗 #${k} 的 R* 应越过临界值 ${SSD.CR_R_CRITICAL}，实际 ${v.r_norm}`);
        }
      });

      await t('SA3S-3 阶跃突变：R 中位数表决宽容（判稳），由 PELT 精确兜住变点位置', () => {
        const s = gen(300, i => (i < 150 ? 100 : 110), rootRng.derive('step'), 1); // 10σ 台阶
        const v = SSD.isSteadySeries(s);
        assert(v.r_norm < SSD.CR_R_CRITICAL, `设计取舍前提：单次台阶不会把 R 中位数顶过临界值（实际 R*=${v.r_norm}），故窗级判据必须与 PELT 求交`);
        const cps = SSD.peltChangePoints(s);
        assertEq(cps.length, 1, `PELT 应恰好检出 1 个变点，实际 ${JSON.stringify(cps)}`);
        assert(Math.abs(cps[0] - 150) <= 2, `变点位置应精确命中台阶处 150，实际 ${cps[0]}`);
      });

      await t('SA3S-4 含噪声但稳态的自相关序列（AR(1) ρ=0.8）判稳、PELT 零假变点（自相关归一化生效）', () => {
        let x = 0; const ar = [];
        const r = rootRng.derive('ar08');
        for (let i = 0; i < 300; i++) { x = 0.8 * x + r.normal(); ar.push(100 + x); }
        const v = SSD.isSteadySeries(ar);
        assert(v.r_median > SSD.CR_R_CRITICAL, `未归一化的原始 R 中位数本就会越界（实际 ${v.r_median}），这正是必须做自相关归一化的理由`);
        assertEq(v.steady, true, `归一化后平稳自相关序列应判稳（R*=${v.r_norm}）`);
      });

      await t('SA3S-4b PELT 有效样本量修正：平稳 AR(1) 假变点率受控（≤20%），同时不牺牲真台阶检出率（≥90%）', () => {
        // 未做 n_eff 修正时，平稳 AR(0.8) 会被切成一地碎段（每个窗都"含变点"⇒ 一个候选窗都出不来）。
        // 修正后是**统计性**受控而非恒为 0：故按发生率断言，并同时钉住检出力，防止靠"罚死"换低假报。
        let anyCp = 0, totCp = 0;
        const REP = 60;
        for (let k = 0; k < REP; k++) {
          const r = rootRng.derive('arfp' + k);
          let y = 0; const a = [];
          for (let i = 0; i < 300; i++) { y = 0.8 * y + r.normal(); a.push(100 + y); }
          const c = SSD.peltChangePoints(a);
          if (c.length) anyCp++;
          totCp += c.length;
        }
        assert(anyCp / REP <= 0.2, `平稳 AR(0.8) 的假变点发生率应 ≤20%，实际 ${anyCp}/${REP}`);
        assert(totCp / REP <= 0.5, `平均假变点数应 ≤0.5，实际 ${(totCp / REP).toFixed(2)}`);
        let hit = 0;
        const SD8 = 1 / Math.sqrt(1 - 0.64);
        for (let k = 0; k < 30; k++) {
          const r = rootRng.derive('arpow' + k);
          let y = 0; const a = [];
          for (let i = 0; i < 300; i++) { y = 0.8 * y + r.normal(); a.push((i < 150 ? 100 : 100 + 5 * SD8) + y); }
          if (SSD.peltChangePoints(a).some(c => Math.abs(c - 150) <= 5)) hit++;
        }
        assert(hit / 30 >= 0.9, `AR(0.8) 底噪上的 5σ 真台阶检出率应 ≥90%，实际 ${hit}/30`);
      });

      // ── ② 解析式与估计量的正确性核对 ───────────────────────────────────
      await t('SA3S-5 E[R|ρ] 解析式与蒙特卡洛一致（ρ=0/0.5/0.8 偏差 <8%），ρ≤0 时恒为 1', () => {
        assertEq(SSD.expectedRStationary(0), 1, '白噪声下 E[R]=1（Cao–Rhinehart 判据的自检点）');
        assertEq(SSD.expectedRStationary(-0.5), 1, '负自相关不得把判据放宽到比独立同分布还松');
        for (const rho of [0, 0.5, 0.8]) {
          const rr = rootRng.derive('mc' + rho);
          let acc = 0;
          const REP = 60;
          for (let k = 0; k < REP; k++) {
            let y = 0; const a = [];
            for (let i = 0; i < 400; i++) { y = rho * y + rr.normal(); a.push(y); }
            const rs = SSD.caoRhinehartRSeries(a);
            const use = rs.r.slice(rs.warmup).filter(Number.isFinite);
            acc += use.reduce((p, q) => p + q, 0) / use.length;
          }
          const mc = acc / REP;
          const an = SSD.expectedRStationary(rho);
          assert(Math.abs(mc - an) / an < 0.08, `ρ=${rho}：解析 E[R]=${an.toFixed(3)} 与蒙特卡洛 ${mc.toFixed(3)} 偏差应 <8%`);
        }
      });

      await t('SA3S-6 抗趋势 ρ̂：白噪声≈0、白噪声+线性漂移仍≈0（漂移不得伪装成高自相关）、AR(1) 命中真值', () => {
        const wn = gen(400, () => 100, rootRng.derive('rw'), 1);
        assert(Math.abs(SSD.estimateLag1Rho(wn)) < 0.15, `白噪声 ρ̂ 应≈0，实际 ${SSD.estimateLag1Rho(wn)}`);
        const wnd = wn.map((v, i) => v + 0.3 * i);
        assert(Math.abs(SSD.estimateLag1Rho(wnd)) < 0.15, `叠加线性漂移后 ρ̂ 仍应≈0（否则漂移会自己把判据放宽），实际 ${SSD.estimateLag1Rho(wnd)}`);
        let x = 0; const ar = []; const r = rootRng.derive('rar');
        for (let i = 0; i < 800; i++) { x = 0.6 * x + r.normal(); ar.push(50 + x); }
        assert(Math.abs(SSD.estimateLag1Rho(ar) - 0.6) < 0.15, `AR(1) ρ=0.6 的 ρ̂ 应命中真值，实际 ${SSD.estimateLag1Rho(ar)}`);
      });

      await t('SA3S-7 小量级字段（ppm 级 1e-6）不被误判为"恒值退化"——退化阈值按值的平方定标', () => {
        const tinyS = gen(120, () => 1e-6, rootRng.derive('tsm'), 1e-8);
        const tinyD = gen(120, i => 1e-6 + 5e-9 * i, rootRng.derive('tdr'), 1e-8);
        const vs = SSD.isSteadySeries(tinyS), vd = SSD.isSteadySeries(tinyD);
        assertEq(vs.degenerate, false, '1e-6 量级的真实噪声不是退化序列（线性尺度阈值会在此静默失效，判据对小量级字段整体失灵）');
        assertEq(vs.steady, true, '小量级稳态序列应判稳');
        assertEq(vd.steady, false, `小量级漂移序列应判非稳（R*=${vd.r_norm}）`);
      });

      // ── ③ 数据工厂病理注入（DF2）驱动的判据行为 ─────────────────────────
      await t('SA3S-8 数据工厂 flatline 注入：恒值序列判退化并按稳态处理（卡死仪表归数据质量门，判据不越权改判非稳）', () => {
        const raw = gen(120, () => 250, rootRng.derive('flraw'), 1);
        const flat = defectApply(raw, { type: 'flatline' });
        assertEq(new Set(flat).size, 1, 'flatline 注入后窗内应为单一常值');
        const v = SSD.isSteadySeries(flat);
        assertEq(v.degenerate, true, '恒值序列应标记为退化');
        assertEq(v.steady, true, '退化序列按稳态处理（语义不得颠倒成"剧烈波动"）');
        assertEq(SSD.peltChangePoints(flat).length, 0, '恒值序列无变点');
      });

      await t('SA3S-9 数据工厂 drift 注入（6/h ≈ 0.5σ/点）：判非稳', () => {
        const raw = gen(MIN_PTS_PER_WIN, () => 250, rootRng.derive('dfraw'), 1);
        const drifted = defectApply(raw, { type: 'drift', params: { slope_per_hour: 6 } }); // 5min 采样 ⇒ 0.5/点
        assert(drifted[drifted.length - 1] - drifted[0] > 8, '注入后应有可见累计漂移');
        assertEq(SSD.isSteadySeries(drifted).steady, false, '注入 drift 病理的窗应判非稳');
      });

      // ── ④ PELT 工况分段 ─────────────────────────────────────────────────
      await t('SA3S-10 PELT 三段信号切出恰好 2 个变点且位置精确（免调参：不传任何阈值）', () => {
        const seg = []; const r = rootRng.derive('seg3');
        for (let i = 0; i < 400; i++) seg.push((i < 100 ? 50 : i < 250 ? 60 : 45) + r.normal());
        const cps = SSD.peltChangePoints(seg); // 注意：单参调用，惩罚项/σ 全由数据自估
        assertEq(cps.length, 2, `应切出 2 个变点，实际 ${JSON.stringify(cps)}`);
        assert(Math.abs(cps[0] - 100) <= 2 && Math.abs(cps[1] - 250) <= 2, `变点位置应精确，实际 ${JSON.stringify(cps)}`);
      });

      await t('SA3S-11 多字段工况分段 segmentOperatingRegimes + regimeIndexAt：邻近变点归并为同一边界', () => {
        const r = rootRng.derive('regime');
        const mk = (off) => { const a = []; for (let i = 0; i < 300; i++) a.push({ tMs: i * 300000, v: (i < 150 ? 10 : 10 + off) + r.normal() * 0.5 }); return a; };
        const m = new Map(); m.set('f_a', mk(6)); m.set('f_b', mk(6)); // 两字段在同一时刻切换
        const regimes = SSD.segmentOperatingRegimes(m, { minSegment: 10 });
        assertEq(regimes.length, 2, `两字段同步切换应归并成 1 个边界 ⇒ 2 段，实际 ${regimes.length}`);
        assertEq(regimes[0].index, 0, '段序号从 0 起');
        assert(regimes[1].drivers.length >= 1, '第二段应记录驱动该边界的字段');
        assertEq(SSD.regimeIndexAt(regimes, 0), 0, '首点落在第 0 段');
        assertEq(SSD.regimeIndexAt(regimes, 299 * 300000), 1, '末点落在第 1 段');
        assertEq(SSD.regimeIndexAt(regimes, -1), null, '段外时间点返回 null 而非臆断');
      });

      await t('SA3S-12 免调参契约：判稳/分段两件均可零参调用，且不存在使用者侧容差入参', () => {
        const s = gen(200, () => 77, rootRng.derive('nofree'), 2);
        assertEq(SSD.isSteadySeries(s).steady, true, 'isSteadySeries 单参可调用');
        assertEq(SSD.peltChangePoints(s).length, 0, 'peltChangePoints 单参可调用');
        // 判据内部常数就位（等价于显著性水平，非用户容差）
        assertEq(SSD.CR_R_CRITICAL, 2.0); assertEq(SSD.CR_LAMBDA1, 0.2);
        assertEq(SSD.CR_LAMBDA2, 0.1); assertEq(SSD.CR_LAMBDA3, 0.1);
        // 旧口径入参 slopeTol/stdTol 传任意值都不得改变判定（保留仅为向后兼容签名）
        const src = readSrc('src/services/historian-import-service.ts');
        assert(!/slopeTol|stdTol/.test(src.split('detectSteadyWindows(batchId')[1].split('backfillSteadyWindowProcess')[0]),
          'detectSteadyWindows 内部不得再读取 slopeTol/stdTol（免调参的硬约束）');
      });

      // ── ⑤ stats_json 方法标识与向后兼容 ─────────────────────────────────
      const a3db = dbMod.getDatabase();
      let a3BatchId = null, a3Windows = [];
      let prevKeys = [];
      await t('SA3S-13 端到端识别：stats_json 带 __meta 方法标识（method/segmentation/临界值/λ/工况序号）', () => {
        prevKeys = a3db.prepare('SELECT field_code FROM field_dictionary WHERE is_steady_key = 1').all().map(r => r.field_code);
        a3db.prepare('UPDATE field_dictionary SET is_steady_key = 0').run(); // 本段只留自己的门字段，判定可复现
        graphRepo.upsertField({ field_code: 'a3s_key_temp', field_name: 'A3s 稳态关键温度', unit: '℃', field_category: 'process', is_steady_key: 1 });
        const b = a3db.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES ('a3s_synthetic.csv','sha_a3s_synthetic',145)").run();
        a3BatchId = b.lastInsertRowid;
        const readings=[];
        const r = rootRng.derive('e2e');
        for (let i = 0; i <= 144; i++) { // 12h × 5min：0-5h 稳 100 → 5-6h 爬升到 140 → 6-12h 稳 140
          const tm = i * 5, hh = String(Math.floor(tm / 60)).padStart(2, '0'), mm = String(tm % 60).padStart(2, '0');
          const h = tm / 60;
          const base = h <= 5 ? 100 : (h <= 6 ? 100 + (h - 5) * 40 : 140);
          readings.push({sampledAt:`2026-03-01T${hh}:${mm}:00`,value:base+0.3*r.normal()});
        }
        require('../helpers/canonical-historian-fixture')(a3db,{batchId:Number(a3BatchId),processCode:'needle_coke',fieldCode:'a3s_key_temp',readings});
        const res = histSvcA3.detectSteadyWindows(a3BatchId, { windowHours: 2, stepMinutes: 30 });
        a3Windows = res.windows;
        assert(a3Windows.length >= 1, `应识别出候选稳态窗，实际 ${a3Windows.length}`);
        const raw = JSON.parse(a3Windows[0].stats_json);
        const meta = raw['__meta'];
        assertNotNull(meta, 'stats_json 应带 __meta 方法标识');
        assertEq(meta.method, SSD.STEADY_METHOD_ID, '判稳方法标识');
        assertEq(meta.segmentation, SSD.SEGMENT_METHOD_ID, '分段方法标识');
        assertEq(meta.r_critical, SSD.CR_R_CRITICAL, '写入本次判定所用临界值');
        assertEq(JSON.stringify(meta.lambda), JSON.stringify([SSD.CR_LAMBDA1, SSD.CR_LAMBDA2, SSD.CR_LAMBDA3]), '三个滤波常数');
        assertEq(meta.window_hours, 2, '判窗窗长');
        assert(meta.regime_total >= 2, `爬坡信号应切出 ≥2 个工况段，实际 ${meta.regime_total}`);
        assert(meta.regime_index === null || typeof meta.regime_index === 'number', 'regime_index 为段序号或 null');
        assertNotNull(raw['a3s_key_temp'], '逐字段统计与 __meta 并列存放');
        assertEq(raw['a3s_key_temp'].r_steady, true, '判稳门字段应附带 R 判据结论作为 L2 证据');
        assertEq(typeof raw['a3s_key_temp'].r_stat, 'number', '判稳门字段应附带 R* 统计量');
      });

      await t('SA3S-14 parseWindowStats 剥离保留键：fields 不含 __meta（幻影特征列/幻影测点防回潮）', () => {
        assert(a3Windows.length >= 1, '依赖 SA3S-13 的候选窗');
        const p = parseWindowStats(a3Windows[0].stats_json);
        assertEq(p.legacy, false, '新窗不是 legacy');
        assertEq(p.method, SSD.STEADY_METHOD_ID);
        assert(!('__meta' in p.fields), '__meta 绝不能出现在字段空间（否则会派生 __meta / __meta__std 幻影特征列）');
        assertEq(Object.keys(p.fields).length, 1, '本批只有一个字段');
        assertNotNull(p.meta, '新窗应带 meta');
      });

      await t('SA3S-15 向后兼容：老记录（stats_json 无 __meta）按 legacy 口径解读，字段统计完整且不作错误/异常状态', () => {
        const legacyJson = JSON.stringify({ a3s_key_temp: { mean: 100, std: 0.3, slope: 0.01, n: 24 } });
        const p = parseWindowStats(legacyJson);
        assertEq(p.legacy, true, '无 __meta ⇒ legacy');
        assertEq(p.meta, null, 'legacy 记录 meta 为 null');
        assertEq(p.method, SSD.LEGACY_METHOD_ID, 'legacy 口径标识须可辨认（旧窗不是坏窗）');
        assertEq(Object.keys(p.fields).length, 1, 'legacy 字段统计必须原样可读');
        assertEq(p.fields.a3s_key_temp.mean, 100, 'legacy 字段值原样可读');
        assertEq(p.fields.a3s_key_temp.r_stat, undefined, 'legacy 记录没有 R 统计量属正常，不得回填假值');
        // 落库的 legacy 老窗同样能被既有读取路径消化（工艺反推不因缺 __meta 而报错/跳过）
        const wid = a3db.prepare("INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status) VALUES (?,?,?,?,'candidate')")
          .run(a3BatchId, '2026-03-01T00:00:00', '2026-03-01T02:00:00', legacyJson).lastInsertRowid;
        let threw = null;
        try { histSvcA3.backfillSteadyWindowProcess(); } catch (e) { threw = e; }
        assertEq(threw, null, '存量老窗回填不得抛错');
        const row = a3db.prepare('SELECT status FROM steady_state_windows WHERE window_id = ?').get(wid);
        assertEq(row.status, 'candidate', '老窗状态不得被改写成异常/失败态');
      });

      await t('SA3S-16 parseWindowStats 降级路径：坏 JSON / 空串 / null 一律空 fields + legacy，不抛', () => {
        for (const bad of ['{ 坏 json', '', null, undefined, 'null', '[]']) {
          let threw = null, p = null;
          try { p = parseWindowStats(bad); } catch (e) { threw = e; }
          assertEq(threw, null, `输入 ${JSON.stringify(bad)} 不得抛错`);
          assertEq(Object.keys(p.fields).length, 0, `输入 ${JSON.stringify(bad)} 应降级为空字段集`);
          assertEq(p.legacy, true, '解析不出 __meta 一律按 legacy');
        }
      });

      await t('SA3S-17 确认窗落任务：__meta 不得落成幻影测点（field_code=__meta 的 metric_values 行必须为 0）', async () => {
        assert(a3Windows.length >= 1, '依赖 SA3S-13 的候选窗');
        const cands = histSvcA3.listWindows(a3BatchId, 'candidate').filter(w => /__meta/.test(w.stats_json));
        assert(cands.length >= 1, '应有带 __meta 的候选窗');
        const res = await histSvcA3.confirmWindows([cands[0].window_id], 'task', { operatorName: 'SA3S' });
        assertEq(res.confirmed, 1, '确认 1 个窗');
        const ghost = a3db.prepare("SELECT COUNT(*) AS n FROM task_process_metric_values WHERE field_code LIKE '\\_\\_%' ESCAPE '\\'").get().n;
        assertEq(ghost, 0, '保留键绝不能落成测点行（读取端必须走 parseWindowStats）');
        const ok = a3db.prepare('SELECT COUNT(*) AS n FROM task_process_metric_values WHERE task_id = ? AND field_code = ?').get(res.taskIds[0], 'a3s_key_temp').n;
        assertEq(ok, 1, '真实字段应正常落测点');
      });

      await t('SA3S-18 防回潮 census：historian-import-service 内不得再有绕过 parseWindowStats 的 stats_json 直解', () => {
        const src = readSrc('src/services/historian-import-service.ts');
        const direct = (src.match(/JSON\.parse\([^)]*stats_json/g) || []);
        assertEq(direct.length, 0, `stats_json 必须统一经 parseWindowStats 解析，发现 ${direct.length} 处直解：${direct.join(' | ')}`);
        assert(/export function parseWindowStats/.test(src), 'parseWindowStats 应为导出的唯一解析入口');
      });

      // 复原 is_steady_key（本段为独占判定临时清零）
      try {
        if (prevKeys.length) {
          const up = a3db.prepare('UPDATE field_dictionary SET is_steady_key = 1 WHERE field_code = ?');
          for (const k of prevKeys) up.run(k);
        }
      } catch (e) { console.log(`${C.yellow}⚠ SA3S 复原 is_steady_key 失败: ${e.message}${C.reset}`); }
    }
  }

  // ══ SG2 V6.0 G2 LIMS 化验适配器 ═══════════════════════════════════════════
}

module.exports = { run };

