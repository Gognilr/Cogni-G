/* V6.1 R1：数据接入页内高级工具按角色分层。
 * 本专项锁定渲染层可见性与直接 action 的 fail-closed；服务端 Capability Token /
 * requireAdmin 仍由既有安全专项覆盖，不能由隐藏按钮替代。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const file = path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js');
const src = fs.readFileSync(file, 'utf8');

assert(/function _dgIsAdmin\(\)[\s\S]{0,180}currentUserInfo[\s\S]{0,100}role === 'admin'/.test(src),
  '数据接入高级工具必须从当前登录态显式判定 admin');
assert(/isAdmin \? '<button[\s\S]{0,500}高级数据工具/.test(src),
  '只有 admin 才能看到“高级数据工具”入口');
assert(/isAdmin && _dgAdvancedMode \?[\s\S]{0,500}_dgTabBtn\('mapping'/.test(src),
  '高级页签必须同时要求 admin 与展开状态');
assert(/window\.dgShowAdvanced = function\(\)[\s\S]{0,260}if \(!_dgIsAdmin\(\)\)[\s\S]{0,180}_dgActiveTab = 'pipeline'/.test(src),
  '非 admin 直接调用展开 action 时必须安全回退流水线');
assert(/window\.dgToggleAdvanced = function\(\)[\s\S]{0,260}if \(!_dgIsAdmin\(\)\)[\s\S]{0,180}_dgActiveTab = 'pipeline'/.test(src),
  '非 admin 直接调用切换 action 时必须安全回退流水线');
assert(/window\.dgSwitchTab = function \(key\)[\s\S]{0,180}!_dgIsAdmin\(\)[\s\S]{0,100}DG_BASIC_TABS\.indexOf\(key\)[\s\S]{0,80}key = 'pipeline'/.test(src),
  '非 admin 直达高级页签时必须安全回退流水线');

for (const tab of ['onboarding', 'import', 'mapping', 'browse', 'quality', 'steady', 'violation', 'lab', 'pairing']) {
  assert(new RegExp(`_dgTabBtn\\('${tab}'`).test(src), `管理员高级数据工具不得丢失 ${tab} 入口`);
}

assert(!/t\('专家工具'\)|t\('收起专家工具'\)/.test(src),
  '面向用户的旧“专家工具”入口文案必须改为“高级数据工具”');

console.log('V6.1 R1 expert menu RBAC checks passed');
