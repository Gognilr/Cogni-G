#!/usr/bin/env node
/* eslint-disable */
/**
 * V5.2 A3 maintainability score generator.
 *
 * This is a report-only gate candidate. It defines Cogni-G specific thresholds
 * and produces Markdown + JSON evidence for later Q2/Q3 trend/gate work.
 *
 * Usage:
 *   node scripts/maintainability-score.js
 *   node scripts/maintainability-score.js --stdout
 *   node scripts/maintainability-score.js --date=YYYY-MM-DD
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const { resolveDiagnosticOutput } = require('./diagnostic-output');
const STDOUT_ONLY = argv.includes('--stdout');
const dateArg = argv.find(a => a.startsWith('--date='));
const SNAP_DATE = dateArg ? dateArg.slice('--date='.length) : new Date().toISOString().slice(0, 10);
const DOC_PATH = path.join(ROOT, 'docs', 'V5.2', '可维护性评分规则.md');
const JSON_PATH = path.join(ROOT, 'docs', 'V5.2', 'metrics', `maintainability-score-${SNAP_DATE}.json`);
const OUTPUT = resolveDiagnosticOutput(argv, {
  name: 'maintainability-score',
  baselineDir: path.join(ROOT, 'docs', 'V5.2'),
});
const OUTPUT_DOC_PATH = OUTPUT.updateBaseline
  ? DOC_PATH
  : path.join(OUTPUT.outputDir, path.basename(DOC_PATH));
const OUTPUT_JSON_PATH = OUTPUT.updateBaseline
  ? JSON_PATH
  : path.join(OUTPUT.outputDir, path.basename(JSON_PATH));

const rel = f => path.relative(ROOT, f).replace(/\\/g, '/');
const exists = f => fs.existsSync(f);
const read = f => fs.readFileSync(f, 'utf8');
const linesOf = src => src.split(/\r?\n/);

const THRESHOLDS = {
  fileLines: {
    label: '单文件行数',
    unit: 'lines',
    green: 1200,
    yellow: 2500,
    red: 4000,
    reason: 'Vanilla JS/TS 文件超过 2500 行后，局部改动的审查成本和回归面会明显上升；超过 4000 行必须拆分。',
  },
  functionLines: {
    label: '单函数行数',
    unit: 'lines',
    green: 120,
    yellow: 250,
    red: 400,
    reason: '超过 250 行的函数通常混合数据加载、状态变更和渲染；超过 400 行应优先拆出纯函数或渲染片段。',
  },
  cyclomatic: {
    label: '估算圈复杂度',
    unit: 'branches',
    green: 15,
    yellow: 30,
    red: 50,
    reason: '按 if/for/while/case/catch/&&/||/? 的启发式计数；超过 30 需要局部拆分或增加针对性测试。',
  },
  ipcHandlers: {
    label: 'IPC handler/文件',
    unit: 'handlers',
    green: 20,
    yellow: 35,
    red: 45,
    reason: '单 IPC 文件超过 35 个 handler 后边界职责难复核；超过 45 个进入胖 IPC 首刀候选。',
  },
  repositoryPrepare: {
    label: 'Repository prepare 调用/文件',
    unit: 'prepare()',
    green: 20,
    yellow: 40,
    red: 60,
    reason: 'prepare 调用过多通常意味着 read/write model 混杂或 SQL 组装过集中。',
  },
  repositorySqlLines: {
    label: '最长 SQL 字面量',
    unit: 'lines',
    green: 25,
    yellow: 60,
    red: 100,
    reason: '长 SQL 可以存在，但超过 60 行需要确认是否应拆 view/read-model；超过 100 行必须专项复核。',
  },
  pageDomSignals: {
    label: '页面 DOM 构造信号',
    unit: 'signals',
    green: 350,
    yellow: 900,
    red: 1600,
    reason: '统计 HTML 标签字面量、createElement、innerHTML/insertAdjacentHTML 等静态信号；超过 900 表示页面渲染片段过密。',
  },
  inlineEvents: {
    label: '内联事件残量/文件',
    unit: 'events',
    green: 0,
    yellow: 10,
    red: 30,
    reason: '内联事件仍是 XSS 与可维护性共同热点；目标是新增为 0，存量逐页下降。',
  },
};

const WEIGHTS = {
  fileLines: 15,
  functionLines: 15,
  cyclomatic: 15,
  ipcHandlers: 15,
  repositoryPrepare: 10,
  repositorySqlLines: 10,
  pageDomSignals: 10,
  inlineEvents: 10,
};

function walk(dir, exts, out = []) {
  if (!exists(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    if (['node_modules', 'dist', '.venv', '__pycache__', 'release'].includes(name)) continue;
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) walk(full, exts, out);
    else if (exts.some(ext => name.endsWith(ext))) out.push(full);
  }
  return out;
}

function severity(value, rule) {
  if (value <= rule.green) return 'green';
  if (value <= rule.yellow) return 'yellow';
  if (value <= rule.red) return 'red';
  return 'critical';
}

function severityScore(sev) {
  return { green: 100, yellow: 80, red: 55, critical: 30 }[sev] || 0;
}

function stripCode(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ')
    .replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');
}

const FN_HEAD = /^\s*(?:export\s+)?(?:public\s+|private\s+|protected\s+|static\s+)*(?:async\s+)?(?:function\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>\s*\{)|([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?::\s*[\w<>\[\]| .]+\s*)?\{\s*$)/;
const FN_BLACKLIST = /^(if|for|while|switch|catch|return|else|do|new|typeof|await|function)$/;
function scanFunctions(file) {
  const lines = linesOf(read(file));
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(FN_HEAD);
    if (!m) continue;
    const name = m[1] || m[2] || m[3];
    if (!name || FN_BLACKLIST.test(name)) continue;
    let depth = 0;
    let started = false;
    let end = -1;
    for (let j = i; j < lines.length && j < i + 5000; j++) {
      const code = stripCode(lines[j]);
      for (const ch of code) {
        if (ch === '{') { depth++; started = true; }
        else if (ch === '}') depth--;
      }
      if (started && depth <= 0) { end = j; break; }
      if (!started && j > i + 2) break;
    }
    if (end <= i) continue;
    const body = stripCode(lines.slice(i, end + 1).join('\n'));
    const branchMatches = body.match(/\b(if|for|while|case|catch)\b|&&|\|\||\?/g) || [];
    out.push({
      file: rel(file),
      name,
      line: i + 1,
      length: end - i + 1,
      cyclomatic: 1 + branchMatches.length,
    });
  }
  return out;
}

function scanFiles(files) {
  return files.map(file => ({ file: rel(file), lines: linesOf(read(file)).length }))
    .sort((a, b) => b.lines - a.lines || a.file.localeCompare(b.file));
}

function scanIpc(files) {
  return files.map(file => {
    const src = read(file);
    return { file: rel(file), handlers: (src.match(/ipcMain\.handle\(/g) || []).length };
  }).filter(x => x.handlers > 0).sort((a, b) => b.handlers - a.handlers || a.file.localeCompare(b.file));
}

function scanRepositories(files) {
  const SQL_KEYWORD = /\b(SELECT|INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|CREATE\s+TABLE|WITH\s+RECURSIVE)\b/i;
  return files.map(file => {
    const src = read(file);
    const literals = src.match(/`[^`]*`/g) || [];
    let maxSqlLines = 0;
    for (const lit of literals) {
      if (SQL_KEYWORD.test(lit)) maxSqlLines = Math.max(maxSqlLines, lit.split('\n').length);
    }
    return {
      file: rel(file),
      prepares: (src.match(/\.prepare\(/g) || []).length,
      maxSqlLines,
    };
  }).sort((a, b) => (b.prepares + b.maxSqlLines) - (a.prepares + a.maxSqlLines));
}

/**
 * 剥注释（与 scripts/inline-handler-census.js 同一处理）：块注释、整行行注释、
 * HTML 注释。评分器此前直接在原文上匹配，把文档/注释里的 `onclick="fn()"` 示例
 * 也计入内联事件残量，报告维度会因为改注释措辞而变化——即 V6.3 登记的 O-5 误报。
 */
