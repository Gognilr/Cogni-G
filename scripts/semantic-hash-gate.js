'use strict';

/**
 * V6.3 H1 static gate.
 *
 * The inventory deliberately scans every production createHash() call and
 * assigns one of the five H1 classes. Classification is conservative and is
 * printed for review; the hard gate is narrower: no new direct
 * `createHash('sha256').update(JSON.stringify(...))` call may appear.
 *
 * 2026-08-06: the frozen-legacy baseline is now **empty** — every pre-existing
 * direct structured hash has been migrated to `semanticHashRef` /
 * `semanticSha256Hex`. Any new direct site therefore fails outright; adding one
 * back requires an explicit entry in `LEGACY_DIRECT_BASELINE` with a stated
 * reason, not a silent bump.
 */
const fs = require('fs');
const path = require('path');

const ROOT = process.env.SEMANTIC_HASH_GATE_ROOT
  ? path.resolve(process.env.SEMANTIC_HASH_GATE_ROOT)
  : path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'src');
const DIRECT_STRUCTURED = /(?:createHash|\.createHash)\s*\(\s*['"]sha256['"]\s*\)[\s\S]{0,160}?\.update\s*\(\s*JSON\.stringify\s*\(/g;

// V6.3 O-6：只查“相邻写法”会被一次赋值绕过——
//   const body = JSON.stringify(value); createHash('sha256').update(body)
// 与直接内联在语义上完全相同，却不被上面的相邻正则命中。故补一条轻量数据流：
// 先收集本文件中由 JSON.stringify 直接赋值的绑定名，再看 sha256 摘要是否 update 了它们。
//
// 覆盖边界（如实声明，不得表述为“任意间接写法都已被拦截”）：只跟踪**同文件内的直接赋值**，
// 不做跨函数、跨模块、经参数或经数组/对象成员的传播分析。要做实需要 AST + 作用域分析，
// 属于独立任务；在此之前本门的正确表述是「相邻写法与同文件一次赋值间接写法已被拦截」。
const STRINGIFY_BINDING = /(?:^|[\s;{(,])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[\w<>[\]|. ]+\s*)?=\s*JSON\.stringify\s*\(/g;
const STRINGIFY_REASSIGN = /(?:^|[\s;{(,])([A-Za-z_$][\w$]*)\s*=\s*JSON\.stringify\s*\(/g;
const SHA256_UPDATE_IDENT = /(?:createHash|\.createHash)\s*\(\s*['"]sha256['"]\s*\)[\s\S]{0,160}?\.update\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]/g;

/** 统计同文件内“先 JSON.stringify 存变量、再喂给 sha256 摘要”的间接结构化直哈希处数。 */
function countIndirectStructured(source) {
  const bindings = new Set();
  for (const re of [STRINGIFY_BINDING, STRINGIFY_REASSIGN]) {
    re.lastIndex = 0;
    let hit;
    while ((hit = re.exec(source)) !== null) bindings.add(hit[1]);
  }
  if (bindings.size === 0) return 0;
  SHA256_UPDATE_IDENT.lastIndex = 0;
  let count = 0;
  let hit;
  while ((hit = SHA256_UPDATE_IDENT.exec(source)) !== null) {
    if (bindings.has(hit[1])) count += 1;
  }
  return count;
}

// 基线含义：**冻结存量，不是认可写法**。只降不升；某处迁到 semanticHashRef 后必须同步调小。
//
// 2026-08-06 O-6：扩展间接写法检测后新暴露 6 处存量，一度以"摘要已落库/已外发，换算法会让
// 历史行失配"为由冻结。该理由**不成立**——本系统尚未进入生产，库里全是种子数据，没有需要
// 保护的历史行。这 6 处（outbound-security-repository / economic-calc-service /
// economic-traceability-service ×2 / external-model-call-service ×2 含 C5 派生上下文 /
// outbound/context-envelope）已全部迁到 semanticHashRef，条目随之从本基线移除。
//
// 2026-08-06 收尾：剩余 15 处（V6.3 H1 立项时就在的相邻写法存量）已全部迁完，基线**清空**。
// 迁移取舍见各站点注释，三类：
//   ① 自由承载位置 → 存完整 `semanticHashRef` 引用串；
//   ② 承载位置硬校验 64 位十六进制（列 CHECK / normalizeSha256 / SHA256.test / isSha256），
//      或摘要要拼进固定形状的标识（`i7-<32hex>`、`m3:<hex>`）→ `semanticSha256Hex` 取裸摘要，
//      域分隔仍在预映射里；
//   ③ `recommendation-effectiveness-service` 与 formal-training 共用 `dataset_sha256` 列，
//      对方按 `datasetSha256()` 重算比对 → 迁到同一套规范化与同一算法，而不是语义引用。
//
// 基线为空**不等于**"全仓不可能再出现直哈希"——它意味着：任何新增的直接结构化哈希都会被
// 本门直接判红，没有既存条目可以搭便车。要新增只能显式往这张表里加，并写清为什么。
const LEGACY_DIRECT_BASELINE = Object.freeze({});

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
const indirectSites = new Map();
const inventory = [];
for (const file of files(SOURCE)) {
  const source = fs.readFileSync(file, 'utf8');
  const rel = relative(file);
  const adjacent = (source.match(DIRECT_STRUCTURED) || []).length;
  const indirect = countIndirectStructured(source);
  if (adjacent + indirect > 0) direct.set(rel, adjacent + indirect);
  if (indirect > 0) indirectSites.set(rel, indirect);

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
console.log(`[semantic-hash-gate] of which indirect (JSON.stringify → binding → sha256): ${Array.from(indirectSites.values()).reduce((a, b) => a + b, 0)}`);
console.log('[semantic-hash-gate] coverage: adjacent form + same-file single-assignment indirect form; cross-function/cross-module flow is NOT analysed');

if (defects.length) {
  console.error('New direct structured JSON SHA is forbidden; use semanticHashRef(domain, value, version):');
  defects.forEach(defect => console.error(` - ${defect}`));
  process.exit(1);
}
console.log('[semantic-hash-gate] PASS');
