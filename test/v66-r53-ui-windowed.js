'use strict';

/*
 * V6.6 R53 · TC66-R53-WINDOWED-METRICS（界面这一半）。
 *
 * 裁定原文：`metric_weighted=false` 保持不变，**但其含义须在报告与 UI 上写成人话**。
 * 报告那半由 test/v66-r53-windowed-metrics.py 的 S8 守；这里守界面，判据是
 * CLAUDE.md 规则 14 的 UX 五公约里与本条相关的两条：
 *
 *  · **人语**：窗口代号（`W0_3M` / `RECENT_3M` 之类）不得出现在用户看得到的文案里，
 *    必须说成"最近 3 个月"；`metric_weighted=false` 这个字段名同理，界面上要说清
 *    "这是历史全部样本混在一起的数、想看近期看下面"。
 *  · **禁裸 JSON**：不得把报告对象 `JSON.stringify` 甩到界面上。
 *
 * 另加两条"不许编"：样本不足的窗必须说"样本不足、用的是全局边际"，不得显示成一个
 * 覆盖率数字；分层评分必须自曝"不构成区间覆盖保证"（累计窗互相包含，只作对比）。
 *
 * 两个函数在这里**真执行**（vm 跑源码），不是正则看一眼。
 *
 * 反例：删掉人话说明 / 直接渲染窗口代号 / 把 JSON 甩上界面 → 对应用例转红。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js'), 'utf8');
const enSource = fs.readFileSync(path.join(root, 'src', 'renderer', 'locales', 'en.js'), 'utf8');

let passed = 0;
const tc = (id, description, fn) => { fn(); passed += 1; console.log(`${id} PASS ${description}`); };

/** 从页面源码里切出一个函数并在隔离上下文中真执行。 */
function pageFunction(name, extraContext) {
  const found = page.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  assert(found, `缺少页面函数 ${name}`);
  const context = Object.assign({
    // 渲染层依赖的最小桩：t 原样返回中文并做占位符替换，escapeHtml 只转义尖括号。
    t: (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m)),
    escapeHtml: (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    fmtNum: (value, opts) => (value === null || value === undefined ? '—' : Number(value).toFixed((opts && opts.decimals) || 0)),
    parseFloat, parseInt, Number, Object, Array, String, JSON, isNaN,
    gwDataTable: (spec) => '<table data-rows="' + spec.rows.length + '">' + spec.rows.map(
      (row) => '<tr>' + spec.columns.map((col) => '<td>' + (col.render ? col.render(row) : String(row[col.key])) + '</td>').join('') + '</tr>',
    ).join('') + '</table>',
    _mlFieldLabel: (code) => String(code),
    _mlCalibrationPct: null,
  }, extraContext || {});
  // _mlCalibrationPct 曾是预测查询页签函数的真实依赖；该页签于 V6.8 S2-3（R18）删除后，仍在用的函数不依赖它。
  const pctSource = page.match(/function _mlCalibrationPct\([\s\S]*?\n\}/);
  vm.runInNewContext(`${pctSource ? pctSource[0] : ''}; ${found[0]}; this.result = ${name};`, context);
  return context.result;
}

const WINDOW_CODES = ['W0_3M', 'W3_6M', 'W6_12M', 'W12M_PLUS', 'AGE_UNKNOWN',
  'RECENT_3M', 'RECENT_6M', 'RECENT_12M'];

const REPORT = {
  contract: 'windowed_coverage_report.v1',
  purpose: 'REPORT_ONLY',
  nominal_coverage: 0.9,
  windows: {
    W0_3M: { calibration_n: 24, margin: 1.2, status: 'available', margin_source: 'mondrian', evaluation_n: 60, empirical_coverage: 0.8667 },
    W3_6M: { calibration_n: 17, margin: 2.9, status: 'available', margin_source: 'mondrian', evaluation_n: 53, empirical_coverage: 1.0 },
    W12M_PLUS: { calibration_n: 1, margin: null, status: 'unavailable', margin_source: 'global_fallback_group_unavailable', evaluation_n: 5, empirical_coverage: null, warning: '工况校准样本不足，未声明该工况覆盖保证' },
  },
};

const METRICS = {
  quality: {
    mae: 8.5, r2: 0.42,
    windowed_metrics: {
      contract: 'windowed_metrics.v1', guarantee: 'DESCRIPTIVE_ONLY', weighted: false,
      windows: [
        { window: 'RECENT_3M', n: 60, mae: 4.2465, r2: 0.51, status: 'available' },
        { window: 'RECENT_6M', n: 113, mae: 4.4308, r2: 0.44, status: 'available' },
        { window: 'RECENT_12M', n: 167, mae: 8.8668, r2: 0.11, status: 'available' },
        { window: 'ALL', n: 172, mae: 9.9, r2: 0.05, status: 'available' },
        { window: 'AGE_UNKNOWN_PROBE', n: 1, mae: null, r2: null, status: 'insufficient_samples' },
      ],
    },
  },
};

