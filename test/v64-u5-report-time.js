'use strict';
/**
 * TC64-REPORT-TIME —— V6.4 U5：报告时间语义
 *
 * 报告头上原来只有一个"生成时间"，值取的是**渲染这一刻**。读者会把它当成"这份分析是那天做的"，
 * 而真正的业务时间——建任务、分析完成、反馈确认——三个都不在报告上。这不是措辞问题：
 * 一份工艺分析报告如果说不清它对应的是哪一段生产，它就不能作为决策依据。
 *
 * 门锁三件事：①"生成时间 + new Date()"这个组合不得再出现；②三个业务时间必须都被渲染，
 * 且**取不到时保留标签显示"—"**（缺失本身是信息，藏起来会让人以为本就没这个环节）；
 * ③验证报告结果必须回显登记里的导出时间。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const pagePath = path.join(root, 'src', 'renderer', 'pages', 'page-task-center.js');
const page = fs.readFileSync(pagePath, 'utf8');

const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

check('报告头不再把渲染时刻标成「生成时间」', () => {
  assert.ok(!/t\('生成时间：'\)/.test(page),
    '「生成时间：」+ 渲染时刻这个组合必须消失——它让读者把打印日期当成分析日期');
  assert.ok(/t\('打印\/导出时间：'\)/.test(page), '应改为如实的「打印/导出时间：」');
});

check('报告登记列表的时间列名不再叫「生成时间」', () => {
  assert.ok(!/label: t\('生成时间'\)/.test(page), '登记表里的 created_at 是导出登记时刻，不是分析生成时刻');
  assert.ok(/label: t\('导出时间'\)/.test(page), '应改为「导出时间」');
});

check('报告头渲染三个业务时间', () => {
  assert.ok(/_ctReportBusinessTimesHtml\(task, feedbacks\)/.test(page), '报告头必须调用业务时间渲染');
  const fn = page.slice(page.indexOf('function _ctReportBusinessTimesHtml'), page.indexOf('function _buildReportHtml'));
  assert.ok(/task\.created_at/.test(fn), '必须渲染任务创建时间');
  assert.ok(/analysis_completed_at/.test(fn), '必须渲染分析完成时间');
  assert.ok(/feedback_time/.test(fn), '必须渲染反馈确认时间');
});

// 用真实函数跑，不做"源码里有这几个词"的形状断言
function loadTimeApi() {
  const start = page.indexOf('function _ctReportFmtTime');
  const end = page.indexOf('function _buildReportHtml');
  assert.ok(start > 0 && end > start, '未找到 U5 时间渲染实现段');
  const sandbox = {
    t: (s, p) => String(s).replace(/\{(\w+)\}/g, (_, k) => (p && p[k] != null ? p[k] : '')),
    escapeHtml: (s) => String(s == null ? '' : s),
  };
  vm.createContext(sandbox);
  vm.runInContext(page.slice(start, end)
    + '\n;({fmt:_ctReportFmtTime, times:_ctReportBusinessTimesHtml});', sandbox);
  return vm.runInContext('({fmt:_ctReportFmtTime, times:_ctReportBusinessTimesHtml})', sandbox);
}

check('三个业务时间齐全时都被渲染出来', () => {
  const api = loadTimeApi();
  const html = api.times(
    { created_at: '2026-07-01T02:00:00.000Z', analysis_completed_at: '2026-07-02T03:00:00.000Z' },
    [{ feedback_time: '2026-07-03T04:00:00.000Z' }],
  );
  assert.ok(/任务创建：/.test(html) && /分析完成：/.test(html) && /反馈确认：/.test(html), `缺标签：${html}`);
  assert.strictEqual((html.match(/—/g) || []).length, 0, `齐全时不应出现占位符：${html}`);
});

check('取不到的时间保留标签并显示占位符（缺失本身是信息）', () => {
  const api = loadTimeApi();
  const html = api.times({ created_at: '2026-07-01T02:00:00.000Z' }, []);
  assert.ok(/任务创建：/.test(html), '已有的时间要渲染');
  assert.ok(/分析完成：—/.test(html), '分析未完成时必须显示「分析完成：—」而不是把整项藏掉');
  assert.ok(/反馈确认：—/.test(html), '没有反馈时必须显示「反馈确认：—」');
});

check('反馈确认取最新一条，不拿建议时间冒充', () => {
  const api = loadTimeApi();
  const html = api.times({}, [
    { feedback_time: '2026-07-03T04:00:00.000Z' },
    { feedback_time: '2026-07-05T04:00:00.000Z' },
    { feedback_time: '2026-07-04T04:00:00.000Z' },
  ]);
  assert.ok(/2026/.test(html), '应渲染出反馈时间');
  const latest = new Date('2026-07-05T04:00:00.000Z').toLocaleString('zh-CN');
  assert.ok(html.includes(latest), `应取最新一条反馈时间 ${latest}，实际：${html}`);
});

check('验证报告结果回显登记里的导出时间', () => {
  const seg = page.slice(page.indexOf('window.verifyExportedReport'), page.indexOf('window.printTaskReport'));
  assert.ok(/generated_at/.test(seg), '必须从登记里取导出时间');
  assert.ok(/导出时间 \{at\}/.test(seg), '校验通过的提示必须把导出时间回显出来');
  assert.ok(/未匹配本机登记/.test(seg), '未匹配的分支必须保留（不能只报好消息）');
});

console.log(`\n通过 ${passed.length} 项：`);
passed.forEach(n => console.log(`  ✓ ${n}`));
if (failed.length) {
  console.log(`\n失败 ${failed.length} 项：`);
  failed.forEach(n => console.log(`  ✗ ${n}`));
}
console.log(`\nTC64-REPORT-TIME：${passed.length}/${passed.length + failed.length}`);
process.exit(failed.length ? 1 : 0);
