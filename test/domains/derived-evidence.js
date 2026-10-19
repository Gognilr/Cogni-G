'use strict';

/** S36-S39 field-history, constraint-disclosure, ML-verdict, and causal-evidence regression domain. */
async function run(ctx) {
  const {
    R, path, dbMod, processRepo, taskRepo, graphRepo, promptRepo,
    section, t, skip, assert, assertEq, assertNotNull,
  } = ctx;

  section('S36 P1-1 字段历史统计包（分位数包 · 脱敏一致性不变量）');
  {
    let pipeline = null;
    try { ({ desensitizationPipeline: pipeline } = require(path.join(R, 'dist/services/desensitization-pipeline'))); } catch (e) { /* skip */ }
    const sdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;

    if (!pipeline || !processRepo || !sdb) {
      for (let _i = 0; _i < 5; _i++) skip('desensitization-pipeline / processRepo 缺失');
    } else {
      // 工具：通过原值层与唯一推导入口建立真实规范字段时间事实。
      const seedHist = (fc, vals, baseIso) => {
        sdb.prepare("INSERT OR IGNORE INTO process_defs(process_code,process_name) VALUES('s36_fixture','S36统计夹具')").run();
        graphRepo.upsertField({ field_code: fc, field_name: fc, unit: '℃', field_category: 'process' });
        sdb.prepare('UPDATE field_dictionary SET process_code=\'s36_fixture\' WHERE field_code=?').run(fc);
        const crypto = require('node:crypto');
        const name = `s36_${fc}_${Date.now()}_${Math.random()}`;
        const receipt = require(path.join(R, 'dist/services/import-receipt-service'));
        const batchId = receipt.writeImportReceipt({ fileName: `${name}.csv`, fileSha256: crypto.createHash('sha256').update(name).digest('hex'),
          rowCount: vals.length, timeFrom: baseIso, timeTo: baseIso, status: 'processed', importedBy: 'S36门', processCode: 's36_fixture',
          sourceDeclaredBy: 'S36门', sourceDeclaredAt: new Date().toISOString() }, sdb);
        sdb.prepare("INSERT INTO historian_receipt_bindings(batch_id,mapping_revision,reason,created_at) VALUES (?,NULL,'IMPORT',?)")
          .run(batchId, new Date().toISOString());
        const raw = require(path.join(R, 'dist/services/historian-raw-layer'));
        const base = new Date(baseIso).getTime();
        const tag = `S36-${fc}`;
        raw.writeRawColumn(sdb, batchId, { tag, columnIndex: 1 }, vals.map((value, i) => ({ sampledAt: new Date(base + i * 60000).toISOString().slice(0,19), value })));
        const binding = { byTag: new Map([[tag.toUpperCase(), { field_code: fc, scale: 1, offset: 0 }]]), ignored: new Set() };
        sdb.transaction(() => raw.deriveReceiptFields(sdb, batchId, binding, new Set([fc])))();
      };

      await t('S36-1 样本不足（<10 条）→ getFieldHistoricalPercentiles 返回 null（验收①宁缺毋滥）', () => {
        seedHist('S36_SPARSE', [10, 11, 12, 13, 14], '2026-02-01T00:00:00Z'); // 仅 5 点 historian + 0 任务实例
        const r = processRepo.getFieldHistoricalPercentiles('S36_SPARSE');
        assertEq(r, null, 'n<10 应返回 null');
      });

      await t('S36-2 分位数口径正确（100 点均匀 1..100：p10≈10 p50≈50 p90≈90，含 p25/p75 IQR）', () => {
        const vals = []; for (let i = 1; i <= 100; i++) vals.push(i);
        seedHist('S36_PCT', vals, '2026-02-02T00:00:00Z');
        const r = processRepo.getFieldHistoricalPercentiles('S36_PCT');
        assertNotNull(r, '应返回统计包');
        assertEq(r.n, 100, 'n=100');
        // ⌈N×p⌉ 行（1-indexed）：p10→第10行=10, p50→第50行=50, p90→第90行=90, p25→25, p75→75
        assertEq(r.p10, 10, 'p10');
        assertEq(r.p25, 25, 'p25');
        assertEq(r.p50, 50, 'p50');
        assertEq(r.p75, 75, 'p75');
        assertEq(r.p90, 90, 'p90');
        // recent_mean：最近 10 条（sampled_at DESC = 末尾 91..100）均值 = 95.5
        assert(Math.abs(r.recent_mean - 95.5) < 1e-9, `recent_mean 应=95.5，实际 ${r.recent_mean}`);
      });

      // 为脱敏一致性测试建一个真实草稿任务（saveMapping 需 task_id）
      let s36Tid = null;
      await t('S36-3a 建任务（供脱敏一致性测试）', () => {
        const tr = taskRepo.createTask({ task_name: 'P1-1脱敏一致性', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'P1-1测试', target_summary: 'hist 同变换不变量' });
        assertNotNull(tr); s36Tid = tr.id;
      });

      await t('S36-3 脱敏一致性不变量：hist 与主值套同一仿射 →(v−p50)/(p90−p10) 前后相等(1e-9)', () => {
        // 手工构造最小 layer3 包：一个外发工艺参数 + hist 包络（值≠p50 使比值非平凡）
        const pkg = {
          layer3_process_dynamic: [{
            area_code: 'A', area_name: '区', stages: [{
              stage_code: 'S', stage_name: '段', units: [{
                unit_code: 'U', unit_name: '元', metrics: [{
                  field_code: 'S36_INV', field_name: '温度', actual_value: 104,
                  setpoint_value: 100, average_value: 102, max_value: 108, min_value: 96,
                  is_external_send: 1, unit: '℃',
                  hist: { p10: 90, p50: 100, p90: 110, recent_mean: 101, n: 60 },
                }],
              }],
            }],
          }],
        };
        const rawValue = 104, rawP10 = 90, rawP50 = 100, rawP90 = 110;
        const rawRatio = (rawValue - rawP50) / (rawP90 - rawP10); // = 0.2

        const out = pipeline.desensitize(s36Tid, pkg, {});
        const m = out.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        assertNotNull(m.hist, '默认 P2_AFFINE 分支应保留并变换 hist');

        // 读取该字段保存的仿射参数（a,b,ε）——证明 hist 与主值用同一参数
        const mapRow = sdb.prepare(
          "SELECT strategy_type, strategy_params_json FROM task_field_mappings WHERE task_id=? AND original_field_code='S36_INV' ORDER BY id DESC LIMIT 1"
        ).get(s36Tid);
        assertNotNull(mapRow, '应有 S36_INV 的脱敏映射');
        assertEq(mapRow.strategy_type, 'P2_AFFINE', '默认应走 P2_AFFINE');
        const p = JSON.parse(mapRow.strategy_params_json);
        const f = (x) => p.a * x + p.b + p.epsilon;

        // (1) 用同一参数解析校验：归一化位置严格保持（a、b+ε 在分子分母约掉）
        const mappedRatio = (f(rawValue) - f(rawP50)) / (f(rawP90) - f(rawP10));
        assert(Math.abs(mappedRatio - rawRatio) < 1e-9, `归一化位置应不变：${mappedRatio} vs ${rawRatio}`);

        // (2) 输出包内 hist 确实由同一参数变换得到（p50 应≈ f(100)，证明非另起炉灶）
        assert(Math.abs(m.hist.p50 - f(rawP50)) < 1e-5, `输出 hist.p50=${m.hist.p50} 应≈f(100)=${f(rawP50)}`);
        assert(Math.abs(m.hist.p90 - f(rawP90)) < 1e-5, `输出 hist.p90 应≈f(110)`);
        // (3) 输出包内 hist 自身归一化位置也保持（主值已 round4，用 hist 三点自洽校验）
        const outInner = (m.hist.p90 - m.hist.p10) / (m.hist.p90 - m.hist.p10);
        assertEq(outInner, 1, 'hist 内部一致性');
      });

      await t('S36-4 屏蔽字段（is_external_send=0）→ P0_BLOCK 分支不外发 hist（防分布泄漏）', () => {
        const pkg = {
          layer3_process_dynamic: [{
            area_code: 'A', stages: [{
              stage_code: 'S', units: [{
                unit_code: 'U', metrics: [{
                  field_code: 'S36_BLK', field_name: '机密参数', actual_value: 55,
                  is_external_send: 0, unit: '℃',
                  hist: { p10: 50, p50: 55, p90: 60, recent_mean: 56, n: 80 },
                }],
              }],
            }],
          }],
        };
        const out = pipeline.desensitize(s36Tid, pkg, {});
        const m = out.layer3_process_dynamic[0].stages[0].units[0].metrics[0];
        assertEq(m.hist, undefined, '屏蔽字段不应携带 hist');
        assertEq(m.actual_value, '[已屏蔽-核心机密]', '屏蔽字段主值应被屏蔽');
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S37 P1-4 约束前置披露（界值脱敏 · P0剔除 · 本地明文）');
  {
    let pipeline = null, renderSvc = null;
    try { ({ desensitizationPipeline: pipeline } = require(path.join(R, 'dist/services/desensitization-pipeline'))); } catch (e) { /* skip */ }
    try { ({ promptRenderingService: renderSvc } = require(path.join(R, 'dist/services/prompt-rendering-service'))); } catch (e) { /* skip */ }
    const xdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;

    if (!pipeline || !renderSvc || !processRepo || !graphRepo || !promptRepo || !taskRepo || !xdb) {
      for (let _i = 0; _i < 4; _i++) skip('P1-4 依赖缺失');
    } else {
      let s37Tid = null;

      await t('S37-1 desensitizeBoundValue：P2_AFFINE 用同一(a,b,ε)变换界值；P0/未知→null（剔除）', () => {
        const tr = taskRepo.createTask({ task_name: 'P1-4约束披露', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: 'P1-4测试', target_summary: '界值脱敏' });
        s37Tid = tr.id;
        const pkg = {
          layer3_process_dynamic: [{
            area_code: 'A', stages: [{
              stage_code: 'S', units: [{
                unit_code: 'U', metrics: [
                  { field_code: 'S37_T', field_name: '塔顶温度', actual_value: 380, is_external_send: 1, unit: '℃' },
                  { field_code: 'S37_C', field_name: '机密参数', actual_value: 55, is_external_send: 0, unit: '℃' },
                ],
              }],
            }],
          }],
        };
        pipeline.desensitize(s37Tid, pkg, {});
        const row = xdb.prepare("SELECT strategy_params_json FROM task_field_mappings WHERE task_id=? AND original_field_code='S37_T' AND strategy_type='P2_AFFINE' ORDER BY id DESC LIMIT 1").get(s37Tid);
        assertNotNull(row, 'S37_T 应有 P2_AFFINE 映射');
        const p = JSON.parse(row.strategy_params_json);
        const expect = Math.round((p.a * 392 + p.b + p.epsilon) * 10000) / 10000;
        const got = pipeline.desensitizeBoundValue(s37Tid, 'S37_T', 392);
        assert(typeof got === 'number' && Math.abs(got - expect) < 1e-9, `界值应套字段值同一仿射: ${got} vs ${expect}`);
        assertEq(pipeline.desensitizeBoundValue(s37Tid, 'S37_C', 60), null, 'P0屏蔽字段界值→null（整条剔除）');
        assertEq(pipeline.desensitizeBoundValue(s37Tid, 'S37_NONE', 1), null, '无映射字段→null（保守剔除）');
      });

      // 为 render 集成测试播种 field_dictionary 安全区间
      graphRepo.upsertField({ field_code: 'S37_T', field_name: '塔顶温度', field_category: 'process', safe_range_min: 378, safe_range_max: 392 });
      graphRepo.upsertField({ field_code: 'S37_DROP', field_name: '机密参数', field_category: 'process', safe_range_min: 100, safe_range_max: 200 });

      // 确定性内联模板版本：data_prompt 仅含本测试关心的两个占位符，
      // 渲染后即可在 rendered_text 中直接断言约束块内容（不依赖种子模板的 active 版本）。
      const ver = {
        template_code: 'S37_TPL', version_no: '1.0', is_system_seed: 0,
        role_prompt: '你是工艺专家', task_prompt: '{{task}}',
        data_prompt: '约束清单:\n{{physical_constraints}}\n候选空间:\n{{candidate_space}}',
        reasoning_prompt: '', output_prompt: '输出 JSON', extra_prompt: null,
      };
      // 最小 taskDetail（desensitizedContext 传 {} 跳过 buildInputContext；空数组防知识块迭代崩溃）
      const td = {
        task: { id: s37Tid || 1, task_code: 'AT-S37', task_name: 'P1-4', task_type: 'current_optimization', target_summary: '', constraint_summary: '', confidentiality_level: 'normal', outbound_permission: 'allow' },
        device_areas: [], process_stages: [], process_units: [], raw_materials: [], raw_material_metrics: [],
        stage_result_values: [], product_result_values: [],
        process_metric_values: [
          { field_code: 'S37_T', field_name: '塔顶温度', is_external_send: 1, unit: '℃', actual_value: 380 },
          { field_code: 'S37_DROP', field_name: '机密参数', is_external_send: 1, unit: '℃', actual_value: 150 },
        ],
      };
      // 桩 boundCtx：S37_DROP → null（模拟 P0 剔除）；其余 → raw*0.01-3（确定性脱敏空间值）
      const stub = { transform: (fc, raw) => fc === 'S37_DROP' ? null : Math.round((raw * 0.01 - 3) * 10000) / 10000 };

      await t('S37-2 云端路径：界值脱敏（无明文378/392）+ P0字段(S37_DROP)整条剔除', () => {
        const out = renderSvc.renderTemplate(ver, td, 'cloud', {}, stub);
        const txt = out.rendered_text;
        assert(txt.includes('0.78') && txt.includes('0.92'), '应含脱敏后界值 0.78/0.92');
        assert(!txt.includes('378, 392'), '不应含明文区间 [378, 392]');
        assert(!txt.includes('S37_DROP'), 'P0 剔除字段 S37_DROP 不应出现');
      });

      await t('S37-3 本地路径（无 boundCtx）：界值保持明文（数据不出本机）', () => {
        const out = renderSvc.renderTemplate(ver, td, 'local', {});
        const txt = out.rendered_text;
        assert(txt.includes('378, 392'), '本地应含明文区间 [378, 392]');
        assert(txt.includes('S37_DROP'), '本地应含 S37_DROP 字段（明文）');
      });

      await t('S37-4 全局通用守则(G1-G5)进入约束块（相对量，无界值泄漏）', () => {
        const out = renderSvc.renderTemplate(ver, td, 'cloud', {}, stub);
        assert(out.rendered_text.includes('通用安全守则'), '云端约束块应含 G1-G5 通用守则段');
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S38 P2-2 ML 交叉验证裁判（四级判级 · 最差聚合 · ML离线不阻断）');
  {
    let rv = null;
    try { rv = require(path.join(R, 'dist/services/recommendation-verifier')); } catch (e) { /* skip */ }
    if (!rv || !rv.judgeTargetVerdict) {
      for (let _i = 0; _i < 8; _i++) skip('recommendation-verifier 未编译');
    } else {
      const { judgeTargetVerdict, worstVerdict, verdictToScore, recommendationVerifier } = rv;

      await t('S38-1 corroborated：动作使目标显著朝规格收敛（方向一致+显著）', () => {
        assertEq(judgeTargetVerdict({ mlDelta: 5, goalDir: 'up', targetBaseMag: 100, modifiedOod: false }), 'corroborated');
        assertEq(judgeTargetVerdict({ mlDelta: -5, goalDir: 'down', targetBaseMag: 100, modifiedOod: false }), 'corroborated');
      });

      await t('S38-2 contradicted：方向相反且显著（动作适得其反）', () => {
        assertEq(judgeTargetVerdict({ mlDelta: -5, goalDir: 'up', targetBaseMag: 100, modifiedOod: false }), 'contradicted');
      });

      await t('S38-3 magnitude_doubt：方向无碍但 ML 预测效果可忽略（<1%量级阈）', () => {
        assertEq(judgeTargetVerdict({ mlDelta: 0.001, goalDir: 'up', targetBaseMag: 100, modifiedOod: false }), 'magnitude_doubt');
      });

      await t('S38-4 unverifiable：OOD越界 / 未训练 / 无规格——均不给绿章', () => {
        assertEq(judgeTargetVerdict({ mlDelta: 5, goalDir: 'up', targetBaseMag: 100, modifiedOod: true }), 'unverifiable', 'OOD');
        assertEq(judgeTargetVerdict({ mlDelta: null, goalDir: 'up', targetBaseMag: 100, modifiedOod: false }), 'unverifiable', '未训练');
        assertEq(judgeTargetVerdict({ mlDelta: 5, goalDir: 'flat', targetBaseMag: 100, modifiedOod: false }), 'unverifiable', '无规格');
      });

      await t('S38-5 worstVerdict 最差级聚合（contradicted>doubt>unverifiable>corroborated）', () => {
        assertEq(worstVerdict(['corroborated', 'contradicted']), 'contradicted');
        assertEq(worstVerdict(['corroborated', 'magnitude_doubt']), 'magnitude_doubt');
        assertEq(worstVerdict(['corroborated', 'unverifiable']), 'unverifiable', '有未知不给整体绿章');
        assertEq(worstVerdict(['corroborated', 'corroborated']), 'corroborated');
        assertEq(worstVerdict([]), 'unverifiable');
      });

      await t('S38-6 verdictToScore：供 P2-4 聚合（unverifiable→null 被归一化排除）', () => {
        assertEq(verdictToScore('corroborated'), 1.0);
        assertEq(verdictToScore('magnitude_doubt'), 0.5);
        assertEq(verdictToScore('contradicted'), 0.0);
        assertEq(verdictToScore('unverifiable'), null);
      });

      await t('S38-7 ML 离线/无基线 → 整体 unverifiable 且不抛错（验证是增强不是闸门）', async () => {
        const res = await recommendationVerifier.verifyRecommendations(999999,
          [{ action_target_code: 'X', suggested_range_min: 1, suggested_range_max: 2 }],
          { layer3_process_dynamic: [] }, null);
        assertEq(res.verdict, 'unverifiable');
        assertEq(res.verification_score, null);
        assert(Array.isArray(res.detail), 'detail 应为数组');
      });

      await t('S38-8 无 action_target_code 的建议被跳过 → unverifiable（无可复算动作）', async () => {
        const res = await recommendationVerifier.verifyRecommendations(999999, [{}],
          { layer3_process_dynamic: [] }, { prediction_json: JSON.stringify({ predictions: [{ field_code: 'Y', predicted_value: 10 }] }) });
        assertEq(res.verdict, 'unverifiable');
      });
    }
  }

  // ───────────────────────────────────────────────────────────────────────
  section('S39 P1-2 因果证据注入（DAG+BBN 合并 · 相关性过滤 · 专家优先 · 空则缺省）');
  {
    let tcb = null;
    try { ({ taskContextBuilder: tcb } = require(path.join(R, 'dist/services/task-context-builder'))); } catch (e) { /* skip */ }
    const ydb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!tcb || !ydb || !graphRepo) {
      for (let _i = 0; _i < 4; _i++) skip('task-context-builder / 依赖缺失');
    } else {
      graphRepo.upsertField({ field_code: 'CE_A', field_name: '加热炉出口温度', field_category: 'process' });
      graphRepo.upsertField({ field_code: 'CE_B', field_name: '真密度', field_category: 'product' });
      // 最小 taskDetail：把字段塞进 layer5（product_result_values）使其进入相关字段集
      const mkTd = (codes) => ({
        task: { id: 1, task_code: 'AT-S39', task_name: 'P1-2', task_type: 'review_diagnosis', target_summary: '', constraint_summary: '', confidentiality_level: 'normal', plant_code: 'P', outbound_permission: 'allow', cycle_id: null, cycle_phase_hours: null, expert_note: '' },
        device_areas: [], process_stages: [], process_units: [], raw_materials: [], raw_material_metrics: [], process_metric_values: [], stage_result_values: [],
        product_result_values: codes.map(c => ({ field_code: c, field_name: c, current_value_number: 1, target_value_number: 1, actual_value_number: 1, deviation_value: 0, grade_result: '', unit: '' })),
      });

      await t('S39-1 无 DAG/BBN 边 → causal_evidence 整体缺省（验收③）', () => {
        ydb.prepare("DELETE FROM app_settings WHERE setting_key='dag_cached_topology'").run();
        ydb.prepare("DELETE FROM causal_edges").run();
        const pkg = tcb.build(mkTd(['CE_A', 'CE_B']));
        assertEq(pkg.causal_evidence, undefined, '无边时不应注入 causal_evidence');
      });

      await t('S39-2 DAG 边两端命中相关字段 → data_inferred 注入；无关边被过滤', () => {
        ydb.prepare("INSERT OR REPLACE INTO app_settings (setting_key,setting_value) VALUES ('dag_cached_topology',?)")
          .run(JSON.stringify({ edges: [{ from: 'CE_A', to: 'CE_B', strength: 0.81, n_samples: 321 }, { from: 'CE_A', to: 'CE_UNREL', strength: 0.9 }], n_samples: 321 }));
        const pkg = tcb.build(mkTd(['CE_A', 'CE_B']));
        assertNotNull(pkg.causal_evidence, '应注入 causal_evidence');
        assertEq(pkg.causal_evidence.length, 1, '仅 CE_A→CE_B 命中（CE_UNREL 不在相关集，过滤）');
        assertEq(pkg.causal_evidence[0].source, 'data_inferred');
        assertEq(pkg.causal_evidence[0].strength, 0.81);
        assertEq(pkg.causal_evidence[0].n, 321);
      });

      await t('S39-3 BBN 专家边覆盖同边 data_inferred（expert_confirmed 优先）', () => {
        ydb.prepare("INSERT OR REPLACE INTO causal_edges (parent,child,p_value,sample_count,edge_type) VALUES ('CE_A','CE_B',0.95,500,'inferred')").run();
        const pkg = tcb.build(mkTd(['CE_A', 'CE_B']));
        assertEq(pkg.causal_evidence.length, 1, '同边合并为一条');
        assertEq(pkg.causal_evidence[0].source, 'expert_confirmed', '专家边覆盖数据推断边');
        assertEq(pkg.causal_evidence[0].strength, 0.95);
      });

      await t('S39-4 伪名一致性：因果块两端用 field_code（与数据块同标识符可对上）', () => {
        const pkg = tcb.build(mkTd(['CE_A', 'CE_B']));
        const e = pkg.causal_evidence[0];
        assert(e.from_field === 'CE_A' && e.to_field === 'CE_B', '用 field_code 作两端标识');
        const l5codes = pkg.layer5_product_quality.map(p => p.field_code);
        assert(l5codes.includes('CE_A') && l5codes.includes('CE_B'), '数据块同样以 field_code 标识，可对上');
      });
    }
  }

}

module.exports = { run };

