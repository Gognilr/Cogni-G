/**
 * i18n 批量回填工具（把"逐条手填"变成"一次翻译 → 一键回填"）。
 *
 * 用法：
 *   1) 导出待译骨架（只读，列出 en.js 中所有空值 key）：
 *        node scripts/i18n-fill.js --dump [out.json]      （默认 i18n-todo.json）
 *      产物形如 { "中文原文": "" }，把每个空串填上英文即可。
 *   2) 批量回填（把译文写回 en.js，仅填**空值** key，绝不覆盖已有译文）：
 *        node scripts/i18n-fill.js <translations.json>
 *      translations.json = { "中文原文": "English", ... }
 *
 * 安全保证：
 *   - 只替换 en.js 中**值为空**（"" 或 ''）的那一行的值，保留注释/分区结构不动。
 *   - 已有非空译文一律跳过（SKIPPED），不会被覆盖。
 *   - 报告 FILLED / SKIPPED(已有译文) / MISSED(map 里有但 en.js 无此空 key)。
 *
 * 典型批量流水线：
 *   npm run i18n:extract                       # 采集新 t() key 为空值
 *   node scripts/i18n-fill.js --dump           # 导出 i18n-todo.json
 *   <把 i18n-todo.json 的空串一次性翻译满 → i18n-done.json>
 *   node scripts/i18n-fill.js i18n-done.json   # 一键回填
 *   node scripts/_i18n-scan-shadow.js && npm run i18n:check && npm run test:ui
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const EN_PATH = path.join(__dirname, '..', 'src', 'renderer', 'locales', 'en.js');

function loadDict() {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(EN_PATH, 'utf8'), sandbox);
  return sandbox.window.__I18N_EN || {};
}

function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('用法：node scripts/i18n-fill.js --dump [out.json]  |  node scripts/i18n-fill.js <translations.json>');
    process.exit(1);
  }

  const dict = loadDict();
  const emptyKeys = Object.keys(dict).filter(k => !dict[k]);

  // ── 模式 1：导出待译骨架 ──
  if (arg === '--dump') {
    const out = process.argv[3] || path.join(__dirname, '..', 'i18n-todo.json');
    const skeleton = {};
    emptyKeys.forEach(k => { skeleton[k] = ''; });
    fs.writeFileSync(out, JSON.stringify(skeleton, null, 2), 'utf8');
    console.log(`[i18n:fill] 已导出 ${emptyKeys.length} 条待译 key → ${out}`);
    console.log('  把每个空串填上英文后，运行：node scripts/i18n-fill.js ' + path.basename(out));
    return;
  }

  // ── 模式 2：批量回填 ──
  const mapPath = path.isAbsolute(arg) ? arg : path.join(process.cwd(), arg);
  if (!fs.existsSync(mapPath)) { console.error(`找不到译文文件：${mapPath}`); process.exit(1); }
  let map;
  try { map = JSON.parse(fs.readFileSync(mapPath, 'utf8')); }
  catch (e) { console.error(`译文文件不是合法 JSON：${e.message}`); process.exit(1); }

  const emptySet = new Set(emptyKeys);
  let raw = fs.readFileSync(EN_PATH, 'utf8');
  const lines = raw.split('\n');
  let filled = 0; const missed = []; const skipped = [];

  // 逐行匹配 `  "key": "",`（或单引号变体），仅当值为空且 map 中有该 key 的非空译文时替换值。
  const lineRe = /^(\s*)(['"])((?:\\.|[^\\])*?)\2(\s*:\s*)(['"])\5(\s*,?\s*)$/;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(lineRe);
    if (!m) continue;
    // 还原 key（双引号走 JSON.parse；单引号转双引号再 parse）
    let key;
    try { key = JSON.parse(m[2] === '"' ? `"${m[3]}"` : `"${m[3].replace(/\\'/g, "'").replace(/"/g, '\\"')}"`); }
    catch { continue; }
    if (!emptySet.has(key)) continue;                 // 该行值非空（已有译文）→ 不动
    if (!(key in map)) continue;                       // map 里没给这条 → 留空
    const en = map[key];
    if (typeof en !== 'string' || en.trim() === '') { skipped.push(key); continue; } // 译文仍为空 → 跳过
    lines[i] = `${m[1]}${JSON.stringify(key)}${m[4]}${JSON.stringify(en)}${m[6]}`;
    filled++;
  }

  // map 中给了译文、但 en.js 找不到对应空 key 的（拼写不一致/已填过）
  for (const k of Object.keys(map)) {
    if (map[k] && typeof map[k] === 'string' && map[k].trim() && !emptySet.has(k)) missed.push(k);
  }

  fs.writeFileSync(EN_PATH, lines.join('\n'), 'utf8');
  console.log(`[i18n:fill] FILLED=${filled}  SKIPPED(译文为空)=${skipped.length}  MISSED(无对应空key)=${missed.length}`);
  if (missed.length) { console.log('  MISSED（map 有译文但 en.js 无此空 key，请核对中文是否完全一致）：'); missed.slice(0, 20).forEach(k => console.log('   · ' + k)); }
  const remain = loadDict(); const remainEmpty = Object.keys(remain).filter(k => !remain[k]).length;
  console.log(`  回填后剩余空值：${remainEmpty} 条`);
}

main();
