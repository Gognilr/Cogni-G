'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), assert = require('assert');
const root = 'E:/GitHub/Cogni-G', out = root + '/docs/V6.8/取证/运行产物/OBS5-装机-20261015';
const asar = require(root + '/node_modules/@electron/asar');
const hash = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const resources = root + '/release/win-unpacked/resources';
const sidecar = resources + '/cognig-ml-release/ml_server/ml_server.exe';
assert.strictEqual(hash(sidecar), hash(root + '/ml/dist/ml_server/ml_server.exe'), '包内侧车必须与仓库冻结产物一致');
assert.strictEqual(hash(resources + '/seed-db/chemical-decision.db'), 'ad4a7b56f946eaad36accdee368c51a1b99985134cc6432c4b44b70772fdf1ba', '随包语料须与上一包同字节');
assert.deepStrictEqual(fs.readdirSync(resources + '/seed-db'), ['chemical-decision.db'], '仅主库随包');
const archive = resources + '/app.asar';
const files = ['dist/services/routing-lock.js', 'dist/services/external-model-call-service.js', 'dist/main/ipc/model.js',
  'src/renderer/pages/page-task-center.js', 'src/renderer/human-labels.js', 'src/renderer/locales/en.js'];
for (const f of files) assert.ok(asar.extractFile(archive, f.split('/').join(path.sep)).equals(fs.readFileSync(path.join(root, f))), '包内文件与仓库不一致：' + f);
let toolsAbsent = true;
try { asar.extractFile(archive, ['dist', 'tools', 'seed-factory', 'cli.js'].join(path.sep)); toolsAbsent = false; } catch { /* 不在包内即正确 */ }
assert.ok(toolsAbsent, '开发工具不得进包');
const installer = root + '/release/工智策 Setup 1.1.5.exe';
const { execSync } = require('child_process');
const result = { installer, bytes: fs.statSync(installer).size, sha256: hash(installer), asar_sha256: hash(archive),
  ml_server_sha256: hash(sidecar), seed_sha256: hash(resources + '/seed-db/chemical-decision.db'),
  source_commit: execSync('git rev-parse HEAD', { cwd: root }).toString().trim(),
  files_verified: files, seed_factory_absent: true, unsigned_fieldtest_only: true };
fs.writeFileSync(out + '/package-validation.json', JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
