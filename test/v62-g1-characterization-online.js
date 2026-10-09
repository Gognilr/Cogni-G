'use strict';
/**
 * V6.2 G1 · 现状表征与不可替代基线（在线 ML 部分）— 门 TC62-BASE
 *
 * 冻结 XGBoost 预测、Conformal 区间、OOD/适用域、SHAP 归因与反算/策略点在**同一份
 * 确定性样本**上的现状，供 H2（灰箱残差）、H5（自适应不确定性）、O2/O3（候选准入与
 * 稳健策略点）用同样本对照。§四-8 要求"复杂模型必须胜过基线"，没有本文件产出的基线
 * 数字，那条要求无法执行。
 *
 * 隔离纪律（沿用 Q1）：不探测、不连接、不停止既有 17765 服务；新建随机端口与临时
 * ML_MODEL_DIR，无论成败都终止自己启动的子进程并删除临时目录。
 *
 * 比较分层：
 *   contract 段 —— 键集合、枚举、布尔与计数，**逐字段精确**比对；
 *   metrics 段 —— 浮点数，按相对容差比对（不同 xgboost/numpy 小版本会有末位差异，
 *                 逐位比对会产生与语义无关的假红）。
 *
 * 重刷 golden：V62_G1_UPDATE_GOLDEN=1 node test/v62-g1-characterization-online.js
 */

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const ML_ROOT = path.join(ROOT, 'ml');
const PYTHON = path.join(ML_ROOT, '.venv', 'Scripts', 'python.exe');
const GOLDEN_PATH = path.join(ROOT, 'test', 'fixtures', 'v62-g1', 'online-baseline.golden.json');
const UPDATE = process.env.V62_G1_UPDATE_GOLDEN === '1';
/** R39：可选的快照落盘路径，用于跨窗口重跑做确定性归因；不影响判定。 */
const SNAPSHOT_OUT = process.env.V62_G1_SNAPSHOT_OUT || '';
// R39：v1 冻结于 2026-08-01，此后 H5 拒答四档与 L1 应用域上线，快照形状与语义都变了；
// 版本随之升到 v2（`fixture_version` 不等即直接判红，不给"顺手混过去"的余地）。
const FIXTURE_VERSION = 'v62.g1.online.v2';
/** metrics 段的相对容差；超过即视为语义偏移而非数值噪声。 */
const METRIC_RTOL = 0.05;
/**
 * R39：接近 0 的指标必须另给**绝对**容差下限，否则纯相对容差在数学上不可满足。
 *
 * 推导：本文件所有 metrics 走 `round(x, 4)`，量化步长 `1e-4`。要让 5% 相对容差
 * 有可能被满足，需 `1e-4 / |期望| <= 0.05`，即 **`|期望| >= 0.002`**。低于这个量级
 * 的冻结项，**一个舍入步就超容差**——例如 golden 里的 `reverse_infer.risk_score
 * = 0.0002`，实测稳定为 `0.0003`，差一个量化步即 50% 相对偏差：它不是 flaky，是
 * 永远不可能通过。原实现用 `scale = max(|期望|, 1e-6)`，等于没有下限。
 *
 * 取两个量化步（`2e-4`）：足以吸收舍入边界效应，又远小于真实语义漂移——实测的
 * 负载相关摆动是 `risk_score` 0.0077→0.0244、`aleatoric` 量级 `1e-3`~`1e-2`，
 * 都在 `2e-4` 之上，**不会被这个下限掩盖**。绝对容差只用来吸收量化噪声，
 * 不用来掩盖不确定性。
 */
const METRIC_ATOL = 2e-4;

const PROCESS_CODE = 'G1C';
const FEATURES = ['g1c_temp_c', 'g1c_press_kpa', 'g1c_f_in'];
const LABEL = 'g1c_f_out';
const TRAINING_RUN_ID = 'g1c-online-baseline-run';

