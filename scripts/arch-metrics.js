#!/usr/bin/env node
/* eslint-disable */
/**
 * V5.2 A1/Q1 架构指标生成器 —— 量化代码复杂度，先报告不阻断。
 *
 * 统计维度：
 *   ① 分层规模：Renderer / Main / IPC / Service / Repository / ML / Test 的文件数与总行数；
 *   ② 最大文件 TopN（按行数）；
 *   ③ 最大函数 TopN（JS/TS 花括号配对估算，Python 按缩进块估算）；
 *   ④ IPC handler 数（ipcMain.handle 逐文件计数）；
 *   ⑤ Repository SQL 热点（prepare 调用数 + 最长 SQL 字面量行数）；
 *   ⑥ 内联事件残量（渲染层 JS 字符串里的 on<event>="）；
 *   ⑦ 裸 innerHTML 热点（渲染层逐文件计数）；
 *   ⑧ 硬编码颜色残量（渲染层 JS 内 #hex，ui-icons.js SVG 几何除外）；
 *   ⑨ design-lint 基线引用（design-lint-baseline.json 现值）。
 *
 * 用法：
 *   node scripts/arch-metrics.js                 输出到 docs/V5.2/metrics/<今日>.{md,json}
 *   node scripts/arch-metrics.js --stdout        仅打印 Markdown 不落盘
 *   node scripts/arch-metrics.js --date=YYYY-MM-DD  指定快照日期（用于补录）
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const STDOUT_ONLY = argv.includes('--stdout');
const dateArg = argv.find(a => a.startsWith('--date='));
const SNAP_DATE = dateArg ? dateArg.slice('--date='.length) : new Date().toISOString().slice(0, 10);
const OUT_DIR = path.join(ROOT, 'docs', 'V5.2', 'metrics');

// ── 文件收集 ─────────────────────────────────────────────────────────────
function walk(dir, exts, out) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === '.venv' || name === '__pycache__' || name === 'dist') continue;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) walk(full, exts, out);
    else if (exts.some(e => name.endsWith(e))) out.push(full);
  }
  return out;
}
const rel = f => path.relative(ROOT, f).replace(/\\/g, '/');
const readLines = f => fs.readFileSync(f, 'utf8').split(/\r?\n/);

const GROUPS = {
  renderer: walk(path.join(ROOT, 'src', 'renderer'), ['.js'], []).filter(f => !rel(f).includes('/locales/')),
  rendererLocales: walk(path.join(ROOT, 'src', 'renderer', 'locales'), ['.js'], []),
  main: walk(path.join(ROOT, 'src', 'main'), ['.ts'], []),
  ipc: walk(path.join(ROOT, 'src', 'main', 'ipc'), ['.ts'], []),
  services: walk(path.join(ROOT, 'src', 'services'), ['.ts'], []),
  repositories: walk(path.join(ROOT, 'src', 'repositories'), ['.ts'], []),
  ml: walk(path.join(ROOT, 'ml'), ['.py'], []),
  test: walk(path.join(ROOT, 'test'), ['.js'], []),
};

// ── ① 分层规模 + ② 最大文件 ─────────────────────────────────────────────
const scale = {};
const allFiles = [];
for (const [g, files] of Object.entries(GROUPS)) {
  let total = 0;
  const perFile = files.map(f => {
    const n = readLines(f).length;
    total += n;
    return { file: rel(f), lines: n };
  });
  scale[g] = { files: files.length, lines: total };
  if (g !== 'rendererLocales') allFiles.push(...perFile);
}
const topFiles = [...allFiles].sort((a, b) => b.lines - a.lines).slice(0, 15);

// ── ③ 最大函数（JS/TS：函数头正则 + 花括号配对；启发式，字符串内花括号可能造成小幅偏差）──
const FN_HEAD = /^\s*(?:export\s+)?(?:public\s+|private\s+|protected\s+|static\s+)*(?:async\s+)?(?:function\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>\s*\{)|([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?::\s*[\w<>\[\]| .]+\s*)?\{\s*$)/;
const FN_KEYWORD_BLACKLIST = /^(if|for|while|switch|catch|return|else|do|new|typeof|await|function)$/;
function scanFunctionsJs(file) {
  const lines = readLines(file);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(FN_HEAD);
    if (!m) continue;
    const name = m[1] || m[2] || m[3];
    if (!name || FN_KEYWORD_BLACKLIST.test(name)) continue;
    // 从函数头行开始配对花括号（粗剥注释与字符串字面量，降低误配）
    let depth = 0, started = false, end = -1;
    for (let j = i; j < lines.length && j < i + 4000; j++) {
      const code = lines[j]
        .replace(/\\./g, '')
        .replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '""')
        .replace(/\/\/.*$/, '');
      for (const ch of code) {
        if (ch === '{') { depth++; started = true; }
        else if (ch === '}') depth--;
      }
      if (started && depth <= 0) { end = j; break; }
      if (!started && j > i + 2) break; // 函数头后 2 行内没开括号 = 误匹配
    }
    if (end > i) out.push({ file: rel(file), name, line: i + 1, length: end - i + 1 });
  }
  return out;
}
function scanFunctionsPy(file) {
  const lines = readLines(file);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)def\s+(\w+)/);
    if (!m) continue;
    const indent = m[1].length;
    let end = lines.length - 1;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (!l.trim()) continue;
      const ind = l.match(/^\s*/)[0].length;
      if (ind <= indent && !/^\s*[)\]}#]/.test(l)) { end = j - 1; break; }
    }
    out.push({ file: rel(file), name: m[2], line: i + 1, length: end - i + 1 });
  }
  return out;
}
const fnScanTargets = [...GROUPS.renderer, ...GROUPS.main, ...GROUPS.services, ...GROUPS.repositories];
let allFns = [];
for (const f of fnScanTargets) allFns.push(...scanFunctionsJs(f));
for (const f of GROUPS.ml) allFns.push(...scanFunctionsPy(f));
const topFns = allFns.sort((a, b) => b.length - a.length).slice(0, 20);

