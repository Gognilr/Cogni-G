/* V5.6 R2：派生重放必须创建新运行/manifest，不能覆盖历史证据。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const service = read('src', 'services', 'whatif-service.ts');
assert.match(service, /async replaySavedRun\(/, 'What-if 服务必须提供派生重放');
assert.match(service, /来源运行清单仅有摘要，不可完整重放/, '无 payload 的历史 manifest 必须 fail-closed');
assert.match(service, /sourceManifestId: manifestId/, '新 manifest 必须回链 source_manifest_id');
assert.match(service, /INSERT INTO whatif_runs/, '派生重放必须创建新的 whatif run');

const ipc = read('src', 'main', 'ipc', 'econ.ts');
assert.match(ipc, /econ:replayWhatif/, '主进程必须暴露受 token 保护的派生重放 IPC');
assert.match(ipc, /requireEconToken\(token\)/, '派生重放为写操作，必须校验 econ token');

const page = read('src', 'renderer', 'pages', 'page-economics-center.js');
assert.match(page, /派生重放上次签封运行/, 'What-if 页面必须提供派生重放入口');
assert.match(page, /历史记录未被覆盖/, '页面必须明确旧运行只读');

console.log('V5.6 R2 derived replay static contract checks passed');
