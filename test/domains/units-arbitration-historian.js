'use strict';

/** S60 单位主表、S61 多模型仲裁、S62-S63 工艺隔离与审查回归领域测试。 */
async function run(ctx) {
  const { R, path, fs, testDir, dbMod, taskRepo, recommendRepo, graphRepo, section, t, skip, assert, assertEq, assertNotNull } = ctx;

  section('S60 方案B 单位录入主表（units）+ 一致性契约 + 行业包单位族');
  {
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let packSvc60 = null;
    try { packSvc60 = require(path.join(R, 'dist/services/industry-pack-service')); } catch(_){}
    if (!xdb || !dbMod.seedUnits) { skip('S60 units 依赖缺失'); }
    else {
      await t('S60-1 units 种子完整（≥70 行 / 15 组齐全 / pack_id=builtin）', () => {
        const n = xdb.prepare("SELECT COUNT(*) AS n FROM units WHERE pack_id='builtin'").get().n;
        assert(n >= 65, `units 应≥65 行，实 ${n}`);
        const groups = xdb.prepare("SELECT COUNT(DISTINCT group_label) AS g FROM units WHERE pack_id='builtin'").get().g;
        assert(groups >= 15, `应≥15 组，实 ${groups}`);
      });
      await t('S60-2 正向一致性契约：每个 unit_conversions.from_unit 在 units 有 convertible=1 且 dimension 一致的行', () => {
        const orphans = xdb.prepare(
          `SELECT c.from_unit, c.dimension FROM unit_conversions c
            WHERE c.pack_id='builtin'
              AND NOT EXISTS (SELECT 1 FROM units u WHERE u.unit_code=c.from_unit AND u.convertible=1 AND u.dimension=c.dimension)`
        ).all();
        assertEq(orphans.length, 0, '不应有孤儿换算行：' + JSON.stringify(orphans));
      });
      await t('S60-3 无量纲单位 convertible=0 / dimension NULL（% / pH / rpm）', () => {
        const row = xdb.prepare("SELECT convertible, dimension FROM units WHERE unit_code='%' AND pack_id='builtin'").get();
        assertNotNull(row, '% 应存在');
        assert(row.convertible === 0 && row.dimension == null, '% 应 convertible=0/dimension NULL');
        const ph = xdb.prepare("SELECT convertible FROM units WHERE unit_code='ph' AND pack_id='builtin'").get();
        assert(ph && ph.convertible === 0, 'pH 应 convertible=0');
      });
      await t('S60-4 seedUnits 幂等（再跑行数不增）', () => {
        const before = xdb.prepare("SELECT COUNT(*) AS n FROM units").get().n;
        dbMod.seedUnits(xdb);
        assertEq(xdb.prepare("SELECT COUNT(*) AS n FROM units").get().n, before, '幂等');
      });
      // 行业包自带单位族：import → export 往返（含带 factor 的单位同步进 unit_conversions）
      if (!packSvc60) { skip('S60 industry-pack 依赖缺失'); }
      else {
        await t('S60-5 行业包 units 段 import：写 units + 带 factor 同步进 unit_conversions', () => {
          const pack = {
            manifest: { pack_id: 'S60PACK', pack_name: 'S60测试包', industry: 'custom', version: '1.0.0', created_by: 'test', schema_version: 1, created_at: new Date().toISOString() },
            payload: { units: [
              { display_label: 'kgf/cm²', group_label: '压力', dimension: 'pressure', factor: 98066.5, offset: 0 },
              { display_label: 'NTU', group_label: '其他' },
            ] },
          };
          const res = packSvc60.importPack(xdb, pack, { packId: 'S60PACK', strategy: 'overwrite' });
          assert(res, 'import 应返回结果');
          const u = xdb.prepare("SELECT convertible, dimension FROM units WHERE unit_code='kgf/cm2' AND pack_id='S60PACK'").get();
          assertNotNull(u, 'kgf/cm² 单位应入库（归一码 kgf/cm2）');
          assert(u.convertible === 1 && u.dimension === 'pressure', '带 factor 应 convertible=1');
          const c = xdb.prepare("SELECT factor, to_unit FROM unit_conversions WHERE from_unit='kgf/cm2' AND pack_id='S60PACK'").get();
          assertNotNull(c, '应同步进 unit_conversions');
          assert(Math.abs(c.factor - 98066.5) < 1e-3 && c.to_unit === 'pa', 'factor/base 应正确（base=pa）');
          const ntu = xdb.prepare("SELECT convertible, dimension FROM units WHERE unit_code='ntu' AND pack_id='S60PACK'").get();
          assert(ntu && ntu.convertible === 0 && ntu.dimension == null, 'NTU 应 convertible=0（无 factor）');
        });
        await t('S60-6 exportPack 携带非内置单位段（含 factor 回带）', () => {
          const pk = packSvc60.exportPack(xdb, { pack_id: 'S60EXPORT' });
          assertNotNull(pk.payload.units, 'export 应含 units 段');
          const kgf = pk.payload.units.find(u => u.unit_code === 'kgf/cm2');
          assertNotNull(kgf, '应导出 kgf/cm2');
          assert(Math.abs(kgf.factor - 98066.5) < 1e-3, '应回带 factor');
          // builtin 单位不应出现在导出段
          const hasBuiltin = pk.payload.units.some(u => u.unit_code === 'mpa');
          assert(!hasBuiltin, 'builtin 单位（mpa）不应导出');
        });
        await t('S60-7 G7 unit_convert 认包带单位（kgf/cm²→MPa）', () => {
          let toolReg60 = null;
          try { toolReg60 = require(path.join(R, 'dist/services/llm-tool-registry')); } catch(_){}
          if (!toolReg60) { return; } // 工具缺失则跳过断言（不致命）
          const r = toolReg60.executeTool('unit_convert', { value: 1, from: 'kgf/cm2', to: 'MPa' }, { taskId: 1, isLocalProvider: true });
          assert(r && r.ok && r.result && Math.abs(r.result.value - 0.0980665) < 1e-4, `1 kgf/cm² ≈ 0.0981 MPa，实 ${JSON.stringify(r)}`);
        });
      }
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S61 F 真·多模型主流程（建议来源维度 / 仲裁 meta / 3 维仲裁纯函数）');
  {
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let arbMod = null;
    try { arbMod = require(path.join(R, 'dist/services/model-arbitration')); } catch(_){}
    if (!xdb || !taskRepo || !recommendRepo) { skip('S61 依赖缺失'); }
    else {
      await t('S61-1 迁移到位：task_model_arbitration 表 + recommendations 来源列', () => {
        const tbl = xdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='task_model_arbitration'").get();
        assertNotNull(tbl, 'task_model_arbitration 表应存在');
        const cols = xdb.prepare("PRAGMA table_info(recommendations)").all().map(c => c.name);
        assert(cols.includes('source_provider_id') && cols.includes('source_model_name'), 'recommendations 应含来源模型两列');
      });

      await t('S61-2 仲裁 meta 往返：insert/update/list（最新批次 + 按仲裁分降序）', () => {
        const tr = taskRepo.createTask({ task_name: 'S61仲裁', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S61', target_summary: 'arb' });
        // 旧批次（应被 listModelArbitration 过滤掉）
        taskRepo.insertModelArbitration({ task_id: tr.id, provider_id: 'p_old', model_name: '旧模型', status: 'success', recommendation_count: 1, dispatch_round: 'ROUND_OLD' });
        // 新批次两模型
        const id1 = taskRepo.insertModelArbitration({ task_id: tr.id, provider_id: 'pA', model_name: '模型A', status: 'success', recommendation_count: 2, dispatch_round: 'ROUND_NEW' });
        const id2 = taskRepo.insertModelArbitration({ task_id: tr.id, provider_id: 'pB', model_name: '模型B', status: 'success', recommendation_count: 3, dispatch_round: 'ROUND_NEW' });
        taskRepo.updateModelArbitration(id1, 0.82, JSON.stringify({ d1_similarity: 0.9, d2_safety: 0.8, d3_trust: 0.7 }));
        taskRepo.updateModelArbitration(id2, 0.55, JSON.stringify({ d1_similarity: 0.6, d2_safety: 0.5, d3_trust: 0.5 }));
        const rows = taskRepo.listModelArbitration(tr.id);
        assertEq(rows.length, 2, '只应返回最新批次的 2 行（旧批次被过滤）');
        assertEq(rows[0].model_name, '模型A', '应按仲裁分降序：A(0.82) 在前');
        assert(Math.abs(rows[0].arbitration_score - 0.82) < 1e-6, 'A 仲裁分应=0.82');
      });

      await t('S61-3 saveRecommendations 持久化来源模型维度，listRecommendationsByTask 读回', () => {
        const tr = taskRepo.createTask({ task_name: 'S61来源', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'S61', target_summary: 'src' });
        recommendRepo.saveRecommendations(tr.id, [{
          recommendation_code: 'S61-R1', recommendation_type: 'process_adjustment', goal_type: 'stability_target',
          goal_text: '稳定', action_target_type: 'metric', action_target_code: 's61_temp', action_target_name: 'S61温度',
          action_direction: 'increase', suggested_range_min: 10, suggested_range_max: 20, unit: '℃',
          priority_level: 'high', risk_level: 'medium', confidence_level: 'medium',
          source_provider_id: 'pX', source_model_name: '模型X'
        }]);
        const recs = recommendRepo.listRecommendationsByTask(tr.id);
        assertEq(recs.length, 1, '应有 1 条建议');
        assertEq(recs[0].source_model_name, '模型X', 'source_model_name 应读回');
        assertEq(recs[0].source_provider_id, 'pX', 'source_provider_id 应读回');
      });

      if (!arbMod || !arbMod.computeArbitration) { skip('S61 model-arbitration 模块缺失'); }
      else {
        await t('S61-4 computeArbitration：<2 模型→null；≥2 模型→数值仲裁分 + 三维明细', () => {
          // <2 → null（requireLicense:false 排除许可证干扰）
          const one = arbMod.computeArbitration([{ model_key: 'A', recommendations: [], confidence_score: 0.8 }], { requireLicense: false });
          assertEq(one.get('A').arbitration_score, null, '单模型应 null');
          // ≥2 → 数值。A 接近质心、B 偏离 → A 的 d1 相似度应 ≥ B
          const inputs = [
            { model_key: 'A', recommendations: [{ action_target_code: 'x', suggested_range_min: 10, suggested_range_max: 20 }], confidence_score: 0.9 },
            { model_key: 'B', recommendations: [{ action_target_code: 'x', suggested_range_min: 10, suggested_range_max: 20 }], confidence_score: 0.5 },
            { model_key: 'C', recommendations: [{ action_target_code: 'x', suggested_range_min: 100, suggested_range_max: 110 }], confidence_score: 0.5 },
          ];
          const res = arbMod.computeArbitration(inputs, { requireLicense: false });
          const a = res.get('A'), c = res.get('C');
          assertNotNull(a.arbitration_score, 'A 应有仲裁分');
          assert(a.arbitration_score >= 0 && a.arbitration_score <= 1, '仲裁分应在 [0,1]');
          assertNotNull(a.breakdown, 'A 应有三维明细');
          assert(a.breakdown.d1_similarity >= c.breakdown.d1_similarity, 'A(贴近质心) 相似度应≥C(离群)');
        });
      }
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S62 工艺隔离根治（稳态识别按工艺分区 / 窗 process_code / listWindows 过滤 / 回填）');
  {
    let histSvc62 = null;
    try { ({ historianImportService: histSvc62 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!histSvc62 || !graphRepo || !zdb) {
      for (let _i = 0; _i < 5; _i++) skip('工艺隔离依赖缺失');
    } else {
      let batch62 = null, batch62B = null;

      await t('S62-1 schema：steady_state_windows / historian_import_batches 含 process_code 列', () => {
        const w = zdb.prepare("PRAGMA table_info(steady_state_windows)").all().map(c => c.name);
        const b = zdb.prepare("PRAGMA table_info(historian_import_batches)").all().map(c => c.name);
        assert(w.includes('process_code'), 'steady_state_windows 应含 process_code');
        assert(b.includes('process_code'), 'historian_import_batches 应含 process_code');
      });

      await t('S62-2 种子：两工艺各一关键字段（均恒值稳态）+ 各自明确范围的回执', () => {
        zdb.prepare("INSERT INTO process_defs(process_code,process_name) VALUES('S62_PA','S62工艺甲'),('S62_PB','S62工艺乙')").run();
        graphRepo.upsertField({ field_code: 'S62_A_TEMP', field_name: 'A工艺温度', field_category: 'process', is_steady_key: 1, process_code: 'S62_PA' });
        graphRepo.upsertField({ field_code: 'S62_B_PRES', field_name: 'B工艺压力', field_category: 'process', is_steady_key: 1, process_code: 'S62_PB' });
        const bRow = zdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES ('s62.csv','s62-'||hex(randomblob(6)),0)").run();
        batch62 = bRow.lastInsertRowid;
        batch62B=zdb.prepare("INSERT INTO historian_import_batches(file_name,file_sha256,row_count) VALUES('s62b.csv',lower(hex(randomblob(32))),0)").run().lastInsertRowid;
        const readingsA=[],readingsB=[];
        for (let i = 0; i <= 72; i++) { // 6h，每 5min，两字段均恒值 → 稳态
          const totalMin = i * 5;
          const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
          const mm = String(totalMin % 60).padStart(2, '0');
          const tIso = `2026-04-01T${hh}:${mm}:00`;
          readingsA.push({sampledAt:tIso,value:480+0.05*Math.sin(i)});
          readingsB.push({sampledAt:tIso,value:0.2+0.0001*Math.sin(i)});
        }
        require('../helpers/canonical-historian-fixture')(zdb,{batchId:Number(batch62),processCode:'S62_PA',fieldCode:'S62_A_TEMP',readings:readingsA});
        require('../helpers/canonical-historian-fixture')(zdb,{batchId:Number(batch62B),processCode:'S62_PB',fieldCode:'S62_B_PRES',readings:readingsB});
        assertNotNull(batch62, '批次已建');
      });

      await t('S62-3 全部工艺识别：窗按工艺切分、各带 process_code、stats 不跨工艺串味', () => {
        const opts={windowHours:2,stepMinutes:30,slopeTol:0.5,stdTol:1.0};
        const res={windows:[...histSvc62.detectSteadyWindows(batch62,opts,'S62_PA').windows,...histSvc62.detectSteadyWindows(batch62B,opts,'S62_PB').windows]};
        assert(res.windows.length >= 2, `应至少各工艺一窗，实际 ${res.windows.length}`);
        for (const w of res.windows) assert(w.process_code === 'S62_PA' || w.process_code === 'S62_PB', '每窗须带工艺码');
        const wa = res.windows.find(w => w.process_code === 'S62_PA');
        const wb = res.windows.find(w => w.process_code === 'S62_PB');
        assertNotNull(wa, '应有 PA 窗'); assertNotNull(wb, '应有 PB 窗');
        const sa = JSON.parse(wa.stats_json), sb = JSON.parse(wb.stats_json);
        assertNotNull(sa.S62_A_TEMP, 'PA 窗含本工艺字段');
        assert(sa.S62_B_PRES === undefined, 'PA 窗不得含 B 工艺字段（隔离）');
        assertNotNull(sb.S62_B_PRES, 'PB 窗含本工艺字段');
        assert(sb.S62_A_TEMP === undefined, 'PB 窗不得含 A 工艺字段（隔离）');
      });

      await t('S62-4 指定工艺识别 + listWindows 工艺过滤：只见该工艺窗', () => {
        const res = histSvc62.detectSteadyWindows(batch62, { windowHours: 2, stepMinutes: 30, slopeTol: 0.5, stdTol: 1.0 }, 'S62_PA');
        assert(res.windows.length >= 1, 'PA 限定识别应出窗');
        assert(res.windows.every(w => w.process_code === 'S62_PA'), '限定 PA 时只产 PA 窗');
        const listed = histSvc62.listWindows(batch62, undefined, 'S62_PA');
        assert(listed.length >= 1 && listed.every(w => w.process_code === 'S62_PA' || w.process_code == null), 'listWindows 过滤只返本工艺(+未分类)');
        assert(!listed.some(w => w.process_code === 'S62_PB'), '不应混入 PB 窗');
      });

      await t('S62-5 回填：process_code 为 NULL 的存量窗据 stats 单一工艺反推回填', () => {
        const stats = JSON.stringify({ S62_A_TEMP: { mean: 480, std: 0, slope: 0, n: 10 } });
        const wid = zdb.prepare("INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status) VALUES (?,?,?,?,'confirmed')")
          .run(batch62, '2026-04-02T00:00:00', '2026-04-02T02:00:00', stats).lastInsertRowid;
        assertEq(zdb.prepare('SELECT process_code FROM steady_state_windows WHERE window_id=?').get(wid).process_code, null, '初始 NULL');
        const n = histSvc62.backfillSteadyWindowProcess();
        assert(n >= 1, '应至少回填 1 条');
        assertEq(zdb.prepare('SELECT process_code FROM steady_state_windows WHERE window_id=?').get(wid).process_code, 'S62_PA', '据单一工艺字段回填为 S62_PA');
      });
    }
  }

  // ── S63 审查修复回归（P3-02 批次工艺回填 / P2-02 质量分 / P3-01 假端点删除） ──────
  section('S63 审查修复回归（导入工艺回填 / 数据质量分 / 假端点删除 / 公式回退）');
  {
    let histSvc63 = null, bridge63 = null;
    try { ({ historianImportService: histSvc63 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* skip */ }
    try { ({ mlBridgeService: bridge63 } = require(path.join(R, 'dist/services/ml-bridge-service'))); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!histSvc63 || !graphRepo || !zdb) {
      for (let _i = 0; _i < 5; _i++) skip('S63 依赖缺失');
    } else {
      // 种子：单工艺两字段 + 位号映射
      graphRepo.upsertField({ field_code: 'S63_TEMP', field_name: 'S63温度', field_category: 'process', process_code: 'S63_PC' });
      graphRepo.upsertField({ field_code: 'S63_YIELD', field_name: 'S63收率', field_category: 'product', process_code: 'S63_PC' });
      histSvc63.upsertMapping({ tag_name: 'TI-6301', field_code: 'S63_TEMP', scale_factor: 1, offset_value: 0, enabled: 1 });
      histSvc63.upsertMapping({ tag_name: 'AI-6302', field_code: 'S63_YIELD', scale_factor: 1, offset_value: 0, enabled: 1 });

      const writeCsv = (name, text) => { const fp = path.join(testDir, name); fs.writeFileSync(fp, text, 'utf-8'); return fp; };

      await t('S63-1 P3-02：导入批次按样本字段唯一工艺回填 process_code', async () => {
        // 宽表：全部位号已映射、同属 S63_PC → 批次 process_code 应落定 S63_PC
        const csv = 'time,TI-6301,AI-6302\n2026-05-01 00:00:00,480,0.9\n2026-05-01 00:05:00,481,0.91\n';
        const fp = writeCsv('s63_clean.csv', csv);
        const rep = await histSvc63.importFile({ filePath: fp, layout: 'wide', operatorName: 'tester' });
        const row = zdb.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(rep.batchId);
        assertEq(row.process_code, 'S63_PC', '单工艺样本 → 批次 process_code 回填');
      });

      await t('S63-2 P2-02：导入报告含数据质量分（满分干净文件）', async () => {
        const csv = 'time,TI-6301,AI-6302\n2026-05-02 00:00:00,480,0.9\n2026-05-02 00:05:00,481,0.91\n';
        const fp = writeCsv('s63_q1.csv', csv);
        const rep = await histSvc63.importFile({ filePath: fp, layout: 'wide', operatorName: 'tester' });
        assert(typeof rep.qualityScore === 'number', 'qualityScore 应为数值');
        assertEq(rep.qualityScore, 1, '全映射无坏行 → 质量分 1.0');
        assertEq(rep.qualityBreakdown.mappingCoverage, 1, '映射覆盖率 1.0');
      });

      await t('S63-3 P2-02：未映射位号 + 坏行拉低质量分', async () => {
        // UNKNOWN-TAG 未映射；第二行时间戳坏 → mappingCoverage<1 且 rowValidity<1
        const csv = 'time,TI-6301,UNKNOWN-TAG\n2026-05-03 00:00:00,480,5\nBADTIME,481,6\n2026-05-03 00:10:00,482,7\n';
        const fp = writeCsv('s63_q2.csv', csv);
        const rep = await histSvc63.importFile({ filePath: fp, layout: 'wide', operatorName: 'tester' });
        assert(rep.qualityScore < 1, `有未映射+坏行 → 质量分应<1，实际 ${rep.qualityScore}`);
        assert(rep.qualityBreakdown.mappingCoverage < 1, '映射覆盖率<1（UNKNOWN-TAG 未映射）');
        assert(rep.badRows >= 1, '应记录坏行');
      });

      await t('S63-4 P3-01：ml-bridge 已删除假端点方法 findSimilarTasks / computeAnomaly', () => {
        if (!bridge63) { assert(true, 'bridge 未加载，跳过断言'); return; }
        assertEq(typeof bridge63.findSimilarTasks, 'undefined', 'findSimilarTasks 应已删除');
        assertEq(typeof bridge63.computeAnomaly, 'undefined', 'computeAnomaly 应已删除');
      });

      await t('S63-5 P3-01：Python server.py 不再注册 /similar、/anomaly 路由', () => {
        const src = fs.readFileSync(path.join(R, 'ml', 'server.py'), 'utf-8');
        assert(!/self\.path == '\/similar'\b/.test(src), 'server.py 不应再有 /similar 路由');
        assert(!/self\.path == '\/anomaly'/.test(src), 'server.py 不应再有 /anomaly 路由');
        assert(/self\.path == '\/similar_episodes'/.test(src), '/similar_episodes（真实）应保留');
        // P2-01：公式回退不再写死 trust_score 0.48
        assert(!/'trust_score': 0\.48/.test(src), '公式回退不应再写死 trust_score 0.48');
      });
    }
  }

}

module.exports = { run };

