'use strict';

/** V6.8 C3: unknown classifications or missing strategy coverage block exact outbound requests. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const root = path.resolve(__dirname, '..');
const fixture = `c3_${Date.now()}`;
let failed = 0;
function test(name, run) {
  try { run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

app.whenReady().then(() => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-c3-'));
  try {
    app.setPath('userData', userData);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(userData, 'c3.db'));
    const db = database.getDatabase();
    const processCode = `${fixture}_process`;
    db.prepare(`INSERT INTO process_defs (process_code,process_name,is_builtin) VALUES (?, 'C3 fixture', 1)`).run(processCode);
    const taskId = Number(db.prepare(`INSERT INTO analysis_tasks
      (task_code,task_name,task_type,task_source,task_status,confidentiality_level,creator_name,
       process_code,target_summary)
      VALUES (?, ?, 'current_optimization','manual','draft','normal','C3 fixture',?,'policy coverage fixture')`)
      .run(`${fixture}_task`, `${fixture} task`, processCode).lastInsertRowid);

    const coverage = require(path.join(root, 'dist', 'services', 'outbound', 'outbound-policy-coverage'));
    const projection = require(path.join(root, 'dist', 'services', 'outbound', 'outbound-identity-projection'));
    const fieldCode = `${fixture}_new_field`;
    db.prepare(`INSERT INTO field_dictionary (field_code,field_name,process_code) VALUES (?,?,?)`)
      .run(fieldCode, 'C3 fixture new field', processCode);
    const outbound = projection.projectOutboundIdentityPayload(taskId, { metrics: [{ field_code: fieldCode, actual_value: 41.5 }] });
    const alias = outbound.metrics[0].field_code;

    test('新字段即使已被匿名映射，未分级仍阻断并指明系统管理员岗位', () => {
      const issues = coverage.inspectOutboundPolicyCoverage(taskId, outbound);
      assert.strictEqual(issues.length, 1);
      assert.strictEqual(issues[0].field_code, fieldCode);
      assert.match(issues[0].reason, /未登记有效的 A\/B\/C 分级/);
      assert.match(issues[0].required_role, /系统管理员/);
    });

    db.prepare(`INSERT INTO field_classification
      (field_code,field_category,classification,restore_whitelist,external_send_allowed,enabled)
      VALUES (?, 'process_metric','B',0,1,1)`).run(fieldCode);
    test('只补分级但没有本次已应用策略映射仍然阻断', () => {
      const issues = coverage.inspectOutboundPolicyCoverage(taskId, outbound);
      assert.strictEqual(issues.length, 1);
      assert.match(issues[0].reason, /没有已应用且受支持的脱敏策略映射/);
    });

    const addAppliedMapping = (strategy, output) => db.prepare(`INSERT INTO task_field_mappings
      (task_id,target_field_category,original_field_code,original_field_name,original_value,desensitized_value,strategy_type)
      VALUES (?, 'metric', ?, 'C3 fixture new field', '41.5', ?, ?)`)
      .run(taskId, fieldCode, output, strategy);
    addAppliedMapping('P2_AFFINE', '17.2');
    test('字段分级与受支持策略均已覆盖时可确认整单，不产生逐项勾选要求', () => {
      assert.deepStrictEqual(coverage.inspectOutboundPolicyCoverage(taskId, outbound), []);
    });

    db.prepare(`UPDATE field_classification SET enabled=0 WHERE field_code=?`).run(fieldCode);
    test('禁用的旧分级按未覆盖处理', () => {
      const issues = coverage.inspectOutboundPolicyCoverage(taskId, outbound);
      assert.strictEqual(issues.length, 1);
      assert.match(issues[0].reason, /分级已停用/);
    });

    db.prepare(`UPDATE field_classification SET enabled=1,classification='C',external_send_allowed=0 WHERE field_code=?`).run(fieldCode);
    test('禁止外发字段只有本次屏蔽映射生效后才算覆盖', () => {
      assert.strictEqual(coverage.inspectOutboundPolicyCoverage(taskId, outbound).length, 1);
      addAppliedMapping('P0_BLOCK', '[已屏蔽-核心机密]');
      assert.deepStrictEqual(coverage.inspectOutboundPolicyCoverage(taskId, outbound), []);
    });

    const unknownCode = `${fixture}_unregistered_code`;
    const unknown = projection.projectOutboundIdentityPayload(taskId, { field_code: unknownCode, current_value: 9 });
    test('未在任务字段字典登记的新标识通过本地 FIELD_ALIAS 台账反查后仍会被抓到', () => {
      const issues = coverage.inspectOutboundPolicyCoverage(taskId, unknown);
      assert.strictEqual(issues.length, 1);
      assert.strictEqual(issues[0].field_code, unknownCode);
    });

    const service = fs.readFileSync(path.join(root, 'src/services/external-model-call-service.ts'), 'utf8');
    const preview = fs.readFileSync(path.join(root, 'src/main/outbound-preview-approval.ts'), 'utf8');
    const ui = fs.readFileSync(path.join(root, 'src/renderer/pages/page-task-center.js'), 'utf8');
    test('coverage issue 进入预览且主进程拒绝对未覆盖请求的确认，UI 禁用发送并显示责任岗位', () => {
      // 只在进程内用已投影的合成伪名核对预览，不打开窗口、不调用任何传输层。
      const envelope = require(path.join(root, 'dist/services/outbound/authorized-outbound-envelope'));
      const approval = require(path.join(root, 'dist/main/outbound-preview-approval'));
      assert.notStrictEqual(unknown.field_code, unknownCode);
      const body = JSON.stringify({field_code:unknown.field_code});
      const issues = envelope.inspectAuthorizedOutboundBody(taskId, body, 'direct');
      assert.strictEqual(issues.length, 1);
      assert.strictEqual(issues[0].field_code, unknownCode);
      assert.match(issues[0].required_role, /系统管理员/);
      let shown;
      approval.setOutboundPreviewWindowProvider(() => ({
        isDestroyed:()=>false, isMinimized:()=>false, show(){}, focus(){},
        webContents: {isDestroyed:()=>false, send:(channel, request)=>{shown={channel, request};}},
      }));
      try {
        const requestHash = approval.outboundRequestSha256('https://fixture.invalid', {}, body);
        approval.requestOutboundPreviewApproval({
          task_id:taskId, outbound_body:body, request_sha256:requestHash,
          can_send:issues.length===0, coverage_issues:issues,
        });
        assert.strictEqual(shown.channel, 'model:outboundPreviewRequired');
        const request = shown.request;
        assert.strictEqual(request.can_send, false);
        assert.deepStrictEqual(request.coverage_issues, issues);
        assert.strictEqual(approval.pendingOutboundPreviewTask(request.preview_id), taskId);
        assert.strictEqual(approval.resolveOutboundPreviewApproval(request.preview_id, taskId, requestHash), false);
        assert.strictEqual(approval.pendingOutboundPreviewTask(request.preview_id), taskId);
      } finally {
        approval.setOutboundPreviewWindowProvider(null);
        if (shown) assert.strictEqual(approval.resolveOutboundPreviewApproval(shown.request.preview_id, taskId, null), true);
      }
      assert(service.includes("const coverageIssues = inspectAuthorizedOutboundBody(taskId, body, 'direct')"));
      assert(service.includes('coverage_issues: coverageIssues'));
      assert(service.includes("const reviewedCoverageIssues = inspectAuthorizedOutboundBody(taskId, body, 'direct')"));
      assert(service.includes('reviewedCoverageIssues.length > 0'));
      assert(service.includes('can_send: coverageIssues.length === 0'));
      assert(preview.includes('if (approvedHash !== null && !item.canSend) return false'));
      assert(ui.includes("coverageIssues.length ? ' disabled' : ''"));
      assert(ui.includes('issue.required_role'));
    });

    console.log(failed === 0 ? 'TC68-C3-OUTBOUND-POLICY-COVERAGE 全部通过' : `TC68-C3-OUTBOUND-POLICY-COVERAGE 失败 ${failed} 项`);
  } catch (error) {
    failed++;
    console.error((error && error.stack) || error);
  } finally {
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* isolated fixture cleanup */ }
  }
  app.exit(failed === 0 ? 0 : 1);
});
