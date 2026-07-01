'use strict';
/**
 * 测试专用 · 确定性 LLM 桩（OpenAI 兼容 /v1/chat/completions，SSE 流式）。
 *
 * 仅供 test/run-tests.js 的 S65 端到端用例使用，**不进生产路径**。
 * external-model-call-service 的 executeHttpAttempt 走 SSE：逐行解析
 *   `data: {"choices":[{"delta":{"content":"..."}}]}` → 拼装 content → 再 JSON.parse。
 * 有图谱节点时系统恒走「图谱模式」，期望 content 是
 *   {target_node, action_type∈[INCREASE,DECREASE,HOLD], target_metric, reasoning_chain(≥10)}。
 *   解密引擎对未知伪名透传 + 宽松兜底，故桩返回固定合法值即可产出一条建议。
 *
 * 用法：
 *   const { startLlmStub } = require('./llm-stub-server');
 *   const stub = startLlmStub(18900);            // 返回 { server, port, close() }
 *   ... 把 provider.endpoint_url 指向 http://127.0.0.1:18900/v1/chat/completions ...
 *   await stub.close();
 */
const http = require('http');

/** 桩恒返回的图谱模式动作 JSON（满足 decryption-engine ActionSchema 严格校验）。 */
const STUB_GRAPH_ACTION = {
  target_node: 'Node_00000001',
  action_type: 'INCREASE',
  target_metric: 'M_0001',
  reasoning_chain: '测试桩确定性推理链：基于当前工况，建议小幅提升目标指标以逼近设定值（占位推理，仅供管线联通测试）。',
};

function startLlmStub(port = 18900) {
  let requestCount = 0;
  const server = http.createServer((req, res) => {
    // 吞掉请求体（不依赖内容，恒定响应）
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requestCount++;
      const contentStr = JSON.stringify(STUB_GRAPH_ACTION);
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
