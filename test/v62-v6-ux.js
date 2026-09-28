/* V6.2 V6：角色、可用性和可访问性静态契约；真实 Chromium 门由 test:ui 在收口阶段执行。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const viewSource = fs.readFileSync(path.join(root, 'src/renderer/pages/process-graph-view.js'), 'utf8');
const pageSource = fs.readFileSync(path.join(root, 'src/renderer/pages/page-process-graph.js'), 'utf8');
const enSource = fs.readFileSync(path.join(root, 'src/renderer/locales/en.js'), 'utf8');

const context = {
  window: { GwFeatureModules: {} },
  escapeHtml: value => String(value == null ? '' : value),
};
vm.runInNewContext(viewSource, context, { filename: 'process-graph-view.js' });
const view = context.window.GwFeatureModules.processGraphView;

function check(name, fn) {
  fn();
  console.log(`[TC62-UX-${name}] PASS`);
}

check('001-role-matrix', () => {
  const modes = role => Array.from(view.allowedModes(role));
  // Z1 ㊽：两视图（查看 / 组态），系统只有 admin / operator 两种角色
  assert.deepStrictEqual(modes('operator'), ['run']);
  assert.deepStrictEqual(modes('admin'), ['run', 'config']);
  assert.deepStrictEqual(modes('unknown'), []);
});

check('002-read-only-contract', () => {
  assert.strictEqual(view.definitions.run.readOnly, true);
  assert.strictEqual(view.definitions.config.readOnly, false);
  assert.ok(pageSource.includes("if (_pgEditMode && mode !== 'config')"));
  assert.ok(pageSource.includes("if (_pgViewMode !== 'config' || !_pgIsViewAllowed('config'))"));
});

check('003-high-risk-isolation', () => {
  assert.ok(pageSource.includes('data-pg-view-modes="config" data-pg-config-only="true"'));
  assert.ok(pageSource.includes('data-pg-edit-only="true"'));
  assert.ok(pageSource.includes("currentUserInfo.role !== 'admin'"));
  assert.ok(pageSource.includes("t('修改图谱拓扑为高危操作，请再次输入密码')"));
  assert.ok(pageSource.includes("t('DXF 导入仅可在编辑模式中使用')"));
});

check('004-moc-read-only', () => {
  // Z1 ㊽：版本差异/MOC 收进组态视图的「图谱管理」菜单
  assert.ok(pageSource.includes("_pgMgmtMenuItem(t('版本差异/MOC'), 'versionMoc'"));
  assert.ok(pageSource.includes("else if (key === 'versionMoc') pgOpenVersionMoc();"));
  assert.ok(pageSource.includes('window.api.graph.previewVersionMoc'));
  // R14：MOC 弹窗须明说「只做对比、不发布」，图谱版本由系统自动登记
  assert.ok(pageSource.includes('这里只做对比。图谱修改保存后即生效'));
  assert.ok(!/window\.api\.graph\.(publish|apply|supersede)Version/.test(pageSource));
});

check('005-keyboard-and-status', () => {
  assert.ok(pageSource.includes('id="pgViewMode"'));
  assert.ok(pageSource.includes('id="pgViewModeHint" role="status" aria-live="polite"'));
  assert.ok(pageSource.includes('id="pgOverlayStatus" role="status" aria-live="polite"'));
  assert.ok(pageSource.includes("gwAction('app.closeModal')"));
});

check('006-v6-i18n', () => {
  for (const key of [
    '版本差异/MOC',
    // R14：变更集审核流程下线，MOC 提示改为「只做对比、图谱版本自动登记」
    '查看活图谱与基线版本的差异',
    '这里只做对比。图谱修改保存后即生效；之后新建分析任务或生成运行清单时，系统会按当时的图谱自动登记新版本并在证据中引用。',
    '图谱版本差异/MOC',
    '当前技术门无阻断项',
  ]) {
    assert.ok(enSource.includes(`'${key}'`) || enSource.includes(`"${key}"`), key);
  }
});

console.log('V6.2 V6 UX: 6/6 passed');
