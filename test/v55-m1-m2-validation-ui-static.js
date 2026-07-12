/* V5.5 M1/M2 renderer contract smoke: standalone by design, no run-tests.js coupling. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'page-ml-monitor.js'), 'utf8');

assert.match(source, /id="mlValidationMode"/, 'schema UI must expose validation mode');
assert.match(source, /random_kfold/, 'random validation must be selectable');
assert.match(source, /group_batch/, 'group validation must be selectable');
assert.match(source, /time_rolling/, 'time rolling validation must be selectable');
assert.match(source, /setSchema\([^\n]*validation\)/, 'schema save must pass seventh validation argument');
assert.match(source, /_mlIntervalCalibrationSummary/, 'prediction UI must render calibration evidence');
assert.match(source, /empirical_coverage/, 'observed coverage must be rendered');
assert.match(source, /校准 n=/, 'calibration/evaluation sample counts must be displayed');

console.log('V5.5 M1/M2 validation renderer static contract passed');
