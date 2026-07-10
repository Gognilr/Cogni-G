#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RENDERER_DIR = path.join(ROOT, 'src', 'renderer');
const INDEX_HTML = path.join(RENDERER_DIR, 'index.html');
const APP_JS = path.join(RENDERER_DIR, 'app.js');
const OUT_MD = path.join(ROOT, 'docs', 'V5.2', '页面懒加载评估.md');
const OUT_JSON = path.join(ROOT, 'docs', 'V5.2', 'metrics', 'page-lazyload-audit-2026-07-10.json');

function rel(file) {
  return path.relative(ROOT, file).replace(/\\/g, '/');
}

function read(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function exists(file) {
  return fs.existsSync(file);
}

function bytes(file) {
  return exists(file) ? fs.statSync(file).size : 0;
}

function kb(n) {
  return Math.round(n / 1024);
}

function escapeCell(value) {
  return String(value).replace(/\|/g, '\\|').replace(/\n/g, '<br>');
}

function mdTable(headers, rows) {
  return [
    `| ${headers.map(escapeCell).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(escapeCell).join(' | ')} |`),
  ].join('\n');
}

function scriptPath(src) {
  const normalized = src.replace(/\//g, path.sep);
  return path.resolve(RENDERER_DIR, normalized);
}

function parseScriptTags(html) {
  const out = [];
  const re = /<script\s+src="([^"]+)"><\/script>/g;
  let m;
  while ((m = re.exec(html))) {
    const src = m[1];
    const full = scriptPath(src);
    out.push({
      src,
      file: rel(full),
      exists: exists(full),
      bytes: bytes(full),
      isPage: src.startsWith('pages/'),
      isProcessGraphStack: /@antv\/x6|pid-symbols|page-process-graph/.test(src),
    });
  }
  return out;
}

function parseRenderMap(appText) {
  const map = [];
  const switchMatch = appText.match(/function renderCurrentPage\(\) \{[\s\S]*?\n\}/);
  const body = switchMatch ? switchMatch[0] : '';
  const re = /case '([^']+)':\s*([A-Za-z0-9_]+)\(\);/g;
  let m;
  while ((m = re.exec(body))) {
    map.push({ pageId: m[1], renderFunction: m[2] });
  }
  return map;
}

function pageFileFor(pageId) {
  const candidates = [
    path.join(RENDERER_DIR, 'pages', `${pageId}.js`),
    path.join(RENDERER_DIR, 'pages', `${pageId.replace(/^page-/, 'page-')}.js`),
  ];
  return candidates.find(exists) || null;
}

