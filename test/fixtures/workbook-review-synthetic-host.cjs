'use strict';
// Synthetic workbooks only. Exercises the original real Worker semantics, NOT Windows Job acceptance.
const { Worker } = require('node:worker_threads');
const { assertZipBudget } = require('../../dist/services/safe-xlsx-ingestion-service');
const { REVIEW_BUDGET } = require('../../dist/services/workbook-review-limits');
module.exports = {
  ready() {},
  parse({ load, signal, review, sheet }) {
    const { buffer } = load();
    assertZipBudget(buffer);
    const worker = new Worker(require.resolve('../../dist/services/xlsx-parse-worker'), {
      workerData: { buffer, review, limits: REVIEW_BUDGET,
        selection: review === 'sheets' ? { kind: 'first' } : { kind: 'index', index: sheet } },
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    return new Promise((resolve, reject) => {
      const abort = () => reject(Object.assign(Error('cancelled'), { errorCode: 'REVIEW_CANCELLED' }));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(Error('no reply')));
      worker.once('exit', () => signal.removeEventListener('abort', abort));
    }).finally(() => worker.terminate());
  },
};
