/**
 * TC67-J58-OUTBOUND-PARITY —— 离线外发与直连必须是同一套实现。
 *
 * 由来：2026-09-18 阶段 6 验收实测到，`.cdp` 离线导出是另一条手写的路——不脱敏、
 * 不剥离结构标识符、不过 C5 出境门、不用产品自己的提示词模板，而网关又自己解析响应。
 * 结果是「网关的结果与直连不是一回事」：送出去的 Prompt 零数据，拿回来的建议无幅度，
 * 回包最终被本地佐证器判 `unverifiable` 拒收。负责人裁定：**网关只是物理隔离的
 * 搬运通道，结果应当与直连一致。**
 *
 * 这道门守的是**能力不是接线**：
 *   - 共用模块的关键分支逐条真调（C5 证据门、第二道规则、空响应），不看源码字符串；
 *   - 同时断言两条路都**确实**走共用模块（这一条是接线，但它是"一套实现"的前提，
 *     所以配了正反两面：不仅要求导出侧引用三步，还要求它**不再**自己拼 payload）。
 *
 * 反例（逐条实跑过）：
 *   A 把 C5 响应证据门改成恒真 → 红在「非法证据引用必须阻断」
 *   B 导出侧绕过 buildOutboundContext 直接拼包 → 红在「导出必须经过出境门」
 *   C 第二道规则 determinate=false 时放行 → 红在「规则未形成确定结论必须阻断」
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const R = path.resolve(__dirname, '..');
let failed = 0;
function t(name, fn) {
  try { fn(); console.log('  ✓ ' + name); }
  catch (e) { failed++; console.error('  ✗ ' + name + '\n    ' + (e && e.message)); }
}

// 服务层模块（含 logger / database）在 require 期就要 electron app，
// 所以这道门跟仓库里其它服务层门一样跑在 electron 下，而不是裸 node。
// 只用临时库与合成任务。实际导出不联网；替代 RAG 与后台增强，不接入侧车。
async function exerciseOffline(dir) {
  const { ipcMain } = require('electron');
  const database = require('../dist/main/database');
  const db = database.initDatabase(path.join(dir, 'fixture.db'));
  const ctx = require('../dist/main/ipc-context');
  const { taskRepository: repo } = require('../dist/repositories/task-repository');
  const { cdpExportService: cdp } = require('../dist/services/cdp-export-service');
  const approval = require('../dist/main/outbound-preview-approval');
  const { installOutboundPreviewFixture } = require(path.join(R, 'test/helpers/outbound-preview-fixture'));
  const previews = installOutboundPreviewFixture(approval);
  const originalHandle = ipcMain.handle;
  const builder = require('../dist/services/outbound/outbound-request-builder');
  const config = require('../dist/services/model-config-service').modelConfigService;
  const cleanup = [];
  function replace(obj, key, value) {
    const old = obj[key];
    cleanup.push(() => { obj[key] = old; });
    obj[key] = value;
  }
  try {
    replace(config, 'getActiveProviderConfig', () => ({ model_type: 'stub' }));
    replace(config, 'getDefaultProvider', () => ({ id: 'stub', provider_type: 'local' }));
    replace(require('../dist/services/analysis-enrichment-service').analysisEnrichmentService, 'ensure', async () => {});
    const trace = [];
    const rag = { plant_docs: 'J58FakePlant', industry_refs: 'J58FakeRef' };
    replace(require('../dist/services/outbound/context-builders'), 'fetchRagBlocks', async () => {
      trace.push('rag');
      return rag;
    });
    replace(require('../dist/services/local-context-builder'), 'buildLocalContextPack', () => {
      trace.push('local-evidence');
      return { evidence_block_text: 'J58FakeEvidence' };
    });
    const userId = Number(db.prepare("INSERT INTO users(username,display_name,password_hash,role) VALUES('j58','合成','x','admin')").run().lastInsertRowid);
    ctx.setCurrentUser({ id: userId, username: 'j58', display_name: '合成', role: 'admin' });
    db.prepare("INSERT INTO process_defs(process_code,process_name,is_builtin) VALUES('j58_synthetic','合成工艺',1)").run();
    db.prepare("INSERT INTO prompt_templates(template_code,template_name,task_type,is_default,active_version_no,enabled) VALUES('J58','合成','target_achievement',1,'1',1)").run();
    db.prepare("INSERT INTO prompt_template_versions(template_code,version_no,role_prompt,task_prompt,data_prompt,reasoning_prompt,output_prompt,created_by) VALUES('J58','1','合成分析 {{industry_ref_knowledge}}','合成目标 {{plant_doc_evidence}}','{{context}}','合成推理','返回 JSON','test')").run();
    const { id } = repo.createTask({ task_name: '合成离线任务', task_type: 'target_achievement', task_source: 'manual',
      confidentiality_level: 'normal', creator_name: '合成', creator_user_id: userId, target_summary: '合成目标' });
    db.prepare("UPDATE analysis_tasks SET process_code='j58_synthetic',task_status='awaiting_offline_result' WHERE id=?").run(id);

    // 标记实际调用和上下游值，不能靠改函数名、补注释或调用后丢掉结果蒙混过关。
    const { renderOutboundPromptWithRag, buildOutboundContext, assembleOutboundMessages } = builder;
    let prompt, context, messages, block = true;
    replace(builder, 'renderOutboundPromptWithRag', (input, blocks) => {
      assert.strictEqual(input.isLocalProvider, false);
      assert.strictEqual(blocks, undefined, '离线导出及预览不能传入本地知识块');
      trace.push('prompt');
      prompt = renderOutboundPromptWithRag(input, blocks);
      return prompt;
    });
    replace(builder, 'buildOutboundContext', input => {
      assert.strictEqual(input.isLocalProvider, false);
      assert.strictEqual(input.desensitizedPackage, prompt.desensitizedPackage);
      trace.push('context');
      if (block) return { ok: false, reasonCode: 'J58_TEST_BLOCK', message: '合成拒绝' };
      context = buildOutboundContext(input);
      return context;
    });
    replace(builder, 'assembleOutboundMessages', input => {
      assert.strictEqual(input.isLocalProvider, false);
      assert.strictEqual(input.renderedPrompt, prompt.renderedPrompt);
      assert.strictEqual(input.contextJson, context.contextJson);
      assert.strictEqual(input.c5ResponseInstruction, context.c5ResponseInstruction);
      trace.push('messages');
      messages = assembleOutboundMessages(input);
      return messages;
    });
    const file = path.join(dir, 'fixture.cdp');
    const send = () => cdp.exportTaskToPath(id, file, {}, '合成', true);
    await assert.rejects(send(), /J58_TEST_BLOCK.*合成拒绝/);
    assert.deepStrictEqual(trace.splice(0), ['prompt', 'context']);
    assert.strictEqual(previews.length, 0);
    assert.strictEqual(fs.existsSync(file), false);
    assert.strictEqual(repo.getTaskById(id).outbound_permission, false);
    block = false;
    const preview = await cdp.previewTaskOutbound(id, '合成');
    assert.deepStrictEqual(trace.splice(0), ['prompt', 'context', 'messages']);
    assert.match(preview.prompt_text, /合成分析/);
    assert.doesNotMatch(JSON.stringify(preview), /J58Fake/);
    assert.strictEqual(previews.length, 0);
    assert.strictEqual(fs.existsSync(file), false);
    assert.strictEqual(repo.getTaskById(id).outbound_permission, false);
    await send();
    assert.deepStrictEqual(trace, ['prompt', 'context', 'messages']);
    const bytes = fs.readFileSync(file);
    const body = bytes.subarray(36).toString('utf8');
    assert.strictEqual(previews.length, 1);
    assert.strictEqual(body, previews[0].outbound_body);
    assert.match(body, /合成目标/);
    assert.doesNotMatch(body, /j58_synthetic|restoration_snapshot|alias_map|J58Fake/);
    const pkg = cdp.importTask(file).payload;
    assert.ok(pkg.request.messages.length > 0);
    const { projectOutboundIdentityPayload } = require('../dist/services/outbound/outbound-identity-projection');
    assert.deepStrictEqual(pkg.request.messages, projectOutboundIdentityPayload(id, messages.apiMessages));
    assert.strictEqual(pkg.request.response_contract, context.c5ResponseInstruction);
    console.log('  ✓ 离线导出实际三步、拒绝停步、预览与导出零读本地知识、审批与脱敏落盘一致');

    let receive;
    ipcMain.handle = (name, fn) => { if (name === 'task:receiveOfflineResult') receive = fn; };
    try { require('../dist/main/ipc/task').registerTaskHandlers(ctx.createIpcContext()); }
    finally { ipcMain.handle = originalHandle; }
    for (const [text, finish] of [['不是结构化响应', 'stop'], ['', 'length']]) {
      const result = await receive({}, id, JSON.stringify({
        schema_version: 2, source: 'offline_gateway', model_name: 'stub', model_version: 'fixture',
        process_code: pkg.task.process_code, generated_at: new Date().toISOString(),
        input_manifest_sha256: bytes.subarray(4, 36).toString('hex'), raw_completion: text, finish_reason: finish,
      }), '合成');
      assert.strictEqual(result.ok, false);
      assert.strictEqual(result.errorCode, 'OFFLINE_COMPLETION_UNPARSEABLE');
      assert.ok(result.errorMsg.includes('finish_reason=' + finish));
      assert.strictEqual(result.evidence.decision_allowed, false);
      assert.strictEqual(repo.getTaskById(id).task_status, 'awaiting_offline_result');
      for (const table of ['recommendations', 'decision_snapshots']) {
        assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM ' + table + ' WHERE task_id=?').get(id).n, 0);
      }
    }
    console.log('  ✓ 空响应与无效正文明确拒收、不落建议或快照、不推进状态');
  } finally {
    for (const undo of cleanup.reverse()) undo();
    ctx.setCurrentUser(null);
    approval.setOutboundPreviewWindowProvider(null);
    database.closeDatabase();
  }
}

const scratch = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cogni-j58-'));
app.setPath('userData', scratch);
app.whenReady().then(async () => {
try {
console.log('TC67-J58-OUTBOUND-PARITY');

// ── 1. 两条路都走共用模块（"一套实现"的前提） ───────────────────────────────
const directSrc = fs.readFileSync(path.join(R, 'src/services/external-model-call-service.ts'), 'utf8');
const exportSrc = fs.readFileSync(path.join(R, 'src/services/cdp-export-service.ts'), 'utf8');
const importSrc = fs.readFileSync(path.join(R, 'src/main/ipc/task.ts'), 'utf8');

t('直连路径走共用的外发构建器（三步齐全）', () => {
  for (const fn of ['renderOutboundPrompt', 'buildOutboundContext', 'assembleOutboundMessages']) {
    assert(directSrc.includes(fn + '('), '直连路径必须调用 ' + fn);
  }
});

t('直连与 CDP 共用模型资格判定，缺省 ML 不伪装成规则失败', () => {
  assert(directSrc.includes('resolveActiveQualifiedModel(_taskProcCode)'), '直连必须调用共用的工艺模型资格门');
  assert(exportSrc.includes('resolveActiveQualifiedModel(taskProcessCode)'), 'CDP 必须调用同一模型资格门');
  assert(exportSrc.includes("first_rule_status: firstRuleStatus"), 'CDP 必须如实区分第一道规则不适用');
  assert(exportSrc.includes('rule_check_passed: mlPrediction ? ruleResult.passed : null'),
    '没有 ML 预测时 rule_check_passed 必须为空，不可写成 false');
  assert(exportSrc.includes('GLOBAL_CONSTRAINT_VIOLATION') && exportSrc.includes('GLOBAL_RULE_INDETERMINATE'),
    'CDP 导出必须保留直连的全局规则阻断');
  assert(!/OFFLINE_VERIFIER_CORROBORATED|CORROBORATED/.test(importSrc),
    '离线接收不得把未执行的佐证写成已佐证');
});

t('导出侧不得自己拼脱敏/剥离/出境门（否则又变成两套实现）', () => {
  // 这三个是构建器内部的事。导出侧一旦自己调它们，就说明它在另起炉灶。
  for (const forbidden of ['desensitizationPipeline.desensitize(', 'stripRealFieldNames(', 'buildC5OutboundContext(']) {
    assert(!exportSrc.includes(forbidden),
      '导出侧不得自行调用 ' + forbidden + '：该走共用构建器，而不是复制一份管线');
  }
});

t('直连与离线导入共用同一个响应处理器', () => {
  assert(directSrc.includes('processOutboundCompletion('), '直连必须走共用响应处理器');
  assert(importSrc.includes('processOutboundCompletion('), '离线导入必须走共用响应处理器');
});

t('离线导入拒收旧格式回包（自带解析结果、不带模型原文）', () => {
  assert(/OFFLINE_ENVELOPE_LEGACY/.test(importSrc),
    '旧格式回包是在旧网关里解析的，没过 C5 与第二道规则，必须拒收');
});

// ── 2. 共用响应处理器的关键分支逐条真调 ─────────────────────────────────────
const processor = require(path.join(R, 'dist/services/outbound/outbound-completion-processor.js'));
const gate = require(path.join(R, 'dist/services/outbound/c5-outbound-gate.js'));

t('C5 响应证据门：引用未登记的证据必须阻断（含正例对照）', () => {
  // 直调门本身（处理器内部用的就是它）。正例/负例成对，避免"全拒"也能让负例恒真。
  // ⚠ 引用必须是**对象**且带 ref_id，登记侧还要 ref_type/status/sha256 齐全才算有效登记——
  //    第一版这里把引用写成字符串，结果正负两例都"非法"，负例其实是恒真的。
  const refs = [{ ref_id: 'evidence:known', ref_type: 'FIELD_CODE', status: 'REGISTERED',
                  sha256: 'a'.repeat(64), field_code: 'fcc_rxn_temp' }];
  const bad = gate.validateC5StructuredResponse(
    { recommendations: [{ evidence_refs: [{ ref_id: 'evidence:forged' }] }] }, ['fcc_rxn_temp'], refs);
  const good = gate.validateC5StructuredResponse(
    { recommendations: [{ evidence_refs: [{ ref_id: 'evidence:known' }] }] }, ['fcc_rxn_temp'], refs);
  assert.strictEqual(bad.valid, false, '自造的 evidence 引用必须被判非法');
  assert.deepStrictEqual(bad.invalid_evidence_refs, ['evidence:forged'],
    '必须指名是哪一条引用非法，而不是只说一句"不合法"');
  assert.strictEqual(good.valid, true,
    '已登记的 evidence 引用必须放行——否则上面那条负例是恒真的，等于没守住任何东西');
});

function complete(text) {
  return processor.processOutboundCompletion({
    taskId: -1, contentToParse: text,
    contextPackage: {}, c5AllowedEvidenceFieldCodes: [], c5EvidenceRefs: [],
    c5ContextHash: null, requestId: 'gate-test', operatorName: '门禁',
  });
}

t('无结构化响应是空中间态，绝无候选结果；拒收由入口按停止原因归因', () => {
  assert.deepStrictEqual(complete('这不是 JSON，只是一段话'), {
    ok: true, empty: true, responsePayload: null, restoredJson: null, secondRuleResult: null, recommendations: [],
  });
});

t('可解析正文若还原环境不可用，须明确报告第二道校验失败', () => {
  const out = complete(JSON.stringify({ schema_version: 'v2', result_summary: '合成', recommendations: [] }));
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.reasonCode, 'SECOND_RULE_EXECUTION_FAILED');
  assert.ok(out.message.trim());
  assert.ok(out.missingEvidence.includes('second_rule_check'));
});

t('结构化响应未登记证据被处理器明确阻断', () => {
  const out = complete(JSON.stringify({ schema_version: 'v2', result_summary: '合成',
    recommendations: [{ recommendation_code: 'J58', evidence_fields: [{ field_code: 'not_registered' }],
      suggestion_five_part: { goal: { goal_text: '合成' }, action: { action_target_code: 'j58' } } }] }));
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.reasonCode, 'C5_RESPONSE_EVIDENCE_REFERENCE_NOT_REGISTERED');
  assert.ok(out.message.includes(out.reasonCode));
  assert.deepStrictEqual(out.missingEvidence, ['c5_registered_evidence_reference']);
});

// ── 3. 别名钥匙不出境 ───────────────────────────────────────────────────────
t('图谱别名反查表只落本机，绝不写进 .cdp', () => {
  assert(exportSrc.includes('persistExportContext('), '导出必须把别名表落本机');
  assert(!/alias_map[^\n]*payload|payload[^\n]*alias_map/.test(exportSrc),
    '别名反查表是解密钥匙，绝不能进 payload');
  const mig = fs.readFileSync(path.join(R, 'src/main/migrations/v099.ts'), 'utf8');
  assert(mig.includes('cdp_export_contexts'), 'v99 必须建出别名上下文表');
});

  await exerciseOffline(scratch);
  console.log(failed === 0 ? 'TC67-J58-OUTBOUND-PARITY 全部通过' : `TC67-J58-OUTBOUND-PARITY 失败 ${failed} 项`);
} catch (e) {
  console.error((e && e.stack) || e);
  failed += 1;
}
try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
catch (e) { failed++; console.error(e.message); }
// 硬落退出码：electron 的自然退出不可靠（引导库坑 ④）。
app.exit(failed === 0 ? 0 : 1);
});
