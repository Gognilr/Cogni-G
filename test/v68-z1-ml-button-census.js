'use strict';
/**
 * V6.8 Z1 · 模型治理页按钮普查（TC68-ML-CENSUS）
 *
 * 模型治理页 14 个 Tab（基础 5 + 研究级 9）、87 个 ml.* 交互，此前没有按钮级普查。本门沿用工艺组态普查的引擎
 * （test/helpers/ui-action-census.js）：每个渲染出的 ml.* 都要被真实委托触发一次，或在 NOT_REACHED 写明原因；
 * 触发后断言无未捕获错误 / 未处理拒绝 / 未注册 action / 内部错误漏给用户 / 残留遮罩。
 *
 * **与已安装应用完全隔离**：常驻 ML 服务固定在 17765（已安装的现场应用正在用它），测试实例若连过去，
 * 训练 / 清数据 / 回滚会直接改掉现场模型。本门自起一个隔离 ML 服务（仓库 venv，随机端口，模型目录＝仓库随包模型的临时副本），
 * 经 NODE_ENV=test + COGNIPLANT_TEST_ML_SERVICE_URL 只让本测试实例连它（同 v57-q1-isolated-ml-e2e）。
 * 「启动 / 重启 / 停止服务」三个按钮会在本机起停 ML 进程并按命令行清理同路径进程，不在普查里触发。
 *
 * 用法：node test/v68-z1-ml-button-census.js   （ML_CENSUS_VERBOSE=1 打印每次触发与提示）
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { firstLogin } = require('./helpers/ui-first-login');
const { ROOT, declaredActions, launchCensusApp, createCensusEngine } = require('./helpers/ui-action-census');

const ADMIN = { displayName: 'ML 普查管理员', username: 'mlcensus', password: 'MlCensus@12345' };
const VERBOSE = process.env.ML_CENSUS_VERBOSE === '1';
const ML_SOURCES = [
  'src/renderer/pages/page-ml-monitor.js',
  ...fs.readdirSync(path.join(ROOT, 'src/renderer/pages/ml-monitor')).filter(f => f.endsWith('.js')).map(f => 'src/renderer/pages/ml-monitor/' + f),
];

/** 普查到不了的控件：每条必须写明原因。能补状态的不要写进来。 */
const NOT_REACHED = {
  'ml.startService': '会在本机拉起 ML 进程并按命令行清理同路径进程、抢占 17765（与已安装应用冲突），普查不触发；起停由 v57-q1-isolated-ml-e2e 等守护',
  'ml.restartService': '同上：会杀本机 ML 进程再拉起，普查不触发',
  'ml.stopService': '同上：会停掉本机 ML 进程，普查不触发',
  'ml.showPythonPathConfigLink': '「配置 Python 路径」链接只在 ML 以 Python 脚本模式运行或启动失败时出现；普查不在本机起停 ML 进程，到不了这两种启动态。链接打开的配置弹窗本身在「Python 路径配置」状态直接普查',
  'ml.loadEquipmentLossSummary': '「设备健康经济损失」卡片随经济模块关闭（默认）整块不渲染——按设计不可见；经济打开态由 verify:econ 守护',
  'ml.loadEquipmentLossSummarySelect': '同上：经济模块关闭时不渲染',
  'ml.runEconOptimize': '反算页「③ 经济目标寻优」随经济模块关闭（默认）整块不渲染——按设计不可见',
  'ml.versionPagePrev': '训练版本不足一页（>10 条才分页）时不渲染翻页；夹具只有随包模型的版本',
  'ml.versionPageNext': '同上：版本不足一页时不渲染',
  'ml.sentinelConfirm': '训练数据哨兵只在已完成任务里发现缺批次 / 缺来源血缘的可疑任务时弹出；夹具没有已完成任务',
  'ml.confirmExcelTrain': '需要选中一份合规的训练 Excel 才会弹出确认；普查的文件对话框对 Excel 一律取消（Excel 训练链由 v57-m2 等守护，装机实测走真实文件）',
  'ml.savePythonPath': '合法路径会保存并重启本机 ML 进程（与起停同类），普查不触发；非法路径的提示由下方 R2 专项验证',
  'ml.runDagAnalysis': '贝叶斯 DAG 引擎需累计 200 个样本才解锁，未解锁时只显示进度条；夹具样本远不足',
  'ml.toggleDagFusion': '同上：DAG 解锁后才渲染因果拓扑融合开关',
  'ml.whatIfActivateField': 'What-if 滑块只在该任务分析时调用过已上岗 ML 模型、产出各因素影响度后出现；夹具任务没有预测（R1：未上岗不调 ML）',
  'ml.whatIfSliderInput': '同上：需要任务的预测影响度才出现滑块',
  'ml.whatIfToggleMode': '同上：多变量模式开关随滑块面板出现',
  'ml.g2ClearBias': 'EWMA 偏差校正状态只在有预测且回填实绩后出现；夹具没有预测',
  'ml.diagToggleDetail': '「展开路径链」只在诊断命中因果路径时出现；夹具图谱没有可命中的历史标签路径',
  'ml.gainMatrixExportCsv': '「导出 CSV」只在增益矩阵算出结果后出现；随包模型的特征契约是 winfeat.v1、运行时只接受 v2，侧车拒绝用它预测（报错已改为指名真因，见 R3）。需用本厂数据重训后才可达',
  'ml.cancelReverseJob': '反算异步任务需先在指标 Schema 配好目标 / 控制变量角色才会启动（未配置时「开始反算」转去「前往指标角色配置」，该入口已普查）；取消按钮只在运行中的任务上出现',
};
/** 派发型 action：同名不同参数是不同功能 */
const DISPATCHERS = new Set(['ml.switchTab', 'ml.switchPage']);
/** 高危：普查结束后单独触发（只打在隔离 ML 服务上） */
const HIGH_RISK = new Set(['ml.clearData']);
/** 换状态 / 离页类：触发后不下钻 */
const NO_DRILL = new Set(['ml.switchTab', 'ml.switchPage', 'ml.toggleAdvanced']);
// 永不触发：会在本机起停 / 重启 ML 进程的控件（其余 NOT_REACHED 是到不了，不是不能点）
const SKIP = new Set(['ml.startService', 'ml.restartService', 'ml.stopService', 'ml.savePythonPath']);

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
    srv.on('error', reject);
  });
}
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b); else fs.copyFileSync(a, b);
  }
}

