'use strict';
/**
 * ⚠ 已废弃 —— 不是门，不得作为验证证据（V6.4 P1，2026-08-09）
 *
 * 一次性排查脚本：只 SELECT 打印 data_prompt 尾部，无任何断言，结尾恒 `process.exit(0)`，
 * 且连的是**真实用户库**（AppData/Roaming/…）而不是隔离夹具。
 *
 * 它要查的事（占位符是否真的进了模板）已由 `npm run test:v64-p1-prompt-wiring`
 * 以内存库夹具 + 占位符双向闭合断言覆盖，且那条会真的红。
 *
 * 保留原因：本轮删除操作被环境策略两次拒绝，退役需负责人手动执行 ——
 * 见 docs/V6.4/list.md 的 P1 完成记录。
 */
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

    const rows = db.prepare('SELECT rowid, template_code, LENGTH(data_prompt) len, SUBSTR(data_prompt, -200) tail FROM prompt_template_versions').all();
    rows.forEach(r => {
      process.stdout.write('template: ' + r.template_code + ' len=' + r.len + '\n');
      process.stdout.write('tail: ' + (r.tail||'').replace(/\n/g,'↵') + '\n\n');
    });

    // Try explicit contains check
    const withPhy = db.prepare("SELECT COUNT(*) c FROM prompt_template_versions WHERE INSTR(data_prompt, 'physical_constraints') > 0").get().c;
    process.stdout.write('INSTR check (physical_constraints): ' + withPhy + '\n');

    const withLike = db.prepare("SELECT COUNT(*) c FROM prompt_template_versions WHERE data_prompt LIKE '%physical%'").get().c;
    process.stdout.write('LIKE check (%physical%): ' + withLike + '\n');

    db.close();
  } catch(e) { process.stdout.write('ERROR: ' + e.message + '\n'); }
  process.exit(0);
});
