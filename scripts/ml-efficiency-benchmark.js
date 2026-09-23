'use strict';

// D5: run the packaged sidecar from an installed Cogni-G application while
// isolating every model write under an owned temporary directory.
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { performance } = require('perf_hooks');

const DEFAULT_WARMUP = 10;
const DEFAULT_PREDICTIONS = 100;
const DEFAULT_TRAINING_SAMPLES = 80;
const PROCESS_CODE = 'needle_coke';
const FEATURES = ['d5_temp', 'd5_pressure', 'd5_flow'];
const TARGET = 'd5_output';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}`);
    const key = arg.slice(2);
    if (key === 'keep-temp') {
      args.keepTemp = true;
      continue;
    }
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`);
    args[key] = value;
    i += 1;
  }
  return args;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function hashTree(root) {
  const hash = crypto.createHash('sha256');
  const files = [];
  function visit(current) {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error(`Refusing model source symlink: ${current}`);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current).sort()) visit(path.join(current, entry));
      return;
    }
    if (!stat.isFile()) throw new Error(`Unsupported model source entry: ${current}`);
    const relative = path.relative(root, current).split(path.sep).join('/');
    files.push({ path: relative, bytes: stat.size });
    hash.update(relative);
    hash.update('\0');
    hash.update(fs.readFileSync(current));
    hash.update('\0');
  }
  visit(root);
  return {
    sha256: hash.digest('hex'),
    file_count: files.length,
    total_bytes: files.reduce((sum, file) => sum + file.bytes, 0),
  };
}

function copyTreeWithoutLinks(source, destination) {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) throw new Error(`Refusing to copy symlink: ${source}`);
  if (stat.isDirectory()) {
    fs.mkdirSync(destination, { recursive: true });
    for (const entry of fs.readdirSync(source)) {
      copyTreeWithoutLinks(path.join(source, entry), path.join(destination, entry));
    }
    return;
  }
  if (!stat.isFile()) throw new Error(`Unsupported model source entry: ${source}`);
  fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

function postJson(baseUrl, route, body, token, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, baseUrl);
    const payload = Buffer.from(JSON.stringify(body || {}), 'utf8');
    const request = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      timeout: timeoutMs,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': payload.length,
        'X-ML-Token': token,
      },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed;
        try { parsed = JSON.parse(text); } catch (error) {
          reject(new Error(`${route} returned HTTP ${response.statusCode} with invalid JSON: ${text.slice(0, 500)}`));
          return;
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`${route} returned HTTP ${response.statusCode}: ${JSON.stringify(parsed)}`));
          return;
        }
        resolve(parsed);
      });
    });
    request.on('timeout', () => request.destroy(new Error(`${route} timed out after ${timeoutMs} ms`)));
    request.on('error', reject);
    request.end(payload);
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function percentile(values, percentileValue) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.ceil((percentileValue / 100) * sorted.length) - 1);
  return Number(sorted[index].toFixed(3));
}

function isModelPredictionSource(source) {
  return typeof source === 'string' && source !== 'formula' && source !== 'blocked';
}

function startMemorySampler(pid, samplerPath) {
  if (process.platform !== 'win32') throw new Error('This installed-state D5 collector currently supports Windows only.');
  const script = [
    'param([int]$TargetPid)',
    '$ErrorActionPreference = "SilentlyContinue"',
    'while ($true) {',
    '  $target = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue',
    '  if ($null -eq $target) { break }',
    '  [ordered]@{ timestamp_utc = [DateTime]::UtcNow.ToString("o"); working_set_bytes = [long]$target.WorkingSet64; private_bytes = [long]$target.PrivateMemorySize64 } | ConvertTo-Json -Compress',
    '  Start-Sleep -Milliseconds 200',
    '}',
  ].join('\r\n');
  fs.writeFileSync(samplerPath, script, 'utf8');
  const shell = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
  const sampler = spawn(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', samplerPath, String(pid)], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const result = { samples: [], output: '', failure: null, child: sampler };
  sampler.stdout.setEncoding('utf8');
  sampler.stdout.on('data', chunk => {
    result.output += chunk;
    const lines = result.output.split(/\r?\n/);
    result.output = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try { result.samples.push(JSON.parse(line)); } catch (_) { /* ignore PowerShell startup text */ }
    }
  });
  sampler.once('error', error => { result.failure = error; });
  return result;
}

