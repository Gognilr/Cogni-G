'use strict';
// 串行独占运行，禁止与 build / npm test / verify 并发。无论红门是否符合预期，finally 恢复原字节。
const fs = require('fs'), path = require('path'), cp = require('child_process'), assert = require('assert');
const root = path.resolve(__dirname, '../../..');
const ts = require(path.join(root, 'node_modules/typescript'));
const dir = 'E:/CogniG-scratch/v69-g10-root-20261016';
const base = '56b710d';
fs.mkdirSync(dir, { recursive: true });
const original = file => cp.execFileSync('git', ['show', base + ':' + file], { cwd: root });
const invoke = (name, exe, args, assertion) => {
  const result = cp.spawnSync('env', ['-u', 'NODE_ENV', exe, ...args], {
    cwd: root, env: { ...process.env, TEMP: dir, TMP: dir }, encoding: 'utf8', timeout: 90000,
  });
  const log = (result.stdout || '') + (result.stderr || '');
  fs.writeFileSync(path.join(dir, name + '.log'), log);
  fs.writeFileSync(path.join(dir, name + '.exit'), String(result.status) + '\n');
  assert.strictEqual(result.status, 1, name + ' 必须得到 exit 1');
  assert.ok(log.includes('FAIL ' + assertion), name + ' 未命中指定的业务断言');
  console.log(name + ' exit=1 FAIL ' + assertion);
};
const compiled = path.join(root, 'dist/services/lab-report-service.js');
const compiledBackup = fs.readFileSync(compiled);
try {
  fs.writeFileSync(compiled, ts.transpileModule(original('src/services/lab-report-service.ts').toString('utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText);
  invoke('rollback-report', path.join(root, 'node_modules/electron/dist/electron.exe'),
    ['--no-sandbox', 'test/v69-g10-lab-canonical.js'], 'G10_REPORT_VISIBLE_IN_CANONICAL_WITH_PROCESS_AND_RAW');
} finally { fs.writeFileSync(compiled, compiledBackup); }
const service = path.join(root, 'src/services/mapping-revision-service.ts');
const repository = path.join(root, 'src/repositories/mapping-revision-repository.ts');
const serviceBackup = fs.readFileSync(service), repositoryBackup = fs.readFileSync(repository);
try {
  fs.writeFileSync(service, original('src/services/mapping-revision-service.ts'));
  fs.writeFileSync(repository, original('src/repositories/mapping-revision-repository.ts'));
  invoke('rollback-backfill', process.execPath, ['test/v69-g10-product-paths.js'], 'G10_MAPPING_BACKFILL_USES_PERSISTENT_REBIND');
} finally {
  fs.writeFileSync(service, serviceBackup);
  fs.writeFileSync(repository, repositoryBackup);
}
console.log('G10_ROLLBACKS_RESTORED');
