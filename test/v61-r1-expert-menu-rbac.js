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
assert(/isAdmin && _dgAdvancedMode \?[\s\S]{0,500}_dgTabBtn\('onboarding'/.test(src),
  '高级页签必须同时要求 admin 与展开状态');
assert(/window\.dgShowAdvanced = function\(\)[\s\S]{0,260}if \(!_dgIsAdmin\(\)\)[\s\S]{0,180}_dgActiveTab = 'pipeline'/.test(src),
  '非 admin 直接调用展开 action 时必须安全回退流水线');
assert(/window\.dgToggleAdvanced = function\(\)[\s\S]{0,260}if \(!_dgIsAdmin\(\)\)[\s\S]{0,180}_dgActiveTab = 'pipeline'/.test(src),
  '非 admin 直接调用切换 action 时必须安全回退流水线');
// R51：旧全局映射、化验页签已撤回；正式配置改走 onboarding，化验改走导入流水线。
// 直接执行真实接入页路由，不以函数签名或是否抽取了白名单辅助函数来猜权限。
const ctx = { currentUserInfo: {role:'admin'}, gwRegisterActions() {}, getPageContentEl: () => null };
ctx.window = ctx;
require('vm').runInNewContext(src, ctx);
const advanced = ['onboarding', 'import', 'browse', 'quality', 'steady', 'violation', 'pairing'];
assert.deepStrictEqual(Array.from(ctx.DG_ADVANCED_TABS).sort(), [...advanced].sort());
const adminMenu = src.match(/isAdmin && _dgAdvancedMode \?([\s\S]*?)\s*:\s*''\)/);
assert(adminMenu, '管理员高级数据工具须有独立展开区');
for (const tab of advanced) {
  assert(adminMenu[1].includes("_dgTabBtn('" + tab + "'"), '高级区缺少 ' + tab);
  ctx.currentUserInfo = {role:'admin'};
  ctx._dgAdvancedMode = false;
  ctx.dgSwitchTab(tab);
  assert.strictEqual(ctx._dgActiveTab, tab);
  assert.strictEqual(ctx._dgAdvancedMode, true);
  ctx.currentUserInfo = {role:'operator'};
  for (const restoring of [false, true]) {
    ctx.dgSwitchTab(tab, restoring);
    assert.strictEqual(ctx._dgActiveTab, 'pipeline', '普通用户不可直达或恢复高级页签 ' + tab);
  }
}
for (const role of ['admin','operator']) {
  ctx.currentUserInfo = {role};
  for (const tab of ['lab','mapping','unregistered']) {
    assert(!src.includes("_dgTabBtn('" + tab + "'"));
    ctx.dgSwitchTab(tab);
    assert.strictEqual(ctx._dgActiveTab, 'pipeline');
    assert.strictEqual(ctx._dgPipelineView, 'operator');
  }
}
ctx.currentUserInfo = { role:'operator' };
ctx.dgSwitchTab('mapping-proposals');
assert.strictEqual(ctx._dgActiveTab, 'mapping-proposals', '普通用户保留权限范围内的映射提议');
assert(src.includes("!isAdmin ? _dgTabBtn('mapping-proposals'"));

assert(!/t\('专家工具'\)|t\('收起专家工具'\)/.test(src),
  '面向用户的旧“专家工具”入口文案必须改为“高级数据工具”');

console.log('V6.1 R1 expert menu RBAC checks passed');
