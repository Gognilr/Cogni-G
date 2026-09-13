'use strict';
/**
 * V6.7 D1/D2 · 人语标签门（`npm run human:label-check`；`--sync-i18n` 顺带回写 en.js）
 *
 * ── 守什么 ─────────────────────────────────────────────────────────────────
 *  ① **源码里出现的每一个审计动作码，都必须在 `src/renderer/human-labels.js` 里有中文名。**
 *     起线实测：源码 174 个动作码，109 个没有中文名；活动库 `audit_logs` 里
 *     **91.7%（6686/7293）的行在界面上显示的是裸英文码**，出现的 17 种只有 2 种被映射。
 *     旧映射表 `auditActionLabels` 攒到 86 条，却是"用户投诉一条补一条"攒出来的，
 *     从来没有门盯着——所以补齐之外必须立门，否则下一批新码照样漏。
 *  ② **注册表里的中文，必须在 `locales/en.js` 里有英文词条**（契约 §二.6 i18n 当场完成）。
 *     这些标签经 `t(map[code])` 消费，i18n-check 静态发现不了，只能由本门守。
 *  ③ **渲染层不得再自建审计动作码 → 中文的映射表**（单一事实源）。
 *
 * ── 防恒真 ─────────────────────────────────────────────────────────────────
 * 若扫描正则失效导致"一个动作码都没扫到"，①会平凡通过。故设下限 CODE_FLOOR。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const REGISTRY = path.join(ROOT, 'src', 'renderer', 'human-labels.js');
const EN_PATH = path.join(ROOT, 'src', 'renderer', 'locales', 'en.js');
const SYNC = process.argv.includes('--sync-i18n');

/** 源码里能扫到的审计动作码下限（防正则退化导致恒真）。实测 174；**不得为过门调小**。 */
const CODE_FLOOR = 150;

const H = require(REGISTRY);
const errors = [];

