'use strict';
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
