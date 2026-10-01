'use strict';
/**
 * V6.8 S3-1：给仓库里的 resources/industry-packs/fcc.cgpack 写入化验方法与重复性参考值（一次性、可重复执行）。
 *
 * 不整体重跑 build-industry-packs.js：仓库里的 fcc.cgpack（1.1.0）与生成脚本（1.0.0）已有分叉，整包重生成会冲掉后续改动。
 * 本脚本只改 field_dictionary 里登记的化验字段，版本号升到 1.2.0，用与导入校验同一个 computePackHash 重算 sha256。
 * 用法：npm run build（需要 dist）后 node scripts/apply-fcc-lab-methods.js
 */
const fs = require('fs');
const path = require('path');
const R = path.resolve(__dirname, '..');
const { serializePack, parsePackFile } = require(path.join(R, 'dist/services/industry-pack-service'));
const { applyFccLabMethods, FCC_LAB_METHODS } = require('./lib/fcc-lab-methods');

const FILE = path.join(R, 'resources', 'industry-packs', 'fcc.cgpack');
const parsed = parsePackFile(fs.readFileSync(FILE, 'utf-8'));
const changed = applyFccLabMethods(parsed.payload);
if (changed !== Object.keys(FCC_LAB_METHODS).length) {
  throw new Error(`FCC 包里应有 ${Object.keys(FCC_LAB_METHODS).length} 个化验字段，实际匹配 ${changed} 个`);
}
const manifest = { ...parsed.manifest, version: '1.2.0' };
fs.writeFileSync(FILE, serializePack({ manifest, payload: parsed.payload }), 'utf-8');
console.log(`✓ fcc.cgpack：${changed} 个化验字段写入方法与重复性参考值，版本 ${manifest.version}`);
