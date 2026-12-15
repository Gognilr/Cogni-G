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

check('Q110 分析快照的创建时刻不是文件登记的导出时间', () => {
  const seg = page.slice(page.indexOf('var snapshots = evidence.snapshots'), page.indexOf('var auditLogs = (evidence.auditLogs'));
  assert.ok(seg.length > 0, '保留分析版本表');
  assert.match(seg, /label: t\('分析快照时间'\)/);
  assert.doesNotMatch(seg, /label: t\('(?:生成时间|导出时间)'\)/);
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
    [{ feedback_status: 'completed', feedback_time: '2026-07-03T04:00:00.000Z' }],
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
    { feedback_status: 'completed', feedback_time: '2026-07-03T04:00:00.000Z' },
    { feedback_status: 'completed', feedback_time: '2026-07-05T04:00:00.000Z' },
    { feedback_status: 'completed', feedback_time: '2026-07-04T04:00:00.000Z' },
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

function reportFixture() {
  const state = { view: null, notices: [] };
  const env = {
    currentUserInfo: { id: 1 }, currentOperatorName: 'operator', t: s => s,
    HumanLabels: { audit: s => s }, fieldText: code => code,
    escapeHtml: s => String(s), ensureFieldMeta: async () => {},
    document: {
      createElement() { return { style: {}, remove() { if (state.view === this) state.view = null; } }; },
      getElementById: () => state.view,
      body: { appendChild(node) { assert.equal(state.view, null); state.view = node; } },
    },
    api: {
      task: { getById: async id => ({ id }), getDetail: async id => ({ task: { id } }) },
      recommendation: { listByTask: async () => [], getFeedbacks: async () => [] },
      settingsControl: { getPreference: async () => '' },
      audit: { listDecisionSnapshots: async () => { throw Error('private'); },
        listAuditLogsByTask: async () => ({ ok: false }), computeKAnonymity: async () => { throw Error(); } },
      ml: { getPrediction: () => { throw Error('private'); } },
    },
    gwApiErr: e => e.message, showToast: m => state.notices.push(m),
  };
  env.window = env;
  vm.createContext(env);
  vm.runInContext(page.slice(page.indexOf('var _taskReportExportBusy'), page.indexOf('window.printTaskReport =')) +
    page.slice(page.indexOf('function _reportText'), page.indexOf('function _buildReportHtml')), env);
  env._buildReportHtml = (task, detail, recs, feedback, wm, op, day, evidence) =>
    task.id + ':' + env._buildReportEvidenceHtml(evidence);
  return { env, state };
}

check('Q110 真实报告证据表：UTC、显式偏移、缺值、跨日与最新时刻', () => {
  const { env } = reportFixture();
  const expected = new Date('2026-07-01T22:10:00Z').toLocaleString('zh-CN');
  const html = env._buildReportEvidenceHtml({
    snapshots: [{ created_at: '2026-07-01 22:10:00' }],
    auditLogs: [{ created_at: '2026-07-02T06:10:00+08:00', action_code: 'test' }]
  });
  assert.equal(html.split(expected).length - 1, 2);
  assert(html.includes('分析快照时间') && !html.includes('导出时间'));
  assert.equal(env._ctReportFmtTime('bad'), '—');
  assert(env._ctReportBusinessTimesHtml({}, [{ feedback_status: 'completed', feedback_time: '2026-07-02T05:00:00+08:00' },
    { feedback_status: 'completed', feedback_time: '2026-07-01 22:10:00' }, { feedback_status: 'completed', feedback_time: 'invalid' }]).includes(expected));
});
check('Q112 决策状态而非置信度着色，预测失败与无记录不混淆', () => {
  const { env } = reportFixture();
  assert.match(env._ctReportDecisionColor('rejected'), /danger/);
  assert.match(env._ctReportDecisionColor('accepted'), /success/);
  assert.match(env._ctReportDecisionColor('partially_accepted'), /warning/);
  assert.match(env._buildReportEvidenceHtml({ ml: null }), /暂无 ML/);
  assert.match(env._buildReportEvidenceHtml({ ml: { prediction_json: 'malformed' } }), /读取失败/);
  assert.equal(env._ctReportOod('UNKNOWN_STATUS'), '未知');
  assert.equal(env._ctReportConfidence(0), '0');
});

check('U5 未确认、状态未知、缺反馈时刻，不以创建时刻冒充确认',()=>{
  const api=loadTimeApi();
  for(const status of ['not_started','partial_feedback',undefined,null,'invalid']) {
    assert.match(api.times({},[{feedback_status:status,feedback_time:'2026-12-31 23:55:00'}]),/反馈确认：—/);
  }
  assert.match(api.times({},[{feedback_status:'completed',created_at:'2027-01-01 00:02:00'}]),/反馈确认：—/);
  for(const invalid of ['2026-02-29 11:20:30','2026-04-31 00:00:00','2026-11-30T24:00:00Z','0']) {
    assert.match(api.times({},[{feedback_status:'completed',feedback_time:invalid}]),/反馈确认：—/);
  }
  const at='2026-12-31T22:15:00Z';
  assert.ok(api.times({},[{feedback_status:'validated',feedback_time:at},
    {feedback_status:'partial_feedback',feedback_time:'2027-01-03T02:00:00Z'}]).includes(api.fmt(at)));
});
check('Q110 同一报告头和反馈原行不应跨日矛盾，无效时间不显示 Invalid Date',()=>{
  const {env}=reportFixture();
  Object.assign(env,{taskTypeLabels:{},taskStatusLabels:{}, icon:()=>'',gwAction:()=>''});
  const start=page.indexOf('function _buildReportHtml'),end=page.indexOf('// UI-5: leave_',start);
  assert(start>0&&end>start);
  vm.runInContext(page.slice(start,end),env);
  env._buildReportDataHtml=env._buildReportEvidenceHtml=()=>'';
  for(const iso of ['2026-12-31T22:15:00Z','2026-01-01T02:15:00Z']){
    const instant=new Date(iso), localDay=instant.toLocaleDateString('zh-CN');
    const raw=iso.slice(0,-1).replace('T',' ');
    const html=env._buildReportHtml({id:1},{},[],[
      {feedback_time:raw,feedback_status:'completed',actual_result_summary:'summary1'},
      {feedback_time:iso,feedback_status:'completed',actual_result_summary:'summary2'},
      {feedback_time:'bad',feedback_status:'completed',actual_result_summary:'summary3'}
    ],'wm','actor','today',{});
    assert(html.includes('反馈确认：'+instant.toLocaleString('zh-CN')));
    assert.equal(html.split('>'+localDay+'</td>').length-1,2,'SQLite UTC and explicit Z must show the same date');
    assert(!html.includes('Invalid Date'));
    assert(html.includes('summary3')&&html.includes('反馈办结不代表建议已执行或效果已核实。'));
  }
});

async function delayed() {
  const { env, state } = reportFixture();
  const block = () => {
    let done;
    const wait = new Promise(resolve => { done = resolve; });
    env.api.task.getById = id => id === 1 ? wait : Promise.resolve({ id });
    return () => done({ id: 1 });
  };
  let release = block();
  const slow = env.openTaskReport(1);
  await new Promise(resolve => setImmediate(resolve));
  await env.openTaskReport('2');
  release(); await slow;
  assert.equal(env._taskReportTaskId, 2);
  assert.equal((state.view.innerHTML.match(/读取失败/g) || []).length, 4);
  assert(!/private|暂无 ML/.test(state.view.innerHTML));
  assert.match(state.view.innerHTML, /^2:/);
  release = block();
  const closed = env.openTaskReport(1);
  await new Promise(resolve => setImmediate(resolve));
  env.closeTaskReport(); release(); await closed;
  assert.equal(state.view, null);
  release = block();
  const changed = env.openTaskReport(1);
  await new Promise(resolve => setImmediate(resolve));
  env.currentUserInfo = { id: 2 }; release(); await changed;
  assert.equal(state.view, null);
  env.currentPage = 'host';
  release = block();
  const moved = env.openTaskReport(1);
  await new Promise(resolve => setImmediate(resolve));
  env.currentPage = 'other'; release(); await moved;
  assert.equal(state.view, null);
  env.api.task.getDetail = async () => ({ task: { id: 999 } });
  await env.openTaskReport(2);
  assert.equal(state.view, null);
  env.api.report = { pickAndVerify: async () => ({ ok: false, errorMsg: '报告验证失败：未登记' }) };
  await env.verifyExportedReport();
  assert.equal(state.notices.at(-1), '报告验证失败：未登记');
}
const deadline = setTimeout(() => { throw new Error('Q112 report reply stalled'); }, 5000);
delayed().then(() => passed.push('Q112 失败、换人和换报告迟到回包不串号'), e =>
  failed.push('Q112 ' + e.stack)).then(() => {
clearTimeout(deadline);
console.log(`\n通过 ${passed.length} 项：`);
passed.forEach(n => console.log(`  ✓ ${n}`));
if (failed.length) {
  console.log(`\n失败 ${failed.length} 项：`);
  failed.forEach(n => console.log(`  ✗ ${n}`));
}
console.log(`\nTC64-REPORT-TIME：${passed.length}/${passed.length + failed.length}`);
process.exit(failed.length ? 1 : 0);

});
