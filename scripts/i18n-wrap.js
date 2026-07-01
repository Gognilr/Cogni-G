/**
 * i18n 半自动 t() 包裹辅助（延迟策略补译链的最前一步）。
 *
 * 背景：延迟策略下新功能写的是中文明文（未包 t()），i18n:extract 扫不到。
 * 本工具扫描渲染层 .js 文件里**未被 t() 包裹的中文字符串字面量**，分类为
 * WRAP（建议包裹）/ SKIP（对象键/注释/console/已包裹等，不应包），并对每处标注
 * **t 遮蔽作用域风险**（`var t=` / `function(...t...)` / `forEach(function(t)` —— 这些
 * 作用域内必须用 window.t() 否则运行时崩溃，tsc 抓不到）。
 *
 * ⚠ 不是黑盒重写器：自动判定是启发式、可能误判。**报告模式是主用法**——人过一眼，
 * 再决定 --apply 或手动包。--apply 后**必须** tsc + npm run test:ui 双语兜底。
 *
 * 用法：
 *   node scripts/i18n-wrap.js src/renderer/pages/page-xxx.js            # 报告（默认，只读）
 *   node scripts/i18n-wrap.js src/renderer/pages/page-xxx.js --apply    # 包裹 WRAP 项（先备份 .bak）
 *
 * 仅处理单引号/双引号字面量；模板串（`...`，含插值）只报告不自动包（手动处理更稳）。
 */
const fs = require('fs');
const path = require('path');

const HAN = /[一-鿿]/;

/** 检测从某偏移向前看，是否已被 t( / window.t( 紧邻包裹。 */
function precededByT(line, quoteIdx) {
  const before = line.slice(0, quoteIdx).replace(/\s+$/, '');
  return /(?:^|[^\w.])t\($/.test(before) || /\bwindow\.t\($/.test(before);
}

/** 启发式遮蔽作用域检测：当前行往前 60 行内是否出现 t 形参/局部变量遮蔽。 */
function shadowRiskAbove(lines, idx) {
  const from = Math.max(0, idx - 60);
  for (let i = idx; i >= from; i--) {
    const L = lines[i];
    if (/\bfunction\s*\([^)]*\bt\b[^)]*\)/.test(L)) return true;     // function(...t...)
    if (/\([^)]*\bt\b[^)]*\)\s*=>/.test(L)) return true;             // (...t...) =>
    if (/\b(?:var|let|const)\s+t\s*=/.test(L)) return true;          // var/let/const t =
  }
  return false;
}

