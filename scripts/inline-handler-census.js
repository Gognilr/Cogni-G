#!/usr/bin/env node
/**
 * inline-handler-census.js（P1-4 防回潮门）
 *
 * 目标：`src/renderer/index.html` 的 CSP 仍带 `script-src 'unsafe-inline'`，只因存量内联
 * 事件处理器（onclick="..." 等）与 index.html 的内联 <script> 块尚未迁完。这是全渲染层
 * 的分批工程（立门时：31 文件 / 1268 处 + 2 个内联 script 块），单批迁不完。
 *
 * 本门按文件冻结基线，**只降不升**：任一文件内联处理器数超过基线即失败。这样
 * 「新增交互必须 data-action 委托」（index.html R7 约定）由门禁强制，而不是靠自觉——
 * 否则迁一页、别人新增两页，CSP 永远摘不掉。
 *
 * 迁移方式见 ui-components.js 的 gwAction / gwRegisterActions。
 * 存量清零后即可摘掉 CSP 的 script-src 'unsafe-inline'（届时本门可改为硬断言 total===0）。
 *
 * 用法：
 *   node scripts/inline-handler-census.js            # 校验（超基线则 exit 1）
 *   node scripts/inline-handler-census.js --update   # 迁移一批后重写基线（只允许变小）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const BASELINE_PATH = path.join(__dirname, 'inline-handler-baseline.json');
const UPDATE = process.argv.includes('--update');

// 内联事件属性：on<event>= 出现在**标签属性位置**。渲染层是字符串拼接 HTML，故文本扫描。
//
// 只统计真正受 CSP `script-src 'unsafe-inline'` 影响的写法。两类必须排除，否则度量会驱动
// 无意义的改动（实际发生过：子代理为了把计数做到 0，去改了 JS 属性赋值和注释措辞）：
//   ① `el.onchange = fn` —— 对元素的 **JS 属性赋值**，是函数对象不是字符串，CSP 不管；
//      故用 (?<![.\w$]) 排除前面是 `.` 或标识符的情况。
//   ② 注释里的示例（如文档中的 `onclick="fn()"`）—— 扫描前统一剥注释。
// 拖放事件名必须**全数列全**：`drag` 单独作分支时，`ondragleave=`/`ondragend=` 会因 `drag` 后接
// 非 `=` 字符而失配，且清单里此前没有它们的独立分支 → 静默漏计（P1-4 process-graph 迁移时暴露：
// 画布 ondragleave、stencil ondragend 未被计入，真数 182 被少报为 179）。同理补齐 mousedown/up/move。
const RE_INLINE_HANDLER = /(?<![.\w$])\bon(?:click|change|input|submit|keyup|keydown|keypress|blur|focus|dblclick|mouseover|mouseout|mouseenter|mouseleave|mousedown|mouseup|mousemove|contextmenu|load|error|scroll|wheel|paste|cut|copy|dragstart|dragover|dragleave|dragend|drag|drop)\s*=/gi;

/** 剥注释：块注释 + 整行行注释（含 HTML 注释），避免把文档示例计入。 */
function stripComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

// index.html 的内联 <script>（无 src）——CSP 摘除后同样会失效，必须一并盯住。
const RE_INLINE_SCRIPT = /<script(?![^>]*\ssrc=)[^>]*>/gi;

function listFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      out.push(...listFiles(abs));
    } else if (/\.(js|html)$/.test(entry.name)) {
      out.push(abs);
    }
  }
  return out;
}

const counts = {};
let inlineScripts = 0;
for (const file of [...listFiles(RENDERER), ...listFiles(path.join(ROOT, 'CdpGateway', 'src', 'renderer'))]) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const src = stripComments(fs.readFileSync(file, 'utf8'));
  const m = src.match(RE_INLINE_HANDLER);
  if (m && m.length > 0) counts[rel] = m.length;
  if (/\.html$/.test(file)) {
    const s = src.match(RE_INLINE_SCRIPT);
    if (s) inlineScripts += s.length;
  }
}

const total = Object.values(counts).reduce((a, b) => a + b, 0);

if (UPDATE) {
  fs.writeFileSync(BASELINE_PATH, JSON.stringify({
    description: '渲染层内联事件处理器按文件基线，只降不升。迁移一批后用 --update 重写。清零后即可摘 CSP script-src unsafe-inline。',
    total,
    inline_scripts: inlineScripts,
    counts,
  }, null, 2) + '\n', 'utf8');
  console.log(`[inline-handler] 基线已更新：${Object.keys(counts).length} 文件 / 共 ${total} 处内联处理器 / ${inlineScripts} 个内联 script 块`);
  process.exit(0);
}

let baseline;
try {
  baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
} catch (e) {
  console.error(`✗ 无法读取基线 ${BASELINE_PATH}: ${e.message}；首次请运行 --update 生成`);
  process.exit(1);
}
const base = baseline.counts || {};

const regressions = [];
for (const [rel, n] of Object.entries(counts)) {
  const allowed = base[rel] || 0;
  if (n > allowed) {
    regressions.push(`  · ${rel}: ${n} > 基线 ${allowed}（新增内联处理器 ${n - allowed} 处）`);
  }
}
if (inlineScripts > (baseline.inline_scripts || 0)) {
  regressions.push(`  · index.html 内联 <script> 块: ${inlineScripts} > 基线 ${baseline.inline_scripts || 0}`);
}

if (regressions.length > 0) {
  console.error('✗ 内联处理器回潮：CSP script-src unsafe-inline 的摘除被以下新增阻塞：');
  console.error(regressions.join('\n'));
  console.error('  新增交互一律用事件委托：gwAction(\'ns.act\', arg) 渲染 + gwRegisterActions({ \'ns.act\': fn }) 注册（见 ui-components.js）。');
  console.error('  迁移一批存量后运行：node scripts/inline-handler-census.js --update');
  process.exit(1);
}

// P1-4 收官（2026-07-18）：全渲染层内联事件处理器与内联 <script> 已 100% 清零，index.html 的 CSP
// script-src 'unsafe-inline' 已摘除。此后**硬断言零容忍**——比"只降不升"更强：即便有人误把非零
// 基线 --update 回去，这里也直接拦死。新增交互一律 data-action 委托、脚本一律外置 <script src>。
if (total !== 0 || inlineScripts !== 0) {
  console.error('✗ P1-4 已收官：渲染层不允许任何内联事件处理器或内联 <script>（当前 ' + total + ' 处处理器 / ' + inlineScripts + ' 个内联 script）。');
  console.error('  script-src 已无 \'unsafe-inline\'，内联 JS 不再被执行。交互用 gwAction/gwRegisterActions 委托，脚本用 <script src> 外置。');
  process.exit(1);
}

const shrunk = Object.entries(base).filter(([rel, n]) => (counts[rel] || 0) < n);
if (shrunk.length > 0) {
  console.log(`  ℹ ${shrunk.length} 个文件已低于基线，迁移完成后请 --update 收紧基线：`);
  shrunk.slice(0, 5).forEach(([rel, n]) => console.log(`    · ${rel}: ${counts[rel] || 0} < 基线 ${n}`));
}
console.log(`✓ inline-handler 通过：${Object.keys(counts).length} 文件 / 共 ${total} 处内联处理器 / ${inlineScripts} 个内联 script 块，均未超基线（只降不升）`);
process.exit(0);
