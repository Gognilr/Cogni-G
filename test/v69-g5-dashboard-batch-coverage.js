'use strict';

const assert = require('assert');
const { loadRenderer } = require('./helpers/renderer-vm');

const env = loadRenderer(['src/renderer/pages/page-dashboard.js']);
const model = env.window.dashEngineCardModel({
  phase: 'NOT_STARTED', paired_sample_count: 6, paired_batch_count: 2,
  confirmed_production_batch_count: 9, import_data_group_count: 4,
});
const rendered = model.lines.join('\n');
assert.match(rendered, /生产合格训练样本 6 条/);
assert.match(rendered, /合格样本覆盖生产批次 2 个/);
assert.match(rendered, /已确认生产批次 9 个/);
assert.notStrictEqual(2, 9, 'fixture must distinguish paired coverage from all confirmed batches');
console.log('PASS G5_DASHBOARD_PAIRED_BATCH_COVERAGE_DISTINCT');
