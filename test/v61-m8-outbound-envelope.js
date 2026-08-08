'use strict';

/* V6.1 M8 · 批次外发上下文信封专项（TC61-OUTBOUND-001～012）。
 *
 * 被测缺陷（本轮读源码实测确认，非文档转述）——旧 pruneContextForTokenBudget 的
 * 两级降级都是空转，而且降级后照发不误：
 *   - extractExternalOnly 只看**顶层数组成员**的 is_external_send。六层包的
 *     layer3_process_dynamic 成员是"区域"，区域上没有这个标记 → 整层被判不合格全部丢掉；
 *     真正该过滤的 metrics[] 藏在 区域→工段→装置→测点 四层之下，从未被看过。
 *   - extractCoreOnly 取的四个键里有三个在当前 DTO 中根本不存在（真实键是 layer1_…layer6_），
 *     结果只剩一个 task_summary。
 *   - 两级降级后没有任何终止条件：仍超预算照发，且从不检查字节数。
 *   合起来 = 上下文一超预算，发给云端的是近乎空白的包，模型据此"分析"出建议，
 *   本地看不出任何异常——比直接报错危险得多。
 *
 * 判别力设计：001/002 直接对旧实现取证（证明缺陷真实存在，不是文档转述）；
 * 003～008 锁住新信封的递归白名单、真实核心键、双硬门与 fail-closed；
 * 009～012 锁住会话累计账本与可解释裁剪报告。
 */
const assert = require('assert');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const env = require(path.join(root, 'dist', 'services', 'outbound', 'context-envelope'));
const legacy = require(path.join(root, 'dist', 'services', 'outbound', 'http-transport'));

let failed = 0;
const check = (name, fn) => {
  try { fn(); console.log(`${name} 通过`); }
  catch (e) { failed++; console.error(`${name} 失败: ${e && e.message ? e.message : e}`); }
};

/** 造一个结构与真实六层包一致的上下文：区域→工段→装置→测点四层嵌套。 */
function buildPkg(metricCount, externalRatio) {
  const metrics = [];
  for (let i = 0; i < metricCount; i++) {
    metrics.push({
      field_code: `PC_F${i}`, field_name: `参数${i}`, unit: '℃',
      actual_value: 500 + i, is_external_send: i < Math.floor(metricCount * externalRatio),
    });
  }
  return {
    task_summary: { task_code: 'T-1', task_name: '批次分析', task_type: 'current_optimization',
      target_summary: '提高收率', constraint_summary: '温度≤560', confidentiality_level: 'normal', plant_code: null },
    layer1_static: [{ area_name: '装置', description: '常减压' }],
    layer2_raw_material: [{ field_code: 'RM_1', field_name: '原料硫含量', unit: '%', actual_value: 1.2, is_external_send: true }],
    layer3_process_dynamic: [{
      area_name: '反应区', stages: [{ stage_name: '反应段', units: [{ unit_name: 'R-101', metrics }] }],
    }],
    layer4_intermediate: [],
    layer5_product_quality: [{ field_code: 'PQ_1', field_name: '软化点', unit: '℃', actual_value: 78, is_external_send: true }],
    layer6_constraint_boundary: [{ field_code: 'PC_F0', safe_range_min: 400, safe_range_max: 560, constraint_type: 'hard' }],
    data_quality: { overall_score: 0.9, flags: [{ code: 'LAB_MISSING', message: '缺 3 条化验' }] },
    lag_config: [{ field_code: 'PQ_1', lag_minutes: 120 }],
    desensitization_note: '已按 A 类脱敏',
  };
}

// ── TC61-OUTBOUND-001：旧实现取证——external_only 会删掉整个工艺层 ───────────
check('TC61-OUTBOUND-001', () => {
  const pkg = buildPkg(6, 0.5);
  const old = legacy.extractExternalOnly(pkg);
  assert.deepStrictEqual(old.layer3_process_dynamic, [],
    '001: 旧实现按顶层成员过滤，区域没有 is_external_send → 整个工艺层被删空（这正是被修的缺陷）');
  // 10 = 6 工艺测点 + 原料 + 产品 + layer6 约束条目 + lag_config 条目。
  // 后两类也带 field_code——countMetrics 数的是"带 field_code 的条目"，不是"测点"，
  // 但受保护键从不被裁，它们在 before/after 里是常数，不影响裁剪量的解读。
  assert.strictEqual(env.countMetrics(pkg), 10, '001: 原包共 10 个带 field_code 的条目');
  assert.strictEqual(env.countMetrics(old), 2, '001: 旧实现把 6 个工艺测点全丢了，只剩顶层两个');
});

// ── TC61-OUTBOUND-002：旧实现取证——core_only 的键在 DTO 里不存在 ────────────
check('TC61-OUTBOUND-002', () => {
  const pkg = buildPkg(4, 1);
  const old = legacy.extractCoreOnly(pkg);
  assert.deepStrictEqual(Object.keys(old), ['task_summary'],
    '002: 旧 core_only 取 raw_materials/process_metrics/product_results 三个不存在的键，结果只剩 task_summary');
  assert.strictEqual(env.countMetrics(old), 0,
    '002: 降到 core_only 后测点为 0——且旧实现还会把这份空包发出去');
});

