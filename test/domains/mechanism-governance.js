'use strict';

/**
 * V6.3 Q1：机理关联式库、校核与管理 UI 测试域（SMM1/SMM2/SMM4/SMM5-UI）。
 */
async function runMechanismGovernance({
  R, path, fs, db, dbMod, taskRepo, ruleRepo, C,
  section, t, skip, assert, assertEq, assertGt, assertNotNull, assertArr,
}) {
  // ══ SMM1 V5.4 M1 表达式函数白名单（全离线、自清理）═══════════════════════
  section('SMM1 V5.4 M1 表达式函数白名单');
  {
    let exprM1 = null, parserM1 = null;
    try { exprM1 = require(path.join(R, 'dist/services/expression-rule-service')); } catch (_) { /* skip */ }
    try { parserM1 = require(path.join(R, 'src/renderer/pages/expr-free-text-parser.js')); } catch (_) { /* skip */ }
    if (!exprM1 || !parserM1 || !db) {
      for (let _i = 0; _i < 13; _i++) skip('SMM1 依赖缺失（expression-rule-service / parser）');
    } else {
      const { validateExprAst, evaluateExprAst, evaluateExprNumeric, ExprEvalSkip, expressionRuleService } = exprM1;
      const n = (v) => ({ t: 'const', v });
      const fn = (name, args) => ({ t: 'fn', name, args });
      const stamp = Date.now();
      const field = 'smm1_value_' + stamp;
      const ruleIds = [];
      db.prepare('INSERT INTO field_dictionary (field_code, field_name) VALUES (?,?)').run(field, 'SMM1数值');

      await t('SMM1-1 白名单外函数和错误元数必须拒存', () => {
        assert(!validateExprAst(fn('evil', [n(1)]), { root: 'number' }).ok, '白名单外函数必须拒绝');
        assert(!validateExprAst(fn('pow', [n(2)]), { root: 'number' }).ok, 'pow 元数错误必须拒绝');
      });
      await t('SMM1-2 fn 节点纳入节点数上限', () => {
        let ast = n(1);
        for (let i = 0; i < 25; i++) ast = fn('abs', [ast]);
        assert(!validateExprAst(ast, { root: 'number' }).ok, '嵌套 fn 节点应触发上限');
      });
      await t('SMM1-3 根类型默认布尔保持兼容，number 模式允许数值根', () => {
        const numeric = fn('abs', [n(-3)]);
        assert(!validateExprAst(numeric).ok, '默认根仍必须为布尔');
        assert(validateExprAst(numeric, { root: 'number' }).ok, 'number 根应允许数值函数');
      });
      const cases = [
        ['pow', fn('pow', [n(2), n(3)]), 8], ['exp', fn('exp', [n(1)]), Math.E],
        ['ln', fn('ln', [n(Math.E)]), 1], ['sqrt', fn('sqrt', [n(9)]), 3],
        ['abs', fn('abs', [n(-5)]), 5], ['min', fn('min', [n(4), n(2)]), 2], ['max', fn('max', [n(4), n(2)]), 4],
      ];
      for (const [name, ast, expected] of cases) {
        await t('SMM1-4-' + name + ' 七个白名单函数数值求值正确', () => {
          assert(Math.abs(evaluateExprNumeric(ast, {}) - expected) < 1e-9, name + ' 求值应正确');
        });
      }
      await t('SMM1-5 ln 定义域外和 pow 溢出均为 ExprEvalSkip', () => {
        for (const ast of [fn('ln', [n(-1)]), fn('pow', [n(10), fn('pow', [n(10), n(10)])])]) {
          let err = null; try { evaluateExprNumeric(ast, {}); } catch (e) { err = e; }
          assert(err instanceof ExprEvalSkip, '定义域/溢出必须抛 ExprEvalSkip');
        }
      });
      await t('SMM1-6 自由文本 ^ 右结合，函数调用与中文别名解析正确', () => {
        const fields = [{ code: field, name: '值' }];
        const power = parserM1.parseExprFreeText('2 ^ 3 ^ 2', fields, {}, { root: 'number' });
        assert(power.ok && evaluateExprNumeric(power.ast, {}) === 512, '^ 必须右结合');
        const call = parserM1.parseExprFreeText('平方根(值) + abs(-2)', fields, {}, { root: 'number' });
        assert(call.ok && call.ast.t === 'bin' && call.ast.l.name === 'sqrt' && call.ast.r.name === 'abs', '函数调用与中文别名应解析');
      });
      await t('SMM1-7 含 fn 的布尔规则通过 checkExpressionRules 全链路', () => {
        const ast = { t: 'bin', op: '>', l: fn('sqrt', [{ t: 'field', code: field }]), r: n(3) };
        const saved = expressionRuleService.save({ name: 'SMM1_fn_' + stamp, expr: ast, severity: 'hard' });
        ruleIds.push(saved.id);
        assert(expressionRuleService.checkExpressionRules({ [field]: 16 }, null).violations.length === 0, 'sqrt(16)>3 应通过');
        assert(expressionRuleService.checkExpressionRules({ [field]: 4 }, null).violations.some(v => v.rule_id === saved.id), 'sqrt(4)>3 应形成违规');
      });
      for (const id of ruleIds) { try { expressionRuleService.delete(id); } catch (_) {} }
      db.prepare('DELETE FROM field_dictionary WHERE field_code=?').run(field);
    }
  }

  // ══ SMM2 V5.4 M2/M3 机理关联式库（全离线、自清理）═══════════════════════
  section('SMM2 V5.4 M2/M3 机理关联式库');
  {
    let mechM2 = null, seedM2 = null;
    try { mechM2 = require(path.join(R, 'dist/services/mechanism-correlation-service')); } catch (_) { /* skip */ }
    try { seedM2 = require(path.join(R, 'dist/main/db-seeds-mechanism')); } catch (_) { /* skip */ }
    if (!mechM2 || !seedM2 || !db) {
      for (let _i = 0; _i < 10; _i++) skip('SMM2 依赖缺失（mechanism-correlation-service / seed）');
    } else {
      const svc = mechM2.mechanismCorrelationService;
      const stamp = Date.now(); const ids = []; const fields = ['smm2_a_'+stamp, 'smm2_b_'+stamp, 'smm2_kpa_'+stamp, 'smm2_d_'+stamp, 'smm2_area_'+stamp];
      const fieldAst = (code) => ({ t: 'field', code });
      const pressureLabels = JSON.stringify({ '$x': '压力(kPa)' });
      const areaUnit = 'smm2_m2_' + stamp;
      let areaUnitId;
      try {
        // 自定义槽位须显式声明目标单位。面积用独立的已登记同单位夹具，不改内置录入单位。
        areaUnitId = db.prepare("INSERT INTO units (unit_code,display_label,group_label,dimension,convertible,pack_id) VALUES (?,?,'面积','area',0,?)")
          .run(areaUnit, 'SMM2 m²', 'smm2_' + stamp).lastInsertRowid;
        const insertField = db.prepare('INSERT INTO field_dictionary (field_code,field_name,standard_field_type,unit) VALUES (?,?,?,?)');
        insertField.run(fields[0], 'SMM2压力', 'pressure', 'kpa');
        insertField.run(fields[1], 'SMM2温度', 'temperature', 'c');
        insertField.run(fields[2], 'SMM2换算压力', 'pressure', 'kpa');
        insertField.run(fields[3], 'SMM2直径', 'length', 'm');
        insertField.run(fields[4], 'SMM2面积', 'area', areaUnit);

        await t('SMM2-1 v22 合包产物完整（表与四列）', () => {
          assert(!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mechanism_correlations'").get(), '机理表应存在');
          for (const [table, col] of [['scaleup_runs','family_tag'],['scaleup_runs','mechanism_json'],['distillation_corpus','quality_score'],['distillation_corpus','quality_scored_at']]) assert(!!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(col), table+'.'+col+' 应存在');
        });
        await t('SMM2-2 CRUD 与未绑占位符启用闸', () => {
          let blocked = false; try { svc.save({ name: 'SMM2占位_'+stamp, expr: fieldAst('$x'), binding_json: '{}', enabled: 1 }); } catch (e) { blocked = /未完成绑定/.test(e.message); }
          assert(blocked, '未绑占位符不得启用');
          const row = svc.save({ name: 'SMM2关联_'+stamp, expr: fieldAst('$x'), binding_json: JSON.stringify({'$x':fields[0]}), enabled: 1, deviation_pct: 10 }); ids.push(row.id);
          assert(svc.list().some(x => x.id === row.id), '保存后应可列表读取');
          assert(svc.delete(row.id), '删除应成功'); ids.pop();
        });
        const ratio = svc.save({ name: 'SMM2比值_'+stamp, expr: fieldAst('$x'), binding_json: JSON.stringify({'$x':fields[0]}), placeholder_labels_json: pressureLabels, criterion_type: 'ratio', deviation_pct: 10, enabled: 1 }); ids.push(ratio.id);
        const range = svc.save({ name: 'SMM2范围_'+stamp, expr: fieldAst('$x'), binding_json: JSON.stringify({'$x':fields[0]}), placeholder_labels_json: pressureLabels, criterion_type: 'range', range_lo: 8, range_hi: 12, enabled: 1 }); ids.push(range.id);
        const bool = svc.save({ name: 'SMM2布尔_'+stamp, expr: {t:'bin',op:'>',l:fieldAst('$x'),r:{t:'const',v:0}}, binding_json: JSON.stringify({'$x':fields[0]}), placeholder_labels_json: pressureLabels, criterion_type: 'boolean', enabled: 1 }); ids.push(bool.id);
        await t('SMM2-3 ratio/range/boolean 三态判定与零基准 skip', () => {
          assert(svc.evaluateCorrelation(ratio, {[fields[0]]:100}, {[fields[0]]:105}).passed === true, 'ratio 应通过');
          assert(svc.evaluateCorrelation(range, {[fields[0]]:5}, {[fields[0]]:10}).passed === true, 'range 应通过');
          assert(svc.evaluateCorrelation(bool, {[fields[0]]:1}, {[fields[0]]:-1}).passed === false, 'boolean 应按目标值判定');
          const zero = svc.evaluateCorrelation(ratio, {[fields[0]]:0}, {[fields[0]]:1}); assert(zero.skipped && /基准值过小/.test(zero.warning), '零基准必须 loud skip');
        });
        await t('SMM2-4 unit_conversions 归一参与求值', () => {
          const unitRow = svc.save({ name: 'SMM2单位_'+stamp, expr: fieldAst('$x'), binding_json: JSON.stringify({'$x':fields[2]}), placeholder_labels_json: pressureLabels, criterion_type:'ratio', deviation_pct:1, enabled:1 }); ids.push(unitRow.id);
          const got = svc.evaluateCorrelation(unitRow, {[fields[2]]:{value:100,unit:'kpa'}}, {[fields[2]]:{value:0.1,unit:'mpa'}});
          assert(got.passed === true && Math.abs(got.basis_value-got.target_value)<1e-9, 'kPa 与 MPa 应先归一再比较');
          assert(Math.abs(got.basis_value-100)<1e-9, '必须按槽位声明的 kPa 输出');
          const values = { [fields[2]]: 100 };
          for (const [labels, reason] of [[{}, /未声明目标单位/], [{ '$x': '长度(m)' }, /目标单位与字段量纲不一致/]]) {
            const rejected = svc.evaluateCorrelation({ ...unitRow, placeholder_labels_json: JSON.stringify(labels) }, values, values);
            assert(rejected.skipped === true && rejected.passed === null && reason.test(rejected.warning)
              && rejected.basis_value === undefined && rejected.target_value === undefined, '缺声明或错绑量纲必须拒算，不能返回数值');
          }
        });
        await t('SMM2-5 槽位分别合法时，表达式两侧量纲不一致只告警不阻断求值', () => {
          const row = svc.save({ name:'SMM2量纲_'+stamp, expr:{t:'bin',op:'+',l:fieldAst('$a'),r:fieldAst('$b')}, binding_json:JSON.stringify({'$a':fields[0],'$b':fields[1]}), placeholder_labels_json: JSON.stringify({ '$a': '压力(kPa)', '$b': '温度(℃)' }), criterion_type:'range', range_lo:0, range_hi:1000, enabled:1 }); ids.push(row.id);
          const got = svc.evaluateCorrelation(row, {[fields[0]]:1,[fields[1]]:2}, {[fields[0]]:1,[fields[1]]:2}); assert(got.passed === true && got.warnings.some(w => /两侧量纲不一致/.test(w)), '量纲不一致应 warning-only');
        });
        await t('SMM2-6 M3 种子幂等、默认停用与 reset 不动用户行', () => {
          seedM2.seedBuiltinMechanismCorrelations(db); const before = db.prepare("SELECT COUNT(*) n FROM mechanism_correlations WHERE builtin=1 AND pack_id='builtin'").get().n;
          seedM2.seedBuiltinMechanismCorrelations(db); assertEq(db.prepare("SELECT COUNT(*) n FROM mechanism_correlations WHERE builtin=1 AND pack_id='builtin'").get().n, before, '重复 seed 不得重复');
          assertEq(db.prepare("SELECT COUNT(*) n FROM mechanism_correlations WHERE builtin=1 AND pack_id='builtin' AND enabled=0").get().n, 7, '七条预设出厂默认停用');
          const user = svc.save({name:'SMM2用户_'+stamp,expr:fieldAst(fields[0]),criterion_type:'range',range_lo:0,enabled:0}); ids.push(user.id);
          assertEq(svc.resetBuiltins(), 7, 'reset 应恢复七条预设'); assert(!!db.prepare('SELECT 1 FROM mechanism_correlations WHERE id=?').get(user.id), 'reset 不得删除用户自建行');
        });
        await t('SMM2-7 pow(x,n) 按常量整数指数放大量纲，雷诺数式 D² 与面积同量纲不再误报', () => {
          const row = svc.save({
            name: 'SMM2雷诺_'+stamp,
            expr: { t: 'bin', op: '-', l: { t: 'fn', name: 'pow', args: [fieldAst('$d'), { t: 'const', v: 2 }] }, r: fieldAst('$area') },
            binding_json: JSON.stringify({ '$d': fields[3], '$area': fields[4] }),
            placeholder_labels_json: JSON.stringify({ '$d': '直径(m)', '$area': '面积(' + areaUnit + ')' }),
            criterion_type: 'range', range_lo: -1000, range_hi: 1000, enabled: 1,
          }); ids.push(row.id);
          const got = svc.evaluateCorrelation(row, { [fields[3]]: 2, [fields[4]]: 4 }, { [fields[3]]: 2, [fields[4]]: 4 });
          assert(got.passed === true && got.basis_value === 0 && got.target_value === 0 && got.warnings.length === 0, 'D²（长度指数×2=面积量纲）与面积字段相减不应再误报量纲不一致');
        });
      } finally {
        for (const id of ids) { try { svc.delete(id); } catch (_) {} }
        for (const code of fields) { try { db.prepare('DELETE FROM field_dictionary WHERE field_code=?').run(code); } catch (_) {} }
        if (areaUnitId) db.prepare('DELETE FROM units WHERE id=? AND unit_code=?').run(areaUnitId, areaUnit);
      }
    }
  }

  // ══ SMM4 V5.4 M4 推演机理校核接线（全离线、自清理）══════════════════════
  section('SMM4 V5.4 M4 推演机理校核接线');
  {
    let mechM4 = null, scaleM4 = null, schemaM4 = null;
    try { mechM4 = require(path.join(R, 'dist/services/mechanism-correlation-service')); } catch (_) { /* skip */ }
    try { scaleM4 = require(path.join(R, 'dist/services/scaleup-service')); } catch (_) { /* skip */ }
    try { schemaM4 = require(path.join(R, 'dist/services/schemas/scaleup-json-schemas')); } catch (_) { /* skip */ }
    if (!db || !mechM4 || !scaleM4 || !schemaM4) {
      for (let _i = 0; _i < 5; _i++) skip('SMM4 依赖缺失（机理/推演/JSON schema）');
    } else {
      const stamp = Date.now(); const field = 'smm4_x_' + stamp; let corrId = null; let projectId = null; let runId = null;
      const ast = { t: 'field', code: '$x' };
      try {
        db.prepare('INSERT INTO field_dictionary (field_code,field_name,unit,standard_field_type) VALUES (?,?,?,?)').run(field, 'SMM4压力', 'kpa', 'pressure');
        const corr = mechM4.mechanismCorrelationService.save({ name: 'SMM4关联_' + stamp, expr: ast, binding_json: JSON.stringify({'$x':field}), placeholder_labels_json: JSON.stringify({ '$x': '压力(kPa)' }), criterion_type: 'ratio', deviation_pct: 10, severity: 'soft', enabled: 1 });
        corrId = corr.id;
        const evaluation = mechM4.mechanismCorrelationService.evaluateCorrelation(corr, { [field]: { value: 100, unit: 'kpa' } }, { [field]: { value: 0.12, unit: 'mpa' } });
        const payload = [{ name: corr.name, ...evaluation, limit_pct: corr.deviation_pct, range_lo: corr.range_lo, range_hi: corr.range_hi }];

        await t('SMM4-1 双上下文评估可写入 mechanism_json（带单位归一）', () => {
          assertEq(payload[0].passed, false, '基准 100kPa 与目标 120kPa 的偏差应超出 10%');
          assert(Math.abs(payload[0].target_value / payload[0].basis_value - 1.2) < 1e-9, '双上下文应先单位归一并保持 20% 相对变化');
          assert(Math.abs(payload[0].basis_value-100)<1e-9 && Math.abs(payload[0].target_value-120)<1e-9, '两个上下文必须统一到 kPa');
          projectId = Number(db.prepare('INSERT INTO scaleup_projects (name) VALUES (?)').run('SMM4项目_' + stamp).lastInsertRowid);
          runId = Number(db.prepare("INSERT INTO scaleup_runs (project_id,from_level,to_level,predict_json,mechanism_json) VALUES (?, 'lab', 'pilot', ?, ?)").run(projectId, JSON.stringify({ [field]: { mean: 120, ci_low: 110, ci_high: 130 } }), JSON.stringify(payload)).lastInsertRowid);
          assert(Number.isSafeInteger(runId) && runId > 0, '应创建有效的运行记录');
          const stored = JSON.parse(db.prepare('SELECT mechanism_json FROM scaleup_runs WHERE id=?').get(runId).mechanism_json);
          assertEq(stored[0].name, corr.name, '机理结果应随 run 持久化');
          assertEq(stored[0].passed, false, '超限判定应随 run 持久化');
          assertEq(stored[0].target_value, evaluation.target_value, '归一后目标值应随 run 持久化');
        });
        await t('SMM4-2 mechanism_json 缺关键键必须被集中断言拦截', () => {
          let threw = false; try { schemaM4.assertScaleupResultJson('mechanism_json', [{ name: '坏行', passed: true }]); } catch (e) { threw = /缺少关键键/.test(e.message); }
          assert(threw, '缺 criterion/severity/description 的行必须阻断');
        });
        await t('SMM4-3 报告含第八章机理校核，空库显示缺省文案', () => {
          const report = scaleM4.scaleupService.buildFeasibilityReport(runId);
          assert(Object.prototype.hasOwnProperty.call(report.sections, 'mechanism_check'), '报告 sections 应有第八章键');
          assert(report.html.includes('⑧ 机理校核') && report.html.includes(corr.name), '报告 HTML 应展示第八章和关联式人语名');
          db.prepare('UPDATE scaleup_runs SET mechanism_json=? WHERE id=?').run('[]', runId);
          const empty = scaleM4.scaleupService.buildFeasibilityReport(runId);
          assert(empty.html.includes('未启用机理关联式'), '无生效关联式应显示缺省文案');
          db.prepare('UPDATE scaleup_runs SET mechanism_json=? WHERE id=?').run(JSON.stringify(payload), runId);
        });
        await t('SMM4-4 skip 保持非违规语义', () => {
          const skipped = mechM4.mechanismCorrelationService.evaluateCorrelation(corr, { [field]: 0 }, { [field]: 1 });
          assertEq(skipped.passed, null, '基准值为零应 skip 而非 false');
          assert(skipped.skipped === true && /基准值过小/.test(skipped.warning), 'skip 应保留原因');
        });
        await t('SMM4-5 What-if 机理片段使用 soft 黄色标识且动态值 escapeHtml', () => {
          const page = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');
          const fn = page.match(/function _scaleupWhatIfMechanismCheckHtml\([\s\S]*?\n}/);
          assertNotNull(fn, '应存在 What-if 机理渲染 helper');
          assert(/hard \? 'tag-danger' : 'tag-warning'/.test(fn[0]), 'soft 超限应复用 tag-warning 黄标（R4 阶段二迁移长类名）');
          assert(/escapeHtml\(String\(item\.name/.test(fn[0]) && /escapeHtml\(deviation\)/.test(fn[0]), '关联式名与动态偏差必须 escapeHtml');
        });
      } finally {
        if (runId) try { db.prepare('DELETE FROM scaleup_runs WHERE id=?').run(runId); } catch (_) {}
        if (projectId) try { db.prepare('DELETE FROM scaleup_projects WHERE id=?').run(projectId); } catch (_) {}
        if (corrId) try { mechM4.mechanismCorrelationService.delete(corrId); } catch (_) {}
        try { db.prepare('DELETE FROM field_dictionary WHERE field_code=?').run(field); } catch (_) {}
      }
    }
  }

  // ══ SMM5-UI V5.4 M5 机理库管理前端静态断言（纯函数级，参照 SME2 口径）══════
  section('SMM5-UI V5.4 M5 机理库管理前端');
  {
    const pageM5 = fs.readFileSync(path.join(R, 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');

    await t('SMM5-UI-1 判据人语化函数覆盖 ratio/range/boolean 三态', () => {
      const m = pageM5.match(/function _mechCriterionLabel\([\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _mechCriterionLabel 函数体');
      const body = m[0];
      assert(/'range'/.test(body) && /'boolean'/.test(body), '应区分 range/boolean 分支');
      assert(/偏差.*±/.test(body), 'ratio 缺省分支应输出「偏差 ≤ ±X%」措辞');
    });

    await t('SMM5-UI-2 绑定状态判定函数以 placeholder_labels_json 为准并识别缺失', () => {
      const m = pageM5.match(/function _mechBindingStatus\([\s\S]*?\n}/);
      assertNotNull(m, '应能定位 _mechBindingStatus 函数体');
      assert(/_mechPlaceholderKeys\(row\)/.test(m[0]), '绑定状态应以 _mechPlaceholderKeys 取占位符键集合');
      assert(/missing/.test(m[0]), '应返回 missing 缺失列表');
      const canEnableM = pageM5.match(/function _mechCanEnable\([\s\S]*?\n}/);
      assertNotNull(canEnableM, '应能定位 _mechCanEnable 函数体');
      assert(/_mechBindingStatus\(row\)\.missing\.length === 0/.test(canEnableM[0]), '未绑齐必须不可启用');
    });

    await t('SMM5-UI-3 列表渲染动态字段名/绑定状态均 escapeHtml，且使用长类名 tag-*（非旧版短类名）', () => {
      // ⚠ 锚点必须行尾无关：仓库 `core.autocrlf=true`，**任何一次 checkout 都会把工作区
      //   这个文件变成 CRLF**，而 `\n}\n` 里 `}` 后面那个 `\n` 撞上的是 `\r` ⇒ 整段匹配失败、
      //   本条红在"定位不到函数体"。它此前能过，只是因为这台机器上这个文件恰好还是 LF——
      //   **门的结论取决于环境而不是能力**。同文件其它锚点写的是 `\n}`（不带尾随换行），
      //   `\n` 匹配 CRLF 里的 LF，所以它们不受影响。
      const m = pageM5.match(/function _mechRenderListHtml\([\s\S]*?\n}\r?\n/);
      assertNotNull(m, '应能定位 _mechRenderListHtml 函数体');
      const body = m[0];
      assert(/escapeHtml\(r\.name\)/.test(body), '关联式名称必须 escapeHtml');
      assert(/escapeHtml\(_mechCriterionLabel\(r\)\)/.test(body), '判据人语文本必须 escapeHtml');
      assert(/escapeHtml\(_mechScopeLabel\(r\.process_code\)\)/.test(body), '作用域必须 escapeHtml');
      assert(!/gw-tag (success|danger|warning|neutral|info)"/.test(body), '不得使用旧版 gw-tag 短类名');
      assert(/tag-danger|tag-warning|tag-success|tag-draft/.test(body), '应使用 P1 契约的 tag-* 长类名');
    });

    await t('SMM5-UI-4 保存前占位符未绑齐必须阻断启用（前端预判 + 后端仍是最终闸门）', () => {
      const m = pageM5.match(/window\.saveMechanismFromEditor\s*=\s*async function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 saveMechanismFromEditor 函数体');
      const body = m[0];
      assert(/missing\.length/.test(body) && /启用前请先完成占位符绑定/.test(body), '启用分支应校验 missing 并中文提示');
      assert(/mechanismSave\(/.test(body), '保存应调用 window.api.scaleup.mechanismSave');
      assert(/ensureScaleupToken\(\)/.test(body), '写操作应先取 scaleup.edit Capability Token');
    });

    await t('SMM5-UI-5 自由文本解析全权委托 ExprFreeTextParser，不含 eval/Function', () => {
      const m = pageM5.match(/window\._mechFreeTextParse\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(m, '应能定位 _mechFreeTextParse 函数体');
      const body = m[0];
      assert(/ExprFreeTextParser\.parseExprFreeText\(/.test(body), '应委托 parseExprFreeText 解析');
      assert(!/\beval\(/.test(body) && !/new Function\(/.test(body), '不得出现 eval/Function 动态执行');
      assert(/root:\s*criterion === 'boolean' \? 'boolean' : 'number'/.test(body), '应按判据类型切换数值/布尔根');
    });

    await t('SMM5-UI-6 删除/重置内置预设均走 Capability Token + 二次确认', () => {
      const delM = pageM5.match(/window\.scaleupDeleteMechanism\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(delM, '应能定位 scaleupDeleteMechanism 函数体');
      assert(/showConfirmModal\(/.test(delM[0]) && /ensureScaleupToken\(\)/.test(delM[0]) && /mechanismDelete\(/.test(delM[0]), '删除应二次确认 + token + 调用 mechanismDelete');
      const resetM = pageM5.match(/window\.scaleupResetMechanismBuiltins\s*=\s*function[\s\S]*?\n};/);
      assertNotNull(resetM, '应能定位 scaleupResetMechanismBuiltins 函数体');
      assert(/showConfirmModal\(/.test(resetM[0]) && /mechanismResetBuiltins\(/.test(resetM[0]), '重置应二次确认后调用 mechanismResetBuiltins');
    });
  }

}

module.exports = { run: runMechanismGovernance };
