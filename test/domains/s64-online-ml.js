'use strict';

/** S64 严格在线 ML 端到端清池、导入训练、无标签告警与 H5 拒答领域测试。 */
async function run(ctx) {
  const { R, path, fs, testDir, dbMod, taskRepo, graphRepo, mlBridge, section, t, skip, assert, assertEq } = ctx;

  section('S64 审查修复 ML 在线端到端（清池 / 导入训练贯通 / 无标签警示 / 公式回退）');
  {
    let histSvc64 = null;
    let dqg64 = null;
    try { ({ historianImportService: histSvc64 } = require(path.join(R, 'dist/services/historian-import-service'))); } catch (e) { /* skip */ }
    try { dqg64 = require(path.join(R, 'dist/services/data-quality-gate-service')); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    const mlOnline = mlBridge ? await mlBridge.isHealthy().catch(() => false) : false;
    if (!mlBridge || !histSvc64 || !dqg64 || !graphRepo || !taskRepo || !zdb) {
      for (let _i = 0; _i < 4; _i++) skip('S64 依赖缺失');
    } else if (!mlOnline) {
      for (let _i = 0; _i < 4; _i++) skip('ml_server 离线，跳过 S64 端到端');
    } else {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const waitTrained = async (pc, timeoutMs = 60000) => {
        const t0 = Date.now(); let st = null;
        while (Date.now() - t0 < timeoutMs) {
          st = await mlBridge.getTrainStatus(pc);
          if (st && st.status !== 'training' && st.model_loaded) return st;
          if (st && st.status === 'failed') return st;
          await sleep(1000);
        }
        return st;
      };
      const writeCsv64 = (name, text) => { const fp = path.join(testDir, name); fs.writeFileSync(fp, text, 'utf-8'); return fp; };
      // ⚠ 隔离工艺码必须带时间戳：clear_data() 不删 version_snapshots/，固定码会改写已提交文件。
      const STAMP64 = Date.now();
      const S64_CLR_PC = 'S64_CLR_' + STAMP64;
      const S64_FLOW_PC = 'S64_FLOW_' + STAMP64;
      const S64_NL_PC = 'S64_NL_' + STAMP64;
      const S64_NOMODEL_PC = 'S64_NOMODEL_' + STAMP64;
      const persistFieldSeriesQuality64 = (batchId, fieldCode) => {
        const points = zdb.prepare(`
          SELECT o.sampled_at AS ts, o.value AS value
            FROM historian_observation_sources s
            JOIN historian_observations o ON o.observation_id=s.observation_id
           WHERE s.batch_id=? AND o.field_code=? ORDER BY o.sampled_at
        `).all(batchId, fieldCode);
        assert(points.length > 0, `${fieldCode} 应有 canonical 观测供质量评估`);
        const assessment = dqg64.assessQuality(
          { fieldCode, unit: '1', points },
          { fieldCode, unit: '1', calibrationStatus: 'ok', unitRegistered: true },
        );
        assertEq(assessment.grade, 'A', `${fieldCode} 合成干净序列应通过 A 级质量门`);
        dqg64.persistAssessment(zdb, assessment, {
          entityType: 'field_series', entityId: fieldCode, assessedBy: 'S64-test',
        });
      };

      await t('S64-1 P1-02：clearMLData(pc) 真清池——训练后 sample_count 归零、模型卸载', async () => {
        const PC = S64_CLR_PC;
        await mlBridge.clearMLData(PC).catch(() => {});
        await mlBridge.setSchema(['s64c_x1', 's64c_x2'], ['s64c_y'], undefined, undefined, undefined, undefined, PC);
        const samples = [];
        for (let i = 0; i < 40; i++) samples.push({ s64c_x1: i % 10, s64c_x2: i % 5, s64c_y: 2 * (i % 10) + (i % 5) });
        const rt = await mlBridge.trainFromSamples(samples, PC);
        assert(rt.ok, 'train 入池 ok');
        const st = await waitTrained(PC);
        assert(st && st.sample_count === 40, `训练后池含 40 样本，实际 ${st && st.sample_count}`);
        const cr = await mlBridge.clearMLData(PC);
        assert(cr.ok, 'clearMLData ok');
        const after = await mlBridge.getTrainStatus(PC);
        assertEq(after.sample_count, 0, '清池后 sample_count=0');
        assert(!after.model_loaded, '清池后模型已卸载');
      });

      await t('S64-2 导入→稳态→ml_pool 训练贯通（含产品标签 → 无 warning，池增长）', async () => {
        const PC = S64_FLOW_PC;
        await mlBridge.clearMLData(PC).catch(() => {});
        graphRepo.upsertField({ field_code: 'S64F_TEMP', field_name: 'S64流温度', field_category: 'process', is_steady_key: 1, process_code: PC });
        graphRepo.upsertField({ field_code: 'S64F_YIELD', field_name: 'S64流收率', field_category: 'product', process_code: PC });
        histSvc64.upsertMapping({ tag_name: 'S64F-TI', field_code: 'S64F_TEMP', scale_factor: 1, offset_value: 0, enabled: 1 });
        histSvc64.upsertMapping({ tag_name: 'S64F-AI', field_code: 'S64F_YIELD', scale_factor: 1, offset_value: 0, enabled: 1 });
        // 6h 恒值稳态宽表
        let csv = 'time,S64F-TI,S64F-AI\n';
        for (let i = 0; i <= 72; i++) {
          const tot = i * 5, hh = String(Math.floor(tot / 60)).padStart(2, '0'), mm = String(tot % 60).padStart(2, '0');
          csv += `2026-06-01 ${hh}:${mm}:00,${480 + 0.05 * Math.sin(i)},${0.9 + 0.0005 * Math.sin(i)}\n`;
        }
        const fp = writeCsv64('s64_flow.csv', csv);
        const rep = await histSvc64.importFile({ filePath: fp, layout: 'wide', operatorName: 'tester' });
        assertEq(zdb.prepare('SELECT process_code FROM historian_import_batches WHERE batch_id=?').get(rep.batchId).process_code, PC, '批次工艺回填');
        persistFieldSeriesQuality64(rep.batchId, 'S64F_TEMP');
        persistFieldSeriesQuality64(rep.batchId, 'S64F_YIELD');
        const det = histSvc64.detectSteadyWindows(rep.batchId, { windowHours: 2, stepMinutes: 30, slopeTol: 0.5, stdTol: 1.0 }, PC);
        assert(det.windows.length >= 1, `应至少一稳态窗，实际 ${det.windows.length}`);
        const ids = det.windows.map(w => w.window_id);
        const conf = await histSvc64.confirmWindows(ids, 'ml_pool', { operatorName: 'tester' });
        assert(conf.confirmed >= 1, '确认窗数≥1');
        assert(!conf.warning, '含产品标签 → 不应有无标签 warning');
        const st = await waitTrained(PC, 30000);
        assert(st && st.sample_count >= 1, `稳态窗样本已入 ${PC} 池`);
      });

      await t('S64-3 P2-03：ml_pool 无产品标签 → 返回 warning（仍入特征池）', async () => {
        const PC = S64_NL_PC;
        await mlBridge.clearMLData(PC).catch(() => {});
        graphRepo.upsertField({ field_code: 'S64NL_TEMP', field_name: 'S64无标签温度', field_category: 'process', is_steady_key: 1, process_code: PC });
        histSvc64.upsertMapping({ tag_name: 'S64NL-TI', field_code: 'S64NL_TEMP', scale_factor: 1, offset_value: 0, enabled: 1 });
        let csv = 'time,S64NL-TI\n';
        for (let i = 0; i <= 72; i++) {
          const tot = i * 5, hh = String(Math.floor(tot / 60)).padStart(2, '0'), mm = String(tot % 60).padStart(2, '0');
          csv += `2026-06-02 ${hh}:${mm}:00,${500 + 0.05 * Math.sin(i)}\n`;
        }
        const fp = writeCsv64('s64_nl.csv', csv);
        const rep = await histSvc64.importFile({ filePath: fp, layout: 'wide', operatorName: 'tester' });
        persistFieldSeriesQuality64(rep.batchId, 'S64NL_TEMP');
        const det = histSvc64.detectSteadyWindows(rep.batchId, { windowHours: 2, stepMinutes: 30, slopeTol: 0.5, stdTol: 1.0 }, PC);
        assert(det.windows.length >= 1, '应至少一稳态窗');
        const conf = await histSvc64.confirmWindows(det.windows.map(w => w.window_id), 'ml_pool', { operatorName: 'tester' });
        assert(!!conf.warning, '无产品标签 → 应返回 warning');
        assert(/标签/.test(conf.warning), 'warning 文案提示标签缺失');
        assertEq(conf.warning_item && conf.warning_item.tpl, conf.warning, '无标签 warning 应同步返回可翻译模板且保持旧字段兼容');
      });

      await t('S64-4 H5：无模型工艺缺少预测证据 → 明确 ABSTAIN，且不落预测/伪造 confidence/SHAP', async () => {
        const PC = S64_NOMODEL_PC;
        await mlBridge.clearMLData(PC).catch(() => {});
        const tk = taskRepo.createTask({ task_name: 'S64_FORMULA', task_type: 'target_achievement', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'F' });
        zdb.prepare('UPDATE analysis_tasks SET process_code=? WHERE id=?').run(PC, tk.id);
        let err = null;
        try { await mlBridge.predict({ task_id: tk.id, context_json: { layer3_process_dynamic: [] } }); }
        catch (e) { err = e; }
        assert(err && err.code === 'ML_UQ_ABSTAIN', `无模型/无证据必须 H5 拒答，实际=${err && err.code}`);
        assert(/证据不足/.test(err.message), `拒答应明确证据不足，实际=${err.message}`);
        assertEq(zdb.prepare('SELECT COUNT(*) AS n FROM ml_prediction_results WHERE task_id=?').get(tk.id).n, 0, 'ABSTAIN 不得落可用预测或伪造 confidence/SHAP');
      });

      // 清理合成池
      for (const pc of [S64_CLR_PC, S64_FLOW_PC, S64_NL_PC, S64_NOMODEL_PC]) await mlBridge.clearMLData(pc).catch(() => {});
    }
  }

}

module.exports = { run };

