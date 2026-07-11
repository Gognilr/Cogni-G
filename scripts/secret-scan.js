#!/usr/bin/env node
'use strict';

/** 发布包敏感配置守卫。 */
const fs = require('fs');
const path = require('path');

const configPath = path.join(__dirname, '..', 'resources', 'auto-config.json');
let config;
try {
  config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch (error) {
  console.error(`[secret-scan] 无法解析 ${configPath}: ${error.message}`);
  process.exit(1);
}

const failures = [];
if (config.license !== undefined) failures.push('发布 auto-config.json 不得包含 license；许可证必须由管理员部署后导入。');
if (!Array.isArray(config.model_providers)) {
  failures.push('model_providers 必须是数组。');
} else {
  config.model_providers.forEach((provider, index) => {
    if (!provider || typeof provider !== 'object') {
      failures.push(`model_providers[${index}] 必须是对象。`);
    } else if (typeof provider.api_key === 'string' && provider.api_key.trim() !== '') {
      failures.push(`model_providers[${index}] 包含非空 api_key；发布包不得携带云端凭据。`);
    }
  });
}

if (failures.length) {
  console.error('[secret-scan] 发布敏感配置检查失败：');
  failures.forEach(item => console.error(`  - ${item}`));
  process.exit(1);
}
console.log('[secret-scan] 通过：发布 auto-config.json 未包含许可证或云端 API Key。');