async function stopProcess(child, timeoutMs = 5000) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    new Promise(resolve => child.once('exit', resolve)),
    sleep(timeoutMs),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

function makeSamples(count) {
  return Array.from({ length: count }, (_, i) => {
    const temp = 100 + (i % 20) * 2;
    const pressure = 250 + (i % 16) * 6;
    const flow = 90 + (i % 10) * 2;
    const noise = ((i % 5) - 2) * 0.08;
    return {
      d5_temp: temp,
      d5_pressure: pressure,
      d5_flow: flow,
      d5_output: 0.6 * flow + 0.15 * temp - 0.02 * pressure + 12 + noise,
      _task_id: 680000 + i,
      _recorded_at: `2026-08-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`,
    };
  });
}

async function waitForReady(child, baseUrl, token, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Installed sidecar exited before readiness (exit ${child.exitCode}).`);
    try {
      last = await postJson(baseUrl, '/health', { process_code: PROCESS_CODE }, token, 3000);
      if (['ready', 'degraded', 'failed'].includes(last.service_state)) return last;
    } catch (_) { /* listener is still starting */ }
    await sleep(300);
  }
  throw new Error(`Installed sidecar did not become ready: ${JSON.stringify(last)}`);
}

async function waitForTrained(child, baseUrl, token, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Installed sidecar exited during training (exit ${child.exitCode}).`);
    last = await postJson(baseUrl, '/train_status', { process_code: PROCESS_CODE }, token, 10000);
    if (last.status === 'failed' || last.status === 'error') throw new Error(`Synthetic benchmark training failed: ${JSON.stringify(last)}`);
    if (last.status === 'done') return last;
    await sleep(250);
  }
  throw new Error(`Synthetic benchmark training exceeded ${timeoutMs} ms: ${JSON.stringify(last)}`);
}

