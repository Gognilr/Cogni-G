'use strict';
// 合成 IPC，真实 renderer app、状态恢复、DOM 点击委托和现行三步导入。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function setup() {
  const w = window;
  w.calls = [];
  w.errors = [];
  w.addEventListener('error', ev => w.errors.push(ev.message));
  w.addEventListener('unhandledrejection', ev => w.errors.push(String(ev.reason)));
  w.t = (key, params = {}) => key.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? k));
  w.ensureFieldMeta = async () => {};
  w.getPageContentEl = () => document.getElementById('fixture');
  w.showSkeleton = element => { element.textContent = '加载中'; };
  w.showToast = message => w.calls.push(['toast', message]);
  w.closeModal = () => document.getElementById('old-ui').replaceChildren();
  w.requestCapabilityToken = async op => { w.calls.push(['old', 'token', op]); return null; };
  const trap = namespace => new Proxy({}, { get: (_, method) => async () => {
    w.calls.push(['old', namespace, method]);
    return { ok: false };
  } });
  w.api = {
    graph: { listProcesses: async () => ({ ok: true, data: [{ process_code: 'SYNTHETIC', process_name: '合成工艺' }] }) },
    settingsControl: { getPreference: async key => {
      w.calls.push(['preference', key]); return { ok: true, data: JSON.stringify({ tab: w.savedTab }) };
    } },
    labReport: trap('labReport'),
    historian: new Proxy({ listUnmappedTags: async () => ({ ok: true, data: [] }),
      listWindows: async () => ({ ok: true, data: [] }) }, {
      get: (known, method) => known[method] || trap('historian')[method],
    }),
    dataQuality: { dashboard: async () => ({ ok: true, data: { anomalies: { critical: 0, major: 0 } } }) },
    batchAlignment: { listTaskReviews: async () => ({ ok: true, data: [] }) },
    task: trap('task'),
    limsImport: { pickFile: async () => { w.calls.push(['pickLims']); return { ok: false }; } },
  };
}

async function exercise() {
  const w = window;
  const find = query => document.querySelector(query);
  function check(ok, message) { if (!ok) throw new Error(message); }
  async function wait(predicate, message) {
    for (let n = 0; n < 100; n++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(message);
  }
  async function currentImport(label) {
    await wait(() => find('#dgOperatorImportHost [data-action="op.pickLimsFile"]'), label + '：没有进入当前真实化验导入');
    check(!find('#fixture [data-action^="dg.lab"]'), label + '：显示了下架模板按钮');
    check(!document.querySelector('#fixture').textContent.includes('暂无模板，点击'), label + '：显示旧死页');
  }
  function staleAction(action, ...args) {
    const host = find('#old-ui');
    host.innerHTML = '<button ' + w.gwAction(action, ...args) + '>旧按钮</button>';
    host.firstElementChild.click();
  }

  const results = [];
  let userId = 50;
  for (const role of ['operator', 'admin']) {
    w.currentUserInfo = { id: ++userId, role };
    w.dgShowAdvanced();
    await w.renderDataGateway();
    await currentImport(role + ' 正常导航');
    check(Boolean(find('#fixture [data-action="dg.hideAdvanced"]')) === (role === 'admin'), '高级工具角色权限漂移');
    staleAction('dg.switchTab', 'lab');
    await currentImport(role + ' 旧深链 lab');
    await w.dgSwitchTab('exceptions');
    check(!find('#dgOperatorImportHost'), '例外队列没有切换');
    const introHost = find('#old-ui');
    introHost.innerHTML = '<button data-dg-tab="mapping" ' + w.gwAction('dg.introGo') + ' >旧下一步</button>';
    introHost.firstElementChild.click();
    await currentImport(role + ' 旧下一步 mapping');

    for (const tab of ['lab', 'mapping']) {
      w.currentUserInfo = { id: ++userId, role };
      w.savedTab = tab;
      await w.restorePageState('page-data-gateway');
      await currentImport(role + ' 恢复旧状态 ' + tab);
      check(w['getPageState_page-data-gateway']().tab === 'pipeline', role + ' 将过时状态继续写回');
      check(w.calls.some(c => c[0] === 'preference' && c[1] === 'ui_state:' + userId + ':page-data-gateway'), '未走实际状态恢复');
    }

    for (const action of ['dg.labDoWriteTaskModal', 'dg.labDoWriteTask', 'dg.labPickAndApply', 'dg.labOpenCreateModal', 'dg.saveMapping']) {
      staleAction(action, 'synthetic.xlsx', 7);
      await currentImport(role + ' 旧按钮 ' + action);
      check(!find('#old-ui button'), '旧弹窗没有关闭：' + action);
    }
    check(!w.calls.some(c => c[0] === 'old' || c[0] === 'toast'), role + ' 调用了已废弃的读/写 IPC 或提示');
    find('#dgOperatorImportHost [data-action="op.pickLimsFile"]').click();
    await wait(() => w.calls.filter(c => c[0] === 'pickLims').length === results.length + 1, role + ' 当前导入未调用真实 LIMS picker 边界');
    results.push(role);
  }

  const gate = w.ensureFieldMeta;
  let finish;
  w.ensureFieldMeta = () => new Promise(resolve => { finish = resolve; });
  check(w.currentUserInfo.role === 'admin', '反例的初始角色应为管理岗');
  const pending = w.dgSwitchTab('browse');
  w.currentUserInfo = { id: ++userId, role: 'operator' };
  finish();
  await pending;
  w.ensureFieldMeta = gate;
  await currentImport('await 期间权限降低');
  check(!find('#fixture [data-action="dg.hideAdvanced"]'), '仍展示 admin 工具');
  check(!w.calls.some(c => c[0] === 'old' || c[0] === 'toast'), '降权触发了旧 IPC');
  check(w.errors.length === 0, w.errors.join('; '));
  return results.concat('role-recheck');
}

if (require.main === module) (async () => {
  const { chromium } = require('playwright');
  const root = path.resolve(__dirname, '../src/renderer');
  const edge = process.platform === 'win32' && [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean)
    .map(p => path.join(p, 'Microsoft/Edge/Application/msedge.exe')).find(p => fs.existsSync(p));
  const browser = await chromium.launch({ executablePath: process.env.W32_CHROMIUM_PATH || edge || undefined });
  try {
    const page = await browser.newPage();
    await page.setContent('<main id="fixture"></main><div id="old-ui"></div>');
    await page.evaluate(() => { window.t = text => text; });
    for (const file of ['pages/ui-components.js', 'app.js']) await page.addScriptTag({ path: path.join(root, file) });
    await page.evaluate(setup);
    for (const file of ['pages/data-gateway/operator-import-panel.js', 'pages/page-data-gateway.js']) await page.addScriptTag({ path: path.join(root, file) });
    assert.deepEqual(await page.evaluate(exercise), ['operator', 'admin', 'role-recheck']);
    console.log('PASS W3-2 R51 retired import routes (operator, admin, role changed during await)');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

module.exports = { setup, exercise };
