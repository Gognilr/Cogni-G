'use strict';
/**
 * V6.1 Q2 · 键盘可达性普查（源码级，机器可核）。
 *
 * 渲染层的交互全部走 `gwAction(...)` 事件委托（P1-4 CSP 战线的产物）。委托本身没问题，
 * 但**宿主标签决定了键盘能不能够到**：
 *   · `<button>` / `<a href>` / `<input>` / `<select>` / `<textarea>` —— 原生可聚焦，Tab 能到、Enter/Space 能触发；
 *   · `<div>` / `<span>` / `<td>` / `<tr>` / `<th>` —— **默认不可聚焦**。挂了 `gwAction` 只有鼠标点得到，
 *     纯键盘用户完全无法操作，屏幕阅读器也读不出这是个控件。
 *
 * 判据：非原生可聚焦标签上带 `gwAction`，且同一标签上没有 `tabindex`，即为违规。
 *
 * 纪律：本普查带**锁定基数**。基数只许降不许升——新增一个不可达控件就会红。
 * 这样既不会因为存量欠账把整条门禁堵死，也不会让欠账继续增长。
 * 修完一批就把基数调低；调高需要在 list.md 写明理由。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');

/** 原生可聚焦（Tab 可达且 Enter/Space 可触发）的宿主标签。 */
const FOCUSABLE_TAGS = new Set(['button', 'a', 'input', 'select', 'textarea']);

/**
 * 锁定基数：当前存量不可达控件数。
 * **只许降不许升**——升了说明又写了一个纯鼠标控件。
 */
const DEFAULT_BASELINE = 81;
const LOCKED_BASELINE = process.env.GZT_KEYBOARD_BASELINE
  ? Number(process.env.GZT_KEYBOARD_BASELINE)
  : DEFAULT_BASELINE;

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (entry.isFile() && p.endsWith('.js')) out.push(p);
  }
  return out;
}

/**
 * 找出一行里 `gwAction(` 所属的宿主标签。
 * 从 gwAction 位置向前找最近的未闭合 `<tag`，这与浏览器解析同一份字符串时的归属一致。
 */
function hostTagFor(text, actionIndex) {
  const before = text.slice(0, actionIndex);
  const lt = before.lastIndexOf('<');
  if (lt < 0) return null;
  const gt = before.indexOf('>', lt);
  if (gt >= 0 && gt < actionIndex) return null; // 标签已闭合，gwAction 不在标签属性区
  const m = /^<\s*([a-zA-Z][a-zA-Z0-9]*)/.exec(before.slice(lt));
  return m ? m[1].toLowerCase() : null;
}

function main() {
  const files = walk(RENDERER, []);
  const violations = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    let idx = text.indexOf('gwAction(');
    while (idx >= 0) {
      const tag = hostTagFor(text, idx);
      if (tag && !FOCUSABLE_TAGS.has(tag)) {
        // 同一标签属性区里已显式声明 tabindex → 已补救，不算违规。
        const lt = text.lastIndexOf('<', idx);
        const gt = text.indexOf('>', idx);
        const attrs = text.slice(lt, gt > 0 ? gt : idx + 200);
        if (!/tabindex/i.test(attrs)) {
          const line = text.slice(0, idx).split('\n').length;
          violations.push({ file: path.relative(ROOT, file), line, tag });
        }
      }
      idx = text.indexOf('gwAction(', idx + 1);
    }
  }

  const byTag = {};
  const byFile = {};
  for (const v of violations) {
    byTag[v.tag] = (byTag[v.tag] || 0) + 1;
    byFile[v.file] = (byFile[v.file] || 0) + 1;
  }
  console.log(`[keyboard-reachability] 不可达交互控件：${violations.length} 个`);
  console.log(`  按标签：${Object.entries(byTag).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t}=${n}`).join(' ') || '无'}`);
  const top = Object.entries(byFile).sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (top.length) {
    console.log('  集中文件（前 10）：');
    for (const [f, n] of top) console.log(`    ${n.toString().padStart(4)} ${f}`);
  }

  if (LOCKED_BASELINE === null) {
    console.log('[keyboard-reachability] 未设锁定基数（GZT_KEYBOARD_BASELINE），仅报告不 gate。');
    process.exit(0);
  }
  if (violations.length > LOCKED_BASELINE) {
    console.error(`[keyboard-reachability] 失败：不可达控件 ${violations.length} 个，超过锁定基数 ${LOCKED_BASELINE}。`);
    console.error('  新增交互控件必须挂在 <button>/<a>/<input> 等原生可聚焦标签上，或显式补 tabindex。');
    process.exit(1);
  }
  if (violations.length < LOCKED_BASELINE) {
    console.log(`[keyboard-reachability] 存量已降至 ${violations.length}（基数 ${LOCKED_BASELINE}）——请把基数调低以锁住成果。`);
  }
  console.log('[keyboard-reachability] 通过。');
  process.exit(0);
}

main();
