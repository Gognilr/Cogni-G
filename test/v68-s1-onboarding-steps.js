'use strict';

/**
 * V6.8 S1-6 · 首启向导与驾驶舱「开工清单」（R19 / R20）；R27（2026-09-30）去掉大模型一步，
 * 首启向导改为三步（许可证 → 工艺包 → 首份数据），首次安装不需要设置大模型接口。
 *
 *   ① 管理员三步条；不再有「安装演示数据」「配置大模型」两步（演示走沙盘，大模型按需配置）；
 *   ② 打包版正式模式且没有有效许可证：许可证一步不可跳过（无「暂时跳过」、弹窗不可点遮罩关闭），
 *      非打包版（开发/测试）可以跳过——UI 冒烟不被卡；
 *   ③ 打包版正式模式没有有效许可证 → 自动打开向导（哪怕本机展示过、库里已有任务）；有效许可证 → 不再打扰；
 *   ④ 许可证导入失败停在这一步并显示原因；成功则进入工艺包；
 *   ⑤ 该挡的仍挡：必需许可证的一步，任何入口（含直接调用 _owGoStep）都越不过去；
 *   ⑥ R27：向导全程不读、不写、不测任何大模型配置（不调 listProviders / saveProvider / testConnection，
 *      没有密钥输入框）；装配完工艺包直接进入「导入第一份数据」；
 *      该挡的仍挡：开工清单仍列「配置大模型」，没有已启用模型时「选择发送方式」的在线直发仍不可选并给配置入口；
 *   ⑦ 第三步「打开数据导入」直达数据接入的三步导入视图；
 *   ⑧ 开工清单：五项按库状态打勾；读不到的按未完成；全部完成后整张卡隐藏；操作员不显示；
 *   ⑨ V6.9 U9：第一步改为「激活软件」——同页给出本机机器码与复制、申请说明、选文件即激活（粘贴为辅）；
 *      读不到机器码如实提示；机器不符给出重新签发的下一步；该挡的仍挡（页脚无越过按钮、不可点遮罩关闭）。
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
  const log = { imports: [], saves: [], tests: [], lists: 0, pages: [], opened: 0, copied: [], fingerprintReads: 0, profiles: [] };
  const storage = over.storage || new Map();
  if (over.seen) storage.set('__onboarding_completed_v2', '1');
  const keyBox = { value: 'sk-secret-123' };
  const licenseBox = { value: over.licenseText === undefined ? '{"lic":1}' : over.licenseText };
  const env = loadRenderer(['src/renderer/pages/onboarding-wizard.js'], {
    currentUserInfo: { role: over.role || 'admin' },
    localStorage: { setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key) },
    fmtInt: (v) => String(v),
    gwButton: (o) => `<button${o.disabled ? ' disabled' : ''} data-on="${o.onclick}">${o.label}</button>`,
    gwAction: Object.assign(() => '', { on: (e, a) => `data-action="${e}:${a}"` }),
    showModal: (title, body, footer, _wide, opts) => { Object.assign(view, { title, body, footer, opts: opts || null }); },
    switchPage: (id) => { log.pages.push(id); },
    chooseProcessConflictResolution: async () => ({ action: 'skip' }),
    document: {
      getElementById: (id) => (id === 'owApiKey' ? keyBox : id === 'owLicenseText' ? licenseBox : null),
      createElement: () => {
        const el = { style: {}, files: [{ name: 'x.lic' }], listeners: {}, addEventListener(ev, fn) { el.listeners[ev] = fn; }, click() { if (el.listeners.change) el.listeners.change(); } };
        return el;
      },
      body: { appendChild() {}, removeChild() {} },
    },
    FileReader: function () {
      const r = this;
      r.readAsText = () => { setImmediate(() => r.onload({ target: { result: over.fileText === undefined ? '{}' : over.fileText } })); };
    },
    navigator: { clipboard: { writeText: async (txt) => { log.copied.push(txt); } } },
    window: {
      _appPackaged: over.packaged, _runtimeMode: over.mode || 'PRODUCTION',
      icon: () => '<i></i>',
      withCapability: async (_k, _r, cb) => cb('tok'),
      api: {
        license: {
          getStatus: async () => ({ valid: !!over.licenseValid }),
          getMachineFingerprint: async () => {
            log.fingerprintReads++;
            if (over.fingerprintThrows) throw new Error('wmi failed');
            return { fingerprint: over.fingerprint === undefined ? 'FP-TEST-123' : over.fingerprint };
          },
          import: async (text) => { log.imports.push(text); return over.importResult || { ok: true, status: { valid: true } }; },
        },
        pack: {
          listBundled: async () => ({ ok: true, data: over.packs || [{ file: 'fcc.cgpack', imported: !!over.packImported, manifest: { process_code: 'fcc', pack_name: '催化裂化' } }] }),
          importBundled: async () => ({ ok: true, data: { manifest: { process_code: 'fcc', pack_name: '催化裂化' } } }),
        },
        sourceProfile: {
          list: async filter => {
            log.profiles.push(filter);
            return { ok: true, data: over.profiles || [] };
          },
        },
        model: {
          listProviders: async () => { log.lists++; return over.providers || [{ id: 'p1', name: '云端A', model_name: 'm', enabled: false, is_default: false, provider_type: 'cloud' }]; },
          saveProvider: async (c) => { log.saves.push(c); return { ok: true }; },
          testConnection: async (id) => { log.tests.push(id); return over.testResult || { success: true, message: 'ok' }; },
        },
        task: { list: async () => ({ tasks: over.hasTasks ? [{ id: 1 }] : [] }) },
        runtime: { getMode: async () => ({ ok: true, data: { mode: 'PRODUCTION', packaged: !!over.packaged } }) },
      },
    },
  });
  const open = async () => { await env.window.onboardingOpen(); };
  return { env, view, log, keyBox, licenseBox, open, storage };
}

(async () => {
  // V6.9 I2 / R30：在「选择工艺包」与「导入第一份数据」之间插入可跳过的「导入位号表」，步骤条为四步。
  await test('① 管理员四步条（含可跳过的导入位号表），且不再有「安装演示数据」「配置大模型」两步', async () => {
    const t = boot({ licenseValid: true, packImported: true });
    await t.open();
    for (const label of ['激活软件', '选择工艺包', '导入位号表', '导入第一份数据']) assert.ok(t.view.body.includes(label), `缺少步骤：${label}`);
    assert.ok(!/演示/.test(t.view.body + t.view.footer), '不得再出现演示数据的说法');
    assert.ok(!t.view.body.includes('配置大模型'), '首启向导不得再有配置大模型一步（R27）');
    assert.ok(!t.view.body.includes('flow-step-no">5<'), '步骤条只有四步');
  });

  await test('② 打包版正式模式无许可证：不可跳过；非打包版可跳过', async () => {
    const req = boot({ packaged: true, mode: 'PRODUCTION', licenseValid: false });
    await req.open();
    assert.ok(req.view.body.includes('验证并导入') && !req.view.footer.includes('下一步') && !req.view.footer.includes('暂时跳过') && !req.view.footer.includes('跳过本向导'));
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
    assert.ok(a.view.body.includes('激活软件'), '应自动打开向导');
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
    assert.ok(bad.view.body.includes('许可证验证失败：签名无效') && bad.view.body.includes('激活软件'), '失败应停在许可证一步并给出原因');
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
    assert.ok(t.view.body.includes('owLicenseText') && t.view.body.includes('验证并导入'), '仍应停在激活一步（有许可证输入框和「验证并导入」）');
    assert.ok(!t.view.body.includes('选择随包工艺包') && !t.view.body.includes('owProviderSelect'), '不得越到工艺包 / 大模型一步');
    const dev = boot({ packaged: false, mode: 'DEVELOPMENT', licenseValid: false });
    await dev.open();
    dev.env.window._owGoStep(2);
    assert.ok(dev.view.body.includes('选择随包工艺包'), '非打包版可以跳过');
  });

  await test('⑥ R27：向导不碰大模型配置，装配完工艺包直达首份数据；该挡的仍挡', async () => {
    const fs = require('fs');
    const path = require('path');
    const t = boot({ packaged: true, licenseValid: false, packImported: false });
    await t.open();
    await t.env.window._owDoImportLicense();
    t.env.window._owSelectPack('fcc.cgpack');
    await t.env.window._owDoImportPack();
    // V6.9 I2：装配完工艺包进入可跳过的「导入位号表」，跳过即到首份数据
    assert.ok(t.view.body.includes('导入工厂位号表') && t.view.footer.includes('没有点表，先跳过'), '装配完工艺包应进入可跳过的导入位号表');
    t.env.window._owGoStep(4);
    assert.ok(t.view.body.includes('导入第一份数据') && t.view.footer.includes('打开数据导入'), '跳过位号表应进入导入第一份数据');
    for (let n = 1; n <= 4; n++) { t.env.window._owGoStep(n); assert.ok(!/owApiKey|owProviderSelect|接口密钥/.test(t.view.body), `第 ${n} 步不得出现大模型配置`); }
    assert.deepStrictEqual([t.log.lists, t.log.saves.length, t.log.tests.length], [0, 0, 0], '向导不得读取、保存或测试大模型配置');
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'onboarding-wizard.js'), 'utf8');
    assert.ok(!/api\.model\.|_owDoSaveAndTestLlm|_owLlmBody|onboarding\.selectProvider/.test(src), '向导源码不得再接入大模型配置接口');
    // 该挡的仍挡：大模型只是挪到「用时再配」，不是不需要
    const dash = loadRenderer(['src/renderer/pages/page-dashboard.js'], { window: { api: {} } });
    const item = dash.window.dashStartupChecklist({}).items.find((i) => i.key === 'model');
    assert.ok(item && item.label === '配置大模型' && item.button === '去配置', '开工清单仍须列出配置大模型并给直达按钮');
    const tc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'pages', 'page-task-center.js'), 'utf8');
    assert.ok(/var onlineDisabled = !hasOnlineProviders;/.test(tc), '没有在线可用模型时在线直发必须不可选（云端模型还须配置凭据）');
    assert.ok(tc.includes("gwAction('task.goToModelConfig')") && tc.includes('暂无已启用的大模型'), '没有已启用模型时必须给前往模型配置的入口');
  });

  await test('⑦ 第四步「打开数据导入」直达数据接入的三步导入视图', async () => {
    const t = boot({ licenseValid: true, packImported: true });
    await t.open();
    t.env.window._owGoStep(4);
    assert.ok(t.view.body.includes('导入第一份数据') && t.view.footer.includes('打开数据导入'));
    t.env.window._owOpenImport();
    assert.deepStrictEqual([t.env.window._dgOnboardingImport.processCode, t.log.pages[0]], ['fcc', 'page-data-gateway']);
  });

  await test('首启：激活后中断仍继续，只有完成或明确跳过才记录', async () => {
    const storage = new Map([['__onboarding_shown_v1', '1']]);
    const initial = boot({ packaged: true, storage });
    await initial.env.window.onboardingMaybeAutoShow();
    await initial.env.window._owDoImportLicense();
    assert.strictEqual(storage.size, 1, '打开或激活不表示完成');
    const resumed = boot({ packaged: true, licenseValid: true, storage });
    await resumed.env.window.onboardingMaybeAutoShow();
    assert.ok(resumed.view.body.includes('选择随包工艺包'));
    resumed.env.window._owSkip();
    assert.strictEqual(storage.get('__onboarding_completed_v2'), '1');
    const skipped = boot({ packaged: true, licenseValid: true, storage });
    await skipped.env.window.onboardingMaybeAutoShow();
    assert.strictEqual(skipped.view.body, '');
  });

  await test('首启：只按所选工艺已发布位号档案恢复到首份数据', async () => {
    const t = boot({ licenseValid: true, packImported: true, profiles: [{ current_mapping_revision: 3 }] });
    await t.open();
    const filter = t.log.profiles[0];
    assert.deepStrictEqual([filter.process_code, filter.status, filter.source_system_code], ['fcc', 'approved', 'PLANT_TAG_LIST']);
    assert.ok(t.view.footer.includes('打开数据导入'));
    t.env.window._owOpenImport();
    assert.strictEqual(t.storage.get('__onboarding_completed_v2'), '1');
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

  await test('⑨ V6.9 U9：未激活时同页给出机器码 → 申请说明 → 选文件即激活；读不到机器码如实提示；机器不符给下一步', async () => {
    // 必需环境：机器码、复制、申请说明、可关闭稍后再来、选文件入口都在第一页；页脚不给「下一步 / 暂时跳过」
    const a = boot({ packaged: true, licenseValid: false });
    await a.open();
    assert.ok(a.view.body.includes('激活软件') && a.view.body.includes('FP-TEST-123'), '未激活时必须显示本机机器码');
    for (const s of ['复制机器码', '向授权人员申请本机许可证', '下次打开会回到这一页', '选择许可证文件并激活', 'owLicenseText']) {
      assert.ok(a.view.body.includes(s), `激活页缺少：${s}`);
    }
    assert.ok(!/下一步|暂时跳过/.test(a.view.footer), '必需环境未激活时页脚不得给出越过激活的按钮');
    assert.strictEqual(a.view.opts && a.view.opts.dismissible, false, '必需环境未激活时弹窗不可点遮罩关闭');
    a.env.window._owCopyMachineCode();
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(a.log.copied, ['FP-TEST-123'], '复制的必须是本机机器码');

    // 读不到机器码（服务返回 unknown / 接口抛错）：不显示空码，如实提示
    for (const over of [{ fingerprint: 'unknown' }, { fingerprintThrows: true }]) {
      const b = boot(Object.assign({ packaged: true, licenseValid: false }, over));
      await b.open();
      assert.ok(b.view.body.includes('暂时读不到本机机器码') && !b.view.body.includes('owMachineCode'), '读不到机器码必须如实提示：' + JSON.stringify(over));
      b.env.window._owCopyMachineCode();
      assert.deepStrictEqual(b.log.copied, [], '没有机器码时不得复制任何内容');
    }

    // 选择文件即验证导入：不需要再点一次「验证并导入」
    const c = boot({ packaged: true, licenseValid: false, fileText: '  {"payload":"p","signature":"s"}\n' });
    await c.open();
    c.env.window._owPickLicenseFile();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.deepStrictEqual(c.log.imports, ['{"payload":"p","signature":"s"}'], '选中文件后应直接用文件内容验证导入');
    assert.ok(c.view.body.includes('选择随包工艺包'), '文件验证通过后应进入工艺包');
    const empty = boot({ packaged: true, licenseValid: false, fileText: '   ' });
    await empty.open();
    empty.env.window._owPickLicenseFile();
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(empty.log.imports.length, 0, '空文件不得调用导入');
    assert.ok(empty.view.body.includes('所选文件是空的'), '空文件应如实提示');

    // 机器不符：保留服务端原因，并指明拿本页机器码重新签发；仍停在激活页
    const d = boot({ packaged: true, licenseValid: false, importResult: { ok: false, error: '许可证绑定的机器指纹不匹配：此许可证不适用于当前计算机' } });
    await d.open();
    await d.env.window._owDoImportLicense();
    assert.ok(d.view.body.includes('机器指纹不匹配') && d.view.body.includes('请把本页的机器码发给授权人员重新签发'), '机器不符应给出重新签发的下一步');
    assert.ok(d.view.body.includes('FP-TEST-123') && !d.view.body.includes('选择随包工艺包'), '机器不符应停在激活页');

    // 已激活：不再读取机器码
    const e = boot({ packaged: true, licenseValid: true });
    await e.open();
    assert.strictEqual(e.log.fingerprintReads, 0, '已激活时不需要读取机器码');
  });

  await test('T22_REOPEN_IMPORTED_PACK_SELECTS_MOST_RECENT', async () => {
    const x = boot({ licenseValid:true, packImported:true });
    await x.open();
    await x.env.window._owGoStep(2);
    assert.match(x.view.footer,/下一步/);
    assert.ok(!/先选择.*工艺/.test(x.view.footer));
    await x.env.window._owGoStep(3);
    assert.ok(!/请先选择工艺/.test(x.view.body));
    const y=boot({licenseValid:true,packs:[
      {file:'older.cgpack',imported:true,imported_order:2,manifest:{process_code:'old',pack_name:'较早工艺'}},
      {file:'newer.cgpack',imported:true,imported_order:8,manifest:{process_code:'new',pack_name:'最近工艺'}}
    ]});
    await y.open(); await y.env.window._owGoStep(2);
    assert.match(y.view.body,/<option[^>]*value="newer.cgpack"[^>]*selected/);
  });
  console.log(`[V68-S1-ONBOARDING-STEPS] ${passed}/${passed + failed} 通过`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
