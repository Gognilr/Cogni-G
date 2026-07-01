'use strict';
// 修复 App DB 中的提示词模板，补入新占位符
const { app } = require('electron');
const os = require('os'), path = require('path');
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));
app.commandLine.appendSwitch('disable-gpu');
app.whenReady().then(() => {
  try {
    const R = path.join(__dirname, '..');
    const dbMod = require(path.join(R, 'dist/main/database'));
    dbMod.initDatabase();
    const db = dbMod.getDatabase();
    const now = new Date().toISOString();

    // 查看现有版本
    const rows = db.prepare('SELECT rowid, template_code, version_no, data_prompt FROM prompt_template_versions').all();
    process.stdout.write('Found ' + rows.length + ' template versions\n');
    rows.forEach(r => process.stdout.write('  ' + r.template_code + ' v' + r.version_no + ' data_prompt_len=' + ((r.data_prompt||'').length) + '\n'));

    const ADDON = '\n\n物理安全约束（强制执行）：\n{{physical_constraints}}\n\n相似历史案例参考：\n{{similar_cases}}\n\n历史驳回教训：\n{{rejection_history}}\n\n候选调整值安全槽位：\n{{candidate_space}}\n';
    let updated = 0;
    for (const r of rows) {
      const dp = r.data_prompt || '';
      if (!dp.includes('physical_constraints')) {
        db.prepare('UPDATE prompt_template_versions SET data_prompt=?, updated_at=? WHERE rowid=?').run(dp + ADDON, now, r.rowid);
        updated++;
        process.stdout.write('  Updated: ' + r.template_code + '\n');
      } else {
        process.stdout.write('  Already updated: ' + r.template_code + '\n');
      }
    }
    process.stdout.write('Updated ' + updated + ' templates\n');

    // 验证
    const check = db.prepare("SELECT COUNT(*) c FROM prompt_template_versions WHERE data_prompt LIKE '%physical_constraints%'").get().c;
    process.stdout.write('Verification count: ' + check + '\n');

    db.close();
  } catch(e) { process.stdout.write('ERROR: ' + e.message + '\n'); }
  process.exit(0);
});
