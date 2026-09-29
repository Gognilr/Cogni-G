'use strict';

/**
 * V6.8 S1-6 · 首启向导四步（许可证 → 工艺包 → 大模型 → 首份数据）与驾驶舱「开工清单」（R19 / R20）。
 *
 *   ① 管理员四步条；不再有「安装演示数据」一步（演示走沙盘）；
 *   ② 打包版正式模式且没有有效许可证：许可证一步不可跳过（无「暂时跳过」、弹窗不可点遮罩关闭），
 *      非打包版（开发/测试）可以跳过——UI 冒烟不被卡；
 *   ③ 打包版正式模式没有有效许可证 → 自动打开向导（哪怕本机展示过、库里已有任务）；有效许可证 → 不再打扰；
 *   ④ 许可证导入失败停在这一步并显示原因；成功则进入工艺包；
 *   ⑤ 该挡的仍挡：必需许可证的一步，任何入口（含直接调用 _owGoStep）都越不过去；
 *   ⑥ 大模型一步：保存时密钥只发给 saveProvider 且输入框立刻清空；连接失败不能点「下一步」；可「稍后配置」；
 *   ⑦ 第四步「打开数据导入」直达数据接入的三步导入视图；
 *   ⑧ 开工清单：五项按库状态打勾；读不到的按未完成；全部完成后整张卡隐藏；操作员不显示。
 */
const assert = require('assert');
const { loadRenderer } = require('./helpers/renderer-vm');

let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

function boot(over) {
  over = over || {};
  const view = { title: '', body: '', footer: '', opts: null };
  const log = { imports: [], saves: [], tests: [], pages: [], opened: 0 };
  const keyBox = { value: 'sk-secret-123' };
  const licenseBox = { value: over.licenseText === undefined ? '{"lic":1}' : over.licenseText };
  const env = loadRenderer(['src/renderer/pages/onboarding-wizard.js'], {
    currentUserInfo: { role: over.role || 'admin' },
    localStorage: { setItem: () => {}, getItem: () => (over.seen ? '1' : null) },
    fmtInt: (v) => String(v),
    gwButton: (o) => `<button${o.disabled ? ' disabled' : ''} data-on="${o.onclick}">${o.label}</button>`,
    gwAction: Object.assign(() => '', { on: (e, a) => `data-action="${e}:${a}"` }),
    showModal: (title, body, footer, _wide, opts) => { Object.assign(view, { title, body, footer, opts: opts || null }); },
    switchPage: (id) => { log.pages.push(id); },
    chooseProcessConflictResolution: async () => ({ action: 'skip' }),
    document: {
      getElementById: (id) => (id === 'owApiKey' ? keyBox : id === 'owLicenseText' ? licenseBox : null),
      createElement: () => ({}), body: { appendChild() {}, removeChild() {} },
    },
    window: {
      _appPackaged: over.packaged, _runtimeMode: over.mode || 'PRODUCTION',
      icon: () => '<i></i>',
      withCapability: async (_k, _r, cb) => cb('tok'),
      api: {
        license: {
          getStatus: async () => ({ valid: !!over.licenseValid }),
          import: async (text) => { log.imports.push(text); return over.importResult || { ok: true, status: { valid: true } }; },
        },
        pack: {
          listBundled: async () => ({ ok: true, data: [{ file: 'fcc.cgpack', imported: !!over.packImported, manifest: { process_code: 'fcc', pack_name: '催化裂化' } }] }),
          importBundled: async () => ({ ok: true, data: { manifest: { process_code: 'fcc', pack_name: '催化裂化' } } }),
        },
        model: {
          listProviders: async () => over.providers || [{ id: 'p1', name: '云端A', model_name: 'm', enabled: false, is_default: false, provider_type: 'cloud' }],
          saveProvider: async (c) => { log.saves.push(c); return { ok: true }; },
          testConnection: async (id) => { log.tests.push(id); return over.testResult || { success: true, message: 'ok' }; },
        },
        task: { list: async () => ({ tasks: over.hasTasks ? [{ id: 1 }] : [] }) },
        runtime: { getMode: async () => ({ ok: true, data: { mode: 'PRODUCTION', packaged: !!over.packaged } }) },
      },
    },
  });
  const open = async () => { await env.window.onboardingOpen(); };
  return { env, view, log, keyBox, licenseBox, open };
}

