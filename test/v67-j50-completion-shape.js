'use strict';
/*
 * V6.7 J50：应答形态（finish_reason / reasoning_content / usage）必须一路带到归因。
 *
 * 缺陷原状（2026-09-18 装机实测，首客 FCC，任务 AT-20260918-BC9482AD）：
 *   外发调用拿到 HTTP 200、耗时 122.9 秒，落库的响应却是
 *   `{"choices":[{"message":{"role":"assistant","content":""}}]}` —— 空正文。
 *   这不是原始应答，是 SSE 聚合器自己拼的信封，而它**只收 `choices[0].delta.content`**：
 *   `finish_reason`、`usage`、`reasoning_content` 一个都不带出来。
 *   真相是 `deepseek-v4-pro` 是推理型模型（实测每个 delta 同时带 content 与 reasoning_content，
 *   同一道工艺题光思维链就 5746 token），而 provider 预置 `max_tokens=4096`——
 *   预算全被思维链吃光，`finish_reason='length'`、正文 0 字。
 *   产品报的却是「内容未能解析出任何可用的结构化建议……请检查 Prompt 模板格式要求或更换模型」，
 *   并且用**更小的预算**（min(maxTokens,1024)）自动纠正重试两次——每次再烧两分钟、再扣一次钱，
 *   且必然再次耗尽。人被引向了 Prompt 和换模型，真正该动的是那一个数字。
 *
 * 门守的是能力，不写死话术：
 *   ① SSE 聚合**必须**把 finish_reason / reasoning 字符数 / usage 带出来，
 *      且思维链**不得**混进正文（混进去下游会拿它当结构化输出解析）；
 *   ② 聚合出的信封里要能读到 finish_reason —— 落库的 response_payload_preview 就是它，
 *      事后判"为什么没有正文"全靠这个字段；
 *   ③ 同一套形态在非流式 JSON 应答（provider 忽略 stream:true）上也要拿得到；
 *   ④ 「预算耗尽」与「只有思维链」必须归因成两件不同的事，且预算耗尽这条
 *      要指向可操作的那个数字（最大输出 Token），**不能**把 Prompt 格式当首要方向；
 *   ⑤ 预算耗尽时不得再发纠正重试。
 */
const assert = require('assert');
const http = require('http');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
// 传输层经 settings-repository 拉到 main/logger，而它在模块加载时就读 app.isPackaged。
// 本门测的是纯粹的流解析与归因，没有一行需要真 Electron —— 给一个最小桩。
const _origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') {
    return { app: { isPackaged: false, getPath: () => require('os').tmpdir(), getAppPath: () => root } };
  }
  return _origLoad.apply(this, arguments);
};

const DIST = path.resolve(__dirname, '..', 'dist');
const { executeHttpAttempt } = require(path.join(DIST, 'services', 'outbound', 'http-transport'));
const { diagnoseEmptyCompletion, isBudgetExhausted, MIN_REASONING_OUTPUT_BUDGET } =
  require(path.join(DIST, 'services', 'outbound', 'completion-diagnosis'));

let passed = 0;
const ok = (name) => { passed += 1; console.log(`  ✓ ${name}`); };

/**
 * 起一个只回一次应答的本地服务器——比打桩 fetch 更接近真机（真的走 HTTP + 真的流）。
 *
 * ⚠ 所有 server 都登记在 `_servers` 里统一关闭：断言抛出时若还有活着的句柄，
 *   `process.exit` 会撞上 libuv 的 `UV_HANDLE_CLOSING` native assert，
 *   进程以 127（abort）退出而不是我们落的 1 —— 退出码必须是自己写的那个数。
 */
