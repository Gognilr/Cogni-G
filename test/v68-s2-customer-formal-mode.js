'use strict';

/**
 * V6.8 S2-4 · 客户只有正式模式（R19，⚠ P0）：干净客户包首启不问、固定 PRODUCTION；沙盘新库固定 DEMO。
 *
 * 此前打包版首启弹「这台机器怎么用」三选一——客户可能选到「开发调试」，随后库里被植入演示数据；
 * 沙盘里的新库同样要问一遍，而售前 / 培训在沙盘里其实只该拿到演示模式。本门守：
 *   ① 首启决定表 `decideFirstRunMode`：逐分支（含优先级），干净客户包 → auto PRODUCTION，沙盘新库 → auto DEMO；
 *   ② 干净客户包判据 `isCleanCustomerPackage`：已打包且包内没有 `resources/seed-db`；带语料的内部功能测试包、未打包都不算；
 *   ③ 该挡的仍挡（不能因为「不问」就丢掉原有边界）：
 *      · 显式环境变量 / 冒烟实例 / 库已存在 → 一律不动（不改已有库的模式、不覆盖显式指定）；
 *      · 内部功能测试包与未打包 → 仍然询问（研发 / 正式二元对照要用）；
 *      · 用户关掉询问仍不给默认值（原有 A4 边界）；
 *   ④ 端到端：新库按自动决定落 PRODUCTION → 演示样本一条都没有、演示数据安装被硬拒并留审计；
 *      沙盘新库落 DEMO → 演示数据安装成功；两个库互不串（生产库演示数据仍为 0）；
 *   ⑤ 正式模式「第一次分析不被卡」（逐条核对 isProductionMode 各分支）：
 *      · 空库 + 已注册工艺 → 文件来源任务能建（evidence_status=file_source），没有工艺才拒（人话提示）；
 *      · 无模型 → resolveActiveQualifiedModel 只返回「不可用」而不抛错（分析照常进行、披露「未用 ML」）；
 *      · 同一份任务在 PRODUCTION 与 DEVELOPMENT 下提交分析的结果一致（没有被生产模式额外卡住）；
 *      · 反例：关联假设值（ASSUMED）的任务在 PRODUCTION 下仍被挡，DEVELOPMENT 放行；
 *   ⑥ 沙盘许可证种子：验签通过才导入；篡改的种子不导入；库里已有许可证不覆盖；种子文件用后即删。
 *
 * 用法：npx electron --no-sandbox test/v68-s2-customer-formal-mode.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
function countDemoHistorianContributions(db, packId) {
  return Number(db.prepare(`SELECT COUNT(DISTINCT c.field_id || ':' || c.sampled_second || ':' || c.batch_id) AS n
    FROM historian_observation_contributions c JOIN historian_import_batches b USING(batch_id) WHERE b.pack_id=?`).get(packId).n);
}
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${(e && e.message) || e}`); }
}
function freshDb(database, dir, name) {
  try { database.closeDatabase(); } catch (e) { /* 首次没开过 */ }
  return database.initDatabase(path.join(dir, name));
}

