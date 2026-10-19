'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const program = String.raw`
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const load = Module._load;
const compile = Module.prototype._compile;
Module._load = function(request, parent, main) {
  if (request === 'electron') throw new Error('NODE_ELECTRON_DEPENDENCY_FORBIDDEN');
  return load.call(this, request, parent, main);
};
if (process.argv[1] === 'mutation') Module.prototype._compile = function(source, filename) {
  if (filename.replace(/\\/g,'/').endsWith('/dist/services/authorized-historian-reader.js')) {
    source = "require('../main/database');\n" + source;
  }
  return compile.call(this, source, filename);
};
try {
  for (const name of ['authorized-historian-reader','source-profile-service','automatic-mapping-decision-service','operator-mapping-confirmation-service']) {
    require(path.join(process.cwd(), 'dist/services', name));
    console.log('PASS NODE_DB_BOUND_SERVICE_IMPORT_' + name);
  }
  process.exit(0);
} catch (error) {
  console.error('FAIL NODE_DB_BOUND_SERVICE_IMPORTS_WITHOUT_ELECTRON ' + error.stack);
  process.exit(1);
}`;
try {
  const env = { ...process.env };
  delete env.NODE_ENV;
  delete env.ELECTRON_RUN_AS_NODE;
  const run = mutation => spawnSync(process.execPath, ['-e', program, mutation ? 'mutation' : 'baseline'], {
    cwd: root, env, encoding: 'utf8', timeout: 30000, windowsHide: true,
  });
  const green = run(false);
  process.stdout.write(green.stdout || '');
  assert.ifError(green.error);
  assert.equal(green.status, 0, `NODE_DB_BOUND_SERVICE_IMPORTS_WITHOUT_ELECTRON: ${green.stderr}`);
  const red = run(true);
  assert.ifError(red.error);
  assert.equal(red.status, 1, 'NODE_SERVICE_DEPENDENCY_ROLLBACK_EXITS_ONE');
  assert.match(red.stderr, /FAIL NODE_DB_BOUND_SERVICE_IMPORTS_WITHOUT_ELECTRON/);
  assert.match(red.stderr, /NODE_ELECTRON_DEPENDENCY_FORBIDDEN/);
  console.log('EXPECTED_RED NODE_DB_BOUND_SERVICE_IMPORTS_WITHOUT_ELECTRON child_exit=1');
  console.log('NODE_DB_BOUND_SERVICE_IMPORTS 4/4; negative 1/1');
  process.exit(0);
} catch (error) { console.error(error.stack || error); process.exit(1); }
