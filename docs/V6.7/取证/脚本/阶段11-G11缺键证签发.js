'use strict';
/**
 * G11 两组对照的 B 组素材：**缺 `graph.retire` 键的旗舰证**。
 *
 * ## 为什么不重新跑 `make-license.js`
 *
 * 重新签会同时换掉 `issued_at`、`expires_at`（脚本按"今天 + 365 天"算）等字段，
 * 两组对照就不再只差那一个键——被拒时无法排除"是不是过期/别的字段害的"。
 * 本脚本改为**读现有旗舰证的 payload、只摘掉 features 里的 `graph.retire`、原样重签**，
 * 于是两份证**逐字段相同，只差一个数组元素**。这是"许可闸拦的"这条结论的前提。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段11-G11缺键证签发.js
 * 产物：scripts/.keys/license_flagship_missing_graph_retire.json（不入库，.keys 已被 .gitignore 排除）
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..', '..', '..');
const keyDir = path.join(root, 'scripts', '.keys');
const SRC = path.join(keyDir, 'license_flagship_1789211988705.json');
const OUT = path.join(keyDir, 'license_flagship_missing_graph_retire.json');
const DROPPED = 'graph.retire';

const privateKey = crypto.createPrivateKey(fs.readFileSync(path.join(keyDir, 'license_private.pem'), 'utf-8'));

const src = JSON.parse(fs.readFileSync(SRC, 'utf-8'));
const payload = JSON.parse(Buffer.from(src.payload, 'base64').toString('utf-8'));

if (!Array.isArray(payload.features) || !payload.features.includes(DROPPED)) {
  console.error(`源证里没有 ${DROPPED}，两组对照的前提不成立`);
  process.exit(1);
}
const before = payload.features.slice();
payload.features = payload.features.filter((f) => f !== DROPPED);

// 与 license-service._verifyAndParse 一致：对**原始 JSON bytes** 签名，不是对 base64 字符串。
const bytes = Buffer.from(JSON.stringify(payload));
const license = {
  payload: bytes.toString('base64'),
  signature: crypto.sign(null, bytes, privateKey).toString('base64'),
};
fs.writeFileSync(OUT, JSON.stringify(license, null, 2), 'utf-8');

// 自检：除 features 外逐字段必须与源证相同，且 features 只少了那一个。
const srcPayload = JSON.parse(Buffer.from(src.payload, 'base64').toString('utf-8'));
const diff = Object.keys(srcPayload).filter((k) => k !== 'features'
  && JSON.stringify(srcPayload[k]) !== JSON.stringify(payload[k]));
if (diff.length) {
  console.error(`两份证除 features 外还有差异字段：${diff.join(', ')} —— 对照不成立`);
  process.exit(1);
}
console.log(JSON.stringify({
  out: OUT,
  features_before: before.length,
  features_after: payload.features.length,
  dropped: DROPPED,
  other_fields_identical: true,
}, null, 2));
