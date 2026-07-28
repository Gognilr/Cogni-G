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
const getTrainStatusBody = bridge.slice(bridge.indexOf('async getTrainStatus'), bridge.indexOf('async waitForTrainStatusReady'));
assert.doesNotMatch(getTrainStatusBody, /while\s*\(/, '常规状态查询不得等待预热完成');
assert.match(ipc, /readiness_code: health\.readiness_code/);
assert.match(app, /h\.state === 'alive' \|\| h\.state === 'warming'/);
assert.match(monitor, /服务初始化中，请稍候/);

console.log('P0-C 冷启动契约：PASS');
