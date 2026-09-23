'use strict';

/**
 * V6.3 Q1：产品化聚合与快速账套建立（S115/S117）。
 * 该领域只接收主测试运行器显式传入的依赖，避免继续膨胀 run-tests.js。
 */
async function runProductizationQuicksetup({
  R, path, fs, db, section, t, skip, assert, assertEq, assertNotNull,
}) {
  section('S115 V5.1 纯后端产品化聚合（U1/D1/S1/S3）');
  {
    let demoSvc111, scaleSvc111;
    try { ({ demoDataService: demoSvc111 } = require(path.join(R, 'dist/services/demo-data-service'))); } catch (e) {}
    try { ({ scaleupService: scaleSvc111 } = require(path.join(R, 'dist/services/scaleup-service'))); } catch (e) {}
    if (!demoSvc111 || !scaleSvc111 || !db) {
      for (let _i = 0; _i < 4; _i++) skip('S115 依赖缺失');
    } else {
      await t('S115-1 demo status 返回账套 id、激活态和明细总数', () => {
        demoSvc111.installNeedleCokeDemoData();
        const status = demoSvc111.getStatus();
        assertEq(status.installed, true);
        assert(typeof status.supported_process_code === 'string' && status.supported_process_code.length > 0,
          'demo status 应声明配套业务数据的工艺作用域，供首启向导避免跨工艺安装演示数据');
        // 演示经济账套由 database.ts 的 seedBuiltinNeedleCokeDemo 在库初始化时
        // 无条件播种（不受 T2-1 的 isEconomicsEnabled() 门控——那个门控只管
        // 「一键清除后重装」这条路径，不管建库时的内置种子），故 book_id 恒存在。
        assert(status.book_id > 0, '演示账套 book_id 应存在');
        assert(typeof status.book_active === 'boolean', 'book_active 应为布尔值');
        const sum = Object.values(status.summary).reduce((acc, n) => acc + n, 0);
        assertEq(status.installed_detail_count, sum);
      });
      await t('S115-2 scaleup projectSummary 返回三级完整度和最近推演摘要容器', () => {
        const project = db.prepare("SELECT id FROM scaleup_projects WHERE name='针状焦三级放大演示项目'").get();
        assertNotNull(project, '演示放大项目应存在');
        const summary = scaleSvc111.getProjectSummary(project.id);
        assertNotNull(summary, '项目摘要应存在');
        const dashboardContract = require(path.join(R, 'src/renderer/pages/scaleup-dashboard-contract.js'));
        const normalized = dashboardContract.normalizeSummary(summary);
        assertEq(Object.keys(normalized.level_completion).length, 3);
        assertEq(normalized.level_completion.lab.level, 'lab');
        assert(typeof normalized.level_completion.lab.completion_pct === 'number', '小试完整度应为数字');
        assert(Object.prototype.hasOwnProperty.call(summary, 'latest_run'), '应返回 latest_run');
        assert(Object.prototype.hasOwnProperty.call(summary, 'pi_similarity'), '应返回 pi_similarity');
        const metrics = dashboardContract.latestMetrics({
          risk: { risk_screening_index: 0.2 },
          econ: { roi: 0.35 },
        });
        assertEq(metrics.risk_screening_index, 0.2, '页面必须从 latest_run.risk 消费风险筛查指数');
        assertEq(metrics.roi, 0.35, '页面必须从 latest_run.econ 消费 ROI');
        const pageSrc = fs.readFileSync(path.join(R, 'src/renderer/pages/page-scaleup-center.js'), 'utf-8');
        assert(pageSrc.includes('ScaleupDashboardContract.normalizeSummary'), '驾驶舱必须消费统一 DTO adapter');
        assert(!/gwParseNum\(run\.failure_probability\)/.test(pageSrc), '驾驶舱不得继续读取 latest_run 顶层失败概率');
      });
      await t('S115-3 level current values 使用三表各自真实值列并附元数据', () => {
        const project = db.prepare("SELECT id FROM scaleup_projects WHERE name='针状焦三级放大演示项目'").get();
        const level = db.prepare("SELECT level FROM scaleup_levels WHERE project_id=? AND process_code IS NOT NULL ORDER BY id LIMIT 1").get(project.id);
        const current = scaleSvc111.getLevelCurrentValues(project.id, level.level);
        assert(current.task.id > 0, '应返回最近任务');
        assert(Array.isArray(current.fields) && current.fields.length > 0, '应返回字段实际值');
        assert(current.fields.every(f => ['process', 'raw_material', 'product'].includes(f.source)), 'source 应为三层之一');
      });
      await t('S115-4 dashboard/scaleup 新 IPC 已注册并由 preload 暴露', () => {
        const dashboardSrc = fs.readFileSync(path.join(R, 'src/main/ipc/dashboard.ts'), 'utf-8');
        const scaleupSrc = fs.readFileSync(path.join(R, 'src/main/ipc/scaleup.ts'), 'utf-8');
        const preloadSrc = fs.readFileSync(path.join(R, 'src/main/preload.ts'), 'utf-8');
        assert(dashboardSrc.includes("ipcMain.handle('dashboard:sceneSummary'"), '应注册 sceneSummary');
        assert(scaleupSrc.includes("ipcMain.handle('scaleup:projectSummary'"), '应注册 projectSummary');
        assert(scaleupSrc.includes("ipcMain.handle('scaleup:getLevelCurrentValues'"), '应注册 getLevelCurrentValues');
        assert(preloadSrc.includes("ipcRenderer.invoke('dashboard:sceneSummary')"), 'preload 应暴露 sceneSummary');
      });
    }
  }

  // ── S117 V5.1 G2 econ:quickSetup 快速账套建立 ───────────────────────────
  // 本域直接 require econIpc117.registerEconHandlers 并捕获真实 handler 调用
  // （见下方 S117-1），完全绕开 economics-module.ts 的单一注册边界与其
  // isEconomicsEnabled() 门控；quickSetupForProcess 依赖的 econ_items/
  // econ_field_links 又是 database.ts 在建库时无条件播种（不受 T2-1 的
  // demo:install 门控影响）。两条路径都不受总开关状态影响，故本域不必
  // 也不应按开关分流——经济模块关闭态下它照常跑，且应该通过。
  section('S117 V5.1 G2 econ:quickSetup 快速账套建立');
  {
    // 用 demo 数据种子提供 econ_items + econ_field_links 测试素材
    let demoSvc117, econIpc117, capabilityManager117, quickSetupHandler117, ipcContext117;
    try { ({ demoDataService: demoSvc117 } = require(path.join(R, 'dist/services/demo-data-service'))); } catch (e) {}
    try { econIpc117 = require(path.join(R, 'dist/main/ipc/econ')); } catch (e) {}
    try { ({ capabilityManager: capabilityManager117 } = require(path.join(R, 'dist/main/ipc-capabilities'))); } catch (e) {}
    try { ipcContext117 = require(path.join(R, 'dist/main/ipc-context')); } catch (e) {}
    if (!db || !demoSvc117 || !econIpc117 || !capabilityManager117 || !ipcContext117) {
      for (let _i = 0; _i < 7; _i++) skip('S117 依赖缺失（db / demo-data-service / econ ipc）');
    } else {
      const previousUser117 = ipcContext117.getCurrentUser();
      ipcContext117.setCurrentUser({ id: 1, username: 's117_admin', display_name: 'S117 Admin', role: 'admin' });
      // 安装演示数据以确保 econ_items + econ_field_links 有数据
      demoSvc117.installNeedleCokeDemoData();

      // 捕获注册的真实 IPC handler 后直接调用。这样既覆盖 handler 鉴权/参数解析，
      // 也保持测试在同一隔离 Electron 主进程与数据库内完成。
      await t('S117-1 quickSetup 已注册为可调用 IPC handler', () => {
        const { ipcMain } = require('electron');
        const originalHandle = ipcMain.handle;
        const handlers = new Map();
        ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
        try { econIpc117.registerEconHandlers({}); } finally { ipcMain.handle = originalHandle; }
        quickSetupHandler117 = handlers.get('econ:quickSetup');
        assert(typeof quickSetupHandler117 === 'function', '应注册 econ:quickSetup handler');
        assertNotNull(capabilityManager117, '应加载 capability manager');
      });

      const invokeQuickSetup117 = (params, token) => quickSetupHandler117({}, params, token);
      const demoQuickParams117 = { process_code: 'needle_coke', product_price: 1000, main_raw_price: 200, electricity_price: 0.6, steam_price: 55, gas_price: 3.5 };

      await t('S117-2 quickSetup IPC 无 capability token 必须阻断', () => {
        const res = invokeQuickSetup117(demoQuickParams117);
        assertEq(res.ok, false, '无 token 不得写入');
        assertEq(res.errorCode, 'CAPABILITY_REQUIRED', '应返回 capability 错误');
      });

      await t('S117-3 quickSetup IPC 写入演示工艺并返回来源化结果', () => {
        const token = capabilityManager117.issue('econ.edit', 1);
        const res = invokeQuickSetup117(demoQuickParams117, token);
        assertEq(res.ok, true, 'IPC 应成功');
        assertEq(res.data.process_code, 'needle_coke', '返回目标工艺');
        assert(Array.isArray(res.data.prices), '应返回 prices');
        assert(Array.isArray(res.data.gaps), '应返回 gaps');
        const rows = db.prepare('SELECT item_code FROM econ_prices WHERE book_id=?').all(res.data.book_id);
        assert(rows.length > 0, 'IPC 应真实写入价格表');
      });

      await t('S117-4 quickSetup IPC 参数非法必须不落库', () => {
        const before = db.prepare("SELECT COUNT(*) AS n FROM econ_price_books WHERE name = '快速账套（估算）'").get().n;
        const token = capabilityManager117.issue('econ.edit', 1);
        const res = invokeQuickSetup117({ ...demoQuickParams117, product_price: -1 }, token);
        assertEq(res.ok, false, '非法价格必须失败');
        assertEq(res.errorCode, 'INVALID_PARAM', '应返回参数错误');
        assertEq(db.prepare("SELECT COUNT(*) AS n FROM econ_price_books WHERE name = '快速账套（估算）'").get().n, before, '非法调用不得新增账套');
      });

      await t('S117-5 quickSetup IPC 返回值与数据库账套一致', () => {
        const token = capabilityManager117.issue('econ.edit', 1);
        const res = invokeQuickSetup117(demoQuickParams117, token);
        assertEq(res.ok, true, 'IPC 应成功');
        const book = db.prepare('SELECT name FROM econ_price_books WHERE id=?').get(res.data.book_id);
        assertEq(book.name, res.data.book_name, '返回账套应真实存在');
        assert(res.data.prices.every(p => typeof p.source === 'string' && p.source.length > 0), '每个价格必须有来源');
      });

      await t('S117-6 quickSetup 双工艺隔离：只写目标工艺/共享字段条目，不写另一工艺条目', () => {
        const stamp = 's117_' + Date.now();
        const pcA = stamp + '_A';
        const pcB = stamp + '_B';
        const sharedField = stamp + '_shared_fc';
        const aProductField = stamp + '_a_prod_fc';
        const aRawField = stamp + '_a_raw_fc';
        const aPowerField = stamp + '_a_power_fc';
        const aFallbackField = stamp + '_a_fallback_fc';
        const aMissingField = stamp + '_a_missing_fc';
        const bProductField = stamp + '_b_prod_fc';
        const sharedItem = stamp + '_shared_item';
        const aProductItem = stamp + '_a_product';
        const aRawItem = stamp + '_a_raw';
        const aPowerItem = stamp + '_a_power';
        const aFallbackItem = stamp + '_a_fallback';
        const aMissingItem = stamp + '_a_missing';
        const bProductItem = stamp + '_b_product';

        const insItem = db.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)');
        insItem.run(sharedItem, 'raw', 'S117共享原料', 't');
        insItem.run(aProductItem, 'product', 'S117A产品', 't');
        insItem.run(aRawItem, 'raw', 'S117A原料', 't');
        insItem.run(aPowerItem, 'energy', 'S117A电', 'kWh');
        insItem.run(aFallbackItem, 'aux', 'S117A既有缺省', 'kg');
        insItem.run(aMissingItem, 'aux', 'S117A真实缺口', 'kg');
        insItem.run(bProductItem, 'product', 'S117B产品', 't');

        const insDict = db.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit) VALUES (?, ?, ?, ?)');
        insDict.run(sharedField, 'S117共享字段', null, 't');
        insDict.run(aProductField, 'S117A产品字段', pcA, 't');
        insDict.run(aRawField, 'S117A原料字段', pcA, 't');
        insDict.run(aPowerField, 'S117A电字段', pcA, 'kWh');
        insDict.run(aFallbackField, 'S117A缺省字段', pcA, 'kg');
        insDict.run(aMissingField, 'S117A缺口字段', pcA, 'kg');
        insDict.run(bProductField, 'S117B产品字段', pcB, 't');

        const insLink = db.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)');
        insLink.run(sharedField, sharedItem, 'consume');
        insLink.run(aProductField, aProductItem, 'output');
        insLink.run(aRawField, aRawItem, 'consume');
        insLink.run(aPowerField, aPowerItem, 'consume');
        insLink.run(aFallbackField, aFallbackItem, 'consume');
        insLink.run(aMissingField, aMissingItem, 'consume');
        insLink.run(bProductField, bProductItem, 'output');

        const fallbackBook = db.prepare("INSERT INTO econ_price_books (name, currency, is_active, note) VALUES (?, 'CNY', 1, ?)").run(stamp + '_fallback_book', 'S117 fallback').lastInsertRowid;
        db.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(fallbackBook, aFallbackItem, 77, 'kg');
        db.prepare('INSERT OR REPLACE INTO econ_prices (book_id, item_code, unit_price, unit) VALUES (?, ?, ?, ?)').run(fallbackBook, bProductItem, 9999, 't');

        const resIpc = invokeQuickSetup117({
          process_code: pcA,
          product_price: 1000,
          main_raw_price: 200,
          electricity_price: 0.6,
          steam_price: 55,
          gas_price: null
        }, capabilityManager117.issue('econ.edit', 1));
        assertEq(resIpc.ok, true, '双工艺 IPC 调用应成功');
        const res = resIpc.data;

        assertEq(res.process_code, pcA, '返回体应带目标 process_code');
        const rows = db.prepare('SELECT item_code, unit_price FROM econ_prices WHERE book_id=?').all(res.book_id);
        const codes = new Set(rows.map(r => r.item_code));
        assert(codes.has(aProductItem), '应写 A 产品');
        assert(codes.has(aRawItem), '应写 A 原料');
        assert(codes.has(aPowerItem), '应写 A 电价');
        assert(codes.has(sharedItem), '应写共享字段条目');
        assert(codes.has(aFallbackItem), '应写 A 既有缺省价条目');
        assert(!codes.has(aMissingItem), '真实缺口无价格时不应写伪价格');
        assert(!codes.has(bProductItem), '不得写另一工艺 B 条目');

        const sourceMap = Object.fromEntries(res.prices.map(p => [p.item_code, p.source]));
        assertEq(sourceMap[aProductItem], 'five_price_product', '产品应标记五价来源');
        assertEq(sourceMap[aRawItem], 'five_price_raw', '原料应标记五价来源');
        assertEq(sourceMap[aPowerItem], 'five_price_electricity', '电价应标记五价来源');
        assertEq(sourceMap[aFallbackItem], 'existing_default', '既有价格兜底应标记 existing_default');
        const missingGap = res.gaps.find(g => g.item_code === aMissingItem);
        assertNotNull(missingGap, '真实缺口应进入 gaps');
        assertEq(missingGap.source, 'missing', '真实缺口 source 应为 missing');
        const fallbackGap = res.gaps.find(g => g.item_code === aFallbackItem);
        assertNotNull(fallbackGap, '既有缺省兜底也应进入 gaps 说明');
        assertEq(fallbackGap.source, 'existing_default', '兜底缺口 source 应为 existing_default');
        assertEq(fallbackGap.pack_default_price, 77, '兼容字段 pack_default_price 应承载既有兜底价格');
      });

      await t('S117-7 quickSetup 重复调用幂等：同一快速账套更新，不重复建账套且价格随入参刷新', () => {
        const stamp = 's117_idem_' + Date.now();
        const pc = stamp + '_PC';
        const field = stamp + '_prod_fc';
        const item = stamp + '_prod_item';
        db.prepare('INSERT OR REPLACE INTO econ_items (item_code, item_type, name, default_unit) VALUES (?, ?, ?, ?)').run(item, 'product', 'S117幂等产品', 't');
        db.prepare('INSERT OR REPLACE INTO field_dictionary (field_code, field_name, process_code, unit) VALUES (?, ?, ?, ?)').run(field, 'S117幂等字段', pc, 't');
        db.prepare('INSERT OR REPLACE INTO econ_field_links (field_code, item_code, link_role) VALUES (?, ?, ?)').run(field, item, 'output');

        const beforeBooks = db.prepare("SELECT COUNT(*) AS n FROM econ_price_books WHERE name='快速账套（估算）'").get().n;
        const firstIpc = invokeQuickSetup117({ process_code: pc, product_price: 11, main_raw_price: 2, electricity_price: 3, steam_price: 4, gas_price: null }, capabilityManager117.issue('econ.edit', 1));
        const secondIpc = invokeQuickSetup117({ process_code: pc, product_price: 22, main_raw_price: 2, electricity_price: 3, steam_price: 4, gas_price: null }, capabilityManager117.issue('econ.edit', 1));
        assertEq(firstIpc.ok, true, '首次 IPC 调用应成功');
        assertEq(secondIpc.ok, true, '重复 IPC 调用应成功');
        const first = firstIpc.data;
        const second = secondIpc.data;
        const afterBooks = db.prepare("SELECT COUNT(*) AS n FROM econ_price_books WHERE name='快速账套（估算）'").get().n;
        assertEq(second.book_id, first.book_id, '重复调用应复用同一快速账套');
        assertEq(afterBooks, Math.max(beforeBooks, 1), '快速账套不应重复创建');
        const price = db.prepare('SELECT unit_price FROM econ_prices WHERE book_id=? AND item_code=?').get(second.book_id, item);
        assertEq(price.unit_price, 22, '重复调用应刷新目标条目价格');
      });
      ipcContext117.setCurrentUser(previousUser117);
    }
  }
}

module.exports = { run: runProductizationQuicksetup };
