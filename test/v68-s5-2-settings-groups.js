'use strict';

/**
 * V6.8 S5-2（R25）：系统设置与保密审计分组。只动前端入口，后端服务 / IPC / preload 一个不删。
 *   ① 系统设置六组：许可证与账户 / 大模型与路由 / 数据与备份 / 沙盘培训 / 数据与支持 / 危险操作，逐项断言归属；
 *   ② 演示数据归入沙盘培训；危险操作（超级开发者密码、一键清库）在最底部，且内容默认折叠；
 *   ③ 管理员专属项（用户管理 / 训练沙箱 / 危险操作）对非管理员不出现，且不留空组；每个导航项都有渲染分支（可达）；
 *   ④ 保密与审计两组：「记录」（审计日志、合规报告）与「外发与知识配置」（脱敏规则、字段分级、隐私与外发治理、策略模板、提示词模板、本地知识库）；
 *   ⑤ 「反哺语料」页不可达（无页签、无渲染分支、设置页无跳转入口），语料照常后台积累（后端通道仍在）；
 *   ⑥ 「系统设置 → 数据与支持 → 语料导出」一个按钮，可用，且走原导出服务（corpus.exportSFT / exportDPO）；
 *   ⑦ 英文词条齐全；⑧ 收据：亮色截图与全部变异反例收据落在 docs/V6.8/取证/运行产物/S5-2-*
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let failed = 0;
let total = 0;
async function test(name, run) {
  total++;
  try { await run(); console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.message || error)); }
}

const settingsSrc = read('src/renderer/pages/page-settings.js');
const auditSrc = read('src/renderer/pages/page-audit-center.js');
const en = read('src/renderer/locales/en.js');

function mountSettings(role, extra) {
  return loadRenderer(['src/renderer/pages/page-settings.js'], {
    currentUserInfo: { id: 1, role },
    getPageContentEl: () => null,
    document: { getElementById: () => null, addEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [] },
    ...(extra || {}),
  });
}
// vm 里的数组与本进程不是同一个 realm，先过一遍 JSON 再做 deepStrictEqual
const groupsOf = (s) => JSON.parse(JSON.stringify(s.context._settingsNavGroups().map((g) => ({ title: g.title, keys: g.items.map((i) => i.key) }))));
const ADMIN_GROUPS = [
  { title: '许可证与账户', keys: ['license', 'security', 'appearance', 'users'] },
  { title: '大模型与路由', keys: ['model_config', 'ai_routing', 'ml_bundle'] },
  { title: '数据与备份', keys: ['storage', 'backup', 'plant_calendar', 'watermark'] },
  { title: '沙盘培训', keys: ['sandbox', 'demo_data'] },
  { title: '数据与支持', keys: ['corpus_export', 'release', 'health'] },
  { title: '危险操作', keys: ['danger_zone'] },
];

(async () => {
  try {
    await test('① 系统设置六组，组名与顺序固定，管理员视图下每组归属逐项一致', () => {
      assert.deepStrictEqual(groupsOf(mountSettings('admin')), ADMIN_GROUPS);
    });

    await test('① 许可证与账户组：许可证 / 安全与通知 / 外观与语言 / 用户管理', () => {
      const g = groupsOf(mountSettings('admin')).find((x) => x.title === '许可证与账户');
      assert.deepStrictEqual(g.keys, ['license', 'security', 'appearance', 'users']);
    });

    await test('② 演示数据归入「沙盘培训」，不再在数据组里', () => {
      const gs = groupsOf(mountSettings('admin'));
      assert.ok(gs.find((g) => g.title === '沙盘培训').keys.includes('demo_data'));
      assert.ok(gs.filter((g) => g.title !== '沙盘培训').every((g) => !g.keys.includes('demo_data')), '演示数据不得出现在别的组');
      assert.ok(/key: 'sandbox',\s*icon: 'flask', label: '训练沙箱'/.test(settingsSrc), '训练沙箱页签仍在');
    });

    await test('② 危险操作是最后一组且只含危险操作一项（放最底部）', () => {
      const s = mountSettings('admin');
      const gs = s.context._settingsNavGroups();
      const last = gs[gs.length - 1];
      assert.strictEqual(last.title, '危险操作');
      assert.deepStrictEqual(JSON.parse(JSON.stringify(last.items.map((i) => i.key))), ['danger_zone']);
      assert.strictEqual(last.items[0].danger, true);
    });

    await test('② 危险操作内容默认折叠：不渲染超级密码与一键清库按钮，展开后才出现', async () => {
      const s = mountSettings('admin', { window: { api: { setting: { getSuperDevPasswordStatus: async () => ({ isSet: true }) } } } });
      const tab = { innerHTML: '' };
      await s.context.renderDangerZoneTab(tab);
      assert.ok(tab.innerHTML.includes('settings.toggleDangerZone'), '应有展开按钮');
      assert.ok(!tab.innerHTML.includes('settings.openClearDatabaseModal'), '折叠时不得有一键清库按钮');
      assert.ok(!tab.innerHTML.includes('settings.openSetSuperDevPasswordModal'), '折叠时不得有超级密码按钮');
      assert.ok(!tab.innerHTML.includes('超级开发者密码'), '折叠时不露超级密码区');
      // 点展开
      s.window.document = { getElementById: () => tab };
      s.context.document = { getElementById: () => tab };
      s.actions['settings.toggleDangerZone']();
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(tab.innerHTML.includes('settings.openClearDatabaseModal'), '展开后应有一键清库按钮');
      assert.ok(tab.innerHTML.includes('settings.openSetSuperDevPasswordModal'), '展开后应有超级密码按钮');
    });

    await test('② 每次从别的页签再进入危险操作，都回到折叠态（同页重渲染复位模块状态）', async () => {
      const s = mountSettings('admin', { window: { api: { setting: { getSuperDevPasswordStatus: async () => ({ isSet: false }) } } } });
      const tab = { innerHTML: '' };
      s.context.document = { getElementById: () => tab };
      s.actions['settings.toggleDangerZone']();
      await new Promise((r) => setTimeout(r, 20));
      assert.strictEqual(s.context._dangerZoneExpanded, true);
      s.context.switchSettingsTab('appearance');
      s.context.switchSettingsTab('danger_zone');
      assert.strictEqual(s.context._dangerZoneExpanded, false, '重新进入应折叠');
    });

    await test('③ 非管理员：看不到用户管理 / 训练沙箱 / 危险操作，且不留空组', () => {
      const gs = groupsOf(mountSettings('operator'));
      const all = gs.flatMap((g) => g.keys);
      for (const k of ['users', 'sandbox', 'danger_zone']) assert.ok(!all.includes(k), `非管理员不应看到 ${k}`);
      assert.ok(gs.every((g) => g.keys.length > 0), '不得有空组');
      assert.deepStrictEqual(gs.find((g) => g.title === '沙盘培训').keys, ['demo_data']);
      assert.ok(!gs.some((g) => g.title === '危险操作'));
    });

    await test('③ 导航里的每一项都有渲染分支（可达性按新入口图）', () => {
      const body = settingsSrc.slice(settingsSrc.indexOf('function renderSettingsTabContent'));
      const keys = groupsOf(mountSettings('admin')).flatMap((g) => g.keys);
      for (const k of keys) assert.ok(new RegExp(`currentSettingsTab === '${k}'`).test(body), `页签 ${k} 没有渲染分支`);
    });

    await test('③ 原有页签一个不丢（只是换了组）', () => {
      const keys = groupsOf(mountSettings('admin')).flatMap((g) => g.keys).sort();
      const before = ['appearance', 'security', 'watermark', 'model_config', 'ai_routing', 'ml_bundle', 'storage', 'backup', 'demo_data', 'plant_calendar',
        'release', 'health', 'license', 'users', 'sandbox', 'danger_zone'];
      for (const k of before) assert.ok(keys.includes(k), `原页签 ${k} 丢了`);
    });

    // ④ 审计两组 ───────────────────────────────────────────────────────────
    await test('④ 保密与审计分两组：「记录」与「外发与知识配置」，页签归属逐项一致', () => {
      const a = loadRenderer(['src/renderer/pages/page-audit-center.js'], { document: { getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {} } });
      const groups = JSON.parse(JSON.stringify(a.context.AUDIT_TAB_GROUPS.map((g) => ({ title: g.title, tabs: g.tabs.map((x) => x[0]) }))));
      assert.deepStrictEqual(groups, [
        { title: '记录', tabs: ['audits', 'compliance'] },
        { title: '外发与知识配置', tabs: ['rules', 'classification', 'privacy', 'templates', 'prompt', 'knowledge'] },
      ]);
    });

    await test('④ 页签栏按分组渲染，不再有「高级」折叠开关', () => {
      assert.ok(/AUDIT_TAB_GROUPS\.map\(/.test(auditSrc), '页签栏应由分组表生成');
      assert.ok(!/audit\.toggleAdvanced|auditToggleAdvanced|_auditAdvancedMode/.test(auditSrc), '「高级」折叠开关应已撤');
      assert.ok(auditSrc.includes(`data-audit-group="' + (gi === 0 ? 'records' : 'config') + '"`) && auditSrc.includes('t(g.title)'), '两组都应有可见的组标题');
    });

    // ⑤ 反哺语料页不可达 ────────────────────────────────────────────────────
    await test('⑤ 「反哺语料」页不可达：无页签、无渲染分支、未知旧页签回落', () => {
      const a = loadRenderer(['src/renderer/pages/page-audit-center.js'], { document: { getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {} } });
      assert.ok(!a.context.AUDIT_TAB_GROUPS.some((g) => g.tabs.some((x) => x[0] === 'corpus')), '页签表里不得有 corpus');
      assert.ok(!/auditCenterTab === 'corpus'/.test(auditSrc), '不得有 corpus 渲染分支');
      assert.ok(!/tabBtn\('corpus'/.test(auditSrc));
      assert.ok(!/id="corpusStatsPanel"|id="corpusListPanel"/.test(auditSrc), '页面容器不得再渲染');
      assert.ok(/_knownAuditTab/.test(auditSrc) && /auditCenterTab = 'rules'/.test(auditSrc), '旧状态里的 corpus 页签要回落');
      assert.ok(/s\.tab === 'corpus'\) \? 'rules'/.test(auditSrc), '恢复页面状态时 corpus 要回落');
    });

    await test('⑤ 设置页不再有通往反哺语料页的跳转入口；导航与命令面板里没有该页', () => {
      assert.ok(!/goToCorpusStats/.test(settingsSrc), '设置页的「查看语料统计」跳转应已撤');
      assert.ok(!/auditCenterTab = 'corpus'/.test(read('src/renderer/app.js') + settingsSrc));
      const html = read('src/renderer/index.html');
      assert.ok(!/data-page="page-corpus|反哺语料/.test(html), '导航里不得有反哺语料入口');
    });

    await test('⑤ 后端不删：语料照常后台积累，导出通道与 preload 仍在', () => {
      const preload = read('src/main/preload.ts');
      assert.ok(/corpus:exportSFT/.test(preload) && /corpus:exportDPO/.test(preload), 'preload 的导出通道须在');
      const ipcDir = path.join(root, 'src', 'main', 'ipc');
      const ipcText = fs.readdirSync(ipcDir).filter((n) => /\.ts$/.test(n)).map((n) => fs.readFileSync(path.join(ipcDir, n), 'utf8')).join('\n');
      assert.ok(/'corpus:exportSFT'/.test(ipcText) && /'corpus:exportDPO'/.test(ipcText), '主进程的导出处理须在');
    });

    // ⑥ 导出按钮 ─────────────────────────────────────────────────────────────
    await test('⑥ 导出入口在「数据与支持」组，单个按钮、未禁用', () => {
      const s = mountSettings('admin');
      const gs = groupsOf(s);
      assert.ok(gs.find((g) => g.title === '数据与支持').keys.includes('corpus_export'));
      assert.ok(/currentSettingsTab === 'corpus_export'\) \{\s*tabEl\.innerHTML = renderCorpusExportSection\(\)/.test(settingsSrc.replace(/\r/g, '')));
      const html = s.context.renderCorpusExportSection();
      assert.strictEqual((html.match(/<button/g) || []).length, 1, '语料导出页只有一个按钮');
      assert.ok(html.includes('settings.exportCorpus') && !/disabled/.test(html), '按钮应可用');
    });

    await test('⑥ 点按钮打开导出弹层；两个导出按钮最终调用原服务 corpus.exportSFT / exportDPO 并带上最低质量分', async () => {
      const calls = [];
      const api = { corpus: {
        exportSFT: async (m) => { calls.push(['sft', m]); return { ok: true, data: { path: 'x.jsonl', count: 3 } }; },
        exportDPO: async (m) => { calls.push(['dpo', m]); return { ok: true, data: { path: 'y.jsonl', count: 2 } }; },
      } };
      const input = { value: '60' };
      const s = loadRenderer(['src/renderer/pages/page-settings.js', 'src/renderer/pages/page-audit-center.js'], {
        currentUserInfo: { id: 1, role: 'admin' },
        document: { getElementById: (id) => (id === 'corpusExportMinScore' ? input : null), addEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [] },
        window: { api },
      });
      s.actions['settings.exportCorpus']();
      assert.strictEqual(s.modals.length, 1, '应弹出导出弹层');
      const m = s.modals[0];
      assert.ok(m.body.includes('id="corpusExportMinScore"'), '应有最低质量分输入');
      assert.ok(m.footer.includes('settings.exportCorpusSft') && m.footer.includes('settings.exportCorpusDpo'), '应有两种导出按钮');
      await s.actions['settings.exportCorpusSft']();
      await new Promise((r) => setTimeout(r, 20));
      await s.actions['settings.exportCorpusDpo']();
      await new Promise((r) => setTimeout(r, 20));
      assert.deepStrictEqual(calls, [['sft', 60], ['dpo', 60]]);
      assert.ok(s.toasts.some((x) => /已导出到/.test(x.message) && x.type === 'success'), '应提示导出成功');
    });

    // ⑦ 英文词条 ────────────────────────────────────────────────────────────
    await test('⑦ 新增的分组名与按钮文案都有英文词条', () => {
      for (const k of ['记录', '外发与知识配置', '许可证与账户', '大模型与路由', '数据与备份', '数据与支持', '语料导出', '导出反哺语料', '导出语料', '展开', '沙盘培训', '危险操作']) {
        assert.ok(new RegExp(`^\\s*["']${k}["']:`, 'm').test(en), `en.js 缺词条：${k}`);
      }
    });

    // ⑧ 收据 ─────────────────────────────────────────────────────────────────
    await test('⑧ 收据：两页亮色截图（PNG、非空）与全部变异反例收据（每条红在预期断言、源文件逐字节还原）', () => {
      const base = path.join(root, 'docs', 'V6.8', '取证', '运行产物');
      const dirs = fs.readdirSync(base).filter((n) => /^S5-2-\d{8}$/.test(n)).sort();
      assert.ok(dirs.length >= 1, '没有 S5-2-<日期> 收据目录');
      const dir = path.join(base, dirs[dirs.length - 1]);
      const shotDir = path.join(dir, 'screenshots');
      const shots = fs.existsSync(shotDir) ? fs.readdirSync(shotDir).filter((n) => /light.*\.png$/i.test(n)) : [];
      assert.ok(shots.some((n) => /^settings-/.test(n)) && shots.some((n) => /^audit-/.test(n)), '须有系统设置与保密审计两页的亮色截图');
      for (const sName of shots) {
        const buf = fs.readFileSync(path.join(shotDir, sName));
        assert.ok(buf.length > 10000 && buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a', `${sName} 不是有效 PNG`);
      }
      const cxDir = path.join(dir, 'counterexamples');
      const cx = fs.existsSync(cxDir) ? fs.readdirSync(cxDir).filter((n) => /^cx-s5-2-.*\.txt$/.test(n)) : [];
      assert.ok(cx.length >= 20, `变异反例收据只有 ${cx.length} 份`);
      for (const f of cx) {
        const text = fs.readFileSync(path.join(cxDir, f), 'utf8');
        assert.ok(/restored_identical=yes/.test(text), `${f} 没有逐字节还原`);
        assert.ok(/预期转红（任一）：.* → 是/.test(text), `${f} 没有红在预期断言`);
      }
    });

    console.log(`v68-s5-2-settings-groups: ${total - failed} 通过，${failed} 失败`);
    if (failed) process.exitCode = 1;
  } catch (error) {
    console.error(error && error.stack || error);
    process.exitCode = 1;
  }
})();
