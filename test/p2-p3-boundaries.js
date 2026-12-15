/* eslint-disable no-console */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveDiagnosticOutput } = require('../scripts/diagnostic-output');

const ROOT = path.resolve(__dirname, '..');

function testIpcNaming() {
  const context = fs.readFileSync(path.join(ROOT, 'src/main/ipc-context.ts'), 'utf8');
  const processIpc = fs.readFileSync(path.join(ROOT, 'src/main/ipc/process.ts'), 'utf8');
  const auditIpc = fs.readFileSync(path.join(ROOT, 'src/main/ipc/audit.ts'), 'utf8');
  const service = fs.readFileSync(path.join(ROOT, 'src/main/db-read-worker-service.ts'), 'utf8');
  const worker = fs.readFileSync(path.join(ROOT, 'src/main/db-read-worker.ts'), 'utf8');
  assert.ok(!context.includes('runBackground'), '误导性 runBackground 名称必须移除');
  assert.ok(!context.includes('deferSync'), 'setImmediate 包装的伪异步边界必须移除');
  assert.ok(processIpc.includes("ipcMain.handle('process:getHistoricalParamStats'"));
  assert.match(processIpc, /dbReadWorkerService\.getHistoricalParamStats/);
  assert.match(auditIpc, /dbReadWorkerService\.computeKAnonymity/);
  assert.match(service, /new Worker\(/);
  assert.match(service, /worker\.terminate\(\)/);
  assert.match(service, /DB_READ_WORKER_TIMEOUT/);
  assert.match(worker, /readonly:\s*true/);
  assert.match(worker, /db\.exec\('BEGIN'\)/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'src/main/defer-sync.ts')));
}

function testDiagnosticOutput() {
  const baseline = path.join(ROOT, 'docs', 'V5.2');
  const defaultOutput = resolveDiagnosticOutput([], { name: 'boundary-test', baselineDir: baseline });
  assert.ok(defaultOutput.outputDir.startsWith(path.join(os.tmpdir(), 'cogni-g-artifacts')));
  assert.notStrictEqual(defaultOutput.outputDir, baseline);

  const explicit = resolveDiagnosticOutput(['--output-dir=artifacts/p2-p3-test'], { name: 'boundary-test', baselineDir: baseline });
  assert.strictEqual(explicit.outputDir, path.resolve('artifacts/p2-p3-test'));

  assert.throws(
    () => resolveDiagnosticOutput(['--update-baseline'], { name: 'boundary-test', baselineDir: baseline }),
    /--reason/,
  );
  assert.throws(
    () => resolveDiagnosticOutput(['--update-baseline', '--reason=approved', '--output-dir=artifacts/out'], { name: 'boundary-test', baselineDir: baseline }),
    /--output-dir/,
  );
  const update = resolveDiagnosticOutput(['--update-baseline', '--reason=approved'], { name: 'boundary-test', baselineDir: baseline });
  assert.strictEqual(update.outputDir, path.resolve(baseline));
  assert.strictEqual(update.updateBaseline, true);
}

try {
  testIpcNaming();
  testDiagnosticOutput();
  console.log('P2/P3 boundary tests passed');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
