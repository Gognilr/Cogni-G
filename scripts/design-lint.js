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
 *   node scripts/design-lint.js            增量门（默认基线，不允许任一类别上升）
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
const baselineArg = argv.find(a => a.startsWith('--baseline='));
const baselinePath = baselineArg
  ? path.resolve(ROOT, baselineArg.slice('--baseline='.length))
  : path.join(__dirname, 'design-lint-baseline.json');
const MAX = (function () {
  const m = argv.find(a => a.startsWith('--max='));
  return m ? parseInt(m.split('=')[1], 10) : null;
})();

// ⚠ 必须递归子目录：V6.1 P2 起渲染层按模块拆到 pages/data-gateway/ 等子目录，
// 扁平 readdirSync 会让这些新模块整体逃出本门（未转义插值/硬编码颜色/裸 px 全不检查）。
// 2026-07-30 发现该漏洞时 pages/data-gateway/ 下已有 3 个模块处于未扫描状态。
function listJs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      out.push(...listJs(abs));
    } else if (entry.name.endsWith('.js')) {
      out.push(abs);
    }
  }
  return out;
}

const findings = { barePxFont: [], hardcodedColor: [], unescapedInterp: [], inlineEventInterp: [], inlineEventInterpByFile: {}, dynamicInlineHandler: [], gwTagShortClass: [], rgbaLiteralByFile: {}, toFixedLiteralByFile: {} };