// ── 确定性样本生成（禁用 Math.random：基线必须可复现） ─────────────────────
function lcg(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** 已知真值函数：出料 = 0.6·进料 + 0.15·温度 − 0.02·压力 + 常数 + 小噪声。 */
function makeSamples(count) {
  const rand = lcg(20260801);
  const samples = [];
  for (let i = 0; i < count; i++) {
    const temp = 100 + rand() * 40;          // 100–140 °C
    const press = 250 + rand() * 100;        // 250–350 kPa
    const fin = 90 + rand() * 20;            // 90–110 t/h
    const noise = (rand() - 0.5) * 0.8;
    const fout = 0.6 * fin + 0.15 * temp - 0.02 * press + 12 + noise;
    samples.push({
      g1c_temp_c: Number(temp.toFixed(4)),
      g1c_press_kpa: Number(press.toFixed(4)),
      g1c_f_in: Number(fin.toFixed(4)),
      g1c_f_out: Number(fout.toFixed(4)),
      _task_id: 10000 + i,
      _recorded_at: '2026-08-01T00:00:00+00:00',
    });
  }
  return samples;
}

function predictContext(values) {
  // 顶层 process_code 决定 server.py 路由到哪个工艺引擎束；只写在 task_context 内层
  // 会静默落到默认工艺 needle_coke 的未训练引擎，然后回退公式预测。
  return {
    process_code: PROCESS_CODE,
    task_context: { process_code: PROCESS_CODE, raw_material: values, data_quality: { flags: [] } },
  };
}

// ── HTTP / 进程编排 ────────────────────────────────────────────────────────
function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const address = server.address();
      server.close(error => (error ? reject(error) : resolve(address.port)));
    });
  });
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function post(url, route, body) {
  const response = await fetch(`${url}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(120000),
  });
  return response.json();
}

async function waitForReady(child, url) {
  const deadline = Date.now() + 240000;
  let last = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`隔离 ML 服务提前退出，exit=${child.exitCode}`);
    try {
      const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
      last = await response.json();
      if (response.ok && ['ready', 'degraded', 'failed'].includes(last.service_state)) return last;
    } catch (error) {
      last = { error: error instanceof Error ? error.message : String(error) };
    }
    await sleep(500);
  }
  throw new Error(`隔离 ML 服务 240 秒内未就绪：${JSON.stringify(last)}`);
}

async function waitForTrained(url) {
  const deadline = Date.now() + 300000;
  let last = null;
  while (Date.now() < deadline) {
    // process_code 必须带上：server.py 按 payload.process_code 路由工艺引擎束，
    // 缺省会落到默认工艺 needle_coke，导致轮询的是另一个引擎的状态。
    last = await post(url, '/train_status', { process_code: PROCESS_CODE });
    if (last.status === 'ready' || last.model_loaded === true) return last;
    if (last.status === 'error') throw new Error(`训练失败：${JSON.stringify(last)}`);
    await sleep(1000);
  }
  throw new Error(`训练 300 秒内未完成：${JSON.stringify(last)}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  for (let i = 0; i < 40 && child.exitCode === null; i++) await sleep(200);
  if (child.exitCode === null) child.kill('SIGKILL');
}

// ── 快照整形 ──────────────────────────────────────────────────────────────
const sortedKeys = obj => (obj && typeof obj === 'object' ? Object.keys(obj).sort() : []);
const round = (v, n = 4) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(n)) : v);

// H13：/predict 响应自 H10/H12 起带 served_training_run_id（实际服务的训练运行身份）。
// 它不进 golden 快照（值由训练时的 training_run_id 决定），改由具名断言 B-9 守住「回传值 = 训练时指定的身份」。
const servedRunIds = {};

