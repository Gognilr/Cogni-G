#!/usr/bin/env node
/* eslint-disable no-console */
'use strict';

/**
 * V6.0 X4 KPI 自动化实测工装。
 *
 * 只计量数据工厂标准场景的可复跑工程路径。它刻意不尝试把自动化耗时或
 * automation_assistance_events=0 解释成人工完成时间或现场求助次数。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { performance } = require('perf_hooks');

const ROOT = path.resolve(__dirname, '..');
const EVIDENCE_ROOT = path.join(ROOT, 'docs', 'V6.0', 'evidence');
const TEMP_ROOT = path.resolve(os.tmpdir());
const DEFAULT_OUT_DIR = path.join(EVIDENCE_ROOT, 'x4-kpi-latest');

function isStrictDescendant(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative !== '' && relative !== '..'
    && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function assertNoSymlinkOnExistingPath(target, allowedRoot) {
  let current = target;
  while (isStrictDescendant(allowedRoot, current)) {
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) {
      throw new Error(`X4 输出目录不得经过符号链接或目录联接：${current}`);
    }
    current = path.dirname(current);
  }
}

function resolveOutputDir(outDir) {
  const absoluteOut = path.resolve(ROOT, outDir || DEFAULT_OUT_DIR);
  const allowedRoot = isStrictDescendant(EVIDENCE_ROOT, absoluteOut)
    ? EVIDENCE_ROOT
    : isStrictDescendant(TEMP_ROOT, absoluteOut)
      ? TEMP_ROOT
      : null;
  if (!allowedRoot) {
    throw new Error('X4 输出目录必须严格位于 docs/V6.0/evidence 或系统临时目录的子目录内');
  }
  assertNoSymlinkOnExistingPath(absoluteOut, allowedRoot);
  return absoluteOut;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out-dir' && argv[i + 1]) args.outDir = argv[++i];
  }
  return args;
}

function environment() {
  return {
    platform: `${os.platform()} ${os.release()} ${os.arch()}`,
    node: process.version,
    cpu: `${os.cpus().length} x ${os.cpus()[0] ? os.cpus()[0].model : 'unknown'}`,
    total_memory_gb: Math.round(os.totalmem() / 1024 / 1024 / 1024),
  };
}

function requireGenerator() {
  // verify 先运行 tsc；这里故意只消费编译产物，保证与实际 CLI 同一条路径。
  return require(path.join(ROOT, 'dist', 'tools', 'data-factory', 'generate'));
}

function measuredWave(wave, scenarioFile, label, outDir) {
  const df = requireGenerator();
  const scenarioPath = path.join(ROOT, 'src', 'tools', 'data-factory', 'scenarios', scenarioFile);
  const started = performance.now();
  const result = df.generate({ scenarioPath, outDir });
  const elapsedMs = Math.round(performance.now() - started);
  const manifestPath = path.join(result.outPath, 'manifest.json');
  const ledgerPath = path.join(result.outPath, 'truth', 'ledger.json');
  if (!fs.existsSync(manifestPath) || !fs.existsSync(ledgerPath)) throw new Error(`${wave} 未产出 manifest/TruthLedger`);
  if (result.ledger.mass_balance.max_abs_cycle_residual >= 1e-9) throw new Error(`${wave} 守恒未闭合`);
  return {
    wave,
    status: 'MEASURED_AUTOMATION_ONLY',
    engineering_closure: label,
    scenario_file: `src/tools/data-factory/scenarios/${scenarioFile}`,
    dataset_id: result.datasetId,
    dataset_sha256: result.datasetSha256,
    elapsed_ms: elapsedMs,
    elapsed_minutes: Number((elapsedMs / 60000).toFixed(4)),
    automation_assistance_events: 0,
    human_completion_minutes: null,
    human_assistance_count: null,
    verification: {
      manifest_exists: true,
      truth_ledger_exists: true,
      max_abs_mass_balance_residual: result.ledger.mass_balance.max_abs_cycle_residual,
      cycle_count: result.pipeline.cycles.length,
    },
    limitation: '仅为数据工厂生成、真值账和守恒校验的自动化工程耗时；未覆盖人工导入、例外处置、审批、系统外执行或现场复盘。',
  };
}

function unavailableWave(wave, reason) {
  return {
    wave,
    status: 'EVIDENCE_GAP',
    engineering_closure: null,
    scenario_file: null,
    dataset_id: null,
    dataset_sha256: null,
    elapsed_ms: null,
    elapsed_minutes: null,
    automation_assistance_events: null,
    human_completion_minutes: null,
    human_assistance_count: null,
    verification: null,
    limitation: reason,
  };
}

function makeReport(outDir) {
  const generatedAt = new Date().toISOString();
  const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v60-x4-measure-'));
  let waves;
  try {
    waves = [
      unavailableWave('Wave 0', '本 Wave 是运行边界/退役迁移验收，当前没有与其同义的数据工厂标准场景；不得编造分钟数。'),
      measuredWave('Wave 1', 'minimal-3node.json', '标准场景生成 → manifest/TruthLedger/守恒闭合校验', runRoot),
      measuredWave('Wave 2', 'needle-coke.json', '标准离线文件全套生成 → TruthLedger 批次血缘/守恒工程闭合', runRoot),
      measuredWave('Wave 3', 'needle-coke.json', '可复算输入数据集生成 → 文件指纹与真值账工程闭合', runRoot),
      measuredWave('Wave 4', 'defects-showcase.json', '病理标准场景生成 → 注入真值账/守恒闭合工程校验', runRoot),
      unavailableWave('Wave 5', 'Wave 5 的人工审批、系统外执行和真实结果回录必须由现场人员完成；P1 工装虽可回归，但并非数据工厂标准场景，也不能替代人工 KPI。'),
    ];
  } finally {
    fs.rmSync(runRoot, { recursive: true, force: true });
  }
  return {
    schema_version: 1,
    task: 'V6.0 X4 KPI 实测',
    generated_at: generatedAt,
    measurement_kind: 'AUTOMATION_ENGINEERING_CLOSURE',
    environment: environment(),
    accounting_boundary: {
      automation_elapsed: '从调用数据工厂 generate() 到 manifest/TruthLedger/守恒断言完成的墙钟时间。',
      automation_assistance_events: '脚本运行期间请求人工输入、人工确认或人工介入的次数；本工装为 0。',
      human_kpi: '人工完成一次闭环的分钟数和人工求助次数必须在受控人工验收中单独计时/记录；本报告一律为 null，不能由自动化结果推导。',
    },
    waves,
    final_evidence_boundary: '合成数据仅证明软件可靠性。它不满足 V6.0 最终正式证据/外部试点门槛，尤其不能补足真实批次、时间跨度、原料/工况与目标标签的 Data Readiness Gate。',
  };
}

function validateReport(report) {
  if (report.schema_version !== 1 || report.measurement_kind !== 'AUTOMATION_ENGINEERING_CLOSURE') throw new Error('X4 报告头不合法');
  if (!Array.isArray(report.waves) || report.waves.length !== 6) throw new Error('X4 报告必须覆盖 Wave 0–5');
  for (const item of report.waves) {
    if (!/^Wave [0-5]$/.test(item.wave)) throw new Error(`非法 Wave：${item.wave}`);
    if (item.status === 'MEASURED_AUTOMATION_ONLY') {
      if (!Number.isFinite(item.elapsed_ms) || item.elapsed_ms < 0) throw new Error(`${item.wave} 自动化耗时不合法`);
      if (item.automation_assistance_events !== 0) throw new Error(`${item.wave} 自动化求助次数必须明确为 0`);
      if (item.human_completion_minutes !== null || item.human_assistance_count !== null) throw new Error(`${item.wave} 禁止用自动化结果填充人工 KPI`);
    } else if (item.status !== 'EVIDENCE_GAP') throw new Error(`${item.wave} 状态不合法`);
  }
  return true;
}

function run(outDir) {
  const absoluteOut = resolveOutputDir(outDir);
  fs.rmSync(absoluteOut, { recursive: true, force: true });
  fs.mkdirSync(absoluteOut, { recursive: true });
  const report = makeReport(absoluteOut);
  validateReport(report);
  const reportPath = path.join(absoluteOut, 'x4-kpi-automation.json');
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`X4 KPI 自动化实测完成：${reportPath}`);
  for (const item of report.waves) console.log(`${item.wave}: ${item.status}${item.elapsed_ms === null ? '' : ` ${item.elapsed_ms} ms`}`);
  return { report, reportPath };
}

module.exports = { makeReport, validateReport, resolveOutputDir, run };

if (require.main === module) {
  try { run(parseArgs(process.argv.slice(2)).outDir); } catch (error) { console.error('[v60-x4-kpi-measure] failed:', error); process.exit(1); }
}
