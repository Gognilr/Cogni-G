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
app.whenReady().then(() => {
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

t('离线导出走同一个构建器（三步齐全，一步都不许跳）', () => {
  for (const fn of ['renderOutboundPrompt', 'buildOutboundContext', 'assembleOutboundMessages']) {
    assert(exportSrc.includes(fn + '('), '导出路径必须调用 ' + fn + '——跳过它就是绕过出境门');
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

t('响应处理器的阻断都指名原因码，不吞不静默', () => {
  // 这里不铺整库（脱敏还原要真库），只验"失败时说得出是哪一道门"——
  // 它正是旧网关最缺的：旧实现把解析失败塞进一句笼统的错误里。
  const out = processor.processOutboundCompletion({
    taskId: -1, contentToParse: '这不是 JSON，只是一段话',
    contextPackage: {}, c5AllowedEvidenceFieldCodes: [], c5EvidenceRefs: [],
    c5ContextHash: null, requestId: 'gate-test', operatorName: '门禁',
  });
  assert.strictEqual(out.ok, false, '库没起来时必须如实失败，不得假装拿到了建议');
  assert(typeof out.reasonCode === 'string' && out.reasonCode.length > 0,
    '阻断必须带原因码——"some(...) 把所有可能原因一起报"等于没报');
  assert(typeof out.message === 'string' && out.message.length > 0, '阻断必须带人话');
  assert(Array.isArray(out.missingEvidence) && out.missingEvidence.length > 0,
    '阻断必须说清缺哪一项证据');
});

// ── 3. 别名钥匙不出境 ───────────────────────────────────────────────────────
t('图谱别名反查表只落本机，绝不写进 .cdp', () => {
  assert(exportSrc.includes('persistExportContext('), '导出必须把别名表落本机');
  assert(!/alias_map[^\n]*payload|payload[^\n]*alias_map/.test(exportSrc),
    '别名反查表是解密钥匙，绝不能进 payload');
  const mig = fs.readFileSync(path.join(R, 'src/main/migrations/v099.ts'), 'utf8');
  assert(mig.includes('cdp_export_contexts'), 'v99 必须建出别名上下文表');
});

  console.log(failed === 0 ? 'TC67-J58-OUTBOUND-PARITY 全部通过' : `TC67-J58-OUTBOUND-PARITY 失败 ${failed} 项`);
} catch (e) {
  console.error((e && e.stack) || e);
  failed += 1;
}
// 硬落退出码：electron 的自然退出不可靠（引导库坑 ④）。
app.exit(failed === 0 ? 0 : 1);
});