const _servers = [];
function serveOnce(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler);
    _servers.push(server);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}/chat/completions`, close: () => server.close() });
    });
  });
}
function closeAllServers() {
  for (const s of _servers) { try { s.close(); } catch (e) { void e; } }
  _servers.length = 0;
}

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

/** 推理型模型把预算烧在思维链上：正文一个字都没有，finish_reason=length。 */
function budgetExhaustedStream(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  res.write(sse({ choices: [{ delta: { role: 'assistant' } }] }));
  for (let i = 0; i < 3; i += 1) {
    res.write(sse({ choices: [{ delta: { content: '', reasoning_content: '先想一想……' } }] }));
  }
  res.write(sse({ choices: [{ delta: {}, finish_reason: 'length' }] }));
  res.write(sse({
    choices: [{ delta: {} }],
    usage: { completion_tokens: 4096, completion_tokens_details: { reasoning_tokens: 4096 } },
  }));
  res.write('data: [DONE]\n\n');
  res.end();
}

(async () => {
  console.log('V6.7 J50：应答形态必须带到归因');

  // ── ① 流式：形态三件套都要带出来，思维链不得混进正文 ──────────────────────
  {
    const srv = await serveOnce((req, res) => budgetExhaustedStream(res));
    const r = await executeHttpAttempt(srv.url, { 'Content-Type': 'application/json' }, '{}', 30000);
    srv.close();
    assert.strictEqual(r.ok, true, '本地 SSE 应答应当成功读完');
    assert.ok(r.completion, 'executeHttpAttempt 必须回报应答形态（completion）');
    assert.strictEqual(r.completion.finishReason, 'length',
      'finish_reason 必须带出来——否则"为什么没有正文"就此失传');
    assert.ok(r.completion.reasoningChars > 0,
      'reasoning_content 的字符数必须计入形态，否则分不清"只想没说"');
    assert.strictEqual(r.completion.contentChars, 0,
      '思维链不得计入正文——本夹具的模型一个字正文都没产出，contentChars 非 0 说明 reasoning 被算成了正文');
    ok('流式应答带出 finish_reason / reasoning 字符数');

    const envelope = JSON.parse(r.responseText);
    assert.strictEqual(envelope.choices[0].message.content, '',
      '思维链绝不能混进正文——混进去下游会拿它当结构化输出去解析');
    assert.strictEqual(envelope.choices[0].finish_reason, 'length',
      '聚合信封里必须能读到 finish_reason（落库的 preview 就是这个信封）');
    ok('聚合信封保留 finish_reason 且正文未被思维链污染');

    assert.ok(r.completion.usage && r.completion.usage.completion_tokens === 4096,
      'usage 必须带出来——归因要说清预算是怎么用掉的');
    ok('usage 带出来了');
  }

  // ── ② 非流式 JSON 应答（provider 忽略 stream:true）同样要拿到形态 ──────────
  {
    const body = JSON.stringify({
      choices: [{ message: { role: 'assistant', content: '', reasoning_content: '想了很久' }, finish_reason: 'length' }],
      usage: { completion_tokens: 2048, completion_tokens_details: { reasoning_tokens: 2048 } },
    });
    const srv = await serveOnce((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
    });
    const r = await executeHttpAttempt(srv.url, { 'Content-Type': 'application/json' }, '{}', 30000);
    srv.close();
    assert.strictEqual(r.completion.finishReason, 'length',
      '非流式那条路也必须带出 finish_reason——两条路同一种失败不能只有一条看得见');
    assert.ok(r.completion.reasoningChars > 0, '非流式应答的思维链长度也要计入');
    ok('非流式 JSON 应答同样带出形态');
  }

  // ── ③ 归因：两种"正文为空"必须分成两件事 ─────────────────────────────────
  {
    const exhausted = {
      finishReason: 'length', contentChars: 0, reasoningChars: 900,
      usage: { completion_tokens: 4096, completion_tokens_details: { reasoning_tokens: 4096 } },
    };
    const msg = diagnoseEmptyCompletion(exhausted, 4096);
    assert.ok(msg, '预算耗尽必须给出具体归因，不能落回通用话术');
    assert.ok(/最大输出\s*Token/.test(msg),
      '归因要指向可操作的那个数字（最大输出 Token），而不是让人去猜 Prompt');
    assert.ok(new RegExp(String(MIN_REASONING_OUTPUT_BUDGET)).test(msg),
      '要给出一个能照着填的建议值');
    assert.ok(!/检查\s*Prompt\s*模板格式/.test(msg),
      '预算耗尽不是 Prompt 格式问题——把人引过去就是误诊');
    ok('预算耗尽归因指向输出预算而非 Prompt 格式');

    const onlyThinking = {
      finishReason: 'stop', contentChars: 0, reasoningChars: 1200, usage: null,
    };
    const msg2 = diagnoseEmptyCompletion(onlyThinking, 16384);
    assert.ok(msg2, '"只想没说"也要有自己的归因');
    assert.notStrictEqual(msg2, msg, '两种成因不能共用一句话，否则等于没分开');
    assert.ok(!/最大输出\s*Token/.test(msg2),
      '预算没耗尽却让人去调预算，是把人支到错的地方');
    ok('"只产出思维链"与"预算耗尽"归因分开');

    assert.strictEqual(
      diagnoseEmptyCompletion({ finishReason: 'stop', contentChars: 42, reasoningChars: 0, usage: null }, 4096),
      null, '正文非空时不得冒充空正文的归因');
    ok('正文非空时不给空正文归因');
  }

  // ── ④ 预算耗尽时不得再发纠正重试（重试预算只会更小，必然再死） ────────────
  {
    assert.strictEqual(isBudgetExhausted(
      { finishReason: 'length', contentChars: 0, reasoningChars: 10, usage: null }), true,
      '预算耗尽必须能被识别出来，否则纠正重试会照发不误');
    assert.strictEqual(isBudgetExhausted(
      { finishReason: 'length', contentChars: 20, reasoningChars: 0, usage: null }), false,
      '正文已有内容的截断是另一回事（半截 JSON 还能纠正），不能一并掐掉重试');
    ok('预算耗尽可识别，且不误伤"正文被截断"');
  }
  // ── ⑤ 推理型模型的默认预算不得小于建议值，且辅助调用不得把它压小 ──────────
  {
    const { isReasoningModel, PRESET_PROVIDERS } = require(path.join(DIST, 'services', 'model-config-service'));
    assert.strictEqual(isReasoningModel({ model_name: 'deepseek-v4-pro' }), true,
      '实测确认 deepseek-v4-pro 是推理型（每个 delta 都带 reasoning_content），判据必须认得它');
    assert.strictEqual(isReasoningModel({ model_name: 'gpt-4o' }), false,
      '判据不能宽到把非推理模型也算进去，否则所有模型都按最大预算发');

    const reasoningPresets = PRESET_PROVIDERS.filter(p => isReasoningModel(p));
    assert.ok(reasoningPresets.length > 0, '预置里至少要有推理型模型，否则这条判据是空的');
    for (const p of reasoningPresets) {
      assert.ok(p.max_tokens >= MIN_REASONING_OUTPUT_BUDGET,
        `推理型预置 ${p.model_name} 的默认输出预算 ${p.max_tokens} 低于建议值 ${MIN_REASONING_OUTPUT_BUDGET}`
        + '——思维链会把它吃光，正文一个字都轮不上');
    }
    ok('推理型模型的默认输出预算不低于建议值');

    // 辅助调用（Stage1 诊断、工具轮）从前无条件压到 2048 / 1024，对推理模型必死。
    const src = require('fs').readFileSync(
      path.join(root, 'src', 'services', 'external-model-call-service.ts'), 'utf8');
    const squeezes = (src.match(/Math\.min\(args\.apiMaxTokens/g) || []).length;
    const guarded = (src.match(/isReasoningModel\(\{ model_name: args\.apiModelName \}\)/g) || []).length;
    assert.ok(squeezes > 0, '这条判据依赖"存在压小预算的调用"；一处都没有说明锚点失效了');
    assert.ok(guarded >= squeezes,
      `有 ${squeezes} 处把输出预算压小，但只有 ${guarded} 处先问过是不是推理型`
      + '——压小对推理模型等于必然耗尽');
    ok('压小输出预算的每一处都先问过是不是推理型');
  }



  console.log(`\nV6.7 J50 通过 ${passed}/${passed}`);
})().then(() => {
  closeAllServers();
}).catch(e => {
  console.error('J50 门失败：', (e && e.stack) || e);
  closeAllServers();
  // 不用 process.exit：server.close() 是异步的，强退会撞上 libuv 的
  // UV_HANDLE_CLOSING native assert，退出码被改写成 127（abort）。
  // 设 exitCode 让事件循环自己收尾，落下的才是这里写的那个数。
  process.exitCode = 1;
});
