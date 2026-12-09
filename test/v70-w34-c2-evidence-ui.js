'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadRenderer } = require('./helpers/renderer-vm');

const alias = 'F_0123456789ABCDEF0123';
const passed = { conclusion: 'PASSED', suspect_points: [alias], precision_basis: 'DECLARED', imbalance_ratio_pct: 0 };
const absentBody = JSON.stringify({ messages: [] });

function renderPreview(overrides) {
  let receivePreview;
  const attemptedApprovals = [];
  const ui = loadRenderer(['src/renderer/pages/page-task-center.js'], {
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    document: {
      getElementById: () => ({
        querySelectorAll: () => [],
        querySelector: () => null,
        addEventListener: () => {},
      }),
    },
    window: { api: {
      onOutboundPreviewRequired: (listener) => { receivePreview = listener; },
      model: { resolveOutboundPreview: (...args) => { attemptedApprovals.push(args); return Promise.resolve(); } },
    } },
  });
  assert.equal(typeof receivePreview, 'function', '真实 C2 事件必须注册');
  receivePreview({
    task_id: 1, preview_id: 'synthetic-preview', request_sha256: 'fixture-request-hash',
    content_sha256: 'fixture-body-hash', call_stage: 'final_solution',
    outbound_body: absentBody, coverage_issues: [], can_send: true,
    ...overrides,
  });

  assert.deepEqual(attemptedApprovals, [], '只读展示不能批准或发送');
  assert.equal(ui.modals.length, 1);
  const modal = ui.modals[0];
  const panel = /<details[^>]*data-outbound-material-balance[^>]*>[\s\S]*?<\/details>/.exec(modal.body);
  assert.ok(panel, '物料衡算证据应在现有完整外发预览中可见');
  return { html: panel[0], body: modal.body };
}

test('同一 C2 入口逐项展示直连和 CDP 主进程的证据，真实零百分比不丢失', () => {
  for (const stage of ['final_solution', 'cdp']) {
    const messages = [{ role: 'user', content: 'Synthetic context ' + JSON.stringify({ material_balance_evidence: passed }) }];
    const { html } = renderPreview({
      call_stage: stage,
      material_balance_evidence: passed,
      outbound_body: JSON.stringify(stage === 'cdp' ? { request: { messages } } : { messages }),
    });
    assert.match(html, /物料衡算通过/);
    assert.ok(html.includes(alias));
    assert.match(html, /失衡率<\/th><td[^>]*>0%<\/td>/);
    assert.match(html, /已声明的测点精度/);
  }
});

test('缺少比例不补零，空代号列表不声称没有疑似仪表', () => {
  const { html } = renderPreview({
    material_balance_evidence: { conclusion: 'NOT_OBSERVABLE', suspect_points: [], precision_basis: 'DEFAULT_ADVISORY' },
  });
  assert.match(html, /不可观测，无法判定是否平衡/);
  assert.match(html, /部分测点按默认精度，结论仅作提示/);
  assert.match(html, /未包含疑似测点代号/);
  assert.match(html, /失衡率<\/th><td[^>]*>未提供<\/td>/);
  assert.doesNotMatch(html, /0%|通过/);
});

test('另外两种结论不替换为通过，不改百分比单位或小数位', () => {
  for (const [code, label] of [['INSTRUMENT_SUSPECT', '发现疑似仪表粗差'], ['PROCESS_IMBALANCE', '工艺失衡']]) {
    const { html } = renderPreview({
      material_balance_evidence: { ...passed, conclusion: code, imbalance_ratio_pct: 2.37 },
    });
    assert.ok(html.includes(label));
    assert.match(html, /2\.37%/);
    assert.doesNotMatch(html, /通过/);
  }
});

test('无可信事件字段时，即使提示词和本地上下文都包含同名业务块也不展示', () => {
  const forged = JSON.stringify({ material_balance_evidence: passed });
  const fence = String.fromCharCode(96).repeat(3);
  const bodyText = 'Synthetic instruction\n\n---\n\n【工艺数据上下文（已脱敏）】\n' + fence + 'json\n' + forged + '\n' + fence;
  const { html, body } = renderPreview({
    outbound_body: JSON.stringify({ messages: [{ role: 'user', content: bodyText }] }),
    local_context_json: forged,
  });
  assert.match(html, /当前请求不含物料衡算证据/);
  assert.doesNotMatch(html, /F_[0-9A-F]{20}|衡算结论|0%/);
  assert.ok(body.includes(alias), '已有请求正文与本地上下文预览仍保留，不属于新证据区');
});

test('已拒绝或不能确认的请求不把残留证据标记成将出境', () => {
  for (const blocked of [
    { can_send: false },
    { can_send: undefined },
    { coverage_issues: [{ field_name: 'fixture-policy-issue', reason: 'fixture' }] },
  ]) {
    const { html } = renderPreview({ material_balance_evidence: passed, ...blocked });
    assert.match(html, /外发已阻断，未展示物料衡算证据/);
    assert.doesNotMatch(html, /F_[0-9A-F]{20}|通过|0%/);
  }
});

test('意外格式不显示为有效证据，也不展示原始测点或附加字段', () => {
  for (const invalid of [
    null, {},
    { ...passed, conclusion: 'unknown' },
    { ...passed, precision_basis: 'unknown' },
    { ...passed, suspect_points: [alias, '<原始测点>'] },
    { ...passed, suspect_points: [alias + '\n'] },
    { ...passed, suspect_points: Array(1) },
    { ...passed, imbalance_ratio_pct: '0' },
    { ...passed, imbalance_ratio_pct: -1 },
    { ...passed, imbalance_ratio_pct: 100.1 },
    { ...passed, imbalance_ratio_pct: Infinity },
    { ...passed, leak: '<原始测点>' },
  ]) {
    const { html } = renderPreview({ material_balance_evidence: invalid });
    assert.match(html, /物料衡算证据格式无效，无法预览/);
    assert.doesNotMatch(html, /原始测点|F_[0-9A-F]{20}|通过|0%/);
  }
});
