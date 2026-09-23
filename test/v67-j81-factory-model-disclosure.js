'use strict';
/**
 * TC67-J81-FACTORY-MODEL —— 随包出厂模型不得在"本机没训练过"时被报成可用。
 *
 * ## 这道门守什么
 *
 * 装机态实测（阶段 11，P0-1b 取证）：清数据卸载 → 装带语料的包 → 首启选 PRODUCTION，
 * 库里 `process_defs=0` / `ml_model_registry=0`、客户刚开完户，
 * 而 `ml:trainStatus` 返回 `model_loaded:true` / `readiness_code:'ML_READY'` /
 * `sample_count:9523` + 完整 K-Fold 指标，模型监控页据此显示
 * 「模型状态=已完成 / 数据池样本=9523 条 / 已训练目标=4 个 / R² 优秀」。
 * 同一时刻治理侧 `mlReadiness:get` 是诚实的（`runnable:false` + 阻断码 + 下一步）——
 * 误导来自**侧车工件状态被当成产品可用性**，绕开注册/晋级/激活链。
 *
 * 负责人裁定 ②「不算可用」。本门守的是**那条裁定的能力**，不是某一句文案：
 *
 * 1. **三条合取**（出厂标记 + 本机零训练记录 + 无已批准/已激活注册行）才压制；
 *    任一不成立都必须原样透传——**每一条都配一组同产物对照**，
 *    否则"压制"可能只是恒真（比如函数写死 return true 也能让第一条绿）。
 * 2. **方向单一**：叠加只会让声明变弱，永远不会把"未就绪"改成"就绪"。
 * 3. **只在一处边界叠加**：IPC `ml:trainStatus`。服务层 `getTrainStatus()` 必须保持侧车原始事实，
 *    否则 `awaitTrainingOutcome` 会把"刚训练完但还没写库"的模型判成出厂模型。
 * 4. **渲染层不得自己推断**：判据在主进程一处，界面只读结论。两边各写一套迟早跑偏。
 *
 * 用法：node test/v67-j81-factory-model-disclosure.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.resolve(__dirname, '..');
const mod = require(path.join(root, 'dist', 'services', 'bundled-model-provenance'));

const passed = [];
const failed = [];
function check(name, fn) {
  try { fn(); passed.push(name); }
  catch (e) { failed.push(`${name}：${e && e.message}`); }
}

const PROC = 'needle_coke';

/** 造一个临时"模型目录 + 库"，按参数决定三条证据各自成不成立。 */
function scenario({ bundled, localRuns, admittedRows }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-j81-'));
  const modelsDir = path.join(dir, 'models');
  const procDir = path.join(modelsDir, PROC);
  fs.mkdirSync(procDir, { recursive: true });
  // 模型文件本身总是在——这正是缺陷成立的前提（侧车看到文件就加载）。
  fs.writeFileSync(path.join(procDir, 'xgb_model_true_density.pkl'), 'BINARY');
  if (bundled) {
    mod.writeBundledModelOrigin(procDir, {
      appVersion: '1.1.5', seededAt: new Date().toISOString(), source: 'packaged_resources',
      data_origin: 'SYNTHETIC_DEMO', customer_prediction_allowed: false,
    });
  }
  const db = new Database(path.join(dir, 'probe.db'));
  db.exec('CREATE TABLE model_training_runs (id INTEGER PRIMARY KEY, process_code TEXT NOT NULL)');
  db.exec('CREATE TABLE ml_model_registry (id INTEGER PRIMARY KEY, process_code TEXT NOT NULL, status TEXT NOT NULL)');
  for (let i = 0; i < localRuns; i += 1) {
    db.prepare('INSERT INTO model_training_runs (process_code) VALUES (?)').run(PROC);
  }
  for (let i = 0; i < admittedRows; i += 1) {
    db.prepare('INSERT INTO ml_model_registry (process_code, status) VALUES (?, ?)').run(PROC, 'active');
  }
  return { dir, modelsDir, db, cleanup: () => { try { db.close(); } catch (e) { /* ignore */ } fs.rmSync(dir, { recursive: true, force: true }); } };
}

/** 真机上那一份返回体（阶段 11 收据原样节选）。 */
function sidecarStatus() {
  return {
    status: 'done',
    progress: 0,
    message: '已恢复 [xgboost] 模型（训练于 2026-08-09T02:39:45.502628+00:00）',
    sample_count: 9523,
    model_loaded: true,
    targets: ['true_density', 'CTE_value', 'sulfur_content_product', 'ash_content'],
    feature_count: 14,
    metrics: { true_density: { r2: 0.767, mae: 0.0045 } },
    readiness_code: 'ML_READY',
    readiness_message: '',
    ml_available: true,
  };
}

check('A0 前置：被测导出都在（主语不存在时下面全是恒真）', () => {
  for (const fn of ['assessFactoryModel', 'applyFactoryModelDisclosure', 'writeBundledModelOrigin', 'readBundledModelOrigin']) {
    assert.strictEqual(typeof mod[fn], 'function', `缺导出 ${fn}`);
  }
  assert.strictEqual(typeof mod.FACTORY_MODEL_NOT_ADMITTED, 'string', '缺就绪码常量');
});

