'use strict';
// 触发 initializeSeedData() 把新 COMMON_DATA_PROMPT 写入 App DB
const { app } = require('electron');
const os = require('os'), path = require('path');
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(() => {
  try {
    const R = path.join(__dirname, '..');
    const dbMod  = require(path.join(R, 'dist/main/database'));
    dbMod.initDatabase();
    const db = dbMod.getDatabase();

    // 在 initializeSeedData 之前记录旧长度
    const before = db.prepare('SELECT template_code, LENGTH(data_prompt) len FROM prompt_template_versions').all();
    process.stdout.write('BEFORE: ' + JSON.stringify(before.map(r=>({code:r.template_code, len:r.len}))) + '\n');

    // 触发种子写入（会用新的 COMMON_DATA_PROMPT 覆盖）
    const { initializeSeedData } = require(path.join(R, 'dist/services/seed-data'));
    initializeSeedData();

    const after = db.prepare('SELECT template_code, LENGTH(data_prompt) len FROM prompt_template_versions').all();
    process.stdout.write('AFTER: ' + JSON.stringify(after.map(r=>({code:r.template_code, len:r.len}))) + '\n');

    const check = db.prepare("SELECT COUNT(*) c FROM prompt_template_versions WHERE INSTR(data_prompt,'physical_constraints')>0").get().c;
    process.stdout.write('physical_constraints present in ' + check + ' templates\n');

    db.close();
  } catch(e) { process.stdout.write('ERROR: ' + e.message + '\n'); }
  process.exit(0);
});
