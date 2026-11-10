// 在 Electron 里用网关同一 userData 解出 Key（不打印），再跑 ds-probe 的三组对照
const { app, safeStorage } = require('electron');
const path = require('path'), fs = require('fs'), https = require('https');
app.setPath('userData', path.join(process.env.APPDATA, 'cdp-gateway'));
app.whenReady().then(async () => {
  const OUT = process.argv[process.argv.length - 1]; const out = { push(x) { fs.appendFileSync(OUT, JSON.stringify(Object.assign({ at: new Date().toISOString() }, x)) + String.fromCharCode(10)); } };
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'gateway-config.json'), 'utf8')).models[0];
    const ENC = 'enc:'; const stored = String(cfg.apiKey);
    let key = stored;
    const prefix = stored.slice(0, stored.indexOf(':') + 1);
    key = safeStorage.decryptString(Buffer.from(stored.slice(prefix.length), 'base64'));
    out.push({ keyShape: { len: key.length, sk: key.startsWith('sk-') } });
    const url = new URL(cfg.baseUrl);
    const run = (name, { stream, prompt, maxTokens }) => new Promise((resolve) => {
      const t0 = Date.now(); let bytes = 0, status = null, firstByte = null, chunks = 0, ws = 0, tail = '';
      const body = JSON.stringify({ model: cfg.model, messages: [{ role: 'user', content: prompt }], temperature: 0.3, max_tokens: maxTokens, stream });
      const req = https.request({ hostname: url.hostname, port: 443, path: url.pathname, method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, 'Content-Length': Buffer.byteLength(body) } }, (res) => {
        status = res.statusCode;
        res.on('data', (c) => { if (firstByte === null) firstByte = Date.now() - t0; chunks++; bytes += c.length; const s = c.toString('utf8'); if (/^\s+$/.test(s)) ws++; tail = (tail + s).slice(-400); });
        res.on('end', () => { const m = tail.match(/"finish_reason":\s*"?(\w+)"?/); resolve({ name, ok: true, status, ms: Date.now() - t0, firstByte, chunks, whitespaceChunks: ws, bytes, finish: m && m[1] }); });
        res.on('error', (e) => resolve({ name, ok: false, phase: 'body', status, ms: Date.now() - t0, firstByte, chunks, whitespaceChunks: ws, bytes, err: e.code || e.message }));
      });
      req.on('error', (e) => resolve({ name, ok: false, phase: 'req', status, ms: Date.now() - t0, firstByte, chunks, whitespaceChunks: ws, bytes, err: e.code || e.message }));
      req.setTimeout(150000, () => req.destroy(new Error('probe timeout 150s')));
      req.write(body); req.end();
    });
    const long = '请写一篇约 1500 字的说明文，介绍一般意义上的换热器日常维护要点，分条列出，不要使用 Markdown。';
    const veryLong = '请写一篇约 5000 字的说明文，介绍一般意义上的换热器日常维护要点，分十个大节、每节多条，不要使用 Markdown。';
    const filler = ('以下是一段无关的背景资料，用于测试较大的输入长度。' + '换热器、泵、阀门、仪表的通用维护常识。'.repeat(40) + String.fromCharCode(10)).repeat(60);
    out.push({ fillerChars: filler.length });
    out.push(await run('verylong_nonstream', { stream: false, prompt: veryLong, maxTokens: 8000 }));
    out.push(await run('biginput_long_nonstream', { stream: false, prompt: filler + String.fromCharCode(10,10) + '' + veryLong, maxTokens: 8000 }));
    out.push(await run('biginput_long_stream', { stream: true, prompt: filler + String.fromCharCode(10,10) + '' + veryLong, maxTokens: 8000 }));
  } catch (e) { out.push({ fatal: e.message }); }
  out.push({ done: true });
  app.quit();
});
