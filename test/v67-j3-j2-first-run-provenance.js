'use strict';
/**
 * TC67-J3-J2-FIRST-RUN-PROVENANCE
 * —— 首启运行模式必须由人回答，出厂演示数据必须可辨、可清。
 *
 * ## 这道门守什么（族 1「首启：客户第一天必撞」）
 *
 * | 编号 | 现象 | 根因 |
 * |---|---|---|
 * | J3 | 客户双击桌面快捷方式，新库必然落 `DEVELOPMENT` | 运行模式只能由 `COGNIG_RUNTIME_MODE` 决定，而快捷方式不带环境变量 |
 * | J2 | 81 条演示样本标成 `LEGACY_EXISTING`（人语「存量数据」）、`pack_id` 全 NULL | 写入端不写血缘两列；清除端既不碰 `historian_samples`，按包清那条路又因 NULL 恒空转 |
 *
 * ## 判据纪律（要害三条）
 *
 * 1. **「PRODUCTION 下演示计数为 0」在全新空库上本来就是 0**——单独断言它是恒真的。
 *    所以每一条「不得发生」都配了**同产物对照**证明「该事确实能发生」：
 *    B0 先在 DEVELOPMENT 库上让它**真的植入**，B4 在清除前后各数一次。
 *
 * 2. **守形态不守实现**：演示血缘按 `data_origin` 的**非证据来源取值域**判
 *    （`shared/demo-provenance` 的 `isNonEvidenceOrigin`），不把 `SYNTHETIC_DEMO`
 *    这个串当令牌硬编码；清除覆盖面按「属于这个包的行是否归零」判，不比对手写表名清单。
 *
 * 3. **J3 的能力是「不靠环境变量也能决定模式」**，不是「PRODUCTION 能跳过种子」——
 *    后者修复前就是成立的（`COGNIG_RUNTIME_MODE=PRODUCTION` 一直有效），
 *    缺的只是一条用户能走的路。A 段断言的主语因此是**选择通道**本身。
 *    ⚠ 装机态（桌面快捷方式真的双击起来）只能在真机取证里证，这道门证不了；
 *      本门守的是「通道存在且优先级正确」，装机复验的收据见 list.md。
 *
 * 用法：npx electron --no-sandbox test/v67-j3-j2-first-run-provenance.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const root = path.resolve(__dirname, '..');
const failed = [];
const passed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${(e && e.message) || e}`); }
}

/** database 模块是单例句柄：换库前必须先关，否则后一个库拿到的是前一个连接。 */
function freshDb(database, dir, name) {
  try { database.closeDatabase(); } catch (e) { /* 首次没开过 */ }
  return database.initDatabase(path.join(dir, name));
}