function shapePrediction(raw, label) {
  servedRunIds[label] = raw.served_training_run_id;
  const parsed = JSON.parse(raw.prediction_json || '{}');
  const first = (parsed.predictions || [])[0] || {};
  return {
    contract: {
      label,
      response_keys: sortedKeys(raw),
      source: parsed.source,
      blocked: raw.blocked === true,
      prediction_count: (parsed.predictions || []).length,
      prediction_keys: sortedKeys(first),
      ood_status: parsed.ood_status ?? raw.ood_status ?? null,
      has_confidence_interval: first.conf_lo != null && first.conf_hi != null,
      conf_method: first.conf_method ?? null,
      interval_calibration_status: (first.interval_calibration || {}).status ?? null,
      interval_calibrated: (first.interval_calibration || {}).calibrated ?? null,
      applicability_domain_keys: sortedKeys(raw.applicability_domain),
      mspc_keys: sortedKeys(raw.mspc),
      gaussian_process_keys: sortedKeys(raw.gaussian_process),
      // R39：H5 拒答四档是 golden 冻结之后新增的能力层。不把它纳入快照，
      // 重标定就只会把「predictions 变成空数组」冻结成一堆 null，
      // **拒答的理由与证据反而没有任何一处被守住**——那才是这次真正该冻的东西。
      uncertainty_decision: raw.uncertainty_decision ?? null,
      abstained: raw.abstained === true,
      abstain_reasons: [...(raw.abstain_reasons || [])].sort(),
      supplement_evidence_count: (raw.supplement_evidence || []).length,
      applicability_domain_level: (raw.applicability_domain || {}).level ?? null,
      applicability_domain_reason_codes: [...((raw.applicability_domain || {}).reason_codes || [])].sort(),
      formal_recommendation_allowed: (raw.applicability_domain || {}).formal_recommendation_allowed ?? null,
      trust_score_present: raw.trust_score != null,
      shap_entry_count: JSON.parse(raw.shap_json || '[]').length,
      model_version: raw.model_version,
    },
    metrics: {
      predicted_value: round(first.predicted_value ?? first.value ?? null),
      ood_score: round(parsed.ood_score ?? raw.ood_score ?? null),
      confidence_score: round(raw.confidence_score ?? null),
      trust_score: round(raw.trust_score ?? null),
      epistemic_uncertainty: round(raw.epistemic_uncertainty ?? null),
      aleatoric_uncertainty: round(raw.aleatoric_uncertainty ?? null),
      conf_lo: round(first.conf_lo ?? null),
      conf_hi: round(first.conf_hi ?? null),
      interval_width: first.conf_lo != null && first.conf_hi != null ? round(first.conf_hi - first.conf_lo) : null,
      empirical_coverage: round((first.interval_calibration || {}).empirical_coverage ?? null),
    },
    raw_prediction_sample: first,
  };
}

/** metrics 段容差比对；contract 段交给精确 diff。 */
function compareMetrics(actual, expected, prefix, out) {
  for (const key of new Set([...Object.keys(actual || {}), ...Object.keys(expected || {})])) {
    const a = actual ? actual[key] : undefined;
    const e = expected ? expected[key] : undefined;
    const at = `${prefix}.${key}`;
    if (typeof a === 'number' && typeof e === 'number') {
      // 相对与绝对取宽者：相对容差管住大数，绝对下限让接近 0 的指标不至于被量化噪声判红。
      const allowed = Math.max(METRIC_RTOL * Math.abs(e), METRIC_ATOL);
      const delta = Math.abs(a - e);
      if (delta > allowed) {
        const bound = METRIC_RTOL * Math.abs(e) >= METRIC_ATOL
          ? `超出 ${METRIC_RTOL * 100}% 相对容差`
          : `超出绝对容差 ${METRIC_ATOL}（该量级下相对容差已不可用）`;
        out.push(`${at}: 实际=${a} 期望=${e}（差 ${round(delta, 6)}，${bound}）`);
      }
    } else if (JSON.stringify(a) !== JSON.stringify(e)) {
      out.push(`${at}: 实际=${JSON.stringify(a)} 期望=${JSON.stringify(e)}`);
    }
  }
}

/**
 * R39：键列表按**值**匹配，不按下标。
 *
 * 原实现把数组当普通对象递归，于是下标就成了键；而本文件冻结的数组全部是
 * `sortedKeys()` 产出的**有序键集合**。往有序集合里插入一个新键会把它后面每一项
 * 都挪一格，逐下标比对于是把**一次能力新增**放大成几十条彼此无关的假差异——
 * 实测 4 个新键报出 **159 处**偏移，真差异（OOD 判定翻转、拒答分支）被淹没。
 * 按值匹配后同一情形只报「新增 X / 缺失 Y」，纯顺序变化单独报一条。
 */
