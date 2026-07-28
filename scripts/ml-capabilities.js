#!/usr/bin/env node
/**
 * ml-capabilities.js（P1-2 / P1-1 发布门）
 *
 * 查询本地 ML 服务 /health 的能力清单（coolprop / paddleocr / xgboost / sklearn / model /
 * rag_backend），写入项目根 `ml-capabilities.json` 并打印。用于：
 *   ① 交付验收区分「完整能力版 / 降级版」，杜绝功能承诺与安装包实际能力偏差；
 *   ② 开发态人工探针。正式 `verify:release` 不读取开发机在线服务，而是由
 *      probe-ml-artifact.py 启动 staging 内 exe 并把结果封入 artifact manifest。
 *
 * 用法：node scripts/ml-capabilities.js [--allow-offline]
 *   --allow-offline：ML 离线时写入 {reachable:false} 并 exit 0（开发态生成占位，不阻断）。
 *
 * 端口 17765、鉴权头 X-ML-Token 与 bootstrap.ts / ml-bridge-service.ts / server.py 一致。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ML_PORT = process.env.ML_PORT || '17765';
const ML_HOST = process.env.ML_HOST || '127.0.0.1';
const ML_TOKEN = process.env.ML_AUTH_TOKEN || '';
const ALLOW_OFFLINE = process.argv.includes('--allow-offline');
const OUT_PATH = path.join(__dirname, '..', 'ml-capabilities.json');

function fetchHealth() {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: ML_HOST, port: ML_PORT, path: '/health', method: 'POST', timeout: 5000,
        headers: ML_TOKEN ? { 'X-ML-Token': ML_TOKEN, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' } },
      (res) => {
        let body = '';
        res.on('data', (d) => { body += d; });
        res.on('end', () => {
          try { resolve({ status: res.statusCode, json: JSON.parse(body || '{}') }); }
          catch (e) { reject(new Error(`响应解析失败: ${e.message}; 原文: ${body.slice(0, 200)}`)); }
        });
      }
    );
    req.on('timeout', () => { req.destroy(new Error('请求超时')); });
    req.on('error', reject);
    req.end('{}');
  });
}

(async () => {
  let manifest;
  try {
    const { status, json } = await fetchHealth();
    if (status !== 200) throw new Error(`HTTP ${status}`);
    manifest = {
      reachable: true,
      generated_at: new Date().toISOString(),
      ml_version: json.version || null,
      model_loaded: !!json.model_loaded,
      sample_count: json.sample_count ?? null,
      capabilities: json.capabilities || {},
    };
    fs.writeFileSync(OUT_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log('[ml-capabilities] 已写入', OUT_PATH);
    console.log(JSON.stringify(manifest.capabilities, null, 2));
    process.exit(0);
  } catch (err) {
    manifest = {
      reachable: false,
      generated_at: new Date().toISOString(),
      error: String(err && err.message ? err.message : err),
      capabilities: {},
    };
    fs.writeFileSync(OUT_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    if (ALLOW_OFFLINE) {
      console.warn('[ml-capabilities] ML 服务不可达，已写入占位（--allow-offline）：', manifest.error);
      process.exit(0);
    }
    console.error('[ml-capabilities] ML 服务不可达，发布门失败：', manifest.error);
    console.error('  如需离线生成占位，请加 --allow-offline（仅限开发态）。');
    process.exit(1);
  }
})();
