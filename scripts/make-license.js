'use strict';
/**
 * 许可证制作工具
 *
 * 用法：
 *   node scripts/make-license.js [--setup]   首次运行生成密钥对，更新代码里的公钥
 *   node scripts/make-license.js              制作许可证（需先 --setup）
 *
 * 密钥文件存放：scripts/.keys/ （已在 .gitignore 排除，绝不提交！）
 */

const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');
const os     = require('os');

const KEY_DIR      = path.join(__dirname, '.keys');
const PRIV_FILE    = path.join(KEY_DIR, 'license_private.pem');
const PUB_DER_FILE = path.join(KEY_DIR, 'license_public_b64.txt');

// ── 许可证配置（按需修改）─────────────────────────────────────────────────────
const LICENSE_CONFIG = {
  tier:       'flagship',                                            // standard / enterprise / flagship
  licensee:   '工智策闭环测试授权',
  // 旗舰版全功能。
  // ⚠ 这份清单是【手工维护】的，漏一个键 = 对应功能在旗舰版里失效且不报任何错。
  //   两种失效形态**症状完全不同**，排查时先分清是哪一种：
  //     · 渲染层（`data-feature` / `featureVisible()`）——语义是「有证 = 按白名单显隐」，
  //       漏键表现为**入口静默消失**。历史上 V5.1 G1 的 econ.advanced / scaleup / doe
  //       三键就这么漏过，用户反复报"菜单又没了"。
  //     · 主进程（`requireFeature()`）——硬边界，漏键表现为**入口还在、一点就报
  //       `FEATURE_NOT_LICENSED`**。graph.retire 就是这一类（V6.7 J1 补登记）。
  //   新增 LicenseFeature 时必须同步加到这里；FEAT01 测试段交叉核对**两侧**并拦截。
  features:   [
    'ml.train', 'offline.cdp', 'multi.model.dispatch',
    'causal.dag', 'cognigraph.edit', 'graphrag.inference',
    'dxf.import', 'active.sampling',
    // V5.1 G1 模块分层显隐三键（补登记）：
    'econ.advanced', 'scaleup', 'doe',
    // V6.7 J1 补登记：只在主进程 requireFeature 硬挡、渲染层无 data-feature，
    // 因此旧版只扫渲染层的 FEAT01 对它结构性失明。
    'graph.retire',
  ],
  expires_at: new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString().slice(0, 10),  // 1年后
  grace_days: 30,
  // machine_fingerprint: ''   // 留空 = 不绑定机器
  // #22 已授权工艺包（process_code 列表）：['*'] 或留空 = 授权全部工艺包；
  //     如需限定，填具体 process_code，如 ['needle_coke', 'fcc']。
  authorized_packs: ['*'],
};
// ───────────────────────────────────────────────────────────────────────────────

const isSetup = process.argv.includes('--setup');

if (isSetup) {
  // ── 步骤一：生成密钥对 ────────────────────────────────────────────────────
  fs.mkdirSync(KEY_DIR, { recursive: true });

  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');

  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  fs.writeFileSync(PRIV_FILE, privPem, { mode: 0o600 });

  const pubDer  = publicKey.export({ type: 'spki', format: 'der' });
  const pubB64  = pubDer.toString('base64');
  fs.writeFileSync(PUB_DER_FILE, pubB64);

  console.log('\n✅ 密钥对已生成');
  console.log('  私钥文件（保密！）:', PRIV_FILE);
  console.log('  公钥 Base64:', pubB64);

  // ── 步骤二：自动更新 license-service.ts 里的公钥 ─────────────────────────
  const svcFile = path.join(__dirname, '..', 'src', 'services', 'license-service.ts');
  if (fs.existsSync(svcFile)) {
    let src = fs.readFileSync(svcFile, 'utf-8');
    src = src.replace(
      /const LICENSE_PUBLIC_KEY_B64 = '[^']+';/,
      `const LICENSE_PUBLIC_KEY_B64 = '${pubB64}';`
    );
    fs.writeFileSync(svcFile, src, 'utf-8');
    console.log('\n✅ license-service.ts 公钥已自动更新！');
    console.log('  请重新编译（npm run build）后生效。');
  }

  console.log('\n⚠️  重要：请立即备份 scripts/.keys/ 目录到安全位置！');
  console.log('  私钥丢失将无法签发新许可证，无法解决的话只能重新生成密钥对并重新颁发。\n');
  process.exit(0);
}

// ── 制作许可证 ──────────────────────────────────────────────────────────────
if (!fs.existsSync(PRIV_FILE)) {
  console.error('找不到私钥文件，请先运行：node scripts/make-license.js --setup');
  process.exit(1);
}

const privPem = fs.readFileSync(PRIV_FILE, 'utf-8');
const privateKey = crypto.createPrivateKey(privPem);

// 构建 payload
const payload = {
  version:    1,
  tier:       LICENSE_CONFIG.tier,
  licensee:   LICENSE_CONFIG.licensee,
  features:   LICENSE_CONFIG.features,
  issued_at:  new Date().toISOString(),
  expires_at: LICENSE_CONFIG.expires_at + 'T23:59:59.000Z',
  grace_days: LICENSE_CONFIG.grace_days,
};
if (LICENSE_CONFIG.machine_fingerprint) {
  payload.machine_fingerprint = LICENSE_CONFIG.machine_fingerprint;
}
// #22 仅在限定授权时写入字段（含 '*' 或留空表示全部授权，缺省即向后兼容）
if (Array.isArray(LICENSE_CONFIG.authorized_packs) && LICENSE_CONFIG.authorized_packs.length) {
  payload.authorized_packs = LICENSE_CONFIG.authorized_packs;
}

// 签名（与 license-service.ts _verifyAndParse 保持一致）
// 验证侧：payloadBuf = Buffer.from(payloadB64, 'base64') → 对 payloadBuf 验签
// 所以签名侧也必须对 payloadBuf（即原始 JSON bytes）签名，不是对 payloadB64 字符串签名
const payloadJsonBytes = Buffer.from(JSON.stringify(payload));   // 原始 JSON bytes
const payloadB64       = payloadJsonBytes.toString('base64');    // Base64 编码（存入 payload 字段）
const signature        = crypto.sign(null, payloadJsonBytes, privateKey);  // 对原始 bytes 签名
const signatureB64     = signature.toString('base64');

const license = JSON.stringify({ payload: payloadB64, signature: signatureB64 }, null, 2);

// 写输出文件
const outFile = path.join(__dirname, '.keys', `license_${LICENSE_CONFIG.tier}_${Date.now()}.json`);
fs.writeFileSync(outFile, license);

console.log('\n✅ 许可证已生成！');
console.log('  文件:', outFile);
console.log('  版本:', LICENSE_CONFIG.tier, '/ 被授权方:', LICENSE_CONFIG.licensee);
console.log('  功能:', LICENSE_CONFIG.features.join(', '));
console.log('  已授权工艺包:', (LICENSE_CONFIG.authorized_packs || []).join(', ') || '（全部）');
console.log('  到期:', LICENSE_CONFIG.expires_at);
console.log('\n📋 在 App「许可证管理」页面把以下 JSON 粘贴进去：\n');
console.log(license);
console.log();