function compareKeyList(actual, expected, prefix, out) {
  const added = actual.filter(v => !expected.includes(v));
  const missing = expected.filter(v => !actual.includes(v));
  if (added.length) out.push(`${prefix}: 新增 ${added.length} 个键 ${JSON.stringify(added)}`);
  if (missing.length) out.push(`${prefix}: 缺失 ${missing.length} 个键 ${JSON.stringify(missing)}`);
  if (!added.length && !missing.length && JSON.stringify(actual) !== JSON.stringify(expected)) {
    out.push(`${prefix}: 元素相同但顺序变化 实际=${JSON.stringify(actual)} 期望=${JSON.stringify(expected)}`);
  }
}

function compareContract(actual, expected, prefix, out) {
  const isObj = v => v !== null && typeof v === 'object';
  if (Array.isArray(actual) && Array.isArray(expected)) {
    compareKeyList(actual, expected, prefix, out);
    return;
  }
  if (!isObj(actual) || !isObj(expected)) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      out.push(`${prefix}: 实际=${JSON.stringify(actual)} 期望=${JSON.stringify(expected)}`);
    }
    return;
  }
  for (const key of new Set([...Object.keys(actual), ...Object.keys(expected)])) {
    compareContract(actual[key], expected[key], `${prefix}.${key}`, out);
  }
}

