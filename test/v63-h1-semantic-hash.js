'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let passed = 0;
const ok = label => { passed += 1; console.log(`  PASS ${label}`); };

const hash = require(path.join(ROOT, 'dist/shared/contracts/canonical-hash'));
const a = { b: 2, a: { y: true, x: 1 } };
const b = { a: { x: 1, y: true }, b: 2 };
assert.strictEqual(hash.semanticHashRef('decision.receipt', a), hash.semanticHashRef('decision.receipt', b));
ok('object key order is canonical');

assert.notStrictEqual(hash.semanticHashRef('decision.receipt', [1, 2]), hash.semanticHashRef('decision.receipt', [2, 1]));
ok('array order remains semantic');

assert.notStrictEqual(hash.semanticHashRef('decision.receipt', a), hash.semanticHashRef('workflow.content', a));
assert.notStrictEqual(hash.semanticHashRef('decision.receipt', a, 1), hash.semanticHashRef('decision.receipt', a, 2));
ok('domain separator and version alter identity');

const parsed = hash.parseSemanticHashRef(hash.semanticHashRef('decision.receipt', a));
assert.deepStrictEqual({ version: parsed.version, domain: parsed.domain }, { version: 1, domain: 'decision.receipt' });
assert.match(parsed.sha256, /^[0-9a-f]{64}$/);
ok('versioned reference is self-describing');

assert.strictEqual(hash.semanticHashRef('number.test', { value: -0 }), hash.semanticHashRef('number.test', { value: 0 }));
assert.throws(() => hash.semanticHashRef('number.test', { value: Number.NaN }), error => error.code === hash.CANONICAL_HASH_CODES.NON_FINITE_NUMBER);
ok('number normalization is explicit and non-finite values fail closed');

assert.throws(() => hash.semanticHashRef('time.test', { at: new Date(0) }), error => error.code === hash.CANONICAL_HASH_CODES.NON_PLAIN_OBJECT);
ok('time requires caller-owned string representation');

assert.notStrictEqual(hash.semanticHashRef('unicode.test', { value: '\u00e9' }), hash.semanticHashRef('unicode.test', { value: 'e\u0301' }));
ok('Unicode is preserved without implicit normalization');

const legacyHex = hash.contentSha256(a);
const strictLegacy = hash.verifySemanticHash('decision.receipt', a, legacyHex);
assert.deepStrictEqual({ ok: strictLegacy.ok, action: strictLegacy.action }, { ok: false, action: 'REJECT' });
const compatible = hash.verifySemanticHash('decision.receipt', a, legacyHex, { allowLegacy: true });
assert.deepStrictEqual({ ok: compatible.ok, matched: compatible.matched, action: compatible.action },
  { ok: true, matched: 'legacy', action: 'BACKFILL_CURRENT' });
assert.notStrictEqual(compatible.current, compatible.legacy);
ok('legacy verification is opt-in and requires append-only backfill/supersede');

const current = hash.semanticHashRef('decision.receipt', a);
assert.deepStrictEqual(hash.verifySemanticHash('decision.receipt', a, current), {
  ok: true, matched: 'current', current, legacy: null, action: 'NONE',
});
assert.strictEqual(hash.verifySemanticHash('decision.receipt', { changed: true }, current).ok, false);
ok('current verification rejects changed content');

const workflowSource = fs.readFileSync(path.join(ROOT, 'src/services/workflow-service.ts'), 'utf8');
assert.match(workflowSource, /import \{ contentSha256 \} from '\.\.\/shared\/contracts\/canonical-hash'/);
assert.match(workflowSource, /return contentSha256\(value\)/);
const proofSource = fs.readFileSync(path.join(ROOT, 'src/services/decision-proof-service.ts'), 'utf8');
assert.match(proofSource, /receipt_semantic_hash: semanticHashRef\('decision\.receipt', parsed\)/);
assert.match(proofSource, /receipt_sha256: row\.receipt_sha256/);
ok('real receipt caller exposes the versioned identity while retaining the immutable legacy digest');

const gate = childProcess.spawnSync(process.execPath, [path.join(ROOT, 'scripts/semantic-hash-gate.js')], {
  cwd: ROOT, encoding: 'utf8',
});
assert.strictEqual(gate.status, 0, `${gate.stdout}\n${gate.stderr}`);
assert.match(gate.stdout, /PASS/);
const redRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v63-hash-gate-'));
try {
  fs.mkdirSync(path.join(redRoot, 'src'), { recursive: true });
  fs.writeFileSync(path.join(redRoot, 'src/probe.ts'),
    `import { createHash } from 'crypto';\nexport const bad = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');\n`);
  const red = childProcess.spawnSync(process.execPath, [path.join(ROOT, 'scripts/semantic-hash-gate.js')], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, SEMANTIC_HASH_GATE_ROOT: redRoot },
  });
  assert.notStrictEqual(red.status, 0, 'a new direct structured hash must make the gate red');
  assert.match(red.stderr, /semanticHashRef/);
} finally {
  fs.rmSync(redRoot, { recursive: true, force: true });
}
ok('static gate inventories existing SHA sites and proves a new direct structured JSON hash is rejected');

console.log(`[TC63-HASH incremental] ${passed} assertions passed`);
