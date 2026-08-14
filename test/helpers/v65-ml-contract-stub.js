'use strict';

const http = require('http');

/**
 * V6.5 隔离数据门的本机 ML HTTP 合约桩。
 * 它只替代外部 Python 进程，不替代 Electron 内的准入、冻结、收据和配对服务。
 */
async function startV65MlContractStub() {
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
      if (request.url === '/train' && request.method === 'POST') {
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
