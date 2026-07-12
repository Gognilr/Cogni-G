/* V5.5 E4 renderer contract smoke: deliberately standalone, not coupled to run-tests.js. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'page-doe-center.js'), 'utf8');

assert.match(source, /window\.api\.experiment\.list\(\)/, 'DOE page must list experiment records');
assert.match(source, /linked_doe_campaign_id/, 'new records must retain campaign linkage');
assert.match(source, /linked_doe_run_id/, 'run entry must retain suggested-run linkage');
assert.match(source, /window\.api\.experiment\.addSample/, 'sample entry must be available');
assert.match(source, /window\.api\.experiment\.addMeasurement/, 'measurement entry must be available');
assert.match(source, /window\.api\.experiment\.addAttachment/, 'attachment entry must be available');
assert.match(source, /window\.api\.experiment\.transition/, 'status transition must be available');
assert.match(source, /ensureDoeExperimentToken/, 'all writes must request experiment.edit capability');
assert.match(source, /window\.gwDrawer/, 'experiment records must reuse the shared drawer');

console.log('V5.5 E4 DOE experiment renderer static contract passed');
