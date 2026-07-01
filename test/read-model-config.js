'use strict';
const { app } = require('electron');
const os = require('os'), path = require('path');
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(() => {
  const sqlite = require(path.join(__dirname, '..', 'node_modules', 'better-sqlite3'));
  const db = new sqlite(path.join(app.getPath('userData'), 'chemical-decision.db'), { readonly: true });
  const row = db.prepare("SELECT setting_value FROM app_settings WHERE setting_key='model_providers_config'").get();
  if (row) {
    try {
      const providers = JSON.parse(row.setting_value);
      providers.forEach((p, i) => {
        // 隐藏 API key
        const safe = { ...p };
        if (safe.api_key) safe.api_key = safe.api_key.slice(0,8) + '***';
        if (safe.apiKey) safe.apiKey = safe.apiKey.slice(0,8) + '***';
        process.stdout.write('Provider ' + i + ': ' + JSON.stringify(safe) + '\n');
      });
    } catch(e) {
      process.stdout.write('Raw: ' + row.setting_value.slice(0,300) + '\n');
    }
  } else {
    process.stdout.write('No model_providers_config\n');
  }
  db.close();
  process.exit(0);
});
