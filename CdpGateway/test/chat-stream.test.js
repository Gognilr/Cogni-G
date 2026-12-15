// V6.9 G12：网关流式调用与汇总。全部打本机 http 桩，不连外网。
// 头一条「长回答」桩复刻 N1 第二轮 G1 实测：非流式请求只拿到 200 响应头、正文 0 字节就被重置；
// 流式请求字节持续到达、跑得比空闲超时长也能完成。回退成非流式实现，这一条必须转红。
const assert = require('assert');
const http = require('http');
const {
  ChatStreamAggregator, buildChatRequestBody, requestChatCompletionStream,
} = require('../dist/main/chat-stream.js');

const results = [];
async function check(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log('  ✓ ' + name); }
  catch (e) { results.push({ name, ok: false }); console.log('  ✗ ' + name + '\n    ' + (e && e.stack || e)); }
}

const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const delta = (content, extra) => sse({ choices: [Object.assign({ index: 0, delta: { content } }, extra || {})] });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/** 起一个本机桩：handler(req, res, bodyJson)。返回 { port, close }。 */
function stub(handler) {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', c => { raw += c; });
      req.on('end', () => {
        let json = null; try { json = JSON.parse(raw); } catch { /* 非 JSON 请求体 */ }
        Promise.resolve(handler(req, res, json)).catch(() => { try { res.destroy(); } catch { /* 已关 */ } });
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      close: () => new Promise(r => { server.closeAllConnections && server.closeAllConnections(); server.close(() => r()); }),
    }));
  });
}