// ── TC61-OUTBOUND-003：递归白名单——深层 metrics 按 is_external_send 过滤 ────
check('TC61-OUTBOUND-003', () => {
  const pkg = buildPkg(6, 0.5);
  const { payload, dropped } = env.extractExternalOnlyDeep(pkg);
  assert.strictEqual(dropped, 3, '003: 6 个工艺测点中 3 个非外发，必须被剔除');
  const kept = payload.layer3_process_dynamic[0].stages[0].units[0].metrics;
  assert.strictEqual(kept.length, 3, '003: 深层 metrics 必须真的被过滤，而不是整层删掉');
  assert.ok(kept.every(m => m.is_external_send === true), '003: 留下的必须全是外发字段');
  assert.strictEqual(payload.layer6_constraint_boundary.length, 1, '003: 约束边界属受保护键，不参与外发面裁剪');
  assert.ok(payload.data_quality && payload.data_quality.flags.length === 1, '003: 质量警告不得被裁掉');
});

// ── TC61-OUTBOUND-004：全部非外发时，空容器随之移除而不是留空壳 ─────────────
check('TC61-OUTBOUND-004', () => {
  const pkg = buildPkg(4, 0);
  const { payload } = env.extractExternalOnlyDeep(pkg);
  assert.strictEqual(payload.layer3_process_dynamic, undefined,
    '004: 测点全被剔除后，区域/工段/装置空壳必须一并移除（空壳既费 Token 又暗示"这里有东西"）');
  assert.ok(payload.task_summary, '004: 受保护键仍在');
});

// ── TC61-OUTBOUND-005：core_only 用真实层键，核心证据一条不丢 ────────────────
check('TC61-OUTBOUND-005', () => {
  const pkg = buildPkg(6, 1);
  const core = env.extractCoreOnlyDeep(pkg);
  for (const k of ['task_summary', 'layer6_constraint_boundary', 'data_quality', 'lag_config', 'desensitization_note']) {
    assert.ok(core[k] !== undefined, `005: 受保护键 ${k} 不得丢失（核心约束/目标/单位/质量警告/血缘）`);
  }
  assert.ok(core.layer2_raw_material && core.layer3_process_dynamic && core.layer5_product_quality,
    '005: core_only 必须用真实层键 layer2/3/5，而不是不存在的 raw_materials/process_metrics/product_results');
  assert.ok(env.countMetrics(core) > 0, '005: core_only 不得退化成空包');
});

// ── TC61-OUTBOUND-006：预算充足 → full，不做无谓裁剪 ────────────────────────
check('TC61-OUTBOUND-006', () => {
  const pkg = buildPkg(4, 0.5);
  const r = env.buildOutboundEnvelope(pkg, { tokenBudget: 1000000, maxRequestBytes: 8 * 1024 * 1024 });
  assert.strictEqual(r.report.level, 'full', '006: 预算充足时不得裁剪');
  assert.strictEqual(r.report.blocked, false);
  assert.strictEqual(r.report.metricsAfter, r.report.metricsBefore, '006: full 级别不丢测点');
  assert.ok(r.report.tokenEstimate > 0 && r.report.byteSize > 0, '006: 必须给出 Token 与字节事实');
  // O-6 收口后改为域分隔的语义哈希引用：断言完整形态，不接受裸 64 位十六进制退化。
  assert.match(r.report.payloadSha256, /^semantic-sha256:v1:outbound\.context-envelope-payload:[0-9a-f]{64}$/,
    '006: 必须给出带域与版本的 payload 语义哈希引用');
});

// ── TC61-OUTBOUND-007：预算收紧 → 依次降级，级别与原因可解释 ────────────────
check('TC61-OUTBOUND-007', () => {
  const pkg = buildPkg(200, 0.2);
  const full = env.buildOutboundEnvelope(pkg, { tokenBudget: 1000000, maxRequestBytes: 8 * 1024 * 1024 });
  // 预算卡在 full 与 external_only 之间
  const extOnly = env.extractExternalOnlyDeep(pkg).payload;
  const extTokens = legacy.estimateTokens(JSON.stringify(extOnly));
  const r = env.buildOutboundEnvelope(pkg, { tokenBudget: extTokens + 50, maxRequestBytes: 8 * 1024 * 1024 });
  assert.strictEqual(r.report.level, 'external_only', `007: 应降到 external_only（实际 ${r.report.level}）`);
  assert.ok(r.report.metricsAfter < full.report.metricsBefore, '007: 必须真的少发字段');
  const drop = r.report.drops.find(d => d.reason === 'non_external_metric');
  assert.ok(drop && drop.count === 160, `007: 裁剪原因与数量必须可解释（实际 ${JSON.stringify(r.report.drops)}）`);
});

