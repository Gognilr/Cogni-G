#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATE = '2026-07-10';
const OUT_MD = path.join(ROOT, 'docs', 'V5.2', '门禁候选项评估.md');
const OUT_JSON = path.join(ROOT, 'docs', 'V5.2', 'metrics', `gate-candidates-${DATE}.json`);

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

function mdTable(headers, rows) {
  return [
    `| ${headers.join(' |')} |`,
    `| ${headers.map(() => '---').join(' |')} |`,
    ...rows.map((row) => `| ${row.join(' |')} |`),
  ].join('\n');
}

function buildReport(data) {
  const lines = [];
  lines.push('# 门禁候选项评估');
  lines.push('');
  lines.push(`生成时间：${data.generated_at}`);
  lines.push('');
  lines.push('## 一、现有 verify 门');
  lines.push('');
  lines.push(mdTable(
    ['门', '当前状态', '说明'],
    data.current_verify.map((item) => [item.name, item.status, item.note]),
  ));
  lines.push('');
  lines.push('## 二、建议转入门禁的候选');
  lines.push('');
  lines.push(mdTable(
    ['候选', '建议模式', '误报风险', '依据', '落地建议'],
    data.promote_candidates.map((item) => [item.name, item.mode, item.false_positive_risk, item.evidence, item.action]),
  ));
  lines.push('');
  lines.push('## 三、继续报告模式');
  lines.push('');
  lines.push(mdTable(
    ['指标', '当前值', '暂缓原因'],
    data.report_only.map((item) => [item.name, item.current, item.reason]),
  ));
  lines.push('');
  lines.push('## 四、结论');
  lines.push('');
  lines.push('Q3 本轮不直接改 `npm run verify`，因为新增阻断门需要先跑一轮基线并确认误报。下一步最稳的是给 `maintainability-score.js` 增加 baseline 对比模式，再把“不得新增 critical 文件 / IPC / Repository 热点”接入 verify；存量 critical 仍只报告。');
  lines.push('');
  lines.push('## 五、产物');
  lines.push('');
  lines.push('- JSON 明细：`metrics/gate-candidates-2026-07-10.json`');
  lines.push('- 生成脚本：`../../scripts/gate-candidates.js`');
  lines.push('- package 入口：`npm run gate:candidates`');
  lines.push('');
  return lines.join('\n');
}

function main() {
  const pkg = readJson('package.json');
  const maintain = readJson(`docs/V5.2/metrics/maintainability-score-${DATE}.json`);
  const repo = readJson(`docs/V5.2/metrics/repository-boundary-audit-${DATE}.json`);
  const designBaseline = readJson('scripts/design-lint-baseline.json');
  const arch = readJson(`docs/V5.2/metrics/${DATE}.json`);
  const dim = (key) => maintain.dimensions.find((item) => item.key === key);

  const verify = [
    pkg.scripts && pkg.scripts.verify ? pkg.scripts.verify : '',
    pkg.scripts && pkg.scripts['verify:body'] ? pkg.scripts['verify:body'] : '',
  ].join(' ');
  const data = {
    generated_at: new Date().toISOString(),
    inputs: {
      verify_script: verify,
      maintainability_score: maintain.score,
      maintainability_level: maintain.level,
      repository_prepare_total: repo.summary.prepare_count,
      design_lint_counts: designBaseline.counts,
      arch_snapshot_exists: exists(`docs/V5.2/metrics/${DATE}.md`) && exists(`docs/V5.2/metrics/${DATE}.json`),
    },
    current_verify: [
      {
        name: 'TypeScript 编译',
        status: verify.includes('tsc') ? '已阻断' : '未接入',
        note: '低误报；继续保留。',
      },
      {
        name: '全量自动化测试',
        status: verify.includes('test/run-tests.js') ? '已阻断' : '未接入',
        note: '当前覆盖 V5.2 M/C/I/B3 新增回归；继续保留。',
      },
      {
        name: 'i18n 缺失',
        status: verify.includes('i18n-check') ? '已阻断缺失/空值，未包裹中文仍报告' : '未接入',
        note: '当前字典缺失 0；未包裹中文误报较高，不适合硬阻断。',
      },
      {
        name: 'design-lint 增量门',
        status: verify.includes('design-lint') ? '已阻断基线增长' : '未接入',
        note: `baseline=${JSON.stringify(designBaseline.counts)}`,
      },
    ],
    promote_candidates: [
      {
        name: '可维护性 critical 新增数',
        mode: '增量门',
        false_positive_risk: '低',
        evidence: `当前 ${maintain.score}/100(${maintain.level})，存量 critical 多，不适合总量清零`,
        action: '给 maintainability-score 增加 baseline JSON 对比：新增 critical 文件/函数/IPC/Repository 即 fail。',
      },
      {
        name: 'Q2 指标快照存在且可生成',
        mode: '报告完整性门',
        false_positive_risk: '低',
        evidence: `metrics/${DATE}.md + .json 已存在，最大文件 ${arch.topFiles[0].file}(${arch.topFiles[0].lines})`,
        action: '发布前可要求 arch-metrics 输出存在且 JSON 可解析；不比较具体数值。',
      },
      {
        name: 'IPC 边界首刀回归',
        mode: '专项测试门',
        false_positive_risk: '低',
        evidence: 'SMI2 已检查 prompt IPC 不直连 Repository/DB 且 18 通道不收缩',
        action: '后续每完成一个 IPC 首刀，就把对应静态断言追加到 run-tests，而非做全仓硬规则。',
      },
      {
        name: 'Repository 纯化首刀回归',
        mode: '专项测试门',
        false_positive_risk: '低',
        evidence: 'SMB3 已检查 Builder 不直连 goldenBatchRepository，真实数据可生成对照块',
        action: '后续 B3 扩展时按 repository/service 对追加边界断言。',
      },
    ],
    report_only: [
      {
        name: '函数长度/圈复杂度总量',
        current: `最长函数 ${dim('functionLines').value} 行，最高复杂度 ${dim('cyclomatic').value}`,
        reason: '静态估算误差大，且存量热点多；先作为拆分排序依据。',
      },
      {
        name: 'Renderer DOM/XSS census 总量',
        current: `DOM 信号 ${dim('pageDomSignals').value}，内联事件最差 ${dim('inlineEvents').value}`,
        reason: '历史债集中在巨石页面；直接阻断会妨碍低风险后端治理。',
      },
      {
        name: 'Repository 业务逻辑信号总量',
        current: `service=${repo.summary.service_signals}, constraint=${repo.summary.constraint_signals}, security=${repo.summary.security_signals}`,
        reason: '启发式会命中文档注释和合法 DB 访问；适合排序，不适合全仓硬 fail。',
      },
      {
        name: 'Repository getDatabase import',
        current: String(repo.summary.cross_layer_imports),
        reason: '当前架构 Repository 访问数据库本来依赖 main/database；不能作为跨层违规。',
      },
    ],
  };

  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.writeFileSync(OUT_MD, buildReport(data), 'utf8');
  console.log(`Wrote ${path.relative(ROOT, OUT_MD)}`);
  console.log(`Wrote ${path.relative(ROOT, OUT_JSON)}`);
  console.log(JSON.stringify({
    promote_candidates: data.promote_candidates.length,
    report_only: data.report_only.length,
  }, null, 2));
}

main();
