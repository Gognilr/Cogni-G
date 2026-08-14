'use strict';
/**
 * 工智策  油系针状焦 三塔两炉工艺 基础数据填充种子（写入【真实应用 DB】）
 *
 * 工艺配置：两炉三塔延迟焦化（已更正）
 *   两炉：一号加热炉 H-101  /  二号加热炉 H-102
 *   三塔（焦炭塔）：DC-101 / DC-102 / DC-103（三塔交替充焦/切焦）
 *   H-101 交替给 DC-101/DC-102 供料；H-102 交替给 DC-102/DC-103 供料
 *   三塔共用 C-101 焦化分馏塔（非三塔之列）
 *
 * 功能：
 *   1. 重建完整工艺建模层级（4 区域 → 5 阶段 → 12 个设备单元）
 *   2. 构建工艺图谱（cp_graph_nodes 15 节点 + cp_graph_edges 19 条边，P&ID 拓扑）
 *   3. 填充 320 条任务（含原料性质/操作参数/中间检测/产品质量 + 数据质量标记 + 工况事件）
 *   4. 结构化驳回 230 条 → 解锁 DAG 因果推断（门控 ≥200）
 *   5. 全部归档 + 推 ML 训练池 → K-Means 工况分群解锁（门控 ≥300）
 *
 * 运行: npx electron test/seed-needle-coke.js
 * ⚠ 运行前请关闭正在运行的工智策 App，避免 SQLite 写锁冲突。
 */
const { app } = require('electron');
const path = require('path');
const os = require('os');
// 关键：使用 App 真实 userData（与正常启动 App 保持一致）
app.setPath('userData', path.join(os.homedir(), 'AppData', 'Roaming', 'chemical-process-decision-client'));