function stripCommentsForInlineScan(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function scanRendererPages(files) {
  // 与 census 同一语义：`(?<![.\w$])` 排除 `el.onchange = fn` 这类 JS 属性赋值
  // （函数对象，不受 CSP script-src 'unsafe-inline' 约束），只统计标签属性位置的内联事件。
  const RE_INLINE_EV = /(?<![.\w$])\bon(?:click|change|input|blur|focus|keydown|keyup|keypress|submit|dblclick|mousedown|mouseup|mouseover|mouseout|mousemove|contextmenu|wheel|drop|dragover|dragstart)\s*=\s*["']/g;
  return files.map(file => {
    const src = read(file);
    const inlineScanSrc = stripCommentsForInlineScan(src);
    const tagLiterals = (src.match(/<\/?[a-zA-Z][\w-]*(?:\s|>|\/)/g) || []).length;
    const createElement = (src.match(/\.createElement\s*\(/g) || []).length;
    const htmlWrites = (src.match(/\.innerHTML\s*[+]?=|insertAdjacentHTML\s*\(/g) || []).length;
    const templateJoins = (src.match(/\.join\(\s*['"]\s*['"]\s*\)/g) || []).length;
    return {
      file: rel(file),
      lines: linesOf(src).length,
      domSignals: tagLiterals + createElement * 3 + htmlWrites * 5 + templateJoins * 5,
      inlineEvents: (inlineScanSrc.match(RE_INLINE_EV) || []).length,
      innerHTMLWrites: htmlWrites,
      tagLiterals,
    };
  }).sort((a, b) => b.domSignals - a.domSignals || a.file.localeCompare(b.file));
}

function worstMetric(key, rows, valueKey) {
  const row = rows[0] || null;
  const value = row ? row[valueKey] : 0;
  const sev = severity(value, THRESHOLDS[key]);
  return { key, value, severity: sev, score: severityScore(sev), hotspot: row };
}

function dimensionTable(metrics) {
  return Object.values(metrics).map(m => ({
    key: m.key,
    label: THRESHOLDS[m.key].label,
    value: m.value,
    unit: THRESHOLDS[m.key].unit,
    severity: m.severity,
    score: m.score,
    hotspot: m.hotspot,
    threshold: THRESHOLDS[m.key],
  }));
}

function weightedScore(metrics) {
  let total = 0;
  let weight = 0;
  for (const m of Object.values(metrics)) {
    const w = WEIGHTS[m.key] || 0;
    total += m.score * w;
    weight += w;
  }
  return Math.round(total / Math.max(1, weight));
}

function level(score) {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 65) return 'C';
  if (score >= 50) return 'D';
  return 'E';
}

function loadDesignLintBaseline() {
  const p = path.join(ROOT, 'scripts', 'design-lint-baseline.json');
  if (!exists(p)) return null;
  try { return JSON.parse(read(p)); } catch (_) { return null; }
}

function collect() {
  const rendererFiles = walk(path.join(ROOT, 'src', 'renderer'), ['.js']).filter(f => !rel(f).includes('/locales/'));
  const rendererPageFiles = walk(path.join(ROOT, 'src', 'renderer', 'pages'), ['.js']);
  const tsFiles = [
    ...walk(path.join(ROOT, 'src', 'main'), ['.ts']),
    ...walk(path.join(ROOT, 'src', 'services'), ['.ts']),
    ...walk(path.join(ROOT, 'src', 'repositories'), ['.ts']),
  ];
  const jsTsFiles = [...rendererFiles, ...tsFiles, ...walk(path.join(ROOT, 'test'), ['.js'])];
  const fileRows = scanFiles(jsTsFiles);
  const fnRows = jsTsFiles.flatMap(scanFunctions).sort((a, b) => b.length - a.length || b.cyclomatic - a.cyclomatic);
  const complexityRows = [...fnRows].sort((a, b) => b.cyclomatic - a.cyclomatic || b.length - a.length);
  const ipcRows = scanIpc(walk(path.join(ROOT, 'src', 'main', 'ipc'), ['.ts']));
  const repoRows = scanRepositories(walk(path.join(ROOT, 'src', 'repositories'), ['.ts']));
  const repoSqlRows = [...repoRows].sort((a, b) => b.maxSqlLines - a.maxSqlLines || b.prepares - a.prepares);
  const rendererRows = scanRendererPages(rendererPageFiles);
  const inlineRows = [...rendererRows].sort((a, b) => b.inlineEvents - a.inlineEvents || b.domSignals - a.domSignals);

  const metrics = {
    fileLines: worstMetric('fileLines', fileRows, 'lines'),
    functionLines: worstMetric('functionLines', fnRows, 'length'),
    cyclomatic: worstMetric('cyclomatic', complexityRows, 'cyclomatic'),
    ipcHandlers: worstMetric('ipcHandlers', ipcRows, 'handlers'),
    repositoryPrepare: worstMetric('repositoryPrepare', repoRows, 'prepares'),
    repositorySqlLines: worstMetric('repositorySqlLines', repoSqlRows, 'maxSqlLines'),
    pageDomSignals: worstMetric('pageDomSignals', rendererRows, 'domSignals'),
    inlineEvents: worstMetric('inlineEvents', inlineRows, 'inlineEvents'),
  };
  const score = weightedScore(metrics);
  return {
    date: SNAP_DATE,
    generatedBy: 'scripts/maintainability-score.js',
    score,
    level: level(score),
    thresholds: THRESHOLDS,
    weights: WEIGHTS,
    dimensions: dimensionTable(metrics),
    top: {
      files: fileRows.slice(0, 15),
      functions: fnRows.slice(0, 20),
      cyclomatic: complexityRows.slice(0, 20),
      ipc: ipcRows.slice(0, 15),
      repositories: repoRows.slice(0, 15),
      repositorySql: repoSqlRows.slice(0, 15),
      rendererPages: rendererRows.slice(0, 15),
      inlineEvents: inlineRows.filter(x => x.inlineEvents > 0).slice(0, 15),
    },
    designLintBaseline: loadDesignLintBaseline(),
  };
}

function mdTable(rows, cols) {
  const out = [];
  out.push(`| ${cols.map(c => c.title).join(' | ')} |`);
  out.push(`| ${cols.map(c => c.right ? '---:' : '---').join(' | ')} |`);
  for (const row of rows) out.push(`| ${cols.map(c => String(c.value(row) ?? '').replace(/\|/g, '\\|')).join(' | ')} |`);
  return out;
}

function render(snapshot) {
  const L = [];
  L.push(`# 可维护性评分规则 · ${snapshot.date}`);
  L.push('');
  L.push('> V5.2 A3 产物。由 `node scripts/maintainability-score.js` 生成；当前为报告模式，不阻断 `verify`。函数长度、圈复杂度和 DOM 信号均为静态启发式，适合趋势和排序，不替代人工审查。');
  L.push('');
  L.push(`## 当前评分：${snapshot.score}/100（${snapshot.level}）`);
  L.push('');
  L.push(...mdTable(snapshot.dimensions, [
    { title: '维度', value: r => r.label },
    { title: '当前最差值', right: true, value: r => `${r.value} ${r.unit}` },
    { title: '等级', value: r => r.severity },
    { title: '分项分', right: true, value: r => r.score },
    { title: '热点', value: r => r.hotspot ? `${r.hotspot.file}${r.hotspot.line ? `:${r.hotspot.line}` : ''}` : '-' },
  ]));
  L.push('');
  L.push('## 阈值定义');
  L.push('');
  L.push('| 维度 | Green | Yellow | Red | Critical | 口径 |');
  L.push('|---|---:|---:|---:|---:|---|');
  for (const [key, r] of Object.entries(snapshot.thresholds)) {
    L.push(`| ${r.label} | <=${r.green} | <=${r.yellow} | <=${r.red} | >${r.red} | ${r.reason} |`);
  }
  L.push('');
  L.push('## 门禁候选');
  L.push('');
  L.push('- 立即可转增量门：`inlineEvents` 新增必须为 0；`fileLines` / `ipcHandlers` / `repositoryPrepare` 不允许新增 critical 文件。');
  L.push('- 暂不建议硬阻断：`functionLines`、`cyclomatic`、`pageDomSignals`，先作为 R/I/B/P 波次排序依据，因为静态估算误差和历史债较多。');
  L.push('- 与现有 `design-lint` 的关系：`design-lint` 继续守设计令牌/XSS 增量；本评分器负责架构可维护性排序，二者都先报告或增量，不清空存量即不阻断。');
  L.push('');
  L.push('## 热点明细');
  L.push('');
  L.push('### 最大文件 Top 15');
  L.push('');
  L.push(...mdTable(snapshot.top.files, [
    { title: '文件', value: r => r.file },
    { title: '行数', right: true, value: r => r.lines },
  ]));
  L.push('');
  L.push('### 最长函数 Top 20');
  L.push('');
  L.push(...mdTable(snapshot.top.functions, [
    { title: '文件', value: r => `${r.file}:${r.line}` },
    { title: '函数', value: r => r.name },
    { title: '行数', right: true, value: r => r.length },
    { title: '估算圈复杂度', right: true, value: r => r.cyclomatic },
  ]));
  L.push('');
  L.push('### 圈复杂度 Top 20');
  L.push('');
  L.push(...mdTable(snapshot.top.cyclomatic, [
    { title: '文件', value: r => `${r.file}:${r.line}` },
    { title: '函数', value: r => r.name },
    { title: '估算圈复杂度', right: true, value: r => r.cyclomatic },
    { title: '行数', right: true, value: r => r.length },
  ]));
  L.push('');
  L.push('### IPC handler Top 15');
  L.push('');
  L.push(...mdTable(snapshot.top.ipc, [
    { title: '文件', value: r => r.file },
    { title: 'handler', right: true, value: r => r.handlers },
  ]));
  L.push('');
  L.push('### Repository SQL Top 15');
  L.push('');
  L.push(...mdTable(snapshot.top.repositories, [
    { title: '文件', value: r => r.file },
    { title: 'prepare', right: true, value: r => r.prepares },
    { title: '最长 SQL 行', right: true, value: r => r.maxSqlLines },
  ]));
  L.push('');
  L.push('### Renderer 页面 DOM 信号 Top 15');
  L.push('');
  L.push(...mdTable(snapshot.top.rendererPages, [
    { title: '文件', value: r => r.file },
    { title: 'DOM 信号', right: true, value: r => r.domSignals },
    { title: '内联事件', right: true, value: r => r.inlineEvents },
    { title: 'innerHTML 写', right: true, value: r => r.innerHTMLWrites },
  ]));
  L.push('');
  L.push('## 后续治理指向');
  L.push('');
  L.push('- `R1/R2/R3` 优先看最大 Renderer 页面、DOM 信号和内联事件 Top 表。');
  L.push('- `I2` 优先看 IPC handler Top 表；当前阈值把超过 45 handler 的 IPC 文件标为 critical。');
  L.push('- `B1/B3` 优先看 Repository prepare 和最长 SQL Top 表。');
  L.push('- `P1/P3` 可复用 DOM 信号 Top 表选取性能采样页面。');
  L.push(`- 完整机器可读明细：\`${rel(JSON_PATH)}\`。`);
  L.push('');
  return L.join('\n');
}

if (require.main === module) {
  const snapshot = collect();
  const markdown = render(snapshot);
  if (STDOUT_ONLY) {
    process.stdout.write(markdown);
  } else {
    fs.mkdirSync(path.dirname(OUTPUT_DOC_PATH), { recursive: true });
    fs.mkdirSync(path.dirname(OUTPUT_JSON_PATH), { recursive: true });
    fs.writeFileSync(OUTPUT_DOC_PATH, markdown, 'utf8');
    fs.writeFileSync(OUTPUT_JSON_PATH, JSON.stringify(snapshot, null, 2), 'utf8');
    console.log(`Wrote ${rel(OUTPUT_DOC_PATH)}`);
    console.log(`Wrote ${rel(OUTPUT_JSON_PATH)}`);
    console.log(JSON.stringify({ score: snapshot.score, level: snapshot.level }, null, 2));
  }
}

module.exports = { collect, render, THRESHOLDS, WEIGHTS, severity, level };
