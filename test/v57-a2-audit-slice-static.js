/**
 * V5.7 A2: 审计中心合规子域切片契约。
 * 不依赖 Electron：验证独立脚本可加载、保留内联动作入口，且页面通过模块 API 使用它。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const modulePath = path.join(root, 'src/renderer/pages/audit-compliance.js');
const pagePath = path.join(root, 'src/renderer/pages/page-audit-center.js');
const htmlPath = path.join(root, 'src/renderer/index.html');
const source = fs.readFileSync(modulePath, 'utf8');
const pageSource = fs.readFileSync(pagePath, 'utf8');
const html = fs.readFileSync(htmlPath, 'utf8');

const inputs = {
  complianceFrom: { value: '2026-07-01' },
  complianceTo: { value: '2026-07-15' }
};
let refreshes = 0;
const registeredActions = {};   // 由沙箱内 gwRegisterActions 桩填充，供下方断言
const sandbox = {
  console,
  Date,
  Object,
  String,
  window: {
    api: {
      audit: {
        complianceStats: async () => ({ ok: true, data: {
          outbound: { total: 2, desensRate: 0.5, cBlockedFields: 1, byProviderType: { cloud: 2 } },
          highRiskOps: { byOp: { TASK_CREATED: 1 } },
          restore: { operations: 1 },
          canary: { seedCount: 1, detections: null }
        } })
      },
      report: {
        exportPdf: async () => ({ ok: true }),
        exportDoc: async () => ({ ok: true })
      }
    }
  },
  document: { getElementById: (id) => inputs[id] || null },
  t: (value) => value,
  icon: () => '',
  escapeHtml: (value) => String(value),
  gwEmpty: () => '<empty>',
  showToast: () => {},
  renderAuditCenter: () => { refreshes += 1; },
  auditActionLabels: { TASK_CREATED: '创建任务' },
  // P1-4 事件委托基建（真实环境由 ui-components.js 提供，加载序在本模块之前）。
  // 打桩而非在源码里做 typeof 兜底：兜底会让真实环境加载序出错时**静默不注册**，
  // 按钮点了没反应且无人知晓。此处顺带记录注册内容供下方断言。
  gwAction: (name) => 'data-action="' + name + '"',
  gwRegisterActions: (map) => { Object.assign(registeredActions, map); },
};
sandbox.window.window = sandbox.window;
vm.runInNewContext(source, sandbox, { filename: modulePath });

assert.ok(sandbox.window.AuditCompliance, '合规子域必须暴露唯一模块入口');
assert.strictEqual(typeof sandbox.window.AuditCompliance.renderPanel, 'function');
assert.strictEqual(typeof sandbox.window.AuditCompliance.initDefaults, 'function');
assert.strictEqual(typeof sandbox.window.loadComplianceStats, 'function', '旧内联加载入口不可丢失');
assert.strictEqual(typeof sandbox.window.exportComplianceReport, 'function', '旧内联导出入口不可丢失');

// P1-4：内联 onclick 已迁事件委托，注册必须在模块加载时发生（否则按钮点了没反应）
assert.strictEqual(typeof registeredActions['compliance.loadStats'], 'function', 'compliance.loadStats 必须已注册');
assert.strictEqual(typeof registeredActions['compliance.export'], 'function', 'compliance.export 必须已注册');
assert.ok(sandbox.window.AuditCompliance.renderPanel().includes('complianceFrom'));

(async () => {
  await sandbox.window.loadComplianceStats();
  assert.strictEqual(refreshes, 1, '加载统计后必须沿用原页面刷新行为');
  assert.ok(sandbox.window.AuditCompliance.renderPanel().includes('外发次数'));
  assert.ok(!/page-audit-center\.js/.test(source), '子模块不得反向依赖页面脚本');
  assert.ok(pageSource.includes('window.AuditCompliance.renderPanel()'), '页面必须通过模块视图 API 渲染');
  assert.ok(pageSource.includes('window.AuditCompliance.initDefaults()'), '页面必须通过模块状态 API 初始化');
  assert.ok(!pageSource.includes('function renderComplianceReportPanel()'), '旧子域视图不得残留在巨石页');
  const moduleIndex = html.indexOf('pages/audit-compliance.js');
  const pageIndex = html.indexOf('pages/page-audit-center.js');
  assert.ok(moduleIndex >= 0 && moduleIndex < pageIndex, '合规模块必须在页面入口前加载');
  console.log('V5.7 A2 audit slice static: PASS');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
