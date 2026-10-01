'use strict';

/**
 * V6.8 S2 待裁定 ①（负责人 2026-09-30「改成打包版加正式模式、无证时隐藏」）：
 * 放大推演原按「无证 = 演示态全显、服务层放行」。R19 后客户装机即正式模式、R20 许可证必需，
 * 无证的正式装机不是演示态，放大推演必须隐藏且服务层拒绝。
 *
 * 本门（直接执行 app.js 里真实的 window.featureVisible；服务层用测试探针模拟打包版正式模式）锁定：
 *   ① 渲染层：打包版 + 正式模式 + 无证 → scaleup 隐；是否打包版 / 模式尚未取到 → 隐（fail-closed）；
 *   ② 渲染层该放的仍放：未打包（开发 / 测试）无证 → 显；演示 / 开发模式（沙盘）无证 → 显；
 *      旗舰许可证 → 显；不含 scaleup 的许可证 → 隐；
 *   ③ 只收紧 scaleup：econ.advanced / doe 在打包版正式模式无证时仍按旧语义全显；
 *   ④ 服务层与渲染层同口径：打包版正式模式无证 → requireFeatureIfLicensed('scaleup') 抛人话；
 *      非打包版 / 非正式模式无证 → 放行；持旗舰证 → 放行；doe 不受影响；
 *   ⑤ 两侧清单是同一份；运行模式取到后会重新套用显隐（initRuntimeStatusBar 与模式推送）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
let failed = 0;
let total = 0;
function test(name, run) {
  total++;
  try { run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

const appSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'app.js'), 'utf8');
const start = appSrc.indexOf('var FEATURE_STRICT_WHEN_PACKAGED_PRODUCTION');
const end = appSrc.indexOf('};', appSrc.indexOf('window.featureVisible = function', start)) + 2;
const snippet = appSrc.slice(start, end);
function visible(env, key) {
  const window = Object.assign({}, env);
  vm.runInNewContext(snippet, { window });
  return window.featureVisible(key);
}
const NONE = null;
const FLAG = { valid: true, features: ['econ.advanced', 'scaleup', 'doe'] };
const ENT = { valid: true, features: ['econ.advanced'] };

app.whenReady().then(() => {
  test('① 打包版正式模式无证 → 放大推演隐；打包 / 模式未知 → 隐（fail-closed）', () => {
    assert.ok(start > 0 && end > start, '应能从 app.js 取出 featureVisible');
    assert.strictEqual(visible({ __licenseStatus: NONE, _appPackaged: true, _runtimeMode: 'PRODUCTION' }, 'scaleup'), false);
    assert.strictEqual(visible({ __licenseStatus: { valid: false, in_grace_period: false }, _appPackaged: true, _runtimeMode: 'PRODUCTION' }, 'scaleup'), false, '硬过期同样隐');
    assert.strictEqual(visible({ __licenseStatus: NONE }, 'scaleup'), false, '尚未取到打包状态与模式 → 隐');
  });

  test('② 该放的仍放：未打包无证显、演示 / 开发模式无证显、旗舰显、不含键的证隐', () => {
    assert.strictEqual(visible({ __licenseStatus: NONE, _appPackaged: false, _runtimeMode: 'PRODUCTION' }, 'scaleup'), true, '未打包（开发 / 测试）');
    assert.strictEqual(visible({ __licenseStatus: NONE, _appPackaged: true, _runtimeMode: 'DEMO' }, 'scaleup'), true, '沙盘（演示模式）');
    assert.strictEqual(visible({ __licenseStatus: NONE, _appPackaged: true, _runtimeMode: 'DEVELOPMENT' }, 'scaleup'), true);
    assert.strictEqual(visible({ __licenseStatus: FLAG, _appPackaged: true, _runtimeMode: 'PRODUCTION' }, 'scaleup'), true);
    assert.strictEqual(visible({ __licenseStatus: ENT, _appPackaged: true, _runtimeMode: 'PRODUCTION' }, 'scaleup'), false);
  });

  test('③ 只收紧 scaleup：其它分层功能在打包版正式模式无证时仍全显', () => {
    for (const key of ['econ.advanced', 'doe']) {
      assert.strictEqual(visible({ __licenseStatus: NONE, _appPackaged: true, _runtimeMode: 'PRODUCTION' }, key), true, key);
    }
  });

  test('④ 服务层同口径：打包版正式模式无证拒绝 scaleup（人话），其余情形照旧', () => {
    const license = require(path.join(root, 'dist', 'services', 'license-service'));
    const svc = license.licenseService;
    const original = svc.getLicenseStatus.bind(svc);
    const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };
    try {
      svc.getLicenseStatus = () => ({ valid: false, in_grace_period: false, features: [] });
      license._setPackagedProductionProbeForTests(() => true);
      const err = throws(() => svc.requireFeatureIfLicensed('scaleup'));
      assert.ok(err && /尚未导入有效的许可证/.test(err.message) && /系统设置 → 许可证/.test(err.message), '应拒绝并给人话');
      assert.strictEqual(throws(() => svc.requireFeatureIfLicensed('doe')), null, 'doe 不受影响');
      license._setPackagedProductionProbeForTests(() => false);
      assert.strictEqual(throws(() => svc.requireFeatureIfLicensed('scaleup')), null, '非打包版正式模式无证仍放行');
      license._setPackagedProductionProbeForTests(() => true);
      svc.getLicenseStatus = () => ({ valid: true, in_grace_period: false, features: ['scaleup'] });
      assert.strictEqual(throws(() => svc.requireFeatureIfLicensed('scaleup')), null, '持含 scaleup 的证放行');
      svc.getLicenseStatus = () => ({ valid: true, in_grace_period: false, features: [] });
      assert.ok(throws(() => svc.requireFeatureIfLicensed('scaleup')), '持不含 scaleup 的证仍拒');
      license._setPackagedProductionProbeForTests(null);
      svc.getLicenseStatus = () => ({ valid: false, in_grace_period: false, features: [] });
      assert.strictEqual(throws(() => svc.requireFeatureIfLicensed('scaleup')), null, '真实探测：测试进程不是打包版 → 放行');
    } finally {
      svc.getLicenseStatus = original;
      license._setPackagedProductionProbeForTests(null);
    }
  });

  test('⑤ 两侧清单一致；运行模式取到后重新套用显隐', () => {
    const svcSrc = fs.readFileSync(path.join(root, 'src', 'services', 'license-service.ts'), 'utf8');
    const svcList = /STRICT_WHEN_PACKAGED_PRODUCTION: ReadonlySet<string> = new Set\((\[[^\]]*\])\)/.exec(svcSrc);
    const uiList = /var FEATURE_STRICT_WHEN_PACKAGED_PRODUCTION = (\[[^\]]*\]);/.exec(appSrc);
    assert.ok(svcList && uiList);
    assert.deepStrictEqual(JSON.parse(svcList[1].replace(/'/g, '"')), JSON.parse(uiList[1].replace(/'/g, '"')));
    const init = appSrc.slice(appSrc.indexOf('window.initRuntimeStatusBar = async function'), appSrc.indexOf('window.initRuntimeStatusBar = async function') + 1400);
    assert.ok((init.match(/applyFeatureVisibility\(\)/g) || []).length >= 2, '取到模式与模式推送后都要重新套用显隐');
    assert.ok(/'page-scaleup-center': 'scaleup'/.test(appSrc), '整页功能守卫仍以 scaleup 键挡直达');
  });

  console.log(`[V68-S2-SCALEUP-STRICT] ${total - failed}/${total} 通过`);
  process.exit(failed ? 1 : 0);
});
