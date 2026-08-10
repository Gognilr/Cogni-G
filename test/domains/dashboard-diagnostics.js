'use strict';

/**
 * V6.3 Q1：跨中心接力、结果 schema 与诊断字段对齐测试域（SMX3/SMX5/SMX1/SMX1-UI）。
 */
async function runDashboardDiagnostics({
  R, path, fs, db, dbMod, taskRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  // ══ SMX3 驾驶舱跨中心接力链接（V5.3 X3，纯前端静态接线断言）══════════════════
  section('SMX3 驾驶舱跨中心接力链接');
  {
    const pecX3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-economics-center.js'), 'utf8');
    const pdbX3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-dashboard.js'), 'utf8');
    const enX3 = fs.readFileSync(path.join(R, 'src', 'renderer', 'locales', 'en.js'), 'utf8');

    await t('SMX3-1 economics 侧：What-if 结果面板存在「转放大推演」按钮，绑定 _econTransferToScaleup', () => {
      const m = pecX3.match(/function _econWhatIfResultHtml\([\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _econWhatIfResultHtml 函数体');
      const body = m[0];
      // P1-4 事件委托迁移：内联 onclick → gwAction。原意不变：按钮绑 _econTransferToScaleup。
      assert(/gwAction\('econ\.transferToScaleup'\)/.test(body), '结果面板应含转放大推演按钮，绑定 econ.transferToScaleup');
      assert(/t\('转放大推演'\)/.test(body), '按钮文案应走 t() 国际化');
    });

    await t('SMX3-2 economics 侧：_econTransferToScaleup 仅做导航 + toast，复用既有 openScaleupWithProcess 跨中心导航模式（不新造路由跳转）', () => {
      const m = pecX3.match(/window\._econTransferToScaleup\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 _econTransferToScaleup 函数体');
      const body = m[0];
      assert(/if \(!_econWhatIfProcessCode\)[\s\S]*?return;/.test(body), '未绑定工艺时应 toast 并中止');
      assert(/showToast\(t\('已从 What-if 携带工况上下文，请选择目标项目'\)/.test(body), '应携带工况点提示文案');
      assert(/window\.openScaleupWithProcess\(_econWhatIfProcessCode\)/.test(body), '应直接复用既有 openScaleupWithProcess 导航函数，不新造跳转方式');
      assert(!/switchPage\('page-scaleup-center'\)/.test(body), '不应绕过 openScaleupWithProcess 自行 switchPage');
    });

    // V6.0 Q3：dashboard 放大↔实验互链已随实验设计中心退役移除；Q5 清账删除失效 SMX3-3/4 断言。

    await t('SMX3-5 新增文案已同步 en.js（转放大推演 / 未绑定工艺提示 / 携带上下文提示）', () => {
      assert(/'转放大推演':\s*'[^']+'/.test(enX3), 'en.js 应含「转放大推演」译文');
      assert(/'当前任务未绑定工艺，无法转放大推演':\s*'[^']+'/.test(enX3), 'en.js 应含未绑定工艺提示译文');
      assert(/'已从 What-if 携带工况上下文，请选择目标项目':\s*'[^']+'/.test(enX3), 'en.js 应含携带上下文提示译文');
    });
  }

  // ══ SMX5 结果 JSON schema 断言（V5.3 X5）════════════════════════════════
  section('SMX5 结果 JSON schema 断言');
  {
    let scaleupSchemasX5 = null;
    try { scaleupSchemasX5 = require(path.join(R, 'dist/services/schemas/scaleup-json-schemas')); } catch (e) { /* skip */ }
    if (!scaleupSchemasX5 || !scaleupSchemasX5.assertScaleupResultJson) {
      for (let _i = 0; _i < 6; _i++) skip('SMX5 依赖缺失（scaleup-json-schemas）');
    } else {
      const assertSchema = scaleupSchemasX5.assertScaleupResultJson;
      const mustThrowKey = (kind, value, key) => {
        let err = null;
        try { assertSchema(kind, value); } catch (e) { err = e; }
        assertNotNull(err, kind + ' 缺键必须抛错');
        assert(String(err.message).includes(key), kind + ' 错误消息必须含键名，实际：' + err.message);
      };

      await t('SMX5-1 四类 JSON 缺关键键均阻断，错误含缺失键名', () => {
        mustThrowKey('predict_json', { smx5_yield: { mean: 80, ci_low: 75 } }, 'ci_high');
        mustThrowKey('risk_json', { run_id: 1, target_boundary_risks: [], equipment_risks: [], warnings: [] }, 'risk_screening_index');
        mustThrowKey('econ_json', { run_id: 1, calc: {}, vsCurrentMargin: 1, roi: 0.1, paybackHint: 'x', warnings: [] }, 'currency');
        mustThrowKey('actual_json', { smx5_yield: { measured_at: null } }, 'value');
      });

      await t('SMX5-2 四类合法对象允许通过（扩展键保持宽松）', () => {
        assertSchema('predict_json', { smx5_yield: { mean: 80, ci_low: 75, ci_high: 85, extension: true } });
        assertSchema('risk_json', { run_id: 1, risk_screening_index: 0.2, risk_screening_method: 'heuristic_v1', calibrated: false, target_boundary_risks: [], equipment_risks: [], warnings: [], extension: true });
        assertSchema('econ_json', { run_id: 1, calc: { currency: 'CNY', gross_margin: 10, product_revenue: 20, raw_cost: 5, energy_cost: 5 }, vsCurrentMargin: 1, roi: 0.1, paybackHint: 'x', warnings: [] });
        assertSchema('actual_json', { smx5_yield: { value: 82, measured_at: null, source_task_id: null } });
      });

      await t('SMX5-3 四个运行期写入点均在落库前调用集中断言，What-if 未写 scaleup_runs', () => {
        const source = fs.readFileSync(path.join(R, 'src', 'services', 'scaleup-service.ts'), 'utf8');
        const whatIfSource = fs.readFileSync(path.join(R, 'src', 'services', 'whatif-service.ts'), 'utf8');
        for (const kind of ['predict_json', 'actual_json', 'econ_json', 'risk_json']) {
          assert(source.includes("assertScaleupResultJson('" + kind + "'"), 'scaleup-service 应在 ' + kind + ' 写入前接线');
        }
        assert(!/scaleup_runs/.test(whatIfSource), 'whatif-service 不应存在未接线的 scaleup_runs 写入点');
      });
    }
  }

  // ══ SMX1 诊断字段对齐（V5.3 X1，服务层）═══════════════════════════════════
  section('SMX1 诊断字段对齐（服务）');
  {
    let diagSvcX1 = null;
    try { ({ diagnosisService: diagSvcX1 } = require(path.join(R, 'dist/services/diagnosis-service'))); } catch (e) { /* skip */ }
    if (!diagSvcX1 || !db) {
      for (let _i = 0; _i < 3; _i++) skip('SMX1 依赖缺失（diagnosis-service）');
    } else {
      const suffix = String(Date.now());
      const fieldCode = `smx1_reactor_temp_${suffix}`;
      const fieldName = `SMX1反应温度${suffix}`;
      const legacyText = `${fieldName}超标`;
      const codedLabelA = `温度偏高${suffix}`;
      const codedLabelB = `反应温度异常${suffix}`;
      const legacyOther = `SMX1历史文本${suffix}`;
      const parentA = `SMX1原因A${suffix}`;
      const parentB = `SMX1原因B${suffix}`;
      const parentC = `SMX1原因C${suffix}`;
      const parentD = `SMX1原因D${suffix}`;

      try {
        db.prepare('INSERT INTO field_dictionary (field_code, field_name, field_category, standard_field_type) VALUES (?,?,?,?)')
          .run(fieldCode, fieldName, 'process', 'temperature');

        await t('SMX1-1 v21 已补 causal_edges.field_code，历史无码行保持 NULL', () => {
          const column = db.prepare("SELECT 1 FROM pragma_table_info('causal_edges') WHERE name='field_code'").get();
          assert(!!column, 'causal_edges 应有 field_code 列');
          db.prepare('INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES (?,?,?,?,?)')
            .run(parentA, legacyOther, 0.5, 1, 'inferred');
          const row = db.prepare('SELECT field_code FROM causal_edges WHERE parent=? AND child=?').get(parentA, legacyOther);
          assert(row && row.field_code === null, '未传 field_code 的历史写入应保持 NULL');
        });

        await t('SMX1-2 症状双索引：同字段的不同文本按编码聚合，无码边按文本回退', () => {
          db.prepare('INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type, field_code) VALUES (?,?,?,?,?,?)')
            .run(parentB, codedLabelA, 0.5, 1, 'inferred', fieldCode);
          db.prepare('INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type, field_code) VALUES (?,?,?,?,?,?)')
            .run(parentC, codedLabelB, 0.5, 1, 'inferred', fieldCode);
          db.prepare('INSERT INTO causal_edges (parent, child, p_value, sample_count, edge_type) VALUES (?,?,?,?,?)')
            .run(parentD, legacyText, 0.5, 1, 'inferred');
          const symptoms = diagSvcX1.listSymptoms().causal;
          const coded = symptoms.filter(s => s.field_code === fieldCode && s.matched_by === 'field_code');
          assertEq(coded.length, 1, '同一 field_code 的不同标签文本应只返回一项');
          assertEq(coded[0].name, fieldName, '编码项应使用 field_dictionary.field_name 展示');
          const fallback = symptoms.find(s => s.name === legacyText && s.matched_by === 'text');
          assertNotNull(fallback, '无码历史标签应按原文本并列返回');
        });

        await t('SMX1-3 对齐建议命中且只读，不改写历史边', () => {
          const before = db.prepare('SELECT field_code FROM causal_edges WHERE parent=? AND child=?').get(parentD, legacyText);
          const suggestions = diagSvcX1.listAlignmentSuggestions();
          const item = suggestions.find(s => s.tag_text === legacyText);
          assertNotNull(item, '应列出无码历史标签');
          assert(item.occurrence_count >= 1, '应返回出现次数');
          assert(item.candidates.some(c => c.field_code === fieldCode && c.field_name === fieldName), '应按字段名包含关系给出候选字段');
          const after = db.prepare('SELECT field_code FROM causal_edges WHERE parent=? AND child=?').get(parentD, legacyText);
          assertEq(after.field_code, before.field_code, '只读建议调用后不得改写历史 field_code');
        });
      } finally {
        db.prepare('DELETE FROM causal_edges WHERE parent IN (?,?,?,?)').run(parentA, parentB, parentC, parentD);
        db.prepare('DELETE FROM field_dictionary WHERE field_code=?').run(fieldCode);
      }
    }
  }

  // ══ SMX1-UI 诊断字段对齐前端静态断言（V5.3 X1，UI 半边）══════════════════
  section('SMX1-UI 诊断字段对齐前端静态断言');
  {
    const pdcX1 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-decision-center.js'), 'utf8');
    // V6.4 O64-4：模型治理页已把「异常诊断」「因果分析」两个 Tab 搬到
    // src/renderer/pages/ml-monitor/ 下。本断言守的是"这套实现存在于模型治理页的代码里"，
    // 不是"它恰好在某个文件名里"，故按目录读全量——否则拆文件会静默削弱本门。
    const pmlX1 = [
      fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-ml-monitor.js'), 'utf8'),
      ...fs.readdirSync(path.join(R, 'src', 'renderer', 'pages', 'ml-monitor'))
        .filter(f => f.endsWith('.js'))
        .map(f => fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'ml-monitor', f), 'utf8')),
    ].join('\n');

    await t('SMX1-UI-1 打标 Drawer 含「关联字段」下拉，选中值随 tag 对象并入 field_code', () => {
      assert(/rejection-field-selectors/.test(pdcX1), 'Drawer 应含关联字段下拉容器 rejection-field-selectors');
      assert(/rejection-tag-field-select/.test(pdcX1), '应渲染 class=rejection-tag-field-select 的下拉');
      assert(/window\.api\.dict\.listFields\(\)/.test(pdcX1), '字段候选应来自 dict.listFields（人语字段名为主）');
      const submitFn = pdcX1.match(/window\._submitRejectionDrawer\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(submitFn, '应能定位 _submitRejectionDrawer 函数体');
      assert(/if \(fc\) tag\.field_code = fc;/.test(submitFn[0]), '已选字段应并入 tag.field_code（可选，不选则不带该键）');
    });

    await t('SMX1-UI-2 对齐建议清单调用 alignmentSuggestions 且无任何写操作调用', () => {
      const fn = pmlX1.match(/window\.mlDiagShowAlignmentSuggestions\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(fn, '应能定位 mlDiagShowAlignmentSuggestions 函数体');
      const body = fn[0];
      assert(/window\.api\.diag\.alignmentSuggestions\(\)/.test(body), '应调用 diag.alignmentSuggestions()');
      assert(!/window\.api\.(dict|graph|rule)\.\w*(upsert|delete|update|decide|set)/i.test(body), '对齐建议清单必须纯只读，不得出现写操作调用');
      assert(/data-panel/.test(body) || /gw-card/.test(body), '内容区应有 gw-card/data-panel 容器（UX 公约④）');
      assert(/仅为建议清单，不会自动改写历史数据/.test(body), '应有「仅为建议清单」的说明文案');
      assert(/历史标签均已关联或无可对齐项/.test(body), '空态应给出「历史标签均已关联或无可对齐项」文案');
    });

    await t('SMX1-UI-3 文案 escapeHtml/t() 合规抽查（人语字段名优先，编码次要标注）', () => {
      const fn = pmlX1.match(/window\.mlDiagShowAlignmentSuggestions\s*=\s*async function[\s\S]*?\n};/)[0];
      assert(/escapeHtml\(s\.tag_text/.test(fn), '历史标签文本上屏必须 escapeHtml');
      assert(/escapeHtml\(c\.field_name \|\| c\.field_code\)/.test(fn), '候选字段应人语 field_name 优先展示');
      const selHtml = pdcX1.match(/function _rjFieldOptionsHtml[\s\S]*?\n}/)[0];
      assert(/escapeHtml\(name\)/.test(selHtml) && /escapeHtml\(code\)/.test(selHtml), '关联字段下拉选项应 escapeHtml 且字段名优先、编码次标注');
      assert(/icon\('list'/.test(pmlX1.slice(pmlX1.indexOf('历史标签对齐建议') - 200, pmlX1.indexOf('历史标签对齐建议') + 50)), '入口按钮应用 window.icon()（无 emoji）');
    });
  }

}

module.exports = { run: runDashboardDiagnostics };
