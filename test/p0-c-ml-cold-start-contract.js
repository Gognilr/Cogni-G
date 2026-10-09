'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const training = read('ml/engines/training.py');
const server = read('ml/server.py');
const bridge = read('src/services/ml-bridge-service.ts');
const ipc = read('src/main/ipc/ml.ts');
const app = read('src/renderer/app.js');
const monitor = read('src/renderer/pages/page-ml-monitor.js');

assert.match(training, /def get_status\(self\)[\s\S]*readiness = self\._readiness_snapshot\(\)/);
const getStatusBody = training.slice(training.indexOf('    def get_status(self)'), training.indexOf('    def get_model_card_evidence'));
assert.doesNotMatch(getStatusBody, /_try_import_ml|check_ml_available/, '状态查询不得触发重型导入');
assert.match(training, /target=self\.prewarm_dependencies/);
assert.match(server, /ThreadingHTTPServer[\s\S]*_training_engine\.prewarm_dependencies_async\(\)/);
assert.match(server, /'service_state': training_status\['service_state'\]/);

assert.match(bridge, /ML_COLD_START_BUDGET_MS = 240000/);
assert.match(bridge, /status\.service_state !== 'alive' && status\.service_state !== 'warming'/);
assert.match(bridge, /\[ML_COLD_START_TIMEOUT\]/);
assert.match(bridge, /async waitForTrainStatusReady/);
// H13：旧切片 [getTrainStatus, waitForTrainStatusReady) 在 J28/J36 之后把 trainingVersionFor 与
// awaitTrainingOutcome（本就该轮询、含 while）夹了进来，断言因此恒红（过时断言，非代码缺陷）。
// 改成只取 getTrainStatus 自身函数体（到下一个 2 空格缩进的 `}` 为止），语义不变：常规状态查询不得等待预热完成。
const gtsStart = bridge.indexOf('async getTrainStatus');
const gtsEnd = gtsStart + bridge.slice(gtsStart).search(/\r?\n  \}\r?\n/); // bridge 源是 CRLF，行尾要兼容
assert.ok(gtsStart > 0 && gtsEnd > gtsStart, '必须能切出 getTrainStatus 函数体');
const getTrainStatusBody = bridge.slice(gtsStart, gtsEnd);
assert.ok(getTrainStatusBody.includes("'/train_status'"), '切片必须确为 getTrainStatus 函数体（含 /train_status 调用）');
assert.doesNotMatch(getTrainStatusBody, /while\s*\(/, '常规状态查询不得等待预热完成');
assert.match(ipc, /readiness_code: health\.readiness_code/);
assert.match(app, /h\.state === 'alive' \|\| h\.state === 'warming'/);
assert.match(monitor, /服务初始化中，请稍候/);

console.log('P0-C 冷启动契约：PASS');
