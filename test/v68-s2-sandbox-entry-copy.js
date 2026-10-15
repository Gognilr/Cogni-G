'use strict';

/**
 * V6.8 S2 待裁定 ②（负责人 2026-09-30「文案要改」）：R19 之后客户没有运行模式切换入口
 * （打包版固定正式模式，沙盘新库固定演示模式），沙盘培训页在正式模式下的拦截提示不得再叫人「切换模式」，
 * 而要指向「系统设置 → 训练沙箱」并给直达按钮。
 *   ① 渲染层与英文词条里不再有「切换至演示或开发模式」的说法；
 *   ② 拦截提示指向训练沙箱，按钮动作已注册且直达设置页的 sandbox 页签；
 *   ③ 该挡的仍挡：正式模式直达培训页仍被拦截（showModal 后 return），非沙箱仍被拦截。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let failed = 0;
let total = 0;
function test(name, run) {
  total++;
  try { run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.message || error)); }
}

const app = read('src/renderer/app.js');
const en = read('src/renderer/locales/en.js');
const settings = read('src/renderer/pages/page-settings.js');

test('① 不再叫客户「切换至演示或开发模式」', () => {
  assert.ok(!/切换至演示或开发模式/.test(app), 'app.js 仍有切换模式的说法');
  assert.ok(!/切换至演示或开发模式|switch to Demo or Development mode/.test(en), 'en.js 仍有切换模式的词条');
});

test('② 提示指向「系统设置 → 训练沙箱」，直达按钮已注册并打开 sandbox 页签', () => {
  assert.ok(/请到「系统设置 → 训练沙箱」进入沙箱后再使用/.test(app));
  assert.ok(/gwAction\('app\.openSandboxSettings'\)/.test(app), '拦截弹窗应有前往训练沙箱的按钮');
  const handler = /'app\.openSandboxSettings': function \(\) \{([\s\S]*?)\n\s*\},/.exec(app);
  assert.ok(handler, '动作 app.openSandboxSettings 必须注册');
  // V6.9 U1：页签必须随切页一起交给门卫（不得在 switchPage 之后另调 switchSettingsTab，否则取消验证仍会渲染设置页）
  assert.ok(/switchPage\('page-settings',\s*\{\s*settingsTab:\s*'sandbox'\s*\}\)/.test(handler[1]) && !/switchSettingsTab\(/.test(handler[1]), '应经门卫直达设置页的训练沙箱页签');
  assert.ok(/key: 'sandbox',\s*icon: 'flask', label: '训练沙箱'/.test(settings), '设置页须有训练沙箱页签');
  assert.ok(/'前往训练沙箱':/.test(en), '按钮文案须有英文词条');
});

test('③ 该挡的仍挡：正式模式与非沙箱直达培训页都被拦截', () => {
  assert.ok(/if \(pageId === 'page-training-center' && window\._runtimeMode === 'PRODUCTION'\) \{[\s\S]{0,900}?return;\s*\}/.test(app), '正式模式直达必须拦截并 return');
  assert.ok(/if \(pageId === 'page-training-center' && !window\._sandboxActive\) \{[\s\S]{0,600}?return;\s*\}/.test(app), '非沙箱直达必须拦截并 return');
});

console.log(`[V68-S2-SANDBOX-ENTRY-COPY] ${total - failed}/${total} 通过`);
process.exit(failed ? 1 : 0);
