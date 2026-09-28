'use strict';
/**
 * V6.8 Z1 · 渲染层样式覆盖门（TC68-CLASS-COVERAGE）
 *
 * 负责人装机时指出「有的页面还处于初始样式：布局、字体都不合理」（工厂日历弹层）。普查根因是两类：
 *   ① 渲染层写了样式表里根本不存在的类：form-control（23 处，工厂日历 / 加节点 / 连线弹层 / 二次验证框）、
 *      gw-btn-primary（50 处，数据接入页主按钮显示成次要按钮）、gw-btn-sm / xs、btn-secondary、
 *      text-left（50+ 处表头本应左对齐却居中）、loading / spinner（60+ 处加载占位只剩空白）、
 *      form-grid、alert-*、table-scroll、gw-badge、empty-state-title / desc …
 *   ② 输入控件压根没写类名，直接是浏览器默认外观（配置变更集页 27 处）。
 * 已按组件规范修正（改用 form-input / form-select / gw-btn primary 等，或补齐缺失样式）。本门守住：
 *   · 新写的未定义类一律拦下；存量钩子 / 动态前缀 / 自带完整内联样式的一次性类冻结在 BASELINE，
 *     基线项一旦有了样式或不再使用即判过期、要求移出（只减不增）；
 *   · 未写类名的 input / select / textarea / button 必须为零（注释里的字样不算）。
 * 自检：向内存文件集注入一段违规写法，必须被报出——门不能只在干净仓库上恒绿。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const RENDERER = path.resolve(__dirname, '..', 'src', 'renderer');

/** 冻结存量：JS 钩子、按前缀拼接的类（普查取不到全名）、带完整内联样式的一次性类。 */
const BASELINE = new Set(('attn-sev- audit-seg-bar auth-mini-btn btn- ccs-l3 ccs-status- ccs-structured-editor ccs-structured-title '
  + 'cls- col- dash-family-row dash-num-roll decision-authorized-selector device-pane dg-pair-cb dmc-group-head ed-rail- '
  + 'ed-rail-muted edge-child edge-count edge-p-value edge-parent editor-section-card ema-q-row error-state ev-kv-row ewz- '
  + 'expr-operand flow- graph-import-area-toggle gw-three-tier-disclosure ldKbChk log-action-code log-created-at log-operator '
  + 'log-target-id log-target-type mbc-fill mbc-spin mbc-sub ml-adv-inline panel-box production-status- rec-card-body '
  + 'rec-card-header rec-operation-target rec-priority-badge rejection-category-body rejection-evidence-panel '
  + 'rejection-tag-field-select report-toolbar sb-dot-- sm wc-max wc-min').split(/\s+/).filter(Boolean));

/** 这几个历史写法已按规范替换，永不允许回潮。 */
const BANNED = ['form-control', 'gw-btn-primary', 'gw-btn-secondary', 'btn-secondary', 'gw-textarea', 'btn-ghost', 'btn-mini'];

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    if (e.isDirectory()) return ['vendor', 'node_modules'].includes(e.name) ? [] : walk(path.join(dir, e.name));
    return [path.join(dir, e.name)];
  });
}

