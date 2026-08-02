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
  assert.deepStrictEqual(modes('operator'), ['run']);
  assert.deepStrictEqual(modes('engineer'), ['analysis']);
  assert.deepStrictEqual(modes('configurator'), ['config']);
  assert.deepStrictEqual(modes('auditor'), ['audit']);
  assert.deepStrictEqual(modes('approver'), ['audit']);
  assert.deepStrictEqual(modes('admin'), ['run', 'analysis', 'config', 'audit']);
  assert.deepStrictEqual(modes('unknown'), []);
});

check('002-read-only-contract', () => {
  for (const mode of ['run', 'analysis', 'audit']) assert.strictEqual(view.definitions[mode].readOnly, true, mode);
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
  assert.ok(pageSource.includes("data-pg-view-modes=\"config,audit\""));
  assert.ok(pageSource.includes('window.api.graph.previewVersionMoc'));
  assert.ok(pageSource.includes('仅此预览不发布图谱'));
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
    '查看活图谱与基线版本差异，发布需走配置变更集四眼流程',
    '仅此预览不发布图谱；请在配置变更集中提交 GRAPH_REVISION，经物理/规则/模型重检和独立复核后再替代旧版本。',
    '图谱版本差异/MOC',
    '当前技术门无阻断项',
  ]) {
    assert.ok(enSource.includes(`'${key}'`) || enSource.includes(`"${key}"`), key);
  }
});

console.log('V6.2 V6 UX: 6/6 passed');
