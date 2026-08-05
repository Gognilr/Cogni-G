'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const testFile = path.join(root, 'test', 'p0b-safe-xlsx.js');

const child = spawnSync(process.execPath, [testFile], {
  cwd: root,
  env: {
    ...process.env,
    COGNIG_REQUIRE_WINDOWS_REPARSE_FIXTURE: '1',
  },
  encoding: 'utf8',
  stdio: 'pipe',
});

if (child.stdout) process.stdout.write(child.stdout);
if (child.stderr) process.stderr.write(child.stderr);

if (child.error) {
  console.error(`WINDOWS_REPARSE_GATE status=FAIL reason=${JSON.stringify(child.error.message)}`);
  process.exitCode = 1;
} else if (child.status === 0) {
  console.log('WINDOWS_REPARSE_GATE status=GO fixture=p0b-safe-xlsx/directory-junction');
} else if (child.status === 2) {
  console.error('WINDOWS_REPARSE_GATE status=BLOCKED decision=NO-GO reason=runner_cannot_execute_controlled_fixture');
  process.exitCode = 2;
} else {
  console.error(`WINDOWS_REPARSE_GATE status=FAIL reason=security_fixture_failed child_exit=${child.status}`);
  process.exitCode = 1;
}
