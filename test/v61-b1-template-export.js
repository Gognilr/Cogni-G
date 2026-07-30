'use strict';

/* V6.1 B1: TC61-TPL-001/002，流水线首步复用既有模板出口并保证可恢复的交互反馈。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-data-gateway.js'), 'utf8');

function extractFunction(marker) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, '缺少 ' + marker);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1) + ';';
    }
  }
  throw new Error('函数括号未闭合：' + marker);
}

// P2 已把六步流水线拆入 GwPipelineShell；B1 的“首步”契约现在由流水线入口
// 顶部操作顺序承载，不能再依赖已退役的 _dgPipelineStageHtml 结构。
const templateStep = source.indexOf("gwAction('dg.pipelineExportTemplates')");
const fileStep = source.indexOf("gwAction('dg.pipelineStartImport')");
assert.ok(templateStep >= 0 && templateStep < fileStep, 'TC61-TPL-001：下载模板必须是流水线首步');
assert.match(source, /window\.api\.handoverTemplate\.exportAll\(\)/, 'TC61-TPL-001：必须直接复用既有 exportAll IPC');
assert.match(source, /data-action="dg\.pipelineExportTemplates"|gwAction\('dg\.pipelineExportTemplates'\)/, 'TC61-TPL-001：按钮必须经 action registry 触发');
assert.match(source, /escapeHtml\(message\)/, 'TC61-TPL-002：动态导出结果必须经过 HTML 转义');
assert.match(source, /disabled aria-busy="true"/, 'TC61-TPL-002：处理中按钮必须禁用');

const exportFunction = extractFunction('window.dgPipelineExportTemplates = async function ()');
let calls = 0;
let renders = 0;
const toasts = [];
let resolveExport;
const sandbox = {
  Number,
  Promise,
  t: (text, values) => values ? text.replace(/\{(\w+)\}/g, (_, key) => String(values[key])) : text,
  gwApiErr: (result, fallback) => (result && result.error) || fallback,
  showToast: (message, kind) => toasts.push({ message, kind }),
  _dgPipelineTemplateExport: null,
  _dgPipelineTemplateExporting: false,
  _dgRenderPipelineTab: () => { renders += 1; },
  window: {
    api: {
      handoverTemplate: {
        exportAll: () => {
          calls += 1;
          return new Promise(resolve => { resolveExport = resolve; });
        }
      }
    }
  }
};
sandbox.window.window = sandbox.window;
vm.runInNewContext(exportFunction, sandbox, { filename: 'page-data-gateway.js' });

(async () => {
  const first = sandbox.window.dgPipelineExportTemplates();
  const duplicate = sandbox.window.dgPipelineExportTemplates();
  assert.strictEqual(calls, 1, 'TC61-TPL-002：请求进行中重复点击不得重复调用 IPC');
  assert.strictEqual(sandbox._dgPipelineTemplateExporting, true, 'TC61-TPL-002：请求期间必须维持锁');
  resolveExport({ success: true, data: { files: Array.from({ length: 10 }, (_, i) => `C:\\模板包\\${i + 1}.xlsx`), fieldReferenceCount: 7 } });
  await Promise.all([first, duplicate]);
  assert.strictEqual(sandbox._dgPipelineTemplateExporting, false, 'TC61-TPL-002：完成后必须释放锁');
  assert.strictEqual(sandbox._dgPipelineTemplateExport.ok, true, 'TC61-TPL-001：成功结果必须保留给流水线展示');
  assert.strictEqual(sandbox._dgPipelineTemplateExport.data.files.length, 10, 'TC61-TPL-001：必须展示完整 10 张模板结果');
  assert.deepStrictEqual(toasts.pop(), { message: '已导出 10 张数据模板。', kind: 'success' });

  sandbox.window.api.handoverTemplate.exportAll = async () => ({ ok: false, error: '保存目录不可写' });
  await sandbox.window.dgPipelineExportTemplates();
  assert.strictEqual(sandbox._dgPipelineTemplateExport.ok, false, 'TC61-TPL-002：业务失败必须保留失败状态');
  assert.deepStrictEqual(toasts.pop(), { message: '保存目录不可写', kind: 'error' });

  sandbox.window.api.handoverTemplate.exportAll = async () => ({ ok: true, data: null });
  const priorResult = sandbox._dgPipelineTemplateExport;
  await sandbox.window.dgPipelineExportTemplates();
  assert.strictEqual(sandbox._dgPipelineTemplateExport, priorResult, 'TC61-TPL-002：取消不得改写既有完成状态');
  assert.deepStrictEqual(toasts.pop(), { message: '未选择保存位置，未导出模板包。', kind: 'info' });
  assert.ok(renders >= 6, 'TC61-TPL-002：状态变化前后都应重渲染按钮和结果');
  console.log('V6.1 B1 template export regression passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
