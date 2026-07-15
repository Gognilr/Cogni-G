/**
 * i18n 守卫脚本：
 *  1) 列出 en.js 中"已有 key 但英文为空"的待译项（告警，不阻断）
 *  2) 列出 t()/window.t()/_t() 用到但 en.js 缺失的 key → 阻断（exit 1）
 *  3) 扫描 data-i18n / data-i18n-ph / data-i18n-title 属性值是否入字典 → 阻断
 *  4) 扫描 PAGE_TITLES / pageTitles / pageSubtitles 对象值是否入字典 → 阻断
 *  5) 粗略扫描"未被 t() 包裹"的中文字面量（提示，含误报，不阻断）
 *
 * 用法：node scripts/i18n-check.js  （或 npm run i18n:check）
 * 退出码：缺失 key 为 1，仅待译/未包裹时为 0。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const EN_PATH = path.join(RENDERER, 'locales', 'en.js');
const UNWRAPPED_BASELINE_PATH = path.join(__dirname, 'i18n-unwrapped-baseline.json');

function collectFiles(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      if (name === 'locales' || name === 'node_modules' || name === 'assets') continue;
      collectFiles(full, out);
    } else if (/\.(js|html)$/.test(name) && name !== 'i18n.js') {
      out.push(full);
    }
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

/** 收集 t() / window.t() / _t() 调用的中文 key（含条件表达式内字面量） */
function usedKeys(content, keys) {
  // 匹配 t( / window.t( / _t( 后的字符串字面量，含三元/||内的 'key'
  const reT = /(?:window\.t|_t|\bt)\(\s*(?:[^'",()]*?\?\s*)?(['"])((?:\\.|(?!\1).)*?)\1/g;
  let m;
  while ((m = reT.exec(content)) !== null) {
    if (/[一-龥]/.test(m[2])) keys.add(m[2]);
  }
  // 捕获三元表达式另一半：t(cond ? 'A' : 'B') 中的 'B'
  const reTern = /(?:window\.t|_t|\bt)\(\s*[^'",()]*?\?\s*['"][^'"]*['"]\s*:\s*(['"])((?:\\.|(?!\1).)*?)\1/g;
  while ((m = reTern.exec(content)) !== null) {
    if (/[一-龥]/.test(m[2])) keys.add(m[2]);
  }
}

/** 扫描 data-i18n / data-i18n-ph / data-i18n-title 属性值 */
function scanDataI18n(content, file, dict, missing) {
  const re = /data-i18n(?:-ph|-title)?=["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    const key = m[1];
    if (/[一-龥]/.test(key) && !Object.prototype.hasOwnProperty.call(dict, key)) {
      missing.push(`[data-i18n] ${path.relative(ROOT, file)}: "${key.slice(0, 40)}"`);
    }
  }
}

/** 扫描 PAGE_TITLES / pageTitles / pageSubtitles 对象的字符串值 */
function scanPageTitles(content, file, dict, missing) {
  const blockRe = /(?:PAGE_TITLES|pageTitles|pageSubtitles)\s*=\s*\{([^}]*)\}/g;
  let block;
  while ((block = blockRe.exec(content)) !== null) {
    const valRe = /:\s*['"]([^'"]+)['"]/g;
    let m;
    while ((m = valRe.exec(block[1])) !== null) {
      const key = m[1];
      if (/[一-龥]/.test(key) && !Object.prototype.hasOwnProperty.call(dict, key)) {
        missing.push(`[pageTitles] ${path.relative(ROOT, file)}: "${key.slice(0, 40)}"`);
      }
    }
  }
}

/** 粗略扫描"未被 t() 包裹"的中文字符串字面量（提示，存在误报）。 */
function scanUnwrapped(content, file, hits) {
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
    // 单行内的 t(...) 可能包含条件/回退表达式，逐字面量的短前缀判断会误报其内部中文 key。
    if (/(?:window\.t|_t|\bt)\(/.test(line)) continue;
    const re = /(['"])((?:\\.|(?!\1).)*?[一-龥](?:\\.|(?!\1).)*?)\1/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      const before = line.slice(Math.max(0, m.index - 10), m.index);
      // 已被 t( / window.t( / _t( 包裹 / data-i18n 属性 / console 调试 → 跳过
      if (/(?:window\.t|_t|\bt)\($/.test(before)) continue;
      if (/data-i18n/.test(line.slice(Math.max(0, m.index - 30), m.index))) continue;
      if (/console\./.test(line)) continue;
      hits.push(`${path.relative(ROOT, file)}:${i + 1}  ${m[2].slice(0, 24)}`);
    }
  }
}

function main() {
  const dict = loadDict();
  const files = collectFiles(RENDERER, []);

  // 1) 已有 key 但英文为空
  const emptyVals = Object.keys(dict).filter(k => !dict[k]).sort();

  // 2) t()/window.t()/_t() 用到但缺失
  const used = new Set();
  for (const f of files) usedKeys(fs.readFileSync(f, 'utf8'), used);
  const missing = [...used].filter(k => !Object.prototype.hasOwnProperty.call(dict, k)).sort();

  // 3) data-i18n 属性缺失
  const dataI18nMissing = [];
  for (const f of files) scanDataI18n(fs.readFileSync(f, 'utf8'), f, dict, dataI18nMissing);

  // 4) pageTitles/pageSubtitles 值缺失
  const titlesMissing = [];
  for (const f of files) scanPageTitles(fs.readFileSync(f, 'utf8'), f, dict, titlesMissing);

  // 5) 未包裹中文（提示）
  const unwrapped = [];
  for (const f of files) scanUnwrapped(fs.readFileSync(f, 'utf8'), f, unwrapped);
  const baseline = fs.existsSync(UNWRAPPED_BASELINE_PATH)
    ? JSON.parse(fs.readFileSync(UNWRAPPED_BASELINE_PATH, 'utf8')) : { max_unwrapped_renderer_literals: 0 };
  const unwrappedExceeded = unwrapped.length > Number(baseline.max_unwrapped_renderer_literals || 0);

  console.log('===== i18n 守卫报告 =====');
  console.log(`字典 key 总数: ${Object.keys(dict).length}`);
  console.log(`待译（值为空）: ${emptyVals.length}`);
  emptyVals.slice(0, 40).forEach(k => console.log('   [待译] ' + k));
  if (emptyVals.length > 40) console.log(`   … 其余 ${emptyVals.length - 40} 条`);

  console.log(`\nt() 用到但字典缺失: ${missing.length}${missing.length ? '  ← 阻断' : ''}`);
  missing.slice(0, 40).forEach(k => console.log('   [缺失] ' + k));

  console.log(`\ndata-i18n 属性缺失: ${dataI18nMissing.length}${dataI18nMissing.length ? '  ← 阻断' : ''}`);
  dataI18nMissing.slice(0, 20).forEach(h => console.log('   ' + h));

  console.log(`\npageTitles/Subtitles 值缺失: ${titlesMissing.length}${titlesMissing.length ? '  ← 阻断' : ''}`);
  titlesMissing.slice(0, 20).forEach(h => console.log('   ' + h));

  console.log(`\n未被 t() 包裹的中文字面量: ${unwrapped.length}（基线 ${baseline.max_unwrapped_renderer_literals}${unwrappedExceeded ? ' ← 阻断' : ''}）`);
  unwrapped.slice(0, 30).forEach(h => console.log('   [未包裹] ' + h));
  if (unwrapped.length > 30) console.log(`   … 其余 ${unwrapped.length - 30} 处`);

  console.log('\n=========================');

  const hardFail = missing.length + dataI18nMissing.length + titlesMissing.length + (unwrappedExceeded ? 1 : 0);
  if (hardFail > 0) {
    console.error(`\n✗ i18n 门禁失败：共 ${hardFail} 项缺失或新增硬编码，请补入 en.js 或使用 t() 后重试。`);
    process.exit(1);
  }
  console.log('✓ i18n 检查通过');
  process.exit(0);
}

main();
