'use strict';
/**
 * V6.8 Z1 · 模型治理页按钮普查（TC68-ML-CENSUS）
 *
 * 模型治理页 ml.* 交互，此前没有按钮级普查。V6.8 S2-3（R18）起前台只留「模型门 / 服务状态 / 训练历史」三个页签，
 * 研究类页签（预测查询、调整收益矩阵、指标 Schema、分析工具、目标反算、因果关系分析、数据来源链路、RAG、实际效果对照、敏感性分析、异常诊断）
 * 与「高级分析」开关的入口已移除——本门守「删掉的页签不可达」，其渲染代码与后端暂留。
 * V6.8 S3-4（R18）起模型治理整页撤出侧栏、驾驶舱改由一张无按钮的「本厂数据引擎」只读卡呈现模型进展：本门新增在真实应用里
 * 断言「侧栏无入口 + 引擎卡渲染出来且无任何可点控件、不露内部标识」，其后仍经深链进入该页普查其余动作（页面代码暂留，后续版本再删）。
 * 本门沿用工艺组态普查的引擎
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
  'ml.versionPagePrev': '训练版本不足一页（>10 条才分页）时不渲染翻页；夹具只有随包模型的版本',
  'ml.versionPageNext': '同上：版本不足一页时不渲染',
  'ml.sentinelConfirm': '训练数据哨兵只在已完成任务里发现缺批次 / 缺来源血缘的可疑任务时弹出；夹具没有已完成任务',
  'ml.confirmExcelTrain': '需要选中一份合规的训练 Excel 才会弹出确认；普查的文件对话框对 Excel 一律取消（Excel 训练链由 v57-m2 等守护，装机实测走真实文件）',
  'ml.savePythonPath': '合法路径会保存并重启本机 ML 进程（与起停同类），普查不触发；非法路径的提示由下方 R2 专项验证',
};
// V6.8 S2-3（R18）：研究页签的 42 个动作在 2026-09-30 连同渲染代码一并删除（负责人裁定不接受留到 S3-4），
// 它们已不再被声明，故不再登记在 NOT_REACHED 里；页签不可达由下方「研究页签不可达」专项继续验证。
/** 派发型 action：同名不同参数是不同功能 */
const DISPATCHERS = new Set(['ml.switchTab', 'ml.switchPage']);
/** 高危：普查结束后单独触发（只打在隔离 ML 服务上） */
const HIGH_RISK = new Set(['ml.clearData']);
/** 换状态 / 离页类：触发后不下钻 */
const NO_DRILL = new Set(['ml.switchTab', 'ml.switchPage']);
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
  // 口径下限：V6.8 S2-3（R18）删除研究页签 42 个动作注册后实测 45 个；下限只防扫描器失效（扫到个位数），不随删减抬高
  assert(declared.size >= 40, `声明的 ml.* action 只扫到 ${declared.size} 个，扫描口径失效`);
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

    // ── S3-4（R18）新入口集合：侧栏没有模型治理；驾驶舱只有一张无按钮的「本厂数据引擎」只读卡 ──────────────
    // 真实应用里实测：不是读源码，而是看渲染出来的 DOM。
    // 复核 R1：单机档（测试实例默认档）侧栏里模型治理不可见；受控档可见；读不到档位（null）也可见
    const navState = (profile) => win.evaluate((p) => {
      window.__securityProfile = p; window.applyRoleVisibility();
      const it = document.querySelector('.nav-item[data-page="page-ml-monitor"]');
      return !!it && !it.hidden && getComputedStyle(it).display !== 'none';
    }, profile);
    const realProfile = await win.evaluate(async () => { const r = await window.api.settingsControl.getSecurityProfile(); return r && r.data && r.data.profile; });
    if (realProfile !== 'single_user') eng.failures.push('S3-4：普查实例应为单机档，实际 ' + realProfile);
    if (await navState('single_user')) eng.failures.push('S3-4：单机档侧栏仍显示模型治理');
    if (!(await navState('controlled'))) eng.failures.push('S3-4：受控档侧栏应显示模型治理');
    if (!(await navState(null))) eng.failures.push('S3-4：读不到档位时侧栏应显示模型治理（fail-closed）');
    await navState('single_user');
    await win.evaluate(() => window.switchPage('page-dashboard'));
    const engineCard = await win.waitForSelector('#dashEngineCard', { timeout: 60000 }).then(() => win.evaluate(() => {
      const card = document.getElementById('dashEngineCard');
      return { html: card.innerHTML, text: card.textContent.replace(/\s+/g, ' ').trim(), controls: card.querySelectorAll('button, a, input, select, textarea, [data-action]').length };
    })).catch(() => null);
    if (!engineCard) eng.failures.push('S3-4：驾驶舱没有渲染「本厂数据引擎」卡');
    else {
      if (engineCard.controls !== 0) eng.failures.push(`S3-4：引擎卡必须无按钮 / 链接 / 委托动作，实际有 ${engineCard.controls} 个`);
      if (/[A-Z]{2,}_[A-Z0-9_]{2,}|#\d+/.test(engineCard.text)) eng.failures.push(`S3-4：引擎卡露出了内部标识：${engineCard.text.slice(0, 160)}`);
      if (!/本厂数据引擎/.test(engineCard.text)) eng.failures.push(`S3-4：引擎卡标题缺失：${engineCard.text.slice(0, 120)}`);
    }
    if (VERBOSE) console.log('引擎卡：', engineCard && engineCard.text);

    // ── 进入模型治理（深链：侧栏已无入口，页面与后端暂留，其动作仍须各自可触发）──────────────────────────
    await win.evaluate(() => window.switchPage('page-ml-monitor'));
    await win.waitForFunction(() => typeof window.mlSwitchTab === 'function', undefined, { timeout: 60000 });
    await win.waitForTimeout(2500);
    const health = await win.evaluate(() => (document.getElementById('mlServiceLabel') || {}).textContent || '');
    if (VERBOSE) console.log('ML 服务状态栏：', health);

    const atTab = (tab) => async () => {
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

    // ③ 按 Tab 普查：前台只有三个页签（R18）；页签集合本身也是被守的对象——多出来的研究页签就是回归
    const basic = await tabsOf();
    if (JSON.stringify(basic) !== JSON.stringify(['governance', 'status', 'history'])) eng.failures.push(`R18 模型治理页签应恰为 governance/status/history，实际 ${JSON.stringify(basic)}`);
    if (await win.evaluate(() => !!document.querySelector('[data-action="ml.toggleAdvanced"]'))) eng.failures.push('R18 「高级分析」开关不应再出现');
    for (const tab of basic) await crawl(`基础·${tab}`, atTab(tab), '#page-ml-monitor');
    if (VERBOSE) console.log('Tab：', basic.join(','));

    // 模型门补扫：技术验证之后才出现「批准」，批准之后才出现「激活」——各补一轮
    await crawl('基础·governance·二轮', atTab('governance'), '#page-ml-monitor');
    await crawl('基础·governance·三轮', atTab('governance'), '#page-ml-monitor');

    // Python 路径配置弹窗：链接只在脚本模式 / 启动失败时出现（见 NOT_REACHED），弹窗内的检测 / 浏览 / 保存直接普查
    await crawl('Python 路径配置', async () => { await win.evaluate(() => window.mlShowPythonPathConfig && window.mlShowPythonPathConfig()); await win.waitForTimeout(800); }, null);

    // R18 专项：研究页签不可达——任何入口（含控制台直调、旧页面状态恢复）都只会落回模型门，不渲染研究面板
    {
      const researchTabs = ['predict', 'gainmatrix', 'schema', 'analysis', 'reverse', 'dag', 'lineage', 'rag', 'performance', 'whatif', 'diagnosis'];
      const researchPanels = ['gmTaskSelect', 'mlRevTargetField', 'ragStatusPanel', 'perfReportPanel', 'diagSymptomPanel', 'mlDiscTarget', 'wiTaskSelect', 'mlSchemaPickerArea', 'mlLineageContent', 'dagStatusCard'];
      for (const tab of researchTabs) {
        await win.evaluate(async (tb) => { await window.mlSwitchTab(tb); }, tab);
        await win.waitForTimeout(500);
        const st = await win.evaluate((ids) => ({
          active: Array.from(document.querySelectorAll('.pm-tab-btn.pm-tab-active')).map(b => { try { return JSON.parse(b.getAttribute('data-action-args') || '[]')[0]; } catch (e) { return null; } }),
          panels: ids.filter(id => !!document.getElementById(id)),
        }), researchPanels);
        if (st.active.length !== 1 || st.active[0] !== 'governance') eng.failures.push(`R18 mlSwitchTab('${tab}') 应回到模型门，实际高亮 ${JSON.stringify(st.active)}`);
        if (st.panels.length) eng.failures.push(`R18 mlSwitchTab('${tab}') 不应渲染研究面板：${st.panels.join(',')}`);
      }
      // 旧页面状态里存着研究页签：恢复后也只能回到模型门
      await win.evaluate(async () => { await window['applyPageState_page-ml-monitor']({ tab: 'reverse', advanced: true }); });
      await win.waitForTimeout(1200);
      const restored = await win.evaluate(() => Array.from(document.querySelectorAll('.pm-tab-btn.pm-tab-active')).map(b => { try { return JSON.parse(b.getAttribute('data-action-args') || '[]')[0]; } catch (e) { return null; } }));
      if (restored.length !== 1 || restored[0] !== 'governance') eng.failures.push(`R18 旧页面状态恢复出研究页签：高亮 ${JSON.stringify(restored)}`);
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
    for (const tab of basic) {
      await atTab(tab)();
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
    for (const tab of basic) await crawl(`离线·${tab}`, atTab(tab), '#page-ml-monitor');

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
