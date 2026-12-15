'use strict';
/**
 * 测试专用 · 确定性 LLM 桩（OpenAI 兼容 /v1/chat/completions，SSE 流式）。
 *
 * 仅供 test/run-tests.js 的 S65 端到端用例使用，**不进生产路径**。
 * external-model-call-service 的 executeHttpAttempt 走 SSE：逐行解析
 *   `data: {"choices":[{"delta":{"content":"..."}}]}` → 拼装 content → 再 JSON.parse。
 * 有图谱节点时系统恒走「图谱模式」，期望 content 是
 *   {target_node, action_type∈[INCREASE,DECREASE,HOLD], target_metric, reasoning_chain(≥10)}。
 *   S65 正例仅回显本次 YAML 中绑定的指标和节点。未知节点、任务外字段均不得入库。
 *
 * 用法：
 *   const { startLlmStub } = require('./llm-stub-server');
 *   const stub = startLlmStub(18900);            // 仅供单节点、单指标合成图谱
 *   ... 把 provider.endpoint_url 指向 http://127.0.0.1:18900/v1/chat/completions ...
 *   await stub.close();
 */
const http = require('http');

/** 桩只提供动作与推理；不得猜测目标、读取本地字典或自行重算任务别名。 */
const STUB_GRAPH_ACTION = {
  action_type: 'INCREASE',
  reasoning_chain: '测试桩确定性推理链：基于当前工况，建议小幅提升目标指标以逼近设定值（占位推理，仅供管线联通测试）。',
};

function startLlmStub(port = 18900, selectTargets = current => current) {
  let requestCount = 0;
  const server = http.createServer((req, res) => {
    req.setEncoding('utf8');
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requestCount++;
      let targets;
      try {
        const { messages, stream } = JSON.parse(body);
        const graph = messages.find(m => m.role === 'system')?.content ?? '';
        const pairs = [...graph.matchAll(/^\s*-\s+field_code:\s*"(F_(?:\d{4}|[A-F0-9]{20}))"\s+node:\s*"(Node_[A-F0-9]{8})"/gm)];
        if (stream === true && pairs.length === 1) {
          targets = selectTargets({ target_metric: pairs[0][1], target_node: pairs[0][2] });
        }
      } catch { /* 请求不符合桩的图谱契约，明确拒绝 */ }
      if (!targets) {
        res.writeHead(422);
        res.end('S65_GRAPH_PAIR_REQUIRED');
        return;
      }
      const contentStr = JSON.stringify({ ...STUB_GRAPH_ACTION, ...targets });
      // 一个 SSE delta 携带完整 content，再补 [DONE]
      const sse =
        'data: ' + JSON.stringify({ choices: [{ delta: { content: contentStr } }] }) + '\n\n' +
        'data: [DONE]\n\n';
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection': 'close',
      });
      res.end(sse);
    });
  });
  server.on('error', (e) => { console.error('[llm-stub] server error:', e.message); });
  server.listen(port, '127.0.0.1');
  return {
    server,
    port,
    get requestCount() { return requestCount; },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

module.exports = { startLlmStub, STUB_GRAPH_ACTION };
