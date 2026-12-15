/* V6.2 H5 TC62-UQ online integration: authoritative AD + four-mode output. */
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const ML_ROOT = path.join(ROOT, 'ml');
const PYTHON = path.join(ML_ROOT, '.venv', 'Scripts', 'python.exe');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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

async function post(url, route, body) {
  const response = await fetch(`${url}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(120000),
  });
  return response.json();
}

async function waitReady(child, url) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`ML server exited: ${child.exitCode}`);
    try {
      const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) });
      const health = await response.json();
      if (response.ok && ['ready', 'degraded', 'failed'].includes(health.service_state)) return health;
    } catch (_) { /* server is still starting */ }
    await sleep(300);
  }
  throw new Error('ML server did not become ready');
}

async function waitTrained(url) {
  const deadline = Date.now() + 240000;
  while (Date.now() < deadline) {
    const status = await post(url, '/train_status', { process_code: 'H5UQ' });
    if (status.model_loaded === true || status.status === 'done' || status.status === 'ready') return status;
    if (status.status === 'error' || status.status === 'failed') throw new Error(JSON.stringify(status));
    await sleep(500);
  }
  throw new Error('H5 training timeout');
}

function samples() {
  const rows = [];
  for (let i = 0; i < 80; i += 1) {
    const temp = 100 + (i % 20) * 2;
    const press = 250 + (i % 16) * 6;
    const flow = 90 + (i % 10) * 2;
    rows.push({ h5_temp: temp, h5_press: press, h5_flow: flow,
      h5_out: 0.6 * flow + 0.15 * temp - 0.02 * press + 12 + ((i % 5) - 2) * 0.08,
      _task_id: 50000 + i, _recorded_at: `2026-07-${String((i % 20) + 1).padStart(2, '0')}T00:00:00Z` });
  }
  return rows;
}

function context(values) {
  return { process_code: 'H5UQ', task_context: {
    process_code: 'H5UQ', raw_material: values, data_quality: { flags: [] },
  } };
}

async function main() {
  assert.ok(fs.existsSync(PYTHON), `Python environment missing: ${PYTHON}`);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v62-h5-uq-'));
  const modelDir = path.join(tempDir, 'models');
  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, ML_MODEL_DIR: modelDir, ML_PORT: String(port), ML_AUTH_TOKEN: '' };
  delete env.ML_PARENT_PID;
  let child;
  try {
    child = spawn(PYTHON, ['server.py'], { cwd: ML_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => process.stdout.write(`[H5 ML] ${chunk}`));
    child.stderr.on('data', chunk => process.stderr.write(`[H5 ML] ${chunk}`));
    const health = await waitReady(child, url);
    assert.strictEqual(health.ml_available, true);
    // A fresh synthetic process starts at revision 1. Both writes must acknowledge it.
    const config = { process_code: 'H5UQ', config_revision: 1 };
    function checkAck(route, result) {
      assert.strictEqual(result?.ok, true, `${route}: ${result?.code || result?.error || 'missing ACK'}`);
      assert.strictEqual(result.process_code, config.process_code, `${route}: wrong process`);
      assert.strictEqual(result.config_revision, config.config_revision, `${route}: wrong revision`);
    }
    const schema = await post(url, '/set_schema', {
      ...config, feature_cols: ['h5_temp', 'h5_press', 'h5_flow'],
      label_cols: ['h5_out'], model_type: 'xgboost', hyperparam_search: false,
      validation_mode: 'random_kfold', validation_folds: 4,
    });
    checkAck('/set_schema', schema);
    const trained = await post(url, '/train', { ...config, samples: samples(), replace_pool: true });
    checkAck('/train', trained);
    await waitTrained(url);

    const inDomain = await post(url, '/predict', context({ h5_temp: 120, h5_press: 300, h5_flow: 100 }));
    const inParsed = JSON.parse(inDomain.prediction_json);
    assert.ok(inDomain.uncertainty && inDomain.applicability_domain, 'H5 evidence must be top-level visible');
    assert.ok(['PREDICT', 'DEGRADED'].includes(inDomain.uncertainty_decision),
      `domain point unexpectedly refused: ${JSON.stringify(inDomain.uncertainty)}`);
    assert.strictEqual(inParsed.uncertainty_decision, inDomain.uncertainty_decision);
    console.log(`  PASS TC62-UQ-ONLINE-001 domain mode=${inDomain.uncertainty_decision} AD=${inDomain.applicability_domain.level}`);

    const far = await post(url, '/predict', context({ h5_temp: 400, h5_press: 1200, h5_flow: 5 }));
    const farParsed = JSON.parse(far.prediction_json);
    assert.strictEqual(far.uncertainty_decision, 'ABSTAIN');
    assert.strictEqual(far.abstained, true);
    assert.strictEqual(farParsed.predictions.length, 0);
    assert.ok((far.abstain_reasons || []).some(code => code === 'OUT_OF_DOMAIN'));
    console.log(`  PASS TC62-UQ-ONLINE-002 far OOD -> ABSTAIN reasons=${far.abstain_reasons.join(',')}`);

    const missing = await post(url, '/predict', context({ h5_temp: 120 }));
    assert.strictEqual(missing.uncertainty_decision, 'ABSTAIN');
    assert.strictEqual(missing.abstained, true);
    assert.ok((missing.abstain_reasons || []).includes('KEY_FEATURES_MISSING'));
    console.log(`  PASS TC62-UQ-ONLINE-003 1/3 features -> ABSTAIN reasons=${missing.abstain_reasons.join(',')}`);
    console.log('V6.2 H5 UQ online passed: 3/3');
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      for (let i = 0; i < 20 && child.exitCode === null; i += 1) await sleep(100);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
