'use strict';

/*
 * V6.6 G1 · TC66-GRAPH-VIZ-1：不确定性上图的服务端投影与视觉契约。
 *
 * 冻结契约见 docs/工艺图谱可视化增强方案.md §9。本门守的是**能力**不是实现：
 *
 *  · S1 防恒真护栏先跑——夹具里三个字段的**原始区间宽度必须完全相同、量程必须
 *    不同**。这一条不成立，则 S2 的"三态各归其位"无论实现对错都可能碰巧通过。
 *  · S2 三态由归一化决定：把归一化摘掉（改成除以常数或直接用原始宽度）后，
 *    三个字段必然坍缩成同一态，S2 转红。
 *  · S3–S5 是"不许编"三条：无区间不得画成窄区间、无预测不得臆造点估计、
 *    单位/量程不可证时必须失效关闭。
 *  · S6 OOD 是运行级、且超域不得给绿色；S7 资格期 OOD 率不得冒充本工况判定。
 *  · S8 血缘：台账优先于可被覆盖的预测缓存；晚于快照的缓存必须自曝。
 *  · S9 走真实 graph:getDataOverlay，ACL 拒绝时一个不确定性字节都不得出去。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, ipcMain } = require('electron');

app.whenReady().then(() => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v66-g1-'));
  let database;
  let passed = 0;
  const tc = (id, description, fn) => {
    fn();
    passed += 1;
    console.log(`${id} PASS ${description}`);
  };
  try {
    app.setPath('userData', dir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'g1.db'));
    const db = database.getDatabase();
    const graph = require(path.join(root, 'dist', 'repositories', 'graph-repository')).graphRepository;
    const svc = require(path.join(root, 'dist', 'services', 'graph-data-overlay-service')).graphDataOverlayService;
    const now = '2026-09-01T00:00:00.000Z';

    db.prepare(`INSERT INTO production_batches (id,process_code,batch_type,batch_no,status,data_quality_grade,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?)`).run('g1-batch', 'G1P', 'process', 'G1-001', 'confirmed', 'A', now, now);
    const addTask = (code) => Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_status,creator_name,target_summary,process_code,production_batch_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(code, code, 'current_optimization', 'feedback_completed', 'g1', 'g1', 'G1P', 'g1-batch', now, now).lastInsertRowid);
    const mainTask = addTask('g1-main');
    const bareTask = addTask('g1-bare');          // 完全没有任何预测记录的对照任务

    const structure = new Map();
    for (const taskId of [mainTask, bareTask]) {
      const area = Number(db.prepare('INSERT INTO task_device_areas(task_id,area_code,area_name,area_index)VALUES(?,?,?,?)').run(taskId, `A${taskId}`, 'A', 1).lastInsertRowid);
      const stage = Number(db.prepare('INSERT INTO task_process_stages(task_id,task_device_area_id,stage_code,stage_name,stage_index)VALUES(?,?,?,?,?)').run(taskId, area, `S${taskId}`, 'S', 1).lastInsertRowid);
      const unit = Number(db.prepare('INSERT INTO task_process_units(task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index)VALUES(?,?,?,?,?,?)').run(taskId, stage, `U${taskId}`, 'U', 'unit', 1).lastInsertRowid);
      structure.set(taskId, { stage, unit });
    }

    // 字段：三个"可归一化"的目标共用同一个单位族，量程刻意拉开三个数量级。
    const defineField = (code, name, unit, role, quantity, rangeMin, rangeMax) => {
      graph.upsertField({ field_code: code, field_name: name, unit, variable_role: role });
      db.prepare(`UPDATE field_dictionary SET canonical_unit=?,quantity_kind=?,decision_role=?,instrument_role='PV',
        mapping_status='APPROVED',mapping_confidence=1,safe_range_min=?,safe_range_max=? WHERE field_code=?`)
        .run(unit, quantity, role, rangeMin, rangeMax, code);
    };
    defineField('g1_narrow', '窄区间目标', '%', 'QV', 'COMPOSITION', 0, 100);   // span 100 → 0.4/100 = 0.4%
    defineField('g1_wide', '宽区间目标', '%', 'QV', 'COMPOSITION', 0, 1);       // span 1   → 0.4/1   = 40%
    defineField('g1_overflow', '超量程目标', '%', 'QV', 'COMPOSITION', 0, 0.2); // span 0.2 → 0.4/0.2 = 200%
    defineField('g1_norange', '无量程目标', '%', 'QV', 'COMPOSITION', null, null);
    defineField('g1_point', '仅点估计目标', '%', 'QV', 'COMPOSITION', 0, 100);
    defineField('g1_absent', '无预测目标', '%', 'QV', 'COMPOSITION', 0, 100);
    // 单位不可换算：字典单位与观测单位是两个不同量纲，必须失效关闭而不是硬除。
    defineField('g1_unitclash', '单位冲突目标', 'kPa', 'QV', 'PRESSURE', 0, 100);

    const nodeOf = {};
    for (const [code, label] of [
      ['g1_narrow', '窄'], ['g1_wide', '宽'], ['g1_overflow', '溢'], ['g1_norange', '无量程'],
      ['g1_point', '点'], ['g1_absent', '缺'], ['g1_unitclash', '单位'],
    ]) {
      const node = graph.addNode({ displayName: `G1-${label}`, nodeType: 'unit', processCode: 'G1P' });
      graph.bindMetric({ node_id: node.node_id, field_code: code });
      db.prepare('UPDATE cp_graph_nodes SET linked_field_code=? WHERE node_id=?').run(code, node.node_id);
      nodeOf[code] = node.node_id;
    }

    const metric = (taskId, code, value, unit) => db.prepare(`INSERT INTO task_process_metric_values
      (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,actual_value,unit,sampled_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(taskId, structure.get(taskId).stage, structure.get(taskId).unit, code, code, value, unit, now);
    for (const code of ['g1_narrow', 'g1_wide', 'g1_overflow', 'g1_norange', 'g1_point', 'g1_absent']) {
      metric(mainTask, code, 0.5, '%');
      metric(bareTask, code, 0.5, '%');
    }
    metric(mainTask, 'g1_unitclash', 0.5, '%');   // 观测单位 % vs 字典单位 kPa → 不可换算

    db.prepare(`INSERT INTO model_training_runs
      (id,process_code,source_type,training_run_id,dataset_snapshot_json,dataset_sha256,
       training_metrics_json,validation_json,artifact_paths_json,status,created_by_name,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(9001, 'G1P', 'LOCAL_TRAINING', 'g1-run', '{}', 'g1-dataset-sha', '{}', '{}', '{}', 'validated', 'g1', now);
    db.prepare(`INSERT INTO ml_model_registry
      (id,model_version,process_code,training_run_evidence_id,training_run_id,dataset_sha256,evidence_sha256,
       training_metrics_json,validation_json,artifact_paths_json,status,created_by_name,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(1, 'g1-v1', 'G1P', 9001, 'g1-run', 'g1-dataset-sha', 'g1-evidence-sha', '{}', '{}', '{}', 'active', 'g1', now);

    // ── 预测台账：三个字段的**原始区间宽度完全相同（0.4）**，量程不同。
    const obs = (id, code, value, low, high) => db.prepare(`INSERT INTO prediction_observations
      (id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,predicted_lower,predicted_upper,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id, 1, mainTask, 'g1-batch', code, value, low, high, now);
    obs('g1-obs-narrow', 'g1_narrow', 0.5, 0.3, 0.7);
    obs('g1-obs-wide', 'g1_wide', 0.5, 0.3, 0.7);
    obs('g1-obs-overflow', 'g1_overflow', 0.5, 0.3, 0.7);
    obs('g1-obs-norange', 'g1_norange', 0.5, 0.3, 0.7);
    obs('g1-obs-unitclash', 'g1_unitclash', 0.5, 0.3, 0.7);

    // ── 预测缓存：只覆盖台账没有的字段；OOD 为超域，且 conformal 优先于分位数。
    const predictionJson = JSON.stringify({
      predictions: [
        { field_code: 'g1_point', predicted_value: 0.5 },                                    // 只有点估计
        { field_code: 'g1_narrow', predicted_value: 9.9, conf_lo: 9, conf_hi: 10 },           // 台账优先，本行必须不生效
      ],
      ood_status: 'out_of_dist',
      ood_score: 0.83,
      uncertainty_decision: 'DEGRADED',
      abstained: false,
      abstain_reasons: ['WIDE_INTERVAL'],
    });
    db.prepare(`INSERT INTO ml_prediction_results (task_id,prediction_json,model_version,computed_at)
      VALUES (?,?,?,?)`).run(mainTask, predictionJson, 'g1-model-v1', '2026-08-31T00:00:00.000Z');

    const insertSnapshot = (id, taskId, refs, evidenceExtra) => db.prepare(`INSERT INTO production_evidence_snapshots
      (id,task_id,batch_id,evidence_status,data_grade,evidence_json,created_at,derivation_source)
      VALUES (?,?,?,?,?,?,?,?)`).run(id, taskId, 'g1-batch', 'CONDITIONAL', 'A',
        JSON.stringify(Object.assign({ refs }, evidenceExtra)), now, 'SERVER_DB_FACTS');
    insertSnapshot('g1-snap', mainTask, {}, {
      model_refs: [{
        model_registry_id: 1,
        model_version: 'g1-v1',
        task_evidence_ids: ['g1-obs-narrow', 'g1-obs-wide', 'g1-obs-overflow', 'g1-obs-norange', 'g1-obs-unitclash'],
      }],
      consumer_refs: {
        evidence_gate: {
          // 资格期 OOD 率：与运行级 out_of_dist 刻意相反，用来证明两者没有被混成一个结论。
          ood: { status: 'IN_DOMAIN', refs: [{ observed_ood_rate: 0.02, max_ood_rate: 0.05, model_registry_id: 1, qualification_status: 'QUALIFIED', source: 'model_qualifications.ood_metrics_json' }] },
        },
      },
    });
    insertSnapshot('g1-snap-bare', bareTask, {}, {});
    // 未被 model_refs 钉住的台账行 + 晚于快照的预测缓存，都必须自曝血缘。
    const laterTask = addTask('g1-later');
    db.prepare('INSERT INTO task_device_areas(task_id,area_code,area_name,area_index)VALUES(?,?,?,?)').run(laterTask, 'AL', 'A', 1);
    obsFor(laterTask);
    function obsFor(taskId) {
      db.prepare(`INSERT INTO prediction_observations
        (id,model_registry_id,task_id,batch_id,target_field_code,predicted_value,predicted_lower,predicted_upper,created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run('g1-obs-unpinned', 1, taskId, 'g1-batch', 'g1_narrow', 0.5, 0.3, 0.7, now);
      db.prepare(`INSERT INTO ml_prediction_results (task_id,prediction_json,model_version,computed_at)
        VALUES (?,?,?,?)`).run(taskId, JSON.stringify({ predictions: [], ood_status: 'in_dist' }), 'g1-model-v1', '2026-09-02T00:00:00.000Z');
    }
    insertSnapshot('g1-snap-later', laterTask, {}, {});

    const overlay = svc.get('g1-snap');
    const slotOf = (code) => {
      const node = overlay.nodes.find(item => item.node_id === nodeOf[code]);
      return node.metric_slots.find(slot => slot.field_code === code);
    };
    const uqOf = (code) => slotOf(code).uncertainty;

    tc('TC66-G1-S1', '防恒真护栏：三个分档字段的原始区间宽度相同、量程互不相同', () => {
      const widths = ['g1_narrow', 'g1_wide', 'g1_overflow'].map(code => {
        const u = uqOf(code);
        return Number((u.interval_high - u.interval_low).toPrecision(12));
      });
      assert.strictEqual(new Set(widths).size, 1, '原始宽度必须完全相同，否则 S2 可能靠原始宽度碰巧通过');
      const spans = ['g1_narrow', 'g1_wide', 'g1_overflow'].map(code => {
        const u = uqOf(code);
        return Number((u.range_high - u.range_low).toPrecision(12));
      });
      assert.strictEqual(new Set(spans).size, 3, '量程必须互不相同');
    });

    tc('TC66-G1-S2', '三态由「宽度 ÷ 字段量程」决定，同一原始宽度分到三个不同状态', () => {
      assert.strictEqual(uqOf('g1_narrow').state, 'INTERVAL_NARROW');
      assert.strictEqual(uqOf('g1_wide').state, 'INTERVAL_WIDE');
      assert.strictEqual(uqOf('g1_overflow').state, 'INTERVAL_WIDER_THAN_RANGE');
      assert.strictEqual(Number(uqOf('g1_narrow').normalized_width.toPrecision(6)), 0.004);
      assert.strictEqual(Number(uqOf('g1_wide').normalized_width.toPrecision(6)), 0.4);
      assert.strictEqual(Number(uqOf('g1_overflow').normalized_width.toPrecision(6)), 2);
      // >1 原样输出，不夹到 1——夹掉就看不出"区间比量程还宽"。
      assert(uqOf('g1_overflow').normalized_width > 1);
      for (const code of ['g1_narrow', 'g1_wide', 'g1_overflow']) {
        assert.strictEqual(uqOf(code).normalization_status, 'AVAILABLE');
        assert.strictEqual(uqOf(code).normalization_basis, 'FIELD_SAFE_RANGE');
      }
    });

    tc('TC66-G1-S3', '只有点估计时不得伪装成窄区间', () => {
      const u = uqOf('g1_point');
      assert.strictEqual(u.state, 'POINT_ESTIMATE_ONLY');
      assert.strictEqual(u.interval_low, null);
      assert.strictEqual(u.interval_high, null);
      assert.strictEqual(u.normalized_width, null);
      assert.strictEqual(u.normalization_status, 'NO_INTERVAL');
      assert.strictEqual(u.interval_source, 'ML_POINT_ESTIMATE');
      assert.strictEqual(u.predicted_value, 0.5);
    });

    tc('TC66-G1-S4', '无预测的字段一律 NO_PREDICTION，且不臆造点估计', () => {
      const u = uqOf('g1_absent');
      assert.strictEqual(u.state, 'NO_PREDICTION');
      assert.strictEqual(u.predicted_value, null);
      assert.strictEqual(u.interval_source, null);
      assert.strictEqual(u.ood_applies, false, '没有预测的槽位不得承接运行级 OOD 结论');
      // 观测事实仍在，不能被不确定性层连坐清空。
      assert.strictEqual(slotOf('g1_absent').value, 0.5);
    });

    tc('TC66-G1-S5', '量程缺失与单位不可换算都失效关闭，不硬除出一个可比的数', () => {
      const noRange = uqOf('g1_norange');
      assert.strictEqual(noRange.state, 'NOT_NORMALIZABLE');
      assert.strictEqual(noRange.normalization_status, 'RANGE_UNAVAILABLE');
      assert.strictEqual(noRange.normalized_width, null);
      // 区间本身仍如实给出，只是不参与跨字段比较。
      assert.strictEqual(noRange.interval_low, 0.3);
      const clash = uqOf('g1_unitclash');
      assert.strictEqual(clash.state, 'NOT_NORMALIZABLE');
      assert.strictEqual(clash.normalization_status, 'BLOCKED_UNIT_MISMATCH');
      assert.strictEqual(clash.normalized_width, null);
    });

    tc('TC66-G1-S6', 'OOD 是运行级属性，超域时逐槽位可判且不落到无预测槽位', () => {
      const runtime = overlay.uncertainty_context.runtime;
      assert.strictEqual(runtime.status, 'AVAILABLE');
      assert.strictEqual(runtime.ood_status, 'OUT_OF_DOMAIN', 'out_of_dist 必须归一到 OUT_OF_DOMAIN');
      assert.strictEqual(runtime.uncertainty_decision, 'DEGRADED');
      assert.deepStrictEqual(runtime.abstain_reasons, ['WIDE_INTERVAL']);
      for (const code of ['g1_narrow', 'g1_wide', 'g1_point']) {
        assert.strictEqual(uqOf(code).ood_applies, true);
      }
      assert.strictEqual(uqOf('g1_absent').ood_applies, false);
    });

    tc('TC66-G1-S7', '快照内的模型资格 OOD 率与本次运行 OOD 分开投影，不合并成一个结论', () => {
      const qualification = overlay.uncertainty_context.model_qualification;
      assert.strictEqual(qualification.scope, 'MODEL_QUALIFICATION_NOT_THIS_RUN');
      assert.strictEqual(qualification.status, 'IN_DOMAIN');
      assert.strictEqual(qualification.observed_ood_rate, 0.02);
      // 两者刻意相反：合并过就不可能同时成立。
      assert.notStrictEqual(qualification.status, overlay.uncertainty_context.runtime.ood_status);
    });

    tc('TC66-G1-S8', '血缘：台账优先于可被覆盖的预测缓存，且钉定与否如实标注', () => {
      const narrow = uqOf('g1_narrow');
      assert.strictEqual(narrow.interval_source, 'PREDICTION_OBSERVATION');
      assert.strictEqual(narrow.lineage, 'SNAPSHOT_LINEAGE_PINNED');
      // 缓存里同字段的 conf_lo/conf_hi 是 9~10，若被它覆盖，归一化会变成 0.01 而不是 0.004。
      assert.strictEqual(narrow.interval_low, 0.3);
      assert.strictEqual(uqOf('g1_point').lineage, 'TASK_SCOPED_NOT_PINNED');
      assert(overlay.uncertainty_context.pinned_evidence_ids.includes('g1-obs-narrow'));

      const later = svc.get('g1-snap-later');
      const laterCodes = later.diagnostics.map(item => item.code);
      assert(laterCodes.includes('PREDICTION_AFTER_SNAPSHOT'), '晚于快照的预测缓存必须自曝');
      assert(laterCodes.includes('PREDICTION_OBSERVATION_NOT_PINNED_BY_SNAPSHOT'), '未被钉定的台账行必须自曝');
      assert.strictEqual(later.uncertainty_context.runtime.lineage, 'PREDICTION_AFTER_SNAPSHOT');
    });

    tc('TC66-G1-S9', 'ML 离线/无预测记录时整图正常渲染，全部灰显且给出诊断码', () => {
      const bare = svc.get('g1-snap-bare');
      assert.strictEqual(bare.available, true, '没有预测不等于叠加不可用');
      assert.strictEqual(bare.uncertainty_context.available, false);
      assert.strictEqual(bare.uncertainty_context.predicted_field_count, 0);
      assert.strictEqual(bare.uncertainty_context.runtime.status, 'NO_PREDICTION_RECORD');
      assert.strictEqual(bare.uncertainty_context.runtime.ood_status, null, '没有预测就没有 OOD 结论，不得默认成 IN_DOMAIN');
      assert(bare.diagnostics.some(item => item.code === 'ML_PREDICTION_RECORD_ABSENT'));
      for (const node of bare.nodes) {
        for (const slot of node.metric_slots) {
          assert.strictEqual(slot.uncertainty.state, 'NO_PREDICTION');
          assert.strictEqual(slot.uncertainty.predicted_value, null);
        }
      }
      // 观测事实照常投影，图不空。
      assert(bare.nodes.some(node => node.metric_slots.some(slot => slot.value != null)));
    });

    tc('TC66-G1-S10', '不确定性只经 graph:getDataOverlay 出口；ACL 拒绝时一个字节都不外泄', () => {
      const handlers = new Map();
      const originalHandle = ipcMain.handle;
      try {
        ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
        const accessError = new Error('denied');
        accessError.errorCode = 'ENTITY_ACCESS_DENIED';
        require(path.join(root, 'dist', 'main', 'ipc', 'graph')).registerGraphHandlers({
          assertEntityAccess: () => { throw accessError; },
          currentUser: () => ({ id: 99, username: 'denied', display_name: 'Denied', role: 'operator' }),
        });
      } finally {
        ipcMain.handle = originalHandle;
      }
      const denied = handlers.get('graph:getDataOverlay')({}, { snapshot_id: 'g1-snap' });
      assert.strictEqual(denied.ok, false);
      assert.strictEqual(denied.errorCode, 'ENTITY_ACCESS_DENIED');
      assert(!JSON.stringify(denied).includes('uncertainty'), '拒绝响应不得携带任何不确定性投影');
      // 未新建 IPC：不确定性没有自己的通道。
      assert(![...handlers.keys()].some(channel => /uncertain/i.test(channel)));
    });

    tc('TC66-G1-S11', '视觉分档阈值与归一化基准随投影一起公开，不藏在渲染层', () => {
      assert.strictEqual(overlay.uncertainty_context.narrow_normalized_width, 0.10);
      assert.strictEqual(overlay.uncertainty_context.normalization_basis, 'FIELD_SAFE_RANGE');
      assert(String(overlay.uncertainty_context.declaration).includes('不是覆盖率保证'));
    });

    console.log(`TC66-GRAPH-VIZ-1 ${passed}/11 passed`);
    if (passed !== 11) throw new Error(`期望 11 项，实到 ${passed}`);
  } finally {
    try { database && database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => { console.error(error); app.exit(1); });
