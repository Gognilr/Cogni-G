'use strict';
/**
 * 退役门入口（`npm run verify:retired`，2026-10-29）。
 *
 * 这些门已从 verify:body 摘出，原因见 docs/V6.9/测试门裁剪清单-20261029.md：
 * 它们断言的是测试文件自身的章节结构、已归档文档的文字或别的门的源码字符串，
 * 不守产品能力。文件暂不删除，需要追溯时可从这里单独跑；常规完工门不再依赖它们。
 */
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));

const RETIRED_SCRIPTS = [
  'test:v60-x3-status-tokens',
  'test:v62-list-truth',
  'test:v62-v8-docs',
  'test:v63-q1-a3s-steady-state',
  'test:v63-q1-audit-chain-qw1',
  'test:v63-q1-b1-four-orthogonal',
  'test:v63-q1-b3-six-layer-provenance',
  'test:v63-q1-c1-provenance',
  'test:v63-q1-c2-evidence-drawer',
  'test:v63-q1-collaboration-csv-backlog',
  'test:v63-q1-context-security',
  'test:v63-q1-core-foundation',
  'test:v63-q1-d1-variable-semantics',
  'test:v63-q1-dashboard-diagnostics',
  'test:v63-q1-data-factory-defects',
  'test:v63-q1-data-factory-mechanism',
  'test:v63-q1-data-factory-versioning',
  'test:v63-q1-demo-governance-license',
  'test:v63-q1-derived-evidence',
  'test:v63-q1-dvr-props-tools',
  'test:v63-q1-e1-quantity-core',
  'test:v63-q1-expression-scaleup-parsing',
  'test:v63-q1-f1-v47-migration',
  'test:v63-q1-g1-file-adapters',
  'test:v63-q1-g3c-configuration-change-set',
  'test:v63-q1-g5c-three-tier-disclosure',
  'test:v63-q1-graph-builder',
  'test:v63-q1-h1-quality-gate',
  'test:v63-q1-h2-training-admission',
  'test:v63-q1-health-industry-sandbox',
  'test:v63-q1-historian-outbound',
  'test:v63-q1-i1-reconciliation-precision',
  'test:v63-q1-industry-pack',
  'test:v63-q1-installation-license-repository',
  'test:v63-q1-k1-v50-migration',
  'test:v63-q1-mechanism-governance',
  'test:v63-q1-migration-reliability',
  'test:v63-q1-ml-namespace-capability',
  'test:v63-q1-ml-safety-offline',
  'test:v63-q1-n01-sandbox-alias',
  'test:v63-q1-n1-production-evidence',
  'test:v63-q1-o1b-outbound-provenance',
  'test:v63-q1-ownership-process-isolation',
  'test:v63-q1-page-auth-safety',
  'test:v63-q1-phase8-regression',
  'test:v63-q1-platform-safety-net',
  'test:v63-q1-presentation-safety-regression',
  'test:v63-q1-process-pack-roundtrip',
  'test:v63-q1-productization-quicksetup',
  'test:v63-q1-quality-aggregation',
  'test:v63-q1-quality-sop-diagnosis',
  'test:v63-q1-quantity-formatting',
  'test:v63-q1-retired-module-cleanup',
  'test:v63-q1-runtime-mode-a1',
  'test:v63-q1-s64-online-ml',
  'test:v63-q1-s65-s66-llm-golden-batch',
  'test:v63-q1-scaleup-risk-topology',
  'test:v63-q1-security-credibility-regression',
  'test:v63-q1-seed-lineage-demo',
  'test:v63-q1-service-authorization-ipc',
  'test:v63-q1-shell-navigation-ui',
  'test:v63-q1-simulation-feedback',
  'test:v63-q1-task-lifecycle',
  'test:v63-q1-trace-compliance',
  'test:v63-q1-two-stage-dimensionless',
  'test:v63-q1-ui-governance-static',
  'test:v63-q1-units-arbitration-historian',
  'test:v63-q1-v45-migration',
  'test:v63-q1-whatif-scaleup-ui',
  'test:v65-delivery-routing',
];

// 原本内嵌在复合脚本里、没有独立 test: 名的部分。
const RETIRED_FILES = [
  'test/v63-q1-backup-release-governance-contract.js',
  'test/v63-q1-g2-lims-adapter-contract.js',
  'test/v63-q1-windows-reparse-gate.js',
];

const files = RETIRED_SCRIPTS.map(name => {
  const cmd = pkg.scripts[name] || '';
  const m = cmd.match(/^node (test\/[\w.-]+\.js)$/);
  if (!m) throw new Error(`退役脚本 ${name} 不是单文件 node 命令：${cmd}`);
  return m[1];
}).concat(RETIRED_FILES);

const failed = [];
for (const file of files) {
  const res = spawnSync(process.execPath, [path.join(ROOT, file)], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) failed.push(`${file}（exit ${res.status}）`);
}
console.log(`退役门 ${files.length} 个：通过 ${files.length - failed.length}，失败 ${failed.length}`);
for (const f of failed) console.log(`  FAIL ${f}`);
process.exit(failed.length ? 1 : 0);
