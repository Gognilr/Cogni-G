#!/usr/bin/env node
/**
 * test-exit-code-census.js（Electron 测试段"假绿"防回潮门）
 *
 * 背景（2026-07-18 实测确认，勿凭直觉改判定）：
 *   Electron 下 `app.quit()` **会吞掉 `process.exitCode`**。三组最小复现：
 *     ① app.quit() 后设 process.exitCode = 1  → 进程 exit 0  ❌
 *     ② 先设 process.exitCode = 1 再 app.quit() → 进程 exit 0  ❌
 *     ③ app.exit(1)                            → 进程 exit 1  ✅
 *   即：electron 测试段若靠 `process.exitCode` 传递失败，断言失败会打印 AssertionError
 *   却仍以 exit 0 收场，`npm run verify` 照常放行 —— 测试段形同虚设。
 *
 * 该缺陷曾真实存在于 v57-s5-local-protection / v57-t3-fault-injection /
 * v57-w6-integrity-repair 三个**安全关键**段（均在 verify 链内），由 P2-1 补测时的
 * 变异检验意外暴露。
 *
 * 判定分两层（与仓库既有「硬失败 vs 报告-only」惯例一致）：
 *   🔴 硬失败 A：electron 测试文件赋值了 `process.exitCode`，却没有硬退出兜底 ——
 *      这就是被实测证实会静默吞码的写法。
 *   🔴 硬失败 B：**在 verify 链中**的 electron 测试文件完全没有硬退出 ——
 *      失败无法传出，等于没有门。
 *   ℹ 报告-only：verify 链**之外**的 electron 测试文件缺退出机制。
 *
 * ── 2026-08-17 两处修正（V6.5 R32），都属于「门守实现不守能力」──
 *
 * ① 硬退出的判定改为**跟着绑定走**，不再匹配字面量 `app.exit(`。
 *    旧写法是 `/\bapp\.exit\s*\(/`，于是把
 *      `const electronApp = typeof m === 'string' ? null : m.app; … electronApp.exit(1)`
 *    这种**行为完全正确**的写法判成缺陷（V6.5 R23/R24 实测断言失败确实 exit 1，
 *    却让完整 verify 变红）。门守的是"变量叫不叫 app"，不是"失败会不会落红"。
 *    现在先解析出所有绑定到 electron `app` 的标识符，再找它们的 `.exit(`。
 *
 * ② `inVerifyChain` 此前**恒为 false，规则 B 从未触发过**。
 *    它从 `verify` 展开脚本依赖，而 `verify` 就是 `node scripts/verify-runner.js`
 *    一句、不含任何 `npm run`，展开结果长 30 字符 —— 于是"在 verify 链内却没有
 *    硬退出"这条本门的主职判据是死代码，所有缺退出机制的文件都落到报告-only。
 *    真实入口是 `verify:body`（verify-runner 经 verify-body-launcher 启动它）。
 *    已改为从两个入口并集展开，并加了**链路可见性自检**：展开结果若少于
 *    MIN_CHAIN_REFS 个 `npm run` 引用，直接判门失效并 exit 1，避免再次静默失明。
 *
 * 用法：
 *   node scripts/test-exit-code-census.js
 *   node scripts/test-exit-code-census.js --self-test   （双向反例，验证本门的判别力）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEST_DIR = path.join(ROOT, 'test');

/** verify 的真实展开入口。`verify` 本身是 runner，不含 npm run，单独展开必然全假阴性。 */
const VERIFY_ENTRIES = ['verify', 'verify:body'];
/** 链路可见性下限：低于此值说明展开又瞎了（结构性防复发，不是可调参数）。 */
const MIN_CHAIN_REFS = 50;

/** 剥注释，避免注释里的示例代码被计入判定（inline-handler-census.js 同款教训）。 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

// ───────────────────────── 能力判定：解析绑定到 electron app 的标识符 ─────────────────────────

const ELECTRON_REQUIRE = String.raw`require\(\s*['"]electron['"]\s*\)`;

/**
 * 找出该源码中所有指向 Electron `app` 的标识符。
 *
 * 覆盖四种绑定写法（仓库内实际出现过的全部形态）：
 *   ① const { app } = require('electron')
 *   ② const { app: electronApp } = require('electron')        —— 解构改名
 *   ③ const app = require('electron').app
 *   ④ const m = require('electron'); const electronApp = <含 m.app 的表达式>
 *      （R23/R24 用的就是 ④：typeof m === 'string' ? null : m.app）
 */