check('A1 【主判据】出厂标记 + 本机零训练 + 无已批准注册行 ⇒ 必须压制', () => {
  const s = scenario({ bundled: true, localRuns: 0, admittedRows: 0 });
  try {
    const v = mod.assessFactoryModel(PROC, s.db, s.modelsDir);
    assert.strictEqual(v.suppress, true, `未压制：${JSON.stringify(v)}`);
    assert.ok(v.reason && v.reason.length > 10, '压制必须给人话原因');
    assert.ok(v.next_step && v.next_step.length > 10, '压制必须给下一步');
    assert.strictEqual(v.bundled_data_origin, 'SYNTHETIC_DEMO', '信任来源必须标明合成演示数据');
    assert.strictEqual(v.bundled_model_customer_prediction_allowed, false, '随包模型不得取得真实客户预测资格');
    // 原因必须说清"这台机器没训练过"，不能只说"不可用"。
    assert.ok(/没有训练过|尚未|出厂/.test(v.reason), `原因没说清是什么情况：${v.reason}`);
  } finally { s.cleanup(); }
});

check('A2 【对照·本机训练过】有 model_training_runs 记录 ⇒ 不得压制（证明 A1 不是恒真）', () => {
  const s = scenario({ bundled: true, localRuns: 1, admittedRows: 0 });
  try {
    const v = mod.assessFactoryModel(PROC, s.db, s.modelsDir);
    assert.strictEqual(v.suppress, false,
      `本机训练过却被压制 —— 这会打瘫正常主流程：${JSON.stringify(v)}`);
  } finally { s.cleanup(); }
});

check('A3 【对照·走完注册链】有 approved/active 注册行 ⇒ 不得压制（裁定的另一半）', () => {
  const s = scenario({ bundled: true, localRuns: 0, admittedRows: 1 });
  try {
    const v = mod.assessFactoryModel(PROC, s.db, s.modelsDir);
    assert.strictEqual(v.suppress, false, `已走完注册链却被压制：${JSON.stringify(v)}`);
  } finally { s.cleanup(); }
});

check('A4 【对照·没有出厂标记】不得靠"库里没记录"反推成出厂模型', () => {
  const s = scenario({ bundled: false, localRuns: 0, admittedRows: 0 });
  try {
    const v = mod.assessFactoryModel(PROC, s.db, s.modelsDir);
    assert.strictEqual(v.bundled, false, '没有标记却判成出厂模型');
    assert.strictEqual(v.suppress, false,
      '靠"库里没记录"反推会把首启被打断之类的状态一起误判——判身份要用正向证据');
  } finally { s.cleanup(); }
});

check('A5 【标记损坏】标记文件损坏 / 来源不对时按"没有标记"处理，不压制', () => {
  const s = scenario({ bundled: true, localRuns: 0, admittedRows: 0 });
  try {
    fs.writeFileSync(path.join(s.modelsDir, PROC, mod.BUNDLED_MODEL_ORIGIN_FILE), '{ 坏 json');
    const v = mod.assessFactoryModel(PROC, s.db, s.modelsDir);
    assert.strictEqual(v.suppress, false, '标记损坏时不得猜');
  } finally { s.cleanup(); }
});

check('A6 【缺省工艺】processCode 缺省时按侧车的默认工艺判（否则判的是另一个工艺）', () => {
  const s = scenario({ bundled: true, localRuns: 0, admittedRows: 0 });
  try {
    const v = mod.assessFactoryModel(undefined, s.db, s.modelsDir);
    assert.strictEqual(v.process_code, mod.ML_DEFAULT_PROCESS_CODE,
      '缺省工艺没有对齐 ml/server.py 的默认工艺');
    assert.strictEqual(v.suppress, true, '缺省工艺下没压制');
  } finally { s.cleanup(); }
});

check('B1 【叠加·压制】真机那份返回体必须被改成"尚未训练"，四个大字段一个不留', () => {
  const s = scenario({ bundled: true, localRuns: 0, admittedRows: 0 });
  try {
    const v = mod.assessFactoryModel(PROC, s.db, s.modelsDir);
    const out = mod.applyFactoryModelDisclosure(sidecarStatus(), v);
    assert.strictEqual(out.model_loaded, false, 'model_loaded 仍为 true');
    assert.strictEqual(out.sample_count, 0, `sample_count 仍是 ${out.sample_count}`);
    assert.deepStrictEqual(out.targets, [], 'targets 仍在');
    assert.deepStrictEqual(out.metrics, {}, 'metrics 仍在 —— 指标表会照样渲染出 R² 评级');
    assert.notStrictEqual(out.readiness_code, 'ML_READY', 'readiness_code 仍是 ML_READY');
    assert.strictEqual(out.readiness_code, mod.FACTORY_MODEL_NOT_ADMITTED, '就绪码没换成本裁定的专用码');
    assert.ok(!/已恢复|xgboost/.test(String(out.message)), `message 仍在说"已恢复模型"：${out.message}`);
    assert.strictEqual(out.factory_model.suppress, true, '没有把裁决随返回体披露给界面');
  } finally { s.cleanup(); }
});