app.whenReady().then(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-s24-'));
  // ③ 读的是 app.getPath('userData') 下有没有主库。不隔离就会读到本机 %APPDATA%\Electron 里的遗留库，
  // 把「未打包 → 仍要问」误判成「主库已存在 → 跳过」（2026-10-01 Windows 本机实测；干净容器里恰好没有这份库）。
  app.setPath('userData', path.join(tmpDir, 'userData'));
  try {
    delete process.env.COGNIG_RUNTIME_MODE;
    const database = require(path.join(root, 'dist', 'main', 'database'));
    const runtimeMode = require(path.join(root, 'dist', 'services', 'runtime-mode-service'));
    const prompt = require(path.join(root, 'dist', 'main', 'first-run-mode-prompt'));
    const residue = require(path.join(root, 'dist', 'main', 'seed-db-residue'));
    const seedLic = require(path.join(root, 'dist', 'main', 'sandbox-license-seed'));
    const { initializeSeedData } = require(path.join(root, 'dist', 'services', 'seed-data'));
    const { demoDataService } = require(path.join(root, 'dist', 'services', 'demo-data-service'));
    const provenance = require(path.join(root, 'dist', 'shared', 'demo-provenance'));

    // ── ① 首启决定表 ─────────────────────────────────────────────────────────
    const base = { smoke: false, envMode: '', dbExists: false, sandboxActive: false, cleanCustomerPackage: false };
    const decide = (over) => prompt.decideFirstRunMode({ ...base, ...over });
    check('① 干净客户包 + 全新库 → 不问，固定 PRODUCTION', () => {
      const d = decide({ cleanCustomerPackage: true });
      assert.deepStrictEqual([d.action, d.mode], ['auto', 'PRODUCTION']);
    });
    check('① 沙盘新库 → 不问，固定 DEMO（即使是干净客户包）', () => {
      for (const clean of [false, true]) {
        const d = decide({ sandboxActive: true, cleanCustomerPackage: clean });
        assert.deepStrictEqual([d.action, d.mode], ['auto', 'DEMO'], `clean=${clean}`);
      }
    });
    check('① 未打包 / 内部功能测试包 → 仍然询问（研发 / 正式二元对照要用）', () => {
      assert.strictEqual(decide({}).action, 'prompt');
    });
    check('① 该挡的仍挡：冒烟实例 → 跳过（优先于一切，不因干净包而改模式）', () => {
      for (const over of [{ smoke: true, cleanCustomerPackage: true }, { smoke: true, sandboxActive: true }]) {
        assert.strictEqual(decide(over).action, 'skip');
      }
    });
    check('① 该挡的仍挡：显式 COGNIG_RUNTIME_MODE → 跳过（不覆盖显式指定，客户包也不改写）', () => {
      for (const over of [{ envMode: 'DEMO', cleanCustomerPackage: true }, { envMode: 'PRODUCTION', sandboxActive: true }, { envMode: ' DEVELOPMENT ' }]) {
        assert.strictEqual(decide(over).action, 'skip', JSON.stringify(over));
      }
    });
    check('① 该挡的仍挡：库已存在 → 跳过（不改已有库的运行模式，含复制了生产库的沙盘）', () => {
      for (const over of [{ dbExists: true, cleanCustomerPackage: true }, { dbExists: true, sandboxActive: true }, { dbExists: true }]) {
        assert.strictEqual(decide(over).action, 'skip', JSON.stringify(over));
      }
    });

    // ── ② 干净客户包判据 ─────────────────────────────────────────────────────
    const resDir = path.join(tmpDir, 'resources');
    fs.mkdirSync(resDir, { recursive: true });
    check('② 已打包且包内没有 seed-db → 干净客户包', () => {
      assert.strictEqual(residue.isCleanCustomerPackage({ isPackaged: true, resourcesPath: resDir }), true);
    });
    check('② 已打包但带随包语料（内部功能测试包）→ 不算干净包', () => {
      fs.mkdirSync(path.join(resDir, 'seed-db'));
      assert.strictEqual(residue.isCleanCustomerPackage({ isPackaged: true, resourcesPath: resDir }), false);
      fs.rmSync(path.join(resDir, 'seed-db'), { recursive: true });
    });
    check('② 该挡的仍挡：未打包一律不算；连资源目录都不知道时不冒进', () => {
      assert.strictEqual(residue.isCleanCustomerPackage({ isPackaged: false, resourcesPath: resDir }), false);
      assert.strictEqual(residue.isCleanCustomerPackage({ isPackaged: true, resourcesPath: '' }), false);
      assert.strictEqual(residue.isCleanCustomerPackage({ isPackaged: true, resourcesPath: null }), false);
      assert.strictEqual(residue.isCleanCustomerPackage({ isPackaged: true }), false);
    });
    check('② 判据与语料植入同源：包内有无语料目录的判断就是 planSeedDatabaseAction 的 skip_no_corpus', () => {
      const plan = residue.planSeedDatabaseAction({ srcDir: path.join(resDir, 'seed-db'), dataDir: tmpDir, appVersion: '0', keepExisting: false });
      assert.strictEqual(plan.action, 'skip_no_corpus');
      assert.strictEqual(residue.SEED_DB_DIR_NAME, 'seed-db');
    });

    // ── ③ 真实进程内的接线：applyAutomaticFirstRunMode / shouldPromptFirstRunMode ──
    check('③ 未打包（本测试进程）→ 不自动定模式，仍要问；已有自动选择后不再问', () => {
      runtimeMode._resetFirstRunModeSelectionForTests();
      assert.strictEqual(prompt.applyAutomaticFirstRunMode(), null, '未打包的开发 / 测试进程不该被自动定成任何模式');
      assert.strictEqual(prompt.shouldPromptFirstRunMode(), true);
      runtimeMode.setFirstRunModeSelection('PRODUCTION');
      assert.strictEqual(prompt.shouldPromptFirstRunMode(), false, '已经定下来还要问');
      runtimeMode._resetFirstRunModeSelectionForTests();
    });
    check('③ 该挡的仍挡：用户关掉询问仍不给默认值（原有边界不因自动决定而松动）', () => {
      const electron = require('electron');
      const original = electron.dialog.showMessageBoxSync;
      try {
        electron.dialog.showMessageBoxSync = (opts) => opts.cancelId;
        assert.strictEqual(prompt.promptFirstRunMode(), null);
        assert.strictEqual(runtimeMode.getFirstRunModeSelection(), null);
      } finally { electron.dialog.showMessageBoxSync = original; runtimeMode._resetFirstRunModeSelectionForTests(); }
    });
    check('③ index.ts：自动决定早于询问，询问早于建库', () => {
      const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const index = strip(fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8'));
      const auto = index.indexOf('applyAutomaticFirstRunMode()');
      const ask = index.indexOf('promptFirstRunMode()');
      const boot = index.indexOf('bootstrapApp()');
      assert.ok(auto > 0 && ask > auto && boot > ask, `顺序不对：auto=${auto} ask=${ask} boot=${boot}`);
    });

    // ── ④ 端到端：新库按自动决定落模式 ─────────────────────────────────────────
    runtimeMode._resetFirstRunModeSelectionForTests();
    runtimeMode.setFirstRunModeSelection(decide({ cleanCustomerPackage: true }).mode);
    const prodDb = freshDb(database, tmpDir, 'prod.db');
    initializeSeedData();
    const prodMode = runtimeMode.getActiveMode(prodDb);
    const prodDemoSamples = countDemoHistorianContributions(prodDb, provenance.BUILTIN_DEMO_PACK_ID);
    const prodTasks = prodDb.prepare('SELECT COUNT(*) AS n FROM analysis_tasks').get().n;
    const prodAuditDetail = JSON.parse((prodDb.prepare("SELECT detail_json FROM audit_logs WHERE action_code IN ('RUNTIME_PRODUCTION_INITIALIZED','RUNTIME_MODE_INITIALIZED') ORDER BY id LIMIT 1").get() || {}).detail_json || '{}');
    check('④ 干净客户包首启 → 库是 PRODUCTION，演示样本与任务一条都没有', () => {
      assert.strictEqual(prodMode, 'PRODUCTION');
      assert.strictEqual(prodDemoSamples, 0);
      assert.strictEqual(prodTasks, 0);
      assert.strictEqual(prodAuditDetail.mode_source, 'first_run_prompt', `模式来源记成 ${prodAuditDetail.mode_source}`);
    });
    check('④ 该挡的仍挡：正式库安装演示数据被硬拒，并留审计', () => {
      assert.throws(() => demoDataService.installNeedleCokeDemoData(), /生产模式.*演示/);
      const blocked = prodDb.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action_code = 'PRODUCTION_DEMO_SEED_BLOCKED'").get().n;
      assert.ok(blocked >= 1, '被拒的演示安装没有留下审计');
      assert.strictEqual(countDemoHistorianContributions(prodDb, provenance.BUILTIN_DEMO_PACK_ID), 0);
    });

    // ⑤ 第一次分析不被卡：先在 PRODUCTION 库里逐条核对
    const { taskRepository } = require(path.join(root, 'dist', 'repositories', 'task-repository'));
    const { taskStateMachine } = require(path.join(root, 'dist', 'services', 'task-state-machine'));
    const { resolveActiveQualifiedModel } = require(path.join(root, 'dist', 'services', 'ml-model-eligibility'));
    const taskParams = (extra) => ({
      task_name: '首次分析', task_type: 'current_optimization', task_source: 'manual_create', confidentiality_level: 'normal',
      target_summary: '首次分析', creator_name: '测试员', ...extra,
    });
    check('⑤ 空库 + 没有工艺 → 建任务被拒，且是人话（不是静默失败）', () => {
      assert.throws(() => taskRepository.createTask(taskParams({})), /必须指定工艺/);
    });
    prodDb.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES ('needle_coke','针状焦',1)").run();
    check('⑤ 空库 + 已注册工艺 → 文件来源任务能建', () => {
      const t = taskRepository.createTask(taskParams({ process_code: 'needle_coke' }));
      assert.strictEqual(t.evidence_status, 'file_source');
      assert.throws(() => taskRepository.createTask(taskParams({ process_code: 'no_such_process' })), /未注册/, '该挡的仍挡：未注册的工艺仍被拒');
    });
    check('⑤ 无模型 → resolveActiveQualifiedModel 只返回「不可用」，不抛错（分析照常进行）', () => {
      const r = resolveActiveQualifiedModel('needle_coke');
      assert.strictEqual(r.eligible, false);
      assert.strictEqual(r.reasonCode, 'ML_NO_QUALIFIED_MODEL');
    });

    /** 给任务补齐提交所需的最小数据（一个允许外发的工艺参数实测值）。 */
    function seedSubmittable(db, taskId) {
      const areaId = Number(db.prepare("INSERT INTO task_device_areas (task_id,area_code,area_name,area_index) VALUES (?,'S24-AREA','区域',0)").run(taskId).lastInsertRowid);
      const stageId = Number(db.prepare("INSERT INTO task_process_stages (task_id,task_device_area_id,stage_code,stage_name,stage_index) VALUES (?,?,'S24-STAGE','工段',0)").run(taskId, areaId).lastInsertRowid);
      const unitId = Number(db.prepare("INSERT INTO task_process_units (task_id,task_process_stage_id,unit_code,unit_name,unit_type,unit_index) VALUES (?,?,'S24-UNIT','装置','unit',0)").run(taskId, stageId).lastInsertRowid);
      db.prepare("INSERT INTO task_process_metric_values (task_id,task_process_stage_id,task_process_unit_id,field_code,field_name,unit,actual_value,is_external_send) VALUES (?,?,?,'s24_temp','温度','c',1,1)")
        .run(taskId, stageId, unitId);
    }
    function tryTransition(db, taskId) {
      try { return { ok: taskStateMachine.transition(taskId, 'ready_for_review', '测试员'), error: null }; }
      catch (e) { return { ok: false, error: e.message }; }
    }
    const prodTask = taskRepository.createTask(taskParams({ process_code: 'needle_coke' }));
    seedSubmittable(prodDb, prodTask.id);
    const prodSubmit = tryTransition(prodDb, prodTask.id);

    // 同一份任务在 DEVELOPMENT 下的对照
    runtimeMode._resetFirstRunModeSelectionForTests();
    runtimeMode.setFirstRunModeSelection('DEVELOPMENT');
    const devDb = freshDb(database, tmpDir, 'dev.db');
    devDb.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES ('needle_coke','针状焦',1)").run();
    const devTask = taskRepository.createTask(taskParams({ process_code: 'needle_coke' }));
    seedSubmittable(devDb, devTask.id);
    const devSubmit = tryTransition(devDb, devTask.id);
    check('⑤ 同一份任务提交分析：PRODUCTION 与 DEVELOPMENT 结果一致（正式模式没有额外卡住第一次分析）', () => {
      assert.strictEqual(devSubmit.ok, true, `对照库（DEVELOPMENT）都提交不了：${devSubmit.error}`);
      assert.strictEqual(prodSubmit.ok, true, `PRODUCTION 卡住了第一次分析：${prodSubmit.error}`);
    });

    // 反例：假设值（ASSUMED）任务 —— PRODUCTION 仍挡、DEVELOPMENT 放行
    function seedAssumed(db, taskId) {
      db.prepare(`INSERT OR IGNORE INTO field_dictionary (field_code,field_name,unit,data_type,field_category,standard_field_type,process_code)
        VALUES ('s24_temp','S24 温度','c','number','process','temperature','needle_coke')`).run();
      db.prepare(`INSERT INTO data_lineage_records (id, entity_type, entity_id, field_code, value_kind, acquisition_source, verification_status, quality_grade, created_at)
        VALUES (?, 'task', ?, 's24_temp', 'ASSUMED', 'INTERNAL', 'UNVERIFIED', 'C', datetime('now'))`).run(`s24-${taskId}-${Date.now()}`, String(taskId));
    }
    database.closeDatabase();
    runtimeMode._resetFirstRunModeSelectionForTests();
    runtimeMode.setFirstRunModeSelection('PRODUCTION');
    const prod2 = freshDb(database, tmpDir, 'prod2.db');
    prod2.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES ('needle_coke','针状焦',1)").run();
    const assumedProd = taskRepository.createTask(taskParams({ process_code: 'needle_coke' }));
    seedSubmittable(prod2, assumedProd.id); seedAssumed(prod2, assumedProd.id);
    const assumedProdResult = tryTransition(prod2, assumedProd.id);
    runtimeMode._resetFirstRunModeSelectionForTests();
    runtimeMode.setFirstRunModeSelection('DEVELOPMENT');
    const dev2 = freshDb(database, tmpDir, 'dev2.db');
    dev2.prepare("INSERT OR IGNORE INTO process_defs (process_code,process_name,is_builtin) VALUES ('needle_coke','针状焦',1)").run();
    const assumedDev = taskRepository.createTask(taskParams({ process_code: 'needle_coke' }));
    seedSubmittable(dev2, assumedDev.id); seedAssumed(dev2, assumedDev.id);
    const assumedDevResult = tryTransition(dev2, assumedDev.id);
    check('⑤ 该挡的仍挡：含假设值（ASSUMED）的任务 PRODUCTION 仍被挡、DEVELOPMENT 放行（证明上面「一致」不是模式检查失效）', () => {
      assert.strictEqual(assumedDevResult.ok, true, `DEVELOPMENT 对照失败：${assumedDevResult.error}`);
      assert.strictEqual(assumedProdResult.ok, false, 'PRODUCTION 放行了含假设值的任务');
    });

    // ④ 沙盘新库 DEMO
    database.closeDatabase();
    runtimeMode._resetFirstRunModeSelectionForTests();
    runtimeMode.setFirstRunModeSelection(decide({ sandboxActive: true, cleanCustomerPackage: true }).mode);
    const sandboxDb = freshDb(database, tmpDir, 'sandbox.db');
    check('④ 沙盘新库 → DEMO，演示数据安装成功；生产库的演示数据仍为 0（两库互不串）', () => {
      assert.strictEqual(runtimeMode.getActiveMode(sandboxDb), 'DEMO');
      const r = demoDataService.installNeedleCokeDemoData();
      assert.ok(r && r.summary && r.summary.demo_tasks > 0 && r.summary.sop_documents > 0, '沙盘里演示数据没装上：' + JSON.stringify(r).slice(0, 300));
      assert.strictEqual(demoDataService.getStatus().installed, true);
      const prodCheck = new (require('better-sqlite3'))(path.join(tmpDir, 'prod.db'), { readonly: true });
      try {
        assert.strictEqual(countDemoHistorianContributions(prodCheck, provenance.BUILTIN_DEMO_PACK_ID), 0, '生产库被串进了演示样本');
      } finally { prodCheck.close(); }
    });

    // ── ⑥ 沙盘许可证种子 ─────────────────────────────────────────────────────
    const sbDir = path.join(tmpDir, 'sandbox-dir');
    const seedFile = path.join(sbDir, seedLic.SANDBOX_LICENSE_SEED_FILE);
    const logs = { info: () => {}, warn: () => {} };
    check('⑥ 生产库没有许可证 → 不写种子', () => {
      assert.strictEqual(seedLic.writeSandboxLicenseSeed(sbDir, ''), false);
      assert.strictEqual(seedLic.writeSandboxLicenseSeed(sbDir, null), false);
      assert.ok(!fs.existsSync(seedFile));
    });
    check('⑥ 有许可证 → 写种子；验签通过才导入；种子用后即删', () => {
      assert.strictEqual(seedLic.writeSandboxLicenseSeed(sbDir, '{"payload":"x","signature":"y"}'), true);
      let imported = null;
      const r = seedLic.applySandboxLicenseSeed(sbDir, { hasLicense: () => false, importLicense: (j) => { imported = j; }, log: logs });
      assert.strictEqual(r.status, 'imported');
      assert.strictEqual(imported, '{"payload":"x","signature":"y"}');
      assert.ok(!fs.existsSync(seedFile), '种子文件用后必须删掉');
      assert.strictEqual(seedLic.applySandboxLicenseSeed(sbDir, { hasLicense: () => false, importLicense: () => { throw new Error('不该再被调用'); }, log: logs }).status, 'no_seed');
    });
    check('⑥ 该挡的仍挡：验签不过（篡改 / 过期 / 机器不符）→ 不导入，种子照样删除', () => {
      seedLic.writeSandboxLicenseSeed(sbDir, '{"payload":"tampered","signature":"bad"}');
      const r = seedLic.applySandboxLicenseSeed(sbDir, { hasLicense: () => false, importLicense: () => { throw new Error('许可证签名验证失败'); }, log: logs });
      assert.strictEqual(r.status, 'rejected');
      assert.match(r.reason, /签名/);
      assert.ok(!fs.existsSync(seedFile), '被拒的种子也必须删除（不留许可证副本）');
    });
    check('⑥ 该挡的仍挡：沙盘库里已有许可证 → 不覆盖', () => {
      seedLic.writeSandboxLicenseSeed(sbDir, '{"payload":"x","signature":"y"}');
      const r = seedLic.applySandboxLicenseSeed(sbDir, { hasLicense: () => true, importLicense: () => { throw new Error('不该覆盖'); }, log: logs });
      assert.strictEqual(r.status, 'skipped_existing_license');
      assert.ok(!fs.existsSync(seedFile));
    });
    check('⑥ 用真实许可证服务：篡改的种子被验签拒绝，不进库', () => {
      const { licenseService } = require(path.join(root, 'dist', 'services', 'license-service'));
      seedLic.writeSandboxLicenseSeed(sbDir, JSON.stringify({ payload: Buffer.from('{"tier":"flagship","features":["scaleup"]}').toString('base64'), signature: 'AAAA' }));
      const r = seedLic.applySandboxLicenseSeed(sbDir, {
        hasLicense: () => false,
        importLicense: (j) => licenseService.importLicense(j),
        log: logs,
      });
      assert.strictEqual(r.status, 'rejected', `伪造的许可证竟被导入：${JSON.stringify(r)}`);
      assert.ok(!licenseService.getLicenseStatus().valid, '沙盘库不应因此获得有效许可证');
    });
    check('⑥ 接线：进入沙盘（非克隆）写种子；沙盘启动建库后读种子', () => {
      const sandboxSrc = fs.readFileSync(path.join(root, 'src', 'main', 'sandbox-mode.ts'), 'utf8');
      assert.ok(/writeSandboxLicenseSeed\(SANDBOX_DIR/.test(sandboxSrc), 'enterSandbox 没有写种子');
      const bootSrc = fs.readFileSync(path.join(root, 'src', 'main', 'bootstrap.ts'), 'utf8');
      const init = bootSrc.indexOf('initDatabase();');
      const seed = bootSrc.indexOf('applySandboxLicenseSeed(');
      assert.ok(init > 0 && seed > init, '种子必须在建库之后读取');
      assert.ok(/isSandboxActive\(\)/.test(bootSrc.slice(init, seed)), '只有沙盘进程才读种子');
    });

    console.log(`[V68-S2-CUSTOMER-FORMAL-MODE] 通过 ${passed.length} 项`);
    passed.forEach((name) => console.log(`  ✓ ${name}`));
    if (failed.length) {
      console.error(`[V68-S2-CUSTOMER-FORMAL-MODE] 失败 ${failed.length} 项`);
      failed.forEach((msg) => console.error(`  ✗ ${msg}`));
    }
  } catch (e) {
    console.error('[V68-S2-CUSTOMER-FORMAL-MODE] 异常：', (e && e.stack) || e);
    failed.push('异常');
  } finally {
    try { require(path.join(root, 'dist', 'main', 'database')).closeDatabase(); } catch (e) { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    app.exit(failed.length ? 1 : 0);
  }
});
