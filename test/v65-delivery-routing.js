/**
 * V6.5 heavy/R6 显式交付路径的静态契约。
 *
 * 两层：
 *   ① 编排层：`verify:v65-delivery` 必须存在且固定 build → heavy → R6；常规
 *      `verify:body` 不得吞入分钟级 heavy / 需要外部路径的 R6。
 *   ② 子门层（V6.5 R31 新增）：R22~R26 这些门的真实调用点在
 *      `test/v65-r6-field-artifact.js` 的函数体里，**不经 npm script**——
 *      `test:v65-r22-org-diversity` 之类的入口只是人工聚焦用，不在任何链上。
 *      在补这一层之前，删掉 R6 里任一 `runSpawnedGate` 调用，R6 仍然 exit 0，
 *      没有任何门会发现。这里逐门断言"spawn + 退出码断言 + 收据令牌"三件齐全。
 *
 * 用法：
 *   node test/v65-delivery-routing.js
 *   node test/v65-delivery-routing.js --self-test   （三向变异，验证本契约的判别力）
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const R6_PATH = path.join(root, 'test', 'v65-r6-field-artifact.js');

/**
 * R6 必须执行的子门清单。新增子门时**必须**在此登记，否则本契约会漏掉它。
 * `file` 为被 spawn 的脚本，`token` 为该门收据里的 gate 标识。
 */
const REQUIRED_SUBGATES = [
  { token: 'TC65-R7-R10-UI', file: 'v65-r7-r10-ui.js' },
  { token: 'TC65-R12-R13', file: 'v65-r12-r13.js' },
  { token: 'TC65-R15-R16', file: 'v65-r15-r16.js' },
  { token: 'TC65-R18-R19', file: 'v65-r18-r19.js' },
  { token: 'TC65-EVIDENCE-LIVENESS', file: 'v65-r18-r19.js' },
  { token: 'TC65-EVIDENCE-PANEL', file: 'v65-r18-r19.js' },
  { token: 'TC65-EVIDENCE-CHAIN-REAL', file: 'v65-r23-evidence-chain.js' },
  { token: 'TC65-ORG-DIVERSITY', file: 'v65-r22-org-diversity.js' },
  { token: 'TC65-WORKFLOW-BUSINESS-TIME', file: 'v65-r25-workflow-business-time.js' },
  { token: 'TC65-QUALITY-VARIANCE', file: 'v65-r24-quality-variance.js' },
  { token: 'TC65-RECOMMENDATION-UNIT-COHERENCE', file: 'v65-r27-unit-coherence.js' },
  { token: 'TC65-MECHANISM-HAS-DATA', file: 'v65-r30-mechanism-has-data.js' },
  { token: 'TC65-DEGENERACY-SCAN', file: 'v65-degeneracy-scan.js' },
];

/**
 * 逐门检查 R6 源码：spawn 了这个文件、断言了它的退出码、断言了它的收据令牌。
 *
 * 退出码那一条按**变量名**串起来，而不是数一数有几个 `assert.strictEqual`：
 * 先从 `const <var> = await run…Gate(` 找到承接调用的变量，再要求同一变量上
 * 存在 `.code, 0` 断言。这样"保留了 spawn 但删掉退出码断言"会被抓到。
 */
