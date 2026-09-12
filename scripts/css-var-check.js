'use strict';
/**
 * V6.7 A2 · CSS 令牌可解析性门（`npm run css:var-check`）
 *
 * ── 为什么需要这道门 ───────────────────────────────────────────────────────
 * 2026-09-12 起线普查发现：渲染层引用了 41 个**从未在任何地方定义过**的 CSS 变量，
 * 共约 270 处。Playwright 真机取证（docs/V6.7/取证/A1-令牌真机取证.json）实测后果三档：
 *   · JS `getPropertyValue('--x')` 读到空串 → 回退成字符串 `'var(...)'` → Canvas 2D
 *     不解析 var()，`strokeStyle` 赋值被**静默丢弃**、保持默认 `#000000`（三张图恒黑）；
 *   · `var(--x)` 无兜底 → 该声明在计算值阶段失效（审计中心柱状图柱子实测 `rgba(0,0,0,0)`）；
 *   · `var(--x, 写死兜底)` → 永远走兜底，**切主题不变色**（暗/浅两次取值逐位相同）。
 * 三档的共同点是**不报错**，所以只能靠门拦。
 *
 * ── 本门守两条能力，不守"某几行代码还在不在" ─────────────────────────────
 *   ① 任何被 `var()` 或 `getPropertyValue()` 引用的自定义属性，必须在仓库里有定义；
 *   ② 任何**值里带 `var()` 的别名**必须在每个主题块里各定义一份。
 *      理由：CSS 自定义属性在**声明所在元素**上就完成 var() 替换，子元素继承的是
 *      替换后的值。`--primary: var(--accent)` 只写在 `:root` 时，浅色主题（`.light-theme`
 *      挂在 body 上）拿到的仍是 `:root` 的暗色 `--accent`——页面看着正常、切主题不动，
 *      正是上面第三档那种"最难发现"的形态。
 *
 * ── 注释必须先剥掉 ─────────────────────────────────────────────────────────
 * 起线普查时把注释里的说明文字当成了真实用法，误报出 `--css` / `--token` /
 * `--color-legacy-18b` 三个并不存在的"引用"。本门先剥注释再扫，因此不需要白名单
 * ——白名单会掩盖真实新增。
 *
 * ── 顺带：styles.css 的裸 px 字号 census ───────────────────────────────────
 * `scripts/design-lint.js` 的 barePxFont 只扫 `app.js` 与 `pages/*.js`（scanJsFile），
 * **styles.css 完全不在它的视野里**，于是 `.gw-tag{font-size:11px}` 这类"调了全局字号
 * 也不跟随"的规则长期无人看守。这里按文件基线只降不升补上这一面。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');

/** styles.css 裸 px 字号基线：只降不升。**不得为了过门调大**（见 CLAUDE.md 记忆纪律）。 */
const BARE_PX_FONT_BASELINE = 45;

/** 主题块选择器——`--x: var(--y)` 形态的别名必须在这些块里都出现。 */
const THEME_BLOCK_SELECTORS = [':root', '.light-theme'];

const errors = [];
const notes = [];
function fail(msg) { errors.push(msg); }

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, name.name);
    if (name.isDirectory()) {
      if (name.name === 'locales' || name.name === 'assets' || name.name === 'node_modules') continue;
      walk(full, out);
    } else if (/\.(js|css|html)$/.test(name.name)) out.push(full);
  }
  return out;
}

/**
 * 剥注释：块注释一律剥；行注释只剥「整行以 // 开头」的那种。
 * 后者刻意保守——`'file://'`、`https://…` 这类字符串里的 `//` 不在行首，不会被误伤。
 */