// ── H4 内联事件 XSS 阻断门：把动态值拼进内联事件处理器的 JS 字符串字面量参数
//    （形如 onclick="fn(\'' + expr + '\')"）= 注入面——带单引号/HTML 的值可越出引号改写处理器语义。
//    必须用 gwJsEsc()/JSON.stringify()/数字化 包裹。这是**硬阻断**规则（strict 恒计入 total）。
//
// 精确信号（低误报）：操作数前**紧邻转义引号** \' 或 \"（= 该值被拼进处理器内的 JS 字符串字面量），
//    且所在行含内联事件属性 on<event>="。此信号天然排除：
//      · 数字位参数  fn(' + id + ')          （前导为未转义的 ' 边界，非 \'）
//      · 整体处理器表达式  onclick="' + expr + '"（同上，非字符串字面量内）
//    故只命中真正"值→JS 字符串参数"的注入形态。
const RE_INLINE_EVENT = /\bon[a-z]+\s*=\s*"/;
// 捕获：\'（或 \"）[可选第二个引号] + 操作数
const RE_EVENT_STR_ARG = /\\['"]['"]?\s*\+\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[[^\]]*\]|\([^)]*\))*)/g;
// 安全包裹前缀：这些包裹后的值无法越出 JS 字符串字面量
// gwOnArg = 唯一正确的内联事件字符串参数编码器（双层转义）。gwJsEsc/JSON.stringify 仅在单引号属性/数字位安全，
// 但内联 onclick 普遍是双引号属性——故只把 gwOnArg 与数字化视为该场景的安全包裹；escapeHtml **不算安全**（会被 HTML 双解码击穿）。
const SAFE_EVENT_ARG = /^(?:window\.)?(?:gwOnArg|Number|parseInt|parseFloat)\b/;
// F1：完整 handler / 函数名动态拼接（onclick="' + fnName + ...）无法靠参数编码器变安全。
// 存量登记基线、增量零容忍；新代码优先 data-* + 固定事件委托。
const RE_DYNAMIC_EVENT_HANDLER = /\bon[a-z]+\s*=\s*["']{1,2}\s*\+\s*([A-Za-z_$][\w$]*)/g;
function scanInlineEvent(rel, base, lines) {
  if (base === 'ui-icons.js') return;
  lines.forEach((line, i) => {
    if (!RE_INLINE_EVENT.test(line)) return;
    RE_DYNAMIC_EVENT_HANDLER.lastIndex = 0;
    let dynamicMatch;
    while ((dynamicMatch = RE_DYNAMIC_EVENT_HANDLER.exec(line))) {
      findings.dynamicInlineHandler.push(`${rel}:${i + 1}  dynamic handler: ${dynamicMatch[1]}`);
    }
    let m;
    RE_EVENT_STR_ARG.lastIndex = 0;
    while ((m = RE_EVENT_STR_ARG.exec(line))) {
      const operand = m[1].trim();
      if (SAFE_EVENT_ARG.test(operand)) continue;        // gwJsEsc(x)/JSON.stringify(x)/Number(x) 已安全
      findings.inlineEventInterp.push(`${rel}:${i + 1}  \\'+ ${operand.slice(0, 50)}`);
      findings.inlineEventInterpByFile[rel] = (findings.inlineEventInterpByFile[rel] || 0) + 1;
    }
  });
}

// ── W1-3 XSS 系统化：HTML 模板里"未转义插值"扫描（启发式，报告模式）─────────────────
// 目标：把"漏一处 escapeHtml 即注入"从纯人工纪律，变成有静态雷达的长期防线。
// 只看【含 HTML 标签的模板字面量】里的 ${...} 插值；插值未经已知安全包装即计一处。
// 已知安全包装（前缀白名单）：escapeHtml/ safeHtml / esc / _esc / escAttr / icon / t / tr
//   （含 window. 前缀），以及纯数字/布尔/引号字面量、safeHtml.trust(...) 内的原始片段。
// 说明：这是"降噪到可行动"的启发式census，非精确 AST；报告模式不阻断，团队增量清零。
const SAFE_INTERP_PREFIX = /^(?:window\.)?(?:escapeHtml|safeHtml|esc|_esc|escAttr|escapeAttr|icon|t|tr|numberFmt|fmtNum)\s*[(`]/;
const PURE_LITERAL = /^(?:-?\d+(?:\.\d+)?|true|false|null|undefined|(['"]).*\1)$/;

// 判断某个 ${...} 内层表达式是否"安全"（无需再转义）
function isSafeInterp(expr) {
  const e = expr.trim();
  if (e === '') return true;
  if (SAFE_INTERP_PREFIX.test(e)) return true;      // escapeHtml(x) / safeHtml`...` / icon(...) / t(...)
  if (PURE_LITERAL.test(e)) return true;            // 42 / 'x' / "y" / true
  // 三元：两分支皆字面量（如 ${ok ? '✓' : '✗'}）视为安全
  const tern = e.match(/\?([^:]+):(.+)$/);
  if (tern && PURE_LITERAL.test(tern[1].trim()) && PURE_LITERAL.test(tern[2].trim())) return true;
  return false;
}

// 极简状态机：抽取文件里所有模板字面量（含起始行号 + 内容 + 各 ${..} 插值及其行号），
// 跳过 // 行注释、/* */ 块注释、'..' ".." 普通字符串；模板可嵌套 ${ `...` }。
function extractTemplates(src) {
  const templates = [];
  let line = 1;
  let i = 0;
  const n = src.length;
  // 模板栈：每层 { startLine, buf, interps:[{expr,line}] }；exprDepth>0 表示在 ${} 表达式内
  const stack = [];
  let mode = 'code'; // code | line | block | sq | dq
  function cur() { return stack[stack.length - 1]; }
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '\n') line++;
    if (mode === 'line') { if (c === '\n') mode = 'code'; i++; continue; }
    if (mode === 'block') { if (c === '*' && c2 === '/') { mode = 'code'; i += 2; continue; } i++; continue; }
    if (mode === 'sq') { if (c === '\\') { i += 2; continue; } if (c === "'") mode = 'code'; i++; continue; }
    if (mode === 'dq') { if (c === '\\') { i += 2; continue; } if (c === '"') mode = 'code'; i++; continue; }
    const inExpr = stack.length && cur().exprDepth > 0;
    // 在模板文本内（非表达式）：处理 ` 结束、${ 起始、\ 转义
    if (stack.length && !inExpr) {
      const t = cur();
      if (c === '\\') { t.buf += src.substr(i, 2); i += 2; continue; }
      if (c === '`') { templates.push(t); stack.pop(); i++; continue; }
      if (c === '$' && c2 === '{') { t.exprDepth = 1; t.curExpr = ''; t.curExprLine = line; i += 2; continue; }
      t.buf += c; i++; continue;
    }
    // 在表达式内（${...}）或在纯 code：字符串/注释/嵌套模板/花括号计数
    if (c === '/' && c2 === '/') { mode = 'line'; i += 2; continue; }
    if (c === '/' && c2 === '*') { mode = 'block'; i += 2; continue; }
    if (c === "'") { mode = 'sq'; if (inExpr) cur().curExpr += c; i++; continue; }
    if (c === '"') { mode = 'dq'; if (inExpr) cur().curExpr += c; i++; continue; }
    if (c === '`') { stack.push({ startLine: line, buf: '', interps: [], exprDepth: 0, curExpr: '', curExprLine: 0 }); i++; continue; }
    if (inExpr) {
      const t = cur();
      if (c === '{') { t.exprDepth++; t.curExpr += c; i++; continue; }
      if (c === '}') {
        t.exprDepth--;
        if (t.exprDepth === 0) { t.interps.push({ expr: t.curExpr, line: t.curExprLine }); t.curExpr = ''; }
        else t.curExpr += c;
        i++; continue;
      }
      t.curExpr += c; i++; continue;
    }
    i++;
  }
  return templates;
}
const RE_HTML_TAG = /<\/?[a-zA-Z][\w-]*|\/>/;

// 本代码库 HTML 主要靠【字符串拼接】（'<div>' + x + '</div>'）而非模板字面量，故补一条
// 拼接式扫描：在"HTML 拼接上下文"的行里，找 `+ 变量 +` / `+ 变量;` 这类把动态值嵌进标记的操作数，
// 未经 escapeHtml()/icon()/t()/数字化 即计一处。启发式、报告模式，配合 safeHtml`` 作长期防线。
// HTML 拼接上下文行：含"字符串字面量里带 HTML 标签"，或 innerHTML/outerHTML/insertAdjacentHTML 汇。
const RE_HTML_CTX_LINE = /(['"])[^'"]*<\/?[a-zA-Z][^'"]*\1|\.(?:inner|outer)HTML\s*\+?=|insertAdjacentHTML/;
// 拼接操作数：`+ 标识符.链/下标/调用 +?`（前后须有 + 或行末，避免误吞算术）。捕获前导标识符表达式。
const RE_CONCAT_OPERAND = /\+\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[[^\]]*\]|\([^)]*\))*)\s*(?=\+|;|\)|,|$)/g;
// 拼接操作数额外安全：常见"数字化/样式尺寸"前缀（不产生 XSS 的纯数值/单位）
const SAFE_CONCAT = /^(?:window\.)?(?:escapeHtml|safeHtml|esc|_esc|escAttr|escapeAttr|icon|t|tr|fmtNum|numberFmt|String\(Number|Number|parseInt|parseFloat)\b/;

// 经逐项源码复核的内部展示片段：这些值均来自本文件常量、固定枚举或 SVG/组件
// builder，而非任务、接口或数据库的自由文本。白名单必须保持精确，禁止按 `.color`
// 或任意数组下标等泛化规则放行，否则会掩盖真实外部文本注入。
const SAFE_INTERNAL_PRESENTATION = /^(?:s\.outbound\.byProviderType\[k\]|s\.highRiskOps\.byOp\[k\]|cfg\.color|pStyle\[p\]|pLevelStyle\[p\]|labels\[k\]|counts\[idx\]|_vd\.color|[mc]\.color|_mlRevTargets\[key\]|c\[(?:0|1|2)\]|meta\.color|o\[(?:0|1)\]|sections\[k\]|opts\.(?:search|actions|action)|p\[0\]|d\[(?:0|style)\]|d\.style|opt\[(?:0|1)\]|sym\.d)$/;

// 数值/枚举型属性名（.length/.total/.id 等）产出非 XSS 载体，尾段名命中即豁免——降噪到"可行动"。
const NUMERIC_PROP = /\.(?:length|size|count|total|used|limit|remaining|n|num|idx|index|id|width|height|deg|pct|percent|opacity|min|max|value_number|actual_value)$/;
const RE_ESCAPER_CALL = /(?:window\.)?(?:escapeHtml|esc|_esc|escAttr|escapeAttr|safeHtml|t|tr|icon)\s*\(/g;
// 计算行内"已被 escapeHtml(...)/t(...)/icon(...) 等包裹"的字符区间——落在其中的拼接操作数已安全（如
// `escapeHtml(a + ' (' + b + ')')` 里的 +b）。括号配平近似（够用），显著削 field_code 类误报。
function escaperSpans(line) {
  const spans = [];
  let m;
  RE_ESCAPER_CALL.lastIndex = 0;
  while ((m = RE_ESCAPER_CALL.exec(line))) {
    let depth = 1, k = RE_ESCAPER_CALL.lastIndex;
    for (; k < line.length && depth > 0; k++) {
      if (line[k] === '(') depth++;
      else if (line[k] === ')') depth--;
    }
    spans.push([m.index, k]);
  }
  return spans;
}
function scanHtmlConcat(rel, base, lines) {
  if (base === 'ui-icons.js') return;
  lines.forEach((line, i) => {
    if (!RE_HTML_CTX_LINE.test(line)) return;
    const spans = escaperSpans(line);
    let m;
    RE_CONCAT_OPERAND.lastIndex = 0;
    while ((m = RE_CONCAT_OPERAND.exec(line))) {
      const operand = m[1].trim();
      if (SAFE_CONCAT.test(operand)) continue;          // escapeHtml(x)/icon()/t()/Number... 安全
      if (SAFE_INTERNAL_PRESENTATION.test(operand)) continue; // 已复核的本地枚举/展示片段
      if (/^\d/.test(operand)) continue;                // 数字字面量起头
      // 精确到"最可能承载用户数据"的形态：成员/下标访问（user 数据多以对象属性从 DB/API 抵达）。
      // 裸局部变量（rows/html/note/key 等）绝大多数是已构建片段或循环键，噪声大，故不计。
      if (!/\.[A-Za-z_$]|\[/.test(operand)) continue;
      if (/\)$/.test(operand)) continue;                // 以调用结尾（多已格式化/转义）先略
      if (NUMERIC_PROP.test(operand)) continue;         // .length/.id 等数值枚举属性豁免
      if (spans.some(s => m.index >= s[0] && m.index < s[1])) continue; // 已在 escapeHtml(...) 内
      findings.unescapedInterp.push(`${rel}:${i + 1}  + ${operand.slice(0, 60)}`);
    }
  });
}


// 裸 px 字号：font-size: 14px（容忍 calc(...) 与 var(...)）
const RE_PX_FONT = /font-size\s*:\s*\d+px/gi;
// 硬编码颜色：#abc / #aabbcc（词边界，避免匹配到更长串）
const RE_HEX = /#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?\b/g;

// R4③ 防回潮：旧版 `.gw-tag` 短类名拼接禁令（gw-tag success/danger/warning/neutral/info）。
// 存量已于 2026-07-12 全仓库清零，硬性零容忍——新增即视为回潮，不看基线只看绝对数。
// 启发式覆盖字面量与紧邻拼接（gw-tag 与关键字之间 15 字符内的非字母数字分隔符）；
// 三元/变量拼接等复杂动态形态无法穷尽静态覆盖，能覆盖多少算多少。
const RE_GWTAG_SHORT = /gw-tag(?:[^a-zA-Z0-9_-]{1,15})(success|danger|warning|neutral|info)\b/g;
function scanGwTagShortClass(rel, base, lines) {
  if (base === 'ui-icons.js') return;
  lines.forEach((line, i) => {
    RE_GWTAG_SHORT.lastIndex = 0;
    let m;
    while ((m = RE_GWTAG_SHORT.exec(line))) {
      findings.gwTagShortClass.push(`${rel}:${i + 1}  ${line.trim().slice(0, 90)}`);
    }
  });
}

// R4③ rgba() 颜色字面量 census：仅统计 src/renderer/pages/*.js 内联样式里的 rgba( 出现次数，
// 按文件基线只降不升（照 H4 内联事件基线的实现方式）。styles.css 里的 rgba 不管（阴影/高光令牌合法用法）。
const RE_RGBA_LITERAL = /rgba\(/g;
function scanRgbaLiteral(rel, base, src) {
  RE_RGBA_LITERAL.lastIndex = 0;
  let count = 0;
  while (RE_RGBA_LITERAL.exec(src)) count++;
  if (count > 0) findings.rgbaLiteralByFile[rel] = count;
}

// QW2/G1·硬编码 toFixed(n) 冒充精度 census（CLAUDE.md 规则 #17）：数值上屏有效位数须由
// field_dictionary.precision_abs 决定，不由裸 `.toFixed(<数字字面量>)` 决定——统一走
// window.formatQuantity(field_code, value)（渲染层，src/renderer/format-quantity.js）。
// 只命中字面量位数 `.toFixed(2)` 这类硬编码；`.toFixed(decimals)`（变量，如 formatQuantity
// 内部实现本身）不计——那是"位数从别处算出"，不是"冒充精度"的反模式。
// 按 pages/*.js + app.js 文件基线只降不升（存量已大，照 rgba() census 的实现方式）。
const RE_TOFIXED_LITERAL = /\.toFixed\(\s*\d+\s*\)/g;
function scanToFixedLiteral(rel, base, src) {
  RE_TOFIXED_LITERAL.lastIndex = 0;
  let count = 0;
  while (RE_TOFIXED_LITERAL.exec(src)) count++;
  if (count > 0) findings.toFixedLiteralByFile[rel] = count;
}

function scanJsFile(file) {
  const rel = path.relative(ROOT, file);
  const base = path.basename(file);
  const src = fs.readFileSync(file, 'utf8');
  // W1-3：HTML 模板未转义插值扫描（ui-icons.js 为 SVG 几何，跳过）
  if (base !== 'ui-icons.js') {
    extractTemplates(src).forEach(tpl => {
      if (!RE_HTML_TAG.test(tpl.buf)) return; // 只查含 HTML 标签的模板
      tpl.interps.forEach(it => {
        if (!isSafeInterp(it.expr)) {
          findings.unescapedInterp.push(`${rel}:${it.line}  \${${it.expr.trim().slice(0, 70)}}`);
        }
      });
    });
  }
  const lines = src.split(/\r?\n/);
  scanHtmlConcat(rel, base, lines); // W1-3：拼接式 HTML 未转义操作数
  scanInlineEvent(rel, base, lines); // H4：内联事件处理器 JS 字符串参数注入面（硬阻断）
  scanGwTagShortClass(rel, base, lines); // R4③：旧版 .gw-tag 短类名拼接零容忍
  if (path.dirname(file) === PAGES) scanRgbaLiteral(rel, base, src); // R4③：rgba() 字面量 census（仅 pages/*.js）
  scanToFixedLiteral(rel, base, src); // QW2/G1：硬编码 toFixed(n) 冒充精度 census（pages/*.js + app.js）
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

// R4③ gw-tag 短类名扫描要求"src/renderer 全域"，覆盖 pages/app.js 之外的顶层渲染层 JS
// （eventBus.js / i18n.js / store.js）；只跑 gw-tag 检测，不跑其余类别，避免这些非 UI 文件
// 引入无关的 XSS/内联事件基线噪音。
['eventBus.js', 'i18n.js', 'store.js'].forEach((f) => {
  const file = path.join(RENDERER, f);
  if (!fs.existsSync(file)) return;
  const rel = path.relative(ROOT, file);
  const src = fs.readFileSync(file, 'utf8');
  scanGwTagShortClass(rel, f, src.split(/\r?\n/));
});

const total = findings.barePxFont.length + findings.hardcodedColor.length;
// X3：生产证据四态不得各页自定义颜色/图形。令牌、四个 CSS 类及唯一 JS 渲染入口缺任一即阻断。
const statusCss = fs.readFileSync(path.join(RENDERER, 'styles.css'), 'utf8');
const statusHelperPath = path.join(PAGES, 'production-status.js');
const statusHelper = fs.existsSync(statusHelperPath) ? fs.readFileSync(statusHelperPath, 'utf8') : '';
const statusTokenMissing = ['qualified','conditional','experimental','blocked'].filter(s => !statusCss.includes(`--status-${s}`) || !statusCss.includes(`.production-status-${s}`));
const statusEncodingMissing = !statusHelper.includes('productionStatusBadge') || !statusCss.includes('production-status::before');
let baseline = null;
try {
  baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  if (!baseline || !baseline.counts) throw new Error('missing counts');
} catch (e) {
  console.error(`✗ 无法读取 design lint 基线 ${baselinePath}: ${e.message}`);
  process.exit(2);
}

function report(name, arr) {
  console.log(`\n[${name}] ${arr.length} 处`);
  arr.slice(0, 12).forEach(s => console.log('  · ' + s));
  if (arr.length > 12) console.log(`  … 其余 ${arr.length - 12} 处`);
}

console.log('═══ 设计 lint（渲染层令牌违例扫描）═══');
report('裸 px 字号（应走 --text-*/calc(*var(--font-scale))）', findings.barePxFont);
report('硬编码颜色（应走 var(--color-*) 令牌）', findings.hardcodedColor);
console.log(`\n合计违例：${total} 处（增量门槛：新代码不得新增，存量逐步清）`);

// W1-3：XSS 未转义插值为独立报告（不计入上方 total、不参与 strict/max 阻断——
// 存量基数大，作长期防线：新写 HTML 用 safeHtml`` / escapeHtml() 让此数只降不升）。
report('XSS·HTML 模板未转义插值（应走 safeHtml`` 或 escapeHtml()）', findings.unescapedInterp);
console.log(`\nXSS 未转义插值：${findings.unescapedInterp.length} 处（启发式 census，报告模式不阻断）`);

report('H4·内联事件处理器 JS 字符串参数未转义（必须 gwOnArg()）', findings.inlineEventInterp);
report('R3·动态完整 handler / 函数名拼接（存量登记，禁止新增）', findings.dynamicInlineHandler);
const inlineEventCount = findings.inlineEventInterp.length;
const actualCounts = {
  barePxFont: findings.barePxFont.length,
  hardcodedColor: findings.hardcodedColor.length,
  unescapedInterp: findings.unescapedInterp.length,
  inlineEventInterp: inlineEventCount,
  dynamicInlineHandler: findings.dynamicInlineHandler.length,
};
const regressions = Object.entries(actualCounts)
  .filter(([key, count]) => count > Number(baseline.counts[key] || 0))
  .map(([key, count]) => `${key} ${count} > 基线 ${baseline.counts[key] || 0}`);
// R3：全仓总量不升仍可能掩盖“甲页新增、乙页减少”。内联事件迁移按页面逐步
// 进行，故对 H4 同一高置信度信号额外锁定到文件：任何文件的残量都只能下降。
// 没有登记的新增 renderer 文件按 0 处理，禁止用新文件搬运不安全内联参数。
const inlineByFile = findings.inlineEventInterpByFile;
const inlineFileBaseline = baseline.inlineEventInterpByFile || {};
const inlineFileRegressions = Object.entries(inlineByFile)
  .filter(([file, count]) => count > Number(inlineFileBaseline[file] || 0))
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([file, count]) => `inlineEventInterpByFile ${file} ${count} > 基线 ${inlineFileBaseline[file] || 0}`);
regressions.push(...inlineFileRegressions);
console.log('\nH4/R3·内联事件字符串参数按文件基线（只降不升）');
Object.entries(inlineByFile).sort(([a], [b]) => a.localeCompare(b)).forEach(([file, count]) => {
  console.log(`  · ${file}: ${count} / 基线 ${inlineFileBaseline[file] == null ? 0 : inlineFileBaseline[file]}`);
});

// R4③-a：gw-tag 短类名拼接——硬性零容忍，不看基线只看绝对数（存量已于 2026-07-12 清零）。
report('R4③·旧版 .gw-tag 短类名拼接（零容忍，禁止新增）', findings.gwTagShortClass);
if (findings.gwTagShortClass.length > 0) {
  regressions.push(`gwTagShortClass ${findings.gwTagShortClass.length} > 0（零容忍）`);
}

// R4③-b：rgba() 颜色字面量 census——按 pages/*.js 文件基线只降不升（styles.css 不管）。
const rgbaByFile = findings.rgbaLiteralByFile;
const rgbaFileBaseline = baseline.rgbaLiteralByFile || {};
const rgbaFileRegressions = Object.entries(rgbaByFile)
  .filter(([file, count]) => count > Number(rgbaFileBaseline[file] || 0))
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([file, count]) => `rgbaLiteralByFile ${file} ${count} > 基线 ${rgbaFileBaseline[file] || 0}`);
regressions.push(...rgbaFileRegressions);
console.log('\nR4③·rgba() 颜色字面量按文件基线（pages/*.js，只降不升）');
Object.entries(rgbaByFile).sort(([a], [b]) => a.localeCompare(b)).forEach(([file, count]) => {
  console.log(`  · ${file}: ${count} / 基线 ${rgbaFileBaseline[file] == null ? 0 : rgbaFileBaseline[file]}`);
});

// QW2/G1：硬编码 toFixed(n) 冒充精度——按 pages/*.js + app.js 文件基线只降不升。
const toFixedByFile = findings.toFixedLiteralByFile;
const toFixedFileBaseline = baseline.toFixedLiteralByFile || {};
const toFixedFileRegressions = Object.entries(toFixedByFile)
  .filter(([file, count]) => count > Number(toFixedFileBaseline[file] || 0))
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([file, count]) => `toFixedLiteralByFile ${file} ${count} > 基线 ${toFixedFileBaseline[file] || 0}`);
regressions.push(...toFixedFileRegressions);
console.log('\nQW2/G1·硬编码 toFixed(n) 冒充精度按文件基线（pages/*.js + app.js，只降不升；新代码走 formatQuantity()）');
Object.entries(toFixedByFile).sort(([a], [b]) => a.localeCompare(b)).forEach(([file, count]) => {
  console.log(`  · ${file}: ${count} / 基线 ${toFixedFileBaseline[file] == null ? 0 : toFixedFileBaseline[file]}`);
});

console.log(`\n增量基线：${path.relative(ROOT, baselinePath)}（${regressions.length ? '发现新增违例' : '各类别未上升'}）`);

let fail = false;
if (STRICT && total > 0) fail = true;
if (MAX != null && total > MAX) fail = true;
if (regressions.length) fail = true;
if (statusTokenMissing.length || statusEncodingMissing) {
  fail = true;
  console.error(`\n✗ X3 状态语义令牌缺失：${statusTokenMissing.join(',') || '图形编码或唯一渲染入口缺失'}`);
}
if (fail) {
  console.error(`\n✗ 设计 lint 未通过（strict=${STRICT}${MAX != null ? `, max=${MAX}` : ''}）`);
  regressions.forEach((item) => console.error(`  → ${item}`));
  process.exit(1);
}
console.log('\n✓ 设计 lint 通过（报告模式）');
process.exit(0);
