/* V5.5 R3 renderer contract smoke: standalone by design, no run-tests.js coupling. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'page-doe-center.js'), 'utf8');

assert.match(source, /window\.api\.manifest\.get\('doe_run', id\)/, 'DOE run manifest must use the read-only manifest API');
assert.match(source, /data-doe-action="show-manifest"/, 'manifest entry must use delegated data action');
assert.match(source, /_doeManifestSettingsHtml/, 'settings must be rendered as a semantic summary');
assert.match(source, /manifest_sha256/, 'manifest hash must be shown');
assert.match(source, /algorithm_version/, 'algorithm version must be shown');
assert.match(source, /model_version/, 'model version must be shown');
assert.doesNotMatch(source, /manifest:(?:update|create|overwrite)/, 'renderer must not expose manifest mutation');

console.log('V5.5 R3 DOE manifest renderer static contract passed');
