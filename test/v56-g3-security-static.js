'use strict';
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..');
function assert(ok, message) { if (!ok) throw new Error(message); }
const index = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
const system = fs.readFileSync(path.join(root, 'src/main/ipc/system.ts'), 'utf8');
const cases = fs.readFileSync(path.join(root, 'src/renderer/pages/page-case-review.js'), 'utf8');
assert(index.includes("base-uri 'none'") && index.includes("form-action 'none'") && index.includes("frame-ancestors 'none'"), '主窗口 CSP 未收紧 base/form/frame');
assert(system.includes("default-src \\'none\\'; style-src \\'unsafe-inline\\'; img-src data:"), '报告窗口 CSP 不应放开默认资源');
assert(system.includes('setWindowOpenHandler') && system.includes("'will-navigate'"), '报告窗口必须阻断弹窗和导航');
assert(system.includes('base|link|meta|object|embed') && system.includes('src|href|srcset'), '报告净化必须覆盖资源标签和 srcset');
assert(cases.includes('data-case-sop-action=') && cases.includes('__caseSopDelegationBound'), 'SOP 高风险动作应使用 data-action 委托');
assert(!cases.includes('onclick="caseExportSop(') && !cases.includes('onclick="caseIssueSop('), 'SOP 高风险动作不应保留内联 onclick');
console.log('V5.6 G3 CSP、报告窗口与 SOP 事件委托：通过');