(async () => {
  await test('① 管理员四步条，且不再有「安装演示数据」一步', async () => {
    const t = boot({ licenseValid: true, packImported: true });
    await t.open();
    for (const label of ['导入许可证', '选择工艺包', '配置大模型', '导入第一份数据']) assert.ok(t.view.body.includes(label), `缺少步骤：${label}`);
    assert.ok(!/演示/.test(t.view.body + t.view.footer), '不得再出现演示数据的说法');
  });

  await test('② 打包版正式模式无许可证：不可跳过；非打包版可跳过', async () => {
    const req = boot({ packaged: true, mode: 'PRODUCTION', licenseValid: false });
    await req.open();
    assert.ok(req.view.footer.includes('验证并导入') && !req.view.footer.includes('暂时跳过') && !req.view.footer.includes('跳过本向导'));
    assert.strictEqual(req.view.opts && req.view.opts.dismissible, false, '弹窗不得可点遮罩关闭');
    const dev = boot({ packaged: false, mode: 'DEVELOPMENT', licenseValid: false });
    await dev.open();
    assert.ok(dev.view.footer.includes('暂时跳过'), '开发/测试环境应允许跳过，避免 UI 冒烟被卡');
    assert.notStrictEqual(dev.view.opts && dev.view.opts.dismissible, false);
  });

  await test('③ 打包版正式模式无有效许可证 → 自动打开向导（哪怕展示过、已有任务）；有效许可证 → 不打扰', async () => {
    const a = boot({ packaged: true, licenseValid: false, seen: true, hasTasks: true });
    await a.env.window.onboardingMaybeAutoShow();
    await new Promise((r) => setImmediate(r));
    assert.ok(a.view.body.includes('导入许可证'), '应自动打开向导');
    const b = boot({ packaged: true, licenseValid: true, seen: true, hasTasks: true });
    await b.env.window.onboardingMaybeAutoShow();
    assert.strictEqual(b.view.body, '', '许可证有效且已展示过，不应再打开');
    const c = boot({ packaged: undefined, licenseValid: false, seen: true, hasTasks: true });
    c.env.window._appPackaged = undefined;
    await c.env.window.onboardingMaybeAutoShow();
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(c.view.body, '', '非打包版（getMode 返回 packaged=false）不强制');
  });

  await test('④ 导入失败停在这一步并显示原因；成功进入工艺包', async () => {
    const bad = boot({ packaged: true, licenseValid: false, importResult: { ok: false, error: '签名无效' } });
    await bad.open();
    await bad.env.window._owDoImportLicense();
    assert.ok(bad.view.body.includes('许可证验证失败：签名无效') && bad.view.body.includes('导入许可证'), '失败应停在许可证一步并给出原因');
    const ok = boot({ packaged: true, licenseValid: false });
    await ok.open();
    await ok.env.window._owDoImportLicense();
    assert.strictEqual(ok.log.imports.length, 1);
    assert.ok(ok.view.body.includes('选择随包工艺包'), '成功后应进入工艺包一步');
    const empty = boot({ packaged: true, licenseValid: false, licenseText: '  ' });
    await empty.open();
    await empty.env.window._owDoImportLicense();
    assert.strictEqual(empty.log.imports.length, 0, '空内容不得调用导入');
  });

  await test('⑤ 该挡的仍挡：必需许可证的一步，直接调用 _owGoStep 也越不过去', async () => {
    const t = boot({ packaged: true, licenseValid: false });
    await t.open();
    t.env.window._owGoStep(3);
    assert.ok(t.view.body.includes('owLicenseText') && t.view.footer.includes('验证并导入'), '仍应停在许可证一步（有许可证输入框和「验证并导入」）');
    assert.ok(!t.view.body.includes('选择随包工艺包') && !t.view.body.includes('owProviderSelect'), '不得越到工艺包 / 大模型一步');
    const dev = boot({ packaged: false, mode: 'DEVELOPMENT', licenseValid: false });
    await dev.open();
    dev.env.window._owGoStep(2);
    assert.ok(dev.view.body.includes('选择随包工艺包'), '非打包版可以跳过');
  });

  await test('⑥ 大模型一步：密钥只发给 saveProvider 并立刻清空；连接失败不能下一步；可稍后配置', async () => {
    const t = boot({ licenseValid: true, packImported: true });
    await t.open();
    t.env.window._owGoStep(3);
    assert.ok(t.view.body.includes('接口密钥') && t.view.body.includes('选择大模型'));
    await t.env.window._owDoSaveAndTestLlm();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(t.log.saves[0])), { id: 'p1', enabled: true, api_key: 'sk-secret-123' });
    assert.strictEqual(t.keyBox.value, '', '密钥输入框必须立刻清空');
    assert.ok(!t.view.body.includes('sk-secret-123'), '密钥不得出现在界面里');
    assert.ok(t.view.footer.includes('data-on="_owGoStep(4)">下一步'), '连接成功后应可下一步');
    const fail = boot({ licenseValid: true, packImported: true, testResult: { success: false, message: '401' } });
    await fail.open();
    fail.env.window._owGoStep(3);
    await fail.env.window._owDoSaveAndTestLlm();
    assert.ok(fail.view.body.includes('连接失败：401'));
    assert.ok(!fail.view.footer.includes('data-on="_owGoStep(4)">下一步') && fail.view.footer.includes('保存并测试连接'), '连接失败不能点下一步');
    assert.ok(fail.view.footer.includes('稍后配置'), '仍可稍后配置');
  });

  await test('⑦ 第四步「打开数据导入」直达数据接入的三步导入视图', async () => {
    const t = boot({ licenseValid: true, packImported: true });
    await t.open();
    t.env.window._owGoStep(4);
    assert.ok(t.view.body.includes('导入第一份数据') && t.view.footer.includes('打开数据导入'));
    t.env.window._owOpenImport();
    assert.deepStrictEqual([t.env.context._dgPipelineView, t.log.pages[0]], ['operator', 'page-data-gateway']);
  });

  await test('⑧ 开工清单：按库状态打勾；读不到按未完成；全部完成后隐藏；操作员不显示', async () => {
    const env = loadRenderer(['src/renderer/pages/page-dashboard.js'], { window: { api: {} } });
    const list = env.window.dashStartupChecklist;
    const none = list({});
    assert.strictEqual(none.items.length, 5);
    assert.ok(none.items.every((i) => !i.done) && !none.allDone, '读不到状态时全部按未完成');
    const some = list({ license: true, processes: true, providers: false, batches: false, tasks: false });
    assert.strictEqual(JSON.stringify(some.items.map((i) => i.done)), JSON.stringify([true, true, false, false, false]));
    const all = list({ license: true, processes: true, providers: true, batches: true, tasks: true });
    assert.strictEqual(all.allDone, true);
    const card = env.context._startupChecklistCard;
    assert.ok(card({ license: true }, false).includes('开工清单'));
    assert.strictEqual(card({ license: true, processes: true, providers: true, batches: true, tasks: true }, false), '', '全部完成后应隐藏');
    assert.strictEqual(card({ license: false }, true), '', '操作员不显示');
    assert.ok(/去配置/.test(card({ license: true, processes: true }, false)), '每个未完成项有直达按钮');
  });

  console.log(`[V68-S1-ONBOARDING-STEPS] ${passed}/${passed + failed} 通过`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