async function run() {
  if (process.platform !== 'win32') throw new Error('D5 measures an installed Windows package; run this script on Windows.');
  const args = parseArgs(process.argv.slice(2));
  const installRoot = path.resolve(args['install-root'] || '');
  if (!args['install-root']) throw new Error('Usage: npm run perf:ml-efficiency -- --install-root "<installed CogniG directory>" [--out <receipt.json>] [--keep-temp]');
  const releaseRoot = path.join(installRoot, 'resources', 'cognig-ml-release');
  const sidecarPath = path.join(releaseRoot, 'ml_server', 'ml_server.exe');
  const bundledModelsPath = path.join(releaseRoot, 'ml_models');
  const appAsarPath = path.join(installRoot, 'resources', 'app.asar');
  if (!fs.existsSync(sidecarPath)) throw new Error(`Installed ML sidecar is missing: ${sidecarPath}`);
  if (!fs.existsSync(bundledModelsPath)) throw new Error(`Bundled model directory is missing: ${bundledModelsPath}`);
  const modelMetaPath = path.join(bundledModelsPath, PROCESS_CODE, 'model_meta.json');
  if (!fs.existsSync(modelMetaPath)) throw new Error(`No bundled ${PROCESS_CODE} model metadata: ${modelMetaPath}`);

  const warmupCount = Number(args.warmup || DEFAULT_WARMUP);
  const predictionCount = Number(args.predictions || DEFAULT_PREDICTIONS);
  const trainingSampleCount = Number(args.samples || DEFAULT_TRAINING_SAMPLES);
  if (!Number.isInteger(warmupCount) || warmupCount < 1 || warmupCount > 100) throw new Error('--warmup must be 1..100');
  if (!Number.isInteger(predictionCount) || predictionCount < 10 || predictionCount > 10000) throw new Error('--predictions must be 10..10000');
  if (!Number.isInteger(trainingSampleCount) || trainingSampleCount < 20 || trainingSampleCount > 5000) throw new Error('--samples must be 20..5000');

  const bundledModels = hashTree(bundledModelsPath);
  const metadata = JSON.parse(fs.readFileSync(modelMetaPath, 'utf8'));
  const featureCols = Array.isArray(metadata.feature_cols) ? metadata.feature_cols : [];
  if (featureCols.length === 0) throw new Error(`Bundled model metadata has no feature_cols: ${modelMetaPath}`);
  const featureValues = Object.fromEntries(featureCols.map((field, index) => {
    const value = metadata.feature_medians && metadata.feature_medians[field];
    return [field, Number.isFinite(Number(value)) ? Number(value) : index + 1];
  }));

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v68-d5-'));
  const isolatedModelRoot = path.join(tempRoot, 'models');
  try {
    copyTreeWithoutLinks(bundledModelsPath, isolatedModelRoot);
  } catch (error) {
    const tempPrefix = path.resolve(os.tmpdir()) + path.sep;
    const resolvedTemp = path.resolve(tempRoot);
    if (resolvedTemp.startsWith(tempPrefix) && path.basename(resolvedTemp).startsWith('cognig-v68-d5-')) {
      fs.rmSync(resolvedTemp, { recursive: true, force: true });
    }
    throw error;
  }
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const token = crypto.randomBytes(32).toString('hex');
  const environment = {
    ...process.env,
    ML_PORT: String(port),
    ML_AUTH_TOKEN: token,
    ML_MODEL_DIR: isolatedModelRoot,
    ML_PARENT_PID: '0',
    PYTHONUTF8: '1',
  };
  const startedAt = new Date().toISOString();
  const launchStarted = performance.now();
  let sidecar = null;
  let sampler = null;
  let outPath = args.out ? path.resolve(args.out) : null;
  let logTail = '';
  const receipt = {
    schema: 'cognig.ml_efficiency_benchmark.v1',
    status: 'running',
    started_at: startedAt,
    scope: 'Installed packaged ML sidecar, locally looped back on 127.0.0.1; bundled model copied into an isolated temporary ML_MODEL_DIR; synthetic training samples; no cloud/provider calls.',
    host: {
      platform: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      cpu_model: os.cpus()[0] && os.cpus()[0].model,
      logical_cpu_count: os.cpus().length,
      total_memory_bytes: os.totalmem(),
    },
    install: {
      root: installRoot,
      sidecar_path: sidecarPath,
      sidecar_sha256: sha256File(sidecarPath),
      app_asar_sha256: fs.existsSync(appAsarPath) ? sha256File(appAsarPath) : null,
      bundled_model_source: bundledModelsPath,
      bundled_model_tree_sha256: bundledModels.sha256,
      bundled_model_file_count: bundledModels.file_count,
      bundled_model_bytes: bundledModels.total_bytes,
      process_code: PROCESS_CODE,
      bundled_model_trained_at: metadata.trained_at || null,
      bundled_model_sample_count: metadata.sample_count || null,
      feature_count: featureCols.length,
      target_count: Array.isArray(metadata.target_cols) ? metadata.target_cols.length : null,
    },
    method: {
      loopback_host: '127.0.0.1',
      model_writes_isolated: true,
      prediction_warmup_requests: warmupCount,
      prediction_measured_requests: predictionCount,
      training_samples: trainingSampleCount,
      training_model_type: 'xgboost',
      training_hyperparameter_search: false,
      training_timer: 'POST /train accepted until /train_status reports done; includes the sidecar training work and artifact writes, excludes process startup and dependency prewarm.',
      memory_sampler_interval_ms: 200,
      memory_fields: ['working_set_bytes', 'private_bytes'],
      prediction_context: 'Synthetic benchmark model center point, sent in task_context.raw_material after the measured training run.',
    },
    measurements: {},
    limitations: [
      'Bundled model inference is a package-level latency measurement, not production qualification or recommendation acceptance.',
      'Synthetic training duration uses the stated fixture size and configuration; it is not a plant-data training estimate.',
      'Memory is the isolated sidecar process Working Set and Private Bytes, sampled every 200 ms; brief peaks between samples may be missed.',
    ],
    cleanup: { isolated_model_dir: isolatedModelRoot, completed: false },
  };

  try {
    sidecar = spawn(sidecarPath, [], {
      cwd: path.dirname(sidecarPath),
      env: environment,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [sidecar.stdout, sidecar.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', chunk => {
        logTail = (logTail + chunk).slice(-12000);
      });
    }
    sampler = startMemorySampler(sidecar.pid, path.join(tempRoot, 'sample-memory.ps1'));
    const health = await waitForReady(sidecar, baseUrl, token, 180000);
    if (health.ml_available !== true) throw new Error(`Installed sidecar reports ML unavailable: ${JSON.stringify(health)}`);
    if (health.model_loaded !== true || health.capabilities?.model !== true) {
      throw new Error(`Bundled model did not load in isolated copy: ${JSON.stringify(health)}`);
    }
    receipt.install.sidecar_health = {
      service_state: health.service_state,
      ml_available: health.ml_available,
      model_loaded: health.model_loaded,
      capabilities: health.capabilities || null,
    };
    receipt.measurements.sidecar_startup_ms = Number((performance.now() - launchStarted).toFixed(3));

    const bundledPredictionBody = {
      process_code: PROCESS_CODE,
      task_context: {
        process_code: PROCESS_CODE,
        raw_material: featureValues,
        window_feature_schema: metadata.window_feature_schema || null,
        data_quality: { flags: [] },
      },
    };
    const bundledPreflightResponse = await postJson(baseUrl, '/predict', bundledPredictionBody, token, 60000);
    const bundledPreflight = JSON.parse(bundledPreflightResponse.prediction_json || '{}');
    receipt.measurements.bundled_model_preflight = {
      source: bundledPreflight.source || 'unknown',
      blocked: bundledPreflightResponse.blocked === true || bundledPreflight.source === 'blocked',
      blocked_code: bundledPreflightResponse.blocked_code || null,
      error: bundledPreflight.error || bundledPreflightResponse.error || null,
      feature_alignment: bundledPreflightResponse.feature_alignment || null,
    };

    const schema = await postJson(baseUrl, '/set_schema', {
      process_code: PROCESS_CODE,
      feature_cols: FEATURES,
      label_cols: [TARGET],
      model_type: 'xgboost',
      hyperparam_search: false,
      validation_mode: 'random_kfold',
      validation_folds: 5,
    }, token);
    if (schema.ok !== true) throw new Error(`Could not configure isolated synthetic training: ${JSON.stringify(schema)}`);
    const samples = makeSamples(trainingSampleCount);
    const trainingStarted = performance.now();
    const accepted = await postJson(baseUrl, '/train', {
      process_code: PROCESS_CODE,
      samples,
      replace_pool: true,
    }, token, 60000);
    if (accepted.ok === false) throw new Error(`Isolated training request was rejected: ${JSON.stringify(accepted)}`);
    const trained = await waitForTrained(sidecar, baseUrl, token, 300000);
    receipt.measurements.training = {
      status: trained.status,
      model_type: trained.model_type || 'xgboost',
      samples: trainingSampleCount,
      elapsed_ms: Number((performance.now() - trainingStarted).toFixed(3)),
      metric_target_count: Object.keys(trained.metrics || {}).length,
      model_loaded_after_training: trained.model_loaded === true,
      hyperparameter_search: false,
      validation_mode: 'random_kfold (performance fixture only; not qualification evidence)',
    };

    const predictionBody = {
      process_code: PROCESS_CODE,
      task_context: {
        process_code: PROCESS_CODE,
        raw_material: { d5_temp: 120, d5_pressure: 300, d5_flow: 100 },
        data_quality: { flags: [] },
      },
    };
    for (let i = 0; i < warmupCount; i += 1) {
      const response = await postJson(baseUrl, '/predict', predictionBody, token, 60000);
      const prediction = JSON.parse(response.prediction_json || '{}');
      if (!isModelPredictionSource(prediction.source)) throw new Error(`Warm-up ${i + 1} did not use the benchmark-trained ML model: ${prediction.source || 'unknown'}`);
    }
    const latencies = [];
    let measuredModelSource = null;
    for (let i = 0; i < predictionCount; i += 1) {
      const start = performance.now();
      const response = await postJson(baseUrl, '/predict', predictionBody, token, 60000);
      const elapsed = performance.now() - start;
      const prediction = JSON.parse(response.prediction_json || '{}');
      if (!isModelPredictionSource(prediction.source)) throw new Error(`Measured prediction ${i + 1} did not use the benchmark-trained ML model: ${prediction.source || 'unknown'}`);
      latencies.push(elapsed);
      measuredModelSource = prediction.source;
    }
    receipt.measurements.prediction = {
      source: 'isolated_synthetic_training_fixture',
      model_source_label: measuredModelSource,
      requests: latencies.length,
      unit: 'ms',
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      min: Number(Math.min(...latencies).toFixed(3)),
      max: Number(Math.max(...latencies).toFixed(3)),
      percentile_method: 'nearest-rank, ceil(p*n)-1, sorted HTTP round-trip latencies',
    };

    const memorySamples = sampler.samples;
    if (sampler.failure) throw sampler.failure;
    if (!memorySamples.length) throw new Error('PowerShell memory sampler returned no sidecar samples.');
    const peak = key => Math.max(...memorySamples.map(sample => Number(sample[key]) || 0));
    receipt.measurements.sidecar_memory = {
      sample_count: memorySamples.length,
      sampling_interval_ms: 200,
      peak_working_set_bytes: peak('working_set_bytes'),
      peak_working_set_mib: Number((peak('working_set_bytes') / 1024 / 1024).toFixed(3)),
      peak_private_bytes: peak('private_bytes'),
      peak_private_mib: Number((peak('private_bytes') / 1024 / 1024).toFixed(3)),
      first_sample: memorySamples[0],
      last_sample: memorySamples[memorySamples.length - 1],
    };
    receipt.status = 'measured';
    receipt.finished_at = new Date().toISOString();
    receipt.sidecar_log_tail = logTail;
  } catch (error) {
    receipt.status = 'failed';
    receipt.finished_at = new Date().toISOString();
    receipt.error = error instanceof Error ? error.message : String(error);
    receipt.sidecar_log_tail = logTail;
  } finally {
    await stopProcess(sidecar);
    if (sampler && sampler.child && sampler.child.exitCode === null) {
      await stopProcess(sampler.child, 2000);
    }
    if (args['keep-temp']) {
      receipt.cleanup.completed = false;
      receipt.cleanup.retained_for_diagnostics = true;
    } else {
      const tempPrefix = path.resolve(os.tmpdir()) + path.sep;
      const resolvedTemp = path.resolve(tempRoot);
      if (!resolvedTemp.startsWith(tempPrefix) || !path.basename(resolvedTemp).startsWith('cognig-v68-d5-')) {
        throw new Error(`Refusing to remove unexpected D5 temporary path: ${resolvedTemp}`);
      }
      fs.rmSync(resolvedTemp, { recursive: true, force: true });
      receipt.cleanup.completed = true;
    }
  }

  if (!outPath) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    outPath = path.resolve(__dirname, '..', 'docs', 'V6.8', '取证', `D5-ML效率-${stamp}.json`);
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify({ status: receipt.status, receipt: outPath, measurements: receipt.measurements, cleanup: receipt.cleanup }, null, 2)}\n`);
  if (receipt.status !== 'measured') process.exitCode = 1;
}

run().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
