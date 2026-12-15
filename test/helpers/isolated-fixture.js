'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

// Only remove the fresh, direct temporary child this test created. Never follow
// a substituted link or delete a caller-selected existing fixture directory.
function removeScratch(dir, prefix) {
  const root = fs.realpathSync.native(os.tmpdir());
  if (path.dirname(dir) !== os.tmpdir() || !path.basename(dir).startsWith(prefix) ||
      path.basename(dir).length !== prefix.length + 6 || fs.lstatSync(dir).isSymbolicLink() ||
      path.relative(path.join(root, path.basename(dir)), fs.realpathSync.native(dir)) !== '') {
    throw new Error('Unsafe temporary fixture path');
  }
  fs.rmSync(dir,{ recursive:true, force:true, maxRetries:8, retryDelay:100 });
}

// Windows releases Chromium cache handles at process exit, after win.destroy().
// The caller owns the directory and observes both the child status and cleanup.
function withElectronScratch(app, filename, prefix, test) {
  const key = '--fixture-path=';
  const arg = process.argv.find(s => s.startsWith(key));
  if (arg) {
    const dir = arg.slice(key.length);
    if (path.dirname(dir) !== os.tmpdir() || !path.basename(dir).startsWith(prefix) ||
        path.basename(dir).length !== prefix.length + 6 || fs.lstatSync(dir).isSymbolicLink() ||
        process.argv.indexOf('--user-data-dir=' + dir) === -1 || fs.readdirSync(dir).some(x=>x==='synthetic.db')) {
      throw new Error('Invalid isolated fixture');
    }
    return test(dir);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),prefix));
  let code = 1;
  try {
    const result = require('node:child_process').spawnSync(process.execPath,[
      ...(process.argv.includes('--no-sandbox') ? ['--no-sandbox'] : []),
      '--disable-gpu', '--user-data-dir=' + dir, filename, key + dir,
    ],{stdio:'inherit',windowsHide:true,timeout:240000});
    if (result.error) console.error(result.error);
    code = result.status ?? 1;
  } catch (e) {
    console.error(e);
  } finally {
    try { removeScratch(dir, prefix); } catch (e) { console.error(e); code=1; }
    app.exit(code);
  }
}
module.exports = {removeScratch,withElectronScratch};
