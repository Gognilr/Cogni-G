'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const p0b = fs.readFileSync(path.join(root, 'test', 'p0b-safe-xlsx.js'), 'utf8');
const gate = fs.readFileSync(path.join(root, 'scripts', 'windows-reparse-gate.js'), 'utf8');

assert(p0b.includes("COGNIG_REQUIRE_WINDOWS_REPARSE_FIXTURE === '1'"), '严格门必须由显式环境变量启用');
assert(p0b.includes("reparseState.executed.includes('directory-junction')"), 'Windows 严格门必须要求真实 junction 夹具已执行');
assert(p0b.includes('status=BLOCKED decision=NO-GO'), '权限不足必须输出结构化 BLOCKED/NO-GO');
assert(p0b.includes('error instanceof ReparseGateBlockedError ? 2 : 1'), 'blocked 与安全断言失败必须使用不同退出码');
assert(gate.includes("COGNIG_REQUIRE_WINDOWS_REPARSE_FIXTURE: '1'"), '独立入口必须强制启用严格模式');
assert(gate.includes("child.status === 2"), '独立入口必须保留 blocked 退出语义');
assert(gate.includes('status=FAIL reason=security_fixture_failed'), '真实安全反例失败不得伪装成 runner blocked');

console.log('V6.3 Q1 Windows reparse gate contract tests passed');
