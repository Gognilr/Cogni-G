'use strict';

/**
 * V6.8 Z1 装机外发预览实测回归：出境正文里的原值/原始标识泄漏（⑨–⑬）。
 *
 * 装机现场 C2 预览逐屏核对时拦下：时空动态段「当前值 504.92」、规则段
 * 「fcc_riser_outlet_temp: … [500, 540]」「FCC-RXN-REGEN」、任务摘要里的来源文件名——
 * 策略覆盖检查整单判为可发送。本门逐项锁定修复，并证明兜底扫描能独立拦下原值：
 *   ⑨ 出境时序描述不含任何数值；
 *   ⑩ 标识边界：字段/单元代码后接冒号也被替换且被出口扫描命中；规则界值按字段策略变换，取不到变换不写；
 *   ⑪ 来源文件名（含去扩展名主干）进本地标识清单；
 *   兜底：正文含字段原始数值/原始区间 → 覆盖检查出问题项（P3 显式直传豁免）；
 *   ⑫ 无目标值结果只有同批 P50 可作基准时改走扰动，不再产生恒≈1 的比值；P3 界值原样；
 *   ⑬ 台账消费只到 consumed，首个 HTTP 真正发出才记 sent。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const root = path.resolve(__dirname, '..');
const fixture = `z1g_${Date.now()}`;
let failed = 0;
let total = 0;
function test(name, run) {
  total++;
  try { run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

app.whenReady().then(() => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-z1g-'));
  try {
    app.setPath('userData', userData);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(userData, 'z1g.db'));
    const db = database.getDatabase();

    const processCode = `${fixture}_process`;
    db.prepare(`INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'Z1 leak fixture', 1)`).run(processCode);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_source,task_status,confidentiality_level,creator_name,process_code,target_summary)
      VALUES (?, ?, 'current_optimization','manual','draft','normal','Z1 fixture',?,'数据来源：Z1-历史数据-批次9.csv（文件回执 #1）')`)
      .run(`${fixture}_task`, `${fixture} task`, processCode).lastInsertRowid);
    const area = db.prepare(`INSERT INTO task_device_areas (task_id, area_code, area_name, area_index) VALUES (?,?,?,0)`)
      .run(taskId, 'Z1GA', 'Z1G区').lastInsertRowid;
    const stage = db.prepare(`INSERT INTO task_process_stages (task_id, task_device_area_id, stage_code, stage_name, stage_index) VALUES (?,?,?,?,0)`)
      .run(taskId, area, 'Z1GS', 'Z1G段').lastInsertRowid;
    const unit = db.prepare(`INSERT INTO task_process_units (task_id, task_process_stage_id, unit_code, unit_name, unit_type, unit_index) VALUES (?,?,?,?,'reactor',0)`)
      .run(taskId, stage, 'Z1G-RXN-REGEN', 'Z1G反再单元').lastInsertRowid;

    const rot = `${fixture}_riser_outlet_temp`;
    const pressure = `${fixture}_stab_pressure`;
    const product = `${fixture}_gasoline_ron`;
    db.prepare(`INSERT INTO task_process_metric_values
      (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, current_value, unit, is_external_send)
      VALUES (?,?,?,?,?,?,?,?,1)`).run(taskId, stage, unit, rot, '提升管出口温度', 504.9249, 504.9249, '℃');
    db.prepare(`INSERT INTO task_process_metric_values
      (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, current_value, unit, is_external_send)
      VALUES (?,?,?,?,?,?,?,?,1)`).run(taskId, stage, unit, pressure, '稳定塔压力', 1.05101, 1.05101, 'MPa');
    db.prepare(`INSERT INTO task_product_result_values (task_id, field_code, field_name, current_value_number, unit)
      VALUES (?,?,?,?,'')`).run(taskId, product, '催化汽油 RON', 88.43217);
    // ⑯/⑰：走默认仿射的工艺指标，带窗口标准差，名称含「℃」（NFKC 会把它改写成 °C）。
    const flow = `${fixture}_vgo_density_20c`;
    const flowName = 'Z1G 20℃密度';
    db.prepare(`INSERT INTO task_process_metric_values
      (task_id, task_process_stage_id, task_process_unit_id, field_code, field_name, actual_value, fluctuation_value, unit, is_external_send)
      VALUES (?,?,?,?,?,?,?,?,1)`).run(taskId, stage, unit, flow, flowName, 419.3692, 2.5, 't');
    for (const [code, category] of [[rot, 'process_metric'], [pressure, 'process_metric'], [product, 'product']]) {
      db.prepare(`INSERT INTO field_classification (field_code,field_category,classification,restore_whitelist,external_send_allowed,enabled)
        VALUES (?,?,'A',0,1,1)`).run(code, category);
    }
    const userId = Number(db.prepare(`INSERT INTO users (username,display_name,password_hash,role) VALUES (?, 'Z1G', 'x', 'admin')`)
      .run(`${fixture}-user`).lastInsertRowid);
    const batchId = Number(db.prepare(`INSERT INTO historian_import_batches (file_name, file_sha256, row_count, status, process_code)
      VALUES ('Z1-历史数据-批次9.csv', ?, 1, 'imported', ?)`).run('b'.repeat(64), processCode).lastInsertRowid);
    db.prepare(`INSERT INTO task_file_evidence_snapshots (id, task_id, process_code, source_kind, import_batch_id, source_file_name,
      source_file_sha256, evidence_status, fact_count, lineage_ids_json, payload_json, snapshot_sha256,
      declared_by_user_id, declared_by, declared_at, published_at)
      VALUES (?, ?, ?, 'HISTORIAN_FILE_WINDOW', ?, 'Z1-历史数据-批次9.csv', ?, 'BLOCKED', 1, '["z1g-lineage"]', '{}', ?, ?, 'Z1G', ?, ?)`)
      .run(`${fixture}-snap`, taskId, processCode, batchId, 'b'.repeat(64), 'c'.repeat(64), userId,
        new Date().toISOString(), new Date().toISOString());
    db.prepare(`INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code,
      trigger_expression, lower_bound, upper_bound, priority_level, hit_action, rule_description, enabled)
      VALUES (?, 'ROT 安全边界', 'safety_boundary', 'metric', ?, 'x', 500, 540, 'high', 'block', '提升管出口温度越限阻断', 1)`)
      .run(`${fixture}-R1`, rot);
    db.prepare(`INSERT INTO constraint_rules (rule_code, rule_name, rule_type, target_scope_type, target_scope_code,
      trigger_expression, lower_bound, upper_bound, priority_level, hit_action, rule_description, enabled)
      VALUES (?, '反再单元阶跃', 'forbidden_adjustment', 'unit', 'Z1G-RXN-REGEN', 'x', -10, 10, 'high', 'block', '单次阶跃不超过 10', 1)`)
      .run(`${fixture}-R2`);
    db.prepare(`INSERT INTO industrial_limits (param_code, param_name, min_value, max_value, unit, enabled) VALUES (?,?,500,540,'℃',1)`)
      .run(rot, '提升管出口温度');

    const { outboundTemporalDescription } = require(path.join(root, 'dist', 'services', 'llm-gateway'));
    const projection = require(path.join(root, 'dist', 'services', 'outbound', 'outbound-identity-projection'));
    const coverage = require(path.join(root, 'dist', 'services', 'outbound', 'outbound-policy-coverage'));
    const { desensitizationPipeline } = require(path.join(root, 'dist', 'services', 'desensitization-pipeline'));
    const { processRepository } = require(path.join(root, 'dist', 'repositories', 'process-repository'));
    const { promptRenderingService } = require(path.join(root, 'dist', 'services', 'prompt-rendering-service'));
    const { outboundSecurityRepository } = require(path.join(root, 'dist', 'repositories', 'outbound-security-repository'));

    test('⑨ 出境时序描述不含任何数值（无历史 / 有速率两种情形）', () => {
      for (const text of [outboundTemporalDescription(null, 'STABLE'), outboundTemporalDescription(12.5, 'DIVERGING'),
        outboundTemporalDescription(-0.3, 'CONVERGING')]) {
        assert(!/[0-9]/.test(text), `时序描述含数字：${text}`);
      }
      const src = fs.readFileSync(path.join(root, 'dist', 'services', 'llm-gateway.js'), 'utf8');
      assert(!/temporal_description: "\$\{derivs\.natural_language/.test(src), 'llm-gateway 仍把含原值的 natural_language 写进出境段');
    });

    test('⑩ 字段代码/单元代码后接冒号也被替换，且出口扫描能命中未替换的写法', () => {
      const raw = `[high|safety_boundary] ${rot}: 越限阻断\n[high|forbidden_adjustment] Z1G-RXN-REGEN: 单次阶跃`;
      const projected = projection.projectOutboundIdentityText(taskId, raw);
      assert(!projected.includes(rot), `字段代码未被替换：${projected}`);
      assert(!projected.includes('Z1G-RXN-REGEN'), `单元代码未被替换：${projected}`);
      const hits = projection.scanOutboundIdentityLeaks(taskId, raw).map(hit => hit.value);
      assert(hits.includes(rot) && hits.includes('Z1G-RXN-REGEN'), `出口扫描未命中后接冒号的标识：${JSON.stringify(hits)}`);
    });

    test('⑪ 来源文件名与去扩展名主干都被替换为代号，出口扫描可命中', () => {
      const raw = '数据来源：Z1-历史数据-批次9.csv（文件回执 #1）；Z1-历史数据-批次9 · 文件分析';
      const projected = projection.projectOutboundIdentityText(taskId, raw);
      assert(!projected.includes('Z1-历史数据-批次9'), `来源文件名未被替换：${projected}`);
      assert(/SRCFILE_/.test(projected));
      assert(projection.scanOutboundIdentityLeaks(taskId, raw).some(hit => hit.kind === 'source_file'));
    });

    // 管线写入本次映射（原料/工艺默认仿射；无目标产品走默认策略）
    const detail = processRepository.getTaskDetail(taskId);
    const { taskContextBuilder } = require(path.join(root, 'dist', 'services', 'task-context-builder'));
    desensitizationPipeline.desensitize(taskId, taskContextBuilder.build(detail));

    test('⑩ 规则段界值按字段策略变换；单元阶跃等取不到变换的不写界值', () => {
      const boundCtx = { transform: (code, raw) => desensitizationPipeline.desensitizeBoundValue(taskId, code, raw) };
      const cloud = promptRenderingService.buildKnowledgeContextFromDB(detail, boundCtx).rules;
      assert(!/\[500, 540\]/.test(cloud), `规则段仍含原始区间：${cloud}`);
      assert(!/\[-10, 10\]/.test(cloud), `单元阶跃界值不应出境：${cloud}`);
      const expectLo = desensitizationPipeline.desensitizeBoundValue(taskId, rot, 500);
      assert(expectLo !== null && cloud.includes(String(expectLo)), `规则段未写变换后的界值 ${expectLo}：${cloud}`);
      const local = promptRenderingService.buildKnowledgeContextFromDB(detail, undefined).rules;
      assert(/\[500, 540\]/.test(local), '本地路径应保留明文界值');
    });

    test('兜底扫描：正文含字段原始数值 / 原始区间即出问题项（覆盖检查不再判为可发送）', () => {
      const valueIssues = coverage.inspectOutboundPolicyCoverage(taskId, 'metrics: 当前值 504.92，无历史时序');
      assert(valueIssues.some(issue => issue.field_code === rot && /原始数值「504\.92」/.test(issue.reason)),
        JSON.stringify(valueIssues));
      const boundIssues = coverage.inspectOutboundPolicyCoverage(taskId, 'rule: 越限阻断 [500, 540] → block');
      assert(boundIssues.some(issue => issue.field_code === rot && /原始区间/.test(issue.reason)), JSON.stringify(boundIssues));
      assert.deepStrictEqual(coverage.inspectOutboundPolicyCoverage(taskId, 'value 504.8 near 1504.925 and 5049.25'), [],
        '数字边界：相邻但不同的数不应误报');
    });

    test('兜底扫描豁免显式原值直传（P3_PASS）的字段；P3 字段界值原样返回', () => {
      db.prepare(`INSERT INTO task_field_mappings (task_id,target_field_category,original_field_code,original_field_name,
        original_value,desensitized_value,strategy_type) VALUES (?, 'metric', ?, '稳定塔压力', '1.05101', '1.05101', 'P3_PASS')`)
        .run(taskId, pressure);
      assert.deepStrictEqual(coverage.inspectOutboundPolicyCoverage(taskId, '压力 1.051 直传'), []);
      assert.strictEqual(desensitizationPipeline.desensitizeBoundValue(taskId, pressure, 1.4), 1.4);
    });

    test('⑫ 无目标产品只有同批 P50 可作基准时走扰动，不产生恒≈1 的比值', () => {
      const original = processRepository.getFieldHistoricalPercentiles;
      processRepository.getFieldHistoricalPercentiles = (code, asOf) =>
        code === product ? { p10: 87, p50: 88.4, p90: 89.5, n: 60 } : original.call(processRepository, code, asOf);
      try {
        desensitizationPipeline.desensitize(taskId, taskContextBuilder.build(processRepository.getTaskDetail(taskId)));
      } finally {
        processRepository.getFieldHistoricalPercentiles = original;
      }
      const row = db.prepare(`SELECT strategy_type, desensitized_value FROM task_field_mappings
        WHERE task_id=? AND original_field_code=? AND strategy_type != 'FIELD_ALIAS' ORDER BY id DESC LIMIT 1`).get(taskId, product);
      assert.strictEqual(row.strategy_type, 'STAT_PERTURB', `仍按同批 P50 做比值：${JSON.stringify(row)}`);
    });

    test('⑭ 规则表里的规则无需进模板即生效；表单「工艺参数」(process) 按 metric 匹配', () => {
      const tpl = db.prepare(`SELECT template_id FROM strategy_template_activations WHERE task_type='current_optimization'`).get();
      const tplRow = tpl ? db.prepare('SELECT rule_ids_json FROM desensitization_strategy_templates WHERE id=?').get(tpl.template_id) : null;
      assert(!tplRow || JSON.parse(tplRow.rule_ids_json || '[]').length === 0, '夹具前提：激活模板不含任何规则');
      db.prepare(`INSERT INTO desensitization_rules (rule_code, target_field_code, target_field_category, strategy_type,
        allow_external_send, enabled, created_at, updated_at) VALUES (?, ?, 'process', 'no_change', 1, 1, datetime('now'), datetime('now'))`)
        .run(`${fixture}-p3`, rot);
      desensitizationPipeline.desensitize(taskId, taskContextBuilder.build(processRepository.getTaskDetail(taskId)),
        { templateId: tpl ? tpl.template_id : undefined });
      const row = db.prepare(`SELECT strategy_type FROM task_field_mappings WHERE task_id=? AND original_field_code=?
        AND strategy_type != 'FIELD_ALIAS' ORDER BY id DESC LIMIT 1`).get(taskId, rot);
      assert.strictEqual(row.strategy_type, 'P3_PASS', `规则表规则未生效：${JSON.stringify(row)}`);
    });

    test('⑯ 仿射字段的窗口标准差只乘 |a|（非负、不加偏移）', () => {
      const desPkg = desensitizationPipeline.desensitize(taskId, taskContextBuilder.build(processRepository.getTaskDetail(taskId)));
      const mapping = db.prepare(`SELECT strategy_type, strategy_params_json FROM task_field_mappings WHERE task_id=? AND original_field_code=?
        AND strategy_type != 'FIELD_ALIAS' ORDER BY id DESC LIMIT 1`).get(taskId, flow);
      assert.strictEqual(mapping.strategy_type, 'P2_AFFINE', '夹具前提：该字段走默认仿射');
      const a = JSON.parse(mapping.strategy_params_json).a;
      const found = [];
      const walk = (node) => {
        if (Array.isArray(node)) return node.forEach(walk);
        if (!node || typeof node !== 'object') return;
        if (node.field_code === flow && 'fluctuation_value' in node) found.push(node.fluctuation_value);
        Object.values(node).forEach(walk);
      };
      walk(desPkg);
      assert(found.length > 0, '出境包里找不到该字段的 fluctuation_value（断言会恒真）');
      for (const v of found) assert.strictEqual(v, Math.round(Math.abs(a) * 2.5 * 10000) / 10000, `标准差应为 |a|·σ，实得 ${v}`);
    });

    test('⑰ 名称含「℃」的字段：原文写法也被替换为代号，出口扫描可命中', () => {
      const raw = `字段 ${flowName} 当前偏高`;
      const projected = projection.projectOutboundIdentityText(taskId, raw);
      assert(!projected.includes(flowName), `含 ℃ 的原文字段名未被替换：${projected}`);
      assert(projection.scanOutboundIdentityLeaks(taskId, raw).some(hit => hit.value === flowName), '出口扫描未命中原文写法');
    });

    test('⑱ C2 预览的本地原文是解密后的明文（源码锁定）', () => {
      const src = fs.readFileSync(path.join(root, 'dist', 'services', 'external-model-call-service.js'), 'utf8');
      const fn = src.slice(src.indexOf('function outboundFieldMappings('), src.indexOf('function wasOutboundPreviewConfirmed('));
      assert(/local_value:[^\n]*decryptFieldValue\(row\.original_value\)/.test(fn), 'outboundFieldMappings 仍直接展示加密的 original_value');
    });

    test('⑲ 完整外发预览不可被遮罩点击/Esc 关闭（源码锁定）', () => {
      const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
      const showModal = app.slice(app.indexOf('function showModal('), app.indexOf('function closeModal('));
      assert(/if \(dismissible && e\.target === dialog\) closeModal\(\)/.test(showModal), '遮罩点击仍无条件关闭');
      assert(/if \(dismissible\) closeModal\(\)/.test(showModal), 'Esc/cancel 仍无条件关闭');
      const tc = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-center.js'), 'utf8');
      assert(/t\('完整外发预览'\), body, footer, true, \{ dismissible: false \}\)/.test(tc), '完整外发预览未声明不可随手关闭');
    });

    test('⑳ 云端返回里的代号在数值还原前被还原：编码键→字段编码，正文→可读字段名', () => {
      const codeAlias = projection.projectOutboundIdentityText(taskId, flow);
      const nameAlias = projection.projectOutboundIdentityText(taskId, flowName);
      assert(/^F_[A-F0-9]{20}$/.test(codeAlias) && /^FIELD_[A-F0-9]{20}$/.test(nameAlias), `夹具前提：代号形态 ${codeAlias} / ${nameAlias}`);
      const restored = projection.restoreOutboundIdentityPayload(taskId, {
        recommendations: [{ action_target_code: codeAlias, risk_notes: [`${nameAlias} 偏高；关注 ${codeAlias}`, `需监控单元7密相温度${codeAlias}不超过720℃`] }],
      });
      assert.strictEqual(restored.recommendations[0].action_target_code, flow);
      assert.strictEqual(restored.recommendations[0].risk_notes[0], `${flowName} 偏高；关注 ${flowName}`);
      // ⑳-b：代号前紧贴中文时也要还原（装机实测「单元7密相温度F_1677…」残留）。
      assert.strictEqual(restored.recommendations[0].risk_notes[1], `需监控单元7密相温度${flowName}不超过720℃`);
      const src = fs.readFileSync(path.join(root, 'dist', 'services', 'outbound', 'outbound-completion-processor.js'), 'utf8');
      assert(src.indexOf('restoreOutboundIdentityPayload(taskId') < src.indexOf('desensitizationPipeline.restore(taskId'),
        '代号还原必须在数值还原之前');
    });

    test('㉓ 编辑页空状态自带出口；登录恢复不落进没有任务的编辑页（源码锁定）', () => {
      const editor = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-task-data-editor.js'), 'utf8');
      const empty = editor.slice(editor.indexOf("t('请从分析任务中心选择一个任务进入编辑')"), editor.indexOf("t('请从分析任务中心选择一个任务进入编辑')") + 400);
      assert(/gwAction\('tde\.exitEditorFullscreen'\)/.test(empty), '全屏编辑页的空状态没有返回按钮');
      const app = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
      const restore = app.slice(app.indexOf('window._restoreLastPage = async function'), app.indexOf('window.togglePwdVisibility'));
      assert(/page === 'page-task-data-editor' && !\(typeof currentEditTaskId !== 'undefined' && currentEditTaskId\)\) return 'page-task-center'/.test(restore),
        '登录恢复仍可能落进没有任务的全屏编辑页');
    });

    test('⑬ 台账消费只到 consumed；markSent 后才是 sent 且记发送时刻；重复消费被拒', () => {
      const rec = outboundSecurityRepository.createApproval({
        task_id: taskId, target_provider_id: 'z1g-cloud', desensitization_applied: true,
        field_summary: { total: 0, a: 0, b: 0, c_blocked: 0, map: [] }, payload_hash: 'sha256:z1g',
        escalation_reason: 'policy_direct_cloud', escalation_detail: { requested_by: 'Z1' }, expires_minutes: 30,
      });
      assert.strictEqual(outboundSecurityRepository.approve(rec.approval_uuid, 'system:auto-policy', 'z1g').ok, true);
      assert.strictEqual(outboundSecurityRepository.consumeApproval(rec.approval_uuid).allowed, true);
      const consumed = outboundSecurityRepository.getApproval(rec.approval_uuid);
      assert.strictEqual(consumed.status, 'consumed');
      assert.strictEqual(consumed.sent_at, null);
      assert.strictEqual(outboundSecurityRepository.consumeApproval(rec.approval_uuid).allowed, false, '已放行的台账不得再次消费');
      outboundSecurityRepository.markSent(rec.approval_uuid);
      const sent = outboundSecurityRepository.getApproval(rec.approval_uuid);
      assert.strictEqual(sent.status, 'sent');
      assert.ok(sent.sent_at);
    });
  } catch (error) {
    failed++;
    console.error('  ✗ 夹具执行失败\n    ' + (error && error.stack || error));
  } finally {
    try { require(path.join(root, 'dist', 'main', 'database')).closeDatabase?.(); } catch { /* ignore */ }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
    console.log(`[V68-Z1-OUTBOUND-LEAK-GUARD] ${total - failed}/${total} 通过`);
    process.exit(failed ? 1 : 0);
  }
});
