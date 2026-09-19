'use strict';
/**
 * i18n 间接转调门（V6.7 J67）——补上 `i18n-extract` 与 `i18n-check` 之间那一整类盲区。
 *
 * 缺陷背景（2026-09-19 阶段 7 C10 装机实测）：英文态下驾驶舱 KPI 条仍是中文
 * （「核心行动焦点」「AI 引擎健康度」「外发算力额度」）。逐个查 `en.js`：**这些 key 根本不在字典里**。
 *
 * 根因是两道既有扫描之间的盲区：
 *   · 源码写的是 `_si('核心行动焦点', …)`，而 `_si` 内部才是 `escapeHtml(t(labelKey))`
 *     ⇒ 文案**确实被 `t()` 包裹了，只是以变量形式**；
 *   · `i18n-extract` 按 `t('…')` **字面量**扫 ⇒ 收不到 ⇒ 字典无 key ⇒ 运行时优雅回退中文
 *     （回退是设计如此，不暴露 key，所以肉眼只看到"少翻了几个词"）；
 *   · `i18n-check` 的第 5 条"未被 `t()` 包裹的中文字面量"扫描**也不报**，因为它确实被包裹了。
 *   两道扫描各自都对，中间漏了一整类。实测 `i18n-check` 当时 exit 0。
 *
 * 本门守的是**这类形态**，不是那几个字符串：
 *   ① 先自动找出"把某个形参直接交给 `t()` 的辅助函数"（`showToast` / `_si` / `_ccsRow` …）；
 *   ② 再扫它们的调用点，凡该参数位上是**中文字面量**的，都必须能在 `en.js` 里查到 key。
 * 将来任何人再写一个这样的辅助函数，它的调用点自动进入普查范围——不需要维护白名单。
 *
 * 防恒真：辅助函数数、调用点数都有下限断言。扫不到东西时**报错**而不是"通过"，
 * 否则正则一退化，这道门就会变成一句恒真的空话。
 *
 * 用法：node scripts/i18n-indirect-check.js
 * 退出码：有未入字典的中文字面量 → 1；扫描面退化 → 1；否则 0。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const EN_PATH = path.join(RENDERER, 'locales', 'en.js');

/** 扫描面下限：低于它说明正则或目录遍历退化了，本门会变成恒真断言。 */
const MIN_HELPERS = 15;
const MIN_CALL_SITES = 200;
/** 未入字典的上限。**只降不升**：想加就是在给英文界面留中文。 */
const MAX_MISSING = 0;

const rel = f => path.relative(ROOT, f).split(path.sep).join('/');

function collect(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      if (name === 'locales' || name === 'assets' || name === 'node_modules') continue;
      collect(full, out);
    } else if (/\.js$/.test(name) && name !== 'i18n.js') out.push(full);
  }
  return out;
}

function loadDict() {
  if (!fs.existsSync(EN_PATH)) return {};
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(EN_PATH, 'utf8'), sandbox);
  return sandbox.window.__I18N_EN || {};
}

/** 函数体：从声明处的 `{` 起做括号配对。 */
function bodyOf(src, openBraceIndex) {
  let depth = 0;
  for (let j = openBraceIndex; j < src.length; j += 1) {
    const c = src[j];
    if (c === '{') depth += 1;
    else if (c === '}') { depth -= 1; if (depth === 0) return src.slice(openBraceIndex, j); }
  }
  return src.slice(openBraceIndex);
}

/** 浅层切分实参（忽略字符串与嵌套括号里的逗号）。 */
function splitArgs(args) {
  const parts = [];
  let depth = 0;
  let cur = '';
  let inString = null;
  let prev = '';
  for (const c of args) {
    if (inString) {
      cur += c;
      if (c === inString && prev !== '\\') inString = null;
      prev = c;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { inString = c; cur += c; prev = c; continue; }
    if ('([{'.includes(c)) depth += 1;
    if (')]}'.includes(c)) depth -= 1;
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; prev = c; continue; }
    cur += c;
    prev = c;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

function main() {
  const dict = loadDict();
  const files = collect(RENDERER, []);

  // ── ① 找出"把形参直接交给 t() 的"辅助函数
  const helpers = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const re = /function\s+(_?[A-Za-z][\w$]*)\s*\(([^)]*)\)\s*\{/g;
    let m;
    while ((m = re.exec(src))) {
      const name = m[1];
      const params = m[2].split(',').map(s => s.trim()).filter(Boolean);
      if (!params.length) continue;
      const body = bodyOf(src, re.lastIndex - 1);
      const positions = [];
      params.forEach((p, idx) => {
        if (new RegExp('\\bt\\(\\s*' + p.replace(/\$/g, '\\$') + '\\b').test(body)) positions.push(idx);
      });
      if (positions.length) helpers.push({ file: rel(file), name, positions });
    }
  }

  // ── ② 扫它们的调用点
  const callSites = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    for (const helper of helpers) {
      const re = new RegExp('\\b' + helper.name.replace(/\$/g, '\\$') + '\\s*\\(', 'g');
      let m;
      while ((m = re.exec(src))) {
        let j = re.lastIndex;
        let depth = 1;
        let args = '';
        for (; j < src.length && depth > 0; j += 1) {
          const c = src[j];
          if (c === '(') depth += 1; else if (c === ')') depth -= 1;
          if (depth > 0) args += c;
        }
        const parts = splitArgs(args);
        for (const pos of helper.positions) {
          const raw = (parts[pos] || '').trim();
          const lit = /^'([^']*)'$/.exec(raw) || /^"([^"]*)"$/.exec(raw);
          if (!lit) continue;
          const text = lit[1];
          if (!/[一-龥]/.test(text)) continue;
          callSites.push({
            file: rel(file), helper: helper.name, position: pos, text,
            inDict: Object.prototype.hasOwnProperty.call(dict, text),
          });
        }
      }
    }
  }

  const missing = callSites.filter(item => !item.inDict);
  const errors = [];

  console.log('[i18n-indirect-check] i18n 间接转调门（J67 盲区）');
  console.log(`  转调 t(形参) 的辅助函数 ${helpers.length} 个（下限 ${MIN_HELPERS}）`);
  console.log(`  经它们传入的中文字面量调用点 ${callSites.length} 处（下限 ${MIN_CALL_SITES}）`);
  console.log(`  其中未入 en.js 字典 ${missing.length} 处（上限 ${MAX_MISSING}）`);

  if (helpers.length < MIN_HELPERS) {
    errors.push(`只识别出 ${helpers.length} 个转调辅助函数（应 ≥ ${MIN_HELPERS}）——`
      + '扫描面已退化，本门会变成恒真断言。先修扫描，不要调低下限。');
  }
  if (callSites.length < MIN_CALL_SITES) {
    errors.push(`只扫到 ${callSites.length} 个中文字面量调用点（应 ≥ ${MIN_CALL_SITES}）——同上，扫描面退化了。`);
  }
  if (missing.length > MAX_MISSING) {
    errors.push(`${missing.length} 个中文文案以变量形式传给 t()，`
      + '`i18n:extract` 收不到、`i18n:check` 也不报，英文界面会静默回退中文。'
      + `请把它们补进 src/renderer/locales/en.js：\n      `
      + missing.map(x => `${x.file} :: ${x.helper}(${JSON.stringify(x.text)})`).join('\n      '));
  }

  if (errors.length) {
    console.error('\n[i18n-indirect-check] 失败：');
    errors.forEach(msg => console.error('  ' + msg));
    process.exitCode = 1;
    return;
  }
  console.log('[i18n-indirect-check] 通过：间接转调的中文文案全部已入字典。');
}

main();
