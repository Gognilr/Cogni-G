'use strict';
/**
 * V6.7 C1 · 表头跟随列内容门（`npm run table:align-check`）
 *
 * ── 守什么 ─────────────────────────────────────────────────────────────────
 * 「数值列右对齐、标识符列左对齐、**表头跟随该列内容**」这条口径，由三处共同保证：
 *   · styles.css 的 `.mono`（等宽，不改对齐）/ `.mono-num`（等宽 + 右对齐）；
 *   · `.col-num` / `.col-left` / `.col-center` 列对齐工具类（表头与单元格共用）；
 *   · 本门：逐表比对第 i 列的 `<th>` 与 `<td>`，右对齐的单元格必须有右对齐的表头。
 *
 * 起因是负责人 2026-09-12 手记第 4 条：映射表表头贴左、内容贴右，中间空一片。
 * 根因是 `.mono` 把「等宽字体」和「text-align:right」绑死了，而它被大量用在
 * 位号、字段编码、批号、任务码、文件名、时间戳这些**非数值**列上。
 *
 * ── 配对必须宁可跳过、不可错配 ─────────────────────────────────────────────
 * 渲染层是字符串拼 HTML，`<thead>` 与行模板未必相邻。两条策略都要求**列数相等**：
 *   ① 正向：紧随 `<th>` 组其后、且落在**同一个 `<table>` 字面量内**的第一组 `<td>`；
 *   ② 反向：行模板写在 thead 之前（`var rows = xs.map(...)` 后再拼表）时，取紧邻其前、
 *      距离 2500 字符内的那一组 `<td>`。
 * 开发中曾用「数量相同就配」，实测把 `page-scaleup-center.js` 的一张表配到了另一张表的
 * 行模板上（把日期列判成了数值列）。因此两条策略都加了边界约束，配不上就计入 unpaired。
 *
 * ── 防恒真 ─────────────────────────────────────────────────────────────────
 * 若正则失效导致一张表都配不上，本门会「没有不一致 → 绿」。所以显式设可配对下限：
 * 低于 PAIRED_FLOOR 即判失败（解析退化与真实修复长得不一样，必须能区分）。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');

/** 可配对表头组下限（防解析退化导致恒真）。实测值 118；**不得为过门调小**。 */
const PAIRED_FLOOR = 100;
/** 配不上的表头组上限：这些表的表头对齐无人看守，属已声明的覆盖缺口，只降不升。 */
const UNPAIRED_CEILING = 44;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'locales' || e.name === 'assets') continue;
      walk(full, out);
    } else if (e.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/** 单元格是否「右对齐」：显式列类、数值类，或内联 text-align:right。 */
function isRightAligned(tag) {
  return /\bmono-num\b|\bcol-num\b|\bcol-right\b|\bnumeric\b/.test(tag) || /text-align\s*:\s*right/.test(tag);
}
/** 表头是否已经有明确对齐意图（任意一种都算"作者已表态"，不强求非得是 col-num）。 */
function headerHasAlignment(tag) {
  return /\bcol-num\b|\bcol-right\b|\bcol-center\b|\bcol-left\b/.test(tag) || /text-align/.test(tag);
}

let paired = 0;
let unpaired = 0;
const mismatches = [];

for (const file of walk(RENDERER)) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const src = fs.readFileSync(file, 'utf-8');

  const thGroups = [];
  const tdGroups = [];
  const tagRe = /<(th|td)\b[^>]*>/g;
  let m;
  let cur = null;
  while ((m = tagRe.exec(src))) {
    const kind = m[1];
    if (!cur || cur.kind !== kind || m.index - cur.end > 900) {
      cur = { kind, items: [], start: m.index, end: m.index + m[0].length };
      (kind === 'th' ? thGroups : tdGroups).push(cur);
    }
    cur.items.push({ tag: m[0], index: m.index });
    cur.end = m.index + m[0].length;
  }

  for (const tg of thGroups) {
    const next = tdGroups.filter((g) => g.start > tg.end).sort((a, b) => a.start - b.start)[0];
    const closeAt = src.indexOf('</table>', tg.end);
    const sameTable = next && (closeAt === -1 || next.start < closeAt);
    let cand = (next && sameTable && next.items.length === tg.items.length) ? next : null;
    if (!cand) {
      const prev = tdGroups.filter((g) => g.end < tg.start).sort((a, b) => b.end - a.end)[0];
      if (prev && prev.items.length === tg.items.length && (tg.start - prev.end) < 2500) cand = prev;
    }
    if (!cand) { unpaired++; continue; }
    paired++;
    tg.items.forEach((th, i) => {
      const td = cand.items[i];
      if (isRightAligned(td.tag) && !headerHasAlignment(th.tag)) {
        const line = src.slice(0, th.index).split('\n').length;
        mismatches.push(`${rel}:${line}  第 ${i + 1} 列：单元格右对齐但表头没有对齐声明\n      th=${th.tag.slice(0, 70)}\n      td=${td.tag.slice(0, 70)}`);
      }
    });
  }
}

console.log('[table-align-check] 表头跟随列内容门');
console.log(`  可配对表头组 ${paired}，配不上而跳过 ${unpaired}`);

const errors = [];
if (paired < PAIRED_FLOOR) {
  errors.push(`可配对表头组只有 ${paired}，低于下限 ${PAIRED_FLOOR}——解析很可能已退化，本门此刻的"通过"不可信`);
}
if (unpaired > UNPAIRED_CEILING) {
  errors.push(`配不上的表头组 ${unpaired} 超过上限 ${UNPAIRED_CEILING}：这些表的表头对齐无人看守。请把行模板与 <thead> 放进同一张表的字面量，或显式给表头写 col-num/col-left`);
}
if (mismatches.length) {
  errors.push(`${mismatches.length} 列的表头与内容对齐不一致（数值列的表头也应右对齐，加 class="col-num"）：`);
  for (const x of mismatches.slice(0, 25)) errors.push(`    ${x}`);
  if (mismatches.length > 25) errors.push(`    …另有 ${mismatches.length - 25} 列未列出`);
}

if (errors.length) {
  console.error('\n[table-align-check] 失败：');
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
console.log(`[table-align-check] 通过：${paired} 组表头逐列与内容对齐一致；${unpaired} 组配不上（已声明的覆盖缺口，上限 ${UNPAIRED_CEILING}）。`);
process.exit(0);
