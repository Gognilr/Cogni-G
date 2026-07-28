/* eslint-disable no-console */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');
const { resolveDiagnosticOutput } = require('../scripts/diagnostic-output');

const ROOT = path.resolve(__dirname, '..');

function loadDeferSync() {
  const source = fs.readFileSync(path.join(ROOT, 'src/main/defer-sync.ts'), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports, setImmediate });
  return module.exports.deferSync;
}

async function testDeferSync() {
  const deferSync = loadDeferSync();
  const order = [];
  const pending = deferSync(() => {
    order.push('callback');
    return 42;
  });
  order.push('caller');
  assert.deepStrictEqual(order, ['caller'], '同步查询不得在当前 IPC 调用栈执行');
  assert.strictEqual(await pending, 42);
  assert.deepStrictEqual(order, ['caller', 'callback']);
  await assert.rejects(deferSync(() => { throw new Error('expected'); }), /expected/);
}

function testIpcNaming() {
  const context = fs.readFileSync(path.join(ROOT, 'src/main/ipc-context.ts'), 'utf8');
  const processIpc = fs.readFileSync(path.join(ROOT, 'src/main/ipc/process.ts'), 'utf8');
  const auditIpc = fs.readFileSync(path.join(ROOT, 'src/main/ipc/audit.ts'), 'utf8');
  assert.ok(!context.includes('runBackground'), '误导性 runBackground 名称必须移除');
  assert.match(context, /deferSync/);
  assert.match(processIpc, /ctx\.deferSync/);
  assert.match(auditIpc, /ctx\.deferSync/);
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

(async () => {
  testIpcNaming();
  testDiagnosticOutput();
  await testDeferSync();
  console.log('P2/P3 boundary tests passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
