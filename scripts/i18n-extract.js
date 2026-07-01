/**
 * i18n 提取脚本：扫描渲染层代码里所有 t('…') 调用与 data-i18n* 标记，
 * 把"用到但 en.js 里还没有"的中文 key 自动追加到 en.js（待译值为空字符串）。
 *
 * 用法：node scripts/i18n-extract.js   （或 npm run i18n:extract）
 *
 * 设计：gettext 风格——中文原文即 key。新模块只要把面向用户的中文用 t() 包好，
 * 跑一次本脚本即可把新 key 收集进 en.js，翻译只需填空。已有翻译不会被覆盖。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const EN_PATH = path.join(RENDERER, 'locales', 'en.js');

/** 递归收集 .js / .html 文件（排除 locales 与 i18n.js 自身）。 */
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

/** 解析 en.js 现有字典。 */
function loadDict() {
  if (!fs.existsSync(EN_PATH)) return {};
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(EN_PATH, 'utf8'), sandbox);
  return sandbox.window.__I18N_EN || {};
}

/** 从源码提取 key：t('…') / t("…") 与 data-i18n="…" / data-i18n-ph / data-i18n-title。 */
function extractKeys(content) {
  const keys = new Set();
  // t('...') 或 t("...")，仅取含中文的（避免把纯英文 key 也算进来）
  const reT = /\bt\(\s*(['"])((?:\\.|(?!\1).)*?)\1/g;
  let m;
  while ((m = reT.exec(content)) !== null) {
    const k = m[2];
    if (/[一-龥]/.test(k)) keys.add(k);
  }
  // data-i18n* 属性
  const reAttr = /data-i18n(?:-ph|-title)?\s*=\s*"((?:\\.|[^"])*?)"/g;
  while ((m = reAttr.exec(content)) !== null) {
    if (/[一-龥]/.test(m[1])) keys.add(m[1]);
  }
  return keys;
}

function main() {
  const dict = loadDict();
  const files = collectFiles(RENDERER, []);
  const used = new Set();
  for (const f of files) {
    const content = fs.readFileSync(f, 'utf8');
    for (const k of extractKeys(content)) used.add(k);
  }
  const missing = [...used].filter(k => !Object.prototype.hasOwnProperty.call(dict, k)).sort();

  if (missing.length === 0) {
    console.log('[i18n:extract] 无新增 key，en.js 已覆盖全部 t() 调用。');
    return;
  }

  // 在 en.js 结尾 `};` 之前插入"自动提取（待译）"区块
  let en = fs.readFileSync(EN_PATH, 'utf8');
  const marker = '\n  // ── 自动提取（待译，请补充英文）──\n';
  const block = missing.map(k => '  ' + JSON.stringify(k) + ': "",').join('\n');
  const idx = en.lastIndexOf('};');
  if (idx < 0) { console.error('[i18n:extract] en.js 格式异常，未找到结尾 };'); process.exit(1); }
  en = en.slice(0, idx) + marker + block + '\n' + en.slice(idx);
  fs.writeFileSync(EN_PATH, en, 'utf8');

  console.log(`[i18n:extract] 已向 en.js 追加 ${missing.length} 条待译 key：`);
  missing.forEach(k => console.log('   ' + k));
  console.log('请在 en.js 中为这些 key 填写英文翻译。');
}

main();