function call(port, extra) {
  const body = buildChatRequestBody([{ role: 'user', content: '测试' }], { model: 'm', maxTokens: 4096, temperature: 0.7 });
  return requestChatCompletionStream(Object.assign({
    request: http.request,
    requestOptions: { hostname: '127.0.0.1', port, path: '/v1/chat/completions', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
    body,
    idleTimeoutMs: 400,
  }, extra || {}));
}

(async () => {
  console.log('[G12] 网关流式调用与汇总');

  await check('请求体：stream=true，max_tokens / temperature 原样带上', async () => {
    const body = JSON.parse(buildChatRequestBody([{ role: 'user', content: 'x' }], { model: 'deepseek-chat', maxTokens: 16384, temperature: 0.7 }));
    assert.strictEqual(body.stream, true);
    assert.strictEqual(body.max_tokens, 16384);
    assert.strictEqual(body.temperature, 0.7);
    assert.strictEqual(body.model, 'deepseek-chat');
  });

  // G1 复刻：生成总时长 (≈1.2 s) 远超空闲超时 (400 ms)，但每 100 ms 就有字节到达
  await check('G1 复刻：长回答走流式完成；同一桩对非流式请求只给 200 头随即重置', async () => {
    const s = await stub(async (req, res, json) => {
      if (!json || json.stream !== true) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.flushHeaders();
        await sleep(300);
        res.socket.destroy();                    // 正文 0 字节，连接重置——与实测同形
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (let i = 0; i < 12; i++) { res.write(delta('段' + i + '；')); await sleep(100); }
      res.write(delta('', { finish_reason: 'stop' }));
      res.end('data: [DONE]\n\n');
    });
    try {
      const out = await call(s.port);
      assert.strictEqual(out.finishReason, 'stop');
      assert.ok(out.text.startsWith('段0；') && out.text.endsWith('段11；'), out.text);
    } finally { await s.close(); }
  });

  await check('分块边界：SSE 行与多字节汉字被切在两个 TCP 分块之间仍能拼对', async () => {
    const s = await stub(async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const all = Buffer.from(delta('催化裂化汽油') + delta('，收率', { finish_reason: 'stop' }) + 'data: [DONE]\n\n', 'utf8');
      // 每 5 字节一块：必然切开 "data:" 前缀、JSON 和三字节的汉字
      for (let i = 0; i < all.length; i += 5) { res.write(all.subarray(i, i + 5)); await sleep(2); }
      res.end();
    });
    try {
      const out = await call(s.port);
      assert.strictEqual(out.text, '催化裂化汽油，收率');
    } finally { await s.close(); }
  });

  await check('保活注释与空行被忽略，reasoning_content 不进正文', async () => {
    const s = await stub(async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': keep-alive\n\n');
      res.write(sse({ choices: [{ index: 0, delta: { reasoning_content: '先想一想……' } }] }));
      res.write('\n\n: keep-alive\n\n');
      res.write(delta('{"ok":true}'));
      res.write(delta('', { finish_reason: 'stop' }));
      res.end('data: [DONE]\n\n');
    });
    try {
      const out = await call(s.port);
      assert.strictEqual(out.text, '{"ok":true}');
    } finally { await s.close(); }
  });

  await check('finish_reason=length 与 usage 原样带回（截断证据不在传输层丢失）', async () => {
    const s = await stub(async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(delta('{"recommendations":[{"a":1}'));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }], usage: { prompt_tokens: 10, completion_tokens: 4096, completion_tokens_details: { reasoning_tokens: 4000 } } }));
      res.end('data: [DONE]\n\n');
    });
    try {
      const out = await call(s.port);
      assert.strictEqual(out.finishReason, 'length');
      assert.strictEqual(out.usage.completion_tokens, 4096);
      assert.strictEqual(out.usage.completion_tokens_details.reasoning_tokens, 4000);
    } finally { await s.close(); }
  });

  await check('服务端无视 stream 回整段 JSON：按非流式解析，不失败', async () => {
    const s = await stub(async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '整段回答' }, finish_reason: 'stop' }], usage: { total_tokens: 7 } }));
    });
    try {
      const out = await call(s.port);
      assert.strictEqual(out.text, '整段回答');
      assert.strictEqual(out.finishReason, 'stop');
      assert.strictEqual(out.usage.total_tokens, 7);
    } finally { await s.close(); }
  });

  await check('Q-217 多行 JSON 和尾部 CRLF 在明确及缺失响应类型时都完整解析', async () => {
    const response = { choices: [{ message: { content: '合成完整正文' }, finish_reason: 'length' }], usage: { total_tokens: 9 } };
    for (const [body, contentType] of [[JSON.stringify(response, null, 2), 'application/json; charset=utf-8'],
      [JSON.stringify(response) + '\r\n', 'application/vnd.provider+json'], [JSON.stringify(response, null, 2) + '\n', undefined]]) {
      const s = await stub(async (_req, res) => {
        res.writeHead(200, contentType ? { 'Content-Type': contentType } : {});
        const bytes = Buffer.from(body);
        res.write(bytes.subarray(0, 3));
        res.end(bytes.subarray(3));
      });
      try {
        assert.deepStrictEqual(await call(s.port), { text: '合成完整正文', finishReason: 'length', usage: { total_tokens: 9 } });
      } finally { await s.close(); }
    }
  });

  await check('流在半路断开（无 [DONE]、无 finish_reason）：报中断，不把半截正文当结果', async () => {
    const s = await stub(async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(delta('半截'));
      await sleep(50);
      res.socket.destroy();
    });
    try {
      await assert.rejects(() => call(s.port), /中断|ECONNRESET|socket hang up/);
    } finally { await s.close(); }
  });

  await check('流正常关闭但缺结束标记：同样报中断', async () => {
    const s = await stub(async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(delta('只有一段'));
    });
    try {
      await assert.rejects(() => call(s.port), /在结束前中断（已收到 4 字）/);
    } finally { await s.close(); }
  });

  await check('只发响应头不发字节：按空闲超时中止并说明原因（不挂死）', async () => {
    const s = await stub(async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.flushHeaders();
      await sleep(2000);
      try { res.end(); } catch { /* 客户端已断 */ }
    });
    const t0 = Date.now();
    try {
      await assert.rejects(() => call(s.port), /连续 0 秒没有任何输出|没有任何输出/);
      assert.ok(Date.now() - t0 < 1500, '应在空闲超时附近中止，实际 ' + (Date.now() - t0) + 'ms');
    } finally { await s.close(); }
  });

  await check('流内错误事件：带出服务端的错误说明', async () => {
    const s = await stub(async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(sse({ error: { message: 'Insufficient Balance', type: 'billing' } }));
    });
    try {
      await assert.rejects(() => call(s.port), /模型返回错误：Insufficient Balance/);
    } finally { await s.close(); }
  });

  await check('非 2xx：报 HTTP 状态码与服务端错误说明，并记下状态码', async () => {
    let seen = null;
    const s = await stub(async (req, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Authentication Fails (no such user)' } }));
    });
    try {
      await assert.rejects(() => call(s.port, { onStatus: (st) => { seen = st; } }), /HTTP 401：Authentication Fails/);
      assert.strictEqual(seen, 401);
    } finally { await s.close(); }
  });

  await check('外部中止：立即以「请求已中止」结束', async () => {
    const s = await stub(async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (let i = 0; i < 20; i++) { res.write(delta('x')); await sleep(50); }
      res.end('data: [DONE]\n\n');
    });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 150);
    try {
      await assert.rejects(() => call(s.port, { signal: ac.signal }), /请求已中止/);
    } finally { await s.close(); }
  });

  await check('聚合器单元：数据行无换行结尾时 finish() 仍处理最后一行', async () => {
    const agg = new ChatStreamAggregator();
    agg.push('data: ' + JSON.stringify({ choices: [{ delta: { content: '末行' }, finish_reason: 'stop' }] }));
    const out = agg.finish();
    assert.strictEqual(out.text, '末行');
    assert.strictEqual(out.finishReason, 'stop');
  });

  const failed = results.filter(r => !r.ok).length;
  console.log(`[G12] ${results.length - failed}/${results.length} 通过`);
  process.exitCode = failed ? 1 : 0;
})();
