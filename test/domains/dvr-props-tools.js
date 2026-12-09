'use strict';

/** S43 DVR ???S44 ??????S45 ?????? S46 LLM ?????? */
async function run(ctx) {
  const {
    R, path, db, dbMod, load, graphRag, graphRepo, taskRepo, settingsRepo,
    section, t, skip, assert, assertEq, assertNotNull,
  } = ctx;

  section('S43 P0-D4 DVR 衡算校正（残差触发/定位字段 · 周期豁免 · 端点跳过 · 写flag · 阈值同源）');
  {
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!graphRag || !graphRepo || !taskRepo || !xdb) {
      for (let _i = 0; _i < 7; _i++) skip('P0-D4 依赖缺失');
    } else {
      let s43Tid = null, nSrc = null, nMid = null, nSink = null, nBal = null, nDrum = null;
      const insMetric = (taskId, fc, name, actual) =>
        xdb.prepare("INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?, 1, 1, ?, ?, ?)").run(taskId, fc, name, actual);

      await t('S43-0 种子：衡算图谱（进/出边绑定流量字段）+ 任务实际流量 + 周期类目', () => {
        const tr = taskRepo.createTask({ task_name: 'P0-D4衡算', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'P0-D4测试', target_summary: 'DVR' });
        s43Tid = tr.id;
        // 节点：源 / 衡算中间节点 / 汇 + 一个周期设备衡算节点 + 一个平衡节点（addNode 自生成 node_id，须捕获返回值）
        nSrc  = graphRepo.addNode({ displayName: 'S43进料口', nodeType: 'source', x: 0, y: 0 }).node_id;
        nMid  = graphRepo.addNode({ displayName: 'S43反应器', nodeType: 'reactor', x: 100, y: 0 }).node_id;
        nSink = graphRepo.addNode({ displayName: 'S43出料口', nodeType: 'sink', x: 200, y: 0 }).node_id;
        nBal  = graphRepo.addNode({ displayName: 'S43平衡塔', nodeType: 'unit', x: 100, y: 100 }).node_id;
        nDrum = graphRepo.addNode({ displayName: 'S43焦炭塔', nodeType: 'reactor', x: 100, y: 200, equipmentClass: 'S43_DRUM_CLASS' }).node_id;
        // 周期类目：cycle_type_defs.applies_to_class 指向 S43_DRUM_CLASS → 该类设备豁免
        xdb.prepare("INSERT OR REPLACE INTO cycle_type_defs (code, label, applies_to_class, sort_order, is_builtin, is_active) VALUES ('s43_coking','S43焦化周期','S43_DRUM_CLASS',0,0,1)").run();
        // 字段字典：5 个流量字段（standard_field_type=flow）
        for (const fc of ['S43_FIN','S43_FOUT','S43_FBAL_OUT','S43_DRUM_IN','S43_DRUM_OUT']) graphRepo.upsertField({ field_code: fc, field_name: fc, field_category: 'process', standard_field_type: 'flow', unit: 't/h' });
        // 边：SRC→MID(进100) MID→SINK(出90) ；BAL：进100 出98（平衡）；DRUM：进100 出50（不平衡但豁免）
        graphRepo.addEdge({ fromNode: nSrc, toNode: nMid, edgeType: 'material', linkedFlowFieldCode: 'S43_FIN' });
        graphRepo.addEdge({ fromNode: nMid, toNode: nSink, edgeType: 'material', linkedFlowFieldCode: 'S43_FOUT' });
        graphRepo.addEdge({ fromNode: nSrc, toNode: nBal, edgeType: 'material', linkedFlowFieldCode: 'S43_FIN' }); // 复用 FIN=100 作 BAL 进
        graphRepo.addEdge({ fromNode: nBal, toNode: nSink, edgeType: 'material', linkedFlowFieldCode: 'S43_FBAL_OUT' });
        graphRepo.addEdge({ fromNode: nSrc, toNode: nDrum, edgeType: 'material', linkedFlowFieldCode: 'S43_DRUM_IN' });
        graphRepo.addEdge({ fromNode: nDrum, toNode: nSink, edgeType: 'material', linkedFlowFieldCode: 'S43_DRUM_OUT' });
        // 任务实际流量值
        insMetric(s43Tid, 'S43_FIN', '进料流量', 100);
        insMetric(s43Tid, 'S43_FOUT', '出料流量', 90);
        insMetric(s43Tid, 'S43_FBAL_OUT', '平衡塔出料', 98);
        insMetric(s43Tid, 'S43_DRUM_IN', '焦炭塔进料', 100);
        insMetric(s43Tid, 'S43_DRUM_OUT', '焦炭塔出料', 50);
        // 阈值确保为 0.05：若存在 G4 规则则禁用，回退 app_settings 默认
        xdb.prepare("UPDATE constraint_rules SET enabled=0 WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
        settingsRepo.set('dvr_residual_tol', '0.05');
        assertNotNull(s43Tid, '任务已建');
      });

      await t('S43-1 验收：进100/出90 → 残差 10% > 5% 触发违规并定位参与字段', () => {
        const res = graphRag.validateTaskBalance(s43Tid);
        const v = res.violations.find(x => x.node_id === nMid);
        assertNotNull(v, 'S43_MID 应违规');
        assert(Math.abs(v.residual - 0.1) < 1e-6, `残差应≈0.10，实为 ${v.residual}`);
        assertEq(v.f_in, 100, 'Σ入流=100'); assertEq(v.f_out, 90, 'Σ出流=90');
        const codes = v.fields.map(f => f.field_code).sort();
        assert(codes.includes('S43_FIN') && codes.includes('S43_FOUT'), '参与字段应含进/出流量字段');
        const dirIn = v.fields.find(f => f.field_code === 'S43_FIN');
        assertEq(dirIn.direction, 'in', 'S43_FIN 方向=in');
      });

      await t('S43-2 周期设备豁免：S43_DRUM（进100/出50）不误报，进 skipped_cyclic', () => {
        const res = graphRag.validateTaskBalance(s43Tid);
        assert(!res.violations.find(x => x.node_id === nDrum), '周期设备不应进违规');
        assert(res.skipped_cyclic.find(x => x.node_id === nDrum), '周期设备应进 skipped_cyclic');
      });

      await t('S43-3 平衡节点：S43_BAL（进100/出98，残差2%<5%）无违规', () => {
        const res = graphRag.validateTaskBalance(s43Tid);
        assert(!res.violations.find(x => x.node_id === nBal), '残差 2% < 阈值，不应违规');
        assert(res.checked_nodes >= 2, 'MID + BAL 均参与衡算');
      });

      await t('S43-4 端点节点（纯源/纯汇）不参与衡算', () => {
        const res = graphRag.validateTaskBalance(s43Tid);
        assert(!res.violations.find(x => x.node_id === nSrc || x.node_id === nSink), '端点节点不应违规');
      });

      await t('S43-5 writeFlags=true 写 gross_error_balance（先清后写幂等）', () => {
        graphRag.validateTaskBalance(s43Tid, { writeFlags: true });
        let rows = xdb.prepare("SELECT field_code FROM task_data_quality_flags WHERE task_id=? AND quality_type='gross_error_balance'").all(s43Tid);
        const n1 = rows.length;
        assert(n1 >= 2, `应写入违规字段 flag（实 ${n1}）`);
        assert(rows.some(r => r.field_code === 'S43_FIN'), '应含 S43_FIN');
        // 再跑一次：先清后写，数量不翻倍（幂等）
        graphRag.validateTaskBalance(s43Tid, { writeFlags: true });
        rows = xdb.prepare("SELECT field_code FROM task_data_quality_flags WHERE task_id=? AND quality_type='gross_error_balance'").all(s43Tid);
        assertEq(rows.length, n1, '重复执行 flag 数不变（先清后写）');
      });

      await t('S43-6 阈值与 G4 同源：GLOBAL-MASS-BALANCE.upper_bound=15 → tol=0.15，残差10%不再违规', () => {
        // 确保规则存在并启用 upper_bound=15
        const exists = xdb.prepare("SELECT id FROM constraint_rules WHERE rule_code='GLOBAL-MASS-BALANCE'").get();
        if (exists) xdb.prepare("UPDATE constraint_rules SET enabled=1, upper_bound=15 WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
        else xdb.prepare("INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code, trigger_expression, hit_action, priority_level, upper_bound, enabled) VALUES ('GLOBAL-MASS-BALANCE','物料平衡','mass_balance','global','*','物料平衡','warn','high',15,1)").run();
        const res = graphRag.validateTaskBalance(s43Tid);
        assert(Math.abs(res.tol - 0.15) < 1e-9, `tol 应=0.15（G4 同源），实为 ${res.tol}`);
        assert(!res.violations.find(x => x.node_id === nMid), '残差 10% < 15% 阈值，不再违规');
        // 复原
        xdb.prepare("UPDATE constraint_rules SET enabled=0 WHERE rule_code='GLOBAL-MASS-BALANCE'").run();
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S44 P0-D3 多速率时滞对齐（lag 配对 / t_feat 边界 / 未配对队列 / 幂等 / 标签识别 / 滞留估算）');
  {
    let histSvc2 = null;
    try { ({ historianImportService: histSvc2 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* skip */ }
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!histSvc2 || !graphRepo || !xdb) {
      for (let _i = 0; _i < 7; _i++) skip('P0-D3 依赖缺失');
    } else {
      const WIN_START = '2026-03-01T10:00:00', WIN_END = '2026-03-01T12:00:00'; // 2h 窗，半宽 60min
      const LAB_T_HIT = '2026-03-01T14:00:00';  // t_feat = 14:00 − 180min = 11:00 ∈ [10:00,12:00] → 命中
      const LAB_T_MISS = '2026-03-01T20:00:00'; // t_feat = 17:00 → 无窗 → 未配对
      let winId = null;

      await t('S44-0 种子：标签字段 lag=180 + 已确认稳态窗 + 化验值（命中/未命中各一）', () => {
        graphRepo.upsertField({ field_code: 'S44_CTE', field_name: 'CTE热膨胀', field_category: 'product', lag_minutes: 180, process_code: 'needle_coke' });
        graphRepo.upsertField({ field_code: 'S44_TEMP', field_name: '加热炉温度', field_category: 'process', is_steady_key: 1, process_code: 'needle_coke' });
        const batch = xdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count,process_code,data_origin) VALUES ('s44.csv',lower(hex(randomblob(32))),0,'needle_coke','IMPORTED')").run();
        const stats = JSON.stringify({ S44_TEMP: { mean: 495.2, std: 1.1, slope: 0.1, n: 24 } });
        winId = xdb.prepare("INSERT INTO steady_state_windows (batch_id, win_start, win_end, stats_json, status,process_code,data_origin) VALUES (?,?,?,?,'confirmed','needle_coke','IMPORTED')").run(batch.lastInsertRowid, WIN_START, WIN_END, stats).lastInsertRowid;
        const productionBatchId = 'S44-PROD-' + String(Date.now());
        xdb.prepare(`INSERT INTO production_batches
          (id,process_code,batch_type,batch_no,status,start_time,end_time,data_quality_grade,created_at,updated_at)
          VALUES (?,'needle_coke','production',?,'confirmed',?,?,'B',datetime('now'),datetime('now'))`)
          .run(productionBatchId, productionBatchId, WIN_START, WIN_END);
        xdb.prepare(`INSERT INTO batch_process_windows
          (id,batch_id,process_code,window_start,window_end,window_type,steady_state_window_id,confidence,alignment_method,created_at)
          VALUES (?,?, 'needle_coke',?,?,'steady',?,1,'test',datetime('now'))`)
          .run('S44-WIN-' + String(winId), productionBatchId, WIN_START, WIN_END, winId);
        // V6.7 J30：稳态窗的特征不再取 stats_json 的整窗统计，而是取"这条化验值对应的
        // 时滞时段"里的**真实过程点**。窗只有统计、底下没有点，是产品永远产不出来的状态
        // （窗本来就是从过程点检测出来的），拿它当夹具会让本段测不到真实装配路径。
        // 因此补上窗内真实过程点：t_feat = 14:00 − 180min = 11:00，点落在 [10:00,12:00] 内。
        const raw = require(path.join(R, 'dist/services/historian-raw-layer'));
        raw.writeRawColumn(xdb, Number(batch.lastInsertRowid), {tag:'S44_TEMP', columnIndex:0},
          [['2026-03-01T10:00:00',494.6],['2026-03-01T10:30:00',494.9],['2026-03-01T11:00:00',495.2],
           ['2026-03-01T11:30:00',495.6],['2026-03-01T12:00:00',495.9]].map(([sampledAt,value])=>({sampledAt,value})));
        xdb.prepare("INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at) VALUES(?,NULL,'IMPORT',?)")
          .run(batch.lastInsertRowid,new Date().toISOString());
        raw.deriveReceiptFields(xdb, Number(batch.lastInsertRowid), {byTag:new Map([['S44_TEMP',{field_code:'S44_TEMP',scale:1,offset:0}]]),ignored:new Set()},new Set(['S44_TEMP']));
        assertEq(xdb.prepare("SELECT COUNT(*) n FROM historian_observation_contributions c JOIN historian_field_keys o USING(field_id) WHERE c.batch_id=? AND o.field_code='S44_TEMP'").get(batch.lastInsertRowid).n,5,'真实过程点必须进入规范贡献层');
        const lb = xdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count,process_code,data_origin) VALUES ('s44lab.csv',lower(hex(randomblob(32))),0,'needle_coke','IMPORTED')").run();
        xdb.prepare("INSERT INTO historian_receipt_bindings(batch_id,reason,created_at) VALUES(?,'IMPORT',?)").run(lb.lastInsertRowid,new Date().toISOString());
        const insS = {run(batchId,sampledAt,value){require(path.join(R,'dist/services/observation-ingestion-service')).ingestObservations(xdb,Number(batchId),[{fieldCode:'S44_CTE',sampledAt,value}]);}};
        insS.run(lb.lastInsertRowid, LAB_T_HIT, 5.5);
        insS.run(lb.lastInsertRowid, LAB_T_MISS, 5.8);
        assertNotNull(winId, '稳态窗已建');
      });

      await t('S44-1 验收：lag=180 化验值配对到覆盖 t_feat 的稳态窗，特征窗时间与化验时间差=180±窗宽/2', async () => {
        const res = await histSvc2.pairLabelsWithFeatures({ commit: false });
        const p = res.paired.find(x => x.field_code === 'S44_CTE' && x.label_sampled_at === LAB_T_HIT);
        assertNotNull(p, '命中化验值应配对成功');
        assertEq(p.lag_minutes, 180, 'lag=180');
        assertEq(p.label_value, 5.5, '标签值=5.5');
        const tFeat = Date.parse(p.t_feat), ws = Date.parse(p.win_start), we = Date.parse(p.win_end);
        for (const time of [p.t_feat, p.feature_window_start, p.feature_window_end]) {
          assert(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(time), '配对特征坐标与源窗同为本地秒级时间');
        }
        assert(tFeat >= ws && tFeat <= we, 't_feat 应落在命中窗 [win_start, win_end] 内');
        const center = (ws + we) / 2;
        const diffMin = (Date.parse(LAB_T_HIT) - center) / 60000;
        assert(diffMin >= 180 - 60 && diffMin <= 180 + 60, `化验−窗中心 应=180±60，实为 ${diffMin}`);
        // V6.7 J30：特征取的是**这条化验值对应的时滞时段**，不是整窗统计——
        // 后者会让同窗上千条化验值拿到逐位相同的特征向量（模型只能学常数）。
        const fws = Date.parse(p.feature_window_start), fwe = Date.parse(p.feature_window_end);
        assert(Number.isFinite(fws) && Number.isFinite(fwe), '配对结果必须如实声明特征时段的起止');
        assert(fws >= ws && fwe <= we,
          '特征时段必须落在其归属稳态窗内');
        assert((fwe - fws) < (we - ws),
          '特征时段必须窄于整窗——取整窗统计正是 J30 修掉的缺陷');
        assert(Math.abs(fws - tFeat) <= 1000 && Math.abs(fwe - tFeat) <= 1000,
          '未配置 quality_lag_configs 时，时滞时段退化为 t_feat 这一时刻，必须锚在它上面');
        assert((p.feature_covered_fields || 0) >= 1,
          '时滞时段内必须真取到过程点，否则这条化验值该进未配对而不是 paired');
      });

      await t('S44-2 未配对队列：t_feat 无覆盖窗的化验值进 unpaired', async () => {
        const res = await histSvc2.pairLabelsWithFeatures({ commit: false });
        const u = res.unpaired.find(x => x.field_code === 'S44_CTE' && x.label_sampled_at === LAB_T_MISS);
        assertNotNull(u, '未命中化验值应进 unpaired 队列');
        assert(!res.paired.find(x => x.label_sampled_at === LAB_T_MISS), '未命中不应同时在 paired');
      });

      await t('S44-3 lag 隔离更新：不带 lag_minutes 的 upsertField 不清零已配置的 lag', () => {
        graphRepo.upsertField({ field_code: 'S44_CTE', field_name: 'CTE热膨胀(改名)', field_category: 'product' });
        const row = xdb.prepare("SELECT lag_minutes FROM field_dictionary WHERE field_code='S44_CTE'").get();
        assertEq(row.lag_minutes, 180, '隔离更新：lag 保持 180 不被清零');
      });

      await t('S44-4 幂等：按当前契约配过的化验值计入 already_paired 不重复配对；旧契约的必须重做', async () => {
        // V6.7 J30：一条配对的结论 = 标签 + **那一刻按某个契约算出来的特征**。契约换了，
        // 旧配对的特征就不再成立，必须能重做——所以"已配对"只认当前契约的行。
        // 夹具因此必须像产品那样**带上契约哈希**写入；不带哈希的行在产品里只在 v96 回填前存在，
        // 真机上不会出现，拿它当"已配对"来测幂等等于测一个产品永不产出的状态。
        const wf = require(path.join(R, 'dist/shared/ml/window-feature-schema'));
        const insPairing = xdb.prepare(
          "INSERT OR REPLACE INTO label_pairings (label_field_code, label_sampled_at, window_id, window_feature_schema_hash,data_origin)"
          + " VALUES ('S44_CTE', ?, ?, ?,'IMPORTED')");

        insPairing.run(LAB_T_HIT, winId, wf.WINDOW_FEATURE_SCHEMA_CURRENT_HASH);
        const res = await histSvc2.pairLabelsWithFeatures({ commit: false });
        assert(res.already_paired >= 1, 'already_paired 应≥1');
        assert(!res.paired.find(x => x.label_sampled_at === LAB_T_HIT), '已配对化验值不应再次出现在 paired');

        // 同一条化验值，把登记的契约换成上一版：必须重新出现在可配对里，且不再算"已配对"。
        // 否则 UNIQUE(label_field_code,label_sampled_at) 的幂等会把每条历史化验值永久挡在门外，
        // 口径修好了也用不上（J30 的核心判据之一）。
        insPairing.run(LAB_T_HIT, winId, wf.WINDOW_FEATURE_SCHEMA_V1_HASH);
        const stale = await histSvc2.pairLabelsWithFeatures({ commit: false });
        assert(!!stale.paired.find(x => x.label_sampled_at === LAB_T_HIT),
          '按旧契约配过的化验值必须重新可配对——否则契约升级后它永远用不上新口径');
        assert((stale.stale_contract_pairings || 0) >= 1,
          '旧契约配对必须被如实计数，界面据此告知用户已重做多少条');
        xdb.prepare("DELETE FROM label_pairings WHERE label_field_code='S44_CTE' AND label_sampled_at=?").run(LAB_T_HIT);
      });

      await t('S44-5 标签识别：process/raw_material 字段不作标签（其样本不参与配对）', async () => {
        const b = xdb.prepare("INSERT INTO historian_import_batches (file_name, file_sha256, row_count) VALUES ('s44p.csv','s44p-'||hex(randomblob(6)),0)").run();
        require('../helpers/canonical-historian-fixture')(xdb,{batchId:Number(b.lastInsertRowid),processCode:'needle_coke',fieldCode:'S44_TEMP',readings:[{sampledAt:LAB_T_HIT,value:495}]});
        const res = await histSvc2.pairLabelsWithFeatures({ commit: false });
        assert(!res.paired.find(x => x.field_code === 'S44_TEMP'), '工艺字段不应被当作标签配对');
        assert(!res.unpaired.find(x => x.field_code === 'S44_TEMP'), '工艺字段不应进未配对队列');
      });

      await t('S44-6 滞留时间估算：节点容积÷入边设计流量×60', () => {
        const nUp = graphRepo.addNode({ displayName: 'S44上游源', nodeType: 'source', x: 0, y: 0 }).node_id;
        const nVes = graphRepo.addNode({ displayName: 'S44反应器', nodeType: 'reactor', x: 100, y: 0, classAttrsJson: JSON.stringify({ '容积': 40 }) }).node_id;
        xdb.prepare("INSERT OR IGNORE INTO cp_graph_node_metrics (node_id, field_code) VALUES (?, 'S44_CTE')").run(nVes);
        graphRepo.addEdge({ fromNode: nUp, toNode: nVes, edgeType: 'material', flowQuantity: 120, flowUnit: 'm3/h' });
        const est = histSvc2.estimateResidenceTime('S44_CTE');
        assert(est.minutes !== null && Math.abs(est.minutes - 20) <= 1, `估算应≈20min，实为 ${est.minutes}`);
        assert(est.hops.length >= 1, '应有至少 1 跳');
      });
    }
  }

  // ══ S45 G6 物性计算库（Antoine 方程 / 多项式 / CoolProp 缺席回退）══════════
  section('S45 G6 物性计算库（Antoine方程 · 多项式 · 关联式CRUD · CoolProp缺席路径）');
  {
    let propSvc;
    load('propSvc', () => { propSvc = require(path.join(R,'dist/services/prop-correlation-service')); });

    if (!propSvc) {
      skip('S45 prop-correlation-service 未能加载，跳过');
    } else {
      // S45-1: Antoine 方程精度（水 100°C / 0.1013 MPa，误差 <1%）
      await t('S45-1 Antoine 水蒸气压精度（100°C / 大气压，误差<1%）', () => {
        // 水 Antoine 参数（1–100°C，P_mmHg）：A=8.07131, B=1730.63, C=233.426
        // evaluateAntoine 内部完成 mmHg→Pa→MPa 转换，直接返回 MPa
        const params = { A: 8.07131, B: 1730.63, C: 233.426 };
        const P_MPa = propSvc.evaluateAntoine(params, 100);
        // 标准值 0.101325 MPa
        const err = Math.abs(P_MPa - 0.101325) / 0.101325;
        assert(err < 0.01, `Antoine Psat 误差 ${(err*100).toFixed(3)}% 应 <1%，实为 ${P_MPa?.toFixed(6)} MPa`);
      });

      // S45-2: Antoine 反向 Tsat（给定 0.1013 MPa 反算饱和温度应≈100°C）
      await t('S45-2 Antoine 反向 Tsat（0.1013 MPa → ≈100°C，误差<0.5°C）', () => {
        const params = { A: 8.07131, B: 1730.63, C: 233.426 };
        const tsat = propSvc.evaluateAntoineTsat(params, 0.1013);
        assert(Math.abs(tsat - 100) < 0.5, `Tsat 应≈100°C，实为 ${tsat?.toFixed(3)}`);
      });

      // S45-3: 多项式评估
      await t('S45-3 多项式评估（coeffs=[1000,-0.5,0.002], x=10 → 1000-5+0.2=995.2）', () => {
        const params = { coeffs: [1000, -0.5, 0.002] };
        const y = propSvc.evaluatePolynomial(params, 10);
        assert(Math.abs(y - 995.2) < 1e-6, `多项式结果应=995.2，实为 ${y}`);
      });

      // S45-4: CoolProp 缺席路径（DB 关联式存/取/删）
      await t('S45-4 物性关联式 CRUD（upsert/list/delete）', () => {
        // upsert
        const r1 = propSvc.upsertCorrelation({
          name: 'S45-水蒸气压',
          fluid: 'Water',
          formula_type: 'antoine',
          params_json: JSON.stringify({ A: 8.07131, B: 1730.63, C: 233.426 }),
          output_property: 'psat',
          unit: 'MPa',
        });
        assert(r1 && r1.id, '应返回新增 ID');
        // list
        const list = propSvc.listCorrelations();
        assert(Array.isArray(list) && list.some(c => c.name === 'S45-水蒸气压'), '应能查到插入的关联式');
        // delete
        propSvc.deleteCorrelation(r1.id);
        const list2 = propSvc.listCorrelations();
        assert(!list2.some(c => c.name === 'S45-水蒸气压'), '删除后不应再查到');
      });

      // S45-5: CoolProp 缺席时 propLookupFromCorrelationsOnly 独立可用
      await t('S45-5 CoolProp 缺席时 DB 关联式独立可用（psat 回退）', () => {
        // 先插一条 Antoine 关联式
        const r = propSvc.upsertCorrelation({
          name: 'S45-Water-Antoine',
          fluid: 'Water',
          formula_type: 'antoine',
          params_json: JSON.stringify({ A: 8.07131, B: 1730.63, C: 233.426 }),
          output_property: 'psat',
          unit: 'MPa',
        });
        // 调用独立可用路径（不依赖 CoolProp）
        const result = propSvc.propLookupFromCorrelationsOnly('Water', 100, 0.1013);
        assert(result.ok, '应返回 ok=true');
        assert(result.psat != null && isFinite(result.psat), '应有 psat 值');
        const err = Math.abs(result.psat - 0.101325) / 0.101325;
        assert(err < 0.01, `DB 关联式 psat 误差 ${(err*100).toFixed(3)}% 应 <1%`);
        assert(result.source === 'correlation', `source 应为 correlation，实为 ${result.source}`);
        // 清理
        propSvc.deleteCorrelation(r.id);
      });

      // S45-6: 相态不合理不会抛出（异常只返回 null，非阻塞）
      await t('S45-6 evaluateComputeExpr Tsat token 语法解析（Water, P=0.1013）', () => {
        // 构造包含 Tsat 的计算表达式，验证解析不崩溃
        // 先插一条 Antoine Tsat 关联式
        const r = propSvc.upsertCorrelation({
          name: 'S45-Water-Tsat',
          fluid: 'Water',
          formula_type: 'antoine',
          params_json: JSON.stringify({ A: 8.07131, B: 1730.63, C: 233.426 }),
          output_property: 'tsat',
          unit: 'C',
        });
        const fieldValues = { P_field: 0.1013 };
        const result = propSvc.evaluateComputeExpr('Tsat(Water,{P_field}) - 5', fieldValues);
        // 应得到约 95°C（100-5）
        assert(result != null && isFinite(result), `compute_expr 应返回有限数值，实为 ${result}`);
        assert(Math.abs(result - 95) < 1, `应≈95°C，实为 ${result?.toFixed(3)}`);
        // 清理
        propSvc.deleteCorrelation(r.id);
      });
    }
  }

  // ── S46 G7 LLM 工具调用回路（工具执行 · 脱敏不变量 · 协议解析）────────────────
  section('S46 G7 LLM 工具调用回路（unit_convert · mass_balance 安全形状 · hist_stats 脱敏不变量 · 协议解析）');
  {
    let toolReg, extSvc;
    load('toolReg', () => { toolReg = require(path.join(R,'dist/services/llm-tool-registry')); });
    load('extSvc',  () => { ({externalModelCallService:extSvc} = require(path.join(R,'dist/services/external-model-call-service'))); });

    if (!toolReg) {
      skip('S46 llm-tool-registry 未能加载，跳过');
    } else {
      // S46-1: unit_convert 纯函数换算（MPa→kPa ×1000；°C→K +273.15；未知单位报错）
      await t('S46-1 unit_convert 换算正确 + 未知单位优雅报错', () => {
        const r1 = toolReg.executeTool('unit_convert', { value: 0.5, from: 'MPa', to: 'kPa' }, { taskId: 1, isLocalProvider: true });
        assert(r1.ok && Math.abs(r1.result.value - 500) < 1e-6, `0.5MPa→kPa 应=500，实为 ${JSON.stringify(r1)}`);
        const r2 = toolReg.executeTool('unit_convert', { value: 25, from: 'C', to: 'K' }, { taskId: 1, isLocalProvider: true });
        assert(r2.ok && Math.abs(r2.result.value - 298.15) < 1e-6, `25°C→K 应=298.15，实为 ${JSON.stringify(r2)}`);
        const r3 = toolReg.executeTool('unit_convert', { value: 1, from: 'MPa', to: 'kg/h' }, { taskId: 1, isLocalProvider: true });
        assert(!r3.ok, '跨族换算应报错');
      });

      // S46-2: mass_balance_check 结果绝不含 f_in/f_out 绝对流量（安全形状不变量）
      await t('S46-2 mass_balance_check 仅暴露无量纲残差，绝不含 f_in/f_out', () => {
        const task = taskRepo.createTask({ task_type: 'current_optimization', task_source: 'manual_create',
          task_name: 'S46空衡算', creator_name: 'tester', confidentiality_level: 'normal', target_summary: 'S46' });
        const r = toolReg.executeTool('mass_balance_check', {}, { taskId: task.id, isLocalProvider: false });
        assert(r.ok, `应成功返回（空数据返回空 imbalanced），实为 ${JSON.stringify(r)}`);
        const s = JSON.stringify(r.result);
        assert(s.indexOf('f_in') < 0 && s.indexOf('f_out') < 0, `结果不得包含 f_in/f_out 绝对流量：${s}`);
        assert('tolerance' in r.result && Array.isArray(r.result.imbalanced), '应有 tolerance + imbalanced 数组');
      });

      // S46-3: hist_stats 脱敏不变量 —— 云端经 P2_AFFINE 变换；本地返回原值（⭐ 伪名不变量核心验收）
      await t('S46-3 hist_stats 云端脱敏(a·x+b) vs 本地原值（脱敏坐标系不变量）', () => {
        const FC = 's46_hist_field';
        graphRepo.upsertField({field_code:FC,field_name:'S46统计字段',field_category:'process'});
        const a = 2.0, b = 5.0;
        // 造任务 + AFFINE 映射 + 120 条 historian_samples（值 = 100..219，p50≈159/160）
        const tk = taskRepo.createTask({ task_type:'current_optimization', task_source:'manual_create', task_name:'S46工具', creator_name:'tester', confidentiality_level:'normal', target_summary:'S46' });
        const taskId = tk.id;
        const bid = db.prepare(`INSERT INTO historian_import_batches (file_name, file_sha256, status) VALUES ('s46.csv','s46sha','confirmed')`).run().lastInsertRowid;
        const readings=Array.from({length:120},(_,i)=>({sampledAt:'2026-01-01T'+String(i%24).padStart(2,'0')+':'+String(i%60).padStart(2,'0')+':00',value:100+i}));
        require('../helpers/canonical-historian-fixture')(db,{batchId:Number(bid),processCode:'needle_coke',fieldCode:FC,readings});
        db.prepare(`INSERT INTO task_field_mappings (task_id, target_field_category, original_field_code, original_field_name, desensitized_value, strategy_type, strategy_params_json) VALUES (?,?,?,?,?,?,?)`)
          .run(taskId, 'process', FC, 'S46字段', 'F_s46', 'P2_AFFINE', JSON.stringify({ a, b, epsilon: 0 }));

        // 本地：原值
        const local = toolReg.executeTool('hist_stats', { field: FC }, { taskId, isLocalProvider: true });
        assert(local.ok && local.result.space === 'real', `本地应返回真实空间，实为 ${JSON.stringify(local)}`);
        const realP50 = local.result.p50;

        // 云端：用实际外发代号反查当前任务字段，经 a·x+b 脱敏。
        const { projectOutboundIdentityPayload } = require(path.join(R, 'dist/services/outbound/outbound-identity-projection'));
        const alias = projectOutboundIdentityPayload(taskId, { field_code: FC }).field_code;
        const cloudContext = { taskId, isLocalProvider: false, allowedEvidenceFieldCodes: [alias] };
        const cloud = toolReg.executeTool('hist_stats', { field: alias }, cloudContext);
        assert(cloud.ok && cloud.result.space === 'desensitized', `云端应脱敏，实为 ${JSON.stringify(cloud)}`);
        assertEq(cloud.result.field, alias, '回灌结果沿用出境别名');
        assert(!toolReg.executeTool('hist_stats', { field: FC }, cloudContext).ok, '云端不得使用本地真实字段码');
        assert(!toolReg.executeTool('hist_stats', { field: alias }, { ...cloudContext, allowedEvidenceFieldCodes: [] }).ok, '未登记别名不得查询');
        const expected = a * realP50 + b;
        assert(Math.abs(cloud.result.p50 - expected) < 1e-3, `云端 p50 应=${expected}（a·${realP50}+b），实为 ${cloud.result.p50}`);
        // 云端值绝不等于真实值（已变换）
        assert(Math.abs(cloud.result.p50 - realP50) > 1e-6, '云端脱敏值不得等于真实值');
      });

      // S46-4: hist_stats 无干净脱敏映射的字段 → 拒绝外发（保守不泄漏），不回退原值
      await t('S46-4 hist_stats 无脱敏映射的字段云端拒绝外发（不泄漏真实统计）', () => {
        const FC = 's46_nomap_field';
        const bid = db.prepare(`INSERT INTO historian_import_batches (file_name, file_sha256, status) VALUES ('s46b.csv','s46bsha','confirmed')`).run().lastInsertRowid;
        graphRepo.upsertField({field_code:FC,field_name:'S46未映射字段',field_category:'process'});
        const readings=Array.from({length:120},(_,i)=>({sampledAt:'2026-02-01T'+String(i%24).padStart(2,'0')+':'+String(i%60).padStart(2,'0')+':00',value:50+i}));
        require('../helpers/canonical-historian-fixture')(db,{batchId:Number(bid),processCode:'needle_coke',fieldCode:FC,readings});
        // 无 task_field_mappings 行 → desensitizeFieldValue 返回 null
        const cloud = toolReg.executeTool('hist_stats', { field: FC }, { taskId: 123456, isLocalProvider: false });
        assert(!cloud.ok, `无脱敏映射字段云端应拒绝（保守不泄漏），实为 ${JSON.stringify(cloud)}`);
      });

      // S46-5: unknown tool 优雅报错（降级哲学，不抛异常）
      await t('S46-5 未知工具优雅报错', () => {
        const r = toolReg.executeTool('definitely_not_a_tool', {}, { taskId: 1, isLocalProvider: true });
        assert(!r.ok && typeof r.error === 'string', `未知工具应返回 {ok:false,error}，实为 ${JSON.stringify(r)}`);
      });

      // S46-6: 协议解析 parseToolRequests（带围栏 / 不带 / 非工具响应）
      if (extSvc && typeof extSvc.parseToolRequests === 'function') {
        await t('S46-6 parseToolRequests 解析 tool_requests（围栏/裸 JSON/非工具响应）', () => {
          const a = extSvc.parseToolRequests('```json\n{"tool_requests":[{"tool":"hist_stats","args":{"field":"x"}}]}\n```');
          assert(Array.isArray(a) && a.length === 1 && a[0].tool === 'hist_stats', `围栏 JSON 应解析出 1 个请求，实为 ${JSON.stringify(a)}`);
          const b = extSvc.parseToolRequests('我需要核实数据 {"tool_requests":[{"tool":"unit_convert","args":{"value":1,"from":"MPa","to":"kPa"}}]} 谢谢');
          assert(Array.isArray(b) && b.length === 1 && b[0].tool === 'unit_convert', `前导文字 + JSON 应解析，实为 ${JSON.stringify(b)}`);
          const c = extSvc.parseToolRequests('{"recommendations":[{"id":"REC-001"}]}');
          assert(c === null, `最终答案（无 tool_requests）应返回 null，实为 ${JSON.stringify(c)}`);
        });
      } else {
        skip('S46-6 externalModelCallService.parseToolRequests 不可用，跳过协议解析测试');
      }
    }
  }

}

module.exports = { run };

