'use strict';

/**
 * V6.5 第三轮真实产品入口门：R7 / R8 / R9 / R10。
 *
 * 运行方式（外部交付目录是必填参数，故本文件**没有** npm script；绿态由
 * `test:v65-r6-field-artifact` 按路径 spawn，红态按需手工执行）：
 *   node test/v65-r7-r10-ui.js --artifact-dir <交付目录>                  # 绿态全量
 *   node test/v65-r7-r10-ui.js --artifact-dir <旧交付目录> --mode red-r7  # 仍可复现
 *   node test/v65-r7-r10-ui.js --artifact-dir <旧交付目录> --mode red-r9  # 仍可复现
 *   node test/v65-r7-r10-ui.js --artifact-dir <旧交付目录> --mode red-r8  # 见下，已失效
 *
 * ⚠ `--mode red-r8` 是**修复前一次性收据，现在必然 exit 1**（主协调者 2026-08-15 实跑复核）。
 *   red-r7 / red-r9 的红点长在**数据**里（占位哈希、坍缩的日期前缀），换成修好的代码照样红；
 *   red-r8 的红点长在**代码**里，渲染层补上 model_registry_id 之后同一个旧库就变成三张
 *   production_ready=true —— 这反而是修复生效的证据。防回退靠的是绿态里的
 *   `productionReady===3`，不是这个模式，别把它的 exit 1 当成回归。
 *
 * 测试只复制交付库到临时 userData，不修改交付目录；最终截图和收据写入
 * --evidence-dir 指定的独立目录。R7/R8 的绿态必须经过真实 renderer → preload → IPC。
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { argon2id } = require('hash-wasm');
const { _electron } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const electronModule = require('electron');
const ELECTRON_BINARY = typeof electronModule === 'string'
  ? electronModule
  : path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const SEED_USERNAME = 'v65_seed_admin';
const SEED_PASSWORD = 'V65SeedAdmin@2026!';
const PLACEHOLDER_HASH = 'SYNTHETIC_DEMO_SEED_FACTORY_ONLY';
// V6.7 H2：`target_summary` 是任务列表里人会读的一句话，前缀已由内部标记 `V65_SYNTHETIC_DEMO：`
// 改成人话 `演示数据：`（见 src/tools/seed-factory/service.ts 的 DEMO_NOTE）。这里同步字面量，
// **行集合与计数一字未变**。更稳的键是血缘列 `data_origin='SYNTHETIC_DEMO'`——它比前缀多覆盖
// R23 批次证据锚那几条任务，换过去要连带重标定本文件的计数基线，故另行处理，本轮只同步前缀。
const SYNTHETIC_TASK_LIKE = '演示数据：%';
const ARGON2_PARAMS = { parallelism: 1, iterations: 3, memorySize: 65536, hashLength: 32 };

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function requiredPath(name) {
  const value = arg(name);
  if (!value || value.startsWith('--')) throw new Error(`缺少 ${name} 参数`);
  return path.resolve(value);
}

function copyDeliveryToTemp(artifactDir) {
  const sourceDb = path.join(artifactDir, 'chemical-decision.db');
  if (!fs.existsSync(sourceDb)) throw new Error(`交付库不存在：${sourceDb}`);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v65-r7-r10-ui-'));
  fs.copyFileSync(sourceDb, path.join(workDir, 'chemical-decision.db'));
  const sourceMl = path.join(artifactDir, 'ml');
  if (fs.existsSync(sourceMl)) fs.cpSync(sourceMl, path.join(workDir, 'ml'), { recursive: true });
  return workDir;
}

function openSqlite(dbPath) {
  const Database = require('better-sqlite3');
  return new Database(dbPath);
}

async function makeLegacyRedHash() {
  return argon2id({
    password: SEED_PASSWORD,
    salt: crypto.randomBytes(16),
    ...ARGON2_PARAMS,
    outputType: 'encoded',
  });
}

function taskDateCheck(db) {
  const rows = db.prepare(`
    SELECT id,task_code,created_at
      FROM analysis_tasks
     WHERE target_summary LIKE ?
     ORDER BY id
  `).all(SYNTHETIC_TASK_LIKE);
  const parsed = rows.map(row => {
    const match = /^AT-(\d{8})-[A-Z0-9]+$/.exec(String(row.task_code || ''));
    const prefix = match ? match[1] : null;
    const created = String(row.created_at || '');
    return {
      id: row.id,
      task_code: row.task_code,
      created_at: row.created_at,
      prefix,
      prefixMonth: prefix ? prefix.slice(0, 6) : null,
      createdMonth: /^\d{4}-\d{2}/.exec(created)?.[0]?.replace('-', '') || null,
    };
  });
  return {
    rows: parsed,
    invalidCodeCount: parsed.filter(row => !row.prefix).length,
    mismatchCount: parsed.filter(row => row.prefixMonth !== row.createdMonth).length,
    monthCount: new Set(parsed.map(row => row.prefixMonth).filter(Boolean)).size,
  };
}

async function waitForLoginForm(win) {
  await win.waitForFunction(() => {
    const overlay = document.getElementById('authOverlay');
    const form = document.getElementById('authLoginForm');
    return overlay && form
      && getComputedStyle(overlay).display !== 'none'
      && getComputedStyle(form).display !== 'none';
  }, undefined, { timeout: 60000 });
}

async function loginViaVisibleForm(win, expectSuccess) {
  await waitForLoginForm(win);
  await win.fill('#authUsername', SEED_USERNAME);
  await win.fill('#authPassword', SEED_PASSWORD);
  await win.click('#authSubmitBtn');
  if (expectSuccess) {
    await win.waitForFunction(() => {
      const overlay = document.getElementById('authOverlay');
      return overlay && getComputedStyle(overlay).display === 'none';
    }, undefined, { timeout: 60000 });
    return { success: true, errorText: '' };
  }
  await win.waitForFunction(() => {
    const overlay = document.getElementById('authOverlay');
    const error = document.getElementById('authError');
    return overlay && getComputedStyle(overlay).display !== 'none'
      && error && getComputedStyle(error).display !== 'none' && String(error.textContent || '').trim();
  }, undefined, { timeout: 30000 });
  return win.evaluate(() => ({
    success: false,
    errorText: String((document.getElementById('authError') || {}).textContent || '').trim(),
  }));
}

// V6.8 S2-3（R18）：「机理发现 (SINDy)」「工况自动分群」两张就绪度卡随研究入口移除，前台只剩「ML 模型训练」一张
const READINESS_CARD_COUNT = 1;

async function waitForStartupToSettle(win) {
  await win.waitForFunction(() => {
    const overlay = document.getElementById('startupOverlay');
    return !overlay || getComputedStyle(overlay).display === 'none';
  }, undefined, { timeout: 60000 });
}

async function waitForReadinessCards(win) {
  // 回调在页面里执行，拿不到 Node 侧常量：卡片数必须作为参数传进去（此前直接引用 → 页面内 ReferenceError）
  await win.waitForFunction((expectedCount) => {
    const panel = document.getElementById('mlReadinessPanel');
    return panel && panel.querySelectorAll('.ml-readiness-card').length === expectedCount
      && !String(panel.textContent || '').includes('正在聚合能力证据');
  }, READINESS_CARD_COUNT, { timeout: 60000 });
}

async function readReadinessCards(win) {
  await waitForReadinessCards(win);
  return win.evaluate(() => {
    const panel = document.getElementById('mlReadinessPanel');
    const cards = Array.from(panel ? panel.querySelectorAll('.ml-readiness-card') : []);
    return {
      count: cards.length,
      texts: cards.map(card => String(card.textContent || '').replace(/\s+/g, ' ').trim()),
      html: panel ? panel.innerHTML : '',
    };
  });
}

async function navigateToReadiness(win) {
  // V6.8 S3-4（R18）：模型治理已撤出侧栏，就绪度页只能经深链进入（页面与后端暂留）；侧栏里不得再有入口
  const navStill = await win.evaluate(() => { const it = document.querySelector('.nav-item[data-page="page-ml-monitor"]'); return !!it && !it.hidden && getComputedStyle(it).display !== 'none'; });
  assert.strictEqual(navStill, false, 'S3-4：单机档（本门的默认档）侧栏不得显示模型治理入口');
  await win.evaluate(() => window.switchPage('page-ml-monitor'));
  await win.waitForSelector('#page-ml-monitor.active', { timeout: 30000 });
  await win.waitForFunction(() => document.getElementById('mlReadinessPanel'), undefined, { timeout: 30000 });
  // 默认服务状态 Tab 会自动拉取 readiness；显式再拉一次以固定取证时点。
  await win.evaluate(() => window.mlRefreshReadiness());
  return readReadinessCards(win);
}

function readinessState(cards) {
  return cards.texts.map(text => ({
    productionReady: text.includes('生产证据已就绪'),
    technicalOnly: text.includes('仅技术可运行'),
    // ⚠ V6.7 J69：8 项能力**全部**都有产品冻结入口了，"缺门槛"只有一种原因码。
    //   （J63 期间曾短暂分出过 `PRODUCTION_THRESHOLD_ENTRY_UNAVAILABLE`，
    //     那是为"压根没有配的地方"准备的；入口补齐后它成了死码并已删除。）
    missingConfig: text.includes('PRODUCTION_THRESHOLD_CONFIGURATION_MISSING'),
    wrongMissingConfigCode: text.includes('PRODUCTION_THRESHOLD_ENTRY_UNAVAILABLE'),
    noActiveModel: text.includes('尚无已发布模型'),
    registryError: text.includes('模型登记读取失败'),
  }));
}

async function measureDashboard(win, evidenceDir) {
  await win.evaluate(() => window.switchPage('page-task-center'));
  await win.waitForSelector('#page-task-center.active', { timeout: 30000 });
  await win.waitForTimeout(300);
  const start = Date.now();
  const nav = win.locator('.nav-item[data-page="page-dashboard"]');
  await nav.click();
  await win.waitForSelector('#page-dashboard.active', { timeout: 30000 });
  const samples = [];
  const sampleAt = async label => {
    const state = await win.evaluate(() => {
      const page = document.getElementById('page-dashboard');
      const body = document.getElementById('dashBody');
      const cap = document.getElementById('dashCapMini');
      const graph = document.getElementById('dashGraphSlot');
      const engine = document.getElementById('dashEngineCard');
      return {
        // V6.8 S3-4：本厂数据引擎只读卡——渲染出来，且没有任何可点控件
        engineCard: engine ? { controls: engine.querySelectorAll('button, a, input, select, textarea, [data-action]').length } : null,
        active: !!(page && page.classList.contains('active')),
        hasGrid: !!(body && body.querySelector('.dash-grid')),
        skeletonCount: body ? body.querySelectorAll('.skeleton').length : 0,
        graphLoading: !!(graph && graph.querySelector('.dash-graph-loading')),
        capabilityLoading: !!(cap && cap.querySelector('.skeleton')),
        text: body ? String(body.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 500) : '',
      };
    });
    samples.push({ label, elapsed_ms: Date.now() - start, ...state });
    return state;
  };
  const timeline = [0, 100, 250, 500, 1000, 2000, 4000, 8000, 12000];
  let last = 0;
  for (const point of timeline) {
    const wait = point - last;
    if (wait > 0) await win.waitForTimeout(wait);
    last = point;
    await sampleAt(`t+${point}ms`);
  }
  await win.waitForFunction(() => {
    const page = document.getElementById('page-dashboard');
    const body = document.getElementById('dashBody');
    const graph = document.getElementById('dashGraphSlot');
    return page && page.classList.contains('active') && body && body.querySelector('.dash-grid')
      && body.querySelectorAll('.skeleton').length === 0
      && (!graph || !graph.querySelector('.dash-graph-loading'));
  }, undefined, { timeout: 30000 });
  const finalState = await sampleAt('filled');
  const finalScreenshot = path.join(evidenceDir, 'dashboard-final.png');
  await win.screenshot({ path: finalScreenshot, fullPage: true });
  const firstFilled = samples.find(sample => sample.hasGrid && sample.skeletonCount === 0 && !sample.graphLoading);
  return {
    samples,
    firstFilledAtMs: firstFilled ? firstFilled.elapsed_ms : null,
    finalSampleElapsedMs: finalState ? samples[samples.length - 1].elapsed_ms : null,
    finalState,
    finalScreenshot,
  };
}

async function runRedR7(artifactDir) {
  const workDir = copyDeliveryToTemp(artifactDir);
  const app = await _electron.launch({
    executablePath: ELECTRON_BINARY,
    args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${workDir}`, '.'],
    cwd: ROOT,
    env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: workDir, ML_MODEL_DIR: path.join(workDir, 'ml', 'models') },
  });
  try {
    const win = await app.firstWindow();
    const result = await loginViaVisibleForm(win, false);
    assert.strictEqual(result.success, false, 'R7 红态应无法通过真实登录入口');
    assert.ok(result.errorText, 'R7 红态应有登录失败反馈');
    console.log(JSON.stringify({ gate: 'TC65-FIELD-LOGIN', result: 'RED', ipc: 'auth:login', error: result.errorText }));
  } finally {
    await app.close();
  }
}

async function runRedR8(artifactDir) {
  const workDir = copyDeliveryToTemp(artifactDir);
  const db = openSqlite(path.join(workDir, 'chemical-decision.db'));
  const realHash = await makeLegacyRedHash();
  db.prepare('UPDATE users SET password_hash=? WHERE username=?').run(realHash, SEED_USERNAME);
  db.close();
  const app = await _electron.launch({
    executablePath: ELECTRON_BINARY,
    args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${workDir}`, '.'],
    cwd: ROOT,
    env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: workDir, ML_MODEL_DIR: path.join(workDir, 'ml', 'models') },
  });
  try {
    const win = await app.firstWindow();
    await win.evaluate(() => localStorage.setItem('__onboarding_shown_v1', '1'));
    await loginViaVisibleForm(win, true);
    await waitForStartupToSettle(win);
    const cards = await navigateToReadiness(win);
    const states = readinessState(cards);
    assert.strictEqual(states.filter(row => row.technicalOnly).length, READINESS_CARD_COUNT,
      `R8 红态应全部就绪度卡均仅技术可运行：${JSON.stringify(states)}`);
    assert.strictEqual(states.filter(row => row.missingConfig).length, READINESS_CARD_COUNT,
      `R8 红态应全部就绪度卡均显示配置缺失码：${JSON.stringify(states)}`);
    assert.strictEqual(states.filter(row => row.wrongMissingConfigCode).length, 0,
      `R8 已删除的 ENTRY_UNAVAILABLE 原因码不得复活（J69 之后 8 项全部有冻结入口）：${JSON.stringify(states)}`);
    console.log(JSON.stringify({ gate: 'TC65-READINESS-REACH', result: 'RED', states }));
  } finally {
    await app.close();
  }
}

function runRedR9(artifactDir) {
  const db = openSqlite(path.join(artifactDir, 'chemical-decision.db'));
  try {
    const result = taskDateCheck(db);
    assert.ok(result.rows.length >= 2000, `R9 红态旧交付库任务不足：${result.rows.length}`);
    assert.ok(result.mismatchCount > 0, 'R9 修复前生成日日期坍缩没有变红');
    console.log(JSON.stringify({
      gate: 'TC65-CODE-DATE',
      result: 'RED',
      task_count: result.rows.length,
      mismatch_count: result.mismatchCount,
      first: result.rows[0],
      last: result.rows[result.rows.length - 1],
    }));
  } finally {
    db.close();
  }
}

async function runGreen(artifactDir, evidenceDir) {
  fs.mkdirSync(evidenceDir, { recursive: true });
  const workDir = copyDeliveryToTemp(artifactDir);
  const dbPath = path.join(workDir, 'chemical-decision.db');
  const db = openSqlite(dbPath);
  const seedUser = db.prepare('SELECT id,password_hash FROM users WHERE username=?').get(SEED_USERNAME);
  assert.ok(seedUser, `交付库缺少种子账号 ${SEED_USERNAME}`);
  const originalHash = seedUser.password_hash;
  db.close();

  const pageErrors = [];
  const consoleErrors = [];
  const app = await _electron.launch({
    executablePath: ELECTRON_BINARY,
    args: ['--disable-gpu', '--no-sandbox', `--user-data-dir=${workDir}`, '.'],
    cwd: ROOT,
    env: { ...process.env, GZT_SMOKE: '1', GZT_SMOKE_USERDATA: workDir, ML_MODEL_DIR: path.join(workDir, 'ml', 'models') },
  });
  let uiResult;
  try {
    const win = await app.firstWindow();
    win.on('pageerror', error => pageErrors.push(String(error && error.message || error)));
    win.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    await win.evaluate(() => localStorage.setItem('__onboarding_shown_v1', '1'));

    // R7-①：真实可见登录表单 → submitAuth → preload → auth:login。
    const firstLogin = await loginViaVisibleForm(win, true);
    assert.strictEqual(firstLogin.success, true);

    // R7-②：同一可见表单/同一 IPC 路径的占位哈希反例必须失败。
    await win.evaluate(() => window.lockApp());
    await waitForLoginForm(win);
    {
      const isolatedDb = openSqlite(dbPath);
      try { isolatedDb.prepare('UPDATE users SET password_hash=? WHERE username=?').run(PLACEHOLDER_HASH, SEED_USERNAME); }
      finally { isolatedDb.close(); }
    }
    const redLogin = await loginViaVisibleForm(win, false);
    assert.strictEqual(redLogin.success, false, 'R7 占位哈希反例必须登录失败');
    assert.ok(redLogin.errorText, 'R7 占位哈希反例必须留下失败文案');

    // 恢复复制库中的真实哈希，继续 R8/R10 的真实产品路径取证。
    {
      const isolatedDb = openSqlite(dbPath);
      try { isolatedDb.prepare('UPDATE users SET password_hash=? WHERE username=?').run(originalHash, SEED_USERNAME); }
      finally { isolatedDb.close(); }
    }
    const secondLogin = await loginViaVisibleForm(win, true);
    assert.strictEqual(secondLogin.success, true);
    await waitForStartupToSettle(win);

    // R8-①：真实 renderer 路径必须拿到 active model id，并让证据充分的三张卡显示生产就绪。
    const greenCards = await navigateToReadiness(win);
    const greenStates = readinessState(greenCards);
    assert.strictEqual(greenStates.length, READINESS_CARD_COUNT);
    assert.strictEqual(greenStates.filter(row => row.productionReady).length, READINESS_CARD_COUNT,
      `R8 绿态全部就绪度卡必须 production_ready=true：${JSON.stringify(greenStates)}`);

    // R8-②：删除配置后同一路径必须回到准确的配置缺失码。
    {
      const isolatedDb = openSqlite(dbPath);
      try { isolatedDb.prepare("UPDATE ml_readiness_configuration SET active=0 WHERE process_code='needle_coke'").run(); }
      finally { isolatedDb.close(); }
    }
    await win.evaluate(() => window.mlRefreshReadiness());
    const noConfigCards = await readReadinessCards(win);
    const noConfigStates = readinessState(noConfigCards);
    assert.strictEqual(noConfigStates.filter(row => row.missingConfig).length, READINESS_CARD_COUNT,
      `R8 配置删除反例必须全部就绪度卡报告配置缺失：${JSON.stringify(noConfigStates)}`);

    // 恢复配置后再验证 R8-③：无 active 模型必须显示事实文案，不得误报配置缺失。
    {
      const isolatedDb = openSqlite(dbPath);
      try {
        isolatedDb.prepare("UPDATE ml_readiness_configuration SET active=1 WHERE process_code='needle_coke'").run();
        isolatedDb.prepare("UPDATE ml_model_registry SET status='retired' WHERE process_code='needle_coke' AND status='active'").run();
      } finally { isolatedDb.close(); }
    }
    await win.evaluate(() => window.mlRefreshReadiness());
    const noModelCards = await readReadinessCards(win);
    const noModelStates = readinessState(noModelCards);
    assert.strictEqual(noModelStates.filter(row => row.noActiveModel).length, READINESS_CARD_COUNT,
      `R8 无 active 模型必须显示如实文案：${JSON.stringify(noModelStates)}`);
    assert.strictEqual(noModelStates.filter(row => row.missingConfig).length, 0,
      `R8 无 active 模型不得误报配置缺失：${JSON.stringify(noModelStates)}`);

    // 不影响同一临时副本后续驾驶舱测量：恢复模型状态。
    {
      const isolatedDb = openSqlite(dbPath);
      try { isolatedDb.prepare("UPDATE ml_model_registry SET status='active' WHERE process_code='needle_coke' ORDER BY id DESC LIMIT 1").run(); }
      finally { isolatedDb.close(); }
    }

    // R8-④：`modelRegistry:list` 查失败时不得被写成"没有已发布模型"。把登记表改名
    // 制造真实的 MODEL_REGISTRY_LIST_FAILED —— 库里模型仍然在、仍然 active，所以
    // 一旦看到"尚无已发布模型"就说明失败又被改写成了业务断言。
    {
      const isolatedDb = openSqlite(dbPath);
      // RENAME 会重解析整个 schema；用 legacy_alter_table 圈住，只改表名不牵连引用。
      try {
        isolatedDb.pragma('legacy_alter_table = ON');
        isolatedDb.exec('ALTER TABLE ml_model_registry RENAME TO ml_model_registry_r8_fault');
      } finally { isolatedDb.pragma('legacy_alter_table = OFF'); isolatedDb.close(); }
    }
    await win.evaluate(() => window.mlRefreshReadiness());
    const registryFailCards = await readReadinessCards(win);
    const registryFailStates = readinessState(registryFailCards);
    assert.strictEqual(registryFailStates.filter(row => row.registryError).length, READINESS_CARD_COUNT,
      `R8 登记查询失败必须如实报告失败：${JSON.stringify(registryFailStates)}`);
    assert.strictEqual(registryFailStates.filter(row => row.noActiveModel).length, 0,
      `R8 查询失败不得被改写成"尚无已发布模型"：${JSON.stringify(registryFailStates)}`);
    {
      const isolatedDb = openSqlite(dbPath);
      try {
        isolatedDb.pragma('legacy_alter_table = ON');
        isolatedDb.exec('ALTER TABLE ml_model_registry_r8_fault RENAME TO ml_model_registry');
      } finally { isolatedDb.pragma('legacy_alter_table = OFF'); isolatedDb.close(); }
    }
    await win.evaluate(() => window.mlRefreshReadiness());
    const recoveredStates = readinessState(await readReadinessCards(win));
    assert.strictEqual(recoveredStates.filter(row => row.productionReady).length, READINESS_CARD_COUNT,
      `R8 故障恢复后应回到生产就绪：${JSON.stringify(recoveredStates)}`);

    // R10：先确认当前页，再从真实导航点击驾驶舱；记录多个时点和最终截图。
    const dashboard = await measureDashboard(win, evidenceDir);
    assert.ok(dashboard.finalState.active && dashboard.finalState.hasGrid, 'R10 最终页不是驾驶舱或未形成主网格');
    assert.strictEqual(dashboard.finalState.skeletonCount, 0, `R10 最终仍有骨架：${JSON.stringify(dashboard.finalState)}`);
    assert.strictEqual(dashboard.finalState.graphLoading, false, 'R10 最终图谱插槽仍在加载');
    assert.ok(dashboard.finalState.engineCard, 'S3-4 驾驶舱最终没有渲染「本厂数据引擎」只读卡');
    assert.strictEqual(dashboard.finalState.engineCard.controls, 0, 'S3-4 引擎卡必须无按钮 / 链接 / 委托动作');
    assert.strictEqual(pageErrors.length, 0, `R10 页面存在 pageerror：${JSON.stringify(pageErrors)}`);
    assert.strictEqual(consoleErrors.length, 0, `R10 页面存在 console.error：${JSON.stringify(consoleErrors)}`);

    // R9：交付库任务编码日期与 created_at 同月；随后在临时副本把日期锚坍缩回生成日，
    // 同一判据必须实际变红，再恢复临时副本中的原编码。
    const beforeR9 = openSqlite(dbPath);
    const r9Green = taskDateCheck(beforeR9);
    assert.ok(r9Green.rows.length >= 2640, `R9 合成任务数量不足：${r9Green.rows.length}`);
    assert.strictEqual(r9Green.invalidCodeCount, 0, `R9 存在非法任务编码：${r9Green.invalidCodeCount}`);
    assert.strictEqual(r9Green.mismatchCount, 0, `R9 存在日期错位：${r9Green.mismatchCount}`);
    assert.ok(r9Green.monthCount >= 30, `R9 编码日期覆盖月份不足 30：${r9Green.monthCount}`);
    const originalCodes = beforeR9.prepare('SELECT id,task_code FROM analysis_tasks WHERE target_summary LIKE ?').all(SYNTHETIC_TASK_LIKE);
    const collapse = beforeR9.transaction(() => {
      for (const row of originalCodes) {
        beforeR9.prepare("UPDATE analysis_tasks SET task_code=? WHERE id=?").run(
          `AT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(row.task_code).slice(12)}`,
          row.id,
        );
      }
    });
    collapse();
    const r9Red = taskDateCheck(beforeR9);
    assert.ok(r9Red.mismatchCount > 0, 'R9 生成日坍缩反例没有变红');
    for (const row of originalCodes) beforeR9.prepare('UPDATE analysis_tasks SET task_code=? WHERE id=?').run(row.task_code, row.id);
    beforeR9.close();

    uiResult = {
      gate: 'TC65-R7-R10-UI',
      r7: { login_success: true, placeholder_login_failed: true, placeholder_error: redLogin.errorText },
      r8: {
        green: greenStates,
        no_configuration: noConfigStates,
        no_active_model: noModelStates,
        registry_lookup_failed: registryFailStates,
        recovered_after_fault: recoveredStates,
      },
      r9: { green: r9Green, red_after_generation_date_collapse: r9Red.mismatchCount },
      r10: { ...dashboard, page_errors: pageErrors, console_errors: consoleErrors },
      data_origin: 'SYNTHETIC_DEMO',
      conclusion: 'NO_FIELD_CONCLUSION',
    };
    fs.writeFileSync(path.join(evidenceDir, 'v65-r7-r10-ui.json'), `${JSON.stringify(uiResult, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify(uiResult));
  } finally {
    await app.close();
  }
}

async function main() {
  const artifactDir = requiredPath('--artifact-dir');
  const mode = arg('--mode') || 'green';
  const evidenceDir = arg('--evidence-dir') ? path.resolve(arg('--evidence-dir')) : path.join(artifactDir, 'r7-r10-evidence');
  if (mode === 'red-r7') return runRedR7(artifactDir);
  if (mode === 'red-r8') return runRedR8(artifactDir);
  if (mode === 'red-r9') return runRedR9(artifactDir);
  if (mode !== 'green') throw new Error(`未知模式：${mode}`);
  return runGreen(artifactDir, evidenceDir);
}

main().then(() => process.exit(0)).catch(error => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
