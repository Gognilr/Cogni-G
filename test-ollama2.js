
const http = require('http');

const TARGET = '172.16.11.11';
const PORT = 11434;

function httpRequest(method, path, body) {
  return new Promise((resolve) => {
    const postData = body ? JSON.stringify(body) : null;
    const options = {
      hostname: TARGET,
      port: PORT,
      path: path,
      method: method,
      headers: {
        'Content-Type': 'application/json',
      },
      timeout: 5000,
    };
    if (postData) {
      options.headers['Content-Length'] = Buffer.byteLength(postData);
    }
    const start = Date.now();
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        resolve({
          ok: true,
          status: res.statusCode,
          headers: res.headers,
          data: data.slice(0, 500),
          latency: Date.now() - start,
        });
      });
    });
    req.on('error', (err) => {
      resolve({ ok: false, error: err.message, code: err.code, latency: Date.now() - start });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'TIMEOUT', latency: 5000 }); });
    if (postData) req.write(postData);
    req.end();
  });
}

async function run() {
  const tests = [
    { method: 'GET',  path: '/', desc: 'Ollama 根路径 (GET)' },
    { method: 'POST', path: '/', desc: 'Ollama 根路径 (POST)' },
    { method: 'GET',  path: '/api/tags', desc: 'Ollama 列出已加载模型 (GET)' },
    { method: 'GET',  path: '/v1/models', desc: 'OpenAI 风格列出模型 (GET)' },
    { method: 'POST', path: '/api/generate', desc: 'Ollama 原生 generate (POST)', body: { model: 'deepseek-r1:14b', prompt: 'hi', stream: false } },
    { method: 'POST', path: '/api/chat', desc: 'Ollama 原生 chat (POST)', body: { model: 'deepseek-r1:14b', messages: [{ role: 'user', content: 'hi' }], stream: false } },
    { method: 'POST', path: '/v1/chat/completions', desc: 'OpenAI 风格 chat (POST)', body: { model: 'deepseek-r1:14b', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10, stream: false } },
  ];

  for (const t of tests) {
    const r = await httpRequest(t.method, t.path, t.body);
    console.log('─'.repeat(70));
    console.log(`测试: ${t.desc}`);
    console.log(`  请求: ${t.method} http://${TARGET}:${PORT}${t.path}`);
    if (!r.ok) {
      console.log(`  ✗ 失败: ${r.error}` + (r.code ? ` (${r.code})` : '') + `  耗时 ${r.latency}ms`);
    } else {
      console.log(`  ✓ 状态: ${r.status}  耗时 ${r.latency}ms`);
      if (r.data) console.log(`  响应: ${r.data}`);
    }
  }
}

run();
