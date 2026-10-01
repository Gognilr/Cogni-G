'use strict';

/*
 * V6.7 J28 · 训练收据必须写训练的真实结果（TC67-J28-TRAINING-OUTCOME-RECEIPT）
 *
 * ── 现场（首客真机，三侧俱全地在骗人）──────────────────────────────────────
 * 走完「确认为训练样本」全链后：
 *   界面  稳态窗状态变「已确认」，无任何失败提示
 *   数据  model_training_runs #1 status=`validated`
 *   审计  TRAINING_RUN_STARTED → TRAINING_RUN_FINISHED（成功）
 * 而同一时刻的 ml.log：
 *   `ValueError: 有效样本不足（当前 1 条，至少需要 5 条）`
 * `%APPDATA%\工智策\ml\models\fcc\` 下只有 data_pool.json 与信任清单，**一个模型文件都没有**。
 *
 * 根因：`/train` 是异步的——它写完数据池就返回 `{ok:true, added, total}`，训练在侧车的
 * 后台线程里跑。主进程把这个 ok 直接当成训练结果送进 `finishTrainingRun`，
 * 于是"入池成功"被记成了"训练成功"。这正是本仓库反复栽的那一类：
 * **提示成功但没生效**，而且这次连审计都跟着一起说成功。
 *
 * ── 守什么 ───────────────────────────────────────────────────────────────
 * ① 训练失败（样本不足等）必须被识别为失败，并带回侧车给的真实原因；
 * ② 训练成功必须被识别为成功（不能一律判失败了事）；
 * ③ 训练迟迟不结束必须记成"未确认完成"，**不猜成功**；
 * ④ 收据的成败不得直接取自 `/train` 的返回值。
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');

/**
 * ML 桥走的是 Electron 的 `net.request`。本门测的是"等训练真实结果"这段纯逻辑，
 * 没有一行需要真 Electron，于是给 `net` 一个由 Node http 支撑的最小等价实现——
 * 形状与被测代码实际用到的那几个回调一一对应，不改任何被测逻辑。
 */
function netShim() {
  return {
    request(options) {
      const url = new URL(options.url);
      const handlers = {};
      let inner = null;
      const chunks = [];
      return {
        setHeader() { /* 头部不影响本门判据 */ },
        on(event, handler) { handlers[event] = handler; },
        write(chunk) { chunks.push(chunk); },
        abort() { if (inner) inner.destroy(); },
        end() {
          inner = http.request({
            hostname: url.hostname, port: url.port, path: url.pathname,
            method: options.method || 'POST', headers: { 'Content-Type': 'application/json' },
          }, (res) => {
            const responseHandlers = {};
            const wrapped = {
              statusCode: res.statusCode,
              on(event, handler) { responseHandlers[event] = handler; return wrapped; },
            };
            res.on('data', d => responseHandlers.data && responseHandlers.data(d));
            res.on('end', () => responseHandlers.end && responseHandlers.end());
            if (handlers.response) handlers.response(wrapped);
          });
          inner.on('error', err => handlers.error && handlers.error(err));
          for (const chunk of chunks) inner.write(chunk);
          inner.end();
        },
      };
    },
  };
}

const _origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') {
    return {
      app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => root },
      net: netShim(),
    };
  }
  return _origLoad.apply(this, arguments);
};

let passed = 0;
const ok = () => { passed += 1; };

/** 一个最小的假侧车：/train 立刻返回入池成功，/train_status 按脚本逐次回放。 */
function stubSidecar(statusScript) {
  let index = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      let payload = {};
      if (req.url === '/train') {
        payload = { ok: true, added: 1, total: 1 };
      } else if (req.url === '/train_status') {
        payload = statusScript[Math.min(index, statusScript.length - 1)];
        index += 1;
      } else if (req.url === '/health') {
        payload = { status: 'ok', service_state: 'ready' };
      }
      const text = JSON.stringify(payload);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
      res.end(text);
    });
  });
  return server;
}

