/**
 * 外发响应形态诊断：坐实"HTTP 200 但 content 为空"到底是什么。
 *
 * 背景：AT-20260918-BC9482AD 第二次外发拿到 http_status=200、duration 122.9s，
 * 但落库的响应是 {"choices":[{"message":{"role":"assistant","content":""}}]} ——
 * 这不是原始响应，是 `http-transport.ts` 把 SSE 聚合后自己拼的信封，
 * 而它**只收 `choices[0].delta.content`**，既不看 `reasoning_content` 也不看 `finish_reason`。
 *
 * 本脚本在主进程内用产品自己的 provider 配置（API Key 由 safeStorage 解密，
 * **不出主进程、不落盘、不打印**）发一次**不含任何业务数据**的中性小请求，
 * 逐个 SSE 事件统计字段形态，回答三个问题：
 *   ① delta 里到底有哪些键？有没有 `reasoning_content`？
 *   ② finish_reason 是什么（stop / length / …）？
 *   ③ usage 里推理 token 吃掉了多少？
 * 输出只有键名、长度、计数与 finish_reason/usage，正文最多带 80 字符（探针自己的回答）。
 */
const fs = require('fs');
const path = require('path');
const lib = require(path.resolve(__dirname, '..', '真机取证引导库'));

const OUT = path.resolve(__dirname, '..', '运行产物', 'm7-outbound-response-shape.json');
const rec = { startedAt: new Date().toISOString(), pageErrors: [], steps: [] };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));
const step = (name, data) => { rec.steps.push({ name, at: new Date().toISOString(), ...data }); save(); };

const probe = (app, maxTokens, prompt) => app.evaluate(async (_electron, args) => {
  const req = process.mainModule.require.bind(process.mainModule);
  const ap = req('electron').app.getAppPath();
  const p = req('path');
  const { modelConfigService } = req(p.join(ap, 'dist', 'services', 'model-config-service'));
  const cfg = modelConfigService.getDefaultProvider();
  if (!cfg) return { error: '没有默认 provider' };

  const body = JSON.stringify({
    model: cfg.model_name,
    messages: [{ role: 'user', content: args.prompt }],
    max_tokens: args.maxTokens,
    temperature: 0.1,
    stream: true,
  });
  const t0 = Date.now();
  let res;
  try {
    res = await fetch(cfg.endpoint_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.api_key },
      body,
    });
  } catch (e) { return { error: 'fetch 失败：' + String(e && e.message || e) }; }

  const stat = {
    model: cfg.model_name, endpoint: cfg.endpoint_url, maxTokens: args.maxTokens,
    httpStatus: res.status, contentType: res.headers.get('content-type'),
    事件数: 0, delta键: {}, 顶层键: {}, content长度: 0, reasoning长度: 0,
    finish_reason: null, usage: null, content前80: '',
  };
  if (!res.ok) {
    stat.错误体前300 = (await res.text()).slice(0, 300);
    stat.耗时ms = Date.now() - t0;
    return stat;
  }

  const dec = new TextDecoder();
  const reader = res.body.getReader();
  let buf = '';
  let contentBuf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let obj;
      try { obj = JSON.parse(payload); } catch { continue; }
      stat.事件数 += 1;
      for (const k of Object.keys(obj)) stat.顶层键[k] = (stat.顶层键[k] || 0) + 1;
      if (obj.usage) stat.usage = obj.usage;
      const ch = Array.isArray(obj.choices) ? obj.choices[0] : null;
      if (!ch) continue;
      if (ch.finish_reason) stat.finish_reason = ch.finish_reason;
      const d = ch.delta || {};
      for (const k of Object.keys(d)) stat.delta键[k] = (stat.delta键[k] || 0) + 1;
      if (typeof d.content === 'string') { stat.content长度 += d.content.length; contentBuf += d.content; }
      if (typeof d.reasoning_content === 'string') stat.reasoning长度 += d.reasoning_content.length;
    }
  }
  stat.content前80 = contentBuf.slice(0, 80);
  stat.耗时ms = Date.now() - t0;
  return stat;
}, { maxTokens, prompt });

(async () => {
  let app;
  try {
    const booted = await lib.boot(rec.pageErrors);
    app = booted.app;
    await booted.win.waitForTimeout(4000);

    // 产品当前就是这么配的：max_tokens 4096。
    const 中性小题 = '只回一个 JSON 对象：{"ok":1}，不要任何解释、不要代码块标记。';
    rec.探针A = await probe(app, 4096, 中性小题);
    step('①探针 max_tokens=4096（与产品同参）', rec.探针A);

    // 若第一发就把预算烧在推理上（finish_reason=length 或 content 为空而 reasoning 有量），
    // 再发一次大预算的，看内容是否就出来了——这能把"模型不肯答"和"预算不够"分开。
    // 探针 B：把预算压到推理一定吃不下的量，重现"content 恰好为空"。
    //   这是本次失败的因果链最后一环——产品那次 max_tokens=4096、推理跑了 122.9 秒，
    //   content 出来是空串而不是半截 JSON，正是预算全被 reasoning 吃掉的形状。
    const 需推理的题 = '一个精馏塔顶温度上升 3℃、回流比不变、进料组成变重，'
      + '请分步推演对塔顶产品纯度与塔釜热负荷各自的影响方向与量级，再给出调整建议。'
      + '最后只输出一个 JSON 对象 {"conclusion":"...","actions":["..."]}，不要代码块标记。';
    if (!process.env.SKIP_SLOW) rec.探针B = await probe(app, 64, 需推理的题);
    step('②探针 max_tokens=64（预算被推理吃光的对照）', rec.探针B);

    // 探针 C：同一道题，预算给够，证明"给够就能出正文"——把"模型不肯答"排除掉。
    if (!process.env.SKIP_SLOW) rec.探针C = await probe(app, 8192, 需推理的题);
    step('③探针 max_tokens=8192（同题放大预算）', rec.探针C);

    // 探针 D：只验"这个上限值 API 收不收"，用小题，1 秒出结果。
    rec.探针D = await probe(app, 16384, 中性小题);
    step('④探针 max_tokens=16384（上限可接受性）', rec.探针D);
    save();
  } catch (e) {
    rec.error = String((e && e.stack) || e);
    save();
  } finally {
    save();
    try { if (app) await app.close(); } catch (e) { void e; }
    lib.finish(rec.error ? 1 : 0);
  }
})();
