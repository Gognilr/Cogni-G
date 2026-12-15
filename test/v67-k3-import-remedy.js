'use strict';
/**
 * TC67-K3-IMPORT-REMEDY · 导入阻断必须给出解除路径（契约门）
 *
 * ── 背景 ───────────────────────────────────────────────────────────────────
 * 首客验收实测：同一份 DCS 文件反复导入，阻断原因三次演进——
 *   未命中来源档案 → 候选不唯一 → 缺表头强指纹——
 * 每条文案都**精确说明了缺什么，却没有一条说去哪补**，而正确入口藏在默认收起的
 * 「高级数据工具」里。执行方首次都误判成"逐条点 31 次提交管理员处理"，真实用户
 * 更可能直接放弃。本门守住三件事：
 *
 *   ① 阻断处必须给解除路径，且按 `reason.code` 判断（不得匹配中文文案）；
 *   ② 跨 tab 跳转必须同时展开高级工具，否则"内容换了、顶部找不到自己在哪"；
 *   ③ 不得再用「已记录/等待处理」这类完成态文案描述一个只存在于本次会话的本地标记。
 *
 * 为什么按 code 不按文案：中文文案随时会改，靠 `indexOf('没有命中')` 之类的写法
 * 迟早在某次文案微调后**悄悄失效且无人察觉**——本仓库已有同类教训。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const C = { reset: '\x1b[0m', bold: '\x1b[1m', green: '\x1b[32m', red: '\x1b[31m', gray: '\x1b[90m' };
const failures = [];
let checks = 0;
function ok(m) { checks++; console.log(`  ${C.green}✓${C.reset} ${C.gray}${m}${C.reset}`); }
function bad(m) { checks++; failures.push(m); console.log(`  ${C.red}✗ ${m}${C.reset}`); }
function assert(c, m) { c ? ok(m) : bad(m); }

const panel = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/data-gateway/operator-import-panel.js'), 'utf8');
const gateway = fs.readFileSync(path.join(ROOT, 'src/renderer/pages/page-data-gateway.js'), 'utf8');
const en = fs.readFileSync(path.join(ROOT, 'src/renderer/locales/en.js'), 'utf8');
const svc = fs.readFileSync(path.join(ROOT, 'src/services/automatic-mapping-decision-service.ts'), 'utf8');

console.log(`${C.bold}TC67-K3-IMPORT-REMEDY · 导入阻断解除路径${C.reset}`);

// ── 1. 解除路径存在，且按 reason.code 判断 ─────────────────────────────────
assert(/function _remedyHtml\s*\(/.test(panel), 'K3-1 阻断解除路径渲染函数 _remedyHtml 存在');
assert(/d\.reason\.code/.test(panel), 'K3-2 按 reason.code 取判据（而非匹配中文文案）');

// 判据用到的 code 必须真实存在于服务端枚举——写错一个字母就永远不会命中。
{
  const used = [...panel.matchAll(/codes\.([A-Z_]{4,})/g)].map((m) => m[1]);
  const uniq = [...new Set(used)];
  assert(uniq.length >= 4, `K3-3 至少覆盖 4 类阻断原因（实测 ${uniq.length} 类：${uniq.join(', ')}）`);
  const bogus = uniq.filter((code) => !svc.includes(code));
  assert(bogus.length === 0,
    `K3-4 使用的 reason code 必须存在于服务端枚举（不存在的：${bogus.join(', ') || '无'}）`);
}

// ── 2. 只在「已阻断」段给路径，「需确认」段不给 ────────────────────────────
assert(/showCandidates \? '' : _remedyHtml\(decisions\)/.test(panel),
  'K3-5 解除路径只在已阻断段渲染（需确认段本就能原地处理，不该被甩去别的 tab）');

// ── 3. 跨 tab 跳转必须同时展开高级工具 ─────────────────────────────────────
{
  const fn = /window\.dgSwitchTab\s*=\s*function\s*\(key(?:,\s*restoring)?\)\s*\{([\s\S]*?)\r?\n\};/.exec(gateway);
  assert(!!fn, 'K3-6 能定位 dgSwitchTab（定位不到说明结构变了，需重写本门）');
  if (fn) {
    assert(/key = _dgAllowedTab\(key\)/.test(fn[1]) && /if \(_dgIsAdmin\(\) && DG_BASIC_TABS\.indexOf\(key\) === -1\) _dgAdvancedMode = true/.test(fn[1]),
      'K3-7 切到高级 tab 时必须展开高级工具——否则内容换了而顶部 tab 条没有对应项，用户不知身在何处');
    assert(/DG_BASIC_TABS\.indexOf\(key\) === -1/.test(fn[1]),
      'K3-8 展开判据按「非基础 tab」而非写死某个 tab 名（新增高级 tab 时自动生效）');
  }
}

// ── 4. 本地标记不得使用系统完成态文案 ──────────────────────────────────────
// 该标记只存在于本次会话、不写库、管理员侧永远收不到（见 list.md J7）。
assert(!panel.includes('已记录，等待管理员处理'),
  'K3-9 不得再用「已记录，等待管理员处理」描述本地标记（承诺了不存在的系统待办）');
assert(panel.includes('已标记 · 请联系管理员处理'),
  'K3-10 改用如实表达本地性与下一步的文案');

// ── 5. 新文案必须有英文（否则英文界面漏字） ────────────────────────────────
{
  const needEn = [
    '怎么解除这些阻断', '去登记来源档案', '去保存表头模板', '去补录位号映射', '认领当前表头', '去数据源接入配置补对应',
    '（需管理员配置）', '标记待管理员处理', '已标记 · 请联系管理员处理',
  ];
  const miss = needEn.filter((k) => !en.includes(`'${k}'`));
  assert(miss.length === 0, `K3-11 新增文案均有英文词条（缺失：${miss.join('、') || '无'}）`);
}

console.log('\n' + '='.repeat(72));
if (failures.length) {
  console.log(`${C.red}${C.bold}TC67-K3-IMPORT-REMEDY 失败：${failures.length} / ${checks} 项${C.reset}`);
  failures.forEach((f, i) => console.log(`  ${C.red}${i + 1}. ${f}${C.reset}`));
  process.exit(1);
}
console.log(`${C.green}${C.bold}TC67-K3-IMPORT-REMEDY 通过：${checks} / ${checks} 项${C.reset}`);
process.exit(0);