function stripComments(src) {
  const noBlock = src.replace(/\/\*[\s\S]*?\*\//g, ' ');
  return noBlock.split('\n').map((line) => (/^\s*\/\//.test(line) ? '' : line)).join('\n');
}

// ── 1) 收集定义 ──────────────────────────────────────────────────────────────
const files = walk(RENDERER);
const defs = new Set();
/** name → Set(出现该定义的主题块选择器)；只统计主题块内的声明 */
const themeDefs = new Map();
/** 值里带 var() 的别名名集合（按主题块分别记） */
const aliasInBlock = new Map(THEME_BLOCK_SELECTORS.map((s) => [s, new Set()]));

for (const file of files) {
  const raw = fs.readFileSync(file, 'utf-8');
  const src = stripComments(raw);
  if (file.endsWith('.css')) {
    for (const m of src.matchAll(/(^|[{;\s])(--[A-Za-z0-9_-]+)\s*:/g)) defs.add(m[2]);
    // 主题块内的声明单独记一份（用于别名双主题检查）
    for (const sel of THEME_BLOCK_SELECTORS) {
      const re = new RegExp(`(^|\\})\\s*${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`, 'g');
      for (const block of src.matchAll(re)) {
        for (const d of block[2].matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;]*);/g)) {
          if (!themeDefs.has(d[1])) themeDefs.set(d[1], new Set());
          themeDefs.get(d[1]).add(sel);
          if (/var\(/.test(d[2])) aliasInBlock.get(sel).add(d[1]);
        }
      }
    }
  }
  for (const m of src.matchAll(/setProperty\(\s*['"](--[A-Za-z0-9_-]+)['"]/g)) defs.add(m[1]);
  for (const m of src.matchAll(/style\s*=\s*["'][^"']*?(--[A-Za-z0-9_-]+)\s*:/g)) defs.add(m[1]);
}

// ── 2) 收集使用 ──────────────────────────────────────────────────────────────
const uses = new Map();          // name → [ 'rel:line', … ]
const jsReads = new Map();       // name → [ 'rel:line', … ]（getPropertyValue，Canvas/SVG 取色面）
for (const file of files) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const lines = stripComments(fs.readFileSync(file, 'utf-8')).split('\n');
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
      if (!uses.has(m[1])) uses.set(m[1], []);
      uses.get(m[1]).push(`${rel}:${i + 1}`);
    }
    for (const m of line.matchAll(/getPropertyValue\(\s*['"](--[A-Za-z0-9_-]+)['"]/g)) {
      if (!jsReads.has(m[1])) jsReads.set(m[1], []);
      jsReads.get(m[1]).push(`${rel}:${i + 1}`);
    }
  });
}

// ── 3) 自检：扫描器本身必须有鉴别力（防"正则挂了 → 恒绿"）────────────────────
if (defs.size < 150) fail(`扫描器自检失败：只收集到 ${defs.size} 个 CSS 变量定义（正常应 >150），正则可能已失效`);
if (uses.size < 100) fail(`扫描器自检失败：只收集到 ${uses.size} 种 var() 使用（正常应 >100），正则可能已失效`);
if (!defs.has('--accent') || !defs.has('--color-text-primary')) fail('扫描器自检失败：连 --accent / --color-text-primary 都没收集到');

// ── 4) 断言①：不得引用未定义的变量 ──────────────────────────────────────────
const missing = [];
for (const [name, at] of uses) if (!defs.has(name)) missing.push({ name, at, via: 'var()' });
for (const [name, at] of jsReads) if (!defs.has(name)) missing.push({ name, at, via: 'getPropertyValue()' });
if (missing.length) {
  fail(`引用了 ${missing.length} 个未定义的 CSS 变量（Canvas 取色会静默落回黑色，CSS 声明会整条失效）：`);
  for (const m of missing.slice(0, 30)) {
    errors.push(`    ${m.name}  经 ${m.via}  ${m.at.length} 处，例：${m.at.slice(0, 3).join(', ')}`);
  }
  if (missing.length > 30) errors.push(`    …另有 ${missing.length - 30} 个未列出`);
} else {
  notes.push(`① 全部 ${uses.size} 种 var() 引用与 ${jsReads.size} 种 JS 令牌读取都有定义`);
}

// ── 5) 断言②：值里带 var() 的别名必须在每个主题块里各定义一份 ────────────────
const rootAlias = aliasInBlock.get(':root');
const lightAlias = aliasInBlock.get('.light-theme');
const onlyRoot = [...rootAlias].filter((n) => !lightAlias.has(n)).sort();
const onlyLight = [...lightAlias].filter((n) => !rootAlias.has(n)).sort();
if (rootAlias.size === 0) {
  fail('扫描器自检失败：:root 里一个「值含 var() 的别名」都没找到，主题块正则可能已失效');
} else if (onlyRoot.length || onlyLight.length) {
  if (onlyRoot.length) fail(`以下别名只在 :root 定义、.light-theme 缺失 → 浅色主题会拿到暗色值且不报错：${onlyRoot.join(' ')}`);
  if (onlyLight.length) fail(`以下别名只在 .light-theme 定义、:root 缺失 → 暗色主题下该属性直接失效：${onlyLight.join(' ')}`);
} else {
  notes.push(`② ${rootAlias.size} 个含 var() 的别名在 :root 与 .light-theme 两侧完全对齐`);
}

// ── 6) 断言③：styles.css 裸 px 字号只降不升 ─────────────────────────────────
const stylesCss = stripComments(fs.readFileSync(path.join(RENDERER, 'styles.css'), 'utf-8'));
const barePx = [...stylesCss.matchAll(/font-size\s*:\s*\d+px/gi)].length;
if (barePx > BARE_PX_FONT_BASELINE) {
  fail(`styles.css 裸 px 字号 ${barePx} 处，超过基线 ${BARE_PX_FONT_BASELINE}（这些规则不跟随「显示偏好 → 字号」；新增请写 calc(Npx * var(--font-scale))）`);
} else {
  notes.push(`③ styles.css 裸 px 字号 ${barePx} 处，基线 ${BARE_PX_FONT_BASELINE}（只降不升）`);
  if (barePx < BARE_PX_FONT_BASELINE) notes.push(`   ↳ 已低于基线，可把 BARE_PX_FONT_BASELINE 下调到 ${barePx}`);
}

// ── 输出 ────────────────────────────────────────────────────────────────────
console.log('[css-var-check] CSS 令牌可解析性门');
for (const n of notes) console.log(`  ✓ ${n}`);
if (errors.length) {
  console.error('\n[css-var-check] 失败：');
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
console.log(`[css-var-check] 通过：${defs.size} 个令牌定义、${uses.size} 种 var() 引用、${jsReads.size} 种 JS 令牌读取全部可解析。`);
process.exit(0);
