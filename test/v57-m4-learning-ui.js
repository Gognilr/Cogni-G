'use strict';

/* V5.7 M4：学习链 UI 必须调用已暴露 IPC，而非只渲染静态状态卡。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-doe-center.js'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'src', 'main', 'preload.ts'), 'utf8');
const handlers = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'experiment.ts'), 'utf8');
const registryHandlers = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'model-registry.ts'), 'utf8');

[
  'reviewMeasurement', 'createFeedbackCandidate', 'decideFeedbackCandidate', 'stageTrainingCandidate',
  'createTrainingJob', 'validateTrainingJob', 'startTrainingJob', 'syncTrainingJob', 'trainingState',
].forEach((method) => {
  assert(page.includes(`window.api.experiment.${method}`), `M4 renderer must call experiment.${method}`);
  assert(preload.includes(`${method}:`), `preload must expose experiment.${method}`);
  assert(handlers.includes(`experiment:${method}`), `main IPC must register experiment:${method}`);
});

['registerCandidate', 'validate', 'approve', 'activate', 'rollback'].forEach((method) => {
  assert(page.includes(`window.api.modelRegistry.${method}`), `M4 renderer must call modelRegistry.${method}`);
  assert(preload.includes(`${method}:`), `preload must expose modelRegistry.${method}`);
  assert(registryHandlers.includes(`modelRegistry:${method}`), `main IPC must register modelRegistry:${method}`);
});

assert(page.includes("acquireCapabilityToken('experiment.edit'"), 'experiment writes require experiment.edit token');
assert(page.includes("acquireCapabilityToken('experiment.train'"), 'real training requires experiment.train token');
assert(page.includes("'model.registry.approve'"), 'model approval must request approval token');
assert(page.includes("'model.registry.activate'"), 'activation/rollback must request activation token');
assert(page.includes("measurement.review_mode === 'independent'"), 'UI must distinguish independent review');
assert(page.includes("t('自复核')"), 'UI must disclose self review rather than mislabel it');
assert(page.includes("t('数据集验证不代表训练完成") || page.includes("t('尚未创建训练作业。数据集验证不代表训练完成，也不会产生模型版本。')"), 'UI must not present dataset validation as a trained model');

console.log('V5.7 M4 learning-chain UI contract regression passed');
