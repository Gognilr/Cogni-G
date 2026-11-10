'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
// 与当前客户端生产公钥及全量特性表由专项交叉核验，禁止在注册机内换钥。
const PRODUCTION_PUBLIC_KEY_B64 = 'MCowBQYDK2VwAyEAAX4qtSeqIoOJx/vfR5mlCtjsrl5SxVKUsvaZ7pZQDOU=';
const TIER_FEATURES = {
  standard: ['ml.train', 'offline.cdp'],
  enterprise: ['ml.train', 'offline.cdp', 'multi.model.dispatch', 'econ.advanced'],
  flagship: ['ml.train', 'offline.cdp', 'multi.model.dispatch', 'causal.dag',
    'cognigraph.edit', 'graphrag.inference', 'dxf.import', 'active.sampling',
    'econ.advanced', 'scaleup', 'doe', 'graph.retire'],
};
function integer(value, label, min, max) {
  if (!/^\d+$/.test(String(value))) throw new Error(label + '必须是整数');
  const n = parseInt(String(value), 10);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(label + `必须在 ${min}–${max} 之间`);
  return n;
}
function binding(input) {
  const fp = String(input.machineFingerprint || '').trim().toLowerCase();
  if (input.allowUnbound === true) {
    if (fp) throw new Error('不绑定授权不得同时提供机器码');
    return undefined;
  }
  if (!/^[a-f0-9]{32}$/.test(fp)) throw new Error('请粘贴客户激活页的完整机器码（32位十六进制），不可留空');
  return fp;
}
function packs(value, allowLegacyEmpty = false) {
  if (!Array.isArray(value) || (!allowLegacyEmpty && value.length === 0)) throw new Error('请选择授权工艺包');
  if (value.some(v => typeof v !== 'string' || !/^(?:\*|[a-zA-Z0-9_-]+)$/.test(v))) throw new Error('授权工艺包编码无效');
  if (value.includes('*') && value.length !== 1) throw new Error('全部工艺包不能与限定工艺包混用');
  return [...new Set(value)];
}
function createPayload(input, now = new Date()) {
  if (!Object.hasOwn(TIER_FEATURES, input.tier)) throw new Error('请选择有效的授权版本');
  const licensee = typeof input.licensee === 'string' ? input.licensee.trim() : '';
  if (!licensee || licensee.length > 200) throw new Error('被授权方名称不能为空且不得超过200字');
  const days = integer(input.days, '有效天数', 1, 36500);
  const grace = integer(input.graceDays ?? 7, '宽限天数', 0, 36500);
  const fingerprint = binding(input);
  const payload = { version: 1, tier: input.tier, licensee,
    features: [...TIER_FEATURES[input.tier]], issued_at: now.toISOString(),
    expires_at: new Date(now.getTime() + days * 86400000).toISOString(), grace_days: grace,
    authorized_packs: packs(input.authorizedPacks) };
  if (fingerprint) payload.machine_fingerprint = fingerprint;
  return payload;
}
function reissuePayload(old, input, now = new Date()) {
  if (old.version !== 1 || !Object.hasOwn(TIER_FEATURES, old.tier) ||
      !old.licensee || !Array.isArray(old.features) || !old.features.length ||
      old.features.some(v => typeof v !== 'string' || !v)) throw new Error('原许可证内容无效');
  const fingerprint = binding(input);
  const expires = input.days === undefined ? new Date(old.expires_at)
    : new Date(now.getTime() + integer(input.days, '有效天数', 1, 36500) * 86400000);
  if (!Number.isFinite(expires.getTime()) || expires <= now) throw new Error('原到期时间已过或无效，请选择续期并填写有效天数');
  const payload = { version: 1, tier: old.tier, licensee: old.licensee,
    features: [...old.features], issued_at: now.toISOString(), expires_at: expires.toISOString(),
    grace_days: integer(old.grace_days ?? 7, '宽限天数', 0, 36500),
    authorized_packs: packs(old.authorized_packs ?? [], true) };
  if (fingerprint) payload.machine_fingerprint = fingerprint;
  return payload;
}
function publicKey(b64) { return crypto.createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' }); }
function signLicense(payload, privatePem, expectedPublicKey = PRODUCTION_PUBLIC_KEY_B64) {
  const key = crypto.createPrivateKey(privatePem);
  const actual = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
  if (actual !== expectedPublicKey) throw new Error('签发私钥与当前客户端生产公钥不匹配，已拒绝签发；请恢复原配套密钥，勿生成新密钥');
  const bytes = Buffer.from(JSON.stringify(payload));
  return { payload: bytes.toString('base64'), signature: crypto.sign(null, bytes, key).toString('base64') };
}
function verifyLicense(doc, expectedPublicKey = PRODUCTION_PUBLIC_KEY_B64) {
  if (!doc || typeof doc.payload !== 'string' || typeof doc.signature !== 'string') throw new Error('许可证文件结构无效');
  const bytes = Buffer.from(doc.payload, 'base64');
  if (!crypto.verify(null, bytes, publicKey(expectedPublicKey), Buffer.from(doc.signature, 'base64'))) throw new Error('许可证签名无效');
  const payload = JSON.parse(bytes.toString('utf8'));
  if (payload.version !== 1 || !Object.hasOwn(TIER_FEATURES, payload.tier) ||
    !Array.isArray(payload.features) || !payload.issued_at || !payload.expires_at) throw new Error('许可证内容无效');
  return payload;
}
function loadRecords(keyDir) {
  const file = path.join(keyDir, 'issued_licenses.json');
  if (!fs.existsSync(file)) return [];
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(value) || value.some(r => !r || typeof r.file !== 'string' || typeof r.id !== 'string')) throw new Error('格式不符');
    return value;
  } catch { throw new Error('签发记录无法读取或格式损坏；已停止，不会覆盖原记录'); }
}
function saveLicense({ keyDir, payload, expectedPublicKey = PRODUCTION_PUBLIC_KEY_B64, notes = '' }) {
  const records = loadRecords(keyDir);
  const privateFile = path.join(keyDir, 'license_private.pem');
  if (!fs.existsSync(privateFile)) throw new Error('找不到原签发私钥，请将原配套 .keys 放到注册机旁边；不要生成新密钥');
  const license = signLicense(payload, fs.readFileSync(privateFile, 'utf8'), expectedPublicKey);
  verifyLicense(license, expectedPublicKey);
  const id = 'LIC-' + crypto.randomUUID();
  const file = path.join(keyDir, 'license_' + payload.tier + '_' + id.slice(4) + '.json');
  const temp = path.join(keyDir, 'issued_licenses.' + id.slice(4) + '.tmp');
  const record = { id, ...payload, machine_fingerprint: payload.machine_fingerprint || null, file, notes };
  fs.writeFileSync(file, JSON.stringify(license, null, 2) + '\n', { flag: 'wx' });
  try {
    fs.writeFileSync(temp, JSON.stringify([...records, record], null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temp, path.join(keyDir, 'issued_licenses.json'));
  } catch (e) {
    fs.unlinkSync(file);
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
    throw e;
  }
  return { file, record };
}
module.exports = { PRODUCTION_PUBLIC_KEY_B64, TIER_FEATURES, integer, binding, packs,
  createPayload, reissuePayload, signLicense, verifyLicense, loadRecords, saveLicense };