async function startIsolatedMl(tempDir) {
  const mlRoot = path.join(ROOT, 'ml');
  const python = process.env.COGNIG_TEST_ML_PYTHON || path.join(mlRoot, '.venv', 'Scripts', 'python.exe');
  assert(fs.existsSync(python), `缺少 ML 虚拟环境：${python}`);
  const modelDir = path.join(tempDir, 'models');
  // 随包模型的临时副本：现场同样装着这批合成数据训练的随包模型（D2 要验的就是它们被如实标注）
  copyDir(path.join(mlRoot, 'models'), modelDir);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, ML_MODEL_DIR: modelDir, ML_PORT: String(port), ML_AUTH_TOKEN: '' };
  delete env.ML_PARENT_PID;
  const child = spawn(python, ['server.py'], { cwd: mlRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let spawnError = null;
  child.once('error', e => { spawnError = e; });
  if (VERBOSE) { child.stdout.on('data', c => process.stdout.write(`[ML] ${c}`)); child.stderr.on('data', c => process.stderr.write(`[ML] ${c}`)); }
  else { child.stdout.resume(); child.stderr.resume(); }
  const deadline = Date.now() + 120000;
  for (;;) {
    if (spawnError) throw new Error(`隔离 ML 服务无法启动：${spawnError.message}`);
    try { const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) }); if (r.ok) break; } catch { /* 还没起来 */ }
    if (Date.now() > deadline) { child.kill(); throw new Error('隔离 ML 服务 120s 内未就绪'); }
    await new Promise(r => setTimeout(r, 1000));
  }
  return { child, url, modelDir };
}

