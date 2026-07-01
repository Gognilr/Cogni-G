#!/usr/bin/env node
/* eslint-disable */
/**
 * B7 设计 lint —— 守住"标杆"不被硬编码侵蚀（增量门槛，存量逐步清）。
 *
 * 扫描渲染层，标记两类设计令牌违例：
 *   ① 裸 px 字号 `font-size:Npx`（应走 --text-* 或 calc(N*var(--font-scale))）；
 *   ② 渲染层 JS 内联样式里的硬编码颜色 `#rgb`/`#rrggbb`（应走 var(--color-*) 令牌）。
 * styles.css 令牌定义区（:root / .light-theme）与 ui-icons.js 的 SVG 几何不算违例。
 *
 * 用法：
 *   node scripts/design-lint.js            报告模式（默认，exit 0，存量不阻断）
 *   node scripts/design-lint.js --strict    严格模式（有违例 exit 1，供 CI/增量门槛用）
 *   node scripts/design-lint.js --max=NN     基线阈值：违例 > NN 才 fail（增量门槛）
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const PAGES = path.join(RENDERER, 'pages');

const argv = process.argv.slice(2);
const STRICT = argv.includes('--strict');
const MAX = (function () {
  const m = argv.find(a => a.startsWith('--max='));
  return m ? parseInt(m.split('=')[1], 10) : null;
})();

function listJs(dir) {
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.js'))
    .map(f => path.join(dir, f));
}

const findings = { barePxFont: [], hardcodedColor: [] };

// 裸 px 字号：font-size: 14px（容忍 calc(...) 与 var(...)）
const RE_PX_FONT = /font-size\s*:\s*\d+px/gi;
// 硬编码颜色：#abc / #aabbcc（词边界，避免匹配到更长串）
const RE_HEX = /#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?\b/g;

function scanJsFile(file) {
  const rel = path.relative(ROOT, file);
  const base = path.basename(file);
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (RE_PX_FONT.test(line)) findings.barePxFont.push(`${rel}:${i + 1}  ${line.trim().slice(0, 90)}`);
    RE_PX_FONT.lastIndex = 0;
    // ui-icons.js 的 SVG path 几何不含颜色 hex；其内联备用色 fill="var(--..,#hex)" 属降级兜底，跳过
    if (base === 'ui-icons.js') return;
    // 合规兜底 `var(--token, #hex)` 不算违例：先抹掉所有 var(...) 再找裸 hex
    const stripped = line.replace(/var\([^)]*\)/g, '');
    if (RE_HEX.test(stripped) && /style\s*=|background|color|fill|stroke|border/i.test(line)) {
      findings.hardcodedColor.push(`${rel}:${i + 1}  ${line.trim().slice(0, 90)}`);
    }
    RE_HEX.lastIndex = 0;
  });
}

listJs(PAGES).forEach(scanJsFile);
scanJsFile(path.join(RENDERER, 'app.js'));

const total = findings.barePxFont.length + findings.hardcodedColor.length;

function report(name, arr) {
  console.log(`\n[${name}] ${arr.length} 处`);
  arr.slice(0, 12).forEach(s => console.log('  · ' + s));
  if (arr.length > 12) console.log(`  … 其余 ${arr.length - 12} 处`);
}

console.log('═══ 设计 lint（渲染层令牌违例扫描）═══');
report('裸 px 字号（应走 --text-*/calc(*var(--font-scale))）', findings.barePxFont);
report('硬编码颜色（应走 var(--color-*) 令牌）', findings.hardcodedColor);
console.log(`\n合计违例：${total} 处（增量门槛：新代码不得新增，存量逐步清）`);

let fail = false;
if (STRICT && total > 0) fail = true;
if (MAX != null && total > MAX) fail = true;
if (fail) {
  console.error(`\n✗ 设计 lint 未通过（strict=${STRICT}${MAX != null ? `, max=${MAX}` : ''}）`);
  process.exit(1);
}
console.log('\n✓ 设计 lint 通过（报告模式）');
process.exit(0);