// V6.8 S2-3（R18，2026-09-30）：「预测查询」研究页签整段删除——分时间窗覆盖率与区间校准摘要不再在前端渲染
// （后端报告那一半仍由 test/v66-r53-windowed-metrics.py 的 S8 守）。原 UI-1～UI-4 守的是那段渲染，
// 升级为守「它确实不在前端了、且不会以裸代号 / 裸 JSON 的形式回来」。
tc('TC66-R53-UI-1', '分时间窗覆盖率渲染随预测查询页签移除（R18）', () => {
  assert(!/function _mlTimeWindowCoverageRows\b/.test(page), '预测查询页签的覆盖率渲染应已删除');
  assert(!/function _mlIntervalCalibrationSummary\b/.test(page), '预测查询页签的校准摘要应已删除');
});

tc('TC66-R53-UI-2', '禁裸 JSON：模型治理页不得把覆盖率报告对象甩上界面', () => {
  for (const token of ['windowed_coverage_report.v1', 'global_fallback_group_unavailable', 'REPORT_ONLY']) {
    assert(!page.includes(token), `界面源码出现了机器字段：${token}`);
  }
});

tc('TC66-R53-UI-3', '窗口代号不进用户文案（仍在用的分层评分只用人语名）', () => {
  const literals = (page.match(/t\('([^']*)'/g) || []).join('\n');
  for (const code of WINDOW_CODES) assert(!literals.includes(code), `窗口代号 ${code} 出现在界面文案里`);
});

tc('TC66-R53-UI-4', '研究页签不可达：页签白名单只有模型门 / 服务状态 / 训练历史', () => {
  assert(/var ML_BASIC_TABS = \['governance', 'status', 'history'\];/.test(page), '页签白名单应只剩三个');
});

tc('TC66-R53-UI-5', '分层评分表：窗口人语、样本不足如实、并自曝不构成覆盖保证', () => {
  const render = pageFunction('_mlWindowedMetricsSection');
  const html = render(METRICS);
  assert(html.includes('最近 3 个月') && html.includes('全部历史样本'), '窗口必须说人话');
  assert(html.includes('不构成区间覆盖保证'), '累计窗必须自曝不承载覆盖保证');
  assert(html.includes('不按新旧加权') || html.includes('同样不按新旧加权'), '必须说清仍然不加权');
  assert(html.includes('样本不足'), '不可用窗必须显示"样本不足"而不是一个数字');
  assert(html.includes('4.2465'), '可用窗必须显示 MAE');
  for (const code of ['RECENT_3M', 'RECENT_12M', 'DESCRIPTIVE_ONLY', 'windowed_metrics.v1']) {
    assert(!html.includes(code), `机器字段 ${code} 泄漏到界面`);
  }
  assert.strictEqual(render({}), '', '没有分层评分时不渲染空壳');
});

tc('TC66-R53-UI-6', 'metric_weighted=false 的含义：仍在用的分层评分自曝不加权、字段名不进文案', () => {
  // 原断言守预测查询页签里 _mlIntervalCalibrationSummary 的说明文案；该页签已删（R18）。
  // 「不按新旧加权」的人话说明仍须出现在训练历史的分层评分里。
  const found = page.match(/function _mlWindowedMetricsSection\([^)]*\) \{[\s\S]*?\n\}/);
  assert(found, '缺少 _mlWindowedMetricsSection');
  const literals = (found[0].match(/t\('([^']*)'/g) || []).join('\n');
  assert(/不按新旧加权|同样不按新旧加权/.test(literals), '界面必须说清不按新旧加权');
  assert(!literals.includes('metric_weighted'), '字段名不得直接出现在界面文案里');
});

tc('TC66-R53-UI-7', '新增中文文案已同步 en.js（i18n 当场完成）', () => {
  for (const key of ['最近 3 个月', '3–6 个月前', '12 个月以前', '采集时间未知',
    '分时间窗覆盖率', '分时间窗评分（按样本新旧切开）', '全部历史样本']) {
    assert(enSource.includes(`'${key}'`), `en.js 缺词条：${key}`);
  }
});

console.log(`TC66-R53-WINDOWED-METRICS(ui) ${passed}/7 passed`);
if (passed !== 7) { console.error(`期望 7 项，实到 ${passed}`); process.exit(1); }
