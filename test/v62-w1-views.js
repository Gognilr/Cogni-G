/* V6.2 W1 → Z1 ㊽：图谱中心两视图（查看 / 组态）与角色负向契约。 */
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

// Z1 ㊽（用户拍板）：四视图收成「查看 / 组态」两个；系统只有 admin / operator 两种角色（users.role CHECK）。
check('001', () => {
  assert.deepStrictEqual(Object.keys(view.definitions).sort(), ['config', 'run']);
  assert.strictEqual(view.definitions.run.readOnly, true);
  assert.strictEqual(view.definitions.config.readOnly, false);
  // 每个视图都带「选之前就知道选哪个」的功能后缀（U1）
  for (const mode of ['run', 'config']) assert.ok(view.definitions[mode].optionSuffixKey, `${mode} 缺功能后缀`);
});

check('002', () => {
  assert.deepStrictEqual(Array.from(view.allowedModes('operator')), ['run']);
  assert.strictEqual(view.canAccess('operator', 'config'), false);
});

check('003', () => {
  assert.deepStrictEqual(Array.from(view.allowedModes('admin')), ['run', 'config']);
  assert.strictEqual(view.canAccess('admin', 'config'), true);
  assert.strictEqual(view.defaultMode('admin'), 'run');
});

check('004', () => {
  // 已删去的视图与死角色不得回潮：任何角色都拿不到 analysis / audit
  for (const role of Object.keys(view.roles)) {
    for (const gone of ['analysis', 'audit']) assert.strictEqual(view.canAccess(role, gone), false, `${role} 仍能进 ${gone}`);
  }
  assert.deepStrictEqual(Object.keys(view.roles).sort(), ['admin', 'operator']);
  // 页面里不得再有只挂在已删视图上的控件（挂了就永远不显示＝死入口）
  const modesUsed = new Set([...pageSource.matchAll(/data-pg-view-modes="([a-z,]+)"/g)].flatMap(m => m[1].split(',')));
  assert.deepStrictEqual([...modesUsed].sort(), ['config', 'run']);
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
  // 视图挂在既有 process graph 页面，不新增路由/平行中心。
  assert.strictEqual((pageSource.match(/id="pgViewMode"/g) || []).length, 1);
  assert.ok(pageSource.includes('V6.2 W1'));
  assert.ok(pageSource.includes('window.GwFeatureModules.processGraphView'));
});

console.log('V6.2 W1 views: 8/8 passed');
