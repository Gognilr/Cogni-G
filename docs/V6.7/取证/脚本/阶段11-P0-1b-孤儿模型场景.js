/**
 * V6.7 阶段 11 · **P0-1b 孤儿模型场景**（B 类未取证项）。
 *
 * 登记：「包内带 `needle_coke` 模型但空库无该工艺 → 植入 userData 后系统表现是否合理、
 * 有无误导性提示」。
 *
 * ## 这个场景怎么才是**真的**孤儿态
 * 必须同时成立：① 包里带着 ML 模型资产；② 库里没有对应工艺、没有任何模型注册行。
 * 装机后选 **PRODUCTION** 的首启正好造出这个状态：随包演示语料整段跳过（B7），
 * 库是空的，而 `seedBundledMlModels()` 仍然会把 `resources/cognig-ml-release/ml_models/*`
 * 拷进 `userData/ml/models`（它与语料植入是**两条独立**的一次性动作）。
 * 所以本脚本要在 **B7 的 PRODUCTION 组跑完之后、还没还原冷备份之前**执行。
 *
 * ## 判据
 * 1. 前置：模型文件真的在 userData 里（不成立则整轮恒真——没有孤儿，谈不上孤儿态）；
 * 2. 库里确实没有该工艺、也没有模型注册行（这才叫"孤儿"）；
 * 3. **不得有误导性提示**：产品对外报的可用性不得把这些模型说成"已就绪/可用/已激活"；
 * 4. 若给了阻断/不可用的说明，必须是人话——不得出现栈帧、errno、裸大写机器码。
 *
 * 用法：node docs/V6.7/取证/脚本/阶段11-P0-1b-孤儿模型场景.js
 * 产物：docs/V6.7/取证/运行产物/stage11-p0-1b.json（不入库）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');
const { _electron } = require('playwright');

const OUT_DIR = path.join(__dirname, '..', '运行产物');
const EXE = 'C:/Users/Administrator/AppData/Local/Programs/CogniG/CogniG.exe';
const DATA_DIR = path.join(process.env.APPDATA, '工智策');
const MAIN_DB = path.join(DATA_DIR, 'chemical-decision.db');
const MODELS_DIR = path.join(DATA_DIR, 'ml', 'models');
const ORPHAN_PROCESS = 'needle_coke';
const ADMIN = { display: '李工', username: 'admin', password: 'CogniG2026' };

/** 机器原文形态：与失败信封门同口径，独立实现（不共享实现＝不自证）。 */
const MACHINE_SHAPES = [/[A-Za-z_$][\w$]*Error\s*:/, /\bE[A-Z]{2,}\s*:/, /\bat\s+\w+\s*\(/, /\b[A-Z][A-Z0-9_]{5,}\b/];

const results = [];
function check(name, fn) {
  return Promise.resolve().then(fn).then(
    (detail) => { results.push({ name, ok: true, detail: detail === undefined ? null : detail }); },
    (e) => { results.push({ name, ok: false, detail: String((e && e.message) || e) }); }
  );
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function sleep(ms) { spawnSync(process.execPath, ['-e', `setTimeout(()=>{}, ${ms})`], { timeout: ms + 5000 }); }
function killApp() { spawnSync('taskkill', ['/IM', 'CogniG.exe', '/T', '/F'], { stdio: 'ignore' }); sleep(1500); }

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  killApp();

  let seeded = null;
  await check('P1 前置：随包 ML 模型真的被植入 userData（不成立则没有"孤儿"可谈）', () => {
    assert(fs.existsSync(MODELS_DIR), `没有 ${MODELS_DIR} —— 随包模型一次都没植入`);
    const dirs = fs.readdirSync(MODELS_DIR, { withFileTypes: true })
      .filter(e => e.isDirectory()).map(e => e.name);
    assert(dirs.includes(ORPHAN_PROCESS), `植入的工艺目录里没有 ${ORPHAN_PROCESS}：${dirs.join('、')}`);
    const files = fs.readdirSync(path.join(MODELS_DIR, ORPHAN_PROCESS));
    assert(files.length > 0, `${ORPHAN_PROCESS} 目录是空的`);
    seeded = { dirs, files: files.slice(0, 12), file_count: files.length };
    return seeded;
  });

  let dbState = null;
  await check('P2 库里确实是"空库无该工艺"：没有该工艺、也没有任何模型注册行', () => {
    assert(fs.existsSync(MAIN_DB), `找不到主库 ${MAIN_DB}`);
    const db = new Database(MAIN_DB, { readonly: true });
    const one = (sql, ...a) => Number((db.prepare(sql).get(...a) || {}).n || 0);
    dbState = {
      process_defs: one('SELECT COUNT(*) AS n FROM process_defs'),
      orphan_process_rows: one('SELECT COUNT(*) AS n FROM process_defs WHERE process_code = ?', ORPHAN_PROCESS),
      model_registry: one('SELECT COUNT(*) AS n FROM ml_model_registry'),
      users: one('SELECT COUNT(*) AS n FROM users'),
      mode: (db.prepare('SELECT mode FROM system_runtime_profiles WHERE is_active = 1').get() || {}).mode || null,
    };
    db.close();
    assert(dbState.mode === 'PRODUCTION',
      `当前库的运行模式是 ${dbState.mode}，本条要求在 B7 的 PRODUCTION 组之后立即跑`);
    assert(dbState.orphan_process_rows === 0,
      `库里已经有 ${ORPHAN_PROCESS} 工艺，这就不是孤儿模型场景了`);
    assert(dbState.model_registry === 0, `库里已有 ${dbState.model_registry} 条模型注册行`);
    return dbState;
  });

  const app = await _electron.launch({
    executablePath: EXE,
    args: ['--disable-gpu', '--no-sandbox'],
    cwd: path.dirname(EXE),
    env: { ...process.env, COGNIG_KEEP_EXISTING_DB: '1' },
  });
  const win = await app.firstWindow();
  const pageErrors = [];
  win.on('pageerror', (e) => pageErrors.push(String(e && e.message)));

  await check('P2b 先开户再问——不开户拿到的只会是 UNAUTHORIZED，判据的主语就不在场了', async () => {
    // ⚠ PRODUCTION 空库里**一个账号都没有**（演示账号属随包语料，已按 B7 整段跳过），
    //   第一屏是开户。第一版脚本没开户就去问模型状态，四个返回体全是 UNAUTHORIZED，
    //   于是"人话判据"红在了鉴权上——被测对象根本没被触达。
    //   客户的真实第一步就是开户，这里照做。
    await win.waitForSelector('#authOverlay', { state: 'visible', timeout: 150000 });
    await win.waitForTimeout(2000);
    // 本脚本可能被重复跑：第一次是开户屏，之后就是登录屏。两种都认，否则第二次会
    // 卡在等一个永远不可见的输入框上，最后红在鉴权而不是被测对象。
    const needInit = await win.evaluate(() => {
      const el = document.getElementById('initDisplayName');
      return !!el && getComputedStyle(el).visibility !== 'hidden' && el.offsetParent !== null;
    });
    if (needInit) {
      await win.fill('#initDisplayName', ADMIN.display);
      await win.fill('#initUsername', ADMIN.username);
      await win.fill('#initPassword', ADMIN.password);
      await win.fill('#initPasswordConfirm', ADMIN.password);
    } else {
      await win.waitForSelector('#authUsername', { state: 'visible', timeout: 90000 });
      await win.fill('#authUsername', ADMIN.username);
      await win.fill('#authPassword', ADMIN.password);
    }
    await win.click('#authSubmitBtn');
    await win.waitForFunction(() => {
      const hidden = (id) => {
        const n = document.getElementById(id);
        return !n || getComputedStyle(n).display === 'none' || getComputedStyle(n).visibility === 'hidden';
      };
      return hidden('authOverlay') && hidden('startupOverlay');
    }, undefined, { timeout: 150000 });
    await win.waitForTimeout(2500);
    // 开户后弹的「首次使用向导」会拦住整个界面
    await win.evaluate(() => { try { if (typeof closeModal === 'function') closeModal(); } catch (e) { /* ignore */ } });
    return { admin_account: ADMIN.username, created_now: needInit };
  });

  let probe = null;
  await check('P3 产品对外报的可用性：孤儿模型不得被说成"已就绪/可用/已激活"', async () => {
    await win.waitForTimeout(3000);
    probe = await win.evaluate(async (proc) => {
      const out = {};
      const call = async (fn) => { try { return await fn(); } catch (e) { return { threw: String((e && e.message) || e) }; } };
      out.train_status = await call(() => window.api.ml.trainStatus(proc));
      out.readiness = await call(() => window.api.ml.readinessGet({ process_code: proc, capability: 'ml_train' }));
      return out;
    }, ORPHAN_PROCESS);
    const ts = probe.train_status || {};
    // ⚠ 判据必须落在**产品自己给出的可用性声明**上，不能按关键词在整个 JSON 里搜——
    //   第一版那么写，命中的是结构化字段名（readiness_code / training_code），
    //   既说不清是什么在误导，也会把正常的机器码字段算成"文案"。
    const claims = {
      model_loaded: ts.model_loaded === true,
      status: ts.status,
      readiness_code: ts.readiness_code,
      sample_count: ts.sample_count,
      message: ts.message,
      targets: Array.isArray(ts.targets) ? ts.targets.length : null,
    };
    const readyish = claims.model_loaded && /READY/i.test(String(ts.readiness_code || ''));
    assert(!readyish,
      '库里没有这个工艺、模型注册表一行都没有，产品却声明模型已加载且就绪：'
      + JSON.stringify(claims)
      + ' —— 客户在一台全新的正式机上会看到"已有训练好的模型 + 样本数 + 指标"，'
      + '而这台机器上他一次训练都没跑过、这个工艺也还没装。');
    // ⚠ 修复（J81，裁定②）后这条从"红态收据"升级成"守住修复"：只断言"没报就绪"是不够的，
    //   那在"侧车压根没加载模型"的情况下也成立。必须同时证明**压制真的发生了**、
    //   而且是这条裁定干的（专用就绪码 + 随返回体披露的裁决对象）。
    assert(ts.factory_model && ts.factory_model.suppress === true,
      `没有出现 J81 的血缘裁决（factory_model.suppress）：${JSON.stringify(ts.factory_model || null)}`);
    assert(ts.factory_model.bundled === true,
      '裁决说这不是出厂模型 —— 那出厂标记没落下来，整条判据的前提就不成立');
    assert(ts.readiness_code === 'FACTORY_MODEL_NOT_ADMITTED',
      `就绪码是 ${ts.readiness_code}，不是本裁定的专用码`);
    assert(Number(ts.sample_count) === 0 && (!ts.targets || ts.targets.length === 0)
      && (!ts.metrics || Object.keys(ts.metrics).length === 0),
      `样本数/目标/指标没被一起压制：${JSON.stringify(claims)} —— 指标表会照样渲染出 R² 评级`);
    return claims;
  });

  await check('P3b 【同产物对照】给本机补一条训练记录后，必须**立刻**恢复正常上报（证明压制是有条件的）', async () => {
    // 没有这条对照，P3 的绿可能只是"永远不报可用"——那会打瘫本机训练完的正常主流程。
    // 这里直接写一条 `model_training_runs`（这是**状态前置**，不是证据造假：
    // 被判据的是"有本机训练记录时产品怎么说"，不是这条记录本身的业务含义），验完立刻删。
    const db = new Database(MAIN_DB);
    const info = db.prepare(
      'INSERT INTO model_training_runs (process_code, source_type, training_run_id, dataset_snapshot_json,'
      + ' dataset_sha256, training_metrics_json, validation_json, artifact_paths_json, status, created_by_name)'
      + " VALUES (?, 'LOCAL_TRAINING', ?, '{}', 'x', '{}', '{}', '{}', 'candidate', 'P0-1b 取证对照')"
    ).run(ORPHAN_PROCESS, `p01b-contrast-${Date.now()}`);
    db.close();
    try {
      const after = await win.evaluate(async (proc) => {
        try { return await window.api.ml.trainStatus(proc); }
        catch (e) { return { threw: String((e && e.message) || e) }; }
      }, ORPHAN_PROCESS);
      assert(after && after.factory_model, `拿不到裁决：${JSON.stringify(after)}`);
      assert(after.factory_model.suppress === false,
        `本机已有训练记录却仍被压制 —— 这会打瘫正常主流程：${JSON.stringify(after.factory_model)}`);
      assert(after.model_loaded === true,
        `压制解除后模型状态没恢复：${JSON.stringify({ model_loaded: after.model_loaded, status: after.status })}`);
      return {
        suppress_after_local_run: after.factory_model.suppress,
        model_loaded: after.model_loaded,
        readiness_code: after.readiness_code,
      };
    } finally {
      const cleanup = new Database(MAIN_DB);
      cleanup.prepare('DELETE FROM model_training_runs WHERE id = ?').run(info.lastInsertRowid);
      cleanup.close();
    }
  });

  await check('P4 说明文案必须是人话——只看**给人看的**字段，不看结构化机器码字段', () => {
    assert(probe, '前置 P3 未成立');
    // 只扫 message / errorMsg 这类给人看的字段；readiness_code / training_code / errorCode
    // 是结构化机器码，本来就该是大写常量，拿它们当"机器原文上屏"是判据主语搞错了。
    const strings = [];
    const walk = (v) => {
      if (!v || typeof v !== 'object') return;
      for (const [k, val] of Object.entries(v)) {
        if (typeof val === 'string' && /message|msg|reason|hint|detail/i.test(k)) strings.push(val);
        else if (val && typeof val === 'object') walk(val);
      }
    };
    walk(probe);
    const offenders = [];
    for (const s of strings) {
      for (const re of MACHINE_SHAPES) if (re.test(s)) offenders.push(s.slice(0, 160));
    }
    assert(offenders.length === 0, `用户可见文案里出现机器原文：\n    ${offenders.join('\n    ')}`);
    return { strings: strings.slice(0, 8) };
  });

  await app.close().catch(() => {});
  killApp();

  await check('P5 全程零 pageerror', () => {
    assert(pageErrors.length === 0, `渲染层报错：${pageErrors.join(' | ')}`);
    return { page_errors: 0 };
  });

  const failed = results.filter(r => !r.ok);
  const payload = {
    tag: 'STAGE11-P0-1B-ORPHAN-MODEL',
    at: new Date().toISOString(),
    seeded,
    db_state: dbState,
    probe,
    passed: results.length - failed.length,
    failed: failed.length,
    results,
  };
  const outFile = path.join(OUT_DIR, 'stage11-p0-1b.json');
  fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), 'utf-8');
  console.log(`[STAGE11-P0-1B] 通过 ${payload.passed} 项，失败 ${failed.length} 项 → ${outFile}`);
  for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : '：' + r.detail}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error('[STAGE11-P0-1B] 异常：', (e && e.stack) || e); killApp(); process.exit(1); });
