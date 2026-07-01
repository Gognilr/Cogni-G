'use strict';
const { app, safeStorage } = require('electron');
const os = require('os'), path = require('path');
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.whenReady().then(async () => {
  const R = path.join(__dirname, '..');
  const ok   = m => process.stdout.write('  \x1b[32m✓\x1b[0m ' + m + '\n');
  const ko   = (m,e) => process.stdout.write('  \x1b[31m✗\x1b[0m ' + m + (e?'\n     \x1b[33m↳ '+String(e).slice(0,200)+'\x1b[0m':'')+'\n');
  const info = m => process.stdout.write('  \x1b[36mℹ\x1b[0m ' + m + '\n');

  const dbMod = require(path.join(R, 'dist/main/database'));
  dbMod.initDatabase();
  const { initializeSeedData } = require(path.join(R, 'dist/services/seed-data'));
  initializeSeedData();

  // 1. 检查 safeStorage 可用性
  info('safeStorage.isEncryptionAvailable: ' + safeStorage.isEncryptionAvailable());

  // 2. 检查 modelConfigService 能否解析 DeepSeek key
  const { modelConfigService } = require(path.join(R, 'dist/services/model-config-service'));
  const active = modelConfigService.getActiveProviderConfig();
  if (!active) { ko('getActiveProviderConfig 返回 null'); process.exit(1); }
  const hasKey = active.api_key && active.api_key.length > 5;
  hasKey ? ok('API Key 解密成功（长度 ' + active.api_key.length + '）') : ko('API Key 为空，safeStorage 解密失败');
  info('endpoint: ' + active.endpoint_url);
  info('model_type: ' + active.model_type);
  info('timeout: ' + active.timeout_ms + 'ms');

  if (!hasKey) {
    info('safeStorage 在脚本模式下无法解密（DPAPI 需要与 App 同一进程上下文）');
    info('解决方案: 在 App 运行时通过 IPC 调用 model:callExternalModel，而非在测试脚本中直接调用 externalModelCallService');
    process.exit(0);
  }

  // 3. 如果 key 有效，发起真实 LLM 调用（Task ID=343）
  const db = dbMod.getDatabase();
  const task343 = db.prepare('SELECT * FROM analysis_tasks WHERE id=343').get();
  if (!task343) { ko('Task 343 不存在'); process.exit(1); }
  info('Task 343 状态: ' + task343.task_status + ', outbound_permission: ' + task343.outbound_permission);

  const { externalModelCallService } = require(path.join(R, 'dist/services/external-model-call-service'));
  info('调用 DeepSeek V4 Pro，任务: 针状焦A批次原料优选...');
  const result = await externalModelCallService.callExternalModel(343, '测试专家');
  if (result.call_status === 'success' || result.call_status === 'SUCCESS') {
    ok('LLM 调用成功! 时长 ' + result.duration_ms + 'ms');
  } else {
    ko('LLM 调用失败', JSON.stringify(result).slice(0,300));
  }

  db.close();
  process.exit(0);
});
