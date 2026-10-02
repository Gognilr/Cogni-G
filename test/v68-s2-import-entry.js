'use strict';

/**
 * V6.8 S2-2 · 管理员「导入时序文件」并入三步导入；高级「文件导入」页改名「批量入库（不建任务）」（复审 F5 前半）。
 *
 * 此前管理员点「导入时序文件」会掉进高级的「文件导入」页（一个不建任务、不走确认表的批量入库页），
 * 和三步导入是两套体验。本门在 vm 沙盘里加载真实的 page-data-gateway.js：
 *   ① 管理员在高级「批量入库」页点「导入时序文件」→ 切回「导入流水线」页签的三步导入视图，且记住这个选择；
 *   ② 已经在三步导入视图上再点 → 直接打开选文件对话框（不重绘、不落空）；
 *   ③ 操作员点同一入口 → 同样是三步导入；
 *   ④ 高级页签改名「批量入库（不建任务）」，界面上不再出现「文件导入」页签名与相关引导话术；
 *   该挡的仍挡：
 *   ⑤ 批量入库页仍在，管理员仍可经高级数据工具到达（能力没被拿掉）；操作员依旧进不去（切页签被拉回流水线）；
 *   ⑥ 「导入 LIMS 化验文件」按钮与动作仍在（S3-5 起它进三步导入的化验分支，见 test/v68-s3-5-lims-three-step.js）。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function boot(role) {
  const page = { innerHTML: '' };
  const content = { innerHTML: '' };
  const store = {};
  const calls = { render: 0, pick: 0 };
  const env = loadRenderer(['src/renderer/pages/page-data-gateway.js'], {
    currentUserInfo: { role },
    getPageContentEl: () => page,
    showSkeleton: () => {},
    ensureFieldMeta: async () => {},
    document: { getElementById: (id) => (id === 'dgTabContent' ? content : (id === 'dgOperatorImportHost' && /dgOperatorImportHost/.test(content.innerHTML) ? {} : null)), querySelectorAll: () => [] },
    window: {
      localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
      api: { graph: { listProcesses: async () => ({ ok: true, data: [] }) }, process: { list: async () => ({ ok: true, data: [] }) } },
      GwOperatorImport: { render: () => { calls.render++; }, pickFile: () => { calls.pick++; } },
    },
  });
  return { env, page, content, store, calls };
}
const viewOf = (env) => env.context._dgPipelineView;
const tabOf = (env) => env.context._dgActiveTab;

(async () => {
  await test('① 管理员在批量入库页点「导入时序文件」→ 回到三步导入视图并记住', async () => {
    const s = boot('admin');
    s.env.window.dgShowAdvanced(); await settle();
    s.env.window.dgSwitchTab('import'); await settle();
    assert.strictEqual(tabOf(s.env), 'import');
    s.env.window.dgPipelineStartImport(); await settle();
    assert.strictEqual(tabOf(s.env), 'pipeline');
    assert.strictEqual(viewOf(s.env), 'operator');
    assert.strictEqual(s.store['gw.dataGateway.pipelineView'], 'operator');
    assert.ok(s.content.innerHTML.includes('dgOperatorImportHost'), '三步导入的容器应已渲染');
    assert.ok(s.calls.render >= 1, '应渲染三步导入面板');
  });

  await test('② 已在三步导入视图 → 再点直接选文件，不重绘', async () => {
    const s = boot('admin');
    s.env.window.dgSwitchTab('pipeline'); await settle();
    s.env.window.dgPipelineSwitchView('operator'); await settle();
    const renders = s.calls.render;
    s.env.window.dgPipelineStartImport(); await settle();
    assert.strictEqual(s.calls.pick, 1, '应直接打开选文件');
    assert.strictEqual(s.calls.render, renders, '不应再重绘一遍');
  });

  await test('③ 操作员点同一入口 → 同样是三步导入', async () => {
    const s = boot('operator');
    s.env.window.dgPipelineStartImport(); await settle();
    assert.strictEqual(tabOf(s.env), 'pipeline');
    assert.strictEqual(viewOf(s.env), 'operator');
  });

  await test('④ 高级页签改名「批量入库（不建任务）」，不再出现「文件导入」页签名', async () => {
    const s = boot('admin');
    s.env.window.dgShowAdvanced(); await settle();
    assert.ok(s.page.innerHTML.includes('批量入库（不建任务）'), '页签应改名');
    assert.ok(!/>\s*文件导入\s*</.test(s.page.innerHTML), '页签里不应再有「文件导入」');
    const src = fs.readFileSync(path.join(root, 'src/renderer/pages/page-data-gateway.js'), 'utf8');
    assert.ok(!/请先切换到「文件导入」Tab|去文件导入/.test(src), '引导话术应同步改名');
    const en = fs.readFileSync(path.join(root, 'src/renderer/locales/en.js'), 'utf8');
    assert.ok(en.includes('"批量入库（不建任务）"'), 'en.js 应有新页签名');
  });

  await test('⑤ 该挡的仍挡：批量入库页仍可达（管理员）；操作员切不进去', async () => {
    const admin = boot('admin');
    admin.env.window.dgShowAdvanced(); await settle();
    admin.env.window.dgSwitchTab('import'); await settle();
    assert.strictEqual(tabOf(admin.env), 'import', '管理员仍应能进批量入库');
    const op = boot('operator');
    op.env.window.dgSwitchTab('import'); await settle();
    assert.strictEqual(tabOf(op.env), 'pipeline', '操作员必须被拉回流水线');
  });

  await test('⑥ 「导入 LIMS 化验文件」按钮与动作仍在（去向由 v68-s3-5 门守）', async () => {
    const s = boot('admin');
    s.env.window.dgSwitchTab('pipeline'); await settle();
    assert.ok(s.content.innerHTML.includes('data-act="dg.pipelinePickLims"'), 'LIMS 导入按钮应保留');
    assert.strictEqual(typeof s.env.actions['dg.pipelinePickLims'], 'function');
  });

  console.log(`[V68-S2-IMPORT-ENTRY] ${passed}/${passed + failed} 通过`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
