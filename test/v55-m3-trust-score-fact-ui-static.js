/* V5.5 M3 renderer contract smoke: standalone by design, no run-tests.js coupling. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'page-ml-monitor.js'), 'utf8');

assert.match(source, /window\.api\.ml\.getTrustScoreCalibrationReport\(\)/, 'UI must call the read-only TrustScore fact report API');
assert.match(source, /report\.available !== true/, 'available:false must be handled explicitly');
assert.match(source, /TrustScore 是可信度指标，不是概率校准/, 'UI must not describe TrustScore as probability calibration');
assert.match(source, /strict_interval_hit_rate/, 'strict interval hit facts must be rendered');
assert.match(source, /adoption_rate/, 'expert adoption facts must be rendered');

console.log('V5.5 M3 TrustScore fact renderer static contract passed');