const baseStatus = (over) => ({
  status: 'idle', progress: 100, message: '', sample_count: 1, model_loaded: false,
  targets: [], feature_count: 0, metrics: {}, ml_available: true,
  service_state: 'ready', readiness_code: 'READY', readiness_message: '',
  retryable: false, training_code: 'TRAINING_IDLE', ...over,
});

async function withSidecar(statusScript, fn) {
  const server = stubSidecar(statusScript);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  process.env.NODE_ENV = 'test';
  process.env.COGNIPLANT_TEST_ML_SERVICE_URL = `http://127.0.0.1:${port}`;
  // 服务地址在模块加载时解析，因此每个用例都重新加载桥模块。
  const modulePath = require.resolve(path.join(root, 'dist', 'services', 'ml-bridge-service'));
  delete require.cache[modulePath];
  const { mlBridgeService } = require(modulePath);
  try {
    return await fn(mlBridgeService);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function main() {
  // ── ① 样本不足：入池成功、训练失败 → 必须判失败并带回真实原因 ───────────────
  await withSidecar([
    baseStatus({ status: 'training', training_code: 'TRAINING_IN_PROGRESS', message: '准备训练数据…' }),
    baseStatus({
      status: 'failed', training_code: 'TRAINING_FAILED', model_loaded: false,
      message: '有效样本不足（当前 1 条，至少需要 5 条）',
    }),
  ], async (bridge) => {
    const pooled = await bridge.trainFromSamples([{ x: 1 }], 'fcc', 'run-test-1');
    assert.strictEqual(pooled.ok, true, '入池本身应当成功——这正是它容易被误当成训练成功的原因');
    const outcome = await bridge.awaitTrainingOutcome('fcc', 20000);
    assert.strictEqual(outcome.trained, false,
      '侧车明确报了训练失败，主进程却判成训练成功——收据会把"没训"写成 validated');
    assert.strictEqual(outcome.timedOut, false);
    assert.match(outcome.message, /样本不足/,
      '失败原因必须带回侧车原话，否则用户只看到"失败"却不知道差在哪');
  });
  ok();

  // ── ② 训练成功必须判成功 ────────────────────────────────────────────────
  await withSidecar([
    baseStatus({ status: 'training', training_code: 'TRAINING_IN_PROGRESS' }),
    baseStatus({ status: 'idle', model_loaded: true, metrics: { r2: 0.87 }, sample_count: 12 }),
  ], async (bridge) => {
    const outcome = await bridge.awaitTrainingOutcome('fcc', 20000);
    assert.strictEqual(outcome.trained, true, '训练成功却判失败，等于把可用模型挡在门外');
    assert.strictEqual(outcome.modelLoaded, true);
    assert.strictEqual(outcome.metrics.r2, 0.87, '训练指标必须带回，收据要能复核');
  });
  ok();

  // ── ③ 迟迟不结束：记成"未确认完成"，不猜成功 ────────────────────────────
  await withSidecar([
    baseStatus({ status: 'training', training_code: 'TRAINING_IN_PROGRESS', message: '训练中…' }),
  ], async (bridge) => {
    const startedAt = Date.now();
    const outcome = await bridge.awaitTrainingOutcome('fcc', 2500);
    assert.strictEqual(outcome.trained, false, '训练还没结束就判成功 = 又一次"提示成功但没生效"');
    assert.strictEqual(outcome.timedOut, true, '超预算必须如实标记为未确认完成');
    assert(Date.now() - startedAt >= 2000, '必须真的等过预算，而不是立刻返回');
  });
  ok();

  // ── ④ 收据的成败不得直接取自 /train 的返回值 ────────────────────────────
  {
    const historian = fs.readFileSync(path.join(root, 'src', 'services', 'historian-import-service.ts'), 'utf8');
    // V6.8 S3-2（S3-b）：归档训练主体已纯移动到 archive-training-service，守同一批代码。
    const mlIpc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'ml.ts'), 'utf8')
      + '\n' + fs.readFileSync(path.join(root, 'src', 'services', 'archive-training-service.ts'), 'utf8');
    const entries = [...historian.matchAll(/finishTrainingRun\(db, \{[\s\S]{0,400}?\}\)/g)].map(m => m[0]);
    assert(entries.length >= 2,
      `只找到 ${entries.length} 处训练收据落库（应 >=2），本段会变成恒真断言`);
    const poolOnly = entries.filter(entry => /ok:\s*!!res\.ok\s*,/.test(entry));
    assert.deepStrictEqual(poolOnly, [],
      '训练收据直接用了 `/train` 的返回值当成败——那只是"入池成功"，不是训练成功');
    assert(/awaitTrainingOutcome\(/.test(historian),
      '入池后必须等训练真实结果；否则收据永远是乐观的');
    // 「从归档任务训练」是同型缺陷的第三个面：它也曾直接把 /train 的响应当成败。
    assert(/awaitTrainingOutcome\(/.test(mlIpc),
      '从归档任务训练同样要等训练真实结果，不能只看入池是否成功');
    assert(!/const ok = !!\(r && typeof r === 'object' && \(r as any\)\.status !== 'error'/.test(mlIpc),
      '归档训练把 /train 的响应直接当成训练成败——同一个缺陷的第三个面');
  }
  ok();

  // ── ⑤ 侧车从未起来：如实早退，别拿整整 3 分钟去等一个不存在的进程 ──────────
  // 缺陷背景：第一版对所有状态查询失败一视同仁，全都轮询到预算耗尽（180s）。
  // 于是没装/没起 ML 的机器上，操作员点一次确认要对着"确认中"干等三分钟，
  // 最后只收到一句"状态未知"；门禁链里每个 confirmWindows 用例也各自空烧三分钟。
  // 判据分两半：**从头连不上要早退**，**中途掉线仍要等满预算**（侧车确实在，可能正忙）。
  {
    process.env.NODE_ENV = 'test';
    // 指向一个没有监听者的端口 ⇒ 每次探测都是 ECONNREFUSED。
    process.env.COGNIPLANT_TEST_ML_SERVICE_URL = 'http://127.0.0.1:1';
    const modulePath = require.resolve(path.join(root, 'dist', 'services', 'ml-bridge-service'));
    delete require.cache[modulePath];
    const { mlBridgeService } = require(modulePath);
    const startedAt = Date.now();
    const outcome = await mlBridgeService.awaitTrainingOutcome('fcc', 120000);
    const elapsed = Date.now() - startedAt;
    assert.strictEqual(outcome.trained, false, '连不上侧车不能判训练成功');
    assert(elapsed < 30000,
      `侧车从第一次探测起就连不上时必须如实早退，实测等了 ${elapsed}ms（预算 120000ms）：` +
      '再等下去也等不出结果，只会让操作员干等');
    assert.strictEqual(outcome.status, 'unreachable',
      '早退必须给出可辨认的状态，别和"训练超时"混成同一个 unknown');
    assert.match(outcome.message, /不可达/,
      '必须告诉用户到底发生了什么（样本已入池、ML 没起来），而不是一句"状态未知"');
  }
  ok();

  // ── ⑥ 中途掉线不算"从未可达"：探到过一次就必须等满预算 ──────────────────────
  await withSidecar([
    baseStatus({ status: 'training', training_code: 'TRAINING_IN_PROGRESS', message: '训练中…' }),
  ], async (bridge) => {
    const startedAt = Date.now();
    const outcome = await bridge.awaitTrainingOutcome('fcc', 2500);
    assert.strictEqual(outcome.timedOut, true);
    assert.notStrictEqual(outcome.status, 'unreachable',
      '侧车明明应答过"训练中"，不得判成从未可达');
    assert(Date.now() - startedAt >= 2000,
      '探到过状态就说明侧车在，必须等满预算——早退会把"正在训练"误报成失败');
  });
  ok();

  console.log(`v67-j28-training-outcome-receipt: ${passed}/6 passed`);
}

main().then(() => process.exit(0)).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
