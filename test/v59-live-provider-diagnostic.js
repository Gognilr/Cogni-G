'use strict';

// Manual U18 acceptance: uses the configured default provider but sends only a synthetic,
// non-business prompt. No endpoint, credential or response body is printed.
const path = require('path');
const { app } = require('electron');

app.whenReady().then(async () => {
  let database;
  try {
    const userData = process.env.COGNI_LIVE_USERDATA;
    if (!userData) throw new Error('COGNI_LIVE_USERDATA is required');
    app.setPath('userData', path.resolve(userData));
    const root = path.resolve(__dirname, '..');
    database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(path.resolve(userData), 'chemical-decision.db'));
    const { modelConfigService } = require(path.join(root, 'dist', 'services', 'model-config-service'));
    const provider = modelConfigService.getDefaultProvider();
    if (!provider) throw new Error('没有已启用的默认模型供应商');
    // Windows safeStorage 可能绑定已安装应用身份，开发版 Electron 无法解开安装版写入的密文。
    // 允许操作者通过进程环境临时注入，不写库、不输出，进程退出即消失。
    if (!provider.api_key && provider.provider_type !== 'local') {
      if (!process.env.COGNI_LIVE_API_KEY) {
        throw new Error('开发实例无法解密已安装应用的模型密钥；请仅在当前进程设置 COGNI_LIVE_API_KEY 后重试');
      }
      provider.api_key = process.env.COGNI_LIVE_API_KEY;
    }
    const result = await modelConfigService.diagnoseConnection(provider.id);
    const safeSummary = {
      success: result.success,
      latency_ms: result.latency_ms,
      configured_timeout_ms: result.configured_timeout_ms,
      recommended_timeout_ms: result.recommended_timeout_ms,
      timeout_stage: result.diagnostic && result.diagnostic.timeoutStage || null,
      ttfb_ms: result.diagnostic && result.diagnostic.ttfbMs || null,
      chunk_count: result.diagnostic && result.diagnostic.chunkCount || 0,
    };
    console.log(JSON.stringify(safeSummary));
    if (!result.success) process.exitCode = 1;
  } catch (error) {
    console.error('[U18 live diagnostic]', error.message || String(error));
    process.exitCode = 1;
  } finally {
    try { if (database) database.closeDatabase(); } catch (_) {}
    app.exit(process.exitCode || 0);
  }
});