function auditSubgates(source) {
  const problems = [];
  for (const { token, file } of REQUIRED_SUBGATES) {
    if (!source.includes(`'${file}'`)) {
      problems.push(`子门 ${token} 的脚本 ${file} 未被 R6 调用`);
      continue;
    }
    const tokenIndex = source.indexOf(`result.gate === '${token}'`);
    if (tokenIndex < 0) {
      problems.push(`子门 ${token} 缺少收据令牌断言（result.gate === '${token}'）`);
      continue;
    }
    // 收据断言之前最近的那个 `const <var> = await run…(` 即承接该门的变量
    const before = source.slice(0, tokenIndex);
    const holders = [...before.matchAll(/const\s+(\w+)\s*=\s*await\s+run\w*\(/g)];
    const holder = holders.length > 0 ? holders[holders.length - 1][1] : null;
    if (!holder) {
      problems.push(`子门 ${token} 的收据断言前找不到承接调用的变量`);
      continue;
    }
    const exitAssertion = new RegExp(String.raw`assert\.strictEqual\(\s*${holder}\.code\s*,\s*0`);
    if (!exitAssertion.test(source)) {
      problems.push(`子门 ${token} 只断言了收据、没有断言退出码（缺 assert.strictEqual(${holder}.code, 0)）`);
    }
  }
  return problems;
}

function auditOrchestration() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const deliveryScript = fs.readFileSync(path.join(root, 'scripts', 'v65-delivery-gate.js'), 'utf8');
  const verifyBody = String(pkg.scripts['verify:body'] || '');
  const nightly = String(pkg.scripts['verify:nightly'] || '');

  assert.strictEqual(pkg.scripts['verify:v65-delivery'], 'node scripts/v65-delivery-gate.js',
    'V6.5 交付重门必须有显式编排入口');
  for (const required of ['runNpm(\'build\')', "runNpm('test:v65-heavy')", "runNpm('test:v65-r6-field-artifact'", '--db-path', '--backup-dir']) {
    assert.ok(deliveryScript.includes(required), `交付编排器缺少：${required}`);
  }
  assert.ok(nightly.includes('npm run test:v65-heavy'), 'nightly 必须保留 heavy 覆盖');
  assert.ok(!verifyBody.includes('test:v65-heavy'), '普通 verify:body 不应吞入分钟级 heavy');
  assert.ok(!verifyBody.includes('test:v65-r6-field-artifact'), '普通 verify:body 不应调用要求外部路径的 R6');
}

// ───────────────────────────────────── 自检 ─────────────────────────────────────

/** 三向变异：每种删法都必须让 auditSubgates 报出问题，否则本契约没有判别力。 */
function runSelfTest() {
  const source = fs.readFileSync(R6_PATH, 'utf8');
  const baseline = auditSubgates(source);
  assert.deepStrictEqual(baseline, [], `自检基线不干净：${baseline.join('；')}`);

  const mutations = [
    {
      name: '删掉 R22 的 spawn 调用',
      apply: (src) => src.replace(/'v65-r22-org-diversity\.js'/g, "'v65-r22-REMOVED.js'"),
    },
    {
      name: '删掉 R24 的退出码断言',
      apply: (src) => src.replace(
        /assert\.strictEqual\(qualityVarianceGate\.code, 0,[\s\S]*?\);/,
        '',
      ),
    },
    {
      name: '删掉 R26 的收据令牌断言',
      apply: (src) => src.replace(/result\.gate === 'TC65-DEGENERACY-SCAN'/g, "result.gate === 'SOMETHING-ELSE'"),
    },
  ];

  for (const mutation of mutations) {
    const mutated = mutation.apply(source);
    assert.notStrictEqual(mutated, source, `变异 "${mutation.name}" 没有真正改动源码（正则失配）`);
    const problems = auditSubgates(mutated);
    assert.ok(problems.length > 0, `变异 "${mutation.name}" 后契约仍通过——本门没有判别力`);
  }

  console.log(`V6.5 delivery routing self-test: PASS（${REQUIRED_SUBGATES.length} 个子门，${mutations.length} 向变异全部落红）`);
}

function main() {
  auditOrchestration();
  const problems = auditSubgates(fs.readFileSync(R6_PATH, 'utf8'));
  if (problems.length > 0) {
    console.error('✗ R6 子门接线契约不成立：');
    for (const problem of problems) console.error(`  · ${problem}`);
    console.error('  说明：R22~R27 这些门不经 npm script，唯一调用点就在 test/v65-r6-field-artifact.js；');
    console.error('        删掉那里的调用不会有任何其它门发现，故必须由本契约守住。');
    process.exit(1);
  }
  console.log(`V6.5 delivery routing contract: PASS（编排入口 + ${REQUIRED_SUBGATES.length} 个 R6 子门 spawn/退出码/收据三件齐全）`);
}

if (process.argv.includes('--self-test')) runSelfTest();
else main();
