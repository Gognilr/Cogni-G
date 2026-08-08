'use strict';

/**
 * V6.4 B2 · TC64-OUTBOUND-REASON：Token 计价整维删除 + 失败原因如实回传。
 *
 * 负责人裁定（2026-08-07）：删掉 Token 计价这一整维。本产品的"决策边际经济"
 * 指的是**工艺经济**（收率、能耗、原料单耗），一次模型调用几毛钱不构成要管理的
 * 成本项；把 LLM API 花费做成门、还用它硬拦主链路，是用副线卡死主线。
 * 复查也证实：`payload_cost_estimate` 写进审计表后全仓库无任何 SELECT/UI/核算读它。
 *
 * 本门锁三件事：
 *   ①云端 provider **不配置任何价格**时，C5 不再阻断（这是主链路能不能用的判据）；
 *   ②"钱"这一维在类型、报告、阻断码、DDL 四个层面都真的没了——不是只摘阻断码
 *     留着字段（半删会让下一个人再给它加消费者）；
 *   ③**token 量/字节预算与 DP 次数预算必须仍然生效**——删的是"折算成钱当门"，
 *     不是"token 计量"。没有这条，本门就变成了"把护栏拆干净也算通过"。
 *
 * 运行：electron --no-sandbox test/v64-b2-cost-dimension-removal.js
 */
const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const checks = [];
function check(name, fn) {
  try { fn(); checks.push({ name, ok: true }); }
  catch (error) { checks.push({ name, ok: false, error: String(error && error.message || error) }); }
}

process.on('uncaughtException', error => { console.error(error); process.exit(1); });
const { buildC5OutboundContext, validateC5FinalOutboundBody } = require(path.join(ROOT, 'dist/services/outbound/c5-outbound-gate'));

function cloudInput(overrides = {}) {
  return {
    payload: { task: { id: 1, name: 'B2 门用最小载荷' }, fields: [] },
    is_cloud: true,
    token_budget: 20000,
    max_request_bytes: 200000,
    expected_graph_block_count: 0,
    ...overrides,
  };
}

// ── ① 主链路：云端且未配置任何价格，必须不再被成本原因阻断 ──────────────────
{
  const result = buildC5OutboundContext(cloudInput());
  check('云端未配价格时 C5 不再阻断（主链路可用）', () => {
    assert.strictEqual(result.report.allowed, true,
      `期望放行，实得 blocked_reasons=${JSON.stringify(result.report.blocked_reasons)}`);
  });
  check('阻断原因里不再出现任何成本类原因码', () => {
    const costReasons = result.report.blocked_reasons.filter(r => /COST/i.test(r));
    assert.deepStrictEqual(costReasons, []);
  });
  check('预算报告不再携带任何成本字段', () => {
    for (const key of ['cost_estimate', 'cost_per_kilo_token', 'max_cost', 'cost_status']) {
      assert.ok(!(key in result.report), `报告仍带成本字段 ${key}`);
    }
  });
  check('token/字节计量字段保留（删的是钱不是量）', () => {
    assert.strictEqual(typeof result.report.token_estimate, 'number');
    assert.strictEqual(typeof result.report.byte_size, 'number');
    assert.strictEqual(result.report.max_tokens, 20000);
  });
}

// ── ② token / 字节预算仍必须真的能拦下——否则本门等于允许把护栏拆光 ─────────
{
  const tiny = buildC5OutboundContext(cloudInput({ token_budget: 1 }));
  check('token 预算仍然生效（超预算必须阻断）', () => {
    assert.strictEqual(tiny.report.allowed, false);
    assert.ok(tiny.report.blocked_reasons.includes('C5_CONTEXT_TOKEN_BUDGET_EXCEEDED'),
      `实得 ${JSON.stringify(tiny.report.blocked_reasons)}`);
  });
  const tinyBytes = buildC5OutboundContext(cloudInput({ max_request_bytes: 1 }));
  check('字节预算仍然生效（超预算必须阻断）', () => {
    assert.strictEqual(tinyBytes.report.allowed, false);
    assert.ok(tinyBytes.report.blocked_reasons.includes('C5_CONTEXT_BYTE_BUDGET_EXCEEDED'),
      `实得 ${JSON.stringify(tinyBytes.report.blocked_reasons)}`);
  });
}

