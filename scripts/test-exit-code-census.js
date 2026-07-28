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
 * 变异检验意外暴露。修复前完整 verify 日志搜 AssertionError 命中 0，确认"网有洞但
 * 当时无物漏下"，故修复未炸出存量失败。
 *
 * 判定分两层（与仓库既有「硬失败 vs 报告-only」惯例一致）：
 *   🔴 硬失败 A：electron 测试文件赋值了 `process.exitCode`，却没有 `app.exit(` /
 *      `process.exit(` 兜底 —— 这就是被实测证实会静默吞码的写法。
 *   🔴 硬失败 B：**在 verify 链中**的 electron 测试文件完全没有 `app.exit(` /
 *      `process.exit(` —— 失败无法传出，等于没有门。
 *   ℹ 报告-only：verify 链**之外**的 electron 测试文件缺退出机制（立门时 6 个 v55/v56
 *      历史段）。它们不 gate 任何东西，报告以便日后顺手收拾，不因此让门变红。
 *
 * 用法：node scripts/test-exit-code-census.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TEST_DIR = path.join(ROOT, 'test');

/** 剥注释，避免注释里的示例代码被计入判定（inline-handler-census.js 同款教训）。 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

const packageScripts = require(path.join(ROOT, 'package.json')).scripts || {};

function expandScript(name, seen = new Set()) {
  if (seen.has(name)) return '';
  seen.add(name);
  const body = packageScripts[name] || '';
  const nested = [];
  const re = /\bnpm run ([\w:-]+)/g;
  let match;
  while ((match = re.exec(body)) !== null) nested.push(expandScript(match[1], seen));
  return `${body} ${nested.join(' ')}`;
}

const verifyScript = expandScript('verify');

/** 该测试文件是否被 verify 链直接或经 npm script 间接执行。 */
function inVerifyChain(basename) {
  const stem = basename.replace(/\.js$/, '');
  if (verifyScript.includes(basename)) return true;
  return Object.entries(packageScripts).some(([name, body]) =>
    body.includes(basename) && new RegExp(`\\b(?:npm run |)${name}\\b`).test(verifyScript) && name !== 'verify'
  ) || verifyScript.includes(`test:${stem}`);
}

const hardFailures = [];
const reportOnly = [];

for (const entry of fs.readdirSync(TEST_DIR)) {
  if (!entry.endsWith('.js')) continue;
  const raw = fs.readFileSync(path.join(TEST_DIR, entry), 'utf8');
  const src = stripComments(raw);
  if (!/require\(['"]electron['"]\)/.test(src)) continue;      // 普通 node 脚本，exitCode 正常生效

  const hasHardExit = /\bapp\.exit\s*\(|\bprocess\.exit\s*\(/.test(src);
  const usesExitCode = /\bprocess\.exitCode\b/.test(src);

  if (usesExitCode && !hasHardExit) {
    hardFailures.push(`  · test/${entry}：electron 段用 process.exitCode 传递失败，但无 app.exit()/process.exit() 兜底 —— app.quit() 会吞掉退出码，断言失败仍 exit 0（规则 A）`);
  } else if (!hasHardExit && inVerifyChain(entry)) {
    hardFailures.push(`  · test/${entry}：在 verify 链中却没有 app.exit()/process.exit()，失败无法传出（规则 B）`);
  } else if (!hasHardExit) {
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
  console.error('  修法：catch 收尾一律用 app.exit(1)，不要用 app.quit() + process.exitCode（Electron 下前者吞掉后者，2026-07-18 实测）。');
  process.exit(1);
}

console.log('✓ test-exit-code-census 通过：electron 测试段失败退出码均可正确传出');
process.exit(0);
