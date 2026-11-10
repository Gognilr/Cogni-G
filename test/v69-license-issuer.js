'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const root = path.resolve(__dirname, '..');
const serviceSource = fs.readFileSync(path.join(root, 'src/services/license-service.ts'), 'utf8');
const labels = /LICENSE_FEATURE_LABELS[^=]*=\s*\{([\s\S]*?)\n\};/.exec(serviceSource)[1];
const currentFeatures = [...labels.matchAll(/'([^']+)'\s*:/g)].map(m => m[1]);
const productionPublicKey = /const LICENSE_PUBLIC_KEY_B64 = '([^']+)'/.exec(serviceSource)[1];
// 先执行旧实现的真实清单，保留缺权限的业务红态，而非只断言新增文件存在。
const toolSource = fs.readFileSync(path.join(root, 'scripts/license-tool.js'), 'utf8');
const legacyBlock = /const TIER_FEATURES = (\{[\s\S]*?\n\});/.exec(toolSource);
if (legacyBlock) {
  const old = vm.runInNewContext('(' + legacyBlock[1] + ')');
  assert.deepStrictEqual(Array.from(old.flagship).sort(), currentFeatures.slice().sort(), 'FLAGSHIP_CURRENT_FEATURES');
}
const issuer = require('../scripts/license-issuer');
const runRoot = process.env.COGNIG_ISSUER_TEST_ROOT || 'E:/CogniG-scratch/license-tool-current-20261021';
fs.mkdirSync(runRoot, { recursive: true });
const dir = fs.mkdtempSync(path.join(runRoot, 'issuer-'));
const pair = crypto.generateKeyPairSync('ed25519');
const privatePem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicB64 = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const now = new Date('2026-10-21T00:00:00Z');
const fp = '0123456789abcdef0123456789abcdef';
const base = { tier: 'flagship', licensee: '隔离测试授权', days: 365, graceDays: 7, machineFingerprint: fp, authorizedPacks: ['fcc'] };
let passed = 0;
function test(name, fn) {
  try { fn(); } catch (e) { console.error('FAIL ' + name); throw e; }
  passed++; console.log('PASS ' + name);
}
test('FLAGSHIP_CURRENT_FEATURES', () => {
  assert.deepStrictEqual(issuer.TIER_FEATURES.flagship.slice().sort(), currentFeatures.slice().sort());
  assert.strictEqual(issuer.PRODUCTION_PUBLIC_KEY_B64, productionPublicKey);
  const makeSource = fs.readFileSync(path.join(root, 'scripts/make-license.js'), 'utf8');
  const block = /features:\s*\[([\s\S]*?)\]/.exec(makeSource)[1].replace(/\/\/[^\n]*/g, '');
  assert.deepStrictEqual([...block.matchAll(/'([^']+)'/g)].map(m => m[1]).sort(), currentFeatures.slice().sort());
});
test('ISSUER_CUSTOMER_MACHINE_AND_PACK_SCOPE', () => {
  const p = issuer.createPayload(base, now);
  assert.strictEqual(p.machine_fingerprint, fp);
  assert.deepStrictEqual(p.authorized_packs, ['fcc']);
  assert.strictEqual(p.expires_at, '2027-10-21T00:00:00.000Z');
  assert.strictEqual(p.grace_days, 7);
});
test('ISSUER_BAD_INPUT_NEVER_SILENTLY_UNBINDS_OR_EXTENDS', () => {
  for (const value of ['', 'unknown', 'bad', 'G'.repeat(32)]) assert.throws(() => issuer.createPayload({ ...base, machineFingerprint: value }, now));
  for (const days of [0, -1, Infinity, NaN, 1.5, '12abc', '1e3', 36501]) assert.throws(() => issuer.createPayload({ ...base, days }, now));
  for (const graceDays of [-1, NaN, 0.5]) assert.throws(() => issuer.createPayload({ ...base, graceDays }, now));
  for (const authorizedPacks of [[], ['*', 'fcc'], ['../fcc'], [''], 'fcc']) assert.throws(() => issuer.createPayload({ ...base, authorizedPacks }, now));
  assert.throws(() => issuer.createPayload({ ...base, tier: 'unknown' }, now));
  assert.throws(() => issuer.createPayload({ ...base, licensee: '' }, now));
});
test('ISSUER_UNBOUND_REQUIRES_EXPLICIT_CHOICE', () => {
  const p = issuer.createPayload({ ...base, machineFingerprint: '', allowUnbound: true, authorizedPacks: ['*'], graceDays: 0 }, now);
  assert.ok(!Object.hasOwn(p, 'machine_fingerprint'));
  assert.deepStrictEqual(p.authorized_packs, ['*']);
  assert.throws(() => issuer.createPayload({ ...base, allowUnbound: true }, now));
});
test('ISSUER_SIGNS_CURRENT_FORMAT_AND_REJECTS_WRONG_KEY', () => {
  const p = issuer.createPayload(base, now);
  assert.throws(() => issuer.signLicense(p, privatePem), /公钥/);
  const doc = issuer.signLicense(p, privatePem, publicB64);
  assert.ok(crypto.verify(null, Buffer.from(doc.payload, 'base64'), pair.publicKey, Buffer.from(doc.signature, 'base64')));
  assert.deepStrictEqual(JSON.parse(Buffer.from(doc.payload, 'base64')), p);
  const tampered = Buffer.from(JSON.stringify({ ...p, machine_fingerprint: 'f'.repeat(32) }));
  assert.strictEqual(crypto.verify(null, tampered, pair.publicKey, Buffer.from(doc.signature, 'base64')), false);
});
test('ISSUER_CURRENT_CLIENT_ACCEPTS_AND_REJECTS', () => {
  const ts = require('typescript');
  const js = ts.transpileModule(serviceSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const settings = new Map(); const module = { exports: {} };
  // 显式替换公钥依赖，执行客户端原模块（不改产品源码/dist/生产公钥）。
  const instrumented = js.replace(productionPublicKey, publicB64);
  vm.runInNewContext(instrumented, { module, exports: module.exports, Buffer, console, require: name => {
    if (name === '../repositories/settings-repository') return { settingsRepository: { get: k => settings.get(k), set: (k, v) => settings.set(k, v) } };
    return require(name);
  } });
  const client = new module.exports.LicenseService();
  client.getMachineFingerprint = () => fp; client.getMachineFingerprintLegacy = () => 'f'.repeat(32);
  const payload = issuer.createPayload(base, new Date());
  const signed = JSON.stringify(issuer.signLicense(payload, privatePem, publicB64));
  assert.strictEqual(client.importLicense(signed).valid, true);
  client.requireFeature('graph.retire'); client.requireFeature('cognigraph.edit'); client.requireFeature('scaleup');
  assert.strictEqual(client.isPackAuthorized('fcc'), true); assert.strictEqual(client.isPackAuthorized('needle_coke'), false);
  client.getMachineFingerprint = () => 'a'.repeat(32);
  assert.throws(() => client.importLicense(signed), /机器指纹不匹配/);
  const unbound = issuer.createPayload({ ...base, machineFingerprint: '', allowUnbound: true }, new Date());
  assert.strictEqual(client.importLicense(JSON.stringify(issuer.signLicense(unbound, privatePem, publicB64))).valid, true);
});
test('ISSUER_REISSUE_PRESERVES_FROZEN_AUTHORIZATION', () => {
  const old = issuer.createPayload(base, now); old.features = ['ml.train', 'legacy.feature']; old.grace_days = 30;
  const p = issuer.reissuePayload(old, { machineFingerprint: 'a'.repeat(32) }, now);
  for (const key of ['features', 'tier', 'licensee', 'authorized_packs', 'expires_at', 'grace_days']) assert.deepStrictEqual(p[key], old[key]);
  assert.strictEqual(p.machine_fingerprint, 'a'.repeat(32));
  const unrestricted = { ...old }; delete unrestricted.authorized_packs;
  assert.deepStrictEqual(issuer.reissuePayload(unrestricted, { machineFingerprint: fp }, now).authorized_packs, []);
  assert.throws(() => issuer.reissuePayload({ ...old, expires_at: 'invalid' }, { machineFingerprint: fp }, now));
  assert.throws(() => issuer.reissuePayload({ ...old, expires_at: '2020-01-01' }, { machineFingerprint: fp }, now));
});
test('ISSUER_PERSIST_AND_CORRUPT_RECORDS_FAIL_CLOSED', () => {
  fs.mkdirSync(path.join(dir, '.keys'));
  const keyDir = path.join(dir, '.keys');
  fs.writeFileSync(path.join(keyDir, 'license_private.pem'), privatePem);
  const p = issuer.createPayload(base, now);
  const result = issuer.saveLicense({ keyDir, payload: p, expectedPublicKey: publicB64 });
  const doc = JSON.parse(fs.readFileSync(result.file, 'utf8'));
  assert.deepStrictEqual(issuer.verifyLicense(doc, publicB64), p);
  const records = issuer.loadRecords(keyDir);
  assert.strictEqual(records.length, 1); assert.strictEqual(records[0].machine_fingerprint, fp);
  assert.deepStrictEqual(records[0].authorized_packs, ['fcc']);
  fs.writeFileSync(path.join(keyDir, 'issued_licenses.json'), 'broken');
  const before = fs.readdirSync(keyDir);
  assert.throws(() => issuer.saveLicense({ keyDir, payload: p, expectedPublicKey: publicB64 }), /记录/);
  assert.deepStrictEqual(fs.readdirSync(keyDir), before);
});
test('ISSUER_TOOL_HAS_NO_KEY_GENERATION_OR_LOCAL_MACHINE_BINDING', () => {
  assert.ok(!/generateKeyPairSync|os\.cpus|networkInterfaces|Get-CimInstance/.test(toolSource));
});
async function cliSession(steps) {
  const { PassThrough, Writable } = require('stream');
  const { runCli } = require('../scripts/license-tool');
  const input = new PassThrough(); let text = '', offset = 0, index = 0;
  const output = new Writable({ write(chunk, encoding, done) {
    text += chunk.toString();
    const step = steps[index];
    if (step && text.slice(offset).includes(step[0])) {
      offset = text.length; index++;
      setImmediate(() => input.write(step[1] + '\n'));
    }
    done();
  } });
  const keyDir = fs.mkdtempSync(path.join(runRoot, 'cli-'));
  fs.writeFileSync(path.join(keyDir, 'license_private.pem'), privatePem);
  let timeout;
  try {
    await Promise.race([runCli({ keyDir, input, output, expectedPublicKey: publicB64 }), new Promise((_, reject) => {
      timeout = setTimeout(() => { input.end(); reject(new Error('CLI_INTERACTION_TIMEOUT: ' + text.slice(-600))); }, 10000);
    })]);
    assert.strictEqual(index, steps.length, 'CLI_ALL_STEPS_REACHED');
    return { keyDir, text };
  } finally { clearTimeout(timeout); input.end(); }
}
(async () => {
  const menu = '选择操作 [0-5]：';
  const normal = await cliSession([[menu, '2'], ['选择版本 [1/2/3]：', '3'], ['被授权方名称：', 'CLI客户'],
    ['有效天数 [默认365]：', '365'], ['宽限天数 [默认7]：', '30'], ['选择机器授权 [1/2，默认1]：', ''],
    ['粘贴客户激活页的32位机器码：', fp], ['选择工艺包范围 [1/2，默认1]：', '2'],
    ['授权工艺包编码：', 'fcc'], ['确认签发 [y/N]：', 'y'], [menu, '3'],
    ['选择补发来源 [1/2]：', '1'], ['原记录序号：', '1'], ['选择机器授权 [1/2，默认1]：', '1'],
    ['粘贴客户激活页的32位机器码：', 'a'.repeat(32)], ['重新计日 [1/2]：', '1'],
    ['确认签发 [y/N]：', 'y'], [menu, '0']]);
  const rows = issuer.loadRecords(normal.keyDir);
  assert.strictEqual(rows.length, 2);
  const first = issuer.verifyLicense(JSON.parse(fs.readFileSync(rows[0].file)), publicB64);
  const second = issuer.verifyLicense(JSON.parse(fs.readFileSync(rows[1].file)), publicB64);
  assert.strictEqual(first.machine_fingerprint, fp); assert.strictEqual(second.machine_fingerprint, 'a'.repeat(32));
  for (const field of ['expires_at', 'grace_days', 'features', 'authorized_packs']) assert.deepStrictEqual(second[field], first[field]);
  assert.deepStrictEqual(first.features.slice().sort(), currentFeatures.slice().sort());
  console.log('PASS ISSUER_REAL_CLI_ISSUE_AND_REISSUE'); passed++;
  const unbound = await cliSession([[menu, '2'], ['选择版本 [1/2/3]：', '3'], ['被授权方名称：', 'CLI显式不绑定'],
    ['有效天数 [默认365]：', ''], ['宽限天数 [默认7]：', ''], ['选择机器授权 [1/2，默认1]：', '2'],
    ['确认不限制使用电脑，请输入“不绑定机器”：', '不绑定机器'], ['选择工艺包范围 [1/2，默认1]：', ''],
    ['确认签发 [y/N]：', 'y'], [menu, '0']]);
  const unboundRow = issuer.loadRecords(unbound.keyDir)[0];
  assert.ok(!Object.hasOwn(issuer.verifyLicense(JSON.parse(fs.readFileSync(unboundRow.file)), publicB64), 'machine_fingerprint'));
  assert.deepStrictEqual(unboundRow.authorized_packs, ['*']);
  console.log('PASS ISSUER_REAL_CLI_EXPLICIT_UNBOUND'); passed++;
  const cancelled = await cliSession([[menu, '2'], ['选择版本 [1/2/3]：', '3'], ['被授权方名称：', '取消测试'],
    ['有效天数 [默认365]：', ''], ['宽限天数 [默认7]：', ''], ['选择机器授权 [1/2，默认1]：', '2'],
    ['确认不限制使用电脑，请输入“不绑定机器”：', ''], [menu, '0']]);
  assert.deepStrictEqual(fs.readdirSync(cancelled.keyDir), ['license_private.pem']);
  console.log('PASS ISSUER_REAL_CLI_UNCONFIRMED_UNBOUND_WRITES_NOTHING'); passed++;
  console.log(`LICENSE_ISSUER ${passed}/${passed} PASS; isolated=${dir}`);
})().catch(e => { console.error(e); process.exit(1); });