function analyzePageScript(script) {
  const full = scriptPath(script.src);
  const text = exists(full) ? read(full) : '';
  return {
    ...script,
    lines: text ? text.split('\n').length : 0,
    renderDeclarations: (text.match(/(?:async\s+)?function\s+render[A-Za-z0-9_]+|window\.render[A-Za-z0-9_]+\s*=/g) || []).length,
    windowExports: (text.match(/window\.[A-Za-z0-9_]+\s*=/g) || []).length,
    switchPageCalls: (text.match(/switchPage\(/g) || []).length,
    inlineHandlers: (text.match(/onclick=|onchange=|oninput=|onkeydown=/g) || []).length,
    dependsOnX6: /window\.X6|X6\.|new\s+(?:window\.)?X6|Graph\.register|new\s+Graph\(/.test(text),
    usesDomReady: /DOMContentLoaded/.test(text),
    topLevelDocumentAccess: text.split('\n').slice(0, 120).some((line) => /document\.getElementById|querySelector/.test(line) && !/function|=>/.test(line)),
  };
}

function classifyPage(page) {
  if (!page.exists) return { bucket: 'missing', reason: '脚本不存在或映射不完整' };
  if (/page-dashboard\.js$/.test(page.file)) return { bucket: 'boot_keep', reason: '首屏默认页，懒加载收益低且会拉长首屏 render' };
  if (page.isProcessGraphStack || page.dependsOnX6) return { bucket: 'high_value_high_risk', reason: '体积大且依赖 X6/图谱画布状态，需等 R1/R2 拆分后试点' };
  if (page.bytes > 120 * 1024 && page.windowExports + page.inlineHandlers + page.switchPageCalls > 25) {
    return { bucket: 'high_value_medium_risk', reason: '体积可观，但全局函数/内联事件/跨页跳转较多' };
  }
  if (page.bytes < 35 * 1024 && page.windowExports <= 4 && page.inlineHandlers <= 8) {
    return { bucket: 'low_value_low_risk', reason: '技术上可试，但体积太小，收益不足以验证架构' };
  }
  return { bucket: 'medium', reason: '可后续评估，但不适合作为首刀证据' };
}

function buildResult() {
  const html = read(INDEX_HTML);
  const app = read(APP_JS);
  const scripts = parseScriptTags(html);
  const pageScripts = scripts.filter((script) => script.isPage).map(analyzePageScript);
  const renderMap = parseRenderMap(app).map((entry) => {
    const file = pageFileFor(entry.pageId);
    return {
      ...entry,
      file: file ? rel(file) : null,
      scriptLoadedInIndex: file ? scripts.some((script) => script.file === rel(file)) : false,
    };
  });
  const analyzedPages = pageScripts.map((page) => ({ ...page, ...classifyPage(page) }));
  const processGraphStack = scripts.filter((script) => script.isProcessGraphStack);
  const summary = {
    script_tag_count: scripts.length,
    script_bytes_total: scripts.reduce((sum, item) => sum + item.bytes, 0),
    page_script_count: pageScripts.length,
    page_script_bytes: pageScripts.reduce((sum, item) => sum + item.bytes, 0),
    process_graph_stack_bytes: processGraphStack.reduce((sum, item) => sum + item.bytes, 0),
    default_page: 'page-dashboard',
    render_case_count: renderMap.length,
    route_scripts_loaded_upfront: renderMap.filter((item) => item.scriptLoadedInIndex).length,
    deferrable_page_bytes_excluding_dashboard: analyzedPages
      .filter((page) => !/page-dashboard\.js$/.test(page.file) && /page-/.test(path.basename(page.file)))
      .reduce((sum, page) => sum + page.bytes, 0),
  };
  return {
    generated_at: new Date().toISOString(),
    scope: ['src/renderer/index.html', 'src/renderer/app.js', 'src/renderer/pages/*.js'],
    summary,
    scripts,
    renderMap,
    pages: analyzedPages.sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file)),
  };
}