function walkTs(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkTs(full, out);
    else if (e.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

// ── ① 动作码覆盖 ────────────────────────────────────────────────────────────
const codes = new Set();
for (const f of walkTs(path.join(ROOT, 'src'))) {
  const src = fs.readFileSync(f, 'utf-8');
  for (const m of src.matchAll(/action_?[Cc]ode\s*[:=]\s*'([A-Za-z0-9_]+)'/g)) codes.add(m[1]);
}
const all = [...codes].sort();
if (all.length < CODE_FLOOR) {
  errors.push(`只从源码里扫到 ${all.length} 个审计动作码（下限 ${CODE_FLOOR}）——扫描正则很可能已失效，本门此刻的"通过"不可信`);
}
const missingLabel = all.filter((c) => !H.AUDIT[c]);
if (missingLabel.length) {
  errors.push(`${missingLabel.length} 个审计动作码没有中文名（审计中心与任务报告会直接显示裸英文码）。请在 src/renderer/human-labels.js 的 AUDIT 表里登记：`);
  for (const c of missingLabel.slice(0, 40)) errors.push(`    ${c}`);
  if (missingLabel.length > 40) errors.push(`    …另有 ${missingLabel.length - 40} 个`);
}

// ── ② 英文词条覆盖 ──────────────────────────────────────────────────────────
const enSrc = fs.readFileSync(EN_PATH, 'utf-8');
const enHas = (zh) => enSrc.includes(`"${zh}"`) || enSrc.includes(`'${zh}'`);
const zhValues = new Set();
for (const v of Object.values(H.AUDIT)) zhValues.add(v);
for (const table of Object.values(H.ENUMS)) for (const v of Object.values(table)) zhValues.add(v);
// V6.7 H1：诊断码的中文也要有英文词条（英文词条由代号自动派生，见 human-labels.js）
for (const v of Object.values(H.REASONS)) zhValues.add(v);
for (const [, label] of H.REASON_PREFIXES) zhValues.add(label);
const missingEn = [...zhValues].filter((zh) => !enHas(zh)).sort();

if (SYNC && missingEn.length) {
  const lines = missingEn.map((zh) => {
    const en = H.EN[zh];
    if (!en) return null;
    return `  ${JSON.stringify(zh)}: ${JSON.stringify(en)},`;
  });
  const unknown = missingEn.filter((zh) => !H.EN[zh]);
  if (unknown.length) {
    console.error(`[human-label-check] 无法同步：以下中文在 human-labels.js 的 EN 表里没有英文：\n  ${unknown.join('\n  ')}`);
    process.exit(1);
  }
  const marker = '  // ── 审计操作日志动态 key（auditActionLabels[code] 经 t(map[code]) 消费 + 详情键标签，extract 无法静态发现，#15③）──';
  if (!enSrc.includes(marker)) {
    console.error('[human-label-check] en.js 里找不到动态 key 段落标记，拒绝盲目插入');
    process.exit(1);
  }
  const nl = enSrc.includes('\r\n') ? '\r\n' : '\n';
  const block = [marker, '  // ── V6.7 D1/D2：由 human-labels.js 的 EN 表生成，勿手改（npm run human:label-check -- --sync-i18n）──']
    .concat(lines).join(nl);
  fs.writeFileSync(EN_PATH, enSrc.replace(marker, block), 'utf-8');
  console.log(`[human-label-check] 已向 en.js 补入 ${lines.length} 条英文词条`);
} else if (missingEn.length) {
  errors.push(`${missingEn.length} 条人语标签缺英文词条（英文界面会露中文）。跑 \`npm run human:label-check -- --sync-i18n\` 自动补入：`);
  for (const zh of missingEn.slice(0, 20)) errors.push(`    ${zh}`);
  if (missingEn.length > 20) errors.push(`    …另有 ${missingEn.length - 20} 条`);
}

// ── ③ 渲染层不得自建审计动作码映射表 ───────────────────────────────────────
function walkJs(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'locales') walkJs(full, out); }
    else if (e.name.endsWith('.js')) out.push(full);
  }
  return out;
}
const rogue = [];
for (const f of walkJs(path.join(ROOT, 'src', 'renderer'))) {
  if (path.basename(f) === 'human-labels.js') continue;
  const src = fs.readFileSync(f, 'utf-8');
  // 判据必须是「动作码 → **中文** 的映射」。同一批 key 也用于 tag 样式类映射
  // （page-audit-center.js 的 `TASK_SUBMITTED: 'tag-ready'`），那是配色不是人语，
  // 只看 key 会把它一起误判——所以要求**值里含中日韩字符**。
  for (const m of src.matchAll(/\{[^{}]*\}/g)) {
    const pairs = [...m[0].matchAll(/(^|[{,\s])([A-Za-z][A-Za-z0-9_]{4,})\s*:\s*'([^']*)'/g)];
    const known = pairs.filter((x) => H.AUDIT[x[2]] && /[一-龥]/.test(x[3])).map((x) => x[2]);
    if (known.length >= 3) {
      rogue.push(`${path.relative(ROOT, f).split(path.sep).join('/')}  含 ${known.length} 个已登记动作码 → 中文的自建映射（例：${known.slice(0, 3).join(', ')}）`);
      break;
    }
  }
}
if (rogue.length) {
  errors.push('渲染层出现自建的审计动作码映射表（人语必须来自 human-labels.js 这一个源）：');
  for (const r of rogue) errors.push(`    ${r}`);
}

// ── ④ 诊断原因码：普查覆盖率（上限只降不升）+ 渲染层必须走 reason() ──────────
//
// 为什么是"普查 + 上限"而不是"必须全覆盖"：这批码里有一部分是服务层按字段名/规则名
// **拼出来的动态码**（FIELD_SAFE_RANGE_<field> 等），不可穷举；硬性零容忍会逼着把
// 噪声（步骤名、状态枚举）也塞进注册表，反而稀释了这张表的含义。所以口径是：
// 静态可归因到 reason 字段的码，未登记数量**只降不升**；运行期未登记的码照常显示代号。
const REASON_FIELDS = /(reason_codes|reasonCodes|failure_code|failureCode|abandonment_reasons|abandonmentReasons|no_feasible_reason_codes|abstain_reasons)/;
/** 这些是步骤名/状态枚举/审计动作码，不是诊断原因码，不纳入普查。 */
const NOT_A_REASON = new Set([
  'O1_CONSTRAINTS', 'O2_ADMISSION', 'O3_ROBUST', 'O4_STRESS', 'O5_SHIELD', 'C6_RECEIPT',
  'ACCEPTED', 'REJECTED', 'CONDITIONAL', 'BLOCKED', 'BLOCK', 'PASS', 'FAIL', 'PENDING',
  'APPROVED', 'READY', 'AVAILABLE', 'MISSING', 'UNKNOWN', 'EVALUATED', 'ABANDONED',
  'DEGRADED', 'ROBUST', 'PREDICT', 'UNCERTAINTY', 'IN_DOMAIN', 'ABSTAIN', 'CALIBRATED',
  'QUALIFIED', 'VALID', 'DUPLICATE', 'NON_DOMINATED', 'WITHIN', 'NEAR_BOUNDARY',
  'CANCELLED', 'FAILED', 'COMPLETED', 'SUCCEEDED', 'MAIN_PROCESS',
]);
/** 未登记诊断码上限：实测值即基线，**不得为过门调大**。 */
const UNREGISTERED_REASON_CEILING = 0;

const reasonCandidates = new Set();
for (const f of walkTs(path.join(ROOT, 'src'))) {
  const lines = fs.readFileSync(f, 'utf-8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!REASON_FIELDS.test(line)) return;
    const block = lines.slice(i, i + 7).join('\n');
    for (const m of block.matchAll(/'([A-Z][A-Z0-9_]{3,})'/g)) {
      if (!NOT_A_REASON.has(m[1]) && !H.AUDIT[m[1]]) reasonCandidates.add(m[1]);
    }
  });
}
const known = (code) => !!H.REASONS[code] || H.REASON_PREFIXES.some(([p]) => code.startsWith(p));
const unregisteredReasons = [...reasonCandidates].filter((c) => !known(c)).sort();
if (reasonCandidates.size < 40) {
  errors.push(`只扫到 ${reasonCandidates.size} 个诊断码候选（正常 >40）——扫描正则可能已失效`);
}
if (unregisteredReasons.length > UNREGISTERED_REASON_CEILING) {
  errors.push(`${unregisteredReasons.length} 个诊断原因码没有中文名，超过上限 ${UNREGISTERED_REASON_CEILING}（页面会直接显示裸代号）。请在 human-labels.js 的 REASONS 里登记：\n      ${unregisteredReasons.join('\n      ')}`);
}

