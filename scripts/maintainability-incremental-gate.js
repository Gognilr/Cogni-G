#!/usr/bin/env node
/**
 * V6.3 M1 TC63-MAINT incremental gate.
 *
 * This gate deliberately checks only the dimensions that are safe to turn
 * into an incremental block today: no new critical file/IPC/repository
 * hotspot, no increase in the report-only worst values, and zero inline
 * handlers/scripts. It does not pretend that the historical critical debt is
 * already gone.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { collect, THRESHOLDS } = require('./maintainability-score');

const ROOT = path.resolve(__dirname, '..');
// 两个覆盖点只为让本门自己可被反例驱动（见 test/v63-m1-maintainability-metric.js）：
// 没有它们就只能靠临时改真实基线来验证门会不会红，而那正是最容易把门改瘫还没人发现的做法。
// 仅影响追加式登记表的基线与路径解析；critical/dimensions 仍量真实仓库。
const BASELINE_PATH = process.env.M1_GATE_BASELINE
  ? path.resolve(process.env.M1_GATE_BASELINE)
  : path.join(__dirname, 'm1-maintainability-baseline.json');
const REGISTRY_ROOT = process.env.M1_GATE_REGISTRY_ROOT
  ? path.resolve(process.env.M1_GATE_REGISTRY_ROOT)
  : ROOT;
const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
const snapshot = collect();
const failures = [];

function metricValue(key) {
  const row = snapshot.dimensions.find(item => item.key === key);
  return row ? row.value : 0;
}

const APPEND_ONLY = baseline.appendOnlyRegistries || {};

function assertNoNewCritical(metric, topKey, valueKey) {
  const threshold = THRESHOLDS[metric].red;
  const currentRows = snapshot.top[topKey].filter(row => row[valueKey] > threshold);
  const baselineRows = baseline.critical[metric] || {};
  for (const row of currentRows) {
    // 追加式登记表不按总量冻结，改由 assertAppendOnlyRegistries 按摊薄比值判定；
    // 两处都判会让登记表在每次新增迁移时必红，等于冻结所有后续迁移。
    if (metric === 'fileLines' && APPEND_ONLY[row.file]) continue;
    const previous = baselineRows[row.file];
    if (previous === undefined) {
      failures.push(`${metric}: 新增 critical ${row.file}=${row[valueKey]}（阈值>${threshold}）`);
    } else if (row[valueKey] > previous) {
      failures.push(`${metric}: ${row.file} 从 ${previous} 恶化为 ${row[valueKey]}`);
    }
  }
}

/**
 * 追加式登记表按「行数 ÷ 登记项数」度量。
 *
 * 结构性增长（又落地一个迁移包）会把分子分母同时抬高，比值基本持平；单个迁移包写得臃肿、
 * 或往文件里塞非迁移内容，则只抬分子，比值上升即判红。比值与其余 critical 条目一样只降不升。
 *
 * 声明为登记表**不等于**豁免：条目模式匹配不到任何一项时必须响亮失败，否则把文件登记进来
 * 再写错正则就成了绕过整条 fileLines 判定的静默口子。
 */
const appendOnlyEvidence = [];

function assertAppendOnlyRegistries() {
  for (const [file, spec] of Object.entries(APPEND_ONLY)) {
    const abs = path.join(REGISTRY_ROOT, file);
    if (!fs.existsSync(abs)) {
      failures.push(`appendOnlyRegistries: 声明的登记表不存在 ${file}`);
      continue;
    }
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    const entryRe = new RegExp(spec.entryPattern);
    const entries = lines.filter(line => entryRe.test(line)).length;
    if (entries === 0) {
      failures.push(`appendOnlyRegistries: ${file} 的 entryPattern 未匹配到任何登记项，无法度量（改错正则不得静默放行）`);
      continue;
    }
    const ratio = lines.length / entries;
    appendOnlyEvidence.push({
      file, lines: lines.length, entries,
      linesPerEntry: Number(ratio.toFixed(1)), baseline: spec.maxLinesPerEntry,
    });
    if (ratio > spec.maxLinesPerEntry) {
      failures.push(
        `appendOnlyRegistries: ${file} 每登记项 ${ratio.toFixed(1)} 行 > 基线 ${spec.maxLinesPerEntry}`
        + `（${lines.length} 行 / ${entries} 项）——结构性增长会被摊薄，比值上升说明是单包臃肿或非迁移内容膨胀`,
      );
    }
  }
}

assertNoNewCritical('fileLines', 'files', 'lines');
assertAppendOnlyRegistries();
assertNoNewCritical('ipcHandlers', 'ipc', 'handlers');
assertNoNewCritical('repositoryPrepare', 'repositories', 'prepares');

for (const [key, max] of Object.entries(baseline.dimensions || {})) {
  const current = metricValue(key);
  if (current > max) failures.push(`${key}: 当前最差值 ${current} > 基线 ${max}`);
}

const graphTarget = baseline.targets['graph-ipc'];
const graphRow = snapshot.top.ipc.find(row => row.file === graphTarget.file);
if (!graphRow) {
  failures.push(`graph IPC 目标缺失：${graphTarget.file}`);
} else {
  if (graphRow.handlers >= graphTarget.before) {
    failures.push(`graph IPC 未下降：${graphTarget.before} -> ${graphRow.handlers}`);
  }
  if (graphRow.handlers > graphTarget.max) {
    failures.push(`graph IPC 超过目标上限：${graphRow.handlers} > ${graphTarget.max}`);
  }
}

const inline = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'inline-handler-census.js')], {
  cwd: ROOT,
  encoding: 'utf8',
  windowsHide: true,
});
const inlineOutput = `${inline.stdout || ''}${inline.stderr || ''}`;
const inlineHandlerMatch = inlineOutput.match(/共\s+(\d+)\s+处内联处理器/);
const inlineScriptMatch = inlineOutput.match(/(\d+)\s+个内联 script 块/);
if (inline.status !== 0 || !inlineHandlerMatch || !inlineScriptMatch) {
  failures.push(`inline-handler-census 未取得可解析的 exit 0：${inlineOutput.trim()}`);
} else {
  const handlers = Number(inlineHandlerMatch[1]);
  const scripts = Number(inlineScriptMatch[1]);
  if (handlers > baseline.inline.handlers) failures.push(`inline handlers 从 ${baseline.inline.handlers} 增至 ${handlers}`);
  if (scripts > baseline.inline.scripts) failures.push(`inline scripts 从 ${baseline.inline.scripts} 增至 ${scripts}`);
  if (handlers !== 0 || scripts !== 0) failures.push(`inline 残量必须为 0，当前 handlers=${handlers}, scripts=${scripts}`);
}

const evidence = {
  score: snapshot.score,
  level: snapshot.level,
  critical: {
    fileLines: snapshot.top.files.filter(row => row.lines > THRESHOLDS.fileLines.red),
    ipcHandlers: snapshot.top.ipc.filter(row => row.handlers > THRESHOLDS.ipcHandlers.red),
    repositoryPrepare: snapshot.top.repositories.filter(row => row.prepares > THRESHOLDS.repositoryPrepare.red),
  },
  appendOnlyRegistries: appendOnlyEvidence,
  targets: {
    graphIpcHandlers: graphRow?.handlers ?? null,
  },
  failures,
};

if (failures.length > 0) {
  console.error('✗ TC63-MAINT 增量门失败');
  console.error(JSON.stringify(evidence, null, 2));
  process.exit(1);
}

console.log('✓ TC63-MAINT 增量门通过');
console.log(JSON.stringify(evidence, null, 2));