// ── ③ 终body门同样不得再有成本维，但体量维必须还在 ────────────────────────
{
  const body = JSON.stringify({ messages: [{ role: 'user', content: 'B2' }] });
  const ok = validateC5FinalOutboundBody({
    body,
    messages: [{ role: 'user', content: 'B2' }],
    is_cloud: true,
    token_budget: 20000,
    max_request_bytes: 200000,
    expected_graph_block_count: 0,
  });
  check('终 body 门：云端未配价格不再阻断', () => {
    assert.ok(!ok.report.blocked_reasons.some(r => /COST/i.test(r)),
      `实得 ${JSON.stringify(ok.report.blocked_reasons)}`);
  });
  const tooBig = validateC5FinalOutboundBody({
    body,
    messages: [{ role: 'user', content: 'B2' }],
    is_cloud: true,
    token_budget: 20000,
    max_request_bytes: 1,
    expected_graph_block_count: 0,
  });
  check('终 body 门：字节上限仍然生效', () => {
    assert.ok(tooBig.report.blocked_reasons.includes('C5_FINAL_BODY_BYTES_EXCEEDED'),
      `实得 ${JSON.stringify(tooBig.report.blocked_reasons)}`);
  });
}

// ── ④ 源码层面：不得停在"半删"（留着字段和列等于把成本推给下一轮）──────────
{
  const fs = require('fs');
  const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const stripComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(?:\/\/|\*).*$/gm, '');
  const sources = [
    'src/services/outbound/c5-outbound-gate.ts',
    'src/services/outbound/context-envelope.ts',
    'src/services/external-model-call-service.ts',
    'src/services/model-config-service.ts',
    'src/repositories/outbound-security-repository.ts',
    'src/renderer/pages/page-model-config.js',
  ];
  check('计价字段已从全部承载文件中删除（剥注释后比对）', () => {
    const leftovers = [];
    for (const rel of sources) {
      const text = stripComments(read(rel));
      for (const token of ['cost_per_kilo_token', 'max_cost_per_call', 'payload_cost_estimate', 'costPerKiloToken', 'costEstimate', 'cost_status']) {
        if (text.includes(token)) leftovers.push(`${rel} 仍含 ${token}`);
      }
    }
    assert.deepStrictEqual(leftovers, [], leftovers.join('; '));
  });
  check('两个成本阻断码在源码中已不存在', () => {
    const gate = stripComments(read('src/services/outbound/c5-outbound-gate.ts'));
    assert.ok(!gate.includes('C5_COST_PRICE_NOT_CONFIGURED'));
    assert.ok(!gate.includes('C5_COST_LIMIT_EXCEEDED'));
  });
  check('token 计量与 DP 预算未被顺手删掉', () => {
    const repo = stripComments(read('src/repositories/outbound-security-repository.ts'));
    assert.ok(repo.includes('payload_token_estimate'), 'payload_token_estimate 不应被删除');
    const svc = stripComments(read('src/services/external-model-call-service.ts'));
    assert.ok(/checkDpBudget/.test(svc), 'DP 预算检查不应被删除');
  });
}

// ── ⑤ DDL：审计表不得再有 payload_cost_estimate 列（须走迁移 DROP COLUMN）────
{
  const database = require(path.join(ROOT, 'dist/main/database'));
  let columns = null;
  try {
    const db = database.initDatabase(':memory:');
    columns = db.prepare("SELECT name FROM pragma_table_info('outbound_security_audits')").all().map(r => r.name);
  } catch (error) {
    columns = { error: String(error && error.message || error) };
  }
  check('空库升到 head 后 outbound_security_audits 不再有 payload_cost_estimate 列', () => {
    assert.ok(Array.isArray(columns), `迁移探测失败：${JSON.stringify(columns)}`);
    assert.ok(!columns.includes('payload_cost_estimate'), `列仍存在，实得 ${columns.join(',')}`);
    assert.ok(columns.includes('payload_token_estimate'), 'token 估算列不应被一起删掉');
  });
}

for (const c of checks) console.log(`${c.ok ? '  ✓' : '  ✗'} ${c.name}${c.ok ? '' : ` —— ${c.error}`}`);
const failed = checks.filter(c => !c.ok);
console.log(`[TC64-OUTBOUND-REASON] ${checks.length - failed.length}/${checks.length} 通过`);
process.exitCode = failed.length ? 1 : 0;
// 本门必须在 electron 下跑（迁移运行器 require 了 electron 的 app）。electron 主进程
// 不会因脚本执行完就退出，必须显式退出；用 app.exit(code) 而非 app.quit()——后者
// 走正常退出流程会把退出码吞成 0，那正是仓库纪律里记过的假绿来源。
try {
  const { app } = require('electron');
  if (app && typeof app.exit === 'function') app.exit(failed.length ? 1 : 0);
} catch (_) { /* 普通 node 下无需处理 */ }
