'use strict';
/**
 * V5.2 P3 · Renderer DOM/FPS 冒烟
 *
 * 运行：npm run perf:dom
 *
 * 对大页面统计：
 *   - 主内容区 DOM 节点数
 *   - 全文档 DOM 节点数
 *   - 内联事件属性元素数（onclick/onchange/onmouseover 等）
 *   - 长列表行数（单容器行/项 > LONG_LIST_THRESHOLD）
 *   - 导航切页渲染耗时（performance.now() 夹算）
 *
 * 输出：控制台报告 + docs/V5.2/metrics/perf-dom-<date>.md/.json
 * 不修改业务逻辑，不加入 verify 阻断门。
 */

const { _electron } = require('playwright');
const os   = require('os');
const path = require('path');
const fs   = require('fs');

const ROOT      = path.join(__dirname, '..');
const REPORT_DIR = path.join(ROOT, 'docs/V5.2/metrics');
const DATE      = new Date().toISOString().slice(0, 10);
const MD_FILE   = path.join(REPORT_DIR, `perf-dom-${DATE}.md`);
const JSON_FILE = path.join(REPORT_DIR, `perf-dom-${DATE}.json`);

const ADMIN = { displayName: 'perf管理员', username: 'perfadmin', password: 'Perf@12345' };

// 目标大页面 + 额外中型页面
const TARGET_PAGES = [
  { id: 'page-process-graph',   label: '工艺图谱' },
  { id: 'page-ml-monitor',      label: 'ML 监控' },
  { id: 'page-task-data-editor',label: '任务数据编辑' },
  { id: 'page-task-center',     label: '任务中心' },
  { id: 'page-audit-center',    label: '审计中心' },
  { id: 'page-economics-center',label: '经济中心' },
  { id: 'page-prompt-center',   label: '提示词中心' },
];

const LONG_LIST_THRESHOLD = 50; // 单容器子项 > 50 时标记为长列表
const INLINE_EVENT_ATTRS  = ['onclick','onchange','onmouseenter','onmouseleave','oninput','onsubmit','onfocus','onblur'];

const C = { reset: '\x1b[0m', bold: '\x1b[1m', green: '\x1b[32m', red: '\x1b[31m', yellow: '\x1b[33m', cyan: '\x1b[36m', gray: '\x1b[90m' };

/**
 * 在页面上下文中采集指定页面的 DOM 指标。
 * 通过 switchPage 切换后等待渲染 settle，再收集数据。
 */
async function collectPageMetrics(win, pageId, settleMs) {
  const t0 = await win.evaluate(() => performance.now());
  await win.evaluate((pid) => {
    if (typeof switchPage === 'function') switchPage(pid);
  }, pageId);
  await win.waitForTimeout(settleMs);
  const t1 = await win.evaluate(() => performance.now());

  return await win.evaluate(({ pid, threshold, inlineAttrs }) => {
    const activePage = document.querySelector('.page.active, #' + pid);
    const totalNodes = document.querySelectorAll('*').length;
    const contentNodes = activePage ? activePage.querySelectorAll('*').length : 0;

    // 内联事件元素计数（在 activePage 范围内）
    const root = activePage || document;
    let inlineEventCount = 0;
    const allEls = root.querySelectorAll('*');
    allEls.forEach(function(el) {
      for (var i = 0; i < inlineAttrs.length; i++) {
        if (el.hasAttribute(inlineAttrs[i])) { inlineEventCount++; break; }
      }
    });

    // 长列表检测：找子元素数 > threshold 的容器
    const longLists = [];
    allEls.forEach(function(el) {
      const directChildren = el.children.length;
      if (directChildren > threshold) {
        const tag = el.tagName.toLowerCase();
        const id  = el.id ? '#' + el.id : '';
        const cls = el.className && typeof el.className === 'string'
          ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
        longLists.push({ selector: tag + id + cls, childCount: directChildren });
      }
    });
    // 按子元素数降序，取 Top5
    longLists.sort(function(a, b) { return b.childCount - a.childCount; });

    return {
      pageId: pid,
      totalDocNodes:   totalNodes,
      contentNodes:    contentNodes,
      inlineEventCount: inlineEventCount,
      longLists:       longLists.slice(0, 5),
    };
  }, { pid: pageId, threshold: LONG_LIST_THRESHOLD, inlineAttrs: INLINE_EVENT_ATTRS });
}

