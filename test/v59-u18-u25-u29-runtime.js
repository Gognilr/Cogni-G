'use strict';

// V5.9 U18/U25/U26/U27/U28/U29 targeted regression.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

function abortError() {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

function responseWithReader(signal, read) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: { getReader: () => ({ read: () => read(signal), cancel: async () => undefined }) },
  };
}

app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v59-sandbox-'));
  const originalFetch = global.fetch;
  let database;
  try {
    app.setPath('userData', tempDir);
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(tempDir, 'chemical-decision.db'));
    const db = database.getDatabase();
    db.prepare(`INSERT INTO analysis_tasks
      (task_code, task_name, task_type, creator_name, target_summary)
      VALUES ('V59-SANDBOX', 'sandbox clone fixture', 'process_optimization', 'test', 'fixture')`).run();
    database.getArchiveDatabase();

    // U25: online SQLite snapshots preserve current WAL-visible rows.
    const sandboxMode = require(path.join(root, 'dist', 'main', 'sandbox-mode'));
    await sandboxMode.cloneProductionToSandbox();
    const Database = require('better-sqlite3');
    const cloned = new Database(path.join(tempDir, 'sandbox', 'chemical-decision.db'), { readonly: true });
    assert.strictEqual(cloned.pragma('quick_check', { simple: true }), 'ok');
    assert.strictEqual(cloned.prepare("SELECT COUNT(*) AS n FROM analysis_tasks WHERE task_code='V59-SANDBOX'").get().n, 1);
    cloned.close();

    // A failed critical ML copy must preserve the previous verified sandbox and never write the active flag.
    fs.mkdirSync(path.join(tempDir, 'ml'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'ml', 'fixture.txt'), 'x');
    fs.writeFileSync(path.join(tempDir, 'sandbox', 'preserve.marker'), 'old-sandbox');
    const originalCpSync = fs.cpSync;
    fs.cpSync = () => { throw new Error('simulated disk failure'); };
    await assert.rejects(() => sandboxMode.cloneProductionToSandbox(), /生产数据克隆失败/);
    fs.cpSync = originalCpSync;
    assert.strictEqual(fs.readFileSync(path.join(tempDir, 'sandbox', 'preserve.marker'), 'utf8'), 'old-sandbox');
    assert.strictEqual(fs.existsSync(path.join(tempDir, '.sandbox-active')), false);

    // U29: theme lives outside sandbox business data and corrupted content fails safely.
    sandboxMode.setSharedUiPreference('theme', 'light');
    assert.strictEqual(sandboxMode.getSharedUiPreference('theme'), 'light');
    fs.writeFileSync(path.join(tempDir, 'shared-ui-preferences.json'), '{broken');
    assert.strictEqual(sandboxMode.getSharedUiPreference('theme'), null);

    const transport = require(path.join(root, 'dist', 'services', 'outbound', 'http-transport'));
    // U18: distinguish timeout stages without waiting for production timeout floors.
    global.fetch = (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(abortError()), { once: true });
    });
    let result = await transport.executeHttpAttempt('http://fixture', {}, '{}', 30000,
      { firstByteMs: 10, chunkGapMs: 100, overallMs: 100 });
    assert.strictEqual(result.isTimeout, true);
    assert.strictEqual(result.diag.timeoutStage, 'first_byte');

    let firstChunk = true;
    global.fetch = async (_url, opts) => responseWithReader(opts.signal, signal => {
      if (firstChunk) {
        firstChunk = false;
        return Promise.resolve({ done: false, value: Buffer.from('data: {"choices":[{"delta":{"content":"x"}}]}\n') });
      }
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(abortError()), { once: true }));
    });
    result = await transport.executeHttpAttempt('http://fixture', {}, '{}', 30000,
      { firstByteMs: 100, chunkGapMs: 10, overallMs: 100 });
    assert.strictEqual(result.diag.timeoutStage, 'chunk_gap');
    assert.strictEqual(result.diag.chunkCount, 1);

    global.fetch = async (_url, opts) => responseWithReader(opts.signal, signal => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ done: false, value: Buffer.from('data: keepalive\n') }), 4);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(abortError()); }, { once: true });
    }));
    result = await transport.executeHttpAttempt('http://fixture', {}, '{}', 30000,
      { firstByteMs: 100, chunkGapMs: 100, overallMs: 25 });
    assert.strictEqual(result.diag.timeoutStage, 'overall');
    assert(result.diag.chunkCount > 1);

    const modelConfig = require(path.join(root, 'dist', 'services', 'model-config-service'));
    assert.strictEqual(modelConfig.normalizeProviderEndpoint({ provider_type: 'local', endpoint_url: 'http://localhost:11434' }), 'http://localhost:11434/v1/chat/completions');
    assert.strictEqual(modelConfig.recommendedProviderTimeoutMs({ provider_type: 'cloud', vendor: 'deepseek', model_name: 'deepseek-reasoner' }), 300000);

    // U18: formal Anthropic calls use native auth/body, while OpenAI/Ollama retain their wire shape.
    const protocol = require(path.join(root, 'dist', 'services', 'outbound', 'provider-protocol'));
    const anthropicConfig = {
      endpoint_url: 'https://api.anthropic.com/v1/messages',
      api_key: 'anthropic-key',
      model_type: 'anthropic:claude-sonnet-4',
    };
    const anthropicHeaders = protocol.buildProviderHeaders(anthropicConfig);
    assert.strictEqual(anthropicHeaders['x-api-key'], 'anthropic-key');
    assert.strictEqual(anthropicHeaders['anthropic-version'], '2023-06-01');
    assert.strictEqual(anthropicHeaders.Authorization, undefined);
    const anthropicBody = JSON.parse(protocol.buildProviderRequestBody(anthropicConfig, {
      model: 'claude-sonnet-4',
      messages: [
        { role: 'system', content: 'system-a' },
        { role: 'system', content: 'system-b' },
        { role: 'user', content: 'question' },
        { role: 'assistant', content: 'draft' },
        { role: 'user', content: 'correct it' },
      ],
      maxTokens: 512,
      temperature: 0.2,
      stream: true,
    }));
    assert.strictEqual(anthropicBody.system, 'system-a\n\nsystem-b');
    assert.deepStrictEqual(anthropicBody.messages.map(message => message.role), ['user', 'assistant', 'user']);
    assert(!anthropicBody.messages.some(message => message.role === 'system'));

    const openAiConfig = {
      endpoint_url: 'http://localhost:11434/v1/chat/completions',
      api_key: 'openai-key',
      model_type: 'ollama:qwen2.5:7b',
    };
    assert.deepStrictEqual(protocol.buildProviderHeaders(openAiConfig), {
      'Content-Type': 'application/json', Authorization: 'Bearer openai-key',
    });
    const openAiMessages = [{ role: 'system', content: 'system' }, { role: 'user', content: 'question' }];
    assert.deepStrictEqual(JSON.parse(protocol.buildProviderRequestBody(openAiConfig, {
      model: 'qwen2.5:7b', messages: openAiMessages, maxTokens: 256, temperature: 0.7, stream: true,
    })), {
      model: 'qwen2.5:7b', messages: openAiMessages, max_tokens: 256, temperature: 0.7, stream: true,
    });

    const anthropicSseChunks = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"m1"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello "}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"world"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}',
    ];
    let anthropicChunkIndex = 0;
    global.fetch = async (_url, opts) => ({
      ...responseWithReader(opts.signal, () => Promise.resolve(
        anthropicChunkIndex < anthropicSseChunks.length
          ? { done: false, value: Buffer.from(anthropicSseChunks[anthropicChunkIndex++]) }
          : { done: true, value: undefined }
      )),
      headers: { get: name => String(name).toLowerCase() === 'content-type' ? 'text/event-stream' : null },
    });
    result = await transport.executeHttpAttempt('https://api.anthropic.com/v1/messages', anthropicHeaders, '{}', 30000,
      { firstByteMs: 100, chunkGapMs: 100, overallMs: 500 });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(JSON.parse(result.responseText).choices[0].message.content, 'hello world');
    assert.strictEqual(result.diag.chunkCount, 4);

    let errorChunkSent = false;
    global.fetch = async (_url, opts) => ({
      ...responseWithReader(opts.signal, () => Promise.resolve(errorChunkSent
        ? { done: true, value: undefined }
        : (errorChunkSent = true, { done: false, value: Buffer.from('event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"busy"}}\n\n') })
      )),
      headers: { get: name => String(name).toLowerCase() === 'content-type' ? 'text/event-stream' : null },
    });
    result = await transport.executeHttpAttempt('https://api.anthropic.com/v1/messages', anthropicHeaders, '{}', 30000,
      { firstByteMs: 100, chunkGapMs: 100, overallMs: 500 });
    assert.strictEqual(result.ok, false);
    assert.match(result.thrownError.message, /Anthropic stream error: busy/);

    // U26/U27：真实故障注入。沙箱状态未知、状态读取失败、last-page 读取失败均须 fail-closed。
    const safeRestore = require(path.join(root, 'src', 'renderer', 'pages', 'safe-page-restore.js'));
    const safeOptions = {
      fallback: 'page-task-center',
      getSandboxStatus: async () => ({ ok: true, data: { active: false } }),
      restoreLastPage: async () => 'page-dashboard',
      isSafe: page => !['page-settings', 'page-license-center', 'page-training-center'].includes(page),
    };
    assert.strictEqual(await safeRestore.resolve(safeOptions), 'page-dashboard');
    assert.strictEqual(await safeRestore.resolve({ ...safeOptions, getSandboxStatus: async () => { throw new Error('ipc down'); } }), 'page-task-center');
    assert.strictEqual(await safeRestore.resolve({ ...safeOptions, getSandboxStatus: async () => ({ ok: false }) }), 'page-task-center');
    assert.strictEqual(await safeRestore.resolve({ ...safeOptions, getSandboxStatus: async () => ({ ok: true, data: { active: true } }) }), 'page-task-center');
    assert.strictEqual(await safeRestore.resolve({ ...safeOptions, restoreLastPage: async () => { throw new Error('storage down'); } }), 'page-task-center');
    assert.strictEqual(await safeRestore.resolve({ ...safeOptions, restoreLastPage: async () => 'page-settings' }), 'page-task-center');

    // U28 static regression: operator+sandbox can see training, while normal direct access is guarded.
    const appSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
    assert(!/currentPage\s*=\s*lastPage/.test(appSrc));
    assert(appSrc.includes("'page-recycle-bin', 'page-training-center'"));
    assert(appSrc.includes("pageId === 'page-training-center' && !window._sandboxActive"));
    assert(/page\s*!==\s*'page-training-center'\s*\|\|\s*!!window\._sandboxActive/.test(appSrc));

    console.log('V5.9 U18/U25/U26/U27/U28/U29 runtime regression passed');
  } finally {
    global.fetch = originalFetch;
    try { if (database) database.closeDatabase(); } catch (_) {}
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
