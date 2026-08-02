/* V6.2 W1：图谱中心四视图与角色负向契约。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const viewSource = fs.readFileSync(path.join(root, 'src/renderer/pages/process-graph-view.js'), 'utf8');
const pageSource = fs.readFileSync(path.join(root, 'src/renderer/pages/page-process-graph.js'), 'utf8');

const context = {
  window: { GwFeatureModules: {} },
  escapeHtml: value => String(value == null ? '' : value),
};
vm.runInNewContext(viewSource, context, { filename: 'process-graph-view.js' });
const view = context.window.GwFeatureModules.processGraphView;

function check(name, fn) {
  fn();
  console.log(`[TC62-VIEW-${name}] PASS`);
}

check('001', () => {
  assert.deepStrictEqual(Object.keys(view.definitions).sort(), ['analysis', 'audit', 'config', 'run']);
  assert.strictEqual(view.definitions.run.readOnly, true);
  assert.strictEqual(view.definitions.analysis.readOnly, true);
  assert.strictEqual(view.definitions.config.readOnly, false);
  assert.strictEqual(view.definitions.audit.readOnly, true);
});

check('002', () => {
  assert.deepStrictEqual(Array.from(view.allowedModes('operator')), ['run']);
  assert.strictEqual(view.canAccess('operator', 'config'), false);
  assert.strictEqual(view.canAccess('operator', 'audit'), false);
});

check('003', () => {
  assert.deepStrictEqual(Array.from(view.allowedModes('admin')), ['run', 'analysis', 'config', 'audit']);
  assert.strictEqual(view.canAccess('admin', 'config'), true);
  assert.strictEqual(view.canAccess('admin', 'audit'), true);
});

check('004', () => {
  assert.deepStrictEqual(Array.from(view.allowedModes('engineer')), ['analysis']);
  assert.deepStrictEqual(Array.from(view.allowedModes('analyst')), ['analysis']);
  assert.deepStrictEqual(Array.from(view.allowedModes('configurator')), ['config']);
  assert.deepStrictEqual(Array.from(view.allowedModes('auditor')), ['audit']);
  assert.deepStrictEqual(Array.from(view.allowedModes('approver')), ['audit']);
});

check('005', () => {
  assert.deepStrictEqual(Array.from(view.allowedModes('unknown')), []);
  assert.strictEqual(view.canAccess('unknown', 'run'), false);
  assert.strictEqual(view.defaultMode('unknown'), 'run');
});

check('006', () => {
  assert.ok(pageSource.includes('id="pgViewMode"'));
  assert.ok(pageSource.includes("'pg.viewModeChange': function (el) { pgOnViewModeChange(el.value); }"));
  assert.ok(pageSource.includes('data-pg-view-modes="config"'));
  assert.ok(pageSource.includes("if (_pgViewMode !== 'config' || !_pgIsViewAllowed('config'))"));
  assert.ok(pageSource.includes("currentUserInfo.role !== 'admin'"));
});

check('007', () => {
  // operator 的 view model 与图谱页的危险入口互相独立：隐藏只是交互层，编辑入口仍有角色门。
  assert.ok(pageSource.includes('data-pg-view-modes="config" data-pg-config-only="true"'));
  assert.ok(pageSource.includes("DXF 导入仅可在编辑模式中使用"));
  assert.ok(pageSource.includes("需要管理员权限"));
  assert.ok(pageSource.includes("data-pg-edit-only=\"true\""));
});

check('008', () => {
  // 四视图挂在既有 process graph 页面，不新增路由/平行中心。
  assert.strictEqual((pageSource.match(/id="pgViewMode"/g) || []).length, 1);
  assert.ok(pageSource.includes('V6.2 W1'));
  assert.ok(pageSource.includes('window.GwFeatureModules.processGraphView'));
});

console.log('V6.2 W1 views: 8/8 passed');
