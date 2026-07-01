/**
 * i18n 守卫脚本（告警不阻断）：
 *  1) 列出 en.js 中"已有 key 但英文为空"的待译项；
 *  2) 列出 t('…') 用到但 en.js 缺失的 key；
 *  3) （提示性）扫描渲染层未被 t() 包裹的中文字符串字面量，提醒迁移。
 *
 * 用法：node scripts/i18n-check.js  （或 npm run i18n:check）
 * 退出码恒为 0（阶段一不阻断 CI；骨架迁移完成后可改为缺译时退出非 0 硬卡）。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const EN_PATH = path.join(RENDERER, 'locales', 'en.js');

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

function usedKeys(content, keys) {
  const reT = /\bt\(\s*(['"])((?:\\.|(?!\1).)*?)\1/g;
  let m;
  while ((m = reT.exec(content)) !== null) {
    if (/[一-龥]/.test(m[2])) keys.add(m[2]);
  }
}

/** 粗略扫描"未被 t() 包裹"的中文字符串字面量（仅提示，存在误报）。 */
function scanUnwrapped(content, file, hits) {
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
    // 含中文的引号字符串
    const re = /(['"])((?:\\.|(?!\1).)*?[一-龥](?:\\.|(?!\1).)*?)\1/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      const before = line.slice(Math.max(0, m.index - 3), m.index);
      // 已被 t( 包裹 / data-i18n 属性 / console 调试 → 跳过
      if (/t\($/.test(before)) continue;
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

  // 2) 用到但缺失
  const used = new Set();
  for (const f of files) usedKeys(fs.readFileSync(f, 'utf8'), used);
  const missing = [...used].filter(k => !Object.prototype.hasOwnProperty.call(dict, k)).sort();

  // 3) 未包裹中文（提示）
  const unwrapped = [];
  for (const f of files) scanUnwrapped(fs.readFileSync(f, 'utf8'), f, unwrapped);

  console.log('===== i18n 守卫报告（告警不阻断）=====');
  console.log(`字典 key 总数: ${Object.keys(dict).length}`);
  console.log(`待译（值为空）: ${emptyVals.length}`);
  emptyVals.slice(0, 40).forEach(k => console.log('   [待译] ' + k));
  if (emptyVals.length > 40) console.log(`   … 其余 ${emptyVals.length - 40} 条`);
  console.log(`t() 用到但字典缺失: ${missing.length}  ${missing.length ? '(运行 npm run i18n:extract 收集)' : ''}`);
  missing.slice(0, 40).forEach(k => console.log('   [缺失] ' + k));
  console.log(`未被 t() 包裹的中文字面量（提示，含误报）: ${unwrapped.length}`);
  unwrapped.slice(0, 30).forEach(h => console.log('   [未包裹] ' + h));
  if (unwrapped.length > 30) console.log(`   … 其余 ${unwrapped.length - 30} 处`);
  console.log('=====================================');
  process.exit(0); // 阶段一不阻断
}

main();