function buildMarkdown(result) {
  const s = result.summary;
  const topPages = result.pages.slice(0, 12);
  const bucketCounts = result.pages.reduce((acc, page) => {
    acc[page.bucket] = (acc[page.bucket] || 0) + 1;
    return acc;
  }, {});
  const lines = [];
  lines.push('# 页面懒加载评估');
  lines.push('');
  lines.push(`生成时间：${result.generated_at}`);
  lines.push('');
  lines.push('## 一、结论');
  lines.push('');
  lines.push('**不建议在 R4 直接改 `app.js/index.html` 做懒加载试点。** 当前同步加载确实有明显体积收益空间，但页面体系仍是“全局函数 + 内联事件字符串 + 顺序脚本”的 Vanilla 架构；直接做动态 script 注入会把收益验证和全局依赖梳理混在一起，回归面不成比例。R4 应以否决依据收口，把真正试点前置到 R1/R2 后。');
  lines.push('');
  lines.push('建议顺序：先做 R1 Renderer 拆分设计，R2/R3 降低全局依赖和内联事件，再选择 `page-process-graph` 的 X6 栈或 `page-ml-monitor` 做懒加载试点。小页面虽然低风险，但体积太小，不能证明懒加载方案的价值。');
  lines.push('');
  lines.push('## 二、启动脚本事实');
  lines.push('');
  lines.push(mdTable(
    ['指标', '数值'],
    [
      ['同步 script 标签数', s.script_tag_count],
      ['同步 script 总体积', `${kb(s.script_bytes_total)} KB`],
      ['pages 脚本数', s.page_script_count],
      ['pages 脚本体积', `${kb(s.page_script_bytes)} KB`],
      ['X6 + PID + process graph 栈', `${kb(s.process_graph_stack_bytes)} KB`],
      ['默认首屏页', s.default_page],
      ['renderCurrentPage case 数', s.render_case_count],
      ['路由页脚本启动即加载', s.route_scripts_loaded_upfront],
      ['理论可延后页面脚本体积（不含 dashboard）', `${kb(s.deferrable_page_bytes_excluding_dashboard)} KB`],
    ],
  ));
  lines.push('');
  lines.push('## 三、最大页面脚本');
  lines.push('');
  lines.push(mdTable(
    ['文件', '体积', '行数', 'window 暴露', '内联事件', 'switchPage', '分类', '依据'],
    topPages.map((page) => [
      `\`${page.file}\``,
      `${kb(page.bytes)} KB`,
      page.lines,
      page.windowExports,
      page.inlineHandlers,
      page.switchPageCalls,
      page.bucket,
      page.reason,
    ]),
  ));
  lines.push('');
  lines.push('## 四、风险拆解');
  lines.push('');
  lines.push(mdTable(
    ['风险', '源码证据', '影响'],
    [
      ['全局函数调度', '`app.js` 的 `renderCurrentPage()` 直接调用 `renderDashboard()`、`renderTaskCenter()` 等全局函数', '动态加载前必须改成异步 render registry，否则首次进入未加载页会直接 ReferenceError。'],
      ['顺序脚本依赖', '`index.html` 先加载 `app.js`，再加载全部 `pages/*.js`，最后加载 X6 与 `page-process-graph.js`', '懒加载必须显式表达 `ui-icons/ui-components/X6/pid-symbols` 等依赖顺序。'],
      ['内联事件字符串', '页面脚本仍大量生成 `onclick="switchPage(...)"` 等字符串', '脚本未加载时事件目标函数不存在；R3 事件委托后才更适合懒加载。'],
      ['重型页收益集中但风险也集中', '`page-process-graph.js`、`page-ml-monitor.js`、`page-task-data-editor.js` 是最大三页', '这些页恰好状态复杂，不能作为无准备首刀。'],
      ['低风险页收益不足', '`page-design-gallery.js`、`page-recycle-bin.js`、`page-context-view.js` 等较小', '即便试点成功，对启动体积和用户感知帮助有限。'],
    ],
  ));
  lines.push('');
  lines.push('## 五、后续可执行方案');
  lines.push('');
  lines.push('1. **R1 先落页面边界图**：为每个页面标注 render 入口、跨页全局函数、共享组件、第三方库依赖。');
  lines.push('2. **R2/R3 后再试点懒加载**：优先把 `page-process-graph.js` 的只读工具/渲染片段拆出，并把 X6 栈声明为页面依赖。');
  lines.push('3. **懒加载最小架构**：新增 `pageRegistry`，每个页面声明 `{ scripts, render }`；`switchPage` 变为 `await ensurePageLoaded(pageId)` 后再 render。');
  lines.push('4. **验收方式**：用 `test/ui-smoke.js` 覆盖首次打开 dashboard、首次进入 process graph、首次进入 ml monitor、许可证拦截页直达，且保留 `npm run verify`。');
  lines.push('');
  lines.push('## 六、产物');
  lines.push('');
  lines.push('- 指标 JSON：`docs/V5.2/metrics/page-lazyload-audit-2026-07-10.json`');
  lines.push('- 复跑命令：`node scripts/page-lazyload-audit.js`');
  lines.push('- 本报告为 R4 评估交付；未改 `src/renderer/**` 运行逻辑。');
  lines.push('');
  lines.push('## 附：分类计数');
  lines.push('');
  lines.push(mdTable(
    ['分类', '数量'],
    Object.keys(bucketCounts).sort().map((key) => [key, bucketCounts[key]]),
  ));
  lines.push('');
  return lines.join('\n');
}

function main() {
  const result = buildResult();
  fs.mkdirSync(path.dirname(OUT_MD), { recursive: true });
  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  fs.writeFileSync(OUT_MD, buildMarkdown(result), 'utf8');
  console.log(`Wrote ${rel(OUT_MD)}`);
  console.log(`Wrote ${rel(OUT_JSON)}`);
  console.log(`Scripts: ${result.summary.script_tag_count}, total ${kb(result.summary.script_bytes_total)} KB`);
}

main();
