'use strict';
/**
 * V6.8 H18：给仓库里的 resources/industry-packs/*.cgpack 写入禁调类约束规则的结构化绑定（可重复执行）。
 *
 * 不整体重跑 build-industry-packs.js（理由同 apply-fcc-lab-methods.js：仓库里的包与生成脚本已有分叉）。
 * 只改登记过的规则，版本号补丁位 +1（已含绑定的包不再升版本），用与导入校验同一个 computePackHash 重算 sha256。
 * 用法：npm run build（需要 dist）后 node scripts/apply-constraint-bindings.js
 */
const fs = require('fs');
const path = require('path');
const R = path.resolve(__dirname, '..');
const { serializePack, parsePackFile } = require(path.join(R, 'dist/services/industry-pack-service'));
const { CONSTRAINT_BINDINGS, applyConstraintBindings } = require('./lib/constraint-bindings');

let total = 0;
for (const file of Object.keys(CONSTRAINT_BINDINGS)) {
  const full = path.join(R, 'resources', 'industry-packs', file);
  const parsed = parsePackFile(fs.readFileSync(full, 'utf-8'));
  const already = (parsed.payload.constraint_rules || []).filter(r => r.binding_form).length;
  const changed = applyConstraintBindings(file, parsed.payload);
  const parts = String(parsed.manifest.version || '1.0.0').split('.').map(n => parseInt(n, 10) || 0);
  while (parts.length < 3) parts.push(0);
  if (already < changed) parts[2] += 1;
  const manifest = { ...parsed.manifest, version: parts.join('.') };
  fs.writeFileSync(full, serializePack({ manifest, payload: parsed.payload }), 'utf-8');
  total += changed;
  console.log(`✓ ${file}：${changed} 条禁调规则写入结构化绑定，版本 ${manifest.version}`);
}
console.log(`合计 ${total} 条`);