check('B2 【叠加·方向单一】不压制时逐字段原样透传（只会让声明变弱，不会变强）', () => {
  const s = scenario({ bundled: true, localRuns: 3, admittedRows: 0 });
  try {
    const v = mod.assessFactoryModel(PROC, s.db, s.modelsDir);
    const raw = sidecarStatus();
    const out = mod.applyFactoryModelDisclosure(raw, v);
    for (const key of Object.keys(raw)) {
      assert.deepStrictEqual(out[key], raw[key], `不压制时字段 ${key} 被改了`);
    }
    assert.strictEqual(out.factory_model.suppress, false, '披露对象说反了');
  } finally { s.cleanup(); }
});

check('C1 【结构·标记只在植入那一刻落】seedBundledMlModels 拷完必须写出厂标记', () => {
  const src = fs.readFileSync(path.join(root, 'src', 'main', 'bootstrap.ts'), 'utf-8');
  const at = src.indexOf('function seedBundledMlModels(');
  assert.ok(at > 0, '找不到 seedBundledMlModels —— 判据主语不存在');
  const body = src.slice(at, src.indexOf('\n}\n', at) > at ? src.indexOf('\n}\n', at) : at + 3000);
  const cp = body.indexOf('cpSync');
  const mark = body.indexOf('writeBundledModelOrigin');
  assert.ok(cp > 0, '植入逻辑里找不到 cpSync');
  assert.ok(mark > cp,
    '出厂标记没有写在拷贝之后 —— 植入那一刻是唯一能确知来源的时点，'
      + '错过它就只能靠"库里有没有记录"反推');
  assert.match(body, /data_origin:\s*'SYNTHETIC_DEMO'/, '出厂标记必须写入合成训练来源');
  assert.match(body, /customer_prediction_allowed:\s*false/, '出厂标记必须明确禁止真实客户预测');
});

check('C2 【结构·只在一处边界叠加】IPC 叠加、服务层保持侧车原始事实', () => {
  const ipc = fs.readFileSync(path.join(root, 'src', 'main', 'ipc', 'ml-training.ts'), 'utf-8');
  const at = ipc.indexOf("ipcMain.handle('ml:trainStatus'");
  assert.ok(at > 0, '找不到 ml:trainStatus handler');
  const body = ipc.slice(at, at + 800);
  assert.ok(/applyFactoryModelDisclosure/.test(body), 'IPC 边界没有叠加血缘裁决');
  assert.ok(/assessFactoryModel/.test(body), 'IPC 边界没有取血缘裁决');

  const bridge = fs.readFileSync(path.join(root, 'src', 'services', 'ml-bridge-service.ts'), 'utf-8');
  assert.ok(!/applyFactoryModelDisclosure|assessFactoryModel/.test(bridge),
    '服务层也叠加了 —— `awaitTrainingOutcome` 会把"刚训练完还没写库"的模型判成出厂模型，'
    + '训练成功会被自己判成失败');
});

check('C3 【结构·渲染层不得自己推断】界面只读结论，不重算判据', () => {
  const page = fs.readFileSync(path.join(root, 'src', 'renderer', 'pages', 'page-ml-monitor.js'), 'utf-8');
  const at = page.indexOf('window.api.ml.trainStatus(');
  assert.ok(at > 0, '找不到 trainStatus 调用点');
  const body = page.slice(at, at + 3000);
  assert.ok(/factory_model/.test(body), '界面没有消费主进程给的裁决');
  assert.ok(!/ml_model_registry|model_training_runs/.test(body),
    '渲染层自己查了注册表/训练记录 —— 判据必须只有主进程一处，两边各写一套迟早跑偏');
});

check('C4 【列名漂移】判据用到的列必须真的在 DDL 事实源里', () => {
  // 本门用的是临时表，列名写错不会被自己发现；因此对真正的迁移源码交叉核一次。
  const dir = path.join(root, 'src', 'main', 'migrations');
  let all = '';
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith('.ts')) all += fs.readFileSync(p, 'utf-8');
    }
  };
  walk(dir);
  assert.ok(/model_training_runs[\s\S]{0,800}process_code/.test(all),
    'model_training_runs 里找不到 process_code 列，判据的 WHERE 会永远数出 0');
  assert.ok(/ml_model_registry[\s\S]{0,1200}process_code/.test(all),
    'ml_model_registry 里找不到 process_code 列');
  assert.ok(/ml_model_registry[\s\S]{0,1600}'approved','active'|approved[\s\S]{0,60}active/.test(all),
    "ml_model_registry.status 的取值里找不到 approved/active —— 判据认的状态名可能已漂移");
});

console.log(`[TC67-J81-FACTORY-MODEL] 通过 ${passed.length} 项`);
passed.forEach((n) => console.log(`  ✓ ${n}`));
if (failed.length) {
  console.error(`[TC67-J81-FACTORY-MODEL] 失败 ${failed.length} 项`);
  failed.forEach((m) => console.error(`  ✗ ${m}`));
}
process.exitCode = failed.length ? 1 : 0;
