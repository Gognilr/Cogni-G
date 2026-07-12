/* V5.5 E3 renderer contract smoke: standalone by design, no run-tests.js coupling. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'page-scaleup-center.js'), 'utf8');

assert.match(source, /data-scaleup-exp-action="open-records"/, 'each scale-up run must expose a delegated experiment-record entry');
assert.match(source, /window\.api\.experiment\.list\(\)/, 'linked records must be listed through experiment API');
assert.match(source, /linked_scaleup_run_id/, 'new records must retain scale-up-run linkage');
assert.match(source, /window\.api\.experiment\.create/, 'linked record creation must use experiment API');
assert.match(source, /ensureScaleupExperimentToken/, 'writes must request experiment.edit capability');
assert.match(source, /window\.gwDrawer/, 'the UI must reuse shared drawer behavior');

console.log('V5.5 E3 scale-up experiment renderer static contract passed');