// ── 主流程 ────────────────────────────────────────────────────────────────
async function main() {
  if (!fs.existsSync(PYTHON)) throw new Error(`Python 虚拟环境不存在：${PYTHON}（先执行 ml 环境安装）`);

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62g1-online-'));
  const modelDir = path.join(tempDir, 'models');
  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}`;
  const environment = { ...process.env, ML_MODEL_DIR: modelDir, ML_PORT: String(port), ML_AUTH_TOKEN: '' };
  delete environment.ML_PARENT_PID;

  let child;
  try {
    child = spawn(PYTHON, ['server.py'], { cwd: ML_ROOT, env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => process.stdout.write(`[G1 ML] ${chunk}`));
    child.stderr.on('data', chunk => process.stderr.write(`[G1 ML] ${chunk}`));

    const health = await waitForReady(child, url);
    if (health.ml_available !== true) throw new Error(`ML 依赖不可用，无法建立基线：${JSON.stringify(health)}`);
    if (health.model_loaded !== false) throw new Error('隔离模型目录意外加载了既有模型');

    const snapshot = {
      fixture_version: FIXTURE_VERSION,
      scope: '在线 ML 现状基线：XGBoost 训练/预测、Conformal 区间、OOD/适用域、SHAP、反算与策略点。'
        + ' 图谱叠加与衡算见 v62-g1-characterization-offline。',
      metric_relative_tolerance: METRIC_RTOL,
      truth_function: 'g1c_f_out = 0.6*g1c_f_in + 0.15*g1c_temp_c - 0.02*g1c_press_kpa + 12 + U(-0.4,0.4)',
      contract: {},
      metrics: {},
    };

    // 1) 特征契约冻结：固定特征列、单标签、关闭超参搜索（保证可复现且不放大耗时）
    const schema = await post(url, '/set_schema', {
      process_code: PROCESS_CODE,
      feature_cols: FEATURES,
      label_cols: [LABEL],
      model_type: 'xgboost',
      hyperparam_search: false,
      validation_mode: 'random_kfold',
      validation_folds: 5,
    });
    snapshot.contract.set_schema = { ok: schema.ok !== false, response_keys: sortedKeys(schema) };

    // 2) 训练：120 条确定性样本
    const samples = makeSamples(120);
    // H13：显式带训练身份，/predict 回传的 served_training_run_id 才有可核对的期望值（B-9）。
    const train = await post(url, '/train', { process_code: PROCESS_CODE, samples, replace_pool: true, training_run_id: TRAINING_RUN_ID });
    if (train.ok === false) throw new Error(`训练入池被拒：${JSON.stringify(train)}`);
    snapshot.contract.train_accepted = { ok: true, sample_count: samples.length };
    const trained = await waitForTrained(url);
    snapshot.contract.train_status = {
      status: trained.status,
      model_loaded: trained.model_loaded === true,
      response_keys: sortedKeys(trained),
    };
    snapshot.contract.train_metric_keys = sortedKeys(trained.metrics);
    snapshot.metrics.train = { sample_count: trained.sample_count ?? null };
    for (const [key, value] of Object.entries(trained.metrics || {})) {
      if (typeof value === 'number') snapshot.metrics.train[key] = round(value);
      else if (value && typeof value === 'object') {
        for (const [sub, subValue] of Object.entries(value)) {
          if (typeof subValue === 'number') snapshot.metrics.train[`${key}.${sub}`] = round(subValue);
        }
      }
    }

    // 3) 域内预测：训练分布中心点
    const inDomain = await post(url, '/predict', predictContext({ g1c_temp_c: 120, g1c_press_kpa: 300, g1c_f_in: 100 }));
    const inShaped = shapePrediction(inDomain, 'in_domain');
    snapshot.contract.predict_in_domain = inShaped.contract;
    snapshot.metrics.predict_in_domain = inShaped.metrics;
    snapshot.metrics.predict_in_domain.truth = round(0.6 * 100 + 0.15 * 120 - 0.02 * 300 + 12);

    // 4) 域外预测：三个特征同时远离训练范围，考察 OOD/适用域/降级是否真的动作
    const outDomain = await post(url, '/predict', predictContext({ g1c_temp_c: 400, g1c_press_kpa: 1200, g1c_f_in: 5 }));
    const outShaped = shapePrediction(outDomain, 'far_ood');
    snapshot.contract.predict_far_ood = outShaped.contract;
    snapshot.metrics.predict_far_ood = outShaped.metrics;

    // 5) 缺特征预测：只给一个特征，其余静默填充——记忆「ML 特征静默填充」点名的行为
    const missing = await post(url, '/predict', predictContext({ g1c_temp_c: 120 }));
    const missingShaped = shapePrediction(missing, 'missing_features');
    snapshot.contract.predict_missing_features = missingShaped.contract;
    snapshot.metrics.predict_missing_features = missingShaped.metrics;

    // 6) 反算 / 策略点：经济目标 + 三个策略点 + 特征边界
    const reverse = await post(url, '/reverse_infer', {
      process_code: PROCESS_CODE,
      objective_kind: 'economic',
      econ_sense: 'maximize',
      econ_coeffs: { [LABEL]: 12.5, g1c_f_in: -3.5 },
      target_values: {},
      feature_bounds: { g1c_temp_c: [100, 140], g1c_press_kpa: [250, 350], g1c_f_in: [90, 110] },
      num_pareto_solutions: 3,
    });
    const solutions = reverse.pareto_solutions || reverse.solutions || [];
    snapshot.contract.reverse_infer = {
      ok: reverse.ok !== false,
      response_keys: sortedKeys(reverse),
      solution_count: solutions.length,
      solution_keys: sortedKeys(solutions[0]),
      has_nondominated_marker: 'nondominated' in (solutions[0] || {}) || 'pareto_rank' in (solutions[0] || {}),
      error: reverse.error ?? null,
    };
    const first = solutions[0] || {};
    snapshot.metrics.reverse_infer = {
      econ_value_at_optimum: round(first.econ_value_at_optimum ?? null),
      optimization_loss: round(first.optimization_loss ?? null),
      predicted_at_optimum: round((first.predicted_at_optimum || {})[LABEL] ?? null),
      risk_score: round(first.risk_score ?? null),
      cvar_5: round((first.risk_return || {}).cvar_5 ?? null),
      expected_return: round((first.risk_return || {}).expected_return ?? null),
    };
    snapshot.contract.reverse_infer.solution_types = solutions.map(s => s.solution_type);
    snapshot.contract.reverse_infer.risk_return_status = (first.risk_return || {}).status ?? null;
    snapshot.raw_first_solution = solutions[0] ?? null;
    snapshot.raw_in_domain_prediction = inShaped.raw_prediction_sample;

    // R39：把本轮快照另存一份，供跨窗口重跑做**快照对快照**的确定性归因。
    // 只写文件、不改判定，缺省不产出。
    if (SNAPSHOT_OUT) {
      fs.mkdirSync(path.dirname(SNAPSHOT_OUT), { recursive: true });
      fs.writeFileSync(SNAPSHOT_OUT, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
      console.log(`[V6.2 G1] 已另存本轮快照：${SNAPSHOT_OUT}`);
    }

    // ── golden 比对 ────────────────────────────────────────────────────────
    if (UPDATE || !fs.existsSync(GOLDEN_PATH)) {
      fs.mkdirSync(path.dirname(GOLDEN_PATH), { recursive: true });
      fs.writeFileSync(GOLDEN_PATH, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
      console.log(`[V6.2 G1] 已写入在线 golden 基线：${path.relative(ROOT, GOLDEN_PATH)}`);
      if (!UPDATE) throw new Error('在线 golden 基线缺失，已生成；请人工复核后重新运行以进入比对模式');
    } else {
      const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'));
      assert.strictEqual(snapshot.fixture_version, golden.fixture_version, '夹具版本变化必须同步 golden 与完成记录');
      const diffs = [];
      compareContract(snapshot.contract, golden.contract, 'contract', diffs);
      for (const key of new Set([...Object.keys(snapshot.metrics), ...Object.keys(golden.metrics)])) {
        compareMetrics(snapshot.metrics[key], golden.metrics[key], `metrics.${key}`, diffs);
      }
      if (diffs.length) {
        throw new Error(`[V6.2 G1] 在线基线发生 ${diffs.length} 处偏移，若为有意的算法升级请重刷 golden 并在完成记录逐条说明：\n  ${diffs.join('\n  ')}`);
      }
    }

    // ── 具名断言：现状能力边界（H2/H5/O3 的对照起点） ─────────────────────
    // B-1 域内预测必须真的用上模型，而不是回退公式。
    assert.strictEqual(snapshot.contract.predict_in_domain.source, 'xgboost', 'B-1 域内应走模型路径而非 formula 回退');
    assert.strictEqual(snapshot.contract.predict_in_domain.blocked, false, 'B-1 域内不应被契约门阻断');

    // B-2 域内预测应贴近已知真值函数（这是 H2 灰箱模型必须超越的对照）。
    const inMetrics = snapshot.metrics.predict_in_domain;
    assert.ok(
      inMetrics.predicted_value != null
        && Math.abs(inMetrics.predicted_value - inMetrics.truth) / Math.abs(inMetrics.truth) < 0.1,
      `B-2 域内预测 ${inMetrics.predicted_value} 应在真值 ${inMetrics.truth} 的 10% 内`
    );

    // B-3 Conformal 区间存在且已标定（这是**正确**行为，登记为不可回退的基线）。
    assert.strictEqual(snapshot.contract.predict_in_domain.has_confidence_interval, true, 'B-3 应给出 conf_lo/conf_hi');
    assert.strictEqual(snapshot.contract.predict_in_domain.conf_method, 'cqr_mondrian_oof', 'B-3 区间方法');
    assert.strictEqual(snapshot.contract.predict_in_domain.interval_calibrated, true, 'B-3 区间已标定');
    assert.ok(
      inMetrics.conf_lo <= inMetrics.truth && inMetrics.truth <= inMetrics.conf_hi,
      `B-3 真值 ${inMetrics.truth} 应落在区间 [${inMetrics.conf_lo}, ${inMetrics.conf_hi}] 内`
    );

    // ── R39：W-9 / W-10 / W-11 已被 H5 修复，就地升级为不可回退的正确行为基线 ──
    //
    // 三条原文冻结的是**缺陷**（OOD 不可分辨、极端外推不降级、缺特征静默填充）。
    // 缺陷被修好之后，原断言必然转红：那不是回归，把它们删掉或整体刷 golden 了事
    // 同样不对——**能力一旦无人看守就会悄悄退回去**。所以逐条改成守住修复后的行为，
    // 并保留原文说明"这里曾经是什么样"。
    // 修复来源：H5（自适应不确定性与拒答四档，`ml/engines/uncertainty.py`）+
    //           L1（SIMCA/杠杆/kNN 三重应用域，`ml/engines/applicability_domain.py`）。

    // B-5（原 W-9）OOD 必须**可分辨**：训练分布正中心判 in_dist，三特征同时远离训练域
    //     （温度 400 vs 训练 100–140、压力 1200 vs 250–350、进料 5 vs 90–110）判 out_of_dist。
    //     缺陷期两者同判 out_of_dist，OOD 门无法承担 §四-5「OOD 时基线主导或拒答」的职责。
    assert.strictEqual(snapshot.contract.predict_in_domain.ood_status, 'in_dist',
      'B-5 域内中心点必须判为分布内（缺陷期同判 out_of_dist）');
    assert.strictEqual(snapshot.contract.predict_far_ood.ood_status, 'out_of_dist',
      'B-5 极端域外点必须判为分布外');
    assert.notStrictEqual(snapshot.contract.predict_in_domain.ood_status,
      snapshot.contract.predict_far_ood.ood_status,
      'B-5 域内与极端域外必须被区分开——两者同判即 OOD 证据不可分辨');

    // B-6（原 W-10）极端外推必须**拒答**，而不是照常给一个 ~59% 误差的点值。
    //      拒答后 predictions 为空是**预期**：可信度被 ABSTAIN 档封顶 0.15，
    //      调用方拿不到可当作结论的数值。缺陷期它既不降级、trust 也与域内几乎相同。
    const oodContract = snapshot.contract.predict_far_ood;
    const oodMetrics = snapshot.metrics.predict_far_ood;
    assert.strictEqual(oodContract.uncertainty_decision, 'ABSTAIN', 'B-6 极端外推必须拒答');
    assert.strictEqual(oodContract.abstained, true, 'B-6 拒答标志必须为真');
    assert.strictEqual(oodContract.prediction_count, 0, 'B-6 拒答时不得再放出可见预测');
    assert.ok(oodContract.abstain_reasons.includes('OUT_OF_DOMAIN'),
      `B-6 拒答原因必须含 OUT_OF_DOMAIN，实际 ${JSON.stringify(oodContract.abstain_reasons)}`);
    assert.ok(oodContract.supplement_evidence_count > 0, 'B-6 拒答必须给出可执行的补证建议');
    assert.ok(inMetrics.trust_score - oodMetrics.trust_score > 0.3,
      `B-6 可信度必须随外推程度显著下降（域内 ${inMetrics.trust_score} vs 域外 ${oodMetrics.trust_score}）`);

    // B-7（原 W-11）缺 2/3 特征必须**拒答**并说明原因，不再静默中位数填充。
    //      缺陷期预测值与完整特征几乎相同、trust 差异 < 0.01，界面上看不出证据不足。
    const missContract = snapshot.contract.predict_missing_features;
    const missMetrics = snapshot.metrics.predict_missing_features;
    assert.strictEqual(missContract.uncertainty_decision, 'ABSTAIN', 'B-7 缺 2/3 特征必须拒答');
    assert.strictEqual(missContract.prediction_count, 0, 'B-7 拒答时不得再放出可见预测');
    assert.ok(missContract.abstain_reasons.includes('KEY_FEATURES_MISSING'),
      `B-7 拒答原因必须含 KEY_FEATURES_MISSING，实际 ${JSON.stringify(missContract.abstain_reasons)}`);
    assert.ok(inMetrics.trust_score - missMetrics.trust_score > 0.3,
      `B-7 缺特征时可信度必须显著低于完整特征（${inMetrics.trust_score} vs ${missMetrics.trust_score}）`);

    // B-8 域内正常路径**不得**被上面三条误伤：它必须仍然出预测，而不是一起拒答。
    //     没有这条，「把所有输入都拒答掉」会让 B-5/B-6/B-7 全绿。
    assert.strictEqual(snapshot.contract.predict_in_domain.abstained, false, 'B-8 域内不得拒答');
    assert.ok(['PREDICT', 'DEGRADED'].includes(snapshot.contract.predict_in_domain.uncertainty_decision),
      `B-8 域内判定应为 PREDICT/DEGRADED，实际 ${snapshot.contract.predict_in_domain.uncertainty_decision}`);
    assert.strictEqual(snapshot.contract.predict_in_domain.prediction_count, 1, 'B-8 域内必须出 1 条预测');

    // W-12 反算返回的键就叫 pareto_solutions，但解集不带任何非支配标记，
    //      三个解只是保守/均衡/激进三组权重。"Pareto 前沿"无实现支撑。
    //      纠正任务：O3（先做可复核的 non-dominated filtering）。
    assert.ok(snapshot.contract.reverse_infer.response_keys.includes('pareto_solutions'),
      'W-12 响应键当前就叫 pareto_solutions');
    assert.strictEqual(snapshot.contract.reverse_infer.has_nondominated_marker, false,
      'W-12 解集无 nondominated/pareto_rank 标记');
    assert.strictEqual(snapshot.contract.reverse_infer.solution_count, 3, 'W-12 三组权重出三个解');

    // B-9（H13，原偏移 3 处 predict 响应键 +served_training_run_id）：新增键是 H10/H12 的有意变化，
    //     语义 = 侧车实际服务的训练运行身份，主进程据此核对「请求版本 = 服务版本」。
    //     旧 golden 不含它，只刷 golden 会让该身份字段无人看守：此处断言每次预测都回传非空字符串，
    //     且必须等于训练时指定的 training_run_id（三次预测：域内/域外/缺特征）。
    for (const label of ['in_domain', 'far_ood', 'missing_features']) {
      assert.strictEqual(servedRunIds[label], TRAINING_RUN_ID,
        `B-9 ${label} 预测必须回传训练时的 training_run_id，实际 ${JSON.stringify(servedRunIds[label])}`);
    }

    // B-10（H13，原偏移 2 处 metrics.train.g1c_f_out.abs_error_p95/n）：训练指标自 H10 起带逐标签的
    //      交叉验证绝对误差分布（p95 与样本数）。n 必须等于训练样本数（5 折 OOF 每条恰一次），
    //      p95 必须是有限正数——否则「误差分布」可被空实现冒充。
    const trainMetrics = snapshot.metrics.train;
    assert.strictEqual(trainMetrics[`${LABEL}.abs_error_n`], 120, 'B-10 abs_error_n 必须等于训练样本数 120');
    assert.ok(Number.isFinite(trainMetrics[`${LABEL}.abs_error_p95`]) && trainMetrics[`${LABEL}.abs_error_p95`] > 0
      && trainMetrics[`${LABEL}.abs_error_p95`] < 10,
      `B-10 abs_error_p95 必须是 (0,10) 内的有限数，实际 ${trainMetrics[`${LABEL}.abs_error_p95`]}`);

    // B-4 CVaR 风险度量可用（正确行为基线，O3 的稳健性起点）。
    assert.strictEqual(snapshot.contract.reverse_infer.risk_return_status, 'available', 'B-4 CVaR 可用');
    assert.ok(snapshot.metrics.reverse_infer.cvar_5 < snapshot.metrics.reverse_infer.expected_return,
      'B-4 CVaR 尾部值应低于期望收益');

    console.log('[V6.2 G1] 在线 ML 现状表征基线通过（门 TC62-BASE 在线部分）');
  } finally {
    await stopChild(child);
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (fs.existsSync(tempDir)) throw new Error(`临时目录清理失败：${tempDir}`);
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