// ── TC61-OUTBOUND-008：core_only 仍超 → fail-closed，绝不发送 ───────────────
check('TC61-OUTBOUND-008', () => {
  const pkg = buildPkg(500, 1);
  const r = env.buildOutboundEnvelope(pkg, { tokenBudget: 50, maxRequestBytes: 8 * 1024 * 1024 });
  assert.strictEqual(r.report.level, 'core_only', '008: 必须降到最小级');
  assert.strictEqual(r.report.blocked, true,
    '008: 最小上下文仍超预算必须阻断——旧实现在这里照发一份近乎空白的包');
  assert.match(r.report.blockReason, /Token/, '008: 阻断原因必须人语可读');
});

// ── TC61-OUTBOUND-009：字节门独立于 Token 门 ────────────────────────────────
check('TC61-OUTBOUND-009', () => {
  const pkg = buildPkg(50, 1);
  const r = env.buildOutboundEnvelope(pkg, { tokenBudget: 1000000, maxRequestBytes: 200 });
  assert.strictEqual(r.report.blocked, true,
    '009: Token 是估算值、字节是事实值，两道门必须独立——只看 Token 会让超限以供应商 413 暴露，那时数据已出境');
  assert.match(r.report.blockReason, /字节/, '009: 必须指明是字节门');
});

// ── TC61-OUTBOUND-010：预算为 0/负数不得"先发再说" ──────────────────────────
check('TC61-OUTBOUND-010', () => {
  const pkg = buildPkg(10, 1);
  const r = env.buildOutboundEnvelope(pkg, { tokenBudget: 0, maxRequestBytes: 8 * 1024 * 1024 });
  assert.strictEqual(r.report.level, 'core_only', '010: 预算耗尽直接进最小级');
  assert.strictEqual(r.report.blocked, true, '010: 预算为 0 时不存在"发得起"的情况');
  assert.ok(r.report.drops.some(d => d.reason === 'token_budget_exhausted'), '010: 原因必须如实登记');
});

// ── TC61-OUTBOUND-011：会话累计账本——两段式/工具轮共用一本账 ────────────────
check('TC61-OUTBOUND-011', () => {
  const b = new env.OutboundSessionBudget(1000);
  assert.strictEqual(b.canAfford(600), true);
  b.consume('stage1_diagnosis', 600);
  assert.strictEqual(b.used, 600);
  assert.strictEqual(b.remaining, 400);
  assert.strictEqual(b.canAfford(600), false,
    '011: 第二轮必须看累计值——只看单条消息等于允许把一次会话拆成 N 段绕过上限');
  assert.strictEqual(b.canAfford(400), true);
  b.consume('tool_round_1', 500); // 已发生的超支也要如实记账
  assert.strictEqual(b.used, 1100, '011: 已发生的外发必须记账，即便它导致超支');
  assert.strictEqual(b.remaining, 0);
  assert.deepStrictEqual(b.history.map(r => r.label), ['stage1_diagnosis', 'tool_round_1'],
    '011: 每一轮都要留在账本里，供审计复核');
});

// ── TC61-OUTBOUND-012：报告字段齐备且自洽（审计与界面的数据源） ──────────────
check('TC61-OUTBOUND-012', () => {
  const pkg = buildPkg(30, 0.5);
  // V6.4 B2：计价维已删除，信封不再接受 costPerKiloToken，也不再产出 costEstimate。
  const r = env.buildOutboundEnvelope(pkg, { tokenBudget: 1000000, maxRequestBytes: 8 * 1024 * 1024 });
  const rep = r.report;
  for (const k of ['level', 'blocked', 'metricsBefore', 'metricsAfter', 'drops', 'tokenEstimate', 'byteSize', 'payloadSha256', 'costTier']) {
    assert.ok(rep[k] !== undefined, `012: 报告缺字段 ${k}`);
  }
  // O-6 收口：摘要改走 semanticHashRef，对准**实际外发的那串字节**。这里用同一入口独立
  // 复算，而不是照抄实现里的表达式——照抄只能证明代码等于自己。
  const { semanticHashRef } = require(path.join(root, 'dist', 'shared', 'contracts', 'canonical-hash'));
  assert.strictEqual(rep.payloadSha256,
    semanticHashRef('outbound.context-envelope-payload', JSON.stringify(r.payload)),
    '012: 哈希必须是真实 payload 的哈希（审批凭它防篡改）');
  assert.strictEqual(rep.byteSize, Buffer.byteLength(JSON.stringify(r.payload), 'utf8'),
    '012: 字节数必须是 UTF-8 事实值');
  assert.ok(!('costEstimate' in rep), '012: V6.4 B2 已删除计价维，信封报告不应再带 costEstimate');
  assert.ok(['low', 'medium', 'high'].includes(rep.costTier), '012: 费用等级必须是三档之一');
});

if (failed === 0) {
  console.log('\nV6.1 M8 专项全部通过（TC61-OUTBOUND-001～012）');
  process.exit(0);
} else {
  console.error(`\nV6.1 M8 专项失败 ${failed} 项`);
  process.exit(1);
}
