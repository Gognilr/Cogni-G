// 网关 ECONNRESET 对照探针：与网关同样用 Node https.request，只换 stream / 输出长度。Key 从网关配置读，不打印。
const https = require('https'), fs = require('fs');
const cfg = JSON.parse(fs.readFileSync(process.env.APPDATA + '/cdp-gateway/gateway-config.json', 'utf8')).models[0];
const url = new URL(cfg.baseUrl);
function run(name, { stream, prompt, maxTokens }) {
  return new Promise((resolve) => {
    const t0 = Date.now(); const ev = []; let bytes = 0, status = null, firstByte = null, emptyLines = 0;
    const body = JSON.stringify({ model: cfg.model, messages: [{ role: 'user', content: prompt }], temperature: 0.3, max_tokens: maxTokens, stream });
    const req = https.request({ hostname: url.hostname, port: 443, path: url.pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey, 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      status = res.statusCode; ev.push(`headers@${Date.now() - t0}ms`);
      let tail = '';
      res.on('data', (c) => { if (firstByte === null) firstByte = Date.now() - t0; bytes += c.length; const s = c.toString('utf8'); if (/^\s+$/.test(s)) emptyLines++; tail = (tail + s).slice(-300); });
      res.on('end', () => { let finish = null; try { const j = JSON.parse(tail.length < 300 ? tail : '{}'); } catch {} const m = tail.match(/"finish_reason":\s*"?(\w+)"?/); resolve({ name, ok: true, status, ms: Date.now() - t0, firstByte, bytes, emptyChunks: emptyLines, finish: m && m[1], ev }); });
      res.on('error', (e) => resolve({ name, ok: false, status, ms: Date.now() - t0, firstByte, bytes, err: e.code || e.message, ev }));
    });
    req.on('error', (e) => resolve({ name, ok: false, status, ms: Date.now() - t0, firstByte, bytes, emptyChunks: emptyLines, err: e.code || e.message, ev }));
    req.setTimeout(150000, () => req.destroy(new Error('probe timeout 150s')));
    req.write(body); req.end();
  });
}
(async () => {
  const long = '请写一篇约 1500 字的说明文，介绍一般意义上的换热器日常维护要点，分条列出，不要使用 Markdown。';
  const which = process.argv[2] || 'all';
  const cases = { short: { stream: false, prompt: '只回复两个字：收到', maxTokens: 16 }, longNon: { stream: false, prompt: long, maxTokens: 3000 }, longStream: { stream: true, prompt: long, maxTokens: 3000 } };
  for (const [k, v] of Object.entries(cases)) { if (which !== 'all' && which !== k) continue; const r = await run(k, v); console.log(JSON.stringify(r)); }
})();
