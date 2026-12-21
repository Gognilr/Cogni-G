'use strict';
/**
 * V6.1 Q4 · 文档相对链接检查。
 *
 * 只做一件事，做实：**Markdown 里指向仓库内文件的相对链接必须真的存在**。
 * 断链的代价不是"看着不专业"，而是操作员照着手册点过去发现没有那份文档，
 * 从此不再信任手册——比没有手册更糟。
 *
 * 覆盖范围（有意收窄，避免噪声）：
 *  · 检查 `CLAUDE.md`、`AGENTS.md` 与 `docs/**` 下的 `.md`；
 *  · 只校验**相对路径**链接。外链（http/https/mailto）不联网校验；纯锚点（`#x`）不校验；
 *  · 带锚点的相对链接只校验文件部分（`a.md#节` → 校验 `a.md`）；
 *  · `path.ts:123` 这类**带行号**的源码引用只校验文件部分（行号是给人看的定位）；
 *  · 解析先按相对路径，失败再按**仓库根**兜底——历史文档大量写成 `src/...`，
 *    意图明确无歧义，为此判红只会制造噪声、掩盖真正的断链；
 *  · 图片 `![](...)` 与普通链接同等对待——图挂了同样是断链。
 *
 * **分级门禁**（关键设计）：
 *  · **活跃范围**（当前战线与常读文档）断链数必须为 **0**，任何新增立即红；
 *  · **历史范围**（已收口版本目录）只报告不 gate——那些文档记录的是当时的事实，
 *    里面指向早已退役文件的链接是**历史正确**的，改写它们等于篡改记录。
 *
 * 退出码：活跃范围有断链 → 1（并逐条打印 文件:行 → 目标）；否则 0。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ROOTS = ['README.md', 'CLAUDE.md', 'AGENTS.md', 'docs'];

/**
 * 历史范围：已收口版本的记录性文档，只报告不 gate。
 * 新增战线目录**不要**加进来——活跃文档断链必须当场修。
 */
const LEGACY_PREFIXES = [
  'docs/V2.0/', 'docs/V3.0/', 'docs/V4.0/', 'docs/V5.0/', 'docs/V5.1/', 'docs/V5.2/',
  'docs/V5.3/', 'docs/V5.4/', 'docs/V5.5/', 'docs/V5.6/', 'docs/V5.7/', 'docs/V5.8/',
  'docs/V5.9/', 'docs/V6.0/', 'docs/V6.1/', 'docs/V6.2/', 'docs/V6.3/', 'docs/V6.4/',
  'docs/V6.5/', 'docs/V6.6/', 'docs/V6.7/', 'docs/V6.8/', 'docs/V6.9/', 'docs/deprecated/',
];

function isLegacy(relPath) {
  const posix = relPath.split(path.sep).join('/');
  return LEGACY_PREFIXES.some(prefix => posix.startsWith(prefix));
}

/** 行内链接与图片：`[文本](目标)` / `![文本](目标)`。目标里可带 "标题"，先剥掉。 */
const LINK_RE = /!?\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

function collectMarkdown(entry, out) {
  const abs = path.join(ROOT, entry);
  if (!fs.existsSync(abs)) return out;
  const stat = fs.statSync(abs);
  if (stat.isFile()) {
    if (abs.toLowerCase().endsWith('.md')) out.push(abs);
    return out;
  }
  for (const child of fs.readdirSync(abs, { withFileTypes: true })) {
    collectMarkdown(path.join(entry, child.name), out);
  }
  return out;
}

/** 判断是否为需要落盘校验的仓库内相对链接。 */
function isRepoRelative(target) {
  if (!target) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) return false;   // http:, https:, mailto:, data: …
  if (target.startsWith('#')) return false;                      // 纯锚点
  if (target.startsWith('//')) return false;                     // 协议相对
  return true;
}

function main() {
  const files = [];
  for (const entry of ROOTS) collectMarkdown(entry, files);

  const broken = [];
  let checked = 0;
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      LINK_RE.lastIndex = 0;
      let m;
      while ((m = LINK_RE.exec(lines[i])) !== null) {
        const raw = m[1];
        if (!isRepoRelative(raw)) continue;
        // 剥掉锚点与查询串，再解码 %xx（中文文件名在部分编辑器里会被转义）。
        // 依次剥掉锚点、查询串与 `:行号[:列号]` 定位后缀。
        const filePart = raw.split('#')[0].split('?')[0].replace(/:\d+(?::\d+)?$/, '');
        if (!filePart) continue;
        let decoded = filePart;
        try { decoded = decodeURIComponent(filePart); } catch { /* 保留原样 */ }
        checked++;
        const candidates = decoded.startsWith('/')
          ? [path.join(ROOT, decoded.slice(1))]
          : [path.resolve(path.dirname(file), decoded), path.join(ROOT, decoded)];
        if (!candidates.some(candidate => fs.existsSync(candidate))) {
          const rel = path.relative(ROOT, file);
          broken.push({ file: rel, line: i + 1, target: raw, legacy: isLegacy(rel) });
        }
      }
    }
  }

  const active = broken.filter(b => !b.legacy);
  const legacy = broken.filter(b => b.legacy);
  console.log(`[doc-link-check] 扫描 ${files.length} 份 Markdown，校验 ${checked} 条仓库内相对链接。`);
  if (legacy.length > 0) {
    console.log(`[doc-link-check] 历史范围断链 ${legacy.length} 条（记录性文档，只报告不 gate）。`);
  }
  if (active.length > 0) {
    console.error(`[doc-link-check] 失败：活跃范围 ${active.length} 条断链。`);
    for (const b of active) console.error(`  ${b.file}:${b.line} → ${b.target}`);
    process.exit(1);
  }
  console.log('[doc-link-check] 通过：活跃范围零断链。');
  process.exit(0);
}

main();