function resolveAppBindings(src) {
  const appIdents = new Set();

  // 注意：以下模式一律**不要求** const/let/var 紧邻在标识符前面。仓库里存在
  // `const a=require('assert'),{app}=require('electron');` 这种逗号声明列表，
  // 若要求关键字紧邻会漏掉后续声明符（2026-08-17 实测在 v60-c3a 上假阴性）。

  // ① / ②：从 require('electron') 解构出 app（含 { app: 别名 }）
  const destructureRe = new RegExp(String.raw`\{([^}]*)\}\s*=\s*${ELECTRON_REQUIRE}`, 'g');
  for (const match of src.matchAll(destructureRe)) {
    for (const part of match[1].split(',')) {
      const [key, alias] = part.split(':').map(piece => piece.trim());
      if (key === 'app') appIdents.add(alias || key);
    }
  }

  // ③：x = require('electron').app
  const directRe = new RegExp(String.raw`\b(\w+)\s*=\s*${ELECTRON_REQUIRE}\s*\.\s*app\b`, 'g');
  for (const match of src.matchAll(directRe)) appIdents.add(match[1]);

  // ④：先收集 electron 模块绑定，再找任何从 <模块>.app 派生出来的标识符。
  //    右侧允许跨行（三元兜底常写成多行），只以 `;` 收边并设长度上限防跑飞。
  const moduleIdents = new Set();
  const moduleRe = new RegExp(String.raw`\b(\w+)\s*=\s*${ELECTRON_REQUIRE}`, 'g');
  for (const match of src.matchAll(moduleRe)) moduleIdents.add(match[1]);
  if (moduleIdents.size > 0) {
    const modulePattern = [...moduleIdents].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const derivedRe = new RegExp(
      String.raw`\b(\w+)\s*=\s*[^;]{0,400}?\b(?:${modulePattern})\s*\.\s*app\b`, 'g',
    );
    for (const match of src.matchAll(derivedRe)) appIdents.add(match[1]);
  }

  return appIdents;
}

/**
 * 该文件在断言失败时能不能把非零退出码传出去。
 * 判据是"存在一条硬退出路径"，与变量叫什么名字无关。
 */
function hasHardExit(src) {
  if (/\bprocess\.exit\s*\(/.test(src)) return true;
  for (const ident of resolveAppBindings(src)) {
    const escaped = ident.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(String.raw`\b${escaped}\s*\.\s*exit\s*\(`).test(src)) return true;
  }
  return false;
}

function isElectronSegment(src) {
  return new RegExp(ELECTRON_REQUIRE).test(src);
}

function usesExitCode(src) {
  return /\bprocess\.exitCode\b/.test(src);
}

/** 单文件判定，供正式扫描与 --self-test 共用同一实现。 */
function classify(rawSource, { inChain }) {
  const src = stripComments(rawSource);
  if (!isElectronSegment(src)) return 'not-electron';   // 普通 node 脚本，exitCode 正常生效
  const hard = hasHardExit(src);
  if (usesExitCode(src) && !hard) return 'rule-a';
  if (!hard && inChain) return 'rule-b';
  if (!hard) return 'report-only';
  return 'ok';
}

// ───────────────────────────────── verify 链可见性 ─────────────────────────────────

const packageScripts = require(path.join(ROOT, 'package.json')).scripts || {};

function expandScript(name, seen) {
  if (seen.has(name)) return '';
  seen.add(name);
  const body = packageScripts[name] || '';
  const nested = [];
  const re = /\bnpm run ([\w:-]+)/g;
  let match;
  while ((match = re.exec(body)) !== null) nested.push(expandScript(match[1], seen));
  return `${body} ${nested.join(' ')}`;
}

function buildVerifyChain() {
  const seen = new Set();
  const expanded = VERIFY_ENTRIES.map(entry => expandScript(entry, seen)).join(' ');
  const refs = (expanded.match(/\bnpm run [\w:-]+/g) || []).length;
  return { expanded, refs, scripts: seen };
}

/** 该测试文件是否被 verify 链直接或经 npm script 间接执行。 */
function makeInVerifyChain(chain) {
  return function inVerifyChain(basename) {
    const stem = basename.replace(/\.js$/, '');
    if (chain.expanded.includes(basename)) return true;
    return chain.expanded.includes(`test:${stem}`);
  };
}

// ───────────────────────────────────── 自检 ─────────────────────────────────────