// ── ④ IPC handler 数 ────────────────────────────────────────────────────
const ipcCounts = [];
let ipcTotal = 0;
for (const f of GROUPS.main) {
  const n = (fs.readFileSync(f, 'utf8').match(/ipcMain\.handle\(/g) || []).length;
  if (n > 0) { ipcCounts.push({ file: rel(f), handlers: n }); ipcTotal += n; }
}
ipcCounts.sort((a, b) => b.handlers - a.handlers);

// ── ⑤ Repository SQL 热点 ───────────────────────────────────────────────
const SQL_KEYWORD = /\b(SELECT|INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|CREATE\s+TABLE)\b/i;
const sqlHotspots = [];
for (const f of GROUPS.repositories) {
  const src = fs.readFileSync(f, 'utf8');
  const prepares = (src.match(/\.prepare\(/g) || []).length;
  let maxSqlLines = 0;
  const literals = src.match(/`[^`]*`/g) || [];
  for (const lit of literals) {
    if (SQL_KEYWORD.test(lit)) maxSqlLines = Math.max(maxSqlLines, lit.split('\n').length);
  }
  sqlHotspots.push({ file: rel(f), prepares, maxSqlLines });
}
sqlHotspots.sort((a, b) => b.prepares - a.prepares);

// ── ⑥⑦⑧ 渲染层残量：内联事件 / innerHTML / 硬编码颜色 ──────────────────
const RE_INLINE_EV = /\bon(?:click|change|input|blur|focus|keydown|keyup|keypress|submit|dblclick|mousedown|mouseup|mouseover|mouseout|mousemove|contextmenu|wheel|drop|dragover|dragstart)\s*=\s*["']/g;
const rendererResiduals = [];
let evTotal = 0, ihTotal = 0, hexTotal = 0;
for (const f of GROUPS.renderer) {
  const base = path.basename(f);
  const src = fs.readFileSync(f, 'utf8');
  const ev = (src.match(RE_INLINE_EV) || []).length;
  const ih = (src.match(/\.innerHTML\s*[+]?=/g) || []).length;
  const hex = base === 'ui-icons.js' ? 0 : (src.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g) || []).length;
  evTotal += ev; ihTotal += ih; hexTotal += hex;
  if (ev || ih || hex) rendererResiduals.push({ file: rel(f), inlineEvents: ev, innerHTML: ih, hexColors: hex });
}
rendererResiduals.sort((a, b) => (b.inlineEvents + b.innerHTML) - (a.inlineEvents + a.innerHTML));

// ── ⑨ design-lint 基线 ─────────────────────────────────────────────────
let designLintBaseline = null;
try {
  designLintBaseline = JSON.parse(fs.readFileSync(path.join(__dirname, 'design-lint-baseline.json'), 'utf8'));
} catch (_) { /* 基线文件不存在时留空 */ }

// ── 汇总输出 ────────────────────────────────────────────────────────────
const snapshot = {
  date: SNAP_DATE,
  scale,
  topFiles,
  topFunctions: topFns,
  ipc: { totalHandlers: ipcTotal, filesWithHandlers: ipcCounts.length, top: ipcCounts.slice(0, 15) },
  repositorySql: sqlHotspots,
  rendererResiduals: {
    totals: { inlineEvents: evTotal, innerHTML: ihTotal, hexColors: hexTotal },
    top: rendererResiduals.slice(0, 15),
  },
  designLintBaseline,
};

function md() {
  const L = [];
  L.push(`# 架构指标快照 · ${SNAP_DATE}`);
  L.push('');
  L.push('> 由 `node scripts/arch-metrics.js` 生成（V5.2 A1/Q1）。函数长度为花括号配对估算值，作趋势对比用，勿当精确值引用。');
  L.push('');
  L.push('## 分层规模');
  L.push('');
  L.push('| 层 | 文件数 | 总行数 |');
  L.push('|----|-------:|-------:|');
  const label = { renderer: 'Renderer（不含 locales）', rendererLocales: 'Renderer locales', main: 'Main（TS，含 ipc/）', ipc: '└─ 其中 IPC 层', services: 'Services', repositories: 'Repositories', ml: 'ML（Python）', test: 'Test' };
  for (const [g, s] of Object.entries(scale)) L.push(`| ${label[g] || g} | ${s.files} | ${s.lines} |`);
  L.push('');
  L.push('## 最大文件 Top 15');
  L.push('');
  L.push('| 文件 | 行数 |');
  L.push('|------|-----:|');
  for (const f of topFiles) L.push(`| ${f.file} | ${f.lines} |`);
  L.push('');
  L.push('## 最长函数 Top 20（估算）');
  L.push('');
  L.push('| 文件 | 函数 | 起始行 | 行数 |');
  L.push('|------|------|-------:|-----:|');
  for (const f of topFns) L.push(`| ${f.file} | ${f.name} | ${f.line} | ${f.length} |`);
  L.push('');
  L.push(`## IPC handler：共 ${ipcTotal} 个，分布于 ${ipcCounts.length} 个文件`);
  L.push('');
  L.push('| 文件 | handler 数 |');
  L.push('|------|-----------:|');
  for (const f of ipcCounts.slice(0, 15)) L.push(`| ${f.file} | ${f.handlers} |`);
  L.push('');
  L.push('## Repository SQL 热点');
  L.push('');
  L.push('| 文件 | prepare 调用 | 最长 SQL 字面量（行） |');
  L.push('|------|-------------:|---------------------:|');
  for (const f of sqlHotspots) L.push(`| ${f.file} | ${f.prepares} | ${f.maxSqlLines} |`);
  L.push('');
  L.push(`## 渲染层残量：内联事件 ${evTotal} · innerHTML 赋值 ${ihTotal} · 硬编码颜色 ${hexTotal}`);
  L.push('');
  L.push('| 文件 | 内联事件 | innerHTML | #hex |');
  L.push('|------|---------:|----------:|-----:|');
  for (const f of rendererResiduals.slice(0, 15)) L.push(`| ${f.file} | ${f.inlineEvents} | ${f.innerHTML} | ${f.hexColors} |`);
  L.push('');
  if (designLintBaseline) {
    L.push('## design-lint 基线现值');
    L.push('');
    L.push('```json');
    L.push(JSON.stringify(designLintBaseline, null, 2));
    L.push('```');
    L.push('');
  }
  return L.join('\n');
}

const markdown = md();
if (STDOUT_ONLY) {
  console.log(markdown);
} else {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const mdPath = path.join(OUT_DIR, `${SNAP_DATE}.md`);
  const jsonPath = path.join(OUT_DIR, `${SNAP_DATE}.json`);
  fs.writeFileSync(mdPath, markdown, 'utf8');
  fs.writeFileSync(jsonPath, JSON.stringify(snapshot, null, 2), 'utf8');
  console.log(`[arch-metrics] 已写入 ${rel(mdPath)} 与 ${rel(jsonPath)}`);
  console.log(`[arch-metrics] 摘要：IPC handler ${ipcTotal} · 内联事件 ${evTotal} · innerHTML ${ihTotal} · 硬编码色 ${hexTotal} · 最大文件 ${topFiles[0].file}(${topFiles[0].lines})`);
}
