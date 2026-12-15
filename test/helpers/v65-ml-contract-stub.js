'use strict';

const http = require('http');

/**
 * V6.5 隔离数据门的本机 ML HTTP 合约桩。
 * 它只替代外部 Python 进程，不替代 Electron 内的准入、冻结、收据和配对服务。
 */
async function startV65MlContractStub() {
  const schemas = new Map();
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk.toString(); });
    request.on('end', () => {
      let payload = {};
      try { payload = body ? JSON.parse(body) : {}; } catch { /* 由响应统一返回错误 */ }
      response.setHeader('Content-Type', 'application/json');
      if (request.url === '/health' || request.url === '/train_status') {
        response.statusCode = 200;
        response.end(JSON.stringify({
          status: 'ok', service_state: 'ready', readiness_code: 'TEST_CONTRACT_STUB',
          readiness_message: 'V6.5 isolated HTTP contract stub', retryable: false,
          ml_available: true, model_loaded: true,
        }));
        return;
      }
      const { process_code: pc, config_revision: revision } = payload || {};
      const reject = code => {
        response.statusCode = 400;
        response.end(JSON.stringify({ok:false, code, error:code}));
      };
      if (request.method === 'POST' && (request.url === '/set_schema' || request.url === '/train')) {
        if (typeof pc !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(pc) ||
            /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(pc)) return reject('PROCESS_CODE_INVALID');
        if (!Number.isSafeInteger(revision) || revision < 1) return reject('TRAINING_CONFIG_REVISION_REQUIRED');
      }
      // V6.7 J29：入池前会先声明特征/标签列（真实侧车的 /set_schema）。
      // 桩要跟着真实合约走，否则"产品补了一步"会被桩判成 404，看起来像产品坏了。
      if (request.url === '/set_schema' && request.method === 'POST') {
        const featureCols = Array.isArray(payload.feature_cols) ? payload.feature_cols : [];
        const labelCols = Array.isArray(payload.label_cols) ? payload.label_cols : [];
        response.statusCode = 200;
        schemas.set(pc, revision);
        response.end(JSON.stringify({ ok: true, process_code: pc, config_revision: revision,
          feature_count: featureCols.length, label_count: labelCols.length }));
        return;
      }
      if (request.url === '/train' && request.method === 'POST') {
        if (schemas.get(pc) !== revision) return reject('TRAINING_CONFIG_REVISION_MISMATCH');
        const samples = Array.isArray(payload.samples) ? payload.samples : [];
        response.statusCode = 200;
        response.end(JSON.stringify({ ok: true, added: samples.length, total: samples.length }));
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ ok: false, error: 'V65_TEST_STUB_ROUTE_NOT_FOUND' }));
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('V6.5 ML contract stub 未取得临时端口');
  process.env.NODE_ENV = 'test';
  process.env.COGNIPLANT_TEST_ML_SERVICE_URL = `http://127.0.0.1:${address.port}`;
  return {
    url: process.env.COGNIPLANT_TEST_ML_SERVICE_URL,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

module.exports = { startV65MlContractStub };