const SELF_TEST_CASES = [
  {
    name: 'app.quit() + process.exitCode（实测会吞码）',
    expect: 'rule-a',
    source: `const { app } = require('electron');
      main().catch(e => { console.error(e); process.exitCode = 1; app.quit(); });`,
  },
  {
    name: '改名后仍吞码：electronApp.quit() + process.exitCode',
    expect: 'rule-a',
    source: `const electronModule = require('electron');
      const electronApp = typeof electronModule === 'string' ? null : electronModule.app;
      main().catch(e => { process.exitCode = 1; electronApp.quit(); });`,
  },
  {
    name: '链内 electron 段完全没有硬退出（规则 B）',
    expect: 'rule-b',
    inChain: true,
    source: `const { app } = require('electron');
      app.whenReady().then(() => { runAssertions(); app.quit(); });`,
  },
  {
    name: '标准写法 app.exit(1)',
    expect: 'ok',
    source: `const { app } = require('electron');
      main().catch(e => { console.error(e); app.exit(1); });`,
  },
  {
    name: '改名但行为正确：electronApp.exit(1)（R23/R24 的写法，必须放行）',
    expect: 'ok',
    source: `const electronModule = require('electron');
      const electronApp = typeof electronModule === 'string' ? null : electronModule.app;
      main().then(() => { if (electronApp) electronApp.exit(0); })
        .catch(e => { if (electronApp) electronApp.exit(1); else process.exitCode = 1; });`,
  },
  {
    name: '解构改名：const { app: gwApp } = require(electron)，gwApp.exit(1)',
    expect: 'ok',
    source: `const { app: gwApp, BrowserWindow } = require('electron');
      main().catch(() => gwApp.exit(1));`,
  },
  {
    name: '逗号声明列表：const a=require(assert),{app}=require(electron)（v60-c3a 的写法）',
    expect: 'ok',
    source: `const assert=require('assert'),path=require('path'),{app}=require('electron');
      app.whenReady().then(main).catch(e=>{console.error(e);app.exit(1)});`,
  },
  {
    name: '跨行三元派生：const app = m && typeof m === object ? m.app : null',
    expect: 'ok',
    source: `const electronModule = require('electron');
      const app = electronModule && typeof electronModule === 'object'
        ? electronModule.app
        : null;
      run().catch(() => { process.exitCode = 1; }).finally(() => { if (app) app.exit(0); });`,
  },
  {
    name: '非 electron 段不参与判定',
    expect: 'not-electron',
    source: `const assert = require('assert');
      main().catch(() => { process.exitCode = 1; });`,
  },
];

function runSelfTest() {
  const failures = [];
  for (const testCase of SELF_TEST_CASES) {
    const actual = classify(testCase.source, { inChain: Boolean(testCase.inChain) });
    if (actual !== testCase.expect) {
      failures.push(`  · ${testCase.name}：期望 ${testCase.expect}，实得 ${actual}`);
    }
  }

  // 链路可见性也纳入自检：展开必须真的看得见门，否则规则 B 又是死代码。
  const chain = buildVerifyChain();
  if (chain.refs < MIN_CHAIN_REFS) {
    failures.push(`  · verify 链展开只找到 ${chain.refs} 个 npm run 引用（下限 ${MIN_CHAIN_REFS}）——展开入口失效，规则 B 会变成死代码`);
  }

  if (failures.length > 0) {
    console.error('✗ test-exit-code-census 自检失败：');
    console.error(failures.join('\n'));
    process.exit(1);
  }
  console.log(`✓ test-exit-code-census 自检通过：${SELF_TEST_CASES.length} 条双向反例（吞码写法必被报出、改名但正确的必被放行），verify 链展开可见 ${chain.refs} 个门`);
}

// ───────────────────────────────────── 主流程 ─────────────────────────────────────

function main() {
  const chain = buildVerifyChain();
  if (chain.refs < MIN_CHAIN_REFS) {
    console.error(`✗ verify 链展开只找到 ${chain.refs} 个 npm run 引用（下限 ${MIN_CHAIN_REFS}）。`);
    console.error('  规则 B（链内 electron 段缺硬退出）会因此恒不触发。请检查 VERIFY_ENTRIES 是否仍是真实入口。');
    process.exit(1);
  }
  const inVerifyChain = makeInVerifyChain(chain);

  const hardFailures = [];
  const reportOnly = [];

  for (const entry of fs.readdirSync(TEST_DIR)) {
    if (!entry.endsWith('.js')) continue;
    const raw = fs.readFileSync(path.join(TEST_DIR, entry), 'utf8');
    const verdict = classify(raw, { inChain: inVerifyChain(entry) });
    if (verdict === 'rule-a') {
      hardFailures.push(`  · test/${entry}：electron 段用 process.exitCode 传递失败，但没有任何硬退出路径 —— app.quit() 会吞掉退出码，断言失败仍 exit 0（规则 A）`);
    } else if (verdict === 'rule-b') {
      hardFailures.push(`  · test/${entry}：在 verify 链中却没有硬退出路径，失败无法传出（规则 B）`);
    } else if (verdict === 'report-only') {
      reportOnly.push(`  · test/${entry}（不在 verify 链，仅报告）`);
    }
  }

  if (reportOnly.length > 0) {
    console.log(`ℹ ${reportOnly.length} 个 electron 测试段缺失败退出机制，但不在 verify 链内，不 gate（报告-only）：`);
    console.log(reportOnly.join('\n'));
  }

  if (hardFailures.length > 0) {
    console.error(`✗ 发现 ${hardFailures.length} 处 electron 测试段退出码缺陷：`);
    console.error(hardFailures.join('\n'));
    console.error('  修法：catch 收尾一律用 app.exit(1)（变量名不限，本门跟绑定走），不要用 app.quit() + process.exitCode（Electron 下前者吞掉后者，2026-07-18 实测）。');
    process.exit(1);
  }

  console.log(`✓ test-exit-code-census 通过：electron 测试段失败退出码均可正确传出（verify 链展开可见 ${chain.refs} 个门）`);
  process.exit(0);
}

if (process.argv.includes('--self-test')) runSelfTest();
else main();
