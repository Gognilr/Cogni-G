'use strict';

/**
 * V6.3 Q1：放大/What-if 人语化、经济警示与风险阈值领域（SMU1–SMU4）。
 */
async function runWhatifScaleupUi({
  R, path, fs, db, dbMod, settingsRepo, taskRepo,
  section, t, skip, assert, assertEq, assertGt, assertNotNull,
}) {
  section('SMU1 π 相似性判定语义修正 (U1)');
  {
    let scaleSvcU1;
    try { ({ scaleupService: scaleSvcU1 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!scaleSvcU1 || !db) {
      for (let _i = 0; _i < 3; _i++) skip('SMU1 依赖缺失');
    } else {
      db.prepare("INSERT OR IGNORE INTO process_defs (process_code, process_name) VALUES ('SMU1_PC', 'SMU1 工艺')").run();

      await t('U1-1 有量纲基准（pressure）仅展示比率不计入统计；无量纲基准（purity）参与守恒判定 → pass', () => {
        const project = scaleSvcU1.createProject({ name: 'SMU1 π 项目 pass' });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'lab', process_code: 'SMU1_PC', scale_basis: { purity: 90, pressure: 1 } });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'prod', process_code: 'SMU1_PC', scale_basis: { purity: 91, pressure: 10 } });
        const report = scaleSvcU1.assessPiSimilarity(project.id, 'lab', 'prod', 0.1);
        const purityEntry = report.entries.find(e => e.basis_key === 'purity');
        const pressureEntry = report.entries.find(e => e.basis_key === 'pressure');
        assertNotNull(purityEntry, 'purity 应参与判定');
        assertEq(purityEntry.judged, true);
        assertEq(purityEntry.conserved, true);
        assertNotNull(pressureEntry, 'pressure 应作为展示条目返回');
        assertEq(pressureEntry.judged, false);
        assertEq(pressureEntry.conserved, false);
        assertEq(report.conserved_count, 1, '只统计 judged=true 的条目');
        assertEq(report.violated_count, 0);
        assertEq(report.conclusion, 'pass');
        assert(report.warnings.some(w => w.includes('不参与 π 守恒判定')), '应提示有量纲基准不参与守恒判定');
      });

      await t('U1-2 无量纲基准比值超出容差 → warn 且 violated_count 只数 judged 条目', () => {
        const project = scaleSvcU1.createProject({ name: 'SMU1 π 项目 warn' });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'lab', process_code: 'SMU1_PC', scale_basis: { purity: 90, pressure: 1 } });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'prod', process_code: 'SMU1_PC', scale_basis: { purity: 120, pressure: 10 } });
        const report = scaleSvcU1.assessPiSimilarity(project.id, 'lab', 'prod', 0.1);
        assertEq(report.conclusion, 'warn');
        assertEq(report.violated_count, 1);
        assertEq(report.conserved_count, 0);
      });

      await t('U1-3 只有有量纲基准、无任何无量纲键可判 → insufficient', () => {
        const project = scaleSvcU1.createProject({ name: 'SMU1 π 项目 insufficient' });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'lab', process_code: 'SMU1_PC', scale_basis: { pressure: 1 } });
        scaleSvcU1.upsertLevel({ project_id: project.id, level: 'prod', process_code: 'SMU1_PC', scale_basis: { pressure: 10 } });
        const report = scaleSvcU1.assessPiSimilarity(project.id, 'lab', 'prod', 0.1);
        assertEq(report.conclusion, 'insufficient');
        assertEq(report.conserved_count, 0);
        assertEq(report.violated_count, 0);
      });

      // 清理本段自建项目，避免污染后续/全局统计类测试
      db.prepare("DELETE FROM scaleup_levels WHERE project_id IN (SELECT id FROM scaleup_projects WHERE name LIKE 'SMU1 π 项目%')").run();
      db.prepare("DELETE FROM scaleup_projects WHERE name LIKE 'SMU1 π 项目%'").run();
    }
  }

  // ══ SMU2 经济核算 override 未绑定字段警示（V5.2 U2：消除静默跳过）══════════
  section('SMU2 经济核算 override 未绑定字段警示 (U2)');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let econCalcU2 = null;
    try { ({ economicCalcService: econCalcU2 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    if (!zdb || !econCalcU2 || !taskRepo) {
      for (let _i = 0; _i < 2; _i++) skip('SMU2 依赖缺失');
    } else {
      const tkU2 = taskRepo.createTask({ task_name: 'U2核算', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'u2' });

      await t('U2-1 未绑定 override 字段汇总为一条 warning', () => {
        const res = econCalcU2.calcWithOverrides(tkU2.id, { u2_bogus_field__x: 1 });
        const w = res.warnings.find(x => x.includes('未配置经济条目绑定') && x.includes('u2_bogus_field__x'));
        assertNotNull(w, '应有未绑定字段汇总 warning，且包含字段码');
      });

      await t('U2-2 超过10个未绑定字段时只出一条 warning 并以「等 N 项」收尾', () => {
        const overrides = {};
        for (let i = 0; i < 12; i++) overrides['u2_bogus_' + i] = 1;
        const res = econCalcU2.calcWithOverrides(tkU2.id, overrides);
        const matched = res.warnings.filter(x => x.includes('未配置经济条目绑定'));
        assertEq(matched.length, 1, '未绑定字段 warning 应只汇总为一条');
        assert(matched[0].includes('等 2 项'), `应以「等 2 项」收尾，实际: ${matched[0]}`);
      });
    }
  }

  // ══ SMU3 放大中心人语化 + 长任务反馈（V5.2 U3，page-scaleup-center 源码断言）══
  section('SMU3 放大推演中心人语化与长任务反馈 (U3)');
  {
    const psc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');

    await t('U3-1 推演记录卡片使用 gwFieldLabel 人语化（非裸 field_code）', async () => {
      const { loadRenderer } = require('../helpers/renderer-vm');
      const box = { id:'scaleupRunsBox' };
      let ready = false, calls = 0, early = false;
      const reply = data => { calls++; if (!ready) early = true; return {ok:true,data}; };
      const ui = loadRenderer(['src/renderer/pages/page-scaleup-center.js'], {
        currentPage:'page-scaleup-center', currentUserInfo:{id:1}, formatUtcDate:()=>'',
        document:{getElementById:id=>id===box.id ? box : null},
        window:{
          GwFeatureModules:{scaleupState:{get:k=>k==='projectId'?3:'runs'},scaleupApi:{unwrap:r=>r.data}},
          gwFieldLabelInit:async()=>{ await Promise.resolve(); ready = true; },
          gwFieldLabel:fc=>ready && fc==='QA_TEMP' ? '合成温度' : fc,
          api:{scaleup:{
            listRuns:async id=>reply([{id:1,project_id:id,from_level:'lab',to_level:'pilot',
              predict_json:JSON.stringify({QA_TEMP:{mean:1,ci_low:0,ci_high:2}})}]),
            projectSummary:async id=>reply({project:{id}}),
          }},
        },
      });
      await ui.call('scaleupRenderRunsBox',3);
      assert(ready && calls===2 && !early,'取数前应等待字段字典就绪');
      const visible = box.innerHTML.replace(/<[^>]*>/g,'');
      assert(visible.includes('合成温度') && !visible.includes('QA_TEMP'),'推演结果应显示字段人语，编码仅可作提示');
    });

    for (const fn of ['scaleupRun', 'scaleupAssessRisk', 'scaleupAssessEcon', 'scaleupRunDiff']) {
      await t(`U3-2 ${fn} 长任务期间禁用按钮并 finally 恢复`, () => {
        const re = new RegExp(`window\\.${fn}\\s*=\\s*async function[\\s\\S]*?\\n};`);
        const m = psc.match(re);
        assertNotNull(m, `应能定位 ${fn} 函数体`);
        const body = m[0];
        assert(/\.disabled\s*=\s*true/.test(body), `${fn} 应在长任务期间禁用触发按钮`);
        assert(/finally\s*\{/.test(body), `${fn} 应用 try/finally 恢复按钮状态`);
      });
    }

    await t('U3-3 敏感度字段勾选区提供预计 ML 调用次数提示', () => {
      assert(/su-sens-fc/.test(psc), '应存在敏感度勾选复选框');
      assert(/scaleupUpdateSensHint/.test(psc), '应存在敏感度提示更新函数');
      assert(/预计 \{n\} 次 ML 调用/.test(psc), '提示文案应经 i18n t() 包裹');
      assert(!/onchange="scaleupUpdateSensHint\(this[^)]*\)"/.test(psc), '不得新增带插值参数的内联事件（design-lint H4）');
    });
  }

  // ══ SMU4 放大风险合成权重/判定阈值 settings 可调（V5.2 U4）══════════════
  section('SMU4 放大风险合成权重/判定阈值可调 (U4)');
  {
    const u4db = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleSvcU4 = null;
    try { ({ scaleupService: scaleSvcU4 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!u4db || !scaleSvcU4 || !settingsRepo) {
      for (let _i = 0; _i < 2; _i++) skip('SMU4 依赖缺失');
    } else {
      let projectIdU4 = null;
      const cleanupU4 = () => {
        try { settingsRepo.delete('scaleup_ood_weight'); } catch (_) {}
        try { settingsRepo.delete('scaleup_verdict_caution_fp'); } catch (_) {}
        try { settingsRepo.delete('scaleup_verdict_hold_fp'); } catch (_) {}
        if (projectIdU4 != null) {
          try { u4db.prepare('DELETE FROM scaleup_runs WHERE project_id = ?').run(projectIdU4); } catch (_) {}
          try { u4db.prepare('DELETE FROM scaleup_projects WHERE id = ?').run(projectIdU4); } catch (_) {}
        }
      };

      await t('U4-1 scaleup_ood_weight 调高后风险筛查指数上升（其余不变）', async () => {
        const proj = u4db.prepare("INSERT INTO scaleup_projects (name, status) VALUES ('SMU4 项目', 'active')").run();
        projectIdU4 = proj.lastInsertRowid;
        const predictJson = JSON.stringify({
          su4_target_a: { mean: 100, ci_low: 90, ci_high: 110 },
          su4_target_b: { mean: 50, ci_low: 40, ci_high: 60 },
        });
        const run = u4db.prepare(
          "INSERT INTO scaleup_runs (project_id, from_level, to_level, scale_ratio, predict_json, ood, operating_point_json) VALUES (?, 'lab', 'prod', 10, ?, 1, '{}')"
        ).run(projectIdU4, predictJson);
        const runId = run.lastInsertRowid;

        const r1 = await scaleSvcU4.assessRisk({ run_id: runId });
        const fp1 = r1.risk_screening_index;
        settingsRepo.set('scaleup_ood_weight', '0.6');
        const r2 = await scaleSvcU4.assessRisk({ run_id: runId });
        const fp2 = r2.risk_screening_index;
        assertGt(fp2, fp1, `调高 scaleup_ood_weight 后风险筛查指数应上升: fp1=${fp1} fp2=${fp2}`);
      });
      try { settingsRepo.delete('scaleup_ood_weight'); } catch (_) {}

      await t('U4-2 verdict_thresholds 随 settings 变化，非法序（caution>=hold）回退默认 {0.1,0.3}', () => {
        settingsRepo.set('scaleup_verdict_caution_fp', '0.2');
        settingsRepo.set('scaleup_verdict_hold_fp', '0.5');
        const summary1 = scaleSvcU4.getProjectSummary(projectIdU4);
        assertNotNull(summary1, 'getProjectSummary 应返回项目摘要');
        assertEq(summary1.verdict_thresholds.caution, 0.2);
        assertEq(summary1.verdict_thresholds.hold, 0.5);

        settingsRepo.set('scaleup_verdict_caution_fp', '0.5');
        settingsRepo.set('scaleup_verdict_hold_fp', '0.2');
        const summary2 = scaleSvcU4.getProjectSummary(projectIdU4);
        assertEq(summary2.verdict_thresholds.caution, 0.1, '非法序应回退默认 caution=0.1');
        assertEq(summary2.verdict_thresholds.hold, 0.3, '非法序应回退默认 hold=0.3');
      });

      cleanupU4();
    }
  }
}

module.exports = { run: runWhatifScaleupUi };