/** 去掉 JS 注释行与块注释（只为扫描用，粗粒度即可：误删字符串里的 // 只会少报，不会多报）。 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map(l => (/^\s*(\/\/|\*)/.test(l) ? '' : l)).join('\n');
}

function analyse(fileMap) {
  const entries = Object.entries(fileMap);
  const codeText = entries.filter(([f]) => /\.(html|js)$/.test(f)).map(([, s]) => s).join('\n');
  const inlineCss = [...codeText.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1])
    .concat([...codeText.matchAll(/['"`]([^'"`\n]*\{[^'"`\n]*:[^'"`\n]*\}[^'"`\n]*)['"`]/g)].map(m => m[1]))
    .concat([...codeText.matchAll(/`([^`]*\{[^`]*:[^`]*\}[^`]*)`/g)].map(m => m[1]));
  const css = entries.filter(([f]) => f.endsWith('.css')).map(([, s]) => s).join('\n') + '\n' + inlineCss.join('\n');
  const defined = new Set([...css.matchAll(/\.([A-Za-z_][\w-]*)/g)].map(m => m[1]));
  const used = new Map();
  const bare = [];
  const banned = [];
  const nativeSelect = [];
  const arrowKilled = [];
  for (const [f, raw] of entries.filter(([file]) => /\.(js|html)$/.test(file))) {
    const src = stripComments(raw);
    for (const m of src.matchAll(/class(?:Name)?\s*=\s*\\?["']([^"'\\]+)\\?["']/g)) {
      for (const c of m[1].split(/\s+/)) {
        if (!/^[A-Za-z_][\w-]*$/.test(c)) continue;
        if (!used.has(c)) used.set(c, f);
        if (BANNED.includes(c)) banned.push(`${f}: ${c}`);
      }
    }
    // 下拉框：非多选必须取规范下拉样式（否则是浏览器原生箭头 / 底色，与全站不一致）；
    // 规范下拉的内联样式不得写 background 简写——它会把自绘箭头背景图一起清掉
    for (const m of src.matchAll(/<select\b[^>]*>/g)) {
      const tag = m[0];
      const at = `${f}:${src.slice(0, m.index).split('\n').length}`;
      if (/\bmultiple\b/.test(tag)) continue;
      const styled = /(form-select|gw-select|setting-select|pg-inspector-input)/.test(tag);
      if (!styled && !/appearance\s*:\s*none/.test(tag)) nativeSelect.push(at);
      if (styled && /[";\s']background\s*:/.test(tag)) arrowKilled.push(at);
    }
    src.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/<(input|select|textarea|button)\b([^>]*)>/g)) {
        const attrs = m[2];
        if (/\bclass(Name)?\s*=/.test(attrs)) continue;
        if (/type=\\?["']?(hidden|checkbox|radio|file|range|color)/.test(attrs)) continue;
        const style = (attrs.match(/style=\\?["']([^"'\\]*)/) || [])[1] || '';
        if (/border/.test(style) && /(background|padding)/.test(style)) continue;
        bare.push(`${f}:${i + 1} <${m[1]}${attrs.slice(0, 80)}>`);
      }
    });
  }
  const undefinedNew = [...used.keys()].filter(c => !defined.has(c) && !BASELINE.has(c)).map(c => `${c}（${used.get(c)}）`);
  const staleBaseline = [...BASELINE].filter(c => !used.has(c) || defined.has(c));
  return { undefinedNew, staleBaseline, bare, banned, nativeSelect, arrowKilled };
}

const fileMap = {};
for (const f of walk(RENDERER).filter(file => /\.(js|html|css)$/.test(file))) {
  fileMap[path.relative(RENDERER, f).replace(/\\/g, '/')] = fs.readFileSync(f, 'utf8');
}

let passed = 0;
const real = analyse(fileMap);
assert.deepStrictEqual(real.banned, [], `已废弃的类名回潮（请改用组件规范写法）：\n  ${real.banned.join('\n  ')}`); passed++;
assert.deepStrictEqual(real.undefinedNew, [], `渲染层用了样式表里不存在的类（页面会是浏览器初始样式）：\n  ${real.undefinedNew.join('\n  ')}`); passed++;
assert.deepStrictEqual(real.bare, [], `未写类名的表单控件 / 按钮（浏览器默认外观）：\n  ${real.bare.join('\n  ')}`); passed++;
assert.deepStrictEqual(real.staleBaseline, [], `BASELINE 里这些类已有样式或已不再使用，请移出基线：${real.staleBaseline.join(', ')}`); passed++;
assert.deepStrictEqual(real.nativeSelect, [], `下拉框仍是浏览器原生外观（请加 form-select / gw-select）：\n  ${real.nativeSelect.join('\n  ')}`); passed++;
assert.deepStrictEqual(real.arrowKilled, [], `规范下拉的内联样式写了 background 简写、会清掉箭头（改用 background-color）：\n  ${real.arrowKilled.join('\n  ')}`); passed++;

// 自检：注入违规写法，必须被报出
{
  const probe = { ...fileMap, 'pages/__probe__.js': "var h = '<button class=\"gw-btn gw-btn-primary\">x</button><input id=\"p\"><div class=\"zz-undefined-layout\"></div>'"
    + " + '<select id=\"n1\" style=\"border:1px solid #ccc;background:#fff;padding:4px\"></select>'"
    + " + '<select class=\"form-select\" style=\"background:#fff\"></select>';" };
  const r = analyse(probe);
  assert(r.nativeSelect.some(x => x.includes('__probe__')), '自检：原生下拉没被报出');
  assert(r.arrowKilled.some(x => x.includes('__probe__')), '自检：清掉箭头的 background 简写没被报出');
  assert(r.banned.some(x => x.includes('gw-btn-primary')), '自检：废弃类名没被报出');
  assert(r.undefinedNew.some(x => x.startsWith('zz-undefined-layout')), '自检：未定义类没被报出');
  assert(r.bare.some(x => x.includes('__probe__')), '自检：裸 input 没被报出');
  passed++;
}

console.log(`v68-z1-renderer-class-coverage: ${passed}/7 passed`);
