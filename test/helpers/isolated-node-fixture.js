'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const { removeScratch } = require('./isolated-fixture');

// Windows can retain SQLite or CSV handles until Electron's Node process exits.
// The owner creates the fixture and removes it only after that process has ended.
async function runNodeFixture(filename, prefix, test) {
  const flag = '--owned-node-fixture=';
  const arg = process.argv.find(a => a.startsWith(flag));
  if (arg) {
    const dir = arg.slice(flag.length), name = path.basename(dir);
    if (path.dirname(dir) !== os.tmpdir() || !name.startsWith(prefix) ||
        name.length !== prefix.length + 6 || fs.lstatSync(dir).isSymbolicLink() ||
        path.relative(path.join(fs.realpathSync.native(os.tmpdir()), name), fs.realpathSync.native(dir)) !== '' ||
        fs.readdirSync(dir).length !== 0) throw new Error('Invalid isolated Node fixture');
    return test(dir);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const failures = [];
  try {
    const result = spawnSync(process.execPath, [filename, flag + dir],
      { stdio:'inherit', windowsHide:true, timeout:240000 });
    if (result.error) failures.push(result.error);
    if (result.status !== 0) failures.push(new Error('Node fixture exit: ' + (result.signal || result.status)));
  } catch (error) { failures.push(error); }
  try { removeScratch(dir, prefix); } catch (error) { failures.push(error); }
  if (failures.length) throw new AggregateError(failures, 'Node fixture failed');
}
module.exports = { runNodeFixture };
