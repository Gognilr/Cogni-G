'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const sourcePath = path.join(root, 'src', 'renderer', 'pages', 'onboarding-wizard.js');
const source = fs.readFileSync(sourcePath, 'utf8');
assert(!source.includes('needle_coke'), '首启向导不得硬编码任一工艺编码');

function makeHarness(packList) {
  const view = { title: '', body: '', footer: '' };
  const actions = {};
  const toasts = [];
  const conflictCalls = [];
  const packApi = {
    listBundled: async () => ({ ok: true, data: packList }),
    importBundled: async (file, opts, token) => ({
      ok: true,
      data: { manifest: { process_code: 'fcc', pack_name: '催化裂化 FCC 标准装置' }, sections: {} },
    }),
  };
  const win = {
    _runtimeMode: 'DEMO',
    api: {
      // V6.8 S1-6：向导第一步是许可证；本测试守的是「工艺包选择」，所以这里给一个有效许可证，让向导直接落在工艺包一步
      license: { getStatus: async () => ({ valid: true }) },
      model: { listProviders: async () => [] },
      pack: packApi,
      demo: { status: async () => ({ ok: true, data: {
        supported_process_code: 'legacy_demo', installed: false, book_id: null,
        book_active: false, installed_detail_count: 0,
      } }) },
      task: { list: async () => ({ tasks: [] }) },
    },
    icon: () => '<i></i>',
    withCapability: async (_key, _reason, callback) => callback('test-token'),
    invalidateQuantityDict: () => {},
  };
  const context = {
    window: win,
    currentUserInfo: { role: 'admin' },
    localStorage: { setItem: () => {}, getItem: () => null },
    escapeHtml: value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[ch]),
    t: value => value,
    fmtInt: value => String(value),
    gwAction: { on: (event, action) => `data-action="${event}:${action}"` },
    gwRegisterActions: handlers => Object.assign(actions, handlers),
    gwButton: options => `<button${options.disabled ? ' disabled' : ''}>${options.label}</button>`,
    showModal: (title, body, footer) => Object.assign(view, { title, body, footer }),
    showToast: (message, kind) => toasts.push({ message, kind }),
    closeModal: () => {},
    chooseProcessConflictResolution: async (code, name) => {
      conflictCalls.push([code, name]);
      return { action: 'skip' };
    },
    moduleEnabled: () => false,
    setTimeout,
    console,
  };
  vm.runInNewContext(source, context, { filename: sourcePath });
  return { win, context, view, actions, toasts, conflictCalls };
}

async function main() {
  const fcc = {
    file: 'fcc.cgpack', imported: false,
    manifest: { process_code: 'fcc', pack_name: '催化裂化 FCC 标准装置', version: '1.1.0' },
  };
  const harness = makeHarness([fcc]);
  await harness.win.onboardingOpen();
  assert(harness.view.body.includes('催化裂化 FCC 标准装置'), '只有 FCC 随包时首启向导应列出 FCC 工艺包');
  assert(harness.view.body.includes('fcc.cgpack'), '列表选项应绑定随包文件名');
  assert(harness.view.body.includes('选择随包工艺包'), '必须由管理员明确选择工艺包');
  assert(/<button disabled>一键装配所选工艺<\/button>/.test(harness.view.footer), '未选择工艺包前不得执行装配');

  harness.actions['onboarding.selectPack']({ value: 'fcc.cgpack' });
  assert(!/<button disabled>一键装配所选工艺<\/button>/.test(harness.view.footer), '选择 FCC 后应开放装配动作');
  await harness.win._owDoImportPack();
  // V6.8 S1-6：向导不再有「安装演示数据」一步（客户只有正式模式，演示走沙盘）；R27 又去掉「配置大模型」一步，
  // 装配完工艺包直接进入「导入第一份数据」，且不得出现任何演示数据的说法（原断言守的是「不把其它工艺的演示数据
  // 误报为 FCC 配套数据」，现在该说法整体不存在）。
  assert(harness.view.body.includes('导入第一份数据'), '装配完工艺包应进入导入第一份数据一步');
  assert(!harness.view.body.includes('配置大模型'), '首启向导不得再有配置大模型一步（R27）');
  assert(!harness.view.body.includes('演示'), '向导不得再出现演示数据的说法');

  const importedFcc = makeHarness([{ ...fcc, imported: true }]);
  await importedFcc.win.onboardingOpen();
  importedFcc.win._owSelectPack('fcc.cgpack');
  await importedFcc.win._owDoImportPack();
  assert.deepStrictEqual(importedFcc.conflictCalls[0], ['fcc', '催化裂化 FCC 标准装置'],
    '已安装工艺冲突处理必须使用操作者所选包的工艺编码与名称');

  const empty = makeHarness([]);
  await empty.win.onboardingOpen();
  assert(empty.view.body.includes('当前安装包没有可选的预制工艺包'), '没有随包时必须显示明确说明');
  assert(/<button disabled>一键装配所选工艺<\/button>/.test(empty.view.footer), '没有随包时装配入口必须禁用');

  console.log('V6.8 E2 onboarding process choice: 11/11 passed');
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