function countSamples(db, where, ...params) {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM historian_samples ${where}`).get(...params);
  return Number((row || {}).n || 0);
}

function firstRuntimeAudit(db) {
  return db.prepare(
    "SELECT detail_json FROM audit_logs WHERE action_code IN ('RUNTIME_PRODUCTION_INITIALIZED','RUNTIME_MODE_INITIALIZED') ORDER BY id LIMIT 1"
  ).get();
}

app.whenReady().then(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-j3j2-'));
  try {
    // 夹具卫生：本门全部结论都建立在「没人从外面钉死运行模式」之上。
    // 留着 COGNIG_RUNTIME_MODE 会让 A 段的对照失效。
    delete process.env.COGNIG_RUNTIME_MODE;

    const database = require(path.join(root, 'dist', 'main', 'database'));
    const runtimeMode = require(path.join(root, 'dist', 'services', 'runtime-mode-service'));
    const provenance = require(path.join(root, 'dist', 'shared', 'demo-provenance'));
    const { initializeSeedData } = require(path.join(root, 'dist', 'services', 'seed-data'));
    const { demoDataService } = require(path.join(root, 'dist', 'services', 'demo-data-service'));
    const firstRunPrompt = require(path.join(root, 'dist', 'main', 'first-run-mode-prompt'));

    // ── A 段 · J3：新库运行模式必须能由人的选择决定 ─────────────────────────────
    check('A0 前置：首启选择通道存在（缺了整段 A 都是恒真）', () => {
      assert.strictEqual(typeof runtimeMode.setFirstRunModeSelection, 'function', 'setFirstRunModeSelection 不在');
      assert.strictEqual(typeof runtimeMode.resolveBootstrapRuntimeMode, 'function', 'resolveBootstrapRuntimeMode 不在');
      assert.strictEqual(typeof firstRunPrompt.promptFirstRunMode, 'function', 'promptFirstRunMode 不在');
      assert.strictEqual(typeof firstRunPrompt.shouldPromptFirstRunMode, 'function', 'shouldPromptFirstRunMode 不在');
    });

    // A1：**零环境变量**，只凭一次选择，新库就必须落 PRODUCTION。
    // 这正是 J3 的能力本体：客户双击快捷方式时没有环境变量可用。
    runtimeMode._resetFirstRunModeSelectionForTests();
    runtimeMode.setFirstRunModeSelection('PRODUCTION');
    const dbProd = freshDb(database, tmpDir, 'a1-production.db');
    const prodMode = runtimeMode.getActiveMode(dbProd);
    const prodAudit = firstRuntimeAudit(dbProd);

    check('A1 只凭首启选择（零环境变量）就能把新库开成 PRODUCTION', () => {
      assert.strictEqual(process.env.COGNIG_RUNTIME_MODE || '', '', '夹具自己设了环境变量，本条结论作废');
      assert.strictEqual(prodMode, 'PRODUCTION', `新库运行模式是 ${prodMode}，首启选择没有被采纳`);
    });

    check('A3 建库审计必须说清模式是谁定的（现场排障第一问）', () => {
      assert.ok(prodAudit, '建库时没有留下运行模式初始化审计');
      const detail = JSON.parse(prodAudit.detail_json || '{}');
      assert.strictEqual(detail.mode, 'PRODUCTION');
      assert.strictEqual(detail.mode_source, 'first_run_prompt',
        `模式来源记成了 ${detail.mode_source}——答不了「用户到底看没看见那一屏」`);
    });

    // A2 同产物对照（防恒真）：同一份代码、同一个 initDatabase，不作选择就必须**不是** PRODUCTION。
    // 没有这一条，A1 可能只是因为「随便建个库都叫 PRODUCTION」。
    runtimeMode._resetFirstRunModeSelectionForTests();
    const dbDefault = freshDb(database, tmpDir, 'a2-default.db');
    const defaultMode = runtimeMode.getActiveMode(dbDefault);
    const defaultAudit = firstRuntimeAudit(dbDefault);
    check('A2 同产物对照：不作选择时新库不是 PRODUCTION（证明 A1 不恒真）', () => {
      assert.notStrictEqual(defaultMode, 'PRODUCTION', '不作选择也落 PRODUCTION——那 A1 什么都没证明');
      const detail = JSON.parse((defaultAudit || {}).detail_json || '{}');
      assert.strictEqual(detail.mode_source, 'default', `未作选择时模式来源记成了 ${detail.mode_source}`);
    });

    // A4：用户不回答**不得**有默认值。「没回答就当他选了开发模式」正是本缺陷的形态。
    check('A4 用户关掉第一屏 ⇒ 不给默认值、不落任何选择', () => {
      const electron = require('electron');
      const original = electron.dialog.showMessageBoxSync;
      runtimeMode._resetFirstRunModeSelectionForTests();
      try {
        // 桩掉对话框，模拟用户点「先退出」/ 直接关窗（cancelId 是最后一个按钮）。
        electron.dialog.showMessageBoxSync = (opts) => opts.cancelId;
        const picked = firstRunPrompt.promptFirstRunMode();
        assert.strictEqual(picked, null, '用户没回答却返回了一个模式');
        assert.strictEqual(runtimeMode.getFirstRunModeSelection(), null, '用户没回答却写下了选择');
      } finally {
        electron.dialog.showMessageBoxSync = original;
        runtimeMode._resetFirstRunModeSelectionForTests();
      }
    });

    // A5：优先级——人的选择 > 环境变量 > 默认值。
    check('A5 优先级：首启选择 > 环境变量 > 默认值', () => {
      runtimeMode._resetFirstRunModeSelectionForTests();
      delete process.env.COGNIG_RUNTIME_MODE;
      assert.strictEqual(runtimeMode.resolveBootstrapRuntimeMode(), 'DEVELOPMENT', '默认值不是 DEVELOPMENT');
      process.env.COGNIG_RUNTIME_MODE = 'DEMO';
      assert.strictEqual(runtimeMode.resolveBootstrapRuntimeMode(), 'DEMO', '环境变量没被采纳');
      runtimeMode.setFirstRunModeSelection('PRODUCTION');
      assert.strictEqual(runtimeMode.resolveBootstrapRuntimeMode(), 'PRODUCTION', '人的选择没有压过环境变量');
      delete process.env.COGNIG_RUNTIME_MODE;
      runtimeMode._resetFirstRunModeSelectionForTests();
    });

    check('A6 只在「没人告诉过我」的时候问：给了环境变量 / 库已存在 ⇒ 不问', () => {
      const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-j3-probe-'));
      const originalUserData = app.getPath('userData');
      try {
        app.setPath('userData', probeDir);
        delete process.env.COGNIG_RUNTIME_MODE;
        assert.strictEqual(firstRunPrompt.shouldPromptFirstRunMode(), true, '全新库 + 无环境变量时没有问');
        process.env.COGNIG_RUNTIME_MODE = 'PRODUCTION';
        assert.strictEqual(firstRunPrompt.shouldPromptFirstRunMode(), false, '显式给了模式还要问');
        delete process.env.COGNIG_RUNTIME_MODE;
        fs.writeFileSync(path.join(probeDir, path.basename(database.getDatabasePath())), 'x');
        assert.strictEqual(firstRunPrompt.shouldPromptFirstRunMode(), false, '库已存在还要问（那就是每次启动都问）');
      } finally {
        app.setPath('userData', originalUserData);
        delete process.env.COGNIG_RUNTIME_MODE;
        try { fs.rmSync(probeDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
      }
    });

    // A7：第一屏必须早于建库。演示种子在 initDatabase() 内植入，晚一步就来不及。
    // ⚠ 这条是源码序判据（实现判据），但它是「早于建库」这件事唯一的静态保证，不可替代。
    check('A7 第一屏的调用位置早于 bootstrapApp()（种子在建库内植入，晚一步就来不及）', () => {
      // ⚠ 必须先剥注释再比位置：本文件里就有一句注释写着「必须在 bootstrapApp() 之前」，
      // 不剥的话第一个命中是那句话，判据的主语就从"代码顺序"滑成了"谁先被提到"。
      const indexSrc = fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf-8')
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .split(/\r?\n/).map(line => line.replace(/\/\/.*$/, '')).join('\n');
      const promptAt = indexSrc.indexOf('promptFirstRunMode()');
      const bootstrapAt = indexSrc.indexOf('bootstrapApp()');
      assert.ok(promptAt > 0, 'index.ts 里没有调用 promptFirstRunMode()');
      assert.ok(bootstrapAt > 0, 'index.ts 里没有调用 bootstrapApp()');
      assert.ok(promptAt < bootstrapAt, '第一屏排在了 bootstrapApp() 之后——演示种子已经植入了才问');
    });

    // ── B 段 · J2：演示语料的血缘与清除 ────────────────────────────────────────
    // B0 是整个 B 段的对照：先让它**真的植入**，后面的「必须归零」才有意义。
    runtimeMode._resetFirstRunModeSelectionForTests();
    runtimeMode.setFirstRunModeSelection('DEVELOPMENT');
    const dbDev = freshDb(database, tmpDir, 'b0-development.db');
    initializeSeedData();
    const plantedTotal = countSamples(dbDev, '');
    const plantedDemo = countSamples(dbDev, 'WHERE pack_id = ?', provenance.BUILTIN_DEMO_PACK_ID);

    check('B0 同产物对照：DEVELOPMENT 下演示样本确实会被植入（否则 B 段全是恒真）', () => {
      assert.ok(plantedTotal > 0,
        `historian_samples 一条都没植入（${plantedTotal}）——这台机器上这条路根本没走，后面的「必须归零」什么都证明不了`);
    });

    const originRows = dbDev.prepare(
      "SELECT DISTINCT COALESCE(data_origin, '') AS origin FROM historian_samples"
    ).all().map(r => r.origin);

    check('B1 演示样本的血缘必须落在「非证据来源」取值域内（不得伪装成客户存量数据）', () => {
      assert.ok(plantedTotal > 0, '前置 B0 未成立');
      const bad = originRows.filter(o => !provenance.isNonEvidenceOrigin(o));
      assert.deepStrictEqual(bad, [],
        `有演示样本的 data_origin 落在非证据来源之外：${bad.join(',')}——`
        + '这类取值在界面上是「存量数据 / 现场数据」，演示角标对它整体失效');
    });

    check('B2 演示样本的 pack_id 不得为 NULL（否则按包清除那条路永远空转）', () => {
      const nullPack = countSamples(dbDev, 'WHERE pack_id IS NULL');
      assert.strictEqual(nullPack, 0, `${nullPack} 条演示样本 pack_id 为 NULL`);
      assert.strictEqual(plantedDemo, plantedTotal, '有演示样本不属于内置演示包，按包清除会漏掉它们');
    });

    // B3/B4：清除必须真的归零，且「清除前不为零」由同一次运行里的 B0 计数作证。
    demoDataService.clearNeedleCokeDemoData();
    const afterTotal = countSamples(dbDev, '');
    const afterNonEvidence = Number(dbDev.prepare(
      'SELECT COUNT(*) AS n FROM historian_samples WHERE data_origin IN ('
      + provenance.NON_EVIDENCE_DATA_ORIGINS.map(() => '?').join(',') + ')'
    ).get(...provenance.NON_EVIDENCE_DATA_ORIGINS).n);

    check('B3 一键清除后 historian_samples 里的演示行必须归零', () => {
      assert.ok(plantedTotal > 0, '前置 B0 未成立');
      assert.strictEqual(afterNonEvidence, 0, `清除后仍有 ${afterNonEvidence} 条非证据来源样本留在库里`);
      assert.strictEqual(afterTotal, 0, `清除后 historian_samples 仍有 ${afterTotal} 条`);
    });

    check('B4 清除前后同库对照（证明 B3 不是「本来就空」）', () => {
      assert.ok(plantedTotal > afterTotal,
        `清除前 ${plantedTotal} 条、清除后 ${afterTotal} 条——没有下降，说明清除什么都没做`);
    });

    check('B5 清除结果统计必须把 DCS 侧算进去（统计漏了就看不出清没清干净）', () => {
      const summary = demoDataService.getStatus().summary;
      for (const key of ['historian_samples', 'historian_batches', 'steady_state_windows']) {
        assert.ok(Object.prototype.hasOwnProperty.call(summary, key), `演示数据统计口径里没有 ${key}`);
        assert.strictEqual(Number(summary[key]), 0, `清除后 ${key} 仍是 ${summary[key]}`);
      }
    });

    check('B5a demo status 声明配套演示业务数据的工艺作用域', () => {
      assert.strictEqual(demoDataService.getStatus().supported_process_code, 'needle_coke',
        '首启向导需要据此防止把一套工艺的演示数据装进另一套工艺');
    });

    // B6 守形态：下一个往 historian_samples 插演示行的种子不许再漏血缘两列。
    check('B6 演示种子对 historian_samples 的每条 INSERT 都必须写全血缘两列', () => {
      const seedSrc = fs.readFileSync(path.join(root, 'src', 'services', 'seed-data.ts'), 'utf-8');
      const inserts = seedSrc.match(/INSERT[^;]*?INTO historian_samples\s*\(([^)]*)\)/g) || [];
      assert.ok(inserts.length > 0, 'seed-data.ts 里没有扫到对 historian_samples 的 INSERT——扫描口径失效了');
      for (const stmt of inserts) {
        assert.ok(/\bdata_origin\b/.test(stmt), `有 INSERT 不写 data_origin：${stmt.slice(0, 90)}…`);
        assert.ok(/\bpack_id\b/.test(stmt), `有 INSERT 不写 pack_id：${stmt.slice(0, 90)}…`);
      }
    });

    // B7 · J3 与 J2 的交界：新库即将是 PRODUCTION 时，随包演示语料必须整段跳过。
    check('B7 PRODUCTION 新库不得植入随包演示语料（判据是「即将采用的模式」，那时库还没建）', () => {
      const bootstrapSrc = fs.readFileSync(path.join(root, 'src', 'main', 'bootstrap.ts'), 'utf-8');
      const fnAt = bootstrapSrc.indexOf('function seedBundledDatabase');
      assert.ok(fnAt > 0, 'bootstrap.ts 里找不到 seedBundledDatabase——扫描口径失效了');
      const body = bootstrapSrc.slice(fnAt, bootstrapSrc.indexOf('\n}', fnAt + 1));
      assert.ok(/resolveBootstrapRuntimeMode\(\)\s*===\s*'PRODUCTION'/.test(body),
        '随包语料植入没有按「即将采用的运行模式」判——生产库照样被植入演示语料');
      assert.ok(body.indexOf('resolveBootstrapRuntimeMode') < body.indexOf('copyFileSync'),
        '模式判定排在了文件拷贝之后');
    });

    // B8 · 演示种子必须受运行模式管（PRODUCTION 五条禁令的第①条）。
    check('B8 直插 historian_samples 的演示种子必须过运行模式闸', () => {
      const seedSrc = fs.readFileSync(path.join(root, 'src', 'services', 'seed-data.ts'), 'utf-8');
      const demoFns = ['initializeSteadyPairingDemo', 'initializeLabReportTemplatesDemo'];
      for (const name of demoFns) {
        const at = seedSrc.indexOf(`function ${name}`);
        assert.ok(at > 0, `seed-data.ts 里找不到 ${name}`);
        const body = seedSrc.slice(at, seedSrc.indexOf('\n}', at + 1));
        assert.ok(/isDemoSeedAllowed\(/.test(body),
          `${name} 不过运行模式闸——生产库照样被植入演示样本`);
      }
    });

    // ── C 段 · J77：向导不得把人引向一个必被拒的动作，也不得把没发生的事报成已完成 ──
    // 实测缘由（装机态 PRODUCTION 库）：① 第一步「一键装配」根本不被拒，写进了 1 个工艺定义 /
    // 36 个字段 / 19 个图谱节点 / 6 条经济条目；② 第二步**用户根本点不到**——导入工艺包顺带写的
    // econ_items 让 `demo.status().installed` 变成 true，向导据此跳到第三步，两步都打 ✓，
    // 并写着「演示工艺与数据已准备好」，而演示业务数据一条都没有、在 PRODUCTION 下也装不了。
    check('C1 「演示数据装没装」不得把工艺包资产算进去（J77 实测：一次工艺包导入就把它变成 true）', () => {
      // ⚠ 探针库必须用 PRODUCTION 建：DEVELOPMENT 下 createAllTables 会把内置演示地基
      // （黄金批次任务、SOP…）一起种进去，那时 installed 本来就该是 true，这条断言就废了。
      runtimeMode._resetFirstRunModeSelectionForTests();
      runtimeMode.setFirstRunModeSelection('PRODUCTION');
      const probe = freshDb(database, tmpDir, 'c1-demo-status.db');
      assert.strictEqual(demoDataService.getStatus().installed, false, '探针库起点就不干净');
      // 只写工艺包资产（导入演示工艺包真实会写的那两张表），不写任何演示业务数据。
      probe.prepare("INSERT OR IGNORE INTO econ_items (item_code, item_type, name, pack_id) VALUES ('demo_probe','raw_material','探针条目',?)")
        .run(provenance.BUILTIN_DEMO_PACK_ID);
      assert.strictEqual(demoDataService.getStatus().installed, false,
        '只导入了工艺包就被判成「演示数据已安装」——向导会据此跳过安装步并宣布「已准备好」');
      // 同产物对照：写一条真正的演示业务数据，必须立刻变 true（证明上一条不是恒 false）。
      probe.prepare("INSERT INTO sop_documents (title, process_code, content_json) VALUES ('针状焦黄金批次演示 SOP','needle_coke','{}')").run();
      assert.strictEqual(demoDataService.getStatus().installed, true,
        '真的装了演示业务数据却仍判为未安装——那这条判据反过来又失效了');
    });

    check('C2 生产模式下向导不得给出「安装演示数据」这个必被拒的按钮', () => {
      const wizardSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'onboarding-wizard.js'), 'utf-8');
      const at = wizardSrc.indexOf('function _owStep2Ready');
      assert.ok(at > 0, '找不到 _owStep2Ready——扫描口径失效了');
      const body = wizardSrc.slice(at, wizardSrc.indexOf('\n  }', at + 1));
      assert.ok(/_owProductionMode\(\)/.test(body),
        '第二步的就绪判定不看运行模式——生产模式下仍会把「安装演示数据」作为主按钮，'
        + '而服务层对它是硬拒的（把绕过步骤交给了用户）');
      // 判据的主语是「按钮怎么来的」：footer 里那个动作按钮由 ready 决定，
      // 而 ready 在生产模式下必须为真 ⇒ 给出的是「下一步」。
      const footerAt = wizardSrc.indexOf("onclick: ready ? '_owGoStep(3)' : '_owDoInstallDemo()'");
      assert.ok(footerAt > 0, '第二步的按钮不再由 ready 决定，本条判据的前提已不成立，需要重写');
    });

    check('C3 生产模式下不得再宣称「演示工艺与数据已准备好」（实测里一条演示数据都没有）', () => {
      const wizardSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'onboarding-wizard.js'), 'utf-8');
      const at = wizardSrc.indexOf('function _owStep3Body');
      assert.ok(at > 0, '找不到 _owStep3Body——扫描口径失效了');
      const body = wizardSrc.slice(at, wizardSrc.indexOf('\n  }', at + 1));
      assert.ok(/_owProductionMode\(\)/.test(body),
        '收尾文案不分运行模式——生产库里会说「演示工艺与数据已准备好」，而那句话是假的');
    });

    console.log(`[TC67-J3-J2-FIRST-RUN-PROVENANCE] 通过 ${passed.length} 项`);
    passed.forEach((name) => console.log(`  ✓ ${name}`));
    if (failed.length) {
      console.error(`[TC67-J3-J2-FIRST-RUN-PROVENANCE] 失败 ${failed.length} 项`);
      failed.forEach((msg) => console.error(`  ✗ ${msg}`));
    }
  } catch (e) {
    console.error('[TC67-J3-J2-FIRST-RUN-PROVENANCE] 异常：', (e && e.stack) || e);
    failed.push('异常');
  } finally {
    try { require(path.join(root, 'dist', 'main', 'database')).closeDatabase(); } catch (e) { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    app.exit(failed.length ? 1 : 0);
  }
});
