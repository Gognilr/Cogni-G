'use strict';

/**
 * V6.8 S1-7 · 图谱人话与减负（R20）。
 *
 *   ① 许可被拒时只说人话：不含 `cognigraph.edit` 之类功能码、不含版本档位码、不含已授权功能清单，并指向「系统设置 → 许可证」
 *      （无证 / 有证但缺该功能两种情形；requireFeature 与 requireFeatureIfLicensed 都改）；
 *   ② 主进程与渲染层的许可功能中文名同一份口径（键与文案逐条一致）；
 *   ③ 加节点弹窗：所属区域是下拉，关联字段是下拉且只列「本工艺尚未绑定」的字段（已被占用的不出现），没有自由输入的字段编码框；
 *   ④ 「退役管理」界面入口已删（菜单项、动作、函数），主进程 handler 仍保留；
 *   ⑤ 「工厂日历」不在图谱工具栏，改到「系统设置 → 工厂日历」；「事件记录」只在「更多」菜单里；
 *   ⑥ 节点检查器：层级提示不带 layerN；敏感级显示中文；停用设备类目不再露编码；
 *   ⑦ 组态检查弹层没有原始 JSON；
 *   该挡的仍挡：
 *   ⑧ 许可判定本身不变——无证 / 缺功能仍然抛错，有该功能则放行（改的只是话术）。
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { app } = require('electron');
const { loadRenderer } = require('./helpers/renderer-vm');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0;
let failed = 0;
async function test(name, run) {
  try { await run(); passed++; console.log('  ✓ ' + name); }
  catch (error) { failed++; console.error('  ✗ ' + name + '\n    ' + (error && error.stack || error)); }
}

app.whenReady().then(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-v68-s1-gh-'));
  try {
    app.setPath('userData', dir);
    const database = require(path.join(root, 'dist', 'main', 'database'));
    database.initDatabase(path.join(dir, 'gh.db'));
    const license = require(path.join(root, 'dist', 'services', 'license-service'));
    const svc = license.licenseService;
    const original = svc.getLicenseStatus;
    const withStatus = (status, run) => { svc.getLicenseStatus = () => status; try { return run(); } finally { svc.getLicenseStatus = original; } };
    const NO_LICENSE = { valid: false, in_grace_period: false, tier: null, features: [] };
    const NO_FEATURE = { valid: true, in_grace_period: false, tier: 'standard', features: ['ml.train', 'scaleup'] };
    const HAS_FEATURE = { valid: true, in_grace_period: false, tier: 'enterprise', features: ['cognigraph.edit'] };
    const messageOf = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };

    await test('① 许可被拒只说人话：无功能码、无档位码、无已授权清单，指向系统设置 → 许可证', async () => {
      const cases = [
        ['无证', withStatus(NO_LICENSE, () => messageOf(() => svc.requireFeature('cognigraph.edit')))],
        ['缺功能', withStatus(NO_FEATURE, () => messageOf(() => svc.requireFeature('cognigraph.edit')))],
        ['缺功能（分层页级）', withStatus(NO_FEATURE, () => messageOf(() => svc.requireFeatureIfLicensed('graph.retire')))],
      ];
      for (const [label, message] of cases) {
        assert.ok(message, `${label}：应抛错`);
        assert.ok(/系统设置 → 许可证/.test(message), `${label}：应指向「系统设置 → 许可证」：${message}`);
        assert.ok(!/cognigraph|graph\.retire|ml\.train|scaleup|standard|enterprise|已授权功能/.test(message), `${label}：不得外露内部码 / 档位 / 清单：${message}`);
      }
      assert.ok(/工艺图谱编辑/.test(cases[0][1]) && /工艺图谱编辑/.test(cases[1][1]), '应写中文功能名');
      assert.ok(/尚未导入有效的许可证/.test(cases[0][1]) && /不包含/.test(cases[1][1]));
    });

    await test('② 主进程与渲染层的许可功能中文名同一份口径', async () => {
      const sandbox = { window: {}, module: { exports: {} } };
      vm.createContext(sandbox);
      vm.runInContext(read('src/renderer/human-labels.js'), sandbox);
      const table = sandbox.window.HumanLabels && sandbox.window.HumanLabels.enumLabel;
      assert.ok(table, '渲染层人语表不可用');
      for (const [key, label] of Object.entries(license.LICENSE_FEATURE_LABELS)) {
        assert.strictEqual(sandbox.window.HumanLabels.enumLabel('licenseFeature', key), label, `功能 ${key} 的中文名两边不一致`);
      }
    });

    await test('⑧ 该挡的仍挡：无证 / 缺功能仍抛错，有该功能则放行', async () => {
      assert.ok(withStatus(NO_LICENSE, () => messageOf(() => svc.requireFeature('cognigraph.edit'))));
      assert.ok(withStatus(NO_FEATURE, () => messageOf(() => svc.requireFeature('cognigraph.edit'))));
      assert.strictEqual(withStatus(HAS_FEATURE, () => messageOf(() => svc.requireFeature('cognigraph.edit'))), null);
      // 分层页级：无证放行（既有语义），缺功能仍挡
      assert.strictEqual(withStatus(NO_LICENSE, () => messageOf(() => svc.requireFeatureIfLicensed('scaleup'))), null);
      assert.ok(withStatus(NO_FEATURE, () => messageOf(() => svc.requireFeatureIfLicensed('graph.retire'))));
    });

    const graphFiles = ['src/renderer/pages/feature-page-modules.js', 'src/renderer/pages/process-graph-state.js', 'src/renderer/pages/process-graph-api.js', 'src/renderer/pages/process-graph-view.js', 'src/renderer/pages/page-process-graph.js'];
    const doc = { addEventListener() {}, removeEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }), body: { appendChild() {} } };

    await test('③ 加节点弹窗：区域/字段是下拉，字段只列本工艺尚未绑定的，没有自由输入的字段编码框', async () => {
      const env = loadRenderer(graphFiles, {
        document: doc,
        window: {
          api: {
            dict: { listFields: async () => ({ ok:true, data: [
              { field_code: 'F_FREE', field_name: '反应温度' },
              { field_code: 'F_BOUND', field_name: '已被占用的字段' },
              { field_code: 'F_FREE2', field_name: '反应压力' },
            ] }) },
            graph: {
              listAllBoundMetrics: async () => ({ ok:true, data: [{ field_code: 'F_BOUND', node_id: 'n1' }] }),
              listAreaDefs: async () => ({ ok:true, data: [{ area_code: 'AREA_A', area_name: '反应区' }] }),
              listStageDefs: async () => ({ ok:true, data: [] }),
            },
          },
        },
      });
      await env.call('pgAddNodeDialog', 10, 20);
      const html = env.modals[0].body;
      assert.ok(/<select id="pgAddNodeArea"/.test(html) && /<select id="pgAddNodeField"/.test(html), '区域与字段必须是下拉');
      assert.ok(!/<input id="pgAddNodeField"|<input id="pgAddNodeArea"/.test(html), '不得再有自由输入的字段编码框 / 区域框');
      assert.ok(html.includes('>反应温度<') && html.includes('>反应压力<') && html.includes('>反应区<'), '应列出未绑定字段与区域的中文名');
      assert.ok(!html.includes('F_BOUND') && !html.includes('已被占用的字段'), '已被其他节点占用的字段不得出现');
      assert.ok(!/如：TEMP_REACT_01|如：AREA-A|node_code/.test(html), '不得再有编码示例 / node_code 字样');
    });

    const pg = read('src/renderer/pages/page-process-graph.js');
    await test('④ 「退役管理」界面入口已删，主进程 handler 也已删除（2026-09-30 负责人裁定）', async () => {
      assert.ok(!/pgCheckRetirement|pgRetireOldTables|'pg\.retireOldTables'|checkRetirement|退役管理/.test(pg), '图谱页仍有退役管理入口/函数');
      assert.ok(!/ipcMain\.handle\('graph:(?:retireOldTables|getRetirementStatus)'/.test(read('src/main/ipc/graph.ts')), '主进程退役 handler 应已删除');
    });

    await test('⑤ 工厂日历移到系统设置；事件记录只在「更多」菜单里', async () => {
      assert.ok(!/gwAction\('pg\.openPlantCalendar'\)/.test(pg) && !/'pg\.openPlantCalendar'/.test(pg), '图谱工具栏不应再有工厂日历');
      assert.ok(!/gwAction\('pg\.openDeviceEventPanel'\)/.test(pg), '工具栏不应再有事件记录按钮');
      assert.ok(/_pgMgmtMenuItem\(t\('事件记录'\), 'deviceEvents'/.test(pg) && /key === 'deviceEvents'/.test(pg), '「更多」菜单里应有事件记录');
      const settings = read('src/renderer/pages/page-settings.js');
      assert.ok(/key: 'plant_calendar'[\s\S]{0,60}工厂日历/.test(settings) && /'settings\.openPlantCalendar'/.test(settings) && /pgOpenPlantCalendar\(sel\.value\)/.test(settings), '系统设置里应有工厂日历入口');
      assert.ok(/window\.pgOpenPlantCalendar = async function \(explicitProcessCode\)/.test(pg), '工厂日历弹窗应支持指定工艺');
    });

    await test('⑥ 节点检查器：层级提示无 layerN；敏感级中文；停用设备类目不露编码', async () => {
      const hint = (pg.match(/var _PG_NODE_LAYER_HINT = \{[\s\S]*?\};/) || [''])[0];
      assert.ok(hint && !/layer\d/.test(hint), `层级提示仍带 layerN：${hint}`);
      assert.ok(!/escapeHtml\(m\.sensitivity_level \|\| 'medium'\)|escapeHtml\(f\.sensitivity_level \|\| ''\)/.test(pg), '敏感级不得直接输出原始枚举');
      assert.ok(/function _pgSensLabel/.test(pg));
      const env = loadRenderer(graphFiles, { document: doc, window: { api: {} } });
      const label = env.context._pgSensLabel;
      assert.deepStrictEqual(['low', 'medium', 'high', 'critical', undefined].map((l) => label(l)), ['低', '中', '高', '极敏感', '中']);
      assert.ok(!/escapeHtml\(currentClass\) \+ ' ' \+ t\('\(已停用\)'\)/.test(pg), '停用设备类目不得再显示编码');
    });

    await test('⑦ 组态检查弹层没有原始 JSON', async () => {
      const start = pg.indexOf('function _pgReadinessCheckHtml');
      const body = pg.slice(start, pg.indexOf('\nfunction ', start + 10));
      assert.ok(body.length > 500, '取不到组态检查渲染函数');
      assert.ok(!/JSON\.stringify|<pre|JSON\.parse/.test(body), '组态检查里不得渲染原始 JSON');
    });
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  console.log(`[V68-S1-GRAPH-HUMANIZE] ${passed}/${passed + failed} 通过`);
  app.exit(failed ? 1 : 0);
}).catch((error) => { console.error(error); app.exit(1); });
