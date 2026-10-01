'use strict';

/**
 * V6.3 Q1：首次安装、许可证状态与 Repository 纯化领域（SMS1/SMS2/SMB3）。
 */
async function runInstallationLicenseRepository({
  R, path, testDir, fs, db, dbMod, C, licenseSvc, taskRepo, recommendRepo,
  section, t, skip, assert, assertEq,
}) {
  section('SMS1 首次安装完整链路 (S1)');
  {
    const smokeJs = fs.readFileSync(path.join(R, 'test/ui-smoke.js'), 'utf8');
    const preloadSrc = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf8');
    const reportIpcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/system.ts'), 'utf8');
    const onboardingSrc = fs.readFileSync(path.join(R, 'src/renderer/pages/onboarding-wizard.js'), 'utf8');
    const demoIpcSrc = fs.readFileSync(path.join(R, 'src/main/ipc/demo.ts'), 'utf8');
    let econCalcS1 = null, ruleEngineS1 = null, BetterSqlite3 = null;
    try { ({ economicCalcService: econCalcS1 } = require(path.join(R, 'dist/services/economic-calc-service'))); } catch (e) { /* skip */ }
    try { ({ ruleEngineService: ruleEngineS1 } = require(path.join(R, 'dist/services/rule-engine-service'))); } catch (e) { /* skip */ }
    try { BetterSqlite3 = require('better-sqlite3'); } catch (e) { /* skip */ }

    await t('S1-1 ui-smoke 接入首装链路 DOM 冒烟', () => {
      assert(smokeJs.includes('runV52S1FirstInstallChecks'), 'ui-smoke 应含 S1 首装链路函数');
      assert(smokeJs.includes('onboardingOpenFromEmpty'), '应覆盖首启向导入口');
      assert(smokeJs.includes('window.api.demo.status'), '应覆盖 demo 只读状态探测');
      assert(smokeJs.includes('window.api.task.create'), '应覆盖建任务');
      assert(smokeJs.includes('window.api.ml.health'), '应覆盖 ML 健康契约');
      assert(smokeJs.includes('window.api.rule.listConstraintRules'), '应覆盖规则中心只读入口');
      assert(smokeJs.includes('window.api.econ.calcTask'), '应覆盖经济核算入口');
      assert(smokeJs.includes('runV52S1FirstInstallChecks(win)'), 'main() 应调用 S1 冒烟函数');
    });
    await t('S1-2 首启向导/demo 安装链路使用既有高危 token 契约', () => {
      // V6.8 S1-6（R19）：向导改为「许可证→工艺包→大模型→导入」，不再安装演示数据（演示走沙盘）；
      // 工艺包导入仍走 pack.import token；后端 demo:install 与其高危 token 校验保持不变（只是前台不再从向导进入）。
      assert(onboardingSrc.includes('window.api.pack.importBundled'), '向导应接入随包工艺包导入');
      assert(onboardingSrc.includes("window.withCapability('pack.import'"), '导入包应走 pack.import token');
      assert(!onboardingSrc.includes('window.api.demo.install'), '向导不得再安装演示数据（R19）');
      assert(!onboardingSrc.includes("'demo.manage'"), '向导不得再申请 demo.manage 令牌');
      assert(demoIpcSrc.includes("ipcMain.handle('demo:status'"), 'demo:status 应存在');
      // 2026-09-30 负责人裁定：demo:install 主进程 handler 一并删除（客户只有正式模式，演示走沙盘）；清除仍走高危 token。
      assert(!demoIpcSrc.includes("ipcMain.handle('demo:install'"), 'demo:install handler 应已删除');
      assert(/ipcMain\.handle\('demo:clear'[\s\S]{0,200}requireDemoManage\(token\)/.test(demoIpcSrc), 'demo:clear 应复用高危 token 校验');
    });
    if (!taskRepo || !recommendRepo || !econCalcS1 || !ruleEngineS1 || !db || !BetterSqlite3) {
      skip('S1-3 依赖缺失');
    } else {
      await t('S1-3 后端完整数据闭环：任务→建议→规则→反馈→经济→重开一致', () => {
        const stamp = Date.now();
        const fc = 's1_install_temp_' + stamp;
        db.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit, field_category) VALUES (?, 'S1反应温度', 'temperature', 'C', 'process')").run(fc);
        db.prepare("INSERT OR REPLACE INTO field_economics (field_code, coeff_type, value, currency, note, updated_at) VALUES (?, 'per_unit_change', 12, 'CNY', 'S1 smoke', datetime('now'))").run(fc);
        const task = taskRepo.createTask({
          task_name: 'S1 首次安装链路后端闭环',
          task_type: 'target_achievement',
          task_source: 'manual',
          confidentiality_level: 'normal',
          creator_name: 'S1',
          target_summary: 'S1 first-install backend loop',
        });
        const area = db.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(task.id, 'S1A', 'S1装置区', 0);
        const stage = db.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(task.id, area.lastInsertRowid, 'S1S', 'S1工段', 0);
        const unit = db.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(task.id, stage.lastInsertRowid, 'S1U', 'S1单元', 'reactor', 0);
        db.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(task.id, stage.lastInsertRowid, unit.lastInsertRowid, fc, 'S1反应温度', 100);
        recommendRepo.saveRecommendations(task.id, [{
          recommendation_code: 'S1-R-' + stamp,
          recommendation_type: 'process_adjustment',
          goal_type: 'target_achievement',
          goal_text: '验证首次安装闭环',
          action_target_type: 'metric',
          action_target_code: fc,
          action_target_name: 'S1反应温度',
          action_direction: 'increase',
          suggested_range_min: 110,
          suggested_range_max: 110,
          unit: 'C',
          priority_level: 6,
          risk_level: 'low',
          model_reasoning_summary: 'S1 smoke recommendation',
          confidence_level: 'high',
        }]);
        const rec = recommendRepo.listRecommendationsByTask(task.id).find(r => r.recommendation_code === 'S1-R-' + stamp);
        assert(rec && rec.id > 0, '建议应写入并可按任务读回');
        const ruleVerdict = ruleEngineS1.checkRestoredRecommendations(task.id, { recommendations: [{ field_code: fc, suggested_range_min: 110, suggested_range_max: 110 }] });
        assert(ruleVerdict && typeof ruleVerdict.passed === 'boolean', '规则引擎应返回稳定判定结构');
        recommendRepo.saveExecutionFeedback({
          task_id: task.id,
          recommendation_id: rec.id,
          feedback_status: 'completed',
          actual_execution_note: 'S1 已执行',
          actual_result_summary: 'S1 闭环反馈已记录',
          feedback_user: 'S1',
          feedback_time: new Date().toISOString(),
        });
        const feedbacks = recommendRepo.getExecutionFeedbacksByTask(task.id);
        assert(feedbacks.some(f => f.recommendation_id === rec.id), '执行反馈应按任务读回');
        const impact = econCalcS1.marginalImpact(rec.id);
        assertEq(impact.deltaProfit, 120, '经济边际应按 (110-100)*12 计算');
        const dbPath = db.name || path.join(testDir, 'gongzhice.db');
        const reopened = new BetterSqlite3(dbPath, { readonly: true, fileMustExist: true });
        try {
          const row = reopened.prepare(`
            SELECT t.task_name AS task_name, r.recommendation_code AS rec_code, f.actual_result_summary AS result
              FROM analysis_tasks t
              JOIN recommendations r ON r.task_id = t.id
              JOIN execution_feedbacks f ON f.task_id = t.id
             WHERE t.id = ?
          `).get(task.id);
          assert(row && row.task_name === task.task_name, '重开连接后任务名应一致');
          assert(row.rec_code === rec.recommendation_code, '重开连接后建议应一致');
          assert(row.result === 'S1 闭环反馈已记录', '重开连接后反馈应一致');
        } finally {
          reopened.close();
        }
      });
    }
    await t('S1-4 报告导出契约稳定且不会在自动化里误触发保存框', () => {
      assert(preloadSrc.includes('exportPdf: (html: string, taskCode: string)'), 'preload 应暴露 report.exportPdf(html, taskCode)');
      assert(preloadSrc.includes('exportDoc: (html: string, taskCode: string)'), 'preload 应暴露 report.exportDoc(html, taskCode)');
      assert(reportIpcSrc.includes("ipcMain.handle('report:exportPdf'"), '主进程应注册 report:exportPdf');
      assert(reportIpcSrc.includes('dialog.showSaveDialog'), '报告导出仍应由用户选择保存位置');
      assert(reportIpcSrc.includes('if (canceled || !filePath) return { canceled: true }'), '取消保存应返回 canceled，不抛错');
    });
  }

  // ══ SMS2 License 升降级链路场景（V5.2 S2：无证/标准/企业/旗舰 四态 + 升降级 + 重启一致）══
  // Opus 半边：服务层硬阻断矩阵 + 渲染 featureVisible 状态机 + 升降级 transition + 重启一致 +
  // 写 IPC 恒过 license 门。ui-smoke 的真实 DOM 走查（无证/企业态菜单显隐）由 Sonnet 半边补。
  section('SMS2 License 升降级链路 (S2)');
  if (!licenseSvc) { skip('licenseSvc 未加载'); }
  else {
    const origGetStatusS2 = licenseSvc.getLicenseStatus.bind(licenseSvc);
    const stubS2 = (s) => { licenseSvc.getLicenseStatus = () => s; };
    const throwsS2 = (fn) => { try { fn(); return false; } catch (_) { return true; } };
    // 四态 license status（含演示态无证）——tier/features 解耦，结构与 license-service payload 一致
    const STATES = {
      none:       { valid: false, in_grace_period: false, tier: null,         features: [] },
      standard:   { valid: true,  in_grace_period: false, tier: 'standard',   features: [] },
      enterprise: { valid: true,  in_grace_period: false, tier: 'enterprise', features: ['econ.advanced'] },
      flagship:   { valid: true,  in_grace_period: false, tier: 'flagship',   features: ['econ.advanced', 'scaleup', 'doe'] },
    };
    // 渲染层 featureVisible 纯函数（镜像 app.js window.featureVisible：无证=全显，有证按 features 白名单）
    // V6.8（2026-09-30）：打包版正式模式无证时 scaleup 隐藏且服务层拒绝，由 test/v68-s2-scaleup-strict.js 守；本矩阵在测试进程（未打包）里仍成立。
    const hasCtx = (st) => !!(st && (st.valid || st.in_grace_period));
    const navVisible = (st, key) => !hasCtx(st) || (Array.isArray(st.features) && st.features.indexOf(key) !== -1);

    try {
      await t('S2-1 服务层四态矩阵：无证放行 / 标准·企业挡 / 旗舰放行（doe+scaleup）', () => {
        for (const feat of ['doe', 'scaleup']) {
          stubS2(STATES.none);       assert(!throwsS2(() => licenseSvc.requireFeatureIfLicensed(feat)), `无证(演示态)应放行 ${feat}`);
          stubS2(STATES.standard);   assert(throwsS2(() => licenseSvc.requireFeatureIfLicensed(feat)),  `标准应挡 ${feat}`);
          stubS2(STATES.enterprise); assert(throwsS2(() => licenseSvc.requireFeatureIfLicensed(feat)),  `企业应挡 ${feat}`);
          stubS2(STATES.flagship);   assert(!throwsS2(() => licenseSvc.requireFeatureIfLicensed(feat)), `旗舰应放行 ${feat}`);
        }
      });
      await t('S2-2 渲染层四态 nav 显隐：无证全显 / 标准·企业隐 doe·scaleup / 旗舰全显', () => {
        assertEq([navVisible(STATES.none, 'doe'), navVisible(STATES.none, 'scaleup')].join(','), 'true,true', '无证演示态应全显');
        assertEq([navVisible(STATES.standard, 'doe'), navVisible(STATES.standard, 'scaleup')].join(','), 'false,false', '标准应隐');
        assertEq([navVisible(STATES.enterprise, 'doe'), navVisible(STATES.enterprise, 'scaleup')].join(','), 'false,false', '企业应隐');
        assertEq([navVisible(STATES.flagship, 'doe'), navVisible(STATES.flagship, 'scaleup')].join(','), 'true,true', '旗舰应全显');
        assertEq(navVisible(STATES.enterprise, 'econ.advanced'), true, '企业应显 econ.advanced');
      });
      await t('S2-3 语义反转自洽：无证=渲染显∧服务放行；标准=渲染隐∧服务挡（UI 与硬边界同向）', () => {
        stubS2(STATES.none);     assert(navVisible(STATES.none, 'scaleup') === true && !throwsS2(() => licenseSvc.requireFeatureIfLicensed('scaleup')), '无证：显+放行');
        stubS2(STATES.standard); assert(navVisible(STATES.standard, 'scaleup') === false && throwsS2(() => licenseSvc.requireFeatureIfLicensed('scaleup')), '标准：隐+挡');
      });
      await t('S2-4 升级链 none→standard→enterprise→flagship：scaleup 服务+nav 逐态变化', () => {
        const seq = ['none', 'standard', 'enterprise', 'flagship'];
        const svc = [], nav = [];
        for (const s of seq) { stubS2(STATES[s]); svc.push(throwsS2(() => licenseSvc.requireFeatureIfLicensed('scaleup')) ? '挡' : '放'); nav.push(navVisible(STATES[s], 'scaleup') ? '显' : '隐'); }
        assertEq(svc.join('>'), '放>挡>挡>放', '服务层升级链');
        assertEq(nav.join('>'), '显>隐>隐>显', 'nav 升级链');
      });
      await t('S2-5 降级链 flagship→enterprise→standard→none：服务层反向一致', () => {
        const seq = ['flagship', 'enterprise', 'standard', 'none'];
        const svc = [];
        for (const s of seq) { stubS2(STATES[s]); svc.push(throwsS2(() => licenseSvc.requireFeatureIfLicensed('scaleup')) ? '挡' : '放'); }
        assertEq(svc.join('>'), '放>挡>挡>放', '服务层降级链');
      });
      await t('S2-6 重启/刷新一致：同一 status 两次求值 nav 与服务判定不变', () => {
        for (const s of Object.keys(STATES)) {
          stubS2(STATES[s]);
          const n1 = navVisible(STATES[s], 'doe'), n2 = navVisible(STATES[s], 'doe');
          const c1 = throwsS2(() => licenseSvc.requireFeatureIfLicensed('doe')), c2 = throwsS2(() => licenseSvc.requireFeatureIfLicensed('doe'));
          assertEq(n1, n2, `${s} nav 两次一致`); assertEq(c1, c2, `${s} 服务两次一致`);
        }
      });
    } finally {
      licenseSvc.getLicenseStatus = origGetStatusS2; // 复原，防污染后续/缓存
    }
    await t('S2-7 写 IPC 编译产物：scaleup 写 handler 恒过 license 门（降级后不留写窗口）', () => {
      // V6.0 Q3：doe 写 handler 已随实验设计中心退役；仅保留 scaleup license 门断言。
      const scaleupJs = fs.readFileSync(path.join(R, 'dist/main/ipc/scaleup.js'), 'utf8');
      const suHandlers = (scaleupJs.match(/ipcMain\.handle\('scaleup:/g) || []).length;
      assert((scaleupJs.match(/requireScaleupLicense\(\)/g) || []).length >= suHandlers, 'scaleup 每 handler 均过 license 门');
    });
  }

  // ── S2-DOM 静态断言：ui-smoke.js 已含演示态/企业态 DOM 走查 ───────────────
  await t('S2-DOM ui-smoke 已含演示态/企业态 DOM 走查（Sonnet 半边接线断言）', () => {
    const smokeJs = fs.readFileSync(path.join(R, 'test/ui-smoke.js'), 'utf8');
    assert(smokeJs.includes('runV52S2DomChecks'), 'ui-smoke 应含 runV52S2DomChecks 函数');
    assert(smokeJs.includes('s2-demo-show'), '演示态显菜单断言点 s2-demo-show-*');
    assert(smokeJs.includes('s2-enterprise-'), '企业态隐菜单断言点 s2-enterprise-*');
    assert(smokeJs.includes('runV52S2DomChecks(win)'), 'runV52S2DomChecks 应在 main() 中调用');
  });

  // ══ SMB3 Repository 纯化首刀（V5.2 B3：黄金批次对比派生迁 Service）══════
  section('SMB3 Repository 纯化首刀 (B3 · golden-batch)');
  {
    const builderSrc = fs.readFileSync(path.join(R,'src/services/task-context-builder.ts'),'utf8');
    const repoSrc = fs.readFileSync(path.join(R,'src/repositories/golden-batch-repository.ts'),'utf8');
    let gbCompareSvc = null, gbRepoB3 = null;
    try { ({ goldenBatchComparisonService: gbCompareSvc } = require(path.join(R,'dist/services/golden-batch-comparison-service'))); } catch (e) { /* skip */ }
    try { ({ goldenBatchRepository: gbRepoB3 } = require(path.join(R,'dist/repositories/golden-batch-repository'))); } catch (e) { /* skip */ }
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;

    await t('B3-1 task-context-builder 不再直连 goldenBatchRepository', ()=>{
      assert(!builderSrc.includes("repositories/golden-batch-repository"), 'Builder 不应 import golden-batch repository');
      assert(builderSrc.includes('goldenBatchComparisonService.buildDeltaBlock'), 'Builder 应委托 goldenBatchComparisonService');
    });
    await t('B3-2 golden-batch repository 只保留取数，不承载对比派生文案/IQR', ()=>{
      ['偏离','Δ','getFieldHistoricalPercentiles','Math.round(d.ratio'].forEach(token=>{
        assert(!repoSrc.includes(token), `golden-batch repository 不应包含派生逻辑 ${token}`);
      });
      assert(repoSrc.includes('getFieldValues'), 'Repository 仍保留三表字段取数');
      assert(repoSrc.includes('getFieldNames'), 'Repository 仍保留字段名取数');
    });
    if (!gbCompareSvc || !gbRepoB3 || !taskRepo || !zdb) {
      skip('B3-3 依赖缺失');
    } else {
      await t('B3-3 goldenBatchComparisonService 真实数据生成对照块', ()=>{
        const stamp = Date.now();
        const fc = 'b3_temp_' + stamp;
        zdb.prepare("INSERT OR REPLACE INTO field_dictionary (field_code, field_name, standard_field_type, unit, field_category) VALUES (?, 'B3温度', 'temperature', 'C', 'process')").run(fc);
        const makeTaskWithMetric = (name, value)=>{
          const tk = taskRepo.createTask({ task_name:name, task_type:'target_achievement', task_source:'manual', confidentiality_level:'normal', creator_name:'B3', target_summary:'gb' });
          const da = zdb.prepare('INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,?)').run(tk.id, 'B3A', 'B3装置区', 0);
          const sg = zdb.prepare('INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,?)').run(tk.id, da.lastInsertRowid, 'B3S', 'B3工段', 0);
          const un = zdb.prepare('INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, 'B3U', 'B3单元', 'reactor', 0);
          zdb.prepare('INSERT INTO task_process_metric_values (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value) VALUES (?,?,?,?,?,?)').run(tk.id, sg.lastInsertRowid, un.lastInsertRowid, fc, 'B3温度', value);
          return tk;
        };
        const gold = makeTaskWithMetric('B3_黄金', 100);
        const current = makeTaskWithMetric('B3_当前', 125);
        gbRepoB3.pin(gold.id, 'B3黄金');
        const blocks = gbCompareSvc.buildDeltaBlock(current.id);
        const block = blocks.find(b=>b.batch_label === 'B3黄金');
        assert(block, '应生成指定黄金批次对照块');
        assert(block.deltas.some(d=>d.includes('B3温度') && d.includes('当前125') && d.includes('黄金100')), '对照文案应含字段名与当前/黄金值');
        assert(block._delta_meta && block._delta_meta.some(m=>m.field_code === fc && m.cur === 125 && m.gold === 100 && m.delta === 25), '结构化 delta meta 应保留同坐标系原始差值');
      });
    }
  }
}

module.exports = { run: runInstallationLicenseRepository };

