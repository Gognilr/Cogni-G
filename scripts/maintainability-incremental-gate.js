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
const BASELINE_PATH = path.join(__dirname, 'm1-maintainability-baseline.json');
const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
const snapshot = collect();
const failures = [];

function metricValue(key) {
  const row = snapshot.dimensions.find(item => item.key === key);
  return row ? row.value : 0;
}

function assertNoNewCritical(metric, topKey, valueKey) {
  const threshold = THRESHOLDS[metric].red;
  const currentRows = snapshot.top[topKey].filter(row => row[valueKey] > threshold);
  const baselineRows = baseline.critical[metric] || {};
  for (const row of currentRows) {
    const previous = baselineRows[row.file];
    if (previous === undefined) {
      failures.push(`${metric}: 新增 critical ${row.file}=${row[valueKey]}（阈值>${threshold}）`);
    } else if (row[valueKey] > previous) {
      failures.push(`${metric}: ${row.file} 从 ${previous} 恶化为 ${row[valueKey]}`);
    }
  }
}

assertNoNewCritical('fileLines', 'files', 'lines');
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