function classify(line, quoteIdx, literalEndIdx) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('//') || trimmed.startsWith('*')) return { kind: 'SKIP', reason: '注释' };
  if (/\bconsole\.\w+\s*\(/.test(line.slice(0, quoteIdx))) return { kind: 'SKIP', reason: 'console 日志' };
  if (precededByT(line, quoteIdx)) return { kind: 'SKIP', reason: '已包 t()' };
  // 对象键位置：字面量后紧跟 :
  const after = line.slice(literalEndIdx).replace(/^\s+/, '');
  if (after.startsWith(':')) return { kind: 'SKIP', reason: '对象键（疑似 label-map，定义处不包，消费处 t(map[x]) 包）' };
  // data-i18n 属性（静态 i18n，另走 applyStaticI18n）
  if (/data-i18n(?:-\w+)?\s*=/.test(line.slice(0, quoteIdx))) return { kind: 'SKIP', reason: 'data-i18n 静态属性' };
  // 含 HTML 标记的整串：本代码库的范式是把**文本片段**单独包 t()（'...' + t('文案') + '...'），
  // 绝不把整段 HTML 当 key。auto-wrap 整串会破坏结构 → 归 REVIEW，人工拆片段。
  const litText = line.slice(quoteIdx, literalEndIdx);
  if (/<\/?[a-zA-Z][^>]*>/.test(litText) || (/[<>]/.test(litText) && HAN.test(litText) && /[a-zA-Z]=["']/.test(litText))) {
    return { kind: 'REVIEW', reason: '含 HTML 标记（需在内部对中文文本片段单独包 t()，--apply 不动）' };
  }
  // ⚠ 比较/逻辑上下文：包 t() 会改变运行时值 → 静默逻辑 bug（tsc/冒烟未必抓得到）。
  //   如 x === '已归档' / case '草稿': / .indexOf('中文') / map['中文']。一律 REVIEW，绝不自动包。
  const beforeRaw = line.slice(0, quoteIdx);
  const afterRaw = line.slice(literalEndIdx);
  if (/(===|!==|==|!=)\s*$/.test(beforeRaw) || /^\s*(===|!==|==|!=)/.test(afterRaw)) {
    return { kind: 'REVIEW', reason: '比较上下文（=== 等），包 t() 会破坏逻辑，--apply 不动' };
  }
  if (/\bcase\s*$/.test(beforeRaw)) return { kind: 'REVIEW', reason: 'switch case，包 t() 会破坏匹配，--apply 不动' };
  if (/\.(indexOf|includes|startsWith|endsWith|split|lastIndexOf|search)\s*\(\s*$/.test(beforeRaw)) {
    return { kind: 'REVIEW', reason: '字符串查找/分割参数，包 t() 会破坏匹配，--apply 不动' };
  }
  if (/\[\s*$/.test(beforeRaw) && /^\s*\]/.test(afterRaw)) return { kind: 'REVIEW', reason: '疑似对象/数组下标键，--apply 不动' };
  // 值位置（前面紧跟 :）——对象字面量值 / 三元分支，常是 label-map 值（消费处才包）。
  // 这是 auto-wrap 最危险的误判源（label-map 值若在定义处包 → 与 t(map[x]) 双重包裹）。
  // 故归 REVIEW：报告列出但 --apply 不动，由人工判断是否展示文案。
  const beforeTrim = line.slice(0, quoteIdx).replace(/\s+$/, '');
  if (beforeTrim.endsWith(':')) return { kind: 'REVIEW', reason: '值在 : 后（疑似 label-map 值/三元分支，--apply 不动，请人工确认是否展示文案）' };
  return { kind: 'WRAP', reason: '' };
}

function scan(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const lines = raw.split('\n');
  const findings = [];
  // 简单字面量匹配：'...' 或 "..."（不跨行，不处理模板串）
  const litRe = /(['"])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.indexOf('`') >= 0 && HAN.test(line)) {
      // 含反引号的行可能是模板串：只提示人工，不自动处理
      // （仍继续扫该行的普通引号字面量）
    }
    let m;
    litRe.lastIndex = 0;
    while ((m = litRe.exec(line)) !== null) {
      const content = m[2];
      if (!HAN.test(content)) continue;
      const quoteIdx = m.index;
      const endIdx = m.index + m[0].length;
      const cls = classify(line, quoteIdx, endIdx);
      findings.push({
        line: i + 1, quoteIdx, endIdx, content, kind: cls.kind, reason: cls.reason,
        shadow: cls.kind === 'WRAP' ? shadowRiskAbove(lines, i) : false,
        raw: m[0],
      });
    }
  }
  return { lines, findings };
}

function report(file, findings) {
  const wrap = findings.filter(f => f.kind === 'WRAP');
  const review = findings.filter(f => f.kind === 'REVIEW');
  const skip = findings.filter(f => f.kind === 'SKIP');
  const shadow = wrap.filter(f => f.shadow);
  console.log(`\n[i18n:wrap] ${file}`);
  console.log(`  WRAP 自动包裹：${wrap.length}  |  REVIEW 需人工判断：${review.length}  |  SKIP：${skip.length}  |  WRAP 中遮蔽风险(window.t())：${shadow.length}`);
  wrap.slice(0, 200).forEach(f => console.log(`  WRAP  L${f.line}${f.shadow ? ' ⚠遮蔽' : ''}: ${f.raw}`));
  if (wrap.length > 200) console.log(`  … WRAP 其余 ${wrap.length - 200} 条`);
  review.slice(0, 100).forEach(f => console.log(`  REVIEW L${f.line}: ${f.raw}  （${f.reason}）`));
  if (review.length > 100) console.log(`  … REVIEW 其余 ${review.length - 100} 条`);
  if (shadow.length) console.log(`  ⚠ ${shadow.length} 处在 t 遮蔽作用域内，--apply 会用 window.t() 包裹（务必 test:ui 验证）`);
}

function apply(file, lines, findings) {
  // 从后往前替换，避免列偏移
  const wrap = findings.filter(f => f.kind === 'WRAP').sort((a, b) => b.line - a.line || b.quoteIdx - a.quoteIdx);
  let count = 0;
  for (const f of wrap) {
    const L = lines[f.line - 1];
    const fn = f.shadow ? 'window.t(' : 't(';
    lines[f.line - 1] = L.slice(0, f.quoteIdx) + fn + f.raw + ')' + L.slice(f.endIdx);
    count++;
  }
  fs.copyFileSync(file, file + '.bak');
  fs.writeFileSync(file, lines.join('\n'), 'utf8');
  console.log(`\n[i18n:wrap] 已包裹 ${count} 处（备份 → ${path.basename(file)}.bak）`);
  console.log('  ⚠ 必做后验：npx tsc --noEmit（若 .ts）/ node --check 本文件 + npm run i18n:extract + npm run test:ui 双语冒烟');
}

function main() {
  const file = process.argv[2];
  const doApply = process.argv.includes('--apply');
  if (!file || !fs.existsSync(file)) { console.error('用法：node scripts/i18n-wrap.js <file.js> [--apply]'); process.exit(1); }
  const { lines, findings } = scan(file);
  report(file, findings);
  if (doApply) apply(file, lines, findings);
  else console.log('  （报告模式。确认无误后加 --apply 包裹；或据此手动包）');
}

main();
