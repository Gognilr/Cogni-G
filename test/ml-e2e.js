'use strict';
/**
 * 工智策 ML 全链路真机验证 harness（train → predict）
 * 运行: npx electron test/ml-e2e.js
 *
 * 目的：在装有 ML 依赖、ml_server 在线的真机上，端到端验证方案① 后的
 *       训练/预测链路（原始数据特征对齐、setSchema 动态 schema、预测响应输入）。
 *
 * 数据：物理合理的合成【油系针状焦】工艺数据（公开领域常识关系 + 噪声），
 *       特征=原料油浆理化性质，标签=针状焦产品质量；非真实工厂数据，不涉密。
 *       列名对齐系统内置 EXCEL_FEATURE_COLS / EXCEL_LABEL_COLS（针状焦域）。
 *
 * ⚠ 开始时清空数据池以保证模型纯净；结束时【不清理】，保留训练好的针状焦模型。
 *   后续可在 ML 监控页直接对针状焦工况做预测，或用真实归档数据重训覆盖。
 */
const { app } = require('electron');
const path = require('path');

const C = { reset:'\x1b[0m', bold:'\x1b[1m', green:'\x1b[32m', red:'\x1b[31m', yellow:'\x1b[33m', cyan:'\x1b[36m', gray:'\x1b[90m' };
const PASS = `${C.green}✓${C.reset}`, FAIL = `${C.red}✗${C.reset}`;
let pass = 0, fail = 0;
function ok(m){ pass++; console.log(`  ${PASS} ${C.gray}${m}${C.reset}`); }
function ko(m,e){ fail++; console.log(`  ${FAIL} ${C.red}${m}${C.reset}`); if(e) console.log(`     ${C.yellow}↳ ${String(e).slice(0,200)}${C.reset}`); }
function info(m){ console.log(`  ${C.cyan}ℹ ${m}${C.reset}`); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 等待 ml_server 训练空闲（避免与遗留训练相互干扰）
async function waitIdle(mlBridge, maxMs) {
  const deadline = Date.now() + maxMs;
  let st = null;
  while (Date.now() < deadline) {
    st = await mlBridge.waitForTrainStatusReady();
    if (st.status !== 'training') return st;
    await sleep(2000);
  }
  return st;
}

// ── 合成油系针状焦工艺数据（物理合理关系 + 噪声）──────────────────────────────
// 特征 = 原料油浆（FCC 油浆/精制重油）理化性质；标签 = 针状焦产品质量。
// 列名取自系统内置 EXCEL_FEATURE_COLS / EXCEL_LABEL_COLS（针状焦域）。
const FEATURE_COLS = ['density_20', 'sulfur_content', 'nitrogen_content', 'carbon_residue', 'metal_ni', 'metal_v'];
const LABEL_COLS = ['true_density', 'CTE_value', 'sulfur_content_product', 'ash_content'];

function genSample(rng) {
  // 原料油浆性质（典型油系针状焦原料范围）
  const density20 = 0.96 + rng() * 0.12;   // 0.96–1.08 g/cm³（20℃密度，越高芳香性越强）
  const sulfur = 0.2 + rng() * 1.3;         // 0.2–1.5 wt% 硫含量
  const nitrogen = 0.05 + rng() * 0.55;     // 0.05–0.60 wt% 氮含量
  const ccr = 3 + rng() * 9;                // 3–12 wt% 残炭
  const ni = 1 + rng() * 29;                // 1–30 ppm 镍
  const v = 1 + rng() * 49;                 // 1–50 ppm 钒
  const aromBonus = (density20 - 0.96) * 0.6; // 高密度≈高芳香性，利于真密度

  // 真密度(g/cm³)：硫/氮/金属越低、芳香性越高越好（优质针状焦 ~2.13）
  let trueDensity = 2.15 + aromBonus
    - sulfur * 0.030
    - nitrogen * 0.045
    - (ccr - 3) * 0.0020
    - v * 0.00040
    + (rng() - 0.5) * 0.010;
  trueDensity = Math.max(2.04, Math.min(2.16, trueDensity));

  // 热膨胀系数 CTE(×10⁻⁶/℃)：硫/氮致膨胀（puffing），越低越好（优质 ~1.0–2.5）
  let cte = 0.9 + sulfur * 1.3 + nitrogen * 2.2 + ni * 0.015 + (rng() - 0.5) * 0.4;
  cte = Math.max(0.8, cte);

  // 产品硫(wt%)：主要承袭原料硫（焙烧脱除有限）
  let sulfurProd = sulfur * 0.62 + (rng() - 0.5) * 0.04;
  sulfurProd = Math.max(0.02, sulfurProd);

  // 灰分(wt%)：随原料金属与残炭升高
  let ash = (ni + v) * 0.0042 + ccr * 0.004 + (rng() - 0.5) * 0.02;
  ash = Math.max(0.01, ash);

  return {
    density_20: Math.round(density20 * 1000) / 1000,
    sulfur_content: Math.round(sulfur * 1000) / 1000,
    nitrogen_content: Math.round(nitrogen * 1000) / 1000,
    carbon_residue: Math.round(ccr * 100) / 100,
    metal_ni: Math.round(ni * 10) / 10,
    metal_v: Math.round(v * 10) / 10,
    true_density: Math.round(trueDensity * 1000) / 1000,
    CTE_value: Math.round(cte * 100) / 100,
    sulfur_content_product: Math.round(sulfurProd * 1000) / 1000,
    ash_content: Math.round(ash * 1000) / 1000,
    _sample_weight: 1.0,
  };
}

// 简单可复现 PRNG（mulberry32）
function mulberry32(seed){ return function(){ seed|=0; seed=seed+0x6D2B79F5|0; let t=Math.imul(seed^seed>>>15,1|seed); t=t+Math.imul(t^t>>>7,61|t)^t; return((t^t>>>14)>>>0)/4294967296; }; }

// 构造 predict 用的上下文（layer3 提供 field_code → actual_value）
function buildContext(features) {
  return {
    layer3_process_dynamic: [{
      stages: [{
        units: [{
          metrics: Object.entries(features).map(([fc, v]) => ({ field_code: fc, actual_value: v, is_external_send: true })),
        }],
      }],
    }],
    data_quality: { flags: [] },
  };
}

app.whenReady().then(async () => {
  console.log(`${C.bold}${C.cyan}\n══ 工智策 ML 全链路真机验证（train → predict）══${C.reset}\n`);
  const R = path.join(__dirname, '..');
  const os = require('os');
  const fs = require('fs');

  // mlBridgeService.predict 成功后会调 processRepository.saveMLPrediction → 需要 DB
  // 用临时目录初始化隔离的测试 DB，不污染真实数据
  const testDir = process.env.COGNIPLANT_TEST_USER_DATA_DIR || path.join(os.tmpdir(), 'gzt_mle2e_' + Date.now());
  fs.mkdirSync(testDir, { recursive: true });
  try { app.setPath('userData', testDir); } catch (_) {}
  try {
    const { initDatabase } = require(path.join(R, 'dist/main/database'));
    initDatabase();
    info('测试 DB 已初始化（隔离临时目录）');
  } catch (e) { info('DB 初始化失败（非致命）: ' + e.message); }

  let mlBridge, taskRepo, testTaskId = 0;
  try { ({ mlBridgeService: mlBridge } = require(path.join(R, 'dist/services/ml-bridge-service'))); }
  catch (e) { console.error('加载 mlBridgeService 失败:', e); process.exit(2); }
  // mlBridgeService.predict 成功后调 saveMLPrediction(task_id, ...) → 需要 task_id 真实存在
  try {
    ({ taskRepository: taskRepo } = require(path.join(R, 'dist/repositories/task-repository')));
    const t = taskRepo.createTask({ task_name:'针状焦e2e测试', task_type:'current_optimization', task_source:'manual', confidentiality_level:'normal', creator_name:'e2e', target_summary:'真机验证' });
    testTaskId = t.id;
    // P1-01 后 predict fail-closed 要求任务先落定真实工艺，避免静默回退默认模型。
    const { getDatabase } = require(path.join(R, 'dist/main/database'));
    getDatabase().prepare('UPDATE analysis_tasks SET process_code = ? WHERE id = ?').run('needle_coke', testTaskId);
    info(`已创建测试任务 id=${testTaskId}，工艺=needle_coke，用于 saveMLPrediction 外键`);
  } catch (e) { info('taskRepo 初始化失败（非致命）: ' + e.message); }

  // 0. 健康检查
  const healthy = await mlBridge.isHealthy().catch(() => false);
  if (!healthy) { console.log(`${C.yellow}ml_server 离线，无法进行真机验证。请先启动 ML 服务（python ml/server.py）。${C.reset}`); process.exit(3); }
  ok('ml_server 在线');

  try {
    // 1. 先等遗留训练结束，再清空 → 干净起点（clear_data 在训练中会被拒绝）
    const pre = await waitIdle(mlBridge, 240000);
    if (pre.status === 'training') throw new Error('ml_server 仍有训练在进行（240s 未空闲），请稍后重试');
    let clr = await mlBridge.clearMLData();
    if (!clr.ok) { await waitIdle(mlBridge, 60000); clr = await mlBridge.clearMLData(); }
    if (!clr.ok) throw new Error('clearMLData 失败: ' + clr.error);
    ok('清空数据池（干净起点）');

    // 2. 设定动态 schema
    const schemaRes = await mlBridge.setSchema(FEATURE_COLS, LABEL_COLS);
    if (!schemaRes.ok) throw new Error('setSchema 失败: ' + schemaRes.error);
    ok(`setSchema：${FEATURE_COLS.length} 特征 / ${LABEL_COLS.length} 标签`);

    // 3. 生成并推送训练样本
    const rng = mulberry32(20260530);
    const N = 60;
    const samples = Array.from({ length: N }, () => genSample(rng));
    const trainRes = await mlBridge.trainFromSamples(samples);
    if (!trainRes.ok) throw new Error('trainFromSamples 失败: ' + trainRes.error);
    ok(`推送 ${N} 条合成针状焦样本（pool total=${trainRes.total}）`);

    // 4. 轮询训练状态（最多 240s；4 目标 × K-Fold CV × 分位数/conformal 较慢）
    let st = null, done = false, lastProg = -1;
    for (let i = 0; i < 120; i++) {
      await sleep(2000);
      st = await mlBridge.getTrainStatus();
      if (st.progress !== lastProg) { lastProg = st.progress; info(`训练进度 ${st.progress}% — ${st.message || ''}`); }
      if (st.status === 'done' || st.status === 'completed') { done = true; break; }
      if (st.status === 'failed') throw new Error('训练失败: ' + st.message);
    }
    if (!done) throw new Error('训练超时（240s 未完成），最后状态: ' + (st && st.status));
    ok(`训练完成：status=${st.status}，targets=[${(st.targets||[]).join(', ')}]，feature_count=${st.feature_count}`);
    if (st.metrics) {
      for (const [tgt, m] of Object.entries(st.metrics)) {
        const r2 = (m && (m.r2 ?? m.cv_r2)) != null ? (m.r2 ?? m.cv_r2) : '?';
        info(`目标 ${tgt}：CV-R² ≈ ${typeof r2 === 'number' ? r2.toFixed(3) : r2}`);
      }
    }

    // 5. 预测：优质原料（高密度/低硫氮/低金属）→ 应得高真密度、低 CTE
    const ctxGood = buildContext({ density_20: 1.06, sulfur_content: 0.30, nitrogen_content: 0.10, carbon_residue: 4.0, metal_ni: 3, metal_v: 5 });
    const predGood = await mlBridge.predict({ task_id: testTaskId, context_json: ctxGood });
    const pg = JSON.parse(predGood.prediction_json || '{}');
    const predsG = pg.predictions || [];
    if (predsG.length === 0) throw new Error('预测未返回 predictions');
    ok(`预测返回 ${predsG.length} 个目标，source=${pg.source}`);
    info(`source 应为 xgboost（已训练模型）：实际=${pg.source}`);
    for (const p of predsG) info(`  预测 ${p.field_code} = ${p.predicted_value}${(p.q10!=null&&p.q90!=null)?`  [q10=${p.q10}, q90=${p.q90}]`:''}`);

    // 6. 不确定性/可信度字段齐全
    if (pg.ood_status === undefined) ko('prediction_json 缺 ood_status'); else ok(`含 ood_status=${pg.ood_status}`);
    if (pg.confidence_score == null) ko('缺 confidence_score'); else ok(`含 confidence_score=${pg.confidence_score}`);
    if (pg.trust_score == null) ko('缺 trust_score'); else ok(`含 trust_score=${pg.trust_score}`);
    if (predsG[0] && predsG[0].prediction_target_type) ok(`预测目标类型标注=${predsG[0].prediction_target_type}`);

    // 7. 预测随输入变化（劣质原料：高硫高氮高金属）→ 真密度更低、CTE 更高
    const ctxBad = buildContext({ density_20: 0.97, sulfur_content: 1.40, nitrogen_content: 0.55, carbon_residue: 11.0, metal_ni: 28, metal_v: 46 });
    let pb = null;
    try {
      const predBad = await mlBridge.predict({ task_id: testTaskId, context_json: ctxBad });
      pb = JSON.parse(predBad.prediction_json || '{}');
    } catch (error) {
      const reasonCodes = Array.isArray(error && error.reasonCodes) ? error.reasonCodes : [];
      if (error && error.code === 'ML_UQ_ABSTAIN' && reasonCodes.includes('OUT_OF_DOMAIN')) {
        ok('劣质原料超出训练应用域时触发 H5 安全拒答（ML_UQ_ABSTAIN / OUT_OF_DOMAIN）');
        info('安全拒答未返回可用预测，跳过优劣原料单调性比较');
      } else {
        throw error;
      }
    }
    if (pb) {
      const get = (preds, fc) => (preds.find(p => p.field_code === fc) || {}).predicted_value;
      const tdG = get(predsG, 'true_density'), tdB = get(pb.predictions || [], 'true_density');
      const cteG = get(predsG, 'CTE_value'), cteB = get(pb.predictions || [], 'CTE_value');
      info(`真密度预测：优质原料=${tdG}  vs  劣质原料=${tdB}`);
      info(`CTE 预测：  优质原料=${cteG}  vs  劣质原料=${cteB}`);
      if (typeof tdG === 'number' && typeof tdB === 'number' && tdG > tdB) {
        ok('真密度随原料品质变化方向正确（优质原料真密度 > 劣质原料）');
      } else {
        ko('真密度未按预期随原料变化', `优质=${tdG}, 劣质=${tdB}`);
      }
      if (typeof cteG === 'number' && typeof cteB === 'number' && cteG < cteB) {
        ok('CTE 随原料品质变化方向正确（优质原料 CTE < 劣质原料）');
      } else {
        ko('CTE 未按预期随原料变化', `优质=${cteG}, 劣质=${cteB}`);
      }
    }

    // 8. OOD 检测：明显超出训练范围的极端原料必须触发 H5 安全拒答。
    // bridge 会把 Python 的 ABSTAIN 转成 ML_UQ_ABSTAIN，避免空预测被落库或
    // 被下游误判为“模型通过”；这里只接受带 OUT_OF_DOMAIN 原因的该异常。
    const ctxOOD = buildContext({ density_20: 1.5, sulfur_content: 8.0, nitrogen_content: 4.0, carbon_residue: 40, metal_ni: 300, metal_v: 500 });
    try {
      await mlBridge.predict({ task_id: testTaskId, context_json: ctxOOD });
      ko('极端 OOD 输入未触发 H5 安全拒答');
    } catch (error) {
      const reasonCodes = Array.isArray(error && error.reasonCodes) ? error.reasonCodes : [];
      if (error && error.code === 'ML_UQ_ABSTAIN' && reasonCodes.includes('OUT_OF_DOMAIN')) {
        ok('极端原料触发 H5 安全拒答（ML_UQ_ABSTAIN / OUT_OF_DOMAIN）');
      } else {
        throw error;
      }
    }

  } catch (e) {
    ko('链路异常中断', e && e.message);
  } finally {
    // 9. 常规人工真机验证保留模型；Q1 隔离运行器显式要求时清理临时 DB。
    try {
      const st = await mlBridge.getTrainStatus();
      info(`${process.env.COGNIPLANT_TEST_CLEANUP === '1' ? '隔离模型' : '保留模型'}：ml_server 现存 ${st.sample_count} 条样本，targets=[${(st.targets||[]).join(', ')}]，model_loaded=${st.model_loaded}`);
    } catch (_) {}
    if (process.env.COGNIPLANT_TEST_CLEANUP === '1') {
      try { require(path.join(R, 'dist/main/database')).closeDatabase(); } catch (_) {}
      info('隔离测试 DB 已关闭；用户目录与 ML 模型目录由外层运行器在 Electron 退出后清理');
    } else {
      info('结束未清理，针状焦模型已保留，可在 ML 监控页直接预测');
    }
  }

  console.log(`\n${C.bold}结果：${C.green}通过 ${pass}${C.reset}${C.bold} / ${C.red}失败 ${fail}${C.reset}\n`);
  process.exit(fail > 0 ? 1 : 0);
}).catch(err => { console.error('harness 启动失败:', err); process.exit(2); });
