'use strict';

/** S65 LLM 桩端到端反馈回流/NULL 工艺守门与 S66 黄金批次列名回归领域测试。 */
async function run(ctx) {
  const { R, path, dbMod, taskRepo, graphRepo, TaskStatus, promptRepo, section, t, skip, assert, assertEq, assertNotNull } = ctx;

  section('S65 LLM 桩端到端（反馈回流 plumbing / NULL 工艺安全守门）');
  {
    let emcSvc65 = null, modelCfg65 = null, recRepo65 = null, mlBridge65 = null;
    try { ({ externalModelCallService: emcSvc65 } = require(path.join(R, 'dist/services/external-model-call-service'))); } catch (e) { /* skip */ }
    try { ({ modelConfigService: modelCfg65 } = require(path.join(R, 'dist/services/model-config-service'))); } catch (e) { /* skip */ }
    try { ({ recommendationRepository: recRepo65 } = require(path.join(R, 'dist/repositories/recommendation-repository'))); } catch (e) { /* skip */ }
    try { ({ mlBridgeService: mlBridge65 } = require(path.join(R, 'dist/services/ml-bridge-service'))); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!emcSvc65 || !modelCfg65 || !recRepo65 || !mlBridge65 || !graphRepo || !taskRepo || !promptRepo || !zdb) {
      for (let _i = 0; _i < 3; _i++) skip('S65 依赖缺失');
    } else {
      // ── #6 反馈回流 plumbing（无 LLM/ML）──────────────────────────────────
      await t('S65-1 #6 反馈回流：sample_weight 写入 + 进入可训练任务集 + 特征/标签可构建', () => {
        const PC = 'S65_FB';
        graphRepo.upsertField({ field_code: 's65_feat', field_name: 'S65特征', field_category: 'process', process_code: PC });
        graphRepo.upsertField({ field_code: 's65_label', field_name: 'S65标签', field_category: 'product', process_code: PC });
        const tk = taskRepo.createTask({ task_name: 'S65_FB', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'fb' });
        zdb.prepare("UPDATE analysis_tasks SET process_code=?, task_status='review_completed' WHERE id=?").run(PC, tk.id);
        // 特征经原料指标（无层级 FK 依赖，仅需原料父行）；标签经产品结果（仅 task_id）
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, 's65_rm', 'S65原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, 's65_feat', 'S65特征', 480);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tk.id, 's65_label', 'S65标签', 0.92);
        recRepo65.saveExecutionFeedback({ task_id: tk.id, feedback_user: '自动测试', actual_values_json: JSON.stringify({ s65_label: 0.92 }) });
        recRepo65.updateTaskFeedbackSampleClass(tk.id, 'C', 2.0); // 模拟 completeReview 的权重分层
        // ① sample_weight 已写入执行反馈（trainFromArchived 据此读权重）
        const fbs = recRepo65.getExecutionFeedbacksByTask(tk.id);
        assert(fbs.length >= 1 && Number(fbs[0].sample_weight) === 2.0, `sample_weight 应=2.0，实际 ${fbs[0] && fbs[0].sample_weight}`);
        // ② 任务进入可即时训练集（review_completed）
        assert(taskRepo.listTrainableLiveTasks().some(x => x.id === tk.id), '任务应进入 listTrainableLiveTasks');
        // ③ 特征/标签可构建（回流样本非空）
        const fc = taskRepo.buildFeatureContextForTask(tk.id);
        assert(fc && Object.keys(fc.features).length >= 1 && Object.keys(fc.labels).length >= 1, '应能构建非空特征+标签');
        assert(fc.features.s65_feat === 480 && fc.labels.s65_label === 0.92, '特征/标签值正确');
      });

      // ── #1 NULL 工艺安全守门 E2E（callExternalModel + LLM 桩）─────────────────
      const { startLlmStub } = require(path.join(R, 'test', 'llm-stub-server'));
      // 第二次实际发送故意重放首次回执，验证节点别名受任务隔离。
      let firstTargets;
      const stub = startLlmStub(0, current => (firstTargets ??= current));
      await require('node:events').once(stub.server, 'listening');
      // 注册指向桩的本地 provider（local 走明文、不触 DP/金丝雀/外发确认门）
      const prov = modelCfg65.saveProvider({
        id: 's65_stub', name: 'S65桩', provider_type: 'local', vendor: 'custom',
        endpoint_url: 'http://127.0.0.1:' + stub.server.address().port + '/v1/chat/completions', model_name: 'stub', enabled: true, timeout_ms: 15000,
      });
      // 测试库未种内置提示词模板（内置模板 0 个）→ 自种一个 target_achievement 启用模板 + 激活版本
      if (!promptRepo.getActiveTemplate('target_achievement')) {
        zdb.prepare("INSERT OR IGNORE INTO prompt_templates (template_code, template_name, task_type, model_type, is_default, active_version_no, enabled) VALUES ('S65_TPL','S65测试模板','target_achievement',NULL,1,'1',1)").run();
        zdb.prepare("INSERT INTO prompt_template_versions (template_code, version_no, role_prompt, task_prompt, data_prompt, reasoning_prompt, output_prompt, created_by) VALUES ('S65_TPL','1','你是工艺分析助手','分析任务','{{context}}','逐步推理','仅返回 JSON','test')").run();
      }
      // 单独绑定合成工艺指标；不依赖反馈测试的原料/产品行。
      graphRepo.upsertField({ field_code: 's65_sse', field_name: 'S65模拟量', field_category: 'process',
        process_code: 'S65_FB', variable_role: 'MV', safe_range_min: 0, safe_range_max: 100 });
      graphRepo.addNode({ displayName: 'S65节点', nodeType: 'unit', nodeCode: 'S65-N1', linkedFieldCode: 's65_sse', parentAreaCode: '装置区', parentStageCode: '主工段', processCode: 'S65_FB' });

      await t('S65-2 #1 NULL 工艺任务 callExternalModel → 跳过 ML 预测（不落预测）+ 写审计', async () => {
        const tk = taskRepo.createTask({ task_name: 'S65_NULLPC', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: '验证 NULL 工艺守门' });
        // P1-01：真实模型入口已由队列预推进到 calling_model；夹具也必须遵守状态机前置态，
        // 不再依赖模型服务直接覆写 draft 的历史旁路。
        taskRepo.updateTaskStatus(tk.id, TaskStatus.CALLING_MODEL);
        // process_code 保持 NULL（不设置）
        const auditBefore = zdb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='ML_PREDICT_SKIPPED_NO_PROCESS' AND action_target_id=?").get(tk.id).n;
        await emcSvc65.callExternalModel(tk.id, '自动测试', { forceProviderId: prov.id });
        // ① 守门审计已写（在 LLM 调用前，无论后续成败均成立）
        const auditAfter = zdb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code='ML_PREDICT_SKIPPED_NO_PROCESS' AND action_target_id=?").get(tk.id).n;
        assert(auditAfter > auditBefore, '应写 ML_PREDICT_SKIPPED_NO_PROCESS 审计');
        // ② 未落 ML 预测（NULL 工艺被守门跳过，杜绝落默认工艺 needle_coke 模型）
        const predN = zdb.prepare('SELECT COUNT(*) AS n FROM ml_prediction_results WHERE task_id=?').get(tk.id).n;
        assertEq(predN, 0, 'NULL 工艺任务不应产生 ml_prediction_results');
        assertEq(stub.requestCount, 0, 'NULL 工艺任务不得请求模型');
      });

      await t('S65-3 对照：桩按 SSE 图谱模式返回，callExternalModel 链路联通（建议落库）', async () => {
        function graphTask(name, withHistory = true) {
          const tk = taskRepo.createTask({ task_name: name, task_type: 'target_achievement', task_source: 'manual',
            confidentiality_level: 'normal', creator_name: '自动测试', target_summary: '链路联通' });
          zdb.prepare("UPDATE analysis_tasks SET process_code='S65_FB' WHERE id=?").run(tk.id);
          const area = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,0)')
            .run(tk.id, 'S65-A', '装置区');
          const stage = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,0)')
            .run(tk.id, area.lastInsertRowid, 'S65-S', '主工段');
          const unit = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,0)')
            .run(tk.id, stage.lastInsertRowid, 'S65-N1', 'S65节点', 'reactor');
          // G3 读取 T-2、T-1、T0 三次采样，不以单个 actual_value 替代缺失时序。
          const samples = withHistory ? [49, 49.5, 50] : [null, null, null];
          zdb.prepare(
            'INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, ' +
            'field_code, field_name, actual_value, is_external_send, value_t_minus_2, value_t_minus_1, current_value, sample_interval_mins) ' +
            'VALUES (?,?,?,?,?,50,1,?,?,?,120)'
          ).run(tk.id, stage.lastInsertRowid, unit.lastInsertRowid, 's65_sse', 'S65模拟量', ...samples);
          taskRepo.updateTaskStatus(tk.id, TaskStatus.CALLING_MODEL);
          return tk;
        }
        // 研发库没有合格 ML 模型。只隔离侧车探测，走真实的未使用 ML 分支，不造预测或资格。
        const loaded = mlBridge65.isModelLoadedForProcess;
        mlBridge65.isModelLoadedForProcess = async () => false;
        try {
          const snapshots = zdb.prepare('SELECT snapshot_id, completion_json FROM decision_snapshots WHERE task_id=?');
          const incomplete = graphTask('S65_NO_HISTORY', false);
          const blocked = await emcSvc65.callExternalModel(incomplete.id, '自动测试', { forceProviderId: prov.id });
          assert(!blocked.success && blocked.decision_evidence?.reason_codes.includes('GLOBAL_RULE_INDETERMINATE')
            && blocked.decision_evidence.decision_allowed === false, '缺时序必须在全局规则门阻断');
          assertEq(stub.requestCount, 0, '缺时序不得请求模型');
          assertEq(recRepo65.listRecommendationsByTask(incomplete.id).length, 0, '缺时序不得写入建议');
          assertEq(snapshots.all(incomplete.id).length, 0, '缺时序不得写入决策快照');

          const tk = graphTask('S65_OK');
          const result = await emcSvc65.callExternalModel(tk.id, '自动测试', { forceProviderId: prov.id });
          assert(stub.requestCount >= 1, result.error_message || '桩应至少被调用一次（SSE 链路联通）');
          assert(result.success, result.error_message || '本次图谱回执应通过');
          assertEq(result.decision_evidence.ml_status, 'not_used', '不应伪造 ML 预测');
          assertEq(result.decision_evidence.rule_status, 'passed', '三点时序齐全且在界内，应通过全局规则');
          const recs = recRepo65.listRecommendationsByTask(tk.id);
          assertEq(recs.length, 1, '单条图谱响应必须恰好落一条建议');
          assertEq(result.recommendation_count, recs.length, '回执计数与落库一致');
          assertEq(recs[0].action_target_code, 's65_sse', '还原本任务字段');
          assertEq(recs[0].expert_decision_status, 'pending', '仅待人工决策');
          assert(recs[0].suggested_range_min === null && recs[0].suggested_range_max === null, '不得虚构区间');
          const saved = snapshots.all(tk.id);
          assertEq(saved.length, 1, '只提交一个图谱快照');
          const binding = JSON.parse(saved[0].completion_json).decision_binding;
          assertEq(binding.task_id, tk.id, '绑定当前任务');
          assertEq(binding.snapshot_id, saved[0].snapshot_id, '绑定同次快照');
          assertEq(binding.phase, 'graph', '绑定图谱阶段');
          assertEq(binding.source_mode, 'online_local', '绑定本机来源');
          assertEq(binding.second_rule_status, 'passed', '二道校验通过才可入库');
          assertEq(binding.rows.length, 1, '只绑定实际写入行');
          assertEq(binding.rows[0].recommendation_id, recs[0].id, '绑定最终建议 ID');
          assert(binding.rows[0].manifest_id === null && binding.rows[0].result_sha256 === null, '无资格不生成比选凭证');
          const { readLocalComparisons } = require(path.join(R, 'dist/services/decision-result-binding'));
          assertEq(readLocalComparisons(tk.id, () => {}).length, 0, '无资格不展示比选卡');

          const other = graphTask('S65_REPLAY');
          const before = stub.requestCount;
          const denied = await emcSvc65.callExternalModel(other.id, '自动测试', { forceProviderId: prov.id });
          assert(stub.requestCount > before, '异任务重放须实际经过 SSE');
          assert(!denied.success && denied.decision_evidence?.reason_codes.includes('GRAPH_RESTORATION_FAILED'),
            '异任务节点别名必须在还原时拒绝');
          assertEq(recRepo65.listRecommendationsByTask(other.id).length, 0, '拒绝后不写建议');
          assertEq(snapshots.all(other.id).length, 0, '拒绝后不写决策快照');
        } finally {
          mlBridge65.isModelLoadedForProcess = loaded;
        }
      });

      await stub.close();
    }
  }

  // ══ S66 BUG-1 回归：黄金批次 getFieldValues 跨三表正确列名 ════════════════════
  // 三张任务指标表的实测值列名各异：process=actual_value / raw=value_number /
  // product=actual_value_number。历史 bug：三表统一写 actual_value，因后两表无该列，
  // db.prepare() 编译期即抛 no such column → 被 buildGoldenDeltaBlock 的 try/catch 静默
  // 吞掉，黄金批次对照块恒空。本段锁死修复：getFieldValues 必须不抛错且三表值正确回读。
  section('S66 黄金批次 getFieldValues 三表列名回归（BUG-1）');
  {
    let gbRepo66 = null;
    try { ({ goldenBatchRepository: gbRepo66 } = require(path.join(R, 'dist/repositories/golden-batch-repository'))); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    if (!gbRepo66 || !taskRepo || !zdb) {
      for (let _i = 0; _i < 2; _i++) skip('S66 依赖缺失');
    } else {
      await t('S66-1 getFieldValues 不抛错 + 回读 raw(value_number) / product(actual_value_number)', () => {
        const tk = taskRepo.createTask({ task_name: 'S66_GB', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'gb' });
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, 's66_rm', 'S66原料');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, 's66_raw', 'S66原料检验', 12.5);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tk.id, 's66_prod', 'S66产品质量', 0.87);
        // 关键：修复前此调用在 db.prepare() 即抛 no such column: actual_value（raw/product 表无此列）
        let map = null, threw = false;
        try { map = gbRepo66.getFieldValues(tk.id); } catch (e) { threw = true; }
        assert(!threw, 'getFieldValues 不应抛错（三表实测值列名各异）');
        assertEq(map.get('s66_raw'), 12.5, '原料检验值经 value_number 列正确回读');
        assertEq(map.get('s66_prod'), 0.87, '产品质量值经 actual_value_number 列正确回读');
      });

      await t('S66-2 三表齐全（含工艺 actual_value 四层链）→ 合并映射完整', () => {
        const tk = taskRepo.createTask({ task_name: 'S66_GB2', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'gb2' });
        // 工艺参数走 device_area → stage → unit → metric_value 四层 FK 链
        const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'A1', '装置区', 0);
        const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'S1', '主工段', 0);
        const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'U1', '反应器', 'reactor', 0);
        zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, 's66_proc', 'S66温度', 480);
        const rm = zdb.prepare('INSERT INTO task_raw_materials (task_id, material_type_code, material_type_name) VALUES (?,?,?)').run(tk.id, 's66_rm2', 'S66原料2');
        zdb.prepare('INSERT INTO task_raw_material_metric_values (task_id, task_raw_material_id, field_code, field_name, value_number) VALUES (?,?,?,?,?)').run(tk.id, rm.lastInsertRowid, 's66_raw2', 'S66原料检验2', 3.3);
        zdb.prepare('INSERT INTO task_product_result_values (task_id, field_code, field_name, actual_value_number) VALUES (?,?,?,?)').run(tk.id, 's66_prod2', 'S66产品2', 0.95);
        const map = gbRepo66.getFieldValues(tk.id);
        assertEq(map.get('s66_proc'), 480, '工艺参数经 actual_value 列回读');
        assertEq(map.get('s66_raw2'), 3.3, '原料经 value_number 列回读');
        assertEq(map.get('s66_prod2'), 0.95, '产品经 actual_value_number 列回读');
      });
    }
  }

}

module.exports = { run };

