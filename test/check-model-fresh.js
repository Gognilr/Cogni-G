'use strict';
// 直接读取 App DB，不走缓存模块
const { app } = require('electron');
const os = require('os'), path = require('path');
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(() => {
  const sqlite = require(path.join(__dirname, '..', 'node_modules', 'better-sqlite3'));
  const dbPath = path.join(app.getPath('userData'), 'chemical-decision.db');
  const db = new sqlite(dbPath, { readonly: true });

  // 所有 model_configs 行（不带加密 key）
  const models = db.prepare('SELECT id, model_name, model_code, provider, endpoint_url, is_enabled, timeout_seconds FROM model_configs').all();
  process.stdout.write('model_configs (' + models.length + '):\n');
  models.forEach(m => process.stdout.write('  ' + JSON.stringify(m) + '\n'));

  // app_settings 中是否有模型相关
  const ms = db.prepare("SELECT setting_key, SUBSTR(setting_value,1,60) v FROM app_settings WHERE setting_key LIKE '%model%' OR setting_key LIKE '%api%' OR setting_key LIKE '%provider%'").all();
  process.stdout.write('model_settings: ' + JSON.stringify(ms) + '\n');

  // tasks count
  const tc = db.prepare("SELECT task_status, COUNT(*) c FROM analysis_tasks GROUP BY task_status").all();
  process.stdout.write('tasks: ' + JSON.stringify(tc) + '\n');

  db.close();
  process.exit(0);
});
