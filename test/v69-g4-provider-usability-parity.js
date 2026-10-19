'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

const config = read('src/services/model-config-service.ts');
const ipc = read('src/main/ipc/model.ts');
const runtime = read('src/services/external-model-call-service.ts');
assert.match(config, /export function isProviderOnlineUsable[\s\S]*?provider_type === 'local'[\s\S]*?api_key\.trim\(\)\.length > 4/,
  'G4_PROVIDER_DEFAULT_ONLINE_PARITY: one shared local/cloud usability predicate must be defined');
assert.match(config, /const usable = isProviderOnlineUsable\(provider\)/,
  'G4_PROVIDER_DEFAULT_ONLINE_PARITY: setting default must use the shared predicate');
assert.match(config, /if\s*\(!usable\)\s*return false/,
  'G4_PROVIDER_DEFAULT_ONLINE_PARITY: even an already-enabled cloud provider with an unusable key cannot become default');
assert.match(ipc, /isProviderOnlineUsable\(provider\)/,
  'G4_PROVIDER_DEFAULT_ONLINE_PARITY: online enqueue must use the shared predicate');
assert.match(runtime, /isProviderOnlineUsable\(\{\s*provider_type:[\s\S]*?api_key:\s*this\.config\.api_key/,
  'G4_PROVIDER_DEFAULT_ONLINE_PARITY: runtime outbound must use the shared predicate');
console.log('PASS G4_PROVIDER_DEFAULT_ONLINE_PARITY');