async function main() {
  const t0All = Date.now();
  const userData = path.join(os.tmpdir(), 'gzt_domperf_' + Date.now());
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(REPORT_DIR, { recursive: true });

  console.log(`${C.bold}${C.cyan}╔════════════════════════════════════════╗`);
  console.log(`║  工智策 Renderer DOM/FPS 冒烟 (P3)    ║`);
  console.log(`╚════════════════════════════════════════╝${C.reset}`);
  console.log(`${C.gray}userData: ${userData}${C.reset}\n`);

  const app = await _electron.launch({
    executablePath: require('electron'),
    args: ['.'],
    cwd: ROOT,
    env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: userData },
  });

  const win = await app.firstWindow();

  win.on('pageerror', (err) => console.error(`${C.red}pageerror: ${String(err).slice(0, 200)}${C.reset}`));

  // ── 初始化管理员并登录 ──
  await win.waitForSelector('#authInitForm', { state: 'visible', timeout: 40000 });
  await win.fill('#initDisplayName', ADMIN.displayName);
  await win.fill('#initUsername', ADMIN.username);
  await win.fill('#initPassword', ADMIN.password);
  await win.fill('#initPasswordConfirm', ADMIN.password);
  await win.click('#authSubmitBtn');

  await win.waitForFunction(() => {
    const a = document.getElementById('authOverlay');
    const s = document.getElementById('startupOverlay');
    const hidden = (el) => !el || getComputedStyle(el).display === 'none' || el.style.display === 'none';
    return hidden(a) && hidden(s);
  }, { timeout: 40000 });
  await win.waitForTimeout(1000);
  console.log(`${C.green}✓${C.reset} 启动并登录成功\n`);

  // ── 逐页采集 ──
  const results = [];
  const SETTLE_MS = 1200;

  for (const pg of TARGET_PAGES) {
    process.stdout.write(`  采集 ${pg.label}（${pg.id}）... `);
    const t0 = Date.now();
    let metrics;
    try {
      metrics = await collectPageMetrics(win, pg.id, SETTLE_MS);
      metrics.label       = pg.label;
      metrics.renderMs    = Date.now() - t0 - SETTLE_MS; // 粗估：总耗时减掉固定等待
    } catch (e) {
      metrics = { pageId: pg.id, label: pg.label, error: String(e).slice(0, 120) };
    }
    results.push(metrics);

    if (metrics.error) {
      console.log(`${C.red}失败 ${metrics.error}${C.reset}`);
    } else {
      const risk = metrics.contentNodes > 3000 ? `${C.red}⚠ 高${C.reset}` :
                   metrics.contentNodes > 1500 ? `${C.yellow}⚠ 中${C.reset}` : `${C.green}低${C.reset}`;
      console.log(`文档节点=${C.bold}${metrics.totalDocNodes}${C.reset} 内容区=${C.bold}${metrics.contentNodes}${C.reset} 内联事件=${metrics.inlineEventCount} 长列表=${metrics.longLists.length} DOM风险=${risk}`);
    }
  }

  await app.close().catch(() => {});
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* 无害 */ }

  // ── 生成报告 ──
  const totalSecs = ((Date.now() - t0All) / 1000).toFixed(1);

  const mdLines = [
    `# V5.2 P3 · Renderer DOM/FPS 冒烟（${DATE}）`,
    '',
    `> 运行耗时 ${totalSecs}s。所有数字在 GZT_SMOKE=1（跳过 ML 服务）+ 隔离 userData（空库）下采集，实际生产库可能有更多 DOM（任务列表数据越多列越长）。`,
    `> 阈值参考：内容区节点 <1500 为低风险 / 1500–3000 为中风险 / >3000 为高风险；长列表（单容器子项 >${LONG_LIST_THRESHOLD}）需评估虚拟滚动收益。`,
    '',
    '## 页面级 DOM 热点排序',
    '',
    '| 页面 | 内容区节点数 | 全文档节点数 | 内联事件元素 | 长列表 Top | DOM 风险 |',
    '|------|----------:|----------:|----------:|---------|------|',
  ];

  results.sort((a, b) => (b.contentNodes || 0) - (a.contentNodes || 0));
  for (const r of results) {
    if (r.error) {
      mdLines.push(`| ${r.label} | —error— | — | — | — | — |`);
      continue;
    }
    const risk = r.contentNodes > 3000 ? '🔴 高' : r.contentNodes > 1500 ? '⚠ 中' : '✅ 低';
    const top = r.longLists.length > 0
      ? r.longLists.slice(0, 2).map(l => `\`${l.selector}\`(${l.childCount})`).join('、')
      : '—';
    mdLines.push(`| ${r.label} | **${r.contentNodes}** | ${r.totalDocNodes} | ${r.inlineEventCount} | ${top} | ${risk} |`);
  }

  mdLines.push('');
  mdLines.push('## 内联事件热点（Top5 by 内联事件元素数）');
  mdLines.push('');
  mdLines.push('| 页面 | 内联事件元素数 | 说明 |');
  mdLines.push('|------|----------:|------|');
  const byEvent = [...results].filter(r => !r.error).sort((a, b) => (b.inlineEventCount || 0) - (a.inlineEventCount || 0));
  for (const r of byEvent.slice(0, 5)) {
    const note = r.inlineEventCount > 200 ? '⚠ 高，R3 优先目标' : r.inlineEventCount > 100 ? '中，观测' : '低';
    mdLines.push(`| ${r.label} | **${r.inlineEventCount}** | ${note} |`);
  }

  mdLines.push('');
  mdLines.push('## 长列表热点（Top 详情）');
  mdLines.push('');
  const hasLong = results.filter(r => !r.error && r.longLists && r.longLists.length > 0);
  if (hasLong.length === 0) {
    mdLines.push('> 各页面均未检测到单容器子项 > ' + LONG_LIST_THRESHOLD + ' 的长列表（当前为空库，生产数据下重测）。');
  } else {
    for (const r of hasLong) {
      mdLines.push(`**${r.label}**（${r.pageId}）：`);
      r.longLists.forEach(l => mdLines.push(`  - \`${l.selector}\`：${l.childCount} 子项`));
      mdLines.push('');
    }
  }

  mdLines.push('');
  mdLines.push('## 结论与优化候选');
  mdLines.push('');
  const hot = results.filter(r => !r.error && r.contentNodes > 1500);
  if (hot.length > 0) {
    mdLines.push('**高/中风险页面（内容区节点 >1500）**：');
    hot.forEach(r => mdLines.push(`- ${r.label}（${r.pageId}）：contentNodes=${r.contentNodes}，inlineEvents=${r.inlineEventCount}`));
    mdLines.push('');
    mdLines.push('建议：');
    mdLines.push('1. 结合 R2/R3 Renderer 拆分，把大列表/详情面板延迟挂载或仅在展开时渲染；');
    mdLines.push('2. 长列表场景（生产数据充足后重测）评估虚拟滚动收益；');
    mdLines.push('3. 内联事件高的页面列为 R3 迁移优先队列。');
  } else {
    mdLines.push('> 当前空库下各页面 DOM 规模均在低风险区间。建议在注入 10 万级真实数据后重跑本脚本（`npm run perf:seed && npm run perf:dom`）。');
  }
  mdLines.push('');
  mdLines.push(`> 原始数字见同目录 \`perf-dom-${DATE}.json\`。`);

  fs.writeFileSync(MD_FILE, mdLines.join('\n'), 'utf8');
  fs.writeFileSync(JSON_FILE, JSON.stringify({ date: DATE, settleMs: SETTLE_MS, pages: results }, null, 2), 'utf8');

  // ── 控制台摘要 ──
  console.log(`\n${C.bold}${C.cyan}══ 报告已写入 ══${C.reset}`);
  console.log(`  ${MD_FILE}`);
  console.log(`  ${JSON_FILE}`);
  const hotPages = results.filter(r => !r.error && r.contentNodes > 1500);
  if (hotPages.length > 0) {
    console.log(`\n${C.yellow}${C.bold}⚠ DOM 高/中风险页面（内容区 >1500 节点）：${C.reset}`);
    hotPages.forEach(r => console.log(`  ${C.yellow}${r.label}: contentNodes=${r.contentNodes} inlineEvents=${r.inlineEventCount}${C.reset}`));
  } else {
    console.log(`\n${C.green}✓ 当前空库下各页 DOM 均低风险。${C.reset}`);
  }
}

main().catch((err) => {
  console.error(`${C.red}dom-perf 脚本自身异常:${C.reset}`, err);
  process.exit(2);
});