async function main() {
  const declared = declaredActions('ml.', ML_SOURCES);
  assert(declared.size >= 60, `声明的 ml.* action 只扫到 ${declared.size} 个，扫描口径失效`);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognig-v68-ml-census-'));
  const packFile = path.join(ROOT, 'resources', 'industry-packs', 'needle-coke-demo.cgpack');
  let ml, app, userData, eng;
  try {
    ml = await startIsolatedMl(tempDir);
    if (VERBOSE) console.log('隔离 ML 服务：', ml.url, ml.modelDir);
    ({ app, userData } = await launchCensusApp({
      label: 'v68-ml-census',
      fixtures: { pack: packFile },
      pickOpenFile: (opts, fx) => {
        const exts = [].concat(...(((opts || {}).filters) || []).map(f => f.extensions || [])).map(e => String(e).toLowerCase());
        if (exts.includes('cgpack')) return fx.pack;
        return null;   // Excel 训练等选文件一律取消
      },
      env: { NODE_ENV: 'test', COGNIPLANT_TEST_ML_SERVICE_URL: ml.url },
    }));
    const win = await app.firstWindow();
    eng = createCensusEngine({
      win, prefix: 'ml.', pageId: 'page-ml-monitor', adminPassword: ADMIN.password,
      dispatchers: DISPATCHERS, highRisk: HIGH_RISK, noDrill: NO_DRILL, skip: SKIP, verbose: VERBOSE,
      submitRe: /[sS]ave|[sS]ubmit|[aA]dd[A-Z]|[cC]onfirm|[rR]egister|[cC]reate[A-Z]|[rR]un[A-Z]|[cC]ompute/,
      destructiveRe: /clear|Clear|remove|Remove|cancel|Cancel|revTargetRemove|revConstrRemove/,
      answerConfirm: true,   // 训练等动作先弹公共确认框；不确认就永远走不到真实请求（只打在隔离 ML 与临时库上）
    });
    const { crawl, cleanModals, fillCapability } = eng;

    await firstLogin(win, ADMIN, { userData, label: 'v68-z1-ml-button-census' });
    await win.evaluate(() => { try { localStorage.setItem('__onboarding_shown_v1', '1'); } catch (e) { /* ignore */ } });
    await win.waitForTimeout(1500);
    await eng.instrument();
    await cleanModals();

    // ② 夹具：经工艺库画廊导入针状焦（随包模型所在工艺，与现场一致的「只有合成随包模型」状态）
    await win.evaluate(() => window.switchPage('page-process-graph'));
    await win.waitForFunction(() => typeof window.pgImportBundledPack === 'function', undefined, { timeout: 60000 });
    await win.evaluate(() => window.pgImportBundledPack());
    await win.waitForSelector('#pgPackGallery [data-action="pg.doImportBundled"]', { timeout: 30000 });
    const packPicked = await win.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('#pgPackGallery [data-action="pg.doImportBundled"]'));
      const el = btns.find(b => /needle|针状焦/i.test(b.closest('.pack-card').getAttribute('data-pack-name'))) || btns[0];
      el.click();
      return el.closest('.pack-card').getAttribute('data-pack-name');
    });
    for (let i = 0; i < 20 && !(await fillCapability()); i++) await win.waitForTimeout(250);
    await win.waitForTimeout(2000);
    await cleanModals();
    if (VERBOSE) console.log('夹具工艺包：', packPicked);

    // ── 进入模型治理 ────────────────────────────────────────────────────────────
    await win.evaluate(() => window.switchPage('page-ml-monitor'));
    await win.waitForFunction(() => typeof window.mlSwitchTab === 'function', undefined, { timeout: 60000 });
    await win.waitForTimeout(2500);
    const health = await win.evaluate(() => (document.getElementById('mlServiceLabel') || {}).textContent || '');
    if (VERBOSE) console.log('ML 服务状态栏：', health);

    const setAdvanced = async (on) => {
      await win.evaluate(async (want) => { if (!!window._mlAdvancedMode !== want && typeof window.mlToggleAdvanced === 'function') await window.mlToggleAdvanced(); }, on);
      await win.waitForTimeout(600);
    };
    const atTab = (tab, advanced) => async () => {
      await setAdvanced(!!advanced);
      await win.evaluate(async (tb) => { await window.mlSwitchTab(tb); }, tab);
      await win.waitForTimeout(1500);
    };
    const tabsOf = async () => win.evaluate(() => Array.from(document.querySelectorAll('[data-action="ml.switchTab"]'))
      .map(b => { try { return JSON.parse(b.getAttribute('data-action-args') || '[]')[0]; } catch (e) { return null; } }).filter(Boolean));

    // ②' 夹具：一份能过注册闸的训练收据（**直接写库**，同 v57-t2-core-e2e 的做法）——只为让模型门的注册 / 验证 / 批准 /
    // 激活 / 资格 / 门槛 / 预测台账按钮渲染出来供普查点击。它**不证明**正式训练链在产品里可达：那条链由装机实测
    // （从已完成任务 / Excel 训练走真实入口）与 v67-j28 / v61-m6 等门守护。
    const receipt = await app.evaluate(async (_electronModule, distDir) => {
      const req = process.mainModule.require;
      const crypto = req('crypto');
      const db = req(distDir + '/main/database').getDatabase();
      const fields = db.prepare(`SELECT field_code FROM field_dictionary WHERE process_code='needle_coke' ORDER BY field_code LIMIT 2`).all().map(r => r.field_code);
      if (fields.length < 2) return { error: 'needle_coke 字典字段不足' };
      const admin = db.prepare(`SELECT id, display_name FROM users WHERE role='admin' ORDER BY id LIMIT 1`).get();
      const [feature, target] = fields;
      const snapshot = JSON.stringify({ schema_version: 1, process_code: 'needle_coke', measurements: [{ sample_id: 1, field_code: feature, value_number: 1300 }, { sample_id: 1, field_code: target, value_number: 2.16 }] });
      const sha = crypto.createHash('sha256').update(snapshot).digest('hex');
      const runId = 'ml-census-run-' + Date.now();
      const paths = { snapshot_path: '/census/ml/version_snapshots/1.json', artifact_paths: { model_meta: '/census/ml/model_meta.json', scaler: '/census/ml/scaler.pkl', models: ['/census/ml/xgb_model.pkl'] } };
      const metrics = { status: { [target]: { r2: 0.9, validation_available: true, validation_mode: 'kfold_random', skill_score: 0.9 } }, version: { version_id: 1, training_run_id: runId, sample_count: 1, target_count: 1, snapshot_path: paths.snapshot_path, artifact_paths: paths.artifact_paths } };
      const validation = { receipt_type: 'dataset_validation', passed: true, dataset_sha256: sha };
      const candidateId = Number(db.prepare(`INSERT INTO model_training_candidates (process_code,source_type,source_reference,dataset_snapshot_json,dataset_sha256,status,created_by_name)
        VALUES ('needle_coke','FEEDBACK','feedback:ml-census',?,?,'consumed',?)`).run(snapshot, sha, admin.display_name).lastInsertRowid);
      const id = Number(db.prepare(`INSERT INTO model_training_runs
        (candidate_id,process_code,source_type,training_run_id,training_config_json,dataset_snapshot_json,dataset_sha256,training_metrics_json,validation_json,artifact_paths_json,status,created_by_user_id,created_by_name)
        VALUES (?,'needle_coke','LOCAL_TRAINING',?,?,?,?,?,?,?,'validated',?,?)`).run(
        candidateId, runId, JSON.stringify({ feature_field_codes: [feature], target_field_codes: [target], model_type: 'xgboost' }),
        snapshot, sha, JSON.stringify(metrics), JSON.stringify(validation), JSON.stringify(paths), admin.id, admin.display_name).lastInsertRowid);
      // 业务职责：走产品授权服务（「系统设置 → 用户管理 → 业务职责」背后同一个 grantAccess），
      // 否则模型门的注册 / 验证 / 激活一律被业务授权断言挡下，后面的按钮渲染不出来
      const governance = req(distDir + '/services/governance-service').governanceService;
      const grantor = { userId: admin.id, name: admin.display_name, role: 'admin' };
      const scope = { process_code: 'needle_coke' };
      // R13：单机不设第二审批人——同一管理员持有训练员 + 验证员 + 激活员职责必须授得出去（失败即如实上报，不吞）
      const grantErrors = [];
      for (const [duty, action] of [['MODEL_TRAINER', 'CREATE'], ['MODEL_VALIDATOR', 'VALIDATE'], ['MODEL_VALIDATOR', 'REVIEW'], ['MODEL_VALIDATOR', 'APPROVE'], ['MODEL_ACTIVATOR', 'ACTIVATE']]) {
        try { governance.grantAccess(grantor, admin.id, duty, { action, resource_type: 'MODEL_VALIDATION', resource_id: '*', scope }); }
        catch (e) { grantErrors.push(duty + '/' + action + '：' + (e && e.message)); }
      }
      return { id, feature, target, grantErrors };
    }, path.join(ROOT, 'dist').replace(/\\/g, '/'));
    if (!receipt || !receipt.id) eng.failures.push(`训练收据夹具建立失败：${JSON.stringify(receipt)}`);
    else if (receipt.grantErrors && receipt.grantErrors.length) eng.failures.push(`R13 单人授权失败（单机不设第二审批人，同一人须能持有训练 / 验证 / 激活职责）：${receipt.grantErrors.join('；')}`);
    if (VERBOSE) console.log('训练收据夹具：', JSON.stringify(receipt));

    // ③ 按 Tab 普查：基础 Tab → 打开研究级后的全部 Tab
    await eng.restoreBase(() => setAdvanced(false));
    const basic = await tabsOf();
    for (const tab of basic) await crawl(`基础·${tab}`, atTab(tab, false), '#page-ml-monitor');
    await eng.restoreBase(() => setAdvanced(true));
    const all = await tabsOf();
    for (const tab of all.filter(tb => !basic.includes(tb))) await crawl(`研究级·${tab}`, atTab(tab, true), '#page-ml-monitor');
    if (VERBOSE) console.log('Tab：基础', basic.join(','), '· 研究级', all.filter(tb => !basic.includes(tb)).join(','));

    // 模型门补扫：技术验证之后才出现「批准」，批准之后才出现「激活」——各补一轮
    await crawl('基础·governance·二轮', atTab('governance', false), '#page-ml-monitor');
    await crawl('基础·governance·三轮', atTab('governance', false), '#page-ml-monitor');

    // Python 路径配置弹窗：链接只在脚本模式 / 启动失败时出现（见 NOT_REACHED），弹窗内的检测 / 浏览 / 保存直接普查
    await crawl('Python 路径配置', async () => { await win.evaluate(() => window.mlShowPythonPathConfig && window.mlShowPythonPathConfig()); await win.waitForTimeout(800); }, null);

    // 反算：先加好目标 / 约束，「开始反算」才有东西算，「取消」「删除约束」才会出现
    const reverseWith = (withConstraint) => async () => {
      await atTab('reverse', true)();
      await win.evaluate((c) => {
        const pick = (id) => { const sel = document.getElementById(id); const opt = sel && Array.from(sel.options).find(o => o.value); if (opt) { sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true })); } };
        pick('mlRevTargetField');
        const v = document.getElementById('mlRevTargetValue'); if (v) v.value = '1';
        if (window.mlAddReverseTarget) window.mlAddReverseTarget();
        if (c) {
          pick('mlRevConstrField');
          const lo = document.getElementById('mlRevConstrMin'); const hi = document.getElementById('mlRevConstrMax');
          if (lo) lo.value = '0'; if (hi) hi.value = '10';
          if (window.mlAddReverseConstraint) window.mlAddReverseConstraint();
        }
      }, withConstraint);
      await win.waitForTimeout(800);
    };
    await crawl('研究级·reverse·已加目标', reverseWith(false), '#page-ml-monitor');
    await crawl('研究级·reverse·已加目标与约束', reverseWith(true), '#page-ml-monitor');

    // 增益矩阵：「计算」在选中基准任务前是禁用的——先选任务，算完才出现「导出 CSV」
    await crawl('基础·gainmatrix·已选任务', async () => {
      await atTab('gainmatrix', false)();
      await win.evaluate(() => { const sel = document.getElementById('gmTaskSelect'); const opt = sel && Array.from(sel.options).find(o => o.value); if (opt) { sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true })); } });
      await win.waitForTimeout(1500);
    }, '#page-ml-monitor');
    // R3（Z1 ㊿）：增益矩阵算不出来时，提示必须指名真因。随包模型特征契约是 winfeat.v1（运行时只收 v2），
    // 原先一律报「ML 服务未就绪或模型未训练」——服务明明是好的，照着排查只会白费功夫
    {
      await eng.restoreBase(async () => { await atTab('gainmatrix', false)(); await win.evaluate(() => { const sel = document.getElementById('gmTaskSelect'); const opt = sel && Array.from(sel.options).find(o => o.value); if (opt) { sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true })); } }); await win.waitForTimeout(1500); });
      await win.evaluate(async () => { if (window.mlGainMatrixCompute) await window.mlGainMatrixCompute(); });
      await win.waitForTimeout(3000);
      const gm = await win.evaluate(() => ({
        text: ((document.getElementById('gmResultPanel') || {}).innerText || '').replace(/\s+/g, ' ').slice(0, 300),
        exportShown: (() => { const b = document.getElementById('gmExportBtn'); return !!(b && b.style.display !== 'none' && b.offsetParent); })(),
      }));
      if (VERBOSE) console.log('增益矩阵结果：', gm.text);
      if (!gm.exportShown) {
        if (/未就绪或模型未训练/.test(gm.text)) eng.failures.push(`R3 增益矩阵失败提示仍是笼统的「未就绪或模型未训练」：${gm.text}`);
        if (/window_feature_schema/.test(gm.text) && !/特征契约版本已停用/.test(gm.text)) eng.failures.push(`R3 增益矩阵因特征契约停用失败，提示却没说出这个真因：${gm.text}`);
        if (!gm.text) eng.failures.push('R3 增益矩阵既没有结果也没有任何提示');
      }
    }
    // 物理基线：须先「加载工艺指标」
    await crawl('研究级·schema·已加载指标', async () => {
      await atTab('schema', true)();
      await win.evaluate(async () => { if (window.mlLoadSchemaMetrics) await window.mlLoadSchemaMetrics(); });
      await win.waitForTimeout(1500);
    }, '#page-ml-monitor');
    // 机理发现：须选目标并勾选候选输入
    await crawl('研究级·analysis·机理发现已选', async () => {
      await atTab('analysis', true)();
      await win.evaluate(async () => { if (window.mlDiscoverInit) await window.mlDiscoverInit(); });
      await win.waitForTimeout(1200);
      await win.evaluate(() => {
        const sel = document.getElementById('mlDiscTarget'); const opt = sel && Array.from(sel.options).find(o => o.value);
        if (opt) { sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true })); }
        Array.from(document.querySelectorAll('.mlDiscInput')).filter(c => !sel || c.value !== sel.value).slice(0, 3).forEach(c => { c.checked = true; });
      });
    }, '#page-ml-monitor');

    if (VERBOSE) {
      await eng.restoreBase(async () => { await atTab('analysis', true)(); await win.evaluate(async () => { if (window.mlDiscoverInit) await window.mlDiscoverInit(); }); await win.waitForTimeout(1200); });
      const disc = await win.evaluate(async () => {
        const sel = document.getElementById('mlDiscTarget'); const opts = sel ? Array.from(sel.options).map(o => o.value).filter(Boolean) : [];
        const out = [];
        for (const v of opts.slice(0, 6)) { sel.value = v; Array.from(document.querySelectorAll('.mlDiscInput')).forEach((c, i) => { c.checked = c.value !== v && i < 4; }); await window.mlDiscoverRun(); await new Promise(r => setTimeout(r, 2500)); out.push(v + ' => ' + ((document.getElementById('mlDiscResult') || {}).innerText || '').replace(/\s+/g, ' ').slice(0, 120)); }
        return out;
      });
      console.log('机理发现逐目标：', JSON.stringify(disc, null, 1));
    }

    // R2（Z1 ㊿）：Python 路径填非法值保存——须中文提示、留在弹窗、不重启服务，不得抛未捕获错误 / 未处理拒绝
    {
      await eng.restoreBase(async () => { await win.evaluate(() => window.mlShowPythonPathConfig && window.mlShowPythonPathConfig()); await win.waitForTimeout(800); });
      const e0 = eng.pageErrors.length;
      await eng.drain();
      await win.evaluate(async () => { const inp = document.getElementById('mlPythonPathInput'); if (inp) inp.value = 'relative\\python'; await window.mlSavePythonPath(); });
      await win.waitForTimeout(800);
      const d = await eng.drain();
      const stillOpen = await win.evaluate(() => !!document.getElementById('mlPythonPathInput'));
      if (eng.pageErrors.length > e0 || d.rejections.length) eng.failures.push(`R2 非法 Python 路径保存抛出未捕获错误：${eng.pageErrors.slice(e0).concat(d.rejections).join(' | ').slice(0, 200)}`);
      if (!d.toasts.some(tst => tst.type === 'error' && /完整路径|python/.test(tst.msg))) eng.failures.push(`R2 非法 Python 路径没有给出中文错误提示：${JSON.stringify(d.toasts)}`);
      if (!stillOpen) eng.failures.push('R2 非法 Python 路径保存后弹窗被关掉了（应留在弹窗里让人改）');
      if (d.toasts.some(tst => /重启/.test(tst.msg))) eng.failures.push('R2 非法 Python 路径不得触发重启 ML 服务');
    }

    // R1（Z1 ㊿）：切到任一 Tab 后恰好该 Tab 高亮——此前按 onclick 文本匹配，委托迁移后恒不命中，切换后没有任何 Tab 高亮
    for (const tab of all) {
      await atTab(tab, true)();
      const active = await win.evaluate(() => Array.from(document.querySelectorAll('.pm-tab-btn.pm-tab-active')).map(b => { try { return JSON.parse(b.getAttribute('data-action-args') || '[]')[0]; } catch (e) { return null; } }));
      if (active.length !== 1 || active[0] !== tab) eng.failures.push(`R1 切到「${tab}」后高亮的 Tab 是 ${JSON.stringify(active)}`);
    }

    // 高危（只打在隔离 ML 服务上）
    await eng.runHighRisk();

    // ⑤ ML 离线态：停掉隔离服务后再普查一遍基础 Tab——服务不可用时须如实说明（不把离线说成拒答或让人查 API Key），
    // Python 路径配置等只在服务起不来时出现的入口也在这里渲染
    try { ml.child.kill(); } catch (e) { /* ignore */ }
    await new Promise(r => setTimeout(r, 2000));
    await eng.restoreBase(async () => { await win.evaluate(() => window.mlCheckHealth && window.mlCheckHealth()); await win.waitForTimeout(1500); });
    const offline = await win.evaluate(() => (document.getElementById('mlServiceLabel') || {}).textContent || '');
    if (VERBOSE) console.log('离线态服务状态栏：', offline);
    if (/在线|运行正常/.test(offline)) eng.failures.push(`ML 服务已停，状态栏仍显示「${offline}」`);
    for (const tab of basic) await crawl(`离线·${tab}`, atTab(tab, false), '#page-ml-monitor');

    // ④ 覆盖率
    eng.coverage(declared, NOT_REACHED, 'TC68-ML-CENSUS');
  } finally {
    if (app) { try { await app.close(); } catch (e) { /* ignore */ } }
    if (ml && ml.child) { try { ml.child.kill(); } catch (e) { /* ignore */ } }
    try { if (userData) fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  const failures = eng ? eng.failures : ['普查引擎未建立'];
  if (failures.length) {
    console.log(`\n[TC68-ML-CENSUS] ✗ ${failures.length} 处问题：`);
    failures.forEach((f, i) => console.log(`  ${i + 1}. ${f}`));
    process.exit(1);
  }
  console.log('[TC68-ML-CENSUS] 通过');
}

main().catch(err => { console.error(err); process.exit(1); });