const C = {
  reset:'\x1b[0m', bold:'\x1b[1m',
  green:'\x1b[32m', red:'\x1b[31m', yellow:'\x1b[33m', cyan:'\x1b[36m', gray:'\x1b[90m',
};
const PASS=`${C.green}✓${C.reset}`, FAIL=`${C.red}✗${C.reset}`;
function ok(m)   { console.log(`  ${PASS} ${C.gray}${m}${C.reset}`); }
function ko(m,e) { console.log(`  ${FAIL} ${C.red}${m}${C.reset}`); if(e) console.log(`     ${C.yellow}↳ ${String(e).slice(0,200)}${C.reset}`); }
function info(m) { console.log(`  ${C.cyan}ℹ ${m}${C.reset}`); }
function head(m) { console.log(`${C.bold}── ${m} ──${C.reset}`); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── 可复现 PRNG ───────────────────────────────────────────────────────────────
function mulberry32(s) {
  return function() {
    s|=0; s=s+0x6D2B79F5|0;
    let t=Math.imul(s^s>>>15,1|s); t=t+Math.imul(t^t>>>7,61|t)^t;
    return((t^t>>>14)>>>0)/4294967296;
  };
}

// ── 配置 ─────────────────────────────────────────────────────────────────────
const SEED_CREATOR = '针状焦种子';
const TARGET_TASKS  = 320;
const REJECT_COUNT  = 230;  // 结构化驳回条数（解锁 DAG ≥200）

// 6 个原料性质（ML 特征）
const FEATURE_COLS = ['density_20','sulfur_content','nitrogen_content','carbon_residue','metal_ni','metal_v'];
// 4 个产品质量指标（ML 标签）
const LABEL_COLS = ['true_density','CTE_value','sulfur_content_product','ash_content'];
// 操作参数（随工况变化，增强 DAG 因果关系）
const OP_METRICS = ['h101_outlet_temp','h102_outlet_temp','dc101_top_pressure','dc102_top_pressure','dc103_top_pressure','recycle_ratio','c101_top_temp','calcination_temp'];

// ── 合成针状焦数据（物理合理关系 + 噪声）────────────────────────────────────
function genRecord(rng) {
  const r = (v, d=3) => Math.round(v * 10**d) / 10**d;
  // 原料性质（FCC 油浆 / 精制重油）
  const density20 = 0.96 + rng()*0.12;   // 0.96–1.08 g/cm³
  const sulfur    = 0.2  + rng()*1.3;    // 0.2–1.5 wt%
  const nitrogen  = 0.05 + rng()*0.55;   // 0.05–0.60 wt%
  const ccr       = 3    + rng()*9;      // 3–12 wt% 残炭
  const ni        = 1    + rng()*29;     // 1–30 ppm 镍
  const v         = 1    + rng()*49;     // 1–50 ppm 钒
  // 操作参数（炉温/塔压/循环比/煅烧温度）
  const h101T  = 490 + rng()*20;         // 490–510 ℃ 一号炉出口温度
  const h102T  = 490 + rng()*20;         // 490–510 ℃ 二号炉出口温度
  const dc101P = 0.08 + rng()*0.08;      // 0.08–0.16 MPa 一号塔顶压力
  const dc102P = 0.08 + rng()*0.08;
  const rcr    = 0.2  + rng()*0.5;       // 0.2–0.7 循环比
  const c101T  = 110  + rng()*30;        // 110–140 ℃ 分馏塔顶温度
  const calcT  = 1250 + rng()*100;       // 1250–1350 ℃ 煅烧温度（越高越石墨化）
  // 产品质量（基于原料+操作参数的物理关系）
  const aromBonus  = (density20-0.96)*0.6;
  const tempBonus  = ((h101T+h102T)/2 - 490) * 0.004;
  const calcBonus  = (calcT-1250)*0.00025;
  let trueDensity = 2.13 + aromBonus + tempBonus + calcBonus
    - sulfur*0.025 - nitrogen*0.040 - (ccr-3)*0.0015 - v*0.00030
    + (rng()-0.5)*0.008;
  trueDensity = Math.max(2.04, Math.min(2.16, trueDensity));
  let cte = 1.0 + sulfur*1.3 + nitrogen*2.2 + ni*0.012
    - (calcT-1250)*0.001 + (rng()-0.5)*0.35;
  cte = Math.max(0.8, cte);
  const sulfurProd = Math.max(0.02, sulfur*0.62 + (rng()-0.5)*0.04);
  const ash = Math.max(0.01, (ni+v)*0.0042 + ccr*0.004 + (rng()-0.5)*0.02);
  // 中间检测结果
  const catFines  = Math.max(0.01, 0.5 - (density20-0.96)*2 + rng()*0.3);  // 催化剂细粉
  const vm        = Math.max(5, 12 - h101T*0.01 + rng()*2);                // 挥发分(%)
  const cokeYield = Math.max(20, 30 + ccr*1.8 - rcr*5 + (rng()-0.5)*3);    // 焦炭产率(%)
  return {
    feats: { density_20:r(density20,3), sulfur_content:r(sulfur,3), nitrogen_content:r(nitrogen,3),
             carbon_residue:r(ccr,2), metal_ni:r(ni,1), metal_v:r(v,1) },
    ops:   { h101_outlet_temp:r(h101T,1), h102_outlet_temp:r(h102T,1),
             dc101_top_pressure:r(dc101P,3), dc102_top_pressure:r(dc102P,3),
             dc103_top_pressure:r(0.08 + rng()*0.08, 3),
             recycle_ratio:r(rcr,3), c101_top_temp:r(c101T,1), calcination_temp:r(calcT,0) },
    labels: { true_density:r(trueDensity,3), CTE_value:r(cte,2),
              sulfur_content_product:r(sulfurProd,3), ash_content:r(ash,3) },
    intermediates: { catalyst_fines_content:r(catFines,3), volatile_matter:r(vm,1), coke_yield:r(cokeYield,1) },
    // 少数批次有数据质量问题
    hasQualityFlag: rng() < 0.15,
    // 少数批次有工况事件
    hasEvent: rng() < 0.20,
    eventType: ['泵降量','炉管结焦','仪表故障','原料切换','计划停工'][Math.floor(rng()*5)],
    eventSev:  ['low','medium','high'][Math.floor(rng()*3)],
    eventTime: Math.floor(rng()*360),
    eventDur:  Math.floor(rng()*60)+5,
  };
}

// ── 数据驱动建议（基于针状焦工艺常识，产出结构化 rejection_tags）──────────
function buildRecs(rec, idx) {
  const f=rec.feats, o=rec.ops; const out=[];
  const mk=(sfx,type,dir,tc,tn,goal,reason,conf,tag)=>({
    rec:{ task_id:0, recommendation_code:`R_${idx}_${sfx}`,
      recommendation_type:type, goal_type:'quality_target', goal_text:goal,
      action_target_type:'metric', action_target_code:tc, action_target_name:tn,
      action_direction:dir, suggested_range_min:null, suggested_range_max:null, unit:null,
      priority_level:'high', risk_level:'medium', constraint_notes:null, risk_notes:null,
      evidence_rules_json:null, evidence_experiences_json:null, evidence_cases_json:null,
      model_reasoning_summary:reason, confidence_level:conf,
      expert_decision_status:'pending', final_execution_value:null, expert_feedback_note:null },
    tag });
  if(f.sulfur_content > 0.7) out.push(mk('S','raw_material_adjustment','decrease','sulfur_content','原料硫含量',
    '降低原料硫含量以抑制石墨化膨胀、降低 CTE',`原料硫 ${f.sulfur_content}% 偏高，是 CTE 与产品硫超标主因`,'high','material.quality'));
  if(f.nitrogen_content > 0.35) out.push(mk('N','raw_material_adjustment','decrease','nitrogen_content','原料氮含量',
    '选用低氮原料，减少氮致膨胀、改善针状焦取向度',`原料氮 ${f.nitrogen_content}% 偏高，显著抬升 CTE`,'high','material.supplier'));
  if(f.metal_ni+f.metal_v > 35) out.push(mk('M','raw_material_adjustment','replace','metal_v','原料钒/镍',
    '切换低金属原料批次，降低焦炭灰分',`Ni+V=${(f.metal_ni+f.metal_v).toFixed(1)}ppm，灰分超标`,'medium','material.substitution'));
  if(o.h101_outlet_temp < 495) out.push(mk('T','process_adjustment','increase','h101_outlet_temp','一号炉出口温度',
    '适当提高一号加热炉出口温度，强化中间相生成',`炉温 ${o.h101_outlet_temp}℃ 偏低，中间相发育不充分`,'medium','equipment.precision'));
  if(o.calcination_temp < 1300) out.push(mk('K','process_adjustment','increase','calcination_temp','煅烧温度',
    '提高回转窑煅烧温度，改善真密度与石墨化程度',`煅烧温 ${o.calcination_temp}℃ 偏低，真密度仅 ${rec.labels.true_density}`,'high','other.experience'));
  if(out.length===0) out.push(mk('O','process_adjustment','hold','recycle_ratio','循环比',
    '当前操作参数合理，维持现有循环比运行','各项指标均在优质区间，无需调整','high','other.experience'));
  return out;
}

// ── 主程序 ───────────────────────────────────────────────────────────────────
app.whenReady().then(async () => {
  console.log(`${C.bold}${C.cyan}\n╔════════════════════════════════════════════════╗`);
  console.log(`║  油系针状焦 三塔两炉 基础数据填充（写入真实 DB）║`);
  console.log(`╚════════════════════════════════════════════════╝${C.reset}\n`);

  const R = path.join(__dirname, '..');
  let db, taskRepo, processRepo, recRepo, graphRepo, mlBridge;
  try {
    const dbMod = require(path.join(R,'dist/main/database')); dbMod.initDatabase(); db = dbMod.getDatabase();
    ({ taskRepository:taskRepo }       = require(path.join(R,'dist/repositories/task-repository')));
    ({ processRepository:processRepo } = require(path.join(R,'dist/repositories/process-repository')));
    ({ recommendationRepository:recRepo } = require(path.join(R,'dist/repositories/recommendation-repository')));
    ({ graphRepository:graphRepo }     = require(path.join(R,'dist/repositories/graph-repository')));
    ({ mlBridgeService:mlBridge }      = require(path.join(R,'dist/services/ml-bridge-service')));
    info(`真实 DB: ${app.getPath('userData')}`);
  } catch(e) { console.error('初始化失败:',e); process.exit(2); }

  // ═══════════════════════════════════════════════════════
  // 阶段0：清理旧种子数据
  // ═══════════════════════════════════════════════════════
  head('阶段0：清理旧种子数据');
  const oldIds = db.prepare('SELECT id FROM analysis_tasks WHERE creator_name=?').all(SEED_CREATOR).map(r=>r.id);
  if(oldIds.length > 0) {
    info(`发现 ${oldIds.length} 条旧种子任务，正在清理…`);
    const ph = oldIds.map(()=>'?').join(',');
    db.transaction(()=>{
      db.prepare(`DELETE FROM analysis_tasks_archive WHERE original_task_id IN (${ph})`).run(...oldIds);
      for(const tbl of ['recommendations','execution_feedbacks','ml_prediction_results',
        'task_data_quality_flags','task_process_events','task_product_result_values',
        'task_stage_result_values','task_process_metric_values','task_process_units',
        'task_process_stages','task_device_areas','task_raw_material_metric_values',
        'task_raw_materials']) {
        try { db.prepare(`DELETE FROM ${tbl} WHERE task_id IN (${ph})`).run(...oldIds); } catch(_){}
      }
      db.prepare(`DELETE FROM analysis_tasks WHERE id IN (${ph})`).run(...oldIds);
    })();
    ok(`已清理 ${oldIds.length} 条旧数据`);
  } else {
    info('无旧种子数据，跳过清理');
  }

  // ═══════════════════════════════════════════════════════
  // 阶段1：构建工艺图谱（三塔两炉 P&ID 拓扑）
  // ═══════════════════════════════════════════════════════
  head('阶段1：构建工艺图谱（三塔两炉 P&ID 拓扑）');

  // 清除旧图谱
  const oldNodes = graphRepo.listAllNodes();
  if(oldNodes.length > 0) {
    info(`清除旧图谱 ${oldNodes.length} 节点…`);
    const oldEdges = graphRepo.listAllEdges();
    for(const e of oldEdges) try{ db.prepare('UPDATE cp_graph_edges SET is_active=0 WHERE edge_id=?').run(e.edge_id); }catch(_){}
    for(const n of oldNodes) try{ graphRepo.softDeleteNode(n.node_id); }catch(_){}
  }

  // 创建节点：三塔两炉 + 辅助设备 + 传感器
  // 布局：从左到右 x=0~1400，自上而下 y=0~600
  const nodeDefs = [
    // 原料预处理区
    { code:'T-101', name:'澄清沉降罐',     type:'tank',          area:'PREP', x:  80, y:300, linkedField:null,         unit:'m³',    constraints:null },
    { code:'T-102', name:'原料调合罐',     type:'tank',          area:'PREP', x: 220, y:300, linkedField:'density_20', unit:'m³',    constraints:null },
    // 延迟焦化区 - 两炉
    { code:'H-101', name:'一号加热炉',     type:'heat-exchanger',area:'COKE', x: 400, y:180, linkedField:'h101_outlet_temp', unit:'℃', constraints:JSON.stringify({safe_range_min:490,safe_range_max:510}) },
    { code:'H-102', name:'二号加热炉',     type:'heat-exchanger',area:'COKE', x: 400, y:420, linkedField:'h102_outlet_temp', unit:'℃', constraints:JSON.stringify({safe_range_min:490,safe_range_max:510}) },
    // 延迟焦化区 - 三塔（三个焦炭塔，两炉三塔核心配置）
    { code:'DC-101',name:'一号焦炭塔',     type:'reactor',       area:'COKE', x: 580, y:120, linkedField:'dc101_top_pressure', unit:'MPa', constraints:JSON.stringify({safe_range_min:0.08,safe_range_max:0.18}) },
    { code:'DC-102',name:'二号焦炭塔',     type:'reactor',       area:'COKE', x: 580, y:300, linkedField:'dc102_top_pressure', unit:'MPa', constraints:JSON.stringify({safe_range_min:0.08,safe_range_max:0.18}) },
    { code:'DC-103',name:'三号焦炭塔',     type:'reactor',       area:'COKE', x: 580, y:480, linkedField:'dc103_top_pressure', unit:'MPa', constraints:JSON.stringify({safe_range_min:0.08,safe_range_max:0.18}) },
    // 分馏系统 - 分馏塔（共用，非三塔之列）
    { code:'C-101', name:'焦化分馏塔',     type:'unit',          area:'FRAC', x: 800, y:300, linkedField:'c101_top_temp',   unit:'℃', constraints:null },
    { code:'T-103', name:'循环油缓冲罐',   type:'tank',          area:'FRAC', x: 950, y:300, linkedField:'recycle_ratio',   unit:null, constraints:null },
    // 轻烃回收
    { code:'V-101', name:'气体压缩稳定单元', type:'unit',         area:'FRAC', x: 950, y:150, linkedField:null,             unit:null, constraints:null },
    // 煅烧处理区
    { code:'K-201', name:'回转窑',         type:'reactor',       area:'CALC', x:1160, y:300, linkedField:'calcination_temp', unit:'℃', constraints:JSON.stringify({safe_range_min:1200,safe_range_max:1350}) },
    { code:'T-201', name:'针状焦冷却输送仓', type:'tank',         area:'CALC', x:1350, y:300, linkedField:'true_density',  unit:null, constraints:null },
    // 传感器节点（信号流）
    { code:'TI-101', name:'一号炉出口温度变送器', type:'sensor',  area:'COKE', x: 490, y: 20, linkedField:'h101_outlet_temp',     unit:'℃',  constraints:null },
    { code:'TI-102', name:'二号炉出口温度变送器', type:'sensor',  area:'COKE', x: 490, y:580, linkedField:'h102_outlet_temp',     unit:'℃',  constraints:null },
    { code:'PI-101', name:'一号塔顶压力变送器',   type:'sensor',  area:'COKE', x: 690, y: 20, linkedField:'dc101_top_pressure',   unit:'MPa', constraints:null },
    { code:'PI-103', name:'三号塔顶压力变送器',   type:'sensor',  area:'COKE', x: 690, y:580, linkedField:'dc103_top_pressure',   unit:'MPa', constraints:null },
  ];

  const nodeMap = {}; // code → node_id
  for(const nd of nodeDefs) {
    const n = graphRepo.addNode({
      displayName: nd.name, nodeType: nd.type, nodeCode: nd.code,
      parentAreaCode: nd.area, x: nd.x, y: nd.y,
      physicalConstraintsJson: nd.constraints,
      unit: nd.unit, linkedFieldCode: nd.linkedField,
    });
    nodeMap[nd.code] = n.node_id;
  }
  ok(`创建 ${nodeDefs.length} 个图谱节点`);

  // 创建边：P&ID 物料流 + 能量流 + 信号流
  const edgeDefs = [
    // 物料流：原料预处理 → 焦化
    { from:'T-101', to:'T-102', type:'material', medium:'FCC油浆（去催化剂细粉）',   press:0.4,  temp:80  },
    { from:'T-102', to:'H-101', type:'material', medium:'调合原料油',               press:0.8,  temp:100 },
    { from:'T-102', to:'H-102', type:'material', medium:'调合原料油',               press:0.8,  temp:100 },
    // 物料流：两炉 → 三塔（两炉三塔核心拓扑）
    // H-101 交替供 DC-101 / DC-102；H-102 交替供 DC-102 / DC-103
    { from:'H-101', to:'DC-101', type:'material', medium:'高温原料油（~500℃）',     press:0.3,  temp:500 },
    { from:'H-101', to:'DC-102', type:'material', medium:'高温原料油（~500℃，交替）',press:0.3,  temp:500 },
    { from:'H-102', to:'DC-102', type:'material', medium:'高温原料油（~500℃，交替）',press:0.3,  temp:500 },
    { from:'H-102', to:'DC-103', type:'material', medium:'高温原料油（~500℃）',     press:0.3,  temp:500 },
    // 物料流：三塔 → 共用分馏塔
    { from:'DC-101', to:'C-101', type:'material', medium:'焦化油气',               press:0.12, temp:420 },
    { from:'DC-102', to:'C-101', type:'material', medium:'焦化油气',               press:0.12, temp:420 },
    { from:'DC-103', to:'C-101', type:'material', medium:'焦化油气',               press:0.12, temp:420 },
    // 物料流：分馏塔 → 轻烃/循环油
    { from:'C-101', to:'V-101', type:'material', medium:'焦化轻烃（汽油+柴油段）', press:0.15, temp:130 },
    { from:'C-101', to:'T-103', type:'material', medium:'焦化蜡油（循环油）',       press:0.2,  temp:340 },
    // 循环油回流（反馈回路）
    { from:'T-103', to:'H-101', type:'material', medium:'循环油回流',              press:0.8,  temp:200, feedback:true },
    { from:'T-103', to:'H-102', type:'material', medium:'循环油回流',              press:0.8,  temp:200, feedback:true },
    // 物料流：三塔生焦 → 回转窑 → 冷却输送
    { from:'DC-101', to:'K-201', type:'material', medium:'生针状焦（含挥发分）',    press:null, temp:200 },
    { from:'DC-102', to:'K-201', type:'material', medium:'生针状焦（含挥发分）',    press:null, temp:200 },
    { from:'DC-103', to:'K-201', type:'material', medium:'生针状焦（含挥发分）',    press:null, temp:200 },
    { from:'K-201',  to:'T-201', type:'material', medium:'煅烧针状焦（成品）',      press:null, temp:60  },
    // 信号流：传感器 → 设备
    { from:'TI-101', to:'H-101', type:'signal', medium:null, press:null, temp:null },
    { from:'TI-102', to:'H-102', type:'signal', medium:null, press:null, temp:null },
    { from:'PI-101', to:'DC-101',type:'signal', medium:null, press:null, temp:null },
    { from:'PI-103', to:'DC-103',type:'signal', medium:null, press:null, temp:null },
  ];

  for(const ed of edgeDefs) {
    graphRepo.addEdge({
      fromNode: nodeMap[ed.from], toNode: nodeMap[ed.to],
      edgeType: ed.type, medium: ed.medium ?? null,
      designPressure: ed.press ?? null, designTemperature: ed.temp ?? null,
      isFeedbackLoop: ed.feedback ?? false,
    });
  }
  ok(`创建 ${edgeDefs.length} 条图谱边（物料流/信号流/回流）`);

  // ═══════════════════════════════════════════════════════
  // 阶段2：创建 320 条针状焦任务（完整三塔两炉拓扑）
  // ═══════════════════════════════════════════════════════
  head(`阶段2：创建 ${TARGET_TASKS} 条任务（三塔两炉完整工艺建模）`);
  const rng = mulberry32(20260530);
  let created=0, rejected=0, archived=0, failures=0;
  const mlSamples = [];

  // 区域/阶段/单元模板（每个任务相同结构，指标值不同）
  const AREA_TMPL = [
    { area_code:'PREP', area_name:'原料预处理区',  area_index:0, constraint_summary:'油浆澄清脱固 + 调合配料', expert_note:null },
    { area_code:'COKE', area_name:'延迟焦化区',    area_index:1, constraint_summary:'三塔两炉延迟焦化，焦炭塔交替充焦', expert_note:null },
    { area_code:'FRAC', area_name:'分馏系统',      area_index:2, constraint_summary:'焦化油气分馏，蜡油循环回流', expert_note:null },
    { area_code:'CALC', area_name:'煅烧处理区',    area_index:3, constraint_summary:'回转窑高温煅烧，石墨化处理', expert_note:null },
  ];

  // 驳回标签池（多样化，覆盖各分类）
  const REJECT_TAGS = [
    'material.quality','material.supplier','material.substitution','material.shortage',
    'equipment.precision','equipment.capacity','equipment.maintenance',
    'scheduling.conflict','scheduling.timeline',
    'safety.risk','safety.regulation',
    'other.experience','other.data',
  ];

  for(let i=0; i<TARGET_TASKS; i++) {
    try {
      const rec = genRecord(rng);
      mlSamples.push({ ...rec.feats, ...rec.ops, ...rec.labels, _sample_weight:1.0 });

      // 任务类型多样化
      const taskType = ['current_optimization','raw_material_reverse','target_achievement','review_diagnosis'][i%4];
      const tr = taskRepo.createTask({
        task_name: `针状焦批次_${String(i+1).padStart(3,'0')}`,
        task_type: taskType, task_source:'manual',
        confidentiality_level:'normal', creator_name:SEED_CREATOR,
        target_summary:'三塔两炉油系针状焦原料优选与操作优化',
        process_code:'needle_coke',
      });
      const tid = tr.id;

      // 保存四个区域
      processRepo.saveTaskDeviceAreas(tid, AREA_TMPL);
      const detail0 = processRepo.getTaskDetail(tid);
      const areaMap = Object.fromEntries(detail0.device_areas.map(a=>[a.area_code,a.id]));

      // ── PREP 区：净化阶段 → 澄清沉降罐 + 原料调合罐 ──────────────────────
      processRepo.saveTaskProcessStages(tid, areaMap.PREP, [
        { stage_code:'PURIFY', stage_name:'原料净化阶段', stage_index:0, stage_goal:'脱除催化剂细粉，达到颗粒度 <20ppm', stage_constraint:null, stage_note:null },
      ]);
      let det = processRepo.getTaskDetail(tid);
      const prepStageId = det.process_stages.find(s=>s.stage_code==='PURIFY').id;
      processRepo.saveTaskProcessUnits(tid, prepStageId, [
        { unit_code:'T-101', unit_name:'澄清沉降罐', unit_type:'tank', unit_index:0, is_key_unit:false, constraint_summary:null },
        { unit_code:'T-102', unit_name:'原料调合罐', unit_type:'tank', unit_index:1, is_key_unit:true, constraint_summary:'关键原料特性监测点' },
      ]);
      det = processRepo.getTaskDetail(tid);
      const t101Id = det.process_units.find(u=>u.unit_code==='T-101').id;
      const t102Id = det.process_units.find(u=>u.unit_code==='T-102').id;
      // T-101: 无指标（只做沉降）
      // T-102: 6 个原料性质（主特征）
      const featureMeta = {
        density_20:{name:'20℃密度',unit:'g/cm³',min:0.96,max:1.08},
        sulfur_content:{name:'硫含量',unit:'wt%',min:0.1,max:1.5},
        nitrogen_content:{name:'氮含量',unit:'wt%',min:0.05,max:0.6},
        carbon_residue:{name:'康氏残炭',unit:'wt%',min:2,max:12},
        metal_ni:{name:'镍含量',unit:'ppm',min:1,max:30},
        metal_v:{name:'钒含量',unit:'ppm',min:1,max:50},
      };
      processRepo.saveTaskProcessMetricValues(tid, prepStageId, t102Id,
        FEATURE_COLS.map(fc=>({
          field_code:fc, field_name:featureMeta[fc].name, setpoint_value:null,
          actual_value:rec.feats[fc], average_value:null, max_value:null, min_value:null,
          fluctuation_value:null, unit:featureMeta[fc].unit, is_external_send:true, expert_comment:null,
        }))
      );
      // 补 CPK（模拟过程能力，硫/氮质量越好 CPK 越高）
      const t102Metrics = processRepo.getTaskDetail(tid).process_metric_values.filter(m=>m.task_process_unit_id===t102Id);
      for(const pm of t102Metrics) {
        const cpk = Math.max(0.6, Math.min(1.8, 1.33 - (pm.actual_value||0)*0.1 + (rng()-0.5)*0.2));
        processRepo.updateTaskProcessMetricValue(pm.id, { cpk, current_value:pm.actual_value, value_t_minus_1:pm.actual_value*(0.95+rng()*0.1), value_t_minus_2:pm.actual_value*(0.93+rng()*0.1) });
      }
      // T-101 中间检测结果（脱固效果）
      processRepo.saveTaskStageResultValues(tid, prepStageId, [
        { result_code:'CATFINES', result_name:'催化剂细粉含量', current_value_number:rec.intermediates.catalyst_fines_content, current_value_text:null, target_value_number:0.5, target_value_text:null, deviation_value:null, conclusion_flag:rec.intermediates.catalyst_fines_content<0.5?'pass':'fail', unit:'ppm', sample_process_state:'steady', sample_time_minutes:30 },
      ]);

      // ── COKE 区：焦化加热阶段 + 焦化反应阶段 ──────────────────────────────
      processRepo.saveTaskProcessStages(tid, areaMap.COKE, [
        { stage_code:'HEAT',   stage_name:'焦化加热阶段', stage_index:0, stage_goal:'原料加热至 490–510℃，确保充分裂化', stage_constraint:'炉管出口温度 490–510℃', stage_note:null },
        { stage_code:'COKING', stage_name:'焦化反应阶段', stage_index:1, stage_goal:'延迟焦化成焦，中间相充分发育', stage_constraint:'塔顶压力 0.08–0.18MPa；循环比 0.2–0.7', stage_note:null },
      ]);
      det = processRepo.getTaskDetail(tid);
      const heatStageId   = det.process_stages.find(s=>s.stage_code==='HEAT').id;
      const cokeStageId   = det.process_stages.find(s=>s.stage_code==='COKING').id;
      processRepo.saveTaskProcessUnits(tid, heatStageId, [
        { unit_code:'H-101', unit_name:'一号加热炉', unit_type:'heat-exchanger', unit_index:0, is_key_unit:true, constraint_summary:'出口温度 490-510℃，炉管表面温度<550℃' },
        { unit_code:'H-102', unit_name:'二号加热炉', unit_type:'heat-exchanger', unit_index:1, is_key_unit:true, constraint_summary:'出口温度 490-510℃' },
      ]);
      processRepo.saveTaskProcessUnits(tid, cokeStageId, [
        { unit_code:'DC-101', unit_name:'一号焦炭塔', unit_type:'reactor', unit_index:0, is_key_unit:true, constraint_summary:'操作压力 0.08-0.18MPa；充焦周期 24h；H-101 交替供料' },
        { unit_code:'DC-102', unit_name:'二号焦炭塔', unit_type:'reactor', unit_index:1, is_key_unit:true, constraint_summary:'操作压力 0.08-0.18MPa；充焦周期 24h；H-101/H-102 共用' },
        { unit_code:'DC-103', unit_name:'三号焦炭塔', unit_type:'reactor', unit_index:2, is_key_unit:true, constraint_summary:'操作压力 0.08-0.18MPa；充焦周期 24h；H-102 交替供料' },
      ]);
      det = processRepo.getTaskDetail(tid);
      const h101Id  = det.process_units.find(u=>u.unit_code==='H-101').id;
      const h102Id  = det.process_units.find(u=>u.unit_code==='H-102').id;
      const dc101Id = det.process_units.find(u=>u.unit_code==='DC-101').id;
      const dc102Id = det.process_units.find(u=>u.unit_code==='DC-102').id;
      const dc103Id = det.process_units.find(u=>u.unit_code==='DC-103').id;
      // H-101 操作参数
      processRepo.saveTaskProcessMetricValues(tid, heatStageId, h101Id, [
        { field_code:'h101_outlet_temp', field_name:'一号炉出口温度', setpoint_value:500, actual_value:rec.ops.h101_outlet_temp, average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'℃', is_external_send:true, expert_comment:null },
      ]);
      processRepo.saveTaskProcessMetricValues(tid, heatStageId, h102Id, [
        { field_code:'h102_outlet_temp', field_name:'二号炉出口温度', setpoint_value:500, actual_value:rec.ops.h102_outlet_temp, average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'℃', is_external_send:true, expert_comment:null },
      ]);
      // DC-101/DC-102 操作参数
      processRepo.saveTaskProcessMetricValues(tid, cokeStageId, dc101Id, [
        { field_code:'dc101_top_pressure', field_name:'一号塔顶压力', setpoint_value:0.12, actual_value:rec.ops.dc101_top_pressure, average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'MPa', is_external_send:true, expert_comment:null },
      ]);
      processRepo.saveTaskProcessMetricValues(tid, cokeStageId, dc102Id, [
        { field_code:'dc102_top_pressure', field_name:'二号塔顶压力', setpoint_value:0.12, actual_value:rec.ops.dc102_top_pressure, average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'MPa', is_external_send:true, expert_comment:null },
      ]);
      processRepo.saveTaskProcessMetricValues(tid, cokeStageId, dc103Id, [
        { field_code:'dc103_top_pressure', field_name:'三号塔顶压力', setpoint_value:0.12, actual_value:rec.ops.dc103_top_pressure, average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'MPa', is_external_send:true, expert_comment:null },
      ]);
      // 焦化阶段中间检测
      processRepo.saveTaskStageResultValues(tid, cokeStageId, [
        { result_code:'VM',   result_name:'生焦挥发分', current_value_number:rec.intermediates.volatile_matter, current_value_text:null, target_value_number:10, target_value_text:null, deviation_value:null, conclusion_flag:rec.intermediates.volatile_matter<10?'pass':'review', unit:'%', sample_process_state:'steady', sample_time_minutes:120 },
        { result_code:'YIELD',result_name:'焦炭产率',  current_value_number:rec.intermediates.coke_yield, current_value_text:null, target_value_number:30, target_value_text:null, deviation_value:null, conclusion_flag:'pass', unit:'%', sample_process_state:'steady', sample_time_minutes:120 },
      ]);

      // ── FRAC 区：产品分离阶段 ──────────────────────────────────────────────
      processRepo.saveTaskProcessStages(tid, areaMap.FRAC, [
        { stage_code:'FRAC1', stage_name:'产品分离阶段', stage_index:0, stage_goal:'分馏塔分离轻油/蜡油/循环油，循环比控制', stage_constraint:'循环比 0.2–0.7', stage_note:null },
      ]);
      det = processRepo.getTaskDetail(tid);
      const fracStageId = det.process_stages.find(s=>s.stage_code==='FRAC1').id;
      processRepo.saveTaskProcessUnits(tid, fracStageId, [
        { unit_code:'C-101', unit_name:'焦化分馏塔', unit_type:'unit', unit_index:0, is_key_unit:true, constraint_summary:'塔顶温度 110-140℃；循环油抽出控制' },
        { unit_code:'T-103', unit_name:'循环油缓冲罐', unit_type:'tank', unit_index:1, is_key_unit:false, constraint_summary:null },
      ]);
      det = processRepo.getTaskDetail(tid);
      const c101Id = det.process_units.find(u=>u.unit_code==='C-101').id;
      processRepo.saveTaskProcessMetricValues(tid, fracStageId, c101Id, [
        { field_code:'c101_top_temp',  field_name:'分馏塔顶温度', setpoint_value:125, actual_value:rec.ops.c101_top_temp, average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'℃', is_external_send:true, expert_comment:null },
        { field_code:'recycle_ratio',  field_name:'循环比',        setpoint_value:0.4, actual_value:rec.ops.recycle_ratio, average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:null, is_external_send:true, expert_comment:null },
      ]);

      // ── CALC 区：产品煅烧阶段 ──────────────────────────────────────────────
      processRepo.saveTaskProcessStages(tid, areaMap.CALC, [
        { stage_code:'CALC1', stage_name:'产品煅烧阶段', stage_index:0, stage_goal:'回转窑高温煅烧，脱除挥发分，提升真密度', stage_constraint:'煅烧温度 1250-1350℃', stage_note:null },
      ]);
      det = processRepo.getTaskDetail(tid);
      const calcStageId = det.process_stages.find(s=>s.stage_code==='CALC1').id;
      processRepo.saveTaskProcessUnits(tid, calcStageId, [
        { unit_code:'K-201', unit_name:'回转窑', unit_type:'reactor', unit_index:0, is_key_unit:true, constraint_summary:'最高煅烧温度 ≤1400℃，停留时间 25-40min' },
        { unit_code:'T-201', unit_name:'针状焦冷却输送仓', unit_type:'tank', unit_index:1, is_key_unit:false, constraint_summary:'产品出口温度 <80℃' },
      ]);
      det = processRepo.getTaskDetail(tid);
      const k201Id = det.process_units.find(u=>u.unit_code==='K-201').id;
      processRepo.saveTaskProcessMetricValues(tid, calcStageId, k201Id, [
        { field_code:'calcination_temp', field_name:'煅烧温度', setpoint_value:1300, actual_value:rec.ops.calcination_temp, average_value:null, max_value:null, min_value:null, fluctuation_value:null, unit:'℃', is_external_send:true, expert_comment:null },
      ]);

      // 产品质量（4 项标签）
      processRepo.saveTaskProductResultValues(tid, [
        { field_code:'true_density',           field_name:'真密度',     current_value_number:rec.labels.true_density,           target_value_number:2.13, actual_value_number:rec.labels.true_density,           current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:rec.labels.true_density>=2.13?'优':'良', conclusion_flag:null, unit:'g/cm³' },
        { field_code:'CTE_value',              field_name:'热膨胀系数(CTE)', current_value_number:rec.labels.CTE_value,          target_value_number:2.5,  actual_value_number:rec.labels.CTE_value,              current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:rec.labels.CTE_value<=2.5?'优':'良',     conclusion_flag:null, unit:'×10⁻⁶/℃' },
        { field_code:'sulfur_content_product', field_name:'产品硫含量', current_value_number:rec.labels.sulfur_content_product, target_value_number:0.5,  actual_value_number:rec.labels.sulfur_content_product, current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:rec.labels.sulfur_content_product<=0.5?'优':'待改善', conclusion_flag:null, unit:'wt%' },
        { field_code:'ash_content',            field_name:'灰分',       current_value_number:rec.labels.ash_content,            target_value_number:0.2,  actual_value_number:rec.labels.ash_content,            current_value_text:null, target_value_text:null, actual_value_text:null, deviation_value:null, grade_result:rec.labels.ash_content<=0.2?'优':'良',    conclusion_flag:null, unit:'wt%' },
      ]);

      // 数据质量标记（15% 的批次有问题）
      if(rec.hasQualityFlag) {
        processRepo.saveDataQualityFlag(tid, { field_code:FEATURE_COLS[Math.floor(rng()*FEATURE_COLS.length)], quality_type:['sensor_anomaly','missing','manual_estimate'][Math.floor(rng()*3)], quality_note:'人工录入偏差', affected_duration_minutes:Math.floor(rng()*60)+10 });
      }
      // 工况事件（20% 的批次有事件）
      if(rec.hasEvent) {
        processRepo.saveProcessEvent(tid, { event_type:rec.eventType, event_description:`${rec.eventType}，持续影响操作参数稳定性`, relative_time_minutes:rec.eventTime, duration_minutes:rec.eventDur, severity:rec.eventSev, is_external_send:true });
      }

      // 推荐建议 + 决策
      const recs = buildRecs(rec, i);
      recRepo.saveRecommendations(tid, recs.map(x=>x.rec));
      const savedRecs = recRepo.listRecommendationsByTask(tid);
      if(i < REJECT_COUNT && savedRecs.length > 0) {
        const tag = recs[0].tag || 'other.experience';
        recRepo.decideRecommendation(savedRecs[0].id, { expert_decision_status:'rejected', rejection_tags_json:JSON.stringify([tag]), expert_feedback_note:'专家结构化驳回（种子）' });
        rejected++;
        for(let k=1;k<savedRecs.length;k++) recRepo.decideRecommendation(savedRecs[k].id, { expert_decision_status:'accepted' });
      } else {
        for(const sr of savedRecs) recRepo.decideRecommendation(sr.id, { expert_decision_status:'accepted' });
      }

      // 归档（写 feature_context 供 ML 训练）
      db.prepare("UPDATE analysis_tasks SET task_status='review_completed' WHERE id=?").run(tid);
      const ar = taskRepo.archiveTask(tid, SEED_CREATOR);
      if(ar.success) archived++;
      created++;
      if((i+1)%50===0) info(`进度 ${i+1}/${TARGET_TASKS}：已创建 ${created}，驳回 ${rejected}，归档 ${archived}`);
    } catch(e) {
      failures++;
      if(failures<=3) ko(`任务 ${i+1} 失败`, e&&e.message);
      if(String(e&&e.message).includes('locked')||String(e&&e.message).includes('BUSY')){
        ko('数据库被锁——请先关闭工智策 App 再运行'); process.exit(4);
      }
    }
  }
  ok(`创建完成：${created} 条，结构化驳回 ${rejected}，归档 ${archived}，失败 ${failures}`);

  // ═══════════════════════════════════════════════════════
  // 阶段3：DAG + ML 训练 + K-Means 验证
  // ═══════════════════════════════════════════════════════
  head('阶段3：DAG 解锁验证 + ML 训练 + K-Means 工况分群');
  const dagCnt = db.prepare("SELECT COUNT(*) c FROM recommendations WHERE rejection_tags_json IS NOT NULL AND rejection_tags_json!='' AND rejection_tags_json!='[]'").get().c;
  dagCnt>=200 ? ok(`DAG 已解锁：结构化驳回 ${dagCnt} 条 ≥ 200`) : ko(`DAG 未解锁：驳回仅 ${dagCnt} 条`);

  const healthy = await mlBridge.isHealthy().catch(()=>false);
  if(!healthy){ ko('ml_server 离线，跳过 ML 训练'); }
  else {
    try {
      for(let i=0;i<60;i++){ const s=await mlBridge.getTrainStatus(); if(s.status!=='training')break; await sleep(2000); }
      await mlBridge.clearMLData();
      // 扩展特征列（原料性质 + 操作参数）→ 让 DAG 发现更丰富的因果关系
      const allFeatures = [...FEATURE_COLS, ...OP_METRICS];
      await mlBridge.setSchema(allFeatures, LABEL_COLS);
      const tr = await mlBridge.trainFromSamples(mlSamples);
      ok(`推送 ${mlSamples.length} 条样本（pool total=${tr.total}）`);
      let st=null,done=false,last=-1;
      for(let i=0;i<150;i++){
        await sleep(2000); st=await mlBridge.getTrainStatus();
        if(st.progress!==last){ last=st.progress; info(`训练 ${st.progress}% — ${st.message||''}`); }
        if(st.status==='done'||st.status==='completed'){done=true;break;}
        if(st.status==='failed') throw new Error(st.message);
      }
      if(!done) throw new Error('训练超时');
      ok(`训练完成：${(st.targets||[]).length} 目标，features=${st.feature_count}，CV-R²≈${st.metrics?Object.values(st.metrics).map(m=>(m.r2??m.cv_r2)??'?').join('/'):'-'}`);
      const ci = await mlBridge.clusterInfo().catch(()=>null);
      if(ci&&ci.n_clusters>0) ok(`K-Means 已解锁：${ci.n_clusters} 个工况簇，各簇样本=[${(ci.cluster_sample_counts||[]).join(', ')}]`);
      else if(ci) info(`K-Means 状态：样本 ${ci.current_sample_count}/${ci.min_samples_required}，n_clusters=${ci.n_clusters}`);
    } catch(e){ ko('ML 训练失败', e&&e.message); }
  }

  // 统计验证
  const finalCheck = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM analysis_tasks WHERE creator_name=?) tasks,
      (SELECT COUNT(*) FROM task_device_areas tda JOIN analysis_tasks t ON t.id=tda.task_id WHERE t.creator_name=?) areas,
      (SELECT COUNT(*) FROM cp_graph_nodes WHERE is_active=1) nodes,
      (SELECT COUNT(*) FROM cp_graph_edges WHERE is_active=1) edges
  `).get(SEED_CREATOR, SEED_CREATOR);
  console.log(`\n${C.bold}${C.cyan}━━ 填充结果 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${C.reset}`);
  info(`任务总数：${finalCheck.tasks} 条，区域总数：${finalCheck.areas}（每任务平均 ${(finalCheck.areas/finalCheck.tasks).toFixed(1)} 个区域）`);
  info(`工艺图谱：${finalCheck.nodes} 个节点 / ${finalCheck.edges} 条边`);
  info(`针状焦模型保留在 ml_server，可在 ML 监控页直接预测`);
  console.log(`${C.bold}${C.cyan}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${C.reset}\n`);

  process.exit(0);
}).catch(err=>{ console.error('seeder 启动失败:',err); process.exit(2); });
