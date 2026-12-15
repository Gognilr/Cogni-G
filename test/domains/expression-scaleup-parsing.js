'use strict';

/**
 * V6.3 Q1：表达式编辑器、放大报告与自由文本解析测试域（SME2/SME3/SMT4/SMT4-UI/SMW2/SMW3）。
 * 从 test/run-tests.js 窄拆分，保持测试断言与依赖边界不变。
 */
async function runExpressionScaleupParsing({
  R, path, fs, dbMod, taskRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  section('SME2 表达式编辑器 UI 静态断言');
  {
    const prcE2 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-rules-center.js'), 'utf8');

    await t('SME2-1 表达式规则列表渲染函数存在，且调用 listExpressionRules', () => {
      assert(/function _renderExpressionRulesTab\s*\(/.test(prcE2), '应存在 _renderExpressionRulesTab 列表渲染函数');
      const m = prcE2.match(/async function _renderExpressionRulesTab[\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _renderExpressionRulesTab 函数体');
      assert(/listExpressionRules\(/.test(m[0]), '列表渲染应调用 window.api.rule.listExpressionRules');
    });

    await t('SME2-2 编辑器不含裸表达式文本框/文本域，禁止手打 expr_json', () => {
      const m = prcE2.match(/window\.showExpressionRuleModal\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 showExpressionRuleModal 函数体');
      const body = m[0];
      assert(!/<textarea[^>]*id="exprExpr/.test(body), '不应存在裸表达式文本域绑 expr_json');
      assert(!/<input[^>]*id="exprExprJson/.test(body), '不应存在裸表达式文本框绑 expr_json');
      assert(/exprRowsContainer/.test(body), '应使用条件行容器（结构化拼装）而非裸表达式输入');
    });

    await t('SME2-3 保存路径组装 AST 对象后调用 saveExpressionRule（非拼字符串表达式）', () => {
      const m = prcE2.match(/window\.saveExpressionRuleFromEditor\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 saveExpressionRuleFromEditor 函数体');
      const body = m[0];
      assert(/saveExpressionRule\(/.test(body), '保存应调用 window.api.rule.saveExpressionRule');
      assert(/_exprBuildFullAst\(/.test(body), '保存前应通过 _exprBuildFullAst 组装结构化 AST');
    });

    await t('SME2-4 字段下拉数据源来自 dict.listFields，人语名优先于编码', () => {
      const m = prcE2.match(/async function _exprLoadFieldOpts[\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _exprLoadFieldOpts 函数体');
      assert(/dict\.listFields\(/.test(m[0]), '字段下拉应来自 window.api.dict.listFields');
      const selM = prcE2.match(/function _exprFieldSelectHtml[\s\S]*?\n}/);
      assertNotNull(selM, '应能定位 _exprFieldSelectHtml 函数体');
      assert(/f\.name/.test(selM[0]), '字段下拉选项应展示人语名（f.name）而非仅编码');
    });

    await t('SME2-5 删除表达式约束走 Capability Token 二次确认', () => {
      const m = prcE2.match(/window\.deleteExpressionRule\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 deleteExpressionRule 函数体');
      const body = m[0];
      assert(/requestCapabilityToken\(/.test(body), '删除应先取 Capability Token');
      assert(/deleteExpressionRule\(ruleId,\s*token\)/.test(body), '应携带 token 调用 window.api.rule.deleteExpressionRule');
      assert(/showConfirmModal\(/.test(body), '应先二次确认弹窗再执行删除');
    });

    await t('SME2-6 实时人语预览函数存在并递归渲染 AST（措辞对齐后端 describeExprAst）', () => {
      const m = prcE2.match(/function _exprDescribeNode[\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _exprDescribeNode 函数体');
      const body = m[0];
      assert(/必须大于/.test(prcE2) && /必须不小于/.test(prcE2), '算符人语措辞应对齐后端（含"必须大于"等文言）');
      assert(/window\._exprUpdatePreview\s*=/.test(prcE2), '应存在 _exprUpdatePreview 实时预览挂载函数');
    });
  }

  // ══ SME3 表达式规则消费接线（V5.3 E3，全离线、自清理）══════════════════════
  section('SME3 表达式规则消费接线');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let exprSvc = null, ruleEng = null, whatIfSvc = null, scaleSvc = null, whatIfPredict = null;
    try { ({ expressionRuleService: exprSvc } = require(path.join(R, 'dist/services/expression-rule-service'))); } catch (_) { /* skip */ }
    try { ({ ruleEngineService: ruleEng } = require(path.join(R, 'dist/services/rule-engine-service'))); } catch (_) { /* skip */ }
    try { ({ whatIfService: whatIfSvc } = require(path.join(R, 'dist/services/whatif-service'))); } catch (_) { /* skip */ }
    try { ({ scaleupService: scaleSvc } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (_) { /* skip */ }
    // V6.5 E1/T1-3：What-if 拆成预测层（核心）+ 经济层。第一道规则拦截属工艺侧，
    // 唯一实现随预测层下沉；这里要断言的能力没变，只是改指向真正的持有者。
    try { ({ whatIfPredictService: whatIfPredict } = require(path.join(R, 'dist/services/whatif-predict-service'))); } catch (_) { /* skip */ }
    if (!zdb || !exprSvc || !ruleEng || !whatIfSvc || !whatIfPredict || !scaleSvc || !taskRepo) {
      for (let _i = 0; _i < 4; _i++) skip('SME3 依赖缺失');
    } else {
      const stampE3 = Date.now();
      const fA = 'sme3_a_' + stampE3;
      const fB = 'sme3_b_' + stampE3;
      const fUnknown = 'sme3_unknown_' + stampE3;
      const pc = 'SME3_PC_' + stampE3;
      const ruleIds = [];
      let taskId = null;
      try {
        zdb.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(fA, 'SME3字段A');
        zdb.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(fB, 'SME3字段B');
        zdb.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(fUnknown, 'SME3未知依赖字段');
        zdb.prepare('INSERT INTO process_defs(process_code,process_name) VALUES(?,?)').run(pc,'SME3合成工艺');
        const task = taskRepo.createTask({ task_name: 'SME3表达式消费', task_type: 'current_optimization', task_source: 'manual', confidentiality_level: 'normal', creator_name: '自动测试', target_summary: 'e3' });
        taskId = task.id;
        const hardAst = { t: 'bin', op: '>', l: { t: 'field', code: fA }, r: { t: 'field', code: fB } };
        const hard = exprSvc.save({ name: 'SME3_A大于B_' + stampE3, expr: hardAst, severity: 'hard' });
        ruleIds.push(hard.id);

        await t('SME3-1 What-if 复用第一道拦截，跨字段违规透出', () => {
          const result = whatIfPredict.checkRules(taskId, { [fA]: 20, [fB]: 30 });
          assert(result.passed === false, 'hard 跨字段违规应阻断 What-if 结果');
          assert(result.violations.some(v => String(v.rule_description).includes('[表达式约束]')), 'What-if ruleCheck 应透出表达式违规');
        });

        await t('SME3-2 未知字段跳过并把 loud 警示写入 What-if summary', () => {
          const missingAst = { t: 'bin', op: '>', l: { t: 'field', code: fA }, r: { t: 'field', code: fUnknown } };
          const missing = exprSvc.save({ name: 'SME3缺字段_' + stampE3, expr: missingAst, severity: 'hard' });
          ruleIds.push(missing.id);
          const result = whatIfPredict.checkRules(taskId, { [fA]: 20, [fB]: 10 });
          assert(result.summary.includes('表达式规则·未判定') && result.summary.includes(fUnknown), '缺字段要披露具体未判定原因');
          assert(!result.passed && result.determinate===false,'普通任务遇到硬表达式缺测不能正式放行');
          assert(result.violations.some(v=>v.violation_level==='HARD_VIOLATION'&&v.actual_value===null&&v.limit_value===null),'未取得数值不是已证实越限');
          zdb.prepare('UPDATE expression_rules SET enabled=0 WHERE id=?').run(missing.id); // isolate the independent soft-only scenario below
        });

        await t('SME3-3 非法 AST 保存 IPC 映射为 SCHEMA_VALIDATION_FAILED', () => {
          let threw = false;
          try { exprSvc.save({ name: 'SME3非法', expr: { t: 'const', v: 1 } }); } catch (_) { threw = true; }
          assert(threw, '非法 AST 必须在服务层拒存');
          const ipcSource = fs.readFileSync(path.join(R, 'src', 'main', 'ipc', 'rule.ts'), 'utf8');
          assert(/rule:saveExpressionRule[\s\S]*?ipcErr\(IPC_ERROR_CODES\.SCHEMA_VALIDATION_FAILED/.test(ipcSource), '保存 IPC 必须返回 SCHEMA_VALIDATION_FAILED');
        });

        await t('SME3-4 hard 阻断、soft 仅告警，且 scaleup 风险标记带 severity 与人语描述', () => {
          const scaleHard = exprSvc.save({ name: 'SME3放大hard_' + stampE3, process_code: pc, expr: hardAst, severity: 'hard' });
          ruleIds.push(scaleHard.id);
          const scaleFlags = scaleSvc.assessExpressionRisk(pc, { [fA]: 20 }, { [fB]: { mean: 30 } }, []);
          assert(scaleFlags.some(f => f.kind === 'expression_rule' && f.severity === 'critical' && /\[表达式约束\]/.test(f.note)), 'scaleup hard 违规应进入既有风险列表并带 critical 人语描述');
          zdb.prepare('UPDATE expression_rules SET enabled = 0 WHERE id = ?').run(hard.id);
          zdb.prepare('UPDATE expression_rules SET enabled = 0 WHERE id = ?').run(scaleHard.id);
          const softAst = { t: 'bin', op: '>', l: { t: 'field', code: fB }, r: { t: 'field', code: fA } };
          const soft = exprSvc.save({ name: 'SME3_soft_' + stampE3, expr: softAst, severity: 'soft' });
          ruleIds.push(soft.id);
          const result = ruleEng.checkMLOutput(taskId, { predictions: [{ field_code: fA, predicted_value: 30 }, { field_code: fB, predicted_value: 20 }] });
          assert(result.passed === true, 'soft 表达式违规只能告警，不得阻断');
          assert(result.violations.some(v => v.violation_level === 'SOFT_WARNING'), 'soft 表达式违规应以 SOFT_WARNING 透出');
        });
      } finally {
        for (const id of ruleIds) { try { exprSvc.delete(id); } catch (_) {} }
        if (taskId !== null) { try { zdb.prepare('DELETE FROM analysis_tasks WHERE id = ?').run(taskId); } catch (_) {} }
        try { zdb.prepare('DELETE FROM field_dictionary WHERE field_code IN (?,?,?)').run(fA, fB, fUnknown); } catch (_) {}
        zdb.prepare('DELETE FROM process_defs WHERE process_code=?').run(pc);
      }
    }
  }

  // ══ SMT4 V5.3 T4 放大报告导出（全离线、仅验证组装层）══════════════════════
  section('SMT4 放大报告导出');
  {
    const zdb = dbMod && dbMod.getDatabase ? dbMod.getDatabase() : null;
    let scaleSvcT4 = null;
    try { ({ scaleupService: scaleSvcT4 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) { /* skip */ }
    if (!zdb || !scaleSvcT4) {
      for (let _i = 0; _i < 3; _i++) skip('SMT4 依赖缺失');
    } else {
      const stampT4 = Date.now();
      let projectIdT4 = null;
      try {
        const project = scaleSvcT4.createProject({ name: 'SMT4 放大报告项目 ' + stampT4 });
        projectIdT4 = project.id;
        scaleSvcT4.upsertLevel({ project_id: project.id, level: 'lab', scale_basis: { volume_m3: 1 } });
        scaleSvcT4.upsertLevel({ project_id: project.id, level: 'prod', scale_basis: { volume_m3: 8 } });
        const insertRun = zdb.prepare(`INSERT INTO scaleup_runs
          (project_id, from_level, to_level, scale_ratio, predict_json, risk_json, econ_json, ood, basis_task_id, model_version, ci_k_used, extrapolation_limit_used)
          VALUES (?, 'lab', 'prod', 8, ?, ?, ?, 1, 101, 'smt4-model', 0.5, 10)`);
        const predict = JSON.stringify({ smt4_yield: { mean: 80, ci_low: 75, ci_high: 85 }, smt4_purity: { mean: 99, ci_low: 98, ci_high: 100 } });
        const risk = JSON.stringify({ equipment_risks: [{ field_code: 'smt4_pressure', kind: 'edge_pressure', severity: 'critical', ref: 'SMT4-R01', match: 'node_bound', unit_normalized: true, note: '已归一到 base 单位后定位到所属设备' }], warnings: [] });
        const econ = JSON.stringify({ current_margin: 12, annualized_margin_delta: 3, roi: 0.25, paybackHint: 'SMT4 回收期提示', warnings: [] });
        const runWithoutActual = Number(insertRun.run(project.id, predict, risk, econ).lastInsertRowid);
        const runWithActual = Number(insertRun.run(project.id, predict, risk, econ).lastInsertRowid);
        zdb.prepare("UPDATE scaleup_runs SET actual_json=?, verified_at=datetime('now') WHERE id=?").run(JSON.stringify({ smt4_yield: { value: 82, measured_at: '2026-07-12', source_task_id: 202 }, smt4_purity: { value: 101, measured_at: '2026-07-12', source_task_id: 202 } }), runWithActual);

        await t('SMT4-1 未回录 run 产出必备章节键、免责声明和设备定位说明', () => {
          const report = scaleSvcT4.buildFeasibilityReport(runWithoutActual);
          const keys = Object.keys(report.sections);
          // V6.4 Q1：原断言写死 `keys.length === 8`，新增一个**正当**章节即转红。
          // 它要守的能力是"这些必备章节一个都不能少"，不是"章节总数恰好是 8"，
          // 故改为必备集合的**包含**判定（少一个仍会红），总数不再冻结。
          const required = ['basic_information_and_provenance', 'prediction_results', 'equipment_risks', 'economic_estimate', 'pi_similarity_and_topology_difference', 'actual_comparison', 'conclusion_and_limitations', 'mechanism_check', 'cross_process_scope_and_feasibility'];
          for (const key of required) assert(keys.includes(key), `应包含 ${key}`);
          assert(keys.length >= required.length, `章节数不得少于必备集合：${keys.length} < ${required.length}`);
          assert(report.disclaimer.includes('本报告基于模型推演生成') || report.disclaimer.includes('This report is generated from model simulation'), '免责声明必须存在');
          assert(report.html.includes(report.disclaimer), '免责声明必须写入 HTML 页脚');
          assert(report.html.includes('node_bound') && (report.html.includes('Normalized') || report.html.includes('已归一')), '风险清单应保留匹配方式及单位归一标注');
        });

        await t('SMT4-2 已回录 run 产出预测与实测对比，并计算 CI 命中', () => {
          const report = scaleSvcT4.buildFeasibilityReport(runWithActual);
          const actual = report.sections.actual_comparison;
          assertEq(actual.available, true, '已回录 run 应标记 available');
          const rows = actual.entries;
          assert(Array.isArray(rows), '实测章节应含 entries');
          const hit = rows.find((row) => row.field_code === 'smt4_yield');
          const miss = rows.find((row) => row.field_code === 'smt4_purity');
          assertEq(hit.ci_hit, true, '82 应命中 [75,85]');
          assertEq(miss.ci_hit, false, '101 不应命中 [98,100]');
        });

        await t('SMT4-3 IPC 与 preload 暴露报告组装通道，仍复用通用 PDF/Word 导出', () => {
          const ipcSource = fs.readFileSync(path.join(R, 'src/main/ipc/scaleup.ts'), 'utf8');
          const preloadSource = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf8');
          assert(ipcSource.includes("ipcMain.handle('scaleup:exportFeasibilityReport'"), '应注册 scaleup:exportFeasibilityReport');
          assert(/\bctx\.requireAuth\(\)/.test(ipcSource) && ipcSource.includes("ipcErr('EXPORT_REPORT_FAILED'"), '报告 IPC 应具备鉴权与专用错误码');
          assert(preloadSource.includes('exportFeasibilityReport: (runId: number)'), 'preload 应暴露 exportFeasibilityReport(runId)');
          assert(preloadSource.includes('report:exportPdf') && preloadSource.includes('report:exportDoc'), '既有 PDF/Word 导出通道必须保留');
        });
      } finally {
        if (projectIdT4 !== null) {
          try { zdb.prepare('DELETE FROM scaleup_runs WHERE project_id=?').run(projectIdT4); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_levels WHERE project_id=?').run(projectIdT4); } catch (_) {}
          try { zdb.prepare('DELETE FROM scaleup_projects WHERE id=?').run(projectIdT4); } catch (_) {}
        }
      }
    }
  }

  // ══ SMT4-UI V5.3 T4 前端半边：放大可行性报告导出入口（静态断言）══════════
  section('SMT4-UI 报告导出入口静态断言');
  {
    const pscT4 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');

    await t('SMT4-UI-1 run 卡渲染导出报告按钮，弹窗调用 exportFeasibilityReport', () => {
      assert(/scaleupShowExportReportModal\(/.test(pscT4), 'run 卡应绑定 scaleupShowExportReportModal');
      const modalFn = pscT4.match(/window\.scaleupShowExportReportModal\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(modalFn, '应能定位 scaleupShowExportReportModal 函数体');
      const exportFn = pscT4.match(/window\.scaleupExportFeasibilityReport\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(exportFn, '应能定位 scaleupExportFeasibilityReport 函数体');
      assert(/window\.api\.scaleup\.exportFeasibilityReport\(runId\)/.test(exportFn[0]), '导出函数应调用 exportFeasibilityReport(runId)');
    });

    await t('SMT4-UI-2 导出走通用 report.exportPdf/exportDoc 复用通道，未自造入参形状', () => {
      const exportFn = pscT4.match(/window\.scaleupExportFeasibilityReport\s*=\s*async function[\s\S]*?\n};/)[0];
      assert(/window\.api\.report\.exportPdf\(data\.html, fileName\)/.test(exportFn), '应复用 report.exportPdf(html, fileName)');
      assert(/window\.api\.report\.exportDoc\(data\.html, fileName\)/.test(exportFn), '应复用 report.exportDoc(html, fileName)');
    });

    await t('SMT4-UI-3 导出失败与生成失败均有 toast 提示，按钮 loading 态 finally 恢复', () => {
      const exportFn = pscT4.match(/window\.scaleupExportFeasibilityReport\s*=\s*async function[\s\S]*?\n};/)[0];
      assert(/showToast\(_scaleupErr\(res, t\('报告生成失败'\)\), 'error'\)/.test(exportFn), '报告组装失败应 toast');
      assert(/showToast\(_scaleupErr\(out, t\('导出失败'\)\), 'error'\)/.test(exportFn), 'PDF/Word 写出失败应 toast');
      assert(/} finally \{[\s\S]*?btn\.disabled = false/.test(exportFn), '按钮 loading 态应在 finally 中恢复');
    });
  }

  // ══ SMW2 V5.3 W2：Sobol 一阶指数受限模式（离线纯函数 + 静态断言）══════════════
  section('SMW2 Sobol 受限模式');
  {
    let sobolMod = null;
    try { sobolMod = require(path.join(R, 'dist/services/scaleup-service')); } catch (e) { /* skip */ }
    if (!sobolMod || !sobolMod.deriveSobolSampleSize || !sobolMod.estimateSobolS1) {
      for (let _i = 0; _i < 6; _i++) skip('SMW2 依赖缺失（dist/scaleup-service）');
    } else {

    await t('SMW2-1 预算校验：字段>4 或预算不足报错，且消息含「Morris」引导（不静默降级）', () => {
      assertEq(sobolMod.SOBOL_MAX_FIELDS, 4, '字段硬上限应为 4');
      assertEq(sobolMod.SOBOL_MAX_CALLS, 300, '调用硬上限应为 300');
      // 5 个字段 → 报错并引导 Morris
      let e5 = null;
      try { sobolMod.deriveSobolSampleSize(5); } catch (e) { e5 = e; }
      assertNotNull(e5, '5 字段应抛错');
      assert(/Morris/.test(e5.message), `5 字段错误应引导改用 Morris，实际：${e5.message}`);
      // 预算不足（maxCalls 过小 → N<最小样本，等价「超 300 调用」语义）→ 报错并引导 Morris
      let eBudget = null;
      try { sobolMod.deriveSobolSampleSize(4, 40); } catch (e) { eBudget = e; }
      assertNotNull(eBudget, '预算不足应抛错');
      assert(/Morris/.test(eBudget.message), `预算不足错误应引导改用 Morris，实际：${eBudget.message}`);
    });

    await t('SMW2-2 Saltelli 调用数反推：k=2/3/4 时 N×(k+2)≤300 且 N=floor(300/(k+2))', () => {
      [2, 3, 4].forEach((k) => {
        const { N, totalCalls } = sobolMod.deriveSobolSampleSize(k);
        assertEq(N, Math.floor(300 / (k + 2)), `k=${k} 的基样本量 N 应为 floor(300/(k+2))`);
        assertEq(totalCalls, N * (k + 2), `k=${k} 总调用应为 N×(k+2)`);
        assert(totalCalls <= 300, `k=${k} 总调用应 ≤300，实际 ${totalCalls}`);
        assert(N >= 8, `k=${k} 的 N 应 ≥ 最小样本量 8`);
      });
    });

    await t('SMW2-3 S1 估计器：f=X1+2·X2（均匀独立）→ S1_2>S1_1 且量级合理（0.2/0.8 附近）', () => {
      // 本地确定性 PRNG（与被测无关，仅生成可复现样本）
      let a = 0x1234abcd >>> 0;
      const rnd = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let x = Math.imul(a ^ (a >>> 15), 1 | a); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
      const f = (r) => r[0] + 2 * r[1];
      const N = 4000;
      const A = [], B = [];
      for (let j = 0; j < N; j++) { A.push([rnd(), rnd()]); B.push([rnd(), rnd()]); }
      const yA = A.map(f), yB = B.map(f);
      // AB_i = A 行仅第 i 列换成 B 的同列（Jansen 一阶约定）
      const yAB0 = A.map((row, j) => f([B[j][0], row[1]]));
      const yAB1 = A.map((row, j) => f([row[0], B[j][1]]));
      const est = sobolMod.estimateSobolS1(yA, yB, [yAB0, yAB1]);
      assert(est.s1[1] > est.s1[0], `S1_2 应大于 S1_1，实际 ${JSON.stringify(est.s1)}`);
      assert(Math.abs(est.s1[0] - 0.2) < 0.08, `S1_1 应约 0.2，实际 ${est.s1[0]}`);
      assert(Math.abs(est.s1[1] - 0.8) < 0.08, `S1_2 应约 0.8，实际 ${est.s1[1]}`);
      assert(est.s1.every((v) => v >= 0 && v <= 1), 'S1 应截断到 [0,1]');
    });

    await t('SMW2-4 默认 method 不传 = Morris 路径不受影响（服务源码静态断言）', () => {
      const svcSrc = fs.readFileSync(path.join(R, 'src', 'services', 'scaleup-service.ts'), 'utf8');
      // 方法路由：未知/缺省一律回退 morris；仅显式 sobol 走受限路径
      assert(/=== 'sobol' \? 'sobol' : 'morris'/.test(svcSrc), '方法路由应默认回退 Morris');
      assert(/method === 'sobol'[\s\S]*assessGlobalSensitivitySobol/.test(svcSrc), '仅 sobol 分支调用 Sobol 子例程');
      // Morris 既有返回体 method:'morris' 保留
      assert(/method: 'morris', fields, trajectories: r/.test(svcSrc), 'Morris 返回体应保持 method=morris 且行为不变');
    });

    await t('SMW2-UI-1 敏感度盒新增「全局敏感度方法」下拉，含 Morris/Sobol 两项默认 Morris', () => {
      const psc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');
      assert(/id="suSensMethod"/.test(psc), '应有 suSensMethod 方法下拉');
      assert(/value="morris" selected/.test(psc), 'Morris 应为默认选项');
      assert(/value="sobol"[\s\S]*Sobol 一阶（≤4 字段）/.test(psc), '应有 Sobol 一阶（≤4 字段）选项');
    });

    await t('SMW2-UI-2 选 Sobol 时把 method 带给 globalSensitivity，超限/失败 toast 后端中文 message', () => {
      const psc = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');
      const fn = psc.match(/window\.scaleupAssessRisk\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(fn, '应能定位 scaleupAssessRisk 函数体');
      assert(/window\.api\.scaleup\.globalSensitivity\(\{ run_id: data\.run_id, fields: fields, method: 'sobol' \}\)/.test(fn[0]), 'Sobol 应带 method 调用 globalSensitivity');
      assert(/fields\.length > 4[\s\S]*Sobol 一阶法字段过多/.test(fn[0]), '客户端应预检 ≤4 字段并引导 Morris');
      assert(/_scaleupErr\(sobolRes, t\('Sobol 全局敏感度失败'\)\)/.test(fn[0]), '失败应 toast 后端中文 message');
    });
    }
  }

  // ══ SMW3 自由文本表达式解析（V5.3 W3，纯函数、无 DOM 依赖）══════════════════
  section('SMW3 自由文本表达式解析');
  {
    const parserPath = path.join(R, 'src', 'renderer', 'pages', 'expr-free-text-parser.js');
    let P = null;
    try { P = require(parserPath); } catch (e) { /* skip */ }
    if (!P) {
      for (let _i = 0; _i < 10; _i++) skip('SMW3 依赖缺失（expr-free-text-parser.js）');
    } else {
      const FIELDS = [
        { code: 'react_temp', name: '反应温度' },
        { code: 'jacket_temp', name: '夹套温度' },
        { code: 'c_field', name: 'C' },
        { code: 'flow_a', name: '流量' },
        { code: 'flow_b', name: '流量' }, // 同名不同 code → 触发多义
      ];

      await t('SMW3-1 「A > B + 5 且 C <= 2」解析出正确嵌套 AST', () => {
        const r = P.parseExprFreeText('反应温度 > 夹套温度 + 5 且 C <= 2', FIELDS);
        assert(r.ok, 'ok=true，实际：' + JSON.stringify(r));
        assertEq(r.ast.t, 'bin', '根节点应为 bin');
        assertEq(r.ast.op, 'and', '根算符应为 and（且）');
        const left = r.ast.l;
        assertEq(left.t, 'bin', '左子树应为比较 bin');
        assertEq(left.op, '>', '左子树比较符应为 >');
        assertEq(left.l.t, 'field', '左操作数应为 field');
        assertEq(left.l.code, 'react_temp', '左操作数应消解为 react_temp');
        assertEq(left.r.t, 'bin', '右操作数应为算术 bin（夹套温度+5）');
        assertEq(left.r.op, '+', '右操作数算符应为 +');
        assertEq(left.r.l.code, 'jacket_temp', '算术左项应为 jacket_temp');
        assertEq(left.r.r.v, 5, '算术右项应为常量 5');
        const right = r.ast.r;
        assertEq(right.t, 'bin', '右子树应为比较 bin');
        assertEq(right.op, '<=', '右子树比较符应为 <=');
        assertEq(right.l.code, 'c_field', '右子树左操作数应消解为 c_field');
        assertEq(right.r.v, 2, '右子树右操作数应为常量 2');
      });

      await t('SMW3-2 中文算符别名（且/或/非）归一到 AST op 白名单（and/or/not）', () => {
        const rAnd = P.parseExprFreeText('C > 1 且 C < 9', FIELDS);
        assert(rAnd.ok && rAnd.ast.op === 'and', '且 应归一为 and');
        const rOr = P.parseExprFreeText('C > 1 或 C < 9', FIELDS);
        assert(rOr.ok && rOr.ast.op === 'or', '或 应归一为 or');
        const rNot = P.parseExprFreeText('非 C > 1', FIELDS);
        assert(rNot.ok, '非 前缀应可解析，实际：' + JSON.stringify(rNot));
        assertEq(rNot.ast.t, 'not', '非 应产出 not 节点');
        assertEq(rNot.ast.x.op, '>', 'not 内部应为原比较');
        // 符号别名 && || ! 同样归一
        const rSym = P.parseExprFreeText('C > 1 && C < 9', FIELDS);
        assert(rSym.ok && rSym.ast.op === 'and', '&& 应归一为 and');
        const rSymOr = P.parseExprFreeText('C > 1 || C < 9', FIELDS);
        assert(rSymOr.ok && rSymOr.ast.op === 'or', '|| 应归一为 or');
        const rSymNot = P.parseExprFreeText('!C > 1', FIELDS);
        assert(rSymNot.ok && rSymNot.ast.t === 'not', '! 应归一为 not');
      });

      await t('SMW3-3 非法字符报错，含人语提示与位置定位', () => {
        const r = P.parseExprFreeText('C > 1 ; C < 2', FIELDS);
        assert(r.ok === false, '含分号应解析失败');
        assertEq(r.stage, 'tokenize', '应在 tokenize 阶段失败');
        assert(/第 \d+ 个字符/.test(r.error), '错误应含位置定位，实际：' + r.error);
        assert(r.error.indexOf(';') >= 0 || r.error.indexOf('；') >= 0, '错误应回显非法字符本身，实际：' + r.error);
        assertEq(r.pos, 7, '分号在第 7 个字符');
      });

      await t('SMW3-4 括号优先级正确：(C + 1) * 2 > 4 等价于先加后乘', () => {
        const r = P.parseExprFreeText('( C + 1 ) * 2 > 4', FIELDS);
        assert(r.ok, '应解析成功，实际：' + JSON.stringify(r));
        assertEq(r.ast.op, '>', '根应为比较 >');
        assertEq(r.ast.l.op, '*', '左操作数应为乘法（括号已提升优先级）');
        assertEq(r.ast.l.l.op, '+', '乘法左子树应为括号内的加法');
        assertEq(r.ast.l.l.l.code, 'c_field', '加法左项应为 C 字段');
        assertEq(r.ast.l.r.v, 2, '乘数应为 2');
        assertEq(r.ast.r.v, 4, '比较右侧应为常量 4');
        // 不加括号则乘法优先于加法，结构应不同（回归对照）
        const r2 = P.parseExprFreeText('C + 1 * 2 > 4', FIELDS);
        assert(r2.ok, '对照用例应解析成功');
        assertEq(r2.ast.l.op, '+', '无括号时根左侧算术应为加法（乘先算）');
        assertEq(r2.ast.l.r.op, '*', '加法右子树应为乘法 1*2');
      });

      await t('SMW3-5 深度/节点数超限拒绝（结构校验阶段）', () => {
        // 构造 40 个 C>1 用 且 连接（约 160 token，低于 MAX_TOKENS=200 不被 token 上限
        // 先拦）→ 节点数 159 远超 MAX_NODES=50，深度/节点数先触发哪个都算拒存
        const parts = [];
        for (let i = 0; i < 40; i++) parts.push('C > 1');
        const bigExpr = parts.join(' 且 ');
        const r = P.parseExprFreeText(bigExpr, FIELDS);
        assert(r.ok === false, '超上限应拒绝');
        assertEq(r.stage, 'validate', '应在 validate 阶段被拒');
        assert(/节点数超过上限|嵌套深度超过上限|node count exceeds|nesting depth exceeds/.test(r.error), '错误应说明超限原因，实际：' + r.error);

        // 深度：用括号叠算术右侧 15 层嵌套算术触发深度超限
        let deep = 'C';
        for (let i = 0; i < 15; i++) deep = '(' + deep + ' + 1)';
        const rDeep = P.parseExprFreeText(deep + ' > 1', FIELDS);
        assert(rDeep.ok === false, '超深度上限应拒绝');
        assertEq(rDeep.stage, 'validate', '应在 validate 阶段被拒');
        assert(/嵌套深度超过上限|nesting depth exceeds/.test(rDeep.error), '错误应说明深度超限，实际：' + rDeep.error);
      });

      await t('SMW3-6 源文本静态断言：模块无 eval/Function/new Function', () => {
        const src = fs.readFileSync(parserPath, 'utf8');
        assert(!/\beval\s*\(/.test(src), '不应出现 eval(');
        assert(!/\bnew\s+Function\s*\(/.test(src), '不应出现 new Function(');
        assert(!/(^|[^.\w])Function\s*\(/.test(src), '不应出现裸 Function( 调用');
      });

      await t('SMW3-7 字段名匹配层：唯一命中', () => {
        const m = P.matchField('反应温度', FIELDS);
        assertEq(m.status, 'unique', '唯一名称应唯一命中');
        assertEq(m.code, 'react_temp', '应消解到 react_temp');
        const mCode = P.matchField('jacket_temp', FIELDS);
        assertEq(mCode.status, 'unique', '编码本身也应可唯一命中');
        assertEq(mCode.code, 'jacket_temp', '应消解为自身编码');
      });

      await t('SMW3-8 字段名匹配层：多义（同名多编码）', () => {
        const m = P.matchField('流量', FIELDS);
        assertEq(m.status, 'ambiguous', '同名不同 code 应判定为多义');
        assertEq(m.candidates.length, 2, '应返回两个候选');
        const codes = m.candidates.map((c) => c.code).sort();
        assertEq(codes.join(','), 'flow_a,flow_b', '候选应含两个 code');

        // 解析层：整条表达式在遇到多义字段时暂停，返回候选供 UI 弹选择
        const r = P.parseExprFreeText('流量 > 1', FIELDS);
        assert(r.ok === false && r.stage === 'ambiguous', '多义字段应使解析暂停并返回 ambiguous');
        assertEq(r.name, '流量', '应回显触发多义的字段名');
        assertEq(r.candidates.length, 2, '应携带候选清单');

        // 用户选定后通过 overrides 重新解析应成功
        const overrides = {};
        overrides[r.name] = r.candidates[0].code;
        const r2 = P.parseExprFreeText('流量 > 1', FIELDS, overrides);
        assert(r2.ok, '带 overrides 重新解析应成功，实际：' + JSON.stringify(r2));
        assertEq(r2.ast.l.code, r.candidates[0].code, '应消解为用户选定的候选 code');
      });

      await t('SMW3-9 字段名匹配层：零命中', () => {
        const m = P.matchField('不存在的字段XYZ', FIELDS);
        assertEq(m.status, 'none', '不存在的字段名应为零命中');
        const r = P.parseExprFreeText('不存在的字段XYZ > 1', FIELDS);
        assert(r.ok === false, '零命中字段应解析失败');
        assertEq(r.stage, 'missing', '应在 missing 阶段失败');
        assert(r.error.indexOf('不存在的字段XYZ') >= 0, '错误应回显字段名，实际：' + r.error);
      });

      await t('SMW3-10 超长/超深输入在解析前被 token 上限拦截（不爆栈、人语报错）', () => {
        // Fable 安全评审补：3000 个连续左括号若进入递归下降会先于 MAX_DEPTH 校验爆栈
        // （RangeError 非 ParseError），MAX_TOKENS 上限须在 tokenize 后直接拦下。
        const bomb = '('.repeat(3000) + 'C > 1' + ')'.repeat(3000);
        const r = P.parseExprFreeText(bomb, FIELDS);
        assert(r.ok === false, '超长输入应解析失败而非抛未捕获异常');
        assertEq(r.stage, 'tokenize', '应在 tokenize 阶段被 token 上限拦截');
        assert(/表达式过长|too long/.test(r.error), '错误应为人语超长提示，实际：' + r.error);
        assertEq(typeof P.MAX_TOKENS, 'number', 'MAX_TOKENS 应导出供断言');
      });
    }
  }

  // ══ SMX3 驾驶舱跨中心接力链接（V5.3 X3，纯前端静态接线断言）══════════════════
}

module.exports = { run: runExpressionScaleupParsing };

