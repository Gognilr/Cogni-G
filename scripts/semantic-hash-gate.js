'use strict';

/**
 * V6.3 H1 static gate.
 *
 * The inventory deliberately scans every production createHash() call and
 * assigns one of the five H1 classes. Classification is conservative and is
 * printed for review; the hard gate is narrower: no new direct
 * `createHash('sha256').update(JSON.stringify(...))` call may appear. Existing
 * compatibility sites are frozen by file/count until their owning protocol is
 * migrated with an explicit dual-verification plan.
 */
const fs = require('fs');
const path = require('path');

const ROOT = process.env.SEMANTIC_HASH_GATE_ROOT
  ? path.resolve(process.env.SEMANTIC_HASH_GATE_ROOT)
  : path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'src');
const DIRECT_STRUCTURED = /(?:createHash|\.createHash)\s*\(\s*['"]sha256['"]\s*\)[\s\S]{0,160}?\.update\s*\(\s*JSON\.stringify\s*\(/g;

const LEGACY_DIRECT_BASELINE = Object.freeze({
  'src/main/ipc/task.ts': 1,
  'src/services/automatic-mapping-decision-service.ts': 1,
  'src/services/batch-economic-accounting-service.ts': 1,
  'src/services/causal-benefit-attribution-service.ts': 1,
  'src/services/cdp-export-service.ts': 1,
  'src/services/dxf-import-commit-service.ts': 1,
  'src/services/economic-result-service.ts': 1,
  'src/services/economic-traceability-service.ts': 1,
  'src/services/external-model-call-service.ts': 1,
  'src/services/handover-batch-ingestion-service.ts': 1,
  'src/services/handover-template-service.ts': 1,
  'src/services/historian-import-service.ts': 1,
  'src/services/industry-pack-service.ts': 2,
  'src/services/ml-readiness-service.ts': 1,
  'src/services/recommendation-effectiveness-service.ts': 1,
  'src/services/reconciliation-service.ts': 1,
});

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(full);
    return /\.(?:ts|js)$/.test(entry.name) ? [full] : [];
  });
}

function relative(file) { return path.relative(ROOT, file).replace(/\\/g, '/'); }

function classify(file, context) {
  const haystack = `${file}\n${context}`.toLowerCase();
  if (/audit|entry_hash|audit_chain/.test(haystack)) return 'audit chain';
  if (/password|secret|protected-settings|fallbackkey|privatekey|publickey|fingerprint|hmac/.test(haystack)) return 'password/key';
  if (/readfile|buffer|filebytes|payloadbuffer|createreadstream|requirements_path|artifact/.test(haystack)) return 'byte/file';
  if (/dxf|cdp|window-feature|industry-pack|backup|header(signature|fingerprint)|protocol|legacy/.test(haystack)) return 'protocol compatibility';
  return 'semantic identity/receipt';
}

const direct = new Map();
const inventory = [];
for (const file of files(SOURCE)) {
  const source = fs.readFileSync(file, 'utf8');
  const rel = relative(file);
  const structured = source.match(DIRECT_STRUCTURED);
  if (structured) direct.set(rel, structured.length);

  const lines = source.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (!/createHash\s*\(/.test(line) && !/\.createHash\s*\(/.test(line)) return;
    const context = lines.slice(Math.max(0, index - 3), Math.min(lines.length, index + 4)).join('\n');
    inventory.push({ file: rel, line: index + 1, category: classify(rel, context) });
  });
}

const defects = [];
for (const [file, count] of direct) {
  const allowed = LEGACY_DIRECT_BASELINE[file] || 0;
  if (count > allowed) defects.push(`${file}: direct structured SHA count ${count} exceeds baseline ${allowed}`);
}
for (const file of Object.keys(LEGACY_DIRECT_BASELINE)) {
  const count = direct.get(file) || 0;
  if (count > LEGACY_DIRECT_BASELINE[file]) defects.push(`${file}: baseline exceeded`);
}

const totals = inventory.reduce((out, item) => {
  out[item.category] = (out[item.category] || 0) + 1;
  return out;
}, {});
console.log(`[semantic-hash-gate] inventoried ${inventory.length} production createHash calls`);
for (const category of ['byte/file', 'password/key', 'audit chain', 'protocol compatibility', 'semantic identity/receipt']) {
  console.log(`  ${category}: ${totals[category] || 0}`);
}
console.log(`[semantic-hash-gate] frozen legacy direct structured sites: ${Array.from(direct.values()).reduce((a, b) => a + b, 0)}`);

if (defects.length) {
  console.error('New direct structured JSON SHA is forbidden; use semanticHashRef(domain, value, version):');
  defects.forEach(defect => console.error(` - ${defect}`));
  process.exit(1);
}
console.log('[semantic-hash-gate] PASS');
