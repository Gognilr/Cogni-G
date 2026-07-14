#!/usr/bin/env node
/* V5.7 A1：关键闭环 IPC DTO / 错误契约门。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  CRITICAL_RENDERER_CONTRACTS,
  analyzeProject,
} = require('../scripts/ipc-contract-check');

const ROOT = path.resolve(__dirname, '..');
const PRELOAD = 'src/main/preload.ts';
const preloadSource = fs.readFileSync(path.join(ROOT, PRELOAD), 'utf8');
const contextSource = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc-context.ts'), 'utf8');
const criticalApis = [
  'workflow.submitExecutionFeedback',
  'experiment.startTrainingJob',
  'experiment.syncTrainingJob',
  'modelRegistry.registerCandidate',
  'modelRegistry.validate',
  'modelRegistry.approve',
  'modelRegistry.activate',
  'modelRegistry.rollback',
];

const current = analyzeProject({ root: ROOT, today: '2026-07-15' });
assert.strictEqual(current.ok, true, current.errors.map(item => `${item.code}: ${item.message}`).join('\n'));
assert.match(contextSource, /actor\(\): IpcActor/, 'IpcContext 必须提供主进程会话派生的可信操作者快照');
assert.match(contextSource, /name: _currentUser\.display_name \|\| _currentUser\.username/, '可信操作者展示名必须由主进程会话派生');
for (const api of criticalApis) {
  const contract = CRITICAL_RENDERER_CONTRACTS.find(item => item.api === api);
  assert.ok(contract, `${api} 必须被列为关键 IpcResult 契约`);
  const preload = current.contracts.preload.find(item => item.api === api);
  const handler = preload && current.contracts.handlers.find(item => item.channel === preload.channel);
  const consumers = current.contracts.rendererCalls.filter(item => item.api === api);
  assert.ok(preload && handler, `${api} 必须具备 preload/handler 三层链路`);
  assert.strictEqual(handler.returnMode, 'ipc_result', `${api} handler 必须返回 IpcResult`);
  assert.ok(consumers.some(item => item.resultMode === 'ipc_result'), `${api} 页面必须显式解包或检查 IpcResult`);
  assert.ok(!contract.params.some(name => /operatorName|ownerName|actorName/i.test(name)), `${api} 不得把渲染进程操作者名作为可信身份参数`);
}

// 反例：startTrainingJob 将 capability token 从 preload 转发链中移除时，门禁必须失败。
const tokenDropped = preloadSource.replace(
  "startTrainingJob: (jobId: number, config: { feature_field_codes: string[]; target_field_codes: string[]; model_type?: string }, token: string) => ipcRenderer.invoke('experiment:startTrainingJob', jobId, config, token)",
  "startTrainingJob: (jobId: number, config: { feature_field_codes: string[]; target_field_codes: string[]; model_type?: string }, token: string) => ipcRenderer.invoke('experiment:startTrainingJob', jobId, config)",
);
assert.notStrictEqual(tokenDropped, preloadSource, '测试夹具必须能模拟 token 转发丢失');
const broken = analyzeProject({
  root: ROOT,
  today: '2026-07-15',
  sourceOverrides: { [PRELOAD]: tokenDropped },
});
assert.ok(broken.errors.some(item => item.code === 'PRELOAD_PARAM_MAPPING_MISMATCH' || item.code === 'HANDLER_ARITY_MISMATCH' || item.code === 'CRITICAL_FORWARDING_MISMATCH'), 'token 转发丢失必须被契约门阻断');

console.log('V5.7 A1 IPC DTO/error contract tests passed');