// 渲染层展示诊断码必须走 reason()/reasonText()，不得把原始数组直接 join 上屏
const decisionCenter = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'pages', 'page-decision-center.js'), 'utf-8');
if (/reasons\.join\(/.test(decisionCenter)) {
  errors.push('page-decision-center.js 仍把诊断码数组直接 join 上屏；必须经 HumanLabels.reason() 做「中文 + 代号」双显');
}
if (!/HumanLabels\.reason\(/.test(decisionCenter)) {
  errors.push('page-decision-center.js 没有调用 HumanLabels.reason()：诊断码人语化未真正接入页面');
}

console.log('[human-label-check] 人语标签门');
console.log(`  诊断原因码：注册表 ${Object.keys(H.REASONS).length} 条 + ${H.REASON_PREFIXES.length} 条前缀规则；静态候选 ${reasonCandidates.size} 个，其中未登记 ${unregisteredReasons.length}（上限 ${UNREGISTERED_REASON_CEILING}）`);
if (unregisteredReasons.length) console.log(`  未登记清单：${unregisteredReasons.join(', ')}`);
console.log(`  源码审计动作码 ${all.length}，注册表 ${Object.keys(H.AUDIT).length} 条，枚举域 ${Object.keys(H.ENUMS).length} 个`);
if (errors.length) {
  console.error('\n[human-label-check] 失败：');
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
console.log(`[human-label-check] 通过：${all.length} 个动作码全部有中文名，${zhValues.size} 条标签英文词条齐全，无自建映射表。`);
process.exit(0);
